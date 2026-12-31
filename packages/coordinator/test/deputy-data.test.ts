import { expect, it } from '@vibench/test-kit';
import { deputyWorld, MIN } from './support/deputy.ts';
import { fc, runs } from './support/property.ts';
import { patchQuestion } from '../src/store.ts';
import { crdDeputyPreferences } from '../src/schema.ts';

it('does not publish the deputy’s free-form recap of a blind look in the Thread', async () => {
  const t = await deputyWorld({ off: true });
  t.w.coordinators.setDeputyAlways(true);
  await t.ask();
  await t.begin();
  t.judge([{ id: 'Q1' }]);
  await t.finish('Secret recap');
  expect(JSON.stringify(t.w.thread(t.id))).not.toContain('Secret recap');
});

it('looks at every Question and counts it while autopilot is off', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  api.setDeputyAlways(true);
  await t.ask(2);
  await t.begin();
  expect(t.judge([{ id: 'Q1' }, { id: 'Q2' }]).ok).toBe(true);
  await t.finish();
  expect(t.states()).toEqual(Array(2).fill(['open', null, 'left']));
  const [first, second] = t.questions();
  api.answerGroup(
    t.id,
    first!.askedEntry,
    [first!, second!].map(({ n, recommend }) => ({ n, option: recommend! })),
    'user-1',
  );
  expect(api.deputyAccuracy()).toMatchObject({ counted: 2 });
});

it('keeps the user waiting, hides later answers even from read and accepts a late look', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  await t.ask(2);
  expect(t.deputy()).toBeUndefined();
  const group = t.questions()[0]!.askedEntry;
  const notices = t.told();
  api.lookAtQuestions(t.id, group);
  api.lookAtQuestions(t.id, group);
  await t.begin();
  expect(t.inputs()).toHaveLength(1);
  expect(t.states()).toEqual(Array(2).fill(['open', null, 'looking']));
  const entry = api.answerGroup(t.id, group, [{ n: 1, text: 'later answer', why: 'private' }], 'user-1', 'later note');
  const read = (tool: string, args: object) =>
    JSON.stringify(api.callTool({ coordinatorId: t.id, sessionId: t.session() }, tool, args));
  for (const result of [
    read('read', { id: 'Q1' }),
    read('read', { id: 'E:' + entry }),
    read('list', { what: 'questions' }),
    read('list', { what: 'entries' }),
    read('read_status', {}),
    JSON.stringify(
      await api.callToolAsync({ coordinatorId: t.id, sessionId: t.session() }, 'search', { query: 'later' }),
    ),
  ]) {
    expect(result).not.toMatch(/later answer|later note|private/);
  }
  expect(t.judge([{ id: 'Q1' }, { id: 'Q2' }]).ok).toBe(true);
  await t.finish();
  expect(t.states()).toEqual([
    ['answered', 'user-1', 'left'],
    ['skipped', 'user-1', 'left'],
  ]);
  expect(t.questions()[0]).toMatchObject({
    answer: { text: 'later answer' },
    deputy: { sessionId: t.session(), look: 'asked', sure: 90 },
  });
  expect(t.records('question_decided')).toEqual([]);
  expect(t.told()).toEqual(notices);
  expect(t.deputy()?.status).toBe('archived');
});

it('asks again once per change, even for consecutive edits, but not for a preference from the look itself', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  api.setDeputyAlways(true);
  await t.ask(2);
  await t.begin();
  api.addDeputyPassage(t.id, 1, ' own words ', null);
  expect(t.judge([{ id: 'Q1' }, { id: 'Q2' }])).toMatchObject({
    ok: true,
    text: expect.stringContaining(' own words '),
  });
  expect(t.states()).toEqual([
    ['open', null, 'left'],
    ['open', null, 'looking'],
  ]);
  const was = api.autopilotSettings().preferences;
  api.setDeputyPreferences(was + 'second', was);
  expect(t.judge([{ id: 'Q2' }])).toMatchObject({ text: expect.stringContaining('second') });
  expect(t.states()[1]![2]).toBe('looking');
  t.judge([{ id: 'Q2' }]);
  expect(t.states()[1]![2]).toBe('left');
  expect(t.inputs()).toHaveLength(1);
  t.set({ level: 'low' });
  expect(t.states()).toEqual(Array(2).fill(['answered', 'deputy', 'decided']));
  expect(t.inputs()).toHaveLength(1);
});

