import { expect, it } from '@vibench/test-kit';
import { settle } from '../src/components/deputy.ts';
import { deputyWorld, MIN, question } from './support/deputy.ts';
import { fc, runs } from './support/property.ts';

const levels = ['off', 'low', 'mid', 'high'] as const;
for (const [touches, sure, missing, again, expected] of [
  ['easy', 70, undefined, false, ['leave', 'take', 'take', 'take']],
  ['easy', 69, undefined, false, ['leave', 'leave', 'take', 'take']],
  ['dev', 100, undefined, false, ['leave', 'leave', 'take', 'take']],
  ['live', 0, undefined, false, ['leave', 'leave', 'leave', 'take']],
  ['live', 99, 'backup', false, ['leave', 'leave', 'leave', 'return']],
  ['live', 99, 'backup', true, ['leave', 'leave', 'leave', 'leave']],
  ['yours', 100, undefined, false, ['leave', 'leave', 'leave', 'leave']],
] as const) {
  it(`${touches} ${sure} missing=${missing} again=${again}`, () => {
    expect(levels.map((level) => settle(level, { touches, sure, missing }, again))).toEqual(expected);
  });
}

it('reuses the four judgements on raises, returns once and takes a complete release', async () => {
  const t = await deputyWorld();
  await t.ask(4);
  await t.look([
    { id: 'Q1' },
    { id: 'Q2', sure: 48 },
    { id: 'Q3', touches: 'dev' },
    { id: 'Q4', touches: 'live', missing: 'backup' },
  ]);
  const states = () => t.questions().map((q) => q.deputy?.state);
  expect(states()).toEqual(['decided', 'left', 'left', 'left']);
  t.set({ level: 'mid' });
  expect(states()).toEqual(['decided', 'decided', 'decided', 'left']);
  expect(t.questions()[1]!.deputy).toMatchObject({ sure: 48 });
  t.set({ level: 'high' });
  expect(t.inputs()).toHaveLength(1);
  expect(t.questions()[3]).toMatchObject({ status: 'cancelled', cancelledBy: 'deputy', cancelReason: 'backup' });
  expect(t.records('question_decided').at(-1)).toMatchObject({
    expects: 'act',
    content: { returned: [{ n: 4, missing: 'backup' }] },
  });
  t.did('ask_user', { again: 'Q4', questions: [question(5)] });
  await t.look([{ id: 'Q5', touches: 'live', why: 'D1' }]);
  expect(t.questions()[4]).toMatchObject({ answeredBy: 'deputy', deputy: { again: 4, why: 'D1' } });
  expect(t.w.coordinators.decisions(t.id)).toEqual([]);
});

it('a repeated release cannot bounce even with a missing link or intervening level changes', async () => {
  await fc.assert(
    fc.asyncProperty(fc.boolean(), fc.array(fc.constantFrom(...levels), { maxLength: 5 }), async (link, switches) => {
      const t = await deputyWorld();
      t.set({ level: 'high' });
      await t.ask();
      await t.look([{ id: 'Q1', touches: 'live', missing: 'undo' }]);
      t.did('ask_user', { ...(link && { again: 'Q1' }), questions: [question(link ? 2 : 1)] });
      for (const level of switches) t.set({ level });
      t.set({ level: 'high' });
      await t.look([{ id: 'Q2', touches: 'live', missing: 'undo' }]);
      expect(t.questions().map((q) => q.status)).toEqual(['cancelled', 'open']);
      expect(t.questions()[1]!.deputy).toMatchObject({ state: 'left', again: 1 });
    }),
    { numRuns: runs(12) },
  );
});

it('refreshes a pending notice for a partially answered group on a raise without rejudging', async () => {
  const t = await deputyWorld();
  await t.ask(2);
  await t.look([{ id: 'Q2', touches: 'yours' }]);
  t.w.coordinators.answerGroup(t.id, t.questions()[0]!.askedEntry!, [{ n: 1, option: 'a' }], 'user-1', undefined, true);
  t.set({ level: 'mid' });
  expect(t.told()).toEqual([['Question 2?', 1]]);
  expect(t.inputs()).toHaveLength(1);
});

it('at the morning boundary only automatic work generates one report, including unsure and live', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  api.setAutopilotDay(
    [
      { from: '01:00', rest: 'high' },
      { from: '08:00', rest: null },
    ],
    api.autopilotSettings().day,
  );
  await t.ask(4);
  await t.w.tick(15 * 60 * MIN);
  await t.look([{ id: 'Q1', sure: 30 }, { id: 'Q2', touches: 'live' }, { id: 'Q3', touches: 'yours' }, { id: 'Q4' }]);
  await t.answer(); // the switch
  await t.answer(); // question_decided
  await t.w.tick(7 * 60 * MIN);
  await t.w.tick();
  expect(t.records('autopilot_report')).toMatchObject([
    { expects: 'act', content: { unsure: [1], live: [2], started: [], taken: [4] } },
  ]);
  expect(t.w.thread(t.other).some((r) => r.content.event === 'autopilot_report')).toBe(false);
  expect((await t.answer()).join()).toContain('Production: Q2');
  t.set({ level: 'high', minutes: 30 });
  await t.ask();
  await t.look([{ id: 'Q5' }]);
  await t.w.tick(30 * MIN);
  expect(t.records('autopilot_report')).toHaveLength(1);
});

it('only wakes a Router with idle unfinished work at high', async () => {
  const t = await deputyWorld();
  t.set({ level: 'high' });
  expect(t.records('autopilot_switched').at(-1)?.expects).toBe('info');
  t.did('create_task', { title: 'Prepare', content: 'Prepare the branch.' });
  t.set({ level: 'mid' });
  expect(t.records('autopilot_switched').at(-1)?.expects).toBe('info');
  t.set({ level: 'high' });
  expect(t.records('autopilot_switched').at(-1)?.expects).toBe('act');
  expect(t.rows()).toEqual([]);
});
