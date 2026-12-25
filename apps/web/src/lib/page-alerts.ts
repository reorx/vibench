import type { NoticeEvent, NotificationPreferences, PushSettings, PushSubscriptionView } from './api/types.ts';
import { type NoticeSound, resolveSound } from './notification-settings.ts';
import {
  type HeldSubscription,
  type PushAvailability,
  type PushEnvironment,
  pushAvailability,
} from './push-support.ts';

// What this device does about a notice while a page is open, and what it says of its own notifications
// (kb/plans/2026-12-25-notification-sound/page-alerts.md). Pure: app/page-alerts.ts does it, features/notifications/
// shows it.

/** Which of the two marks the user does not want to see any more on this device. */
export type QuietMark = 'off' | 'denied';

/** What this browser keeps for itself (localStorage). */
export interface AlertPrefs {
  /** False only after the notifications were turned off here: a page cannot give the permission back. */
  notify: boolean;
  sound: boolean;
  /** 5 to 100. */
  volume: number;
  /** The page has said once where the first sound came from. */
  hintSeen: boolean;
  quiet: QuietMark[];
}

export const ALERT_PREFS_KEY = 'vibench.alerts.v1';
export const DEFAULT_ALERT_PREFS: AlertPrefs = { notify: true, sound: true, volume: 60, hintSeen: false, quiet: [] };

/** What was kept, field by field: one that cannot be read is as if it had never been set. */
export function readAlertPrefs(text: string | null): AlertPrefs {
  const kept = parsed(text);
  const flag = (name: 'notify' | 'sound' | 'hintSeen') =>
    typeof kept[name] === 'boolean' ? kept[name] : DEFAULT_ALERT_PREFS[name];
  const { volume, quiet } = kept;
  return {
    notify: flag('notify'),
    sound: flag('sound'),
    volume: typeof volume === 'number' && volume >= 5 && volume <= 100 ? volume : DEFAULT_ALERT_PREFS.volume,
    hintSeen: flag('hintSeen'),
    quiet: Array.isArray(quiet) ? quiet.filter((mark) => mark === 'off' || mark === 'denied') : [],
  };
}

function parsed(text: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? '');
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export interface AlertPrefStore {
  readonly prefs: AlertPrefs;
  /** For useSyncExternalStore. */
  watch: (listener: () => void) => () => void;
  set(changes: Partial<AlertPrefs>): void;
  /** The browser's `storage` event: another window changed them. */
  follow(event: Pick<StorageEvent, 'key'>): void;
  /** For the stories: read again. */
  reset(): void;
}

/** `storage` is reached for each time: only that may throw where the browser forbids it. */
export function createAlertPrefs(storage: () => Pick<Storage, 'getItem' | 'setItem'> | undefined): AlertPrefStore {
  const listeners = new Set<() => void>();
  const read = () => {
    try {
      return readAlertPrefs(storage()?.getItem(ALERT_PREFS_KEY) ?? null);
    } catch {
      return DEFAULT_ALERT_PREFS;
    }
  };
  let prefs = read();
  const now = (next: AlertPrefs) => {
    prefs = next;
    for (const listener of listeners) listener();
  };
  return {
    get prefs() {
      return prefs;
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set: (changes) => {
      const next = { ...prefs, ...changes };
      try {
        storage()?.setItem(ALERT_PREFS_KEY, JSON.stringify(next));
      } catch {
        // Without storage they hold in this window only.
      }
      now(next);
    },
    // A null key: everything was cleared.
    follow: ({ key }) => {
      if (key === null || key === ALERT_PREFS_KEY) now(read());
    },
    reset: () => now(read()),
  };
}

/** What the page can do right now. */
export interface AlertMeans {
  /** The browser lets it show a system notification. */
  notifies: boolean;
  /** The browser lets it play. */
  sounds: boolean;
}

export interface Alert {
  notify: boolean;
  sound: NoticeSound | null;
}

/**
 * What this page does about a notice of this type; null: nothing, so it is not claimed either. `account`: its
 * settings, which choose the sound; one of a type turned off never comes.
 */
export function alertFor(
  event: NoticeEvent,
  account: NotificationPreferences | undefined,
  prefs: AlertPrefs,
  means: AlertMeans,
): Alert | null {
  const alert = {
    notify: prefs.notify && means.notifies,
    sound:
      prefs.sound && means.sounds
        ? resolveSound(account?.settings.events[event]?.sound, event, account?.sounds ?? [])
        : null,
  };
  return alert.notify || alert.sound ? alert : null;
}

/** Whether a page of this browser can show system notifications, with or without a push subscription. */
export function canNotify(env: PushEnvironment): boolean {
  return env.hasServiceWorker && env.hasNotification && env.permission === 'granted';
}

/** Tells a key met for the first time from one met before, over the last `limit`. */
export function createSeenKeys(limit = 200): (key: string) => boolean {
  const seen = new Set<string>();
  return (key) => {
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > limit) seen.delete(seen.values().next().value!);
    return true;
  };
}

/**
 * How this device stands. on: notified with the page open or closed; no_push: only while a page is open; gone: its
 * subscription is not sent to any more; off: not turned on, or turned off here; the others are the browser's
 * (push-support.ts).
 */
export type DeviceState = Exclude<PushAvailability, 'available'> | 'on' | 'no_push' | 'gone' | 'off';

export function deviceState(
  env: PushEnvironment,
  prefs: Pick<AlertPrefs, 'notify'>,
  own: Pick<PushSubscriptionView, 'requiresReenable'> | undefined,
): DeviceState {
  const availability = pushAvailability(env);
  if (availability !== 'available') return availability;
  if (!prefs.notify) return 'off';
  if (own?.requiresReenable) return 'gone';
  if (env.permission !== 'granted') return 'off';
  return own ? 'on' : 'no_push';
}

/** The row of the server's list that is this browser's subscription. */
export function ownSubscription(
  held: HeldSubscription | null | undefined,
  settings: PushSettings | undefined,
): PushSubscriptionView | undefined {
  const endpoint = held?.json.endpoint;
  return endpoint ? settings?.subscriptions.find((one) => one.endpoint === endpoint) : undefined;
}

/** The mark beside the menu button: `text` on it, `tip` over it, `row` at the end of the menu's own line. */
export interface AlertMark {
  tone: 'red' | 'plain';
  text: string;
  tip: string;
  row: string;
}

/** What a page has to say of this device's notifications, or another's: what is broken first, then what was never on. */
export function alertMark(
  state: DeviceState,
  others: readonly PushSubscriptionView[],
  prefs: Pick<AlertPrefs, 'quiet'>,
): AlertMark | null {
  if (state === 'gone')
    return { tone: 'red', text: '这台设备的通知失效了', tip: '页面关着时收不到，点开重新开启', row: '失效了' };
  const lost = others.find(({ goneAt }) => goneAt !== null);
  if (lost)
    return {
      tone: 'red',
      text: `${lost.name} 的通知失效了`,
      tip: `要在 ${lost.name} 上重新开启`,
      row: `${lost.name} 的失效了`,
    };
  if (state === 'off' && !prefs.quiet.includes('off'))
    return { tone: 'plain', text: '开启通知', tip: '这台设备还没开系统通知，页面关着时收不到', row: '还没开启' };
  if (state === 'denied' && !prefs.quiet.includes('denied'))
    return { tone: 'plain', text: '通知被拒绝了', tip: '浏览器拒绝了通知，点开看怎么改', row: '被拒绝了' };
  return null;
}
