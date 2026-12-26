import { coordinatorNotices } from '@vibench/connection/fixtures/push';
import { defaultNotificationSettings } from '@vibench/connection/notification-sounds';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths, v1 } from '@/app/paths.ts';
import { pageAlerts, server } from '@/storybook/runtime.ts';
import type { CustomSoundView, NotificationSettings, PushSubscriptionView } from '@/lib/api/types.ts';
import { withEvent } from '@/lib/notification-settings.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import type { World } from '@/storybook/fake-server.ts';
import type { PushWorld } from '@/storybook/fake-server/world.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { NotificationsPage } from './NotificationsPage.tsx';

// 通知 in each of its states (kb/plans/2026-12-25-notification-sound/page-alerts.md). Not among the tested pages
// (kb/docs/storybook.md): the rules are in test/page-alerts.test.ts and test/push-support.test.ts.

const real = Date.now();
const ago = (minutes: number) => new Date(real - minutes * 60_000).toISOString();
const DAY = 24 * 60;

const HERE = 'https://fcm.googleapis.com/fcm/send/here';
const device = (parts: Partial<PushSubscriptionView>): PushSubscriptionView => ({
  id: 'psub_mac',
  name: 'Mac · Chrome',
  endpoint: HERE,
  createdAt: ago(20 * DAY),
  lastSuccessAt: ago(18),
  lastFailureAt: null,
  lastFailure: null,
  deliveryScope: 'local',
  hostId: null,
  requiresReenable: false,
  goneAt: null,
  ...parts,
});
const iphone = (parts: Partial<PushSubscriptionView> = {}) =>
  device({
    id: 'psub_iphone',
    name: 'iPhone · 主屏幕 App',
    endpoint: 'https://web.push.apple.com/iphone',
    lastSuccessAt: ago(32),
    ...parts,
  });
const gone = { goneAt: ago(99), requiresReenable: true };

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1';
const granted = { permission: 'granted' } as const;
const on: PushWorld = { environment: granted, local: { endpoint: HERE }, subscriptions: [device({}), iphone()] };
const onPhone: PushWorld = {
  environment: { ...granted, userAgent: IPHONE_UA, maxTouchPoints: 5, standalone: true },
  local: { endpoint: iphone().endpoint },
  subscriptions: [device({}), iphone()],
};

const holding = (push: PushWorld, parts: Partial<World> = {}, url: string = paths.notifications()) => ({
  url,
  world: atNoon({ ...coordinatorWorld(), push, ...parts }),
});
const phone = { viewport: { value: 'phone', isRotated: false } };

const meta = {
  title: '页面/通知',
  id: 'page-notifications',
  component: NotificationsPage,
  tags: ['!test'],
  beforeEach: noonClock,
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<typeof NotificationsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const says =
  (head: string): Story['play'] =>
  async ({ canvasElement }) => {
    await within(canvasElement).findByRole('heading', { name: head });
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  };
const press = (name: string) => async (canvasElement: HTMLElement) =>
  userEvent.click(await within(canvasElement).findByRole('button', { name }));

/** Two of them muted, and an ended one that was. */
const mutedCoordinators = (): Partial<World> => {
  const coordinators = coordinatorWorld().coordinators!;
  const until = new Date(real + 60 * 60_000).toISOString();
  const mutes = { 'c-search': until, 'c-proc': null, 'c-release': null };
  for (const [id, end] of Object.entries(mutes))
    coordinators.find((each) => each.id === id)!.noticeMute = { until: end, since: ago(0) };
  return { coordinators };
};
const unmutes: Story['play'] = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  const section = await canvas.findByRole('region', { name: '静音中的 Coordinator' });
  const rows = () => within(section).getAllByRole('listitem').map((row) => row.querySelector('p')!.textContent);
  await expect(rows().map((words) => words!.replace(/\d\d:\d\d$/, '…')).sort()).toEqual([
    '通知已静音，到今天 …',
    '通知已静音，直到取消',
  ]);
  const end = () => within(section).getAllByRole('button', { name: /^取消静音/ })[0]!;
  await userEvent.click(end());
  await waitFor(() => expect(rows()).toHaveLength(1));
  await userEvent.click(end());
  await waitFor(() => expect(canvas.queryByRole('region', { name: '静音中的 Coordinator' })).toBeNull());
};

