import { CUSTOM_SOUND_LIMITS } from '@vibench/connection/notification-sounds';
import { type Take, takeOf } from '@/lib/sound-edit.ts';
import { decodeAudio } from './custom-sounds.ts';

// Records a sound of a few seconds (kb/plans/2026-12-25-notification-sound/custom-sounds.md, 录音). The recording
// stays in the page: it is decoded at once, whatever this browser records in, and what comes out is what is heard and
// saved. The microphone is let go of as soon as it stops, is cancelled, or fails.

/**
 * denied: the user or the browser said no; none: no microphone; insecure: a page over plain HTTP gets none;
 * unsupported: this browser cannot record, or not read what it recorded; silent: nothing was heard.
 */
export type RecordingFault = 'denied' | 'none' | 'insecure' | 'unsupported' | 'silent';

export type RecordingState =
  /** The microphone is being opened: without a question on the screen, or it is not known yet whether there is one. */
  | { phase: 'opening' }
  /** The browser asks the user whether it may. */
  | { phase: 'ask' }
  /** `levels`: how loud each part of it was so far, 0 to 1, of `RECORDING_PARTS` in all. */
  | { phase: 'on'; ms: number; levels: readonly number[] }
  /** Stopped, and being made into a sound. */
  | { phase: 'making'; ms: number; levels: readonly number[] }
  | { phase: 'done'; take: Take }
  | { phase: 'fail'; fault: RecordingFault };

/** One recording, from asking for the microphone on. */
export interface Recording {
  readonly state: RecordingState;
  /** For useSyncExternalStore. */
  watch: (listener: () => void) => () => void;
  /** Enough: what was recorded so far is it. */
  stop(): void;
  /** Lets go of the microphone and of what was recorded. */
  cancel(): void;
}

/** The microphone, while it records. */
export interface Capture {
  /** How loud it is right now, 0 to 1. */
  level(): number;
  /** Lets go of it; its recording as channels, at CUSTOM_SOUND_LIMITS.sampleRate. */
  finish(): Promise<Float32Array[]>;
  /** Lets go of it, and of the recording. */
  drop(): void;
}

export interface Microphone {
  /** Whether opening it puts the browser's question on the screen. */
  asks(): Promise<boolean>;
  /** Records from then on. Rejects with a RecordingError. */
  open(): Promise<Capture>;
}

export class RecordingError extends Error {
  readonly fault: RecordingFault;
  constructor(fault: RecordingFault, options?: ErrorOptions) {
    super(`could not record: ${fault}`, options);
    this.fault = fault;
  }
}

const { maxMs, sampleRate } = CUSTOM_SOUND_LIMITS;
/** Of the whole five seconds. */
export const RECORDING_PARTS = 60;
const PART_MS = maxMs / RECORDING_PARTS;

