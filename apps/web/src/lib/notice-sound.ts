import type { BuiltinSoundId } from '@vibench/connection/notification-sounds';

// The built-in sounds of a notice (kb/plans/2026-12-25-notification-sound/page-alerts.md, 提示音): numbers only, no
// audio files. Pure: samples come out, app/sound-player.ts plays them. The numbers are the ones the user listened to
// in the prototype (mockups/src/sounds.js there): a change to one is heard, and is the user's to make. The IDs, and
// which type has which by default, are @vibench/connection/notification-sounds.

/** Times in milliseconds. */
interface Note {
  at: number;
  ms: number;
  hz: number;
  /** The pitch it glides to; without one it keeps its own. */
  to?: number;
  gain: number;
}

interface Voice {
  shape: 'strike' | 'hold' | 'swell';
  /** Milliseconds until a note is at its loudest. */
  attack: number;
  /** Each partial: its pitch as a multiple of the note's, its share, and the part of the note it lasts. */
  parts: readonly (readonly [ratio: number, share: number, life: number])[];
  /** How loud the click at the start is. */
  click?: number;
  /** Air: noise through a band that moves with the pitch, no partials. */
  noise?: true;
}

const VOICES = {
  // A struck bar with a soft mallet: the upper partials are gone long before the note is.
  mallet: {
    shape: 'strike',
    attack: 3,
    parts: [
      [1, 1, 1],
      [3.93, 0.16, 0.3],
      [9.2, 0.05, 0.1],
    ],
  },
  // Metal: the partials of a bar are not in tune with each other, which is what makes it ring.
  bell: {
    shape: 'strike',
    attack: 1,
    parts: [
      [1, 1, 1],
      [2.76, 0.42, 0.62],
      [5.4, 0.2, 0.32],
      [8.93, 0.08, 0.14],
    ],
  },
  // A held, warm tone. The third and fourth partial carry it on small loudspeakers.
  low: {
    shape: 'hold',
    attack: 14,
    parts: [
      [1, 1, 1],
      [2, 0.5, 1],
      [3, 0.3, 1],
      [4, 0.12, 1],
    ],
  },
  // The same, dying away.
  tired: {
    shape: 'strike',
    attack: 10,
    parts: [
      [1, 1, 1],
      [2, 0.32, 0.7],
      [3, 0.1, 0.4],
    ],
  },
  // A knuckle on wood: a short low tone and a click.
  knock: {
    shape: 'strike',
    attack: 1,
    parts: [
      [1, 1, 1],
      [2.4, 0.7, 0.6],
      [5.1, 0.4, 0.35],
    ],
    click: 0.5,
  },
  // A drop: only its pitch moves.
  drop: { shape: 'strike', attack: 2, parts: [[1, 1, 1]] },
  // Air, no pitch.
  paper: { shape: 'swell', attack: 10, parts: [], noise: true },
} satisfies Record<string, Voice>;

export interface BuiltinSound {
  id: BuiltinSoundId;
  name: string;
  /** What it sounds like, in a few words. */
  heard: string;
  /** Its peak, set by ear so that all are about as loud. */
  level: number;
  voice: keyof typeof VOICES;
  notes: readonly Note[];
}

