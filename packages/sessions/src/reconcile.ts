import { continuedAfterRestart, unknownAnswersAfterRestart } from './requests.ts';
import { and, eq, inArray, isNotNull, lte, or } from 'drizzle-orm';
import { refreshBusy } from './busy.ts';
import { type Ctx, inputIdOf, iso, later, sessionRow, setDelivery } from './context.ts';
import { endSession, failStart, notStarted } from './end.ts';
import type { Tx } from './host.ts';
import { eventsOf, writeEvent } from './outbox.ts';
import { recoveryFailed } from './recovery.ts';
import { asItems, asOutbox, asSessions, type SessionRow } from './schema.ts';
import { releaseWaiting } from './turn.ts';

// The connection of a device (kb/plans/coordinator/sessions-package.md「连接建立时」) and the server's own
// restart. reconcile only writes, before the welcome; deviceReady lets the lanes go after it. A session
// whose old events the device still resends gets no command until it has caught up.

/** A session the device still holds: the process is alive, or it has ended but some of its events are not acknowledged yet. */
export type HelloSession = {
  sessionId: string;
  agentSessionId?: string;
  /** false: the process is gone, the session is listed only because events are still unacknowledged. */
  alive: boolean;
  /** seq of the newest event of this session, 0 if there is none yet. */
  lastSeq: number;
};

/** For a session of the hello that the package knows: the newest event it has stored. The device resends every event after it. */
export type WelcomeSession = { sessionId: string; ackedSeq: number };

/** What reconcile reads of a hello: the device and its processes (the local device puts one together, device/local.ts). */
export type SessionsHello = { dispatcher: { id: string }; sessions: HelloSession[] };

export function reconcile(ctx: Ctx, hello: SessionsHello): WelcomeSession[] {
  const deviceId = hello.dispatcher.id;
  ctx.notReady.add(deviceId);
  // A new connection: whatever the Dispatcher said of going away is over.
  ctx.shuttingDown.delete(deviceId);
  const said = new Map(hello.sessions.map((session) => [session.sessionId, session]));
  const now = iso(ctx.host.now());
  const acked: WelcomeSession[] = [];
  const touched: string[] = [];
  ctx.host.db.transaction((tx) => {
    // Each hello says anew what the device resends: what the connection before it was resending is over.
    const mine = tx.select({ id: asSessions.id }).from(asSessions).where(eq(asSessions.deviceId, deviceId)).all();
    for (const { id } of mine) {
      ctx.replays.delete(id);
      ctx.helloSeq.delete(id);
    }
    for (const entry of hello.sessions) {
      const row = sessionRow(tx, entry.sessionId);
      if (!row || row.deviceId !== deviceId) continue;
      acked.push({ sessionId: row.id, ackedSeq: row.lastSeq });
      ctx.helloSeq.set(row.id, entry.lastSeq);
      // Over for the package, alive on the device: stopped once commands may go.
      if (row.status === 'ended' && entry.alive) ctx.kill.add(row.id);
    }
    const open = tx
      .select()
      .from(asSessions)
      .where(
        and(
          eq(asSessions.deviceId, deviceId),
          or(
            eq(asSessions.status, 'running'),
            and(eq(asSessions.status, 'starting'), isNotNull(asSessions.startSentAt)),
          ),
        ),
      )
      .all();
    for (const row of open) {
      const entry = said.get(row.id);
      if (entry && entry.lastSeq > row.lastSeq) {
        ctx.replays.set(row.id, { until: entry.lastSeq, alive: entry.alive });
        continue;
      }
      if (!entry?.alive) gone(tx, row, now);
      touched.push(row.id);
    }
    // Nothing to resend: what waited for the resent events goes now.
    for (const id of touched) releaseReplayWaits(tx, id, now);
  });
  for (const id of touched) ctx.afterWrite(id);
  return acked;
}

/** The device says the process is not there and resends nothing more of it. */
function gone(tx: Tx, row: SessionRow, now: string): void {
  if (row.status === 'ended') return;
  // Never started: the start did not get there; it goes again, or with a stop asked for, the session ends.
  if (row.status === 'starting') notStarted(tx, row, now);
  else endSession(tx, row, {}, now);
}

/** The welcome is out: the device's lanes go on. */
export function deviceReady(ctx: Ctx, deviceId: string): void {
  ctx.notReady.delete(deviceId);
  const rows = ctx.host.db
    .select({ id: asSessions.id, status: asSessions.status })
    .from(asSessions)
    .where(eq(asSessions.deviceId, deviceId))
    .all();
  for (const row of rows) if (row.status !== 'ended' || ctx.kill.has(row.id)) ctx.wake(row.id);
  // The sessions queued to come back: the device can be reached again.
  ctx.advance(deviceId);
}

