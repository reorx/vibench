import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { DeckAttentionRow, DeckCoordinatorRow } from '../src/lib/api/types.ts';
import { deckOrigin } from '../src/lib/deck-work.ts';
import {
  caughtUp,
  coordinatorSections,
  type CoordinatorsView,
  drawnRows,
  ENDED,
  focusToken,
  heldSections,
  keepSidebarView,
  type KeptRows,
  listLink,
  type ListPlace,
  listTime,
  mayRelease,
  openWait,
  orderWaits,
  placeBeside,
  placedLayout,
  placedRows,
  readingAgain,
  readSidebarView,
  type Section,
  SIDEBAR_KEY,
  sideWidth,
  waitSections,
} from '../src/lib/sidebar-list.ts';

const at = (minute: number) => new Date(minute * 60_000).toISOString();
type Kind = 'waiting' | 'working' | 'idle';
type Row = Pick<DeckCoordinatorRow, 'id' | 'projectId' | 'projectName' | 'state' | 'createdAt' | 'endedAt' | 'phase'>;
const open = (id: string, project: string, kind: Kind, minute: number): Row => ({
  id,
  projectId: 'p-' + project,
  projectName: project,
  state: 'open',
  createdAt: at(minute),
  endedAt: null,
  phase: { kind, since: at(minute) },
});
const over = (id: string, project: string, minute: number): Row => ({
  ...open(id, project, 'idle', 0),
  state: 'ended',
  endedAt: at(minute),
  phase: null,
});
const layout = (pinned: string[] = [], projects: string[] = []) => ({
  pinned,
  projects: projects.map((name) => 'p-' + name),
});
const shown = (sections: readonly Section<{ id: string }>[]) =>
  sections.map(({ name, rows }) => [name, ...rows.map(({ id }) => id)].join(' '));

const mixed = [
  open('idle-new', 'web', 'idle', 50),
  open('work', 'web', 'working', 40),
  open('ask-old', 'web', 'waiting', 10),
  open('ask-new', 'web', 'waiting', 30),
  open('idle-old', 'web', 'idle', 5),
  open('notes', 'notes', 'working', 60),
  over('past', 'web', 20),
  over('just', 'notes', 55),
];

it('先看状态，再看进入这个状态的时间；换先后只在同一个状态里换', () => {
  const by = (order: 'new' | 'old') =>
    shown(coordinatorSections(mixed, layout([], ['web', 'notes']), { group: 'project', order }));
  expect(by('new')).toEqual(['web ask-new ask-old work idle-new idle-old', 'notes notes', '最近结束 just past']);
  expect(by('old')).toEqual(['web ask-old ask-new work idle-old idle-new', 'notes notes', '最近结束 just past']);
  expect(shown(coordinatorSections(mixed, layout(), { group: 'phase', order: 'new' }))).toEqual([
    '等你处理 ask-new ask-old',
    '正在工作 notes work',
    '空闲 idle-new idle-old',
    '最近结束 just past',
  ]);
});

it('固定的按自己的先后排在最上面，下面不再出现；已经结束的跳过，空的组不列', () => {
  const pinned = layout(['notes', 'past', 'gone', 'idle-old'], ['notes', 'web']);
  for (const group of ['project', 'phase'] as const)
    for (const order of ['new', 'old'] as const)
      expect(shown(coordinatorSections(mixed, pinned, { group, order }))[0]).toBe('固定 notes idle-old');
  expect(shown(coordinatorSections(mixed, pinned, { group: 'project', order: 'new' }))).toEqual([
    '固定 notes idle-old',
    'web ask-new ask-old work idle-new',
    '最近结束 just past',
  ]);
  expect(coordinatorSections([], pinned, { group: 'phase', order: 'new' })).toEqual([]);
});

