import { coordinatorNotices } from '@vibench/connection/fixtures/push';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { describe, expect, it } from 'vitest';
import { BUILTIN_SOUND_IDS, DEFAULT_SOUNDS } from '@vibench/connection/notification-sounds';
import { BUILTIN_SOUNDS, builtinSound, renderSound, soundGlyph, soundLength } from '../src/lib/notice-sound.ts';

// The built-in sounds of a notice (kb/plans/2026-12-25-notification-sound/page-alerts.md, 提示音). What they sound
// like was judged by ear; here only what a loudspeaker needs of any of them: no clipping, no click at either end.

const RATES = [22_050, 44_100, 48_000, 96_000];

describe('内置的提示音', () => {
  it('任何一个音、任何采样率：不破音，长度就是它的时长，从安静开始、到安静结束', () => {
    fc.assert(
      fc.property(fc.constantFrom(...BUILTIN_SOUNDS), fc.constantFrom(...RATES), (sound, rate) => {
        const samples = renderSound(sound, rate);
        expect(samples.length).toBe(Math.ceil((soundLength(sound) / 1000) * rate));
        const peak = samples.reduce((most, each) => Math.max(most, Math.abs(each)), 0);
        expect(peak).toBeLessThanOrEqual(1);
        expect(peak).toBeCloseTo(sound.level, 5);
        // The knock begins with a click of its own.
        expect(Math.abs(samples[0]!)).toBeLessThan(0.1);
        expect(Math.abs(samples.at(-1)!)).toBeLessThan(0.01);
      }),
      { seed: 122501, numRuns: 40 },
    );
  });

  it('同一个音每次都一样：翻页和敲门里的噪声也是', () => {
    for (const id of ['page', 'knock'] as const)
      expect(renderSound(builtinSound(id), 8_000)).toEqual(renderSound(builtinSound(id), 8_000));
  });

  it('都不超过一秒半', () => {
    for (const sound of BUILTIN_SOUNDS) expect(soundLength(sound)).toBeLessThanOrEqual(1500);
  });

  it('Server 认得的八个 ID，这里各有一个音', () => {
    expect(BUILTIN_SOUNDS.map(({ id }) => id)).toEqual([...BUILTIN_SOUND_IDS]);
  });

  it('任何一个音、任何尺寸：画得出来，每一笔都在框里', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...BUILTIN_SOUNDS),
        fc.integer({ min: 24, max: 300 }),
        fc.integer({ min: 12, max: 60 }),
        (sound, w, h) => {
          const strokes = soundGlyph(sound, w, h);
          expect(strokes.length).toBeGreaterThanOrEqual(sound.notes.length);
          for (const { d, width } of strokes) {
            const [x1, y1, ...rest] = d.match(/-?[\d.]+/g)!.map(Number) as [number, number, ...number[]];
            const [xs, ys] = d.includes('V') ? [[x1], [y1, rest[0]!]] : [[x1, rest[0]!], [y1, rest[1]!]];
            for (const x of xs) expect(x >= width / 2 && x <= w - width / 2, `${sound.id} ${d}`).toBe(true);
            for (const y of ys) expect(y >= width / 2 && y <= h - width / 2, `${sound.id} ${d}`).toBe(true);
          }
        },
      ),
      { seed: 122502, numRuns: 200 },
    );
  });

  it('一个音符一笔；「翻页」是气声，没有音高，一口气五笔，第二口更高', () => {
    for (const sound of BUILTIN_SOUNDS.filter(({ id }) => id !== 'page'))
      expect(soundGlyph(sound), sound.id).toHaveLength(sound.notes.length);
    const page = soundGlyph(builtinSound('page'));
    expect(page).toHaveLength(10);
    const tall = page.map(({ d }) => {
      const [, top, bottom] = d.match(/-?[\d.]+/g)!.map(Number) as [number, number, number];
      return bottom - top;
    });
    expect(Math.max(...tall.slice(5))).toBeGreaterThan(Math.max(...tall.slice(0, 5)));
  });

  it('六类通知各有一个默认的，互不相同', () => {
    const types = Object.values(coordinatorNotices).map(({ event }) => event);
    expect(Object.keys(DEFAULT_SOUNDS).sort()).toEqual([...types].sort());
    const ids = Object.values(DEFAULT_SOUNDS);
    expect(new Set(ids).size).toBe(6);
    for (const id of ids) expect(builtinSound(id).id).toBe(id);
  });
});
