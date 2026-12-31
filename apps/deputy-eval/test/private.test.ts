// What must not be read: a batch set aside for an exam that is not done gives numbers of Questions only, and a trial run
// never counts. Every route that reads data and every command is asked.
import type { Database } from 'bun:sqlite';
import { expect, it } from '@vibench/test-kit';
import { ROUTES } from '../src/api.ts';
import { listText, showText } from '../src/cli.ts';
import { BadRequest, examQuestions, NotFound } from '../src/db/read.ts';
import { importBundle } from '../src/import/bundle.ts';
import { batch, labelSet, oneRun, question, run, tempStore, verdict, type Made } from './support.ts';

const open: Made = { key: 'c#Q1', alias: 'open1', mark: 'PLAIN' };
const sealed: Made = { key: 'c#Q2', alias: 'shut1', mark: 'SECRET', labels: ['other'] };

/** An exam under way over the sealed batch, with its first answer already in. */
function examined(db: Database) {
  const bundle = oneRun([open]);
  bundle.questions.push(question(sealed));
  bundle.batches.push(batch('shut', [sealed], { sealedAt: '2026-01-04T00:00:00.000Z', examRun: 'exam' }));
  bundle.labelSets.push(labelSet('shut-labels', 'shut', [sealed]));
  bundle.runs.push(run('exam', { purpose: 'exam', status: 'running', batch: 'shut', labelSet: 'shut-labels' }));
  bundle.verdicts.push(verdict('exam-a', sealed));
  bundle.otherItems.push({
    run: 'comments',
    item: 'one',
    kind: 'guess',
    title: 'SECRET title',
    key: sealed.key,
    system: 'Guess.',
    input: 'SECRET asked again',
    raw: 'SECRET guess',
    userReply: 'SECRET reply',
  });
  importBundle(db, bundle);
}

/** Every route with every name there is to ask for. */
function everything(db: Database): string {
  const ids = ['r', 'r-a', 'exam', 'exam-a', 'b', 'shut', 'p:r', 'p:exam'];
  const keys = [open.key, sealed.key];
  const out: string[] = [];
  for (const route of Object.values(ROUTES))
    for (const id of ids)
      for (const key of keys)
        for (const arm of ['r-a', 'exam-a']) {
          const query = new URLSearchParams({ id, key, arm, a: arm, b: id, run: 'comments', item: 'one', kind: 'guess', prompt: 'p:r' });
          try {
            out.push(JSON.stringify(route(db, query)));
          } catch (error) {
            if (!(error instanceof NotFound) && !(error instanceof BadRequest)) throw error;
            out.push(error.message);
          }
        }
  return out.join('\n');
}

it('gives neither the text nor the answers of a batch that has not been examined', () => {
  const db = tempStore();
  examined(db);
  const read = everything(db);
  expect(read).toContain('PLAIN question');
  expect(read).not.toContain('SECRET');
  expect(listText(db)).not.toContain('SECRET');
  for (const name of [sealed.key, sealed.alias!]) expect(() => showText(db, name)).toThrow('只给道数');
  expect(showText(db, open.alias!)).toContain('PLAIN reply');
  // The count is there, and the exam itself can take the Questions.
  expect(JSON.parse(JSON.stringify(ROUTES['/api/batch']!(db, new URLSearchParams({ id: 'shut' }))))).toMatchObject({
    n: 1,
    hidden: true,
    items: [],
  });
  expect(examQuestions(db, 'shut', 'exam')).toMatchObject([{ key: sealed.key, question: `SECRET question of ${sealed.key}?` }]);
  expect(() => examQuestions(db, 'shut', 'r')).toThrow();

  // The same asking finds them once the exam is done, so it does look where they are.
  db.run("UPDATE runs SET status = 'done' WHERE id = 'exam'");
  expect(everything(db)).toContain('SECRET question');
  expect(everything(db)).toContain('SECRET guess');
});

it('leaves a trial run out of every number and list', () => {
  const db = tempStore();
  const bundle = oneRun([open]);
  bundle.runs.push(run('trial', { purpose: 'try', batch: 'b', labelSet: 'l', title: 'TRIAL version' }));
  bundle.verdicts.push({ ...verdict('trial-a', open), why: 'TRIAL why', raw: 'TRIAL reply' });
  importBundle(db, bundle);
  const ask = (path: string, query: Record<string, string> = {}) =>
    JSON.stringify(ROUTES[path]!(db, new URLSearchParams(query)));
  for (const read of [ask('/api/runs'), ask('/api/question', { key: open.key }), listText(db), showText(db, open.key)])
    expect(read).not.toContain('TRIAL');
  expect(() => ask('/api/run', { id: 'trial' })).toThrow(NotFound);
  expect(() => ask('/api/arm', { id: 'trial-a' })).toThrow(NotFound);
  expect(() => ask('/api/verdict', { arm: 'trial-a', key: open.key })).toThrow(NotFound);
});
