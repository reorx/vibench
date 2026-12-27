import { and, asc, eq, inArray, isNull, max } from 'drizzle-orm';
import type { AgentId } from '@vibench/protocol';
import { agyViewAdapter } from './adapters/agy/adapter.ts';
import { agyTurnReader } from './adapters/agy/turns.ts';
import { claudeViewAdapter } from './adapters/claude/adapter.ts';
import { claudeTurnReader } from './adapters/claude/turns.ts';
import { codexViewAdapter } from './adapters/codex/adapter.ts';
import { codexTurnReader } from './adapters/codex/turns.ts';
import type { TurnReader, ViewAdapter } from './adapters/interface.ts';
import { piViewAdapter } from './adapters/pi/adapter.ts';
import { piTurnReader } from './adapters/pi/turns.ts';
import { DEFAULTS, type SessionsHost, type SessionsLog, type Tx } from './host.ts';
import { asItems, asSessions, type ItemRow, OWN_TABLES, type ReadTables, type SessionRow } from './schema.ts';
import { readSession } from './reads.ts';
import { deliveryChanged, expireContinued, type NativeAnswer } from './requests.ts';
import type { Delivery, SessionChange, SessionsEvent } from './types.ts';

const turnReaders: Record<AgentId, TurnReader> = {
  claude: claudeTurnReader,
  codex: codexTurnReader,
  agy: agyTurnReader,
  pi: piTurnReader,
};

export function mcpServer(agent: AgentId, item: Record<string, unknown>) {
  return turnReaders[agent].mcpServer?.(item);
}

// What the parts of the package share: the host, the clock, the in-memory state (each session's lane,
// the replays of the current connections) and the ways to say "look at this session again", "deliver"
// and "tell the screens". Everything else is in the database.

/** What the lane of one session holds in memory (kb/plans/coordinator/sessions-package.md「发命令的道」). */
export interface Lane {
  /** The run whose stop is out. */
  stopSent?: number;
  /** The call of interrupt (its interruptSeq) whose command is out. */
  interruptSent?: number;
  /** The run whose compaction's command is out (compaction.ts). */
  compactSent?: number;
  killInFlight: boolean;
  declining: Set<string>;
  /** Native answers to send, by request (requests.ts): checked against the request's item before each goes. */
  answers: Map<string, NativeAnswer>;
  /**
   * The calls of interrupt (their interruptSeq) whose command is out and has no result yet. An answer that goes as a
   * message after its interrupt (the input's afterInterrupt, requests.ts asMessage) waits while its call is here or
   * still due (lane.ts heldForInterrupt): only memory, as the command's promise is (review rl-p6-rev8 B4).
   */
  interruptsOut: Set<number>;
  /** Background tasks to stop (tasks.ts): orphans, at once; the rest after the timeout's message reached the Agent. */
  tasks: TaskStops;
}

/** The background tasks the lane is to stop, and what it tried (tasks.ts). Kept in memory, as the server's were. */
interface TaskStops {
  /** Orphans to stop now: their ids and how the line names them. */
  orphans: { taskId: string; description: string }[];
  /** A timeout's: stopped once its message (inputId) is no longer queued or being sent. */
  timeout?: { inputId: string; taskIds: string[] };
  /** How often each orphan was tried (ORPHAN_STOP_ATTEMPTS), and those whose stop the line already names. */
  tried: Map<string, number>;
  recorded: Set<string>;
  /** When the output of each task that runs was last looked at (ms). */
  looked: Map<string, number>;
}

interface Replay {
  /** Caught up once the session's seq reaches it. */
  until: number;
  /** What the hello said of the process. */
  alive: boolean;
}

