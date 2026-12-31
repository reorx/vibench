import { expect, it } from '@vibench/test-kit';
import { autopilotNow, dayFromHours, hoursFromDay, normalizeDay, type DayPart } from '../src/autopilot/day.ts';
import { inWorkHours } from '../src/clocks/work-hours.ts';
import { fc, runs } from './support/property.ts';

const minute = 60_000;
const zone = 'America/New_York';
const levels = ['off', 'low', 'mid', 'high'] as const;
const clock = (n: number) => new Date(n * minute).toISOString().slice(11, 16);
const day = fc
  .uniqueArray(
    fc.record({
      from: fc.integer({ min: 0, max: 1439 }).map(clock),
      rest: fc.constantFrom(null, ...levels),
    }),
    { selector: (p) => p.from, minLength: 1, maxLength: 20 },
  )
  .map(normalizeDay);

it('uses the actual wall clock through skipped and repeated hours', () => {
  const at = (time: string, from: string) =>
    autopilotNow(
      [
        { from: '00:00', rest: null },
        { from, rest: 'high' },
      ],
      null,
      Date.parse(time),
      zone,
    );
  expect(at('2026-03-08T06:59Z', '02:30')).toMatchObject({
    level: 'off',
    until: '2026-03-08T07:00:00.000Z',
    next: 'high',
  });
  expect(at('2026-11-01T05:50Z', '01:30')).toMatchObject({
    level: 'high',
    until: '2026-11-01T06:00:00.000Z',
    next: 'off',
  });
  // 02:00 is an hour later than a fixed offset suggests. The repeated 01:00 belongs to the same part.
  expect(at('2026-11-01T05:50Z', '02:00').until).toBe('2026-11-01T07:00:00.000Z');
  expect(at('2026-11-01T06:00Z', '01:30').until).toBe('2026-11-01T06:30:00.000Z');
});

it('keeps old hours, including none, all day, overlaps and midnight', () => {
  expect(dayFromHours(['22:00-02:00', '1:00-03:15'])).toEqual([
    { from: '03:15', rest: 'off' },
    { from: '22:00', rest: null },
  ]);
  expect(hoursFromDay(dayFromHours([]))).toEqual([]);
  expect(hoursFromDay(dayFromHours(['00:00-24:00']))).toEqual(['00:00-24:00']);
  fc.assert(
    fc.property(day, fc.integer({ min: 0, max: 1439 }), (parts, n) => {
      const work = hoursFromDay(parts);
      expect(autopilotNow(dayFromHours(work), null, n * minute, 'UTC').part === 'work').toBe(
        inWorkHours(n * minute, work, 'UTC'),
      );
    }),
  );
});

it('until is in the future and next is what a single jump or minute steps reach', () => {
  fc.assert(
    fc.property(
      day,
      fc.constantFrom('UTC', zone, 'Asia/Singapore'),
      fc.constantFrom('03-08', '11-01'),
      fc.integer({ min: -720, max: 720 }),
      fc.constantFrom(...levels),
      fc.integer({ min: -10, max: 120 }),
      (parts: DayPart[], timeZone, date, n, level, duration) => {
        const start = Date.parse('2026-' + date + 'T05:00Z') + n * minute + 123;
        const manual = { level, until: new Date(start + duration * minute).toISOString() };
        const read = (now: number) => autopilotNow(parts, manual, now, timeZone);
        let current = read(start);
        expect(read(Date.parse(current.until)).level).toBe(current.next);
        for (let i = 0; i < 1440; i++) {
          const t = start + i * minute;
          const end = Date.parse(current.until);
          if (end <= t || !levels.includes(current.level)) throw Error('invalid time or level');
          const next = read(t + minute);
          if (end <= t + minute) expect(read(end).level).toBe(current.next);
          else if (current.level !== next.level) throw Error('changed before until');
          current = next;
        }
        expect(current).toEqual(autopilotNow(parts, null, start + 1440 * minute, timeZone));
      },
    ),
    { numRuns: runs(20) },
  );
});
