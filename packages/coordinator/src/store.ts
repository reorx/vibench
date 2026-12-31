import { and, eq, inArray, isNull, lt, max, or, sql } from 'drizzle-orm';
import { DEFAULT_DAY } from './autopilot/day.ts';
import type { Tx } from './host.ts';
import {
  type AttemptRow,
  type BatchRow,
  type CoordinatorRow,
  type DecisionRow,
  crdWorkers,
  type WorkerRow,
  crdWorkerSessions,
  type WorkerSessionRow,
  crdTasks,
  crdTaskNotes,
  type TaskRow,
  crdAssignments,
  type AssignmentRow,
  crdFlags,
  crdQuestions,
  crdReminders,
  type ReminderRow,
  crdNotices,
  type NoticeRow,
  type QuestionRow,
  type FlagRow,
  crdBatchAttempts,
  crdBatches,
  crdCoordinators,
  crdSettings,
  crdDeputyPrompts,
  crdDeputyPreferences,
  crdReadMarks,
  crdDecisions,
  crdEntries,
  crdRouterSessions,
  crdWorktrees,
  type WorktreeRow,
  crdWorktreeUses,
  type WorktreeUseRow,
  crdAttachments,
  crdArtifacts,
  crdArtifactFiles,
  crdReplyFiles,
  crdReviews,
  type ReviewRow,
  type AttachmentRow,
  type ArtifactRow,
  type EntryRow,
  type RouterSessionRow,
} from './schema.ts';
import type {
  AgentChoice,
  AttemptOutcome,
  NoticeEvent,
  NoticePayload,
  NoticeSettlement,
  PageChecks,
  SwitchReason,
} from './types.ts';

// Every write to the crd_ tables, one group per table (kb/plans/coordinator/coordinator-loop.md「写表只经
// 一层」). Nothing else in the package inserts, updates or deletes them: phase 11 declares here which
// table's change is which part of the screens. Reads may be anywhere.

export function insertDay(tx: Tx, day: (typeof crdSettings.$inferSelect)['day']) {
  tx.insert(crdSettings).values({ id: 1, day }).onConflictDoNothing().run();
}

export function recordPreferences(tx: Tx, data: typeof crdDeputyPreferences.$inferInsert) {
  return tx.insert(crdDeputyPreferences).values(data).returning({ n: crdDeputyPreferences.n }).get().n;
}

export function recordPrompt(tx: Tx, data: typeof crdDeputyPrompts.$inferInsert) {
  return tx.insert(crdDeputyPrompts).values(data).returning({ n: crdDeputyPrompts.n }).get().n;
}

/** What is not given stays as it is. */
export function saveSettings(tx: Tx, data: Partial<Omit<typeof crdSettings.$inferSelect, 'id'>>) {
  tx.insert(crdSettings)
    .values({ id: 1, day: DEFAULT_DAY, ...data })
    .onConflictDoUpdate({ target: crdSettings.id, set: data })
    .run();
}

export function insertQuestion(tx: Tx, row: QuestionRow) {
  tx.insert(crdQuestions).values(row).run();
}
export function patchQuestion(tx: Tx, id: string, n: number, fields: Partial<QuestionRow>) {
  tx.update(crdQuestions)
    .set(fields)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.n, n)))
    .run();
}
/** What the notice of a group says. rows: of the group, those that wait for the user. */
function aboutQuestions(rows: QuestionRow[]) {
  const { n, question, forWorker, askedEntry } = rows[0]!;
  return { ref: 'Q' + n, payload: { question, forWorker, askedEntry, count: rows.length } };
}
export function recordQuestionNotice(tx: Tx, rows: QuestionRow[], at: string) {
  const { coordinatorId } = rows[0]!;
  recordNotice(tx, { coordinatorId, event: 'question', occurrence: 1, ...aboutQuestions(rows), at });
}
/**
 * The notice of a group, still to be sent, says this from now on. The same row and not another one: a device that has
 * it is not told twice, and one with the same first Question would be taken for this one (recordNotice).
 */
export function renewQuestionNotice(tx: Tx, notice: Pick<NoticeRow, 'coordinatorId' | 'id'>, rows: QuestionRow[], at: string) {
  tx.update(crdNotices)
    .set({ ...aboutQuestions(rows), createdAt: at })
    .where(and(eq(crdNotices.coordinatorId, notice.coordinatorId), eq(crdNotices.id, notice.id)))
    .run();
}

export interface NoticeInput {
  coordinatorId: string;
  event: NoticeEvent;
  /** What it is about: a question's short id, the seq of a system record (E:12). */
  ref: string;
  /** The how-manyth notice of the same thing, from 1. */
  occurrence: number;
  payload: NoticePayload;
  at: string;
}

/** The words a notice keeps of what it is about (11b): the start, the host cuts it to fit a push. */
export function noticeText(text: string): string {
  return [...text].slice(0, 500).join('');
}

/**
 * One intent to tell the user, in the transaction that made it true (10a「通知」); nothing is sent from
 * here. The same thing (event, ref, occurrence) written twice is one row: the second does nothing.
 */
