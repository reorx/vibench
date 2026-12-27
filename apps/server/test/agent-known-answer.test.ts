import type { AgentEntry } from '@vibench/http';
import type { AgentInspection } from '@vibench/protocol';
import { expect, it } from '@vibench/test-kit';
import {
  claudeModels,
  codexModels,
  coordinatorProject,
  deviceId,
  hello,
  inspect,
  pi,
  reportedHome,
  started,
} from './support/coordinator.ts';
import { startedBy } from './support/engine.ts';
import type { FakeDispatcher, Reply } from './support/fake-dispatcher.ts';
import { createIssue, createProject, startTestServer, type TestServer } from './support/harness.ts';
import { waitFor } from './support/wait.ts';

// An Agent the device has said can be used is started on that answer, while the device is asked again behind it
// (kb/plans/2026-12-22-agent-speed.md「丁」). Only a "no", no answer at all, and a refresh wait for the device.

const EXPIRED = 61_000;
const newer: AgentInspection['models'] = [
  { id: 'claude-opus-5-6', displayName: 'Opus', isDefault: false, efforts: ['low', 'xhigh', 'max'] },
  { id: 'claude-sonnet-5-6', displayName: 'Sonnet', isDefault: false, efforts: ['high'] },
  ...claudeModels,
];
const opus = { agent: 'claude', model: 'claude-opus-5-5', effort: 'max' } as const;
const OLD = ['claude-sonnet-5-5', 'claude-opus-5-5'];
const NEW = ['claude-sonnet-5-6', 'claude-opus-5-6'];

type World = Awaited<ReturnType<typeof coordinatorProject>>;

async function pass(server: TestServer, dispatcher: FakeDispatcher, ms = EXPIRED) {
  server.clock.advance(ms);
  await dispatcher.heartbeat();
}
const agentsOf = async (server: TestServer, query = '') =>
  (await server.api.get(`/api/devices/${deviceId}/agents${query}`)).body.agents as AgentEntry[];
const withoutKey = (entries: AgentEntry[]) => entries.filter(({ provider }) => provider !== 'api');
const asked = (dispatcher: FakeDispatcher, from = 0) =>
  dispatcher
    .commandsNamed('agent.inspect')
    .slice(from)
    .map(({ payload }) => payload.agent)
    .sort();
const create = ({ server, project }: World, input = {}) =>
  server.api.post('/api/coordinators', { projectId: project.id, ...input });

function aliases({ dispatcher, project }: World) {
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    bytes: new TextEncoder().encode('router: {models: [sonnet]}\nworker: {models: [opus]}\nroles: []'),
    modifiedAt: new Date().toISOString(),
  });
}
function modelsOf({ coordinators }: World, id: string) {
  const { router, default: worker } = coordinators.get(id)!.defaults;
  return [router.model, worker.model];
}

/** Whether it has its answer, looked at after the server has answered another request meanwhile. */
async function isWaiting(server: TestServer, request: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void request.then(
    () => (settled = true),
    () => (settled = true),
  );
  await server.api.get('/api/devices');
  return !settled;
}

/** A device that has answered twice: the first list of a claude login may be short (AgentDirectory.isWhole). */
async function answered(server?: TestServer) {
  const w = await coordinatorProject(server);
  inspect(w.dispatcher, {}, {}, pi);
  for (let i = 0; i < 2; i++) await agentsOf(w.server, '?refresh=1');
  return w;
}

/** An open Coordinator with a Router session that can call tools, and an Issue that was never started. */
async function world() {
  const w = await answered();
  aliases(w);
  const id = (await create(w)).body.summary.id as string;
  await w.server.api.post(`/api/coordinators/${id}/messages`, { text: 'go' });
  const { sessionId } = (await w.dispatcher.waitForCommand('session.start')).payload;
  await started(w.dispatcher, sessionId);
  const other = await createProject(w.server, '/Users/me/Code/other');
  const issue = await createIssue(w.server, other.id, opus);
  const tool = (name: string, args: unknown = {}) =>
    w.coordinators.callToolAsync({ coordinatorId: id, sessionId }, name, args);
  return { ...w, id, tool, start: () => w.server.api.post(`/api/issues/${issue.id}/start`) };
}

