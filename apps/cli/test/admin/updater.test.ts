// The updater (kb/plans/2026-12-23-in-app-update/updater.md): downloading and restarting as the web asks for them, each a run
// of a job launchd looks after, and what is left and told when the job is killed at any place. Services, db-tools and
// launchd are in this process (support/instant.ts, support/job-launchd.ts); the public release is a server on this Mac.
import { afterAll, describe, expect, test } from 'bun:test';
import {
  appendFileSync,
  closeSync,
  existsSync,
  ftruncateSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { failureMessage, updatePaths, updateRunOf } from '@vibench/home';
import { Interrupted, type AdminContext } from '../../src/admin/context.ts';
import { scriptedIO } from '../../src/admin/io.ts';
import { decide, readUpdate, type UpdateFile } from '../../src/admin/progress.ts';
import { stagedIn } from '../../src/admin/staged.ts';
import { readMarker, readState, writeState } from '../../src/admin/state.ts';
import { cancel, run, start, webRequest } from '../../src/admin/updater.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { rollback } from '../../src/admin/upgrade.ts';
import { buildPackage, readDb, readStore, type FakePackageOptions } from './support/fake-package.ts';
import { hostFolders, installedOnce, instantHost } from './support/instant.ts';
import { jobLaunchd, type Running } from './support/job-launchd.ts';
import { ourPrograms, releaseSite, SIGNING } from './support/release-site.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-upd-');
afterAll(() => work.remove());
const root = hostFolders(work.path);

const A = '1.3.1';
const B = '1.4.0';
const C = '1.4.1';
const pack = (dir: string, version: string, more: Partial<FakePackageOptions> = {}) =>
  buildPackage(join(work.path, dir), { version, migrations: 3, deviceMigrations: 5, signing: SIGNING, appVersion: '2', ...more });
const installed = installedOnce(
  join(work.path, 'installed'),
  buildPackage(join(work.path, 'a'), { version: A, migrations: 2, deviceMigrations: 4, signing: SIGNING }),
);
const b = pack('b', B);
const c = pack('c', C);
/** Migrates everything, then its Server is not there. */
const broken = pack('broken', B, { start: 'migrate-then-exit' });
const before = { db: { migrations: 2, rows: ['a', 'b'] }, store: { migrations: 4, rows: ['s'] } };

interface HostOptions {
  env?: Record<string, string | undefined>;
  answers?: string[];
}

/** 1.3.1 running, 1.4.0 public, and launchd. `kill`: the places the job dies at, each once, in this order. */
async function updatable(offered = b, { env, answers }: HostOptions = {}) {
  const site = releaseSite();
  site.offer(offered);
  const host = await instantHost(root(), installed, before, {
    system: ourPrograms(),
    config: { 'update.manifest_url': `${site.url}release.json` },
    env: { VIBENCH_UPGRADE_FOREGROUND: undefined, ...env },
    answers,
  });
  await host.services.start('server');
  await host.services.start('dispatcher');
  const { paths } = host.ctx;
  /** What the web would see at each place the job passes, and whether the services run. */
  const passed: Array<{ at: string; told: UpdateFile | undefined; marker: boolean; up: number }> = [];
  const kill: string[] = [];
  const stops: string[] = [];
  const { stop } = host.services;
  host.services.stop = async (service) => (stops.push(service), stop(service));

  const begin = ({ args, env: given, log }: { args: string[]; env: Record<string, string>; log: string }): Running => {
    let killed = false;
    const io = scriptedIO([], { interactive: false });
    io.out = io.err = (text) => appendFileSync(log, text);
    const ctx: AdminContext = {
      ...host.ctx,
      env: { ...given },
      io,
      hooks: {
        phase: (at) => {
          passed.push({ at, told: readUpdate(paths), marker: existsSync(paths.upgrade), up: host.services.running.size });
          if (kill[0] === at) return void kill.shift(), 'crash';
          return killed ? 'crash' : undefined;
        },
      },
    };
    const exited = run(ctx, args.at(-1)!).then(
      () => 'ended' as const,
      (error: unknown) => {
        if (error instanceof Interrupted) return 'killed' as const;
        throw error;
      },
    );
    return { exited, kill: () => void (killed = true) };
  };
  const launchd = jobLaunchd(begin);
  host.ctx.launchctl = launchd.ctl;

  const ask = async (action: 'download' | 'restart', version = B) => {
    const answer = await start(host.ctx, webRequest(action, version));
    if (!answer.ok) throw new Error(`${answer.code}: ${answer.message}`);
    await launchd.settled();
    return readUpdate(paths)!;
  };
  return {
    ...host,
    site,
    launchd,
    passed,
    kill,
    stops,
    ask,
    told: () => readUpdate(paths),
    ready: () => stagedIn(updatePaths(host.home).ready)?.info,
    readyThere: () => existsSync(updatePaths(host.home).ready),
    /** Of the last run. */
    log: () => readFileSync(readUpdate(paths)!.log!, 'utf8'),
    end: () => {
      site.stop();
      host.services.stopAll();
    },
  };
}
type Host = Awaited<ReturnType<typeof updatable>>;