export function recordNotice(tx: Tx, notice: NoticeInput): void {
  const { coordinatorId } = notice;
  const last = tx
    .select({ id: max(crdNotices.id) })
    .from(crdNotices)
    .where(eq(crdNotices.coordinatorId, coordinatorId))
    .get();
  tx.insert(crdNotices)
    .values({
      coordinatorId,
      id: (last?.id ?? 0) + 1,
      event: notice.event,
      ref: notice.ref,
      occurrence: notice.occurrence,
      payload: notice.payload,
      createdAt: notice.at,
    })
    .onConflictDoNothing()
    .run();
}

/** Settles a notice not settled yet (11b); false when it was settled before (or is no more). */
export function settleNotice(tx: Tx, coordinatorId: string, id: number, as: NoticeSettlement, at: string): boolean {
  return (
    tx
      .update(crdNotices)
      .set({ settledAt: at, settledAs: as })
      .where(and(eq(crdNotices.coordinatorId, coordinatorId), eq(crdNotices.id, id), isNull(crdNotices.settledAt)))
      .returning({ id: crdNotices.id })
      .all().length > 0
  );
}

/**
 * Deletes the notices settled before the cutoff (11b); returns which. A Coordinator's latest notice stays
 * whatever it is: recordNotice numbers from the largest there is, so a number once given is never given
 * again (the host keys its deliveries and the push's noticeId by it).
 */
export function purgeNotices(tx: Tx, cutoff: string): { coordinatorId: string; id: number }[] {
  return tx
    .delete(crdNotices)
    .where(
      and(
        lt(crdNotices.settledAt, cutoff),
        sql`"crd_notices"."id" < (select max("latest"."id") from "crd_notices" "latest" where "latest"."coordinator_id" = "crd_notices"."coordinator_id")`,
      ),
    )
    .returning({ coordinatorId: crdNotices.coordinatorId, id: crdNotices.id })
    .all();
}

// ---- crd_coordinators ----

export function insertCoordinator(tx: Tx, row: typeof crdCoordinators.$inferInsert): void {
  tx.insert(crdCoordinators).values(row).run();
}

/** The user asked for a new Router session (true), or it happened (false). */
export function setRouterSwitch(tx: Tx, id: string, requested: boolean): void {
  tx.update(crdCoordinators).set({ routerSwitch: requested }).where(eq(crdCoordinators.id, id)).run();
}

export function updateCoordinator(tx: Tx, id: string, patch: Partial<Omit<CoordinatorRow, 'id' | 'createdAt'>>): void {
  tx.update(crdCoordinators).set(patch).where(eq(crdCoordinators.id, id)).run();
}

/** The quiet clock's marks (10b): a field not given stays. */
export function setQuiet(
  tx: Tx,
  id: string,
  quiet: Partial<Pick<CoordinatorRow, 'quietCount' | 'quietNextAt' | 'quietEntry'>>,
): void {
  if (quiet.quietCount === undefined && quiet.quietNextAt === undefined && quiet.quietEntry === undefined) return;
  tx.update(crdCoordinators).set(quiet).where(eq(crdCoordinators.id, id)).run();
}

/** The quiet is counted from the start again: someone has the ball, a stir, a reopen. */
export function clearQuiet(tx: Tx, id: string): void {
  setQuiet(tx, id, { quietCount: 0, quietNextAt: null, quietEntry: null });
}

// ---- crd_reminders (10b) ----

/** A new reminder, pending; its number (R<n>): one more than the coordinator's largest, so never one reused. */
export function insertReminder(
  tx: Tx,
  row: Pick<ReminderRow, 'coordinatorId' | 'dueAt' | 'text' | 'createdAt'>,
): number {
  const last = tx
    .select({ n: max(crdReminders.n) })
    .from(crdReminders)
    .where(eq(crdReminders.coordinatorId, row.coordinatorId))
    .get()?.n;
  const n = (last ?? 0) + 1;
  tx.insert(crdReminders)
    .values({ ...row, n, status: 'pending', settledAt: null })
    .run();
  return n;
}

/** A pending reminder told to the Router (fired) or cancelled; false when it was not pending (the other came first). */
export function settleReminder(tx: Tx, id: string, n: number, status: 'fired' | 'cancelled', at: string): boolean {
  return (
    tx
      .update(crdReminders)
      .set({ status, settledAt: at })
      .where(and(eq(crdReminders.coordinatorId, id), eq(crdReminders.n, n), eq(crdReminders.status, 'pending')))
      .returning({ n: crdReminders.n })
      .get() !== undefined
  );
}

// ---- crd_router_sessions ----

export function insertRouterSession(
  tx: Tx,
  row: Omit<typeof crdRouterSessions.$inferInsert, 'endedAt' | 'itemsCursor' | 'lastTurn' | 'contextLimitOverride'>,
): RouterSessionRow {
  const session = {
    ...row,
    overviewTools: true,
    recapTools: true,
    endedAt: null,
    itemsCursor: null,
    lastTurn: null,
    contextLimitOverride: null,
  };
  tx.insert(crdRouterSessions).values(session).run();
  return session;
}

