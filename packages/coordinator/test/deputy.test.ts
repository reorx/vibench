import { configureAdvisor } from './support/advisor.ts';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { AUTOPILOT_ON, DEPUTY_LOOKS, deputySystemPrompt } from '@vibench/prompts';
import { CoordinatorsError } from '../src/index.ts';
import { crdEntries, crdQuestions, crdWorkers } from '../src/schema.ts';
import { recommendedRate } from '../src/components/deputy.ts';
import { insertQuestion, insertWorker } from '../src/store.ts';
import { changeFacts } from './support/facts.ts';
import { deputyWorld, type DeputyWorld, MIN, question, SETTLE } from './support/deputy.ts';

// Autopilot (kb/plans/2026-12-24-autopilot/deputy.md): the deputy as a Worker, what it is sent, what its judgements
// become, and turning it on and off. The rules by themselves are in deputy.property.test.ts, the user's answers to a
// group it looks at in question-groups.test.ts.

const JUDGING = ['open', null, 'judging'];
const LEFT = ['open', null, 'left'];
const TAKEN = ['answered', 'deputy', 'decided'];
const PLAIN = ['open', null, null];

function refusal(run: () => unknown): CoordinatorsError {
  try {
    run();
  } catch (error) {
    if (error instanceof CoordinatorsError) return error;
    throw error;
  }
  throw new Error('it was not refused');
}

/** Its session is lost on the device. undelivered: the inputs it did not get, all of them unless said. */
async function lose(t: DeputyWorld, undelivered?: string[]) {
  const lost = t.session();
  const inputs = undelivered ?? t.w.inputs(t.id, lost).map(({ inputId }) => inputId);
  const gone = { dead: true, status: 'ended', working: false, recovering: false } as const;
  changeFacts(t.w.host.sessions!, (_, id) => (id === lost ? gone : {}));
  await t.w.inject(lost, 'recovery_failed', {
    at: t.w.clock.now().toISOString(),
    ...{ reason: 'start_failed', retryable: false, inputs },
    error: { code: 'device_store_lost', message: 'gone' },
  });
}

