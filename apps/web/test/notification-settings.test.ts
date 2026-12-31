import { QueryClient } from '@tanstack/react-query';
import { coordinatorNotices } from '@vibench/connection/fixtures/push';
import {
  BUILTIN_SOUND_IDS,
  DEFAULT_SOUNDS,
  defaultNotificationSettings,
} from '@vibench/connection/notification-sounds';
import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { ApiError } from '../src/lib/api/client.ts';
import type {
  CustomSoundView,
  NoticeEvent,
  NotificationPreferences,
  NotificationSettings,
  SoundChoice,
} from '../src/lib/api/types.ts';
import {
  choiceOf,
  isDefaultSettings,
  NOTICE_TYPES,
  nextSoundName,
  notificationSettingsSaveOptions,
  resolveSound,
  soundNameFits,
  typesWith,
  withEvent,
} from '../src/lib/notification-settings.ts';
import { customSoundQuery } from '../src/app/custom-sounds.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import { ServerSync } from '../src/lib/sync.ts';
import { FakeServer } from '../src/storybook/fake-server.ts';
import { world } from '../src/storybook/fixtures.ts';
import {
  expectedNotificationSettings,
  notificationSettingsContract,
} from './support/notification-settings-contract.ts';
import { expectedNotificationSounds, notificationSoundsContract } from './support/notification-sounds-contract.ts';

// Which types of notice the account wants and their sounds, as the page has them
// (kb/plans/2026-12-25-notification-sound/notice-types.md).

const EVENTS = NOTICE_TYPES.map(({ event }) => event);
const anyEvent = fc.constantFrom(...EVENTS);
const recorded = (id: string, name = id): CustomSoundView => ({
  id,
  name,
  durationMs: 600,
  createdAt: '2026-12-25T14:00:00.000Z',
});
const [MINE, OTHER] = [recorded('nsnd_1', '有问题'), recorded('nsnd_2', '好了')];
/** What a server may say, also one that knows sounds this page does not. */
const anyChoice: fc.Arbitrary<SoundChoice> = fc.oneof(
  fc.constant({ kind: 'none' as const }),
  fc.record({
    kind: fc.constant('builtin' as const),
    id: fc.oneof(
      fc.constantFrom<string>(...BUILTIN_SOUND_IDS),
      fc.string(),
      fc.constantFrom('constructor', '__proto__'),
    ),
  }),
  fc.record({ kind: fc.constant('custom' as const), id: fc.oneof(fc.constantFrom(MINE.id, OTHER.id, 'rise'), fc.string()) }),
);
const anySettings: fc.Arbitrary<NotificationSettings> = fc.record({
  events: fc.record(
    Object.fromEntries(EVENTS.map((event) => [event, fc.record({ notify: fc.boolean(), sound: anyChoice })])) as Record<
      NoticeEvent,
      fc.Arbitrary<{ notify: boolean; sound: SoundChoice }>
    >,
  ),
});

describe('类型和提示音的规则', () => {
  it('六类通知一类一行，不多不少', () => {
    const types = Object.values(coordinatorNotices).map(({ event }) => event);
    expect([...EVENTS].sort()).toEqual([...types].sort());
    expect(EVENTS.at(-1)).toBe('question_reminder');
    expect(NOTICE_TYPES.at(-1)?.when).toContain('所有 Coordinator 合成一条再提醒。休息时段不发');
  });

  it('任何设置、任何一类：不是「不响」，就是一个存在的音；不认识的回到这一类默认的', () => {
    fc.assert(
      fc.property(anyChoice, anyEvent, (choice, event) => {
        const sound = resolveSound(choice, event, [MINE, OTHER]);
        if (choice.kind === 'none') return void expect(sound).toBeNull();
        const known: readonly unknown[] = choice.kind === 'builtin' ? BUILTIN_SOUND_IDS : [MINE.id, OTHER.id];
        if (!known.includes(choice.id)) return void expect(sound).toBe(DEFAULT_SOUNDS[event]);
        expect(choiceOf(sound)).toEqual(choice);
        if (choice.kind === 'custom') expect(resolveSound(choice, event, [])).toBe(DEFAULT_SOUNDS[event]);
      }),
    );
  });

  it('改一类：只有这一类变，别的和原来的那份都不动', () => {
    fc.assert(
      fc.property(anySettings, anyEvent, fc.boolean(), anyChoice, (settings, event, notify, sound) => {
        const before = structuredClone(settings);
        const switched = withEvent(settings, event, { notify });
        expect(switched.events[event]).toEqual({ notify, sound: before.events[event].sound });
        const chosen = withEvent(settings, event, { sound });
        expect(chosen.events[event]).toEqual({ notify: before.events[event].notify, sound });
        for (const other of EVENTS.filter((one) => one !== event)) {
          expect(switched.events[other]).toEqual(before.events[other]);
          expect(chosen.events[other]).toEqual(before.events[other]);
        }
        expect(settings).toEqual(before);
      }),
    );
  });

  it('都是默认时没有可恢复的；关掉一类、换一个音、不响都算改过', () => {
    const usual = defaultNotificationSettings();
    const plain = (settings: NotificationSettings, sounds = [MINE]) =>
      isDefaultSettings({ settings, sounds, updatedAt: null });
    expect(plain(usual)).toBe(true);
    expect(plain(withEvent(usual, 'reply', { notify: false }))).toBe(false);
    expect(plain(withEvent(usual, 'reply', { sound: { kind: 'none' } }))).toBe(false);
    expect(plain(withEvent(usual, 'reply', { sound: { kind: 'builtin', id: 'bell' } }))).toBe(false);
    expect(plain(withEvent(usual, 'reply', { sound: choiceOf(MINE) }))).toBe(false);
    // A sound that is gone plays, and reads, as the default.
    expect(plain(withEvent(usual, 'reply', { sound: { kind: 'builtin', id: 'gone' } }))).toBe(true);
    expect(plain(withEvent(usual, 'reply', { sound: choiceOf(MINE) }), [])).toBe(true);
  });

  it('录的音用在哪几类，按页面上的顺序说', () => {
    const settings = withEvent(
      withEvent(defaultNotificationSettings(), 'reply', { notify: false, sound: choiceOf(MINE) }),
      'question',
      { sound: choiceOf(MINE) },
    );
    expect(typesWith(settings, MINE)).toEqual(['问题', '回复']);
    expect(typesWith(settings, OTHER)).toEqual([]);
  });

  it('录音的名字：默认是下一个「录音 N」，不重名；不能空着，最多 20 个字', () => {
    expect(nextSoundName([])).toBe('录音 1');
    expect(nextSoundName([MINE, recorded('nsnd_3', '录音 2')])).toBe('录音 3');
    expect(nextSoundName([recorded('nsnd_4', '录音 9'), recorded('nsnd_3', '录音 2 改')])).toBe('录音 10');
    expect(soundNameFits('🔔'.repeat(20))).toBe(true);
    expect(soundNameFits('字'.repeat(21))).toBe(false);
    expect(soundNameFits('　 ')).toBe(false);
  });
});

