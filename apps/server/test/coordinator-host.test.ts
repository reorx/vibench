import { eq } from 'drizzle-orm';
import { expect, it } from '@vibench/test-kit';
import { devices } from '../src/db/schema.ts';
import { BUILT_IN_CLAUDE_RUNTIME, ClaudeRuntimeSettingsService } from '../src/domain/claude-runtime.ts';
import {
  claudeModels,
  codexModels,
  coordinatorProject,
  deviceId,
  hello,
  inspect,
  reportedHome,
  started,
} from './support/coordinator.ts';
import { timedOut } from './support/fake-dispatcher.ts';
import { startTestServer, waitFor } from './support/harness.ts';

it('checks the project before the device and rejects an offline Dispatcher without writing a Coordinator', async () => {
  const { server, dispatcher, host, coordinators, project, user } = await coordinatorProject();
  await dispatcher.close();
  await waitFor(() => !server.runtime.gateway.isOnline(deviceId), 'Dispatcher offline');
  await expect(host.create('missing', user)).rejects.toMatchObject({ status: 404, code: 'not_found' });
  await expect(host.create(project.id, user)).rejects.toMatchObject({ status: 503, code: 'dispatcher_offline' });
  expect(coordinators.list()).toEqual([]);
});

it('checks loopback before the device home and does not inspect an ineligible device', async () => {
  const { server, dispatcher, host, coordinators, project, user } = await coordinatorProject();
  await dispatcher.close();
  const { home: _home, ...noHome } = hello.dispatcher;
  const remote = await server.connectDispatcher({
    headers: { host: 'forwarded.example' },
    hello: { dispatcher: noHome },
    prepare: (d) => d.ignore('device.check'),
  });
  await expect(host.create(project.id, user)).rejects.toMatchObject({
    status: 422,
    code: 'coordinator_device_not_local',
  });
  expect(remote.commandsNamed('agent.inspect')).toEqual([]);
  await remote.close();
  const local = await server.connectDispatcher({
    hello: { dispatcher: noHome },
    prepare: (d) => d.ignore('device.check'),
  });
  await expect(host.create(project.id, user)).rejects.toMatchObject({
    status: 422,
    code: 'coordinator_device_home_unknown',
  });
  expect(local.commandsNamed('agent.inspect')).toEqual([]);
  expect(coordinators.list()).toEqual([]);
});

it.each([
  [{ installed: false, authenticated: false, models: [] }, 'coordinator_model_unavailable'],
  [{ authenticated: false, models: [] }, 'coordinator_model_unavailable'],
  [{ models: [] }, 'coordinator_model_unavailable'],
  [{ models: claudeModels.slice(1) }, 'coordinator_model_unavailable'],
] as const)('rejects an inadequate Claude answer %j without writing a Coordinator', async (answer, code) => {
  const { dispatcher, host, coordinators, project, user } = await coordinatorProject();
  inspect(dispatcher, { ...answer, models: [...answer.models] });
  await expect(host.create(project.id, user)).rejects.toMatchObject({
    status: 422,
    code,
    ...(code === 'coordinator_model_unavailable' ? { message: expect.stringContaining('sonnet') } : {}),
  });
  expect(coordinators.list()).toEqual([]);
});

it('reports missing candidates when the directory is unknown and preserves the Claude guard', async () => {
  const { server, dispatcher, host, coordinators, project, user } = await coordinatorProject();
  dispatcher.timeOut('agent.inspect');
  await expect(host.create(project.id, user)).rejects.toMatchObject({
    status: 422,
    code: 'coordinator_model_unavailable',
  });
  const guard = { state: 'halted' as const, reason: 'test guard', changedAt: new Date().toISOString() };
  dispatcher.send({ kind: 'claude.guard', guard });
  await waitFor(
    () => server.runtime.db.select().from(devices).get()?.claudeGuard?.state === guard.state,
    'device guard',
  );
  await expect(host.create(project.id, user)).rejects.toMatchObject({ status: 409, code: 'claude_halted' });
  expect(dispatcher.commandsNamed('agent.inspect').filter((c) => c.payload.agent === 'claude')).toHaveLength(1);
  expect(coordinators.list()).toEqual([]);
});

it('refuses creation when the Claude guard halts during the inspection', async () => {
  const { server, dispatcher, coordinators, project } = await coordinatorProject();
  const release = dispatcher.hold('agent.inspect');
  const creation = server.api.post('/api/coordinators', { projectId: project.id });
  expect((await dispatcher.waitForCommand('agent.inspect')).payload.agent).toBe('claude');
  dispatcher.send({
    kind: 'claude.guard',
    guard: { state: 'halted', reason: 'test guard', changedAt: server.clock.now().toISOString() },
  });
  await dispatcher.heartbeat();
  release();
  const result = await creation;
  expect(coordinators.list()).toEqual([]);
  expect(result).toMatchObject({ status: 409, body: { error: { code: 'claude_halted' } } });
});

