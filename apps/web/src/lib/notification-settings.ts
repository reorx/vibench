import { type MutationOptions, queryOptions } from '@tanstack/react-query';
import {
  BUILTIN_SOUND_IDS,
  type BuiltinSoundId,
  CUSTOM_SOUND_LIMITS,
  DEFAULT_SOUNDS,
} from '@vibench/connection/notification-sounds';
import type {
  CustomSoundView,
  NoticeEvent,
  NoticeEventSettings,
  NotificationPreferences,
  NotificationSettings,
  SaveNotificationSettingsInput,
  SoundChoice,
} from './api/types.ts';
import { mutationKeys } from './mutation-keys.ts';
import { queryKeys } from './query-keys.ts';
import { type WholeSetting, wholeSaveOptions } from './whole-save.ts';

// Which types of a Coordinator's notices the account wants, and the sound of each
// (kb/plans/2026-12-25-notification-sound/notice-types.md), with the sounds the user recorded (custom-sounds.md
// there). One set for all its devices, on the Server.

/** In the order the page lists them; `when`: what it comes for. */
export const NOTICE_TYPES = [
  { event: 'question', name: '问题', when: 'Coordinator 提了问题，等你回答' },
  { event: 'review', name: '请你审阅', when: '有方案、结果或别的文件要你看' },
  { event: 'flag', name: 'Flag 挡住进展', when: '有件事挡住了工作，要你来处理' },
  { event: 'router_stopped', name: 'Coordinator 停下了', when: '它出错了，或者在等额度，自己继续不了' },
  { event: 'reply', name: '回复', when: 'Coordinator 或 Worker 回复了你说的话' },
  {
    event: 'question_reminder',
    name: '还在等你',
    when: '问题或文件等了一阵还没处理，所有 Coordinator 合成一条再提醒。休息时段不发',
  },
] as const satisfies readonly { event: NoticeEvent; name: string; when: string }[];

/** The settings with one type changed. */
export function withEvent(
  settings: NotificationSettings,
  event: NoticeEvent,
  patch: Partial<NoticeEventSettings>,
): NotificationSettings {
  return { ...settings, events: { ...settings.events, [event]: { ...settings.events[event], ...patch } } };
}

/** A sound to draw, name and play: a built-in one by its ID, or one the user recorded. */
export type NoticeSound = BuiltinSoundId | CustomSoundView;

/** The two kinds share no IDs: a recorded one's begins with nsnd_. */
export const soundId = (sound: NoticeSound): string => (typeof sound === 'string' ? sound : sound.id);

export function choiceOf(sound: NoticeSound | null): SoundChoice {
  if (sound === null) return { kind: 'none' };
  return typeof sound === 'string' ? { kind: 'builtin', id: sound } : { kind: 'custom', id: sound.id };
}

/**
 * The sound a type is played with, null for none. One this page does not know, a recorded one that is not among
 * `sounds`, or a type it does not know, has a default.
 */
export function resolveSound(
  choice: SoundChoice | undefined,
  event: NoticeEvent,
  sounds: readonly CustomSoundView[],
): NoticeSound | null {
  if (choice?.kind === 'none') return null;
  const chosen =
    choice?.kind === 'custom'
      ? sounds.find(({ id }) => id === choice.id)
      : BUILTIN_SOUND_IDS.find((id) => id === choice?.id);
  return chosen ?? DEFAULT_SOUNDS[event] ?? DEFAULT_SOUNDS.question;
}

/** Every type on, each with its default sound: nothing to go back from. */
export function isDefaultSettings({ settings: { events }, sounds }: NotificationPreferences): boolean {
  return NOTICE_TYPES.every(
    ({ event }) => events[event].notify && resolveSound(events[event].sound, event, sounds) === DEFAULT_SOUNDS[event],
  );
}

/** The names of the types that have this recorded sound, in the order the page lists them. */
export function typesWith({ events }: NotificationSettings, sound: CustomSoundView): string[] {
  return NOTICE_TYPES.filter(({ event }) => {
    const choice = events[event].sound;
    return choice.kind === 'custom' && choice.id === sound.id;
  }).map(({ name }) => name);
}

/** Whether a recorded sound can have this name, as the server checks it: not blank, at most 20 characters. */
export const soundNameFits = (name: string): boolean =>
  name.trim() !== '' && Array.from(name).length <= CUSTOM_SOUND_LIMITS.nameMax;

/** What the next recording is called until the user says otherwise: 录音 and a number none of them has. */
export function nextSoundName(sounds: readonly CustomSoundView[]): string {
  const numbers = sounds.map(({ name }) => Number(/^录音 (\d{1,6})$/.exec(name)?.[1] ?? 0));
  return `录音 ${Math.max(0, ...numbers) + 1}`;
}

/**
 * The one query of them, for the pages and for the page that alerts. Pushed after every save, from any device, and
 * read again on reconnecting, so never stale otherwise; kept with no page showing them, for the next notice.
 */
export function notificationSettingsQuery(
  read: () => Promise<NotificationPreferences>,
  setting: Pick<WholeSetting<NotificationPreferences>, 'heard'>,
) {
  return queryOptions({
    queryKey: queryKeys.notificationSettings,
    queryFn: async () => setting.heard(await read()),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
}

/** app/queries.ts `useSaveNotificationSettings` is these options. */
export function notificationSettingsSaveOptions(
  save: (input: SaveNotificationSettingsInput) => Promise<NotificationPreferences>,
  setting: Pick<WholeSetting<NotificationPreferences>, 'startSave' | 'saved' | 'notSaved'>,
): MutationOptions<NotificationPreferences, Error, NotificationSettings> {
  return wholeSaveOptions(
    mutationKeys.notificationSettings,
    save,
    (settings, held) => ({ settings, sounds: held?.sounds ?? [], updatedAt: held?.updatedAt ?? null }),
    setting,
  );
}
