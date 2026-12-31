import { BTW, isBtw } from './components/btw.ts';
import { kept, keeping, perEntry } from './kept.ts';
import { questions as allQuestions } from './components/questions.ts';
import { mutedNow } from './components/tasks.ts';
import { artifactExists, type MessageRef } from './components/message-refs.ts';
import { effectiveFeatures } from './features.ts';
import { entryId, entrySeq } from './entry-id.ts';
import {
  allTasks,
  readyTasks,
  staleTaskApprovals,
  taskNotes,
  withCheckMute,
  workersByTask,
} from './components/tasks.ts';
import { allFlags, flagView } from './components/flags.ts';
import { waitingSince } from './components/questions.ts';
import { type ArtifactAbout, artifactAbout, taskInHand } from './components/artifact-about.ts';
import { lastSaid, pageAt, pageCheck, shownSpot, taskPages } from './components/pages.ts';
import { approvedByUser, approvedVersions, reviewsWaitingSince } from './components/reviews.ts';
import { latestVersions, unopened } from './components/unopened.ts';
import { pendingReminders, reminderId } from './components/reminders.ts';
import { inputFailStreak, nextSwitch, replyInFlight, sessionStates, sessionWorkerState } from './workers/sessions.ts';
import { blockedReader, stalledOf, stallReading, workersWithHiddenText } from './workers/stall.ts';
import { backgroundInput } from './composer/clocks.ts';
import { lastPrivateSpeeches } from './workers/direct.ts';
import { workerWorktree } from './worktrees/lines.ts';
import {
  crdRouterSessions,
  crdTaskNotes,
  crdTasks,
  crdAssignments,
  crdWorkers,
  crdWorktreeUses,
  crdWorktrees,
  type WorktreeRow,
  crdWorkerSessions,
  type WorkerRow,
  type WorkerSessionRow,
  crdReplyFiles,
  crdQuestions,
  type AttachmentRow,
  type ReplyFileRow,
} from './schema.ts';
import {
  allArtifacts,
  artifactId,
  artifactMembers,
  reportKind,
  followsOf,
  followedBy,
  displayArtifact,
  questionMaterials,
} from './components/artifacts.ts';
import { attachmentRows, picturesOf } from './components/attachments.ts';
import type { Ctx } from './context.ts';
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, max, min, or, sql } from 'drizzle-orm';
import { isDeputy, isProgramWorker } from './components/deputy.ts';
import { among } from '@vibench/sessions';
import { visibleToRouter, waitingEntry } from './entries.ts';
import { pendingPredicate } from './control/thread.ts';
import { allDecisions } from './components/decisions.ts';
import { coordinatorRow } from './context.ts';
import { NO_CHECKS } from './preference/schema.ts';
import type { Tx } from './host.ts';
import {
  type AttemptRow,
  type BatchRow,
  type CoordinatorRow,
  crdBatchAttempts,
  crdBatches,
  crdCoordinators,
  crdEntries,
  type DecisionRow,
  type EntryRow,
} from './schema.ts';

// The host's reads (kb/plans/coordinator/coordinator-loop.md「给 host 的入口」): straight from the
// database, outside any transaction of the package's. What a screen shows of them is phase 11's.

/** A page of the Thread: after a seq (oldest first from there), before one, or the latest. */
export interface ThreadPage {
  after?: number;
  before?: number;
  /** At most this many entries; 100 if not given. */
  limit?: number;
}

export const THREAD_PAGE = 100;

export interface BatchView {
  batch: BatchRow;
  /** Oldest first. */
  attempts: AttemptRow[];
}

export interface StatusRead {
  title: string | null;
  titleSetBy: CoordinatorRow['titleSetBy'];
  goal: string | null;
  summary: string | null;
  next: string | null;
  updatedAt: string | null;
}

function withFeatures(row: CoordinatorRow): CoordinatorRow {
  const p = row.preference;
  return {
    ...row,
    features: effectiveFeatures(row),
    preference: p
      ? {
          ...p,
          router: {
            ...p.router,
            contextLimit: p.router.contextLimit ?? null,
            workerMessages: p.router.workerMessages ?? true,
            workHours: p.router.workHours ?? null,
            checks: { ...NO_CHECKS, ...p.router.checks },
          },
        }
      : p,
  };
}

/** Every coordinator, newest first. */
export function listCoordinators(db: Tx): CoordinatorRow[] {
  return db
    .select()
    .from(crdCoordinators)
    .orderBy(desc(crdCoordinators.createdAt), desc(crdCoordinators.id))
    .all()
    .map(withFeatures);
}

/** One coordinator whole: its Status, its Router's state, why and since when. */
export function getCoordinator(db: Tx, coordinatorId: string): CoordinatorRow | null {
  const row = coordinatorRow(db, coordinatorId);
  return row ? withFeatures(row) : null;
}

/** Pending reminders, earliest due first. */
export function readReminders(db: Tx, coordinatorId: string) {
  return pendingReminders(db, coordinatorId).map(({ n, dueAt, text, createdAt }) => ({
    id: reminderId(n),
    dueAt,
    text,
    createdAt,
  }));
}

/** Entries by seq, oldest first, each with the batch it went in (inBatch). */
export function readThread(db: Tx, coordinatorId: string, page: ThreadPage = {}): EntryRow[] {
  const limit = page.limit ?? THREAD_PAGE;
  const of = eq(crdEntries.coordinatorId, coordinatorId);
  if (page.after !== undefined)
    return db
      .select()
      .from(crdEntries)
      .where(and(of, gt(crdEntries.seq, page.after)))
      .orderBy(asc(crdEntries.seq))
      .limit(limit)
      .all();
  const where = page.before === undefined ? of : and(of, lt(crdEntries.seq, page.before));
  return db.select().from(crdEntries).where(where).orderBy(desc(crdEntries.seq)).limit(limit).all().reverse();
}

