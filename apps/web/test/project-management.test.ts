import { describe, expect, it } from 'vitest';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import { paths } from '../src/app/paths.ts';
import { ApiError, OutcomeUnknownError } from '../src/lib/api/client.ts';
import type { DeletedProject, ManagedProject, ProjectDetailsResponse } from '../src/lib/api/types.ts';
import {
  coordinatorCounts,
  countWords,
  deletedFacts,
  deleteQuestion,
  inOrder,
  matchesProject,
  moveBlock,
  projectFacts,
  projectFailure,
  projectPlace,
  shortPath,
} from '../src/lib/project-management.ts';

const now = new Date('2026-12-25T12:00:00+08:00');
const row: ManagedProject = {
  ...deckExample().projects.rows[0]!,
  id: 'p1',
  name: 'blog',
  deviceId: 'atlas',
  deviceName: 'Atlas',
  path: '/Users/me/code/blog',
  git: true,
  currentBranch: 'main',
  folder: 'ok',
};
const one = [{ id: 'atlas', online: true }];
const two = [...one, { id: 'orbit', online: false }];

it('项目表的先后和侧栏一样，还没排进去的在最后', () => {
  const rows = ['new', 'a', 'b', 'c'].map((id) => ({ id }));
  expect(inOrder(rows, ['c', 'gone', 'a', 'b']).map(({ id }) => id)).toEqual(['c', 'a', 'b', 'new']);
});

it('每个项目数出正在工作的和其余的，和侧栏的图标一致，结束的不算', () => {
  const open = { ...deckExample().coordinators.rows[0]!, state: 'open' as const, routerNeedsUser: false };
  const counts = coordinatorCounts([
    { ...open, projectId: 'a', workingWorkerCount: 2 },
    { ...open, projectId: 'a', workingWorkerCount: 1, attentionCount: 3 },
    { ...open, projectId: 'a', workingWorkerCount: 1, routerNeedsUser: true },
    { ...open, projectId: 'a', workingWorkerCount: 0 },
    { ...open, projectId: 'a', state: 'ended' },
    { ...open, projectId: 'b', state: 'ended' },
  ]);
  expect([...counts]).toEqual([['a', { working: 2, rest: 2 }]]);
});

it('项目在哪：只有一台在线的设备时不写设备', () => {
  expect(projectPlace(row, one)).toBe('~/code/blog');
  expect(projectPlace(row, two)).toBe('Atlas · ~/code/blog');
  expect(projectPlace(row, [{ id: 'atlas', online: false }])).toBe('Atlas（离线） · ~/code/blog');
});

it('地址：列表、去恢复某一个，设置的地址不变', () => {
  expect(paths.projects()).toBe('/projects');
  expect(paths.projects({ deleted: 'a/b' })).toBe('/projects?deleted=a%2Fb');
  expect(paths.projectSettings('a/b')).toBe('/projects/a%2Fb/settings');
});

it.each([
  ['/Users/me/code/blog', '~/code/blog'],
  ['/home/me/blog', '~/blog'],
  ['/Users/me', '~'],
  ['/Volumes/Data/Users/me/x', '/Volumes/Data/Users/me/x'],
  ['/Users', '/Users'],
  ['~/code/blog', '~/code/blog'],
])('路径 %s 写成 %s', (path, short) => expect(shortPath(path)).toBe(short));

describe('一行的第二行', () => {
  it.each<[string, Partial<ManagedProject>, typeof one | undefined, { missing: boolean; words: string }]>([
    ['只有一台设备，不写设备', {}, one, { missing: false, words: '~/code/blog · main' }],
    ['不止一台，写在前面', {}, two, { missing: false, words: 'Atlas · ~/code/blog · main' }],
    ['设备还没读到，写上', {}, undefined, { missing: false, words: 'Atlas · ~/code/blog · main' }],
    [
      '离线总要写',
      { deviceId: 'orbit', deviceName: 'Orbit' },
      [{ id: 'orbit', online: false }],
      { missing: false, words: 'Orbit（离线） · ~/code/blog · main' },
    ],
    ['不是 git 仓库', { git: false }, one, { missing: false, words: '~/code/blog · 不是 git 仓库' }],
    ['是 git，分支还不知道', { currentBranch: null }, one, { missing: false, words: '~/code/blog' }],
    ['文件夹不在，不写分支', { folder: 'missing' }, two, { missing: true, words: 'Atlas · ~/code/blog' }],
    ['没去看过，照常写', { folder: null }, one, { missing: false, words: '~/code/blog · main' }],
  ])('%s', (_, change, devices, facts) => expect(projectFacts({ ...row, ...change }, devices)).toEqual(facts));
});

it('按名字或路径找，不分大小写，两头的空白不算，~ 和完整路径都认', () => {
  for (const words of ['', ' BLOG ', 'code/b', '~/code', '/Users/me/code'])
    expect(matchesProject(row, words)).toBe(true);
  expect(matchesProject(row, 'notes')).toBe(false);
});

