// The local runner (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md「新模块」, question 5, D8): the
// SessionRunner of the sessions package when it runs on this device. Each call goes to the SessionManager (the
// only one since B10), checked the way the dispatcher checks a command from the server: the call's schema
// (the package's localCommandSchema for session.*, the protocol's for the rest), shutting down, Claude's pause,
// the Claude API credentials that could not be recovered at start.
//
// Its EventLog keeps nothing (D8): the package's store is these sessions' event log. Each event goes to the
// package as it comes (handleEvent). What a disk log would note on the side is in as_runs: a row per running
// process (its pid, and whether Claude's pause is ending it); a row left at start means the process went
// without a session.ended, which recoverRuns makes up.
import { eq, inArray } from 'drizzle-orm';
import { commandSchema, type AgentId, type CommandName, type CommandPayload, type JsonObject } from '@vibench/protocol';
import {
  asRuns,
  asSessions,
  localCommandSchema,
  type GitStatus,
  type LocalCommandName,
  type LocalCommandPayload,
  type RunnerResult,
  type SessionEvent,
  type SessionRunner,
  type Sessions,
  type SessionsDb,
} from '@vibench/sessions';
import type { ClaudeGuard } from './agents/claude/guard.ts';
import { CLAUDE_AUTH_UNAVAILABLE, claudeKeyRedactor } from './agents/claude/auth.ts';
import { sessionEnvironment } from './agents/environment.ts';
import type { TerminalEnvironment } from './agents/terminal-environment.ts';
import type { DriverRegistry } from './agents/registry.ts';
import { attachmentStat, attachmentWrite } from './commands/attachments.ts';
import { fsReadBytes, fsStat } from './commands/fs.ts';
import { repoStatus } from './commands/repo.ts';
import { CommandError } from './errors.ts';
import { EventLog } from './event-log.ts';
import type { Logger } from './log.ts';
import { assertReachable, type AgentDeadlines, type PrivacyOptions } from './privacy.ts';
import { SessionManager, type SessionPlace } from './session-manager.ts';

/** What the runner calls like a command: the package's session calls and the protocol's commands it shares. */
type CallName = LocalCommandName | CommandName;
type CallPayload<Name extends CallName> = Name extends LocalCommandName
  ? LocalCommandPayload<Name>
  : Name extends CommandName
    ? CommandPayload<Name>
    : never;

export interface LocalRunnerOptions {
  /** This dispatcher: the sessions' device. */
  deviceId: string;
  db: SessionsDb;
  drivers: DriverRegistry;
  terminal?: Pick<TerminalEnvironment, 'ready' | 'refresh'>;
  guard: ClaudeGuard;
  log: Logger;
  privacy: PrivacyOptions;
  deadlines: AgentDeadlines;
  place: SessionPlace;
  attachmentRoot: string;
  /** The dispatcher's: a process now names its session in the process records (orphans.ts). */
  claim(pid: number, agent: AgentId, sessionId: string): void;
  /** The dispatcher is going away: no start goes. */
  stopping(): boolean;
  /** Claude API credentials left by an earlier process could not be removed: no start with a key (claude-safety.md). */
  claudeAuthReapFailed(): boolean;
  /** The store or the package threw while taking what a process reported (D22): the device's sessions go down. */
  onFailure(error: unknown): void;
  /** The clock of the events' ts (tests). */
  now?: () => Date;
}

export class LocalRunner implements SessionRunner {
  readonly events: EventLog;
  readonly manager: SessionManager;
  private sessions?: Sessions;
  private failed = false;
  private readonly awaitingTerminal = new Map<string, Promise<void>>();

  constructor(private readonly options: LocalRunnerOptions) {
    this.events = new EventLog(options.now);
    this.manager = new SessionManager(
      options.drivers,
      this.events,
      options.log,
      options.privacy,
      options.deadlines,
      (pid, agent, sessionId) => this.claim(pid, agent, sessionId),
      options.place,
    );
  }

