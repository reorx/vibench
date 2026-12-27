// macOS privacy (TCC) at the command level (ri-tcc-back): agent.inspect and a session start (the device's
// local runner) past their deadline, a session's working directory and a repository that do not open. "Protected" locations are
// directories of the test; the probe is a fake that hangs or reports EPERM (privacy.test.ts has the module).
import { afterAll, afterEach, expect, it } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DISPATCHER_WS_PATH } from '@vibench/protocol';
import type { Config } from '../src/config.ts';
import { DriverStartError } from '../src/agents/interface.ts';
import { Dispatcher, type Timing } from '../src/dispatcher.ts';
import { CommandError } from '../src/errors.ts';
import { createLogger } from '../src/log.ts';
import { DEFAULT_DEADLINES, defaultPrivacy, type AgentDeadlines, type PrivacyOptions } from '../src/privacy.ts';
import { FakeDriver } from './support/fake-driver.ts';
import { FakeServer } from './support/fake-server.ts';
import { fixture } from './support/fixtures.ts';
import { DEVICE, localRunner } from './support/local-runner.ts';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-dsp-privacy-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const FAST: Timing = {
  pingIntervalMs: 30,
  welcomeTimeoutMs: 300,
  livenessTimeoutMs: 5000,
  reconnectBaseMs: 20,
  reconnectMaxMs: 80,
  shutdownAckMs: 0,
  orphanGraceMs: 150,
};

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

let stateDirs = 0;
let runners = 0;
async function setup(options: { privacy?: PrivacyOptions; deadlines?: AgentDeadlines } = {}) {
  const server = FakeServer.start({});
  const driver = new FakeDriver();
  const config: Config = {
    serverUrl: `ws://127.0.0.1:${server.port}${DISPATCHER_WS_PATH}`,
    token: server.token,
    dispatcherId: 'dsp_test',
    dispatcherName: 'Test Mac',
    home: tmp,
    vibenchHome: join(tmp, 'vibench-home'),
    claudePath: join(import.meta.dirname, 'support', 'fake-claude.sh'),
    claudeProxy: 'none',
    worktreeRoot: join(tmp, 'worktrees'),
    attachmentRoot: join(tmp, 'attachments'),
    stateDir: join(tmp, 'state', String(++stateDirs)),
  };
  const dispatcher = new Dispatcher(config, {
    driver,
    log: createLogger('error'),
    timing: FAST,
    privacy: options.privacy ?? { ...defaultPrivacy(tmp, {}), locations: [] },
    deadlines: options.deadlines,
  });
  const running = dispatcher.run();
  running.catch(() => {});
  cleanups.push(async () => {
    await dispatcher.shutdown();
    await running.catch(() => {});
    server.stop();
  });
  await server.waitFor(() => server.messages.some((m) => m.kind === 'claude.guard'), 'welcome');
  return { server, driver };
}

/** Agent configs under <home>/.claude that link into a "protected" directory of the test. */
function protectedHome(name: string) {
  const root = join(tmp, name);
  const cloud = join(root, 'cloud');
  const home = join(root, 'home');
  mkdirSync(cloud, { recursive: true });
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(cloud, 'settings.json'), '{}');
  symlinkSync(join(cloud, 'settings.json'), join(home, '.claude', 'settings.json'));
  return { root, cloud, home };
}
const SHORT: AgentDeadlines = { ...DEFAULT_DEADLINES, inspectMs: 150, openMs: 150, probeLeadMs: 100 };
const hang = () => ['/bin/sleep', '5'];
// Answers by itself: its probeMs is long, a busy machine takes more than a moment to start a shell.
const refuse = () => ['/bin/sh', '-c', 'echo "head: x: Operation not permitted" >&2; exit 1'];

