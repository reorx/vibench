import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type {
  CoordinatorSearchHit,
  CoordinatorSearchInput,
  CoordinatorSearchResponse,
  CoordinatorSearchScope,
} from '../src/lib/api/types.ts';
import {
  entryWords,
  foundLanding,
  foundWhole,
  hitLine,
  hitNote,
  MessageSearch,
  plainHit,
  SEARCHED_TOOLS,
  wordless,
  wordRanges,
} from '../src/lib/coordinator-search.ts';
import { type ThreadEntry, threadView } from '../src/lib/coordinator-thread.ts';
import {
  overviewWritten,
  recapWritten,
  routerCall,
  routerReply,
  userAnswers,
  userSays,
  userTalks,
  workerReply,
  workerWrite,
} from '../src/storybook/coordinator/build.ts';

const AT = '2026-12-21T06:00:00.000Z';

const hit = (fields: Partial<CoordinatorSearchHit>): CoordinatorSearchHit => ({
  key: 'E:1',
  seq: 1,
  at: AT,
  kind: 'user.message',
  from: 'user',
  to: 'router',
  text: '好',
  cutStart: false,
  cutEnd: false,
  hits: [],
  hitCount: 0,
  files: 0,
  links: [],
  ...fields,
});
/** What docs wrote in its second session on the way to the reply at `seq`; null: there is none. */
const wrote = (seq: number | null, fields: Partial<CoordinatorSearchHit> = {}): Partial<CoordinatorSearchHit> => ({
  key: 'S:as_docs:40',
  seq,
  kind: 'session.text',
  from: 'docs',
  to: null,
  session: { worker: 'docs', n: 2, item: 40, turn: 3 },
  ...fields,
});
const line = (fields: Partial<CoordinatorSearchHit>) => {
  const { who, what } = hitLine(hit(fields));
  return `${who} ${what}`.trim();
};

describe('每条结果的第一行', () => {
  it('你说的话：对 Coordinator、直接发给某个 Worker、在它的会话里', () => {
    expect(line({})).toBe('你');
    expect(line({ to: 'web-results' })).toBe('你 直接发给 web-results');
    expect(line({ to: 'web-results', viaSession: true })).toBe('你 在 web-results 的会话里说');
  });

  it('回答、回复、交回、发来的和互发的消息', () => {
    expect(line({ kind: 'user.answer', links: ['Q1', 'Q2'] })).toBe('你 回答 Q1–Q2');
    expect(line({ kind: 'router.turn_end', from: 'router', to: 'user' })).toBe('Coordinator 回复');
    expect(line({ kind: 'worker.turn_end', from: 'docs-site', links: ['docs-site', 'T6'] })).toBe('docs-site 交回 T6');
    expect(line({ kind: 'worker.turn_end', from: 'docs-site', links: ['docs-site'] })).toBe('docs-site 交回');
    expect(line({ kind: 'worker.turn_end', from: 'docs-site', viaSession: true })).toBe('docs-site 在会话里回复你');
    expect(line({ kind: 'worker.message', from: 'docs-site' })).toBe('docs-site 发给 Coordinator');
    expect(line({ kind: 'worker.message', from: 'search-api', to: 'web-results' })).toBe('search-api 发给 web-results');
  });

  it('Worker 在会话里写的中间文字', () => {
    expect(line(wrote(8))).toBe('docs 在自己的会话里写的');
    expect(line(wrote(null))).toBe('docs 在自己的会话里写的');
    expect(line(wrote(8, { viaSession: true }))).toBe('docs 在自己的会话里写的');
  });

  it.each([
    ['message_worker', ['docs-site', 'T6'], '发给 docs-site'],
    ['open_worker', ['docs-site'], '建了 Worker docs-site'],
    ['ask_user', ['Q1', 'Q2'], '提问 Q1–Q2'],
    ['cancel_question', ['Q5'], '取消了提问 Q5'],
    ['create_task', ['T6'], '建了 Task T6'],
    ['set_task_status', ['T6'], '更新了 Task T6'],
    ['drop_task', ['T5', 'T7'], '不做 Task T5、T7'],
    ['record_decision', ['D1'], '记了 Decision D1'],
    ['open_flag', ['F2'], '提了 Flag F2'],
    ['update_flag', ['F2'], '更新了 Flag F2'],
    ['write_status', [], '更新了 Status'],
    ['set_reminder', ['R1'], '设了提醒'],
    ['comment_issue', ['#157'], '评论了 Issue #157'],
    ['create_issue', ['#157'], '建了 Issue #157'],
    ['write_recap', ['T1', 'A2-1'], '写了 Recap'],
    ['write_overview', ['T1'], '写了 Overview'],
  ])('Coordinator 的 %s', (tool, links, what) => {
    expect(line({ kind: 'router.call', from: 'router', to: null, tool, links })).toBe(`Coordinator ${what}`);
  });

  it('Worker 的操作写 Worker 的名字，名字不当成编号', () => {
    const by = (tool: string, links: string[]) =>
      line({ kind: 'worker.call', from: 'docs-site', to: null, tool, links });
    expect(by('submit_artifact', ['docs-site', 'A4-1'])).toBe('docs-site 提交了 Artifact A4-1');
    expect(by('propose_questions', ['docs-site', 'Q1', 'Q2'])).toBe('docs-site 提了问题 Q1–Q2');
    expect(by('create_task', ['docs-site', 'T27'])).toBe('docs-site 建了 Task T27');
    expect(by('drop_task', ['docs-site', 'T54', 'T55', 'T56'])).toBe('docs-site 不做 Task T54–T56');
    expect(by('comment_issue', ['docs-site', '#157'])).toBe('docs-site 评论了 Issue #157');
    expect(by('create_issue', ['docs-site', '#157'])).toBe('docs-site 建了 Issue #157');
  });

  it('每个可搜的工具都有自己的说法，不露出工具名', () => {
    for (const [by, tools] of Object.entries(SEARCHED_TOOLS))
      for (const tool of tools) {
        const { what } = hitLine(
          hit({ kind: `${by as 'router' | 'worker'}.call`, from: 'router', tool, links: ['T1'] }),
        );
        expect(what, `${by} ${tool}`).not.toMatch(/_|^操作$|^$/);
      }
  });
});

