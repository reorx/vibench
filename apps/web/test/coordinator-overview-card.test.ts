import { describe, expect, it } from 'vitest';
import type { CoordinatorArtifact, CoordinatorOverviewCard, CoordinatorReview } from '../src/lib/api/types.ts';
import {
  type OverviewNow,
  type OverviewSaid,
  type OverviewTaskRow,
  overviewReturned,
  overviewSentences,
  overviewView,
} from '../src/lib/coordinator-overview-card.ts';
import { cardState } from '../src/lib/coordinator-recap.ts';
import { type ThreadBlock, type ThreadEntry, threadView } from '../src/lib/coordinator-thread.ts';
import {
  artifact,
  blockSummary,
  overviewMaterials,
  overviewWritten,
  refusedCall,
  routerReply,
  userOverview,
} from '../src/storybook/coordinator/build.ts';

// A card as the Server saves it, and the page's records then and later (plan「界面」「标变化」).

const text = (words: string, refs: string[] = []) => ({ text: words, refs });

const CARD: CoordinatorOverviewCard = {
  highlight: text('文档一直没开。T12 开工前先定 Q57。', ['T12', 'Q57', 'E:9']),
  waiting: [
    { ...text('定下现场实测什么时候开始。', ['Q57']), tasks: [14, 16] },
    { ...text('看一遍改动，看完就发布。'), tasks: [28] },
  ],
  lines: [
    {
      name: '分发',
      now: text('两期做完，离 1.0.0 还差安装脚本。F3 挡着发布。', ['F3']),
      rows: [
        { ...text('代码做完，差手机实测'), tasks: [14] },
        { ...text('等 T12 交接。之后接 T16。', ['T12', 'T16']), tasks: [15] },
        { ...text(''), tasks: [5, 13] },
        { ...text('安装脚本'), tasks: [] },
      ],
    },
    {
      name: '多 Agent 主会话',
      now: text('全部合入 master'),
      rows: [{ ...text(''), tasks: [9, 18] }],
    },
    {
      name: '落地页',
      now: text('五项都还没合入'),
      rows: [
        { ...text('改好了，等发布'), tasks: [28] },
        { ...text(''), tasks: [29] },
      ],
    },
  ],
  unplaced: [],
  tasks: [
    { n: 5, status: 'done', workers: ['a'] },
    { n: 9, status: 'done', workers: [] },
    { n: 12, status: 'todo', workers: [] },
    { n: 13, status: 'dropped', workers: [] },
    { n: 14, status: 'doing', workers: ['first', 'dist-exec'] },
    { n: 15, status: 'todo', workers: [] },
    { n: 16, status: 'doing', workers: ['onboarding'] },
    { n: 18, status: 'done', workers: [] },
    { n: 28, status: 'submitted', workers: ['landing'] },
    { n: 29, status: 'doing', workers: ['landing'] },
  ],
  cited: { Q57: 'open', F3: 'open' },
};

const TITLES: Record<number, string> = {
  5: '分发一期',
  9: '主会话一期',
  12: '安装脚本',
  13: '旧打包',
  14: '分发二期',
  15: '发布命令',
  16: '授权实测',
  18: '主会话二期',
  28: 'Recap 改动',
  29: '调查页',
  33: '文档',
};

/** The records as they were when written, with `statuses` changed and `extra` Tasks added. */
function now(
  statuses: Record<number, string> = {},
  {
    questions = { 57: 'open' },
    flags = { 3: 'open' },
    extra = [] as number[],
    reviews = [] as CoordinatorReview[],
    artifacts = [] as CoordinatorArtifact[],
  } = {},
): OverviewNow {
  return {
    tasks: [
      ...CARD.tasks.map(({ n, status, workers }) => ({ n, status, workers })),
      ...extra.map((n) => ({ n, status: 'todo', workers: ['docs'] })),
    ].map((task) => ({
      n: task.n,
      title: TITLES[task.n]!,
      status: statuses[task.n] ?? task.status,
      dependsOn: task.n === 15 ? [12, 14] : task.n === 29 ? [16] : [],
      workers: task.workers,
    })),
    questions: Object.entries(questions).map(([n, status]) => ({ n: Number(n), status })),
    flags: Object.entries(flags).map(([n, status]) => ({ n: Number(n), status })),
    reviews,
    artifacts,
  };
}

