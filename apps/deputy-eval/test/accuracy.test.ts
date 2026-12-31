// The same judgements counted twice: by the product, for the accuracy the settings page shows (a real Coordinator with a
// scripted Router and the test as the deputy), and here, from the imported record. Each level has to decide the same
// Questions and find the same ones differing.
import { expect, it } from '@vibench/test-kit';
import fc from 'fast-check';
import { deputyWorld } from '../../../packages/coordinator/test/support/deputy.ts';
import { countedArm, scoreRows } from '../src/db/read.ts';
import { importBundle } from '../src/import/bundle.ts';
import { scoreArm } from '../src/score/score.ts';
import { oneRun, tempStore, type Made } from './support.ts';

interface Judged {
  touches: 'easy' | 'dev' | 'live' | 'yours';
  sure: number;
  missing?: string;
  took: boolean;
  weight: number;
}

async function pageSays(made: readonly Judged[]) {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  api.setDeputyAlways(true);
  await t.ask(made.length);
  await t.begin();
  const judging = t.judge(made.map(({ touches, sure, missing }, i) => ({ id: `Q${i + 1}`, touches, sure, missing })));
  expect(judging.ok).toBe(true);
  await t.finish();
  const answers = made.map(({ took }, i) => ({ n: i + 1, option: took ? 'a' : 'b' }));
  api.answerGroup(t.id, t.questions()[0]!.askedEntry, answers, 'user-1');
  const accuracy = api.deputyAccuracy();
  expect(accuracy.counted).toBe(made.length);
  return accuracy.levels.map(({ level, questions }) => {
    const sorted = questions.toSorted((a, b) => a.n - b.n);
    return {
      level,
      taken: sorted.map((q) => `c#Q${q.n}`),
      differs: sorted.filter((q) => q.result === 'differs').map((q) => `c#Q${q.n}`),
    };
  });
}

function recordSays(made: readonly Judged[]) {
  const questions: Made[] = made.map((m, i) => ({ ...m, key: `c#Q${i + 1}` }));
  const db = tempStore();
  importBundle(db, oneRun(questions));
  countedArm(db, 'r-a');
  const scores = scoreArm(scoreRows(db, 'r-a'));
  const took = new Map(questions.map((q) => [q.key, q.took]));
  const levels = (['low', 'mid', 'high'] as const).map((level) => ({
    level,
    taken: scores[level].keys,
    differs: scores[level].keys.filter((key) => !took.get(key)),
  }));
  expect(scores.miss.keys).toEqual(levels[0]!.differs);
  return { levels, missShare: scores.missShare.value };
}

async function compare(made: readonly Judged[]) {
  const page = await pageSays(made);
  const record = recordSays(made);
  expect(record.levels).toEqual(page);
  // The page weighs every Question alike; a batch drawn unevenly weighs the same Questions.
  const weight = (keys: readonly string[]) =>
    keys.reduce((sum, key) => sum + made[Number(key.slice(3)) - 1]!.weight, 0);
  const low = page[0]!;
  if (low.taken.length) expect(record.missShare).toBeCloseTo((100 * weight(low.differs)) / weight(low.taken), 9);
  else expect(record.missShare).toBeNull();
}

const one = (more: Partial<Judged>): Judged => ({ touches: 'easy', sure: 90, took: true, weight: 1, ...more });

it('decides what the page’s accuracy decides at each level, on one Question of each kind', async () => {
  await compare([
    one({ took: false }),
    one({ sure: 69, took: false }),
    one({ sure: 70 }),
    one({ touches: 'dev', took: false }),
    one({ touches: 'live', missing: 'a backup', took: false }),
    one({ touches: 'yours', took: false }),
  ]);
  await compare([one({ touches: 'live', weight: 2 }), one({ took: false, weight: 0.25 }), one({ weight: 1.75 })]);
});

// The product only takes `missing` with a live change.
const judged = fc
  .record(
    {
      touches: fc.constantFrom<Judged['touches']>('easy', 'dev', 'live', 'yours'),
      sure: fc.oneof(fc.integer({ min: 0, max: 100 }), fc.constantFrom(69, 70)),
      missing: fc.constantFrom('a backup'),
      took: fc.boolean(),
      weight: fc.constantFrom(0.25, 1, 1.75),
    },
    { requiredKeys: ['touches', 'sure', 'took', 'weight'] },
  )
  .map(({ missing, ...rest }): Judged => (missing && rest.touches === 'live' ? { ...rest, missing } : rest));

it('agrees with the page’s accuracy on any judgements, weighted or not', async () => {
  await fc.assert(fc.asyncProperty(fc.array(judged, { minLength: 1, maxLength: 6 }), compare), {
    seed: 20261118,
    numRuns: 30,
  });
});
