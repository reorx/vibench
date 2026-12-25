import { describe, expect, it } from '@vibench/test-kit';
import type { ToolResult } from '../src/index.ts';
import { deputyWorld, MIN, question, type DeputyWorld } from './support/deputy.ts';
import { fc, runs } from './support/property.ts';

// kb/plans/2026-12-24-autopilot/deputy.md: whatever the order of asking, judging, answering, cancelling, switching,
// failing and waiting, the deputy decides no more than it may, and everyone is told once. What it may is written here
// again by the script's own records (what was judged and answered), not read through components/deputy.ts.

const JUDGE_MS = 5 * MIN;
const HOUR = 60 * MIN;
/** The line of the plan, on purpose not DEPUTY_LINE. */
const LINE = 70;
const USER = 'user-1';

type Pick = { at: number; option: 'a' | 'b' };
type Action =
  | { do: 'ask'; recommend: ('a' | 'b')[] }
  | { do: 'judge'; of: { at: number; leave: boolean; sure: number }[] }
  | { do: 'answer'; group: number; picks: Pick[]; change: boolean }
  | { do: 'cancel'; at: number }
  | { do: 'end turn'; error: boolean }
  | { do: 'switch'; on: boolean }
  | { do: 'speak' | 'router' | 'send' | 'stuck' | 'night' | 'restart' };

const at = fc.nat({ max: 11 });
const option = fc.constantFrom('a' as const, 'b' as const);
const leave = fc.nat({ max: 3 }).map((n) => n === 0);
const ask: fc.Arbitrary<Action> = fc.record({
  do: fc.constant('ask' as const),
  recommend: fc.array(option, { minLength: 1, maxLength: 3 }),
});
const action: fc.Arbitrary<Action> = fc.oneof(
  { weight: 5, arbitrary: ask },
  {
    weight: 8,
    arbitrary: fc.record({
      do: fc.constant('judge' as const),
      of: fc.uniqueArray(
        fc.record({ at, leave, sure: fc.oneof(fc.constantFrom(69, 70, 71, 95), fc.nat({ max: 100 })) }),
        { minLength: 1, maxLength: 3, selector: (judged) => judged.at },
      ),
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constant('answer' as const),
      group: at,
      picks: fc.uniqueArray(fc.record({ at, option }), { maxLength: 3, selector: (picked) => picked.at }),
      change: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('cancel' as const), at }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('end turn' as const), error: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('switch' as const), on: fc.boolean() }) },
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constantFrom(
        ...(['speak', 'router', 'send', 'stuck', 'night', 'restart'] as const satisfies Action['do'][]),
      ),
    }),
  },
);
/** Autopilot comes on after a group was asked, the notice of which is sent by then or not. */
const late: fc.Arbitrary<Action[]> = fc.tuple(ask, fc.boolean()).map(([asked, sent]) => [
  { do: 'switch', on: false },
  asked,
  ...(sent ? [{ do: 'send' } as const] : []),
  { do: 'switch', on: true },
]);
const actions: fc.Arbitrary<Action[]> = fc
  .array(fc.oneof({ weight: 7, arbitrary: action.map((one) => [one]) }, { weight: 1, arbitrary: late }), {
    minLength: 4,
    maxLength: 24,
  })
  .map((parts) => parts.flat());

/** What the script knows of a Question from what it did itself. */
interface Known {
  recommend: string;
  group: number;
  /** The judgement that reached it while the deputy looked at it. */
  judged?: { leave: boolean; sure: number };
  /** The user's last answer to it, or that they skipped it. */
  answered?: string;
  /** It was seen waiting for the user after the deputy had left it. */
  left?: boolean;
}