// Storybook merges a story's parameters into the file's: the world is each story's own, never the file's.
export const On: Story = { name: '收得到', parameters: holding(on), play: says('会收到通知') };
export const OnPhone: Story = {
  name: '手机：收得到',
  globals: phone,
  parameters: holding(onPhone),
  play: says('会收到通知'),
};

export const Muted: Story = { name: '有静音着的 Coordinator', parameters: holding(on, mutedCoordinators()) };
export const MutedPhone: Story = {
  name: '手机：有静音着的 Coordinator',
  globals: phone,
  parameters: holding(onPhone, mutedCoordinators()),
};
export const Unmuted: Story = {
  name: '一个个取消静音，全取消后这一块不见了',
  parameters: holding(on, mutedCoordinators()),
  play: unmutes,
};

export const Off: Story = {
  name: '没开过：点开启，问过浏览器以后就收得到',
  parameters: holding({ subscriptions: [iphone()] }),
  play: async ({ canvasElement }) => {
    await press('开启系统通知')(canvasElement);
    await says('会收到通知')!({ canvasElement } as never);
    await expect(server.pushSent).toEqual([expect.objectContaining({ kind: 'enabled' })]);
  },
};
export const OffStill: Story = {
  name: '没开过',
  parameters: holding({ subscriptions: [iphone()] }),
  play: says('还没开系统通知'),
};
export const OffPhone: Story = {
  name: '手机：没开过',
  globals: phone,
  parameters: holding({
    ...onPhone,
    environment: { ...onPhone.environment, permission: 'default' },
    local: null,
    subscriptions: [device({})],
  }),
  play: says('还没开系统通知'),
};

export const NoPush: Story = {
  name: '允许了，但连不上推送服务',
  parameters: holding({ subscribe: 'fails', subscriptions: [iphone()] }),
  play: async ({ canvasElement }) => {
    await press('开启系统通知')(canvasElement);
    await within(canvasElement).findByText(/这个浏览器现在连不上推送服务/);
    await within(canvasElement).findByRole('button', { name: '再试一次' });
  },
};
export const NoPushYet: Story = {
  name: '以前允许过通知，还没开过推送',
  parameters: holding({ environment: granted, subscriptions: [iphone()] }),
  play: says('页面关着时收不到通知'),
};

export const Denied: Story = {
  name: '浏览器拒绝了',
  parameters: holding({ environment: { permission: 'denied' }, subscriptions: [iphone()] }),
  play: says('浏览器拒绝了通知'),
};
export const DeniedPhone: Story = {
  name: '手机：系统设置里关掉了',
  globals: phone,
  parameters: holding({ ...onPhone, environment: { ...onPhone.environment, permission: 'denied' }, local: null }),
  play: says('浏览器拒绝了通知'),
};

export const Gone: Story = {
  name: '这台设备的失效了',
  parameters: holding({ ...on, subscriptions: [device(gone), iphone()] }),
  play: says('这台设备的通知失效了'),
};
export const GoneElsewhere: Story = {
  name: '别的设备的失效了：留在列表里，移除要确认',
  parameters: holding({ ...on, subscriptions: [device({}), iphone(gone)] }),
  play: async ({ canvasElement }) => {
    await press('移除 iPhone · 主屏幕 App')(canvasElement);
    await within(document.body).findByRole('button', { name: '取消' });
  },
};
export const GoneElsewhereStill: Story = {
  name: '别的设备的失效了',
  parameters: holding({ ...on, subscriptions: [device({}), iphone(gone)] }),
  play: says('会收到通知'),
};

export const Insecure: Story = {
  name: '地址不是 HTTPS',
  parameters: holding({
    environment: { secure: false, hasServiceWorker: false, hasPushManager: false, hasNotification: false },
  }),
  play: says('用这个地址开不了通知'),
};
export const Unsupported: Story = {
  name: '浏览器不支持',
  parameters: holding({ environment: { hasPushManager: false } }),
  play: says('这个浏览器收不到通知'),
};
export const IphoneBrowser: Story = {
  name: '手机：没有加到主屏幕',
  globals: phone,
  parameters: holding({
    environment: { userAgent: IPHONE_UA, maxTouchPoints: 5, hasPushManager: false, hasNotification: false },
  }),
  play: says('在这里收不到通知'),
};

