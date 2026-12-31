import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lt,
  lte,
  max,
  min,
  ne,
  not,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { type WriteWatch, freezeRead, rowRules } from '../writes.ts';
import type {
  AgentId,
  CommandPayload,
  Hello,
  JsonObject,
  SessionsDownMessage,
  SessionsEventMessage,
  SessionsReplicaMessage,
  SessionsUpMessage,
  Welcome,
} from '@vibench/protocol';
import type { QuotaObservation } from '../adapters/interface.ts';
import { ENDED_WORK, endSnapshot } from '../busy.ts';
import { contractDelivery, inputIdOf, ownWords } from '../context.ts';
import { openRow } from '../control.ts';
import { cliCredentialOf, credentialOf, verifyCredential } from '../credential.ts';
import type { DeviceCommandName } from '../device/sync.ts';
import { type DeviceFileRunner, type FilesEnv, deliverFiles, readFile, statFile } from '../files.ts';
import {
  type ClaudeApiAuthOutcome,
  type CredentialBalanceChange,
  DEFAULTS,
  type QuotaEvent,
  type SessionsDb,
  SessionsError,
  type SessionsLog,
  type Tx,
} from '../host.ts';
import { ANY_OWNER } from '../outbox.ts';
import {
  among,
  currentTurn,
  interruptOutcome,
  inputsUnhandled,
  listItems,
  readInput,
  readInputText,
  readItem,
  readSession,
  readSessions,
  saidQuery,
  toStates,
} from '../reads.ts';
import type { RunnerResult } from '../runner.ts';
import type { ItemRow, SessionRow } from '../schema.ts';
import type { SessionsApi } from '../sessions.ts';
import type { SessionPolicy } from '../schema.ts';
import type {
  AutoInput,
  Blocked,
  CommandOutcome,
  ConfigurePatch,
  InputState,
  InterruptResult,
  OpenOptions,
  OutboxKind,
  PendingInput,
  RequestReply,
  SessionChange,
  SessionError,
  SessionState,
  SessionsEvent,
} from '../types.ts';
import type { RequestBody } from '../items.ts';
import { readSeen } from '../seen.ts';
import { createStepClearing } from '../step-details.ts';
import { waitOf } from '../wait.ts';
import { itemRowProblem, reportProblem, sessionRowProblem } from './check.ts';
import {
  asCommands,
  asDeviceStores,
  asReplicaItems,
  asReplicaMeta,
  asReplicaOutbox,
  asReplicaSessions,
  asReplicaSync,
  type CommandKind,
  type CommandRow,
  REPLICA_TABLES,
  type ReplicaOutboxRow,
  type ReplicaSyncRow,
  type WantedPolicy,
} from './schema.ts';

// The server's proxy of the sessions (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md, step 8). It is
// SessionsApi over the replica of the device's rows and the commands waiting for the device:
//
// - The four commands only write, in the caller's transaction (K11): a row of as_commands (and for open the
//   replica's first row and what the server keeps of the session, D28). After the commit each session's commands
//   go to its device one at a time, in order, each by its key (D16), once the device said sessions.synced on its
//   connection (question 1).
// - The reads are the package's own (reads.ts) over the replica, with the inputs not on the device yet counted
//   in (D27).
// - The device's frames: the replica's batches (question 3), its events, stored once each and handed to the
//   users as the package hands its own (question 2), sessions.synced and the Claude API questions (D19).
// - What the device cannot say, the proxy says (D15): a device away longer than the grace, a command refused,
//   a session the device lost (question 7). How a wait ends is the device's to say: the wait goes with the
//   session's next open or send.

/** The device's side of the link, as the server's gateway gives it. */
export interface ProxyLink {
  /** Whether the device is connected. */
  online(deviceId: string): boolean;
  /**
   * A sessions.* command and its answer. It resolves with an error code when the command did not get there or
   * no answer came (dispatcher_offline, command_timeout, dispatcher_disconnected …); a rejection is taken as a
   * command that cannot be sent (internal_error), not to be sent again.
   */
  command<Name extends DeviceCommandName>(
    deviceId: string,
    name: Name,
    payload: CommandPayload<Name>,
  ): Promise<RunnerResult<JsonObject>>;
  /** An answer to the device on its connection (acknowledgements, a Claude API key). */
  send(deviceId: string, message: SessionsDownMessage): void;
}

export interface SessionsProxyHost {
  writes?: WriteWatch;
  checkKept?: boolean;
  db: SessionsDb;
  now(): Date;
  newId(): string;
  newUuid(): string;
  /** The key of the MCP credentials: worked out here and sent with each open (D20). */
  secret: string;
  link: ProxyLink;
  /** The file commands (fs.stat, fs.readBytes, attachment.*) over the gateway. */
  files: DeviceFileRunner;
  claudeBlocked(deviceId: string): boolean;
  /** A quota the device observed, in the transaction its batch lands in (D17). */
  recordQuota(tx: Tx, deviceId: string, agent: AgentId, event: QuotaEvent, observations: QuotaObservation[]): void;
  /** A balance the device observed, after its batch landed (it pushes the web at once). */
  credentialBalance?(change: CredentialBalanceChange, sessionId: string): void;
  /** The key of a session's user, once it is checked to be the device's API session (D19, D28). */
  resolveClaudeApi?(deviceId: string, userId: string | null, sessionId: string): ClaudeApiAuthOutcome;
  /** How long a device may be away from a session's open or send before the proxy reports it (default 30 s). */
  offlineGraceMs?: number;
  /** How many days after its session ended a step keeps its full input and output here; 0: always. */
  stepDetailDays: number;
  log?: SessionsLog;
  /**
   * The device said sessions.synced on its connection: the replica has what it did while away and its commands may
   * go. What the host does about a device's sessions once it is back waits for this, not for the welcome.
   */
  onSynced?(deviceId: string): void;
}

export interface SessionsProxy extends SessionsApi {
  /** The hello's two parts about the sessions: the welcome's sync (question 3, question 7). */
  onHello(deviceId: string, hello: Pick<Hello, 'sessionsStore' | 'sync'>): Welcome['sync'];
  /** The welcome is out. Commands still wait for sessions.synced. */
  onReady(deviceId: string): void;
  /**
   * A frame of the device about the sessions. Throws ReplicaRejected for one that breaks the protocol (another
   * device's session, a row that does not fit, an event ahead of the replica): the gateway disconnects, nothing
   * is acknowledged.
   */
  onFrame(deviceId: string, frame: SessionsUpMessage): void;
  onDisconnect(deviceId: string): void;
  /** The session is from before the sessions ran on the devices: on no device, only read (question 10). */
  legacy(sessionId: string): boolean;
  /**
   * Deletes every row the proxy has of the session in the caller's transaction (the replica's, its sync row, its
   * events not taken, its other commands) but one sessions.forget for its device, which goes when the device is
   * there and deletes itself once answered (issue-on-sessions.md I31). A session of no device's (legacy) leaves none.
   */
  forget(tx: Tx, sessionId: string): void;
  /** The inputs not on the device's timeline yet: waiting to go, or failed before it (D27; the HTTP pendingInputs). */
  pendingInputs(sessionId: string, tx?: Tx): PendingInput[];
  /** What became of a command, by its key (an input's or answer's id, request:<id>, a commandId). */
  command(sessionId: string, key: string, tx?: Tx): CommandOutcome | undefined;
  /** The session's latest command of a kind (whether a compaction or a release asked for is answered yet). */
  lastCommand(sessionId: string, kind: CommandKind, tx?: Tx): CommandOutcome | undefined;
}

/** A frame the proxy does not take: the device's connection is to be closed as a protocol error. */
export class ReplicaRejected extends Error {
  readonly deviceId: string;
  readonly sessionId: string;
  constructor(deviceId: string, sessionId: string, message: string) {
    super(message);
    this.name = 'ReplicaRejected';
    this.deviceId = deviceId;
    this.sessionId = sessionId;
  }
}

/** Answers that mean the command did not get to the device: it goes again (question 1「答复怎么归类」). */
const NOT_THERE = new Set([
  'dispatcher_offline',
  'command_timeout',
  'dispatcher_disconnected',
  'shutting_down',
  'store_unavailable',
]);

const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;

const OUTBOX_KINDS = new Set<OutboxKind>([
  'started',
  'start_failed',
  'turn_ended',
  'settled',
  'ended',
  'input_failed',
  'input_unknown',
  'waiting',
  'resumed',
  'recovered',
  'recovery_failed',
  'request',
  'request_closed',
  'input_delivered',
  'turn_began',
  'interrupt_answered',
]);

/**
 * The commands that carry the device's wait the proxy reported, and begin one when they cannot go (question 1
 * 「等待的交接」): those that may become an input or bring the session back with its user's words. compact does not:
 * it has no words to wait with, and the server refuses it at once while the device is away.
 */
const CARRY_WAIT = new Set<CommandKind>(['open', 'send', 'answer']);

/** The commands not sent yet that a stop cancels (session_ended): those that would run the session again. */
const CANCELLED_BY_STOP = new Set<CommandKind>(['send', 'interrupt', 'answer', 'cancel_request', 'compact', 'release']);

/**
 * A session a command can reach (issue-on-sessions.md 问题 3): not dead on either side (dead only rises: the sync
 * row keeps what the device or the proxy said), not lost, not from before the sessions ran on the devices.
 */
function usableSync(row: SessionRow, sync: ReplicaSyncRow | undefined): boolean {
  return sync !== undefined && !row.dead && !sync.dead && !sync.lost && sync.origin !== 'legacy';
}

/** What open asks of a session, whole (I34; review rl-p6-rev3 B4). */
function wantedOf(values: ReturnType<typeof openRow>): WantedPolicy {
  return { ...(values.policy as SessionPolicy), autoInput: (values.autoInput as AutoInput | null | undefined) ?? null };
}

/** The policy as the device stores it (control.ts openRow, configure): statusItems only when true. */
function policyKey(policy: Partial<SessionPolicy> | null | undefined, autoInput: unknown): string {
  if (!policy) return 'null';
  return JSON.stringify({
    afterHalt: policy.afterHalt ?? 'resume',
    tasks: policy.tasks ?? null,
    statusItems: policy.statusItems === true,
    autoInput: autoInput ?? null,
  });
}

/** The answered commands of a session that ended this long ago are cleared (spec, the table of as_commands). */
const COMMANDS_KEPT_MS = 30 * 24 * 60 * 60_000;
/** How often the clearing goes: at the first tick, then once a day (as the device's, question 4). */
const CLEAR_EVERY_MS = 24 * 60 * 60_000;

const DEVICE_LOST: Required<Pick<SessionError, 'code' | 'message'>> = { code: 'device_store_lost', message: 'the device lost its record of the session' };

