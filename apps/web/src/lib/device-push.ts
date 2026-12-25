import type { PushClient } from './push-client.ts';
import type { HeldSubscription, PushEnvironment } from './push-support.ts';

// What this browser allows and holds of notifications, read once for the whole page: the notifications page, the mark
// beside the menu, and the page that alerts (app/page-alerts.ts) go by the same answer.

export interface DevicePushState {
  env: PushEnvironment;
  /** This browser's push subscription; undefined until it is read. */
  held: HeldSubscription | null | undefined;
}

export interface DevicePush {
  readonly state: DevicePushState;
  /** For useSyncExternalStore. While anybody watches, coming back to the page reads it again. */
  watch: (listener: () => void) => () => void;
  /** Reads both again; resolves with what is held. */
  read(): Promise<HeldSubscription | null>;
  /** This page subscribed, or dropped the subscription. */
  hold(held: HeldSubscription | null): void;
  /** For the stories: as a page just opened. */
  reset(): void;
}

/** Runs the callback whenever the page is in front again; the answer ends that. */
export function onReturn(run: () => void): () => void {
  const back = () => {
    if (document.visibilityState === 'visible') run();
  };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  return () => {
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
  };
}

/** `onReturn` runs the callback each time the user may have come back from the system's settings; its answer ends that. */
export function createDevicePush(
  push: Pick<PushClient, 'environment' | 'current'>,
  onReturn: (run: () => void) => () => void,
): DevicePush {
  const listeners = new Set<() => void>();
  let state: DevicePushState | undefined;
  let stopFollowing: (() => void) | undefined;
  // A read that was asked for before the page subscribed or dropped says nothing any more.
  let generation = 0;
  const current = () => (state ??= { env: push.environment(), held: undefined });
  const now = (next: DevicePushState) => {
    if (JSON.stringify(next) === JSON.stringify(current())) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const read = async () => {
    const mine = ++generation;
    const env = push.environment();
    now({ ...current(), env });
    // Without the permission there is none, and only asking for it freezes a page in Playwright's WebKit.
    const held =
      env.hasServiceWorker && env.hasPushManager && env.permission === 'granted'
        ? await push.current().catch((error: unknown) => {
            console.warn('could not read the push subscription', error);
            return null;
          })
        : null;
    if (mine === generation) now({ ...current(), held });
    return held;
  };
  return {
    get state() {
      return current();
    },
    watch: (listener) => {
      listeners.add(listener);
      stopFollowing ??= onReturn(() => void read());
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stopFollowing?.();
        stopFollowing = undefined;
      };
    },
    read,
    hold: (held) => {
      generation += 1;
      now({ env: push.environment(), held });
    },
    reset: () => {
      generation += 1;
      state = undefined;
    },
  };
}
