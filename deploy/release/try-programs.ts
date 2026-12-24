// Running the two programs for a device, on a machine of its platform; those for an Intel Mac also by Rosetta. No
// platform but the host's own holds a release up: programs that do not run are left out, and the version goes out
// without them. GitHub tries each platform on a machine of its own (device-release.ts), and the Intel ones before they
// are packed (ci/intel.ts); a build here with `--devices local` can only try the Intel ones. `verify` runs the packed
// ones again and only says what came of it.
// Nothing is installed: they run in a throwaway folder, with no server to reach. Node built-ins only.
import { execFile, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  constants,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as after } from 'node:timers/promises';
import { devicePrograms, type DevicePlatform, type DeviceProgram } from './devices.ts';
import { listFiles } from './manifest.ts';
import { signDevices } from './sign.ts';

export const INTEL = 'darwin-x64' satisfies DevicePlatform;
const DEFAULT_ARCH = '/usr/bin/arch';
/** The Dispatcher's log line for it (apps/dispatcher/src/session-store.ts). */
const OPENED = 'device store opened';
/** What the programs say their version is while they are tried: they have none before they are packed. */
const LABEL = '0.0.0-tried';

export type Tried = { result: 'passed' } | { result: 'failed' | 'not run'; reason: string };

/** The environment a package's programs run in here: like a launchd job's, no mise, pnpm, Bun or Node on the PATH. */
export function plainEnv(): Record<string, string> {
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: process.env.HOME ?? '/',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
  };
}

interface Installed {
  /** As in devices.json: <platform>/<program>. */
  path: string;
  file: string;
}

/** Copies both programs, which are where `from` says, into `dir` the way a device has them, with their version. */
function install(
  platform: DevicePlatform,
  from: (each: DeviceProgram) => string,
  version: string,
  dir: string,
): Installed[] {
  return devicePrograms([platform]).map((each) => {
    const file = join(dir, each.path);
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(from(each), file, constants.COPYFILE_FICLONE);
    chmodSync(file, 0o755);
    writeFileSync(`${file}.version`, `${version}\n`);
    return { path: each.path, file };
  });
}

/**
 * What comes before a program of `platform` to run it here; undefined on a machine that cannot. A stand-in for `arch`
 * runs the programs of every platform.
 */
function launcher(platform: DevicePlatform, arch?: string): string[] | undefined {
  if (platform !== INTEL && !arch) return platform === `${process.platform}-${process.arch}` ? [] : undefined;
  const command = [arch ?? DEFAULT_ARCH, '-x86_64'];
  return spawnSync(command[0], [command[1], '/usr/bin/true']).status === 0 ? command : undefined;
}
const notHere = (platform: DevicePlatform): Tried => ({
  result: 'not run',
  reason:
    platform === INTEL
      ? 'this Mac has neither an Intel processor nor Rosetta'
      : `this machine is not ${platform}: ${process.platform}-${process.arch}`,
});

/** Rejects unless the program says `version`. */
function sayVersion(launch: string[], { path, file }: Installed, version: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const [command, ...args] = [...launch, file, '--version'];
    execFile(
      command,
      args,
      { encoding: 'utf8', env: plainEnv(), timeout: 180_000 },
      (error, stdout, stderr) => {
        if (!error && stdout.trim() === version) return resolve();
        const status = error ? (error.code ?? error.signal) : 0;
        reject(new Error(`${path} --version: ${status} ${stdout.trim()} ${stderr.trim()}`));
      },
    );
  });
}