it('先收到会话时，顺序里还没有的项目按首个会话的时间倒排在前', () => {
  const rows = [
    open('a', 'fresh', 'waiting', 9),
    open('b', 'web', 'idle', 1),
    open('c', 'notes', 'idle', 1),
    open('d', 'fresh', 'idle', 3),
    open('e', 'new', 'idle', 5),
  ];
  const sections = coordinatorSections(rows, layout([], ['notes', 'web']), { group: 'project', order: 'new' });
  expect(sections.map(({ name }) => name)).toEqual(['new', 'fresh', 'notes', 'web']);
});

const NAMES = ['web', 'notes', 'app', 'blog'];
const anyRow = fc.record({
  project: fc.constantFrom(...NAMES),
  kind: fc.constantFrom<Kind>('waiting', 'working', 'idle'),
  minute: fc.nat(6),
  ended: fc.boolean(),
});
const anyRows = fc
  .array(anyRow, { maxLength: 25 })
  .map((all) =>
    all.map(({ project, kind, minute, ended }, i) =>
      ended ? over('c' + i, project, minute) : open('c' + i, project, kind, minute),
    ),
  );
const anyLayout = fc.record({
  pinned: fc.uniqueArray(
    fc.nat(30).map((n) => 'c' + n),
    { maxLength: 8 },
  ),
  projects: fc.shuffledSubarray(NAMES.map((name) => 'p-' + name)),
});
const anyView = fc.record<Pick<CoordinatorsView, 'group' | 'order'>>({
  group: fc.constantFrom('project', 'phase'),
  order: fc.constantFrom('new', 'old'),
});
const RANK: Kind[] = ['waiting', 'working', 'idle'];

it('任意列表：每个开着的正好出现一次，组里先状态后时间，固定的先后就是存下来的先后', () => {
  fc.assert(
    fc.property(anyRows, anyLayout, anyView, (rows, placed, view) => {
      const sections = coordinatorSections(rows, placed, view);
      const listed = sections.flatMap((section) => section.rows.map((row) => row.id));
      expect(listed.toSorted()).toEqual(rows.map((row) => row.id).toSorted());
      const isOpen = new Set(rows.filter((row) => row.state === 'open').map((row) => row.id));
      expect(sections.find(({ key }) => key === 'pinned')?.rows.map((row) => row.id) ?? []).toEqual(
        placed.pinned.filter((id) => isOpen.has(id)),
      );
      for (const { key, rows: own } of sections) {
        if (key === 'pinned' || key === ENDED) continue;
        for (const [i, row] of own.entries()) {
          const before = own[i - 1];
          if (!before) continue;
          const ranks = [RANK.indexOf(before.phase!.kind), RANK.indexOf(row.phase!.kind)] as const;
          expect(ranks[0]).toBeLessThanOrEqual(ranks[1]);
          const times = [before.phase!.since, row.phase!.since];
          if (ranks[0] === ranks[1])
            expect(times).toEqual(view.order === 'old' ? times.toSorted() : times.toSorted().reverse());
        }
      }
    }),
    { seed: 20261229 },
  );
});

it('任意列表：别的项目怎么变，这个项目里的先后和项目之间的先后都不变', () => {
  fc.assert(
    fc.property(anyRows, anyRows, anyLayout, fc.constantFrom('new', 'old'), (one, other, placed, order) => {
      const own = one.filter((row) => row.projectName === 'web');
      const changed = [
        ...own,
        ...other.filter((row) => row.projectName !== 'web').map((row) => ({ ...row, id: 'x' + row.id })),
      ];
      const of = (rows: Row[]) =>
        coordinatorSections(rows, placed, { group: 'project', order: order as 'new' | 'old' });
      const web = (rows: Row[]) => of(rows).find(({ name }) => name === 'web')?.rows ?? [];
      expect(web(changed)).toEqual(web(one));
      const place = (rows: Row[]) =>
        of(rows).flatMap(({ projectId }) => (projectId && placed.projects.includes(projectId) ? [projectId] : []));
      for (const rows of [one, changed])
        expect(place(rows)).toEqual(placed.projects.filter((id) => place(rows).includes(id)));
      const projects = of(one).flatMap(({ projectId }) => projectId ?? []);
      expect(projects.slice(projects.length - place(one).length)).toEqual(place(one));
    }),
    { seed: 20261229 },
  );
});

