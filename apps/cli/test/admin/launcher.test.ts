// `vibench service-run <server|dispatcher>`, what the two LaunchAgents run (spec T7, C2): the restart
// back-off of service-run restart back-off with an injected clock, the waits for the Server and the
// Claude proxy, the environment rebuilt from a whitelist, timestamped and rotated logs, and stop signals
// forwarded to the child only. The child is test/admin/support/child.ts; signals go to a service-run in
// a process of its own (support/service-run-entry.ts).
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { initialConfig, setValue, writeConfig, type HostConfig } from '../../src/admin/config.ts';
import {
  childEnv,
  defaultProbes,
  nextRestart,
  proxyTarget,
  restartDelay,
  resetRestart,
  RotatingLog,
  serviceRun as runService,
  serviceRunCommand,
  type Clock,
  type Probes,
  type ServiceRunOptions,
} from '../../src/admin/launcher.ts';
import type { Recovery } from '../../src/admin/underway.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vibench-admin-launcher-');
afterAll(() => work.remove());

const KEY = 'k'.repeat(43);
const BUILD = 'b'.repeat(40);
const VERSION = '0.16.0-local.202611131200';
const CHILD = join(import.meta.dirname, 'support/child.ts');
const ENTRY = join(import.meta.dirname, 'support/service-run-entry.ts');
const T0 = Date.parse('2026-11-13T12:00:00Z');
const osHome = join(work.path, 'user');

/** No test here has a change cut short: service-run-upgrade.test.ts. */
const recovery: Recovery = {
  begin: () => expect.unreachable('no recovery here'),
  giveUp: async () => expect.unreachable('no recovery here'),
  problem: () => undefined,
};
const serviceRun = (options: Omit<ServiceRunOptions, 'recovery'>) => runService({ ...options, recovery });

let homes = 0;
/** An installed home: current/ with its manifests, config.toml, and dispatcher.toml when given. */
function makeHome(change: (config: HostConfig) => HostConfig = (config) => config, dispatcherToml?: string): string {
  const root = join(work.path, `home-${++homes}`);
  mkdirSync(join(root, 'current'), { recursive: true });
  writeFileSync(
    join(root, 'current/release.json'),
    JSON.stringify({ schema: 1, version: VERSION, channel: 'local', build: BUILD }),
  );
  writeFileSync(join(root, 'current/build.json'), JSON.stringify({ schema: 1, build: BUILD, migrations: 3 }));
  writeConfig(join(root, 'config.toml'), change(initialConfig({ agentKey: KEY })));
  if (dispatcherToml !== undefined) writeFileSync(join(root, 'dispatcher.toml'), dispatcherToml);
  return root;
}

function fakeClock(): Clock & { sleeps: number[] } {
  let now = T0;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    sleeps,
  };
}

const HOST_ENV = { HOME: osHome, PATH: '/usr/bin:/bin', USER: 'someone', LOGNAME: 'someone', TMPDIR: '/tmp/x/' };
const log = (home: string, service = 'server') => readFileSync(join(home, 'logs', `${service}.log`), 'utf8');
const boot = (home: string, service = 'server') =>
  JSON.parse(readFileSync(join(home, 'run/boot', `${service}.json`), 'utf8'));

/** Probes that never succeed, recording their calls; overridden per test. */
function probes(changes: Partial<Probes> = {}): Probes & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    health: async (port) => (calls.push(`health ${port}`), false),
    port: async (host, port) => (calls.push(`port ${host} ${port}`), false),
    portless: async (args) => (calls.push(`portless ${args.join(' ')}`), null),
    ...changes,
  };
}

