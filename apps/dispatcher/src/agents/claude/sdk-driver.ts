// AgentDriver on top of the official Claude Agent SDK. The only module that imports the SDK.
// Behaviours this relies on were measured, see kb/docs/claude-code-behavior.md (each one with the
// test that guards it), kb/notes/2026-09-28-tech-verification.md and apps/dispatcher/AGENTS.md.
import {
  query,
  type CanUseTool,
  type McpHttpServerConfig,
  type Options,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk';
import { contextParts } from './context-parts.ts';
import { ClaudeGuard } from './guard.ts';
import { spawnClaude } from './process.ts';
import type { RecordProcess } from '../../orphans.ts';
import { claudeEnvironment } from './proxy.ts';
import { authSettings, prepareClaudeAuth, safeSdkError, withoutClaudeAuth, type ClaudeAuthLaunch } from './auth.ts';
import { ClaudeInspector } from './inspect.ts';
import { redactClaudeMessage, redactNativeId, redactToolInput, redactToolName } from './message-redaction.ts';
import { claudeRuntimeOptions, withRuntimeEnv, type ClaudeRuntimeOptions } from './runtime.ts';
import { agentEnvironment } from '../environment.ts';
import { killGuard } from '../kill-guard.ts';
import { claudeShell, inFront, SHELL_VARIABLE, yieldingShell } from '../priority.ts';
import { agentVersion, updateAgent, type CommandLine } from '../maintenance.ts';
import { claudeReleases } from '../releases.ts';
import { assertMcpCredentials, mcpHosts } from '../mcp.ts';
import { randomUUID, type UUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AgentInspection,
  AgentUpdateReport,
  AgentVersionReport,
  JsonObject,
  McpServer,
  ResumeHandle,
  SessionImage,
} from '@vibench/protocol';
import { claudeContextUsage, type EventPayload } from '@vibench/sessions';
import { CommandError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { transcriptPath } from './transcript.ts';
import { appliedEffort } from './applied-effort.ts';
import { answerBy, realClock, settledMcpStatus, type McpStatusClock } from './mcp-status.ts';
import {
  DriverStartError,
  type AgentDriver,
  type AgentSession,
  type DriverEvent,
  type EventListener,
  type InspectOptions,
  type OpenOptions,
} from '../interface.ts';

/** What a side session may use: reading and searching files, nothing else. */
const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob'];
/** The harness's own questions and plan mode, gone with interactive: false (v23). */
const INTERACTION_TOOLS = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];
// Permission policy, not scheduling. v15 was narrowed before deployment; later changes need a bump.
// Branch stays exact: `branch --list *` would admit mutation flags. Other queries need arbitrary
// revisions and paths. Deny rules take precedence over their allows (verified by reporter-probe).
// This filters command forms, not repository Git configuration (diff drivers, fsmonitor, etc.).
const READ_WITH_CLI_GIT_RULES = [
  ...['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files'].flatMap(command => [command, `${command} *`]),
  'branch', 'branch --show-current', 'branch --list', 'branch -a', 'branch -r', 'branch -v', 'branch -vv', 'branch -avv',
].map(command => `Bash(git ${command})`);
const READ_WITH_CLI_GIT_DENY_RULES = ['--output', '--ext-diff', '--textconv']
  .map(option => `Bash(git *${option}*)`);

/** Keep this much of claude's stderr for error reports. */
const STDERR_LIMIT = 64 * 1024;

/** Claude implementation; registry selects it, callers only depend on AgentDriver. */
export class SdkDriver implements AgentDriver {
  readonly agent = 'claude' as const;
  private readonly inspector: ClaudeInspector;
  create(options: OpenOptions, onEvent: EventListener): Promise<AgentSession> { return this.open(options, onEvent); }
  resume(handle: ResumeHandle, options: OpenOptions, onEvent: EventListener): Promise<AgentSession> {
    if (handle.agent !== this.agent) return Promise.reject(new DriverStartError('spawn_failed', 'resume agent mismatch'));
    return this.open(options, onEvent, handle.agentSessionId);
  }
  constructor(
    /** Looked up on every start, so that installing claude does not need a dispatcher restart. */
    private readonly claudePath: () => string | undefined,
    private readonly log: Logger,
    private readonly clientApp: string,
    private readonly queryFactory: typeof query = query,
    private readonly guard = new ClaudeGuard(),
    private readonly proxy = 'none',
    /** Records every claude this driver starts, probes included (orphans.ts). */
    private readonly record?: RecordProcess,
    /** Paces the MCP status lookup before session.started (v23); tests give a fake one. */
    private readonly mcpClock: McpStatusClock = realClock,
    private readonly stateDir?: string,
    /** Where the latest version is published; tests give their own. */
    private readonly releases?: string,
  ) {
    this.inspector = new ClaudeInspector({ claudePath, queryFactory, guard: this.guard, proxy: this.proxy, record, stateDir, log });
  }

  /** Cancelled (deadline, lost connection, shutdown) is agent_timeout, as for Codex: not the SDK's own error. */
  async inspect(signal: AbortSignal, options?: InspectOptions): Promise<AgentInspection> {
    return this.inspector.inspect(signal, options).catch((error: unknown) => {
      if (signal.aborted && !(error instanceof CommandError))
        throw new CommandError('agent_timeout', 'Claude inspection cancelled');
      throw error;
    });
  }

  close(): Promise<void> {
    return this.inspector.close();
  }

  async version(signal: AbortSignal): Promise<AgentVersionReport> {
    return this.maintain((line) => agentVersion(line, signal));
  }

  async update(signal: AbortSignal): Promise<AgentUpdateReport> {
    return this.maintain((line) => updateAgent(line, signal));
  }

  /** Every process of it is a Claude process: refused while paused, ended by a halt, behind the proxy. */
  private async maintain<T>(run: (line: CommandLine) => Promise<T>): Promise<T> {
    this.guard.assertAllowed();
    const env = claudeEnvironment(this.proxy, withoutClaudeAuth(agentEnvironment()));
    const start: CommandLine['start'] = (command, args, options) =>
      spawnClaude(command, args, options, this.guard, this.record);
    const latest = claudeReleases(env, this.releases);
    return run({ agent: this.agent, path: this.claudePath(), start, env, latest }).catch((error: unknown) => {
      // A halt meanwhile ended the process: say that, not how the process ended.
      this.guard.assertAllowed();
      throw error;
    });
  }

  private async open(options: OpenOptions, onEvent: EventListener, resumeId?: string): Promise<AgentSession> {
    const path = this.claudePath();
    if (!path)
      throw new DriverStartError('claude_not_found', 'claude was not found in PATH; set claude_path in the config');
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new DriverStartError('claude_not_found', `claude does not exist at ${path}`);
    }
    this.guard.assertAllowed();
    options.signal?.throwIfAborted();
    const { claudeAuth, ...sessionOptions } = options;
    const auth = prepareClaudeAuth(claudeAuth, this.stateDir);
    try {
      const session = new SdkSession(
        path,
        sessionOptions,
        onEvent,
        this.log,
        this.clientApp,
        resumeId,
        this.queryFactory,
        this.guard,
        this.proxy,
        auth,
        this.mcpClock,
        this.record,
        this.stateDir,
      );
      await session.ready;
      return session;
    } catch (error) {
      auth.cleanup();
      throw error;
    }
  }
}

