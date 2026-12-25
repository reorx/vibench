import { CUSTOM_SOUND_LIMITS } from '@vibench/connection/notification-sounds';
import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { builtinSound, renderSound } from '../src/lib/notice-sound.ts';
import { level, peaks, takeOf, toMono, trimSilence, waveGlyph } from '../src/lib/sound-edit.ts';

// What a recording goes through before it is a sound (kb/plans/2026-12-25-notification-sound/custom-sounds.md): the
// silence around it goes, and it gets about as loud as the built-in ones. Samples in, samples out.

const RATE = 24_000;
/** Pieces of a recording one after another: `ms` long, a tone as loud as `loud`; 0 is silence. */
const piece = fc.record({
  ms: fc.integer({ min: 1, max: 400 }),
  loud: fc.oneof(fc.constant(0), fc.double({ min: 0.0005, max: 1, noNaN: true })),
});
const recording = fc.array(piece, { maxLength: 6 }).map(joined);

function joined(pieces: { ms: number; loud: number }[]): Float32Array<ArrayBuffer> {
  return Float32Array.from(
    pieces.flatMap(({ ms, loud }) =>
      Array.from({ length: Math.round((ms / 1000) * RATE) }, (_, i) => Math.sin(i / 7) * loud),
    ),
  );
}
const silence = (ms: number) => ({ ms, loud: 0 });
const peakOf = (samples: Float32Array) => samples.reduce((most, each) => Math.max(most, Math.abs(each)), 0);
/** Of its loudest 125 ms, looked at one sample after another. */
function loudness(samples: Float32Array): number {
  const size = RATE * 0.125;
  const sums = [0];
  for (const each of samples) sums.push(sums.at(-1)! + each ** 2);
  return Math.sqrt(Math.max(...sums.map((sum, i) => (sum - sums[Math.max(0, i - size)]!) / size)));
}

describe('去掉首尾没声音的部分', () => {
  it('留下的是原来的一段，一个采样都没改，也不比原来长；全是静音就什么都不留', () => {
    fc.assert(
      fc.property(recording, (samples) => {
        const kept = trimSilence(samples, RATE);
        if (peakOf(samples) === 0) expect(kept.length).toBe(0);
        const from = startOf(kept, samples);
        expect(from).toBeGreaterThanOrEqual(0);
        expect(kept).toEqual(samples.slice(from, from + kept.length));
      }),
      { numRuns: 60 },
    );
  });

  it('前后各停一秒的一句话：那两秒没有了，话一点没少，两头各留 20 到 30 毫秒', () => {
    const said = { ms: 600, loud: 0.4 };
    const kept = trimSilence(joined([silence(1000), said, silence(1000)]), RATE);
    const ms = (kept.length / RATE) * 1000;
    expect(ms).toBeGreaterThanOrEqual(640);
    expect(ms).toBeLessThanOrEqual(660);
    expect(peakOf(kept.slice(0, RATE * 0.02))).toBe(0);
    expect(peakOf(kept.slice(-RATE * 0.02))).toBe(0);
  });

  it('话中间的停顿留着', () => {
    const kept = trimSilence(joined([{ ms: 200, loud: 0.3 }, silence(500), { ms: 200, loud: 0.3 }]), RATE);
    expect(kept.length / RATE).toBeCloseTo(0.9, 2);
  });

  it('只有麦克风的底噪，算没有声音', () => {
    expect(trimSilence(joined([{ ms: 2000, loud: 0.002 }]), RATE).length).toBe(0);
  });
});