describe('restart back-off (service-run restart back-off)', () => {
  test('5·2^(n-1) seconds for starts less than a minute apart, at most 300; a minute up resets it', async () => {
    const file = join(work.path, 'restart-seq');
    const clock = fakeClock();
    const delays: number[] = [];
    for (let i = 0; i < 10; i++) {
      delays.push((await restartDelay(file, clock)).delaySeconds);
      await clock.sleep(10_000); // the child crashes 10 s after it started
    }
    expect(delays).toEqual([0, 5, 10, 20, 40, 80, 160, 300, 300, 300]);
    await clock.sleep(60_000);
    expect(await restartDelay(file, clock)).toEqual({ delaySeconds: 0, autoRestarts: 10 });
    expect(readFileSync(file, 'utf8')).toBe(
      `last_start=${clock.now() / 1000}\nstreak=0\nauto_restarts=10\nlast_auto_restart=${clock.now() / 1000}\n`,
    );
  });

  test('the same numbers as the shell script it replaces', () => {
    expect(nextRestart(undefined, 1000)).toEqual({ delay: 0, streak: 0, autoRestarts: 0 });
    const state = { lastStart: 1000, streak: 0, autoRestarts: 4, lastAutoRestart: 900 };
    expect(nextRestart(state, 1059)).toEqual({ delay: 5, streak: 1, autoRestarts: 5 });
    expect(nextRestart(state, 1060)).toEqual({ delay: 0, streak: 0, autoRestarts: 5 });
    expect(nextRestart({ ...state, streak: 7 }, 1001)).toEqual({ delay: 300, streak: 7, autoRestarts: 5 });
  });

  test('a damaged record counts as a first start, with a warning; reset removes the record', async () => {
    const file = join(work.path, 'restart-bad');
    writeFileSync(file, 'last_start=abc\n');
    expect(await restartDelay(file, fakeClock())).toEqual({
      delaySeconds: 0,
      autoRestarts: 0,
      warning: expect.stringMatching(/重启记录/),
    });
    const home = join(work.path, 'reset-home');
    mkdirSync(join(home, 'run/restart'), { recursive: true });
    writeFileSync(join(home, 'run/restart/server'), '');
    resetRestart(home, 'server');
    resetRestart(home, 'server');
    expect(existsSync(join(home, 'run/restart/server'))).toBe(false);
  });

  test('service-run waits the delay before starting the child', async () => {
    const home = makeHome();
    mkdirSync(join(home, 'run/restart'), { recursive: true });
    writeFileSync(
      join(home, 'run/restart/server'),
      `last_start=${T0 / 1000 - 10}\nstreak=1\nauto_restarts=1\nlast_auto_restart=0\n`,
    );
    const clock = fakeClock();
    const code = await serviceRun({
      service: 'server',
      home,
      osHome,
      hostEnv: HOST_ENV,
      clock,
      probes: probes(),
      command: [process.execPath, CHILD, 'exit', '0'],
    });
    expect(code).toBe(0);
    expect(clock.sleeps).toEqual([10_000]);
    expect(boot(home)).toMatchObject({ ok: true, delaySeconds: 10, autoRestarts: 2 });
  });
});

