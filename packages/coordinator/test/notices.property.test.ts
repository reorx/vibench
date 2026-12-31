import { eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { crdNotices, crdReadMarks } from '../src/schema.ts';
import { recordNotice, updateCoordinator } from '../src/store.ts';
import { fc, runs } from './support/property.ts';
import type { Sent } from './support/scripted-router.ts';
import { scripted } from './support/world.ts';

// kb/plans/coordinator/http-and-push.md「通知」, the reply notice with the user's call of 2026-12-14: any run of
// words, Questions asked (some refused, some answered or cancelled), failed attempts, retries and replies.
// Every reply the Router made to a batch with the user's words in it is told exactly when it is not blank
// and the attempt it ended asked no Question; never for an attempt that asked. An earlier attempt of the
// same batch (asked, then failed) is a turn of its own: it does not hold the retry's reply back.
// Whether an attempt asked is the script's own record (an ask_user it made through that attempt and that
// was accepted), not read through the package's link from a Question to its batch or attempt.

type Action =
  | 'say'
  | 'ask'
  | 'askBad'
  | 'answer'
  | 'cancel'
  | 'fail'
  | 'retry'
  | 'reply'
  | 'replyBlank'
  | 'askFailRetryReply';

const action = fc.oneof(
  { arbitrary: fc.constant<Action>('say'), weight: 2 },
  { arbitrary: fc.constant<Action>('ask'), weight: 3 },
  { arbitrary: fc.constant<Action>('askBad'), weight: 1 },
  { arbitrary: fc.constant<Action>('answer'), weight: 1 },
  { arbitrary: fc.constant<Action>('cancel'), weight: 1 },
  { arbitrary: fc.constant<Action>('fail'), weight: 1 },
  { arbitrary: fc.constant<Action>('retry'), weight: 2 },
  { arbitrary: fc.constant<Action>('reply'), weight: 3 },
  { arbitrary: fc.constant<Action>('replyBlank'), weight: 1 },
  // The first attempt asks and fails after its turn ended, the retry only replies.
  { arbitrary: fc.constant<Action>('askFailRetryReply'), weight: 1 },
);

const question = {
  question: 'Which database?',
  impact: 'The schema waits.',
  options: [{ name: 'sqlite' }, { name: 'postgres' }],
  recommend: 'sqlite',
};

/** A reply the script played, with what the script itself saw of its attempt and batch. */
interface Played {
  batch: number;
  n: number;
  text: string;
  /** This attempt made an ask_user that was accepted. */
  asked: boolean;
  /** An earlier attempt of the same batch did. */
  askedBefore: boolean;
}

interface Row {
  seq: number;
  fromUser: number;
  told: number;
}

describe('the reply notice of an attempt', () => {
  it('is told for a non-blank reply to the user’s words, unless that attempt asked a Question', async () => {
    const w = await scripted();
    const replyOf = w.client.prepare(
      `SELECT e.seq AS seq,
         EXISTS (SELECT 1 FROM crd_entries i WHERE i.coordinator_id = e.coordinator_id AND i.in_batch = e.by_batch
                 AND ((i.kind = 'user.message' AND i."to" = 'router') OR i.kind = 'user.answer')) AS fromUser,
         (SELECT count(*) FROM crd_notices n WHERE n.coordinator_id = e.coordinator_id AND n.event = 'reply'
                 AND n.ref = 'E:' || e.seq) AS told
       FROM crd_entries e WHERE e.coordinator_id = ? AND e.kind = 'router.turn_end' AND e.by_batch = ? AND e.by_attempt = ?`,
    );
    const replyCount = w.client.prepare(
      `SELECT count(*) AS n FROM crd_entries WHERE coordinator_id = ? AND kind = 'router.turn_end' AND by_batch IS NOT NULL`,
    );
    let seen = { told: 0, held: 0, retold: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(action, { minLength: 1, maxLength: 30 }), async (actions) => {
        // A coordinator of its own each run, on one world.
        const id = w.create();
        const asked = new Set<Sent>();
        const askedBatches = new Set<number>();
        const played: Played[] = [];
        const open = () => w.router.unplayed().find((one) => one.coordinatorId === id);
        const ask = (sent: Sent) => {
          if (w.coordinators.callTool(sent, 'ask_user', { questions: [question] }).ok) {
            asked.add(sent);
            askedBatches.add(sent.batch);
          }
        };
        const reply = (sent: Sent, text: string) => {
          const mine = asked.has(sent);
          played.push({ batch: sent.batch, n: sent.n, text, asked: mine, askedBefore: askedBatches.has(sent.batch) && !mine });
          w.router.play({ end: { replied: text } }, sent);
        };
        const retry = () => {
          try {
            w.retry(id);
          } catch {
            // Refused (not stopped): nothing changes.
          }
        };
        for (const act of actions) {
          const sent = open();
          const openQuestions = w.coordinators.questions(id).filter((q) => q.status === 'open');
          if (act === 'say') w.say(id, 'words');
          else if (act === 'ask' && sent) ask(sent);
          else if (act === 'askBad' && sent)
            w.coordinators.callTool(sent, 'ask_user', { questions: [{ ...question, options: [{ name: 'one' }] }] });
          else if (act === 'cancel' && sent && openQuestions[0])
            w.coordinators.callTool(sent, 'cancel_question', { id: 'Q' + openQuestions[0].n, reason: 'not needed' });
          else if (act === 'answer' && openQuestions[0])
            w.coordinators.answerGroup(
              id,
              openQuestions[0].askedEntry,
              [{ n: openQuestions[0].n, option: 'sqlite' }],
              'u',
            );
          else if (act === 'fail' && sent) w.router.play({ end: { failed: 'turn_error', sawTurnEnd: true } }, sent);
          else if (act === 'retry') retry();
          else if (act === 'reply' && sent) reply(sent, 'Here.');
          else if (act === 'replyBlank' && sent) reply(sent, ' \n');
          else if (act === 'askFailRetryReply' && sent) {
            ask(sent);
            w.router.play({ end: { failed: 'turn_error', sawTurnEnd: true } }, sent);
            await w.settle();
            retry();
            await w.settle();
            const again = open();
            if (again) reply(again, 'Here is the plan.');
          }
          await w.settle();
        }
        expect((replyCount.get(id) as unknown as { n: number }).n).toBe(played.length);
        for (const one of played) {
          const row = replyOf.get(id, one.batch, one.n) as unknown as Row | undefined;
          expect(row).toBeTruthy();
          const due = one.text.trim() !== '' && !one.asked ? 1 : 0;
          if (row!.fromUser) expect({ ...one, told: row!.told }).toEqual({ ...one, told: due });
          else expect(row!.told).toBeLessThanOrEqual(due);
          seen = {
            told: seen.told + row!.told,
            held: seen.held + (one.asked && row!.fromUser ? 1 : 0),
            retold: seen.retold + (one.askedBefore && row!.told ? 1 : 0),
          };
        }
      }),
      { numRuns: runs(200) },
    );
    // The draw reaches each side of the rule: told, held back for asking, told after an earlier attempt asked.
    expect(seen.told).toBeGreaterThan(0);
    expect(seen.held).toBeGreaterThan(0);
    expect(seen.retold).toBeGreaterThan(0);
  });
});

