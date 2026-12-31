import { describe, expect, it } from 'vitest';
import {
  type AutopilotChange as Asked,
  autopilotNow,
  type DayPart,
  DEFAULT_DAY,
  normalizeDay,
} from '../../../packages/coordinator/src/autopilot/day.ts';
import type { AutopilotNow, AutopilotSettings } from '../src/lib/api/types.ts';
import {
  addedLines,
  addRest,
  addWork,
  type AutopilotChange,
  changed,
  clockOf,
  daySpans,
  handWords,
  lengthKept,
  listedSpans,
  minutesOf,
  moveStart,
  nextWords,
  opensItself,
  promptChangedWords,
  partEnds,
  preferencesWords,
  removeRest,
  reportWords,
  reviewedWords,
  setRest,
  spanNow,
  startChoices,
  switchedWords,
  tipWords,
  wallMinutes,
  wholePart,
} from '../src/lib/autopilot.ts';

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (hour: number, minute = 0) => new Date(2026, 11, 3, hour, minute);
const NIGHT: DayPart[] = [
  { from: '01:00', rest: 'high' },
  { from: '09:00', rest: null },
];
const NOON: DayPart[] = [...NIGHT, { from: '12:00', rest: 'mid' }, { from: '14:00', rest: null }];
const clock = (day: DayPart[]) => ({ day, timeZone: ZONE });
const now = (day: DayPart[], when: Date, manual: { level: AutopilotNow['level']; until: Date } | null = null) =>
  autopilotNow(day, manual && { ...manual, until: manual.until.toISOString() }, when.getTime(), ZONE);

