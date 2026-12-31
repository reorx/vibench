import { Database } from 'bun:sqlite';
import fc from 'fast-check';
import { readRecords } from '@vibench/perf';
import { DevicePerformance } from '../src/performance.ts';
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLOSE_CODES, DISPATCHER_WS_PATH, PROTOCOL_VERSION, type Result } from '@vibench/protocol';
import type { Config } from '../src/config.ts';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { deriveView, fileTraces } from '../../../packages/sessions/src/adapters/claude/view.ts';
import { claudeTurnReader } from '../../../packages/sessions/src/adapters/claude/turns.ts';
import { CodexDriver } from '../src/agents/codex/driver.ts';
import { SdkDriver } from '../src/agents/claude/sdk-driver.ts';
import { ClaudeGuard } from '../src/agents/claude/guard.ts';
import { Dispatcher, FatalError, type DispatcherDeps, type Timing } from '../src/dispatcher.ts';
import { LocalRunner } from '../src/local-runner.ts';
import { createLogger, type Logger } from '../src/log.ts';
import { recordAgentProcess } from '../src/orphans.ts';
import { defaultPrivacy } from '../src/privacy.ts';
import { shutdownOnSignal } from '../src/signals.ts';
import { FakeCodex } from './support/fake-codex.ts';
import { FakeDriver } from './support/fake-driver.ts';
import { FakeSdk } from './support/fake-sdk.ts';
import { FakeServer, type FakeServerOptions } from './support/fake-server.ts';
import { fixture } from './support/fixtures.ts';
import { DEVICE, localRunner } from './support/local-runner.ts';

const SESSION = 'ses_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A';
let apiRuns = 0;
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-dsp-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const fakeClaude = join(import.meta.dirname, 'support', 'fake-claude.sh');

const FAST: Timing = {
  pingIntervalMs: 30,
  welcomeTimeoutMs: 300,
  livenessTimeoutMs: 5000,
  reconnectBaseMs: 20,
  reconnectMaxMs: 80,
  shutdownAckMs: 200,
  orphanGraceMs: 150,
};
/** Long enough for a reconnect that must not happen: a retry comes reconnectBaseMs after a close. */
const NO_RECONNECT_MS = FAST.reconnectBaseMs * 3;

let cleanups: (() => Promise<void> | void)[] = [];
let stateDirs = 0;
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

function setup(
  options: {
    server?: FakeServerOptions;
    config?: Partial<Config>;
    guard?: ClaudeGuard;
    log?: Logger;
    timing?: Partial<Timing>;
    monitor?: DispatcherDeps['monitor'];
    perf?: DevicePerformance;
    sdk?: FakeSdk;
    codex?: FakeCodex;
  } = {},
) {
  const server = FakeServer.start(options.server ?? {});
  const driver = new FakeDriver();
  const config: Config = {
    serverUrl: `ws://127.0.0.1:${server.port}${DISPATCHER_WS_PATH}`,
    token: server.token,
    dispatcherId: 'dsp_test',
    dispatcherName: 'Test Mac',
    home: tmp,
    vibenchHome: join(tmp, 'vibench-home'),
    // No claude unless the test is about it: the version probe is a process for every hello and reconnect.
    claudePath: join(tmp, 'no-such-claude'),
    claudeProxy: 'none',
    worktreeRoot: join(tmp, 'worktrees'),
    attachmentRoot: join(tmp, 'attachments'),
    // Its own directory, unless the test is about a dispatcher that comes back to the same one.
    stateDir: join(tmp, 'state', String(++stateDirs)),
    ...options.config,
  };
  const timing = { ...FAST, ...options.timing };
  const log = options.log ?? createLogger('error');
  const guard = options.guard ?? new ClaudeGuard(tmp);
  const dispatcher = new Dispatcher(config, {
    driver: options.sdk
      ? new SdkDriver(
          () => process.execPath,
          log,
          'test',
          options.sdk.factory,
          guard,
          'none',
          undefined,
          undefined,
          config.stateDir,
        )
      : driver,
    additionalDrivers: options.codex ? [new CodexDriver(() => process.execPath, options.codex.factory)] : [],
    guard,
    log,
    timing,
    monitor: options.monitor,
    perf: options.perf,
    // Never the real ~/.claude: on this Mac it points into iCloud Drive (privacy-commands.test.ts has those cases).
    privacy: { ...defaultPrivacy(tmp, {}), locations: [] },
  });
  const running = dispatcher.run();
  running.catch(() => {});
  cleanups.push(async () => {
    // Tests that are about the wait for the last ACKs call shutdown() themselves; cleanup does not wait.
    timing.shutdownAckMs = 0;
    await dispatcher.shutdown();
    await running.catch(() => {});
    server.stop();
  });
  return { server, driver, dispatcher, running, stateDir: config.stateDir };
}

/** Until the dispatcher has processed the welcome of its count-th connection: the first thing it sends then is claude.guard. */
async function handshake(server: FakeServer, count = 1) {
  await server.waitFor(() => {
    const hello = server.messages.filter((m) => m.kind === 'hello')[count - 1];
    return hello && server.messages.slice(server.messages.indexOf(hello)).some((m) => m.kind === 'claude.guard');
  }, `welcome #${count}`);
}

/**
 * A Claude session started with this API key on the device's runner, over the SDK driver and a fake SDK: what the
 * driver reports (the session's events) is collected here, as the sessions package takes it on the device.
 */
async function startClaudeApi(apiKey: string) {
  const sdk = new FakeSdk();
  const dir = join(tmp, `api-key-${++apiRuns}`);
  mkdirSync(join(dir, 'home'), { recursive: true });
  const log = createLogger('error');
  const guard = new ClaudeGuard(join(dir, 'home'));
  // The state_dir of this device is `dir`: its store is there, and so is where the API key's files go.
  const driver = new SdkDriver(() => process.execPath, log, 'test', sdk.factory, guard, 'none', undefined, undefined, dir);
  const runner = localRunner({ dir, drivers: [driver], guard, log });
  cleanups.push(async () => runner.close());
  const started = await runner.runner.start(DEVICE, {
    ...fixture('command.session.start.api-key').payload,
    cwd: tmp,
    claudeAuth: { mode: 'api_key', apiKey },
    prompt: undefined,
  });
  expect(started).toEqual({ ok: true, value: undefined });
  return { sdk, waitForEvent: runner.waitForEvent };
}

/** The runner of the device's sessions inside a running dispatcher: the only thing that starts a session on it. */
function deviceRunner(dispatcher: Dispatcher): LocalRunner {
  const device = dispatcher as unknown as { device?: { running?: { runner: LocalRunner } } };
  if (!device.device?.running) throw new Error('the device sessions are not running');
  return device.device.running.runner;
}

