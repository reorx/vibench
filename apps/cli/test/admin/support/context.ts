// An AdminContext for tests: a temporary home, scripted answers, the fake packages' programs run through
// an interpreter, a fake launchctl, fixed facts about the Mac, and services that are real `service-run`
// processes (support/service-run-entry.ts) starting the fake Server and Dispatcher of the installed package,
// as launchd would start them: the upgrade's VIBENCH_MIGRATION_BACKUP=off, serverEnv, the health checks and which
// program is the Server (childCommand: the version's Node or its bin/vibench __server) all go through the real code.
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { AdminContext, Hooks, SystemFacts } from '../../../src/admin/context.ts';
import { adminPaths } from '../../../src/admin/home.ts';
import { scriptedIO } from '../../../src/admin/io.ts';
import { launchctl, type ServiceName } from '../../../src/admin/launchd.ts';
import { childCommand, resetRestart } from '../../../src/admin/launcher.ts';
import type { ServiceControl } from '../../../src/admin/services.ts';
import type { FileSignature } from '../../../src/admin/signature.ts';
import { NODE, testRuntime } from './fake-package.ts';

const ENTRY = join(import.meta.dirname, 'service-run-entry.ts');
const FAKE_TOOL = join(import.meta.dirname, 'fake-tool');

export interface ProcessServices extends ServiceControl {
  /** Stops whatever still runs (the end of a test). */
  stopAll(): Promise<void>;
  /** How many times each was started. */
  starts: Record<ServiceName, number>;
}

/** service-run in a process of its own per service, signalled like launchd would (SIGTERM). */
function processServices(home: string, osHome: string): ProcessServices {
  const running = new Map<ServiceName, Bun.Subprocess>();
  // childCommand's own choice, with the program run through its interpreter (a fake package's node/bin/node and
  // bin/* are scripts: running each new one directly would cost an XProtect scan).
  const command = (service: ServiceName) => {
    const [program, ...args] = childCommand(service, home);
    return program!.endsWith('/node/bin/node') ? [NODE, ...args] : ['/bin/sh', program!, ...args];
  };
  const stop = async (service: ServiceName) => {
    const child = running.get(service);
    running.delete(service);
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await child.exited;
  };
  const services: ProcessServices = {
    starts: { server: 0, dispatcher: 0 },
    start: async (service) => {
      const child = running.get(service);
      if (child && child.exitCode === null) return;
      services.starts[service]++;
      // As launchdServices.start: started by someone, not an automatic restart.
      resetRestart(home, service);
      running.set(
        service,
        Bun.spawn([process.execPath, ENTRY, JSON.stringify({ service, home, osHome, command: command(service) })], {
          env: { HOME: osHome, PATH: process.env.PATH!, TMPDIR: process.env.TMPDIR ?? '/tmp' },
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'ignore',
        }),
      );
    },
    stop,
    disable: stop,
    loaded: (service) => {
      const child = running.get(service);
      return Boolean(child && child.exitCode === null);
    },
    stopAll: async () => {
      await stop('dispatcher');
      await stop('server');
    },
  };
  return services;
}

/** VIBENCH_LAUNCHCTL and what fake-tool needs, under `dir`. */
export function fakeLaunchctlEnv(dir: string): Record<string, string> {
  const state = join(dir, 'launchctl-state');
  mkdirSync(state, { recursive: true });
  const bin = join(dir, 'launchctl');
  symlinkSync(FAKE_TOOL, bin);
  return { VIBENCH_LAUNCHCTL: bin, FAKE_TOOL_STATE: state, FAKE_TOOL_LOG: join(dir, 'launchctl.log') };
}

/** How the management commands ask for the macOS version (requireMacos). */
export const SW_VERS = '/usr/bin/sw_vers -productVersion';

/** What codesign says about every file unless a test says otherwise: a valid ad-hoc signature, as Bun leaves it. */
const AD_HOC: FileSignature = {
  signature: { identifier: 'vibench-55aa', authority: 'adhoc', teamId: null },
  unreadable: null,
  invalid: null,
};

/**
 * Fixed answers about the Mac: `outputs` and `runs` keyed by the command joined with spaces (`outputs` says macOS 15.0
 * unless it has its own answer); `signature` for codesign (ad-hoc for every file by default).
 */
export function fixedSystem(
  facts: Partial<{
    outputs: Record<string, string | null>;
    runs: Record<string, { code: number | null; stdout?: string }>;
    which: Record<string, string>;
    username: string;
    signature: (file: string) => FileSignature;
  }> = {},
): SystemFacts & { ran: string[] } {
  const ran: string[] = [];
  return {
    ran,
    signature: facts.signature ?? (() => AD_HOC),
    output: (command) => ({ [SW_VERS]: '15.0', ...facts.outputs })[command.join(' ')] ?? null,
    which: (name) => facts.which?.[name] ?? null,
    run: (command) => {
      ran.push(command.join(' '));
      const answer = facts.runs?.[command.join(' ')];
      return answer ? { code: answer.code, stdout: answer.stdout ?? '' } : { code: null, stdout: '' };
    },
    username: () => facts.username ?? 'someone',
    hostname: () => 'test-mac',
  };
}

export interface TestContextOptions {
  osHome?: string;
  answers?: string[];
  interactive?: boolean;
  env?: Record<string, string | undefined>;
  services?: ServiceControl;
  system?: SystemFacts;
  hooks?: Hooks;
  /** Where the fake launchctl keeps its state; a folder next to the home by default. */
  launchctlDir?: string;
}

export function testContext(home: string, options: TestContextOptions = {}) {
  const osHome = options.osHome ?? join(home, '..', 'user');
  mkdirSync(osHome, { recursive: true });
  const launchctlDir = options.launchctlDir ?? join(home, '..', `launchctl-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(launchctlDir, { recursive: true });
  const ctlEnv = fakeLaunchctlEnv(launchctlDir);
  const env = {
    HOME: osHome,
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    // In the test's own process, not in a job of the fake launchctl, which runs nothing (updater.test.ts has one that does).
    VIBENCH_UPGRADE_FOREGROUND: '1',
    ...ctlEnv,
    ...options.env,
  };
  const io = scriptedIO(options.answers, { interactive: options.interactive });
  const services = options.services ?? processServices(home, osHome);
  const ctx: AdminContext = {
    home,
    paths: adminPaths(home),
    osHome,
    env,
    io,
    runtime: testRuntime,
    services,
    launchctl: launchctl({ env, uid: 501 }),
    system: options.system ?? fixedSystem(),
    hooks: options.hooks,
    waits: { retries: [5], beforeStop: 0 },
  };
  return { ctx, io, services: services as ProcessServices, osHome, launchctlDir };
}
