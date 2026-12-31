import { and, eq, inArray, sql } from 'drizzle-orm';
import { notCancelled } from '../entries.ts';
import { notProgramWorker } from './deputy.ts';
import type { Tx } from '../host.ts';
import {
  crdCoordinators as c,
  crdAssignments as a,
  crdArtifacts as f,
  crdEntries as e,
  crdQuestions as q,
  crdTasks as t,
  crdWorkers as w,
  crdWorkerSessions as s,
  type TaskRow,
} from '../schema.ts';

type Interval = { from: string; to: string | null };
type Move = { at: string; status: TaskRow['status'] };
type Assignment = { at: string; worker: string };

function finish(interval: Interval | undefined, at: string) {
  if (interval?.to === null) interval.to = at;
}

// Project only control fields. In particular, never materialize message, answer or tool result text.
function events(db: Tx, id: string) {
  return db
    .select({
      seq: e.seq,
      at: e.at,
      kind: e.kind,
      from: e.from,
      to: e.to,
      inputSession: e.inputSession,
      switchedTo: sql<number | null>`json_extract(${e.content}, '$.to')`,
      tool: sql<string | null>`json_extract(${e.content}, '$.tool')`,
      name: sql<string | null>`json_extract(${e.content}, '$.args.name')`,
      task: sql<string | null>`json_extract(${e.content}, '$.args.id')`,
      status: sql<string | null>`json_extract(${e.content}, '$.args.status')`,
      event: sql<string | null>`json_extract(${e.content}, '$.event')`,
      worker: sql<string | null>`json_extract(${e.content}, '$.worker')`,
      who: sql<string | null>`json_extract(${e.content}, '$.who')`,
    })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(e.rejected, false),
        notCancelled(),
        sql`json_extract(${e.content}, '$.btw') is null`,
        inArray(e.kind, [
          'user.message',
          'user.answer',
          'worker.turn_end',
          'system.event',
          'router.call',
          'worker.call',
          'worker.message',
        ]),
      ),
    )
    .orderBy(e.seq)
    .all();
}

function taskRows(db: Tx, id: string) {
  const tasks = db
    .select({ n: t.n, title: t.title, createdAt: t.createdAt, status: t.status, since: t.statusSince })
    .from(t)
    .where(eq(t.coordinatorId, id))
    .orderBy(t.n)
    .all()
    .map((row) => ({ ...row, moves: [{ at: row.createdAt, status: 'todo' }] as Move[], assigned: [] as Assignment[] }));
  return tasks;
}

function workerRows(db: Tx, id: string) {
  const workers = db
    .select({ name: w.name, role: w.role, agent: w.agent, createdAt: w.createdAt, archivedAt: w.archivedAt })
    .from(w)
    // It does none of the work: what it took shows on the Questions.
    .where(and(eq(w.coordinatorId, id), notProgramWorker()))
    .orderBy(w.createdAt)
    .all()
    .map((row) => ({ ...row, open: [] as Interval[], spans: [] as (Interval & { tasks: number[] })[] }));
  return workers;
}

