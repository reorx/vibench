import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { type ClockKind, type ClockRecord, clockStory, MIN } from './support/clock-story.ts';
import { fc, runs } from './support/property.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam } from './support/world.ts';

// Any jumps of time, very long ones too (kb/plans/coordinator/clocks-and-recovery.md「测试与验证」, the last
// property; B5): in each round every clock makes at most one record about each thing, and the next one about
// the same thing is never sooner than one threshold after it. Rounds on every tick (clockEveryMs 0); the
// Router answers everything with nothing. A new story each run, two to a world (the first one's ended when the
// second begins): twenty in one test came near its five seconds on a slow machine.

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const LIMITS = {
  clockEveryMs: 0,
  stallSilentMs: 3 * MIN,
  stallTurnMs: 10 * MIN,
  idleRemindMs: 4 * MIN,
  questionRemindMs: 5 * MIN,
  quietMs: 6 * MIN,
  taskCheckMs: 5 * MIN,
  backoffCapMs: 2 * HOUR,
};

const jump = fc.oneof(
  fc.integer({ min: 0, max: 10_000 }),
  fc.integer({ min: MIN, max: 40 * MIN }),
  fc.integer({ min: HOUR, max: 10 * DAY }),
);

/** What a record is about, as far as its next one goes: a stall's spell is its own. */
const thing = (r: ClockRecord) =>
  `${r.kind} ${r.coordinatorId} ${r.about}` + (r.kind === 'worker_stalled' ? ` ${r.detail}` : '');

/** The least time from one record to the next about the same thing. */
function threshold(r: ClockRecord): number {
  const kinds: Record<Exclude<ClockKind, 'worker_stalled'>, number> = {
    reminder_due: 0,
    worker_idle: LIMITS.idleRemindMs,
    question_reminder: LIMITS.questionRemindMs,
    quiet: LIMITS.quietMs,
    task_check: LIMITS.taskCheckMs,
  };
  if (r.kind !== 'worker_stalled') return kinds[r.kind];
  return r.detail.startsWith('turn:') ? LIMITS.stallTurnMs : LIMITS.stallSilentMs;
}

const count = (records: ClockRecord[]) => {
  const counts = new Map<string, number>();
  for (const r of records) {
    // Silence and elapsed turn duration can each be due on the same tick.
    const line = r.kind === 'worker_stalled' ? r.detail.split(':')[0] : '';
    const key = `${r.kind} ${r.coordinatorId} ${r.about} ${line}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
};

describe('the clocks over any jumps of time', () => {
  const pairs = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18];
  it.each(pairs)(
    '%i: at most one record about each thing a round; the next about it a threshold later at the soonest',
    async (from) => {
      const router = new ScriptedRouter();
      const w = await seam(LIMITS, router);
      w.coordinators.setAutopilotDay([{ from: '00:00', rest: null }], w.coordinators.autopilotSettings().day);
      await fc.assert(
        fc.asyncProperty(fc.array(jump, { minLength: 1, maxLength: 20 }), fc.boolean(), async (jumps, withTask) => {
          const story = await clockStory(w, router, [7, 30], withTask);
          await w.tick(0);
          await story.answer();
          for (const ms of jumps) {
            const before = count(story.records());
            await w.tick(ms);
            await story.answer();
            for (const [key, n] of count(story.records())) {
              const made = n - (before.get(key) ?? 0);
              expect({ key, made }).toEqual({ key, made: Math.min(made, 1) });
            }
          }
          const records = story.records();
          if (jumps.reduce((sum, ms) => sum + ms, 0) >= LIMITS.questionRemindMs)
            expect(records.some((r) => r.kind === 'question_reminder' && r.about === story.busy)).toBe(true);
          const byThing = new Map<string, ClockRecord[]>();
          for (const r of records) byThing.set(thing(r), [...(byThing.get(thing(r)) ?? []), r]);
          for (const list of byThing.values())
            for (let i = 1; i < list.length; i++)
              expect(Date.parse(list[i]!.at) - Date.parse(list[i - 1]!.at)).toBeGreaterThanOrEqual(threshold(list[i]!));
          // Reminders are owed, not repeated: each fires once.
          const fired = records.filter((r) => r.kind === 'reminder_due').flatMap((r) => r.detail.split(','));
          expect(new Set(fired).size).toBe(fired.length);
          // An idle spell is told once.
          expect(records.filter((r) => r.kind === 'worker_idle').length).toBeLessThanOrEqual(1);
          for (const entry of w.thread(story.busy))
            if (entry.content.event === 'worker_idle') expect(entry.expects).toBe(withTask ? null : 'act');
          for (const id of [story.busy, story.still]) w.coordinators.end(id);
          await w.settle();
          for (const { sessionId } of [story.slow, story.done])
            if (w.runner.of('stop', sessionId).length) w.device.emit(sessionId, claude.ended('stopped'));
          await w.settle();
        }),
        // A path of one number starts at that story of the seed's.
        { numRuns: runs(2), path: String(from) },
      );
    },
  );
});