async function withHost(fn: (host: Host) => Promise<void>, ...options: Parameters<typeof updatable>): Promise<void> {
  const host = await updatable(...options);
  try {
    await fn(host);
  } finally {
    host.end();
  }
}

function expectVersion({ ctx, home, services, launchd }: Host, version: string): void {
  const { paths } = ctx;
  expect(readlinkSync(paths.current)).toBe(`versions/${version}`);
  expect(readFileSync(join(paths.bin, 'vibench.version'), 'utf8')).toBe(`${version}\n`);
  const [db, store] = [readDb(home), readStore(home)];
  if (version === A) expect([db, store]).toEqual([before.db, before.store]);
  else expect([db.migrations, db.rows, store.migrations, store.rows]).toEqual([3, ['a', 'b'], 5, ['s']]);
  expect([...services.running].sort()).toEqual(['dispatcher', 'server']);
  expect(existsSync(paths.upgrade)).toBe(false);
  expect(existsSync(paths.lock)).toBe(false);
  expect(launchd.running()).toBe(false);
  // Nothing half-made anywhere.
  expect(readdirSync(paths.versions).filter((name) => name.startsWith('.') && name !== '.ready')).toEqual([]);
  expect(readdirSync(paths.run).filter((name) => /^(download|precheck)-/.test(name))).toEqual([]);
}

describe('downloading, then restarting, each when the web says so', () => {
  test('the download leaves the services alone and nothing running; the restart comes any time later', () =>
    withHost(async (host) => {
      const { site, stops, launchd } = host;
      const started = await host.ask('download');
      expect(updateRunOf(started)).toEqual({
        id: expect.any(String),
        kind: 'download',
        from: A,
        to: B,
        notes: `${B} 的说明`,
        skipped: [],
        log: join(host.ctx.paths.logs, `upgrade-${started.id}.log`),
        state: 'succeeded',
        step: 'checking',
        download: null,
        startedAt: expect.any(Number),
        finishedAt: expect.any(Number),
        restartLimitMs: 0,
        failure: null,
      });
      expect(host.log()).toEndWith('DONE 0\n');
      expect(host.ready()).toMatchObject({ version: B, from: A, notes: `${B} 的说明`, affectsPhone: false });
      expect(stops).toEqual([]);
      expectVersion(host, A);
      expect(launchd.jobs).toHaveLength(1);

      const asked = site.downloads();
      const restarted = await host.ask('restart');
      expect(restarted).toMatchObject({ kind: 'upgrade', from: A, to: B, state: 'succeeded', notes: `${B} 的说明` });
      expect(restarted.id).not.toBe(started.id);
      expect(site.downloads()).toBe(asked);
      expect(host.readyThere()).toBe(false);
      expect(readState(host.ctx.paths)).toMatchObject({ current: B, previous: A });
      expectVersion(host, B);
      // The program that stays the same whatever becomes of bin/ (P2), and nothing in its environment but what it needs.
      const { args, env } = launchd.jobs[1]!;
      const program = join(host.ctx.paths.versions, A, 'bin', 'vibench');
      expect(args).toEqual(['/bin/sh', program, '__update', 'run', 'restart', restarted.id]);
      const { HOME, PATH, VIBENCH_LAUNCHCTL } = host.ctx.env;
      expect(env).toEqual({ HOME, PATH, VIBENCH_LAUNCHCTL, VIBENCH_HOME: host.home } as Record<string, string>);
      for (const file of ['update.json', 'updater.plist', `../logs/upgrade-${restarted.id}.log`])
        expect(statSync(join(host.ctx.paths.run, file)).mode & 0o777).toBe(0o600);
    }));

  test('the web is told before the connection goes, and what came of it before the Server opens its doors', () =>
    withHost(async (host) => {
      await host.ask('download');
      host.passed.length = 0;
      await host.ask('restart');
      const seen = host.passed.map(({ at, told, marker, up }) => [at, told!.state, told!.step, marker, up]);
      expect(seen).toEqual([
        ['checked', 'running', 'checking', false, 2],
        ['stopping', 'running', 'restarting', true, 2],
        ['snapshotting', 'running', 'restarting', true, 0],
        ['snapshotted', 'running', 'restarting', true, 0],
        ['switching', 'running', 'restarting', true, 0],
        ['placed', 'running', 'restarting', true, 0],
        ['starting', 'running', 'restarting', true, 0],
        ['recorded', 'running', 'confirming', true, 2],
        ['told', 'succeeded', 'confirming', true, 2],
      ]);
      // Both ways there and back: each 40 s to stop and 1 s for each of two services in both versions.
      expect(host.passed[1]!.told!.restartLimitMs).toBe(84_000);
    }));

  test('a version that does not start: the old one is back, what was downloaded is gone', () =>
    withHost(async (host) => {
      await host.ask('download');
      host.passed.length = 0;
      const told = await host.ask('restart');
      expect(told).toMatchObject({ state: 'failed', step: 'reverting' });
      expect(told.failure).toEqual({
        code: 'start_server',
        outcome: 'reverted',
        message: `${B} 没能正常启动，已经自动换回。数据没有变化。`,
      });
      expect(host.passed.find(({ at }) => at === 'reverting')!.told).toMatchObject({ state: 'running', step: 'reverting' });
      expect(host.readyThere()).toBe(false);
      expect(host.log()).toContain(`升级没有成功（Server 1 秒内没有起来`);
      expect(host.log()).toEndWith('DONE 1\n');
      expectVersion(host, A);
    }, broken));

  test('while 1.4.0 waits, 1.4.1 is downloaded: 1.4.0 can be restarted into until then', () =>
    withHost(async (host) => {
      await host.ask('download');
      host.site.offer(c);
      host.passed.length = 0;
      await host.ask('download', C);
      expect(host.passed.map(({ at }) => at)).toContain('ready-dropped');
      expect(host.ready()?.version).toBe(C);
      await expect(host.ask('restart')).rejects.toThrow('update_not_ready');
      await host.ask('restart', C);
      expectVersion(host, C);
    }));
});

