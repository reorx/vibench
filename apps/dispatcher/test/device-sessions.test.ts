// The sessions this dispatcher runs itself (sessions-on-device.md「逻辑变动」apps/dispatcher, question 5, D22, step 7):
// the order at start (the session.ended a crash left unsaid is written before the package tidies up after the
// restart), as_runs, and a store that fails while running.
import { afterAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandPayload, SessionsUpMessage, Welcome } from '@vibench/protocol';
import { ClaudeGuard } from '../src/agents/claude/guard.ts';
import { DriverRegistry } from '../src/agents/registry.ts';
import { DeviceSessions } from '../src/device-sessions.ts';
import type { LocalRunner } from '../src/local-runner.ts';
import { CommandError } from '../src/errors.ts';
import { createLogger } from '../src/log.ts';
import { DEFAULT_DEADLINES, defaultPrivacy } from '../src/privacy.ts';
import { openDeviceStore } from '../src/session-store.ts';
import { ReplayDriver } from './support/replay-driver.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-device-sessions-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const FIXTURES = join(import.meta.dirname, '..', '..', '..', 'packages', 'protocol', 'fixtures', 'valid');
const welcome = JSON.parse(readFileSync(join(FIXTURES, 'welcome.json'), 'utf8')) as Welcome;

let dirs = 0;
function place(): string {
  const dir = join(root, String(++dirs));
  mkdirSync(join(dir, 'work'), { recursive: true });
  return dir;
}

const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

interface Device {
  ds: DeviceSessions;
  driver: ReplayDriver;
  client: Database;
  frames: SessionsUpMessage[];
  unavailable: number;
  logs: string[];
}

function device(dir: string, options: { agent?: 'claude' | 'codex' } = {}): Device {
  const logs: string[] = [];
  const log = createLogger('debug', (line) => void logs.push(line));
  const store = openDeviceStore(join(dir, 'sessions.sqlite'), { log });
  if (store.state !== 'ready') throw new Error(store.reason);
  const driver = new ReplayDriver(options.agent ?? 'claude');
  const frames: SessionsUpMessage[] = [];
  const out: Device = {
    driver,
    client: store.client,
    frames,
    unavailable: 0,
    logs,
    ds: undefined as never,
  };
  out.ds = new DeviceSessions({
    store,
    deviceId: 'mac',
    send: (frame) => (frames.push(frame), true),
    runner: {
      drivers: new DriverRegistry([driver]),
      guard: new ClaudeGuard(join(dir, 'home')),
      log,
      privacy: defaultPrivacy(join(dir, 'home'), {}),
      deadlines: DEFAULT_DEADLINES,
      place: { vibenchHome: join(dir, 'vibench'), serverHost: '127.0.0.1' },
      attachmentRoot: join(dir, 'attachments'),
      claim: () => {},
      stopping: () => false,
      claudeAuthReapFailed: () => false,
    },
    log,
    onUnavailable: () => void (out.unavailable += 1),
    tickMs: null,
  });
  out.ds.welcome({ sync: [], sessionsConfig: welcome.sessionsConfig });
  return out;
}

const SESSION = 'as_01K9C0N2P3Q4R5S6T7V8W9X0Y1';

/** sessions.open of a claude session in dir/work, its process spawned (pid) and started. */
async function openSession(d: Device, dir: string, pid = 4_000_001): Promise<void> {
  const payload: CommandPayload<'sessions.open'> = {
    sessionId: SESSION,
    options: { owner: 'coordinator', deviceId: 'mac', cwd: join(dir, 'work'), agent: d.driver.agent },
    credential: `${SESSION}.secret`,
  };
  d.ds.execute('sessions.open', payload);
  await settle();
  const agent = d.driver.sessions.at(-1)!;
  agent.emit({ type: 'spawned', pid });
  agent.emit({ type: 'started', agentSessionId: agent.agentSessionId, cwd: join(dir, 'work') });
  await settle();
}

function send(d: Device, text: string): string {
  const inputId = randomUUID();
  d.ds.execute('sessions.send', { sessionId: SESSION, inputId, text });
  return inputId;
}