describe('a Question asked with autopilot on', () => {
  it('goes to a deputy that only reads; the user is not told yet and the Router is told who looks', async () => {
    const t = await deputyWorld();
    expect(t.rows()).toEqual([]);
    const text = await t.ask(2);
    expect(text).toBe(`Q1, Q2. ${DEPUTY_LOOKS}`);
    expect(t.states()).toEqual([JUDGING, JUDGING]);
    expect(t.told()).toEqual([]);
    expect(t.only()).toMatchObject({
      ...{ name: 'deputy', role: 'deputy', status: 'active', cwd: '/work/app' },
      ...{ agent: 'claude', provider: 'subscription', model: 'claude-opus-5-6', effort: 'high' },
      ...{ readOnly: true, fullContext: true, canWriteTasks: false, independentCheck: false },
    });
    const start = t.start();
    expect(start).toMatchObject({
      systemPrompt: deputySystemPrompt(75),
      ...{ builtinTools: 'read_bash', loadSettings: true, interactive: false, mcpStrict: true },
    });
    expect(start.systemAppend).toBeUndefined();
    expect(start.mcpServers).toHaveLength(1);
    expect(start.mcpServers![0]).toMatchObject({
      url: expect.stringContaining(`/mcp/${t.id}/worker?name=deputy&role=deputy`),
      required: true,
    });
    await t.up();
    const [first] = t.inputs();
    expect(first).toMatch(/^This brief is the Coordinator's data as it is now/);
    expect(first).toContain('Start');
    // The Router's brief, but the reader is not the Router.
    expect(first).toContain('ROUTER is the Router');
    expect(first).not.toContain('is you');
    const asked = first!.slice(first!.indexOf('## Questions to judge now'));
    expect(asked).toContain('### Q1\nQuestion 1?\nImpact: Part 1 waits.');
    expect(asked).toContain('### Q2');
    expect(asked).toContain('Recommended: a');
    // Its input is the program's, shown as such.
    const [input] = t.w.inputs(t.id, t.session());
    expect(t.w.sessions.input(t.session(), input!.inputId)?.origin).toBe('coordinator_questions');
  });

  it('is taken when it is sure enough, and the rest is left to the user with why: one record, one notice', async () => {
    const t = await deputyWorld();
    await t.ask(3);
    const result = await t.look([
      { id: 'Q1', why: 'A colour, as they chose before.', sure: 88 },
      { id: 'Q2', why: 'Both read well.', sure: 55 },
      { id: 'Q3', why: 'It goes public.', touches: 'yours', sure: 95 },
    ]);
    expect(result).toEqual({ ok: true, text: 'Q1 decided. Q2 and Q3 left to the user.' });
    expect(t.states()).toEqual([TAKEN, LEFT, LEFT]);
    const [record, ...more] = t.records('question_decided');
    expect(more).toEqual([]);
    const group = t.questions()[0]!.askedEntry;
    expect(record).toMatchObject({
      ...{ from: 'system', to: 'router', expects: 'act', links: ['Q1', 'Q2', 'Q3'] },
      content: {
        event: 'question_decided',
        group,
        decided: [{ n: 1, option: 'a', why: 'A colour, as they chose before.', sure: 88 }],
        left: [2, 3],
      },
    });
    expect(t.questions().map(({ answer, deputy }) => [answer, deputy])).toEqual([
      [
        { option: 'a' },
        { state: 'decided', touches: 'easy', why: 'A colour, as they chose before.', sure: 88, entry: record!.seq },
      ],
      [null, { state: 'left', touches: 'easy', why: 'Both read well.', sure: 55 }],
      [null, { state: 'left', touches: 'yours', why: 'It goes public.', sure: 95 }],
    ]);
    expect(t.told()).toEqual([['Question 2?', 2]]);
    const sent = (await t.answer()).join('\n');
    expect(sent).toContain("The deputy took the recommended option in the user's place.");
    expect(sent).toContain('Q1\nOption: a\nWhy: A colour, as they chose before. (88% sure)');
    expect(sent).toContain('Left to the user: Q2, Q3.');
    // The turn itself is only the user's to see.
    const turn = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!;
    expect(turn).toMatchObject({ from: 'deputy', to: null, expects: null, content: { deputy: true } });
    expect(sent).not.toContain('worker.turn_end');
  });

  it('is told of once it is over, not when it was asked; nothing for the user when all are taken', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.begin();
    await t.w.tick(2 * MIN);
    await t.look([{ id: 'Q1', touches: 'yours' }]);
    const [notice] = t.questionNotices();
    const asked = Date.parse(t.questions()[0]!.createdAt);
    expect(Date.parse(notice!.createdAt) - asked).toBeGreaterThanOrEqual(2 * MIN);
    await t.ask(2);
    await t.look([{ id: 'Q2' }, { id: 'Q3' }]);
    expect(t.told()).toEqual([['Question 1?', 1]]);
  });

  it('the reminder of waiting Questions leaves out those it looks at', async () => {
    const t = await deputyWorld({ questionRemindMs: 10 * MIN, deputyJudgeMs: 500 * MIN });
    const reminders = () => t.notices().filter(({ event }) => event === 'question_reminder');
    await t.ask(2);
    await t.begin();
    await t.w.tick(11 * MIN);
    expect(reminders()).toEqual([]);
    await t.look([{ id: 'Q2', touches: 'yours' }]);
    expect(t.states()).toEqual([LEFT, LEFT]);
    await t.ask(1);
    await t.begin();
    await t.w.tick(11 * MIN);
    expect(reminders()).toMatchObject([{ payload: { question: 'Question 1?', count: 2 } }]);
  });

  it('with none taken the record is not for the Router', async () => {
    const t = await deputyWorld();
    await t.ask(2);
    const before = t.router.sent.length;
    await t.look([
      { id: 'Q1', touches: 'yours' },
      { id: 'Q2', sure: 69 },
    ]);
    expect(t.records('question_decided')).toMatchObject([
      { to: null, expects: null, content: { decided: [], left: [1, 2] } },
    ]);
    expect(t.router.sent).toHaveLength(before);
    expect(t.told()).toEqual([['Question 1?', 2]]);
  });

  it('judged in two calls: each tells of its own, the user once both are in', async () => {
    const t = await deputyWorld();
    await t.ask(2);
    await t.begin();
    expect(t.judge([{ id: 'Q1', touches: 'yours' }])).toMatchObject({ ok: true, text: 'Q1 left to the user.' });
    expect(t.states()).toEqual([LEFT, JUDGING]);
    expect(t.told()).toEqual([]);
    expect(t.judge([{ id: 'Q2' }])).toMatchObject({ ok: true, text: 'Q2 decided.' });
    expect(t.told()).toEqual([['Question 1?', 1]]);
    await t.finish();
    expect(t.states()).toEqual([LEFT, TAKEN]);
  });

  it('a long reason is cut; a judgement of another form changes nothing', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.begin();
    for (const wrong of [{ sure: 101 }, { sure: 70.5 }, { why: '  ' }, { id: '1' }])
      expect(t.judge([{ id: 'Q1', ...wrong }])).toMatchObject({ ok: false });
    expect(t.states()).toEqual([JUDGING]);
    t.judge([{ id: 'Q1', why: '理'.repeat(200) }]);
    expect(t.questions()[0]!.deputy).toMatchObject({ state: 'decided', why: '理'.repeat(120) });
  });

  it('the Router’s own words for a Worker’s Question go the same way', async () => {
    const t = await deputyWorld();
    t.did('open_worker', { name: 'builder', message: 'Build it.' });
    await t.w.settle();
    const builder = t.w.coordinators.worker(t.id, 'builder')!.sessions[0]!.sessionId;
    await t.w.started(t.id, { sessionId: builder });
    const proposed = t.w.call(t.id, 'propose_questions', { questions: [question(1)] }, builder);
    expect(proposed).toMatchObject({ ok: true });
    expect(t.states()).toEqual([['proposed', null, null]]);
    expect(t.rows()).toEqual([]);
    expect(t.did('ask_user', { release: ['Q1'] })).toBe(`Q1. ${DEPUTY_LOOKS}`);
    await t.w.settle();
    expect(t.states()).toEqual([JUDGING]);
    await t.up();
    expect(t.inputs()[0]).toContain('Asked for: @builder');
    await t.look([{ id: 'Q1' }]);
    expect(t.states()).toEqual([TAKEN]);
  });
});

