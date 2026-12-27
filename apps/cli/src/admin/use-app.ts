// `vibench service use-app [--undo]` (onboarding phase 1 step 5): switch the host's Dispatcher between
// the legacy CLI identity (`bin/vibench service-run dispatcher`) and `Vibench.app` (`dev.vibench.host`).
// Old permissions come from a fresh `permission_check` on the running local Dispatcher via the Server
// owner socket; new permissions come from a one-shot LaunchAgent (`com.vibench.permission-probe`)
// running `Vibench.app/Contents/MacOS/Vibench permission-probe` via stdin/stdout JSON.
// Protected Claude/Codex config locations are discovered with the same symlink-boundary rules as
// `apps/dispatcher/src/privacy.ts` and verified separately from system TCC permissions.
import { CLI } from '../display-command.ts';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import {
  permissionCheckResult,
  permissionId,
  permissionProbeInput,
  permissionRequestResult,
  permissionStatus,
  type PermissionCheck,
  type PermissionId,
  type PermissionProbeInput,
  type PermissionRequest,
  type PermissionResult,
} from '@vibench/protocol';
import { installApp } from './app.ts';
import { readConfig, settings } from './config.ts';
import type { AdminContext } from './context.ts';
import type { AdminPaths } from './home.ts';
import { confirm } from './io.ts';
import {
  APP_BUNDLE_ID,
  LABELS,
  PROBE_LABEL,
  plistContent,
  plistPath,
  probePlistContent,
  removePlist,
  writePlist,
  type Launchctl,
  type ServiceState,
} from './launchd.ts';
import { permissionCheck, type PermissionReport } from './owner.ts';
import { parseBuild } from './package.ts';
import {
  dispatcherConfigured,
  dispatcherOnline,
  logOf,
  pathSnapshot,
  plistPathValue,
  plistProgramArguments,
} from './services.ts';
import type { FileSignature } from './signature.ts';

export interface UseAppClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface AppProbeClient {
  check(): Promise<PermissionCheck>;
  request(input: PermissionRequest): Promise<{ outcome: PermissionResult['outcome']; timedOut: boolean }>;
}

export type ConfigAccess = 'ok' | 'pending' | 'denied' | 'missing' | 'failed';

export interface ProtectedLocation {
  path: string;
  label: string;
}

export interface ProtectedConfigTarget {
  agent: 'claude' | 'codex';
  entry: string;
  target: string;
  location: ProtectedLocation;
}

export interface UseAppDeps {
  clock?: UseAppClock;
  checkRunning?: () => Promise<{ report: PermissionReport; sessions: { working: number; waiting: number } }>;
  isDispatcherOnline?: () => Promise<boolean>;
  appProbe?: AppProbeClient;
  probeConfigAccess?: (target: string) => Promise<ConfigAccess>;
}

export interface UseAppOptions {
  undo?: boolean;
  deps?: UseAppDeps;
}

type IdentityMode = 'app' | 'cli';
type ObservedIdentity = IdentityMode | 'other' | 'unknown';
type PermissionStatus = PermissionCheck['items'][number]['status'];

interface PermissionGap {
  id: PermissionId;
  oldStatus: PermissionStatus;
  newStatus: PermissionStatus;
  reason: 'missing_on_app' | 'old_unknown' | 'config_needs_fda';
}

interface ConfigEvaluation {
  targets: ProtectedConfigTarget[];
  probed: Map<string, ConfigAccess>;
  blockedReason: 'missing_fda' | 'unreadable' | null;
  unreadable: Array<{ target: ProtectedConfigTarget; access: ConfigAccess }>;
}

interface DiffEvaluation {
  gaps: PermissionGap[];
  unknownIds: PermissionId[];
  config: ConfigEvaluation;
  canSwitch: boolean;
}

const DEFAULT_CLOCK: UseAppClock = {
  now: () => Date.now(),
  sleep: (ms) => Bun.sleep(ms),
};

const PROBE_FIRST_LINE_TIMEOUT_MS = 7_000;
const PROBE_REQUEST_WAIT_MS = 120_000;
const PROBE_CLEANUP_WAIT_MS = 5_000;
const CONFIG_PROBE_TIMEOUT_MS = 3_000;

// Mirrors apps/dispatcher/src/privacy.ts PROBE_SCRIPT: never reads file contents, only checks readability.
const CONFIG_PROBE_SCRIPT = 'if [ -d "$1" ]; then exec /bin/ls -- "$1"; else exec /usr/bin/head -c 1 -- "$1"; fi';

const CORE_CHECKABLE_IDS = new Set<PermissionId>(['full_disk_access', 'accessibility', 'screen_recording']);

const PERMISSION_LABELS: Record<PermissionId, string> = {
  full_disk_access: '完全磁盘访问',
  accessibility: '辅助功能',
  screen_recording: '屏幕录制',
  automation_system_events: '控制其他 App（System Events）',
  automation_finder: '控制其他 App（访达）',
  local_network: '本地网络',
  developer_tools: '开发者工具',
};

const STATUS_LABELS: Record<PermissionStatus, string> = {
  granted: '已允许',
  denied: '已拒绝',
  not_determined: '未授权',
  unknown: '无法自动查询',
};

let probeSeq = 0;

// ---- Protected config location discovery (same rules as apps/dispatcher/src/privacy.ts) ----

function realPathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function protectedLocations(osHome: string): ProtectedLocation[] {
  const home = realPathOrSelf(osHome);
  return [
    { path: join(home, 'Library', 'Mobile Documents'), label: 'iCloud Drive' },
    { path: join(home, 'Library', 'CloudStorage'), label: 'cloud storage' },
    { path: join(home, 'Desktop'), label: 'Desktop' },
    { path: join(home, 'Documents'), label: 'Documents' },
    { path: join(home, 'Downloads'), label: 'Downloads' },
    { path: '/Volumes', label: 'volumes' },
  ];
}

