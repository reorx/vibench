import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { Tx } from '../host.ts';
import {
  type CoordinatorRow,
  crdCoordinators,
  crdWorkers,
  crdWorktrees,
  crdWorktreeUses,
  type WorktreeRow,
} from '../schema.ts';
import type { WorktreeKey } from '../store.ts';
import type { RelatedUse } from './usage.ts';

// What is recorded of the worktrees (crd_worktrees, crd_worktree_uses), for the tools, the reads and the clock.

/** The key of a name in the repository of this Coordinator. */
export const worktreeKey = ({ deviceId, cwd }: Pick<CoordinatorRow, 'deviceId' | 'cwd'>, name: string): WorktreeKey => ({
  deviceId,
  repoPath: cwd,
  name,
});

/** The key as one string, for what is kept in memory. */
export const worktreeId = ({ deviceId, repoPath, name }: WorktreeKey): string => `${deviceId}\n${repoPath}\n${name}`;

export function worktreeRow(tx: Tx, { deviceId, repoPath, name }: WorktreeKey): WorktreeRow | undefined {
  return tx
    .select()
    .from(crdWorktrees)
    .where(and(eq(crdWorktrees.deviceId, deviceId), eq(crdWorktrees.repoPath, repoPath), eq(crdWorktrees.name, name)))
    .get();
}

/** Those of the repository of this Coordinator, whoever made them, by name. */
export function projectWorktrees(
  tx: Tx,
  { deviceId, cwd }: Pick<CoordinatorRow, 'deviceId' | 'cwd'>,
  recycled = false,
): WorktreeRow[] {
  return tx
    .select()
    .from(crdWorktrees)
    .where(
      and(
        eq(crdWorktrees.deviceId, deviceId),
        eq(crdWorktrees.repoPath, cwd),
        recycled ? undefined : isNull(crdWorktrees.recycledAt),
      ),
    )
    .orderBy(asc(crdWorktrees.name))
    .all();
}

/** Every one that is there, of every repository. */
export function standingWorktrees(tx: Tx): WorktreeRow[] {
  return tx.select().from(crdWorktrees).where(isNull(crdWorktrees.recycledAt)).all();
}

/** Those that are there, or the recycled ones too, which this Worker made, was opened in or registered to use, by name. */
export function worktreesOfWorker(
  tx: Tx,
  coordinator: CoordinatorRow,
  worker: string,
  recycled = false,
): WorktreeRow[] {
  const names = tx
    .selectDistinct({ name: crdWorktreeUses.worktree })
    .from(crdWorktreeUses)
    .where(and(eq(crdWorktreeUses.coordinatorId, coordinator.id), eq(crdWorktreeUses.worker, worker)))
    .all()
    .map(({ name }) => name);
  return names.length ? projectWorktrees(tx, coordinator, recycled).filter(({ name }) => names.includes(name)) : [];
}

/** The uses of these worktrees with how each Worker and Coordinator stands, by worktreeId, the earliest first. */
export function relatedUses(tx: Tx, rows: readonly WorktreeKey[]): Map<string, RelatedUse[]> {
  const uses = new Map<string, RelatedUse[]>(rows.map((row) => [worktreeId(row), []]));
  if (!rows.length) return uses;
  const u = crdWorktreeUses;
  const places = Map.groupBy(rows, ({ deviceId, repoPath }) => `${deviceId}\n${repoPath}`);
  const wanted = or(
    ...[...places.values()].map((of) =>
      and(
        eq(u.deviceId, of[0]!.deviceId),
        eq(u.repoPath, of[0]!.repoPath),
        inArray(
          u.worktree,
          of.map(({ name }) => name),
        ),
      ),
    ),
  );
  const found = tx
    .select({
      use: u,
      title: crdCoordinators.title,
      status: crdCoordinators.status,
      endedAt: crdCoordinators.endedAt,
      archivedAt: crdWorkers.archivedAt,
    })
    .from(u)
    .innerJoin(crdCoordinators, eq(crdCoordinators.id, u.coordinatorId))
    .leftJoin(crdWorkers, and(eq(crdWorkers.coordinatorId, u.coordinatorId), eq(crdWorkers.name, u.worker)))
    .where(wanted)
    .orderBy(asc(u.at), asc(u.coordinatorId), asc(u.worker), asc(u.how))
    .all();
  for (const { use, title, status, endedAt, archivedAt } of found)
    uses.get(worktreeId({ ...use, name: use.worktree }))!.push({
      coordinatorId: use.coordinatorId,
      worker: use.worker,
      how: use.how,
      at: use.at,
      coordinator: { title, open: status === 'open', endedAt },
      archivedAt,
    });
  return uses;
}

export const usesOf = (tx: Tx, key: WorktreeKey): RelatedUse[] => relatedUses(tx, [key]).get(worktreeId(key))!;
