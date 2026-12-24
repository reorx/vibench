// The installed host's two LaunchAgents (spec T7, 逻辑变动「launchd 任务」): directly or via Vibench.app, both run
// `<home>/bin/vibench service-run <server|dispatcher>`, which delays restarts, waits for what the
// service needs, cleans the environment, keeps the log and forwards stop signals to the child.
// VIBENCH_LAUNCHCTL replaces launchctl in tests.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { accountHome, realPath } from '@vibench/home';

export type ServiceName = 'server' | 'dispatcher';
export const SERVICES: readonly ServiceName[] = ['server', 'dispatcher'];

/** The Dispatcher keeps the label of `vibench-dispatcher service install` (sub-devices, docs). */
export const LABELS: Record<ServiceName, string> = {
  server: 'com.vibench.server',
  dispatcher: 'com.vibench.dispatcher',
};

/** Bundle identifier of the signed Vibench.app host wrapper. */
export const APP_BUNDLE_ID = 'dev.vibench.host';

/** Temporary LaunchAgent used by `vibench service use-app` to probe permissions under Vibench.app. */
export const PROBE_LABEL = 'com.vibench.permission-probe';

/**
 * Seconds launchd waits after SIGTERM before SIGKILL. The Dispatcher waits up to 5 s for the Server to
 * acknowledge its last events (Timing.shutdownAckMs) and then stops its claude process groups.
 */
const EXIT_TIMEOUT: Record<ServiceName, number> = { server: 30, dispatcher: 15 };

export interface PlistOptions {
  service: ServiceName;
  /** The Vibench home; passed on as VIBENCH_HOME only when it is not `<osHome>/.vibench`. */
  home: string;
  /** HOME. */
  osHome: string;
  /** The PATH of the terminal that ran setup: launchd's own PATH has no Homebrew, mise or ~/.local/bin. */
  path: string;
  /** For the probes: their own label, program and timeout. */
  label?: string;
  program?: string[];
  associatedBundle?: string;
  exitTimeOut?: number;
}

export function plistPath(osHome: string, label: string): string {
  return join(osHome, 'Library', 'LaunchAgents', `${label}.plist`);
}

