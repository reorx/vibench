import type { DevicePerformance } from './performance.ts';
import { Probes } from './permissions/children.ts';
import { StorageMeter } from './commands/storage.ts';
import { authorizeAccess, configureAccess, revokeAccess, syncAccess } from './commands/access.ts';
import { dispatcherIdentity, ensureSshKey } from './identity.ts';
import { readBoot } from './boot.ts';
import { deviceCheck } from './commands/checks.ts';
// Ties the connection, the device's sessions and the command handlers together.
import { ClaudeGuard } from './agents/claude/guard.ts';
import {
  CLAUDE_AUTH_UNAVAILABLE,
  claudeKeyRedactor,
  reapClaudeAuthFiles,
  withoutClaudeAuth,
} from './agents/claude/auth.ts';
import { spawnClaude } from './agents/claude/process.ts';
import { claudeEnvironment } from './agents/claude/proxy.ts';
import { agentEnvironment } from './agents/environment.ts';
import { accessSync, constants as fsConstants, mkdirSync, rmSync, statSync } from 'node:fs';

import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DeviceSessions } from './device-sessions.ts';
import { DEVICE_STORE_FILE, openDeviceStore } from './session-store.ts';
import {
  COMMAND_NAMES,
  PROTOCOL_VERSION,
  type AgentId,
  type Command,
  type FailureResult,
  type Hello,
  type ProtocolError,
  type Result,
  type SessionsDownMessage,
} from '@vibench/protocol';
import { DriverRegistry } from './agents/registry.ts';
import { VERSION } from './version.ts';
import type { AgentDriver } from './agents/interface.ts';
import { attachmentStat, attachmentWrite } from './commands/attachments.ts';
import { fsCreate, fsRead, fsReadBytes, fsReplace, fsStat } from './commands/fs.ts';
import { FolderDialog, type FolderDialogOptions } from './commands/dialog.ts';
import { Folders } from './commands/folders.ts';
import { repoValidate, repoChanges, repoCommits, repoStatus } from './commands/repo.ts';
import {
  cleanRemovals,
  worktreeCreate,
  worktreeFastForward,
  worktreeRemove,
  worktreeRepair,
  worktreeStatus,
} from './commands/worktree.ts';
import { resolveClaudePath, type Config } from './config.ts';
import { lastDownloadFailure, selfUpdate, updateMarker } from './self-update.ts';
import { Connection, DEFAULT_TIMING, type Timing } from './connection.ts';
import { CommandError } from './errors.ts';
import type { Logger } from './log.ts';
import { claimAgentProcess, processRecorder, reapOrphans, reapHerdrOrphans, type RecordProcess } from './orphans.ts';
import { ProcessMonitor, type ProcessMonitorOptions } from './monitor.ts';
import { processEnd } from './commands/process.ts';
import { credentialsRedactor } from './local-runner.ts';
import { mcpHost } from './agents/mcp.ts';
import { McpRelay } from './agents/mcp-relay.ts';
import {
  agentEntries,
  assertReachable,
  DEFAULT_DEADLINES,
  defaultPrivacy,
  withDeadline,
  type AgentDeadlines,
  type DeadlineOptions,
  type PrivacyOptions,
} from './privacy.ts';
import { HerdrBridge } from './herdr/bridge.ts';
import type { TerminalEnvironment } from './agents/terminal-environment.ts';

export { FatalError, type Timing } from './connection.ts';

export { VERSION };

export interface DispatcherDeps {
  terminal?: TerminalEnvironment;
  perf?: DevicePerformance;
  driver: AgentDriver;
  guard?: ClaudeGuard;
  herdr?: HerdrBridge;
  additionalDrivers?: AgentDriver[];
  log: Logger;
  timing?: Timing;
  /** macOS privacy: where the protected locations are and how they are probed (privacy.ts). */
  privacy?: PrivacyOptions;
  deadlines?: AgentDeadlines;
  /** Records the Agent processes this dispatcher starts itself (the claude --version of hello); main.ts gives the drivers the same. */
  record?: RecordProcess;
  /** Tests: the system this runs on. */
  platform?: NodeJS.Platform;
  /** Tests: what stands in for the system's folder window. */
  dialog?: Pick<FolderDialogOptions, 'command'>;
  /** Tests: the monitor's interval, process table and machine figures. */
  monitor?: Pick<ProcessMonitorOptions, 'timing' | 'processTable' | 'machine'>;
}