describe('the environment, rebuilt from a whitelist', () => {
  const host = {
    ...HOST_ENV,
    SHELL: '/bin/zsh',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    SSH_AUTH_SOCK: '/private/tmp/agent.sock',
    VIBENCH_SESSION: 's',
    VIBENCH_SESSION_AUTH: 'a',
    VIBENCH_URL: 'http://x',
    VIBENCH_DISPATCHER_SECRET: 'secret',
    VIBENCH_HOME: '/elsewhere',
    CLAUDECODE: '1',
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    NODE_OPTIONS: '--inspect',
    npm_config_user_agent: 'pnpm',
    PC_PORT_NUM: '4629',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    ANTHROPIC_API_KEY: 'from-the-shell',
    XPC_SERVICE_NAME: 'x',
  };

  test('the Server: account, PATH, locale and serverEnv(); nothing of the caller', () => {
    expect(childEnv('server', host, { server: { VIBENCH_PORT: '4630' } })).toEqual({
      HOME: osHome,
      PATH: '/usr/bin:/bin',
      USER: 'someone',
      LOGNAME: 'someone',
      TMPDIR: '/tmp/x/',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      VIBENCH_PORT: '4630',
    });
  });

  test('the Dispatcher: also what its plist says of its job', () => {
    const plist = { ...host, VIBENCH_PROCESS_TYPE: 'Interactive' };
    expect(childEnv('dispatcher', plist, { home: osHome, osHome }).VIBENCH_PROCESS_TYPE).toBe('Interactive');
    expect(childEnv('server', plist, {})).not.toHaveProperty('VIBENCH_PROCESS_TYPE');
  });

  test('only the Server receives the explicit sampler kill switch', () => {
    const off = { VIBENCH_PERF_SAMPLER: 'off' };
    expect(childEnv('server', off, {})).toEqual(off);
    expect(childEnv('server', { VIBENCH_PERF_SAMPLER: 'typo' }, {})).toEqual({});
    expect(childEnv('dispatcher', off, {})).toEqual({});
  });

  test('the Dispatcher: also SHELL and SSH_AUTH_SOCK, agent_env, and VIBENCH_HOME only for a non-default home', () => {
    const agentEnv = { HTTPS_PROXY: 'http://127.0.0.1:7897', CODEX_HOME: '/c' };
    const expected = {
      HOME: osHome,
      PATH: '/usr/bin:/bin',
      USER: 'someone',
      LOGNAME: 'someone',
      SHELL: '/bin/zsh',
      TMPDIR: '/tmp/x/',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      SSH_AUTH_SOCK: '/private/tmp/agent.sock',
      ...agentEnv,
    };
    expect(childEnv('dispatcher', host, { agentEnv, home: join(osHome, '.vibench'), osHome })).toEqual(expected);
    expect(childEnv('dispatcher', host, { agentEnv, home: '/Volumes/v', osHome })).toEqual({
      ...expected,
      VIBENCH_HOME: '/Volumes/v',
    });
  });

  test('what the Server process really gets', async () => {
    const home = makeHome((config) => setValue(config, 'agent_env.HTTPS_PROXY', 'http://127.0.0.1:7897'));
    const code = await serviceRun({
      service: 'server',
      home,
      osHome,
      hostEnv: host,
      clock: fakeClock(),
      probes: probes(),
      command: [process.execPath, CHILD, 'env'],
    });
    expect(code).toBe(0);
    const line = log(home)
      .split('\n')
      .find((text) => text.includes(' {"'))!;
    const env = JSON.parse(line.slice(line.indexOf('{')));
    expect(Object.keys(env).sort()).toEqual(
      [
        'HOME',
        'LANG',
        'LC_ALL',
        'LOGNAME',
        'PATH',
        'TMPDIR',
        'USER',
        'VIBENCH_AGENT_KEY',
        'VIBENCH_BUILD_ID',
        'VIBENCH_CLAUDE_API_LOOPBACK',
        'VIBENCH_COOKIE_SECURE',
        'VIBENCH_DB_PATH',
        'VIBENCH_PERF_DIR',
        'VIBENCH_DEVICE_BINARIES_DIR',
        'VIBENCH_DIRECT_PORT',
        'VIBENCH_HOST',
        'VIBENCH_INSTALL_ROOT',
        'VIBENCH_PORT',
        'VIBENCH_RELAY_STATE_DIR',
        'VIBENCH_RESOURCE_DIR',
        'VIBENCH_KEEP_VERSIONS',
        'VIBENCH_KEEP_SNAPSHOTS',
        'VIBENCH_CHANNEL',
        'VIBENCH_UPDATE_CHECK',
        'VIBENCH_UPDATE_MANIFEST_URL',
        'VIBENCH_VERSION',
        'VIBENCH_WEB_DIST',
        'VIBENCH_WEB_ORIGIN',
        'VIBENCH_WEB_PORT',
      ].sort(),
    );
    expect(env).toMatchObject({
      VIBENCH_CLAUDE_API_LOOPBACK: 'true',
      VIBENCH_CHANNEL: 'local',
      VIBENCH_VERSION: VERSION,
      VIBENCH_KEEP_VERSIONS: '3',
      VIBENCH_KEEP_SNAPSHOTS: '5',
      VIBENCH_BUILD_ID: BUILD,
      VIBENCH_DB_PATH: join(home, 'data/vibench.sqlite'),
      VIBENCH_INSTALL_ROOT: home,
      VIBENCH_DEVICE_BINARIES_DIR: join(home, 'device-binaries', VERSION),
      VIBENCH_DIRECT_PORT: '4632',
    });
  });

  test('what the Dispatcher process really gets', async () => {
    const home = makeHome(
      (config) => setValue(config, 'agent_env.HTTPS_PROXY', 'http://127.0.0.1:7897'),
      'claude_proxy = "none"\n',
    );
    const code = await serviceRun({
      service: 'dispatcher',
      home,
      osHome,
      hostEnv: host,
      clock: fakeClock(),
      probes: probes({ health: async () => true }),
      command: [process.execPath, CHILD, 'env'],
    });
    expect(code).toBe(0);
    const line = log(home, 'dispatcher')
      .split('\n')
      .find((text) => text.includes(' {"'))!;
    const env = JSON.parse(line.slice(line.indexOf('{')));
    expect(env).toEqual({
      HOME: osHome,
      PATH: '/usr/bin:/bin',
      USER: 'someone',
      LOGNAME: 'someone',
      SHELL: '/bin/zsh',
      TMPDIR: '/tmp/x/',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      SSH_AUTH_SOCK: '/private/tmp/agent.sock',
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      VIBENCH_HOME: home,
    });
  });

  test('upgraded local Dispatcher keeps its pairing and selects the owner socket without a proof in its environment', async () => {
    const token = 'synthetic-old-pairing-token';
    const direct = 'http://127.0.0.1:4630';
    for (const [enabled, override, ownerSocket] of [
      [true, undefined, true],
      [false, undefined, undefined],
      [true, 'https://paired.example:4631', undefined],
    ] as const) {
      const toml = `server_url = "${override ?? direct}"\ntoken = "${token}"\nclaude_proxy = "none"\n`;
      const home = makeHome((config) => {
        // Its old config lacks the local setting. Its default takes effect on upgrade.
        delete config.values['server.claude_api_local'];
        if (!enabled) config = setValue(config, 'server.claude_api_local', 'false');
        return config;
      }, toml);
      expect(
        await serviceRun({
          service: 'dispatcher',
          home,
          osHome,
          hostEnv: { ...host, VIBENCH_LOCAL_DISPATCHER_PROOF: 'also-ignored', VIBENCH_DISPATCHER_OWNER_SOCKET: 'true' },
          clock: fakeClock(),
          probes: probes({ health: async () => true }),
          command: [process.execPath, CHILD, 'env'],
        }),
      ).toBe(0);
      const line = log(home, 'dispatcher')
        .split('\n')
        .find((text) => text.includes(' {"'))!;
      const env = JSON.parse(line.slice(line.indexOf('{')));
      expect(env.VIBENCH_DISPATCHER_OWNER_SOCKET).toBe(ownerSocket ? join(home, 'relay', 'control.sock') : undefined);
      expect(env.VIBENCH_LOCAL_DISPATCHER_PROOF).toBeUndefined();
      expect(env.VIBENCH_AGENT_KEY).toBeUndefined();
      expect(readFileSync(join(home, 'dispatcher.toml'), 'utf8')).toBe(toml);
    }
  });

});

