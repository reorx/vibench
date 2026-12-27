import { afterEach, expect, it, vi } from '@vibench/test-kit';
import { ROUTER_AGENTS } from '@vibench/coordinator';
import type { AgentInspection } from '@vibench/protocol';
import * as schemas from '../src/http/schemas.ts';
import { coordinatorProject, deviceId, hello, inspect, pi, piModels, started } from './support/coordinator.ts';
import { noPi } from './support/fake-dispatcher.ts';
import { startTestServer } from './support/harness.ts';

// Pi on the Server: which requests take it, and that it holds up nobody who has not written pi/… (what a name means
// and what the Coordinator is told is in packages/coordinator).

const agents = ROUTER_AGENTS as (typeof ROUTER_AGENTS)[number][];
const shipped = [...agents];
/** The right answers do not depend on whether a Coordinator itself may run on Pi yet. */
const canCoordinate = (can: boolean) =>
  void agents.splice(0, Infinity, ...shipped.filter((agent) => agent !== 'pi'), ...(can ? (['pi'] as const) : []));
afterEach(() => void agents.splice(0, Infinity, ...shipped));

const device = `/api/devices/${deviceId}`;
const onPi = { agent: 'pi', model: 'anthropic/claude-opus-5-6', effort: 'high' };
const refused = { status: 400, body: { error: { code: 'invalid_request' } } };

async function world(answer: Partial<AgentInspection> | 'silent' = pi, options: Parameters<typeof startTestServer>[0] = {}) {
  const held = await coordinatorProject(await startTestServer(options));
  const { dispatcher, project, server } = held;
  inspect(dispatcher, {}, {}, answer);
  const write = (text: string) =>
    dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
      bytes: new TextEncoder().encode(text),
      modifiedAt: new Date().toISOString(),
    });
  const create = (input: object = {}) => server.api.post('/api/coordinators', { projectId: project.id, ...input });
  const preview = async () => (await server.api.get('/api/deck/preference?projectId=' + project.id)).body.preference;
  const askedOfPi = () => dispatcher.commandsNamed('agent.inspect').filter(({ payload }) => payload.agent === 'pi').length;
  return { ...held, write, create, preview, askedOfPi };
}

const roleOf = ({ roles }: { roles: { name: string; models: object[] }[] }) =>
  roles.find(({ name }) => name === 'scout')!.models;

it('a device has Pi in its lists, alone and among the others; one without Pi says so', async () => {
  const { server, dispatcher } = await world();
  const { agents } = (await server.api.get(`${device}/agents?agent=pi`)).body;
  expect(agents).toMatchObject([
    {
      agent: 'pi',
      provider: null,
      capabilities: { planMode: false, questions: false, side: false },
      inspection: { installed: true, authenticated: true, models: piModels.map(({ id }) => ({ id })) },
    },
  ]);
  const listed = async () => (await server.api.get(`${device}/agents`)).body.agents.map(({ agent }: { agent: string }) => agent);
  expect(await listed()).toEqual(['claude', 'claude', 'codex', 'agy', 'pi']);
  inspect(dispatcher);
  await server.api.get(`${device}/agents?refresh=1`);
  expect(await listed()).toEqual(['claude', 'claude', 'codex', 'agy', 'pi']);
  const [none] = (await server.api.get(`${device}/agents?agent=pi`)).body.agents;
  expect(none).toMatchObject({ inspection: { installed: false, models: [] }, stale: false });
  expect((await server.api.get(device)).body.device.agents.at(-1)).toMatchObject({ agent: 'pi', installed: false });
});

it('Pi can be updated from the model page and kept among the presets', async () => {
  const { server, dispatcher } = await world();
  expect(await server.api.post(`${device}/agents/pi/update`)).toMatchObject({
    status: 202,
    body: { version: { agent: 'pi', update: { state: 'running' } } },
  });
  expect((await dispatcher.waitForCommand('agent.update')).payload).toEqual({ agent: 'pi' });
  const preset = { ...onPi, modelName: 'Claude Opus 5.6' };
  expect(await server.api.post('/api/agent-presets', preset)).toMatchObject({ status: 200, body: { presets: [preset] } });
});

