import { fc } from '../../../packages/connection/test/support/property.ts';
import { expect, it } from 'vitest';
import type { DeckAttentionRow, DeckCoordinatorRow, DeckProjectRow } from '../src/lib/api/types.ts';
import {
  ALL,
  attentionBar,
  type BarList,
  barRows,
  clearsFilter,
  CMD_BAR_KEY,
  coordinatorBar,
  keepBarView,
  nothingFound,
  pickedRow,
  projectBar,
  readBarView,
  stepTab,
} from '../src/lib/cmd-bar.ts';
import { waitSections } from '../src/lib/sidebar-list.ts';

const coordinator = (id: string, parts: Partial<DeckCoordinatorRow> = {}): DeckCoordinatorRow => ({
  id,
  title: `事 ${id}`,
  state: 'open',
  router: { state: 'idle', reason: null, since: '' } as unknown as DeckCoordinatorRow['router'],
  activeWorkerCount: 0,
  workingWorkerCount: 0,
  attentionCount: 0,
  routerNeedsUser: false,
  quotaAlerts: null,
  autopilot: false,
  noticeMute: null,
  deputyUnseen: null,
  started: true,
  createdAt: '2026-12-20T00:00:00.000Z',
  lastActivityAt: null,
  lastUserAt: '2026-12-20T00:00:00.000Z',
  endedAt: null,
  projectId: 'p-vibench',
  projectName: 'vibench',
  issues: [],
  phase: { kind: 'idle', since: '2026-12-20T00:00:00.000Z' },
  unread: false,
  progress: null,
  ...parts,
});
const notes = { projectId: 'p-notes', projectName: 'notes-site' };
const about = (coordinatorId: string, parts: Partial<DeckAttentionRow> = {}) => ({
  coordinatorId,
  coordinatorTitle: `事 ${coordinatorId}`,
  router: { state: 'stopped', reason: null },
  projectId: 'p-vibench',
  projectName: 'vibench',
  since: '2026-12-20T00:00:00.000Z',
  ...parts,
});
const question = (coordinatorId: string, n: number, text = `问题 ${n}`, parts = {}) =>
  ({
    ...about(coordinatorId, parts),
    kind: 'question',
    n,
    firstN: n,
    lastN: n,
    askedEntry: n,
    question: text,
  }) as unknown as DeckAttentionRow;
const flag = (coordinatorId: string, n: number, title = `标记 ${n}`, parts = {}) =>
  ({ ...about(coordinatorId, parts), kind: 'flag', n, title, impact: '' }) as unknown as DeckAttentionRow;
const review = (coordinatorId: string, entry: number, title: string, forUser: string | null = null) =>
  ({
    ...about(coordinatorId),
    kind: 'review',
    entry,
    artifacts: [{ id: `A${entry}-1`, title, forUser }],
  }) as unknown as DeckAttentionRow;
const stopped = (coordinatorId: string) => ({ ...about(coordinatorId), kind: 'router' }) as unknown as DeckAttentionRow;

const keys = (list: BarList) => barRows(list).map((row) => row.key);
const counts = (list: BarList) => list.tabs.map(({ name, found, total }) => [name, found, total]);

const COORDINATORS = [
  coordinator('a', { title: 'Issue 全文搜索', issues: [{ number: 236 }] as DeckCoordinatorRow['issues'] }),
  coordinator('b', { title: '文档站改版', issues: [{ number: 88 }] as DeckCoordinatorRow['issues'], ...notes }),
  coordinator('c', { title: '搜索的性能基线' }),
  coordinator('d', { title: '发布 0.9.4', state: 'ended', endedAt: '2026-12-22T10:00:00.000Z' }),
];
const nowhere = { coordinatorId: null, projectId: null };

