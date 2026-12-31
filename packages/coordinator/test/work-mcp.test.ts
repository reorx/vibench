import { configureAdvisor } from './support/advisor.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { crdWorkerSessions } from '../src/schema.ts';
import { updateCoordinator } from '../src/store.ts';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { expect, it } from '@vibench/test-kit';
import { seam } from './support/world.ts';
it('MCP answers requests individually and binds the path to the registered session', async () => {
  const w = await seam();
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  const session = w.current(id);
  const path = { who: 'router' } as const;
  const mcp = (body: unknown) => w.coordinators.mcp(id, path, session, body);
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  expect(await mcp([ping, { jsonrpc: '2.0', method: 'notifications/initialized' }, { ...ping, id: 'two' }])).toEqual(
    [1, 'two'].map((id) => ({ jsonrpc: '2.0', id, result: {} })),
  );
  expect(await mcp([])).toMatchObject({ error: { code: -32600 } });
  expect(await mcp({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })).toBeNull();
  expect(await mcp({ ...ping, method: 'tools/list' })).toMatchObject({
    result: { tools: expect.arrayContaining([expect.objectContaining({ name: 'open_worker' })]) },
  });
  expect(await w.coordinators.mcp(id, { who: 'worker', name: 'fake' }, session, ping)).toMatchObject({
    error: expect.anything(),
  });
});
it.each(['claude', 'codex'])('replays all recorded POST bodies from %s including the cancellation', async (client) => {
  const requests = JSON.parse(readFileSync(new URL('./fixtures/mcp/' + client + '.json', import.meta.url), 'utf8')) as {
    id?: number | string;
    method: string;
    params?: { requestId?: number; protocolVersion?: string };
  }[];
  const w = await seam({
    tools: ['status_read', 'sleep'].map((name) => ({
      name,
      args: z.object({ seconds: z.number().optional() }),
      description: name,
      scope: 'local' as const,
      sideEffect: true,
      handler: () => ({ text: 'recorded' }),
    })),
  });
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  const sid = w.current(id);
  const dispatch = (req: unknown) => w.coordinators.mcp(id, { who: 'router' }, sid, req);
  for (const req of requests) {
    const before = w.thread(id);
    const response = await dispatch(req);
    if (!Object.hasOwn(req, 'id')) {
      expect(response).toBeNull();
      expect(w.thread(id)).toEqual(before);
    } else if (req.method === 'server/discover')
      expect(response).toMatchObject({ id: req.id, error: { code: -32601 } });
    else if (req.method === 'initialize')
      expect(response).toMatchObject({
        id: req.id,
        result: { protocolVersion: req.params!.protocolVersion, capabilities: { tools: {} } },
      });
    else if (req.method === 'tools/call') expect(response).toMatchObject({ id: req.id, result: { isError: false } });
    else expect(response).toMatchObject({ id: req.id, result: expect.anything() });
  }
  expect(
    w
      .thread(id)
      .filter((e) => e.kind === 'router.call')
      .map((e) => e.content.tool),
  ).toEqual(['status_read', 'sleep', 'sleep']);
  const batch = requests.filter((r) => ['initialize', 'notifications/initialized', 'tools/list'].includes(r.method));
  expect(await dispatch(batch)).toHaveLength(2);
});
it('resolves the registered identity, role and switch on every request and each batch element', async () => {
  const w = await seam();
  const id = w.create();
  w.say(id, 'go');
  await w.settle();
  const router = w.current(id);
  expect(w.call(id, 'open_worker', { name: 'helper', message: 'go' }).ok).toBe(true);
  const sid = currentSession(w.db, id, 'helper')!.sessionId;
  const worker = { who: 'worker', name: 'helper', role: 'advisor' } as const;
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  const call = {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'create_task', arguments: { title: 't', content: 'body' } },
  };
  const denied = async (
    target: string,
    path: Parameters<typeof w.coordinators.mcp>[1],
    session: string,
    reason: RegExp,
  ) => {
    const before = w.thread(id);
    expect(await w.coordinators.mcp(target, path, session, list)).toMatchObject({
      error: { message: expect.stringMatching(reason) },
    });
    expect(await w.coordinators.mcp(target, path, session, call)).toMatchObject({
      result: { isError: true, content: [{ text: expect.stringMatching(reason) }] },
    });
    expect(
      await w.coordinators.mcp(target, path, session, { jsonrpc: '2.0', method: 'notifications/initialized' }),
    ).toBeNull();
    expect(w.thread(id)).toEqual(before);
  };
  const tools = w.coordinators.toolsFor({ coordinatorId: id, sessionId: sid });
  expect(tools.map((t) => t.name).sort()).toEqual([
    'add_task_note',
    'list',
    'message_worker',
    'propose_questions',
    'read',
    'read_status',
    'submit_artifact',
  ]);
  expect(JSON.stringify(tools.find((t) => t.name === 'list'))).not.toContain('entries');
  expect(await w.coordinators.mcp(id, worker, sid, list)).toMatchObject({ result: { tools } });
  await denied(id, { who: 'router' }, sid, /match/);
  await denied(id, { who: 'worker', name: 'wrong' }, sid, /match/);
  await denied(id, worker, router, /match/);
  const other = w.create();
  expect(await w.coordinators.mcp(other, worker, sid, list)).toEqual(
    await w.coordinators.mcp('missing', worker, sid, list),
  );
  await denied(other, worker, sid, /Unknown/);
  const before = w.thread(id).length;
  const cancel = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } };
  expect(await w.coordinators.mcp(id, { who: 'router' }, router, [call, cancel])).toMatchObject([
    { id: 2, result: { isError: false } },
  ]);
  expect(w.coordinators.tasks(id)).toHaveLength(1);
  expect(w.thread(id)).toHaveLength(before + 1);
  w.db.update(crdWorkerSessions).set({ endedAt: w.clock.now().toISOString() }).run();
  await denied(id, worker, sid, /replaced/);
  w.db.update(crdWorkerSessions).set({ endedAt: null }).run();
  w.call(id, 'archive_worker', { name: 'helper' });
  await denied(id, worker, sid, /archived/);
  updateCoordinator(w.db, id, { status: 'ended' });
  await denied(id, { who: 'router' }, router, /ended/);
});

