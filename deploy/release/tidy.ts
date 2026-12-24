// Removes the older packages a Mac has built for itself, each with its release.json and device programs: about 780 MB
// a build (#183, kb/docs/deployment.md「清理旧的本地包」). An installed version runs from its own copy in
// ~/.vibench/versions/, and `vibench rollback` goes back to that, so an old package is only needed in these cases, and
// then it stays:
//   - it is the installed version: `pnpm release public` and `stable` publish that very file
//   - it was rolled back from: `vibench upgrade --from` it goes back up
//   - a process has it open (deploy_all.sh, from the build to the end) or was started with its name
// A stable package counts like a local one: once it is public GitHub has it. A nightly package, one with a version someone
// chose, and a file without a whole package are never removed.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DEVICE_PLATFORMS, devicePrograms } from './devices.ts';
import { archiveName, byBytes, parseRelease, PLATFORM } from './manifest.ts';

export interface Tidy {
  /** How many of the newest packages stay, the one just built among them. */
  keep: number;
  /** The root of the installed Vibench. */
  home: string;
}

interface OwnPackage {
  version: string;
  /** The names of its files, in the order to remove them. */
  files: string[];
}

/** The release.json of a build with defaultLocalVersion() (manifest.ts): the version, and the minute it was built. */
const LOCAL_RELEASE = new RegExp(`^vibench-(\\d+\\.\\d+\\.\\d+-local\\.(\\d{12}))-${PLATFORM}\\.release\\.json$`);

const STABLE_RELEASE = new RegExp(`^vibench-(\\d+\\.\\d+\\.\\d+)-${PLATFORM}\\.release\\.json$`);

/**
 * The local and stable packages in `dir`, the newest first: by the time in the version or the release.json, because
 * --ref can make a newer package of a lower version.
 */
function ownPackages(dir: string): OwnPackage[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const there = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  const found = [...there].flatMap((name) => {
    const local = LOCAL_RELEASE.exec(name);
    const version = (local ?? STABLE_RELEASE.exec(name))?.[1];
    // The tar is put there last (placeArchive): without it this is no package, or not yet.
    if (!version || !there.has(archiveName(version))) return [];
    const { channel, createdAt } = parseRelease(readFileSync(join(dir, name), 'utf8'), name);
    if (channel !== (local ? 'local' : 'stable')) return [];
    const at = local?.[2] ?? new Date(createdAt).toISOString().replaceAll(/\D/g, '').slice(0, 12);
    const programs = devicePrograms(DEVICE_PLATFORMS).map((each) => each.released(version));
    // release.json last: what is left after an interruption is still known by it, and goes next time.
    const files = [...programs, archiveName(version), name].filter((file) => there.has(file));
    return [{ version, at, files }];
  });
  return found.sort((a, b) => byBytes(b.at, a.at));
}

/** The versions the installed Vibench may need the package of, and why. */
function neededByInstalled(home: string): Map<string, string> {
  const needed = new Map<string, string>();
  const state = join(home, 'run/state.json');
  if (existsSync(state)) {
    const { history = [] } = JSON.parse(readFileSync(state, 'utf8')) as { history?: { kind: string; from: string }[] };
    const last = history.at(-1);
    if (last?.kind === 'rollback') needed.set(last.from, 'rolled back from, to go back up with');
  }
  const current = join(home, 'current');
  // Also when its target is gone: then the package is what repairs it.
  if (lstatSync(current, { throwIfNoEntry: false })) needed.set(basename(readlinkSync(current)), 'installed');
  return needed;
}

function output(command: string, args: string[], statuses = [0]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.stderr.trim() || !statuses.includes(result.status!))
    throw new Error(`${basename(command)} failed (${result.status ?? result.signal}): ${result.stderr.trim()}`);
  return result.stdout;
}

/** Those of `files` in `dir` that a process of this user has open, or that any was started with. */
function inUse(dir: string, files: string[]): Set<string> {
  // `vibench upgrade --from` opens the files one after another: its command line names the package all the time.
  const commands = output('/bin/ps', ['-axww', '-o', 'args=']);
  // Exits with 1 when one of the files is not open.
  const opened = output('/usr/sbin/lsof', ['-w', '-Fn', '--', ...files.map((file) => join(dir, file))], [0, 1]);
  const open = new Set(
    opened
      .split('\n')
      .filter((line) => line.startsWith('n'))
      .map((line) => basename(line)),
  );
  return new Set(files.filter((file) => open.has(file) || commands.includes(file)));
}

/** Removes the packages in `out` beyond the newest `keep`, but none that is needed, nor the one just `built`. */
export function removeOlder(
  out: string,
  { keep, home, built, log }: Tidy & { built: string; log: (line: string) => void },
): void {
  const older = ownPackages(out)
    .slice(keep)
    .filter(({ version }) => version !== built);
  if (!older.length) return;
  const needed = neededByInstalled(home);
  const used = inUse(
    out,
    older.flatMap(({ files }) => files),
  );
  const removed: string[] = [];
  let bytes = 0;
  for (const { version, files } of older) {
    const why = needed.get(version) ?? (files.some((file) => used.has(file)) ? 'in use by a process' : undefined);
    if (why) {
      log(`kept the older package ${version}: ${why}`);
      continue;
    }
    for (const file of files) {
      bytes += statSync(join(out, file)).size;
      rmSync(join(out, file));
    }
    removed.push(version);
  }
  if (removed.length)
    log(`removed ${removed.length} older packages (${Math.round(bytes / 1e6)} MB): ${removed.join(', ')}`);
}