it('no request of an Issue takes Pi', async () => {
  const model = { model: 'gpt-6.1-sol' };
  const draft = { title: 'T', description: 'D', workspace: 'main' };
  const bodies: [string, { safeParse(value: unknown): { success: boolean } }, (agent: string) => object][] = [
    ['draft', schemas.createIssueBody, (agent) => ({ ...draft, agent, ...model })],
    ...(['executeAgent', 'reviewAgent', 'verificationAgent', 'mergeAgent'] as const).flatMap((field) => [
      ['draft', schemas.createIssueBody, (agent: string) => ({ ...draft, [field]: agent })] as never,
      ['edit', schemas.updateIssueBody, (agent: string) => ({ expectedRevision: '1', [field]: agent })] as never,
    ]),
    ['edit', schemas.updateIssueBody, (agent) => ({ expectedRevision: '1', agent })],
    ['execute', schemas.executeBody, (agent) => ({ agent, ...model })],
    ['merge', schemas.mergeBody, (agent) => ({ agent, ...model })],
    ['rebase', schemas.rebaseBody, (agent) => ({ agent, ...model })],
    [
      'session',
      schemas.createSessionBody,
      (agent) => ({ goal: 'G', templateId: 'blank', prompt: 'P', agent, ...model }),
    ],
    ['prompts', schemas.previewBody, (agent) => ({ description: 'D', agent })],
    [
      'follow-up',
      schemas.saveFollowUpAgentSettingsBody,
      (agent) => ({ kind: 'review', selection: { agent, ...model } }),
    ],
  ];
  for (const [name, schema, body] of bodies) {
    const what = `${name} ${Object.keys(body('codex'))}`;
    expect(schema.safeParse(body('codex')).success, what).toBe(true);
    expect(schema.safeParse(body('pi')).success, what).toBe(false);
  }
  const { server, project } = await world();
  expect(await server.api.post(`/api/projects/${project.id}/issues`, { ...draft, ...onPi })).toMatchObject(refused);
  expect(await server.api.put('/api/follow-up-agent-settings', { kind: 'review', selection: onPi })).toMatchObject(refused);
});

it('a Coordinator opens on Pi, or changes to it, once Pi may run one; until then the request says so', async () => {
  const { server, create, coordinators } = await world();
  canCoordinate(false);
  expect(await create({ routerModel: onPi })).toMatchObject({
    ...refused,
    body: { error: { message: '该 Agent 还不能运行 Coordinator' } },
  });
  const id = (await create()).body.summary.id;
  const change = () => server.api.post(`/api/coordinators/${id}/router/switch-model`, { model: onPi });
  expect(await change()).toMatchObject(refused);
  canCoordinate(true);
  expect(await create({ routerModel: onPi })).toMatchObject({
    status: 201,
    body: { meta: { defaults: { router: onPi } } },
  });
  expect((await change()).status).toBe(200);
  expect(coordinators.get(id)!.defaults.router).toMatchObject(onPi);
});

it('the preview has the choice of each pi/… or why it is passed over, and the start uses the same', async () => {
  const { server, write, preview, create, dispatcher } = await world();
  const names = ['pi/opus:high', 'pi/sol', 'pi/flash', 'pi/opsu', 'pi/deepseek/opus', 'pi/opus:hgih', 'pi/opus/high', 'opus'];
  write(`router: {models: [sonnet]}\nroles: [{name: scout, description: 看, models: [${names.join(', ')}]}]`);
  const expected = [
    { text: 'pi/opus:high', choice: onPi, problem: null },
    { text: 'pi/sol', choice: { agent: 'pi', model: 'openai/gpt-6.2-sol', effort: null }, problem: null },
    { text: 'pi/flash', choice: null, problem: 'ambiguous_provider' },
    { text: 'pi/opsu', choice: null, problem: 'unknown_model' },
    { text: 'pi/deepseek/opus', choice: null, problem: 'unknown_model' },
    { text: 'pi/opus:hgih', choice: null, problem: 'unsupported_effort' },
    { text: 'pi/opus/high', choice: null, problem: 'slash_effort' },
    { text: 'opus', choice: { agent: 'claude', model: 'claude-opus-5-5', effort: null }, problem: null },
  ];
  expect(roleOf(await preview())).toEqual(expected);
  expect(roleOf((await create()).body.meta.preference)).toEqual(expected);
  // Not installed, and not logged in: the same to the one who wrote it.
  for (const answer of [noPi, { ...noPi, installed: true, error: { code: 'agent_not_authenticated', message: 'none' } }]) {
    inspect(dispatcher, {}, {}, answer);
    await server.api.get(`${device}/agents?refresh=1&agent=pi`);
    expect(roleOf((await create()).body.meta.preference)).toEqual([
      ...expected.slice(0, 7).map(({ text }) => ({
        text,
        choice: null,
        problem: text === 'pi/opus/high' ? 'slash_effort' : 'agent_unavailable',
      })),
      expected[7],
    ]);
  }
});

