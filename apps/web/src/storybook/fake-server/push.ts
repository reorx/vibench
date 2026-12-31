import { entryOf } from '@vibench/connection/notice-entry';
import { API_VERSION } from '@vibench/connection/version';
import type { ApiClient } from '@/lib/api/client.ts';
import type { CoordinatorPushNotice, PushNoticeEntry, PushSettings, PushSubscriptionView } from '@/lib/api/types.ts';
import { checkPasskeyName } from '@/lib/passkey.ts';
import type { NoticeMarks, PushClient } from '@/lib/push-client.ts';
import { type BrowserSubscriptions, type PushEnvironment, subscribeWith } from '@/lib/push-support.ts';
import { requirePasskeyVerification } from './account.ts';
import { apiError, type Stage } from './stage.ts';
import type { PushWorld } from './world.ts';

// Web Push as kb/docs/server-api.md 「推送通知」 has it: the server's VAPID key and the account's
// devices that get notifications (subscribing, renaming, removing, a test), and this browser's side
// (`client`, which storybook/runtime.ts hands the pages as `push`): what it has and allows, its
// subscription, and what asking for the permission does. All of it is `world.push`. The server sends
// 通知已开启 to a new device and a test on 发一条测试通知 (`server.pushSent`); a device the push service
// dropped (`world.push.gone`) is marked gone by the test with 410 push_gone, one it refuses
// (`world.push.failing`) is marked failed with 502 push_failed. The stories are the Mac's own page,
// so a device made here is local; one the server no longer sends to (`requiresReenable`) refuses a
// test with 409. The browser's
// subscription remembers the key it was made for (`local.key`); subscribing with another drops it
// first, as the app's does (push-support.ts's subscribeWith), and `world.push.unsubscribe: 'fails'`
// makes the browser keep it. What the page tells the service worker is `server.noticeMarks`.

const PUBLIC_KEY = 'BFakeVapidPublicKeyForTheStories';
const PROMPT_MS = 120;

/** A Mac's Chrome on the local entrance that has not been asked yet. */
const DEFAULT_PUSH_ENVIRONMENT: PushEnvironment = {
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  maxTouchPoints: 0,
  standalone: false,
  secure: true,
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  permission: 'default',
};

/** The push services the server sends to (its whitelist), as push_endpoint_not_allowed checks them. */
const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/,
  /\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/,
];

export function pushCalls(
  stage: Stage,
): Pick<
  ApiClient,
  | 'pushNotices'
  | 'pushNoticeOpened'
  | 'pushSettings'
  | 'subscribePush'
  | 'renamePushSubscription'
  | 'removePushSubscription'
  | 'testPushSubscription'
> {
  return {
    pushNotices: (endpoint) => stage.answer('pushNotices', () => ({ notices: sent(stage, endpoint) })),
    pushNoticeOpened: (endpoint, key) =>
      stage.answer('pushNoticeOpened', () => {
        if (sent(stage, endpoint).some((n) => n.key === key)) (pushWorld(stage).opened ??= []).push(key);
      }),
    pushSettings: () =>
      stage.answer('pushSettings', (): PushSettings => ({ publicKey: PUBLIC_KEY, subscriptions: devices(stage) })),
    subscribePush: (input) => {
      stage.pushCalls.push({ call: 'subscribe', input: structuredClone(input) });
      return stage.answer('subscribePush', () => {
        checkName(input.name);
        if (!allowed(input.endpoint))
          throw refused(400, 'push_endpoint_not_allowed', '这个推送地址不在允许的推送服务里');
        const world = pushWorld(stage);
        // Handed in before under another login or host: the browser must make a new one.
        if (world.scopeMismatch?.includes(input.endpoint))
          throw refused(409, 'push_subscription_scope_mismatch', '这个订阅已经属于别的登录或主机');
        const held = devices(stage).find((one) => one.endpoint === input.endpoint);
        // Gone at the push service, and there again.
        if (held?.goneAt) return Object.assign(held, { goneAt: null, requiresReenable: false });
        if (held && (held.deliveryScope !== 'local' || held.requiresReenable))
          throw refused(409, 'push_subscription_scope_mismatch', '这个订阅已经属于别的登录或主机');
        // The same endpoint again: new keys, the same id and name, and no 通知已开启.
        if (held) return held;
        // A new one is a new receiver: a passkey login must have proved its user lately (decision 46).
        requirePasskeyVerification(stage);
        const now = stage.now();
        const subscription: PushSubscriptionView = {
          id: `psub_${stage.newId()}`,
          name: input.name,
          endpoint: input.endpoint,
          createdAt: now,
          lastSuccessAt: now,
          lastFailureAt: null,
          lastFailure: null,
          deliveryScope: 'local',
          hostId: null,
          requiresReenable: false,
          goneAt: null,
        };
        devices(stage).push(subscription);
        stage.pushSent.push({ subscriptionId: subscription.id, kind: 'enabled' });
        return subscription;
      });
    },
    renamePushSubscription: (subscriptionId, name) => {
      stage.pushCalls.push({ call: 'rename', id: subscriptionId, name });
      return stage.answer('renamePushSubscription', () => {
        checkName(name);
        const held = found(stage, subscriptionId);
        held.name = name;
        return held;
      });
    },
    removePushSubscription: (subscriptionId) => {
      stage.pushCalls.push({ call: 'remove', id: subscriptionId });
      return stage.answer('removePushSubscription', () => {
        drop(stage, subscriptionId);
      });
    },
    testPushSubscription: (subscriptionId) => {
      stage.pushCalls.push({ call: 'test', id: subscriptionId });
      return stage.answer('testPushSubscription', () => {
        const held = found(stage, subscriptionId);
        const world = pushWorld(stage);
        if (held.requiresReenable) throw refused(409, 'push_reenable_required', '要在那台设备上重新开启通知');
        if (world.gone?.includes(subscriptionId)) {
          Object.assign(held, { goneAt: stage.now(), requiresReenable: true });
          throw refused(410, 'push_gone', '推送服务说这台设备的订阅不存在了');
        }
        const failure = world.failing?.[subscriptionId];
        if (failure) {
          held.lastFailureAt = stage.now();
          held.lastFailure = failure;
          throw refused(502, 'push_failed', failure);
        }
        held.lastSuccessAt = stage.now();
        stage.pushSent.push({ subscriptionId, kind: 'test' });
        return held;
      });
    },
  };
}