export function startRecording(microphone: Microphone, now: () => number = () => performance.now()): Recording {
  const listeners = new Set<() => void>();
  let state: RecordingState = { phase: 'opening' };
  let capture: Capture | undefined;
  let ticking: ReturnType<typeof setInterval> | undefined;
  let cancelled = false;

  const become = (next: RecordingState) => {
    if (cancelled) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const fail = (error: unknown) => {
    if (!cancelled && !(error instanceof RecordingError)) console.warn('could not record', error);
    become({ phase: 'fail', fault: error instanceof RecordingError ? error.fault : 'unsupported' });
  };
  const stop = async () => {
    if (state.phase !== 'on' || !capture) return;
    clearInterval(ticking);
    become({ ...state, phase: 'making' });
    const take = takeOf(await capture.finish(), sampleRate);
    become(take ? { phase: 'done', take } : { phase: 'fail', fault: 'silent' });
  };
  const run = async () => {
    void microphone.asks().then((asks) => {
      if (asks && state.phase === 'opening') become({ phase: 'ask' });
    });
    const opened = await microphone.open();
    if (cancelled) return opened.drop();
    capture = opened;
    const from = now();
    become({ phase: 'on', ms: 0, levels: [] });
    ticking = setInterval(() => {
      if (state.phase !== 'on') return;
      const ms = Math.min(maxMs, now() - from);
      // A page in the background is told late: the parts it missed are as loud as this one.
      const missed = Math.min(RECORDING_PARTS, Math.ceil(ms / PART_MS)) - state.levels.length;
      const levels = missed > 0 ? [...state.levels, ...Array<number>(missed).fill(opened.level())] : state.levels;
      become({ phase: 'on', ms, levels });
      if (ms >= maxMs) stop().catch(fail);
    }, PART_MS);
  };
  run().catch(fail);

  return {
    get state() {
      return state;
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    stop: () => void stop().catch(fail),
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      clearInterval(ticking);
      if (state.phase === 'on') capture?.drop();
    },
  };
}

/** What of the browser a microphone needs; a page over plain HTTP has no `mediaDevices`. */
export interface RecordingMeans {
  secure: boolean;
  mediaDevices: Pick<MediaDevices, 'getUserMedia'> | undefined;
  permissions: Pick<Permissions, 'query'> | undefined;
  MediaRecorder: typeof MediaRecorder | undefined;
  AudioContext: typeof AudioContext | undefined;
  decode: typeof decodeAudio;
}

const browserMeans = (): RecordingMeans => ({
  secure: window.isSecureContext,
  mediaDevices: navigator.mediaDevices,
  permissions: navigator.permissions,
  MediaRecorder: globalThis.MediaRecorder,
  AudioContext: globalThis.AudioContext,
  decode: decodeAudio,
});

export function browserMicrophone(means: () => RecordingMeans = browserMeans): Microphone {
  return {
    asks: async () => {
      const { permissions } = means();
      // Not every browser knows this name: then it may.
      const status = await permissions?.query({ name: 'microphone' as PermissionName }).catch(() => undefined);
      return status?.state !== 'granted' && status?.state !== 'denied';
    },
    open: async () => {
      const { secure, mediaDevices, MediaRecorder, AudioContext, decode } = means();
      if (!secure) throw new RecordingError('insecure');
      if (!mediaDevices || !MediaRecorder || !AudioContext) throw new RecordingError('unsupported');
      const stream = await mediaDevices.getUserMedia({ audio: true }).catch((error: unknown) => {
        throw new RecordingError(faultOf(error), { cause: error });
      });
      try {
        return capture(stream, new MediaRecorder(stream), new AudioContext(), decode);
      } catch (error) {
        release(stream);
        throw new RecordingError('unsupported', { cause: error });
      }
    },
  };
}

/** What getUserMedia said: https://w3c.github.io/mediacapture-main/#dom-mediadevices-getusermedia */
function faultOf(error: unknown): RecordingFault {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  // There is one, but another program holds it or it gives nothing: the same to do about it.
  if (['NotFoundError', 'NotReadableError', 'AbortError', 'OverconstrainedError'].includes(name)) return 'none';
  return 'unsupported';
}

function capture(stream: MediaStream, media: MediaRecorder, audio: AudioContext, decode: typeof decodeAudio): Capture {
  const chunks: Blob[] = [];
  media.ondataavailable = ({ data }) => void chunks.push(data);
  // It also ends by itself, when the microphone is pulled out.
  const ended = new Promise<void>((resolve) => {
    media.onstop = () => resolve();
  });
  const analyser = audio.createAnalyser();
  analyser.fftSize = 1024;
  audio.createMediaStreamSource(stream).connect(analyser);
  const heard = new Float32Array(analyser.fftSize);
  void audio.resume().catch(() => undefined);
  media.start();
  const end = () => {
    if (media.state !== 'inactive') media.stop();
    release(stream);
    void audio.close().catch(() => undefined);
  };
  return {
    level: () => {
      analyser.getFloatTimeDomainData(heard);
      return Math.min(1, Math.sqrt(heard.reduce((sum, each) => sum + each * each, 0) / heard.length) * 7);
    },
    finish: async () => {
      end();
      await ended;
      return decode(await new Blob(chunks, { type: media.mimeType }).arrayBuffer());
    },
    drop: end,
  };
}

function release(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}
