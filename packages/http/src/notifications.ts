import type { CoordinatorPushNotice } from './push.ts';

// Which of a Coordinator's notices the account wants, and with what sound
// (kb/plans/2026-12-25-notification-sound/notice-types.md), and the sounds the user recorded (custom-sounds.md there).
// The built-in sounds' IDs, the defaults and the form of a recorded one are in @vibench/connection/notification-sounds.

export type NoticeEvent = CoordinatorPushNotice['event'];

export type SoundChoice =
  | { kind: 'none' }
  | { kind: 'builtin'; id: string }
  /** One the user recorded, an ID of `NotificationPreferences.sounds`. */
  | { kind: 'custom'; id: string };

export interface NoticeEventSettings {
  /** false: no page shows or plays it, and no Web Push goes out, on any of the account's devices. */
  notify: boolean;
  sound: SoundChoice;
}

export interface NotificationSettings {
  events: Record<NoticeEvent, NoticeEventSettings>;
}

/** One the user recorded; its bytes, a WAV file, are GET /api/notification-sounds/:id and never change. */
export interface CustomSoundView {
  id: string;
  name: string;
  durationMs: number;
  createdAt: string;
}

/** GET /api/notification-settings; every write of the settings or of a sound answers with the same. */
export interface NotificationPreferences {
  settings: NotificationSettings;
  /** In the order they were recorded: the answer to a new one has it last. */
  sounds: CustomSoundView[];
  /** null: never saved, these are the defaults. */
  updatedAt: string | null;
}

/** PUT /api/notification-settings: the whole settings, all six types. */
export type SaveNotificationSettingsInput = NotificationSettings;

/** PATCH /api/notification-sounds/:id. */
export interface RenameNotificationSoundInput {
  name: string;
}
