import type { WorktreeRow, WorktreeUseRow } from '../schema.ts';

// Who uses a worktree, and since when nobody does (kb/plans/2026-12-25-coordinator-worktrees.md「删除和定期回收」). Pure:
// what is asked of the tables is in records.ts.

/** The Router that made it is no user: it has no session anywhere near. */
export const ROUTER = 'router';

/** A use of a worktree, and how the Worker and its Coordinator stand now. */
export interface RelatedUse extends Pick<WorktreeUseRow, 'coordinatorId' | 'worker' | 'how' | 'at'> {
  coordinator: { title: string | null; open: boolean; endedAt: string | null };
  /** When the Worker was archived; null: it is active, or it is the Router. */
  archivedAt: string | null;
}

export const MERGED_GRACE_MS = 60 * 60_000;

/** The long timeout still applies to a tree made in advance, and to reminders and occupied directories. */
export function recycleTime(
  row: Pick<WorktreeRow, 'createdAt'>,
  uses: readonly RelatedUse[],
  after: number,
  now: number,
) {
  const since = idleSince(row, uses);
  const elapsed = since === null ? -1 : now - Date.parse(since);
  const expired = elapsed >= after;
  const workedIn = uses.some((use) => use.worker !== ROUTER);
  return { since, expired, ready: expired || (workedIn && elapsed >= MERGED_GRACE_MS) };
}

/** Whether this is a Worker that may still go on in it: not archived, in an open Coordinator. */
export const inUse = (use: RelatedUse): boolean =>
  use.worker !== ROUTER && use.coordinator.open && use.archivedAt === null;

/** When a Worker had no more to do with it: archived, or its Coordinator ended, whichever was first. */
function stoppedAt({ worker, archivedAt, coordinator: { endedAt } }: RelatedUse): string | null {
  if (worker === ROUTER) return null;
  return archivedAt !== null && endedAt !== null && endedAt < archivedAt ? endedAt : (archivedAt ?? endedAt);
}

/**
 * Since when nobody has used it; null: somebody does. The latest of when it was made, when somebody began to use it and
 * when the last Worker stopped.
 */
export function idleSince(row: Pick<WorktreeRow, 'createdAt'>, uses: readonly RelatedUse[]): string | null {
  if (uses.some(inUse)) return null;
  const times = uses.flatMap((use) => [use.at, stoppedAt(use)]);
  return times.reduce<string>((latest, at) => (at !== null && at > latest ? at : latest), row.createdAt);
}

export interface User {
  coordinatorId: string;
  title: string | null;
  worker: string;
  /** Its session runs in it, whatever else it did with it. */
  opened: boolean;
}

/**
 * Who keeps this Coordinator from removing it: the active Workers with their session in it, and those of another open
 * Coordinator that made it or registered to use it. Its own Workers that only registered do not: it knows of them.
 */
export function removalBlockers(uses: readonly RelatedUse[], coordinatorId: string): User[] {
  const blockers = new Map<string, User>();
  for (const use of uses.filter(inUse)) {
    const opened = use.how === 'opened';
    if (!opened && use.coordinatorId === coordinatorId) continue;
    const key = use.coordinatorId + '/' + use.worker;
    blockers.set(key, {
      coordinatorId: use.coordinatorId,
      title: use.coordinator.title,
      worker: use.worker,
      opened: opened || (blockers.get(key)?.opened ?? false),
    });
  }
  return [...blockers.values()];
}

/** The Coordinator that is told about it: the one that made it, else the last to use it, of the open ones. null: none is. */
export function answerable(row: Pick<WorktreeRow, 'coordinatorId'>, uses: readonly RelatedUse[]): string | null {
  const open = uses.filter((use) => use.coordinator.open);
  if (open.some((use) => use.coordinatorId === row.coordinatorId)) return row.coordinatorId;
  return (
    open.reduce<RelatedUse | null>((last, use) => (last && last.at >= use.at ? last : use), null)?.coordinatorId ?? null
  );
}

/**
 * Whether nothing is lost with it, by what git says now: all of it committed, and the branch in its target. Neither
 * directory nor branch left: there is nothing.
 */
export function safeToRecycle(seen: NonNullable<WorktreeRow['observation']>): boolean {
  if (!seen.exists && !seen.branchExists) return true;
  return seen.integrated === true && !seen.dirty;
}
