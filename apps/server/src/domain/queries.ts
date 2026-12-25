import { runOf } from './issue-sessions/runs.ts';
import { requireIssue } from './issues/core.ts';
export { dependenciesOf, issueByNumber, nextIssueNumber, requireIssue } from './issues/core.ts';
export { nextUpdatedAt } from './timestamps.ts';
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import {
  type IssueWorktreeRow,
  issueWorktrees,
  projects,
  sessionItems,
  sessions,
  users,
} from '../db/schema.ts';
import { touchSessionActivities } from './issue-sessions/activities.ts';
import { AppError, notFound } from '../errors.ts';
import type { ItemData, RequestData } from '@vibench/sessions';
import type { ItemDetail } from '@vibench/http';
import { latestSubmissionsOf } from './issue-sessions/submissions.ts';
import { factsOf, withFacts } from './issue-sessions/facts.ts';
import { itemRow, itemRowOf, itemTable } from './issue-sessions/items.ts';
import { pendingInputsOf } from './issue-sessions/pending.ts';
import { continuedKey, continuedPlans, isBlockingRequest, waitingForSessions } from './waiting.ts';
import {
  type ItemView,
  type ProjectRow,
  type SessionItemRow,
  type SessionRow,
  type SessionView,
  isEnded,
  toItemView,
  toSessionView,
} from './views.ts';

// Reads and small writes that more than one service needs.

export function requireProject(tx: Tx, projectId: string): ProjectRow {
  const project = tx.select().from(projects).where(eq(projects.id, projectId)).get();
  if (!project) throw notFound('项目');
  return project;
}

export function projectDeleted(): AppError {
  return new AppError(409, 'project_deleted', '这个 Project 已经删除，恢复后才能继续');
}

/** For whatever starts, sends or changes something. Reading by address goes on with requireProject. */
export function requireLiveProject(tx: Tx, projectId: string): ProjectRow {
  const project = requireProject(tx, projectId);
  if (project.deletedAt !== null) throw projectDeleted();
  return project;
}

/** The same, by an Issue of the Project. */
export function requireLiveIssue(tx: Tx, issueId: string): void {
  requireLiveProject(tx, requireIssue(tx, issueId).projectId);
}

export function requireSession(tx: Tx, sessionId: string): SessionRow {
  const session = tx.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!session) throw notFound('会话');
  return session;
}

/**
 * The session a command of the user is for. A side agent's session (role side, finding a summary)
 * is the server's own: it can be read like any other, but takes no command.
 */
export function requireUserSession(tx: Tx, sessionId: string): SessionRow {
  const session = requireSession(tx, sessionId);
  if (session.role === 'side') throw new AppError(409, 'side_session', 'Server 找总结用的辅助会话只能查看，不接受操作');
  return session;
}

/**
 * A message, an answer and a plan sent back wait until the context has been compacted. sessionId null:
 * a plan's version whose session was deleted.
 */
export function requireNotCompacting(tx: Tx, sessionId: string | null): void {
  if (sessionId === null) return;
  const row = tx.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  if (row && factsOf(tx, row).compaction) throw sessionCompacting();
}

export function sessionCompacting(): AppError {
  return new AppError(409, 'session_compacting', '正在压缩上下文，压缩完成后才能发送');
}

/**
 * The issue's main session: the newest one. A side agent's session (role side, finding a summary)
 * is never one of the issue's sessions, here or in sessionsOfIssue.
 */
export function findSessionOfIssue(tx: Tx, issueId: string): SessionRow | undefined {
  return tx
    .select()
    .from(sessions)
    .where(and(eq(sessions.issueId, issueId), eq(sessions.role, 'coding')))
    .orderBy(desc(sessions.createdAt), desc(sql`rowid`))
    .limit(1)
    .get();
}

/** Every session of the issue, oldest first. Two created in the same millisecond keep the order they were written in. */
export function sessionsOfIssue(tx: Tx, issueId: string): SessionRow[] {
  return tx
    .select()
    .from(sessions)
    .where(and(eq(sessions.issueId, issueId), eq(sessions.role, 'coding')))
    .orderBy(asc(sessions.createdAt), asc(sql`rowid`))
    .all();
}

/** The sessions of these issues, by issue, each oldest first, in one read. */
export function sessionsOfIssues(tx: Tx, issueIds: string[]): Map<string, SessionRow[]> {
  const byIssue = new Map<string, SessionRow[]>();
  if (issueIds.length === 0) return byIssue;
  const rows = tx
    .select()
    .from(sessions)
    .where(and(inArray(sessions.issueId, issueIds), eq(sessions.role, 'coding')))
    .orderBy(asc(sessions.createdAt), asc(sql`rowid`))
    .all();
  for (const row of rows) byIssue.set(row.issueId, [...(byIssue.get(row.issueId) ?? []), row]);
  return byIssue;
}

/** A newer session of the same issue has taken over from this one: it is no longer the main session. */
export function isSuperseded(tx: Tx, session: SessionRow): boolean {
  return findSessionOfIssue(tx, session.issueId)?.id !== session.id;
}

export function sessionView(tx: Tx, session: SessionRow): SessionView {
  const ended = isEnded(runOf(tx, session.issueId));
  const waiting = ended ? null : waitingForSessions(tx, [session]);
  return toSessionView(
    withFacts(tx, session),
    ended,
    waiting?.get(session.id) ?? null,
    latestSubmissionsOf(tx, [session]).get(session.id),
    pendingInputsOf(tx, session.id),
    waiting?.questions.get(session.id),
  );
}

