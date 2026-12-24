// An installed host whose services and db-tools run inside the test, for the tests that go through every place an
// upgrade can be cut short: with processes, as in host.ts, each case takes seconds. The fake packages are the same, and
// so is what their programs do (support/package/): the Server migrates the database to its number of migrations, the
// Dispatcher its store; the ports and the owner socket are real, so upgrade.ts asks them as it always does.
// interrupt.test.ts runs one of its cases on both kinds of host.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminPaths } from '../../../src/admin/home.ts';
import type { ServiceName } from '../../../src/admin/launchd.ts';
import type { DbTools } from '../../../src/admin/node-admin.ts';
import type { ServiceControl } from '../../../src/admin/services.ts';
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

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as FakeDatabase;
const migrationsOf = (dir: string) => readdirSync(join(dir, 'server', 'drizzle')).length;

/** support/package/db-tools.mjs, in this process. */
function instantDbTools(): DbTools {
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
    migrateCheck: (_copy, folder) => ({ applied: [], migrations: readdirSync(folder).length, migrationsDir: folder }),
  };
}

export interface InstantServices extends ServiceControl {
  running: Set<ServiceName>;
  /** What the Server's server_status says besides the devices. */
  status: Record<string, unknown>;
  stopAll(): void;
}

function instantServices(home: string, ports: number[]): InstantServices {
  const paths = adminPaths(home);
  const running = new Set<ServiceName>();
  let servers: Array<ReturnType<typeof Bun.serve>> = [];
  let store: { state: string; reason?: string } | undefined;
  const save = (path: string, value: FakeDatabase) => {
    writeFileSync(`${path}.pending`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${path}.pending`, path);
  };
  const startServer = () => {
    const db = existsSync(paths.database) ? read(paths.database) : { migrations: 0, rows: [] };
    save(paths.database, { ...db, migrations: Math.max(db.migrations, migrationsOf(paths.current)) });
    const { start } = JSON.parse(readFileSync(join(paths.current, 'server', 'behaviour.json'), 'utf8'));
    if (start !== 'ok') return;
    mkdirSync(paths.relay, { recursive: true });
    const devices = () => [
      { id: 'dsp_host', online: running.has('dispatcher'), loopback: true, ...(store && { sessionsStore: store }) },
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
    const known = Number(/^known=(\d+)$/m.exec(readFileSync(paths.dispatcherBin, 'utf8'))![1]);
    const has = existsSync(storePath(home)) ? readStore(home) : { migrations: 0, rows: [] };
    if (has.migrations > known) store = { state: 'unavailable', reason: 'store_ahead' };
    else {
      if (has.migrations < known) writeStore(home, { ...has, migrations: known, appliedAt: new Date().toISOString() });
      store = { state: 'ready' };
    }
  };
  const stop = (service: ServiceName) => {
    running.delete(service);
    if (service === 'dispatcher') return void (store = undefined);
    for (const server of servers.splice(0)) void server.stop(true);
    rmSync(join(paths.relay, 'control.sock'), { force: true });
  };
  const services: InstantServices = {
    running,
    status: {},
    start: async (service) => {
      if (running.has(service)) return;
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
  const services = instantServices(home, ports);
  const made = testContext(home, { ...options, services });
  made.ctx.runtime = { ...testRuntime, dbTools: instantDbTools };
  made.ctx.pollMs = 5;
  return { ...made, services, home };
}
