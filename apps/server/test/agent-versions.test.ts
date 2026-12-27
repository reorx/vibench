import type { AgentVersion } from '@vibench/http';
import type { AgentId, AgentVersionReport, MonitoredProcess } from '@vibench/protocol';
import { expect, it, vi } from '@vibench/test-kit';
import { claudeModels, coordinatorProject, deviceId, inspect } from './support/coordinator.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { loadFixture } from './support/fixtures.ts';
import { startTestServer, type TestServer } from './support/harness.ts';
import { waitFor } from './support/wait.ts';

// The versions of the Agents on a device and their updates (kb/plans/2026-12-22-model-refresh, phase 2). What the
// device runs for them is in apps/dispatcher/test/agent-update.test.ts.

const MINUTE = 60_000;
const INSTALLED: Record<AgentId, string> = { claude: '2.1.347', codex: '0.179.0', agy: '1.6.1', pi: '1.10.0' };
const LATEST: Record<AgentId, string> = { ...INSTALLED, claude: '2.1.354' };

/** Answers agent.version from now on; an Agent left out answers as INSTALLED and LATEST. */
function versions(dispatcher: FakeDispatcher, answers: Partial<Record<AgentId, Partial<AgentVersionReport>>> = {}) {
  dispatcher.on('agent.version', ({ name, payload: { agent } }) => ({
    kind: 'result',
    name,
    ok: true,
    payload: { agent, current: INSTALLED[agent], latest: LATEST[agent], ...answers[agent] },
  }));
}

async function setup() {
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher();
  versions(dispatcher);
  return { server, dispatcher };
}

async function read(server: TestServer, agent: AgentId = 'claude'): Promise<AgentVersion> {
  const { status, body } = await server.api.get(`/api/devices/${deviceId}/agents/versions`);
  expect(status).toBe(200);
  return body.versions.find((entry: AgentVersion) => entry.agent === agent);
}
const update = (server: TestServer, agent = 'claude') =>
  server.api.post(`/api/devices/${deviceId}/agents/${agent}/update`, {});
const ended = (server: TestServer, state: 'idle' | 'failed') =>
  waitFor(async () => {
    const entry = await read(server);
    return entry.update.state === state && entry;
  }, `the update to be ${state}`);
/** Time goes by on a connection that stays alive. */
async function pass(server: TestServer, dispatcher: FakeDispatcher, ms: number): Promise<void> {
  server.clock.advance(ms);
  await dispatcher.heartbeat();
}
const asked = (dispatcher: FakeDispatcher, agent: AgentId) =>
  dispatcher.commandsNamed('agent.version').filter(({ payload }) => payload.agent === agent).length;

it('asks the device once for each Agent and keeps the answer for ten minutes', async () => {
  const { server, dispatcher } = await setup();
  server.clock.freeze();
  const path = `/api/devices/${deviceId}/agents/versions`;
  const [first, beside] = await Promise.all([server.api.get(path), server.api.get(path)]);
  expect(first.body.versions).toEqual(
    (['claude', 'codex', 'agy', 'pi'] as const).map((agent) => ({
      agent,
      current: INSTALLED[agent],
      latest: LATEST[agent],
      checkedAt: server.clock.now().toISOString(),
      sessions: 0,
      update: { state: 'idle' },
    })),
  );
  expect(beside.body).toEqual(first.body);
  await pass(server, dispatcher, 10 * MINUTE);
  expect((await server.api.get(path)).body).toEqual(first.body);
  expect(dispatcher.commandsNamed('agent.version')).toHaveLength(4);
  await pass(server, dispatcher, 1);
  versions(dispatcher, { claude: { latest: '2.1.355' } });
  expect(await read(server)).toMatchObject({ latest: '2.1.355' });
  expect(dispatcher.commandsNamed('agent.version')).toHaveLength(8);
  expect((await server.anonymous().get(path)).status).toBe(401);
  expect((await server.api.get('/api/devices/missing/agents/versions')).status).toBe(404);
});

it('says why there is no latest version, or no answer, and asks again after a minute', async () => {
  const { server, dispatcher } = await setup();
  server.clock.freeze();
  const error = { code: 'agent_latest_unreachable', message: 'no answer', detail: 'curl: (28) timed out' };
  versions(dispatcher, { claude: { latest: null, error } });
  expect(await read(server)).toMatchObject({ current: '2.1.347', latest: null, error });
  await pass(server, dispatcher, MINUTE);
  await read(server);
  expect(asked(dispatcher, 'claude')).toBe(1);
  await pass(server, dispatcher, 1);
  versions(dispatcher);
  const known = await read(server);
  expect(known).toMatchObject({ latest: '2.1.354' });
  expect(known.error).toBeUndefined();
  // No answer at all: what was known stays, with its own time.
  await pass(server, dispatcher, 11 * MINUTE);
  dispatcher.timeOut('agent.version');
  expect(await read(server)).toEqual({ ...known, error: expect.objectContaining({ code: 'command_timeout' }) });
  await pass(server, dispatcher, MINUTE);
  await read(server);
  expect(asked(dispatcher, 'claude')).toBe(3);
});