function timeline(db: Tx, id: string) {
  const tasks = taskRows(db, id);
  const workers = workerRows(db, id);
  const byNumber = new Map(tasks.map((task) => [task.n, task]));
  const byName = new Map(workers.map((worker) => [worker.name, worker]));
  const sessions = db.select({ id: s.sessionId, n: s.n }).from(s).where(eq(s.coordinatorId, id)).all();
  const sessionNumber = new Map(sessions.map((row) => [row.id, row.n]));
  const assignments = db
    .select({ entry: a.entry, worker: a.worker, task: a.task, at: a.at })
    .from(a)
    .where(eq(a.coordinatorId, id))
    .orderBy(a.entry, a.task)
    .all();
  const latest = new Map<string, { entry: number; tasks: number[] }>();
  const you: { at: string; kind: 'message' | 'answer'; worker: string | null }[] = [];
  let next = 0;
  const inputs = new Map<string, { first: number | undefined; last: number | undefined }>();
  for (const row of events(db, id)) {
    const { seq, at, kind, tool, event } = row;
    // The assignment and call share a seq, even if their timestamps differ by a few ms.
    while (next < assignments.length && assignments[next]!.entry <= seq) {
      const item = assignments[next++]!;
      const task = byNumber.get(item.task)!;
      task.assigned.push({ at: item.at, worker: item.worker });
      if (task.moves.at(-1)!.status === 'todo') task.moves.push({ at: item.at, status: 'doing' });
      const previous = latest.get(item.worker);
      if (previous?.entry === item.entry) previous.tasks.push(item.task);
      else latest.set(item.worker, { entry: item.entry, tasks: [item.task] });
    }
    const archived = event === 'worker_archived' ? row.worker : tool === 'archive_worker' ? row.name : null;
    let start: string | null = null;
    if (kind === 'user.message' || kind === 'user.answer') {
      start = row.to && byName.has(row.to) ? row.to : null;
      you.push({ at, kind: kind === 'user.message' ? 'message' : 'answer', worker: start });
    } else if (kind === 'worker.message' && row.to !== 'router') {
      start = row.to;
    } else if (kind === 'worker.turn_end') {
      finish(byName.get(row.from)?.spans.at(-1), at);
    } else if (archived) {
      const worker = byName.get(archived);
      finish(worker?.open.at(-1), at);
      finish(worker?.spans.at(-1), at);
    } else if (kind === 'system.event') {
      if (event === 'worker_reactivated' && row.worker) {
        byName.get(row.worker)?.open.push({ from: at, to: null });
        latest.delete(row.worker);
      }
      if (event === 'session_switched' && row.who) {
        const worker = byName.get(row.who);
        const span = worker?.spans.at(-1);
        // The triggering input is logged before the switch but delivered to the new session.
        const input = inputs.get(row.who);
        if (worker && span?.to === null && input?.first !== row.switchedTo) {
          finish(span, at);
          if (input && input.last === row.switchedTo) {
            worker.spans.push({ from: at, to: null, tasks: latest.get(row.who)?.tasks ?? [] });
            input.first = input.last;
          }
        }
      }
    } else if (tool === 'set_task_status' && (row.status === 'submitted' || row.status === 'done')) {
      const task = byNumber.get(Number(String(row.task).replace(/^T/, '')));
      if (task && task.moves.at(-1)!.status !== row.status) task.moves.push({ at, status: row.status });
    } else if (tool === 'open_worker' || tool === 'message_worker') {
      start = row.name;
    }
    const worker = start && byName.get(start);
    if (!worker) continue;
    const session = row.inputSession ? sessionNumber.get(row.inputSession) : undefined;
    if (tool === 'open_worker') worker.open.push({ from: at, to: null });
    if (worker.spans.at(-1)?.to !== null) {
      inputs.set(worker.name, { first: session, last: session });
      worker.spans.push({ from: at, to: null, tasks: latest.get(worker.name)?.tasks ?? [] });
    } else inputs.get(worker.name)!.last = session;
  }
  return {
    you,
    workers: workers.map(({ createdAt, archivedAt, open, spans, ...worker }) => {
      if (!open.length) open.push({ from: createdAt, to: null });
      if (archivedAt) {
        finish(open.at(-1), archivedAt);
        finish(spans.at(-1), archivedAt);
      }
      return { ...worker, open, spans };
    }),
    tasks: tasks.map(({ status, since, moves, ...task }) => {
      // drop_task also changes descendants and dependants, each with its own statusSince.
      if (status === 'dropped') moves.push({ at: since, status });
      return { ...task, moves };
    }),
  };
}

export function workReport(db: Tx, id: string, asOf: string) {
  const header = db
    .select({ title: c.title, createdAt: c.createdAt, endedAt: c.endedAt })
    .from(c)
    .where(eq(c.id, id))
    .get();
  if (!header) return null;
  const questions = db
    .select({
      n: q.n,
      group: q.askedEntry,
      worker: q.forWorker,
      askedAt: sql<string>`coalesce(${e.at}, ${q.createdAt})`,
      status: q.status,
      closedAt: sql<string | null>`case when ${q.status} <> 'open' then ${q.statusSince} end`,
    })
    .from(q)
    .leftJoin(e, and(eq(e.coordinatorId, q.coordinatorId), eq(e.seq, q.askedEntry)))
    // Unreleased proposals never put the user on the clock, even if later cancelled.
    .where(and(eq(q.coordinatorId, id), sql`${q.proposedEntry} is not ${q.askedEntry}`))
    .orderBy(q.n)
    .all();
  const artifacts = db
    .select({ n: f.n, version: f.version, title: f.title, worker: f.worker, at: f.createdAt })
    .from(f)
    .where(eq(f.coordinatorId, id))
    .orderBy(f.createdAt, f.n, f.version)
    .all();
  return { ...header, title: header.title ?? '', asOf, ...timeline(db, id), questions, artifacts };
}
