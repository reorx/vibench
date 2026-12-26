import { overviewFixture } from './support/coordinator-overview.ts';
import { QueryClient } from '@tanstack/react-query';
import { QUESTIONS_CANCELLED_REASON } from '@vibench/prompts';
import { describe, expect, it } from 'vitest';
import type { CoordinatorQuestion, CoordinatorQuestionGroupAnswerResponse } from '../src/lib/api/types.ts';
import { homeRow, inboxCount, inboxGroups } from '../src/lib/coordinator-home.ts';
import {
  answerInput,
  answerLines,
  answerRange,
  answerWords,
  askBar,
  askLabel,
  cancelWords,
  cardHead,
  closedWords,
  groupHead,
  groupWaiting,
  groupLines,
  groupPreview,
  groupState,
  openGroups,
  openQuestions,
  proposalOf,
  proposedState,
  questionBoard,
  questionGroups,
  questionPreview,
  questionSteps,
  replySeq,
  workerQuestionCards,
} from '../src/lib/coordinator-question.ts';
import { threadEntries } from '../src/lib/coordinator-thread-cache.ts';
import { threadView } from '../src/lib/coordinator-thread.ts';
import { workerLine } from '../src/lib/coordinator-work.ts';
import { ServerSync } from '../src/lib/sync.ts';
import {
  blockSummary,
  coordRow,
  detailOf,
  question,
  routerCall,
  summaryOf,
  userAnswers,
  userGroupAnswers,
  userSays,
  worker,
  workerReply,
} from '../src/storybook/coordinator/build.ts';

// Structured Questions on the desktop pages (kb/docs/coordinator/ui/02-work.md「答题卡」「底部」,
// 01-home.md): the words of a card and its bar, what is sent as an answer, and how the sync keeps an
// answered Question answered whatever arrives late.

const AT = '2026-12-03T07:00:00.000Z';
const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();
const ID = 'crd_1';

const options = [{ name: 'trigram', description: '中文也能搜，索引大一倍' }, { name: '分词扩展' }];
const q = (n: number, fields: Partial<CoordinatorQuestion> = {}) =>
  question(n, `第 ${n} 个问题？`, { options, recommend: '分词扩展', ...fields });

describe('回答发什么', () => {
  it('选项、原样的文字、两样都给；纯空白按没写', () => {
    expect(answerInput('trigram', '')).toEqual({ option: 'trigram' });
    expect(answerInput('trigram', ' \n  ')).toEqual({ option: 'trigram' });
    expect(answerInput(undefined, '  先别做\n\n')).toEqual({ text: '  先别做\n\n' });
    expect(answerInput('trigram', ' 但要加开关 ')).toEqual({ option: 'trigram', text: ' 但要加开关 ' });
    expect(answerInput(undefined, ' \n ')).toBeNull();
  });

  // A fixed-seed draw: a text with something in it goes exactly as written.
  it('property：非空白的文字一个字符都不改', () => {
    const pieces = [' ', '\n', '\t', '　', 'a', '中', '**', '`', '<q>', ' ', '👍'];
    let seed = 20261204;
    const next = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    for (let run = 0; run < 500; run += 1) {
      const text = Array.from({ length: next(12) }, () => pieces[next(pieces.length)]).join('');
      const sent = answerInput(undefined, text);
      if (text.trim() === '') expect(sent).toBeNull();
      else expect(sent).toEqual({ text });
    }
  });
});

