import { type CSSProperties, useRef, useState } from 'react';
import { recordedSound, soundPlayer } from '@/app/runtime.ts';
import type { Playable } from '@/app/sound-player.ts';
import { builtinSound, soundLength } from '@/lib/notice-sound.ts';
import type { NoticeSound } from '@/lib/notification-settings.ts';
import type { Samples } from '@/lib/sound-edit.ts';
import { useAlertPrefs } from './use-device-notices.ts';

/** A sound of the settings, or a recording that is not saved yet. */
type Heard = NoticeSound | Samples;

/** Listening to the sounds on the page, one at a time, as loud as this device has them; its switch does not count. */
export interface Listening {
  /** Where on the page the one playing was started. */
  at: string | null;
  /** How long it takes, for the drawing that runs along. */
  style: CSSProperties;
  play: (sound: Heard, at: string) => void;
  stop: () => void;
}

/** What the player takes for it: a recorded one is fetched the first time. */
export const playableOf = async (sound: Heard): Promise<Playable> =>
  typeof sound === 'string' || 'samples' in sound ? sound : recordedSound(sound);

function lengthOf(sound: Heard): number {
  if (typeof sound === 'string') return soundLength(builtinSound(sound));
  return 'samples' in sound ? (sound.samples.length / sound.sampleRate) * 1000 : sound.durationMs;
}

export function useListening(): Listening {
  const { volume } = useAlertPrefs();
  const [playing, setPlaying] = useState<{ at: string; ms: number } | null>(null);
  /** The last one asked for: one still being fetched when another is, or when it is stopped, does not play. */
  const wanted = useRef<object | null>(null);
  return {
    at: playing?.at ?? null,
    style: { '--ms': `${playing?.ms ?? 0}ms` } as CSSProperties,
    play: (sound, at) => {
      const mine = { at, ms: lengthOf(sound) };
      wanted.current = mine;
      setPlaying(mine);
      // The one before it ends as this one begins: only the last says that nothing plays.
      const over = () => setPlaying((now) => (now === mine ? null : now));
      const start = async () => {
        const playable = await playableOf(sound);
        return wanted.current === mine && soundPlayer.play(playable, volume, over);
      };
      start().then(
        (heard) => {
          if (!heard) over();
        },
        (error: unknown) => {
          console.warn('could not play a recorded sound', error);
          over();
        },
      );
    },
    stop: () => {
      wanted.current = null;
      if (playing) soundPlayer.stop();
      setPlaying(null);
    },
  };
}
