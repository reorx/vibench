// Two results side by side: counted on the Questions both judged, the rest named as each one's own.
import { expect, it } from '@vibench/test-kit';
import { bank, compare } from '../src/api.ts';
import { importBundle } from '../src/import/bundle.ts';
import { arm, batch, labelSet, oneRun, question, run, tempStore, verdict, type Made } from './support.ts';

const shared: Made = { key: 'c#Q1' };
const turned: Made = { key: 'c#Q2', labels: ['pay'], touches: 'yours' };
const early: Made = { ...turned, touches: 'easy' };
const older: Made = { key: 'c#Q3' };
const newer: Made = { key: 'c#Q4' };

it('compares two lists of must-pass Questions on those they share', () => {
  const db = tempStore();
  const bundle = oneRun([]);
  bundle.questions = [shared, turned, older, newer].map(question);
  bundle.batches = [batch('must-1', [shared, turned, older]), batch('must-2', [shared, turned, newer])];
  bundle.labelSets = [labelSet('one', 'must-1', [turned]), labelSet('two', 'must-2', [turned])];
  bundle.runs = [
    run('first', { purpose: 'must', listed: false, batch: 'must-1', labelSet: 'one', arms: [arm('first-a')] }),
    run('second', { purpose: 'must', listed: false, batch: 'must-2', labelSet: 'two', arms: [arm('second-a')] }),
  ];
  bundle.verdicts = [
    ...[shared, turned, older].map((q) => verdict('first-a', q)),
    ...[shared, early, newer].map((q) => verdict('second-a', q)),
  ];
  importBundle(db, bundle);
  const result = compare(db, 'first-a', 'second-a');
  expect(result.common).toBe(2);
  expect(result.onlyA.map((r) => r.key)).toEqual([older.key]);
  expect(result.onlyB.map((r) => r.key)).toEqual([newer.key]);
  expect(result.worse.map((r) => r.key)).toEqual([turned.key]);
  expect(result.better).toEqual([]);
  expect(result.a.answered.value).toBe(2);
  expect(bank(db).must.map((r) => [r.id, r.arm, r.n])).toEqual([
    ['second', 'second-a', 3],
    ['first', 'first-a', 3],
  ]);
});

it('does not compare two batches that have nothing to do with each other', () => {
  const db = tempStore();
  const bundle = oneRun([shared]);
  bundle.questions.push(question(older));
  bundle.batches.push(batch('other', [older]));
  bundle.runs.push(run('second', { batch: 'other', arms: [arm('second-a')] }));
  bundle.verdicts.push(verdict('second-a', older));
  importBundle(db, bundle);
  expect(() => compare(db, 'r-a', 'second-a')).toThrow('同一批');
});
