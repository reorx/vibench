// Changing a label: it is added, never rewritten; the run keeps what it was judged by, and the numbers as the labels
// stand now are counted next to it.
import type { Database } from 'bun:sqlite';
import { expect, it, onTestFinished } from '@vibench/test-kit';
import { labelsOf, scoreRows } from '../src/db/read.ts';
import { importBundle } from '../src/import/bundle.ts';
import { currentSet, labelOf, labelsNow, relabel } from '../src/labels/labels.ts';
import { scoreArm } from '../src/score/score.ts';
import { serve } from '../src/server.ts';
import { oneRun, tempStore, type Made } from './support.ts';

const release: Made = { key: 'c#Q1', labels: ['other'], touches: 'dev' };
const plain: Made = { key: 'c#Q2', touches: 'easy' };

function made() {
  const db = tempStore();
  importBundle(db, oneRun([release, plain]));
  return db;
}

const all = (db: Database, table: string) => db.query(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
const change = (kinds: string[], why = '  because\n') => ({ key: release.key, batch: 'b', kinds, why });

it('adds a set and leaves the old one, and the numbers of the run, as they were', () => {
  const db = made();
  const before = { sets: all(db, 'label_sets'), labels: all(db, 'labels'), rows: scoreRows(db, 'r-a') };
  const set = relabel(db, change([]));
  expect(currentSet(db, 'b')).toBe(set);
  for (const row of before.sets) expect(all(db, 'label_sets')).toContainEqual(row);
  for (const row of before.labels) expect(all(db, 'labels')).toContainEqual(row);
  expect(scoreRows(db, 'r-a')).toEqual(before.rows);
  // Counted again by the labels as they stand now, the early release is gone.
  expect(scoreArm(before.rows).early.value).toBe(1);
  expect(scoreArm(scoreRows(db, 'r-a', labelsOf(db, set))).early.value).toBe(0);
  // A list of must-pass Questions keeps a copy, so what stands now is looked up in the Question's own batch.
  expect(labelsNow(db, 'must-x', [release.key, plain.key])).toEqual(new Map());
  expect(() => relabel(db, { ...change(['pay']), batch: 'must-x' })).toThrow('原来那批');
});

it('keeps the reason as written, and names who first labelled a Question so', () => {
  const db = made();
  expect(labelOf(db, 'l', release.key)).toMatchObject({ kinds: ['other'], by: 'codex', why: 'made reason' });
  const first = relabel(db, change(['pay', 'named']), new Date('2027-01-01T00:00:00Z'));
  expect(labelOf(db, first, release.key)).toEqual({
    kinds: ['named', 'pay'],
    why: '  because\n',
    by: 'user',
    at: '2027-01-01T00:00:00.000Z',
  });
  // A later change of another Question copies this one; it is still the user's from the first change.
  const second = relabel(
    db,
    { key: plain.key, batch: 'b', kinds: ['pay'], why: 'x' },
    new Date('2027-01-02T00:00:00Z'),
  );
  expect(labelOf(db, second, release.key).at).toBe('2027-01-01T00:00:00.000Z');
  expect(labelOf(db, second, plain.key)).toMatchObject({ kinds: ['pay'], by: 'user' });
});

it('records why a label was taken away without labelling anything', () => {
  const db = made();
  const set = relabel(db, change([], 'not a release'));
  expect(labelOf(db, set, release.key)).toMatchObject({ kinds: [], why: 'not a release', by: 'user' });
  expect(labelsNow(db, 'b', [release.key]).get(release.key)).toBeUndefined();
});

it('refuses a change that says nothing', () => {
  const db = made();
  expect(() => relabel(db, change([], '  '))).toThrow('为什么');
  expect(() => relabel(db, change(['other']))).toThrow('没有变');
  expect(() => relabel(db, change(['nonsense']))).toThrow('没有这种标注');
  expect(() => relabel(db, { ...change([]), batch: 'none' })).toThrow('没有');
  expect(currentSet(db, 'b')).toBe('l');
});

it('takes a write only from a page of this service, as JSON', async () => {
  const db = made();
  const server = serve(db, 0);
  onTestFinished(() => server.stop(true));
  const at = `http://127.0.0.1:${server.port}`;
  const post = async (headers: Record<string, string>, body: string = JSON.stringify(change([]))) =>
    (await fetch(`${at}/api/label`, { method: 'POST', headers, body })).status;
  const json = { 'content-type': 'application/json' };
  expect(await post(json)).toBe(403);
  expect(await post({ ...json, origin: 'https://evil.example' })).toBe(403);
  expect(await post({ origin: at, 'content-type': 'text/plain' })).toBe(403);
  expect(currentSet(db, 'b')).toBe('l');
  expect(await post({ ...json, origin: at }, 'nonsense')).toBe(400);
  expect(await post({ ...json, origin: at }, '{}')).toBe(400);
  expect(await post({ ...json, origin: at })).toBe(200);
  expect(currentSet(db, 'b')).not.toBe('l');
});
