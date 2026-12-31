import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { ApiError } from '../src/lib/api/client.ts';
import { readFailure } from '../src/lib/coordinator-error.ts';
import type { CoordinatorArtifact, CoordinatorMessageReview, CoordinatorReview } from '../src/lib/api/types.ts';
import { type AnnotationDraft, isHandled } from '../src/lib/coordinator-annotations.ts';
import { artifactId } from '../src/lib/coordinator-artifacts.ts';
import {
  aboutWords,
  dealtLine,
  dealtWords,
  deputyOnFile,
  filesSaid,
  filesSaidText,
  groupTitle,
  heldTask,
  leaveWords,
  liveDraft,
  nextStep,
  shownState,
  nextUndone,
  notOpenWords,
  pastReviews,
  pressGuard,
  questionTitle,
  requestedFiles,
  reviewActions,
  reviewAttention,
  reviewGroup,
  reviewMark,
  notOpened,
  reviewPile,
  reviewRank,
  requestOpens,
  reviewRows,
  reviewStanding,
  sendTip,
  sendWords,
  shelveWords,
  tabWords,
  versionNote,
  viewerRow,
  waitingFiles,
  workerReview,
} from '../src/lib/coordinator-reviews.ts';
import { isQueuedInput, onlyShelved, type ThreadEntry } from '../src/lib/coordinator-thread.ts';
import { artifact, routerCall, userPoints, userSays } from '../src/storybook/coordinator/build.ts';

const clock = (hour: number, minute: number) => new Date(2026, 11, 22, hour, minute).toISOString();
const NOW = new Date(2026, 11, 22, 15, 40);

/** A file of its own path, submitted at 15:00. */
const file = (n: number, title: string, fields: Partial<CoordinatorArtifact> = {}) =>
  artifact(n, title, {
    path: `/docs/${n}.md`,
    entry: n * 10 + (fields.version ?? 1),
    createdAt: clock(15, 0),
    ...fields,
  });

const review = (
  n: number,
  state: CoordinatorReview['state'],
  fields: Partial<CoordinatorReview> = {},
): CoordinatorReview => ({
  n,
  state,
  version: 1,
  request: { entry: 100, at: clock(15, 0), note: null },
  entry: state === 'waiting' ? 100 : 200,
  at: clock(15, 30),
  comments: state === 'comments' ? 2 : 0,
  reason: null,
  deputy: null,
  started: null,
  ...fields,
});

const requestAt = (entry: number, note: string | null = null) => ({ entry, at: clock(15, entry - 100), note });

const PLAN = file(3, '搜索接口的 plan', {
  worker: 'search-api',
  forUser: '分页的取舍',
  about: { task: 'T1', text: '搜索接口' },
});
const PLAN_2 = { ...PLAN, version: 2, entry: 60, createdAt: clock(15, 20) };
const PAGE = file(5, '结果页设计稿', { worker: 'search-web', about: { task: null, text: '画一版结果页' } });
const CLI = file(8, 'CLI 的用法', { worker: 'search-cli', about: { task: 'T5', text: 'CLI' } });
const LIST = [PLAN, PAGE, CLI];

it('等你看的文件写明 deputy 在看、没看成，还是已经先开工', () => {
  const looked = (state: 'looking' | 'done' | 'failed', started: string | null = null) =>
    deputyOnFile(
      review(3, 'waiting', { deputy: { state, since: clock(15, 0), version: 1, choices: [] }, started }),
      new Date(clock(16, 30)),
    );
  expect(looked('looking')).toBe('deputy 在看');
  expect(looked('done', clock(16, 20))).toMatch(/^\d\d:20 已先开工$/);
  expect(looked('failed', clock(16, 20))).toMatch(/^deputy 没看成，\d\d:20 已先开工$/);
  expect(looked('failed')).toBe('deputy 没看成');
  expect(looked('done')).toBeNull();
  expect(deputyOnFile(review(3, 'waiting'), new Date(clock(16, 30)))).toBeNull();
});

it('reports a replacement at either Read button even when the list catches up after the refusal', () => {
  const refusal = { key: 'A3-1', error: new ApiError(409, 'review_not_open', 'gone') };
  expect(readFailure(refusal, LIST)).toBe('这份文件已经不在等你审阅');
  expect(readFailure(refusal, [...LIST, PLAN_2])).toBe('A3-2 刚交上来，看看新的这一版');
  expect(readFailure({ ...refusal, error: new Error('断线') }, LIST)).toContain('断线');
});

const NO_DRAFT: AnnotationDraft = {
  verdict: null,
  why: '',
  annotations: [],
  items: [],
  marks: [],
  words: '',
  wordPictures: [],
  placed: {},
  marked: {},
  back: [],
  sending: false,
  failure: null,
};
const LGTM: AnnotationDraft = { ...NO_DRAFT, verdict: 'lgtm' };
const shelved = (why = ''): AnnotationDraft => ({ ...NO_DRAFT, verdict: 'shelved', why });
const written = (words: string, count = 0): AnnotationDraft => ({
  ...NO_DRAFT,
  words,
  annotations: Array.from({ length: count }, (_, n) => ({
    id: `${n}`,
    quote: '引文',
    start: n,
    end: n + 2,
    text: '话',
  })),
});
const drafts = (held: Record<string, AnnotationDraft>) => (id: string) => held[id] ?? NO_DRAFT;

describe('结果的下一步', () => {
  const result = { ...CLI, kind: 'result' as const };
  const plan = { ...PLAN, kind: 'plan' as const };
  const list = [plan, result];
  const waits = [review(3, 'waiting'), review(8, 'waiting')];
  const task = [{ n: 5, status: 'doing' }];
  const step = (shown: CoordinatorArtifact, held: Record<string, AnnotationDraft>, reviews = waits, tasks = task) => {
    const pile = reviewPile({ shown, group: list, list, reviews, draft: drafts(held) });
    const actions = reviewActions(shown, { reviews, list });
    return nextStep({ pile, actions, shown, reviews, tasks, review: reviews.find((r) => r.n === shown.n) ?? null });
  };
  it('不替同组方案发 LGTM，已读也不计入 Send 的份数', () => {
    const accepted = { 'A3-1': LGTM };
    const done = [waits[0]!, review(8, 'read')];
    expect(step(result, {})).toMatchObject({ act: 'read', tip: '看完了就点它，不会给 Coordinator 发消息' });
    expect(step(plan, accepted, done).words).toBe('Send 1 份');
    expect(step(result, accepted).act).toBe('read');
    expect(step(result, accepted, done)).toMatchObject({ act: 'send', words: 'Send 1 份' });
    expect(step(result, { ...accepted, 'A8-1': written('改') }).words).toBe('Send 2 份');
    expect(step(plan, accepted).words).toBe('Send 1 份');
    expect(step(result, {}, [review(3, 'lgtm'), waits[1]!]).tip).toContain('T5 接着往下做');
    expect(step(result, {}, [waits[1]!], [{ n: 5, status: 'done' }]).tip).toContain('不会');
    expect(step(result, {}, done)).toMatchObject({ act: null, words: '已读' });
    expect(step(result, { 'A8-1': written('再改') }, done).act).toBe('send');
  });
  it('写意见、删掉，升级以前未发的表态失效', () => {
    expect(reviewActions(result, { reviews: waits, list })).toEqual({ read: true, lgtm: false, shelve: false });
    for (const draft of [LGTM, shelved(), written('')]) expect(step(result, { 'A8-1': draft }).act).toBe('read');
    expect(step(result, { 'A8-1': { ...LGTM, words: '改一下' } }).act).toBe('send');
    for (const reviews of [[], [review(8, 'withdrawn')], [review(8, 'comments')]])
      expect(step(result, {}, reviews).act).toBeNull();
    for (const kind of ['plan', 'result', null] as const)
      expect(shownState(review(8, 'lgtm'), kind)).toBe(kind === 'result' ? 'read' : 'lgtm');
    expect(reviewMark(review(8, 'lgtm'), result)?.words).toBe('看过');
    const newer = { ...result, version: 2, entry: 60, kind: 'plan' as const };
    const old = review(8, 'lgtm');
    expect(reviewMark(old, newer, [newer, result])?.words).toBe('看过 A8-1');
    expect(reviewMark(old, { ...newer, kind: 'result' }, [CLI])?.words).toBe('LGTM A8-1');
    expect(tabWords(review(8, 'read'), result, result)).toBe('看过');
    expect(versionNote(review(8, 'read'), result)).toBe('你看过了');
    expect(dealtLine([{ artifact: 'A8-1', verdict: 'read' }], [])).toBe('看过了 A8-1');
  });
});

