// service-run and an upgrade or a rollback that is under way, was cut short or could not be undone
// (kb/plans/2026-12-23-in-app-update/transaction.md T5, T7, T9): when it holds the Server, when it waits, and that a
// change nobody is working on any more is recovered without anyone running a command. The recovery itself is a fake
// here; recover.test.ts has the real one.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialConfig, writeConfig } from '../../src/admin/config.ts';
import { adminPaths } from '../../src/admin/home.ts';
import { serviceRun, type Clock } from '../../src/admin/launcher.ts';
import type { ServiceName } from '../../src/admin/launchd.ts';
import type { Marker } from '../../src/admin/state.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-sru-');
afterAll(() => work.remove());

const CHILD = join(import.meta.dirname, 'support/child.ts');
const T0 = Date.parse('2026-12-24T03:00:00Z');
const osHome = join(work.path, 'user');
/** With what an upgrade by an older version writes, too: the first one to this version is held as well. */
const MARKER: Marker = {
  kind: 'upgrade',
  phase: 'starting',
  from: '0.16.0-local.1',
  to: '0.16.0-local.2',
  previous: null,
  startedAt: '2026-12-24T02:59:00.000Z',
  snapshot: 'backups/x',
  snapshotMigrations: 2,
  createdVersion: true,
};
const FAILED = { attempts: 1, failedAt: '2026-12-24T02:59:30.000Z', reason: 'ENOSPC' };

let homes = 0;
function makeHome(marker?: object) {
  const home = join(work.path, `h${++homes}`);
  const paths = adminPaths(home);
  mkdirSync(paths.current, { recursive: true });
  mkdirSync(paths.run, { recursive: true });
  const build = 'b'.repeat(40);
  writeFileSync(paths.release, JSON.stringify({ schema: 1, version: MARKER.to, channel: 'local', build }));
  writeFileSync(paths.build, JSON.stringify({ schema: 1, build, migrations: 3 }));
  writeConfig(paths.config, initialConfig({ agentKey: 'k'.repeat(43) }));
  writeFileSync(
    paths.dispatcherToml,
    'server_url = "http://127.0.0.1:4630"\ntoken = "t"\ndispatcher_id = "dsp_host"\n',
  );
  const files = {
    home,
    paths,
    mark: (value: object) => writeFileSync(paths.upgrade, JSON.stringify(value)),
    unmark: () => rmSync(paths.upgrade, { force: true }),
    // This process: it runs, and did so before the file was written.
    lock: () => writeFileSync(paths.lock, `${process.pid}\n`),
    unlock: () => rmSync(paths.lock, { force: true }),
  };
  if (marker) files.mark(marker);
  return files;
}
type Home = ReturnType<typeof makeHome>;

/**
 * Runs the service with a clock that jumps, and says what it did. `at` is what happens at a time (seconds from the
 * start), `begin` what the recovery does once begun.
 */
async function run(
  files: Home,
  service: ServiceName,
  options: {
    at?: Record<number, () => void>;
    begin?: (now: () => number) => void;
    giveUp?: (reason: string) => void;
    problem?: string;
    /** The child; without, it prints its environment and exits. */
    command?: string[];
    /** Ends the wait after this many seconds, as a stop would. */
    stopAt?: number;
  } = {},
) {
  let now = T0;
  const pending = Object.entries(options.at ?? {}).map(([seconds, act]) => ({ due: T0 + Number(seconds) * 1000, act }));
  const clock: Clock = {
    now: () => now,
    sleep: async (ms, signal) => {
      // Lets the child's exit and signals in between two looks.
      await new Promise((resolve) => setImmediate(resolve));
      if (signal?.aborted) return;
      now += ms;
      for (const item of pending.splice(0)) {
        if (item.due <= now) item.act();
        else pending.push(item);
      }
      if (options.stopAt !== undefined && now >= T0 + options.stopAt * 1000) process.emit('SIGTERM', 'SIGTERM');
    },
  };
  const calls: string[] = [];
  const code = await serviceRun({
    service,
    home: files.home,
    osHome,
    hostEnv: { HOME: osHome, PATH: '/usr/bin:/bin' },
    clock,
    probes: { health: async () => true, port: async () => true, portless: async () => null },
    command: options.command ?? [process.execPath, CHILD, 'env'],
    recovery: {
      begin: () => {
        calls.push(`begin ${(now - T0) / 1000}`);
        options.begin?.(() => now);
      },
      giveUp: async (reason) => {
        calls.push('give up');
        options.giveUp?.(reason);
      },
      problem: () => options.problem,
    },
  });
  const log = readFileSync(join(files.paths.logs, `${service}.log`), 'utf8');
  const line = log.split('\n').find((text) => text.includes(' {"'));
  const env = line && (JSON.parse(line.slice(line.indexOf('{'))) as Record<string, string>);
  const boot = JSON.parse(readFileSync(join(files.paths.boot, `${service}.json`), 'utf8'));
  // When the child was started, or the start given up.
  const seconds = (Date.parse(boot.finishedAt) - T0) / 1000;
  return { code, calls, log, env, boot, seconds };
}
const heldBy = (env: Record<string, string> | '' | undefined) =>
  env ? [env.VIBENCH_HELD_BY, env.VIBENCH_LOCAL_DISPATCHER_ID, env.VIBENCH_MIGRATION_BACKUP] : 'not started';