describe('调音量', () => {
  it('任何一段：峰值不超过 0.95，最响的 125 毫秒不超过 0.26，两样总有一样到顶；全是静音不变', () => {
    fc.assert(
      fc.property(recording, (samples) => {
        const out = level(samples, RATE);
        expect(out.length).toBe(samples.length);
        if (peakOf(samples) === 0) return void expect(out).toEqual(samples);
        const [peak, loud] = [peakOf(out), loudness(out)];
        expect(peak).toBeLessThanOrEqual(0.95 + 1e-6);
        expect(loud).toBeLessThanOrEqual(0.26 + 1e-6);
        expect(Math.max(peak / 0.95, loud / 0.26)).toBeCloseTo(1, 4);
      }),
      { numRuns: 60 },
    );
  });

  it('说得轻和说得响，调完一样响，也和内置的「上扬」差不多', () => {
    const [soft, loud] = [0.05, 0.9].map((each) => loudness(level(joined([{ ms: 500, loud: each }]), RATE)));
    expect(soft).toBeCloseTo(loud!, 4);
    const rise = loudness(renderSound(builtinSound('rise'), RATE));
    expect(soft! / rise).toBeGreaterThan(0.7);
    expect(soft! / rise).toBeLessThan(1.5);
  });
});

describe('录好的一段', () => {
  it('几个声道合成一个，取平均', () => {
    expect(toMono([Float32Array.of(0.5, -0.5, 1), Float32Array.of(0.25, 0.5, -1)])).toEqual(
      Float32Array.of(0.375, 0, 0),
    );
    expect(toMono([Float32Array.of(0.5, 0.25)])).toEqual(Float32Array.of(0.5, 0.25));
  });

  it('去掉静音、调好音量，说得出多长、去掉了多少', () => {
    const take = takeOf([joined([silence(500), { ms: 600, loud: 0.1 }, silence(200)])], RATE)!;
    expect(take.sampleRate).toBe(RATE);
    expect(take.ms).toBeGreaterThanOrEqual(640);
    expect(take.ms + take.cutMs).toBeCloseTo(1300, 0);
    expect(loudness(take.samples)).toBeCloseTo(0.26, 3);
  });

  it('没有声音，或者去掉静音后不到 0.2 秒：不算录到', () => {
    expect(takeOf([joined([silence(3000)])], RATE)).toBeNull();
    expect(takeOf([joined([silence(500), { ms: 100, loud: 0.4 }, silence(500)])], RATE)).toBeNull();
    expect(takeOf([new Float32Array()], RATE)).toBeNull();
    expect(takeOf([], RATE)).toBeNull();
  });

  it('停得晚了一点，录过了 5 秒：只要前 5 秒', () => {
    const take = takeOf([joined([{ ms: CUSTOM_SOUND_LIMITS.maxMs + 180, loud: 0.4 }])], RATE)!;
    expect(take.ms).toBe(CUSTOM_SOUND_LIMITS.maxMs);
    expect(take.cutMs).toBe(0);
  });
});

describe('画出来', () => {
  it('每一列是那一段里最响的一下', () => {
    expect(peaks(Float32Array.of(0, 0.5, -0.75, 0.25), 2)).toEqual([0.5, 0.75]);
    expect(peaks(Float32Array.of(), 3)).toEqual([0, 0, 0]);
  });

  it('任何一段、任何大小：都画在框里，最响的一列顶到头', () => {
    fc.assert(
      fc.property(recording, fc.constantFrom([44, 20, 3], [74, 26, 3], [270, 48, 5]), (samples, [w, h, step]) => {
        const strokes = waveGlyph(samples, w!, h!, step);
        const spans = strokes.map(({ d }) => /^M(\S+) (\S+)V(\S+)$/.exec(d)!.slice(1).map(Number));
        for (const [x, top, bottom] of spans) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(w!);
          expect(top).toBeGreaterThanOrEqual(0);
          expect(bottom).toBeLessThanOrEqual(h!);
          expect(bottom! - top!).toBeGreaterThan(1);
        }
        if (peakOf(samples) > 0.02) expect(Math.max(...spans.map(([, top, bottom]) => bottom! - top!))).toBeGreaterThan(h! - 4);
      }),
      { numRuns: 60 },
    );
  });
});

/** Where `part` begins in `whole`; -1: nowhere. The tones repeat, so any place it fits is one. */
function startOf(part: Float32Array, whole: Float32Array): number {
  if (part.length === 0) return 0;
  for (let from = 0; from + part.length <= whole.length; from++) {
    let same = 0;
    while (same < part.length && whole[from + same] === part[same]) same++;
    if (same === part.length) return from;
  }
  return -1;
}
