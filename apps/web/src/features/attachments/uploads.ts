import { ApiError } from '../../lib/api/client.ts';
import type { OutboxOptions } from '../../lib/coordinator-outbox.ts';

type Hold = 'queue' | 'connection' | undefined;
type Send<T> = (signal: AbortSignal, progress: (value: number) => void) => Promise<T>;

// A draft can outlive every component that displays it. Only its tile subscribes to byte counts.
const jobs = new Map<string, AbortController>();
const pending = new Set<() => void>();
const listeners = new Map<string, Set<() => void>>();
const values = new Map<string, number>();
let active = 0;
let connection: OutboxOptions['connection'] | undefined;

function show(key: string, value?: number) {
  if (values.get(key) === value) return;
  if (value === undefined) values.delete(key);
  else values.set(key, value);
  listeners.get(key)?.forEach((listener) => listener());
}

function online(signal: AbortSignal) {
  if (connection?.downSince() === undefined) return;
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      if (!signal.aborted && connection?.downSince() !== undefined) return;
      off();
      signal.removeEventListener('abort', finish);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    };
    const off = connection!.watch(finish);
    signal.addEventListener('abort', finish, { once: true });
    finish();
  });
}

async function deliver<T>(key: string, signal: AbortSignal, send: Send<T>, hold: (state: Hold) => void) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    hold(undefined);
    let last = -Infinity;
    try {
      return await send(signal, (value) => {
        if (signal.aborted || Date.now() - last < 250) return;
        last = Date.now();
        show(key, Math.min(99, Math.floor(value)));
      });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ApiError) || (error.code !== 'outcome_unknown' && error.code !== 'network_error'))
        throw error;
      if (attempt >= 3) throw new ApiError(error.status, error.code, '连接断了，已重传 3 次');
      show(key);
      hold('connection');
      await online(signal);
    }
  }
}

function startNext() {
  while (active < 3 && pending.size) pending.values().next().value!();
}

export const uploads = {
  get busy() {
    return jobs.size > 0;
  },
  connect(source: OutboxOptions['connection']) {
    connection = source;
  },
  progress: (key: string) => values.get(key),
  watch(key: string, listener: () => void) {
    const set = listeners.get(key) ?? new Set();
    listeners.set(key, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) listeners.delete(key);
    };
  },
  cancel(key: string) {
    jobs.get(key)?.abort();
  },
  clear() {
    for (const controller of jobs.values()) controller.abort();
  },
  run<T>(key: string, send: Send<T>, hold: (state: Hold) => void = () => {}): Promise<T> {
    const controller = new AbortController();
    const { signal } = controller;
    jobs.set(key, controller);
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        pending.delete(start);
        jobs.delete(key);
        reject(signal.reason);
      };
      const start = () => {
        pending.delete(start);
        signal.removeEventListener('abort', cancel);
        active++;
        resolve(
          deliver(key, signal, send, hold).finally(() => {
            show(key);
            jobs.delete(key);
            active--;
            startNext();
          }),
        );
      };
      pending.add(start);
      signal.addEventListener('abort', cancel, { once: true });
      if (active >= 3) hold('queue');
      startNext();
    });
  },
};
