import type { Level } from './day.ts';
import { artifactId, parseArtifactId, reportKind } from '../components/artifacts.ts';
import { settle } from '../components/deputy.ts';
import { entriesAbout, latestVersion, reviewed, reviewRows, standing } from '../components/reviews.ts';
import { coordinatorRow, type Ctx } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import type { Tx } from '../host.ts';
import { putReview } from '../store.ts';
import type { DeputyReview } from '../types.ts';

export const reviewsPlans = (level: Level) => level === 'mid' || level === 'high';
type Choices = DeputyReview['choices'];

export function lookingAt(tx: Tx, id: string, through?: number) {
  return reviewRows(tx, id).flatMap(({ n, deputy }) =>
    deputy?.state === 'looking' && (through === undefined || Date.parse(deputy.since) <= through)
      ? [artifactId(n, deputy.version)]
      : [],
  );
}

/** Hand off one batch. A newer submission supersedes a pending or completed look, not the user's request. */
export function beginReviews(tx: Tx, id: string, at: string, only?: number[]) {
  const files: string[] = [];
  for (const { n, coordinatorId: _, ...row } of reviewRows(tx, id)) {
    if (row.state !== 'waiting' || (only && !only.includes(n))) continue;
    const file = latestVersion(tx, id, n);
    if (row.deputy?.version === file.version) continue;
    if (reportKind(file) !== 'plan' || file.clearedAt) {
      if (row.deputy) putReview(tx, id, n, { ...row, deputy: null, dueEntry: null });
      continue;
    }
    const ref = artifactId(n, file.version);
    const previous = entriesAbout(tx, id, n).findLast(
      (e) => e.kind === 'system.event' && e.content.event === 'file_reviewed' && e.content.id === ref,
    );
    if (previous) continue;
    putReview(tx, id, n, {
      ...row,
      dueEntry: null,
      deputy: { state: 'looking', version: file.version, since: at, choices: [] },
    });
    files.push(ref);
  }
  return files;
}

export function stopReviews(tx: Tx, id: string) {
  for (const { n, coordinatorId: _, ...row } of reviewRows(tx, id))
    if (row.deputy?.state === 'looking') putReview(tx, id, n, { ...row, deputy: null });
}

/** The only start for this version. A late result cannot undo what the user said. */
export function finishReview(ctx: Ctx, tx: Tx, id: string, ref: string, choices?: Choices) {
  const { n, version } = parseArtifactId(ref)!;
  const row = standing(tx, id, n);
  if (row?.state !== 'waiting' || row.deputy?.state !== 'looking' || row.deputy.version !== version) return 'stale';
  const level = coordinatorRow(tx, id)!.autopilotLevel;
  const file = latestVersion(tx, id, n);
  if (!reviewsPlans(level) || file.version !== version) return 'stale';
  const allowed = new Set(file.page?.items.filter((item) => item.result === 'needs_user').map((item) => item.id));
  for (const choice of choices ?? []) if (!allowed.delete(choice.item)) return 'invalid';
  const review: DeputyReview = { ...row.deputy, state: choices ? 'done' : 'failed', choices: choices ?? [] };
  const leave = review.choices.filter((choice) => settle(level, { ...choice, sure: 0 }, false) !== 'take');
  const content = { event: 'file_reviewed', id: ref, leave, ...(!choices && { failed: true }), reviewSnapshot: review };
  const seq = appendEntry(ctx, tx, id, {
    at: ctx.now(),
    kind: 'system.event',
    from: 'system',
    to: 'router',
    expects: 'act',
    links: [ref],
    content,
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
  reviewed(tx, id, { seq, kind: 'system.event', content }, [ref]);
  return 'accepted';
}

export function failReviews(ctx: Ctx, tx: Tx, id: string, files = lookingAt(tx, id)) {
  for (const ref of files) finishReview(ctx, tx, id, ref);
}

export function leftChoice(tx: Tx, id: string, ref: string, item: string) {
  const { n, version } = parseArtifactId(ref)!;
  const row = standing(tx, id, n);
  if (!row?.dueEntry || row.deputy?.version !== version) return;
  const event = entriesAbout(tx, id, n).find((e) => e.seq === row.dueEntry);
  return (event?.content.leave as Choices | undefined)?.find((c) => c.item === item);
}
