import type {
  AutopilotLevel,
  AutopilotNow,
  AutopilotSettings,
  CoordinatorEntryVNext,
  DayPart,
  UpdateCoordinatorInput,
} from './api/types.ts';
import { dayLabel, formatClock } from './format.ts';

// Autopilot in the page's words (kb/plans/2026-12-30-autopilot-levels/index.md): the four levels, the parts of the day
// it follows, and the lines the Thread has of it. What is in force is the Server's (`meta.autopilot`); the times of the
// day are those of the Mac the Server runs on (`timeZone`), and only when a part ends is worked out here.

export interface LevelWords {
  key: AutopilotLevel;
  name: string;
  /** What is decided in the user's place, and what still waits for the user. */
  takes: string;
  leaves: string;
}

/** From left to right on the slider. */
export const LEVELS: readonly LevelWords[] = [
  { key: 'off', name: '关', takes: '没有', leaves: '每道题、每份方案和设计稿' },
  {
    key: 'low',
    name: '少问我',
    takes: '有把握、以后也改得回来的题',
    leaves: '没把握的题、所有方案和设计稿、发布',
  },
  {
    key: 'mid',
    name: '开发不问',
    takes: '只影响本机和开发环境的都不再问；方案、设计稿 deputy 看过就开工',
    leaves: '发布、部署、改线上的数据，还有花钱',
  },
  {
    key: 'high',
    name: '推到底',
    takes: '发布、部署、改线上也替你定；先备份、演练一遍，写好怎么退回',
    leaves: '花钱、删了找不回的、用你的名义对外说话',
  },
];

export const levelAt = (level: AutopilotLevel): number => LEVELS.findIndex(({ key }) => key === level);
export const levelName = (level: AutopilotLevel): string => LEVELS[levelAt(level)]!.name;
const quoted = (level: AutopilotLevel) => `「${levelName(level)}」`;

/** 「每一档替你做到哪」: a row each, what 少问我, 开发不问 and 推到底 do. */
export const WAITS = '等你';
export const REACH: readonly (readonly [string, string, string, string])[] = [
  ['以后改得回来的小选择', '有把握就替你定', '替你定', '替你定'],
  ['方案、设计稿', WAITS, 'deputy 看过就开工', 'deputy 看过就开工'],
  ['开发环境里难改的，加减工作', WAITS, '替你定', '替你定'],
  ['发布、部署、改线上的数据', WAITS, WAITS, '备份、演练过才替你定'],
  ['花钱，删了找不回，用你的名义对外说话', WAITS, WAITS, WAITS],
  ['你点名要等你的事', WAITS, WAITS, WAITS],
];

/* ---- The parts of the day ---- */

const DAY = 1440;
/** The page sets times by the half hour. */
export const STEP = 30;

/** Minutes since midnight. */
export const minutesOf = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
export function clockOf(minutes: number): string {
  const at = ((minutes % DAY) + DAY) % DAY;
  return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
}

export interface DaySpan extends DayPart {
  /** Minutes since midnight; `to` is past 1440 when it runs into the next day. */
  start: number;
  to: number;
}

/** The parts in order of the clock, each until the next begins; the last runs over midnight to the first. */
export function daySpans(day: readonly DayPart[]): DaySpan[] {
  return day.map((part, index) => {
    const start = minutesOf(part.from);
    const next = minutesOf(day[(index + 1) % day.length]!.from);
    return { ...part, start, to: next > start ? next : next + DAY };
  });
}

/** What the clock of the Mac says, in minutes since midnight. */
export function wallMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return minutesOf(parts.format(now));
}

/** The part of the day it is, and how many minutes of it are left. */
export function spanNow(day: readonly DayPart[], wall: number): { span: DaySpan; left: number } {
  for (const span of daySpans(day))
    for (const at of [wall, wall + DAY]) if (span.start <= at && at < span.to) return { span, left: span.to - at };
  throw new Error('the parts of a day cover it');
}

