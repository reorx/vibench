import { createECDH, randomBytes } from 'node:crypto';
import { crdEntries } from '@vibench/coordinator';
import type { DeviceCoordinatorPreferenceResponse, SetupGuide } from '@vibench/http';
import { describe, expect, it, onTestFinished } from '@vibench/test-kit';
import { passkeys, setupGuide } from '../src/db/schema.ts';
import { coordinatorProject, deviceId, hello, inspect, userId } from './support/coordinator.ts';
import { startTestServer, type TestServer } from './support/harness.ts';
import { hostedServer, registerDevice } from './support/passkeys.ts';

// 设置向导 (kb/plans/2026-12-17-onboarding/setup-guide.md): the facts behind the seven steps and the user's
// decisions. The rule from facts to steps is setup-guide-steps.property.test.ts.

const PATH = '/api/setup-guide';
const guide = async (server: TestServer) => (await server.api.get<SetupGuide>(PATH)).body;
const decide = (server: TestServer, body: unknown) => server.api.post<SetupGuide>(PATH, body as never);
const status = ({ steps }: SetupGuide) => Object.fromEntries(steps.map(({ id, status }) => [id, status]));
const pushes = (server: TestServer) => {
  const seen: string[] = [];
  onTestFinished(server.runtime.bus.subscribe(({ type }) => void seen.push(type), userId(server)));
  return seen;
};

describe('GET /api/setup-guide', () => {
  it('刚装好：七步都没做，自动打开，有卡片；没有设备时 device 为 null', async () => {
    const server = await startTestServer();
    const read = await guide(server);
    expect(read).toMatchObject({
      remaining: 7,
      completedAt: null,
      shouldOpen: true,
      showCard: true,
      device: null,
      firstCoordinatorId: null,
    });
    expect(read.preferenceText).toContain('roles:');
    expect((await server.anonymous().get(PATH)).status).toBe(401);
  });

  it('登录了 Claude、有 Project：第 2、5 步已完成；设备掉线后不变，写明离线', async () => {
    const { server, dispatcher } = await coordinatorProject();
    await server.api.get(`/api/devices/${deviceId}/agents`);
    expect(status(await guide(server))).toMatchObject({ agents: 'done', project: 'done' });
    const { device } = await guide(server);
    expect(device).toMatchObject({ id: deviceId, online: true });
    await dispatcher.close();
    const offline = await guide(server);
    expect(offline.device).toEqual({ ...device!, online: false });
    expect(status(offline)).toMatchObject({ agents: 'done', project: 'done' });
  });

  it.each([
    [true, 'done'],
    [false, 'todo'],
  ])('没登录 Claude，Codex 和 Antigravity 的登录是 %s：第 2 步是 %s', async (authenticated, expected) => {
    const server = await startTestServer();
    await server.connectDispatcher({
      prepare: (connected) =>
        connected.on('agent.inspect', ({ name, payload: { agent } }) => ({
          kind: 'result',
          name,
          ok: true,
          payload: { agent, installed: true, authenticated: agent !== 'claude' && authenticated, models: [] },
        })),
    });
    await server.api.get(`/api/devices/${deviceId}/agents`);
    expect(status(await guide(server)).agents).toBe(expected);
  });
});

