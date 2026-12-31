// Changing what a Question is labelled. A change never rewrites: it copies the batch's newest label set, with the one
// Question as the user now has it, into a new set. A run keeps the set it was judged by, so its conclusion stays; the
// numbers as the labels stand now are counted next to it.
import type { Database } from 'bun:sqlite';
import * as read from '../db/read.ts';
import { insert, sha256 } from '../db/write.ts';
import { KINDS } from './kinds.ts';

interface LabelSet {
  id: string;
  by: string;
  based_on: string | null;
  created_at: string;
}

const setById = (db: Database, id: string) =>
  db.query('SELECT id, "by", based_on, created_at FROM label_sets WHERE id = ?').get(id) as LabelSet | null;

/** The newest label set of a batch, the labels as they stand now. */
export function currentSet(db: Database, batch: string): string | null {
  const row = db
    .query('SELECT id FROM label_sets WHERE batch = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get(batch) as { id: string } | null;
  return row?.id ?? null;
}

const rowsOf = (db: Database, set: string, key: string) =>
  db.query('SELECT kind, why FROM labels WHERE label_set = ? AND key = ? ORDER BY kind').all(set, key) as {
    kind: string;
    why: string | null;
  }[];

export interface Labelled {
  kinds: string[];
  /** null: no reason was recorded. */
  why: string | null;
  /** Who labelled it so: codex, opus or user. null: no label set. */
  by: string | null;
  at: string | null;
}

/** How one Question is labelled in a set, and who first labelled it so. */
export function labelOf(db: Database, set: string | null, key: string): Labelled {
  if (!set) return { kinds: [], why: null, by: null, at: null };
  const rows = rowsOf(db, set, key);
  const same = JSON.stringify(rows);
  let at = setById(db, set)!;
  // A copy says nothing about who labelled a Question it did not change.
  while (at.based_on && JSON.stringify(rowsOf(db, at.based_on, key)) === same) at = setById(db, at.based_on)!;
  return {
    kinds: rows.map((r) => r.kind).filter((k) => k !== read.NO_LABEL),
    why: rows.find((r) => r.why)?.why ?? null,
    by: at.by,
    at: at.by === 'user' ? at.created_at : null,
  };
}

/** The set that says how a Question of this batch is labelled now: for a list of must-pass ones, the Question's own. */
export function setNow(db: Database, batch: string, key: string): string | null {
  const at = batch.startsWith(read.MUST_PREFIX) ? read.homeBatch(db, key) : batch;
  return at && currentSet(db, at);
}

/** The labels of these Questions of a batch as they stand now. */
export function labelsNow(db: Database, batch: string, keys: readonly string[]): Map<string, string[]> {
  const sets = new Map<string | null, Map<string, string[]>>();
  const out = new Map<string, string[]>();
  for (const key of keys) {
    const set = setNow(db, batch, key);
    if (!sets.has(set)) sets.set(set, read.labelsOf(db, set));
    const kinds = sets.get(set)!.get(key);
    if (kinds) out.set(key, kinds);
  }
  return out;
}

export interface Change {
  key: string;
  batch: string;
  kinds: string[];
  why: string;
}

export function relabel(db: Database, change: Change, now = new Date()): string {
  const { key, batch, why } = change;
  const kinds = [...new Set(change.kinds)].sort();
  if (!why.trim()) throw new read.BadRequest('写一句为什么这样标');
  if (batch.startsWith(read.MUST_PREFIX)) throw new read.BadRequest('必过题的标注跟着题目原来那批改');
  if (kinds.some((k) => !(KINDS as readonly string[]).includes(k))) throw new read.BadRequest('没有这种标注');
  if (read.hiddenKey(db, key)) throw new read.NotFound('这批还没考，只给道数');
  if (!db.query('SELECT 1 FROM batch_items WHERE batch = ? AND key = ?').get(batch, key))
    throw new read.NotFound(`这批题里没有 ${key}`);
  return db.transaction(() => {
    const base = currentSet(db, batch);
    if (String(labelOf(db, base, key).kinds) === String(kinds)) throw new read.BadRequest('标注没有变');
    const kept = base
      ? (db.query('SELECT key, kind, why FROM labels WHERE label_set = ? AND key != ?').all(base, key) as {
          key: string;
          kind: string;
          why: string | null;
        }[])
      : [];
    const labels = [...kept, ...(kinds.length ? kinds : [read.NO_LABEL]).map((kind) => ({ key, kind, why }))];
    const count = db.query('SELECT count(*) AS n FROM label_sets WHERE batch = ?').get(batch) as { n: number };
    const id = `labels-${batch}-${count.n + 1}`;
    const sha = sha256(
      labels
        .map((l) => `${l.key} ${l.kind}`)
        .sort()
        .join('\n'),
    );
    insert(db, 'label_sets', { id, batch, sha, by: 'user', based_on: base, created_at: now.toISOString() });
    for (const l of labels) insert(db, 'labels', { label_set: id, ...l });
    return id;
  })();
}
