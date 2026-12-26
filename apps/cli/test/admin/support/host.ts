// An installed host for the upgrade, rollback and recovery tests: package A installed under a fresh home,
// config.toml with free ports, a paired Dispatcher, a database, and both services running (the real
// service-run, the fake Server and Dispatcher), as after `vibench setup`. instant.ts has the same host without processes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig, settings } from '../../../src/admin/config.ts';
import { dispatcherOnline, serverHealthy, waitFor, type ServiceControl } from '../../../src/admin/services.ts';
import { testContext, type TestContextOptions } from './context.ts';
import {
  buildPackage,
  freePorts,
  installFake,
  writeDb,
  writeTestConfig,
  type FakeDatabase,
  type FakePackageOptions,
} from './fake-package.ts';

export interface HostOptions extends TestContextOptions {
  /** Package A, installed. */
  installed?: Partial<FakePackageOptions>;
  db?: FakeDatabase | null;
  config?: Record<string, string>;
  /** Start the two services (default true). */
  running?: boolean;
}

/** Package A installed at `<root>/h` and set up, with nothing running yet. */
export async function setUp(root: string, options: HostOptions) {
  const home = join(root, 'h');
  const packages = join(root, 'p');
  mkdirSync(packages, { recursive: true });
  const a = buildPackage(packages, { version: '0.16.0-local.202611130001', migrations: 2, ...options.installed });
  installFake(home, a);
  const ports = await freePorts();
  writeTestConfig(home, ports, options.config);
  writeFileSync(
    join(home, 'dispatcher.toml'),
    `server_url = "http://127.0.0.1:${ports[0]}"\ntoken = "tok_a"\ndispatcher_id = "dsp_host"\ndispatcher_name = "host"\nclaude_proxy = "none"\n`,
    { mode: 0o600 },
  );
  if (options.db !== null) writeDb(home, options.db ?? { migrations: 2, rows: ['a', 'b'] });
  /** Another package next to A. */
  const build = (more: Partial<FakePackageOptions> & { version: string }) =>
    buildPackage(packages, { migrations: 2, ...more });
  return { home, a, ports, build };
}

/** Both services, unless the test wants to do it itself. */
export async function bringUp(
  { ctx, services }: Pick<ReturnType<typeof testContext>, 'ctx'> & { services: ServiceControl },
  { running }: HostOptions,
): Promise<void> {
  if (running === false) return;
  await services.start('server');
  await services.start('dispatcher');
  if (!(await healthy(ctx))) throw new Error('the installed host did not come up');
}

/** `root` is a short folder of the test's own (the owner socket's path must stay under 104 bytes). */
export async function installedHost(root: string, options: HostOptions = {}) {
  const host = await setUp(root, options);
  const made = testContext(host.home, options);
  await bringUp(made, options);
  return { ...made, ...host };
}

/**
 * What `running` fails with. Not `expect(running).rejects`: on a promise that is still going, Bun runs the event loop once
 * more inside the matcher and loses what other tests' child processes had to tell meanwhile (apps/dispatcher/AGENTS.md).
 */
export async function failureOf(running: Promise<unknown>): Promise<Error> {
  const failure = await running.then(
    () => undefined,
    (error: Error) => error,
  );
  if (!failure) throw new Error('it did not fail');
  return failure;
}

/** Both services up: the Server healthy, the Dispatcher online. */
export async function healthy(ctx: ReturnType<typeof testContext>['ctx']): Promise<boolean> {
  const s = settings(readConfig(ctx.paths.config).config);
  return (await waitFor(() => serverHealthy(s), 5, 50)) && (await waitFor(() => dispatcherOnline(ctx), 5, 50));
}
