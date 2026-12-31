// What a new run is made of: which wording, under which conditions, and what is sent for each Question. A wording's
// question part is sent as it was sent back then, so that asking again is the same input to the byte; only the system
// prompt changes. A drafted wording is added and never rewritten.
import type { Database } from 'bun:sqlite';
import { DEPUTY_PROMPT, deputyEvaluation } from '@vibench/prompts';
import { BadRequest, COUNTED, NotFound, type QuestionRecord } from '../db/read.ts';
import { insert, sha256 } from '../db/write.ts';
import { assemble, TAIL_MARKS, type PromptParts } from '../import/split.ts';
import { cleanText, draftName } from './wording.ts';

/** The conditions of the main judgement (spec: the product's model and effort, Decisions only, the usual rate). */
export const MAIN = { model: 'claude-opus-5-6', effort: 'high', rate: 77 };
export const DRAFT_SOURCE = '改稿';
export const BUILTIN_NAME = '现在内置的';
export const BUILTIN = 'builtin';

export interface Prompt extends PromptParts {
  id: string;
  name: string;
  source: string;
  base: string | null;
}

export interface Conditions {
  model: string;
  effort: string;
  rate: number | null;
  preferences: string | null;
  format: 'touches' | 'leave';
  decisions: boolean;
  /** The arm these are taken from; null: the conditions of the main judgement. */
  arm: string | null;
}

export interface Built {
  system: string;
  input: string;
  /** The version never answered this Question: the text was put together in the present format. */
  built: boolean;
}

type PromptRow = Omit<Prompt, 'literal'> & { literal: number };
const COLUMNS = 'id, name, text, tail, literal, source, base';
const toPrompt = (row: PromptRow): Prompt => ({ ...row, literal: row.literal === 1 });

function promptById(db: Database, id: string): Prompt | null {
  const row = db.query(`SELECT ${COLUMNS} FROM prompts WHERE id = ?`).get(id) as PromptRow | null;
  return row && toPrompt(row);
}

/** The same fingerprint as the import gives a wording. */
const promptSha = (p: PromptParts) => sha256(`${Number(p.literal)}\n${p.text}\n${p.tail}`);

function addPrompt(db: Database, prompt: Omit<Prompt, 'literal'> & { literal: boolean }, now: Date): Prompt {
  insert(db, 'prompts', { ...prompt, sha: promptSha(prompt), created_at: now.toISOString() });
  return prompt;
}

/** The built-in wording as it is now, with the way an offline judgement answers. */
function builtinParts() {
  const sample = { question: '', n: 0, options: [], recommend: '', impact: '', project: null, decisions: [] };
  const { system } = deputyEvaluation(DEPUTY_PROMPT, '', sample, false);
  return { text: DEPUTY_PROMPT, tail: system.slice(system.lastIndexOf(TAIL_MARKS[0]!) + 2), literal: false };
}

/** The wording that already has the words of the built-in one. */
function keptBuiltin(db: Database, parts: PromptParts): Prompt | null {
  const row = db
    .query(`SELECT ${COLUMNS} FROM prompts WHERE sha = ? ORDER BY created_at, id LIMIT 1`)
    .get(promptSha(parts)) as PromptRow | null;
  return row && toPrompt(row);
}

export function builtinPrompt(db: Database, now = new Date()): Prompt {
  const parts = builtinParts();
  const id = `p:builtin-${promptSha(parts).slice(0, 8)}`;
  return keptBuiltin(db, parts) ?? addPrompt(db, { id, name: BUILTIN_NAME, ...parts, source: '内置', base: null }, now);
}

/** Every wording there is, the built-in one among them also before anything ran on it. */
export function listPrompts(db: Database): { builtin: string; prompts: Prompt[] } {
  const prompts = (db.query(`SELECT ${COLUMNS} FROM prompts ORDER BY created_at, id`).all() as PromptRow[]).map(toPrompt);
  const parts = builtinParts();
  const kept = keptBuiltin(db, parts);
  if (kept) return { builtin: kept.id, prompts };
  return { builtin: BUILTIN, prompts: [...prompts, { id: BUILTIN, name: BUILTIN_NAME, ...parts, source: '内置', base: null }] };
}

/** A wording by ID or name; `builtin` is the one in the product now. */
export function findPrompt(db: Database, ref: string, now = new Date()): Prompt {
  if (ref === BUILTIN || ref === BUILTIN_NAME) return builtinPrompt(db, now);
  const byId = promptById(db, ref);
  if (byId) return byId;
  const named = db.query(`SELECT ${COLUMNS} FROM prompts WHERE name = ?`).all(ref) as PromptRow[];
  if (named.length === 1) return toPrompt(named[0]!);
  if (named.length) throw new BadRequest(`叫「${ref}」的提示词有几份，写 ID：${named.map((p) => p.id).join(' ')}`);
  throw new NotFound(`没有这份提示词：${ref}`);
}

/** The version a wording was drafted from, itself when it is no draft. */
export function rootOf(db: Database, prompt: Prompt): Prompt {
  let at = prompt;
  while (at.source === DRAFT_SOURCE && at.base) at = promptById(db, at.base)!;
  return at;
}

/** The wording and the drafts it came through, back to the version. */
function chain(db: Database, prompt: Prompt): string[] {
  const ids = [prompt.id];
  let at = prompt;
  while (at.source === DRAFT_SOURCE && at.base) {
    at = promptById(db, at.base)!;
    ids.push(at.id);
  }
  return ids;
}

function editedText(edited: string): string {
  const text = cleanText(edited);
  if (!text.trim()) throw new BadRequest('提示词不能为空');
  return text;
}

