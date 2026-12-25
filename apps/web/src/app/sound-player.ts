import type { BuiltinSoundId } from '@vibench/connection/notification-sounds';
import { builtinSound, renderSound } from '@/lib/notice-sound.ts';
import type { Samples } from '@/lib/sound-edit.ts';

// Plays a notice's sound (kb/plans/2026-12-25-notification-sound/page-alerts.md, A6). A browser may not let a page
// play that was never pressed since it was loaded: `state` says so, and the first press anywhere on it changes that.
// Between two sounds the audio is suspended, as an open one keeps a Mac from going to sleep.

/** locked: the browser wants a press on the page first; unsupported: it has no way to play. */
export type SoundState = 'ready' | 'locked' | 'unsupported';

/** A sound that has not started by then never does: it would come late. */
const START_LIMIT_MS = 1000;
/** Which of them unlocks the audio differs between browsers and between a mouse and a finger. */
const PRESSES = ['pointerdown', 'pointerup', 'touchend', 'keydown'] as const;

/** What can be played: a built-in sound by its ID, or a recorded one's samples. */
export type Playable = BuiltinSoundId | Samples;

export interface SoundPlayer {
  readonly state: SoundState;
  /** For useSyncExternalStore. */
  watch: (listener: () => void) => () => void;
  /** Opens the audio, which says whether a press is needed, and waits for one. */
  start(target: Pick<EventTarget, 'addEventListener'>): void;
  /**
   * Plays it in place of the one playing; `volume` 0 to 100. Whether it was heard; if so, `ended` is called once it
   * is over, was stopped, or another took its place.
   */
  play(sound: Playable, volume: number, ended?: () => void): Promise<boolean>;
  /** Stops the one playing. */
  stop(): void;
}

export function createSoundPlayer(open: () => AudioContext | undefined = openAudio): SoundPlayer {
  const listeners = new Set<() => void>();
  const rendered = new Map<BuiltinSoundId, AudioBuffer>();
  let context: AudioContext | undefined;
  let state: SoundState = 'locked';
  let playing: AudioBufferSourceNode | undefined;

  const become = (next: SoundState) => {
    if (state === next) return;
    state = next;
    for (const listener of listeners) listener();
  };
  /** Resolves with whether it runs: where it is locked, resume() may never settle. */
  const run = async (audio: AudioContext): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, START_LIMIT_MS);
    });
    await Promise.race([audio.resume().catch(() => undefined), late]);
    clearTimeout(timer);
    const running = audio.state === 'running';
    become(running ? 'ready' : 'locked');
    return running;
  };
  const rest = (audio: AudioContext) => {
    if (!playing) void audio.suspend().catch(() => undefined);
  };
  const unlock = (audio: AudioContext) =>
    run(audio).then(
      () => rest(audio),
      () => undefined,
    );
  const buffer = (audio: AudioContext, sound: Playable) => {
    if (typeof sound !== 'string') return bufferOf(audio, sound);
    const held = rendered.get(sound);
    if (held) return held;
    const { sampleRate } = audio;
    const made = bufferOf(audio, { samples: renderSound(builtinSound(sound), sampleRate), sampleRate });
    rendered.set(sound, made);
    return made;
  };

  return {
    get state() {
      return state;
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start: (target) => {
      if (context) return;
      context = open();
      if (!context) return become('unsupported');
      const audio = context;
      void unlock(audio);
      const pressed = () => {
        if (state === 'locked') void unlock(audio);
      };
      for (const press of PRESSES) target.addEventListener(press, pressed, { capture: true, passive: true });
    },
    play: async (sound, volume, ended) => {
      const audio = context;
      if (!audio || !(await run(audio))) return false;
      playing?.stop();
      const source = audio.createBufferSource();
      source.buffer = buffer(audio, sound);
      const gain = audio.createGain();
      // As the ear takes it: half way sounds about half as loud.
      gain.gain.value = (volume / 100) ** 1.7;
      source.connect(gain).connect(audio.destination);
      source.onended = () => {
        ended?.();
        if (playing !== source) return;
        playing = undefined;
        rest(audio);
      };
      playing = source;
      source.start();
      return true;
    },
    stop: () => playing?.stop(),
  };
}

function bufferOf(audio: AudioContext, { samples, sampleRate }: Samples): AudioBuffer {
  const made = audio.createBuffer(1, samples.length, sampleRate);
  made.copyToChannel(samples, 0);
  return made;
}

function openAudio(): AudioContext | undefined {
  return typeof AudioContext === 'undefined' ? undefined : new AudioContext();
}