it('agent.inspect past its deadline is privacy_pending when an Agent config in a protected location does not open', async () => {
  const { cloud, home } = protectedHome('inspect-pending');
  const { server, driver } = await setup({
    deadlines: SHORT,
    privacy: { home, env: {}, locations: [{ path: cloud, label: 'iCloud Drive' }], probeMs: 50, command: hang },
  });
  driver.inspect = (signal) =>
    new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(new CommandError('agent_timeout', 'Claude inspection cancelled'))),
    );
  const started = Date.now();
  const result = await server.command('agent.inspect', (c) => (c.payload.agent = 'claude'));
  expect(result).toMatchObject({
    ok: false,
    error: {
      code: 'privacy_pending',
      message: 'macOS is waiting for permission to access iCloud Drive',
      detail: `iCloud Drive, waiting for permission: ${join(home, '.claude', 'settings.json')} -> ${join(cloud, 'settings.json')}`,
    },
  });
  // The probe ran before the deadline, so the answer is not later than the deadline itself.
  expect(Date.now() - started).toBeLessThan(1000);
});

it('agent.inspect past its deadline with nothing protected in the way stays agent_timeout', async () => {
  const { server, driver } = await setup({ deadlines: SHORT });
  driver.inspect = (signal) =>
    new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(new CommandError('agent_timeout', 'Claude inspection cancelled'))),
    );
  expect(await server.command('agent.inspect', (c) => (c.payload.agent = 'claude'))).toMatchObject({
    ok: false,
    error: { code: 'agent_timeout' },
  });
});

/** The device's own runner (the only one that starts sessions since B10), over a fake driver, with this privacy setup. */
function runnerWith(options: { privacy?: PrivacyOptions; deadlines?: AgentDeadlines } = {}) {
  const driver = new FakeDriver();
  const { runner, close } = localRunner({ dir: join(tmp, `runner-${++runners}`), drivers: [driver], ...options });
  cleanups.push(async () => close());
  const start = (cwd: string) => runner.start(DEVICE, { ...fixture('command.session.start').payload, cwd });
  return { runner, driver, start };
}

it('a start whose Agent does not get ready in time is ended and answered privacy_denied when macOS refused a config', async () => {
  const { cloud, home } = protectedHome('start-denied');
  const { driver, start } = runnerWith({
    deadlines: SHORT,
    privacy: { home, env: {}, locations: [{ path: cloud, label: 'iCloud Drive' }], probeMs: 60_000, command: refuse },
  });
  let aborted = false;
  driver.create = (options) =>
    new Promise((_, reject) =>
      options.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DriverStartError('spawn_failed', 'claude failed to start: Query closed before response received'));
      }),
    );
  const result = await start(tmp);
  expect(result).toMatchObject({ ok: false, error: { code: 'privacy_denied', message: 'macOS denied access to iCloud Drive' } });
  expect(aborted).toBe(true);
  // Nothing is left of the session: the next start with the same id is not session_exists.
  driver.create = FakeDriver.prototype.create;
  expect(await start(tmp)).toEqual({ ok: true, value: undefined });
});

it('a start whose Agent does not get ready in time, nothing protected: agent_timeout', async () => {
  const { driver, start } = runnerWith({ deadlines: SHORT });
  driver.create = (options) =>
    new Promise((_, reject) =>
      options.signal?.addEventListener('abort', () =>
        reject(new DriverStartError('spawn_failed', 'claude failed to start: Query closed before response received')),
      ),
    );
  expect(await start(tmp)).toMatchObject({ ok: false, error: { code: 'agent_timeout' } });
});

it('an Agent with a deadline of its own gets that long to start, not openMs', async () => {
  const { driver, start } = runnerWith({ deadlines: { ...SHORT, agentOpenMs: { claude: 60_000 } } });
  const open = FakeDriver.prototype.create.bind(driver);
  // Ends with openMs if that were the deadline.
  driver.create = async (options, onEvent) => {
    await Bun.sleep(SHORT.openMs * 2);
    options.signal?.throwIfAborted();
    return open(options, onEvent);
  };
  expect(await start(tmp)).toEqual({ ok: true, value: undefined });
});