describe('正文下面的小字', () => {
  it('「我的消息」写回答了哪几题、回复和批注、附件、直接发给了谁、几处', () => {
    expect(hitNote(hit({ kind: 'user.answer', links: ['Q1', 'Q2'], hitCount: 3 }), 'mine')).toBe('回答 Q1–Q2 · 3 处');
    expect(hitNote(hit({ files: 2, to: 'web-results' }), 'mine')).toBe('2 个附件 · 直接发给了 web-results');
    expect(hitNote(hit({ hitCount: 1 }), 'mine')).toBe('');
    expect(hitNote(hit({ links: ['E:6'] }), 'mine')).toBe('回复一条消息');
    expect(hitNote(hit({ links: ['A3-2', 'A1-1'], files: 1 }), 'mine')).toBe('给 A3-2、A1-1 提了意见 · 1 个附件');
    const review = [{ artifact: 'A5-1', verdict: 'lgtm' as const }];
    expect(hitNote(hit({ links: ['A5-1', 'A3-2'], review }), 'mine')).toBe('LGTM A5-1，给 A3-2 提了意见');
    const handled = { flag: 'F13', title: '各试一次' };
    expect(hitNote(hit({ links: ['F13'], handled }), 'mine')).toBe('已处理 F13 各试一次');
    // Of one with no words, that stands for them already.
    expect(hitNote(hit({ text: '', links: ['A5-1'], review }), 'mine')).toBe('');
  });
  it('别的范围只写附件数、回复和批注：其余的第一行已经写了', () => {
    expect(hitNote(hit({ files: 2, to: 'web-results', hitCount: 3 }), 'all')).toBe('2 个附件');
    expect(hitNote(hit({ links: ['A3-2'] }), 'all')).toBe('给 A3-2 提了意见');
    const handled = { flag: 'F13', title: '各试一次' };
    expect(hitNote(hit({ links: ['F13'], handled }), 'all')).toBe('已处理 F13 各试一次');
    // Only the user's own words point at something: a call's links are what it made.
    expect(hitNote(hit({ kind: 'worker.call', tool: 'submit_artifact', links: ['docs', 'A3-2'] }), 'all')).toBe('');
    expect(hitNote(hit({ kind: 'user.answer', links: ['Q1'] }), 'all')).toBe('');
  });
  it('一个字没写的消息：写它做了什么', () => {
    const shelved = { links: ['A8-1'], review: [{ artifact: 'A8-1', verdict: 'shelved' as const }] };
    const words = [{ files: 1 }, { links: ['A5-1', 'A3-2'] }, shelved, {}].map((fields) =>
      wordless(hit({ text: '', ...fields })),
    );
    expect(words).toEqual(['（只有附件）', '（给 A5-1、A3-2 提了意见）', '（搁置了 A8-1）', '（从 Issue 开始，没有另外写字）']);
    expect(wordless(hit({ links: ['A5-1'] }))).toBeNull();
  });
  it('会话里的中间文字不在 Thread 上：写明点了去哪', () => {
    expect(hitNote(hit(wrote(8)), 'all')).toBe('点了跳到这一回合的交回');
    expect(hitNote(hit(wrote(null)), 'all')).toBe('这一回合没有交回，点了打开它的会话');
    expect(hitNote(hit(wrote(8, { viaSession: true })), 'all')).toBe('点了跳到你和它直接谈的地方');
  });
});