export function setRouterThreshold(
  tx: Tx,
  coordinatorId: string,
  n: number,
  contextLimitOverride: number | null,
): void {
  tx.update(crdRouterSessions)
    .set({ contextLimitOverride })
    .where(and(eq(crdRouterSessions.coordinatorId, coordinatorId), eq(crdRouterSessions.n, n)))
    .run();
}

/** in-project (S7): how far the session's items and turn ends have been read. A field not given stays. */
export function setRouterItems(
  tx: Tx,
  coordinatorId: string,
  n: number,
  read: Partial<Pick<RouterSessionRow, 'itemsCursor' | 'lastTurn'>>,
): void {
  if (read.itemsCursor === undefined && read.lastTurn === undefined) return;
  tx.update(crdRouterSessions)
    .set(read)
    .where(and(eq(crdRouterSessions.coordinatorId, coordinatorId), eq(crdRouterSessions.n, n)))
    .run();
}

/** The session was replaced. */
export function endRouterSession(tx: Tx, coordinatorId: string, n: number, at: string): void {
  tx.update(crdRouterSessions)
    .set({ endedAt: at })
    .where(
      and(
        eq(crdRouterSessions.coordinatorId, coordinatorId),
        eq(crdRouterSessions.n, n),
        isNull(crdRouterSessions.endedAt),
      ),
    )
    .run();
}

// ---- crd_entries ----

export type NewEntry = Omit<
  EntryRow,
  | 'seq'
  | 'coordinatorId'
  | 'inBatch'
  | 'inputSession'
  | 'inputId'
  | 'rejected'
  | 'held'
  | 'heldDetail'
  | 'filesCheckedAt'
  | 'sendId'
> &
  Partial<Pick<EntryRow, 'rejected' | 'held' | 'heldDetail' | 'filesCheckedAt' | 'sendId'>>;

/** Entries are append-only. Let SQLite arbitrate concurrent reports from different logins. */
export function markRead(tx: Tx, coordinatorId: string, user: string, seq: number, updatedAt: string): number | null {
  if (!Number.isSafeInteger(seq) || seq < 1 || seq > lastEntrySeq(tx, coordinatorId)) return null;
  const current = crdReadMarks.seq;
  return tx
    .insert(crdReadMarks)
    .values({ coordinatorId, user, seq, updatedAt })
    .onConflictDoUpdate({
      target: [crdReadMarks.coordinatorId, crdReadMarks.user],
      set: {
        seq: sql`max(${current}, excluded.seq)`,
        updatedAt: sql`case when excluded.seq > ${current} then excluded.updated_at else ${crdReadMarks.updatedAt} end`,
      },
    })
    .returning({ seq: current })
    .get()!.seq;
}

/**
 * The user looked at what the deputy took, up to this entry; it only moves on, as markRead. It says nothing of how far
 * they read: with no read position yet, the row has position 0, reached at no time.
 */
export function markDeputySeen(tx: Tx, coordinatorId: string, user: string, seq: number): number | null {
  if (!Number.isSafeInteger(seq) || seq < 1 || seq > lastEntrySeq(tx, coordinatorId)) return null;
  const current = crdReadMarks.deputySeq;
  return tx
    .insert(crdReadMarks)
    .values({ coordinatorId, user, seq: 0, updatedAt: new Date(0).toISOString(), deputySeq: seq })
    .onConflictDoUpdate({
      target: [crdReadMarks.coordinatorId, crdReadMarks.user],
      set: { deputySeq: sql`max(coalesce(${current}, 0), excluded.deputy_seq)` },
    })
    .returning({ seq: current })
    .get()!.seq;
}

/** An input cannot create or advance a read position. Late reports cannot move activity back. */
export function markActive(tx: Tx, coordinatorId: string, user: string, at: string): void {
  tx.update(crdReadMarks)
    .set({ activeAt: at })
    .where(
      and(
        eq(crdReadMarks.coordinatorId, coordinatorId),
        eq(crdReadMarks.user, user),
        or(isNull(crdReadMarks.activeAt), lt(crdReadMarks.activeAt, at)),
      ),
    )
    .run();
}

export function lastEntrySeq(tx: Tx, coordinatorId: string): number {
  return (
    tx
      .select({ seq: max(crdEntries.seq) })
      .from(crdEntries)
      .where(eq(crdEntries.coordinatorId, coordinatorId))
      .get()?.seq ?? 0
  );
}

/** The seq of the message sent under this name; null: none has arrived. */
export function sentEntrySeq(tx: Tx, coordinatorId: string, sendId: string): number | null {
  return (
    tx
      .select({ seq: crdEntries.seq })
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, coordinatorId), eq(crdEntries.sendId, sendId)))
      .get()?.seq ?? null
  );
}

/**
 * Writes an entry with the next seq of its coordinator: the largest there is, plus one, in the caller's
 * transaction. No counter: a rolled back transaction leaves no number used, so the committed ones run
 * from 1 with no gap.
 */
