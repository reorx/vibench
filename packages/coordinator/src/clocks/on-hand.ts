import { and, eq, inArray, max } from 'drizzle-orm';
import { crdAssignments, crdTasks } from '../schema.ts';
import type { Tx } from '../host.ts';
import { kept } from '../kept.ts';
import { unfinishedTasks, workersByTask } from '../components/tasks.ts';

// What the stall and idle records list as a Worker's Tasks: those assigned to it and not done yet.

/** The Tasks not done or dropped each active Worker is assigned to, as T<n>, in order, by name; none: absent. */
export function tasksByHolder(tx: Tx, coordinatorId: string): Map<string, string[]> {
  const workers = workersByTask(tx, coordinatorId);
  const onHand = new Map<string, string[]>();
  for (const { n } of unfinishedTasks(tx, coordinatorId))
    for (const name of workers.get(n) ?? []) onHand.set(name, [...(onHand.get(name) ?? []), 'T' + n]);
  return onHand;
}

export function tasksOnHand(tx: Tx, coordinatorId: string, worker: string): string[] {
  return tasksByHolder(tx, coordinatorId).get(worker) ?? [];
}

/** Last completion or drop across all Tasks ever assigned to each Worker, by name. */
export function lastTaskClosed(tx: Tx, coordinatorId: string): Map<string, string | null> {
  return kept(tx, coordinatorId, 'tasksClosed', ['crdTasks', 'crdAssignments'], () => readTasksClosed(tx, coordinatorId));
}
function readTasksClosed(tx: Tx, coordinatorId: string): Map<string, string | null> {
  const rows = tx
    .select({ name: crdAssignments.worker, at: max(crdTasks.statusSince) })
    .from(crdAssignments)
    .innerJoin(
      crdTasks,
      and(eq(crdTasks.coordinatorId, crdAssignments.coordinatorId), eq(crdTasks.n, crdAssignments.task)),
    )
    .where(and(eq(crdAssignments.coordinatorId, coordinatorId), inArray(crdTasks.status, ['done', 'dropped'])))
    .groupBy(crdAssignments.worker)
    .all();
  return new Map(rows.map(({ name, at }) => [name, at]));
}
