import { expect, it } from '@vibench/test-kit';
import { CoordinatorsError } from '../src/index.ts';
import type { EntryRow } from '../src/schema.ts';
import type { RouterInterruptedContent } from '../src/types.ts';
import { directWorld, NAME } from './support/direct.ts';
import { fc, runs } from './support/property.ts';
import type { Ending } from './support/scripted-router.ts';

// The user speaking, cancelling and stopping the Router, a Worker replying, turns ending in every way, the server
// restarting and time passing, in any order (kb/plans/2026-12-23-router-interrupt/index.md): words not cancelled are
// given once; whatever else a stopped batch had to handle is in what a later batch carries of it, until one is done
// with it; a stopped batch is never sent again; one batch at a time.

const DECISION = { chose: 'Stripe', why: 'they use it', links: ['E:1'] };

const ENDS = {
  replied: { replied: 'done' },
  interrupted: { failed: 'interrupted', sawTurnEnd: true },
  lost: { failed: 'session_lost' },
  uncertain: { uncertain: true },
} satisfies Record<string, Ending>;

type Op =
  | { say: 'router' | 'worker' }
  | { cancel: number }
  | { end: keyof typeof ENDS }
  | { pass: number }
  | 'stop'
  | 'write'
  | 'workerReplies'
  | 'restart';

const op: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ say: fc.constantFrom('router', 'worker') }) },
  { weight: 1, arbitrary: fc.record({ cancel: fc.nat({ max: 1 }) }) },
  { weight: 5, arbitrary: fc.record({ end: fc.constantFrom('replied', 'interrupted', 'interrupted', 'interrupted', 'lost', 'uncertain') }) },
  // Short of the grace, past it, past the wait for the user.
  { weight: 2, arbitrary: fc.record({ pass: fc.constantFrom(4_000, 16_000, 301_000) }) },
  { weight: 7, arbitrary: fc.constant('stop' as const) },
  { weight: 4, arbitrary: fc.constant('write' as const) },
  { weight: 4, arbitrary: fc.constant('workerReplies' as const) },
  { weight: 1, arbitrary: fc.constant('restart' as const) },
) as fc.Arbitrary<Op>;

const record = (entry: EntryRow) =>
  entry.content.event === 'router_interrupted' ? (entry.content as unknown as RouterInterruptedContent) : null;

async function run(ops: Op[]) {
  const t = await directWorld();
  const { w, id, router } = t;
  const first = w.batches(id).length;
  const said: { seq: number; to: 'router' | 'worker'; mark: string; cancelled: boolean }[] = [];
  const seen = { stopped: 0, refused: 0 };
  let replies = 0;
  /** The attempt the package waits for: one it replaced is not played, its session counts for nothing. */
  const open = () => {
    const attempt = w.attempts(id).find((each) => each.endedAt === null);
    return attempt && router.sent.find((sent) => sent.inputId === attempt.inputId && !sent.played);
  };
  const end = async (how: Ending) => {
    const sent = open();
    if (sent) router.play({ end: how }, sent);
    await w.settle();
  };
  for (const step of ops) {
    if (step === 'stop') {
      const batch = w.batches(id).at(-1)!;
      if (w.coordinator(id).routerState === 'processing')
        expect(w.coordinators.interruptRouter(id, batch.n)).toEqual({ interrupting: true });
    } else if (step === 'write') {
      const sent = open();
      const asked = w.coordinator(id).routerInterrupt !== null;
      if (sent) expect(w.call(id, 'record_decision', DECISION, sent.sessionId).ok).toBe(!asked);
      if (sent && asked) seen.refused += 1;
    } else if (step === 'workerReplies') await t.reply(`reply ${++replies}`);
    else if (step === 'restart') w.restart();
    else if ('say' in step) {
      const mark = `qzx-${said.length}-words`;
      said.push({ seq: w.say(id, step.say === 'worker' ? `@${NAME} ${mark}` : mark), to: step.say, mark, cancelled: false });
    } else if ('cancel' in step) {
      const message = said.at(-1 - step.cancel);
      if (message)
        try {
          w.coordinators.cancelMessage(id, message.seq);
          message.cancelled = true;
        } catch (error) {
          if (!(error instanceof CoordinatorsError)) throw error;
        }
    } else if ('end' in step) await end(ENDS[step.end]);
    else await w.tick(step.pass);
    await w.settle();
    expect(w.batches(id).filter((batch) => batch.state === 'processing').length).toBeLessThanOrEqual(1);
  }
  // Everything still to do gets done: retries, the wait for the user over, what was left. Out of retries, the Router
  // waits for the user's own.
  for (let n = 0; n < 6; n += 1) {
    if (w.coordinator(id).routerState === 'stopped') w.retry(id);
    await w.tick(301_000);
    await end(ENDS.replied);
  }
  return { t, said, first, seen };
}

