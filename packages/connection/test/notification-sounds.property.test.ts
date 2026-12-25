import { describe, expect, it } from '@vibench/test-kit';
import { CUSTOM_SOUND_LIMITS, encodeWav, readWavHeader } from '../src/notification-sounds.ts';
import { fc } from './support/property.ts';

// The file a recorded sound is kept as: what is written is read back, and nothing else passes for one.

const HEADER = 44;
const samples = fc
  .array(fc.double({ min: -1, max: 1, noNaN: true }), { maxLength: 400 })
  .map((all) => Float32Array.from(all));
const rate = fc.integer({ min: 1, max: 192_000 });

/** The samples of a WAV file, read here without the code under test. */
function samplesIn(wav: Uint8Array): number[] {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.length);
  return Array.from({ length: (wav.length - HEADER) / 2 }, (_, i) => view.getInt16(HEADER + i * 2, true) / 32_768);
}

describe('the WAV of a recorded sound', () => {
  it('is read back with the rate and the length it was written with, and each sample to 16 bits', () => {
    fc.assert(
      fc.property(samples, rate, (all, sampleRate) => {
        const wav = encodeWav(all, sampleRate);
        expect(readWavHeader(wav)).toEqual({ sampleRate, durationMs: Math.round((all.length / sampleRate) * 1000) });
        const back = samplesIn(wav);
        expect(back.length).toBe(all.length);
        back.forEach((sample, i) => expect(Math.abs(sample - all[i]!)).toBeLessThanOrEqual(1 / 32_768));
      }),
    );
  });

  it('is refused with any one byte of its header changed', () => {
    fc.assert(
      fc.property(
        samples,
        rate,
        fc.integer({ min: 0, max: HEADER - 1 }),
        fc.integer({ min: 1, max: 255 }),
        (all, sampleRate, at, by) => {
          const wav = encodeWav(all, sampleRate);
          wav[at] = wav[at]! ^ by;
          expect(() => readWavHeader(wav)).toThrow();
        },
      ),
    );
  });

  it('is refused cut short, or with more after it', () => {
    fc.assert(
      fc.property(samples, rate, fc.nat(), fc.integer({ min: 1, max: 60 }), (all, sampleRate, to, more) => {
        const wav = encodeWav(all, sampleRate);
        expect(() => readWavHeader(wav.slice(0, to % wav.length))).toThrow();
        expect(() => readWavHeader(Uint8Array.from([...wav, ...new Uint8Array(more)]))).toThrow();
      }),
    );
  });

  it('is refused with half a sample at the end, though its header says so too', () => {
    const wav = new Uint8Array(HEADER + 9601);
    wav.set(encodeWav(new Float32Array(4800), 24_000).subarray(0, HEADER));
    const view = new DataView(wav.buffer);
    view.setUint32(4, wav.length - 8, true);
    view.setUint32(40, wav.length - HEADER, true);
    expect(() => readWavHeader(wav)).toThrow();
  });

  it('is read where it lies in a larger buffer', () => {
    const wav = encodeWav(new Float32Array(2400), 24_000);
    const held = new Uint8Array(wav.length + 7);
    held.set(wav, 7);
    expect(readWavHeader(held.subarray(7))).toEqual({ sampleRate: 24_000, durationMs: 100 });
  });

  it('cuts off what is louder than a file can hold', () => {
    expect(samplesIn(encodeWav(Float32Array.of(1, 7, -1, -7), 24_000))).toEqual([
      32_767 / 32_768,
      32_767 / 32_768,
      -1,
      -1,
    ]);
  });
});

it('the longest sound fits into the largest file that is taken', () => {
  const { maxMs, sampleRate, maxBytes } = CUSTOM_SOUND_LIMITS;
  expect(encodeWav(new Float32Array((maxMs / 1000) * sampleRate), sampleRate).length).toBeLessThanOrEqual(maxBytes);
});