export function readEntry(db: Tx, id: string, seq: number) {
  return (
    db
      .select()
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, seq)))
      .get() ?? null
  );
}

export function threadState(db: Tx, id: string) {
  const of = eq(crdEntries.coordinatorId, id);
  const lastSeq =
    db
      .select({ n: max(crdEntries.seq) })
      .from(crdEntries)
      .where(of)
      .get()?.n ?? null;
  // The record of a stopped batch and an answer to a side question wait like the others, but are none of the messages
  // waiting: the page has no row for the one and a card of its own for the other.
  const pending = db
    .select({
      first: min(crdEntries.seq),
      count: sql<number>`count(*) filter (where coalesce(json_extract(${crdEntries.content}, '$.event'), '') <> 'router_interrupted' and json_extract(${crdEntries.content}, '$.btw') is null)`,
    })
    .from(crdEntries)
    .where(pendingPredicate(id))
    .get()!;
  // Drive each lookup from the few processing batches. With OR, min(seq) walks the Thread in key order.
  const inBatch = (batch: typeof crdEntries.inBatch | typeof crdEntries.byBatch) =>
    db
      .select({ first: min(crdEntries.seq) })
      .from(crdBatches)
      .crossJoin(crdEntries)
      .where(and(eq(crdBatches.coordinatorId, id), eq(crdBatches.state, 'processing'), of, eq(batch, crdBatches.n)))
      .get()?.first ?? Infinity;
  const inFlight = Math.min(inBatch(crdEntries.inBatch), inBatch(crdEntries.byBatch));
  // A reply whose paths are still to be looked up: its replyFiles may still change (B4).
  const unchecked = db
    .select({ first: min(crdEntries.seq) })
    .from(crdEntries)
    .where(and(of, eq(crdEntries.kind, 'worker.turn_end'), isNull(crdEntries.filesCheckedAt)))
    .get()?.first;
  const held = db
    .select({ first: min(crdEntries.seq) })
    .from(crdEntries)
    .where(and(of, waitingEntry()))
    .get()?.first;
  const first = Math.min(pending.first ?? Infinity, inFlight, unchecked ?? Infinity, held ?? Infinity);
  return { lastSeq, stableSeq: Number.isFinite(first) ? first - 1 : lastSeq, pendingCount: pending.count };
}

export function readThreadPage(db: Tx, id: string, page: ThreadPage = {}) {
  const limit = page.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200 || (page.after !== undefined && page.before !== undefined))
    throw new RangeError('invalid Thread page');
  const entries = readThread(db, id, { ...page, limit });
  const state = threadState(db, id);
  // Entry seqs start at one, and appendEntry commits without gaps.
  const last = state.lastSeq ?? 0;
  const hasBefore = last > 0 && (entries[0] ? entries[0].seq > 1 : page.after !== undefined && page.after >= last);
  const hasAfter =
    last > 0 && (entries.length ? entries.at(-1)!.seq < last : page.before !== undefined && page.before <= 1);
  return { entries, hasBefore, hasAfter, ...state };
}

/** Complete input and output ranges even when the visible page starts in the middle of a block. */
export function blockPlacement(db: Tx, id: string, n: number) {
  return blockPlacements(db, id, [n]).get(n)!;
}

/** blockPlacement of each of these batches. */
export function blockPlacements(db: Tx, id: string, numbers: number[]) {
  const of = eq(crdEntries.coordinatorId, id);
  const range = { count: count(), firstSeq: min(crdEntries.seq), lastSeq: max(crdEntries.seq) };
  const inputs = db
    .select({ n: crdEntries.inBatch, ...range })
    .from(crdEntries)
    .where(and(of, among(crdEntries.inBatch, numbers)))
    .groupBy(crdEntries.inBatch)
    .all();
  const outputs = db
    .select({
      n: crdEntries.byBatch,
      ...range,
      replySeq: sql<number | null>`max(case when ${crdEntries.kind} = 'router.turn_end' then ${crdEntries.seq} end)`,
    })
    .from(crdEntries)
    .where(and(of, among(crdEntries.byBatch, numbers)))
    .groupBy(crdEntries.byBatch)
    .all();
  const none = { count: 0, firstSeq: null, lastSeq: null };
  const inputsOf = new Map(inputs.map(({ n, ...placed }) => [n, placed]));
  const outputsOf = new Map(outputs.map(({ n, replySeq, ...placed }) => [n, { placed, replySeq }]));
  return new Map(
    numbers.map((n) => {
      const output = outputsOf.get(n);
      return [
        n,
        {
          inputs: inputsOf.get(n) ?? { ...none },
          outputs: output?.placed ?? { ...none },
          replySeq: output?.replySeq ?? null,
        },
      ];
    }),
  );
}

/** A batch and its attempts; null if there is no such batch. */
export function readBatch(db: Tx, coordinatorId: string, n: number): BatchView | null {
  const batch = db
    .select()
    .from(crdBatches)
    .where(and(eq(crdBatches.coordinatorId, coordinatorId), eq(crdBatches.n, n)))
    .get();
  return batch ? { batch, attempts: attemptsOf(db, coordinatorId, [n]).get(n) ?? [] } : null;
}

export function readBlocks(db: Tx, id: string, numbers: number[]): BatchView[] {
  if (!numbers.length) return [];
  const rows = db
    .select()
    .from(crdBatches)
    .where(and(eq(crdBatches.coordinatorId, id), among(crdBatches.n, numbers)))
    .orderBy(crdBatches.n)
    .all();
  const attempts = attemptsOf(db, id, numbers);
  return rows.map((batch) => ({ batch, attempts: attempts.get(batch.n) ?? [] }));
}