export function agentConfigEntries(
  agent: 'claude' | 'codex',
  osHome: string,
  env: Record<string, string | undefined>,
): string[] {
  if (agent === 'codex') {
    const dir = env.CODEX_HOME ?? join(osHome, '.codex');
    return [join(dir, 'config.toml'), join(dir, 'AGENTS.md')];
  }
  const configured = env.CLAUDE_CONFIG_DIR;
  const dir = configured ?? join(osHome, '.claude');
  const names = ['settings.json', 'CLAUDE.md', 'agents', 'commands', 'hooks', 'skills', 'plugins', 'projects'];
  return [
    ...names.map((name) => join(dir, name)),
    configured ? join(dir, '.claude.json') : join(osHome, '.claude.json'),
  ];
}

function locationOf(path: string, locations: ProtectedLocation[]): ProtectedLocation | undefined {
  return locations.find((location) => path === location.path || path.startsWith(location.path + sep));
}

function lookOutsideProtected(path: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function reachProtected(
  entry: string,
  locations: ProtectedLocation[],
): { entry: string; target: string; location: ProtectedLocation } | undefined {
  let rest = resolve(entry).split(sep).filter(Boolean);
  let current: string = sep;
  for (let hops = 0; ; ) {
    const location = locationOf(current, locations);
    if (location) return { entry, target: join(current, ...rest), location };
    const [name, ...tail] = rest;
    if (name === undefined) return undefined;
    const next = join(current, name);
    if (!locationOf(next, locations)) {
      const stat = lookOutsideProtected(next);
      if (!stat) return undefined;
      if (stat.isSymbolicLink()) {
        if (++hops > 40) return undefined;
        rest = [...resolve(current, readlinkSync(next)).split(sep).filter(Boolean), ...tail];
        current = sep;
        continue;
      }
    }
    current = next;
    rest = tail;
  }
}

export function discoverProtectedConfigTargets(
  osHome: string,
  env: Record<string, string | undefined>,
): ProtectedConfigTarget[] {
  const locations = protectedLocations(osHome);
  const found = new Map<string, ProtectedConfigTarget>();
  for (const agent of ['claude', 'codex'] as const) {
    for (const entry of agentConfigEntries(agent, osHome, env)) {
      const reached = reachProtected(entry, locations);
      if (reached && !found.has(reached.target)) {
        found.set(reached.target, { agent, ...reached });
      }
    }
  }
  return [...found.values()];
}

export async function defaultProbeConfigAccess(target: string): Promise<ConfigAccess> {
  const child = Bun.spawn(['/bin/sh', '-c', CONFIG_PROBE_SCRIPT, 'vibench-probe', target], {
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'pending'>((settle) => {
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      settle('pending');
    }, CONFIG_PROBE_TIMEOUT_MS);
  });
  const answered = Promise.all([new Response(child.stderr).text(), child.exited]).then(([stderr, code]): ConfigAccess => {
    if (code === 0) return 'ok';
    if (stderr.includes('Operation not permitted')) return 'denied';
    if (stderr.includes('No such file or directory')) return 'missing';
    return 'failed';
  });
  const access = await Promise.race([answered, late]);
  clearTimeout(timer);
  return access;
}

// ---- Identity helpers & signature verification ----

function samePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  return realPathOrSelf(resolve(a)) === realPathOrSelf(resolve(b));
}

function holderIdentity(holder: PermissionCheck['holder'], paths: AdminPaths): ObservedIdentity {
  if (!holder.path) return 'unknown';
  if (holder.bundleId === APP_BUNDLE_ID && samePath(holder.path, paths.app)) return 'app';
  if (holder.bundleId === null && samePath(holder.path, join(paths.bin, 'vibench'))) return 'cli';
  return 'other';
}

function plistIdentity(args: string[] | undefined, paths: AdminPaths): ObservedIdentity {
  if (!args || args.length === 0) return 'unknown';
  const appExe = join(paths.app, 'Contents/MacOS/Vibench');
  const cliExe = join(paths.bin, 'vibench');
  if (args.length === 2 && samePath(args[0]!, appExe) && args[1] === 'dispatcher') return 'app';
  if (args.length === 3 && samePath(args[0]!, cliExe) && args[1] === 'service-run' && args[2] === 'dispatcher')
    return 'cli';
  return 'other';
}

function verifyAppSignature(
  appPath: string,
  appSig: FileSignature,
  declared: { identity: string; teamId: string } | null,
  cliSig: FileSignature,
): void {
  if (!appSig.signature || appSig.invalid) {
    throw new Error(
      `${appPath} 签名校验不过（codesign：${appSig.invalid ?? appSig.unreadable ?? '没有读到'}），未切换，原服务和 plist 保持不变。`,
    );
  }
  const actual = appSig.signature;
  const matchesDeclared = declared
    ? actual.authority !== 'adhoc' && actual.teamId === declared.teamId && actual.identifier === APP_BUNDLE_ID
    : actual.authority === 'adhoc';
  if (!matchesDeclared) {
    throw new Error(
      `${appPath} 签名与当前安装包声明不符（实际标识 ${actual.identifier || '无'}，团队 ${actual.teamId ?? 'ad-hoc'}），未切换，原服务和 plist 保持不变。`,
    );
  }
  const cliTeam = cliSig.signature && cliSig.signature.authority !== 'adhoc' ? cliSig.signature.teamId : null;
  if (cliTeam && (actual.authority === 'adhoc' || actual.teamId !== cliTeam || actual.identifier !== APP_BUNDLE_ID)) {
    throw new Error(
      `${appPath} 签名团队（${actual.teamId ?? 'ad-hoc'}）或标识（${actual.identifier || '无'}）与现有 CLI 团队（${cliTeam}）不一致，未切换，原服务和 plist 保持不变。`,
    );
  }
}

