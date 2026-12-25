import { describe, expect, it, vi } from 'vitest';
import type { PushSettings, PushSubscriptionView } from '../src/lib/api/types.ts';
import {
  applicationServerKey,
  type BrowserSubscriptions,
  type HeldSubscription,
  type PushEnvironment,
  PushReplaceError,
  PushServiceError,
  pushAvailability,
  pushDeviceName,
  reconcile,
  SUBSCRIBE_LIMIT_MS,
  sameKey,
  subscribeWith,
  subscriptionInput,
  type TurningOn,
  turnOn,
} from '../src/lib/push-support.ts';

// Whether this device can get notifications, and what it is called in the list
// (kb/plans/2026-10-28-public-access/web-push.md; the notifications page and turning it on in two steps:
// kb/plans/2026-12-25-notification-sound/page-alerts.md). An iPhone gets them only from the
// home screen; a browser without the APIs never; a permission refused once is the system's to give back.

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const MAC_SAFARI = IPAD_AS_MAC;
const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const MAC_EDGE = `${MAC_CHROME} Edg/141.0.0.0`;
const MAC_FIREFOX = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:144.0) Gecko/20100101 Firefox/144.0';
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';

const capable: PushEnvironment = {
  userAgent: MAC_CHROME,
  maxTouchPoints: 0,
  standalone: false,
  secure: true,
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  permission: 'default',
};

describe('这台设备能不能收通知', () => {
  it('iPhone 的 Safari 网页：先加到主屏幕（网页里没有 PushManager）', () => {
    const env = { ...capable, userAgent: IPHONE, maxTouchPoints: 5, hasPushManager: false, hasNotification: false };
    expect(pushAvailability(env)).toBe('ios_browser');
  });

  it('iPadOS 自称 Mac，靠触点认出来，网页里同样要先加到主屏幕', () => {
    expect(pushAvailability({ ...capable, userAgent: IPAD_AS_MAC, maxTouchPoints: 5, hasPushManager: false })).toBe(
      'ios_browser',
    );
  });

  it('从主屏幕打开的 iPhone 可以开启', () => {
    expect(pushAvailability({ ...capable, userAgent: IPHONE, maxTouchPoints: 5, standalone: true })).toBe('available');
  });

  it('主屏幕里也没有 PushManager（iOS 16.4 以前）：收不到', () => {
    expect(
      pushAvailability({ ...capable, userAgent: IPHONE, maxTouchPoints: 5, standalone: true, hasPushManager: false }),
    ).toBe('unsupported');
  });

  it.each([
    ['没有 service worker', { hasServiceWorker: false }],
    ['没有 PushManager', { hasPushManager: false }],
    ['没有 Notification', { hasNotification: false }],
  ])('%s：收不到', (_name, missing) => {
    expect(pushAvailability({ ...capable, ...missing })).toBe('unsupported');
  });

  it('地址不是 HTTPS（局域网 IP）：说地址的原因，iPhone 上也不劝人添加到主屏幕', () => {
    const none = { secure: false, hasServiceWorker: false, hasPushManager: false, hasNotification: false };
    expect(pushAvailability({ ...capable, ...none })).toBe('insecure');
    expect(pushAvailability({ ...capable, ...none, userAgent: IPHONE, maxTouchPoints: 5 })).toBe('insecure');
    // Chrome keeps Notification there, always refused.
    expect(pushAvailability({ ...capable, ...none, hasNotification: true, permission: 'denied' })).toBe('insecure');
  });

  it('拒绝过权限：要到系统设置里允许', () => {
    expect(pushAvailability({ ...capable, permission: 'denied' })).toBe('denied');
    expect(pushAvailability({ ...capable, userAgent: IPHONE, standalone: true, permission: 'denied' })).toBe('denied');
  });

  it('还没问过或已经允许：可以开启', () => {
    expect(pushAvailability(capable)).toBe('available');
    expect(pushAvailability({ ...capable, permission: 'granted' })).toBe('available');
  });

  it('Mac 的 Safari（没有触点）不当成 iPad', () => {
    expect(pushAvailability({ ...capable, userAgent: MAC_SAFARI })).toBe('available');
  });
});

