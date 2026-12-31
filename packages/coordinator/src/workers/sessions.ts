import { workerState, type WorkerState, type WorkerStateFacts } from './state.ts';
import { refuse } from '../refusal.ts';
import type { WorkRefusal } from '@vibench/prompts';
import { and, eq, isNull, max } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { among, type AutoInput, type LaunchOptions, type SessionState } from '@vibench/sessions';
import { notProgramWorker } from '../components/deputy.ts';
import type { Ctx } from '../context.ts';
import { OWNER, type CoordinatorsHost, type Tx } from '../host.ts';
import {
  type CoordinatorRow,
  crdWorkers,
  crdWorkerSessions,
  type WorkerRow,
  type WorkerSessionRow,
} from '../schema.ts';
import {
  addSettlingRefusal,
  bumpFailStreak,
  markDeathCounted,
  markExitCounted,
  resetFailStreak,
} from '../store.ts';
import type { SwitchReason } from '../types.ts';
import { switchWorkerSession } from './switch.ts';
export function workerRow(tx: Tx, id: string, name: string) {
  return tx
    .select()
    .from(crdWorkers)
    .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.name, name)))
    .get();
}
export function currentSession(tx: Tx, id: string, name: string) {
  return tx
    .select()
    .from(crdWorkerSessions)
    .where(
      and(eq(crdWorkerSessions.coordinatorId, id), eq(crdWorkerSessions.name, name), isNull(crdWorkerSessions.endedAt)),
    )
    .get();
}
export function activeSession(tx: Tx, id: string, name: string) {
  return activeWorkerSession(tx, id, name).session.sessionId;
}
function activeWorkerSession(tx: Tx, id: string, name: string) {
  const worker = workerRow(tx, id, name);
  if (!worker) refuse({ kind: 'unknown_worker' });
  if (worker.status === 'archived') refuse({ kind: 'archived_worker' });
  const session = currentSession(tx, id, name);
  if (!session) refuse({ kind: 'no_current_session' });
  return { worker, session };
}
export function workerSessions(host: CoordinatorsHost) {
  if (!host.sessions) throw new Error('Worker sessions are unavailable.');
  return host.sessions;
}
export function stopActiveWorkers(host: CoordinatorsHost, tx: Tx, id: string): void {
  const current = tx.select({ sessionId: crdWorkerSessions.sessionId }).from(crdWorkerSessions)
    .innerJoin(crdWorkers, and(eq(crdWorkers.coordinatorId, crdWorkerSessions.coordinatorId), eq(crdWorkers.name, crdWorkerSessions.name)))
    .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.status, 'active'), isNull(crdWorkerSessions.endedAt))).all();
  for (const { sessionId } of current) workerSessions(host).stop(tx, sessionId);
}

/** The states of these sessions, by id. The host's sessions package is not asked when there are none. */
export function sessionStates(host: CoordinatorsHost, tx: Tx, sessionIds: string[]): Map<string, SessionState> {
  return sessionIds.length ? workerSessions(host).states(sessionIds, tx) : new Map();
}
export function workerTurn(host: CoordinatorsHost, tx: Tx, sessionId: string) {
  return workerSessions(host).currentTurn(sessionId, tx);
}
/** facts: the session's state; undefined: the sessions package has none of it. */
export function sessionWorkerState(
  session: WorkerSessionRow,
  facts: SessionState | undefined,
  failing: boolean,
): WorkerState | null {
  if (facts) return workerState(facts, session.startedAt, failing);
  return failing
    ? {
        state: 'error',
        since: session.startedAt,
        reason: { kind: 'recovery_failed', error: null, returnsOnMessage: false },
      }
    : null;
}

/** The event and the input path can see the same dead session in either order. */
export function countWorkerDeath(tx: Tx, session: WorkerSessionRow, failStreak: number): number {
  return markDeathCounted(tx, session.sessionId) ? bumpFailStreak(tx, session.coordinatorId, session.name) : failStreak;
}
/** The same for a failed exit of a run of the session; run unknown (an older event): counted. */
export function countWorkerExit(tx: Tx, session: WorkerSessionRow, run: number | undefined, failStreak: number): number {
  return run === undefined || markExitCounted(tx, session.sessionId, run)
    ? bumpFailStreak(tx, session.coordinatorId, session.name)
    : failStreak;
}

