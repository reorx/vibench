import { configureAdvisor } from './support/advisor.ts';
import { expect, it } from '@vibench/test-kit';
import { currentSession } from '../src/workers/sessions.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam, scripted } from './support/world.ts';

it('rolls back a rejected notice and replays the successful call in the batch retry', async () => {
  const { w, id, call } = await start();
  w.client.exec("CREATE TRIGGER refuse_notice BEFORE INSERT ON crd_notices BEGIN SELECT RAISE(ABORT,'fault'); END");
  expect(call('ask_user', ask).ok).toBe(false);
  expect(w.coordinators.questions(id)).toEqual([]);
  w.client.exec('DROP TRIGGER refuse_notice');
  expect(call('ask_user', ask)).toEqual({ ok: true, text: 'Q1' });
  w.router.play({ end: { failed: 'turn_error', sawTurnEnd: true } });
  w.retry(id);
  await w.settle();
  expect(w.router.unplayed()[0]!.text).toMatch(/ask_user[\s\S]*Q1/);
  expect(w.client.prepare('select ref,occurrence,payload from crd_notices').all()).toEqual([
    {
      ref: 'Q1',
      occurrence: 1,
      payload: JSON.stringify({
        question: question.question,
        forWorker: null,
        askedEntry: w.coordinators.questions(id)[0]!.askedEntry,
        count: 1,
      }),
    },
  ]);
});

