import { fullOverview } from './support/overview.ts';
import type { CoordinatorThreadPageVNext } from '@vibench/http';
import { claude } from '@vibench/sessions/testing';
import { expect, it } from '@vibench/test-kit';
import { coordinatorProject, hello, reportedHome, started } from './support/coordinator.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { createProject, startTestServer } from './support/harness.ts';
import { waitFor } from './support/wait.ts';

const keyPath = '/api/claude-api-credentials';
const key = 'synthetic-coordinator-test-key';

async function finishTurn(dispatcher: FakeDispatcher, sessionId: string, inputId: string, reply: string) {
  for (const event of claude.turn({ inputs: [inputId], reply })) {
    const fixture = event.name === 'session.message' ? 'event.session.message.assistant' : `event.${event.name}`;
    const sent = dispatcher.emit(fixture, { sessionId, name: event.name, payload: event.payload } as never);
    await dispatcher.waitForAck(sessionId, sent.seq);
  }
}

it('starts an API Router on a device without a subscription login', async () => {
  const server = await startTestServer({ claudeApiLoopback: true });
  const dispatcher = await server.connectDispatcher({
    prepare: (peer) =>
      peer.on('agent.inspect', (command) => ({
        kind: 'result',
        name: command.name,
        ok: true,
        payload: {
          agent: command.payload.agent,
          installed: true,
          authenticated: command.payload.claudeAuth?.mode === 'api_key',
          models: [{ id: 'claude-sonnet-5-5', displayName: 'Sonnet', isDefault: true, efforts: [] }],
        },
      })),
  });
  await server.api.put(keyPath, { apiKey: key });
  const project = await createProject(server);
  const created = await server.api.post('/api/coordinators', { projectId: project.id, provider: 'api' });
  expect(created.status).toBe(201);
  expect(created.body.meta.defaults.router.provider).toBe('api');
  expect(created.body.meta.defaults.default.provider).toBeUndefined();
  await server.api.post(`/api/coordinators/${created.body.summary.id}/messages`, { text: '继续' });
  const command = await dispatcher.waitForCommand('session.start', 0);
  expect(command.payload.claudeAuth).toEqual({ mode: 'api_key', apiKey: key });
  expect(JSON.stringify(created.body)).not.toContain(key);
  const path = `/api/coordinators/${created.body.summary.id}`;
  const router = command.payload.sessionId;
  await started(dispatcher, router);
  const bad = dispatcher.emitMessage(router, { type: 'system', subtype: 'init', apiKeySource: 'none' });
  await dispatcher.waitForAck(router, bad.seq);
  const itemsPath = `/api/sessions/${router}/items`;
  const items = (await server.api.get(itemsPath)).body.items;
  const mismatch = items.find(({ kind }: { kind: string }) => kind === 'auth_mismatch');
  expect(mismatch).toMatchObject({ provider: 'api', authSource: 'none' });
  expect((await fullOverview(server.api, path)).body.router).toMatchObject({ authSource: 'none', authMismatch: true });

  const good = dispatcher.emitMessage(router, { type: 'system', subtype: 'init', apiKeySource: 'apiKeyHelper' });
  await dispatcher.waitForAck(router, good.seq);
  expect((await fullOverview(server.api, path)).body.router).toMatchObject({
    authSource: 'apiKeyHelper',
    authMismatch: false,
  });
  expect((await server.api.get(`${itemsPath}/${mismatch.id}`)).body.item).toEqual({ ...mismatch, detail: null });
  expect(created.body.router).toMatchObject({ authSource: null, authMismatch: false });

  // Reload keeps the API provider.
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    modifiedAt: new Date().toISOString(),
    bytes: new TextEncoder().encode('roles: [{name: verify, description: Check, models: [sonnet]}]'),
  });
  const sonnet = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null };
  const chosen = await server.api.post(path + '/preference/reload', {});
  expect(chosen.status).toBe(200);
  expect(chosen.body.meta.defaults).toStrictEqual({
    router: { ...sonnet, provider: 'api' },
    default: sonnet,
    verify: sonnet,
  });
});

// The web's FakeServer is held to the same: 「新建 API Router 时预检 API 凭证」 in apps/web/test/coordinator-fake-contract.test.ts.
it('refuses an API Router without a saved Key and writes no Coordinator', async () => {
  const { server, coordinators, project } = await coordinatorProject(
    await startTestServer({ claudeApiLoopback: true }),
  );
  const refused = await server.api.post('/api/coordinators', { projectId: project.id, provider: 'api' });
  expect(refused).toMatchObject({ status: 409, body: { error: { code: 'claude_api_key_missing' } } });
  expect(coordinators.list()).toEqual([]);
  expect((await server.api.put(keyPath, { apiKey: key })).status).toBe(200);
  const created = await server.api.post('/api/coordinators', { projectId: project.id, provider: 'api' });
  expect(created.status).toBe(201);
  expect(created.body.meta.defaults).toMatchObject({
    router: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null, provider: 'api' },
    default: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null },
  });
});

