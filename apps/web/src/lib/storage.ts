import type {
  StorageCategory,
  StorageDevice,
  StorageError,
  StorageItem,
  StorageOwner,
  StorageResult,
  StorageTotals,
} from './api/types.ts';
import { AGENT_NAMES } from './devices.ts';
import { dayLabel, formatClock } from './format.ts';

// What the storage page says (kb/plans/2026-12-16-artifact-versions-and-storage/storage-page.md): the server
// sends kinds and bytes, every word and every comparison is made here.

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;
const STALE_MS = 3600_000;

/** The order and the colours are fixed: the bar, the list and the chart all follow it, whatever the sizes. */
export const CATEGORIES: ReadonlyArray<{ key: StorageCategory; name: string; note: string }> = [
  { key: 'backup', name: '备份', note: '数据库副本、手工备份和损坏的库文件' },
  { key: 'worktree', name: 'worktree', note: 'Vibench 为 Issue 和 Coordinator 建的代码目录' },
  { key: 'session', name: '会话', note: 'Coordinator 和 Issue 的对话记录' },
  { key: 'program', name: '程序', note: '安装的 Vibench 版本' },
  { key: 'file', name: '文件', note: 'Artifact、附件和 Issue 的产物' },
  { key: 'other', name: '其他数据', note: '其余的记录，还有日志' },
];

/** 1 GB is 1024 MB; GB from 1000 MB on, so that no size has four digits before its unit. */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 KB';
  const kb = Math.round(bytes / KB);
  if (kb < 1) return '不到 1 KB';
  if (kb < 1024) return `${kb} KB`;
  const mb = Math.round(bytes / MB);
  if (mb < 1000) return `${mb} MB`;
  const gb = (bytes / GB).toFixed(1);
  return `${Number(gb) < 100 ? gb : Math.round(bytes / GB)} GB`;
}

export function formatChange(bytes: number, before: number): string {
  const change = bytes - before;
  if (Math.abs(change) < MB) return '没变';
  return `${change > 0 ? '多' : '少'} ${formatBytes(Math.abs(change))}`;
}

/** 刚刚, 今天 23:44, 昨天 22:10, 12月10日 08:00. */
export function resultWhen(at: string, now: Date): string {
  const date = new Date(at);
  if (now.getTime() - date.getTime() < 60_000) return '刚刚';
  return `${dayLabel(date, now)} ${formatClock(at)}`;
}

/** A path as the user would type it: the home directory as ~. */
export function shortPath(path: string): string {
  return path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
}

// ---- a device ----

export type StorageMode = 'ready' | 'measuring' | 'failed' | 'offline' | 'first' | 'firstFailed' | 'never';

export function storageMode(device: StorageDevice): StorageMode {
  if (!device.online) return device.result ? 'offline' : 'never';
  if (!device.result) return device.error && !device.measuring ? 'firstFailed' : 'first';
  if (device.measuring) return 'measuring';
  return device.error ? 'failed' : 'ready';
}

/** Whether opening the page measures the device again by itself. */
export function needsMeasure(device: StorageDevice, now: Date): boolean {
  if (!device.online || device.measuring) return false;
  return device.result === null || now.getTime() - Date.parse(device.result.at) > STALE_MS;
}

/** The sum of what was counted, with 至少 in front when something could not be. */
export function totalSize(device: StorageDevice, result: StorageResult): string {
  return (lostNote(categoryRows({ ...device, result })) ? '至少 ' : '') + formatBytes(result.totalBytes);
}

/** Beside a device's name. */
export function tabSize(device: StorageDevice): string {
  if (device.result) return totalSize(device, device.result) + (device.online ? '' : ' · 离线');
  if (!device.online) return '离线';
  return storageMode(device) === 'first' ? '正在计算' : '没有算出来';
}

/** Why a whole measurement came to nothing. */
export function failureWords(device: StorageDevice): string {
  if (device.error === 'timeout') return `${device.name} 在 2 分钟内没有回答`;
  if (device.error === 'denied') return `${device.name} 没有权限读取 Vibench 的目录`;
  return `${device.name} 中途出错，没有算完`;
}

// ---- the categories and what is in them ----