/** The times this part can begin at, by the half hour and as it is now, the parts beside it staying where they are. */
export function startChoices(day: readonly DayPart[], from: string): number[] {
  const index = day.findIndex((part) => part.from === from);
  const own = minutesOf(from);
  const before = minutesOf(day.at(index - 1)!.from);
  const after = minutesOf(day[(index + 1) % day.length]!.from);
  // Counted from the part before, so that a night does not break the list.
  const past = (minutes: number) => (minutes - before + DAY) % DAY || DAY;
  const choices = Array.from({ length: DAY / STEP }, (_, step) => step * STEP).filter(
    (minutes) => past(minutes) < past(after) && minutes !== before,
  );
  if (!choices.includes(own)) choices.push(own);
  return choices.sort((a, b) => past(a) - past(b));
}

const ordered = (day: readonly DayPart[]) => day.toSorted((a, b) => a.from.localeCompare(b.from));

/** The time nearest to `to` (minutes) that part can begin at. */
export function nearestStart(day: readonly DayPart[], from: string, to: number): string {
  const apart = (minutes: number) => Math.min(Math.abs(minutes - to), DAY - Math.abs(minutes - to));
  return clockOf(startChoices(day, from).reduce((best, each) => (apart(each) < apart(best) ? each : best)));
}

/** That part begins at `to` (minutes), or as near to it as it can. */
export const moveStart = (day: readonly DayPart[], from: string, to: number): DayPart[] => {
  const start = nearestStart(day, from, to);
  return ordered(day.map((part) => (part.from === from ? { ...part, from: start } : part)));
};

export const setRest = (day: readonly DayPart[], from: string, rest: AutopilotLevel): DayPart[] =>
  day.map((part) => (part.from === from ? { ...part, rest } : part));

/** Without that rest: the work before it goes on through it, to the end of the work after it. */
export function removeRest(day: readonly DayPart[], from: string): DayPart[] {
  const index = day.findIndex((part) => part.from === from);
  const before = day.at(index - 1)!;
  const after = day[(index + 1) % day.length]!;
  const left = day.filter((part) => part !== day[index]);
  // Work on both sides becomes one part.
  if (left.length > 1 && before.rest === null && after.rest === null) return left.filter((part) => part !== after);
  return left.length ? left : [{ from, rest: null }];
}

/** A rest of an hour in the middle of the longest work, not opening by itself; null with no work that long. */
export function addRest(day: readonly DayPart[]): DayPart[] | null {
  const longest = daySpans(day)
    .filter(({ rest }) => rest === null)
    .reduce<DaySpan | null>((best, span) => (best && best.to - best.start >= span.to - span.start ? best : span), null);
  if (!longest || longest.to - longest.start < 180) return null;
  const middle = Math.round((longest.start + longest.to) / 2 / STEP) * STEP;
  // All day long: where that part is written to begin says nothing any more.
  const others = day.length === 1 ? [] : day;
  return ordered([
    ...others,
    { from: clockOf(middle - STEP), rest: 'off' },
    { from: clockOf(middle + STEP), rest: null },
  ]);
}

/** A day of rest alone gets a working day. */
export const addWork = (day: readonly DayPart[]): DayPart[] => [
  { from: '09:00', rest: null },
  { from: '18:00', rest: day[0]!.rest ?? 'off' },
];

/** The parts as the page lists them: from the first work of the day. */
export function listedSpans(day: readonly DayPart[]): DaySpan[] {
  const spans = daySpans(day);
  const first = Math.max(
    0,
    spans.findIndex(({ rest }) => rest === null),
  );
  return [...spans.slice(first), ...spans.slice(0, first)];
}

/* ---- The card over the input ---- */