/** After an event of a session that was being resent: has the session caught up? */
export function replayProgress(ctx: Ctx, tx: Tx, sessionId: string, seq: number, now: string): boolean {
  const replay = ctx.replays.get(sessionId);
  if (!replay || seq < replay.until) return false;
  ctx.replays.delete(sessionId);
  const row = sessionRow(tx, sessionId);
  if (row && !replay.alive && row.status !== 'ended') gone(tx, row, now);
  releaseReplayWaits(tx, sessionId, now);
  return true;
}

/** input_unknown events that waited for the resent events: still unknown → ready, proved delivered → void. */
function releaseReplayWaits(tx: Tx, sessionId: string, now: string): void {
  for (const event of eventsOf(tx, sessionId, 'input_unknown', ['waiting'])) releaseWaiting(tx, event, now);
}

/**
 * The server restarted (before it listens: no device is connected). Inputs on their way are unknown,
 * not sent again; their events wait for the devices to resend what they have: as far as the hello of a
 * connected device says, replayGraceMs from now while it is not connected.
 * turn_ended events that waited for git go without it. An interrupt whose turn has ended is dropped.
 */
export function recoverAfterRestart(ctx: Ctx): void {
  const now = iso(ctx.host.now());
  const db = ctx.host.db;
  const sessions = db.transaction((tx) => {
    const sending = tx
      .select()
      .from(asItems)
      .where(and(eq(asItems.kind, 'user_message'), eq(asItems.delivery, 'sending')))
      .all();
    for (const item of sending) {
      setDelivery(tx, item, 'unknown', now);
      const row = sessionRow(tx, item.sessionId);
      if (row && row.status !== 'ended')
        writeEvent(tx, row, 'input_unknown', `item:${item.id}`, { at: now, input: inputIdOf(item), error: null }, now, {
          until: later(now, ctx.replayGraceMs),
        });
    }
    // A native answer on its way went with the lane that sent it (requests.ts).
    const answers = unknownAnswersAfterRestart(tx, now);
    // What the history shows a later input went on past (I29).
    const continued = continuedAfterRestart(tx, now);
    // An unknown input does not hold its session at work: it may settle now.
    for (const id of new Set(sending.map((item) => item.sessionId))) refreshBusy(ctx, tx, id, now, 'input');
    const waiting = tx
      .select()
      .from(asOutbox)
      .where(and(eq(asOutbox.state, 'waiting'), eq(asOutbox.kind, 'turn_ended')))
      .all();
    for (const event of waiting) releaseWaiting(tx, event, now);
    // Releases under way are withdrawn, their stops not sent again: the session may be at work by now.
    tx.update(asSessions).set({ release: null, updatedAt: now }).where(isNotNull(asSessions.release)).run();
    tx.update(asSessions)
      .set({ interruptPending: false, interruptTurn: null, interruptAfter: null, updatedAt: now })
      .where(and(eq(asSessions.interruptPending, true), lte(asSessions.interruptTurn, asSessions.turnCount)))
      .run();
    const open = tx
      .select({ id: asSessions.id })
      .from(asSessions)
      .where(inArray(asSessions.status, ['starting', 'running']))
      .all();
    return [...new Set([...open.map(({ id }) => id), ...answers, ...continued])];
  });
  for (const id of sessions) ctx.afterWrite(id);
}

/** tick: starts out for longer than startTimeoutMs with no word from an online device fail, and the process, if any, is stopped. */
export function startTimeouts(ctx: Ctx, tx: Tx, now: string): string[] {
  const due = tx
    .select()
    .from(asSessions)
    .where(
      and(
        eq(asSessions.status, 'starting'),
        isNotNull(asSessions.startSentAt),
        lte(asSessions.startSentAt, later(now, -ctx.startTimeoutMs)),
      ),
    )
    .all()
    .filter(
      (row) => ctx.host.runner.online(row.deviceId) && !ctx.notReady.has(row.deviceId) && !ctx.replays.has(row.id),
    );
  for (const row of due) {
    const error = { code: 'start_timeout', message: `no answer to the start in ${Math.round(ctx.startTimeoutMs / 1000)} s` };
    // A resume without an answer does not prove the harness's record gone: it can be tried again.
    if (row.recover && row.startKind === 'resume')
      recoveryFailed(tx, row, { reason: 'start_timeout', retryable: true, error }, now);
    else failStart(tx, row, error, now);

    ctx.kill.add(row.id);
  }
  return due.map((row) => row.id);
}