describe('问题成组', () => {
  const group = (askedEntry: number, ns: number[], fields: Partial<CoordinatorQuestion> = {}) =>
    ns.map((n) => q(n, { askedEntry, createdAt: at(askedEntry), statusSince: at(askedEntry), ...fields }));

  it('Worker 只突出待答题，同组取消的题也进历史，答题仍打开原组', () => {
    const asked = questionGroups([
      ...group(7, [1, 2], { status: 'answered' }),
      ...group(9, [3], { status: 'cancelled' }),
      ...group(9, [4]),
    ]);
    const { history, pending, count } = workerQuestionCards(asked, false);
    expect(count).toBe(3);
    expect(history.map((card) => card.questions.map((each) => each.n))).toEqual([[1, 2], [3]]);
    expect(pending.map(({ card }) => card.questions.map((each) => each.n))).toEqual([[4]]);
    expect(pending[0]!.group).toBe(asked[1]);
  });

  it('property：每题只出现一次，结束后全都只读，重开仍按原状态分', () => {
    let seed = 20261215;
    const statuses = ['open', 'answered', 'skipped', 'cancelled'] as const;
    for (let run = 0; run < 64; run++) {
      const questions = Array.from({ length: run % 17 }, (_, i) => {
        seed = (seed * 48271) % 2147483647;
        return q(i + 1, { askedEntry: Math.floor(i / 3) + 1, status: statuses[seed % 4]! });
      });
      const asked = questionGroups(questions);
      for (const ended of [true, false]) {
        const { history, pending, count } = workerQuestionCards(asked, ended);
        const closed = questions.filter((each) => ended || each.status !== 'open');
        expect(count).toBe(closed.length);
        expect(history.flatMap((card) => card.questions)).toEqual(closed);
        expect(pending.flatMap(({ card }) => card.questions)).toEqual(ended ? [] : openQuestions(questions));
      }
    }
  });

  it('同一个 askedEntry 的是一组，组内按题号；旧数据每题一组', () => {
    const questions = [...group(7, [3, 2]), ...group(4, [1])];
    expect(questionGroups(questions).map((each) => [each.askedEntry, each.questions.map(({ n }) => n)])).toEqual([
      [4, [1]],
      [7, [2, 3]],
    ]);
  });

  it('等着的组：有题还 open 就算，等得最久的在前；条上最多三组，超出的按组计数', () => {
    const questions = [
      ...group(9, [1], { status: 'answered' }),
      ...group(8, [2, 3]),
      // Its first was cancelled and one is still open: the group waits as it did.
      q(4, { askedEntry: 2, createdAt: at(2), statusSince: at(20), status: 'cancelled' }),
      q(5, { askedEntry: 2, createdAt: at(2), statusSince: at(2) }),
      ...group(5, [6]),
      ...group(6, [7]),
    ];
    expect(openGroups(questions).map((each) => each.askedEntry)).toEqual([2, 5, 6, 8]);
    const bar = askBar(questions);
    expect(bar.rows.map((each) => each.askedEntry)).toEqual([2, 5, 6]);
    expect(bar.more).toBe(1);
    expect(bar.rows[0]).toMatchObject({ since: at(2) });
    expect(askBar(group(9, [1], { status: 'skipped' }))).toEqual({ rows: [], more: 0 });
  });

  it('一组一行的话：几题的写几个；一题的照旧', () => {
    expect(groupHead({ forWorker: 'app-download-planning', count: 3, question: '下载做在哪？' })).toEqual({
      who: 'app-download-planning 问了 3 个问题：',
      question: '下载做在哪？',
    });
    expect(groupHead({ forWorker: 'search-api', count: 1, question: '分词？' }).who).toBe('search-api 问：');
    expect(groupHead({ forWorker: null, count: 2, question: '名字？' }).who).toBe('Coordinator 问了 2 个问题：');
    expect(cardHead(3)).toBe('Coordinator 问了 3 个问题');
  });

  it('一组里还在等的：话取其中第一题，只数它们，取消的不算', () => {
    const [asked] = questionGroups([
      q(1, { askedEntry: 2, status: 'cancelled' }),
      q(2, { askedEntry: 2, impact: '第二题的影响' }),
      q(3, { askedEntry: 2, status: 'cancelled' }),
      q(4, { askedEntry: 2 }),
    ]);
    expect(groupWaiting(asked!)).toEqual({
      n: 2,
      count: 2,
      question: '第 2 个问题？',
      impact: '第二题的影响',
      forWorker: asked!.forWorker,
    });
  });

  it('回答覆盖的题号：连着的写区间，断开的逐个写', () => {
    expect(answerRange(['Q1'])).toBe('Q1');
    expect(answerRange(['Q1', 'Q2', 'Q3'])).toBe('Q1–Q3');
    expect(answerRange(['Q1', 'Q3'])).toBe('Q1、Q3');
    expect(answerRange(['Q4', 'Q5'])).toBe('Q4–Q5');
    expect(answerRange([])).toBe('');
  });

  it('回答气泡：一题一行，跳过的写没回答；旧的单题回答照原样', () => {
    const questions = [q(1), q(2), q(3)];
    const grouped = userGroupAnswers(9, AT, [
      { n: 1, option: 'trigram' },
      { n: 2, skipped: true },
      { n: 3, text: '  先别做\n下周  ' },
    ]);
    expect(grouped.links).toEqual(['Q1', 'Q2', 'Q3']);
    expect(answerLines(grouped.content, questions)).toEqual([
      { n: 1, words: 'A：trigram' },
      { n: 2, words: '没回答' },
      { n: 3, words: '  先别做\n下周  ' },
    ]);
    const old = userAnswers(9, AT, 1, { option: '分词扩展', text: '加个开关' });
    expect(answerLines(old.content, questions, old.links)).toEqual([{ n: null, words: 'B：分词扩展\n加个开关' }]);
  });

  it('选项按位置编字母', () => {
    expect(answerWords(q(1), { option: 'trigram' })).toBe('A：trigram');
    expect(answerWords(q(1), { text: '先别做' })).toBe('先别做');
    expect(answerWords(q(1), { option: '分词扩展', text: '加个开关' })).toBe('B：分词扩展\n加个开关');
    // The Question not read yet: the option reads by its name.
    expect(answerWords(undefined, { option: 'trigram' })).toBe('trigram');
  });

  it('组卡上题后面写什么：答了什么、没回答、已取消、end 时没答；还能答的不写', () => {
    expect(closedWords(q(2), false)).toBeNull();
    expect(closedWords(q(2), true)).toBe('end 时还没回答');
    expect(closedWords(q(2, { status: 'answered', answer: { option: 'trigram' } }), false)).toBe('你选了 A：trigram');
    expect(closedWords(q(2, { status: 'answered', answer: { text: '先别做\n下周再说' } }), true)).toBe(
      '你回答：先别做',
    );
    expect(closedWords(q(2, { status: 'answered', answer: { option: 'trigram', text: '加开关' } }), false)).toBe(
      '你选了 A：trigram，另外写了：加开关',
    );
    expect(closedWords(q(2, { status: 'skipped' }), false)).toBe('没回答');
    expect(closedWords(q(2, { status: 'cancelled', cancelReason: '不用定了' }), false)).toBe('已取消');
  });

  it('取消的原因：程序取消的用中文说为什么，Router 取消的照它写的；发给 Agent 的原因不上页面', () => {
    const bySystem = q(2, {
      status: 'cancelled',
      cancelledBy: 'system',
      forWorker: 'helper',
      cancelReason: QUESTIONS_CANCELLED_REASON,
    });
    expect(cancelWords(bySystem)).toBe('你直接对 helper 说了话，程序取消了这个问题');
    expect(cancelWords({ ...bySystem, forWorker: null })).toBe('程序取消了这个问题');
    expect(cancelWords(q(2, { status: 'cancelled', cancelledBy: 'router', cancelReason: '不用定了' }))).toBe(
      '不用定了',
    );
    expect(cancelWords(q(2, { status: 'cancelled', cancelledBy: 'router', cancelReason: null }))).toBeNull();
    expect(cancelWords(q(2))).toBeNull();
  });

  it('关联里的 E:seq 是提问时它最近的那条回复', () => {
    expect(replySeq(['search-api', '#42', 'E:01', 'E:9007199254740992', 'E:42'])).toBe(42);
    expect(replySeq(['search-api', '#42'])).toBeNull();
    expect(replySeq([])).toBeNull();
  });
});