describe('结果里的正文去掉 Markdown 记号', () => {
  const plain = (text: string, query = '') => {
    const found = plainHit(text, wordRanges(text, query));
    return { text: found.text, words: found.hits.map(([from, to]) => found.text.slice(from, to)) };
  };

  it('加粗、反引号、行首的 # 和 -、表格去掉，换行并成空格', () => {
    expect(plain('## 结论\n\n**文档站** 用 `pnpm build`\n- 先查\n- 再改').text).toBe(
      '结论 文档站 用 pnpm build 先查 再改',
    );
    expect(plain('| Task | 谁 |\n|---|:--|\n| T1 | docs |').text).toBe('Task 谁 T1 docs');
  });
  it('正文里的减号、井号和竖线不动', () => {
    expect(plain('a - b #3 x || y').text).toBe('a - b #3 x || y');
  });
  it('命中的位置跟着换算', () => {
    expect(plain('- **文档站** 上线\n- 看 `文档站`', '文档站').words).toEqual(['文档站', '文档站']);
  });
  it('搜的就是这些记号时留着', () => {
    expect(plain('用 `**` 加粗，**重点**', '**')).toEqual({ text: '用 ** 加粗，**重点**', words: ['**', '**', '**'] });
  });

  it('任意文字：每处命中换算前后是同样的字，按顺序、不重叠，结果里没有换行', () => {
    const piece = fc.constantFrom('**', '`', '- ', '# ', '|', '\n', ' ', '文档', 'Ab', '😀', '|---|', '* ', '```ts\n');
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 30 }), fc.array(piece, { maxLength: 3 }), (parts, words) => {
        const text = parts.join('');
        const before = wordRanges(text, words.join(' '));
        const after = plainHit(text, before);
        expect(after.hits.map(([from, to]) => after.text.slice(from, to))).toEqual(
          before.map(([from, to]) => text.slice(from, to)),
        );
        expect(after.text).not.toMatch(/\n/);
        after.hits.reduce((end, [from, to]) => {
          expect(from).toBeGreaterThanOrEqual(end);
          return to;
        }, 0);
      }),
    );
  });
});

