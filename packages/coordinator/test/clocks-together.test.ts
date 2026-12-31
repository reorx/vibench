import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { type ClockRecord, clockStory, MIN, tally } from './support/clock-story.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam, type WorldOptions } from './support/world.ts';

// The clocks together after a long stop (kb/plans/coordinator/clocks-and-recovery.md「实施步骤」B5;
// criterion 18): each clock makes at most one record for each thing, the next counted from then; only
// reminders are owed, the ones due in between in one record. The pace of tick is clock-pace.test.ts.

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** The sessions package's settle: a Worker is idle this long after its turn ends. */
const SETTLE = 3_000;

async function world(options: WorldOptions = {}) {
  const router = new ScriptedRouter();
  const w = await seam({ clockEveryMs: 0, ...options }, router);
  w.coordinators.setAutopilotDay([{ from: '00:00', rest: null }], w.coordinators.autopilotSettings().day);
  return { w, router };
}

/** from <= value < to. */
function within(value: number | undefined, from: number, to: number): void {
  expect(value).toBeGreaterThanOrEqual(from);
  expect(value).toBeLessThan(to);
}

/** The records made from a time on. */
const since = (records: ClockRecord[], at: number) => records.filter((r) => Date.parse(r.at) >= at);

describe('the clocks after a long stop (criterion 18)', () => {
  it('down three hours before anything was due: the first tick makes one record for each thing, the next ten none', async () => {
    const { w, router } = await world();
    const story = await clockStory(w, router, [60, 120]);
    await w.tick(SETTLE);
    await story.answer();
    // Nothing is due yet with the defaults (the shortest is the quiet's eight minutes).
    expect(story.records()).toEqual([]);
    w.clock.advance(3 * HOUR);
    w.restart();
    await w.settle();
    const back = w.clock.at;
    await w.tick(0);
    await story.answer();
    const first = story.records();
    expect(first.every((r) => Date.parse(r.at) === back)).toBe(true);
    expect(tally(first)).toEqual({
      reminder_due: 1,
      [`reminder_due ${story.busy}`]: 1,
      worker_stalled: 2,
      'worker_stalled slow': 2,
      worker_idle: 1,
      'worker_idle done': 1,
      question_reminder: 1,
      [`question_reminder ${story.busy}`]: 1,
      quiet: 1,
      [`quiet ${story.still}`]: 1,
      // slow has T1 in its turn, so only the two nobody has.
      task_check: 2,
      [`task_check ${story.still} T1`]: 1,
      [`task_check ${story.still} T2`]: 1,
    });
    // Both reminders due while it was down, in one record.
    expect(first.find((r) => r.kind === 'reminder_due')!.detail).toBe('R1,R2');
    for (let i = 0; i < 10; i++) {
      await w.tick(1_000);
      await story.answer();
    }
    expect(story.records()).toEqual(first);
    // The next ones counted from the tick it came back on, not from when they were due while it was down:
    // the quiet at twice its span (8 minutes; from the round after the Router's answer), the Question reminder
    // at twice its time limit (10 minutes); one tick a minute from here. The stall, past its turn's length
    // (an hour), at twice that.
    expect(first.filter((r) => r.kind === 'worker_stalled').map((r) => r.detail)).toEqual([
      expect.stringMatching(/^silent:/),
      expect.stringMatching(/^turn:/),
    ]);
    expect(Date.parse(w.coordinators.worker(story.busy, 'slow')!.longTurnNextAt!) - back).toBe(2 * 60 * MIN);
    const next = async (kind: ClockRecord['kind']) => {
      while (!since(story.records(), back + 1).some((r) => r.kind === kind)) {
        await w.tick(MIN);
        await story.answer();
      }
      return Date.parse(since(story.records(), back + 1).find((r) => r.kind === kind)!.at) - back;
    };
    within(await next('quiet'), 2 * 8 * MIN, 2 * 8 * MIN + 2 * MIN);
    within(await next('question_reminder'), 2 * 10 * MIN, 2 * 10 * MIN + MIN);
  });

  it('down three hours after each was told once: the first tick tells each again at most once, the next counted from it', async () => {
    // The turn's length out of the way, so that the stall stays the one spell of no output across the stop.
    const { w, router } = await world({ stallTurnMs: 10 * HOUR });
    const story = await clockStory(w, router, [60, 120]);
    while (w.clock.at < Date.parse('2026-12-01T10:15:00.000Z')) {
      await w.tick(MIN);
      await story.answer();
    }
    const before = story.records();
    expect(tally(before)).toMatchObject({ worker_stalled: 1, worker_idle: 1, question_reminder: 1, quiet: 1 });
    w.clock.advance(3 * HOUR);
    w.restart();
    await w.settle();
    const back = w.clock.at;
    await w.tick(0);
    await story.answer();
    for (let i = 0; i < 10; i++) {
      await w.tick(1_000);
      await story.answer();
    }
    const after = since(story.records(), back);
    expect(after.every((r) => Date.parse(r.at) === back)).toBe(true);
    // The idle Worker was told of this spell already; the rest once more, the reminders together.
    expect(after.map((r) => [r.kind, r.about, r.detail]).sort()).toEqual(
      [
        ['question_reminder', story.busy, '2'],
        ['quiet', story.still, '2'],
        ['reminder_due', story.busy, 'R1,R2'],
        ['worker_stalled', 'slow', 'silent:2026-12-01T10:00:00.000Z'],
        // Not due before the stop, so for the first time.
        ['task_check', `${story.still} T1`, '1'],
        ['task_check', `${story.still} T2`, '1'],
      ].sort(),
    );
    // Each next one from the tick it came back on: the stall at its line times two to its count (2).
    expect(Date.parse(w.coordinators.worker(story.busy, 'slow')!.stallNextAt!) - back).toBe(4 * 12 * MIN);
  });

  it('ended two days and reopened: the reminders due in one record; idle, quiet and the Questions from the reopen', async () => {
    const { w, router } = await world();
    const story = await clockStory(w, router, [60, 120]);
    await w.tick(SETTLE);
    await story.answer();
    for (const id of [story.busy, story.still]) w.coordinators.end(id);
    await w.settle();
    // The device stops the Workers' processes it was told to.
    for (const { sessionId } of [story.slow, story.done])
      if (w.runner.of('stop', sessionId).length) w.device.emit(sessionId, claude.ended('stopped'));
    await w.settle();
    await w.tick(2 * DAY);
    for (const id of [story.busy, story.still]) w.coordinators.reopen(id);
    await w.settle();
    const reopened = w.clock.at;
    await w.tick(0);
    await story.answer();
    for (let i = 0; i < 10; i++) {
      await w.tick(1_000);
      await story.answer();
    }
    const first = story.records();
    expect(first.map((r) => [r.kind, r.detail])).toEqual([['reminder_due', 'R1,R2']]);
    expect(Date.parse(first[0]!.at)).toBe(reopened);
    // Up to a time limit after the reopen, one tick a minute: the quiet at its span from the reopen, the
    // idle Worker and the Questions at theirs, once each.
    while (w.clock.at < reopened + 30 * MIN) {
      await w.tick(MIN);
      await story.answer();
    }
    const after = since(story.records(), reopened + 1);
    const at = (kind: ClockRecord['kind']) =>
      after.filter((r) => r.kind === kind).map((r) => Date.parse(r.at) - reopened);
    // The quiet's span counts from the round after the Router's answer to the reopen; then twice the span.
    const [quiet, again] = at('quiet');
    expect(at('quiet')).toHaveLength(2);
    within(quiet, 8 * MIN, 8 * MIN + MIN);
    within(again! - quiet!, 2 * 8 * MIN, 2 * 8 * MIN + 2 * MIN);
    // Both Workers idle after the reopen (slow's process was stopped by the end), each once, a time limit on.
    const idle = after.filter((r) => r.kind === 'worker_idle');
    expect(idle.map((r) => r.about).sort()).toEqual(['done', 'slow']);
    for (const r of idle) within(Date.parse(r.at) - reopened, 10 * MIN, 10 * MIN + MIN);
    // The Question reminder not before a time limit after the reopen, then at twice it.
    const [noted, notedAgain] = at('question_reminder');
    expect(at('question_reminder')).toHaveLength(2);
    within(noted, 10 * MIN, 10 * MIN + MIN);
    within(notedAgain! - noted!, 2 * 10 * MIN, 2 * 10 * MIN + MIN);
    expect(at('worker_stalled')).toEqual([]);
    expect(at('reminder_due')).toEqual([]);
    // Every Task nobody works on now (slow was stopped), counting from the reopen, not from two days ago.
    const checked = after.filter((r) => r.kind === 'task_check');
    expect(checked.map((r) => r.about).sort()).toEqual(
      [`${story.busy} T1`, `${story.still} T1`, `${story.still} T2`].sort(),
    );
    for (const r of checked) within(Date.parse(r.at) - reopened, 20 * MIN, 20 * MIN + MIN);
  });
});