it('Coordinator 列表：全部加有 Coordinator 的项目，进行中的在前，最近结束的另成一组', () => {
  const list = coordinatorBar(COORDINATORS, { text: '', tab: ALL, place: nowhere });
  expect(counts(list)).toEqual([
    ['全部', 4, 4],
    ['vibench', 3, 3],
    ['notes-site', 1, 1],
  ]);
  expect(list.groups.map(({ head, rows }) => [head, rows.map(({ key }) => key)])).toEqual([
    [null, ['a', 'b', 'c']],
    ['最近结束的', ['d']],
  ]);
  expect(keys(coordinatorBar(COORDINATORS, { text: '', tab: 'p-notes', place: nowhere }))).toEqual(['b']);
});

it('按名字、#编号和项目名筛，几个词要都出现；数目跟着变，没筛时的数目留着占位', () => {
  const found = (text: string, tab = ALL) => coordinatorBar(COORDINATORS, { text, tab, place: nowhere });
  expect(keys(found('搜索'))).toEqual(['a', 'c']);
  expect(keys(found(' 搜索  #236 '))).toEqual(['a']);
  expect(keys(found('NOTES 改版'))).toEqual(['b']);
  expect(keys(found('搜索 改版'))).toEqual([]);
  expect(counts(found('搜索', 'p-notes'))).toEqual([
    ['全部', 2, 4],
    ['vibench', 2, 3],
    ['notes-site', 0, 1],
  ]);
});

it('当前项目紧跟在「全部」后面，默认选中第一个不是当前的', () => {
  const list = coordinatorBar(COORDINATORS, {
    text: '',
    tab: ALL,
    place: { coordinatorId: 'b', projectId: 'p-notes' },
  });
  expect(list.tabs.map(({ name }) => name)).toEqual(['全部', 'notes-site', 'vibench']);
  expect(barRows(list).filter(({ current }) => current)).toMatchObject([{ key: 'b' }]);
  expect(pickedRow(barRows(list), null)).toBe(0);
  const here = coordinatorBar(COORDINATORS, {
    text: '',
    tab: ALL,
    place: { coordinatorId: 'a', projectId: 'p-vibench' },
  });
  expect(pickedRow(barRows(here), null)).toBe(1);
  // The only one there is: that one.
  const only = coordinatorBar(COORDINATORS, {
    text: '236',
    tab: ALL,
    place: { coordinatorId: 'a', projectId: 'p-vibench' },
  });
  expect(pickedRow(barRows(only), null)).toBe(0);
});

it('列表重读后选中的还是那一行；它不在了就留在原来的位置', () => {
  const rows = [{ key: 'a' }, { key: 'b' }, { key: 'c' }].map((row) => ({ ...row, current: false }));
  expect(pickedRow(rows, { key: 'c', at: 1 })).toBe(2);
  expect(pickedRow(rows, { key: 'gone', at: 1 })).toBe(1);
  expect(pickedRow(rows, { key: 'gone', at: 9 })).toBe(2);
  expect(pickedRow([], { key: 'a', at: 2 })).toBe(-1);
  expect(pickedRow([], null)).toBe(-1);
});

it('选中的项目没有 Coordinator 了，回到「全部」', () => {
  const list = coordinatorBar(COORDINATORS.slice(0, 1), { text: '', tab: 'p-notes', place: nowhere });
  expect(list.tab).toBe(ALL);
  expect(keys(list)).toEqual(['a']);
});

// As the Server gives them: the longest waiting first.
const ATTENTION = [
  flag('b', 1, '证书月底到期', { ...notes }),
  { ...stopped('c'), coordinatorTitle: '博客迁到新主题' },
  question('b', 3, '旧链接要不要跳转？', { ...notes }),
  review('a', 5, '搜索结果页原型', '标黄的字够不够醒目'),
  question('a', 9, '按时间排还是按相关度排？'),
];

