// `vibench status [--json]` (spec 逻辑变动 status): the installed version and build, the two services
// (launchd's view, the last start, automatic restarts), the relay (relay.mjs status, 1.5 s), the devices and
// listeners the running Server reports (owner socket server_status), the latest upgrade snapshot and what
// backups/ and data/failed-* take, an upgrade under way, cut short or undone, and the unattended conditions with
// their fixes.
// `--json` is for scripts (deploy_all.sh reads the top-level `build`). Every part that cannot be read says
// why instead of failing the whole command.
import { CLI } from '../display-command.ts';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateRun } from '@vibench/http';
import { programsFor, updateRunOf } from '@vibench/home';
import { parseRestartState, STABLE_SECONDS } from './launcher.ts';
import { readConfig, settings } from './config.ts';
import type { AdminContext } from './context.ts';
import { LABELS, SERVICES, type ServiceName } from './launchd.ts';
import { readBuild, readRelease } from './manifest.ts';
import { APPLY_CODE, REVOKED } from './ops.ts';
import { relayStatus, type RelayStatus } from './node-admin.ts';
import { serverStatus, type ServerStatus } from './owner.ts';
import { deviceStorePath, failedStores, COPY_DIR } from './device-store.ts';
import { readUpdateNow } from './progress.ts';
import { startProblem } from './recovery.ts';
import { dispatcherConfigured, foreignJob, foreignNotice } from './services.ts';
import { readyVersion } from './staged.ts';
import { changeOf, interruptedNotice, linkedVersion, lockHeld, readMarker, readState, type Marker } from './state.ts';
import { lastBoot, unattended, type UnattendedReport } from './unattended.ts';

interface ServiceStatus {
  paired?: boolean;
  failing: boolean;
  loaded: boolean;
  /** launchctl's word for it (`running`, `not running`, …), when it knows the job. */
  state: string | null;
  pid: number | null;
  /** The plist of another installation that has the service's label in launchd; ours is then not loaded. */
  foreign: string | null;
  /** Automatic restarts since the last start someone asked for (run/restart/<service>). */
  autoRestarts: number;
  lastAutoRestart: string | null;
}

export interface HostStatus {
  permissionHolder: import('./owner.ts').PermissionReport['holder'] | null;
  home: string;
  version: string;
  channel: string | null;
  build: string | null;
  previous: string | null;
  interrupted: Marker | null;
  /** The marker's change in words, and why a service was not started after it; empty without one. */
  interruption: string[];
  /** The last change was cut short and undone, by itself or by `upgrade --recover`. */
  undone: { change: string; version: string; at: string } | null;
  /** The update under way or the last one, and the version that is downloaded and waits for the restart. */
  update: { run: UpdateRun | null; ready: string | null };
  services: Record<ServiceName, ServiceStatus>;
  relay: RelayStatus | { error: string };
  server: ServerStatus | { error: string };
  snapshot: { path: string; at: string | null; bytes: number } | null;
  /** storeCopiesBytes: of backupsBytes, the copies of the sessions, which share their blocks with the original. */
  storage: { backupsBytes: number; storeCopiesBytes: number; failed: Array<{ path: string; bytes: number }> };
  unattended: UnattendedReport;
  warnings: string[];
}

/** Bytes under `path`, links not followed. */
function bytesOf(path: string): number {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.isSymbolicLink() ? 0 : stat.size;
  return readdirSync(path).reduce((sum, name) => sum + bytesOf(join(path, name)), 0);
}

const SNAPSHOT = /^\d{8}T\d{6}(\.\d{3})?Z-/;

