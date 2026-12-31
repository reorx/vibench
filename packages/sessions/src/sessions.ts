import { and, count, eq, inArray, isNotNull } from 'drizzle-orm';
import type { AgentId } from '@vibench/protocol';
import type { EventEnvelope, SessionEvent } from './runner.ts';
import { settleDue } from './busy.ts';
import { type Ctx, deferred, iso, makeCtx, sessionRow } from './context.ts';
import { configure, interrupt, open, stop } from './control.ts';
import { replaceInput, send } from './input.ts';
import { addRequest, answer, cancelRequest } from './requests.ts';
import { compact } from './compaction.ts';
import { type DeliverFile, type DeliveredFile, type FileRead, type FilesEnv, type FilesResult, deliverFiles, readFile, statFile } from './files.ts';
import { credentialOf, verifyCredential } from './credential.ts';
import type { SessionsHost, Tx } from './host.ts';
import type { RequestBody } from './items.ts';
import { type Ingested, ingestEvent, ingestInvalidEvent } from './ingest.ts';
import { blockedOf } from './gates.ts';
import { pump } from './lane.ts';
import { consume, deliver } from './outbox.ts';
import { adoptWait } from './wait.ts';
import { deviceReady, reconcile, recoverAfterRestart, replayProgress, type SessionsHello, startTimeouts, type WelcomeSession } from './reconcile.ts';
import { asItems, asSessions, OWN_TABLES } from './schema.ts';
import { currentTurn, type ItemsPage, type ItemsQuery, listItems, readInput, readInputText, readItem, readSessions, type SaidText, saidQuery, toStates } from './reads.ts';
import { type Look, readSeen, type Seen } from './seen.ts';
import { advance } from './recovery.ts';
import { release, releaseIdle } from './idle.ts';
import { continueDue, haltedWaits } from './quota.ts';
import { watchOutputs, watchTasks } from './tasks.ts';
import { queueGit, releaseDue } from './turn.ts';
import { reportOffline } from './wait.ts';
import type {
  Blocked,
  ConfigurePatch,
  InputState,
  InterruptResult,
  OpenOptions,
  RequestReply,
  SendOptions,
  SessionChange,
  SessionState,
  SessionsEvent,
} from './types.ts';

// The package's one object (kb/plans/coordinator/sessions-package.md「方案」): it opens sessions, sends
// them input, interrupts and stops them, recognizes their turns' ends and hands each to its user
// exactly once, whenever the server restarts. It knows nothing of issues nor of the coordinator.

export type { ItemsPage, ItemsQuery, SaidText } from './reads.ts';
export type { Look, Seen } from './seen.ts';

/**
 * The half the users of sessions call (sessions-on-device.md「接口变动」): the coordinator's host and the
 * server's code depend on it only. The package here implements it over its own tables; the server's proxy
 * (remote/) implements it over the replica, sending the commands to the device.
 */
export interface SessionsApi extends SessionsRequestsApi, SessionsControlApi {
  /** id: the proxy's; a second open with an id that is there already returns it, opening nothing. */
  open(tx: Tx, options: OpenOptions): string;
  /**
   * Returns the input's id (D10): what input() reads it by and the events name it by. inputId: the proxy's;
   * a second send with an id the session has already returns it, queueing nothing. Codex can refuse images
   * (images_refused). Both agents refuse fresh on a session that has not ended (session_not_ended).
   */
  send(tx: Tx, sessionId: string, text: string, options?: SendOptions): string;
  /**
   * Replaces the words of an input still waiting to go, which keeps its place; everything else of it stays. false,
   * nothing changed: it was handed over already (the proxy's: sent to the device once), or there is no such input.
   */
  replaceInput(tx: Tx, sessionId: string, inputId: string, text: string): boolean;
  interrupt(tx: Tx, sessionId: string): InterruptResult;
  stop(tx: Tx, sessionId: string): void;