describe('Worker 提的题', () => {
  // Proposed at seq 5 by search-api: Q1–Q3. A release moves askedEntry to the release's seq.
  const proposed = (n: number, fields: Partial<CoordinatorQuestion> = {}) =>
    q(n, { proposedEntry: 5, askedEntry: 5, forWorker: 'search-api', status: 'proposed', ...fields });
  const released = (n: number, fields: Partial<CoordinatorQuestion> = {}) =>
    proposed(n, { askedEntry: 9, status: 'open', statusSince: at(9), ...fields });
  const ids = ['Q1', 'Q2', 'Q3'];

  it('回复旁的标签：都没发、发了一部分、都发了、发了一部分取消一部分、都取消', () => {
    const words = (questions: CoordinatorQuestion[]) => proposalOf(ids, questions)?.words;
    expect(words([proposed(1), proposed(2), proposed(3)])).toBe('提了 3 道题，还没发给你');
    expect(words([released(1), released(2), proposed(3)])).toBe('提了 3 道题，1 道还没发给你');
    expect(words([released(1), released(2, { status: 'answered' }), released(3)])).toBe('提的 3 道题已发给你');
    expect(words([released(1), released(2), proposed(3, { status: 'cancelled' })])).toBe(
      '提的 3 道题发给你 2 道，取消了 1 道',
    );
    const cancelled = { status: 'cancelled' } as const;
    expect(words([proposed(1, cancelled), proposed(2, cancelled), proposed(3, cancelled)])).toBe('提的 3 道题都取消了');
  });

  it('标签只认这一回合提的、页面上已有的题；一道都没有就不画', () => {
    const questions = [proposed(1), proposed(2), proposed(3), q(4)];
    const proposal = proposalOf(['Q2', 'Q3'], questions)!;
    expect(proposal.questions.map(({ n }) => n)).toEqual([2, 3]);
    expect(proposal.words).toBe('提了 2 道题，还没发给你');
    expect(proposalOf(['Q7'], questions)).toBeNull();
    expect(proposalOf(undefined, questions)).toBeNull();
    expect(proposalOf([], questions)).toBeNull();
  });

  it('发出去之后点标签去发出的那一组；还有没发的时候只读', () => {
    expect(proposalOf(ids, [released(1), released(2), released(3)])!.go).toBe(1);
    expect(proposalOf(ids, [proposed(1, { status: 'cancelled' }), released(2), released(3)])!.go).toBe(2);
    expect(proposalOf(ids, [released(1), proposed(2), proposed(3)])!.go).toBeNull();
    expect(proposalOf(ids, [proposed(1, { status: 'cancelled' })])!.go).toBeNull();
  });

  it('只读时每题写现在怎样：还没发给你、已发给你、已取消', () => {
    expect(proposedState(proposed(1))).toBe('还没发给你');
    expect(proposedState(released(1, { status: 'answered' }))).toBe('已发给你');
    expect(proposedState(proposed(1, { status: 'cancelled' }))).toBe('已取消');
    expect(proposedState(released(1, { status: 'cancelled' }))).toBe('已取消');
  });

  it('待发的题不进组、不进「等你回答」；发出去的才算等你回答', () => {
    const questions = [released(1), proposed(2, { proposedEntry: 7, askedEntry: 7 })];
    expect(questionGroups(questions).map((group) => group.askedEntry)).toEqual([9]);
    expect(askBar(questions).rows.map((group) => group.askedEntry)).toEqual([9]);
    expect(openQuestions(questions).map(({ n }) => n)).toEqual([1]);
  });
});