/** Where the system puts temporary folders, also under the names its links lead to. */
const TEMPORARY = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];

/** Throws when state_dir is not a directory this process can write. */
function usableStateDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  if (!statSync(dir).isDirectory()) throw new Error(`state_dir ${dir} is not a directory`);
  accessSync(dir, fsConstants.W_OK);
}

export class Dispatcher {
  private probes = new Probes();
  /** The device's sessions reach their MCP servers through it (KI-147, KI-148); stopped with the sessions. */
  private readonly mcpRelay: McpRelay;
  private readonly connection: Connection;
  private readonly log: Logger;
  private readonly perf?: DevicePerformance;
  private readonly timing: Timing;
  private stopping = false;
  private sshPublicKey?: string;
  private readonly guard: ClaudeGuard;
  private readonly herdr?: HerdrBridge;
  private readonly mac: boolean;
  private claudeAuthReapFailed = false;
  private readonly drivers: DriverRegistry;
  private readonly terminal?: TerminalEnvironment;
  /** The checks of the Agents (agent.inspect, agent.version): ended too when the connection they answer on is lost. */
  private readonly inspections = new Map<AbortController, Promise<unknown>>();
  /** One at a time for each Agent. A lost connection leaves them running: half an update is worse than no answer. */
  private readonly updates = new Map<AgentId, { abort: AbortController; done: Promise<unknown> }>();
  private readonly privacy: PrivacyOptions;
  private readonly deadlines: AgentDeadlines;
  private readonly record: RecordProcess;
  private readonly folders: Folders;
  private readonly dialog: FolderDialog;
  private readonly storage: StorageMeter;
  private readonly monitor: ProcessMonitor;
  /** The sessions this dispatcher runs itself (as_…, the device store): made in run(), before connecting. */
  private device?: DeviceSessions;

  constructor(
    private readonly config: Config,
    deps: DispatcherDeps,
  ) {
    this.log = deps.log;
    this.terminal = deps.terminal;
    this.perf = deps.perf;
    // A state_dir that cannot be used is a failed start (决定 31), as the event store's load made it before B10: the
    // device store, the process records and the auth files all live there.
    usableStateDir(config.stateDir);
    this.storage = new StorageMeter(config);
    this.guard = deps.guard ?? new ClaudeGuard();
    this.mac = (deps.platform ?? process.platform) === 'darwin';
    this.herdr = config.herdr && this.mac ? (deps.herdr ?? new HerdrBridge(config)) : undefined;
    this.timing = deps.timing ?? DEFAULT_TIMING;
    this.privacy = deps.privacy ?? defaultPrivacy(config.home, agentEnvironment());
    this.deadlines = deps.deadlines ?? DEFAULT_DEADLINES;
    const system = { home: config.home, platform: deps.platform ?? process.platform };
    this.folders = new Folders({
      ...system,
      privacy: this.privacy,
      volumes: '/Volumes',
      leaveOut: [...TEMPORARY, tmpdir(), config.vibenchHome, config.worktreeRoot],
    });
    this.dialog = new FolderDialog({ ...system, ...deps.dialog });
    this.drivers = new DriverRegistry([deps.driver, ...(deps.additionalDrivers ?? [])]);
    this.record = deps.record ?? processRecorder(config.stateDir, deps.log);
    this.mcpRelay = new McpRelay({ log: deps.log, stateDir: config.stateDir });
    this.monitor = new ProcessMonitor({
      stateDir: config.stateDir,
      vibenchHome: config.vibenchHome,
      running: () => this.runningProcesses(),
      log: deps.log,
      ...deps.monitor,
    });
    this.connection = new Connection(
      {
        url: config.serverUrl,
        token: config.token,
        dispatcherId: config.dispatcherId,
        ownerSocket: config.ownerSocket,
      },
      {
        versionMismatch: config.autoUpdate
          ? async (reason) => {
              if (!import.meta.dirname.startsWith('/$bunfs/'))
                throw new Error('self-update requires the compiled dispatcher');
              // Stop owned agents and flush their transport records before replacing and exiting.
              this.stopping = true;
              this.folders.stop();
              this.dialog.stop();
              this.storage.stop();
              await this.stopHerdr();
              await this.endAgentCommands();
              await this.shutdownSessions();
              const outcome = await selfUpdate({
                serverUrl: config.serverUrl,
                reason,
                executable: process.execPath,
                claudeProxy: config.claudeProxy,
                onAttempt: (route) =>
                  this.log.info('self-update download', { route: route === 'proxy' ? 'claude_proxy' : route }),
                stateDir: config.stateDir,
              });
              this.log.info('self-update', { outcome });
            }
          : undefined,
        retrying: () => this.perf?.startup.step('connect'),
        hello: () => {
          this.perf?.startup.step('handshake');
          return this.hello();
        },
        ready: (welcome) => {
          try {
            rmSync(updateMarker(config.stateDir), { force: true });
          } catch {
            this.log.warn('could not clear self-update backoff');
          }
          this.perf?.startup.step('align');
          this.connection.send({ kind: 'claude.guard', guard: this.guard.snapshot });
          if (this.herdr) this.connection.send(this.herdr.latest);
          const sample = this.monitor.latest;
          if (sample) this.connection.send(sample);
          this.device?.welcome(welcome);
          if (!this.device?.available) this.perf?.startup.finish();
        },
        message: (message, received, started) => this.onMessage(message, received, started),
        invalid: (frame, problem) => this.onInvalid(frame, problem),
        lost: () => {
          void this.herdr
            ?.closeAll()
            .catch((error) =>
              this.log.warn('could not close herdr controls after disconnect', { error: String(error) }),
            );
          this.device?.disconnect();
          this.dialog.stop();
          for (const controller of this.inspections.keys()) controller.abort();
        },
      },
      deps.log,
      this.timing,
    );
  }