describe('waiting for what a service needs', () => {
  const run = (home: string, service: 'server' | 'dispatcher', p: Probes, clock = fakeClock()) =>
    serviceRun({
      service,
      home,
      osHome,
      hostEnv: HOST_ENV,
      clock,
      probes: p,
      command: [process.execPath, CHILD, 'exit', '0'],
    });

  test('the Dispatcher waits for the Server’s /healthz, then starts anyway with a warning', async () => {
    const home = makeHome((config) => setValue(config, 'service.health_seconds', '5'));
    const p = probes();
    expect(await run(home, 'dispatcher', p)).toBe(0);
    expect(p.calls.length).toBeGreaterThanOrEqual(5);
    expect(new Set(p.calls)).toEqual(new Set(['health 4630']));
    expect(boot(home, 'dispatcher')).toMatchObject({
      ok: true,
      healthWaitSeconds: 5,
      warnings: [expect.stringMatching(/healthz.*5 秒/)],
    });
    expect(log(home, 'dispatcher')).toMatch(/vibench: .*healthz/);
  });

  test('a healthy Server ends the wait at once, on the configured port', async () => {
    const home = makeHome((config) => setValue(config, 'server.port', '4650'));
    let tries = 0;
    const p = probes({ health: async (port) => (p.calls.push(`health ${port}`), ++tries === 3) });
    const clock = fakeClock();
    expect(await run(home, 'dispatcher', p, clock)).toBe(0);
    expect(p.calls).toEqual(['health 4650', 'health 4650', 'health 4650']);
    expect(boot(home, 'dispatcher')).toMatchObject({ healthWaitSeconds: 2, warnings: [] });
  });

  test('a configured Claude proxy is waited for, at most proxy_wait_seconds', async () => {
    const home = makeHome(
      (config) => setValue(config, 'service.proxy_wait_seconds', '3'),
      'claude_proxy = "http://127.0.0.1:7897"\n',
    );
    const p = probes({ health: async () => true });
    expect(await run(home, 'dispatcher', p)).toBe(0);
    expect(new Set(p.calls)).toEqual(new Set(['port 127.0.0.1 7897']));
    expect(boot(home, 'dispatcher')).toMatchObject({
      proxyWaitSeconds: 3,
      warnings: [expect.stringMatching(/127\.0\.0\.1:7897/)],
    });
  });

  test('no proxy configured, or none: nothing to wait for', async () => {
    for (const toml of [undefined, 'claude_proxy = "none"\n']) {
      const home = makeHome((config) => config, toml);
      const p = probes({ health: async () => true });
      expect(await run(home, 'dispatcher', p)).toBe(0);
      expect(p.calls).toEqual([]);
      expect(boot(home, 'dispatcher')).toMatchObject({ proxyWaitSeconds: 0 });
    }
  });

  test('proxyTarget: default ports, IPv6, none', () => {
    expect(proxyTarget({ claude_proxy: 'https://proxy.example.com' })).toEqual({
      host: 'proxy.example.com',
      port: 443,
    });
    expect(proxyTarget({ claude_proxy: 'http://proxy.example.com' })).toEqual({ host: 'proxy.example.com', port: 80 });
    expect(proxyTarget({ claude_proxy: 'http://[::1]:8080' })).toEqual({ host: '::1', port: 8080 });
    expect(proxyTarget({ claude_proxy: 'none' })).toBeUndefined();
    expect(proxyTarget(undefined)).toBeUndefined();
  });

  test('the Server registers its Portless name first, when one is set; it never waits for anything', async () => {
    const p = probes();
    expect(await run(makeHome(), 'server', p)).toBe(0);
    expect(p.calls).toEqual([]);
    const named = makeHome((config) =>
      setValue(setValue(config, 'portless.name', 'vibench-test'), 'server.web_port', '4658'),
    );
    expect(await run(named, 'server', p)).toBe(0);
    expect(p.calls).toEqual(['portless list']);
    expect(log(named)).toContain('vibench: portless: not installed');
  });

  test('Portless (S7): looks first; registers a free name, never one another port holds or when it cannot tell', async () => {
    const named = () =>
      makeHome((config) => setValue(setValue(config, 'portless.name', 'vibench-test'), 'server.web_port', '4658'));
    /** `portless list` says `stdout`; an alias succeeds. Each call records its NO_COLOR and whether it had a time limit. */
    const listing = (stdout: string, code: number | null = 0) => {
      const p = probes({
        portless: async (args, env, timeoutMs) => {
          p.calls.push(
            `portless ${args.join(' ')} NO_COLOR=${env.NO_COLOR ?? ''} ${timeoutMs <= 3000 ? 'in-time' : timeoutMs}`,
          );
          return args[0] === 'list'
            ? { code, stdout, stderr: '' }
            : { code: 0, stdout: 'alias vibench-test -> 127.0.0.1:4658\n', stderr: '' };
        },
      });
      return p;
    };
    let listed = listing('No active routes.\n');
    let home = named();
    expect(await run(home, 'server', listed)).toBe(0);
    expect(listed.calls).toEqual([
      'portless list NO_COLOR=1 in-time',
      'portless alias vibench-test 4658 NO_COLOR= in-time',
    ]);
    expect(log(home)).toContain('vibench: portless: alias vibench-test -> 127.0.0.1:4658');

    // Another port holds the name: no alias, the log says how to pick another.
    listed = listing('\nActive routes:\n\n  https://vibench-test.localhost  ->  localhost:4621  (alias)\n\n');
    home = named();
    expect(await run(home, 'server', listed)).toBe(0);
    expect(listed.calls).toEqual(['portless list NO_COLOR=1 in-time']);
    expect(log(home)).toContain(
      'vibench: portless: vibench-test.localhost 已经指向 localhost:4621，没有覆盖；换名字用 ~/.vibench/bin/vibench config set portless.name <名字>',
    );

    // Already ours: nothing to do.
    listed = listing('\nActive routes:\n\n  https://vibench-test.localhost  ->  localhost:4658  (alias)\n\n');
    home = named();
    expect(await run(home, 'server', listed)).toBe(0);
    expect(listed.calls).toEqual(['portless list NO_COLOR=1 in-time']);
    expect(log(home)).toContain('vibench: portless: vibench-test.localhost 已经指向 localhost:4658');

    // Cannot tell (unreadable, failed, too slow): no alias, the reason in the log, the Server starts.
    for (const [stdout, code, said] of [
      ['Something new\n', 0, 'portless list 的输出认不出'],
      ['', 2, 'portless list 退出码 2'],
      ['', null, 'portless list 没有正常结束'],
    ] as const) {
      listed = listing(stdout, code);
      home = named();
      expect(await run(home, 'server', listed)).toBe(0);
      expect(listed.calls).toHaveLength(1);
      expect(log(home)).toContain(`vibench: portless: 查不了已有的路由（${said}`);
      expect(log(home)).toContain('没有登记；Server 照常启动');
    }
  });

  test('the default probes: /healthz over loopback, a TCP connect, portless with a time limit', async () => {
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (request) => new Response(null, { status: new URL(request.url).pathname === '/healthz' ? 200 : 404 }),
    });
    const closed: Server = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const closedPort = (closed.address() as { port: number }).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const bin = join(work.path, 'portless-bin');
    mkdirSync(bin);
    symlinkSync(join(import.meta.dirname, 'support/fake-tool'), join(bin, 'portless'));
    const toolLog = join(work.path, 'portless.log');
    const env = { ...HOST_ENV, PATH: `${bin}:/usr/bin:/bin`, FAKE_TOOL_LOG: toolLog };
    const d = defaultProbes();
    try {
      expect(await d.health(server.port!, 1000)).toBe(true);
      expect(await d.health(closedPort, 1000)).toBe(false);
      expect(await d.port('127.0.0.1', server.port!, 1000)).toBe(true);
      expect(await d.port('127.0.0.1', closedPort, 1000)).toBe(false);
      expect(await d.portless(['alias', 'vibench-test', '4658'], env, 1000)).toEqual({
        code: 0,
        stdout: 'alias vibench-test -> 127.0.0.1:4658\n',
        stderr: '',
      });
      const list = await d.portless(
        ['list'],
        { ...env, NO_COLOR: '1', FAKE_PORTLESS_LIST: 'No active routes.\n' },
        1000,
      );
      expect(list).toEqual({ code: 0, stdout: 'No active routes.\n', stderr: '' });
      expect(readFileSync(toolLog, 'utf8')).toBe('portless alias vibench-test 4658\nportless list\n');
      expect(
        (await d.portless(['alias', 'vibench-test', '4658'], { ...env, FAKE_PORTLESS_EXIT: '2' }, 1000))?.code,
      ).toBe(2);
      expect(await d.portless(['alias', 'x', '1'], { ...env, FAKE_PORTLESS_SLEEP: '2' }, 300)).toEqual({
        code: null,
        stdout: '',
        stderr: '',
      });
      expect(await d.portless(['list'], HOST_ENV, 1000)).toBeNull();
    } finally {
      server.stop(true);
    }
  });
});

