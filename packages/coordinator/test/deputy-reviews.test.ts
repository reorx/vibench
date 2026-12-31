import { expect, it } from '@vibench/test-kit';
import { CATALOG, question } from './support/deputy.ts';
import { item, planPageOf, submitPage } from './support/pages.ts';
import { reviewWorld } from './support/reviews.ts';

it('starts a plan with only reserved choices left to ask, with no second judgement or approval', async () => {
  const t = await reviewWorld({ task: true, agentCatalog: () => CATALOG });
  const { id, w } = t;
  const api = w.coordinators;
  const page = planPageOf(
    ...['Pay', 'Changes D1', 'Release'].map((title, i) =>
      item('C' + (i + 2), 'needs_user', { title, note: 'Check this.' }),
    ),
  );
  expect(await submitPage(t, page)).toMatchObject({ ok: true });
  const file = 'A1-1';
  t.asked([file]);
  expect(t.state(1)?.deputy).toBeNull();
  api.setAutopilot(id, { level: 'mid' });
  expect(t.state(1)?.deputy?.state).toBe('looking');
  const sessionId = api.worker(id, 'deputy')!.sessions[0]!.sessionId;
  await w.started(id, { sessionId });
  await w.settle();
  expect(w.inputs(id, sessionId).at(-1)!.text).toContain('review_file');
  const review = (choices: object[]) =>
    api.callTool({ coordinatorId: id, sessionId }, 'review_file', { id: file, choices });
  expect(review([{ item: 'C1', touches: 'live' }]).ok).toBe(false);
  const choices = [
    { item: 'C2', touches: 'yours' },
    { item: 'C3', touches: 'yours' },
    { item: 'C4', touches: 'live' },
  ];
  expect(review(choices).ok).toBe(true);
  expect(t.state(1)).toMatchObject({
    state: 'waiting',
    started: expect.any(String),
    deputy: { state: 'done', choices },
  });
  expect(t.thread().filter((r) => r.content.event === 'file_reviewed')).toMatchObject([
    { expects: 'act', content: { id: file, leave: choices } },
  ]);
  expect(
    w.call(id, 'ask_user', {
      questions: choices.map(({ item }, i) => ({ ...question(i + 1), from_review: { id: file, item } })),
    }).ok,
  ).toBe(true);
  expect(api.questions(id).map((q) => q.deputy?.state)).toEqual(['left', 'left', 'left']);
  api.setAutopilot(id, { level: 'high' });
  expect(api.questions(id).map((q) => q.deputy?.state)).toEqual(['left', 'left', 'decided']);
  expect(w.inputs(id, sessionId)).toHaveLength(1);
  t.lgtm(file);
  review([]);
  expect(t.state(1)?.state).toBe('lgtm');
  expect(t.thread().filter((r) => r.content.event === 'file_reviewed')).toHaveLength(1);
});

it('batches plans only, starts every new version once and honors a user verdict before delivery', async () => {
  const t = await reviewWorld({ task: true, agentCatalog: () => CATALOG });
  const { w, id } = t,
    api = w.coordinators;
  api.setAutopilot(id, { level: 'mid' });
  const submit = () => t.submit('a.md', { kind: 'plan' });
  const a = await submit(),
    b = await t.submit('b.html', { kind: 'plan' }),
    c = await t.submit('c.md', { kind: 'result' });
  expect(t.request([a, b, c])).toMatchObject({ ok: true, text: expect.stringContaining('file_reviewed') });
  expect(t.state(3)?.deputy).toBeNull();
  t.asked([a]);
  const sessionId = api.worker(id, 'deputy')!.sessions[0]!.sessionId;
  await w.started(id, { sessionId });
  await w.settle();
  expect(w.inputs(id, sessionId)).toHaveLength(1);
  const done = (ref: string) =>
    expect(api.callTool({ coordinatorId: id, sessionId }, 'review_file', { id: ref, choices: [] }).ok).toBe(true);
  t.lgtm(b);
  done(b);
  done(a);
  expect(t.state(2)?.state).toBe('lgtm');
  expect(t.state(1)?.started).toBeTruthy();
  const second = await submit();
  expect(t.state(1)).toMatchObject({ started: null, deputy: { state: 'looking', version: 2 } });
  done(a);
  done(second);
  t.asked([second]);
  done(second);
  expect(t.state(1)?.started).toBeNull();
  expect(
    t
      .thread()
      .filter((e) => e.content.event === 'file_reviewed')
      .map((e) => e.content.id),
  ).toEqual([a, second]);
});

