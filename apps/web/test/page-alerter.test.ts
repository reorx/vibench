import { coordinatorNotices, PUSH_FIXTURE_HOST_ID } from '@vibench/connection/fixtures/push';
import { defaultNotificationSettings } from '@vibench/connection/notification-sounds';
import { describe, expect, it, vi } from 'vitest';
import { PageAlerts } from '../src/app/page-alerts.ts';
import type { Playable, SoundState } from '../src/app/sound-player.ts';
import type {
  CoordinatorPushNotice,
  CustomSoundView,
  NotificationSettings,
  StreamAlertsInput,
} from '../src/lib/api/types.ts';
import type { DevicePushState } from '../src/lib/device-push.ts';
import { type AlertPrefs, createAlertPrefs } from '../src/lib/page-alerts.ts';
import { withEvent } from '../src/lib/notification-settings.ts';
import { type NoticeDisplay, pageNotice } from '../src/lib/push-notice.ts';
import type { Samples } from '../src/lib/sound-edit.ts';

// The page that alerts (kb/plans/2026-12-25-notification-sound/page-alerts.md, 逻辑变动「Web」): one page of a browser
// holds the lock, tells the server what it does, and claims each notice before it shows it and plays its sound. The
// browser, the server and the lock are given.

const NOW = Date.parse('2026-12-25T09:00:00.000Z');
const ENDPOINT = 'https://web.push.apple.com/one';
const QUESTION = coordinatorNotices.question;
const event = (notice: CoordinatorPushNotice = QUESTION) => ({ type: 'notice' as const, key: notice.noticeId, notice });

const RECORDED = { id: 'nsnd_1', name: '有问题', durationMs: 600, createdAt: '2026-12-25T08:00:00.000Z' };
const SAMPLES: Samples = { samples: Float32Array.of(0, 0.5), sampleRate: 24_000 };

/** The lock of one browser: whoever asked first has it until what it returned is settled. */
function browserLocks() {
  const waiting: (() => Promise<void>)[] = [];
  let taken = false;
  const next = () => {
    const begin = taken ? undefined : waiting.shift();
    if (!begin) return;
    taken = true;
    void begin().then(() => {
      taken = false;
      next();
    });
  };
  return {
    request: (_name: string, begin: () => Promise<void>) =>
      new Promise<void>((resolve) => {
        waiting.push(() => begin().then(resolve));
        next();
      }),
  } as unknown as Pick<LockManager, 'request'>;
}

interface Settings {
  locks?: Pick<LockManager, 'request'>;
  permission?: NotificationPermission;
  held?: DevicePushState['held'];
  prefs?: Partial<AlertPrefs>;
  sound?: SoundState;
  /** What the server answers a claim with. */
  claim?: () => Promise<{ show: boolean }>;
  declare?: () => Promise<void>;
  /** The account's settings as the page has them at that moment. */
  account?: () => Promise<NotificationSettings>;
  /** Fetching a recorded sound. */
  recorded?: (sound: CustomSoundView) => Promise<Samples>;
  /** The page's push channel is up from the start. */
  streamId?: string;
}