  /** The package made with this runner: from now on each event goes to it as it comes. */
  attach(sessions: Sessions): void {
    this.sessions = sessions;
    this.events.online((event) => this.handle(event));
  }

  /**
   * At start, before the package tidies up after the restart (question 5): each run the previous process left
   * in as_runs ended without a word. Its session.ended is made up (halted when Claude's pause was ending it,
   * otherwise lost) and numbered after the store's, so that the input it was working on is handed back as the
   * work that was lost, not left unknown. A session already ended (its end went in, the row did not go) gets none.
   */
  recoverRuns(): void {
    const { db } = this.options;
    for (const run of db.select().from(asRuns).all()) {
      const row = db
        .select({ status: asSessions.status, lastSeq: asSessions.lastSeq })
        .from(asSessions)
        .where(eq(asSessions.id, run.sessionId))
        .get();
      if (row && row.status !== 'ended') {
        this.events.begin(run.sessionId, row.lastSeq + 1);
        this.events.append(run.sessionId, 'session.ended', { reason: run.halted ? 'halted' : 'lost' });
      }
      if (this.failed) return;
      db.delete(asRuns).where(eq(asRuns.sessionId, run.sessionId)).run();
    }
  }

  /** Claude's pause: the intent goes into as_runs first, then the processes are ended (claude-safety.md). */
  async haltClaude(): Promise<void> {
    try {
      const { db } = this.options;
      const claude = db.select({ id: asSessions.id }).from(asSessions).where(eq(asSessions.agent, 'claude'));
      db.update(asRuns).set({ halted: true }).where(inArray(asRuns.sessionId, claude)).run();
    } catch (error) {
      this.fail(error);
    }
    await this.manager.haltClaude();
  }

  /** Nothing more goes to the package, and no start is taken: the device's sessions are going down (D22). */
  abandon(): void {
    this.failed = true;
    this.manager.storageUnavailable();
  }

  start(_deviceId: string, payload: LocalCommandPayload<'session.start'>): Promise<RunnerResult> {
    const redact = credentialsRedactor(payload);
    return this.run(
      'session.start',
      payload,
      async (start) => {
        const { terminal } = this.options;
        if (terminal) {
          const ready = terminal.ready;
          this.awaitingTerminal.set(start.sessionId, ready);
          await ready;
          this.awaitingTerminal.delete(start.sessionId);
        }
        if (this.options.stopping()) throw new CommandError('shutting_down', 'dispatcher is shutting down');
        if (start.agent === 'claude') {
          this.options.guard.assertAllowed();
          if (this.options.claudeAuthReapFailed() && start.claudeAuth?.mode === 'api_key')
            throw new CommandError('capability_unavailable', CLAUDE_AUTH_UNAVAILABLE);
        }
        const lastSeq = this.lastSeqOf(start.sessionId);
        await this.manager.start({
          ...start,
          firstSeq: Math.max(start.firstSeq ?? 1, lastSeq + 1),
          env: sessionEnvironment(start.env, this.options.place.vibenchHome, start.agent),
        });
        terminal?.refresh();
        return undefined;
      },
      redact,
    );
  }

  send(_deviceId: string, payload: LocalCommandPayload<'session.send'>): Promise<RunnerResult> {
    return this.run('session.send', payload, async (send) => {
      if (this.manager.isClaude(send.sessionId)) this.options.guard.assertAllowed();
      await this.manager.send(send);
      return undefined;
    });
  }

  interrupt(_deviceId: string, sessionId: string): Promise<RunnerResult> {
    return this.run('session.interrupt', { sessionId }, async (interrupt) => {
      await this.manager.interrupt(interrupt);
      return undefined;
    });
  }

  stop(_deviceId: string, sessionId: string): Promise<RunnerResult> {
    return this.run('session.stop', { sessionId }, async (stop) => {
      // On the same promise start resumes first and registers with the manager, which handles a stop during open.
      const ready = this.awaitingTerminal.get(stop.sessionId);
      if (ready) await ready;
      await this.manager.stop(stop);
      return undefined;
    });
  }

