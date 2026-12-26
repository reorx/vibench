import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { CoordinatorNoticeMute } from '../src/lib/api/types.ts';
import { mutePresets, muteState, nextMuteChange } from '../src/lib/coordinator-mute.ts';

// kb/plans/2026-12-25-notification-sound/coordinator-mute.md: until when each choice mutes, by the clock and the time
// zone of this device, and how a mute reads.

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Local time, as the user's clock shows it. */
const local = (day: string, time: string) => new Date(`${day}T${time}`);
const eight = (now: Date) => new Date(mutePresets(now).find(({ id }) => id === '8am')!.until!);
const muted = (until: Date | null, since: Date): CoordinatorNoticeMute => ({
  until: until && until.toISOString(),
  since: since.toISOString(),
});

describe('mutePresets', () => {
  it('the five, each with when it ends', () => {
    expect(mutePresets(local('2026-12-25', '18:27')).map(({ name, ends }) => [name, ends])).toEqual([
      ['30 分钟', '到 18:57'],
      ['1 小时', '到 19:27'],
      ['4 小时', '到 22:27'],
      ['到早上 8 点', '明天 08:00'],
      ['一直静音', '直到取消'],
    ]);
    expect(mutePresets(local('2026-12-25', '23:40')).map(({ ends }) => ends)).toEqual([
      '到明天 00:10',
      '到明天 00:40',
      '到明天 03:40',
      '明天 08:00',
      '直到取消',
    ]);
  });

  it('8 in the morning: today’s before it, tomorrow’s from it on, over the end of a month and of a year', () => {
    const at = (day: string, time: string) => [
      eight(local(day, time)),
      mutePresets(local(day, time)).find(({ id }) => id === '8am')!.ends,
    ];
    expect(at('2026-12-25', '07:59:59.999')).toEqual([local('2026-12-25', '08:00'), '今天 08:00']);
    expect(at('2026-12-25', '08:00')).toEqual([local('2026-12-26', '08:00'), '明天 08:00']);
    expect(at('2026-11-30', '22:00')).toEqual([local('2026-12-01', '08:00'), '明天 08:00']);
    expect(at('2026-12-31', '22:00')).toEqual([local('2027-01-01', '08:00'), '明天 08:00']);
  });

  it('at any time: all are to come, 8 is the next one there is, and the choice made is told by its time', () => {
    const time = fc.date({ min: new Date('2020-01-01'), max: new Date('2040-01-01'), noInvalidDate: true });
    fc.assert(
      fc.property(time, fc.integer({ min: -5000, max: 5000 }), (now, skew) => {
        const presets = mutePresets(now);
        const span = (id: string) => Date.parse(presets.find((each) => each.id === id)!.until!) - now.getTime();
        expect([span('30m'), span('1h'), span('4h')]).toEqual([30 * MIN, HOUR, 4 * HOUR]);
        const next = eight(now);
        expect([next.getHours(), next.getMinutes(), next.getSeconds(), next.getMilliseconds()]).toEqual([8, 0, 0, 0]);
        expect(next > now).toBe(true);
        const before = new Date(next);
        before.setDate(before.getDate() - 1);
        expect(before <= now).toBe(true);
        for (const { id, until } of presets) {
          // The Server notes when it was set by its own clock.
          const mute = muted(until === null ? null : new Date(until), new Date(now.getTime() + skew));
          const { preset } = muteState(mute, now)!;
          // Half an hour before eight, say, two of them end at the same time.
          const same = presets.filter((each) => until && each.until && Math.abs(Date.parse(each.until) - Date.parse(until)) <= 5000);
          if (same.length > 1) expect(same.map((each) => each.id)).toContain(preset);
          else expect(preset).toBe(id);
        }
      }),
      { seed: 20261225, numRuns: 500 },
    );
  });
});

describe('muteState', () => {
  const now = local('2026-12-25', '18:27');
  const state = (until: Date | null) => muteState(muted(until, now), now);

  it('says until when, and the day unless it is today', () => {
    expect(state(local('2026-12-25', '19:27'))).toEqual({
      preset: '1h',
      ends: '到 19:27',
      words: '静音到 19:27',
      tip: '通知已静音，到今天 19:27',
    });
    expect(state(local('2026-12-26', '08:00'))).toEqual({
      preset: '8am',
      ends: '到明天 08:00',
      words: '静音到明天 08:00',
      tip: '通知已静音，到明天 08:00',
    });
    expect(state(local('2026-12-27', '08:00'))).toEqual({
      preset: null,
      ends: '到 12 月 27 日 08:00',
      words: '静音到 12 月 27 日 08:00',
      tip: '通知已静音，到 12 月 27 日 08:00',
    });
    expect(state(null)).toEqual({
      preset: 'always',
      ends: '直到取消',
      words: '一直静音',
      tip: '通知已静音，直到取消',
    });
  });

  it('is none without a mute, and once it is over', () => {
    expect(muteState(null, now)).toBeNull();
    const mute = muted(local('2026-12-25', '19:27'), now);
    expect(muteState(mute, new Date(now.getTime() + HOUR - 1))).not.toBeNull();
    expect(muteState(mute, new Date(now.getTime() + HOUR))).toBeNull();
  });

  it('keeps the choice made while time passes, and knows none that was set otherwise', () => {
    const mute = muted(local('2026-12-25', '22:27'), now);
    expect(muteState(mute, new Date(now.getTime() + 3 * HOUR))?.preset).toBe('4h');
    expect(state(local('2026-12-25', '20:00'))?.preset).toBeNull();
  });
});

describe('nextMuteChange', () => {
  const now = local('2026-12-25', '18:27');
  const midnight = local('2026-12-26', '00:00').getTime();

  it('is the first that ends, or midnight, when 明天 becomes today; none without one that ends', () => {
    const at = (time: Date | null) => muted(time, now);
    const [seven, ten] = [local('2026-12-25', '19:00'), local('2026-12-25', '22:00')];
    expect(nextMuteChange([at(ten), null, at(seven), at(null)], now)).toBe(seven.getTime());
    expect(nextMuteChange([at(ten), at(seven)], seven)).toBe(ten.getTime());
    expect(nextMuteChange([at(local('2026-12-26', '08:00'))], now)).toBe(midnight);
    expect(nextMuteChange([null, at(null), at(local('2026-12-25', '18:00'))], now)).toBeNull();
    expect(nextMuteChange([], now)).toBeNull();
  });
});
