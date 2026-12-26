import { expect, it } from '@vibench/test-kit';
import { markArtifactsCleared } from '../src/store.ts';
import { pageOf, planPageOf, submitPage } from './support/pages.ts';
import { CWD, reviewWorld } from './support/reviews.ts';

it('requires kind except on pages and versions changes to it, even on retry', async () => {
  const t = await reviewWorld();
  const { w, id } = t;
  const call = (path: string, kind?: string) =>
    w.coordinators.callToolAsync({ coordinatorId: id, sessionId: t.session() }, 'submit_artifact', {
      path,
      title: path,
      kind,
    });
  t.device.write(CWD + 'a.md', 'one');
  expect(await call('a.md')).toMatchObject({ ok: false, reason: expect.stringMatching(/plan.*result.*other/) });
  for (const path of ['a.plan.json', 'a.acceptance.json']) {
    t.device.write(CWD + path, '{}');
    expect(await call(path, 'plan')).toMatchObject({ ok: false, reason: expect.stringMatching(/omit kind/i) });
  }
  for (const kind of ['plan', 'plan', 'result', 'other'] as const) await t.submit('a.md', { kind }, 'one');
  await t.submit('b.html', { kind: 'plan' });
  await t.submit('c.md', { kind: 'result' });
  t.asked(['A2-1', 'A3-1']);
  expect(t.notices().find((n) => n.event === 'review')?.payload).toMatchObject({ kind: null });
  expect(w.coordinators.artifacts(id).map((a) => [a.kind, a.version, a.unopened])).toEqual([
    ['plan', 1, false],
    ['result', 2, false],
    [null, 3, false],
    ['plan', 1, true],
    ['result', 1, true],
  ]);
});

it('only accepts the version of a plan page in this Coordinator', async () => {
  const t = await reviewWorld();
  await t.submit('mock.html', { kind: 'plan' });
  await submitPage(t, pageOf());
  // A3-1 exists in this very database, but only under a different Coordinator.
  const id = t.w.create();
  t.w.say(id, 'Start');
  await t.w.settle();
  expect(t.w.call(id, 'open_worker', { name: 'writer', message: 'Write plans.' }).ok).toBe(true);
  await t.w.settle();
  const sessionId = t.w.coordinators.worker(id, 'writer')!.sessions[0]!.sessionId;
  for (const path of ['one.plan.json', 'two.plan.json', 'three.plan.json']) {
    const call = await submitPage({ ...t, id }, planPageOf(), { path, sessionId });
    expect(call.ok).toBe(true);
  }
  for (const follows of ['A1-1', 'A2-1', 'A3-1', 'A900-1', 'A1', null, 1]) {
    expect(await submitPage(t, { ...pageOf(), follows })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/follows.*plan page/),
    });
  }
  expect(await submitPage(t, { ...planPageOf(), follows: 'A1-1' })).toMatchObject({ ok: false });
  expect(t.w.coordinators.artifacts(t.id)).toHaveLength(2);
});

it('shows whether the user approved that version or a later one, keeps links after cleanup, orders latest results by submission', async () => {
  const t = await reviewWorld();
  const { w, id } = t;
  const files = () => w.coordinators.artifacts(id);
  const read = (tool: string, args: unknown) => {
    const r = w.call(id, tool, args);
    return r.ok ? r.text : r.reason;
  };
  await submitPage(t, planPageOf());
  const result = { ...pageOf(), follows: 'A1-1' };
  expect(await submitPage(t, result)).toMatchObject({ ok: true });
  expect(read('list', { what: 'artifacts' })).toMatch(/A2-1.*result.*follows A1-1, not approved by the user/);
  t.asked(['A1-1']);
  t.lgtm('A1-1');
  expect(read('read', { id: 'A2-1' })).toContain('follows A1-1, approved by the user');
  expect(read('read', { id: 'A1-1' })).toContain('kind: plan');
  await submitPage(t, planPageOf(), { title: 'Next' });
  await submitPage(t, { ...result, follows: 'A1-2' }, { path: 'two.acceptance.json' });
  expect(files().at(-1)?.follows).toEqual({ artifact: 'A1-2', approved: false });
  t.asked(['A1-2']);
  t.lgtm('A1-2');
  await submitPage(t, result, { title: 'Updated' });
  await w.settle();
  while (t.router.unplayed().length) await t.answer();
  await t.reply('Implemented.', { inputs: [] });
  expect(t.router.unplayed()[0]!.text).toContain('follows A1-1, approved by the user');
  markArtifactsCleared(w.db, id, new Date(0).toISOString());
  expect(files().at(-1)?.follows).toEqual({ artifact: 'A1-1', approved: true });
  for (const a of files().filter((a) => a.n === 1)) expect(a.followedBy).toEqual(['A3-1', 'A2-2']);
});

it('stays approved whatever the plan comes to after: a newer version asked for, words on the same one, shelved', async () => {
  const t = await reviewWorld();
  const follows = (path: string) => t.w.coordinators.artifacts(t.id).find((a) => a.path.endsWith(path))!.follows;
  await submitPage(t, planPageOf());
  await submitPage(t, { ...pageOf(), follows: 'A1-1' }, { path: 'one.acceptance.json' });
  t.asked(['A1-1']);
  t.comment('A1-1');
  expect(follows('one.acceptance.json')).toEqual({ artifact: 'A1-1', approved: false });
  t.lgtm('A1-1');
  t.comment('A1-1', 'One more thing.');
  expect(t.state(1)!.state).toBe('comments');
  expect(follows('one.acceptance.json')).toEqual({ artifact: 'A1-1', approved: true });

  await submitPage(t, planPageOf(), { title: 'Next' });
  await submitPage(t, { ...pageOf(), follows: 'A1-2' }, { path: 'two.acceptance.json' });
  t.asked(['A1-2']);
  expect(t.state(1)!.state).toBe('waiting');
  expect(follows('one.acceptance.json')!.approved).toBe(true);
  // What was agreed to was the version before.
  expect(follows('two.acceptance.json')).toEqual({ artifact: 'A1-2', approved: false });
  t.shelve('A1-2');
  expect(follows('one.acceptance.json')!.approved).toBe(true);
});

it('counts no LGTM the user took back before it was sent', async () => {
  const t = await reviewWorld();
  await submitPage(t, planPageOf());
  await submitPage(t, { ...pageOf(), follows: 'A1-1' });
  t.asked(['A1-1']);
  const approved = () => t.w.coordinators.artifacts(t.id).at(-1)!.follows!.approved;
  const seq = t.lgtm('A1-1');
  expect(approved()).toBe(true);
  t.w.coordinators.cancelMessage(t.id, seq);
  expect(approved()).toBe(false);
});