describe('左栏的 Questions：一组一个条目', () => {
  const NOW = new Date(2026, 11, 22, 23, 45);
  /** Local on purpose: the days are the user's. */
  const on = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
  const asked = (n: number, askedEntry: number, since: string, fields: Partial<CoordinatorQuestion> = {}) =>
    q(n, { askedEntry, createdAt: since, statusSince: since, ...fields });
  const board = (questions: CoordinatorQuestion[], { limit = 10, ended = false } = {}) =>
    questionBoard(questions, { now: NOW, limit, ended });
  const ns = (groups: { questions: CoordinatorQuestion[] }[]) => groups.map((g) => g.questions.map(({ n }) => n));

  it('等你回答的在前（等得最久的先），再是还没发给你的，已结束的按天分段、最近结束的在上面', () => {
    const got = board([
      asked(1, 3, on(20, 14), { status: 'answered', statusSince: on(20, 15) }),
      asked(2, 5, on(21, 9), { status: 'answered', statusSince: on(22, 10) }),
      asked(3, 5, on(21, 9), { status: 'skipped', statusSince: on(22, 10) }),
      asked(4, 7, on(21, 9), { status: 'cancelled', statusSince: on(21, 11) }),
      asked(5, 9, on(22, 20)),
      asked(6, 9, on(22, 20)),
      asked(7, 11, on(22, 18)),
      asked(8, 12, on(22, 21), { proposedEntry: 12, status: 'proposed', forWorker: 'web-ui' }),
      // Withdrawn before it was ever sent: over, all the same.
      asked(9, 13, on(22, 21), { proposedEntry: 13, status: 'cancelled', statusSince: on(22, 22) }),
    ]);
    expect(ns(got.waiting)).toEqual([[7], [5, 6]]);
    expect(ns(got.held)).toEqual([[8]]);
    expect(got.days.map((day) => [day.label, ns(day.groups)])).toEqual([
      ['今天', [[9], [2, 3]]],
      ['昨天', [[4]]],
      ['12月20日', [[1]]],
    ]);
    expect([got.total, got.ended, got.more]).toEqual([7, 4, 0]);
    // What a row's time counts from: asked, proposed, over.
    expect(got.waiting[1]!.at).toBe(on(22, 20));
    expect(got.held[0]!.at).toBe(on(22, 21));
    expect(got.days[0]!.groups[1]!.at).toBe(on(22, 10));
  });

  it('标题：有题在等的写第一道还在等的，编号照旧是整组；没有题在等的写第一题', () => {
    const cancelled = { status: 'cancelled', statusSince: on(22, 11) } as const;
    const group = [asked(1, 3, on(22, 9), cancelled), asked(2, 3, on(22, 9)), asked(3, 3, on(22, 9))];
    const titles = (questions: CoordinatorQuestion[], ended = false) => {
      const { waiting, held, days } = board(questions, { ended });
      return [waiting, held, days.flatMap((day) => day.groups)].map((groups) => groups.map(({ title }) => title));
    };
    expect(titles(group)).toEqual([[group[1]!.question], [], []]);
    expect(ns(board(group).waiting)).toEqual([[1, 2, 3]]);
    // Nothing of it waits: ended with the Coordinator, cancelled, or not sent yet.
    expect(titles(group, true)).toEqual([[], [], [group[0]!.question]]);
    expect(titles(group.map((each) => ({ ...each, ...cancelled })))).toEqual([[], [], [group[0]!.question]]);
    const proposed = [4, 5].map((n) => asked(n, 7, on(22, 9), { proposedEntry: 7, status: 'proposed' }));
    const withdrawn = [{ ...proposed[0]!, ...cancelled }, proposed[1]!];
    expect(titles(withdrawn)).toEqual([[], [proposed[0]!.question], []]);
  });

  it('已结束的先列这么多组，其余的给个数；同一时刻结束的，后问的在上面', () => {
    const questions = [1, 2, 3, 4, 5].map((n) => asked(n, n, on(22, 9), { status: 'answered', statusSince: on(22, 10) }));
    const got = board(questions, { limit: 2 });
    expect(got.days.flatMap((day) => ns(day.groups))).toEqual([[5], [4]]);
    expect([got.ended, got.more]).toEqual([5, 3]);
  });

  it('Coordinator 已经 end：没答的和没发的也归到已结束', () => {
    const questions = [asked(1, 3, on(22, 9)), asked(2, 4, on(22, 10), { proposedEntry: 4, status: 'proposed' })];
    const got = board(questions, { ended: true });
    expect([got.waiting, got.held]).toEqual([[], []]);
    expect(got.days.flatMap((day) => day.groups.map((g) => g.state.words))).toEqual([
      'end 时还没发给你',
      'end 时还没回答',
    ]);
  });

  // A fixed-seed draw over every state, sent and not.
  it('property：每一题正好出现在一组里，三段加起来是全部组，没有重复，已结束的从新到旧', () => {
    let seed = 20261223;
    const next = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    const statuses = ['open', 'answered', 'skipped', 'cancelled', 'proposed'] as const;
    for (let run = 0; run < 200; run += 1) {
      const questions = Array.from({ length: next(30) }, (_, i) => {
        const askedEntry = 1 + Math.floor(i / 3) * 2;
        const status = statuses[next(statuses.length)]!;
        const sent = askedEntry % 4 === 1;
        return asked(i + 1, askedEntry, on(15 + next(8), next(24)), {
          status: sent && status === 'proposed' ? 'open' : !sent && status === 'open' ? 'proposed' : status,
          proposedEntry: sent ? null : askedEntry,
        });
      }).sort(() => next(3) - 1);
      const entries = new Set(questions.map(({ askedEntry }) => askedEntry));
      for (const ended of [false, true]) {
        const limit = 1 + next(12);
        const got = board(questions, { ended, limit });
        const whole = board(questions, { ended, limit: Number.POSITIVE_INFINITY });
        const over = whole.days.flatMap((day) => day.groups);
        const all = [...whole.waiting, ...whole.held, ...over];
        expect(all.flatMap((g) => g.questions.map(({ n }) => n)).sort((a, b) => a - b)).toEqual(
          questions.map(({ n }) => n).sort((a, b) => a - b),
        );
        expect(new Set(all.map((g) => g.askedEntry))).toEqual(entries);
        expect([whole.total, whole.ended]).toEqual([entries.size, over.length]);
        const listed = got.days.flatMap((day) => day.groups);
        expect(listed.length + got.more).toBe(over.length);
        expect(listed.map((g) => g.askedEntry)).toEqual(over.slice(0, limit).map((g) => g.askedEntry));
        expect(over.map((g) => g.at)).toEqual(over.map((g) => g.at).sort().reverse());
        expect(whole.waiting.every((g) => g.questions.some(({ status }) => status === 'open'))).toBe(true);
        expect(whole.held.every((g) => g.questions.some(({ status }) => status === 'proposed'))).toBe(true);
      }
    }
  });

  it('一组的状态：有一题等着就算等你；答了一部分的写其中几题没回答', () => {
    const words = (statuses: CoordinatorQuestion['status'][], ended = false) =>
      groupState(
        statuses.map((status, i) => q(i + 1, { status })),
        ended,
      ).words;
    expect(words(['open', 'cancelled'])).toBe('等你回答');
    expect(words(['proposed', 'cancelled'])).toBe('还没发给你');
    expect(words(['answered', 'answered'])).toBe('已答');
    expect(words(['answered', 'skipped', 'answered'])).toBe('已答，其中 1 题没回答');
    expect(words(['answered', 'skipped', 'skipped', 'cancelled'])).toBe('已答，其中 2 题没回答，1 题已取消');
    expect(words(['skipped', 'cancelled'])).toBe('没回答');
    expect(words(['cancelled', 'cancelled'])).toBe('已取消');
    expect(words(['open', 'cancelled'], true)).toBe('end 时还没回答');
  });

  it('写明是谁的、哪项工作：Worker 的写它的 Task，Coordinator 问的写看了谁的回复，查不出的不写', () => {
    const tasks = [{ n: 6, title: '搜索结果列表和跳转' }];
    const lines = (forWorker: string | null, about: CoordinatorQuestion['about']) =>
      groupLines([q(9, { forWorker, about }), q(10, { forWorker, about }), q(11, { forWorker, about })], tasks);
    expect(lines('search-web', { worker: 'search-web', task: 'T6' })).toEqual({
      ids: 'Q9–Q11',
      who: 'search-web',
      work: 'T6 搜索结果列表和跳转',
    });
    expect(lines(null, { worker: 'search-web', task: 'T6' })).toMatchObject({
      who: 'Coordinator',
      work: 'search-web · T6 搜索结果列表和跳转',
    });
    expect(lines(null, { worker: 'search-web', task: null }).work).toBe('search-web');
    expect(lines(null, { worker: null, task: null }).work).toBe('');
    // A Task the page does not have reads by its number.
    expect(lines('search-web', { worker: 'search-web', task: 'T9' }).work).toBe('T9');
  });

  it('停在一题上：题目、结果、谁问的和时间', () => {
    const show = (fields: Partial<CoordinatorQuestion>, ended = false) =>
      questionPreview(asked(10, 9, on(21, 14, 2), fields), NOW, ended);
    expect(show({ forWorker: 'search-web' })).toEqual({
      title: '第 10 个问题？',
      summary: '等你回答 · 来自 search-web',
      when: '昨天 14:02 问的 · 建议 B：分词扩展',
      waits: true,
    });
    expect(show({}, true)).toMatchObject({ summary: 'end 时还没回答', when: '昨天 14:02 问的', waits: false });
    expect(show({ forWorker: 'search-web', proposedEntry: 9, status: 'proposed' })).toMatchObject({
      summary: '还没发给你 · search-web 提的',
      when: '昨天 14:02 提出',
      waits: false,
    });
    const answered = { status: 'answered', statusSince: on(22, 9, 30), answer: { option: 'trigram' } } as const;
    expect(show({ forWorker: 'search-web', ...answered })).toMatchObject({
      summary: '你选了 A：trigram',
      when: 'search-web · 昨天 14:02 问的 · 09:30 提交',
    });
    // Proposed first: when it was sent is not at hand, when it was proposed is.
    expect(show({ forWorker: 'search-web', proposedEntry: 5, ...answered }).when).toBe(
      'search-web · 昨天 14:02 提出 · 09:30 提交',
    );
    expect(show({ status: 'cancelled', cancelledBy: 'router', cancelReason: '不用定了', statusSince: on(22, 9) }))
      .toMatchObject({ summary: '已取消 · 不用定了', when: '昨天 14:02 问的 · 09:00 取消' });
    expect(show({ status: 'cancelled', cancelReason: null }).summary).toBe('已取消');
  });

  it('停在一组上：谁的、哪项工作、每个问题的结果和时间', () => {
    const about = { worker: 'search-web', task: 'T6' };
    const group = [
      asked(9, 9, on(21, 14), { forWorker: 'search-web', about, status: 'answered', statusSince: on(22, 9), answer: { option: 'trigram' } }),
      asked(10, 9, on(21, 14), { forWorker: 'search-web', about, status: 'skipped', statusSince: on(22, 9) }),
    ];
    expect(groupPreview(group, { tasks: [{ n: 6, title: '搜索结果' }], now: NOW, ended: false })).toEqual({
      who: 'search-web',
      work: 'T6 搜索结果',
      lines: [
        { n: 9, question: '第 9 个问题？', words: '你选了 A：trigram' },
        { n: 10, question: '第 10 个问题？', words: '没回答' },
      ],
      when: '昨天 14:00 问的 · 09:00 提交',
    });
  });
});

