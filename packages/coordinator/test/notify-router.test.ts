import { configureAdvisor } from './support/advisor.ts';
import { expect, it } from '@vibench/test-kit';
import { updateCoordinator } from '../src/store.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { seam, type Seam } from './support/world.ts';

const tool = 'notify_router';
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const notify = (message: string) => ({
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/call',
  params: { name: tool, arguments: { message } },
});

async function start(w: Seam, id: string, name = 'builder') {
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  const role = name === 'guide' ? 'advisor' : undefined;
  expect(w.call(id, 'open_worker', { name, role, message: 'inspect', can_write_tasks: false }).ok).toBe(true);
  await w.turn(id);
  const sessionId = currentSession(w.db, id, name)!.sessionId;
  await w.started(id, { sessionId });
  return sessionId;
}

async function checkWorker(w: Seam, id: string, name: string, sessionId: string, enabled: boolean) {
  const tools = w.coordinators.toolsFor({ coordinatorId: id, sessionId });
  const path = { who: 'worker', name } as const;
  expect(await w.coordinators.mcp(id, path, sessionId, list)).toMatchObject({ result: { tools } });
  expect(tools.some((t) => t.name === tool)).toBe(enabled);
  expect(w.inputs(id, sessionId)[0]!.text.includes(tool)).toBe(false);
  const before = w.thread(id).length;
  const result = await w.coordinators.mcp(id, path, sessionId, notify('finding'));
  expect(result).toMatchObject({ result: { isError: !enabled } });
  expect(
    w
      .thread(id)
      .slice(before)
      .map((e) => e.kind),
  ).toEqual(enabled ? ['worker.message'] : []);
}

it('snapshots the default and explicit settings only on creation, and reads old rows without backfilling', async () => {
  const w = await seam();
  const fresh = w.create({ features: undefined });
  const read = { notify_router: false, worker_messages: true, quota_alerts: true };
  expect(w.coordinator(fresh).features).toEqual(read);
  const id = w.create({ features: { notify_router: false, worker_messages: true, other: 1 } });
  expect(w.coordinator(id).features).toEqual({ ...read, other: 1 });
  updateCoordinator(w.db, fresh, { features: {} });
  w.restart();
  await w.settle();
  expect(w.coordinators.get(fresh)?.features).toEqual(read);
  expect(w.coordinators.list().find((c) => c.id === fresh)?.features).toEqual(read);
  await checkWorker(w, fresh, 'builder', await start(w, fresh), false);
  expect(w.coordinator(fresh).features).toEqual({});
  await checkWorker(w, id, 'builder', await start(w, id), false);
  expect(w.coordinator(id).features).toEqual({ ...read, other: 1 });
});

it('keeps the advisor tool and instructions together across restart and replacement, even without Task writes', async () => {
  const w = await seam();
  for (const enabled of [false, true]) {
    const id = w.create({ features: { notify_router: enabled } });
    configureAdvisor(w, id);
    const first = await start(w, id, 'guide');
    w.restart();
    await w.settle();
    await checkWorker(w, id, 'guide', first, enabled);
    await w.turn(id, { sessionId: first });
    await w.tick(6000);
    w.coordinators.switchWorkerSession(id, 'guide', 'user-1');
    expect(w.coordinators.nextInputSwitch(id, 'guide')).toBe('requested');
    expect(w.call(id, 'message_worker', { name: 'guide', message: 'again' }).ok).toBe(true);
    await w.settle();
    const next = currentSession(w.db, id, 'guide')!.sessionId;
    expect(next).not.toBe(first);
    await w.started(id, { sessionId: next });
    await checkWorker(w, id, 'guide', next, enabled);
    const count = w.thread(id).length;
    expect(w.call(id, tool, { message: 'late' }, first).ok).toBe(false);
    expect(w.thread(id)).toHaveLength(count);
  }
});

