import { guidelineChanges, guidelinesProblem } from '@vibench/prompts';
import { appendEntry } from '../control/thread.ts';
import type { Ctx } from '../context.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import type { CoordinatorRow } from '../schema.ts';
import { updateCoordinator } from '../store.ts';
import type { GuidelinesChangedContent } from '../types.ts';

/**
 * The one place that writes a Coordinator's own guidelines (kb/plans/2026-12-24-autopilot/guidelines.md), for the user
 * and for the Router. was: the list the change was made to; when it is another by now, nothing is written. The user's
 * change is told to the Router with the whole list. Its own is on the Thread for the user only: the tool has answered.
 */
export function writeGuidelines(
  ctx: Ctx,
  tx: Tx,
  row: CoordinatorRow,
  { lines, was, by }: { lines: readonly string[]; was: readonly string[]; by: GuidelinesChangedContent['by'] },
): void {
  const held = row.ownGuidelines ?? [];
  if (guidelineChanges(held, was).length)
    throw new CoordinatorsError('not_allowed', 'the guidelines were changed meanwhile', 'guidelines_changed');
  const problem = guidelinesProblem(lines);
  if (problem) throw new CoordinatorsError('invalid_guidelines', `the guidelines cannot be kept: ${problem.kind}`);
  const changes = guidelineChanges(held, lines);
  if (!changes.length) return;
  const at = ctx.now();
  updateCoordinator(tx, row.id, { ownGuidelines: lines.length ? [...lines] : null, updatedAt: at });
  const told = by === 'user';
  appendEntry(ctx, tx, row.id, {
    at,
    kind: 'system.event',
    from: 'system',
    to: told ? 'router' : null,
    expects: told ? 'info' : null,
    links: [],
    content: { event: 'guidelines_changed', by, lines: [...lines], changes } satisfies GuidelinesChangedContent,
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}
