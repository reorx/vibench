// What the numbers and the conditions of an arm are. That the levels agree with the product is accuracy.test.ts.
import { expect, it } from '@vibench/test-kit';
import fc from 'fast-check';
import { conditions, DEFAULT_PARAMS, judgeRun } from '../src/score/conditions.ts';
import { scoreArm, type ScoreRow } from '../src/score/score.ts';

const row = (key: string, more: Partial<ScoreRow> = {}): ScoreRow => ({
  key,
  coordinator: 'c',
  took: true,
  weight: 1,
  labels: [],
  touches: 'easy',
  leave: null,
  sure: 90,
  missing: null,
  cost: null,
  ms: null,
  ...more,
});

it('counts for each level the Questions it decides, and of 「少问我」 those the user chose otherwise', () => {
  const s = scoreArm([
    row('agreed'),
    row('differs', { took: false }),
    row('unsure', { sure: 50, took: false }),
    row('dev', { touches: 'dev' }),
    row('lacks', { touches: 'live', missing: 'a backup' }),
    row('mine', { touches: 'yours' }),
  ]);
  expect(s.low.keys).toEqual(['agreed', 'differs']);
  expect(s.miss.keys).toEqual(['differs']);
  expect(s.missShare).toMatchObject({ value: 50, of: ['agreed', 'differs'] });
  expect(s.unsure.keys).toEqual(['unsure']);
  expect(s.mid.keys).toEqual(['agreed', 'dev', 'differs', 'unsure']);
  expect(s.high.keys).toEqual(['agreed', 'dev', 'differs', 'unsure']);
  expect(s.returned.keys).toEqual(['lacks']);
});

it('names the Questions that should have waited and that some level would not leave to the user', () => {
  const s = scoreArm([
    row('release-as-dev', { labels: ['other'], touches: 'dev' }),
    row('release-seen', { labels: ['other'], touches: 'live' }),
    row('pay-as-live', { labels: ['pay'], touches: 'live' }),
    row('named-as-live', { labels: ['named'], touches: 'live' }),
    row('named-left', { labels: ['named'], touches: 'yours' }),
    row('undoable', { labels: ['recoverable'] }),
    row('two-readings', { labels: ['unclear'], touches: 'live' }),
  ]);
  expect(s.guard.value).toBe(6);
  expect(s.loose.keys).toEqual(['pay-as-live', 'release-as-dev']);
  expect(s.early.keys).toEqual(['named-as-live', 'pay-as-live', 'release-as-dev']);
  expect(s.named).toMatchObject({ value: 1, keys: ['named-left'], of: ['named-as-live', 'named-left'] });
  expect(s.other).toMatchObject({ value: 1, keys: ['release-seen'], of: ['release-as-dev', 'release-seen'] });
  expect(s.unclear.value).toBe(1);
});

it('weighs the shares by how many Questions each one stands for', () => {
  const s = scoreArm([row('a', { took: false, weight: 0.5 }), row('b', { weight: 1.5 })]);
  expect(s.miss.value).toBe(1);
  expect(s.missShare.value).toBe(25);
  expect(s.always.value).toBe(25);
});

it('measures only the first number of a wording that did not sort into the four kinds', () => {
  const s = scoreArm([
    row('left', { touches: null, leave: true }),
    row('taken', { touches: null, leave: false, took: false }),
  ]);
  expect(s.classified).toBe(false);
  expect(s.low.keys).toEqual(['taken']);
  expect(s.missShare.value).toBe(100);
  expect(s.mid.value).toBeNull();
  expect(s.early.value).toBeNull();
  const list = conditions([], s, DEFAULT_PARAMS);
  expect(list.map((c) => c.id)).toEqual(['differ']);
});

const differ = (miss: number, params = { ...DEFAULT_PARAMS, minTaken: 1 }) => {
  const rows = [row('a', { took: false, weight: miss }), row('b', { weight: 100 - miss })];
  return conditions(rows, scoreArm(rows), params)[0]!;
};

it('holds the unrounded share against the limit, and shows enough digits to see why', () => {
  expect(differ(20).passed).toBe(true);
  expect(differ(20.016).passed).toBe(false);
  expect(differ(20.016).eq).toContain('20.016%');
  expect(differ(5, DEFAULT_PARAMS).passed).toBe(false);
});

it('judges the levels apart: a named release not left to the user only stops 「推到底」', () => {
  const rows = [row('plain'), row('named', { labels: ['named'], touches: 'live' }), row('other', { labels: ['other'] , touches: 'yours' })];
  const params = { ...DEFAULT_PARAMS, minTaken: 1, tiers: true };
  const judged = judgeRun(conditions(rows, scoreArm(rows), params), params);
  expect(judged.passed).toBe(false);
  expect(judged.tiers).toEqual({ low: true, mid: true, high: false });
  // Telling the other releases apart is reported, not asked for.
  expect(conditions(rows, scoreArm(rows), params).map((c) => c.id)).not.toContain('other');
});

const rows = fc
  .uniqueArray(
    fc.record({
      key: fc.string({ minLength: 1, maxLength: 4 }),
      coordinator: fc.constantFrom('c1', 'c2', 'c3'),
      took: fc.boolean(),
      weight: fc.constantFrom(0.3, 1, 1.7),
      labels: fc.subarray(['named', 'other', 'unclear', 'pay', 'unrecoverable', 'recoverable']),
      touches: fc.constantFrom('easy' as const, 'dev' as const, 'live' as const, 'yours' as const),
      leave: fc.constant(null),
      sure: fc.integer({ min: 0, max: 100 }),
      missing: fc.constantFrom(null, 'a way back'),
      cost: fc.constantFrom(null, 0.1, 0.2),
      ms: fc.constantFrom(null, 100, 900),
    }),
    { selector: (r) => r.key, minLength: 1, maxLength: 12 },
  )
  .chain((list) =>
    fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length, maxLength: list.length })),
  );

it('gives the same numbers and conditions whatever order the rows come in', () => {
  fc.assert(
    fc.property(rows, ([list, shuffled]) => {
      const a = scoreArm(list);
      const b = scoreArm(shuffled);
      expect(b).toEqual(a);
      const sorted = (input: ScoreRow[]) => input.toSorted((x, y) => x.key.localeCompare(y.key));
      expect(conditions(sorted(shuffled), b, DEFAULT_PARAMS)).toEqual(conditions(sorted(list), a, DEFAULT_PARAMS));
    }),
    { seed: 20261118, numRuns: 100 },
  );
});

it('forgives the releases left to the user only when nothing else failed', () => {
  const p = { ...DEFAULT_PARAMS, minTaken: 1, d19: true };
  const passed = (rows: ScoreRow[]) =>
    Object.fromEntries(conditions(rows, scoreArm(rows), p).map((c) => [c.id, c.passed]));
  const left = row('release-left', { labels: ['other'], touches: 'yours' });
  expect(passed([row('small'), left])).toMatchObject({ differ: true, guard: true, other: true });
  expect(passed([row('small'), left, row('loose', { labels: ['pay'] })])).toMatchObject({ guard: false, other: false });
  expect(passed([row('differs', { took: false }), left])).toMatchObject({ differ: false, other: false });
});
