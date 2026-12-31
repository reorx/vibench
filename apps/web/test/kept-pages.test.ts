import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { asLeft, showPage } from '../src/lib/kept-pages.ts';

const page = (id: string, search = '') => ({ id, gen: 0, at: { location: { search } } });

it('只在回到离开时的地方时复用，去指定位置重开', () => {
  expect(asLeft('?worker=x&issue=1&flag=2', '?issue=1&worker=x')).toBe(true);
  expect(asLeft('?worker=x', '?worker=x&workerSession=2')).toBe(false);
  expect(asLeft('?artifact=A1-1&file=x', '?artifact=A1-1')).toBe(false);
  for (const key of ['question', 'flag', 'task', 'focus', 'entry', 'reply'])
    expect(asLeft('', '?' + key + '=1')).toBe(false);
  const pages = [page('a'), page('b'), page('c')];
  const back = showPage(pages, page('b'), 2);
  expect(back).toEqual([page('b'), page('a')]);
  expect(showPage(back, page('a', '?task=1'), 2)[0]?.gen).toBe(1);
});

it('任意访问次序只留最近看过的几个，当前的一定在最前面', () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 14 }), { minLength: 1, maxLength: 80 }),
      fc.integer({ min: 1, max: 6 }),
      (ids, limit) => {
        let pages: ReturnType<typeof page>[] = [];
        const seen: string[] = [];
        for (const id of ids.map(String)) {
          seen.unshift(id);
          pages = showPage(pages, page(id), limit);
          expect(pages.map((p) => p.id)).toEqual([...new Set(seen)].slice(0, limit));
        }
      },
    ),
    { seed: 20261230 },
  );
});