describe('一条里可搜的原文', () => {
  it('操作只取写了话的字段，各占一行；提问带选项', () => {
    expect(entryWords(routerCall(1, AT, 1, 'create_task', { title: '建索引', content: '先量再建', role: 'x' }))).toBe(
      '建索引\n先量再建',
    );
    const opened = { name: 'index', message: '开始', task: 'T1', new_task: { title: '建索引', content: '先量再建' } };
    expect(entryWords(routerCall(1, AT, 1, 'open_worker', opened))).toBe('开始\n建索引\n先量再建');
    expect(entryWords(routerCall(1, AT, 1, 'open_worker', { name: 'index', message: '开始' }))).toBe('开始');
    expect(entryWords(routerCall(1, AT, 1, 'set_task_status', { task: 'T1', status: 'doing' }))).toBeNull();
    const asked = {
      question: '用哪个',
      impact: '影响排序',
      recommend: 'trigram',
      options: [{ name: 'trigram', description: '快' }, { name: 'LIKE' }],
    };
    expect(entryWords(routerCall(1, AT, 1, 'ask_user', { questions: [asked] }))).toBe(
      '用哪个\n影响排序\ntrigram\ntrigram\n快\nLIKE',
    );
  });
  it('被拒绝的、不收的、不认识的操作没有', () => {
    expect(entryWords({ ...routerCall(1, AT, 1, 'create_task', { title: '建索引' }), rejected: true })).toBeNull();
    expect(entryWords(routerCall(1, AT, 1, 'archive_worker', { name: 'docs' }))).toBeNull();
    expect(entryWords(routerCall(1, AT, 1, 'toString', { title: '建索引' }))).toBeNull();
  });
  it('Recap 和 Overview 取卡片里的字，不含引用', () => {
    const recap = recapWritten(
      1,
      AT,
      1,
      { headline: '搜索好了', done: [{ text: '建了索引', refs: ['T1'] }] },
      { from: 1, until: 2 },
    );
    expect(entryWords(recap)).toBe('搜索好了\n建了索引');
    const card = {
      highlight: { text: '等你定', refs: ['Q1'] },
      waiting: [],
      lines: [{ name: '文档站', now: null, rows: [{ text: '在写首页', refs: [], tasks: [1] }] }],
      unplaced: [],
      tasks: [],
      cited: {},
    };
    expect(entryWords(overviewWritten(1, AT, 1, card))).toBe('等你定\n文档站\n在写首页');
  });
});