describe('列表里的默认名字', () => {
  it.each([
    [IPHONE, 5, true, 'iPhone · 主屏幕 App'],
    [IPAD_AS_MAC, 5, true, 'iPad · 主屏幕 App'],
    [MAC_SAFARI, 0, false, 'Mac · Safari'],
    [MAC_SAFARI, 0, true, 'Mac · 主屏幕 App'],
    [MAC_CHROME, 0, false, 'Mac · Chrome'],
    [MAC_EDGE, 0, false, 'Mac · Edge'],
    [MAC_FIREFOX, 0, false, 'Mac · Firefox'],
    [ANDROID_CHROME, 5, false, 'Android · Chrome'],
    ['curl/8.0', 0, false, '这台设备 · 浏览器'],
  ])('%s', (userAgent, touchPoints, standalone, name) => {
    expect(pushDeviceName(userAgent, standalone, touchPoints)).toBe(name);
  });
});

describe('交给浏览器和 Server 的格式', () => {
  it('Server 的公钥（base64url，不带填充）转成字节', () => {
    // 0xfb 0xff 0xbf: '+/+/' in base64, '-_-_' in base64url.
    expect([...applicationServerKey('-_-_')]).toEqual([0xfb, 0xff, 0xbf]);
    expect([...applicationServerKey('AQID')]).toEqual([1, 2, 3]);
    expect([...applicationServerKey('AQIDBA')]).toEqual([1, 2, 3, 4]);
  });

  it('浏览器的订阅（toJSON）加上名字，就是提交给 Server 的', () => {
    const json = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      expirationTime: null,
      keys: { p256dh: 'BPk', auth: 'x9' },
    };
    expect(subscriptionInput(json, 'Mac · Chrome')).toEqual({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'BPk', auth: 'x9' },
      name: 'Mac · Chrome',
    });
  });

  it('缺了 endpoint 或 keys 的订阅交不出去', () => {
    expect(() => subscriptionInput({ keys: { p256dh: 'a', auth: 'b' } }, 'n')).toThrow();
    expect(() => subscriptionInput({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'a' } }, 'n')).toThrow();
  });
});

// One origin's PushManager holds one subscription, for one VAPID key
// (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「开启、断开与主屏幕」): a subscription made for another
// host's key is dropped first, and when it cannot be, notifications are not said to be on.
describe('换了 VAPID 公钥（之前配对的主机）', () => {
  const KEY_A = 'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const KEY_B = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  const json = (endpoint: string): PushSubscriptionJSON => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } });

  function browser(held: HeldSubscription | null, drops: 'ok' | 'refused' | 'throws' = 'ok') {
    const calls: string[] = [];
    let now = held;
    const parts: BrowserSubscriptions = {
      held: async () => now,
      drop: async () => {
        calls.push('drop');
        if (drops === 'throws') throw new DOMException('no', 'InvalidStateError');
        if (drops === 'refused') throw new Error('unsubscribe() said false');
        now = null;
      },
      create: async (key) => {
        calls.push(`create ${key === KEY_A ? 'A' : 'B'}`);
        now = { json: json(`https://web.push.apple.com/${key === KEY_A ? 'a' : 'b'}`), key };
        return now.json;
      },
    };
    return { parts, calls };
  }

  it('同一把公钥：比较的是解出来的字节', () => {
    expect(sameKey(KEY_A, KEY_A)).toBe(true);
    expect(sameKey(`${KEY_A}=`, KEY_A)).toBe(true);
    expect(sameKey(KEY_A, KEY_B)).toBe(false);
    expect(sameKey(null, KEY_A)).toBe(false);
  });

  it('浏览器里没有订阅：直接订阅', async () => {
    const { parts, calls } = browser(null);
    expect(await subscribeWith(parts, KEY_B)).toEqual(json('https://web.push.apple.com/b'));
    expect(calls).toEqual(['create B']);
  });

  it('已有的订阅是同一把公钥：不退订，照常订阅（浏览器给回同一个）', async () => {
    const { parts, calls } = browser({ json: json('https://web.push.apple.com/b'), key: KEY_B });
    await subscribeWith(parts, KEY_B);
    expect(calls).toEqual(['create B']);
  });

  it('已有的订阅是 A 主机的公钥：先退订成功，再用 B 的订阅', async () => {
    const { parts, calls } = browser({ json: json('https://web.push.apple.com/a'), key: KEY_A });
    expect(await subscribeWith(parts, KEY_B)).toEqual(json('https://web.push.apple.com/b'));
    expect(calls).toEqual(['drop', 'create B']);
  });

  it('浏览器说不出已有订阅的公钥：当作不同，先退订', async () => {
    const { parts, calls } = browser({ json: json('https://web.push.apple.com/a'), key: null });
    await subscribeWith(parts, KEY_B);
    expect(calls).toEqual(['drop', 'create B']);
  });

  it.each(['refused', 'throws'] as const)('A 的订阅退订不了（%s）：不订阅，抛 PushReplaceError，不能说已开启', async (drops) => {
    const { parts, calls } = browser({ json: json('https://web.push.apple.com/a'), key: KEY_A }, drops);
    await expect(subscribeWith(parts, KEY_B)).rejects.toThrow(PushReplaceError);
    expect(calls).toEqual(['drop']);
  });
});