it('rechecks device prerequisites after the inspection and leaves no row if they changed', async () => {
  const { server, dispatcher, host, coordinators, project, user } = await coordinatorProject();
  const release = dispatcher.hold('agent.inspect');
  const creation = host.create(project.id, user);
  await dispatcher.waitForCommand('agent.inspect');
  server.runtime.db.update(devices).set({ vibenchHome: null, home: null }).where(eq(devices.id, deviceId)).run();
  release();
  await expect(creation).rejects.toMatchObject({ status: 422, code: 'coordinator_device_home_unknown' });
  expect(coordinators.list()).toEqual([]);
});

it('creates with the expected defaults, picks the reported home, and keeps Codex unknown until its own answer', async () => {
  const { dispatcher, host, coordinators, project, user } = await coordinatorProject();
  expect(host.agentCatalog(deviceId)).toEqual({});
  let replyToCodex = () => {};
  dispatcher.on('agent.inspect', (command) => {
    const {
      id,
      name,
      payload: { agent },
    } = command;
    if (agent === 'claude')
      return {
        kind: 'result',
        name,
        ok: true,
        payload: { agent, installed: true, authenticated: true, models: claudeModels },
      };
    if (agent === 'agy')
      return { kind: 'result', name, ok: false, error: { code: 'agent_protocol_error', message: 'No Gemini models' } };
    if (agent === 'pi') return undefined;
    replyToCodex = () =>
      dispatcher.send({
        kind: 'result',
        id,
        name,
        ok: true,
        payload: { agent, installed: false, authenticated: false, models: [] },
      });
    return undefined;
  });
  const creation = host.create(project.id, user);
  await dispatcher.waitForCommand('agent.inspect', 1);
  await waitFor(() => !!host.agentCatalog(deviceId).claude, 'Claude catalog');
  expect(host.agentCatalog(deviceId)).toEqual({
    claude: { 'claude-sonnet-5-5': ['high'], 'claude-opus-5-5': ['low', 'high', 'xhigh', 'max'] },
  });
  replyToCodex();
  const id = await creation;
  await waitFor(() => host.agentCatalog(deviceId).codex === false, 'known absent Codex');
  expect(id).toMatch(/^crd_/);
  const worker = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null };
  expect(coordinators.get(id)?.defaults).toMatchObject({ router: worker, default: worker });
  expect(coordinators.get(id)).toMatchObject({
    hostTag: project.id,
    createdBy: user,
    deviceId,
    cwd: project.path,
    routerMode: 'isolated',
  });
  expect(dispatcher.commandsNamed('session.start')).toEqual([]);
  coordinators.say(id, 'start the Router');
  expect((await dispatcher.waitForCommand('session.start')).payload).toMatchObject({
    cwd: `${reportedHome}/coordinators/${id}/router`,
    ensureCwd: true,
  });
});

const settingsPath = '/api/follow-up-agent-settings';
const coordinatorPath = '/api/coordinators';
const sonnet = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' } as const;
const codex = { agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' } as const;
const opus = { agent: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' } as const;

it('starts the Router and the Worker on Sonnet whatever the account defaults for Issues say (D299)', async () => {
  const { server, dispatcher, coordinators, project } = await coordinatorProject();
  inspect(dispatcher, { models: claudeModels.filter(({ id }) => id === sonnet.model) });
  expect((await server.api.put(settingsPath, { kind: 'execute', selection: opus })).status).toBe(200);
  expect((await server.api.put(settingsPath, { kind: 'verification', selection: codex })).status).toBe(200);
  const created = await server.api.post(coordinatorPath, { projectId: project.id });
  expect(created.status).toBe(201);
  const id = created.body.summary.id;
  const all = { ...sonnet, effort: null };
  expect(coordinators.get(id)?.defaults).toMatchObject({ router: all, default: all });

  coordinators.say(id, 'start');
  const router = await dispatcher.waitForCommand('session.start');
  expect(router.payload).toMatchObject({ agent: sonnet.agent, model: sonnet.model });
  await started(dispatcher, router.payload.sessionId);
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router.payload.sessionId }, 'open_worker', {
      name: 'checker',
      role: 'verify',
      message: 'Begin',
    }),
  ).toMatchObject({ ok: true });
  expect((await dispatcher.waitForCommand('session.start', 1)).payload).toMatchObject({
    agent: 'claude',
    model: sonnet.model,
  });
});

