import { describe, expect, it } from 'vitest';
import type { CoordinatorQuestion } from '../src/lib/api/types.ts';
import {
  answersFor,
  nextToExpand,
  panelQuestions,
  pick,
  progress,
  submittable,
  write,
} from '../src/lib/coordinator-answers.ts';
import { homeRow } from '../src/lib/coordinator-home.ts';
import { fullAttention } from '../src/lib/coordinator-mobile.ts';
import {
  answerLines,
  askBar,
  changeable,
  closedWords,
  decidedLine,
  deputyDecided,
  deputyWords,
  groupPreview,
  groupState,
  groupWaiting,
  groupWaits,
  openGroups,
  questionBoard,
  questionGroups,
  questionPreview,
  questionSteps,
} from '../src/lib/coordinator-question.ts';
import { systemWords, threadView } from '../src/lib/coordinator-thread.ts';
import { takeoverRow } from '../src/lib/coordinator-talk.ts';
import { coordinatorRow } from '../src/lib/coordinator-view.ts';
import { focusState } from '../src/lib/deck-work.ts';
import {
  decided,
  detailOf,
  idle,
  judging,
  left,
  question,
  summaryOf,
  systemEvent,
  userGroupAnswers,
  worker,
} from '../src/storybook/coordinator/build.ts';

// What the page says of a Question the deputy has, left or took (kb/plans/2026-12-24-autopilot/deputy.md):
// which of them wait for the user, what each reads, which the user can still change, and what is sent.

const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();
const NOW = new Date(at(30));
const options = [{ name: '重试一次' }, { name: '不重试' }];
const q = (n: number, fields: Partial<CoordinatorQuestion> = {}) =>
  question(n, `第 ${n} 题？`, { options, recommend: '重试一次', askedEntry: 7, createdAt: at(1), ...fields });

const took = (n: number, sure = 90, entry = 9) => q(n, decided('重试一次', '都能改回来', sure, entry));
/** The user has changed what the deputy took. */
const changed = (n: number, answer: CoordinatorQuestion['answer']) =>
  q(n, { ...took(n), answer, answeredBy: 'user_1', statusSince: at(20) });

describe('deputy 在看的题不算等你处理', () => {
  it('「等你回答」条、手机的待办和计数都只数留给用户的；整组都在看就没有这一行', () => {
    const questions = [q(1, judging()), q(2, left('会对外公开', 90)), q(3)];
    const [group] = openGroups(questions);
    expect(groupWaiting(group!)).toMatchObject({ n: 2, count: 2, question: '第 2 题？' });
    const all = [q(1, judging()), q(2, judging())];
    expect(askBar(all)).toEqual({ rows: [], more: 0 });
    const attention = (list: CoordinatorQuestion[]) =>
      fullAttention(detailOf(summaryOf('crd_1'), { questions: list })).map((item) => item.kind);
    expect(attention(all)).toEqual([]);
    expect(attention(questions)).toEqual(['question']);
    // The user may answer first all the same.
    expect(groupWaits(questionGroups(all)[0]!)).toBe(true);
  });
});

