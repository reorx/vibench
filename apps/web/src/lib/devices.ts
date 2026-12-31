import type {
  Device,
  DeviceAgent,
  DeviceCheck,
  DeviceReadiness,
  PairingStatus,
} from './api/types.ts';
import { dayLabel, formatClock, formatWhen } from './format.ts';
import { processSummaryText } from './monitor.ts';

// What the devices page says about a device (kb/docs/server-api.md 设备, 设备详情与检查清单, 设备
// Agent 最近一次已知额度): the name told apart from devices of the same name, its readiness and
// upgrade, its agents' accounts and last known quota, the checks, whether it can be removed, and what
// adding a new one waits for. The server works the states out; this only puts them into words.

/**
 * A short tag for each device whose name another device shares (A3): the last four characters of a
 * paired device's id. Devices with a name of their own get none.
 */
export function deviceTags(devices: Device[]): Map<string, string> {
  const byName = new Map<string, Device[]>();
  for (const device of devices) byName.set(device.name, [...(byName.get(device.name) ?? []), device]);
  const tags = new Map<string, string>();
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const short = same.map((device) => shortDeviceId(device.id));
    const distinct = new Set(short).size === short.length;
    same.forEach((device, index) => tags.set(device.id, distinct ? short[index]! : withoutPrefix(device.id)));
  }
  return tags;
}

/** Whether the device is a Mac: only a Mac has 系统授权, and only its memory is described the macOS way. */
export function isMac(device: Pick<Device, 'os'>): boolean {
  return device.os === 'darwin';
}

/** The machine itself in a sentence about it, with what follows: a Latin word is set off by a space. */
export function thisMachine(device: Pick<Device, 'os'>, rest: string): string {
  return isMac(device) ? `这台 Mac ${rest}` : `这台机器${rest}`;
}

/** What to know about the memory figures of this system. */
export function memoryNote(device: Pick<Device, 'os'>): string {
  return isMac(device)
    ? '已用不含文件缓存。macOS 会把空闲内存拿去缓存和压缩，已用常年接近用满，要不要紧看内存压力。'
    : '已用不含能随时让出来的缓存。';
}

/** A paired device's id is `dsp_` and a ULID, whose end is random; an older device's id is `dsp_` and its host name. */
export function shortDeviceId(id: string): string {
  const rest = withoutPrefix(id);
  return rest.length > 12 ? rest.slice(-4) : rest;
}

function withoutPrefix(id: string): string {
  return id.startsWith('dsp_') ? id.slice(4) : id;
}

export function readinessText(readiness: DeviceReadiness): string {
  if (readiness.state === 'ready') return '就绪';
  if (readiness.state === 'blocked') return `${readiness.reasons.length} 项阻塞`;
  return '待初始化';
}

/**
 * What to do when the device did not come back with a new version: run the install command again on
 * a Mac added with it (it upgrades itself), update it the way it always was on one that does not.
 */
export function upgradeAdvice(device: Device): 'reinstall' | 'manual' {
  return device.autoUpdate ? 'reinstall' : 'manual';
}

export function canBorrowProxy(device: Device): boolean {
  return (
    device.autoUpdate &&
    !!device.claudeProxy &&
    device.claudeProxy !== 'none' &&
    (device.os === 'linux' || (isMac(device) && device.arch === 'x64'))
  );
}

export function upgradeMessage(device: Device) {
  const { upgrade } = device;
  if (!upgrade) return null;
  if (upgrade.state === 'upgrading')
    return { kind: upgrade.downloadFailed ? 'borrowing' : 'normal', title: '升级中', line: '升级中' };
  if (!upgrade.downloadFailed) return { kind: 'normal', title: '升级未完成', line: '升级未完成' };
  const line = '升级未完成 · 连不上 GitHub';
  const title = '连不上 GitHub，没下载到新程序';
  if (!canBorrowProxy(device)) return { kind: 'unconfigured', title, line };
  if (upgrade.downloadFailed === 'proxy') return { kind: 'failed', title: '直连和借用代理都没下载到新程序', line };
  return { kind: device.updateProxyAllowed ? 'timeout' : 'ask', title, line };
}

/** After this long without a compatible hello, the server reads an upgrade as incomplete. */
export const UPGRADE_DEADLINE_MS = 10 * 60_000;

/**
 * When to read the device again because its upgrade may have turned incomplete: the server works it
 * out when read and pushes nothing at the boundary.
 */
export function upgradeRefreshAt(upgrade: Device['upgrade']): number | null {
  if (upgrade?.state !== 'upgrading') return null;
  return Date.parse(upgrade.since) + UPGRADE_DEADLINE_MS;
}

export function proxyText(claudeProxy: string | null): string {
  if (claudeProxy === 'none') return '不走代理';
  return claudeProxy ?? '未上报';
}