/** The latest count batches, oldest first, each with its attempts. */
export function recentBatches(db: Tx, coordinatorId: string, count: number): BatchView[] {
  const batches = db
    .select()
    .from(crdBatches)
    .where(eq(crdBatches.coordinatorId, coordinatorId))
    .orderBy(desc(crdBatches.n))
    .limit(count)
    .all()
    .reverse();
  const attempts = attemptsOf(
    db,
    coordinatorId,
    batches.map((batch) => batch.n),
  );
  return batches.map((batch) => ({ batch, attempts: attempts.get(batch.n) ?? [] }));
}

function attemptsOf(db: Tx, coordinatorId: string, batches: number[]): Map<number, AttemptRow[]> {
  const rows = db
    .select()
    .from(crdBatchAttempts)
    .where(and(eq(crdBatchAttempts.coordinatorId, coordinatorId), among(crdBatchAttempts.batch, batches)))
    .orderBy(asc(crdBatchAttempts.batch), asc(crdBatchAttempts.n))
    .all();
  const byBatch = new Map<number, AttemptRow[]>();
  for (const row of rows) {
    const attempts = byBatch.get(row.batch);
    if (attempts) attempts.push(row);
    else byBatch.set(row.batch, [row]);
  }
  return byBatch;
}

/** The title and the Status's three parts; null if there is no such coordinator. */
export function readStatus(db: Tx, coordinatorId: string): StatusRead | null {
  const row = coordinatorRow(db, coordinatorId);
  if (!row) return null;
  return {
    title: row.title,
    titleSetBy: row.titleSetBy,
    goal: row.goal,
    summary: row.summary,
    next: row.next,
    updatedAt: row.statusUpdatedAt,
  };
}

/** Every Decision, oldest first. */
export function readDecisions(db: Tx, coordinatorId: string): DecisionRow[] {
  return allDecisions(db, coordinatorId);
}
export function boardTasks(tx: Tx, id: string, task?: number) {
  return task === undefined
    ? kept(tx, id, 'board', ['crdTasks', 'crdAssignments', 'crdWorkers'], () => readBoard(tx, id))
    : readBoard(tx, id, task);
}
function readBoard(tx: Tx, id: string, task?: number) {
  const rows = allTasks(tx, id);
  const ready = new Set(readyTasks(rows));
  const selected = task === undefined ? rows : rows.filter((row) => row.n === task);
  const workers = workersByTask(tx, id, { task });
  return selected.map((row) => ({ ...row, ready: ready.has(row.n), workers: workers.get(row.n) ?? [] }));
}

/** The host's API 80 single-note projection is restricted to Router-authored progress. */
export function readTasks(tx: Tx, id: string, now: string) {
  return boardTasks(tx, id).map((row) => ({
    ...withCheckMute(row, now),
    note: taskNotes(tx, id, row.n, 1, 'router')[0]?.text ?? null,
  }));
}
function taskApprovals(db: Tx, id: string) {
  return kept(db, id, 'approvals', ['crdTasks', 'crdAssignments', 'crdWorkers', 'e:worker.turn_end', 'e:held'], () =>
    readApprovals(db, id),
  );
}
function readApprovals(db: Tx, id: string) {
  // Use the assignment at approval, even if the Worker was later archived or reactivated.
  const rows = db
    .selectDistinct({
      n: crdTasks.n,
      kind: crdEntries.kind,
      from: crdEntries.from,
      independent: crdWorkers.independentCheck,
      assigned: crdAssignments.worker,
    })
    .from(crdTasks)
    .leftJoin(
      crdEntries,
      and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, crdTasks.approvalEntry), visibleToRouter()),
    )
    .leftJoin(crdWorkers, and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.name, crdEntries.from)))
    .leftJoin(
      crdAssignments,
      and(
        eq(crdAssignments.coordinatorId, id),
        eq(crdAssignments.task, crdTasks.n),
        eq(crdAssignments.worker, crdWorkers.name),
        lt(crdAssignments.entry, crdEntries.seq),
      ),
    )
    .where(and(eq(crdTasks.coordinatorId, id), eq(crdTasks.status, 'done')))
    .all();
  const stale = staleTaskApprovals(db, id, { firstVisibleTurn: true });
  return new Map(
    rows.map(({ n, kind, from, independent, assigned }) => {
      const by = kind === 'worker.turn_end' ? from : null;
      const source =
        kind === 'user.message' || kind === 'user.answer'
          ? 'user'
          : by && independent
            ? 'independent'
            : by && assigned
              ? 'self'
              : 'coordinator';
      return [n, { kind: source, by, staleSince: stale.get(n) ?? null }] as const;
    }),
  );
}

export function tasksWithNotes(db: Tx, id: string, now: string) {
  if (!keeping(db)) return readTasksWithNotes(db, id, now);
  const muted = allTasks(db, id)
    .filter((t) => mutedNow(t, now))
    .map((t) => t.n)
    .join();
  return kept(
    db,
    id,
    'tasksWithNotes:' + muted,
    [
      'crdTasks',
      'crdTaskNotes',
      'crdAssignments',
      'crdWorkers',
      'crdArtifacts',
      'e:worker.turn_end',
      'e:user.message',
      'e:held',
      'e:input',
    ],
    () => readTasksWithNotes(db, id, now),
  );
}
function readNotes(db: Tx, id: string) {
  const rows = db
    .select({ task: crdTaskNotes.task, by: crdTaskNotes.author, at: crdTaskNotes.at, text: crdTaskNotes.text })
    .from(crdTaskNotes)
    .where(eq(crdTaskNotes.coordinatorId, id))
    .orderBy(crdTaskNotes.task, crdTaskNotes.n)
    .all();
  const notes = new Map<number, Omit<(typeof rows)[number], 'task'>[]>();
  for (const { task, ...note } of rows) {
    const history = notes.get(task);
    if (history) history.push(note);
    else notes.set(task, [note]);
  }
  return notes;
}
function readTasksWithNotes(db: Tx, id: string, now: string) {
  const notes = kept(db, id, 'notes', ['crdTaskNotes'], () => readNotes(db, id));
  const approvals = taskApprovals(db, id);
  const evidence = taskEvidence(db, id);
  const pages = taskPages(db, id);
  return boardTasks(db, id).map((task) => ({
    ...withCheckMute(task, now),
    page: pages.get(task.n) ?? null,
    notes: notes.get(task.n) ?? [],
    approval: approvals.get(task.n) ?? null,
    evidence: evidence.get(task.n) ?? [],
  }));
}