// The server's list is what counts (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「开启、断开与主屏幕」):
// opened, the notifications page checks this browser's subscription against the list read since.
describe('「通知」页打开时和 Server 的列表对账', () => {
  const KEY = 'BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const OTHER_KEY = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  const ENDPOINT = 'https://web.push.apple.com/here';
  const device = (parts: Partial<PushSubscriptionView> = {}): PushSubscriptionView => ({
    id: 'psub_here',
    name: 'iPhone · 主屏幕 App',
    endpoint: ENDPOINT,
    createdAt: '2026-11-01T00:00:00.000Z',
    lastSuccessAt: null,
    lastFailureAt: null,
    lastFailure: null,
    deliveryScope: 'hosted',
    hostId: `rh_${'a'.repeat(43)}`,
    requiresReenable: false,
    goneAt: null,
    ...parts,
  });
  const settings = (...subscriptions: PushSubscriptionView[]): PushSettings => ({ publicKey: KEY, subscriptions });
  const held = (key: string | null = KEY): HeldSubscription => ({
    json: { endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } },
    key,
  });

  it('浏览器里没有订阅：什么都不做', () => {
    expect(reconcile(null, settings(device()))).toEqual({ kind: 'none' });
  });

  it('Server 的列表里有、还在发：留着（再交一次 keys，告诉 service worker 通知开着）', () => {
    expect(reconcile(held(), settings(device()))).toEqual({ kind: 'keep', device: device() });
  });

  it('列表里没有（别处移除了、删了钥匙、Server 已删）：本机退订', () => {
    expect(reconcile(held(), settings(device({ endpoint: 'https://web.push.apple.com/other' })))).toEqual({ kind: 'drop' });
    expect(reconcile(held(), settings())).toEqual({ kind: 'drop' });
  });

  it('列表里有但不再给它发（推送服务说没了、主机换了中转身份）：留着，等用户点「重新开启」', () => {
    const goneAt = '2026-12-24T06:32:00.000Z';
    expect(reconcile(held(), settings(device({ requiresReenable: true, goneAt })))).toEqual({ kind: 'stopped' });
    expect(reconcile(held(), settings(device({ requiresReenable: true })))).toEqual({ kind: 'stopped' });
  });

  it('在这台设备上关闭过，但没有告诉到 Server：接着关完，失效的也一样', () => {
    for (const one of [device(), device({ requiresReenable: true })])
      expect(reconcile(held(), settings(one), false)).toEqual({ kind: 'close', device: one });
    expect(reconcile(held(), settings(), false)).toEqual({ kind: 'drop' });
    expect(reconcile(null, settings(device()), false)).toEqual({ kind: 'none' });
  });

  it('浏览器的订阅是别的公钥做的：本机退订，不管列表', () => {
    expect(reconcile(held(OTHER_KEY), settings(device()))).toEqual({ kind: 'drop' });
  });

  it('浏览器说不出公钥：只看列表', () => {
    expect(reconcile(held(null), settings(device()))).toEqual({ kind: 'keep', device: device() });
  });
});

