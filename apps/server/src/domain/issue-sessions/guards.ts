import { issueChanged, type IssueChange } from '../issues/changes.ts';
import type { ClientActor } from '@vibench/http';
import type { ProtocolError } from '@vibench/protocol';
import { and, eq } from 'drizzle-orm';
import type { WebEvent } from '../../bus.ts';
import type { Tx } from '../../db/client.ts';
import { issueItemVersions, type AttentionReason, type IssueQueueRow, type QueuePayload } from '../../db/schema.ts';
import { AppError } from '../../errors.ts';
import type { AttachmentDeliveryError } from '../attachment-delivery.ts';
import { clearAttention, raiseAttention } from './attention.ts';
import { runOf, runStatus, setRunStatus } from './runs.ts';
import { versionView } from './issue-items.ts';
import type { Place } from './main-branch.ts';
import { requireLiveProject, findSessionOfIssue, isSuperseded, requireUserSession, sessionsOfIssue } from '../queries.ts';
import { dequeue, enqueue } from './queue.ts';
import { type IssueRow, type SessionRow, isAlive } from '../views.ts';
import { type SessionFacts, withFacts } from './facts.ts';

// The checks at the entries of the device engine's commands (issue-on-sessions.md 6BC「入口处的检查」), and the
// queue's two writes, as the old module's service.ts has them. A session is always read with its facts (withFacts):
// the state columns of a new session's business row are never read (「数据变动」6BC).

/** A session's business row with its facts: what every check here reads. */
export type FactRow = SessionRow & SessionFacts;

export const ISSUE_DEVICE_LOCKED = {
  code: 'issue_device_locked',
  message: 'Issue 只能在项目主设备上执行，旧的子设备会话仅供查看',
} as const;

export function requireMainDevice(tx: Tx, session: Pick<SessionRow, 'issueId' | 'deviceId'>) {
  if (session.deviceId !== requireLiveProject(tx, runOf(tx, session.issueId).projectId).deviceId)
    throw new AppError(409, ISSUE_DEVICE_LOCKED.code, ISSUE_DEVICE_LOCKED.message);
}

export const OFFLINE: ProtocolError = { code: 'dispatcher_offline', message: 'Dispatcher 不在线' };

/**
 * What keeps a queue entry waiting for the next try rather than failing it (kb/docs/server-api.md「主分支持有与排队」).
 * issue_busy is also what a stop that did not end within its wait is refused with (stopAndWait).
 */
export const TEMPORARY = new Set([
  'dispatcher_offline',
  'dispatcher_disconnected',
  'command_timeout',
  'agent_check_unanswered',
  'claude_halted',
  'main_branch_busy',
  'issue_busy',
  'main_session_busy',
  'issue_lifecycle_busy',
  'continue_in_progress',
  'answer_submitting',
]);

/** The session of the user's with its facts. */
function sessionNow(tx: Tx, sessionId: string): FactRow {
  return withFacts(tx, requireUserSession(tx, sessionId));
}

/** The issue's main session with its facts; undefined before it started. */
export function mainNow(tx: Tx, issueId: string): FactRow | undefined {
  const main = findSessionOfIssue(tx, issueId);
  return main && withFacts(tx, main);
}

/** Every coding session of the issue with its facts, oldest first. */
export function sessionsNow(tx: Tx, issueId: string): FactRow[] {
  return sessionsOfIssue(tx, issueId).map((session) => withFacts(tx, session));
}

export function requireUnended(tx: Tx, issueId: string): void {
  const issue = runOf(tx, issueId);
  if (issue.status === 'done' || issue.status === 'cancelled')
    throw new AppError(409, 'issue_ended', 'Issue 已结束，重新打开后才能继续');
}

/**
 * A session of an issue that has not ended takes commands: the main session, and the ones before it the user goes
 * back to. What they do leaves the issue alone: its status and attention follow the main session.
 */
export function requireOpen(tx: Tx, sessionId: string): FactRow {
  const session = sessionNow(tx, sessionId);
  requireUnended(tx, session.issueId);
  requireMainDevice(tx, session);
  return session;
}

/** For what only the main session takes: continuing after the usage limit. */
export function requireCurrent(tx: Tx, sessionId: string): FactRow {
  const session = requireOpen(tx, sessionId);
  if (isSuperseded(tx, session))
    throw new AppError(409, 'session_superseded', '已有更新的会话接着做，只有主会话可以这样做');
  return session;
}

/** The session takes no command: one from before the switch, or one its device lost (问题 3). */
export function readOnly(): AppError {
  return new AppError(409, 'session_read_only', '这条会话只能查看，不能再发消息或恢复，请新建会话');
}

export function requireWritable(session: FactRow): void {
  if (session.readOnly !== null) throw readOnly();
}

/** A session at work is stopped only when the user agreed to it, as when an issue ends. then: what comes after. */
export function requireIdle(session: FactRow, interrupt: boolean | undefined, then: string): void {
  if (isAlive(session) && (session.turnActive || session.backgroundTasks > 0) && !interrupt)
    throw new AppError(409, 'issue_busy', `Agent 正在工作，确认后会先打断再${then}`);
}