function script(t: DeputyWorld) {
  const known = new Map<number, Known>();
  /**
   * By group: the first and how many of those that waited for the user when the deputy was through with it, or when it
   * was asked. Once sent it stays so, whatever is looked at again.
   */
  const told = new Map<number, [first: number, count: number]>();
  const sent = new Set<number>();
  /** The groups the deputy looked at after the last thing done. */
  let looked = new Set<number>();
  let on = true;

  const active = () => t.deputy()?.status === 'active';
  const numbers = () => [...known.keys()];
  const one = <T>(from: readonly T[], n: number): T | undefined => (from.length ? from[n % from.length] : undefined);
  const open = (n: number) => t.questions().find((question) => question.n === n)!.status === 'open';
  const looksAt = (n: number) => {
    const { status, deputy } = t.questions().find((question) => question.n === n)!;
    return status === 'open' && deputy?.state === 'judging';
  };

  const run = async (act: Action) => {
    switch (act.do) {
      case 'ask': {
        const first = known.size + 1;
        t.did('ask_user', { questions: act.recommend.map((recommend, i) => ({ ...question(first + i), recommend })) });
        const group = t.questions().at(-1)!.askedEntry!;
        act.recommend.forEach((recommend, i) => known.set(first + i, { recommend, group }));
        break;
      }
      case 'judge': {
        if (!active()) return;
        const sessionId = await t.up();
        const judged = act.of.flatMap(({ at: n, ...judgement }) => {
          // Mostly what it was asked; now and then one it has no say in.
          const looked = numbers().filter(looksAt);
          const picked = one(n % 4 && looked.length ? looked : numbers(), n);
          return picked === undefined ? [] : [{ n: picked, ...judgement }];
        });
        const once = [...new Map(judged.map((judgement) => [judgement.n, judgement])).values()];
        if (!once.length) return;
        const looked = once.filter(({ n }) => looksAt(n));
        const result: ToolResult = t.judge(
          once.map(({ n, ...judgement }) => ({ id: `Q${n}`, ...judgement })),
          sessionId,
        );
        if (result.ok) for (const { n, leave, sure } of looked) known.get(n)!.judged = { leave, sure };
        break;
      }
      case 'answer': {
        const group = one([...new Set([...known.values()].map((question) => question.group))], act.group);
        if (group === undefined) return;
        const of = numbers().filter((n) => known.get(n)!.group === group);
        const picks = new Map(act.picks.map(({ at: n, option: name }) => [one(of, n)!, name]));
        const theirs = [...picks].filter(([n]) => {
          const { status, answeredBy } = t.questions().find((question) => question.n === n)!;
          return status === 'open' || answeredBy === 'deputy';
        });
        const skipped = act.change ? [] : of.filter((n) => open(n) && !looksAt(n) && !picks.has(n));
        try {
          t.w.coordinators.answerGroup(
            t.id,
            group,
            [...picks].map(([n, name]) => ({ n, option: name })),
            USER,
            undefined,
            act.change,
          );
        } catch {
          return;
        }
        for (const [n, name] of theirs) known.get(n)!.answered = name;
        for (const n of skipped) known.get(n)!.answered = 'skipped';
        break;
      }
      case 'cancel': {
        const n = one(numbers(), act.at);
        if (n !== undefined) t.call('cancel_question', { id: `Q${n}`, reason: 'Not needed.' });
        break;
      }
      case 'end turn':
        if (!active()) return;
        await t.up();
        if (t.inputs().length) await t.finish('', act.error ? 'error' : 'completed');
        break;
      case 'switch':
        t.set({ on: act.on });
        on = act.on;
        break;
      case 'speak':
        if (active()) t.speak('And this one?');
        break;
      case 'router':
        await t.answer();
        break;
      case 'restart':
        await t.w.restart();
        break;
      case 'send':
        await t.w.tick(MIN);
        for (const { id, payload } of t.questionNotices()) {
          const now = t.w.clock.now();
          if (t.w.coordinators.notices.check(t.id, id, now) !== 'live') continue;
          const { askedEntry } = payload as { askedEntry: number };
          expect(numbers().filter((n) => known.get(n)!.group === askedEntry && looksAt(n))).toEqual([]);
          t.w.coordinators.notices.settle(t.id, id, 'delivered', now);
          sent.add(askedEntry);
        }
        break;
      case 'stuck':
        await t.w.tick(JUDGE_MS);
        break;
      case 'night':
        // The Router answers through the night: one that is stuck asks nothing and hears nothing.
        for (let hour = 0; hour < 10; hour++) {
          await t.answer();
          await t.w.tick(HOUR);
        }
        break;
    }
    await t.w.settle();
  };

  /** Everything that must hold whatever was done. act: the last thing. */
  const check = (act: Action) => {
    const rows = t.questions();
    expect(rows.map(({ n }) => n)).toEqual(numbers());
    for (const row of rows) {
      const { n, status, answeredBy, answer, deputy } = row;
      const question = known.get(n)!;
      const judging = status === 'open' && deputy?.state === 'judging';
      // Off, it looks at nothing; on, for no longer than its time.
      if (judging) expect([on, act.do]).toEqual([true, expect.not.stringMatching(/^(stuck|night)$/)]);
      if (answeredBy === 'deputy') {
        expect(question.judged).toBeDefined();
        const { leave, sure } = question.judged!;
        expect({ status, answer, leave, sure: sure >= LINE, left: question.left, answered: question.answered }).toEqual(
          {
            ...{ status: 'answered', answer: { option: question.recommend }, leave: false, sure: true },
            ...{ left: undefined, answered: undefined },
          },
        );
      }
      if (question.answered !== undefined)
        expect([answeredBy, status, answer?.option]).toEqual(
          question.answered === 'skipped' ? [USER, 'skipped', undefined] : [USER, 'answered', question.answered],
        );
      // Left to them, it is theirs for ever.
      if (question.left && status === 'open') expect(deputy?.state).toBe('left');
      if (status === 'open' && deputy?.state === 'left') question.left = true;
    }
    const looks = new Set<number>();
    for (const group of new Set([...known.values()].map((question) => question.group))) {
      const open = rows.filter((row) => row.askedEntry === group && row.status === 'open');
      if (open.some(({ deputy }) => deputy?.state === 'judging')) looks.add(group);
      else if (open.length && (!told.has(group) || (looked.has(group) && !sent.has(group))))
        told.set(group, [open[0]!.n, open.length]);
    }
    looked = looks;
    const notices = t.questionNotices().map(({ ref, payload }) => {
      const { question: text, count, askedEntry } = payload as { question: string; count: number; askedEntry: number };
      expect(text).toBe(`Question ${ref.slice(1)}?`);
      return [askedEntry, [Number(ref.slice(1)), count]] as const;
    });
    expect(notices.toSorted(([a], [b]) => a - b)).toEqual([...told].toSorted(([a], [b]) => a - b));
  };

  return { known, sent, run, check };
}

