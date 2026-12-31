import { coordinatorRow } from '../../src/context.ts';
import type { Coordinators } from '../../src/index.ts';
import { currentRouterSession, lastRouterSession } from '../../src/control/router.ts';
import type { Attempt, Delivered, RouterEnv, RouterRun, TurnRef } from '../../src/control/router.ts';
import type { Tx } from '../../src/host.ts';
import type { AttemptRow } from '../../src/schema.ts';
import { endRouterSession, insertRouterSession } from '../../src/store.ts';
import type { FailReason, LimitPlan, RouterMode } from '../../src/types.ts';

// The scripted Router (K18's second implementation, kb/plans/coordinator/coordinator-loop.md「Router 的
// 运行」): deliver only records the attempt and returns a made-up input id. The test then plays it: outside
// any transaction it calls the tools one by one through callTool, then reports one ending. It never calls
// a tool inside deliver: a real Router does not. Its sessions are made-up ids that isCurrent knows.

export type Ending =
  | { replied: string }
  | { failed: FailReason; sawTurnEnd?: boolean; error?: string; limit?: LimitPlan }
  | { uncertain: true }
  | { stray: string };

export interface Script {
  calls?: { tool: string; args?: unknown }[];
  /** Default: replied with "done". */
  end?: Ending;
  /** The ending's transaction is rolled back after the report (nothing of it stays; the attempt is not played). */
  rollback?: boolean;
}

export interface Sent extends Attempt, Delivered {
  played: boolean;
}

export class ScriptedRouter implements RouterRun {
  /** Every attempt it was given, in order. */
  readonly sent: Sent[] = [];
  /** The tokens a session used, as the test says (none: not observed). */
  readonly usedTokens = new Map<string, number>();
  /** Sessions the test says cannot be used any more. */
  readonly unusable = new Set<string>();
  /** The sessions it was asked to interrupt, in order. */
  readonly interrupts: string[] = [];
  /** A turn's time limit (the package's default): an attempt not played this long after it was taken is overdue. */
  turnTimeoutMs = 30 * 60_000;
  /** When each input was taken (ms), by its id. */
  private readonly handedAt = new Map<string, number>();
  private env?: RouterEnv;
  private coordinators?: Coordinators;
  private sessionsMade = 0;
  private items = 0;
  private readonly turns = new Map<string, number>();

  /** Given to createCoordinators as its router. */
  readonly factory = (env: RouterEnv): RouterRun => {
    this.env = env;
    return this;
  };

  bind(coordinators: Coordinators): void {
    this.coordinators = coordinators;
  }

  inputDelivered(_tx: Tx, sessionId: string, inputId: string) {
    return this.sent.some((s) => s.sessionId === sessionId && s.inputId === inputId);
  }

  deliver(tx: Tx, attempt: Attempt): Delivered {
    const session = currentRouterSession(tx, attempt.coordinatorId) ?? this.open(tx, attempt.coordinatorId);
    return this.take(attempt, session.n, session.sessionId);
  }

  replace(tx: Tx, attempt: Attempt): Delivered {
    const old = currentRouterSession(tx, attempt.coordinatorId);
    if (old) endRouterSession(tx, attempt.coordinatorId, old.n, this.now());
    const session = this.open(tx, attempt.coordinatorId, attempt.mode);
    return this.take(attempt, session.n, session.sessionId);
  }

  /** What it was given has gone. */
  rewrite(): boolean {
    return false;
  }

  stop(): void {}

  interrupt(tx: Tx, coordinatorId: string): boolean {
    const session = currentRouterSession(tx, coordinatorId);
    if (!session) return false;
    this.need().afterCommit(() => this.interrupts.push(session.sessionId));
    return true;
  }

  reachable(): boolean {
    return true;
  }

  retire(tx: Tx, coordinatorId: string): void {
    const session = currentRouterSession(tx, coordinatorId);
    if (session) endRouterSession(tx, coordinatorId, session.n, this.now());
  }

  overdue(tx: Tx, attempt: AttemptRow, now: string): boolean {
    const session = currentRouterSession(tx, attempt.coordinatorId);
    if (!session || attempt.routerSession !== session.n || attempt.inputId === null) return false;
    const sent = this.sent.find((s) => s.inputId === attempt.inputId);
    const at = this.handedAt.get(attempt.inputId);
    return !!sent && !sent.played && at !== undefined && Date.parse(now) - at > this.turnTimeoutMs;
  }

  /** A play reports in the same step: no turn's end is ever on its way. */
  replyOnItsWay(): boolean {
    return false;
  }

  usable(tx: Tx, coordinatorId: string): boolean {
    const session = currentRouterSession(tx, coordinatorId);
    return !session || !this.unusable.has(session.sessionId);
  }

  isCurrent(tx: Tx, coordinatorId: string, sessionId: string): boolean {
    return currentRouterSession(tx, coordinatorId)?.sessionId === sessionId;
  }

  currentTurn(tx: Tx, coordinatorId: string): TurnRef | null {
    const session = currentRouterSession(tx, coordinatorId);
    return session ? { sessionId: session.sessionId, turn: (this.turns.get(session.sessionId) ?? 0) + 1 } : null;
  }

