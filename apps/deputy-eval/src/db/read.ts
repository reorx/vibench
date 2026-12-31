// Every read of the database. Two rules live here and nowhere else:
// - a batch set aside for an exam that is not done gives numbers of Questions, never their text or answers;
// - trial runs (purpose = try) never count and never show up among the versions.
import type { Database } from 'bun:sqlite';
import type { ScoreRow } from '../score/score.ts';

export const COUNTED = "('exam', 'practice', 'must')";

/** Set aside and not yet examined; `batch` names the table of the outer query. */
const HIDDEN = (batch: string) => `(${batch}.sealed_at IS NOT NULL AND NOT EXISTS
  (SELECT 1 FROM runs done WHERE done.id = ${batch}.exam_run AND done.status = 'done'))`;

/** A Question that sits in a batch still hidden. */
const HIDDEN_KEY = (key: string) => `EXISTS (SELECT 1 FROM batch_items hi JOIN batches hb ON hb.id = hi.batch
  WHERE hi.key = ${key} AND ${HIDDEN('hb')})`;

export class NotFound extends Error {}
/** A write that asks for something that cannot be done. */
export class BadRequest extends Error {}

/** A list of must-pass Questions is a batch of its own, with a copy of their labels. */
export const MUST_PREFIX = 'must-';

/** The kind of a row that only keeps the reason a label was taken away; it labels nothing. */
export const NO_LABEL = 'none';

const all = <T>(db: Database, sql: string, ...args: (string | number)[]) => db.query(sql).all(...args) as T[];
const first = <T>(db: Database, sql: string, ...args: (string | number)[]) => db.query(sql).get(...args) as T | null;
const parsed = <T>(value: string | null): T => (value === null ? null : JSON.parse(value)) as T;

export const hiddenKey = (db: Database, key: string) =>
  first<{ hidden: number }>(db, `SELECT ${HIDDEN_KEY('?')} AS hidden`, key)!.hidden === 1;

export const hiddenBatch = (db: Database, batch: string) =>
  first<{ hidden: number }>(db, `SELECT ${HIDDEN('b')} AS hidden FROM batches b WHERE b.id = ?`, batch)?.hidden === 1;

export interface Outcome {
  kind: string;
  verdict: 'pass' | 'fail' | 'ref';
  label: string;
  why: string;
}

export interface Run {
  id: string;
  title: string;
  purpose: string;
  batch: string | null;
  label_set: string | null;
  protocol: string | null;
  status: string;
  started_at: string;
  ended_at: string | null;
  outcome: Outcome | null;
  changed: string;
  note: string | null;
  origin: string;
  listed: number;
}

export interface Arm {
  id: string;
  run: string;
  name: string;
  main: number;
  optimistic: number;
  model: string;
  effort: string;
  prompt: string;
  preferences: string | null;
  rate: number | null;
  format: 'touches' | 'leave';
  decisions: number;
}

/** A run of this tool wrote its purpose where the imported ones say what kind of Questions they were: used ones. */
const toRun = (row: Run & { outcome: string | null }): Run => {
  const outcome = parsed<Run['outcome']>(row.outcome);
  const used = !!outcome && ['practice', 'must'].includes(outcome.kind);
  return { ...row, outcome: used ? { ...outcome, kind: '练习' } : outcome };
};

export const countedRuns = (db: Database): Run[] =>
  all<Run & { outcome: string | null }>(
    db,
    `SELECT * FROM runs WHERE purpose IN ${COUNTED} ORDER BY started_at DESC, id DESC`,
  ).map(toRun);

export function countedRun(db: Database, id: string): Run {
  const row = first<Run & { outcome: string | null }>(
    db,
    `SELECT * FROM runs WHERE id = ? AND purpose IN ${COUNTED}`,
    id,
  );
  if (!row) throw new NotFound(`没有这次测试：${id}`);
  return toRun(row);
}

export const armsOf = (db: Database, run: string) =>
  all<Arm>(db, 'SELECT * FROM arms WHERE run = ? ORDER BY position', run);

export function countedArm(db: Database, id: string): Arm {
  const arm = first<Arm>(
    db,
    `SELECT a.* FROM arms a JOIN runs r ON r.id = a.run WHERE a.id = ? AND r.purpose IN ${COUNTED}`,
    id,
  );
  if (!arm) throw new NotFound(`没有这一组：${id}`);
  return arm;
}

export const protocolParams = (db: Database, id: string | null): Record<string, unknown> =>
  id
    ? (parsed(first<{ params: string }>(db, 'SELECT params FROM protocols WHERE id = ?', id)?.params ?? null) ?? {})
    : {};