describe('a Question the user or time settles first', () => {
  it('the user’s answer stands, whatever the deputy says of it later', async () => {
    const t = await deputyWorld();
    await t.ask(3);
    await t.begin();
    const group = t.questions()[0]!.askedEntry;
    t.w.coordinators.answerGroup(t.id, group, [{ n: 1, option: 'b' }], 'user-1', undefined, true);
    t.did('cancel_question', { id: 'Q2', reason: 'Not needed.' });
    expect(t.judge([{ id: 'Q1' }, { id: 'Q2' }, { id: 'Q3' }, { id: 'Q9' }])).toEqual({
      ok: true,
      text: 'Q3 decided. Q1 unchanged: the user answered it. Q2 unchanged: it was cancelled. Q9 unchanged: there is no such Question.',
    });
    expect(t.questions()[0]).toMatchObject({ answer: { option: 'b' }, answeredBy: 'user-1' });
    expect(t.states()[2]).toEqual(TAKEN);
    expect(t.judge([{ id: 'Q3', touches: 'yours' }])).toEqual({
      ok: true,
      text: 'Q3 unchanged: you took it already.',
    });
    expect(t.told()).toEqual([]);
  });

  it('five minutes without a judgement: the user’s, for ever', async () => {
    const t = await deputyWorld();
    await t.ask(2);
    await t.begin();
    await t.w.tick(5 * MIN - 1);
    expect(t.states()).toEqual([JUDGING, JUDGING]);
    await t.w.tick(1);
    expect(t.states()).toEqual([LEFT, LEFT]);
    expect(t.questions()[0]!.deputy).toEqual({ state: 'left', why: null, sure: null });
    expect(t.told()).toEqual([['Question 1?', 2]]);
    expect(t.records('question_decided')).toEqual([]);
    expect(t.judge([{ id: 'Q1' }])).toEqual({ ok: true, text: 'Q1 unchanged: it is already left to the user.' });
    for (let hour = 0; hour < 12; hour++) await t.w.tick(60 * MIN);
    expect(t.states()).toEqual([LEFT, LEFT]);
    // The original manual window ended at 13:00. Turn it on again for the next question.
    t.set({ level: 'low' });
    await t.finish();
    await t.ask(1);
    expect(t.states()[2]).toEqual(JUDGING);
  });

  it('a turn that ends without a judgement leaves them at once, one with something still to read does not', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.begin();
    const [first] = t.w.inputs(t.id, t.session());
    await t.ask(1);
    await t.w.turn(t.id, { sessionId: t.session(), inputs: [first!.inputId], reply: 'Not sure.' });
    await t.w.tick(SETTLE);
    expect(t.states()).toEqual([JUDGING, JUDGING]);
    await t.finish('Still not.');
    expect(t.states()).toEqual([LEFT, LEFT]);
    expect(t.told()).toEqual([
      ['Question 1?', 1],
      ['Question 2?', 1],
    ]);
  });

  it('no model to run on: the user’s at once, and the Router is not told that anyone looks', async () => {
    const t = await deputyWorld();
    t.catalog.now = { claude: false, codex: false, agy: false };
    expect(await t.ask(2)).toBe('Q1, Q2');
    expect(t.states()).toEqual([LEFT, LEFT]);
    expect(t.told()).toEqual([['Question 1?', 2]]);
    expect(t.rows()).toEqual([]);
  });

  it('no model any more: what it is asked next is the user’s at once, and so is what its lost session had', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.begin();
    const before = t.catalog.now;
    t.catalog.now = { claude: false, codex: false, agy: false };
    expect(await t.ask(1)).toBe('Q2');
    expect(t.states()).toEqual([JUDGING, LEFT]);
    const changed: string[] = [];
    t.w.coordinators.onChange((id) => changed.push(id));
    await lose(t);
    expect(t.states()).toEqual([LEFT, LEFT]);
    expect(t.sessions()).toHaveLength(1);
    // What waits for the user is read again, and they are told.
    expect(changed).toContain(t.id);
    t.catalog.now = before;
    await t.ask(1);
    expect(t.sessions()).toHaveLength(2);
    expect(t.states()[2]).toEqual(JUDGING);
  });
});

