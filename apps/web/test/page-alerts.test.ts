import { defaultNotificationSettings } from '@vibench/connection/notification-sounds';
import { describe, expect, it, vi } from 'vitest';
import type { NotificationSettings, PushSubscriptionView } from '../src/lib/api/types.ts';
import {
  ALERT_PREFS_KEY,
  type AlertPrefs,
  alertFor,
  alertMark,
  canNotify,
  createAlertPrefs,
  createSeenKeys,
  DEFAULT_ALERT_PREFS,
  type DeviceState,
  deviceState,
  ownSubscription,
  readAlertPrefs,
} from '../src/lib/page-alerts.ts';
import { withEvent } from '../src/lib/notification-settings.ts';
import type { PushEnvironment } from '../src/lib/push-support.ts';

// What a device does about a notice while a page is open, and what the page says of its notifications
// (kb/plans/2026-12-25-notification-sound/page-alerts.md).

const ENV: PushEnvironment = {
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36',
  maxTouchPoints: 0,
  standalone: false,
  secure: true,
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  permission: 'granted',
};

const row = (parts: Partial<PushSubscriptionView> = {}): PushSubscriptionView => ({
  id: 'psub_1',
  name: 'iPhone · 主屏幕 App',
  endpoint: 'https://web.push.apple.com/one',
  createdAt: '2026-12-01T00:00:00.000Z',
  lastSuccessAt: null,
  lastFailureAt: null,
  lastFailure: null,
  deliveryScope: 'local',
  hostId: null,
  requiresReenable: false,
  goneAt: null,
  ...parts,
});

describe('一条通知来了，这个页面做什么', () => {
  const all = [true, false];
  // Every combination of the two switches and what the browser allows.
  const cases = all.flatMap((notify) =>
    all.flatMap((sound) => all.flatMap((notifies) => all.map((sounds) => ({ notify, sound, notifies, sounds })))),
  );
  it.each(cases)('开关：通知 $notify、提示音 $sound；浏览器：通知 $notifies、出声 $sounds', (one) => {
    const prefs = { ...DEFAULT_ALERT_PREFS, notify: one.notify, sound: one.sound };
    const shows = one.notify && one.notifies;
    const plays = one.sound && one.sounds;
    expect(alertFor('flag', undefined, prefs, { notifies: one.notifies, sounds: one.sounds })).toEqual(
      shows || plays ? { notify: shows, sound: plays ? 'warn' : null } : null,
    );
  });

  it('响哪个音看账号的设置；「没有声音」照样弹、只是不响，弹不了的页面就什么都不做', () => {
    const recorded = { id: 'nsnd_1', name: '有问题', durationMs: 600, createdAt: '2026-12-25T14:00:00.000Z' };
    const account = (settings: NotificationSettings) => ({ settings, sounds: [recorded], updatedAt: null });
    const settings = defaultNotificationSettings();
    const usual = account(settings);
    const both = { notifies: true, sounds: true };
    const bell = account(withEvent(settings, 'question', { sound: { kind: 'builtin', id: 'bell' } }));
    const mine = account(withEvent(settings, 'question', { sound: { kind: 'custom', id: recorded.id } }));
    expect(alertFor('question', usual, DEFAULT_ALERT_PREFS, both)?.sound).toBe('rise');
    expect(alertFor('question', bell, DEFAULT_ALERT_PREFS, both)?.sound).toBe('bell');
    expect(alertFor('review', bell, DEFAULT_ALERT_PREFS, both)?.sound).toBe('page');
    expect(alertFor('question', mine, DEFAULT_ALERT_PREFS, both)?.sound).toEqual(recorded);
    const silent = account(withEvent(settings, 'review', { sound: { kind: 'none' } }));
    expect(alertFor('review', silent, DEFAULT_ALERT_PREFS, both)).toEqual({ notify: true, sound: null });
    expect(alertFor('review', silent, DEFAULT_ALERT_PREFS, { ...both, notifies: false })).toBeNull();
  });

  it('这个页面还不认识的类型：照样响，用「问题」的音', () => {
    const type = 'something_new' as Parameters<typeof alertFor>[0];
    expect(alertFor(type, undefined, DEFAULT_ALERT_PREFS, { notifies: false, sounds: true })?.sound).toBe('rise');
  });

  it('弹通知只要权限和 service worker，不要推送', () => {
    expect(canNotify({ ...ENV, hasPushManager: false })).toBe(true);
    expect(canNotify({ ...ENV, hasServiceWorker: false })).toBe(false);
    expect(canNotify({ ...ENV, hasNotification: false })).toBe(false);
    expect(canNotify({ ...ENV, permission: 'default' })).toBe(false);
    expect(canNotify({ ...ENV, permission: 'denied' })).toBe(false);
  });
});

describe('同一条只算一次', () => {
  it('记得住最近的 200 条，更早的忘掉', () => {
    const unseen = createSeenKeys();
    for (let n = 0; n < 200; n++) expect(unseen(`crd_1:${n}`)).toBe(true);
    for (let n = 0; n < 200; n++) expect(unseen(`crd_1:${n}`)).toBe(false);
    expect(unseen('crd_1:200')).toBe(true);
    expect(unseen('crd_1:199')).toBe(false);
    expect(unseen('crd_1:0')).toBe(true);
  });
});

