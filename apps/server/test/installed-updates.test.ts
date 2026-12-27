import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UpdateRun } from '@vibench/http';
import type { MonitorStateMessage } from '@vibench/protocol';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { afterAll, beforeEach, describe, expect, it } from '@vibench/test-kit';
import { loadConfig } from '../src/config.ts';
import { startUpdates } from '../src/domain/update-check.ts';
import { InstalledUpdates, type UpdateIO } from '../src/domain/updates.ts';
import { loadFixture } from './support/fixtures.ts';
import { startSession, startTestServer } from './support/harness.ts';
import { openStream } from './support/stream.ts';
import { waitFor } from './support/wait.ts';

// The Server's side of an update (updater.md 实施步骤 6). `vibench __update` is a stand-in here that writes what the real
// one does; the real one is tested in apps/cli/test/admin/updater.test.ts, and both read the files with @vibench/home.

const work = realpathSync(mkdtempSync(join(tmpdir(), 'vb-updates-')));
afterAll(() => rmSync(work, { recursive: true, force: true }));
let count = 0;

const url = 'https://example.org/release.json';
const manifest = (version: string, more: object = {}) => ({
  schema: 1,
  channel: 'stable',
  version,
  notes: `${version} 的更新`,
  build: 'a'.repeat(40),
  contentId: 'b'.repeat(64),
  sha256: 'c'.repeat(64),
  archive: 'app.tar.gz',
  size: 123,
  apiVersion: API_VERSION,
  tunnelVersion: TUNNEL_VERSION,
  ...more,
});

const EMPTY: UpdateRun = {
  id: 'r1',
  kind: 'download',
  from: '1.3.1',
  to: '1.4.0',
  notes: null,
  skipped: [],
  log: null,
  state: 'running',
  step: 'downloading',
  download: null,
  startedAt: 0,
  finishedAt: null,
  restartLimitMs: 0,
  failure: null,
};

interface FixtureOptions {
  channel?: string;
  macos?: string;
}

function fixture({ channel = 'stable', macos = '26.0' }: FixtureOptions = {}) {
  const root = join(work, String(++count));
  mkdirSync(join(root, 'run'), { recursive: true });
  let clock = 1_000_000;
  let offered = manifest('1.4.0');
  let requests = 0;
  let pushes = 0;
  let timer: { fn: () => void; at: number } | undefined;
  let answer: ((args: string[]) => Promise<string>) | undefined;
  const asked: string[] = [];
  const file = (name: string) => join(root, name);
  const run = (more: Partial<UpdateRun> & { by?: string; schema?: number } = {}) => {
    const { by = 'web', ...rest } = more;
    writeFileSync(file('run/update.json'), JSON.stringify({ schema: 1, ...EMPTY, request: { by, env: { SECRET: 's' } }, ...rest }));
  };
  const ready = (version: string, more: object = {}) => {
    mkdirSync(file('versions/.ready'), { recursive: true });
    const info = { schema: 1, version, from: '1.3.1', contentId: 'c', notes: 'n', affectsPhone: true, downloadedAt: 7, checkedAt: 7 };
    writeFileSync(file('versions/.ready/ready.json'), JSON.stringify({ ...info, ...more }));
  };
  const dropReady = () => rmSync(file('versions/.ready'), { recursive: true, force: true });
  /** This process has it, or nobody. */
  const lock = (held: boolean) =>
    held ? writeFileSync(file('run/vibench.lock'), `${process.pid}\n`) : rmSync(file('run/vibench.lock'), { force: true });
  const checks = startUpdates(
    { version: '1.3.1', update: { channel, check: true, url } },
    {
      now: () => clock,
      schedule: () => () => {},
      async release() {
        requests += 1;
        return JSON.stringify(offered);
      },
    },
  );
  /** Takes a moment, as a process does, and then does what the updater would. */
  const updater = async ([verb, action, , version]: string[]) => {
    await Promise.resolve();
    if (verb === 'cancel') run({ ...JSON.parse(readFileSync(file('run/update.json'), 'utf8')), state: 'cancelled', finishedAt: clock });
    else run({ to: version, kind: action === 'download' ? 'download' : 'upgrade', step: action === 'download' ? 'downloading' : 'checking' });
    return '{"ok":true,"id":"r1"}\n';
  };
  const io: UpdateIO = {
    now: () => clock,
    schedule(fn, ms) {
      const mine = { fn, at: clock + ms };
      timer = mine;
      return () => {
        if (timer === mine) timer = undefined;
      };
    },
    run(_install, args) {
      asked.push(args.join(' '));
      return (answer ?? updater)(args);
    },
    macos: async () => macos,
  };
  const updates = new InstalledUpdates({
    install: { root, env: {} },
    checks,
    impact: () => ({ working: 0, waiting: 0, resumes: true }),
    changed: () => (pushes += 1),
    logger: { info() {}, warn() {}, error: (message, fields) => expect.unreachable(`${message} ${JSON.stringify(fields)}`) },
    io,
  });
  return {
    ...{ root, file, updates, checks, run, ready, dropReady, lock, asked },
    requests: () => requests,
    offer: (version: string, more?: object) => (offered = manifest(version, more)),
    refuse(code: string, message = '原因') {
      answer = async () => `${JSON.stringify({ ok: false, code, message })}\n`;
    },
    answerWith: (fn: typeof answer) => (answer = fn),
    /** How often the web was told in `ms`; every look that is due on the way happens. */
    pass(ms: number): number {
      const before = pushes;
      const end = clock + ms;
      while (timer && timer.at <= end) {
        clock = timer.at;
        timer.fn();
      }
      clock = end;
      return pushes - before;
    },
    pushed: () => pushes,
    now: () => clock,
  };
}