it('鼠标在列表上时，有哪些行、在哪一组、谁在上面都不变，行里的内容照常更新', () => {
  const before = [open('a', 'web', 'idle', 1), open('b', 'web', 'idle', 0)];
  const now = [open('c', 'web', 'waiting', 9), open('b', 'web', 'working', 8)];
  const sections = (rows: Row[]) => coordinatorSections(rows, layout(), { group: 'phase', order: 'new' });
  const held = heldSections(sections(before), sections(now), now, (row) => row.id);
  expect(shown(held)).toEqual(['空闲 a b']);
  // One that is gone keeps what it said; the other says what is so now.
  expect(held[0]!.rows.map((row) => row.phase?.kind)).toEqual(['idle', 'working']);
  expect(shown(heldSections(null, sections(now), now, (row) => row.id))).toEqual(['等你处理 c', '正在工作 b']);
});

it('刚刚结束的最后一行留在原来相邻的组前面，别的项目首次出现仍在最上', () => {
  const kept: KeptRows = {
    projects: ['p-web', 'p-notes'],
    rows: { a: { phase: null, state: null } },
    at: 0,
  };
  const rows = [over('a', 'web', 5), open('b', 'notes', 'idle', 1), open('c', 'new', 'idle', 6)];
  const current = layout([], ['new', 'notes', 'web']);
  expect(placedLayout(rows, current, kept).projects).toEqual(['p-new', 'p-web', 'p-notes']);
  const reopened = [open('a', 'web', 'idle', 8), ...rows.slice(1)];
  const next = layout([], ['web', 'new', 'notes']);
  expect(placedLayout(reopened, next, kept)).toBe(next);
});

it('在列表里结束的留在原处变成已结束，读到以后按读到的画，松开才收进最近结束', () => {
  const rows = [open('a', 'web', 'waiting', 1), open('b', 'web', 'idle', 0)];
  const kept: KeptRows = { rows: { a: { phase: rows[0]!.phase, state: 'ended' } }, at: 0 };
  const list = (read: Row[], held: KeptRows | null) =>
    coordinatorSections(placedRows(read, held), layout(), { group: 'project', order: 'new' });
  expect(shown(list(rows, kept))).toEqual(['web a b']);
  expect(drawnRows(rows, kept).map((row) => row.state)).toEqual(['ended', 'open']);
  const read = [over('a', 'web', 5), rows[1]!];
  expect(shown(list(read, kept))).toEqual(['web a b']);
  expect(caughtUp(kept, rows)).toBe(kept);
  const after = caughtUp(kept, read);
  expect(after.rows.a!.state).toBeNull();
  expect(caughtUp(after, read)).toBe(after);
  // Opened again on another page: drawn as it is, still in its place.
  expect(drawnRows(rows, after)).toEqual(rows);
  // Gone from what is read: nothing more to wait for.
  expect(caughtUp(kept, [rows[1]!]).rows.a!.state).toBeNull();
  expect(shown(list(read, null))).toEqual(['web b', '最近结束 a']);

  const free = { now: 3000, inside: false, busy: false };
  expect(mayRelease(after, free)).toBe(true);
  for (const not of [{ now: 2999 }, { inside: true }, { busy: true }])
    expect(mayRelease(after, { ...free, ...not })).toBe(false);
  expect(mayRelease(kept, free)).toBe(false);
});