it('the check hangs on a device that has answered: a new Coordinator, initial_instructions and an Issue start go on', async () => {
  const w = await world();
  const { server, dispatcher } = w;
  await pass(server, dispatcher);
  const before = dispatcher.commandsNamed('agent.inspect').length;
  dispatcher.hold('agent.inspect');
  expect((await create(w)).status).toBe(201);
  expect(await w.tool('initial_instructions')).toMatchObject({
    ok: true,
    text: expect.stringContaining('claude-opus-5-5'),
  });
  const { body } = await startedBy(server, w.start());
  expect(body).toMatchObject({ startError: null, issue: { run: { session: opus } } });
  for (const path of [`devices/${deviceId}/coordinator-preference`, `deck/preference?projectId=${w.project.id}`])
    expect((await server.api.get(`/api/${path}`)).body.preference.router.models[0]).toMatchObject({ problem: null });
  // One check of each agent, however many asked.
  await waitFor(() => asked(dispatcher, before).length >= 4, 'the checks behind them');
  expect(asked(dispatcher, before)).toEqual(['agy', 'claude', 'codex', 'pi']);
});

it('the directory answers with what it knows, says how old that is, and has the new answer after the check', async () => {
  const { server, dispatcher } = await answered();
  const first = withoutKey(await agentsOf(server));
  await pass(server, dispatcher);
  const before = dispatcher.commandsNamed('agent.inspect').length;
  const release = dispatcher.hold('agent.inspect');
  const known = withoutKey(await agentsOf(server));
  expect(known.map(({ stale, error }) => [stale, error])).toEqual([
    [true, undefined],
    [true, undefined],
    [true, undefined],
    [true, undefined],
  ]);
  expect(known.map(({ checkedAt }) => checkedAt)).toEqual(first.map(({ checkedAt }) => checkedAt));
  await waitFor(() => asked(dispatcher, before).length === 4, 'the checks');
  release();
  await waitFor(async () => withoutKey(await agentsOf(server)).every(({ stale }) => !stale), 'the new answers');
  expect(asked(dispatcher, before)).toHaveLength(4);
});

it('many ask at the same moment: one check for each agent', async () => {
  const w = await world();
  await pass(w.server, w.dispatcher);
  const before = w.dispatcher.commandsNamed('agent.inspect').length;
  const release = w.dispatcher.hold('agent.inspect');
  await Promise.all([
    ...Array.from({ length: 5 }, () => agentsOf(w.server)),
    ...Array.from({ length: 5 }, () => create(w)),
    ...Array.from({ length: 5 }, () => w.tool('initial_instructions')),
  ]);
  const refreshed = agentsOf(w.server, '?refresh=1');
  expect(await isWaiting(w.server, refreshed)).toBe(true);
  release();
  await refreshed;
  expect(asked(w.dispatcher, before)).toEqual(['agy', 'claude', 'codex', 'pi']);
});

const no = (error: Partial<AgentInspection>) => (dispatcher: FakeDispatcher) =>
  inspect(dispatcher, { ...error, models: [] }, { ...error, models: [] });
it.each([
  ['never answered', undefined],
  ['not logged in', no({ authenticated: false })],
  ['an error of its own', no({ error: { code: 'unsupported_agent_version', message: 'Unsupported CLI' } })],
] as const)('%s: a new Coordinator, initial_instructions and an Issue start wait for the check', async (_, answer) => {
  const w = await world();
  const { server, dispatcher } = w;
  if (answer) {
    answer(dispatcher);
    await agentsOf(server, '?refresh=1');
  } else {
    const directory = server.runtime.issueSessions['options'].directory;
    for (const kept of ['cache', 'answers', 'good'] as const) directory[kept].clear();
  }
  await pass(server, dispatcher);
  inspect(dispatcher);
  const release = dispatcher.hold('agent.inspect');
  const creating = create(w);
  const reading = w.tool('initial_instructions');
  const starting = startedBy(server, w.start());
  await waitFor(() => asked(dispatcher).length > 0, 'the check');
  for (const request of [creating, reading, starting]) expect(await isWaiting(server, request)).toBe(true);
  release();
  expect((await creating).status).toBe(201);
  expect(await reading).toMatchObject({ ok: true });
  expect((await starting).body.startError).toBeNull();
});