it('等你处理：四个 tab 各是一类，停下的 Coordinator 只在「全部」里', () => {
  const of = (tab: string) => attentionBar(ATTENTION, { text: '', tab, sort: 'newest', grouped: false });
  expect(counts(of(ALL))).toEqual([
    ['全部', 5, 5],
    ['Questions', 2, 2],
    ['Flags', 1, 1],
    ['Artifacts', 1, 1],
  ]);
  const kinds = (tab: string) => barRows(of(tab)).map((row) => row.kind === 'attention' && row.of.kind);
  expect(kinds(ALL)).toEqual(['question', 'review', 'question', 'router', 'flag']);
  expect(kinds('question')).toEqual(['question', 'question']);
  expect(kinds('flag')).toEqual(['flag']);
  expect(kinds('review')).toEqual(['review']);
});

it('等你处理：编号、标题、要你看什么、Coordinator 和项目都能筛', () => {
  const found = (text: string) =>
    keys(attentionBar(ATTENTION, { text, tab: ALL, sort: 'oldest', grouped: false })).length;
  expect(found('q9')).toBe(1);
  expect(found('证书')).toBe(1);
  expect(found('醒目')).toBe(1);
  expect(found('博客')).toBe(1);
  expect(found('notes-site 链接')).toBe(1);
});

it('等你处理：按 Coordinator 分组，组的先后跟着组里最上面那件，和左侧的次序一样', () => {
  const groups = (sort: 'newest' | 'oldest') =>
    attentionBar(ATTENTION, { text: '', tab: ALL, sort, grouped: true }).groups;
  const heads = (sort: 'newest' | 'oldest') => groups(sort).map(({ head, note, rows }) => [head, note, rows.length]);
  const ids = (order: 'old' | 'new') => waitSections(ATTENTION, order).map(({ key }) => key);
  expect(groups('newest').map(({ key }) => key)).toEqual(ids('new'));
  expect(groups('oldest').map(({ key }) => key)).toEqual(ids('old'));
  const noticeMute = { until: null, since: '2026-12-20T00:00:00.000Z' };
  const rows = ATTENTION.map((row) => (row.coordinatorId === 'b' ? { ...row, noticeMute } : { ...row, noticeMute: null }));
  const { groups: marked } = attentionBar(rows, { text: '', tab: ALL, sort: 'newest', grouped: true });
  expect(marked.map(({ head, mute }) => [head, mute])).toEqual([
    ['事 a', null],
    ['事 b', noticeMute],
    ['博客迁到新主题', null],
  ]);
  expect(heads('newest')).toEqual([
    ['事 a', 'vibench', 2],
    ['事 b', 'notes-site', 2],
    ['博客迁到新主题', 'vibench', 1],
  ]);
  expect(heads('oldest')).toEqual([
    ['事 b', 'notes-site', 2],
    ['博客迁到新主题', 'vibench', 1],
    ['事 a', 'vibench', 2],
  ]);
});

const project = (id: string, name: string, path: string) => ({ id, name, path, deviceName: 'Atlas' }) as DeckProjectRow;
const PROJECTS = [project('p-vibench', 'vibench', '~/Code/vibench'), project('p-notes', 'notes-site', '~/Sites/notes')];

it('Project 列表：第一行是「首页」，按名字或目录筛，没有 tabs，当前的不先选', () => {
  const of = (text: string, deck?: string | null) => projectBar(PROJECTS, { text, deck });
  expect(of('').tabs).toEqual([]);
  expect(keys(of(''))).toEqual([ALL, 'p-vibench', 'p-notes']);
  expect(keys(of('sites'))).toEqual(['p-notes']);
  for (const words of ['全部', '首页', 'home']) expect(keys(of(words))).toEqual([ALL]);
  // Off the Deck none of them is where the user is; on the home page that row is.
  expect(pickedRow(barRows(of('')), null)).toBe(0);
  expect(pickedRow(barRows(of('', null)), null)).toBe(1);
  expect(barRows(of('', 'p-notes')).find(({ current }) => current)?.key).toBe('p-notes');
});