it("gives an advisor the plans directory next to the Router's and Write", async () => {
  const { server, dispatcher, coordinators, project } = await coordinatorProject();
  inspect(dispatcher);
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    modifiedAt: new Date().toISOString(),
    bytes: new TextEncoder().encode(
      'roles: [{name: advisor, description: Advice, read_only: true, full_context: true}]',
    ),
  });
  const id = (await server.api.post(coordinatorPath, { projectId: project.id })).body.summary.id;
  coordinators.say(id, 'start');
  const router = await dispatcher.waitForCommand('session.start');
  await started(dispatcher, router.payload.sessionId);
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router.payload.sessionId }, 'open_worker', {
      name: 'download-planning',
      role: 'advisor',
      message: 'Plan it',
    }),
  ).toMatchObject({ ok: true });
  const advisor = (await dispatcher.waitForCommand('session.start', 1)).payload;
  expect(advisor.builtinTools).toBe('read_bash_write');
  expect(JSON.stringify(advisor)).toContain(`${reportedHome}/coordinators/${id}/plans`);
});

it('keeps Claude available when Codex cannot answer', async () => {
  const { dispatcher, project, host, user, coordinators } = await coordinatorProject();
  inspect(dispatcher, {}, { installed: false, authenticated: false, models: [] });
  const id = await host.create(project.id, user);
  expect(coordinators.get(id)?.preference?.roles.find((r) => r.name === 'core-develop')?.models[0]?.choice).toBeNull();
});

it('rechecks the Claude guard after waiting for the required Codex answer', async () => {
  const { server, dispatcher, coordinators, project, host, user } = await coordinatorProject();
  let replyToCodex: (() => void) | undefined;
  dispatcher.on('agent.inspect', ({ id, name, payload: { agent } }) => {
    if (agent === 'claude')
      return {
        kind: 'result',
        name,
        ok: true,
        payload: { agent, installed: true, authenticated: true, models: claudeModels },
      };
    if (agent === 'agy')
      return { kind: 'result', name, ok: false, error: { code: 'agent_protocol_error', message: 'No Gemini models' } };
    if (agent === 'pi') return undefined;
    replyToCodex = () =>
      dispatcher.send({
        kind: 'result',
        id,
        name,
        ok: true,
        payload: { agent, installed: true, authenticated: true, models: codexModels },
      });
    return undefined;
  });
  const creation = host.create(project.id, user);
  await dispatcher.waitForCommand('agent.inspect', 1);
  await dispatcher.heartbeat();
  expect(host.agentCatalog(deviceId).claude).toBeDefined();
  dispatcher.send({
    kind: 'claude.guard',
    guard: { state: 'halted', reason: 'test guard', changedAt: server.clock.now().toISOString() },
  });
  await dispatcher.heartbeat();
  replyToCodex!();
  await expect(creation).rejects.toMatchObject({ status: 409, code: 'claude_halted' });
  expect(coordinators.list()).toEqual([]);
});

it('restores an existing Claude session with its saved settings and opens a Worker with the current settings', async () => {
  const server = await startTestServer({ autoResume: true });
  const { dispatcher, host, coordinators, project, user } = await coordinatorProject(server);
  const settings = new ClaudeRuntimeSettingsService(server.runtime.db, server.clock.now);
  const newer = { ...BUILT_IN_CLAUDE_RUNTIME, gitInstructions: true };
  const id = await host.create(project.id, user);
  coordinators.say(id, 'start');
  const first = await dispatcher.waitForCommand('session.start');
  await started(dispatcher, first.payload.sessionId);
  await dispatcher.waitForCommand('session.send');
  expect(first.payload.claudeRuntime).toEqual(BUILT_IN_CLAUDE_RUNTIME);
  const openWorker = (name: string) =>
    coordinators.callTool(
      {
        coordinatorId: id,
        sessionId: first.payload.sessionId,
      },
      'open_worker',
      { name, message: 'Begin' },
    );
  expect(openWorker('builder')).toMatchObject({ ok: true });
  const worker = await dispatcher.waitForCommand('session.start', 1);
  const workerId = worker.payload.sessionId;
  await started(dispatcher, workerId);
  await dispatcher.waitForCommand('session.send', 1);
  const input = coordinators.thread(id).find((entry) => entry.inputSession === workerId)?.inputId;
  expect(input).toBeTypeOf('string');
  await waitFor(
    () => server.runtime.agentSessions.sessions.input(workerId, input!)?.delivery === 'delivered',
    'Worker accepted the first input',
  );
  expect(worker.payload.claudeRuntime).toEqual(BUILT_IN_CLAUDE_RUNTIME);

  settings.save(user, newer);
  const ended = dispatcher.emit('event.session.ended.lost', { sessionId: workerId });
  await dispatcher.waitForAck(workerId, ended.seq);
  const resumed = await dispatcher.waitForCommand('session.start', 2);
  expect(resumed.payload).toMatchObject({ sessionId: workerId, claudeRuntime: BUILT_IN_CLAUDE_RUNTIME });
  await started(dispatcher, workerId);

  expect(openWorker('reviewer')).toMatchObject({ ok: true });
  const newWorker = await dispatcher.waitForCommand('session.start', 3);
  expect(newWorker.payload.sessionId).not.toBe(workerId);
  expect(newWorker.payload.claudeRuntime).toEqual(newer);
});