export function workerMessage(db: Tx, id: string, name: string) {
  return lastMessages(db, id, name).get(name) ?? null;
}

/** What the Router last told each Worker, by name (or one of them); absent: nothing, or a call without words. */
function lastMessages(db: Tx, id: string, name?: string): Map<string, { text: string; at: string; seq: number }> {
  return name === undefined
    ? kept(db, id, 'lastMessages', ['crdWorkerSessions', 'e:input'], () => readLastMessages(db, id))
    : readLastMessages(db, id, name);
}
function readLastMessages(db: Tx, id: string, name?: string) {
  // The successful open/message call records the receiving session and item in the same transaction.
  const last = db
    .select({ name: crdWorkerSessions.name, seq: max(crdEntries.seq).as('last_seq') })
    .from(crdWorkerSessions)
    // Look up the calls of these sessions in crd_entries_told, not every Router call.
    .crossJoin(crdEntries)
    .where(
      and(
        eq(crdEntries.inputSession, crdWorkerSessions.sessionId),
        eq(crdWorkerSessions.coordinatorId, id),
        name === undefined ? undefined : eq(crdWorkerSessions.name, name),
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.kind, 'router.call'),
        eq(crdEntries.rejected, false),
      ),
    )
    .groupBy(crdWorkerSessions.name)
    .as('last');
  if (!keeping(db)) {
    const rows = db
      .select({ name: last.name, at: crdEntries.at, seq: crdEntries.seq, content: crdEntries.content })
      .from(last)
      .innerJoin(crdEntries, and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, last.seq)))
      .all();
    return new Map(
      rows.flatMap(({ name, at, seq, content }) => {
        const text = (content.args as { message?: unknown } | undefined)?.message;
        return typeof text === 'string' ? [[name, { text, at, seq }] as const] : [];
      }),
    );
  }
  const heads = db.select({ name: last.name, seq: last.seq }).from(last).all() as { name: string; seq: number }[];
  const said = perEntry(
    db,
    id,
    'said',
    heads.map((h) => h.seq),
    (seqs) =>
      new Map(
        db
          .select({ seq: crdEntries.seq, at: crdEntries.at, content: crdEntries.content })
          .from(crdEntries)
          .where(and(eq(crdEntries.coordinatorId, id), among(crdEntries.seq, seqs)))
          .all()
          .map(({ seq, at, content }) => [
            seq,
            { at, text: (content.args as { message?: unknown } | undefined)?.message },
          ]),
      ),
  );
  return new Map(
    heads.flatMap(({ name, seq }) => {
      const { at, text } = said.get(seq)!;
      return typeof text === 'string' ? [[name, { text, at, seq }] as const] : [];
    }),
  );
}

export const readFlags = (tx: Tx, id: string, now: string) => allFlags(tx, id).map((row) => flagView(row, now));

/** What reading a Worker needs: the host (its sessions) and the limits. */
type ReadCtx = Pick<Ctx, 'host' | 'limits'>;

/** now: the time it is read at (ISO; the host's now when not given), the clocks' own when they read. */
export function readWorker(ctx: ReadCtx, tx: Tx, id: string, name: string, now?: string) {
  const [row] = readWorkerRows(tx, id, true, name);
  return row ? readRows(ctx, tx, id, [row], now)[0]!.worker : null;
}

export function activeBtwRows(tx: Tx, id: string) {
  return tx
    .select()
    .from(crdWorkers)
    .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.role, BTW), eq(crdWorkers.status, 'active')))
    .all()
    .filter(isBtw)
    .map((row) => ({ row, worktree: null }));
}

export function readBtwWorkers(ctx: ReadCtx, tx: Tx, id: string, now: string) {
  return readRows(ctx, tx, id, activeBtwRows(tx, id), now);
}

/** Without program Workers, which are nobody's to give work to or to wait for. */
export function readWorkers(ctx: ReadCtx, tx: Tx, id: string, archived = false, now?: string) {
  const rows = workerRows(tx, id, archived).filter(({ row }) => !isProgramWorker(row));
  return readRows(ctx, tx, id, rows, now).map(({ worker }) => worker);
}

/**
 * The active Workers for the clocks, each with the reading of its session its stalls are told from (null: none). The
 * deputy has a clock of its own.
 */
export function readActiveWorkers(ctx: ReadCtx, tx: Tx, id: string, now: string) {
  const rows = workerRows(tx, id, false).filter(({ row }) => !isProgramWorker(row));
  return readRows(ctx, tx, id, rows, now).map(({ worker, reading, facts }) => ({
    worker,
    reading,
    turnStartedAt: facts?.turnStartedAt ?? null,
  }));
}

/**
 * Every Worker, the deputy and archived ones too, as readWorker has it, and what a screen shows beside it: the state of its
 * current session, whether its next input would go to a new one (nextInputSwitch) and what it was last told.
 */
export function workerViews(ctx: ReadCtx & Pick<Ctx, 'now'>, tx: Tx, id: string) {
  const messages = lastMessages(tx, id);
  return readRows(ctx, tx, id, workerRows(tx, id, true)).map(({ row, worker, session, facts }) => ({
    worker,
    session: facts,
    // The row as recorded: the failStreak of the Worker as read has the session's failures in it already.
    nextInputSwitch: row.status === 'active' && session ? nextSwitch(ctx, row, session, facts) : null,
    lastMessage: messages.get(row.name) ?? null,
  }));
}