type FailureFacts = Pick<SessionState, 'dead' | 'turnCount' | 'status' | 'endReason' | 'lastEnd' | 'runSeq'>;

/**
 * The failures of the current session its facts show and fail_streak does not have yet (the facts come
 * before the events): its death, the failed exit of its last run, each its own (a session that exited
 * failing and was then lost is both). They may be counted from the facts only when settled, the Thread
 * having every turn the session ended: a completed turn still on its way may come before them and clear
 * the count (D281).
 */
function uncounted(session: WorkerSessionRow, facts: FailureFacts | undefined) {
  const death = (!facts || facts.dead) && !session.deathCounted;
  const exit = uncountedExit(session, facts);
  return { death, exit, pending: (death || exit !== null) && turnsOnTheirWay(session, facts) };
}
/**
 * Whether the session has ended a turn the Thread does not have yet: its end event is still on its way
 * (the facts come before the events). The one comparison of the session's turns and turns_seen.
 */
function turnsOnTheirWay(session: Pick<WorkerSessionRow, 'turnsSeen'>, facts: Pick<SessionState, 'turnCount'> | undefined): boolean {
  return (facts?.turnCount ?? 0) > session.turnsSeen;
}
/**
 * A reply of the Worker is on its way to the Thread (10b, replyInFlight): it is active, its current session
 * not dead (the events of a dead one may never come), a turn of it on its way. The idle and quiet clocks
 * read this, never the comparison themselves. session: the active Worker's current one, with its facts.
 */
export function replyInFlight(session: WorkerSessionRow | undefined, facts: SessionState | undefined): boolean {
  return session !== undefined && facts !== undefined && !facts.dead && turnsOnTheirWay(session, facts);
}
/**
 * The run whose failed exit the facts show and fail_streak does not have yet; null: none. The end of the last
 * run only: a start that failed after it (a later run) did not end it so. The event path reads it too, on the
 * session's death: the device may have lost the exit's event with its store, the proxy keeping the facts.
 */
export function uncountedExit(session: WorkerSessionRow, facts: FailureFacts | undefined): number | null {
  const ended = facts?.status === 'ended' && facts.endReason === 'failed' && facts.lastEnd?.runSeq === facts.runSeq;
  const end = ended ? facts.lastEnd : null;
  return end && !end.stopRequested && end.runSeq > session.failedRun ? end.runSeq : null;
}
/**
 * The fail streak the Worker's next input will see (sendToWorker): fail_streak and the failures of its
 * current session the facts show and the count does not have yet. While a turn still on its way may clear
 * them (pending), the input waits and the count is as recorded. Read only: nothing is counted here. The
 * read of a Worker (reads.ts failing) and nextSwitch go by it, so the page says what the input does.
 * session: the active Worker's current one, with its facts; undefined: it has none.
 */
export function inputFailStreak(
  worker: WorkerRow,
  session: WorkerSessionRow | undefined,
  facts: SessionState | undefined,
): number {
  return session ? streakWithSession(worker.failStreak, session, facts) : worker.failStreak;
}

function streakWithSession(streak: number, session: WorkerSessionRow, facts: FailureFacts | undefined) {
  const { death, exit, pending } = uncounted(session, facts);
  return pending ? streak : streak + Number(death) + Number(exit !== null);
}

/** Active Workers only. A question or direct talk can change idle, never working. */
export function workerIsWorking(
  session: WorkerSessionRow, facts: WorkerStateFacts & FailureFacts, streak: number, failureCap: number,
): boolean {
  const failures = session.endedAt === null ? streakWithSession(streak, session, facts) : streak;
  return workerState(facts, session.startedAt, failures >= failureCap).state === 'working';
}

