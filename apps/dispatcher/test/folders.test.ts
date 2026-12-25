// Choosing a folder (protocol v53): listing, the usual places, the folders the Agents were used in, a new folder.
// "Protected" locations are directories of the test and the probe is a fake one, as in privacy.test.ts.
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FOLDERS_MAX, RECENT_FOLDERS_MAX } from '@vibench/protocol';
import { Folders, type FoldersOptions } from '../src/commands/folders.ts';
import { defaultPrivacy, type PrivacyOptions } from '../src/privacy.ts';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-folders-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const opened: Folders[] = [];
afterEach(() => {
  for (const folders of opened.splice(0)) folders.stop();
});

let homes = 0;
function scene(options: Partial<Omit<FoldersOptions, 'privacy'>> & { guarded?: string[]; privacy?: Partial<PrivacyOptions> } = {}) {
  const home = join(tmp, String(++homes));
  mkdirSync(home);
  const { guarded = [], privacy, ...rest } = options;
  const folders = new Folders({
    home,
    platform: process.platform,
    volumes: join(home, 'no-volumes'),
    leaveOut: [],
    ...rest,
    privacy: {
      ...defaultPrivacy(home, {}),
      locations: guarded.map((name) => ({ path: join(home, name), label: name })),
      ...privacy,
    },
  });
  opened.push(folders);
  const make = (...names: string[]) => {
    for (const name of names) mkdirSync(join(home, name), { recursive: true });
  };
  const list = async (path = '', hidden?: boolean) =>
    (await folders.list({ path: join(home, path), hidden })).folders.map(({ name, git }) => [name, git]);
  return { home, folders, make, list };
}

describe('fs.folders', () => {
  it('列文件夹和指向文件夹的链接，写明哪些是 git 仓库；文件、隐藏的和 .app 不列', async () => {
    const { home, make, list } = scene();
    make('b10', 'b9/.git', 'worktree', '.config', '周报', 'Some.app/Contents');
    writeFileSync(join(home, 'worktree/.git'), 'gitdir: elsewhere');
    writeFileSync(join(home, 'notes.txt'), '');
    symlinkSync(join(home, 'b9'), join(home, 'link'));
    symlinkSync(join(home, 'notes.txt'), join(home, 'file-link'));
    symlinkSync(join(home, 'nowhere'), join(home, 'broken'));
    expect(await list()).toEqual([
      ['周报', false],
      ['b9', true],
      ['b10', false],
      ['link', true],
      ['worktree', true],
    ]);
    expect((await list('', true)).map(([name]) => name)).toContain('.config');
  });

  it('名字里有换行、引号、空格、开头的减号都照原样', async () => {
    const { make, list } = scene();
    const names = ['-rf', ' lead', 'a\nb', `it's "$HOME" \`x\``, '100%s', 'back\\slash'];
    make(...names.map((name) => join('odd', name)));
    expect((await list('odd')).map(([name]) => name).sort()).toEqual([...names].sort());
  });

  it('最多列这么多，多了说明没列全', async () => {
    const { home, folders, make } = scene();
    make(...Array.from({ length: FOLDERS_MAX + 1 }, (_, n) => `many/f${n}`));
    const { folders: listed, truncated } = await folders.list({ path: join(home, 'many') });
    expect([listed.length, truncated, listed.at(-1)!.name]).toEqual([FOLDERS_MAX, true, `f${FOLDERS_MAX - 1}`]);
  });

  it('一直没有答复的，到时结束它起的全部进程', async () => {
    const pids = join(tmp, 'pids');
    // Stands in for find on a volume that went away.
    const listScript = `/bin/sleep 30 & echo $! > '${pids}'; wait`;
    const { folders, home } = scene({ listMs: 100, listScript });
    // On a busy machine the time may be up before the script got that far.
    while (!existsSync(pids))
      expect(await folders.list({ path: home }).catch((error) => error.message)).toContain('did not answer');
    const pid = Number(await Bun.file(pids).text());
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    while (alive()) await Bun.sleep(5);
  });

  it('不在了的、其实是文件的，说找不到', async () => {
    const { home, folders } = scene();
    writeFileSync(join(home, 'file'), '');
    for (const name of ['gone', 'file'])
      expect(await folders.list({ path: join(home, name) }).catch((error) => error.code)).toBe('path_not_found');
  });

  it('列上一级时不看受保护的位置里面，指进去的链接也不看', async () => {
    const { home, make, list } = scene({ guarded: ['Documents'], privacy: { command: () => ['/usr/bin/false'] } });
    make('Documents/.git', 'Documents/deep', 'code');
    symlinkSync(join(home, 'Documents/deep'), join(home, 'shortcut'));
    expect(await list()).toEqual([
      ['code', false],
      ['Documents', null],
      ['shortcut', null],
    ]);
  });

  it('授权框没人点时几秒内答复，再问还是同一个框；点了允许就列出来', async () => {
    const started = join(tmp, 'asked');
    const allowed = join(tmp, 'allowed');
    const command = () => ['/bin/sh', '-c', `echo x >> '${started}'; while [ ! -e '${allowed}' ]; do sleep 0.02; done`];
    const { make, list } = scene({ guarded: ['Documents'], privacy: { probeMs: 60, command } });
    make('Documents/周报');
    const code = () => list('Documents').catch((error) => error.code);
    expect(await code()).toBe('privacy_pending');
    expect(await code()).toBe('privacy_pending');
    writeFileSync(allowed, '');
    let answer = await code();
    while (answer === 'privacy_pending') answer = await code();
    expect(answer).toEqual([['周报', false]]);
    expect((await Bun.file(started).text()).trim().split('\n')).toHaveLength(1);
  });

  it('点了不允许，说没有权限', async () => {
    const command = () => ['/bin/sh', '-c', 'echo "ls: x: Operation not permitted" >&2; exit 1'];
    const { make, list } = scene({ guarded: ['Documents'], privacy: { command } });
    make('Documents');
    expect(await list('Documents').catch((error) => error.code)).toBe('privacy_denied');
  });
});