  /**
   * Runs until shutdown(). Rejects with a FatalError when the dispatcher cannot go on. Before it
   * connects, it ends the claude processes the previous process of this dispatcher left running:
   * the hello that follows says they are gone, and the server may resume their sessions at once.
   */
  async run(): Promise<void> {
    if (!this.mac) this.logMissing();
    if (this.config.sshDir) this.sshPublicKey = await ensureSshKey(this.config.sshDir);
    this.guard.onChange = (guard) => {
      this.connection.send({ kind: 'claude.guard', guard });
      this.log.info('Claude protection changed', guard);
    };
    // The device's runner records the stop intent synchronously, before it ends a process.
    this.guard.onHalt = async () => {
      await this.device?.haltClaude();
    };
    this.guard.start();
    if (this.herdr) {
      this.herdr.onFrame = (frame) => this.connection.send(frame);
      this.herdr.onClosed = (message) => this.connection.send(message);
      this.herdr.onChange = (state) => this.connection.send(state);
    }
    // Every sample goes out, also when nothing changed: the server draws its charts from them.
    this.monitor.onChange = (state) => this.connection.send(state);
    try {
      this.perf?.startup.step('processes');
      await reapHerdrOrphans(this.config.stateDir, this.log, this.timing.orphanGraceMs);
      await reapOrphans(this.config.stateDir, this.log, this.timing.orphanGraceMs);
      void cleanRemovals(this.config.worktreeRoot);
      try {
        reapClaudeAuthFiles(this.config.stateDir);
      } catch {
        this.claudeAuthReapFailed = true;
        this.log.warn('could not recover Claude API credentials; API mode is unavailable until a successful restart');
      }
      // shutdown() may have come meanwhile; there is nothing to connect for then.
      if (this.stopping) return;
      // After the reaping (a process it recovers is no orphan, the credential file it writes is not reaped),
      // before connecting (sessions-on-device.md「逻辑变动」apps/dispatcher).
      this.device = this.startDeviceSessions();
      this.herdr?.start();
      this.monitor.start();
      this.perf?.startup.step('connect');
      await this.connection.run();
    } finally {
      this.guard.close();
      this.terminal?.cancel();
      await this.probes.stop();
      await this.monitor.stop();
      await this.stopHerdr();
      // After a fatal error: shutdown has done it already.
      await this.closeDrivers();
      // After its processes ended (shutdown): no more ticks, the store closed.
      this.device?.close();
      // Also when run ends with a fatal error, which does not go through shutdown: no port left listening.
      await this.mcpRelay.stop();
      await this.perf?.close();
      await this.terminal?.close();
    }
  }