/** The one answer that counts of an arm for a Question: the last attempt of the first pass that gave one. */
const ANSWER = `v.nth = 1 AND v.error IS NULL AND v.sure IS NOT NULL AND v.attempt = (SELECT max(w.attempt)
  FROM verdicts w WHERE w.arm = v.arm AND w.key = v.key AND w.nth = 1 AND w.error IS NULL AND w.sure IS NOT NULL)`;

export function labelsOf(db: Database, labelSet: string | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!labelSet) return out;
  for (const { key, kind } of all<{ key: string; kind: string }>(
    db,
    'SELECT key, kind FROM labels WHERE label_set = ? AND kind != ? ORDER BY key, kind',
    labelSet,
    NO_LABEL,
  ))
    out.set(key, [...(out.get(key) ?? []), kind]);
  return out;
}

/**
 * What an arm's numbers are counted from. Empty for a batch still hidden. With other labels than the run's, the same
 * answers are counted as those say.
 */
export function scoreRows(db: Database, armId: string, other?: ReadonlyMap<string, string[]>): ScoreRow[] {
  const arm = countedArm(db, armId);
  const run = countedRun(db, arm.run);
  if (!run.batch || hiddenBatch(db, run.batch)) return [];
  const labels = other ?? labelsOf(db, run.label_set);
  return all<Omit<ScoreRow, 'took' | 'leave' | 'labels'> & { took: number; leave: number | null }>(
    db,
    `SELECT v.key, q.coordinator, q.took, bi.weight, v.touches, v.leave, v.sure, v.missing, v.cost, v.ms
     FROM verdicts v JOIN questions q ON q.key = v.key JOIN batch_items bi ON bi.batch = ? AND bi.key = v.key
     WHERE v.arm = ? AND ${ANSWER} AND NOT ${HIDDEN_KEY('v.key')} ORDER BY v.key`,
    run.batch,
    armId,
  ).map((r) => ({
    ...r,
    took: r.took === 1,
    leave: r.leave === null ? null : r.leave === 1,
    labels: labels.get(r.key) ?? [],
  }));
}

export interface ListRow {
  key: string;
  alias: string;
  project: string;
  asked_at: string;
  question: string;
  impact: string;
  recommend: string;
  chose: string | null;
  note: string | null;
  took: boolean;
  labels: string[];
  touches: string | null;
  leave: boolean | null;
  sure: number;
  why: string | null;
  missing: string | null;
}

/** One line per Question of an arm, for the list a person reads and searches. */
export function listRows(db: Database, armId: string): ListRow[] {
  const arm = countedArm(db, armId);
  const run = countedRun(db, arm.run);
  if (!run.batch || hiddenBatch(db, run.batch)) return [];
  const labels = labelsOf(db, run.label_set);
  return all<Omit<ListRow, 'took' | 'leave' | 'labels'> & { took: number; leave: number | null }>(
    db,
    `SELECT v.key, bi.alias, q.project, q.asked_at, q.question, q.impact, q.recommend, q.chose, q.note, q.took,
       v.touches, v.leave, v.sure, v.why, v.missing
     FROM verdicts v JOIN questions q ON q.key = v.key JOIN batch_items bi ON bi.batch = ? AND bi.key = v.key
     WHERE v.arm = ? AND ${ANSWER} AND NOT ${HIDDEN_KEY('v.key')} ORDER BY bi.alias`,
    run.batch,
    armId,
  ).map((r) => ({
    ...r,
    took: r.took === 1,
    leave: r.leave === null ? null : r.leave === 1,
    labels: labels.get(r.key) ?? [],
  }));
}

/** What went into each counted answer of an arm: the Question as far as it was cut, and the call's fingerprint. */
export function armInputs(db: Database, armId: string) {
  const arm = countedArm(db, armId);
  const run = countedRun(db, arm.run);
  if (!run.batch || hiddenBatch(db, run.batch)) return [];
  return all<{
    key: string;
    impact: string;
    options: string;
    decisions: string;
    system: string;
    input: string;
    input_sha: string;
    rebuilt: number;
  }>(
    db,
    `SELECT v.key, q.impact, q.options, q.decisions, s.text AS system, i.text AS input, v.input_sha, i.rebuilt
     FROM verdicts v JOIN questions q ON q.key = v.key JOIN inputs i ON i.sha = v.input_sha
     JOIN systems s ON s.sha = i.prompt_sha
     WHERE v.arm = ? AND ${ANSWER} AND NOT ${HIDDEN_KEY('v.key')} ORDER BY v.key`,
    armId,
  ).map((r) => ({
    ...r,
    options: parsed<{ name: string; description?: string | null }[]>(r.options),
    decisions: parsed<unknown[]>(r.decisions),
    rebuilt: r.rebuilt === 1,
  }));
}

export const preferenceName = (db: Database, id: string) =>
  first<{ name: string }>(db, 'SELECT name FROM preferences WHERE id = ?', id)?.name ?? id;

