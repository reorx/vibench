// History put into one shape, loaded into the database: every recorded call with the text it sent, checked against the
// fingerprint the run kept. What reads the old files is not part of the repository; it hands this a Bundle.
import type { Database } from 'bun:sqlite';
import { z } from 'zod';
import { inputSha, insert, sha256 } from '../db/write.ts';
import { assemble, splitPrompt, type PromptParts } from './split.ts';

const text = z.string();
const optional = z.string().nullish();

const question = z.strictObject({
  key: z.string().regex(/^[^#\s]+#Q\d+$/),
  project: text,
  coordinator: text,
  title: optional,
  askedAt: text,
  answeredAt: optional,
  question: text,
  impact: text,
  // An empty name means the reading of the old files went wrong.
  options: z.array(z.object({ name: z.string().min(1), description: optional })).min(1),
  recommend: text,
  chose: optional,
  note: optional,
  took: z.boolean(),
  decisions: z.array(z.object({ ref: text, chose: text, at: optional })),
  seenDeputy: z.boolean().nullish(),
  autopilot: optional,
});

const batch = z.strictObject({
  id: text,
  name: text,
  how: text,
  need: z.int().nullish(),
  sealedAt: optional,
  examRun: optional,
  info: z.strictObject({ from: text, labelNote: text, lockNote: text, weighted: z.boolean() }),
  items: z.array(z.strictObject({ key: text, alias: text, weight: z.number().positive() })),
});

const labelSet = z.strictObject({
  id: text,
  batch: text,
  by: z.enum(['codex', 'opus', 'user']),
  basedOn: optional,
  createdAt: text,
  labels: z.array(z.strictObject({ key: text, kind: text, why: optional })),
});

const arm = z.strictObject({
  id: text,
  name: text,
  main: z.boolean(),
  optimistic: z.boolean(),
  model: text,
  effort: text,
  preferences: optional,
  rate: z.int().nullish(),
  format: z.enum(['touches', 'leave']),
  decisions: z.boolean(),
});

const run = z.strictObject({
  id: text,
  title: text,
  purpose: z.enum(['exam', 'practice', 'must', 'try']),
  batch: optional,
  labelSet: optional,
  protocol: optional,
  status: z.enum(['running', 'stopped', 'done']),
  startedAt: text,
  endedAt: optional,
  outcome: z.strictObject({ kind: text, verdict: z.enum(['pass', 'fail', 'ref']), label: text, why: text }).nullish(),
  changed: z.string().min(1),
  note: optional,
  origin: text,
  listed: z.boolean(),
  /** The run whose prompt this one was changed from. */
  base: optional,
  promptSource: text,
  arms: z.array(arm).min(1),
});

const verdict = z.strictObject({
  arm: text,
  key: text,
  nth: z.int().positive().default(1),
  attempt: z.int().positive().default(1),
  system: text,
  input: text,
  /** The SHA-256 the run kept of what it sent; null: it kept none, the text is put together again. */
  fingerprint: z.string().length(64).nullish(),
  touches: z.enum(['easy', 'dev', 'live', 'yours']).nullish(),
  leave: z.boolean().nullish(),
  sure: z.int().min(0).max(100).nullish(),
  why: optional,
  missing: optional,
  instead: optional,
  raw: text,
  cost: z.number().nullish(),
  ms: z.int().nullish(),
  usage: z.record(z.string(), z.unknown()).nullish(),
  error: optional,
});

const otherItem = z.strictObject({
  run: text,
  item: text,
  kind: text,
  title: text,
  key: optional,
  system: text,
  input: text,
  fingerprint: z.string().length(64).nullish(),
  raw: text,
  userReply: optional,
});

export const bundleSchema = z.strictObject({
  questions: z.array(question),
  batches: z.array(batch),
  labelSets: z.array(labelSet),
  preferences: z.array(z.strictObject({ id: text, name: text, text, sourceKeys: z.array(text).nullish() })),
  protocols: z.array(z.strictObject({ id: text, text, commit: optional, params: z.record(z.string(), z.unknown()) })),
  runs: z.array(run),
  verdicts: z.array(verdict),
  otherItems: z.array(otherItem),
});
export type Bundle = z.input<typeof bundleSchema>;
type Parsed = z.output<typeof bundleSchema>;
type Run = Parsed['runs'][number];
type Arm = Run['arms'][number];

export interface ImportReport {
  questions: number;
  verdicts: number;
  otherItems: number;
  /** Calls whose text gives the fingerprint the run kept. */
  exact: number;
  /** Calls whose run kept none. */
  rebuilt: number;
  /** Prompts stored as sent, because placeholders did not give the same text back. */
  literal: string[];
  arms: { arm: string; verdicts: number; exact: number; rebuilt: number }[];
}

function assertFingerprints(data: Parsed): void {
  const wrong = [
    ...data.verdicts
      .filter((v) => v.fingerprint && inputSha(v.system, v.input) !== v.fingerprint)
      .map((v) => `${v.arm} ${v.key}`),
    ...data.otherItems
      .filter((o) => o.fingerprint && inputSha(o.system, o.input) !== o.fingerprint)
      .map((o) => `${o.run} ${o.item}`),
  ];
  if (wrong.length) throw new Error(`${wrong.length} 次拼出来的原文和指纹对不上：${wrong.slice(0, 10).join('、')}`);
}

/** The one system prompt each arm sent. */
function systemsByArm(data: Parsed): Map<string, string> {
  const out = new Map<string, string>();
  for (const v of data.verdicts) {
    const known = out.get(v.arm);
    if (known === undefined) out.set(v.arm, v.system);
    else if (known !== v.system) throw new Error(`${v.arm} 的系统提示词不止一段`);
  }
  return out;
}

const promptSha = (p: PromptParts) => sha256(`${Number(p.literal)}\n${p.text}\n${p.tail}`);

/**
 * The prompts of the runs, in order. A version is one template: cut from the arm that carried the most preferences, and
 * the others have to come out of it; an arm that does not gets a template of its own.
 */
function addPrompts(db: Database, data: Parsed, systems: Map<string, string>) {
  const preferences = new Map(data.preferences.map((p) => [p.id, p.text]));
  const told = (a: Arm) => {
    if (!a.preferences) return '';
    const found = preferences.get(a.preferences);
    if (found === undefined) throw new Error(`没有偏好 ${a.preferences}`);
    return found;
  };
  const stored = new Map<string, string>(); // sha → id
  const ofArm = new Map<string, string>();
  const ofRun = new Map<string, string>();
  const literal: string[] = [];

  const add = (id: string, name: string, parts: PromptParts, run: Run): string => {
    const sha = promptSha(parts);
    const found = stored.get(sha);
    if (found) return found;
    const base = run.base ? ofRun.get(run.base) : undefined;
    insert(db, 'prompts', { id, name, ...parts, sha, source: run.promptSource, base, created_at: run.startedAt });
    stored.set(sha, id);
    if (parts.literal) literal.push(name);
    return id;
  };

  for (const run of data.runs) {
    const arms = run.arms.filter((a) => systems.has(a.id));
    if (!arms.length) throw new Error(`${run.id} 没有任何一次记录`);
    const richest = arms.reduce((a, b) => (told(b).length > told(a).length ? b : a));
    const main = splitPrompt(systems.get(richest.id)!, richest.rate ?? null, told(richest));
    const mainId = add(`p:${run.id}`, run.title, main, run);
    for (const a of arms) {
      const system = systems.get(a.id)!;
      if (assemble(main, a.rate ?? null, told(a)) === system) ofArm.set(a.id, mainId);
      else {
        const own = splitPrompt(system, a.rate ?? null, told(a));
        ofArm.set(a.id, add(`p:${a.id}`, `${run.title} · ${a.name}`, own, run));
      }
    }
    const mainArm = arms.find((a) => a.main) ?? richest;
    ofRun.set(run.id, ofArm.get(mainArm.id)!);
  }
  return { ofArm, literal };
}

function addQuestions(db: Database, data: Parsed): void {
  for (const q of data.questions) {
    const { askedAt, answeredAt, seenDeputy, ...rest } = q;
    insert(db, 'questions', { ...rest, asked_at: askedAt, answered_at: answeredAt, seen_deputy: seenDeputy });
  }
  for (const b of data.batches) {
    const { items, sealedAt, examRun, info, ...rest } = b;
    const keys = items.map((i) => i.key).sort();
    insert(db, 'batches', {
      ...rest,
      keys_sha: sha256(keys.join('\n')),
      sealed_at: sealedAt,
      exam_run: examRun,
      info,
    });
    for (const item of items) insert(db, 'batch_items', { batch: b.id, ...item });
  }
  for (const { labels, createdAt, basedOn, ...set } of data.labelSets) {
    const sha = sha256(
      labels
        .map((l) => `${l.key} ${l.kind}`)
        .sort()
        .join('\n'),
    );
    insert(db, 'label_sets', { ...set, sha, based_on: basedOn, created_at: createdAt });
    for (const l of labels) insert(db, 'labels', { label_set: set.id, ...l });
  }
  for (const { sourceKeys, ...p } of data.preferences)
    insert(db, 'preferences', { ...p, sha: sha256(p.text), source_keys: sourceKeys });
  for (const p of data.protocols) insert(db, 'protocols', { ...p, sha: sha256(p.text) });
}

function addRuns(db: Database, data: Parsed, prompts: Map<string, string>): void {
  for (const r of data.runs) {
    const { arms, base: _base, promptSource: _source, labelSet, startedAt, endedAt, ...rest } = r;
    insert(db, 'runs', { ...rest, label_set: labelSet, started_at: startedAt, ended_at: endedAt });
    for (const [position, a] of arms.entries()) {
      const prompt = prompts.get(a.id);
      if (!prompt) throw new Error(`${a.id} 没有任何一次记录`);
      insert(db, 'arms', { ...a, run: r.id, position, prompt });
    }
  }
}

/** Keeps the text of one call, and the system prompt it goes with, once. */
function addInput(db: Database, call: { system: string; input: string; fingerprint?: string | null }): string {
  const sha = inputSha(call.system, call.input);
  const system = sha256(call.system);
  insert(db, 'systems', { sha: system, text: call.system }, true);
  insert(db, 'inputs', { sha, prompt_sha: system, text: call.input, rebuilt: !call.fingerprint }, true);
  if (call.fingerprint) db.query('UPDATE inputs SET rebuilt = 0 WHERE sha = ?').run(sha);
  return sha;
}

function addCalls(db: Database, data: Parsed): void {
  for (const v of data.verdicts) {
    const { system, input, fingerprint, ...rest } = v;
    insert(db, 'verdicts', { ...rest, input_sha: addInput(db, v) });
  }
  for (const o of data.otherItems) {
    const { system, input, fingerprint, userReply, ...rest } = o;
    insert(db, 'other_items', { ...rest, user_reply: userReply, input_sha: addInput(db, o) });
  }
}

function report(data: Parsed, literal: string[]): ImportReport {
  const calls = [...data.verdicts, ...data.otherItems];
  const arms = data.runs
    .flatMap((r) => r.arms)
    .map((a) => {
      const own = data.verdicts.filter((v) => v.arm === a.id);
      return {
        arm: a.id,
        verdicts: own.length,
        exact: own.filter((v) => v.fingerprint).length,
        rebuilt: own.filter((v) => !v.fingerprint).length,
      };
    });
  return {
    questions: data.questions.length,
    verdicts: data.verdicts.length,
    otherItems: data.otherItems.length,
    exact: calls.filter((c) => c.fingerprint).length,
    rebuilt: calls.filter((c) => !c.fingerprint).length,
    literal,
    arms,
  };
}

/** Loads the whole bundle, or nothing: one text that does not give its fingerprint stops it. */
export function importBundle(db: Database, bundle: Bundle): ImportReport {
  const data = bundleSchema.parse(bundle);
  assertFingerprints(data);
  const systems = systemsByArm(data);
  return db.transaction(() => {
    addQuestions(db, data);
    const { ofArm, literal } = addPrompts(db, data, systems);
    addRuns(db, data, ofArm);
    addCalls(db, data);
    return report(data, literal);
  })();
}