const NOT_HELD = [undefined, undefined, undefined];

describe('the Server', () => {
  test('no marker: started at once, nothing about holding', async () => {
    const files = makeHome();
    const { env, calls, seconds } = await run(files, 'server');
    expect(heldBy(env)).toEqual(NOT_HELD);
    expect(calls).toEqual([]);
    expect(seconds).toBe(0);
  });

  test('a running upgrade starts it: held, for this Mac’s Dispatcher alone', async () => {
    const files = makeHome(MARKER);
    files.lock();
    const { env, calls } = await run(files, 'server');
    expect(heldBy(env)).toEqual([files.paths.upgrade, 'dsp_host', 'off']);
    expect(calls).toEqual([]);
  });

  test('an upgrade without a snapshot of its own leaves the Server’s own copy on', async () => {
    const files = makeHome({ ...MARKER, snapshot: null });
    files.lock();
    expect(heldBy((await run(files, 'server')).env)).toEqual([files.paths.upgrade, 'dsp_host', undefined]);
  });

  test('in the middle of a change: waits for the point where it is to start', async () => {
    const files = makeHome({ ...MARKER, phase: 'switching' });
    files.lock();
    const { env, calls, seconds } = await run(files, 'server', { at: { 40: () => files.mark(MARKER) } });
    expect(heldBy(env)).toEqual([files.paths.upgrade, 'dsp_host', 'off']);
    expect(calls).toEqual([]);
    expect(seconds).toBeGreaterThanOrEqual(40);
  });

  test('cut short: one recovery, and it starts as ever when that is done', async () => {
    const files = makeHome(MARKER);
    const { env, calls, seconds, log } = await run(files, 'server', {
      begin: () => files.lock(),
      at: { 60: () => (files.unmark(), files.unlock()) },
    });
    expect(calls).toEqual(['begin 0']);
    expect(heldBy(env)).toEqual(NOT_HELD);
    expect(seconds).toBeGreaterThanOrEqual(60);
    expect(log).toContain('上次的升级（0.16.0-local.1 → 0.16.0-local.2）没有做完');
  });

  test('stopped by the recovery it began: ends without starting anything', async () => {
    const files = makeHome(MARKER);
    const { code, env, calls } = await run(files, 'server', { begin: () => files.lock(), stopAt: 3 });
    expect([code, env, calls]).toEqual([0, undefined, ['begin 0']]);
  });

  test('the recovery was killed on its way: exits, and the next start begins another', async () => {
    const files = makeHome(MARKER);
    const { code, env, calls, boot } = await run(files, 'server', {
      begin: () => files.mark({ ...MARKER, phase: 'reverting', recovery: { attempts: 1 } }),
    });
    expect([code, env, calls]).toEqual([1, undefined, ['begin 0']]);
    expect(boot).toMatchObject({ ok: false, message: expect.stringContaining('恢复到一半') });
  });

  test('the recovery never got going: given up on the record, then started on what is there', async () => {
    const files = makeHome(MARKER);
    const { env, calls, seconds } = await run(files, 'server', {
      giveUp: (reason) => files.mark({ ...MARKER, recovery: { ...FAILED, reason } }),
    });
    expect(calls).toEqual(['begin 0', 'give up']);
    expect(heldBy(env)).toEqual(NOT_HELD);
    expect(seconds).toBeGreaterThanOrEqual(10);
    expect(JSON.parse(readFileSync(files.paths.upgrade, 'utf8')).recovery.reason).toContain('recover.log');
  });

  test('a recovery that failed before: not tried again, started with its doors open, and the log says so', async () => {
    const files = makeHome({ ...MARKER, phase: 'reverting', recovery: FAILED });
    const { env, calls, log, seconds } = await run(files, 'server');
    expect([heldBy(env), calls, seconds]).toEqual([NOT_HELD, [], 0]);
    expect(log).toContain('ENOSPC');
  });

  test('… but not on a database its program does not know', async () => {
    const files = makeHome({ ...MARKER, recovery: FAILED });
    const { code, env, boot } = await run(files, 'server', { problem: '库有 9 条迁移' });
    expect([code, env]).toEqual([1, undefined]);
    expect(boot).toMatchObject({ ok: false, message: '库有 9 条迁移' });
  });

  test('a marker that cannot be read: said in the log, started as ever', async () => {
    const files = makeHome();
    writeFileSync(files.paths.upgrade, '{');
    const { env, log } = await run(files, 'server');
    expect(heldBy(env)).toEqual(NOT_HELD);
    expect(log).toContain('读不懂');
  });
});

