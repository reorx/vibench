import { CUSTOM_SOUND_LIMITS, encodeWav, readWavHeader } from '@vibench/connection/notification-sounds';
import type { Capture, Microphone } from '@/app/recorder.ts';
import { RecordingError } from '@/app/recorder.ts';
import type { ApiClient } from '@/lib/api/client.ts';
import type { NotificationPreferences } from '@/lib/api/types.ts';
import { resolveSound, soundNameFits, withEvent, NOTICE_TYPES } from '@/lib/notification-settings.ts';
import { preferencesOf, storePreferences } from './notification-settings.ts';
import { apiError, type Stage } from './stage.ts';

// The sounds the account recorded (kb/docs/server-api.md「录的提示音」): kept with its settings
// (world.notificationSettings), their files in world.soundFiles, checked as the server does; one of the world without
// a file has a made-up one of its length. The real server and this one are held to the same answers by
// test/support/notification-sounds-contract.ts. The microphone is made up as well: somebody says a few syllables,
// with a pause before and after; world.microphone says what else becomes of it.

const { count, minMs, maxMs, sampleRate, maxBytes } = CUSTOM_SOUND_LIMITS;

export function notificationSoundCalls(
  stage: Stage,
): Pick<
  ApiClient,
  'addNotificationSound' | 'readNotificationSound' | 'renameNotificationSound' | 'removeNotificationSound'
> {
  /** As it is before the call, and the answer after it: every write is pushed. */
  const change = (work: (now: NotificationPreferences) => NotificationPreferences) =>
    storePreferences(stage, work(preferencesOf(stage)));
  const found = ({ sounds }: NotificationPreferences, id: string) => {
    if (!sounds.some((sound) => sound.id === id)) throw soundNotFound();
  };
  return {
    addNotificationSound: (name, wav) =>
      stage.answer('addNotificationSound', () => {
        checkName(name);
        if (wav.length > maxBytes)
          throw apiError({ status: 413, code: 'request_too_large', message: '请求内容超过大小限制' });
        const durationMs = durationOf(wav);
        return change((now) => {
          if (now.sounds.length >= count) {
            const message = `最多 ${count} 个提示音，先删掉一个`;
            throw apiError({ status: 409, code: 'sound_limit_reached', message });
          }
          const id = `nsnd_${stage.notificationSoundsMade++}`;
          (stage.world.soundFiles ??= {})[id] = wav;
          return { ...now, sounds: [...now.sounds, { id, name, durationMs, createdAt: stage.now() }] };
        });
      }),
    readNotificationSound: (id) =>
      stage.answer('readNotificationSound', () => {
        const now = preferencesOf(stage);
        found(now, id);
        const made = () => encodeWav(spoken(now.sounds.find((sound) => sound.id === id)!.durationMs), sampleRate);
        return new Uint8Array(stage.world.soundFiles?.[id] ?? made()).buffer;
      }),
    renameNotificationSound: (id, name) =>
      stage.answer('renameNotificationSound', () => {
        checkName(name);
        return change((now) => {
          found(now, id);
          return { ...now, sounds: now.sounds.map((sound) => (sound.id === id ? { ...sound, name } : sound)) };
        });
      }),
    removeNotificationSound: (id) =>
      stage.answer('removeNotificationSound', () =>
        change((now) => {
          found(now, id);
          const having = NOTICE_TYPES.filter(({ event }) => {
            const { sound } = now.settings.events[event];
            return sound.kind === 'custom' && sound.id === id;
          });
          const settings = having.reduce((all, { event }) => {
            const usual = resolveSound(undefined, event, []) as string;
            return withEvent(all, event, { sound: { kind: 'builtin', id: usual } });
          }, now.settings);
          const updatedAt = having.length > 0 ? stage.now() : now.updatedAt;
          return { settings, updatedAt, sounds: now.sounds.filter((sound) => sound.id !== id) };
        }),
      ),
  };
}

export const soundNotFound = () =>
  apiError({ status: 404, code: 'sound_not_found', message: '没有这个提示音，可能已经删掉了' });

function checkName(name: string): void {
  if (!soundNameFits(name)) throw apiError({ status: 400, code: 'invalid_request', message: '提示音的名字不合要求' });
}

function durationOf(wav: Uint8Array): number {
  const header = headerOf(wav);
  if (header?.sampleRate === sampleRate && header.durationMs >= minMs && header.durationMs <= maxMs)
    return header.durationMs;
  const message = '这段录音不是单声道、16 位、24 kHz、0.2 到 5 秒的 WAV';
  throw apiError({ status: 400, code: 'sound_invalid', message });
}

function headerOf(wav: Uint8Array): ReturnType<typeof readWavHeader> | undefined {
  try {
    return readWavHeader(wav);
  } catch {
    return undefined;
  }
}

/** Something like a few syllables, `ms` long: buzzes that swell and fall. */
export function spoken(ms: number): Float32Array<ArrayBuffer> {
  const syllables = Math.max(1, Math.round(ms / 230));
  return new Float32Array(Math.round((ms / 1000) * sampleRate)).map((_, i) => {
    const at = ((i / sampleRate) * 1000 * syllables) / ms;
    const swell = Math.sin(Math.PI * Math.min(1, (at % 1) * 1.15)) ** 0.7 * (1 - 0.18 * (Math.floor(at) % 3));
    const pitch = (2 * Math.PI * (150 + 22 * Math.sin(at * 2.3)) * i) / sampleRate;
    return Math.max(0, swell) * 0.22 * (Math.sin(pitch) + 0.6 * Math.sin(pitch * 3.01) + 0.4 * Math.sin(pitch * 7.03));
  });
}

/** 0.4 seconds before anything is said, 0.9 of talking, and nothing after it for as long as it goes on. */
const BEFORE = 400;
const SAID = 900;

export function fakeMicrophone(stage: Stage): Microphone {
  return {
    asks: async () => stage.world.microphone === 'asks',
    open: async () => {
      const { microphone } = stage.world;
      // Nobody answers the browser's question.
      if (microphone === 'asks') return new Promise<never>(() => undefined);
      if (microphone !== undefined && microphone !== 'silent') throw new RecordingError(microphone);
      return capture(stage, microphone === 'silent' ? new Float32Array() : spoken(SAID));
    },
  };
}

function capture(stage: Stage, said: Float32Array): Capture {
  const from = performance.now();
  stage.microphoneOn = true;
  const at = () => performance.now() - from;
  const drop = () => {
    stage.microphoneOn = false;
  };
  return {
    level: () => {
      const start = Math.round(((at() - BEFORE) / 1000) * sampleRate);
      const heard = start < 0 ? said.subarray(0, 0) : said.subarray(start, start + 1024);
      return Math.min(1, Math.sqrt(heard.reduce((sum, each) => sum + each * each, 0) / 1024) * 7);
    },
    finish: async () => {
      const all = new Float32Array(Math.round((Math.max(at(), BEFORE + SAID) / 1000) * sampleRate));
      all.set(said, Math.round((BEFORE / 1000) * sampleRate));
      drop();
      return [all];
    },
    drop,
  };
}
