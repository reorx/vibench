import { and, desc, eq, isNull } from 'drizzle-orm';
import type { SessionImage } from '@vibench/protocol';
import type { CoordinatorFiles, CoordinatorsHost, Tx } from '../host.ts';
import { type AttemptRow, crdBatchAttempts, crdRouterSessions, type RouterSessionRow } from '../schema.ts';
import type { AttemptKey } from '../store.ts';
import type { AgentChoice, AttemptVia, ContextUsage, FailReason, LimitPlan, RouterMode } from '../types.ts';

// The Router's run (K18, kb/plans/coordinator/coordinator-loop.md「Router 的运行」): the one narrow
// interface the control layer uses the Router through. The control layer calls it with a transaction;
// it reports back in the transaction of whatever made it know. Two implementations: the harness on
// the sessions package (router-harness.ts) and, in the tests, the scripted Router. Both keep the
// Router's sessions in crd_router_sessions, the current one being the last not replaced.

export type { AttemptKey };

/** An attempt of a batch, as the control layer hands it to the run. */
export interface Attempt extends AttemptKey {
  choice?: AgentChoice;
  /** Native images are numbered within this input, including on retry. */
  images?: SessionImage[];
  text: string;
  via: AttemptVia;
  /**
   * The mode of the session replace opens (10a): the one it replaces for the package's own switches, the
   * coordinator's setting for one the user asked for. Absent: the coordinator's setting.
   */
  mode?: RouterMode;
}

/** What an attempt's text became: the Router session (its n and id) and the input's id there. */
export interface Delivered {
  session: number;
  sessionId: string;
  inputId: string;
}

/** A Router session's turn: the session and the turn's number in it. */
export interface TurnRef {
  sessionId: string;
  turn: number;
}

export interface RouterDescription {
  choice: AgentChoice | null;
  contextLimitOverride: number | null;
  n: number;
  sessionId: string;
  mode: RouterMode;
  contextUsage: ContextUsage | null;
  /** The tokens the session used, as last observed (10a); null when not observed or only estimated. */
  usedTokens: number | null;
  /** Nothing on hand: not at work (in a turn, words kept, background tasks), not starting, not coming back. */
  idle: boolean;
  /** In a turn (a turn of its own included: in-project, S7). */
  inTurn: boolean;
  /** It ran in the folder of the Project, which is somewhere else now: it cannot come back. */
  moved: boolean;
}

export interface RouterSnapshot {
  choice: AgentChoice;
  usage?: { window: string | null; resetsAt: string | null; turn: number } | null;
  authSource?: string | null;
}

export interface RouterRun {
  snapshots(tx: Tx, sessionIds: string[]): Map<string, RouterSnapshot>;
  /**
   * Sends the text to the current session, opening the first one when there is none. Returns what it
   * became; null when it could not even open a session, having reported the attempt failed.
   */
  /** Whether the harness actually accepted this batch input. */
  inputDelivered(tx: Tx, sessionId: string, inputId: string): boolean;
  deliver(tx: Tx, attempt: Attempt): Delivered | null;
  /** Stops the current session, opens a new one and sends the text to it; null as deliver. */
  replace(tx: Tx, attempt: Attempt): Delivered | null;
  /** Replaces the text of the open attempt while its input still waits to go; false: it has gone, nothing changed. */
  rewrite(tx: Tx, attempt: AttemptRow, text: string): boolean;
  /** Interrupts the current session's turn, or the one its input is to start; false: there is none yet (starting). */
  interrupt(tx: Tx, coordinatorId: string): boolean;
  /** Whether the current session's device can be reached and its replica has caught up. */
  reachable(tx: Tx, coordinatorId: string): boolean;
  /** Stops (end, phase 9). */
  stop(tx: Tx, coordinatorId: string): void;
  /**
   * Stops the current session and ends its registration (the package giving up, 10a): there is no
   * current session after it, so the next attempt opens a new one.
   */
  retire(tx: Tx, coordinatorId: string): void;
  /**
   * Whether the open attempt's turn is over its time (10a「回合超时」): its input handed to the agent more
   * than the limit ago (or before this run was made: a restart gives it the whole limit again), still
   * not credited to a turn, its device reachable and its replica caught up.
   */
  overdue(tx: Tx, attempt: AttemptRow, now: string): boolean;
  /**
   * Whether a turn that ended listed the attempt's input (not inferred), its end not handled yet: the
   * reply is on its way, so an uncertain attempt is not retried even after the grace.
   */
  replyOnItsWay(tx: Tx, attempt: AttemptRow): boolean;
  /** Whether the current session can still be used (or there is none yet). */
  usable(tx: Tx, coordinatorId: string): boolean;
  isCurrent(tx: Tx, coordinatorId: string, sessionId: string): boolean;
  describe(tx: Tx, coordinatorId: string): RouterDescription | null;
  /** The current session and the turn it is at (turns ended, plus one); null without a session. */
  currentTurn(tx: Tx, coordinatorId: string): TurnRef | null;
}

