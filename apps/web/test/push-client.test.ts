import { coordinatorNotices, PUSH_FIXTURE_HOST_ID } from '@vibench/connection/fixtures/push';
import { API_VERSION } from '@vibench/connection/version';
import { afterEach, expect, it, vi } from 'vitest';
import { createPushClient } from '../src/lib/push-client.ts';
import { notificationOptions, pageNotice } from '../src/lib/push-notice.ts';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['iPhone', 5, true, true],
  ['Macintosh', 5, true, true],
  ['iPad', 5, false, false],
  ['Macintosh', 0, true, false],
  ['Android', 5, true, false],
] as const)(
  '页面弹通知只给主屏幕 iPhone 和 iPad 带地址（%s、%i、独立窗口 %s）',
  async (userAgent, maxTouchPoints, standalone, navigate) => {
    const showNotification = vi.fn();
    const serviceWorker = { ready: Promise.resolve({ showNotification }) };
    const origin = 'https://app.vibench.dev';
    vi.stubGlobal('navigator', { serviceWorker, userAgent, maxTouchPoints, standalone });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), location: { origin } });
    const notice = coordinatorNotices.question;
    const shown = pageNotice(notice, PUSH_FIXTURE_HOST_ID, 0)!;
    await createPushClient().show(shown);
    const entry = `${origin}/notification?host=${PUSH_FIXTURE_HOST_ID}&version=${API_VERSION}&coordinator=${notice.coordinator.id}&question=2`;
    expect(showNotification.mock.calls).toEqual([
      [shown.title, { ...notificationOptions(shown), ...(navigate && { navigate: entry }) }],
    ]);
  },
);