it('a start in a working directory that does not open fails right away, before any Agent starts', async () => {
  const root = join(tmp, 'cwd-pending');
  const project = join(root, 'Documents', 'demo');
  mkdirSync(project, { recursive: true });
  const { driver, start } = runnerWith({
    privacy: { home: root, env: {}, locations: [{ path: join(root, 'Documents'), label: 'Documents' }], probeMs: 50, command: hang },
  });
  expect(await start(project)).toMatchObject({
    ok: false,
    error: { code: 'privacy_pending', detail: `Documents, waiting for permission: ${project}` },
  });
  expect(driver.sessions).toHaveLength(0);
});

it('repo.validate of a repository in a protected location that macOS refused: privacy_denied, no git', async () => {
  const root = join(tmp, 'validate-denied');
  const project = join(root, 'Desktop', 'demo');
  mkdirSync(project, { recursive: true });
  const { server } = await setup({
    privacy: { home: root, env: {}, locations: [{ path: join(root, 'Desktop'), label: 'Desktop' }], probeMs: 60_000, command: refuse },
  });
  expect(await server.command('repo.validate', (c) => (c.payload.path = project))).toMatchObject({
    ok: false,
    error: { code: 'privacy_denied', detail: `Desktop, denied: ${project}` },
  });
});

it('fs.create where the directory links into a location that waits for the user: privacy_pending, nothing written', async () => {
  const { root, cloud, home } = protectedHome('create-pending');
  symlinkSync(cloud, join(home, '.agents'));
  const { server } = await setup({
    privacy: { home, env: {}, locations: [{ path: cloud, label: 'iCloud Drive' }], probeMs: 50, command: hang },
  });
  const create = (path: string) => server.command('fs.create', (c) => (c.payload = { path, content: 'roles: {}\n' }));
  expect(await create(join(home, '.agents', 'settings.yaml'))).toMatchObject({
    ok: false,
    error: { code: 'privacy_pending' },
  });
  expect(readdirSync(cloud)).toEqual(['settings.json']);
  // Elsewhere it is written at once, and a second time refused.
  expect(await create(join(root, 'new', 'settings.yaml'))).toMatchObject({ ok: true, payload: {} });
  expect(await create(join(root, 'new', 'settings.yaml'))).toMatchObject({ ok: false, error: { code: 'file_exists' } });
});

it('fs.replace of a file that links into a location that waits for the user: privacy_pending, nothing written', async () => {
  const { root, cloud, home } = protectedHome('replace-pending');
  const { server } = await setup({
    privacy: { home, env: {}, locations: [{ path: cloud, label: 'iCloud Drive' }], probeMs: 50, command: hang },
  });
  const replace = (path: string, content: string) =>
    server.command('fs.replace', (c) => {
      c.payload = { path, sha256: new Bun.CryptoHasher('sha256').update('{}').digest('hex'), content };
    });
  expect(await replace(join(home, '.claude', 'settings.json'), '[]')).toMatchObject({
    ok: false,
    error: { code: 'privacy_pending' },
  });
  expect(readFileSync(join(cloud, 'settings.json'), 'utf8')).toBe('{}');
  expect(readdirSync(cloud)).toEqual(['settings.json']);
  // Elsewhere: too long is refused before anything is touched, then written, and a second time it is another file.
  const path = join(root, 'settings.json');
  writeFileSync(path, '{}');
  expect(await replace(path, 'a'.repeat(64 * 1024 + 1))).toMatchObject({ ok: false, error: { code: 'invalid_command' } });
  expect(readFileSync(path, 'utf8')).toBe('{}');
  expect(await replace(path, '[]')).toMatchObject({ ok: true, payload: {} });
  expect(readFileSync(path, 'utf8')).toBe('[]');
  expect(await replace(path, '[]')).toMatchObject({ ok: false, error: { code: 'file_changed' } });
});
