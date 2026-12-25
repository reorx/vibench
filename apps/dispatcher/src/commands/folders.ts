// What the folder window of the Web shows (protocol v53): the places to start from, the folders in one, the folders
// the user worked in with an Agent. Facts about the disk only: which of them is a Project the server knows.
//
// Folders are read by child processes with a deadline, never by the main thread: a protected location may be waiting
// for the user's answer to macOS, and a volume may be gone (privacy.ts).
import { Database } from 'bun:sqlite';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import {
  FOLDERS_MAX,
  RECENT_FOLDERS_MAX,
  type CommandPayload,
  type DevicePlace,
  type ResultPayload,
} from '@vibench/protocol';
import { CommandError } from '../errors.ts';
import { assertReachable, PatientProbe, protectedTargets, type PrivacyOptions } from '../privacy.ts';

export interface FoldersOptions {
  home: string;
  platform: NodeJS.Platform;
  privacy: PrivacyOptions;
  /** Where the disks appear on macOS. */
  volumes: string;
  /** Folders nobody would make a Project of: temporary ones, Vibench's own, its worktrees. */
  leaveOut: string[];
  /** Tests: one that hangs, and how long a listing gets. */
  listScript?: string;
  listMs?: number;
}

type RecentFolder = ResultPayload<'fs.recentFolders'>['folders'][number];

/** The server waits 30 s for an answer. */
const LIST_MS = 15_000;
/** What the Finder shows as one file. */
const PACKAGE =
  /\.(app|bundle|framework|kext|plugin|photoslibrary|musiclibrary|tvlibrary|imovielibrary|fcpbundle|xcodeproj|xcworkspace|xcarchive|playground|sparsebundle|rtfd|pages|numbers|key)$/i;
const byName = new Intl.Collator('zh-CN', { numeric: true }).compare;

// Two lists of names, each ended by NUL, with an empty one between: folders, then links. $1: the folder, the rest: tests.
const LIST_SCRIPT =
  'd="$1/."; shift; find "$d" -mindepth 1 -maxdepth 1 -type d "$@" -print0 && printf "\\0" && find "$d" -mindepth 1 -maxdepth 1 -type l "$@" -print0';
// Of the paths given, those that are folders: g<path> with .git in it, n<path> without.
const LOOK_SCRIPT =
  'for p; do if [ -d "$p" ]; then if [ -e "$p/.git" ]; then printf "g%s\\0" "$p"; else printf "n%s\\0" "$p"; fi; fi; done';

export class Folders {
  /** Shared with the other commands about folders, so that one prompt answers them all. */
  readonly probe: PatientProbe;
  constructor(readonly options: FoldersOptions) {
    this.probe = new PatientProbe(options.privacy);
  }

  stop(): void {
    this.probe.stop();
  }

  async places(): Promise<ResultPayload<'fs.places'>> {
    const { home } = this.options;
    // By their names in the home folder: looking at one itself is what macOS asks about.
    const names = new Set(readdirSync(home));
    const usual = [
      ['desktop', 'Desktop'],
      ['documents', 'Documents'],
      ['downloads', 'Downloads'],
    ] as const;
    return {
      home,
      places: [
        { kind: 'home', path: home },
        ...usual.flatMap(([kind, name]) => (names.has(name) ? [{ kind, path: join(home, name) }] : [])),
        ...(await this.disks()),
      ],
    };
  }

  private async disks(): Promise<DevicePlace[]> {
    const { platform, volumes } = this.options;
    if (platform !== 'darwin') return [];
    const listed = await run(['/bin/sh', '-c', LIST_SCRIPT, 'sh', volumes, '!', '-name', '.*'], this.probeMs);
    if (listed?.code !== 0) return [];
    // The disk the system is on is a link here.
    const [names] = namesIn(listed.stdout, volumes);
    return names
      .filter((name) => !name.startsWith('com.apple.'))
      .sort(byName)
      .map((name) => ({ kind: 'volume', path: join(volumes, name) }));
  }

  private get probeMs(): number {
    return this.options.privacy.probeMs;
  }