const rows = <T>(client: Database, sql: string, ...params: string[]) => client.query(sql).all(...params) as T[];
const outbox = (client: Database) =>
  rows<{ kind: string; payload: string }>(
    client,
    'SELECT kind, payload FROM as_outbox WHERE session_id = ? ORDER BY id',
    SESSION,
  ).map((row) => ({ kind: row.kind, payload: JSON.parse(row.payload) as Record<string, unknown> }));
const events = (client: Database) =>
  rows<{ seq: number; name: string }>(
    client,
    'SELECT seq, name FROM as_events WHERE session_id = ? ORDER BY seq',
    SESSION,
  );
const runs = (client: Database) =>
  rows<{ session_id: string; pid: number; halted: number }>(client, 'SELECT * FROM as_runs');

describe('the order at start', () => {
  it('a crash with an input at work: the next start ends the run as lost with the input handed, before the tidy-up (no input_unknown)', async () => {
    const dir = place();
    const first = device(dir);
    await openSession(first, dir);
    expect(runs(first.client)).toEqual([{ session_id: SESSION, pid: 4_000_001, halted: 0 }]);
    const inputId = send(first, 'still at work');
    await settle();
    expect(first.driver.order).toEqual(['start', 'send:still at work']);
    const before = events(first.client);
    // The dispatcher dies: nothing more is written.
    first.ds.close();

    const second = device(dir);
    await settle();
    const ended = outbox(second.client).filter((entry) => entry.kind === 'ended');
    expect(ended).toHaveLength(1);
    expect(ended[0]!.payload).toMatchObject({ reason: 'lost', lastEnd: { handed: [inputId] } });
    expect(outbox(second.client).map((entry) => entry.kind)).not.toContain('input_unknown');
    // The made-up session.ended goes on from the last seq; as_runs is empty again.
    const after = events(second.client);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[before.length]).toEqual({ seq: before.at(-1)!.seq + 1, name: 'session.ended' });
    expect(runs(second.client)).toEqual([]);
    second.ds.close();
  });

  it('a crash in the middle of Claude’s pause: the run ends as halted', async () => {
    const dir = place();
    const first = device(dir);
    await openSession(first, dir);
    // as_runs is marked before the processes are told to stop; the dispatcher dies right after.
    void first.ds.haltClaude();
    expect(runs(first.client)).toEqual([{ session_id: SESSION, pid: 4_000_001, halted: 1 }]);
    first.ds.close();

    const second = device(dir);
    await settle();
    expect(
      outbox(second.client)
        .filter((entry) => entry.kind === 'ended')
        .map((entry) => entry.payload.reason),
    ).toEqual(['halted']);
    expect(runs(second.client)).toEqual([]);
    second.ds.close();
  });

  it('a run that ended before the crash is not ended again', async () => {
    const dir = place();
    const first = device(dir);
    await openSession(first, dir);
    first.ds.execute('sessions.stop', { sessionId: SESSION, commandId: randomUUID() });
    await settle();
    // The same stop() the package called: resolves once the process has exited.
    expect(first.driver.sessions[0]!.stopped).toBe(true);
    await first.driver.sessions[0]!.stop();
    await settle();
    expect(runs(first.client)).toEqual([]);
    const before = events(first.client);
    expect(before.at(-1)!.name).toBe('session.ended');
    first.ds.close();

    const second = device(dir);
    await settle();
    expect(events(second.client)).toEqual(before);
    second.ds.close();
  });

  it('a process that comes back after recovery numbers its events after the made-up end', async () => {
    const dir = place();
    const first = device(dir);
    await openSession(first, dir);
    const lastSeq = events(first.client).at(-1)!.seq;
    first.ds.close();

    const second = device(dir);
    await settle();
    // The user writes again: the session is started anew, its events after the made-up session.ended.
    send(second, 'again');
    await settle();
    const agent = second.driver.sessions.at(-1)!;
    agent.emit({ type: 'started', agentSessionId: agent.agentSessionId, cwd: join(dir, 'work') });
    await settle();
    const seqs = events(second.client).map((event) => event.seq);
    expect(seqs).toEqual([...new Set(seqs)]);
    expect(
      events(second.client)
        .filter((event) => event.seq > lastSeq)
        .map((event) => event.name),
    ).toEqual(['session.ended', 'session.started']);
    second.ds.close();
  });
});