function openPage(settings: Settings = {}) {
  const streams = new Set<() => void>();
  const devices = new Set<() => void>();
  const stream = {
    connectionId: 'streamId' in settings ? settings.streamId : 'str_1',
    watch: (listener: () => void) => {
      streams.add(listener);
      return () => void streams.delete(listener);
    },
  };
  const env = {
    userAgent: '',
    maxTouchPoints: 0,
    standalone: false,
    secure: true,
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
    permission: settings.permission ?? 'granted',
  };
  // What the browser says now, and what the page last read of it.
  const actual: DevicePushState = {
    env,
    held: 'held' in settings ? settings.held : { json: { endpoint: ENDPOINT, keys: {} }, key: null },
  };
  const device = {
    state: { ...actual, held: undefined } as DevicePushState,
    watch: (listener: () => void) => {
      devices.add(listener);
      return () => void devices.delete(listener);
    },
    read: vi.fn(async () => {
      device.state = { env: { ...actual.env }, held: actual.held };
      for (const listener of devices) listener();
      return actual.held ?? null;
    }),
  };
  const prefs = createAlertPrefs(() => undefined);
  prefs.set(settings.prefs ?? {});
  const calls: string[] = [];
  const declared: [string, StreamAlertsInput][] = [];
  const claimed: [string, string][] = [];
  const shown: NoticeDisplay[] = [];
  const played: [Playable, number][] = [];
  const alerts = new PageAlerts({
    locks: settings.locks,
    stream,
    api: {
      declareAlerts: async (streamId, input) => {
        calls.push('declare');
        await settings.declare?.();
        declared.push([streamId, input]);
      },
      claimAlert: async (streamId, key) => {
        calls.push('claim');
        claimed.push([streamId, key]);
        return (settings.claim ?? (async () => ({ show: true })))();
      },
    },
    device,
    prefs,
    player: {
      get state() {
        return settings.sound ?? 'ready';
      },
      play: async (id, volume) => {
        calls.push('play');
        played.push([id, volume]);
        return true;
      },
    },
    settings: async () => ({
      settings: await (settings.account ?? (async () => defaultNotificationSettings()))(),
      sounds: [RECORDED],
      updatedAt: null,
    }),
    recorded: settings.recorded ?? (async () => SAMPLES),
    show: async (notice) => {
      calls.push('show');
      shown.push(notice);
    },
    mark: async () => void calls.push('mark'),
    hostId: () => PUSH_FIXTURE_HOST_ID,
    now: () => NOW,
  });
  return {
    alerts,
    prefs,
    device,
    calls,
    declared,
    claimed,
    shown,
    played,
    /** The browser's own settings were changed; nothing tells the page. */
    allow: (permission: NotificationPermission) => {
      actual.env.permission = permission;
    },
    connect: (streamId: string | undefined) => {
      stream.connectionId = streamId;
      for (const listener of streams) listener();
    },
  };
}

