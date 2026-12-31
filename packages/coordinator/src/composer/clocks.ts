import {
  conversationIdleText,
  quietText,
  quotaAlertsOffText,
  quotaAlertText,
  quotaRecoveredText,
  reminderDueText,
  fileCheckText,
  flagCheckText,
  taskCheckText,
  workerIdleText,
  workerStalledText,
  workerWaitCheckText,
  worktreeIdleText,
  worktreeRecycledText,
  worktreeRestoreFailedText,
} from '@vibench/prompts';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { visibleToRouter } from '../entries.ts';
import { entryId } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import { crdEntries, type EntryRow } from '../schema.ts';
import type { ClockRecordContent, WorkerStalledContent } from '../types.ts';

// The records the clocks write (kb/plans/coordinator/clocks-and-recovery.md「四种系统记录」, 10b) as the
// Router reads them: the words are @vibench/prompts'; here how long is worked out (the record's time less
// where it counts from). entryText (batch.ts) asks here first.

const lasted = (entry: EntryRow, since: string) => Date.parse(entry.at) - Date.parse(since);

/** Historic records use their entry time. Live reads use the time of the read. */
export function backgroundInput(tasks: unknown, at: string) {
  const details = tasks as WorkerStalledContent['backgroundTaskDetails'];
  if (!details?.length) return undefined;
  return {
    tasks: details.map((task) => ({
      ...task,
      lastedMs: Date.parse(at) - Date.parse(task.startedAt),
      quietMs: task.outputAt === undefined ? undefined : Date.parse(at) - Date.parse(task.outputAt),
    })),
  };
}

/** A full check, including a later read, sees only successful mutes before its own entry. Zero cancels a mute. */
function previousMutes(tx: Tx | undefined, entry: EntryRow, items: { id: string }[]) {
  const history = new Map<string, { count: number; reason: string }>();
  if (!tx) return history;
  const e = crdEntries;
  const id = sql<string>`json_extract(${e.content}, '$.args.id')`;
  const calls = tx
    .select({ id, reason: sql<string>`json_extract(${e.content}, '$.args.reason')` })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, entry.coordinatorId),
        eq(e.kind, 'router.call'),
        lt(e.seq, entry.seq),
        eq(e.rejected, false),
        sql`json_extract(${e.content}, '$.tool') = 'mute_check'`,
        sql`json_extract(${e.content}, '$.args.minutes') > 0`,
        inArray(
          id,
          items.map((item) => item.id),
        ),
        visibleToRouter(),
      ),
    )
    .orderBy(e.seq)
    .all();
  for (const { id, reason } of calls) history.set(id, { count: (history.get(id)?.count ?? 0) + 1, reason });
  return history;
}

/** A clock's record's text; null: the entry is no clock's record. */
export function clockRecordText(entry: EntryRow, tx?: Tx): string | null {
  if (entry.kind !== 'system.event') return null;
  const content = entry.content as unknown as ClockRecordContent;
  switch (content.event) {
    case 'reminder_due':
      return reminderDueText(content.reminders);
    case 'worker_stalled':
      return workerStalledText({
        ...content,
        background: backgroundInput(content.backgroundTaskDetails, entry.at),
        lastedMs: lasted(entry, content.since),
      });
    case 'worker_wait_check':
      return workerWaitCheckText({
        ...content,
        background: backgroundInput(content.backgroundTaskDetails, entry.at),
        lastedMs: lasted(entry, content.oldestSince),
      });
    case 'conversation_idle':
      return conversationIdleText({ ...content, lastedMs: lasted(entry, content.since) });
    case 'worker_idle':
      return workerIdleText({ ...content, lastedMs: lasted(entry, content.since) });
    case 'quiet':
      return quietText(content);
    case 'task_check': {
      const mutes = previousMutes(tx, entry, content.tasks);
      return taskCheckText(
        content.tasks.map((task) => ({ ...task, mute: mutes.get(task.id), lastedMs: lasted(entry, task.since) })),
      );
    }
    case 'flag_check': {
      const mutes = previousMutes(tx, entry, content.flags);
      return flagCheckText({
        everyMs: content.everyMs,
        flags: content.flags.map(({ id, openedAt, updatedAt, finished, attention }) => ({
          id,
          mute: mutes.get(id),
          attention,
          openMs: lasted(entry, openedAt),
          updatedMs: updatedAt === openedAt ? null : lasted(entry, updatedAt),
          finished,
        })),
      });
    }
    case 'file_check':
      return fileCheckText({
        everyMs: content.everyMs,
        files: content.files.map(({ submittedAt, ...file }) => ({ ...file, submittedMs: lasted(entry, submittedAt) })),
      });
    case 'quota_alert':
      return quotaAlertText({ ...content, quota: content.window });
    case 'quota_recovered':
      return quotaRecoveredText({ ...content, quota: content.window, alert: entryId(content.alertSeq) });
    case 'quota_alerts_switched':
      // The Router reads it only when it had alerts to follow (hiddenFromRouter).
      if (!content.inForce.length) return null;
      return quotaAlertsOffText(
        content.inForce.map((alert) => ({ ...alert, quota: alert.window, alert: entryId(alert.alertSeq) })),
      );
    case 'worktree_recycled':
      return worktreeRecycledText({ ...content, idleMs: lasted(entry, content.since) });
    case 'worktree_idle':
      return worktreeIdleText({ ...content, at: null, idleMs: lasted(entry, content.since) });
    case 'worktree_restore_failed':
      return worktreeRestoreFailedText(content);
    default:
      return null;
  }
}
