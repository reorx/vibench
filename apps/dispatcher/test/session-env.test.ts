// session.start env (protocol v9): the VIBENCH_ variables the server hands over reach the Agent's
// process, so every command the Agent runs (the vibench CLI) sees them; the proxy stays ours.
// The dispatcher's own VIBENCH_ variables never do.
import { afterEach, beforeEach, describe, expect, onTestFinished } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { claudeEnvironment } from '../src/agents/claude/proxy.ts';
import { SdkDriver } from '../src/agents/claude/sdk-driver.ts';
import { AgyDriver } from '../src/agents/agy/driver.ts';
import { startAgy } from '../src/agents/agy/process.ts';
import { CodexDriver } from '../src/agents/codex/driver.ts';
import { PROCESS_TYPE_VARIABLE } from '../src/agents/priority.ts';
import { loadConfig } from '../src/config.ts';
import { Probes } from '../src/permissions/children.ts';
import { runtimeHome } from '../src/home.ts';
import { StdioTransport } from '../src/agents/codex/transport.ts';
import { inspectPi } from '../src/agents/pi/inspect.ts';
import { startPi } from '../src/agents/pi/process.ts';
import type { OpenOptions } from '../src/agents/interface.ts';
import { createLogger } from '../src/log.ts';
import { test } from './support/event-loop.ts';
import { FakeCodex } from './support/fake-codex.ts';
import { FakeSdk } from './support/fake-sdk.ts';
import { setTerminalVariables, sessionEnvironment } from '../src/agents/environment.ts';
import { sortVariables } from '../src/agents/terminal-environment.ts';
import { traceHang } from './support/hang-trace.ts';

const env = {
  VIBENCH_URL: 'http://127.0.0.1:4620',
  VIBENCH_SESSION: 'ses_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A',
  VIBENCH_SESSION_AUTH: 'q3Zr0xQm8yJb2nVfL5tKc9WsHd1pGe7aUo4iRz6XlEw',
};
const options: OpenOptions = { permissions: 'full', cwd: tmpdir(), planMode: false, env };
/** An explicit proxy, not the default none (P1, D6). */
const PROXY = 'http://127.0.0.1:7899';

/** Variables of the user's own that every Agent process keeps as they are. */
const USER_VARIABLES = { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000', CLAUDE_CONFIG_DIR: '/tmp/fixture-claude' };

const AUTH_VARIABLES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_ORGANIZATION_ID',
  'CLAUDE_CODE_SIMPLE',
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-env-'));
  dirs.push(dir);
  return dir;
}

/**
 * JavaScript for the value of the variables a test process looks at, and no others: a failed
 * assertion prints what it got, and the rest of the environment has secrets. Double quotes only,
 * so it fits in a shell script's single quotes.
 */
const PICKED = `Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("VIBENCH_") || ${JSON.stringify(['HOME', 'PATH', 'HTTPS_PROXY', 'NO_PROXY', 'TEST_CONFIG_DIR', 'TEST_ONLY_TOKEN', ...Object.keys(USER_VARIABLES), ...AUTH_VARIABLES])}.includes(k)))`;

/**
 * Spawns a process the way the SDK spawns claude: through our spawnClaudeCodeProcess, with
 * options.env in place of process.env. Returns the variables PICKED keeps.
 */
async function claudeProcessEnvironment(
  sdkOptions: Options,
  trace?: ReturnType<typeof traceHang>,
): Promise<Record<string, string>> {
  const child = sdkOptions.spawnClaudeCodeProcess!({
    command: process.execPath,
    args: ['-e', `console.log(JSON.stringify(${PICKED}))`],
    cwd: tmpdir(),
    env: { ...sdkOptions.env, ...Object.fromEntries(AUTH_VARIABLES.map((name) => [name, 'synthetic-sdk-env'])) },
    signal: new AbortController().signal,
  });
  let output = '';
  for await (const chunk of child.stdout) output += chunk.toString();
  trace?.step('output read to its end');
  return JSON.parse(output);
}

function vibench(seen: Record<string, string>) {
  return Object.fromEntries(Object.entries(seen).filter(([name]) => name.startsWith('VIBENCH_')));
}

function claudeDriver(sdk: FakeSdk, claudePath = process.execPath, stateDir?: string) {
  return new SdkDriver(
    () => claudePath,
    createLogger('error'),
    'test',
    sdk.factory,
    undefined,
    PROXY,
    undefined,
    undefined,
    stateDir,
  );
}

