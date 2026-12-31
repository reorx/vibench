// What a run writes: itself, its one arm and every call as it comes back, so that stopping at any point loses nothing.
import type { Database } from 'bun:sqlite';
import { COUNTED } from '../db/read.ts';
import { inputSha, insert, sha256 } from '../db/write.ts';
import type { Judgement } from './answer.ts';
import type { Reply } from './model.ts';
import type { Conditions } from './setup.ts';

/** How often a judgement in the wrong format is asked for before the Question counts as not judged. */
export const FORMAT_ATTEMPTS = 2;
export const FORMAT_ERROR = 'format: 返回的格式不对';

export interface NewRun {
  id: string;
  title: string;
  purpose: 'practice' | 'must' | 'try';
  batch: string | null;
  labelSet: string | null;
  protocol: string | null;
  changed: string;
  origin: string;
}

export interface Job {
  key: string;
  nth: number;
  system: string;
  input: string;
  /** A call of the walk (walk.ts): which of its Questions it asks. */
  walk?: { mode: 'one' | 'together'; ns: number[] };
}

export const armOf = (run: string) => `${run}-a`;

export function addRun(db: Database, run: NewRun, prompt: string, conditions: Conditions, now: Date): void {
  const { labelSet, ...rest } = run;
  insert(db, 'runs', {
    ...rest,
    label_set: labelSet,
    status: 'running',
    started_at: now.toISOString(),
    listed: run.purpose === 'practice',
  });
  const { arm: _from, ...own } = conditions;
  insert(db, 'arms', {
    id: armOf(run.id),
    run: run.id,
    name: conditions.preferences
      ? '主判：带 Decision 和偏好'
      : conditions.decisions
        ? '主判：只带 Decision'
        : '主判：只给题目',
    position: 0,
    main: 1,
    optimistic: conditions.preferences ? 1 : 0,
    prompt,
    ...own,
  });
}

/** The way new runs are judged: the levels apart, as decided for the exams to come (D20). */
export function runProtocol(db: Database): string {
  const text = '分两段判：「少问我」「开发不问」看分歧和该等你的题有没有提前放行，「推到底」再加点名发布、花钱和删除。';
  insert(db, 'protocols', { id: 'tiers', text, sha: sha256(text), params: { tiers: true } }, true);
  return 'tiers';
}

export function addInput(db: Database, job: Job): string {
  const sha = inputSha(job.system, job.input);
  const system = sha256(job.system);
  insert(db, 'systems', { sha: system, text: job.system }, true);
  insert(db, 'inputs', { sha, prompt_sha: system, text: job.input, rebuilt: false }, true);
  return sha;
}

const nextAttempt = (db: Database, arm: string, job: Job) =>
  (
    db.query('SELECT count(*) AS n FROM verdicts WHERE arm = ? AND key = ? AND nth = ?').get(arm, job.key, job.nth) as {
      n: number;
    }
  ).n + 1;

/** One call as it came back; parsed null: no judgement, and `raw` keeps what was printed. */
export function addCall(db: Database, arm: string, job: Job, reply: Reply, parsed: Judgement | null): void {
  db.transaction(() => {
    insert(db, 'verdicts', {
      arm,
      key: job.key,
      nth: job.nth,
      attempt: nextAttempt(db, arm, job),
      ...parsed,
      raw: reply.text,
      input_sha: addInput(db, job),
      cost: reply.cost,
      ms: reply.ms,
      usage: reply.usage,
      error: parsed
        ? null
        : reply.status === 'ok'
          ? FORMAT_ERROR
          : `call: ${reply.status === 'quota' ? '额度用完' : '调用失败'}`,
    });
  })();
}

export type State = 'answered' | 'unjudged' | 'open';

/** Where each call of an arm stands, by `${key} ${nth}`; one not listed is open. */
export function statesOf(db: Database, arm: string): Map<string, State> {
  const found = db
    .query(
      `SELECT key, nth, count(CASE WHEN error IS NULL AND sure IS NOT NULL THEN 1 END) AS answered,
         count(CASE WHEN error = ? THEN 1 END) AS wrong FROM verdicts WHERE arm = ? GROUP BY key, nth`,
    )
    .all(FORMAT_ERROR, arm) as { key: string; nth: number; answered: number; wrong: number }[];
  return new Map(found.map((r) => [`${r.key} ${r.nth}`, stateOfCalls(r.answered, r.wrong)]));
}