it('设备的启动、命令、失败和内存只记录固定词汇，查不到不报错', async () => {
  const dir = mkdtempSync(join(tmp, 'perf-'));
  const log = createLogger('error', () => {});
  const perf = new DevicePerformance(dir, log);
  const { server, dispatcher, running } = setup({ log: perf.log, perf });
  await handshake(server);
  const secrets: string[] = [];
  await fc.assert(
    fc.asyncProperty(fc.uuid(), async (secret) => {
      secrets.push(secret);
      for (const name of ['fs.stat', 'fs.readBytes']) {
        const result = await server.command(name, (c) => {
          c.id += '_' + secret;
          c.payload.path = join(tmp, secret);
        });
        expect(result.ok).toBe(false);
        expect(typeof result.tookMs).toBe('number');
      }
      perf.log.warn('private ' + secret, { name: secret, code: secret, message: secret });
    }),
    { seed: 256, numRuns: 10 },
  );
  expect(await server.command('agent.inspect', (c) => (c.payload.agent = 'claude'))).toHaveProperty('tookMs');
  expect(await server.command('perf.memory')).toMatchObject({
    ok: true,
    tookMs: expect.any(Number),
    payload: { objects: { Array: expect.any(Number) } },
  });
  await dispatcher.shutdown();
  await running;
  const rows = await readRecords(dir);
  const minute = rows.find((r) => r.kind === 'minute')!;
  expect(minute.memMb).toBeGreaterThan(0);
  expect(minute.cmd['fs.stat']?.[0]).toBe(10);
  expect(minute.err.some((e) => e.operation === 'fs.stat')).toBe(false);
  expect(minute.err).toContainEqual(expect.objectContaining({ operation: 'fs.readBytes', count: 10, total: 10 }));
  const boot = rows.find((r) => r.kind === 'startup');
  if (boot?.kind !== 'startup') throw Error('startup was not recorded');
  expect(boot.spans.map((s) => s[0])).toEqual(
    expect.arrayContaining(['config', 'processes', 'open', 'migrate', 'sessions', 'connect', 'handshake', 'align']),
  );
  const inspect = rows.find((r) => r.kind === 'command' && r.name === 'agent.inspect');
  expect(inspect).toMatchObject({
    spans: expect.arrayContaining([['agent', expect.any(Number), expect.any(Number), -1, 'claude']]),
  });
  for (const secret of secrets) expect(JSON.stringify(rows)).not.toContain(secret);
});

describe('进程与资源（v18）', () => {
  const machine = async () => ({
    cpuCount: 10, load1: 1, load5: 1, load15: 1, memTotalBytes: 32, memUsedBytes: 16, memPressure: 'normal' as const,
    diskTotalBytes: 100, diskFreeBytes: 50,
  });

  it('连上之后补发最近一次采样，之后每次采样都发出去', async () => {
    const { server } = setup({ monitor: { timing: { sampleMs: 40 }, machine } });
    await handshake(server);
    const samples = () => server.messages.filter((m) => m.kind === 'monitor.state');
    await server.waitFor(() => samples().length >= 2, 'two monitor.state samples');
    expect(samples()[0]).toMatchObject({ kind: 'monitor.state', processes: [], machine: { cpuCount: 10 } });
  });

  it('process.end：没有这份登记时回 process_not_found', async () => {
    const { server } = setup({ monitor: { machine } });
    await handshake(server);
    expect(await server.command('process.end')).toMatchObject({ ok: false, error: { code: 'process_not_found' } });
  });
});

it('dispatches v10 file commands and rejects oversized chunks over WebSocket', async () => {
  const logs: string[] = [];
  const { server } = setup({ log: createLogger('debug', (line) => void logs.push(line)) });
  await handshake(server);
  const path = join(tmp, 'v10-evidence.bin');
  writeFileSync(path, Buffer.from([0, 255, 1, 128]));
  expect(
    expectOk(
      await server.command('fs.stat', (c) => {
        c.payload = { path, hash: true };
      }),
    ),
  ).toMatchObject({ name: 'fs.stat', payload: { path, size: 4, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) } });
  expect(
    expectOk(
      await server.command('fs.readBytes', (c) => {
        c.payload = { path, offset: 1, length: 10 };
      }),
    ),
  ).toMatchObject({ name: 'fs.readBytes', payload: { path, offset: 1, size: 4, base64: '/wGA', eof: true } });
  expectError(
    await server.command('fs.readBytes', (c) => {
      c.payload = { path, offset: 0, length: 4194305 };
    }),
    'invalid_command',
  );
  expectError(
    await server.command('fs.stat', (c) => {
      c.payload.path = join(tmp, 'v10-missing');
    }),
    'path_not_found',
  );
  expectError(
    await server.command('fs.stat', (c) => {
      c.payload.path = tmp;
    }),
    'not_a_file',
  );
  expectError(
    await server.command('fs.readBytes', (c) => {
      c.payload.path = tmp;
    }),
    'not_a_file',
  );
  expect(logs.filter((line) => line.includes('command failed'))).toEqual([
    expect.stringMatching(/DEBUG .*fs\.stat.*path_not_found/),
    expect.stringMatching(/DEBUG .*fs\.stat.*not_a_file/),
    expect.stringMatching(/WARN .*fs\.readBytes.*not_a_file/),
  ]);
  expect(server.violations).toEqual([]);
});

it('dispatches v12 attachment commands into attachment_root and refuses a name that leaves it', async () => {
  const { server } = setup();
  await handshake(server);
  const path = join(tmp, 'attachments', 'iss_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A', 'ii_01K6A8Q2ZB7M3X9T4V5W6Y7Z8B', 'design-login.png');
  expect(expectOk(await server.command('attachment.stat', () => {}))).toMatchObject({ payload: { path, present: false } });
  expect(expectOk(await server.command('attachment.write', () => {}))).toMatchObject({ payload: { path, complete: true } });
  expect(readFileSync(path, 'utf8')).toBe('hello');
  expect(expectOk(await server.command('attachment.stat', () => {}))).toMatchObject({ payload: { path, present: true } });
  expectError(
    await server.command('attachment.write', (c) => {
      c.payload.name = '../../escape.png';
    }),
    'invalid_command',
  );
  expect(existsSync(join(tmp, 'attachments', 'iss_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A', 'escape.png'))).toBe(false);
});