function ensureAppInstalledAndVerified(ctx: AdminContext): void {
  const source = join(ctx.paths.current, 'app/Vibench.app');
  if (!existsSync(source)) {
    throw new Error(`当前安装的版本不含 Vibench.app（找不到 ${source}），请先升级到包含 App 的版本。原服务和 plist 保持不变。`);
  }
  const declared = parseBuild(readFileSync(ctx.paths.build, 'utf8'), ctx.paths.build).signing;
  const cliSig = ctx.system.signature(join(ctx.paths.bin, 'vibench'));
  verifyAppSignature(source, ctx.system.signature(source), declared, cliSig);
  // Install or keep unchanged without stopping any service.
  installApp(ctx);
  const exe = join(ctx.paths.app, 'Contents/MacOS/Vibench');
  if (!existsSync(exe)) {
    throw new Error(`安装 Vibench.app 后找不到可执行程序（${exe}），原服务和 plist 保持不变。`);
  }
  verifyAppSignature(ctx.paths.app, ctx.system.signature(ctx.paths.app), declared, cliSig);
}

// ---- Temporary LaunchAgent probe (`com.vibench.permission-probe`) ----

function safeLaunchctlPrint(ctl: Launchctl, label: string): ServiceState | undefined {
  try {
    return ctl.print(label);
  } catch {
    return undefined;
  }
}

function safeBootout(ctl: Launchctl, label: string): void {
  try {
    ctl.bootout(label);
  } catch {
    // Ignore bootout failures during best-effort cleanup.
  }
}

async function cleanupProbeJob(
  ctl: Launchctl,
  probePlist: string,
  tempDir: string,
  clock: UseAppClock,
): Promise<void> {
  safeBootout(ctl, PROBE_LABEL);
  const deadline = clock.now() + PROBE_CLEANUP_WAIT_MS;
  while (safeLaunchctlPrint(ctl, PROBE_LABEL) && clock.now() < deadline) {
    await clock.sleep(50);
  }
  removePlist(probePlist);
  rmSync(tempDir, { recursive: true, force: true });
}

function readFirstLine(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, 'utf8');
  const newline = text.indexOf('\n');
  if (newline < 0) return undefined;
  return text.slice(0, newline).trim();
}

/**
 * macOS launchd reports transitional startup states (`xpcproxy`, `spawn scheduled`) with `runs = 1`
 * and a live `pid` before transitioning to `running`. Only `not running` without a pid (after a run
 * or with an exit code) or an unloaded job means the one-shot probe has actually exited.
 */
function isProbeExited(state: ServiceState | undefined): boolean {
  if (!state) return true;
  if (state.pid !== undefined) return false;
  return state.state === 'not running' && ((state.runs ?? 0) > 0 || state.lastExitCode !== undefined);
}

export function createLaunchdAppProbe(
  ctx: AdminContext,
  preservedPath: string,
  clock: UseAppClock = DEFAULT_CLOCK,
): AppProbeClient {
  const appExe = join(ctx.paths.app, 'Contents/MacOS/Vibench');
  const probePlist = plistPath(ctx.osHome, PROBE_LABEL);

  async function runOne(input: PermissionProbeInput): Promise<{ line: string; timedOut: boolean }> {
    const validated = permissionProbeInput.parse(input);
    const tempDir = join(ctx.paths.run, `permission-probe-${process.pid}-${++probeSeq}`);
    const stdinPath = join(tempDir, 'in.json');
    const stdoutPath = join(tempDir, 'out.log');
    const stderrPath = join(tempDir, 'err.log');

    safeBootout(ctx.launchctl, PROBE_LABEL);
    removePlist(probePlist);
    mkdirSync(tempDir, { recursive: true, mode: 0o700 });
    writeFileSync(stdinPath, JSON.stringify(validated), { mode: 0o600 });
    writeFileSync(stdoutPath, '', { mode: 0o600 });
    writeFileSync(stderrPath, '', { mode: 0o600 });

    const plist = probePlistContent({
      home: ctx.home,
      osHome: ctx.osHome,
      path: preservedPath,
      program: [appExe, 'permission-probe'],
      associatedBundle: APP_BUNDLE_ID,
      stdinPath,
      stdoutPath,
      stderrPath,
    });
    writePlist(probePlist, plist);

    const onInterrupt = () => {
      safeBootout(ctx.launchctl, PROBE_LABEL);
      removePlist(probePlist);
      rmSync(tempDir, { recursive: true, force: true });
    };
    process.once('SIGINT', onInterrupt);
    process.once('SIGTERM', onInterrupt);

    try {
      ctx.launchctl.bootstrap(probePlist);
      const lineDeadline = clock.now() + PROBE_FIRST_LINE_TIMEOUT_MS;
      let firstLine: string | undefined;
      for (;;) {
        firstLine = readFirstLine(stdoutPath);
        if (firstLine !== undefined) break;
        const state = safeLaunchctlPrint(ctx.launchctl, PROBE_LABEL);
        if (isProbeExited(state)) {
          firstLine = readFirstLine(stdoutPath);
          if (firstLine !== undefined) break;
          const stderrText = existsSync(stderrPath) ? readFileSync(stderrPath, 'utf8').trim() : '';
          const exitInfo = state?.lastExitCode !== undefined ? `（exit ${state.lastExitCode}）` : '';
          throw new Error(
            `Vibench.app 授权探测进程未输出结果即退出${exitInfo}${stderrText ? `：${stderrText}` : ''}`,
          );
        }
        if (clock.now() >= lineDeadline) {
          throw new Error(`Vibench.app 授权探测超时（${PROBE_FIRST_LINE_TIMEOUT_MS / 1000} 秒内未返回结果）`);
        }
        await clock.sleep(50);
      }

      let timedOut = false;
      if (validated.op === 'request') {
        const parsed = permissionRequestResult.parse(JSON.parse(firstLine));
        if (parsed.outcome === 'prompted') {
          const waitDeadline = clock.now() + PROBE_REQUEST_WAIT_MS;
          for (;;) {
            const state = safeLaunchctlPrint(ctx.launchctl, PROBE_LABEL);
            if (isProbeExited(state)) break;
            if (clock.now() >= waitDeadline) {
              timedOut = true;
              break;
            }
            await clock.sleep(100);
          }
        }
      }
      return { line: firstLine, timedOut };
    } finally {
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onInterrupt);
      await cleanupProbeJob(ctx.launchctl, probePlist, tempDir, clock);
    }
  }

  return {
    check: async () => {
      const { line } = await runOne({ op: 'check' });
      return permissionCheckResult.parse(JSON.parse(line));
    },
    request: async (input) => {
      const { line, timedOut } = await runOne({ op: 'request', ...input });
      const parsed = permissionRequestResult.parse(JSON.parse(line));
      return { outcome: parsed.outcome, timedOut };
    },
  };
}

