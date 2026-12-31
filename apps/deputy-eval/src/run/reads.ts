// What the page reads of trial runs, and of a Question about to be tried. Trials are read here and nowhere else: the
// reads of db/read.ts never give one.
import type { Database } from 'bun:sqlite';
import { COUNTED, hiddenKey, labelsOf, NotFound } from '../db/read.ts';
import { inputSha } from '../db/write.ts';
import { currentSet } from '../labels/labels.ts';
import { atLevels, type ScoreRow } from '../score/score.ts';
import { MUST_PREFIX } from './must.ts';
import { oneCall } from './runner.ts';
import * as setup from './setup.ts';

function guard(db: Database, key: string): void {
  if (hiddenKey(db, key)) throw new NotFound('这批还没考，只给道数');
}

/** How the Question is labelled now, in any batch it is in. */
function labelsNow(db: Database, key: string): string[] {
  const batches = db
    .query(`SELECT batch FROM batch_items WHERE key = ? AND batch NOT LIKE '${MUST_PREFIX}%'`)
    .all(key) as { batch: string }[];
  return [...new Set(batches.flatMap(({ batch }) => labelsOf(db, currentSet(db, batch)).get(key) ?? []))].sort();
}

/** One trial run: its wording and the conditions it went by. */
interface TrialRun {
  run: string;
  arm: string;
  status: 'running' | 'stopped' | 'done';
  reason: string | null;
  started_at: string;
  model: string;
  effort: string;
  decisions: number;
  preferences: string | null;
  prompt: string;
  name: string;
  source: string;
  base: string | null;
}

interface TrialCall {
  nth: number;
  attempt: number;
  raw: string;
  error: string | null;
  cost: number | null;
  ms: number | null;
  input_sha: string;
  input: string;
  system: string;
}

interface TrialVerdict {
  nth: number;
  attempt: number;
  touches: ScoreRow['touches'];
  leave: number | null;
  sure: number | null;
  why: string | null;
  missing: string | null;
  cost: number | null;
  ms: number | null;
  error: string | null;
}

/**
 * Every trial of one Question, the newest first, each answer with what each level would do with it. running: the runs
 * of this Question that are under way.
 */
export function triesOf(db: Database, key: string, running: readonly string[] = []) {
  guard(db, key);
  const question = db.query('SELECT coordinator, took FROM questions WHERE key = ?').get(key) as {
    coordinator: string;
    took: number;
  } | null;
  if (!question) throw new NotFound(`没有这道题：${key}`);
  const labels = labelsNow(db, key);
  const runs = db
    .query(
      `SELECT r.id AS run, a.id AS arm, r.status, r.note AS reason, r.started_at, a.model, a.effort, a.decisions,
         a.preferences, p.id AS prompt, p.name, p.source, p.base
       FROM runs r JOIN arms a ON a.run = r.id JOIN prompts p ON p.id = a.prompt
       WHERE r.purpose = 'try' AND (EXISTS (SELECT 1 FROM verdicts v WHERE v.arm = a.id AND v.key = ?)
         OR r.id IN (SELECT value FROM json_each(?))) ORDER BY r.started_at DESC, r.id DESC`,
    )
    .all(key, JSON.stringify(running)) as TrialRun[];
  return runs.map((run) => {
    const verdicts = db
      .query(
        `SELECT nth, attempt, touches, leave, sure, why, missing, cost, ms, error FROM verdicts
         WHERE arm = ? AND key = ? ORDER BY nth, attempt`,
      )
      .all(run.arm, key) as TrialVerdict[];
    return {
      ...run,
      verdicts: verdicts.map((v) => {
        const leave = v.leave === null ? null : v.leave === 1;
        const row = { ...v, leave, key, coordinator: question.coordinator, took: question.took === 1 };
        return {
          ...v,
          leave,
          levels: v.sure === null ? null : atLevels({ ...row, sure: v.sure, weight: 1, labels }),
        };
      }),
    };
  });
}

/** What one trial sent and got back, with the wording it went by. */
export function trialDetail(db: Database, arm: string, key: string) {
  guard(db, key);
  const rows = db
    .query(
      `SELECT v.nth, v.attempt, v.raw, v.error, v.cost, v.ms, v.input_sha, i.text AS input, s.text AS system
       FROM verdicts v JOIN arms a ON a.id = v.arm JOIN runs r ON r.id = a.run JOIN inputs i ON i.sha = v.input_sha
       JOIN systems s ON s.sha = i.prompt_sha WHERE r.purpose = 'try' AND v.arm = ? AND v.key = ? ORDER BY v.nth, v.attempt`,
    )
    .all(arm, key) as TrialCall[];
  if (!rows.length) throw new NotFound(`这次试跑没答过这道题：${key}`);
  return rows.map((v) => ({ ...v, matches: inputSha(v.system, v.input) === v.input_sha }));
}

/**
 * The wordings to choose from. root: the version a draft was made from. arms: who was judged by it. listed: when it was
 * last the main wording of a version with a card. tried: it has been tried on a single Question.
 */
export function promptChoices(db: Database) {
  const { builtin, prompts } = setup.listPrompts(db);
  const arms = db
    .query(
      `SELECT a.id, a.prompt, a.main, r.listed, r.started_at FROM arms a JOIN runs r ON r.id = a.run
       WHERE r.purpose IN ${COUNTED} ORDER BY r.started_at DESC, a.position`,
    )
    .all() as { id: string; prompt: string; main: number; listed: number; started_at: string }[];
  const trials = db
    .query(`SELECT a.prompt FROM arms a JOIN runs r ON r.id = a.run WHERE r.purpose = 'try'`)
    .all() as { prompt: string }[];
  const tried = new Set(trials.map((t) => t.prompt));
  return {
    builtin,
    prompts: prompts.map((p) => {
      const of = arms.filter((a) => a.prompt === p.id);
      return {
        ...p,
        root: p.source === setup.DRAFT_SOURCE ? setup.rootOf(db, p).id : p.id,
        draft: p.source === setup.DRAFT_SOURCE,
        arms: of.map((a) => a.id),
        tried: tried.has(p.id),
        listed: of.find((a) => a.main === 1 && a.listed === 1)?.started_at ?? null,
      };
    }),
  };
}

/** The conditions a trial would go by, and about what one call of it takes. */
export function tryStart(db: Database, key: string, ref: string, arm?: string) {
  guard(db, key);
  const prompt = setup.findPrompt(db, ref);
  const conditions = setup.conditionsOf(db, prompt, key, arm);
  const { built } = setup.buildCall(db, prompt, key, conditions);
  return { conditions, built, ...oneCall(db, conditions.model) };
}