it('discovers Router authentication history after a first-turn failure, Retry, and Reopen', async () => {
  const { server, dispatcher, project } = await coordinatorProject(await startTestServer({ claudeApiLoopback: true }));
  expect((await server.api.put(keyPath, { apiKey: key })).status).toBe(200);
  const created = await server.api.post('/api/coordinators', { projectId: project.id, provider: 'api' });
  expect(created.status).toBe(201);
  const path = `/api/coordinators/${created.body.summary.id}`;
  expect((await server.api.post(`${path}/messages`, { text: '开始' })).status).toBe(201);
  const first = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, first);
  await dispatcher.waitForCommand('session.send');
  const init = dispatcher.emitMessage(first, { type: 'system', subtype: 'init', apiKeySource: 'none' });
  await dispatcher.waitForAck(first, init.seq);
  const failure = dispatcher.emit('event.session.ended.failed', { sessionId: first });
  await dispatcher.waitForAck(first, failure.seq);
  await waitFor(
    async () => (await fullOverview(server.api, path)).body.router.state === 'stopped',
    'first Router failure',
  );
  const thread = (await server.api.get<CoordinatorThreadPageVNext>(`${path}/thread`)).body;
  expect(thread.entries.map(({ kind }) => kind)).toEqual(['user.message', 'system.event']);
  expect(thread.entries.every(({ session }) => session === null)).toBe(true);

  const retried = await server.api.post(`${path}/router/retry`);
  expect(retried.status).toBe(200);
  const second = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  expect(second).not.toBe(first);
  const oldItems = `/api/sessions/${first}/items`;
  const mismatch = (await server.api.get(oldItems)).body.items.find(
    ({ kind }: { kind: string }) => kind === 'auth_mismatch',
  );
  expect(mismatch).toMatchObject({ provider: 'api', authSource: 'none' });

  const history = [
    { n: 1, id: first },
    { n: 2, id: second },
  ];
  expect((await fullOverview(server.api, path)).body.router).toMatchObject({
    session: history[1],
    sessions: history,
    authSource: null,
    authMismatch: false,
  });
  expect(retried.body.router.sessions).toEqual(history);
  expect(created.body.router.sessions).toEqual([]);
  expect(await server.api.get(`${oldItems}/${mismatch.id}`)).toMatchObject({ status: 200, body: { item: mismatch } });

  await started(dispatcher, second);
  await dispatcher.waitForCommand('session.send', 1);
  const secondInit = dispatcher.emitMessage(second, { type: 'system', subtype: 'init', apiKeySource: 'apiKeyHelper' });
  await dispatcher.waitForAck(second, secondInit.seq);
  const currentItems = `/api/sessions/${second}/items`;
  expect(await server.api.get(currentItems)).toMatchObject({ status: 200, body: { items: expect.any(Array) } });
  const mcp = server.anonymous();
  mcp.extraHeaders.Authorization = `Bearer ${server.runtime.agentSessions.sessions.credentialOf(second)}`;
  for (const api of [server.anonymous(), mcp]) {
    for (const url of [path, oldItems, `${oldItems}/${mismatch.id}`, currentItems]) {
      expect((await api.get(url)).status).toBe(401);
    }
  }

  const ended = await server.api.post(`${path}/end`);
  expect(ended).toMatchObject({ status: 200, body: { router: { sessions: history } } });
  const reopened = await server.api.post(`${path}/reopen`);
  expect(reopened.status).toBe(200);
  const third = (await dispatcher.waitForCommand('session.start', 2)).payload.sessionId;
  const thirdRegistration = { n: 3, id: third };
  const reopenedRouter = { session: thirdRegistration, sessions: [...history, thirdRegistration] };
  expect(reopened.body.router).toMatchObject(reopenedRouter);
  expect((await fullOverview(server.api, path)).body.router).toMatchObject(reopenedRouter);
  expect((await server.api.get(oldItems)).body.items).toContainEqual(mismatch);
});

