import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api/client.ts';
import { uploads } from '../src/features/attachments/uploads.ts';

afterEach(() => {
  uploads.clear();
  vi.useRealTimers();
});

it('a broken connection waits for recovery, retries three times, then fails', async () => {
  vi.useFakeTimers();
  let down = false;
  const listeners = new Set<() => void>();
  uploads.connect({
    downSince: () => (down ? 0 : undefined),
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const held = vi.fn();
  const send = vi.fn(async () => {
    down = true;
    throw new ApiError(0, 'outcome_unknown', 'cut');
  });
  const result = uploads.run('a', send, held).catch((e) => e);
  for (let tries = 1; tries <= 3; tries++) {
    await vi.advanceTimersByTimeAsync(60000);
    expect(send).toHaveBeenCalledTimes(tries);
    expect(held).toHaveBeenLastCalledWith('connection');
    down = false;
    for (const wake of [...listeners]) wake();
  }
  expect(await result).toMatchObject({ code: 'outcome_unknown', message: '连接断了，已重传 3 次' });
  expect(send).toHaveBeenCalledTimes(4);
  expect(listeners.size).toBe(0);
});

it('a refusal is final, network errors retry, removal aborts, and only three start', async () => {
  uploads.connect({ downSince: () => undefined, watch: () => () => {} });
  const held = vi.fn();
  const signals: AbortSignal[] = [];
  const wait = (signal: AbortSignal) =>
    new Promise<void>((_, reject) => {
      signals.push(signal);
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  const pending = ['1', '2', '3', '4'].map((id) => uploads.run(id, wait, held).catch((e) => e));
  expect(signals).toHaveLength(3);
  expect(held).toHaveBeenLastCalledWith('queue');
  uploads.cancel('1');
  await pending[0];
  expect(signals[0]!.aborted).toBe(true);
  expect(signals).toHaveLength(4);
  uploads.clear();
  await Promise.all(pending);
  const send = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(0, 'network_error', 'cut'))
    .mockRejectedValue(new ApiError(429, 'upload_limit', 'full'));
  await expect(uploads.run('5', send, held)).rejects.toMatchObject({ status: 429 });
  expect(send).toHaveBeenCalledTimes(2);
});
