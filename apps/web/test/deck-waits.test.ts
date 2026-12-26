import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { DeckAttentionRow } from '../src/lib/api/types.ts';
import { DECK_WAITS_KEY, keepWaitView, orderWaits, readWaitView, waitGroups } from '../src/lib/deck-waits.ts';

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

type Of = { id: string; title?: string | null; project?: string; projectId?: string };
/** A Flag of a Coordinator, whose number tells it from the others. */
const wait = (n: number, { id, title = id, project = 'vibench', projectId = 'p-' + project }: Of): DeckAttentionRow => ({
  kind: 'flag',
  n,
  title: 'F' + n,
  impact: '',
  since: new Date(n * 60_000).toISOString(),
  coordinatorId: id,
  coordinatorTitle: title,
  noticeMute: null,
  router: { state: 'idle' } as DeckAttentionRow['router'],
  projectId,
  projectName: project,
});
const numbers = (rows: readonly DeckAttentionRow[]) => rows.map((row) => row.kind === 'flag' && row.n);
const shown = (rows: readonly DeckAttentionRow[], order: 'old' | 'new') =>
  waitGroups(rows, order).map((group) => [group.title, group.projectName, ...numbers(group.rows)]);

it('静音是 Coordinator 的：每个组带着它自己的', () => {
  const noticeMute = { until: null, since: new Date(0).toISOString() };
  const rows = [{ ...wait(1, { id: 'a' }), noticeMute }, wait(2, { id: 'b' }), { ...wait(3, { id: 'a' }), noticeMute }];
  expect(waitGroups(rows, 'old').map((group) => [group.id, group.noticeMute])).toEqual([
    ['a', noticeMute],
    ['b', null],
  ]);
});

it('先按 Project 的名字，同一个 Project 里看各组最上面那件；换先后时 Project 的次序不变', () => {
  const search = { id: 'search' };
  const release = { id: 'release' };
  const push = { id: 'push', project: 'mobile-app' };
  // As the Server gives them, the longest wait first.
  const rows = [wait(1, release), wait(2, search), wait(3, push), wait(4, release), wait(5, search), wait(6, push)];
  expect(shown(rows, 'old')).toEqual([
    ['push', 'mobile-app', 3, 6],
    ['release', 'vibench', 1, 4],
    ['search', 'vibench', 2, 5],
  ]);
  expect(shown(rows, 'new')).toEqual([
    ['push', 'mobile-app', 6, 3],
    ['search', 'vibench', 5, 2],
    ['release', 'vibench', 4, 1],
  ]);
  expect(numbers(orderWaits(rows, 'new'))).toEqual([6, 5, 4, 3, 2, 1]);
  expect(numbers(rows)).toEqual([1, 2, 3, 4, 5, 6]);
});

it('没有名字的、同名的 Coordinator 各成一组；名字里的数字按大小排，同名的 Project 不混在一起', () => {
  const rows = [
    wait(1, { id: 'a', title: null, project: 'app 10' }),
    wait(2, { id: 'b', title: null, project: 'app 10' }),
    wait(3, { id: 'c', title: '同名', project: 'app 9', projectId: 'p2' }),
    wait(4, { id: 'd', title: '同名', project: 'app 9', projectId: 'p1' }),
    wait(5, { id: 'e', title: '另一个', project: 'app 9', projectId: 'p2' }),
  ];
  expect(shown(rows, 'old')).toEqual([
    ['同名', 'app 9', 4],
    ['同名', 'app 9', 3],
    ['另一个', 'app 9', 5],
    ['新的 Coordinator', 'app 10', 1],
    ['新的 Coordinator', 'app 10', 2],
  ]);
});

const projects = fc.uniqueArray(
  // Few names, so that two projects often share one.
  fc.record({ projectId: fc.uuid(), project: fc.constantFrom('vibench', '笔记', 'app 2', 'app 10', '') }),
  { minLength: 1, maxLength: 4, selector: (each) => each.projectId },
);
const lists = projects.chain((all) =>
  fc
    .array(fc.record({ of: fc.nat(7) }), { maxLength: 30 })
    // A Coordinator stays in its project.
    .map((waits) => waits.map(({ of }, at) => wait(at, { id: 'c' + of, ...all[of % all.length]! }))),
);

it('任意列表：每件事恰好出现一次，Project 的组挨着且次序与先后无关，每组里的先后和不分组时一致', () => {
  fc.assert(
    fc.property(lists, (rows) => {
      const runs = (['old', 'new'] as const).map((order) => {
        const groups = waitGroups(rows, order);
        const plain = orderWaits(rows, order);
        expect(numbers(groups.flatMap((group) => group.rows)).sort()).toEqual(numbers(rows).sort());
        expect(new Set(groups.map((group) => group.id)).size).toBe(groups.length);
        for (const group of groups)
          expect(group.rows).toEqual(plain.filter((row) => row.coordinatorId === group.id));
        const run = groups.map((group) => group.projectId).filter((id, at, all) => id !== all[at - 1]);
        expect(new Set(run).size).toBe(run.length);
        // Inside a project the groups stand as their first rows do.
        for (const project of run) {
          const first = groups.filter((group) => group.projectId === project).map((group) => plain.indexOf(group.rows[0]!));
          expect(first).toEqual(first.toSorted((a, b) => a - b));
        }
        return run;
      });
      expect(runs[1]).toEqual(runs[0]);
    }),
    { seed: 20261223 },
  );
});

it('选择记在这个浏览器里；没存过、存的值坏了、缺字段、存储不可用，都是不分组、从旧到新', () => {
  const page = pageWith();
  const usual = { group: false, order: 'old' };
  expect(readWaitView(page)).toEqual(usual);
  keepWaitView(page, { group: true, order: 'new' });
  expect(JSON.parse(page.held[DECK_WAITS_KEY]!)).toEqual({ group: true, order: 'new' });
  expect(readWaitView(pageWith(page.held))).toEqual({ group: true, order: 'new' });
  for (const bad of ['', '{', '1', 'null', '[]', '"new"', '{"group":"true","order":"newest"}'])
    expect(readWaitView(pageWith({ [DECK_WAITS_KEY]: bad }))).toEqual(usual);
  expect(readWaitView(pageWith({ [DECK_WAITS_KEY]: '{"group":true}' }))).toEqual({ group: true, order: 'old' });
  expect(readWaitView(pageWith({ [DECK_WAITS_KEY]: '{"order":"new"}' }))).toEqual({ group: false, order: 'new' });
  expect(readWaitView(blocked)).toEqual(usual);
  expect(() => keepWaitView(blocked, { group: true, order: 'new' })).not.toThrow();
});