it('设置里的数目：没有的不写，都没有写「没有」', () => {
  expect(countWords([1, '进行中'], [2, '已结束'])).toBe('1 个进行中，2 个已结束');
  expect(countWords([0, ' open'], [3, '已关掉'])).toBe('3 个已关掉');
  expect(countWords([0, '进行中'], [0, '已结束'])).toBe('没有');
});

it('已删除的一行：哪天删的，留着什么，设备移除了总写出设备', () => {
  const gone: DeletedProject = {
    id: 'p2',
    name: 'notes-site',
    deviceName: 'Atlas',
    deviceRemoved: false,
    path: '/Users/me/code/notes-site',
    deletedAt: '2026-12-25T01:00:00.000Z',
    issueCount: 7,
    coordinatorCount: 3,
  };
  const words = '~/code/notes-site · 今天删除，留着 7 个 Issue 和 3 个 Coordinator';
  expect(deletedFacts(gone, one, now)).toBe(words);
  expect(deletedFacts(gone, two, now)).toBe('Atlas · ' + words);
  expect(deletedFacts({ ...gone, deviceRemoved: true, coordinatorCount: 0 }, one, now)).toBe(
    'Atlas · ~/code/notes-site · 今天删除，留着 7 个 Issue',
  );
});

describe('换文件夹什么时候点不了', () => {
  const crd = { id: 'c', title: null };
  const issue = { id: 'i', number: 1, title: 'x' };
  it.each([
    ['能换', { coordinators: [], issues: [] }, true, null],
    ['有进行中的 Coordinator', { coordinators: [crd, crd], issues: [issue] }, false, '2 个进行中的 Coordinator 在用它，都结束了才能换。'],
    ['旧版的会话在跑', { coordinators: [], issues: [issue] }, true, 'Signal Box 里 1 个 Issue 的会话在用它，都停下了才能换。'],
    ['设备离线', { coordinators: [], issues: [] }, false, 'Atlas 离线，等它上线才能换。'],
  ])('%s', (_name, use, online, words) => expect(moveBlock({ project: row, use }, { online })).toBe(words));
});

describe('删除前说的话', () => {
  const details: ProjectDetailsResponse = {
    project: row,
    coordinators: { open: 1, ended: 2 },
    issues: { open: 1, closed: 6 },
    use: { coordinators: [], issues: [] },
  };
  const crd = { id: 'c1', title: '目录跟随阅读进度' };
  const issue = { id: 'i1', number: 12, title: '暗色主题' };
  const words = (use: ProjectDetailsResponse['use'], of = details) => {
    const { lines, yes } = deleteQuestion(of, use);
    return [...lines.map((line) => [line.kind, line.words, line.small].filter(Boolean).join('|')), yes];
  };
  const folder = 'folder|电脑上的文件夹不动。|~/code/blog';
  const kept = 'records|7 个 Issue 和 3 个 Coordinator 的记录留着。在这一页的「已删除的」里能恢复。';

  it('什么都没在跑', () => expect(words(details.use)).toEqual([folder, kept, '删除']));
  it('有进行中的 Coordinator：写出个数和名字，还没有名字的也写', () =>
    expect(words({ coordinators: [crd, { id: 'c2', title: null }], issues: [] })).toEqual([
      'stops|2 个进行中的 Coordinator 会被结束，正在做的事停下。|「目录跟随阅读进度」「新的 Coordinator」',
      folder,
      kept,
      '结束 2 个 Coordinator 并删除',
    ]));
  it('旧版里还在跑的会话一样写出来', () => {
    const line = 'stops|Signal Box 里 1 个 Issue 的会话会停下。|#12「暗色主题」';
    expect(words({ coordinators: [], issues: [issue] })).toEqual([line, folder, kept, '停下 1 个会话并删除']);
    expect(words({ coordinators: [crd], issues: [issue] }).at(-1)).toBe('结束 1 个 Coordinator、停下 1 个会话并删除');
  });
  it('没有任何记录，删了不能恢复', () =>
    expect(
      words(details.use, { ...details, coordinators: { open: 0, ended: 0 }, issues: { open: 0, closed: 0 } }),
    ).toEqual([folder, 'records|它还没有 Issue 和 Coordinator，删除后不留记录。', '删除']));
});

it('没成的原因：被拒说没有，没收到回答说不确定', () => {
  expect(projectFailure('恢复', new ApiError(409, 'device_removed', '设备「Atlas」已经移除，重新接入后才能恢复'))).toBe(
    '没有恢复：设备「Atlas」已经移除，重新接入后才能恢复',
  );
  expect(projectFailure('删除', new OutcomeUnknownError('断了'))).toMatch(/^不确定删除成没成，以列表里的为准：/);
});