interface ProcessExit {
  code: number | null;
  signal: string | null;
}

class SdkSession implements AgentSession {
  /** Resolves once claude has answered the SDK's initialize request. */
  readonly ready: Promise<void>;
  private readonly input: InputQueue;
  private readonly query!: Query;
  private readonly pending = new Map<string, (result: PermissionResult) => void>();
  private askedContext = false;
  private started = false;
  private closed = false;
  private stopping?: Promise<void>;
  private cleanupError?: Error;
  private interruptDone: Promise<void> = Promise.resolve();
  private readonly receipts = new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  /** claude's session: the one it was opened with, until it goes on in another one (/clear). */
  private nativeId: string;
  /** Events that arrived before `started`; the protocol wants session.started first. */
  private buffered: DriverEvent[] = [];
  private interrupting = false;
  private stderr = '';
  private child?: ReturnType<typeof spawnClaude>;
  /** The environment claude runs with. It decides where claude keeps its records. */
  private readonly env: Record<string, string | undefined>;
  /** The hosts of the session's MCP servers (v23): in NO_PROXY of every environment claude gets. */
  private readonly direct: string[];
  /** The session's Claude runtime, translated; absent for sessions from before protocol v11. */
  private readonly runtime?: ClaudeRuntimeOptions;
  /** Settles after the `exited` event. */
  private readonly done: Promise<void>;
  private readonly exited: Promise<ProcessExit>;
  private onExit!: (exit: ProcessExit) => void;

