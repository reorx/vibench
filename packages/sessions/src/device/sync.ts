import { and, asc, eq, gt, inArray, isNotNull, lte, max, sql } from 'drizzle-orm';
import { storedEvent } from '../stored-event.ts';
import type {
  AgentId,
  CommandPayload,
  DeclineWords,
  Hello,
  JsonObject,
  SessionsConfig,
  SessionsDownMessage,
  SessionsReplicaMessage,
  SessionsStore,
  SessionsUpMessage,
  Welcome,
} from '@vibench/protocol';
import { codexDeclinedText, declineResponse } from '../adapters/decline.ts';
import type { DeclinedText } from '../adapters/codex/requests.ts';
import {
  type ClaudeApiAuthOutcome,
  type CredentialBalanceChange,
  RequestDeliveryUnresolved,
  type SessionsDb,
  SessionsError,
  type SessionsHost,
  type SessionsLog,
  type Tx,
} from '../host.ts';
import type { RunnerResult } from '../runner.ts';
import { sessionRow } from '../context.ts';
import { asEvents, asItems, asOutbox, asSessions, type ItemRow, OWN_TABLES } from '../schema.ts';
import type { Sessions } from '../sessions.ts';
import { createStepClearing } from '../step-details.ts';
import { clearOffline } from '../wait.ts';
import { storeIdOf } from './boot.ts';
import type { RequestBody } from '../items.ts';
import { asApplied, asChanges, asMeta, asOutboxUid, asReports, asSecrets, asSync, SERVER_META_KEYS } from './schema.ts';

// The device's side of the sessions (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md, step 6):
// it runs the server's four commands on the package (each once by its key, as_applied), goes over what the
// welcome says when it connects (question 3「连上时的对账」), pushes the rows that changed (sessions.replica)
// and the events (sessions.event) and takes their acknowledgements, asks the server for a session's Claude API
// key right before its start (D19), and clears old events and commands.
//
// It is also the part of the package's host only the device has: whether the server can be reached (D18), the
// MCP credentials (D20), the welcome's settings, the declining words (D21), the observations (D17).
//
// Frames and acknowledgements: a batch is one or more sessions.replica frames sent at once, all with the same
// base and seq; only its last frame (last: true) is answered, so a session has at most one answer coming.

/** The frame the device writes to the server on its connection. The link drops what is sent while it is down. */
export interface DeviceLink {
  send(frame: SessionsUpMessage): void;
}

export interface DeviceSyncOptions {
  db: SessionsDb;
  /** This device (the Dispatcher's id). */
  deviceId: string;
  link: DeviceLink;
  now(): Date;
  newUuid(): string;
  log?: SessionsLog;
  /** A tick the sync runs in a microtask threw (the store, most likely): as SessionsHost.onFailure. Without it, thrown. */
  onFailure?(error: unknown): void;
}

/** The commands the server sends a session on the device (sessions.forget: step A6). */
export type DeviceCommandName =
  | 'sessions.open'
  | 'sessions.send'
  | 'sessions.interrupt'
  | 'sessions.stop'
  | 'sessions.answer'
  | 'sessions.cancel_request'
  | 'sessions.compact'
  | 'sessions.release'
  | 'sessions.configure'
  | 'sessions.add_request'
  | 'sessions.forget';

/** What the sync gives the package's host on the device (sessions-on-device.md「SessionsHost 的变化」). */
export type DeviceHostParts = Required<
  Pick<
    SessionsHost,
    | 'serverReachable'
    | 'claudeApiReady'
    | 'resolveClaudeApi'
    | 'mcpCredential'
    | 'cliCredential'
    | 'autoResume'
    | 'idleTimeoutMs'
    | 'credentialBalance'
    | 'replayGraceMs'
  >
> &
  Pick<SessionsHost, 'serverUrl' | 'declineRequest' | 'codexDeclined' | 'recordQuota'>;

export interface DeviceSync {
  /** Spread into the package's host; the rest of it (db, runner, clock, Claude's pause) is the Dispatcher's. */
  readonly host: DeviceHostParts;
  /** The package made with host: the sync runs its commands and takes its events from now on. */
  attach(sessions: Sessions): void;
  /** The two parts of the hello about the sessions. A new connection: what the last one had going is over. */
  hello(): Pick<Hello, 'sessionsStore' | 'sync'>;
  /** The welcome: goes over it, pushes what the server lacks, then says sessions.synced. */
  welcome(welcome: Pick<Welcome, 'sync' | 'sessionsConfig'>): void;
  /** A message of the server about the sessions (acknowledgements, a Claude API key). */
  receive(message: SessionsDownMessage): void;
  /** One of the server's commands, run once by its key: again, it answers what it answered then. */
  execute<Name extends DeviceCommandName>(name: Name, payload: CommandPayload<Name>): RunnerResult<JsonObject>;
  /** The connection is gone: nothing is in flight any more, the server cannot be reached. */
  disconnect(): void;
  /**
   * Nothing to push and nothing on its way (a rolled back one aside, every row and event acknowledged): the
   * Dispatcher's shutdown waits for it a while, as it waits for its own log now (whenAllAcked).
   */
  settled(): boolean;
  /**
   * Each second: pushes what is due, forgets Claude API keys not taken, clears old sessions once a day. The first
   * clean-up waits until no session is on its way back after the restart: it may hold everything up for a second.
   * The input and output of old steps go in small batches, one each second, once a day too and after each welcome.
   */
  tick(at?: Date): void;
  close(): void;
}

