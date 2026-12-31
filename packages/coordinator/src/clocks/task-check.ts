import { and, eq, gt, min, notInArray, or, type SQL, sql } from 'drizzle-orm';
import { taskInHand } from '../components/artifact-about.ts';
import { holdsUp } from '../components/flags.ts';
import { anyOpenQuestion, sendersOf } from '../components/questions.ts';
import { lastReviewed, reviewsWaitingSince } from '../components/reviews.ts';
import { assignmentsOf, namesTask } from '../components/tasks.ts';
import { coordinatorRow, type Ctx, type Limits, taskCheckLimits } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import { workersWithWaitingInputs } from '../entries.ts';
import { entrySeq } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import {
  crdArtifacts,
  crdEntries,
  crdFlags,
  crdQuestions,
  crdReminders,
  crdReviews,
  crdTasks,
  type TaskRow,
} from '../schema.ts';
import { NOT_MUTED, setTaskCheck } from '../store.ts';
import type { TaskCheckContent } from '../types.ts';
import { lastHandBacks } from '../workers/direct.ts';
import { kept } from '../kept.ts';
import type { RoundReads } from './round.ts';

// kb/plans/2026-12-22-coordinator-self-check.md. Every unfinished Task on its own: when nobody has worked on it for
// taskCheckMs and nothing open says what it waits for, the Router is told, whatever else is going on in the
// Coordinator. taskCheckOf is the rule, from facts already read; taskCheckClock reads them and writes the record.
//
// A Task is not checked while another is to be done first, a Worker it is assigned to is at work, something that
// names it is open (a blocking Flag, a Question or file waiting for the user, a reminder not due), or the Router muted
// it. The time counts from the last thing that happened to it. Told once, it is told again after twice the time, and
// so on, until something happens to it.

type Task = Pick<
  TaskRow,
  'n' | 'status' | 'statusSince' | 'parent' | 'dependsOn' | 'checkCount' | 'checkAt' | 'checkMutedUntil'
>;

/** waiting: only background tasks run, and the system's question about them went unanswered. */
type OffWork = 'idle' | 'error' | 'waiting';

export interface TaskCheckFacts {
  reopenedAt: string | null;
  tasks: readonly Task[];
  /** The assignments that still count, those of archived Workers too. */
  assigned: readonly { task: number; worker: string; at: string }[];
  /** since: when it came to be in that state, or was last seen to. */
  workers: readonly {
    name: string;
    state: 'at_work' | OffWork | 'archived';
    since: string;
    turnStartedAt: string | null;
  }[];
  /**
   * What waits for the user or did, by whose it is: Questions, files to review, a Worker they had taken over. at: when
   * it began to wait, or was settled.
   */
  asks: readonly { tasks: number[]; workers: string[]; open: boolean; at: string }[];
  /** at: when the Flag was last updated. One that blocks no longer cannot be told from one that never did. */
  flags: readonly { tasks: number[]; text?: string; blocks: boolean; at: string }[];
  /** at: when it was due or cancelled. */
  reminders: readonly { text: string; pending: boolean; at: string }[];
}

export interface TaskDue {
  n: number;
  status: TaskRow['status'];
  /** The last thing that happened to it. */
  since: string;
  /** The how-manyth time it is told since. */
  count: number;
  /** The active Workers it is assigned to. */
  workers: { name: string; state: OffWork }[];
  /** It was assigned, if only to Workers archived since. */
  assigned: boolean;
  /** The Tasks it depends on, all done. */
  dependsOn: number[];
}

const later = (a: string, b: string) => (Date.parse(b) > Date.parse(a) ? b : a);
const isUnfinished = ({ status }: Pick<TaskRow, 'status'>) => status !== 'done' && status !== 'dropped';

/**
 * The Tasks to be done before each: what it depends on, and its parts. A part that itself waits for the whole is not in
 * its way, or neither would ever be told.
 */