it('a Pi that does not answer holds up only who has written pi/…', async () => {
  // Whoever waited for it would wait longer than a test may run.
  const { server, dispatcher, write, preview, create, askedOfPi } = await world('silent', { commandTimeoutMs: 60_000 });
  write('router: {models: [sonnet]}\nroles: [{name: scout, description: 看, models: [opus]}]');
  expect((await preview()).router.models).toMatchObject([{ problem: null }]);
  const shown = (await server.api.get(`${device}/coordinator-preference`)).body;
  expect(shown.agents.map(({ agent, login }: { agent: string; login: string }) => [agent, login])).toEqual([
    ['claude', 'ready'],
    ['codex', 'ready'],
    ['agy', 'ready'],
  ]);
  expect((await create()).status).toBe(201);
  expect(askedOfPi()).toBe(1);

  write('router: {models: [sonnet]}\nroles: [{name: scout, description: 看, models: [pi/opus, opus]}]');
  const settled = vi.fn();
  const waiting = [preview(), create()];
  for (const each of waiting) void each.then(settled);
  await dispatcher.heartbeat();
  await dispatcher.heartbeat();
  expect(settled).not.toHaveBeenCalled();
  const { id, name } = dispatcher.commandsNamed('agent.inspect').findLast(({ payload }) => payload.agent === 'pi')!;
  dispatcher.send({ kind: 'result', id, name, ok: true, payload: { agent: 'pi', ...pi } });
  const [seen, created] = await Promise.all(waiting);
  const choice = { choice: { ...onPi, effort: null }, problem: null };
  expect(roleOf(seen)).toMatchObject([choice, { problem: null }]);
  expect(roleOf(created.body.meta.preference)).toMatchObject([choice, { problem: null }]);
  // It has answered: not asked again within the minute.
  await preview();
  expect(askedOfPi()).toBe(1);
});

it('the page of a device has the pi/… of the global file, and the logins of the three as ever', async () => {
  const { server, dispatcher, askedOfPi } = await world();
  dispatcher.files.set(`${hello.dispatcher.home}/.agents/coordinator.yaml`, {
    bytes: new TextEncoder().encode('worker: {models: [pi/opus:high]}'),
    modifiedAt: new Date().toISOString(),
  });
  const { body } = await server.api.get(`${device}/coordinator-preference`);
  expect(body.preference.worker.models).toEqual([{ text: 'pi/opus:high', choice: onPi, problem: null }]);
  expect(body.models.worker).toMatchObject(onPi);
  expect(body.agents.map(({ agent }: { agent: string }) => agent)).toEqual(['claude', 'codex', 'agy']);
  expect(askedOfPi()).toBe(1);
});

it('the Coordinator opens a Worker on Pi, by a short name', async () => {
  const { dispatcher, coordinators, create } = await world();
  const id = (await create()).body.summary.id;
  coordinators.say(id, '用 pi 的 opus 看一下');
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  // Its models are in the list although no configuration names it: the user may.
  expect(await coordinators.callToolAsync({ coordinatorId: id, sessionId: router }, 'initial_instructions', {})).toMatchObject({
    text: expect.stringMatching(/- pi \(only when .*anthropic\/claude-opus-5-6/),
  });
  const open = (input: object) => coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', { message: 'Begin', ...input });
  expect(open({ name: 'looker', agent: 'pi', model: 'opus', effort: 'high' })).toMatchObject({ ok: true });
  expect((await dispatcher.waitForCommand('session.start', 1)).payload).toMatchObject(onPi);
  // Pi has it too, under another name: without a word of Pi it is Claude Code's.
  expect(open({ name: 'other', model: 'claude-opus-5-5' })).toMatchObject({ ok: true });
  expect((await dispatcher.waitForCommand('session.start', 2)).payload).toMatchObject({
    agent: 'claude',
    model: 'claude-opus-5-5',
  });
});