export function insertEntry(tx: Tx, coordinatorId: string, entry: NewEntry): number {
  const seq = lastEntrySeq(tx, coordinatorId) + 1;
  tx.insert(crdEntries)
    .values({
      ...entry,
      coordinatorId,
      seq,
      rejected: entry.rejected ?? false,
      held: entry.held ?? null,
      heldDetail: entry.heldDetail ?? null,
      filesCheckedAt: entry.filesCheckedAt ?? null,
      sendId: entry.sendId ?? null,
      inBatch: null,
      inputSession: null,
      inputId: null,
    })
    .run();
  return seq;
}

/**
 * in-project (S7): the built-in calls of a Router session's turn credited to the attempt whose turn it was.
 * Once only: those credited already stay as they are.
 */
export function creditBuiltinCalls(tx: Tx, key: AttemptKey, sessionId: string, turn: number): void {
  tx.update(crdEntries)
    .set({ byBatch: key.batch, byAttempt: key.n })
    .where(
      and(
        eq(crdEntries.coordinatorId, key.coordinatorId),
        eq(crdEntries.kind, 'router.call'),
        eq(crdEntries.sessionId, sessionId),
        eq(crdEntries.turn, turn),
        isNull(crdEntries.byBatch),
        sql`json_extract(${crdEntries.content}, '$.builtin') = 1`,
      ),
    )
    .run();
}

/** Fills in a router.call's result, in the transaction that wrote it (callTool step 5). Nothing else of an entry changes after it is written. */
export function fillCall(
  tx: Tx,
  coordinatorId: string,
  seq: number,
  fill: { content: Record<string, unknown>; rejected: boolean; links: string[] },
): void {
  tx.update(crdEntries)
    .set(fill)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        eq(crdEntries.seq, seq),
        inArray(crdEntries.kind, ['router.call', 'worker.call']),
      ),
    )
    .run();
}

/** Puts the entries into a batch: once, from none (the batch an entry went in never changes). */
export function assignBatch(tx: Tx, coordinatorId: string, seqs: number[], batch: number): void {
  if (!seqs.length) return;
  tx.update(crdEntries)
    .set({ inBatch: batch })
    .where(and(eq(crdEntries.coordinatorId, coordinatorId), inArray(crdEntries.seq, seqs), isNull(crdEntries.inBatch)))
    .run();
}

// ---- crd_batches ----

export function insertBatch(tx: Tx, row: Omit<BatchRow, 'autoRetries'>): void {
  tx.insert(crdBatches)
    .values({ ...row, autoRetries: 0 })
    .run();
}

/** How many times the package retried the batch by itself (10a); a person's retry sets it back to 0. */
export function setAutoRetries(tx: Tx, coordinatorId: string, n: number, retries: number): void {
  tx.update(crdBatches)
    .set({ autoRetries: retries })
    .where(and(eq(crdBatches.coordinatorId, coordinatorId), eq(crdBatches.n, n)))
    .run();
}

/** processing → done; a done batch never changes. */
export function finishBatch(
  tx: Tx,
  coordinatorId: string,
  n: number,
  state: 'done' | 'interrupted' = 'done',
): void {
  tx.update(crdBatches)
    .set({ state })
    .where(and(eq(crdBatches.coordinatorId, coordinatorId), eq(crdBatches.n, n), eq(crdBatches.state, 'processing')))
    .run();
}

// ---- crd_batch_attempts ----

export interface AttemptKey {
  coordinatorId: string;
  batch: number;
  n: number;
}

const attemptWhere = (key: AttemptKey) =>
  and(
    eq(crdBatchAttempts.coordinatorId, key.coordinatorId),
    eq(crdBatchAttempts.batch, key.batch),
    eq(crdBatchAttempts.n, key.n),
  );

export function insertAttempt(
  tx: Tx,
  row: Pick<AttemptRow, 'coordinatorId' | 'batch' | 'n' | 'text' | 'via' | 'startedAt' | 'deviceBoot'>,
): void {
  tx.insert(crdBatchAttempts)
    .values({
      ...row,
      routerSession: null,
      inputId: null,
      endedAt: null,
      outcome: null,
      sawTurnEnd: false,
      reason: null,
      error: null,
    })
    .run();
}

/** The session and the input an open attempt's text became. */
export function setAttemptInput(tx: Tx, key: AttemptKey, routerSession: number, inputId: string): void {
  tx.update(crdBatchAttempts)
    .set({ routerSession, inputId })
    .where(and(attemptWhere(key), isNull(crdBatchAttempts.endedAt)))
    .run();
}

/** An open attempt's text, written anew under another start of the device before it went. */
export function rewriteAttempt(tx: Tx, key: AttemptKey, row: Pick<AttemptRow, 'text' | 'deviceBoot'>): void {
  tx.update(crdBatchAttempts)
    .set(row)
    .where(and(attemptWhere(key), isNull(crdBatchAttempts.endedAt)))
    .run();
}