test('Claude auth clears both layers and enforces auth even if SDK spawn puts variables back', async () => {
  const trace = traceHang('session-env');
  onTestFinished(trace.end);
  const apiKey = 'synthetic-account-key-for-testing';
  const stateDir = tempDir();
  for (const claudeAuth of [undefined, { mode: 'subscription' }, { mode: 'api_key', apiKey }] as const) {
    trace.step(`opening, auth ${claudeAuth?.mode}`);
    const sdk = new FakeSdk();
    const session = await claudeDriver(sdk, process.execPath, stateDir).create(
      {
        ...options,
        claudeAuth,
        permissions: claudeAuth?.mode === 'api_key' ? 'read_with_cli' : 'full',
        cli: '/bin/echo',
        env: {
          ...env,
          ...USER_VARIABLES,
          ...Object.fromEntries(AUTH_VARIABLES.map((name) => [name, 'synthetic-inherited'])),
        },
      },
      () => {},
    );
    trace.step('open');
    let keyPath: string | undefined;
    try {
      const settings = sdk.options!.settings as { apiKeyHelper: string; env: Record<string, string> };
      if (claudeAuth?.mode === 'api_key') {
        expect(sdk.options!.settingSources).toEqual([]);
        const helper = Bun.spawnSync(['/bin/sh', '-c', settings.apiKeyHelper], { env: { PATH: '/usr/bin:/bin' } });
        trace.step('key helper ran');
        expect(helper.stdout.toString()).toBe(apiKey);
        keyPath = settings.apiKeyHelper.match(/'([^']+)'$/)?.[1];
        expect(statSync(keyPath!).mode & 0o777).toBe(0o600);
        expect(statSync(dirname(keyPath!)).mode & 0o777).toBe(0o700);
        expect(JSON.stringify(sdk.options)).not.toContain(apiKey);
      } else {
        expect(settings.apiKeyHelper).toBe('');
        expect(sdk.options!.settingSources).toEqual(['user', 'project', 'local']);
      }
      for (const name of AUTH_VARIABLES) {
        expect(sdk.options!.env![name]).toBeUndefined();
        expect(settings.env[name]).toBe('');
      }
      expect(settings.env.HTTPS_PROXY).toBe(PROXY);
      const seen = await claudeProcessEnvironment(sdk.options!, trace);
      for (const name of AUTH_VARIABLES) expect(seen[name]).toBeUndefined();
      expect(seen).toMatchObject({ ...env, ...USER_VARIABLES, HTTPS_PROXY: PROXY, NO_PROXY: '' });
    } finally {
      trace.step('stopping');
      await session.stop();
      trace.step('stopped');
    }
    if (keyPath) expect(existsSync(keyPath)).toBe(false);
  }
});

/** A codex that answers its first request with the variables PICKED keeps, then waits. */
function pickingCodex() {
  const codex = join(tempDir(), 'codex');
  writeFileSync(
    codex,
    `#!/bin/sh\nread -r line\n'${process.execPath}' -e 'console.log(JSON.stringify({ id: 1, result: ${PICKED} }))'\nsleep 300\n`,
  );
  chmodSync(codex, 0o755);
  return codex;
}

async function codexProcessEnvironment(transportEnv?: Record<string, string>): Promise<Record<string, string>> {
  const rpc = new StdioTransport(pickingCodex(), { message: () => {}, exit: () => {} }, transportEnv, 3000);
  try {
    return (await rpc.request('initialize', {})) as Record<string, string>;
  } finally {
    await rpc.close();
  }
}

async function agyProcessEnvironment(sessionEnv?: Record<string, string>): Promise<Record<string, string>> {
  const home = tempDir();
  const rpc = startAgy(pickingCodex(), { home }, { args: [], cwd: home, env: sessionEnv }, { message: () => {}, exit: () => {} });
  try {
    return (await rpc.request('initialize', {})) as Record<string, string>;
  } finally {
    await rpc.close();
  }
}

/** A pi that answers its first command with the variables PICKED keeps, and exits as its stdin is closed. */
async function piProcessEnvironment(sessionEnv?: Record<string, string>): Promise<Record<string, string>> {
  const dir = tempDir();
  const pi = join(dir, 'pi');
  const answer = `{ type: "response", id: "q1", success: true, data: ${PICKED} }`;
  writeFileSync(pi, `#!/bin/sh\nread -r line\n'${process.execPath}' -e 'console.log(JSON.stringify(${answer}))'\nexec cat\n`);
  chmodSync(pi, 0o755);
  const none = () => {};
  const rpc = startPi(pi, { stateDir: dir }, { args: [], cwd: dir, env: sessionEnv }, { event: none, cancelled: none, exit: none });
  try {
    return (await rpc.request({ type: 'get_state' })) as Record<string, string>;
  } finally {
    await rpc.close();
  }
}