it('asks at once when a check of the models saw another version since', async () => {
  const { server, dispatcher } = await setup();
  inspect(dispatcher, { version: '2.1.347' });
  await read(server);
  const refresh = () => server.api.get(`/api/devices/${deviceId}/agents?refresh=1&agent=claude`);
  server.clock.advance(1000);
  await refresh();
  await read(server);
  expect(asked(dispatcher, 'claude')).toBe(1);
  // Updated in a terminal.
  versions(dispatcher, { claude: { current: '2.1.354' } });
  inspect(dispatcher, { version: '2.1.354' });
  server.clock.advance(1000);
  await refresh();
  expect(await read(server)).toMatchObject({ current: '2.1.354' });
  await read(server);
  expect(asked(dispatcher, 'claude')).toBe(2);
});

it('neither asks nor updates while the device is offline; what was known stays', async () => {
  const { server, dispatcher } = await setup();
  await read(server);
  await dispatcher.close();
  server.clock.advance(11 * MINUTE);
  expect(await read(server)).toMatchObject({
    current: '2.1.347',
    latest: '2.1.354',
    error: { code: 'dispatcher_offline' },
    update: { state: 'idle' },
  });
  expect(await update(server)).toMatchObject({ status: 503, body: { error: { code: 'dispatcher_offline' } } });
  expect((await read(server)).update).toEqual({ state: 'idle' });
});

it('neither asks nor updates Claude while it is paused; the others go on', async () => {
  const { server, dispatcher } = await setup();
  dispatcher.send({
    kind: 'claude.guard',
    guard: { state: 'halted', reason: 'quota', changedAt: new Date().toISOString() },
  });
  const guard = async () => (await server.api.get('/api/devices')).body.devices[0].claudeGuard;
  await waitFor(async () => (await guard())?.state === 'halted', 'the pause');
  expect(await read(server)).toMatchObject({ current: null, error: { code: 'claude_halted', detail: 'quota' } });
  expect(await update(server)).toMatchObject({ status: 409, body: { error: { code: 'claude_halted' } } });
  expect(await read(server, 'codex')).toMatchObject({ current: '0.179.0' });
  expect(asked(dispatcher, 'claude')).toBe(0);
  expect(dispatcher.commandsNamed('agent.update')).toHaveLength(0);
  // The last gate before the wire, for a pause that comes between the check and the command.
  for (const name of ['agent.version', 'agent.update'] as const)
    expect(await server.runtime.gateway.sendCommand(deviceId, name, { agent: 'claude' })).toMatchObject({
      ok: false,
      error: { code: 'claude_halted' },
    });
  expect(dispatcher.commandsNamed('agent.update')).toHaveLength(0);
});

it('updates: running until the models were checked again, and the aliases follow by themselves', async () => {
  const { server, dispatcher, project } = await coordinatorProject();
  versions(dispatcher);
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    bytes: new TextEncoder().encode('router: {models: [sonnet]}\nworker: {models: [opus]}\nroles: []'),
    modifiedAt: new Date().toISOString(),
  });
  const id = (await server.api.post('/api/coordinators', { projectId: project.id })).body.summary.id;
  const worker = () => server.runtime.coordinator.coordinators.get(id)!.defaults.default.model;
  expect(worker()).toBe('claude-opus-5-5');
  await read(server);
  const checks = asked(dispatcher, 'claude');

  const release = dispatcher.hold('agent.update');
  const started = await update(server);
  expect(started).toMatchObject({ status: 202, body: { version: { agent: 'claude', update: { state: 'running' } } } });
  expect((await read(server)).update).toEqual(started.body.version.update);
  expect(await update(server)).toMatchObject({ status: 409, body: { error: { code: 'agent_update_running' } } });
  expect(await update(server, 'someone')).toMatchObject({ status: 400 });
  // Not asked about while it is replaced, however old the answer.
  await pass(server, dispatcher, 11 * MINUTE);
  await read(server);
  expect(asked(dispatcher, 'claude')).toBe(checks);

  const opus = { id: 'claude-opus-5-6', displayName: 'Opus 5.6', isDefault: false, efforts: ['low', 'high'] };
  inspect(dispatcher, { version: '2.1.354', models: [opus, ...claudeModels] });
  versions(dispatcher, { claude: { current: '2.1.354' } });
  const models = dispatcher.hold('agent.inspect');
  release(loadFixture('result.agent.update'));
  await waitFor(() => dispatcher.commandsNamed('agent.inspect').at(-1)?.payload.agent === 'claude', 'the check');
  expect((await read(server)).update.state).toBe('running');
  models();
  expect(await ended(server, 'idle')).toMatchObject({ current: '2.1.354', latest: '2.1.354' });
  expect(worker()).toBe('claude-opus-5-6');
  const thread = server.runtime.coordinator.coordinators.thread(id);
  expect(thread.filter((entry) => entry.content.event === 'models_changed')).toHaveLength(1);
});