interface EachRow {
  name: string;
  /** null: it could not be measured. */
  bytes: number | null;
}

export interface ItemRow {
  id: string;
  name: string;
  detail: string;
  /** null: it could not be measured. */
  bytes: number | null;
  /** Some of it could not be measured: the size is of the rest. */
  partly: boolean;
  problem: string | null;
  /** The backups, versions or small directories it stands for. */
  each: EachRow[];
  /** The Issue a worktree belongs to, or the Coordinator that has it on record. */
  owner?: StorageOwner;
}

export interface CategoryRow {
  key: StorageCategory;
  name: string;
  note: string;
  bytes: number;
  /** all: nothing of it was measured; some: part of it. */
  lost: 'none' | 'some' | 'all';
  lostCount: number;
  /** The last whole size of a category that came to nothing. */
  previous: string | null;
  items: ItemRow[];
}

/** A directory the page does not know is named on its own from this size on, else it is among the small ones. */
const OWN_ROW = 10 * MB;

export function categoryRows(device: StorageDevice, today?: string): CategoryRow[] {
  const result = device.result;
  if (!result) return [];
  return CATEGORIES.flatMap(({ key, name, note }) => {
    const items = itemRows(
      result.items.filter((item) => item.category === key && (item.bytes > 0 || item.error)),
      result,
    );
    if (items.length === 0) return [];
    const lostCount = items.filter((item) => item.bytes === null || item.partly).length;
    const bytes = result.categories[key];
    const lost = lostCount === 0 ? 'none' : bytes === 0 ? 'all' : 'some';
    const previous = lost === 'all' ? previousSize(device, key, today) : null;
    return [{ key, name, note, bytes, lost, lostCount, previous, items }];
  });
}

function previousSize(device: StorageDevice, key: StorageCategory, today = ''): string | null {
  const day = device.history.findLast(({ categories }) => categories !== null);
  if (!day) return null;
  const label = day.date === today ? '今天' : day.date === shiftDate(today, -1) ? '昨天' : shortDate(day.date) + ' ';
  return `${label}算出来是 ${formatBytes(day.categories![key])}`;
}

/** What the total leaves out; null when it is whole. */
export function lostNote(rows: CategoryRow[]): string | null {
  const lost = rows.filter((row) => row.lost !== 'none');
  if (lost.length === 0) return null;
  const said = lost.map((row) => `${row.name} ${row.lost === 'all' ? '' : `有 ${row.lostCount} 项`}没有算出来`);
  return `${said.join('，')}，没有加进来。`;
}

function itemRows(items: StorageItem[], result: StorageResult): ItemRow[] {
  const small = (item: StorageItem) => item.kind === 'other' && !item.error && item.bytes < OWN_ROW;
  const rows = items.filter((item) => !small(item)).map((item, index) => itemRow(item, index, result));
  if (items[0]?.category === 'worktree') rows.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1));
  const rest = items.filter(small);
  if (rest.length === 0) return rows;
  return [
    ...rows,
    {
      id: 'small',
      name: '配置和其余的小目录',
      detail: '',
      bytes: rest.reduce((sum, { bytes }) => sum + bytes, 0),
      partly: false,
      problem: null,
      each: bySize(rest.map(({ path = '', bytes }) => ({ name: within(path, result.root), bytes }))),
    },
  ];
}

function itemRow(item: StorageItem, index: number, result: StorageResult): ItemRow {
  const listed = item.category === 'backup' || item.kind === 'version';
  // A backup moved to another disk leaves a link behind, which takes nothing.
  const parts = listed ? (item.parts ?? []).filter((part) => part.bytes > 0 || part.error) : [];
  const owner = item.kind === 'worktree' ? item.parts?.[0]?.owner : undefined;
  // The files of the device's session store are there with their size; only what is inside was not read.
  const unread = item.kind === 'deviceStore' && item.error !== undefined && item.bytes > 0;
  return {
    id: `${item.kind}:${item.path ?? index}`,
    name: itemName(item, parts.length, owner),
    detail: itemDetail(item, parts, result, owner),
    bytes: item.error && item.bytes === 0 ? null : item.bytes,
    partly: item.error !== undefined && item.bytes > 0 && !unread,
    problem: unread ? '只有文件的大小，没能读出里面的内容' : item.error ? itemProblem(item, parts) : null,
    each: bySize(
      parts.map(({ path, bytes, current, error }) => ({
        name: basename(path) + (current ? '，正在用' : ''),
        bytes: error && bytes === 0 ? null : bytes,
      })),
    ),
    owner,
  };
}