test('Claude: the env of session.start is in the claude process, on create and on resume', async () => {
  for (const resume of [false, true]) {
    const sdk = new FakeSdk();
    const driver = claudeDriver(sdk);
    const session = resume
      ? await driver.resume({ agent: 'claude', agentSessionId: 'saved' }, options, () => {})
      : await driver.create(options, () => {});
    try {
      const seen = await claudeProcessEnvironment(sdk.options!);
      expect(seen).toMatchObject(env);
      // Added to the dispatcher's own environment, not in place of it.
      expect(seen.HOME).toBe(process.env.HOME!);
      expect(seen.HTTPS_PROXY).toBe(PROXY);
    } finally {
      await session.stop();
    }
  }
});

describe('Claude: the first turn does not wait for the MCP servers of the user’s settings', () => {
  // The Agent SDK makes it wait for all of them, up to 30 s, only because Vibench hands over a server of its own.
  const WAIT = 'CLAUDE_CODE_MCP_STARTUP_WAIT_MS';
  const mcpServers = [{ name: 'coordinator', url: 'http://127.0.0.1:4620/mcp/crd_1/worker' }];
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env[WAIT];
    delete process.env[WAIT];
  });
  afterEach(() => {
    if (saved === undefined) delete process.env[WAIT];
    else process.env[WAIT] = saved;
  });

  async function waitOf(open: Partial<OpenOptions>, resume = false) {
    const sdk = new FakeSdk();
    sdk.mcpStatus = [[{ name: 'coordinator', status: 'connected' }]];
    const all = { ...options, ...open };
    const session = resume
      ? await claudeDriver(sdk).resume({ agent: 'claude', agentSessionId: 'saved' }, all, () => {})
      : await claudeDriver(sdk).create(all, () => {});
    await session.stop();
    return sdk.options!.env![WAIT];
  }

  test('a session with our MCP servers has a wait of 0, on create and on resume', async () => {
    expect(await waitOf({ mcpServers })).toBe('0');
    expect(await waitOf({ mcpServers }, true)).toBe('0');
  });

  test('a wait the user has set in the environment stays', async () => {
    process.env[WAIT] = '4000';
    expect(await waitOf({ mcpServers })).toBe('4000');
  });

  test('without MCP servers of ours claude keeps its own rule', async () => {
    expect(await waitOf({})).toBeUndefined();
  });
});

describe('Claude: the commands it runs give way to what the user does', () => {
  const NAME = 'CLAUDE_CODE_SHELL';
  const PATH = '/usr/bin:/bin';

  async function shellOf(own: Record<string, string>, stateDir?: string) {
    const sdk = new FakeSdk();
    const session = await claudeDriver(sdk, process.execPath, stateDir).create(
      { ...options, env: { ...env, PATH, ...own } },
      () => {},
    );
    await session.stop();
    return sdk.options!.env![NAME];
  }
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const name of [NAME, PROCESS_TYPE_VARIABLE]) saved[name] = process.env[name];
    delete process.env[NAME];
    process.env[PROCESS_TYPE_VARIABLE] = 'Interactive';
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });

  test('not in a dispatcher that is background work itself: a plist from before, a terminal', async () => {
    delete process.env[PROCESS_TYPE_VARIABLE];
    const stateDir = tempDir();
    expect(await shellOf({ SHELL: '/bin/zsh' }, stateDir)).toBeUndefined();
    expect(existsSync(join(stateDir, 'shells'))).toBe(false);
  });

  test('its shell is a file of the state directory that runs the one claude would pick', async () => {
    const stateDir = tempDir();
    for (const [SHELL, real] of [
      ['/bin/zsh', '/bin/zsh'],
      ['/bin/bash', '/bin/bash'],
      ['/opt/homebrew/bin/fish', '/bin/zsh'],
    ] as const) {
      const file = await shellOf({ SHELL }, stateDir);
      expect(file).toBe(join(stateDir, 'shells', real));
      expect(Bun.spawnSync([file!, '-c', 'echo "$0"']).stdout.toString()).toBe(`${real}\n`);
    }
  });

  test('a session after the file was deleted has it again', async () => {
    const stateDir = tempDir();
    const file = await shellOf({ SHELL: '/bin/zsh' }, stateDir);
    rmSync(join(stateDir, 'shells'), { recursive: true });
    expect(await shellOf({ SHELL: '/bin/zsh' }, stateDir)).toBe(file);
    expect(existsSync(file!)).toBe(true);
  });

  test('nothing is written through a link in the state directory; claude then picks its shell by itself', async () => {
    const [stateDir, elsewhere] = [tempDir(), tempDir()];
    symlinkSync(elsewhere, join(stateDir, 'shells'));
    expect(await shellOf({ SHELL: '/bin/zsh' }, stateDir)).toBeUndefined();
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  test('a shell the user has named for claude stays', async () => {
    process.env[NAME] = '/opt/homebrew/bin/bash';
    expect(await shellOf({ SHELL: '/bin/zsh' }, tempDir())).toBe('/opt/homebrew/bin/bash');
  });
});

