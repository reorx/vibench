import { inAppWindow } from './app-window.ts';
import { clickEntry, type NoticeMessage, readNoticeMessage } from './notice-intent.ts';
import { LOCAL_OWNER, type NoticeDisplay, notificationOptions } from './push-notice.ts';
import { bytesBase64url } from './tunnel/keys.ts';
import {
  applicationServerKey,
  type BrowserSubscriptions,
  type HeldSubscription,
  isIos,
  type PushEnvironment,
  subscribeWith,
} from './push-support.ts';

// The browser's Web Push, behind one interface (kb/plans/2026-10-28-public-access/web-push.md,
// kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「开启、断开与主屏幕」): the service worker, this browser's
// subscription, the permission, and what the worker posts when a notification is clicked. The page
// uses it through app/runtime.ts's `push`; in the stories it is the pretend server's (`world.push`).
// What the answers mean is push-support.ts's and notice-intent.ts's.

export interface PushClient {
  /** What this browser has and allows, read now. */
  environment(): PushEnvironment;
  /** Registers /sw.js for the whole site. */
  register(): Promise<void>;
  /** This browser's subscription for the site, with the server key it was made for, or null. */
  current(): Promise<HeldSubscription | null>;
  /**
   * Asks for the permission to show notifications, within the user's press (Safari asks only there); answered at
   * once when it was given or refused before. `default`: the question was closed without an answer.
   */
  requestPermission(): Promise<NotificationPermission>;
  /**
   * Subscribes with the server's VAPID key, after dropping one this browser holds for another key
   * (push-support.ts's subscribeWith: PushReplaceError when it cannot). It may never settle where the browser's
   * push service cannot be reached.
   */
  subscribe(publicKey: string): Promise<PushSubscriptionJSON>;
  /** Drops this browser's subscription, if there is one; rejects when the browser keeps it. */
  unsubscribe(): Promise<void>;
  /** Shows a system notification from the open page, through the service worker, which a click then goes to. */
  show(shown: NoticeDisplay): Promise<void>;
  /**
   * A notification was clicked while a page was open: the service worker tells it the entry and
   * the generation it read (or `old`: a worker before this one's message, whose path is not followed).
   */
  onNotice(listener: (message: NoticeMessage | 'old') => void): void;
}

/**
 * What the page tells the service worker and remembers about this device's notifications: a hosted
 * page's record beside its pairing (lib/tunnel/store.ts), the mark a disconnect leaves
 * (lib/tunnel/disconnect.ts). The local page's notifications are fixed: nothing to mark.
 */
export interface NoticeMarks {
  /** Turned on (or off) here for the pairing of now: the service worker shows their content only while on. */
  enabled(on: boolean): Promise<void>;
  /** A disconnect left the browser's subscription for the host before. */
  cleanupPending(): boolean;
  /** It is gone now. */
  cleaned(): void;
}

export function createPushClient(): PushClient {
  const registration = () => navigator.serviceWorker.getRegistration('/');
  const subscription = async () => (await registration())?.pushManager.getSubscription() ?? null;
  const unsubscribe = async () => {
    const held = await subscription();
    if (held && !(await held.unsubscribe())) throw new Error('The browser kept the push subscription');
  };
  const browser: BrowserSubscriptions = {
    held: async () => held(await subscription()),
    drop: unsubscribe,
    create: async (publicKey) => {
      const ready = await navigator.serviceWorker.ready;
      const made = await ready.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(publicKey),
      });
      return made.toJSON();
    },
  };
  return {
    environment: () => ({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      standalone: inAppWindow(),
      secure: window.isSecureContext,
      hasServiceWorker: 'serviceWorker' in navigator,
      hasPushManager: 'PushManager' in window,
      hasNotification: 'Notification' in window,
      permission: 'Notification' in window ? Notification.permission : 'default',
    }),
    register: async () => {
      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    },
    current: browser.held,
    requestPermission: () => Notification.requestPermission(),
    subscribe: (publicKey) => subscribeWith(browser, publicKey),
    unsubscribe,
    show: async (shown) => {
      const ready = await navigator.serviceWorker.ready;
      const options: NotificationOptions & { navigate?: string } = notificationOptions(shown);
      if (isIos(navigator.userAgent, navigator.maxTouchPoints) && inAppWindow()) {
        // The page has just claimed this notice for its own pairing. iOS may skip notificationclick.
        const { hostId } = shown.data;
        const owner = hostId === null ? LOCAL_OWNER : { ...LOCAL_OWNER, mode: 'hosted' as const, activeHostId: hostId };
        options.navigate = new URL(clickEntry(shown.data, owner), window.location.origin).href;
      }
      await ready.showNotification(shown.title, options);
    },
    onNotice: (listener) => {
      navigator.serviceWorker.addEventListener('message', (event: MessageEvent<unknown>) => {
        const message = readNoticeMessage(event.data);
        if (message) listener(message);
      });
      // Messages wait in a queue until the page says it listens.
      navigator.serviceWorker.startMessages();
    },
  };
}

function held(subscription: PushSubscription | null): HeldSubscription | null {
  if (!subscription) return null;
  const key = subscription.options?.applicationServerKey;
  return { json: subscription.toJSON(), key: key ? bytesBase64url(new Uint8Array(key)) : null };
}
