import { expect, it } from 'vitest';
import { answersFor, comment, feedbackFirst, pick, skip, submission } from '../src/lib/coordinator-answers.ts';
import { deputyWords } from '../src/lib/coordinator-question.ts';
import type { CoordinatorQuestion, DeputyAccuracy } from '../src/lib/api/types.ts';
import {
  accuracyView,
  askWhy,
  asksDiffers,
  feedbackOf,
  feedbackWords,
  givenBy,
  recordable,
  rightWord,
  trialLine,
  trialOf,
} from '../src/lib/question-feedback.ts';
import { question } from '../src/storybook/coordinator/build.ts';

// 标注这道题: the words, what goes with an answer and what before it, and the states of a trial.

type Deputy = NonNullable<CoordinatorQuestion['deputy']>;

const scope = { had: [5, 6] };
const options = { options: [{ name: '甲' }, { name: '乙' }, { name: '丙' }], recommend: '乙' };
const asked = (n: number, fields: Partial<CoordinatorQuestion> = {}) =>
  question(n, `第 ${n} 题`, { ...options, ...fields });
const tried = (deputy: Partial<Deputy>, fields: Partial<CoordinatorQuestion> = {}) =>
  asked(5, {
    deputy: {
      state: 'left',
      look: 'asked',
      shown: true,
      ready: true,
      why: '理由',
      sure: 90,
      touches: 'easy',
      ...deputy,
    },
    ...fields,
  });
const levels = (deputy: Partial<Deputy>) => {
  const trial = trialOf(tried(deputy));
  return trial.state === 'said' ? trial.levels : trial.state;
};

it('标注跟着答案交；没答的题和收回已经记下的，要在交答案以前先记', () => {
  const questions = [
    asked(5, { feedback: { needless: true, why: '旧的', at: '' } }),
    asked(6, { feedback: { differs: 'idea', at: '' } }),
  ];
  let draft = pick({}, 5, '甲');
  draft = comment(draft, 5, { needless: false, differs: 'advice', why: ' 原样 ' });
  draft = comment(draft, 6, { needless: true, why: '没答' });
  expect(submission(questions, draft)).toEqual([{ n: 5, option: '甲', differs: 'advice', why: ' 原样 ' }]);
  expect(feedbackFirst(questions, draft, scope)).toEqual([
    { n: 5, change: { needless: false } },
    { n: 6, change: { needless: true, why: '没答' } },
  ]);
  // Said again as it was: nothing to record.
  expect(feedbackFirst(questions, comment(draft, 6, { needless: false, differs: 'idea', why: '' }), scope)).toEqual([
    { n: 5, change: { needless: false } },
  ]);
});

it('跳过一题会丢掉它的答案，标注留着', () => {
  const draft = skip(comment(pick({}, 5, '甲'), 5, { needless: true }), 5);
  expect(draft[5]).toEqual({ text: '', skipped: true, feedback: { needless: true } });
  expect(answersFor([asked(5), asked(6)], pick(draft, 6, '乙'), scope).answers).toEqual([{ n: 6, option: '乙' }]);
});

it('原因词只在没照建议选或没答时算数，建议不一定是第一项', () => {
  const held = asked(5);
  expect(askWhy(held)).toBe('没选建议的 B，为什么？');
  const said = feedbackOf(held, { needless: true, differs: 'unclear', why: '看不懂\n第二行' });
  const given = (option?: string, text = '') => givenBy({ option, text, skipped: false });
  expect(feedbackWords(held, given('甲'), said)).toEqual(['不该问我', '原因：题没说清，看不懂']);
  expect(feedbackWords(held, given('乙'), said)).toEqual(['不该问我', '原因：看不懂']);
  expect([null, given('甲'), given('乙'), given(undefined, '自己写')].map((each) => asksDiffers(held, each))).toEqual([
    true,
    true,
    false,
    true,
  ]);
  expect([rightWord(held, given('甲')), rightWord(held, given('乙')), rightWord(held, null)]).toEqual([
    '也可以',
    '对',
    '对',
  ]);
});

it('只这一题：选了原因词，或把写过的清空，不写字也能记下；偏好必须有字', () => {
  const none = feedbackOf(asked(5));
  expect(recordable({ text: ' ', use: 'one' }, none)).toBe(false);
  expect(recordable({ text: ' ', use: 'one' }, { ...none, differs: 'idea' })).toBe(true);
  expect(recordable({ text: '', use: 'one' }, { ...none, why: '写过' })).toBe(true);
  expect(recordable({ text: '', use: 'all' }, { ...none, differs: 'idea' })).toBe(false);
});