// ---- Comparison & rendering ----

type PermissionSnapshot = {
  holder: PermissionCheck['holder'];
  screenLocked: boolean;
  items: Array<{ id: string; status: string }>;
};

function statusOf(report: PermissionSnapshot, id: PermissionId): PermissionStatus {
  const raw = report.items.find((item) => item.id === id)?.status;
  return permissionStatus.safeParse(raw).data ?? 'unknown';
}

function evaluateDiff(
  oldCheck: PermissionSnapshot,
  newCheck: PermissionSnapshot,
  targets: ProtectedConfigTarget[],
  probed: Map<string, ConfigAccess>,
): DiffEvaluation {
  const gaps: PermissionGap[] = [];
  const unknownIds: PermissionId[] = [];
  for (const id of permissionId.options) {
    const oldStatus = statusOf(oldCheck, id);
    const newStatus = statusOf(newCheck, id);
    if (oldStatus === 'granted' && newStatus !== 'granted') {
      gaps.push({ id, oldStatus, newStatus, reason: 'missing_on_app' });
    } else if (CORE_CHECKABLE_IDS.has(id) && oldStatus === 'unknown' && newStatus !== 'granted') {
      gaps.push({ id, oldStatus, newStatus, reason: 'old_unknown' });
    }
    if (oldStatus === 'unknown' || newStatus === 'unknown') {
      unknownIds.push(id);
    }
  }

  const newHasFda = statusOf(newCheck, 'full_disk_access') === 'granted';
  const unreadable: Array<{ target: ProtectedConfigTarget; access: ConfigAccess }> = [];
  let blockedReason: ConfigEvaluation['blockedReason'] = null;
  if (targets.length > 0) {
    if (!newHasFda) {
      blockedReason = 'missing_fda';
      if (!gaps.some((g) => g.id === 'full_disk_access')) {
        gaps.unshift({
          id: 'full_disk_access',
          oldStatus: statusOf(oldCheck, 'full_disk_access'),
          newStatus: statusOf(newCheck, 'full_disk_access'),
          reason: 'config_needs_fda',
        });
      }
    } else {
      for (const target of targets) {
        const access = probed.get(target.target) ?? 'failed';
        if (access !== 'ok' && access !== 'missing') {
          unreadable.push({ target, access });
        }
      }
      if (unreadable.length > 0) blockedReason = 'unreadable';
    }
  }

  return {
    gaps,
    unknownIds,
    config: { targets, probed, blockedReason, unreadable },
    canSwitch: gaps.length === 0 && blockedReason === null,
  };
}

/** Local network once the App's own state can be read: only the old identity is left unknown. */
const LOCAL_NETWORK_GUIDE: Record<Exclude<PermissionStatus, 'unknown'>, string> = {
  granted: 'Vibench.app 已允许，不用处理。',
  denied:
    'Vibench.app 之前选过「不允许」，macOS 不会再弹框。如需访问局域网，请到「系统设置 → 隐私与安全性 → 本地网络」打开 Vibench 的开关。',
  not_determined: 'Vibench.app 还没有选过，第一次访问局域网时 macOS 会弹框，请点「允许」。',
};

function renderManualUnknownGuide(id: PermissionId, appStatus: PermissionStatus): string {
  switch (id) {
    case 'local_network':
      if (appStatus !== 'unknown') return `  - 本地网络：旧身份的授权查不到；${LOCAL_NETWORK_GUIDE[appStatus]}`;
      return '  - 本地网络：macOS 不允许自动查询授权结果，也不能凭 errno 65（No route to host）判定；如需访问局域网，请到「系统设置 → 隐私与安全性 → 本地网络」手动核对。';
    case 'developer_tools':
      return '  - 开发者工具：macOS 不允许自动查询授权结果；如需使用，请到「系统设置 → 隐私与安全性 → 开发者工具」手动核对。';
    case 'automation_finder':
      return '  - 控制访达：目标 App 未运行时无法查询，请到「系统设置 → 隐私与安全性 → 自动化」手动核对，或在菜单中主动发起请求。';
    case 'automation_system_events':
      return '  - 控制 System Events：目标 App 未运行时无法查询，请到「系统设置 → 隐私与安全性 → 自动化」手动核对，或在菜单中主动发起请求。';
    default:
      return `  - ${PERMISSION_LABELS[id]}：无法自动确认状态，请在「系统设置 → 隐私与安全性」手动核对。`;
  }
}

