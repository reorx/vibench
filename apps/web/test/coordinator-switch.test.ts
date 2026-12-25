import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, holdFor, sameCoordinator, wordsIn, WORDS_MS } from '../src/lib/coordinator-switch.ts';

// How long the page before stays while another Coordinator is read (kb/plans/2026-12-25-coordinator-switch/index.md),
// with the clock in the test's hands. What the routes make of it is in test/coordinator-switch-page.test.tsx.

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Holds for `ready`; says when it let go, by the test's clock. */
function held(ready: Promise<unknown>, signal = new AbortController().signal) {
  const start = Date.now();
  const at: { ms?: number; there?: boolean } = {};
  void holdFor(ready, signal).then((there) => Object.assign(at, { ms: Date.now() - start, there }));
  return at;
}

describe('holdFor：旧页面留到内容到，最多 0.6 秒', () => {
  it.each([
    ['内容 0.1 秒到', 100, 100, true],
    ['内容 0.599 秒到', HOLD_MS - 1, HOLD_MS - 1, true],
    ['内容 2 秒才到', 2000, HOLD_MS, false],
  ])('%s', async (_, arrives, letGo, there) => {
    const at = held(after(arrives));
    await vi.advanceTimersByTimeAsync(letGo - 1);
    expect(at.ms).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(at).toEqual({ ms: letGo, there });
  });

  it('读失败也照常放行，由新页面自己说', async () => {
    const at = held(after(80).then(() => Promise.reject(new Error('读不到'))));
    await vi.advanceTimersByTimeAsync(80);
    expect(at).toEqual({ ms: 80, there: false });
  });

  it('被中止时马上放行，不留计时器', async () => {
    const away = new AbortController();
    const at = held(new Promise(() => undefined), away.signal);
    await vi.advanceTimersByTimeAsync(200);
    away.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(at).toEqual({ ms: 200, there: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('内容先到时，也不留计时器', async () => {
    held(Promise.resolve());
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('只有换了 Coordinator 才再等：同一个里改地址参数不等', () => {
  const at = (coordinatorId?: string) => ({ coordinatorId });
  expect(sameCoordinator({ currentParams: at('a'), nextParams: at('a') })).toBe(true);
  expect(sameCoordinator({ currentParams: at('a'), nextParams: at('b') })).toBe(false);
  expect(sameCoordinator({ currentParams: at(), nextParams: at('b') })).toBe(false);
});

it('从点下去算满 2 秒才说话，已经等过的时间算在内', () => {
  expect(wordsIn(1000, 1000)).toBe(WORDS_MS);
  expect(wordsIn(1000, 1000 + HOLD_MS)).toBe(WORDS_MS - HOLD_MS);
  expect(wordsIn(1000, 9000)).toBe(0);
});
