// Runs the local runner's session calls against a AgentDriver and turns what the driver reports into
// session events (event-log.ts numbers them and hands them to the sessions package). Knows nothing about the Agent SDK.
import { existsSync, lstatSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { realPath } from '@vibench/home';
import type { AgentId, McpServer } from '@vibench/protocol';
import type { EventPayload, LocalCommandPayload, RequestCancelReason } from '@vibench/sessions';
import { DriverStartError, type AgentDriver, type AgentSession, type DriverEvent, type OpenOptions } from './agents/interface.ts';
import { DEVICE_HOME_VARIABLE } from './agents/environment.ts';
import { allowedMcpHost, mcpHost } from './agents/mcp.ts';
import { MCP_AGENT_TIMEOUT_MS, type McpRelay } from './agents/mcp-relay.ts';
import { DriverRegistry } from './agents/registry.ts';
import { CommandError } from './errors.ts';
import type { EventLog } from './event-log.ts';
import type { Logger } from './log.ts';
import { agentEntries, assertReachable, DEFAULT_DEADLINES, defaultPrivacy, protectedTargets, withDeadline, type AgentDeadlines, type PrivacyOptions } from './privacy.ts';
import { homedir } from 'node:os';

/** Why a process was ended on purpose: session.stop, or the dispatcher shutting down. */
type StopReason = 'stopped' | 'shutdown' | 'halted';

/** Where this dispatcher is, for the session.start options of v23. */
export interface SessionPlace {
  /** The Vibench home: ensureCwd makes directories only under it. */
  vibenchHome: string;
  /** The host this dispatcher reaches the server at (server_url): MCP servers may be there, besides loopback. */
  serverHost: string;
  /** The MCP relay (KI-147, KI-148): the Agent reaches the session's MCP servers through it. Tests may leave it out. */
  mcpRelay?: McpRelay;
}

interface RunningSession {
  agentId: AgentId;
  /** The Agent process (its process group id), once the driver reported it. */
  pid?: number;
  /** Undefined while agent is starting. */
  agent?: AgentSession;
  opening?: Promise<AgentSession>;
  /**
   * Present until the start is over: the initial prompt handed to the Agent, or the start given up. Set before
   * the driver is called, which may report events from inside that call (unlike opening).
   */
  startup?: Promise<void>;
  /** The open succeeded. An agent without it is what a failed open could not clean up. */
  opened?: boolean;
  /** Requests reported to the server and not answered or cancelled yet. */
  pending: Set<string>;
  stopReason?: StopReason;
  /** Settles once session.ended has been reported. */
  ended: Promise<void>;
  markEnded: () => void;
  /** Lets go of the session's addresses on the MCP relay; called when it ends or fails to open. */
  releaseMcp?: () => void;
}

export class SessionManager {
  private readonly sessions = new Map<string, RunningSession>();
  /** Starts still probing their protected working directory: settles once the start has registered the session, or failed to. */
  private readonly probing = new Map<string, Promise<void>>();
  private stopping = false;
  private storageFailed = false;

  constructor(
    private readonly drivers: DriverRegistry,
    private readonly events: EventLog,
    private readonly log: Logger,
    private readonly privacy: PrivacyOptions = defaultPrivacy(homedir()),
    private readonly deadlines: AgentDeadlines = DEFAULT_DEADLINES,
    /** The driver reported the pid of a session's process: its record in state_dir names the session from now on. */
    private readonly claim: (pid: number, agent: AgentId, sessionId: string) => void = () => {},
    /** Without it MCP servers may only be on loopback and ensureCwd is refused. dispatcher.ts always gives it. */
    private readonly place?: SessionPlace,
  ) {}

  /** The sessions running in this process and the pid of each one's Agent process: process group id → session id. */
  runningProcesses(): Map<number, string> {
    const running = new Map<number, string>();
    for (const [sessionId, session] of this.sessions) if (session.pid !== undefined) running.set(session.pid, sessionId);
    return running;
  }

  async start(payload: LocalCommandPayload<'session.start'>): Promise<void> {
    if (this.stopping) throw new CommandError('shutting_down', 'dispatcher is shutting down');
    this.assertMcpServers(payload.mcpServers);
    // A working directory behind a waiting privacy prompt would hang statSync below, and the Agent after it.
    // Only one in a protected location is probed; any other registers without waiting, as before.
    if (!protectedTargets([payload.cwd], this.privacy.locations).length) return this.open(payload);
    const { sessionId } = payload;
    if (this.probing.has(sessionId)) throw new CommandError('session_exists', `session ${sessionId} is already starting`);
    // A session.stop that comes during the probe waits until this start has registered the session, or failed to.
    const registered = Promise.withResolvers<void>();
    this.probing.set(sessionId, registered.promise);
    let opened: Promise<void>;
    try {
      await assertReachable([payload.cwd], this.privacy);
      // From here to registering the session nothing waits, so shutdownAll cannot miss it.
      if (this.stopping) throw new CommandError('shutting_down', 'dispatcher is shutting down');
      // open runs up to its first wait at once: by then the session is registered, or open has failed.
      opened = this.open(payload);
    } finally {
      this.probing.delete(sessionId);
      registered.resolve();
    }
    return opened;
  }

  private async open(payload: LocalCommandPayload<'session.start'>): Promise<void> {
    const { sessionId } = payload;
    if (this.sessions.has(sessionId))
      throw new CommandError('session_exists', `session ${sessionId} is already running`);
    const driver = this.drivers.get(payload.agent);
    const options: OpenOptions = {
      sessionId,
      systemAppend: payload.systemAppend,
      permissions: payload.permissions,
      cli: payload.cli,
      cwd: payload.cwd,
      planMode: payload.planMode,
      model: payload.model,
      effort: payload.effort,
      env: payload.env,
      claudeRuntime: payload.claudeRuntime,
      ...(payload.claudeTools && { claudeTools: payload.claudeTools }),
      ...(payload.claudeAuth && { claudeAuth: payload.claudeAuth }),
      mcpServers: payload.mcpServers,
      mcpStrict: payload.mcpStrict,
      builtinTools: payload.builtinTools,
      loadSettings: payload.loadSettings,
      interactive: payload.interactive,
      systemPrompt: payload.systemPrompt,
    };
    // Before anything is made for the session: a refusal must not leave the ensureCwd directory behind.
    driver.assertSupported?.(options);
    if (payload.ensureCwd) ensureCwd(payload.cwd, this.place?.vibenchHome);
    if (!statSync(payload.cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new CommandError('path_not_found', `working directory does not exist: ${payload.cwd}`);
    }

    const { promise: ended, resolve: markEnded } = Promise.withResolvers<void>();
    const startup = Promise.withResolvers<void>();
    const session: RunningSession = {
      agentId: payload.agent,
      pending: new Set(),
      ended,
      markEnded,
      startup: startup.promise,
    };
    // After every check that refuses: the hosts were checked on the server's addresses, the Agent gets the relay's.
    const limit = typeof driver.mcpCallLimitMs === 'function' ? driver.mcpCallLimitMs(options) : driver.mcpCallLimitMs;
    const stable =
      payload.agent === 'agy' && options.systemPrompt !== undefined
        ? { sessionId, resume: !!payload.resume }
        : undefined;
    const relayed = payload.mcpServers?.length
      ? this.place?.mcpRelay?.register(payload.mcpServers, limit, stable)
      : undefined;
    this.events.begin(sessionId, payload.firstSeq);
    this.sessions.set(sessionId, session);
    if (relayed) {
      options.mcpServers = relayed.servers;
      options.mcpToolTimeoutMs = limit ?? MCP_AGENT_TIMEOUT_MS;
      if (stable) options.prepareMcp = relayed.prepare;
      session.releaseMcp = relayed.release;
    }
    try {
      await this.openAgent(payload, driver, options, session);
    } finally {
      session.startup = undefined;
      startup.resolve();
    }
  }

  /** Opens the Agent of a registered session and hands it the initial prompt. */
  private async openAgent(
    payload: LocalCommandPayload<'session.start'>,
    driver: AgentDriver,
    options: OpenOptions,
    session: RunningSession,
  ): Promise<void> {
    const { sessionId } = payload;
    const listener = (event: DriverEvent) => this.onDriverEvent(sessionId, session, event);
    const open = (signal: AbortSignal) => (payload.resume ? driver.resume(payload.resume, { ...options, signal }, listener) : driver.create({ ...options, signal }, listener))
      .catch((error: unknown) => {
        if(error instanceof DriverStartError && error.ownedSession)session.agent=error.ownedSession;
        else {
          session.releaseMcp?.();
          this.sessions.delete(sessionId);
        }
        if (error instanceof DriverStartError) throw new CommandError(error.code, error.message, error.detail);
        throw error;
      });
    // An Agent that does not get ready in time is ended; a privacy prompt in its way is named (privacy.ts).
    const opened = withDeadline(open, {
      ms: (this.deadlines.agentOpenMs?.[payload.agent] ?? this.deadlines.openMs) + (driver.extraOpenMs?.(options) ?? 0),
      probeLeadMs: this.deadlines.probeLeadMs,
      entries: () => [...agentEntries(payload.agent, this.privacy), payload.cwd],
      privacy: this.privacy,
      what: `${payload.agent} start`,
    });
    session.opening = opened;
    const agent = await opened;
    session.agent = agent;
    session.opened = true;
    if (session.stopReason === 'halted') throw new CommandError('claude_halted', 'Claude 已暂停');
    if (this.stopping || this.storageFailed)
      throw new CommandError('shutting_down', 'dispatcher stopped before the initial input was sent');
    // session.stop came while it was starting and ends it now (stop()): it started, the prompt is not sent.
    if (session.stopReason === 'stopped') return;
    // A failed first send leaves the opened process owned, so stop/resume cannot duplicate it.
    if (payload.prompt !== undefined) await agent.send(payload.prompt, payload.images);
    this.log.info('session started', { sessionId, permissions: payload.permissions, cwd: payload.cwd });
  }

  async send(payload: LocalCommandPayload<'session.send'>): Promise<void> {
    const starting = this.startInProgress(payload.sessionId);
    if (starting) await starting;
    await this.agentOf(payload.sessionId).send(payload.text, payload.images, payload.inputId);
  }

  async compact(payload: LocalCommandPayload<'session.compact'>): Promise<void> {
    const starting = this.startInProgress(payload.sessionId);
    if (starting) await starting;
    await this.agentOf(payload.sessionId).compact();
  }

  async interrupt(payload: LocalCommandPayload<'session.interrupt'>): Promise<void> {
    const starting = this.startInProgress(payload.sessionId);
    if (starting) await starting;
    const agent = this.agentOf(payload.sessionId);
    await agent.interrupt();
    this.cancelPending(payload.sessionId, 'interrupted');
  }

  /** Protocol v16. What claude reports after the stop comes as ordinary session.message events. */
  async stopTask(payload: LocalCommandPayload<'session.stop_task'>): Promise<void> {
    const starting = this.startInProgress(payload.sessionId);
    if (starting) await starting;
    await this.agentOf(payload.sessionId).stopTask(payload.taskId);
  }

  /**
   * Returns once session.ended has been reported. A session still starting is stopped once its Agent is
   * there: answering session_not_found would leave the process coming up with nobody to end it.
   */
  async stop(payload: LocalCommandPayload<'session.stop'>): Promise<void> {
    // A start still probing its working directory: whatever it registers is stopped below, nothing else.
    const probing = this.probing.get(payload.sessionId);
    if (probing) await probing;
    const starting = this.sessions.get(payload.sessionId);
    if (starting && !starting.agent && starting.startup) {
      // Before the wait: start sees it and sends no prompt to a process being stopped.
      if (starting.stopReason !== 'halted') starting.stopReason = 'stopped';
      // An open that fails without leaving a process takes the session off the map: session_not_found below.
      await starting.startup;
    }
    const agent = this.agentOf(payload.sessionId);
    await end(this.sessions.get(payload.sessionId)!, agent, 'stopped');
  }

  async answer(payload: LocalCommandPayload<'session.answer'>): Promise<void> {
    const starting = this.startInProgress(payload.sessionId);
    if (starting) await starting;
    const agent = this.agentOf(payload.sessionId);
    const session = this.sessions.get(payload.sessionId)!;
    if (!session.pending.has(payload.requestId)) {
      throw new CommandError(
        'request_not_found',
        `no pending request ${payload.requestId} in session ${payload.sessionId}`,
      );
    }
    await agent.answer(payload.requestId, payload.response);
    session.pending.delete(payload.requestId);
  }

  /**
   * Ends every agent process because the dispatcher is going away; the server did not ask for
   * it, so the sessions end with reason shutdown. Returns once every session.ended has been reported.
   */
  async shutdownAll(): Promise<void> {
    this.stopping = true;
    const stops = await Promise.allSettled(
      [...this.sessions.values()].map(async (session) => {
        const agent = session.agent ?? (await session.opening?.catch(() => undefined));
        if (agent) await end(session, agent, 'shutdown');
      }),
    );
    const failure = stops.find((stop) => stop.status === 'rejected');
    if (failure) throw failure.reason;
  }

  isClaude(sessionId: string): boolean { return this.sessions.get(sessionId)?.agentId === 'claude'; }

  async haltClaude(): Promise<void> {
    const halted = [...this.sessions].filter(([, session]) => session.agentId === 'claude');
    for (const [, session] of halted) session.stopReason = 'halted';
    await Promise.all(
      halted.map(async ([, session]) => {
        const agent = session.agent ?? (await session.opening?.catch(() => undefined));
        if (agent) await end(session, agent, 'halted');
      }),
    );
  }

  /**
   * MCP servers (v23) only on loopback or the server's own host, for both Agents: Claude lets them past
   * its proxy, and which hosts that is is not the server's to say (kb/docs/dispatcher-protocol.md v23).
   */
  private assertMcpServers(servers: readonly McpServer[] | undefined): void {
    for (const server of servers ?? []) {
      if (!allowedMcpHost(mcpHost(server.url), this.place?.serverHost))
        throw new CommandError(
          'invalid_command',
          `MCP server ${server.name} is neither on this machine nor on the server's host: ${server.url}`,
        );
      // dispatcher.ts puts its own home in this variable over the Server's value: it would be the wrong bearer.
      if (server.bearerTokenEnv === DEVICE_HOME_VARIABLE)
        throw new CommandError(
          'invalid_command',
          `MCP server ${server.name}: ${DEVICE_HOME_VARIABLE} is set by the dispatcher and cannot hold a credential`,
        );
    }
  }

  /**
   * What a command other than stop waits for when it comes during a start (probing the working directory,
   * opening the Agent, handing it the initial prompt), so that it neither finds no Agent nor gets ahead of that
   * prompt. Undefined when no start is going on: the command then runs at once.
   */
  private startInProgress(sessionId: string): Promise<void> | undefined {
    const session = this.sessions.get(sessionId);
    if (session) return session.startup && this.afterStart(sessionId, session, session.startup);
    return this.probing.get(sessionId)?.then(() => this.startInProgress(sessionId));
  }

  /** Refuses the command when the start it waited for did not leave a session to run it on. */
  private async afterStart(sessionId: string, session: RunningSession, startup: Promise<void>): Promise<void> {
    await startup;
    if (session.stopReason === 'halted') throw new CommandError('claude_halted', 'Claude 已暂停');
    if (this.stopping || this.storageFailed) throw new CommandError('shutting_down', 'dispatcher is shutting down');
    if (session.stopReason || !session.opened || this.sessions.get(sessionId) !== session) throw notRunning(sessionId);
  }

  private agentOf(sessionId: string): AgentSession {
    const agent = this.sessions.get(sessionId)?.agent;
    if (!agent) throw notRunning(sessionId);
    return agent;
  }

  private cancelPending(sessionId: string, reason: RequestCancelReason) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    for (const requestId of session.pending)
      this.events.append(sessionId, 'session.request_cancelled', { requestId, reason });
    session.pending.clear();
  }

  private onDriverEvent(sessionId: string, session: RunningSession, event: DriverEvent) {
    try {
      if (!this.storageFailed) this.recordDriverEvent(sessionId, session, event);
    } finally {
      if (event.type === 'exited') {
        session.releaseMcp?.();
        this.sessions.delete(sessionId);
        session.markEnded();
      }
    }
  }

  /** The device store failed (local-runner.ts abandon, D22): no more events are taken and no start goes. */
  storageUnavailable(): void { this.storageFailed = true; this.stopping = true; }

  private recordDriverEvent(sessionId: string, session: RunningSession, event: DriverEvent) {
    switch (event.type) {
      case 'spawned':
        session.pid = event.pid;
        this.claim(event.pid, session.agentId, sessionId);
        return;
      case 'started': {
        const { type: _, ...payload } = event;
        this.events.append(sessionId, 'session.started', payload);
        return;
      }
      case 'agent_session_changed': {
        const { type: _, ...payload } = event;
        this.events.append(sessionId, 'session.agent_session_changed', payload);
        return;
      }
      case 'context_start':
        this.events.append(sessionId, 'session.context_start', { parts: event.parts });
        return;
      case 'message':
        this.events.append(sessionId, 'session.message', { message: event.message });
        return;
      case 'request': {
        const { type: _, ...payload } = event;
        session.pending.add(event.requestId);
        this.events.append(sessionId, 'session.request', payload);
        return;
      }
      case 'request_cancelled':
        if (!session.pending.delete(event.requestId)) return;
        this.events.append(sessionId, 'session.request_cancelled', {
          requestId: event.requestId,
          // Closing agent withdraws its requests; the reason is why it is being closed.
          reason: session.stopReason ?? event.reason,
        });
        return;
      case 'exited':
        this.cancelPending(sessionId, session.stopReason ?? 'session_ended');
        this.sessions.delete(sessionId);
        this.events.append(sessionId, 'session.ended', endedPayload(session, event));
        session.markEnded();
        this.log.info('session ended', { sessionId, exitCode: event.exitCode, signal: event.signal });
    }
  }
}

function notRunning(sessionId: string): CommandError {
  return new CommandError('session_not_found', `session ${sessionId} is not running on this dispatcher`);
}

/**
 * ensureCwd (v23): makes cwd when it is missing, only under the Vibench home with links followed, and
 * checks again after making it. The home itself does not count.
 */
function ensureCwd(cwd: string, home: string | undefined): void {
  if (home === undefined)
    throw new CommandError('invalid_command', 'this dispatcher has no Vibench home to make the working directory in');
  // realPath folds `..` by name before it follows links, the file system takes `link/..` from where the link
  // points: with a `..` the path checked would not be the one made. Without one they are the same path.
  if (cwd.split('/').includes('..'))
    throw new CommandError('invalid_command', `a working directory to make cannot have a .. segment: ${cwd}`);
  const root = realPath(home);
  assertUnder(cwd, root);
  mkdirSync(cwd, { recursive: true });
  assertUnder(cwd, root);
}

function assertUnder(cwd: string, root: string): void {
  if (!realPath(cwd).startsWith(`${root}/`) || brokenLinkIn(cwd))
    throw new CommandError('invalid_command', `working directory is not under the Vibench home ${root}: ${cwd}`);
}

/** A link in the part of the path that does not exist yet: realPath takes a broken one as a plain name. */
function brokenLinkIn(path: string): boolean {
  for (let current = resolve(path); !existsSync(current); current = dirname(current))
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
  return false;
}

async function end(session: RunningSession, agent: AgentSession, reason: StopReason): Promise<void> {
  // A simultaneous shutdown or user stop must not turn a safety halt into an auto-resume.
  if (session.stopReason !== 'halted') session.stopReason = reason;
  await agent.stop();
  await session.ended;
}

function endedPayload(
  session: RunningSession,
  event: Extract<DriverEvent, { type: 'exited' }>,
): EventPayload<'session.ended'> {
  const { exitCode, error } = event;
  if (session.stopReason) return { reason: session.stopReason, exitCode };
  if (exitCode === 0 && !error) return { reason: 'exited', exitCode };
  const message =
    error?.message ?? `${session.agentId} exited with ${exitCode === null ? `signal ${event.signal}` : `code ${exitCode}`}`;
  return { reason: 'failed', exitCode, error: { message, ...(error?.detail && { detail: error.detail }) } };
}