function workerRows(tx: Tx, id: string, archived: boolean) {
  return kept(tx, id, 'workers:' + archived, ['crdWorkers', 'crdWorktreeUses', 'crdWorktrees'], () =>
    readWorkerRows(tx, id, archived),
  );
}
// Each Worker has a single session directory. The opened use carries the repository key even
// when its name is also in use in the Coordinator's own project.
function readWorkerRows(tx: Tx, id: string, archived: boolean, name?: string) {
  const u = crdWorktreeUses;
  const tree = crdWorktrees;
  return tx
    .select({ row: crdWorkers, worktree: tree })
    .from(crdWorkers)
    .leftJoin(u, and(eq(u.coordinatorId, crdWorkers.coordinatorId), eq(u.worker, crdWorkers.name), eq(u.how, 'opened')))
    .leftJoin(tree, and(eq(tree.deviceId, u.deviceId), eq(tree.repoPath, u.repoPath), eq(tree.name, u.worktree)))
    .where(
      and(
        eq(crdWorkers.coordinatorId, id),
        archived ? undefined : eq(crdWorkers.status, 'active'),
        name === undefined ? undefined : eq(crdWorkers.name, name),
      ),
    )
    .orderBy(crdWorkers.name)
    .all();
}

/** These Workers of one Coordinator, each with its current session and the facts of it. now: as readWorker's. */
function readRows(
  ctx: ReadCtx,
  tx: Tx,
  id: string,
  rows: ReturnType<typeof readWorkerRows>,
  now = ctx.host.now().toISOString(),
) {
  if (!rows.length) return [];
  const sources = workerSources(
    ctx,
    tx,
    id,
    rows.map(({ row }) => row),
  );
  return rows.map(({ row, worktree }) => {
    const history = sources.registrations.get(row.name) ?? [];
    const session = history.findLast(({ endedAt }) => endedAt === null);
    const facts = session && sources.states.get(session.sessionId);
    return { row, session, facts, ...workerDetails(ctx, row, worktree, history, session, sources, now) };
  });
}

/** What the reading of these Workers takes, each kind read once for all of them: the same statements for any number. */
function workerSources({ host }: ReadCtx, tx: Tx, id: string, rows: WorkerRow[]) {
  const registrations = kept(
    tx,
    id,
    'registrations:' + JSON.stringify(rows.map((row) => row.name)),
    ['crdWorkerSessions', 'crdWorkers'],
    () =>
      Map.groupBy(
        tx
          .select()
          .from(crdWorkerSessions)
          .where(
            and(
              eq(crdWorkerSessions.coordinatorId, id),
              among(
                crdWorkerSessions.name,
                rows.map((row) => row.name),
              ),
            ),
          )
          .orderBy(crdWorkerSessions.name, crdWorkerSessions.n)
          .all(),
        (session) => session.name,
      ),
  );
  // The last session is shown, the current one is asked for its facts: the same one but for an archived Worker.
  const shown = [...registrations.values()].flatMap((history) =>
    history.filter((session, i) => session.endedAt === null || i === history.length - 1),
  );
  const states = sessionStates(
    host,
    tx,
    shown.map((session) => session.sessionId),
  );
  const withBackground = rows.filter((row) =>
    registrations.get(row.name)?.some(({ sessionId }) => states.get(sessionId)?.backgroundTaskDetails?.length),
  );
  return {
    registrations,
    states,
    speeches: lastPrivateSpeeches(tx, id, rows),
    waiting: kept(tx, id, 'waitingSince', ['crdQuestions'], () => waitingSince(tx, id)),
    reviews: reviewsWaitingSince(tx, id),
    hidden: workersWithHiddenText(tx, id, withBackground),
    blocked: blockedReader(host),
  };
}

/**
 * The Worker as read, and the reading of its session behind it. now: what the state of the moment is worked out
 * against (10b's stalled).
 */
function workerDetails(
  ctx: ReadCtx,
  row: WorkerRow,
  worktree: WorktreeRow | null,
  history: WorkerSessionRow[],
  current: WorkerSessionRow | undefined,
  sources: ReturnType<typeof workerSources>,
  now: string,
) {
  const last = history.at(-1);
  const session = row.status === 'active' ? current : undefined;
  const facts = session && sources.states.get(session.sessionId);
  // What the next input will see, failures the session shows before their events included (workers/sessions.ts).
  const failStreak = isBtw(row) ? 0 : inputFailStreak(row, session, facts);
  const failing = row.status === 'active' && failStreak >= ctx.limits.workerFailureCap;
  let state = last ? sessionWorkerState(last, sources.states.get(last.sessionId), failing) : null;
  const speech = sources.speeches.get(row.name) ?? null;
  const talking = row.takenOverAt && speech && speech > row.takenOverAt ? speech : row.takenOverAt;
  if (row.status === 'active' && state?.state === 'idle') {
    const asked = sources.waiting.get(row.name);
    const file = sources.reviews.get(row.name);
    const waiting = asked && file ? (asked < file ? asked : file) : (asked ?? file);
    if (talking)
      state = {
        state: 'waiting_user',
        waitingFor: 'conversation',
        reason: null,
        since: talking > state.since ? talking : state.since,
      };
    else if (waiting)
      state = {
        state: 'waiting_user',
        waitingFor: asked ? 'question' : 'review',
        reason: null,
        since: waiting > state.since ? waiting : state.since,
      };
  }
  // Whether a reply of the Worker is still on its way to the Thread (10b): the idle and quiet clocks read this, not the session.
  // stalled (10b): the stall clock's own reading at the same now (workers/stall.ts); null when not stalled or not seen.
  const reading = facts
    ? stallReading(
        { session, facts, blocked: sources.blocked(facts), hidden: sources.hidden.has(row.name) },
        state,
        ctx.limits,
        now,
      )
    : null;
  const stalled = stalledOf(reading);
  const longTurnSince = reading?.duration.kind === 'stalled' && !reading.backgroundOnly ? reading.duration.since : null;
  const worker = {
    ...row,
    /** How the worktree stands that its session runs in (worktree has its name). */
    inWorktree: worktree ? workerWorktree(worktree, row.cwd) : null,
    contextSwitch: row.fullContext
      ? { tokens: ctx.limits.advisorContextLimit, cacheTokens: ctx.limits.advisorCacheContextLimit }
      : null,
    failStreak,
    failing,
    state,
    stalled,
    waitingSince: reading?.waitingSince ?? null,
    background: backgroundInput(reading?.background.backgroundTaskDetails, now),
    longTurnSince,
    takeover: row.takenOverAt ? { since: row.takenOverAt, talked: speech !== null } : null,
    // Whether an interrupt now would find a turn (G4): the sessions package's own test, the same as interrupt()'s.
    // Never the deputy's: who does not want to wait for it answers the Question.
    interruptible: !isDeputy(row) && (facts?.interruptible ?? false),
    replyInFlight: replyInFlight(session, facts),
    sessions: history,
  };
  return { worker, reading };
}