describe('点一条以后落在哪里', () => {
  const place = (hits: Partial<CoordinatorSearchHit>, entries: ThreadEntry[], gaps: number[] = [], hasNewer = false) =>
    foundLanding(hit({ key: `E:${hits.seq}`, ...hits }), { entries, items: threadView(entries, []), gaps, hasNewer });
  const session = { id: 'as_docs', n: 2, who: 'docs' };
  const wroteInTurn = (seq: number, tool: string, args: Record<string, unknown>, links: string[]): ThreadEntry => ({
    ...workerWrite(seq, AT, 'docs', tool, args, 'ok', links),
    session,
    turn: 3,
  });
  const submit = (seq: number) => wroteInTurn(seq, 'submit_artifact', { title: '首页' }, ['A1-1']);
  const end = (seq: number, turn = 3): ThreadEntry => ({ ...workerReply(seq, AT, 'docs', '做完了'), session, turn });

  it('一般的就是它自己，没读到也一样：跳转会去读', () => {
    expect(place({ seq: 7 }, [])).toEqual({ entry: 7 });
    expect(place({ seq: 7, kind: 'router.call', tool: 'create_task' }, [])).toEqual({ entry: 7 });
  });

  it('提交 Artifact 换成那一回合的交回；没读到先读，交回还在后面接着读', () => {
    const hits = { seq: 5, kind: 'worker.call' as const, tool: 'submit_artifact', from: 'docs' };
    expect(place(hits, [])).toEqual({ read: 5 });
    expect(place(hits, [submit(5), end(6, 2), end(8)])).toEqual({ entry: 8 });
    expect(place(hits, [submit(5), userSays(6, AT, '另一句')], [], true)).toEqual({ read: 7 });
    expect(place(hits, [submit(5), userSays(6, AT, '另一句'), userSays(90, AT, '最新')], [6])).toEqual({ read: 7 });
  });
  it('Worker 提的题也写在交回的标签上：落到那一回合的交回，浮出题的原文', () => {
    const hits = { seq: 5, kind: 'worker.call' as const, tool: 'propose_questions', from: 'docs' };
    const proposed = wroteInTurn(5, 'propose_questions', { questions: [] }, ['Q1']);
    expect(place(hits, [proposed, end(8)])).toEqual({ entry: 8 });
    expect(place(hits, [proposed])).toEqual({ worker: 'docs', session: 2 });
    expect(foundWhole(hit(hits))).toBe(false);
  });
  it('那一回合还没有交回：打开那个 Worker 的会话', () => {
    const hits = { seq: 5, kind: 'worker.call' as const, tool: 'submit_artifact', from: 'docs' };
    expect(place(hits, [submit(5), end(6, 2)])).toEqual({ worker: 'docs', session: 2 });
  });

  it('直接谈的换成同一个 Worker 最近的那行「你开始和 某某 直接谈」', () => {
    const entries = [
      userTalks(1, AT, 'docs', '开头', true),
      userTalks(2, AT, 'other', '另一个', true),
      userTalks(4, AT, 'docs', '再说一句'),
    ];
    expect(place({ seq: 4, to: 'docs', viaSession: true }, entries)).toEqual({ entry: 1 });
    expect(place({ seq: 1, to: 'docs', viaSession: true }, entries)).toEqual({ entry: 1 });
    const reply: ThreadEntry = { ...end(6), expects: null };
    expect(place({ seq: 6, kind: 'worker.turn_end', from: 'docs', viaSession: true }, [...entries, reply])).toEqual({
      entry: 1,
    });
  });
  it('那一行没读到，或者中间隔着没读的一段：打开它的会话', () => {
    const said = userTalks(9, AT, 'docs', '再说一句', false, { id: 'as_docs', n: 2 });
    expect(place({ seq: 9, to: 'docs', viaSession: true }, [])).toEqual({ read: 9 });
    expect(place({ seq: 9, to: 'docs', viaSession: true }, [said])).toEqual({ worker: 'docs', session: 2 });
    const entries = [userTalks(1, AT, 'docs', '开头', true), said];
    expect(place({ seq: 9, to: 'docs', viaSession: true }, entries, [3])).toEqual({ worker: 'docs', session: 2 });
  });

  it('会话里的中间文字落到那一回合的交回；没有交回的打开那条会话；直接谈的落到那行直接谈', () => {
    expect(place(wrote(8), [])).toEqual({ entry: 8 });
    expect(place(wrote(null), [])).toEqual({ worker: 'docs', session: 2 });
    const talked: ThreadEntry[] = [userTalks(1, AT, 'docs', '开头', true), { ...end(6), expects: null }];
    const direct = wrote(6, { viaSession: true });
    expect(place(direct, [])).toEqual({ read: 6 });
    expect(place(direct, talked)).toEqual({ entry: 1 });
    expect(place(direct, talked, [3])).toEqual({ worker: 'docs', session: 2 });
  });

  it('Thread 里画了全文的不浮出原文，只画一行的要浮出', () => {
    const whole = (fields: Partial<CoordinatorSearchHit>) => foundWhole(hit(fields));
    expect(whole({})).toBe(true);
    expect(whole({ kind: 'user.answer' })).toBe(true);
    expect(whole({ kind: 'router.turn_end' })).toBe(true);
    expect(whole({ kind: 'worker.message' })).toBe(true);
    for (const tool of ['ask_user', 'write_recap', 'write_overview', 'submit_artifact'])
      expect(whole({ kind: 'router.call', tool }), tool).toBe(true);
    expect(whole({ kind: 'worker.turn_end' })).toBe(false);
    expect(whole({ kind: 'router.call', tool: 'create_task' })).toBe(false);
    expect(whole({ viaSession: true, to: 'docs' })).toBe(false);
    expect(whole(wrote(8))).toBe(false);
  });
});

