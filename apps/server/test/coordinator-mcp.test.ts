import {
  crdCoordinators,
  crdWorkerSessions,
  crdWorkers,
  SEARCHED_CALLS,
  UNSEARCHED_CALLS,
} from '@vibench/coordinator';
import { callerRefusal } from '@vibench/prompts';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from '@vibench/test-kit';
import { claudeModels, codexModels, coordinatorProject, deviceId, inspect, started } from './support/coordinator.ts';
import { startTestServer, type TestServer } from './support/harness.ts';
import { TunnelClient } from './support/tunnel-client.ts';
import type { CoordinatorService } from '../src/domain/coordinators.ts';

const routerPath = (id: string) => `/mcp/${id}/router`;
const workerPath = (id: string, name = 'builder') => `/mcp/${id}/worker?name=${name}`;
const request = (id: number, method: string, params?: unknown) => ({ id, method, jsonrpc: '2.0', params });
const notification = { jsonrpc: '2.0', method: 'notifications/initialized' };
const call = (name: string, args: Record<string, unknown> = {}) => request(4, 'tools/call', { name, arguments: args });

async function setup(server?: TestServer, choices?: Parameters<CoordinatorService['create']>[3]) {
  const env = await coordinatorProject(server);
  const { host, coordinators, dispatcher, project, user } = env;
  if (choices)
    dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
      modifiedAt: new Date().toISOString(),
      bytes: new TextEncoder().encode('worker: {models: [sonnet:high]}'),
    });
  const id = await host.create(project.id, user, 'subscription', choices);
  coordinators.say(id, 'open the Router');
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  return { ...env, id, router };
}

const credential = (server: TestServer, sessionId: string) =>
  server.runtime.agentSessions.sessions.credentialOf(sessionId);