it('a check of the models that began before the update ended is not taken for the one after it', async () => {
  const { server, dispatcher } = await setup();
  const inspections = () => dispatcher.commandsNamed('agent.inspect').filter(({ payload }) => payload.agent === 'claude');
  inspect(dispatcher, { version: '2.1.347' });
  dispatcher.replyWith('agent.update', 'result.agent.update');
  const release = dispatcher.hold('agent.inspect');
  const refresh = server.api.get(`/api/devices/${deviceId}/agents?refresh=1&agent=claude`);
  await waitFor(() => inspections().length === 1, 'the check before');
  await update(server);
  await waitFor(() => dispatcher.commandsNamed('agent.update').length === 1, 'the update');
  await dispatcher.heartbeat();
  expect(inspections()).toHaveLength(1);
  release();
  await refresh;
  await ended(server, 'idle');
  expect(inspections()).toHaveLength(2);
});

it('a failed update keeps the versions and what it printed, and can be tried again', async () => {
  const { server, dispatcher } = await setup();
  dispatcher.replyWith('agent.update', 'result.agent.update.failed');
  await read(server);
  await update(server);
  const failed = await ended(server, 'failed');
  // Asked again: it may have failed halfway.
  expect(asked(dispatcher, 'claude')).toBe(2);
  expect(failed).toMatchObject({
    current: '2.1.347',
    update: {
      output: expect.stringContaining('mktemp: mkdtemp failed'),
      error: { code: 'agent_update_failed', message: 'codex update failed (exit 1)' },
    },
  });
  expect(failed.update).not.toHaveProperty('error.detail');
  expect((await read(server)).update).toEqual(failed.update);
  dispatcher.hold('agent.update');
  expect(await update(server)).toMatchObject({ status: 202, body: { version: { update: { state: 'running' } } } });
});

it('a detail that is not output is not shown as output', async () => {
  const { server, dispatcher } = await setup();
  const error = { code: 'privacy_pending', message: 'macOS is waiting', detail: 'iCloud Drive, waiting' };
  dispatcher.on('agent.update', ({ name }) => ({ kind: 'result', name, ok: false, error }));
  await update(server);
  expect((await ended(server, 'failed')).update).toMatchObject({ output: '', error });
});

it('waits ten minutes for an update, then says that it does not know', async () => {
  const { server } = await setup();
  const send = vi.spyOn(server.runtime.gateway, 'sendCommand');
  await read(server);
  send.mockImplementationOnce(async (_device, name, _payload, timeoutMs) => {
    expect([name, timeoutMs]).toEqual(['agent.update', 10 * MINUTE]);
    return { ok: false, error: { code: 'command_timeout', message: 'no answer' } };
  });
  await update(server);
  expect((await ended(server, 'failed')).update).toMatchObject({ output: '', error: { code: 'command_timeout' } });
  send.mockRestore();
});

it.each([
  ['the same version stays a failure', '2.1.347', 'failed'],
  ['another version means that it went through', '2.1.354', 'idle'],
] as const)('a connection lost during an update fails it; after it, %s', async (_name, current, state) => {
  const { server, dispatcher } = await setup();
  await read(server);
  dispatcher.hold('agent.update');
  await update(server);
  await dispatcher.close();
  expect((await ended(server, 'failed')).update).toMatchObject({ error: { code: 'dispatcher_disconnected' } });
  await server.connectDispatcher({ prepare: (next) => versions(next, { claude: { current } }) });
  const after = await read(server);
  expect(after).toMatchObject({ current, update: { state } });
  expect(after.error).toBeUndefined();
});

it('an answer from before a reconnect is not taken for the device as it is now', async () => {
  const { server, dispatcher } = await setup();
  dispatcher.hold('agent.version');
  const reading = read(server);
  await waitFor(() => asked(dispatcher, 'claude') === 1, 'the question');
  const next = await server.connectDispatcher({
    prepare: (connected) => versions(connected, { claude: { current: '2.1.354' } }),
  });
  const entry = await reading;
  expect(entry).toMatchObject({ current: '2.1.354' });
  expect(entry.error).toBeUndefined();
  expect(asked(next, 'claude')).toBe(1);
});

it('counts the sessions of each Agent that have a process on the device', async () => {
  const { server, dispatcher } = await setup();
  const {
    processes: [example],
    ...state
  } = loadFixture<{ processes: MonitoredProcess[] }>('monitor.state');
  const { sessionId: _, ...group } = example!;
  const processes = [
    { ...group, pid: 1, agent: 'claude', sessionId: 'as_1' },
    { ...group, pid: 2, agent: 'claude', sessionId: 'as_2' },
    // Two groups of one session: one that is ending and the one that took over.
    { ...group, pid: 3, agent: 'claude', sessionId: 'as_2' },
    { ...group, pid: 4, agent: 'codex', sessionId: 'as_3' },
    // A leftover of no session.
    { ...group, pid: 5, agent: 'claude' },
  ];
  dispatcher.send({ ...state, processes });
  await waitFor(() => server.runtime.monitor.received(deviceId) > 0, 'the sample');
  expect((await read(server)).sessions).toBe(2);
  expect((await read(server, 'codex')).sessions).toBe(1);
  expect((await read(server, 'agy')).sessions).toBe(0);
});