  /**
   * Ends every Agent process (session.ended with reason shutdown), waits a bounded time for the
   * server to take what the device store holds for it, then closes the connection.
   */
  async shutdown(): Promise<void> {
    this.stopping = true;
    this.terminal?.cancel();
    this.folders.stop();
    this.dialog.stop();
    await this.probes.stop();
    this.storage.stop();
    await this.stopHerdr();
    await this.endAgentCommands();
    try {
      await this.shutdownSessions();
    } finally {
      const settled = (await this.device?.whenSettled(this.timing.shutdownAckMs)) ?? true;
      if (!settled)
        this.log.warn(
          'exiting before the server took everything of the device’s sessions; it is pushed on the next start',
          {
            waitedMs: this.timing.shutdownAckMs,
          },
        );
      this.connection.close();
    }
  }

  /** Ends the processes of the device's sessions. */
  private async shutdownSessions(): Promise<void> {
    try {
      await this.device?.shutdownAll();
    } finally {
      // Every session has ended: what is still held is dropped, nothing reaches the server after this.
      await this.mcpRelay.stop();
    }
  }

  /** What macOS has and this system does not (kb/docs/dispatcher-internals.md「macOS 和 Linux 的差别」): off, not broken. */
  private logMissing(): void {
    if (this.config.herdr) this.log.info('herdr is off: it works on macOS only');
    this.log.info('commands run at the same priority as the sessions: giving way works on macOS only');
  }

  /** The processes of the device's sessions: process group id → session id. */
  private runningProcesses(): Map<number, string> {
    return this.device?.runningProcesses() ?? new Map();
  }

  /**
   * The device store and the sessions on it. A store that cannot be used leaves them out (D22): the hello says
   * so, the sessions.* commands answer store_unavailable; the rest of the dispatcher goes on.
   */
  private startDeviceSessions(): DeviceSessions {
    const { config, log } = this;
    const startup = this.perf?.startup;
    startup?.step('open');
    const store = openDeviceStore(join(config.stateDir, DEVICE_STORE_FILE), { log, startup });
    startup?.step('sessions');
    return new DeviceSessions({
      store,
      deviceId: config.dispatcherId,
      perf: this.perf,
      send: (frame) => {
        const sent = this.connection.send(frame);
        if (sent && frame.kind === 'sessions.synced') startup?.finish();
        return sent;
      },
      log,
      runner: {
        terminal: this.terminal,
        drivers: this.drivers,
        guard: this.guard,
        log,
        privacy: this.privacy,
        deadlines: this.deadlines,
        place: { vibenchHome: config.vibenchHome, serverHost: mcpHost(config.serverUrl), mcpRelay: this.mcpRelay },
        attachmentRoot: config.attachmentRoot,
        claim: (pid, agent, sessionId) => this.claimProcess(pid, agent, sessionId),
        stopping: () => this.stopping,
        claudeAuthReapFailed: () => this.claudeAuthReapFailed,
      },
      // The next hello says the store cannot be used: the server stops sending the sessions.* commands.
      onUnavailable: () => this.connection.reconnect('the device store failed'),
    });
  }

  /**
   * The top-level boundary for stopping the herdr bridge: a herdr command that failed must not keep the
   * sessions from ending (KI-127). Shutdown signals the whole process group, so a command in flight is
   * killed with it; that is expected and logged as info.
   */
  private async stopHerdr(): Promise<void> {
    await this.herdr?.stop().catch((error: unknown) => {
      if (this.stopping) this.log.info('herdr controls did not close cleanly while stopping', { error: String(error) });
      else this.log.warn('could not close herdr controls', { error: String(error) });
    });
  }

  /** The boundary for the record of a session's process, like processRecorder for a new one. */
  private claimProcess(pid: number, agent: AgentId, sessionId: string): void {
    try {
      claimAgentProcess(this.config.stateDir, pid, agent, sessionId);
    } catch (error) {
      this.log.warn('could not record the session of an agent process', { pid, sessionId, error: String(error) });
    }
  }