/** A sentence as read: grey ones in [brackets], an ID with how it stands now 「T12（在做）」, or when written 「T12〈待做〉」. */
function read(said: OverviewSaid | null): string {
  if (!said) return '';
  const words = said.sentences
    .map(({ stale, pieces }) => {
      const line = pieces
        .map((piece) =>
          piece.kind === 'text'
            ? piece.text
            : `${piece.id}${piece.is ? `（${piece.is}）` : piece.was ? `〈${piece.was}〉` : ''}`,
        )
        .join('');
      return stale ? `[${line}]` : line;
    })
    .join('');
  return words + (said.why ?? '');
}

const row = (view: ReturnType<typeof overviewView>, line: number, n: number) =>
  view.lines[line]!.rows.find((each): each is OverviewTaskRow => each.kind === 'task' && each.n === n)!;

describe('overviewView：照写时的样子画', () => {
  const view = overviewView(CARD, now(), { latest: true });

  it('没有变化：没有一句灰，标题栏不写变化，「等你的事」照常', () => {
    expect(view.changes).toBeNull();
    expect(read(view.highlight)).toBe('文档一直没开。T12 开工前先定 Q57。');
    expect(view.highlight!.sources).toEqual([9]);
    expect(view.waiting.map((item) => [read(item.said), item.off])).toEqual([
      ['定下现场实测什么时候开始。', false],
      ['看一遍改动，看完就发布。', false],
    ]);
    expect(view.settled).toBe(false);
    expect(view.added).toEqual([]);
    expect(view.unplaced).toBeNull();
  });

  it('一条线：没做完的按写的次序，然后还没建 Task 的，做完了和不做了各收一行', () => {
    const line = view.lines[0]!;
    expect(line.rows.map((each) => (each.kind === 'task' ? `T${each.n}` : read(each.note)))).toEqual([
      'T14',
      'T15',
      '安装脚本',
    ]);
    expect(line.done).toEqual([{ n: 5, title: '分发一期' }]);
    expect(line.dropped).toEqual([{ n: 13, title: '旧打包' }]);
    expect(line.finished).toBe(false);
  });

  it('一行 Task：标题、状态的词、最近指派的 Worker；卡着用户的标「等你」', () => {
    expect(row(view, 0, 14)).toMatchObject({
      title: '分发二期',
      icon: 'doing',
      status: { is: '在做' },
      worker: 'dist-exec',
      you: true,
    });
    expect(row(view, 0, 15)).toMatchObject({ worker: null, you: false });
    expect(row(view, 2, 28)).toMatchObject({ status: { is: '已交' }, you: true });
  });

  it('没做完的前置 Task：说明里提到的在编号后写状态，没提到的另列', () => {
    const t15 = row(view, 0, 15);
    expect(read(t15.note)).toBe('等 T12〈待做〉 交接。之后接 T16。');
    expect(t15.deps).toEqual([{ n: 14, is: '在做' }]);
    // 已交 is through as `ready` reads it.
    expect(row(view, 2, 29).deps).toEqual([{ n: 16, is: '在做' }]);
  });

  it('整条做完的线收成一行，留在原处', () => {
    expect(view.lines.map((line) => [line.name, line.finished])).toEqual([
      ['分发', false],
      ['多 Agent 主会话', true],
      ['落地页', false],
    ]);
    expect(view.lines[1]!.done.map(({ n }) => n)).toEqual([9, 18]);
  });
});