describe('POST /api/setup-guide', () => {
  it('以后再说：不再自动打开，卡片还在；关掉卡片后都没有了，步骤不变', async () => {
    const server = await startTestServer();
    const seen = pushes(server);
    expect((await decide(server, { action: 'close' })).body).toMatchObject({ shouldOpen: false, showCard: true });
    expect((await decide(server, { action: 'dismiss_card' })).body).toMatchObject({ showCard: false, remaining: 7 });
    expect(seen).toEqual(['setup_guide.updated', 'setup_guide.updated']);
  });

  it('跳过和取消跳过；重复跳过只记一次', async () => {
    const server = await startTestServer();
    await decide(server, { action: 'skip', step: 'phone' });
    const { body } = await decide(server, { action: 'skip', step: 'phone' });
    expect(status(body).phone).toBe('skipped');
    expect(body.remaining).toBe(6);
    expect(server.runtime.db.select().from(setupGuide).get()!.skipped).toEqual(['phone']);
    expect(status((await decide(server, { action: 'unskip', step: 'phone' })).body).phone).toBe('todo');
  });

  it.each([
    { action: 'skip', step: 'agents' },
    { action: 'skip' },
    { action: 'finish' },
    { action: 'close', step: 'phone' },
    { action: 'app_installed', step: 'app' },
  ])('不收：%j', async (body) => {
    const server = await startTestServer();
    expect((await decide(server, body)).status).toBe(400);
    expect(server.runtime.db.select().from(setupGuide).all()).toEqual([]);
  });

  it('第 7 步：跳过、取消跳过；报了装好就是已完成并推送，再报一次时间不变，跳过也盖不掉', async () => {
    const server = await startTestServer();
    expect(status((await decide(server, { action: 'skip', step: 'app' })).body).app).toBe('skipped');
    expect(status((await decide(server, { action: 'unskip', step: 'app' })).body).app).toBe('todo');
    const seen = pushes(server);
    const installedAt = () => server.runtime.db.select().from(setupGuide).get()!.appInstalledAt;
    server.clock.freeze();
    const first = server.clock.now().toISOString();
    const { body } = await decide(server, { action: 'app_installed' });
    expect(status(body).app).toBe('done');
    expect(body.remaining).toBe(6);
    expect(seen).toEqual(['setup_guide.updated']);
    expect(installedAt()).toBe(first);
    server.clock.advance(60_000);
    await decide(server, { action: 'app_installed' });
    expect(installedAt()).toBe(first);
    expect(status((await decide(server, { action: 'skip', step: 'app' })).body).app).toBe('done');
  });

  it('start_first_run：没有这个 Coordinator 是 404；重来一次换成新的', async () => {
    const { server, project } = await coordinatorProject();
    expect((await decide(server, { action: 'start_first_run', coordinatorId: 'crd_none' })).status).toBe(404);
    for (let n = 0; n < 2; n++) {
      const { body } = await server.api.post('/api/coordinators', { projectId: project.id });
      const { id } = body.summary;
      const started = await decide(server, { action: 'start_first_run', coordinatorId: id });
      // Going home while it runs must not lead back here; the card stays.
      expect(started.body).toMatchObject({ firstCoordinatorId: id, shouldOpen: false, showCard: true });
    }
  });
});

describe('第 3 步：就用这些', () => {
  const CONFIRM = { action: 'confirm_defaults' };
  const preview = async (server: TestServer) =>
    (await server.api.get<DeviceCoordinatorPreferenceResponse>(`/api/devices/${deviceId}/coordinator-preference`)).body;

  async function setUp(claude: Parameters<typeof inspect>[1] = {}, codex: Parameters<typeof inspect>[2] = {}) {
    const world = await coordinatorProject();
    const { server, dispatcher } = world;
    inspect(dispatcher, claude, codex);
    await server.api.get(`/api/devices/${deviceId}/agents?refresh=1`);
    const { path } = (await preview(server)).preference.files[0]!;
    const write = (text: string) =>
      dispatcher.files.set(path, { bytes: new TextEncoder().encode(text), modifiedAt: new Date().toISOString() });
    return {
      ...world,
      path,
      write,
      text: () => new TextDecoder().decode(dispatcher.files.get(path)!.bytes),
      created: () => dispatcher.commandsNamed('fs.create').length,
      issueAgent: async () => (await server.api.get('/api/follow-up-agent-settings')).body.settings.execute,
    };
  }

  it('没有文件：写进去的正是向导给看的原文，读回来和内置的结果一样；删掉后回到没做', async () => {
    const { server, dispatcher, path, text, issueAgent } = await setUp();
    const builtin = await preview(server);
    const seen = pushes(server);
    const { body } = await decide(server, CONFIRM);
    expect(status(body).defaults).toBe('done');
    expect(seen).toContain('setup_guide.updated');
    expect(text()).toBe(body.preferenceText);
    const written = await preview(server);
    expect(written.preference.files[0]).toMatchObject({ state: 'ok', problems: [] });
    expect(written.models).toEqual(builtin.models);
    expect(written.preference.roles).toEqual(builtin.preference.roles);
    expect(written.preference.guidelines).toBe(builtin.preference.guidelines);
    expect(await issueAgent()).toBeNull();
    dispatcher.files.delete(path);
    expect(status(await guide(server)).defaults).toBe('todo');
  });

  it('已经有文件：不写，原文不变', async () => {
    const { server, write, text, created } = await setUp();
    write('guidelines: 先问我');
    expect(status((await decide(server, CONFIRM)).body).defaults).toBe('done');
    expect(text()).toBe('guidelines: 先问我');
    expect(created()).toBe(0);
  });

  it('没写成：带回原因，不算确认；设备离线也一样', async () => {
    const { server, dispatcher, issueAgent } = await setUp();
    dispatcher.on('fs.create', ({ name }) => ({
      kind: 'result',
      name,
      ok: false,
      error: { code: 'path_forbidden', message: '没有写入权限' },
    }));
    const refused = await decide(server, CONFIRM);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body).toMatchObject({ error: { code: 'path_forbidden' } });
    expect(status(await guide(server)).defaults).toBe('todo');
    expect(await issueAgent()).toBeNull();
    await dispatcher.close();
    expect(await decide(server, CONFIRM)).toMatchObject({
      status: 503,
      body: { error: { code: 'dispatcher_offline' } },
    });
  });

  it('确认以后设备不答复：第 3 步保持原样，向导照样读得到', async () => {
    const { server, dispatcher } = await setUp();
    await decide(server, CONFIRM);
    dispatcher.ignore('fs.stat');
    expect(status(await guide(server)).defaults).toBe('done');
  });

  it('Claude 没登录：单独开的 Issue 也改用登录了的 Agent；用户自己选过的不动', async () => {
    const sol = { id: 'gpt-6.2-sol', displayName: 'Sol', isDefault: true, efforts: ['medium', 'high'] };
    const { server, issueAgent } = await setUp({ authenticated: false }, { models: [sol] });
    expect((await decide(server, CONFIRM)).status).toBe(200);
    expect(await issueAgent()).toEqual({ agent: 'codex', provider: null, model: sol.id, effort: 'high' });
    const selection = { agent: 'claude', provider: 'subscription', model: 'claude-opus-5-5', effort: 'max' };
    await server.api.put('/api/follow-up-agent-settings', { kind: 'execute', selection });
    await decide(server, CONFIRM);
    expect(await issueAgent()).toEqual(selection);
  });
});