export function accountText(account: DeviceAgent['account']): string {
  if (!account) return '账号未知';
  return account.plan ? `${account.label} · ${account.plan}` : account.label;
}

/** Agents with quota windows. Pi has none: its providers are paid for by their own keys and accounts. */
export function reportsQuota(agent: string): boolean {
  return Object.hasOwn(FIXED_WINDOWS, agent);
}

export function quotaAgents(device: Device, apiConfigured = false) {
  return device.agents.filter(
    (agent) =>
      reportsQuota(agent.agent) &&
      (agent.authenticated || (agent.agent === 'claude' && apiConfigured && agent.installed)),
  );
}

export const AGENT_NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
  pi: 'Pi',
};

/** The agents' names where there is little room. */
const SHORT_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', pi: 'Pi' };

export function agentShortName(agent: string): string {
  return SHORT_NAMES[agent] ?? agent;
}

/** Codex's one plan whose name it reports as a code; the others are the plan's own word. */
const PLAN_NAMES: Record<string, string> = { prolite: 'Pro Lite' };

/** The plan in the agent's own word, without the agent's name in front (Claude Max: Max). */
export function agentPlan({ agent, account }: Pick<DeviceAgent, 'agent' | 'account'>): string | undefined {
  const plan = account?.plan?.replace(new RegExp(`^${agentShortName(agent)}\\s+`, 'i'), '');
  return plan && (PLAN_NAMES[plan] ?? plan);
}

export interface QuotaWindowView {
  key: string;
  label: string;
  /** The model whose own limit it is, in lower case; null when it is for all of the agent's models. */
  model: string | null;
  /**
   * `known`: how much is left is known. `unknown`: the window was reported, not how much was used.
   * `expired`: it was reset, and nothing was heard since. `unreported`: the agent no longer reports it, or never did.
   */
  state: 'known' | 'unknown' | 'expired' | 'unreported';
  /** The share left in whole percent, when it is known; 0 only when it is used up. */
  left: number | null;
  /** `low`: little left, or the agent itself warns. null when what is left is not known. */
  level: 'ok' | 'low' | 'out' | null;
  resetsAt: string | null;
  observedAt: string | null;
  /** Not heard of for over an hour. */
  old: boolean;
  /** Drawn pale: the number may not hold now. A warning stays, what is left only shrinks before the reset. */
  faded: boolean;
  /** What to say in place of a number. */
  note: string | null;
  /** How old the number is, when the agent's others are newer. */
  ageNote: string | null;
}

export interface QuotaView {
  /** `empty`: no data yet, which is not a zero. */
  kind: 'empty' | 'windows';
  offline: boolean;
  /** When the agent last reported any window. */
  observedAt: string | null;
  /** Nothing was heard from the agent for over an hour. */
  old: boolean;
  windows: QuotaWindowView[];
}

/**
 * Past this an agent's number is old. With one of its sessions at work 99% of Claude's were under 33 minutes old
 * (kb/plans/2026-12-16-topbar-quota): an hour without one means no session on the device uses it.
 */
const OLD_MS = 3600_000;

/** With this much left or less, a window is nearly used up. */
const LOW_LEFT = 10;

/** Claude's rate limit status when a window is close to its limit; Codex has none. */
const NEAR_LIMIT_STATUS = 'allowed_warning';

/** The windows an agent is always said to have: the five hours and the seven days. */
const FIXED_WINDOWS: Record<string, string[]> = {
  agy: ['gemini-5h', 'gemini-weekly'],
  claude: ['five_hour', 'seven_day'],
  codex: ['codex:300', 'codex:10080'],
};

/**
 * What is left of an agent's quota at `now`, as every page says it. Only what its sessions reported is known
 * (the server never asks), so a number can be old; the reset is worked out here, nothing is pushed at it.
 */
