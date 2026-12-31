import { and, asc, eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { questionNextAt } from '../src/clocks/questions.ts';
import { MAX_SPAN_MS } from '../src/context.ts';
import { crdNotices, crdQuestions } from '../src/schema.ts';
import { recordNotice } from '../src/store.ts';
import { dayFromHours } from '../src/autopilot/day.ts';
import { fc, runs } from './support/property.ts';
import { scripted } from './support/world.ts';

// Initial notices belong to groups. The reminder clock and backoff belong to the host.
const MIN = 60_000;
const REMIND = 10 * MIN;
const CAP = 24 * 60 * MIN;
const T0 = '2026-12-01T10:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();

const question = (n: number) => ({
  question: `Question ${n}?`,
  impact: 'The work waits.',
  options: [{ name: 'a' }, { name: 'b' }],
  recommend: 'a',
});

/** A coordinator whose Router asked a group of `size` Questions at T0 (the Router's batch still open). */
async function asked(size = 2, options: { backoffCapMs?: number; questionRemindMs?: number } = {}) {
  const w = await scripted({ clockEveryMs: 0, questionRemindMs: REMIND, quietMs: 1_000 * 60 * MIN, ...options });
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  const sent = w.router.unplayed()[0]!;
  const ask = (n: number[]) => w.call(sent, 'ask_user', { questions: n.map(question) });
  expect(ask(Array.from({ length: size }, (_, i) => i + 1)).ok).toBe(true);
  w.router.play({}, sent);
  await w.settle();
  const notices = (ref?: string) =>
    w.db
      .select()
      .from(crdNotices)
      .where(
        and(
          eq(crdNotices.coordinatorId, id),
          inArray(crdNotices.event, ['question', 'question_reminder']),
          ref ? eq(crdNotices.ref, ref) : undefined,
        ),
      )
      .orderBy(asc(crdNotices.id))
      .all();
  const quiet = () => ({
    thread: w.thread(id).at(-1)?.seq,
    batches: w.batches(id).length,
    unplayed: w.router.unplayed().length,
  });
  return { w, id, sent, ask, notices, quiet };
}

describe('when the next notice is due', () => {
  const limits = { questionRemindMs: REMIND, backoffCapMs: CAP };
  it('after k reminders: the time limit times two to the k, from the base; never past the cap', () => {
    expect(questionNextAt(T0, 0, limits)).toBe(at(REMIND));
    expect(questionNextAt(T0, 1, limits)).toBe(at(2 * REMIND));
    expect(questionNextAt(T0, 2, limits)).toBe(at(4 * REMIND));
    expect(questionNextAt(T0, 11, limits)).toBe(at(CAP));
  });
});

describe('the Question clock', () => {
  it('user cancellation wakes once, queues once while busy and stops reminders after the final cancellation', async () => {
    const { w, id, notices } = await asked(3);
    const group = w.coordinators.questions(id)[0]!.askedEntry;
    w.coordinators.cancelQuestions(id, group, [2, 1], 'first reason');
    await w.settle();
    expect(w.router.unplayed()).toHaveLength(1);
    expect(w.batches(id).at(-1)!.text.split('first reason')).toHaveLength(2);
    await w.tick(REMIND);
    // The reminder keeps the group's original ref, but only the open Question supplies its text and count.
    expect(notices().at(-1)).toMatchObject({
      event: 'question_reminder',
      ref: 'Q1',
      payload: { count: 1, question: 'Question 3?' },
    });
    w.coordinators.cancelQuestions(id, group, [3], 'last reason');
    await w.settle();
    expect(w.router.unplayed()).toHaveLength(1);
    w.router.play({}, w.router.unplayed()[0]!);
    await w.settle();
    expect(w.router.unplayed()).toHaveLength(1);
    expect(w.batches(id).at(-1)!.text.split('last reason')).toHaveLength(2);
    const count = notices().length;
    await w.tick(3 * REMIND);
    expect(notices()).toHaveLength(count);
  });

  it('a group of two open past the time limit: one notice more, its first Question, how long, how many; nothing else', async () => {
    const { w, notices, quiet } = await asked();
    expect(notices()).toMatchObject([{ event: 'question', ref: 'Q1', occurrence: 1 }]);
    const before = quiet();
    await w.tick(REMIND - 1);
    expect(notices()).toHaveLength(1);
    await w.tick(1);
    expect(notices()).toMatchObject([
      { event: 'question', ref: 'Q1', occurrence: 1 },
      {
        ref: 'Q1',
        event: 'question_reminder',
        occurrence: 1,
        createdAt: at(REMIND),
        payload: { question: 'Question 1?', forWorker: null, count: 2, waitedMs: REMIND },
      },
    ]);
    expect(quiet()).toEqual(before);
  });

  it('still not answered: the next after twice the span, then four times', async () => {
    const { w, notices } = await asked();
    await w.tick(REMIND);
    await w.tick(2 * REMIND - 1);
    expect(notices()).toHaveLength(2);
    await w.tick(1);
    expect(notices().at(-1)).toMatchObject({
      event: 'question_reminder',
      occurrence: 2,
      createdAt: at(3 * REMIND),
      payload: { waitedMs: 3 * REMIND },
    });
    await w.tick(4 * REMIND - 1);
    expect(notices()).toHaveLength(3);
    await w.tick(1);
    expect(notices().map((n) => [n.event, n.occurrence, n.createdAt])).toEqual([
      ['question', 1, T0],
      ['question_reminder', 1, at(REMIND)],
      ['question_reminder', 2, at(3 * REMIND)],
      ['question_reminder', 3, at(7 * REMIND)],
    ]);
  });

  it('the first Question of the group cancelled, the second open: the same ref, the open one asked about', async () => {
    const { w, sent, notices } = await asked();
    expect(w.call(sent, 'cancel_question', { id: 'Q1', reason: 'Settled elsewhere' }).ok).toBe(true);
    await w.tick(REMIND);
    expect(notices().at(-1)).toMatchObject({
      ref: 'Q1',
      event: 'question_reminder',
      occurrence: 1,
      payload: { question: 'Question 2?', count: 1 },
    });
  });

  it('answered: no notice any more (all cancelled: see the last)', async () => {
    const { w, id, notices } = await asked();
    await w.tick(REMIND);
    const askedEntry = w.coordinators.questions(id)[0]!.askedEntry;
    w.coordinators.answerGroup(
      id,
      askedEntry,
      [
        { n: 1, option: 'a' },
        { n: 2, option: 'b' },
      ],
      'alice',
    );
    await w.settle();
    for (let hour = 0; hour < 10; hour++) await w.tick(60 * MIN);
    expect(notices()).toHaveLength(2);
  });

  it('three groups share the latest schedule and show the oldest wait, without a turn', async () => {
    const { w, ask, notices, quiet } = await asked();
    await w.tick(MIN);
    expect(ask([3]).ok).toBe(true);
    await w.tick(MIN);
    expect(ask([4, 5]).ok).toBe(true);
    expect(notices().map((n) => [n.event, n.ref, n.occurrence])).toEqual([
      ['question', 'Q1', 1],
      ['question', 'Q3', 1],
      ['question', 'Q4', 1],
    ]);
    const before = quiet();
    for (const [k, elapsed] of [10, 30, 70].entries()) {
      await w.tick(REMIND * 2 ** k - 1);
      expect(notices()).toHaveLength(3 + k);
      await w.tick(1);
      expect(notices()).toHaveLength(4 + k);
      expect(notices().at(-1)).toMatchObject({
        event: 'question_reminder',
        ref: 'Q1',
        occurrence: k + 1,
        createdAt: at((elapsed + 2) * MIN),
        payload: { count: 5, question: 'Question 1?', waitedMs: (elapsed + 2) * MIN },
      });
      expect(quiet()).toEqual(before);
    }
  });

  it('a fresh group resets the interval even if cancelled, but not the occurrence', async () => {
    const { w, ask, sent, notices, quiet } = await asked();
    await w.tick(REMIND);
    await w.tick(2 * REMIND);
    await w.tick(MIN);
    expect(ask([3]).ok).toBe(true);
    expect(w.call(sent, 'cancel_question', { id: 'Q3', reason: 'Resolved' }).ok).toBe(true);
    const before = quiet();
    for (const [i, span] of [REMIND, 2 * REMIND].entries()) {
      await w.tick(span - 1);
      expect(notices()).toHaveLength(4 + i);
      await w.tick(1);
      expect(notices().at(-1)).toMatchObject({ event: 'question_reminder', occurrence: 3 + i, ref: 'Q1' });
      expect(quiet()).toEqual(before);
    }
  });

  it('a seen new group still resets backoff and waits from the last input', async () => {
    const { w, id, ask, notices } = await asked(1);
    w.coordinators.markRead(id, 'alice', 1);
    await w.tick(REMIND);
    await w.tick(MIN);
    expect(ask([2]).ok).toBe(true);
    const q = notices().at(-1)!;
    await w.tick(1000);
    w.coordinators.markActive(id, 'alice', w.clock.now().toISOString());
    expect(w.coordinators.notices.check(id, q.id, w.clock.now())).toBe('seen');
    expect(w.coordinators.notices.settle(id, q.id, 'seen', w.clock.now())).toBe(true);
    await w.tick(REMIND - 1);
    expect(notices()).toHaveLength(3);
    await w.tick(1);
    expect(notices().at(-1)).toMatchObject({ event: 'question_reminder', createdAt: at(2 * REMIND + MIN + 1000) });
  });

  it.each(['say', 'answerGroup', 'markRead', 'markActive'])(
    '%s postpones by the full current interval',
    async (action) => {
      const { w, id, ask, notices, quiet } = await asked(1);
      if (action === 'markActive') w.coordinators.markRead(id, 'alice', 1);
      await w.tick(MIN);
      expect(ask([2]).ok).toBe(true);
      await w.tick(REMIND);
      await w.tick(2 * REMIND);
      await w.tick(MIN);
      if (action === 'say') w.say(id, 'Still deciding.');
      if (action === 'answerGroup')
        w.coordinators.answerGroup(id, w.coordinators.questions(id)[0]!.askedEntry, [{ n: 1, option: 'a' }], 'alice');
      if (action === 'markRead') w.coordinators.markRead(id, 'alice', 1);
      if (action === 'markActive') w.coordinators.markActive(id, 'alice', w.clock.now().toISOString());
      await w.settle();
      // Finish the turn caused by the user's words before measuring what the clock does.
      for (const turn of w.router.unplayed()) w.router.play({}, turn);
      await w.settle();
      const before = quiet();
      await w.tick(4 * REMIND - 1);
      expect(notices()).toHaveLength(4);
      await w.tick(1);
      expect(notices()).toHaveLength(5);
      expect(notices().at(-1)).toMatchObject({
        event: 'question_reminder',
        occurrence: 3,
        ref: action === 'answerGroup' ? 'Q2' : 'Q1',
        payload: action === 'answerGroup' ? { count: 1, waitedMs: 71 * MIN } : { count: 2, waitedMs: 72 * MIN },
      });
      expect(quiet()).toEqual(before);
    },
  );

  it('a cancelled message does not postpone the reminder', async () => {
    const { w, id, notices } = await asked();
    await w.tick(MIN);
    w.coordinators.cancelMessage(id, w.say(id, 'Never mind'));
    await w.tick(REMIND - MIN);
    expect(notices().at(-1)).toMatchObject({ event: 'question_reminder', createdAt: at(REMIND) });
  });

  it('skipping the remaining Question stops reminders', async () => {
    const { w, id, notices } = await asked();
    await w.tick(REMIND);
    w.coordinators.answerGroup(id, w.coordinators.questions(id)[0]!.askedEntry, [{ n: 1, option: 'a' }], 'alice');
    await w.tick(CAP);
    expect(notices().map((n) => n.event)).toEqual(['question', 'question_reminder']);
  });

  it('legacy occurrences do not count toward the new backoff or collide with the first reminder', async () => {
    const { w, id, notices } = await asked();
    const initial = notices()[0]!;
    for (const occurrence of [2, 3]) {
      w.db.transaction((tx) =>
        recordNotice(tx, {
          coordinatorId: id,
          event: 'question',
          ref: initial.ref,
          occurrence,
          payload: initial.payload,
          at: at(occurrence * MIN),
        }),
      );
    }
    await w.tick(REMIND);
    expect(notices()).toHaveLength(4);
    expect(notices().at(-1)).toMatchObject({ event: 'question_reminder', occurrence: 1, ref: 'Q1' });
    expect(w.logs.filter((line) => line.level === 'error')).toEqual([]);
  });

  it('a group asked long before this step, never noted again: one notice at the first tick, then doubling', async () => {
    const { w, notices } = await asked();
    await w.tick(3 * 24 * 60 * MIN);
    for (let i = 0; i < 10; i++) await w.tick(MIN);
    expect(notices().map((n) => [n.event, n.occurrence])).toEqual([
      ['question', 1],
      ['question_reminder', 1],
    ]);
    expect(notices()[1]!.createdAt).toBe(at(3 * 24 * 60 * MIN));
    await w.tick(2 * REMIND - 10 * MIN);
    expect(notices().map((n) => [n.event, n.occurrence])).toEqual([
      ['question', 1],
      ['question_reminder', 1],
      ['question_reminder', 2],
    ]);
  });

  it('after a reopen: not before a time limit from it', async () => {
    const { w, id, notices } = await asked();
    w.coordinators.end(id);
    await w.tick(2 * 24 * 60 * MIN);
    w.coordinators.reopen(id);
    await w.settle();
    await w.tick(REMIND - 1);
    expect(notices()).toHaveLength(1);
    await w.tick(1);
    expect(notices().map((n) => [n.event, n.occurrence])).toEqual([
      ['question', 1],
      ['question_reminder', 1],
    ]);
  });

  it('the longest accepted time limit and cap, after a reopen: nothing thrown, no notice', async () => {
    const { w, id, notices } = await asked(1, { questionRemindMs: MAX_SPAN_MS, backoffCapMs: MAX_SPAN_MS });
    w.coordinators.end(id);
    w.coordinators.reopen(id);
    await w.settle();
    await w.tick(5_000);
    await w.tick(5_000);
    expect(w.logs.filter((line) => line.level === 'error')).toEqual([]);
    expect(notices()).toHaveLength(1);
  });

  it('a group with no notice row at all (it should have one): counted as noted once when asked, nothing thrown', async () => {
    const { w, id, notices } = await asked();
    w.db.delete(crdNotices).where(eq(crdNotices.coordinatorId, id)).run();
    await w.tick(REMIND);
    expect(notices().map((n) => [n.event, n.ref, n.occurrence])).toEqual([['question_reminder', 'Q1', 1]]);
    expect(w.logs.filter((line) => line.level === 'error')).toEqual([]);
  });

  it('the span never past backoffCapMs', async () => {
    const { w, notices } = await asked(1, { backoffCapMs: 15 * MIN });
    await w.tick(REMIND);
    await w.tick(15 * MIN);
    await w.tick(15 * MIN);
    expect(notices().map((n) => n.createdAt)).toEqual([T0, at(REMIND), at(REMIND + 15 * MIN), at(REMIND + 30 * MIN)]);
  });

  it('only the open ones count: a group whose Questions are all cancelled is left alone', async () => {
    const { w, sent, notices } = await asked();
    for (const q of ['Q1', 'Q2'])
      expect(w.call(sent, 'cancel_question', { id: q, reason: 'No longer needed' }).ok).toBe(true);
    await w.tick(10 * REMIND);
    expect(notices()).toHaveLength(1);
    expect(
      w.db
        .select()
        .from(crdQuestions)
        .all()
        .map((q) => q.status),
    ).toEqual(['cancelled', 'cancelled']);
  });
});

async function host(size = 3, timeZone = 'UTC') {
  const w = await scripted({ clockEveryMs: 0, questionRemindMs: REMIND, quietMs: 1000 * CAP, timeZone });
  const ids = Array.from({ length: size }, () => w.create());
  for (const id of ids) w.say(id, 'Start');
  await w.settle();
  const turns = w.router.unplayed();
  for (const turn of turns) w.router.play({}, turn);
  await w.settle();
  let n = 0;
  const ask = (i: number, count = 1) => {
    const questions = Array.from({ length: count }, () => question(++n));
    expect(w.call(turns[i]!, 'ask_user', { questions })).toMatchObject({ ok: true });
  };
  const reminders = () => w.coordinators.notices.open().filter((n) => n.event === 'question_reminder');
  const hours = (spans: string[]) =>
    w.coordinators.setAutopilotDay(dayFromHours(spans), w.coordinators.autopilotSettings().day);
  return { w, ids, ask, reminders, hours };
}

describe('one reminder per host', () => {
  it('counts all three, newest first on ties, without a Thread entry or a turn. A new group resets only the interval', async () => {
    const { w, ids, ask, reminders } = await host();
    for (const i of [0, 1, 2]) {
      await w.tick(MIN);
      ask(i);
    }
    const snapshot = () => [ids.map((id) => w.thread(id).length), w.router.sent.length];
    const before = snapshot();
    for (const [i, minute] of [10, 30, 70].entries()) {
      await w.tick(REMIND * 2 ** i - 1);
      expect(reminders()).toHaveLength(i);
      await w.tick(1);
      expect(reminders()).toHaveLength(i + 1);
      expect(reminders()[i]).toMatchObject({
        coordinatorId: ids[0],
        occurrence: i + 1,
        createdAt: at((minute + 3) * MIN),
        payload: {
          count: 3,
          waitedMs: (minute + 2) * MIN,
          across: { coordinators: 3, top: [2, 1].map((n) => ({ coordinatorId: ids[n], things: 1 })) },
        },
      });
    }
    expect(snapshot()).toEqual(before);
    await w.tick(MIN);
    ask(1, 2);
    expect(w.coordinators.notices.open().at(-1)).toMatchObject({ event: 'question', createdAt: at(74 * MIN) });
    await w.tick(REMIND);
    expect(reminders()[3]).toMatchObject({ occurrence: 4, payload: { count: 5 } });
  });

  it.each(['say', 'answer', 'read', 'active', 'reopen'])(
    '%s anywhere postpones all by the current interval',
    async (action) => {
      const { w, ids, ask, reminders } = await host();
      const id = ids[0]!;
      if (action === 'answer') ask(0);
      if (action === 'active') w.coordinators.markRead(id, 'alice', 1);
      ask(1);
      ask(2);
      await w.tick(REMIND);
      await w.tick(MIN);
      if (action === 'say') w.say(id, 'Later');
      if (action === 'answer')
        w.coordinators.answerGroup(id, w.coordinators.questions(id)[0]!.askedEntry, [{ n: 1, option: 'a' }], 'alice');
      if (action === 'read') w.coordinators.markRead(id, 'alice', 1);
      if (action === 'active') w.coordinators.markActive(id, 'alice', w.clock.now().toISOString());
      if (action === 'reopen') {
        w.coordinators.end(id);
        w.coordinators.reopen(id);
      }
      await w.settle();
      await w.tick(2 * REMIND - 1);
      expect(reminders()).toHaveLength(1);
      await w.tick(1);
      expect(reminders()[1]).toMatchObject({ createdAt: at(31 * MIN), payload: { count: 2 } });
    },
  );

  it.each([
    ['UTC', '2026-12-01T12:55Z', '2026-12-01T15:00Z'],
    ['UTC', '2026-12-01T22:55Z', '2026-12-02T09:00Z'],
    ['America/New_York', '2027-03-14T03:55Z', '2027-03-14T13:00Z'],
  ])('defers through rest in %s from %s to %s', async (zone, start, end) => {
    const { w, ask, reminders, hours } = await host(1, zone);
    w.clock.at = Date.parse(start);
    ask(0);
    await w.tick(REMIND);
    await w.tick(Date.parse(end) - w.clock.at - 1);
    expect(reminders()).toEqual([]);
    await w.tick(1);
    expect(reminders()).toHaveLength(1);
    hours([]);
    await w.tick(CAP);
    expect(reminders()).toHaveLength(1);
    hours(['00:00-24:00']);
    await w.tick();
    expect(reminders()).toHaveLength(2);
  });

  it('ignores a muted group and its clock, checks the whole host again at delivery', async () => {
    const { w, ids, ask, reminders } = await host(2);
    const mute = (i: number, on: boolean) => w.coordinators.setNoticeMute(ids[i]!, on ? { until: null } : null);
    mute(1, true);
    ask(0);
    await w.tick(REMIND);
    await w.tick(5 * MIN);
    ask(1);
    await w.tick(REMIND);
    expect(reminders()).toHaveLength(1);
    await w.tick(5 * MIN);
    expect(reminders()[1]).toMatchObject({ payload: { count: 1 } });
    mute(1, false);
    await w.tick(2 * REMIND);
    const latest = reminders()[2]!;
    expect(latest).toMatchObject({ payload: { count: 2 } });
    const check = () => w.coordinators.notices.check(latest.coordinatorId, latest.id, w.clock.now());
    mute(0, true);
    expect(check()).toBe('live');
    mute(1, true);
    expect(check()).toBe('obsolete');
    await w.tick(CAP);
    expect(reminders()).toHaveLength(3);
  });

  it('upgrades two independent sequences, even with colliding numbers, without a burst', async () => {
    const { w, ids, ask, reminders } = await host(2);
    for (const i of [0, 1]) {
      ask(i);
      recordNotice(w.db, {
        coordinatorId: ids[i]!,
        event: 'question_reminder',
        ref: 'Q1',
        occurrence: 7,
        payload: { question: 'Which?', askedEntry: 1, forWorker: null },
        at: at((10 + i) * MIN),
      });
    }
    w.reopen();
    await w.tick(51 * MIN - 1);
    expect(reminders().map((n) => w.coordinators.notices.check(n.coordinatorId, n.id, w.clock.now()))).toEqual([
      'obsolete',
      'live',
    ]);
    await w.tick(1);
    expect(reminders().map((n) => n.occurrence)).toEqual([7, 7, 8]);
    expect(reminders().map((n) => w.coordinators.notices.check(n.coordinatorId, n.id, w.clock.now()))).toEqual([
      'obsolete',
      'obsolete',
      'live',
    ]);
  });
});

const steps = fc.array(
  fc.record({
    index: fc.nat(2),
    minutes: fc.integer({ min: 1, max: 65 }),
    action: fc.constantFrom('ask', 'answer', 'active', 'mute', 'hours', 'idle'),
  }),
  { minLength: 10, maxLength: 16 },
);

it.each([1, 3])('matches the old single clock or the joint schedule for %s Coordinator(s)', async (size) => {
  await fc.assert(
    fc.asyncProperty(steps, async (events) => {
      const { w, ids, ask, hours, reminders } = await host(size);
      hours(['00:00-24:00']);
      let working = true;
      const states = ids.map((_, i) => {
        ask(i);
        w.coordinators.markRead(ids[i]!, 'alice', 1);
        return { asked: 0, muted: false, count: 1 };
      });
      let activity = 0;
      const expected: number[] = [];
      for (const { index, minutes, action } of events) {
        const i = index % size;
        const id = ids[i]!;
        const state = states[i]!;
        const now = w.clock.at - Date.parse(T0);
        if (action === 'ask') {
          ask(i);
          state.count++;
          state.asked = now;
        } else if (action === 'answer' && state.count) {
          const q = w.coordinators.questions(id).find((q) => q.status === 'open')!;
          w.coordinators.answerGroup(id, q.askedEntry, [{ n: q.n, option: 'a' }], 'alice');
          state.count--;
          activity = now;
        } else if (action === 'active') {
          w.coordinators.markActive(id, 'alice', w.clock.now().toISOString());
          activity = now;
        } else if (size > 1 && action === 'mute') {
          state.muted = !state.muted;
          w.coordinators.setNoticeMute(id, state.muted ? { until: null } : null);
        } else if (size > 1 && action === 'hours') {
          working = !working;
          hours(working ? ['00:00-24:00'] : []);
        }
        await w.settle();
        for (const turn of w.router.unplayed()) w.router.play({}, turn);
        await w.settle();
        await w.tick(minutes * MIN);
        const visible = states.filter((s) => !s.muted);
        const count = visible.reduce((n, s) => n + s.count, 0);
        const askedAt = Math.max(...visible.map((s) => s.asked));
        const k = expected.filter((t) => t > askedAt).length;
        const last = expected.at(-1) ?? 0;
        const due = Math.max(askedAt, activity, last) + Math.min(CAP, REMIND * 2 ** k);
        const elapsed = w.clock.at - Date.parse(T0);
        if (working && count && elapsed >= due) {
          expect(elapsed - last).toBeGreaterThanOrEqual(REMIND);
          expected.push(elapsed);
          expect(reminders().at(-1)?.payload).toMatchObject({ count });
        }
        expect(reminders().map((n) => Date.parse(n.createdAt) - Date.parse(T0))).toEqual(expected);
      }
    }),
    { numRuns: runs(6), endOnFailure: true },
  );
});
