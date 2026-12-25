import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/api/client.ts';
import type { FolderCheckResponse, FolderPlace } from '../src/lib/api/types.ts';
import {
  atPlace,
  atRecent,
  deviceChoices,
  firstView,
  folderFailure,
  isPath,
  jumpTo,
  matchesFolder,
  moveBy,
  pickIn,
  placeName,
  recentFacts,
  selectedIn,
  startDevice,
  up,
  verdict,
  wantsHidden,
  type PickerView,
} from '../src/lib/folder-picker.ts';

const HOME = '/Users/you';
const places: FolderPlace[] = [
  { kind: 'parent', path: `${HOME}/Code` },
  { kind: 'home', path: HOME },
  { kind: 'desktop', path: `${HOME}/Desktop` },
  { kind: 'documents', path: `${HOME}/Documents` },
  { kind: 'volume', path: '/Volumes/Backup' },
];
const checked = (parts: Partial<FolderCheckResponse> & { root: string }): FolderCheckResponse => ({
  path: parts.root,
  git: false,
  branch: null,
  tooBroad: false,
  project: null,
  ...parts,
});

describe('底下说清楚会怎样', () => {
  const add = { kind: 'add' } as const;
  const move = { kind: 'move', project: { id: 'p-blog', name: 'blog', path: `${HOME}/Code/blog` } } as const;
  const at = `${HOME}/Code/notes`;
  const known = (id: string, name: string, deleted = false) => ({ id, name, deleted });
  const gone = [{ id: 'p-old', issueCount: 7, coordinatorCount: 3 }];

  it.each([
    ['还没选', add, null, '点一个文件夹。代码仓库或普通文件夹都行。', '添加', null],
    ['git 仓库', add, checked({ root: at, git: true, branch: 'main' }), 'git 仓库，main 分支。', '添加', 'add'],
    ['没有分支的仓库', add, checked({ root: at, git: true }), 'git 仓库。', '添加', 'add'],
    [
      '普通文件夹',
      add,
      checked({ root: at }),
      '不是 git 仓库：可以开 Coordinator，但 Agent 改坏了没法恢复，重要的先备份。',
      '添加',
      'add',
    ],
    [
      '在仓库里面',
      add,
      checked({ path: `${at}/src/lib`, root: at, git: true, branch: 'main' }),
      'lib 在这个 git 仓库里，会添加整个仓库。',
      '添加',
      'add',
    ],
    ['添加过', add, checked({ root: at, git: true, project: known('p-n', '笔记') }), '已经添加过了，叫「笔记」。', '打开它', 'open'],
    [
      '删除过',
      add,
      checked({ root: at, git: true, project: known('p-old', 'old', true) }),
      '以前删除过。加回来，原来的 7 个 Issue 和 3 个 Coordinator 都在。',
      '加回来',
      'restore',
    ],
    [
      '太大',
      add,
      checked({ root: HOME, tooBroad: true }),
      '范围太大：Agent 会有权限改动里面所有的文件。选里面一个具体的文件夹。',
      '添加',
      null,
    ],
    ['换：还没选', move, null, '选它现在所在的文件夹。', '换成这个文件夹', null],
    ['换：git 仓库', move, checked({ root: at, git: true, branch: 'dev' }), 'git 仓库，dev 分支。', '换成这个文件夹', 'move'],
    [
      '换：在仓库里面',
      move,
      checked({ path: `${at}/src`, root: at, git: true }),
      'src 在这个 git 仓库里，会换成整个仓库。',
      '换成这个文件夹',
      'move',
    ],
    [
      '换：别的 Project 的',
      move,
      checked({ root: at, project: known('p-n', '笔记') }),
      '已经是另一个 Project「笔记」的文件夹了。',
      '换成这个文件夹',
      null,
    ],
    [
      '换：删除过的 Project 的',
      move,
      checked({ root: at, project: known('p-old', 'old', true) }),
      '这是删除过的 Project「old」的文件夹，它的记录还留着，不能换成它。',
      '换成这个文件夹',
      null,
    ],
    [
      '换：就是现在的',
      move,
      checked({ root: move.project.path, project: known('p-blog', 'blog') }),
      '它现在用的就是这个文件夹。',
      '换成这个文件夹',
      null,
    ],
  ])('%s', (_name, purpose, check, words, label, act) => {
    expect(verdict(purpose, check, gone)).toMatchObject({ words, label, act });
  });

  it('会添加的是整个仓库，写出仓库的路径', () => {
    const inside = checked({ path: `${at}/src`, root: at, git: true });
    expect(verdict(add, inside, []).title).toBe('~/Code/notes');
  });
  it('删除过、不知道留着多少记录时不写数字', () => {
    const back = checked({ root: at, project: known('p-x', 'x', true) });
    expect(verdict(add, back, undefined).words).toBe('以前删除过。加回来，原来的记录都在。');
  });
});