it('reads the current window off the device without a command or a new process', async () => {
  const dir = place();
  const d = device(dir);
  expect((await d.ds.context({ sessionId: SESSION })).state).toBe('missing');
  await openSession(d, dir);
  const agent = d.driver.sessions[0]!;
  agent.emit({
    type: 'message',
    message: { type: 'assistant', message: { model: 'sonnet', usage: { input_tokens: 2300 }, content: [] } },
  });
  agent.emit({ type: 'context_start', parts: [{ name: 'system_prompt', kind: 'system', tokens: 2300, loaded: true }] });
  const n = events(d.client).length;
  expect(await d.ds.context({ sessionId: SESSION })).toMatchObject({
    usedTokens: 2300,
    start: { parts: [{ tokens: 2300 }] },
  });
  expect(events(d.client)).toHaveLength(n);
  expect(d.driver.sessions).toHaveLength(1);
  expect(JSON.stringify(d.frames)).not.toContain('system_prompt');
  d.ds.close();
});

describe('the welcome', () => {
  it('keeps the words to decline a request with in as_meta: a restart has them before its first welcome', () => {
    const dir = place();
    const first = device(dir);
    const kept = () =>
      rows<{ value: string }>(first.client, "SELECT value FROM as_meta WHERE key = 'decline_words'").map((row) => JSON.parse(row.value));
    expect(kept()).toEqual([welcome.sessionsConfig.declineWords]);
    first.ds.close();
    const client = new Database(join(dir, 'sessions.sqlite'), { readonly: true });
    expect(rows<{ value: string }>(client, "SELECT value FROM as_meta WHERE key = 'decline_words'")).toHaveLength(1);
    client.close();
  });
});