// The sessions this dispatcher runs itself (phase 5 of the runtime layering, step 7): its store, the
// sessions.* commands and messages over the connection. What the package and the sync do with them is tested
// in packages/sessions; here, that the dispatcher wires them to the connection and the drivers.
describe('the sessions this dispatcher runs itself', () => {
  const AS = 'as_01K9C0N2P3Q4R5S6T7V8W9X0Y1';
  const open = (c: any) => {
    c.payload.options.deviceId = 'dsp_test';
    c.payload.options.cwd = tmp;
  };
  const openWithMcp = (c: any) => {
    open(c);
    c.payload.options.launch = { mcpServers: [{ name: 'coordinator', path: '/mcp/crd_1/router', required: true }] };
  };

  it('hello says the store is ready, with its id; once welcomed the dispatcher says sessions.synced', async () => {
    const { server, stateDir } = setup();
    await handshake(server);
    expect(server.hellos[0]).toMatchObject({ sessionsStore: { state: 'ready' }, sync: [] });
    expect(server.hellos[0]!.sessionsStore.id).toEqual(expect.any(String));
    await server.waitFor(() => server.messages.some((m) => m.kind === 'sessions.synced'), 'sessions.synced');
    expect(server.messages.find((m) => m.kind === 'sessions.synced')).toEqual({ kind: 'sessions.synced', missing: [] });
    expect(statSync(join(stateDir, 'sessions.sqlite')).mode & 0o777).toBe(0o600);
    expect(server.violations).toEqual([]);
  });

  it('runs sessions.open once by its key: the session starts here, its rows and events go up', async () => {
    const { server, driver } = setup();
    await handshake(server);
    expect(expectOk(await server.command('sessions.open', open)).payload).toEqual({});
    await server.waitFor(() => driver.sessions.length === 1, 'the start');
    expect(driver.last.options.cwd).toBe(tmp);
    await server.waitFor(
      () => server.messages.some((m) => m.kind === 'sessions.replica' && m.sessionId === AS),
      'the session’s rows',
    );
    // The same open again: the same answer, nothing more started.
    expect(expectOk(await server.command('sessions.open', open)).payload).toEqual({});
    expectOk(await server.command('sessions.stop'));
    await server.waitFor(() => driver.last.stopped, 'the stop');
    expect(driver.sessions).toHaveLength(1);
    expect(server.violations).toEqual([]);
  });

  // 决定 31 (B9 handoff 7), review rl-p6-rev9 B5: the store has the session ended while this dispatcher still holds its
  // process (a late end). process.end for it has the runner stop the process; the session's request, queued input and
  // recovery stay as they were (no stop of the session).
  it('a held process of a session the store has ended: its runner stops it, the session is left as it was', async () => {
    const { server, driver, stateDir, dispatcher } = setup();
    await handshake(server);
    expectOk(await server.command('sessions.open', open));
    await server.waitFor(() => driver.sessions.length === 1, 'the start');
    const path = join(stateDir, 'sessions.sqlite');
    const write = new Database(path);
    const at = '2026-12-10T00:00:00.000Z';
    write.run(`UPDATE as_sessions SET status = 'ended', end_reason = 'lost', ended_at = ? WHERE id = ?`, [at, AS]);
    const request = JSON.stringify({ kind: 'request', requestId: 'q', toolName: 'AskUserQuestion', input: {}, state: 'pending', request: { kind: 'question', native: true, questions: [] } });
    write.run(`INSERT INTO as_items (session_id, kind, request_id, data, created_at, updated_at) VALUES (?, 'request', 'q', ?, ?, ?)`, [AS, request, at, at]);
    write.close();
    const look = () => {
      const db = new Database(path, { readonly: true });
      const row = db.query('SELECT status, end_reason, recovering, stop_requested FROM as_sessions WHERE id = ?').get(AS);
      const items = db.query("SELECT kind, delivery, json_extract(data, '$.state') AS state FROM as_items WHERE session_id = ? AND kind IN ('request', 'user_message') ORDER BY id").all(AS);
      db.close();
      return { row, items };
    };
    (dispatcher as unknown as { device: { tick(): void } }).device.tick();
    const before = look();
    const stopEnded = (dispatcher as unknown as { device: { stopEndedHeld(id: string): Promise<boolean> } }).device;
    expect(await stopEnded.stopEndedHeld(AS)).toBe(true);
    await server.waitFor(() => driver.last.stopped, 'the stop of the held process');
    await Bun.sleep(50);
    expect(look()).toEqual(before);
    expect(await stopEnded.stopEndedHeld('as_not_there')).toBe(false);
    expect(server.violations).toEqual([]);
  });

  it('answers a command for a session the store does not have with session_not_found, and starts nothing', async () => {
    const { server, driver } = setup();
    await handshake(server);
    expectError(await server.command('sessions.send'), 'session_not_found');
    expect(driver.sessions).toHaveLength(0);
  });

  // Protocol 29: the commands of an Issue's session run on the device's store since A5 (a session it does not have:
  // session_not_found, nothing started); sessions.forget since A6 (review rl-p6-rev3 B2).
  it.each(['answer', 'compact', 'release', 'configure', 'add_request'])(
    'runs sessions.%s on the store: a session it does not have is session_not_found, nothing started',
    async (name) => {
      const { server, driver } = setup();
      await handshake(server);
      expectError(await server.command(`sessions.${name}`), 'session_not_found');
      expect(driver.sessions).toHaveLength(0);
      expect(server.connections).toBe(1);
      expect(server.violations).toEqual([]);
    },
  );

  it('runs sessions.configure of a session it has, once by its key', async () => {
    const { server } = setup();
    await handshake(server);
    expectOk(await server.command('sessions.open', open));
    const configure = (c: any) => {
      c.payload.commandId = '0b9a7c3e-4d2f-4b1a-9c8e-7f6a5b4c3d2e';
      c.payload.policy = { afterHalt: 'wait' };
    };
    expect(expectOk(await server.command('sessions.configure', configure)).payload).toEqual({});
    expect(expectOk(await server.command('sessions.configure', configure)).payload).toEqual({});
    expect(server.violations).toEqual([]);
  });

  it('runs sessions.forget on the store: a session it does not have is forgotten all the same, one it has is detached', async () => {
    const { server, driver } = setup();
    await handshake(server);
    expect(expectOk(await server.command('sessions.forget')).payload).toEqual({});
    expect(driver.sessions).toHaveLength(0);
    expectOk(await server.command('sessions.open', open));
    const forget = (c: any) => (c.payload.sessionId = fixture('command.sessions.open').payload.sessionId);
    expect(expectOk(await server.command('sessions.forget', forget)).payload).toEqual({});
    expect(server.connections).toBe(1);
    expectOk(await server.command('fs.read', (c) => (c.payload.path = fakeClaude)));
    expect(server.violations).toEqual([]);
  });

  it('takes the three messages about sessions and goes on with the next command', async () => {
    const { server } = setup();
    await handshake(server);
    for (const name of ['sessions.replica.ack', 'sessions.event.ack', 'sessions.claude_api.refused'])
      server.send(fixture(name));
    expectError(await server.command('sessions.stop'), 'session_not_found');
    expect(server.results).toHaveLength(1);
    expect(server.connections).toBe(1);
    expect(server.violations).toEqual([]);
  });

  it('Claude’s pause, the process monitor and process.end reach the device’s sessions', async () => {
    const home = join(tmp, 'halt-device');
    mkdirSync(home, { recursive: true });
    const guard = new ClaudeGuard(home);
    const { server, driver, stateDir, dispatcher } = setup({ guard });
    await handshake(server);
    expectOk(await server.command('sessions.open', open));
    await server.waitFor(() => driver.sessions.length === 1, 'the start');
    driver.last.emit({ type: 'spawned', pid: 4_100_001 });
    await server.waitFor(() => {
      const db = new Database(join(stateDir, 'sessions.sqlite'), { readonly: true });
      const count = (db.query('SELECT count(*) AS n FROM as_runs').get() as { n: number }).n;
      db.close();
      return count === 1;
    }, 'the device session in as_runs');
    // What the process monitor and process.end are given: the processes of the device's sessions.
    const running = (dispatcher as unknown as { runningProcesses(): Map<number, string> }).runningProcesses();
    expect([...running]).toEqual([[4_100_001, AS]]);
    writeFileSync(join(home, '.halt.claude'), 'test pause');
    await guard.refresh();
    expect(driver.last.stopped).toBe(true);
    rmSync(join(home, '.halt.claude'));
    await guard.refresh();
  });

  it('a session with MCP servers gets the MCP relay’s addresses (KI-147, KI-148); shutdown stops the relay', async () => {
    const { server, driver, dispatcher } = setup();
    await handshake(server);
    expectOk(await server.command('sessions.open', openWithMcp));
    await server.waitFor(() => driver.sessions.length === 1, 'the start');
    const url = driver.last.options.mcpServers?.[0]?.url ?? '';
    expect(new URL(url).hostname).toBe('127.0.0.1');
    expect(new URL(url).pathname.startsWith('/mcp-relay/')).toBe(true);
    expect(driver.last.options.mcpToolTimeoutMs).toBe(690_000);
    await dispatcher.shutdown();
    const after = await fetch(url, { method: 'POST', body: '{}' }).then(
      (response) => response.status,
      () => 'refused',
    );
    expect(after).toBe('refused');
  });

  it('run ends with a fatal error: the MCP relay stops too (no port left listening)', async () => {
    const { server, driver, running } = setup();
    await handshake(server);
    expectOk(await server.command('sessions.open', openWithMcp));
    await server.waitFor(() => driver.sessions.length === 1, 'the start');
    const url = driver.sessions[0]!.options.mcpServers![0]!.url;
    server.disconnect(CLOSE_CODES.replaced, 'replaced');
    expect(
      await running.then(
        () => undefined,
        (e: unknown) => e,
      ),
    ).toBeInstanceOf(FatalError);
    const after = await fetch(url, { method: 'POST', body: '{}' }).then(
      (response) => response.status,
      () => 'refused',
    );
    expect(after).toBe('refused');
  });

  it('shutdown ends the processes of the device’s sessions', async () => {
    const { server, driver, dispatcher } = setup();
    await handshake(server);
    expectOk(await server.command('sessions.open', open));
    await server.waitFor(() => driver.sessions.length === 1, 'the start');
    await dispatcher.shutdown();
    expect(driver.last.stopped).toBe(true);
  });

  // kb/plans/2026-12-22-agent-speed.md「戊」: the whole way of a stop ends in the store's clean close.
  it('a normal stop, and an end by a fatal error, close the store: the next start does not check it', async () => {
    const stateDir = join(tmp, 'state-clean-close');
    const mark = join(stateDir, 'sessions.sqlite.clean');
    const logs: string[] = [];
    const log = createLogger('info', (line) => void logs.push(line));
    const first = setup({ config: { stateDir }, log });
    await handshake(first.server);
    expectOk(await first.server.command('sessions.open', open));
    await first.server.waitFor(() => first.driver.sessions.length === 1, 'the start');
    expect(existsSync(mark)).toBe(false);
    await first.dispatcher.shutdown();
    await first.running;
    expect(existsSync(mark)).toBe(true);
    expect(logs.join(' ')).toContain('checking the whole device store');

    logs.length = 0;
    const second = setup({ config: { stateDir }, log });
    await handshake(second.server);
    expect(existsSync(mark)).toBe(false);
    expect(logs.join(' ')).toContain('"checked":false');
    second.server.disconnect(CLOSE_CODES.replaced, 'another one');
    await second.running.catch(() => {});
    expect(existsSync(mark)).toBe(true);
  });

  it('a sessions.claude_api that breaks the protocol is dropped, and its key goes in no log line', async () => {
    const logs: string[] = [];
    const { server } = setup({ log: createLogger('debug', (line) => void logs.push(line)) });
    await handshake(server);
    const key = 'synthetic-top-level-key';
    server.send({
      kind: 'sessions.claude_api',
      requestId: `req_${key}`,
      claudeAuth: { mode: 'api_key', apiKey: key },
      version: 3,
    });
    expectError(await server.command('sessions.stop'), 'session_not_found');
    expect(logs.some((line) => line.includes('sessions.claude_api'))).toBe(true);
    expect(logs.join('')).not.toContain(key);
    expect(server.connections).toBe(1);
  });

  // issue-on-sessions.md「逻辑变动」6A: a sessions.open that breaks the protocol carries the session's two
  // credentials; whatever field they come back in (here the frame's id), they go in no log line nor answer.
  it('a sessions.open that breaks the protocol: answered when it can be, neither credential in a log line or the answer', async () => {
    const logs: string[] = [];
    const { server } = setup({ log: createLogger('debug', (line) => void logs.push(line)) });
    await handshake(server);
    const MCP = 'synthetic-mcp-credential-for-tests';
    const CLI = 'synthetic-cli-credential-for-tests';
    const frame = fixture('command.sessions.open');
    frame.payload.credential = MCP;
    frame.payload.cliCredential = CLI;
    frame.payload.options.cwd = 'relative/path';
    server.send({ ...frame, id: 'cmd_bad_1' });
    server.send({ ...frame, id: `cmd_${CLI}` });
    server.send({ ...frame, id: `cmd_${MCP}` });
    const answered = await server.waitFor(() => server.results.find((r) => r.id === 'cmd_bad_1'));
    expectError(answered, 'invalid_command');
    expectError(await server.command('sessions.stop'), 'session_not_found');
    const seen = JSON.stringify(server.results) + logs.join('\n');
    expect(logs.some((line) => line.includes('sessions.open'))).toBe(true);
    expect(seen).not.toContain(CLI);
    expect(seen).not.toContain(MCP);
    expect(server.connections).toBe(1);
  });

  // Review rl-p6-rev3 S2: a frame that carries a Claude key and the session's credentials too.
  it('a frame of the old session.start (no longer a command) with a Claude key and the session credentials: none of them logged', async () => {
    const logs: string[] = [];
    const { server } = setup({ log: createLogger('debug', (line) => void logs.push(line)) });
    await handshake(server);
    const KEY = 'synthetic-claude-key-for-tests';
    const AUTH = 'synthetic-session-auth-for-tests';
    const TOKEN = 'synthetic-mcp-token-for-tests';
    const frame = fixture('command.session.start.env');
    frame.payload.claudeAuth = { mode: 'api_key', apiKey: KEY };
    frame.payload.env.VIBENCH_SESSION_AUTH = AUTH;
    frame.payload.env.VIBENCH_MCP_TOKEN = TOKEN;
    frame.payload.cwd = 'relative/path';
    server.send({ ...frame, id: `cmd_${AUTH}`, name: `session.start ${TOKEN}` });
    server.send({ ...frame, id: `cmd_${KEY}` });
    expectError(await server.command('sessions.stop'), 'session_not_found');
    const seen = JSON.stringify(server.results) + logs.join('\n');
    expect(seen).not.toContain(KEY);
    expect(seen).not.toContain(AUTH);
    expect(seen).not.toContain(TOKEN);
    expect(server.connections).toBe(1);
  });

  it('a store that cannot be opened (D22): hello says why, sessions.* answer store_unavailable, the rest of the dispatcher runs', async () => {
    const stateDir = join(tmp, 'state', 'store-is-a-directory');
    mkdirSync(join(stateDir, 'sessions.sqlite'), { recursive: true });
    const { server, driver } = setup({ config: { stateDir } });
    await handshake(server);
    expect(server.hellos[0]).toMatchObject({ sessionsStore: { state: 'unavailable' }, sync: [] });
    expect(server.hellos[0]!.sessionsStore.reason).toContain('cannot open the store');
    expectError(await server.command('sessions.open', open), 'store_unavailable');
    expect(driver.sessions).toHaveLength(0);
    expectOk(await server.command('fs.read', (c) => (c.payload.path = fakeClaude)));
    expect(server.violations).toEqual([]);
  });
});

