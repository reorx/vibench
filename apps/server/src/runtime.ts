import { watchWrites } from '@vibench/sessions';
import { StorageDirectory } from './domain/storage.ts';
import './domain/issue-subscriptions.ts';
import { issueView } from './domain/issue-views/issue.ts';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { createTunnelDispatch, type DispatchTunnel } from './relay/ingress.ts';
import { StreamRegistry } from './relay/streams.ts';
import { PushService, webPushSender, type PushSender } from './domain/push.ts';
import { ChallengeStore } from './auth/challenges.ts';
import { PasskeyService } from './auth/passkeys.ts';
import { FollowUpAgentSettingsService } from './domain/follow-up-agent-settings.ts';
import { AppearanceSettingsService } from './domain/appearance.ts';
import { ListLayoutService } from './domain/list-layout.ts';
import { StartSettingsService } from './domain/start-settings.ts';
import { NotificationSettingsService } from './domain/notification-settings.ts';
import { NotificationSoundsService } from './domain/notification-sounds.ts';
import { SetupGuideService } from './domain/setup-guide/service.ts';
import { ClaudeRuntimeSettingsService } from './domain/claude-runtime.ts';
import { AnthropicHttp, type AnthropicFetch } from './domain/anthropic-http.ts';
import { ClaudeApiCredentialsService, resolveClaudeApi } from './domain/claude-api-credentials.ts';
import { FileServer } from './domain/file-serving.ts';
import { WorktreeService } from './domain/issue-sessions/worktrees.ts';
import { PromptService, ReporterSettingsService } from './domain/prompts.ts';
import { ReporterService, type Reporter } from './domain/issue-sessions/reporter.ts';
import { ReportRewriter } from './domain/work-report/rewrite.ts';
import { AgentAccess } from './domain/agent-access.ts';
import { SessionTemplateService } from './domain/session-templates.ts';
import { DeviceAccessService } from './domain/device-access.ts';
import { PairingService } from './domain/pairing.ts';
import { AgentVersions } from './domain/agent-versions.ts';
import { DeviceChecks } from './domain/device-checks.ts';
import { DevicePermissions } from './domain/device-permissions.ts';
import { guardCommand } from './domain/claude-guard.ts';
import { AgentSessions } from './domain/agent-sessions.ts';
import { agents, type AdapterRegistry } from './agents/registry.ts';
import { declineWords } from './agents/decline-words.ts';
import { AgentDirectory } from './domain/agent-directory.ts';
import { ConfigNotation } from './domain/config-notation.ts';
import { attachCoordinatorPush, type CoordinatorPushSchedule } from './domain/coordinator-push.ts';
import { CoordinatorService } from './domain/coordinators.ts';
import { purgeExpiredArtifacts } from './domain/coordinator-files.ts';
import { CoordinatorNotices } from './domain/coordinator-notices.ts';
import { PageAlerts } from './domain/page-alerts.ts';
import { AgentPresets } from './domain/agent-presets.ts';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { getRequestListener } from '@hono/node-server';
import { createServer as createHttpServer } from 'node:http';
import { createWebEntry, webAddresses } from './http/web-entry.ts';
import { EntryListener, createDeviceEntry, type ListenerState } from './http/device-entry.ts';
import { releasedPrograms } from './http/device-release.ts';
import { endAfterDrain } from './http/end-after-drain.ts';
import { DISPATCHER_WS_PATH } from '@vibench/protocol';
import type { SessionsApi } from '@vibench/sessions';
import { CliClientService } from './auth/cli-clients.ts';
import { AuthService } from './auth/service.ts';
import { WebEventBus } from './bus.ts';
import type { Config } from './config.ts';
import { type Db, migrationsDir, openDatabase } from './db/client.ts';
import { TerminalHub } from './domain/herdr-terminals.ts';
import { HerdrDirectory } from './domain/herdr.ts';
import { MonitorDirectory } from './domain/monitor.ts';
import { DeviceService } from './domain/devices.ts';
import { IssueService } from './domain/issue-service.ts';
import { DeviceFolders } from './domain/device-folders.ts';
import { ProjectManagement } from './domain/project-management.ts';
import { ProjectService } from './domain/projects.ts';

import { QueuePump } from './domain/issue-sessions/queue-pump.ts';
import { DispatcherGateway } from './gateway/gateway.ts';
import { directFiles, installedFiles } from './domain/public-files.ts';
import { CLOCK, startUpdates, type UpdateCheckIO } from './domain/update-check.ts';
import { firstSeen, otherDevices } from './domain/update-waiting.ts';
import { InstalledUpdates, noUpdates, type UpdateIO } from './domain/updates.ts';
import { HeldDoors } from './held.ts';
import { createHttpApp } from './http/app.ts';
import { type Logger, consoleLogger, recordErrors, serverRecorder } from './logger.ts';
import { PerfFiles, Sampler, StallWatch, usage, type Metrics } from '@vibench/perf';
import { PageRecords } from './http/perf.ts';
import { stat } from 'node:fs/promises';
import { recordQueries } from './db/statements.ts';
import { HostRelay } from './relay/host.ts';
import { DEFAULT_RELAY_URL } from './relay/state.ts';
import { UNJOINED_HOST } from './auth/pairing.ts';
import { devicePerformance, memoryObjects, runHostCommand, runServerCommand } from './auth/owner-commands.ts';
import { serverVersions } from './http/version.ts';
import { subjectActivityEvents } from './domain/issue-sessions/activities.ts';