describe('what the deputy is sent later', () => {
  it('what the user said and what was decided since, and the new Questions, in the same session', async () => {
    const t = await deputyWorld();
    await t.ask(2);
    await t.look([{ id: 'Q1' }, { id: 'Q2', touches: 'yours' }]);
    const group = t.questions()[0]!.askedEntry;
    t.w.say(t.id, 'Keep the page quiet.');
    t.did('record_decision', { chose: 'No animation', why: 'They want it quiet.' });
    t.w.coordinators.answerGroup(t.id, group, [{ n: 1, option: 'b' }], 'user-1', undefined, true);
    t.w.coordinators.setGuidelines(t.id, ['Ask before a new colour.'], []);
    await t.ask(1);
    expect(t.sessions()).toHaveLength(1);
    const inputs = t.inputs();
    expect(inputs).toHaveLength(2);
    const next = inputs[1]!;
    expect(next).toMatch(/^## What the user said and what was decided since, oldest first/);
    expect(next).toContain('Keep the page quiet.');
    expect(next).toContain('No animation');
    expect(next).toContain('Question 1?');
    expect(next).toContain('The deputy had taken: a');
    expect(next).toContain('The guidelines changed.');
    expect(next).toContain('1. Ask before a new colour.');
    expect(next).toContain('### Q3');
    expect(next).not.toContain('### Q1');
    expect(next).not.toContain('Start');
    // Nothing happened since: only the Questions.
    await t.look([{ id: 'Q3' }]);
    await t.ask(1);
    expect(t.inputs()[2]).toMatch(/^## Questions to judge now/);
  });

  it('a session that is lost: a new one gets a brief with what still waits for it', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.begin();
    await lose(t);
    expect(t.sessions()).toHaveLength(2);
    expect(t.states()).toEqual([JUDGING]);
    await t.up();
    const [again] = t.inputs();
    expect(again).toContain("This brief is the Coordinator's data as it is now");
    expect(again).toContain('### Q1');
    // The Router hears nothing of its sessions.
    expect(t.records('session_switched')).toEqual([]);
    expect(t.logged()).toEqual([]);
    await t.look([{ id: 'Q1' }]);
    expect(t.states()).toEqual([TAKEN]);
    // With nothing for it to look at, a lost session is left until there is.
    await lose(t, []);
    expect(t.sessions()).toHaveLength(2);
    await t.ask(1);
    expect(t.sessions()).toHaveLength(3);
    expect(t.states()[1]).toEqual(JUDGING);
  });
});

describe('the user talks with the deputy', () => {
  it('only it is told; its reply is the user’s, and the Router sees neither', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.look([{ id: 'Q1', touches: 'yours' }]);
    await t.answer();
    const seq = t.speak('Why did you leave it?');
    await t.w.settle();
    expect(t.inputs().at(-1)).toBe('Why did you leave it?');
    const entry = t.w.thread(t.id).find((e) => e.seq === seq)!;
    expect(entry).toMatchObject({ to: 'deputy', expects: null, content: { via: 'session' } });
    expect(t.deputy()).toMatchObject({ takenOverAt: null, takeoverAsked: false });
    const before = t.router.sent.length;
    await t.finish('It goes public.');
    expect(t.router.sent).toHaveLength(before);
    const turn = t.w.thread(t.id).at(-1)!;
    expect(turn).toMatchObject({ kind: 'worker.turn_end', expects: null, links: ['deputy', 'E:' + seq] });
    expect(t.notices().at(-1)).toMatchObject({ event: 'reply', payload: { why: 'worker', worker: 'deputy' } });
    const listed = JSON.stringify([t.did('list', { what: 'entries' }), t.did('read_status', {})]);
    expect(listed).not.toContain('Why did you leave it?');
    expect(listed).not.toContain('It goes public.');
  });

  it('it is not taken over, archived, interrupted or brought back by hand, and @deputy is the Router’s', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.begin();
    const api = t.w.coordinators;
    for (const run of [
      () => api.takeOver(t.id, 'deputy'),
      () => api.archiveWorker(t.id, 'deputy'),
      () => api.interruptWorker(t.id, 'deputy'),
      () => api.say(t.id, 'Hello', { to: 'deputy' }),
    ])
      expect(refusal(run).code).toBe('not_allowed');
    expect(api.workerViews(t.id).find(({ worker }) => worker.name === 'deputy')!.worker.interruptible).toBe(false);
    const seq = api.say(t.id, '@deputy take them all');
    expect(t.w.thread(t.id).find((e) => e.seq === seq)).toMatchObject({ to: 'router' });
    t.set({ level: 'off' });
    expect(refusal(() => t.speak('Come back', { reactivate: true }))).toMatchObject({ refusal: 'worker_archived' });
    expect(t.deputy()!.status).toBe('archived');
  });
});