function expectOk(result: Result) {
  if (!result.ok) throw new Error(`command failed: ${JSON.stringify(result.error)}`);
  return result;
}

function expectError(result: Result, code: string) {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.code).toBe(code);
}

describe('建立连接', () => {
  it('reports download failure until a compatible welcome clears the marker', async () => {
    const stateDir = mkdtempSync(join(tmp, 'update-'));
    const path = join(stateDir, 'self-update-backoff.json');
    writeFileSync(path, JSON.stringify({ attemptedAt: Date.now(), failed: 'direct' }));
    const { server } = setup({
      config: { stateDir, autoUpdate: true, claudeProxy: 'http://user:SECRET@localhost:8888' },
    });
    await handshake(server);
    expect(server.hellos[0]!.dispatcher).toMatchObject({
      downloadFailed: 'direct',
      claudeProxy: 'http://localhost:8888',
    });
    expect(existsSync(path)).toBe(false);
  });

  it('连接时带上密钥，第一条消息是 hello，报告身份、协议版本和 claude', async () => {
    const { server } = setup({ config: { claudePath: fakeClaude } });
    await handshake(server);
    expect(server.authHeaders[0]).toBe(`Bearer ${server.token}`);
    expect(server.hellos[0]).toMatchObject({
      kind: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      dispatcher: {
        id: 'dsp_test',
        name: 'Test Mac',
        os: process.platform,
        arch: process.arch,
        home: tmp,
        vibenchHome: join(tmp, 'vibench-home'),
        claudeProxy: 'none',
      },
      claude: { path: fakeClaude, version: '9.9.9' },
    });
    // Since B10 the hello has no `sessions` of raw events: the device store's two parts are all there is.
    expect(server.hellos[0]).not.toHaveProperty('sessions');
    expect(server.violations).toEqual([]);
  });

  it.skipIf(process.platform !== 'darwin')('hello 带设备这一次开机的编号和时间，断线重连、换一个 Dispatcher 都不变', async () => {
    const { server } = setup();
    await handshake(server);
    const { boot } = server.hellos[0]!.dispatcher;
    expect(boot).toEqual({ id: expect.stringMatching(/^[0-9A-F-]{36}$/), at: expect.any(String) });
    server.disconnect();
    await handshake(server, 2);
    expect(server.hellos[1]!.dispatcher.boot?.id).toBe(boot!.id);
    const other = setup();
    await handshake(other.server);
    expect(other.server.hellos[0]!.dispatcher.boot?.id).toBe(boot!.id);
  });

  it('找不到 claude 时 hello 不带 claude，照样完成握手', async () => {
    const { server } = setup({ config: { claudePath: join(tmp, 'no-such-claude') } });
    await handshake(server);
    expect(server.hellos[0]!.claude).toBeUndefined();
    expectOk(await server.command('fs.read', (c) => (c.payload.path = fakeClaude)));
  });

  it('定时发送 WebSocket ping', async () => {
    const { server } = setup({ timing: { pingIntervalMs: 10 } });
    await handshake(server);
    await server.waitFor(() => server.pings >= 2, 'two pings');
  });

  it('断线后自动重连', async () => {
    const { server } = setup();
    await handshake(server);
    server.disconnect();
    await handshake(server, 2);
    expect(server.connections).toBe(2);
  });

  it('Server 一直连不上时持续重试', async () => {
    const { server } = setup({ server: { refuseUpgradeStatus: 502 }, timing: { reconnectBaseMs: 5, reconnectMaxMs: 10 } });
    await server.waitFor(() => server.authHeaders.length >= 3, 'three attempts');
    expect(server.hellos).toEqual([]);
  });

  it('密钥不对时 Server 以 4401 关闭，Dispatcher 报错退出，不再重连', async () => {
    const { server, running } = setup({ config: { token: 'wrong' } });
    // Awaited on purpose: a pending `expect(running).rejects` stalls the loop and the socket reports 1006.
    const error = await running.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(FatalError);
    expect(String(error)).toMatch(/token/);
    await Bun.sleep(NO_RECONNECT_MS);
    expect(server.authHeaders).toHaveLength(1);
    expect(server.hellos).toEqual([]);
  });

  it('握手阶段 Server 以 4400 关闭时报错退出，因为重发同一条 hello 结果不会变', async () => {
    const { server, running } = setup({
      server: { closeOnHello: { code: CLOSE_CODES.protocolError, reason: 'message broke the protocol' } },
    });
    expect(
      await running.then(
        () => undefined,
        (e: unknown) => e,
      ),
    ).toBeInstanceOf(FatalError);
    await Bun.sleep(NO_RECONNECT_MS);
    expect(server.connections).toBe(1);
  });

  it('握手完成后 Server 以 4400 关闭时照常重连', async () => {
    const { server } = setup();
    await handshake(server);
    server.disconnect(CLOSE_CODES.protocolError, 'message broke the protocol');
    await handshake(server, 2);
    expect(server.connections).toBe(2);
  });

  it('迟迟收不到 welcome 时断开重连', async () => {
    // The welcome limit runs from the open; without a claude to probe, the hello goes out well within it.
    const { server } = setup({ server: { silent: true }, timing: { welcomeTimeoutMs: 100 } });
    await server.waitFor(() => server.hellos.length >= 2, 'second hello', 3000);
  });

  it('welcome 的协议版本不一致时报错退出，不再重连', async () => {
    const { server, running } = setup({ server: { protocolVersion: PROTOCOL_VERSION + 1 } });
    expect(running).rejects.toBeInstanceOf(FatalError);
    await running.catch(() => {});
    await Bun.sleep(NO_RECONNECT_MS);
    expect(server.connections).toBe(1);
  });

  it('Server 以版本不一致关闭连接时报错退出', async () => {
    const { server, running } = setup();
    await handshake(server);
    server.disconnect(CLOSE_CODES.versionMismatch, 'version');
    expect(running).rejects.toThrow(/version/);
    await running.catch(() => {});
    await Bun.sleep(NO_RECONNECT_MS);
    expect(server.connections).toBe(1);
  });

  it('同一个 id 的另一个 Dispatcher 顶替了连接时报错退出', async () => {
    const { server, running } = setup();
    await handshake(server);
    server.disconnect(CLOSE_CODES.replaced, 'replaced');
    expect(running).rejects.toThrow(/dsp_test/);
    await running.catch(() => {});
  });
});

