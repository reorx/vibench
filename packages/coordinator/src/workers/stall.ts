import { kept } from '../kept.ts';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { crdAttachments, crdEntries, type WorkerSessionRow } from '../schema.ts';
import { among, type BackgroundTaskDetail, type Blocked, type SessionState } from '@vibench/sessions';
import type { Limits } from '../context.ts';
import type { CoordinatorsHost, Tx } from '../host.ts';
import type { WorkerRow } from '../schema.ts';
import type { StallLine } from '../types.ts';
import type { WorkerState } from './state.ts';
import { workerSessions } from './sessions.ts';

// Stalls (kb/plans/coordinator/clocks-and-recovery.md「时钟」「停滞」, 10b B3): worked out each time from
// the session's facts, never stored. stallOf is the rule; stallReading asks it of a Worker's session as read. The
// full view (reads.ts), the Router's list and the stall clock all have the same reading, at the same now.
// Only the session's facts count (「读设备副本的地方用哪个判断」): when they cannot be trusted (the device
// cannot be reached, its old events are still being resent) nothing is concluded.

export type StallFacts = Pick<
  SessionState,
  'status' | 'inTurn' | 'turnStartedAt' | 'turnEndedAt' | 'lastOutputAt' | 'busySince' | 'backgroundTasks' | 'replaying'
>;

export type Stall =
  | { kind: 'unseen' }
  | { kind: 'none' }
  /** key: which spell it is (the line, the session, where the line is counted from). */
  | { kind: 'stalled'; line: StallLine; since: string; key: string };

export interface StallInput {
  sessionId: string;
  facts: StallFacts;
  /** The sessions' deviceBlocked: why its device cannot be reached; null: it can. */
  blocked: Blocked;
  state: WorkerState['state'] | null;
  limits: Pick<Limits, 'stallSilentMs' | 'stallTurnMs'>;
  /** ISO. */
  now: string;
}

/** A Worker with its turn over and background tasks known to run; its process can be seen. */
export interface BackgroundWait {
  /** When the task that has run longest began. */
  since: string;
  /** As the session has them: for the Worker's own eyes. */
  tasks: BackgroundTaskDetail[];
  /** How long its prompt cache lasts, as observed; undefined: not yet. */
  cacheTtlMinutes?: number;
  /** The oldest has run for as long as the first wait check takes. */
  long: boolean;
}

type WaitLimits = Pick<Limits, 'waitCheckMs' | 'waitRepeatMs' | 'backoffCapMs'>;

/**
 * The how-manyth wait check is due now; null: none (kb/plans/2026-12-22-background-wait-check.md). The first
 * once the oldest task has run for waitCheckMs, then waitRepeatMs after each: a fixed span, short of the prompt
 * cache's lifetime, so that no check has to read the whole context anew. Where the cache runs out sooner than that
 * the span doubles instead, up to backoffCapMs. An oldest task that ran at the last check goes on with its count,
 * whatever ended meanwhile; one begun since starts again. The Worker's own turns do not come into it.
 */
export function waitCheckOf(
  { since, cacheTtlMinutes }: Pick<BackgroundWait, 'since' | 'cacheTtlMinutes'>,
  { waitCheckedAt, waitCount }: Pick<WorkerRow, 'waitCheckedAt' | 'waitCount'>,
  limits: WaitLimits,
  now: string,
): number | null {
  const passed = (from: string) => Date.parse(now) - Date.parse(from);
  if (waitCheckedAt === null || Date.parse(since) >= Date.parse(waitCheckedAt))
    return passed(since) >= limits.waitCheckMs ? 1 : null;
  const cacheRunsOut = cacheTtlMinutes !== undefined && cacheTtlMinutes * 60_000 <= limits.waitRepeatMs;
  const span = cacheRunsOut
    ? Math.min(limits.waitCheckMs * 2 ** waitCount, limits.backoffCapMs)
    : limits.waitRepeatMs;
  return passed(waitCheckedAt) >= span ? waitCount + 1 : null;
}

const latest = (times: (string | null)[]): string | null =>
  times.reduce<string | null>(
    (max, t) => (t !== null && (max === null || Date.parse(t) > Date.parse(max)) ? t : max),
    null,
  );