it('host tools split by audience and still check permissions and audit Worker writes', async () => {
  const tool = (name: string, text: string) => ({
    name,
    description: name,
    args: z.object({}),
    scope: 'local' as const,
    sideEffect: false,
    handler: () => ({ text }),
  });
  const w = await seam({
    hostTools: [
      { for: 'router', tool: tool('lookup', 'router') },
      { for: 'workers', tool: tool('lookup', 'worker') },
      { for: 'workers', tool: { ...tool('modify', 'ok'), sideEffect: true } },
      { for: 'all', tool: { ...tool('blocked', ''), for: () => false } },
      { for: 'all', tool: { ...tool('task', ''), taskWrite: true } },
    ],
  });
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'go');
  await w.settle();
  expect(w.call(id, 'lookup')).toEqual({ ok: true, text: 'router' });
  expect(w.call(id, 'modify').ok).toBe(false);
  for (const name of ['guide', 'builder']) {
    expect(
      w.call(id, 'open_worker', {
        name,
        message: 'go',
        can_write_tasks: false,
        ...(name === 'guide' ? { role: 'advisor' } : {}),
      }).ok,
    ).toBe(true);
    const caller = { coordinatorId: id, sessionId: currentSession(w.db, id, name)!.sessionId };
    const before = w.thread(id).length;
    expect(w.coordinators.callTool(caller, 'lookup', {})).toEqual({ ok: true, text: 'worker' });
    expect(w.coordinators.callTool(caller, 'blocked', {}).ok).toBe(false);
    expect(w.coordinators.callTool(caller, 'task', {}).ok).toBe(false);
    expect(w.thread(id)).toHaveLength(before);
    expect(w.coordinators.callTool(caller, 'modify', {}).ok).toBe(true);
    expect(w.thread(id).at(-1)).toMatchObject({ kind: 'worker.call', links: [name] });
  }
});
