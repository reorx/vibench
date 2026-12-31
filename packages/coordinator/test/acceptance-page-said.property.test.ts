import { describe, expect, it } from '@vibench/test-kit';
import type { AcceptancePage, SayOptions } from '../src/index.ts';
import { item, pageOf, planPageOf, submitPage } from './support/pages.ts';
import { fc, runs } from './support/property.ts';
import { reviewWorld, type ReviewWorld } from './support/reviews.ts';

// 「你上次说」 (verification-evidence.md, PRD point 7): whatever was submitted, written, given LGTM, shelved or
// cancelled, a version shows every word the user wrote on those before it, as written, until they wrote on a later
// one or gave LGTM without a word; and says so of an item that is gone, and which passage of which file one is on.
// Told here comment by comment, from what
// the test did, while the package reads it from the Thread message by message.

const IDS = ['C2', 'C3', 'C4', 'C5'];
/** The plan that goes along with a plan page, by its path there. */
const PLAN = 'plan/new.md';

/** An item by its place, the whole page, or a passage of the main file or of the plan. */
type On = number | 'page' | 'main' | 'plan';

type Step =
  | { op: 'submit'; items: string[]; other: boolean }
  | { op: 'comment' | 'lgtm' | 'shelve'; back: number; on: On[]; also: number | null }
  | { op: 'cancel' }
  | { op: 'batch' };

const on = (minLength: number) =>
  fc.array(
    fc.oneof(
      { weight: 3, arbitrary: fc.nat({ max: IDS.length }) },
      { weight: 2, arbitrary: fc.constantFrom<On>('page', 'main', 'plan') },
    ),
    { minLength, maxLength: 3 },
  );
const spoken = (op: 'comment' | 'lgtm' | 'shelve', least: number) =>
  fc.record({ op: fc.constant(op), back: fc.nat({ max: 2 }), on: on(least), also: fc.option(fc.nat({ max: 2 })) });
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      op: fc.constant('submit' as const),
      items: fc.subarray(IDS),
      other: fc.boolean(),
    }),
  },
  { weight: 5, arbitrary: spoken('comment', 1) },
  { weight: 2, arbitrary: spoken('lgtm', 0) },
  { weight: 1, arbitrary: spoken('shelve', 0) },
  { weight: 1, arbitrary: fc.constant({ op: 'cancel' as const }) },
  { weight: 1, arbitrary: fc.constant({ op: 'batch' as const }) },
) as fc.Arbitrary<Step>;

interface Written {
  version: number;
  item: string | null;
  quote: string | null;
  file: string | null;
  text: string;
}
interface Message {
  seq: number;
  verdict: 'read' | 'lgtm' | 'shelved' | null;
  /** The version the verdict is on. */
  version: number;
  written: Written[];
}

/** What stands of it before the eyes of whoever opens this version. */
function standing(messages: Message[], pages: AcceptancePage[], version: number) {
  return messages.flatMap((message, i) =>
    message.written
      .filter((words) => words.version < version)
      .filter(
        (words) =>
          !messages.slice(i + 1).some((later) => {
            if (later.verdict === 'shelved') return false;
            if (later.verdict && !later.written.length)
              return later.version >= words.version && later.version < version;
            return later.written.some((each) => each.version > words.version && each.version < version);
          }),
      )
      .map((words) => {
        const titled = pages[words.version - 1]!.items.find((each) => each.id === words.item);
        return {
          entry: message.seq,
          artifact: `A1-${words.version}`,
          item: titled ? { id: titled.id, title: titled.title } : null,
          missing: !!titled && !pages[version - 1]!.items.some((each) => each.id === words.item),
          quote: words.quote,
          file: words.file,
          text: words.text,
        };
      }),
  );
}

const quietly = <T>(what: () => T): T | undefined => {
  try {
    return what();
  } catch {
    return undefined;
  }
};

async function submit(t: ReviewWorld, pages: AcceptancePage[], items: string[], plan: boolean): Promise<string> {
  const n = pages.length + 1;
  // Titled anew each time: what they wrote on is named as it was then.
  const held = items.map((id) => item(id, plan ? 'planned' : 'done', { title: `${id} in version ${n}` }));
  const page = plan ? planPageOf(...held) : pageOf(...held);
  pages.push({ ...page, summary: `Version ${n}` });
  const result = await submitPage(t, pages.at(-1));
  expect(result).toMatchObject({ ok: true });
  return result.ok ? result.text : '';
}