const post = (server: TestServer, path: string, token: string, body: unknown) =>
  fetch(server.url + path, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

it.each(['model', 'effort'] as const)(
  'recovers through open_worker when the device lists no %s choices',
  async (field) => {
    // A role default with an Effort, so that a device listing none makes it unusable.
    const sonnet = claudeModels[0]!;
    const { server, id, router, dispatcher } = await setup(undefined, {
      routerModel: { agent: 'claude', model: sonnet.id, effort: sonnet.efforts[0]! },
    });
    const model = codexModels[0]!;
    inspect(dispatcher, {}, { models: field === 'model' ? [] : [{ ...model, efforts: [] }] });
    expect((await server.api.get(`/api/devices/${deviceId}/agents?refresh=1`)).status).toBe(200);
    const invoke = async (name: string, args: Record<string, unknown> = {}) =>
      (await post(server, routerPath(id), credential(server, router), call(name, args))).json();
    const worker = { name: 'builder', message: 'Begin' };
    const selection = { agent: 'codex', model: model.id };
    const refused = await invoke('open_worker', { ...worker, ...selection, effort: 'high' });
    expect(refused).toMatchObject({
      result: {
        isError: true,
        content: [{ text: expect.stringMatching(field === 'model' ? /no models/i : /no effort/i) }],
      },
    });
    expect(await invoke('read_status')).toMatchObject({ result: { isError: false } });
    const retry = field === 'model' ? worker : { ...worker, ...selection };
    expect(await invoke('open_worker', retry)).toMatchObject({ result: { isError: false } });
    expect((await dispatcher.waitForCommand('session.start', 1)).payload.agent).toBe(
      field === 'model' ? 'claude' : 'codex',
    );

    // Omitting the override cannot clear an unusable setting inherited from the role.
    inspect(dispatcher, { models: field === 'model' ? [] : claudeModels.map((m) => ({ ...m, efforts: [] })) });
    expect((await server.api.get(`/api/devices/${deviceId}/agents?refresh=1`)).status).toBe(200);
    expect(await invoke('open_worker', { ...worker, name: 'checker' })).toMatchObject({
      result: { isError: true, content: [{ text: expect.stringContaining('ask the user') }] },
    });
  },
);

it.each([routerPath, workerPath])(
  'checks the HTTP method before authentication and uses 401 only for invalid credentials',
  async (path) => {
    const server = await startTestServer();
    const url = server.url + path('crd_test');
    const valid = credential(server, 'as_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A');
    for (const headers of [undefined, { authorization: `Bearer ${valid}` }]) {
      const response = await fetch(url, { headers });
      expect(response.status).toBe(405);
      expect(response.headers.get('Allow')).toBe('POST');
      expect(response.headers.get('WWW-Authenticate')).toBeNull();
    }
    for (const headers of [undefined, { authorization: `Bearer ${valid}x` }]) {
      const response = await fetch(url, { method: 'POST', headers, body: 'not JSON' });
      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toBeNull();
    }
  },
);

it('answers initialize, ping, list and call, and logs tools/list for the registered Router and Worker', async () => {
  const info = vi.fn();
  const { server, id, router, dispatcher, coordinators } = await setup(
    await startTestServer({}, undefined, {
      logger: { info, warn() {}, error() {} },
    }),
  );
  const response = await post(server, routerPath(id), credential(server, router), [
    request(1, 'initialize', { protocolVersion: '2025-11-25' }),
    notification,
    request(2, 'ping'),
    request(3, 'tools/list'),
    call('open_worker', { name: 'builder', message: 'Begin' }),
  ]);
  expect(response.status).toBe(200);
  const tools = coordinators.toolsFor({ coordinatorId: id, sessionId: router });
  expect(tools.find((tool) => tool.name === 'open_worker')?.inputSchema).toMatchObject({
    required: ['name', 'message'],
  });
  expect(await response.json()).toEqual([
    {
      id: 1,
      jsonrpc: '2.0',
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'coordinator', version: '1.0' },
      },
    },
    { id: 2, jsonrpc: '2.0', result: {} },
    { id: 3, jsonrpc: '2.0', result: { tools } },
    {
      id: 4,
      jsonrpc: '2.0',
      result: { isError: false, content: [{ type: 'text', text: expect.stringContaining('builder') }] },
    },
  ]);
  expect(info).toHaveBeenCalledWith('Coordinator MCP tools/list', {
    coordinatorId: id,
    sessionId: router,
    who: 'router',
    count: tools.length,
  });
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  await started(dispatcher, worker);
  const listed = await post(server, workerPath(id), credential(server, worker), request(3, 'tools/list'));
  expect(listed.status).toBe(200);
  const workerTools = coordinators.toolsFor({ coordinatorId: id, sessionId: worker });
  expect(workerTools).not.toHaveLength(tools.length);
  const deferred = (list: typeof tools) =>
    list
      .filter((tool) => tool._meta?.['anthropic/alwaysLoad'] === false)
      .map((tool) => tool.name)
      .sort();
  expect(deferred(tools)).toEqual([
    'broadcast_models',
    'drop_task',
    'get_overview_materials',
    'get_recap_materials',
    'initial_instructions',
    'read_issue_file',
    'set_issue_state',
    'set_preference',
    'withdraw_review',
    'write_overview',
    'write_recap',
  ]);
  expect(deferred(workerTools)).toEqual(['create_issue', 'read_issue_file', 'set_issue_state']);
  expect(await listed.json()).toEqual({ id: 3, jsonrpc: '2.0', result: { tools: workerTools } });
  expect(info).toHaveBeenCalledWith('Coordinator MCP tools/list', {
    coordinatorId: id,
    sessionId: worker,
    who: 'builder',
    count: workerTools.length,
  });
});

it('knows of every tool, the Server’s own too, whether the search of a Thread reads its calls', async () => {
  const { id, router, dispatcher, coordinators } = await setup();
  const opened = { name: 'builder', message: 'Begin', can_write_tasks: true };
  expect(coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', opened).ok).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  for (const [who, sessionId, own] of [
    ['router', router, 'comment_issue'],
    ['worker', worker, 'create_issue'],
  ] as const) {
    const names = coordinators.toolsFor({ coordinatorId: id, sessionId }).map((tool) => tool.name);
    expect(names).toContain(own);
    // A tool that is in neither: decide in packages/coordinator/src/search.ts whether the user would look for it.
    const decided = [...Object.keys(SEARCHED_CALLS[who]), ...UNSEARCHED_CALLS[who]];
    expect(names.filter((name) => !decided.includes(name))).toEqual([]);
  }
});

