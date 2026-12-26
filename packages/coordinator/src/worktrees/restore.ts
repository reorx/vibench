import { and, asc, eq } from 'drizzle-orm';
import { coordinatorRow, type Ctx } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import { WorkRuleError } from '../refusal.ts';
import { type CoordinatorRow, crdWorkers, type WorkerRow, type WorktreeRow } from '../schema.ts';
import type { WorktreeRestoreFailedContent } from '../types.ts';
import { restoreWorktree, standsNow } from './device.ts';
import { containsCwd, deviceWorktrees } from './records.ts';

// A session is resumed in the directory it began in (kb/plans/2026-12-25-coordinator-worktrees.md「重新启用 Worker、重新打开
// Coordinator」). Where that is a worktree that was recycled, the host has it brought back first, which waits for the
// device; reactivating and reopening are synchronous and look at what came of it.

interface Lost {
  name: string;
  /** Where the session runs. */
  path: string;
  problem: string;
}

function sessionTree(rows: WorktreeRow[], coordinator: CoordinatorRow, worker: WorkerRow) {
  return worker.worktree === null
    ? rows.find((row) => containsCwd(row.path, worker.cwd))
    : rows.find((row) => row.repoPath === coordinator.cwd && row.name === worker.worktree);
}

function lostWorktree(ctx: Ctx, row: WorktreeRow, worker: WorkerRow): Lost | null {
  const lost = { name: row.name, path: worker.cwd };
  if (worker.worktree !== null && row.path !== worker.cwd)
    return { ...lost, problem: `the worktree of this name is ${row.path} now` };
  return standsNow(ctx, row) ? null : { ...lost, problem: row.problem ?? 'the device was not asked' };
}

function workersInWorktrees(tx: Tx, coordinator: CoordinatorRow, status: WorkerRow['status']) {
  const rows = deviceWorktrees(tx, coordinator.deviceId, true);
  const workers = tx
    .select()
    .from(crdWorkers)
    .where(and(eq(crdWorkers.coordinatorId, coordinator.id), eq(crdWorkers.status, status)))
    .orderBy(asc(crdWorkers.name))
    .all();
  return workers.flatMap((worker) => {
    const row = sessionTree(rows, coordinator, worker);
    return row ? [{ worker, row }] : [];
  });
}

async function bringBack(ctx: Ctx, { worker, row }: { worker: WorkerRow; row: WorktreeRow }): Promise<void> {
  if (worker.worktree !== null && row.path !== worker.cwd) return;
  await restoreWorktree(ctx, row).catch((error: unknown) => {
    if (!(error instanceof WorkRuleError))
      ctx.log.error('a worktree could not be brought back', { worktree: row.name, error: String(error) });
  });
}

/** Before the user's words bring this archived Worker back: its worktree, when that is gone. */
export async function restoreWorkerWorktree(ctx: Ctx, id: string, name: string): Promise<void> {
  const coordinator = coordinatorRow(ctx.db, id);
  if (!coordinator) return;
  const found = workersInWorktrees(ctx.db, coordinator, 'archived').find(({ worker }) => worker.name === name);
  if (found) await bringBack(ctx, found);
}

/** Refuses to bring a Worker back whose session has nowhere to run. */
export function requireWorktree(ctx: Ctx, tx: Tx, id: string, worker: WorkerRow): void {
  const coordinator = coordinatorRow(tx, id)!;
  const row = sessionTree(deviceWorktrees(tx, coordinator.deviceId, true), coordinator, worker);
  const lost = row && lostWorktree(ctx, row, worker);
  if (lost)
    throw new CoordinatorsError(
      'not_allowed',
      `它的会话开在 worktree ${lost.name} 里，那个目录已经回收，没能在原处（${lost.path}）接回来：${lost.problem}`,
      'worktree_unavailable',
    );
}

/** Before a Coordinator is reopened: the worktrees that the sessions of its Workers go on in. */
export async function restoreWorktrees(ctx: Ctx, id: string): Promise<void> {
  const coordinator = coordinatorRow(ctx.db, id);
  if (coordinator?.status !== 'ended') return;
  // Each once, however many Workers share it: a second try right after the first would change nothing.
  const byPlace = new Map(workersInWorktrees(ctx.db, coordinator, 'active').map((pair) => [pair.row.path, pair]));
  for (const worker of byPlace.values()) await bringBack(ctx, worker);
}

/** On reopening: the Router is told of each that is not back, with the Workers it stops. */
export function tellLostWorktrees(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow, at: string): void {
  const lost = workersInWorktrees(tx, coordinator, 'active').flatMap(({ worker, row }) => {
    const found = lostWorktree(ctx, row, worker);
    return found ? [{ ...found, worker: worker.name }] : [];
  });
  for (const of of Map.groupBy(lost, ({ path }) => path).values()) {
    const { name, path, problem } = of[0]!;
    const workers = of.map(({ worker }) => worker);
    const content: WorktreeRestoreFailedContent = { event: 'worktree_restore_failed', name, path, workers, problem };
    appendEntry(ctx, tx, coordinator.id, {
      at,
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: 'act',
      links: workers,
      content: { ...content },
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
  }
}
