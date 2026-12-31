// The user's working hours (from the host's day): spans of the day such as 09:00-13:00, the same every
// day, by the clock on the wall in the zone of the machine the host runs on. Pure functions; times are ms since the
// epoch. A day on which the clock is set has the hours the wall shows: a span over the skipped hour is that much
// shorter. The checks of the Flags and of the files go by them (flag-check.ts, file-check.ts).

export const DEFAULT_WORK_HOURS: readonly string[] = ['09:00-13:00', '15:00-23:00'];

const MINUTE_MS = 60_000;
const DAY = 24 * 60;
const DAY_MS = DAY * MINUTE_MS;

/** When the user works, and by which clock. */
export interface WorkTime {
  /** As the file has them. */
  workHours: readonly string[];
  timeZone: string;
}

/** Both in minutes of the day. end up to 24:00; before start: on the next day. */
export interface WorkSpan {
  start: number;
  end: number;
}

/** A span as the file has it; null: not one. One that ends where it starts could mean none or all of the day. */
export function workSpan(text: string): WorkSpan | null {
  const found = /^(\d{1,2}):([0-5]\d)-(\d{1,2}):([0-5]\d)$/.exec(text);
  if (!found) return null;
  const [start, end] = [Number(found[1]) * 60 + Number(found[2]), Number(found[3]) * 60 + Number(found[4])];
  return start < DAY && end <= DAY && start !== end ? { start, end } : null;
}

/** The parts of a day that are working time, in ms from its midnight, in order and apart. */
export function partsOfDay(hours: readonly string[]): [number, number][] {
  const parts = hours
    .flatMap((text) => workSpan(text) ?? [])
    .flatMap(({ start, end }) =>
      start < end
        ? [[start, end]]
        : [
            [0, end],
            [start, DAY],
          ],
    )
    .map(([start, end]) => [start! * MINUTE_MS, end! * MINUTE_MS] as [number, number])
    .toSorted(([a], [b]) => a - b);
  const apart: [number, number][] = [];
  for (const [start, end] of parts) {
    const last = apart.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else apart.push([start, end]);
  }
  return apart;
}

const walls = new Map<string, Intl.DateTimeFormat>();

/** What to add to a time to read the clock on the wall in the zone as if it were UTC. */
export function offsetAt(at: number, timeZone: string): number {
  let wall = walls.get(timeZone);
  if (!wall) {
    const two = '2-digit';
    wall = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: two,
      day: two,
      hour: two,
      minute: two,
      second: two,
    });
    walls.set(timeZone, wall);
  }
  const shown = Object.fromEntries(wall.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  const { year, month, day, hour, minute, second } = shown as Record<string, number>;
  return Date.UTC(year!, month! - 1, day, hour, minute, second) - Math.floor(at / 1000) * 1000;
}

/** Until when, `limit` at the latest, the wall keeps the offset it has at `at`. */
export function sameOffsetUntil(at: number, limit: number, timeZone: string): number {
  const offset = offsetAt(at, timeZone);
  if (offsetAt(limit, timeZone) === offset) return limit;
  let same = at;
  let set = limit;
  while (set - same > 1) {
    const middle = Math.floor((same + set) / 2);
    if (offsetAt(middle, timeZone) === offset) same = middle;
    else set = middle;
  }
  return set;
}

/** How much of the time between two times on the wall is within the parts of its days. */
function within(from: number, to: number, parts: readonly [number, number][]): number {
  let total = 0;
  for (let midnight = Math.floor(from / DAY_MS) * DAY_MS; midnight < to; midnight += DAY_MS)
    for (const [start, end] of parts)
      total += Math.max(0, Math.min(to, midnight + end) - Math.max(from, midnight + start));
  return total;
}

/** How much working time lies between the two times; 0 when `to` is not after `from`. */
export function workMsBetween(from: number, to: number, hours: readonly string[], timeZone: string): number {
  const parts = partsOfDay(hours);
  if (!parts.length) return 0;
  let total = 0;
  let at = from;
  while (at < to) {
    const end = sameOffsetUntil(at, Math.min(to, at + DAY_MS), timeZone);
    const offset = offsetAt(at, timeZone);
    total += within(at + offset, end + offset, parts);
    at = end;
  }
  return total;
}

export function inWorkHours(at: number, hours: readonly string[], timeZone: string): boolean {
  return workMsBetween(at, at + 1, hours, timeZone) > 0;
}

/** Whether to look now at what is looked at every `everyMs` of working time, the last look being at `last`. */
export function lookDue(last: string, now: string, everyMs: number, { workHours, timeZone }: WorkTime): boolean {
  const at = Date.parse(now);
  const from = Date.parse(last);
  return (
    at - from >= everyMs &&
    inWorkHours(at, workHours, timeZone) &&
    workMsBetween(from, at, workHours, timeZone) >= everyMs
  );
}

/** What the next look is counted from: the last one, the start before there was any, or a reopening since. */
export function lastLook({ createdAt, reopenedAt }: { createdAt: string; reopenedAt: string | null }, looked: string | null): string {
  const last = looked ?? createdAt;
  return reopenedAt && Date.parse(reopenedAt) > Date.parse(last) ? reopenedAt : last;
}
