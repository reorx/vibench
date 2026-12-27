// The stack for walking through the web by hand (or by an agent in a browser): the real server,
// the compiled dispatcher and Vite with /api forwarded to that server through a relay. The relay
// stands for the tunnel between the phone and the server: pausing it leaves the dispatcher's own
// connection alone, which pausing the server would not. It runs in the process that
// `pnpm stack up` starts and is controlled from other processes through a small HTTP server on
// 127.0.0.1, whose address is in the state file. scripts/stack.ts is the command line for both.
//
// Everything claude does happens in repositories below the run directory. At the end every process
// is stopped, the database and claude's session records are kept in the log directory, and the run
// directory is removed; the guardian does the same when the stack process dies.
import { BUILTIN_PREFERENCE_YAML } from '@vibench/prompts';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { Api } from './api.ts';
import { NOAUTH_DIR, keepArtifacts } from './artifacts.ts';
import { buildCli } from './cli.ts';
import type { DevicePlatform } from '../../../deploy/release/devices.ts';
import { LINUX_CHIPS, type LinuxChip, buildDevicePrograms, devicePlatforms } from './device-programs.ts';
import { MODEL, buildDispatcher, startDispatcher, stateDir } from './dispatcher.ts';
import { assertRunHome, runVibenchHome } from './vibench-home.ts';
import { type ProcessInfo, kill } from './processes.ts';
import { TcpProxy } from './proxy.ts';
import { type Child, E2E_DIR, Run, childEnv } from './run.ts';
import { type ServerHandle, USERNAME, freePort, killServer, relaunchServer, startServer } from './server.ts';
import { waitFor } from './wait.ts';
import { isolatedCodexHome, startWithAgent, type AgentConfig } from './codex.ts';
import { writePiWrapper } from './pi.ts';
import { type HostedBuild, type HostedSite, buildHostedWeb, serveHostedWeb, serveSandbox } from './hosted/web.ts';
import { FAULT_MODES, type FaultSpec, RecordingProxy } from './tunnel/proxy.ts';
import { hostConnected, hostPublicKey, hostVersionEnv, joinRelay, startRelay } from './tunnel/harness.ts';