it('an in-flight judgement uses the new preferences and level, without a second input', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  api.setDeputyAlways(true);
  await t.ask();
  await t.begin();
  t.set({ level: 'low' });
  api.setDeputyPreferences('new rule', '');
  expect(t.judge([{ id: 'Q1' }])).toMatchObject({ text: expect.stringContaining('new rule') });
  expect(t.states()).toEqual([['open', null, 'judging']]);
  t.judge([{ id: 'Q1' }]);
  expect(t.states()).toEqual([['answered', 'deputy', 'decided']]);
  expect(t.inputs()).toHaveLength(1);
});

it('keeps an ongoing trial through a round trip to low, without another input', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  await t.ask();
  api.lookAtQuestions(t.id, t.questions()[0]!.askedEntry);
  await t.begin();
  t.set({ level: 'low' });
  t.set({ level: 'off' });
  expect(t.states()).toEqual([['open', null, 'looking']]);
  t.judge([{ id: 'Q1' }]);
  t.set({ level: 'low' });
  expect(t.states()).toEqual([['answered', 'deputy', 'decided']]);
  expect(t.inputs()).toHaveLength(1);
});

it('does not forward the answer of an unfinished trial when another group arrives', async () => {
  const t = await deputyWorld({ off: true });
  t.w.coordinators.setDeputyAlways(true);
  await t.ask();
  await t.begin();
  t.w.coordinators.answerGroup(t.id, t.questions()[0]!.askedEntry, [{ n: 1, text: 'EARLY ANSWER' }], 'user-1');
  await t.w.settle();
  await t.answer();
  await t.ask();
  expect(t.inputs()).toHaveLength(2);
  expect(t.inputs()[1]).not.toContain('EARLY ANSWER');
});

it('does not send later user messages in the first brief on activation', async () => {
  const t = await deputyWorld({ off: true });
  await t.ask();
  t.w.say(t.id, 'LATER MESSAGE');
  await t.w.settle();
  t.set({ level: 'low' });
  await t.begin();
  expect(t.inputs()[0]).not.toContain('LATER MESSAGE');
});

it('times out even after the user answers, never interfering with the answer', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  api.setDeputyAlways(true);
  await t.ask();
  await t.begin();
  api.answerGroup(t.id, t.questions()[0]!.askedEntry, [{ n: 1, option: 'b' }], 'user-1');
  await t.w.settle();
  await t.w.tick(6 * MIN);
  expect(t.questions()[0]).toMatchObject({ deputy: { state: 'left', why: null }, answer: { option: 'b' } });
  expect(t.deputy()?.status).toBe('archived');
});

it('sends only the two public annotations to the Router, and never replays later edits', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  await t.ask();
  api.addDeputyPassage(t.id, 1, '  example\n ', 'project');
  api.answerGroup(
    t.id,
    t.questions()[0]!.askedEntry,
    [{ n: 1, option: 'b', needless: true, differs: 'idea', why: 'private' }],
    'user-1',
  );
  await t.w.settle();
  const reply = (await t.answer()).join('\n');
  expect(reply).toContain('need not bring');
  expect(reply).toContain('  example\n ');
  expect(reply).not.toMatch(/private|idea/);
  api.setQuestionFeedback(t.id, 1, { why: 'new secret' });
  await t.w.settle();
  expect(await t.answer()).toEqual([]);
  expect(t.did('read', { id: 'Q1' })).not.toMatch(/private|secret|feedback/);
});