describe('the deputy and the others', () => {
  it('has the reads and answer_questions, which nobody else has', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    const names = (sessionId: string) =>
      t.w.coordinators.toolsFor({ coordinatorId: t.id, sessionId }).map(({ name }) => name);
    expect(names(t.session()).toSorted()).toEqual([
      'answer_questions',
      'list',
      'read',
      'read_status',
      'review_file',
      'search',
    ]);
    configureAdvisor(t.w, t.id);
    t.did('open_worker', { name: 'guide', role: 'advisor', message: 'Stand by.' });
    const guide = t.w.coordinators.worker(t.id, 'guide')!.sessions[0]!.sessionId;
    expect(names(guide)).not.toContain('answer_questions');
    expect(t.w.coordinators.routerTools().map(({ name }) => name)).not.toContain('answer_questions');
    expect(t.judge([{ id: 'Q1' }], guide)).toMatchObject({ ok: false });
    expect(t.w.call(t.id, 'record_decision', { chose: 'a', why: 'b' }, t.session())).toMatchObject({ ok: false });
    expect(t.states()).toEqual([JUDGING]);
  });

  it('is nowhere for the Router: not in its lists, not to message, archive or ask for', async () => {
    const t = await deputyWorld();
    t.did('open_worker', { name: 'builder', message: 'Build it.' });
    await t.ask(1);
    expect(t.did('list', { what: 'workers', archived: true })).not.toContain('deputy');
    expect(t.did('read_status', {})).not.toContain('@deputy');
    expect(t.call('read', { id: 'deputy' })).toMatchObject({ ok: false });
    for (const [tool, args] of [
      ['message_worker', { name: 'deputy', message: 'Look at this.' }],
      ['interrupt_worker', { name: 'deputy' }],
      ['archive_worker', { name: 'deputy' }],
      ['ask_user', { questions: [question(2)], for_worker: 'deputy' }],
    ] as const)
      expect(t.call(tool, args)).toMatchObject({ ok: false, reason: expect.stringContaining('The deputy answers') });
    const builder = t.w.coordinators.worker(t.id, 'builder')!.sessions[0]!.sessionId;
    const peer = t.w.call(t.id, 'message_worker', { name: 'deputy', message: 'Hi' }, builder);
    expect(peer).toMatchObject({ ok: false });
    expect(t.w.coordinators.workers(t.id).map(({ name }) => name)).toEqual(['builder']);
    expect(t.w.coordinators.workerCounts([t.id]).get(t.id)).toMatchObject({ active: 1 });
    expect(t.w.coordinators.workerViews(t.id).map(({ worker }) => worker.name)).toEqual(['builder', 'deputy']);
    expect(t.w.coordinators.workReport(t.id)!.workers.map(({ name }) => name)).toEqual(['builder']);
    await t.up();
    expect(t.inputs()).toHaveLength(1);
  });

  it('the name is kept for it; a Worker that has it already keeps it and stays addressable', async () => {
    const t = await deputyWorld({ off: true });
    expect(t.call('open_worker', { name: 'deputy', message: 'Hi' })).toMatchObject({ ok: false });
    t.did('open_worker', { name: 'helper', message: 'Hi' });
    const row = t.w.db
      .select()
      .from(crdWorkers)
      .where(and(eq(crdWorkers.coordinatorId, t.id), eq(crdWorkers.name, 'helper')))
      .get()!;
    // From before the name was kept.
    insertWorker(t.w.db, { ...row, name: 'deputy' });
    t.set({ level: 'low' });
    await t.w.settle();
    await t.ask(1);
    expect(t.only().name).toBe('deputy-2');
    expect(t.states()).toEqual([JUDGING]);
    expect(t.did('list', { what: 'workers' })).toContain('deputy');
    expect(t.did('list', { what: 'workers' })).not.toContain('deputy-2');
  });

  it('what it took can be quoted as its own, but is no answer of the user', async () => {
    const t = await deputyWorld();
    t.did('create_task', { title: 'Page', content: 'Build it.' });
    t.did('open_worker', { name: 'builder', message: 'Build it.', task: 'T1' });
    await t.w.settle();
    await t.ask(1);
    await t.look([{ id: 'Q1', why: 'As before.' }]);
    const record = 'E:' + t.records('question_decided')[0]!.seq;
    t.did('message_worker', { name: 'builder', message: 'Go on.', quote: [record] });
    await t.w.settle();
    const builder = t.w.coordinators.worker(t.id, 'builder')!.sessions[0]!.sessionId;
    await t.w.started(t.id, { sessionId: builder });
    const quoted = t.w.inputs(t.id, builder).at(-1)!.text;
    expect(quoted).toContain(`Deputy, in the user's place (${record})`);
    expect(quoted).toContain('Question 1?');
    expect(t.call('record_decision', { chose: 'a', why: 'It was taken.', links: [record] })).toMatchObject({
      ok: false,
    });
    const approve = t.call('set_task_status', { id: 'T1', status: 'done', approval_entry: record });
    expect(approve).toMatchObject({ ok: false });
    // One that took nothing is not there to quote.
    await t.ask(1);
    await t.look([{ id: 'Q2', touches: 'yours' }]);
    const none = 'E:' + t.records('question_decided')[1]!.seq;
    expect(t.call('message_worker', { name: 'builder', message: 'And?', quote: [none] })).toMatchObject({ ok: false });
    expect(t.call('read', { id: none })).toMatchObject({ ok: false });
  });

  it('the clocks of the Workers do not look at it', async () => {
    const t = await deputyWorld({ idleRemindMs: MIN, stallSilentMs: MIN, stallTurnMs: MIN, deputyJudgeMs: 500 * MIN });
    await t.ask(1);
    await t.begin();
    for (let i = 0; i < 5; i++) await t.w.tick(2 * MIN);
    t.judge([{ id: 'Q1', touches: 'yours' }]);
    await t.finish();
    for (let i = 0; i < 5; i++) await t.w.tick(2 * MIN);
    const events = t.w.thread(t.id).flatMap((e) => (e.kind === 'system.event' ? [e.content.event] : []));
    expect(events).toEqual(['autopilot_switched', 'question_decided']);
  });
});