  constructor(
    claudePath: string,
    private readonly options: OpenOptions,
    private readonly onEvent: EventListener,
    private readonly log: Logger,
    clientApp: string,
    private readonly resumeId: string | undefined,
    queryFactory: typeof query,
    private readonly guard: ClaudeGuard,
    private readonly proxy: string,
    private readonly auth: ClaudeAuthLaunch,
    private readonly mcpClock: McpStatusClock,
    private readonly record?: RecordProcess,
    stateDir?: string,
  ) {
    this.input = new InputQueue(() => this.guard.assertAllowed());
    this.nativeId = resumeId ?? randomUUID();
    this.exited = new Promise((resolve) => (this.onExit = resolve));
    // None of the dispatcher's own VIBENCH_ variables. The proxy variables are set after the
    // session's env and the runtime's, so neither can change them.
    this.runtime = options.claudeRuntime && claudeRuntimeOptions(options.claudeRuntime);
    this.direct = mcpHosts(options.mcpServers);
    const own = agentEnvironment(options.env);
    const defaults = { ...mcpWait(options.mcpServers), ...commandShell(own, log, stateDir) };
    const inherited = { ...defaults, ...own, ...killGuard(own, log, stateDir) };
    this.env = {
      ...claudeEnvironment(
        proxy,
        withoutClaudeAuth(this.runtime ? withRuntimeEnv(inherited, this.runtime) : inherited),
        this.direct,
      ),
      CLAUDE_AGENT_SDK_CLIENT_APP: clientApp,
    };
    this.guard.assertAllowed();
    const sdkOptions = this.sdkOptions(claudePath);
    try {
      this.query = queryFactory({ prompt: this.input, options: sdkOptions });
    } catch (error) {
      this.ready = this.failStart(error);
      this.done = Promise.resolve();
      return;
    }
    const cancelled = Promise.withResolvers<never>();
    const cancel = () => cancelled.reject(new Error('the start was cancelled'));
    options.signal?.addEventListener('abort', cancel, { once: true });
    if (options.signal?.aborted) cancel();
    const initialized = Promise.resolve()
      .then(() => this.query.initializationResult())
      .then(() => {
        options.signal?.throwIfAborted();
        return Promise.all([this.mcpServers(), appliedEffort(this.query, this.mcpClock)]);
      });
    this.ready = Promise.race([cancelled.promise, initialized])
      .finally(() => options.signal?.removeEventListener('abort', cancel))
      .then(
        // Checked in the same step as started is reported: a start cancelled by now has had its query closed,
        // even when an answer (initialization, the MCP status) came in the same turn as the cancel.
        ([mcpServers, effort]) =>
          options.signal?.aborted
            ? this.failStart(new Error('the start was cancelled'))
            : this.onReady(mcpServers, effort),
        (error: unknown) => this.failStart(error),
      );
    this.done = this.pump();
  }