function inTheWay(tasks: readonly Task[]): (task: Task) => Task[] {
  const open = new Map(tasks.filter(isUnfinished).map((task) => [task.n, task]));
  const before = (task: Task) => task.dependsOn.flatMap((n) => open.get(n) ?? []);
  const parts = Map.groupBy(open.values(), (task) => task.parent);
  const partsOf = (task: Task) => parts.get(task.n) ?? [];
  const waitsFor = (task: Task, whole: Task) => {
    const seen = new Set([task]);
    for (const at of seen) for (const next of [...before(at), ...partsOf(at)]) seen.add(next);
    return seen.has(whole);
  };
  return (task) => [...before(task), ...partsOf(task).filter((part) => !waitsFor(part, task))];
}

/** Whether a Worker of the Task began a turn after the Router muted it (checkAt): the mute is over. */
function workedSince({ checkAt }: Task, workers: readonly { turnStartedAt: string | null }[]): boolean {
  return (
    checkAt !== null &&
    workers.some((w) => w.turnStartedAt !== null && Date.parse(w.turnStartedAt) > Date.parse(checkAt))
  );
}

function workersOf({ assigned, workers }: Pick<TaskCheckFacts, 'assigned' | 'workers'>) {
  const byName = new Map(workers.map((worker) => [worker.name, worker]));
  const byTask = Map.groupBy(assigned, ({ task }) => task);
  return (n: number) =>
    [...new Set((byTask.get(n) ?? []).map(({ worker }) => worker))].flatMap((name) => byName.get(name) ?? []);
}

/** The Tasks whose mute a turn of a Worker of theirs has ended before its time. */
export function mutesEnded(facts: Pick<TaskCheckFacts, 'tasks' | 'assigned' | 'workers'>): number[] {
  const muted = facts.tasks.filter((task) => task.checkMutedUntil !== null);
  if (!muted.length) return [];
  const of = workersOf(facts);
  return muted.filter((task) => workedSince(task, of(task.n))).map(({ n }) => n);
}

/** The Tasks to tell the Router of now, in order. */
export function taskCheckOf(
  facts: TaskCheckFacts,
  { taskCheckMs, backoffCapMs }: Pick<Limits, 'taskCheckMs' | 'backoffCapMs'>,
  now: string,
): TaskDue[] {
  const at = Date.parse(now);
  const byNumber = new Map(facts.tasks.map((task) => [task.n, task]));
  const blockersOf = inTheWay(facts.tasks);
  const of = workersOf(facts);
  return facts.tasks.flatMap((task): TaskDue[] => {
    const { n, status, dependsOn, checkCount, checkAt, checkMutedUntil } = task;
    if (!isUnfinished(task) || blockersOf(task).length) return [];
    const workers = of(n);
    if (workers.some((w) => w.state === 'at_work')) return [];
    // While it lasts, later than now: not due.
    const muted = checkMutedUntil !== null && !workedSince(task, workers) ? checkMutedUntil : null;

    const names = new Set(workers.map((w) => w.name));
    const asks = facts.asks.filter((ask) => ask.tasks.includes(n) || ask.workers.some((name) => names.has(name)));
    const flags = facts.flags.filter((flag) => flag.tasks.includes(n) || (flag.text && namesTask(flag.text, n)));
    const reminders = facts.reminders.filter((reminder) => namesTask(reminder.text, n));
    if (asks.some((ask) => ask.open) || flags.some((f) => f.blocks) || reminders.some((r) => r.pending)) return [];

    const others = [
      ...dependsOn.flatMap((dep) => byNumber.get(dep) ?? []),
      ...facts.tasks.filter((other) => other.parent === n && !isUnfinished(other)),
    ];
    const since = [
      facts.reopenedAt,
      muted,
      ...others.map((other) => other.statusSince),
      ...facts.assigned.filter((a) => a.task === n).map((a) => a.at),
      ...workers.map((w) => w.since),
      ...[...asks, ...flags, ...reminders].map((settled) => settled.at),
    ].reduce<string>((latest, time) => (time === null ? latest : later(latest, time)), task.statusSince);

    const told = checkAt !== null && Date.parse(since) <= Date.parse(checkAt) ? checkCount : 0;
    const from = checkAt !== null ? later(since, checkAt) : since;
    const span = told ? Math.min(taskCheckMs * 2 ** told, Math.max(backoffCapMs, taskCheckMs)) : taskCheckMs;
    if (at - Date.parse(from) < span) return [];
    return [
      {
        n,
        status,
        since,
        count: told + 1,
        workers: workers.flatMap(({ name, state }) =>
          state === 'archived' || state === 'at_work' ? [] : [{ name, state }],
        ),
        assigned: workers.length > 0,
        dependsOn,
      },
    ];
  });
}