describe('turning autopilot on and off', () => {
  it('on: the Router is told, and what waits already goes to the deputy; what it leaves is not told twice', async () => {
    const t = await deputyWorld({ off: true });
    await t.ask(2);
    expect(t.states()).toEqual([PLAIN, PLAIN]);
    expect(t.told()).toEqual([['Question 1?', 2]]);
    const [notice] = t.questionNotices();
    const check = () => t.w.coordinators.notices.check(t.id, notice!.id, t.w.clock.now());
    t.w.clock.advance(MIN);
    expect(check()).toBe('live');
    t.set({ level: 'low' });
    await t.w.settle();
    expect(check()).toBe('judging');
    const [record] = t.records('autopilot_switched');
    expect(record).toMatchObject({ to: 'router', expects: 'act', content: { level: 'low', by: 'user' } });
    expect((await t.answer()).join()).toContain(AUTOPILOT_ON);
    expect(t.states()).toEqual([JUDGING, JUDGING]);
    await t.up();
    expect(t.inputs()[0]).toContain('### Q2');
    await t.look([{ id: 'Q1' }, { id: 'Q2', touches: 'yours' }]);
    expect(t.states()).toEqual([TAKEN, LEFT]);
    expect(t.told()).toEqual([['Question 2?', 1]]);
    t.w.clock.advance(MIN);
    expect(check()).toBe('live');
  });

  it('on, and it cannot be sent to: what waits stays the user’s, at once', async () => {
    const t = await deputyWorld();
    await t.ask(2);
    await t.begin();
    // Its process fails right after a turn, the record of which is still on the way: nothing can be sent to it for now.
    t.w.hold();
    await t.w.turn(t.id, { sessionId: t.session(), reply: '' });
    t.w.device.fail(t.session());
    await t.w.settle();
    t.set({ level: 'off' });
    expect(t.states()).toEqual([PLAIN, PLAIN]);
    t.set({ level: 'low' });
    expect(t.logged()).toEqual(['the deputy could not be asked: its Questions are left to the user']);
    expect(t.states()).toEqual([LEFT, LEFT]);
    expect(t.told()).toEqual([['Question 1?', 2]]);
    expect(t.w.coordinator(t.id).autopilotLevel).toBe('low');
  });

  describe('a notice of a group not sent yet when it is turned on', () => {
    /** Three Questions asked without autopilot, a minute before it is turned on. */
    async function unsent() {
      const t = await deputyWorld({ off: true });
      await t.ask(3);
      t.w.clock.advance(MIN);
      const { id } = t.questionNotices()[0]!;
      const check = () => t.w.coordinators.notices.check(t.id, id, t.w.clock.now());
      expect(check()).toBe('live');
      t.set({ level: 'low' });
      await t.w.settle();
      await t.answer();
      await t.begin();
      expect(check()).toBe('judging');
      t.w.clock.advance(MIN);
      const now = t.w.clock.now().toISOString();
      const settle = (as: 'delivered' | 'seen') => t.w.coordinators.notices.settle(t.id, id, as, t.w.clock.now());
      return { t, id, now, check, settle };
    }
    const asked = (n: number, count: number, at: string) => ({
      ...{ ref: `Q${n}`, createdAt: at, settledAt: null },
      payload: { question: `Question ${n}?`, count },
    });

    it('says what the deputy left, from when it was through', async () => {
      const { t, id, now, check } = await unsent();
      t.judge([{ id: 'Q1' }, { id: 'Q2', touches: 'yours' }, { id: 'Q3', touches: 'yours' }]);
      expect(t.questionNotices()).toMatchObject([{ id, ...asked(2, 2, now) }]);
      // As one just asked: the user, who was here a moment ago, has their time to see it.
      expect(check()).toBe('hold');
      t.w.clock.advance(MIN);
      expect(check()).toBe('live');
    });

    it('also when the first of the group is one of them', async () => {
      const { t, id, now } = await unsent();
      t.judge([{ id: 'Q1', touches: 'yours' }, { id: 'Q2' }, { id: 'Q3' }]);
      expect(t.questionNotices()).toMatchObject([{ id, ...asked(1, 1, now) }]);
    });

    it('waits for the last judgement of the group, or for autopilot to be turned off', async () => {
      const { t, id, now, check } = await unsent();
      t.judge([{ id: 'Q1' }, { id: 'Q2', touches: 'yours' }]);
      expect(check()).toBe('judging');
      t.set({ level: 'off' });
      expect(t.questionNotices()).toMatchObject([{ id, ...asked(2, 2, now) }]);
      expect(check()).toBe('hold');
    });

    it('is not sent when the deputy took them all', async () => {
      const { t, check } = await unsent();
      t.judge([{ id: 'Q1' }, { id: 'Q2' }, { id: 'Q3' }]);
      expect(t.questionNotices()).toHaveLength(1);
      expect(check()).toBe('obsolete');
    });

    it('stays as it is once it was sent or seen, and there is no other', async () => {
      for (const as of ['delivered', 'seen'] as const) {
        const { t, settle } = await unsent();
        settle(as);
        const before = t.questionNotices();
        t.judge([{ id: 'Q1' }, { id: 'Q2', touches: 'yours' }, { id: 'Q3', touches: 'yours' }]);
        expect(t.questionNotices()).toEqual(before);
      }
    });
  });

  it('off: what it looks at is an ordinary Question again and the user is told; what it took stays', async () => {
    const t = await deputyWorld();
    await t.ask(2);
    await t.look([{ id: 'Q1' }, { id: 'Q2', touches: 'yours' }]);
    await t.ask(1);
    t.w.clock.advance(MIN);
    t.set({ level: 'off' });
    await t.w.settle();
    expect(t.states()).toEqual([TAKEN, LEFT, PLAIN]);
    expect(t.told()).toEqual([
      ['Question 2?', 1],
      ['Question 3?', 1],
    ]);
    expect(t.notices().at(-1)!.createdAt).toBe(t.w.clock.now().toISOString());
    expect(t.records('autopilot_switched').at(-1)).toMatchObject({
      ...{ to: 'router', expects: 'info', content: { level: 'off', by: 'schedule' } },
    });
    expect(t.deputy()!.status).toBe('archived');
    expect(t.judge([{ id: 'Q3' }])).toMatchObject({ ok: false });
    expect(await t.ask(1)).toBe('Q4');
    expect(t.states()[3]).toEqual(PLAIN);
    // Still the user's to change.
    const group = t.questions()[0]!.askedEntry;
    t.w.coordinators.answerGroup(t.id, group, [{ n: 1, option: 'b' }], 'user-1', undefined, true);
    expect(t.states()[0]).toEqual(['answered', 'user-1', 'decided']);
  });

  it('on again: the same deputy in the same session, with a new one only for another model', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.look([{ id: 'Q1', touches: 'yours' }]);
    t.set({ level: 'off' });
    t.set({ level: 'low' });
    expect(t.deputy()!.status).toBe('archived');
    await t.ask(1);
    expect(t.only().status).toBe('active');
    expect(t.sessions()).toHaveLength(1);
    // Left once, it stays the user's.
    expect(t.states()).toEqual([LEFT, JUDGING]);
    await t.look([{ id: 'Q2' }]);
    t.set({ level: 'off' });
    t.catalog.now = { claude: { 'claude-opus-5-7': ['high'] }, codex: false, agy: false };
    t.set({ level: 'low' });
    await t.ask(1);
    expect(t.only()).toMatchObject({ status: 'active', model: 'claude-opus-5-7' });
    expect(t.sessions()).toHaveLength(2);
    expect(t.start()).toMatchObject({ model: 'claude-opus-5-7', systemPrompt: deputySystemPrompt(75) });
    expect(t.states()[2]).toEqual(JUDGING);
  });

  it('runs on the models set for it, from its next session on', async () => {
    const t = await deputyWorld();
    const caller = { coordinatorId: t.id, sessionId: t.w.routerSessions(t.id).at(-1)!.sessionId };
    const patch = (args: object) => t.w.coordinators.callToolAsync(caller, 'set_preference', args);
    expect(await patch({ deputy: { models: ['nothing-of-the-kind', 'opus:medium'] } })).toMatchObject({ ok: true });
    await t.ask(1);
    expect(t.only()).toMatchObject({ model: 'claude-opus-5-6', effort: 'medium' });
    expect(await patch({ roles: [{ name: 'deputy', description: 'Mine.' }] })).toMatchObject({ ok: false });
  });

  it('does not fall back from Opus without an explicit deputy list', async () => {
    const t = await deputyWorld({
      off: true,
      agentCatalog: () => ({
        claude: { 'claude-fable-5-2': ['high'] },
        agy: { 'gemini-4-neon': ['high'] },
        codex: false,
      }),
    });
    expect(refusal(() => t.set({ level: 'high' }))).toMatchObject({ refusal: 'deputy_unavailable' });
    expect(t.records('autopilot_switched')).toEqual([]);
    const caller = { coordinatorId: t.id, sessionId: t.w.routerSessions(t.id).at(-1)!.sessionId };
    expect(
      await t.w.coordinators.callToolAsync(caller, 'set_preference', {
        deputy: { models: ['opus:high', 'fable:high'] },
      }),
    ).toMatchObject({ ok: true });
    t.set({ level: 'high' });
    await t.ask(1);
    expect(t.only()).toMatchObject({ model: 'claude-fable-5-2', effort: 'high' });
  });

  it('without a model it cannot be turned on, and nothing changes', async () => {
    const t = await deputyWorld({ off: true, agentCatalog: () => ({ claude: false, codex: false, agy: false }) });
    expect(refusal(() => t.set({ level: 'low' }))).toMatchObject({
      ...{ code: 'not_allowed', refusal: 'deputy_unavailable' },
    });
    expect(t.w.coordinator(t.id)).toMatchObject({ autopilotLevel: 'off', autopilotManual: null });
    expect(t.records('autopilot_switched')).toEqual([]);
  });

  it('the end turns it off first; a reopen leaves it off', async () => {
    const t = await deputyWorld();
    await t.ask(2);
    await t.begin();
    t.judge([{ id: 'Q1' }]);
    t.w.coordinators.end(t.id);
    const events = t.w.thread(t.id).flatMap((e) => (e.kind === 'system.event' ? [e.content.event] : []));
    expect(events.slice(-2)).toEqual(['autopilot_switched', 'coordinator_ended']);
    expect(t.records('autopilot_switched').at(-1)!.content).toMatchObject({ level: 'off', by: 'system' });
    expect(t.states()).toEqual([TAKEN, PLAIN]);
    expect(t.deputy()!.status).toBe('archived');
    t.w.coordinators.reopen(t.id);
    await t.w.settle();
    expect(t.w.coordinator(t.id).autopilotLevel).toBe('off');
    expect(t.states()).toEqual([TAKEN, PLAIN]);
    expect(await t.ask(1)).toBe('Q3');
  });

  it('a restart in the middle of a look changes nothing', async () => {
    const t = await deputyWorld();
    await t.ask(1);
    await t.begin();
    t.w.restart();
    await t.w.settle();
    expect(t.states()).toEqual([JUDGING]);
    expect(t.judge([{ id: 'Q1' }])).toMatchObject({ ok: true, text: 'Q1 decided.' });
    expect(t.states()).toEqual([TAKEN]);
  });

  it('another Coordinator is not touched', async () => {
    const t = await deputyWorld();
    t.w.say(t.other, 'Start');
    await t.w.settle();
    expect(t.w.call(t.other, 'ask_user', { questions: [question(1)] })).toEqual({ ok: true, text: 'Q1' });
    expect(t.w.coordinators.questions(t.other)).toMatchObject([{ status: 'open', deputy: null }]);
    expect(t.rows()).toEqual([]);
  });
});