function renderCheckSummary(
  ctx: AdminContext,
  oldCheck: PermissionSnapshot,
  newCheck: PermissionSnapshot,
  diff: DiffEvaluation,
): void {
  const lines: string[] = [
    '',
    `当前运行身份：${oldCheck.holder.name}（${oldCheck.holder.path}）`,
    `目标 App 身份：${newCheck.holder.name}（${newCheck.holder.path}）`,
    '',
    '系统授权对比：',
  ];
  if (diff.gaps.length === 0) {
    lines.push('  所有可核对的旧身份权限均已在 Vibench.app 上补齐。');
  } else {
    for (const gap of diff.gaps) {
      const note =
        gap.reason === 'config_needs_fda'
          ? 'Agent 配置位于受保护目录，需要为 Vibench.app 打开完全磁盘访问'
          : gap.reason === 'old_unknown'
            ? '无法确认旧身份状态，需补齐后才能切换'
            : `旧身份：${STATUS_LABELS[gap.oldStatus]} → Vibench.app：${STATUS_LABELS[gap.newStatus]}`;
      lines.push(`  - [缺] ${PERMISSION_LABELS[gap.id]}（${note}）`);
    }
  }

  if (diff.unknownIds.length > 0) {
    lines.push('', '无法自动核对的项（手动核对说明）：');
    for (const id of diff.unknownIds) lines.push(renderManualUnknownGuide(id, statusOf(newCheck, id)));
  }

  lines.push('', 'Agent 配置可读性（独立核对）：');
  if (diff.config.targets.length === 0) {
    lines.push('  Claude、Codex 的配置均不在受保护目录，无需额外授权。');
  } else {
    for (const target of diff.config.targets) {
      const access = diff.config.probed.get(target.target);
      const state =
        access === undefined
          ? '未读取（需打开完全磁盘访问，或输入 c 主动检查）'
          : access === 'ok'
            ? '可读（ok）'
            : access === 'missing'
              ? '目标文件尚未创建（missing）'
              : `不可读（${access}）`;
      const pathDesc = target.entry === target.target ? target.target : `${target.entry} -> ${target.target}`;
      lines.push(`  - [${target.agent}] ${target.location.label}: ${pathDesc} — ${state}`);
    }
    if (diff.config.blockedReason === 'missing_fda') {
      lines.push('  注意：以上配置位于受保护位置，Vibench.app 尚未获得「完全磁盘访问」，暂不能切换。');
    } else if (diff.config.blockedReason === 'unreadable') {
      lines.push('  注意：存在不可读的受保护配置文件，请检查权限后输入 c 或 r 重新检查，暂不能切换。');
    }
  }

  ctx.io.out(lines.join('\n') + '\n');
}

function renderOutcomeGuidance(
  ctx: AdminContext,
  id: PermissionId,
  appStatus: PermissionStatus,
  outcome: PermissionResult['outcome'],
  timedOut: boolean,
): void {
  const label = PERMISSION_LABELS[id];
  const appPath = ctx.paths.app;
  if (outcome === 'already_granted') {
    ctx.io.out(`${label} 已允许，正在重新检查。\n`);
    return;
  }
  if (outcome === 'unavailable') {
    ctx.io.out(`${label} 暂时无法发起请求（未连接局域网，没有局域网网关）。连上局域网后再试，或在系统设置中手动核对。\n`);
    return;
  }
  if (outcome === 'settings_opened') {
    if (id === 'full_disk_access') {
      ctx.io.out(
        `已打开「系统设置 → 隐私与安全性 → 完全磁盘访问」，并在访达中选中了 ${appPath}。\n` +
          `列表里通常没有 Vibench，请点列表下方的「+」（按 ⇧⌘G 粘贴 ${appPath}）或从访达拖入并打开开关。\n`,
      );
    } else if (id === 'developer_tools') {
      ctx.io.out(
        `已打开「系统设置 → 隐私与安全性 → 开发者工具」，并在访达中选中了 ${appPath}。列表里没有请点「+」添加并打开开关。\n`,
      );
    } else if (id === 'screen_recording') {
      ctx.io.out(
        '已打开「系统设置 → 隐私与安全性 → 屏幕录制」。若打开开关后系统提示「退出并重新打开」，请先选「稍后」（重启会结束会话）。\n',
      );
    } else {
      ctx.io.out(`已打开「${label}」系统设置页面，请为 Vibench 打开开关。\n`);
    }
    return;
  }
  if (timedOut) {
    ctx.io.out(
      `等待「${label}」授权响应超时（${PROBE_REQUEST_WAIT_MS / 1000} 秒）。探测进程已退出，原系统授权窗口可能仍在屏幕上，不会自动重新弹窗。请先处理屏幕上的窗口，再重新检查。\n`,
    );
    return;
  }
  if (id === 'screen_recording') {
    ctx.io.out(
      '已发起「屏幕录制」授权请求。若打开开关后系统提示「退出并重新打开」，请先选「稍后」；打开后首次截屏可能还会再弹出「绕过窗口选择器」的确认框，点「允许」即可。\n',
    );
  } else if (id === 'accessibility') {
    ctx.io.out('已发起「辅助功能」授权请求，请在系统弹窗或「系统设置 → 隐私与安全性 → 辅助功能」中打开 Vibench 的开关。\n');
  } else if (id === 'local_network' && appStatus === 'unknown') {
    ctx.io.out('已发起一次局域网连接以触发「本地网络」授权框。系统不允许查询结果，也不能凭 errno 65 判定，请确认弹窗已允许或到系统设置手动核对。\n');
  } else {
    ctx.io.out(`已发起「${label}」授权请求，请在系统弹窗中点击「允许」。\n`);
  }
}