describe('the store failing while running (D22)', () => {
  // The next start has to look for the damage: a clean close leaves the mark that has it skip the check.
  it('closed after a failure, the store has no clean mark; closed as usual, it has', async () => {
    const dir = place();
    const mark = join(dir, 'sessions.sqlite.clean');
    device(dir).ds.close();
    expect(existsSync(mark)).toBe(true);

    const failed = device(dir);
    await openSession(failed, dir);
    failed.client.exec('PRAGMA query_only = 1');
    failed.driver.sessions[0]!.emit({ type: 'message', message: { type: 'assistant', message: { content: [] } } });
    await settle();
    expect(failed.unavailable).toBe(1);
    failed.client.exec('PRAGMA query_only = 0');
    failed.ds.close();
    expect(existsSync(mark)).toBe(false);

    // An inspect that cannot read the events answers with an error and takes nothing down; the store is checked all the same.
    const unread = device(dir);
    unread.client.exec('ALTER TABLE as_events RENAME TO as_events_gone');
    expect(() => unread.ds.inspect({ sessionId: SESSION } as CommandPayload<'sessions.inspect'>)).toThrow(CommandError);
    unread.client.exec('ALTER TABLE as_events_gone RENAME TO as_events');
    unread.ds.close();
    expect(existsSync(mark)).toBe(false);

    // A half that could not start leaves none either.
    const dirs = place();
    const store = openDeviceStore(join(dirs, 'sessions.sqlite'), { log: createLogger('error', () => {}) });
    if (store.state !== 'ready') throw new Error(store.reason);
    store.client.exec('ALTER TABLE as_sessions RENAME TO as_sessions_gone');
    const ds = new DeviceSessions({
      store,
      deviceId: 'mac',
      send: () => true,
      runner: undefined as never,
      log: createLogger('error', () => {}),
      onUnavailable: () => {},
      tickMs: null,
    });
    expect(ds.hello().sessionsStore.state).toBe('unavailable');
    expect(existsSync(join(dirs, 'sessions.sqlite.clean'))).toBe(false);
  });

  it('only this half goes down: its processes end, commands answer store_unavailable, the hello says why', async () => {
    const dir = place();
    const d = device(dir);
    await openSession(d, dir);
    expect(d.ds.hello().sessionsStore).toMatchObject({ state: 'ready' });
    d.client.exec('PRAGMA query_only = 1');
    // The next thing the process reports cannot be written.
    d.driver.sessions[0]!.emit({ type: 'message', message: { type: 'assistant', message: { content: [] } } });
    await settle();
    // The processes are ended a microtask later: the same stop() resolves once each has exited.
    expect(d.driver.sessions[0]!.stopped).toBe(true);
    await d.driver.sessions[0]!.stop();
    await settle();
    expect(d.unavailable).toBe(1);
    expect(d.driver.sessions[0]!.stopped).toBe(true);
    const hello = d.ds.hello();
    expect(hello).toMatchObject({ sessionsStore: { state: 'unavailable' }, sync: [] });
    expect(hello.sessionsStore.state === 'unavailable' && hello.sessionsStore.reason).toStartWith('write_failed:');
    expect(() => send(d, 'more')).toThrow(CommandError);
    try {
      send(d, 'more');
    } catch (error) {
      expect((error as CommandError).code).toBe('store_unavailable');
    }
    // The query and its parameters (a session's MCP credential among them) stay out of the log and the hello.
    expect(d.logs.join('\n')).not.toContain('.secret');
    expect(hello.sessionsStore.state === 'unavailable' && hello.sessionsStore.reason).not.toContain('Failed query');
    d.ds.close();
  });

  it('a write that fails when a runner’s answer comes (after the call): the same, the dispatcher does not crash', async () => {
    const dir = place();
    const d = device(dir);
    await openSession(d, dir);
    send(d, 'a secret-ish input text');
    await settle();
    d.client.exec('PRAGMA query_only = 1');
    // The receipt comes: the package writes the input's delivery when it does.
    d.driver.gate.release('send:a secret-ish input text');
    await settle();
    expect(d.unavailable).toBe(1);
    expect(d.driver.sessions[0]!.stopped).toBe(true);
    await d.driver.sessions[0]!.stop();
    const hello = d.ds.hello();
    expect(hello.sessionsStore.state === 'unavailable' && hello.sessionsStore.reason).toBe(
      'write_failed: attempt to write a readonly database',
    );
    // The query's parameters (the input's text here, a credential elsewhere) are in no log line.
    expect(d.logs.join('\n')).not.toContain('secret-ish');
    // The store stayed open after the failure; the dispatcher's close closes it.
    d.ds.close();
    expect(() => d.client.query('SELECT 1').get()).toThrow();
  });

  it('a store read that fails when a start goes: the same, the start answers store_unavailable', async () => {
    const dir = place();
    const d = device(dir);
    const runner = (d.ds as unknown as { runner: { start: LocalRunner['start'] } }).runner;
    d.client.exec("ALTER TABLE as_sessions RENAME TO as_sessions_gone");
    const result = await runner.start('mac', {
      sessionId: SESSION,
      permissions: 'full',
      cwd: join(dir, 'work'),
      prompt: 'hi',
      planMode: false,
      agent: 'claude',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'store_unavailable' } });
    expect(d.unavailable).toBe(1);
    expect(d.driver.sessions).toHaveLength(0);
    d.ds.close();
  });

  it('a store that cannot be used from the start: the hello says why and nothing runs', () => {
    const logs: string[] = [];
    const ds = new DeviceSessions({
      store: { state: 'unavailable', reason: 'store_ahead: 20270101000000_later' },
      deviceId: 'mac',
      send: () => true,
      runner: undefined as never,
      log: createLogger('debug', (line) => void logs.push(line)),
      onUnavailable: () => {},
      tickMs: null,
    });
    expect(ds.hello()).toEqual({
      sessionsStore: { state: 'unavailable', reason: 'store_ahead: 20270101000000_later' },
      sync: [],
    });
    expect(() => ds.execute('sessions.stop', { sessionId: SESSION, commandId: randomUUID() })).toThrow(
      'the sessions of this device cannot run: store_ahead: 20270101000000_later',
    );
    ds.close();
  });
});