  private async failStart(error: unknown): Promise<never> {
    this.closed = true;
    this.input.end();
    try {
      try {
        this.query?.close();
      } catch (closeError) {
        await this.child?.stopGroup();
        throw safeSdkError(closeError, this.auth);
      }
      if (!this.query || this.options.signal?.aborted) await this.child?.stopGroup();
      if (this.child) await this.exited;
    } finally {
      this.auth.cleanup();
    }
    throw new DriverStartError(
      'spawn_failed',
      `claude failed to start: ${this.auth.redactText(error instanceof Error ? error.message : String(error))}`,
      this.stderr || undefined,
    );
  }

  // Native lifecycle acceptance (including queued input) or the legacy user echo, whichever
  // arrives first. The echo can wait for the first assistant output; see claude-code-behavior.md B2.
  // The Server's inputId (v23) is the input's uuid, so those native messages carry it (N8).
  async send(text: string, images?: SessionImage[], inputId?: string): Promise<void> {
    await this.interruptDone;
    this.guard.assertAllowed();
    if (this.closed) throw new CommandError('session_not_found', 'session is closed; input was not sent');
    const content = images?.length ? [...(await imageBlocks(images)), { type: 'text' as const, text }] : text;
    const uuid = (inputId ?? randomUUID()) as UUID;
    if (this.receipts.has(uuid))
      throw new CommandError('invalid_command', 'an input with this inputId is still waiting for its receipt; not sent');
    const receipt = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.receipts.delete(uuid);
        reject(new CommandError('send_unknown', 'agent input receipt timed out; do not resend automatically'));
      }, 25_000);
      this.receipts.set(uuid, { resolve, reject, timer });
    });
    this.input.push(content, uuid);
    return receipt;
  }

  // Claude Code handles /compact as a queued SDK input (claude-code-behavior.md, M5).
  compact(): Promise<void> {
    return this.send('/compact');
  }

  interrupt(): Promise<void> {
    const interrupted = this.doInterrupt().finally(() => {
      // Clear settled failures without releasing sends waiting on a newer interrupt.
      if (this.interruptDone === interrupted) this.interruptDone = Promise.resolve();
    });
    this.interruptDone = interrupted;
    return interrupted;
  }

  private async doInterrupt(): Promise<void> {
    this.interrupting = true;
    try {
      await this.query.interrupt();
    } catch (error) {
      throw safeSdkError(error, this.auth);
    } finally {
      this.interrupting = false;
    }
    // The SDK withdraws the requests of the aborted turn itself; release any it left behind.
    for (const [requestId, resolve] of this.pending) {
      resolve({ behavior: 'deny', message: 'The user interrupted the turn.', interrupt: true });
      this.emit({ type: 'request_cancelled', requestId, reason: 'interrupted' });
    }
    this.pending.clear();
  }

  stop(): Promise<void> {
    return (this.stopping ??= this.close());
  }

  // Not behind the guard: stopping a task only takes work away. What follows the stop (the
  // stopped task_notification, whether claude wakes up) is D5 in kb/docs/claude-code-behavior.md.
  async stopTask(taskId: string): Promise<void> {
    if (this.closed) throw new CommandError('session_not_found', 'session is closed; the task was not stopped');
    try {
      await this.query.stopTask(taskId);
    } catch (error) {
      throw safeSdkError(error, this.auth);
    }
  }

  private async close(): Promise<void> {
    this.closed = true;
    this.input.end();
    // close() ends stdin, gives claude a grace period, then kills it.
    try {
      this.query.close();
    } catch (error) {
      try {
        await this.child?.stopGroup();
      } finally {
        this.auth.cleanup();
      }
      throw safeSdkError(error, this.auth);
    }
    await this.done;
    if (this.cleanupError) throw this.cleanupError;
  }

  async answer(requestId: string, response: JsonObject): Promise<void> {
    this.guard.assertAllowed();
    if (!validResponse(response)) throw new CommandError('invalid_command', 'invalid Claude permission response');
    const decision = response;
    const resolve = this.pending.get(requestId);
    if (!resolve) throw new CommandError('request_not_found', `no pending request ${requestId}`);
    this.pending.delete(requestId);
    // The protocol's decision has the shape of the SDK's permission result; pass it on untouched.
    resolve(decision as PermissionResult);
  }

  private sdkOptions(claudePath: string): Options {
    const { permissions, cwd, planMode, model, effort } = this.options;
    if (effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) throw new DriverStartError('spawn_failed', `unsupported effort: ${effort}`);
    const common: Options = {
      cwd,
      // The SDK's bundled claude is not in the compiled binary; always use the user's own.
      pathToClaudeCodeExecutable: claudePath,
      // Behave like the user's own claude: their settings, CLAUDE.md, plugins and hooks apply,
      // and the system prompt is Claude Code's (the SDK defaults to a minimal one).
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code', ...(this.options.systemAppend !== undefined ? { append: this.options.systemAppend } : {}) },
      // Without a callback claude has no AskUserQuestion tool at all.
      canUseTool: this.canUseTool,
      resume: this.resumeId,
      sessionId: this.resumeId ? undefined : this.nativeId,
      extraArgs: { 'replay-user-messages': null },
      effort: effort as Options['effort'],
      model,
      env: this.env,
      // One object: only the last --settings counts. The proxy env goes last so nothing replaces it.
      // It has the MCP hosts too: claude would put an empty NO_PROXY back from here.
      settings: { ...this.runtime?.settings, ...authSettings(this.auth, this.proxy, this.direct) },
      ...(this.runtime?.disallowedTools.length ? { disallowedTools: this.runtime.disallowedTools } : {}),
      spawnClaudeCodeProcess: (spawnOptions) => this.spawn(spawnOptions),
    };
    if (permissions === 'read_with_cli') {
      const cli = this.options.cli;
      if (!cli?.startsWith('/')) throw new CommandError('invalid_command', 'read_with_cli sessions require an absolute cli');
      return {
        ...common,
        settingSources: [],
        permissionMode: 'dontAsk',
        tools: [...READ_ONLY_TOOLS, 'Bash'],
        allowedTools: [...READ_ONLY_TOOLS, `Bash(${cli})`, `Bash(${cli} *)`, ...READ_WITH_CLI_GIT_RULES],
        disallowedTools: [...(this.runtime?.disallowedTools ?? []), ...READ_WITH_CLI_GIT_DENY_RULES],
        strictMcpConfig: true,
      };
    }
    if (permissions === 'read') {
      // Only the read-only tools exist, anything else is refused without asking, and MCP servers
      // from settings or plugins are left out because their tools could write.
      return {
        ...common,
        permissionMode: 'dontAsk',
        tools: READ_ONLY_TOOLS,
        allowedTools: READ_ONLY_TOOLS,
        strictMcpConfig: true,
      };
    }
    // Full permissions. The SDK warns that canUseTool is then never called; that warning is wrong:
    // questions and ExitPlanMode still come through it. Skipping permissions must be allowed even
    // in plan mode, so that approving a plan can switch the session to bypassPermissions.
    // The v23 options narrow it down; still bypassPermissions, also for the Bash of read_bash.
    const full: Options = {
      ...common,
      ...startOptions(this.options, this.runtime?.disallowedTools ?? []),
      permissionMode: planMode ? 'plan' : 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
    };
    // Without the callback the questions are gone; the tools are disallowed as well (spikes/README.md 8).
    if (this.options.interactive === false) delete full.canUseTool;
    return full;
  }

  // Our own spawn, only to learn the exit code and signal and to keep stderr.
  private spawn({ command, args, cwd, env, signal }: SpawnOptions) {
    const child = spawnClaude(
      command,
      args,
      { cwd, env: claudeEnvironment(this.proxy, withoutClaudeAuth(env), this.direct), signal },
      this.guard,
      this.record,
    );
    this.child = child;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => this.onStderr(chunk));
    child.on('error', (error) => this.onStderr(`${error.message}\n`));
    child.on('close', (code, signal) => this.onExit({ code, signal }));
    // Not held back like the events of the session: it has to be known while claude still starts.
    if (child.pid !== undefined) this.onEvent({ type: 'spawned', pid: child.pid });
    this.log.debug('claude spawned', { pid: child.pid, cwd: cwd && this.auth.redactText(cwd) });
    return child;
  }

  private canUseTool: CanUseTool = (toolName, input, { signal, toolUseID }) =>
    new Promise((resolve) => {
      if (this.closed || signal.aborted) {
        resolve({ behavior: 'deny', message: 'The request was withdrawn.' });
        return;
      }
      const requestId = `req_${randomUUID()}`;
      this.pending.set(requestId, resolve);
      signal.addEventListener(
        'abort',
        () => {
          if (!this.pending.delete(requestId)) return;
          resolve({ behavior: 'deny', message: 'The request was withdrawn.' });
          this.emit({ type: 'request_cancelled', requestId, reason: this.interrupting ? 'interrupted' : 'withdrawn' });
        },
        { once: true },
      );
      this.emit({
        type: 'request',
        requestId,
        name: redactToolName(toolName, this.auth),
        toolUseId: toolUseID && redactNativeId(toolUseID, this.auth),
        input: redactToolInput(toolName, input, this.auth),
      });
    });

  private onReady(mcpServers: EventPayload<'session.started'>['mcpServers'], effort: string | undefined) {
    this.markStarted({
      type: 'started',
      agentSessionId: this.nativeId,
      cwd: this.options.cwd,
      ...(effort && { effort }),
      ...(mcpServers && { mcpServers }),
    });
  }

  /**
   * v23: whether each MCP server is connected, for sessions started with MCP servers only: without a prompt
   * claude says nothing (no system/init) until the first input. Other sessions do not ask; undefined.
   */
  private mcpServers(): Promise<EventPayload<'session.started'>['mcpServers']> {
    const own = this.options.mcpServers?.map((server) => server.name) ?? [];
    if (own.length === 0) return Promise.resolve(undefined);
    return settledMcpStatus(() => this.query.mcpServerStatus(), own, this.mcpClock, this.options.signal).then(
      (statuses) =>
        statuses.map(({ name, status }) => ({
          name: this.auth.redactText(name),
          status: this.auth.redactText(status),
        })),
      (error: Error) => {
        throw new Error(`looking up the MCP servers' status failed: ${error.message}`);
      },
    );
  }

  private onMessage(message: SDKMessage) {
    const uuid = acceptedInputUuid(message);
    if (uuid) {
      const receipt = this.receipts.get(uuid);
      if (receipt) {
        clearTimeout(receipt.timer);
        this.receipts.delete(uuid);
        receipt.resolve();
      }
    }
    this.followSessionId(message);
    // Several a second while it thinks. Nothing shows them, and each one passed on is written, synced and pushed.
    if (message.type === 'system' && message.subtype === 'thinking_tokens') return;
    const native = redactClaudeMessage(message, this.auth);
    this.emit({ type: 'message', message: native });
    if (!this.askedContext && claudeContextUsage(native)?.usedTokens) {
      this.askedContext = true;
      void this.reportContext();
    }
  }

  private async reportContext() {
    const deadline = this.mcpClock.now() + 5000;
    const usage = await answerBy(
      () => this.query.getContextUsage({ detail: 'summary' }),
      deadline,
      this.mcpClock,
    ).catch(() => undefined);
    if (!usage || this.closed || this.mcpClock.now() > deadline) return;
    const parts = contextParts(usage, this.auth.redactText);
    if (parts.length) this.emit({ type: 'context_start', parts });
  }

  // After /clear claude's messages carry a new session_id and it keeps a new record (M6 in
  // kb/docs/claude-code-behavior.md); the conversation_reset itself still has the old one. A fact
  // the dispatcher sees, reported before the message that shows it, whatever caused it.
  private followSessionId(message: SDKMessage) {
    const id = (message as { session_id?: unknown }).session_id;
    if (typeof id !== 'string' || id === '' || id === this.nativeId) return;
    this.nativeId = id;
    const transcript = transcriptPath(this.options.cwd, id, this.env);
    this.emit({
      type: 'agent_session_changed',
      agentSessionId: redactNativeId(id, this.auth),
      ...(transcript !== undefined && { transcriptPath: this.auth.redactText(transcript) }),
    });
  }

  private markStarted(event: Extract<DriverEvent, { type: 'started' }>) {
    this.started = true;
    const transcript = transcriptPath(event.cwd, event.agentSessionId, this.env);
    this.onEvent(transcript === undefined ? event : { ...event, transcriptPath: transcript });
    for (const buffered of this.buffered) this.onEvent(buffered);
    this.buffered = [];
  }

  private emit(event: DriverEvent) {
    if (this.started) this.onEvent(event);
    else this.buffered.push(event);
  }

  private onStderr(chunk: string) {
    // Diagnostic chunks are arbitrary byte boundaries. Keep API errors from SDK messages
    // and exceptions instead of logging a possibly split credential from raw stderr.
    if (this.auth.apiKey) return;
    this.stderr = (this.stderr + chunk).slice(-STDERR_LIMIT);
    this.log.debug('claude stderr', { text: chunk });
  }

  // The session's main loop: forwards every message until claude is gone, then reports the exit.
  private async pump() {
    let failure: Error | undefined;
    try {
      for await (const message of this.query) this.onMessage(message);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    // A session that never became ready was reported as a failed start; it has no events.
    if (
      !(await this.ready.then(
        () => true,
        () => false,
      ))
    )
      return;
    this.closed = true;
    for (const receipt of this.receipts.values()) {
      clearTimeout(receipt.timer);
      receipt.reject(new CommandError('send_unknown', 'agent exited before input was acknowledged'));
    }
    this.receipts.clear();
    const exit = this.child ? await this.exited : { code: null, signal: null };
    try {
      this.auth.cleanup();
    } catch {
      this.cleanupError = new Error('could not remove Claude API credential directory');
      failure = this.cleanupError;
      this.log.warn(this.cleanupError.message);
    }
    // A transport can finish without aborting its permission callbacks. Settle them before the
    // final event, so a later abort cannot emit anything after exited or leave a caller waiting.
    for (const [requestId, resolve] of this.pending) {
      resolve({ behavior: 'deny', message: 'The session ended before the request was answered.' });
      this.emit({ type: 'request_cancelled', requestId, reason: 'session_ended' });
    }
    this.pending.clear();
    for (const event of this.buffered) this.onEvent(event);
    this.buffered = [];
    const failed = failure !== undefined || (exit.code !== 0 && exit.code !== null);
    this.onEvent({
      type: 'exited',
      exitCode: exit.code,
      signal: exit.signal,
      ...(failed && {
        error: {
          // The SDK's error can carry the only useful text, e.g. "Not logged in" never reaches stderr.
          message: failure ? this.auth.redactText(failure.message) : `claude exited with code ${exit.code}`,
          ...(this.stderr && { detail: this.stderr }),
        },
      }),
    });
  }
}