describe('命令', () => {
  it.each(['目录校验失败', '子目录清理失败'])('%s时仍可握手并使用订阅和 Codex，API 单独报错', async (problem) => {
    const stateDir = mkdtempSync(join(tmp, 'bad-auth-'));
    const authDir = join(stateDir, 'claude-auth');
    mkdirSync(authDir, { mode: 0o700 });
    const apiKey = 'synthetic-disabled-auth-key';
    const blocked = problem === '目录校验失败' ? authDir : join(authDir, 'launch-ABC123');
    if (blocked !== authDir) {
      mkdirSync(blocked, { mode: 0o700 });
      writeFileSync(join(blocked, 'key'), apiKey, { mode: 0o600 });
    }
    chmodSync(blocked, 0o500);
    cleanups.push(() => chmodSync(blocked, 0o700));
    const logs: string[] = [];
    const { server, running, driver, dispatcher } = setup({
      config: { stateDir },
      codex: new FakeCodex(),
      log: createLogger('debug', (line) => logs.push(line)),
    });
    await Promise.race([handshake(server), running]);
    chmodSync(blocked, 0o700);
    expectError(
      await server.command('agent.inspect.api-key', (c) => {
        c.payload.cwd = tmp;
        c.payload.claudeAuth.apiKey = apiKey;
      }),
      'capability_unavailable',
    );
    // The device's runner is what starts a session; it is given the same refusal (local-runner.test.ts has the unit).
    const runner = deviceRunner(dispatcher);
    const withKey = { ...fixture('command.session.start.api-key').payload, cwd: tmp, claudeAuth: { mode: 'api_key', apiKey } };
    expect(await runner.start(DEVICE, withKey)).toMatchObject({ ok: false, error: { code: 'capability_unavailable' } });
    expect(
      await runner.start(DEVICE, { ...withKey, resume: { agent: 'claude', agentSessionId: 'abcd0000-0000-4000-8000-000000000000' } }),
    ).toMatchObject({ ok: false, error: { code: 'capability_unavailable' } });
    expect(driver.sessions).toHaveLength(0);
    for (const agent of ['claude', 'codex'] as const) {
      expectOk(await server.command('agent.inspect', (c) => (c.payload.agent = agent)));
      const sessionId = `ses_auth_survives_${agent}`;
      expect(
        await runner.start(DEVICE, { ...fixture('command.session.start').payload, agent, cwd: tmp, sessionId, prompt: undefined }),
      ).toEqual({ ok: true, value: undefined });
      expect(await runner.send(DEVICE, { sessionId, text: 'go' })).toEqual({ ok: true, value: undefined });
    }
    expect(logs.some((line) => line.includes('could not recover Claude API credentials'))).toBe(true);
    expect(logs.join('')).not.toContain(apiKey);
  });

  it('SIGTERM 遇到 API 清理错误也等另一会话退出，之后以 1 退出', async () => {
    const logs: string[] = [];
    const log = createLogger('debug', (line) => logs.push(line));
    const codex = new FakeCodex();
    const closing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const close = codex.close.bind(codex);
    codex.close = async () => {
      closing.resolve();
      await release.promise;
      await close();
    };
    const { server, dispatcher, stateDir } = setup({ sdk: new FakeSdk(), codex, log });
    await handshake(server);
    const runner = deviceRunner(dispatcher);
    const api = 'ses_auth_cleanup_fails';
    const other = 'ses_codex_still_closing';
    const apiKey = 'synthetic-shutdown-key';
    for (const [name, sessionId, agent] of [
      ['session.start.api-key', api, 'claude'],
      ['session.start', other, 'codex'],
    ] as const) {
      const payload = { ...fixture(`command.${name}`).payload, agent, sessionId, cwd: tmp, prompt: undefined };
      if (payload.claudeAuth) payload.claudeAuth.apiKey = apiKey;
      expect(await runner.start(DEVICE, payload)).toEqual({ ok: true, value: undefined });
    }
    const authDir = join(stateDir, 'claude-auth');
    const exits: number[] = [];
    chmodSync(authDir, 0o500);
    try {
      shutdownOnSignal(dispatcher, log, (code) => {
        exits.push(code);
      })('SIGTERM');
      await closing.promise;
      // The Codex session is still closing: the API session's cleanup error does not end the wait for it.
      await Bun.sleep(20);
      expect(exits).toEqual([]);
      release.resolve();
      await server.waitFor(() => exits.length, 'signal exit');
      expect(exits).toEqual([1]);
      expect(logs.join('')).toContain('could not remove Claude API credential directory');
      expect(logs.join('')).not.toContain(apiKey);
    } finally {
      chmodSync(authDir, 0o700);
      release.resolve();
    }
  });

  it.each(['type', 'subtype', 'result', 'success', 'abcd'])(
    '短凭证 %s 过滤后 Server 仍可读 Claude 初始化、输入 ID、工具和回合结果',
    async (apiKey) => {
      const { waitForEvent, sdk } = await startClaudeApi(apiKey);
      const id = 'abcd0000-0000-4000-8000-000000000000';
      for (const message of [
        {
          type: 'system',
          subtype: 'init',
          apiKeySource: 'apiKeyHelper',
          model: 'claude-fixture',
          extra: `token ${apiKey}`,
        },
        {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: `token ${apiKey}` },
              { type: 'tool_use', id: 'toolu_01', name: 'Bash', input: { [apiKey]: apiKey } },
            ],
          },
        },
        { type: 'result', subtype: 'success', result: `token ${apiKey}`, user_message_uuids: [id], uuid: id },
      ])
        sdk.emit({ ...message, session_id: sdk.sessionId } as unknown as SDKMessage);
      const init = await waitForEvent('session.message');
      const assistant = await waitForEvent('session.message', 2);
      const result = await waitForEvent('session.message', 3);
      const context = { resumed: false, interruptPending: false, compacting: false };
      expect(deriveView(init, context).startedInfo).toEqual({ model: 'claude-fixture' });
      expect(init.payload).toMatchObject({ message: { apiKeySource: 'apiKeyHelper', extra: 'token [redacted]' } });
      expect(deriveView(assistant, context).items).toMatchObject([
        { data: { kind: 'assistant_text', text: 'token [redacted]' } },
        { toolUseId: 'toolu_01', detail: { input: { '[redacted]': '[redacted]' } } },
      ]);
      expect(claudeTurnReader.inputIds(result).handled).toEqual([id]);
      expect(claudeTurnReader.reply(result)).toEqual({ text: 'token [redacted]', final: true });
      expect(deriveView(result, context).items).toMatchObject([{ data: { kind: 'turn_end', outcome: 'completed' } }]);
    },
  );

  it.each(['Question', 'questions', 'options', 'label', 'kind'])(
    '工具脱敏：短凭证 %s 保留 Server 提问分流与选项结构',
    async (apiKey) => {
      const { waitForEvent, sdk } = await startClaudeApi(apiKey);
      const toolUseId = `toolu_${apiKey}`;
      const options = [{ label: `Option ${apiKey}`, description: `Details ${apiKey}` }];
      const question = { question: 'Choose', header: `Choice ${apiKey}`, multiSelect: true, options };
      const input = {
        questions: [apiKey === 'kind' ? { ...question, kind: apiKey } : question],
        extra: { [apiKey]: apiKey },
      };
      void sdk.options!.canUseTool!('AskUserQuestion', input, {
        signal: new AbortController().signal,
        toolUseID: toolUseId,
        requestId: 'fixture-permission',
      });

      const request = await waitForEvent('session.request');
      const context = { resumed: false, interruptPending: false, compacting: false };
      const redactedOptions = [{ label: 'Option [redacted]', description: 'Details [redacted]' }];
      expect(deriveView(request, context).items).toMatchObject([
        {
          toolUseId,
          data: {
            kind: 'request',
            toolName: 'AskUserQuestion',
            input: { extra: { '[redacted]': '[redacted]' } },
            request:
              apiKey === 'kind'
                ? {
                    kind: 'question',
                    questions: undefined,
                    previewQuestions: [{ question: 'Choose', multiSelect: true, options: redactedOptions }],
                  }
                : {
                    kind: 'question',
                    questions: [{ ...question, header: 'Choice [redacted]', options: redactedOptions }],
                  },
          },
        },
      ]);
    },
  );

  it.each(['PlanMode', 'plan', 'planFilePath'])(
    '工具脱敏：短凭证 %s 保留 Server plan 审批分流与字段',
    async (apiKey) => {
      const { waitForEvent, sdk } = await startClaudeApi(apiKey);
      const toolUseId = 'toolu_01';
      const input = { plan: `Draft ${apiKey}`, planFilePath: `/work/${apiKey}.md`, extra: { [apiKey]: apiKey } };
      void sdk.options!.canUseTool!('ExitPlanMode', input, {
        signal: new AbortController().signal,
        toolUseID: toolUseId,
        requestId: 'fixture-permission',
      });

      const request = await waitForEvent('session.request');
      const context = { resumed: false, interruptPending: false, compacting: false };
      expect(deriveView(request, context).items).toMatchObject([
        {
          toolUseId,
          data: {
            kind: 'request',
            toolName: 'ExitPlanMode',
            input: { extra: { '[redacted]': '[redacted]' } },
            request: { kind: 'plan', plan: { plan: 'Draft [redacted]', planFilePath: '/work/[redacted].md' } },
          },
        },
      ]);
    },
  );

  it.each([
    ['Bash', 'command', 'command'],
    ['Bash', 'command', 'Bash'],
    ['Write', 'file_path', 'file_path'],
  ])('工具脱敏：%s 的 %s 在 Key 为 %s 时保留文件归因', async (tool, field, apiKey) => {
    const { waitForEvent, sdk } = await startClaudeApi(apiKey);
    const value = tool === 'Bash' ? `printf ${apiKey} > summary.md` : `/work/${apiKey}.md`;
    const message = {
      content: [
        { type: 'tool_use', id: 'toolu_01', name: tool, input: { [field]: value, extra: { [apiKey]: apiKey } } },
        { type: 'tool_use', id: 'toolu_02', name: `mcp__fixture__${apiKey}`, input: { [apiKey]: apiKey } },
      ],
    };
    sdk.emit({ type: 'assistant', message, session_id: sdk.sessionId } as unknown as SDKMessage);
    const event = await waitForEvent('session.message');
    const context = { resumed: false, interruptPending: false, compacting: false };
    const [known, unknown] = deriveView(event, context).items;
    expect(known).toMatchObject({
      data: { kind: 'tool_call', name: tool },
      toolUseId: 'toolu_01',
      detail: { input: { extra: { '[redacted]': '[redacted]' } } },
    });
    expect(unknown).toMatchObject({
      data: { kind: 'tool_call', name: 'mcp__fixture__[redacted]' },
      detail: { input: { '[redacted]': '[redacted]' } },
    });
    if (known?.data.kind !== 'tool_call') throw new Error('expected a tool call');
    const traces = fileTraces(known.data.name, known.detail?.input ?? {});
    expect(traces).toEqual(
      tool === 'Bash'
        ? { paths: [], commands: ['printf [redacted] > summary.md'], opened: [] }
        : { paths: ['/work/[redacted].md'], commands: [], opened: [] },
    );
  });

  it('v25 的认证覆盖透传到驱动（agent.inspect 和设备的启动），halt 时在驱动之前拦截', async () => {
    const guard = new ClaudeGuard(tmp);
    const { server, driver, dispatcher } = setup({ guard });
    await handshake(server);
    const auth = { mode: 'api_key', apiKey: 'synthetic-wire-key-for-testing' };
    const calls: unknown[] = [];
    const inspect = driver.inspect.bind(driver);
    driver.inspect = (signal, overrides) => {
      calls.push(overrides?.claudeAuth);
      return inspect(signal);
    };
    const create = driver.create.bind(driver);
    driver.create = (options, listener) => {
      calls.push(options.claudeAuth);
      return create(options, listener);
    };
    expectOk(
      await server.command('agent.inspect', (c) => {
        c.payload.agent = 'claude';
        c.payload.claudeAuth = auth;
      }),
    );
    const runner = deviceRunner(dispatcher);
    const start = (claudeAuth: unknown) =>
      runner.start(DEVICE, { ...fixture('command.session.start').payload, cwd: tmp, claudeAuth } as never);
    expect(await start(auth)).toEqual({ ok: true, value: undefined });
    expect(calls).toEqual([auth, auth]);
    writeFileSync(guard.path, 'synthetic pause');
    try {
      for (const claudeAuth of [undefined, { mode: 'subscription' }, auth]) {
        expectError(
          await server.command('agent.inspect', (c) => {
            c.payload.agent = 'claude';
            c.payload.claudeAuth = claudeAuth;
          }),
          'claude_halted',
        );
        expect(await start(claudeAuth)).toMatchObject({ ok: false, error: { code: 'claude_halted' } });
      }
      expect(calls).toHaveLength(2);
    } finally {
      rmSync(guard.path);
    }
  });

  it('v25 畸形帧、握手前帧和校验失败的日志与响应不携带 Key', async () => {
    const logs: string[] = [];
    const { server } = setup({ server: { silent: true }, log: createLogger('debug', (line) => logs.push(line)) });
    await server.waitFor(() => server.hellos.length === 1, 'hello');
    const apiKey = 'synthetic-malformed-key-for-testing';
    const command = fixture('command.session.start.api-key');
    command.payload.claudeAuth.apiKey = apiKey;
    server.send(command);
    server.send(fixture('welcome'));
    await handshake(server);
    server.send(`{"apiKey":"${apiKey}"`);
    command.payload.claudeAuth.mode = apiKey;
    server.send(command);
    const result = await server.waitFor(() => server.results.find((result) => result.id === command.id));
    expectError(result, 'invalid_command');
    expect(JSON.stringify({ result, logs })).not.toContain(apiKey);
  });

  it('每条命令对应一条 result，id 相同', async () => {
    const { server } = setup();
    await handshake(server);
    const result = await server.command('fs.read', (c) => (c.payload.path = fakeClaude));
    expect(expectOk(result)).toMatchObject({ name: 'fs.read', payload: { path: fakeClaude } });
  });

  it('不认识的命令返回 invalid_command，不断开连接', async () => {
    const { server } = setup();
    await handshake(server);
    server.send(fixture('command.unknown-name', 'invalid'));
    const result = await server.waitFor(() => server.results.find((r) => r.name === 'session.fork'));
    expectError(result, 'invalid_command');
    expect(server.connections).toBe(1);
    expectOk(await server.command('fs.read', (c) => (c.payload.path = fakeClaude)));
  });

  it('字段不符合协议的命令返回 invalid_command', async () => {
    const { server } = setup();
    await handshake(server);
    const command = fixture('command.fs.stat.relative-path', 'invalid');
    server.send(command);
    const result = await server.waitFor(() => server.results.find((r) => r.id === command.id));
    expectError(result, 'invalid_command');
    if (!result.ok) expect(result.error.message).toContain('path');
  });

  it('B10 起 session.* 不再是命令：按不认识的命令答 invalid_command，连接不断', async () => {
    const { server, driver } = setup();
    await handshake(server);
    const command = { ...fixture('command.session.start'), id: 'cmd_old_start' };
    command.payload.cwd = tmp;
    server.send(command);
    const result = await server.waitFor(() => server.results.find((r) => r.id === command.id));
    expectError(result, 'invalid_command');
    if (!result.ok) expect(result.error.message).toContain('unknown command: session.start');
    expect(driver.sessions).toHaveLength(0);
    expect(server.connections).toBe(1);
  });

  it('B10 起 ack 和 event 不再是消息：收到的 ack 记一行日志忽略，连接不断', async () => {
    const logs: string[] = [];
    const { server } = setup({ log: createLogger('warn', (line) => logs.push(line)) });
    await handshake(server);
    server.send({ kind: 'ack', sessionId: SESSION, seq: 1 });
    expectOk(await server.command('fs.read', (c) => (c.payload.path = fakeClaude)));
    expect(logs.some((line) => line.includes('ignored a frame that breaks the protocol'))).toBe(true);
    expect(server.connections).toBe(1);
  });

  it('无法答复的帧（没有 id、不是 JSON）被忽略，连接不断', async () => {
    const { server } = setup();
    await handshake(server);
    server.send(fixture('command.missing-id', 'invalid'));
    server.send('{not json');
    expectOk(await server.command('fs.read', (c) => (c.payload.path = fakeClaude)));
    expect(server.connections).toBe(1);
  });

  it('repo.validate 和三个 worktree 命令通过连接执行', async () => {
    const { server } = setup();
    await handshake(server);
    const repo = join(tmp, 'repo');
    Bun.spawnSync(['git', 'init', '-q', '-b', 'main', repo]);
    Bun.spawnSync([
      'git',
      '-C',
      repo,
      '-c',
      'user.email=t@e',
      '-c',
      'user.name=t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'init',
    ]);
    expect(expectOk(await server.command('repo.validate', (c) => (c.payload.path = repo)))).toMatchObject({
      payload: { dir: repo, gitRoot: repo, currentBranch: 'main' },
    });
    const branch = 'vibench/iss_01K8A1B2C3D4E5F6G7H8J9K0M1';
    const path = join(tmp, 'worktrees', 'repo', 'iss_01K8A1B2C3D4E5F6G7H8J9K0M1');
    const created = await server.command('worktree.create', (c) => (c.payload.repoPath = repo));
    expect(expectOk(created).payload).toEqual({
      path,
      branch,
      target: 'main',
      baseCommit: expect.stringMatching(/^[0-9a-f]{40}$/),
      createdBranch: true,
    });
    const status = await server.command('worktree.status', (c) => {
      c.payload.repoPath = repo;
      c.payload.path = path;
    });
    expect(expectOk(status).payload).toMatchObject({ exists: true, ahead: 0, dirty: 0, integrated: true });
    const removed = await server.command('worktree.remove', (c) => {
      c.payload.repoPath = repo;
      c.payload.path = path;
      c.payload.preserveTmpTo = join(repo, 'tmp', 'kept');
    });
    expect(expectOk(removed).payload).toEqual({ branchDeleted: true, preserved: null });
    const again = await server.command('worktree.create', (c) => (c.payload.repoPath = join(tmp, 'no-repo')));
    expect(again).toMatchObject({ ok: false, error: { code: 'path_not_found' } });
  });
});

