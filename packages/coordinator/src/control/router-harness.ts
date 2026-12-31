import { mcpServer } from '@vibench/sessions';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { SessionError, SessionsApi, SessionsEvent, TurnEndedEvent } from '@vibench/sessions';
import { routerLaunch } from '../composer/launch.ts';
import { cut } from '../composer/truncate.ts';
import { type Ctx, coordinatorRow } from '../context.ts';
import { OWNER, type Tx } from '../host.ts';
import { type AttemptRow, crdBatchAttempts, crdEntries, type RouterSessionRow } from '../schema.ts';
import {
  type AttemptKey,
  creditBuiltinCalls,
  endRouterSession,
  insertRouterSession,
  setRouterItems,
} from '../store.ts';
import type { RouterBuiltinCallContent } from '../types.ts';
import {
  type Attempt,
  currentRouterSession,
  type Delivered,
  type Failure,
  lastRouterSession,
  openAttempt,
  type RouterReports,
  type RouterRun,
  routerSessionById,
} from './router.ts';
import { appendEntry } from './thread.ts';

// The Router's run on the sessions package (K18's harness implementation): one harness session at a
// time, opened with auto input off, so that what an unfinished batch becomes is the control layer's
// call. Its events come here (handle), each in the transaction that consumed it, and are reported to
// the control layer by the table of kb/plans/coordinator/coordinator-loop.md「会话包的事件」.

export interface Harness extends RouterRun {
  /** One of the sessions' events, consumed in this transaction; false when the session is no coordinator's Router. */
  handle(tx: Tx, event: SessionsEvent): boolean;
  /** Stops listening to the sessions' changes (the package closing). */
  close(): void;
}

/** The arguments of a built-in call that say what it did, by tool; another tool's: its one-line summary. */
const KEY_ARGS: Record<string, string[]> = {
  Read: ['file_path'],
  Grep: ['pattern', 'path', 'glob'],
  Glob: ['pattern', 'path'],
  Bash: ['command'],
  LS: ['path'],
  NotebookRead: ['notebook_path'],
  WebFetch: ['url'],
  WebSearch: ['query'],
};

/** A tool_call item's key arguments (from its detail's input), each cut to the limit. */
function builtinArgs(item: Record<string, unknown>, limit: number): Record<string, string> {
  const input = (item.detail as { input?: Record<string, unknown> } | null | undefined)?.input ?? {};
  const picked = (KEY_ARGS[item.name as string] ?? []).flatMap((key) => {
    const value = input[key];
    return typeof value === 'string' ? [[key, value] as const] : [];
  });
  const summary = typeof item.summary === 'string' && item.summary ? [['summary', item.summary] as const] : [];
  return Object.fromEntries((picked.length ? picked : summary).map(([key, value]) => [key, cut(value, limit)]));
}

/** An event's own error and code, when available. */
function errorOf(error: SessionError | null): { error?: string; errorCode?: string } {
  if (!error) return {};
  const text =
    error.message ??
    error.code ??
    [error.nativeReason, error.exitCode !== undefined && error.exitCode !== null ? `exit code ${error.exitCode}` : '']
      .filter(Boolean)
      .join(', ');
  return { ...(text ? { error: text } : {}), ...(error.code ? { errorCode: error.code } : {}) };
}

function contextOf(event: TurnEndedEvent) {
  const usage = event.contextUsage;
  return usage ? { usedTokens: usage.usedTokens, windowTokens: usage.windowTokens, percent: usage.percent } : null;
}

/** Whether the folder of the Project moved since this session of the Router, which ran in it, was opened. */
function hasMoved(tx: Tx, { coordinatorId, mode }: RouterSessionRow, cwd: string | undefined): boolean {
  return mode === 'in-project' && cwd !== undefined && cwd !== coordinatorRow(tx, coordinatorId)?.cwd;
}

/** End reasons after which an input brings the session back (the device unreachable or not). */
const COMES_BACK = ['stopped', 'released', 'lost', 'halted'];

