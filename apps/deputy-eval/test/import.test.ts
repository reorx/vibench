// Loading history, and the folder and database file it goes into.
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { expect, it } from '@vibench/test-kit';
import { verdict } from '../src/api.ts';
import { migrate, MIGRATIONS, openStore } from '../src/db/schema.ts';
import { databaseFile, evalHome } from '../src/home.ts';
import { importBundle } from '../src/import/bundle.ts';
import { arm, oneRun, run, tempDir, tempStore, verdict as call } from './support.ts';

const two = [{ key: 'c#Q1' }, { key: 'c#Q2' }];
const count = (db: Database, table: string) =>
  (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

it('loads nothing when one text does not give the fingerprint its run kept', () => {
  const db = tempStore();
  const bundle = oneRun(two);
  bundle.verdicts[1]!.input += ' changed';
  expect(() => importBundle(db, bundle)).toThrow('指纹');
  expect(count(db, 'questions')).toBe(0);
  expect(count(db, 'verdicts')).toBe(0);
});

it('tells a text the run kept a fingerprint of from one put together again', () => {
  const db = tempStore();
  const bundle = oneRun(two);
  bundle.verdicts[1]!.fingerprint = null;
  expect(importBundle(db, bundle)).toMatchObject({ verdicts: 2, exact: 1, rebuilt: 1, literal: [] });
  expect(verdict(db, 'r-a', 'c#Q1')[0]).toMatchObject({ rebuilt: false, matches: true });
  expect(verdict(db, 'r-a', 'c#Q2')[0]).toMatchObject({ rebuilt: true, matches: false });
});

it('keeps one template for the arms of a version, another for an arm that does not come out of it', () => {
  const db = tempStore();
  const told = 'They like the short way.';
  const questions = [{ key: 'c#Q1' }];
  const bundle = oneRun(questions);
  bundle.preferences = [{ id: 'pref', name: 'made up', text: told }];
  bundle.runs = [
    run('r', { batch: 'b', arms: [arm('with', { preferences: 'pref' }), arm('without'), arm('other')] }),
    run('next', { batch: 'b', base: 'r', startedAt: '2026-03-01T00:00:00.000Z' }),
  ];
  const tail = 'Answer with a JSON array.';
  bundle.verdicts = [
    call('with', questions[0]!, `From 70%.\n\n${told}\n\nThe end.\n\n${tail}`),
    call('without', questions[0]!, `From 70%.\n\nThe end.\n\n${tail}`),
    call('other', questions[0]!, `Something else, from 70%.\n\n${tail}`),
    call('next-a', questions[0]!, `Judge again, from 70%.\n\n${tail}`),
  ];
  importBundle(db, bundle);
  const prompts = db.query('SELECT a.id, p.id AS prompt, p.base FROM arms a JOIN prompts p ON p.id = a.prompt').all();
  expect(prompts).toEqual(
    expect.arrayContaining([
      { id: 'with', prompt: 'p:r', base: null },
      { id: 'without', prompt: 'p:r', base: null },
      { id: 'other', prompt: 'p:other', base: null },
      { id: 'next-a', prompt: 'p:next', base: 'p:r' },
    ]),
  );
});

it('keeps the folder to the user, and refuses the installed Vibench’s', () => {
  const file = databaseFile(join(tempDir(), 'data'));
  openStore(file).close();
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(join(file, '..')).mode & 0o777).toBe(0o700);
  for (const inside of ['.vibench', '.vibench/eval'])
    expect(() => evalHome({ DEPUTY_EVAL_HOME: join(homedir(), inside) })).toThrow('~/.vibench');
  expect(evalHome({})).toBe(join(homedir(), '.vibench.deputy-eval'));
});

it('copies an older database before bringing it up, and refuses a newer one', () => {
  const file = databaseFile(tempDir());
  const db = openStore(file);
  db.run("INSERT INTO systems (sha, text) VALUES ('s', 'kept')");
  const newer = [...MIGRATIONS, 'CREATE TABLE added (x TEXT)'];
  migrate(db, file, newer);
  const copy = `${file}.v${MIGRATIONS.length}`;
  expect(statSync(copy).mode & 0o777).toBe(0o600);
  const old = new Database(copy, { readonly: true });
  expect(count(old, 'systems')).toBe(1);
  expect(() => count(old, 'added')).toThrow();
  old.close();
  expect(count(db, 'added')).toBe(0);
  expect(() => migrate(db, file)).toThrow('只认到');
  db.close();
});