it('Tab 换到下一个，到头回到第一个，Shift+Tab 往回；没有 tabs 时不动', () => {
  const { tabs } = attentionBar([], { text: '', tab: ALL, sort: 'newest', grouped: false });
  const walk = (by: 1 | -1) => {
    const seen: string[] = [ALL];
    for (let at = 0; at < 4; at++) seen.push(stepTab(tabs, seen.at(-1)!, by));
    return seen;
  };
  expect(walk(1)).toEqual([ALL, 'question', 'flag', 'review', ALL]);
  expect(walk(-1)).toEqual([ALL, 'review', 'flag', 'question', ALL]);
  expect(stepTab([], ALL, 1)).toBe(ALL);
});

it('什么都没有时说清是哪一种', () => {
  const none = (text: string, tab: string, rows = ATTENTION) =>
    nothingFound('attention', attentionBar(rows, { text, tab, sort: 'newest', grouped: false }), text);
  expect(none('', ALL, [])).toEqual({ lead: '没有在等你的事', query: null, more: null, all: 0 });
  expect(none(' ', 'flag', [])).toEqual({ lead: '没有等你处理的 Flags', query: null, more: null, all: 0 });
  // Left on Flags with none of them left: what else waits is not passed over.
  const others = ATTENTION.filter(({ kind }) => kind !== 'flag');
  expect(none('', 'flag', others)).toEqual({ lead: '没有等你处理的 Flags', query: null, more: null, all: 4 });
  expect(none(' 链接 ', 'flag')).toEqual({ lead: '「Flags」里没有', query: '链接', more: null, all: 1 });
  expect(none('没有的', 'flag')).toEqual({ lead: '没有找到', query: '没有的', more: null, all: 0 });
  const list = coordinatorBar(COORDINATORS, { text: '没有的', tab: ALL, place: nowhere });
  expect(nothingFound('coordinators', list, '没有的')).toMatchObject({
    lead: '没有找到',
    more: '这里只有进行中的和最近 7 天结束的 Coordinator',
  });
  const empty = coordinatorBar([], { text: '', tab: ALL, place: nowhere });
  expect(nothingFound('coordinators', empty, '').lead).toBe('没有进行中的 Coordinator，最近 7 天也没有结束的');
});

it('退格去掉条件：光标在最前面、没有选中文字时按一次；按住连发的不算', () => {
  const at = (selectionStart: number | null, selectionEnd = selectionStart) => ({ selectionStart, selectionEnd });
  const press = (key: string, repeat = false) => ({ key, repeat });
  expect(clearsFilter(press('Backspace'), at(0))).toBe(true);
  // Held down to delete the words: it stops at the filter.
  expect(clearsFilter(press('Backspace', true), at(0))).toBe(false);
  expect(clearsFilter(press('Backspace'), at(2))).toBe(false);
  // The words chosen from the start are what it deletes.
  expect(clearsFilter(press('Backspace'), at(0, 2))).toBe(false);
  expect(clearsFilter(press('Delete'), at(0))).toBe(false);
  expect(clearsFilter(press('a'), at(0))).toBe(false);
});

const DEFAULT = { sort: 'newest', grouped: false, project: ALL, kind: ALL };

it('排序、分组和上次的条件记在这个浏览器里，读不懂或存不了就用默认', () => {
  const held: Record<string, string> = {};
  const page = {
    localStorage: {
      getItem: (key: string) => held[key] ?? null,
      setItem: (key: string, value: string) => void (held[key] = value),
    },
  };
  expect(readBarView(page)).toEqual(DEFAULT);
  // Each change leaves the others as another window may have put them meanwhile.
  keepBarView(page, { sort: 'oldest', grouped: true });
  keepBarView(page, { project: 'p-notes' });
  keepBarView(page, { kind: 'flag' });
  expect(readBarView(page)).toEqual({ sort: 'oldest', grouped: true, project: 'p-notes', kind: 'flag' });
  keepBarView(page, { project: ALL });
  expect(readBarView(page)).toEqual({ sort: 'oldest', grouped: true, project: ALL, kind: 'flag' });

  // As it was kept before there were filters in it.
  held[CMD_BAR_KEY] = '{"sort":"oldest","grouped":true}';
  expect(readBarView(page)).toEqual({ ...DEFAULT, sort: 'oldest', grouped: true });
  for (const bad of ['', '{', 'null', '3', '{"sort":"up","grouped":1,"project":7,"kind":"router"}']) {
    held[CMD_BAR_KEY] = bad;
    expect(readBarView(page)).toEqual(DEFAULT);
  }
  keepBarView(page, { kind: 'review' });
  expect(readBarView(page)).toEqual({ ...DEFAULT, kind: 'review' });
  const blocked = {
    get localStorage(): Storage {
      throw new DOMException('denied', 'SecurityError');
    },
  };
  expect(readBarView(blocked)).toEqual(DEFAULT);
  expect(() => keepBarView(blocked, { sort: 'oldest', grouped: true })).not.toThrow();
});