it.each([
  ['a refresh', (w) => agentsOf(w.server, '?refresh=1')],
  ['preference/reload', (w) => w.server.api.post(`/api/coordinators/${w.id}/preference/reload`)],
  ['set_preference reload', (w) => w.tool('set_preference', { reload: true })],
] as [string, (w: Awaited<ReturnType<typeof world>>) => Promise<unknown>][])(
  '%s waits for the device although it has answered',
  async (_, ask) => {
    const w = await world();
    const before = w.dispatcher.commandsNamed('agent.inspect').length;
    const release = w.dispatcher.hold('agent.inspect');
    const request = ask(w);
    await waitFor(() => asked(w.dispatcher, before).length === 4, 'the checks');
    expect(await isWaiting(w.server, request)).toBe(true);
    inspect(w.dispatcher, { models: newer });
    release();
    await request;
    expect(modelsOf(w, w.id)).toEqual(NEW);
  },
);

// The models would not be announced again, so a Coordinator made from the older ones would keep them.
it('other models arrive while a new Coordinator still waits for another agent: it is made with them', async () => {
  const w = await answered();
  aliases(w);
  inspect(w.dispatcher, {}, { authenticated: false });
  await agentsOf(w.server, '?refresh=1');
  await pass(w.server, w.dispatcher);
  const held = new Map<string, () => void>();
  w.dispatcher.on('agent.inspect', ({ id, name, payload: { agent } }) => {
    const models = agent === 'claude' ? newer : codexModels;
    held.set(agent, () =>
      w.dispatcher.send({
        kind: 'result',
        id,
        name,
        ok: true,
        payload: { agent, installed: true, authenticated: true, models },
      }),
    );
    return undefined;
  });
  const creating = create(w);
  await waitFor(() => held.size === 4, 'the checks');
  held.get('claude')!();
  await waitFor(async () => (await agentsOf(w.server, '?agent=claude'))[0]!.stale === false, "claude's answer");
  expect(await isWaiting(w.server, creating)).toBe(true);
  held.get('codex')!();
  expect(modelsOf(w, (await creating).body.summary.id)).toEqual(NEW);
});

const failure = (code: string): Reply => ({
  kind: 'result',
  name: 'agent.inspect',
  ok: false,
  error: { code, message: 'no answer' },
});

it('the check behind a start fails: what was started stays, and the device is not asked again within a minute', async () => {
  const w = await world();
  await pass(w.server, w.dispatcher);
  const before = w.dispatcher.commandsNamed('agent.inspect').length;
  w.dispatcher.on('agent.inspect', () => failure('agent_timeout'));
  const { body } = await startedBy(w.server, w.start());
  expect(body.startError).toBeNull();
  await waitFor(() => asked(w.dispatcher, before).length === 1, 'the check');
  for (let i = 0; i < 3; i++) expect((await agentsOf(w.server, '?agent=claude'))[0]).toMatchObject({ stale: true });
  expect(asked(w.dispatcher, before)).toEqual(['claude']);
  expect((await w.server.api.get(`/api/sessions/${body.issue.run.session.id}`)).body.session.status).not.toBe('ended');
  await pass(w.server, w.dispatcher);
  await agentsOf(w.server, '?agent=claude');
  await waitFor(() => asked(w.dispatcher, before).length === 2, 'the check a minute later');
});

it('a "no" of the device ends the older "yes": the next start waits and is refused', async () => {
  const w = await world();
  await pass(w.server, w.dispatcher);
  w.dispatcher.on('agent.inspect', () => failure('privacy_pending'));
  expect((await create(w)).status).toBe(201);
  const claude = async () => (await agentsOf(w.server, '?agent=claude'))[0]!;
  await waitFor(async () => (await claude()).error?.code === 'privacy_pending', 'the answer');
  expect((await w.start()).body.startError).toMatchObject({ code: 'privacy_pending' });
});

