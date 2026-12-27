// What needs the database runs in a version's own programs (spec T4, T5), never in this process. db-tools
// snapshots, counts and test-migrates a database: a package with node/ runs server/cli/db-tools.mjs on it,
// one without (kb/plans/2026-12-07-runtime-layering/server-on-bun.md「升级的过渡」) runs its own
// `bin/vibench __db-tools` with the same arguments and output. The Server's other scripts (relay, set-user,
// session-stop, …) are the current version's: its `bin/vibench __server-cli <script>`, or its Node for a version
// that still carries node/; they get the Server's environment from config.toml (serverEnv), the same one
// service-run gives the Server. The Node branches stay while a version that can be rolled back to has node/.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig, serverEnv } from './config.ts';
import type { AdminContext } from './context.ts';
import { childEnv } from './launcher.ts';
import { readBuild, readRelease } from './manifest.ts';

/** How a version's programs are started. Tests run fake packages' scripts through an interpreter (XProtect). */
export interface Runtime {
  /** The command that is the version's Node. */
  node(versionDir: string): string[];
  /** The command that runs the executable at `path`. */
  binary(path: string): string[];
  /** Instead of a version's own db-tools: tests that go through hundreds of them. */
  dbTools?(versionDir: string): DbTools;
}

export const realRuntime: Runtime = {
  node: (versionDir) => [join(versionDir, 'node', 'bin', 'node')],
  binary: (path) => [path],
};

export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

interface NodeRun {
  args?: string[];
  env?: Record<string, string>;
  /** Written to its standard input, which is closed after. */
  input?: string;
  /** Its output goes straight to the terminal (the user reads it: a pairing link, a QR code). */
  inherit?: boolean;
  timeoutMs?: number;
}

/** What running a version's program needs; service-run has no more (recovery.ts). */
type Host = Pick<AdminContext, 'home' | 'osHome' | 'env' | 'runtime'>;

/** Runs `<versionDir>/server/cli/<script>.mjs` on the version's Node, in the home. */
function runNodeScript(ctx: Host, versionDir: string, script: string, options: NodeRun = {}): Ran {
  const command = [
    ...ctx.runtime.node(versionDir),
    join(versionDir, 'server', 'cli', `${script}.mjs`),
    ...(options.args ?? []),
  ];
  return runInHome(ctx, command, options);
}

/** Runs one of a version's programs in the home; `options.args` are already in `command`. */
function runInHome(ctx: Host, command: string[], options: NodeRun): Ran {
  const result = Bun.spawnSync(command, {
    cwd: ctx.home,
    env: options.env ?? plainEnv(ctx),
    stdin: options.input !== undefined ? Buffer.from(options.input) : options.inherit ? 'inherit' : 'ignore',
    stdout: options.inherit ? 'inherit' : 'pipe',
    stderr: options.inherit ? 'inherit' : 'pipe',
    timeout: options.timeoutMs,
  });
  return {
    code: result.exitCode ?? (result.signalCode ? 128 : 1),
    stdout: options.inherit ? '' : (result.stdout?.toString() ?? ''),
    stderr: options.inherit ? '' : (result.stderr?.toString() ?? ''),
  };
}

/** The Server's environment for its scripts: what service-run gives the Server, from the current version. */
function scriptEnv(ctx: AdminContext): Record<string, string> {
  const { paths } = ctx;
  const { config } = readConfig(paths.config);
  const values = serverEnv(config, readRelease(paths.release), readBuild(paths.build), ctx.home);
  return childEnv('server', ctx.env, { server: values });
}

/** HOME, PATH and TMPDIR only: db-tools needs nothing else. */
function plainEnv(ctx: Host): Record<string, string> {
  return {
    HOME: ctx.osHome,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    TMPDIR: ctx.env.TMPDIR ?? '/tmp',
  };
}

/** The last line of a script's output as JSON (db-tools prints one line); throws with its error. */
function lastJson(ran: Ran, what: string): Record<string, unknown> {
  if (ran.code !== 0) {
    const line = ran.stderr.trim().split('\n').at(-1) ?? '';
    let message = line;
    try {
      message = (JSON.parse(line) as { message?: string }).message ?? line;
    } catch {}
    throw new Error(`${what}失败（退出码 ${ran.code}）：${message || ran.stdout.trim()}`);
  }
  return JSON.parse(ran.stdout.trim().split('\n').at(-1) ?? '{}') as Record<string, unknown>;
}

/**
 * A Server script of the current version (ops.ts): `bin/vibench __server-cli <script>`, or server/cli/<script>.mjs
 * on its Node while it carries one.
 */