describe('这台设备存着的设置', () => {
  it.each([
    ['没存过', null],
    ['不是 JSON', '{'],
    ['不是对象', '[1]'],
    ['null', 'null'],
    ['每一项都读不懂', '{"notify":"no","sound":0,"volume":"60","hintSeen":null,"quiet":"off"}'],
    ['音量超出范围', '{"volume":0}'],
    ['音量太大', '{"volume":101}'],
  ])('%s：当缺省', (_name, text) => {
    expect(readAlertPrefs(text)).toEqual(DEFAULT_ALERT_PREFS);
  });

  it('读得懂的留下，别的当缺省', () => {
    expect(readAlertPrefs('{"notify":false,"volume":5,"quiet":["denied","x"],"later":1}')).toEqual({
      ...DEFAULT_ALERT_PREFS,
      notify: false,
      volume: 5,
      quiet: ['denied'],
    });
  });

  it('写进去、读回来，并告诉在看的；别的窗口改了也跟着变', () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, text: string) => void kept.set(key, text),
    };
    const [one, other] = [createAlertPrefs(() => storage), createAlertPrefs(() => storage)];
    const told = vi.fn();
    other.watch(told);
    one.set({ volume: 25 });
    expect(one.prefs.volume).toBe(25);
    expect(other.prefs.volume).toBe(60);
    other.follow({ key: 'something.else' });
    expect(told).not.toHaveBeenCalled();
    other.follow({ key: ALERT_PREFS_KEY });
    expect(other.prefs).toEqual(one.prefs);
    expect(told).toHaveBeenCalledTimes(1);
    expect(createAlertPrefs(() => storage).prefs.volume).toBe(25);
  });

  it('浏览器不让存：只在这个窗口里有效', () => {
    const prefs = createAlertPrefs(() => {
      throw new DOMException('no', 'SecurityError');
    });
    prefs.set({ sound: false });
    expect(prefs.prefs).toEqual({ ...DEFAULT_ALERT_PREFS, sound: false });
  });
});

describe('这台设备现在的状态', () => {
  const state = (env: Partial<PushEnvironment>, prefs: Partial<AlertPrefs>, own?: PushSubscriptionView) =>
    deviceState({ ...ENV, ...env }, { ...DEFAULT_ALERT_PREFS, ...prefs }, own);

  it.each<[string, DeviceState, DeviceState]>([
    ['允许了、有订阅', state({}, {}, row()), 'on'],
    ['允许了、没有订阅', state({}, {}), 'no_push'],
    ['还没问过', state({ permission: 'default' }, {}), 'off'],
    ['在这里关掉了，权限还在', state({}, { notify: false }), 'off'],
    ['在这里关掉了，订阅没退成', state({}, { notify: false }, row()), 'off'],
    ['订阅失效了', state({}, {}, row({ requiresReenable: true, goneAt: '2026-12-24T06:32:00.000Z' })), 'gone'],
    ['订阅失效了，权限也重置了', state({ permission: 'default' }, {}, row({ requiresReenable: true })), 'gone'],
    ['被拒绝，不管订阅', state({ permission: 'denied' }, {}, row({ requiresReenable: true })), 'denied'],
    ['不是 HTTPS', state({ secure: false }, {}), 'insecure'],
    ['浏览器不支持', state({ hasPushManager: false }, {}), 'unsupported'],
  ])('%s', (_name, is, wanted) => {
    expect(is).toBe(wanted);
  });

  it('列表里哪一行是这台：按订阅的地址认', () => {
    const [mine, other] = [row(), row({ id: 'psub_2', endpoint: 'https://web.push.apple.com/two' })];
    const settings = { publicKey: 'k', subscriptions: [other, mine] };
    const held = { json: { endpoint: mine.endpoint, keys: {} }, key: null };
    expect(ownSubscription(held, settings)).toBe(mine);
    expect(ownSubscription(null, settings)).toBeUndefined();
    expect(ownSubscription(undefined, settings)).toBeUndefined();
    expect(ownSubscription(held, undefined)).toBeUndefined();
  });
});

describe('菜单旁边的标记', () => {
  const lost = row({ name: 'iPhone', requiresReenable: true, goneAt: '2026-12-24T06:32:00.000Z' });
  const mark = (state: DeviceState, others: PushSubscriptionView[] = [], quiet: AlertPrefs['quiet'] = []) =>
    alertMark(state, others, { quiet });

  it('坏了的先说，这台在别的设备前面；没开和被拒绝在后面', () => {
    expect(mark('gone', [lost])).toMatchObject({ tone: 'red', text: '这台设备的通知失效了', row: '失效了' });
    for (const state of ['on', 'no_push', 'off', 'denied', 'unsupported'] as const)
      expect(mark(state, [row(), lost])).toEqual({
        tone: 'red',
        text: 'iPhone 的通知失效了',
        tip: '要在 iPhone 上重新开启',
        row: 'iPhone 的失效了',
      });
    expect(mark('off', [row()])).toMatchObject({ tone: 'plain', text: '开启通知', row: '还没开启' });
    expect(mark('denied', [row()])).toMatchObject({ tone: 'plain', text: '通知被拒绝了', row: '被拒绝了' });
  });

  it('「不再提醒我开」只管点的时候那一种，管不到坏了的', () => {
    expect(mark('off', [], ['off'])).toBeNull();
    expect(mark('denied', [], ['off'])).not.toBeNull();
    expect(mark('denied', [], ['denied'])).toBeNull();
    expect(mark('off', [lost], ['off', 'denied'])).toMatchObject({ tone: 'red' });
    expect(mark('gone', [], ['off', 'denied'])).toMatchObject({ tone: 'red' });
  });

  it.each(['on', 'no_push', 'insecure', 'unsupported', 'ios_browser'] as const)('%s：没有标记', (state) => {
    expect(mark(state, [row()])).toBeNull();
  });
});