/** Every Question named as taken by the deputy in what the Router was sent, as often as it is there. */
function heard(texts: readonly string[]): number[] {
  return texts
    .flatMap((text) => [...text.matchAll(/^Q(\d+)\nOption: .*\nWhy: .* \(\d+% sure\)$/gm)])
    .map((match) => Number(match[1]))
    .toSorted((a, b) => a - b);
}

describe('the deputy, whatever happens in whatever order', () => {
  it('takes only the recommended option, only what it is sure of and only with autopilot on; all are told once', async () => {
    let taken = 0;
    let left = 0;
    let delivered = 0;
    await fc.assert(
      fc.asyncProperty(actions, async (acts) => {
        const t = await deputyWorld({ deputyJudgeMs: JUDGE_MS });
        const { known, sent, run, check } = script(t);
        const before = t.router.sent.length;
        for (const act of acts) {
          await run(act);
          check(act);
        }
        for (let i = 0; i < 4; i++) await t.answer();
        const decided = t.records('question_decided').flatMap(({ content }) => {
          const { decided: of } = content as { decided: { n: number }[] };
          return of.map(({ n }) => n);
        });
        // The Router hears of each once, and the user finds each on the Question, whoever has it now.
        // A batch that is tried again is the same telling.
        const batches = new Map(t.router.sent.slice(before).map(({ batch, text }) => [batch, text]));
        expect(heard([...batches.values()])).toEqual(decided.toSorted((a, b) => a - b));
        expect(new Set(decided).size).toBe(decided.length);
        // It could always be asked. (The scripted Router's late reports after a night are logged too.)
        expect(t.logged().filter((message) => message.includes('deputy'))).toEqual([]);
        taken += decided.length;
        left += [...known.values()].filter((question) => question.left).length;
        delivered += sent.size;
      }),
      { numRuns: runs(80) },
    );
    // Not true for want of anything to look at.
    expect(taken).toBeGreaterThan(20);
    expect(left).toBeGreaterThan(20);
    expect(delivered).toBeGreaterThan(20);
  }, 60_000);

  it('a Question it leaves waits as long as it takes: no night answers it', async () => {
    const judgement = fc.oneof(
      fc.record({ leave: fc.constant(true), sure: fc.nat({ max: 100 }) }),
      fc.record({ leave: fc.boolean(), sure: fc.nat({ max: LINE - 1 }) }),
      fc.constant(null),
    );
    await fc.assert(
      fc.asyncProperty(judgement, fc.integer({ min: 1, max: 72 }), async (judged, hours) => {
        const t = await deputyWorld({ deputyJudgeMs: JUDGE_MS });
        await t.ask(1);
        await t.look(judged ? [{ id: 'Q1', ...judged }] : []);
        for (let hour = 0; hour < hours; hour++) await t.w.tick(HOUR);
        const why = judged ? 'Because of Q1.' : null;
        expect(t.questions()).toMatchObject([
          { status: 'open', answer: null, deputy: { state: 'left', why, sure: judged?.sure ?? null } },
        ]);
        expect(t.told()).toEqual([['Question 1?', 1]]);
        t.w.coordinators.answerGroup(t.id, t.questions()[0]!.askedEntry!, [{ n: 1, option: 'b' }], USER);
        expect(t.questions()).toMatchObject([{ status: 'answered', answer: { option: 'b' }, answeredBy: USER }]);
      }),
      { numRuns: runs(25) },
    );
  }, 60_000);
});
