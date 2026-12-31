import { configureAdvisor } from './support/advisor.ts';
import { expect, it } from '@vibench/test-kit';
import { seam } from './support/world.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { currentSession } from '../src/workers/sessions.ts';
it('public reads expose the board; worker calls are off the Router’s lists, there by their number once they wrote', async () => {
  const router = new ScriptedRouter();
  const w = await seam({}, router);
  const id = w.create();
  w.say(id, 'plan');
  await w.settle();
  const caller = router.unplayed()[0]!;
  const call = (name: string, args: unknown) => w.coordinators.callTool(caller, name, args);
  expect(w.coordinators.tasks(id)).toEqual([]);
  call('open_worker', { name: 'guide', role: 'plan', message: 'plan' });
  const sid = currentSession(w.db, id, 'guide')!.sessionId;
  expect(w.call(id, 'create_task', { title: 'one', content: 'body' }, sid).ok).toBe(true);
  const n = w.thread(id).at(-1)!.seq;
  expect(call('read', { id: 'E:' + n })).toMatchObject({ ok: true, text: expect.stringContaining('"title":"one"') });
  // A refused one wrote nothing that could be read anywhere else.
  expect(w.call(id, 'create_task', { title: 'two', content: 'body', parent: 'T9' }, sid).ok).toBe(false);
  const refused = w.thread(id).at(-1)!;
  expect(refused).toMatchObject({ kind: 'worker.call', rejected: true });
  for (const [tool, args] of [
    ['read', { id: 'E:' + refused.seq }],
    ['list', { what: 'entries', around: 'E:' + refused.seq }],
  ] as const)
    expect(call(tool, args).ok).toBe(false);
  for (const [tool, args] of [
    ['read_status', {}],
    ['list', { what: 'entries' }],
  ] as const)
    expect(call(tool, args)).toMatchObject({ ok: true, text: expect.not.stringContaining('worker.call') });
  expect(w.call(id, 'read_status', {}, sid)).toMatchObject({
    ok: true,
    text: expect.not.stringContaining('Recent entries'),
  });
  expect(w.coordinators.ownerOfSession(sid)).toMatchObject({ coordinatorId: id, who: 'guide' });
});
it('ordinary Workers read whole public records, while Router replies and Task bodies use its limit', async () => {
  const router = new ScriptedRouter();
  const w = await seam({ truncateLimit: 30 }, router);
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'start');
  await w.settle();
  const caller = router.unplayed()[0]!;
  const call = (tool: string, args: unknown) => w.coordinators.callTool(caller, tool, args);
  const text = 'FULL💭'.repeat(40);
  call('create_task', { title: 'Build', content: text });
  call('record_decision', { chose: 'use SQLite', why: 'atomic updates' });
  call('open_flag', { title: 'Review', impact: 'waiting', blocking: true, state: 'in review', links: ['T1'] });
  for (const [name, role] of [
    ['guide', 'advisor'],
    ['maker', undefined],
  ]) {
    call('open_worker', { name, role, message: 'go', task: 'T1', model: 'custom' });
    await w.settle();
    const sid = currentSession(w.db, id, name!)!.sessionId;
    await w.started(id, { sessionId: sid });
  }
  const sid = currentSession(w.db, id, 'maker')!.sessionId,
    guide = currentSession(w.db, id, 'guide')!.sessionId;
  const status = w.call(id, 'read_status', {}, sid);
  if (!status.ok) throw new Error(status.reason);
  await expect(status.text).toMatchFileSnapshot('./messages/worker-board.txt');
  const read = (key: string, session = sid) => w.call(id, 'read', { id: key }, session);
  for (const [key, parts] of [
    ['D1', ['use SQLite', 'atomic updates']],
    ['guide', ['claude', 'custom']],
    ['F1', ['waiting', 'blocking: true', 'in review']],
    ['T1', [text]],
  ] as const) {
    const out = read(key);
    expect(out.ok).toBe(true);
    if (out.ok) for (const part of parts) expect(out.text).toContain(part);
  }
  expect(call('read', { id: 'T1' })).toMatchObject({ text: expect.stringContaining('chars omitted') });
  expect(call('update_flag', { id: 'F1', status: 'closed' }).ok).toBe(true);
  expect(call('update_flag', { id: 'F1', state: 'later' }).ok).toBe(false);
  const before = w.inputs(id, sid);
  router.play({ end: { replied: 'ready' } }, caller);
  await w.settle();
  const batches = w.batches(id).length;
  w.say(id, 'user follow-up');
  await w.settle();
  expect(w.inputs(id, sid)).toEqual(before);
  expect(w.batches(id)).toHaveLength(batches + 1);
  router.play({ end: { replied: 'received' } }, router.unplayed()[0]!);
  await w.turn(id, { sessionId: sid, reply: text });
  await w.settle();
  const entry = w.thread(id).find((e) => e.kind === 'worker.turn_end' && e.from === 'maker')!;
  expect(entry.content.reply).toBe(text);
  expect(entry.links).toContain('E:' + w.thread(id).find((e) => e.inputSession === sid)!.seq);
  const record = call('read', { id: 'E:' + entry.seq });
  expect(record).toMatchObject({ text: expect.stringContaining('chars omitted') });
  if (!record.ok) throw new Error(record.reason);
  expect(w.batches(id).at(-1)!.text).toContain(record.text.split('\ncontent:\n')[1]);
  expect(read('E:' + entry.seq, guide)).toMatchObject({ text: expect.stringContaining(text) });
  expect(read('E:' + entry.seq).ok).toBe(false);
  router.play({ end: { replied: 'reviewed work' } }, router.unplayed()[0]!);
  await w.turn(id, { sessionId: guide, reply: text });
  await w.settle();
  expect(w.batches(id).at(-1)!.text).toContain(text);
  const advisor = w.thread(id).find((e) => e.kind === 'worker.turn_end' && e.from === 'guide')!;
  expect(call('read', { id: 'E:' + advisor.seq })).toMatchObject({ text: expect.stringContaining(text) });
  expect(call('read_status', {})).toMatchObject({ text: expect.stringContaining('unknown') });
});
