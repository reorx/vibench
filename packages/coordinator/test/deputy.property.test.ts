import { describe, expect, it } from '@vibench/test-kit';
import { settle } from '../src/components/deputy.ts';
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
  | { do: 'judge'; of: { at: number; touches: 'easy' | 'yours' | 'dev' | 'live'; sure: number }[] }
  | { do: 'answer'; group: number; picks: Pick[]; change: boolean }
  | { do: 'cancel'; at: number }
  | { do: 'end turn'; error: boolean }
  | { do: 'switch'; on: boolean; level?: 'low' | 'mid' | 'high' }
  | { do: 'speak' | 'router' | 'send' | 'stuck' | 'night' | 'restart' };

const at = fc.nat({ max: 11 });
const option = fc.constantFrom('a' as const, 'b' as const);
const touches = fc.constantFrom('easy' as const, 'easy' as const, 'yours' as const, 'live' as const, 'dev' as const);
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
        fc.record({ at, touches, sure: fc.oneof(fc.constantFrom(69, 70, 71, 95), fc.nat({ max: 100 })) }),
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
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('switch' as const),
      on: fc.boolean(),
      level: fc.constantFrom('low' as const, 'mid' as const, 'high' as const),
    }),
  },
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
const late: fc.Arbitrary<Action[]> = fc
  .tuple(ask, fc.boolean())
  .map(([asked, sent]) => [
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
  judged?: { touches: 'easy' | 'yours' | 'dev' | 'live'; sure: number };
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
  let level = 'low';
  let raised = false;
  const takenAt = new Map<number, string>();

  const active = () => t.deputy()?.status === 'active';
  const numbers = () => [...known.keys()];
  const one = <T>(from: readonly T[], n: number): T | undefined => (from.length ? from[n % from.length] : undefined);

  const run = async (act: Action) => {
    raised = false;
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
        const looking = t
          .questions()
          .filter((q) => q.status === 'open' && q.deputy?.state === 'judging')
          .map((q) => q.n);
        const judged = act.of.flatMap(({ at: n, ...judgement }) => {
          // Mostly what it was asked; now and then one it has no say in.
          const picked = one(n % 4 && looking.length ? looking : numbers(), n);
          return picked === undefined ? [] : [{ n: picked, ...judgement }];
        });
        const once = [...new Map(judged.map((judgement) => [judgement.n, judgement])).values()];
        if (!once.length) return;
        const looked = once.filter(({ n }) => looking.includes(n));
        const result: ToolResult = t.judge(
          once.map(({ n, ...judgement }) => ({ id: `Q${n}`, ...judgement })),
          sessionId,
        );
        if (result.ok) for (const { n, touches, sure } of looked) known.get(n)!.judged = { touches, sure };
        break;
      }
      case 'answer': {
        const group = one([...new Set([...known.values()].map((question) => question.group))], act.group);
        if (group === undefined) return;
        const of = numbers().filter((n) => known.get(n)!.group === group);
        const picks = new Map(act.picks.map(({ at: n, option: name }) => [one(of, n)!, name]));
        const rows = t.questions().filter((q) => q.askedEntry === group);
        const theirs = [...picks].filter(([n]) => {
          const { status, answeredBy } = rows.find((question) => question.n === n)!;
          return status === 'open' || answeredBy === 'deputy';
        });
        const skipped = act.change
          ? []
          : rows.filter((q) => q.status === 'open' && q.deputy?.state !== 'judging' && !picks.has(q.n)).map((q) => q.n);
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
        const order = ['off', 'low', 'mid', 'high'];
        raised = act.on && order.indexOf(act.level ?? 'low') > order.indexOf(level);
        level = act.on ? (act.level ?? 'low') : 'off';
        t.set({ level: act.on ? (act.level ?? 'low') : 'off' });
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
          expect(
            t
              .questions()
              .filter((q) => q.askedEntry === askedEntry && q.status === 'open' && q.deputy?.state === 'judging'),
          ).toEqual([]);
          t.w.coordinators.notices.settle(t.id, id, 'delivered', now);
          sent.add(askedEntry);
        }
        break;
      case 'stuck':
        await t.w.tick(JUDGE_MS);
        break;
      case 'night':
        // The Router answers through the night: one that is stuck asks nothing and hears nothing.
        for (const hours of [1, 9]) {
          await t.answer();
          await t.w.tick(hours * HOUR);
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
        const { touches, sure } = question.judged!;
        if (!takenAt.has(n)) takenAt.set(n, level);
        const when = takenAt.get(n);
        expect(when).not.toBe('off');
        expect(touches).not.toBe('yours');
        if (touches === 'live') expect([when, deputy?.missing]).toEqual(['high', undefined]);
        if (when === 'low') expect([touches, sure >= LINE]).toEqual(['easy', true]);
        expect([status, answer, question.answered]).toEqual(['answered', { option: question.recommend }, undefined]);
      }
      if (question.answered !== undefined)
        expect([answeredBy, status, answer?.option]).toEqual(
          question.answered === 'skipped' ? [USER, 'skipped', undefined] : [USER, 'answered', question.answered],
        );
      if (status === 'open' && deputy?.state === 'left') question.left = true;
    }
    const looks = new Set<number>();
    for (const group of new Set([...known.values()].map((question) => question.group))) {
      const open = rows.filter((row) => row.askedEntry === group && row.status === 'open');
      if (open.some(({ deputy }) => deputy?.state === 'judging')) looks.add(group);
      else if (open.length && (!told.has(group) || ((looked.has(group) || raised) && !sent.has(group))))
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
  it('never takes yours or an incomplete live change, and never returns a second time', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('off' as const, 'low' as const, 'mid' as const, 'high' as const),
        fc.nat({ max: 100 }),
        fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
        fc.boolean(),
        (level, sure, missing, again) => {
          expect(settle(level, { touches: 'yours', sure }, again)).toBe('leave');
          const result = settle(level, { touches: 'live', sure, missing }, again);
          expect(result === 'take').toBe(level === 'high' && !missing);
          expect(result === 'return').toBe(level === 'high' && !!missing && !again);
        },
      ),
    );
  });

  it('takes only the recommended option, only at the right level and only with autopilot on; all are told once', async () => {
    let taken = 0;
    let left = 0;
    let delivered = 0;
    await fc.assert(
      fc.asyncProperty(actions, async (acts) => {
        const t = await deputyWorld({ deputyJudgeMs: JUDGE_MS });
        const { known, sent, run, check } = script(t);
        const before = t.router.sent.length;
        // Start each random walk with both a decision and a pending Question, so even a
        // short sequence exercises delivery, overrides and raises on a populated group.
        const initial: Action[] = [
          { do: 'ask', recommend: ['a', 'b'] },
          {
            do: 'judge',
            of: [
              { at: 0, touches: 'easy', sure: 70 },
              { at: 1, touches: 'dev', sure: 60 },
            ],
          },
          { do: 'send' },
        ];
        for (const act of [...initial, ...acts]) {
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
      { numRuns: runs(25) },
    );
    // Not true for want of anything to look at.
    expect(taken).toBeGreaterThan(20);
    expect(left).toBeGreaterThan(20);
    expect(delivered).toBeGreaterThan(20);
  }, 60_000);

  it('a Question it leaves waits as long as it takes: no night answers it', async () => {
    const judgement = fc.oneof(
      fc.record({ touches: fc.constant('yours' as const), sure: fc.nat({ max: 100 }) }),
      fc.record({ touches, sure: fc.nat({ max: LINE - 1 }) }),
      fc.constant(null),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(judgement, { minLength: 5, maxLength: 5 }),
        fc.integer({ min: 1, max: 72 }),
        async (judged, hours) => {
          const t = await deputyWorld({ deputyJudgeMs: JUDGE_MS });
          await t.ask(judged.length);
          await t.look(judged.flatMap((j, i) => (j ? [{ id: 'Q' + (i + 1), ...j }] : [])));
          await t.w.tick(hours * HOUR);
          expect(t.questions()).toMatchObject(
            judged.map((j, i) => ({
              status: 'open',
              answer: null,
              deputy: { state: 'left', why: j ? 'Because of Q' + (i + 1) + '.' : null, sure: j?.sure ?? null },
            })),
          );
          expect(t.told()).toEqual([['Question 1?', judged.length]]);
          t.w.coordinators.answerGroup(
            t.id,
            t.questions()[0]!.askedEntry!,
            judged.map((_, i) => ({ n: i + 1, option: 'b' })),
            USER,
          );
          expect(t.questions()).toMatchObject(
            judged.map(() => ({ status: 'answered', answer: { option: 'b' }, answeredBy: USER })),
          );
        },
      ),
      { numRuns: runs(5) },
    );
  }, 60_000);
});
