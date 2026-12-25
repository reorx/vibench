import { CUSTOM_SOUND_LIMITS } from '@vibench/connection/notification-sounds';
import type { SoundStroke } from './notice-sound.ts';

// What a recording goes through before it is a sound the user can choose
// (kb/plans/2026-12-25-notification-sound/custom-sounds.md): samples in, samples out. app/recorder.ts gets them from
// the microphone; the numbers were set by ear in the prototype (mockups/src/sounds.js there).

/** Between -1 and 1, one channel. */
export interface Samples {
  samples: Float32Array<ArrayBuffer>;
  sampleRate: number;
}

export interface Take extends Samples {
  ms: number;
  /** How much silence went from before and after it. */
  cutMs: number;
}

const { minMs, maxMs } = CUSTOM_SOUND_LIMITS;

/** What the microphone gave, ready to be heard and saved; null: nothing was heard, or too little. */
export function takeOf(channels: readonly Float32Array[], sampleRate: number): Take | null {
  const heard = toMono(channels);
  const kept = trimSilence(heard, sampleRate);
  const msOf = ({ length }: Float32Array) => (length / sampleRate) * 1000;
  if (msOf(kept) < minMs) return null;
  const samples = level(kept.slice(0, (maxMs / 1000) * sampleRate), sampleRate);
  return { samples, sampleRate, ms: msOf(samples), cutMs: msOf(heard) - msOf(kept) };
}

/** The channels as one: their mean. */
export function toMono(channels: readonly Float32Array[]): Float32Array<ArrayBuffer> {
  const mono = new Float32Array(channels[0]?.length ?? 0);
  for (const channel of channels) channel.forEach((each, i) => (mono[i]! += each / channels.length));
  return mono;
}

/**
 * Without the silence before and after, 20 ms of it left on both sides; pauses within stay. Empty: it was all
 * silence, or no more than a microphone's own noise.
 */
export function trimSilence(samples: Float32Array<ArrayBuffer>, sampleRate: number): Float32Array<ArrayBuffer> {
  const frame = Math.round(sampleRate / 100);
  const loud = Array.from({ length: Math.ceil(samples.length / frame) }, (_, i) =>
    rms(samples.subarray(i * frame, (i + 1) * frame)),
  );
  const floor = Math.max(0.006, loud.reduce((most, each) => Math.max(most, each), 0) * 0.07);
  const first = loud.findIndex((each) => each > floor);
  if (first < 0) return new Float32Array(0);
  const last = loud.findLastIndex((each) => each > floor);
  return samples.slice(Math.max(0, first - 2) * frame, (last + 3) * frame);
}

const rms = (samples: Float32Array) =>
  Math.sqrt(samples.reduce((sum, each) => sum + each * each, 0) / samples.length);

/**
 * About as loud as the built-in ones: its loudest 125 ms brought to theirs, its peak kept under 0.95. By the peak
 * alone speech comes out much too quiet: its peaks are high and its mean is low. Silence stays as it is.
 */
export function level(samples: Float32Array<ArrayBuffer>, sampleRate: number): Float32Array<ArrayBuffer> {
  const size = Math.round(sampleRate / 8);
  let sum = 0;
  let most = 0;
  let peak = 0;
  samples.forEach((each, i) => {
    sum += each ** 2 - (samples[i - size] ?? 0) ** 2;
    most = Math.max(most, sum);
    peak = Math.max(peak, Math.abs(each));
  });
  if (peak === 0) return samples;
  const gain = Math.min(0.26 / Math.sqrt(most / size), 0.95 / peak);
  return samples.map((each) => each * gain);
}

/** The loudest of each of `columns` equal parts, 0 to 1. */
export function peaks(samples: Float32Array, columns: number): number[] {
  const size = samples.length / columns;
  return Array.from({ length: columns }, (_, i) =>
    samples
      .subarray(Math.floor(i * size), Math.floor((i + 1) * size))
      .reduce((most, each) => Math.max(most, Math.abs(each)), 0),
  );
}

/** What a recorded sound looks like, on `w` by `h`: upright strokes `step` apart, the loudest as high as there is room. */
export function waveGlyph(samples: Float32Array, w = 44, h = 20, step = 3): SoundStroke[] {
  const all = peaks(samples, Math.floor((w - 2) / step));
  const top = Math.max(0.01, ...all);
  return all.map((each, i) => {
    const half = Math.max(0.7, (each / top) * (h / 2 - 1.5));
    const x = 2 + i * step;
    return { d: `M${x} ${(h / 2 - half).toFixed(1)}V${(h / 2 + half).toFixed(1)}`, width: step > 3 ? 2.2 : 1.6 };
  });
}