describe('启动时 state_dir 里留下的东西', () => {
  /** A group leader whose parent is gone already (perl setpgrp + exec behind an exited shell), recorded for a session. */
  async function orphanedClaudeGroup(stateDir: string, script: string): Promise<number> {
    const shell = Bun.spawnSync(['sh', '-c', `perl -e 'setpgrp(0,0); exec @ARGV' sh -c "${script}" </dev/null >/dev/null 2>&1 & echo $!`]);
    const pid = Number(shell.stdout.toString().trim());
    cleanups.push(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // already gone
      }
    });
    // Its sleep is running: a trap in the script is set by now.
    const children = () => Bun.spawnSync(['pgrep', '-P', String(pid)]).stdout.toString().trim();
    const deadline = Date.now() + 5000;
    while (children() === '' && Date.now() < deadline) await Bun.sleep(5);
    recordAgentProcess(stateDir, { pid, agent: 'claude', sessionId: SESSION });
    return pid;
  }

  it('上一个进程留下的 claude 还在运行时（state_dir 里有它的登记）：先结束它，再连接', async () => {
    const stateDir = join(tmp, 'state-orphan');
    mkdirSync(stateDir, { recursive: true });
    const pid = await orphanedClaudeGroup(stateDir, 'sleep 300; :');
    const alive = () => Bun.spawnSync(['kill', '-0', String(pid)]).exitCode === 0;
    expect(alive()).toBe(true);
    const { server } = setup({ config: { stateDir } });
    // Every hello comes after the old process is gone: the server may resume the session at once.
    let aliveAtHello: boolean | undefined;
    await server.waitFor(() => {
      if (server.hellos.length === 0) return false;
      aliveAtHello ??= alive();
      return true;
    }, 'hello');
    expect(aliveAtHello).toBe(false);
  });

  it('还在清理上一个进程留下的 claude 时就要退出：run() 照样结束，不再去连接', async () => {
    const stateDir = join(tmp, 'state-orphan-exit');
    mkdirSync(stateDir, { recursive: true });
    // A claude that ignores SIGTERM: ending it takes the whole grace period.
    await orphanedClaudeGroup(stateDir, "trap '' TERM; sleep 300; :");
    let reaping!: () => void;
    const reapingStarted = new Promise<void>((resolve) => (reaping = resolve));
    const log = createLogger('info', (line) => line.includes('ending an agent process') && reaping());
    const { server, dispatcher, running } = setup({ config: { stateDir }, log, timing: { orphanGraceMs: 60 } });
    await reapingStarted;
    await dispatcher.shutdown();
    await running;
    await Bun.sleep(NO_RECONNECT_MS);
    expect(server.connections).toBe(0);
    expect(server.authHeaders).toEqual([]);
  });

  // B10: before it, the Issue sessions' events were written to <state_dir>/sessions/<id>.jsonl until the server
  // acknowledged them. Nothing reads, sends or deletes those files now (决定 32, review rl-p6-rev9 B4): a device that
  // was offline for long may hold the only copy of events never acknowledged, and no snapshot of an upgrade has them.
  // They are cleaned up by hand (kb/next-up.md). The note an earlier development build wrote (.legacy-since) changes
  // nothing.
  it('旧的事件日志（<state_dir>/sessions/*.jsonl）：不读、不发、不删，放多久、重启几次都留着', async () => {
    const stateDir = join(tmp, 'state-legacy-events');
    const dir = join(stateDir, 'sessions');
    mkdirSync(dir, { recursive: true });
    const longAgo = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    const content = '{"t":"begin","firstSeq":1}\nnot even json\n';
    const files = ['ses_stale.jsonl', `${SESSION}.jsonl`, 'ses_half.jsonl.tmp', '.legacy-since'];
    for (const name of files) {
      writeFileSync(join(dir, name), name === '.legacy-since' ? longAgo.toISOString() + '\n' : content);
      utimesSync(join(dir, name), longAgo, longAgo);
    }
    for (let start = 0; start < 2; start++) {
      const run = setup({ config: { stateDir } });
      await handshake(run.server);
      await run.dispatcher.shutdown();
      // Nothing of them reached the server: the hello has no sessions, no event was sent, no session was made.
      expect(run.server.hellos[0]).not.toHaveProperty('sessions');
      expect(run.server.messages.map((message) => message.kind)).not.toContain('event');
      expect(run.driver.sessions).toHaveLength(0);
      expect(run.server.violations).toEqual([]);
    }
    expect(readdirSync(dir).sort()).toEqual([...files].sort());
    for (const name of files.filter((name) => name !== '.legacy-since'))
      expect(readFileSync(join(dir, name), 'utf8')).toBe(content);
  });

  // 决定 31: as before B10 (the event store's load threw), a state_dir that cannot be used is a failed start, not a
  // dispatcher running without its device store.
  it('state_dir 用不了时启动就报错', () => {
    const blocked = join(tmp, 'state-is-a-file');
    writeFileSync(blocked, 'not a directory');
    const config: Config = {
      serverUrl: `ws://127.0.0.1:1${DISPATCHER_WS_PATH}`,
      token: 't',
      dispatcherId: 'dsp_test',
      dispatcherName: 'Test Mac',
      home: tmp,
      vibenchHome: join(tmp, 'vibench-home'),
      claudeProxy: 'none',
      worktreeRoot: join(tmp, 'worktrees'),
      attachmentRoot: join(tmp, 'attachments'),
      stateDir: blocked,
    };
    expect(
      () => new Dispatcher(config, { driver: new FakeDriver(), log: createLogger('error'), timing: FAST }),
    ).toThrow();
  });
});