/**
 * The session.start options (v23) as SDK options; none when the session has none, so that it starts
 * exactly as before. Measured against a real claude by scripts/mcp-real.ts.
 */
function startOptions(options: OpenOptions, runtimeDisallowed: string[]): Options {
  assertMcpCredentials(options.mcpServers, options.env);
  const result: Options = {};
  if (options.mcpServers?.length)
    result.mcpServers = Object.fromEntries(
      options.mcpServers.map((server) => [server.name, mcpServerConfig(server, options.mcpToolTimeoutMs)]),
    );
  if (options.mcpStrict) result.strictMcpConfig = true;
  if (options.builtinTools === 'none') result.tools = [];
  if (options.builtinTools === 'read_bash') result.tools = [...READ_ONLY_TOOLS, 'Bash'];
  if (options.builtinTools === 'read_bash_write') result.tools = [...READ_ONLY_TOOLS, 'Bash', 'Write'];
  if (options.claudeTools?.search && Array.isArray(result.tools)) result.tools.push('ToolSearch');
  if (options.loadSettings === false) result.settingSources = [];
  if (options.systemPrompt !== undefined) result.systemPrompt = options.systemPrompt;
  const without = options.claudeTools?.without ?? [];
  if (options.interactive === false || without.length)
    result.disallowedTools = [
      ...runtimeDisallowed,
      ...(options.interactive === false ? INTERACTION_TOOLS : []),
      ...without,
    ];
  return result;
}

