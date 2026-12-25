import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSoundPlayer } from '../src/app/sound-player.ts';

// Playing a notice's sound (kb/plans/2026-12-25-notification-sound/page-alerts.md, 提示音「出不了声的时候要说」). The
// browser's audio is a stand-in: one that is locked leaves resume() without an answer, as Chrome does.

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function browserAudio({ locked = false } = {}) {
  const sources: { stopped: boolean; started: boolean; onended: (() => void) | null; stop(): void }[] = [];
  const gains: number[] = [];
  /** Of each that was made: its samples and its rate. */
  const buffers: [number, number][] = [];
  const audio = {
    locked,
    state: 'suspended' as AudioContextState,
    sampleRate: 8_000,
    destination: {},
    resume: () => {
      if (audio.locked) return new Promise<void>(() => {});
      audio.state = 'running';
      return Promise.resolve();
    },
    suspend: async () => {
      audio.state = 'suspended';
    },
    createBuffer: (_channels: number, length: number, rate: number) => {
      buffers.push([length, rate]);
      return { copyToChannel: () => {} };
    },
    createBufferSource: () => {
      const source = {
        buffer: null,
        stopped: false,
        started: false,
        onended: null,
        connect: (next: unknown) => next,
        start: () => {
          source.started = true;
        },
        stop: () => {
          source.stopped = true;
        },
      };
      sources.push(source);
      return source;
    },
    createGain: () => {
      const gain = { value: 1 };
      return {
        gain: {
          set value(value: number) {
            gain.value = value;
            gains.push(value);
          },
        },
        connect: (next: unknown) => next,
      };
    },
  };
  return { audio, sources, gains, buffers, open: () => audio as unknown as AudioContext };
}

async function opened(browser: ReturnType<typeof browserAudio>) {
  const page = new EventTarget();
  const player = createSoundPlayer(browser.open);
  player.start(page);
  await vi.advanceTimersByTimeAsync(1_000);
  return { page, player };
}

describe('能不能出声', () => {
  it('浏览器让它出声：页面打开就知道，不出声的时候音频停着', async () => {
    const browser = browserAudio();
    const { player } = await opened(browser);
    expect(player.state).toBe('ready');
    expect(browser.audio.state).toBe('suspended');
  });

  it('没被点过：说出不了声；点一下以后可以了，并告诉在看的', async () => {
    const browser = browserAudio({ locked: true });
    const { page, player } = await opened(browser);
    expect(player.state).toBe('locked');
    const told = vi.fn();
    player.watch(told);
    browser.audio.locked = false;
    page.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(0);
    expect(player.state).toBe('ready');
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('浏览器没有音频：说不支持', async () => {
    const player = createSoundPlayer(() => undefined);
    player.start(new EventTarget());
    expect(player.state).toBe('unsupported');
    expect(await player.play('rise', 60)).toBe(false);
  });
});

describe('播放', () => {
  it('音量按耳朵听到的算：100 是原样，一半的音量远不到一半的幅度', async () => {
    const browser = browserAudio();
    const { player } = await opened(browser);
    expect(await player.play('rise', 100)).toBe(true);
    expect(await player.play('rise', 50)).toBe(true);
    expect(browser.gains[0]).toBe(1);
    expect(browser.gains[1]).toBeCloseTo(0.31, 2);
  });

  it('录的音按它自己的采样率放，不当成浏览器的', async () => {
    const browser = browserAudio();
    const { player } = await opened(browser);
    const ended = vi.fn();
    expect(await player.play({ samples: new Float32Array(2400), sampleRate: 24_000 }, 60, ended)).toBe(true);
    expect(browser.buffers).toEqual([[2400, 24_000]]);
    browser.sources[0]!.onended?.();
    expect(ended).toHaveBeenCalledOnce();
  });

  it('后一个代替前一个；放完才让音频停下', async () => {
    const browser = browserAudio();
    const { player } = await opened(browser);
    await player.play('rise', 60);
    await player.play('tap', 60);
    const [first, second] = browser.sources;
    expect([first!.stopped, second!.started]).toEqual([true, true]);
    first!.onended?.();
    expect(browser.audio.state).toBe('running');
    second!.onended?.();
    expect(browser.audio.state).toBe('suspended');
  });

  it('放完、被停下、被下一个代替，都告诉要听的那一方一次；没响过的不说', async () => {
    const browser = browserAudio();
    const { player } = await opened(browser);
    const ended = [vi.fn(), vi.fn(), vi.fn()] as const;
    await player.play('rise', 60, ended[0]);
    await player.play('tap', 60, ended[1]);
    browser.sources[0]!.onended?.();
    expect(ended.map((each) => each.mock.calls.length)).toEqual([1, 0, 0]);
    player.stop();
    expect(browser.sources[1]!.stopped).toBe(true);
    browser.sources[1]!.onended?.();
    expect(browser.audio.state).toBe('suspended');
    browser.audio.locked = true;
    const heard = player.play('rise', 60, ended[2]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await heard).toBe(false);
    player.stop();
    expect(ended.map((each) => each.mock.calls.length)).toEqual([1, 1, 0]);
  });

  it('一秒里没能开始：不响了，过后也不补', async () => {
    const browser = browserAudio();
    const { player } = await opened(browser);
    browser.audio.locked = true;
    const heard = player.play('rise', 60);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await heard).toBe(false);
    expect(player.state).toBe('locked');
    expect(browser.sources).toEqual([]);
  });
});