/**
 * Executing the plan of an older session, or of one that was deleted (source null), waits for the main session: at
 * work it is refused, there is no interrupt to agree to. Returns the main session to stop first, null when the source
 * is the main one. An issue without sessions has not started: nothing to execute after.
 */
export function requireMainIdle(tx: Tx, issueId: string, source: SessionRow | null): FactRow | null {
  const main = mainNow(tx, issueId);
  if (!main) throw new AppError(409, 'issue_not_startable', 'Issue 还没启动，先启动再执行 plan');
  if (main.id === source?.id) return null;
  if (isAlive(main) && (main.turnActive || main.backgroundTasks > 0))
    throw new AppError(409, 'main_session_busy', '主会话正在进行，想要执行，先停止主会话');
  return main;
}

export function notQueued(): AppError {
  return new AppError(409, 'not_queued', '这个 Issue 没有在排队');
}

export function cancelWaiting(tx: Tx, issueId: string, timestamp: string, outcome: 'cancelled' | 'dropped') {
  const { entry, webEvents } = dequeue(tx, issueId, outcome, timestamp);
  if (!entry) {
    if (outcome === 'cancelled') throw notQueued();
    return [];
  }
  return [...webEvents, ...restoreAfterQueue(tx, entry, timestamp)];
}

export function dropQueueOnClose(tx: Tx, issueId: string, timestamp: string, what: IssueChange) {
  if (typeof what !== 'object' || what.from !== 'open' || what.to === 'open') return [];
  if (runStatus(tx, issueId)?.status !== 'waiting') return [];
  // Keep activity updates. The outer state notification builds the final card after the board follows.
  return cancelWaiting(tx, issueId, timestamp, 'dropped').filter((event) => event.type !== 'issue.updated');
}

/** The issue queues for the place (status waiting): whatever it waited for ends. */
export function queueIssue(
  tx: Tx,
  issueId: string,
  place: Place,
  payload: QueuePayload,
  userId: string,
  timestamp: string,
  by?: ClientActor,
): WebEvent[] {
  const issue = runOf(tx, issueId);
  const events = [
    ...clearAttention(tx, issueId, { by: 'agent' }, timestamp),
    ...enqueue(tx, { issueId, projectId: issue.projectId, place, payload, userId }, timestamp, by),
  ];
  return [...events, ...setRunStatus(tx, issueId, { status: 'waiting', errorText: null }, timestamp)];
}

/**
 * The issue is back as it was before it queued: the entry was cancelled, or it failed to start (failed: then the
 * issue's attention says so instead).
 */
export function restoreAfterQueue(
  tx: Tx,
  entry: IssueQueueRow,
  timestamp: string,
  failed?: { activityId: string; message: string },
): WebEvent[] {
  const { issueId, payload } = entry;
  const issue = runOf(tx, issueId);
  const events: WebEvent[] = [];
  const status = (status: IssueRow['status'], errorText: string | null = null) =>
    setRunStatus(tx, issueId, { status, errorText }, timestamp, 'defer');
  switch (payload.kind) {
    case 'execute': {
      status('running');
      const pending = tx
        .select({ id: issueItemVersions.id })
        .from(issueItemVersions)
        .where(and(eq(issueItemVersions.issueItemId, payload.itemId), eq(issueItemVersions.version, payload.version)))
        .get();
      if (!failed && pending && versionView(tx, pending.id).state === 'pending')
        events.push(...raiseAttention(tx, issueId, 'plan', {}, timestamp));
      break;
    }
    case 'start': {
      if (failed) {
        status('error', failed.message);
        break;
      }
      status('draft');
      break;
    }
    case 'session':
      status(payload.restore.status as IssueRow['status']);
      if (!failed && payload.restore.attention)
        events.push(
          ...raiseAttention(
            tx,
            issueId,
            payload.restore.attention.reason as AttentionReason,
            {
              activityId: payload.restore.attention.activityId ?? undefined,
              reportId: payload.restore.attention.reportId ?? undefined,
            },
            timestamp,
          ),
        );
      break;
    case 'merge':
      if (issue.toMergeAt === null) {
        status('running');
        break;
      }
      status('pending_merge');
      if (!failed) events.push(...raiseAttention(tx, issueId, 'merge_ready', {}, timestamp));
      break;
  }
  if (failed) events.push(...raiseAttention(tx, issueId, 'queue_failed', { activityId: failed.activityId }, timestamp));
  return [...events, ...issueChanged(tx, issueId, timestamp, 'refreshed')];
}

/** A start refused because an attachment could not be put on the device: which one, and what the dispatcher said. */
export function deliveryFailed(error: AttachmentDeliveryError): ProtocolError {
  return {
    code: 'attachment_delivery_failed',
    message: `附件 ${error.attachment} 没能放到设备上：${error.error.message}`,
    ...(error.error.detail === undefined ? {} : { detail: error.error.detail }),
  };
}
