// An installed host whose services and db-tools run inside the test: with processes, as in host.ts, each case takes
// seconds. The fake packages are the same, and
// so is what their programs do (support/package/): the Server migrates the database to its number of migrations, the
// Dispatcher its store; the ports and the owner socket are real, so upgrade.ts asks them as it always does.
// upgrade.test.ts and rollback.test.ts run one case of each kind (an upgrade that goes through, one whose Server does not
// start, one cut short) on both kinds of host.
import { afterEach } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminPaths } from '../../../src/admin/home.ts';
import type { ServiceName } from '../../../src/admin/launchd.ts';
import type { DbTools } from '../../../src/admin/node-admin.ts';
import type { ServiceControl } from '../../../src/admin/services.ts';
import { childCommand } from '../../../src/admin/launcher.ts';
import { readRelease } from '../../../src/admin/manifest.ts';
import { testContext, type TestContextOptions } from './context.ts';
import {
  freePorts,
  installFake,
  readStore,
  storePath,
  testRuntime,
  writeDb,
  writeStore,
  writeTestConfig,
  type FakeDatabase,
  type FakePackage,
} from './fake-package.ts';
import { bringUp, setUp, type HostOptions } from './host.ts';
import { listedLaunchd } from './listed-launchd.ts';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as FakeDatabase;
const migrationsOf = (dir: string) => readdirSync(join(dir, 'server', 'drizzle')).length;

/** support/package/db-tools.mjs of the version in `versionDir`, in this process. */
function instantDbTools(versionDir: string): DbTools {
  return {
    snapshot(database, dir) {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, 'vibench.sqlite');
      cpSync(database, path);
      return { path, migrations: read(path).migrations, bytes: 1 };
    },
    migrations: (database) => read(database).migrations,
    deviceMigrations: (store) =>
      existsSync(store)
        ? { migrations: read(store).migrations, lastAppliedAt: read(store).appliedAt ?? new Date(0).toISOString() }
        : { migrations: 0, lastAppliedAt: null },
    endDeviceSessions: () => ({ ended: 0 }),
    projectPaths(database) {
      if (!existsSync(versionDir)) throw new Error(`no db-tools in ${versionDir}`);
      return { paths: read(database).projects ?? [] };
    },
    migrateCheck: (_copy, folder) => ({ applied: [], migrations: readdirSync(folder).length, migrationsDir: folder }),
  };
}

export interface InstantServices extends ServiceControl {
  /** Loaded in launchd: a Server that exits at once is, too. */
  running: Set<ServiceName>;
  /** How many times each was started. */
  starts: Record<ServiceName, number>;
  /** What the Server's server_status says besides the devices. */
  status: Record<string, unknown>;
  stopAll(): void;
}