/** Ends an open attempt; whether it was open. */
export function endAttempt(
  tx: Tx,
  key: AttemptKey,
  end: {
    outcome: Exclude<AttemptOutcome, 'uncertain'>;
    sawTurnEnd: boolean;
    reason: string | null;
    error: string | null;
    at: string;
  },
): boolean {
  return (
    tx
      .update(crdBatchAttempts)
      .set({ outcome: end.outcome, sawTurnEnd: end.sawTurnEnd, reason: end.reason, error: end.error, endedAt: end.at })
      .where(and(attemptWhere(key), isNull(crdBatchAttempts.endedAt)))
      .returning({ n: crdBatchAttempts.n })
      .get() !== undefined
  );
}

/**
 * A retry ends the attempt still open (an uncertain one): what it was stays (uncertain); one with no
 * outcome yet ends failed, as retried.
 */
export function closeAttempt(tx: Tx, key: AttemptKey, at: string): void {
  tx.update(crdBatchAttempts)
    .set({
      endedAt: at,
      outcome: sql`coalesce(${crdBatchAttempts.outcome}, 'failed')`,
      reason: sql`coalesce(${crdBatchAttempts.reason}, 'retried')`,
    })
    .where(and(attemptWhere(key), isNull(crdBatchAttempts.endedAt)))
    .run();
}

/** An open attempt whose input may or may not have arrived: it stays open. */
export function markUncertain(tx: Tx, key: AttemptKey): void {
  tx.update(crdBatchAttempts)
    .set({ outcome: 'uncertain', reason: 'uncertain' })
    .where(and(attemptWhere(key), isNull(crdBatchAttempts.endedAt)))
    .run();
}

export function insertWorker(
  tx: Tx,
  row: Omit<
    WorkerRow,
    | 'switchRequested'
    | 'failStreak'
    | 'waitCheckedAt'
    | 'waitCount'
    | 'stallKey'
    | 'stallCount'
    | 'stallNextAt'
    | 'longTurnKey'
    | 'longTurnCount'
    | 'longTurnNextAt'
    | 'idleRemindedFor'
  >,
): void {
  tx.insert(crdWorkers)
    .values({
      ...row,
      switchRequested: false,
      failStreak: 0,
      waitCheckedAt: null,
      waitCount: 0,
      stallKey: null,
      stallCount: 0,
      stallNextAt: null,
      idleRemindedFor: null,
    })
    .run();
}

const workerWhere = (id: string, name: string) => and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.name, name));

/** The stall the Router was told of (10b), how many times, when next; null: no stall, the three cleared. */
export function setWorkerStall(
  tx: Tx,
  id: string,
  name: string,
  line: 'silent' | 'turn',
  stall: { key: string; count: number; nextAt: string } | null,
): void {
  tx.update(crdWorkers)
    .set(
      line === 'turn'
        ? { longTurnKey: stall?.key ?? null, longTurnCount: stall?.count ?? 0, longTurnNextAt: stall?.nextAt ?? null }
        : { stallKey: stall?.key ?? null, stallCount: stall?.count ?? 0, stallNextAt: stall?.nextAt ?? null },
    )
    .where(workerWhere(id, name))
    .run();
}

/** The Worker was asked about its background tasks (clocks/wait.ts): when, and the how-manyth time. */
export function setWorkerWait(tx: Tx, id: string, name: string, wait: { waitCheckedAt: string; waitCount: number }): void {
  tx.update(crdWorkers).set(wait).where(workerWhere(id, name)).run();
}

/** The idle spell recorded on the Thread (10b), by its start. */
export function setIdleReminded(tx: Tx, id: string, name: string, since: string): void {
  tx.update(crdWorkers).set({ idleRemindedFor: since }).where(workerWhere(id, name)).run();
}

/** advisor (10a): the user asked for a new session (true), or it happened (false). */
export function setWorkerSwitch(tx: Tx, id: string, name: string, requested: boolean): void {
  tx.update(crdWorkers).set({ switchRequested: requested }).where(workerWhere(id, name)).run();
}

/** The deputy's next session runs on these: any other Worker keeps what it was opened with. */
export function setWorkerChoice(tx: Tx, id: string, name: string, choice: AgentChoice): void {
  const { agent, provider = null, model, effort } = choice;
  tx.update(crdWorkers).set({ agent, provider, model, effort }).where(workerWhere(id, name)).run();
}

/** One more failure in a row (D281); the count it makes. */
export function bumpFailStreak(tx: Tx, id: string, name: string): number {
  return (
    tx
      .update(crdWorkers)
      .set({ failStreak: sql`${crdWorkers.failStreak} + 1` })
      .where(workerWhere(id, name))
      .returning({ failStreak: crdWorkers.failStreak })
      .get()?.failStreak ?? 0
  );
}

/** A turn that ended normally, or a person's words (D281): the failures in a row start again. */
export function resetFailStreak(tx: Tx, id: string, name: string): void {
  tx.update(crdWorkers).set({ failStreak: 0 }).where(workerWhere(id, name)).run();
}

export function insertWorkerSession(
  tx: Tx,
  row: Omit<
    WorkerSessionRow,
    'endedReason' | 'deathCounted' | 'turnsSeen' | 'failedRun' | 'settlingRefused' | 'prompt'
  > & { prompt?: number },
): void {
  tx.insert(crdWorkerSessions)
    .values({ ...row, endedReason: null, deathCounted: false, turnsSeen: 0, failedRun: 0, settlingRefused: [] })
    .run();
}