describe('logs', () => {
  test('each line timestamped; stderr marked ERR; a last line without newline kept; the child’s exit code returned', async () => {
    const home = makeHome();
    const code = await serviceRun({
      service: 'server',
      home,
      osHome,
      hostEnv: HOST_ENV,
      clock: fakeClock(),
      probes: probes(),
      command: [process.execPath, CHILD, 'exit', '3'],
    });
    expect(code).toBe(3);
    const lines = log(home).trimEnd().split('\n');
    const stamp = '2026-11-13T12:00:00.000Z';
    expect(lines).toContain(`${stamp} out line`);
    expect(lines).toContain(`${stamp} ERR err line`);
    expect(lines).toContain(`${stamp} ERR err partial`);
    expect(lines.at(-1)).toBe(`${stamp} vibench: 子进程退出，退出码 3`);
    expect(statSync(join(home, 'logs/server.log')).mode & 0o777).toBe(0o600);
    expect(boot(home)).toMatchObject({
      ok: true,
      message: 'started',
      pid: expect.any(Number),
      startedAt: stamp,
      finishedAt: stamp,
    });
  });

  test('killed by a signal: 128 + its number, like a shell', async () => {
    const home = makeHome();
    expect(
      await serviceRun({
        service: 'server',
        home,
        osHome,
        hostEnv: HOST_ENV,
        clock: fakeClock(),
        probes: probes(),
        command: [process.execPath, CHILD, 'self-kill'],
      }),
    ).toBe(137);
  });

  test('RotatingLog keeps the current file and n older ones, each under the limit', () => {
    const dir = join(work.path, 'rotate');
    mkdirSync(dir);
    const file = join(dir, 'server.log');
    const writer = new RotatingLog(file, { maxBytes: 250, backups: 3 });
    for (let i = 0; i < 30; i++) writer.write(`${String(i).padStart(2, '0')} ${'x'.repeat(46)}\n`);
    writer.close();
    expect(readdirSync(dir).sort()).toEqual(['server.log', 'server.log.1', 'server.log.2', 'server.log.3']);
    for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).size).toBeLessThanOrEqual(250);
    const all = ['server.log.3', 'server.log.2', 'server.log.1', 'server.log']
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('');
    expect(
      all
        .trimEnd()
        .split('\n')
        .map((line) => line.slice(0, 2)),
    ).toEqual(
      Array.from({ length: 30 }, (_, i) => String(i).padStart(2, '0')).slice(-all.trimEnd().split('\n').length),
    );
    expect(all.endsWith(`29 ${'x'.repeat(46)}\n`)).toBe(true);
    // Reopened, it carries on from the size on disk.
    const again = new RotatingLog(file, { maxBytes: 250, backups: 3 });
    again.write('z'.repeat(240) + '\n');
    again.close();
    expect(readFileSync(file, 'utf8')).toBe('z'.repeat(240) + '\n');
  });

  test('service-run rotates the child’s output', async () => {
    const home = makeHome();
    await serviceRun({
      service: 'server',
      home,
      osHome,
      hostEnv: HOST_ENV,
      clock: fakeClock(),
      probes: probes(),
      command: [process.execPath, CHILD, 'chatty', '300'],
      logLimits: { maxBytes: 4096, backups: 2 },
    });
    expect(readdirSync(join(home, 'logs')).sort()).toEqual(['server.log', 'server.log.1', 'server.log.2']);
    expect(log(home)).toMatch(/0299 x+\n/);
  });
});