  private async hello(): Promise<Hello> {
    const [claude, boot] = await Promise.all([
      probeClaude(
        resolveClaudePath(this.config.claudePath, process.env.PATH),
        this.guard,
        this.config.claudeProxy,
        this.record,
      ).catch((error: unknown) => {
        this.log.warn('could not run claude --version', { error: String(error) });
        return undefined;
      }),
      readBoot().catch((error: unknown) => {
        this.log.warn('could not read when the device started', { error: String(error) });
        return undefined;
      }),
    ]);
    let downloadFailed;
    try {
      downloadFailed = lastDownloadFailure(this.config.stateDir);
    } catch {
      this.log.warn('could not read self-update backoff');
    }
    if (!claude) this.log.warn('claude not found; set claude_path in the config');
    return {
      kind: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      claudeGuard: this.guard.snapshot,
      ...(this.herdr && { herdr: this.herdr.status }),
      dispatcher: {
        ...dispatcherIdentity(this.config, this.sshPublicKey),
        version: VERSION,
        downloadFailed,
        ...(boot && { boot }),
      },
      ...(claude && { claude }),
      ...(this.device?.hello() ?? { sessionsStore: { state: 'unavailable', reason: 'not_started' }, sync: [] }),
    };
  }

  private onMessage(message: Command | SessionsDownMessage, received: number, started: number) {
    if (message.kind === 'command') return void this.answer(message, received, started);
    if (this.perf) this.perf.sessions(() => this.device?.receive(message));
    else this.device?.receive(message);
  }

  private async answer(command: Command, received: number, started: number) {
    const auth = command.name === 'agent.inspect' ? command.payload.claudeAuth : undefined;
    const redact = credentialsRedactor(command.payload);
    this.log.debug('command', { id: redact(command.id), name: command.name, ...(auth && { authMode: auth.mode }) });
    const finish = this.perf?.begin(command, received, started);
    const start = performance.now();
    const result: Result = await this.execute(command).then(
      (payload) => ({ kind: 'result', id: command.id, name: command.name, ok: true, payload }) as Result,
      (error: unknown) => {
        // The stack is for whoever reads this log, not raw error text for the user: it stays here.
        if (!(error instanceof CommandError))
          this.log.error('command threw', {
            id: redact(command.id),
            name: command.name,
            stack: redact(error instanceof Error ? (error.stack ?? error.message) : String(error)),
          });
        const problem = toProtocolError(error);
        return failure(command.id, command.name, {
          code: problem.code,
          message: redact(problem.message),
          ...(problem.detail !== undefined && { detail: redact(problem.detail) }),
        });
      },
    );
    result.tookMs = performance.now() - start;
    finish?.(result, result.tookMs);
    if (!result.ok) {
      // A file lookup can legitimately answer that there is no such file.
      const miss =
        command.name === 'fs.stat' && (result.error.code === 'path_not_found' || result.error.code === 'not_a_file');
      this.log[miss ? 'debug' : 'warn']('command failed', {
        id: redact(command.id),
        name: command.name,
        error: result.error,
      });
    }
    if (!this.connection.send(result))
      this.log.warn('result dropped, the connection is gone', { id: redact(command.id) });
  }