describe('分栏', () => {
  const home = atPlace(HOME);
  const code = pickIn(home, 0, { path: `${HOME}/Code`, git: false });
  it('点普通文件夹：选中它，右边一列是它里面的', () => {
    expect(code).toEqual({ place: HOME, open: [HOME, `${HOME}/Code`], picked: `${HOME}/Code` });
    expect([selectedIn(code, 0), selectedIn(code, 1)]).toEqual([`${HOME}/Code`, null]);
  });
  it('点仓库：不往里展开', () => {
    const repo = pickIn(code, 1, { path: `${HOME}/Code/blog`, git: true });
    expect(repo).toEqual({ ...code, picked: `${HOME}/Code/blog` });
    expect(selectedIn(repo, 1)).toBe(`${HOME}/Code/blog`);
  });
  it('回到前面一列点别的：后面的收起', () => {
    expect(pickIn(code, 0, { path: `${HOME}/Music`, git: false }).open).toEqual([HOME, `${HOME}/Music`]);
  });
  it('手机回上一级：选中的是回到的那个文件夹，回到最外面就没有选中的', () => {
    const repo = pickIn(pickIn(code, 1, { path: `${HOME}/Code/a`, git: false }), 2, { path: `${HOME}/Code/a/b`, git: true });
    expect(up(repo)).toEqual({ ...code });
    expect(up(up(repo))).toEqual({ ...home });
  });
});

describe('粘贴的路径', () => {
  it('从左边最近的位置一层层打开，仓库停在它自己', () => {
    expect(jumpTo(checked({ root: `${HOME}/Code/sites/blog`, git: true }), places)).toEqual({
      place: `${HOME}/Code`,
      open: [`${HOME}/Code`, `${HOME}/Code/sites`],
      picked: `${HOME}/Code/sites/blog`,
    });
  });
  it('普通文件夹接着显示里面有什么', () => {
    expect(jumpTo(checked({ root: '/Volumes/Backup/a' }), places).open).toEqual(['/Volumes/Backup', '/Volumes/Backup/a']);
  });
  it('就是左边的一个位置：在上一层里选中它', () => {
    expect(jumpTo(checked({ root: `${HOME}/Documents` }), places)).toEqual({
      place: HOME,
      open: [HOME, `${HOME}/Documents`],
      picked: `${HOME}/Documents`,
    });
  });
  it('不在任何一个位置里', () => {
    expect(jumpTo(checked({ root: '/opt/app' }), places)).toEqual({ place: null, open: ['/opt', '/opt/app'], picked: '/opt/app' });
    expect(jumpTo(checked({ root: '/' }), places)).toEqual({ place: null, open: ['/'], picked: '/' });
  });
  it.each([
    ['/Users/you', true],
    ['~/Code', true],
    ['~', true],
    [' ~/Code ', true],
    ['blog', false],
    ['.config', false],
    ['a/b', false],
    ['~you', false],
    ['', false],
  ])('%j 是不是路径：%s', (text, is) => expect(isPath(text)).toBe(is));
});

describe('筛选和隐藏的文件夹', () => {
  it('按显示的名字或本来的名字，不分大小写', () => {
    const documents = { name: 'Documents', path: `${HOME}/Documents` };
    expect(['文稿', 'doc', ' DOC '].every((text) => matchesFolder(documents, text, places))).toBe(true);
    expect(matchesFolder(documents, 'code', places)).toBe(false);
  });
  it('以 . 开头，或选中的就是隐藏的，才列', () => {
    const view: PickerView = { place: HOME, open: [HOME, `${HOME}/.config`], picked: `${HOME}/.config` };
    expect(wantsHidden(view, 0, '')).toBe(true);
    expect(wantsHidden(view, 1, '')).toBe(false);
    expect(wantsHidden(view, 1, '.v')).toBe(true);
    expect(wantsHidden(view, 1, 'v')).toBe(false);
  });
});

describe('键盘', () => {
  const inHome = [
    { path: `${HOME}/Code`, git: false },
    { path: `${HOME}/Music`, git: false },
  ];
  const inCode = [
    { path: `${HOME}/Code/a`, git: true },
    { path: `${HOME}/Code/b`, git: true },
  ];
  const rows = (index: number) => [inHome, inCode][index] ?? [];
  const press = (view: PickerView, ...keys: Parameters<typeof moveBy>[1][]) =>
    keys.reduce((now, key) => moveBy(now, key, rows, null) ?? now, view);
  it('↓ 从第一个开始，到头不再动；↑ 往回', () => {
    expect(press(atPlace(HOME), 'ArrowDown').picked).toBe(`${HOME}/Code`);
    expect(press(atPlace(HOME), 'ArrowDown', 'ArrowDown', 'ArrowDown').picked).toBe(`${HOME}/Music`);
    expect(press(atPlace(HOME), 'ArrowDown', 'ArrowDown', 'ArrowUp').picked).toBe(`${HOME}/Code`);
    expect(press(atPlace(HOME), 'ArrowUp').picked).toBe(`${HOME}/Music`);
  });
  it('→ 进到里面，← 回来', () => {
    const inside = press(atPlace(HOME), 'ArrowDown', 'ArrowRight', 'ArrowDown');
    expect(inside.picked).toBe(`${HOME}/Code/b`);
    expect(press(inside, 'ArrowLeft').picked).toBe(`${HOME}/Code`);
    expect(moveBy(inside, 'ArrowRight', rows, null)).toBeNull();
  });
  it('筛选着的时候动的是筛选的那一列，选中的展开了也还是它', () => {
    const code = press(atPlace(HOME), 'ArrowDown');
    expect(moveBy(code, 'ArrowDown', rows, 1)?.picked).toBe(`${HOME}/Code/a`);
    expect(moveBy(code, 'ArrowDown', rows, 0)?.picked).toBe(`${HOME}/Music`);
  });
  it('最近用过只有一列', () => {
    const recent = (index: number) => (index === 0 ? inCode : []);
    const first = moveBy(atRecent, 'ArrowDown', recent, null)!;
    expect(first).toEqual({ ...atRecent, picked: `${HOME}/Code/a` });
    expect(moveBy(first, 'ArrowDown', recent, null)?.picked).toBe(`${HOME}/Code/b`);
    expect(moveBy(first, 'ArrowRight', recent, null)).toBeNull();
  });
});