function itemName(item: StorageItem, parts: number, owner: StorageOwner | undefined): string {
  switch (item.kind) {
    case 'upgradeBackup':
      return '升级时留的数据库副本';
    case 'manualBackup':
      return '手工和回滚时留的副本';
    case 'serverBackup':
      return 'Server 数据库的旧副本';
    case 'deviceBackup':
      return '设备会话库的备份和旧文件';
    case 'worktree':
      return owner ? (owner.worktree?.name ?? ownerTitle(owner)) : shortPath(item.path ?? '');
    case 'deviceStore':
      return '设备会话库';
    case 'replica':
      return 'Server 里的会话副本';
    case 'legacy':
      return '旧版 Issue 的会话';
    case 'version':
      return `安装的版本，${parts || item.count} 个`;
    case 'bin':
      return '命令行和后台程序';
    case 'artifact':
      return `Artifact，${item.count} 个`;
    case 'coordinatorAttachment':
      return `你发给 Coordinator 的附件，${item.count} 个`;
    case 'issueFile':
      return `Issue 的附件和产物，${item.count} 个`;
    case 'deviceAttachment':
      return '放在设备上给 Agent 读的附件';
    case 'serverOther':
      return 'Server 数据库的其余部分';
    case 'freePages':
      return `${item.path ? 'Server 数据库' : '设备会话库'}里空着待用的部分`;
    case 'logs':
      return '日志';
    case 'other':
      return shortPath(item.path ?? '');
  }
}

type Part = NonNullable<StorageItem['parts']>[number];

function itemDetail(
  item: StorageItem,
  parts: Part[],
  { store, server, root }: StorageResult,
  owner: StorageOwner | undefined,
): string {
  // A directory configured outside the root says where it is.
  const outside = item.path && !item.path.startsWith(root + '/') ? shortPath(item.path) : null;
  switch (item.kind) {
    case 'upgradeBackup':
    case 'manualBackup':
    case 'serverBackup':
      return said(item.keepCount ? `只留最近 ${item.keepCount} 份，升级时自动清理` : '不会自动清理', folder(parts));
    case 'deviceBackup':
      // The report groups all sessions.sqlite.* files and does not identify the Dispatcher version.
      return said(
        '新版 Dispatcher 每次成功打开会话库后，只留最近一份迁移备份。未升级的设备保留全部迁移备份。手工改名的文件和损坏的库文件不会自动清理。',
        folder(parts),
      );
    case 'version':
      return said(item.keepCount ? `只留最近 ${item.keepCount} 个，升级时自动清理` : null, folder(parts));
    case 'worktree':
      if (owner) return said(owner.projectName, worktreeMaker(owner), owner.ended ? '已结束' : null, outside);
      return item.error ? '' : '没有对应的 Issue 或 Coordinator';
    case 'deviceStore': {
      if (!store) return '';
      if (item.count === 0) return '这台设备上还没有会话，只有空的数据库';
      const cleared = item.keepDays ? `，会话结束 ${item.keepDays} 天后清理` : '';
      const lines = item.detailKeepDays ? `，${linesOnly(item.detailKeepDays)}` : '';
      return `原始事件 ${formatBytes(store.eventBytes)}${cleared}；整理后的时间线 ${formatBytes(store.itemBytes)}${lines}`;
    }
    case 'replica':
      return item.detailKeepDays ? `网页显示用。${linesOnly(item.detailKeepDays)}` : '网页显示用，不会自动清理';
    case 'legacy':
      return '改用设备会话库之前的会话，不会自动清理';
    case 'artifact':
      return item.keepDays ? `Coordinator 结束 ${item.keepDays} 天后清理内容` : '';
    case 'serverOther':
      if (!server) return '';
      return `数据库文件共 ${formatBytes(server.bytes)}，其中会话 ${formatBytes(server.sessionBytes)} 和文件 ${formatBytes(server.fileBytes)} 已经算在「会话」和「文件」里`;
    case 'freePages':
      return '删掉旧数据以后空出来的，以后会接着用';
    case 'bin':
    case 'logs':
      return item.path ? shortPath(item.path) : '';
    default:
      return outside && item.kind !== 'other' ? outside : '';
  }
}