/**
 * Those that may be due whatever else is found, for reading the rest only when there is one: as if never told, since
 * what is found moves the time on or holds a Task up, but also has a Task that was told count from the first time again.
 */
export function mayBeDue(facts: TaskCheckFacts, limits: Parameters<typeof taskCheckOf>[1], now: string): TaskDue[] {
  return taskCheckOf({ ...facts, tasks: facts.tasks.map((task) => ({ ...task, checkCount: 0 })) }, limits, now);
}

/** How long the system's question about its background tasks may go without a turn of the Worker's. */
const UNANSWERED_MS = 15 * 60_000;

type ReadWorker = ReturnType<RoundReads['workers']>[number];

/**
 * When each Worker that only has background tasks was first asked about them without beginning a turn since, by its
 * current session. Later checks move waitCheckedAt on, so the records are read; only of those asked at all.
 */
function firstUnanswered(tx: Tx, coordinatorId: string, workers: readonly ReadWorker[]): Map<string, string> {
  const asked = workers.flatMap(({ worker, reading }) => {
    const { waitingSince, waitCheckedAt, sessions } = worker;
    const session = sessions.findLast(({ endedAt }) => endedAt === null);
    const open = reading?.wait && waitingSince && waitCheckedAt && Date.parse(waitCheckedAt) > Date.parse(waitingSince);
    return open && session ? [{ session: session.sessionId, waitingSince }] : [];
  });
  if (!asked.length) return new Map();
  const rows = tx
    .select({ session: crdEntries.inputSession, at: min(crdEntries.at) })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        eq(crdEntries.kind, 'system.event'),
        sql`json_extract(${crdEntries.content}, '$.event') = 'worker_wait_check'`,
        or(...asked.map((a) => and(eq(crdEntries.inputSession, a.session), gt(crdEntries.at, a.waitingSince)))),
      ),
    )
    .groupBy(crdEntries.inputSession)
    .all();
  return new Map(rows.flatMap(({ session, at }) => (session && at ? [[session, at] as const] : [])));
}

/** at_work too while it cannot be seen: its device is away, or it waits for a limit. */
function workerFacts(
  { worker, reading, turnStartedAt }: ReadWorker,
  { unanswered, queued }: { unanswered: ReadonlyMap<string, string>; queued: ReadonlySet<string> },
  now: string,
): TaskCheckFacts['workers'][number] {
  const { name, state, replyInFlight, waitingSince, sessions } = worker;
  const asked = sessions.map((session) => unanswered.get(session.sessionId)).find((at) => at !== undefined);
  if (asked && waitingSince && Date.parse(now) - Date.parse(asked) >= UNANSWERED_MS)
    return { name, state: 'waiting', since: waitingSince, turnStartedAt };
  const free = state?.state === 'idle' || state?.state === 'error' ? state.state : null;
  if (!free || replyInFlight || queued.has(name) || reading?.stall.kind === 'unseen')
    return { name, state: 'at_work', since: now, turnStartedAt };
  return { name, state: free, since: state!.since, turnStartedAt };
}

const taskNumbers = (links: readonly string[]) =>
  links.flatMap((ref) => (/^T[1-9]\d*$/.test(ref) ? Number(ref.slice(1)) : []));

