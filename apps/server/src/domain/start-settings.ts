import type { StartSettings } from '@vibench/http';
import { eq } from 'drizzle-orm';
import type { WebEventBus } from '../bus.ts';
import type { Db } from '../db/client.ts';
import { startSettings } from '../db/schema.ts';

export class StartSettingsService {
  private readonly db: Db;
  private readonly now: () => Date;
  private readonly bus: WebEventBus;

  constructor(db: Db, now: () => Date, bus: WebEventBus) {
    this.db = db;
    this.now = now;
    this.bus = bus;
  }

  get(userId: string): StartSettings {
    const row = this.db.select().from(startSettings).where(eq(startSettings.userId, userId)).get();
    return { dateName: row?.dateName ?? true };
  }

  save(userId: string, settings: StartSettings): StartSettings {
    const values = { ...settings, updatedAt: this.now().toISOString() };
    this.db
      .insert(startSettings)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: startSettings.userId, set: values })
      .run();
    this.bus.publish([{ type: 'deck.start_settings.updated', settings }], userId);
    return settings;
  }
}
