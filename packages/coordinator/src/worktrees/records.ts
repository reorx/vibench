import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm';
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
import { answerable, type RelatedUse } from './usage.ts';

// What is recorded of the worktrees (crd_worktrees, crd_worktree_uses), for the tools, the reads and the clock.

/** The key of a name in the repository of this Coordinator. */
export const worktreeKey = (
  { deviceId, cwd }: Pick<CoordinatorRow, 'deviceId' | 'cwd'>,
  name: string,
  repo = cwd,
): WorktreeKey => ({
  deviceId,
  repoPath: repo,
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

/** Project names are shared. Outside the project only show records this Coordinator participated in. */
export function visibleWorktrees(tx: Tx, c: CoordinatorRow, recycled = false) {
  const used = tx
    .selectDistinct({ repoPath: crdWorktreeUses.repoPath, name: crdWorktreeUses.worktree })
    .from(crdWorktreeUses)
    .where(eq(crdWorktreeUses.coordinatorId, c.id))
    .all();
  const keys = new Set(used.map(({ repoPath, name }) => worktreeId(worktreeKey(c, name, repoPath))));
  return deviceWorktrees(tx, c.deviceId, recycled)
    .filter((row) => row.repoPath === c.cwd || keys.has(worktreeId(row)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.repoPath.localeCompare(b.repoPath));
}

export function answerableForIdle(tx: Tx, row: WorktreeRow, uses: RelatedUse[]) {
  const c = crdCoordinators;
  return (
    answerable(row, uses) ??
    tx
      .select({ id: c.id })
      .from(c)
      .where(and(eq(c.deviceId, row.deviceId), eq(c.cwd, row.repoPath), eq(c.status, 'open')))
      .orderBy(desc(c.updatedAt), desc(c.id))
      .get()?.id ??
    null
  );
}

/** Every one that is there, of every repository. */
export function standingWorktrees(tx: Tx): WorktreeRow[] {
  return tx.select().from(crdWorktrees).where(isNull(crdWorktrees.recycledAt)).all();
}

export const containsCwd = (path: string, cwd: string): boolean => cwd === path || cwd.startsWith(path + '/');

/** Prefer a standing record, then the closest containing directory, then the most recent removal. */
export function deviceWorktrees(tx: Tx, deviceId: string, recycled = false): WorktreeRow[] {
  return tx
    .select()
    .from(crdWorktrees)
    .where(and(eq(crdWorktrees.deviceId, deviceId), recycled ? undefined : isNull(crdWorktrees.recycledAt)))
    .all()
    .sort(
      (a, b) =>
        Number(!!a.recycledAt) - Number(!!b.recycledAt) ||
        b.path.length - a.path.length ||
        (b.recycledAt ?? '').localeCompare(a.recycledAt ?? ''),
    );
}

/** Those that are there, or the recycled ones too, which this Worker made, was opened in or registered to use, by name. */
export function worktreesOfWorker(
  tx: Tx,
  coordinator: CoordinatorRow,
  worker: string,
  recycled = false,
): WorktreeRow[] {
  const names = tx
    .selectDistinct({ name: crdWorktreeUses.worktree, repoPath: crdWorktreeUses.repoPath })
    .from(crdWorktreeUses)
    .where(and(eq(crdWorktreeUses.coordinatorId, coordinator.id), eq(crdWorktreeUses.worker, worker)))
    .all()
    .map(({ name, repoPath }) => worktreeId(worktreeKey(coordinator, name, repoPath)));
  const session = tx
    .select({ cwd: crdWorkers.cwd })
    .from(crdWorkers)
    .where(and(eq(crdWorkers.coordinatorId, coordinator.id), eq(crdWorkers.name, worker)))
    .get();
  return deviceWorktrees(tx, coordinator.deviceId, recycled)
    .filter((row) => names.includes(worktreeId(row)) || (session && containsCwd(row.path, session.cwd)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The uses of these worktrees with how each Worker and Coordinator stands, by worktreeId, the earliest first. */
export function relatedUses(tx: Tx, rows: readonly WorktreeRow[]): Map<string, RelatedUse[]> {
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
  // Sessions opened with cwd may predate even the worktree's registration. Read once per batch, across projects.
  const byDevice = Map.groupBy(rows, (row) => row.deviceId);
  const sessions = tx
    .select({
      deviceId: crdCoordinators.deviceId,
      coordinatorId: crdWorkers.coordinatorId,
      title: crdCoordinators.title,
      status: crdCoordinators.status,
      endedAt: crdCoordinators.endedAt,
      worker: crdWorkers.name,
      cwd: crdWorkers.cwd,
      at: crdWorkers.createdAt,
      archivedAt: crdWorkers.archivedAt,
    })
    .from(crdWorkers)
    .innerJoin(crdCoordinators, eq(crdCoordinators.id, crdWorkers.coordinatorId))
    .where(inArray(crdCoordinators.deviceId, [...byDevice.keys()]))
    .all();
  for (const { deviceId, coordinatorId, title, status, endedAt, worker, cwd, at, archivedAt } of sessions) {
    for (const row of byDevice.get(deviceId)!) {
      if (!containsCwd(row.path, cwd)) continue;
      const of = uses.get(worktreeId(row))!;
      if (of.some((u) => u.how === 'opened' && u.coordinatorId === coordinatorId && u.worker === worker)) continue;
      of.push({
        coordinatorId,
        worker,
        how: 'opened',
        at,
        archivedAt,
        coordinator: { title, open: status === 'open', endedAt },
      });
    }
  }
  for (const of of uses.values()) of.sort((a, b) => a.at.localeCompare(b.at));
  return uses;
}

export function usesOf(tx: Tx, key: WorktreeKey | WorktreeRow): RelatedUse[] {
  const row = 'path' in key ? key : worktreeRow(tx, key);
  return row ? relatedUses(tx, [row]).get(worktreeId(row))! : [];
}