export function quotaView(
  { agent, quota }: { agent: string; quota: DeviceAgent['quota'] },
  now: number,
): QuotaView {
  const { offline, windows } = quota;
  if (!windows.length) return { kind: 'empty', offline, observedAt: null, old: false, windows: [] };
  const name = agentShortName(agent);
  const observedAt = windows.map((window) => window.observedAt).reduce((a, b) => (Date.parse(a) < Date.parse(b) ? b : a));
  const old = isOld(observedAt, now);
  const fixed = FIXED_WINDOWS[agent] ?? [];
  const order = [...fixed, ...CLAUDE_MODEL_WINDOWS];
  const place = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  const rows = windows.map((window): QuotaWindowView => {
    const row = {
      key: window.window,
      ...windowName(window.window),
      left: null,
      level: null,
      resetsAt: window.resetsAt,
      observedAt: window.observedAt,
      old: isOld(window.observedAt, now),
      faded: false,
      note: null,
      ageNote: null,
    };
    const reset = window.resetsAt === null ? Number.POSITIVE_INFINITY : Date.parse(window.resetsAt);
    if (reset <= now)
      // Another window was reported after this one's reset and this one was not: the agent dropped it.
      return Date.parse(observedAt) > reset
        ? { ...row, state: 'unreported', note: `${name} 没有报告` }
        : { ...row, state: 'expired', note: `已经重置，${name} 下次回复后更新` };
    if (window.usedPercent === null && !window.exhausted) return { ...row, state: 'unknown', note: '用量未知' };
    const left = window.exhausted ? 0 : Math.min(100, Math.max(1, 100 - Math.round(window.usedPercent!)));
    const level = window.exhausted ? 'out' : left <= LOW_LEFT || window.status === NEAR_LIMIT_STATUS ? 'low' : 'ok';
    return {
      ...row,
      state: 'known',
      left,
      level,
      faded: offline || (row.old && level === 'ok'),
      ageNote: row.old && !old && !offline ? `${quotaAge(window.observedAt, now)}的数字` : null,
    };
  });
  for (const key of fixed)
    if (!rows.some((row) => row.key === key))
      rows.push({
        key,
        ...windowName(key),
        state: 'unreported',
        left: null,
        level: null,
        resetsAt: null,
        observedAt: null,
        old: false,
        faded: false,
        note: `${name} 没有报告`,
        ageNote: null,
      });
  return { kind: 'windows', offline, observedAt, old, windows: rows.sort((a, b) => place(a.key) - place(b.key)) };
}

/** Said on every page where an agent has no number yet. */
export function noQuotaYet(agent: string): string {
  const name = agentShortName(agent);
  return `还没有收到过数字，不代表用完了。${name} 回复一次后就有`;
}

function isOld(observedAt: string, now: number): boolean {
  return now - Date.parse(observedAt) > OLD_MS;
}

/** "刚刚", "2 分钟前", "6 小时前" today, then the day and the clock: "昨天 21:40 ". */
function quotaAge(iso: string, now: number): string {
  const today = new Date(now);
  const ago = now - Date.parse(iso);
  if (ago < OLD_MS) return formatWhen(iso, today);
  return dayLabel(new Date(iso), today) === '今天' ? `${Math.floor(ago / 3600_000)} 小时前` : clockOfDay(iso, today);
}

/** The clock, after the day when it is not today; ends in a space, for the word after it. */
function clockOfDay(iso: string, today: Date): string {
  const day = dayLabel(new Date(iso), today);
  return `${day === '今天' ? '' : `${day} `}${formatClock(iso)} `;
}

/** "2 分钟前更新", "昨天 21:40 更新"; for a device that is offline always the clock. */
export function quotaUpdated(observedAt: string, now: number, offline = false): string {
  return `${offline ? clockOfDay(observedAt, new Date(now)) : quotaAge(observedAt, now)}更新`;
}

/**
 * Claude's windows for one model. `seven_day_overage_included` came only from sessions of Fable
 * (kb/plans/2026-12-16-topbar-quota): that it is Fable's own seven days is inferred.
 */
const CLAUDE_WINDOWS: Record<string, { label: string; model: string | null }> = {
  'gemini-5h': { label: '5 小时', model: null },
  'gemini-weekly': { label: '7 天', model: null },
  five_hour: { label: '5 小时', model: null },
  seven_day: { label: '7 天', model: null },
  seven_day_overage_included: { label: '7 天 · Fable', model: 'fable' },
  seven_day_opus: { label: '7 天 · Opus', model: 'opus' },
  seven_day_sonnet: { label: '7 天 · Sonnet', model: 'sonnet' },
};
const CLAUDE_MODEL_WINDOWS = Object.keys(CLAUDE_WINDOWS).filter((key) => CLAUDE_WINDOWS[key]!.model !== null);

/** A quota in a sentence: 「Claude 的 7 天额度」, a model's own 「Claude 的「7 天 · Fable」额度」. */
export function quotaName(agent: string, window: string): string {
  const { label, model } = windowName(window);
  return `${agentShortName(agent)} 的${model === null ? ` ${label}` : `「${label}」`}额度`;
}

/** Claude's window names, and Codex's `<limitId>:<minutes>`; anything else as it came, taken for a limit of its own. */
function windowName(window: string): { label: string; model: string | null } {
  const claude = CLAUDE_WINDOWS[window];
  if (claude) return claude;
  const codex = /^(.+):(\d+)$/.exec(window);
  if (!codex) return { label: window, model: window };
  const [, limitId, minutes] = codex;
  const span = minutesText(Number(minutes));
  return limitId === 'codex' ? { label: span, model: null } : { label: `${span} · ${limitId}`, model: limitId! };
}

