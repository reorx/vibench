import { and, eq } from 'drizzle-orm';
import { notProgramWorker } from '../components/deputy.ts';
import { pageKind } from '@vibench/prompts';
import { taskInHand } from '../components/artifact-about.ts';
import { allArtifacts, artifactId } from '../components/artifacts.ts';
import { accepts, reviewRows } from '../components/reviews.ts';
import { latestVersions, unopened } from '../components/unopened.ts';
import { coordinatorRow, type Ctx, type FileCheckLimits, fileCheckLimits } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import { pageCounts } from '../files/acceptance-page.ts';
import type { Tx } from '../host.ts';
import { crdWorkers, type ArtifactRow, type ReviewRow } from '../schema.ts';
import { listArtifacts, updateCoordinator } from '../store.ts';
import type { FileCheckContent } from '../types.ts';
import { lastLook, lookDue, workMsBetween } from './work-hours.ts';

// kb/plans/2026-12-25-unreviewed-artifacts. The files submitted for the user are looked at once every fileCheckMs of
// their working time, at a pace of its own beside the check of the Flags (flag-check.ts). A look finds those the user
// has not opened and nobody asked them to look at, submitted at least that long before, and tells the Router of them in
// one record; nothing is written when it finds none. A version is told once: a file has nothing to close, and one the
// Router leaves stays marked for the user.

type File = Pick<
  ArtifactRow,
  'n' | 'version' | 'kind' | 'forUser' | 'openedAt' | 'clearedAt' | 'checkListedAt' | 'createdAt'
> & {
  page: unknown;
};
type Review = Pick<ReviewRow, 'n' | 'state' | 'version'>;

interface FileFound<F> {
  file: F;
  /** What the user did with an earlier version; null: nothing. */
  dealt: { state: 'lgtm' | 'read' | 'comments'; version: number } | null;
}

/** What a look finds among the files, in their order. files: every version of each. */
export function fileCheckOf<F extends File>(
  files: readonly F[],
  reviews: readonly Review[],
  now: string,
  { fileCheckMs, workHours, timeZone }: FileCheckLimits,
): FileFound<F>[] {
  const latest = latestVersions(files);
  const reviewed = new Map(reviews.map((review) => [review.n, review]));
  return files.flatMap((file): FileFound<F>[] => {
    if (!unopened(file, latest.get(file.n)!) || file.checkListedAt !== null) return [];
    if (workMsBetween(Date.parse(file.createdAt), Date.parse(now), workHours, timeZone) < fileCheckMs) return [];
    const review = reviewed.get(file.n);
    if (!review) return [{ file, dealt: null }];
    const { state, version } = review;
    // Waiting, shelved or taken back: someone settled whether the user looks at it, whichever version that was.
    if ((!accepts(state) && state !== 'comments') || version >= file.version) return [];
    return [{ file, dealt: { state, version } }];
  });
}

export function fileCheckClock(ctx: Ctx, tx: Tx, coordinatorId: string, now: string): void {
  const row = coordinatorRow(tx, coordinatorId)!;
  const limits = fileCheckLimits(ctx, row);
  if (!lookDue(lastLook(row, row.fileCheckedAt), now, limits.fileCheckMs, limits)) return;

  updateCoordinator(tx, coordinatorId, { fileCheckedAt: now });
  const due = fileCheckOf(allArtifacts(tx, coordinatorId), reviewRows(tx, coordinatorId), now, limits);
  if (!due.length) return;
  // Check the latest version first, so excluding a side answer never brings an older version back.
  const managed = new Set(
    tx
      .select({ name: crdWorkers.name })
      .from(crdWorkers)
      .where(and(eq(crdWorkers.coordinatorId, coordinatorId), notProgramWorker()))
      .all()
      .map(({ name }) => name),
  );
  const found = due.filter(({ file }) => managed.has(file.worker));
  if (!found.length) return;
  listArtifacts(
    tx,
    coordinatorId,
    found.map(({ file }) => file),
    now,
  );
  const taskOf = taskInHand(tx, coordinatorId);
  const content: FileCheckContent = {
    event: 'file_check',
    everyMs: limits.fileCheckMs,
    files: found.map(({ file, dealt }) => {
      const task = taskOf(file.worker, file.entry, file.createdAt);
      return {
        id: artifactId(file.n, file.version),
        page: file.page && { kind: pageKind(file.page), ...pageCounts(file.page) },
        task: task ? { id: 'T' + task.n, status: task.status } : null,
        submittedAt: file.createdAt,
        dealt: dealt && { id: artifactId(file.n, dealt.version), state: dealt.state },
      };
    }),
  };
  appendEntry(ctx, tx, coordinatorId, {
    at: now,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'act',
    links: content.files.map(({ id }) => id),
    content: { ...content },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}