export const SoundOff: Story = {
  name: '提示音关着',
  parameters: holding(on),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('switch', { name: '在这台设备上播放提示音' }));
    await within(canvasElement).findByText('通知来了不会响。');
  },
};
export const SoundLocked: Story = {
  name: '页面打开后还没被点过，出不了声',
  parameters: holding(on, { sound: 'locked' }),
  play: async ({ canvasElement }) => void (await within(canvasElement).findByText(/这个页面打开后还没被点过/)),
};

// 通知类型 (kb/plans/2026-12-25-notification-sound/notice-types.md); the rules are in test/notification-settings.test.ts.
const usual = defaultNotificationSettings();
const changed = withEvent(
  withEvent(withEvent(usual, 'reply', { notify: false }), 'review', { sound: { kind: 'none' } }),
  'question',
  { sound: { kind: 'builtin', id: 'bell' } },
);
const choosing = (settings: NotificationSettings, parts: Partial<World> = {}, sounds: CustomSoundView[] = []) =>
  holding(on, { notificationSettings: { settings, sounds, updatedAt: ago(DAY) }, ...parts });

export const Types: Story = {
  name: '类型：关了一类、换了一个音、一类不响',
  parameters: choosing(changed),
  play: async ({ canvasElement }) => {
    const types = within(await within(canvasElement).findByRole('region', { name: '通知类型' }));
    await expect(await types.findByRole('checkbox', { name: /^回复/ })).not.toBeChecked();
    await types.findByRole('button', { name: '「问题」的提示音：铃' });
    await expect(types.getByRole('button', { name: '试听「请你审阅」的提示音' })).toBeDisabled();
    await types.findByRole('button', { name: '恢复默认' });
  },
};
export const TypesPhone: Story = {
  name: '手机：类型',
  globals: phone,
  parameters: { ...holding(onPhone, { notificationSettings: { settings: changed, sounds: [], updatedAt: ago(DAY) } }) },
  play: says('会收到通知'),
};
export const TypesApart: Story = {
  name: '类型：问题关着，「还在等你」要单独关；这台设备的提示音也关着',
  parameters: choosing(withEvent(usual, 'question', { notify: false })),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('switch', { name: '在这台设备上播放提示音' }));
    await within(canvasElement).findByText(/试听照样能听/);
    await within(canvasElement).findByText(/这一类要单独关/);
  },
};

/** One after another, each heard and set; the panel stays. */
const chooses: Story['play'] = async ({ canvasElement }) => {
  await press('「问题」的提示音：上扬')(canvasElement);
  const list = within(await within(document.body).findByRole('listbox', { name: '提示音' }));
  await userEvent.click(list.getByRole('option', { name: /^水滴/ }));
  await userEvent.click(list.getByRole('option', { name: /^铃/ }));
  await waitFor(() => expect(list.getByRole('option', { name: /^铃/ })).toHaveAttribute('aria-selected', 'true'));
  await expect(server.sounds.map(({ id }) => id)).toEqual(['drop', 'bell']);
  await waitFor(() =>
    expect(server.world.notificationSettings?.settings.events.question.sound).toEqual({ kind: 'builtin', id: 'bell' }),
  );
};
export const Choosing: Story = { name: '选提示音：点一个就选上并播放', parameters: holding(on), play: chooses };
export const ChoosingPhone: Story = {
  name: '手机：选提示音，从底部升起',
  globals: phone,
  parameters: holding(onPhone),
  play: chooses,
};