it.each(['claude_api_key_missing', 'claude_api_transport_unprotected'] as const)(
  'resumes the same API Worker after %s is cleared',
  async (code) => {
    const { server, dispatcher, project, user } = await coordinatorProject(
      await startTestServer({ claudeApiLoopback: true, autoResume: false }),
    );
    const connection = {
      hello: { dispatcher: { ...hello.dispatcher, vibenchHome: reportedHome } },
      // The device asks git after a start (its own runner since step 11): the default answer breaks the protocol.
      prepare: (connected: FakeDispatcher) => connected.replyWith('repo.status', 'result.repo.status'),
    };
    await server.api.put(keyPath, { apiKey: key });
    const created = await server.api.post('/api/coordinators', { projectId: project.id });
    const id = created.body.summary.id;
    const path = `/api/coordinators/${id}`;
    await server.api.post(`${path}/messages`, { text: '开始' });
    const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
    await started(dispatcher, router);
    const firstRouterInput = (await dispatcher.waitForCommand('session.send')).payload.inputId!;
    const sessions = server.runtime.agentSessions.sessions;
    const mcp = server.anonymous();
    // The Router's current session: a lost one is retried by itself in a new session (decision 9 of runtime-layering).
    let routerSession = router;
    const call = (name: string, args: Record<string, unknown>) => {
      mcp.extraHeaders.Authorization = `Bearer ${sessions.credentialOf(routerSession)}`;
      return mcp.post(`/mcp/${id}/router`, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      });
    };
    expect(
      await call('open_worker', {
        name: 'reader',
        provider: 'api',
        agent: 'claude',
        role: 'verify',
        model: 'claude-sonnet-5-5',
        message: 'Review',
      }),
    ).toMatchObject({ body: { result: { isError: false } } });
    const first = (await dispatcher.waitForCommand('session.start', 1)).payload;
    const worker = first.sessionId;
    await started(dispatcher, worker);
    const instruction = (await dispatcher.waitForCommand('session.send', 1)).payload;
    expect(instruction.sessionId).toBe(worker);
    const bad = dispatcher.emitMessage(worker, { type: 'system', subtype: 'init', apiKeySource: 'none' });
    await dispatcher.waitForAck(worker, bad.seq);
    expect((await fullOverview(server.api, path)).body.workerStates[0]).toMatchObject({
      authSource: 'none',
      authMismatch: true,
    });
    expect((await server.api.get(`${path}/workers/reader/items`)).body.items).toContainEqual(
      expect.objectContaining({ kind: 'auth_mismatch', provider: 'api', authSource: 'none' }),
    );
    await finishTurn(dispatcher, worker, instruction.inputId!, 'Reviewed');
    const state = sessions.get(worker)!;
    expect(state).toMatchObject({ turnCount: 1, agentSessionId: expect.any(String) });
    const ended = dispatcher.emit('event.session.ended.stopped', { sessionId: worker });
    await dispatcher.waitForAck(worker, ended.seq);
    let current = dispatcher;
    if (code === 'claude_api_key_missing') {
      expect((await server.api.delete(keyPath)).status).toBe(204);
    } else {
      // A new Dispatcher process (step 11: the sessions run on its machine, and its processes went with the old one).
      current = await server.connectDispatcher({ ...connection, url: server.wsUrl, restarted: true });
      // The Router's process went with the old Dispatcher while its batch was handed over: retried once, in a new session.
      routerSession = await waitFor(async () => {
        const state = (await fullOverview(server.api, path)).body.router;
        return state.sessions.length === 2 && state.state === 'processing' ? state.session?.id : undefined;
      }, 'the Router retried by itself');
      expect((await current.waitForCommand('session.start', 0)).payload.sessionId).toBe(routerSession);
      expect(routerSession).not.toBe(router);
    }
    const starts = current.commandsNamed('session.start').length;
    const failures = async () =>
      (await server.api.get<CoordinatorThreadPageVNext>(`${path}/thread?after=0`)).body.entries.filter(
        ({ kind, content }) =>
          kind === 'system.event' && content.event === 'recovery_failed' && content.workerSession === worker,
      );
    async function failedInput(message: string, errorCode: string, count: number) {
      expect(await call('message_worker', { name: 'reader', message })).toMatchObject({
        body: { result: { isError: false } },
      });
      const entry = await waitFor(async () => (await failures())[count - 1], `${message}: failure in the Thread`);
      expect(entry.content).toMatchObject({ error: { code: errorCode }, returnsOnMessage: true });
      expect(entry.links).toEqual(['reader', expect.stringMatching(/^E:[1-9]\d*$/)]);
      const failed = sessions.get(worker)!.recoveryFailed!;
      expect(failed.inputs).toHaveLength(1);
      expect(sessions.input(worker, failed.inputs[0]!)?.delivery).toBe('failed');
      return entry;
    }
    const firstFailure = await failedInput('Blocked input', code, 1);
    expect(firstFailure.expects).toBe('act');
    expect(sessions.get(worker)).toMatchObject({
      dead: false,
      recovering: false,
      recoveryFailed: { retryable: true, error: { code } },
    });
    expect((await fullOverview(server.api, path)).body.workerStates).toMatchObject([
      {
        name: 'reader',
        state: { state: 'error', reason: { kind: 'recovery_failed', error: { code }, returnsOnMessage: true } },
      },
    ]);
    expect(current.commandsNamed('session.start')).toHaveLength(starts);

    let routerNotice: string | undefined;
    if (code === 'claude_api_key_missing') {
      await finishTurn(dispatcher, router, firstRouterInput, 'Waiting for the Worker');
      const next = (await dispatcher.waitForCommand('session.send', 2)).payload;
      expect(next.sessionId).toBe(router);
      expect((await failures())[0]?.placement.inBatch).toEqual(expect.any(Number));
      routerNotice = next.inputId!;
    }
    const repeated = await failedInput('Still blocked', code, 2);
    expect(repeated.expects).toBeNull();
    expect(repeated.links[1]).not.toBe(firstFailure.links[1]);
    expect(current.commandsNamed('session.start')).toHaveLength(starts);

    if (routerNotice) {
      await finishTurn(dispatcher, router, routerNotice, 'Waiting for the prerequisite');
      await waitFor(
        async () => (await fullOverview(server.api, path)).body.router.state === 'idle',
        'Router stays idle',
      );
      expect(dispatcher.commandsNamed('session.send')).toHaveLength(3);
    }

    if (code === 'claude_api_key_missing') {
      await server.api.put(keyPath, { apiKey: `${key}-rotated` });
    } else {
      expect((await server.api.delete(keyPath)).status).toBe(204);
      current = await server.connectDispatcher({ ...connection, restarted: true });
      const changed = await failedInput('Transport restored, Key missing', 'claude_api_key_missing', 3);
      expect(changed.expects).toBe('act');
      await server.api.put(keyPath, { apiKey: key });
    }
    const beforeRetry = current.commandsNamed('session.start').length;
    expect(await call('message_worker', { name: 'reader', message: 'Continue review' })).toMatchObject({
      body: { result: { isError: false } },
    });
    const resumed = (await current.waitForCommand('session.start', beforeRetry)).payload;
    expect(resumed).toMatchObject({
      sessionId: worker,
      agent: 'claude',
      resume: { agent: 'claude', agentSessionId: state.agentSessionId },
      claudeAuth: { mode: 'api_key', apiKey: code === 'claude_api_key_missing' ? `${key}-rotated` : key },
    });
    expect(resumed).toMatchObject({
      cwd: first.cwd,
      builtinTools: first.builtinTools,
      loadSettings: first.loadSettings,
      interactive: first.interactive,
      systemAppend: first.systemAppend,
    });
    const stored = server.runtime.db.$client
      .prepare('SELECT provider, claude_credential_user_id FROM as_replica_sessions WHERE id = ?')
      .get(worker);
    expect(stored).toMatchObject({ provider: 'api', claude_credential_user_id: user });
    expect((await fullOverview(server.api, path)).body.workerStates[0]).toMatchObject({
      authSource: null,
      authMismatch: false,
    });
    await started(current, worker);
    const continuation = await waitFor(
      () =>
        current
          .commandsNamed('session.send')
          .find(({ payload }) => payload.sessionId === worker && payload.text.includes('Continue review')),
      'continued Worker input',
    );
    expect(sessions.get(worker)?.recoveryFailed).toBeNull();
    if (code === 'claude_api_key_missing') {
      await finishTurn(current, worker, continuation.payload.inputId!, 'Continued');
      const exited = current.emit('event.session.ended.stopped', { sessionId: worker });
      await current.waitForAck(worker, exited.seq);
      expect((await server.api.delete(keyPath)).status).toBe(204);
      const newFailure = await failedInput('Key missing after recovery', code, 3);
      expect(newFailure.expects).toBe('act');
    }
  },
);

it('preserves the Router start error code in its state and Thread', async () => {
  const { server, dispatcher, project } = await coordinatorProject(await startTestServer({ claudeApiLoopback: true }));
  await server.api.put(keyPath, { apiKey: key });
  const created = await server.api.post('/api/coordinators', { projectId: project.id, provider: 'api' });
  const path = `/api/coordinators/${created.body.summary.id}`;
  await server.api.delete(keyPath);
  await server.api.post(`${path}/messages`, { text: '开始' });
  const reason = await waitFor(
    async () => (await fullOverview(server.api, path)).body.router.reason ?? undefined,
    'Router reason',
  );
  expect(reason).toMatchObject({
    code: 'start_failed',
    error: expect.any(String),
    errorCode: 'claude_api_key_missing',
  });
  const { entry } = (await server.api.get(`${path}/thread/${reason.entry}`)).body;
  expect(entry.content).toMatchObject({ reason: { code: reason.code, errorCode: reason.errorCode } });
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(0);
});