/** The latest of the four times anything happened on a session: output, being handed work, a turn's start, its end. */
export const lastActivityAt = (
  facts: Pick<SessionState, 'lastOutputAt' | 'busySince' | 'turnStartedAt' | 'turnEndedAt'>,
): string | null => latest([facts.lastOutputAt, facts.busySince, facts.turnStartedAt, facts.turnEndedAt]);

/**
 * Unseen (the device cannot be reached, or is still resending), none (not working, or the session not
 * running: starting and coming back have their own limits), or past a line. The length of the turn counts
 * from its start, or from its end while background tasks still run; no output from the latest of the four
 * times anything happened on the session. In a turn the lines are independent. Of a Worker with its turn over and
 * background tasks known to run, stallReading does not ask: that is a BackgroundWait.
 */
export function stallOf(
  { sessionId, facts, blocked, state, limits, now }: StallInput,
  line: StallLine = 'silent',
): Stall {
  if (blocked !== null || facts.replaying) return { kind: 'unseen' };
  if (state !== 'working' || facts.status !== 'running') return { kind: 'none' };
  const at = Date.parse(now);
  const turnSince = facts.inTurn ? facts.turnStartedAt : facts.backgroundTasks > 0 ? facts.turnEndedAt : null;
  const long = turnSince !== null && at - Date.parse(turnSince) > limits.stallTurnMs;
  if (line === 'turn' && long)
    return { kind: 'stalled', line: 'turn', since: turnSince, key: `turn:${sessionId}:${turnSince}` };
  if (line === 'turn' || (long && !facts.inTurn)) return { kind: 'none' };
  const silentSince = lastActivityAt(facts);
  if (silentSince !== null && at - Date.parse(silentSince) > limits.stallSilentMs)
    return { kind: 'stalled', line: 'silent', since: silentSince, key: `silent:${sessionId}:${silentSince}` };
  return { kind: 'none' };
}

/** A Worker's stall and what a record of it tells: its session's number, last output, step, tokens. */
export interface WorkerStall {
  /** null: it waits for none, they are not known, or it cannot be seen. While there is one, no line counts. */
  wait: BackgroundWait | null;
  background: ReturnType<typeof shownBackground>;
  waitingSince: string | null;
  stall: Stall;
  duration: Stall;
  session: number;
  lastOutputAt: string | null;
  activity: string | null;
  /** null: estimated, or not known. */
  usedTokens: number | null;
  /** The turn has ended, only background tasks run. */
  backgroundOnly: boolean;
}

/** Why the device of a session cannot be reached (null: it can), asked once for each device and Agent. */
export function blockedReader(host: CoordinatorsHost): (facts: SessionState) => Blocked {
  const known = new Map<string, Blocked>();
  return ({ deviceId, agent }) => {
    const key = agent + ' ' + deviceId;
    if (!known.has(key)) known.set(key, workerSessions(host).deviceBlocked(deviceId, agent));
    return known.get(key)!;
  };
}

/** What a reading takes of an active Worker's current session. hidden: hideWorkerText, asked only with background tasks. */
export interface StallSource {
  session: WorkerSessionRow;
  facts: SessionState;
  blocked: Blocked;
  hidden: boolean;
}

function backgroundWait(
  { facts, blocked, state, now }: Omit<StallInput, 'facts'> & { facts: SessionState },
  waitCheckMs: number,
): BackgroundWait | null {
  const tasks = facts.backgroundTaskDetails;
  if (blocked !== null || facts.replaying || state !== 'working' || facts.status !== 'running') return null;
  if (facts.inTurn || !tasks.length) return null;
  const since = tasks.reduce((oldest, { startedAt }) => (Date.parse(startedAt) < Date.parse(oldest) ? startedAt : oldest), tasks[0]!.startedAt);
  return {
    since,
    tasks,
    cacheTtlMinutes: facts.contextUsage?.cacheTtlMinutes,
    long: Date.parse(now) - Date.parse(since) >= waitCheckMs,
  };
}