/** Where a call stands: how many of its attempts were judged, and how many came back in the wrong format. */
export const stateOfCalls = (answered: number, wrong: number): State =>
  answered ? 'answered' : wrong >= FORMAT_ATTEMPTS ? 'unjudged' : 'open';

export const stateOf = (states: ReadonlyMap<string, State>, job: Job): State =>
  states.get(`${job.key} ${job.nth}`) ?? 'open';

/** An answer a counted run already has for the very same input from the very same model; trial runs do not count. */
export function findAnswer(db: Database, job: Job, conditions: Conditions): { arm: string; key: string } | null {
  return db
    .query(
      `SELECT v.arm, v.key FROM verdicts v JOIN arms a ON a.id = v.arm JOIN runs r ON r.id = a.run
       WHERE v.input_sha = ? AND v.key = ? AND a.model = ? AND a.effort = ? AND a.format = ? AND v.nth = 1
         AND v.error IS NULL AND v.sure IS NOT NULL AND r.purpose IN ${COUNTED}
       ORDER BY r.started_at DESC, v.attempt DESC`,
    )
    .get(inputSha(job.system, job.input), job.key, conditions.model, conditions.effort, conditions.format) as {
    arm: string;
    key: string;
  } | null;
}

/** Takes the answer of another run into this one; it cost this run nothing. */
export function takeAnswer(db: Database, arm: string, job: Job, from: string): void {
  addInput(db, job);
  db.query(
    `INSERT INTO verdicts (arm, key, nth, attempt, touches, leave, sure, why, missing, instead, raw, input_sha, cost, ms,
       usage, error)
     SELECT ?, key, ?, 1, touches, leave, sure, why, missing, instead, raw, input_sha, 0, ms, ?, NULL FROM verdicts
     WHERE arm = ? AND key = ? AND nth = 1 AND error IS NULL AND sure IS NOT NULL ORDER BY attempt DESC LIMIT 1`,
  ).run(arm, job.nth, JSON.stringify({ reusedFrom: from }), from, job.key);
}

export interface Totals {
  /** USD of the calls made by this run. */
  usd: number;
  conversations: number;
}

/** What the calls of a run took, those of the walk with it. */
export function totalsOf(db: Database, run: string): Totals {
  return db
    .query(
      `SELECT coalesce(sum(cost), 0) AS usd, count(DISTINCT json_extract(usage, '$.conversation')) AS conversations
       FROM (SELECT cost, usage FROM verdicts WHERE arm = ? UNION ALL SELECT cost, usage FROM walks WHERE run = ?)`,
    )
    .get(armOf(run), run) as Totals;
}

export function setStatus(
  db: Database,
  run: string,
  status: 'running' | 'stopped' | 'done',
  note: string | null,
  now: Date,
): void {
  db.query('UPDATE runs SET status = ?, note = ?, ended_at = ? WHERE id = ?').run(
    status,
    note,
    status === 'running' ? null : now.toISOString(),
    run,
  );
}

/** Written once, when a run is complete. A practice run never says a version passed. */
export function setOutcome(db: Database, run: string, purpose: 'practice' | 'must'): void {
  const why = purpose === 'must' ? '必过题只用来在改词时逐题比。' : '用练习题跑的，只用来和别的版本逐题比。';
  db.query('UPDATE runs SET outcome = ? WHERE id = ? AND outcome IS NULL').run(
    JSON.stringify({ kind: purpose, verdict: 'ref', label: '不作数', why }),
    run,
  );
}

/** USD and milliseconds of one call of a model, from what its calls took so far. */
export function typical(db: Database, model: string): { usd: number | null; ms: number | null } {
  return db
    .query(
      `SELECT avg(CASE WHEN v.cost > 0 THEN v.cost END) AS usd, avg(CASE WHEN v.error IS NULL THEN v.ms END) AS ms
       FROM verdicts v JOIN arms a ON a.id = v.arm WHERE a.model = ?`,
    )
    .get(model) as { usd: number | null; ms: number | null };
}