// The permission first, then the subscription, which a browser that cannot reach its push service never gets and
// never says so (kb/plans/2026-12-25-notification-sound/page-alerts.md, A9).
describe('开启系统通知', () => {
  const json: PushSubscriptionJSON = { endpoint: 'https://web.push.apple.com/new', keys: { p256dh: 'p', auth: 'a' } };
  const row = { id: 'psub_new' } as PushSubscriptionView;

  function steps(parts: Partial<TurningOn> = {}) {
    const calls: string[] = [];
    const step =
      <T>(name: string, run: () => Promise<T>) =>
      (): Promise<T> => {
        calls.push(name);
        return run();
      };
    const turning: TurningOn = {
      ask: step<NotificationPermission>('ask', parts.ask ?? (async () => 'granted')),
      allowed: () => void calls.push('allowed'),
      subscribe: step('subscribe', parts.subscribe ?? (async () => json)),
      handIn: step('handIn', () => (parts.handIn ?? (async () => row))(json)),
      replace: step('replace', parts.replace ?? (async () => {})),
      belongsElsewhere: parts.belongsElsewhere ?? (() => false),
    };
    return { turning, calls };
  }

  it('先问权限，允许以后页面马上就能弹，再去订阅', async () => {
    const { turning, calls } = steps();
    expect(await turnOn(turning)).toEqual({ kind: 'on', json, subscription: row });
    expect(calls).toEqual(['ask', 'allowed', 'subscribe', 'handIn']);
  });

  it.each(['denied', 'default'] as const)('没有允许（%s）：不去订阅', async (permission) => {
    const { turning, calls } = steps({ ask: async () => permission });
    expect(await turnOn(turning)).toEqual({ kind: 'refused', permission });
    expect(calls).toEqual(['ask']);
  });

  it('推送服务一直不回答：到 10 秒停在「允许了，但没有推送」，之前一直等着', async () => {
    vi.useFakeTimers();
    try {
      const { turning, calls } = steps({ subscribe: () => new Promise(() => {}) });
      const done = vi.fn();
      const result = turnOn(turning).finally(done);
      await vi.advanceTimersByTimeAsync(SUBSCRIBE_LIMIT_MS - 1);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toEqual({ kind: 'no_push', error: new PushServiceError() });
      expect(calls).toEqual(['ask', 'allowed', 'subscribe']);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('推送服务直接报错：算连不上推送服务；之前主机的订阅退不掉是另一回事', async () => {
    const refused = await turnOn(steps({ subscribe: () => Promise.reject(new DOMException('no', 'AbortError')) }).turning);
    expect(refused).toMatchObject({ kind: 'no_push', error: { name: 'PushServiceError' } });
    const kept = await turnOn(steps({ subscribe: () => Promise.reject(new PushReplaceError()) }).turning);
    expect(kept).toMatchObject({ kind: 'no_push', error: { name: 'PushReplaceError' } });
  });

  it('订阅成了、没能交给 Server（例如补验通行密钥时取消了）：也停在没有推送，原因原样交回', async () => {
    const error = new Error('cancelled');
    const { turning, calls } = steps({ handIn: () => Promise.reject(error) });
    expect(await turnOn(turning)).toEqual({ kind: 'no_push', error });
    expect(calls).toEqual(['ask', 'allowed', 'subscribe', 'handIn']);
  });

  it('这个订阅是别的登录或别的主机的：退掉，订一个新的，只换一次', async () => {
    const taken = new Error('conflict');
    let tries = 0;
    const { turning, calls } = steps({
      handIn: async () => {
        if (++tries === 1) throw taken;
        return row;
      },
      belongsElsewhere: (error) => error === taken,
    });
    expect(await turnOn(turning)).toMatchObject({ kind: 'on' });
    expect(calls).toEqual(['ask', 'allowed', 'subscribe', 'handIn', 'replace', 'subscribe', 'handIn']);
    const always = steps({ handIn: () => Promise.reject(taken), belongsElsewhere: () => true });
    expect(await turnOn(always.turning)).toEqual({ kind: 'no_push', error: taken });
    expect(always.calls.filter((call) => call === 'replace')).toHaveLength(1);
  });
});