/** The stall, or the wait for background tasks, now of an active Worker with facts of its session. */
export function stallReading(
  { session, facts, blocked, hidden }: StallSource,
  state: WorkerState | null,
  limits: StallInput['limits'] & Pick<Limits, 'waitCheckMs'>,
  now: string,
): WorkerStall {
  const input = {
    sessionId: session.sessionId,
    facts,
    blocked,
    state: state?.state ?? null,
    limits,
    now,
  };
  const usage = facts.contextUsage;
  const wait = backgroundWait(input, limits.waitCheckMs);
  return {
    wait,
    stall: wait ? { kind: 'none' } : stallOf(input),
    duration: wait ? { kind: 'none' } : stallOf(input, 'turn'),
    session: session.n,
    lastOutputAt: facts.lastOutputAt,
    activity: facts.activity,
    usedTokens: usage && !usage.estimated ? usage.usedTokens : null,
    background: shownBackground(facts.backgroundTaskDetails, hidden),
    waitingSince: !facts.inTurn && facts.backgroundTasks > 0 && state?.state === 'working' ? facts.turnEndedAt : null,
    backgroundOnly: !facts.inTurn && facts.backgroundTasks > 0,
  };
}

/**
 * What the full view and the Router's reads show: the line and where it counts from; null when not stalled. A wait
 * for background tasks past its first check is `turn`, counted from the oldest task.
 */
export function stalledOf(reading: WorkerStall | null): { line: StallLine; since: string } | null {
  if (reading?.wait) return reading.wait.long ? { line: 'turn', since: reading.wait.since } : null;
  const stall = reading?.backgroundOnly && reading.duration.kind === 'stalled' ? reading.duration : reading?.stall;
  return stall?.kind === 'stalled' ? { line: stall.line, since: stall.since } : null;
}

// Tool summaries are free text. A Worker that received a private file can mention it in
// later turns or sessions, even after hand-back, using a different spelling or a partial path.
function receivedPrivateAttachment(tx: Tx, id: string, names: string[]): Set<string | null> {
  const rows = tx
    .selectDistinct({ name: crdEntries.to })
    .from(crdEntries)
    .innerJoin(
      crdAttachments,
      and(eq(crdAttachments.coordinatorId, crdEntries.coordinatorId), eq(crdAttachments.entry, crdEntries.seq)),
    )
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        among(crdEntries.to, names),
        eq(crdEntries.kind, 'user.message'),
        isNull(crdEntries.expects),
        isNotNull(crdEntries.inputId),
      ),
    )
    .all();
  return new Set(rows.map((row) => row.name));
}

export function hideWorkerText(tx: Tx, worker: WorkerRow): boolean {
  return workersWithHiddenText(tx, worker.coordinatorId, [worker]).has(worker.name);
}

/** Of these Workers of one Coordinator, the names of those hideWorkerText is true of. */
export function workersWithHiddenText(tx: Tx, id: string, workers: WorkerRow[]): Set<string> {
  const names = (rows: WorkerRow[]) => rows.map((row) => row.name);
  const others = names(workers.filter((worker) => !worker.takenOverAt));
  const received = others.length
    ? kept(tx, id, 'hidden:' + others.join(), ['crdAttachments', 'e:user.message', 'e:input'], () =>
        receivedPrivateAttachment(tx, id, others),
      )
    : new Set();
  return new Set(names(workers.filter((worker) => worker.takenOverAt || received.has(worker.name))));
}

/** Strip free text before it can reach either the Thread or a tool result. */
export function visibleBackground(tx: Tx, worker: WorkerRow, tasks?: BackgroundTaskDetail[]) {
  return shownBackground(tasks, !!tasks?.length && hideWorkerText(tx, worker));
}

function shownBackground(tasks: BackgroundTaskDetail[] | undefined, hidden: boolean) {
  if (!tasks?.length) return {};
  return {
    backgroundTaskDetails: tasks.map(
      ({ description, startedAt, timedOut, taskType, command, outputPath, outputBytes, outputAt }) => ({
        description: hidden ? null : description,
        startedAt,
        timedOut,
        taskType,
        ...(hidden ? {} : { command, outputPath }),
        outputBytes,
        outputAt,
      }),
    ),
  };
}