  async list({ path, hidden = false }: CommandPayload<'fs.folders'>): Promise<ResultPayload<'fs.folders'>> {
    const { platform, privacy } = this.options;
    path = resolve(path);
    await assertReachable([path], privacy, (target) => this.probe.ask(target));
    const shown = hidden ? [] : ['!', '-name', '.*', ...(platform === 'darwin' ? ['!', '-flags', '+hidden'] : [])];
    const { listScript = LIST_SCRIPT, listMs = LIST_MS } = this.options;
    const listed = await run(['/bin/sh', '-c', listScript, 'sh', path, ...shown], listMs);
    if (!listed) throw new CommandError('internal_error', `${path} did not answer within ${listMs / 1000} s`);
    if (listed.code !== 0) throw unlisted(path, listed.stderr);
    const [folders, links] = namesIn(listed.stdout, path).map((names) =>
      platform === 'darwin' ? names.filter((name) => !PACKAGE.test(name)) : names,
    ) as [string[], string[]];

    const inside = this.isProtected(path);
    const unlooked = inside ? [] : [...folders, ...links].filter((name) => this.isProtected(join(path, name)));
    const git = new Map<string, boolean | null>(unlooked.map((name) => [name, null]));
    const look = [...folders, ...links].filter((name) => !git.has(name));
    const found = await this.look(path, look);
    // No answer about them is no reason to show nothing.
    if (found) for (const [name, isGit] of found) git.set(name, isGit);
    else for (const name of folders) git.set(name, git.get(name) ?? null);

    const names = [...git.keys()].sort(byName);
    return {
      path,
      folders: names.slice(0, FOLDERS_MAX).map((name) => ({ name, git: git.get(name)! })),
      truncated: names.length > FOLDERS_MAX,
    };
  }

  private isProtected(path: string): boolean {
    return protectedTargets([path], this.options.privacy.locations).length > 0;
  }

  /** Which of the names are folders, and which of those are repositories. */
  private async look(parent: string, names: string[]): Promise<[string, boolean][] | undefined> {
    const prefix = parent === sep ? sep : parent + sep;
    const answer = await run(
      ['/usr/bin/xargs', '-0', '-n', '500', '/bin/sh', '-c', LOOK_SCRIPT, 'sh'],
      LIST_MS / 3,
      names.map((name) => prefix + name + '\0').join(''),
    );
    if (answer?.code !== 0) return undefined;
    return answer.stdout
      .split('\0')
      .filter(Boolean)
      .map((line) => [line.slice(1 + prefix.length), line[0] === 'g']);
  }

  create({ parent, name }: CommandPayload<'fs.createFolder'>): ResultPayload<'fs.createFolder'> {
    const path = join(parent, name);
    try {
      mkdirSync(path);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'EEXIST') throw new CommandError('file_exists', `something is there already: ${path}`);
      if (code === 'ENOENT' || code === 'ENOTDIR')
        throw new CommandError('path_not_found', `directory does not exist: ${parent}`);
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
        throw new CommandError('access_denied', `no permission to make a folder in ${parent}`, String(error));
      throw error;
    }
    return { path };
  }

  // ---- the folders the Agents were used in ----

  /** From the Agents' own records, which are theirs to change: what cannot be read counts as nothing. */
  async recent(): Promise<ResultPayload<'fs.recentFolders'>> {
    const used = (await Promise.all([this.usedWithClaude(), this.usedWithCodex()])).flat();
    const latest = new Map<string, RecentFolder>();
    for (const { path, by, at } of used) {
      const folder = this.projectFolder(path);
      if (!folder) continue;
      const known = latest.get(folder);
      if (!known || (at ?? '') > (known.at ?? '')) latest.set(folder, { path: folder, by, at });
    }
    const folders = [...latest.values()].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
    return { folders: folders.slice(0, RECENT_FOLDERS_MAX) };
  }

  private async usedWithClaude(): Promise<RecentFolder[]> {
    const { home, privacy } = this.options;
    const configured = privacy.env.CLAUDE_CONFIG_DIR;
    const text = await this.read(join(configured ?? home, '.claude.json'));
    const paths = pathsIn(() => JSON.parse(text ?? '{}').projects);
    // Claude Code keeps a folder's sessions under this name (agents/claude/transcript.ts): a new one touches it.
    const records = join(configured ?? join(home, '.claude'), 'projects');
    const record = (path: string) => join(records, path.replace(/[^a-zA-Z0-9]/g, '-'));
    const times = await this.modified(paths.map(record));
    return paths.map((path) => ({ path, by: 'claude', at: times.get(record(path)) ?? null }));
  }

  private async usedWithCodex(): Promise<RecentFolder[]> {
    const { home, privacy } = this.options;
    const dir = privacy.env.CODEX_HOME ?? join(home, '.codex');
    const text = await this.read(join(dir, 'config.toml'));
    const paths = pathsIn(() => (Bun.TOML.parse(text ?? '') as { projects?: object }).projects);
    const times = paths.length && !this.isProtected(dir) ? threadTimes(dir) : new Map<string, string>();
    return paths.map((path) => ({ path, by: 'codex', at: times.get(path) ?? null }));
  }

  /** undefined: not there, or behind a prompt. */
  private async read(file: string): Promise<string | undefined> {
    const answer = await run(['/bin/cat', '--', file], this.probeMs);
    return answer?.code === 0 ? answer.stdout : undefined;
  }

  private async modified(paths: string[]): Promise<Map<string, string>> {
    const format = this.options.platform === 'darwin' ? ['-f', '%m %N'] : ['-c', '%Y %n'];
    const answer = await run(['/usr/bin/xargs', '-0', '/usr/bin/stat', ...format], this.probeMs, paths.join('\0'));
    // One that is not there makes stat fail and says nothing about the others.
    const lines = answer?.stdout.split('\n').filter(Boolean) ?? [];
    return new Map(
      lines.map((line) => {
        const space = line.indexOf(' ');
        return [line.slice(space + 1), new Date(Number(line.slice(0, space)) * 1000).toISOString()];
      }),
    );
  }

  /**
   * What a Project of this folder would be: the repository it is in, or itself. undefined: gone, a worktree, or
   * nothing to make a Project of. One in a protected location is taken as it is: looking would bring up a prompt.
   */
  private projectFolder(path: string): string | undefined {
    if (!isAbsolute(path)) return undefined;
    path = resolve(path);
    const folder = this.isProtected(path) ? path : repositoryOf(path);
    if (!folder || folder === sep || folder === this.options.home) return undefined;
    return this.options.leaveOut.some((out) => folder === out || folder.startsWith(out + sep)) ? undefined : folder;
  }
}