/**
 * With an MCP server of ours the Agent SDK makes the first turn wait for the user's as well, up to 30 s, which it
 * does not without one (claude-code-behavior.md N18). Ours is connected before the start is reported (mcpServers()),
 * the others' tools appear when they are. Only a default: what the user has set wins.
 */
function mcpWait(servers: McpServer[] | undefined): Record<string, string> {
  return servers?.length ? { CLAUDE_CODE_MCP_STARTUP_WAIT_MS: '0' } : {};
}

/**
 * The commands of the Bash tool, and all they start, give way to claude and to the user's programs. Only a default as
 * well. If claude cannot use the file it picks a shell by itself: the commands then run at claude's own priority.
 */
function commandShell(env: Record<string, string | undefined>, log: Logger, stateDir?: string): Record<string, string> {
  const shell = inFront() && claudeShell(env);
  if (!shell || !stateDir) return {};
  const file = yieldingShell(shell, join(stateDir, 'shells'));
  if (!file) log.warn('the commands of claude do not give way: its shell file would be outside of the state directory', { shell });
  return file ? { [SHELL_VARIABLE]: file } : {};
}

/**
 * Always loaded: with every built-in tool claude hides MCP tools behind its tool search otherwise
 * (spikes/README.md B). The SDK puts this into claude's --mcp-config argument, so the credential is
 * a reference claude expands from its environment, never the value.
 */