it('an answer that is late, after the Claude directory was voided, changes nothing', async () => {
  const w = await world();
  await pass(w.server, w.dispatcher);
  const before = w.dispatcher.commandsNamed('agent.inspect').length;
  const release = w.dispatcher.hold('agent.inspect');
  expect((await create(w)).status).toBe(201);
  await waitFor(() => asked(w.dispatcher, before).includes('claude'), 'the check');
  const guard = { ...hello.claudeGuard, changedAt: w.server.clock.now().toISOString() };
  w.dispatcher.send({ kind: 'claude.guard', guard });
  await w.dispatcher.heartbeat();
  inspect(w.dispatcher, { models: newer });
  release();
  inspect(w.dispatcher);
  await w.dispatcher.heartbeat();
  expect(modelsOf(w, w.id)).toEqual(OLD);
  // Known all the same, and asked again: the check that was voided does not count.
  expect((await agentsOf(w.server, '?agent=claude'))[0]).toMatchObject({ inspection: { models: claudeModels } });
  await waitFor(async () => !(await agentsOf(w.server, '?agent=claude'))[0]!.stale, 'the next check');
  expect(modelsOf(w, w.id)).toEqual(OLD);
});

it('the device connects again: known at once, asked again', async () => {
  const w = await world();
  await w.dispatcher.close();
  const next = await w.server.connectDispatcher({
    hello: { dispatcher: { ...hello.dispatcher, vibenchHome: reportedHome } },
    prepare: (connected) => {
      connected.ignore('device.check');
      connected.replyWith('repo.status', 'result.repo.status');
      connected.hold('agent.inspect');
    },
  });
  expect((await create(w)).status).toBe(201);
  await waitFor(() => asked(next).length === 4, 'the checks');
});

it('a halted Claude is not started on what was known', async () => {
  const w = await world();
  const guard = { state: 'halted', reason: 'test', changedAt: w.server.clock.now().toISOString() };
  w.dispatcher.send({ kind: 'claude.guard', guard });
  await w.dispatcher.heartbeat();
  expect((await agentsOf(w.server, '?agent=claude'))[0]).toMatchObject({
    stale: true,
    error: { code: 'claude_halted' },
  });
  expect((await create(w)).status).toBe(409);
  expect(await w.start()).toMatchObject({ status: 409, body: { error: { code: 'claude_halted' } } });
});

it('a model the device has only now: nothing is refused on an older answer', async () => {
  const w = await world();
  const issue = await createIssue(w.server, (await createProject(w.server, '/Users/me/Code/third')).id, {
    ...opus,
    model: 'claude-opus-5-6',
  });
  inspect(w.dispatcher, { models: newer });
  // Asked less than a minute ago: a new Coordinator is checked again all the same, as it always was.
  const routerModel = { agent: 'claude', model: 'claude-opus-5-6', effort: 'max' };
  expect(await create(w, { routerModel })).toMatchObject({
    status: 201,
    body: { meta: { defaults: { router: routerModel } } },
  });
  inspect(w.dispatcher);
  await agentsOf(w.server, '?refresh=1');
  await pass(w.server, w.dispatcher);
  inspect(w.dispatcher, { models: newer });
  const { body } = await startedBy(w.server, w.server.api.post(`/api/issues/${issue.id}/start`));
  expect(body).toMatchObject({ startError: null, issue: { run: { session: { model: 'claude-opus-5-6' } } } });
});

// claude that has not fetched its model catalog yet offers only the few built into it, and all of them the next time
// (kb/docs/claude-code-behavior.md A19). The device can tell only from the checks since it started.
const short = claudeModels.filter(({ id }) => id === 'claude-sonnet-5-5');
const SHORT = ['claude-sonnet-5-5', 'claude-sonnet-5-5'];

/** What claude's next checks offer, one after the other; the last one stays. */
function offers(dispatcher: FakeDispatcher, lists: AgentInspection['models'][], login: Partial<AgentInspection> = {}) {
  const left = [...lists];
  inspect(dispatcher, {
    ...login,
    get models() {
      return left.length > 1 ? left.shift()! : left[0]!;
    },
  });
}
const claudes = (dispatcher: FakeDispatcher, from = 0) =>
  asked(dispatcher, from).filter((agent) => agent === 'claude').length;
const otherLogin = { account: { label: 'other@example.com' } };

it('a short list after the device restarted is asked again: open Coordinators keep their models', async () => {
  const w = await world();
  await w.dispatcher.close();
  const next = await w.server.connectDispatcher({
    hello: { dispatcher: { ...hello.dispatcher, vibenchHome: reportedHome } },
    prepare: (connected) => {
      connected.ignore('device.check');
      connected.replyWith('repo.status', 'result.repo.status');
      offers(connected, [short, claudeModels]);
    },
  });
  const [claude] = await agentsOf(w.server, '?refresh=1&agent=claude');
  expect(claude).toMatchObject({ stale: false, inspection: { models: claudeModels } });
  expect(claudes(next)).toBe(2);
  expect(modelsOf(w, w.id)).toEqual(OLD);
});

