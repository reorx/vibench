import { describe, expect, it } from '@vibench/test-kit';
import { entryBody } from '../src/composer/batch.ts';
import { patchQuestion } from '../src/store.ts';
import type { QuestionDeputy } from '../src/types.ts';
import { fc } from './support/property.ts';
import { scripted } from './support/world.ts';

const question = (n: number) => ({
  question: `Question ${n}?`,
  impact: 'The implementation waits.',
  options: [
    { name: 'a', description: 'First route' },
    { name: 'b', description: 'Second route' },
  ],
  recommend: 'a',
});

async function start() {
  const world = await scripted();
  const id = world.create();
  world.say(id, 'Start');
  await world.settle();
  const caller = world.router.unplayed()[0]!;
  const call = (tool: string, input: unknown) => world.coordinators.callTool(caller, tool, input);
  return { world, id, call };
}

async function firstGroup() {
  const { world, id, call } = await start();
  expect(call('ask_user', { questions: [question(1), question(2), question(3)] })).toMatchObject({
    ok: true,
    text: 'Q1, Q2, Q3',
  });
  const askedEntry = world.coordinators.questions(id)[0]!.askedEntry;
  return { world, id, call, askedEntry };
}

/** A group of three of which the deputy looks at some, left some to the user and took some (kb/plans/2026-12-24-autopilot/deputy.md). */
async function deputyGroup(states: ('judging' | 'left' | 'decided')[]) {
  const made = await firstGroup();
  const { world, id, askedEntry } = made;
  world.client.exec('delete from crd_notices');
  const at = world.clock.now().toISOString();
  const deputy: Record<(typeof states)[number], QuestionDeputy> = {
    judging: { state: 'judging', since: at },
    left: { state: 'left', why: 'It goes public.', sure: 40 },
    decided: { state: 'decided', why: 'As before.', sure: 88, entry: askedEntry },
  };
  states.forEach((state, i) => {
    patchQuestion(world.db, id, i + 1, { deputy: deputy[state] });
    if (state === 'decided')
      patchQuestion(world.db, id, i + 1, { status: 'answered', answer: { option: 'a' }, answeredBy: 'deputy' });
  });
  const answer = (items: { n: number; option?: string; text?: string }[], options?: { note?: string; change?: true }) => {
    world.clock.advance(1000);
    const seq = world.coordinators.answerGroup(id, askedEntry, items, 'alice', options?.note, options?.change);
    return world.coordinators.entry(id, seq)!;
  };
  const rows = () =>
    world.coordinators.questions(id).map(({ status, answer: given, answeredBy }) => [status, given, answeredBy]);
  const told = () =>
    world.client
      .prepare('select ref, payload from crd_notices order by id')
      .all()
      .map(({ ref, payload }) => [ref, (JSON.parse(String(payload)) as { count: number }).count]);
  return { ...made, answer, rows, told };
}
const TOOK = ['answered', { option: 'a' }, 'deputy'];
const OPEN = ['open', null, null];

describe('the user cancels only selected Questions', () => {
  it('writes one ordered event and leaves every other row untouched', async () => {
    await fc.assert(
      fc.asyncProperty(fc.subarray([3, 2, 1], { minLength: 1 }), async (numbers) => {
        const { world, id, askedEntry } = await firstGroup();
        const api = world.coordinators;
        const before = api.questions(id);
        const reason = '  过期了\n' + 'x'.repeat(2000) + '  ';
        const seq = api.cancelQuestions(id, askedEntry, numbers, reason);
        const links = before.filter((q) => numbers.includes(q.n)).map((q) => 'Q' + q.n);
        expect(api.entry(id, seq)).toMatchObject({
          kind: 'system.event',
          from: 'system',
          to: 'router',
          expects: 'act',
          links,
          content: { event: 'user_cancelled_questions', questions: links, reason },
        });
        const text = entryBody(world.db, api.entry(id, seq)!, 20);
        expect(text).toContain('The user cancelled ' + links.join(', '));
        expect(text).toContain('This authorizes no option and cancels no Task.');
        expect(text.endsWith(reason)).toBe(true);
        for (const q of before) {
          const row = api.question(id, q.n);
          if (numbers.includes(q.n))
            expect(row).toMatchObject({ status: 'cancelled', cancelledBy: 'user', cancelReason: reason });
          else expect(row).toEqual(q);
        }
        expect(() => api.cancelQuestions(id, askedEntry, numbers)).toThrow();
        expect(api.entry(id, seq + 1)).toBeFalsy();
      }),
      { seed: 241228, numRuns: 12 },
    );
  });

  it('rejects the entire stale set, permits judging, and keeps cancellation through later answers', async () => {
    const { world, id, askedEntry, answer } = await deputyGroup(['judging', 'decided', 'left']);
    const api = world.coordinators;
    const before = api.questions(id);
    for (const ns of [[], [1, 1], [1, 4], [1, 2]]) {
      expect(() => api.cancelQuestions(id, askedEntry, ns)).toThrow();
      expect(api.questions(id)).toEqual(before);
    }
    const seq = api.cancelQuestions(id, askedEntry, [1], '  ');
    expect(api.entry(id, seq)!.content).not.toHaveProperty('reason');
    expect(
      answer([
        { n: 1, option: 'a' },
        { n: 3, option: 'b' },
      ]).links,
    ).toEqual(['Q3']);
    expect(api.question(id, 1)).toMatchObject({ status: 'cancelled', cancelReason: null });
    expect(() => api.cancelQuestions(id, askedEntry, [3])).toThrow();
  });
});

