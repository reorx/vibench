import { entryId } from './entry-id.ts';
import type { SessionsApi, SessionsEvent } from '@vibench/sessions';
import { coordinatorRow, type Ctx } from './context.ts';
import { eq } from 'drizzle-orm';
import { crdWorkerSessions } from './schema.ts';
import { markTurnSeen, type NewEntry, noticeText, recordNotice, takeSettlingRefused } from './store.ts';
import { deputyStopped } from './workers/deputy.ts';
import { isCurrent } from './workers/registry.ts';
import { inputEntries, recordWorkerFailure, workerEventEntry } from './workers/events.ts';
import { workerRow } from './workers/sessions.ts';
import { switchWorkerSession } from './workers/switch.ts';
import { isBtw } from './components/btw.ts';
import { failBtw } from './control/btw.ts';
import { isDeputy } from './components/deputy.ts';
import { appendEntry } from './control/thread.ts';
import type { Tx } from './host.ts';
import type { Harness } from './control/router-harness.ts';
import { scheduleReplyFiles, withReplyCheck } from './files/reply-files.ts';
import { lookAfterTurn } from './worktrees/device.ts';

// The sessions' events (kb/plans/coordinator/coordinator-loop.md「会话包的事件」): each in a transaction
// of its own, consumed first. Not consumed: handled already, nothing is done. A write that fails rolls
// the whole transaction back, the consume with it, and the event is handed over again.

export function onSessionEvent(
  ctx: Ctx,
  sessions: SessionsApi,
  harness: Harness | undefined,
  event: SessionsEvent,
): void {
  if (ctx.closed) return;
  ctx.db.transaction((tx) => {
    if (!sessions.consume(tx, event.id)) return;
    if (harness?.handle(tx, event)) return;
    const worker = tx.select().from(crdWorkerSessions).where(eq(crdWorkerSessions.sessionId, event.sessionId)).get();
    if (worker) {
      const { coordinatorId, name } = worker;
      // Taken, whatever is done with it: the input path waits for the turns it has not seen (workers/sessions.ts).
      if (event.kind === 'turn_ended') markTurnSeen(tx, event.sessionId, event.turn);
      if (!isCurrent(tx, coordinatorId, name, event.sessionId)) return;
      // Counted while the Coordinator is ended too: the input path counts from the facts only what no event did.
      const row = workerRow(tx, coordinatorId, name)!;
      const btw = isBtw(row);
      const failStreak = btw ? null : recordWorkerFailure(tx, worker, event, sessions.get(event.sessionId, tx));
      const coordinator = coordinatorRow(tx, coordinatorId);
      if (coordinator?.status !== 'open') return;
      if (btw && event.kind !== 'turn_ended') {
        if (event.kind === 'start_failed') failBtw(ctx, tx, coordinatorId, name, 'start_failed', event.error?.message);
        else if (event.kind === 'input_failed') {
          const refs = inputEntries(tx, worker, [event.input]).map(({ ref }) => ref);
          failBtw(ctx, tx, coordinatorId, name, 'dead', event.error.message, refs);
        } else if (
          (event.kind === 'recovery_failed' && !event.retryable) ||
          (event.kind === 'ended' && event.reason === 'failed' && !event.lastEnd.stopRequested)
        )
          failBtw(ctx, tx, coordinatorId, name, 'dead', event.error?.message);
        ctx.changed(coordinatorId);
        return;
      }
      if (event.kind === 'turn_ended') lookAfterTurn(ctx, coordinator, name);
      const failing = failStreak !== null && failStreak >= ctx.limits.workerFailureCap;
      // Below the cap, a new session takes the words the dead session did not get (and names its refusals).
      if (event.kind === 'recovery_failed' && !event.retryable && !failing) {
        switchWorkerSession(ctx, tx, coordinatorId, name, { from: event.sessionId, reason: 'dead' });
        return;
      }
      const deputy = isDeputy(row);
      // Of the deputy only its turns are kept, for the user to read. Whatever goes wrong with it, the Router has nothing
      // to do: the Questions it had are the user's then.
      const entry =
        deputy && event.kind !== 'turn_ended'
          ? null
          : workerEventEntry(tx, worker, event, failing && !deputy ? failStreak : null);
      // The calls refused while this record was on its way: the first record the Router acts on names them.
      if (entry && (entry.expects === 'act' || entry.expects === 'reply')) {
        const settlingRefused = takeSettlingRefused(tx, event.sessionId).map((seq) => entryId(seq));
        if (settlingRefused.length) entry.content = { ...entry.content, settlingRefused };
      }
      if (entry) {
        const { sessionReply, ...record } = entry;
        const checked = withReplyCheck(ctx, coordinator.deviceId, record);
        const seq = appendEntry(ctx, tx, coordinatorId, checked.entry);
        if (checked.pending) scheduleReplyFiles(ctx, coordinatorId);
        if (sessionReply) recordWorkerReply(tx, coordinatorId, name, seq, checked.entry);
      } else if (entry === undefined)
        ctx.log.warn('unknown worker session event', { kind: event.kind, sessionId: event.sessionId });
      else ctx.changed(coordinatorId);
      if (deputy && event.kind !== 'started')
        deputyStopped(ctx, tx, coordinatorId, sessions.get(event.sessionId, tx));
      return;
    }
    // Only the sessions this package opened come here (by its owner): this one is in nobody's records.
    ctx.log.warn("an event of a session that is no coordinator's", { sessionId: event.sessionId, kind: event.kind });
  });
}

/** Completed replies to session speech notify the user regardless of Router visibility. */
function recordWorkerReply(tx: Tx, coordinatorId: string, worker: string, seq: number, entry: NewEntry): void {
  const { reply, outcome } = entry.content as { reply?: unknown; outcome?: unknown };
  if (entry.kind !== 'worker.turn_end' || outcome !== 'completed') return;
  if (typeof reply !== 'string' || reply.trim() === '') return;
  recordNotice(tx, {
    coordinatorId,
    event: 'reply',
    ref: entryId(seq),
    occurrence: 1,
    payload: { why: 'worker', worker, text: noticeText(reply) },
    at: entry.at,
  });
}