describe('overviewView：写好后记录变了，最新一张标出来', () => {
  it('状态变化：那一行写出前后两个状态、图标换成现在的，它的说明整段灰；说到它的那一句灰，别的句子不灰', () => {
    const view = overviewView(CARD, now({ 12: 'doing' }), { latest: true });
    expect(view.changes).toBe('写好后有 1 个 Task 变了');
    expect(read(view.highlight)).toBe('文档一直没开。[T12（在做） 开工前先定 Q57。]');
    const t15 = row(view, 0, 15);
    expect(read(t15.note)).toBe('[等 T12（在做） 交接。]之后接 T16。');
    expect(t15.status).toEqual({ is: '待做' });
    const changed = overviewView(CARD, now({ 14: 'submitted' }), { latest: true });
    expect(row(changed, 0, 14)).toMatchObject({ icon: 'submitted', status: { is: '已交', was: '在做' } });
    expect(read(row(changed, 0, 14).note)).toBe('[代码做完，差手机实测]');
    expect(row(changed, 0, 15).deps).toEqual([{ n: 14, is: '已交', was: '在做' }]);
  });

  it('Question 答了：引用它的「等你的事」整件灰、写出现状，它卡着的 Task 去掉「等你」；Flag 关了，引用它的那句灰', () => {
    const view = overviewView(CARD, now({}, { questions: { 57: 'answered' }, flags: { 3: 'closed' } }), {
      latest: true,
    });
    expect(view.changes).toBeNull();
    expect(read(view.waiting[0]!.said)).toBe('[定下现场实测什么时候开始。]');
    expect(view.waiting[0]!.off).toBe(true);
    expect(read(view.highlight)).toBe('文档一直没开。[T12 开工前先定 Q57（已答）。]');
    expect(read(view.lines[0]!.now)).toBe('两期做完，离 1.0.0 还差安装脚本。[F3（已关闭） 挡着发布。]');
    expect(row(view, 0, 14).you).toBe(false);
    expect(view.settled).toBe(false);
  });

  it('「等你的事」引用的 Question 还开着：行首的 Task 变了也不灰，「卡着」一行写出前后两个状态', () => {
    const view = overviewView(CARD, now({ 14: 'submitted' }), { latest: true });
    const [first] = view.waiting;
    expect(first!.off).toBe(false);
    expect(read(first!.said)).toBe('定下现场实测什么时候开始。');
    expect(first!.holds).toEqual([
      { n: 14, is: '已交', was: '在做' },
      { n: 16, is: '在做' },
    ]);
    // 已交 still waits on the user.
    expect(row(view, 0, 14).you).toBe(true);
  });

  it('没引用 Question 或 Flag 的：行首的 Task 变了就灰；全都灰了，整块换成灰底', () => {
    const view = overviewView(CARD, now({ 28: 'done' }, { questions: { 57: 'answered' } }), { latest: true });
    expect(view.waiting.map((item) => item.off)).toEqual([true, true]);
    expect(view.settled).toBe(true);
    expect(row(view, 2, 28).you).toBe(false);
  });

  it('「等你」标签：做完了就去掉', () => {
    const view = overviewView(CARD, now({ 14: 'done' }), { latest: true });
    expect(view.waiting[0]!.off).toBe(false);
    expect(row(view, 0, 14).you).toBe(false);
  });

  it('一条线写时没做完的全部了结：那句整句灰，写出原因（一个、几个、含不做了）；写好后才做完的线不收起', () => {
    const one = overviewView(
      { ...CARD, lines: [{ name: '落地页', now: text('五项都还没合入'), rows: [{ ...text(''), tasks: [29] }] }] },
      now({ 29: 'done' }),
      { latest: true },
    );
    expect(read(one.lines[0]!.now)).toBe('[五项都还没合入]（T29 做完了）');
    expect(one.lines[0]!.finished).toBe(false);
    const all = overviewView(CARD, now({ 28: 'done', 29: 'done' }), { latest: true });
    expect(read(all.lines[2]!.now)).toBe('[五项都还没合入]（下面 2 个都做完了）');
    const mixed = overviewView(CARD, now({ 28: 'done', 29: 'dropped' }), { latest: true });
    expect(read(mixed.lines[2]!.now)).toBe('[五项都还没合入]（下面 2 个都做完或不做了）');
    expect(mixed.lines[2]!.finished).toBe(false);
    // 已交 is not through; only part of them through says nothing.
    expect(read(overviewView(CARD, now({ 28: 'done', 29: 'submitted' }), { latest: true }).lines[2]!.now)).toBe(
      '五项都还没合入',
    );
  });

  it('新增的 Task 列在最后，带现状；标题栏写明几个变了、新增几个', () => {
    const view = overviewView(CARD, now({ 12: 'doing', 14: 'submitted' }, { extra: [33] }), { latest: true });
    expect(view.changes).toBe('写好后有 2 个 Task 变了，新增 1 个');
    expect(view.added).toEqual([
      expect.objectContaining({ n: 33, title: '文档', icon: 'todo', status: { is: '待做' }, worker: 'docs' }),
    ]);
    expect(overviewView(CARD, now({}, { extra: [33] }), { latest: true }).changes).toBe('写好后新增 1 个 Task');
  });

  it('更早的卡片：当时的原样，什么都不标', () => {
    const view = overviewView(CARD, now({ 12: 'doing', 14: 'done' }, { questions: { 57: 'answered' }, extra: [33] }), {
      latest: false,
    });
    expect(view.changes).toBeNull();
    expect(view.added).toEqual([]);
    expect(read(view.highlight)).toBe('文档一直没开。T12 开工前先定 Q57。');
    expect(view.waiting.every((item) => !item.off)).toBe(true);
    expect(row(view, 0, 14)).toMatchObject({ icon: 'doing', status: { is: '在做' }, you: true });
    expect(read(row(view, 0, 15).note)).toBe('等 T12〈待做〉 交接。之后接 T16。');
  });
});

