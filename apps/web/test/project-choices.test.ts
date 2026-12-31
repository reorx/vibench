import { expect, it } from 'vitest';
import { CHOICES_MAX, projectChoices } from '../src/lib/project-choices.ts';

const row = (name: string, lastActivityAt: string | null, parts: { path?: string; createdAt?: string } = {}) => ({
  id: `p-${name}`,
  name,
  path: `/Users/me/Code/${name}`,
  createdAt: '2026-11-01T00:00:00.000Z',
  lastActivityAt,
  ...parts,
});
const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}T00:00:00.000Z`;
/** As the Server sends them: used-1 the latest. */
const many = Array.from({ length: 14 }, (_, n) => row(`used-${n + 1}`, day(28 - n)));
const names = (projects: Parameters<typeof projectChoices>[0], text = '', chosen: string | null = null) =>
  projectChoices(projects, { text, chosen }).rows.map(({ name }) => name);

it('不打字时最多 10 个，照最近用过的先后，另外说一共有几个', () => {
  const { rows, total } = projectChoices(many, { text: '', chosen: null });
  expect(rows).toEqual(many.slice(0, CHOICES_MAX));
  expect(total).toBe(14);
});

it('已经选着的排第一，平时排不进前 10 的也在', () => {
  expect(names(many, '', 'p-used-13').slice(0, 3)).toEqual(['used-13', 'used-1', 'used-2']);
  expect(names(many, '  ', 'p-used-13')).toHaveLength(CHOICES_MAX);
});

it('刚添加、还没用过的按添加的时间排，不会沉到最后看不见；很早添加又没用过的排在最后', () => {
  const old = row('forgotten', null);
  const fresh = row('fresh', null, { createdAt: day(29) });
  const between = row('between', null, { createdAt: '2026-12-26T12:00:00.000Z' });
  expect(names([...many, old, between, fresh]).slice(0, 5)).toEqual(['fresh', 'used-1', 'used-2', 'between', 'used-3']);
  expect(names([...many.slice(0, 3), old])).toEqual(['used-1', 'used-2', 'used-3', 'forgotten']);
});

it('打字时在全部项目里找，名字或路径都算，不分大小写，几个词都要有', () => {
  expect(names(many, 'USED-14')).toEqual(['used-14']);
  const work = row('api', day(1), { path: '/Volumes/work/shop' });
  expect(names([...many, work], 'volumes shop')).toEqual(['api']);
  expect(names(many, 'nothing')).toEqual([]);
});

it('打字时名字以它开头的在前，然后是名字里有的，只有路径里有的在最后，已经选着的不提前', () => {
  const projects = [
    row('site', day(9), { path: '/Users/me/notes/site' }),
    row('my-notes', day(8)),
    row('notes-site', day(7)),
    row('Notes', day(6)),
  ];
  expect(names(projects, 'notes', 'p-site')).toEqual(['notes-site', 'Notes', 'my-notes', 'site']);
});

it('手机上不限个数', () => {
  expect(projectChoices(many, { text: '', chosen: null, max: Infinity }).rows).toHaveLength(14);
});