export interface Reply extends TurnRef {
  text: string;
  contextUsage: ContextUsage | null;
  /** The event it came from, for tracing. */
  source?: string;
}

export interface Failure {
  reason: FailReason;
  sawTurnEnd: boolean;
  /** The event's own error text, when it had one. */
  error?: string;
  errorCode?: string;
  /** usage_limit: the plan the turn's end carried. */
  limit?: LimitPlan;
  turn?: number;
  source?: string;
}

/** What the run reports, in the transaction of the event that made it know (the control layer's side). */
export interface RouterReports {
  /** The attempt's turn ended normally. */
  replied(tx: Tx, attempt: AttemptKey, reply: Reply): void;
  /** The attempt did not finish. */
  failed(tx: Tx, attempt: AttemptKey, failure: Failure): void;
  /** Whether the attempt's input arrived is not known. */
  uncertain(tx: Tx, attempt: AttemptKey, source?: string): void;
  /** The attempt's input is kept: the device cannot be reached. */
  waiting(
    tx: Tx,
    coordinatorId: string,
    wait: { wait: 'device_offline' | 'claude_halted'; waitSeq: number; source?: string },
  ): void;
  /** The current session runs, for the first time or again: an interrupt that found no turn can go now. */
  running(tx: Tx, coordinatorId: string): void;
  /** That wait is over: the input went out. */
  resumed(tx: Tx, coordinatorId: string, waitSeq: number): void;
  /** A turn no attempt can be credited with. */
  stray(tx: Tx, coordinatorId: string, reply: Omit<Reply, 'contextUsage'>): void;
}

/** What a run is made with. */
export interface RouterEnv {
  db: Tx;
  /** Now, as stored. */
  now(): string;
  reports: RouterReports;
  transaction(write: (tx: Tx) => void): void;
  /** Defer in-memory effects of a host command. Durable inputs are written directly via tx. */
  afterCommit(effect: () => void): void;
}

export type RouterFactory = (env: RouterEnv) => RouterRun;

/** The Router's current session: the last one not replaced. */
export function currentRouterSession(tx: Tx, coordinatorId: string): RouterSessionRow | undefined {
  return tx
    .select()
    .from(crdRouterSessions)
    .where(and(eq(crdRouterSessions.coordinatorId, coordinatorId), isNull(crdRouterSessions.endedAt)))
    .orderBy(desc(crdRouterSessions.n))
    .limit(1)
    .get();
}

/** The attached files a Router of this mode is given the text of: outside the project it has no tool to open them. */
export const textFilesFor = (host: CoordinatorsHost, mode: RouterMode): CoordinatorFiles | undefined =>
  mode === 'isolated' ? host.files : undefined;

/** The last Router session there was, replaced or not. */
export function lastRouterSession(tx: Tx, coordinatorId: string): RouterSessionRow | undefined {
  return tx
    .select()
    .from(crdRouterSessions)
    .where(eq(crdRouterSessions.coordinatorId, coordinatorId))
    .orderBy(desc(crdRouterSessions.n))
    .limit(1)
    .get();
}

/** Whose Router a session is, replaced or not. */
export function routerSessionById(tx: Tx, sessionId: string): RouterSessionRow | undefined {
  return tx.select().from(crdRouterSessions).where(eq(crdRouterSessions.sessionId, sessionId)).get();
}

/** The attempt still open (ended_at is null): one at most per coordinator. */
export function openAttempt(tx: Tx, coordinatorId: string): AttemptRow | undefined {
  return tx
    .select()
    .from(crdBatchAttempts)
    .where(and(eq(crdBatchAttempts.coordinatorId, coordinatorId), isNull(crdBatchAttempts.endedAt)))
    .get();
}