describe('读、存和多设备同步', () => {
  const muted = withEvent(defaultNotificationSettings(), 'reply', { notify: false });
  const said = (
    settings: NotificationSettings,
    updatedAt: string | null = '2026-12-25T14:00:00.000Z',
    sounds: CustomSoundView[] = [],
  ) => ({ settings, sounds, updatedAt });
  function setup() {
    const queryClient = new QueryClient();
    const sync = new ServerSync(queryClient, {
      listItems: async () => ({ items: [], hasMore: false, turnsBefore: 0 }),
    });
    const shown = () => queryClient.getQueryData<NotificationPreferences>(queryKeys.notificationSettings);
    sync.notificationSettings.store(said(defaultNotificationSettings(), null));
    return { queryClient, sync, shown };
  }

  it('别的设备改了：不刷新就跟着变；缺了 settings 的推送不用', () => {
    const { sync, shown } = setup();
    sync.applyPush({ type: 'notification_settings.updated', preferences: said(muted) });
    expect(shown()).toEqual(said(muted));
    sync.applyPush({ type: 'notification_settings.updated', preferences: {} } as never);
    expect(shown()).toEqual(said(muted));
  });

  it('改了马上显示，存不上就回到原样；录的音一直都在', async () => {
    const { queryClient, sync, shown } = setup();
    const before = said(defaultNotificationSettings(), null, [MINE]);
    sync.storeNotificationPreferences(before);
    let refuse = (_error: Error) => {};
    const save = () => new Promise<NotificationPreferences>((_, reject) => (refuse = reject));
    const saving = queryClient
      .getMutationCache()
      .build(queryClient, notificationSettingsSaveOptions(save, sync.notificationSettings))
      .execute(muted)
      .catch((error: unknown) => error);
    await expect.poll(() => shown()?.settings).toEqual(muted);
    expect(shown()?.sounds).toEqual([MINE]);
    refuse(new ApiError(0, 'network_error', '连不上 Vibench'));
    expect(await saving).toBeInstanceOf(ApiError);
    expect(shown()).toEqual(before);
  });

  it('录的音只取一次，几处一起画也是；删掉以后手里的采样也丢掉，别的还在', async () => {
    const { queryClient, sync } = setup();
    const read: string[] = [];
    const get = (id: string) =>
      queryClient.fetchQuery(
        customSoundQuery(
          id,
          async (asked) => {
            read.push(asked);
            return new ArrayBuffer(4);
          },
          async (file) => [new Float32Array(file.byteLength).fill(0.5), new Float32Array(file.byteLength)],
        ),
      );
    sync.storeNotificationPreferences(said(muted, null, [MINE, OTHER]));
    const [first] = await Promise.all([get(MINE.id), get(MINE.id), get(OTHER.id)]);
    expect(first).toEqual({ samples: Float32Array.of(0.25, 0.25, 0.25, 0.25), sampleRate: 24_000 });
    // Back after the push channel was down: everything is read again but this.
    await queryClient.invalidateQueries();
    await get(MINE.id);
    expect(read).toEqual([MINE.id, OTHER.id]);
    sync.applyPush({ type: 'notification_settings.updated', preferences: said(muted, null, [OTHER]) });
    expect(queryClient.getQueryData(queryKeys.notificationSound(MINE.id))).toBeUndefined();
    expect(queryClient.getQueryData(queryKeys.notificationSound(OTHER.id))).toBeDefined();
  });

  it('故事用的假 Server 收什么、拒什么，和真的一样', async () => {
    expect(await notificationSettingsContract(new FakeServer(world()).api)).toEqual(expectedNotificationSettings);
    expect(await notificationSoundsContract(new FakeServer(world()).api)).toEqual(expectedNotificationSounds);
  });
});