/** Starts the Dispatcher until it has opened its database, and stops it as launchd would. */
async function startDispatcher(launch: string[], program: string, home: string): Promise<void> {
  mkdirSync(home);
  const [command, ...args] = [...launch, program];
  const child = spawn(command, args, {
    env: {
      ...plainEnv(),
      HOME: home,
      VIBENCH_HOME: join(home, '.vibench'),
      VIBENCH_SERVER_URL: 'ws://127.0.0.1:9/dispatcher/ws',
      VIBENCH_DISPATCHER_TOKEN: 'none',
      VIBENCH_DISPATCHER_ID: 'dsp_tried',
      VIBENCH_DISPATCHER_NAME: 'Tried',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  const opened = new Promise<string>((resolve) => {
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        log += chunk;
        if (log.includes(OPENED)) resolve('opened');
      });
  });
  const ended = new Promise<string>((resolve) => {
    child.on('error', (error) => resolve(error.message));
    child.on('close', (code, signal) => resolve(`exit ${code ?? signal}`));
  });
  const within = (seconds: number) => after(seconds * 1000, `nothing in ${seconds} seconds`, { ref: false });
  const fail = (what: string): never => {
    child.kill('SIGKILL');
    throw new Error(`the Dispatcher ${what}\n${log.trim().split('\n').slice(-20).join('\n')}`);
  };
  const started = await Promise.race([opened, ended, within(60)]);
  if (started !== 'opened') fail(`did not open its database: ${started}`);
  if (!listFiles(home).some((path) => basename(path) === 'sessions.sqlite')) fail('left no database');
  child.kill('SIGTERM');
  const stopped = await Promise.race([ended, within(30)]);
  if (stopped !== 'exit 0') fail(`did not stop when told: ${stopped}`);
}

/**
 * Waits for all of them, as each is a program that runs, and says what is wrong with the first that failed. Side by
 * side: the first time, Rosetta translates a whole program, which takes some 20 seconds for one and for both.
 */
async function outcome(runs: Promise<void>[]): Promise<Tried> {
  const failed = (await Promise.allSettled(runs)).find((each) => each.status === 'rejected');
  return failed ? { result: 'failed', reason: String(failed.reason?.message ?? failed.reason) } : { result: 'passed' };
}

export interface TryOptions {
  /** /usr/bin/arch, and codesign; tests give stand-ins. */
  arch?: string;
  codesign?: string;
  /** Called with how the Dispatcher is started when all is well, before it is removed. */
  then?: (dispatcher: string[]) => void;
}

/**
 * Tries the programs for `platform` in `compiled`, the device programs as the compile stage left them: both say their
 * version, and the Dispatcher starts far enough to open its database. The Mac ones are signed ad-hoc for it, by what
 * signs them for a package.
 */
export async function tryPrograms(
  compiled: string,
  platform: DevicePlatform,
  options: TryOptions = {},
): Promise<Tried> {
  const { codesign } = options;
  const launch = launcher(platform, options.arch);
  if (!launch) return notHere(platform);
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-tried-')));
  try {
    const bin = join(scratch, 'bin');
    const programs = install(platform, (each) => join(compiled, each.path), LABEL, bin);
    signDevices(bin, [platform], undefined, null, { codesign });
    const dispatcher = programs.find(({ file }) => basename(file) === 'vibench-dispatcher')!;
    const tried = await outcome(
      programs.map(async (each) => {
        await sayVersion(launch, each, LABEL);
        if (each === dispatcher) await startDispatcher(launch, each.file, join(scratch, 'home'));
      }),
    );
    if (tried.result === 'passed') options.then?.([...launch, dispatcher.file]);
    return tried;
  } catch (error) {
    // Not to be copied or signed is no better than not to run.
    return { result: 'failed', reason: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Both programs for an Intel Mac of a finished package, which are where `from` says, say its `version`. `scratch` is
 * thrown away.
 */
export async function runPacked(
  from: (each: DeviceProgram) => string,
  version: string,
  scratch: string,
  arch?: string,
): Promise<Tried> {
  const launch = launcher(INTEL, arch);
  if (!launch) return notHere(INTEL);
  return outcome(install(INTEL, from, version, scratch).map((each) => sayVersion(launch, each, version)));
}

/** A reason in one line, for a table, a warning and a step's output. */
export const inOneLine = (text: string) => {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > 400 ? line.slice(0, 400) + '…' : line;
};