function repositoryOf(path: string): string | undefined {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return undefined;
  const real = realpathSync(path);
  for (let dir = real; ; dir = dirname(dir)) {
    const git = lstatSync(join(dir, '.git'), { throwIfNoEntry: false });
    // A worktree points into its repository's worktrees/; a submodule, which also has a file, does not.
    if (git?.isFile() && /^gitdir:.*\/worktrees\//.test(readFileSync(join(dir, '.git'), 'utf8'))) return undefined;
    if (git) return dir;
    if (dir === sep) return real;
  }
}

/** The keys of a table of the Agent's config that is written path by path. */
function pathsIn(table: () => object | undefined): string[] {
  try {
    return Object.keys(table() ?? {});
  } catch {
    return [];
  }
}

/** When Codex last had a thread in each folder; its database is its own, so another shape of it is no times. */
function threadTimes(dir: string): Map<string, string> {
  const version = (name: string) => Number(/^state_(\d+)\.sqlite$/.exec(name)?.[1] ?? -1);
  try {
    const newest = readdirSync(dir).sort((a, b) => version(b) - version(a))[0];
    if (!newest || version(newest) < 0) return new Map();
    using db = new Database(join(dir, newest), { readonly: true });
    const rows = db
      .query<{ cwd: string; at: number }, []>('SELECT cwd, max(updated_at) AS at FROM threads GROUP BY cwd')
      .all();
    return new Map(rows.map(({ cwd, at }) => [cwd, new Date(at * 1000).toISOString()]));
  } catch {
    return new Map();
  }
}

/** The two lists of LIST_SCRIPT, without the folder in front of each name. */
function namesIn(output: string, folder: string): [folders: string[], links: string[]] {
  const start = `${folder}/./`.length;
  const lists: [string[], string[]] = [[], []];
  let list = 0;
  for (const entry of output.split('\0').slice(0, -1)) {
    if (entry) lists[list]!.push(entry.slice(start));
    else list = 1;
  }
  return lists;
}

function unlisted(path: string, stderr: string): CommandError {
  if (/No such file or directory|Not a directory/.test(stderr))
    return new CommandError('path_not_found', `directory does not exist: ${path}`);
  return new CommandError('access_denied', `no permission to read ${path}`, stderr.trim());
}

/** undefined: it did not end in time and was killed. */
async function run(command: string[], ms: number, input = '') {
  const child = Bun.spawn(command, {
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    stdin: Buffer.from(input),
    stdout: 'pipe',
    stderr: 'pipe',
    // A group of its own: a shell or xargs that is ended takes what it started along.
    detached: true,
  });
  const answered = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  let timer: Timer | undefined;
  const late = new Promise<undefined>((settle) => {
    timer = setTimeout(() => {
      process.kill(-child.pid, 'SIGKILL');
      settle(undefined);
    }, ms);
  });
  const answer = await Promise.race([answered, late]);
  clearTimeout(timer);
  return answer && { stdout: answer[0], stderr: answer[1], code: answer[2] };
}