  get(sessionId: string, tx?: Tx): SessionState | undefined;
  /** get of each of these sessions, by id, in a fixed number of statements; one there is none of is left out. */
  states(sessionIds: readonly string[], tx?: Tx): Map<string, SessionState>;
  /** Server proxy only: verify retained facts, dropping stale ones. */
  recheckStates?(sessionIds: readonly string[]): boolean;
  currentTurn(sessionId: string, tx?: Tx): number;
  input(sessionId: string, inputId: string, tx?: Tx): InputState | undefined;
  /**
   * The words an input went with, as they were handed over (clocks-and-recovery.md S1): its item's text, or on the
   * server the send command the device has not made an item of yet (one still on its way, or one recovery_failed lists
   * after the device lost the session). None when the session has no such input any more.
   */
  inputText(sessionId: string, inputId: string, tx?: Tx): string | undefined;
  blocked(sessionId: string, tx?: Tx): Blocked;
  deviceBlocked(deviceId: string, agent: AgentId): Blocked;
  runningCount(deviceId: string, tx?: Tx): number;
  items(sessionId: string, page?: ItemsQuery, tx?: Tx): ItemsPage;
  item(sessionId: string, itemId: number, options?: { detail?: boolean }, tx?: Tx): Record<string, unknown> | undefined;
  /** What the Agents of these sessions wrote that has every one of the words, ASCII letters in either case; in no order. */
  said(sessionIds: readonly string[], words: readonly string[], tx?: Tx): SaidText[];
  /**
   * What the Agents of these sessions had before their eyes, all of them together: the pictures they opened and
   * which texts no tool put out. undefined when it cannot be told: there is no whole record of one of the
   * sessions, or other Agents did a part of the work.
   */
  seen(sessionIds: readonly string[], look: Look, tx?: Tx): Seen | undefined;
  owns(sessionId: string): boolean;
  describe(sessionId: string): { deviceId: string; agent: AgentId; alive: boolean; owner: string } | undefined;

  /**
   * fn takes the events of the sessions owner opened, one at a time; it calls consume in its own transaction
   * first. Owner '*': the events of every owner without a handler of its own (the device's sync).
   */
  onEvent(owner: string, fn: (event: SessionsEvent) => void): () => void;
  /** Once it is consumed, the session's next event is handed over without waiting for a tick, also when it is consumed later. */
  consume(tx: Tx, id: number): boolean;
  /** For the screens only, after each commit; may be lost. */
  onChange(fn: (change: SessionChange) => void): () => void;

  /** Only where the key is (the server). */
  credentialOf(sessionId: string): string;
  verifyCredential(credential: string): string | undefined;

  recoverAfterRestart(): void;
  tick(now?: Date): void;
  close(): void;

  /**
   * Puts files under `<attachment root>/<scope>/<file id>/<name>` on the device (kb/plans/coordinator/
   * coordinator-interactions.md「会话包的 deliverFiles」). Async, not for a transaction; no session, and not
   * held back while Claude is paused. After close() a delivery on its way answers `closed`.
   */
  deliverFiles(deviceId: string, scope: string, files: DeliverFile[]): Promise<FilesResult<DeliveredFile[]>>;
  /** Size and modification time of a file on the device. */
  statFile(deviceId: string, path: string, options?: { timeoutMs?: number }): Promise<FilesResult<{ size: number; modifiedAt: string }>>;
  /** A whole file of at most `maxBytes`, checked by size, time and sha256, within `deadlineMs`. */
  readFile(deviceId: string, path: string, options: { maxBytes: number; deadlineMs: number }): Promise<FilesResult<FileRead>>;
}

/** The half that takes what the device reports: it stays with the package where the sessions run (the device). */
export interface SessionsDevice {
  handleEvent(deviceId: string, event: SessionEvent): number;
  handleInvalidEvent(
    deviceId: string,
    envelope: EventEnvelope,
    frame: Record<string, unknown>,
    problem: string,
  ): number;
  reconcile(hello: SessionsHello): WelcomeSession[];
  deviceReady(deviceId: string): void;
  /**
   * The device's sync, in the transaction of the command a wait came with (sessions-on-device.md D15): the
   * proxy's reported device wait becomes the session's, with its number (wait.ts).
   */
  adoptWait(tx: Tx, sessionId: string, wait: { since: string; waitSeq: number }): void;
}