describe('第 6、7 步和完成', () => {
  async function running() {
    const { server, project } = await coordinatorProject();
    const { db } = server.runtime;
    await server.api.get(`/api/devices/${project.deviceId}/agents`);
    const { body } = await server.api.post('/api/coordinators', { projectId: project.id });
    const { id } = body.summary;
    await decide(server, { action: 'start_first_run', coordinatorId: id });
    let seq = 0;
    const entry = (row: Partial<typeof crdEntries.$inferInsert>) =>
      db
        .insert(crdEntries)
        .values({
          coordinatorId: id,
          seq: 100 + ++seq,
          at: server.clock.now().toISOString(),
          kind: 'worker.turn_end',
          from: 'reader',
          links: [],
          content: {},
          ...row,
        })
        .run();
    const result = (inBatch: number | null, outcome = 'completed') =>
      entry({ inBatch, content: { outcome, reply: '读完了' } });
    const reply = (byBatch: number, text = '这个仓库是……') =>
      entry({ kind: 'router.turn_end', from: 'router', byBatch, content: { reply: text } });
    const step = async () => status(await guide(server)).first_run;
    return { server, id, entry, result, reply, step };
  }

  it('Worker 还没交结果、交了但还没送到 Coordinator：没做', async () => {
    const { result, reply, step } = await running();
    reply(1);
    expect(await step()).toBe('todo');
    result(null);
    expect(await step()).toBe('todo');
  });

  it('交了但没回话；回的是结果到之前就在跑的那一批：没做。之后回了话：已完成', async () => {
    const { result, reply, step } = await running();
    result(3);
    expect(await step()).toBe('todo');
    reply(2);
    expect(await step()).toBe('todo');
    reply(3);
    expect(await step()).toBe('done');
  });

  it('Worker 失败不算交了结果；换人做完才算', async () => {
    const { result, reply, step } = await running();
    result(2, 'failed');
    reply(2);
    expect(await step()).toBe('todo');
    result(3);
    reply(3);
    expect(await step()).toBe('done');
  });

  it('没有文字的回话不算，除非同一批里写了回顾或提了问', async () => {
    const { entry, result, reply, step } = await running();
    result(2);
    reply(2, ' \n');
    expect(await step()).toBe('todo');
    entry({ kind: 'router.call', from: 'router', byBatch: 2, rejected: true, content: { tool: 'ask_user' } });
    expect(await step()).toBe('todo');
    entry({ kind: 'router.call', from: 'router', byBatch: 2, content: { tool: 'ask_user' } });
    expect(await step()).toBe('done');
  });

  it('Coordinator 被结束、没有结果：没做，可以换一个重来', async () => {
    const { server, id, step } = await running();
    expect((await server.api.post(`/api/coordinators/${id}/end`, {})).status).toBeLessThan(300);
    expect(await step()).toBe('todo');
  });

  it('都做到了：记下完成的时间；之后 Agent 掉登录、手机撤销也不回退', async () => {
    const { server, result, reply } = await running();
    await decide(server, { action: 'skip', step: 'permissions' });
    await decide(server, { action: 'skip', step: 'phone' });
    result(2);
    reply(2);
    expect(await guide(server)).toMatchObject({ remaining: 2, completedAt: null });
    const { db } = server.runtime;
    server.clock.freeze();
    const { body: left } = await decide(server, { action: 'confirm_defaults' });
    // The first Coordinator is done, the App is not: the card says so, the home page does not lead back here.
    expect(left).toMatchObject({ remaining: 1, completedAt: null, shouldOpen: false, showCard: true });
    const { body: done } = await decide(server, { action: 'app_installed' });
    expect(done).toMatchObject({
      remaining: 0,
      completedAt: server.clock.now().toISOString(),
      shouldOpen: false,
      showCard: false,
    });
    db.delete(crdEntries).run();
    server.clock.advance(60_000);
    expect(await guide(server)).toMatchObject({ remaining: 0, completedAt: done.completedAt });
  });
});