describe('overviewView：写得不规整', () => {
  it('还没归线：单独一段，照工作线的画法', () => {
    const view = overviewView({ ...CARD, unplaced: [16, 18] }, now(), { latest: true });
    expect(view.unplaced!.rows.map((each) => each.kind === 'task' && each.n)).toEqual([16]);
    expect(view.unplaced!.done.map(({ n }) => n)).toEqual([18]);
  });

  it('按原文显示：没有线，全部 Task 列在下面', () => {
    const view = overviewView({ ...CARD, lines: [], raw: '落地页上线了。\n\n文档没开。', unplaced: [5, 9] }, now(), {
      latest: true,
    });
    expect(view.raw).toBe('落地页上线了。\n\n文档没开。');
    expect(view.lines).toEqual([]);
    expect(view.unplaced!.rows.map((each) => each.kind === 'task' && each.n)).toEqual([12, 14, 15, 16, 28, 29]);
    expect(view.unplaced!.done.map(({ n }) => n)).toEqual([5, 9, 18]);
    expect(view.unplaced!.dropped).toHaveLength(1);
  });
});

describe('等用户审阅的和搁置的文件，由程序列出', () => {
  const file = (n: number, title: string, task: string | null, version = 1) =>
    artifact(n, title, {
      path: `/d/${n}.md`,
      version,
      entry: n * 10 + version,
      about: task === null ? null : { task, text: '' },
    });
  const at = '2026-12-22T07:00:00.000Z';
  const review = (n: number, state: CoordinatorReview['state'], fields: Partial<CoordinatorReview> = {}) => ({
    ...{ n, state, version: 1, entry: 50 + n, at, comments: 0, reason: null, deputy: null, started: null },
    request: { entry: 40 + n, at, note: null },
    ...fields,
  });
  const PLAN = file(3, '分发二期的 plan', 'T14');
  const PAGE = file(4, '落地页截图', null);
  const NOTES = file(6, '发布说明', 'T15');
  const written: CoordinatorOverviewCard = {
    ...CARD,
    waiting: [],
    reviews: [
      { artifact: 'A3-1', state: 'waiting', version: 1, title: '分发二期的 plan', task: 14 },
      { artifact: 'A6-2', state: 'shelved', version: 1, title: '发布说明', task: 15 },
    ],
  };
  const artifacts = [PLAN, PAGE, NOTES, { ...NOTES, version: 2, entry: 99 }];
  const drawn = (
    reviews: CoordinatorReview[],
    { latest = true, card = written, statuses = {} as Record<number, string>, files = artifacts } = {},
  ) => overviewView(card, now(statuses, { reviews, artifacts: files }), { latest });
  const lines = (view: ReturnType<typeof drawn>) => ({
    files: view.files.map(({ id, task, off, note }) => [id, task, off, note]),
    shelved: view.shelved.map(({ id, task, note }) => [id, task, note]),
  });
  const waits = [review(3, 'waiting'), review(6, 'shelved')];
  const newer = '你搁置的是 A6-1，之后有新版';

  it('写着卡着哪个 Task，那个 Task 标「等你」；搁置的另成一块，写明之后有新版', () => {
    const view = drawn(waits);
    expect(lines(view)).toEqual({ files: [['A3-1', 14, false, null]], shelved: [['A6-2', 15, newer]] });
    expect(view.settled).toBe(false);
    const rows = view.lines.flatMap((line) => line.rows).flatMap((each) => (each.kind === 'task' ? [each] : []));
    expect(rows.filter(({ you }) => you).map(({ n }) => n)).toEqual([14]);
    expect(rows.filter(({ shelved }) => shelved).map(({ n }) => n)).toEqual([15]);
  });

  it('最新的一张跟着变：处理掉的变灰，写怎么处理的；后来请看的加进来', () => {
    const words = (state: CoordinatorReview['state']) => drawn([review(3, state)]).files.map(({ off, note }) => [off, note]);
    expect(words('lgtm')).toEqual([[true, '你点了 LGTM']]);
    expect(words('comments')).toEqual([[true, '你提了意见']]);
    expect(words('withdrawn')).toEqual([[true, '不用看了']]);
    expect(drawn([review(3, 'lgtm')]).settled).toBe(true);
    const later = drawn([review(3, 'lgtm'), review(4, 'waiting')]);
    expect(lines(later).files).toEqual([
      ['A3-1', null, true, '你点了 LGTM'],
      ['A4-1', null, false, null],
    ]);
    expect(later.settled).toBe(false);
    // Shelved since: it goes to the other block.
    expect(lines(drawn([review(3, 'shelved')]))).toEqual({ files: [], shelved: [['A3-1', 14, null]] });
  });

  it('没写过文件的旧卡片，成了最新一张也照现在的列；Task 做完了就不写卡着它', () => {
    const { reviews: _, ...card } = written;
    expect(lines(drawn(waits, { card })).files).toEqual([['A3-1', 14, false, null]]);
    expect(lines(drawn(waits, { statuses: { 14: 'done' } })).files).toEqual([['A3-1', null, false, null]]);
  });

  it('旧的一张照写时的样子，不管现在怎样', () => {
    const view = drawn([review(3, 'lgtm'), review(4, 'waiting')], { latest: false, files: [] });
    expect(lines(view)).toEqual({ files: [['A3-1', 14, false, null]], shelved: [['A6-2', 15, newer]] });
    expect(lines(drawn([], { latest: false, card: CARD }))).toEqual({ files: [], shelved: [] });
  });
});