/** A message_worker call refused while the session's record is on its way (worker_settling): owed to the Router. */
export function addSettlingRefusal(tx: Tx, sessionId: string, seq: number): void {
  const row = tx
    .select({ refused: crdWorkerSessions.settlingRefused })
    .from(crdWorkerSessions)
    .where(eq(crdWorkerSessions.sessionId, sessionId))
    .get();
  if (!row || row.refused.includes(seq)) return;
  tx.update(crdWorkerSessions)
    .set({ settlingRefused: [...row.refused, seq] })
    .where(eq(crdWorkerSessions.sessionId, sessionId))
    .run();
}

/** The refusals the session owes the Router, oldest first, cleared: told now, or decided on by the Router. */
export function takeSettlingRefused(tx: Tx, sessionId: string): number[] {
  const row = tx
    .select({ refused: crdWorkerSessions.settlingRefused })
    .from(crdWorkerSessions)
    .where(eq(crdWorkerSessions.sessionId, sessionId))
    .get();
  if (!row?.refused.length) return [];
  tx.update(crdWorkerSessions).set({ settlingRefused: [] }).where(eq(crdWorkerSessions.sessionId, sessionId)).run();
  return row.refused;
}

/** A Worker's session ends because it was switched for a new one (10a), once: why stays as first written. */
export function endWorkerSession(tx: Tx, id: string, name: string, n: number, at: string, reason: SwitchReason): void {
  tx.update(crdWorkerSessions)
    .set({ endedAt: at, endedReason: reason })
    .where(
      and(
        eq(crdWorkerSessions.coordinatorId, id),
        eq(crdWorkerSessions.name, name),
        eq(crdWorkerSessions.n, n),
        isNull(crdWorkerSessions.endedAt),
      ),
    )
    .run();
}

/** The session's death goes into the Worker's fail_streak (D281): true the first time, false once counted. */
/** The coordinator has taken the end of this turn of the session (its event): the turns seen go up to it. */
export function markTurnSeen(tx: Tx, sessionId: string, turn: number): void {
  tx.update(crdWorkerSessions)
    .set({ turnsSeen: sql`max(${crdWorkerSessions.turnsSeen}, ${turn})` })
    .where(eq(crdWorkerSessions.sessionId, sessionId))
    .run();
}

/** The failed exit of this run of the session goes into fail_streak (D281): whether it was not counted before. */
export function markExitCounted(tx: Tx, sessionId: string, run: number): boolean {
  return (
    tx
      .update(crdWorkerSessions)
      .set({ failedRun: run })
      .where(and(eq(crdWorkerSessions.sessionId, sessionId), lt(crdWorkerSessions.failedRun, run)))
      .returning({ n: crdWorkerSessions.n })
      .get() !== undefined
  );
}

export function markDeathCounted(tx: Tx, sessionId: string): boolean {
  return (
    tx
      .update(crdWorkerSessions)
      .set({ deathCounted: true })
      .where(and(eq(crdWorkerSessions.sessionId, sessionId), eq(crdWorkerSessions.deathCounted, false)))
      .returning({ n: crdWorkerSessions.n })
      .get() !== undefined
  );
}

export function insertTaskNote(tx: Tx, id: string, task: number, author: string | null, text: string, at: string) {
  const { last } = tx
    .select({ last: max(crdTaskNotes.n) })
    .from(crdTaskNotes)
    .where(and(eq(crdTaskNotes.coordinatorId, id), eq(crdTaskNotes.task, task)))
    .get()!;
  tx.insert(crdTaskNotes)
    .values({ coordinatorId: id, task, n: (last ?? 0) + 1, author, text, at })
    .run();
}

export function insertTask(tx: Tx, row: TaskRow): void {
  tx.insert(crdTasks).values(row).run();
}

export function insertAssignment(tx: Tx, row: AssignmentRow): void {
  tx.insert(crdAssignments).values(row).run();
}

export function insertFlag(tx: Tx, row: FlagRow): void {
  tx.insert(crdFlags).values(row).run();
}

/** What a change of a Task's status and an update of a Flag make of a mute (mute_check). */
export const NOT_MUTED = { checkMutedUntil: null, checkMuteReason: null };

