import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  browserMicrophone,
  RECORDING_PARTS,
  type RecordingFault,
  type RecordingMeans,
  startRecording,
} from '../src/app/recorder.ts';

// Recording a sound (kb/plans/2026-12-25-notification-sound/custom-sounds.md, 录音): when it stops, what it says when
// it cannot, and that the microphone is let go of every time. The browser's microphone, its recorder and the clock
// are stand-ins.

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const RATE = 24_000;
const tone = (ms: number, loud = 0.3) =>
  Float32Array.from({ length: Math.round((ms / 1000) * RATE) }, (_, i) => Math.sin(i / 7) * loud);
const named = (name: string) => Object.assign(new Error(name), { name });

interface Given extends Partial<Pick<RecordingMeans, 'secure' | 'permissions' | 'decode'>> {
  /** What asking for the microphone comes to; a stream when it is settled. */
  asked?: Promise<unknown>;
  /** The browser has no recorder of its own. */
  bare?: boolean;
  /** It has one that does not take this microphone. */
  picky?: boolean;
  /** What was said into it, as the browser decodes it. */
  said?: Float32Array[];
}

function browser({ asked = Promise.resolve(), bare = false, picky = false, said = [tone(1000)], ...given }: Given = {}) {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  const events: string[] = [];
  const state = { loud: 0.05, recording: undefined as undefined | { state: string } };
  class Recorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor() {
      if (picky) throw named('NotSupportedError');
      state.recording = this;
    }
    start() {
      this.state = 'recording';
      events.push('start');
    }
    stop() {
      this.state = 'inactive';
      events.push('stop');
      void Promise.resolve().then(() => {
        this.ondataavailable?.({ data: new Blob(['sound']) });
        this.onstop?.();
      });
    }
  }
  class Context {
    createAnalyser = () => ({
      fftSize: 2048,
      getFloatTimeDomainData: (into: Float32Array) => void into.fill(state.loud),
    });
    createMediaStreamSource = () => ({ connect: () => undefined });
    resume = async () => undefined;
    close = async () => void events.push('close');
  }
  const decoded: number[] = [];
  const means = {
    secure: true,
    permissions: { query: async () => ({ state: 'prompt' }) },
    decode: async (file: ArrayBuffer) => {
      decoded.push(file.byteLength);
      return said;
    },
    ...given,
    mediaDevices: bare ? undefined : { getUserMedia: () => asked.then(() => ({ getTracks: () => tracks })) },
    MediaRecorder: Recorder,
    AudioContext: Context,
  } as unknown as RecordingMeans;
  return { means, tracks, events, state, decoded, released: () => tracks.every(({ stop }) => stop.mock.calls.length > 0) };
}

