import { watchWrites } from '@vibench/sessions';
import { asc, eq } from 'drizzle-orm';
import { onTestFinished } from '@vibench/test-kit';
import type { ClaudeRuntime, JsonObject } from '@vibench/protocol';
import type { LocalCommandPayload } from '@vibench/sessions';
import { createSessions, type Sessions, type SessionsEvent, type SessionsHost } from '@vibench/sessions';
import {
  claude,
  type ClaudeTurn,
  FakeRunner,
  type FakeDevice,
  restart as restartSessions,
} from '@vibench/sessions/testing';
import {
  type Clock as PackageClock,
  type HostClock,
  createCoordinators,
  type CoordinatorFiles,
  type Coordinators,
  type CoordinatorsHost,
  type CreateInput,
  type DeviceBoot,
  type DeviceFiles,
  ROUTER_MCP,
  type ToolDef,
  type HostTool,
  type ToolResult,
} from '../../src/index.ts';
import {
  type AttemptRow,
  type BatchRow,
  type CoordinatorRow,
  crdBatchAttempts,
  crdBatches,
  crdCoordinators,
  crdEntries,
  crdRouterSessions,
  type EntryRow,
  type RouterSessionRow,
} from '../../src/schema.ts';
import { memoryDb, type TestDb, tempFileDb } from './db.ts';
import { ScriptedRouter } from './scripted-router.ts';
import { checkHiddenAtEnd } from './hidden.ts';

// The two test environments of kb/plans/coordinator/coordinator-loop.md「测试与验证」:
//
// - seam(): the Router's run is the real harness, the sessions package is real, only the SessionRunner
//   at the bottom is the fake one (FakeRunner, one device "mac" that is connected). The test plays the
//   Router: it reads the inputs the fake runner got, calls tools through callTool and emits the native
//   messages of a turn. A server restart, held and repeated deliveries, a rolled back handling are made here.
// - scripted(): the Router is the scripted one (K18's second implementation), with no sessions package.
//
// seam() runs on a database file in the system's temporary directory: a restart closes the old packages
// and the old connection, opens the same file again and makes new packages on it; the fake device's log
// of events stays, so that it can resend after the restart. scripted() runs on an in-memory database;
// its reopen() makes a new package on the same one.

export const DEVICE = 'mac';

class Clock {
  at = Date.parse('2026-12-01T10:00:00.000Z');
  now = () => new Date(this.at);
  advance(ms: number): void {
    this.at += ms;
  }
}

interface LogLine {
  level: 'info' | 'warn' | 'error';
  message: string;
  fields?: Record<string, unknown>;
}

/** A Claude runtime snapshot, as the host would give for the person who created the coordinator. */
export const RUNTIME: ClaudeRuntime = {
  artifact: 'off',
  claudeAiSkills: false,
  claudeAiPlugins: false,
  gitInstructions: false,
  manualOnlySkills: [],
};

export const DEFAULTS = {
  router: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' },
  default: { agent: 'claude', model: null, effort: null },
} as const;

function registeredTools(options: WorldOptions): HostTool[] | undefined {
  return options.hostTools ?? options.tools?.map((tool) => ({ tool, for: 'router' }));
}

export interface WorldOptions {
  checkKept?: boolean;
  /** seam(): takes what checks and closes the world. Default: the end of the test that made it; tests that share one give another. */
  atEnd?: (run: () => void) => void;
  /** The host cannot give the Router's directory. */
  noRouterDir?: boolean;
  /** The host gives no plans directory: an advisor stays read-only. */
  noPlanDir?: boolean;
  /** Tools registered for the test only. */
  tools?: ToolDef[];
  hostTools?: HostTool[];
  background?: CoordinatorsHost['background'];
  offlineGraceMs?: number;
  idleTimeoutMs?: number;
  autoResume?: boolean;
  batchLimit?: number;
  truncateLimit?: number;
  workerFailureCap?: number;
  contextLimit?: number;
  advisorCacheContextLimit?: number;
  /** The device's files (default: through the sessions package's fake runner). */
  deviceFiles?: DeviceFiles;
  artifactBundleMaxBytes?: number;
  artifactBundleMaxFiles?: number;
  /** The host's bytes for attachments and Artifacts. */
  files?: CoordinatorFiles;
  /** The device's git worktrees (default: the host has none to give). */
  worktrees?: CoordinatorsHost['worktrees'];
  /** The device's $HOME. */
  deviceHome?: string;
  /** Of the host's machine (default UTC). */
  timeZone?: string;
  /** The start of the device its last hello said, read when it is needed: a test changes it. */
  boot?: DeviceBoot;
  /** What the host has of a session's process; none when not given. */
  sessionProcess?: CoordinatorsHost['sessionProcess'];
  // 10b's options, given to the package as they are (its defaults when not given).
  stallSilentMs?: number;
  stallTurnMs?: number;
  waitCheckMs?: number;
  waitRepeatMs?: number;
  idleRemindMs?: number;
  btwArchiveMs?: number;
  conversationIdleMs?: number;
  questionRemindMs?: number;
  quietMs?: number;
  taskCheckMs?: number;
  flagCheckMs?: number;
  fileCheckMs?: number;
  muteTaskMaxMs?: number;
  muteFlagMaxMs?: number;
  quotaAlertEveryMs?: number;
  backoffCapMs?: number;
  clockEveryMs?: number;
  interruptHoldMs?: number;
  interruptGraceMs?: number;
  deputyJudgeMs?: number;
  worktreeRecycleMs?: number;
  worktreeLookMs?: number;
  /** Clocks other than the package's own. */
  clocks?: PackageClock[];
  hostClocks?: HostClock[];
  /** The device's Agents and models, read when they are needed: a test changes them. */
  agentCatalog?: CoordinatorsHost['agentCatalog'];
}

