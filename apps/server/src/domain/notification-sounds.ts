import { CUSTOM_SOUND_LIMITS, readWavHeader } from '@vibench/connection/notification-sounds';
import type { NotificationPreferences } from '@vibench/http';
import { and, count, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { notificationSounds } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { NotificationSettingsService } from './notification-settings.ts';

const { minMs, maxMs, sampleRate } = CUSTOM_SOUND_LIMITS;

/**
 * The sounds an account recorded for its notices (kb/plans/2026-12-25-notification-sound/custom-sounds.md): the page
 * makes the WAV file, this keeps it. Only its header and its length are looked at; what is in it is for the page to
 * play. Listing them, and which type has which, is in notification-settings.ts.
 */
export class NotificationSoundsService {
  private readonly db: Db;
  private readonly now: () => Date;
  private readonly settings: NotificationSettingsService;

  constructor(db: Db, now: () => Date, settings: NotificationSettingsService) {
    this.db = db;
    this.now = now;
    this.settings = settings;
  }

  add(userId: string, name: string, wav: Buffer): NotificationPreferences {
    const durationMs = durationOf(wav);
    this.db.transaction((tx) => {
      const own = eq(notificationSounds.userId, userId);
      const held = tx.select({ n: count() }).from(notificationSounds).where(own).get()!.n;
      if (held >= CUSTOM_SOUND_LIMITS.count)
        throw new AppError(409, 'sound_limit_reached', `最多 ${CUSTOM_SOUND_LIMITS.count} 个提示音，先删掉一个`);
      const sound = { id: newId('nsnd'), userId, name, durationMs, wav, createdAt: this.now().toISOString() };
      tx.insert(notificationSounds).values(sound).run();
    });
    return this.settings.changed(userId);
  }

  bytes(userId: string, id: string): Buffer {
    const found = this.db
      .select({ wav: notificationSounds.wav })
      .from(notificationSounds)
      .where(ownSound(userId, id))
      .get();
    if (!found) throw soundNotFound();
    return found.wav;
  }

  rename(userId: string, id: string, name: string): NotificationPreferences {
    const { changes } = this.db.update(notificationSounds).set({ name }).where(ownSound(userId, id)).run();
    if (changes === 0) throw soundNotFound();
    return this.settings.changed(userId);
  }

  /** The types that have it go back to their defaults with it. */
  remove(userId: string, id: string): NotificationPreferences {
    this.db.transaction((tx) => {
      const { changes } = tx.delete(notificationSounds).where(ownSound(userId, id)).run();
      if (changes === 0) throw soundNotFound();
      this.settings.dropSound(tx, userId, id);
    });
    return this.settings.changed(userId);
  }
}

const ownSound = (userId: string, id: string) =>
  and(eq(notificationSounds.userId, userId), eq(notificationSounds.id, id));

export const soundNotFound = () => new AppError(404, 'sound_not_found', '没有这个提示音，可能已经删掉了');

/** Refuses any file but the one the page makes (`encodeWav`), and one that is too short or too long. */
function durationOf(wav: Buffer): number {
  const header = headerOf(wav);
  if (header.sampleRate !== sampleRate) throw soundInvalid(`采样率是 ${header.sampleRate}，要 ${sampleRate}`);
  if (header.durationMs < minMs || header.durationMs > maxMs)
    throw soundInvalid(`长 ${header.durationMs} 毫秒，要在 ${minMs} 到 ${maxMs} 之间`);
  return header.durationMs;
}

function headerOf(wav: Buffer): ReturnType<typeof readWavHeader> {
  try {
    return readWavHeader(wav);
  } catch (error) {
    throw soundInvalid(String(error));
  }
}

const soundInvalid = (detail: string) =>
  new AppError(400, 'sound_invalid', '这段录音不是单声道、16 位、24 kHz、0.2 到 5 秒的 WAV', detail);
