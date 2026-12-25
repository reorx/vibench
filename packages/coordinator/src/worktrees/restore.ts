import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { coordinatorRow, type Ctx } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import { WorkRuleError } from '../refusal.ts';
import { type CoordinatorRow, crdWorkers, type WorkerRow } from '../schema.ts';
import type { WorktreeRestoreFailedContent } from '../types.ts';
import { restoreWorktree, standsNow } from './device.ts';
import { worktreeKey, worktreeRow } from './records.ts';

// A session is resumed in the directory it began in (kb/plans/2026-12-25-coordinator-worktrees.md「重新启用 Worker、重新打开
// Coordinator」). Where that is a worktree that was recycled, the host has it brought back first, which waits for the
// device; reactivating and reopening are synchronous and look at what came of it.

interface Lost {
  name: string;
  /** Where the session runs. */
  path: string;
  problem: string;
}

/** The worktree the Worker's session runs in, when it is not there; null: it is, or the session runs in none. */
function lostWorktree(
  ctx: Ctx,
  tx: Tx,
  coordinator: CoordinatorRow,
  { worktree, cwd }: Pick<WorkerRow, 'worktree' | 'cwd'>,
): Lost | null {
  const row = worktree === null ? undefined : worktreeRow(tx, worktreeKey(coordinator, worktree));
  if (!row) return null;
  const lost = { name: row.name, path: cwd };
  if (row.path !== cwd) return { ...lost, problem: `the worktree of this name is ${row.path} now` };
  return standsNow(ctx, row) ? null : { ...lost, problem: row.problem ?? 'the device was not asked' };
}

/** Those with their session in a worktree, by name. */
function workersInWorktrees(tx: Tx, coordinatorId: string, status: WorkerRow['status']): WorkerRow[] {
  const of = and(eq(crdWorkers.coordinatorId, coordinatorId), eq(crdWorkers.status, status));
  return tx
    .select()
    .from(crdWorkers)
    .where(and(of, isNotNull(crdWorkers.worktree)))
    .orderBy(asc(crdWorkers.name))
    .all();
}

/** Has it brought back where the session runs; what the device refuses stays in its record. */
async function bringBack(ctx: Ctx, coordinator: CoordinatorRow, worker: WorkerRow): Promise<void> {
  const key = worktreeKey(coordinator, worker.worktree!);
  if (worktreeRow(ctx.db, key)?.path !== worker.cwd) return;
  await restoreWorktree(ctx, key).catch((error: unknown) => {
    if (!(error instanceof WorkRuleError))
      ctx.log.error('a worktree could not be brought back', { worktree: key.name, error: String(error) });
  });
}

/** Before the user's words bring this archived Worker back: its worktree, when that is gone. */
export async function restoreWorkerWorktree(ctx: Ctx, id: string, name: string): Promise<void> {
  const coordinator = coordinatorRow(ctx.db, id);
  const worker = workersInWorktrees(ctx.db, id, 'archived').find((row) => row.name === name);
  if (coordinator && worker) await bringBack(ctx, coordinator, worker);
}

/** Refuses to bring a Worker back whose session has nowhere to run. */
export function requireWorktree(ctx: Ctx, tx: Tx, id: string, worker: WorkerRow): void {
  const lost = lostWorktree(ctx, tx, coordinatorRow(tx, id)!, worker);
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
  const byPlace = new Map(workersInWorktrees(ctx.db, id, 'active').map((worker) => [worker.cwd, worker]));
  for (const worker of byPlace.values()) await bringBack(ctx, coordinator, worker);
}

/** On reopening: the Router is told of each that is not back, with the Workers it stops. */
export function tellLostWorktrees(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow, at: string): void {
  const lost = workersInWorktrees(tx, coordinator.id, 'active').flatMap((worker) => {
    const found = lostWorktree(ctx, tx, coordinator, worker);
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