describe('what the user said last time (property, fixed seed)', () => {
  it('stands word for word in every version after, until they wrote on a later one or gave LGTM', async () => {
    const seen = {
      shown: 0,
      missing: 0,
      onMain: 0,
      onPlan: 0,
      settledByLgtm: 0,
      settledByWords: 0,
      cancelled: 0,
      shelved: 0,
    };
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 12, maxLength: 24 }), async (steps) => {
        for (const plan of [true, false]) {
          const t = await reviewWorld();
          const { w, id } = t;
          const pages: AcceptancePage[] = [];
          let messages: Message[] = [];
          let words = 0;
          await submit(t, pages, IDS, plan);
          t.say({}, 'Go on.');
          for (const each of steps) {
            if (each.op === 'batch') await t.answer();
            else if (each.op === 'submit') {
              if (each.other) await t.submit('notes.md');
              const text = await submit(t, pages, each.items, plan);
              const gone = standing(messages, pages, pages.length).filter((said) => said.missing);
              const told = new Set(
                gone.map(
                  ({ item, artifact }) =>
                    `The user commented on ${item!.id} in ${artifact}. A1-${pages.length} has no ${item!.id}.`,
                ),
              );
              expect(text.split('\n').filter((line) => line.startsWith('The user commented on '))).toEqual([...told]);
            } else if (each.op === 'cancel') {
              const last = messages.at(-1);
              if (last && quietly(() => (w.coordinators.cancelMessage(id, last.seq), true))) {
                messages = messages.slice(0, -1);
                seen.cancelled++;
              }
            } else {
              const at = (back: number) => Math.max(1, pages.length - back);
              const read = !plan && each.op === 'lgtm';
              const version = read ? pages.length : at(each.back);
              const written = (read ? [] : each.on).map((which, i): Written => {
                // Now and then the second of them is on another version than the first.
                const on = i === 1 && each.also !== null ? at(each.also) : version;
                const { items } = pages[on - 1]!;
                const quoted = which === 'main' || which === 'plan';
                return {
                  version: on,
                  item: typeof which === 'number' ? items[which % items.length]!.id : null,
                  quote: quoted ? `第 ${words} 段\n $& {{x}} ` : null,
                  file: which === 'plan' && plan ? PLAN : null,
                  text: '',
                };
              });
              for (const one of written) one.text = `意见 ${++words}\n $& {{x}} `;
              const refs = written.map(({ version, item, quote, file, text }) => ({
                to: `A1-${version}`,
                ...(item !== null && { item }),
                ...(quote !== null && { quote }),
                ...(file !== null && { file }),
                text,
              })) as SayOptions['refs'];
              const verdict = read
                ? 'read'
                : each.op === 'comment' || !plan
                  ? null
                  : each.op === 'lgtm'
                    ? 'lgtm'
                    : 'shelved';
              if (verdict) t.request([`A1-${version}`]);
              const review = verdict ? [{ artifact: `A1-${version}`, verdict } as const] : undefined;
              const seq = quietly(() => t.say({ refs, ...(review && { review }) }));
              if (read || each.op === 'comment') expect(seq).toBeDefined();
              if (seq !== undefined) messages.push({ seq, verdict, version, written });
              if (seq !== undefined && verdict === 'shelved') seen.shelved++;
            }
            for (let version = 1; version <= pages.length; version++) {
              const said = w.coordinators.artifactPage(id, `A1-${version}`)!.said;
              const expected = standing(messages, pages, version);
              expect(said.map(({ at: _, images: __, spot: ___, ...rest }) => rest)).toEqual(expected);
              seen.shown += expected.length;
              seen.missing += expected.filter((each) => each.missing).length;
              seen.onMain += expected.filter((each) => each.quote !== null && each.file === null).length;
              seen.onPlan += expected.filter((each) => each.file !== null).length;
              const before = messages.flatMap((message) =>
                message.written.filter((each) => each.version < version && message.verdict !== 'shelved'),
              );
              if (before.length > expected.length) {
                const lgtm = messages.some((each) => each.verdict === 'lgtm' && !each.written.length);
                seen[lgtm ? 'settledByLgtm' : 'settledByWords']++;
              }
            }
          }
        }
      }),
      // Few and long: a new world costs as much as a dozen steps in it.
      { numRuns: runs(12) },
    );
    // The draws got to everything there is to get wrong.
    for (const [what, times] of Object.entries(seen)) expect(times, what).toBeGreaterThan(5);
  });
});
