import type { NoticeEvent, NotificationSettings } from '@vibench/http';

// The sounds of a Coordinator's notices: the built-in ones by ID, the one each type has until the user chooses
// another, and the form a recorded one is kept in. Server checks what is saved against them; Web has the built-in
// sounds themselves (apps/web/src/lib/notice-sound.ts) and records. No dependencies, so it runs in the browser.

export const BUILTIN_SOUND_IDS = ['rise', 'page', 'warn', 'fall', 'tap', 'knock', 'drop', 'bell'] as const;

export type BuiltinSoundId = (typeof BUILTIN_SOUND_IDS)[number];

export const DEFAULT_SOUNDS = {
  question: 'rise',
  review: 'page',
  flag: 'warn',
  router_stopped: 'fall',
  reply: 'tap',
  question_reminder: 'knock',
} as const satisfies Record<NoticeEvent, BuiltinSoundId>;

/** What an account that never saved any has: every type on, with its default sound. */
export function defaultNotificationSettings(): NotificationSettings {
  const type = (id: BuiltinSoundId) => ({ notify: true, sound: { kind: 'builtin' as const, id } });
  return {
    events: {
      question: type(DEFAULT_SOUNDS.question),
      review: type(DEFAULT_SOUNDS.review),
      flag: type(DEFAULT_SOUNDS.flag),
      router_stopped: type(DEFAULT_SOUNDS.router_stopped),
      reply: type(DEFAULT_SOUNDS.reply),
      question_reminder: type(DEFAULT_SOUNDS.question_reminder),
    },
  };
}

/** What the user records: up to `count` of them on an account, each a WAV of one channel in 16 bits. */
export const CUSTOM_SOUND_LIMITS = {
  count: 12,
  maxMs: 5000,
  minMs: 200,
  sampleRate: 24_000,
  /** In characters, not in UTF-16 units. */
  nameMax: 20,
  /** Of the file: 5 seconds are 240,044. */
  maxBytes: 260_000,
} as const;

const WAV_HEADER_BYTES = 44;

/** The samples (-1 to 1, louder ones cut off) as a WAV file: one channel, 16 bits. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(WAV_HEADER_BYTES + samples.length * 2);
  const view = new DataView(bytes.buffer);
  writeWavHeader(view, sampleRate, samples.length * 2);
  samples.forEach((sample, i) => {
    view.setInt16(WAV_HEADER_BYTES + i * 2, Math.max(-32_768, Math.min(32_767, Math.round(sample * 32_768))), true);
  });
  return bytes;
}

/**
 * What the header says of a file `encodeWav` could have written: RIFF/WAVE, PCM, one channel, 16 bits, nothing but
 * the samples after it. Throws for any other: every byte of the header follows from the rate and the length.
 */
export function readWavHeader(bytes: Uint8Array): { sampleRate: number; durationMs: number } {
  const dataBytes = bytes.length - WAV_HEADER_BYTES;
  if (dataBytes < 0 || dataBytes % 2 !== 0) throw new Error('not a WAV file of whole 16-bit samples');
  const sampleRate = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(24, true);
  const expected = new Uint8Array(WAV_HEADER_BYTES);
  writeWavHeader(new DataView(expected.buffer), sampleRate, dataBytes);
  const wrong = expected.findIndex((byte, i) => bytes[i] !== byte);
  if (sampleRate === 0 || wrong >= 0) throw new Error(`not a PCM WAV of one channel in 16 bits (byte ${wrong})`);
  return { sampleRate, durationMs: Math.round((dataBytes / 2 / sampleRate) * 1000) };
}

function writeWavHeader(view: DataView, sampleRate: number, dataBytes: number): void {
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, WAV_HEADER_BYTES - 8 + dataBytes, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); // the length of what follows of the format
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // channels
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // bytes a second
  view.setUint16(32, 2, true); // bytes of one sample
  view.setUint16(34, 16, true); // bits of one sample
  text(36, 'data');
  view.setUint32(40, dataBytes, true);
}
