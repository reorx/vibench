import { getTableColumns, sql } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SessionsDb, SessionsLog, Tx } from './host.ts';
import type { ReadTables } from './schema.ts';

// The full input and output of a session's steps (tool calls) go once the session has been over for some days
// (kb/plans/2026-12-25-db-growth/index.md): what is left of a step is its line, how it ended and its times. The device
// clears its own rows and the server its replica, each by this rule and at its own pace: in the end both have the same.

const DAY_MS = 24 * 60 * 60_000;
/** A step's detail once it is cleared, as it is stored. */
const CLEARED = '{"cleared":true}';
/** What one batch goes over at most, a single larger step aside: it holds everything else up while it is written. */
const BATCH = { sessions: 16, steps: 256, bytes: 2 * 1024 * 1024 };

/** When this store first ran with the rule: nothing goes in the day after, the time to set other days. */
const FROM = 'step_detail_from';
/** How far the clearing has got, by the time the sessions ended. */
const CURSOR = 'step_detail_cursor';
interface Cursor {
  endedAt: string;
  sessionId: string;
  itemId: number;
}

/**
 * The work report checks the command itself. Clearing also checks the old report text to keep the same steps as before.
 */
export const makesCommit = (text: string): boolean =>
  /\bgit\b.*\b(commit|merge|cherry-pick|rebase|revert|am|pull)\b/s.test(text);

/** A step's columns, of whichever table. */
type StepColumns = Record<'data' | 'detail', AnySQLiteColumn>;

/** The decoded command for the work report, with real line breaks. Null if the step ran no command. */
export const commandText = (items: StepColumns) =>
  sql<
    string | null
  >`CASE 'text' WHEN json_type(${items.detail}, '$.input.command') THEN json_extract(${items.detail}, '$.input.command')
    WHEN json_type(${items.detail}, '$.input.CommandLine') THEN json_extract(${items.detail}, '$.input.CommandLine') END`;

// Match the replica's partial index exactly. Binding the LIKE pattern as a parameter causes a full scan.
export const mentionsGit = (items: StepColumns & { kind: AnySQLiteColumn }) =>
  sql`${items.kind} = 'tool_call' AND ${commandText(items)} LIKE '%git%'`;

/** Keep the original retention rule even when only the summary or description suggested a commit. */
export const legacyCommandText = (items: StepColumns) =>
  sql<string | null>`CASE WHEN ${commandText(items)} IS NOT NULL
    THEN coalesce(json_extract(${items.data}, '$.summary'), '') || ' ' || json_extract(${items.detail}, '$.input') END`;

export interface StepClearingOptions {
  db: SessionsDb;
  /** The rows to clear: the device's own or the server's replica. */
  tables: ReadTables;
  /** The store's own values, by key (as_meta, as_replica_meta). */
  meta: SQLiteTable;
  log: SessionsLog;
  /** Smaller batches, for the tests; two sessions at least, as the one it is at is one of them. */
  batch?: typeof BATCH;
}

/**
 * Clears one small batch of the steps whose session ended `days` days ago or more, the session that ended first
 * going first; 0 days: none ever. True while there may be more, or while the first day is not over: call it again.
 */