export const BUILTIN_SOUNDS = [
  {
    id: 'rise',
    name: '上扬',
    heard: '两声，往上',
    level: 0.43,
    voice: 'mallet',
    notes: [
      { at: 0, ms: 420, hz: 659.3, gain: 0.8 },
      { at: 135, ms: 760, hz: 987.8, gain: 1 },
    ],
  },
  {
    id: 'page',
    name: '翻页',
    heard: '很轻的两下，像翻纸',
    level: 0.46,
    voice: 'paper',
    notes: [
      { at: 0, ms: 170, hz: 1900, to: 4600, gain: 0.7 },
      { at: 200, ms: 260, hz: 1500, to: 3900, gain: 1 },
    ],
  },
  {
    id: 'warn',
    name: '警示',
    heard: '低的两声，往下',
    level: 0.46,
    voice: 'low',
    notes: [
      { at: 0, ms: 190, hz: 392, gain: 1 },
      { at: 225, ms: 380, hz: 293.7, gain: 1 },
    ],
  },
  {
    id: 'fall',
    name: '落下',
    heard: '三声，一声比一声低',
    level: 0.57,
    voice: 'tired',
    notes: [
      { at: 0, ms: 300, hz: 698.5, gain: 0.85 },
      { at: 170, ms: 300, hz: 587.3, gain: 0.9 },
      { at: 340, ms: 820, hz: 440, to: 415.3, gain: 1 },
    ],
  },
  {
    id: 'tap',
    name: '轻点',
    heard: '一声',
    level: 0.53,
    voice: 'mallet',
    notes: [{ at: 0, ms: 340, hz: 1174.7, gain: 1 }],
  },
  {
    id: 'knock',
    name: '敲门',
    heard: '两下，像敲木门',
    level: 0.95,
    voice: 'knock',
    notes: [
      { at: 0, ms: 170, hz: 330, to: 215, gain: 0.85 },
      { at: 190, ms: 200, hz: 330, to: 205, gain: 1 },
    ],
  },
  {
    id: 'drop',
    name: '水滴',
    heard: '一大一小两滴',
    level: 0.76,
    voice: 'drop',
    notes: [
      { at: 0, ms: 190, hz: 480, to: 1500, gain: 1 },
      { at: 180, ms: 150, hz: 820, to: 2100, gain: 0.5 },
    ],
  },
  {
    id: 'bell',
    name: '铃',
    heard: '一声，余音长',
    level: 0.5,
    voice: 'bell',
    notes: [{ at: 0, ms: 1400, hz: 880, gain: 1 }],
  },
] as const satisfies readonly BuiltinSound[];

export function builtinSound(id: BuiltinSoundId): BuiltinSound {
  return BUILTIN_SOUNDS.find((sound) => sound.id === id)!;
}

/** One stroke of the drawing of a sound. */
export interface SoundStroke {
  d: string;
  width: number;
}

/**
 * What a sound looks like, on `w` by `h`: a stroke for each note, as long as it is heard, the steps between them as
 * wide as the ear takes them. Drawn as in the prototype (soundGlyph there).
 */
export function soundGlyph(sound: BuiltinSound, w = 44, h = 20): SoundStroke[] {
  const voice: Voice = VOICES[sound.voice];
  const x = (ms: number) => 3 + (Math.min(ms, 640) / 640) * (w - 6);
  const tones = (hz: number) => 12 * Math.log2(hz / 440);
  const all = sound.notes.flatMap(({ hz, to = hz }) => [tones(hz), tones(to)]);
  const [lowest, highest] = [Math.min(...all), Math.max(...all)];
  const middle = (lowest + highest) / 2;
  const step = Math.min(1.15, (h - 7) / Math.max(1, highest - lowest));
  // A low sound is drawn low, a high one high, as far as its own steps leave room.
  const room = (h - 7 - step * (highest - lowest)) / 2;
  const centre = h / 2 - Math.max(-room, Math.min(room, (middle - 9) * 0.45));
  const y = (hz: number) => centre - (tones(hz) - middle) * step;
  return sound.notes.flatMap(({ at, ms, hz, to = hz }): SoundStroke[] => {
    if (voice.noise) return airStrokes(at, ms, h, x);
    const heard = voice.shape === 'strike' ? ms * 0.55 : ms;
    const [from, end] = [x(at), Math.max(x(at) + 0.1, x(at + heard) - 3)];
    return [{ d: `M${from.toFixed(1)} ${y(hz).toFixed(1)}L${end.toFixed(1)} ${y(to).toFixed(1)}`, width: 3.2 }];
  });
}

