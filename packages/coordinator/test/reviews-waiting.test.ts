import { describe, expect, it } from '@vibench/test-kit';
import { entryText } from '../src/composer/batch.ts';
import { claude } from '@vibench/sessions/testing';
import type { OverviewCard } from '../src/types.ts';
import { NAME, SETTLE } from './support/direct.ts';
import { reviewWorld } from './support/reviews.ts';

// A file waiting for the user counts wherever an open Question does, and a shelved one nowhere
// (artifact-review.md「逻辑变动」): the Worker's state, the quiet and idle clocks, the notices, the board,
// the recap and the Overview.

const MIN = 60_000;
const REMIND = 10 * MIN;
const QUIET = 8 * MIN;
const question = { question: 'Which?', impact: 'It waits.', options: [{ name: 'a' }, { name: 'b' }], recommend: 'a' };

describe('who has the ball', () => {
  it('the Worker that submitted it waits for the user, then is idle from what they did', async () => {
    const { w, id, submit, asked, comment, shelve, state, worker, records } = await reviewWorld({
      idleRemindMs: 5 * MIN,
    });
    await submit('a.md');
    await w.tick(SETTLE);
    expect(worker().state).toMatchObject({ state: 'idle' });
    asked(['A1-1']);
    expect(worker().state).toMatchObject({ state: 'waiting_user', waitingFor: 'review', since: state(1)!.at });
    await w.tick(20 * MIN);
    expect(records('worker_idle')).toEqual([]);
    shelve('A1-1');
    expect(worker().state).toMatchObject({ state: 'idle' });
    await w.tick(5 * MIN);
    expect(records('worker_idle')).toEqual([]);
    await w.tick(1);
    expect(records('worker_idle')).toMatchObject([{ content: { since: state(1)!.at } }]);
    // A Question for the Worker comes first: the user answers it to go on.
    asked(['A1-1']);
    expect(w.call(id, 'ask_user', { questions: [question], for_worker: NAME }).ok).toBe(true);
    expect(worker().state).toMatchObject({ waitingFor: 'question', since: state(1)!.at });
    comment('A1-1');
    expect(worker().state).toMatchObject({ waitingFor: 'question' });
  });

  it('the Worker of the version the user will see is the one that waits', async () => {
    const { w, id, submit, asked } = await reviewWorld();
    await submit('a.md');
    expect(w.call(id, 'open_worker', { name: 'other', message: 'Go on.' }).ok).toBe(true);
    await w.settle();
    const { sessionId } = w.coordinators.worker(id, 'other')!.sessions[0]!;
    await w.started(id, { sessionId });
    asked(['A1-1']);
    const states = () => w.coordinators.workers(id).map((row) => row.state?.state);
    expect(states()).toEqual(['waiting_user', 'working']);
    await submit('a.md', {}, 'other text', sessionId);
    w.device.emitAll(sessionId, claude.turn({ inputs: [w.inputs(id, sessionId)[0]!.inputId], reply: 'Done.' }));
    await w.settle();
    await w.tick(SETTLE);
    expect(states()).toEqual(['idle', 'waiting_user']);
  });

  it('the Worker that submitted it archived: the file still waits, and nobody wakes the Router for it', async () => {
    const { w, id, submit, asked, lgtm, records, answer, worker } = await reviewWorld({ quietMs: QUIET });
    await submit('a.md');
    asked(['A1-1']);
    expect(w.call(id, 'create_task', { title: 'Build it', content: 'Once a.md is approved.' }).ok).toBe(true);
    expect(w.call(id, 'archive_worker', { name: worker().name }).ok).toBe(true);
    for (let i = 0; i < 5; i++) await w.tick(QUIET);
    expect(records('quiet')).toEqual([]);
    lgtm('A1-1');
    await w.settle();
    await answer();
    await w.tick(0);
    await w.tick(QUIET);
    expect(records('quiet')).toHaveLength(1);
  });

  it('nothing moves while a file waits: the Router is not woken; shelved, it is woken once, naming the file', async () => {
    const t = await reviewWorld({ quietMs: QUIET, task: true });
    const { w, submit, asked, shelve, lgtm, records, answer, router } = t;
    await submit('a.md');
    asked(['A1-1']);
    for (let i = 0; i < 10; i++) await w.tick(QUIET);
    expect(records('quiet')).toEqual([]);
    shelve('A1-1');
    await w.tick(0);
    await w.tick(QUIET);
    expect(records('quiet')).toMatchObject([{ content: { count: 1, shelved: [{ id: 'A1-1', task: 'T1' }] } }]);
    expect(entryText(records('quiet')[0]!)).toContain('Shelved by the user: A1-1 (T1).');
    expect(router.unplayed()[0]!.text).toContain('the user shelved A1-1');
    await answer();
    for (let i = 0; i < 20; i++) await w.tick(24 * 60 * MIN);
    expect(records('quiet')).toHaveLength(1);
    // Once the user deals with it the clock runs as before.
    lgtm('A1-1');
    await w.settle();
    await answer();
    await w.tick(0);
    await w.tick(QUIET);
    await answer();
    await w.tick(0);
    await w.tick(2 * QUIET);
    expect(records('quiet').map((e) => [e.content.count, e.content.shelved])).toEqual([
      [1, [{ id: 'A1-1', task: 'T1' }]],
      [1, undefined],
      [2, undefined],
    ]);
  });
});