describe('哪些文件在等用户', () => {
  it('等得最久的在前；一次请看的几个按编号；写的是最新版', () => {
    const reviews = [review(3, 'waiting', { request: requestAt(120) }), review(5, 'waiting'), review(8, 'waiting')];
    expect(waitingFiles(reviews, [...LIST, PLAN_2]).map(({ artifact: { n, version } }) => [n, version])).toEqual([
      [5, 1],
      [8, 1],
      [3, 2],
    ]);
  });

  it('同一次请看的算一件事，处理了的不在里面', () => {
    const reviews = [
      review(3, 'waiting', { request: requestAt(100, '看完就开工') }),
      review(5, 'lgtm'),
      review(8, 'waiting', { request: requestAt(110) }),
    ];
    expect(reviewAttention(reviews, LIST)).toEqual([
      {
        kind: 'review',
        entry: 100,
        artifacts: [{ id: 'A3-1', title: '搜索接口的 plan', kind: null, forUser: '分页的取舍' }],
        note: '看完就开工',
        since: clock(15, 0),
      },
      {
        kind: 'review',
        entry: 110,
        artifacts: [{ id: 'A8-1', title: 'CLI 的用法', kind: null, forUser: null }],
        note: null,
        since: clock(15, 10),
      },
    ]);
  });

  it('Worker 那一行', () => {
    const files = waitingFiles([review(3, 'waiting'), review(5, 'waiting')], LIST);
    expect(workerReview('search-api', files)).toEqual({ words: '等你审阅它交的 A3-1', since: clock(15, 0) });
    expect(workerReview('search-cli', files)).toBeNull();
    const all = files.map((each) => ({ ...each, artifact: { ...each.artifact, worker: 'search-api' } }));
    expect(workerReview('search-api', all)!.words).toBe('等你审阅它交的 2 个文件');
  });

  it('文件是给哪件事的：有 Task 写编号和标题，没有就写派给它的那句话；做完的 Task 不算在等', () => {
    expect([aboutWords(PLAN), aboutWords(PAGE), aboutWords(file(9, '别的'))]).toEqual([
      'T1 搜索接口',
      '「画一版结果页」',
      null,
    ]);
    const tasks = [
      { n: 1, status: 'done' },
      { n: 5, status: 'todo' },
    ];
    expect([heldTask(PLAN, tasks), heldTask(PAGE, tasks), heldTask(CLI, tasks)]).toEqual([null, null, 'T5']);
  });
});

describe('从通知点进来', () => {
  it('打开那次请看里还在等的第一个，写最新版；都处理了就打开第一个，被别的请看接走了就没有', () => {
    const list = [...LIST, PLAN_2];
    const all = [review(8, 'waiting'), review(3, 'waiting'), review(5, 'waiting', { request: requestAt(110) })];
    expect(requestOpens(100, all, list)).toBe('A3-2');
    expect(requestOpens(100, [review(3, 'lgtm'), review(8, 'waiting')], list)).toBe('A8-1');
    expect(requestOpens(100, [review(8, 'lgtm'), review(5, 'comments')], list)).toBe('A5-1');
    expect(requestOpens(90, all, list)).toBeNull();
    expect(requestOpens(100, all, [])).toBeNull();
  });
});

describe('左栏的标记', () => {
  it.each([
    ['waiting', 1, { words: '等你审阅', newer: null }],
    ['waiting', 2, { words: '等你审阅', newer: null }],
    ['lgtm', 1, { words: 'LGTM', newer: null }],
    ['lgtm', 2, { words: 'LGTM A3-1', newer: '有新版 A3-2' }],
    ['comments', 1, { words: '提过意见', newer: null }],
    ['shelved', 2, { words: '已搁置 A3-1', newer: '有新版 A3-2' }],
  ] as const)('%s，最新是第 %i 版', (state, version, mark) => {
    expect(reviewMark(review(3, state), { ...PLAN, version })).toEqual({ state, ...mark });
  });

  it('没请看过的、撤回了的不标', () => {
    expect(reviewMark(null, PLAN)).toBeNull();
    expect(reviewMark(review(3, 'withdrawn'), PLAN)).toBeNull();
  });

  const UNOPENED = { ...PLAN, version: 2, unopened: true };

  it('没看过：交给用户看、他没打开过，也没对它做过什么；处理过旧版的、正在等他的，只写那一种', () => {
    const states = [null, 'withdrawn', 'waiting', 'lgtm', 'comments', 'shelved'] as const;
    const told = (latest: CoordinatorArtifact) =>
      states.filter((state) => notOpened(state && review(3, state), latest));
    expect(told(UNOPENED)).toEqual([null, 'withdrawn']);
    expect(told(PLAN)).toEqual([]);
  });

  it('先后：等你审阅、已搁置、其余', () => {
    const states = ['waiting', 'shelved', null, 'withdrawn', 'lgtm', 'comments'] as const;
    expect(states.map((state) => reviewRank(state && review(3, state)))).toEqual([0, 1, 2, 2, 2, 2]);
  });
});