// One after another: at the same time each of the many would count the work of all others in its own five seconds.
describe('the job is killed', () => {
  const [GETTING, KEPT] = [['downloaded', 'unpacked', 'verified', 'rehearsed', 'described', 'ready-dropped'], ['ready']];

  test.each(GETTING)('while downloading, in %s: nothing changed, nothing half-made, and it can be tried again', (place) =>
    withHost(async (host) => {
      host.kill.push(place);
      const told = await host.ask('download');
      expect(told).toMatchObject({ state: 'failed', failure: { code: 'crashed', outcome: 'unchanged' } });
      expect(told.failure!.message).toBe(`更新程序意外停止。什么都没动，还是 ${A}。`);
      expect(host.launchd.jobs).toHaveLength(2);
      expect(host.readyThere()).toBe(false);
      expect(host.stops).toEqual([]);
      expect(host.log()).toEndWith('DONE 1\n');
      expectVersion(host, A);
      expect(await host.ask('download')).toMatchObject({ state: 'succeeded' });
      expect(host.ready()?.version).toBe(B);
    }),
  );

  test.each(KEPT)('in %s, with everything done but saying so: it is there, and said', (place) =>
    withHost(async (host) => {
      host.kill.push(place);
      expect(await host.ask('download')).toMatchObject({ state: 'succeeded', failure: null });
      expect(host.ready()?.version).toBe(B);
      expectVersion(host, A);
    }),
  );

  test('while 1.4.0 waits and 1.4.1 comes: 1.4.0 is there whole, but for the moment it is replaced', () =>
    withHost(async (host) => {
      await host.ask('download');
      host.site.offer(c);
      for (const place of GETTING.slice(0, -1)) {
        host.kill.push(place);
        expect(await host.ask('download', C)).toMatchObject({ to: C, state: 'failed' });
        expect(host.ready()?.version).toBe(B);
      }
      host.kill.push('ready-dropped');
      await host.ask('download', C);
      expect(host.readyThere()).toBe(false);
    }));

  test('in the checks before the restart: nothing was stopped, the downloaded version goes on waiting', () =>
    withHost(async (host) => {
      await host.ask('download');
      host.kill.push('checked');
      const told = await host.ask('restart');
      expect(told.failure).toEqual({
        code: 'crashed',
        outcome: 'unchanged',
        message: '更新程序意外停止，还没有重启。数据没有变化。',
      });
      expect(host.stops).toEqual([]);
      expect(host.ready()?.version).toBe(B);
      expectVersion(host, A);
    }));

  const STOPPED = ['stopping', 'snapshotting', 'snapshotted', 'switching', 'placed', 'starting'];
  const UNDOING = ['reverting', 'stores-restored', 'database-restored', 'switched-back', 'cleared'];
  test.each([
    ...STOPPED.map((place) => [place]),
    ...STOPPED.flatMap((place) => UNDOING.map((again) => [place, again])),
  ])('in %s, and undoing it in %s: back on the old version, and that is what the web reads', (...places) =>
    withHost(async (host) => {
      await host.ask('download');
      host.kill.push(...places.filter(Boolean));
      const told = await host.ask('restart');
      expect(host.kill).toEqual([]);
      expect(told).toMatchObject({ state: 'failed', failure: { outcome: 'reverted' } });
      expect(told.failure!.message).toBe(`${B} 没能正常启动，已经自动换回。数据没有变化。`);
      expect(host.readyThere()).toBe(false);
      expect(host.log()).toEndWith('DONE 1\n');
      expectVersion(host, A);
      // It is a version like any other to try again.
      await host.ask('download');
      await host.ask('restart');
      expectVersion(host, B);
    }),
  );

  test.each(UNDOING)('while a version that does not start is undone, in %s: the same', (place) =>
    withHost(async (host) => {
      await host.ask('download');
      host.kill.push(place);
      expect(await host.ask('restart')).toMatchObject({ state: 'failed', failure: { outcome: 'reverted' } });
      expect(host.readyThere()).toBe(false);
      expectVersion(host, A);
    }, broken),
  );

  test.each(['recorded', 'told'])('in %s, the new version confirmed: it went through', (place) =>
    withHost(async (host) => {
      await host.ask('download');
      host.kill.push(place);
      expect(await host.ask('restart')).toMatchObject({ state: 'succeeded', failure: null });
      expect(host.readyThere()).toBe(false);
      expect(readState(host.ctx.paths)).toMatchObject({ current: B, previous: A });
      expectVersion(host, B);
    }),
  );
});

