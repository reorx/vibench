import { existsSync, readFileSync } from 'node:fs';
import type {
  AgentInspection,
  AgentUpdateReport,
  AgentVersionReport,
  JsonObject,
  ResumeHandle,
  SessionImage,
} from '@vibench/protocol';
import { CommandError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { agentEnvironment } from '../environment.ts';
import {
  DriverStartError,
  type AgentDriver,
  type AgentSession,
  type EventListener,
  type OpenOptions,
} from '../interface.ts';
import { killGuard } from '../kill-guard.ts';
import { agentVersion, updateAgent, versionIn, type CommandLine } from '../maintenance.ts';
import { assertMcpCredentials } from '../mcp.ts';
import { piReleases } from '../releases.ts';
import { outputTail, startRecorded } from '../run-command.ts';
import type { ProcessExit } from '../stdio-process.ts';
import { reportIn, SESSION_VARIABLE, sessionVariable, writeExtension, type Report } from './extension.ts';
import { inspectPi, notInstalled, runPi } from './inspect.ts';
import {
  kindOf,
  piArguments,
  piEnvironment,
  removePrompts,
  startPi,
  writePrompt,
  type PiProcessOptions,
} from './process.ts';
import type { PiRpc } from './rpc.ts';
import { Turns, type TurnsHost } from './turns.ts';
import { shownOf, type OpenedModel } from './updates.ts';

type After = TurnsHost['after'];
const afterMs: After = (ms, then) => {
  const timer = setTimeout(then, ms);
  return () => clearTimeout(timer);
};

/** Pi (pi.dev) over its RPC mode, as the user has set it up (kb/notes/2026-12-25-pi-rpc-behavior.md). */
export class PiDriver implements AgentDriver {
  readonly agent = 'pi' as const;

  constructor(
    private readonly path: () => string | undefined,
    private readonly log: Logger,
    private readonly options: PiProcessOptions,
    /** Tests only: the time a session waits. */
    private readonly after: After = afterMs,
  ) {
    removePrompts(options.stateDir);
  }

  async inspect(signal: AbortSignal): Promise<AgentInspection> {
    const path = this.path();
    return path ? inspectPi(path, this.options, signal) : notInstalled('Pi was not found; set pi_path');
  }

  version(signal: AbortSignal): Promise<AgentVersionReport> {
    return agentVersion(this.commandLine(), signal);
  }

  /** Pi itself; the user's extensions stay as they are. */
  update(signal: AbortSignal): Promise<AgentUpdateReport> {
    return updateAgent(this.commandLine(), signal);
  }

  private commandLine(): CommandLine {
    const { proxy, record, releases } = this.options;
    return {
      agent: this.agent,
      path: this.path(),
      start: startRecorded(this.agent, record),
      env: piEnvironment(proxy, agentEnvironment()),
      latest: piReleases(releases),
    };
  }

  assertSupported(options: OpenOptions): void {
    kindOf(options);
  }

  create(options: OpenOptions, listener: EventListener): Promise<AgentSession> {
    return this.open(options, listener);
  }

  async resume(handle: ResumeHandle, options: OpenOptions, listener: EventListener): Promise<AgentSession> {
    if (handle.agent !== this.agent) throw new CommandError('invalid_command', 'resume agent mismatch');
    return this.open(options, listener, handle.agentSessionId);
  }

  private async open(options: OpenOptions, listener: EventListener, resumeId?: string): Promise<AgentSession> {
    this.assertSupported(options);
    assertMcpCredentials(options.mcpServers, options.env);
    const path = this.path();
    if (!path) throw new CommandError('agent_not_found', 'Pi was not found; set pi_path');
    const { stateDir } = this.options;
    const extension = writeExtension(stateDir);
    const prompt = writePrompt(stateDir, options);
    const env = {
      ...options.env,
      ...killGuard(agentEnvironment(options.env), this.log, stateDir),
      [SESSION_VARIABLE]: sessionVariable(options, resumeId !== undefined),
    };
    const args = piArguments(options, { extension, prompt: prompt?.path }, resumeId);
    const session = new PiSession(path, this.options, this.log, { ...options, env }, args, this.after, listener);
    try {
      await session.open(resumeId);
      return session;
    } catch (error) {
      // A process whose exit cannot be confirmed stays owned by the SessionManager, which can stop it later.
      await session.stop().catch((cleanup) => {
        throw new DriverStartError(
          'spawn_failed',
          `Pi initialization failed and cleanup was not confirmed: ${String(error)}`,
          String(cleanup),
          session,
        );
      });
      throw error;
    } finally {
      // Pi has read it as it started.
      prompt?.remove();
    }
  }
}

/** One `pi --mode rpc` process and its session. What goes out when, and what belongs to which turn, is turns.ts. */
class PiSession implements AgentSession {
  private readonly rpc: PiRpc;
  private readonly turns: Turns;
  private report?: Report;
  private model?: OpenedModel;
  private exit?: ProcessExit;
  private started = false;
  private stopping?: Promise<void>;
  /** What comes before the session is open waits, so that started is the first event. */
  private buffered: JsonObject[] = [];

  constructor(
    private readonly path: string,
    private readonly processes: PiProcessOptions,
    private readonly log: Logger,
    private readonly options: OpenOptions,
    args: string[],
    after: After,
    private readonly listener: EventListener,
  ) {
    this.turns = new Turns({
      request: (command, answered) => this.rpc.send(command, answered),
      report: (message) => this.show(message),
      after,
    });
    this.rpc = startPi(
      path,
      processes,
      { args, cwd: options.cwd, env: options.env },
      {
        event: (event) => this.receive(event),
        cancelled: (method) => log.info('a dialog of a Pi extension was cancelled', { method }),
        exit: (exit) => this.exited(exit),
      },
    );
    if (this.rpc.pid) this.listener({ type: 'spawned', pid: this.rpc.pid });
  }

  /**
   * Pi reads its stdin only after the extensions have been told that the session is up: by the time it answers, ours has
   * reported, or never will.
   */
  async open(resumeId?: string): Promise<void> {
    const state = await this.rpc.request({ type: 'get_state' }, this.options.signal).catch(async (error) => {
      throw await this.startFailure(error);
    });
    const opened = await this.checked(state, resumeId);
    if (this.exit) throw new CommandError('agent_disconnected', 'Pi exited while opening');
    this.model = opened.model;
    this.started = true;
    this.listener({
      type: 'started',
      agentSessionId: opened.sessionId,
      cwd: this.options.cwd,
      model: opened.model.id,
      ...(opened.effort && { effort: opened.effort }),
      transcriptPath: opened.sessionFile,
    });
    for (const message of this.buffered.splice(0)) this.show(message);
  }

  /** Read when it is sent: a picture that is not there fails the input before anything goes out. */
  async send(text: string, images: SessionImage[] = [], inputId?: string): Promise<void> {
    const pictures = images.map(imageBlock);
    const command = {
      type: 'prompt',
      message: text,
      streamingBehavior: 'steer',
      ...(pictures.length && { images: pictures }),
    };
    await this.turns.send({ id: inputId, command });
  }

  compact(): Promise<void> {
    return this.turns.compact();
  }

  interrupt(): Promise<void> {
    return this.turns.interrupt();
  }

  /** The dialogs of the user's extensions are cancelled as they come: there is never anything to answer. */
  async answer(): Promise<void> {
    throw new CommandError('request_not_found', 'Pi sessions ask nothing');
  }

  async stopTask(): Promise<void> {
    throw new CommandError('capability_unavailable', 'Pi sessions have no background tasks to stop');
  }

  /** Concurrent stops share one close; a failed close keeps the process owned and may be retried. */
  stop(): Promise<void> {
    this.turns.abandon();
    return (this.stopping ??= this.rpc.close().catch((error) => {
      this.stopping = undefined;
      throw error;
    }));
  }

  private receive(event: JsonObject): void {
    const report = reportIn(event);
    if (report) this.report ??= report;
    if (event.type === 'extension_error')
      this.log.warn('a Pi extension failed', { extension: event.extensionPath, event: event.event });
    this.turns.take(event, shownOf(event, this.model));
  }

  private show(message: JsonObject): void {
    if (this.started) this.listener({ type: 'message', message });
    else this.buffered.push(message);
  }

  private exited(exit: ProcessExit): void {
    this.exit = exit;
    // The open turn gets no end: the sessions package takes it up again after a resume.
    this.turns.abandon();
    this.listener({
      type: 'exited',
      exitCode: exit.code,
      signal: exit.signal,
      ...(exit.error && { error: exit.error }),
    });
  }

  // --- opening

  /** Whether it is the session that was asked for; Pi starts with another model or effort without a word. */
  private async checked(state: JsonObject, resumeId?: string) {
    const { report, options } = this;
    if (!report) throw await this.incompatible('the report of the Vibench extension');
    if (!report.authenticated)
      throw new CommandError(
        'agent_not_authenticated',
        `Pi is not signed in to the provider of ${options.model ?? 'its default model'}`,
      );
    const failed = report.failed.map(({ name, error }) => `${name} (${error})`);
    if (failed.length) throw new CommandError('mcp_not_connected', `Pi could not connect to ${failed.join(', ')}`);
    if (!report.known) throw new CommandError('model_unavailable', `Pi does not know the model ${options.model}`);
    for (const { name } of options.mcpServers ?? [])
      if (!report.tools.some((tool) => tool.startsWith(`mcp__${name}__`)))
        throw await this.incompatible(`the tools of ${name}`);

    const { sessionId, sessionFile, thinkingLevel, model } = state;
    const { provider, id, reasoning, contextWindow } = (model ?? {}) as JsonObject;
    for (const [name, value] of Object.entries({
      sessionId,
      sessionFile,
      thinkingLevel,
      'model.provider': provider,
      'model.id': id,
    }))
      if (typeof value !== 'string' || !value) throw await this.incompatible(name);
    if (resumeId !== undefined && sessionId !== resumeId)
      throw new CommandError('agent_protocol_error', 'Pi resumed a different session');
    const opened = `${provider}/${id}`;
    if (options.model !== undefined && opened !== options.model)
      throw new CommandError('model_unavailable', `Pi opened ${opened} instead of ${options.model}`);
    if (options.effort !== undefined && thinkingLevel !== options.effort)
      throw new CommandError('effort_unsupported', `Pi ${opened} does not support effort ${options.effort}`);
    return {
      sessionId: String(sessionId),
      sessionFile: String(sessionFile),
      // A model that does not think has none.
      ...(reasoning === true && { effort: String(thinkingLevel) }),
      model: { id: opened, ...(typeof contextWindow === 'number' && { contextWindow }) },
    };
  }

  private async incompatible(missing: string): Promise<CommandError> {
    const { stdout } = await runPi(this.path, ['--version'], this.processes, AbortSignal.timeout(5000));
    const version = versionIn(stdout) ?? 'of an unknown version';
    return new CommandError(
      'agent_protocol_error',
      `Pi ${version} works in a way Vibench does not know: missing ${missing}`,
    );
  }

  /** Why it ended before it answered: only its own words say so. */
  private async startFailure(error: unknown): Promise<unknown> {
    if (error instanceof CommandError && error.code !== 'agent_disconnected') return error;
    await this.rpc.close();
    const words = outputTail(this.exit?.error?.detail ?? '', 1000) || String(error);
    if (this.exit?.code === 127) return new CommandError('agent_not_found', `Pi cannot run: ${words}`);
    if (words.includes('No session found'))
      return new CommandError('invalid_command', `Pi has no such session: ${words}`);
    return new CommandError('agent_disconnected', `Pi ended while it started: ${words}`);
  }
}

function imageBlock({ path, mime }: SessionImage): JsonObject {
  if (!existsSync(path)) throw new CommandError('path_not_found', `image does not exist: ${path}`);
  return { type: 'image', data: readFileSync(path).toString('base64'), mimeType: mime };
}