const draws = Array.from({ length: 24 }, (_, nth) => nth);
const reached = { interrupted: 0, left: 0, refused: 0, twice: 0 };

it.each(draws)('draw %i: nothing is lost or done twice, wherever the user stops the Router', async (nth) => {
  await fc.assert(
    fc.asyncProperty(fc.array(op, { minLength: 20, maxLength: 45 }), async (ops) => {
      const { t, said, first, seen } = await run(ops);
      const { w, id } = t;
      const batches = w.batches(id).slice(first);
      const thread = w.thread(id);
      expect(w.coordinator(id)).toMatchObject({ routerState: 'idle', routerInterrupt: null });
      expect(batches.filter((batch) => batch.state === 'processing')).toEqual([]);
      for (const message of said.filter((each) => each.to === 'router'))
        expect({ ...message, times: batches.filter((batch) => batch.text.includes(message.mark)).length }).toEqual({
          ...message,
          times: message.cancelled ? 0 : 1,
        });
      const stopped = new Set(batches.filter((batch) => batch.state === 'interrupted').map((batch) => batch.n));
      for (const n of stopped) {
        // Interrupted is the last of it.
        expect(w.attempts(id).filter((attempt) => attempt.batch === n).at(-1)!.outcome).toBe('interrupted');
        expect(thread.filter((entry) => record(entry)?.batch === n)).toHaveLength(1);
      }
      // What each entry the Router must act on came to: a batch that is done had it, itself or as what was left.
      const handled = new Map<number, number>();
      for (const entry of thread) {
        if (entry.inBatch === null || stopped.has(entry.inBatch)) continue;
        for (const seq of [entry.seq, ...(record(entry)?.left ?? [])]) handled.set(seq, (handled.get(seq) ?? 0) + 1);
      }
      for (const entry of thread) {
        if (entry.expects !== 'act' && entry.expects !== 'reply') continue;
        const at = entry.inBatch;
        if (entry.held === 'dropped') continue;
        expect(at, `E:${entry.seq}`).not.toBeNull();
        const own = record(entry) !== null || (entry.kind === 'user.message' && stopped.has(at!));
        if (own) continue;
        expect({ seq: entry.seq, times: handled.get(entry.seq) }).toEqual({ seq: entry.seq, times: 1 });
      }
      // The words of a stopped batch are named to a later one, which may be stopped as well.
      for (const entry of thread)
        if (entry.kind === 'user.message' && entry.to === 'router' && entry.inBatch !== null && stopped.has(entry.inBatch))
          expect(thread.some((each) => record(each)?.words.includes(entry.seq))).toBe(true);
      reached.interrupted += stopped.size;
      reached.refused += seen.refused;
      reached.left += thread.filter((entry) => record(entry)?.left.length).length;
      reached.twice += [...stopped].filter((n) => stopped.has(n + 1)).length;
    }),
    // A path of one number starts at that draw of the seed's.
    { numRuns: runs(1), path: String(nth) },
  );
});

it('the draws above do reach what they are about', () => {
  for (const [what, times] of Object.entries(reached)) expect({ what, enough: times > 3 }).toEqual({ what, enough: true });
});