describe('failures before the child starts', () => {
  test('no config.toml: exit 1, the reason in the log and in the boot record', async () => {
    const home = makeHome();
    Bun.spawnSync(['rm', join(home, 'config.toml')]);
    expect(
      await serviceRun({
        service: 'server',
        home,
        osHome,
        hostEnv: HOST_ENV,
        clock: fakeClock(),
        probes: probes(),
        command: ['/usr/bin/true'],
      }),
    ).toBe(1);
    expect(boot(home)).toMatchObject({ ok: false, message: expect.stringMatching(/vibench setup/) });
    expect(log(home)).toMatch(/vibench: .*vibench setup/);
  });

  test('the Server without current/release.json: exit 1, named', async () => {
    const home = makeHome();
    Bun.spawnSync(['rm', join(home, 'current/release.json')]);
    expect(
      await serviceRun({
        service: 'server',
        home,
        osHome,
        hostEnv: HOST_ENV,
        clock: fakeClock(),
        probes: probes(),
        command: ['/usr/bin/true'],
      }),
    ).toBe(1);
    expect(boot(home).message).toMatch(/release\.json/);
  });

  test('the real commands: the current version’s own Server (its Node or its bin/vibench), the installed Dispatcher with its config', async () => {
    const home = makeHome();
    mkdirSync(join(home, 'current/node'));
    expect(
      await serviceRun({ service: 'server', home, osHome, hostEnv: HOST_ENV, clock: fakeClock(), probes: probes() }),
    ).toBe(1);
    expect(log(home)).toContain(`启动：${home}/current/node/bin/node ${home}/current/server/main.mjs\n`);
    // A version without node/ (server-on-bun B6 C): the Server is in its bin/vibench.
    const bunHome = makeHome();
    expect(
      await serviceRun({
        service: 'server',
        home: bunHome,
        osHome,
        hostEnv: HOST_ENV,
        clock: fakeClock(),
        probes: probes(),
      }),
    ).toBe(1);
    expect(log(bunHome)).toContain(`启动：${bunHome}/current/bin/vibench __server\n`);
    const dispatcherHome = makeHome();
    expect(
      await serviceRun({
        service: 'dispatcher',
        home: dispatcherHome,
        osHome,
        hostEnv: HOST_ENV,
        clock: fakeClock(),
        probes: probes({ health: async () => true }),
      }),
    ).toBe(1);
    expect(log(dispatcherHome, 'dispatcher')).toContain(
      `${dispatcherHome}/bin/vibench-dispatcher --config ${dispatcherHome}/dispatcher.toml`,
    );
  });
});