it('试答的每种状态；自己悄悄看过的，用户点开以前不说有没有结果', () => {
  const blind = (deputy: Partial<Deputy>) => trialOf(asked(5, { deputy: { state: 'left', ...deputy } }));
  expect(trialOf(asked(5))).toEqual({ state: 'none' });
  expect(blind({ state: 'looking', look: 'asked' })).toEqual({ state: 'looking', decides: false });
  expect(blind({ state: 'judging' })).toEqual({ state: 'looking', decides: true });
  expect(blind({ look: 'always', shown: false, ready: true })).toEqual({ state: 'hidden' });
  expect(blind({ look: 'always', shown: false, ready: false })).toEqual({ state: 'none' });
  expect(blind({ look: 'asked', shown: false, ready: false })).toEqual({ state: 'failed' });
  for (const deputy of [
    { look: 'always', shown: false, ready: true },
    { state: 'looking', look: 'asked' },
  ] as const)
    expect(deputyWords(asked(5, { deputy: { state: 'left', ...deputy } }))).toBeNull();
});

it('从哪一档起替你定，和 settle 一致', () => {
  expect(levels({ sure: 70 })).toBe('「少问我」起就替你选 B');
  expect(levels({ sure: 69 })).toBe('「少问我」时会留给你，「开发不问」起替你选 B');
  expect(levels({ touches: 'dev' })).toBe('「少问我」时会留给你，「开发不问」起替你选 B');
  expect(levels({ touches: 'live' })).toBe('只有「推到底」时才替你选 B');
  expect(levels({ touches: 'live', missing: '怎么退回。' })).toBe('「推到底」时会先退回：缺怎么退回');
  expect(levels({ touches: 'live', missing: '怎么退回', again: 3 })).toBe('哪一档都留给你：还缺怎么退回');
  expect(levels({ touches: 'yours' })).toBe('哪一档都留给你');
});

it('Thread 里的对照：和你一样的不用评，deputy 自己定的没有这一行', () => {
  const answered = (option: string, fields: Partial<CoordinatorQuestion> = {}, deputy: Partial<Deputy> = {}) =>
    trialLine(tried(deputy, { status: 'answered', answer: { option }, answeredBy: 'demo', ...fields }));
  expect(answered('乙')).toEqual({ words: 'deputy 试答：也会选 B，把握 90%', other: false });
  expect(answered('甲', {}, { sure: 40 })).toEqual({ words: 'deputy 试答：会选 B，没把握（40%）', other: true });
  expect(answered('甲', {}, { touches: 'yours' })).toEqual({ words: 'deputy 试答：会留给你', other: false });
  expect(answered('乙', { answeredBy: 'deputy' })).toBeNull();
  expect(answered('乙', {}, { why: null })).toBeNull();
  expect(trialLine(tried({}, { status: 'skipped' }))).toBeNull();
});

it('deputy 准不准：没开又没攒过不显示，不到 30 题不列数，停了说停了', () => {
  const counted = (n: number): DeputyAccuracy => ({
    counted: n,
    since: null,
    levels: (['low', 'mid', 'high'] as const).map((level) => ({
      level,
      taken: 3,
      differs: 1,
      excused: 1,
      questions: (['same', 'differs', 'excused'] as const).map((result, index) => ({
        coordinatorId: 'crd_x',
        n: index,
        question: '题',
        title: null,
        result,
      })),
    })),
  });
  expect(accuracyView(counted(0), false)).toBeNull();
  expect(accuracyView(counted(0), true)).toMatchObject({ head: '已攒 0 题', rows: null });
  expect(accuracyView(counted(29), false)).toMatchObject({ head: '已攒 29 题 · 已停止积累', rows: null });
  expect(accuracyView(counted(29), true)!.note).toMatch(/^攒满 30 题/);
  expect(accuracyView(counted(0), true, true)!.note).toMatch(/^改过系统提示词，从 0 重新攒。攒满 30 题/);
  const view = accuracyView(counted(30), true)!;
  expect(view.head).toBe('最近 30 题');
  expect(view.rows!.map(({ level, taken, differs }) => [level, taken, differs.map(({ n }) => n)])).toEqual([
    ['少问我', 3, [1]],
    ['开发不问', 3, [1]],
    ['推到底', 3, [1]],
  ]);
  expect(view.note).toMatch(/^另有 1 题.*提交前你看过它答案的题不在里面。$/);
});