describe('the notices', () => {
  const kinds = (t: Awaited<ReturnType<typeof reviewWorld>>) => t.notices().map((n) => [n.event, n.ref, n.occurrence]);

  it('the request is told by its own notice, not by the reply that ends the turn, and no more once handled', async () => {
    const t = await reviewWorld();
    const { w, id, submit, lgtm, shelve, router, notices } = t;
    await submit('a.md');
    await submit('b.md');
    w.say(id, 'show me');
    await w.settle();
    const sent = router.unplayed()[0]!;
    expect(w.call(id, 'request_review', { artifacts: ['A1-1', 'A2-1'] }).ok).toBe(true);
    router.play({ end: { replied: '请看。' } }, sent);
    await w.settle();
    expect(notices().map((n) => n.event)).toEqual(['review']);
    const check = () => w.coordinators.notices.check(id, notices()[0]!.id, w.clock.now());
    // The user spoke a moment ago: held for a moment, as a Question's is.
    expect(check()).toBe('hold');
    w.clock.advance(3 * MIN);
    expect(check()).toBe('live');
    // One of the two still waits.
    shelve('A1-1');
    expect(check()).toBe('seen');
    lgtm('A2-1');
    expect(check()).toBe('obsolete');
  });

  it('shelved with nothing said: nobody is woken for it, and the reply it is read with is not told as an answer', async () => {
    const { w, submit, asked, shelve, reply, answer, notices, attempts, entry } = await reviewWorld({ task: true });
    await submit('a.md');
    asked(['A1-1']);
    const seq = shelve('A1-1');
    await w.settle();
    const before = attempts();
    await w.tick(10 * MIN);
    expect(attempts()).toBe(before);
    expect(entry(seq).inBatch).toBeNull();
    await reply('Something else is done.', { inputs: [] });
    expect(attempts()).toBe(before + 1);
    expect(entry(seq).inBatch).not.toBeNull();
    await answer();
    expect(notices().map((n) => n.event)).toEqual(['review']);
    // With words it is said to the Router, and its reply is told.
    asked(['A1-1']);
    shelve('A1-1', 'T5 做完再提醒我');
    await w.settle();
    await answer();
    expect(notices().map((n) => n.event)).toEqual(['review', 'review', 'reply']);
  });

  it.each(['lgtm', 'comment'] as const)('%s postpones the other Coordinator’s Questions too', async (action) => {
    const t = await reviewWorld({ questionRemindMs: REMIND });
    const { w, submit, asked } = t;
    const other = w.create();
    w.say(other, 'Start');
    await w.settle();
    await submit('a.md');
    asked(['A1-1']);
    expect(w.call(other, 'ask_user', { questions: [question] }).ok).toBe(true);
    const reminders = () => w.coordinators.notices.open().filter((n) => n.event === 'question_reminder');
    await w.tick(REMIND);
    expect(reminders()[0]?.payload).toMatchObject({ count: 1, files: 1, across: { coordinators: 2 } });
    await w.tick(MIN);
    t[action]('A1-1');
    await w.tick(2 * REMIND - 1);
    expect(reminders()).toHaveLength(1);
    await w.tick(1);
    expect(reminders()[1]?.payload).toMatchObject({ count: 1 });
  });

  it('one reminder for files and Questions, naming the oldest', async () => {
    const t = await reviewWorld({ questionRemindMs: REMIND });
    const { w, id, submit, asked, notices, shelve } = t;
    await submit('a.md', { title: 'Plan' });
    await submit('b.md');
    const seq = asked(['A1-1', 'A2-1']);
    await w.tick(MIN);
    expect(w.call(id, 'ask_user', { questions: [question, question] }).ok).toBe(true);
    await w.tick(REMIND - 1);
    expect(kinds(t).map(([event]) => event)).toEqual(['review', 'question']);
    await w.tick(1);
    expect(notices().at(-1)).toMatchObject({
      event: 'question_reminder',
      ref: 'E:' + seq,
      occurrence: 1,
      payload: { question: 'Plan', askedEntry: seq, count: 2, files: 2, file: true, waitedMs: REMIND + MIN },
    });
    // Shelved files are not in it, and the Questions are what waits longest.
    shelve('A1-1');
    shelve('A2-1');
    await w.tick(2 * REMIND);
    expect(notices().at(-1)).toMatchObject({
      event: 'question_reminder',
      ref: 'Q1',
      occurrence: 2,
      payload: { question: 'Which?', count: 2, files: 0 },
    });
    expect(notices().at(-1)!.payload).not.toHaveProperty('file');
  });

  it('a file alone: reminded of once, never waking the Router; shelved: no reminder at all', async () => {
    const t = await reviewWorld({ questionRemindMs: REMIND, quietMs: QUIET });
    const { w, id, submit, asked, shelve, notices, attempts } = t;
    await submit('a.md');
    asked(['A1-1']);
    const before = attempts();
    await w.tick(REMIND);
    expect(notices().map((n) => n.event)).toEqual(['review', 'question_reminder']);
    const reminder = notices()[1]!;
    expect(reminder.payload).toMatchObject({ count: 0, files: 1, file: true });
    expect(w.coordinators.notices.check(id, reminder.id, w.clock.now())).toBe('live');
    shelve('A1-1');
    expect(w.coordinators.notices.check(id, reminder.id, w.clock.now())).toBe('obsolete');
    for (let i = 0; i < 10; i++) await w.tick(24 * 60 * MIN);
    expect(notices()).toHaveLength(2);
    expect(attempts()).toBe(before);
  });
});