const begin = (given?: Given) => {
  const page = browser(given);
  const recording = startRecording(browserMicrophone(() => page.means));
  return { ...page, recording };
};
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('录音', () => {
  it('先等浏览器问用户，允许后马上开始；按「停止」就做成一段声音，麦克风关掉', async () => {
    let allow = () => {};
    const { recording, tracks, events, released, decoded } = begin({ asked: new Promise<void>((yes) => (allow = yes)) });
    expect(recording.state).toEqual({ phase: 'opening' });
    await settle();
    expect(recording.state).toEqual({ phase: 'ask' });
    allow();
    await settle();
    expect(recording.state).toEqual({ phase: 'on', ms: 0, levels: [] });
    await vi.advanceTimersByTimeAsync(1000);
    const heard = recording.state;
    if (heard.phase !== 'on') throw new Error(heard.phase);
    expect(heard.levels).toHaveLength(12);
    expect(heard.levels[0]).toBeCloseTo(0.35, 5);
    expect(tracks[0]!.stop).not.toHaveBeenCalled();

    recording.stop();
    expect(recording.state.phase).toBe('making');
    await settle();
    expect(recording.state).toMatchObject({ phase: 'done', take: { sampleRate: RATE, cutMs: 0 } });
    expect(decoded).toEqual([5]);
    expect(released()).toBe(true);
    expect(events).toEqual(['start', 'stop', 'close']);
  });

  it('已经允许过的，不说「请允许」', async () => {
    const phases: string[] = [];
    const permissions = { query: async () => ({ state: 'granted' }) } as unknown as Permissions;
    const { recording } = begin({ permissions });
    recording.watch(() => phases.push(recording.state.phase));
    await settle();
    expect(phases).toEqual(['on']);
  });

  it('录满 5 秒自己停；音量条正好画满', async () => {
    const { recording, released } = begin({ said: [tone(5000)] });
    await vi.advanceTimersByTimeAsync(4900);
    expect(recording.state.phase).toBe('on');
    let last = recording.state;
    recording.watch(() => {
      if (recording.state.phase === 'on') last = recording.state;
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(last).toMatchObject({ phase: 'on', ms: 5000 });
    expect(last.phase === 'on' && last.levels.length).toBe(RECORDING_PARTS);
    expect(recording.state.phase).toBe('done');
    expect(released()).toBe(true);
  });

  it('取消：麦克风立刻关掉，录的不要了，之后什么都不再变', async () => {
    const { recording, released, decoded } = begin();
    await vi.advanceTimersByTimeAsync(800);
    const heard = vi.fn();
    recording.watch(heard);
    recording.cancel();
    expect(released()).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(heard).not.toHaveBeenCalled();
    expect(decoded).toEqual([]);
  });

  it('还在等用户允许时取消：后来允许了也不录，马上关掉', async () => {
    let allow = () => {};
    const { recording, released, state } = begin({ asked: new Promise<void>((yes) => (allow = yes)) });
    await settle();
    recording.cancel();
    allow();
    await settle();
    expect(released()).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(state.recording?.state).toBe('inactive');
    expect(recording.state.phase).toBe('ask');
  });

  it('麦克风中途被拔掉：到时间照样拿到前面录的', async () => {
    const { recording, state } = begin();
    await vi.advanceTimersByTimeAsync(500);
    (state.recording as unknown as { stop(): void }).stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(recording.state.phase).toBe('done');
  });
});

describe('录不成', () => {
  const failing: [string, Given, RecordingFault][] = [
    ['用户或系统不允许', { asked: Promise.reject(named('NotAllowedError')) }, 'denied'],
    ['没有麦克风', { asked: Promise.reject(named('NotFoundError')) }, 'none'],
    ['被别的程序占着', { asked: Promise.reject(named('NotReadableError')) }, 'none'],
    ['说不出原因的失败', { asked: Promise.reject(named('TypeError')) }, 'unsupported'],
    ['不是 HTTPS', { secure: false, bare: true }, 'insecure'],
    ['浏览器没有录音', { bare: true }, 'unsupported'],
  ];
  for (const [, { asked }] of failing) asked?.catch(() => undefined);

  it.each(failing)('%s', async (_name, given, fault) => {
    const { recording } = begin(given);
    await settle();
    expect(recording.state).toEqual({ phase: 'fail', fault });
  });

  it('麦克风开了，浏览器却录不了它：麦克风也要关掉', async () => {
    const { recording, released } = begin({ picky: true });
    await settle();
    expect(recording.state).toEqual({ phase: 'fail', fault: 'unsupported' });
    expect(released()).toBe(true);
  });

  it('录到的全是静音，或者只有一声咳嗽那么短', async () => {
    for (const said of [[new Float32Array(RATE * 2)], [tone(80)]]) {
      const { recording, released } = begin({ said });
      await vi.advanceTimersByTimeAsync(2000);
      recording.stop();
      await settle();
      expect(recording.state).toEqual({ phase: 'fail', fault: 'silent' });
      expect(released()).toBe(true);
    }
  });

  it('这个浏览器解不开自己录的：说这台设备上不能录音', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { recording, released } = begin({ decode: () => Promise.reject(named('EncodingError')) });
    await vi.advanceTimersByTimeAsync(1000);
    recording.stop();
    await settle();
    expect(recording.state).toEqual({ phase: 'fail', fault: 'unsupported' });
    expect(released()).toBe(true);
    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
  });
});