it('rejects Router calls and blank messages, wakes immediately before the final reply', async () => {
  const w = await seam();
  const id = w.create({ features: { notify_router: true } });
  const sessionId = await start(w, id);
  expect(w.coordinators.routerTools().map((t) => t.name)).not.toContain(tool);
  expect(w.call(id, tool, { message: 'wrong caller' }).ok).toBe(false);
  const before = w.thread(id).length;
  expect(w.call(id, tool, { message: ' \t\n　' }, sessionId).ok).toBe(false);
  expect(w.thread(id)).toHaveLength(before);
  const changes: string[] = [];
  w.coordinators.onChange((changed) => changes.push(changed));
  const message = '  finding {{x}}\n$&\n';
  const result = w.call(id, tool, { message }, sessionId);
  if (!result.ok) throw new Error(result.reason);
  expect(w.coordinators.thread(id).slice(before)).toMatchObject([
    {
      kind: 'worker.message',
      from: 'builder',
      to: 'router',
      expects: 'act',
      links: ['builder'],
      sessionId,
      turn: 1,
      inBatch: null,
      byBatch: null,
      content: { text: message },
    },
  ]);
  await w.settle();
  expect(changes).toContain(id);
  await w.tick();
  const batch = w.batches(id)[1]!;
  expect(batch.text).not.toContain('final finding');
  await w.turn(id);
  await w.turn(id, { sessionId, reply: 'final finding' });
  expect(batch.text).toContain(message);
  expect(w.batches(id)[2]!.text).toContain('final finding');
  expect(
    w
      .thread(id)
      .slice(before)
      .map((e) => [e.kind, e.inBatch]),
  ).toEqual([
    ['worker.message', 2],
    ['router.turn_end', null],
    ['worker.turn_end', 3],
  ]);
  await expect([result.text, batch.text].join('\n\n')).toMatchFileSnapshot('./messages/notify-router.txt');
  await w.turn(id);
  w.restart();
  await w.settle();
  w.say(id, 'continue');
  await w.settle();
  expect(w.batches(id)).toHaveLength(4);
  expect(
    w
      .batches(id)
      .map((b) => b.text)
      .join('')
      .split(message),
  ).toHaveLength(2);
});

it('keeps a busy Router’s batch frozen, sends the message with the next user input and the reply separately', async () => {
  const w = await seam({ truncateLimit: 12 });
  const id = w.create({ features: { notify_router: true } });
  const sid = await start(w, id);
  w.say(id, 'now');
  await w.settle();
  const frozen = w.batches(id)[1]!;
  const message = 'abc'.repeat(50) + 'xyz';
  expect(w.call(id, tool, { message }, sid).ok).toBe(true);
  w.say(id, 'later');
  await w.settle();
  expect(w.batches(id)[1]!.text).toBe(frozen.text);
  expect(w.batches(id)).toHaveLength(2);
  await w.turn(id);
  const next = w.batches(id)[2]!.text;
  expect(next).toContain('later');
  expect(next).toMatch(/mid-turn.*kept working/i);
  expect(next).toContain('xyz');
  expect(next).not.toContain(message);
  expect(w.thread(id).find((e) => e.kind === 'worker.message')?.content).toEqual({ text: message });
  await w.turn(id);
  await w.turn(id, { sessionId: sid, reply: 'all done' });
  expect(w.batches(id)[3]!.text).toContain('all done');
  expect(w.batches(id)[3]!.text).not.toContain('worker.message');
});

it('retries the saved batch and leaves later notices for the next batch', async () => {
  const w = await seam();
  const id = w.create({ features: { notify_router: true } });
  const sid = await start(w, id);
  const send = (message: string) => expect(w.call(id, tool, { message }, sid).ok).toBe(true);
  send('first notice');
  w.say(id, 'wake');
  await w.settle();
  const saved = w.batches(id)[1]!.text;
  expect(saved).toContain('first notice');
  send('second notice');
  await w.turn(id, { end: 'error', errorText: 'API Error: 500' });
  w.retry(id);
  await w.settle();
  expect(w.attempts(id).at(-1)!.text.startsWith(saved)).toBe(true);
  expect(w.attempts(id).at(-1)!.text).not.toContain('second notice');
  await w.turn(id);
  expect(w.batches(id)).toHaveLength(3);
  await w.turn(id, { sessionId: sid, reply: 'finished' });
  expect(w.batches(id)[2]!.text).toContain('second notice');
  expect(w.batches(id)[2]!.text).not.toContain('first notice');
  expect(
    w
      .thread(id)
      .filter((e) => e.kind === 'worker.message')
      .map((e) => e.inBatch),
  ).toEqual([2, 3]);
});

it('wakes on reopen and refuses late calls', async () => {
  const w = await seam();
  const id = w.create({ features: { notify_router: true } });
  const sid = await start(w, id);
  expect(w.call(id, tool, { message: 'before end' }, sid).ok).toBe(true);
  w.coordinators.end(id);
  expect(w.call(id, tool, { message: 'too late' }, sid).ok).toBe(false);
  await w.settle();
  w.restart();
  await w.settle();
  w.coordinators.reopen(id);
  await w.settle();
  expect(w.batches(id)).toHaveLength(2);
  expect(w.batches(id)[1]!.text).toContain('before end');
  expect(
    w
      .thread(id)
      .filter((e) => e.kind === 'worker.message')
      .map((e) => e.inBatch),
  ).toEqual([2]);
});