const offline = { fail: { status: 0, code: 'network_error', message: '连不上 Server' } };
export const NotSaved: Story = {
  name: '没有保存：这一行恢复原样并说明',
  parameters: holding(on, { answers: { saveNotificationSettings: offline } }),
  play: async ({ canvasElement }) => {
    const reply = await within(canvasElement).findByRole('checkbox', { name: /^回复/ });
    await userEvent.click(reply);
    await within(canvasElement).findByText('没有保存：连不上 Server');
    await expect(reply).toBeChecked();
  },
};
export const NotSavedChoosing: Story = {
  name: '手机：选了没有保存，面板里说明',
  globals: phone,
  parameters: holding(onPhone, { answers: { saveNotificationSettings: offline } }),
  play: async ({ canvasElement }) => {
    await press('「问题」的提示音：上扬')(canvasElement);
    const list = within(await within(document.body).findByRole('listbox', { name: '提示音' }));
    await userEvent.click(list.getByRole('option', { name: /^铃/ }));
    await within(document.body).findByText('没有保存：连不上 Server');
    await expect(list.getByRole('option', { name: /^上扬/ })).toHaveAttribute('aria-selected', 'true');
  },
};
export const Restoring: Story = {
  name: '恢复默认：先确认',
  parameters: choosing(changed),
  play: async ({ canvasElement }) => {
    await press('恢复默认')(canvasElement);
    await within(document.body).findByRole('button', { name: '取消' });
  },
};
export const Restored: Story = {
  name: '恢复默认以后',
  parameters: choosing(changed),
  play: async ({ canvasElement }) => {
    await press('恢复默认')(canvasElement);
    const dialog = await within(document.body).findByRole('dialog', { name: '恢复默认' });
    await userEvent.click(within(dialog).getByRole('button', { name: '恢复默认' }));
    await waitFor(() => expect(within(canvasElement).queryByRole('button', { name: '恢复默认' })).toBeNull());
    await within(canvasElement).findByRole('button', { name: '「问题」的提示音：上扬' });
  },
};

// 我的提示音 (kb/plans/2026-12-25-notification-sound/custom-sounds.md); the rules are in test/sound-edit.test.ts,
// test/recorder.test.ts and test/notification-settings.test.ts.
const recorded = (id: string, name: string, durationMs: number): CustomSoundView => ({
  id: `nsnd_${id}`,
  name,
  durationMs,
  createdAt: ago(DAY),
});
const mine = [recorded('a', '有问题', 640), recorded('b', '快来看看', 1180), recorded('c', '录音 3', 2300)];
const withMine = withEvent(withEvent(usual, 'question', { sound: { kind: 'custom', id: 'nsnd_a' } }), 'flag', {
  sound: { kind: 'custom', id: 'nsnd_a' },
});
const twelve = Array.from({ length: 12 }, (_, i) => recorded(`t${i}`, `录音 ${i + 1}`, 400 + i * 130));
const mySounds = async (canvasElement: HTMLElement) =>
  within(await within(canvasElement).findByRole('region', { name: '我的提示音' }));

export const Mine: Story = {
  name: '我的提示音：三个，一个用在两类上',
  parameters: choosing(withMine, {}, mine),
  play: async ({ canvasElement }) => {
    const sounds = await mySounds(canvasElement);
    await sounds.findByText('0.6 秒 · 用在「问题」「Flag 挡住进展」');
    await within(canvasElement).findByRole('button', { name: '「问题」的提示音：有问题' });
    await userEvent.click(sounds.getByRole('button', { name: '试听「有问题」' }));
    await waitFor(() => expect(server.sounds).toEqual([{ id: '640 ms', volume: 60 }]));
  },
};
export const MinePhone: Story = {
  name: '手机：我的提示音',
  globals: phone,
  parameters: holding(onPhone, { notificationSettings: { settings: withMine, sounds: mine, updatedAt: ago(DAY) } }),
  play: async ({ canvasElement }) => void (await mySounds(canvasElement)),
};
export const MineFull: Story = {
  name: '我的提示音：满了，不能再录',
  parameters: choosing(withMine, {}, twelve),
  play: async ({ canvasElement }) => {
    const sounds = await mySounds(canvasElement);
    await sounds.findByText('最多 12 个，先删掉一个');
    await expect(sounds.getByRole('button', { name: '录一段' })).toBeDisabled();
  },
};
export const MineRenamed: Story = {
  name: '改名：各处跟着变',
  parameters: choosing(withMine, {}, mine),
  play: async ({ canvasElement }) => {
    const sounds = await mySounds(canvasElement);
    await userEvent.click(await sounds.findByRole('button', { name: '改名「有问题」' }));
    await userEvent.clear(sounds.getByRole('textbox', { name: '提示音的名字' }));
    await userEvent.type(sounds.getByRole('textbox', { name: '提示音的名字' }), '有事找你{Enter}');
    await within(canvasElement).findByRole('button', { name: '「问题」的提示音：有事找你' });
  },
};
export const MineDeleting: Story = {
  name: '删除正在用的：先确认，写明哪几类在用',
  parameters: choosing(withMine, {}, mine),
  play: async ({ canvasElement }) => {
    await userEvent.click(await (await mySounds(canvasElement)).findByRole('button', { name: '删除「有问题」' }));
    await within(document.body).findByText(
      '删除「有问题」？「问题」「Flag 挡住进展」正在用它，删除后改回默认的提示音。',
    );
  },
};
export const MineDeleted: Story = {
  name: '删除以后：用它的那几类回到默认',
  parameters: choosing(withMine, {}, mine),
  play: async (context) => {
    await MineDeleting.play!(context);
    const asked = await within(document.body).findByRole('dialog', { name: '删除提示音' });
    await userEvent.click(within(asked).getByRole('button', { name: '删除' }));
    await within(context.canvasElement).findByRole('button', { name: '「问题」的提示音：上扬' });
    await within(context.canvasElement).findByRole('button', { name: '「Flag 挡住进展」的提示音：警示' });
  },
};