describe('fs.places', () => {
  it('只给在的，一个都不打开', async () => {
    const { home, folders, make } = scene({
      guarded: ['Desktop', 'Documents'],
      privacy: { command: () => ['/usr/bin/false'] },
    });
    make('Desktop', 'Documents');
    expect(await folders.places()).toEqual({
      home,
      places: [
        { kind: 'home', path: home },
        { kind: 'desktop', path: join(home, 'Desktop') },
        { kind: 'documents', path: join(home, 'Documents') },
      ],
    });
  });

  it.skipIf(process.platform !== 'darwin')('外接磁盘不含系统盘的链接和系统自己的', async () => {
    const volumes = join(tmp, 'volumes');
    for (const name of ['Backup', '.timemachine', 'com.apple.TimeMachine.localsnapshots'])
      mkdirSync(join(volumes, name), { recursive: true });
    symlinkSync('/', join(volumes, 'Macintosh HD'));
    const { folders } = scene({ volumes });
    expect((await folders.places()).places.filter(({ kind }) => kind === 'volume')).toEqual([
      { kind: 'volume', path: join(volumes, 'Backup') },
    ]);
  });
});

describe('fs.recentFolders', () => {
  /** What the two Agents leave behind: paths under home, with the time each was last used. */
  function used(home: string, claude: Record<string, number | null>, codex: Record<string, number | null> = {}) {
    mkdirSync(join(home, '.codex'), { recursive: true });
    const at = (name: string) => (name.startsWith('/') ? name : join(home, name));
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({ projects: Object.fromEntries(Object.keys(claude).map((name) => [at(name), {}])) }),
    );
    for (const [name, seconds] of Object.entries(claude)) {
      if (seconds === null) continue;
      const dir = join(home, '.claude/projects', at(name).replace(/[^a-zA-Z0-9]/g, '-'));
      mkdirSync(dir, { recursive: true });
      utimesSync(dir, seconds, seconds);
    }
    writeFileSync(
      join(home, '.codex/config.toml'),
      Object.keys(codex).map((name) => `[projects.${JSON.stringify(at(name))}]\ntrust_level = "trusted"\n`).join('\n'),
    );
    const db = new Database(join(home, '.codex/state_5.sqlite'));
    db.run('CREATE TABLE threads (id TEXT, cwd TEXT, updated_at INTEGER)');
    for (const [name, seconds] of Object.entries(codex))
      if (seconds !== null) db.run('INSERT INTO threads VALUES (?, ?, ?)', [name, at(name), seconds]);
    db.close();
  }
  const day = (n: number) => 1_790_000_000 + n * 86_400;
  const recent = async (folders: Folders, home: string) =>
    (await folders.recent()).folders.map(({ path, by, at }) => [
      path.replace(home + '/', ''),
      by,
      at && Date.parse(at) / 1000,
    ]);

  it('两家的合在一起，新的在前；同一个仓库里的几个算一个，没有时间的在最后', async () => {
    const { home, folders, make } = scene();
    make('demo/.git', 'demo/packages/a', 'plain', 'old', 'cli/.git');
    used(home, { 'demo/packages/a': day(1), plain: day(3), old: null }, { demo: day(5), cli: day(2) });
    expect(await recent(folders, home)).toEqual([
      ['demo', 'codex', day(5)],
      ['plain', 'claude', day(3)],
      ['cli', 'codex', day(2)],
      ['old', 'claude', null],
    ]);
  });

  it('不在了的、worktree、临时文件夹、整个个人文件夹和 Vibench 自己的都不列；子模块照列', async () => {
    const { home, folders, make } = scene({ leaveOut: [] });
    make('gone', 'tree', 'module', 'scratch/x', 'keep');
    rmSync(join(home, 'gone'), { recursive: true });
    writeFileSync(join(home, 'tree/.git'), `gitdir: ${home}/keep/.git/worktrees/tree\n`);
    writeFileSync(join(home, 'module/.git'), 'gitdir: ../.git/modules/module\n');
    used(home, { gone: day(1), tree: day(1), module: day(2), 'scratch/x': day(1), keep: day(1), [home]: day(9), '/': day(9) });
    const without = new Folders({ ...folders.options, leaveOut: [join(home, 'scratch')] });
    expect((await recent(without, home)).map(([path]) => path)).toEqual(['module', 'keep']);
  });

  it('受保护的位置里的照列，不去看它', async () => {
    const { home, folders } = scene({ guarded: ['Documents'], privacy: { command: () => ['/usr/bin/false'] } });
    used(home, { 'Documents/not-there': day(1) });
    expect(await recent(folders, home)).toEqual([['Documents/not-there', 'claude', day(1)]]);
  });

  it('没有记录、写坏了、数据库对不上时当作没有', async () => {
    const none = scene();
    expect(await none.folders.recent()).toEqual({ folders: [] });
    const broken = scene();
    broken.make('.codex', 'demo');
    writeFileSync(join(broken.home, '.claude.json'), '{ "projects": ');
    writeFileSync(join(broken.home, '.codex/config.toml'), `[projects.${JSON.stringify(join(broken.home, 'demo'))}]\n`);
    writeFileSync(join(broken.home, '.codex/state_9.sqlite'), 'not a database');
    expect(await recent(broken.folders, broken.home)).toEqual([['demo', 'codex', null]]);
  });

  it('最多这么多个', async () => {
    const { home, folders, make } = scene();
    const names = Array.from({ length: RECENT_FOLDERS_MAX + 5 }, (_, n) => `p${n}`);
    make(...names);
    used(home, Object.fromEntries(names.map((name, n) => [name, day(n)])));
    const listed = await recent(folders, home);
    expect([listed.length, listed[0]![0]]).toEqual([RECENT_FOLDERS_MAX, names.at(-1)!]);
  });
});

describe('fs.createFolder', () => {
  it('建一个新的；已经有东西了、上一级不在了，都说清楚', () => {
    const { home, folders } = scene();
    const make = (parent: string, name: string) => {
      try {
        return folders.create({ parent: join(home, parent), name }).path;
      } catch (error) {
        return (error as { code: string }).code;
      }
    };
    expect(make('', '新项目')).toBe(join(home, '新项目'));
    expect(existsSync(join(home, '新项目'))).toBe(true);
    expect(make('', '新项目')).toBe('file_exists');
    expect(make('gone', 'x')).toBe('path_not_found');
  });
});
