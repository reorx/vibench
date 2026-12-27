import { ROUTER_AGENTS } from '@vibench/coordinator';
import { deviceId, hello, started } from './support/coordinator.ts';
import { startTestServer } from './support/harness.ts';
import { expect, it } from '@vibench/test-kit';
import { coordinatorProject, inspect } from './support/coordinator.ts';

async function setUp() {
  const world = await coordinatorProject();
  const { server, project, dispatcher } = world;
  const write = (path: string, text: string) =>
    dispatcher.files.set(path, { bytes: new TextEncoder().encode(text), modifiedAt: new Date().toISOString() });
  return {
    ...world,
    projectFile: project.path + '/.agents/coordinator.yaml',
    write,
    preview: () => server.api.get('/api/deck/preference?projectId=' + project.id),
    start: (input = {}) =>
      server.api.post('/api/deck/start', { projectId: project.id, text: 'go', issueIds: [], ...input }),
  };
}

const sonnet = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null };

it('开工前读到的配置和随后开工用的一致：都没有、只有全局、项目替换全局、项目写错', async () => {
  const { write, preview, start, projectFile } = await setUp();
  const globalFile = (await preview()).body.preference?.files[1].path;
  const cases: [string, () => void, object][] = [
    ['都没有', () => {}, { source: 'builtin', files: [{ state: 'missing' }, { state: 'missing' }] }],
    [
      '只有全局',
      () =>
        write(globalFile, 'guidelines: 先问我\nroles: [{name: scout, description: 看, models: [missing, sol:high]}]'),
      {
        source: 'global',
        guidelines: '先问我',
        router: {
          models: expect.arrayContaining([{ text: 'sonnet', choice: sonnet, problem: null }]),
          readProject: false,
          notify: false,
          workerMessages: true,
        },
        roles: [
          { name: 'scout', models: [{ choice: null, problem: 'unknown_model' }, { choice: { agent: 'codex' } }] },
        ],
      },
    ],
    [
      '项目替换全局',
      () =>
        write(projectFile, 'router: {models: [opus:max], read_project: true, notify: true, worker_messages: false}'),
      {
        source: 'project',
        guidelines: '',
        router: { models: [{ choice: { effort: 'max' } }], readProject: true, notify: true, workerMessages: false },
      },
    ],
    [
      '项目写错',
      () => write(projectFile, '# 项目\nroles: false'),
      {
        source: 'global',
        files: [{ state: 'invalid', problems: [expect.stringContaining('第 2 行')] }, { state: 'ok' }],
      },
    ],
  ];
  for (const [name, arrange, expected] of cases) {
    arrange();
    const before = await preview();
    expect(before, name).toMatchObject({ status: 200, body: { preference: { ...expected, overrides: [] } } });
    const started = await start();
    expect(started.status, name).toBe(201);
    const { appliedAt: _, ...used } = started.body.coordinator.meta.preference;
    const { appliedAt: __, ...shown } = before.body.preference;
    expect(shown, name).toEqual(used);
  }
});

it('模型用不了时照样返回配置和原因，不写库', async () => {
  const { write, preview, start, projectFile, coordinators } = await setUp();
  write(projectFile, 'router: {models: [opus-9:high]}');
  expect(await preview()).toMatchObject({
    status: 200,
    body: { preference: { router: { models: [{ text: 'opus-9:high', choice: null, problem: 'unknown_model' }] } } },
  });
  expect(await start()).toMatchObject({ status: 422, body: { error: { code: 'coordinator_model_unavailable' } } });
  expect(coordinators.list()).toEqual([]);
});

it('Claude 检查没有答复时仍能看到配置，模型标成未知；60 秒内再看不重新检查', async () => {
  const { write, preview, dispatcher, projectFile } = await setUp();
  write(projectFile, 'guidelines: 先问我');
  dispatcher.on('agent.inspect', ({ name }) => ({
    kind: 'result',
    name,
    ok: false,
    error: { code: 'claude_error', message: '没有答复' },
  }));
  expect(await preview()).toMatchObject({
    status: 200,
    body: {
      preference: {
        guidelines: '先问我',
        router: {
          models: expect.arrayContaining([expect.objectContaining({ choice: null, problem: 'catalog_unknown' })]),
        },
      },
    },
  });
  inspect(dispatcher);
  expect(await preview()).toMatchObject({
    body: { preference: { router: { models: expect.arrayContaining([expect.objectContaining({ choice: sonnet })]) } } },
  });
  const asked = dispatcher.commandsNamed('agent.inspect').length;
  expect((await preview()).status).toBe(200);
  expect(dispatcher.commandsNamed('agent.inspect')).toHaveLength(asked);
});