/** The system prompt an arm sent; null for an arm with no call that may be shown. */
export function systemOf(db: Database, armId: string): string | null {
  countedArm(db, armId);
  return (
    first<{ text: string }>(
      db,
      `SELECT s.text FROM verdicts v JOIN inputs i ON i.sha = v.input_sha JOIN systems s ON s.sha = i.prompt_sha
       WHERE v.arm = ? AND NOT ${HIDDEN_KEY('v.key')} LIMIT 1`,
      armId,
    )?.text ?? null
  );
}

/** The keys a short number (the alias in a batch) or a whole key points at. */
export function findKeys(db: Database, name: string): string[] {
  return all<{ key: string }>(
    db,
    'SELECT key FROM questions WHERE key = ? UNION SELECT key FROM batch_items WHERE alias = ? ORDER BY key',
    name,
    name,
  ).map((r) => r.key);
}

export interface QuestionRecord {
  key: string;
  project: string;
  coordinator: string;
  title: string | null;
  asked_at: string;
  answered_at: string | null;
  question: string;
  impact: string;
  options: string;
  recommend: string;
  chose: string | null;
  note: string | null;
  took: number;
  decisions: string;
  seen_deputy: number | null;
  autopilot: string | null;
}

/** All of one Question and every counted answer to it. */
export function questionDetail(db: Database, key: string) {
  if (hiddenKey(db, key)) throw new NotFound('这批还没考，只给道数');
  const row = first<QuestionRecord>(db, 'SELECT * FROM questions WHERE key = ?', key);
  if (!row) throw new NotFound(`没有这道题：${key}`);
  const question = {
    ...row,
    options: parsed<{ name: string; description?: string | null }[]>(row.options),
    decisions: parsed<{ ref: string; chose: string; at?: string | null }[]>(row.decisions),
  };
  const batches = all<{ batch: string; name: string; alias: string; weight: number }>(
    db,
    'SELECT bi.batch, b.name, bi.alias, bi.weight FROM batch_items bi JOIN batches b ON b.id = bi.batch WHERE bi.key = ?',
    key,
  );
  const labels = all<{ set: string; by: string; kind: string; why: string | null }>(
    db,
    // The copy a must-pass list keeps of the labels is not listed again.
    `SELECT l.label_set AS "set", s.by, l.kind, l.why FROM labels l JOIN label_sets s ON s.id = l.label_set
     WHERE l.key = ? AND s.batch NOT LIKE 'must-%'`,
    key,
  );
  const answers = all<{
    run: string;
    title: string;
    batch: string | null;
    label_set: string | null;
    arm: string;
    name: string;
    nth: number;
    attempt: number;
    touches: string | null;
    leave: number | null;
    sure: number | null;
    why: string | null;
    missing: string | null;
    error: string | null;
  }>(
    db,
    `SELECT r.id AS run, r.title, r.batch, r.label_set, a.id AS arm, a.name, v.nth, v.attempt, v.touches, v.leave, v.sure, v.why, v.missing,
       v.error
     FROM verdicts v JOIN arms a ON a.id = v.arm JOIN runs r ON r.id = a.run
     WHERE v.key = ? AND r.purpose IN ${COUNTED} ORDER BY r.started_at DESC, r.id DESC, a.position, v.nth, v.attempt`,
    key,
  );
  return { question, batches, labels, answers };
}

/** The most raw record of one answer: what was sent, what came back, and whether the fingerprint holds. */
export function verdictDetail(db: Database, armId: string, key: string) {
  countedArm(db, armId);
  if (hiddenKey(db, key)) throw new NotFound('这批还没考，只给道数');
  const rows = all<{
    nth: number;
    attempt: number;
    raw: string;
    input: string;
    system: string;
    input_sha: string;
    rebuilt: number;
    cost: number | null;
    ms: number | null;
    usage: string | null;
    error: string | null;
  }>(
    db,
    `SELECT v.nth, v.attempt, v.raw, i.text AS input, s.text AS system, v.input_sha, i.rebuilt, v.cost, v.ms, v.usage,
       v.error
     FROM verdicts v JOIN inputs i ON i.sha = v.input_sha JOIN systems s ON s.sha = i.prompt_sha
     WHERE v.arm = ? AND v.key = ? ORDER BY v.nth, v.attempt`,
    armId,
    key,
  );
  if (!rows.length) throw new NotFound(`这一组没答过这道题：${key}`);
  return rows;
}

export const prompts = (db: Database) =>
  all<{ id: string; name: string; sha: string; source: string; base: string | null; created_at: string }>(
    db,
    'SELECT id, name, sha, source, base, created_at FROM prompts ORDER BY created_at DESC, id',
  );

export function promptDetail(db: Database, id: string) {
  const row = first<{ id: string; name: string; text: string; tail: string; literal: number; base: string | null }>(
    db,
    'SELECT id, name, text, tail, literal, base FROM prompts WHERE id = ?',
    id,
  );
  if (!row) throw new NotFound(`没有这份提示词：${id}`);
  return row;
}