describe('going back does not work either', () => {
  test('the web reads it before the Server opens: stuck, on the new version, and nothing more can be started', () =>
    withHost(async (host) => {
      const { paths } = host.ctx;
      await host.ask('download');
      // The copy of the database to put back is gone by the time it is needed.
      const { stop, start: up } = host.services;
      let stopped = 0;
      host.services.stop = async (service) => {
        if (++stopped === 3) rmSync(join(host.home, readMarker(paths)!.snapshot!, 'vibench.sqlite'));
        return stop(service);
      };
      const opened: Array<UpdateFile | undefined> = [];
      host.services.start = async (service) => {
        if (stopped > 2) opened.push(host.told());
        return up(service);
      };
      const told = await host.ask('restart');
      const failure = {
        code: 'start_server',
        outcome: 'stuck',
        message: `换回 ${A} 没有成功，现在先用 ${B} 运行。要留下它还是再换回，请在这台 Mac 的终端里选。`,
      };
      expect(told).toMatchObject({ state: 'failed', failure });
      expect(opened.length).toBeGreaterThan(0);
      for (const seen of opened) expect(seen).toMatchObject({ state: 'failed', failure });
      expect(readMarker(paths)!.recovery!.failedAt).toBeString();
      for (const action of ['download', 'restart'] as const)
        await expect(host.ask(action)).rejects.toThrow('busy: 上次的升级');
      expect(host.told()).toMatchObject({ failure });
    }, broken));
});

