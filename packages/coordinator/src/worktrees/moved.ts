import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { Tx } from '../host.ts';
import { crdCoordinators, crdWorkers, crdWorktrees, crdWorktreeUses } from '../schema.ts';

// The folder of a Project is somewhere else on its device (kb/plans/2026-12-25-project-management/index.md「换文件夹」).
// The sessions keep where they ran, which is a fact of then: one whose directory is not the one written here is switched
// for a new one at the next input (workers/sessions.ts, control/router-harness.ts).

export interface ProjectMove {
  deviceId: string;
  hostTag: string;
  from: string;
  to: string;
}

/** Changes the directories written here; those of the sessions stay. All in the caller's transaction. */
export function projectMoved(tx: Tx, { deviceId, hostTag, from, to }: ProjectMove): string[] {
  const inside = (column: AnySQLiteColumn) => sql<boolean>`substr(${column}, 1, length(${from}) + 1) = ${from + '/'}`;
  const isOf = (column: AnySQLiteColumn) => or(eq(column, from), inside(column));
  const moved = (column: AnySQLiteColumn) => sql`${to} || substr(${column}, length(${from}) + 1)`;
  const coordinators = tx
    .select({ id: crdCoordinators.id })
    .from(crdCoordinators)
    .where(and(eq(crdCoordinators.hostTag, hostTag), eq(crdCoordinators.deviceId, deviceId), eq(crdCoordinators.cwd, from)));
  tx.update(crdWorkers)
    .set({ cwd: moved(crdWorkers.cwd) })
    .where(and(inArray(crdWorkers.coordinatorId, coordinators), isOf(crdWorkers.cwd)))
    .run();
  tx.update(crdCoordinators).set({ cwd: to }).where(inArray(crdCoordinators.id, coordinators)).run();
  const ofRepository = and(eq(crdWorktrees.deviceId, deviceId), eq(crdWorktrees.repoPath, from));
  const within = tx
    .update(crdWorktrees)
    .set({ path: moved(crdWorktrees.path) })
    .where(and(ofRepository, inside(crdWorktrees.path)))
    .returning({ path: crdWorktrees.path, recycledAt: crdWorktrees.recycledAt })
    .all();
  tx.update(crdWorktrees).set({ repoPath: to }).where(ofRepository).run();
  tx.update(crdWorktreeUses)
    .set({ repoPath: to })
    .where(and(eq(crdWorktreeUses.deviceId, deviceId), eq(crdWorktreeUses.repoPath, from)))
    .run();
  return within.filter(({ recycledAt }) => recycledAt === null).map(({ path }) => path);
}