it('pins the most recent delivered Worker reply and only idle Workers wait for an answer', async () => {
  const router = new ScriptedRouter();
  const w = await seam({}, router);
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'go');
  await w.settle();
  const call = (tool: string, args: unknown) => w.call(id, tool, args, router.sent.at(-1)!.sessionId);
  call('open_worker', { name: 'maker', message: 'go' });
  const sessionId = currentSession(w.db, id, 'maker')!.sessionId;
  await w.settle();
  await w.started(id, { sessionId });
  expect(w.call(id, 'ask_user', ask, sessionId).ok).toBe(false);
  expect(call('ask_user', { ...ask, for_worker: 'maker' }).ok).toBe(true);
  expect(w.coordinators.worker(id, 'maker')!.state?.state).toBe('working');
  for (const role of [undefined, 'advisor']) {
    const worker = role ? 'guide' : 'maker';
    if (role) call('open_worker', { name: worker, role, message: 'review' });
    const sid = currentSession(w.db, id, worker)!.sessionId;
    expect(w.call(id, 'read', { id: 'Q1' }, sid)).toMatchObject({
      ok: true,
      text: expect.stringContaining('status: open'),
    });
    expect(w.call(id, 'cancel_question', { id: 'Q1', reason: 'no' }, sid).ok).toBe(false);
  }
  expect(w.call(id, 'read_status', {}, sessionId)).toMatchObject({ ok: true, text: expect.stringContaining('Q1') });
  await w.turn(id, { sessionId, reply: 'need a choice' });
  await w.tick(10000);
  const reply = w.thread(id).find((e) => e.kind === 'worker.turn_end')!;
  expect(w.coordinators.worker(id, 'maker')!.state).toMatchObject({ state: 'waiting_user', waitingFor: 'question' });
  call('ask_user', { ...ask, for_worker: 'maker' });
  expect(w.coordinators.questions(id)[1]!.links).toEqual(['maker']);
  router.play();
  await w.settle();
  call('ask_user', { ...ask, for_worker: 'maker' });
  expect(w.coordinators.questions(id)[2]!.links).toEqual(['maker', 'E:' + reply.seq]);
  // A batch input that was only queued cannot serve as evidence of delivery.
  router.inputDelivered = () => false;
  call('ask_user', { ...ask, for_worker: 'maker' });
  expect(w.coordinators.questions(id)[3]!.links).toEqual(['maker']);
  expect(call('list', { what: 'questions' })).toMatchObject({ text: expect.stringContaining('Q4') });
  expect(call('read', { id: 'Q3' })).toMatchObject({ text: expect.stringContaining('E:' + reply.seq) });
  for (const n of [1, 2, 3]) answer(w, id, n, { option: 'a', text: '  ' }, 'bob');
  expect(w.coordinators.worker(id, 'maker')!.state?.state).toBe('waiting_user');
  call('cancel_question', { id: 'Q4', reason: 'resolved' });
  expect(w.coordinators.worker(id, 'maker')!.state?.state).toBe('idle');
  const sentBeforeAnswer = w.inputs(id, sessionId).length;
  router.play();
  await w.settle();
  expect(router.unplayed()[0]!.text).toContain('Q1\nOption: a');
  expect(w.inputs(id, sessionId)).toHaveLength(sentBeforeAnswer);
  call('message_worker', { name: 'maker', message: 'The user chose a. Continue.' });
  await w.settle();
  expect(w.inputs(id, sessionId).at(-1)!.text).toContain('The user chose a. Continue.');
  await w.turn(id, { sessionId, reply: 'finished' });
  await w.tick(10000);
  call('ask_user', { ...ask, for_worker: 'maker' });
  expect(call('archive_worker', { name: 'maker' })).toMatchObject({ ok: true, text: expect.stringContaining('Q5') });
  expect(w.coordinators.worker(id, 'maker')!.state?.state).not.toBe('waiting_user');
  expect(w.coordinators.questions(id).at(-1)!.status).toBe('open');
});
const question = {
  question: 'Which?',
  impact: 'Implementation waits.',
  options: [{ name: 'a' }, { name: 'b' }],
  recommend: 'a',
};
const ask = { questions: [question] };
it('lets every Worker find and read the user’s choice and group note without exposing other groups', async () => {
  const w = await seam();
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  expect(w.call(id, 'ask_user', { questions: [question, { ...question, question: 'When?' }] }).ok).toBe(true);
  expect(w.call(id, 'ask_user', ask).ok).toBe(true);
  const group = (n: number) => w.coordinators.question(id, n)!.askedEntry;
  w.coordinators.answerGroup(id, group(3), [], 'alice', 'Unrelated note');
  w.coordinators.answerGroup(id, group(1), [{ n: 1, option: 'b', text: '  now ' }], 'alice', '  Keep both.\n');
  for (const [name, role] of [
    ['maker', 'execute'],
    ['guide', 'advisor'],
  ] as const) {
    expect(w.call(id, 'open_worker', { name, role, message: 'check' }).ok).toBe(true);
    const session = currentSession(w.db, id, name)!.sessionId;
    const read = (n: number) => w.call(id, 'read', { id: 'Q' + n }, session);
    const before = w.thread(id).length;
    expect(w.call(id, 'list', { what: 'questions' }, session)).toMatchObject({
      ok: true,
      text: expect.stringMatching(/Q1.*answered.*Which\?[\s\S]*Q2.*skipped.*When\?/),
    });
    const result = read(1);
    if (!result.ok) throw new Error(result.reason);
    expect(result.text).toContain('question: Which?');
    expect(result.text).toContain('options: ' + JSON.stringify(question.options));
    expect(result.text).toContain('answer: {"option":"b","text":"  now "}');
    expect(result.text).toContain('groupNote:   Keep both.\n');
    expect(result.text).not.toContain('Unrelated note');
    expect(read(2)).toMatchObject({ ok: true, text: expect.stringContaining('groupNote:   Keep both.\n') });
    expect(read(4).ok).toBe(false);
    expect(w.thread(id)).toHaveLength(before);
  }
});
function answer(
  w: Pick<Awaited<ReturnType<typeof seam>>, 'coordinators'>,
  id: string,
  n: number,
  input: { option?: string; text?: string },
  by: string,
) {
  return w.coordinators.answerGroup(id, w.coordinators.question(id, n)!.askedEntry, [{ n, ...input }], by);
}
async function start() {
  const w = await scripted();
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  const caller = w.router.unplayed()[0]!;
  const call = (tool: string, args: unknown) => w.coordinators.callTool(caller, tool, args);
  return { w, id, call };
}
it('commits a linked Question and one notice, and sends the exact answer to the Router', async () => {
  const { w, id, call } = await start();
  expect(call('ask_user', ask)).toEqual({ ok: true, text: 'Q1' });
  const askedEntry = w.thread(id).at(-1)!.seq;
  expect(w.coordinators.questions(id)[0]).toMatchObject({ n: 1, askedEntry, links: [], status: 'open' });
  expect(w.thread(id).at(-1)!.links).toEqual(['Q1']);
  const foreign = w.create();
  w.say(foreign, 'go');
  await w.settle();
  const stranger = w.router.sent.find((sent) => sent.coordinatorId === foreign)!;
  for (const [tool, args] of [
    ['record_decision', { chose: 'later', why: 'x', links: ['Q1'] }],
    ['open_flag', { title: 'x', impact: 'x', blocking: false, links: ['Q1'] }],
  ] as const)
    expect(w.coordinators.callTool(stranger, tool, args).ok).toBe(false);
  const text = '  abc\n'.repeat(2000);
  const seq = answer(w, id, 1, { option: 'b', text }, 'alice');
  expect(w.coordinators.entry(id, seq)).toMatchObject({
    kind: 'user.answer',
    links: ['Q1'],
    to: 'router',
    content: { answers: [{ n: 1, text, option: 'b' }] },
  });
  expect(w.coordinators.questions(id)[0]).toMatchObject({ answeredBy: 'alice', status: 'answered' });
  expect(call('cancel_question', { id: 'Q1', reason: 'late' }).ok).toBe(false);
  expect(() => answer(w, id, 1, { text }, 'bob')).toThrow();
  expect(call('read', { id: 'E:' + seq })).toMatchObject({ text: expect.stringContaining('Q1\nOption: b\n' + text) });
  expect(call('list', { what: 'entries' })).toMatchObject({ text: expect.stringContaining('Q1 · b · abc') });
  w.router.play();
  await w.settle();
  expect(w.router.sent.at(-1)!.text).toContain('Q1\nOption: b\n' + text);
});
it('records a Decision from the user’s own words with the Questions beside them, and refuses one that only repeats an answer', async () => {
  const { w, id, call } = await start();
  const answered = (n: number, input: { option?: string; text?: string }, note?: string) => {
    expect(call('ask_user', ask).ok).toBe(true);
    const group = w.coordinators.question(id, n)!.askedEntry;
    return 'E:' + w.coordinators.answerGroup(id, group, [{ n, ...input }], 'alice', note);
  };
  const chosen = answered(1, { option: 'b' });
  const typed = answered(2, { text: 'Neither. Use Stripe from now on.' });
  const noted = answered(3, { option: 'a' }, 'From now on, write the docs in English.');
  const said = 'E:' + w.say(id, 'Use Stripe from now on.');
  const record = (links: string[]) => call('record_decision', { chose: 'Stripe', why: 'The user said so.', links });

  const refused: [links: string[], answers: string][] = [
    [['Q1'], 'Q1'],
    [[chosen], chosen],
    [['Q1', chosen], `Q1, ${chosen}`],
    [[typed], typed],
    [['Q2', typed], `Q2, ${typed}`],
    // The note is on the answer entry: the Question alone does not show it.
    [['Q3'], 'Q3'],
  ];
  for (const [links, answers] of refused)
    expect(record(links)).toMatchObject({ ok: false, reason: expect.stringContaining(`(${answers})`) });
  expect(w.coordinators.decisions(id)).toEqual([]);

  const recorded = [['Q1', said], ['Q3', noted], [noted], [chosen, noted], ['Q1', 'D1'], [chosen, 'D1'], []];
  for (const links of recorded) expect(record(links)).toMatchObject({ ok: true });
  expect(w.coordinators.decisions(id).map((decision) => decision.links)).toEqual(recorded);
});
it('lists what the user answered, whether with a group note, and the Decisions linked with each Question', async () => {
  const w = await seam();
  const id = w.create();
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  const text = (tool: string, args: unknown) => {
    const result = w.call(id, tool, args);
    if (!result.ok) throw new Error(result.reason);
    return result.text;
  };
  const askAll = (...titles: string[]) =>
    text('ask_user', { questions: titles.map((t) => ({ ...question, question: t })) });
  const answerGroup = (n: number, answers: { n: number; option?: string; text?: string }[], note?: string) =>
    'E:' + w.coordinators.answerGroup(id, w.coordinators.question(id, n)!.askedEntry, answers, 'alice', note);
  const long = 'x'.repeat(200);
  askAll('Chosen?', 'Written?', 'Both?', 'Skipped?');
  askAll('No note?', 'Long?');
  askAll('Cancelled?');
  askAll('Open?');
  const noted = answerGroup(
    1,
    [
      { n: 1, option: 'b' },
      { n: 2, text: '  Neither.\nUse Stripe.' },
      { n: 3, option: 'a', text: 'Only in the app. Not on the web.' },
    ],
    'From now on, write the docs in English.',
  );
  answerGroup(5, [
    { n: 5, option: 'a' },
    { n: 6, text: long },
  ]);
  text('cancel_question', { id: 'Q7', reason: 'resolved' });
  const said = 'E:' + w.say(id, 'Not Stripe after all.');
  const record = (links: string[]) => text('record_decision', { chose: 'c', why: 'w', links });
  record(['Q1', 'Q4', noted]);
  record(['Q1', 'Q7', 'Q8', said]);
  record([said]);

  const listed = text('list', { what: 'questions' });
  expect(listed.split('\n')).toEqual([
    'Q1 answered · Chosen? · answer: b · with a note · see D1, D2',
    'Q2 answered · Written? · answer: Neither. · with a note',
    'Q3 answered · Both? · answer: a · Only in the app. · with a note',
    'Q4 skipped · Skipped? · with a note · see D1',
    'Q5 answered · No note? · answer: a',
    `Q6 answered · Long? · answer: ${'x'.repeat(159)}…`,
    'Q7 cancelled · Cancelled?',
    'Q8 open · Open?',
  ]);
  expect(text('read', { id: 'Q1' })).toMatch(/^groupNote: From now on.*\ndecisions: \["D1","D2"\]$/m);
  expect(text('read', { id: 'Q8' })).toContain('decisions: ["D2"]');
  for (const ref of ['Q2', 'Q5']) expect(text('read', { id: ref })).not.toContain('decisions');
  // The Status names the open ones only, as before.
  expect(text('read_status', {}).match(/^.*Q\d.* · .*\?.*$/gm)).toEqual(['Q8 open · Open?']);

  text('open_worker', { name: 'maker', message: 'go' });
  const session = currentSession(w.db, id, 'maker')!.sessionId;
  expect(w.call(id, 'list', { what: 'questions' }, session)).toEqual({ ok: true, text: listed });
  w.coordinators.cancelQuestions(id, w.coordinators.question(id, 8)!.askedEntry, [8], '  Resolved already.');
  expect(text('list', { what: 'questions' })).toContain('Q8 cancelled by user · Open?');
  expect(text('read', { id: 'Q8' })).toContain('cancelledBy: user');
  expect(text('read', { id: 'Q8' })).toContain('Resolved already.');
});
it('rejects invalid questions and answers, preserves open cards through end and records cancellation once', async () => {
  const { w, id, call } = await start();
  for (const patch of [
    { question: ' ' },
    { impact: '' },
    { options: [{ name: 'a' }] },
    { options: [{ name: 'a' }, { name: 'a' }] },
    { recommend: 'c' },
  ])
    expect(call('ask_user', { questions: [{ ...question, ...patch }] }).ok).toBe(false);
  expect(call('ask_user', { ...ask, for_worker: 'absent' }).ok).toBe(false);
  expect(call('ask_user', ask).ok).toBe(true);
  for (const input of [{}, { text: ' ' }, { option: 'c', text: 'x' }])
    expect(() => answer(w, id, 1, input, 'bob')).toThrow();
  w.coordinators.end(id);
  expect(() => answer(w, id, 1, { option: 'a' }, 'bob')).toThrow(/ended/);
  w.coordinators.reopen(id);
  await w.settle();
  const caller = w.router.sent.at(-1)!;
  expect(w.coordinators.callTool(caller, 'cancel_question', { id: 'Q1', reason: 'resolved' }).ok).toBe(true);
  expect(w.coordinators.questions(id)[0]).toMatchObject({
    status: 'cancelled',
    cancelledBy: 'router',
    cancelReason: 'resolved',
  });
  expect(() => answer(w, id, 1, { option: 'a' }, 'bob')).toThrow();
  expect(w.thread(id).filter((e) => e.kind === 'user.answer')).toEqual([]);
});