function minutesText(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

const CHECK_STATUS: Record<string, string> = { pass: '通过', missing: '缺失', fail: '失败', na: '不适用' };

export function checkStatusText(check: DeviceCheck): string {
  return CHECK_STATUS[check.status] ?? check.status;
}

/**
 * A check's fix is a command to copy (`brew install rsync`) or, when written in Chinese, what to do
 * (系统设置 → 通用 → 共享 → 远程登录).
 */
export function fixIsCommand(fix: string): boolean {
  return !/[\u3000-\u9fff\uff00-\uffef]/.test(fix);
}

/**
 * The time most checks were checked at (and whether that result is old), said once above the list;
 * a check from another time says its own.
 */
export function checksTime(checks: DeviceCheck[]): { checkedAt: string | null; stale: boolean } {
  const counts = new Map<string, number>();
  for (const check of checks) {
    if (check.checkedAt === null) continue;
    const key = `${check.checkedAt}|${check.stale}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!top) return { checkedAt: null, stale: false };
  const [checkedAt, stale] = top.split('|');
  return { checkedAt: checkedAt!, stale: stale === 'true' };
}

/** Times less than a minute apart belong to one run of the checks (the tools, then each agent). */
const SAME_RUN_MS = 60_000;

/** Whether a check says its own time instead of the one above the list. */
export function ownCheckTime(check: DeviceCheck, common: { checkedAt: string | null; stale: boolean }): boolean {
  if (check.checkedAt === null || common.checkedAt === null) return check.checkedAt !== common.checkedAt;
  if (check.stale !== common.stale) return true;
  return Math.abs(Date.parse(check.checkedAt) - Date.parse(common.checkedAt)) >= SAME_RUN_MS;
}

/** The checks against a master: `master:<id>:ssh` and `master:<id>:repo:<absolute path>`. */
export function masterCheckTarget(id: string): { masterId: string; repo: string | null } | null {
  const match = /^master:([^:]+):(ssh|repo:(.*))$/.exec(id);
  if (!match) return null;
  return { masterId: match[1]!, repo: match[3] ?? null };
}

/** Why a device cannot be removed: its projects' code is on it. */
export function removalBlock(device: Device): string | null {
  if (device.masterOf.length === 0) return null;
  return `这台设备是 ${device.masterOf.length} 个项目的主设备，项目的代码在它上面，不能移除。`;
}

/**
 * What the SSH address field starts with: the address saved, or the server's suggestion (the user of
 * the device's HOME at its host name) when there is none. Nothing is guessed when the server has none.
 */
export function sshTargetPrefill(device: Device): string {
  return device.sshTarget ?? device.sshTargetSuggestion ?? '';
}

const SSH_TARGET = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*(?::([0-9]{1,5}))?$/;

/** The server's own rule for an SSH address, checked before sending so the field can say at once. */
export function sshTargetProblem(value: string): string | null {
  const match = SSH_TARGET.exec(value);
  if (!match) return 'SSH 地址应为 user@host[:port]';
  const port = match[1];
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return 'SSH 端口应为 1–65535';
  return null;
}

/** The time left on a pairing code as mm:ss, or null once it has expired. */
export function pairingRemaining(expiresAt: string, now: number): string | null {
  const seconds = Math.ceil((Date.parse(expiresAt) - now) / 1000);
  if (seconds <= 0) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

/**
 * The device a pairing brought in, as the server says which device used one of the codes made
 * (GET /api/devices/pairings/:id): `paired` once a code is used, `connected` once that device is
 * listed online. A device that shows up in the list on its own is not it.
 */
export function pairedDevice(
  statuses: PairingStatus[],
  devices: Device[],
): { paired: string | null; connected: string | null } {
  // An earlier redeemed code may never connect; it must not hide a later successful pairing.
  const connected =
    statuses.find((status) => devices.some((device) => device.id === status.deviceId && device.online))?.deviceId ??
    null;
  const paired = connected ?? statuses.find((status) => status.deviceId !== null)?.deviceId ?? null;
  return { paired, connected };
}

/**
 * The devices list's line on what runs there: the processes of its latest sample, or, before one
 * (just connected, the server just restarted), the sessions the server has as running. null: nothing.
 */
export function processesLine(device: Device): string | null {
  if (device.processes === null) return device.runningSessions > 0 ? `${device.runningSessions} 个会话在运行` : null;
  return device.processes.count > 0 ? processSummaryText(device.processes) : null;
}

/** "2 个未归属" when processes of no live session run there. */
export function unattributedLine(device: Device): string | null {
  const count = device.processes?.unattributed ?? 0;
  return count > 0 ? `${count} 个未归属` : null;
}