const codeOf = (action: Promise<unknown>) =>
  action.then(
    () => 'ok',
    ({ status, code }: { status: number; code: string }) => `${status} ${code}`,
  );

let f: ReturnType<typeof fixture>;
beforeEach(() => {
  f = fixture();
});

describe('从网页更新：看到的', () => {
  it('没有更新过：只有检查的结果，能开始', async () => {
    f.updates.start();
    await f.updates.check();
    expect(f.updates.view()).toEqual({
      current: '1.3.1',
      latest: { version: '1.4.0', notes: '1.4.0 的更新', skipped: [], affectsPhone: false },
      waiting: null,
      checkedAt: f.now(),
      error: null,
      daily: true,
      blocked: null,
      ready: null,
      impact: { working: 0, waiting: 0, resumes: true },
      run: null,
    });
  });

  it('进度只给网页自己的字段；读不懂的进度当作没有', () => {
    f.run({ step: 'checking' });
    expect(f.updates.view().run).toEqual({ ...EMPTY, step: 'checking' });
    f.run({ schema: 2 });
    expect(f.updates.view().run).toBeNull();
    writeFileSync(f.file('run/update.json'), '{"schema":1,');
    expect(f.updates.view().run).toBeNull();
  });

  it('下载好的：对不上现在的版本、已经撤回的都不算', async () => {
    f.ready('1.4.0');
    const ready = { version: '1.4.0', notes: 'n', affectsPhone: true, downloadedAt: 7 };
    expect(f.updates.view().ready).toEqual({ ...ready, skipped: [] });
    const skipped = [{ version: '1.3.5', notes: '- 一' }];
    f.ready('1.4.0', { skipped });
    expect(f.updates.view().ready).toEqual({ ...ready, skipped });
    f.ready('1.4.0', { from: '1.3.0' });
    expect(f.updates.view().ready).toBeNull();
    f.ready('1.4.1');
    expect(f.updates.view().ready?.version).toBe('1.4.1');
    await f.updates.check();
    expect(f.updates.view().ready).toBeNull();
    f.offer('1.10.0');
    await f.updates.check();
    expect(f.updates.view().ready?.version).toBe('1.4.1');
  });

  it('没人在做超过 15 秒算意外停止；中间有人接手就重新算', () => {
    f.updates.start();
    f.run({ by: 'web' });
    f.pass(10_000);
    f.lock(true);
    f.pass(1000);
    f.lock(false);
    f.pass(15_000);
    expect(f.updates.view().run?.state).toBe('running');
    const before = f.pushed();
    f.pass(1000);
    expect(f.updates.view().run).toMatchObject({
      state: 'failed',
      failure: { code: 'crashed', outcome: 'unchanged', message: '更新程序意外停止。什么都没动，还是 1.3.1。' },
    });
    expect(f.updates.view().blocked).toBeNull();
    expect(f.pushed()).toBe(before + 1);
  });

  const cases: [string, FixtureOptions, (f: ReturnType<typeof fixture>) => void, string | null, string | null][] = [
    ['网页自己在下载，能取消', {}, (f) => (f.run(), f.lock(true)), null, null],
    ['网页自己在重启前检查，能取消', {}, (f) => (f.run({ kind: 'upgrade', step: 'checking' }), f.lock(true)), null, null],
    ['已经开始重启', {}, (f) => (f.run({ kind: 'upgrade', step: 'restarting' }), f.lock(true)), 'busy', '~/.vibench/bin/vibench upgrade'],
    ['终端在更新', {}, (f) => (f.run({ by: 'terminal' }), f.lock(true)), 'busy', '~/.vibench/bin/vibench upgrade'],
    ['另一个管理命令', {}, (f) => f.lock(true), 'busy', '~/.vibench/bin/vibench upgrade'],
    ['更新刚结束，还在收尾', {}, (f) => (f.run({ state: 'succeeded', finishedAt: f.now() - 1000 }), f.lock(true)), null, null],
    ['中断了没人收拾', {}, (f) => writeFileSync(f.file('run/upgrade.json'), '{}'), 'unfinished', '~/.vibench/bin/vibench upgrade --recover'],
    [
      '恢复自己失败，更新程序还没退出',
      {},
      (f) => {
        writeFileSync(f.file('run/upgrade.json'), '{"recovery":{"attempts":1,"failedAt":"2026-12-24"}}');
        f.run({ state: 'failed', finishedAt: 1, failure: { code: 'start_server', message: '。', outcome: 'stuck' } });
        f.lock(true);
      },
      'unfinished',
      '~/.vibench/bin/vibench upgrade --recover',
    ],
    ['自己编译的', { channel: 'local' }, () => {}, 'own_build', null],
    ['自己编译的也要先收拾', { channel: 'local' }, (f) => writeFileSync(f.file('run/upgrade.json'), '{}'), 'unfinished', '~/.vibench/bin/vibench upgrade --recover'],
    ['macOS 太旧', { macos: '14.7' }, () => {}, 'macos_too_old', null],
  ];
  it.each(cases)('不能从网页开始的原因：%s', async (_name, options, prepare, code, command) => {
    const f = fixture(options);
    f.updates.start();
    await Promise.resolve();
    prepare(f);
    const { blocked } = f.updates.view();
    expect([blocked?.code ?? null, blocked?.command ?? null]).toEqual([code, command]);
    if (!code) return;
    expect(blocked!.message).toMatch(/。$/);
    f.ready('1.5.0');
    for (const action of ['download', 'restart'] as const)
      expect(await codeOf(f.updates[action]('1.5.0'))).toBe('409 update_blocked');
    expect(f.asked).toEqual([]);
  });

  it('要先更新到中间的版本：不能下载；已经下载好的那一版照样能重启', async () => {
    f.offer('1.6.0', { minUpgradeFrom: '1.5.0' });
    await f.updates.check();
    expect(f.updates.view().blocked).toEqual({
      code: 'needs_earlier_version',
      message: '1.6.0 不能从 1.3.1 直接更新，要先更新到 1.5.0。',
      command: '~/.vibench/bin/vibench upgrade',
    });
    expect(await codeOf(f.updates.download('1.6.0'))).toBe('409 update_blocked');
    f.ready('1.5.0');
    expect(f.updates.view().blocked).toBeNull();
    expect(await codeOf(f.updates.restart('1.5.0'))).toBe('ok');
    f.offer('1.6.0', { minUpgradeFrom: '1.3.1' });
    f.dropReady();
    f.run({ state: 'cancelled', finishedAt: 1 });
    await f.updates.check();
    expect(f.updates.view().blocked).toBeNull();
  });
});