/** Mulberry32: the same days every run. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const RESTS = [null, 'off', 'low', 'mid', 'high'] as const;
function anyDay(next: () => number): DayPart[] {
  const starts = new Set(Array.from({ length: 1 + Math.floor(next() * 6) }, () => Math.floor(next() * 48) * 30));
  const parts = [...starts].sort((a, b) => a - b).map((from) => ({
    from: clockOf(from),
    rest: RESTS[Math.floor(next() * RESTS.length)]!,
  }));
  return normalizeDay(parts);
}
const DAYS = (() => {
  const next = random(33);
  return Array.from({ length: 300 }, () => ({ day: anyDay(next), wall: Math.floor(next() * 1440), pick: next() }));
})();
const fits = (day: DayPart[]) => {
  expect(day.length).toBeGreaterThan(0);
  expect(day.map(({ from }) => from)).toEqual([...new Set(day.map(({ from }) => from))].sort());
};

describe('一天的时段', () => {
  it('一段接一段，最后一段跨过零点', () => {
    expect(daySpans(NOON).map(({ start, to }) => [start, to])).toEqual([
      [60, 540],
      [540, 720],
      [720, 840],
      [840, 1500],
    ]);
    expect(listedSpans(NOON).map(({ from }) => from)).toEqual(['09:00', '12:00', '14:00', '01:00']);
    expect(spanNow(NIGHT, minutesOf('00:20'))).toMatchObject({ span: { from: '09:00' }, left: 40 });
    expect(wallMinutes(at(9, 5), ZONE)).toBe(545);
  });

  it('改开始时间停在两边的时段之间，隔着零点也一样；不是半小时的也留得住', () => {
    expect(moveStart(NIGHT, '09:00', 600)[1]).toEqual({ from: '10:00', rest: null });
    expect(moveStart(NOON, '12:00', 60)[2]!.from).toBe('09:30');
    expect(moveStart(NIGHT, '01:00', 1410)).toEqual([
      { from: '09:00', rest: null },
      { from: '23:30', rest: 'high' },
    ]);
    expect(startChoices([{ from: '01:15', rest: 'off' }, NIGHT[1]!], '01:15')).toContain(75);
  });

  it('加一段休息在最长的工作中间，去掉以后两边的工作合成一段', () => {
    const added = addRest(NIGHT)!;
    expect(added).toEqual([...NIGHT, { from: '16:30', rest: 'off' }, { from: '17:30', rest: null }]);
    expect(removeRest(added, '16:30')).toEqual(NIGHT);
    expect(addRest([{ from: '09:00', rest: 'off' }, { from: '11:00', rest: null }, { from: '13:00', rest: 'low' }])).toBeNull();
    // Working all day, and resting all day.
    expect(addRest([{ from: '09:00', rest: null }])).toHaveLength(2);
    expect(removeRest([{ from: '13:00', rest: 'off' }, { from: '14:00', rest: null }], '13:00')).toEqual([
      { from: '14:00', rest: null },
    ]);
    expect(addWork([{ from: '00:00', rest: 'low' }])).toEqual([
      { from: '09:00', rest: null },
      { from: '18:00', rest: 'low' },
    ]);
  });

  it('怎么改都还是按时间排好、不重复的一天', () => {
    for (const { day, pick } of DAYS) {
      const part = day[Math.floor(pick * day.length)]!;
      if (day.length > 1) {
        const moved = moveStart(day, part.from, Math.floor(pick * 1440));
        fits(moved);
        expect(moved).toHaveLength(day.length);
        // Nobody jumps over a neighbour: in the same order from the same part on.
        const order = (each: DayPart[]) => each.map(({ rest }) => rest).join();
        const turned = moved.map((_, i) => order([...moved.slice(i), ...moved.slice(0, i)]));
        expect(turned).toContain(order(day));
      }
      if (part.rest !== null) {
        fits(removeRest(day, part.from));
        fits(setRest(day, part.from, 'mid'));
      }
      const added = addRest(day);
      if (added) fits(added);
    }
  });
});

describe('卡片', () => {
  it('没保存完时先显示的，和 Server 算的一样', () => {
    const changes: AutopilotChange[] = [
      { follow: true },
      { level: 'off' },
      { level: 'mid' },
      { level: 'high', minutes: 30 },
      { level: 'low', minutes: 120 },
    ];
    for (const { day, wall, pick } of DAYS) {
      const when = at(Math.floor(wall / 60), wall % 60);
      const auto = now(day, when);
      const change = changes[Math.floor(pick * changes.length)]!;
      // As Coordinators.setAutopilot has it.
      const manual = (asked: Asked) => {
        if ('follow' in asked || asked.level === auto.level) return null;
        const until = asked.minutes ? new Date(when.getTime() + asked.minutes * 60_000) : new Date(auto.until);
        return { level: asked.level, until };
      };
      expect(changed(auto, change, clock(day), when)).toEqual(now(day, when, manual(change)));
    }
  });

  it('有一段休息设了自动开才算会自己开；系统提示词哪天改的', () => {
    expect([DEFAULT_DAY, [{ from: '09:00', rest: null }], NIGHT].map((day) => opensItself(day as DayPart[]))).toEqual([
      false,
      false,
      true,
    ]);
    const changed = (days: number) => promptChangedWords(new Date(2026, 11, 31 - days, 14, 20).toISOString(), new Date(2026, 11, 31, 18));
    expect([0, 1, 9].map(changed)).toEqual(['你今天 14:20 改过', '你昨天 14:20 改过', '你 12月22日 改过']);
  });

  it('下面那句写明是自动还是手动、到几点、之后怎样', () => {
    const says = (day: DayPart[], when: Date, manual?: { level: AutopilotNow['level']; until: Date }) =>
      nextWords(now(day, when, manual), clock(day), when);
    expect(says(NIGHT, at(16))).toBe('夜里 01:00 自动开到「推到底」');
    expect(says(NIGHT, at(3))).toBe('现在是自动开的，09:00 自动关掉');
    expect(says(NIGHT, at(16), { level: 'mid', until: at(25) })).toBe('你手动开的，到 01:00，之后自动开到「推到底」');
    expect(says(NIGHT, at(16), { level: 'mid', until: at(17) })).toBe('你手动开的，到 17:00，之后自动关掉');
    expect(says(NIGHT, at(3), { level: 'off', until: at(4) })).toBe('你手动关的，到 04:00，之后自动开到「推到底」');
    expect(says(DEFAULT_DAY, at(10))).toMatch(/开始休息，设的是不自动开$/);
    expect(says([{ from: '09:00', rest: null }], at(10))).toBe('没有设休息时段，不会自动开');
    // Off through this rest, on in the one after it.
    const twice: DayPart[] = [...NIGHT, { from: '12:00', rest: 'off' }, { from: '13:00', rest: null }];
    expect(says(twice, at(12, 30))).toBe('夜里 01:00 自动开到「推到底」');
    expect(says(twice, at(10))).toBe('夜里 01:00 自动开到「推到底」');
  });

  it('左下角的提示写档名，再接卡片最下面那句；没有模型时写打不开', () => {
    const settings = { ...clock(NOON), deputy: { ready: true, reason: null } } as AutopilotSettings;
    expect(tipWords(now(NOON, at(12, 30)), settings, at(12, 30))).toBe(
      'Autopilot 开到「开发不问」：现在是自动开的，14:00 自动关掉',
    );
    const night = { ...settings, ...clock(NIGHT) };
    expect(tipWords(now(NIGHT, at(16)), night, at(16))).toBe('Autopilot 关着：夜里 01:00 自动开到「推到底」');
    // Off through the part after this one too, and the working hours not read yet.
    expect(tipWords(now(DEFAULT_DAY, at(10)), undefined, at(10))).toBe('Autopilot 关着');
    const without = { ...night, deputy: { ready: false, reason: '没有登录' } } as AutopilotSettings;
    expect(tipWords(now(NIGHT, at(16)), without, at(16))).toBe(
      'Autopilot 关着，现在打不开：没有能运行 deputy 的模型',
    );
  });

  it('换一档留住选过的时长，整段的不带时长', () => {
    const ends = (auto: AutopilotNow) => partEnds(auto, clock(NIGHT), at(16));
    const hour = now(NIGHT, at(16), { level: 'mid', until: at(17) });
    expect(wholePart(hour, ends(hour))).toBe(false);
    expect(lengthKept(hour, ends(hour), 60, at(16))).toBe(60);
    // Chosen before the page was loaded: the shortest that reaches as far.
    expect(lengthKept(hour, ends(hour), null, at(16, 20))).toBe(60);
    const whole = now(NIGHT, at(16), { level: 'mid', until: at(25) });
    expect(wholePart(whole, ends(whole))).toBe(true);
    expect(lengthKept(whole, ends(whole), null, at(16))).toBeNull();
    expect(handWords({ level: 'off', until: at(17).toISOString() })).toBe('手动关掉，到 17:00');
  });
});

describe('Thread 里的几行', () => {
  const until = at(9).toISOString();
  it('换档写明是谁、开到哪、到几点', () => {
    const switched = { event: 'autopilot_switched', until } as const;
    expect(switchedWords({ ...switched, level: 'mid', by: 'user' })).toBe('你开到了「开发不问」，到 09:00');
    expect(switchedWords({ ...switched, level: 'off', by: 'user' })).toBe('你关掉了，到 09:00');
    expect(switchedWords({ ...switched, level: 'high', by: 'schedule' })).toBe('休息时段自动开到「推到底」，到 09:00');
    expect(switchedWords({ ...switched, level: 'off', by: 'schedule' })).toBe('关了');
    expect(switchedWords({ ...switched, level: 'off', by: 'schedule', reason: 'deputy_unavailable' })).toContain('这次没有自动开');
  });

  it('看过的文件、早上请 Coordinator 说的事、偏好被改', () => {
    const file = { event: 'file_reviewed', id: 'A3-1' } as const;
    expect(reviewedWords({ ...file, leave: [{ item: 'C4', touches: 'yours' }] })).toBe('看了 A3-1：C4 留给你，其余先开工');
    expect(reviewedWords({ ...file, leave: [] })).toBe('看了 A3-1：没有要留给你的，先开工');
    expect(reviewedWords({ ...file, leave: [], failed: true })).toBe('没看成 A3-1，照这一版先开工');
    expect(reportWords({ event: 'autopilot_report', unsure: [2], live: [], started: ['A3-1'], taken: [1, 4] })).toBe(
      '休息时段结束，请 Coordinator 告诉你这段时间做了什么：没把握的 Q2；没等你看就开工的 A3-1；另外替你定的 Q1、Q4',
    );
    expect(preferencesWords({ old: '', new: 'a' })).toBe('你的判断偏好加了一段');
  });
});

it('别处加的那一段，不管加在哪里', () => {
  expect(addedLines('a\nb\n', 'a\nb\n\n## c\n- d\n')).toBe('## c\n- d');
  expect(addedLines('a\nb', 'x\na\nb')).toBe('x');
  expect(addedLines('a\na', 'a\na\na')).toBe('a');
  expect(addedLines('a\nb\nc', 'a\nc')).toBe('');
  expect(addedLines('', 'a')).toBe('a');
});