it('only later actions suppress a reply, while unrelated events bypass both waits', async () => {
  const w = await scripted();
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  const sent = w.router.unplayed()[0]!;
  w.coordinators.markRead(id, 'u', 1);
  w.clock.advance(100000);
  const t = w.clock.now().getTime();
  const at = (ms: number) => new Date(t + ms);
  expect(w.call(sent, 'ask_user', { questions: [question] }).ok).toBe(true);
  expect(w.call(sent, 'create_task', { title: 'Pay', content: 'Pay.' }).ok).toBe(true);
  expect(w.call(sent, 'open_flag', { title: 'Risk', impact: 'Blocked', blocking: true, links: ['T1'] }).ok).toBe(true);
  updateCoordinator(w.db, id, { routerState: 'stopped', routerReason: { code: 'turn_error', entry: 1, final: true } });
  const common = { coordinatorId: id, occurrence: 1, at: at(0).toISOString() };
  recordNotice(w.db, {
    ...common,
    event: 'reply',
    ref: 'E:1',
    payload: { why: 'answer', text: 'Reply', worker: null },
  });
  recordNotice(w.db, {
    ...common,
    event: 'router_stopped',
    ref: 'E:1',
    payload: { code: 'turn_error', batch: 1, attempt: 1 },
  });
  recordNotice(w.db, {
    ...common,
    event: 'question_reminder',
    ref: 'Q1',
    payload: { question: question.question, forWorker: null, count: 1, askedEntry: 2, waitedMs: 1 },
  });
  const rows = w.coordinators.notices.open();
  expect(rows).toHaveLength(5);
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 90000 }), fc.integer({ min: -90000, max: 90000 }), (elapsed, offset) => {
      const acted = Math.min(offset, elapsed);
      // Each draw starts with its own independent input history.
      w.db
        .update(crdReadMarks)
        .set({ activeAt: at(acted).toISOString() })
        .where(eq(crdReadMarks.coordinatorId, id))
        .run();
      for (const row of rows) {
        const check = w.coordinators.notices.check(id, row.id, at(elapsed));
        if (row.event !== 'reply' && row.event !== 'question') {
          expect(check).toBe('live');
          continue;
        }
        if (elapsed < 5000) expect(check).not.toBe('live');
        if (elapsed >= 60000) expect(check).not.toBe('hold');
        expect(check === 'seen').toBe(acted > 0);
        if (acted <= 0) expect(check).toBe(elapsed < (acted < -60000 ? 5000 : 60000) ? 'hold' : 'live');
      }
    }),
    { numRuns: runs(80) },
  );
});