export interface Ctx {
  host: SessionsHost;
  log: SessionsLog;
  settleMs: number;
  startTimeoutMs: number;
  replayGraceMs: number;
  gitWaitMs: number;
  closed: boolean;
  lanes: Map<string, Lane>;
  /** Sessions whose old events the current connection of their device is still resending. */
  replays: Map<string, Replay>;
  /** Per session, the lastSeq of the latest hello: events up to it are resent ones. */
  helloSeq: Map<string, number>;
  /** Ended sessions whose process is still there: stopped once the device can take commands. */
  kill: Set<string>;
  /** Devices that said hello and have not had their welcome: no command goes to them yet. */
  notReady: Set<string>;
  /** Devices whose Dispatcher said it is going away (shutting_down, a live shutdown end): unreachable until their next hello. */
  shuttingDown: Set<string>;
  random: () => number;
  /** The host's, asked each time it is used. */
  autoResume(): boolean;
  idleTimeoutMs(): number;
  offlineGraceMs: number;
  /** Looks at the device's recovery queue soon. */
  advance(deviceId: string): void;
  /** Per device, the session the queue claimed last: once its start has an outcome the queue goes on (a hint; the tick does it too). */
  claimed: Map<string, string>;
  handlers: Map<string, (event: SessionsEvent) => void>;
  /** A handler is being called (deliver): a consume in it is followed by the delivery round itself. */
  delivering: boolean;
  changeListeners: Set<(change: SessionChange) => void>;
  views: Record<AgentId, ViewAdapter>;
  readers: Record<AgentId, TurnReader>;
  wake(sessionId: string): void;
  deliverSoon(): void;
  /**
   * After a write of the package's own: tell the screens, look at the session again, deliver. wake
   * false: a command was refused before it went out; it goes again on the next tick, not at once.
   */
  afterWrite(sessionId: string, items?: { created?: number[]; updated?: number[] }, wake?: boolean): void;
  /** afterWrite once the caller's code has run: its transaction is over then (K11). */
  soon(sessionId: string, items?: { created?: number[]; updated?: number[] }): void;
  /** Turn ends whose git is to be looked at, and session starts that take a baseline. */
  gitJobs: Map<string, { running: boolean; queue: GitJob[] }>;
  /**
   * Per session, the first turn whose git may set the baseline: an end or a start resent after the
   * turns before it left the baseline unknown, and a query of theirs still out does not set it back.
   */
  gitBaseFrom: Map<string, number>;
  queueGit(sessionId: string, job: GitJob): void;
}

/** turn: the turn whose end it follows (for a start's baseline, the turns ended before it). */
export type GitJob = { kind: 'base'; runSeq: number; turn: number } | { kind: 'turn'; outboxId: number; turn: number };

const silent: SessionsLog = { info() {}, warn() {}, error() {} };

export function makeCtx(
  host: SessionsHost,
): Omit<Ctx, 'wake' | 'deliverSoon' | 'afterWrite' | 'soon' | 'queueGit' | 'advance'> {
  return {
    host,
    log: host.log ?? silent,
    settleMs: host.settleMs ?? DEFAULTS.settleMs,
    startTimeoutMs: host.startTimeoutMs ?? DEFAULTS.startTimeoutMs,
    replayGraceMs: host.replayGraceMs ?? DEFAULTS.replayGraceMs,
    gitWaitMs: host.gitWaitMs ?? DEFAULTS.gitWaitMs,
    random: () => (host.random ? host.random() : Math.random()),
    autoResume: () => (host.autoResume ? host.autoResume() : true),
    idleTimeoutMs: () => (host.idleTimeoutMs ? host.idleTimeoutMs() : DEFAULTS.idleTimeoutMs),
    offlineGraceMs: host.offlineGraceMs ?? DEFAULTS.offlineGraceMs,
    closed: false,
    lanes: new Map(),
    replays: new Map(),
    helloSeq: new Map(),
    kill: new Set(),
    notReady: new Set(),
    shuttingDown: new Set(),
    claimed: new Map(),
    handlers: new Map(),
    delivering: false,
    changeListeners: new Set(),
    views: {
      claude: claudeViewAdapter,
      codex: codexViewAdapter({ declined: host.codexDeclined }),
      agy: agyViewAdapter,
      pi: piViewAdapter,
    },
    readers: { ...turnReaders },
    gitJobs: new Map(),
    gitBaseFrom: new Map(),
  };
}

/**
 * A step that runs after the call that caused it (a microtask): what it throws is the host's onFailure when it
 * has one (SessionsHost.onFailure); otherwise it is thrown, as before.
 */
export function deferred(ctx: Pick<Ctx, 'host'>, step: () => void): void {
  const onFailure = ctx.host.onFailure;
  if (!onFailure) return step();
  try {
    step();
  } catch (error) {
    onFailure(error);
  }
}

/** A runner's answer and what is written when it comes: its failure is the host's onFailure when it has one. */
export function answered(ctx: Pick<Ctx, 'host'>, work: Promise<unknown>): void {
  const onFailure = ctx.host.onFailure;
  if (onFailure) work.catch(onFailure);
}

export function laneOf(ctx: Ctx, sessionId: string): Lane {
  let lane = ctx.lanes.get(sessionId);
  if (!lane) {
    lane = {
      killInFlight: false,
      declining: new Set(),
      interruptsOut: new Set(),
      answers: new Map(),
      tasks: { orphans: [], tried: new Map(), recorded: new Set(), looked: new Map() },
    };
    ctx.lanes.set(sessionId, lane);
  }
  return lane;
}

