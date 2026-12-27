import { isBlank } from '@vibench/prompts';
import { refuse } from '../refusal.ts';
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Tx } from '../host.ts';
import { crdBatches, crdTaskNotes, crdTasks, crdEntries, crdAssignments, crdWorkers, type TaskRow } from '../schema.ts';
import { insertTask, insertTaskNote, NOT_MUTED, updateTask } from '../store.ts';
import { visibleToRouter } from '../entries.ts';
import { kept } from '../kept.ts';

export function allTasks(tx: Tx, id: string): TaskRow[] {
  return kept(tx, id, 'tasks', ['crdTasks'], () =>
    tx.select().from(crdTasks).where(eq(crdTasks.coordinatorId, id)).orderBy(crdTasks.n).all(),
  );
}
/** Whether the words name the Task: T1 is not in T12, nor in PORT1. */
export const namesTask = (text: string, n: number) => new RegExp(`(?<![A-Za-z0-9])T${n}(?!\\d)`).test(text);

/** Whether the Router's mute of the check (mute_check) of a Task or Flag still lasts. */
export const mutedNow = ({ checkMutedUntil }: Pick<TaskRow, 'checkMutedUntil'>, now: string) =>
  checkMutedUntil !== null && Date.parse(checkMutedUntil) > Date.parse(now);

type CheckColumns = Pick<TaskRow, 'checkMutedUntil' | 'checkMuteReason'> & Partial<Pick<TaskRow, 'checkCount' | 'checkAt'>>;

/** A Task or Flag for its readers: the Router's mute of the check, null once it is over, for all the check keeps on it. */
export function withCheckMute<T extends CheckColumns>(row: T, now: string) {
  const { checkCount, checkAt, checkMutedUntil, checkMuteReason, ...rest } = row;
  const checkMute = mutedNow(row, now) ? { until: checkMutedUntil!, reason: checkMuteReason! } : null;
  return { ...rest, checkMute };
}

/** The Tasks not done or dropped, in order, without what they say. */
export function unfinishedTasks(tx: Tx, id: string) {
  return tx
    .select({ n: crdTasks.n, status: crdTasks.status, checkMutedUntil: crdTasks.checkMutedUntil })
    .from(crdTasks)
    .where(and(eq(crdTasks.coordinatorId, id), inArray(crdTasks.status, ['todo', 'doing', 'submitted'])))
    .orderBy(crdTasks.n)
    .all();
}
export function taskNotes(tx: Tx, id: string, task: number, limit: number, authors: 'all' | 'router' = 'all') {
  return tx.select({ n: crdTaskNotes.n, author: crdTaskNotes.author, text: crdTaskNotes.text, at: crdTaskNotes.at })
    .from(crdTaskNotes)
    .where(and(eq(crdTaskNotes.coordinatorId, id), eq(crdTaskNotes.task, task),
      authors === 'router' ? isNull(crdTaskNotes.author) : undefined))
    .orderBy(desc(crdTaskNotes.n)).limit(limit).all();
}

function appendNote(tx: Tx, id: string, n: number, author: string | null, note: string, at: string) {
  if (isBlank(note) || Array.from(note).length > 200) refuse({ kind: 'invalid_task_note' });
  insertTaskNote(tx, id, n, author, note, at);
}

export function addWorkerNote(tx: Tx, id: string, n: number, worker: string, note: string, at: string) {
  const row = taskRow(tx, id, n);
  if (!row || !['doing', 'submitted'].includes(row.status)) refuse({ kind: 'note_task_status' });
  if (!taskWorkers(tx, id, n).includes(worker)) refuse({ kind: 'note_task_assignment' });
  appendNote(tx, id, n, worker, note, at);
}

export function taskRow(tx: Tx, id: string, n: number) {
  return tx
    .select()
    .from(crdTasks)
    .where(and(eq(crdTasks.coordinatorId, id), eq(crdTasks.n, n)))
    .get();
}
export function availableTask(tx: Tx, id: string, n: number): TaskRow {
  const row = taskRow(tx, id, n);
  if (!row || row.status === 'dropped') refuse({ kind: 'missing_task', n });
  return row;
}
const isImplementer = eq(crdWorkers.independentCheck, false);

const currentAssignment = or(isNull(crdWorkers.tasksAfter), gt(crdAssignments.entry, crdWorkers.tasksAfter));

/** A missing entry must not make an older assignment look current. Ties are ambiguous. */
export function followUpInput(tx: Tx, id: string, name: string, n: number) {
  const [last, previous] = tx
    .select({
      task: crdAssignments.task,
      entry: crdAssignments.entry,
      session: crdEntries.inputSession,
      input: crdEntries.inputId,
    })
    .from(crdAssignments)
    .innerJoin(crdWorkers, and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.name, name)))
    .leftJoin(
      crdEntries,
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.seq, crdAssignments.entry),
        eq(crdEntries.kind, 'router.call'),
        eq(crdEntries.rejected, false),
        visibleToRouter(),
      ),
    )
    .where(and(eq(crdAssignments.coordinatorId, id), eq(crdAssignments.worker, name), currentAssignment, isImplementer))
    .orderBy(desc(crdAssignments.entry))
    .limit(2)
    .all();
  if (!last?.input || !last.session || last.task !== n || previous?.entry === last.entry) return;
  if (assignedWorkerTasks(tx, id, name).some((t) => t.n !== n && t.status !== 'done' && t.status !== 'dropped')) return;
  return { session: last.session, input: last.input };
}

