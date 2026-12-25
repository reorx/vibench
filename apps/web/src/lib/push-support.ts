import type { PushSettings, PushSubscribeInput, PushSubscriptionView } from './api/types.ts';
import { guessDeviceName } from './passkey.ts';

// Whether this device can get Web Push, what it is called in the account's list of devices, and the
// shapes handed to the browser and the server (kb/plans/2026-10-28-public-access/web-push.md; turning it on in two
// steps: kb/plans/2026-12-25-notification-sound/page-alerts.md). Pure: push-client.ts reads the browser.

/** What the browser has, as push-client.ts reads it. */
export interface PushEnvironment {
  userAgent: string;
  /** navigator.maxTouchPoints: an iPad's Safari calls itself a Mac. */
  maxTouchPoints: number;
  /** Opened from the home screen (display-mode: standalone, or iOS's navigator.standalone). */
  standalone: boolean;
  /** window.isSecureContext: at http:// on a LAN address the browser has none of the below. */
  secure: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  permission: NotificationPermission;
}

/**
 * insecure: a page at an http:// address of the network, whose browser allows no notifications there;
 * ios_browser: an iPhone or iPad's web page, which gets notifications only once added to the home
 * screen; unsupported: a browser that never does; denied: the user refused the permission, which only
 * the system's settings give back; available: it can be turned on (or is on).
 */
export type PushAvailability = 'insecure' | 'ios_browser' | 'unsupported' | 'denied' | 'available';

export function pushAvailability(env: PushEnvironment): PushAvailability {
  // First: on an iPhone, the home screen would not help at such an address.
  if (!env.secure) return 'insecure';
  if (isIos(env.userAgent, env.maxTouchPoints) && !env.standalone) return 'ios_browser';
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) return 'unsupported';
  if (env.permission === 'denied') return 'denied';
  return 'available';
}

/** An iPhone, iPad or iPod: its browsers keep apart from the home screen app, which alone gets notifications. */
export function isIos(userAgent: string, touchPoints: number): boolean {
  const device = guessDeviceName(userAgent, touchPoints);
  return device === 'iPhone' || device === 'iPad' || /iPod/.test(userAgent);
}

/** The device's name before the user changes it: "iPhone · 主屏幕 App", "Mac · Chrome". */
export function pushDeviceName(userAgent: string, standalone: boolean, touchPoints = 0): string {
  return `${guessDeviceName(userAgent, touchPoints)} · ${standalone ? '主屏幕 App' : browserName(userAgent)}`;
}

function browserName(userAgent: string): string {
  if (/Edg(e|A|iOS)?\//.test(userAgent)) return 'Edge';
  if (/Firefox\/|FxiOS\//.test(userAgent)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(userAgent)) return 'Chrome';
  if (/Safari\//.test(userAgent)) return 'Safari';
  return '浏览器';
}

/** The server's VAPID public key (base64url, unpadded) as the bytes pushManager.subscribe takes. */
export function applicationServerKey(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** The browser's subscription (PushSubscription.toJSON()) with the device's name, as the server takes it. */
export function subscriptionInput(json: PushSubscriptionJSON, name: string): PushSubscribeInput {
  const { endpoint, keys } = json;
  if (!endpoint || !keys?.p256dh || !keys.auth)
    throw new Error('The browser gave a subscription without its endpoint or keys');
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, name };
}

/** This browser's subscription as push-client.ts reads it, with the server key it was made for (null: the browser does not say). */
export interface HeldSubscription {
  json: PushSubscriptionJSON;
  /** base64url of PushSubscription.options.applicationServerKey. */
  key: string | null;
}

/** The parts of the browser's PushManager that subscribing uses (push-client.ts's, or the stories'). */
export interface BrowserSubscriptions {
  held(): Promise<HeldSubscription | null>;
  /** Drops the held subscription; rejects when the browser does not (unsubscribe() said false or threw). */
  drop(): Promise<void>;
  create(publicKey: string): Promise<PushSubscriptionJSON>;
}

/** The browser kept a subscription made for another server key (the host before), so no new one could be made. */
export class PushReplaceError extends Error {
  constructor(cause?: unknown) {
    super('The subscription for the host before could not be dropped', { cause });
    this.name = 'PushReplaceError';
  }
}

/** Whether two server keys (base64url) are the same bytes; an unknown one is not. */
export function sameKey(held: string | null, wanted: string): boolean {
  if (held === null) return false;
  const [a, b] = [applicationServerKey(held), applicationServerKey(wanted)];
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * Subscribes with the server's key (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「开启、断开与主屏幕」): an
 * origin's PushManager holds one subscription, for one key, so one held for another key (the host
 * paired before, or a browser that does not say) is dropped first; if it cannot be, nothing is
 * subscribed and PushReplaceError says why.
 */
export async function subscribeWith(browser: BrowserSubscriptions, publicKey: string): Promise<PushSubscriptionJSON> {
  const held = await browser.held();
  if (held && !sameKey(held.key, publicKey)) {
    try {
      await browser.drop();
    } catch (error) {
      throw new PushReplaceError(error);
    }
  }
  return browser.create(publicKey);
}

/** How long the push service may take to answer: where it cannot be reached, the browser waits for ever and says nothing. */
export const SUBSCRIBE_LIMIT_MS = 10_000;

/** The browser got no subscription from its push service: no answer in time, or an error of its own. */
export class PushServiceError extends Error {
  constructor(cause?: unknown) {
    super('The push service gave no subscription', { cause });
    this.name = 'PushServiceError';
  }
}

/** The browser's subscription, within the limit. Whatever else stands in the way (PushReplaceError) is passed on as it is. */
export async function subscribeInTime(subscribe: () => Promise<PushSubscriptionJSON>): Promise<PushSubscriptionJSON> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PushServiceError()), SUBSCRIBE_LIMIT_MS);
  });
  try {
    return await Promise.race([subscribe(), limit]);
  } catch (error) {
    throw error instanceof PushReplaceError || error instanceof PushServiceError ? error : new PushServiceError(error);
  } finally {
    clearTimeout(timer);
  }
}

