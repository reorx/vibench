import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rereadWhileChecked } from '../src/lib/agent-directory.ts';

// A picker shows the models of the last check while the device is asked again. Some answers are never pushed (Claude
// API's, a refusal, no answer at all), so what is still being checked is read again: a few times, not for ever.

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('一直没查完：只再读两次', () => {
  const read = vi.fn();
  rereadWhileChecked(read);
  vi.advanceTimersByTime(9_000);
  expect(read).toHaveBeenCalledTimes(0);
  vi.advanceTimersByTime(1_000);
  expect(read).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(3_600_000);
  expect(read).toHaveBeenCalledTimes(2);
});

it('查完了或关掉了：不再读', () => {
  const read = vi.fn();
  const stop = rereadWhileChecked(read);
  vi.advanceTimersByTime(10_000);
  stop();
  vi.advanceTimersByTime(3_600_000);
  expect(read).toHaveBeenCalledTimes(1);
});