import { useProxyInputs } from './domain/issue-sessions/pending.ts';
import { IssueSessionService } from './domain/issue-sessions/service.ts';
import type { Timers } from './domain/issue-sessions/wait.ts';
import { IssueSessionEvents } from './domain/issue-sessions/events.ts';
import { pushIssueSessions } from './domain/issue-sessions/push.ts';

export interface RuntimeOptions {
  checkKept?: boolean;
  /** Query budgets also measure a full read. */
  keepReads?: boolean;
  pushSender?: PushSender;
  anthropicFetch?: AnthropicFetch;
  agents?: AdapterRegistry;
  /** The random number a usage limit's wait on the device ends with (tests). */
  usageLimit?: { random?: () => number };
  /** How long after a failed attempt the entrance for the other Macs tries to listen again (10 s). */
  deviceEntryRetryMs?: number;
  /** The clock and requests of the daily check, and of the installation's update (tests). */
  updateChecks?: UpdateCheckIO;
  updateIO?: UpdateIO;
  /** How often a held Server looks whether it may open (250 ms). */
  heldPollMs?: number;
  /**
   * The sessions of @vibench/sessions: how often their tick runs (1 s; 0: only when a test calls it) and how
   * long the emergency stop waits for one to end (120 s).
   */
  agentSessions?: { tickMs?: number; stopWaitMs?: number };
  /** The device engine's Issue sessions: how long a stop is waited for (120 s) and the timers of its waits. */
  issueSessions?: { stopWaitMs?: number; timers?: Timers };
  /** Deterministic scheduling of the Coordinator push window in tests. */
  coordinatorPushSchedule?: CoordinatorPushSchedule;

  /** How long the side agent that finds a summary has to answer. */
  reporter?: { timeoutMs?: number };
  /** Deterministic Reporter injection for unit tests only. */
  testReporter?: (
    real: ReporterService,
    db: Db,
    bus: WebEventBus,
    now: () => Date,
    /** What applyReport takes the plan of a session on a device with (the real Reporter has it from here too). */
    sessions: Pick<SessionsApi, 'addRequest'>,
  ) => Reporter;
  now?: () => Date;
  logger?: Logger;
  /** Tests: one with a clock of its own. */
  stalls?: StallWatch;
  perfNow?: () => number;
  /** Where the browser entrance writes its access lines. Default: the logger's info. */
  webLog?: (line: string) => void;
  /** Opens config.dbPath. Default: openDatabase. Tests give ':memory:' a copy of a database migrated once. */
  openDatabase?: (path: string) => Db;
}

export interface Runtime {
  perf?: ReturnType<typeof serverPerformance>;
  config: Config;
  db: Db;
  bus: WebEventBus;
  gateway: DispatcherGateway;
  auth: AuthService;
  claudeApiCredentials: ClaudeApiCredentialsService;
  /** The entries for the user's commands on the Issues' sessions (issue-on-sessions.md 6BC). */
  issueSessions: IssueSessionService;
  /** The sessions of @vibench/sessions, the Issues' and the Coordinators'. */
  agentSessions: AgentSessions;
  coordinator: CoordinatorService;
  /** A Coordinator's notices delivered by Web Push (11b). */
  coordinatorNotices: CoordinatorNotices;
  pageAlerts: PageAlerts;
  queuePump: QueuePump;
  reporter: Reporter;
  reportRewriter: ReportRewriter;
  push: PushService;
  herdr: HerdrDirectory;
  herdrTerminals: TerminalHub;
  monitor: MonitorDirectory;
  storage: StorageDirectory;
  server: Server;
  /** The browser entrance (config.webDist / webPort); undefined when not configured. */
  webServer?: Server;
  lanServer?: Server;
  /** The entrance for the other Macs (config.deviceBind / devicePort); undefined when not configured. */
  deviceServer?: Server | HttpsServer;
  /** In-process only: the device-channel entry the relay connector uses, and the open SSE/channel registry. */
  tunnel: { dispatch: DispatchTunnel; streams: StreamRegistry };
  listen(): Promise<{ port: number }>;
  /** crash: as if the process died (tests): sends in flight are not waited for, and their results never booked. */
  close(options?: { crash?: boolean }): Promise<void>;
}

/**
 * How main.ts starts the server: what the previous run left unfinished is sorted out before any dispatcher
 * or browser can connect, then it listens.
 */
export async function startRuntime(runtime: Runtime): Promise<{ port: number }> {
  runtime.issueSessions.recoverAfterRestart();
  runtime.agentSessions.sessions.recoverAfterRestart();
  runtime.reportRewriter.tick(true);
  // Before they are looked at: the open Coordinators still on a session from before the sessions moved to the
  // devices are ended (sessions-on-device.md question 10).
  runtime.coordinator.endUpgraded((sessionId) => runtime.agentSessions.sessions.legacy(sessionId));
  runtime.coordinator.coordinators.recover();
  return await runtime.listen();
}

function createDeviceListener(config: Config, handle: ReturnType<typeof createDeviceEntry>, logger: Logger) {
  if (!config.deviceBind) return undefined;
  const { deviceTlsCert, deviceTlsKey } = config;
  if (!deviceTlsCert && !deviceTlsKey) {
    if (config.claudeApiProtectedDeviceEntry)
      logger.warn('Claude API on the device entrance requires devices.tls_cert and devices.tls_key');
    return createHttpServer(handle);
  }
  try {
    if (!deviceTlsCert || !deviceTlsKey) throw new Error('devices.tls_cert and devices.tls_key must be set together');
    return createHttpsServer(
      { cert: readFileSync(deviceTlsCert), key: readFileSync(deviceTlsKey), minVersion: 'TLSv1.2' },
      handle,
    );
  } catch (error) {
    logger.error('device TLS entrance disabled', { error: String(error) });
    return undefined;
  }
}