  private async execute(command: Command): Promise<object> {
    const forAgent = isAgentCommand(command);
    if (this.stopping && (forAgent || command.name === 'herdr.terminal.open'))
      throw new CommandError('shutting_down', 'dispatcher is shutting down');
    if (forAgent && command.payload.agent === 'claude') this.guard.assertAllowed();
    if (
      this.claudeAuthReapFailed &&
      command.name === 'agent.inspect' &&
      command.payload.claudeAuth?.mode === 'api_key'
    )
      throw new CommandError('capability_unavailable', CLAUDE_AUTH_UNAVAILABLE);
    if (command.name.startsWith('herdr.terminal.') && !this.herdr)
      throw new CommandError('herdr_disabled', 'herdr is disabled');
    if (command.name.startsWith('permission.') && !this.mac)
      throw new CommandError('capability_unavailable', 'privacy permissions exist on macOS only');
    // git, statSync and a new file behind a waiting privacy prompt would hang; say so in seconds instead.
    const touched = touchedPaths(command);
    if (touched.length) await assertReachable(touched, this.privacy, (target) => this.folders.probe.ask(target));
    switch (command.name) {
      case 'perf.memory':
      case 'perf.record':
        if (this.stopping) throw new CommandError('shutting_down', 'dispatcher is shutting down');
        if (!this.perf) throw new CommandError('capability_unavailable', 'recording unavailable');
        return command.name === 'perf.memory' ? this.perf.memory() : this.perf.record(command.payload.seconds);
      case 'herdr.terminal.open':
        await this.herdr!.open(command.payload);
        return {};
      case 'herdr.terminal.write':
        await this.herdr!.write(command.payload.streamId, command.payload.inputs);
        return {};
      case 'herdr.terminal.close':
        await this.herdr!.close(command.payload.streamId);
        return {};
      case 'access.authorize':
        return authorizeAccess(command.payload, this.config);
      case 'access.configure':
        return configureAccess(command.payload, this.config);
      case 'access.revoke':
        return revokeAccess(command.payload, this.config);
      case 'access.sync':
        return syncAccess(command.payload, this.config);
      case 'permission.check':
        return this.probes.check();
      case 'permission.request':
        return this.probes.request(command.payload);
      case 'device.check':
        if (this.terminal) await this.terminal.ready;
        return deviceCheck(command.payload, this.config);
      case 'agent.inspect': {
        const { agent, claudeAuth } = command.payload;
        const driver = this.drivers.get(agent);
        return this.checkAgent(agent, 'inspection', this.deadlines.inspectMs, async (signal) => {
          if (this.terminal) await this.terminal.ready;
          signal.throwIfAborted();
          return driver.inspect(signal, claudeAuth && { claudeAuth });
        });
      }
      case 'agent.version': {
        const driver = this.drivers.get(command.payload.agent);
        return this.checkAgent(driver.agent, 'version check', this.deadlines.versionMs, (signal) =>
          driver.version(signal),
        );
      }
      case 'agent.update':
        return this.updateAgent(command.payload.agent);
      case 'repo.commits':
        return repoCommits(command.payload);
      case 'repo.changes':
        return repoChanges(command.payload);
      case 'repo.status':
        return repoStatus(command.payload);
      case 'repo.validate':
        return repoValidate(command.payload);
      case 'fs.read':
        return fsRead(command.payload);
      case 'fs.create':
        return fsCreate(command.payload);
      case 'fs.replace':
        return fsReplace(command.payload);
      case 'fs.stat':
        return fsStat(command.payload);
      case 'fs.readBytes':
        return fsReadBytes(command.payload);
      case 'fs.places':
        return this.folders.places();
      case 'fs.folders':
        return this.folders.list(command.payload);
      case 'fs.recentFolders':
        return this.folders.recent();
      case 'fs.createFolder':
        return this.folders.create(command.payload);
      case 'dialog.chooseFolder':
        return this.dialog.choose(command.payload);
      case 'dialog.close':
        return this.dialog.close(command.payload);
      case 'attachment.stat':
        return attachmentStat(command.payload, this.config.attachmentRoot);
      case 'attachment.write':
        return attachmentWrite(command.payload, this.config.attachmentRoot);
      case 'worktree.create':
        return worktreeCreate(command.payload, this.config.worktreeRoot);
      case 'worktree.status':
        return worktreeStatus(command.payload);
      case 'worktree.remove':
        return worktreeRemove(command.payload, this.config.worktreeRoot);
      case 'worktree.fast_forward':
        return worktreeFastForward(command.payload);
      case 'worktree.repair':
        return worktreeRepair(command.payload);
      // Not behind the Claude guard: they only write the intent into the store, the package's gates hold the rest.
      case 'sessions.open':
      case 'sessions.send':
      case 'sessions.interrupt':
      case 'sessions.stop':
      case 'sessions.answer':
      case 'sessions.cancel_request':
      case 'sessions.compact':
      case 'sessions.release':
      case 'sessions.configure':
      case 'sessions.add_request':
      case 'sessions.forget':
        if (!this.device) throw new CommandError('store_unavailable', 'the sessions of this device have not started');
        return this.device.execute(command.name, command.payload as never);
      case 'sessions.context':
        if (!this.device) throw new CommandError('store_unavailable', 'device unavailable');
        return this.device.context(command.payload);
      case 'sessions.inspect':
        if (!this.device) throw new CommandError('store_unavailable', 'device unavailable');
        return this.device.inspect(command.payload);
      case 'storage.measure':
        return this.storage.measure();
      case 'process.end':
        return processEnd(command.payload, {
          stateDir: this.config.stateDir,
          running: () => this.runningProcesses(),
          graceMs: this.timing.orphanGraceMs,
          log: this.log,
          stopEnded: (sessionId) => this.device?.stopEndedHeld(sessionId) ?? Promise.resolve(false),
        });
    }
  }