function latestSnapshot(ctx: AdminContext): HostStatus['snapshot'] {
  const { backups } = ctx.paths;
  if (!existsSync(backups)) return null;
  const names = readdirSync(backups)
    .filter((name) => SNAPSHOT.test(name) && existsSync(join(backups, name, 'backup.json')))
    .sort();
  const name = names.at(-1);
  if (!name) return null;
  const dir = join(backups, name);
  let at: string | null = null;
  try {
    at = (JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')) as { at?: string }).at ?? null;
  } catch {}
  return { path: dir, at, bytes: bytesOf(dir) };
}

function storage(ctx: AdminContext): HostStatus['storage'] {
  const { backups, data } = ctx.paths;
  const failed = existsSync(data)
    ? readdirSync(data)
        .filter((name) => name.startsWith('failed-'))
        .map((name) => ({ path: join(data, name), bytes: bytesOf(join(data, name)) }))
    : [];
  const store = deviceStorePath(ctx);
  const copies = existsSync(backups)
    ? readdirSync(backups)
        .map((name) => join(backups, name, COPY_DIR))
        .filter(existsSync)
    : [];
  return {
    backupsBytes: existsSync(backups) ? bytesOf(backups) : 0,
    storeCopiesBytes: copies.reduce((sum, dir) => sum + bytesOf(dir), 0),
    failed: [...failed, ...(store ? failedStores(store) : [])],
  };
}

function interruption(ctx: AdminContext, marker: Marker | undefined): string[] {
  if (!marker) return [];
  const problems = marker.recovery?.failedAt ? SERVICES.map((service) => startProblem(ctx, service)) : [];
  return [interruptedNotice(marker, lockHeld(ctx.paths)), ...problems.filter((problem) => problem !== undefined)];
}

function undone(ctx: AdminContext): HostStatus['undone'] {
  const last = readState(ctx.paths).history.at(-1);
  return last?.recovered ? { change: changeOf(last), version: last.from, at: last.at } : null;
}

function update(ctx: AdminContext, version: string): HostStatus['update'] {
  const run = readUpdateNow(ctx.paths);
  return { run: run ? updateRunOf(run) : null, ready: readyVersion(ctx.paths, version)?.info.version ?? null };
}

export function repeatedlyExiting(streak: number, lastStart: number, ok: boolean | null | undefined, now: number) {
  return streak >= 2 && (ok === null || now - lastStart < STABLE_SECONDS);
}

export function restartRecord(ctx: AdminContext, service: ServiceName, loaded = false) {
  const file = join(ctx.paths.restart, service);
  const state = existsSync(file) ? parseRestartState(readFileSync(file, 'utf8'), true) : undefined;
  const last = state?.lastAutoRestart ?? 0;
  return {
    autoRestarts: state?.autoRestarts ?? 0,
    lastAutoRestart: last > 0 ? new Date(last * 1000).toISOString() : null,
    failing:
      loaded &&
      !!state &&
      repeatedlyExiting(state.streak, state.lastStart, lastBoot(ctx, service)?.ok, Date.now() / 1000),
  };
}

export function serviceStatus(
  ctx: AdminContext,
  service: ServiceName,
  server?: ServerStatus,
  port?: number,
): ServiceStatus {
  const job = ctx.launchctl.print(LABELS[service]);
  const foreign = foreignJob(job, service, ctx) ?? null;
  const printed = foreign ? undefined : job;
  const loaded = !foreign && ctx.services.loaded(service);
  return {
    foreign,
    loaded,
    ...(service === 'dispatcher' && { paired: dispatcherConfigured(ctx, server, port) }),
    state: printed?.state ?? null,
    pid: printed?.pid ?? null,
    ...restartRecord(ctx, service, loaded),
  };
}

export async function statusSource(ctx: AdminContext) {
  const { paths } = ctx;
  let warnings: string[] = [];
  let port: number | undefined;
  try {
    const parsed = readConfig(paths.config);
    warnings = parsed.warnings;
    port = settings(parsed.config).server.port;
  } catch (error) {
    warnings = [(error as Error).message];
  }
  const server = await serverStatus(paths.relay, 1500).catch((error: Error) => ({ error: error.message }));
  return { warnings, port, server };
}

export async function hostStatus(ctx: AdminContext): Promise<HostStatus> {
  const { paths } = ctx;
  const release = readRelease(paths.release);
  let build: string | null = null;
  try {
    build = readBuild(paths.build).build;
  } catch {}
  const marker = readMarker(paths);
  const { server, port, warnings } = await statusSource(ctx);
  const services = {
    server: serviceStatus(ctx, 'server'),
    dispatcher: serviceStatus(ctx, 'dispatcher', 'error' in server ? undefined : server, port),
  };
  const failures: Partial<Record<ServiceName, string>> = {};
  for (const name of SERVICES) if (services[name].failing) failures[name] = serviceLine(name, services[name]);
  return {
    permissionHolder: 'error' in server ? null : (server.devices.find((d) => d.loopback)?.permissions?.holder ?? null),
    home: ctx.home,
    version: release.version,
    channel: release.channel ?? null,
    build,
    previous: linkedVersion(paths.previous) ?? null,
    interrupted: marker ?? null,
    interruption: interruption(ctx, marker),
    undone: undone(ctx),
    update: update(ctx, release.version),
    services,
    relay: relayStatus(ctx, 1500),
    server,
    snapshot: latestSnapshot(ctx),
    storage: storage(ctx),
    unattended: unattended(ctx, services.dispatcher.paired, failures),
    warnings,
  };
}

const STEPS: Record<UpdateRun['step'], (run: UpdateRun) => string> = {
  downloading: ({ to, download }) =>
    `正在下载 ${to}${download ? `（${MB(download.received)}，共 ${MB(download.size)}）` : ''}`,
  checking: ({ to }) => `正在检查 ${to}`,
  restarting: ({ to }) => `正在重启到 ${to}`,
  confirming: ({ to }) => `${to} 已经启动，正在确认`,
  reverting: ({ to, from }) => `${to} 没有成功，正在换回 ${from}`,
};
const KINDS: Record<UpdateRun['kind'], string> = { download: '下载', upgrade: '更新到', rollback: '回滚到' };

/** What is under way, or how the last one ended and what waits for the restart. */
export function updateLines({ run, ready }: HostStatus['update']): string[] {
  if (run?.state === 'running') return [`更新：${STEPS[run.step](run)}`];
  const waiting = ready ? [`更新：${ready} 已下载，等重启（运行 ${CLI} upgrade，或在网页上点「重启更新」）`] : [];
  // A download that went through is what waits; with nothing waiting it has been installed or dropped since.
  if (!run || (run.kind === 'download' && run.state === 'succeeded')) return waiting;
  const result = run.state === 'succeeded' ? '成功。' : run.state === 'cancelled' ? '已取消。' : `没有成功。${run.failure?.message ?? ''}`;
  const at = new Date(run.finishedAt ?? run.startedAt).toISOString();
  return [`上次${KINDS[run.kind]} ${run.to}（${at}）：${result}${run.log ? `日志 ${run.log}` : ''}`, ...waiting];
}

const MB = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function serviceLine(service: ServiceName, s: ServiceStatus): string {
  if (s.paired === false) return `dispatcher：没有运行，这台 Mac 还没有设置完。运行 ${CLI} setup`;
  if (s.failing)
    return `${service}：反复退出，没有正常运行（已自动重启 ${s.autoRestarts} 次，最近 ${s.lastAutoRestart ?? '未知'}）。原因在 ${CLI} logs ${service} 的最后几行`;
  if (s.foreign) return `${service}：没有运行。${foreignNotice(service, s.foreign)}`;
  const state = s.loaded ? `运行中${s.pid ? `（pid ${s.pid}）` : ''}` : '没有运行';
  const restarts = s.autoRestarts ? `，自动重启过 ${s.autoRestarts} 次（最近 ${s.lastAutoRestart ?? '未知'}）` : '';
  return `${service}：${state}${restarts}`;
}

function relayLine(relay: HostStatus['relay']): string {
  if ('error' in relay) return `中转：读不到（${relay.error}）`;
  if (relay.membership === 'joined')
    return `中转：已加入 ${relay.relayUrl ?? ''}，${relay.enabled ? relay.connection : `已关闭（${CLI} relay on 打开）`}`;
  if (relay.membership === 'revoked') return `中转：${REVOKED}`;
  return `中转：没有加入（${CLI} relay join，或在本机网页的「账号 → 连接新设备」继续）。${APPLY_CODE}`;
}

function serverLines(server: HostStatus['server']): string[] {
  if ('error' in server) return [`设备：读不到（${server.error}）`, `局域网入口：读不到（${server.error}）`];
  const devices = server.devices.map(
    (d) =>
      `  ${d.name}（${d.id}${d.loopback ? '，本机' : ''}）：${d.online ? '在线' : '离线'}，${d.version || '版本未知'}` +
      (d.readiness.state === 'ready'
        ? ''
        : `，${d.readiness.state}${d.readiness.reasons.length ? `：${d.readiness.reasons.map((r) => r.message).join('；')}` : ''}`),
  );
  const lan = server.listeners.lan;
  const lanLine = !lan
    ? `局域网入口：没有开（${CLI} config set server.web_bind <IP>）`
    : lan.listening
      ? `局域网入口：监听 http://${lan.host}:${lan.port}`
      : `局域网入口：没有监听上 ${lan.host}:${lan.port}（${lan.error ?? '原因未知'}）`;
  const entry = server.listeners.devices;
  const entryLine = !entry
    ? `子设备入口：没有开（${CLI} config set devices.bind <IP>）`
    : entry.listening
      ? `子设备入口：监听 ${entry.host}:${entry.port}`
      : `子设备入口：没有监听上 ${entry.host}:${entry.port}（${entry.error ?? '原因未知'}）`;
  return [
    `设备（库里已有 ${server.migrations} 条迁移）：${devices.length ? '' : '还没有'}`,
    ...devices,
    entryLine,
    lanLine,
  ];
}

export function renderStatus(s: HostStatus): string {
  const lines = [
    `Vibench ${s.version}（${s.channel ?? '未知'}通道，构建 ${s.build?.slice(0, 12) ?? '未知'}）`,
    `目录：${s.home}`,
    s.previous ? `上一个版本：${s.previous}（${CLI} rollback 回到它）` : '上一个版本：没有',
  ];
  for (const line of s.interruption) lines.push(`！${line}`);
  if (s.undone && !s.interrupted) lines.push(`上次的${s.undone.change}中断了，已在 ${s.undone.at} 退回 ${s.undone.version}`);
  lines.push(...updateLines(s.update));
  lines.push(serviceLine('server', s.services.server), serviceLine('dispatcher', s.services.dispatcher));
  const update = 'error' in s.server ? undefined : s.server.update;
  if (update && (update.checkedAt !== null || update.error)) {
    const last =
      update.checkedAt === null ? '尚未成功检查' : '上次成功检查 ' + new Date(update.checkedAt).toISOString();
    const available = update.latest
      ? '可以更新到 ' + update.latest.version + `，运行 ${CLI} upgrade`
      : update.waiting
        ? `${update.waiting.version} 已发布，正在等 ${programsFor(update.waiting.platforms)}`
        : update.error
          ? ''
          : '没有新版';
    lines.push('稳定版：' + [available, last, update.error].filter(Boolean).join('，'));
  }
  lines.push(relayLine(s.relay), ...serverLines(s.server));
  const permissions = 'error' in s.server ? null : s.server.devices.find((d) => d.loopback)?.permissions;
  if (permissions && s.permissionHolder?.path) {
    const names: Record<string, string> = {
      full_disk_access: '完全磁盘访问',
      accessibility: '辅助功能',
      screen_recording: '屏幕录制',
    };
    const missing = permissions.items.filter((i) => names[i.id] && i.status !== 'granted').map((i) => names[i.id]);
    lines.push(
      '授权记在 ' +
        s.permissionHolder.name +
        ' 名下（' +
        s.permissionHolder.path +
        '）' +
        (missing.length ? '，请在系统设置 → 隐私与安全性中检查并打开' + missing.join('、') : ''),
    );
  } else lines.push('授权记在谁名下：尚未查到');
  lines.push(
    s.snapshot
      ? `最近的升级快照：${s.snapshot.path}（${s.snapshot.at ?? '时间未知'}，${MB(s.snapshot.bytes)}）`
      : '最近的升级快照：没有',
    `backups/ 共 ${MB(s.storage.backupsBytes)}` +
      (s.storage.storeCopiesBytes
        ? `（其中会话数据的副本 ${MB(s.storage.storeCopiesBytes)}，和原来的共用磁盘空间，实际占用比这少）`
        : '') +
      (s.storage.failed.length
        ? `；退回时换下来的数据 ${s.storage.failed.map((f) => `${f.path}（${MB(f.bytes)}）`).join('、')}，确认不要了可以删`
        : ''),
  );
  for (const warning of s.warnings) lines.push(`config.toml：${warning}`);
  const problems = s.unattended.problems;
  lines.push(problems.length ? '要处理：' : '无人值守的条件都满足。', ...problems.map((p) => `  - ${p}`));
  return lines.join('\n') + '\n';
}