it('how often the recommended option is taken: of the user’s own answers, once there are 50', async () => {
  const t = await deputyWorld({ off: true });
  await t.ask(1);
  const asked = t.w.db.select().from(crdQuestions).where(eq(crdQuestions.coordinatorId, t.id)).get()!;
  expect(asked.recommend).toBe('a');
  let n = 1;
  const had = (times: number, answeredBy: string, answer: { option?: string; text?: string } | null) => {
    const status = answer ? ('answered' as const) : ('skipped' as const);
    for (let i = 0; i < times; i++) insertQuestion(t.w.db, { ...asked, n: ++n, status, answeredBy, answer });
  };
  const rate = () => t.w.db.transaction((tx) => recommendedRate(tx, 'user-1'));
  had(30, 'user-1', { option: 'a' });
  had(5, 'user-1', { option: 'a', text: 'And soon.' });
  had(10, 'user-1', { option: 'b' });
  had(4, 'user-1', { text: 'Neither.' });
  // None of these is an answer of theirs.
  had(20, 'deputy', { option: 'a' });
  had(20, 'user-2', { option: 'b' });
  had(5, 'user-1', null);
  expect(rate()).toBe(75);
  had(1, 'user-1', { option: 'b' });
  expect(rate()).toBe(70);
  had(1, 'user-1', { text: 'Neither.' });
  expect(rate()).toBe(69);
});

it('its failures do not count against it: after many the next Question still goes to it', async () => {
  const t: DeputyWorld = await deputyWorld();
  for (let n = 0; n < 5; n++) {
    await t.ask(1);
    await t.begin();
    t.w.device.fail(t.session());
    await t.w.settle();
    await t.w.tick(SETTLE);
    expect(t.states()[n]).toEqual(LEFT);
  }
  const events = t.w.db.select().from(crdEntries).where(eq(crdEntries.coordinatorId, t.id)).all();
  expect(events.filter((e) => e.expects === 'act' && e.links.includes('deputy'))).toEqual([]);
  await t.ask(1);
  expect(t.states().at(-1)).toEqual(JUDGING);
});