  /** A question to an Agent, under its deadline. Shutdown and a lost connection abort it too; only the deadline makes it privacy_* / agent_timeout. */
  private async checkAgent<T>(
    agent: AgentId,
    what: string,
    ms: number,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const check = withDeadline(run, this.agentDeadline(agent, what, ms, controller));
    this.inspections.set(controller, check);
    try {
      return await check;
    } finally {
      this.inspections.delete(controller);
    }
  }

  private async updateAgent(agent: AgentId): Promise<object> {
    const driver = this.drivers.get(agent);
    if (this.updates.has(agent))
      throw new CommandError('agent_update_running', `an update of ${agent} is running already`);
    const abort = new AbortController();
    const done = withDeadline(
      (signal) => driver.update(signal),
      this.agentDeadline(agent, 'update', this.deadlines.updateMs, abort),
    ).catch((error: unknown) => {
      if (!this.stopping || !abort.signal.aborted) throw error;
      const printed = error instanceof CommandError ? error.detail : undefined;
      throw new CommandError('shutting_down', `dispatcher is shutting down; the ${agent} update was ended`, printed);
    });
    this.updates.set(agent, { abort, done });
    this.log.info('agent update started', { agent });
    try {
      const report = await done;
      this.log.info('agent update finished', { agent, before: report.before, after: report.after });
      return report;
    } finally {
      this.updates.delete(agent);
    }
  }

  private agentDeadline(agent: AgentId, what: string, ms: number, abort: AbortController): DeadlineOptions {
    return {
      abort,
      ms,
      probeLeadMs: this.deadlines.probeLeadMs,
      entries: () => agentEntries(agent, this.privacy),
      privacy: this.privacy,
      what: `${agent} ${what}`,
    };
  }

  /** Stopping: ends what runs for the Agents outside a session, and waits for it. */
  private async endAgentCommands(): Promise<void> {
    for (const controller of this.inspections.keys()) controller.abort();
    for (const { abort } of this.updates.values()) abort.abort();
    await Promise.allSettled([...this.inspections.values(), ...[...this.updates.values()].map(({ done }) => done)]);
    await this.closeDrivers();
  }

  /** What does not end is still recorded: the next start ends it. It must not keep the sessions from being ended. */
  private async closeDrivers(): Promise<void> {
    const close = async (driver: AgentDriver) => {
      await driver.close?.();
    };
    for (const [index, result] of (await Promise.allSettled(this.drivers.all().map(close))).entries())
      if (result.status === 'rejected')
        this.log.warn('could not end the processes an agent left running', {
          agent: this.drivers.all()[index]!.agent,
          error: String(result.reason),
        });
  }