const record = async (canvasElement: HTMLElement) =>
  userEvent.click(await (await mySounds(canvasElement)).findByRole('button', { name: '录一段' }));
const recording = (microphone?: World['microphone'], parts: Partial<World> = {}) =>
  choosing(usual, { microphone, ...parts }, []);

export const RecordAsks: Story = {
  name: '录音：等用户在浏览器里允许',
  parameters: recording('asks'),
  play: async ({ canvasElement }) => {
    await record(canvasElement);
    await within(canvasElement).findByText('在浏览器的提示里允许使用麦克风');
  },
};
export const RecordOn: Story = {
  name: '录音：正在录',
  parameters: recording(),
  play: async ({ canvasElement }) => {
    await record(canvasElement);
    await within(canvasElement).findByText(/^1\.\d 秒$/, undefined, { timeout: 4000 });
  },
};
export const RecordDone: Story = {
  name: '录音：录好了，先听再存；存了只进列表，哪一类都不换',
  parameters: recording(),
  play: async ({ canvasElement }) => {
    await RecordOn.play!({ canvasElement } as never);
    await press('停止')(canvasElement);
    await within(canvasElement).findByText(/^0\.9 秒，前后没声音的 .* 秒已经去掉。听到的就是保存下来的。$/);
    await expect(server.microphoneOn).toBe(false);
    await expect(within(canvasElement).getByRole('textbox', { name: '名字' })).toHaveValue('录音 1');
  },
};
export const RecordSaved: Story = {
  name: '录音：存好了',
  parameters: recording(),
  play: async ({ canvasElement }) => {
    await RecordDone.play!({ canvasElement } as never);
    await press('保存')(canvasElement);
    await within(canvasElement).findByText('0.9 秒 · 还没用上，在上面选它');
    await expect(server.world.notificationSettings?.settings).toEqual(usual);
  },
};
export const RecordNotSaved: Story = {
  name: '录音：没有存上，录好的还在',
  parameters: recording(undefined, { answers: { addNotificationSound: offline } }),
  play: async ({ canvasElement }) => {
    await RecordDone.play!({ canvasElement } as never);
    await press('保存')(canvasElement);
    await within(canvasElement).findByText('没有保存：连不上 Server。录好的还在，可以再点「保存」。');
    await press('试听')(canvasElement);
  },
};
export const RecordDropped: Story = {
  name: '录音：取消就关掉麦克风，什么都没留下',
  parameters: recording(),
  play: async ({ canvasElement }) => {
    await RecordOn.play!({ canvasElement } as never);
    await expect(server.microphoneOn).toBe(true);
    await press('取消')(canvasElement);
    await expect(server.microphoneOn).toBe(false);
    await within(canvasElement).findByText(/录一段最长 5 秒的声音/);
  },
};
const fails = (name: string, microphone: World['microphone'], head: string): Story => ({
  name: `录音：${name}`,
  parameters: recording(microphone),
  play: async ({ canvasElement }) => {
    await record(canvasElement);
    if (microphone === 'silent') await press('停止')(canvasElement);
    await within(canvasElement).findByRole('heading', { name: head });
  },
});
export const RecordDenied = fails('没有被允许', 'denied', '这个浏览器没有被允许使用麦克风');
export const RecordNone = fails('没有麦克风', 'none', '没有找到麦克风');
export const RecordInsecure = fails('地址不是 HTTPS', 'insecure', '用这个地址打开时不能录音');
export const RecordUnsupported = fails('这台设备录不了', 'unsupported', '在这台设备上不能录音');
export const RecordSilent = fails('没有声音', 'silent', '没有录到声音');