describe('overviewSentences', () => {
  it('按「。」「；」「！」「？」切开，标点留在句末', () => {
    expect(overviewSentences('一。二；三！四？五')).toEqual(['一。', '二；', '三！', '四？', '五']);
    expect(overviewSentences('')).toEqual([]);
  });
});

describe('cardState：被退回补写时', () => {
  const entry = (seq: number) => ({ seq }) as ThreadEntry;
  const card = { request: entry(1), materials: null, written: entry(3) };
  const seen = { halted: false, gaps: [] };
  it('回合还在进行：仍算正在写；回合结束了，按已经写下的画', () => {
    expect(cardState(card, { reply: null, processing: true }, seen, true)).toBe('writing');
    expect(cardState(card, { reply: entry(5), processing: false }, seen, true)).toBe('written');
    expect(cardState(card, { reply: null, processing: true }, { ...seen, halted: true }, true)).toBe('written');
    expect(cardState(card, { reply: null, processing: true }, seen)).toBe('written');
  });
});

describe('threadView：Overview 的请求、取的材料和写出的卡片归到那一块上', () => {
  const at = '2026-12-17T08:58:00.000Z';
  const block = (entries: ThreadEntry[], state = 'completed'): ThreadBlock => {
    const found = threadView(entries, [blockSummary(1, state)]).find((item) => item.kind === 'block');
    if (found?.kind !== 'block') throw new Error('no block');
    return found;
  };
  const request = userOverview(10, at, '/overview', 1);
  const materials = overviewMaterials(11, at, 1);
  const first = overviewWritten(12, at, 1, { ...CARD, returned: true });
  const written = overviewWritten(13, at, 1, CARD);
  const reply = routerReply(14, at, 1, 'Overview 写好了。');

  it('成功的调用不再当工具行，以最后一次写入为准；Recap 不受影响', () => {
    const item = block([request, materials, first, written, reply]);
    expect(item.overview).toEqual({ request, materials, written });
    expect(item.recap).toBeUndefined();
    expect(item.actions).toEqual([]);
  });

  it('被拒绝的 write_overview 还是工具行，不算写成', () => {
    const refused = refusedCall(12, at, 'router', 'write_overview', { lines: '' }, 'lines 是空的', 1);
    const item = block([request, materials, refused, reply]);
    expect(item.overview?.written).toBeNull();
    expect(item.actions).toEqual([{ kind: 'tools', entries: [refused], labels: ['write_overview（被拒绝）'] }]);
  });

  it('被退回补写、回合还在进行：正在整理', () => {
    const item = block([request, materials, first], 'processing');
    expect(cardState(item.overview, item, { halted: false, gaps: [] }, overviewReturned(item.overview))).toBe('writing');
  });
});