/** Who made the worktree of a Coordinator; null: it is an Issue's. */
function worktreeMaker({ worktree, title }: StorageOwner): string | null {
  if (!worktree) return null;
  const coordinator = `Coordinator「${title || '没有标题'}」`;
  return worktree.worker === null ? `${coordinator}建的` : `${coordinator}的 ${worktree.worker} 建的`;
}

const linesOnly = (days: number) => `${days} 天没再用过的会话，只留每一步的摘要`;

const PROBLEMS: Record<StorageError, (what: string) => string> = {
  timeout: (what) => `读取 ${what} 超过 60 秒，停下了`,
  denied: (what) => `没有权限读取 ${what}`,
  unavailable: (what) => `读不到 ${what}`,
};

function itemProblem(item: StorageItem, parts: Part[]): string {
  const failed = parts.filter((part) => part.error);
  const path = failed[0]?.path ?? item.path;
  const what = item.kind === 'serverOther' ? 'Server 的数据库' : path ? shortPath(path) : '设备会话库';
  const more = failed.length > 1 ? `，另有 ${failed.length - 1} 份也没有算出来` : '';
  const before = item.previousBytes === undefined ? '' : `。上次是 ${formatBytes(item.previousBytes)}`;
  return PROBLEMS[item.error!](what) + more + before;
}

const said = (...words: Array<string | null>) => words.filter((word) => word !== null && word !== '').join(' · ');
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const within = (path: string, root: string) => (path.startsWith(root + '/') ? path.slice(root.length + 1) : path);
const bySize = (rows: EachRow[]) => rows.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1));

/** The directory all of them are in; null when there is no single one. */
function folder(parts: Part[]): string | null {
  const folders = new Set(parts.map(({ path }) => path.slice(0, path.lastIndexOf('/'))));
  return folders.size === 1 ? shortPath([...folders][0]!) : null;
}

// ---- the agents' own records, and who takes the most ----

const AGENT_FOLDERS: Record<string, string> = {
  claude: '~/.claude',
  codex: '~/.codex',
  agy: '~/.gemini/antigravity-cli',
  pi: '~/.pi/agent',
};

export function agentRows(result: StorageResult): Array<{ name: string; detail: string; bytes: number | null }> {
  const order = Object.keys(AGENT_FOLDERS);
  const place = (agent: string) => (order.includes(agent) ? order.indexOf(agent) : order.length);
  return [...result.agents]
    .sort((a, b) => place(a.agent) - place(b.agent))
    .map(({ agent, count, missing, bytes }) => ({
      name: AGENT_NAMES[agent] ?? agent,
      detail: said(
        `${count} 个会话${missing > 0 ? `，其中 ${missing} 个找不到记录，没有算进来` : ''}`,
        AGENT_FOLDERS[agent] ?? null,
      ),
      bytes: missing === count ? null : bytes,
    }));
}

export const ownerTitle = (owner: StorageOwner) =>
  `${owner.number === null ? '' : `#${owner.number} `}${owner.title || '没有标题'}`;

export const ownerDetail = (owner: StorageResult['largest'][number]) =>
  said(
    `会话 ${formatBytes(owner.sessionBytes)}，文件 ${formatBytes(owner.fileBytes)}`,
    owner.projectName,
    owner.ended ? '已结束' : null,
  );

// ---- the last 7 days ----

export interface StorageDay {
  date: string;
  label: string;
  /** before: earlier than the first record shown; gap: not measured that day; part: only an incomplete result. */
  kind: 'day' | 'before' | 'gap' | 'part';
  categories: StorageTotals | null;
}

const shortDate = (date: string) => date.slice(5);