const WEB_DIR = resolve(E2E_DIR, '..', 'web');
const VITE = join(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js');

export const STACK_DEVICE = 'dsp_stack';
/** The device name the web shows. */
const DEVICE_NAME = 'Mac mini';

/** Where a running stack of this checkout says where it is. Tests point it elsewhere. */
export const STATE_FILE = process.env.VIBENCH_STACK_STATE ?? join(E2E_DIR, 'tmp', 'stack.json');

export type DispatcherMode = 'normal' | 'logged-out';

export interface StackOptions {
  /** Explicit named herdr session for isolated verification; absent means disabled. */
  herdrSession?: string;
  /** Private control state for embedded test stacks; CLI stacks use STATE_FILE. */
  stateFile?: string;
  /** Isolate native Codex records; Claude-only walkthroughs keep their existing setup. */
  agy?: boolean;
  codex?: boolean;
  /** Also Pi, with the user's own login; its conversations stay in the run (pi.ts). */
  pi?: boolean;
  /** Pi with this configuration in place of the user's. */
  piAgentDir?: string;
  /** Where the log directory of this run is created. */
  logsIn?: string;
  username?: string;
  /** An empty string leaves the choice to claude. */
  model?: string;
  /**
   * Also the hosted Web: an isolated relay behind a fault-injecting proxy, the Server joined to it,
   * and the hosted build served on localhost (tunnel-spec「测试与验证」).
   */
  hosted?: boolean;
  /** Also the programs for Linux on this chip (x64 or arm64), for the server to hand out to a Linux machine. */
  linux?: string;
  /** Also the programs for a Mac with an Intel chip, which run on this one under Rosetta. */
  intelMac?: boolean;
  /** The server's time limit for background tasks after a main turn (VIBENCH_BACKGROUND_TIMEOUT_MINUTES); its default when absent. */
  backgroundTimeoutMinutes?: number;
  /** How long a session may wait for the user before the server releases its process (VIBENCH_IDLE_TIMEOUT_MINUTES, 0: never); its default when absent. */
  idleTimeoutMinutes?: number;
  /** JSON overrides for the Server's Coordinator limits (VIBENCH_COORDINATOR_LIMITS). */
  noCoordinatorConfig?: boolean;
  coordinatorLimits?: string;
}

function isLinuxChip(value: string): value is LinuxChip {
  return (LINUX_CHIPS as readonly string[]).includes(value);
}

/** The host name of this stack: the Server's (VIBENCH_HOST_NAME, in a valid pairing link) and the pairing page's. */
const HOSTED_HOST_NAME = 'Mac mini';

/** What the state file and GET /state hold. */
export interface StackState {
  pid: number;
  phase: 'starting' | 'ready' | 'stopping';
  logDir: string;
  root: string;
  controlUrl?: string;
  webUrl?: string;
  lanUrl?: string;
  serverUrl?: string;
  username?: string;
  password?: string;
  model?: string;
  /** The vibench command line compiled for this stack; its server hands out the same file. */
  cli?: string;
  /** The Dispatcher's VIBENCH_HOME, <root>/vibench-home: the command line, attachments, worktrees, state_dir and ssh are below it. */
  vibenchHome?: string;
  /** The device programs the server hands out (`up --linux`, `--intel-mac`), `<platform>/<program>`: replace them to try others. */
  deviceBinaries?: string;
  claude?: { path: string; version: string | null } | null;
  dispatcher?: { pid: number; mode: DispatcherMode; running: boolean };
  /** pid is the process that runs now, or the last one. */
  server?: { pid: number; paused: boolean; running: boolean };
  /** Between Vite and the server. */
  tunnel?: { url: string; paused: boolean };
  vite?: { pid: number };
  hosted?: HostedState;
}

/** The hosted part of a `up --hosted` stack. */
interface HostedState {
  /** The hosted Web, http://localhost:<port>: the Server's VIBENCH_WEB_ORIGIN and the passkeys' RP. */
  siteUrl: string;
  /** The page sandbox HTML artifacts run in, http://localhost:<another port> (artifact.vibench.dev's stand-in). */
  sandboxUrl: string;
  /** Opening it in a browser writes this stack's pairing into that browser and opens the app. */
  pairUrl: string;
  /** What the hosted Web connects to: the fault proxy in front of the relay. */
  relayUrl: string;
  hostId: string;
  /** The host's Noise public key a paired browser pins. */
  pinnedKey: string;
  relay: { pid: number; running: boolean };
  fault?: FaultSpec;
  /** The API version the Server reports when encrypted-version made it another than its own. */
  hostApiVersion?: number;
}

/** What `pause` can stop: the server process (SIGSTOP), or only the web's connection to it. */
export type Pausable = 'server' | 'tunnel';

export interface StopResult {
  signal: NodeJS.Signals;
  ms: number;
  code: number | null;
  exitSignal: NodeJS.Signals | null;
  offline: boolean;
}

export interface ServerKillResult {
  pid: number;
  /** Whether the dispatcher was running; it keeps running and reconnects once the server is back. */
  dispatcherRunning: boolean;
}

export interface ServerStartResult {
  pid: number;
  /** Until the server listened. */
  ms: number;
  /** Until the server saw the dispatcher online again; absent when no dispatcher is running. */
  deviceOnlineMs?: number;
}

export interface ShutdownResult {
  logDir: string;
  /** Still working in the run directory after every child had been stopped, and killed. */
  killed: ProcessInfo[];
  /** Could not be killed. Should always be empty. */
  remaining: ProcessInfo[];
  /** claude's project directories moved out of ~/.claude/projects into the log directory. */
  transcriptsMoved: string[];
}

export class Stack {
  private readonly run: Run;
  private readonly model: string;
  private herdrSession?: string;
  private backgroundTimeoutMinutes?: number;
  private idleTimeoutMinutes?: number;
  private platforms: DevicePlatform[] = [];
  private deviceBinaries?: string;
  private coordinatorLimits?: string;
  private readonly stateFile: string;
  private agyPath?: string;
  private piPath?: string;
  private codexHome?: string;
  private server?: ServerHandle;
  private api?: Api;
  private binary?: string;
  private cli?: string;
  private dispatcher?: Child;
  private mode: DispatcherMode = 'normal';
  private tunnel?: TcpProxy;
  private vite?: Child;
  private webUrl?: string;
  private lanUrl?: string;
  private readonly hosted: boolean;
  private relay?: Child;
  private relayPort = 0;
  private proxy?: RecordingProxy;
  private relayUrl?: string;
  private hostId?: string;
  private hostApiVersion?: number;
  private site?: HostedSite;
  private sandbox?: HostedSite;
  private hostedBuild?: HostedBuild;
  private control?: Server;
  private claude?: StackState['claude'];
  private readonly paused = new Set<Pausable>();
  private readonly resumeTimers = new Map<Pausable, NodeJS.Timeout>();
  private phase: StackState['phase'] = 'starting';
  private shutdownResult?: Promise<ShutdownResult>;
  private readonly ended = Promise.withResolvers<ShutdownResult>();

  private constructor(run: Run, model: string, stateFile: string, hosted: boolean) {
    this.run = run;
    this.model = model;
    this.stateFile = stateFile;
    this.hosted = hosted;
  }

  /** Resolves once the stack has been shut down and cleaned up, however that was asked for. */
  get finished(): Promise<ShutdownResult> {
    return this.ended.promise;
  }

  /** Builds the dispatcher and starts everything; resolves once the web can be used. */
  static async start({
    logsIn,
    username = USERNAME,
    model = MODEL,
    agy = false,
    codex = false,
    pi = false,
    piAgentDir,
    stateFile = STATE_FILE,
    hosted = false,
    herdrSession,
    linux,
    intelMac,
    backgroundTimeoutMinutes,
    idleTimeoutMinutes,
    coordinatorLimits,
    noCoordinatorConfig,
  }: StackOptions = {}): Promise<Stack> {
    if (herdrSession !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(herdrSession))
      throw new Error('invalid --herdr-session name');
    if (linux !== undefined && !isLinuxChip(linux)) throw new Error(`invalid --linux: ${LINUX_CHIPS.join(' or ')}`);
    if (
      backgroundTimeoutMinutes !== undefined &&
      !(Number.isSafeInteger(backgroundTimeoutMinutes) && backgroundTimeoutMinutes > 0)
    )
      throw new Error('invalid --background-timeout: whole minutes, at least 1');
    if (idleTimeoutMinutes !== undefined && !(Number.isSafeInteger(idleTimeoutMinutes) && idleTimeoutMinutes >= 0))
      throw new Error('invalid --idle-timeout: whole minutes, 0 to turn it off');
    if (coordinatorLimits !== undefined) {
      // Check syntax before starting anything. The Server validates the option names and values.
      try {
        JSON.parse(coordinatorLimits);
      } catch {
        throw new Error('invalid --coordinator-limits: expected JSON');
      }
    }
    const stack = new Stack(new Run({ logsIn, prefix: 'vibench-stack-' }), model, stateFile, hosted);
    stack.herdrSession = herdrSession;
    stack.platforms = devicePlatforms({ linux, intelMac });
    stack.backgroundTimeoutMinutes = backgroundTimeoutMinutes;
    stack.idleTimeoutMinutes = idleTimeoutMinutes;
    stack.coordinatorLimits = coordinatorLimits;
    stack.save();
    try {
      if (agy) {
        const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
        stack.agyPath = join(stack.run.root, 'agy-wrapper');
        writeFileSync(
          stack.agyPath,
          `#!/bin/sh
export HOME=${quote(homedir())}
if [ "$1" = acp ]; then shift; exec agy acp --gemini-dir ${quote(join(stack.run.root, 'gemini'))} "$@"; fi
exec agy "$@"
`,
          { mode: 0o755 },
        );
      }
      if (pi || piAgentDir !== undefined) stack.piPath = writePiWrapper(stack.run.root, piAgentDir);
      if (codex) stack.codexHome = isolatedCodexHome(stack.run);
      if (!noCoordinatorConfig) {
        const folder = join(stack.run.root, 'agent-home', '.agents');
        mkdirSync(folder, { recursive: true });
        writeFileSync(
          join(folder, 'coordinator.yaml'),
          BUILTIN_PREFERENCE_YAML.replace(/models: \[[^\n]*?\]/g, 'models: [sonnet]'),
        );
      }
      await stack.startAll(username);
    } catch (error) {
      await stack.shutdown(`start failed: ${String(error)}`);
      throw error;
    }
    return stack;
  }

  /**
   * The server's settings beyond startServer's own. childEnv leaves out the caller's VIBENCH_*
   * variables, so a setting for the server comes only from an option of the stack.
   */
  private serverEnv(sitePort: number): Record<string, string> {
    return {
      ...(this.hosted
        ? {
            VIBENCH_WEB_ORIGIN: `http://localhost:${sitePort}`,
            VIBENCH_HOST_NAME: HOSTED_HOST_NAME,
            VIBENCH_RELAY_STATE_DIR: this.hostStateDir,
          }
        : {}),
      ...(this.backgroundTimeoutMinutes === undefined
        ? {}
        : { VIBENCH_BACKGROUND_TIMEOUT_MINUTES: String(this.backgroundTimeoutMinutes) }),
      ...(this.idleTimeoutMinutes === undefined
        ? {}
        : { VIBENCH_IDLE_TIMEOUT_MINUTES: String(this.idleTimeoutMinutes) }),
      ...(this.deviceBinaries === undefined ? {} : { VIBENCH_DEVICE_BINARIES_DIR: this.deviceBinaries }),
      ...(this.coordinatorLimits === undefined ? {} : { VIBENCH_COORDINATOR_LIMITS: this.coordinatorLimits }),
      ...(process.env.VIBENCH_WORK_REPORT_TEMPLATE
        ? { VIBENCH_WORK_REPORT_TEMPLATE: process.env.VIBENCH_WORK_REPORT_TEMPLATE }
        : {}),
    };
  }

  /** Serve a fresh local build through the installed browser handlers, beside Vite. */
  private async lanEnv(): Promise<Record<string, string>> {
    const bind = process.env.VIBENCH_WEB_BIND;
    if (!bind) return {};
    const dir = join(this.run.root, 'web-lan');
    const build = spawnSync(process.execPath, [VITE, 'build', '--outDir', dir], {
      cwd: WEB_DIR,
      env: childEnv({}),
      encoding: 'utf8',
    });
    if (build.status !== 0) throw new Error(`LAN Web build failed:\n${build.stdout}\n${build.stderr}`);
    const port = await freePort();
    this.lanUrl = `http://${bind}:${port}`;
    return {
      VIBENCH_WEB_BIND: bind,
      VIBENCH_WEB_PORT: String(port),
      VIBENCH_WEB_DIST: dir,
      VIBENCH_COOKIE_SECURE: 'true',
    };
  }

  private async startAll(username: string): Promise<void> {
    assertRunHome(this.run, runVibenchHome(this.run));
    mkdirSync(join(this.run.root, 'repos'), { recursive: true });
    mkdirSync(join(this.run.root, NOAUTH_DIR), { recursive: true });
    this.log('building the dispatcher');
    this.binary = buildDispatcher(this.run);
    this.log('building the command line');
    this.cli = buildCli(this.run);
    if (this.platforms.length) {
      this.log(`building the programs for ${this.platforms.join(', ')}`);
      this.deviceBinaries = buildDevicePrograms(this.run, this.platforms);
    }
    const sitePort = this.hosted ? await this.startRelayProxy() : 0;
    this.server = await startServer(this.run, username, this.cli, {
      ...this.serverEnv(sitePort),
      ...(await this.lanEnv()),
    });
    this.api = new Api(this.server.url, this.run.root);
    await this.api.login(username, this.server.password);
    if (this.hosted) await this.startHosted(sitePort);
    await this.startDispatcher('normal');
    this.claude = (await this.api.device(STACK_DEVICE))?.claude;

    this.tunnel = await TcpProxy.start(this.server.port);
    const webPort = await freePort();
    this.vite = this.run.spawn(
      'vite',
      process.execPath,
      [VITE, WEB_DIR],
      childEnv({ VIBENCH_SERVER_URL: this.tunnel.url, VIBENCH_WEB_PORT: String(webPort) }),
    );
    const vite = this.vite;
    await waitFor('vite to listen', () => vite.output().includes('Local:') || (!vite.running && viteFailed(vite)), {
      timeoutMs: 60_000,
    });
    this.webUrl = `http://127.0.0.1:${webPort}`;

    this.control = createServer((request, response) => void this.handle(request, response));
    await new Promise<void>((done) => this.control!.listen(0, '127.0.0.1', done));
    this.phase = 'ready';
    this.save();
    this.log('ready', { webUrl: this.webUrl, logDir: this.run.logDir });
  }

  private get hostStateDir(): string {
    return join(this.run.root, 'relay-host');
  }

  /** The relay on its own port and the proxy in front of it; returns the port the hosted Web will have. */
  private async startRelayProxy(): Promise<number> {
    this.relayPort = await freePort();
    this.relay = await startRelay(this.run, this.relayPort);
    // A walkthrough downloads hundreds of MiB through it: faults only, no recording.
    this.proxy = new RecordingProxy();
    this.proxy.recording = false;
    this.relayUrl = await this.proxy.start(`ws://127.0.0.1:${this.relayPort}/ws`);
    return freePort();
  }

  /** The Server joins the relay by an invite; the hosted Web is built for this relay address and served. */
  private async startHosted(sitePort: number): Promise<void> {
    this.log('joining the relay');
    this.hostId = await joinRelay(this.run, this.hostStateDir, this.relayUrl!);
    await hostConnected(this.run, this.hostStateDir);
    this.log('building the hosted web');
    const sandboxPort = await freePort();
    this.hostedBuild = buildHostedWeb(join(this.run.root, 'web-hosted'), {
      origin: `http://localhost:${sitePort}`,
      relayUrl: this.relayUrl!,
      build: 'stack',
      sandboxOrigin: `http://localhost:${sandboxPort}`,
    });
    this.sandbox = await serveSandbox(this.hostedBuild, sandboxPort);
    this.site = await serveHostedWeb(this.hostedBuild, sitePort, () => ({
      relayUrl: this.relayUrl!,
      hostId: this.hostId!,
      pinnedKey: hostPublicKey(this.hostStateDir),
      hostName: HOSTED_HOST_NAME,
    }));
  }

  state(): StackState {
    const control = this.control?.address() as AddressInfo | null | undefined;
    return {
      pid: process.pid,
      phase: this.phase,
      logDir: this.run.logDir,
      root: this.run.root,
      controlUrl: control ? `http://127.0.0.1:${control.port}` : undefined,
      webUrl: this.webUrl,
      lanUrl: this.lanUrl,
      serverUrl: this.server?.url,
      username: this.server?.username,
      password: this.server?.password,
      model: this.model,
      cli: this.cli,
      vibenchHome: runVibenchHome(this.run),
      deviceBinaries: this.deviceBinaries,
      claude: this.claude,
      dispatcher: this.dispatcher && { pid: this.dispatcher.pid, mode: this.mode, running: this.dispatcher.running },
      server: this.server && {
        pid: this.server.child.pid,
        paused: this.paused.has('server'),
        running: this.server.child.running,
      },
      tunnel: this.tunnel && { url: this.tunnel.url, paused: this.paused.has('tunnel') },
      vite: this.vite && { pid: this.vite.pid },
      hosted: this.site && {
        siteUrl: this.site.url,
        sandboxUrl: this.sandbox!.url,
        pairUrl: `${this.site.url}/__stack/pair`,
        relayUrl: this.relayUrl!,
        hostId: this.hostId!,
        pinnedKey: hostPublicKey(this.hostStateDir),
        relay: { pid: this.relay!.pid, running: this.relay!.running },
        fault: this.proxy!.current,
        hostApiVersion: this.hostApiVersion,
      },
    };
  }

  // ---- the hosted part ----

  /** Ends the relay process at once: hosts and devices lose it, the local entry does not. */
  async killRelay(): Promise<void> {
    this.requireHosted();
    if (!this.relay!.running) throw new ControlError(409, '中转没有在运行');
    await this.relay!.stop('SIGKILL');
    this.log('relay killed');
    this.save();
  }

  /** Starts the relay again on the same port and database; returns once the host is back on it. */
  async startRelay(): Promise<{ hostMs: number }> {
    this.requireHosted();
    if (this.relay!.running) throw new ControlError(409, '中转已经在运行');
    const started = Date.now();
    this.relay = await startRelay(this.run, this.relayPort);
    await hostConnected(this.run, this.hostStateDir, 60_000);
    const result = { hostMs: Date.now() - started };
    this.log('relay started', result);
    this.save();
    return result;
  }

  /**
   * A fault on device pairs (src/tunnel/proxy.ts), or `encrypted-version`: the Server started again
   * reporting `apiVersion`, as a host upgraded or downgraded under the open pages.
   */
  async fault(spec: FaultSpec | { mode: 'encrypted-version'; apiVersion: number }): Promise<void> {
    this.requireHosted();
    if (spec.mode === 'encrypted-version') return this.restartHost(spec.apiVersion);
    if (!FAULT_MODES.includes(spec.mode)) throw new ControlError(400, `没有这种故障：${spec.mode}`);
    this.proxy!.setFault(spec);
    this.log('relay fault', { ...spec });
    this.save();
  }

  /** Ends the proxy's fault; a Server reporting another version is started again as itself. */
  async clearFault(): Promise<void> {
    this.requireHosted();
    this.proxy!.clearFault();
    if (this.hostApiVersion !== undefined) await this.restartHost(undefined);
    this.log('relay fault cleared');
    this.save();
  }

  private async restartHost(apiVersion: number | undefined): Promise<void> {
    const server = this.server!;
    if (server.child.running) await killServer(server);
    for (const name of ['BUN_OPTIONS', 'VIBENCH_E2E_API_VERSION']) delete server.env[name];
    Object.assign(server.env, hostVersionEnv(apiVersion));
    this.hostApiVersion = apiVersion;
    await relaunchServer(this.run, server);
    // The Api's own requests carry this checkout's versions; it is not asked while the versions differ.
    await hostConnected(this.run, this.hostStateDir, 60_000);
    this.log('host restarted', { apiVersion: apiVersion ?? 'own' });
    this.save();
  }

  /** A pairing link of the hosted origin (`<origin>/#offer=…`), made on the local entry. */
  async passkeyLink(): Promise<{ url: string; expiresAt: string }> {
    this.requireHosted();
    return this.api!.ok('POST', '/api/passkey-links');
  }

  private requireHosted(): void {
    if (!this.site) throw new ControlError(409, '这个环境没有托管 Web，用 up --hosted 启动');
  }

  // ---- what the control commands do ----

  inspectAgents() {
    return this.api!.ok('GET', `/api/devices/${STACK_DEVICE}/agents?refresh=1`);
  }

  async startAgent(issueId: string, config: AgentConfig) {
    if (config.agent === 'agy' && !this.agyPath) throw new ControlError(409, '请用 up --agy 启动隔离环境');
    if (config.agent === 'codex' && !this.codexHome) throw new ControlError(409, '请用 up --codex 启动隔离环境');
    const issue = await this.api!.issue(issueId);
    const project = (await this.api!.projects()).find((project) => project.id === issue.projectId);
    if (!project) throw new ControlError(404, 'Project not found');
    return startWithAgent(this.api!, this.run, project, issue, config);
  }

  async startDispatcher(mode: DispatcherMode): Promise<void> {
    if (this.dispatcher?.running) throw new ControlError(409, 'Dispatcher 已经在运行，先 stop 或用 restart');
    this.mode = mode;
    this.dispatcher = startDispatcher(this.run, this.binary!, {
      id: STACK_DEVICE,
      name: DEVICE_NAME,
      serverUrl: this.server!.url,
      token: this.server!.secret,
      herdrSession: this.herdrSession,
      model: this.model,
      // An empty claude configuration: claude starts, but is not logged in.
      env: {
        VIBENCH_FAKE_PERMISSIONS: process.env.VIBENCH_FAKE_PERMISSIONS ?? join(this.run.root, 'permissions.json'),
        VIBENCH_AGY_PATH: this.agyPath ?? join(this.run.root, 'agy-disabled'),
        VIBENCH_PI_PATH: this.piPath ?? join(this.run.root, 'pi-disabled'),
        ...(this.codexHome ? { CODEX_HOME: this.codexHome } : {}),
        ...(mode === 'logged-out' ? { CLAUDE_CONFIG_DIR: join(this.run.root, NOAUTH_DIR) } : {}),
      },
    });
    this.log('dispatcher started', { pid: this.dispatcher.pid, mode });
    this.save();
    await this.api!.waitForDevice(STACK_DEVICE, true);
  }

  /** Simulates an Agent crash while the stack's Dispatcher keeps running. */
  killAgent(sessionId: string): { pid: number } {
    const dispatcher = this.dispatcher;
    if (!dispatcher?.running) throw new ControlError(409, 'Dispatcher 没有运行');

    const dir = join(stateDir(this.run, STACK_DEVICE), 'agent-processes');
    const notRecorded = () => new ControlError(404, `本次 stack 没有登记会话 ${sessionId} 的 Agent 进程组`);
    if (!existsSync(dir)) throw notRecorded();
    if (realpathSync(dir) !== dir) throw new ControlError(409, 'Agent 进程登记目录指向了其他目录');
    type AgentRecord = { pid?: unknown; startedAt?: unknown; sessionId?: unknown };
    const records: { name: string; record: AgentRecord }[] = [];
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      const { name } = file;
      if (!file.isFile() || !/^\d+\.json$/.test(name)) continue;
      let content: string;
      try {
        content = readFileSync(join(dir, name), 'utf8');
      } catch (error) {
        // The Dispatcher can remove a registration after the directory was listed.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      const record = JSON.parse(content) as AgentRecord | null;
      if (record?.sessionId === sessionId) records.push({ name, record });
    }
    if (!records.length) throw notRecorded();
    if (records.length !== 1) throw new ControlError(409, `会话 ${sessionId} 有多条进程登记，无法确定要结束哪一组`);
    const { name, record } = records[0]!;
    const { pid, startedAt } = record;
    if (
      typeof pid !== 'number' ||
      !Number.isSafeInteger(pid) ||
      pid <= 1 ||
      name !== `${pid}.json` ||
      typeof startedAt !== 'string' ||
      !Number.isFinite(Date.parse(startedAt))
    ) {
      throw new ControlError(409, `会话 ${sessionId} 的进程登记无效`);
    }

    // Match the Dispatcher's UTC lstart timestamp, and require the group leader to still be its child.
    const ps = spawnSync('/bin/ps', ['-o', 'ppid=,pgid=,lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    });
    const [ppid, pgid, ...start] = (ps.stdout ?? '').trim().split(/\s+/);
    if (
      ps.status !== 0 ||
      Number(ppid) !== dispatcher.pid ||
      Number(pgid) !== pid ||
      start.length !== 5 ||
      Date.parse(`${start.join(' ')} UTC`) !== Date.parse(startedAt)
    ) {
      throw new ControlError(409, `进程组 ${pid} 的组长、父进程或启动时间与本次 stack 的登记不符`);
    }

    process.kill(-pid, 'SIGKILL');
    this.log('agent killed', { sessionId, pid });
    return { pid };
  }

  async stopDispatcher(signal: NodeJS.Signals): Promise<StopResult | undefined> {
    const dispatcher = this.dispatcher;
    if (!dispatcher?.running) return undefined;
    const started = Date.now();
    const exit = await dispatcher.stop(signal);
    const ms = Date.now() - started;
    const offline = await this.api!.waitForDevice(STACK_DEVICE, false, 10_000).then(
      () => true,
      () => false,
    );
    this.log('dispatcher stopped', {
      pid: dispatcher.pid,
      signal,
      ms,
      code: exit.code,
      exitSignal: exit.signal,
      offline,
    });
    this.save();
    return { signal, ms, code: exit.code, exitSignal: exit.signal, offline };
  }

  /**
   * Ends the server process at once (SIGKILL), as a crash would. The dispatcher and claude keep
   * running; the dispatcher retries until the server is back.
   */
  async killServer(): Promise<ServerKillResult | undefined> {
    const server = this.server!;
    if (!server.child.running) return undefined;
    // A paused process that is killed has nothing left to resume.
    clearTimeout(this.resumeTimers.get('server'));
    this.paused.delete('server');
    const pid = server.child.pid;
    await killServer(server);
    const result = { pid, dispatcherRunning: this.dispatcher?.running ?? false };
    this.log('server killed', result);
    this.save();
    return result;
  }

  /**
   * Starts the server again: the same port, database, secret and user, so the web, the relay and
   * the dispatcher find it where it was. Waits until the dispatcher, if one runs, is online again
   * (it reconnects on its own, at most 30 seconds after its last attempt). With `installed` it runs as the installed
   * Server of that version, until it is started again without.
   */
  async startServer(installed?: string): Promise<ServerStartResult> {
    const server = this.server!;
    if (server.child.running) throw new ControlError(409, 'Server 已经在运行，先 server kill');
    if (installed) this.assertOwnHomes();
    delete server.env.VIBENCH_VERSION;
    if (installed) server.env.VIBENCH_VERSION = installed;
    const started = Date.now();
    await relaunchServer(this.run, server);
    const ms = Date.now() - started;
    this.save();
    const deviceOnlineMs = this.dispatcher?.running
      ? await this.api!.waitForDevice(STACK_DEVICE, true, 60_000).then(() => Date.now() - started)
      : undefined;
    const result = { pid: server.child.pid, ms, deviceOnlineMs };
    this.log('server started', result);
    return result;
  }

  /** An installed Server writes below the HOME its device reported (coordinator.yaml): never the user's. */
  private assertOwnHomes(): void {
    const db = new DatabaseSync(join(this.run.root, 'server.sqlite'));
    const homes = db
      .prepare('SELECT home FROM devices')
      .all()
      .map(({ home }) => home);
    db.close();
    const own = join(this.run.root, 'agent-home');
    if (!homes.length || homes.some((home) => home !== own))
      throw new ControlError(
        409,
        `设备的 HOME 不全是 ${own}：${homes.map(String).join('、') || '还没有设备连过'}。安装版的 Server 会改那里的 coordinator.yaml，没有启动`,
      );
  }

  /**
   * A fresh git repository with one commit on main. Its tmp/ is ignored in .git/info/exclude, which
   * its worktrees share and which leaves the commit as it is: the agents put scratch files there, and
   * the user's global ignore rules do not reach the dispatcher's own HOME, so a merge would never
   * find the checkout clean (KI-114).
   */
  newRepo(name: string): string {
    if (existsSync(join(this.run.root, 'repos', checkName(name)))) throw new ControlError(409, `${name} 已经存在`);
    const path = this.run.repo(name);
    mkdirSync(join(path, '.git', 'info'), { recursive: true });
    appendFileSync(join(path, '.git', 'info', 'exclude'), '/tmp/\n');
    this.log('repository created', { path });
    return path;
  }

  /** A directory that is not in any git repository. */
  newDir(name: string): string {
    const path = join(this.run.root, 'dirs', checkName(name));
    if (existsSync(path)) throw new ControlError(409, `${path} 已经存在`);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'notes.txt'), 'Not a git repository.\n');
    this.log('directory created', { path });
    return path;
  }

  /**
   * Connections stay open but nothing comes through them, until resume() or the given seconds
   * are up. The server: every connection, the dispatcher's too. The tunnel: only the web's.
   */
  pause(what: Pausable, resumeAfterSeconds?: number): void {
    if (what === 'server' && !this.server!.child.running) throw new ControlError(409, 'Server 没有在运行');
    if (what === 'server') kill(this.server!.child.pid, 'SIGSTOP');
    else this.tunnel!.pause();
    this.paused.add(what);
    clearTimeout(this.resumeTimers.get(what));
    if (resumeAfterSeconds)
      this.resumeTimers.set(
        what,
        setTimeout(() => this.resume(what), resumeAfterSeconds * 1000),
      );
    this.log(`${what} paused`, { resumeAfterSeconds });
    this.save();
  }

  resume(what: Pausable): void {
    clearTimeout(this.resumeTimers.get(what));
    if (what === 'server') kill(this.server!.child.pid, 'SIGCONT');
    else this.tunnel!.resume();
    this.paused.delete(what);
    this.log(`${what} resumed`);
    this.save();
  }

  /**
   * Stops every process (the dispatcher first, so that it ends its claude sessions), kills whatever
   * is still working in the run directory, keeps the database and claude's session records, and
   * removes the run directory and the state file. Safe to call more than once.
   */
  shutdown(reason: string): Promise<ShutdownResult> {
    this.shutdownResult ??= this.stopEverything(reason).then((result) => {
      this.ended.resolve(result);
      return result;
    });
    return this.shutdownResult;
  }

  private async stopEverything(reason: string): Promise<ShutdownResult> {
    this.log('shutting down', { reason });
    this.phase = 'stopping';
    this.save();
    for (const what of [...this.paused]) this.resume(what);
    const { killed, remaining } = await this.run.stopAll();
    await this.tunnel?.close();
    await this.proxy?.close();
    await this.site?.close();
    await this.sandbox?.close();
    const transcriptsMoved = keepArtifacts(this.run.root, this.run.logDir);
    this.run.remove();
    const result: ShutdownResult = { logDir: this.run.logDir, killed, remaining, transcriptsMoved };
    writeFileSync(join(this.run.logDir, 'cleanup.json'), `${JSON.stringify(result, null, 2)}\n`);
    this.log('cleaned up', { ...result });
    rmSync(this.stateFile, { force: true });
    this.control?.close();
    return result;
  }

  // ---- the control server ----

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(`${JSON.stringify(body)}\n`);
    };
    try {
      const body = request.method === 'POST' ? parseBody(await text(request)) : {};
      const result = await this.route(`${request.method} ${request.url}`, body);
      reply(200, result ?? {});
    } catch (error) {
      if (error instanceof ControlError) reply(error.status, { error: error.message });
      else reply(500, { error: String(error) });
    }
  }

  private async route(route: string, body: Record<string, unknown>): Promise<unknown> {
    if (this.phase === 'stopping' && route !== 'GET /state') throw new ControlError(409, '环境正在结束');
    switch (route) {
      case 'GET /state':
        return this.state();
      case 'POST /agents':
        return this.inspectAgents();
      case 'POST /start-agent':
        if (
          !['claude', 'codex', 'agy'].includes(String(body.agent)) ||
          typeof body.model !== 'string' ||
          typeof body.effort !== 'string'
        )
          throw new ControlError(400, 'agent/model/effort required');
        return this.startAgent(String(body.issueId), {
          agent: body.agent as AgentConfig['agent'],
          model: body.model,
          effort: body.effort,
        });
      case 'POST /agent/kill':
        if (typeof body.sessionId !== 'string' || !body.sessionId.trim()) throw new ControlError(400, '需要会话 ID');
        return this.killAgent(body.sessionId);
      case 'POST /dispatcher/stop':
        return { stopped: await this.stopDispatcher(body.signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM') };
      case 'POST /dispatcher/start':
        await this.startDispatcher(body.loggedOut ? 'logged-out' : 'normal');
        return { dispatcher: this.state().dispatcher };
      case 'POST /repo':
        return { path: this.newRepo(String(body.name ?? '')) };
      case 'POST /dir':
        return { path: this.newDir(String(body.name ?? '')) };
      case 'POST /server/kill':
        return { killed: await this.killServer() };
      case 'POST /server/start':
        return { started: await this.startServer(typeof body.installed === 'string' ? body.installed : undefined) };
      case 'POST /server/pause':
      case 'POST /tunnel/pause':
        this.pause(pausable(route), typeof body.resumeAfterSeconds === 'number' ? body.resumeAfterSeconds : undefined);
        return { paused: true };
      case 'POST /server/resume':
      case 'POST /tunnel/resume':
        this.resume(pausable(route));
        return { paused: false };
      case 'POST /relay/kill':
        await this.killRelay();
        return { killed: true };
      case 'POST /relay/start':
        return { started: await this.startRelay() };
      case 'POST /relay/fault':
        await this.fault(body as unknown as FaultSpec);
        return { hosted: this.state().hosted };
      case 'POST /relay/clear':
        await this.clearFault();
        return { hosted: this.state().hosted };
      case 'POST /passkey-link':
        return this.passkeyLink();
      case 'POST /down':
        return this.shutdown('asked to');
      default:
        throw new ControlError(404, `unknown control request: ${route}`);
    }
  }

  private save(): void {
    const state = `${JSON.stringify(this.state(), null, 2)}\n`;
    mkdirSync(join(this.stateFile, '..'), { recursive: true });
    writeFileSync(this.stateFile, state);
    writeFileSync(join(this.run.logDir, 'state.json'), state);
  }

  private log(message: string, fields: Record<string, unknown> = {}): void {
    const line = JSON.stringify({ at: new Date().toISOString(), message, ...fields });
    console.log(line);
    writeFileSync(join(this.run.logDir, 'stack.log'), `${line}\n`, { flag: 'a' });
  }
}

class ControlError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function checkName(name: string): string {
  if (!/^[\w.-]+$/.test(name) || name.startsWith('.')) {
    throw new ControlError(400, `名字只能用字母、数字、_ . -，不能以 . 开头：${JSON.stringify(name)}`);
  }
  return name;
}

function pausable(route: string): Pausable {
  return route.includes('/tunnel/') ? 'tunnel' : 'server';
}

function parseBody(raw: string): Record<string, unknown> {
  return raw.trim() === '' ? {} : (JSON.parse(raw) as Record<string, unknown>);
}

function viteFailed(vite: Child): never {
  throw new Error(`vite exited before listening:\n${vite.output()}`);
}