/** The requests of a session that asks about them (issue-on-sessions.md 问题 2「请求」, steps A3a and A3b). */
export interface SessionsRequestsApi {
  /**
   * Answers a request that waits for the user, in the caller's transaction (requests.ts). Returns reply.inputId; an
   * answer with an id the session has already changes nothing. A request that no longer waits is left as it is: its
   * item says what became of it. Throws RequestDeliveryUnresolved while an earlier answer or input about it is
   * on its way or unknown.
   */
  cancelRequest(tx: Tx, sessionId: string, requestId: string, reply: Pick<RequestReply, 'inputId' | 'native'>): string;
  answer(tx: Tx, sessionId: string, requestId: string, reply: RequestReply): string;
  /**
   * Adds a request to the session's timeline that is not native (the Reporter's plan), in the caller's transaction.
   * A request event tells it, with its item's number. The same request id again changes nothing.
   */
  addRequest(tx: Tx, sessionId: string, request: { requestId: string; request: RequestBody }): void;
}

/** The commands of a session apart from its inputs (issue-on-sessions.md 问题 2, steps A4a and A4b). */
export interface SessionsControlApi {
  /**
   * A manual compaction of the context, in the caller's transaction (compaction.ts). An idle session, or one that ended
   * by itself while not at work and can be resumed (brought back for it). Throws SessionsError: session_not_idle,
   * claude_halted, session_dead. Inputs are refused while it lasts (session_compacting).
   */
  compact(tx: Tx, sessionId: string): void;
  /**
   * Its user releases the session's process (idle.ts): the stop goes whatever its idle time, the end is released and
   * paused by manual. Throws SessionsError: not_found, session_not_idle (the message says why).
   */
  release(tx: Tx, sessionId: string): void;
  /** Changes what the policy's items the patch names; quota 'manual' makes the current usage wait manual (control.ts). */
  configure(tx: Tx, sessionId: string, patch: ConfigurePatch): void;
}

export type Sessions = SessionsApi & SessionsRequestsApi & SessionsControlApi & SessionsDevice;

/** The key of the MCP credentials: only the server has it (D20). */
function keyOf(host: SessionsHost): string {
  if (host.secret === undefined) throw new Error('the MCP credentials are only where their key is');
  return host.secret;
}