  private choice(id: string) {
    return this.sent.find((s) => s.sessionId === id)?.choice;
  }

  snapshots(_tx: Tx, ids: string[]) {
    return new Map(
      ids.flatMap((id) => {
        const choice = this.choice(id);
        return choice ? [[id, { choice }] as const] : [];
      }),
    );
  }

  describe(tx: Tx, coordinatorId: string) {
    const session = currentRouterSession(tx, coordinatorId);
    if (!session) return null;
    const usedTokens = this.usedTokens.get(session.sessionId) ?? null;
    const contextUsage = usedTokens === null ? null : { usedTokens, windowTokens: 1_000_000, percent: null };
    return {
      choice: this.choice(session.sessionId) ?? null,
      n: session.n,
      sessionId: session.sessionId,
      mode: session.mode,
      contextLimitOverride: session.contextLimitOverride,
      contextUsage,
      usedTokens,
      idle: true,
      inTurn: false,
      moved: false,
    };
  }

  /** The attempts not played yet. */
  unplayed(): Sent[] {
    return this.sent.filter((sent) => !sent.played);
  }

  /** Plays an attempt (the oldest not played): its calls, then its ending, each in a transaction of its own. */
  play(script: Script = {}, which?: Sent): Sent {
    const sent = which ?? this.unplayed()[0];
    if (!sent) throw new Error('the scripted Router has nothing to play');
    sent.played = true;
    const env = this.need();
    for (const call of script.calls ?? [])
      this.need('coordinators').callTool(
        { coordinatorId: sent.coordinatorId, sessionId: sent.sessionId },
        call.tool,
        call.args ?? {},
      );
    const end = script.end ?? { replied: 'done' };
    const turn = (this.turns.get(sent.sessionId) ?? 0) + 1;
    const ref = { sessionId: sent.sessionId, turn };
    const report = this.ending(env, sent, end, ref);
    const rolledBack = new Error('rolled back by the script');
    try {
      env.transaction((tx) => {
        report(tx);
        if (script.rollback) throw rolledBack;
      });
    } catch (error) {
      if (error !== rolledBack) throw error;
      sent.played = false;
      return sent;
    }
    if ('replied' in end || 'stray' in end || ('failed' in end && end.sawTurnEnd)) this.turns.set(sent.sessionId, turn);
    return sent;
  }

  /** The attempt's input is kept: the device cannot be reached (a report of its own). */
  waiting(sent: Sent, wait: 'device_offline' | 'claude_halted', waitSeq: number): void {
    const env = this.need();
    env.db.transaction((tx) => env.reports.waiting(tx, sent.coordinatorId, { wait, waitSeq }));
  }

  /** That wait is over. */
  resumed(sent: Sent, waitSeq: number): void {
    const env = this.need();
    env.db.transaction((tx) => env.reports.resumed(tx, sent.coordinatorId, waitSeq));
  }

  private ending(env: RouterEnv, sent: Sent, end: Ending, ref: TurnRef): (tx: Tx) => void {
    return (tx) => {
      if ('replied' in end) env.reports.replied(tx, sent, { ...ref, text: end.replied, contextUsage: null });
      else if ('failed' in end)
        env.reports.failed(tx, sent, {
          reason: end.failed,
          sawTurnEnd: end.sawTurnEnd ?? false,
          ...(end.error !== undefined ? { error: end.error } : {}),
          ...(end.limit ? { limit: end.limit } : {}),
        });
      else if ('uncertain' in end) env.reports.uncertain(tx, sent);
      else env.reports.stray(tx, sent.coordinatorId, { ...ref, text: end.stray });
    };
  }

  private open(tx: Tx, coordinatorId: string, mode: RouterMode = 'isolated') {
    const n = (lastRouterSession(tx, coordinatorId)?.n ?? 0) + 1;
    const row = {
      coordinatorId,
      n,
      sessionId: `scripted-${++this.sessionsMade}`,
      mode,
      startedAt: this.now(),
    };
    return insertRouterSession(tx, row);
  }

  private take(attempt: Attempt, session: number, sessionId: string): Delivered {
    const delivered = { session, sessionId, inputId: `scripted-input-${++this.items}` };
    const choice =
      attempt.choice ??
      this.choice(sessionId) ??
      coordinatorRow(this.need().db, attempt.coordinatorId)!.defaults.router;
    this.need().afterCommit(() => {
      this.sent.push({ ...attempt, ...delivered, choice, played: false });
      this.handedAt.set(delivered.inputId, Date.parse(this.now()));
    });
    return delivered;
  }

  private now(): string {
    return this.need().now();
  }

  private need(): RouterEnv;
  private need(what: 'coordinators'): Coordinators;
  private need(what?: 'coordinators'): RouterEnv | Coordinators {
    if (what === 'coordinators') {
      if (!this.coordinators) throw new Error('bind the scripted Router to its coordinators first');
      return this.coordinators;
    }
    if (!this.env) throw new Error('the scripted Router was not given to createCoordinators');
    return this.env;
  }
}