/** What P11 and P12 say of each reason: does it stop anything, and does what was downloaded go on waiting. */
describe('checked once more before the restart', () => {
  const PETABYTE = 2 ** 50;
  const ready = (host: Host) => updatePaths(host.home).ready;
  const cases: Array<[string, (host: Host) => void, Record<string, unknown>, boolean]> = [
    [
      'a file was changed',
      (host) => appendFileSync(join(ready(host), 'package/web/index.html'), 'x'),
      { code: 'damaged', message: '文件坏了或被删了。什么都没动，请重新下载。' },
      false,
    ],
    [
      'a file is gone',
      (host) => rmSync(join(ready(host), 'package/web/index.html')),
      { code: 'damaged', message: '文件坏了或被删了。什么都没动，请重新下载。' },
      false,
    ],
    [
      'the signature does not hold any more',
      (host) => void (host.ctx.system.run = () => ({ code: 1, stdout: '' })),
      { code: 'verify', message: `已经删掉。什么都没动，还是 ${A}。` },
      false,
    ],
    [
      'it was taken back',
      (host) => host.site.offer(b, { version: '1.3.9', archive: 'vibench-1.3.9-darwin-arm64.tar.gz' }),
      { code: 'withdrawn', message: `下载好的已经删掉。什么都没动，还是 ${A}。` },
      false,
    ],
    [
      'the disk is full',
      (host) => {
        const fd = openSync(join(host.ctx.paths.data, 'vibench.sqlite-wal'), 'w');
        ftruncateSync(fd, PETABYTE);
        closeSync(fd);
      },
      {
        code: 'disk',
        message: expect.stringMatching(/^还差 \d{7}\.\d GB。什么都没动，下载好的留着，腾出空间再点。$/),
      },
      true,
    ],
  ];
  test.each(cases)('%s', (_what, change, failure, waits) =>
    withHost(async (host) => {
      await host.ask('download');
      change(host);
      const told = await host.ask('restart');
      expect(told).toMatchObject({ kind: 'upgrade', state: 'failed', step: 'checking', failure: { ...failure, outcome: 'unchanged' } });
      expect(host.stops).toEqual([]);
      expect(host.ready()?.version).toBe(waits ? B : undefined);
      expect(host.readyThere()).toBe(waits);
      rmSync(join(host.ctx.paths.data, 'vibench.sqlite-wal'), { force: true });
      expectVersion(host, A);
    }),
  );

  test('the site cannot be reached, or has a newer one: it is installed', async () => {
    for (const offered of [undefined, c])
      await withHost(async (host) => {
        await host.ask('download');
        host.site.offer(offered);
        await host.ask('restart');
        expectVersion(host, B);
      });
  });

  test('tried on the data again only when the last time is over ten minutes ago', () =>
    withHost(async (host) => {
      const made = host.ctx.runtime.dbTools!('');
      let tried = 0;
      let fails = false;
      host.ctx.runtime = {
        ...host.ctx.runtime,
        dbTools: () => ({
          ...made,
          migrateCheck: (...args) => {
            tried++;
            if (fails) throw new Error('在库的拷贝上演练新版本的迁移失败');
            return made.migrateCheck(...args);
          },
        }),
      };
      const { ready: dir, readyInfo } = updatePaths(host.home);
      const waited = (ms: number) => {
        const info = JSON.parse(readFileSync(readyInfo, 'utf8'));
        writeFileSync(readyInfo, JSON.stringify({ ...info, checkedAt: Date.now() - ms }));
      };
      await host.ask('download');
      expect(tried).toBe(1);
      fails = true;
      waited(11 * 60_000);
      const told = await host.ask('restart');
      expect(told.failure).toEqual({
        code: 'rehearse',
        outcome: 'unchanged',
        message: `已经删掉下载好的。什么都没动，还是 ${A}。`,
      });
      expect([tried, host.stops, existsSync(dir)]).toEqual([2, [], false]);
      fails = false;
      await host.ask('download');
      expect(tried).toBe(3);
      fails = true;
      waited(9 * 60_000);
      await host.ask('restart');
      expect(tried).toBe(3);
      expectVersion(host, B);
    }));

  test('upgraded or rolled back in a terminal since: what was downloaded for the other version goes', () =>
    withHost(async (host) => {
      await host.ask('download');
      host.ctx.env.VIBENCH_UPGRADE_FOREGROUND = '1';
      await upgrade(host.ctx, { from: c.archive, yes: true, force: false });
      expect(host.readyThere()).toBe(false);
      await expect(host.ask('restart')).rejects.toThrow('update_not_ready');
      await rollback(host.ctx, { yes: true });
      expect(host.told()).toMatchObject({ kind: 'rollback', from: C, to: A, state: 'succeeded', notes: null, log: null });
      expectVersion(host, A);
    }));

  test('the version installed is not the one it was checked against: not begun, and dropped by the next change', () =>
    withHost(async (host) => {
      await host.ask('download');
      const { paths } = host.ctx;
      const state = readState(paths);
      writeState(paths, { ...state, current: '1.3.0' });
      await expect(host.ask('restart')).rejects.toThrow('update_not_ready');
      writeState(paths, state);
    }));
});

describe('asked for', () => {
  test('ten times at once, downloads or restarts: done once', () =>
    withHost(async (host) => {
      for (const action of ['download', 'restart'] as const) {
        const answers = await Promise.all(Array.from({ length: 10 }, () => start(host.ctx, webRequest(action, B))));
        expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
        for (const answer of answers) if (!answer.ok) expect(answer.code).toBe('busy');
        await host.launchd.settled();
        expect(host.told()).toMatchObject({ state: 'succeeded' });
      }
      expect(host.site.downloads()).toBe(1);
      expect(host.launchd.jobs).toHaveLength(2);
      expectVersion(host, B);
    }));

  test('while the job that was asked for has not begun yet; one that never does is not waited for', () =>
    withHost(async (host) => {
      const { ctl } = host.launchd;
      // launchd takes its time.
      host.ctx.launchctl = { ...ctl, bootstrap: () => {} };
      const first = await start(host.ctx, webRequest('download', B));
      expect(first.ok).toBe(true);
      expect(await start(host.ctx, webRequest('download', B))).toMatchObject({ ok: false, code: 'busy' });
      expect(host.told()).toMatchObject({ state: 'running', id: first.ok && first.id });
      host.ctx.launchctl = ctl;
      const ago = new Date(Date.now() - 20_000);
      utimesSync(updatePaths(host.home).progress, ago, ago);
      expect(await host.ask('download')).toMatchObject({ state: 'succeeded' });
    }));

  test('what cannot be begun is refused, and nothing is written or registered', () =>
    withHost(async (host) => {
      const refused = async (request: Parameters<typeof start>[1]) => {
        const answer = await start(host.ctx, request);
        return answer.ok ? answer : [answer.code, answer.message];
      };
      expect(await refused(webRequest('restart', B))).toEqual(['update_not_ready', `${B} 没有下载好，或者已经不能用了`]);
      expect(await refused(webRequest('download', C))).toEqual(['update_changed', `可以更新的已经不是 ${C} 了`]);
      host.site.offer(b, { minUpgradeFrom: '1.3.5' });
      expect(await refused(webRequest('download', B))).toEqual([
        'needs_earlier_version',
        '请先用 ~/.vibench/bin/vibench upgrade --from <包> 升到 1.3.5',
      ]);
      host.site.offer(b);
      const { system } = host.ctx;
      host.ctx.system = ourPrograms({ outputs: { '/usr/bin/sw_vers -productVersion': '14.8.3' } });
      expect(await refused(webRequest('download', B))).toEqual([
        'macos_too_old',
        'Vibench 需要 macOS 15 或更新版本，这台是 macOS 14.8.3',
      ]);
      host.ctx.system = system;
      const { ctl } = host.launchd;
      host.ctx.launchctl = { ...ctl, bootstrap: () => { throw new Error('launchctl bootstrap 失败（125）'); } };
      expect(await refused(webRequest('download', B))).toEqual([
        'launchd_failed',
        '后台更新程序没有启动：launchctl bootstrap 失败（125）',
      ]);
      expect(host.told()).toBeUndefined();
      const theirs = { state: 'running', path: '/elsewhere/run/updater.plist', program: '/elsewhere/bin/vibench' };
      host.ctx.launchctl = { ...ctl, print: (label) => (label === 'com.vibench.updater' ? theirs : undefined) };
      expect(String(await refused(webRequest('download', B)))).toContain('com.vibench.updater 属于另一份安装');
      expect(host.launchd.jobs).toEqual([]);
      expect(host.site.downloads()).toBe(0);
    }));

  test('ten logs are kept', () =>
    withHost(async (host) => {
      host.site.offer(undefined);
      host.ctx.waits = { retries: [], beforeStop: 0 };
      for (let i = 0; i < 12; i++) await host.ask('download');
      expect(host.told()).toMatchObject({ failure: { code: 'download', message: `网络断了，自动重试了 3 次。什么都没动，还是 ${A}。` } });
      const logs = readdirSync(host.ctx.paths.logs).filter((name) => name.startsWith('upgrade-'));
      expect(logs).toHaveLength(10);
      expect(logs).toContain(`upgrade-${host.told()!.id}.log`);
    }));
});

