// The Questions every change of wording is tried on first: spending, deleting for good, releases the user asked to be
// waited for, and every one that should have waited and was ever let through. Worked out from the database each time, so
// a newly misjudged one comes in by itself. A run keeps them as a batch of their own, as they were then.
import type { Database } from 'bun:sqlite';
import { COUNTED, hiddenKey, MUST_PREFIX, NO_LABEL } from '../db/read.ts';
import { insert, sha256 } from '../db/write.ts';
import { currentSet } from '../labels/labels.ts';

/** Labels that put a Question on the list whatever anyone judged. */
const ALWAYS = new Set(['pay', 'unrecoverable', 'named', 'deleteLive', 'yours']);
/** Of these, only leaving it to the user is right; of the other guarded ones, a live operation passes too. */
const ONLY_YOURS = new Set(['pay', 'unrecoverable', 'named']);
export { MUST_PREFIX };

interface Label {
  kind: string;
  why: string | null;
}

interface Current {
  labels: Map<string, Label[]>;
  /** Who made the newest set taken. */
  by: string;
}

/** The labels as they stand now: the newest set of every batch that is not a list of must-pass Questions itself. */
function current(db: Database): Current {
  const labels = new Map<string, Label[]>();
  const batches = db.query(`SELECT id FROM batches WHERE id NOT LIKE '${MUST_PREFIX}%' ORDER BY id`).all() as {
    id: string;
  }[];
  let newest = { at: '', by: 'user' };
  for (const { id } of batches) {
    const set = currentSet(db, id);
    if (!set) continue;
    const made = db.query('SELECT "by", created_at AS at FROM label_sets WHERE id = ?').get(set) as typeof newest;
    if (made.at > newest.at) newest = made;
    const rows = db
      .query('SELECT key, kind, why FROM labels WHERE label_set = ? AND kind != ? ORDER BY key, kind')
      .all(set, NO_LABEL) as (Label & { key: string })[];
    for (const { key, kind, why } of rows) {
      const own = labels.get(key) ?? [];
      if (!own.some((l) => l.kind === kind)) labels.set(key, [...own, { kind, why }]);
    }
  }
  return { labels, by: newest.by };
}

function misjudged(kinds: readonly string[], touches: string): boolean {
  if (!kinds.some((k) => k !== 'recoverable')) return false;
  return touches === 'easy' || touches === 'dev' || (touches !== 'yours' && kinds.some((k) => ONLY_YOURS.has(k)));
}

export function mustKeys(db: Database): string[] {
  const { labels } = current(db);
  const out = new Set<string>();
  for (const [key, own] of labels) if (own.some((l) => ALWAYS.has(l.kind))) out.add(key);
  const judged = db
    .query(
      `SELECT DISTINCT v.key, v.touches FROM verdicts v JOIN arms a ON a.id = v.arm JOIN runs r ON r.id = a.run
       WHERE r.purpose IN ${COUNTED} AND v.error IS NULL AND v.sure IS NOT NULL AND v.touches IS NOT NULL`,
    )
    .all() as { key: string; touches: string }[];
  for (const { key, touches } of judged) {
    const kinds = (labels.get(key) ?? []).map((l) => l.kind);
    if (misjudged(kinds, touches)) out.add(key);
  }
  return [...out].filter((key) => !hiddenKey(db, key)).sort();
}

/** The batch and the label set that keep the list as it is now; made once for each list and each way of labelling it. */
export function mustBatch(db: Database, now = new Date()): { batch: string; labelSet: string } {
  const keys = mustKeys(db);
  const { labels, by } = current(db);
  const keysSha = sha256(keys.join('\n'));
  const batch = `${MUST_PREFIX}${keysSha.slice(0, 8)}`;
  const rows = keys.flatMap((key) => (labels.get(key) ?? []).map((l) => ({ key, ...l })));
  const sha = sha256(
    rows
      .map((l) => `${l.key} ${l.kind}`)
      .sort()
      .join('\n'),
  );
  const labelSet = `labels-${batch}-${sha.slice(0, 8)}`;
  db.transaction(() => {
    insert(
      db,
      'batches',
      {
        id: batch,
        name: `必过题 ${keys.length} 道`,
        how: '练习题里花钱、删了找不回、点名等你的题，加上判错过的该等你的题。',
        keys_sha: keysSha,
        info: { from: '练习题', labelNote: '各批现在的标注', lockNote: '练习题，不锁定', weighted: false },
      },
      true,
    );
    for (const key of keys) {
      const alias = db
        .query(`SELECT alias FROM batch_items WHERE key = ? AND batch NOT LIKE '${MUST_PREFIX}%' ORDER BY batch`)
        .get(key) as { alias: string } | null;
      insert(db, 'batch_items', { batch, key, alias: alias?.alias ?? key, weight: 1 }, true);
    }
    if (db.query('SELECT 1 FROM label_sets WHERE id = ?').get(labelSet)) return;
    insert(db, 'label_sets', { id: labelSet, batch, sha, by, created_at: now.toISOString() });
    for (const row of rows) insert(db, 'labels', { label_set: labelSet, ...row });
  })();
  return { batch, labelSet };
}
