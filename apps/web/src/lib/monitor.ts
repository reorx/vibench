import type {
  DeviceProcess,
  DeviceProcessSummary,
  MemPressure,
  MonitorHistory,
  MonitorPoint,
  UnattributedReason,
} from './api/types.ts';
import { dayLabel, formatClock, formatSpan } from './format.ts';

// What the device page says about a device's processes, resources and charts, from the dispatcher's
// samples (kb/docs/web/devices-and-worktrees.md「进程」). Working, idle and unattributed are the
// server's; the page only says them.

const KB = 1024;
const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** "300 KB", "512 MB", "1.2 GB", "29 GB": binary units, as Activity Monitor counts them. */
export function formatBytes(bytes: number): string {
  if (bytes < MB) return `${Math.round(bytes / KB)} KB`;
  if (bytes < GB) return `${Math.round(bytes / MB)} MB`;
  const gb = bytes / GB;
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`;
}

/** The devices list's line: "3 个进程 · 1.5 GB". */
export function processSummaryText(summary: DeviceProcessSummary): string {
  if (summary.count === 0) return '没有 Agent 进程';
  return `${summary.count} 个进程 · ${formatBytes(summary.rssBytes)}`;
}

const WAITING_TEXT: Record<string, string> = {
  question: '在等你回答',
  plan: '在等你审阅',
  other: '在等你处理',
  reply: '等你回复',
};

/** The same in its two parts, the state and what it waits for, for a row that puts them on two lines. */
export function processStateParts(process: DeviceProcess, now: number): [string] | [string, string] {
  if (process.state === 'working') return ['工作中'];
  const idle = process.idleSince ? `空闲 ${formatSpan(now - Date.parse(process.idleSince))}` : '空闲';
  const waiting = process.waitingFor ? WAITING_TEXT[process.waitingFor] : undefined;
  return waiting ? [idle, waiting] : [idle];
}

/** The most CPU first, so what keeps the machine busy is on top; without a reading yet last, by memory. */
export function byCpu(a: DeviceProcess, b: DeviceProcess): number {
  return (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1) || b.rssBytes - a.rssBytes || a.pid - b.pid;
}

/** The CPU of the last sample interval, 100% being one core; — on a group's first sample. */
export function cpuText(cpuPercent: number | null): string {
  if (cpuPercent === null) return '—';
  return `${cpuPercent < 100 ? Math.round(cpuPercent * 10) / 10 : Math.round(cpuPercent)}%`;
}

const PRESSURE_TEXT: Record<MemPressure, string> = { normal: '正常', warn: '警告', critical: '严重' };

/** macOS memory pressure; a value the web does not know is shown as it came. */
export function pressureText(pressure: MemPressure | null): string {
  if (pressure === null) return '未知';
  return PRESSURE_TEXT[pressure] ?? pressure;
}

const REASON_TEXT: Record<UnattributedReason, string> = {
  session_not_alive: '会话已经不在运行',
  leftover: '退出的 Agent 留下的',
};

export function unattributedReasonText(reason: UnattributedReason): string {
  return REASON_TEXT[reason] ?? reason;
}

/** "更新于 25 秒前", from when the server got the sample. */
export function updatedText(at: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (seconds < 5) return '刚刚更新';
  if (seconds < 60) return `更新于 ${seconds} 秒前`;
  return `更新于 ${formatSpan(now - Date.parse(at))}前`;
}

/**
 * The stretches a chart draws as one line: two neighbouring points are joined unless a whole bucket
 * between them has no samples, or a gap (minutes without a sample) starts in the first one's bucket
 * or after it. Never joined across a time the device was offline.
 */
export function chartRuns(points: MonitorPoint[], gaps: MonitorHistory['gaps'], bucketMs: number): MonitorPoint[][] {
  const runs: MonitorPoint[][] = [];
  let run: MonitorPoint[] = [];
  for (const point of points) {
    const previous = run.at(-1);
    if (previous && !joined(previous, point, gaps, bucketMs)) {
      runs.push(run);
      run = [];
    }
    run.push(point);
  }
  if (run.length) runs.push(run);
  return runs;
}

function joined(previous: MonitorPoint, next: MonitorPoint, gaps: MonitorHistory['gaps'], bucketMs: number): boolean {
  const from = Date.parse(previous.at);
  const to = Date.parse(next.at);
  if (to - from > bucketMs) return false;
  return !gaps.some((gap) => Date.parse(gap.from) < to && Date.parse(gap.to) > from);
}

/** When a gap (minutes without a sample) was, with its day: "今天 10:43 到 11:13", "昨天 23:50 到 今天 08:02". */
export function gapText(gap: MonitorHistory['gaps'][number], now: number): string {
  const from = new Date(gap.from);
  const to = new Date(gap.to);
  const end = from.toDateString() === to.toDateString() ? formatClock(gap.to) : `${dayLabel(to, new Date(now))} ${formatClock(gap.to)}`;
  return `${dayLabel(from, new Date(now))} ${formatClock(gap.from)} 到 ${end}`;
}

/**
 * A time on the 24-hour chart: "02:47" today, "昨天 14:47" before it. The range starts yesterday, so its
 * left end without the day would read as the axis running backwards.
 */
export function chartClock(ms: number, now: number): string {
  const date = new Date(ms);
  const clock = formatClock(date.toISOString());
  return date.toDateString() === new Date(now).toDateString() ? clock : `${dayLabel(date, new Date(now))} ${clock}`;
}

/** The highest value over the points; null without any. */
export function peak(points: MonitorPoint[], value: (point: MonitorPoint) => number): number | null {
  return points.length ? Math.max(...points.map(value)) : null;
}
