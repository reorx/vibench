import { DEFAULT_WORK_HOURS, offsetAt, partsOfDay, sameOffsetUntil } from '../clocks/work-hours.ts';

export type Level = 'off' | 'low' | 'mid' | 'high';
export interface DayPart {
  from: string;
  /** null: working. off: resting, with no automatic activation. */
  rest: Level | null;
}
export interface Manual {
  level: Level;
  until: string;
}
export type AutopilotChange = { level: Level; minutes?: 30 | 60 | 120 } | { follow: true };
export interface AutopilotNow extends Manual {
  by: 'schedule' | 'user';
  part: 'work' | 'rest';
  next: Level;
}

const DAY = 86_400_000;
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** A non-empty list of distinct starts. The last and first parts are neighbours too. */
export function normalizeDay(day: readonly DayPart[]): DayPart[] {
  const sorted = day.toSorted((a, b) => a.from.localeCompare(b.from));
  const parts = sorted.filter((part, i) => part.rest !== sorted.at(i - 1)!.rest);
  return parts.length ? parts : [sorted[0]!];
}

export function dayFromHours(hours: readonly string[]): DayPart[] {
  const starts = new Map<string, DayPart['rest']>([['00:00', 'off']]);
  for (const [start, end] of partsOfDay(hours)) {
    if (start === end) continue;
    starts.set(clock(start), null);
    if (end < DAY) starts.set(clock(end), 'off');
  }
  return normalizeDay(Array.from(starts, ([from, rest]) => ({ from, rest })));
}

export const DEFAULT_DAY = dayFromHours(DEFAULT_WORK_HOURS);

export function hoursFromDay(day: readonly DayPart[]): string[] {
  if (day.length === 1) return day[0]!.rest === null ? ['00:00-24:00'] : [];
  return day.flatMap(({ from, rest }, i) => {
    const end = day[(i + 1) % day.length]!.from;
    return rest === null ? [from + '-' + (end === '00:00' ? '24:00' : end)] : [];
  });
}

function partAt(day: readonly DayPart[], wall: number) {
  const time = clock(wall);
  const i = day.findLastIndex(({ from }) => from <= time);
  return day.at(i)!;
}

/** Advance either to the next start or to a change of UTC offset. A jump can skip a start or go back into a previous part. */
function endOfPart(day: readonly DayPart[], part: DayPart, now: number, zone: string): number {
  let at = now;
  for (;;) {
    const wall = at + offsetAt(at, zone);
    const time = clock(wall);
    const next = day.find(({ from }) => from > time) ?? day[0]!;
    const start = Number(next.from.slice(0, 2)) * 3_600_000 + Number(next.from.slice(3)) * 60_000;
    const target = Math.floor(wall / DAY) * DAY + start + (next.from <= time ? DAY : 0);
    const limit = at + target - wall;
    at = sameOffsetUntil(at, limit, zone);
    const after = at + offsetAt(at, zone);
    // At a fall-back the predicted end may instead repeat part of the same hour.
    if (day.length === 1 ? after >= target : partAt(day, after) !== part) return at;
  }
}

export function autopilotNow(
  day: readonly DayPart[],
  manual: Manual | null,
  now: number,
  timeZone: string,
): AutopilotNow {
  const current = partAt(day, now + offsetAt(now, timeZone));
  const user = manual && Date.parse(manual.until) > now ? manual : null;
  const end = user ? Date.parse(user.until) : endOfPart(day, current, now, timeZone);
  return {
    level: user?.level ?? current.rest ?? 'off',
    by: user ? 'user' : 'schedule',
    until: new Date(end).toISOString(),
    part: current.rest === null ? 'work' : 'rest',
    next: partAt(day, end + offsetAt(end, timeZone)).rest ?? 'off',
  };
}
