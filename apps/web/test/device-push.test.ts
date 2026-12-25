import { expect, it, vi } from 'vitest';
import { createDevicePush } from '../src/lib/device-push.ts';
import type { HeldSubscription, PushEnvironment } from '../src/lib/push-support.ts';

// What every open page reads of the browser's notifications as it starts (lib/device-push.ts).

const HELD: HeldSubscription = { json: { endpoint: 'https://web.push.apple.com/one', keys: {} }, key: null };

function browser(permission: NotificationPermission) {
  const env: PushEnvironment = {
    userAgent: '',
    maxTouchPoints: 0,
    standalone: false,
    secure: true,
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
    permission,
  };
  const current = vi.fn(async () => HELD);
  return { env, current, device: createDevicePush({ environment: () => ({ ...env }), current }, () => () => {}) };
}

it('有通知权限才去问浏览器持有的订阅：没权限不会有，而 WebKit 里问这一句可能卡死整个页面', async () => {
  for (const permission of ['default', 'denied'] as const) {
    const { device, current } = browser(permission);
    expect(await device.read()).toBeNull();
    expect([current.mock.calls.length, device.state.held], permission).toEqual([0, null]);
  }
  const { device, current } = browser('granted');
  expect(await device.read()).toEqual(HELD);
  expect([current.mock.calls.length, device.state.held]).toEqual([1, HELD]);
});

it('刚允许过：再读一次就有了', async () => {
  const { env, device } = browser('default');
  await device.read();
  env.permission = 'granted';
  await device.read();
  expect(device.state).toMatchObject({ env: { permission: 'granted' }, held: HELD });
});