describe('打开时', () => {
  const recent = [{ path: '/a', by: 'claude' as const, at: null, deleted: false }];
  it('有最近用过的就先给它，没有就是个人', () => {
    expect(firstView({ kind: 'add' }, { places, recent })).toEqual(atRecent);
    expect(firstView({ kind: 'add' }, { places, recent: [] })).toEqual(atPlace(HOME));
  });
  it('换文件夹：从它原来所在的位置开始，不在左边就从第一个', () => {
    const project = { id: 'p', name: 'p', path: `${HOME}/Documents/blog` };
    expect(firstView({ kind: 'move', project }, { places, recent })).toEqual(atPlace(`${HOME}/Documents`));
    const far = { ...project, path: '/gone/away/blog' };
    expect(firstView({ kind: 'move', project: far }, { places, recent })).toEqual(atPlace(`${HOME}/Code`));
  });
  it('位置和最近用过的说法', () => {
    expect(places.map(placeName)).toEqual(['Code', '个人', '桌面', '文稿', 'Backup']);
    const at = new Date(2026, 11, 24, 9).toISOString();
    const now = new Date(2026, 11, 25, 12);
    expect(recentFacts({ path: '/a', by: 'codex', at, deleted: false }, now)).toBe('昨天 · Codex');
    expect(recentFacts({ path: '/a', by: 'claude', at: null, deleted: true }, now)).toBe('删除过 · Claude Code');
  });
});

describe('读不了或没加上', () => {
  const failed = (code: string, detail?: string) => new ApiError(409, code, `raw ${code}`, detail);
  it.each([
    ['没有了', failed('path_not_found'), undefined, 'Atlas 上没有这个文件夹。'],
    ['粘贴的路径没有', failed('path_not_found'), '/x/y', 'Atlas 上没有这个文件夹：/x/y'],
    ['别的用 Server 的原文', failed('project_exists'), undefined, 'raw project_exists'],
  ])('%s', (_name, error, path, words) => expect(folderFailure(error, 'Atlas', { path })).toBe(words));
  it('点过「不允许」：说去系统设置的哪一处打开', () => {
    const words = folderFailure(failed('privacy_denied', 'Documents, denied: /Users/you/Documents'), 'Atlas');
    expect(words).toContain('「文稿」');
    expect(words).toContain('系统设置 → 隐私与安全性 → 文件与文件夹');
  });
});

describe('设备', () => {
  const device = (id: string, name: string, online = true) => ({ id, name, online });
  const atlas = device('dev_a', 'Atlas');
  const orbit = device('dev_b', 'Orbit');
  it('默认是上次添加时选的，没有就是运行 Vibench 的，都离线就先看在线的', () => {
    expect(startDevice([atlas, orbit], { last: 'dev_b', host: 'dev_a' })).toBe('dev_b');
    expect(startDevice([orbit, atlas], { last: null, host: 'dev_a' })).toBe('dev_a');
    expect(startDevice([atlas, { ...orbit, online: false }], { last: 'dev_b', host: 'dev_a' })).toBe('dev_a');
    expect(startDevice([{ ...atlas, online: false }, orbit], { last: 'dev_x', host: 'dev_a' })).toBe('dev_b');
    expect(startDevice([{ ...atlas, online: false }], { last: null, host: 'dev_a' })).toBe('dev_a');
    expect(startDevice([], { last: 'dev_a', host: 'dev_a' })).toBeNull();
  });
  it('写明正在用的这台和离线的，重名的带上编号', () => {
    const names = deviceChoices([atlas, { ...orbit, online: false }], 'dev_a').map(({ label, off }) => [label, off]);
    expect(names).toEqual([
      ['Atlas（这台 Mac）', false],
      ['Orbit（离线）', true],
    ]);
    const twins = deviceChoices([device('dev_01234567890', 'Mac'), device('dev_01234567891', 'Mac')], null);
    expect(twins.map(({ label }) => label)).toEqual(['Mac · 34567890', 'Mac · 34567891']);
  });
});