/** Everything that was started has settled. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

async function started(settings: Settings = {}) {
  const page = openPage(settings);
  page.alerts.start();
  await settled();
  return page;
}

describe('录的提示音', () => {
  const account = async () =>
    withEvent(defaultNotificationSettings(), 'question', { sound: { kind: 'custom', id: RECORDED.id } });

  it('这一类用的是录的音：取回来，响的就是它', async () => {
    const recorded = vi.fn(async () => SAMPLES);
    const page = await started({ account, recorded });
    expect(recorded).not.toHaveBeenCalled();
    await page.alerts.told(event());
    expect(recorded).toHaveBeenCalledWith(RECORDED);
    expect(page.played).toEqual([[SAMPLES, 60]]);
    expect(page.shown).toHaveLength(1);
  });

  it('取不回来，或者 3 秒还没取回来：响这一类默认的音，通知不等它', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lost = await started({ account, recorded: () => Promise.reject(new Error('连不上')) });
    await lost.alerts.told(event());
    expect(lost.played).toEqual([['rise', 60]]);

    const slow = await started({ account, recorded: () => new Promise(() => undefined) });
    vi.useFakeTimers();
    const told = slow.alerts.told(event());
    await vi.advanceTimersByTimeAsync(2900);
    expect(slow.shown).toHaveLength(1);
    expect(slow.played).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    await told;
    vi.useRealTimers();
    expect(slow.played).toEqual([['rise', 60]]);
    expect(warned).toHaveBeenCalledTimes(2);
    warned.mockRestore();
  });
});

describe('账号的设置', () => {
  it('响的是来的那一刻设置里的音：别的设备改了，下一条就是新的', async () => {
    let settings = defaultNotificationSettings();
    const page = await started({ account: async () => settings });
    await page.alerts.told(event());
    settings = withEvent(settings, 'question', { sound: { kind: 'builtin', id: 'bell' } });
    await page.alerts.told({ ...event(), key: 'crd_1:2' });
    settings = withEvent(settings, 'question', { sound: { kind: 'none' } });
    await page.alerts.told({ ...event(), key: 'crd_1:3' });
    expect(page.played.map(([id]) => id)).toEqual(['rise', 'bell']);
    expect(page.shown).toHaveLength(3);
  });

  it('一接手就读好设置，不等第一条通知；没轮到的页面不读', async () => {
    let reads = 0;
    const account = async () => {
      reads += 1;
      return defaultNotificationSettings();
    };
    await started({ account });
    expect(reads).toBe(1);
    await started({ account, locks: { request: () => new Promise(() => {}) } as unknown as LockManager });
    expect(reads).toBe(1);
  });

  it('读不到设置：照样弹，响默认的音', async () => {
    const page = await started({ account: () => Promise.reject(new Error('offline')) });
    await page.alerts.told(event());
    expect(page.played.map(([id]) => id)).toEqual(['rise']);
    expect(page.shown).toHaveLength(1);
  });
});

describe('向 Server 登记', () => {
  it('通道连上、知道有没有推送订阅以后登记一次；先让 service worker 认得这个页面弹的通知', async () => {
    const page = await started();
    expect(page.calls).toEqual(['mark', 'declare']);
    expect(page.declared).toEqual([['str_1', { notifies: true, endpoint: ENDPOINT }]]);
  });

  it('还没连上时不登记；每次重连用新的连接再登记', async () => {
    const page = await started({ streamId: undefined });
    expect(page.declared).toEqual([]);
    page.connect('str_1');
    await settled();
    page.connect(undefined);
    page.connect('str_2');
    await settled();
    expect(page.declared.map(([streamId]) => streamId)).toEqual(['str_1', 'str_2']);
  });

  it('权限、订阅或开关变了再登记，没变就不重复', async () => {
    const page = await started({ permission: 'default', held: null });
    expect(page.declared).toEqual([['str_1', { notifies: false, endpoint: null }]]);
    page.allow('granted');
    await page.device.read();
    await page.device.read();
    page.prefs.set({ volume: 10 });
    await settled();
    page.prefs.set({ notify: false });
    await settled();
    expect(page.declared.map(([, input]) => input.notifies)).toEqual([false, true, false]);
  });

  it('连着改两次：按先后到 Server，最后留下的是最后那次', async () => {
    let answer = () => {};
    const page = await started({ declare: () => new Promise<void>((resolve) => (answer = resolve)) });
    page.prefs.set({ notify: false });
    page.prefs.set({ notify: true });
    await settled();
    // The first is still under way: nothing else was sent.
    expect(page.calls.filter((call) => call === 'declare')).toHaveLength(1);
    for (let n = 0; n < 3; n++) {
      answer();
      await settled();
    }
    expect(page.declared.map(([, input]) => input.notifies)).toEqual([true, false, true]);
  });

  it('登记失败：下一条通知来时再登记，成了照样弹', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let fails = true;
    const page = await started({
      declare: async () => {
        if (fails) throw new Error('offline');
      },
    });
    expect(warned).toHaveBeenCalledTimes(1);
    fails = false;
    await page.alerts.told(event());
    expect(page.shown).toHaveLength(1);
    warned.mockRestore();
  });
});

describe('来了一条通知', () => {
  it('先认领，再响、再弹；文字、标识和点开的去处都是 Web Push 的', async () => {
    const page = await started();
    page.calls.length = 0;
    await page.alerts.told(event());
    expect(page.calls).toEqual(['claim', 'play', 'show']);
    expect(page.claimed).toEqual([['str_1', QUESTION.noticeId]]);
    expect(page.played).toEqual([['rise', 60]]);
    expect(page.shown).toEqual([pageNotice(QUESTION, PUSH_FIXTURE_HOST_ID, NOW)]);
  });

  it('同一条再来：什么都不做', async () => {
    const page = await started();
    await page.alerts.told(event());
    await page.alerts.told(event());
    expect(page.claimed).toHaveLength(1);
    expect(page.shown).toHaveLength(1);
  });

  it.each<[string, Settings, { shown: number; played: number }]>([
    ['没给权限：只响', { permission: 'default' }, { shown: 0, played: 1 }],
    ['在这里关掉了通知：只响', { prefs: { notify: false } }, { shown: 0, played: 1 }],
    ['关掉了提示音：只弹', { prefs: { sound: false } }, { shown: 1, played: 0 }],
    ['浏览器还不让出声：只弹', { sound: 'locked' }, { shown: 1, played: 0 }],
  ])('%s，照样先认领', async (_name, settings, wanted) => {
    const page = await started(settings);
    await page.alerts.told(event());
    expect(page.claimed).toHaveLength(1);
    expect({ shown: page.shown.length, played: page.played.length }).toEqual(wanted);
  });

  it('又弹不了又响不了：不认领，留给 Web Push', async () => {
    const page = await started({ permission: 'default', sound: 'locked' });
    await page.alerts.told(event());
    expect(page.claimed).toEqual([]);
  });

  it('Server 说不用弹（太旧，或者已经交给推送）：不弹不响', async () => {
    const page = await started({ claim: async () => ({ show: false }) });
    await page.alerts.told(event());
    expect([page.shown, page.played]).toEqual([[], []]);
  });

  it('认领没有成：不弹不响，Web Push 照发', async () => {
    const page = await started({ claim: () => Promise.reject(new Error('offline')) });
    await expect(page.alerts.told(event())).rejects.toThrow('offline');
    expect([page.shown, page.played]).toEqual([[], []]);
  });

  it('权限在浏览器的设置里被收回了：先告诉 Server，再决定做什么', async () => {
    const page = await started();
    page.allow('denied');
    page.calls.length = 0;
    await page.alerts.told(event());
    expect(page.calls).toEqual(['declare', 'claim', 'play']);
    expect(page.declared.at(-1)![1].notifies).toBe(false);
  });
});

describe('第一次响', () => {
  it('说一次声音是哪来的，关掉以后不再说', async () => {
    const page = await started();
    const watcher = vi.fn();
    page.alerts.watch(watcher);
    await page.alerts.told(event());
    expect(page.alerts.hint).toBe(true);
    expect(page.prefs.prefs.hintSeen).toBe(true);
    page.alerts.closeHint();
    await page.alerts.told(event(coordinatorNotices.reply));
    expect(page.played).toHaveLength(2);
    expect(page.alerts.hint).toBe(false);
    expect(watcher).toHaveBeenCalledTimes(2);
  });

  it('没响就不说', async () => {
    const page = await started({ sound: 'locked' });
    await page.alerts.told(event());
    expect(page.alerts.hint).toBe(false);
    expect(page.prefs.prefs.hintSeen).toBe(false);
  });
});

describe('同一个浏览器开着几个页面', () => {
  it('只有一个弹；它关掉或断开以后另一个接手', async () => {
    const locks = browserLocks();
    const first = await started({ locks });
    const second = await started({ locks, streamId: 'str_2' });
    await Promise.all([first.alerts.told(event()), second.alerts.told(event())]);
    expect([first.shown.length, second.shown.length]).toEqual([1, 0]);
    expect(second.declared).toEqual([]);
    first.connect(undefined);
    await settled();
    expect(second.declared).toEqual([['str_2', { notifies: true, endpoint: ENDPOINT }]]);
    await second.alerts.told(event(coordinatorNotices.reply));
    expect(second.shown).toHaveLength(1);
  });

  it('断开过的页面重新连上，排在接手的后面', async () => {
    const locks = browserLocks();
    const first = await started({ locks });
    const second = await started({ locks, streamId: 'str_2' });
    first.connect(undefined);
    await settled();
    first.connect('str_3');
    await settled();
    await Promise.all([first.alerts.told(event()), second.alerts.told(event())]);
    expect([first.shown.length, second.shown.length]).toEqual([0, 1]);
  });
});