/** What turning notifications on uses, in the order of the calls. */
export interface TurningOn {
  /** The browser's question; answered at once when it was answered before. */
  ask(): Promise<NotificationPermission>;
  /** The permission is there: from now on an open page shows notifications, whatever becomes of the push. */
  allowed(): void;
  subscribe(): Promise<PushSubscriptionJSON>;
  handIn(json: PushSubscriptionJSON): Promise<PushSubscriptionView>;
  /** The browser's subscription belongs to another login or host: dropped, for a new one. */
  replace(): Promise<void>;
  /** Whether the server refused the subscription as another login's or host's. */
  belongsElsewhere(error: unknown): boolean;
}

export type TurnedOn =
  | { kind: 'refused'; permission: NotificationPermission }
  | { kind: 'on'; json: PushSubscriptionJSON; subscription: PushSubscriptionView }
  /** An open page notifies; with every page closed nothing comes. */
  | { kind: 'no_push'; error: unknown };

/** The permission first, then the push subscription: one that cannot be had does not take the other away. */
export async function turnOn(steps: TurningOn): Promise<TurnedOn> {
  const permission = await steps.ask();
  if (permission !== 'granted') return { kind: 'refused', permission };
  steps.allowed();
  try {
    let json = await subscribeInTime(steps.subscribe);
    try {
      return { kind: 'on', json, subscription: await steps.handIn(json) };
    } catch (error) {
      if (!steps.belongsElsewhere(error)) throw error;
    }
    await steps.replace();
    json = await subscribeInTime(steps.subscribe);
    return { kind: 'on', json, subscription: await steps.handIn(json) };
  } catch (error) {
    return { kind: 'no_push', error };
  }
}

/**
 * The notifications page against the server's list, read since it opened: none (nothing held here); drop
 * (the server no longer has it, or it was made for another key); close (turned off here, which did not get
 * through); stopped (the server has it but sends nothing to it any more: it stays, for the user to see and turn on
 * again); keep (live: its keys go again, and the service worker is told it is on).
 */
export type Reconcile =
  | { kind: 'none' }
  | { kind: 'drop' }
  | { kind: 'close'; device: PushSubscriptionView }
  | { kind: 'stopped' }
  | { kind: 'keep'; device: PushSubscriptionView };

export function reconcile(held: HeldSubscription | null, settings: PushSettings, notify = true): Reconcile {
  if (!held?.json.endpoint) return { kind: 'none' };
  if (held.key !== null && !sameKey(held.key, settings.publicKey)) return { kind: 'drop' };
  const device = settings.subscriptions.find((one) => one.endpoint === held.json.endpoint);
  if (!device) return { kind: 'drop' };
  if (!notify) return { kind: 'close', device };
  return device.requiresReenable ? { kind: 'stopped' } : { kind: 'keep', device };
}