/** Of each of these Coordinators, how many Workers are active and how many at work, without the deputy and the archived. */
export function workerCounts(ctx: Pick<Ctx, 'host' | 'limits'>, tx: Tx, ids: readonly string[]) {
  const counts = new Map(ids.map((id) => [id, { active: 0, working: 0 }]));
  const s = crdWorkerSessions;
  const each = alias(s, 'each_session');
  const lastN = tx
    .select({ n: max(each.n) })
    .from(each)
    .where(and(eq(each.coordinatorId, crdWorkers.coordinatorId), eq(each.name, crdWorkers.name)));
  const active = tx
    .select({ id: crdWorkers.coordinatorId, streak: crdWorkers.failStreak, session: s })
    .from(crdWorkers)
    .leftJoin(s, and(eq(s.coordinatorId, crdWorkers.coordinatorId), eq(s.name, crdWorkers.name), eq(s.n, lastN)))
    .where(and(among(crdWorkers.coordinatorId, ids), eq(crdWorkers.status, 'active'), notProgramWorker()))
    .all();
  const states = sessionStates(
    ctx.host,
    tx,
    active.flatMap(({ session }) => (session ? [session.sessionId] : [])),
  );
  for (const { id, streak, session } of active) {
    const count = counts.get(id)!;
    count.active++;
    const facts = session && states.get(session.sessionId);
    if (facts && workerIsWorking(session, facts, streak, ctx.limits.workerFailureCap)) count.working++;
  }
  return counts;
}

/**
 * Whether a Router message or @name would go to a new session, and why (kb/plans/coordinator/clocks-and-recovery.md
 * 「换 session」); null: no switch. A dead session is switched unless the failure cap would refuse the input.
 * So is one whose directory moved with the folder of the Project (worktrees/moved.ts).
 * A Worker with full context also switches on request, cache expiry above the low line or dispatch above the high line.
 * Only while the session is free (not at work, not starting, not coming back),
 * the dead one whatever it does. What cannot be read (no usage, an estimate) is no reason.
 */
export function nextInputSwitch(
  ctx: Pick<Ctx, 'host' | 'limits' | 'now'>,
  tx: Tx,
  id: string,
  name: string,
): SwitchReason | null {
  const worker = workerRow(tx, id, name);
  const session = worker?.status === 'active' ? currentSession(tx, id, name) : undefined;
  if (!worker || !session) return null;
  return nextSwitch(ctx, worker, session, workerSessions(ctx.host).get(session.sessionId, tx));
}

/** nextInputSwitch from what was read: an active Worker, its current session and the facts of it. */
export function nextSwitch(
  ctx: Pick<Ctx, 'limits' | 'now'>,
  worker: WorkerRow,
  session: WorkerSessionRow,
  facts: SessionState | undefined,
): SwitchReason | null {
  if (uncounted(session, facts).pending) return null;
  if (inputFailStreak(worker, session, facts) >= ctx.limits.workerFailureCap) return null;
  return switchForInput(ctx, worker, session, facts);
}

function switchForInput(
  ctx: Pick<Ctx, 'limits' | 'now'>,
  worker: WorkerRow,
  session: WorkerSessionRow,
  facts: SessionState | undefined,
): SwitchReason | null {
  if (!facts || facts.dead) return 'dead';
  // The folder of its Project moved: its directory is gone, and it cannot come back anywhere else.
  if (facts.cwd !== worker.cwd) return 'moved';
  // The reply of a turn not in the Thread yet would be in neither the brief nor, the session switched, the Thread.
  if (!worker.fullContext || !free(facts) || turnsOnTheirWay(session, facts)) return null;
  if (worker.switchRequested) return 'requested';
  const usage = facts.contextUsage;
  if (!usage || usage.estimated || usage.usedTokens === null) return null;
  const { usedTokens: used, promptCacheExpiresAt: expires } = usage;
  // Cache expiry also switches direct talk, so it must take precedence in the prediction.
  if (expires && Date.parse(expires) < Date.parse(ctx.now()) && used > ctx.limits.advisorCacheContextLimit)
    return 'cache_expired';
  return used > ctx.limits.advisorContextLimit ? 'tokens' : null;
}

/** Nothing on hand: not at work (in a turn, given words, background tasks, words kept), not starting, not coming back. */
function free(facts: SessionState): boolean {
  return !facts.working && facts.status !== 'starting' && !facts.recovering;
}