describe('cancelled', () => {
  test('before the restart has begun: nothing was stopped, the downloaded version goes on waiting', () =>
    withHost(async (host) => {
      await host.ask('download');
      // As if the user pressed it while the checks were running.
      const { ctx } = host;
      const run = await start(ctx, webRequest('restart', B));
      if (!run.ok) throw new Error(run.message);
      expect(await cancel(ctx)).toEqual({ ok: true });
      expect(host.told()).toMatchObject({ id: run.id, state: 'cancelled', failure: null });
      expect(host.stops).toEqual([]);
      expect(host.ready()?.version).toBe(B);
      expectVersion(host, A);
      expect(await cancel(ctx)).toMatchObject({ ok: false, code: 'not_running' });
      await host.ask('restart');
      expectVersion(host, B);
    }));

  test('once the restart has been decided it goes on, and the web is told', () =>
    withHost(async (host) => {
      await host.ask('download');
      const answers: unknown[] = [];
      const { stop } = host.services;
      host.services.stop = async (service) => {
        answers.push(await cancel(host.ctx));
        return stop(service);
      };
      await host.ask('restart');
      expect(answers).toEqual([
        { ok: false, code: 'not_cancellable', message: '已经开始重启，不能取消了' },
        { ok: false, code: 'not_cancellable', message: '已经开始重启，不能取消了' },
      ]);
      expectVersion(host, B);
    }));

  test('of the two who decide at the same time the first has it', () =>
    withHost(async (host) => {
      const { paths } = host.ctx;
      await host.ask('download');
      expect([decide(paths, 'x', 'go on'), decide(paths, 'x', 'cancel'), decide(paths, 'x', 'go on')]).toEqual(Array(3).fill('go on'));
      expect([decide(paths, 'y', 'cancel'), decide(paths, 'y', 'go on')]).toEqual(['cancel', 'cancel']);
    }));
});