const QUIET_LOG: SessionsLog = { info() {}, warn() {}, error() {} };

type Row = Record<string, unknown>;
type WireOptions = CommandPayload<'sessions.open'>['options'];

/** OpenOptions on the wire (s3 handed over: a field added to one and not the other fails here). */
type SameKeys<A, B> = [Exclude<keyof A, keyof B>, Exclude<keyof B, keyof A>] extends [never, never] ? true : never;
const OPTIONS_MATCH: SameKeys<Omit<OpenOptions, 'id'>, WireOptions> = true;
void OPTIONS_MATCH;

function wireOptions(options: OpenOptions): WireOptions {
  const { id: _id, ...rest } = options;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) as WireOptions;
}

/** Rows compared column by column, in the table's order; except: the columns left out. */
function sameRow(a: Row | undefined, b: Row, except?: ReadonlySet<string>): boolean {
  if (!a) return false;
  for (const key of Object.keys(b))
    if (!except?.has(key) && JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null)) return false;
  return true;
}

/**
 * The columns every event of the Agent moves and nothing shows. Named here rather than the ones that show: a column
 * added later counts as a change until somebody says otherwise.
 */
const COUNTERS: ReadonlySet<string> = new Set(['lastSeq', 'updatedAt'] satisfies (keyof SessionRow)[]);

const replicaItemOf = (tx: Tx, sessionId: string, inputId: string) =>
  tx
    .select({ id: asReplicaItems.id })
    .from(asReplicaItems)
    .where(and(eq(asReplicaItems.sessionId, sessionId), eq(asReplicaItems.inputUuid, inputId)))
    .get();

/** A send whose input the device has not shown yet: pending, on its way or answered, no item of it in the replica. */
const sendNotShown = (tx: Tx) =>
  and(
    eq(asCommands.kind, 'send'),
    inArray(asCommands.state, ['pending', 'sent', 'done']),
    notExists(
      tx
        .select({ id: asReplicaItems.id })
        .from(asReplicaItems)
        .where(and(eq(asReplicaItems.sessionId, asCommands.sessionId), eq(asReplicaItems.inputUuid, asCommands.key))),
    ),
  );

/** A command that says whether the session is to run or to stop (lastWord). */
const WORD = and(
  inArray(asCommands.kind, ['open', 'send', 'stop', 'answer', 'compact']),
  ne(asCommands.state, 'failed'),
);

/** Reads pending inputs from the replica and commands in the caller’s database or transaction. */
export function readProxyPendingInputs(tx: Tx, sessionId: string): PendingInput[] {
  const sends = tx
    .select()
    .from(asCommands)
    .where(and(eq(asCommands.sessionId, sessionId), eq(asCommands.kind, 'send')))
    .orderBy(asc(asCommands.id))
    .all()
    .filter((command) => !replicaItemOf(tx, sessionId, command.key));
  // A failed one is shown until the session has a later input (its own or shown on the timeline).
  const later = (command: CommandRow) =>
    tx
      .select({ id: asCommands.id })
      .from(asCommands)
      .where(and(eq(asCommands.sessionId, sessionId), eq(asCommands.kind, 'send'), gt(asCommands.id, command.id)))
      .get() !== undefined;
  return sends
    .filter((command) => command.state !== 'failed' || !later(command))
    .map((command) => ({
      inputId: command.key,
      text: command.payload.text as string,
      origin: (command.payload.origin as string | undefined) ?? null,
      createdAt: command.createdAt,
      state: command.state === 'failed' ? ('failed' as const) : ('waiting' as const),
      error: command.error?.message ?? null,
    }));
}

// Keep tokens distinct even when a proxy is replaced on the same connection.
let nextEffect = 0;