it('only the latest reminder across all refs holds if any Question remains open', async () => {
  let sequence = 0;
  const w = await scripted();
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.integer({ min: 1, max: 2 }), { minLength: 1, maxLength: 8 }),
      fc.boolean(),
      async (refs, close) => {
        const id = w.create();
        w.say(id, 'Start');
        await w.settle();
        const sent = w.router.unplayed().find((s) => s.coordinatorId === id)!;
        for (const n of [1, 2])
          expect(w.call(sent, 'ask_user', { questions: [{ ...question, question: 'Choice ' + n }] }).ok).toBe(true);
        const questions = w.coordinators.questions(id);
        w.db.transaction((tx) => {
          for (const [i, n] of refs.entries()) {
            const q = questions[n - 1]!;
            recordNotice(tx, {
              coordinatorId: id,
              event: 'question_reminder',
              ref: 'Q' + n,
              occurrence: sequence + i + 1,
              payload: { question: q.question, forWorker: null, count: 2, askedEntry: q.askedEntry, waitedMs: 600000 },
              at: w.clock.now().toISOString(),
            });
          }
        });
        if (close)
          for (const n of [1, 2])
            expect(w.call(sent, 'cancel_question', { id: 'Q' + n, reason: 'Resolved' }).ok).toBe(true);
        const rows = w.db.select().from(crdNotices).where(eq(crdNotices.coordinatorId, id)).all();
        const reminders = rows.filter((r) => r.event === 'question_reminder');
        expect(reminders).toHaveLength(refs.length);
        for (const row of reminders)
          expect(w.coordinators.notices.check(id, row.id, w.clock.now())).toBe(
            !close && row.occurrence === sequence + refs.length ? 'live' : 'obsolete',
          );
        sequence += refs.length;
        w.coordinators.end(id);
      },
    ),
    { numRuns: runs(50) },
  );
});
