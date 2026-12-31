import { failReviews, lookingAt, reviewsPlans } from '../autopilot/files.ts';
import { coordinatorRow } from '../context.ts';
import { giveUp, judgingQuestions } from '../components/deputy.ts';
import { archiveDeputy } from '../workers/deputy.ts';
import type { Ctx } from '../context.ts';
import type { Tx } from '../host.ts';

/**
 * A Question the deputy has had for longer than deputyJudgeMs is the user's (kb/plans/2026-12-24-autopilot/deputy.md):
 * offline, out of quota or stuck, whatever kept it. Nothing here takes a Question in their place, however long it waits.
 */
export function deputyClock(ctx: Ctx, tx: Tx, coordinatorId: string, now: string): void {
  const over = Date.parse(now) - ctx.limits.deputyJudgeMs;
  if (reviewsPlans(coordinatorRow(tx, coordinatorId)!.autopilotLevel))
    failReviews(ctx, tx, coordinatorId, lookingAt(tx, coordinatorId, over));
  const pending = judgingQuestions(tx, coordinatorId);
  const late = pending.filter(({ deputy }) => deputy && 'since' in deputy && Date.parse(deputy.since) <= over);
  if (!late.length) return;
  giveUp(tx, coordinatorId, late, now);
  if (pending.length === late.length && coordinatorRow(tx, coordinatorId)?.autopilotLevel === 'off')
    archiveDeputy(ctx, tx, coordinatorId);
  ctx.changed(coordinatorId);
}
