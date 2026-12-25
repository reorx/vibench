import { defaultNotificationSettings } from '@vibench/connection/notification-sounds';
import type { CustomSoundView, NoticeEvent, NotificationPreferences, NotificationSettings } from '@vibench/http';
import { asc, eq, sql } from 'drizzle-orm';
import type { WebEventBus } from '../bus.ts';
import type { Db, Tx } from '../db/client.ts';
import { notificationSettings, notificationSounds, users } from '../db/schema.ts';
import { soundNotFound } from './notification-sounds.ts';

/**
 * Which types of a Coordinator's notices an account wants, and the sound of each
 * (kb/plans/2026-12-25-notification-sound/notice-types.md), one row per user. No row is the defaults: every type on.
 */
export class NotificationSettingsService {
  private readonly db: Db;
  private readonly now: () => Date;
  private readonly bus: WebEventBus;

  constructor(db: Db, now: () => Date, bus: WebEventBus) {
    this.db = db;
    this.now = now;
    this.bus = bus;
  }

  get(userId: string): NotificationPreferences {
    return { ...this.saved(this.db, userId), sounds: this.sounds(userId) };
  }

  /** Saved whole, in place of what was there. A recorded sound must be one the account has. */
  save(userId: string, settings: NotificationSettings): NotificationPreferences {
    const held = this.sounds(userId);
    for (const { sound } of Object.values(settings.events))
      if (sound.kind === 'custom' && !held.some(({ id }) => id === sound.id)) throw soundNotFound();
    this.write(this.db, userId, settings);
    return this.changed(userId);
  }

  /** The account's open pages are told how the settings and the sounds are now; the answer to every write of them. */
  changed(userId: string): NotificationPreferences {
    const preferences = this.get(userId);
    this.bus.publish([{ type: 'notification_settings.updated', preferences }], userId);
    return preferences;
  }

  /** As the recorded sound is deleted: the types that have it get their defaults back, on or off as they are. */
  dropSound(tx: Tx, userId: string, id: string): void {
    const { settings } = this.saved(tx, userId);
    const usual = defaultNotificationSettings().events;
    const having = EVENTS.filter((event) => {
      const { sound } = settings.events[event];
      return sound.kind === 'custom' && sound.id === id;
    });
    if (having.length === 0) return;
    for (const event of having) settings.events[event].sound = usual[event].sound;
    this.write(tx, userId, settings);
  }

  /** The accounts that want this type of notice. */
  wantedBy(event: NoticeEvent): string[] {
    return this.db
      .select({ id: users.id })
      .from(users)
      .all()
      .map(({ id }) => id)
      .filter((id) => this.saved(this.db, id).settings.events[event].notify);
  }

  private saved(db: Tx, userId: string): Pick<NotificationPreferences, 'settings' | 'updatedAt'> {
    const row = db.select().from(notificationSettings).where(eq(notificationSettings.userId, userId)).get();
    const { events } = defaultNotificationSettings();
    // A type added since the row was saved has its default.
    return { settings: { events: { ...events, ...row?.settings.events } }, updatedAt: row?.updatedAt ?? null };
  }

  private write(db: Tx, userId: string, settings: NotificationSettings): void {
    const values = { settings, updatedAt: this.now().toISOString() };
    db.insert(notificationSettings)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: notificationSettings.userId, set: values })
      .run();
  }

  private sounds(userId: string): CustomSoundView[] {
    const { id, name, durationMs, createdAt } = notificationSounds;
    return this.db
      .select({ id, name, durationMs, createdAt })
      .from(notificationSounds)
      .where(eq(notificationSounds.userId, userId))
      .orderBy(asc(createdAt), sql`rowid`)
      .all();
  }
}

const EVENTS = Object.keys(defaultNotificationSettings().events) as NoticeEvent[];