it('counts only blind user answers, separating agreements, genuine differences and exceptions', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  api.setDeputyAlways(true);
  await t.ask(6);
  await t.begin();
  t.judge([1, 2, 3, 4, 5, 6].map((n) => ({ id: 'Q' + n, sure: n === 4 ? 50 : 90 })));
  api.showQuestion(t.id, 6);
  api.answerGroup(
    t.id,
    t.questions()[0]!.askedEntry,
    [
      { n: 1, option: 'a', differs: 'idea' },
      { n: 2, option: 'b', differs: 'idea' },
      { n: 3, option: 'b' },
      { n: 4, option: 'b' },
      { n: 5, option: 'b', differs: 'unclear' },
      { n: 6, option: 'a' },
    ],
    'user-1',
  );
  api.setQuestionFeedback(t.id, 3, { deputy: 'right' });
  expect(api.deputyAccuracy()).toMatchObject({
    counted: 5,
    levels: [
      { level: 'low', taken: 4, differs: 0, excused: 3 },
      { level: 'mid', taken: 5, differs: 1, excused: 3 },
      { level: 'high', taken: 5, differs: 1, excused: 3 },
    ],
  });
});

it('keeps trial verdicts private across arbitrary user, deputy and switch actions', async () => {
  const step = fc.constantFrom('look', 'always', 'judge', 'answer', 'low', 'off', 'mid', 'high');
  await fc.assert(
    fc.asyncProperty(fc.boolean(), fc.array(step, { maxLength: 10 }), fc.string(), async (always, steps, text) => {
      const t = await deputyWorld({ off: true });
      const api = t.w.coordinators;
      api.setDeputyAlways(always);
      await t.ask();
      const group = t.questions()[0]!.askedEntry;
      const notices = t.told();
      let mine = false;
      for (const action of [...steps, 'answer'] as const) {
        const row = t.questions()[0]!;
        if (action === 'look') {
          if (row.status === 'open') api.lookAtQuestions(t.id, group);
        } else if (action === 'always') api.setDeputyAlways(true);
        else if (action === 'judge') {
          if (t.deputy()?.status !== 'active') continue;
          await t.up();
          const trial = row.deputy?.state === 'looking';
          const entries = t.records('question_decided').length;
          t.judge([{ id: 'Q1', why: trial ? 'TRIAL' : 'regular' }]);
          if (trial) {
            expect(t.records('question_decided')).toHaveLength(entries);
            expect(t.told()).toEqual(notices);
            expect(t.questions()[0]!.answer).toEqual(row.answer);
          }
        } else if (action === 'answer') {
          if (!mine) api.answerGroup(t.id, group, [{ n: 1, option: 'b', why: 'PRIVATE' + text }], 'user-1');
          mine = true;
        } else t.set({ level: action });
        await t.w.settle();
        if (mine) expect(t.questions()[0]).toMatchObject({ answer: { option: 'b' }, answeredBy: 'user-1' });
        expect(t.did('read', { id: 'Q1' })).not.toMatch(/PRIVATE|feedback/);
        if (t.questions()[0]!.deputy?.look) expect(t.did('read', { id: 'Q1' })).not.toContain('TRIAL');
      }
    }),
    { numRuns: runs(30) },
  );
});