const CLOCK_OPTIONS = [
  'stallSilentMs',
  'stallTurnMs',
  'waitCheckMs',
  'waitRepeatMs',
  'idleRemindMs',
  'btwArchiveMs',
  'conversationIdleMs',
  'questionRemindMs',
  'quietMs',
  'taskCheckMs',
  'flagCheckMs',
  'fileCheckMs',
  'muteTaskMaxMs',
  'muteFlagMaxMs',
  'quotaAlertEveryMs',
  'backoffCapMs',
  'clockEveryMs',
  'interruptHoldMs',
  'interruptGraceMs',
  'deputyJudgeMs',
  'worktreeRecycleMs',
  'worktreeLookMs',
] as const;

/** 10b's options the test gave, for the host. */
function clockOptions(options: WorldOptions): Partial<CoordinatorsHost> {
  return Object.fromEntries(
    CLOCK_OPTIONS.filter((name) => options[name] !== undefined).map((name) => [name, options[name]]),
  );
}

interface Base extends TestDb {
  clock: Clock;
  logs: LogLine[];
  readonly coordinators: Coordinators;
  host: CoordinatorsHost;
  create(input?: Partial<CreateInput>): string;
  say(id: string, text: string): number;
  retry(id: string): unknown;
  thread(id: string): EntryRow[];
  coordinator(id: string): CoordinatorRow;
  batches(id: string): BatchRow[];
  attempts(id: string): AttemptRow[];
  routerSessions(id: string): RouterSessionRow[];
  /** Lets the microtasks and the runner's answers run. */
  settle(): Promise<void>;
}

export interface Seam extends Base {
  runner: FakeRunner;
  device: FakeDevice;
  readonly sessions: Sessions;
  sessionsHost: SessionsHost;
  /** Each event is handed to the coordinator package twice. */
  twice: boolean;
  /** The sessions' events are not handed over while held (the outbox keeps them, in order, per session). */
  hold(): void;
  release(): Promise<void>;
  /** The events handed to the coordinator package, in order (not those held back). */
  handled: SessionsEvent[];
  /** Hands an event to the coordinator package's handler once more (a delivery repeated later). */
  redeliver(event: SessionsEvent): void;
  /** Writes an event of the sessions package for the coordinator package (one it does not make itself), and delivers. */
  inject(sessionId: string, kind: string, payload: Record<string, unknown>): Promise<void>;
  /** The next write of an entry fails (a trigger raises), until fixWrites. */
  breakWrites(): void;
  fixWrites(): void;
  /** Restart the server: close both packages, make new ones on the same database; the device reconnects unless told not to. */
  restart(options?: { connect?: boolean }): void;
  /** Moves the clock, then both packages' ticks. */
  tick(ms?: number): Promise<void>;
  /** The Router's current session. */
  current(id: string): string;
  /** The Router's session starts (claude's session.started, the coordinator's MCP server as given). */
  started(id: string, options?: { mcp?: string; sessionId?: string }): Promise<void>;
  /** What the Router's session was sent, in order. */
  inputs(id: string, sessionId?: string): { text: string; inputId: string }[];
  call(id: string, tool: string, args?: unknown, sessionId?: string): ToolResult;
  /** A whole turn of the Router's session; by default it lists the last input sent to it. */
  turn(id: string, turn?: ClaudeTurn & { sessionId?: string }): Promise<void>;
}