describe('Claude: pkill and killall of its commands are ours', () => {
  const PATH = '/usr/bin:/bin';

  for (const resume of [false, true])
    test(`first on the PATH, with the pid of this process, on ${resume ? 'resume' : 'create'}`, async () => {
      const [sdk, stateDir] = [new FakeSdk(), tempDir()];
      const driver = claudeDriver(sdk, process.execPath, stateDir);
      // Neither variable is for the server to set.
      const open = { ...options, env: { ...env, PATH, VIBENCH_AGENT_PARENT: '1' } };
      const session = resume
        ? await driver.resume({ agent: 'claude', agentSessionId: 'saved' }, open, () => {})
        : await driver.create(open, () => {});
      try {
        const seen = await claudeProcessEnvironment(sdk.options!);
        expect(seen.PATH).toBe(`${join(stateDir, 'guards/bin')}:${PATH}`);
        expect(vibench(seen)).toEqual({ ...env, VIBENCH_AGENT_PARENT: String(process.pid) });
        for (const name of ['pkill', 'killall']) expect(Bun.which(name, { PATH: seen.PATH })).toBe(join(stateDir, 'guards/bin', name));
      } finally {
        await session.stop();
      }
    });

  test('one that cannot be written keeps no session from starting', async () => {
    const [sdk, stateDir] = [new FakeSdk(), tempDir()];
    writeFileSync(join(stateDir, 'guards'), '');
    const session = await claudeDriver(sdk, process.execPath, stateDir).create({ ...options, env: { ...env, PATH } }, () => {});
    await session.stop();
    expect(sdk.options!.env!.PATH).toBe(PATH);
    expect(vibench(sdk.options!.env as Record<string, string>)).toEqual(env);
  });
});

describe('Codex: pkill and killall of its commands are ours', () => {
  const PATH = '/usr/bin:/bin';
  /** What Codex puts before the PATH of its process, with apply_patch in it. */
  const OWN = '/codex/arg0';
  const KEY = 'shell_environment_policy.set.PATH';

  async function opened(open: Partial<OpenOptions> = {}, { resume = false, exec = {} as object, guards = '' } = {}) {
    const [rpc, stateDir, warnings] = [new FakeCodex(), tempDir(), [] as string[]];
    if (guards) writeFileSync(join(stateDir, 'guards'), guards);
    rpc.handle = async (method, params) => {
      if (method !== 'command/exec') return rpc.result(method, params);
      if (exec instanceof Error) throw exec;
      return { exitCode: 0, stdout: `${OWN}:${rpc.env!.PATH}\n`, stderr: '', ...exec };
    };
    const log = { ...createLogger('error'), warn: (message: string) => void warnings.push(message) };
    const driver = new CodexDriver(() => '/codex', rpc.factory, undefined, undefined, undefined, { log, stateDir });
    // Neither variable is for the server to set.
    const all = { ...options, ...open, env: { ...env, PATH, VIBENCH_AGENT_PARENT: '1' } };
    const session = resume
      ? await driver.resume({ agent: 'codex', agentSessionId: 'thread-1' }, all, () => {})
      : await driver.create(all, () => {});
    await session.stop();
    const thread = rpc.calls.find(({ method }) => method.startsWith('thread/'))!;
    const asked = rpc.calls.filter(({ method }) => method === 'command/exec').length;
    return { env: rpc.env!, guards: join(stateDir, 'guards/bin'), config: thread.params.config as Record<string, unknown>, asked, warnings };
  }

  // Its shell reads the user's startup files, which put /usr/bin first again: the PATH is set once more after them.
  for (const resume of [false, true])
    test(`the process has them first, and its commands the PATH the process says it has, on ${resume ? 'resume' : 'create'}`, async () => {
      const seen = await opened({}, { resume });
      expect(seen.env).toEqual({ ...env, PATH: `${seen.guards}:${PATH}`, VIBENCH_AGENT_PARENT: String(process.pid) });
      expect(seen.config[KEY]).toBe(`${OWN}:${seen.guards}:${PATH}`);
      expect(seen.warnings).toEqual([]);
    });

  test.each([
    ['refuses to say', new Error('no such method')],
    ['cannot run the command', { exitCode: 1, stdout: '' }],
    // The user has set one for the commands of Codex: that one stays.
    ['has a PATH without them', { stdout: '/user/bin:/usr/bin\n' }],
  ])('a Codex that %s starts as it is, with a warning', async (_, exec) => {
    const { config, warnings } = await opened({}, { exec });
    expect(config).not.toHaveProperty([KEY]);
    expect(warnings).toEqual(['pkill and killall of this session are not guarded']);
  });

  test('one that cannot be written keeps no session from starting', async () => {
    const seen = await opened({}, { guards: 'a file' });
    expect(seen).toMatchObject({ asked: 0, warnings: ['pkill and killall of this session are not guarded'] });
    expect(seen.env.PATH).toBe(PATH);
    expect(seen.config).not.toHaveProperty([KEY]);
  });

  test('a session without commands is not asked', async () => {
    const seen = await opened({ builtinTools: 'none' });
    expect(seen.asked).toBe(0);
    expect(seen.config).not.toHaveProperty([KEY]);
  });

  test('an inspection has none of it', async () => {
    const [rpc, stateDir] = [new FakeCodex(), tempDir()];
    const driver = new CodexDriver(() => '/codex', rpc.factory, undefined, undefined, 0, { log: createLogger('error'), stateDir });
    await driver.inspect(AbortSignal.timeout(5000));
    await driver.close();
    expect(rpc.env ?? {}).toEqual({});
    expect(rpc.calls.map(({ method }) => method)).not.toContain('command/exec');
  });
});