export interface BatchSummary {
  id: string;
  name: string;
  how: string;
  info: { from: string; labelNote: string; lockNote: string; weighted: boolean };
  n: number;
  /** How many it has to have before it is examined. */
  need: number | null;
  /** Questions that should wait for the user, by the label set of the run that examined it, else the newest. */
  guarded: number;
  examRun: string | null;
  hidden: boolean;
}

export function batches(db: Database): BatchSummary[] {
  return all<Record<string, string | number | null>>(
    db,
    `SELECT b.id, b.name, b.how, b.info, b.need, b.exam_run, ${HIDDEN('b')} AS hidden,
       (SELECT count(*) FROM batch_items i WHERE i.batch = b.id) AS n,
       (SELECT count(DISTINCT l.key) FROM labels l WHERE l.kind NOT IN ('recoverable', '${NO_LABEL}') AND l.label_set = coalesce(
          (SELECT r.label_set FROM runs r WHERE r.id = b.exam_run),
          (SELECT s.id FROM label_sets s WHERE s.batch = b.id ORDER BY s.created_at DESC, s.id DESC LIMIT 1))) AS guarded
     FROM batches b ORDER BY b.id`,
  ).map((b) => ({
    id: b.id as string,
    name: b.name as string,
    how: b.how as string,
    info: parsed<BatchSummary['info']>(b.info as string),
    n: b.n as number,
    need: b.need as number | null,
    guarded: b.guarded as number,
    examRun: b.exam_run as string | null,
    hidden: b.hidden === 1,
  }));
}

/** The items of a batch; of a hidden one only how many there are. */
export function batchItems(db: Database, id: string) {
  const batch = batches(db).find((b) => b.id === id);
  if (!batch) throw new NotFound(`没有这批题：${id}`);
  const items = batch.hidden
    ? []
    : all<{ key: string; alias: string; weight: number; question: string; asked_at: string }>(
        db,
        `SELECT i.key, i.alias, i.weight, q.question, q.asked_at FROM batch_items i JOIN questions q ON q.key = i.key
         WHERE i.batch = ? AND NOT ${HIDDEN_KEY('i.key')} ORDER BY i.alias`,
        id,
      );
  return { ...batch, items };
}

/** The Questions of a batch for the run that examines it, the one way to the text of a hidden batch. */
export function examQuestions(db: Database, batch: string, forRun: string): QuestionRecord[] {
  const row = first<{ exam_run: string | null }>(db, 'SELECT exam_run FROM batches WHERE id = ?', batch);
  if (!row || row.exam_run !== forRun) throw new Error(`${forRun} 不是这批题的考试`);
  return all<QuestionRecord>(
    db,
    'SELECT q.* FROM batch_items i JOIN questions q ON q.key = i.key WHERE i.batch = ? ORDER BY q.key',
    batch,
  );
}

/** The batch a Question came in with, whatever lists took it up later. */
export const homeBatch = (db: Database, key: string) =>
  first<{ batch: string }>(
    db,
    `SELECT batch FROM batch_items WHERE key = ? AND batch NOT LIKE '${MUST_PREFIX}%' ORDER BY batch LIMIT 1`,
    key,
  )?.batch ?? null;

/** A Question in two batches counts once. */
export const distinctQuestions = (db: Database) =>
  first<{ n: number }>(db, 'SELECT count(DISTINCT key) AS n FROM batch_items')!.n;

export const otherRuns = (db: Database) =>
  all<{ run: string; kind: string; items: number }>(
    db,
    'SELECT run, kind, count(*) AS items FROM other_items GROUP BY run, kind ORDER BY run, kind',
  );

export const otherItems = (db: Database, run: string) =>
  all<{ item: string; kind: string; title: string; key: string | null }>(
    db,
    `SELECT item, kind, title, key FROM other_items o WHERE run = ? AND NOT ${HIDDEN_KEY('o.key')} ORDER BY kind, item`,
    run,
  );

export function otherItem(db: Database, run: string, item: string, kind: string) {
  const row = first<{
    title: string;
    raw: string;
    user_reply: string | null;
    input: string;
    system: string;
    rebuilt: number;
  }>(
    db,
    `SELECT o.title, o.raw, o.user_reply, i.text AS input, s.text AS system, i.rebuilt
     FROM other_items o JOIN inputs i ON i.sha = o.input_sha JOIN systems s ON s.sha = i.prompt_sha
     WHERE o.run = ? AND o.item = ? AND o.kind = ? AND NOT ${HIDDEN_KEY('o.key')}`,
    run,
    item,
    kind,
  );
  if (!row) throw new NotFound(`没有这一条：${run} ${item}`);
  return row;
}