/** Air has no pitch to draw: five upright strokes, swelling and falling; the first breath is the smaller. */
function airStrokes(at: number, ms: number, h: number, x: (ms: number) => number): SoundStroke[] {
  const count = 5;
  return Array.from({ length: count }, (_, i) => {
    const half = (h / 2 - 2.5) * Math.sin((Math.PI * (i + 0.9)) / (count + 0.8)) * (at ? 1 : 0.7);
    const across = x(at + (ms * (i + 0.5)) / count).toFixed(1);
    return { d: `M${across} ${(h / 2 - half).toFixed(1)}V${(h / 2 + half).toFixed(1)}`, width: 1.5 };
  });
}

/** Milliseconds from start to end, with a little silence after the last note. */
export function soundLength(sound: BuiltinSound): number {
  return Math.max(...sound.notes.map(({ at, ms }) => at + ms)) + 20;
}

/** The samples of a sound, between -1 and 1, from silence to silence; the same ones every time. */
export function renderSound(sound: BuiltinSound, rate: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.ceil((soundLength(sound) / 1000) * rate));
  const voice: Voice = VOICES[sound.voice];
  const noise = noiseFrom(7);
  for (const note of sound.notes) {
    if (voice.noise) addAir(out, note, voice, rate, noise);
    else addTone(out, note, voice, rate);
    if (voice.click) addClick(out, note, voice.click, rate, noise);
  }
  const peak = out.reduce((most, each) => Math.max(most, Math.abs(each)), 0);
  return out.map((each) => (each / peak) * sound.level);
}

const firstSample = ({ at }: Note, rate: number) => Math.round((at / 1000) * rate);
const sampleCount = ({ ms }: Note, rate: number) => Math.round((ms / 1000) * rate);

function addTone(out: Float32Array, note: Note, { shape, attack, parts }: Voice, rate: number): void {
  const { ms, hz, to = hz, gain } = note;
  const from = firstSample(note, rate);
  const count = sampleCount(note, rate);
  const s = ms / 1000;
  for (const [ratio, share, life] of parts) {
    let phase = 0;
    for (let i = 0; i < count; i++) {
      const t = i / rate;
      // A glide is over in the first part of the note.
      const slide = Math.min(1, t / (s * 0.45));
      phase += (2 * Math.PI * hz * (to / hz) ** slide * ratio) / rate;
      out[from + i]! += Math.sin(phase) * share * gain * envelope(shape, t, s * life, attack / 1000);
    }
  }
}

/** A state-variable band filter over noise, swept. */
function addAir(out: Float32Array, note: Note, { shape, attack }: Voice, rate: number, noise: () => number): void {
  const { ms, hz, to = hz, gain } = note;
  const from = firstSample(note, rate);
  const count = sampleCount(note, rate);
  let low = 0;
  let band = 0;
  for (let i = 0; i < count; i++) {
    const f = 2 * Math.sin((Math.PI * hz * (to / hz) ** (i / count)) / rate);
    low += f * band;
    band += f * (noise() - low - 0.55 * band);
    out[from + i]! += band * gain * envelope(shape, i / rate, ms / 1000, attack / 1000) * (0.72 + 0.28 * noise());
  }
}

function addClick(out: Float32Array, note: Note, loud: number, rate: number, noise: () => number): void {
  const from = firstSample(note, rate);
  const count = Math.round(0.009 * rate);
  let held = 0;
  for (let i = 0; i < count; i++) {
    held += (noise() - held) * 0.35;
    out[from + i]! += held * loud * note.gain * (1 - i / count);
  }
}

/** How loud a note is `t` seconds into its `s` seconds, from 0 to 1. */
function envelope(shape: Voice['shape'], t: number, s: number, attack: number): number {
  if (t < 0 || t >= s) return 0;
  const start = Math.min(1, t / attack);
  if (shape === 'swell') return Math.sin((Math.PI * t) / s) ** 1.6;
  if (shape === 'hold') return start * Math.min(1, (s - t) / (s * 0.45));
  return start * Math.min(1, (s - t) / 0.012) * Math.exp((-5.2 * t) / s);
}

/** Noise between -1 and 1 that is the same for the same seed (mulberry32), so that a sound is always itself. */
function noiseFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}
