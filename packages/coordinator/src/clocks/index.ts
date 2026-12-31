import { eq } from 'drizzle-orm';
import type { Ctx } from '../context.ts';
import type { Tx } from '../host.ts';
import { crdCoordinators } from '../schema.ts';
import { autopilotClock } from './autopilot.ts';
import { btwArchiveClock } from './btw-archive.ts';
import { deputyClock } from './deputy.ts';
import { fileCheckClock } from './file-check.ts';
import { flagCheckClock } from './flag-check.ts';
import { idleClock } from './idle.ts';
import { quotaAlertClock } from './quota-alert.ts';
import { questionClock } from './questions.ts';
import { quietClock } from './quiet.ts';
import { reminderClock } from './reminders.ts';
import { type RoundReads, roundReads } from './round.ts';
import { stallClock } from './stall.ts';
import { taskCheckClock } from './task-check.ts';
import { waitClock } from './wait.ts';

// The clocks of 10b (kb/plans/coordinator/clocks-and-recovery.md「时钟」): reminders, stalls, Workers waiting for
// background tasks, idle Workers, Questions the deputy did not judge, Questions waiting, nothing moving, Tasks nobody
// works on, Flags nobody updates, files for the user they have not opened, a quota that runs low. tick (control/kick.ts) runs a round after the Router's clock; a round
// runs at most every clockEveryMs, whatever tick's pace: when the last one ran is this instance's own, in
// memory (ctx.clocksRanAt), and losing it only runs a round early, each clock keeping its next time in the
// data (K12). A round runs each open coordinator's clocks in order, each in a transaction of its own: one
// that throws is logged and costs only itself that round. The quiet runs after those, so what they just
// wrote counts as something moving; the checks of the Tasks, the Flags and the files and the quota alerts run last, and for the quiet nothing moves by them. The clocks never reach a session themselves (test/boundaries.test.ts):
// what they know of one comes from reads.ts, once for the clocks of a round (round.ts), and the work layer.

export type ClockName =
  | 'reminders'
  | 'stall'
  | 'wait'
  | 'idle'
  | 'autopilot'
  | 'deputy'
  | 'quiet'
  | 'taskCheck'
  | 'flagCheck'
  | 'fileCheck'
  | 'quotaAlert'
  | 'btwArchive';

export interface Clock {
  name: ClockName;
  prepare?(ctx: Ctx, reads: RoundReads): void;
  /**
   * One coordinator's turn of the clock, in the round's transaction for it; now: the round's time (ISO); reads:
   * what the clocks of this round share.
   */
  run(ctx: Ctx, tx: Tx, coordinatorId: string, now: string, reads: RoundReads): void;
}

export interface HostClock {
  name: 'questions';
  run(ctx: Ctx, tx: Tx, now: string): void;
}

export const HOST_CLOCKS: readonly HostClock[] = [{ name: 'questions', run: questionClock }];

export const CLOCKS: readonly Clock[] = [
  { name: 'reminders', run: reminderClock },
  { name: 'stall', run: stallClock },
  { name: 'wait', run: waitClock },
  { name: 'idle', prepare: (ctx, reads) => reads.idle(ctx.db), run: idleClock },
  { name: 'autopilot', run: autopilotClock },
  // Before the Questions: what it leaves waits for the user from this round.
  { name: 'deputy', run: deputyClock },
  { name: 'quiet', run: quietClock },
  { name: 'taskCheck', prepare: (ctx, reads) => reads.tasks(ctx.db), run: taskCheckClock },
  { name: 'flagCheck', run: flagCheckClock },
  { name: 'fileCheck', run: fileCheckClock },
  { name: 'quotaAlert', run: quotaAlertClock },
  { name: 'btwArchive', run: btwArchiveClock },
];

/**
 * A round of the clocks at now, unless the last one was less than clockEveryMs before it (0: every time). A
 * now earlier than the last round (the clock set back) runs one and counts from there.
 */
export function runClocks(ctx: Ctx, now: string): void {
  if (ctx.closed) return;
  const at = Date.parse(now);
  const last = ctx.clocksRanAt;
  if (last !== null && at >= last && at - last < ctx.limits.clockEveryMs) return;
  ctx.clocksRanAt = at;
  const open = ctx.db
    .select({ id: crdCoordinators.id })
    .from(crdCoordinators)
    .where(eq(crdCoordinators.status, 'open'))
    .all();
  for (const { id } of open) {
    const reads = roundReads(ctx, id, now);
    for (const clock of ctx.clocks) {
      if (ctx.closed) return;
      try {
        clock.prepare?.(ctx, reads);
        ctx.db.transaction((tx) => clock.run(ctx, tx, id, now, reads));
      } catch (error) {
        ctx.log.error('a clock of a coordinator failed', {
          coordinatorId: id,
          clock: clock.name,
          error: String(error),
        });
      }
    }
  }
  // Include everything the deputies handed back in this round.
  for (const clock of ctx.hostClocks) {
    if (ctx.closed) return;
    try {
      ctx.db.transaction((tx) => clock.run(ctx, tx, now));
    } catch (error) {
      ctx.log.error('a host clock failed', { clock: clock.name, error: String(error) });
    }
  }
}