describe('一个问题的过程', () => {
  const steps = (questions: CoordinatorQuestion[], detail: Parameters<typeof questionSteps>[1]) =>
    questionSteps(questions, detail).map(({ words, at: when, why, go }) => [words, when, why, go]);
  const card = { to: 'card' };
  const answer = { to: 'answer', seq: 12 };
  const sent = { askedAt: at(5), answer: null };
  const done = { askedAt: at(5), answer: { seq: 12, note: null } };
  const asked = (fields: Partial<CoordinatorQuestion> = {}) => q(1, { askedEntry: 9, createdAt: at(5), ...fields });
  const answered = { status: 'answered', statusSince: at(17), answer: { option: 'trigram' } } as const;

  it('Coordinator 自己问的、替 Worker 问的、Worker 提出再发给你的', () => {
    expect(steps([asked()], sent)).toEqual([['Coordinator 问你', at(5), null, card]]);
    expect(steps([asked({ forWorker: 'web', ...answered })], done)).toEqual([
      ['Coordinator 替 web 问你', at(5), null, card],
      ['你回答了', at(17), '等了 12 分钟', answer],
    ]);
    expect(steps([asked({ forWorker: 'web', proposedEntry: 7, createdAt: at(1), ...answered })], done)).toEqual([
      ['web 提出', at(1), null, null],
      ['Coordinator 发给你', at(5), null, card],
      ['你回答了', at(17), '等了 12 分钟', answer],
    ]);
  });

  it('还没发给你的只有提出；没发就取消的不写发给你', () => {
    const proposed = { forWorker: 'web', proposedEntry: 9, createdAt: at(1) } as const;
    const nothing = { askedAt: null, answer: null };
    expect(steps([asked({ ...proposed, status: 'proposed' })], nothing)).toEqual([['web 提出', at(1), null, null]]);
    expect(
      steps([asked({ ...proposed, status: 'cancelled', cancelledBy: 'router', statusSince: at(8) })], nothing),
    ).toEqual([
      ['web 提出', at(1), null, null],
      ['Coordinator 取消', at(8), null, null],
    ]);
  });

  it('只看一题：空着的写你提交时没回答这题；整组有一题答了就是你回答了', () => {
    const skipped = { ...asked({ status: 'skipped', statusSince: at(17) }), n: 2 };
    expect(steps([skipped], done).at(-1)).toEqual(['你提交时没回答这题', at(17), '等了 12 分钟', answer]);
    expect(steps([skipped, asked(answered)], done).at(-1)![0]).toBe('你回答了');
    // A group may be submitted with nothing answered.
    expect(steps([skipped, { ...skipped, n: 3 }], done).at(-1)![0]).toBe('你提交时都没回答');
  });

  it('取消的写谁取消的；只取消了其中几题的写是哪几题，按时间排', () => {
    const off = (n: number, cancelledBy: 'router' | 'system', minute: number) => ({
      ...asked({ status: 'cancelled', cancelledBy, statusSince: at(minute) }),
      n,
    });
    expect(steps([off(1, 'system', 8)], sent).at(-1)).toEqual(['程序取消', at(8), null, null]);
    expect(steps([asked(answered), off(2, 'router', 8), off(3, 'router', 8)], done).map(([words]) => words)).toEqual([
      'Coordinator 问你',
      'Coordinator 取消 Q2–Q3',
      '你回答了',
    ]);
  });

  it('另外读取的还没读到：知道发过就仍写发给你，不写时间；直接问的时间页面自己有', () => {
    expect(steps([asked({ forWorker: 'web', proposedEntry: 7, createdAt: at(1), ...answered })], undefined)).toEqual([
      ['web 提出', at(1), null, null],
      ['Coordinator 发给你', null, null, card],
      ['你回答了', at(17), null, null],
    ]);
    expect(steps([asked(answered)], undefined)).toEqual([
      ['Coordinator 问你', at(5), null, card],
      ['你回答了', at(17), '等了 12 分钟', null],
    ]);
  });
});