describe('查看器', () => {
  const waits = [review(3, 'waiting'), review(5, 'waiting', { request: requestAt(110) }), review(8, 'waiting')];
  const ids = (group: readonly CoordinatorArtifact[] | null) => group?.map(({ n }) => n) ?? null;

  it('打开的是同一次请看的那几份，回过的也在，撤回的不在；别的几次请看的不在', () => {
    expect(ids(reviewGroup(PLAN, { reviews: waits, list: LIST }))).toEqual([3, 8]);
    expect(ids(reviewGroup(PAGE, { reviews: waits, list: LIST }))).toEqual([5]);
    const some = [review(3, 'lgtm'), review(5, 'withdrawn'), review(8, 'waiting')];
    expect(ids(reviewGroup(CLI, { reviews: some, list: LIST }))).toEqual([3, 8]);
    // One dealt with opens with its group while something of that still waits, else by itself.
    expect(ids(reviewGroup(PLAN, { reviews: some, list: LIST }))).toEqual([3, 8]);
    expect(reviewGroup(PLAN, { reviews: [review(3, 'lgtm'), review(8, 'comments')], list: LIST })).toBeNull();
    expect(reviewGroup(PAGE, { reviews: some, list: LIST })).toBeNull();
    expect(reviewGroup(PAGE, { reviews: [], list: LIST })).toBeNull();
    // An older version is read by itself; the group has the latest of each.
    expect(reviewGroup(PLAN, { reviews: waits, list: [...LIST, PLAN_2] })).toBeNull();
    expect(reviewGroup(CLI, { reviews: waits, list: [...LIST, PLAN_2] })?.map(artifactId)).toEqual(['A3-2', 'A8-1']);
  });

  it('组标题：同一个 Task 写编号和标题，没有 Task 写那一轮的话，不同的写几份', () => {
    const same = { ...CLI, about: PLAN.about };
    expect(groupTitle([PLAN, same])).toEqual({ task: 'T1', text: '搜索接口' });
    expect(groupTitle([PAGE])).toEqual({ task: null, text: '「画一版结果页」' });
    expect(groupTitle([PAGE, { ...CLI, about: PAGE.about }])).toEqual({ task: null, text: '「画一版结果页」' });
    expect(groupTitle([PLAN, PAGE, CLI])).toEqual({ task: null, text: 'Coordinator 请你看的 3 份文件' });
    expect(groupTitle([{ ...PLAN, about: null }])).toEqual({ task: null, text: 'search-api 交的文件' });
  });

  it('组标题：不同 Task 的一组有自己的名字就写它；问题附了两份以上总是写那道题', () => {
    const same = { ...CLI, about: PLAN.about };
    const name = '验证时交的文件';
    expect(groupTitle([PLAN, CLI], { name })).toEqual({ task: null, text: name });
    expect(groupTitle([PLAN, same], { name })).toEqual({ task: 'T1', text: '搜索接口' });
    const question = questionTitle([{ n: 12, question: '第 7 天要不要再提醒一次' }]);
    expect(question).toEqual({ task: 'Q12', text: '第 7 天要不要再提醒一次' });
    expect(groupTitle([PLAN, CLI], { name, question })).toEqual(question);
    expect(groupTitle([PLAN, same], { name, question })).toEqual(question);
    expect(groupTitle([PLAN], { name, question })).toEqual({ task: 'T1', text: '搜索接口' });
    const three = [1, 2, 3].map((n) => ({ n, question: `第 ${n} 题` }));
    expect(questionTitle(three)).toEqual({ task: null, text: '3 个问题的参考文件' });
  });

  describe('一排放哪几份', () => {
    const turn = (n: number, at: number | null, fields: Partial<CoordinatorArtifact> = {}) =>
      file(n, `第 ${n} 个`, { worker: 'design', sessionNumber: 1, turn: at, about: PLAN.about, ...fields });
    const [a7, a8, a9, a10] = [turn(7, 1), turn(8, 2), turn(9, 3), turn(10, 3)];
    const [a14, a15, a16, a17] = [turn(14, 5), turn(15, 5), turn(16, 5), turn(17, 5)];
    const list = [a7, a8, a9, a10, a14, a15, a16, a17];
    const second = requestAt(120);
    const reviews = [
      review(8, 'lgtm'),
      review(9, 'waiting', { request: second }),
      review(10, 'comments', { request: second }),
      review(17, 'lgtm', { request: requestAt(130) }),
    ];
    const dealt = reviews.map((each) => (each.state === 'waiting' ? { ...each, state: 'lgtm' as const } : each));
    const row = (
      opened: CoordinatorArtifact,
      read: Partial<Parameters<typeof viewerRow>[1]> = {},
    ): [string[], boolean] => {
      const { files, together } = viewerRow(opened, { reviews, list, ...read });
      return [files.map(artifactId), together];
    };

    it('同一次请你审阅的几份里还有没处理的：就是那几份，从哪里点开都一样', () => {
      expect(row(a9)).toEqual([['A9-1', 'A10-1'], true]);
      expect(row(a10, { among: { files: [a10, a7] } })).toEqual([['A9-1', 'A10-1'], true]);
    });

    it('都处理完了，单独点开：还是最近一次一起请你审阅的那几份，同一个 Task 的别的文件不在', () => {
      expect(row(a9, { reviews: dealt })).toEqual([['A9-1', 'A10-1'], false]);
      expect(row(a10, { reviews: dealt })).toEqual([['A9-1', 'A10-1'], false]);
      expect(row(a8)).toEqual([['A8-1'], false]);
    });

    it('点开旧版：显示那一版，其余的是最新版，发完就关', () => {
      const newer = [...list, turn(9, 6, { version: 2, entry: 300 }), turn(10, 6, { version: 2, entry: 301 })];
      expect(row(a9, { list: newer })).toEqual([['A9-1', 'A10-2'], false]);
    });

    it('改过又单独请你审阅的，算新的那一次', () => {
      const again = dealt.map((each) => (each.n === 10 ? { ...each, request: requestAt(140) } : each));
      expect(row(a9, { reviews: again })).toEqual([['A9-1'], false]);
      expect(row(a9, { reviews: again, among: { files: [a9, a10] } })).toEqual([['A9-1', 'A10-1'], false]);
    });

    it('从一组里点开：就是那几份，照那一组写的版本，按编号排；同一个文件给了两版只占一个', () => {
      const a7again = turn(7, 6, { version: 2, entry: 300 });
      const all = [...list, a7again];
      expect(row(a14, { list: all, among: { files: [a14, a7] } })).toEqual([['A7-1', 'A14-1'], false]);
      expect(row(a14, { list: all, among: { files: [a7, a14, a7again] } })).toEqual([['A7-2', 'A14-1'], false]);
      expect(row(a7, { list: all, among: { files: [a7, a14, a7again] } })).toEqual([['A7-1', 'A14-1'], false]);
    });

    it('没请你审阅过的：同一回合交的几份，请你审阅过的不在；请了又撤回的算没请过', () => {
      expect(row(a15)).toEqual([['A14-1', 'A15-1', 'A16-1'], false]);
      const withdrawn = reviews.map((each) => (each.n === 17 ? { ...each, state: 'withdrawn' as const } : each));
      expect(row(a17, { reviews: withdrawn })).toEqual([['A14-1', 'A15-1', 'A16-1', 'A17-1'], false]);
      // Commented on, but never asked for.
      const said = [...reviews, review(14, 'comments', { request: null })];
      expect(row(a14, { reviews: said })).toEqual([['A14-1', 'A15-1', 'A16-1'], false]);
    });

    it('别的 Worker、别的会话、别的回合交的不在；不知道是哪一回合的只有它自己', () => {
      const others = [turn(18, 5, { worker: 'api' }), turn(19, 5, { sessionNumber: 2 }), turn(20, 4)];
      expect(row(a15, { list: [...list, ...others] })).toEqual([['A14-1', 'A15-1', 'A16-1'], false]);
      const lost = [turn(21, null), turn(22, null)] as const;
      expect(row(lost[0], { list: [...list, ...lost] })).toEqual([['A21-1'], false]);
    });

    it('那一组的名字只跟着那一组走', () => {
      const among = { files: [a7, a14], name: '验证时交的文件' };
      expect(viewerRow(a7, { reviews, list, among }).name).toBe('验证时交的文件');
      expect(viewerRow(a9, { reviews, list, among: { ...among, files: [a9, a7] } }).name).toBeUndefined();
      expect(viewerRow(a9, { reviews: dealt, list }).name).toBeUndefined();
      expect(viewerRow(a15, { reviews, list }).name).toBe('design 交的文件');
    });

    // Whatever was submitted, asked for and dealt with, and from wherever it is opened.
    it('任意文件、请求和入口：点开的总在，每个文件一个，按编号排；单独点开的要么全请过要么全没请过', () => {
      const one = fc.record({
        versions: fc.array(fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }), { minLength: 1, maxLength: 3 }),
        worker: fc.constantFrom('design', 'api'),
        state: fc.constantFrom('waiting', 'lgtm', 'comments', 'shelved', 'withdrawn', 'none', 'none'),
        request: fc.constantFrom(100, 110, null),
      });
      const property = fc.property(
        fc.array(one, { minLength: 1, maxLength: 8 }),
        fc.nat(),
        fc.option(fc.array(fc.nat(), { maxLength: 6 }), { nil: undefined }),
        (files, pick, from) => {
          const list = files.flatMap(({ versions, worker }, k) =>
            versions.map((at, v) => turn(k + 1, at, { version: v + 1, worker, entry: (v + 1) * 100 + k })),
          );
          const reviews = files.flatMap(({ state, request, versions }, k) =>
            state === 'none'
              ? []
              : [
                  review(k + 1, state as CoordinatorReview['state'], {
                    version: versions.length,
                    // Only what was written on can stand without a request.
                    request: request === null && state === 'comments' ? null : requestAt(request ?? 100),
                  }),
                ],
          );
          const opened = list[pick % list.length]!;
          const among = from && { files: from.map((at) => list[at % list.length]!) };
          const row = viewerRow(opened, { reviews, list, among });
          expect(row.files).toContain(opened);
          const numbers = row.files.map(({ n }) => n);
          expect(numbers).toEqual([...new Set(numbers)].sort((a, b) => a - b));
          expect(row.together).toBe(reviewGroup(opened, { reviews, list }) !== null);
          if (among && !row.together)
            for (const each of row.files) expect([opened, ...among.files]).toContain(each);
          if (among) return;
          const asked = (n: number) =>
            reviews.some((each) => each.n === n && each.request !== null && each.state !== 'withdrawn');
          expect(new Set(numbers.map(asked)).size).toBe(1);
          for (const each of row.files)
            if (each !== opened) expect(each.version).toBe(files[each.n - 1]!.versions.length);
        },
      );
      fc.assert(property, { numRuns: 400 });
    });
  });

  it('标签右边的字：等你审阅、发过的写当时怎么处理的，之后又交了新版的前面加「旧版」', () => {
    const said = (state: CoordinatorReview['state'], fields: Partial<CoordinatorReview> = {}) =>
      tabWords(review(3, state, fields), PLAN, PLAN);
    expect(said('waiting')).toBe('等你审阅');
    expect(said('lgtm')).toBe('LGTM 过');
    expect(said('comments')).toBe('提过意见');
    expect(said('shelved')).toBe('已搁置');
    expect(said('withdrawn')).toBe('撤回了');
    const after = (state: CoordinatorReview['state']) => tabWords(review(3, state), PLAN_2, PLAN_2);
    expect(after('lgtm')).toBe('旧版 LGTM 过');
    expect(after('comments')).toBe('旧版提过意见');
    expect(after('shelved')).toBe('旧版已搁置');
    // It waits as its latest version, whichever was asked for.
    expect(after('waiting')).toBe('等你审阅');
    expect(after('withdrawn')).toBe('撤回了');
    expect(tabWords(null, PLAN, PLAN)).toBeNull();
    // Shown as an older version.
    for (const state of ['waiting', 'lgtm'] as const) expect(tabWords(review(3, state), PLAN, PLAN_2)).toBe('旧版');
    expect(tabWords(null, PLAN, PLAN_2)).toBe('旧版');
  });

  it('三个按钮什么时候在', () => {
    const buttons = (shown: CoordinatorArtifact, reviews: CoordinatorReview[], list = LIST) => {
      const { shelve, lgtm } = reviewActions(shown, { reviews, list });
      return [shelve, lgtm];
    };
    expect(buttons(PLAN, [review(3, 'waiting')])).toEqual([true, true]);
    expect(buttons(PLAN, [review(3, 'shelved')])).toEqual([false, true]);
    expect(buttons(PLAN, [review(3, 'comments')])).toEqual([false, true]);
    expect(buttons(PLAN, [review(3, 'lgtm')])).toEqual([false, false]);
    expect(buttons(PLAN, [review(3, 'withdrawn')])).toEqual([false, false]);
    expect(buttons(PLAN, [review(3, 'comments', { request: null })])).toEqual([false, false]);
    expect(buttons(PLAN, [])).toEqual([false, false]);
    // A newer version: the old one has neither, the new one has them again.
    expect(buttons(PLAN, [review(3, 'waiting')], [...LIST, PLAN_2])).toEqual([false, false]);
    expect(buttons(PLAN_2, [review(3, 'lgtm')], [...LIST, PLAN_2])).toEqual([false, true]);
  });

  it('按钮没有了，点过的就不算数：交了新版、撤回了、在别处处理过了；写的意见还在', () => {
    const live = (draft: AnnotationDraft, reviews: CoordinatorReview[], list = LIST) =>
      liveDraft(draft, PLAN, { reviews, list }).verdict;
    expect([live(LGTM, waits), live(shelved(), waits)]).toEqual(['lgtm', 'shelved']);
    expect([live(LGTM, [review(3, 'comments')]), live(shelved(), [review(3, 'comments')])]).toEqual(['lgtm', null]);
    expect(live(LGTM, [review(3, 'withdrawn')])).toBeNull();
    expect(live(LGTM, waits, [...LIST, PLAN_2])).toBeNull();
    const both = { ...written('一句'), verdict: 'lgtm' as const };
    expect(liveDraft(both, PLAN, { reviews: [], list: LIST })).toEqual(written('一句'));
  });

  const pile = (
    held: Record<string, AnnotationDraft>,
    {
      shown = PLAN,
      group = LIST,
      reviews = waits,
      list = LIST,
    }: {
      shown?: CoordinatorArtifact;
      group?: CoordinatorArtifact[];
      reviews?: CoordinatorReview[];
      list?: CoordinatorArtifact[];
    } = {},
  ) => reviewPile({ shown, group, reviews, list, draft: drafts(held) });
  const of = (files: readonly { artifact: CoordinatorArtifact }[]) => files.map(({ artifact }) => artifactId(artifact));

  it('要发的是这一组里处理过的全部，不管开着哪一份；都处理了才算完', () => {
    const none = pile({});
    expect([of(none.going), none.undone.map(artifactId), none.done]).toEqual([[], ['A3-1', 'A5-1', 'A8-1'], false]);
    expect(sendWords(none)).toBe('Send');
    const some = pile({ 'A8-1': LGTM, 'A5-1': written('一句') });
    expect([of(some.going), some.undone.map(artifactId), some.done]).toEqual([['A5-1', 'A8-1'], ['A3-1'], false]);
    expect(sendWords(some)).toBe('Send 2 份');
    const all = pile({ 'A8-1': LGTM, 'A5-1': written('一句'), 'A3-1': shelved() });
    expect([of(all.going), all.undone, all.done]).toEqual([['A3-1', 'A5-1', 'A8-1'], [], true]);
    expect(sendWords(all)).toBe('Send 3 份');
  });

  it('只有一份时就叫 Send，看的是这一组有几份，不是还剩几份', () => {
    const one = pile({ 'A3-1': LGTM }, { group: [PLAN] });
    expect([one.solo, one.done, sendWords(one)]).toEqual([true, true, 'Send']);
    const rest = [review(3, 'waiting'), review(5, 'lgtm'), review(8, 'lgtm')];
    const last = pile({ 'A3-1': LGTM }, { reviews: rest });
    expect([last.solo, last.done, sendWords(last)]).toEqual([false, true, 'Send 1 份']);
  });

  it('回过的又写了意见也一起发；没人请看的文件写了意见就能发', () => {
    const rest = [review(3, 'waiting'), review(5, 'comments'), review(8, 'withdrawn')];
    const some = pile({ 'A5-1': written('再补一句'), 'A8-1': { ...written('留着的'), verdict: 'lgtm' } }, { reviews: rest });
    expect([of(some.going), some.undone.map(artifactId)]).toEqual([['A5-1', 'A8-1'], ['A3-1']]);
    expect(some.going[1]!.draft.verdict).toBeNull();
    const alone = pile({ 'A3-1': written('一句') }, { group: [PLAN], reviews: [] });
    expect([of(alone.going), alone.done]).toEqual([['A3-1'], true]);
    expect(pile({}, { group: [PLAN], reviews: [] }).done).toBe(false);
  });

  it('只数最新版上的，加上正在看的那一版上的意见；旧版上的 LGTM 不发', () => {
    const list = [...LIST, PLAN_2];
    const held = { 'A3-1': { ...written('旧版上的'), verdict: 'lgtm' as const }, 'A3-2': LGTM };
    const group = [PLAN_2, PAGE, CLI];
    expect(of(pile(held, { shown: PAGE, group, list }).going)).toEqual(['A3-2']);
    const old = pile(held, { shown: PLAN, group, list });
    expect(old.going.map(({ artifact, draft }) => [artifactId(artifact), draft.verdict])).toEqual([
      ['A3-2', 'lgtm'],
      ['A3-1', null],
    ]);
    expect(sendWords(old)).toBe('Send 1 份');
    expect(pile({ 'A3-1': written('旧版上的') }, { shown: PLAN, list }).undone.map(artifactId)).toEqual([
      'A3-2',
      'A5-1',
      'A8-1',
    ]);
  });

  it('整体意见以 @名字 开头：不让发，写明是哪一份的；搁置的那一份只看附的话', () => {
    const words = '意见只发给 Coordinator。要直接对 search-web 说，请另发一条消息';
    const held = pile({ 'A3-1': LGTM, 'A5-1': written('@search-web 改一下') });
    expect(held.hold).toEqual({ artifact: 'A5-1', words });
    expect(sendTip(held)).toBe(`A5-1：${words}`);
    expect(pile({ 'A5-1': { ...written('@search-web 改一下'), verdict: 'shelved' } }).hold).toBeNull();
    expect(pile({ 'A5-1': shelved('@search-web 等等') }).hold).toEqual({ artifact: 'A5-1', words });
  });

  it('意见太多：装不下的那几份这次不发；单独一份超过 50 条的写明留下几条', () => {
    const full = pile({ 'A3-1': written('整体', 40), 'A5-1': { ...written('', 20), verdict: 'lgtm' }, 'A8-1': LGTM });
    expect([of(full.going), of(full.later), full.done]).toEqual([['A3-1', 'A8-1'], ['A5-1'], true]);
    expect(sendWords(full)).toBe('Send 2 份');
    const alone = pile({ 'A3-1': written('整体', 61) }, { group: [PLAN] });
    expect(alone.left).toEqual({ artifact: 'A3-1', sent: 50, left: 12 });
    expect(full.left).toBeNull();
  });

  it('一排里照旧版放着的一份，写在它上面的也算在一起发的里', () => {
    const list = [...LIST, PLAN_2];
    const out = pile({ 'A3-1': written('旧版上的一句'), 'A8-1': LGTM }, { shown: CLI, group: [PLAN, CLI], list });
    expect(out.going.map(({ artifact }) => artifactId(artifact))).toEqual(['A3-1', 'A8-1']);
  });

  it('Send 上的提示：先处理、还有谁没处理', () => {
    expect(sendTip(pile({}))).toBe('先处理一份，再发送');
    expect(sendTip(pile({}, { group: [PLAN] }))).toBe('先点 LGTM 或写意见，再发送');
    expect(sendTip(pile({ 'A3-1': LGTM }))).toBe('A5-1、A8-1 还没处理，留着等你');
    expect(sendTip(pile({ 'A3-1': LGTM }, { group: [PLAN] }))).toBe('发给 Coordinator');
  });

  it('点完 LGTM 去下一份还没处理的，后面没有就从头找；回过的、撤回的跳过', () => {
    const five = [PLAN, file(4, '四'), PAGE, file(6, '六'), CLI];
    const all = five.map(({ n }) => review(n, n === 6 ? 'comments' : 'waiting'));
    const next = (shown: CoordinatorArtifact, held: Record<string, AnnotationDraft>) =>
      nextUndone(pile(held, { shown, group: five, reviews: all, list: five }), five, shown);
    // The fourth was dealt with: from the third on to the fifth, from there to the first not dealt with.
    expect(next(PAGE, { 'A3-1': LGTM, 'A5-1': LGTM })).toBe(4);
    expect(next(CLI, { 'A3-1': LGTM, 'A5-1': LGTM, 'A8-1': LGTM })).toBe(1);
    const done = { 'A3-1': LGTM, 'A4-1': written('一句'), 'A5-1': LGTM, 'A8-1': LGTM };
    expect(next(five[1]!, done)).toBeNull();
    expect(next(PLAN, {})).toBe(1);
  });

  it('刚换过去的半秒里，LGTM 点不动；过了就能点', () => {
    let clock = 1000;
    const guard = pressGuard(() => clock);
    expect(guard.holds()).toBe(false);
    guard.moved();
    expect(guard.holds()).toBe(true);
    clock += 499;
    expect(guard.holds()).toBe(true);
    clock += 1;
    expect(guard.holds()).toBe(false);
  });

  // Whatever is asked for, dealt with and written: what one press sends, what is left, and where LGTM goes.
  it('任意几组、几份、状态和草稿，要发的和剩下的都对得上', () => {
    const states = ['waiting', 'lgtm', 'comments', 'shelved', 'withdrawn', 'none'] as const;
    const draftOf = fc.record({
      verdict: fc.constantFrom(null, null, 'lgtm' as const, 'shelved' as const),
      words: fc.constantFrom('', '', '一句', ' '),
      count: fc.constantFrom(0, 0, 1, 20, 60),
      why: fc.constantFrom('', '等等'),
    });
    const one = fc.record({
      state: fc.constantFrom(...states),
      request: fc.constantFrom(100, 110),
      versions: fc.integer({ min: 1, max: 3 }),
      asked: fc.integer({ min: 1, max: 3 }),
      drafts: fc.tuple(draftOf, draftOf, draftOf),
    });
    const property = fc.property(
      fc.array(one, { minLength: 1, maxLength: 6 }),
      fc.nat(),
      fc.boolean(),
      (files, at, old) => {
        const list = files.flatMap(({ versions }, k) =>
          Array.from({ length: versions }, (_, v) => file(k + 1, `第 ${k + 1} 个`, { version: v + 1 })),
        );
        const reviews = files.flatMap(({ state, request, versions, asked }, k) =>
          state === 'none'
            ? []
            : [review(k + 1, state, { request: requestAt(request), version: Math.min(asked, versions) })],
        );
        const held = Object.fromEntries(
          files.flatMap((each, k) =>
            each.drafts.map(({ verdict, words, count, why }, v) => [
              `A${k + 1}-${v + 1}`,
              { ...written(words, count), verdict, why },
            ]),
          ),
        );
        const latest = files.map(({ versions }, k) => list.find((each) => each.n === k + 1 && each.version === versions)!);
        const opened = latest[at % latest.length]!;
        const group = reviewGroup(opened, { reviews, list }) ?? [opened];
        const state = (n: number) => files[n - 1]!.state;
        if (group.length > 1)
          for (const { n } of group) {
            expect(files[n - 1]!.request).toBe(files[opened.n - 1]!.request);
            expect(['withdrawn', 'none']).not.toContain(state(n));
          }

        const shown = old ? list.find(({ n, version }) => n === opened.n && version === 1)! : opened;
        const draft = drafts(held);
        const out = reviewPile({ group, shown, reviews, list, draft });
        const [going, later] = [out.going, out.later].map((some) => some.map(({ artifact }) => artifact));
        for (const { artifact, draft } of [...out.going, ...out.later]) {
          expect(ids(group)).toContain(artifact.n);
          expect(isHandled(draft)).toBe(true);
          const newest = latest[artifact.n - 1]!.version === artifact.version;
          expect(newest || artifact === shown).toBe(true);
          if (draft.verdict) expect([newest, ['withdrawn', 'none'].includes(state(artifact.n))]).toEqual([true, false]);
          if (draft.verdict === 'shelved') expect(state(artifact.n)).toBe('waiting');
        }
        for (const artifact of out.undone) {
          expect([state(artifact.n), going!.includes(artifact), later!.includes(artifact)]).toEqual([
            'waiting',
            false,
            false,
          ]);
          expect(isHandled(draft(artifactId(artifact)))).toBe(false);
        }
        // Every one that waits is in one of the three.
        for (const each of group)
          if (state(each.n) === 'waiting')
            expect([...going!, ...later!, ...out.undone].some((some) => artifactId(some) === artifactId(each))).toBe(true);
        expect(out.going.reduce((sum, each) => sum + each.count, 0)).toBeLessThanOrEqual(50);
        if (later!.length > 0) expect(going!.length).toBeGreaterThan(0);
        expect(out.done).toBe(going!.length > 0 && out.undone.length === 0);

        const next = nextUndone(out, group, shown);
        if (next === null) expect(out.undone.filter(({ n }) => n !== shown.n)).toEqual([]);
        else {
          expect(group[next]!.n).not.toBe(shown.n);
          expect(ids(out.undone)).toContain(group[next]!.n);
        }
      },
    );
    fc.assert(property, { seed: 20261223, numRuns: 400 });
  });

  const TASKS = [
    { n: 1, status: 'doing' },
    { n: 5, status: 'todo' },
  ];
  const standing = (
    shown: CoordinatorArtifact,
    reviews: CoordinatorReview[],
    { list = LIST, held = {}, ended = false }: { list?: CoordinatorArtifact[]; held?: Record<string, AnnotationDraft>; ended?: boolean } = {},
  ) => reviewStanding({ shown, reviews, list, tasks: TASKS, now: NOW, draft: drafts(held), ended });
  const NONE = { words: null, state: null, entry: null, to: null };

  it('「要你看」那一条的第一行：等你看时没有，处理过的写哪一版、什么时候', () => {
    expect(standing(PLAN, waits)).toEqual({ ...NONE, tone: 'asks' });
    expect(standing(PLAN, [review(3, 'lgtm')])).toEqual({
      ...NONE,
      tone: 'plain',
      state: 'lgtm',
      words: '你 LGTM 的是 A3-1 · 15:30',
      entry: 200,
    });
    expect(standing(CLI, [review(8, 'shelved')]).words).toBe('你搁置的是 A8-1。T5 先停着 · 15:30');
    expect(standing(PLAN, [review(3, 'withdrawn', { reason: '改用别的办法' })])).toMatchObject({
      state: 'withdrawn',
      words: 'Coordinator 撤回了，不用看了：改用别的办法',
      entry: null,
    });
    expect(standing(PLAN_2, [review(3, 'comments')], { list: [...LIST, PLAN_2] }).words).toBe(
      '你给 A3-1 提过 2 条意见，这是后来交的 A3-2 · 15:30',
    );
  });

  it('没人请看：Worker 也没写要看什么才说', () => {
    expect(standing(PLAN, [])).toEqual({ ...NONE, tone: 'plain' });
    expect(standing(PAGE, []).words).toBe('没人请你审阅这个文件，有意见照样能发');
    const counts = { kind: 'acceptance' as const, done: 1, not_done: 0, not_checked: 0, needs_user: 0, planned: 0, unsure: 0, left_out: 0 };
    const page = (needs_user: number) => ({ ...PAGE, page: { ...counts, needs_user } });
    expect(standing(page(0), []).words).toBeNull();
    expect(standing(page(1), []).words).toBe('Coordinator 还没请你看这一页，有意见照样能发');
  });

  it('旧版：写最新的是哪一版、去看它的路', () => {
    const list = [...LIST, PLAN_2];
    for (const reviews of [waits, [], [review(3, 'lgtm', { version: 2 })]])
      expect(standing(PLAN, reviews, { list })).toEqual({
        ...NONE,
        tone: 'old',
        words: '这是旧版，最新的是 A3-2，search-api 今天 15:20 交的',
        to: { artifact: 'A3-2', words: '看最新版' },
      });
    const cleared = [...LIST, { ...PLAN_2, clearedAt: clock(15, 30) }];
    expect(standing(PLAN, [], { list: cleared })).toMatchObject({ words: '这是旧版，意见照样能发', to: null });
  });

  it('有类型的：是旧版、什么时候批准的由类型格写，这里不重复', () => {
    const typed = (kind: 'plan' | 'result') => [
      { ...PLAN, kind },
      { ...PLAN_2, kind },
    ];
    for (const kind of ['plan', 'result'] as const) {
      const [old, latest] = typed(kind) as [CoordinatorArtifact, CoordinatorArtifact];
      expect(standing(old, [], { list: [old, latest] })).toMatchObject({
        words: '最新的是 A3-2，search-api 今天 15:20 交的',
        to: { artifact: 'A3-2', words: '看最新版' },
      });
      const cleared = [old, { ...latest, clearedAt: clock(15, 30) }];
      expect(standing(old, [], { list: cleared }).words).toBe('意见照样能发');
      expect(standing(old, [], { list: cleared, ended: true }).words).toBeNull();
    }
    const [plan, next] = typed('plan') as [CoordinatorArtifact, CoordinatorArtifact];
    const lgtm = [review(3, 'lgtm')];
    expect(standing(plan, lgtm, { list: [plan] })).toEqual({ ...NONE, tone: 'plain' });
    expect(standing(next, lgtm, { list: [plan, next] }).words).toBe('这是后来交的 A3-2');
    const [result] = typed('result') as [CoordinatorArtifact];
    expect(standing(result, lgtm, { list: [result] }).words).toBeNull();
    const later = { ...next, kind: 'result' as const };
    expect(standing(later, [review(3, 'read')], { list: [result, later] }).words).toContain('你看过的是 A3-1');
    expect(standing(plan, [review(3, 'comments')], { list: [plan] }).words).toBe('你给 A3-1 提过 2 条意见 · 15:30');
  });

  it('请你看的是前一版：写明；那一版上点的、写的没发，说得出来', () => {
    const list = [...LIST, PLAN_2];
    const say = (held: Record<string, AnnotationDraft>) => {
      const { tone, words, to } = standing(PLAN_2, waits, { list, held });
      expect(tone).toBe('asks');
      return [words, to];
    };
    const back = { artifact: 'A3-1', words: '回 A3-1 去发' };
    expect(say({})).toEqual(['请你看的是 A3-1，这是后来交的 A3-2', null]);
    expect(say({ 'A3-1': written('', 2) })).toEqual([
      '请你看的是 A3-1，这是后来交的 A3-2。你在 A3-1 上有 2 条意见没发',
      back,
    ]);
    expect(say({ 'A3-1': LGTM })).toEqual(['你在 A3-1 上点的 LGTM 没发。后来交了 A3-2，看过再点', null]);
    expect(say({ 'A3-1': shelved() })).toEqual(['你在 A3-1 上点的搁置没发。后来交了 A3-2，看过再点', null]);
    expect(say({ 'A3-1': { ...written('一句'), verdict: 'lgtm' } })).toEqual([
      '你在 A3-1 上点的 LGTM 没发。后来交了 A3-2，看过再点。A3-1 上还有 1 条意见没发',
      back,
    ]);
    // Asked again for the new version: what was pressed on the one before still did not go.
    const again = [review(3, 'waiting', { version: 2 })];
    expect(standing(PLAN_2, again, { list, held: { 'A3-1': LGTM } }).words).toBe(
      '你在 A3-1 上点的 LGTM 没发。后来交了 A3-2，看过再点',
    );
    expect(standing(PLAN_2, again, { list, held: { 'A3-1': LGTM, 'A3-2': LGTM } }).words).toBeNull();
  });

  it('Coordinator 结束了：有没发的就写怎么才能发，没有的不劝人写意见', () => {
    expect(standing(PLAN, waits, { ended: true, held: { 'A3-1': written('一句') } }).words).toBe(
      '这个 Coordinator 已经 End，Reopen 之后才能发',
    );
    expect(standing(PAGE, [], { ended: true }).words).toBeNull();
    expect(standing(PLAN, [review(3, 'lgtm')], { ended: true }).words).toBe('你 LGTM 的是 A3-1 · 15:30');
  });

  it('各版旁边写着请看的和处理的是哪一版', () => {
    expect(versionNote(review(3, 'waiting'), PLAN)).toBe('请你看的那一版');
    expect(versionNote(review(3, 'shelved'), PLAN)).toBe('你搁置的那一版');
    expect(versionNote(review(3, 'lgtm'), PLAN_2)).toBeNull();
    expect(versionNote(review(3, 'withdrawn'), PLAN)).toBeNull();
  });

  it('发完还不关时说一句：发了哪几份，还剩什么', () => {
    const done = { files: ['A8-1'], part: null, undone: 1, later: 0 };
    expect(dealtWords(done)).toBe('A8-1 已发给 Coordinator，还有 1 份没处理');
    expect(dealtWords({ ...done, files: ['A8-1', 'A9-1'], undone: 2 })).toBe('2 份已发给 Coordinator，还有 2 份没处理');
    expect(dealtWords({ ...done, files: ['A8-1', 'A9-1'], later: 1 })).toBe(
      '2 份已发给 Coordinator，还有 1 份这次放不下，再点一次就发',
    );
    expect(dealtWords({ ...done, part: { artifact: 'A8-1', sent: 50, left: 12 } })).toBe('A8-1 已发 50 条，还有 12 条没发');
  });

  it('没发出去：是哪一份撤回了，还没读到就写其中一份', () => {
    const kept = '不用看了。你处理的都还在，再点一次就发';
    expect(notOpenWords(['A5-1'], 2)).toBe(`都没发出去：A5-1 刚被 Coordinator 撤回，${kept}`);
    expect(notOpenWords([], 3)).toBe(`都没发出去：其中一份刚被 Coordinator 撤回，${kept}`);
    expect(notOpenWords(['A5-1'], 1)).toBe('没发出去：A5-1 刚被 Coordinator 撤回，不用看了');
    expect(notOpenWords([], 1)).toBe('没发出去：刚被 Coordinator 撤回，不用看了');
  });

  it('关闭前问的那句', () => {
    expect(leaveWords(pile({ 'A3-1': LGTM }))).toBe('A3-1 处理了，还没发');
    expect(leaveWords(pile({ 'A3-1': LGTM, 'A5-1': written('一句') }))).toBe('2 份处理了，还没发');
    // What there is no room for now is not sent either.
    expect(leaveWords(pile({ 'A3-1': written('整体', 40), 'A5-1': written('', 20) }))).toBe('2 份处理了，还没发');
  });

  it('搁置的小框写明后果', () => {
    expect(shelveWords({ held: 'T5', here: 2 })).toBe(
      '不算同意。T5 先停着，别的照常，Coordinator 最多再提两次。写好的 2 条意见留着，不会发出。',
    );
    expect(shelveWords({ held: null, here: 0 })).toBe('不算同意。别的照常，Coordinator 最多再提两次。');
  });
});