it('行尾的时间：今天写几点，然后昨天、周几，满一周写日期', () => {
  const now = new Date(2026, 11, 29, 9, 30); // A Tuesday.
  const said = (...of: [number, number, number, number?, number?]) => listTime(new Date(...of).toISOString(), now);
  expect(said(2026, 11, 29, 0, 5)).toBe('00:05');
  // The host's clock can be a little ahead.
  expect(said(2026, 11, 30, 0, 1)).toBe('00:01');
  expect(said(2026, 11, 28, 23, 59)).toBe('昨天');
  expect(said(2026, 11, 27)).toBe('周日');
  expect(said(2026, 11, 23, 23, 59)).toBe('周三');
  expect(said(2026, 11, 22, 23, 59)).toBe('12/22');
  expect(said(2025, 0, 3)).toBe('1/3');
});

it('拖到一行的上面或下面；没有目标的放在最前，没动的还是原来那份', () => {
  const list = ['a', 'b', 'c'];
  expect(placeBeside(list, 'c', { id: 'a', after: false })).toEqual(['c', 'a', 'b']);
  expect(placeBeside(list, 'a', { id: 'c', after: true })).toEqual(['b', 'c', 'a']);
  expect(placeBeside(list, 'x', { id: 'b', after: true })).toEqual(['a', 'b', 'x', 'c']);
  expect(placeBeside(list, 'x', null)).toEqual(['x', 'a', 'b', 'c']);
  expect(placeBeside(list, 'a', { id: 'b', after: false })).toBe(list);
  expect(placeBeside(list, 'a', { id: 'a', after: true })).toBe(list);
  const lists = fc.uniqueArray(fc.nat(9).map(String), { maxLength: 8 });
  fc.assert(
    fc.property(lists, fc.nat(9).map(String), fc.nat(9).map(String), fc.boolean(), (before, id, target, after) => {
      const next = placeBeside(before, id, { id: target, after });
      expect(next.filter((each) => each !== id)).toEqual(before.filter((each) => each !== id));
      if (id !== target) expect(next.filter((each) => each === id)).toEqual([id]);
      if (id !== target && before.includes(target))
        expect(next.indexOf(id) - next.indexOf(target)).toBe(after ? 1 : -1);
    }),
    { seed: 20261229 },
  );
});

/** A Flag of a Coordinator, whose number tells it from the others. */
const wait = (n: number, id: string, project = 'web', title: string | null = id): DeckAttentionRow => ({
  kind: 'flag',
  n,
  title: 'F' + n,
  impact: '',
  since: at(n),
  coordinatorId: id,
  coordinatorTitle: title,
  noticeMute: null,
  router: { state: 'idle' } as DeckAttentionRow['router'],
  projectId: 'p-' + project,
  projectName: project,
});
const numbers = (rows: readonly DeckAttentionRow[]) => rows.map((row) => row.kind === 'flag' && row.n);

it('待处理按 Coordinator 分组，组的先后跟着组里最上面那件；换先后时一起换', () => {
  // As the Server gives them, the longest wait first.
  const rows = [wait(1, 'a'), wait(2, 'b', 'notes'), wait(3, 'c', 'web', null), wait(4, 'a'), wait(5, 'b', 'notes')];
  const by = (order: 'old' | 'new') => waitSections(rows, order).map(({ name, rows }) => [name, ...numbers(rows)]);
  expect(by('old')).toEqual([
    ['a', 1, 4],
    ['b', 2, 5],
    ['新的 Coordinator', 3],
  ]);
  expect(by('new')).toEqual([
    ['b', 5, 2],
    ['a', 4, 1],
    ['新的 Coordinator', 3],
  ]);
  fc.assert(
    fc.property(fc.array(fc.nat(5), { maxLength: 30 }), fc.constantFrom('old', 'new'), (of, order) => {
      const all = of.map((id, n) => wait(n, 'c' + id));
      const plain = orderWaits(all, order as 'old' | 'new');
      const groups = waitSections(all, order as 'old' | 'new');
      expect(numbers(groups.flatMap((group) => group.rows)).toSorted()).toEqual(numbers(all).toSorted());
      for (const group of groups) expect(group.rows).toEqual(plain.filter((row) => row.coordinatorId === group.key));
      const first = groups.map((group) => plain.indexOf(group.rows[0]!));
      expect(first).toEqual(first.toSorted((a, b) => a - b));
    }),
    { seed: 20261229 },
  );
});