const word = fc.constantFrom('搜索', '改版', 'API', 'api', '#1', '#12', 'q1', 'notes', '基线');
const said = fc.array(word, { maxLength: 3 }).map((words) => words.join(' '));
const projectId = fc.constantFrom('p-vibench', 'p-notes', 'p-blog');
const coordinators = fc.uniqueArray(
  fc
    .record({ id: fc.nat(30), title: fc.option(said), projectId, ended: fc.boolean(), number: fc.nat(12) })
    .map(({ id, title, projectId, ended, number }) =>
      coordinator(`c${id}`, {
        title,
        projectId,
        projectName: projectId.slice(2),
        state: ended ? 'ended' : 'open',
        issues: (number ? [{ number }] : []) as DeckCoordinatorRow['issues'],
      }),
    ),
  { selector: ({ id }) => id, maxLength: 12 },
);
const attention = fc
  .array(
    fc.record({
      kind: fc.constantFrom('question', 'flag', 'review', 'router'),
      of: fc.constantFrom('a', 'b', 'c'),
      title: said,
    }),
    { maxLength: 12 },
  )
  .map((items) =>
    items.map(({ kind, of, title }, at) =>
      kind === 'question'
        ? question(of, at + 1, title)
        : kind === 'flag'
          ? flag(of, at + 1, title)
          : kind === 'review'
            ? review(of, at + 1, title, title || null)
            : stopped(`${of}${at}`),
    ),
  );

it('不管什么数据和词，每个 tab 写的数目就是换过去看到的行数', () => {
  fc.assert(
    fc.property(coordinators, attention, said, fc.option(projectId), (rows, waits, text, at) => {
      const place = { coordinatorId: null, projectId: at };
      const lists = [
        (tab: string) => coordinatorBar(rows, { text, tab, place }),
        (tab: string) => attentionBar(waits, { text, tab, sort: 'newest' as const, grouped: false }),
      ];
      for (const list of lists)
        for (const { key, found, total } of list(ALL).tabs) {
          expect(keys(list(key))).toHaveLength(found);
          expect(found).toBeLessThanOrEqual(total);
        }
    }),
    { seed: 122301 },
  );
});

it('从新到旧和从旧到新正好相反；分组不丢行也不重复，组里的顺序不变', () => {
  fc.assert(
    fc.property(attention, said, fc.constantFrom(ALL, 'question', 'flag', 'review'), (waits, text, tab) => {
      const of = (sort: 'newest' | 'oldest', grouped: boolean) => attentionBar(waits, { text, tab, sort, grouped });
      const newest = keys(of('newest', false));
      expect(new Set(newest).size).toBe(newest.length);
      expect(keys(of('oldest', false))).toEqual([...newest].reverse());
      for (const sort of ['newest', 'oldest'] as const) {
        const flat = keys(of(sort, false));
        const grouped = of(sort, true);
        expect(keys(grouped).toSorted()).toEqual(flat.toSorted());
        for (const { rows } of grouped.groups) {
          const inside = rows.map(({ key }) => key);
          expect(inside).toEqual(flat.filter((key) => inside.includes(key)));
        }
      }
    }),
    { seed: 122302 },
  );
});
