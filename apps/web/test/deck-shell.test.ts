import { expect, it } from 'vitest';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import { paths } from '../src/app/paths.ts';
import { deckScope, statsFolded } from '../src/lib/deck-shell.ts';

const { projects } = deckExample();
const row = projects.rows[0]!;

it('主界面的地址：手机的首页另有一个', () => {
  expect(paths.coordinators()).toBe('/');
  expect(paths.newCoordinator()).toBe('/?new=1');
  expect(paths.deck('a/b')).toBe('/projects/a%2Fb');
  expect(paths.projectSettings('a/b')).toBe('/projects/a%2Fb/settings');
  expect(paths.phoneHome()).toBe('/deck');
});

it('项目统计确认目标和设备，目录单独失败、旧空目录或缺行均保留当前项目', () => {
  const project = { ...row, deviceId: 'device-from-scope' };
  for (const rows of [undefined, [], [{ ...row, id: 'other' }], [row]]) {
    expect(deckScope(rows, row.id, { directoryReady: false, project })).toEqual({ state: 'ready', project });
  }
  expect(deckScope([], row.id, { directoryReady: true, project })).toEqual({ state: 'ready', project });
});

it('统计 404 覆盖旧缓存，其他项目和全部页都不能沿用该范围确认', () => {
  expect(deckScope([row], row.id, { directoryReady: true, project: row, notFound: true })).toEqual({
    state: 'missing',
  });
  expect(deckScope([], 'other', { directoryReady: false, project: row })).toEqual({ state: 'unknown' });
  expect(deckScope([], null, { directoryReady: false, project: row })).toEqual({ state: 'unknown' });
  expect(deckScope([row], null, { directoryReady: true, project: row })).toEqual({ state: 'ready' });
});

it('目录未到不当空，没有项目与无效深链分开，空项目仍可工作', () => {
  const ready = { directoryReady: true };
  expect(deckScope(undefined, null, { directoryReady: false }).state).toBe('unknown');
  expect(deckScope(undefined, 'unknown', { directoryReady: false }).state).toBe('unknown');
  expect(deckScope([], null, ready).state).toBe('empty');
  expect(deckScope([], row.id, ready).state).toBe('missing');
  expect(deckScope([row], 'other', ready).state).toBe('missing');
  expect(deckScope([row], row.id, ready)).toEqual({ state: 'ready', project: row });
  expect(deckScope([row], null, ready).state).toBe('ready');
});

it('统计要么留够中间的列，要么收成一条', () => {
  expect(statsFolded(859)).toBe(true);
  expect(statsFolded(860)).toBe(false);
});
