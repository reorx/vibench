import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type {
  AgentInspection,
  AgentUpdateReport,
  AgentVersionReport,
  JsonObject,
  McpServer,
  ResumeHandle,
  SessionImage,
} from '@vibench/protocol';
import { CommandError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { RecordProcess } from '../../orphans.ts';
import { agentEnvironment } from '../environment.ts';
import type { AgentDriver, AgentSession, EventListener, OpenOptions } from '../interface.ts';
import { DriverStartError } from '../interface.ts';
import { killGuard } from '../kill-guard.ts';
import { agentVersion, updateAgent, type CommandLine } from '../maintenance.ts';
import { assertMcpCredentials } from '../mcp.ts';
import { codexReleases } from '../releases.ts';
import { startRecorded } from '../run-command.ts';
import { RpcError, StdioTransport, type ProcessExit, type RpcTransport, type TransportFactory } from './transport.ts';
import {
  readLifecycle,
  startedTurn,
  steeredTurn,
  type Lifecycle,
  type NativeMessage,
  type NativeQuestion,
} from './contracts.ts';
import { asked, checkOpenedThread, commandPath, initialize, openThread, rpcFailure } from './handshake.ts';
import { readCodexStart } from './context-start.ts';
import { CodexInspector } from './inspect.ts';

export class CodexDriver implements AgentDriver {
  readonly agent = 'codex' as const;
  private readonly inspector: CodexInspector;

  constructor(
    private readonly path: () => string | undefined,
    private readonly factory: TransportFactory = (path, handlers, env, config) =>
      new StdioTransport(path, handlers, env, undefined, undefined, config),
    /** For the processes of version and update; the app-server's are the factory's. */
    private readonly record?: RecordProcess,
    /** Where the latest version is published; tests give their own. */
    private readonly releases?: string,
    accountWaitMs?: number,
    /** Where the pkill and killall of the sessions are kept (kill-guard.ts); without it they are the system's. */
    private readonly guards?: { log: Logger; stateDir: string },
  ) {
    this.inspector = new CodexInspector(path, factory, accountWaitMs);
  }

  version(signal: AbortSignal): Promise<AgentVersionReport> {
    return agentVersion(this.commandLine(), signal);
  }

  update(signal: AbortSignal): Promise<AgentUpdateReport> {
    return updateAgent(this.commandLine(), signal);
  }

  private commandLine(): CommandLine {
    const inherited = agentEnvironment();
    // Its installer writes to the user's shell profile when the directory it installs into is not on PATH.
    const installDir = inherited.CODEX_INSTALL_DIR || join(inherited.HOME || homedir(), '.local', 'bin');
    return {
      agent: this.agent,
      path: this.path(),
      start: startRecorded(this.agent, this.record),
      env: { ...inherited, PATH: [inherited.PATH, installDir].filter(Boolean).join(delimiter) },
      latest: codexReleases(this.releases),
    };
  }

  inspect(signal: AbortSignal): Promise<AgentInspection> {
    return this.inspector.inspect(signal);
  }

  close(): Promise<void> {
    return this.inspector.close();
  }

  assertSupported(options: OpenOptions): void {
    if (options.permissions !== 'full')
      throw new CommandError(
        'capability_unavailable',
        `Codex sessions with ${options.permissions} permissions are not supported`,
      );
    if (options.builtinTools === 'read_bash_write')
      throw new CommandError('capability_unavailable', 'Codex sessions cannot take builtinTools read_bash_write');
  }

  create(options: OpenOptions, listener: EventListener) {
    return this.open(options, listener);
  }

  resume(handle: ResumeHandle, options: OpenOptions, listener: EventListener) {
    if (handle.agent !== this.agent) throw new CommandError('invalid_command', 'resume agent mismatch');
    return this.open(options, listener, handle.agentSessionId);
  }

  private async open(options: OpenOptions, listener: EventListener, resumeId?: string): Promise<AgentSession> {
    this.assertSupported(options);
    assertMcpCredentials(options.mcpServers, options.env);
    const path = this.path();
    if (!path) throw new CommandError('agent_not_found', 'codex was not found; set codex_path');
    const guard = this.guards && killGuard(agentEnvironment(options.env), this.guards.log, this.guards.stateDir);
    const session = new CodexSession(
      path,
      this.factory,
      guard?.PATH === undefined ? options : { ...options, env: { ...options.env, ...guard } },
      listener,
      guard?.PATH?.split(delimiter)[0],
      this.guards?.log,
    );
    try {
      await session.open(resumeId);
      return session;
    } catch (error) {
      // A process whose exit cannot be confirmed stays owned by the SessionManager, which can stop it later.
      await session.stop().catch((cleanup) => {
        throw new DriverStartError(
          'spawn_failed',
          `Codex initialization failed and cleanup was not confirmed: ${String(error)}`,
          String(cleanup),
          session,
        );
      });
      throw error;
    }
  }
}

/**
 * The MCP servers as `-c` arguments of this session's app-server: one process per session, so the
 * process's config is the session's, and a resume starts a new process with them again. The value is
 * a TOML string; the credential is only the name of the variable Codex reads from its environment.
 */
export function mcpConfigArgs(servers: readonly McpServer[] | undefined, timeoutMs?: number): string[] {
  return (servers ?? []).flatMap((server) => [
    '-c',
    `mcp_servers.${server.name}.url=${JSON.stringify(server.url)}`,
    ...(server.required ? ['-c', `mcp_servers.${server.name}.required=true`] : []),
    ...(server.bearerTokenEnv !== undefined
      ? ['-c', `mcp_servers.${server.name}.bearer_token_env_var=${JSON.stringify(server.bearerTokenEnv)}`]
      : []),
    // Behind the MCP relay: Codex's own limit (300 s) would cut a held call.
    ...(timeoutMs !== undefined ? ['-c', `mcp_servers.${server.name}.tool_timeout_sec=${Math.ceil(timeoutMs / 1000)}`] : []),
  ]);
}

interface PendingRequest {
  /** The native JSON-RPC id the answer goes back to. */
  id: string | number;
  turnId?: string;
  /** Only for requestUserInput: the questions a complete answer covers. */
  questions?: NativeQuestion[];
}

/**
 * One app-server process and its thread. Inputs go out one at a time; an interrupt is a barrier for
 * the inputs queued after it. The active and completed turns, the pending native requests and the
 * exit are all kept here, and every decision about sending is made from them.
 */
class CodexSession implements AgentSession {
  private readonly rpc: RpcTransport;
  private threadId?: string;
  private model?: string;
  private effort: string | null = null;
  /** The turn Codex is running: input steers it rather than starting another. */
  private active?: string;
  private readonly completed = new Set<string>();
  /** Output that arrives before the thread is open waits, so that started is the first event. */
  private buffered: NativeMessage[] = [];
  private readonly pending = new Map<string, PendingRequest>();
  private closed = false;
  private headerPath?: string;
  private started = false;
  private stopping?: Promise<void>;
  /** The end of the input queue. */
  private sends: Promise<void> = Promise.resolve();
  private interruptBarrier: Promise<void> = Promise.resolve();
  private compaction?: {
    id?: string;
    started: ReturnType<typeof Promise.withResolvers<void>>;
    ended: ReturnType<typeof Promise.withResolvers<void>>;
  };
  /** The turn the last accepted interrupt targeted, until another turn starts. */
  private interruptTurn?: string;
  /** Inputs waiting for an interrupted turn to end. */
  private readonly waiters = new Set<() => void>();

  constructor(
    path: string,
    factory: TransportFactory,
    private readonly options: OpenOptions,
    private readonly listener: EventListener,
    /** The directory of the session's own pkill and killall, first on the PATH of the process. */
    private readonly guardDir?: string,
    private readonly log?: Logger,
  ) {
    this.rpc = factory(
      path,
      { message: (message) => this.receive(message), exit: (exit) => this.exited(exit) },
      options.env,
      mcpConfigArgs(options.mcpServers, options.mcpToolTimeoutMs),
    );
    if (this.rpc.pid) this.listener({ type: 'spawned', pid: this.rpc.pid });
  }

  /** Only for a session that runs commands, and has a pkill of its own for them. */
  private async commandPath(): Promise<string | undefined> {
    if (this.guardDir === undefined || this.options.builtinTools === 'none') return undefined;
    const path = await commandPath(this.rpc, this.guardDir, this.options.signal);
    if (path === undefined) this.log?.warn('pkill and killall of this session are not guarded', { codex: 'no PATH with them' });
    return path;
  }

  async open(resumeId?: string): Promise<void> {
    await initialize(this.rpc, this.options.signal);
    const opened = await openThread(this.rpc, this.options, resumeId, asked(this.commandPath()));
    if (this.closed) throw new CommandError('agent_disconnected', 'Codex exited while opening');
    checkOpenedThread(opened, this.options, resumeId);
    this.threadId = opened.thread.id;
    this.headerPath = opened.thread.path ?? undefined;
    this.model = opened.model;
    this.effort = opened.reasoningEffort;
    this.started = true;
    this.listener({
      type: 'started',
      agentSessionId: this.threadId,
      cwd: opened.cwd,
      model: this.model,
      ...(this.effort ? { effort: this.effort } : {}),
      ...(opened.thread.path ? { transcriptPath: opened.thread.path } : {}),
    });
    for (const message of this.buffered) this.receive(message);
    this.buffered = [];
  }

  send(text: string, images?: SessionImage[], inputId?: string): Promise<void> {
    // An interrupt requested before this input finishes first. The input then waits for the
    // interrupted turn to end: steering that turn would hand the input to a turn being cancelled.
    const barrier = this.interruptBarrier;
    const compacted = this.compaction?.ended.promise;
    const sent = this.sends.then(async () => {
      await barrier;
      if (compacted) await compacted;
      if (this.interruptTurn) await this.waitForTurn(this.interruptTurn);
      await this.sendNow(text, images ?? [], inputId);
    });
    // A failed input does not hold back the inputs queued after it.
    this.sends = sent.catch(() => {});
    return sent;
  }

  compact(): Promise<void> {
    if (this.compaction) return Promise.reject(new CommandError('invalid_command', 'Already compacting'));
    const turn = { started: Promise.withResolvers<void>(), ended: Promise.withResolvers<void>() };
    this.compaction = turn;
    const barrier = this.interruptBarrier;
    const accepted = this.sends.then(async () => {
      await barrier;
      if (this.closed || this.stopping) throw new CommandError('session_not_found', 'Codex session is closed');
      if (this.active) throw new CommandError('invalid_command', 'Codex turn is active');
      const receipt = await this.rpc.request('thread/compact/start', { threadId: this.threadId });
      if (!receipt || typeof receipt !== 'object' || Object.keys(receipt).length)
        throw new CommandError('send_unknown', 'Unexpected Codex compaction receipt');
    }).catch(error => {
      this.finishCompaction();
      if (error instanceof RpcError) throw rpcFailure(error, 'thread/compact/start');
      if (error instanceof CommandError) throw error;
      throw new CommandError('send_unknown', String(error));
    });
    this.sends = accepted.catch(() => {});
    return accepted;
  }

  private finishCompaction(): void {
    this.compaction?.started.resolve();
    this.compaction?.ended.resolve();
    this.compaction = undefined;
  }

  private async sendNow(text: string, images: SessionImage[], inputId?: string): Promise<void> {
    if (this.closed || this.stopping)
      throw new CommandError('session_not_found', 'Codex session is closed; input was not sent');
    for (const { path } of images)
      if (!existsSync(path)) throw new CommandError('path_not_found', `image does not exist: ${path}`);
    const target = this.active;
    const method = target ? 'turn/steer' : 'turn/start';
    // localImage is in the UserInput of codex 0.166.0 (generate-ts). A Codex without it rejects the
    // whole input, which is a definite failure: the text is never resent without the images.
    const input = [{ type: 'text', text }, ...images.map(({ path }) => ({ type: 'localImage', path }))];
    const params = target
      ? { threadId: this.threadId, expectedTurnId: target, input }
      : {
          threadId: this.threadId,
          input,
          collaborationMode: {
            mode: this.options.planMode ? 'plan' : 'default',
            settings: { model: this.model, reasoning_effort: this.effort, developer_instructions: null },
          },
        };
    let receipt: unknown;
    try {
      receipt = await this.rpc.request(
        method,
        inputId === undefined ? params : { ...params, clientUserMessageId: inputId },
      );
    } catch (error) {
      // Verified against 0.161.0: this rejection guarantees that no input was accepted, so the input
      // starts a turn instead. It only speaks for the turn that was steered: if turn B became active
      // meanwhile, input meant for the old turn A must not be redirected into B.
      if (target && isRejection(error, 'no active turn to steer') && (!this.active || this.active === target)) {
        this.active = undefined;
        return this.sendNow(text, images, inputId);
      }
      // A native error is definite. Anything else (timeout, disconnection) leaves acceptance unknown,
      // and the input is never sent again.
      if (error instanceof RpcError) throw rpcFailure(error, method);
      throw new CommandError('send_unknown', `Codex input acceptance unknown: ${String(error)}`);
    }
    const turn = target ? steeredTurn(receipt) : startedTurn(receipt);
    if (!turn || (target && turn !== target))
      throw new CommandError('send_unknown', `Codex ${method} returned an unexpected turn receipt; do not resend`);
    // turn/completed can arrive before the turn/start receipt; a finished turn must not become active again.
    if (!target && !this.completed.has(turn)) this.active = turn;
  }

  interrupt(): Promise<void> {
    // A turn/start still in flight has no turn id yet, so the sends queued before this interrupt finish first.
    const priorSends = this.compaction?.started.promise ?? this.sends;
    const interrupted = this.interruptBarrier.then(async () => {
      await priorSends;
      if (this.closed || !this.active) return;
      const id = this.active;
      this.interruptTurn = id;
      try {
        await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId: id });
      } catch (error) {
        // Verified race: the turn ended before the interrupt arrived, which is the idle case and not a failure.
        if (isRejection(error, 'no active turn to interrupt')) {
          if (this.active === id) this.active = undefined;
          if (this.interruptTurn === id) this.interruptTurn = undefined;
          return;
        }
        throw rpcFailure(error, 'turn/interrupt');
      }
    });
    // Later inputs wait on the barrier; a failed interrupt must not keep them waiting for its turn.
    this.interruptBarrier = interrupted.catch(() => {
      this.interruptTurn = undefined;
    });
    return interrupted;
  }

  /** Without an end of the interrupted turn the input is not sent at all, so it can never join that turn. */
  private async waitForTurn(id: string): Promise<void> {
    const deadline = Date.now() + 25000;
    while (!this.completed.has(id) && !this.closed) {
      if (Date.now() >= deadline)
        throw new CommandError('agent_timeout', 'Interrupted Codex turn has not ended; new input was not sent');
      // Woken by turn/completed or by the exit; the timer only rechecks the deadline.
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, 100);
        this.waiters.add(done);
      });
    }
  }

  async answer(requestId: string, response: JsonObject): Promise<void> {
    const request = this.pending.get(requestId);
    if (!request) throw new CommandError('request_not_found', `no pending request ${requestId}`);
    if (request.questions && !response.$error && !answersComplete(request.questions, response.answers))
      throw new CommandError('invalid_command', 'Incomplete Codex answers');
    // The request stays pending until the answer is written, so a failed write can be answered again.
    await Promise.resolve()
      .then(() => this.rpc.respond(request.id, response))
      .catch((error) => {
        throw new CommandError('send_unknown', `Codex answer write was not confirmed: ${String(error)}`);
      });
    this.pending.delete(requestId);
  }

  /** Codex has no background tasks that outlive a turn. */
  async stopTask(_taskId: string): Promise<void> {
    throw new CommandError('capability_unavailable', 'Codex sessions have no background tasks to stop');
  }

  /** Concurrent stops share one close; a failed close keeps the process owned and may be retried. */
  stop(): Promise<void> {
    return (this.stopping ??= this.rpc.close().catch((error) => {
      this.stopping = undefined;
      throw error;
    }));
  }

  private receive(message: NativeMessage): void {
    if (this.closed) return;
    if (!this.started) {
      this.buffered.push(message);
      return;
    }
    const lifecycle = this.checkLifecycle(message);
    if (message.id !== undefined) {
      this.recordRequest(message.id, message.method, message.params ?? {}, lifecycle);
      return;
    }
    // Child threads (subagents) report their own turns; only the session's thread moves its turns.
    switch (lifecycle?.method) {
      case 'turn/started':
        if (lifecycle.threadId !== this.threadId) break;
        this.active = lifecycle.turnId;
        if (this.compaction) {
          this.compaction.id = lifecycle.turnId;
          this.compaction.started.resolve();
        }
        this.interruptTurn = undefined;
        break;
      case 'turn/completed':
        if (lifecycle.threadId !== this.threadId) break;
        this.completed.add(lifecycle.turnId);
        if (this.compaction?.id === lifecycle.turnId) this.finishCompaction();
        if (this.active === lifecycle.turnId) this.active = undefined;
        // The ended turn's requests can no longer be answered; they are cancelled before its completion is forwarded.
        for (const [key, request] of this.pending)
          if (request.turnId === lifecycle.turnId)
            this.cancel(key, lifecycle.status === 'interrupted' ? 'interrupted' : 'withdrawn');
        for (const done of this.waiters) done();
        break;
      case 'serverRequest/resolved':
        for (const [key, request] of this.pending)
          if (request.id === lifecycle.requestId) this.cancel(key, 'withdrawn');
        break;
    }
    this.listener({ type: 'message', message });
    if (
      this.headerPath &&
      message.method === 'thread/tokenUsage/updated' &&
      message.params?.threadId === this.threadId
    ) {
      const path = this.headerPath;
      this.headerPath = undefined;
      void readCodexStart(path).then(
        (parts) => {
          if (parts?.length && !this.closed) this.listener({ type: 'context_start', parts });
        },
        () => undefined,
      );
    }
  }

  /**
   * Callback boundary: a critical message that breaks the contract is archived intact under a
   * diagnostic method the Server does not read as lifecycle, then the throw makes the transport
   * fail and close the process.
   */
  private checkLifecycle(message: NativeMessage): Lifecycle | undefined {
    try {
      return readLifecycle(message);
    } catch (error) {
      if (error instanceof CommandError)
        this.listener({
          type: 'message',
          message: { method: 'vibench/protocolError', params: { problem: error.message, original: message } },
        });
      throw error;
    }
  }

  private recordRequest(id: string | number, name: string, input: JsonObject, lifecycle: Lifecycle | undefined): void {
    const requestId = `req_${randomUUID()}`;
    this.pending.set(requestId, {
      id,
      turnId: typeof input.turnId === 'string' ? input.turnId : undefined,
      ...(lifecycle?.method === 'item/tool/requestUserInput' ? { questions: lifecycle.questions } : {}),
    });
    this.listener({
      type: 'request',
      requestId,
      name,
      ...(input.itemId ? { toolUseId: input.itemId as string } : {}),
      input,
    });
  }

  private cancel(key: string, reason: 'interrupted' | 'withdrawn' | 'session_ended'): void {
    this.pending.delete(key);
    this.listener({ type: 'request_cancelled', requestId: key, reason });
  }

  private exited(exit: ProcessExit): void {
    if (this.closed) return;
    for (const key of this.pending.keys()) this.cancel(key, 'session_ended');
    this.closed = true;
    this.finishCompaction();
    for (const done of this.waiters) done();
    this.listener({
      type: 'exited',
      exitCode: exit.code,
      signal: exit.signal,
      ...(exit.error ? { error: exit.error } : {}),
    });
  }
}

/** A native rejection verified to mean that nothing happened. */
function isRejection(error: unknown, message: string): boolean {
  return error instanceof RpcError && error.code === -32600 && error.message === message;
}

/** Every question needs a list of strings, except that a secret question is cancelled with no answers at all. */
function answersComplete(questions: NativeQuestion[], answers: unknown): boolean {
  if (answers && Object.keys(answers).length === 0 && questions.some((question) => question.secret)) return true;
  return Boolean(answers) && questions.every((question) => isStringList(field(field(answers, question.id), 'answers')));
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function isStringList(value: unknown): boolean {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}