describe('从网页更新：做的', () => {
  it('同时来 10 个下载、10 个重启，各只做一次', async () => {
    const downloads = await Promise.all(Array.from({ length: 10 }, () => f.updates.download('1.4.0')));
    expect(f.asked).toEqual(['start download --expect 1.4.0']);
    for (const { run } of downloads) expect(run).toMatchObject({ kind: 'download', to: '1.4.0', state: 'running' });
    f.run({ state: 'succeeded', finishedAt: 1 });
    f.ready('1.4.0');
    expect(await codeOf(f.updates.download('1.4.0'))).toBe('ok');
    await Promise.all(Array.from({ length: 10 }, () => f.updates.restart('1.4.0')));
    expect(f.asked).toEqual(['start download --expect 1.4.0', 'start restart --expect 1.4.0']);
  });

  it('取消和重启同时到：先到的先做完，后到的看到的是做完以后的', async () => {
    f.ready('1.4.0');
    const [restarted, cancelled] = await Promise.all([f.updates.restart('1.4.0'), f.updates.cancel()]);
    expect([restarted.run?.state, cancelled.run?.state]).toEqual(['running', 'cancelled']);
    expect(cancelled.ready?.version).toBe('1.4.0');
    const [, again] = await Promise.all([f.updates.cancel(), f.updates.restart('1.4.0')]);
    expect(again.run?.state).toBe('running');
    expect(f.asked).toEqual(['start restart --expect 1.4.0', 'cancel', 'start restart --expect 1.4.0']);
  });

  it('自己叫起来的更新程序拿着锁，不说成别的管理命令在运行', async () => {
    const seen: unknown[] = [];
    f.answerWith(async () => {
      f.lock(true);
      seen.push(f.updates.view().blocked);
      return JSON.stringify({ ok: false, code: 'update_changed', message: '' });
    });
    await codeOf(f.updates.download('1.4.0'));
    expect(seen).toEqual([null]);
    expect(f.updates.view().blocked?.code).toBe('busy');
  });

  it('下载 1.4.1 时点重启到 1.4.0：先取消那次下载', async () => {
    f.ready('1.4.0');
    f.run({ to: '1.4.1' });
    expect((await f.updates.restart('1.4.0')).run).toMatchObject({ kind: 'upgrade', to: '1.4.0' });
    expect(f.asked).toEqual(['cancel', 'start restart --expect 1.4.0']);
  });

  it('……取消之前它刚好下载完，等着的已经是 1.4.1，不装用户没看到的那一版', async () => {
    f.ready('1.4.0');
    f.run({ to: '1.4.1' });
    f.answerWith(async () => {
      f.ready('1.4.1');
      f.run({ to: '1.4.1', state: 'succeeded', finishedAt: 1 });
      return JSON.stringify({ ok: false, code: 'not_cancellable', message: '已经下载好了，不用取消' });
    });
    expect(await codeOf(f.updates.restart('1.4.0'))).toBe('409 update_not_ready');
    expect(f.asked).toEqual(['cancel']);
    f.run({ to: '1.4.1' });
    expect((await f.updates.cancel()).ready?.version).toBe('1.4.1');
  });

  it('正在做别的时不插队：下载另一版 409，没下载好的不能重启', async () => {
    f.run({ to: '1.4.1' });
    expect(await codeOf(f.updates.download('1.4.0'))).toBe('409 update_blocked');
    expect(await codeOf(f.updates.restart('1.4.0'))).toBe('409 update_not_ready');
    f.ready('1.4.1');
    expect(await codeOf(f.updates.restart('1.4.0'))).toBe('409 update_not_ready');
    expect(f.asked).toEqual([]);
  });

  it('终端在下载同一版时不另外开始，也不能在网页上取消；已经开始重启的也不能', async () => {
    f.run({ by: 'terminal' });
    expect(await codeOf(f.updates.download('1.4.0'))).toBe('ok');
    expect(await codeOf(f.updates.cancel())).toBe('409 update_not_cancellable');
    f.run({ kind: 'upgrade', step: 'restarting' });
    expect(await codeOf(f.updates.cancel())).toBe('409 update_not_cancellable');
    f.run({ kind: 'upgrade', step: 'checking' });
    f.refuse('not_cancellable', '已经开始重启，不能取消了');
    expect(await codeOf(f.updates.cancel())).toBe('409 update_not_cancellable');
    f.run({ state: 'succeeded', finishedAt: 1 });
    expect(await codeOf(f.updates.cancel())).toBe('ok');
    expect(f.asked).toEqual(['cancel']);
  });

  it('清单里的已经换了：回答之前先重新查，之后读到的就是新的', async () => {
    await f.updates.check();
    f.offer('1.4.1');
    f.refuse('update_changed');
    expect(await codeOf(f.updates.download('1.4.0'))).toBe('409 update_changed');
    expect(f.updates.view().latest?.version).toBe('1.4.1');
    expect(f.requests()).toBe(2);
  });

  it.each([
    ['busy', '409 update_blocked'],
    ['needs_earlier_version', '409 update_blocked'],
    ['macos_too_old', '409 update_blocked'],
    ['update_not_ready', '409 update_not_ready'],
    ['launchd_failed', '502 update_start_failed'],
  ])('更新程序拒绝 %s：%s', async (code, answer) => {
    f.ready('1.4.0');
    f.refuse(code, '更新程序说的原因');
    const refused = await f.updates.restart('1.4.0').catch((error: Error) => error);
    expect((refused as Error).message).toContain('更新程序说的原因');
    expect(await codeOf(f.updates.restart('1.4.0'))).toBe(answer);
  });

  it('没有启动起来、答的不是 JSON：502，写明什么都没改和终端里的命令，之后还能再试', async () => {
    for (const broken of [
      async () => {
        throw new Error('EACCES');
      },
      async () => 'Segmentation fault',
    ]) {
      f.answerWith(broken);
      const error = await f.updates.download('1.4.0').catch((error: unknown) => error);
      expect(error).toMatchObject({ status: 502, code: 'update_start_failed' });
      expect((error as Error).message).toBe('后台更新程序没有启动。什么都没改，可以在这台 Mac 的终端运行 ~/.vibench/bin/vibench upgrade。');
    }
    f.answerWith(undefined);
    expect(await codeOf(f.updates.download('1.4.0'))).toBe('ok');
  });

  it('手动检查：和每天那次撞上时只请求一次；关掉每天的检查也能用；自己编译的不能', async () => {
    await Promise.all([f.updates.check(), f.checks.checkNow(), f.updates.check()]);
    expect(f.requests()).toBe(1);
    const off = startUpdates(
      { version: '1.3.1', update: { channel: 'stable', check: false, url } },
      { now: () => 5, schedule: () => expect.unreachable(), release: async () => JSON.stringify(manifest('1.4.0')) },
    );
    await off.checkNow();
    expect([off.daily, off.read().latest?.version]).toEqual([false, '1.4.0']);
    const own = fixture({ channel: 'local' });
    expect(await codeOf(own.updates.check())).toBe('409 update_blocked');
    expect(own.requests()).toBe(0);
  });
});