export function updateTask(
  tx: Tx,
  id: string,
  n: number,
  patch: Partial<Pick<TaskRow, 'status' | 'statusSince' | 'updatedAt' | 'approvalEntry' | 'droppedReason'>>,
): void {
  tx.update(crdTasks)
    .set({ ...patch, ...(patch.statusSince !== undefined && NOT_MUTED) })
    .where(and(eq(crdTasks.coordinatorId, id), eq(crdTasks.n, n)))
    .run();
}
/** The check of a Task (clocks/task-check.ts): told of, muted, or its mute over. */
export function setTaskCheck(
  tx: Tx,
  id: string,
  tasks: readonly number[],
  check: Partial<Pick<TaskRow, 'checkCount' | 'checkAt' | 'checkMutedUntil' | 'checkMuteReason'>>,
): void {
  tx.update(crdTasks)
    .set(check)
    .where(and(eq(crdTasks.coordinatorId, id), inArray(crdTasks.n, [...tasks])))
    .run();
}
export function patchFlag(
  tx: Tx,
  id: string,
  n: number,
  patch: Partial<
    Pick<
      FlagRow,
      | 'status'
      | 'statusSince'
      | 'updatedAt'
      | 'blocking'
      | 'blockingSince'
      | 'canActSince'
      | 'shelvedEntry'
      | 'shelvedAt'
      | 'impact'
      | 'state'
      | 'checkMutedUntil'
      | 'checkMuteReason'
      | 'reportedEntry'
      | 'reportedAt'
      | 'reportChecking'
    >
  >,
): void {
  tx.update(crdFlags)
    .set(patch)
    .where(and(eq(crdFlags.coordinatorId, id), eq(crdFlags.n, n)))
    .run();
}

/** inputId null: taken for that session, to go with the switch its record makes (workers/sessions.ts sendToWorker). */
export function recordWorkerInput(tx: Tx, id: string, seq: number, inputSession: string, inputId: string) {
  tx.update(crdEntries)
    .set({ inputSession, inputId })
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, seq)))
    .run();
}
export function reactivateRegistration(tx: Tx, id: string, name: string, seq: number, sessionId: string) {
  tx.update(crdWorkers).set({ status: 'active', archivedAt: null, tasksAfter: seq }).where(workerWhere(id, name)).run();
  tx.update(crdWorkerSessions)
    .set({ endedAt: null, settlingRefused: [] })
    .where(eq(crdWorkerSessions.sessionId, sessionId))
    .run();
}

export function updateWorkerDisplay(tx: Tx, id: string, name: string, display: Pick<WorkerRow, 'pinnedAt' | 'color'>) {
  tx.update(crdWorkers).set(display).where(workerWhere(id, name)).run();
}

export function archiveRegistration(tx: Tx, id: string, name: string, at: string) {
  tx.update(crdWorkers)
    .set({ status: 'archived', archivedAt: at, takenOverAt: null, pinnedAt: null })
    .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.name, name)))
    .run();
  tx.update(crdWorkerSessions)
    .set({ endedAt: at })
    .where(
      and(eq(crdWorkerSessions.coordinatorId, id), eq(crdWorkerSessions.name, name), isNull(crdWorkerSessions.endedAt)),
    )
    .run();
}
// ---- crd_decisions ----

export function insertDecision(tx: Tx, row: DecisionRow): void {
  tx.insert(crdDecisions).values(row).run();
}

// ---- 9b and Artifacts: crd_attachments, crd_artifacts, crd_reply_files, and an entry's held and files_checked_at ----

export function insertAttachments(tx: Tx, rows: AttachmentRow[]): void {
  if (rows.length) tx.insert(crdAttachments).values(rows).run();
}

/** The files of a held message are on the device: their paths, and the message goes on. */
export function deliverAttachments(tx: Tx, id: string, seq: number, paths: Map<string, string>, at: string): void {
  for (const [fileId, path] of paths)
    tx.update(crdAttachments)
      .set({ path, deliveredAt: at })
      .where(
        and(eq(crdAttachments.coordinatorId, id), eq(crdAttachments.entry, seq), eq(crdAttachments.fileId, fileId)),
      )
      .run();
}

/** held and held_detail of an entry: the one change an entry's record has after it is written (9b). */
export function setHeld(
  tx: Tx,
  id: string,
  seq: number,
  held: EntryRow['held'],
  heldDetail: EntryRow['heldDetail'],
): void {
  tx.update(crdEntries)
    .set({ held, heldDetail })
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, seq)))
    .run();
}

export function nextArtifact(tx: Tx, id: string): number {
  return (
    (tx
      .select({ n: max(crdArtifacts.n) })
      .from(crdArtifacts)
      .where(eq(crdArtifacts.coordinatorId, id))
      .get()?.n ?? 0) + 1
  );
}

export function markArtifactsCleared(tx: Tx, id: string, at: string) {
  const members = tx
    .select({ fileId: crdArtifactFiles.fileId })
    .from(crdArtifactFiles)
    .innerJoin(
      crdArtifacts,
      and(
        eq(crdArtifacts.coordinatorId, crdArtifactFiles.coordinatorId),
        eq(crdArtifacts.n, crdArtifactFiles.n),
        eq(crdArtifacts.version, crdArtifactFiles.version),
      ),
    )
    .where(and(eq(crdArtifacts.coordinatorId, id), isNull(crdArtifacts.clearedAt)))
    .all();
  const main = tx
    .update(crdArtifacts)
    .set({ clearedAt: at })
    .where(and(eq(crdArtifacts.coordinatorId, id), isNull(crdArtifacts.clearedAt)))
    .returning({ fileId: crdArtifacts.fileId })
    .all();
  return main.concat(members);
}

export function insertArtifactFile(tx: Tx, row: typeof crdArtifactFiles.$inferInsert): void {
  tx.insert(crdArtifactFiles).values(row).run();
}

export function insertArtifact(tx: Tx, row: ArtifactRow): void {
  tx.insert(crdArtifacts).values(row).run();
}