/** The active Workers each Task is assigned to, by name; a Task without any is absent. */
export function workersByTask(
  tx: Tx,
  id: string,
  { task, implementersOnly = false }: { task?: number; implementersOnly?: boolean } = {},
): Map<number, string[]> {
  const rows = tx
    .selectDistinct({ task: crdAssignments.task, name: crdWorkers.name })
    .from(crdAssignments)
    .innerJoin(
      crdWorkers,
      and(eq(crdWorkers.coordinatorId, crdAssignments.coordinatorId), eq(crdWorkers.name, crdAssignments.worker)),
    )
    .where(
      and(
        eq(crdAssignments.coordinatorId, id),
        task === undefined ? undefined : eq(crdAssignments.task, task),
        eq(crdWorkers.status, 'active'),
        currentAssignment,
        implementersOnly ? isImplementer : undefined,
      ),
    )
    .orderBy(crdWorkers.name)
    .all();
  const names = new Map<number, string[]>();
  for (const { task, name } of rows) {
    const others = names.get(task);
    if (others) others.push(name);
    else names.set(task, [name]);
  }
  return names;
}
/** The assignments of these Tasks that still count, those of archived Workers (archivedAt) too. */
export function assignmentsOf(tx: Tx, id: string, tasks: readonly number[]) {
  return tx
    .select({
      task: crdAssignments.task,
      worker: crdAssignments.worker,
      at: crdAssignments.at,
      archivedAt: crdWorkers.archivedAt,
    })
    .from(crdAssignments)
    .innerJoin(
      crdWorkers,
      and(eq(crdWorkers.coordinatorId, crdAssignments.coordinatorId), eq(crdWorkers.name, crdAssignments.worker)),
    )
    .where(and(eq(crdAssignments.coordinatorId, id), inArray(crdAssignments.task, [...tasks]), currentAssignment))
    .orderBy(crdAssignments.entry, crdAssignments.worker)
    .all();
}
export function taskWorkers(tx: Tx, id: string, n: number, { implementersOnly = false } = {}): string[] {
  return workersByTask(tx, id, { task: n, implementersOnly }).get(n) ?? [];
}
export function createTask(
  tx: Tx,
  id: string,
  input: {
    title: string;
    content: string;
    parent?: number;
    dependsOn?: number[];
    entry: number;
    at: string;
    by: string;
  },
): TaskRow {
  const { title, content, parent, dependsOn = [], entry, at, by } = input;
  for (const n of [...(parent === undefined ? [] : [parent]), ...dependsOn]) availableTask(tx, id, n);
  const n = (allTasks(tx, id).at(-1)?.n ?? 0) + 1;
  const row: TaskRow = {
    coordinatorId: id,
    n,
    title,
    content,
    parent: parent ?? null,
    dependsOn,
    status: 'todo',
    statusSince: at,
    createdBy: by,
    createdEntry: entry,
    approvalEntry: null,
    droppedReason: null,
    createdAt: at,
    updatedAt: at,
    checkCount: 0,
    checkAt: null,
    ...NOT_MUTED,
  };
  insertTask(tx, row);
  return row;
}
export function readyTasks(rows: TaskRow[]): number[] {
  const met = new Set(rows.filter((t) => t.status === 'done' || t.status === 'submitted').map((t) => t.n));
  return rows.filter((t) => t.status === 'todo' && t.dependsOn.every((n) => met.has(n))).map((t) => t.n);
}
export function setTaskStatus(
  tx: Tx,
  id: string,
  n: number,
  patch: { status?: 'submitted' | 'done'; note?: string; approvalEntry?: number },
  at: string,
): number[] {
  const row = availableTask(tx, id, n);
  const { status, note, approvalEntry } = patch;
  if (!status && note === undefined) refuse({ kind: 'empty_status' });
  if ((status === 'done') !== (approvalEntry !== undefined)) refuse({ kind: 'approval_required' });
  if (row.status === 'done') {
    if (status === 'done' && approvalEntry === row.approvalEntry && note === undefined) return [];
    refuse({ kind: 'completed_task' });
  }
  if (approvalEntry !== undefined) {
    const entry = tx
      .select({ kind: crdEntries.kind })
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, approvalEntry), visibleToRouter()))
      .get();
    // An entry hidden from the Router is no approval: there is no such entry for the tools (entries.ts).
    if (!entry || !['user.message', 'user.answer', 'worker.turn_end'].includes(entry.kind))
      refuse({ kind: 'invalid_approval' });
  }
  const before = new Set(readyTasks(allTasks(tx, id)));
  if (note !== undefined) appendNote(tx, id, n, null, note, at);
  updateTask(tx, id, n, {
    status,
    statusSince: status && status !== row.status ? at : undefined,
    approvalEntry: status ? (approvalEntry ?? null) : undefined,
    updatedAt: at,
  });
  return readyTasks(allTasks(tx, id)).filter((n) => !before.has(n));
}
export function dropTask(tx: Tx, id: string, n: number, reason: string | null, at: string) {
  const root = availableTask(tx, id, n);
  if (root.status === 'done') refuse({ kind: 'completed_task' });
  const dropped = new Set<number>();
  // Every edge points to a task that existed at creation. ID order is topological.
  for (const task of allTasks(tx, id)) {
    if (task.status === 'done' || task.status === 'dropped') continue;
    if (
      task.n !== n &&
      !(task.parent !== null && dropped.has(task.parent)) &&
      !task.dependsOn.some((dep) => dropped.has(dep))
    )
      continue;
    updateTask(tx, id, task.n, { status: 'dropped', statusSince: at, updatedAt: at, droppedReason: reason });
    dropped.add(task.n);
  }
  const workers = workersByTask(tx, id);
  return [...dropped].map((n) => ({ n, workers: workers.get(n) ?? [] }));
}