/** A pretend Server that answers when told to. */
function asking() {
  const calls: {
    input: CoordinatorSearchInput;
    signal: AbortSignal;
    answer: (seqs: number[], before?: string | null) => Promise<unknown>;
    fail: (error: unknown) => Promise<unknown>;
  }[] = [];
  const settled = () => vi.advanceTimersByTimeAsync(0);
  const ask = (input: CoordinatorSearchInput, signal: AbortSignal) =>
    new Promise<CoordinatorSearchResponse>((resolve, reject) => {
      calls.push({
        input,
        signal,
        answer: (seqs, before = null) => {
          const hits = seqs.map((seq) => hit({ key: `E:${seq}`, seq }));
          resolve({ hits, totals: { mine: seqs.length, received: 0, all: seqs.length }, before });
          return settled();
        },
        fail: (error) => {
          reject(error);
          return settled();
        },
      });
    });
  return { calls, ask, search: new MessageSearch(ask, (error) => String(error)) };
}
const keys = (search: MessageSearch) => search.view.shown?.hits.map((each) => each.key);

describe('一次搜索', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('打开就列「我的消息」；停顿 200 毫秒才搜，只搜最后的字', async () => {
    const { calls, search } = asking();
    search.open();
    expect(calls.map((call) => call.input)).toEqual([{ query: '', scope: 'mine' }]);
    await calls[0]!.answer([3, 1]);
    expect(search.view.picked).toBe('E:3');
    search.type('文');
    await vi.advanceTimersByTimeAsync(150);
    search.type('文档');
    await vi.advanceTimersByTimeAsync(199);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[1]!.input).toEqual({ query: '文档', scope: 'mine' });
    expect(keys(search)).toEqual(['E:3', 'E:1']);
  });

  it('输入法拼字的过程中不搜，选定以后照停顿搜', async () => {
    const { calls, search } = asking();
    search.open();
    search.type('文');
    search.compose(true);
    search.type('文dang');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(1);
    search.type('文档');
    search.compose(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(calls[1]!.input.query).toBe('文档');
  });

  it('换范围留着搜索词、立即重搜；上一次的请求取消，晚回来也不用', async () => {
    const { calls, search } = asking();
    search.open();
    search.type('文档');
    await vi.advanceTimersByTimeAsync(200);
    search.setScope('all');
    expect(calls[2]!.input).toEqual({ query: '文档', scope: 'all' });
    expect(calls.map((call) => call.signal.aborted)).toEqual([true, true, false]);
    await calls[2]!.answer([9]);
    await calls[1]!.answer([1]);
    await calls[0]!.fail(new Error('late'));
    expect(keys(search)).toEqual(['E:9']);
    expect(search.view.failed).toBeNull();
  });

  it('清掉搜索词立即重列，范围不变', async () => {
    const { calls, search } = asking();
    search.open();
    search.setScope('received');
    search.type('x');
    search.clear();
    expect(calls.at(-1)!.input).toEqual({ query: '', scope: 'received' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(3);
  });

  it('超过 300 毫秒没回来才算慢，回来就不算', async () => {
    const { calls, search } = asking();
    search.open();
    await vi.advanceTimersByTimeAsync(299);
    expect(search.view.slow).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(search.view.slow).toBe(true);
    await calls[0]!.answer([1]);
    expect(search.view.slow).toBe(false);
  });

  it('往下接着读：带上一页的游标，按 key 去重接在后面；同时只读一页', async () => {
    const { calls, search } = asking();
    search.open();
    await calls[0]!.answer([9, 8], 'E:8');
    search.more();
    search.more();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.input).toEqual({ query: '', scope: 'mine', before: 'E:8' });
    await calls[1]!.answer([8, 7]);
    expect(keys(search)).toEqual(['E:9', 'E:8', 'E:7']);
    search.more();
    expect(calls).toHaveLength(2);
  });

  it('接着读出错：已有的留着，能再读', async () => {
    const { calls, search } = asking();
    search.open();
    await calls[0]!.answer([9], 'E:9');
    search.more();
    await calls[1]!.fail('断了');
    expect(search.view).toMatchObject({ moreFailed: '断了', failed: null });
    search.more();
    await calls[2]!.answer([7]);
    expect(keys(search)).toEqual(['E:9', 'E:7']);
    expect(search.view.moreFailed).toBeNull();
  });

  it('出错写原因，再试一次成功就没有了', async () => {
    const { calls, search } = asking();
    search.open();
    await calls[0]!.fail('断了');
    expect(search.view.failed).toBe('断了');
    search.retry();
    await calls[1]!.answer([1]);
    expect(search.view).toMatchObject({ failed: null, picked: 'E:1' });
  });

  it('回车：结果是现在这几个字的才跳；字改过了先搜', async () => {
    const { calls, search } = asking();
    search.open();
    await calls[0]!.answer([3, 1]);
    search.step(1);
    search.step(1);
    expect(search.enter()?.key).toBe('E:1');
    search.type('文档');
    expect(search.enter()).toBeNull();
    expect(calls[1]!.input.query).toBe('文档');
    expect(search.enter()).toBeNull();
    expect(calls).toHaveLength(2);
    await calls[1]!.answer([1]);
    expect(search.enter()?.key).toBe('E:1');
  });

  it('没点任何一条就关上：下次从头开始', async () => {
    const { calls, search } = asking();
    search.open();
    search.setScope('all');
    search.type('文档');
    search.close();
    expect(calls.at(-1)!.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    expect(search.view).toMatchObject({ scope: 'mine', text: '', shown: null, held: false });
  });

  it('点了一条再打开：还是刚才的范围、词和那一条，读过几页还读几页', async () => {
    const { calls, search } = asking();
    search.open();
    search.setScope('all');
    await calls[1]!.answer([9, 8], 'E:8');
    search.more();
    await calls[2]!.answer([7, 6], 'E:6');
    search.go(search.view.shown!.hits[2]!);
    search.close();
    expect(search.view).toMatchObject({ scope: 'all', held: true, gone: 'E:7' });
    search.open();
    expect(calls[3]!.input).toEqual({ query: '', scope: 'all' });
    await calls[3]!.answer([10, 9, 8], 'E:8');
    expect(calls[4]!.input.before).toBe('E:8');
    await calls[4]!.answer([7, 6], 'E:6');
    expect(keys(search)).toEqual(['E:10', 'E:9', 'E:8', 'E:7', 'E:6']);
    expect(search.view.picked).toBe('E:7');
    search.over();
    expect(search.view).toMatchObject({ scope: 'mine', text: '', shown: null, held: false, gone: null });
  });

  it('点的是旧结果里的一条（新的还没回来）：留下的是那次结果的范围和词', async () => {
    const { calls, search } = asking();
    search.open();
    search.type('文档');
    await vi.advanceTimersByTimeAsync(200);
    await calls[1]!.answer([5]);
    search.setScope('all');
    search.type('文档站');
    search.go(search.view.shown!.hits[0]!);
    expect(search.view).toMatchObject({ scope: 'mine', text: '文档', held: true });
  });

  it('不管回来的先后：显示的总是最后一次要的', async () => {
    const scopes: CoordinatorSearchScope[] = ['mine', 'received', 'all'];
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...scopes), { minLength: 1, maxLength: 6 }),
        fc.array(fc.nat(20), { maxLength: 12 }),
        async (wanted, order) => {
          const { calls, search } = asking();
          search.open();
          for (const scope of wanted) search.setScope(scope);
          const left = calls.map((call, n) => ({ call, n }));
          for (const at of [...order, ...left.map(() => 0)]) {
            const [next] = left.splice(at % Math.max(1, left.length), 1);
            if (next) await next.call.answer([next.n + 1]);
          }
          expect(search.view.scope).toBe(wanted.at(-1));
          expect(search.view.shown?.scope).toBe(wanted.at(-1));
          expect(keys(search)).toEqual([`E:${calls.length}`]);
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe('回复里的命中', () => {
  it('几个词都标，ASCII 不分大小写，叠在一起的只取先开始、最长的', () => {
    expect(wordRanges('Index 和 index-er', 'index INDEX-ER')).toEqual([
      [0, 5],
      [8, 16],
    ]);
    expect(wordRanges('ÀB', 'àb')).toEqual([]);
    expect(wordRanges('随便', '  ')).toEqual([]);
  });
  it('回答按题写成几行，不带选项的字母，和 Server 一样', () => {
    expect(entryWords(userAnswers(3, AT, 2, { option: '是', text: '尽快' }))).toMatch(/是\n尽快$/);
    expect(entryWords(routerReply(1, AT, 1, '  '))).toBeNull();
  });
});