export function createSessionsProxy(host: SessionsProxyHost): SessionsProxy {
  const db = host.db;
  const log = host.log ?? QUIET_LOG;
  const grace = host.offlineGraceMs ?? DEFAULTS.offlineGraceMs;
  const R = REPLICA_TABLES;
  const iso = () => host.now().toISOString();
  const files: FilesEnv = { runner: host.files, isClosed: () => closed, now: () => host.now() };
  let closed = false;
  let clearedAt: number | undefined;
  const clearSteps = createStepClearing({ db, tables: R, meta: asReplicaMeta, log });
  /** Old steps may be left to clear. */
  let clearing = false;

  /** Devices that said sessions.synced on their current connection: the commands may go. */
  const synced = new Set<string>();
  /** Per session, the command on its way. */
  const inFlight = new Map<string, number>();
  /** Per session, when its head command may go again and the wait before that. */
  const retries = new Map<string, { at: number; delay: number }>();
  const handlers = new Map<string, (event: SessionsEvent) => void>();
  const changeListeners = new Set<(change: SessionChange) => void>();
  let delivering = false;
  let deliveryScheduled = false;

  const replicaRow = (tx: Tx, sessionId: string) => readSession(tx, R, sessionId);
  const syncRow = (tx: Tx, sessionId: string): ReplicaSyncRow | undefined =>
    tx.select().from(asReplicaSync).where(eq(asReplicaSync.sessionId, sessionId)).get();
  const commandsOf = (tx: Tx, sessionId: string, states: CommandRow['state'][]): CommandRow[] =>
    tx
      .select()
      .from(asCommands)
      .where(and(eq(asCommands.sessionId, sessionId), inArray(asCommands.state, states)))
      .orderBy(asc(asCommands.id))
      .all();
  const commandOf = (tx: Tx, sessionId: string, key: string) =>
    tx
      .select()
      .from(asCommands)
      .where(and(eq(asCommands.sessionId, sessionId), eq(asCommands.key, key)))
      .get();
  const updateReplica = (tx: Tx, sessionId: string, changes: Partial<SessionRow>, now: string) =>
    tx
      .update(asReplicaSessions)
      .set({ ...changes, updatedAt: now })
      .where(eq(asReplicaSessions.id, sessionId))
      .run();
  const updateSync = (tx: Tx, sessionId: string, changes: Partial<ReplicaSyncRow>) =>
    tx.update(asReplicaSync).set(changes).where(eq(asReplicaSync.sessionId, sessionId)).run();
  const setCommand = (tx: Tx, id: number, changes: Partial<CommandRow>) =>
    tx.update(asCommands).set(changes).where(eq(asCommands.id, id)).run();
  /**
   * The session's last word: its last open, input, answer, compaction or stop that has not failed. An interrupt does
   * not change whether the session is to stop, nor does an input that never got in (review rl-p5-s8-rev S1). An
   * answer and a compaction may bring a stopped session back as an input does (issue-on-sessions.md「逻辑变动」6A).
   */
  const lastWord = (tx: Tx, sessionId: string): CommandRow | undefined =>
    tx
      .select()
      .from(asCommands)
      .where(and(eq(asCommands.sessionId, sessionId), WORD))
      .orderBy(desc(asCommands.id))
      .limit(1)
      .get();
  const addCommand = (tx: Tx, sessionId: string, deviceId: string, kind: CommandKind, key: string, payload: Row) =>
    tx.insert(asCommands).values({ sessionId, deviceId, kind, key, payload, state: 'pending', createdAt: iso() }).run();

  /** Sends whose input the device has not shown yet (D27): pending, on their way or answered. */
  const notShown = (tx: Tx, sessionId: string): CommandRow[] =>
    tx
      .select()
      .from(asCommands)
      .where(and(eq(asCommands.sessionId, sessionId), sendNotShown(tx)))
      .orderBy(asc(asCommands.id))
      .all();

  // ---- events: the device's and the proxy's own, handed to the users as the package hands its own ----

  const writeEvent = (tx: Tx, session: { id: string; owner: string }, kind: OutboxKind, key: string, body: Row) =>
    tx
      .insert(asReplicaOutbox)
      .values({
        sessionId: session.id,
        owner: session.owner,
        kind,
        payload: body,
        dedupeKey: `proxy:${key}`,
        state: 'ready',
        createdAt: iso(),
      })
      .onConflictDoNothing()
      .run();

  const toEvent = (row: ReplicaOutboxRow): SessionsEvent =>
    ({ ...row.payload, id: row.id, sessionId: row.sessionId, owner: row.owner, kind: row.kind }) as SessionsEvent;

  const firstOpen = (sessionId: string) =>
    db
      .select()
      .from(asReplicaOutbox)
      .where(and(eq(asReplicaOutbox.sessionId, sessionId), eq(asReplicaOutbox.state, 'ready')))
      .orderBy(asc(asReplicaOutbox.id))
      .limit(1)
      .get();

  const deliver = () => {
    if (closed) return;
    const firsts = new Map<string, ReplicaOutboxRow>();
    for (const row of db
      .select()
      .from(asReplicaOutbox)
      .where(eq(asReplicaOutbox.state, 'ready'))
      .orderBy(asc(asReplicaOutbox.id))
      .all())
      if (!firsts.has(row.sessionId)) firsts.set(row.sessionId, row);
    for (const first of firsts.values()) {
      let row: ReplicaOutboxRow | undefined = first;
      while (row && !closed) {
        const handler = handlers.get(row.owner) ?? handlers.get(ANY_OWNER);
        if (!handler) break;
        delivering = true;
        try {
          handler(toEvent(row));
        } catch (error) {
          log.warn('a sessions event handler failed', { sessionId: row.sessionId, id: row.id, error: String(error) });
          break;
        } finally {
          delivering = false;
        }
        const after = db
          .select({ state: asReplicaOutbox.state })
          .from(asReplicaOutbox)
          .where(eq(asReplicaOutbox.id, row.id))
          .get();
        if (after?.state === 'ready') break;
        row = firstOpen(row.sessionId);
      }
    }
  };
  const deliverSoon = () => {
    if (deliveryScheduled) return;
    deliveryScheduled = true;
    queueMicrotask(() => {
      deliveryScheduled = false;
      deliver();
    });
  };

  /** session: whether the session itself may have changed (SessionChange.session). */
  const notify = (sessionId: string, created: number[] = [], updated: number[] = [], session = true) => {
    if (closed) return;
    const row = replicaRow(db, sessionId);
    if (!row) return;
    const change: SessionChange = {
      sessionId,
      owner: row.owner,
      created: [...new Set(created)],
      updated: [...new Set(updated)].filter((id) => !created.includes(id)),
      session,
    };
    for (const listener of changeListeners) {
      try {
        listener(change);
      } catch (error) {
        log.warn('a sessions change listener failed', { sessionId, error: String(error) });
      }
    }
  };

  // A microtask runs after the synchronous transaction, even on rollback. A connection-local
  // token rolls back with its savepoint or any outer transaction. Command keys cannot prove
  // commit: a stop can amend an existing open, and a retry may reuse an input key immediately.
  db.run(sql`CREATE TEMP TABLE IF NOT EXISTS as_proxy_effects (id INTEGER PRIMARY KEY) WITHOUT ROWID`);
  const afterCommit = (tx: Tx, run: () => void) => {
    const id = ++nextEffect;
    tx.run(sql`INSERT INTO temp.as_proxy_effects (id) VALUES (${id})`);
    queueMicrotask(() => {
      if (closed) return;
      if (db.get(sql`DELETE FROM temp.as_proxy_effects WHERE id = ${id} RETURNING id`)) run();
    });
  };

  const soon = (tx: Tx, sessionId: string, updated: number[] = []) =>
    afterCommit(tx, () => {
      notify(sessionId, [], updated);
      pump(sessionId);
      deliverSoon();
    });

  // ---- the device's wait (D15, question 1「等待的交接」) ----

  /** A session's open or send could not go: its wait begins (its since never moves once set). */
  const noteUnsent = (tx: Tx, sessionId: string) => {
    const sync = syncRow(tx, sessionId);
    if (!sync || sync.offline || sync.lost) return;
    const waiting = commandsOf(tx, sessionId, ['pending', 'sent']).some((command) => CARRY_WAIT.has(command.kind));
    if (waiting) updateSync(tx, sessionId, { offline: { since: iso(), reported: false, waitSeq: null } });
  };

  /** The inputs a waiting names: the replica's queued ones and those not on the device yet. */
  const queuedInputs = (tx: Tx, row: SessionRow): string[] => [
    ...tx
      .select()
      .from(asReplicaItems)
      .where(
        and(
          eq(asReplicaItems.sessionId, row.id),
          eq(asReplicaItems.kind, 'user_message'),
          eq(asReplicaItems.delivery, 'queued'),
        ),
      )
      .orderBy(asc(asReplicaItems.ord))
      .all()
      .map((item) => inputIdOf(item as ItemRow)),
    ...notShown(tx, row.id).map((command) => command.key),
    // An answer not on the device yet may become an input there.
    ...commandsOf(tx, row.id, ['pending', 'sent'])
      .filter((command) => command.kind === 'answer' && !replicaItemOf(tx, row.id, command.key))
      .map((command) => command.key),
  ];

  /** tick: a wait that lasted longer than the grace is reported, once; never while a command is on its way. */
  const reportOffline = (now: Date): string[] => {
    const reported: string[] = [];
    db.transaction((tx) => {
      for (const sync of tx.select().from(asReplicaSync).where(isNotNull(asReplicaSync.offline)).all()) {
        const offline = sync.offline!;
                if (offline.reported || inFlight.has(sync.sessionId)) continue;
        const carried = commandsOf(tx, sync.sessionId, ['pending', 'sent']).some((command) =>
          CARRY_WAIT.has(command.kind),
        );
        if (!carried) {
          updateSync(tx, sync.sessionId, { offline: null });
          continue;
        }
        if (Date.parse(offline.since) + grace >= now.getTime()) continue;
        const row = replicaRow(tx, sync.sessionId);
        if (!row || !usableSync(row, sync)) continue;
        const waitSeq = sync.waitSeq - 1;
        writeEvent(tx, row, 'waiting', `wait:${waitSeq}`, {
          at: now.toISOString(),
          wait: 'device_offline',
          since: offline.since,
          inputs: queuedInputs(tx, row),
          waitSeq,
        });
        updateSync(tx, sync.sessionId, { waitSeq, offline: { ...offline, reported: true, waitSeq } });
        reported.push(sync.sessionId);
      }
    });
    return reported;
  };

  /** Clears the answered and failed commands of the sessions that ended more than 30 days ago. */
  const clearOld = (now: Date) => {
    const before = new Date(now.getTime() - COMMANDS_KEPT_MS).toISOString();
    const ended = db
      .select({ id: asReplicaSessions.id })
      .from(asReplicaSessions)
      .where(and(eq(asReplicaSessions.status, 'ended'), lt(asReplicaSessions.endedAt, before)));
    db.delete(asCommands)
      .where(and(inArray(asCommands.sessionId, ended), inArray(asCommands.state, ['done', 'failed'])))
      .run();
  };

  // ---- the commands (question 1) ----

  const ready = (deviceId: string) => synced.has(deviceId) && host.link.online(deviceId);

  /** The payload as it goes: an open, a send or an answer carries the wait the proxy reported (the device takes it over). */
  const outgoing = (tx: Tx, command: CommandRow): Row => {
    if (!CARRY_WAIT.has(command.kind)) return command.payload;
    const offline = syncRow(tx, command.sessionId)?.offline;
    if (!offline?.reported || offline.waitSeq === null) return command.payload;
    return { ...command.payload, wait: { since: offline.since, waitSeq: offline.waitSeq } };
  };

  /** Sends the session's next command, if its device takes commands now and none is on its way. */
  const pump = (sessionId: string, at = host.now().getTime()) => {
    if (closed || inFlight.has(sessionId)) return;
    const head = commandsOf(db, sessionId, ['pending', 'sent'])[0];
    if (!head) return;
    if (!ready(head.deviceId)) {
      db.transaction((tx) => noteUnsent(tx, sessionId));
      return;
    }
    const retry = retries.get(sessionId);
    if (retry && retry.at > at) return;
    const payload = db.transaction((tx) => {
      setCommand(tx, head.id, { state: 'sent', sentAt: head.sentAt ?? iso() });
      return outgoing(tx, head);
    });
    inFlight.set(sessionId, head.id);
    let answer: Promise<RunnerResult<JsonObject>>;
    try {
      answer = host.link.command(head.deviceId, `sessions.${head.kind}` as DeviceCommandName, payload as never);
    } catch (error) {
      answer = Promise.reject(error);
    }
    answer
      .catch(
        (error): RunnerResult<JsonObject> => ({
          ok: false,
          error: { code: 'internal_error', message: 'the command could not be sent', detail: String(error) },
        }),
      )
      .then((result) => answered(head, payload, result))
      .catch((error) => log.error('a command answer could not be handled', { sessionId, error: String(error) }));
  };

  const answered = (command: CommandRow, payload: Row, result: RunnerResult<JsonObject>) => {
    if (inFlight.get(command.sessionId) === command.id) inFlight.delete(command.sessionId);
    if (closed) return;
    const { sessionId } = command;
    const now = iso();
    let refused = false;
    const items: number[] = [];
    db.transaction((tx) => {
      const current = tx.select().from(asCommands).where(eq(asCommands.id, command.id)).get();
      // Settled meanwhile (the session was lost, the command cancelled): this answer is old.
      if (current?.state !== 'sent') return;
      // A forget answered, whatever the answer but not there: nothing is left of the session (I31).
      if (command.kind === 'forget' && !(!result.ok && NOT_THERE.has(result.error.code))) {
        tx.delete(asCommands).where(eq(asCommands.id, command.id)).run();
        retries.delete(sessionId);
        return;
      }
      if (result.ok) {
        setCommand(tx, command.id, { state: 'done', error: null });
        retries.delete(sessionId);
        if (CARRY_WAIT.has(command.kind)) {
          const offline = syncRow(tx, sessionId)?.offline;
          // The wait ends with the device: it took over a reported one (payload.wait) or none was reported.
          const carried = (payload.wait as { waitSeq?: number } | undefined)?.waitSeq;
          if (offline && (!offline.reported || carried === offline.waitSeq))
            updateSync(tx, sessionId, { offline: null });
        }
        return;
      }
      const error = result.error;
      if (NOT_THERE.has(error.code)) {
        setCommand(tx, command.id, { state: 'pending' });
        const delay = Math.min((retries.get(sessionId)?.delay ?? FIRST_RETRY_MS / 2) * 2, LAST_RETRY_MS);
        retries.set(sessionId, { at: host.now().getTime() + delay, delay });
        if (CARRY_WAIT.has(command.kind)) noteUnsent(tx, sessionId);
        return;
      }
      if (error.code === 'session_not_found') {
        markLost(tx, sessionId, now);
        // A session markLost leaves as it is (from before phase 5, lost already): the command fails all the same,
        // or the pump would send it again at once, without end (review rl-p6-rev3 B3).
        if (tx.select().from(asCommands).where(eq(asCommands.id, command.id)).get()?.state === 'sent')
          setCommand(tx, command.id, { state: 'failed', error: DEVICE_LOST });
        refused = true;
        return;
      }
      items.push(...refuse(tx, command, { code: error.code, message: error.message }, now));
      refused = true;
    });
    if (refused) notify(sessionId, [], items);
    deliverSoon();
    pump(sessionId);
  };

  /** The replica's item of the request an answer is about (its card shows the answer on its way). */
  const requestItemOf = (tx: Tx, command: CommandRow): number[] => {
    const requestId = command.payload.requestId as string | undefined;
    if ((command.kind !== 'answer' && command.kind !== 'cancel_request') || requestId === undefined) return [];
    const item = tx
      .select({ id: asReplicaItems.id })
      .from(asReplicaItems)
      .where(
        and(
          eq(asReplicaItems.sessionId, command.sessionId),
          eq(asReplicaItems.kind, 'request'),
          eq(asReplicaItems.requestId, requestId),
        ),
      )
      .get();
    return item ? [item.id] : [];
  };

  /**
   * A command the device refused (question 1「答复怎么归类」): it goes no more. The items to tell the screens of
   * come back: an answer's request (it has no input of its own to fail, issue-on-sessions.md「逻辑变动」6A).
   */
  const refuse = (tx: Tx, command: CommandRow, error: { code: string; message: string }, now: string): number[] => {
    setCommand(tx, command.id, { state: 'failed', error });
    log.warn('the device refused a sessions command', {
      sessionId: command.sessionId,
      kind: command.kind,
      code: error.code,
    });
    const row = replicaRow(tx, command.sessionId);
    if (!row) return [];
    if (command.kind === 'send') {
      writeEvent(tx, row, 'input_failed', `failed:${command.key}`, { at: now, input: command.key, error });
      updateSync(tx, command.sessionId, { offline: null });
      return [];
    }
    if (command.kind === 'cancel_request') return requestItemOf(tx, command);
    if (command.kind === 'answer') {
      updateSync(tx, command.sessionId, { offline: null });
      return requestItemOf(tx, command);
    }
    if (command.kind !== 'open') return [];
        // The start failed: the session is dead; what waited behind it never goes, its inputs fail with it.
    const behind = commandsOf(tx, command.sessionId, ['pending', 'sent']);
    for (const other of behind) setCommand(tx, other.id, { state: 'failed', error });
    const failed = behind.filter((other) => other.kind === 'send');
    writeEvent(tx, row, 'start_failed', `run:${row.runSeq}`, {
      at: now,
      runSeq: row.runSeq,
      error,
      failed: failed.map((other) => other.key),
    });
    updateReplica(
      tx,
      row.id,
      { ...ENDED_WORK, status: 'ended', endReason: 'failed', dead: true, error, endedAt: now },
      now,
    );
    // The device has nothing of it: what it may push of it later is not kept (review rl-p5-s8-rev B1).
    updateSync(tx, command.sessionId, { offline: null, lost: true, dead: true });
    return [];
  };

  /**
   * The device has no record of the session any more (question 7): the replica ends it, dead, and the proxy says
   * so as the package would (ended with the lost batch in lastEnd.handed, a recovery_failed with the inputs that
   * will not be handled). Its waiting commands fail; answered ones are gone over after the next sessions.synced.
   */
  const markLost = (tx: Tx, sessionId: string, now: string) => {
    const sync = syncRow(tx, sessionId);
    const row = replicaRow(tx, sessionId);
    if (!sync || !row || sync.lost || sync.origin === 'legacy') return;
    const waiting = commandsOf(tx, sessionId, ['pending', 'sent']);
    for (const command of waiting) setCommand(tx, command.id, { state: 'failed', error: DEVICE_LOST });
    updateSync(tx, sessionId, { lost: true, dead: true, offline: null });
    log.warn('the device lost its record of a session', { deviceId: sync.deviceId, sessionId });
    if (row.dead) return;
    const own = new Set(ownWords(row));
    const queued = tx
      .select()
      .from(asReplicaItems)
      .where(
        and(
          eq(asReplicaItems.sessionId, sessionId),
          eq(asReplicaItems.kind, 'user_message'),
          eq(asReplicaItems.delivery, 'queued'),
        ),
      )
      .orderBy(asc(asReplicaItems.ord))
      .all() as ItemRow[];
    const lastEnd = row.status === 'ended' ? row.lastEnd : endSnapshot(tx, row, 'lost', now, R);
    for (const item of queued) {
      const data =
        item.data.kind === 'user_message' ? { ...item.data, delivery: contractDelivery('failed') } : item.data;
      tx.update(asReplicaItems)
        .set({ delivery: 'failed', data, updatedAt: now })
        .where(and(eq(asReplicaItems.sessionId, sessionId), eq(asReplicaItems.id, item.id)))
        .run();
    }
    const inputs = [
      ...queued.filter((item) => !own.has(item.id)).map(inputIdOf),
      // An input on its way the replica has already is the replica's to tell (queued above, or handed: lastEnd).
      ...waiting
        .filter((command) => command.kind === 'send' && !replicaItemOf(tx, sessionId, command.key))
        .map((command) => command.key),
    ];
    if (row.status !== 'ended')
      writeEvent(tx, row, 'ended', `lost:ended`, {
        at: now,
        runSeq: row.runSeq,
        reason: 'lost',
        error: DEVICE_LOST,
        lastEnd,
      });
    const failure = { at: now, reason: 'start_failed' as const, retryable: false, error: DEVICE_LOST, inputs };
    writeEvent(tx, row, 'recovery_failed', `lost:recovery_failed`, {
      at: now,
      endRunSeq: row.runSeq,
      reason: failure.reason,
      retryable: false,
      error: DEVICE_LOST,
      inputs,
    });
    updateReplica(
      tx,
      sessionId,
      {
        ...ENDED_WORK,
        status: 'ended',
        endReason: row.status === 'ended' ? row.endReason : 'lost',
        endedAt: row.status === 'ended' ? row.endedAt : now,
        lastEnd,
        dead: true,
        error: DEVICE_LOST,
        recovering: null,
        usage: null,
        offline: null,
        recoveryFailed: failure,
      },
      now,
    );
  };

  /** An answer the replica shows: its request answered, or the input it became there. */
  const answerShown = (tx: Tx, command: CommandRow): boolean => {
    if (replicaItemOf(tx, command.sessionId, command.key)) return true;
    const [itemId] = requestItemOf(tx, command);
    if (itemId === undefined) return false;
    const item = tx
      .select({ data: asReplicaItems.data })
      .from(asReplicaItems)
      .where(and(eq(asReplicaItems.sessionId, command.sessionId), eq(asReplicaItems.id, itemId)))
      .get();
    if (command.kind === 'cancel_request') {
      const data = item?.data;
      return data?.kind === 'request' && (data.state !== 'pending' || data.cancelInputId === command.key);
    }
    return (item?.data as { state?: string } | undefined)?.state === 'answered';
  };

  /**
   * The commands answered and not seen in the replica yet (question 3「对账之后核对已经答复的命令」): asked when the
   * replica and the device's store agree (after sessions.synced, after a whole push of a store gone back in time).
   */
    const confirm = (tx: Tx, sessionId: string, now: string): boolean => {
    const answered = tx
      .select()
      .from(asCommands)
      .where(and(eq(asCommands.sessionId, sessionId), eq(asCommands.state, 'done'), eq(asCommands.confirmed, false)))
      .orderBy(asc(asCommands.id))
      .all();
        if (!answered.length) return false;
    let wrote = false;
    // The stops last: whether one is still the last word depends on the inputs after it, which may fail here.
    const order = [...answered.filter((command) => command.kind !== 'stop'), ...answered.filter((command) => command.kind === 'stop')];
    for (const command of order) {
      const sync = syncRow(tx, sessionId)!;
      const row = replicaRow(tx, sessionId);
      switch (command.kind) {
        case 'send':
          if (!replicaItemOf(tx, sessionId, command.key)) {
            const error = { code: 'lost_on_device', message: 'the device lost the input after it took it' };
                        setCommand(tx, command.id, { state: 'failed', error, confirmed: true });
            if (row) writeEvent(tx, row, 'input_failed', `failed:${command.key}`, { at: now, input: command.key, error });
            wrote = true;
            continue;
          }
          break;
        case 'open':
                    if (!sync.lost && sync.origin !== 'device') {
            markLost(tx, sessionId, now);
            wrote = true;
          }
          break;
        case 'stop':
                    // Ended is not stopped: a lost stop of a running session comes back as "ended, to recover" (R2B3).
          if (command.id === lastWord(tx, sessionId)?.id && row && usableSync(row, sync) && !row.stopRequested) {
            const commandId = host.newUuid();
            addCommand(tx, sessionId, command.deviceId, 'stop', commandId, { sessionId, commandId });
            wrote = true;
          }
          break;
        case 'cancel_request':
        case 'answer':
          // As a send (开工前要核对 26): the request answered, or the input it became, shows it got there.
          if (!answerShown(tx, command)) {
            const error = { code: 'lost_on_device', message: 'the device lost the answer after it took it' };
            setCommand(tx, command.id, { state: 'failed', error, confirmed: true });
            wrote = true;
            continue;
          }
          break;
        default:
          // interrupt, compact, release, configure, add_request: only marked (开工前要核对 26).
          break;
      }
            setCommand(tx, command.id, { confirmed: true });
    }
    return wrote;
  };

  // ---- the frames of the device ----

  const cursorOf = (sync: ReplicaSyncRow) => ({
    replicaSeq: sync.replicaSeq,
    seenSeq: Math.max(sync.replicaSeq, sync.partialSeq ?? 0),
    eventId: sync.eventId,
  });
  const knows = (sync: ReplicaSyncRow | undefined): sync is ReplicaSyncRow =>
    sync !== undefined && !sync.lost && sync.origin !== 'legacy';

  /** The session's sync row, if the session is this device's; another device's is a protocol error (D28). */
  const ownSync = (deviceId: string, sessionId: string): ReplicaSyncRow | undefined => {
    const sync = syncRow(db, sessionId);
    if (sync && sync.deviceId !== deviceId)
      throw new ReplicaRejected(deviceId, sessionId, 'a frame about a session of another device');
    return sync;
  };

  const checkRows = (deviceId: string, frame: SessionsReplicaMessage, owner: string) => {
    const reject = (problem: string) => {
      log.warn('a replica frame does not fit', { deviceId, sessionId: frame.sessionId, problem });
      throw new ReplicaRejected(deviceId, frame.sessionId, `a replica frame does not fit: ${problem}`);
    };
    if (!frame.full && frame.seq < frame.base) reject(`seq ${frame.seq} is before base ${frame.base}`);
    let previous = frame.full ? (frame.after ?? 0) : -Infinity;
    for (const item of frame.items) {
      const problem = itemRowProblem(item);
      if (problem) reject(`item ${item.id}: ${problem}`);
      if (item.sessionId !== frame.sessionId) reject(`item ${item.id} is of another session`);
      // A whole push goes in the order of the items, after the frame before (replace relies on it).
      if (frame.full && (item.id as number) <= previous) reject(`item ${item.id} is out of order (after ${previous})`);
      previous = item.id as number;
    }
    if (!frame.last) return;
    for (const report of frame.reports) {
      const problem = reportProblem(report);
      if (problem) reject(`a report: ${problem}`);
    }
    const problem = sessionRowProblem(frame.session);
    if (problem) reject(`the session: ${problem}`);
    if (frame.session.id !== frame.sessionId) reject('the session row is another one');
    if (frame.session.deviceId !== deviceId) reject('the session row is of another device');
    if (frame.session.owner !== owner) reject('the session row has another owner');
  };

  /** Writes an item over the one with its number; whether it was new, changed or the same. */
  const put = (tx: Tx, sessionId: string, item: Row): 'created' | 'updated' | 'same' => {
    const old = tx
      .select()
      .from(asReplicaItems)
      .where(and(eq(asReplicaItems.sessionId, sessionId), eq(asReplicaItems.id, item.id as number)))
      .get() as Row | undefined;
    if (sameRow(old, item)) return 'same';
    if (old)
      tx.delete(asReplicaItems)
        .where(and(eq(asReplicaItems.sessionId, sessionId), eq(asReplicaItems.id, item.id as number)))
        .run();
    tx.insert(asReplicaItems)
      .values(item as never)
      .run();
    return old ? 'updated' : 'created';
  };

  /**
   * The item of a partial frame whose ord or input another item of the replica holds (KI-152): the frame is laid on
   * another history of the session. Both sides went back in time to commits of two histories with the same change
   * numbers; a device going on from its own history cannot have it. Only the rows the frame changes are left out:
   * the unchanged ones are the device's as they are.
   */
  const clashOf = (tx: Tx, sessionId: string, changed: Row[]): { itemId: number; with: number } | undefined => {
    const ords = changed.flatMap((item) => (item.ord == null ? [] : [item.ord as number]));
    const inputs = changed.flatMap((item) => (item.inputUuid == null ? [] : [item.inputUuid as string]));
    if (!ords.length && !inputs.length) return undefined;
    const other = tx
      .select({ id: asReplicaItems.id, ord: asReplicaItems.ord, inputUuid: asReplicaItems.inputUuid })
      .from(asReplicaItems)
      .where(
        and(
          eq(asReplicaItems.sessionId, sessionId),
          notInArray(
            asReplicaItems.id,
            changed.map((item) => item.id as number),
          ),
          or(
            ...(ords.length ? [inArray(asReplicaItems.ord, ords)] : []),
            ...(inputs.length ? [inArray(asReplicaItems.inputUuid, inputs)] : []),
          ),
        ),
      )
      .get();
    if (!other) return undefined;
    const item = changed.find(
      (item) =>
        (item.ord != null && item.ord === other.ord) || (item.inputUuid != null && item.inputUuid === other.inputUuid),
    )!;
    return { itemId: item.id as number, with: other.id };
  };

  /**
   * The rows of a partial frame: the changed ones go in place of theirs, all old ones out first (no unique index of
   * the replica sees an old row and a new one at once).
   */
  const putChanged = (tx: Tx, sessionId: string, changed: Row[], old: Set<number>, out: Changed) => {
    const ids = changed.map((item) => item.id as number);
    if (!ids.length) return;
    tx.delete(asReplicaItems)
      .where(and(eq(asReplicaItems.sessionId, sessionId), inArray(asReplicaItems.id, ids)))
      .run();
    for (const item of changed) {
      tx.insert(asReplicaItems)
        .values(item as never)
        .run();
      out[old.has(item.id as number) ? 'updated' : 'created'].push(item.id as number);
    }
  };

  /** The items of a partial frame that are not in the replica as they are, and which of them were there. */
  const changedOf = (tx: Tx, sessionId: string, items: Row[]): { changed: Row[]; old: Set<number> } => {
    const ids = items.map((item) => item.id as number);
    const rows = ids.length
      ? (tx
          .select()
          .from(asReplicaItems)
          .where(and(eq(asReplicaItems.sessionId, sessionId), inArray(asReplicaItems.id, ids)))
          .all() as Row[])
      : [];
    const old = new Map(rows.map((row) => [row.id as number, row]));
    return { changed: items.filter((item) => !sameRow(old.get(item.id as number), item)), old: new Set(old.keys()) };
  };

  /**
   * A frame of a whole push (question 3「整条重推怎么落」): the range after `after` up to its last item becomes the
   * frame. Old rows with the same ord or input as a new or changed one, later ones or in the range, go first.
   */
  const replace = (tx: Tx, sessionId: string, after: number, items: Row[], last: boolean, out: Changed) => {
    const upTo = (items.at(-1)?.id as number | undefined) ?? after;
    const old = new Map(
      (
        tx
          .select()
          .from(asReplicaItems)
          .where(
            and(eq(asReplicaItems.sessionId, sessionId), gt(asReplicaItems.id, after), lte(asReplicaItems.id, upTo)),
          )
          .all() as Row[]
      ).map((row) => [row.id as number, row]),
    );
    const changed = items.filter((item) => !sameRow(old.get(item.id as number), item));
    const kept = new Set(items.map((item) => item.id as number));
    for (const id of old.keys())
      if (!kept.has(id))
        tx.delete(asReplicaItems)
          .where(and(eq(asReplicaItems.sessionId, sessionId), eq(asReplicaItems.id, id)))
          .run();
    for (const item of changed) {
      const same = [
        ...(item.ord != null ? [eq(asReplicaItems.ord, item.ord as number)] : []),
        ...(item.inputUuid != null ? [eq(asReplicaItems.inputUuid, item.inputUuid as string)] : []),
      ];
      if (same.length)
        tx.delete(asReplicaItems)
          .where(
            and(
              eq(asReplicaItems.sessionId, sessionId),
              gt(asReplicaItems.id, after),
              ne(asReplicaItems.id, item.id as number),
              or(...same),
            ),
          )
          .run();
    }
    for (const item of changed) {
      // An old row of the same number may have gone above (it swapped places with another): still an update.
      if (put(tx, sessionId, item) !== 'same') out[old.has(item.id as number) ? 'updated' : 'created'].push(item.id as number);
    }
    if (last)
      tx.delete(asReplicaItems)
        .where(and(eq(asReplicaItems.sessionId, sessionId), gt(asReplicaItems.id, upTo)))
        .run();
  };

  interface Changed {
    created: number[];
    updated: number[];
  }

  /**
   * After a whole push the replica is the device's as it is now: a policy the server asked for and the device no
   * longer has (its store went back, the configure long cleared, I34) is asked for again, whole.
   */
  const checkPolicy = (tx: Tx, sessionId: string) => {
    const sync = syncRow(tx, sessionId);
    const row = replicaRow(tx, sessionId);
    if (!sync?.policy || !row || row.dead || sync.dead) return;
    if (policyKey(row.policy, row.autoInput) === policyKey(sync.policy, sync.policy.autoInput)) return;
    if (commandsOf(tx, sessionId, ['pending', 'sent']).some((command) => command.kind === 'configure')) return;
    const commandId = host.newUuid();
    addCommand(tx, sessionId, sync.deviceId, 'configure', commandId, { sessionId, commandId, policy: sync.policy });
  };

  const onReplica = (deviceId: string, frame: SessionsReplicaMessage) => {
    const { sessionId } = frame;
    const sync = ownSync(deviceId, sessionId);
    const reply = (extra: { unknown?: true; stale?: ReturnType<typeof cursorOf> } = {}) => {
      // Only a batch's last frame is answered: a session has one answer coming at most (s6 decision 1).
      if (frame.last) host.link.send(deviceId, { kind: 'sessions.replica.ack', sessionId, seq: frame.seq, ...extra });
    };
    if (!knows(sync)) return reply({ unknown: true });
    const owner = replicaRow(db, sessionId)?.owner;
    if (owner === undefined) throw new ReplicaRejected(deviceId, sessionId, 'a known session has no replica row');
    checkRows(deviceId, frame, owner);
    if (!frame.full && frame.base !== sync.replicaSeq) return reply({ stale: cursorOf(sync) });
    const out: Changed = { created: [], updated: [] };
    const balances: CredentialBalanceChange[] = [];
    const now = iso();
    let lost = false;
    // A whole push also goes over the commands, and the first frame makes the session the device's: both may show.
    let shows = frame.full === true || sync.origin !== 'device';
    db.transaction((tx) => {
      const items = frame.items as Row[];
      if (frame.full) replace(tx, sessionId, frame.after ?? 0, items, frame.last, out);
      else {
        const { changed, old } = changedOf(tx, sessionId, items);
        const clash = clashOf(tx, sessionId, changed);
        if (clash) {
          // KI-152: only this session is lost (read-only, as a dead one); the frame is not written, the device is
          // told the server does not know the session (it stops and detaches it, D25).
          log.warn('a replica frame is laid on another history of the session (both sides went back in time): it is lost', {
            deviceId,
            sessionId,
            base: frame.base,
            seq: frame.seq,
            itemId: clash.itemId,
            clashesWith: clash.with,
          });
          markLost(tx, sessionId, now);
          lost = true;
          return;
        }
        putChanged(tx, sessionId, changed, old, out);
      }
      if (!frame.last) {
        updateSync(tx, sessionId, { partialSeq: Math.max(syncRow(tx, sessionId)!.partialSeq ?? 0, frame.seq) });
        return;
      }
      const session = frame.session as Row;
      const old = replicaRow(tx, sessionId) as Row | undefined;
      shows ||= !sameRow(old, session, COUNTERS);
      if (!sameRow(old, session)) {
        tx.delete(asReplicaSessions).where(eq(asReplicaSessions.id, sessionId)).run();
        tx.insert(asReplicaSessions)
          .values(session as never)
          .run();
      }
      const agent = session.agent as AgentId;
      for (const report of frame.reports) {
        if (report.kind === 'quota') {
          const { seq, ts, observations } = report.payload as {
            seq: number;
            ts: string;
            observations: QuotaObservation[];
          };
          host.recordQuota(tx, deviceId, agent, { sessionId, seq, ts }, observations);
        } else if (sync.provider === 'api' && sync.credentialUserId !== null)
          // A balance is of the user the server recorded, and only of a session on the API (D28; review S2).
          balances.push({ ...(report.payload as unknown as CredentialBalanceChange), userId: sync.credentialUserId });
      }
      updateSync(tx, sessionId, {
        replicaSeq: frame.seq,
        partialSeq: null,
        origin: 'device',
        ...(session.dead === true ? { dead: true } : {}),
        ...(frame.full ? { eventId: frame.eventId ?? 0 } : {}),
      });
      // The row shows the stops answered so far: they are seen (they are not gone over again but after a store
      // that went back). A stop answered and not seen yet would be put in line again after the server's database
      // went back to before it was seen (review rl-p5-s8-rev B3).
      if (session.stopRequested === true)
        tx.update(asCommands)
          .set({ confirmed: true })
          .where(and(eq(asCommands.sessionId, sessionId), eq(asCommands.kind, 'stop'), eq(asCommands.state, 'done')))
          .run();
      if (frame.full) {
        // The session pushed whole: the replica is the device's as it is now. What the device answered may be
        // gone from it. Its store went back (rolledBack): every answered command is gone over again. The server's
        // database went back, to a commit whose marks say confirmed against a replica the device no longer has:
        // the inputs and the open are gone over again, not the stops: a stop the session got over since (an input
        // brought it back) is not the one the user wants now (question 3's table; review rl-p5-s8-rev B3).
        tx.update(asCommands)
          .set({ confirmed: false })
          .where(
            and(
              eq(asCommands.sessionId, sessionId),
              eq(asCommands.state, 'done'),
              frame.rolledBack
                ? undefined
                : inArray(asCommands.kind, ['open', 'send', 'answer', 'cancel_request', 'add_request']),
            ),
          )
          .run();
        confirm(tx, sessionId, now);
        checkPolicy(tx, sessionId);
      }
    });
    if (lost) {
      reply({ unknown: true });
      notify(sessionId);
      deliverSoon();
      return;
    }
    for (const change of balances) host.credentialBalance?.(change, sessionId);
    reply();
    // What a session is doing is read from its items too (the inputs not handled, the requests).
    notify(sessionId, out.created, out.updated, shows || out.created.length > 0 || out.updated.length > 0);
    deliverSoon();
    pump(sessionId);
  };

  const onEventFrame = (deviceId: string, frame: SessionsEventMessage) => {
    const { sessionId } = frame;
    const sync = ownSync(deviceId, sessionId);
    if (!knows(sync)) {
      host.link.send(deviceId, { kind: 'sessions.event.ack', sessionId, id: frame.id, unknown: true });
      return;
    }
    // The invariant of question 2: an event handed to the users has a replica at least as new as it.
    if (frame.replicaSeq > sync.replicaSeq)
      throw new ReplicaRejected(
        deviceId,
        sessionId,
        `an event ahead of the replica (${frame.replicaSeq} > ${sync.replicaSeq})`,
      );
    if (!OUTBOX_KINDS.has(frame.event as OutboxKind))
      throw new ReplicaRejected(deviceId, sessionId, `an event of an unknown kind ${frame.event}`);
    const owner = replicaRow(db, sessionId)?.owner;
    if (frame.owner !== owner) throw new ReplicaRejected(deviceId, sessionId, 'an event of another owner');
    db.transaction((tx) => {
      tx.insert(asReplicaOutbox)
        .values({
          sessionId,
          owner,
          kind: frame.event as OutboxKind,
          payload: frame.payload,
          dedupeKey: `dev:${frame.uid}`,
          state: 'ready',
          createdAt: frame.at,
        })
        .onConflictDoNothing()
        .run();
      updateSync(tx, sessionId, { eventId: frame.id });
    });
    host.link.send(deviceId, { kind: 'sessions.event.ack', sessionId, id: frame.id });
    deliverSoon();
  };

  const sessionsOn = (tx: Tx, deviceId: string): ReplicaSyncRow[] =>
    tx.select().from(asReplicaSync).where(eq(asReplicaSync.deviceId, deviceId)).all();

  const waitingOn = (tx: Tx, deviceId: string) =>
    tx
      .selectDistinct({ sessionId: asCommands.sessionId })
      .from(asCommands)
      .where(and(eq(asCommands.deviceId, deviceId), inArray(asCommands.state, ['pending', 'sent'])))
      .all()
      .map((row) => row.sessionId);

  // Keep the predicates literal, as in the two partial indexes in schema.ts.
  const welcomeSync = (tx: Tx, deviceId: string, hello: Hello['sync']) => {
    const r = asReplicaSessions;
    const open = new Set(waitingOn(tx, deviceId));
    for (const { id } of tx
      .select({ id: r.id })
      .from(r)
      .where(
        and(
          eq(r.deviceId, deviceId),
          sql`(${r.status} <> 'ended' OR ${r.recovering} IS NOT NULL OR ${r.usage} IS NOT NULL)`,
        ),
      )
      .orderBy(r.id) // Prefer the partial (device_id, id) index over (device_id, status).
      .all())
      open.add(id);
    // Preserve the device's order, then the server's. Missing replica rows and partial
    // batches need reconciliation even when neither side lists the session as running.
    const ids = new Set(hello.map((entry) => entry.sessionId));
    const known = new Map<string, ReplicaSyncRow>();
    for (const { own, replica } of tx
      .select({ own: asReplicaSync, replica: r.id })
      .from(asReplicaSync)
      .leftJoin(r, eq(asReplicaSync.sessionId, r.id))
      .where(eq(asReplicaSync.deviceId, deviceId))
      .all()) {
      if (!knows(own)) continue;
      known.set(own.sessionId, own);
      if (replica === null || own.partialSeq !== null || open.has(own.sessionId)) ids.add(own.sessionId);
    }
    return [...ids].map((sessionId) => {
      const own = known.get(sessionId);
      return own
        ? { sessionId, known: true, ...cursorOf(own) }
        : { sessionId, known: false, replicaSeq: 0, seenSeq: 0, eventId: 0 };
    });
  };

  const onSynced = (deviceId: string, missing: string[]) => {
    const now = iso();
    const touched = new Set<string>();
    db.transaction((tx) => {
      for (const sessionId of missing) {
        const sync = syncRow(tx, sessionId);
        if (!sync || sync.deviceId !== deviceId || !knows(sync)) continue;
        const open = commandOf(tx, sessionId, sessionId);
        // Only the open has not got there yet: it goes now.
        if (open?.kind === 'open' && (open.state === 'pending' || open.state === 'sent')) continue;
        markLost(tx, sessionId, now);
        touched.add(sessionId);
      }
      const c = asCommands;
      for (const { sessionId } of tx
        .selectDistinct({ sessionId: c.sessionId })
        .from(c)
        .innerJoin(asReplicaSync, eq(asReplicaSync.sessionId, c.sessionId))
        .where(
          and(
            eq(c.deviceId, deviceId),
            eq(asReplicaSync.deviceId, deviceId),
            sql`${c.state} = 'done' AND ${c.confirmed} = 0`,
          ),
        )
        .all())
        if (confirm(tx, sessionId, now)) touched.add(sessionId);
      // Its replaying is over now, which no frame says: told while it lasted, the screens show the session unseen.
      for (const { id } of tx
        .select({ id: asReplicaSessions.id })
        .from(asReplicaSessions)
        .where(and(eq(asReplicaSessions.deviceId, deviceId), ne(asReplicaSessions.status, 'ended')))
        .all())
        touched.add(id);
    });
    synced.add(deviceId);
    // A forget's command has no sync row left: the commands' sessions are gone over too (开工前要核对 28).
    const waiting = waitingOn(db, deviceId);
    if (retries.size) {
      for (const { sessionId } of db
        .select({ sessionId: asReplicaSync.sessionId })
        .from(asReplicaSync)
        .where(eq(asReplicaSync.deviceId, deviceId))
        .all())
        retries.delete(sessionId);
      for (const id of waiting) retries.delete(id);
    }
    for (const id of touched) notify(id);
    deliverSoon();
    for (const id of waiting) pump(id);
    // The host's business: a failure there must not fail the frame, which drops the whole device (审阅组 7 S1).
    try {
      host.onSynced?.(deviceId);
    } catch (error) {
      log.warn('the host failed on sessions.synced', { deviceId, error: String(error) });
    }
  };

  const onClaudeApi = (deviceId: string, requestId: string, sessionId: string) => {
    const sync = syncRow(db, sessionId);
    const row = replicaRow(db, sessionId);
    const allowed =
      sync !== undefined &&
      sync.deviceId === deviceId &&
      sync.provider === 'api' &&
      !sync.lost &&
      !sync.dead &&
      sync.origin !== 'legacy' &&
      row !== undefined &&
      !row.dead;
    if (!allowed) {
      log.warn('a Claude API key was asked for a session it is not given for', { deviceId, sessionId });
      host.link.send(deviceId, {
        kind: 'sessions.claude_api',
        requestId,
        error: { code: 'not_allowed', message: 'this session does not get a Claude API key from this device' },
      });
      return;
    }
    const outcome: ClaudeApiAuthOutcome = host.resolveClaudeApi?.(deviceId, sync.credentialUserId, sessionId) ?? {
      ok: false,
      error: { code: 'capability_unavailable', message: 'this server gives no Claude API key' },
    };
    host.link.send(
      deviceId,
      outcome.ok
        ? { kind: 'sessions.claude_api', requestId, claudeAuth: outcome.claudeAuth, version: outcome.version }
        : { kind: 'sessions.claude_api', requestId, error: outcome.error },
    );
  };

  // ---- the reads (D27) ----

  /** Of these sessions, those whose last word is a stop (or an open carrying one) the replica may not show yet. */
  const stopping = (tx: Tx, sessionIds: string[]): Set<string> => {
    const last = tx
      .select({ id: max(asCommands.id) })
      .from(asCommands)
      .where(and(among(asCommands.sessionId, sessionIds), WORD))
      .groupBy(asCommands.sessionId);
    const rows = tx
      .select({ id: asCommands.sessionId })
      .from(asCommands)
      .where(
        and(
          inArray(asCommands.id, last),
          not(and(eq(asCommands.state, 'done'), eq(asCommands.confirmed, true))!),
          or(
            eq(asCommands.kind, 'stop'),
            and(eq(asCommands.kind, 'open'), sql`json_type(${asCommands.payload}, '$.stop') = 'true'`),
          ),
        ),
      )
      .all();
    return new Set(rows.map((row) => row.id));
  };

  /** When the first send the device has not shown yet was asked for, of those of these sessions that have one. */
  const firstNotShown = (tx: Tx, sessionIds: string[]): Map<string, string> =>
    new Map(
      tx
        .select({ id: asCommands.sessionId, at: min(asCommands.createdAt) })
        .from(asCommands)
        .where(and(among(asCommands.sessionId, sessionIds), sendNotShown(tx)))
        .groupBy(asCommands.sessionId)
        .all()
        .map((row) => [row.id, row.at!]),
    );

  /**
   * The device is connected and has not said sessions.synced on this connection (clocks-and-recovery.md S1): the
   * replica may still be the one from before it went away. Away, it is not: blocked says so.
   */
  const replaying = (deviceId: string) => host.link.online(deviceId) && !synced.has(deviceId);

  /** Whether the replica has all these sessions did, as far as the server can know. */
  const wholeRecords = (tx: Tx, sessionIds: readonly string[]): boolean => {
    const syncs = tx.select().from(asReplicaSync).where(among(asReplicaSync.sessionId, sessionIds)).all();
    return (
      syncs.length === new Set(sessionIds).size &&
      syncs.every((sync) => sync.origin === 'device' && !sync.lost && sync.partialSeq === null && !replaying(sync.deviceId))
    );
  };

  const facts = new Map<string, Fact>();
  const used = new WeakMap<Fact, number>();
  type Fact = {
    row: SessionRow;
    state: SessionState;
    sync: ReplicaSyncRow | undefined;
    stopping: boolean;
    earliest: string | undefined;
  };
  const rules = [
    ...rowRules('as_replica_sessions', 'id', 'asReplicaSessions'),
    ...rowRules('as_replica_sync', 'session_id', 'asReplicaSync'),
    ...rowRules('as_commands', 'session_id', 'asCommands'),
    ...rowRules(
      'as_replica_items',
      'session_id',
      'asReplicaItems',
      (r) => `${r}.kind IN ('user_message','request') OR ${r}.input_uuid IS NOT NULL`,
    ),
  ];
  host.writes?.watch(
    rules,
    (_, id) => facts.delete(id),
    () => facts.clear(),
  );

  function readFacts(tx: Tx, sessionIds: readonly string[]) {
    const rows = readSessions(tx, R, sessionIds);
    const result = new Map<string, Fact>();
    if (!rows.length) return result;
    const ids = rows.map((row) => row.id);
    const states = toStates(tx, R, rows, () => false);
    const syncs = new Map(
      tx
        .select()
        .from(asReplicaSync)
        .where(among(asReplicaSync.sessionId, ids))
        .all()
        .map((sync) => [sync.sessionId, sync]),
    );
    const stops = stopping(tx, ids);
    const unshown = firstNotShown(tx, ids);
    for (const row of rows)
      result.set(row.id, {
        row,
        state: states.get(row.id)!,
        sync: syncs.get(row.id),
        stopping: stops.has(row.id),
        earliest: unshown.get(row.id),
      });
    return result;
  }

  function currentFacts(tx: Tx, ids: readonly string[]) {
    const { writes, checkKept } = host;
    if (tx !== db || !writes?.settled()) return readFacts(tx, ids);
    const missing = ids.filter((id) => !facts.has(id));
    const fresh = checkKept
      ? writes.check('states', ['asReplicaSessions', 'asReplicaSync', 'asCommands', 'asReplicaItems'], () =>
          readFacts(tx, ids),
        )
      : missing.length
        ? readFacts(tx, missing)
        : undefined;
    if (fresh)
      for (const id of missing) {
        const fact = fresh.get(id);
        if (fact) facts.set(id, checkKept ? freezeRead(fact) : fact);
      }
    const found = new Map<string, Fact>();
    const now = host.now().getTime();
    for (const id of ids) {
      const fact = facts.get(id);
      if (checkKept && JSON.stringify(fact) !== JSON.stringify(fresh!.get(id))) throw new Error('stale session ' + id);
      if (fact) {
        used.set(fact, now);
        found.set(id, fact);
      }
    }
    // Bound retained launch data even if a long-lived server sees many unrelated sessions.
    while (facts.size > 2048) facts.delete(facts.keys().next().value!);
    return found;
  }

  const statesOf = (tx: Tx, sessionIds: readonly string[]): Map<string, SessionState> => {
    const states = new Map<string, SessionState>();
    for (const [id, fact] of currentFacts(tx, sessionIds)) {
      const state = { ...fact.state, replaying: replaying(fact.row.deviceId) };
      withCommands(state, fact.row, fact);
      states.set(id, state);
    }
    return states;
  };

  /** The replica's state with what only the server knows; earliest: when its first send not shown was asked for. */
  const withCommands = (
    state: SessionState,
    row: SessionRow,
    known: { sync: ReplicaSyncRow | undefined; stopping: boolean; earliest: string | undefined },
  ): void => {
    const { sync, earliest } = known;
    if (known.stopping) state.stopRequested = true;
    // dead only rises: a row the device pushes alive again (its store went back) does not bring it back, nor does
    // the replica of a session the device lost or one from before (review rl-p6-rev3 B3).
    if (!usableSync(row, sync)) state.dead = true;
    if (earliest !== undefined && row.status !== 'ended') {
      // As the package's send marks the session busy at once (refreshBusy); an ended one it only marks recovering.
      if (state.busySince === null) state.quietSince = null;
      state.busySince = state.busySince !== null && state.busySince < earliest ? state.busySince : earliest;
      state.working = true;
      state.interruptible = interruptOutcome(row, true) === 'turn';
    } else if (earliest !== undefined && !state.dead) state.recovering = true;
    if (!state.wait && sync?.offline?.reported)
      state.wait = {
        kind: 'device_offline',
        since: sync.offline.since,
        until: null,
        manual: false,
        manualReason: null,
      };
  };

  const inputOf = (tx: Tx, sessionId: string, inputId: string): InputState | undefined => {
    const shown = readInput(tx, R, sessionId, inputId);
    if (shown) return shown;
    const command = commandOf(tx, sessionId, inputId);
    if (command?.kind !== 'send') return undefined;
    return {
      inputId,
      item: null,
      delivery: command.state === 'failed' ? 'failed' : 'queued',
      sentAt: null,
      turn: null,
      inferred: false,
      unattributed: false,
      origin: (command.payload.origin as string | undefined) ?? null,
    };
  };

  /** The replica's item first; an input the device has not made an item of is only in its send command (D27). */
  const inputTextOf = (tx: Tx, sessionId: string, inputId: string): string | undefined => {
    const shown = readInputText(tx, R, sessionId, inputId);
    if (shown !== undefined) return shown;
    const command = commandOf(tx, sessionId, inputId);
    return command?.kind === 'send' ? (command.payload.text as string) : undefined;
  };

  const blockedOf = (deviceId: string, agent: AgentId): Blocked => {
    if (!host.link.online(deviceId)) return 'device_offline';
    if (agent === 'claude' && host.claudeBlocked(deviceId)) return 'claude_halted';
    return null;
  };

  const existing = (tx: Tx, sessionId: string): SessionRow => {
    const row = replicaRow(tx, sessionId);
    if (!row) throw new SessionsError('not_found', `no session ${sessionId}`);
    return row;
  };

  /**
   * A session no command can reach (issue-on-sessions.md 问题 3): dead (the device lost it, refused its open, or
   * said so), or from before the sessions ran on the devices. The new commands stop at the entry: those that bring
   * the session back as send does throw session_dead, the others as stop do nothing. Nothing goes in as_commands.
   */
  const usable = (tx: Tx, sessionId: string): { row: SessionRow; sync: ReplicaSyncRow } | undefined => {
    const row = existing(tx, sessionId);
    const sync = syncRow(tx, sessionId);
    return usableSync(row, sync) ? { row, sync: sync! } : undefined;
  };
  const dead = (sessionId: string) =>
    new SessionsError('session_dead', `session ${sessionId} cannot be used any more`);

  /** A command's outcome as the server reads it. */
  const outcomeOf = (command: CommandRow): CommandOutcome => ({
    key: command.key,
    kind: command.kind,
    state: command.state === 'done' ? 'done' : command.state === 'failed' ? 'failed' : 'waiting',
    error: command.error ?? null,
    createdAt: command.createdAt,
  });

  return {
    open(tx, options) {
      if (options.id !== undefined && replicaRow(tx, options.id)) return options.id;
      const id = options.id ?? host.newId();
      const values = openRow(options, id, iso());
      tx.insert(asReplicaSessions).values(values).run();
      tx.insert(asReplicaSync)
        .values({
          sessionId: id,
          deviceId: options.deviceId,
          provider: values.provider ?? null,
          credentialUserId: values.claudeCredentialUserId ?? null,
          origin: 'pending',
          policy: wantedOf(values),
        })
        .run();
      addCommand(tx, id, options.deviceId, 'open', id, {
        sessionId: id,
        options: wireOptions(options),
        credential: credentialOf(host.secret, id),
        // The command line's credential, for the sessions that use it (review rl-p6-rev3 B1).
        ...(values.launch.cliEnv ? { cliCredential: cliCredentialOf(host.secret, id) } : {}),
      });
      soon(tx, id);
      return id;
    },

    send(tx, sessionId, text, options = {}) {
      const row = existing(tx, sessionId);
      if (options.inputId !== undefined) {
        if (commandOf(tx, sessionId, options.inputId) || replicaItemOf(tx, sessionId, options.inputId))
          return options.inputId;
      }
      // As the new commands: a session no command can reach (review rl-p6-rev3 B3).
      const live = usable(tx, sessionId);
      if (!live) throw dead(sessionId);
      const inputId = options.inputId ?? host.newUuid();
      addCommand(tx, sessionId, live.sync.deviceId, 'send', inputId, {
        sessionId,
        inputId,
        text,
        ...(options.origin !== undefined ? { origin: options.origin } : {}),
        ...(options.images !== undefined ? { images: options.images } : {}),
        ...(options.fresh !== undefined ? { fresh: options.fresh } : {}),
        ...(options.edited !== undefined ? { edited: options.edited } : {}),
      });
      soon(tx, sessionId);
      return inputId;
    },

    replaceInput(tx, sessionId, inputId, text) {
      const command = commandOf(tx, sessionId, inputId);
      // Sent once, the device may have it whatever its answer was.
      if (command?.kind !== 'send' || command.state !== 'pending' || command.sentAt !== null) return false;
      setCommand(tx, command.id, { payload: { ...command.payload, text } });
      return true;
    },

    cancelRequest(tx, sessionId, requestId, { inputId, native }) {
      existing(tx, sessionId);
      if (commandOf(tx, sessionId, inputId)) return inputId;
      const live = usable(tx, sessionId);
      if (!live) throw dead(sessionId);
      addCommand(tx, sessionId, live.sync.deviceId, 'cancel_request', inputId, {
        sessionId,
        requestId,
        inputId,
        native,
      });
      soon(tx, sessionId);
      return inputId;
    },

    answer(tx, sessionId, requestId, reply: RequestReply) {
      existing(tx, sessionId);
      // As send: the same answer again changes nothing.
      if (commandOf(tx, sessionId, reply.inputId) || replicaItemOf(tx, sessionId, reply.inputId)) return reply.inputId;
      const live = usable(tx, sessionId);
      if (!live) throw dead(sessionId);
      addCommand(tx, sessionId, live.sync.deviceId, 'answer', reply.inputId, {
        sessionId,
        requestId,
        inputId: reply.inputId,
        native: reply.native,
        message: reply.message,
        submission: reply.submission,
      });
      soon(tx, sessionId);
      return reply.inputId;
    },

    addRequest(tx, sessionId, request: { requestId: string; request: RequestBody }) {
      existing(tx, sessionId);
      const key = `request:${request.requestId}`;
      if (commandOf(tx, sessionId, key)) return;
      const live = usable(tx, sessionId);
      if (!live) throw dead(sessionId);
      addCommand(tx, sessionId, live.sync.deviceId, 'add_request', key, {
        sessionId,
        requestId: request.requestId,
        request: request.request as unknown as Row,
      });
      soon(tx, sessionId);
    },

    compact(tx, sessionId) {
      const live = usable(tx, sessionId);
      if (!live) throw dead(sessionId);
      const commandId = host.newUuid();
      addCommand(tx, sessionId, live.sync.deviceId, 'compact', commandId, { sessionId, commandId });
      soon(tx, sessionId);
    },

    release(tx, sessionId) {
      const live = usable(tx, sessionId);
      if (!live) return;
      const commandId = host.newUuid();
      addCommand(tx, sessionId, live.sync.deviceId, 'release', commandId, { sessionId, commandId });
      soon(tx, sessionId);
    },

    configure(tx, sessionId, patch: ConfigurePatch) {
      const live = usable(tx, sessionId);
      if (!live) return;
      const { quota, requests, ...policy } = patch;
      // What the server asks for, whole, for the check after a whole push (I34).
      const base = live.sync.policy ?? live.row.policy;
      const wanted: WantedPolicy = {
        afterHalt: policy.afterHalt ?? base.afterHalt,
        tasks: policy.tasks === undefined ? base.tasks : policy.tasks,
        ...((policy.statusItems ?? base.statusItems) ? { statusItems: true } : {}),
        autoInput:
          policy.autoInput !== undefined
            ? policy.autoInput
            : live.sync.policy
              ? live.sync.policy.autoInput
              : (live.row.autoInput ?? null),
      };
      updateSync(tx, sessionId, { policy: wanted });
      const commandId = host.newUuid();
      addCommand(tx, sessionId, live.sync.deviceId, 'configure', commandId, {
        sessionId,
        commandId,
        ...(Object.keys(policy).length ? { policy } : {}),
        ...(quota ? { quota } : {}),
        ...(requests ? { requests } : {}),
      });
      soon(tx, sessionId);
    },

    forget(tx, sessionId) {
      const sync = syncRow(tx, sessionId);
      tx.delete(asReplicaItems).where(eq(asReplicaItems.sessionId, sessionId)).run();
      tx.delete(asReplicaSessions).where(eq(asReplicaSessions.id, sessionId)).run();
      tx.delete(asReplicaOutbox).where(eq(asReplicaOutbox.sessionId, sessionId)).run();
      tx.delete(asReplicaSync).where(eq(asReplicaSync.sessionId, sessionId)).run();
      tx.delete(asCommands).where(eq(asCommands.sessionId, sessionId)).run();
      // On no device (from before the sessions ran there): nothing to tell one.
      if (!sync || sync.origin === 'legacy') return;
      const commandId = host.newUuid();
      addCommand(tx, sessionId, sync.deviceId, 'forget', commandId, { sessionId, commandId });
      afterCommit(tx, () => pump(sessionId));
    },

    pendingInputs: (sessionId, tx = db) => readProxyPendingInputs(tx, sessionId),

    command: (sessionId, key, tx = db) => {
      const command = commandOf(tx, sessionId, key);
      return command && outcomeOf(command);
    },

    lastCommand: (sessionId, kind, tx = db) => {
      const command = tx
        .select()
        .from(asCommands)
        .where(and(eq(asCommands.sessionId, sessionId), eq(asCommands.kind, kind)))
        .orderBy(desc(asCommands.id))
        .limit(1)
        .get();
      return command && outcomeOf(command);
    },

    interrupt(tx, sessionId) {
      const live = usable(tx, sessionId);
      if (!live) return 'not_running';
      const { row, sync } = live;
      const unhandled =
        row.status === 'running' &&
        !row.turnActive &&
        (inputsUnhandled(tx, R, sessionId) || notShown(tx, sessionId).some((command) => command.state !== 'failed'));
      const outcome: InterruptResult = interruptOutcome(row, unhandled);
      if (outcome !== 'turn') return outcome;
      const commandId = host.newUuid();
      addCommand(tx, sessionId, sync.deviceId, 'interrupt', commandId, { sessionId, commandId });
      soon(tx, sessionId);
      return outcome;
    },

    stop(tx, sessionId) {
      existing(tx, sessionId);
      const sync = syncRow(tx, sessionId);
      // Not on any device (from before phase 5), or the device lost it: there is nothing to stop (question 1).
            if (!knows(sync)) return;
      // Its open was refused: it never was on the device either.
      if (commandOf(tx, sessionId, sessionId)?.state === 'failed') return;
      const now = iso();
      const waiting = commandsOf(tx, sessionId, ['pending']).filter((command) => command.sentAt === null);
      const error = { code: 'session_ended', message: 'the session has ended' };
      // Left in line behind the stop (or an open carrying it) they would bring the session back once the device
      // is there (issue-on-sessions.md「逻辑变动」6A). configure and add_request start no process: they stay.
      const cancelled: number[] = [];
      for (const command of waiting) {
        if (!CANCELLED_BY_STOP.has(command.kind)) continue;
        setCommand(tx, command.id, { state: 'failed', error });
        if (command.kind === 'send') {
          const row = replicaRow(tx, sessionId)!;
          writeEvent(tx, row, 'input_failed', `failed:${command.key}`, { at: now, input: command.key, error });
        }
        cancelled.push(...requestItemOf(tx, command));
      }
      const open = waiting.find((command) => command.kind === 'open');
      if (open) setCommand(tx, open.id, { payload: { ...open.payload, stop: true } });
      else {
        const commandId = host.newUuid();
        addCommand(tx, sessionId, sync.deviceId, 'stop', commandId, { sessionId, commandId });
      }
            // The replica's row is the device's only: the stop shows through the reads (stopShown) until the device's
      // row says it. Written into the replica, the mark would pass for the device's when the device lost the stop
      // and never pushes the row again (an ended session neither side lists): the check after the
      // reconciliation would take the stop as done (spec question 1 「停止」 and question 3's table, the stop row).
      updateSync(tx, sessionId, { offline: null });
      soon(tx, sessionId, cancelled);
    },

    get: (sessionId, tx = db) => statesOf(tx, [sessionId]).get(sessionId),
    states: (sessionIds, tx = db) => statesOf(tx, sessionIds),
    recheckStates(ids) {
      const kept = ids.filter((id) => facts.has(id));
      if (!kept.length || !host.writes?.settled()) return true;
      const rows = readFacts(db, kept);
      const valid = kept.every((id) => JSON.stringify(rows.get(id)) === JSON.stringify(facts.get(id)));
      if (!valid) facts.clear();
      return valid;
    },
    currentTurn: (sessionId, tx = db) => currentTurn(tx, R, sessionId),
    input: (sessionId, inputId, tx = db) => inputOf(tx, sessionId, inputId),
    inputText: (sessionId, inputId, tx = db) => inputTextOf(tx, sessionId, inputId),
    blocked: (sessionId, tx = db) => {
      const row = replicaRow(tx, sessionId);
      return row ? blockedOf(row.deviceId, row.agent) : null;
    },
    deviceBlocked: (deviceId, agent) => blockedOf(deviceId, agent),
    runningCount: (deviceId, tx = db) =>
      tx
        .select({ count: count() })
        .from(asReplicaSessions)
        .where(and(eq(asReplicaSessions.deviceId, deviceId), ne(asReplicaSessions.status, 'ended')))
        .get()?.count ?? 0,
    items: (sessionId, page = {}, tx = db) => listItems(tx, R, sessionId, page),
    item: (sessionId, itemId, options = {}, tx = db) => readItem(tx, R, sessionId, itemId, options.detail ?? true),
    said: (sessionIds, words, tx = db) => saidQuery(tx, R, sessionIds, words).all(),
    seen: (sessionIds, look, tx = db) => (wholeRecords(tx, sessionIds) ? readSeen(tx, R, sessionIds, look) : undefined),
    owns: (sessionId) => replicaRow(db, sessionId) !== undefined,
    describe(sessionId) {
      const row = replicaRow(db, sessionId);
      return row && { deviceId: row.deviceId, agent: row.agent, alive: row.status !== 'ended', owner: row.owner };
    },

    onEvent(owner, fn) {
      handlers.set(owner, fn);
      deliverSoon();
      return () => {
        if (handlers.get(owner) === fn) handlers.delete(owner);
      };
    },
    consume(tx, id) {
      const consumed =
        tx
          .update(asReplicaOutbox)
          .set({ state: 'consumed' })
          .where(and(eq(asReplicaOutbox.id, id), eq(asReplicaOutbox.state, 'ready')))
          .returning({ id: asReplicaOutbox.id })
          .get() !== undefined;
      if (consumed && !delivering) deliverSoon();
      return consumed;
    },
    onChange(fn) {
      changeListeners.add(fn);
      return () => changeListeners.delete(fn);
    },

    credentialOf: (sessionId) => credentialOf(host.secret, sessionId),
    verifyCredential: (credential) => verifyCredential(host.secret, credential),

    recoverAfterRestart() {
      // Sent before the restart, no answer: it goes again; the device knows it by its key (question 1).
      db.update(asCommands).set({ state: 'pending' }).where(eq(asCommands.state, 'sent')).run();
    },
    tick(at) {
      if (closed) return;
      const now = at ?? host.now();
      for (const [id, fact] of facts) if (now.getTime() - used.get(fact)! >= 3_600_000) facts.delete(id);
      for (const id of reportOffline(now)) notify(id);
      const waiting = db
        .selectDistinct({ sessionId: asCommands.sessionId })
        .from(asCommands)
        .where(inArray(asCommands.state, ['pending', 'sent']))
        .all();
      for (const { sessionId } of waiting) pump(sessionId, now.getTime());
      deliver();
      if (clearedAt === undefined || now.getTime() - clearedAt >= CLEAR_EVERY_MS) {
        clearedAt = now.getTime();
        clearOld(now);
        clearing = true;
      }
      // Nobody is told: a page that has a step open keeps what it read.
      if (clearing) clearing = clearSteps(now, host.stepDetailDays);
    },
    close() {
      closed = true;
      handlers.clear();
      changeListeners.clear();
      inFlight.clear();
      retries.clear();
      synced.clear();
    },

    deliverFiles: (deviceId, scope, list) => deliverFiles(files, deviceId, scope, list),
    statFile: (deviceId, path, options) => statFile(files, deviceId, path, options),
    readFile: (deviceId, path, options) => readFile(files, deviceId, path, options),

    onHello(deviceId, hello) {
      synced.delete(deviceId);
      const now = iso();
      const lostNow: string[] = [];
      const sync = db.transaction((tx) => {
        const storeId = hello.sessionsStore.id;
        if (storeId !== undefined) {
          const old = tx.select().from(asDeviceStores).where(eq(asDeviceStores.deviceId, deviceId)).get();
          if (old && old.storeId !== storeId) {
            log.warn('the device has another store of sessions: its sessions there are lost', { deviceId });
            for (const own of sessionsOn(tx, deviceId))
              if (own.origin === 'device' && !own.lost) {
                markLost(tx, own.sessionId, now);
                lostNow.push(own.sessionId);
              }
          }
          tx.insert(asDeviceStores)
            .values({ deviceId, storeId })
            .onConflictDoUpdate({ target: asDeviceStores.deviceId, set: { storeId } })
            .run();
        }
        return welcomeSync(tx, deviceId, hello.sync);
      });
      for (const id of lostNow) notify(id);
      if (lostNow.length) deliverSoon();
      return sync;
    },
    onReady(deviceId) {
      log.info('the device is welcomed: its sessions are gone over before commands go', { deviceId });
    },
    onFrame(deviceId, frame) {
      if (closed) return;
      switch (frame.kind) {
        case 'sessions.replica':
          return onReplica(deviceId, frame);
        case 'sessions.event':
          return onEventFrame(deviceId, frame);
        case 'sessions.synced':
          return onSynced(deviceId, frame.missing);
        case 'sessions.claude_api.request':
          return onClaudeApi(deviceId, frame.requestId, frame.sessionId);
      }
    },
    legacy: (sessionId) => syncRow(db, sessionId)?.origin === 'legacy',
    onDisconnect(deviceId) {
      synced.delete(deviceId);
      db.transaction((tx) => {
        for (const id of waitingOn(tx, deviceId)) noteUnsent(tx, id);
      });
    },
  };
}