/** Reconstruct the assignment window that was current when this batch was sent. */
function assignmentsInBatch(tx: Tx, id: string, name: string, batch: number) {
  const boundary = tx.select({ through: crdBatches.throughEntry }).from(crdBatches)
    .where(and(eq(crdBatches.coordinatorId, id), eq(crdBatches.n, batch))).get();
  if (!boundary) return sql`false`;
  const lastReactivation = tx.select({ seq: sql<number>`coalesce(max(${crdEntries.seq}), 0)` })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.kind, 'system.event'), lte(crdEntries.seq, boundary.through),
      sql`json_extract(${crdEntries.content}, '$.event') = 'worker_reactivated'`,
      sql`json_extract(${crdEntries.content}, '$.worker') = ${name}`));
  return and(lte(crdAssignments.entry, boundary.through),
    or(isNull(crdWorkers.tasksAfter), gt(crdAssignments.entry, lastReactivation)));
}

export function assignedWorkerTasks(tx: Tx, id: string, name: string, batch?: number | null) {
  return tx
    .selectDistinct({ n: crdTasks.n, status: crdTasks.status })
    .from(crdAssignments)
    .innerJoin(crdWorkers, and(eq(crdWorkers.coordinatorId, crdAssignments.coordinatorId), eq(crdWorkers.name, crdAssignments.worker)))
    .innerJoin(
      crdTasks,
      and(eq(crdTasks.coordinatorId, crdAssignments.coordinatorId), eq(crdTasks.n, crdAssignments.task)),
    )
    .where(
      and(
        eq(crdAssignments.coordinatorId, id),
        eq(crdAssignments.worker, name),
        batch != null ? assignmentsInBatch(tx, id, name, batch) : currentAssignment,
      ),
    )
    .orderBy(crdTasks.n)
    .all();
}

/** An implementation turn is evidence of possible later work, even if its Worker is now archived. */
export function staleTaskApprovals(
  tx: Tx,
  id: string,
  { task, turn, firstVisibleTurn }: { task?: number; turn?: number; firstVisibleTurn?: boolean } = {},
) {
  // Seek to the first later turn per assignment in crd_entries_said. A join visits every later turn.
  const later = tx
    .select({ seq: crdEntries.seq })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, crdTasks.coordinatorId),
        eq(crdEntries.from, crdAssignments.worker),
        eq(crdEntries.kind, 'worker.turn_end'),
        gt(crdEntries.seq, sql`max(${crdTasks.approvalEntry}, ${crdAssignments.entry})`),
        firstVisibleTurn ? visibleToRouter() : undefined,
        turn === undefined ? undefined : eq(crdEntries.seq, turn),
      ),
    )
    .orderBy(crdEntries.seq)
    .limit(1);
  const rows = tx
    .select({ n: crdTasks.n, entry: firstVisibleTurn ? sql<number | null>`min(${later})` : crdTasks.approvalEntry })
    .from(crdTasks)
    .innerJoin(
      crdAssignments,
      and(eq(crdAssignments.coordinatorId, crdTasks.coordinatorId), eq(crdAssignments.task, crdTasks.n)),
    )
    .innerJoin(
      crdWorkers,
      and(eq(crdWorkers.coordinatorId, crdAssignments.coordinatorId), eq(crdWorkers.name, crdAssignments.worker)),
    )
    .where(
      and(
        eq(crdTasks.coordinatorId, id),
        eq(crdTasks.status, 'done'),
        isImplementer,
        firstVisibleTurn ? undefined : sql`exists ${later}`,
        task === undefined ? undefined : eq(crdTasks.n, task),
      ),
    )
    .groupBy(crdTasks.n, crdTasks.approvalEntry)
    .all();
  return new Map(rows.flatMap(({ n, entry }) => (entry === null ? [] : [[n, entry] as const])));
}