it('shutdown cancels inspection and waits until its process cleanup finishes', async () => {
  const { server, driver, dispatcher } = setup();
  await handshake(server);
  const opened = Promise.withResolvers<void>();
  const cleanup = Promise.withResolvers<void>();
  let cleaned = false;
  driver.inspect = async (signal) => {
    opened.resolve();
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    await cleanup.promise;
    cleaned = true;
    return { agent: 'claude', installed: true, authenticated: false, models: [] };
  };
  server.send({ ...fixture('command.agent.inspect'), payload: { agent: 'claude' } });
  await opened.promise;
  let finished = false;
  const shutdown = dispatcher.shutdown().then(() => {
    finished = true;
  });
  await Bun.sleep(20);
  const returnedEarly = finished;
  cleanup.resolve();
  await shutdown;
  expect(returnedEarly).toBe(false);
  expect(cleaned).toBe(true);
});

it('shutdown lets the driver end what answered inspections left running, once the inspections are over', async () => {
  const { server, driver, dispatcher } = setup();
  await handshake(server);
  const [taken, closing, ended] = [1, 2, 3].map(() => Promise.withResolvers<void>()) as [
    PromiseWithResolvers<void>,
    PromiseWithResolvers<void>,
    PromiseWithResolvers<void>,
  ];
  const steps: string[] = [];
  driver.inspect = async (signal) => {
    taken.resolve();
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    steps.push('inspection');
    return { agent: 'claude', installed: true, authenticated: false, models: [] };
  };
  driver.close = async () => {
    steps.push('close');
    closing.resolve();
    await ended.promise;
    steps.push('closed');
  };
  server.send({ ...fixture('command.agent.inspect'), payload: { agent: 'claude' } });
  await taken.promise;
  const shutdown = dispatcher.shutdown().then(() => steps.push('shutdown'));
  await closing.promise;
  // Were it not waited for, the shutdown would be over by now.
  await Bun.sleep(20);
  expect(steps).toEqual(['inspection', 'close']);
  driver.close = undefined;
  ended.resolve();
  await shutdown;
  expect(steps).toEqual(['inspection', 'close', 'closed', 'shutdown']);
});

