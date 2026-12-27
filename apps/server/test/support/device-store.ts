import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { asEvents, asSessions, DEVICE_MIGRATIONS, type SessionsDb } from '@vibench/sessions';
import { drizzle } from 'drizzle-orm/node-sqlite';

// A device store (<state_dir>/sessions.sqlite) in a file, made by the device's own migrations, for the
// inspect commands, which read it from other processes. The sessions it holds only have what a row needs.

export interface StoreSession {
  id: string;
  agent?: 'claude' | 'codex' | 'pi';
  status?: 'running' | 'ended';
  endedAt?: string;
  /** What the device stored of the session's events. */
  events?: { seq: number; name: string; at: string; payload: Record<string, unknown>; problem?: string }[];
}

const AT = '2026-12-04T08:00:00.000Z';

export function writeDeviceStore(path: string, sessions: StoreSession[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const client = new DatabaseSync(path);
  try {
    for (const migration of DEVICE_MIGRATIONS) for (const statement of migration.statements) client.exec(statement);
    const db = drizzle({ client }) as unknown as SessionsDb;
    for (const session of sessions) {
      db.insert(asSessions)
        .values({
          id: session.id,
          owner: 'coordinator',
          deviceId: 'dsp_T',
          cwd: '/repo',
          agent: session.agent ?? 'claude',
          launch: {},
          observeGit: false,
          status: session.status ?? 'ended',
          endedAt: session.endedAt ?? null,
          createdAt: AT,
          updatedAt: AT,
        })
        .run();
      for (const event of session.events ?? [])
        db.insert(asEvents)
          .values({ sessionId: session.id, problem: null, ...event })
          .run();
    }
  } finally {
    // The commands under test open the file from other processes; Bun's close() alone is deferred to garbage collection.
    client.exec('PRAGMA journal_mode = DELETE');
    client.close();
  }
}
