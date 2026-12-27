import { immediateReporter } from './immediate-reporter.ts';
import { startsOnDevice } from './engine.ts';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import type { Hello } from '@vibench/protocol';
import { createHmac } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AdapterRegistry } from '../../src/agents/registry.ts';
import { afterEach } from '@vibench/test-kit';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { and, asc, eq, gt } from 'drizzle-orm';
import { type Config, loadConfig } from '../../src/config.ts';
import { type Db, openDatabase } from '../../src/db/client.ts';
import { reuseStatements } from '../../src/db/statements.ts';
import { type RuntimeOptions, type Runtime, createRuntime, startRuntime } from '../../src/runtime.ts';
import { FakeDispatcher, type FakeDispatcherOptions } from './fake-dispatcher.ts';
import { FakeMachine } from './fake-machine.ts';
import { loadFixture } from './fixtures.ts';
import { stateDir } from './host.ts';
import { waitFor } from './wait.ts';

export const SECRET = 'test-dispatcher-secret';
export const USERNAME = 'admin';
export const PASSWORD = 'correct horse battery staple';

/** Cheap enough to keep the tests fast. Never use outside of tests. */
const TEST_HASH_PARAMS = { memory: 64, passes: 1, parallelism: 1 };

export interface ApiResponse<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

/** A browser stand-in: talks JSON and keeps the login cookie. */
export class ApiClient {
  readonly baseUrl: string;
  cookie: string | undefined;
  readonly preauthCookies = new Map<string, string>();
  /** Extra headers on every request, e.g. one a client may forge. */
  readonly extraHeaders: Record<string, string>;

  constructor(baseUrl: string, extraHeaders: Record<string, string> = {}) {
    this.baseUrl = baseUrl;
    this.extraHeaders = extraHeaders;
  }

  get<T = any>(path: string): Promise<ApiResponse<T>> {
    return this.request('GET', path);
  }

  post<T = any>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    return this.request('POST', path, body);
  }

  /** Ordinary edits only. Tests for stale or missing revisions use patch with the original input. */
  async patchCurrentIssue<T = any>(path: string, changes: object): Promise<ApiResponse<T>> {
    const { body: { issue } } = await this.get(path);
    return this.patch<T>(path, { expectedRevision: issue.revision, ...changes });
  }

  patch<T = any>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    return this.request('PATCH', path, body);
  }

  put<T = any>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    return this.request('PUT', path, body);
  }

  delete<T = any>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    return this.request('DELETE', path, body);
  }

  headers(): Record<string, string> {
    const cookie = [this.cookie, ...this.preauthCookies.values()].filter(Boolean).join('; ');
    return { 'X-Vibench-Api-Version': String(API_VERSION), 'X-Vibench-Tunnel-Version': String(TUNNEL_VERSION), ...(cookie ? { cookie } : {}), ...this.extraHeaders };
  }

  async login(username = USERNAME, password = PASSWORD): Promise<ApiResponse> {
    return this.post('/api/auth/login', { username, password });
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<ApiResponse<T>> {
    const headers = this.headers();
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(this.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of response.headers.getSetCookie()) {
      const name = setCookie.split('=')[0]!;
      if (name === 'vibench_session') this.cookie = readCookie(setCookie);
      else if (name.startsWith('vibench_preauth_')) {
        const pair = readCookie(setCookie);
        if (pair) this.preauthCookies.set(name, pair);
        else this.preauthCookies.delete(name);
      }
    }
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : undefined) as T, headers: response.headers };
  }
}

function readCookie(setCookie: string): string | undefined {
  const pair = setCookie.split(';')[0] ?? '';
  return pair.endsWith('=') ? undefined : pair;
}

export class Clock {
  private offsetMs = 0;
  private frozenAt: number | undefined;

  now = (): Date => new Date((this.frozenAt ?? Date.now()) + this.offsetMs);

  advance(ms: number): void {
    this.offsetMs += ms;
  }

  /** From now on every change happens in the same millisecond, until advance() is called. */
  freeze(): void {
    this.frozenAt = Date.now();
  }
}

export interface TestServer {
  runtime: Runtime;
  clock: Clock;
  url: string;
  wsUrl: string;
  /** Already logged in. */
  api: ApiClient;
  /** A client that has not logged in. */
  anonymous(): ApiClient;
  /** Stops the Server early, e.g. to run a command line against its files offline. Safe to call twice. */
  close(): Promise<void>;
  /**
   * Stops it as if the process died at this point: its timers stop and its listeners and database close, but
   * sends in flight are not waited for and nothing they come to is booked. It leaves the after-test cleanup,
   * so a Server started again on the same file is the only one using it.
   */
  crash(): Promise<void>;
  connectDispatcher(options?: Partial<FakeDispatcherOptions>): Promise<FakeDispatcher>;
  /** The dispatchers connected so far, in order: startedBy (engine.ts) goes with the last by default. */
  dispatchers: FakeDispatcher[];
}

