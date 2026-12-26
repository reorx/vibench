/** Compact token counts without rounding small readings down to zero. */
export function tokenCount(value: number, precision: 'compact' | 'exact' = 'compact'): string {
  return value < 10000 ? String(value) : `${precision === 'exact' ? value / 10000 : Math.round(value / 1000) / 10} 万`;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** "刚刚", "5 分钟前", "14:05", "9月27日 14:05" – short enough for a phone row. */
export function formatWhen(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  if (seconds < 45) return '刚刚';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} 分钟前`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return time;
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  if (date.getFullYear() === now.getFullYear()) return `${day} ${time}`;
  return `${date.getFullYear()}年${day}`;
}

/** The whole local time, to the second, for a time shown short: "2026-10-21 18:17:09". */
export function formatFull(iso: string): string {
  const date = new Date(iso);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** The day, for a time printed with its clock: 今天, 昨天, 10月12日, 2025年12月31日 in another year. */
export function dayLabel(date: Date, now: Date = new Date()): string {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return '今天';
  if (date.toDateString() === yesterday.toDateString()) return '昨天';
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === now.getFullYear() ? day : `${date.getFullYear()}年${day}`;
}

/** The day and the clock: 「今天 14:32」, 「昨天 14:32」, 「12月19日 14:32」. */
export function momentLabel(iso: string, now: Date = new Date()): string {
  return `${dayLabel(new Date(iso), now)} ${formatClock(iso)}`;
}

/** The day alone, with its year: 「2026年11月2日」. */
export function dayOf(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/** Clock time of an entry in the register. */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 「12月19日」, with the year when it is not `today`'s. */
function monthDay(date: Date, today: Date): string {
  const words = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === today.getFullYear() ? words : `${date.getFullYear()}年${words}`;
}

/**
 * When something happened, as the Thread and its cards write it: 「14:32」 today, 「昨天 14:32」,
 * 「12月19日 14:32」 earlier this year, 「2025年12月19日 14:32」 before.
 */
export function clockOn(iso: string, today: Date): string {
  const date = new Date(iso);
  if (date.toDateString() === today.toDateString()) return formatClock(iso);
  const day = dayLabel(date, today);
  return `${day === '昨天' ? day : monthDay(date, today)} ${formatClock(iso)}`;
}

/** The whole local time behind a short one: 「2026年12月21日 周一 14:32:05」. */
export function fullTime(iso: string): string {
  const date = new Date(iso);
  const day = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`;
  return `${day} ${formatClock(iso)}:${pad(date.getSeconds())}`;
}

/** The line where the Thread turns to another day: 「今天 · 12月21日 周一」, 「12月19日 周六」 further back. */
export function dayLine(iso: string, today: Date): string {
  const date = new Date(iso);
  const day = `${monthDay(date, today)} ${WEEKDAYS[date.getDay()]}`;
  const named = dayLabel(date, today);
  return named === '今天' || named === '昨天' ? `${named} · ${day}` : day;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} 毫秒`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${Math.round(seconds % 60)} 秒`;
}

/** How long something has been waiting or running, coarse enough to read at a glance: "12 分钟", "2 小时 5 分", "3 天". */
export function formatSpan(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours} 小时` : `${hours} 小时 ${minutes % 60} 分`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days} 天` : `${days} 天 ${hours % 24} 小时`;
}

/** 「1 个工作小时」: a length of working time, which passes only in the user's working hours. */
export function formatWorkSpan(ms: number): string {
  const hours = ms / 3_600_000;
  return hours >= 1 && Number.isInteger(hours) ? `${hours} 个工作小时` : `${formatSpan(ms)}工作时间`;
}