describe('the user answers a group the deputy looks at', () => {
  it('one it still looks at is not skipped; the user is told of nothing until it is done', async () => {
    const { answer, rows, told } = await deputyGroup(['judging', 'left', 'left']);
    const entry = answer([{ n: 2, option: 'b' }]);
    expect(entry).toMatchObject({ links: ['Q2', 'Q3'], content: { answers: [{ n: 2, option: 'b' }, { n: 3, skipped: true }] } });
    expect(entry.content).not.toHaveProperty('changed');
    expect(rows()).toEqual([OPEN, ['answered', { option: 'b' }, 'alice'], ['skipped', null, 'alice']]);
    expect(told()).toEqual([]);
  });

  it('answering one it still looks at is the user’s answer, and what was left is told once', async () => {
    const { answer, rows, told } = await deputyGroup(['judging', 'left', 'left']);
    answer([{ n: 1, text: 'Neither.' }], { change: true });
    expect(rows()).toEqual([['answered', { text: 'Neither.' }, 'alice'], OPEN, OPEN]);
    expect(told()).toEqual([['Q2', 2]]);
  });

  it('one the deputy took is changed, with or without change, also when none is open any more', async () => {
    for (const change of [undefined, true] as const) {
      const { answer, rows } = await deputyGroup(['decided', 'decided', 'decided']);
      const entry = answer([{ n: 2, option: 'b', text: 'Blue.' }], { change });
      expect(entry).toMatchObject({
        links: ['Q2'],
        content: { answers: [{ n: 2, option: 'b', text: 'Blue.' }], changed: [{ n: 2, from: 'a' }] },
      });
      expect(rows()).toEqual([TOOK, ['answered', { option: 'b', text: 'Blue.' }, 'alice'], TOOK]);
    }
  });

  it('change leaves the open ones of the group open', async () => {
    const { answer, rows } = await deputyGroup(['decided', 'left', 'judging']);
    expect(answer([{ n: 1, option: 'b' }], { change: true }).links).toEqual(['Q1']);
    expect(rows()).toEqual([['answered', { option: 'b' }, 'alice'], OPEN, OPEN]);
  });

  it('the same option as the deputy took is the user’s from now on, and no change', async () => {
    const { answer, rows } = await deputyGroup(['decided', 'left', 'left']);
    const entry = answer([{ n: 1, option: 'a' }], { change: true });
    expect(entry.content).toEqual({ answers: [{ n: 1, option: 'a' }] });
    expect(rows()[0]).toEqual(['answered', { option: 'a' }, 'alice']);
    // The user's now: listed again, it is a closed one like any other.
    expect(() => answer([{ n: 1, option: 'b' }], { change: true })).toThrow(expect.objectContaining({ code: 'invalid_answer' }));
    expect(rows()[0]).toEqual(['answered', { option: 'a' }, 'alice']);
  });

  it('refuses what would record nothing, unless there is a note', async () => {
    const { world, id, answer, rows } = await deputyGroup(['judging', 'judging', 'decided']);
    expect(() => answer([])).toThrow(expect.objectContaining({ code: 'invalid_answer' }));
    expect(world.thread(id).filter((item) => item.kind === 'user.answer')).toEqual([]);
    expect(answer([], { note: 'Soon.' })).toMatchObject({ links: ['Q1', 'Q2'], content: { answers: [], note: 'Soon.' } });
    expect(rows()).toEqual([OPEN, OPEN, TOOK]);
  });

  it('refuses a wrong answer to one the deputy took, and changes nothing', async () => {
    const { answer, rows } = await deputyGroup(['decided', 'decided', 'left']);
    const wrong = () => answer([{ n: 1, option: 'b' }, { n: 2, option: 'absent' }]);
    expect(wrong).toThrow(expect.objectContaining({ code: 'invalid_answer' }));
    expect(rows()).toEqual([TOOK, TOOK, OPEN]);
  });

  it('a cancelled one was the last it looked at: what was left is told', async () => {
    const { call, told } = await deputyGroup(['judging', 'left', 'decided']);
    expect(call('cancel_question', { id: 'Q1', reason: 'Not needed' }).ok).toBe(true);
    expect(told()).toEqual([['Q2', 1]]);
    expect(call('cancel_question', { id: 'Q2', reason: 'Not needed' }).ok).toBe(true);
    expect(told()).toEqual([['Q2', 1]]);
  });
});