const cleanups: Array<() => Promise<void>> = [];

/**
 * The machines of the running test, by dispatcher id. A machine keeps its sessions while dispatchers come and go,
 * and across a server restarted on a copy of the database, as a real one does.
 */
const machines = new Map<string, FakeMachine>();

function machineOf(id: string): FakeMachine {
  let machine = machines.get(id);
  if (!machine) {
    const made = new FakeMachine(id);
    machine = made;
    machines.set(id, made);
    cleanups.push(async () => {
      machines.delete(id);
      made.close();
    });
  }
  return machine;
}

let migrated: Uint8Array | undefined;
/**
 * ':memory:' as a copy of a database migrated once per test file: the whole migration chain takes 40-50 ms a
 * Server, a copy 0.1 ms. Any other path is opened, and migrated, as the Server does.
 */
export function memoryDatabase(path: string): Db {
  if (path !== ':memory:') return openDatabase(path);
  if (!migrated) {
    const template = openDatabase(':memory:');
    migrated = template.$client.serialize();
    template.$client.close();
  }
  const client = new DatabaseSync(':memory:');
  client.deserialize(migrated);
  client.exec('PRAGMA busy_timeout = 5000');
  client.exec('PRAGMA foreign_keys = ON');
  // As openDatabase does: one prepared statement for each SQL text, $client the connection itself.
  return Object.assign(drizzle({ client: reuseStatements(client) as DatabaseSync }), { $client: client });
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * Removes a directory after the test, once the servers and dispatchers started after it are closed: the cleanups
 * run last-registered first. A test's own afterEach would run before harness's (Vitest's hook order), and closing a
 * server writes to its database (on Bun the system SQLite refuses a deleted file).
 */
export function removeAfter(dir: string): string {
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type TestRuntimeOptions = Omit<RuntimeOptions, 'now' | 'agents'>;

export function startTestServer(overrides: Partial<Config> = {}, agents?: AdapterRegistry, options: TestRuntimeOptions = {}): Promise<TestServer> {
  return openTestServer(overrides, agents, options, (runtime) => runtime.listen());
}

/** Opens a file as main.ts does, including recovery before the listener accepts connections. */
export function startFileTestServer(dbPath: string, overrides: Partial<Config> = {}, agents?: AdapterRegistry, options: TestRuntimeOptions = {}): Promise<TestServer> {
  return openTestServer({ ...overrides, dbPath }, agents, options, startRuntime);
}

async function openTestServer(
  overrides: Partial<Config>,
  agents: AdapterRegistry | undefined,
  options: TestRuntimeOptions,
  start: typeof startRuntime,
): Promise<TestServer> {
  const config: Config = {
    ...loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET }),
    host: '127.0.0.1',
    port: 0,
    dbPath: ':memory:',
    // Only a test that asks gets a relay state directory; never the dev one next to data/vibench.sqlite.
    relayStateDir: overrides.claudeApiLoopback ? (overrides.relayStateDir ?? stateDir()) : undefined,
    commandTimeoutMs: 500,
    ...overrides,
  };
  const clock = new Clock();
  const dispatchers: FakeDispatcher[] = [];
  const runtime = createRuntime(config, {
    now: clock.now,
    logger: silentLogger,
    agents,
    testReporter: immediateReporter,
    openDatabase: memoryDatabase,
    checkKept: true,
    ...options,
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= runtime.close());
  cleanups.push(close);
  const crash = () => {
    cleanups.splice(cleanups.indexOf(close), 1);
    return (closing ??= runtime.close({ crash: true }));
  };
  const { port } = await start(runtime);
  await runtime.auth.setUser(USERNAME, PASSWORD, TEST_HASH_PARAMS);

  const url = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;
  const api = new ApiClient(url);
  await api.login();
  // The device's usage limit waits end at the moment the case's random number says too (options.usageLimit.random).
  const random = options.usageLimit?.random;

  return {
    runtime,
    clock,
    url,
    wsUrl,
    api,
    anonymous: () => new ApiClient(url),
    close,
    crash,
    connectDispatcher: async (options = {}) => {
      const url = options.url ?? wsUrl;
      const secret = options.secret ?? SECRET;
      const ownerSocket =
        !options.url && config.claudeApiLoopback && config.relayStateDir
          ? join(config.relayStateDir, 'control.sock')
          : undefined;
      const machine = options.machine ?? machineOf((options.hello?.dispatcher ?? loadFixture<Hello>('hello').dispatcher).id);
      machine.now = clock.now;
      machine.advance = (ms) => clock.advance(ms);
      if (random) machine.random = random;
      const dispatcher = await FakeDispatcher.connect({ url, secret, ownerSocket, ...options, machine });
      cleanups.push(() => dispatcher.close());
      dispatchers.push(dispatcher);
      return dispatcher;
    },
    dispatchers,
  };
}

const silentLogger = { info() {}, warn() {}, error() {} };

export interface IssueInput {
  initialKind?: 'planning' | 'design' | 'default';
  designSkills?: boolean;
  executeAgent?: 'claude' | 'codex' | null;
  executeModel?: string | null;
  executeEffort?: string | null;
  agent?: 'claude' | 'codex';
  provider?: import('@vibench/http').ClaudeProvider | null;
  model?: string;
  effort?: string | null;
  title?: string;
  description?: string;
  planMode?: boolean;
  workspace?: 'main' | 'worktree';
  extraRequirements?: string | null;
  verificationMode?: 'auto' | 'off';
  verificationAgent?: 'claude' | 'codex' | null;
  verificationModel?: string | null;
  verificationEffort?: string | null;
  dependsOn?: string[];
  /** ii_ and upl_ ids (domain/issues/attachments.ts). */
  attachments?: string[];
  start?: boolean;
}

export async function createProject(server: TestServer, path = '/Users/me/Code/demo'): Promise<any> {
  const response = await server.api.post('/api/projects', { path });
  if (response.status !== 201) throw new Error(`could not create project: ${JSON.stringify(response.body)}`);
  return response.body.project;
}

export async function createIssue(server: TestServer, projectId: string, input: IssueInput = {}): Promise<any> {
  const response = await server.api.post(`/api/projects/${projectId}/issues`, {
    title: '登录接口',
    description: '给项目加上登录接口',
    workspace: 'main',
    initialKind: input.planMode ? 'planning' : 'default',
    planMode: false,
    ...input,
  });
  if (response.status !== 201) throw new Error(`could not create issue: ${JSON.stringify(response.body)}`);
  return response.body.issue;
}

export interface RunningSession {
  dispatcher: FakeDispatcher;
  project: any;
  issue: any;
  sessionId: string;
}

/** A project, a started issue, and a session for which session.started has been stored. */
export async function startSession(
  server: TestServer,
  input: IssueInput = {},
  dispatcher?: FakeDispatcher,
): Promise<RunningSession> {
  const connected = dispatcher ?? (await server.connectDispatcher());
  const project = await createProject(server);
  // The start's answer waits for the device (I17), which says started once it took the first input.
  const before = connected.commandsNamed('session.start').length;
  const creating = createIssue(server, project.id, { ...input, start: true });
  const sessionId = await startsOnDevice(server, connected, before);
  const issue = await creating;
  await connected.waitForAck(sessionId, 1);
  return { dispatcher: connected, project, issue, sessionId };
}

export async function getIssue(server: TestServer, issueId: string): Promise<any> {
  return (await server.api.get(`/api/issues/${issueId}`)).body.issue;
}

/**
 * The env every session.start carries for the command line, for a dispatcher of the tests (they
 * connect over loopback). The credential is worked out here as the spec defines it.
 */
export function agentEnvOf(server: TestServer, sessionId: string): Record<string, string> {
  const auth = createHmac('sha256', SECRET).update(`vibench-cli:${sessionId}`).digest('base64url');
  return { VIBENCH_URL: server.url, VIBENCH_SESSION: sessionId, VIBENCH_SESSION_AUTH: auth };
}

/**
 * The session note stored on a session: what ends its system instructions in session.start
 * (kb/docs/server-api.md, 会话说明). null for a session from before session notes.
 */
export async function sessionNoteOf(server: TestServer, sessionId: string): Promise<string | null> {
  return (await server.api.get(`/api/sessions/${sessionId}`)).body.session.sessionNote;
}

export async function getItems(server: TestServer, sessionId: string, query = ''): Promise<any[]> {
  return (await server.api.get(`/api/sessions/${sessionId}/items${query}`)).body.items;
}

/** Waits until every event sent so far has been stored. */
export async function settle(dispatcher: FakeDispatcher, sessionId: string, seq: number): Promise<void> {
  await dispatcher.waitForAck(sessionId, seq);
}

export { waitFor };
