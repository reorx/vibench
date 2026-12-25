import type { SoundPlayer } from '@/app/sound-player.ts';
import type { Stage } from './stage.ts';

/** What the page would have played, in order. */
export interface PlayedSound {
  /** A built-in sound's ID; of a recorded one, how long it is: `600 ms`. */
  id: string;
  volume: number;
}

/** The page's sounds, played by nobody: kept in `server.sounds`. `world.sound` is what the browser lets it do. */
export function fakeSoundPlayer(stage: Stage): SoundPlayer {
  let over: (() => void) | undefined;
  const stop = () => {
    over?.();
    over = undefined;
  };
  return {
    get state() {
      return stage.world.sound ?? 'ready';
    },
    watch: () => () => undefined,
    start: () => undefined,
    stop,
    play: async (sound, volume, ended) => {
      if ((stage.world.sound ?? 'ready') !== 'ready') return false;
      stop();
      over = ended;
      const ms = typeof sound === 'string' ? 0 : Math.round((sound.samples.length / sound.sampleRate) * 1000);
      stage.sounds.push({ id: typeof sound === 'string' ? sound : `${ms} ms`, volume });
      return true;
    },
  };
}