// ---- Timing helper ----

async function waitUntil(
  check: () => Promise<boolean>,
  timeoutMs: number,
  clock: UseAppClock,
  pollMs = 250,
): Promise<boolean> {
  const deadline = clock.now() + timeoutMs;
  for (;;) {
    if (await check().catch(() => false)) return true;
    if (clock.now() >= deadline) return false;
    await clock.sleep(pollMs);
  }
}

// ---- Switch + Verification + Rollback ----

async function probeProtectedConfigs(
  targets: ProtectedConfigTarget[],
  probeAccess: (target: string) => Promise<ConfigAccess>,
): Promise<Map<string, ConfigAccess>> {
  const result = new Map<string, ConfigAccess>();
  for (const item of targets) {
    result.set(item.target, await probeAccess(item.target));
  }
  return result;
}

async function performSwitchWithRollback(
  ctx: AdminContext,
  params: {
    targetMode: IdentityMode;
    expectedRestored: ObservedIdentity;
    dispatcherPlistFile: string;
    originalPlist: string;
    originalProgram: string[];
    preservedPath: string;
    healthSeconds: number;
    clock: UseAppClock;
    checkRunning: () => Promise<{ report: PermissionReport; sessions: { working: number; waiting: number } }>;
    isDispatcherOnline: () => Promise<boolean>;
  },
): Promise<void> {
  const {
    targetMode,
    expectedRestored,
    dispatcherPlistFile,
    originalPlist,
    originalProgram,
    preservedPath,
    healthSeconds,
    clock,
    checkRunning,
    isDispatcherOnline,
  } = params;
  const appExe = join(ctx.paths.app, 'Contents/MacOS/Vibench');
  const targetPlist =
    targetMode === 'app'
      ? plistContent({
          service: 'dispatcher',
          home: ctx.home,
          osHome: ctx.osHome,
          path: preservedPath,
          program: [appExe, 'dispatcher'],
          associatedBundle: APP_BUNDLE_ID,
        })
      : plistContent({
          service: 'dispatcher',
          home: ctx.home,
          osHome: ctx.osHome,
          path: preservedPath,
        });
  const targetLabel = targetMode === 'app' ? 'Vibench.app' : '旧版 CLI';

  await ctx.services.stop('dispatcher');
  let switchError: unknown;
  try {
    writePlist(dispatcherPlistFile, targetPlist);
    await ctx.services.start('dispatcher', { keepPlist: true });
    const online = await waitUntil(isDispatcherOnline, healthSeconds * 1000, clock);
    if (!online) {
      throw new Error(`本机的 Dispatcher ${healthSeconds} 秒内没有连上 Server，见 ${logOf(ctx, 'dispatcher')}`);
    }
    const verified = await checkRunning();
    const actual = holderIdentity(verified.report.holder, ctx.paths);
    if (actual !== targetMode) {
      throw new Error(
        `切换后实际授权主体不符：期望 ${targetLabel}，实际为 ${verified.report.holder.name || '未知'}（${verified.report.holder.path || '路径未知'}，bundleId=${verified.report.holder.bundleId ?? 'null'}）`,
      );
    }
    ctx.io.out(
      targetMode === 'app'
        ? `已切换到 Vibench.app 身份（${verified.report.holder.name}，${verified.report.holder.path}）。旧版 CLI 授权已保留，如需撤回可运行 ${CLI} service use-app --undo。\n`
        : `已撤回并切回旧版 CLI 身份（${verified.report.holder.name}，${verified.report.holder.path}）。两边授权均已保留，如需再次切换可运行 ${CLI} service use-app。\n`,
    );
    return;
  } catch (error) {
    switchError = error;
  }

  const reason = switchError instanceof Error ? switchError.message : String(switchError);
  ctx.io.err(`切换失败：${reason}\n正在停下本次启动的 Dispatcher 并原样写回切换前的 plist……\n`);
  let wroteBackOriginal = false;
  try {
    await ctx.services.stop('dispatcher');
    writePlist(dispatcherPlistFile, originalPlist);
    wroteBackOriginal = true;
    await ctx.services.start('dispatcher', { keepPlist: true });
    const restoredOnline = await waitUntil(isDispatcherOnline, healthSeconds * 1000, clock);
    if (!restoredOnline) {
      throw new Error(`恢复后的 Dispatcher ${healthSeconds} 秒内没有连上 Server`);
    }
    const restored = await checkRunning();
    const restoredId = holderIdentity(restored.report.holder, ctx.paths);
    if ((expectedRestored === 'app' || expectedRestored === 'cli') && restoredId !== expectedRestored) {
      throw new Error(
        `恢复后授权主体不符：期望回到 ${expectedRestored === 'app' ? 'Vibench.app' : '旧版 CLI'}，实际为 ${restored.report.holder.name || '未知'}（${restored.report.holder.path || '路径未知'}）`,
      );
    }
  } catch (rollbackError) {
    const rollbackReason = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
    const state = safeLaunchctlPrint(ctx.launchctl, LABELS.dispatcher);
    const runState = state
      ? `已加载（state=${state.state}${state.pid ? `，pid=${state.pid}` : ''}）`
      : '未运行（launchd 中未加载）';
    throw new Error(
      [
        `切换失败（${reason}），自动恢复也失败（${rollbackReason}）。已停止后续操作。`,
        `原 plist 路径：${dispatcherPlistFile}（${wroteBackOriginal ? '已写回原配置' : '未能写回原配置'}）`,
        `原配置程序：${originalProgram.join(' ')}`,
        `原配置 PATH：${preservedPath}`,
        `当前 Dispatcher 运行状态：${runState}`,
        `日志位置：${logOf(ctx, 'dispatcher')}，${join(ctx.paths.logs, 'launchd-dispatcher.log')}`,
      ].join('\n'),
    );
  }
  throw new Error(`切换失败（${reason}），已自动恢复切换前的 plist 和原身份。`);
}