/** A calendar date some days away. Worked out in UTC, where every day has 24 hours. */
function shiftDate(date: string, days: number): string {
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(time) ? '' : new Date(time + days * 86_400_000).toISOString().slice(0, 10);
}

/** Seven places ending with the server's today; a day without a record keeps its place, empty. */
export function lastDays(today: string, history: StorageDevice['history']): StorageDay[] {
  const held = new Map(history.map((day) => [day.date, day.categories]));
  const dates = Array.from({ length: 7 }, (_, i) => shiftDate(today, i - 6));
  const first = dates.findIndex((date) => held.has(date));
  return dates.map((date, i) => {
    const categories = held.get(date) ?? null;
    const kind = categories ? 'day' : held.has(date) ? 'part' : first === -1 || i < first ? 'before' : 'gap';
    return { date, label: date === today ? '今天' : shortDate(date), kind, categories };
  });
}

export const dayTotal = (totals: StorageTotals) => CATEGORIES.reduce((sum, { key }) => sum + totals[key], 0);

/**
 * The table under the chart. Nothing picked: the last day with a record against the first one. A day picked:
 * that day against the one with a record before it. null when there is no day to show.
 */
export function compareDays(days: StorageDay[], picked: string | null) {
  const held = days.flatMap(({ date, label, categories }) => (categories ? [{ date, label, categories }] : []));
  const shown = picked === null ? held.at(-1) : held.find((day) => day.date === picked);
  if (!shown) return null;
  const before = held.filter((day) => day.date < shown.date);
  const base = (picked === null ? before[0] : before.at(-1)) ?? null;
  const changes = CATEGORIES.map(({ key }) => (base ? shown.categories[key] - base.categories[key] : 0));
  const most = Math.max(...changes);
  const rows = CATEGORIES.flatMap(({ key, name }, i) => {
    const bytes = shown.categories[key];
    if (bytes === 0 && !base?.categories[key]) return [];
    const change = base ? formatChange(bytes, base.categories[key]) : null;
    const tone = changes[i]! < MB ? 'quiet' : i === changes.indexOf(most) ? 'most' : 'plain';
    return [{ key, name, bytes, change, tone }];
  });
  const total = dayTotal(shown.categories);
  return { shown, base, rows, total, totalChange: base && formatChange(total, dayTotal(base.categories)) };
}

/** What a picked day without a column says in place of the table. */
export function dayMessage(day: StorageDay): string | null {
  const today = day.label === '今天';
  if (day.kind === 'part')
    return today
      ? '今天的结果不完整，没有画进来。重新算出完整的结果以后会补上。'
      : `${day.label} 的结果不完整，没有画进来。`;
  if (day.kind === 'gap')
    return today ? '今天还没有记录，算过以后会补上。' : `${day.label} 没有记录，这台设备那天没有算过。`;
  return null;
}

/**
 * Why the places before the first column are empty. Whether nothing was kept yet or the device was away
 * then, the server does not say, so this says only where the records start.
 */
export function historyNote(days: StorageDay[]): string | null {
  const held = days.filter(({ kind }) => kind === 'day');
  const first = held[0];
  if (!first) return null;
  if (held.length === 1)
    return first.label === '今天'
      ? '目前只有今天的记录，每天记一次。从明天起，下面会写每一类多了多少。'
      : `目前只有 ${first.label} 的记录，每天记一次。`;
  return first === days[0] ? null : `从 ${first.label} 开始有记录，每天记一次。`;
}

/** The chart's height, in three even steps that read as round numbers. */
export function chartScale(max: number): { ceil: number; labels: string[] } {
  const [unit, name] = max >= 1000 * MB ? [GB, 'GB'] : [MB, 'MB'];
  const step = STEPS.find((each) => (each >= 1 || unit === GB) && each * 3 * unit >= max) ?? Math.ceil(max / 3 / unit);
  return { ceil: step * 3 * unit, labels: [0, 1, 2, 3].map((i) => (i === 0 ? '0' : `${i * step} ${name}`)) };
}

const STEPS = [0.5, 1, 2, 4, 5, 10, 20, 25, 40, 50, 100, 200, 250, 400, 500, 1000];