export function createHarness(ctx: Ctx, reports: RouterReports, sessions: SessionsApi): Harness {
  // A turn's time is not counted from before this run was made: the server may have been down while the
  // turn ended, its events still on their way.
  const madeAt = Date.parse(ctx.now());

  /** Opens the Router's next session; undefined when the host has no directory for it (the attempt failed). */
  function openSession(tx: Tx, attempt: Attempt): RouterSessionRow | undefined {
    const coordinator = coordinatorRow(tx, attempt.coordinatorId);
    if (!coordinator) throw new Error(`no coordinator ${attempt.coordinatorId}`);
    const mode = attempt.mode ?? coordinator.routerMode;
    // in-project: the coordinator's directory, never the Router's own.
    const dir = mode === 'in-project' ? coordinator.cwd : ctx.host.routerDir(coordinator.deviceId, coordinator.id);
    if (dir === undefined) {
      reports.failed(tx, attempt, {
        reason: 'start_failed',
        sawTurnEnd: false,
        error: `no directory for the Coordinator on device ${coordinator.deviceId}`,
      });
      return undefined;
    }
    const runtime =
      (attempt.choice ?? coordinator.defaults.router).agent === 'claude'
        ? ctx.host.claudeRuntime(coordinator.createdBy)
        : undefined;
    const background = ctx.host.background?.(coordinator, 'router');
    const worktrees = !!ctx.host.worktrees;
    const sessionId = sessions.open(
      tx,
      routerLaunch(coordinator, mode, dir, runtime, background, worktrees, attempt.choice),
    );
    const row = {
      coordinatorId: coordinator.id,
      n: (lastRouterSession(tx, coordinator.id)?.n ?? 0) + 1,
      sessionId,
      mode,
      startedAt: ctx.now(),
    };
    return insertRouterSession(tx, row);
  }

  /**
   * in-project (coordinator-interactions.md「`in-project` 的 Router」): the session's built-in tool calls up to
   * upToTurn not recorded yet, each a router.call (builtin) in the Thread, the cursor moved past them in the
   * same transaction. Page after page: a turn may have more than one. A call of a turn already credited to
   * an attempt is credited so when it is written; otherwise it stays uncredited until its turn's end.
   */
  function syncRouterItems(tx: Tx, sessionId: string, upToTurn: number): void {
    const session = routerSessionById(tx, sessionId);
    if (!session || session.mode !== 'in-project') return;
    const agent = sessions.get(sessionId, tx)?.agent;
    if (!agent) return;
    let cursor = session.itemsCursor ?? 0;
    const credits = new Map<number, AttemptKey | null>();
    for (;;) {
      const page = sessions.items(sessionId, { after: cursor, upToTurn, detail: true }, tx);
      for (const item of page.items) {
        if (item.kind !== 'tool_call' || typeof item.name !== 'string' || mcpServer(agent, item) !== undefined)
          continue;
        const turn = item.turn as number;
        if (!credits.has(turn)) credits.set(turn, creditOf(tx, session, turn));
        const credit = credits.get(turn);
        const content: RouterBuiltinCallContent = {
          tool: item.name,
          builtin: true,
          args: builtinArgs(item, ctx.limits.truncate),
          at: item.createdAt as string,
          item: item.id as number,
        };
        appendEntry(ctx, tx, session.coordinatorId, {
          at: ctx.now(),
          kind: 'router.call',
          from: 'router',
          to: null,
          expects: null,
          links: [],
          content: { ...content },
          byBatch: credit?.batch ?? null,
          byAttempt: credit?.n ?? null,
          sessionId,
          turn,
          source: `item:${item.id}`,
        });
      }
      const last = page.items.at(-1);
      if (last) cursor = last.id as number;
      if (!page.hasMore) break;
    }
    if (cursor !== (session.itemsCursor ?? 0))
      setRouterItems(tx, session.coordinatorId, session.n, { itemsCursor: cursor });
  }

  /**
   * The attempt a turn's built-in calls are credited to already, when they are. Only theirs: an MCP call is
   * credited to the open attempt when it is made, before anyone knows whose its turn is (a turn of its own).
   */
  function creditOf(tx: Tx, session: RouterSessionRow, turn: number): AttemptKey | null {
    const row = tx
      .select({ batch: crdEntries.byBatch, n: crdEntries.byAttempt })
      .from(crdEntries)
      .where(
        and(
          eq(crdEntries.coordinatorId, session.coordinatorId),
          eq(crdEntries.kind, 'router.call'),
          eq(crdEntries.sessionId, session.sessionId),
          eq(crdEntries.turn, turn),
          isNotNull(crdEntries.byBatch),
          sql`json_extract(${crdEntries.content}, '$.builtin') = 1`,
        ),
      )
      .get();
    return row?.batch != null && row.n != null
      ? { coordinatorId: session.coordinatorId, batch: row.batch, n: row.n }
      : null;
  }

  /** The turn after the last whose end was handled: what is read without its end. */
  const nextTurn = (tx: Tx, sessionId: string) => (routerSessionById(tx, sessionId)?.lastTurn ?? 0) + 1;

  /**
   * The attempt failed with its session gone, its input handed over: the turn after the last ended one was
   * its, and so are its built-in calls (those recorded later of that turn take it from them).
   */
  function creditGone(tx: Tx, session: RouterSessionRow, attempt: AttemptRow): void {
    if (session.mode !== 'in-project' || attempt.inputId === null) return;
    if (!sessions.input(session.sessionId, attempt.inputId, tx)?.sentAt) return;
    creditBuiltinCalls(tx, attempt, session.sessionId, nextTurn(tx, session.sessionId));
  }

  /**
   * The current session put aside (replaced or retired: the turn timeout, a retry in a new session, giving
   * up): its calls so far read, up to the turn running now (ended turns whose events have not come yet
   * included: they will not be handled). Its last attempt's input handed over: the calls of the turn the
   * sessions package says took it are that attempt's, or of the running turn when none did yet; an
   * inferred or unknown turn credits nothing. What the session does after this counts for nothing.
   */
  function putAside(tx: Tx, session: RouterSessionRow): void {
    const running = sessions.currentTurn(session.sessionId, tx);
    syncRouterItems(tx, session.sessionId, running);
    if (session.mode !== 'in-project') return;
    const attempt = tx
      .select()
      .from(crdBatchAttempts)
      .where(
        and(eq(crdBatchAttempts.coordinatorId, session.coordinatorId), eq(crdBatchAttempts.routerSession, session.n)),
      )
      .orderBy(desc(crdBatchAttempts.batch), desc(crdBatchAttempts.n))
      .get();
    if (!attempt?.inputId) return;
    const input = sessions.input(session.sessionId, attempt.inputId, tx);
    if (!input?.sentAt || input.inferred || input.unattributed) return;
    creditBuiltinCalls(tx, attempt, session.sessionId, input.turn ?? running);
  }

  function send(tx: Tx, session: RouterSessionRow, attempt: Attempt): Delivered {
    const inputId = sessions.send(tx, session.sessionId, attempt.text, {
      origin: 'coordinator_batch',
      images: attempt.images,
    });
    return { session: session.n, sessionId: session.sessionId, inputId };
  }

  /**
   * A turn's end: whose attempt it is goes by the inputs the turn handled, never by what is being
   * processed. Listed by the harness: the attempt's. Only inferred, or among the inputs nobody can
   * place: not taken, a reply of no batch, and the attempt uncertain. Neither: a reply of no batch.
   */
  function turnEnded(tx: Tx, session: RouterSessionRow, event: TurnEndedEvent): void {
    const attempt = openAttemptOf(tx, session);
    const item = attempt?.inputId ?? null;
    const listed = event.inputs.filter((input) => !event.inferred.includes(input));
    const source = `event:${event.id}`;
    const ref = { sessionId: event.sessionId, turn: event.turn, source };
    if (attempt && item !== null && listed.includes(item)) {
      if (session.mode === 'in-project') creditBuiltinCalls(tx, attempt, session.sessionId, event.turn);
      if (event.outcome === 'completed') {
        reports.replied(tx, attempt, { ...ref, text: event.reply, contextUsage: contextOf(event) });
        return;
      }
      const error = event.error !== null ? { error: event.error } : {};
      if (event.outcome === 'usage_limit')
        reports.failed(tx, attempt, {
          reason: 'usage_limit',
          turn: event.turn,
          sawTurnEnd: true,
          ...error,
          ...(event.limit
            ? {
                limit: {
                  resetsAt: event.limit.resetsAt,
                  continueAt: event.limit.continueAt,
                  manual: event.limit.manual,
                  manualReason: event.limit.manualReason,
                  rearms: event.limit.rearms,
                },
              }
            : {}),
          source,
        });
      else
        reports.failed(tx, attempt, {
          reason: event.outcome === 'interrupted' ? 'interrupted' : 'turn_error',
          sawTurnEnd: true,
          ...error,
          source,
        });
      return;
    }
    reports.stray(tx, session.coordinatorId, { ...ref, text: event.reply });
    if (attempt && item !== null && (event.inferred.includes(item) || event.unattributed.includes(item)))
      reports.uncertain(tx, attempt, source);
  }

  /** The attempt still open, when its input went to this session (it always does: the current one). */
  function openAttemptOf(tx: Tx, session: RouterSessionRow) {
    const attempt = openAttempt(tx, session.coordinatorId);
    return attempt && attempt.routerSession === session.n ? attempt : undefined;
  }

  /**
   * The table of kb/plans/coordinator/coordinator-loop.md「会话包的事件」 for the Router's current session.
   * An input was queued or handed over as the event says (queued, handed, inputs), never as it is now:
   * the event may come late.
   */
  function handleCurrent(tx: Tx, session: RouterSessionRow, event: SessionsEvent): void {
    const source = `event:${event.id}`;
    const attempt = openAttemptOf(tx, session);
    const item = attempt?.inputId ?? null;
    const has = (inputs: string[]) => item !== null && inputs.includes(item);
    switch (event.kind) {
      case 'started':
      case 'recovered':
        reports.running(tx, session.coordinatorId);
        return;
      case 'settled':
        return;
      case 'turn_ended': {
        // in-project: its calls up to this turn first (a later turn's stay for its own end), then the next turn's so far.
        const inProject = session.mode === 'in-project';
        if (inProject) {
          syncRouterItems(tx, session.sessionId, event.turn);
          if (event.turn > (routerSessionById(tx, session.sessionId)?.lastTurn ?? 0))
            setRouterItems(tx, session.coordinatorId, session.n, { lastTurn: event.turn });
        }
        turnEnded(tx, session, event);
        if (inProject) syncRouterItems(tx, session.sessionId, nextTurn(tx, session.sessionId));
        return;
      }
      case 'start_failed':
        if (attempt)
          reports.failed(tx, attempt, { reason: 'start_failed', sawTurnEnd: false, ...errorOf(event.error), source });
        return;
      case 'ended': {
        // A turn with no end (the process gone): its last calls are read now.
        syncRouterItems(tx, session.sessionId, nextTurn(tx, session.sessionId));
        if (!attempt) return;
        const gone = (failure: Failure) => {
          creditGone(tx, session, attempt);
          reports.failed(tx, attempt, failure);
        };
        const { lastEnd } = event;
        // Asked to stop, whatever the reason: what was before the stop failed or was handed over; what came after is queued and comes back.
        if (lastEnd.stopRequested) {
          if (has(lastEnd.failed) || has(lastEnd.handed))
            gone({ reason: 'session_stopped', sawTurnEnd: false, ...errorOf(event.error), source });
          return;
        }
        if (event.reason === 'released') return;
        if (event.reason === 'lost' || event.reason === 'halted') {
          // Queued: the session comes back with it (or waits out the pause, or reports recovery_failed).
          if (has(lastEnd.handed))
            gone({
              reason: event.reason === 'lost' ? 'session_lost' : 'session_halted',
              sawTurnEnd: false,
              ...errorOf(event.error),
              source,
            });
          return;
        }
        if (event.reason === 'failed')
          gone({ reason: 'session_failed', sawTurnEnd: false, ...errorOf(event.error), source });
        return;
      }
      case 'recovery_failed':
        syncRouterItems(tx, session.sessionId, nextTurn(tx, session.sessionId));
        if (attempt && has(event.inputs)) {
          creditGone(tx, session, attempt);
          reports.failed(tx, attempt, {
            reason: 'recovery_failed',
            sawTurnEnd: false,
            ...errorOf(event.error),
            source,
          });
        }
        return;
      case 'waiting':
        if (attempt && has(event.inputs))
          reports.waiting(tx, session.coordinatorId, { wait: event.wait, waitSeq: event.waitSeq, source });
        return;
      case 'resumed':
        // The usage limit's never comes: the Router's session sends nothing on its own.
        if (event.wait !== 'usage_limit' && event.waitSeq !== undefined)
          reports.resumed(tx, session.coordinatorId, event.waitSeq);
        return;
      case 'input_failed':
        if (attempt && event.input === item)
          reports.failed(tx, attempt, {
            reason: 'input_failed',
            sawTurnEnd: false,
            error: event.error.message,
            source,
          });
        return;
      case 'input_unknown':
        if (attempt && event.input === item) reports.uncertain(tx, attempt, source);
        return;
      default: {
        // One added later, to watch only: it must not stop the Router.
        const unknown = event as { sessionId: string; kind: string };
        ctx.log.warn('a sessions event of a kind the Router does not know', {
          sessionId: unknown.sessionId,
          kind: unknown.kind,
        });
      }
    }
  }

  /** The session's device reachable, and what it did meanwhile taken. */
  const upToDate = (tx: Tx, session: RouterSessionRow) =>
    sessions.blocked(session.sessionId, tx) === null && sessions.get(session.sessionId, tx)?.replaying === false;

  // in-project: a turn's calls are seen while it runs. A change may be lost: the three moments above make it up.
  const unsubscribe = sessions.onChange((change) => {
    if (ctx.closed || change.owner !== OWNER || !change.created.length) return;
    try {
      ctx.db.transaction((tx) => {
        const session = routerSessionById(tx, change.sessionId);
        if (!session || session.mode !== 'in-project' || session.endedAt !== null) return;
        if (coordinatorRow(tx, session.coordinatorId)?.status !== 'open') return;
        syncRouterItems(tx, session.sessionId, (session.lastTurn ?? 0) + 1);
      });
    } catch (error) {
      ctx.log.warn("reading an in-project Router's built-in calls failed", {
        sessionId: change.sessionId,
        error: String(error),
      });
    }
  });

  return {
    close: () => unsubscribe(),
    inputDelivered: (tx, sessionId, inputId) => sessions.input(sessionId, inputId, tx)?.delivery === 'delivered',
    deliver(tx, attempt) {
      const session = currentRouterSession(tx, attempt.coordinatorId) ?? openSession(tx, attempt);
      return session ? send(tx, session, attempt) : null;
    },
    replace(tx, attempt) {
      const old = currentRouterSession(tx, attempt.coordinatorId);
      if (old) {
        putAside(tx, old);
        sessions.stop(tx, old.sessionId);
        endRouterSession(tx, old.coordinatorId, old.n, ctx.now());
      }
      const session = openSession(tx, attempt);
      return session ? send(tx, session, attempt) : null;
    },
    rewrite(tx, attempt, text) {
      const session = currentRouterSession(tx, attempt.coordinatorId);
      if (!session || attempt.routerSession !== session.n || attempt.inputId === null) return false;
      return sessions.replaceInput(tx, session.sessionId, attempt.inputId, text);
    },
    interrupt(tx, coordinatorId) {
      const session = currentRouterSession(tx, coordinatorId);
      return !!session && sessions.interrupt(tx, session.sessionId) === 'turn';
    },
    reachable(tx, coordinatorId) {
      const session = currentRouterSession(tx, coordinatorId);
      return !!session && upToDate(tx, session);
    },
    stop(tx, coordinatorId) {
      const session = currentRouterSession(tx, coordinatorId);
      if (session) sessions.stop(tx, session.sessionId);
    },
    retire(tx, coordinatorId) {
      const session = currentRouterSession(tx, coordinatorId);
      if (!session) return;
      putAside(tx, session);
      sessions.stop(tx, session.sessionId);
      endRouterSession(tx, coordinatorId, session.n, ctx.now());
    },
    overdue(tx, attempt: AttemptRow, now) {
      const session = currentRouterSession(tx, attempt.coordinatorId);
      if (!session || attempt.routerSession !== session.n || attempt.inputId === null) return false;
      const input = sessions.input(session.sessionId, attempt.inputId, tx);
      // Not handed over yet (still a command, or kept by the device), or its turn already ended.
      if (!input?.sentAt || input.turn !== null) return false;
      if (!upToDate(tx, session)) return false;
      const from = Math.max(Date.parse(input.sentAt), madeAt);
      return Date.parse(now) - from > ctx.limits.routerTurnTimeoutMs;
    },
    replyOnItsWay(tx, attempt: AttemptRow) {
      const session = currentRouterSession(tx, attempt.coordinatorId);
      if (!session || attempt.routerSession !== session.n || attempt.inputId === null) return false;
      const input = sessions.input(session.sessionId, attempt.inputId, tx);
      return !!input && input.turn !== null && !input.inferred && !input.unattributed;
    },
    usable(tx, coordinatorId) {
      const session = currentRouterSession(tx, coordinatorId);
      if (!session) return true;
      const state = sessions.get(session.sessionId, tx);
      if (!state || state.dead || hasMoved(tx, session, state.cwd)) return false;
      if (state.status !== 'ended') return true;
      return state.endReason !== null && COMES_BACK.includes(state.endReason);
    },
    isCurrent: (tx, coordinatorId, sessionId) => currentRouterSession(tx, coordinatorId)?.sessionId === sessionId,
    snapshots(tx, sessionIds) {
      return new Map(
        [...sessions.states(sessionIds, tx)].map(([id, { agent, model, effort, usage, authSource }]) => [
          id,
          { choice: { agent, model, effort }, usage, authSource },
        ]),
      );
    },
    describe(tx, coordinatorId) {
      const session = currentRouterSession(tx, coordinatorId);
      if (!session) return null;
      const state = sessions.get(session.sessionId, tx);
      const usage = state?.contextUsage ?? null;
      return {
        choice: state ? { agent: state.agent, model: state.model, effort: state.effort } : null,
        contextLimitOverride: session.contextLimitOverride,
        n: session.n,
        sessionId: session.sessionId,
        mode: session.mode,
        contextUsage: usage
          ? { usedTokens: usage.usedTokens, windowTokens: usage.windowTokens, percent: usage.percent }
          : null,
        usedTokens: usage && !usage.estimated ? usage.usedTokens : null,
        idle: !!state && !state.working && state.status !== 'starting' && !state.recovering,
        inTurn: !!state?.inTurn,
        moved: hasMoved(tx, session, state?.cwd),
      };
    },
    currentTurn(tx, coordinatorId) {
      const session = currentRouterSession(tx, coordinatorId);
      return session ? { sessionId: session.sessionId, turn: sessions.currentTurn(session.sessionId, tx) } : null;
    },
    handle(tx, event) {
      const session = routerSessionById(tx, event.sessionId);
      if (!session) return false;
      // A session replaced: whatever it says counts for nothing, and is not recorded.
      if (currentRouterSession(tx, session.coordinatorId)?.sessionId !== event.sessionId) return true;
      if (coordinatorRow(tx, session.coordinatorId)?.status === 'open') handleCurrent(tx, session, event);
      return true;
    },
  };
}