// ---- Main command entry ----

export async function useAppCommand(ctx: AdminContext, options: UseAppOptions = {}): Promise<void> {
  const undo = options.undo === true;
  if (!(ctx.io.tty ?? ctx.io.interactive)) {
    throw new Error(
      `${CLI} service use-app${undo ? ' --undo' : ''} 必须在交互终端中运行：需要在屏幕前确认授权和切换，不支持非交互运行。`,
    );
  }

  const clock = options.deps?.clock ?? DEFAULT_CLOCK;
  const checkRunning = options.deps?.checkRunning ?? (() => permissionCheck(ctx.paths.relay));
  const isOnline = options.deps?.isDispatcherOnline ?? (() => dispatcherOnline(ctx));
  const probeConfigAccess = options.deps?.probeConfigAccess ?? defaultProbeConfigAccess;

  if (!dispatcherConfigured(ctx)) {
    throw new Error(`本机尚未配对 Dispatcher，请先运行 ${CLI} setup。`);
  }
  const dispatcherPlistFile = plistPath(ctx.osHome, LABELS.dispatcher);
  if (!existsSync(dispatcherPlistFile)) {
    throw new Error(
      `dispatcher 没有注册成后台服务（找不到 ${dispatcherPlistFile}），请先运行 ${CLI} setup 或 ${CLI} service enable dispatcher。`,
    );
  }

  const originalPlist = readFileSync(dispatcherPlistFile, 'utf8');
  const originalProgram = plistProgramArguments(dispatcherPlistFile);
  if (!originalProgram || originalProgram.length === 0) {
    throw new Error(`无法读取 ${dispatcherPlistFile} 的 ProgramArguments，未作任何修改。`);
  }
  const preservedPath = plistPathValue(dispatcherPlistFile) || pathSnapshot(ctx.env.PATH, ctx.osHome);
  const currentSettings = settings(readConfig(ctx.paths.config).config);
  const healthSeconds = currentSettings.service.healthSeconds;

  let initialCheck: { report: PermissionReport; sessions: { working: number; waiting: number } };
  try {
    initialCheck = await checkRunning();
  } catch (error) {
    throw new Error(
      `无法向正在运行的本机 Dispatcher 查询当前授权：${(error as Error).message}。原服务和 plist 保持不变。`,
    );
  }

  const oldIdentity = holderIdentity(initialCheck.report.holder, ctx.paths);
  if (oldIdentity === 'unknown') {
    throw new Error('当前运行的本机 Dispatcher 授权探测失败（授权主体未知），无法确认旧身份状态，原服务和 plist 保持不变。');
  }

  const currentPlistMode = plistIdentity(originalProgram, ctx.paths);
  const targetMode: IdentityMode = undo ? 'cli' : 'app';

  if (currentPlistMode === targetMode && oldIdentity === targetMode) {
    ctx.io.out(
      undo
        ? `当前已经在使用旧版 CLI 身份（${initialCheck.report.holder.name}，${initialCheck.report.holder.path}），无需撤回。\n`
        : `当前已经在使用 Vibench.app 身份（${initialCheck.report.holder.name}，${initialCheck.report.holder.path}），无需切换。\n`,
    );
    return;
  }

  const expectedRestored: ObservedIdentity =
    currentPlistMode === 'app' || currentPlistMode === 'cli' ? currentPlistMode : oldIdentity;

  if (!undo) {
    if (initialCheck.report.screenLocked) {
      throw new Error('当前 Mac 处于锁屏状态，无法检查或弹出授权框。请解锁后再运行，原服务和 plist 保持不变。');
    }
    ensureAppInstalledAndVerified(ctx);
    ctx.io.out(
      '即将把本机 Dispatcher 的授权主体切换到 Vibench.app（dev.vibench.host）：\n' +
        '  1. 补齐授权期间，现有 Dispatcher 和所有进行中的会话照常运行，不会中断。\n' +
        '  2. 确认补齐后，会重启一次本机 Dispatcher 完成切换，届时会结束当时正在进行的会话；macOS 可能会再次显示「后台项目已添加」通知，属预期现象。\n' +
        '  3. Server 不会切换，也不会重启。\n',
    );

    const appProbe = options.deps?.appProbe ?? createLaunchdAppProbe(ctx, preservedPath, clock);
    const configTargets = discoverProtectedConfigTargets(ctx.osHome, currentSettings.agentEnv);

    let latestOld = initialCheck;
    let firstPass = true;
    let userRequestedConfigRecheck = false;

    for (;;) {
      if (!firstPass) {
        try {
          latestOld = await checkRunning();
        } catch (error) {
          throw new Error(
            `重新查询本机 Dispatcher 授权失败：${(error as Error).message}。原服务和 plist 保持不变。`,
          );
        }
        if (latestOld.report.screenLocked) {
          throw new Error('当前 Mac 已锁屏，停止授权检查。请解锁后再运行，原服务和 plist 保持不变。');
        }
        if (holderIdentity(latestOld.report.holder, ctx.paths) === 'unknown') {
          throw new Error('当前运行的本机 Dispatcher 授权探测失败（授权主体未知），原服务和 plist 保持不变。');
        }
      }
      firstPass = false;

      let newCheck: PermissionCheck;
      try {
        newCheck = await appProbe.check();
      } catch (error) {
        throw new Error(
          `无法查询 Vibench.app 身份的授权状态：${(error as Error).message}。原服务和 plist 保持不变。`,
        );
      }
      if (newCheck.screenLocked) {
        throw new Error('当前 Mac 处于锁屏状态，无法继续检查授权。请解锁后再运行，原服务和 plist 保持不变。');
      }
      if (!newCheck.holder.path) {
        throw new Error('Vibench.app 授权探测返回未知主体，无法确认新身份能力，原服务和 plist 保持不变。');
      }

      const newHasFda = statusOf(newCheck, 'full_disk_access') === 'granted';
      const probedConfigs =
        configTargets.length > 0 && (newHasFda || userRequestedConfigRecheck)
          ? await probeProtectedConfigs(configTargets, probeConfigAccess)
          : new Map<string, ConfigAccess>();
      userRequestedConfigRecheck = false;

      const diff = evaluateDiff(latestOld.report, newCheck, configTargets, probedConfigs);
      renderCheckSummary(ctx, latestOld.report, newCheck, diff);

      if (diff.canSwitch) break;

      const menuItems: PermissionId[] = diff.gaps.map((g) => g.id);
      if (menuItems.length > 0) {
        ctx.io.out('\n需要补齐以下项目后才能切换（输入编号发起授权，输入 "<编号>s" 直接打开系统设置）：\n');
        menuItems.forEach((id, idx) => {
          ctx.io.out(`  ${idx + 1}. ${PERMISSION_LABELS[id]}\n`);
        });
      }
      const answer = (
        await ctx.io.ask('操作（输入编号 / <编号>s / r 重新检查 / c 检查配置可读性 / q 取消）：')
      )
        .trim()
        .toLowerCase();

      if (!answer || answer === 'q' || answer === 'quit' || answer === 'cancel') {
        throw new Error(`已取消切换，原服务和 plist 保持不变。可以补齐授权后再运行 ${CLI} service use-app。`);
      }
      if (answer === 'r') continue;
      if (answer === 'c') {
        userRequestedConfigRecheck = true;
        continue;
      }

      const match = /^(\d+)(s)?$/.exec(answer);
      const index = match ? Number(match[1]) - 1 : -1;
      const chosenId = index >= 0 && index < menuItems.length ? menuItems[index] : undefined;
      if (!chosenId) {
        ctx.io.out('无效输入，请输入列表中的编号、r、c 或 q。\n');
        continue;
      }

      const mode: PermissionRequest['mode'] = match?.[2] === 's' ? 'settings' : 'ask';
      const result = await appProbe.request({ id: chosenId, mode });
      if (result.outcome === 'screen_locked') {
        throw new Error('当前 Mac 处于锁屏状态，无法发起授权请求。请解锁后再运行，原服务和 plist 保持不变。');
      }
      renderOutcomeGuidance(ctx, chosenId, statusOf(newCheck, chosenId), result.outcome, result.timedOut);
      if (result.outcome === 'prompted' || result.outcome === 'settings_opened') {
        const after = (await ctx.io.ask('处理完后按回车重新检查（输入 q 取消）：')).trim().toLowerCase();
        if (after === 'q' || after === 'quit' || after === 'cancel') {
          throw new Error('已取消切换，原服务和 plist 保持不变。');
        }
      }
    }
  } else {
    ctx.io.out(
      '即将把本机 Dispatcher 撤回为旧版 CLI 身份（bin/vibench service-run dispatcher）：\n' +
        '  1. 两边（Vibench.app 与旧版 CLI）的系统授权都会保留。\n' +
        '  2. 只会停止并重启本机 Dispatcher，不会重启 Server；macOS 可能会再次显示「后台项目已添加」通知，属预期现象。\n',
    );
  }

  // Re-fetch fresh session count right before final confirmation.
  let finalCheck: { report: PermissionReport; sessions: { working: number; waiting: number } };
  try {
    finalCheck = await checkRunning();
  } catch (error) {
    throw new Error(
      `切换前重新核对本机 Dispatcher 状态失败：${(error as Error).message}。原服务和 plist 保持不变。`,
    );
  }
  const { working, waiting } = finalCheck.sessions;
  const totalSessions = working + waiting;
  ctx.io.out(
    `\n即将重启本机 Dispatcher 完成切换（Server 不受影响）。\n` +
      `终止风险：停止 Dispatcher 会结束正在进行的会话（当前共 ${totalSessions} 个：${working} 个工作中，${waiting} 个等待回复）；` +
      '重启后工作中的会话会按规则自动恢复，等待回复的会话会在下次回复时恢复，但正在进行的那一步可能白做。\n' +
      '提示：切换程序后 macOS 可能会再次弹出「后台项目已添加」通知，属正常现象。\n',
  );
  const confirmed = await confirm(ctx.io, `现在切换吗？会结束 ${totalSessions} 个进行中的会话`);
  if (!confirmed) {
    throw new Error('没有确认，什么都没有改，原服务和 plist 保持不变。');
  }

  await performSwitchWithRollback(ctx, {
    targetMode,
    expectedRestored,
    dispatcherPlistFile,
    originalPlist,
    originalProgram,
    preservedPath,
    healthSeconds,
    clock,
    checkRunning,
    isDispatcherOnline: isOnline,
  });
}
