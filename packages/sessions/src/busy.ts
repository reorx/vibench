import { and, desc, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import {
  type Ctx,
  inputIdOf,
  inputsIn,
  later,
  ownWords,
  sessionRow,
  statusItems,
  unattributed,
  updateSession,
} from './context.ts';
import type { Tx } from './host.ts';
import { eventsOf, writeEvent } from './outbox.ts';
import { asking, waitedOnAtEnd } from './requests.ts';
import { asItems, asSessions, OWN_TABLES, type ReadTables, type SessionRow } from './schema.ts';
import { updateItem } from './store.ts';
import type { EndReason, LastEnd, SettleCause } from './types.ts';

// At work and quiet (kb/plans/coordinator/sessions-package.md「在工作和安静下来」). A session that has
// not ended is at work while any of four holds: inputs queued or sent without a result; inputs the
// harness took that no turn has handled; a turn; background tasks. When none holds it settles once
// it has stayed so for settleMs: claude often opens a turn of its own two seconds after its tasks end.

export function holds(tx: Tx, row: SessionRow): boolean {
  if (inputsIn(tx, row.id, ['queued', 'sending']).length > 0) return true;
  // Waiting for its user, the Agent is not at work (issue-on-sessions.md 问题 2「请求」; the server's agentAtWork).
  if (asking(tx, row) > 0) return false;
  if (row.turnActive || row.backgroundTasks > 0 || row.compacting !== null) return true;
  return unattributed(tx, row.id, ['delivered']).length > 0;
}

/** Brings busy_since and settle_due_at up to date after a change; cause: why it may have emptied. */
export function refreshBusy(ctx: Ctx, tx: Tx, sessionId: string, now: string, cause: SettleCause): void {
  const row = sessionRow(tx, sessionId);
  if (!row || row.status === 'ended') return;
  if (holds(tx, row)) {
    if (row.busySince === null)
      updateSession(
        tx,
        sessionId,
        { busySeq: row.busySeq + 1, busySince: now, quietSince: null, settleDueAt: null, settleCause: null },
        now,
      );
    else if (row.settleDueAt !== null) updateSession(tx, sessionId, { settleDueAt: null, settleCause: null }, now);
    return;
  }
  if (row.busySince !== null && row.settleDueAt === null)
    updateSession(tx, sessionId, { settleDueAt: later(now, ctx.settleMs), settleCause: cause }, now);
}

/**
 * tick: each session that has stayed quiet for settleMs settles, once per stretch of work. One whose
 * input the restart left unknown is not due while that input's input_unknown waits for the device's
 * resend (releaseDue lets them go first in a tick): resent events that show the agent at work make it
 * the same stretch, with no settled before it; otherwise it settles as soon as the input_unknown goes.
 */
export function settleDue(ctx: Ctx, tx: Tx, now: string): string[] {
  const due = tx
    .select()
    .from(asSessions)
    .where(
      and(
        inArray(asSessions.status, ['starting', 'running']),
        isNotNull(asSessions.settleDueAt),
        lte(asSessions.settleDueAt, now),
      ),
    )
    .all();
  const settled: string[] = [];
  for (const row of due) {
    if (holds(tx, row)) {
      updateSession(tx, row.id, { settleDueAt: null, settleCause: null }, now);
      continue;
    }
    if (eventsOf(tx, row.id, 'input_unknown', ['waiting']).length > 0) continue;
    const quietSince = later(row.settleDueAt!, -ctx.settleMs);
    writeEvent(
      tx,
      row,
      'settled',
      `busy:${row.busySeq}`,
      { at: quietSince, busySeq: row.busySeq, busySince: row.busySince!, cause: row.settleCause ?? 'turn_end' },
      now,
    );
    if (statusItems(row)) settleBackgroundPending(tx, row.id, now);
    updateSession(
      tx,
      row.id,
      { busySince: null, quietSince, settleDueAt: null, settleCause: null, interruptTurn: null, interruptAfter: null },
      now,
    );
    settled.push(row.id);
  }
  return settled;
}

/**
 * Settled, the turn that completed while background tasks ran says so no more: its turn_end loses backgroundPending
 * (the server's domain/reporter.ts settled() did it before, issue-on-sessions.md 问题 2「回合结束后的后台任务」).
 */
function settleBackgroundPending(tx: Tx, sessionId: string, now: string): void {
  const end = tx
    .select()
    .from(asItems)
    .where(and(eq(asItems.sessionId, sessionId), eq(asItems.kind, 'turn_end')))
    .orderBy(desc(asItems.id))
    .limit(1)
    .get();
  if (end?.data.kind !== 'turn_end' || !end.data.backgroundPending) return;
  const { backgroundPending: _, ...data } = end.data;
  updateItem(tx, end, { data }, now);
}

/**
 * What was so when the process went away, written with the end and put on its event. failed: the
 * queued inputs that fail with it: with a stop, those queued before it; with an end of its own error,
 * all of them (it does not come back by itself). The others stay queued and bring the session back.
 * t: the replica's tables, when the server's proxy ends a session the device lost (sessions-on-device.md 问题 7).
 */
export function endSnapshot(tx: Tx, row: SessionRow, reason: EndReason, now: string, t: ReadTables = OWN_TABLES): LastEnd {
  const queued = inputsIn(tx, row.id, ['queued'], t);
  // Every queued input not left queued fails with the end (endSession); the package's own words unlisted.
  const failing = row.stopRequested
    ? queued.filter((item) => item.ord! <= (row.stopAfter ?? Infinity))
    : reason === 'failed'
      ? queued
      : [];
  const own = ownWords(row);
  const handed = unattributed(tx, row.id, ['sending', 'delivered', 'unknown'], t);
  const taken = handed.some((item) => item.delivery === 'delivered');
  return {
    runSeq: row.runSeq,
    at: now,
    // Waiting for its user it was not at work (the server's autoResumeMode by agentAtWork).
    // Compacting it was not at work either: it does not come back by itself (issue-on-sessions.md 问题 2「压缩」).
    wasWorking:
      row.compacting === null &&
      waitedOnAtEnd(tx, row, t) === 0 &&
      (row.turnActive ||
        row.backgroundTasks > 0 ||
        taken ||
        (row.settleDueAt !== null && row.settleCause === 'background')),
    backgroundTasks: row.backgroundTasks,
    stopRequested: row.stopRequested,
    failed: failing.filter((item) => !own.includes(item.id)).map(inputIdOf),
    // The background tasks' message goes with the process that had them (review rl-p6-rev2 B6): it fails, unlisted.
    queued: queued.filter((item) => !failing.includes(item) && item.id !== row.backgroundStop?.input).map(inputIdOf),
    handed: handed.map(inputIdOf),
    inHistory: handed.filter((item) => item.inHistoryAt !== null).map(inputIdOf),
  };
}

/** The work columns of a session whose process is gone: nothing settles after its end. */
export const ENDED_WORK = {
  turnActive: false,
  backgroundTasks: 0,
  backgroundTaskDetails: [],
  busySince: null,
  settleDueAt: null,
  settleCause: null,
  interruptPending: false,
  interruptTurn: null,
  interruptAfter: null,
  pendingDeclines: [],
  activity: null,
  activitySince: null,
  retrying: null,
  turnReply: null,
  compacting: null,
  backgroundWaitSince: null,
} satisfies Partial<SessionRow>;