export function ownerOfSession(tx: Tx, sessionId: string) {
  return ownersOfSessions(tx, [sessionId]).get(sessionId) ?? null;
}

/** The Coordinator and the Router or Worker each of these sessions is registered for; one of nobody is absent. */
export function ownersOfSessions(tx: Tx, sessionIds: readonly string[]) {
  const c = crdCoordinators;
  const owner = { coordinatorId: c.id, title: c.title };
  const workers = tx
    .select({ sessionId: crdWorkerSessions.sessionId, ...owner, who: crdWorkerSessions.name, n: crdWorkerSessions.n })
    .from(crdWorkerSessions)
    .innerJoin(c, eq(c.id, crdWorkerSessions.coordinatorId))
    .where(among(crdWorkerSessions.sessionId, sessionIds))
    .all();
  const routers = tx
    .select({ sessionId: crdRouterSessions.sessionId, ...owner, who: sql<string>`'router'`, n: crdRouterSessions.n })
    .from(crdRouterSessions)
    .innerJoin(c, eq(c.id, crdRouterSessions.coordinatorId))
    .where(among(crdRouterSessions.sessionId, sessionIds))
    .all();
  return new Map([...workers, ...routers].map(({ sessionId, ...owned }) => [sessionId, owned]));
}

// ---- Artifacts, attachments and reply files (kb/plans/coordinator/artifacts.md「读模型」, 9b) ----

/**
 * What the user wrote on this version, in order; quote null: on the whole of it, or on the item of the page. file: the
 * one that went along which the quote is from; null: the main one. spot: what they marked, with the picture taken of
 * it. images: the pictures of the comment.
 */
export function readArtifactAnnotations(db: Tx, id: string, key: string) {
  if (!artifactExists(db, id, key)) return;
  const e = crdEntries;
  const rows = db
    .select({ entry: e.seq, at: e.at, content: e.content })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(e.kind, 'user.message'),
        visibleToRouter(),
        sql`exists (select 1 from json_each(${e.links}) where value = ${key})`,
      ),
    )
    .orderBy(asc(e.seq))
    .all();
  const { attachments } = entryFiles(
    db,
    id,
    rows.flatMap(({ entry, content }) => (Array.isArray(content.attachments) ? [entry] : [])),
  );
  return rows.flatMap(({ entry, at, content }) =>
    ((content.refs ?? []) as MessageRef[]).flatMap((ref) =>
      ref.to === key && 'text' in ref
        ? [
            {
              entry,
              at,
              quote: 'quote' in ref ? ref.quote : null,
              item: 'item' in ref ? ref.item : null,
              file: ('quote' in ref && ref.file) || null,
              spot: shownSpot(ref, attachments.get(entry) ?? []),
              text: ref.text,
              images: picturesOf(ref, attachments.get(entry) ?? []),
            },
          ]
        : [],
    ),
  );
}

/**
 * The acceptance page or plan page of this version, what the user last said of those before it, who checked it (null:
 * a plan page), and what of it the records do not bear out (none before its turn has ended); undefined: none.
 */
export function readPage(db: Tx, id: string, key: string) {
  const found = pageAt(db, id, key);
  return (
    found && {
      page: found.page,
      said: lastSaid(db, id, found),
      checked: pageCheck(db, id, found),
      unmatched: found.row.pageChecks?.unmatched ?? [],
    }
  );
}