/** The same submission made again in the turn with what the user is to check. */
export function setArtifactForUser(tx: Tx, id: string, n: number, version: number, forUser: string): void {
  tx.update(crdArtifacts)
    .set({ forUser })
    .where(and(eq(crdArtifacts.coordinatorId, id), eq(crdArtifacts.n, n), eq(crdArtifacts.version, version)))
    .run();
}

/** The user has this version before them: kept the first time only. Answers whether it was; null: no such version. */
export function openArtifact(tx: Tx, id: string, n: number, version: number, at: string): boolean | null {
  const a = crdArtifacts;
  const one = and(eq(a.coordinatorId, id), eq(a.n, n), eq(a.version, version));
  const first = tx.update(a).set({ openedAt: at }).where(and(one, isNull(a.openedAt))).returning({ n: a.n }).get();
  if (first) return true;
  return tx.select({ n: a.n }).from(a).where(one).get() ? false : null;
}

/** A check of the files told the Router of these versions. */
export function listArtifacts(tx: Tx, id: string, files: readonly Pick<ArtifactRow, 'n' | 'version'>[], at: string): void {
  const a = crdArtifacts;
  for (const { n, version } of files)
    tx.update(a)
      .set({ checkListedAt: at })
      .where(and(eq(a.coordinatorId, id), eq(a.n, n), eq(a.version, version)))
      .run();
}

export function setPageChecks(tx: Tx, id: string, n: number, version: number, pageChecks: PageChecks): void {
  tx.update(crdArtifacts)
    .set({ pageChecks })
    .where(and(eq(crdArtifacts.coordinatorId, id), eq(crdArtifacts.n, n), eq(crdArtifacts.version, version)))
    .run();
}

/** Where a file stands, as components/reviews.ts reads it from the Thread; undefined: nothing was said of it. */
export function putReview(
  tx: Tx,
  id: string,
  n: number,
  review: Omit<ReviewRow, 'coordinatorId' | 'n'> | undefined,
): void {
  tx.delete(crdReviews)
    .where(and(eq(crdReviews.coordinatorId, id), eq(crdReviews.n, n)))
    .run();
  if (review)
    tx.insert(crdReviews)
      .values({ coordinatorId: id, n, ...review })
      .run();
}

/** The paths found to be files for a worker.turn_end, and that it was looked up (or given up on). */
export function recordReplyFiles(
  tx: Tx,
  id: string,
  seq: number,
  files: { path: string; artifact: number | null; artifactVersion: number | null; unsubmitted: boolean }[],
  at: string,
): void {
  let n =
    tx
      .select({ n: max(crdReplyFiles.n) })
      .from(crdReplyFiles)
      .where(eq(crdReplyFiles.coordinatorId, id))
      .get()?.n ?? 0;
  for (const file of files)
    tx.insert(crdReplyFiles)
      .values({ coordinatorId: id, n: ++n, entry: seq, ...file })
      .onConflictDoNothing()
      .run();
  tx.update(crdEntries)
    .set({ filesCheckedAt: at })
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, seq)))
    .run();
}

/** What a worktree is known by: a repository, as a directory of a device, and its name there. */
export type WorktreeKey = Pick<WorktreeRow, 'deviceId' | 'repoPath' | 'name'>;

const worktreeWhere = ({ deviceId, repoPath, name }: WorktreeKey) =>
  and(eq(crdWorktrees.deviceId, deviceId), eq(crdWorktrees.repoPath, repoPath), eq(crdWorktrees.name, name));

/** Records a worktree, over what is there of the same name (it was brought back). */
export function putWorktree(tx: Tx, row: WorktreeRow): void {
  const { deviceId: _d, repoPath: _r, name: _n, ...rest } = row;
  tx.insert(crdWorktrees)
    .values(row)
    .onConflictDoUpdate({ target: [crdWorktrees.deviceId, crdWorktrees.repoPath, crdWorktrees.name], set: rest })
    .run();
}

export function patchWorktree(tx: Tx, key: WorktreeKey, fields: Partial<Omit<WorktreeRow, keyof WorktreeKey>>): void {
  tx.update(crdWorktrees).set(fields).where(worktreeWhere(key)).run();
}

/** Somebody has to do with a worktree from now on: if a Router was told that nobody uses it, that is over. */
export function recordWorktreeUse(tx: Tx, use: WorktreeUseRow): void {
  const { deviceId, repoPath, worktree, at } = use;
  const { deviceId: d, repoPath: r, worktree: w, coordinatorId, worker, how } = crdWorktreeUses;
  tx.insert(crdWorktreeUses)
    .values(use)
    .onConflictDoUpdate({ target: [d, r, w, coordinatorId, worker, how], set: { at } })
    .run();
  patchWorktree(tx, { deviceId, repoPath, name: worktree }, { idleNoticedAt: null });
}

export function setTakeover(tx: Tx, id: string, name: string, takenOverAt: string | null) {
  tx.update(crdWorkers).set({ takenOverAt, takeoverAsked: true }).where(workerWhere(id, name)).run();
}