function mcpServerConfig(server: McpServer, timeout: number | undefined): McpHttpServerConfig {
  return {
    type: 'http',
    url: server.url,
    alwaysLoad: true,
    ...(timeout !== undefined && { timeout }),
    ...(server.bearerTokenEnv !== undefined && { headers: { Authorization: `Bearer \${${server.bearerTokenEnv}}` } }),
  };
}

/** The user messages of a session, handed to the SDK as they arrive. */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  constructor(private readonly beforeSend: () => void = () => {}) {}
  private readonly items: SDKUserMessage[] = [];
  private wake?: () => void;
  private ended = false;

  push(content: SDKUserMessage['message']['content'], uuid: ReturnType<typeof randomUUID>): void {
    this.items.push({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null });
    this.wake?.();
  }

  end(): void {
    this.ended = true;
    this.items.length = 0;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    while (true) {
      const next = this.items.shift();
      if (next) {
        this.beforeSend();
        yield next;
        continue;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

/** Images first, as Anthropic recommends; read when sent, so a missing copy fails this send only. */
async function imageBlocks(images: SessionImage[]) {
  return Promise.all(
    images.map(async ({ path, mime }) => {
      const file = Bun.file(path);
      if (!(await file.exists())) throw new CommandError('path_not_found', `image does not exist: ${path}`);
      const data = Buffer.from(await file.arrayBuffer()).toString('base64');
      return { type: 'image' as const, source: { type: 'base64' as const, media_type: mime, data } };
    }),
  );
}

function validResponse(response: JsonObject): boolean {
  if (response.behavior === 'deny') return typeof response.message === 'string';
  if (response.behavior !== 'allow' || !isObject(response.updatedInput)) return false;
  return (
    response.updatedPermissions === undefined ||
    (Array.isArray(response.updatedPermissions) && response.updatedPermissions.every(isObject))
  );
}
function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Lifecycle messages are emitted by Claude before init but are not in the SDK union yet. */
function acceptedInputUuid(message: unknown): string | undefined {
  if (!isObject(message)) return;
  if (message.type === 'user' && typeof message.uuid === 'string') return message.uuid;
  if (message.type === 'command_lifecycle' && typeof message.command_uuid === 'string'
    && typeof message.state === 'string' && message.state !== 'cancelled') return message.command_uuid;
}