it('a driver that cannot end what it left running is logged and keeps nothing else from shutting down', async () => {
  const lines: string[] = [];
  const { server, driver, dispatcher } = setup({ log: createLogger('warn', (line) => lines.push(line)) });
  await handshake(server);
  driver.close = () => Promise.reject(new Error('Claude process group 4711 did not exit'));
  await dispatcher.shutdown();
  expect(lines.join('')).toContain('Claude process group 4711 did not exit');
});

describe('errors a user can act on (ri-tcc-back)', () => {
  // 2026-11-14: any error of no known kind went out as internal_error with error.stack in detail, which
  // the Web shows as the raw error text: users saw the compiled dispatcher's JS stack.
  it('a command that throws an error of no known kind answers internal_error without the stack; the log has it', async () => {
    const lines: string[] = [];
    const { server, driver } = setup({ log: createLogger('warn', (line) => lines.push(line)) });
    await handshake(server);
    driver.inspect = async () => {
      throw new Error('boom from nowhere');
    };
    const result = await server.command('agent.inspect', (c) => (c.payload.agent = 'claude'));
    expect(result).toMatchObject({ ok: false, error: { code: 'internal_error', message: 'boom from nowhere' } });
    expect(result.ok === false && result.error.detail).toBeUndefined();
    const logged = lines.join('');
    expect(logged).toContain('boom from nowhere');
    expect(logged).toContain('dispatcher.test.ts');
  });
});