it('handles notifications, invalid JSON-RPC, malformed JSON and the 1 MiB request-body limit', async () => {
  const { server, id, router } = await setup();
  const token = credential(server, router);
  const path = routerPath(id);
  for (const body of [notification, [notification, notification]]) {
    const response = await post(server, path, token, body);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  }
  for (const body of [[], {}, null]) {
    const response = await post(server, path, token, body);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: null, jsonrpc: '2.0', error: { code: -32600 } });
  }
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const malformed = await fetch(server.url + path, { method: 'POST', headers, body: '{' });
  expect(malformed.status).toBe(200);
  expect(await malformed.json()).toMatchObject({ id: null, jsonrpc: '2.0', error: { code: -32700 } });
  const limit = 1024 * 1024;
  const atLimit = await fetch(server.url + path, { method: 'POST', headers, body: '\n'.repeat(limit - 2) + '{}' });
  expect(atLimit.status).toBe(200);
  const declared = await fetch(server.url + path, { method: 'POST', headers, body: ' '.repeat(limit + 1) });
  expect(declared.status).toBe(413);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(limit));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  });
  const streamed = await fetch(server.url + path, { method: 'POST', headers, body: stream, ...{ duplex: 'half' } });
  expect(streamed.status).toBe(413);
});

it('refuses correct credentials used for the wrong caller, a replaced session, archived Worker or ended Coordinator without writing data', async () => {
  const { server, id, router, dispatcher, host, project, user, coordinators } = await setup();
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', {
      name: 'builder',
      message: 'Begin',
    }),
  ).toMatchObject({ ok: true });
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  await started(dispatcher, worker);
  await dispatcher.waitForCommand('session.send', 1);
  const otherId = await host.create(project.id, user);
  const db = server.runtime.db;
  function domainState() {
    return {
      coordinators: coordinators.list(),
      thread: coordinators.thread(id),
      workers: coordinators.workers(id, true),
      workerSessions: db.select().from(crdWorkerSessions).all(),
      otherThread: coordinators.thread(otherId),
    };
  }
  async function refuse(path: string, caller: string, reason: Parameters<typeof callerRefusal>[0]) {
    const before = domainState();
    const token = credential(server, caller);
    const response = await post(server, path, token, call('write_status', { title: 'Unexpected mutation' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: 4,
      jsonrpc: '2.0',
      result: {
        isError: true,
        content: [{ type: 'text', text: callerRefusal(reason) }],
      },
    });
    const ping = await post(server, path, token, request(2, 'ping'));
    expect(ping.status).toBe(200);
    expect(await ping.json()).toMatchObject({
      id: 2,
      jsonrpc: '2.0',
      error: { code: -32000, message: callerRefusal(reason) },
    });
    const notified = await post(server, path, token, notification);
    expect(notified.status).toBe(202);
    expect(domainState()).toEqual(before);
  }
  await refuse(routerPath(id), worker, 'mismatch');
  await refuse(workerPath(id, 'wrong-name'), worker, 'mismatch');
  await refuse(routerPath(otherId), router, 'unknown');
  db.update(crdWorkerSessions)
    .set({ endedAt: server.clock.now().toISOString() })
    .where(eq(crdWorkerSessions.sessionId, worker))
    .run();
  await refuse(workerPath(id), worker, 'replaced');
  db.update(crdWorkers).set({ status: 'archived' }).where(eq(crdWorkers.coordinatorId, id)).run();
  await refuse(workerPath(id), worker, 'archived');
  db.update(crdCoordinators).set({ status: 'ended' }).where(eq(crdCoordinators.id, id)).run();
  await refuse(routerPath(id), router, 'ended');
});

it('rejects the MCP path at the device tunnel before it reaches the app', async () => {
  const server = await startTestServer();
  const tunnel = new TunnelClient(server);
  await expect(tunnel.request('POST', routerPath('crd_test'), request(2, 'ping'))).rejects.toThrow('route_not_allowed');
});