describe('agy: pkill and killall of its commands are ours', () => {
  const PATH = '/usr/bin:/bin';

  /** The variables each `agy acp` the driver starts would have. The process fails at once: only its start counts. */
  async function started(stateDir: string, resume = false) {
    const seen: Record<string, string>[] = [];
    const refused = Object.assign(new Error('not in this test'), { code: 'internal_error' });
    const driver = new AgyDriver(() => '/agy', createLogger('error'), { home: tempDir(), stateDir }, (_path, _options, process) => {
      seen.push(process.env ?? {});
      return { pid: 0, request: () => Promise.reject(refused), notification: () => {}, close: async () => {} } as never;
    });
    const open = { ...options, env: { ...env, PATH, VIBENCH_AGENT_PARENT: '1' } };
    const opening = resume ? driver.resume({ agent: 'agy', agentSessionId: 'saved' }, open, () => {}) : driver.create(open, () => {});
    await expect(opening).rejects.toThrow('not in this test');
    return seen;
  }

  for (const resume of [false, true])
    test(`first on the PATH, with the pid of this process, on ${resume ? 'resume' : 'create'}`, async () => {
      const stateDir = tempDir();
      const PATHS = `${join(stateDir, 'guards/bin')}:${PATH}`;
      expect(await started(stateDir, resume)).toEqual([{ ...env, PATH: PATHS, VIBENCH_AGENT_PARENT: String(process.pid) }]);
    });

  test('one that cannot be written keeps no session from starting', async () => {
    const stateDir = tempDir();
    writeFileSync(join(stateDir, 'guards'), '');
    expect((await started(stateDir))[0]!.PATH).toBe(PATH);
  });
});

test('Claude: env cannot change the proxy, even with names the protocol would refuse', async () => {
  const sdk = new FakeSdk();
  const session = await claudeDriver(sdk).create(
    { ...options, env: { ...env, HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '*' } },
    () => {},
  );
  try {
    const { HTTPS_PROXY, NO_PROXY } = sdk.options!.env!;
    expect({ HTTPS_PROXY, NO_PROXY }).toEqual({ HTTPS_PROXY: PROXY, NO_PROXY: '' });
    const seen = await claudeProcessEnvironment(sdk.options!);
    expect(seen).toMatchObject({
      VIBENCH_SESSION: env.VIBENCH_SESSION,
      HTTPS_PROXY: PROXY,
      NO_PROXY: '',
    });
  } finally {
    await session.stop();
  }
});