describe('a group of Coordinator Questions', () => {
  it('uses one Thread entry and one notice, and gives the next group different IDs', async () => {
    const { world, id, call, askedEntry } = await firstGroup();
    expect(world.coordinators.questions(id).map((row) => [row.n, row.askedEntry])).toEqual([
      [1, askedEntry],
      [2, askedEntry],
      [3, askedEntry],
    ]);
    expect(world.coordinators.entry(id, askedEntry)?.links).toEqual(['Q1', 'Q2', 'Q3']);
    const intent = world.client.prepare('select ref, payload from crd_notices').all();
    expect(intent).toHaveLength(1);
    expect(intent[0]).toMatchObject({ ref: 'Q1', payload: expect.stringContaining('"count":3') });
    expect(call('ask_user', { questions: [question(4)] })).toMatchObject({ ok: true, text: 'Q4' });
    expect(world.coordinators.questions(id)[3]!.askedEntry).not.toBe(askedEntry);
  });

  it('refuses the whole group when one question is invalid', async () => {
    const { world, id, call } = await start();
    expect(call('ask_user', { questions: [question(1), { ...question(2), recommend: 'unknown' }] }).ok).toBe(false);
    expect(world.coordinators.questions(id)).toEqual([]);
    expect(world.client.prepare('select ref from crd_notices').all()).toEqual([]);
    expect(call('ask_user', { questions: [question(1)] })).toMatchObject({ ok: true, text: 'Q1' });
  });

  it('reviews every submitted item before closing any question', async () => {
    const { world, id, call, askedEntry } = await firstGroup();
    expect(call('ask_user', { questions: [question(4)] }).ok).toBe(true);
    for (const wrong of [
      [
        { n: 1, text: 'good' },
        { n: 4, text: 'other group' },
      ],
      [
        { n: 1, text: 'good' },
        { n: 1, text: 'duplicate' },
      ],
      [
        { n: 1, text: 'good' },
        { n: 2, text: '  \r\n' },
      ],
      [
        { n: 1, text: 'good' },
        { n: 2, option: 'absent' },
      ],
    ]) {
      expect(() => world.coordinators.answerGroup(id, askedEntry, wrong, 'alice')).toThrow(
        expect.objectContaining({ code: 'invalid_answer' }),
      );
      expect(world.coordinators.questions(id).map((item) => item.status)).toEqual(['open', 'open', 'open', 'open']);
    }
    expect(world.thread(id).filter((entry) => entry.kind === 'user.answer')).toEqual([]);
  });

  it('does not include a cancelled item, keeps the original text, sends once, and rejects a replay', async () => {
    const { world, id, call, askedEntry } = await firstGroup();
    expect(call('cancel_question', { id: 'Q2', reason: 'Handled elsewhere' }).ok).toBe(true);
    const text = '  原文第一行\n原文第二行\n  ';
    const input = [
      { n: 1, option: 'b', text },
      { n: 2, option: 'stale option' },
    ];
    const entry = world.coordinators.answerGroup(id, askedEntry, input, 'alice');
    expect(world.coordinators.entry(id, entry)).toMatchObject({
      kind: 'user.answer',
      links: ['Q1', 'Q3'],
      content: {
        answers: [
          { n: 1, option: 'b', text },
          { n: 3, skipped: true },
        ],
      },
    });
    expect(world.coordinators.questions(id).map((item) => item.status)).toEqual(['answered', 'cancelled', 'skipped']);
    expect(() => world.coordinators.answerGroup(id, askedEntry, input, 'alice')).toThrow(
      expect.objectContaining({ code: 'question_not_open' }),
    );
    expect(world.thread(id).filter((item) => item.kind === 'user.answer')).toHaveLength(1);
    world.router.play();
    await world.settle();
    expect(world.router.unplayed()).toHaveLength(1);
    expect(world.router.unplayed()[0]!.text).toContain(`Q1\nOption: b\n${text}\n\nQ3\n(No answer provided)`);
  });

  it('marks exactly the open unanswered subset as skipped for every answer selection', async () => {
    const world = await scripted();
    const arbitrary = fc.record({
      strings: fc.array(
        fc.string().map((value) => `  前 ${value}\n后  `),
        { minLength: 1, maxLength: 4 },
      ),
      mask: fc.integer({ min: 0, max: 15 }),
    });
    await fc.assert(
      fc.asyncProperty(arbitrary, async ({ strings, mask }) => {
        const id = world.create();
        world.say(id, 'Start');
        await world.settle();
        const caller = world.router.unplayed().find((turn) => turn.coordinatorId === id)!;
        expect(
          world.coordinators.callTool(caller, 'ask_user', { questions: strings.map((_, i) => question(i + 1)) }).ok,
        ).toBe(true);
        const rows = world.coordinators.questions(id);
        const input = rows.flatMap(({ n }, i) => (mask & (1 << i) ? [{ n, text: strings[i]! }] : []));
        const entry = world.coordinators.answerGroup(id, rows[0]!.askedEntry, input, 'alice');
        expect(world.coordinators.entry(id, entry)?.links).toEqual(rows.map(({ n }) => `Q${n}`));
        for (const row of world.coordinators.questions(id)) {
          const chosen = input.find(({ n }) => n === row.n);
          expect({ status: row.status, answer: row.answer }).toEqual(
            chosen ? { status: 'answered', answer: { text: chosen.text } } : { status: 'skipped', answer: null },
          );
        }
      }),
    );
  });
});