describe('从网页更新：推送', () => {
  it('阶段和结果变了马上推，下载的多少最多每秒一次，没变不推', () => {
    f.updates.start();
    expect(f.pass(10_000)).toBe(0);
    f.lock(true);
    f.run({ by: 'terminal' });
    expect(f.pass(2000)).toBe(1);
    let received = 0;
    let told = 0;
    for (let i = 0; i < 20; i++) {
      f.run({ by: 'terminal', download: { received: (received += 10), size: 1000 } });
      told += f.pass(500);
    }
    expect(told).toBeGreaterThanOrEqual(9);
    expect(told).toBeLessThanOrEqual(11);
    f.run({ by: 'terminal', step: 'checking' });
    expect(f.pass(500)).toBe(1);
    expect(f.pass(5000)).toBe(0);
    f.run({ by: 'terminal', state: 'succeeded', finishedAt: f.now() });
    f.ready('1.4.0');
    f.lock(false);
    expect(f.pass(500)).toBe(1);
    f.dropReady();
    expect(f.pass(2000)).toBe(1);
    expect(f.pass(60_000)).toBe(0);
  });

  it('开始、取消、查到新版都马上推，不等下一次看；关掉以后不再看', async () => {
    f.updates.start();
    await f.updates.check();
    expect(f.pushed()).toBe(1);
    await f.updates.download('1.4.0');
    expect(f.pushed()).toBe(2);
    await f.updates.cancel();
    expect(f.pushed()).toBe(3);
    f.updates.close();
    // One that was still on its way does not begin to look again.
    await f.updates.cancel();
    f.run({ to: '1.5.0' });
    expect(f.pass(60_000)).toBe(0);
  });
});