/** This browser's Web Push, doing what `world.push` says. */
export function fakePushClient(stage: Stage): PushClient {
  const environment = () => ({ ...DEFAULT_PUSH_ENVIRONMENT, ...pushWorld(stage).environment });
  const held = async () => {
    const local = pushWorld(stage).local;
    return local ? { json: subscriptionJSON(local.endpoint), key: local.key === undefined ? PUBLIC_KEY : local.key } : null;
  };
  const unsubscribe = async () => {
    stage.pushBrowserCalls.push({ call: 'unsubscribe' });
    const world = pushWorld(stage);
    if (world.unsubscribe === 'fails' && world.local) throw new Error('The browser kept the push subscription');
    world.local = null;
  };
  const browser: BrowserSubscriptions = {
    held,
    drop: unsubscribe,
    create: (publicKey) => {
      stage.pushBrowserCalls.push({ call: 'subscribe', publicKey });
      const world = pushWorld(stage);
      const how = world.subscribe ?? 'ok';
      if (how === 'pending') return new Promise(() => undefined);
      return new Promise((resolve, reject) => {
        stage.later(PROMPT_MS, () => {
          if (how === 'fails') {
            return reject(Object.assign(new Error('Registration failed - push service error'), { name: 'AbortError' }));
          }
          // The same key gives back the subscription the browser holds; a new one otherwise.
          const endpoint =
            world.local?.endpoint ?? world.endpoint ?? `https://web.push.apple.com/fake${stage.newId()}`;
          // The endpoint asked for is used once: the next subscription is a new one.
          if (!world.local) world.endpoint = undefined;
          world.local = { endpoint, key: publicKey };
          resolve(subscriptionJSON(endpoint));
        });
      });
    },
  };
  return {
    environment,
    register: async () => undefined,
    current: held,
    requestPermission: () =>
      new Promise((resolve) => {
        stage.later(PROMPT_MS, () => {
          const world = pushWorld(stage);
          const how = world.subscribe ?? 'ok';
          if (environment().permission === 'default' && how !== 'dismissed')
            world.environment = { ...world.environment, permission: how === 'denied' ? 'denied' : 'granted' };
          resolve(environment().permission);
        });
      }),
    show: async (shown) => {
      stage.shown.push(shown);
    },
    subscribe: (publicKey) => subscribeWith(browser, publicKey),
    unsubscribe,
    onNotice: () => undefined,
  };
}

/**
 * What the page tells the service worker in the stories: each on or off is recorded
 * (`server.noticeMarks`); the mark a disconnect left is `world.push.cleanupPending`.
 */
export function fakeNoticeMarks(stage: Stage): NoticeMarks {
  return {
    enabled: async (on) => {
      stage.noticeMarks.push(on);
    },
    cleanupPending: () => pushWorld(stage).cleanupPending === true,
    cleaned: () => {
      pushWorld(stage).cleanupPending = false;
    },
  };
}

function subscriptionJSON(endpoint: string): PushSubscriptionJSON {
  return { endpoint, expirationTime: null, keys: { p256dh: 'fake-p256dh', auth: 'fake-auth' } };
}

function pushWorld(stage: Stage): PushWorld {
  return (stage.world.push ??= {});
}

/** What a local subscription keeps for a tap, including host-wide reminders. */
export function sentNotice(notice: CoordinatorPushNotice): PushNoticeEntry {
  return {
    key: notice.noticeId,
    event: notice.event,
    entry: entryOf({ hostId: null, apiVersion: API_VERSION, notice }),
  };
}

function sent(stage: Stage, endpoint: string) {
  const device = devices(stage).find((d) => d.endpoint === endpoint);
  return device ? (pushWorld(stage).notices?.[device.id]?.slice(-100) ?? []) : [];
}

function devices(stage: Stage): PushSubscriptionView[] {
  return (pushWorld(stage).subscriptions ??= []);
}

function drop(stage: Stage, subscriptionId: string): void {
  const world = pushWorld(stage);
  world.subscriptions = devices(stage).filter((one) => one.id !== subscriptionId);
}

function allowed(endpoint: string): boolean {
  const url = URL.parse(endpoint);
  return url?.protocol === 'https:' && PUSH_HOSTS.some((host) => host.test(url.hostname));
}

function checkName(name: string): void {
  const check = checkPasskeyName(name);
  if (check.ok) return;
  const reason = check.reason ? '设备名称不能超过 60 个字符' : '设备名称不能为空或只有空白';
  throw refused(400, 'invalid_request', `✖ ${reason}\n  → at name`);
}

function found(stage: Stage, subscriptionId: string): PushSubscriptionView {
  const held = devices(stage).find((one) => one.id === subscriptionId);
  if (!held) throw refused(404, 'push_subscription_not_found', '没有这台接收通知的设备');
  return held;
}

function refused(status: number, code: string, message: string) {
  return apiError({ status, code, message });
}