export function createSessions(host: SessionsHost): Sessions {
  const ctx = makeCtx(host) as Ctx;
  const db = host.db;
  const files: FilesEnv = { runner: host.runner, isClosed: () => ctx.closed, now: () => host.now() };
  const woken = new Set<string>();
  const queues = new Set<string>();
  let wakeScheduled = false;
  let advanceScheduled = false;
  let deliveryScheduled = false;

  ctx.wake = (sessionId) => {
    woken.add(sessionId);
    if (wakeScheduled) return;
    wakeScheduled = true;
    queueMicrotask(() => {
      wakeScheduled = false;
      const ids = [...woken];
      woken.clear();
      for (const id of ids) {
        try {
          pump(ctx, id);
        } catch (error) {
          if (host.onFailure) host.onFailure(error);
          else ctx.log.error('a session lane failed', { sessionId: id, error: String(error) });
        }
      }
    });
  };
  ctx.advance = (deviceId) => {
    queues.add(deviceId);
    if (advanceScheduled) return;
    advanceScheduled = true;
    queueMicrotask(() => {
      advanceScheduled = false;
      const ids = [...queues];
      queues.clear();
      for (const id of ids) {
        try {
          advance(ctx, id);
        } catch (error) {
          if (host.onFailure) host.onFailure(error);
          else ctx.log.error('a device recovery queue failed', { deviceId: id, error: String(error) });
        }
      }
    });
  };
  ctx.deliverSoon = () => {
    if (deliveryScheduled) return;
    deliveryScheduled = true;
    queueMicrotask(() => {
      deliveryScheduled = false;
      deferred(ctx, () => deliver(ctx));
    });
  };
  ctx.afterWrite = (sessionId, items = {}, wake = true) => {
    if (ctx.closed) return;
    const row = sessionRow(db, sessionId);
    // The caller's transaction was rolled back: nothing to tell, nothing to send.
    if (!row) return;
    const ids = [...(items.created ?? []), ...(items.updated ?? [])];
    const present = new Set(
      ids.length
        ? db
            .select({ id: asItems.id })
            .from(asItems)
            .where(and(eq(asItems.sessionId, sessionId), inArray(asItems.id, ids)))
            .all()
            .map((item) => item.id)
        : [],
    );
    const change: SessionChange = {
      sessionId,
      owner: row.owner,
      created: [...new Set(items.created ?? [])].filter((id) => present.has(id)),
      updated: [...new Set(items.updated ?? [])].filter((id) => present.has(id) && !items.created?.includes(id)),
      session: true,
    };
    for (const listener of ctx.changeListeners) {
      try {
        listener(change);
      } catch (error) {
        if (host.onFailure) return host.onFailure(error);
        ctx.log.warn('a sessions change listener failed', { sessionId, error: String(error) });
      }
    }
    if (wake) ctx.wake(sessionId);
    // The start the device's queue claimed has its outcome: the queue goes on.
    if (ctx.claimed.get(row.deviceId) === sessionId && row.status !== 'starting') {
      ctx.claimed.delete(row.deviceId);
      ctx.advance(row.deviceId);
    }
    ctx.deliverSoon();
  };
  ctx.soon = (sessionId, items) => queueMicrotask(() => deferred(ctx, () => ctx.afterWrite(sessionId, items)));
  ctx.queueGit = (sessionId, job) => queueGit(ctx, sessionId, job);

  const afterIngest = (result: Ingested) => {
    const id = result.session?.id;
    if (!id) return;
    if (result.credentialBalance) host.credentialBalance?.(result.credentialBalance, id);
    if (result.kill) ctx.kill.add(id);
    if (result.gone) ctx.kill.delete(id);
    ctx.afterWrite(id, result);
    for (const job of result.git) ctx.queueGit(id, job);
  };

  const states = (sessionIds: readonly string[], tx: Tx = db) =>
    toStates(tx, OWN_TABLES, readSessions(tx, OWN_TABLES, sessionIds), (row) => ctx.replays.has(row.id));

  return {
    open: (tx, options) => open(ctx, tx, options),
    send: (tx, sessionId, text, options) => send(ctx, tx, sessionId, text, options),
    replaceInput: (tx, sessionId, inputId, text) => replaceInput(ctx, tx, sessionId, inputId, text),
    interrupt: (tx, sessionId) => interrupt(ctx, tx, sessionId),
    stop: (tx, sessionId) => stop(ctx, tx, sessionId),
    cancelRequest: (tx, sessionId, requestId, reply) => cancelRequest(ctx, tx, sessionId, requestId, reply),
    answer: (tx, sessionId, requestId, reply) => answer(ctx, tx, sessionId, requestId, reply),
    addRequest: (tx, sessionId, request) => addRequest(ctx, tx, sessionId, request),
    compact: (tx, sessionId) => compact(ctx, tx, sessionId),
    release: (tx, sessionId) => release(ctx, tx, sessionId),
    configure: (tx, sessionId, patch) => configure(ctx, tx, sessionId, patch),

    get: (sessionId, tx) => states([sessionId], tx).get(sessionId),
    states,
    currentTurn: (sessionId, tx = db) => currentTurn(tx, OWN_TABLES, sessionId),
    input: (sessionId, inputId, tx = db) => readInput(tx, OWN_TABLES, sessionId, inputId),
    inputText: (sessionId, inputId, tx = db) => readInputText(tx, OWN_TABLES, sessionId, inputId),
    blocked: (sessionId, tx = db) => {
      const row = sessionRow(tx, sessionId);
      return row ? blockedOf(ctx, row.deviceId, row.agent) : null;
    },
    deviceBlocked: (deviceId, agent) => blockedOf(ctx, deviceId, agent),
    runningCount: (deviceId, tx = db) =>
      tx
        .select({ count: count() })
        .from(asSessions)
        .where(and(eq(asSessions.deviceId, deviceId), inArray(asSessions.status, ['starting', 'running'])))
        .get()?.count ?? 0,
    items: (sessionId, page = {}, tx = db) => listItems(tx, OWN_TABLES, sessionId, page),
    item: (sessionId, itemId, options = {}, tx = db) => readItem(tx, OWN_TABLES, sessionId, itemId, options.detail ?? true),
    said: (sessionIds, words, tx = db) => saidQuery(tx, OWN_TABLES, sessionIds, words).all(),
    seen: (sessionIds, look, tx = db) => readSeen(tx, OWN_TABLES, sessionIds, look),

    onEvent(owner, fn) {
      ctx.handlers.set(owner, fn);
      ctx.deliverSoon();
      return () => {
        if (ctx.handlers.get(owner) === fn) ctx.handlers.delete(owner);
      };
    },
    consume(tx, id) {
      const consumed = consume(tx, id);
      // A consume that comes later than the handing over (the device's sync, on the server's acknowledgement)
      // goes on after the caller's transaction (K11). One in a handler is the delivery round's: a rolled back
      // one waits for the next tick, as before, rather than being handed over again at once.
      if (consumed && !ctx.delivering) ctx.deliverSoon();
      return consumed;
    },
    onChange(fn) {
      ctx.changeListeners.add(fn);
      return () => ctx.changeListeners.delete(fn);
    },

    credentialOf: (sessionId) => credentialOf(keyOf(host), sessionId),
    verifyCredential: (credential) => verifyCredential(keyOf(host), credential),

    owns: (sessionId) =>
      db.select({ id: asSessions.id }).from(asSessions).where(eq(asSessions.id, sessionId)).get() !== undefined,
    handleEvent(deviceId, event) {
      const now = iso(host.now());
      const result = db.transaction((tx) => {
        const ingested = ingestEvent(ctx, tx, deviceId, event, now);
        if (ingested.stored) replayProgress(ctx, tx, event.sessionId, event.seq, now);
        return ingested;
      });
      afterIngest(result);
      return result.ack;
    },
    handleInvalidEvent(deviceId, envelope, frame, problem) {
      const now = iso(host.now());
      const result = db.transaction((tx) => {
        const ingested = ingestInvalidEvent(tx, deviceId, envelope, frame, problem, now);
        if (ingested.stored) replayProgress(ctx, tx, envelope.sessionId, envelope.seq, now);
        return ingested;
      });
      afterIngest(result);
      return result.ack;
    },
    reconcile: (hello) => reconcile(ctx, hello),
    deviceReady: (deviceId) => deviceReady(ctx, deviceId),
    adoptWait: (tx, sessionId, wait) => adoptWait(ctx, tx, sessionId, wait, iso(host.now())),
    describe(sessionId) {
      const row = sessionRow(db, sessionId);
      return row && { deviceId: row.deviceId, agent: row.agent, alive: row.status !== 'ended', owner: row.owner };
    },
    recoverAfterRestart: () => recoverAfterRestart(ctx),
    tick(at) {
      if (ctx.closed) return;
      const now = iso(at ?? host.now());
      // Waiting events first: a settle waits for the input_unknown of its session.
      const touched = db.transaction((tx) => [
        ...releaseDue(ctx, tx, now),
        ...settleDue(ctx, tx, now),
        ...startTimeouts(ctx, tx, now),
        ...releaseIdle(ctx, tx, now),
        ...haltedWaits(ctx, tx, now),
        ...continueDue(ctx, tx, now),
        ...watchTasks(ctx, tx, now),
        ...reportOffline(ctx, tx, now),
      ]);
      for (const id of new Set(touched)) ctx.afterWrite(id);
      watchOutputs(ctx, now);
      // Commands a lane missed, the queues of the devices, and events nobody took yet.
      const open = db
        .select({ id: asSessions.id })
        .from(asSessions)
        .where(inArray(asSessions.status, ['starting', 'running']))
        .all();
      for (const { id } of open) ctx.wake(id);
      for (const id of ctx.kill) ctx.wake(id);
      const queued = db
        .selectDistinct({ deviceId: asSessions.deviceId })
        .from(asSessions)
        .where(isNotNull(asSessions.recovering))
        .all();
      for (const { deviceId } of queued) ctx.advance(deviceId);
      deliver(ctx);
    },
    close() {
      ctx.closed = true;
      ctx.handlers.clear();
      ctx.changeListeners.clear();
      ctx.lanes.clear();
      ctx.gitJobs.clear();
    },

    deliverFiles: (deviceId, scope, list) => deliverFiles(files, deviceId, scope, list),
    statFile: (deviceId, path, options) => statFile(files, deviceId, path, options),
    readFile: (deviceId, path, options) => readFile(files, deviceId, path, options),
  };
}
