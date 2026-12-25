import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  type CoordinatorView,
  DECK_COORDINATORS_KEY,
  keepCoordinatorView,
  orderCoordinators,
  projectGroups,
  readCoordinatorView,
} from '../src/lib/deck-coordinators.ts';
import { coordinatorLists } from '../src/lib/deck-work.ts';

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

const row = (id: string, projectName: string, projectId = 'p-' + projectName) => ({
  id,
  projectId,
  projectName,
  state: 'open' as const,
});
type Row = ReturnType<typeof row>;
type Order = CoordinatorView['order'];
const shown = (rows: readonly Row[], order: Order) =>
  projectGroups(rows, order).map((group) => [group.name, ...group.rows.map((each) => each.id)].join(' '));

it('组跟着各组最上面那一个：最近活动的在上，换过来是最久没动的在上，组和组里一起换', () => {
  // As the Server gives them, the latest activity first.
  const rows = [row('a', 'vibench'), row('b', 'notes'), row('c', 'vibench'), row('d', 'travel'), row('e', 'notes')];
  expect(shown(rows, 'new')).toEqual(['vibench a c', 'notes b e', 'travel d']);
  expect(shown(rows, 'old')).toEqual(['notes e b', 'travel d', 'vibench c a']);
  expect(orderCoordinators(rows, 'old').map((each) => each.id)).toEqual(['e', 'd', 'c', 'b', 'a']);
  expect(rows.map((each) => each.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
});

it('同名的两个 Project 各成一组', () => {
  const rows = [row('a', 'blog', 'p1'), row('b', 'blog', 'p2'), row('c', 'blog', 'p1')];
  expect(projectGroups(rows, 'new').map((group) => [group.id, group.rows.length])).toEqual([
    ['p1', 2],
    ['p2', 1],
  ]);
});

const projects = fc.uniqueArray(
  // Few names, so that two projects often share one.
  fc.record({ id: fc.uuid(), name: fc.constantFrom('vibench', '笔记', 'app 2', 'app 10', '') }),
  { minLength: 1, maxLength: 4, selector: (each) => each.id },
);
const lists = projects.chain((all) =>
  fc
    .array(fc.nat(3), { maxLength: 24 })
    .map((places) => places.map((at, n) => row('c' + n, all[at % all.length]!.name, all[at % all.length]!.id))),
);
const orders = fc.constantFrom<Order>('new', 'old');
const ids = (rows: readonly { id: string }[]) => rows.map((each) => each.id);

it('任意列表：每个恰好出现一次，组的先后和各组第一行在不分组时一致，组里的先后也一致', () => {
  fc.assert(
    fc.property(lists, orders, (rows, order) => {
      const plain = orderCoordinators(rows, order);
      expect(ids(plain)).toEqual(order === 'new' ? ids(rows) : ids(rows).toReversed());
      const groups = projectGroups(rows, order);
      expect(groups.flatMap((group) => ids(group.rows)).toSorted()).toEqual(ids(rows).toSorted());
      expect(new Set(groups.map((group) => group.id)).size).toBe(groups.length);
      for (const group of groups) {
        expect(group.rows).toEqual(plain.filter((each) => each.projectId === group.id));
        expect(group.name).toBe(group.rows[0]!.projectName);
      }
      const first = groups.map((group) => plain.indexOf(group.rows[0]!));
      expect(first).toEqual(first.toSorted((a, b) => a - b));
    }),
  );
});

it('在列表里结束了几个、还没收走时：别的行和组都在原处，读到的次序变了也一样', () => {
  fc.assert(
    fc.property(lists, orders, fc.func(fc.boolean()), fc.func(fc.nat()), (rows, order, ends, moves) => {
      const ended = rows.filter((each) => ends(each.id));
      const kept = { order: ids(rows), state: Object.fromEntries(ended.map((each) => [each.id, null])), at: 0 };
      // The Server puts the ended ones last, and an activity moves any of them.
      const read = rows
        .map((each) => ({ ...each, state: ended.includes(each) ? ('ended' as const) : each.state }))
        .toSorted((a, b) => moves(a.id) - moves(b.id));
      const places = (list: readonly (Pick<Row, 'id' | 'projectId' | 'projectName'> & { state: string })[]) =>
        projectGroups(list, order).map((group) => [group.id, ...ids(group.rows)]);
      expect(places(coordinatorLists(read, kept).open)).toEqual(places(rows));
    }),
  );
});

it('选择记在这个浏览器里；没存过、存的值坏了、缺字段、存储不可用，都是不分组、最近活动的在上、没有收起的', () => {
  const usual: CoordinatorView = { group: false, order: 'new', folded: [] };
  const page = pageWith();
  expect(readCoordinatorView(page)).toEqual(usual);
  const chosen: CoordinatorView = { group: true, order: 'old', folded: ['p1', 'p2'] };
  keepCoordinatorView(page, chosen);
  expect(JSON.parse(page.held[DECK_COORDINATORS_KEY]!)).toEqual(chosen);
  expect(readCoordinatorView(pageWith(page.held))).toEqual(chosen);

  const read = (held: string) => readCoordinatorView(pageWith({ [DECK_COORDINATORS_KEY]: held }));
  for (const bad of ['', '{', '1', 'null', '[]', '"old"', '{"group":"true","order":"oldest","folded":"p1"}'])
    expect(read(bad)).toEqual(usual);
  expect(read('{"group":true}')).toEqual({ ...usual, group: true });
  expect(read('{"order":"old"}')).toEqual({ ...usual, order: 'old' });
  expect(read('{"folded":["p1",2,null,{"id":"p3"},"p2"]}')).toEqual({ ...usual, folded: ['p1', 'p2'] });
  expect(readCoordinatorView(blocked)).toEqual(usual);
  expect(() => keepCoordinatorView(blocked, chosen)).not.toThrow();
});
