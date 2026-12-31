import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { createHash } from 'node:crypto';

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The fingerprint of one call, as every run since the first has kept it. */
export const inputSha = (system: string, input: string) => sha256(system + '\n' + input);

type Value = string | number | boolean | null | undefined | object;

/** Inserts one row; objects and arrays go in as JSON. */
export function insert(db: Database, table: string, row: Record<string, Value>, ignore = false): void {
  const names = Object.keys(row);
  const values = names.map((name): SQLQueryBindings => {
    const v = row[name];
    if (v === undefined || v === null) return null;
    if (typeof v === 'object') return JSON.stringify(v);
    return typeof v === 'boolean' ? Number(v) : v;
  });
  const columns = names.map((n) => `"${n}"`).join(', ');
  const marks = names.map(() => '?').join(', ');
  db.query(`INSERT ${ignore ? 'OR IGNORE ' : ''}INTO ${table} (${columns}) VALUES (${marks})`).run(...values);
}