describe('while the Server runs held', () => {
  const held = () => {
    const files = makeHome(MARKER);
    files.lock();
    return files;
  };

  test('the upgrade is confirmed: it goes on running, nothing is begun', async () => {
    const files = held();
    const at = { 5: () => (files.unmark(), files.unlock()) };
    const { code, calls } = await run(files, 'server', { command: ['/bin/sleep', '0.3'], at });
    expect([code, calls]).toEqual([0, []]);
  });

  test('the upgrade dies: recovered from there, once', async () => {
    const files = held();
    const { calls, code } = await run(files, 'server', {
      command: ['/bin/sleep', '60'],
      at: { 5: files.unlock },
      // The recovery takes the lock, then stops the service.
      begin: () => {
        files.lock();
        process.emit('SIGTERM', 'SIGTERM');
      },
    });
    expect([calls, code]).toEqual([['begin 5'], 128 + 15]);
  });

  test.each([
    ['never gets going: given up', undefined, ['begin 5', 'give up'], '重新启动 Server 才会对外开放'],
    ['is killed: another at the next start', { attempts: 1 }, ['begin 5'], '恢复到一半又中断了'],
  ])('… and the recovery %s; the Server is ended, for launchd to start it anew', async (_what, recovery, steps, why) => {
    const files = held();
    const { calls, code, log } = await run(files, 'server', {
      command: ['/bin/sleep', '60'],
      at: { 5: files.unlock },
      begin: () => files.mark({ ...MARKER, ...(recovery && { recovery }) }),
      giveUp: () => files.mark({ ...MARKER, recovery: FAILED }),
    });
    expect([calls, code]).toEqual([steps, 128 + 15]);
    expect(log).toContain(why);
  });
});

describe('the Dispatcher', () => {
  test('a running upgrade starts it: as ever', async () => {
    const files = makeHome(MARKER);
    files.lock();
    const { env, calls } = await run(files, 'dispatcher');
    expect(env).toBeDefined();
    expect(heldBy(env)).toEqual(NOT_HELD);
    expect(calls).toEqual([]);
  });

  test('cut short: only waits; the Server’s service-run is the one that sees to it', async () => {
    const files = makeHome(MARKER);
    const { env, calls, seconds } = await run(files, 'dispatcher', { at: { 90: files.unmark } });
    expect(calls).toEqual([]);
    expect(env).toBeDefined();
    expect(seconds).toBeGreaterThanOrEqual(90);
  });

  test('not started by the recovery’s first moments, when the marker still says starting', async () => {
    const files = makeHome(MARKER);
    const { seconds } = await run(files, 'dispatcher', { at: { 2: files.lock, 30: files.unmark } });
    expect(seconds).toBeGreaterThanOrEqual(30);
  });

  test('a recovery that failed: started, unless its store is gone', async () => {
    const failed = { ...MARKER, recovery: FAILED };
    expect((await run(makeHome(failed), 'dispatcher')).env).toBeDefined();
    const { env, boot } = await run(makeHome(failed), 'dispatcher', { problem: '会话数据不见了' });
    expect(env).toBeUndefined();
    expect(boot).toMatchObject({ ok: false, message: '会话数据不见了' });
  });
});