/** The Questions chosen, each with the Workers it is about: whom it is for, whose name or entry it links to. */
function questionAsks(tx: Tx, coordinatorId: string, chosen: SQL | undefined, open: boolean): TaskCheckFacts['asks'] {
  const q = crdQuestions;
  const rows = tx
    .select({ links: q.links, worker: q.forWorker, at: q.statusSince })
    .from(q)
    .where(and(eq(q.coordinatorId, coordinatorId), chosen))
    .all();
  const from = sendersOf(
    tx,
    coordinatorId,
    rows.flatMap(({ links }) => links.flatMap((ref) => entrySeq(ref) ?? [])),
  );
  return rows.map(({ links, worker, at }) => ({
    tasks: taskNumbers(links),
    workers: [...(worker === null ? [] : [worker]), ...links.map((ref) => from.get(entrySeq(ref) ?? 0) ?? ref)],
    open,
    at,
  }));
}

type Blockers = Pick<TaskCheckFacts, 'asks' | 'flags' | 'reminders'>;
const byWorker = (times: ReadonlyMap<string, string>, open: boolean): TaskCheckFacts['asks'] =>
  [...times].map(([name, at]) => ({ tasks: [], workers: [name], open, at }));

/** Shelving is about the Task at submission, even if the Worker has taken other Tasks since. */
function shelvedAsks(tx: Tx, id: string): TaskCheckFacts['asks'] {
  const a = crdArtifacts;
  const r = crdReviews;
  const files = tx
    .select({ worker: a.worker, entry: a.entry, at: a.createdAt })
    .from(r)
    .innerJoin(a, and(eq(a.coordinatorId, r.coordinatorId), eq(a.n, r.n), eq(a.version, r.version)))
    .where(and(eq(r.coordinatorId, id), eq(r.state, 'shelved')))
    .all();
  if (!files.length) return [];
  const taskOf = taskInHand(tx, id);
  return files.flatMap(({ worker, entry, at }) => {
    const task = taskOf(worker, entry, at);
    return task ? [{ tasks: [task.n], workers: [], open: true, at }] : [];
  });
}

/** Match the same Tasks when a Flag is settled, so their time starts again then. */
function checkFlags(tx: Tx, id: string, after?: string): TaskCheckFacts['flags'] {
  const f = crdFlags;
  const chosen =
    after === undefined
      ? holdsUp()
      : and(or(eq(f.status, 'closed'), eq(f.blocking, false), eq(f.reportChecking, true)), gt(f.updatedAt, after));
  return tx
    .select({ links: f.links, title: f.title, impact: f.impact, state: f.state, at: f.updatedAt })
    .from(f)
    .where(and(eq(f.coordinatorId, id), chosen))
    .all()
    .map(({ links, title, impact, state, at }) => ({
      tasks: taskNumbers(links),
      text: [title, impact, state].join('\n'),
      blocks: after === undefined,
      at,
    }));
}

/** What is open and says what a Task waits for. */
function openBlockers(tx: Tx, coordinatorId: string): Blockers {
  const reminders = tx
    .select({ text: crdReminders.text, at: crdReminders.createdAt })
    .from(crdReminders)
    .where(and(eq(crdReminders.coordinatorId, coordinatorId), eq(crdReminders.status, 'pending')))
    .all();
  return {
    asks: [
      ...(anyOpenQuestion(tx, coordinatorId)
        ? questionAsks(tx, coordinatorId, eq(crdQuestions.status, 'open'), true)
        : []),
      ...byWorker(reviewsWaitingSince(tx, coordinatorId), true),
      ...shelvedAsks(tx, coordinatorId),
    ],
    flags: checkFlags(tx, coordinatorId),
    reminders: reminders.map((reminder) => ({ ...reminder, pending: true })),
  };
}