function runServerScript(ctx: AdminContext, script: string, options: NodeRun = {}): Ran {
  const versionDir = ctx.paths.current;
  if (existsSync(join(versionDir, 'node'))) return runNodeScript(ctx, versionDir, script, options);
  const program = ctx.runtime.binary(join(versionDir, 'bin', 'vibench'));
  return runInHome(ctx, [...program, '__server-cli', script, ...(options.args ?? [])], options);
}

/** apps/server/src/relay/state.ts RelayStatus. */
export interface RelayStatus {
  relayUrl: string | null;
  hostId: string | null;
  membership: 'unjoined' | 'joined' | 'revoked';
  enabled: boolean;
  connection: 'stopped' | 'connecting' | 'connected' | 'error';
  devices: number;
  lastError: string | null;
  observedAt: string;
  stale: boolean;
}

/** A Server script of the current version. */
export function serverScript(
  ctx: AdminContext,
  script: string,
  args: string[],
  options: { input?: string; timeoutMs?: number } = {},
): Ran {
  return runServerScript(ctx, script, { args, env: scriptEnv(ctx), ...options });
}

/** The message of a failed script: its JSON error line ({error, message}) or its last line. */
export function scriptFailure(ran: Ran): string {
  const line = (ran.stderr.trim() || ran.stdout.trim()).split('\n').at(-1) ?? '';
  try {
    const parsed = JSON.parse(line) as { error?: string; message?: string };
    return parsed.message ?? parsed.error ?? line;
  } catch {
    return line || `退出码 ${ran.code}`;
  }
}

/** relay.mjs status; a reason instead when it cannot tell in `timeoutMs`. */
export function relayStatus(ctx: AdminContext, timeoutMs = 1500): RelayStatus | { error: string } {
  try {
    const ran = serverScript(ctx, 'relay', ['status'], { timeoutMs });
    if (ran.code !== 0) return { error: scriptFailure(ran) };
    return JSON.parse(ran.stdout) as RelayStatus;
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** db-tools of a version, as that version runs it: on its Node while it carries one, else by its bin/vibench. */
function runDbTools(ctx: Host, versionDir: string, args: string[]): Ran {
  const options = { args, timeoutMs: 600_000 };
  if (existsSync(join(versionDir, 'node'))) return runNodeScript(ctx, versionDir, 'db-tools', options);
  const program = ctx.runtime.binary(join(versionDir, 'bin', 'vibench'));
  return runInHome(ctx, [...program, '__db-tools', ...args], options);
}

/** The database tools of a version (apps/server/src/cli/db-tools.ts). */
export interface DbTools {
  /** VACUUM INTO `<dir>/vibench.sqlite`, integrity checked before and after. */
  snapshot(database: string, dir: string): { path: string; migrations: number; bytes: number };
  /** How many migrations the database has had. */
  migrations(database: string): number;
  /** The same of a Dispatcher's device store, and when the last one ran; 0 without a store. */
  deviceMigrations(store: string): { migrations: number; lastAppliedAt: string | null };
  /** Ends an Agent's sessions in a device store nobody has open. */
  endDeviceSessions(store: string, agent: string): { ended: number };
  /** The folders of a device's Projects, the deleted ones too: a database from before may have them still. */
  projectPaths(database: string, deviceId: string): { paths: string[] };
  /** Migrates the copy at `copy` with the migrations in `migrations` (a package's server/drizzle). */
  migrateCheck(copy: string, migrations: string): { applied: string[]; migrations: number; migrationsDir: string };
}

export function dbTools(ctx: Host, versionDir: string): DbTools {
  if (ctx.runtime.dbTools) return ctx.runtime.dbTools(versionDir);
  const run = <T>(args: string[], what: string) => lastJson(runDbTools(ctx, versionDir, args), what) as T;
  return {
    snapshot: (database, dir) => run(['snapshot', database, dir], '给库做快照'),
    migrations: (database) => run<{ migrations: number }>(['migrations', database], '读库的迁移条数').migrations,
    deviceMigrations: (store) => run(['device-migrations', store], '读会话数据的迁移条数'),
    endDeviceSessions: (store, agent) => run(['end-device-sessions', store, agent], '结束会话'),
    projectPaths: (database, deviceId) => run(['project-paths', database, deviceId], '读项目的目录'),
    migrateCheck: (copy, migrations) =>
      run(['migrate-check', copy, '--migrations', migrations], '在库的拷贝上演练新版本的迁移'),
  };
}