export function plistContent(options: PlistOptions): string {
  const { service, home, osHome } = options;
  const log = join(home, 'logs', `launchd-${service}.log`);
  const env: Record<string, string> = { HOME: osHome, PATH: options.path };
  if (home !== join(osHome, '.vibench')) env.VIBENCH_HOME = home;
  // The ProcessType below, for the Dispatcher to know of (its agents/priority.ts).
  if (service === 'dispatcher') env.VIBENCH_PROCESS_TYPE = 'Interactive';
  const program = options.program ?? [join(home, 'bin', 'vibench'), 'service-run', service];
  const string = (value: string) => `<string>${xml(value)}</string>`;
  const entry = (key: string, value: string) => `\t<key>${xml(key)}</key>${value}`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    entry('Label', string(options.label ?? LABELS[service])),
    entry('ProgramArguments', `<array>${program.map(string).join('')}</array>`),
    ...(options.associatedBundle
      ? [entry('AssociatedBundleIdentifiers', `<array>${string(options.associatedBundle)}</array>`)]
      : []),
    entry('WorkingDirectory', string(home)),
    entry(
      'EnvironmentVariables',
      `<dict>${Object.entries(env)
        .map(([key, value]) => `<key>${xml(key)}</key>${string(value)}`)
        .join('')}</dict>`,
    ),
    // Without it launchd treats the whole tree as background work: priority 20 instead of an app's 31, timers
    // coalesced. The Dispatcher puts the commands Agents run back on 20.
    entry('ProcessType', string('Interactive')),
    entry('RunAtLoad', '<true/>'),
    entry('KeepAlive', '<true/>'),
    entry('ThrottleInterval', '<integer>10</integer>'),
    entry('ExitTimeOut', `<integer>${options.exitTimeOut ?? EXIT_TIMEOUT[service]}</integer>`),
    // The login keychain (claude's credentials) is there only in the graphical session.
    entry('LimitLoadToSessionType', string('Aqua')),
    // bootout and kickstart -k send SIGTERM to service-run alone; once it has exited launchd sends SIGTERM
    // (no SIGKILL) to what is left in its process group. claude runs in process groups of the Dispatcher's
    // own, which launchd never signals: the Dispatcher stops them (KI-33). Measured in P3a, see the session.
    entry('AbandonProcessGroup', '<false/>'),
    entry('StandardOutPath', string(log)),
    entry('StandardErrorPath', string(log)),
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** The updater (updater.ts): only there while it has an update to do. */
export const UPDATER_LABEL = 'com.vibench.updater';

/**
 * Its plist, which is not in ~/Library/LaunchAgents: launchd forgets it at logout. Runs once, and again right away when it
 * was killed (SuccessfulExit: it always ends with 0 by itself). What it starts goes with it.
 */
export function updaterPlistContent(options: {
  program: string[];
  home: string;
  env: Record<string, string>;
  log: string;
}): string {
  const string = (value: string) => `<string>${xml(value)}</string>`;
  const entry = (key: string, value: string) => `\t<key>${xml(key)}</key>${value}`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    entry('Label', string(UPDATER_LABEL)),
    entry('ProgramArguments', `<array>${options.program.map(string).join('')}</array>`),
    entry('WorkingDirectory', string(options.home)),
    entry(
      'EnvironmentVariables',
      `<dict>${Object.entries(options.env)
        .map(([key, value]) => `<key>${xml(key)}</key>${string(value)}`)
        .join('')}</dict>`,
    ),
    // As the services it waits for: launchd takes a job for background work that may wait otherwise.
    entry('ProcessType', string('Interactive')),
    entry('RunAtLoad', '<true/>'),
    entry('KeepAlive', '<dict><key>SuccessfulExit</key><false/></dict>'),
    entry('ThrottleInterval', '<integer>1</integer>'),
    entry('LimitLoadToSessionType', string('Aqua')),
    entry('AbandonProcessGroup', '<false/>'),
    entry('StandardOutPath', string(options.log)),
    entry('StandardErrorPath', string(options.log)),
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export interface ProbePlistOptions {
  home: string;
  osHome: string;
  path: string;
  program: [string, 'permission-probe'];
  associatedBundle: string;
  stdinPath: string;
  stdoutPath: string;
  stderrPath: string;
  label?: string;
  exitTimeOut?: number;
}

/**
 * One-shot LaunchAgent plist for `com.vibench.permission-probe`: no KeepAlive, runs once on RunAtLoad
 * with StandardInPath/StandardOutPath wired to private temporary files.
 */
export function probePlistContent(options: ProbePlistOptions): string {
  const { home, osHome } = options;
  const env: Record<string, string> = { HOME: osHome, PATH: options.path };
  if (home !== join(osHome, '.vibench')) env.VIBENCH_HOME = home;
  const string = (value: string) => `<string>${xml(value)}</string>`;
  const entry = (key: string, value: string) => `\t<key>${xml(key)}</key>${value}`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    entry('Label', string(options.label ?? PROBE_LABEL)),
    entry('ProgramArguments', `<array>${options.program.map(string).join('')}</array>`),
    entry('AssociatedBundleIdentifiers', `<array>${string(options.associatedBundle)}</array>`),
    entry('WorkingDirectory', string(home)),
    entry(
      'EnvironmentVariables',
      `<dict>${Object.entries(env)
        .map(([key, value]) => `<key>${xml(key)}</key>${string(value)}`)
        .join('')}</dict>`,
    ),
    entry('RunAtLoad', '<true/>'),
    entry('ExitTimeOut', `<integer>${options.exitTimeOut ?? 5}</integer>`),
    entry('LimitLoadToSessionType', string('Aqua')),
    entry('AbandonProcessGroup', '<false/>'),
    entry('StandardInPath', string(options.stdinPath)),
    entry('StandardOutPath', string(options.stdoutPath)),
    entry('StandardErrorPath', string(options.stderrPath)),
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** Writes the plist (0644, atomically); false when it already had this content. */
export function writePlist(path: string, content: string): boolean {
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return false;
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, content, { mode: 0o644 });
  chmodSync(temp, 0o644);
  renameSync(temp, path);
  return true;
}

export function removePlist(path: string): void {
  rmSync(path, { force: true });
}

export interface ServiceState {
  /** `running`, `not running`, … as launchctl print says it. */
  state: string;
  pid?: number;
  /** How many times launchd started it since it was loaded. */
  runs?: number;
  /** Undefined while it has never exited. */
  lastExitCode?: number;
  /** The plist launchd loaded it from. */
  path?: string;
  program?: string;
  args?: string[];
  osHome?: string;
  root?: string;
}

export interface Launchctl {
  /** Loads and starts (RunAtLoad) the job of this plist. Throws when launchctl fails, e.g. already loaded. */
  bootstrap(plist: string): void;
  /**
   * Asks launchd to stop and unload: SIGTERM to the job's process, SIGKILL after ExitTimeOut. Returns at once,
   * before the job has exited (measured); use stop() to wait. False when it was not loaded.
   */
  bootout(label: string): boolean;
  /** bootout, then waits until launchd no longer lists the job; `gone` false when `timeoutMs` ran out first. */
  stop(
    label: string,
    options?: { timeoutMs?: number; pollMs?: number },
  ): Promise<{ wasLoaded: boolean; gone: boolean }>;
  /** Undefined when not loaded. */
  print(label: string): ServiceState | undefined;
  /** Starts it now; `kill` stops the running instance first (restart). */
  kickstart(label: string, options?: { kill?: boolean }): void;
  /** Whether launchd may load it at login; kept by launchd across logins. */
  enable(label: string): void;
  disable(label: string): void;
  /** What launchd says it does not load at login; null when it could not tell. */
  printDisabled(): string | null;
}

export interface LaunchctlOptions {
  /** VIBENCH_LAUNCHCTL names a stand-in for /bin/launchctl; the whole env goes to it. */
  env?: Record<string, string | undefined>;
  /** HOME of the installation whose services these are; the env's by default. */
  osHome?: string;
  /** The gui/<uid> domain; this process's user by default. */
  uid?: number;
}

/** launchctl print's 113 and bootout's 3: there is no such job in the domain. */
const NOT_LOADED = [3, 113];

/**
 * The stand-in, else the real launchctl, which is only for an installation in the account's own home: launchd loads no
 * other's plists, and the labels are the same in every home. A host in a temporary one that has lost its stand-in on
 * the way to a child process would stop the services the person uses (it did, on 2026-12-24).
 */
export function launchctlProgram(options: Omit<LaunchctlOptions, 'uid'>, account = accountHome): string {
  const env = options.env ?? process.env;
  if (env.VIBENCH_LAUNCHCTL) return env.VIBENCH_LAUNCHCTL;
  const mine = options.osHome ?? env.HOME;
  const home = account();
  if (!mine || realPath(mine) !== realPath(home))
    throw new Error(
      `HOME（${mine || '没有设置'}）不是这个账号的主目录（${home}），不能管理这个账号的后台服务，什么都没有做`,
    );
  return '/bin/launchctl';
}

export function launchctl(options: LaunchctlOptions = {}): Launchctl {
  const env = options.env ?? process.env;
  let bin: string | undefined;
  const domain = `gui/${options.uid ?? process.getuid!()}`;
  const target = (label: string) => `${domain}/${label}`;
  const run = (args: string[]) => {
    bin ??= launchctlProgram(options);
    const result = Bun.spawnSync([bin, ...args], { env: env as Record<string, string>, stdin: 'ignore' });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  };
  const check = (args: string[]) => {
    const result = run(args);
    if (result.code !== 0)
      throw new Error(`launchctl ${args.join(' ')} 失败（${result.code}）：${(result.stderr || result.stdout).trim()}`);
    return result;
  };
  const bootout = (label: string) => {
    const result = run(['bootout', target(label)]);
    if (result.code === 0) return true;
    if (NOT_LOADED.includes(result.code)) return false;
    throw new Error(`launchctl bootout ${target(label)} 失败（${result.code}）：${result.stderr.trim()}`);
  };
  const print = (label: string) => {
    const result = run(['print', target(label)]);
    if (NOT_LOADED.includes(result.code)) return undefined;
    if (result.code !== 0)
      throw new Error(`launchctl print ${target(label)} 失败（${result.code}）：${result.stderr.trim()}`);
    return parsePrint(result.stdout);
  };
  return {
    bootstrap: (plist) => void check(['bootstrap', domain, plist]),
    bootout,
    print,
    stop: async (label, wait = {}) => {
      const wasLoaded = bootout(label);
      const deadline = Date.now() + (wait.timeoutMs ?? 20_000);
      while (print(label)) {
        if (Date.now() >= deadline) return { wasLoaded, gone: false };
        await Bun.sleep(wait.pollMs ?? 200);
      }
      return { wasLoaded, gone: true };
    },
    kickstart: (label, kick = {}) => void check(['kickstart', ...(kick.kill ? ['-k'] : []), target(label)]),
    enable: (label) => void check(['enable', target(label)]),
    disable: (label) => void check(['disable', target(label)]),
    printDisabled: () => {
      const result = run(['print-disabled', domain]);
      return result.code === 0 ? result.stdout.trim() : null;
    },
  };
}

/** The top-level `key = value` lines of launchctl print (one tab deep). */
export function parsePrint(text: string): ServiceState {
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^\t([a-z][a-z ]*?) = (.*)$/.exec(line);
    if (match && !fields.has(match[1]!)) fields.set(match[1]!, match[2]!);
  }
  const integer = (key: string) => {
    const match = /^-?\d+/.exec(fields.get(key) ?? '');
    return match ? Number(match[0]) : undefined;
  };
  // Only the explicit job environment, never inherited variables or unrelated secrets.
  const block = (name: string) => new RegExp('^\\t' + name + ' = \\{\\n((?:\\t\\t.*\\n)*)\\t\\}$', 'm').exec(text)?.[1];
  const environment = block('environment') ?? '';
  const args = block('arguments')
    ?.slice(0, -1)
    .split('\n')
    .map((line) => line.slice(2));
  return {
    ...(fields.has('program') && { program: fields.get('program'), args }),
    ...(environment && {
      osHome: /^\t\tHOME => (.*)$/m.exec(environment)?.[1],
      root: /^\t\tVIBENCH_HOME => (.*)$/m.exec(environment)?.[1],
    }),
    state: fields.get('state') ?? 'unknown',
    pid: integer('pid'),
    runs: integer('runs'),
    lastExitCode: integer('last exit code'),
    path: fields.get('path'),
  };
}

/** Escape text for a launchd plist. */
function xml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