/** 「开多久」, in minutes. */
export const LENGTHS = [30, 60, 120] as const;
export type Length = (typeof LENGTHS)[number];
export const lengthName = (minutes: Length): string => (minutes < 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`);
export const partName = ({ part }: Pick<AutopilotNow, 'part'>): string => (part === 'work' ? '工作时段' : '休息时段');

type Clock = Pick<AutopilotSettings, 'day' | 'timeZone'>;

/** When the part of the day it is ends. By hand the Server says when that is over, so the day is needed. */
export function partEnds(auto: AutopilotNow, clock: Clock | undefined, now: Date): Date | null {
  if (auto.by === 'schedule') return new Date(auto.until);
  if (!clock) return null;
  const { left } = spanNow(clock.day, wallMinutes(now, clock.timeZone));
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000 + left * 60_000);
}

/** Chosen by hand for the whole part of the day, rather than for a time. */
export const wholePart = (auto: AutopilotNow, ends: Date | null): boolean =>
  auto.by === 'schedule' || (ends !== null && Math.abs(ends.getTime() - Date.parse(auto.until)) < 60_000);

/**
 * What to send for another level by hand: a time chosen before is kept, counted again from now. `chosen`: the time
 * chosen while the page was open; not known, the shortest one that reaches as far as what is left.
 */
export function lengthKept(auto: AutopilotNow, ends: Date | null, chosen: Length | null, now: Date): Length | null {
  if (auto.by === 'schedule' || wholePart(auto, ends)) return null;
  const left = (Date.parse(auto.until) - now.getTime()) / 60_000;
  return chosen ?? LENGTHS.find((minutes) => minutes >= left) ?? 120;
}

export type AutopilotChange = NonNullable<UpdateCoordinatorInput['autopilot']>;

/** What the Server will say of it once `change` got there: shown while that is on its way. */
export function changed(auto: AutopilotNow, change: AutopilotChange, clock: Clock | undefined, now: Date): AutopilotNow {
  // The day is not read yet: only the level is known.
  if (!clock) return 'level' in change ? { ...auto, level: change.level } : auto;
  const wall = wallMinutes(now, clock.timeZone);
  const { span, left } = spanNow(clock.day, wall);
  const own = span.rest ?? 'off';
  const ends = partEnds({ ...auto, by: 'user' }, clock, now)!.getTime();
  const levelIn = (minutes: number) => spanNow(clock.day, (wall + minutes) % DAY).span.rest ?? 'off';
  const part = span.rest === null ? 'work' : 'rest';
  const whole = { part, until: new Date(ends).toISOString(), next: levelIn(left) } as const;
  if ('follow' in change || change.level === own) return { ...whole, level: own, by: 'schedule' };
  if (!change.minutes) return { ...whole, level: change.level, by: 'user' };
  const until = new Date(now.getTime() + change.minutes * 60_000).toISOString();
  return { part, level: change.level, by: 'user', until, next: levelIn(change.minutes) };
}

/** 「01:00」, 「夜里 01:00」, 「明天 09:00」. */
function soon(at: Date, now: Date): string {
  const clock = formatClock(at.toISOString());
  if (at.toDateString() === now.toDateString()) return clock;
  return at.getHours() < 6 ? `夜里 ${clock}` : `明天 ${clock}`;
}

/** The card's last line: whether this is by itself or by hand, until when, and what then. Null: not known yet. */
export function nextWords(auto: AutopilotNow, clock: Clock | undefined, now: Date): string | null {
  const until = formatClock(auto.until);
  const on = auto.level !== 'off';
  const then = auto.next !== 'off';
  if (auto.by === 'user') {
    const after = then ? `自动开到${quoted(auto.next)}` : on ? '自动关掉' : '仍然关着';
    return `你手动${on ? '开' : '关'}的，到 ${until}，之后${after}`;
  }
  if (on) return `现在是自动开的，${until} ${then ? `换到${quoted(auto.next)}` : '自动关掉'}`;
  if (then) return `${soon(new Date(auto.until), now)} 自动开到${quoted(auto.next)}`;
  if (!clock) return null;
  return comingWords(clock, now);
}

/** The hint of the button under the input: the level in words, and the card's last line. */
export function tipWords(auto: AutopilotNow, settings: AutopilotSettings | undefined, now: Date): string {
  if (auto.level === 'off' && settings?.deputy.ready === false)
    return 'Autopilot 关着，现在打不开：没有能运行 deputy 的模型';
  const next = nextWords(auto, settings, now);
  return `Autopilot ${auto.level === 'off' ? '关着' : `开到${quoted(auto.level)}`}${next === null ? '' : `：${next}`}`;
}

/** Off by itself, and off after this part too: the next rest that turns it on. */
function comingWords({ day, timeZone }: Clock, now: Date): string {
  const wall = wallMinutes(now, timeZone);
  const { span } = spanNow(day, wall);
  const rests = daySpans(day).filter(({ rest }) => rest !== null);
  if (rests.length === 0) return '没有设休息时段，不会自动开';
  const away = ({ start }: DaySpan) => (start - wall + DAY) % DAY || DAY;
  const at = (each: DaySpan) => soon(new Date(now.getTime() + away(each) * 60_000), now);
  const coming = rests.filter(({ from }) => from !== span.from).sort((a, b) => away(a) - away(b));
  const opens = coming.find(({ rest }) => rest !== 'off');
  if (opens) return `${at(opens)} 自动开到${quoted(opens.rest!)}`;
  if (span.rest !== null || !coming[0]) return '休息时段设的是不自动开';
  return `${at(coming[0])} 开始休息，设的是不自动开`;
}

/** A rest has it come on by itself. Without one, as released, only the user turns it on. */
export const opensItself = (day: readonly DayPart[]): boolean => day.some(({ rest }) => rest !== null && rest !== 'off');

/** Of one the user changed by hand, on the page: 「手动开到「推到底」，到 01:00」. */
export function handWords({ level, until }: { level: AutopilotLevel; until: string }): string {
  return `${level === 'off' ? '手动关掉' : `手动开到${quoted(level)}`}，到 ${formatClock(until)}`;
}

/* ---- The lines in the Thread ---- */

type Event<Name> = Extract<Extract<CoordinatorEntryVNext, { kind: 'system.event' }>['content'], { event: Name }>;

/**
 * After 「Autopilot」. Why it went off by itself is not in the record: the part began, the time was over, or put back by
 * hand. Nor whether a rest will have it on again, so the line does not say.
 */
export function switchedWords({ level, by, until, reason }: Event<'autopilot_switched'>): string {
  if (by === 'system') return 'Coordinator end 了，一起关掉';
  if (reason === 'deputy_unavailable') return '没有能运行 deputy 的模型，这次没有自动开';
  const clock = formatClock(until);
  if (by === 'user') return level === 'off' ? `你关掉了，到 ${clock}` : `你开到了${quoted(level)}，到 ${clock}`;
  return level === 'off' ? '关了' : `休息时段自动开到${quoted(level)}，到 ${clock}`;
}

/** After 「deputy」: what of a file it left to the user. */
export function reviewedWords({ id, leave, failed }: Event<'file_reviewed'>): string {
  if (failed) return `没看成 ${id}，照这一版先开工`;
  if (leave.length === 0) return `看了 ${id}：没有要留给你的，先开工`;
  return `看了 ${id}：${leave.map(({ item }) => item).join('、')} 留给你，其余先开工`;
}

/** The end of a rest: what the Coordinator is asked to tell the user of. */
export function reportWords({ unsure, live, started, taken }: Event<'autopilot_report'>): string {
  const ids = (numbers: number[]) => numbers.map((n) => `Q${n}`).join('、');
  const told = [
    unsure.length > 0 && `没把握的 ${ids(unsure)}`,
    live.length > 0 && `改了线上的 ${ids(live)}`,
    started.length > 0 && `没等你看就开工的 ${started.join('、')}`,
    taken.length > 0 && `另外替你定的 ${ids(taken)}`,
  ].filter(Boolean);
  return `休息时段结束，请 Coordinator 告诉你这段时间做了什么：${told.join('；')}`;
}

export function preferencesWords(change: { old: string; new: string }): string {
  if (!change.old) return '你的判断偏好加了一段';
  return change.new ? '你的判断偏好改了一段' : '你的判断偏好去掉了一段';
}

/* ---- The user's own preferences and system prompt ---- */

/** 「你今天 14:20 改过」, 「你 12月31日 改过」. */
export function promptChangedWords(at: string, now: Date): string {
  const day = dayLabel(new Date(at), now);
  return `你${/^\d/.test(day) ? ` ${day}` : `${day} ${formatClock(at)}`} 改过`;
}

/** What stands in `now` and not in `was`: the lines between those both begin and end with. Empty when some only went. */
export function addedLines(was: string, now: string): string {
  const [before, after] = [was.split('\n'), now.split('\n')];
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  return after
    .slice(head, after.length - tail)
    .join('\n')
    .trim();
}