/** Every Artifact, oldest first, with the session's number and the seq of the turn's worker.turn_end (null: not ended). */
export function readArtifacts(db: Tx, id: string) {
  return kept(
    db,
    id,
    'readArtifacts',
    [
      'crdArtifacts',
      'crdArtifactFiles',
      'crdWorkerSessions',
      'crdTasks',
      'crdAssignments',
      'e:worker.turn_end',
      'e:user.message',
      'e:held',
      'e:input',
    ],
    () => artifactsRead(db, id),
  );
}
function artifactsRead(db: Tx, id: string) {
  const sessions = new Map(
    db
      .select({ sessionId: crdWorkerSessions.sessionId, n: crdWorkerSessions.n })
      .from(crdWorkerSessions)
      .where(eq(crdWorkerSessions.coordinatorId, id))
      .all()
      .map((row) => [row.sessionId, row.n]),
  );
  const turnEnds = new Map(
    db
      .select({ sessionId: crdEntries.sessionId, turn: crdEntries.turn, seq: crdEntries.seq })
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.kind, 'worker.turn_end')))
      .all()
      .map((row) => [row.sessionId + '/' + row.turn, row.seq]),
  );
  const members = Map.groupBy(artifactMembers(db, id), (file) => artifactId(file.n, file.version));
  const aboutOf = artifactAbout(db, id);
  const rows = allArtifacts(db, id);
  const latest = latestVersions(rows);
  const results = followedBy(rows);
  const approved = approvedVersions(db, id, rows);
  return rows.map((a) => ({
    ...a,
    kind: reportKind(a),
    follows: followsOf(a, approved),
    followedBy: results(a),
    files: (members.get(artifactId(a.n, a.version)) ?? []).map(({ path, name, mime, size, fileId }) => ({
      path,
      name,
      mime,
      size,
      fileId,
    })),
    version: a.version ?? 1,
    sessionNumber: sessions.get(a.sessionId) ?? null,
    turnEndEntry: turnEnds.get(a.sessionId + '/' + a.turn) ?? null,
    about: aboutText(aboutOf(a)),
    unopened: unopened(a, latest.get(a.n)!),
  }));
}

const aboutText = (about: ArtifactAbout | null) =>
  about && { task: about.task === null ? null : 'T' + about.task, text: about.text };

/** For these entries: the attachments of user.message, the reply files of worker.turn_end. */
export function entryFiles(db: Tx, id: string, seqs: number[]) {
  const attachments = new Map<number, AttachmentRow[]>();
  for (const row of attachmentRows(db, id, seqs))
    attachments.set(row.entry, [...(attachments.get(row.entry) ?? []), row]);
  const replyFiles = new Map<number, ReplyFileRow[]>();
  if (seqs.length)
    for (const row of db
      .select()
      .from(crdReplyFiles)
      .where(and(eq(crdReplyFiles.coordinatorId, id), among(crdReplyFiles.entry, seqs)))
      .orderBy(asc(crdReplyFiles.n))
      .all())
      replyFiles.set(row.entry, [...(replyFiles.get(row.entry) ?? []), row]);
  return { attachments, replyFiles };
}

export function readReplyFile(db: Tx, id: string, n: number): ReplyFileRow | null {
  return (
    db
      .select()
      .from(crdReplyFiles)
      .where(and(eq(crdReplyFiles.coordinatorId, id), eq(crdReplyFiles.n, n)))
      .get() ?? null
  );
}

/** What a Question was asked from, and the work it was about as that stood then. */
interface QuestionReferences {
  sources: string[];
  materials: string[];
  /** worker: null when it cannot be told; task: null when that Worker was never given one. */
  about: { worker: string | null; task: string | null };
}

/** Read only the turns the questions can refer to, once per overview, even for six questions per group. */
export function questionReferences(db: Tx, id: string) {
  return kept(
    db,
    id,
    'references',
    ['crdQuestions', 'crdArtifacts', 'crdTasks', 'crdAssignments', 'e:batch', 'e:router.turn_end', 'e:worker.turn_end'],
    () => readReferences(db, id),
  );
}
function readReferences(db: Tx, id: string) {
  const references = new Map<number, QuestionReferences>();
  const questions = allQuestions(db, id);
  if (!questions.length) return references;

  const here = eq(crdEntries.coordinatorId, id);
  const asked = db
    .select({ seq: crdEntries.seq, batch: crdEntries.byBatch })
    .from(crdEntries)
    .where(
      and(
        here,
        inArray(
          crdEntries.seq,
          questions.map((q) => q.askedEntry),
        ),
      ),
    )
    .all();
  const batchOf = new Map(asked.map(({ seq, batch }) => [seq, batch]));
  const batches = asked.flatMap(({ batch }) => (batch === null ? [] : [batch]));
  const linked = questions.flatMap((q) => q.links.flatMap((link) => entrySeq(link) ?? []));
  const split = keeping(db);
  // Each lookup has its own index. OR plus ORDER BY seq would walk the entire Thread.
  const read = (
    column: typeof crdEntries.seq | typeof crdEntries.inBatch | typeof crdEntries.byBatch,
    numbers: number[],
    kind: 'worker.turn_end' | 'router.turn_end',
  ) =>
    numbers.length
      ? db
          .select({
            seq: crdEntries.seq,
            kind: crdEntries.kind,
            from: crdEntries.from,
            ...(split ? {} : { content: crdEntries.content }),
            inBatch: crdEntries.inBatch,
            byBatch: crdEntries.byBatch,
          })
          .from(crdEntries)
          // Unary + disqualifies kind as an index term. Otherwise SQLite chooses all turns of this
          // kind over the batch index as soon as a question list spans several batches.
          .where(and(here, inArray(column, numbers), sql`+${crdEntries.kind} = ${kind}`))
          .all()
      : [];
  const found = [
    ...read(crdEntries.seq, linked, 'worker.turn_end'),
    ...read(crdEntries.inBatch, batches, 'worker.turn_end'),
    ...read(crdEntries.byBatch, batches, 'router.turn_end'),
  ];
  const details = ({ reply, artifacts }: Record<string, unknown>) => ({
    hasText: typeof reply === 'string' && reply.trim() !== '',
    artifacts,
  });
  const says =
    split &&
    perEntry(
      db,
      id,
      'turns',
      found.map((t) => t.seq),
      (seqs) =>
        new Map(
          db
            .select({
              seq: crdEntries.seq,
              reply: sql<string>`json_extract(${crdEntries.content}, '$.reply')`,
              artifacts: sql<string | null>`${crdEntries.content} -> '$.artifacts'`,
            })
            .from(crdEntries)
            .where(and(here, among(crdEntries.seq, seqs)))
            .all()
            .map((r) => [
              r.seq,
              details({
                reply: r.reply,
                artifacts: r.artifacts === null ? undefined : JSON.parse(r.artifacts),
              }),
            ]),
        ),
    );
  const turns = [
    ...new Map(
      found.map((turn) => [
        turn.seq,
        { ...turn, content: says ? says.get(turn.seq)! : details(turn.content! as Record<string, unknown>) },
      ]),
    ).values(),
  ].sort((a, b) => a.seq - b.seq);

  const materialsAt = questionMaterials(allArtifacts(db, id));
  const workers = new Map<number, typeof turns>();
  const routers = new Map<number, typeof turns>();
  const bySeq = new Map<number, (typeof turns)[number]>();
  for (const turn of turns) {
    const worker = turn.kind === 'worker.turn_end';
    if (worker) bySeq.set(turn.seq, turn);
    const batch = worker ? turn.inBatch : turn.byBatch;
    if (batch === null) continue;
    const index = worker ? workers : routers;
    const list = index.get(batch) ?? [];
    list.push(turn);
    index.set(batch, list);
  }

  const inHand = taskInHand(db, id);
  /** Of the Coordinator's own: the one Worker whose reply it asked from. Several or none, nobody is guessed. */
  const answered = (batch: number | null | undefined) => {
    const names = new Set(
      (batch == null ? [] : (workers.get(batch) ?? [])).flatMap(({ from, content }) => (content.hasText ? [from] : [])),
    );
    return names.size === 1 ? [...names][0]! : null;
  };

  for (const q of questions) {
    const batch = batchOf.get(q.askedEntry);
    const worker = q.forWorker ?? answered(batch);
    const task = worker === null ? undefined : inHand(worker, q.proposedEntry ?? q.askedEntry, q.createdAt);
    const about = { worker, task: task ? 'T' + task.n : null };
    // The turn a Worker's Question came with; of the Router's own, every turn of the batch it was asked from.
    const linkedTurns = q.links.flatMap((link) => entrySeq(link) ?? []);
    const replies = linkedTurns.length
      ? linkedTurns.map((seq) => bySeq.get(seq))
      : batch == null
        ? []
        : (workers.get(batch) ?? []);
    const sources: string[] = [];
    const materials = new Set<string>();
    for (const turn of [...replies, ...(batch == null ? [] : (routers.get(batch) ?? []))]) {
      if (!turn) continue;
      const { hasText, artifacts } = turn.content;
      // Keep submissions on explicitly linked turns even when the reply itself was empty.
      if (!hasText && !linkedTurns.includes(turn.seq)) continue;
      if (Array.isArray(artifacts)) for (const artifact of artifacts) materials.add(displayArtifact(artifact.id));
      if (!hasText) continue;
      sources.push(entryId(turn.seq));
    }
    const text = [q.question, q.impact, ...q.options.flatMap((o) => [o.name, o.description ?? ''])].join('\n');
    references.set(q.n, { sources, materials: materialsAt(materials, text, q.askedEntry), about });
  }
  return references;
}

