import { BUILTIN_SOUND_IDS, defaultNotificationSettings } from '@vibench/connection/notification-sounds';
import type { ApiClient } from '@/lib/api/client.ts';
import type { NotificationPreferences, NotificationSettings } from '@/lib/api/types.ts';
import { soundNotFound } from './notification-sounds.ts';
import { apiError, type Stage } from './stage.ts';

// Which of a Coordinator's notices the account wants (kb/docs/server-api.md「通知类型和提示音」): the defaults until the
// user saves (world.notificationSettings), saved whole and checked as the server does; every save is pushed to every
// page. The real one and this one are held to the same answers by test/support/notification-settings-contract.ts. A
// story fails a save with world.answers.saveNotificationSettings and plays one on another device with
// notificationSettingsSavedElsewhere.

export function notificationSettingsCalls(
  stage: Stage,
): Pick<ApiClient, 'getNotificationSettings' | 'saveNotificationSettings'> {
  return {
    getNotificationSettings: () => stage.answer('getNotificationSettings', () => preferencesOf(stage)),
    saveNotificationSettings: (input) =>
      stage.answer('saveNotificationSettings', () => {
        if (!acceptable(input)) throw apiError({ status: 400, code: 'invalid_request', message: '通知设置不合要求' });
        const { sounds } = preferencesOf(stage);
        for (const { sound } of Object.values(input.events))
          if (sound.kind === 'custom' && !sounds.some(({ id }) => id === sound.id)) throw soundNotFound();
        return save(stage, input);
      }),
  };
}

/** A save made on another of the account's devices. */
export function notificationSettingsSavedElsewhere(stage: Stage, settings: NotificationSettings): void {
  save(stage, settings);
}

const save = (stage: Stage, settings: NotificationSettings) =>
  storePreferences(stage, { settings, sounds: preferencesOf(stage).sounds, updatedAt: stage.now() });

/** What the settings and the sounds are from now on, every page told; the answer to the write. */
export function storePreferences(stage: Stage, next: NotificationPreferences): NotificationPreferences {
  stage.world.notificationSettings = structuredClone(next);
  const preferences = preferencesOf(stage);
  stage.push({ type: 'notification_settings.updated', preferences: structuredClone(preferences) });
  return preferences;
}

export const preferencesOf = (stage: Stage): NotificationPreferences =>
  structuredClone(stage.world.notificationSettings) ?? {
    settings: defaultNotificationSettings(),
    sounds: [],
    updatedAt: null,
  };

/** The server's saveNotificationSettingsBody. */
function acceptable(input: unknown): boolean {
  const usual = Object.keys(defaultNotificationSettings().events);
  if (!hasOnly(input, ['events']) || !hasOnly(input.events, usual)) return false;
  return Object.values(input.events).every(
    (type) => hasOnly(type, ['notify', 'sound']) && typeof type.notify === 'boolean' && isSound(type.sound),
  );
}

function isSound(sound: unknown): boolean {
  if (hasOnly(sound, ['kind'])) return sound.kind === 'none';
  if (!hasOnly(sound, ['kind', 'id'])) return false;
  if (sound.kind === 'custom') return typeof sound.id === 'string' && sound.id !== '';
  return sound.kind === 'builtin' && (BUILTIN_SOUND_IDS as readonly unknown[]).includes(sound.id);
}

/** An object with these keys, all of them and no other. */
function hasOnly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}
