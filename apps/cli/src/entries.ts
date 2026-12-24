// The Server's programs inside bin/vibench (kb/plans/2026-12-07-runtime-layering/server-on-bun.md B6 C: the Server and
// the command line are one binary, the Dispatcher its own). main.ts sends the hidden entries here after refusing them
// in a session; each runs a module of apps/server as its own process did, with process.argv shifted so that the
// module sees the arguments after its name:
//
//   __server                      the Server (src/main.ts): what service-run starts
//   __db-tools <command> …        src/cli/db-tools.ts, any version's (node-admin.ts, install.sh)
//   __server-cli <script> …       the current version's src/cli/<script>.ts (ops.ts; smoke for deploy/release)
//   __service-plist <service>     not the Server's: what launchd is to be told about this version's service, printed
//                                 for the version that starts it (admin/services.ts)
//   __update <verb> …             the updater: what the Server starts and launchd runs (admin/update-entry.ts)
//
// Every import() names its module literally, so that `bun build --compile` bundles them; they load only here, so the
// read commands do not evaluate them. Each is written `'<module>' as string`: Bun bundles it all the same, while tsc
// does not follow it into apps/server, whose source is checked against its own types (Node's) by its own tsconfig,
// not again against this package's (Bun's). But for __update nothing here resolves the Vibench home or reads config.toml: each program
// gets what it works on from its arguments and environment (an upgrade runs a new package's copy from
// versions/.incoming-<pid>, private archive: 2026-12-07-rl-p4-bridge.md「__db-tools 约定」).
import { homedir } from 'node:os';
import { macosRefusal } from '@vibench/home';
import { CliError } from './client.ts';
import { COMPILED } from './version.ts';

/**
 * Set only by the build: `--define VIBENCH_TEST_BREAK=null` for every package, `"server-start"` for the one
 * `pnpm release build --test-break server-start` makes (package.json build, build:test-break). The bundler folds the
 * check below away when it is null, so a real package has none of it; from source it is not defined at all.
 */
declare const VIBENCH_TEST_BREAK: string | null | undefined;

/** The Server scripts available in the installed binary. */
export const SERVER_SCRIPTS = [
  'relay',
  'direct',
  'set-user',
  'session-stop',
  'verification-remove',
  'dev-to-live',
  'smoke',
] as const;

const USAGE = `用法：vibench __server-cli <${SERVER_SCRIPTS.join('|')}> [参数…]`;

/** Drops the entry's own words from process.argv: the module reads its arguments from process.argv.slice(2). */
function shift(count: number): string[] {
  process.argv.splice(2, count);
  return process.argv.slice(2);
}

/**
 * Below the oldest macOS, the rehearsal of an upgrade fails with the reason, as db-tools reports a failure: it is the
 * one program of this package that the installed version's `vibench upgrade` runs before it stops anything, and
 * versions up to 1.2.5 do not look at macOS themselves. sw_vers comes from PATH, the system's folders in an upgrade.
 */
function refuseOldMacos(): void {
  const said = Bun.spawnSync(['sw_vers', '-productVersion'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' });
  const message = macosRefusal(said.exitCode === 0 ? said.stdout.toString() : null);
  if (!message) return;
  process.stderr.write(`${JSON.stringify({ error: 'macos_unsupported', message })}\n`);
  process.exit(1);
}

/** The PATH, HOME and VIBENCH_HOME of its environment are the ones to write into it. */
async function printServicePlist(args: string[]): Promise<void> {
  const { SERVICES } = await import('./admin/launchd.ts');
  const { servicePlist } = await import('./admin/services.ts');
  const service = SERVICES.find((name) => name === args[0]);
  const { HOME: osHome, PATH: path, VIBENCH_HOME: home } = process.env;
  if (!service || args.length !== 1 || !osHome || !path || !home)
    throw new CliError('用法：HOME=… PATH=… VIBENCH_HOME=… vibench __service-plist server|dispatcher', 2);
  process.stdout.write(servicePlist({ service, home, osHome, path }));
}

async function runUpdate(args: string[]): Promise<void> {
  const { keepAwake, updateEntry } = await import('./admin/update-entry.ts');
  if (args[0] === 'run') keepAwake();
  const { env, execPath } = process;
  await updateEntry(args, { env, osHome: homedir(), execPath, compiled: COMPILED });
}

export async function runEntry(argv: string[]): Promise<void> {
  const [entry, script] = argv;
  if (entry === '__server') {
    if (typeof VIBENCH_TEST_BREAK !== 'undefined' && VIBENCH_TEST_BREAK === 'server-start') {
      process.stderr.write(
        'vibench test-break server-start: this package was built not to start (build.json testOnly)\n',
      );
      process.exit(1);
    }
    shift(1);
    await import('@vibench/server/src/main.ts' as string);
    return;
  }
  if (entry === '__db-tools') {
    if (script === 'migrate-check' && process.platform === 'darwin') refuseOldMacos();
    shift(1);
    await import('@vibench/server/src/cli/db-tools.ts' as string);
    return;
  }
  if (entry === '__service-plist') return printServicePlist(argv.slice(1));
  if (entry === '__update') return runUpdate(argv.slice(1));
  if (!SERVER_SCRIPTS.includes(script as (typeof SERVER_SCRIPTS)[number])) throw new CliError(USAGE, 2);
  const args = shift(2);
  switch (script as (typeof SERVER_SCRIPTS)[number]) {
    case 'relay':
      await import('@vibench/server/src/cli/relay.ts' as string);
      return;
    case 'direct':
      await import('@vibench/server/src/cli/direct.ts' as string);
      return;
    case 'set-user':
      await import('@vibench/server/src/cli/set-user.ts' as string);
      return;
    case 'session-stop':
      await import('@vibench/server/src/cli/session-stop.ts' as string);
      return;
    case 'smoke':
      await import('@vibench/server/src/cli/smoke.ts' as string);
      return;
    // These two run themselves only as the main module (import.meta.main), which they are not here.
    case 'verification-remove': {
      const { verificationRemove } = (await import('@vibench/server/src/cli/verification-remove.ts' as string)) as {
        verificationRemove(args: string[]): Promise<number>;
      };
      process.exitCode = await verificationRemove(args);
      return;
    }
    case 'dev-to-live': {
      const { devToLive } = (await import('@vibench/server/src/cli/dev-to-live.ts' as string)) as {
        devToLive(args: string[]): number;
      };
      process.exitCode = devToLive(args);
      return;
    }
  }
}