function serverPerformance(config: Config, dir: string, log: Logger, stalls: StallWatch, now?: () => number) {
  const files = new PerfFiles({
    dir,
    owner: 'server',
    maxBytes: 150_000_000,
    now,
    onError: (error) => log.warn('performance recording stopped', { error: String(error) }),
  });
  const recorder = serverRecorder(config.version ?? 'dev', stalls, files.write, now);
  const page = new PageRecords(files.write, recorder.now, config.version ?? 'dev');
  const sampler = config.perfSampler === false ? undefined : new Sampler({ continuous: true, now });
  if (sampler) recorder.observe(sampler);
  let saving = false;
  const sixHours = 6 * 3600000;
  let nextHeap = recorder.now() + sixHours;
  let previous = usage();
  let timer: ReturnType<typeof setInterval> | undefined;
  const metrics = (): Metrics => {
    const before = previous;
    const sample = (previous = usage());
    const cpuMs = sample.cpuMs - before.cpuMs;
    const memory = process.memoryUsage();
    const mb = (a?: number | null, b?: number | null) => (a == null || b == null ? null : (b - a) / 1e6);
    return {
      up: Math.floor(process.uptime()),
      cpuMs,
      waitMs:
        before.runnableMs === null || sample.runnableMs === null
          ? null
          : Math.max(0, sample.runnableMs - before.runnableMs - cpuMs),
      readMb: mb(before.diskBytes, sample.diskBytes),
      wroteMb: mb(before.writtenBytes, sample.writtenBytes),
      memMb: (sample.footprint ?? memory.rss) / 1e6,
      heapMb: memory.heapUsed / 1e6,
    };
  };
  function minute(size?: Metrics['size']) {
    page.flush();
    const values = metrics();
    if (recorder.now() >= nextHeap && recorder.idle) {
      nextHeap = recorder.now() + sixHours;
      values.objects = memoryObjects();
    }
    return recorder.minute({ ...values, size });
  }
  let nextSize = 0;
  async function tick(db: Db) {
    let size: Metrics['size'];
    if (config.dbPath !== ':memory:' && recorder.now() >= nextSize) {
      nextSize = recorder.now() + 3600000;
      const mb = (path: string) =>
        stat(path).then(
          (s) => s.size / 1e6,
          () => 0,
        );
      const [dbMb, walMb] = await Promise.all([mb(config.dbPath), mb(config.dbPath + '-wal')]);
      if (!timer) return;
      // One seek per Thread in the primary key, no scan of the entries or their contents.
      const row = db.$client
        .prepare(
          'SELECT max((SELECT max(seq) FROM crd_entries WHERE coordinator_id = c.id)) AS n FROM crd_coordinators c',
        )
        .get();
      size = { dbMb, walMb, entries: Number(row?.n ?? 0) };
    }
    minute(size);
  }
  return {
    recorder,
    page,
    minute,
    async record(seconds: number) {
      if (!sampler) throw Error('sampler_unavailable');
      if (saving) throw Error('recording_busy');
      saving = true;
      try {
        const { profile, stack, sql, operations } = await recorder.record(sampler, seconds);
        return { file: await files.writeProfile(profile), stack, sql, operations };
      } finally {
        saving = false;
      }
    },
    stopSampling: () => sampler?.close(),
    writeMemory: (objects: Record<string, number>) => files.writeMemory(objects),
    start(db: Db) {
      void sampler?.start();
      timer = setInterval(() => {
        void tick(db).catch((error) => log.warn('performance sample failed', { error: String(error) }));
      }, 60000).unref();
    },
    async close() {
      clearInterval(timer);
      timer = undefined;
      await recorder.close(metrics());
      page.flush(true);
      return files.flush();
    },
  };
}