it('models that are gone for good: asked twice, then believed', async () => {
  const w = await world();
  const before = w.dispatcher.commandsNamed('agent.inspect').length;
  offers(w.dispatcher, [short]);
  await agentsOf(w.server, '?refresh=1');
  expect(claudes(w.dispatcher, before)).toBe(2);
  expect(modelsOf(w, w.id)).toEqual(SHORT);
});

it('the first list of another login is short: a new Coordinator gets the other models from the check behind it', async () => {
  const w = await world();
  offers(w.dispatcher, [short, claudeModels], otherLogin);
  await agentsOf(w.server, '?refresh=1');
  await pass(w.server, w.dispatcher, 6_000);
  const release = w.dispatcher.hold('agent.inspect');
  const { id } = (await create(w)).body.summary;
  expect(modelsOf(w, id)).toEqual(SHORT);
  release();
  await waitFor(() => modelsOf(w, id)[1] === OLD[1], 'the models of the second check');
  expect(modelsOf(w, id)).toEqual(OLD);
});

it('the first list of another login is short: an Issue starts on a model it does not have', async () => {
  const w = await world();
  offers(w.dispatcher, [short, claudeModels], otherLogin);
  await agentsOf(w.server, '?refresh=1');
  const { body } = await startedBy(w.server, w.start());
  expect(body).toMatchObject({ startError: null, issue: { run: { session: opus } } });
});

it('the first list of another login is not what a new Coordinator goes by a minute later', async () => {
  const w = await world();
  offers(w.dispatcher, [short, claudeModels], otherLogin);
  await agentsOf(w.server, '?refresh=1');
  await pass(w.server, w.dispatcher);
  const release = w.dispatcher.hold('agent.inspect');
  const creating = create(w);
  expect(await isWaiting(w.server, creating)).toBe(true);
  release();
  expect(modelsOf(w, (await creating).body.summary.id)).toEqual(OLD);
});

it('the Server restarted: the first list of a login the device had before is taken at that', async () => {
  const w = await world();
  const directory = w.server.runtime.issueSessions['options'].directory;
  for (const kept of ['cache', 'answers', 'good', 'askedAt'] as const) directory[kept].clear();
  await agentsOf(w.server, '?refresh=1');
  await pass(w.server, w.dispatcher);
  w.dispatcher.hold('agent.inspect');
  expect((await create(w)).status).toBe(201);
});

it('a new Coordinator that no model can run: whoever was waited for is not asked again before it is refused', async () => {
  const w = await coordinatorProject();
  aliases(w);
  await agentsOf(w.server);
  inspect(w.dispatcher, { authenticated: false });
  await agentsOf(w.server, '?refresh=1');
  await pass(w.server, w.dispatcher);
  const before = w.dispatcher.commandsNamed('agent.inspect').length;
  w.dispatcher.on('agent.inspect', () => failure('agent_timeout'));
  expect((await create(w)).status).toBe(422);
  await w.dispatcher.heartbeat();
  expect(asked(w.dispatcher, before).filter((agent) => agent === 'claude')).toHaveLength(1);
});

it('an API key has answers of its own, and another key none', async () => {
  const w = await coordinatorProject(await startTestServer({ claudeApiLoopback: true }));
  const { server, dispatcher } = w;
  await server.api.put('/api/claude-api-credentials', { apiKey: 'synthetic-known-answer-key' });
  for (let i = 0; i < 2; i++) await agentsOf(server, '?refresh=1');
  await pass(server, dispatcher);
  const release = dispatcher.hold('agent.inspect');
  expect((await create(w, { provider: 'api' })).status).toBe(201);
  await server.api.put('/api/claude-api-credentials', { apiKey: 'synthetic-known-answer-key-2' });
  const before = dispatcher.commandsNamed('agent.inspect').length;
  const creating = create(w, { provider: 'api' });
  await waitFor(() => asked(dispatcher, before).includes('claude'), 'the check of the new key');
  expect(await isWaiting(server, creating)).toBe(true);
  release();
  expect((await creating).status).toBe(201);
});