export interface Scripted extends Base {
  router: ScriptedRouter;
  /** A call from the session an attempt went to (outside any play). */
  call(sent: { coordinatorId: string; sessionId: string }, tool: string, args?: unknown): ToolResult;
  tick(ms?: number): Promise<void>;
  /** A new coordinator package on the same database and the same scripted Router (the old one is closed by the test, or not). */
  reopen(): Coordinators;
}

/** The fake runner answers by promise and follow-up work queues microtasks. Drain them before continuing. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A seeded number in [0, 1): the same run gives the same batch suffixes. */
function seeded(seed = 1): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

/** What a world adds to the base: its own part, typed from the world's interface. */
type Own<T> = Omit<T, keyof Omit<Base, 'coordinators' | 'host'>>;

/** a with b's properties, getters kept as getters (a spread would read them once). */
function merge<A extends object, B extends object>(a: A, b: B): A & B {
  return Object.defineProperties(a, Object.getOwnPropertyDescriptors(b)) as A & B;
}

function base(
  conn: () => TestDb,
  clock: Clock,
  logs: LogLine[],
  get: () => Coordinators,
): Omit<Base, 'coordinators' | 'host'> {
  return {
    get db() {
      return conn().db;
    },
    get client() {
      return conn().client;
    },
    clock,
    logs,
    create: (input = {}) =>
      get().create({
        hostTag: 'test',
        createdBy: 'user-1',
        deviceId: DEVICE,
        cwd: '/work/app',
        routerMode: 'isolated',
        features: {},
        defaults: DEFAULTS,
        ...input,
      }),
    say: (id, text) => get().say(id, text),
    retry: (id) => get().retryRouter(id),
    thread: (id) =>
      conn().db.select().from(crdEntries).where(eq(crdEntries.coordinatorId, id)).orderBy(asc(crdEntries.seq)).all(),
    coordinator: (id) => {
      const row = conn().db.select().from(crdCoordinators).where(eq(crdCoordinators.id, id)).get();
      if (!row) throw new Error(`no coordinator ${id}`);
      return row;
    },
    batches: (id) =>
      conn().db.select().from(crdBatches).where(eq(crdBatches.coordinatorId, id)).orderBy(asc(crdBatches.n)).all(),
    attempts: (id) =>
      conn()
        .db.select()
        .from(crdBatchAttempts)
        .where(eq(crdBatchAttempts.coordinatorId, id))
        .orderBy(asc(crdBatchAttempts.batch), asc(crdBatchAttempts.n))
        .all(),
    routerSessions: (id) =>
      conn()
        .db.select()
        .from(crdRouterSessions)
        .where(eq(crdRouterSessions.coordinatorId, id))
        .orderBy(asc(crdRouterSessions.n))
        .all(),
    settle,
  };
}

function logger(logs: LogLine[]) {
  return {
    info: (message: string, fields?: Record<string, unknown>) => logs.push({ level: 'info', message, fields }),
    warn: (message: string, fields?: Record<string, unknown>) => logs.push({ level: 'warn', message, fields }),
    error: (message: string, fields?: Record<string, unknown>) => logs.push({ level: 'error', message, fields }),
  };
}