it('手机：没加入中转不算；加入后有了能登录的通行密钥才算，并推送一次；撤销后回到没做', async () => {
  expect(status(await guide(await startTestServer())).phone).toBe('todo');
  const server = await hostedServer();
  expect(status(await guide(server)).phone).toBe('todo');
  const seen = pushes(server);
  await registerDevice(server);
  expect(seen).toContain('setup_guide.updated');
  expect(status(await guide(server)).phone).toBe('done');
  const { db } = server.runtime;
  // One left from before the host joined again: it cannot log in any more.
  db.update(passkeys).set({ hostId: 'another-host' }).run();
  expect(status(await guide(server)).phone).toBe('todo');
});

it('手机打开或关掉通知：各推送一次，第 4 步的页面跟着变', async () => {
  const server = await startTestServer({}, undefined, { pushSender: async () => {} });
  const seen = pushes(server);
  const pair = createECDH('prime256v1');
  const { body } = await server.api.post('/api/push/subscriptions', {
    endpoint: 'https://web.push.apple.com/guide',
    name: '手机',
    keys: { p256dh: pair.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') },
  });
  expect(seen).toEqual(['setup_guide.updated']);
  await server.api.delete(`/api/push/subscriptions/${body.subscription.id}`);
  expect(seen).toEqual(['setup_guide.updated', 'setup_guide.updated']);
});

describe('向导用到的别的接口', () => {
  it('GET /agents?agent=：只问这一家，Claude 的订阅和 API 两条都给；不认识的 400', async () => {
    const { server, dispatcher } = await coordinatorProject();
    const agents = (agent: string) => server.api.get(`/api/devices/${deviceId}/agents?agent=${agent}`);
    const before = dispatcher.commandsNamed('agent.inspect').length;
    const codex = await agents('codex');
    expect(codex.body.agents.map(({ agent }: { agent: string }) => agent)).toEqual(['codex']);
    const asked = dispatcher.commandsNamed('agent.inspect').slice(before);
    expect(asked.every(({ payload }) => payload.agent === 'codex')).toBe(true);
    const claude = (await agents('claude')).body.agents;
    expect(claude.map(({ provider }: { provider: string }) => provider)).toEqual(['subscription', 'api']);
    expect((await agents('gemini')).status).toBe(400);
  });

  it('添加项目：~/ 开头的路径按设备的家目录补全；别的相对路径 400', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher({
      hello: { dispatcher: { ...hello.dispatcher, home: '/Users/me' } },
    });
    expect((await server.api.post('/api/projects', { path: '~/Code/demo' })).status).toBe(201);
    expect(dispatcher.commandsNamed('repo.validate').at(-1)!.payload.path).toBe('/Users/me/Code/demo');
    expect((await server.api.post('/api/projects', { path: 'Code/demo' })).status).toBe(400);
  });
});