describe('Thread 上', () => {
  const asks = (seq: number, artifacts: string[]) =>
    routerCall(seq, clock(15, seq - 100), 1, 'request_review', { artifacts });
  const withdraws = (seq: number, artifacts: string[], reason: string) =>
    routerCall(seq, clock(15, seq - 100), 1, 'withdraw_review', { artifacts, reason });
  const says = (
    seq: number,
    dealt: CoordinatorMessageReview[],
    refs: Parameters<typeof userPoints>[1] = [],
  ): ThreadEntry => {
    const said = userPoints(userSays(seq, clock(15, seq - 100), ''), refs);
    return { ...said, content: { ...said.content, ...(dealt.length ? { review: dealt } : {}) } } as ThreadEntry;
  };
  const cancelled = (entry: ThreadEntry): ThreadEntry => ({
    ...entry,
    placement: { ...entry.placement, held: 'dropped', heldDetail: { kind: 'cancelled', at: clock(15, 1) } },
  });
  const rows = (seq: number, files: string[], reviews: CoordinatorReview[], entries: ThreadEntry[] = [], list = LIST) =>
    reviewRows({ seq, files }, { reviews, list, past: pastReviews(entries, reviews), now: NOW });

  it('只有没被拒绝的请看才有卡片', () => {
    expect(requestedFiles(asks(100, ['A3-1', 'A5-1']))).toEqual(['A3-1', 'A5-1']);
    expect(requestedFiles({ ...asks(100, ['A3-1']), rejected: true })).toBeNull();
    expect(requestedFiles(withdraws(100, ['A3-1'], '不用了'))).toBeNull();
    expect(requestedFiles(says(100, []))).toBeNull();
  });

  it('卡片的每一行写着各自的结果', () => {
    const reviews = [
      review(3, 'waiting'),
      review(5, 'comments', { comments: 3 }),
      review(8, 'withdrawn', { reason: '不做 CLI 了' }),
    ];
    const list = [...LIST, PLAN_2];
    expect(rows(100, ['A3-1', 'A5-1', 'A8-1'], reviews, [], list)).toEqual([
      {
        id: 'A3-1',
        opens: 'A3-2',
        title: '搜索接口的 plan',
        state: 'waiting',
        ask: '要你看：分页的取舍',
        result: '之后又交了 A3-2，打开的是新的',
      },
      {
        id: 'A5-1',
        opens: 'A5-1',
        title: '结果页设计稿',
        state: 'comments',
        ask: null,
        result: '你提了 3 条意见 · 15:30',
      },
      {
        id: 'A8-1',
        opens: 'A8-1',
        title: 'CLI 的用法',
        state: 'withdrawn',
        ask: null,
        result: '不用看了：不做 CLI 了',
      },
    ]);
    expect(rows(100, ['A3-1'], [review(3, 'lgtm', { version: 2 })], [], list)[0]).toMatchObject({
      opens: 'A3-2',
      result: '你给 A3-2 点了 LGTM · 15:30',
    });
  });

  it('Thread 比整份数据先读到：文件还不认识、状态还是上一次的，都先写在等', () => {
    expect(rows(120, ['A9-1'], [])).toEqual([
      { id: 'A9-1', opens: 'A9-1', title: '', state: 'waiting', ask: null, result: null },
    ]);
    expect(rows(120, ['A3-1'], [review(3, 'lgtm')])[0]).toMatchObject({ state: 'waiting', result: null });
    expect(rows(120, ['A3-1'], [])[0]).toMatchObject({ state: 'waiting', title: '搜索接口的 plan' });
  });

  it('撤回以后又写了意见，而撤回那次没有读到：只写不用看了', () => {
    const reviews = [review(3, 'comments', { request: null })];
    expect(rows(100, ['A3-1'], reviews)[0]).toMatchObject({ state: 'withdrawn', result: '不用看了' });
  });

  it('后来又请看了一次：前一张卡片留着当时的结果', () => {
    const now = [review(3, 'waiting', { request: requestAt(130) })];
    const before = [asks(100, ['A3-1']), says(110, [], [{ to: 'A3-1', text: '太长' }]), asks(130, ['A3-2'])];
    expect(rows(100, ['A3-1'], now, before)[0]).toMatchObject({ state: 'comments', result: '你提了 1 条意见 · 15:10' });
    // Cancelled, it never was; and nothing done before it was asked again.
    const [first, comment, second] = before as [ThreadEntry, ThreadEntry, ThreadEntry];
    expect(rows(100, ['A3-1'], now, [first, cancelled(comment), second])[0]).toMatchObject({
      state: 'again',
      result: '后来又请你审阅了一次',
    });
    expect(rows(100, ['A3-1'], now)[0]).toMatchObject({ state: 'again' });
  });

  it('撤回之后又写了意见：卡片仍写撤回的原因', () => {
    const entries = [
      asks(100, ['A3-1']),
      withdraws(110, ['A3-1'], '先不做'),
      says(120, [], [{ to: 'A3-1', text: '好' }]),
    ];
    const reviews = [review(3, 'comments', { request: null })];
    expect(rows(100, ['A3-1'], reviews, entries)[0]).toMatchObject({ state: 'withdrawn', result: '不用看了：先不做' });
  });

  it('用户的消息：处理了哪几个，各写了什么', () => {
    const said = says(
      110,
      [{ artifact: 'A3-1', verdict: 'lgtm' }],
      [
        { to: 'A3-1', text: '改了就行' },
        { to: 'A3-1', quote: '引文', text: '这里' },
        { to: 'A5-1', text: '颜色太深' },
        { to: 'A5-1', item: 'C2', text: '这一项也是' },
        { to: 'A5-1', spot: { rect: { x: 0, y: 0, w: 1, h: 1 }, shot: null }, text: '这一处也是' },
      ],
    );
    expect(filesSaid(said)).toEqual([
      { artifact: 'A3-1', verdict: 'lgtm', words: ['改了就行'] },
      { artifact: 'A5-1', verdict: null, words: ['颜色太深'] },
    ]);
    expect(filesSaid(says(111, [], [{ to: 'E:4' }]))).toEqual([]);
    const title = (id: string) => LIST.find((each) => id === `A${each.n}-1`)?.title;
    expect(filesSaidText(said, title)).toBe('LGTM A3-1 搜索接口的 plan\nA3-1　改了就行\nA5-1　颜色太深');
    expect(filesSaidText(says(112, [], [{ to: 'A5-1', text: '颜色太深' }]), title)).toBe('颜色太深');
    // Not in the list yet: the ID alone.
    expect(filesSaidText(says(113, [{ artifact: 'A9-1', verdict: 'shelved' }]), title)).toBe('搁置了 A9-1');
  });

  it('排队等 Coordinator 回应的只有会叫醒它的已读', () => {
    const read = says(110, [{ artifact: 'A3-1', verdict: 'read' }]);
    expect(isQueuedInput(read)).toBe(true);
    expect(isQueuedInput({ ...read, expects: 'info' })).toBe(false);
    expect(isQueuedInput(cancelled(read))).toBe(false);
  });

  it('只搁置、一个字没写：是一行字，不是气泡', () => {
    const shelve = says(110, [{ artifact: 'A3-1', verdict: 'shelved' }]);
    expect(onlyShelved(shelve)).toBe(true);
    expect(onlyShelved(says(110, [{ artifact: 'A3-1', verdict: 'shelved' }], [{ to: 'A3-1', text: '等数据' }]))).toBe(
      false,
    );
    expect(onlyShelved(says(110, [{ artifact: 'A3-1', verdict: 'lgtm' }]))).toBe(false);
    expect(onlyShelved(says(110, []))).toBe(false);
  });

  it('写在一行里：搜索结果、刻度条', () => {
    expect(dealtLine([{ artifact: 'A5-1', verdict: 'lgtm' }], [{ artifact: 'A5-1', count: 2 }])).toBe('LGTM A5-1');
    expect(dealtLine([{ artifact: 'A8-1', verdict: 'shelved' }], [{ artifact: 'A3-1', count: 3 }])).toBe(
      '搁置了 A8-1，给 A3-1 提了 3 条意见',
    );
    expect(dealtLine([], [])).toBe('');
  });
});