export async function seam(options: WorldOptions = {}, router?: ScriptedRouter): Promise<Seam> {
  const file = await tempFileDb();
  let testDb = file.first;
  const atEnd = options.atEnd ?? onTestFinished;
  // Before the closing: a test's finishing callbacks run in the order they were registered.
  checkHiddenAtEnd(() => testDb, atEnd);
  atEnd(() => {
    if (testDb.client.isOpen) testDb.client.close();
    file.remove();
  });
  const clock = new Clock();
  const logs: LogLine[] = [];
  const runner = new FakeRunner();
  let sessionIds = 0;
  let uuids = 0;
  let coordinatorIds = 0;
  const sessionsHost: SessionsHost = {
    db: testDb.db,
    now: clock.now,
    newId: () => `as_${++sessionIds}`,
    newUuid: () => `00000000-0000-4000-8000-${String(++uuids).padStart(12, '0')}`,
    secret: 'test-secret',
    runner,
    serverUrl: () => 'http://127.0.0.1:4620',
    claudeBlocked: (deviceId) => runner.device(deviceId).halted,
    random: () => 0.5,
    autoResume: () => options.autoResume ?? true,
    idleTimeoutMs: () => options.idleTimeoutMs ?? 0,
    offlineGraceMs: options.offlineGraceMs ?? 30_000,
    recordQuota: () => {},
    declineRequest: (): JsonObject => ({ behavior: 'deny', message: 'not here' }),
    codexDeclined: () => 'declined',
    log: logger(logs),
  };
  let held = false;
  let handler: ((event: SessionsEvent) => void) | undefined;
  let injected = 0;
  let sessions = createSessions(sessionsHost);
  // What the coordinator package is given: the sessions, with its event handler wrapped for the test.
  const proxy = (real: Sessions): Sessions => ({
    ...real,
    onEvent: (owner, fn) => {
      handler = fn;
      return real.onEvent(owner, (event: SessionsEvent) => {
        if (held) return;
        self.handled.push(event);
        fn(event);
        if (self.twice) fn(event);
      });
    },
  });
  const random = seeded();
  const makeHost = (): CoordinatorsHost => ({
    background: options.background,
    db: testDb.db,
    now: clock.now,
    timeZone: () => options.timeZone ?? 'UTC',
    random,
    newId: () => `crd_${++coordinatorIds}`,
    sessions: proxy(sessions),
    routerDir: (_deviceId, id) => (options.noRouterDir ? undefined : `/vb/coordinators/${id}/router`),
    planDir: (_deviceId, id) => (options.noPlanDir ? undefined : `/vb/coordinators/${id}/plans`),
    claudeRuntime: () => ({ ...RUNTIME, manualOnlySkills: [] }),
    ...(options.batchLimit !== undefined ? { batchLimit: options.batchLimit } : {}),
    ...(options.truncateLimit !== undefined ? { truncateLimit: options.truncateLimit } : {}),
    workerFailureCap: options.workerFailureCap,
    contextLimit: options.contextLimit,
    advisorCacheContextLimit: options.advisorCacheContextLimit,
    ...clockOptions(options),
    ...(options.artifactBundleMaxBytes !== undefined ? { artifactBundleMaxBytes: options.artifactBundleMaxBytes } : {}),
    ...(options.artifactBundleMaxFiles !== undefined ? { artifactBundleMaxFiles: options.artifactBundleMaxFiles } : {}),
    ...(options.files ? { files: options.files } : {}),
    ...(options.worktrees ? { worktrees: options.worktrees } : {}),
    deviceHome: () => options.deviceHome,
    deviceBoot: () => options.boot,
    sessionProcess: options.sessionProcess,
    agentCatalog: options.agentCatalog,
    log: logger(logs),
  });
  let host = makeHost();
  const openCoordinators = () => {
    host.writes = watchWrites(testDb.client, options.checkKept ?? true);
    const made = createCoordinators(host, {
      checkKept: options.checkKept ?? true,
      tools: registeredTools(options),
      router: router?.factory,
      deviceFiles: options.deviceFiles,
      clocks: options.clocks,
      hostClocks: options.hostClocks,
    });
    router?.bind(made);
    return made;
  };
  let coordinators = openCoordinators();
  const device = runner.device(DEVICE);
  device.connect(sessions);
  const current = (id: string) => {
    const rows = self.routerSessions(id).filter((row) => row.endedAt === null);
    const last = rows.at(-1);
    if (!last) throw new Error(`coordinator ${id} has no Router session`);
    return last.sessionId;
  };
  const own: Own<Seam> = {
    get coordinators() {
      return coordinators;
    },
    get host() {
      return host;
    },
    runner,
    device,
    get sessions() {
      return sessions;
    },
    sessionsHost,
    twice: false,
    handled: [],
    redeliver(event) {
      handler?.(event);
    },
    async inject(sessionId, kind, payload) {
      testDb.client
        .prepare(
          "INSERT INTO as_outbox (session_id, owner, kind, payload, dedupe_key, state, created_at) VALUES (?, 'coordinator', ?, ?, ?, 'ready', ?)",
        )
        .run(sessionId, kind, JSON.stringify(payload), `injected:${++injected}`, clock.now().toISOString());
      sessions.tick();
      await settle();
    },
    hold() {
      held = true;
    },
    async release() {
      held = false;
      sessions.tick();
      await settle();
    },
    breakWrites() {
      testDb.client.exec(
        "CREATE TEMP TRIGGER IF NOT EXISTS crd_entries_broken BEFORE INSERT ON crd_entries BEGIN SELECT RAISE(ABORT, 'writes are broken'); END",
      );
    },
    fixWrites() {
      testDb.client.exec('DROP TRIGGER IF EXISTS crd_entries_broken');
    },
    restart(restartOptions = {}) {
      // The old server is gone with its connection; the new one opens the same file and registers its
      // handlers, which deliver what is waiting in the outbox (nothing held any more).
      coordinators.close();
      sessions.close();
      testDb.client.close();
      testDb = file.open();
      sessionsHost.db = testDb.db;
      held = false;
      sessions = restartSessions(sessions, sessionsHost);
      host = makeHost();
      coordinators = openCoordinators();
      coordinators.recover();
      if (restartOptions.connect !== false) device.connect(sessions);
    },
    async tick(ms = 0) {
      clock.advance(ms);
      sessions.tick();
      coordinators.tick();
      await settle();
    },
    current,
    async started(id, startOptions = {}) {
      const sessionId = startOptions.sessionId ?? current(id);
      device.emit(
        sessionId,
        claude.started({ mcpServers: [{ name: ROUTER_MCP, status: startOptions.mcp ?? 'connected' }] }),
      );
      await settle();
    },
    inputs(id, sessionId) {
      return runner.of('send', sessionId ?? current(id)).map((command) => {
        const payload = command.payload as LocalCommandPayload<'session.send'>;
        return { text: payload.text, inputId: payload.inputId ?? '' };
      });
    },
    call(id, tool, args = {}, sessionId) {
      return coordinators.callTool({ coordinatorId: id, sessionId: sessionId ?? current(id) }, tool, args);
    },
    async turn(id, turn = {}) {
      const sessionId = turn.sessionId ?? current(id);
      const last = self.inputs(id, sessionId).at(-1);
      device.emitAll(sessionId, claude.turn({ inputs: last ? [last.inputId] : [], reply: 'done', ...turn }));
      await settle();
    },
  };
  const self: Seam = merge(
    base(
      () => testDb,
      clock,
      logs,
      () => coordinators,
    ),
    own,
  );
  return self;
}

