// A made-up history with a stand-in model, for the tests of running.
import type { Database } from 'bun:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished } from '@vibench/test-kit';
import { importBundle, type Bundle } from '../src/import/bundle.ts';
import { runConfig, type RunConfig } from '../src/run/config.ts';
import { Runner, type BatchOrder, type Progress } from '../src/run/runner.ts';
import { oneRun, tempDir, tempStore, type Made } from './support.ts';

export const FAKE = join(import.meta.dir, 'fake-model.ts');
export const PROXY = 'http://127.0.0.1:9';

export interface Call {
  match: string;
  input: string;
  system: string;
  args: string[];
  env: Record<string, string | undefined>;
}

export const five: Made[] = [1, 2, 3, 4, 5].map((n) => ({ key: `c#Q${n}` }));
/** What the version sent for Question n. */
export const sent = (n: number) => `made sent for c#Q${n}`;

export function world(questions: readonly Made[] = five, more: Partial<RunConfig> = {}, bundle?: Bundle) {
  // Registered before the folder and the database, to run before they are taken away: nothing is left running.
  let finish = async () => {};
  onTestFinished(() => finish());
  const folder = tempDir();
  const db = tempStore();
  importBundle(db, bundle ?? oneRun(questions));
  const config = runConfig({
    claude: [process.execPath, FAKE, folder],
    agy: [process.execPath, FAKE, folder],
    haltFile: join(folder, 'halt'),
    devConfig: join(folder, 'dispatcher.toml'),
    env: { PATH: process.env.PATH, VIBENCH_CLAUDE_PROXY: PROXY, HTTP_PROXY: 'http://inherited:1', NO_PROXY: '*' },
    concurrency: { claude: 1, agy: 1 },
    haltPollMs: 20,
    ...more,
  });
  const runner = new Runner(db, config);
  finish = async () => {
    writeFileSync(join(folder, 'release'), '');
    await Promise.all(runner.progress().map((p) => runner.finished(p.run)));
  };
  return {
    folder,
    db,
    config,
    runner,
    rules: (rules: { match: string; outcomes: string[] }[]) =>
      writeFileSync(join(folder, 'rules.json'), JSON.stringify(rules)),
    release: () => writeFileSync(join(folder, 'release'), ''),
    calls: () => calls(folder),
    /** How often each Question's text went out. */
    asked: () => calls(folder).map((c) => Number(c.input.split('#Q')[1])),
    order: (order: Partial<BatchOrder> = {}): BatchOrder => ({
      batch: 'b',
      prompt: 'p:r',
      changed: 'made-up change',
      origin: '命令',
      ...order,
    }),
    end: (run: Progress) => runner.finished(run.run),
  };
}

export function calls(folder: string): Call[] {
  const file = join(folder, 'log.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Call);
}

export const rows = (db: Database, run: string) =>
  db.query('SELECT * FROM verdicts WHERE arm = ? ORDER BY key, nth, attempt').all(`${run}-a`) as {
    key: string;
    attempt: number;
    error: string | null;
    touches: string | null;
    raw: string;
    cost: number | null;
  }[];

/** Waits until the stand-in has been called this often. */
export async function until(folder: string, count: number): Promise<void> {
  while (calls(folder).length < count) await Bun.sleep(5);
}
