import { describe, expect, it } from '@vibench/test-kit';
import type { AcceptancePage, SayOptions } from '../src/index.ts';
import { item, planPageOf, submitPage } from './support/pages.ts';
import { fc, runs } from './support/property.ts';
import { reviewWorld } from './support/reviews.ts';

// What the user has not judged stays for them (reporting-results.md, PRD point 3): whatever was submitted, written,
// given LGTM, shelved or cancelled, a new version is told of exactly the items the one before had for the user to
// judge, which nothing they wrote on it points at and no LGTM on it covers, and which are now gone or no longer for
// them. Told here from what the test did.

const IDS = ['C2', 'C3', 'C4', 'C5'];
const RESULTS = ['needs_user', 'needs_user', 'needs_user', 'planned', 'unsure', null] as const;

type Step =
  | { op: 'submit'; results: (typeof RESULTS)[number][]; other: boolean }
  | { op: 'comment' | 'lgtm' | 'shelve'; back: number; on: (number | null)[]; also: number | null }
  | { op: 'cancel' }
  | { op: 'batch' };

const spoken = (op: 'comment' | 'lgtm' | 'shelve', minLength: number) =>
  fc.record({
    op: fc.constant(op),
    back: fc.constantFrom(0, 0, 0, 1),
    on: fc.array(fc.option(fc.nat({ max: IDS.length }), { freq: 5 }), { minLength, maxLength: 2 }),
    also: fc.option(fc.constantFrom(0, 1)),
  });
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      op: fc.constant('submit' as const),
      results: fc.array(fc.constantFrom(...RESULTS), { minLength: IDS.length, maxLength: IDS.length }),
      other: fc.boolean(),
    }),
  },
  { weight: 5, arbitrary: spoken('comment', 1) },
  { weight: 1, arbitrary: spoken('lgtm', 0) },
  { weight: 1, arbitrary: spoken('shelve', 0) },
  { weight: 1, arbitrary: fc.constant({ op: 'cancel' as const }) },
  { weight: 1, arbitrary: fc.constant({ op: 'batch' as const }) },
) as fc.Arbitrary<Step>;

interface Message {
  seq: number;
  /** The version given LGTM. */
  lgtm: number | null;
  written: { version: number; item: string | null }[];
}

const quietly = <T>(what: () => T): T | undefined => {
  try {
    return what();
  } catch {
    return undefined;
  }
};

const drawnPage = (results: (typeof RESULTS)[number][], n: number): AcceptancePage => {
  // At most three are for the user.
  const left = { needs_user: 3 };
  return planPageOf(
    ...results.flatMap((result, i) => {
      if (result === null) return [];
      const kept = result === 'needs_user' && left.needs_user-- <= 0 ? 'planned' : result;
      return [
        item(IDS[i]!, kept, { title: `${IDS[i]} in version ${n}`, ...(kept === 'unsure' && { note: 'To check' }) }),
      ];
    }),
  );
};

const flagged = (page: AcceptancePage) =>
  page.items.filter(({ result }) => result === 'needs_user').map(({ id }) => id);

/** The items a reply of submit_artifact names, and the version it names them of. */
const reminded = (text: string) =>
  [...text.matchAll(/^(.+) (?:was|were) for the user to judge in (A\d+-\d+), /gm)].map(([, items, version]) => ({
    items: items!.split(/, | and /),
    version,
  }));

describe('what the user has not judged (property, fixed seed)', () => {
  it('is named to the Worker that leaves it out or no longer marks it for them, and nothing else is', async () => {
    const seen = { gone: 0, unmarked: 0, several: 0, kept: 0, written: 0, lgtm: 0, shelved: 0, cancelled: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 16, maxLength: 28 }), async (steps) => {
        const t = await reviewWorld();
        const { w, id } = t;
        const pages: AcceptancePage[] = [];
        let messages: Message[] = [];
        const submit = async (results: (typeof RESULTS)[number][]) => {
          const n = pages.length + 1;
          const page = { ...drawnPage(results, n), summary: `Version ${n}` };
          pages.push(page);
          const result = await submitPage(t, page);
          expect(result).toMatchObject({ ok: true });
          return result.ok ? result.text : '';
        };
        expect(reminded(await submit(['needs_user', 'needs_user', 'planned', null]))).toEqual([]);
        t.say({}, 'Go on.');
        for (const each of steps) {
          if (each.op === 'batch') await t.answer();
          else if (each.op === 'cancel') {
            const last = messages.at(-1);
            if (last && quietly(() => (w.coordinators.cancelMessage(id, last.seq), true))) {
              messages = messages.slice(0, -1);
              seen.cancelled++;
            }
          } else if (each.op === 'submit') {
            if (each.other) await t.submit('notes.md');
            const before = pages.length;
            const text = await submit(each.results);
            const now = pages.at(-1)!;
            const wrote = (id: string) =>
              messages.some(({ written }) => written.some(({ version, item }) => version === before && item === id));
            const approved = messages.some(({ lgtm }) => lgtm === before);
            const open = flagged(pages[before - 1]!);
            const left = open.filter((id) => !approved && !wrote(id) && !flagged(now).includes(id));
            expect(reminded(text)).toEqual(left.length ? [{ items: left, version: `A1-${before}` }] : []);
            for (const id of left) seen[now.items.some((each) => each.id === id) ? 'unmarked' : 'gone']++;
            if (left.length > 1) seen.several++;
            for (const id of open.filter((id) => !left.includes(id)))
              seen[approved ? 'lgtm' : wrote(id) ? 'written' : 'kept']++;
          } else {
            const at = (back: number) => Math.max(1, pages.length - back);
            const version = at(each.back);
            const written = each.on.map((which, i) => {
              // Now and then the second of them is on another version than the first.
              const on = i === 1 && each.also !== null ? at(each.also) : version;
              const { items } = pages[on - 1]!;
              return { version: on, item: which === null ? null : items[which % items.length]!.id };
            });
            const refs = written.map(({ version, item }) => ({
              to: `A1-${version}`,
              ...(item !== null && { item }),
              text: 'Shorter, please.',
            })) as SayOptions['refs'];
            const verdict = each.op === 'comment' ? null : each.op === 'lgtm' ? 'lgtm' : 'shelved';
            if (verdict) t.request([`A1-${version}`]);
            const review = verdict ? [{ artifact: `A1-${version}`, verdict } as const] : undefined;
            const seq = quietly(() => t.say({ refs, ...(review && { review }) }));
            if (each.op === 'comment') expect(seq).toBeDefined();
            if (seq === undefined) continue;
            messages.push({ seq, lgtm: verdict === 'lgtm' ? version : null, written });
            if (verdict === 'shelved') seen.shelved++;
          }
        }
      }),
      // Few and long: a new world costs as much as a dozen steps in it.
      { numRuns: runs(10) },
    );
    // The draws got to everything there is to get wrong.
    for (const [what, times] of Object.entries(seen)) expect(times, what).toBeGreaterThan(3);
  });
});