it('静音是 Coordinator 的：每个组带着它自己的', () => {
  const noticeMute = { until: null, since: at(0) };
  const rows = [{ ...wait(1, 'a'), noticeMute }, wait(2, 'b'), { ...wait(3, 'a'), noticeMute }];
  expect(waitSections(rows, 'old').map((group) => [group.key, group.noticeMute])).toEqual([
    ['a', noticeMute],
    ['b', null],
  ]);
});

it('亮着的是地址指着的那件；没指着或已经处理了，是这个 Coordinator 最早的一件', () => {
  const { coordinatorId: _id, kind: _kind, ...of } = wait(1, 'a');
  const rows = [
    { ...of, coordinatorId: 'a', kind: 'router', since: at(1) },
    {
      ...of,
      coordinatorId: 'a',
      kind: 'question',
      n: 4,
      firstN: 4,
      lastN: 6,
      askedEntry: 9,
      question: '？',
      since: at(2),
    },
    { ...of, coordinatorId: 'a', kind: 'review', entry: 12, artifacts: [{ id: 'A3-2', title: '' }], since: at(3) },
    wait(7, 'a'),
    wait(8, 'b'),
  ] as unknown as DeckAttentionRow[];
  const lit = (id: string | undefined, search: string) =>
    rows.indexOf(openWait(rows, id, new URLSearchParams(search))!);
  expect(lit('a', 'focus=router')).toBe(0);
  expect(lit('a', 'question=5')).toBe(1);
  expect(lit('a', 'artifact=A3-2')).toBe(2);
  expect(lit('a', 'request=12')).toBe(2);
  expect(lit('a', 'flag=7')).toBe(3);
  // Another version of the same file.
  expect(lit('a', 'artifact=A3-1')).toBe(2);
  for (const other of ['', 'flag=8', 'question=7', 'artifact=A30-2', 'worker=x']) expect(lit('a', other)).toBe(0);
  // The file being looked at, which the address does not name; one that does not wait changes nothing.
  const looking = (search: string, file: string) =>
    rows.indexOf(openWait(rows, 'a', new URLSearchParams(search), file)!);
  expect(looking('flag=7', 'A3-2')).toBe(2);
  expect(looking('flag=7', 'A9-1')).toBe(3);
  expect(lit('b', '')).toBe(4);
  expect(lit('c', '')).toBe(-1);
  expect(lit(undefined, '')).toBe(-1);
});

const pageWith = (held: Record<string, string> = {}) => ({
  held,
  localStorage: {
    getItem: (key: string) => held[key] ?? null,
    setItem: (key: string, value: string) => void (held[key] = value),
  },
});
const blocked = {
  get localStorage(): Storage {
    throw new DOMException('denied', 'SecurityError');
  },
};

it('标签、宽度、分组、排序记在这个浏览器；没存过、存坏了、存储不可用都用默认的', () => {
  const usual = {
    tab: 'coordinators',
    width: 276,
    coordinators: { group: 'project', order: 'new', folded: [ENDED] },
    waits: { group: true, order: 'old' },
  };
  expect(readSidebarView(pageWith())).toEqual(usual);
  const page = pageWith();
  const mine = {
    tab: 'waits',
    width: 320,
    coordinators: { group: 'phase', order: 'old', folded: [] },
    waits: { group: false, order: 'new' },
  } as const;
  keepSidebarView(page, mine);
  expect(readSidebarView(pageWith(page.held))).toEqual(mine);
  const bad = '{"tab":1,"width":"9","coordinators":{"group":true,"order":"up","folded":"x"},"waits":[]}';
  for (const each of ['', '{', '1', 'null', '[]', '"new"', bad])
    expect(readSidebarView(pageWith({ [SIDEBAR_KEY]: each }))).toEqual(usual);
  expect(readSidebarView(blocked)).toEqual(usual);
  expect(() => keepSidebarView(blocked, mine)).not.toThrow();
  expect([100, 256.4, 300, 999].map(sideWidth)).toEqual([256, 256, 300, 400]);
});