describe('what the Router can look up', () => {
  it('the Status, the list and the record say which files wait and which are shelved, in whatever number', async () => {
    const { w, id, submit, asked, shelve, lgtm } = await reviewWorld({ task: true });
    for (let n = 1; n <= 9; n++) await submit(`${n}.md`, { title: `File ${n}` });
    asked(['A1-1', 'A2-1', 'A3-1']);
    shelve('A2-1');
    lgtm('A3-1');
    await submit('2.md', { title: 'File 2' });
    const read = (tool: string, args = {}) => {
      const result = w.call(id, tool, args);
      return result.ok ? result.text : '';
    };
    // Older than the five the Status lists: named all the same.
    const status = read('read_status');
    expect(status).toMatch(/A1-1.*File 1.*T1/);
    expect(status).toMatch(/A2-1.*shelved.*A2-2/);
    expect(status).not.toMatch(/File 3/);
    const list = read('list', { what: 'artifacts' });
    expect(list).toMatch(/A1-1.*waiting/);
    expect(list).toMatch(/A2-2.*shelved/);
    expect(read('read', { id: 'A3-1' })).toMatch(/review: .*lgtm/);
    expect(read('read', { id: 'A4-1' })).not.toMatch(/review:/);
  });

  it('a recap counts what waits and what is shelved among the open matters, even from before its start', async () => {
    const { w, id, submit, asked, shelve, answer } = await reviewWorld();
    for (const name of ['a.md', 'b.md', 'c.md']) await submit(name);
    asked(['A1-1', 'A2-1']);
    shelve('A2-1');
    w.say(id, 'carry on');
    await w.settle();
    await answer();
    w.say(id, '/recap');
    await w.settle();
    const materials = w.call(id, 'get_recap_materials');
    expect(materials).toMatchObject({ ok: true });
    const text = materials.ok ? materials.text : '';
    expect(text).toMatch(/A1-1 .*waiting for the user/);
    expect(text).toMatch(/A2-1 .*shelved/);
    expect(text).not.toMatch(/A3-1/);
  });

  it('an Overview keeps the files waiting and shelved then, each with its Task', async () => {
    const { w, id, submit, asked, shelve, answer, thread } = await reviewWorld({ task: true });
    await submit('a.md', { title: 'Plan' });
    await submit('b.md', { title: 'Shots' });
    asked(['A1-1', 'A2-1']);
    shelve('A2-1');
    await submit('b.md', { title: 'Shots' });
    await answer();
    w.say(id, '/overview');
    await w.settle();
    const materials = w.call(id, 'get_overview_materials');
    expect(materials.ok && materials.text).toMatch(/A1-1.*waiting for the user/);
    expect(w.call(id, 'write_overview', { lines: 'Work\n T1' }).ok).toBe(true);
    const card = thread().findLast((e) => e.content.overview && e.kind === 'router.call')!.content
      .overview as OverviewCard;
    expect(card.reviews).toEqual([
      { artifact: 'A1-1', state: 'waiting', version: 1, title: 'Plan', task: 1 },
      { artifact: 'A2-2', state: 'shelved', version: 1, title: 'Shots', task: 1 },
    ]);
    const read = w.call(id, 'read', { id: '/overview' });
    expect(read.ok && read.text).toMatch(/A1-1 Plan/);
  });
});
