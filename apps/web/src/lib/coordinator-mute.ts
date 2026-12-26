import type { CoordinatorNoticeMute } from './api/types.ts';
import { formatClock } from './format.ts';

// A Coordinator whose notices the user muted (kb/plans/2026-12-25-notification-sound/coordinator-mute.md): what can be
// chosen, and how a mute reads. The times are this device's; the Server only compares them with its own clock.

const MIN = 60_000;
const HOUR = 60 * MIN;
const SPANS = [
  { id: '30m', name: '30 分钟', ms: 30 * MIN },
  { id: '1h', name: '1 小时', ms: HOUR },
  { id: '4h', name: '4 小时', ms: 4 * HOUR },
] as const;

export interface MutePreset {
  id: '30m' | '1h' | '4h' | '8am' | 'always';
  name: string;
  /** null: until it is turned off. */
  until: string | null;
  /** When that is, beside the name. */
  ends: string;
}

export function mutePresets(now: Date): MutePreset[] {
  const spans = SPANS.map(({ id, name, ms }) => {
    const until = new Date(now.getTime() + ms);
    return { id, name, until: until.toISOString(), ends: till(until, now) };
  });
  const eight = new Date(now);
  eight.setHours(8, 0, 0, 0);
  if (eight <= now) eight.setDate(eight.getDate() + 1);
  return [
    ...spans,
    // Its name says the hour: what is left to say is the day.
    { id: '8am', name: '到早上 8 点', until: eight.toISOString(), ends: moment(eight, now) },
    { id: 'always', name: '一直静音', until: null, ends: '直到取消' },
  ];
}

export interface MuteState {
  /** The choice it was made by; null when it was set otherwise, or the clocks of the two are far apart. */
  preset: MutePreset['id'] | null;
  /** 「到 19:27」, 「直到取消」. */
  ends: string;
  /** In a row: 「静音到 19:27」, 「一直静音」. */
  words: string;
  /** The whole of it: 「通知已静音，到今天 19:27」. */
  tip: string;
}

/** null: not muted, or no more. */
export function muteState(mute: CoordinatorNoticeMute | null, now: Date): MuteState | null {
  if (!mute) return null;
  if (mute.until === null)
    return { preset: 'always', ends: '直到取消', words: '一直静音', tip: '通知已静音，直到取消' };
  const until = new Date(mute.until);
  if (until <= now) return null;
  const ends = till(until, now);
  const preset = chosen(until, new Date(mute.since));
  return { preset, ends, words: `静音${ends}`, tip: `通知已静音，${spaced('到', moment(until, now))}` };
}

/** Which of the choices this was: `until` is by the page's clock, `since` by the Server's. */
function chosen(until: Date, since: Date): MutePreset['id'] | null {
  const ms = until.getTime() - since.getTime();
  // Eight to the millisecond, within a day (of 25 hours, when the clocks are put back).
  if (until.getTime() === new Date(until).setHours(8, 0, 0, 0) && ms < 25 * HOUR + MIN) return '8am';
  return SPANS.find((span) => Math.abs(ms - span.ms) < MIN)?.id ?? null;
}

/** When what these say changes by itself, in milliseconds: one ends, or 明天 becomes today. null: it does not. */
export function nextMuteChange(mutes: readonly (CoordinatorNoticeMute | null)[], now: Date): number | null {
  const ends = mutes.flatMap((mute) => (mute?.until ? [Date.parse(mute.until)] : [])).filter((end) => end > now.getTime());
  if (ends.length === 0) return null;
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return Math.min(midnight.getTime(), ...ends);
}

/** 「到 19:27」 today, 「到明天 08:00」. */
function till(until: Date, now: Date): string {
  const today = until.toDateString() === now.toDateString();
  return spaced('到', today ? formatClock(until.toISOString()) : moment(until, now));
}

/** 「今天 19:27」, 「明天 08:00」, 「12 月 27 日 08:00」. */
function moment(date: Date, now: Date): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const day =
    date.toDateString() === now.toDateString()
      ? '今天'
      : date.toDateString() === tomorrow.toDateString()
        ? '明天'
        : `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return `${day} ${formatClock(date.toISOString())}`;
}

const spaced = (word: string, next: string) => word + (/^\d/.test(next) ? ' ' : '') + next;