export function createStepClearing(options: StepClearingOptions): (now: Date, days: number) => boolean {
  const { db, tables: t, meta, log, batch = BATCH } = options;
  const names = Object.values(getTableColumns(t.items)).map((column) => column.name);
  const kept = names.filter((name) => name !== 'detail');
  const columns = (list: string[]) =>
    sql.join(
      list.map((name) => sql`${t.items}.${sql.identifier(name)}`),
      sql`, `,
    );
  const into = sql.join(
    names.map((name) => sql.identifier(name)),
    sql`, `,
  );
  /** What went since the clearing last came to its end. */
  let done = { sessions: new Set<string>(), steps: 0, bytes: 0 };

  const read = (key: string) => db.get<{ value: string }>(sql`SELECT value FROM ${meta} WHERE key = ${key}`)?.value;
  const write = (tx: Tx, key: string, value: string) =>
    tx.run(sql`INSERT INTO ${meta} (key, value) VALUES (${key}, ${value})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`);

  /** The next sessions to clear, the one it is at first. */
  const due = (cursor: Cursor | undefined, before: string) =>
    db.all<{ id: string; endedAt: string }>(sql`SELECT id, ended_at AS endedAt FROM ${t.sessions}
      WHERE status = 'ended' AND ended_at <= ${before}
        AND ${cursor ? sql`(ended_at, id) >= (${cursor.endedAt}, ${cursor.sessionId})` : sql`1`}
      ORDER BY ended_at, id LIMIT ${batch.sessions}`);

  /** The session's next steps, without their detail: its size, and the commands it holds. */
  const stepsOf = (sessionId: string, after: number, steps: number, bytes: number) =>
    db.all<Record<string, string | number | null> & { id: number; bytes: number; full: number }>(sql`
      WITH batch AS (
        SELECT id, coalesce(octet_length(detail), 0) AS bytes FROM ${t.items}
        WHERE session_id = ${sessionId} AND kind = 'tool_call' AND id > ${after} ORDER BY id LIMIT ${steps}
      ), sized AS (SELECT id, bytes, sum(bytes) OVER (ORDER BY id) - bytes AS prior FROM batch)
      SELECT ${columns(kept)}, sized.bytes, coalesce(${t.items.detail} <> ${CLEARED}, 0) AS full,
        ${commandText(t.items)} AS command, ${legacyCommandText(t.items)} AS text
      FROM sized JOIN ${t.items} ON ${t.items.sessionId} = ${sessionId} AND ${t.items.id} = sized.id
      WHERE sized.prior < ${bytes} ORDER BY sized.id`);

  /**
   * Each row is deleted and written again: one shortened in place keeps the pages it had, half empty. Nothing else of
   * it changes, updated_at above all: the work report takes it for the end of the command.
   */
  const clear = (tx: Tx, sessionId: string, rows: ReturnType<typeof stepsOf>) => {
    if (!rows.length) return;
    const ids = sql.join(
      rows.map((row) => sql`${row.id}`),
      sql`, `,
    );
    tx.run(sql`DELETE FROM ${t.items} WHERE session_id = ${sessionId} AND id IN (${ids})`);
    for (const row of rows) {
      const values = names.map((name) => sql`${name === 'detail' ? CLEARED : row[name]}`);
      tx.run(sql`INSERT INTO ${t.items} (${into}) VALUES (${sql.join(values, sql`, `)})`);
      done.steps++;
      done.bytes += row.bytes;
    }
    done.sessions.add(sessionId);
  };

  const finish = (): false => {
    const { sessions, steps, bytes } = done;
    if (steps) log.info('cleared the input and output of old steps', { sessions: sessions.size, steps, bytes });
    done = { sessions: new Set(), steps: 0, bytes: 0 };
    return false;
  };

  return (now, days) => {
    const from = read(FROM);
    if (from === undefined) write(db, FROM, now.toISOString());
    if (days <= 0) return finish();
    if (from === undefined || now.getTime() - Date.parse(from) < DAY_MS) return true;
    const saved = read(CURSOR);
    let cursor: Cursor | undefined = saved ? JSON.parse(saved) : undefined;
    const sessions = due(cursor, new Date(Math.max(0, now.getTime() - days * DAY_MS)).toISOString());
    let steps = 0;
    let bytes = 0;
    db.transaction((tx) => {
      for (const { id: sessionId, endedAt } of sessions) {
        const after = cursor?.sessionId === sessionId && cursor.endedAt === endedAt ? cursor.itemId : 0;
        const rows = stepsOf(sessionId, after, batch.steps - steps, batch.bytes - bytes);
        clear(
          tx,
          sessionId,
          rows.filter(
            (row) => row.full && !makesCommit(String(row.command ?? '')) && !makesCommit(String(row.text ?? '')),
          ),
        );
        cursor = { endedAt, sessionId, itemId: rows.at(-1)?.id ?? after };
        steps += rows.length;
        bytes += rows.reduce((sum, row) => sum + row.bytes, 0);
        if (steps >= batch.steps || bytes >= batch.bytes) break;
      }
      if (cursor) write(tx, CURSOR, JSON.stringify(cursor));
    });
    const more = steps >= batch.steps || bytes >= batch.bytes || sessions.length === batch.sessions;
    return more || finish();
  };
}