  answer(_deviceId: string, sessionId: string, requestId: string, response: JsonObject): Promise<RunnerResult> {
    return this.run('session.answer', { sessionId, requestId, response }, async (answer) => {
      if (this.manager.isClaude(answer.sessionId)) this.options.guard.assertAllowed();
      await this.manager.answer(answer);
      return undefined;
    });
  }

  /** Behind Claude's pause as a send is: the compaction is an input to the Agent (the driver sends /compact). */
  compact(_deviceId: string, sessionId: string): Promise<RunnerResult> {
    return this.run('session.compact', { sessionId }, async (compact) => {
      if (this.manager.isClaude(compact.sessionId)) this.options.guard.assertAllowed();
      await this.manager.compact(compact);
      return undefined;
    });
  }

  /** Not behind Claude's pause, as the dispatcher's session.stop_task is not: it only takes work away. */
  stopTask(_deviceId: string, sessionId: string, taskId: string): Promise<RunnerResult> {
    return this.run('session.stop_task', { sessionId, taskId }, async (stopTask) => {
      await this.manager.stopTask(stopTask);
      return undefined;
    });
  }

  gitStatus(_deviceId: string, path: string): Promise<RunnerResult<GitStatus>> {
    return this.run('repo.status', { path }, async (status) => {
      // git in a repository behind a waiting privacy prompt would hang (as the dispatcher's repo.status).
      await assertReachable([status.path], this.options.privacy);
      const { currentBranch, head, dirty } = await repoStatus(status);
      return { currentBranch, head, dirty };
    });
  }

  statAttachment(_deviceId: string, ref: Parameters<SessionRunner['statAttachment']>[1]) {
    return this.run('attachment.stat', ref, async (stat) => {
      const { path, present } = await attachmentStat(stat, this.options.attachmentRoot);
      return { path, present };
    });
  }

  writeAttachment(_deviceId: string, chunk: Parameters<SessionRunner['writeAttachment']>[1]) {
    const { bytes, ...rest } = chunk;
    return this.run('attachment.write', { ...rest, base64: Buffer.from(bytes).toString('base64') }, async (write) => {
      const { path, complete } = await attachmentWrite(write, this.options.attachmentRoot);
      return { path, complete };
    });
  }

  statPath(_deviceId: string, request: { path: string; hash?: boolean }) {
    return this.run('fs.stat', request, async (stat) => {
      const { size, modifiedAt, sha256 } = await fsStat(stat);
      return { size, modifiedAt, ...(sha256 === undefined ? {} : { sha256 }) };
    });
  }

  readBytes(_deviceId: string, request: { path: string; offset: number; length: number }) {
    return this.run('fs.readBytes', request, async (read) => {
      const { size, modifiedAt, base64, eof } = await fsReadBytes(read);
      return { size, modifiedAt, bytes: new Uint8Array(Buffer.from(base64, 'base64')), eof };
    });
  }

  /** The processes are here, the commands run in this process. */
  online(): boolean {
    return true;
  }

  /**
   * A command as the dispatcher runs one from the server, its outcome as the package's result, never a
   * rejection. A payload that breaks the protocol is not run, as the server's gateway does not send it
   * (invalid_command, with the problems).
   */
  private async run<Name extends CallName, T>(
    name: Name,
    payload: CallPayload<Name>,
    body: (payload: CallPayload<Name>) => Promise<T>,
    redact: (text: string) => string = (text) => text,
  ): Promise<RunnerResult<T>> {
    // The session calls are the package's own (localCommandSchema); the rest are commands of the protocol.
    const envelope = { kind: 'command', id: 'local', name, payload };
    const command = name.startsWith('session.') ? localCommandSchema.safeParse(envelope) : commandSchema.safeParse(envelope);
    if (!command.success) {
      const detail = command.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
      this.options.log.warn('refused a command of the device’s sessions that breaks the protocol', { name, problem: redact(detail) });
      return { ok: false, error: { code: 'invalid_command', message: '命令不符合协议，没有发出', detail: redact(detail) } };
    }
    const parsed = command.data.payload as CallPayload<Name>;
    try {
      return { ok: true, value: await body(parsed) };
    } catch (error) {
      const failure = errorOf(error, redact);
      if (!(error instanceof CommandError))
        this.options.log.error('a command of the device’s sessions threw', {
          name,
          stack: redact(error instanceof Error ? (error.stack ?? error.message) : String(error)),
        });
      this.options.log.warn('a command of the device’s sessions failed', { name, error: failure });
      return { ok: false, error: failure };
    }
  }

