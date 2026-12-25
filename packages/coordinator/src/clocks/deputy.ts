import { giveUp, judgingQuestions } from '../components/deputy.ts';
import { anyOpenQuestion } from '../components/questions.ts';
import type { Ctx } from '../context.ts';
import type { Tx } from '../host.ts';

/**
 * A Question the deputy has had for longer than deputyJudgeMs is the user's (kb/plans/2026-12-24-autopilot/deputy.md):
 * offline, out of quota or stuck, whatever kept it. Nothing here takes a Question in their place, however long it waits.
 */
export function deputyClock(ctx: Ctx, tx: Tx, coordinatorId: string, now: string): void {
  if (!anyOpenQuestion(tx, coordinatorId)) return;
  const over = Date.parse(now) - ctx.limits.deputyJudgeMs;
  const late = judgingQuestions(tx, coordinatorId).filter(
    ({ deputy }) => deputy?.state === 'judging' && Date.parse(deputy.since) <= over,
  );
  if (!late.length) return;
  giveUp(tx, coordinatorId, late, now);
  ctx.changed(coordinatorId);
}