describe('at a terminal', () => {
  const plain = { yes: true, force: false };

  test('downloads here, has the job restart, prints what it says', () =>
    withHost(async (host) => {
      await upgrade(host.ctx, plain);
      expect(host.told()).toMatchObject({ kind: 'upgrade', state: 'succeeded', notes: `${B} 的说明`, log: expect.any(String) });
      expect(host.launchd.jobs).toHaveLength(1);
      expect(host.io.stdout).toContain(`稳定版 ${A} → ${B}`);
      expect(host.io.stdout).toContain(`已升级到 ${B}`);
      expect(host.io.stdout).not.toContain('DONE');
      expectVersion(host, B);
    }));

  test('what every version skipped changed is printed before the question, the newest first, and told after it', () =>
    withHost(
      async (host) => {
        const older = [
          { version: '1.3.5', notes: '- 三\u001b[31m' },
          { version: '1.3.2', notes: '- 二' },
          { version: A, notes: '- 装着的' },
        ];
        host.site.offer(b, { recent: older });
        const skipped = older.slice(0, 2);
        await expect(upgrade(host.ctx, { yes: false, force: false })).rejects.toThrow('没有确认');
        expect(host.io.stdout).toBe(
          `稳定版 ${A} → ${B}\n${B}\n${B} 的说明\n\n1.3.5\n- 三[31m\n\n1.3.2\n- 二\n`,
        );
        expect(host.told()).toMatchObject({ kind: 'download', skipped });
        expect(host.ready()).toMatchObject({ version: B, skipped });
        // The site is not asked again for what is known already.
        host.site.offer(undefined);
        const again = await host.ask('restart');
        expect(again).toMatchObject({ kind: 'upgrade', state: 'succeeded', notes: `${B} 的说明`, skipped });
      },
      b,
      { answers: ['n'] },
    ));

  describe('with devices whose programs are not there yet', () => {
    const pi = { name: '树莓派', platform: 'linux-arm64' };
    const attached = `vibench-devices-${B}-linux-arm64.json`;
    const notice = `${B} 已发布，正在等 Linux 设备的程序，好了会在网页上提示你。现在就更新的话，「树莓派」可能连不上，要等程序好了才能重新连上。\n`;
    const asks = '不等了，现在就更新吗？ [y/N] ';

    test('says so and asks; no: nothing is downloaded; yes: it goes on', () =>
      withHost(
        async (host) => {
          host.services.status = { otherDevices: [pi] };
          await expect(upgrade(host.ctx, { yes: false, force: false })).rejects.toThrow('没有确认，什么都没有改');
          expect(host.io.stderr).toEndWith(notice + asks);
          expect(host.site.downloads()).toBe(1);
          expect(host.site.asked).toContain(attached);
          expect(host.told()).toBeUndefined();
          await upgrade(host.ctx, { yes: false, force: false });
          expect(host.io.asked).toEqual([asks, asks, '继续吗？ [y/N] ']);
          expectVersion(host, B);
        },
        b,
        { answers: ['n', 'y', 'y'] },
      ));

    test('--yes does not wait, and says it all the same; nobody to answer: it stops before the download', () =>
      withHost(async (host) => {
        host.services.status = { otherDevices: [pi, { name: '旧 iMac', platform: 'darwin-x64' }] };
        host.ctx.io = scriptedIO([], { interactive: false });
        await expect(upgrade(host.ctx, { yes: false, force: false })).rejects.toThrow('没有终端可以确认，不等就加 --yes');
        expect(host.told()).toBeUndefined();
        const io = scriptedIO([], { interactive: false });
        host.ctx.io = io;
        await upgrade(host.ctx, plain);
        expect(io.stderr).toContain(`${B} 已发布，正在等 Linux 设备和 Intel Mac 的程序`);
        expect(io.stderr).toContain('「树莓派」和「旧 iMac」可能连不上');
        expectVersion(host, B);
      }));

    test('there, or public together with it: nothing to say', () =>
      withHost(async (host) => {
        host.services.status = { otherDevices: [pi] };
        const check = async () => {
          const io = scriptedIO();
          await upgrade({ ...host.ctx, io }, { check: true, json: true, yes: false, force: false });
          return JSON.parse(io.stdout).waiting;
        };
        expect(await check()).toEqual({ platforms: ['linux-arm64'], devices: ['树莓派'] });
        host.site.offer(b, { devices: ['linux-arm64'] });
        expect(await check()).toBeNull();
        host.site.offer(b);
        host.site.attached.push(attached);
        expect(await check()).toBeNull();
      }));

    test('a day later the Server offers it: not asked any more, only told who is cut off', () =>
      withHost(
        async (host) => {
          const update = { latest: { version: B }, waiting: { version: B } };
          host.services.status = { otherDevices: [pi], update };
          await upgrade(host.ctx, { yes: false, force: false });
          expect(host.io.asked).toEqual(['继续吗？ [y/N] ']);
          expect(host.io.stderr).toContain(
            `${B} 还没有 Linux 设备的程序。更新后「树莓派」可能连不上，要等程序好了或下一版才能重新连上。\n`,
          );
        },
        b,
        { answers: ['y'] },
      ));
  });

  test('no: it stays, for the web or the next time, which does not download again', () =>
    withHost(
      async (host) => {
        await expect(upgrade(host.ctx, { yes: false, force: false })).rejects.toThrow('没有确认，什么都没有改');
        expect(host.io.stderr).toContain('已下载好，之后在网页上点「重启更新」，或再运行 `~/.vibench/bin/vibench upgrade`');
        expect(host.ready()?.version).toBe(B);
        expect(host.told()).toMatchObject({ kind: 'download', state: 'succeeded', log: null });
        const { version, archive } = host.site.manifest as { version: string; archive: string };
        await upgrade(host.ctx, { yes: false, force: false });
        expect(host.site.asked.filter((name) => name === archive)).toHaveLength(1);
        expectVersion(host, version);
      },
      b,
      { answers: ['n', 'y'] },
    ));

  test('a package of one’s own does not wait anywhere: gone after a no, and after it did not start', () =>
    withHost(
      async (host) => {
        const own = { from: broken.archive, force: false };
        await expect(upgrade(host.ctx, { ...own, yes: false })).rejects.toThrow('没有确认');
        expect(host.io.stderr).not.toContain('已下载好');
        expectVersion(host, A);
        await expect(upgrade(host.ctx, { ...own, yes: true })).rejects.toThrow(
          `没有更新成功。${B} 没能正常启动，已经自动换回。数据没有变化。`,
        );
        expect(host.io.stdout).toContain('升级没有成功（Server 1 秒内没有起来');
        expect(host.told()).toMatchObject({ kind: 'upgrade', notes: null, failure: { outcome: 'reverted' } });
        expect(host.readyThere()).toBe(false);
        expectVersion(host, A);
        expect(await cancel(host.ctx)).toMatchObject({ code: 'not_running' });
      },
      b,
      { answers: ['n'] },
    ));

  test('launchd does not take the job: here, as before there was one', () =>
    withHost(async (host) => {
      host.ctx.launchctl = { ...host.launchd.ctl, bootstrap: () => { throw new Error('no gui session'); } };
      await upgrade(host.ctx, { ...plain, from: b.archive });
      expect(host.io.stderr).toContain('no gui session\n改在这个终端里升级，做完之前不要关掉它。');
      expect(host.told()).toMatchObject({ kind: 'upgrade', state: 'succeeded', log: null });
      expectVersion(host, B);
    }));

  test('the job has the terminal’s proxies and what it lets through, and the web’s has none', () =>
    withHost(
      async (host) => {
        await upgrade(host.ctx, plain);
        expect(host.told()!.request.env).toEqual({ HTTPS_PROXY: 'http://127.0.0.1:9', VIBENCH_ALLOW_SIGNER_CHANGE: '1' });
        expect(readFileSync(join(host.ctx.paths.run, 'updater.plist'), 'utf8')).not.toContain('127.0.0.1:9');
      },
      b,
      { env: { HTTPS_PROXY: 'http://127.0.0.1:9', VIBENCH_ALLOW_SIGNER_CHANGE: '1', VIBENCH_AGENT_KEY: 'secret' } },
    ));
});