const dialog = async () => within(await within(document.body).findByRole('dialog'));
const recordsForType: Story['play'] = async ({ canvasElement }) => {
  await press('「问题」的提示音：上扬')(canvasElement);
  await userEvent.click(await (await dialog()).findByRole('button', { name: '录一段给「问题」' }));
  const panel = await dialog();
  await panel.findByText(/^1\.\d 秒$/, undefined, { timeout: 4000 });
  await userEvent.click(panel.getByRole('button', { name: '停止' }));
  await panel.findByRole('button', { name: '保存并用上' });
};
export const RecordForType: Story = {
  name: '面板里录一段给「问题」',
  parameters: recording(),
  play: recordsForType,
};
export const RecordForTypePhone: Story = {
  name: '手机：面板里录一段给「问题」',
  globals: phone,
  parameters: holding(onPhone),
  play: recordsForType,
};
export const RecordForTypeSaved: Story = {
  name: '面板里录的：保存后「问题」就用它',
  parameters: choosing(usual, {}, mine),
  play: async (context) => {
    await recordsForType(context);
    await userEvent.click((await dialog()).getByRole('button', { name: '保存并用上' }));
    const chosen = await (await dialog()).findByRole('option', { name: /^录音 4/ });
    await waitFor(() => expect(chosen).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() =>
      expect(server.world.notificationSettings?.settings.events.question.sound).toEqual({
        kind: 'custom',
        id: 'nsnd_1',
      }),
    );
  },
};
export const ChoosingMine: Story = {
  name: '选提示音：录的单独一组，排在最后',
  parameters: choosing(withMine, {}, mine),
  play: async ({ canvasElement }) => {
    await press('「问题」的提示音：有问题')(canvasElement);
    await (await dialog()).findByRole('option', { name: /^快来看看/ });
  },
};

export const Mark: Story = {
  name: '顶栏的标记：别的设备的失效了',
  parameters: holding({ ...on, subscriptions: [device({}), iphone(gone)] }, {}, paths.home()),
  play: async ({ canvasElement }) => {
    const chip = await within(canvasElement).findByRole('link', { name: 'iPhone · 主屏幕 App 的通知失效了' });
    await expect(chip).toHaveAttribute('href', paths.notifications());
  },
};
export const MarkOff: Story = {
  name: '顶栏的标记：还没开启',
  parameters: holding({ subscriptions: [iphone()] }, {}, paths.home()),
  play: async ({ canvasElement }) => void (await within(canvasElement).findByRole('link', { name: '开启通知' })),
};
export const MarkPhone: Story = {
  name: '手机：标记在菜单里那一行的末尾',
  globals: phone,
  parameters: holding({ ...onPhone, subscriptions: [device({}), iphone(gone)] }, {}, paths.home()),
  play: async ({ canvasElement }) => {
    await press('导航与账号')(canvasElement);
    await within(document.body).findByRole('menuitem', { name: /^通知.*失效了/ });
  },
};

let alerting = false;
export const Hint: Story = {
  name: '第一次响：说一次声音是哪来的',
  parameters: holding(on, {}, paths.home()),
  beforeEach: () => {
    // The page alerts from here on, in every story after this one: nothing else sends notices.
    if (!alerting) pageAlerts.start();
    alerting = true;
    return pageAlerts.closeHint;
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole('button', { name: '导航与账号' });
    const notice = { ...coordinatorNotices.question, noticeId: `crd_story:${server.newId()}` };
    await waitFor(() => {
      server.push({ type: 'notice', key: notice.noticeId, notice });
      expect(within(document.body).getByText(/刚才是 Vibench 的提示音/)).toBeVisible();
    });
    await expect(server.sounds[0]).toEqual({ id: 'rise', volume: 60 });
  },
};

export const Old: Story = {
  name: '旧版里打开',
  parameters: holding(on, {}, v1.notifications()),
  play: says('会收到通知'),
};