  private handle(event: SessionEvent): void {
    if (this.failed) return;
    try {
      this.sessions!.handleEvent(this.options.deviceId, event);
      if (event.name === 'session.ended')
        this.options.db.delete(asRuns).where(eq(asRuns.sessionId, event.sessionId)).run();
    } catch (error) {
      this.fail(error);
    }
  }

  /**
   * What the store has of the session's events: a start numbers its events after it (question 5), the package
   * drops what is not. A store that cannot be read takes the device's sessions down (D22): no start goes.
   */
  private lastSeqOf(sessionId: string): number {
    if (this.failed) throw new CommandError('store_unavailable', 'the sessions of this device cannot run');
    try {
      return (
        this.options.db.select({ lastSeq: asSessions.lastSeq }).from(asSessions).where(eq(asSessions.id, sessionId)).get()
          ?.lastSeq ?? 0
      );
    } catch (error) {
      this.fail(error);
      throw new CommandError('store_unavailable', 'the sessions of this device cannot run: the store failed');
    }
  }

  /** A process is there: its row, halted already when Claude's pause is ending things. */
  private claim(pid: number, agent: AgentId, sessionId: string): void {
    this.options.claim(pid, agent, sessionId);
    if (this.failed) return;
    try {
      const halted = agent === 'claude' && this.options.guard.snapshot.state !== 'clear';
      this.options.db
        .insert(asRuns)
        .values({ sessionId, pid, halted })
        .onConflictDoUpdate({ target: asRuns.sessionId, set: { pid, halted } })
        .run();
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.options.onFailure(error);
  }
}

/**
 * Hides the credentials a command carries (issue-on-sessions.md「逻辑变动」6A): sessions.open's credential and
 * cliCredential, the Claude API key, and the two credentials session.start puts in the Agent's environment. A log
 * line or an error's text that may quote the command goes through it. Any payload, a malformed one too.
 */
export function credentialsRedactor(payload: unknown): (text: string) => string {
  const carried = (payload ?? {}) as {
    credential?: unknown;
    cliCredential?: unknown;
    env?: { VIBENCH_SESSION_AUTH?: unknown; VIBENCH_MCP_TOKEN?: unknown } | null;
    claudeAuth?: { apiKey?: unknown } | null;
  };
  const redactors = [
    carried.credential,
    carried.cliCredential,
    carried.env?.VIBENCH_SESSION_AUTH,
    carried.env?.VIBENCH_MCP_TOKEN,
    carried.claudeAuth?.apiKey,
  ]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    // A credential inside a longer one: the longer goes first.
    .sort((a, b) => b.length - a.length)
    .map(claudeKeyRedactor);
  return (text) => redactors.reduce((clean, redact) => redact(clean), text);
}

/** A CommandError's code, message and detail; anything else is internal_error, as the dispatcher answers it. */
function errorOf(error: unknown, redact: (text: string) => string): { code: string; message: string; detail?: string } {
  if (error instanceof CommandError)
    return {
      code: error.code,
      message: redact(error.message),
      ...(error.detail !== undefined && { detail: redact(error.detail) }),
    };
  return { code: 'internal_error', message: redact(error instanceof Error ? error.message : String(error)) };
}