describe('Thread 和 Workers', () => {
  it('题组还没读到时保留问题和 Worker，隐藏回复的 entry 编号', () => {
    expect(askLabel(['Q1', 'alice', 'E:19'])).toBe('ask_user Q1 alice');
  });

  it('ask_user 在提问的位置是一张卡，被拒绝的那次只是一行工具调用', () => {
    const refused = { ...routerCall(3, AT, 1, 'ask_user', {}), rejected: true };
    const [block] = threadView(
      [
        userSays(1, AT, '做搜索', 1),
        routerCall(2, AT, 1, 'write_status', {}),
        refused,
        routerCall(4, AT, 1, 'ask_user', {}, ['Q1']),
        routerCall(5, AT, 1, 'record_decision', {}, ['D1']),
      ],
      [blockSummary(1, 'done')],
    );
    expect(block?.kind === 'block' && block.actions.map((row) => row.kind)).toEqual(['tools', 'question', 'tools']);
    expect(block?.kind === 'block' && block.actions[0]).toMatchObject({
      labels: ['write_status', 'ask_user（被拒绝）'],
    });
    expect(block?.kind === 'block' && block.actions[1]).toMatchObject({ entry: { seq: 4 } });
  });

  it('排着的回答和别的用户消息一样算进排着', () => {
    const items = threadView([userAnswers(7, AT, 2, { option: 'trigram' })], []);
    expect(items).toMatchObject([{ kind: 'queued', entries: [{ seq: 7, kind: 'user.answer' }] }]);
  });

  it('Workers 列表第二行先写替它问的、还 open 的那个问题', () => {
    const waiting = worker('search-api', { state: 'waiting_user', waitingFor: 'question', reason: null, since: AT });
    const now = new Date(at(30));
    const questions = [
      q(1, { forWorker: 'search-api', status: 'cancelled' }),
      q(3, { forWorker: 'search-api', statusSince: at(5) }),
      q(2, { forWorker: 'search-api', statusSince: at(3) }),
    ];
    expect(workerLine(waiting, { tasks: [], questions, now })).toBe('Q2 第 2 个问题？');
    expect(workerLine(waiting, { tasks: [], questions: [], now })).toBeNull();
    expect(workerReply(1, AT, 'search-api', '好了').kind).toBe('worker.turn_end');
  });
});

describe('首页认 question', () => {
  const asked = (n: number, since: string, forWorker: string | null = 'search-api', count = 1) => ({
    kind: 'question' as const,
    n,
    count,
    question: `第 ${n} 个问题？`,
    impact: 'T3 停在这里',
    forWorker,
    askedEntry: 40 + n,
    since,
  });
  const now = new Date(at(30));

  it('一组一行，写法和「等你回答」条一样；点了去组里最小的还 open 的那题', () => {
    const [group] = inboxGroups([coordRow(ID, { attention: [asked(2, at(10)), asked(4, at(20), null, 3)] })], now);
    expect(group?.items).toEqual([
      {
        key: 'Q2',
        kind: 'question',
        id: 'Q2',
        title: 'search-api 问：第 2 个问题？',
        sub: 'T3 停在这里',
        ago: '20m',
        report: null,
        target: { kind: 'question', n: 2 },
      },
      expect.objectContaining({
        key: 'Q4',
        // A group has several short IDs: none stands for it.
        id: null,
        title: 'Coordinator 问了 3 个问题：第 4 个问题？',
        target: { kind: 'question', n: 4 },
      }),
    ]);
    expect(inboxCount([group!])).toBe(2);
  });

  it('列表里的图标和「等你 N」按组数，和挡路的 Flag 算在一起，超过 20 条按总数', () => {
    const row = coordRow(ID, { attention: [asked(1, at(10), null, 4)], attentionCount: 23 });
    expect(homeRow(row, now)).toMatchObject({ icon: 'waiting_user', wait: { text: '等你 23', tone: 'amber' } });
    const stopped = coordRow(ID, {
      router: { state: 'stopped', reason: null },
      attention: [{ kind: 'router', since: at(1) }, asked(1, at(10))],
    });
    expect(homeRow(stopped, now)).toMatchObject({ icon: 'error', wait: { text: 'Coordinator 停下了' } });
  });
});

