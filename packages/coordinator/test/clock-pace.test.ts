import { afterAll, beforeAll, describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { type ClockKind, clockStory, MIN, tally } from './support/clock-story.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam } from './support/world.ts';

// The pace of tick (kb/plans/coordinator/clocks-and-recovery.md「实施步骤」B5, criterion 15's last line for all
// of them): the same story replayed with a tick every second, seven seconds and a minute, events at the same
// times between the ticks and the Router answering after each: as many records of each kind, about each
// thing. The rounds keep the package's own pace (clockEveryMs, 5 seconds), as on a server.
//
// A story is told in stages, a test each, that go on in one world: the 810 ticks of the first pace in one test
// went past its five seconds on a busy machine.

/** Short limits, so that every clock has its say within the story's thirteen and a half minutes. */
const LIMITS = {
  stallSilentMs: 2 * MIN,
  stallTurnMs: 11 * MIN,
  idleRemindMs: 3 * MIN,
  questionRemindMs: 3 * MIN,
  quietMs: 3 * MIN,
  taskCheckMs: 4 * MIN,
};

/** The story at its start. The world outlives the test: atEnd takes what closes it. */
async function begin(every: number, atEnd: (run: () => void) => void) {
  const router = new ScriptedRouter();
  const w = await seam({ ...LIMITS, atEnd }, router);
  const story = await clockStory(w, router, [4, 7]);
  const start = w.clock.at;
  let next = start;
  let nextSessionPoll = start;
  /** Ticks on the grid up to start + t, then the clock to it (an event happens there, between ticks). */
  const until = async (t: number) => {
    while (next <= start + t) {
      // Vary only the Coordinator pace. The device still needs to settle the completed
      // Worker turn, but polling its queues on every 1 s tick dominates this test.
      w.clock.advance(next - w.clock.at);
      if (next >= nextSessionPoll) {
        w.sessions.tick();
        nextSessionPoll = next + 10_000;
      }
      w.coordinators.tick();
      await w.settle();
      await story.answer();
      next += every;
    }
    w.clock.advance(start + t - w.clock.at);
  };
  const events: { minute: number; happen: () => void }[] = [
    // slow says something: a new spell of no output, in the same turn.
    { minute: 8, happen: () => w.device.emit(story.slow.sessionId, claude.text('Still building.')) },
    { minute: 8.5, happen: () => void w.say(story.still, 'Anything left?') },
    {
      minute: 10.5,
      happen: () => {
        for (const { askedEntry, n } of w.coordinators.questions(story.busy))
          w.coordinators.answerGroup(story.busy, askedEntry, [{ n, option: n === 1 ? 'a' : 'b' }], 'alice');
      },
    },
  ];
  return {
    records: story.records,
    /** On from where the story stands to the end of this minute, its events (not those of that minute) included. */
    async playTo(minute: number) {
      while (events.length && events[0]!.minute < minute) {
        const { minute: at, happen } = events.shift()!;
        await until(at * MIN);
        happen();
        await w.settle();
      }
      await until(minute * MIN);
    },
  };
}

// Worked out by hand for the story: slow stalls with no output at 2 and 6 minutes, after its words at 8
// minutes again at 10, then past its turn's length at 11; done idles at 3; the two groups are noted together
// at 3, then postponed by the other Coordinator at 8.5 and answered at 10.5; the reminders fire at 4 and 7; still is quiet at 3, stirred by
// the user at 8.5 and quiet again three minutes after the Router's answer (between 11.5 and 13 minutes,
// with the pace); its two Tasks are checked at 4 and 12.
//
// A stage ends where every pace has told the same: ticks a minute apart tell a stall up to a minute late.
const STAGES: { to: number; adds: [ClockKind, string][] }[] = [
  { to: 1.5, adds: [] },
  {
    to: 4.5,
    adds: [
      ['worker_stalled', 'slow'],
      ['worker_idle', 'done'],
      ['quiet', 'crd_2'],
      ['question_reminder', 'crd_1'],
      ['reminder_due', 'crd_1'],
      ['task_check', 'crd_2 T1'],
      ['task_check', 'crd_2 T2'],
    ],
  },
  {
    to: 8,
    adds: [
      ['worker_stalled', 'slow'],
      ['reminder_due', 'crd_1'],
    ],
  },
  { to: 9.5, adds: [] },
  {
    to: 13.5,
    adds: [
      ['worker_stalled', 'slow'],
      ['worker_stalled', 'slow'],
      ['quiet', 'crd_2'],
      ['task_check', 'crd_2 T1'],
      ['task_check', 'crd_2 T2'],
    ],
  },
];

/** The records there are at the end of a stage: its own and those of every stage before it. */
const madeBy = (to: number) =>
  STAGES.filter((stage) => stage.to <= to).flatMap((stage) => stage.adds.map(([kind, about]) => ({ kind, about })));

describe.each([1_000, 7_000, MIN])('the pace of tick: every %d ms', (every) => {
  const ends: (() => void)[] = [];
  let story: Awaited<ReturnType<typeof begin>>;
  beforeAll(async () => {
    story = await begin(every, (run) => ends.push(run));
  });
  afterAll(() => {
    for (const end of ends) end();
  });

  it.each(STAGES.map((stage) => stage.to))('to minute %d: as many records of each kind, about each thing', async (to) => {
    await story.playTo(to);
    expect(tally(story.records())).toEqual(tally(madeBy(to)));
  });
});