/** Raw events only. The storage report and the inspect commands use this too. */
export const DEVICE_RETENTION_MS = 7 * 24 * 60 * 60_000;
const COMMAND_AND_DETACH_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** How often the old ones are cleared. */
const CLEANUP_EVERY_MS = 24 * 60 * 60_000;
/** How long a Claude API key, or the question for it, is kept (D19). */
export const CLAUDE_API_KEEP_MS = 30_000;
/** A frame holds at most this many items and, unless it is a single row, this many bytes (D13). */
const FRAME_ITEMS = 200;
const FRAME_BYTES = 1024 * 1024;
/** A row larger than this is cut before it is pushed: its detail first, then its long texts. */
const ROW_BYTES = 8 * 1024 * 1024;
const TEXT_BYTES = 1024 * 1024;
const DECLINE_WORDS = 'decline_words';

// Walk the primary key backwards: even across a restart or VACUUM, the first diff of a
// turn we encounter is the one to keep. New arrivals already replace that row on ingest.
const REWRITE_KEY = 'slim_events_v1';
interface RewriteCursor {
  sessionId: string;
  seq: number;
  turns: string[];
}

function rewriteEventBatch(db: SessionsDb, log: SessionsLog): boolean {
  const saved = db.select().from(asMeta).where(eq(asMeta.key, REWRITE_KEY)).get()?.value;
  if (saved === 'done') return true;
  const cursor: RewriteCursor | undefined = saved ? JSON.parse(saved) : undefined;
  const before = cursor ? sql`(session_id, seq) < (${cursor.sessionId}, ${cursor.seq})` : sql`1`;
  // Bound both the row count and the payload read in a tick, allowing a single oversized event.
  const rows = db.all<{ sessionId: string; seq: number; agent: AgentId; payload: string }>(sql`
    WITH batch AS (
      SELECT session_id, seq, octet_length(payload) AS bytes FROM as_events
      WHERE ${before} AND name = 'session.message' AND problem IS NULL
      ORDER BY session_id DESC, seq DESC LIMIT 256
    ), sized AS (
      SELECT *, sum(bytes) OVER (ORDER BY session_id DESC, seq DESC) - bytes AS prior FROM batch
    )
    SELECT e.session_id AS sessionId, e.seq, s.agent, e.payload
    FROM sized JOIN as_events e USING (session_id, seq) JOIN as_sessions s ON s.id = e.session_id
    WHERE sized.prior < 2097152 ORDER BY e.session_id DESC, e.seq DESC`);
  let sessionId = cursor?.sessionId;
  const turns = new Set(cursor?.turns);
  db.transaction((tx) => {
    for (const row of rows) {
      if (row.sessionId !== sessionId) {
        sessionId = row.sessionId;
        turns.clear();
      }
      // storedEvent changes nothing of the others.
      if (row.agent !== 'claude' && row.agent !== 'codex') continue;
      const original = JSON.parse(row.payload);
      const { payload, turnId } = storedEvent(row.agent, original);
      const key = and(eq(asEvents.sessionId, row.sessionId), eq(asEvents.seq, row.seq));
      if (turnId && turns.has(turnId)) tx.delete(asEvents).where(key).run();
      else if (turnId) turns.add(turnId);
      else if (payload !== original) tx.update(asEvents).set({ payload }).where(key).run();
    }
    const last = rows.at(-1);
    const value = last ? JSON.stringify({ sessionId, seq: last.seq, turns: [...turns] }) : 'done';
    tx.insert(asMeta)
      .values({ key: REWRITE_KEY, value })
      .onConflictDoUpdate({ target: asMeta.key, set: { value } })
      .run();
  });
  if (!rows.length) log.info('finished reducing stored images and cumulative diffs');
  return !rows.length;
}

type Row = Record<string, unknown>;
type Cursor = { replicaSeq: number; seenSeq: number; eventId: number };
/** A batch on its way: the change number it brings the server's copy to, and whether it is the whole session. */
interface Flight {
  seq: number;
  full: boolean;
}
/** What has to be acknowledged before sessions.synced: the copy up to seq, the events up to events. */
interface Backlog {
  seq: number;
  events: number;
}

const encoder = new TextEncoder();
const bytesOf = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

const ERROR_CODES: Record<SessionsError['code'], string> = {
  invalid_command: 'invalid_command',
  not_found: 'session_not_found',
  session_dead: 'session_dead',
  session_ended: 'session_ended',
  stop_requested: 'stop_requested',
  session_compacting: 'session_compacting',
  session_not_idle: 'session_not_idle',
  claude_halted: 'claude_halted',
  session_not_ended: 'session_not_ended',
  images_refused: 'images_refused',
};

const QUIET_LOG: SessionsLog = { info() {}, warn() {}, error() {} };