it('没给项目、项目不存在和设备离线各自说明', async () => {
  const { server, preview, dispatcher } = await setUp();
  expect(await server.api.get('/api/deck/preference')).toMatchObject({ status: 400 });
  expect(await server.api.get('/api/deck/preference?projectId=none')).toMatchObject({ status: 404 });
  await dispatcher.close();
  expect(await preview()).toMatchObject({ status: 503, body: { error: { code: 'dispatcher_offline' } } });
});

const devicePath = '/api/devices/' + deviceId + '/coordinator-preference';
it('没有任何项目时，只读全局文件，同一次检查区分未安装、未登录和检查失败', async () => {
  const server = await startTestServer({ claudeApiLoopback: true });
  const dispatcher = await server.connectDispatcher({
    hello,
    prepare: (d) =>
      d.on('agent.inspect', ({ name, payload: { agent, claudeAuth } }) =>
        agent === 'agy'
          ? { kind: 'result', name, ok: false, error: { code: 'command_timeout', message: 'timeout' } }
          : {
              kind: 'result',
              name,
              ok: true,
              payload: {
                agent,
                installed: agent === 'claude',
                authenticated: claudeAuth?.mode === 'api_key',
                models: [],
                error: {
                  code: agent === 'claude' ? 'agent_not_authenticated' : 'agent_not_found',
                  message: 'unavailable',
                },
              },
            },
      ),
  });
  await server.api.put('/api/claude-api-credentials', { apiKey: 'synthetic-test-key' });
  const result = await server.api.get(devicePath);
  expect(result.status).toBe(200);
  expect(result.body.models).toBeNull();
  expect(result.body.preference.files).toMatchObject([{ scope: 'global' }]);
  expect(result.body.agents.map((a: { login: string }) => a.login)).toEqual([
    'not_logged_in',
    'not_installed',
    'unknown',
  ]);
  expect(result.body.preference.router.models.every((m: { problem: string }) => !!m.problem)).toBe(true);
  expect(dispatcher.commandsNamed('agent.inspect').map(({ payload }) => payload.agent)).toEqual([
    'claude',
    'codex',
    'agy',
    'pi',
  ]);
});
it('预览、开工和实际 Worker 用同一条退路', async () => {
  const { server, write, dispatcher, coordinators, start } = await setUp();
  const path = (await server.api.get(devicePath)).body.preference.files[0].path;
  write(
    path,
    'coordinator: {models: [opus:max]}\nworker: {models: [missing]}\nroles: [{name: scout, description: Find, models: [missing]}]',
  );
  const { body } = await server.api.get(devicePath);
  expect(body.models.roles).toEqual([{ name: 'scout', choice: body.models.coordinator }]);
  const result = await start();
  const sessionId = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, sessionId);
  const coordinatorId = result.body.coordinator.summary.id;
  expect(
    coordinators.callTool({ coordinatorId, sessionId }, 'open_worker', { name: 'finder', role: 'scout', message: 'go' })
      .ok,
  ).toBe(true);
  expect(coordinators.worker(coordinatorId, 'finder')).toMatchObject(body.models.roles[0].choice);
});
it.each(['codex', 'agy'] as const)('只登录 %s 时预览和开工一致，Claude 暂停不影响它', async (agent) => {
  const enabled = ROUTER_AGENTS as (typeof ROUTER_AGENTS)[number][];
  const saved = enabled.splice(0, enabled.length, 'claude', 'codex', 'agy');
  try {
    const { server, dispatcher, start } = await setUp();
    const model = agent === 'codex' ? 'gpt-6.2-sol' : 'gemini-4-neon';
    dispatcher.on('agent.inspect', ({ name, payload }) => ({
      kind: 'result',
      name,
      ok: true,
      payload: {
        agent: payload.agent,
        installed: true,
        authenticated: payload.agent === agent,
        models: [{ id: model, isDefault: true, displayName: model, efforts: ['medium'] }],
      },
    }));
    const response = await server.api.get(devicePath);
    const choice = { agent, model, effort: 'medium' };
    expect(response.body.models.coordinator).toEqual(choice);
    expect(response.body.agents.find((a: { agent: string }) => a.agent === agent)).toMatchObject({
      canRunCoordinator: true,
      login: 'ready',
    });
    dispatcher.send({
      kind: 'claude.guard',
      guard: { state: 'halted', reason: 'test', changedAt: server.clock.now().toISOString() },
    });
    await dispatcher.heartbeat();
    expect(await start()).toMatchObject({
      status: 201,
      body: { coordinator: { meta: { defaults: { router: choice } } } },
    });
    expect(await start({ routerModel: choice })).toMatchObject({ status: 201 });
  } finally {
    enabled.splice(0, enabled.length, ...saved);
  }
});