for (const failure of ['no model', 'timeout', 'error'])
  it('starts without approval after ' + failure, async () => {
    let available = true;
    const t = await reviewWorld({
      task: true,
      deputyJudgeMs: 1000,
      agentCatalog: () => (available ? CATALOG : { claude: false, codex: false, agy: false }),
    });
    const { w, id } = t,
      api = w.coordinators;
    api.setAutopilot(id, { level: 'mid' });
    const file = await t.submit('a.md', { kind: 'plan' });
    available = failure !== 'no model';
    t.asked([file]);
    if (failure === 'timeout') await w.tick(1000);
    if (failure === 'error') {
      const sessionId = api.worker(id, 'deputy')!.sessions[0]!.sessionId;
      await w.started(id, { sessionId });
      await w.settle();
      await w.turn(id, { sessionId, reply: '', end: 'error' });
      await w.tick(3000);
    }
    expect(t.state(1)).toMatchObject({ state: 'waiting', started: expect.any(String), deputy: { state: 'failed' } });
    const events = t.thread().filter((e) => e.content.event === 'file_reviewed');
    expect(events).toMatchObject([{ expects: 'act', content: { id: file, leave: [], failed: true } }]);
    expect(w.call(id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:' + events[0]!.seq }).ok).toBe(
      false,
    );
  });

it('uses the current level for a pending review and reports only work started during rest', async () => {
  const t = await reviewWorld({ task: true, agentCatalog: () => CATALOG, questionRemindMs: 60000 });
  const { w, id } = t,
    api = w.coordinators;
  api.setAutopilotDay(
    [
      { from: '10:00', rest: 'high' },
      { from: '11:00', rest: null },
    ],
    api.autopilotSettings().day,
  );
  api.setAutopilot(id, { level: 'mid', minutes: 30 });
  const page = planPageOf(
    item('C2', 'needs_user', { title: 'Deploy', note: 'Check this.' }),
    item('C3', 'needs_user', { title: 'Buy', note: 'Check this.' }),
  );
  expect(await submitPage(t, page)).toMatchObject({ ok: true });
  expect(w.call(id, 'set_task_status', { id: 'T1', status: 'submitted' }).ok).toBe(true);
  const file = 'A1-1';
  t.asked([file]);
  const sessionId = api.worker(id, 'deputy')!.sessions[0]!.sessionId;
  await w.started(id, { sessionId });
  await w.settle();
  api.setAutopilot(id, { follow: true });
  const choices = [
    { item: 'C2', touches: 'live' },
    { item: 'C3', touches: 'yours' },
  ];
  expect(api.callTool({ coordinatorId: id, sessionId }, 'review_file', { id: file, choices }).ok).toBe(true);
  expect(t.thread().find((e) => e.content.event === 'file_reviewed')?.content.leave).toEqual([choices[1]!]);
  expect(api.tasks(id)[0]?.status).toBe('submitted');
  await t.answer();
  await t.answer();
  await w.tick(60 * 60000);
  expect(t.notices().filter((e) => e.event === 'question_reminder')).toEqual([]);
  expect(t.thread().filter((e) => e.content.event === 'autopilot_report')).toMatchObject([
    { content: { started: [file], taken: [] } },
  ]);
  expect(t.router.sent.at(-1)?.text).toContain('Started: A1-1 (C3');
});