const search = (text: string) => new URLSearchParams(text);
const place = (parts: Partial<ListPlace> = {}): ListPlace => ({
  id: 'a',
  search: search(''),
  state: null,
  key: 'k1',
  projectId: 'p-a',
  ...parts,
});

it('连着换几个 Coordinator，来处一直是最初的那个', () => {
  for (const [state, origin] of [
    [{ deck: { projectId: null } }, null],
    [{ deck: { projectId: 'source' } }, 'source'],
    [null, 'p-a'],
  ] as const) {
    const first = listLink('b', undefined, place({ state }));
    expect(first).toMatchObject({ to: '/coordinators/b', replace: false });
    const second = listLink('c', undefined, place({ id: 'b', projectId: 'p-b', state: first.state, key: 'k2' }));
    expect(deckOrigin(second.state, 'p-c')).toBe(origin);
  }
});

it('还不知道当前在哪个项目时不编一个来处，下一页用自己的项目', () => {
  const { state } = listLink('b', undefined, place({ projectId: undefined }));
  expect(deckOrigin(state, 'p-b')).toBe('p-b');
});

it('点别的 Coordinator 的事换过去并定位', () => {
  const from = place({ search: search('worker=x&question=1') });
  expect(listLink('b/1', { kind: 'question', n: 2 }, from).to).toBe('/coordinators/b%2F1?question=2');
  expect(listLink('b', { kind: 'router' }, from).to).toBe('/coordinators/b?focus=router');
});

it('点当前这个自己的事只换定位，打开着的 Worker 留着，不多一条历史记录', () => {
  const from = place({ search: search('worker=x&workerSession=2&task=3&question=1') });
  expect(listLink('a', { kind: 'flag', n: 2 }, from)).toMatchObject({
    to: '/coordinators/a?worker=x&workerSession=2&flag=2',
    replace: true,
  });
  expect(listLink('a', { kind: 'router' }, from).to).toBe('/coordinators/a?worker=x&workerSession=2&focus=router');
  // A file open by the address gives way to what is asked for now.
  const viewing = place({ search: search('artifact=A1-1&file=x.png') });
  expect(listLink('a', { kind: 'flag', n: 2 }, viewing).to).toBe('/coordinators/a?flag=2');
});

it('再点一次同一件事，定位的记号也不同；别处来的没有记号', () => {
  const ask = (key: string, state: unknown) =>
    listLink('a', { kind: 'question', n: 2 }, place({ key, state, search: search('question=2') }));
  const once = ask('k1', null);
  const again = ask('k2', once.state);
  expect(again.to).toBe(once.to);
  expect(focusToken(again.state)).not.toBe(focusToken(once.state));
  for (const state of [null, {}, { deck: { projectId: null } }, { focus: 3 }])
    expect(focusToken(state)).toBeUndefined();
});

it('切回来以后列表还是离开前的、正在读，才算正在获取', () => {
  const back = { dataUpdatedAt: 900, isFetching: true, quietFrom: 1000, level: 'none', updating: false } as const;
  expect(readingAgain(back)).toBe(true);
  const not = {
    回来以后读到的: { dataUpdatedAt: 1200 },
    没有离开过: { quietFrom: 0 },
    一份都没读到过: { dataUpdatedAt: 0 },
    没在读: { isFetching: false },
    黄线在: { level: 'caution' },
    红线在: { level: 'danger' },
    正在更新: { updating: true },
  } as const;
  for (const [name, change] of Object.entries(not)) expect(readingAgain({ ...back, ...change }), name).toBe(false);
});