/** Wires the parts together. Nothing listens until listen() is called. */
export function createRuntime(config: Config, options: RuntimeOptions = {}): Runtime {
  const now = options.now ?? (() => new Date());
  const log = options.logger ?? consoleLogger;
  const stalls = options.stalls ?? new StallWatch(log, options.perfNow);
  const perf = config.perfDir ? serverPerformance(config, config.perfDir, log, stalls, options.perfNow) : undefined;
  const logger = perf ? recordErrors(log, perf.recorder) : log;
  const hostedOrigin = config.webOrigin ?? 'https://app.vibench.dev';
  const relay = config.relayStateDir
    ? new HostRelay(config.relayStateDir, serverVersions(config), { directPort: config.directPort, hostedOrigin })
    : undefined;
  let relayStarted: Promise<void> | undefined;
  const doors = new HeldDoors(config.heldBy, options.heldPollMs);

  const migrationsFolder = migrationsDir({ VIBENCH_RESOURCE_DIR: config.resourceDir });
  const db = (
    options.openDatabase ?? ((path) => openDatabase(path, { migrationsFolder, backup: config.migrationBackup, logger }))
  )(config.dbPath);
  if (perf) recordQueries(db.$client, perf.recorder);
  const bus = new WebEventBus();
  // Hosted subscriptions hold only for the passkey scope of the moment (passkeys is created further down).
  const push = new PushService(db, config, now, logger, options.pushSender ?? webPushSender, () => passkeys.scope());
  push.attach(bus);
  const gateway = new DispatcherGateway({
    perf: perf?.recorder,
    secret: config.dispatcherSecret,
    helloTimeoutMs: config.helloTimeoutMs,
    connectionTimeoutMs: config.connectionTimeoutMs,
    commandTimeoutMs: config.commandTimeoutMs,
    now,
    logger,
    hooks: {
      onFrame: (kind) => stalls.begin(() => `frame ${kind()}`),
      authenticateDevice: (token) => pairing.authenticate(token),
      admits: (id) => !doors.held || (id !== undefined && id === config.localDispatcherId),
      allowDevice: (id, shared) => devices.allowDevice(id, shared),
      beforeCommand: (deviceId, command) => guardCommand(db, deviceId, command),
      onVersionMismatch: (id, version, report) => devices.recordVersionMismatch(id, version, report),
      onHello: (hello) => {
        deviceChecks.invalidate(hello.dispatcher.id);
        devicePermissions.invalidate(hello.dispatcher.id);
        agentDirectory.invalidate(hello.dispatcher.id);
        agentVersions.invalidate(hello.dispatcher.id);
        devices.recordHello(hello);
        coordinator.deviceConnected(hello.dispatcher.id);
        herdr.recordHello(hello.dispatcher.id, hello.herdr);
        return {
          // The sessions that run on the device: what each side has of them (question 3).
          sync: agentSessions.sessions.onHello(hello.dispatcher.id, hello),
          sessionsConfig: {
            serverUrl: agentAccess.serverUrl(hello.dispatcher.id),
            idleTimeoutMs: config.idleTimeoutMs,
            autoResume: config.autoResume,
            stepDetailDays: config.stepDetailRetentionDays,
            declineWords: declineWords(),
          },
        };
      },
      onClaudeGuard: (deviceId, guard) => {
        const changed = devices.recordGuard(deviceId, guard);
        // Only a change voids Claude probes; the snapshot sent again after welcome must not fail the resumes hello started.
        if (changed) agentDirectory.invalidate(deviceId, 'claude');
        // Claude may run again: the Reporters and follow-ups that waited for it. After the probes were voided: a
        // Reporter that began first would have its own probe voided under it and fail.
        if (guard.state === 'clear') {
          reporter.onReady(deviceId);
          issueSessions.onClaudeClear(deviceId);
        }
      },
      onReady: (deviceId) => {
        // The welcome is out: the proxy sends this device commands once it said sessions.synced.
        agentSessions.sessions.onReady(deviceId);
        storage.onReady(deviceId);
        configNotation.onReady();
        if (devicePermissions.applies(deviceId))
          void devicePermissions
            .run(deviceId)
            .catch((error) => logger.warn('permission check failed', { deviceId, error: String(error) }));
        // What waited for the device about its Issues' sessions waits for sessions.synced (onSynced above): the
        // Reporters, the merges to settle and the follow-ups (B-3, B-6).
        herdrTerminals.ready(deviceId);
        void deviceAccess
          .onReady(deviceId)
          .then(() => deviceChecks.run(deviceId))
          .catch((error) => logger.warn('device check failed', { deviceId, error: String(error) }));
      },
      onHerdrState: (deviceId, message) => herdr.recordState(deviceId, message),
      onMonitorState: (deviceId, message) => monitor.recordState(deviceId, message),
      // The one entrance for what a device says about its own sessions: the proxy's.
      onSessionsMessage: (deviceId, message) => agentSessions.onFrame(deviceId, message),
      onHerdrTerminalFrame: (deviceId, message) => herdrTerminals.frame(deviceId, message),
      onHerdrTerminalClosed: (deviceId, message) => herdrTerminals.closed(deviceId, message),
      onDisconnect: (deviceId) => {
        agentSessions.sessions.onDisconnect(deviceId);
        devices.recordDisconnect(deviceId);
        herdrTerminals.disconnect(deviceId);
        herdr.disconnect(deviceId);
        monitor.disconnect(deviceId);
      },
    },
  });

  const agentAccess = new AgentAccess(
    config,
    gateway,
    () => (server.address() as AddressInfo | null)?.port ?? config.port,
  );
  const pairing = new PairingService(
    db,
    config,
    now,
    () => (server.address() as AddressInfo | null)?.port ?? config.port,
  );
  const auth = new AuthService(db, config, now);
  const devices = new DeviceService(db, gateway, bus, now);
  let agentDirectory: AgentDirectory;
  const anthropic = new AnthropicHttp(config.anthropicProxy, options.anthropicFetch);
  const claudeApiCredentials = new ClaudeApiCredentialsService(
    db,
    bus,
    config.agentKey,
    now,
    (key, signal) => anthropic.testKey(key, signal),
    (userId) => {
      agentDirectory?.invalidateCredential(userId);
      for (const device of devices.list()) devices.publish(device.id, userId);
    },
  );
  const herdr = new HerdrDirectory(devices, bus, now, {
    notifyHerdr: (notice) => push.notifyHerdr(notice),
    suppress: (deviceId, paneId) => herdrTerminals.watched(deviceId, paneId),
  });
  const herdrTerminals = new TerminalHub(herdr, gateway, logger);
  herdr.changed = (deviceId) => herdrTerminals.syncDevice(deviceId);
  const monitor = new MonitorDirectory(db, gateway, now);
  const storage = new StorageDirectory(db, config, gateway, monitor, now);
  devices.processes = (deviceId) => monitor.summary(deviceId);
  devices.removed = (deviceId) => {
    herdrTerminals.removeDevice(deviceId);
    herdr.remove(deviceId);
    monitor.remove(deviceId);
    storage.remove(deviceId);
    agentVersions.remove(deviceId);
  };
  const random = options.usageLimit?.random ?? Math.random;
  const writes = options.keepReads === false ? undefined : watchWrites(db.$client, options.checkKept);
  const agentSessions = new AgentSessions({
    writes,
    checkKept: options.checkKept,
    db,
    gateway,
    secret: config.agentKey,
    stepDetailDays: config.stepDetailRetentionDays,
    resolveClaudeApi: (deviceId, userId) => resolveClaudeApi(gateway, deviceId, claudeApiCredentials, userId),
    credentialBalance: ({ userId, version, at, low }) => {
      if (low) claudeApiCredentials.markBalanceLow(userId, at, version);
      else claudeApiCredentials.clearBalanceLow(userId, at, version);
    },
    quotaChanged: (deviceId) => devices.publish(deviceId),
    now,
    logger,
    stopWaitMs: options.agentSessions?.stopWaitMs,
    // What waited for the device about its Issues' sessions reads their replica: after sessions.synced, not the
    // welcome (审阅组 6 S5). issueSessions is made below; nothing is synced before the server listens.
    onSynced: (deviceId) => {
      reporter.onReady(deviceId);
      issueSessions.onReady(deviceId);
    },
  });
  devices.agentSessionsRunning = (deviceId) => agentSessions.sessions.runningCount(deviceId);
  let agentTicks: ReturnType<typeof setInterval> | undefined;
  let artifactTicks: ReturnType<typeof setInterval> | undefined;
  function purgeArtifacts() {
    try {
      const purge = () => purgeExpiredArtifacts(db, now(), config.artifactRetentionDays);
      logger.info('cleared expired Artifacts', stalls.run('purge Artifacts', purge));
    } catch (error) {
      logger.error('could not clear expired Artifacts', { error: String(error) });
    }
  }
  const projects = new ProjectService(db, gateway, devices, now);
  const worktrees = new WorktreeService(db, gateway, bus, now, logger, issueView);
  const issues = new IssueService(db, bus, now, worktrees);
  const prompts = new PromptService(db, now, agentAccess.cliPath);
  agentDirectory = new AgentDirectory(
    gateway,
    devices,
    projects,
    options.agents ?? agents,
    now,
    logger,
    claudeApiCredentials,
  );
  const agentVersions = new AgentVersions({
    gateway,
    devices,
    directory: agentDirectory,
    monitor,
    registry: options.agents ?? agents,
    now,
    logger,
  });
  const followUpAgentSettings = new FollowUpAgentSettingsService(db);
  const configNotation: ConfigNotation = new ConfigNotation({
    db,
    gateway,
    version: config.version,
    logger,
    importWorkHours: (hours) => coordinator.coordinators.importWorkHours(hours),
  });
  const listLayout = new ListLayoutService(db, now, bus);
  const coordinator = new CoordinatorService({
    listLayout,
    writes,
    checkKept: options.checkKept,
    cli: agentAccess.cliPath,
    db,
    bus,
    gateway,
    agentDirectory,
    sessions: agentSessions.sessions,
    now,
    random,
    logger,
    coordinatorLimits: config.coordinatorLimits,
    sessionProcess: (sessionId) => monitor.processOf(sessionId),
    configReady: () => configNotation.ready(),
    installed: config.version !== undefined,
    isAdmitting: (tx, id) => issueSessions.isAdmitting(tx, id),
  });
  agentDirectory.onCatalogChange = (deviceId) => coordinator.followCatalog(deviceId);
  const detachCoordinatorPush = attachCoordinatorPush(
    coordinator,
    agentSessions.sessions,
    bus,
    logger,
    stalls,
    options.coordinatorPushSchedule,
  );
  monitor.agentProcessOwners = { sessions: agentSessions.sessions, coordinators: coordinator.coordinators };
  const pageAlerts = new PageAlerts(now);
  const notificationSettings = new NotificationSettingsService(db, now, bus);
  const coordinatorNotices = new CoordinatorNotices(
    db,
    coordinator.coordinators,
    push,
    bus,
    pageAlerts,
    notificationSettings,
    now,
    logger,
  );
  coordinatorNotices.attach();
  const devicePermissions = new DevicePermissions(db, gateway, devices, now);
  const deviceChecks = new DeviceChecks(db, gateway, devices, agentDirectory, now);
  const deviceAccess = new DeviceAccessService(db, gateway, devices, deviceChecks, now, logger);
  devices.accessRemove = (id, finish) => deviceAccess.remove(id, finish);
  devices.accessTargetChanged = (id) => deviceAccess.targetChanged(id);
  projects.syncRoots = (id) => deviceAccess.syncRoots(id);
  deviceChecks.accessDetail = (id) => deviceAccess.detail(id);
  deviceChecks.permissionsDetail = (id) => devicePermissions.present(id);
  devices.readiness = (deviceId) => deviceChecks.readiness(deviceId);
  const sideAgentSettings = new ReporterSettingsService(db);
  const reportRewriter = new ReportRewriter(
    db,
    coordinator.coordinators,
    agentSessions.sessions,
    agentDirectory,
    sideAgentSettings,
    now,
    logger,
  );
  const realReporter = new ReporterService(db, gateway, bus, now, logger, {
    directory: agentDirectory,
    settings: sideAgentSettings,
    agentAccess,
    agents: options.agents,
    timeoutMs: options.reporter?.timeoutMs,
    settleMerge: (id, reportId) => issueSessions.settleMerge(id, reportId),
    followUp: (id, kind, reportId) => issueSessions.startFollowUp(id, kind, reportId),
    sessions: agentSessions.sessions,
  });
  const reporter = options.testReporter?.(realReporter, db, bus, now, agentSessions.sessions) ?? realReporter;
  const issueSessions = new IssueSessionService(db, gateway, bus, now, logger, {
    issueView,
    sessions: agentSessions.sessions,
    worktrees,
    prompts,
    agentAccess,
    reporter,
    directory: agentDirectory,
    backgroundTimeoutMs: config.backgroundTimeoutMs,
    commandTimeoutMs: config.commandTimeoutMs,
    ...options.issueSessions,
  });
  // The Issues' sessions on the devices (issue-on-sessions.md 6BC): their events and pushes.
  const issueEvents = new IssueSessionEvents(
    db,
    agentSessions.sessions,
    {
      publish: (events) => bus.publish([...events, ...subjectActivityEvents(db, events)]),
      ending: (issueId) => issueSessions.isEnding(issueId),
      report: (sessionId) => void reporter.begin(sessionId),
      observe: (issueId) => void worktrees.queueObserve(issueId),
      settleMerge: (sessionId, reportId) => void issueSessions.settleMerge(sessionId, reportId),
    },
    now,
    logger,
  );
  issueEvents.start();
  const projectManagement = new ProjectManagement({
    db,
    bus,
    gateway,
    devices,
    coordinators: coordinator,
    sessions: issueSessions,
    syncRoots: (id) => deviceAccess.syncRoots(id),
    now,
    logger,
  });
  projects.restore = (id) => projectManagement.restore(id);
  const deviceFolders = new DeviceFolders({ db, gateway, devices, logger });
  const stopIssuePush = pushIssueSessions(
    db,
    agentSessions.sessions,
    (events) => stalls.run('push issue', () => bus.publish([...events, ...subjectActivityEvents(db, events)])),
    logger,
    now,
    (subscriber) => bus.subscribe(subscriber),
  );
  // Session.pendingInputs of the Issues' sessions on the devices: the proxy's (issue-sessions/pending.ts).
  const restoreInputs = useProxyInputs(
    (sessionId, tx) => agentSessions.sessions.pendingInputs(sessionId, tx as never) as never,
  );
  // The queue for the main branch: what is admitted when (kb/docs/server-api.md「主分支持有与排队」).
  const queuePump = new QueuePump({
    db,
    bus,
    sessions: issueSessions,
    isOnline: (deviceId) => gateway.isOnline(deviceId),
    logger,
  });
  queuePump.start();

  const hostPairing = () => relay?.pairingState() ?? UNJOINED_HOST;
  const passkeys = new PasskeyService(db, config, now, auth, new ChallengeStore(now), hostPairing);
  const setupGuide = new SetupGuideService({
    db,
    now,
    bus,
    gateway,
    devices,
    coordinator,
    issueAgents: followUpAgentSettings,
    hostPairing,
    permissions: (id) => devicePermissions.present(id),
    passkeyScope: () => passkeys.scope(),
  });
  // Every revocation closes the streams and device channels of the logins it ended, at once; one that
  // bypassed this process is caught at the push channel's ping interval.
  const streams = new StreamRegistry({ now, isActive: (hash) => auth.isActive(hash), recheckMs: config.streamPingMs });
  auth.revoked = ({ loginHashes, passkeyIds, pushSubscriptionIds }) => {
    streams.closeByLogins(loginHashes);
    for (const id of passkeyIds ?? []) streams.closeByPasskey(id);
    push.cancel(pushSubscriptionIds ?? []);
  };
  const dispatcherUpgrade =
    (entry: 'owner' | 'loopback' | 'device') => (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const { pathname } = new URL(request.url ?? '/', 'http://localhost');
      if (pathname !== DISPATCHER_WS_PATH) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      const protectedDevice =
        entry === 'device' &&
        config.claudeApiProtectedDeviceEntry &&
        // Not `instanceof TLSSocket`: on Bun the socket of an HTTPS request is not one, but says it is encrypted.
        'encrypted' in request.socket &&
        request.socket.encrypted === true &&
        config.deviceBind &&
        request.socket.localAddress === config.deviceBind &&
        !['0.0.0.0', '::'].includes(config.deviceBind);
      gateway.handleUpgrade(
        request,
        socket,
        head,
        entry === 'owner' ? 'owner' : protectedDevice ? 'device' : undefined,
      );
    };
  const publicFiles = config.install
    ? installedFiles(config.install, logger, { run: options.updateIO?.run })
    : directFiles(config);
  const released = releasedPrograms(publicFiles);
  const updates = startUpdates(config, options.updateChecks ?? { ...CLOCK, release: publicFiles.release }, doors.held, {
    devices: () => otherDevices(devices.list(), now().getTime()),
    there: async (version, platform) => (await released(version, platform)).state === 'ready',
    since: config.install ? firstSeen(config.install.root, Date.now) : Date.now,
  });
  /** Of this Mac, by the last sample: what a restart interrupts. */
  const localSessions = (deviceId: string | null) => {
    const sessions = { working: 0, waiting: 0 };
    for (const p of (deviceId && monitor.view(deviceId)?.processes) || [])
      sessions[p.state === 'working' ? 'working' : 'waiting']++;
    return sessions;
  };
  const installedUpdates =
    config.install &&
    new InstalledUpdates({
      install: config.install,
      checks: updates,
      impact: () => ({ ...localSessions(gateway.localDeviceId()), resumes: config.autoResume }),
      changed: () => bus.publish([{ type: 'update.changed' }]),
      logger,
      io: options.updateIO,
    });
  relay?.setHooks({
    ownerUpgrade: config.claudeApiLoopback ? dispatcherUpgrade('owner') : undefined,
    hostCommand: async (command) => {
      if ((command.command === 'perf_memory' || command.command === 'perf_record') && command.device)
        return devicePerformance(command, gateway);
      if (command.command === 'perf_memory') {
        const objects = memoryObjects();
        return { objects, file: await perf?.writeMemory(objects) };
      }
      if (command.command === 'perf_record') {
        if (!perf) throw Error('sampler_unavailable');
        return perf.record(command.seconds);
      }
      if (command.command === 'worktree_scan') return coordinator.coordinators.scanWorktrees(command.apply);
      if (command.command === 'permission_check') {
        const local = devices.list().find((d) => d.online && gateway.isLoopback(d.id));
        if (!local) throw Error('dispatcher_offline');
        const report = await devicePermissions.run(local.id);
        return { report, sessions: localSessions(local.id) };
      }
      if (command.command === 'pair_code' || command.command === 'server_status')
        return runServerCommand(command, {
          config,
          db,
          pairing,
          devices,
          processes: (id) => monitor.view(id)?.processes ?? [],
          isLoopback: (id) => gateway.isLoopback(id),
          update: updates.read(),
          listeners: {
            server: listenerState(server),
            web: webServer ? listenerState(webServer) : null,
            lan: lanEntry?.state() ?? null,
            devices: deviceEntry?.state() ?? null,
          },
        });
      if (command.command !== 'stop_session') return runHostCommand(command, passkeys, auth);
      if (config.dbPath === ':memory:' || realpathSync(config.dbPath) !== realpathSync(command.dbPath))
        throw new Error('database_mismatch');
      if (agentSessions.owns(command.sessionId)) return agentSessions.stop(command.sessionId);
      // An Issue's session; one from before the switch has nothing to stop.
      return issueSessions.stopSession(command.sessionId);
    },
    hostChanged: () => {
      auth.revokePasskeyLogins(passkeys.scope());
      push.hostChanged(hostPairing().hostId);
      setupGuide.changed();
    },
  });
  const app = createHttpApp({
    perf: perf?.recorder,
    pagePerf: perf?.page,
    held: () => doors.held,
    stalls,
    joinRelay: async (code) => {
      await relayStarted;
      if (!relay || !relayStarted) throw Error('state_error');
      await relay.command({ command: 'join', url: DEFAULT_RELAY_URL, invite: code });
    },
    updates: installedUpdates ?? noUpdates(updates.read),
    now,
    cliClients: new CliClientService(db, now),
    localDeviceId: () => gateway.localDeviceId(),
    localWebOrigin: () => addresses?.local ?? null,
    streams,
    hostPairing,
    passkeys,
    push,
    pageAlerts,
    coordinatorNotices,
    herdr,
    herdrTerminals,
    monitor,
    storage,
    db,
    config,
    releasedPrograms: released,
    pairing,
    logger,
    bus,
    auth,
    devices,
    projects,
    projectManagement,
    deviceFolders,
    issues,
    issueSessions,
    worktrees,
    prompts,
    sessionTemplates: new SessionTemplateService(db, now, agentAccess.cliPath),
    reporter,
    sideAgentSettings,
    reportRewriter,
    followUpAgentSettings,
    claudeRuntimeSettings: new ClaudeRuntimeSettingsService(db, now),
    claudeApiCredentials,
    appearanceSettings: new AppearanceSettingsService(db, now, bus),
    listLayout,
    notificationSettings,
    notificationSounds: new NotificationSoundsService(db, now, notificationSettings),
    startSettings: new StartSettingsService(db, now, bus),
    setupGuide,
    agentDirectory,
    agentVersions,
    coordinator,
    agentSessions: agentSessions.sessions,
    deviceChecks,
    devicePermissions,
    deviceAccess,
    agentPresets: new AgentPresets(db, now),
    fileServer: new FileServer(db, gateway, logger),
  });
  const tunnel = { dispatch: createTunnelDispatch((request) => app.fetch(request), hostedOrigin), streams };
  relay?.setTunnelDispatch(tunnel.dispatch, streams, logger);
  // Every listener's responses go through endAfterDrain: on Bun a big body ended in one go is cut off for a slow reader.
  const server = createHttpServer(endAfterDrain(getRequestListener(app.fetch)));
  server.on('upgrade', dispatcherUpgrade('loopback'));
  const deviceServer = createDeviceListener(config, endAfterDrain(createDeviceEntry({ fetch: app.fetch })), logger);
  deviceServer?.on('upgrade', dispatcherUpgrade('device'));
  const deviceEntry = deviceServer
    ? new EntryListener(deviceServer, {
        name: 'device',
        bind: config.deviceBind!,
        port: config.devicePort,
        retryMs: options.deviceEntryRetryMs ?? 10_000,
        logger,
      })
    : undefined;
  let addresses: ReturnType<typeof webAddresses> | undefined;
  let lanAddresses: ReturnType<typeof webAddresses> | undefined;
  let lanEntry: EntryListener | undefined;
  const browserServer = (table: () => typeof addresses) =>
    config.webDist && config.webPort !== undefined
      ? createHttpServer(
          endAfterDrain(
            createWebEntry({
              dist: config.webDist,
              addresses: table,
              fetch: app.fetch,
              log: options.webLog ?? ((line) => logger.info('web', { access: line })),
            }),
          ),
        )
      : undefined;
  const webServer = browserServer(() => addresses);
  const lanServer = config.webBind ? browserServer(() => lanAddresses) : undefined;

  /** What begins work by itself or deletes files. */
  const startWork = () => {
    installedUpdates?.start();
    const tickMs = options.agentSessions?.tickMs ?? 1_000;
    if (tickMs > 0 && !agentTicks) {
      agentTicks = setInterval(() => {
        try {
          stalls.run('tick sessions', () => agentSessions.sessions.tick());
        } catch (error) {
          logger.error('the sessions tick failed', { error: String(error) });
        }
        try {
          stalls.run('tick work report', () => reportRewriter.tick());
        } catch (error) {
          logger.error('work report rewrite tick failed', { error: String(error) });
        }
        try {
          stalls.run('tick coordinators', () => coordinator.coordinators.tick());
        } catch (error) {
          logger.error('the Coordinator tick failed', { error: String(error) });
        }
        try {
          stalls.run('tick notices', () => coordinatorNotices.tick());
        } catch (error) {
          logger.error('the Coordinator notices tick failed', { error: String(error) });
        }
      }, tickMs);
      agentTicks.unref();
    }
    if (config.artifactRetentionDays > 0 && !artifactTicks) {
      purgeArtifacts();
      artifactTicks = setInterval(purgeArtifacts, 24 * 60 * 60 * 1000);
      artifactTicks.unref();
    }
    storage.start();
    monitor.startPurgeTicks((error) => logger.error('could not delete old device samples', { error: String(error) }));
  };
  /** Everything listen() left out while the Server was held, in the order it has without. */
  const openDoors = async () => {
    logger.info('the new version is confirmed: opening', {});
    // Requests are served from this moment: whoever starts a Coordinator waits for it (configReady).
    configNotation.start();
    updates.start();
    await relay?.open();
    await lanEntry?.start();
    await deviceEntry?.start();
    startWork();
  };

  return {
    config,
    perf,
    db,
    bus,
    gateway,
    auth,
    issueSessions,
    claudeApiCredentials,
    agentSessions,
    coordinator,
    coordinatorNotices,
    pageAlerts,
    queuePump,
    reporter,
    reportRewriter,
    push,
    herdr,
    herdrTerminals,
    monitor,
    storage,
    server,
    webServer,
    lanServer,
    deviceServer,
    tunnel,
    listen: async () => {
      relayStarted = relay?.start(doors.held);
      // start() has read the registration before it first waits. The passkey logins of another host
      // identity or web origin (changed while the Server was stopped, e.g. by an offline leave or
      // join) go before any request is served; with the state unreadable the identity is unknown.
      if (!hostPairing().stateError) auth.revokePasskeyLogins(passkeys.scope());
      // The owner socket opens before any port: a Dispatcher that finds the port but not the socket stays on TCP,
      // where Claude API keys are refused, until its connection next drops (#164).
      await relayStarted;
      if (webServer) {
        await listenOn(webServer, config.webPort!, '127.0.0.1');
        const port = listenerState(webServer)?.port;
        if (port) addresses = webAddresses(port, config.portlessName);
        if (port && lanServer && config.webBind) {
          lanAddresses = webAddresses(port, config.portlessName, config.webBind);
          lanEntry = new EntryListener(lanServer, {
            name: 'LAN web',
            bind: config.webBind,
            port,
            retryMs: 10_000,
            logger,
          });
          if (!doors.held) await lanEntry.start();
        }
      }
      // Not awaited for success: a sub-device's entrance that cannot listen yet does not keep this Mac's from starting.
      if (!doors.held) await deviceEntry?.start();
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          stalls.start();
          perf?.start(db);
          if (doors.held) {
            logger.info('held: only this Mac’s Dispatcher gets in until the upgrade is confirmed', { by: config.heldBy });
            doors.watch(openDoors);
          } else {
            configNotation.start();
            startWork();
          }
          resolve({ port: (server.address() as AddressInfo).port });
        });
      });
    },
    close: async (options = {}) => {
      coordinator.confirmations.shutdown.abort();
      const opening = doors.close();
      if (opening) await opening;
      stalls.stop();
      await perf?.stopSampling();
      clearInterval(artifactTicks);
      artifactTicks = undefined;
      clearInterval(agentTicks);
      agentTicks = undefined;
      if (options.crash) coordinatorNotices.halt();
      updates.close();
      publicFiles.close();
      installedUpdates?.close();
      coordinatorNotices.close();
      detachCoordinatorPush();
      issueEvents.close();
      stopIssuePush();
      restoreInputs();
      coordinator.coordinators.close();
      agentSessions.sessions.close();
      await relayStarted;
      streams.close();
      herdrTerminals.close();
      storage.close();
      configNotation.close();
      monitor.close();
      deviceFolders.close();
      deviceEntry?.close();
      lanEntry?.close();
      queuePump.close();
      issueSessions.close();
      reporter.close();
      reportRewriter.close();
      worktrees.close();
      await gateway.close();
      await relay?.close();
      const closed = [server, webServer, lanServer, deviceServer]
        .filter((s): s is Server | HttpsServer => !!s && s.listening)
        .map(
          (s) =>
            new Promise<void>((resolve) => {
              s.close(() => resolve());
              // Push channels stay open for as long as the client likes.
              s.closeAllConnections();
            }),
        );
      await Promise.all(closed);
      await anthropic.close();
      await push.close({ wait: !options.crash });
      await perf?.close();
      db.$client.close();
    },
  };
}

function listenerState(server: Server): ListenerState | null {
  const address = server.address() as AddressInfo | null;
  return address ? { host: address.address, port: address.port, listening: true, error: null } : null;
}

function listenOn(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}