it('ignores arbitrary instead values, hides feedback from both readers and never sends the private text', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  await t.ask();
  api.lookAtQuestions(t.id, t.questions()[0]!.askedEntry);
  await t.begin();
  t.judge([{ id: 'Q1' }]);
  const row = t.questions()[0]!;
  fc.assert(
    fc.property(fc.string(), fc.string(), fc.boolean(), (why, instead, needless) => {
      patchQuestion(t.w.db, t.id, 1, {
        feedback: { why: 'PRIVATE' + why, ...(needless && { needless: true }), at: row.createdAt },
        deputy: { ...row.deputy!, instead: 'OTHER' + instead },
      });
      const args = { id: 'Q1' };
      const read = api.callTool({ coordinatorId: t.id, sessionId: t.session() }, 'read', args);
      expect(read.ok).toBe(true);
      for (const reply of [JSON.stringify(read), t.did('read', args)])
        expect(reply).not.toMatch(/PRIVATE|feedback|OTHER|Because of Q1/);
    }),
    { numRuns: runs(25) },
  );
  t.set({ level: 'low' });
  expect(t.questions()[0]!.answer).toEqual({ option: 'a' });
  await t.w.settle();
  expect((await t.answer()).join('')).not.toMatch(/OTHER|PRIVATE/);
});

it('does not count failures, own preferences at dispatch or decisions left by autopilot', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  await t.ask(2);
  api.addDeputyPassage(t.id, 1, 'one', null);
  const group = t.questions()[0]!.askedEntry;
  api.lookAtQuestions(t.id, group);
  await t.look([{ id: 'Q1' }]);
  api.answerGroup(
    t.id,
    group,
    [
      { n: 1, option: 'a' },
      { n: 2, option: 'b' },
    ],
    'user-1',
  );
  t.set({ level: 'low' });
  await t.ask();
  await t.look([{ id: 'Q3', touches: 'yours' }]);
  api.answerGroup(t.id, t.questions()[2]!.askedEntry, [{ n: 3, option: 'a' }], 'user-1');
  expect(api.deputyAccuracy().counted).toBe(0);
});

it('does not count a manual retry of a failed judgement originally asked under autopilot', async () => {
  const t = await deputyWorld();
  await t.ask();
  await t.begin();
  await t.finish();
  t.set({ level: 'off' });
  const api = t.w.coordinators;
  const group = t.questions()[0]!.askedEntry;
  api.lookAtQuestions(t.id, group);
  await t.look([{ id: 'Q1' }]);
  api.answerGroup(t.id, group, [{ n: 1, option: 'b' }], 'user-1');
  expect(api.deputyAccuracy().counted).toBe(0);
});

it('can undo an identical append by version, but refuses edits before the first bullet', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  await t.ask();
  const first = api.addDeputyPassage(t.id, 1, 'rule', null);
  const was = api.autopilotSettings().preferences;
  const second = api.addDeputyPassage(t.id, 1, 'rule', null);
  const third = api.addDeputyPassage(t.id, 1, 'rule', null);
  api.removeDeputyPassage(third);
  api.removeDeputyPassage(second);
  expect(api.autopilotSettings().preferences).toBe(was);
  api.setDeputyPreferences('prefix ' + was, was);
  expect(() => api.removeDeputyPassage(first)).toThrow('已经改过');
});

it('refuses to undo a paragraph edited on the same line, even if that edit was reverted', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  await t.ask();
  const version = api.addDeputyPassage(t.id, 1, 'rule', null);
  const was = api.autopilotSettings().preferences;
  api.setDeputyPreferences(was + ' extra', was);
  api.setDeputyPreferences(was, was + ' extra');
  expect(() => api.removeDeputyPassage(version)).toThrow('已经改过');
});

it('appending and undoing preserve every other character and the last version is always current', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  await t.ask();
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.string(), async (base, part) => {
      api.setDeputyPreferences(base, api.autopilotSettings().preferences);
      const text = '  ' + part + '𝌆\n ';
      const version = api.addDeputyPassage(t.id, 1, text, 'demo');
      const saved = api.autopilotSettings().preferences;
      expect(saved.startsWith(base)).toBe(true);
      expect(saved).toContain(text);
      expect(saved).toContain('只用于 demo');
      api.removeDeputyPassage(version);
      expect(api.autopilotSettings().preferences).toBe(base);
      expect(t.w.db.select().from(crdDeputyPreferences).all().at(-1)?.text).toBe(base);
    }),
    { numRuns: runs(30) },
  );
});