// ---- the sync ----

interface Call {
  name: string;
  args: unknown[];
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

function harness() {
  const calls: Call[] = [];
  const call =
    (name: string) =>
    (...args: unknown[]) =>
      new Promise((resolve, reject) => calls.push({ name, args, resolve, reject }));
  const api = {
    getCoordinator: (...args: unknown[]) => call('detail')(...args).then(overviewFixture),
    getCoordinatorThread: call('thread'),
    getCoordinatorEntry: call('entry'),
    answerCoordinatorQuestionGroup: call('answer'),
  };
  const sync = new ServerSync(new QueryClient(), api as never).coordinators;
  const take = async (name: string): Promise<Call> => {
    for (let turn = 0; turn < 50; turn += 1) {
      const found = calls.findIndex((each) => each.name === name);
      if (found >= 0) return calls.splice(found, 1)[0]!;
      await Promise.resolve();
    }
    throw new Error(`no ${name} call; waiting: ${calls.map((each) => each.name).join(', ')}`);
  };
  const settle = async () => {
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
  };
  return { sync, calls, take, settle };
}

const page = (rev: number, entries: unknown[], fields: object = {}) => ({
  rev,
  entries,
  blocks: [],
  hasBefore: false,
  hasAfter: false,
  lastSeq: null,
  stableSeq: null,
  ...fields,
});
const detail = (rev: number, questions: CoordinatorQuestion[], fields: object = {}) =>
  detailOf(summaryOf(ID), { rev, questions, ...fields });
const chosen = { option: 'trigram' };
const settled = (n: number, status: CoordinatorQuestion['status']) =>
  q(n, { askedEntry: 7, status, ...(status === 'answered' ? { answer: chosen } : {}) });
const open = (n: number, askedEntry = 7) => q(n, { askedEntry });

/** The receipt of a group of three: one answered, one cancelled meanwhile, one skipped. */
const response = (rev: number): CoordinatorQuestionGroupAnswerResponse => ({
  rev,
  questions: [settled(1, 'answered'), settled(2, 'cancelled'), settled(3, 'skipped')],
  entry: userGroupAnswers(9, AT, [
    { n: 1, ...chosen },
    { n: 3, skipped: true },
  ]),
});

async function opened(questions = [open(1), open(2), open(3)]) {
  const h = harness();
  h.sync.watch(ID);
  void h.sync.refresh(ID);
  (await h.take('detail')).resolve(detail(1, questions));
  (await h.take('thread')).resolve(page(2, []));
  await h.settle();
  const statuses = () => h.sync.detail(ID)!.detail.questions.map((each) => each.status);
  return { ...h, statuses };
}

describe('整组回答和同步', () => {
  it('回执写回整组和回答那一条；更早发出的读把哪一题都盖不回 open', async () => {
    const h = await opened();
    void h.sync.refresh(ID);
    const slow = await h.take('detail');
    const done = h.sync.answerGroup(ID, 7, [{ n: 1, ...chosen }]);
    const call = await h.take('answer');
    expect(call.args).toEqual([ID, 7, { answers: [{ n: 1, ...chosen }] }]);
    call.resolve(response(5));
    await done;
    expect(h.statuses()).toEqual(['answered', 'cancelled', 'skipped']);
    expect(threadEntries(h.sync.thread(ID)).map((entry) => entry.seq)).toEqual([9]);
    expect(h.sync.detail(ID)!.digests.questions).toBeUndefined();
    slow.resolve(detail(3, [open(1), open(2), open(3)]));
    await h.settle();
    expect(h.sync.detail(ID)!.digests.questions).toBeUndefined();
    expect(h.statuses()).toEqual(['answered', 'cancelled', 'skipped']);
  });

  it('只改一道：带上 change，别的题不在里面也不动', async () => {
    const h = await opened([settled(1, 'answered'), open(2)]);
    const done = h.sync.answerGroup(ID, 7, [{ n: 1, option: '分词扩展' }], undefined, true);
    const call = await h.take('answer');
    expect(call.args).toEqual([ID, 7, { answers: [{ n: 1, option: '分词扩展' }], change: true }]);
    call.resolve({ rev: 5, questions: [settled(1, 'answered'), open(2)], entry: response(5).entry });
    await done;
    expect(h.statuses()).toEqual(['answered', 'open']);
  });

  it('一题都没答也发得出去', async () => {
    const h = await opened();
    void h.sync.answerGroup(ID, 7, []);
    expect((await h.take('answer')).args).toEqual([ID, 7, { answers: [] }]);
  });

  it('被拒绝（整组已经答过或取消了）：抛给页面，随即重读到服务端的状态，不重发', async () => {
    const h = await opened();
    const done = h.sync.answerGroup(ID, 7, [{ n: 1, text: '好' }]);
    (await h.take('answer')).reject(new Error('question_not_open'));
    await expect(done).rejects.toThrow('question_not_open');
    (await h.take('detail')).resolve(
      detail(6, [settled(1, 'cancelled'), settled(2, 'cancelled'), settled(3, 'cancelled')]),
    );
    await h.settle();
    expect(h.statuses()).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(h.calls.filter((each) => each.name === 'answer')).toEqual([]);
  });

  it('换代之后才回来的回执不写缓存，另读确认，不重发', async () => {
    const h = await opened();
    const done = h.sync.answerGroup(ID, 7, [{ n: 1, ...chosen }]);
    const call = await h.take('answer');
    h.sync.ready();
    (await h.take('detail')).resolve(detail(1, [open(1), open(2), open(3)]));
    await h.settle();
    call.resolve(response(99));
    await done;
    expect(h.statuses()).toEqual(['open', 'open', 'open']);
    expect(threadEntries(h.sync.thread(ID))).toEqual([]);
    await h.take('detail');
    expect(h.calls.filter((each) => each.name === 'answer')).toEqual([]);
  });

  /** Two groups open on the page, an answer to each on its way. */
  async function bothSent() {
    const h = await opened([open(1), open(2, 8), open(3, 8)]);
    // The push channel is there: a `ready` from here on is a new connection.
    h.sync.ready();
    (await h.take('detail')).resolve(detail(1, [open(1), open(2, 8), open(3, 8)]));
    await h.settle();
    // A read that left before either answer was recorded.
    void h.sync.refresh(ID);
    const slow = await h.take('detail');
    const sends = [h.sync.answerGroup(ID, 7, [{ n: 1, ...chosen }]), h.sync.answerGroup(ID, 8, [{ n: 2, ...chosen }])];
    const calls = [await h.take('answer'), await h.take('answer')];
    return { ...h, slow, calls, sends };
  }
  const receipts: CoordinatorQuestionGroupAnswerResponse[] = [
    { rev: 3, questions: [settled(1, 'answered')], entry: userGroupAnswers(9, AT, [{ n: 1, ...chosen }]) },
    {
      rev: 4,
      questions: [
        q(2, { askedEntry: 8, status: 'answered', answer: chosen }),
        q(3, { askedEntry: 8, status: 'skipped' }),
      ],
      entry: userGroupAnswers(10, AT, [
        { n: 2, ...chosen },
        { n: 3, skipped: true },
      ]),
    },
  ];
  const stale = () => detail(2, [open(1), open(2, 8), open(3, 8)]);

  // Every order the two receipts and the older read can land in.
  for (const order of [
    ['first', 'second', 'slow'],
    ['first', 'slow', 'second'],
    ['second', 'first', 'slow'],
    ['second', 'slow', 'first'],
    ['slow', 'first', 'second'],
    ['slow', 'second', 'first'],
  ] as const)
    it(`两组的回执和一份更早的全貌按 ${order.join('、')} 到：谁回来谁收起，谁也盖不掉谁`, async () => {
      const h = await bothSent();
      const landed = new Set<string>();
      for (const which of order) {
        if (which === 'first') h.calls[0]!.resolve(receipts[0]);
        else if (which === 'second') h.calls[1]!.resolve(receipts[1]);
        else h.slow.resolve(stale());
        landed.add(which);
        await h.settle();
        expect(h.statuses(), `after ${which}`).toEqual([
          landed.has('first') ? 'answered' : 'open',
          landed.has('second') ? 'answered' : 'open',
          landed.has('second') ? 'skipped' : 'open',
        ]);
      }
      await Promise.all(h.sends);
    });

  it('回执之后发出的全貌整份生效；换代之后的读不受上一代回执的限制', async () => {
    const h = await bothSent();
    h.calls[1]!.resolve(receipts[1]);
    h.calls[0]!.resolve(receipts[0]);
    await h.settle();
    // Read after both: whatever it says, an End in between included, is how things stand.
    h.slow.resolve(detail(9, [settled(1, 'answered'), q(2, { askedEntry: 8, status: 'cancelled' }), q(4)]));
    await h.settle();
    expect(h.statuses()).toEqual(['answered', 'cancelled', 'open']);
    // The read the commands asked for while that one was on its way: left unanswered, dropped by `ready`.
    await h.take('detail');
    h.sync.ready();
    // Another server process counts its revisions from the start again.
    (await h.take('detail')).resolve(detail(1, [open(1), open(2, 8), q(4)]));
    await h.settle();
    expect(h.statuses()).toEqual(['open', 'open', 'open']);
  });

  it('定位很早的答题卡：读含它的那一段，带正常的缺页', async () => {
    const h = harness();
    void h.sync.loadAt(ID, 120);
    expect((await h.take('thread')).args[1]).toEqual({ after: 95, limit: 50 });
    void h.sync.loadAt(ID, 3);
    expect((await h.take('thread')).args[1]).toEqual({ after: 0, limit: 50 });
  });

  it('展开关联的回复只读不存：不在已读段里的条目不进分页缓存', async () => {
    const h = await opened();
    const reading = h.sync.readEntry(ID, 3);
    (await h.take('entry')).resolve({ rev: 4, entry: workerReply(3, AT, 'search-api', '全文'), blocks: [] });
    expect((await reading).content).toMatchObject({ reply: '全文' });
    expect(threadEntries(h.sync.thread(ID))).toEqual([]);
  });

  it('已经读到、没被截断的那条直接用，不另请求', async () => {
    const h = harness();
    void h.sync.loadAt(ID, 1);
    (await h.take('thread')).resolve(page(1, [workerReply(1, AT, 'search-api', '全文')], { lastSeq: 1 }));
    await h.settle();
    expect((await h.sync.readEntry(ID, 1)).content).toMatchObject({ reply: '全文' });
    expect(h.calls).toEqual([]);
  });
});