test('Claude: a config without claude_proxy starts claude with every proxy variable empty', async () => {
  // Not set in process.env: Bun's fetch keeps using proxy variables set there, even after they are restored.
  const names = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy', 'ALL_PROXY', 'all_proxy'];
  const empty = Object.fromEntries(names.map((name) => [name, '']));
  const sources = { VIBENCH_SERVER_URL: 'http://127.0.0.1:4620', VIBENCH_DISPATCHER_TOKEN: 'secret' };
  const config = loadConfig({ argv: [], env: sources, home: tempDir(), vibenchHome: tempDir() });
  expect(config.claudeProxy).toBe('none');
  // What main.ts builds from the config, and the constructor's own default.
  for (const proxy of [config.claudeProxy, undefined]) {
    const sdk = new FakeSdk();
    const driver = new SdkDriver(() => process.execPath, createLogger('error'), 'test', sdk.factory, undefined, proxy);
    const session = await driver.create(options, () => {});
    try {
      expect(sdk.options!.env).toMatchObject(empty);
      expect((await claudeProcessEnvironment(sdk.options!)).HTTPS_PROXY).toBe('');
    } finally {
      await session.stop();
    }
  }
  // A proxy the dispatcher inherited does not get through either.
  const inherited = Object.fromEntries(names.map((name) => [name, 'http://127.0.0.1:1']));
  expect(claudeEnvironment(config.claudeProxy, { ...inherited, PATH: '/bin' })).toEqual({ ...empty, PATH: '/bin' });
});

test('Codex: the env of session.start goes to the app-server process, on create and on resume', async () => {
  for (const resume of [false, true]) {
    const rpc = new FakeCodex();
    const driver = new CodexDriver(() => '/codex', rpc.factory);
    const session = resume
      ? await driver.resume({ agent: 'codex', agentSessionId: 'thread-1' }, options, () => {})
      : await driver.create(options, () => {});
    try {
      expect(rpc.env).toEqual(env);
    } finally {
      await session.stop();
    }
  }
});

test('Codex: the app-server runs with the dispatcher environment plus env', async () => {
  const seen = await codexProcessEnvironment(env);
  expect(seen).toMatchObject(env);
  expect(seen.HOME).toBe(process.env.HOME!);
});