/** Opens a session of the Worker as registered: its agent, model, effort and directory; the host's Claude runtime now. */
export function openWorkerSession(
  host: CoordinatorsHost,
  tx: Tx,
  coordinator: Pick<CoordinatorRow, 'deviceId' | 'createdBy'>,
  worker: Pick<WorkerRow, 'agent' | 'provider' | 'model' | 'effort' | 'cwd'>,
  start: { launch: LaunchOptions; autoInput: AutoInput },
): string {
  const { agent, provider, model, effort, cwd } = worker;
  return workerSessions(host).open(tx, {
    owner: OWNER,
    deviceId: coordinator.deviceId,
    cwd,
    agent,
    provider,
    model,
    effort,
    claudeCredentialUserId: provider === 'api' ? coordinator.createdBy : null,
    launch: {
      ...start.launch,
      cliEnv: start.launch.cliEnv ?? host.cliAvailable?.(coordinator.deviceId) ?? false,
      claudeRuntime: agent === 'claude' ? host.claudeRuntime(coordinator.createdBy) : undefined,
    },
    observeGit: true,
    autoInput: start.autoInput,
  });
}

/** A queued input must pass the settling gate. sendToWorker resets the count once it is sent. */
export function acceptDeferredInput(ctx: Ctx, tx: Tx, id: string, name: string): boolean {
  const { session } = activeWorkerSession(tx, id, name);
  const facts = workerSessions(ctx.host).get(session.sessionId, tx);
  return !uncounted(session, facts).pending;
}

/** Null while an earlier turn can still change the count. Otherwise count each observed failure once. */
function countBeforeInput(tx: Tx, worker: WorkerRow, session: WorkerSessionRow, facts: SessionState | undefined): number | null {
  const { death, exit, pending } = uncounted(session, facts);
  if (pending) return null;
  let streak = worker.failStreak;
  if (death) streak = countWorkerDeath(tx, session, streak);
  if (exit !== null) streak = countWorkerExit(tx, session, exit, streak);
  return streak;
}

/** What sendToWorker did: sent, or refused. */
export type WorkerSend =
  | { sessionId: string; inputId: string; working: boolean }
  | { refusal: { kind: 'worker_settling' } | Extract<WorkRefusal, { kind: 'worker_failing' }> };

/**
 * Every input to a Worker goes here. A death or a failed exit may be known before its event arrives. Count
 * it before deciding what to do, including when the input must be refused. When it cannot be counted yet
 * (a turn before it is on its way), the input is refused for now (worker_settling) and the refusal kept on
 * the session until a record names it: the first of it for the Router to act on or reply to (src/events.ts),
 * or a switch from it (workers/switch.ts). A later input does not drop it: which refused call it stands for
 * is not known (B1). seq: the entry this input is for.
 *
 * human: a person's words (the user's, through say; G2's hand back and G3's reactivation too). What the
 * session shows is counted and marked first, then the failures in a row start again (D281): an event
 * coming late finds its failure counted and does not count it after the clearing. Never refused at the
 * cap; refused for now all the same while a turn is on its way, the refusal not kept (the person's call
 * is rolled back whole, nothing for a record to name).
 */
export function sendToWorker(
  ctx: Ctx,
  tx: Tx,
  id: string,
  name: string,
  text: string,
  options: { origin?: string; seq?: number; human?: 'direct' | 'addressed' } = {},
): WorkerSend {
  const { worker, session } = activeWorkerSession(tx, id, name);
  const { sessionId } = session;
  const sessions = workerSessions(ctx.host);
  const facts = sessions.get(sessionId, tx);
  const failStreak = countBeforeInput(tx, worker, session, facts);
  if (failStreak === null) {
    if (options.seq !== undefined && !options.human) addSettlingRefusal(tx, sessionId, options.seq);
    return { refusal: { kind: 'worker_settling' } };
  }
  if (options.human) resetFailStreak(tx, id, name);
  else if (failStreak >= ctx.limits.workerFailureCap) {
    const error = facts?.recoveryFailed?.error ?? facts?.error;
    return { refusal: { kind: 'worker_failing', name, failStreak, error } };
  }
  const reason = switchForInput(ctx, worker, session, facts);
  // Use the input itself, including the summary request, even if a later input has ended direct talk.
  if (reason && !(reason === 'tokens' && options.human === 'direct'))
    return switchWorkerSession(ctx, tx, id, name, { from: sessionId, reason, send: { text, seq: options.seq } })!;
  const inputId = sessions.send(tx, sessionId, text, { origin: options.origin });
  return { sessionId, inputId, working: facts!.busySince !== null };
}