  // A command that breaks the protocol still gets an answer when it has an id to answer to.
  private onInvalid(frame: unknown, problem: string) {
    const { kind, id, name, payload, claudeAuth, requestId } = (frame ?? {}) as Record<string, unknown>;
    // A command carries it in its payload; sessions.claude_api at the top of the frame.
    const apiKey =
      (payload as { claudeAuth?: { apiKey?: unknown } } | undefined)?.claudeAuth?.apiKey ??
      (claudeAuth as { apiKey?: unknown } | undefined)?.apiKey;
    // Whatever it came to be, only its kind and request id are logged: it may carry a key in any field.
    if (kind === 'sessions.claude_api') {
      const redact = typeof apiKey === 'string' && apiKey ? claudeKeyRedactor(apiKey) : (text: string) => text;
      this.log.warn('ignored a sessions.claude_api frame that breaks the protocol', {
        kind,
        ...(typeof requestId === 'string' && { requestId: redact(requestId) }),
      });
      return;
    }
    if (typeof apiKey === 'string' && apiKey) {
      // The key and the session's credentials it may come with (review rl-p6-rev3 S2).
      const redact = credentialsRedactor(payload);
      this.log.warn('rejected a frame carrying Claude authentication');
      if (kind === 'command' && typeof id === 'string' && id && redact(id) === id)
        this.connection.send(
          failure(id, typeof name === 'string' ? redact(name) : 'unknown', {
            code: 'invalid_command',
            message: 'invalid command carrying Claude authentication',
          }),
        );
      return;
    }
    // The session's credentials (sessions.open) the same way, in whatever field.
    const redact = credentialsRedactor(payload);
    if (kind !== 'command' || typeof id !== 'string' || !id) {
      this.log.warn('ignored a frame that breaks the protocol', { problem: redact(problem) });
      return;
    }
    const commandName = typeof name === 'string' && name ? redact(name) : 'unknown';
    const message = (COMMAND_NAMES as readonly string[]).includes(commandName)
      ? `invalid ${commandName} command: ${redact(problem)}`
      : `unknown command: ${commandName}`;
    this.log.warn('rejected a command', { id: redact(id), name: commandName, problem: redact(problem) });
    // An id that carries one is not answered: the answer would quote it.
    if (redact(id) !== id) return;
    this.connection.send(failure(id, commandName, { code: 'invalid_command', message }));
  }
}

function failure(id: string, name: string, error: ProtocolError): FailureResult {
  return { kind: 'result', id, name, ok: false, error };
}

type AgentCommand = Extract<Command, { name: 'agent.inspect' | 'agent.version' | 'agent.update' }>;
const isAgentCommand = (command: Command): command is AgentCommand =>
  ['agent.inspect', 'agent.version', 'agent.update'].includes(command.name);

/** The repositories and worktrees a command runs git in, the directory it makes a file in, the file it replaces. */
function touchedPaths(command: Command): string[] {
  switch (command.name) {
    case 'repo.validate':
    case 'repo.commits':
    case 'repo.changes':
    case 'repo.status':
      return [command.payload.path];
    case 'fs.create':
      return [dirname(command.payload.path)];
    case 'fs.replace':
      return [command.payload.path];
    case 'fs.createFolder':
      return [command.payload.parent];
    case 'worktree.repair':
      return [command.payload.repoPath];
    case 'worktree.create':
      return [command.payload.repoPath, ...(command.payload.path ? [command.payload.path] : [])];
    case 'worktree.status':
    case 'worktree.remove':
    case 'worktree.fast_forward':
      return [command.payload.repoPath, command.payload.path];
    default:
      return [];
  }
}

/** detail is raw error text for the user (git's stderr, an OS error); an unclassified error has none. */
function toProtocolError(error: unknown): ProtocolError {
  if (error instanceof CommandError) {
    return { code: error.code, message: error.message, ...(error.detail !== undefined && { detail: error.detail }) };
  }
  return { code: 'internal_error', message: error instanceof Error ? error.message : String(error) };
}

async function probeClaude(
  path: string | undefined,
  guard: ClaudeGuard,
  proxy: string,
  record: RecordProcess,
): Promise<Hello['claude']> {
  guard.assertAllowed();
  if (!path || !statSync(path, { throwIfNoEntry: false })?.isFile()) return undefined;
  const proc = spawnClaude(
    path,
    ['--version'],
    { env: claudeEnvironment(proxy, withoutClaudeAuth(agentEnvironment())) },
    guard,
    record,
  );
  proc.stderr!.resume();
  let output = '';
  const finished = new Promise<number | null>((resolve) => proc.once('close', resolve));
  for await (const chunk of proc.stdout!) output += chunk.toString();
  const exitCode = await finished;
  const version = exitCode === 0 ? output.trim().split(/\s+/)[0] : undefined;
  return { path, ...(version && { version }) };
}