describe('题目上写什么', () => {
  it('在看、留给你、没看成；没有 deputy 的题什么都不多写', () => {
    expect(deputyWords(q(1, judging()))).toBe('deputy 在看');
    expect(deputyWords(q(1, left('会对外公开', 88)))).toBe('留给你定：会对外公开');
    expect(deputyWords(q(1, left()))).toBe('deputy 没看成，等你定');
    expect(deputyWords(q(1))).toBeNull();
    // Over: what became of it says more.
    expect(deputyWords(took(1))).toBeNull();
    expect(
      deputyWords(q(1, { ...left('会对外公开', 88), status: 'answered', answer: { option: '不重试' } })),
    ).toBeNull();
  });

  it('选了哪一项是谁选的：deputy 选的、用户改的；用户选了和它一样的就是用户选的', () => {
    expect(closedWords(took(1), false)).toBe('deputy 选了 A：重试一次');
    expect(closedWords(took(1), true)).toBe('deputy 选了 A：重试一次');
    expect(closedWords(changed(1, { option: '不重试' }), false)).toBe('你改成了 B：不重试');
    expect(closedWords(changed(1, { text: '先记日志\n再说' }), false)).toBe('你改成了：先记日志');
    expect(closedWords(changed(1, { option: '不重试', text: '记日志' }), false)).toBe(
      '你改成了 B：不重试，另外写了：记日志',
    );
    expect(closedWords(changed(1, { option: '重试一次' }), false)).toBe('你选了 A：重试一次');
    // Left to the user, or never the deputy's: nothing was changed.
    expect(closedWords(q(1, { ...left('要花钱', 80), status: 'answered', answer: { option: '不重试' } }), false)).toBe(
      '你选了 B：不重试',
    );
  });

  it('能改的只有 deputy 选着的；在看的、用户答过的、改过的都不是', () => {
    expect([took(1), changed(1, { option: '不重试' }), q(1, judging()), q(1)].map(changeable)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it('气泡里改过的写「改成」，同一次提交里别的照旧', () => {
    const sent = userGroupAnswers(12, at(20), [
      { n: 1, option: '不重试' },
      { n: 2, option: '重试一次' },
    ]);
    const content = { ...sent.content, changed: [{ n: 1, from: '重试一次' }] };
    expect(answerLines(content, [q(1), q(2)])).toEqual([
      { n: 1, words: '改成 B：不重试' },
      { n: 2, words: 'A：重试一次' },
    ]);
  });
});

describe('左栏、悬停和过程', () => {
  const board = (questions: CoordinatorQuestion[], ended = false) =>
    questionBoard(questions, { now: NOW, limit: 10, ended });

  it('在看的单独列在等你回答的后面，不算已结束；deputy 定完的算已结束', () => {
    const questions = [
      q(1, { ...judging(), askedEntry: 3 }),
      q(2, { askedEntry: 5 }),
      took(3),
      q(4, { ...judging(), askedEntry: 11 }),
      q(5, { ...left('要花钱', 80), askedEntry: 11 }),
    ];
    const got = board(questions);
    expect(got.waiting.map(({ askedEntry }) => askedEntry)).toEqual([5, 11]);
    // The row names one that waits, not the one the deputy still has.
    expect(got.waiting[1]!.title).toBe('第 5 题？');
    expect(got.judging.map(({ askedEntry, state }) => [askedEntry, state.words])).toEqual([[3, 'deputy 在看']]);
    expect(got.days.flatMap(({ groups }) => groups.map(({ state }) => state.words))).toEqual(['deputy 选的']);
    expect(got.total).toBe(4);
    expect(board(questions, true).judging).toEqual([]);
  });

  it('一组里有用户答的也有 deputy 定的，写明几题是它选的', () => {
    const answered = q(2, { status: 'answered', answer: { option: '重试一次' }, answeredBy: 'user_1' });
    expect(groupState([took(1), answered], false).words).toBe('已答，其中 1 题 deputy 选的');
    expect(groupState([took(1), q(2)], false).words).toBe('等你回答');
  });

  it('停在一题、一组上：写 deputy 的判断和谁选的', () => {
    expect(questionPreview(q(1, left('会对外公开', 88)), NOW, false).summary).toBe('留给你定：会对外公开');
    expect(questionPreview(q(1, judging()), NOW, false).summary).toBe('deputy 在看');
    const mine = questionPreview({ ...took(1), statusSince: at(2) }, NOW, false);
    expect(mine.summary).toBe('deputy 选了 A：重试一次');
    expect(mine.when).toMatch(/问的 · .* deputy 选的$/);
    const lines = groupPreview([took(1), q(2, left('要花钱', 80))], { tasks: [], now: NOW, ended: false }).lines;
    expect(lines.map(({ words }) => words)).toEqual(['deputy 选了 A：重试一次', '留给你定：要花钱']);
  });

  it('过程：deputy 选的那一步能去 Thread 的那一行；用户改了再多一步', () => {
    const steps = (questions: CoordinatorQuestion[], seq: number | null) =>
      questionSteps(questions, { askedAt: at(1), answer: seq === null ? null : { seq, note: null } })
        .slice(1)
        .map(({ words, at: when, go }) => [words, when, go]);
    const line = { to: 'answer', seq: 9 };
    expect(steps([{ ...took(1), statusSince: at(2) }], null)).toEqual([['deputy 替你选了', at(2), line]]);
    expect(steps([changed(1, { option: '不重试' })], 12)).toEqual([
      // When it did is not kept once the user changed it.
      ['deputy 替你选了', null, line],
      ['你改了 deputy 选的', at(20), { to: 'answer', seq: 12 }],
    ]);
    const answered = q(2, {
      status: 'answered',
      answer: { option: '不重试' },
      answeredBy: 'user_1',
      statusSince: at(8),
    });
    expect(steps([{ ...took(1), statusSince: at(2) }, answered], 12).map(([words]) => words)).toEqual([
      'deputy 替你选了 Q1',
      '你回答了',
    ]);
  });

  it('从通知或旧地址来的题已经被 deputy 定了：写明是它定的', () => {
    const handled = (questions: CoordinatorQuestion[]) =>
      focusState({ kind: 'question', n: 1 }, detailOf(summaryOf('crd_1'), { questions })).handled;
    expect(handled([took(1)])).toBe('Q1 已经由 deputy 替你定了');
    expect(handled([changed(1, { option: '不重试' })])).toBe('Q1 已经回答过了');
  });
});

describe('deputy 替你定了几题', () => {
  it('最没把握的在前；看过的、用户改过的不算；看到哪里是其中最新的一条', () => {
    const questions = [
      took(1, 92, 9),
      took(2, 71, 9),
      took(3, 80, 20),
      changed(4, { option: '不重试' }),
      q(5, judging()),
    ];
    const got = deputyDecided(questions, null);
    expect(got.questions.map(({ n }) => n)).toEqual([2, 3, 1]);
    expect(got.seq).toBe(20);
    expect(deputyDecided(questions, 9).questions.map(({ n }) => n)).toEqual([3]);
    expect(deputyDecided(questions, 20)).toEqual({ questions: [], seq: null });
  });

  it('Thread 的一行：选了哪几题，哪几题留给你', () => {
    const line = (ns: number[], leftOver: number[]) =>
      decidedLine({ decided: ns.map((n) => ({ n, option: '重试一次', why: '', sure: 90 })), left: leftOver });
    expect(line([1], [2, 3])).toBe('替你选了 Q1；Q2、Q3 留给你');
    expect(line([1, 2], [])).toBe('替你选了 Q1、Q2');
  });
});

describe('答题面板里有哪几题，提交什么', () => {
  const group = (...questions: CoordinatorQuestion[]) => questions;
  const ns = (questions: readonly CoordinatorQuestion[]) => questions.map(({ n }) => n);

  it('开着时被 deputy 定了的留在面板里；没开过又没写过的不进来', () => {
    const now = group(took(1), q(2, left('要花钱', 80)), took(3));
    expect(ns(panelQuestions(now, {}, { had: [1, 2] }))).toEqual([1, 2]);
    // Half an answer written before it was taken brings it back, wherever the panel is opened.
    expect(ns(panelQuestions(now, write({}, 3, '先别'), { had: [] }))).toEqual([2, 3]);
    expect(ns(panelQuestions(now, {}, { had: [] }))).toEqual([2]);
    // Changed by the user meanwhile, on another device: over.
    expect(ns(panelQuestions(group(changed(1, { option: '不重试' }), q(2)), {}, { had: [1, 2] }))).toEqual([2]);
  });

  it('没答的分三种：会记成没回答的、deputy 还在看的、照 deputy 选的；没有可记的就不能提交', () => {
    const questions = group(took(1), q(2, judging()), q(3));
    expect(progress(questions, {})).toEqual({ answered: 0, total: 3, missing: [3], judging: [2], decided: [1] });
    const had = { had: [1, 2, 3] };
    expect(submittable(questions, {}, had)).toBe(true);
    // Only what the deputy has or took: nothing would be written down.
    expect(submittable(questions.slice(0, 2), {}, had)).toBe(false);
    expect(submittable(questions.slice(0, 2), pick({}, 1, '不重试'), had)).toBe(true);
    expect(submittable(questions.slice(0, 1), {}, { had: [], change: 1 })).toBe(false);
    // One the deputy took is not gone to by itself.
    expect(nextToExpand(questions, {}, 0)).toBe(2);
  });

  it('只改一道：面板里只有它，发出去只有它，带 change；同组的草稿和补充不跟着发', () => {
    const now = group(took(1), q(2));
    const draft = { ...pick(pick({}, 1, '不重试'), 2, '重试一次'), note: '整组补充' };
    const only = { had: [], change: 1 };
    expect(ns(panelQuestions(now, draft, only))).toEqual([1]);
    expect(answersFor(now, draft, only)).toEqual({ answers: [{ n: 1, option: '不重试' }], change: true });
    expect(answersFor(now, draft, { had: [1, 2] })).toEqual({
      answers: [
        { n: 1, option: '不重试' },
        { n: 2, option: '重试一次' },
      ],
      note: '整组补充',
    });
  });
});

describe('Thread 里的两行', () => {
  const event = (content: Parameters<typeof systemEvent>[2], expects: 'act' | null = 'act') => ({
    ...systemEvent(9, at(5), content),
    expects,
  });
  const line = { event: 'question_decided' as const, group: 7, decided: [], left: [1, 2] };

  it('替用户定了的留一行；一道都没定的不画，也不占一个空行', () => {
    const one = event({ ...line, decided: [{ n: 1, option: '重试一次', why: '能改回来', sure: 90 }], left: [2, 3] });
    expect(systemWords(one)).toBe('deputy 替你选了 Q1；Q2、Q3 留给你');
    expect(threadView([one], [])).toHaveLength(1);
    expect(threadView([event(line, null)], [])).toEqual([]);
  });

  it('autopilot 是谁开关的：用户，或者随着 end 关掉', () => {
    const words = (on: boolean, by: string) => systemWords(event({ event: 'autopilot_switched', on, by }));
    expect(words(true, 'user_1')).toBe('你打开了 autopilot');
    expect(words(false, 'user_1')).toBe('你关掉了 autopilot');
    expect(words(false, 'system')).toBe('Coordinator end 了，autopilot 一起关掉');
  });
});

it('Coordinator 的列表：开着 autopilot 有标记，deputy 定了没看过的写几题；关着和结束了什么都不多', () => {
  const marks = (fields: Parameters<typeof summaryOf>[1]) =>
    homeRow(coordinatorRow(summaryOf('c', fields), new Map()), NOW).marks;
  expect(marks({ autopilot: true, deputyUnseen: 4 })).toEqual(['deputy 定了 4 题', 'autopilot']);
  expect(marks({ autopilot: true, deputyUnseen: 0 })).toEqual(['autopilot']);
  // Turned off with some not looked at.
  expect(marks({ autopilot: false, deputyUnseen: 1 })).toEqual(['deputy 定了 1 题']);
  expect(marks({ autopilot: false, deputyUnseen: null })).toEqual([]);
  expect(marks({ state: 'ended', endedAt: at(20), autopilot: false, deputyUnseen: 2 })).toEqual([]);
});

it('deputy 的会话里没有接管，写明说的话只在这里算数', () => {
  const deputy = worker('deputy-2', idle(at(1)), { role: 'deputy' });
  const row = takeoverRow(deputy, true, true, null);
  expect(row).toEqual({ action: null, title: expect.stringContaining('只在这条会话里算数') });
  expect(takeoverRow(worker('deputy', idle(at(1)), { role: 'execute' }), true, false, null)).toMatchObject({
    action: '接管',
  });
});