describe('stop signals go to the child only', () => {
  async function waitFor(file: string, ms = 5000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!existsSync(file)) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${file}`);
      await Bun.sleep(20);
    }
  }
  /**
   * The pids in `<marks>/ready`, once the child has written it: child.ts renames it into place, so it is
   * complete as soon as it exists. `own` and `same` are there in trap mode only.
   */
  async function ready(marks: string): Promise<{ child: number; own: number; same: number }> {
    await waitFor(join(marks, 'ready'));
    return JSON.parse(readFileSync(join(marks, 'ready'), 'utf8'));
  }
  const entries: Bun.Subprocess[] = [];
  function spawnEntry(home: string, command?: string[], stopGraceMs?: number) {
    const entry = Bun.spawn(
      [process.execPath, ENTRY, JSON.stringify({ service: 'server', home, osHome, command, stopGraceMs })],
      { env: { HOME: osHome, PATH: process.env.PATH, USER: 'someone' }, stdout: 'ignore', stderr: 'pipe' },
    );
    entries.push(entry);
    return entry;
  }
  const descendants = (pid: number): number[] => {
    const listed = Bun.spawnSync(['pgrep', '-P', String(pid)]).stdout.toString();
    const children = listed.split('\n').filter(Boolean).map(Number);
    return [...children, ...children.flatMap(descendants)];
  };
  // A test that fails before its service-run has ended would leave it, the child and the grandchildren
  // running for good: none of them stops by itself.
  afterEach(() => {
    for (const entry of entries.splice(0)) {
      if (entry.exitCode !== null || entry.signalCode !== null) continue;
      for (const pid of [entry.pid, ...descendants(entry.pid)]) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }
  });

  // 2026-11-15: `ready` was created and then written, and a loaded machine let the test read it in
  // between ("JSON Parse error: Unexpected EOF"). The pause is that moment, made long enough to always hit.
  test('ready is complete the moment it exists, however long the child takes to write it', async () => {
    const marks = join(work.path, 'marks-slow');
    mkdirSync(marks);
    const child = Bun.spawn([process.execPath, CHILD, 'stubborn', marks, '150'], {
      env: { HOME: osHome, PATH: process.env.PATH },
      stdout: 'ignore',
      stderr: 'ignore',
    });
    try {
      expect((await ready(marks)).child).toBe(child.pid);
    } finally {
      child.kill('SIGKILL');
    }
  });

  test.each(['SIGTERM', 'SIGINT'] as const)(
    '%s: the child stops itself; the process groups under it are not signalled',
    async (signal) => {
      const home = makeHome();
      const marks = join(work.path, `marks-${signal}`);
      mkdirSync(marks);
      const entry = spawnEntry(home, [process.execPath, CHILD, 'trap', marks]);
      const pids = await ready(marks);
      try {
        entry.kill(signal);
        expect(await entry.exited).toBe(7);
        await Bun.sleep(200);
        expect(readdirSync(marks).sort()).toEqual([`child-${signal}`, 'ready']);
        // A stop asked for is not a crash: the next start has no back-off.
        expect(existsSync(join(home, 'run/restart/server'))).toBe(false);
        expect(log(home)).toContain(`vibench: 收到 ${signal}，转给子进程 ${pids.child}`);
      } finally {
        for (const pid of [pids.own, pids.same]) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {}
        }
      }
    },
  );

  // launchd SIGKILLs service-run at ExitTimeOut and then only sends SIGTERM to what is left in its process
  // group, so a child that ignores SIGTERM would live on next to the one the restarted service-run starts.
  test('a child that does not stop in time is killed before launchd’s ExitTimeOut', async () => {
    const home = makeHome();
    const marks = join(work.path, 'marks-stubborn');
    mkdirSync(marks);
    const entry = spawnEntry(home, [process.execPath, CHILD, 'stubborn', marks], 300);
    const { child } = await ready(marks);
    entry.kill('SIGTERM');
    expect(await entry.exited).toBe(137);
    expect(existsSync(join(marks, 'child-SIGTERM'))).toBe(true);
    expect(() => process.kill(child, 0)).toThrow();
    expect(log(home)).toContain(`vibench: 子进程 0.3 秒内没有退出，发 SIGKILL`);
  });

  test('a stop during the restart delay ends service-run without starting the child', async () => {
    const home = makeHome();
    mkdirSync(join(home, 'run/restart'), { recursive: true });
    writeFileSync(
      join(home, 'run/restart/server'),
      `last_start=${Math.floor(Date.now() / 1000) - 5}\nstreak=0\nauto_restarts=0\nlast_auto_restart=0\n`,
    );
    const marks = join(work.path, 'marks-early');
    mkdirSync(marks);
    const entry = spawnEntry(home, [process.execPath, CHILD, 'trap', marks]);
    const deadline = Date.now() + 5000;
    while (!(existsSync(join(home, 'logs/server.log')) && log(home).includes('等 5 秒'))) {
      if (Date.now() > deadline) throw new Error('service-run did not reach its delay');
      await Bun.sleep(20);
    }
    const stopped = Date.now();
    entry.kill('SIGTERM');
    expect(await entry.exited).toBe(0);
    expect(Date.now() - stopped).toBeLessThan(2000);
    expect(readdirSync(marks)).toEqual([]);
    expect(existsSync(join(home, 'run/restart/server'))).toBe(false);
    expect(boot(home)).toMatchObject({ ok: false, message: expect.stringMatching(/SIGTERM.*没有启动/) });
  });
});

describe('serviceRunCommand (what main.ts will call)', () => {
  test('takes one service name and an installed home', async () => {
    const production = join(work.path, 'production');
    const sources = {
      env: { VIBENCH_HOME: join(work.path, 'not-installed') },
      osHome,
      execPath: process.execPath,
      compiled: false,
      production,
    };
    await expect(serviceRunCommand(['web'], sources, () => recovery)).rejects.toThrow(/service-run server\|dispatcher/);
    await expect(serviceRunCommand([], sources, () => recovery)).rejects.toThrow(/用法/);
    await expect(serviceRunCommand(['server'], sources, () => recovery)).rejects.toThrow(/不是安装版的目录/);
  });
});
