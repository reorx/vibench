// `vibench service-run <server|dispatcher>`: what each LaunchAgent runs (spec T7, 逻辑变动 service-run).
// It backs off restarts, waits for
// what the service needs (the Server's health, the Claude proxy), start the child with an environment
// built from a whitelist, write its output with timestamps into a rotated log, and pass stop signals to
// the child alone (process-compose's parent_only, KI-33). It stays the parent so the log keeps rotating.
import { CLI } from '../display-command.ts';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { constants } from 'node:os';
import { join } from 'node:path';
import { readConfig, readDispatcherToml, serverEnv, settings } from './config.ts';
import { adminPaths, installedHome, type HomeSources } from './home.ts';
import { SERVICES, type ServiceName } from './launchd.ts';
import { readBuild, readRelease } from './manifest.ts';
import { ownerSocket } from './owner.ts';
import { nameState, portlessRoutes, type RunResult } from './portless.ts';
import { readMarker } from './state.ts';
import { ChangeWatch, type Recovery, type Start } from './underway.ts';

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  /** Resolves early when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done, { once: true });
    }),
};

/** What service-run asks of the outside world; tests replace them. */
export interface Probes {
  /** GET http://127.0.0.1:<port>/healthz answered 2xx. */
  health(port: number, timeoutMs: number): Promise<boolean>;
  /** A TCP connection to host:port opened. */
  port(host: string, port: number, timeoutMs: number): Promise<boolean>;
  /**
   * portless (found on env.PATH) with `args` in `env`, killed after `timeoutMs` (code null then); null when
   * there is no portless on PATH.
   */
  portless(args: string[], env: Record<string, string | undefined>, timeoutMs: number): Promise<RunResult | null>;
}

export interface ServiceRunOptions {
  service: ServiceName;
  /** An installed Vibench home. */
  home: string;
  /** HOME, to tell whether the home is the default one (VIBENCH_HOME for the Dispatcher). */
  osHome: string;
  /** service-run's own environment: launchd gives HOME, PATH (setup's snapshot), VIBENCH_HOME and its own. */
  hostEnv: Record<string, string | undefined>;
  clock?: Clock;
  probes?: Probes;
  /** For an upgrade or a rollback that was cut short (recovery.ts). */
  recovery: Recovery;
  /** Replaces the child's command (tests); childCommand() otherwise. */
  command?: string[];
  /** 10 MB and 3 older files (spec 数据变动 1). */
  logLimits?: { maxBytes: number; backups: number };
  /** After a stop signal, how long the child has before service-run kills it; STOP_GRACE_MS by default. */
  stopGraceMs?: number;
}

/** The last start of a service, `run/boot/<service>.json`, in the shape of live's run/boot.json plus what service-run waited for. */
export interface BootRecord {
  startedAt: string;
  finishedAt: string | null;
  /** null while starting. */
  ok: boolean | null;
  message: string;
  pid?: number;
  delaySeconds: number;
  autoRestarts: number;
  healthWaitSeconds: number;
  proxyWaitSeconds: number;
  warnings: string[];
}

const STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const;
type StopSignal = (typeof STOP_SIGNALS)[number];
const DEFAULT_LOG_LIMITS = { maxBytes: 10 * 1024 * 1024, backups: 3 };
/**
 * Three seconds less than the plist's ExitTimeOut (30, 15). At ExitTimeOut launchd SIGKILLs service-run and
 * only sends SIGTERM to what is left in its process group (measured, private archive: 2026-11-13-ri-p3-admin1.md):
 * a child that ignores it would live on beside the one the next service-run starts. So service-run kills it first.
 */
const STOP_GRACE_MS: Record<ServiceName, number> = { server: 27_000, dispatcher: 12_000 };
const PROBE_TIMEOUT_MS = 2000;
/** After the child exits, how long its output may still be draining (a grandchild may hold the pipe). */
const DRAIN_MS = 1000;

/**
 * Runs one service until its child exits; resolves to the exit code service-run should exit with: the
 * child's, 128 + the signal when a signal killed it, 1 when it could not be started, 0 when a stop
 * arrived before it started. The only place in this file that handles errors.
 */