/** What only an opened group shows, by its `askedEntry`: when it was sent to the user and what they submitted. */
export function questionGroup(db: Tx, id: string, group: number) {
  const questions = db
    .select({ n: crdQuestions.n, proposedEntry: crdQuestions.proposedEntry })
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.askedEntry, group)))
    .all();
  if (!questions.length) return null;
  const refs = questions.map(({ n }) => sql`${'Q' + n}`);
  const answer = db
    .select({ seq: crdEntries.seq, content: crdEntries.content })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.kind, 'user.answer'),
        gt(crdEntries.seq, group),
        sql`exists (select 1 from json_each(${crdEntries.links}) where value in (${sql.join(refs, sql`, `)}))`,
      ),
    )
    .orderBy(desc(crdEntries.seq))
    .get();
  const { note } = answer?.content ?? {};
  // A proposal not sent yet stands under the call that proposed it.
  const sent = questions.some(({ proposedEntry }) => proposedEntry !== group);
  return {
    askedAt: sent ? (readEntry(db, id, group)?.at ?? null) : null,
    answer: answer ? { seq: answer.seq, note: typeof note === 'string' ? note : null } : null,
  };
}

/**
 * Each done Task's evidence (D276): the Artifacts of the turn whose reply approved it; when the user did, the
 * versions of its files they gave LGTM (approvedByUser).
 */
export function taskEvidence(db: Tx, id: string): Map<number, string[]> {
  return kept(
    db,
    id,
    'evidence',
    ['crdTasks', 'crdArtifacts', 'crdAssignments', 'e:user.message', 'e:held', 'e:input'],
    () => readEvidence(db, id),
  );
}
function readEvidence(db: Tx, id: string): Map<number, string[]> {
  const rows = db
    .select({
      n: crdTasks.n,
      approvalEntry: crdTasks.approvalEntry,
      kind: crdEntries.kind,
      artifacts: sql<string | null>`${crdEntries.content} -> '$.artifacts'`,
    })
    .from(crdTasks)
    .leftJoin(
      crdEntries,
      and(
        eq(crdEntries.coordinatorId, crdTasks.coordinatorId),
        eq(crdEntries.seq, crdTasks.approvalEntry),
        inArray(crdEntries.kind, ['worker.turn_end', 'user.message', 'user.answer']),
      ),
    )
    .where(eq(crdTasks.coordinatorId, id))
    .orderBy(crdTasks.n)
    .all();
  const evidence = new Map(
    rows.map(({ n, kind, artifacts }) => {
      const listed: unknown = kind === 'worker.turn_end' && artifacts !== null ? JSON.parse(artifacts) : null;
      return [n, Array.isArray(listed) ? listed.map((a: { id: string }) => displayArtifact(a.id)) : []];
    }),
  );
  const byUser = rows.filter(({ kind }) => kind === 'user.message' || kind === 'user.answer');
  for (const [n, files] of approvedByUser(db, id, byUser)) evidence.set(n, files);
  return evidence;
}