it('安装版的 Server：从接口走到真的子进程，它只拿到四个环境变量；网页收到推送', async () => {
  const root = join(work, 'installed');
  mkdirSync(join(root, 'run'), { recursive: true });
  mkdirSync(join(root, 'bin'));
  const record = JSON.stringify({ schema: 1, ...EMPTY, request: { by: 'web' } });
  writeFileSync(
    join(root, 'bin', 'vibench'),
    `#!/bin/sh\n/usr/bin/env > "$VIBENCH_HOME/run/env"\necho "$@" > "$VIBENCH_HOME/run/args"\necho '${record}' > "$VIBENCH_HOME/run/update.json"\necho '{"ok":true,"id":"r1"}'\n`,
  );
  chmodSync(join(root, 'bin', 'vibench'), 0o755);
  const { install } = loadConfig({
    ...{ VIBENCH_AGENT_KEY: 'secret-key', VIBENCH_INSTALL_ROOT: root, HOME: '/Users/me', PATH: '/usr/bin:/bin' },
    ...{ VIBENCH_PUSH_PROXY: 'http://127.0.0.1:9', VIBENCH_VERSION: '1.3.1', SSH_AUTH_SOCK: '/tmp/agent' },
  });
  const server = await startTestServer({
    ...{ install, version: '1.3.1', autoResume: true },
    update: { channel: 'stable', check: false, url },
  });
  const stream = await openStream(server);
  const { status, body } = await server.api.post('/api/update/download', { version: '1.4.0' });
  expect(status).toBe(202);
  expect(body).toMatchObject({ run: EMPTY, blocked: null, impact: { working: 0, waiting: 0, resumes: true } });
  await stream.waitForEvent('update.changed');
  expect(readFileSync(join(root, 'run', 'args'), 'utf8')).toBe('__update start download --expect 1.4.0\n');
  const env = readFileSync(join(root, 'run', 'env'), 'utf8').trim().split('\n').sort();
  // sh adds these three itself.
  expect(env.filter((line) => !/^(PWD|SHLVL|_)=/.test(line))).toEqual([
    'HOME=/Users/me',
    'PATH=/usr/bin:/bin',
    `VIBENCH_HOME=${root}`,
  ]);
  await stream.close();
});