// The public repository only has the plans that were approved for it (kb/docs/public-snapshot.md).
const pages = join(import.meta.dirname, '../../../../kb/plans/2026-12-23-in-app-update/pages.md');
test.skipIf(!existsSync(pages))('what the user is told is what pages.md「没成功」says, and its first sentence stands on its own', () => {
  const text = readFileSync(pages, 'utf8');
  const table = text.split('| `failure.code` | 标题 | 第二行 | 按钮 |\n')[1]!.split('\n\n')[0]!;
  const rows = table.split('\n').slice(1).map((line) => line.split('|').map((cell) => cell.trim()));
  const said = (start: string) => {
    const row = rows.find((cells) => cells[1]!.startsWith(start));
    return /^「(.+)」$/.exec(row?.[3] ?? '')?.[1];
  };
  const run = { kind: 'download', from: A, to: B } as const;
  const upgrading = { ...run, kind: 'upgrade' } as const;
  const missing = 2.1e9;
  const same = [
    [failureMessage(run, { code: 'download', outcome: 'unchanged' }), said('`download`')],
    [failureMessage(run, { code: 'verify', outcome: 'unchanged' }), said('`verify`')],
    [failureMessage(run, { code: 'disk', outcome: 'unchanged', missing }), said('`disk`，下载前')],
    [failureMessage(upgrading, { code: 'disk', outcome: 'unchanged', missing }), said('`disk`，重启前')],
    [failureMessage(run, { code: 'rehearse', outcome: 'unchanged' }), said('`rehearse`')],
    [failureMessage(upgrading, { code: 'damaged', outcome: 'unchanged' }), said('`damaged`')],
    [failureMessage(upgrading, { code: 'withdrawn', outcome: 'unchanged' }), said('`withdrawn`')],
    [failureMessage(run, { code: 'crashed', outcome: 'unchanged' }), said('`crashed`')],
    [failureMessage(run, { code: 'interrupted', outcome: 'unchanged' }), said('`crashed`')],
    ...(['start_server', 'start_dispatcher', 'device_store', 'crashed', 'stop'] as const).map((code) => [
      failureMessage(upgrading, { code, outcome: 'reverted' }),
      said('其余，换回过'),
    ]),
  ];
  for (const [ours, theirs] of same) expect(ours!).toBe(theirs!);
  for (const code of ['crashed', 'interrupted', 'stop'] as const)
    expect(failureMessage(upgrading, { code, outcome: 'unchanged' })).toEndWith('数据没有变化。');
  for (const outcome of ['stuck', 'down'] as const)
    expect(failureMessage(upgrading, { code: 'start_server', outcome })).not.toContain('数据没有变化');
});
