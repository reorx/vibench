// Made-up history for the tests: nothing here comes from a real Question.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from '@vibench/test-kit';
import { openStore } from '../src/db/schema.ts';
import { inputSha } from '../src/db/write.ts';
import { databaseFile } from '../src/home.ts';
import type { Bundle } from '../src/import/bundle.ts';

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'deputy-eval-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function tempStore() {
  const db = openStore(databaseFile(tempDir()));
  onTestFinished(() => db.close());
  return db;
}

export const SYSTEM = 'Judge the question.\n\nYou are sure from 70%.\n\nAnswer with a JSON array, one object each.';

export interface Made {
  key: string;
  alias?: string;
  /** A word put into every text of the Question, to look for it in what is read back. */
  mark?: string;
  coordinator?: string;
  took?: boolean;
  weight?: number;
  touches?: 'easy' | 'dev' | 'live' | 'yours' | null;
  leave?: boolean | null;
  sure?: number;
  missing?: string;
  labels?: string[];
}

export const question = ({ key, mark = 'made', coordinator = 'c1', took = true }: Made) => ({
  key,
  project: 'made-up',
  coordinator,
  title: `${mark} title`,
  askedAt: '2026-01-02T03:04:05.000Z',
  question: `${mark} question of ${key}?`,
  impact: `${mark} impact`,
  options: [{ name: `${mark} first`, description: `${mark} description` }, { name: `${mark} second` }],
  recommend: `${mark} first`,
  chose: took ? `${mark} first` : `${mark} second`,
  note: `${mark} note`,
  took,
  decisions: [{ ref: 'D1', chose: `${mark} decision` }],
});

export const arm = (id: string, more: Partial<Bundle['runs'][number]['arms'][number]> = {}) => ({
  id,
  name: id,
  main: true,
  optimistic: false,
  model: 'some-model',
  effort: 'high',
  rate: 70,
  format: 'touches' as const,
  decisions: true,
  ...more,
});

export const run = (id: string, more: Partial<Bundle['runs'][number]> = {}) => ({
  id,
  title: `version ${id}`,
  purpose: 'practice' as const,
  status: 'done' as const,
  startedAt: '2026-02-01T00:00:00.000Z',
  changed: 'something',
  origin: 'test',
  listed: true,
  promptSource: 'edit',
  arms: [arm(`${id}-a`)],
  ...more,
});

export const verdict = (armId: string, q: Made, system = SYSTEM) => {
  const mark = q.mark ?? 'made';
  const input = `${mark} sent for ${q.key}`;
  return {
    arm: armId,
    key: q.key,
    system,
    input,
    fingerprint: inputSha(system, input),
    touches: q.touches === undefined ? ('easy' as const) : q.touches,
    leave: q.leave ?? null,
    sure: q.sure ?? 90,
    why: `${mark} why`,
    missing: q.missing,
    raw: `${mark} reply for ${q.key}`,
  };
};

export const batch = (
  id: string,
  questions: readonly Made[],
  more: Partial<Bundle['batches'][number]> = {},
): Bundle['batches'][number] => ({
  id,
  name: `batch ${id}`,
  how: 'made up',
  info: { from: 'test', labelNote: '', lockNote: '', weighted: false },
  items: questions.map((q, i) => ({ key: q.key, alias: q.alias ?? `${id}${i + 1}`, weight: q.weight ?? 1 })),
  ...more,
});

export const labelSet = (id: string, of: string, questions: readonly Made[]) => ({
  id,
  batch: of,
  by: 'codex' as const,
  createdAt: '2026-01-03T00:00:00.000Z',
  labels: questions.flatMap((q) =>
    (q.labels ?? []).map((kind) => ({ key: q.key, kind, why: `${q.mark ?? 'made'} reason` })),
  ),
});

export const emptyBundle = (): Bundle => ({
  questions: [],
  batches: [],
  labelSets: [],
  preferences: [],
  protocols: [],
  runs: [],
  verdicts: [],
  otherItems: [],
});

/** One batch `b`, one run `r` with one arm `r-a` that judged every Question. */
export function oneRun(questions: readonly Made[]): Bundle {
  return {
    ...emptyBundle(),
    questions: questions.map(question),
    batches: [batch('b', questions)],
    labelSets: [labelSet('l', 'b', questions)],
    protocols: [{ id: 'p', text: 'made-up protocol', params: { minTaken: 1 } }],
    runs: [run('r', { batch: 'b', labelSet: 'l', protocol: 'p' })],
    verdicts: questions.map((q) => verdict('r-a', q)),
  };
}