export async function scripted(options: WorldOptions = {}): Promise<Scripted> {
  const testDb = await memoryDb();
  checkHiddenAtEnd(() => testDb);
  const clock = new Clock();
  const logs: LogLine[] = [];
  let coordinatorIds = 0;
  const router = new ScriptedRouter();
  const host: CoordinatorsHost = {
    files: options.files,
    db: testDb.db,
    now: clock.now,
    timeZone: () => options.timeZone ?? 'UTC',
    random: seeded(),
    newId: () => `crd_${++coordinatorIds}`,
    routerDir: (_deviceId, id) => (options.noRouterDir ? undefined : `/vb/coordinators/${id}/router`),
    planDir: (_deviceId, id) => (options.noPlanDir ? undefined : `/vb/coordinators/${id}/plans`),
    claudeRuntime: () => ({ ...RUNTIME, manualOnlySkills: [] }),
    ...(options.batchLimit !== undefined ? { batchLimit: options.batchLimit } : {}),
    ...(options.truncateLimit !== undefined ? { truncateLimit: options.truncateLimit } : {}),
    deviceBoot: () => options.boot,
    ...(options.worktrees ? { worktrees: options.worktrees } : {}),
    sessionProcess: options.sessionProcess,
    agentCatalog: options.agentCatalog,
    ...clockOptions(options),
    log: logger(logs),
  };
  const open = () => {
    host.writes = watchWrites(testDb.client, options.checkKept ?? true);
    const made = createCoordinators(host, {
      checkKept: options.checkKept ?? true,
      router: router.factory,
      deviceFiles: options.deviceFiles,
      tools: registeredTools(options),
      clocks: options.clocks,
      hostClocks: options.hostClocks,
    });
    router.bind(made);
    return made;
  };
  let coordinators = open();
  const own: Own<Scripted> = {
    get coordinators() {
      return coordinators;
    },
    host,
    router,
    call: (sent, tool, args = {}) =>
      coordinators.callTool({ coordinatorId: sent.coordinatorId, sessionId: sent.sessionId }, tool, args),
    async tick(ms = 0) {
      clock.advance(ms);
      coordinators.tick();
      await settle();
    },
    reopen() {
      coordinators = open();
      return coordinators;
    },
  };
  return merge(
    base(
      () => testDb,
      clock,
      logs,
      () => coordinators,
    ),
    own,
  );
}

/** The Thread as kind, from and what it says: what two runs of the same story must agree on. */
export function threadShape(entries: EntryRow[]): unknown[] {
  return entries.map((entry) => ({
    seq: entry.seq,
    kind: entry.kind,
    from: entry.from,
    expects: entry.expects,
    content: entry.content,
    inBatch: entry.inBatch,
    byBatch: entry.byBatch,
    byAttempt: entry.byAttempt,
    rejected: entry.rejected,
  }));
}