it('重启会打断的：这台 Mac 上工作中的和在等的各几条，照最近一次采样', async () => {
  const install = { root: join(work, 'impact'), env: {} };
  const server = await startTestServer({ install, version: '1.3.1', autoResume: false });
  const impact = async () => (await server.api.get('/api/update')).body.impact;
  const { dispatcher, sessionId } = await startSession(server);
  expect(await impact()).toEqual({ working: 0, waiting: 0, resumes: false });
  const sample = loadFixture<MonitorStateMessage>('monitor.state');
  const [group] = sample.processes;
  dispatcher.send({ ...sample, processes: [{ ...group, sessionId, held: true }] });
  await waitFor(async () => (await impact()).working === 1, 'the sample');
  expect(await impact()).toEqual({ working: 1, waiting: 0, resumes: false });
});

it('临时 HOME 里的安装：更新程序沿用它的替身 launchctl', () => {
  const env = { VIBENCH_AGENT_KEY: 'k', VIBENCH_INSTALL_ROOT: '/t/h', VIBENCH_LAUNCHCTL: '/t/launchctl', HOME: '/t' };
  expect(loadConfig(env).install?.env).toMatchObject({ HOME: '/t', VIBENCH_HOME: '/t/h', VIBENCH_LAUNCHCTL: '/t/launchctl' });
  expect(loadConfig({ VIBENCH_AGENT_KEY: 'k' }).install).toBeUndefined();
});