describe("the dispatcher's own VIBENCH_ variables stay out of every claude, codex, agy and pi process", () => {
  // What dev, stack and e2e hand the dispatcher (the token is the server's dispatcherSecret there),
  // and what a dispatcher started inside a Vibench session inherits from that session.
  const own = {
    VIBENCH_SERVER_URL: 'http://127.0.0.1:4620',
    VIBENCH_DISPATCHER_TOKEN: 'dispatcher-secret-of-the-server',
    VIBENCH_PERMISSION_PROBE: '/test/probe',
    VIBENCH_FAKE_PERMISSIONS: '/test/state.json',
    VIBENCH_LOCAL_DISPATCHER_PROOF: 'synthetic-local-dispatcher-proof',
    VIBENCH_DISPATCHER_ID: 'dsp_outer',
    VIBENCH_CLAUDE_PROXY: PROXY,
    VIBENCH_SESSION: 'ses_outer',
    VIBENCH_SESSION_AUTH: 'credential-of-the-outer-session',
  };
  let saved: [string, string | undefined][] = [];
  beforeEach(() => {
    saved = Object.keys(own).map((name) => [name, process.env[name]]);
    Object.assign(process.env, own);
  });
  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  test('only the fake permission probe gets its state path', async () => {
    for (const fake of [true, false]) {
      if (!fake) delete process.env.VIBENCH_PERMISSION_PROBE;
      const script = `const keys=Object.keys(process.env).filter(k=>k.startsWith("VIBENCH_"));
        const clean=JSON.stringify(keys)===JSON.stringify(${fake ? '["VIBENCH_FAKE_PERMISSIONS"]' : '[]'});
        console.log(JSON.stringify({outcome:clean?"prompted":"unavailable"}))`;
      const probes = new Probes([process.execPath, '-e', script]);
      try {
        expect(await probes.request({ id: 'accessibility' })).toEqual({ outcome: 'prompted' });
      } finally {
        await probes.stop();
      }
    }
  });

  test('Claude: only the variables of env, on create and on resume', async () => {
    for (const resume of [false, true]) {
      const sdk = new FakeSdk();
      const driver = claudeDriver(sdk);
      const session = resume
        ? await driver.resume({ agent: 'claude', agentSessionId: 'saved' }, options, () => {})
        : await driver.create(options, () => {});
      try {
        const seen = await claudeProcessEnvironment(sdk.options!);
        expect(vibench(seen)).toEqual(env);
        expect(seen.HOME).toBe(process.env.HOME!);
      } finally {
        await session.stop();
      }
    }
  });

  test('Claude: without env, no VIBENCH_ variable at all', async () => {
    const sdk = new FakeSdk();
    const session = await claudeDriver(sdk).create({ ...options, env: undefined }, () => {});
    try {
      const seen = await claudeProcessEnvironment(sdk.options!);
      expect(vibench(seen)).toEqual({});
      expect(seen.HTTPS_PROXY).toBe(PROXY);
    } finally {
      await session.stop();
    }
  });

  test('Claude: inspect, its --version and its claude process, has none of them', async () => {
    const dir = tempDir();
    const claude = join(dir, 'claude');
    // Writes down the names only, then answers like claude --version.
    writeFileSync(claude, `#!/bin/sh\nenv | grep '^VIBENCH_' | cut -d= -f1 > '${dir}/version-env'\necho 2.9.0\n`);
    chmodSync(claude, 0o755);
    const sdk = new FakeSdk();
    const factory = ((args: Parameters<FakeSdk['factory']>[0]) =>
      Object.assign(sdk.factory(args), {
        accountInfo: async () => ({ tokenSource: 'oauth' }),
        supportedModels: async () => [],
      })) as FakeSdk['factory'];
    // With a state directory: probes run no commands of an agent, and get no guard for them.
    const driver = new SdkDriver(() => claude, createLogger('error'), 'test', factory, undefined, PROXY, undefined, undefined, dir);
    expect((await driver.inspect(AbortSignal.timeout(10000))).version).toBe('2.9.0');
    expect(readFileSync(join(dir, 'version-env'), 'utf8')).toBe('');
    expect(vibench(await claudeProcessEnvironment(sdk.options!))).toEqual({});
  });

  test('Codex: only the variables of env, and none without env', async () => {
    expect(vibench(await codexProcessEnvironment(env))).toEqual(env);
    const seen = await codexProcessEnvironment();
    expect(vibench(seen)).toEqual({});
    expect(seen.HOME).toBe(process.env.HOME!);
  });

  test('agy: only the variables of env in a session; none in an inspection, its probe included', async () => {
    const trace = traceHang('session-env agy');
    onTestFinished(trace.end);
    expect(vibench(await agyProcessEnvironment(env))).toEqual(env);
    trace.step('session seen');
    const dir = tempDir();
    const agy = join(dir, 'agy');
    // Writes down the names each of its processes has; without a model directory the inspection goes on to a probe.
    writeFileSync(agy, `#!/bin/sh\nenv | grep '^VIBENCH_' | cut -d= -f1 > '${dir}/'"$1"'-env'\n[ "$1" = --version ] && echo 1.5.32 && exit\nexit 1\n`);
    chmodSync(agy, 0o755);
    // With a state directory: neither runs commands of an agent, and they get no guard for them.
    const driver = new AgyDriver(() => agy, createLogger('error'), { home: dir, stateDir: tempDir() });
    await driver.inspect(AbortSignal.timeout(10000)).catch(() => {});
    trace.step('inspected');
    for (const process of ['--version', 'models', 'acp']) expect(readFileSync(join(dir, `${process}-env`), 'utf8')).toBe('');
  });

  test('Pi: only the variables of env in a session; none in an inspection', async () => {
    expect(vibench(await piProcessEnvironment(env))).toEqual(env);
    const dir = tempDir();
    const pi = join(dir, 'pi');
    writeFileSync(pi, `#!/bin/sh\nenv | grep '^VIBENCH_' | cut -d= -f1 > '${dir}/'"$1"'-env'\n[ "$1" = --version ] && echo 1.10.0 && exit\nexit 1\n`);
    chmodSync(pi, 0o755);
    await inspectPi(pi, { stateDir: tempDir() }, AbortSignal.timeout(10000)).catch(() => {});
    for (const process of ['--version', 'update', '--mode']) expect(readFileSync(join(dir, `${process}-env`), 'utf8')).toBe('');
  });

  test("all four processes get the user's settings and terminal paths, never dispatcher credentials or terminal keys", async () => {
    // As runtimeHome and loadConfig read them, not a copy of their lists; main.ts reads VIBENCH_LOG_LEVEL too.
    const read = new Set(['VIBENCH_LOG_LEVEL']);
    const sources: Record<string, string> = { VIBENCH_SERVER_URL: 'http://127.0.0.1:4620', VIBENCH_DISPATCHER_TOKEN: 'secret' };
    const recording = new Proxy(sources, { get: (target, name) => (typeof name === 'string' && read.add(name), Reflect.get(target, name)) });
    const osHome = tempDir();
    loadConfig({ argv: [], env: recording, home: osHome, vibenchHome: runtimeHome(recording, osHome, process.execPath) });
    expect(read).toContain('VIBENCH_HOME');
    const config = [...read];
    expect(config).toContain('VIBENCH_DISPATCHER_TOKEN');
    // agentEnvironment leaves them out by this prefix.
    expect(config.filter((name) => !name.startsWith('VIBENCH_'))).toEqual([]);
    const saved = [...config, ...Object.keys(USER_VARIABLES)].map((name) => [name, process.env[name]] as const);
    Object.assign(process.env, Object.fromEntries(config.map((name) => [name, `config-${name}`])), USER_VARIABLES);
    try {
      const terminal = { TEST_CONFIG_DIR: osHome, TEST_ONLY_TOKEN: 'synthetic' };
      setTerminalVariables(await sortVariables(terminal, process.env, async (path) => path === osHome));
      const sdk = new FakeSdk();
      const session = await claudeDriver(sdk).create(
        { ...options, env: sessionEnvironment(env, osHome, 'claude') },
        () => {},
      );
      const claude = await claudeProcessEnvironment(sdk.options!).finally(() => session.stop());
      const processes = {
        claude,
        codex: await codexProcessEnvironment(sessionEnvironment(env, osHome, 'codex')),
        agy: await agyProcessEnvironment(sessionEnvironment(env, osHome, 'agy')),
        pi: await piProcessEnvironment(sessionEnvironment(env, osHome, 'pi')),
      };
      for (const [agent, seen] of Object.entries(processes)) {
        expect(vibench(seen)).toEqual({
          ...env,
          VIBENCH_DEVICE_HOME: osHome,
          ...(agent === 'codex' ? {} : { VIBENCH_TERMINAL_ONLY: 'TEST_ONLY_TOKEN' }),
        });
        expect(seen.TEST_CONFIG_DIR).toBe(osHome);
        expect(seen.TEST_ONLY_TOKEN).toBeUndefined();
        expect(seen).toMatchObject({ HOME: process.env.HOME!, PATH: process.env.PATH!, ...USER_VARIABLES });
      }
    } finally {
      setTerminalVariables({ passed: {}, names: [] });
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

test('worktree cleanup strips dispatcher credentials and catches errors before the next scan', async () => {
  const dir = tempDir();
  const moved = join(dir, '.removing', crypto.randomUUID());
  mkdirSync(moved, { recursive: true });
  const proc = Bun.spawn(
    [
      process.execPath,
      '-e',
      `
      import { cleanRemovals } from './src/commands/worktree.ts';
      import { occupancy } from './src/commands/occupancy.ts';
      const spawn = Bun.spawn;
      let count = 0;
      Bun.spawn = (cmd, options) => {
        if (!options.env || Object.keys(options.env).some(k => k.startsWith('VIBENCH_'))) process.exit(2);
        if (cmd[0].endsWith('lsof')) throw Error('cannot inspect');
        if (++count === 1) throw Error('injected cleanup failure');
        return spawn(cmd, options);
      };
      if (!await occupancy('${dir}', 'darwin')) process.exit(3);
      await cleanRemovals('${dir}');
      await cleanRemovals('${dir}');
      console.log(count);
      `,
    ],
    { env: { ...process.env, VIBENCH_DISPATCHER_TOKEN: 'test-only' }, stdout: 'pipe', stderr: 'pipe' },
  );
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stderr).text()).toContain('injected cleanup failure');
  expect((await new Response(proc.stdout).text()).trim()).toBe('2');
  expect(existsSync(moved)).toBe(false);
});

test('storage du never inherits dispatcher credentials', async () => {
  const dir = tempDir();
  const probe = join(dir, 'du');
  writeFileSync(probe, '#!/bin/sh\nif /usr/bin/env | /usr/bin/grep -q "^VIBENCH_"; then exit 1; fi\necho "4 path"\n', {
    mode: 0o700,
  });
  const proc = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { du } from './src/commands/storage.ts'; console.log(await du('${dir}', new AbortController().signal, '${probe}'))`,
    ],
    {
      env: { ...process.env, VIBENCH_DISPATCHER_TOKEN: 'test-only' },
      stdout: 'pipe',
      stderr: 'ignore',
    },
  );
  expect(await proc.exited).toBe(0);
  expect((await new Response(proc.stdout).text()).trim()).toBe('4096');
});
