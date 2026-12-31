import { expect, it } from '@vibench/test-kit';
import { fail } from '@vibench/sessions/testing';
import { seam } from './support/world.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { currentSession } from '../src/workers/sessions.ts';

it('records refusals for an archived Worker and a Router approval, not for a dead one, without reporting execution failures', async () => {
  const router = new ScriptedRouter();
  const w = await seam({}, router);
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  const caller = router.unplayed()[0]!;
  const call = (name: string, args: unknown) => w.coordinators.callTool(caller, name, args);
  w.runner.next('start', fail('cwd_not_found'));
  expect(call('open_worker', { name: 'build', message: 'go' }).ok).toBe(true);
  const approval = 'E:' + w.thread(id).at(-1)!.seq;
  await w.settle();
  // A session that never started is switched for a new one (10a), not refused.
  expect(call('message_worker', { name: 'build', message: 'again' }).ok).toBe(true);
  expect(call('archive_worker', { name: 'build' }).ok).toBe(true);
  expect(call('message_worker', { name: 'build', message: 'again' })).toMatchObject({
    ok: false,
    reason: expect.stringContaining('archived'),
  });
  expect(call('create_task', { title: 'one', content: 'body' }).ok).toBe(true);
  expect(call('set_task_status', { id: 'T1', status: 'done', approval_entry: approval })).toMatchObject({
    ok: false,
    reason: expect.stringContaining('as approval'),
  });
  expect(
    w
      .thread(id)
      .filter((e) => e.rejected)
      .map((e) => e.content.tool),
  ).toEqual(['message_worker', 'set_task_status']);
  expect(w.logs.filter((l) => l.level === 'error')).toEqual([]);
});

it('defaults Task writes to plan alone and respects explicit overrides in both directions', async () => {
  const w = await seam();
  const id = w.create();
  w.say(id, 'go');
  await w.settle();
  expect(w.call(id, 'open_worker', { name: 'old', role: 'advisor', message: 'go' }).ok).toBe(false);
  for (const role of ['design', 'plan', 'execute', 'review', 'verify', undefined]) {
    const name = 'default-' + (role ?? 'none');
    expect(w.call(id, 'open_worker', { name, role, message: 'go' }).ok).toBe(true);
    expect(w.coordinators.worker(id, name)?.canWriteTasks).toBe(role === 'plan');
  }
  for (const [role, enabled] of [
    ['design', true],
    ['plan', false],
  ] as const) {
    const name = 'override-' + role;
    expect(w.call(id, 'open_worker', { name, role, message: 'go', can_write_tasks: enabled }).ok).toBe(true);
    expect(w.coordinators.worker(id, name)?.canWriteTasks).toBe(enabled);
  }
});

it('the registered worker gets its task switch and its calls belong to the next turn', async () => {
  const router = new ScriptedRouter();
  const w = await seam({}, router);
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  const caller = router.unplayed()[0]!;
  const call = (tool: string, args: unknown) => w.coordinators.callTool(caller, tool, args);
  expect(call('open_worker', { name: 'guide', role: 'plan', message: 'start' })).toMatchObject({
    ok: true,
  });
  const session = currentSession(w.db, id, 'guide')!.sessionId;
  for (const title of ['first', 'second', 'third'])
    expect(w.call(id, 'create_task', { title, content: title }, session)).toMatchObject({ ok: true });
  expect(
    w
      .thread(id)
      .filter((e) => e.kind === 'worker.call')
      .map((e) => [e.turn, e.links]),
  ).toEqual([
    [1, ['guide', 'T1']],
    [1, ['guide', 'T2']],
    [1, ['guide', 'T3']],
  ]);
  const length = w.thread(id).length;
  expect(w.call(id, 'list', { what: 'tasks' }, session).ok).toBe(true);
  expect(w.thread(id)).toHaveLength(length);
  expect(w.call(id, 'write_status', {}, session).ok).toBe(false);
  await w.settle();
  await w.started(id, { sessionId: session });
  await w.turn(id, { sessionId: session, reply: 'first three' });
  expect(w.call(id, 'create_task', { title: 'fourth', content: 'fourth', parent: 'T1' }, session)).toMatchObject({
    ok: true,
  });
  const dropped = w.call(id, 'drop_task', { id: 'T1' }, session);
  expect(dropped.ok).toBe(true);
  if (dropped.ok) await expect(dropped.text + '\n').toMatchFileSnapshot('./messages/tasks-dropped.txt');
  expect(w.call(id, 'drop_task', { id: 'T1' }, session)).toMatchObject({ ok: false });
  await w.turn(id, { sessionId: session, reply: 'changed' });
  expect(
    w
      .thread(id)
      .filter((e) => e.kind === 'worker.turn_end')
      .map((e) => e.content.tasks),
  ).toEqual([
    ['T1', 'T2', 'T3'].map((t) => ({ action: 'create_task', ids: [t] })),
    [
      { action: 'create_task', ids: ['T4'] },
      { action: 'drop_task', ids: ['T1', 'T4'] },
    ],
  ]);
  expect(call('archive_worker', { name: 'guide' }).ok).toBe(true);
  const archived = w.thread(id).length;
  expect(w.call(id, 'create_task', { title: 'late', content: 'late' }, session).ok).toBe(false);
  expect(w.thread(id)).toHaveLength(archived);
});

it('a current Worker who attempts a disabled Task write has a rejected write in the host Thread', async () => {
  const w = await seam();
  const id = w.create();
  w.say(id, 'go');
  await w.settle();
  expect(w.call(id, 'open_worker', { name: 'helper', message: 'go' }).ok).toBe(true);
  const sid = currentSession(w.db, id, 'helper')!.sessionId;
  expect(w.call(id, 'create_task', { title: 'one', content: 'work' }, sid).ok).toBe(false);
  expect(w.call(id, 'drop_task', { id: 'T1' }, sid).ok).toBe(false);
  expect(w.coordinators.tasks(id)).toEqual([]);
  expect(
    w
      .thread(id)
      .filter((e) => e.kind === 'worker.call')
      .map((e) => [e.rejected, e.content.tool]),
  ).toEqual([
    [true, 'create_task'],
    [true, 'drop_task'],
  ]);
});