export const iso = (date: Date) => date.toISOString();
export const later = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();

/** The session's row in the package's own table. */
export function sessionRow(tx: Tx, sessionId: string): SessionRow | undefined {
  return readSession(tx, OWN_TABLES, sessionId);
}

/** updatedAt grows with every change, also when two land in the same millisecond (the web keeps the newest copy). */
export function nextUpdatedAt(previous: string, now: string): string {
  return now > previous ? now : new Date(Date.parse(previous) + 1).toISOString();
}

export function updateSession(tx: Tx, sessionId: string, changes: Partial<SessionRow>, now: string): SessionRow {
  const previous = tx
    .select({ updatedAt: asSessions.updatedAt })
    .from(asSessions)
    .where(eq(asSessions.id, sessionId))
    .get();
  return tx
    .update(asSessions)
    .set({ ...changes, updatedAt: previous ? nextUpdatedAt(previous.updatedAt, now) : now })
    .where(eq(asSessions.id, sessionId))
    .returning()
    .get()!;
}

/** The session's inputs in one of these states, oldest first; t: the replica's tables on the server. */
export function inputsIn(tx: Tx, sessionId: string, states: Delivery[], t: ReadTables = OWN_TABLES): ItemRow[] {
  const items = t.items;
  return tx
    .select()
    .from(items)
    .where(and(eq(items.sessionId, sessionId), eq(items.kind, 'user_message'), inArray(items.delivery, states)))
    .orderBy(asc(items.ord))
    .all();
}

/**
 * The words the package queued of its own that are still to go: those of a claim, the usage limit's
 * continue (queued before any claim when the session is not there to take it), and the message of the
 * background tasks' timeout. They are never listed
 * where inputs that fail are (kb/plans/coordinator/sessions-recovery.md「包自己写的话在哪都不列」).
 */
export function ownWords(row: SessionRow): number[] {
  return [
    ...(row.recover?.own ?? []),
    ...(row.usage?.input !== undefined ? [row.usage.input] : []),
    ...(row.backgroundStop?.input !== undefined ? [row.backgroundStop.input] : []),
  ];
}

/** The package writes the timeline's lines of the session's state (SessionPolicy.statusItems: an Issue's sessions). */
export function statusItems(row: SessionRow): boolean {
  return row.policy.statusItems === true;
}

/** Inputs handed to the harness (or on their way) that no turn has handled and that are still candidates. */
export function unattributed(tx: Tx, sessionId: string, states: Delivery[], t: ReadTables = OWN_TABLES): ItemRow[] {
  const items = t.items;
  return tx
    .select()
    .from(items)
    .where(
      and(
        eq(items.sessionId, sessionId),
        eq(items.kind, 'user_message'),
        inArray(items.delivery, states),
        isNull(items.turn),
        eq(items.turnUnknown, false),
      ),
    )
    .orderBy(asc(items.ord))
    .all();
}

/** An input's id, as the events name it (D10). Every input has one: the package writes one with each (input.ts, recovery.ts). */
export function inputIdOf(item: ItemRow): string {
  return item.inputUuid!;
}

export function lastOrd(tx: Tx, sessionId: string): number {
  return (
    tx
      .select({ ord: max(asItems.ord) })
      .from(asItems)
      .where(eq(asItems.sessionId, sessionId))
      .get()?.ord ?? 0
  );
}

/**
 * The input's delivery in place of the contract's: queued and sending are pending. A request answered by the input
 * follows it, and a delivered one is told (requests.ts deliveryChanged).
 */
export function setDelivery(
  tx: Tx,
  item: ItemRow,
  delivery: Delivery,
  now: string,
  extra: Partial<ItemRow> = {},
): void {
  deliveryChanged(tx, item, delivery, now);
  const data = item.data.kind === 'user_message' ? { ...item.data, delivery: contractDelivery(delivery) } : item.data;
  tx.update(asItems)
    .set({ delivery, data, updatedAt: now, ...extra })
    .where(eq(asItems.id, item.id))
    .run();
  // Delivered, it may have gone on past detached questions (I29).
  if (delivery === 'delivered') {
    const row = sessionRow(tx, item.sessionId);
    if (row) expireContinued(tx, row, now);
  }
}

export function contractDelivery(delivery: Delivery): 'pending' | 'delivered' | 'failed' | 'unknown' {
  return delivery === 'queued' || delivery === 'sending' ? 'pending' : delivery;
}