/** What was open and is not any more, since `after`: from then on the time counts again. */
function settledBlockers(tx: Tx, coordinatorId: string, after: string): Blockers {
  const reminders = tx
    .select({ text: crdReminders.text, at: crdReminders.settledAt })
    .from(crdReminders)
    .where(and(eq(crdReminders.coordinatorId, coordinatorId), gt(crdReminders.settledAt, after)))
    .all();
  const settled = and(notInArray(crdQuestions.status, ['open', 'proposed']), gt(crdQuestions.statusSince, after));
  return {
    asks: [
      ...questionAsks(tx, coordinatorId, settled, false),
      ...byWorker(lastReviewed(tx, coordinatorId), false),
      ...byWorker(lastHandBacks(tx, coordinatorId), false),
    ],
    flags: checkFlags(tx, coordinatorId, after),
    reminders: reminders.map(({ text, at }) => ({ text, pending: false, at: at! })),
  };
}

/** What the check needs of every Task, without its text. */
export function checkedTasks(tx: Tx, coordinatorId: string) {
  return kept(tx, coordinatorId, 'tasksChecked', ['crdTasks'], () => readCheckedTasks(tx, coordinatorId));
}
function readCheckedTasks(tx: Tx, coordinatorId: string) {
  const t = crdTasks;
  return tx
    .select({
      n: t.n,
      status: t.status,
      statusSince: t.statusSince,
      parent: t.parent,
      dependsOn: t.dependsOn,
      checkCount: t.checkCount,
      checkAt: t.checkAt,
      checkMutedUntil: t.checkMutedUntil,
    })
    .from(t)
    .where(eq(t.coordinatorId, coordinatorId))
    .orderBy(t.n)
    .all();
}

export function taskCheckClock(ctx: Ctx, tx: Tx, coordinatorId: string, now: string, reads: RoundReads): void {
  const tasks = reads.tasks(tx);
  const open = tasks.filter(isUnfinished).map(({ n }) => n);
  if (!open.length) return;

  const row = coordinatorRow(tx, coordinatorId)!;
  const limits = taskCheckLimits(ctx, row);
  const read = reads.workers(tx);
  const seen = {
    unanswered: firstUnanswered(tx, coordinatorId, read),
    queued: workersWithWaitingInputs(tx, coordinatorId),
  };
  const assigned = assignmentsOf(tx, coordinatorId, open);
  const archived = new Map(assigned.flatMap(({ worker, archivedAt }) => (archivedAt ? [[worker, archivedAt]] : [])));
  let facts: TaskCheckFacts = {
    reopenedAt: row.reopenedAt,
    tasks,
    assigned,
    workers: [
      ...read.map((each) => workerFacts(each, seen, now)),
      ...[...archived].map(([name, since]) => ({ name, state: 'archived' as const, since, turnStartedAt: null })),
    ],
    asks: [],
    flags: [],
    reminders: [],
  };
  const ended = mutesEnded(facts);
  if (ended.length) {
    setTaskCheck(tx, coordinatorId, ended, NOT_MUTED);
    ctx.changed(coordinatorId);
  }

  if (!mayBeDue(facts, limits, now).length) return;
  facts = { ...facts, ...openBlockers(tx, coordinatorId) };
  const left = mayBeDue(facts, limits, now);
  if (!left.length) return;
  const after = left.reduce((first, { since }) => (Date.parse(since) < Date.parse(first) ? since : first), now);
  const settled = settledBlockers(tx, coordinatorId, after);
  facts = {
    ...facts,
    asks: [...facts.asks, ...settled.asks],
    flags: [...facts.flags, ...settled.flags],
    reminders: [...facts.reminders, ...settled.reminders],
  };
  const due = taskCheckOf(facts, limits, now);
  if (!due.length) return;

  for (const { n, count } of due)
    setTaskCheck(tx, coordinatorId, [n], { checkCount: count, checkAt: now, ...NOT_MUTED });
  const content: TaskCheckContent = {
    event: 'task_check',
    tasks: due.map(({ n, dependsOn, ...task }) => ({
      id: 'T' + n,
      ...task,
      dependsOn: dependsOn.map((dep) => 'T' + dep),
    })),
  };
  const names = new Set(due.flatMap(({ workers }) => workers.map(({ name }) => name)));
  appendEntry(ctx, tx, coordinatorId, {
    at: now,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'act',
    links: [...content.tasks.map(({ id }) => id), ...names],
    content: { ...content },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}