export async function serviceRun(options: ServiceRunOptions): Promise<number> {
  const { service, home } = options;
  const clock = options.clock ?? realClock;
  const probes = options.probes ?? defaultProbes();
  const paths = adminPaths(home);
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const log = new RotatingLog(join(paths.logs, `${service}.log`), options.logLimits ?? DEFAULT_LOG_LIMITS);
  const stamp = () => new Date(clock.now()).toISOString();
  const say = (message: string) => log.write(`${stamp()} vibench: ${message}\n`);
  const record: BootRecord = {
    startedAt: stamp(),
    finishedAt: null,
    ok: null,
    message: 'starting',
    delaySeconds: 0,
    autoRestarts: 0,
    healthWaitSeconds: 0,
    proxyWaitSeconds: 0,
    warnings: [],
  };
  const abort = new AbortController();
  let stopping: StopSignal | undefined;
  let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const graceMs = options.stopGraceMs ?? STOP_GRACE_MS[service];
  const ended = new AbortController();
  const onSignal = (signal: StopSignal) => {
    stopping = signal;
    if (!child) return abort.abort();
    say(`收到 ${signal}，转给子进程 ${child.pid}`);
    endChild(signal);
  };
  const endChild = (signal: StopSignal) => {
    child?.kill(signal);
    killTimer ??= setTimeout(() => {
      say(`子进程 ${graceMs / 1000} 秒内没有退出，发 SIGKILL`);
      child?.kill('SIGKILL');
    }, graceMs);
  };
  const handlers = STOP_SIGNALS.map((signal) => [signal, () => onSignal(signal)] as const);
  for (const [signal, handler] of handlers) process.on(signal, handler);
  const finish = (ok: boolean, message: string) => {
    Object.assign(record, { ok, message, finishedAt: stamp() });
    writeBoot(paths.boot, service, record);
  };
  const stoppedEarly = () => {
    say(`启动前收到 ${stopping}，没有启动子进程`);
    finish(false, `启动前收到 ${stopping}，没有启动子进程`);
    resetRestart(home, service);
    return 0;
  };
  try {
    writeBoot(paths.boot, service, record);
    const restart = await restartDelay(join(paths.restart, service), clock, abort.signal, (delay, streak) =>
      say(`重启退避：上次启动不到一分钟（连续 ${streak} 次），等 ${delay} 秒再启动`),
    );
    Object.assign(record, { delaySeconds: restart.delaySeconds, autoRestarts: restart.autoRestarts });
    if (restart.warning) warn(record, say, restart.warning);
    if (abort.signal.aborted) return stoppedEarly();
    const watch = new ChangeWatch({ service, paths, recovery: options.recovery, clock, say });
    const start = await watch.settle(abort.signal);
    if (abort.signal.aborted) return stoppedEarly();
    if (start === 'after failure') {
      const problem = options.recovery.problem(service);
      if (problem) throw new Error(problem);
      say(`上次的升级或回滚中断后没能退回（${readMarker(paths)?.recovery?.reason}），用现在的版本照常启动`);
    }
    const step = { ...options, paths, clock, probes, signal: abort.signal, record, say, start };
    const env = service === 'server' ? await prepareServer(step) : await prepareDispatcher(step);
    if (abort.signal.aborted) return stoppedEarly();
    const command = options.command ?? childCommand(service, home);
    say(`启动：${command.join(' ')}`);
    child = Bun.spawn(command, { cwd: home, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    record.pid = child.pid;
    finish(true, 'started');
    const holding =
      start === 'held' && service === 'server'
        ? watch.whileHeld(ended.signal).catch((error: Error) => error.message)
        : Promise.resolve(undefined);
    const restarted = holding.then((why) => {
      if (why === undefined || ended.signal.aborted) return;
      say(why);
      endChild('SIGTERM');
    });
    const code = await superviseChild(child, (line) => log.write(`${stamp()} ${line}\n`));
    ended.abort();
    await restarted;
    clearTimeout(killTimer);
    say(`子进程退出，退出码 ${code}`);
    // A stop someone asked for (launchctl bootout or kickstart -k, logout) is not a crash: no back-off next time.
    if (stopping) resetRestart(home, service);
    return code;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    say(message);
    finish(false, message);
    return 1;
  } finally {
    clearTimeout(killTimer);
    for (const [signal, handler] of handlers) process.off(signal, handler);
    log.close();
  }
}

/** What the preparation of a child needs from serviceRun. */
interface Step extends ServiceRunOptions {
  paths: ReturnType<typeof adminPaths>;
  clock: Clock;
  probes: Probes;
  signal: AbortSignal;
  record: BootRecord;
  say: (message: string) => void;
  start: Start;
}

/** The Server's environment from config.toml and the manifests; its Portless name registered first. */
async function prepareServer(step: Step): Promise<Record<string, string>> {
  const { paths, say } = step;
  const { config, warnings } = readConfig(paths.config);
  for (const warning of warnings) say(warning);
  const s = settings(config);
  const values = serverEnv(config, readRelease(paths.release), readBuild(paths.build), step.home);
  values.VIBENCH_KEEP_VERSIONS = String(s.service.keepVersions);
  values.VIBENCH_KEEP_SNAPSHOTS = String(s.service.keepSnapshots);
  // What the Server has an update started with, and only that (updater.md P1, P8).
  values.VIBENCH_INSTALL_ROOT = step.home;
  // A host in a temporary HOME: its updater must not go to the real launchd either.
  if (step.hostEnv.VIBENCH_LAUNCHCTL) values.VIBENCH_LAUNCHCTL = step.hostEnv.VIBENCH_LAUNCHCTL;
  if (step.start === 'held') Object.assign(values, heldEnv(paths));
  if (s.portless.name) say(`portless: ${await registerPortless(step, s.portless.name, s.server.webPort)}`);
  return childEnv('server', step.hostEnv, { server: values });
}

/**
 * Until the upgrade is confirmed, which is when its marker goes, the Server lets this Mac's Dispatcher in and nobody
 * else (transaction.md T5). An upgrade with a snapshot of its own needs no copy from the Server's migrations.
 */
function heldEnv(paths: Step['paths']): Record<string, string> {
  const id = readDispatcherToml(paths.dispatcherToml)?.dispatcher_id;
  return {
    VIBENCH_HELD_BY: paths.upgrade,
    ...(typeof id === 'string' && { VIBENCH_LOCAL_DISPATCHER_ID: id }),
    ...(readMarker(paths)?.snapshot && { VIBENCH_MIGRATION_BACKUP: 'off' }),
  };
}

/** `portless list` and `portless alias` share this much time; the Server never waits longer. */
const PORTLESS_TIMEOUT_MS = 3000;

/**
 * `portless alias <name> <port>` unless another port holds the name (S7): Portless would take it over without a
 * word. When the routes cannot be read nothing is registered either; http://127.0.0.1:<port> still works.
 * What happened, for the log.
 */
async function registerPortless(step: Step, name: string, port: number): Promise<string> {
  const deadline = step.clock.now() + PORTLESS_TIMEOUT_MS;
  const run = (args: string[], env: Record<string, string> = {}) =>
    step.probes.portless(args, { ...step.hostEnv, ...env }, Math.max(0, deadline - step.clock.now()));
  const listed = await portlessRoutes(run);
  if ('missing' in listed) return 'not installed';
  if ('problem' in listed) return `查不了已有的路由（${listed.problem}），没有登记；Server 照常启动`;
  const state = nameState(listed.routes, name, port);
  if (state.kind === 'taken')
    return `${name}.localhost 已经指向 localhost:${state.port}，没有覆盖；换名字用 ${CLI} config set portless.name <名字>`;
  if (state.kind === 'ours') return `${name}.localhost 已经指向 localhost:${port}`;
  const alias = await run(['alias', name, String(port)]);
  if (!alias) return 'not installed';
  const output = (alias.stdout.trim() + (alias.stderr ?? '').trim()).trim();
  if (alias.code === null) return `超时（${PORTLESS_TIMEOUT_MS / 1000} 秒），没有等它；Server 照常启动`;
  return alias.code === 0 ? output : `失败（退出码 ${alias.code}）：${output}；Server 照常启动`;
}

/**
 * The Dispatcher's environment, after waiting for the Server's /healthz (process-compose's depends_on
 * process_healthy) and for the Claude proxy when dispatcher.toml names one. Neither wait stops the start.
 */
async function prepareDispatcher(step: Step): Promise<Record<string, string>> {
  const { paths, clock, probes, signal, record, say } = step;
  const { config, warnings } = readConfig(paths.config);
  for (const warning of warnings) say(warning);
  const s = settings(config);
  const health = await waitUntil(() => probes.health(s.server.port, PROBE_TIMEOUT_MS), s.service.healthSeconds, clock, signal);
  record.healthWaitSeconds = health.waitedSeconds;
  if (!health.ok && !signal.aborted)
    warn(
      record,
      say,
      `等 Server 的 http://127.0.0.1:${s.server.port}/healthz ${health.waitedSeconds} 秒没有通过，照常启动 Dispatcher（它会自己重连）`,
    );
  const dispatcher = readDispatcherToml(paths.dispatcherToml);
  const proxy = proxyTarget(dispatcher);
  if (proxy && !signal.aborted) {
    const wait = await waitUntil(() => probes.port(proxy.host, proxy.port, PROBE_TIMEOUT_MS), s.service.proxyWaitSeconds, clock, signal);
    record.proxyWaitSeconds = wait.waitedSeconds;
    if (!wait.ok && !signal.aborted)
      warn(record, say, `等 Claude 代理 ${proxy.host}:${proxy.port} ${wait.waitedSeconds} 秒没有连上，照常启动 Dispatcher；请检查代理是否在运行`);
  }
  const env = childEnv('dispatcher', step.hostEnv, { agentEnv: s.agentEnv, home: step.home, osHome: step.osHome });
  const url = dispatcher?.server_url;
  const token = dispatcher?.token;
  if (
    s.server.claudeApiLocal &&
    typeof token === 'string' &&
    token &&
    typeof url === 'string' &&
    directDispatcherUrl(url, s.server.port)
  ) {
    env.VIBENCH_DISPATCHER_OWNER_SOCKET = ownerSocket(paths.relay);
  }
  return env;
}

/** Only setup's direct address selects this installation's owner socket. */
export function directDispatcherUrl(value: string, port: number): boolean {
  const url = URL.parse(value);
  return (
    !!url &&
    (url.protocol === 'http:' || url.protocol === 'ws:') &&
    url.hostname === '127.0.0.1' &&
    Number(url.port || 80) === port &&
    (url.pathname === '/' || url.pathname === '/dispatcher/ws') &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}

/** Logs the child's output line by line (stderr marked ERR) until it exits; its exit code as a shell gives it. */
async function superviseChild(child: Bun.Subprocess<'ignore', 'pipe', 'pipe'>, line: (text: string) => void): Promise<number> {
  const drained = Promise.all([pump(child.stdout, line), pump(child.stderr, (text) => line(`ERR ${text}`))]);
  await child.exited;
  await drainWithin(drained, DRAIN_MS);
  return exitCode(child);
}

/** `vibench service-run <server|dispatcher>`: the installed home of this binary, then serviceRun. */
export async function serviceRunCommand(
  args: string[],
  sources: HomeSources,
  recovery: (home: string) => Recovery,
): Promise<number> {
  const service = args[0];
  if (args.length !== 1 || !SERVICES.includes(service as ServiceName))
    throw new Error('用法：vibench service-run server|dispatcher（由 launchd 运行，不用手动运行）');
  const home = installedHome(sources);
  const hostEnv = { ...sources.env };
  return serviceRun({
    service: service as ServiceName,
    home,
    osHome: sources.osHome,
    hostEnv,
    recovery: recovery(home),
  });
}

/**
 * The Server is the current version's own: its bin/vibench `__server` (kb/plans/2026-12-07-runtime-layering/server-on-bun.md
 * B6 C), or, for a version that still carries node/, its Node running its bundled server/main.mjs. The Dispatcher is
 * the one installed in bin/.
 */
export function childCommand(service: ServiceName, home: string): string[] {
  const paths = adminPaths(home);
  if (service === 'dispatcher') return [paths.dispatcherBin, '--config', paths.dispatcherToml];
  return existsSync(join(paths.current, 'node'))
    ? [join(paths.current, 'node', 'bin', 'node'), join(paths.current, 'server', 'main.mjs')]
    : [join(paths.current, 'bin', 'vibench'), '__server'];
}

const SERVER_ENV = ['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG'];
const DISPATCHER_ENV = [
  ...['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TMPDIR', 'LANG', 'SSH_AUTH_SOCK'],
  // From its plist (launchd.ts).
  'VIBENCH_PROCESS_TYPE',
];

/**
 * The child's environment, from a whitelist rather than a blacklist: nothing of whoever ran service-run
 * gets through (no other VIBENCH_*, CLAUDE*, NODE_*, npm_*, PC_*). The Server gets serverEnv(); the Dispatcher
 * agent_env (it passes them on to the Agents) and VIBENCH_HOME when the home is not ~/.vibench.
 */
export function childEnv(
  service: ServiceName,
  host: Record<string, string | undefined>,
  extra: { server?: Record<string, string>; agentEnv?: Record<string, string>; home?: string; osHome?: string },
): Record<string, string> {
  const allowed = service === 'server' ? SERVER_ENV : DISPATCHER_ENV;
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(host))
    if (value !== undefined && (allowed.includes(name) || name.startsWith('LC_'))) env[name] = value;
  if (service === 'server') {
    if (host.VIBENCH_PERF_SAMPLER === 'off') env.VIBENCH_PERF_SAMPLER = 'off';
    return { ...env, ...extra.server };
  }
  Object.assign(env, extra.agentEnv);
  if (extra.home && extra.osHome && extra.home !== join(extra.osHome, '.vibench')) env.VIBENCH_HOME = extra.home;
  return env;
}

/** dispatcher.toml's claude_proxy as host and port; undefined when there is none or it is `none`. */
export function proxyTarget(
  dispatcher: Record<string, unknown> | undefined,
): { host: string; port: number } | undefined {
  const value = dispatcher?.claude_proxy;
  if (typeof value !== 'string' || value === 'none' || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return {
    host: url.hostname.replace(/^\[(.*)\]$/, '$1'),
    port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
  };
}

export const STABLE_SECONDS = 60;

export interface RestartState {
  /** Seconds since the epoch, like the shell script's `date +%s`. */
  lastStart: number;
  streak: number;
  autoRestarts: number;
  lastAutoRestart: number;
}

/**
 * The shell script's rule: any earlier start counts as an automatic restart; one less than 60 s after
 * the previous start adds to the streak and waits 5·2^(streak-1) s, at most 300; otherwise the streak
 * is back to 0 and there is no wait.
 */
export function nextRestart(
  previous: RestartState | undefined,
  now: number,
): { delay: number; streak: number; autoRestarts: number } {
  if (!previous) return { delay: 0, streak: 0, autoRestarts: 0 };
  const autoRestarts = previous.autoRestarts + 1;
  if (now - previous.lastStart >= STABLE_SECONDS) return { delay: 0, streak: 0, autoRestarts };
  // Saturate before exponentiation, as the script does.
  const streak = Math.min(previous.streak + 1, 7);
  return { delay: Math.min(5 * 2 ** (streak - 1), 300), streak, autoRestarts };
}

/**
 * Reads `run/restart/<service>`, waits the back-off (cut short by `signal`), records this start. A
 * damaged record counts as none, with a warning, instead of keeping the service down.
 */
export async function restartDelay(
  file: string,
  clock: Clock,
  signal?: AbortSignal,
  onDelay?: (delay: number, streak: number) => void,
): Promise<{ delaySeconds: number; autoRestarts: number; warning?: string }> {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const previous = text === undefined ? undefined : parseRestartState(text);
  const plan = nextRestart(previous, Math.floor(clock.now() / 1000));
  if (plan.delay > 0) {
    onDelay?.(plan.delay, plan.streak);
    await clock.sleep(plan.delay * 1000, signal);
  }
  const now = Math.floor(clock.now() / 1000);
  const state: RestartState = {
    lastStart: now,
    streak: plan.streak,
    autoRestarts: plan.autoRestarts,
    lastAutoRestart: plan.autoRestarts > 0 ? now : 0,
  };
  writeAtomic(file, formatRestartState(state));
  const warning = text !== undefined && !previous ? `重启记录 ${file} 读不懂，按第一次启动处理` : undefined;
  return { delaySeconds: plan.delay, autoRestarts: plan.autoRestarts, ...(warning && { warning }) };
}

/** A start asked for by someone (`service start|restart`, a stop signal) clears the back-off. */
export function resetRestart(home: string, service: ServiceName): void {
  rmSync(join(adminPaths(home).restart, service), { force: true });
}

export function parseRestartState(text: string, allowPartial = false): RestartState | undefined {
  const values = new Map<string, number>();
  for (const line of text.split('\n').filter(Boolean)) {
    const match = /^([a-z_]+)=(\d+)$/.exec(line);
    if (!match) return undefined;
    values.set(match[1]!, Number(match[2]));
  }
  const get = (key: string) => values.get(key);
  if (!allowPartial && get('last_start') === undefined) return undefined;
  return {
    lastStart: get('last_start') ?? 0,
    streak: get('streak') ?? 0,
    autoRestarts: get('auto_restarts') ?? 0,
    lastAutoRestart: get('last_auto_restart') ?? 0,
  };
}

function formatRestartState(state: RestartState): string {
  return `last_start=${state.lastStart}\nstreak=${state.streak}\nauto_restarts=${state.autoRestarts}\nlast_auto_restart=${state.lastAutoRestart}\n`;
}

/** Checks until true or `seconds` have passed (one check at least); `waitedSeconds` by the clock. */
async function waitUntil(
  check: () => Promise<boolean>,
  seconds: number,
  clock: Clock,
  signal: AbortSignal,
): Promise<{ ok: boolean; waitedSeconds: number }> {
  const started = clock.now();
  const deadline = started + seconds * 1000;
  const waited = () => Math.round((clock.now() - started) / 100) / 10;
  while (!signal.aborted) {
    if (await check()) return { ok: true, waitedSeconds: waited() };
    const remaining = deadline - clock.now();
    if (remaining <= 0) break;
    await clock.sleep(Math.min(1000, remaining), signal);
  }
  return { ok: false, waitedSeconds: waited() };
}

export function defaultProbes(): Probes {
  return {
    // node:http, not fetch: Bun's fetch goes through HTTP(S)_PROXY even for 127.0.0.1 (apps/cli/AGENTS.md).
    health: (port, timeoutMs) =>
      new Promise((resolve) => {
        const req = request({ host: '127.0.0.1', port, path: '/healthz', timeout: timeoutMs }, (res) => {
          res.resume();
          resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300);
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(false));
        req.end();
      }),
    port: (host, port, timeoutMs) =>
      new Promise((resolve) => {
        const socket = connect({ host, port, timeout: timeoutMs });
        const done = (ok: boolean) => {
          socket.destroy();
          resolve(ok);
        };
        socket.on('connect', () => done(true));
        socket.on('timeout', () => done(false));
        socket.on('error', () => done(false));
      }),
    portless: async (args, env, timeoutMs) => {
      const bin = Bun.which('portless', { PATH: env.PATH ?? '' });
      if (!bin) return null;
      const proc = Bun.spawn([bin, ...args], {
        env: env as Record<string, string>,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const stdout = new Response(proc.stdout).text();
      const stderr = new Response(proc.stderr).text();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), timeoutMs)));
      const outcome = await Promise.race([proc.exited, timedOut]);
      clearTimeout(timer);
      if (outcome === 'timeout') {
        proc.kill();
        return { code: null, stdout: '', stderr: '' };
      }
      return { code: outcome, stdout: await stdout, stderr: await stderr };
    },
  };
}

/**
 * A log file that is rotated by size: `<file>` is current, `<file>.1` … `<file>.<backups>` older.
 * Written with writeSync, so nothing is lost when service-run exits right after.
 */
export class RotatingLog {
  private fd: number;
  private size: number;
  constructor(
    private readonly file: string,
    private readonly limits: { maxBytes: number; backups: number },
  ) {
    this.fd = this.open();
    this.size = fstatSync(this.fd).size;
  }

  write(text: string): void {
    const bytes = Buffer.from(text);
    if (this.size > 0 && this.size + bytes.length > this.limits.maxBytes) this.rotate();
    writeSync(this.fd, bytes);
    this.size += bytes.length;
  }

  close(): void {
    closeSync(this.fd);
  }

  private open(): number {
    const fd = openSync(this.file, 'a', 0o600);
    chmodSync(this.file, 0o600);
    return fd;
  }

  private rotate(): void {
    closeSync(this.fd);
    for (let i = this.limits.backups - 1; i >= 1; i--)
      if (existsSync(`${this.file}.${i}`)) renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`);
    if (this.limits.backups > 0) renameSync(this.file, `${this.file}.1`);
    else rmSync(this.file, { force: true });
    this.fd = this.open();
    this.size = 0;
  }
}

/** Splits a stream into lines; a last line without a newline is still a line. */
async function pump(stream: ReadableStream<Uint8Array>, line: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = rest.indexOf('\n')) >= 0) {
      line(rest.slice(0, end));
      rest = rest.slice(end + 1);
    }
  }
  rest += decoder.decode();
  if (rest) line(rest);
}

async function drainWithin(drained: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([drained, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

function exitCode(child: Bun.Subprocess): number {
  if (child.signalCode) return 128 + (constants.signals[child.signalCode as keyof typeof constants.signals] ?? 0);
  return child.exitCode ?? 1;
}

function warn(record: BootRecord, say: (message: string) => void, message: string): void {
  record.warnings.push(message);
  say(message);
}

function writeBoot(dir: string, service: ServiceName, record: BootRecord): void {
  writeAtomic(join(dir, `${service}.json`), JSON.stringify(record, null, 2) + '\n');
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, file);
}