/** The wording with this text, not kept: `from` itself when nothing changed. */
export function withText(from: Prompt, edited: string): Prompt {
  const text = editedText(edited);
  if (text === from.text.trimEnd()) return from;
  return { ...from, text, source: DRAFT_SOURCE, base: from.id };
}

/**
 * The wording with this text: `from` itself when nothing changed, the draft that already has the text, else a new draft.
 */
export function draftOf(db: Database, from: Prompt, edited: string, now = new Date()): Prompt {
  const changed = withText(from, edited);
  if (changed === from) return from;
  const parts = { text: changed.text, tail: from.tail, literal: from.literal };
  const same = db
    .query(`SELECT ${COLUMNS} FROM prompts WHERE sha = ? AND source = ? ORDER BY created_at, id LIMIT 1`)
    .get(promptSha(parts), DRAFT_SOURCE) as PromptRow | null;
  if (same) return toPrompt(same);
  const root = rootOf(db, from);
  const drafts = (db.query('SELECT id FROM prompts WHERE source = ?').all(DRAFT_SOURCE) as { id: string }[]).filter(
    (d) => rootOf(db, promptById(db, d.id)!).id === root.id,
  );
  const id = `p:draft-${crypto.randomUUID().slice(0, 8)}`;
  const name = draftName(root.name, drafts.length + 1);
  return addPrompt(db, { id, name, ...parts, source: DRAFT_SOURCE, base: from.id }, now);
}

interface ArmRow {
  id: string;
  model: string;
  effort: string;
  rate: number | null;
  preferences: string | null;
  format: 'touches' | 'leave';
  decisions: number;
}

const ARM = `SELECT a.id, a.model, a.effort, a.rate, a.preferences, a.format, a.decisions FROM arms a
  JOIN runs r ON r.id = a.run WHERE r.purpose IN ${COUNTED}`;
const ARM_ORDER = 'ORDER BY a.main DESC, r.started_at DESC, a.position';

/**
 * The conditions the version was examined under: those of the arm asked for, else of its main arm (the one that answered
 * `key` first).
 */
export function conditionsOf(db: Database, prompt: Prompt, key?: string, arm?: string): Conditions {
  const root = rootOf(db, prompt);
  let row: ArmRow | null = null;
  if (arm) {
    row = db.query(`${ARM} AND a.id = ?`).get(arm) as ArmRow | null;
    if (!row) throw new NotFound(`没有这一组：${arm}`);
  }
  if (!row && key)
    row = db
      .query(
        `${ARM} AND a.prompt = ? AND EXISTS (SELECT 1 FROM verdicts v WHERE v.arm = a.id AND v.key = ?) ${ARM_ORDER}`,
      )
      .get(root.id, key) as ArmRow | null;
  row ??= db.query(`${ARM} AND a.prompt = ? ${ARM_ORDER}`).get(root.id) as ArmRow | null;
  if (!row) {
    const format = root.tail.includes('"leave"') || root.tail.includes('"when"') ? 'leave' : 'touches';
    return { ...MAIN, preferences: null, format, decisions: true, arm: null };
  }
  const { id, decisions, ...own } = row;
  return { ...own, decisions: decisions === 1, arm: id };
}

export function systemFor(db: Database, prompt: Prompt, conditions: Pick<Conditions, 'rate' | 'preferences'>): string {
  let told = '';
  if (conditions.preferences)
    told = (db.query('SELECT text FROM preferences WHERE id = ?').get(conditions.preferences) as { text: string }).text;
  return assemble(prompt, conditions.rate, told);
}

/** The message text the version sent for this Question, when it did. */
function sentBefore(db: Database, prompt: Prompt, key: string, conditions: Conditions): string | null {
  const root = rootOf(db, prompt).id;
  const row = db
    .query(
      `SELECT i.text FROM verdicts v JOIN arms a ON a.id = v.arm JOIN runs r ON r.id = a.run
       JOIN inputs i ON i.sha = v.input_sha
       WHERE v.key = ? AND a.prompt = ? AND a.decisions = ? AND r.purpose IN ${COUNTED} AND v.error IS NULL
       ORDER BY a.id = ? DESC, a.main DESC, r.started_at DESC, a.position, v.attempt DESC`,
    )
    .get(key, root, Number(conditions.decisions), conditions.arm ?? '') as { text: string } | null;
  return row?.text ?? null;
}

const number = (ref: string) => Number(ref.replace(/^\D+/, ''));

/** The text of one Question as the product puts it for an offline judgement. */
function present(db: Database, key: string, decisions: boolean): string {
  const q = db.query('SELECT * FROM questions WHERE key = ?').get(key) as QuestionRecord | null;
  if (!q) throw new NotFound(`没有这道题：${key}`);
  const sample = {
    n: number(key.slice(key.lastIndexOf('#') + 1)),
    project: q.project,
    question: q.question,
    impact: q.impact,
    options: JSON.parse(q.options) as { name: string; description?: string }[],
    recommend: q.recommend,
    decisions: decisions
      ? (JSON.parse(q.decisions) as { ref: string; chose: string }[]).map((d) => ({ n: number(d.ref), chose: d.chose }))
      : [],
  };
  return deputyEvaluation(DEPUTY_PROMPT, '', sample, false).input;
}

export function buildCall(db: Database, prompt: Prompt, key: string, conditions: Conditions): Built {
  const before = sentBefore(db, prompt, key, conditions);
  return {
    system: systemFor(db, prompt, conditions),
    input: before ?? present(db, key, conditions.decisions),
    built: before === null,
  };
}
