import { fc } from '../../../packages/connection/test/support/property.ts';
import { expect, it } from 'vitest';
import {
  keepVisits,
  keptSearch,
  noteVisit,
  opensOver,
  readVisits,
  RECENT_KEY,
  recentRows,
  type Visit,
} from '../src/lib/recent-coordinators.ts';

const row = (id: string, state: 'open' | 'ended' = 'open') => ({ id, state });
const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id).join('');
const seen = (order: string): Visit[] => [...order].map((id) => ({ id, search: '' }));

it('看过的挪到最前，同一个只留一条，最多 20 个', () => {
  let visits = noteVisit(noteVisit([], 'a', ''), 'b', '');
  visits = noteVisit(visits, 'a', '?worker=dev');
  expect(visits).toEqual([
    { id: 'a', search: 'worker=dev' },
    { id: 'b', search: '' },
  ]);
  for (let n = 0; n < 30; n++) visits = noteVisit(visits, `c-${n}`, '');
  expect(visits).toHaveLength(20);
  expect(visits[0]!.id).toBe('c-29');
});

it('地址里只留打开着的文件、Issue 和 Worker，去看一眼的 Question、Flag、Task 不留', () => {
  expect(keptSearch('?question=3&artifact=A3-2&file=plan%2Findex.md&flag=2&worker=dev&workerSession=2')).toBe(
    'artifact=A3-2&file=plan%2Findex.md&worker=dev&workerSession=2',
  );
  expect(keptSearch('?focus=router&reply=9&task=4')).toBe('');
  expect(['artifact=A3-2', 'request=12', 'issue=4'].map(opensOver)).toEqual([true, true, true]);
  expect(['', 'worker=dev'].map(opensOver)).toEqual([false, false]);
});

it('读不出来、形状不对，当作没看过；浏览器不让存也不报错', () => {
  const page = (kept: string | null) => ({ localStorage: { getItem: () => kept, setItem: () => {} } });
  for (const kept of [null, '', '{', 'null', '{"id":"a"}', '[1,null,{"id":2,"search":""}]'])
    expect(readVisits(page(kept))).toEqual([]);
  let kept = '';
  keepVisits({ localStorage: { getItem: () => null, setItem: (key, value) => void (kept = key + value) } }, seen('ab'));
  expect(kept).toBe(RECENT_KEY + JSON.stringify(seen('ab')));
  const forbidden = {
    get localStorage(): Storage {
      throw new Error('denied');
    },
  };
  expect(readVisits(forbidden)).toEqual([]);
  expect(() => keepVisits(forbidden, [])).not.toThrow();
});

it('当前的在最前，接着是看过的 5 个，不够用最近说过话的补满', () => {
  const rows = [...'abcdefgh'].map((id) => row(id));
  expect(ids(recentRows(seen('cagfhbd'), rows, row('c')))).toBe('cagfhb');
  expect(ids(recentRows(seen('cg'), rows, row('c')))).toBe('cgabde');
  expect(ids(recentRows([], rows, null))).toBe('abcde');
});

it('已经结束的、列表里没有的不列；当前这个结束了仍在第一行', () => {
  const rows = [row('a'), row('b', 'ended'), row('c', 'ended')];
  expect(ids(recentRows(seen('bxa'), rows, null))).toBe('a');
  expect(ids(recentRows(seen('cba'), rows, row('c', 'ended')))).toBe('ca');
});

it('随便怎么看，没有重复的，当前总在最前，最多 6 行，看过的先后不乱', () => {
  const id = fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz');
  fc.assert(
    fc.property(
      fc.array(id, { maxLength: 60 }),
      fc.uniqueArray(fc.record({ id, state: fc.constantFrom('open' as const, 'ended' as const) }), {
        selector: (each) => each.id,
      }),
      fc.option(id),
      (looked, rows, here) => {
        const visits = looked.reduce((held, each) => noteVisit(held, each, ''), [] as Visit[]);
        const current = here === null ? null : (rows.find((each) => each.id === here) ?? row(here, 'ended'));
        const listed = recentRows(visits, rows, current);
        expect(new Set(listed.map((each) => each.id)).size).toBe(listed.length);
        expect(listed.length).toBeLessThanOrEqual(current ? 6 : 5);
        if (current) expect(listed[0]).toBe(current);
        const others = current ? listed.slice(1) : listed;
        expect(others.every((each) => each.state === 'open')).toBe(true);
        // Those looked at, the last first, and only then the others in the order of the list.
        const place = (each: { id: string }) => {
          const at = looked.lastIndexOf(each.id);
          return visits.some((visit) => visit.id === each.id) ? looked.length - at : 100 + rows.indexOf(each as never);
        };
        const places = others.map(place);
        expect(places).toEqual([...places].sort((a, b) => a - b));
      },
    ),
  );
});