/** The worktrees of the issues that have one, by issue, in one read. */
export function worktreesOf(tx: Tx, issueIds: string[]): Map<string, IssueWorktreeRow> {
  if (issueIds.length === 0) return new Map();
  const rows = tx.select().from(issueWorktrees).where(inArray(issueWorktrees.issueId, issueIds)).all();
  return new Map(rows.map(row => [row.issueId, row]));
}

/**
 * The account this server is for, which the server acts for on its own (an automatic verification or
 * Code Review, a Reporter, a merge that ends the issue): its prompts render the first message and the
 * session note, its side agent looks for the summary. The oldest user, who owns the server; '' (the
 * defaults) when there is none.
 */
export function ownerUserId(tx: Tx): string {
  return ownerUser(tx)?.id ?? '';
}

export function ownerUser(tx: Tx) {
  return tx.select({ id: users.id, username: users.username }).from(users).orderBy(asc(users.createdAt), asc(users.id)).limit(1).get();
}

export interface NewItem {
  sessionId: string;
  seq?: number;
  toolUseId?: string;
  requestId?: string;
  data: ItemData;
  detail?: ItemDetail;
  /** For a request that carries a plan: the version it brought. */
  issueItemVersionId?: string;
}

export function insertItem(tx: Tx, item: NewItem, timestamp: string): ItemView {
  const row = tx
    .insert(sessionItems)
    .values({
      sessionId: item.sessionId,
      seq: item.seq ?? null,
      kind: item.data.kind,
      toolUseId: item.toolUseId ?? null,
      requestId: item.requestId ?? null,
      data: item.data,
      detail: item.detail ?? null,
      issueItemVersionId: item.issueItemVersionId ?? null,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    .returning()
    .get();
  return toItemView(row);
}

export function updateItem(
  tx: Tx,
  row: SessionItemRow,
  changes: { data: ItemData; detail?: ItemDetail },
  timestamp: string,
): ItemView {
  const updated = tx
    .update(sessionItems)
    .set({ data: changes.data, detail: changes.detail ?? row.detail, updatedAt: timestamp })
    .where(eq(sessionItems.id, row.id))
    .returning()
    .get();
  touchSessionActivities(tx, row.sessionId, [row.id], timestamp);
  return toItemView(updated);
}

/**
 * The items of the session's latest piece of work, the one its report covers: after the turn_end
 * that settled the work before it, up to its latest turn_end (end; undefined when no turn has ended
 * yet). A turn that completed while background tasks still ran (backgroundPending) settled nothing:
 * the work goes on into the next turns, so the start is the newest turn_end before the latest one
 * that is not marked. Turns from before the mark have none: one turn each, as before.
 */
export function turnBounds(tx: Tx, sessionId: string): { after: number; end: number | undefined } {
  const items = itemTable(tx, sessionId);
  const ends = and(eq(items.sessionId, sessionId), eq(items.kind, 'turn_end'));
  const end = tx.select({ id: items.id }).from(items).where(ends).orderBy(desc(items.id)).limit(1).get();
  if (!end) return { after: 0, end: undefined };
  const settled = tx.select({ id: items.id }).from(items)
    .where(and(ends, lt(items.id, end.id), sql`json_extract(${items.data}, '$.backgroundPending') IS NOT 1`))
    .orderBy(desc(items.id)).limit(1).get();
  return { after: settled?.id ?? 0, end: end.id };
}

export function requireItem(tx: Tx, sessionId: string, itemId: number): SessionItemRow {
  const items = itemTable(tx, sessionId);
  const row = itemRowOf(
    items,
    tx
      .select()
      .from(items)
      .where(and(eq(items.sessionId, sessionId), eq(items.id, itemId)))
      .get(),
  );
  if (!row) throw notFound('会话内容');
  return row;
}

/** The row of a request item. */
export type RequestRow = Omit<SessionItemRow, 'data'> & { data: RequestData };

/** The row when it holds a request; undefined when there is no row or it holds something else. */
export function requestRow(row: SessionItemRow | undefined): RequestRow | undefined {
  return row?.data.kind === 'request' ? (row as RequestRow) : undefined;
}

export function findRequest(tx: Tx, sessionId: string, requestId: string): SessionItemRow | undefined {
  const items = itemTable(tx, sessionId);
  return itemRowOf(
    items,
    tx
      .select()
      .from(items)
      .where(and(eq(items.sessionId, sessionId), eq(items.requestId, requestId)))
      .orderBy(desc(items.id))
      .limit(1)
      .get(),
  );
}

/** Requests of the session that still wait for the user, detached ones included. */
function pendingRequests(tx: Tx, sessionId: string): SessionItemRow[] {
  const items = itemTable(tx, sessionId);
  return tx
    .select()
    .from(items)
    .where(
      and(
        eq(items.sessionId, sessionId),
        eq(items.kind, 'request'),
        sql`json_extract(${items.data}, '$.state') = 'pending'`,
      ),
    )
    .orderBy(items.id)
    .all()
    .map((row) => itemRow(items, row));
}

/**
 * Whether the agent of the session is at work: a turn in progress or background tasks running, and
 * no request waiting for the user. Otherwise it waits for the user's answer, review or next message.
 * What the session's process does, whatever its issue: autoResumeMode and sessions.idleSince go by it.
 */
export function agentAtWork(tx: Tx, session: SessionRow): boolean {
  const facts = factsOf(tx, session);
  if (!facts.turnActive && facts.backgroundTasks === 0) return false;
  const pending = pendingRequests(tx, session.id);
  const continued = continuedPlans(tx, pending);
  return !pending.some((row) => isBlockingRequest(row.data) && !continued.has(continuedKey(row)));
}