export function createDeviceSync(options: DeviceSyncOptions): DeviceSync {
  const { db, link, deviceId } = options;
  const log = options.log ?? QUIET_LOG;
  /** A step in a microtask: what it throws is options.onFailure's when there is one. */
  const deferred = (step: () => void) => {
    if (!options.onFailure) return step();
    try {
      step();
    } catch (error) {
      options.onFailure(error);
    }
  };
  const nowMs = () => options.now().getTime();
  const nowIso = () => options.now().toISOString();
  let sessions: Sessions | undefined;
  let closed = false;

  let config: SessionsConfig | undefined;
  /** The sessions the last hello listed. */
  let listed = new Set<string>();
  let welcomed = false;
  let synced = false;
  let missing: string[] = [];
  let backlog = new Map<string, Backlog>();
  const flights = new Map<string, Flight>();
  /** Sessions to be pushed whole, and whether their store went back in time. */
  const fullDue = new Map<string, { rolledBack: boolean }>();
  /** Per session, the event sent on this connection and not acknowledged yet. */
  const sentEvents = new Map<string, number>();
  /** Per event, the change number its session was at when the sync first saw it: its replicaSeq. */
  const eventSeqs = new Map<number, number>();
  const claudeApiAnswers = new Map<string, { outcome: ClaudeApiAuthOutcome; at: number }>();
  const claudeApiAsked = new Map<string, { sessionId: string; at: number }>();
  let lastCleanup: number | undefined;
  let rewritten = false;
  const clearSteps = createStepClearing({ db, tables: OWN_TABLES, meta: asMeta, log });
  /** Old steps may be left to clear. */
  let clearing = false;

  const syncRow = (tx: Tx, sessionId: string) => tx.select().from(asSync).where(eq(asSync.sessionId, sessionId)).get();
  const send = (frame: SessionsUpMessage) => {
    if (!closed) link.send(frame);
  };

  // ---- the words and settings of the welcome ----

  /**
   * The welcome's settings, kept in as_meta (issue-on-sessions.md 问题 2「启动」): before this run's first welcome, or
   * a welcome without an address, the device goes on with the last ones (a recovery before it connects, D25).
   */
  const kept = (key: (typeof SERVER_META_KEYS)[number]): string | undefined =>
    db.select().from(asMeta).where(eq(asMeta.key, key)).get()?.value;
  const keep = (tx: Tx, key: (typeof SERVER_META_KEYS)[number], value: string) =>
    tx.insert(asMeta).values({ key, value }).onConflictDoUpdate({ target: asMeta.key, set: { value } }).run();

  const declineWords = (): DeclineWords => {
    if (config) return config.declineWords;
    // Kept from an earlier connection: a request may come before this run's first welcome.
    const kept = db.select().from(asMeta).where(eq(asMeta.key, DECLINE_WORDS)).get();
    if (!kept) throw new Error('no words to decline a request with before the first welcome');
    return JSON.parse(kept.value) as DeclineWords;
  };
  const codexDeclined: DeclinedText = (why) => codexDeclinedText(declineWords())(why);
  /** 0 before the first welcome that says it: nothing is cleared then. */
  const stepDetailDays = (): number => config?.stepDetailDays ?? Number(kept('step_detail_days') ?? 0);

  // ---- observations (D17): written with a change number of their own ----

  const bump = (tx: Tx, sessionId: string): number | undefined =>
    tx
      .update(asSync)
      .set({ changeSeq: sql`${asSync.changeSeq} + 1` })
      .where(eq(asSync.sessionId, sessionId))
      .returning({ changeSeq: asSync.changeSeq })
      .get()?.changeSeq;
  const report = (tx: Tx, sessionId: string, kind: 'quota' | 'balance', payload: Row) => {
    const rev = bump(tx, sessionId);
    if (rev !== undefined) tx.insert(asReports).values({ sessionId, rev, kind, payload }).run();
  };

  // ---- pushing the rows (question 3, D13) ----

  /** A row too large for a frame loses its detail, then its long texts are cut; the store keeps it whole. */
  const fit = (row: Row, sessionId: string): Row => {
    if (bytesOf(row) <= ROW_BYTES) return row;
    const bare: Row = { ...row, detail: null };
    log.warn('an item is too large to push whole', { sessionId, itemId: row.id, bytes: bytesOf(row) });
    if (bytesOf(bare) <= ROW_BYTES) return bare;
    return { ...bare, data: cutTexts(bare.data) };
  };

  const itemsAfter = (sessionId: string, after: number, flight: Flight & { base: number }): ItemRow[] => {
    const where = [eq(asItems.sessionId, sessionId), gt(asItems.id, after)];
    if (!flight.full)
      where.push(
        inArray(
          asItems.id,
          db
            .select({ id: asChanges.itemId })
            .from(asChanges)
            .where(
              and(eq(asChanges.sessionId, sessionId), gt(asChanges.rev, flight.base), lte(asChanges.rev, flight.seq)),
            ),
        ),
      );
    return db
      .select()
      .from(asItems)
      .where(and(...where))
      .orderBy(asc(asItems.id))
      .limit(FRAME_ITEMS)
      .all();
  };

  /** Sends a batch: the rows changed since the acknowledged number, or the whole session. */
  const pushBatch = (sessionId: string, full: boolean, rolledBack: boolean) => {
    const state = syncRow(db, sessionId);
    const session = db.select().from(asSessions).where(eq(asSessions.id, sessionId)).get();
    if (!state || !session) return;
    const flight = { seq: state.changeSeq, full, base: state.ackedSeq };
    flights.set(sessionId, { seq: flight.seq, full });
    if (full) fullDue.delete(sessionId);
    const envelope = { kind: 'sessions.replica' as const, sessionId, base: flight.base, seq: flight.seq };
    let frame: Row[] = [];
    let size = 0;
    /** The last item of the frames sent before this one. */
    let before = 0;
    let read = 0;
    for (let page = itemsAfter(sessionId, read, flight); page.length; page = itemsAfter(sessionId, read, flight)) {
      for (const item of page) {
        read = item.id;
        const row = fit(item as unknown as Row, sessionId);
        const rowSize = bytesOf(row);
        if (frame.length && (frame.length >= FRAME_ITEMS || size + rowSize > FRAME_BYTES)) {
          send({ ...envelope, ...(full ? { full, after: before } : {}), items: frame as never, last: false });
          before = frame.at(-1)!.id as number;
          frame = [];
          size = 0;
        }
        frame.push(row);
        size += rowSize;
      }
    }
    const reports = db
      .select()
      .from(asReports)
      .where(and(eq(asReports.sessionId, sessionId), lte(asReports.rev, flight.seq)))
      .orderBy(asc(asReports.rev))
      .all()
      .map(({ rev, kind, payload }) => ({ rev, kind, payload }));
    const last: SessionsReplicaMessage = {
      ...envelope,
      items: frame as never,
      last: true,
      session: session as unknown as Row,
      reports,
      ...(full
        ? {
            full,
            after: before,
            eventId: lastAcknowledgedEvent(sessionId),
            ...(rolledBack ? { rolledBack } : {}),
          }
        : {}),
    };
    send(last);
  };

  /** The session's last event the server has acknowledged (consumed on the device), 0 when none. */
  const lastAcknowledgedEvent = (sessionId: string): number =>
    db
      .select({ id: max(asOutbox.id) })
      .from(asOutbox)
      .where(and(eq(asOutbox.sessionId, sessionId), eq(asOutbox.state, 'consumed')))
      .get()?.id ?? 0;

  // ---- pushing the events (question 2) ----

  /** The session's oldest open event: it goes once the copy is at least as new as it. */
  const pushEvent = (sessionId: string, state: { changeSeq: number; ackedSeq: number }) => {
    if (sentEvents.has(sessionId) || fullDue.has(sessionId) || flights.get(sessionId)?.full) return;
    const event = db
      .select()
      .from(asOutbox)
      .where(and(eq(asOutbox.sessionId, sessionId), inArray(asOutbox.state, ['waiting', 'ready'])))
      .orderBy(asc(asOutbox.id))
      .limit(1)
      .get();
    if (event?.state !== 'ready') return;
    let replicaSeq = eventSeqs.get(event.id);
    if (replicaSeq === undefined) {
      replicaSeq = state.changeSeq;
      eventSeqs.set(event.id, replicaSeq);
    }
    if (state.ackedSeq < replicaSeq) return;
    const uid = db.select().from(asOutboxUid).where(eq(asOutboxUid.outboxId, event.id)).get()?.uid;
    if (!uid) {
      log.error('an event has no uid: it cannot be pushed', { sessionId, id: event.id });
      return;
    }
    sentEvents.set(sessionId, event.id);
    send({
      kind: 'sessions.event',
      sessionId,
      id: event.id,
      uid,
      owner: event.owner,
      event: event.kind,
      payload: event.payload,
      at: event.createdAt,
      replicaSeq,
    });
  };

  /** Drops what a detached session still has to say: the server does not know it. */
  const dropEvents = (sessionId: string) => {
    if (!sessions) return;
    const open = db
      .select({ id: asOutbox.id })
      .from(asOutbox)
      .where(and(eq(asOutbox.sessionId, sessionId), eq(asOutbox.state, 'ready')))
      .all();
    if (!open.length) return;
    const own = sessions;
    db.transaction((tx) => {
      for (const { id } of open) own.consume(tx, id);
    });
  };

  /** Whatever the session has to push now: its next batch, its next event. */
  const pump = (sessionId: string) => {
    if (closed || !welcomed) return;
    const state = syncRow(db, sessionId);
    if (!state) return;
    if (state.detached) {
      dropEvents(sessionId);
      checkSynced();
      return;
    }
    if (!flights.has(sessionId)) {
      const due = fullDue.get(sessionId);
      if (due) pushBatch(sessionId, true, due.rolledBack);
      else if (state.changeSeq > state.ackedSeq) pushBatch(sessionId, false, false);
    }
    pushEvent(sessionId, syncRow(db, sessionId)!);
    checkSynced();
  };

  const pumpAll = () => {
    if (closed || !welcomed) return;
    const ids = new Set([
      ...db
        .select({ id: asSync.sessionId })
        .from(asSync)
        .where(and(eq(asSync.detached, false), gt(asSync.changeSeq, asSync.ackedSeq)))
        .all()
        .map((row) => row.id),
      ...db
        .selectDistinct({ id: asOutbox.sessionId })
        .from(asOutbox)
        .where(eq(asOutbox.state, 'ready'))
        .all()
        .map((row) => row.id),
      ...fullDue.keys(),
    ]);
    for (const id of ids) pump(id);
    checkSynced();
  };

  // ---- connecting (question 3「连上时的对账」) ----

  /**
   * Stops a session the server does not know (D25) or forgot (sessions.forget, I31), which is pushed, recovered
   * and listed no more: marked detached with the time its 30 days count from, its credentials gone at once.
   */
  const detach = (tx: Tx, sessionId: string, why = 'the server does not know a session') => {
    try {
      sessions?.stop(tx, sessionId);
    } catch (error) {
      if (!(error instanceof SessionsError)) throw error;
    }
    // Detached again (an unknown acknowledgement, a forget after D25): its 30 days still count from the first time.
    tx.update(asSync)
      .set({ detached: true, detachedAt: sql`coalesce(${asSync.detachedAt}, ${nowIso()})` })
      .where(eq(asSync.sessionId, sessionId))
      .run();
    tx.delete(asSecrets).where(eq(asSecrets.sessionId, sessionId)).run();
    flights.delete(sessionId);
    fullDue.delete(sessionId);
    sentEvents.delete(sessionId);
    log.info(`${why}: stopped and detached`, { sessionId });
  };

  /**
   * Step 2 for one session: what the server has (R, S, E) against what the device has (A, C, B). The device
   * went back in time (S > B), or the server did (R < A): the whole session again. Otherwise the server has
   * it up to R. The acknowledged events after E go again.
   */
  const reconcileSession = (tx: Tx, sessionId: string, cursor: Cursor) => {
    const state = syncRow(tx, sessionId);
    if (!state) return;
    const { replicaSeq: r, seenSeq: s, eventId: e } = cursor;
    const a = state.ackedSeq;
    const c = state.changeSeq;
    const b = state.bootSeq;
    if (b !== null && s > b) {
      fullDue.set(sessionId, { rolledBack: true });
    } else if (r < a) {
      fullDue.set(sessionId, { rolledBack: false });
    } else if (b === null && s > c) {
      // S ≥ R: rows the server saw past C, of a batch it only half landed too, go with the rolled back push.
      log.warn('the server has more of a session than the device ever had: pushed whole as rolled back', {
        sessionId,
        replicaSeq: r,
        seenSeq: s,
        changeSeq: c,
      });
      fullDue.set(sessionId, { rolledBack: true });
    } else {
      fullDue.delete(sessionId);
      tx.update(asSync).set({ ackedSeq: r, bootSeq: null }).where(eq(asSync.sessionId, sessionId)).run();
      tx.delete(asChanges)
        .where(and(eq(asChanges.sessionId, sessionId), lte(asChanges.rev, r)))
        .run();
      tx.delete(asReports)
        .where(and(eq(asReports.sessionId, sessionId), lte(asReports.rev, r)))
        .run();
    }
    tx.update(asOutbox)
      .set({ state: 'ready' })
      .where(and(eq(asOutbox.sessionId, sessionId), eq(asOutbox.state, 'consumed'), gt(asOutbox.id, e)))
      .run();
  };

  /** The events of a session that go before anything held: what it has to push before sessions.synced. */
  const eventsDue = (sessionId: string): number => {
    let last = 0;
    const open = db
      .select({ id: asOutbox.id, state: asOutbox.state })
      .from(asOutbox)
      .where(and(eq(asOutbox.sessionId, sessionId), inArray(asOutbox.state, ['waiting', 'ready'])))
      .orderBy(asc(asOutbox.id))
      .all();
    for (const event of open) {
      if (event.state !== 'ready') break;
      last = event.id;
    }
    return last;
  };

  const caughtUp = (sessionId: string, goal: Backlog): boolean => {
    const state = syncRow(db, sessionId);
    if (!state || state.detached) return true;
    if (fullDue.has(sessionId) || flights.get(sessionId)?.full || state.ackedSeq < goal.seq) return false;
    if (!goal.events) return true;
    return !db
      .select({ id: asOutbox.id })
      .from(asOutbox)
      .where(and(eq(asOutbox.sessionId, sessionId), eq(asOutbox.state, 'ready'), lte(asOutbox.id, goal.events)))
      .get();
  };

  const checkSynced = () => {
    if (closed || !welcomed || synced) return;
    for (const [sessionId, goal] of backlog) if (!caughtUp(sessionId, goal)) return;
    synced = true;
    backlog = new Map();
    send({ kind: 'sessions.synced', missing });
    log.info('the sessions are in step with the server', { deviceId, missing: missing.length });
    // The starts and inputs the gate held (D18) go now rather than at the next tick.
    queueMicrotask(() => deferred(() => {
      if (!closed && synced) sessions?.tick();
    }));
  };

  // ---- the commands ----

  const runCommand = (tx: Tx, name: DeviceCommandName, payload: CommandPayload<DeviceCommandName>): JsonObject => {
    const own = sessions;
    if (!own) throw new Error('the device sync has no sessions attached');
    const { sessionId } = payload;
    switch (name) {
      case 'sessions.open': {
        const open = payload as CommandPayload<'sessions.open'>;
        own.open(tx, { ...open.options, id: sessionId });
        const cli = open.cliCredential ?? null;
        tx.insert(asSecrets)
          .values({ sessionId, credential: open.credential, cli })
          .onConflictDoUpdate({ target: asSecrets.sessionId, set: { credential: open.credential, cli } })
          .run();
        if (open.wait) own.adoptWait(tx, sessionId, open.wait);
        if (open.stop) own.stop(tx, sessionId);
        return {};
      }
      case 'sessions.send': {
        const input = payload as CommandPayload<'sessions.send'>;
        if (input.wait) own.adoptWait(tx, sessionId, input.wait);
        own.send(tx, sessionId, input.text, {
          inputId: input.inputId,
          ...(input.origin !== undefined ? { origin: input.origin } : {}),
          ...(input.images !== undefined ? { images: input.images } : {}),
          ...(input.fresh !== undefined ? { fresh: input.fresh } : {}),
          ...(input.edited !== undefined ? { edited: input.edited } : {}),
        });
        return {};
      }
      case 'sessions.cancel_request': {
        const { requestId, inputId, native } = payload as CommandPayload<'sessions.cancel_request'>;
        own.cancelRequest(tx, sessionId, requestId, { inputId, native });
        return {};
      }
      case 'sessions.answer': {
        const { requestId, wait, ...reply } = payload as CommandPayload<'sessions.answer'>;
        if (wait) own.adoptWait(tx, sessionId, wait);
        own.answer(tx, sessionId, requestId, {
          inputId: reply.inputId,
          native: reply.native,
          message: reply.message,
          submission: reply.submission,
        });
        return {};
      }
      case 'sessions.compact':
        own.compact(tx, sessionId);
        return {};
      case 'sessions.release':
        own.release(tx, sessionId);
        return {};
      case 'sessions.configure': {
        const { policy, quota, requests } = payload as CommandPayload<'sessions.configure'>;
        own.configure(tx, sessionId, { ...policy, ...(quota ? { quota } : {}), ...(requests ? { requests } : {}) });
        return {};
      }
      case 'sessions.add_request': {
        const added = payload as CommandPayload<'sessions.add_request'>;
        own.addRequest(tx, sessionId, { requestId: added.requestId, request: added.request as unknown as RequestBody });
        return {};
      }
      case 'sessions.interrupt':
        return { result: own.interrupt(tx, sessionId) };
      case 'sessions.stop':
        own.stop(tx, sessionId);
        return {};
      case 'sessions.forget':
        detach(tx, sessionId, 'the server forgot a session');
        return {};
    }
  };

  /**
   * A command run before comes again with a wait (its answer was lost; the proxy reported the wait meanwhile,
   * review rl-p5-s8-rev B2): the wait is taken over all the same. A session that has ended and is not coming back
   * has nothing that would end it: its resumed goes at once.
   */
  const takeOverAgain = (tx: Tx, name: DeviceCommandName, payload: CommandPayload<DeviceCommandName>) => {
    // answer may become an input or bring the session back, as send (issue-on-sessions.md「实现时要逐条对的六张表」2).
    if (name !== 'sessions.open' && name !== 'sessions.send' && name !== 'sessions.answer') return;
    const { wait } = payload as CommandPayload<'sessions.open' | 'sessions.send' | 'sessions.answer'>;
    const row = sessionRow(tx, payload.sessionId);
    if (!wait || !row || row.dead) return;
    sessions!.adoptWait(tx, row.id, wait);
    if (row.status === 'ended' && row.recovering === null) clearOffline(tx, sessionRow(tx, row.id)!, nowIso());
  };

  const keyOf = (name: DeviceCommandName, payload: CommandPayload<DeviceCommandName>): string => {
    switch (name) {
      case 'sessions.open':
        return payload.sessionId;
      case 'sessions.send':
      case 'sessions.answer':
      case 'sessions.cancel_request':
        return (payload as CommandPayload<'sessions.send' | 'sessions.answer' | 'sessions.cancel_request'>).inputId;
      case 'sessions.add_request':
        return `request:${(payload as CommandPayload<'sessions.add_request'>).requestId}`;
      default:
        return (payload as CommandPayload<'sessions.stop'>).commandId;
    }
  };

  // ---- the clean-up (question 4) ----

  /** The recovery queue is not empty yet: a session waits in it, or its start has no outcome (recovery.ts). */
  // Separate probes let SQLite use the queue and status indexes independently.
  const comingBack = (): boolean =>
    db
      .select({ deviceId: asSessions.deviceId })
      .from(asSessions)
      .where(isNotNull(asSessions.recovering))
      .limit(1)
      .get() !== undefined ||
    db
      .select({ id: asSessions.id })
      .from(asSessions)
      .where(and(eq(asSessions.status, 'starting'), isNotNull(asSessions.recover)))
      .limit(1)
      .get() !== undefined;

  const cleanUp = (at: number) => {
    clearing = true;
    const cutoff = new Date(at - COMMAND_AND_DETACH_RETENTION_MS).toISOString();
    const endedBy = (time: string) =>
      db
        .select({ id: asSessions.id })
        .from(asSessions)
        .where(and(eq(asSessions.status, 'ended'), lte(asSessions.endedAt, time)));
    const events = db
      .delete(asEvents)
      .where(inArray(asEvents.sessionId, endedBy(new Date(at - DEVICE_RETENTION_MS).toISOString())))
      .run();
    db.delete(asApplied)
      .where(inArray(asApplied.sessionId, endedBy(cutoff)))
      .run();
    const gone = forgotten(cutoff);
    lastCleanup = at;
    if (events.changes) log.info('cleared old raw events', { events: events.changes });
    if (gone) log.info('deleted the sessions detached long ago', { sessions: gone });
  };

  /**
   * The sessions detached 30 days ago or more go from every table (I31). as_outbox_uid has no session column: its
   * rows go by the outbox's first. The process registry (as_runs) is the runner's: a session stopped that long ago
   * has none.
   */
  const forgotten = (cutoff: string): number => {
    const ids = db
      .select({ id: asSync.sessionId })
      .from(asSync)
      .where(and(eq(asSync.detached, true), lte(asSync.detachedAt, cutoff)))
      .all()
      .map((row) => row.id);
    if (!ids.length) return 0;
    db.transaction((tx) => {
      for (const part of chunks(ids, 500)) {
        tx.delete(asOutboxUid)
          .where(
            inArray(
              asOutboxUid.outboxId,
              tx.select({ id: asOutbox.id }).from(asOutbox).where(inArray(asOutbox.sessionId, part)),
            ),
          )
          .run();
        tx.delete(asOutbox).where(inArray(asOutbox.sessionId, part)).run();
        tx.delete(asEvents).where(inArray(asEvents.sessionId, part)).run();
        tx.delete(asItems).where(inArray(asItems.sessionId, part)).run();
        tx.delete(asSessions).where(inArray(asSessions.id, part)).run();
        tx.delete(asChanges).where(inArray(asChanges.sessionId, part)).run();
        tx.delete(asReports).where(inArray(asReports.sessionId, part)).run();
        tx.delete(asApplied).where(inArray(asApplied.sessionId, part)).run();
        tx.delete(asSecrets).where(inArray(asSecrets.sessionId, part)).run();
        tx.delete(asSync).where(inArray(asSync.sessionId, part)).run();
      }
    });
    return ids.length;
  };

  /** A dead session's MCP credential is of no use any more (D20; brief decision 12: only then). */
  const dropDeadSecrets = () => {
    db.delete(asSecrets)
      .where(
        inArray(
          asSecrets.sessionId,
          // Match the partial index predicate literally, including when the statement is prepared.
          db
            .select({ id: asSessions.id })
            .from(asSessions)
            .where(sql`${asSessions.dead} = 1`),
        ),
      )
      .run();
  };

  /** Claude API keys not taken in time, or whose session no longer waits for its start, and questions not answered. */
  const waitsForStart = (sessionId: string): boolean => {
    const row = db.select().from(asSessions).where(eq(asSessions.id, sessionId)).get();
    return row?.status === 'starting' && row.startSentAt === null && !row.stopRequested;
  };

  const forgetClaudeApi = (at: number) => {
    for (const [requestId, asked] of claudeApiAsked)
      if (at - asked.at >= CLAUDE_API_KEEP_MS) claudeApiAsked.delete(requestId);
    for (const [sessionId, answer] of claudeApiAnswers)
      if (!waitsForStart(sessionId) || at - answer.at >= CLAUDE_API_KEEP_MS) claudeApiAnswers.delete(sessionId);
  };

  /** The answer for a session while it is still good: past 30 s it is gone, whether the tick came or not. */
  const claudeApiAnswer = (sessionId: string) => {
    forgetClaudeApi(nowMs());
    return claudeApiAnswers.get(sessionId);
  };

  /** The connection is gone: what was on its way is lost, the server cannot be reached; the sessions run on. */
  const disconnect = () => {
    welcomed = false;
    synced = false;
    missing = [];
    backlog = new Map();
    flights.clear();
    fullDue.clear();
    sentEvents.clear();
    claudeApiAsked.clear();
    claudeApiAnswers.clear();
  };

  const host: DeviceHostParts = {
    replayGraceMs: 0,
    serverReachable: () => synced,
    mcpCredential: (sessionId) =>
      db.select().from(asSecrets).where(eq(asSecrets.sessionId, sessionId)).get()?.credential,
    cliCredential: (sessionId) =>
      db.select().from(asSecrets).where(eq(asSecrets.sessionId, sessionId)).get()?.cli ?? undefined,
    serverUrl: () => config?.serverUrl ?? kept('server_url'),
    autoResume: () => config?.autoResume ?? kept('auto_resume') !== 'false',
    idleTimeoutMs: () => config?.idleTimeoutMs ?? Number(kept('idle_timeout_ms') ?? 0),
    declineRequest: (agent, request) => declineResponse(declineWords(), agent, request),
    codexDeclined,
    recordQuota: (tx, _deviceId, agent, event, observations) =>
      report(tx, event.sessionId, 'quota', { agent, seq: event.seq, ts: event.ts, observations }),
    credentialBalance: (change: CredentialBalanceChange, sessionId?: string) => {
      if (sessionId === undefined) return;
      db.transaction((tx) => report(tx, sessionId, 'balance', { ...change }));
      pump(sessionId);
    },
    claudeApiReady: (sessionId) => {
      if (claudeApiAnswer(sessionId)) return true;
      if (!synced) return false;
      for (const asked of claudeApiAsked.values()) if (asked.sessionId === sessionId) return false;
      const requestId = options.newUuid();
      claudeApiAsked.set(requestId, { sessionId, at: nowMs() });
      send({ kind: 'sessions.claude_api.request', requestId, sessionId });
      return false;
    },
    resolveClaudeApi: (_deviceId, _userId, sessionId) => {
      const answer = claudeApiAnswer(sessionId);
      claudeApiAnswers.delete(sessionId);
      return (
        answer?.outcome ?? {
          ok: false,
          error: { code: 'capability_unavailable', message: 'the Claude API key of this start is not at hand' },
        }
      );
    },
  };

  return {
    host,
    attach(own) {
      sessions = own;
      own.onEvent('*', (event) => pump(event.sessionId));
      own.onChange((change) => pump(change.sessionId));
    },
    hello() {
      disconnect();
      const rows = db
        .select({
          id: asSessions.id,
          status: asSessions.status,
          recovering: asSessions.recovering,
          usage: asSessions.usage,
          changeSeq: asSync.changeSeq,
          ackedSeq: asSync.ackedSeq,
        })
        .from(asSessions)
        .innerJoin(asSync, eq(asSync.sessionId, asSessions.id))
        .where(eq(asSync.detached, false))
        .all();
      const eventful = new Set(
        db
          .selectDistinct({ id: asOutbox.sessionId })
          .from(asOutbox)
          .where(inArray(asOutbox.state, ['waiting', 'ready']))
          .all()
          .map((row) => row.id),
      );
      const sync = rows
        .filter(
          (row) =>
            row.status !== 'ended' ||
            row.recovering !== null ||
            row.usage !== null ||
            row.changeSeq > row.ackedSeq ||
            eventful.has(row.id),
        )
        .map((row) => ({ sessionId: row.id, changeSeq: row.changeSeq }));
      listed = new Set(sync.map((entry) => entry.sessionId));
      const sessionsStore: SessionsStore = { id: storeIdOf(db, options.newUuid), state: 'ready' };
      return { sessionsStore, sync };
    },
    welcome(welcome) {
      if (closed) return;
      config = welcome.sessionsConfig;
      const words = JSON.stringify(config.declineWords);
      const said = new Map(welcome.sync.map((entry) => [entry.sessionId, entry]));
      const gone: string[] = [];
      db.transaction((tx) => {
        tx.insert(asMeta)
          .values({ key: DECLINE_WORDS, value: words })
          .onConflictDoUpdate({ target: asMeta.key, set: { value: words } })
          .run();
        const given = welcome.sessionsConfig;
        if (given.serverUrl !== undefined) keep(tx, 'server_url', given.serverUrl);
        keep(tx, 'idle_timeout_ms', String(given.idleTimeoutMs));
        keep(tx, 'auto_resume', String(given.autoResume));
        keep(tx, 'step_detail_days', String(given.stepDetailDays));
        for (const sessionId of listed) if (!said.get(sessionId)?.known) detach(tx, sessionId);
        for (const entry of welcome.sync) {
          const state = syncRow(tx, entry.sessionId);
          if (!entry.known) {
            if (state && !state.detached) detach(tx, entry.sessionId);
            continue;
          }
          if (!state || state.detached) {
            gone.push(entry.sessionId);
            continue;
          }
          reconcileSession(tx, entry.sessionId, entry);
        }
      });
      missing = gone;
      welcomed = true;
      // The days may be others now.
      clearing = true;
      // What the server has to have before the commands may come (step 4): the rows as they are now, the
      // events that can go now.
      for (const state of db.select().from(asSync).where(eq(asSync.detached, false)).all()) {
        const events = eventsDue(state.sessionId);
        if (state.changeSeq > state.ackedSeq || fullDue.has(state.sessionId) || events)
          backlog.set(state.sessionId, { seq: state.changeSeq, events });
      }
      pumpAll();
    },
    receive(message) {
      if (closed || !welcomed) return;
      switch (message.kind) {
        case 'sessions.replica.ack': {
          const { sessionId } = message;
          if (message.unknown) {
            db.transaction((tx) => detach(tx, sessionId));
            pump(sessionId);
            checkSynced();
            return;
          }
          const flight = flights.get(sessionId);
          if (!flight || flight.seq !== message.seq) {
            log.warn('an acknowledgement of a batch not on its way', { sessionId, seq: message.seq });
            return;
          }
          flights.delete(sessionId);
          if (message.stale) {
            // The server's copy is not where this batch went on from: the session is gone over again.
            sentEvents.delete(sessionId);
            db.transaction((tx) => reconcileSession(tx, sessionId, message.stale!));
            pump(sessionId);
            return;
          }
          db.transaction((tx) => {
            tx.update(asSync).set({ ackedSeq: flight.seq, bootSeq: null }).where(eq(asSync.sessionId, sessionId)).run();
            tx.delete(asChanges)
              .where(and(eq(asChanges.sessionId, sessionId), lte(asChanges.rev, flight.seq)))
              .run();
            tx.delete(asReports)
              .where(and(eq(asReports.sessionId, sessionId), lte(asReports.rev, flight.seq)))
              .run();
          });
          pump(sessionId);
          return;
        }
        case 'sessions.event.ack': {
          const { sessionId, id } = message;
          if (sentEvents.get(sessionId) !== id && !message.unknown) {
            log.warn('an acknowledgement of an event not on its way', { sessionId, id });
            return;
          }
          sentEvents.delete(sessionId);
          eventSeqs.delete(id);
          const own = sessions;
          db.transaction((tx) => {
            if (message.unknown) detach(tx, sessionId);
            own?.consume(tx, id);
          });
          pump(sessionId);
          return;
        }
        case 'sessions.claude_api': {
          const asked = claudeApiAsked.get(message.requestId);
          if (!asked) return;
          claudeApiAsked.delete(message.requestId);
          if (!waitsForStart(asked.sessionId)) return;
          const outcome: ClaudeApiAuthOutcome =
            'claudeAuth' in message
              ? { ok: true, claudeAuth: message.claudeAuth, version: message.version }
              : { ok: false, error: message.error };
          claudeApiAnswers.set(asked.sessionId, { outcome, at: nowMs() });
          // The start that waited for it goes (there is no waking one session alone: the tick wakes them all).
          queueMicrotask(() => deferred(() => {
            if (!closed) sessions?.tick();
          }));
          return;
        }
      }
    },
    execute(name, payload) {
      const key = keyOf(name, payload);
      const { sessionId } = payload;
      try {
        const value = db.transaction((tx) => {
          const applied = tx
            .select()
            .from(asApplied)
            .where(and(eq(asApplied.sessionId, sessionId), eq(asApplied.key, key)))
            .get();
          if (applied) {
            takeOverAgain(tx, name, payload);
            return applied.result as JsonObject;
          }
          // Not here: forgotten all the same, and nothing kept of it (no as_applied row without its session).
          if (name === 'sessions.forget' && !sessionRow(tx, sessionId)) return {};
          // A command shows the server knows the session (question 3: it may run and come back).
          if (name !== 'sessions.forget')
            tx.update(asSync).set({ detached: false, detachedAt: null }).where(eq(asSync.sessionId, sessionId)).run();
          const result = runCommand(tx, name, payload);
          tx.insert(asApplied).values({ sessionId, key, result, at: nowIso() }).run();
          return result;
        });
        return { ok: true, value };
      } catch (error) {
        if (error instanceof RequestDeliveryUnresolved)
          return { ok: false, error: { code: error.code, message: error.message } };
        if (!(error instanceof SessionsError)) throw error;
        return { ok: false, error: { code: ERROR_CODES[error.code], message: error.message } };
      }
    },
    disconnect,
    settled() {
      if (flights.size || sentEvents.size || fullDue.size) return false;
      const unacked = db
        .select({ id: asSync.sessionId })
        .from(asSync)
        .where(and(eq(asSync.detached, false), gt(asSync.changeSeq, asSync.ackedSeq)))
        .get();
      const ready = db
        .select({ id: asOutbox.id })
        .from(asOutbox)
        .innerJoin(asSync, eq(asSync.sessionId, asOutbox.sessionId))
        .where(and(eq(asOutbox.state, 'ready'), eq(asSync.detached, false)))
        .get();
      return !unacked && !ready;
    },
    tick(at) {
      if (closed) return;
      const when = at?.getTime() ?? nowMs();
      forgetClaudeApi(when);
      dropDeadSecrets();
      if (lastCleanup === undefined ? !comingBack() : when - lastCleanup >= CLEANUP_EVERY_MS) cleanUp(when);
      if (!rewritten) rewritten = rewriteEventBatch(db, log);
      if (clearing && !comingBack()) clearing = clearSteps(new Date(when), stepDetailDays());
      pumpAll();
    },
    close() {
      closed = true;
      disconnect();
    },
  };
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size));
  return out;
}

/** Each text of an item's data longer than TEXT_BYTES, cut there and said so. */
function cutTexts(value: unknown): unknown {
  if (typeof value === 'string') {
    const bytes = encoder.encode(value);
    if (bytes.length <= TEXT_BYTES) return value;
    return `${new TextDecoder().decode(bytes.slice(0, TEXT_BYTES))}\n…[cut on the device: ${bytes.length} bytes in all]`;
  }
  if (Array.isArray(value)) return value.map(cutTexts);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value as Row).map(([key, inner]) => [key, cutTexts(inner)]));
  return value;
}