function instantServices(home: string, ports: number[]): InstantServices {
  const paths = adminPaths(home);
  const running = new Set<ServiceName>();
  let servers: Array<ReturnType<typeof Bun.serve>> = [];
  /** What the Dispatcher says of its store once it is online. */
  let store: { state: string; reason?: string } | undefined;
  const save = (path: string, value: FakeDatabase) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(`${path}.pending`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${path}.pending`, path);
  };
  /** serverStarts() of the fake Server; what its environment is like, only a real service-run says. */
  const logStart = () => {
    const [program, ...args] = childCommand('server', home);
    const via = program!.endsWith('/node/bin/node') ? 'node' : [program, ...args].join(' ');
    mkdirSync(paths.run, { recursive: true });
    appendFileSync(
      join(paths.run, 'fake-server.log'),
      `${JSON.stringify({ version: readRelease(paths.release).version, via })}\n`,
    );
  };
  const startServer = () => {
    logStart();
    const { start, reportsStore } = JSON.parse(readFileSync(join(paths.current, 'server', 'behaviour.json'), 'utf8'));
    if (start === 'exit') return;
    const db = existsSync(paths.database) ? read(paths.database) : { migrations: 0, rows: [] };
    save(paths.database, { ...db, migrations: Math.max(db.migrations, migrationsOf(paths.current)) });
    if (start !== 'ok') return;
    mkdirSync(paths.relay, { recursive: true });
    const devices = () => [
      {
        id: 'dsp_host',
        online: store !== undefined,
        loopback: true,
        ...(reportsStore && store && { sessionsStore: store }),
      },
    ];
    servers = [
      Bun.serve({ hostname: '127.0.0.1', port: ports[0], fetch: () => new Response('ok') }),
      Bun.serve({ hostname: '127.0.0.1', port: ports[1], fetch: () => new Response('', { status: 401 }) }),
      Bun.serve({
        unix: join(paths.relay, 'control.sock'),
        fetch: () => Response.json({ ok: true, result: { devices: devices(), ...services.status } }),
      }),
    ];
  };
  const startDispatcher = () => {
    const program = readFileSync(paths.dispatcherBin, 'utf8');
    const known = Number(/^known=(\d+)$/m.exec(program)![1]);
    const does = /^store_does=(.+)$/m.exec(program)![1];
    const has = existsSync(storePath(home)) ? readStore(home) : { migrations: 0, rows: [] };
    if (has.migrations > known) return void (store = { state: 'unavailable', reason: 'store_ahead' });
    if (does === 'broken') return void (store = { state: 'unavailable', reason: 'migration_failed: fake' });
    if (has.migrations < known) writeStore(home, { ...has, migrations: known, appliedAt: new Date().toISOString() });
    if (does !== 'migrate-then-exit') store = { state: 'ready' };
  };
  const stop = (service: ServiceName) => {
    running.delete(service);
    if (service === 'dispatcher') return void (store = undefined);
    for (const server of servers.splice(0)) void server.stop(true);
    rmSync(join(paths.relay, 'control.sock'), { force: true });
  };
  const services: InstantServices = {
    running,
    starts: { server: 0, dispatcher: 0 },
    status: {},
    start: async (service) => {
      if (running.has(service)) return;
      services.starts[service]++;
      if (service === 'server') startServer();
      else startDispatcher();
      running.add(service);
    },
    stop: async (service) => stop(service),
    disable: async (service) => stop(service),
    loaded: (service) => running.has(service),
    stopAll: () => {
      stop('dispatcher');
      stop('server');
    },
  };
  return services;
}

/**
 * Names a folder in `work` for each host, 1, 2, …, and removes it after the test that asked for it: a file's hosts have
 * thousands of files together, and removing them all at the end takes over the hook's five seconds when the disk is busy.
 * Only where the tests of the file run one after another.
 */
export function hostFolders(work: string): () => string {
  let named = 0;
  let removed = 0;
  afterEach(() => {
    while (removed < named) rmSync(join(work, String(++removed)), { recursive: true, force: true });
  });
  return () => join(work, String(++named));
}

/** A home with `pkg` installed, for instantHost to copy: unpacking it for every case is most of the time they take. */
export function installedOnce(home: string, pkg: FakePackage): string {
  installFake(home, pkg);
  return home;
}

/** A copy of the home `installed` at `<root>/h`, with a database and a store, both services stopped. */
export async function instantHost(
  root: string,
  installed: string,
  databases: { db: FakeDatabase; store: FakeDatabase },
  options: TestContextOptions & { config?: Record<string, string> } = {},
) {
  const home = join(root, 'h');
  cpSync(installed, home, { recursive: true, verbatimSymlinks: true });
  const ports = await freePorts();
  writeTestConfig(home, ports, { 'service.health_seconds': '1', ...options.config });
  writeFileSync(
    join(home, 'dispatcher.toml'),
    `server_url = "http://127.0.0.1:${ports[0]}"\ntoken = "tok_a"\ndispatcher_id = "dsp_host"\n`,
    { mode: 0o600 },
  );
  writeDb(home, databases.db);
  writeStore(home, databases.store);
  return { ...instantContext(home, ports, options), home };
}

function instantContext(home: string, ports: number[], options: TestContextOptions) {
  const services = instantServices(home, ports);
  const made = testContext(home, { ...options, services });
  made.ctx.runtime = { ...testRuntime, dbTools: instantDbTools };
  // Nothing of the launchd stand-in's either: every change asks it several times whose jobs it has.
  made.ctx.launchctl = listedLaunchd().ctl;
  made.ctx.pollMs = 5;
  return { ...made, services };
}

export interface InstantOptions extends HostOptions {
  /** The database's tools are the packages' own programs, in processes: for what depends on which one is run, or on what it says. */
  ownDbTools?: boolean;
}

/** installedHost of host.ts, with a package A of the test's own, both services up unless it says otherwise. */
export async function instantInstalled(root: string, options: InstantOptions = {}) {
  const host = await setUp(root, { ...options, config: { 'service.health_seconds': '1', ...options.config } });
  const made = instantContext(host.home, host.ports, options);
  if (options.ownDbTools) made.ctx.runtime = testRuntime;
  await bringUp(made, options);
  return { ...made, ...host };
}
