import { describe, expect, it } from 'vitest';
import type { CoordinatorModelChoice, CoordinatorPreference, CoordinatorPreferredModel } from '../src/lib/api/types.ts';
import {
  checkWords,
  coordinatorModel,
  legacySettings,
  midwayChanges,
  overrideMark,
  overrideNames,
  readingHint,
  reloadedWords,
} from '../src/lib/running-preference.ts';
import type { CoordinatorSession } from '../src/lib/session-facts.ts';
import { modelRow, startSource } from '../src/lib/start-preference.ts';
import { agentDirectory } from '../src/storybook/fixtures.ts';

// The settings on the title menu (kb/plans/2026-12-16-title-menu-config/index.md): what differs from the
// file, and what the session at work does not follow yet.

const entries = agentDirectory();
const SONNET: CoordinatorModelChoice = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null };
const OPUS: CoordinatorModelChoice = { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' };
const listed = (choice: CoordinatorModelChoice): CoordinatorPreferredModel => ({
  text: choice.model,
  choice,
  problem: null,
});
const session: CoordinatorSession = {
  n: 1,
  id: 'as_router',
  mode: 'isolated',
  choice: SONNET,
  startedAt: '2026-12-16T00:00:00.000Z',
  lastActivityAt: null,
  observedEffort: 'medium',
  contextUsage: null,
  contextSwitch: { defaultTokens: 150_000, overrideTokens: null, tokens: 150_000, measured: false },
};

it('定期检查写现在用的值；没有工作时段就不提 Flag 和文件', () => {
  const MIN = 60_000;
  const checks = {
    workHours: ['09:00-13:00', '15:00-23:00'],
    taskAfterMs: 20 * MIN,
    flagEveryMs: 180 * MIN,
    fileEveryMs: 60 * MIN,
    muteTaskMaxMs: 120 * MIN,
    muteFlagMaxMs: 7 * 24 * 60 * MIN,
    worktreeAfterMs: 7 * 24 * 60 * MIN,
  };
  expect(checkWords(checks)).toEqual({
    checks: 'Task 20 分钟没人做、Flag 3 小时没更新，就让 Coordinator 看一下',
    files: '交给你看的文件超过 1 个工作小时没打开过，也让它看一下',
    mute: '它可以先静音，Task 最长 2 小时，Flag 最长 7 天',
    worktree: '通常 1 小时，未用过或被占用时等 7 天',
  });
  expect(checkWords({ ...checks, workHours: [], worktreeAfterMs: 12 * 60 * MIN })).toEqual({
    checks: 'Task 20 分钟没人做，就让 Coordinator 看一下',
    files: null,
    mute: '它可以先静音，Task 最长 2 小时',
    worktree: '通常 1 小时，未用过或被占用时等 12 小时',
  });
});

describe('和文件不一样的项', () => {
  const overrides: CoordinatorPreference['overrides'] = [
    { path: 'router.models', by: 'start' },
    { path: 'roles.develop', by: 'session' },
    { path: 'router.readProject', by: 'session' },
  ];

  it('写是开工时选的，还是中途改的；和文件一样的不写', () => {
    expect(overrideMark(overrides, 'router.models')).toBe('开工时选的');
    expect(overrideMark(overrides, 'roles.develop')).toBe('中途改的');
    expect(overrideMark(overrides, 'guidelines')).toBeUndefined();
  });

  it('提示只数中途改的，保留早期配置的操作名称', () => {
    const mixed = [...overrides, { path: 'router.models', by: 'user' as const }];
    expect(midwayChanges(mixed)).toBe('中途改了 2 项，只对当前 coordinator 生效，重新读取会取消');
    expect(midwayChanges(mixed, true)).toBe('中途改了 2 项，只对当前 coordinator 生效，改用配置文件会取消');
    const six = Array.from({ length: 6 }, (_, n) => ({ path: 'roles.worker' + n, by: 'session' as const }));
    expect(midwayChanges(six)).toBe('中途改了 6 项，只对当前 coordinator 生效，重新读取会取消');
    expect(midwayChanges(overrides.slice(0, 1))).toBeNull();
  });

  it('每一项都有名字，不认识的照写路径', () => {
    expect(
      overrideNames([
        'roles.ui-develop',
        'worker.models',
        'guidelines',
        'router.notify',
        'router.models',
        'router.speed',
      ]),
    ).toBe('Coordinator 模型、Worker 中途通知、Guidelines、Worker 模型、Roles 里的 ui-develop、router.speed');
  });

  it('重新读取以后：取消了哪些；开工时选的模型没了要说清楚', () => {
    expect(reloadedWords([], overrides)).toBe('已重新读取');
    expect(reloadedWords(['roles.develop', 'router.readProject'], overrides)).toBe(
      '已重新读取，取消了中途改的：读项目、Roles 里的 develop',
    );
    expect(reloadedWords(['router.models'], overrides)).toBe(
      '已重新读取，开工时选的 Coordinator 模型现在用不了，改按配置文件',
    );
  });
});

it('重新读取保留用户换的模型，失效时说明来源', () => {
  const overrides = [{ path: 'router.models', by: 'user' as const }];
  expect(overrideMark(overrides, 'router.models')).toBe('你中途换的');
  expect(midwayChanges(overrides)).toBeNull();
  expect(reloadedWords(['router.models'], overrides, 'Opus')).toContain(
    '你中途换的 Coordinator 的模型 Opus 现在用不了',
  );
  expect(
    coordinatorModel(modelRow([listed(OPUS)]), { session, mode: 'isolated', entries, switchRequested: true }).hint,
  ).toContain('下一批话送进新会话后按这个来');
});

describe('Coordinator 的模型 coordinatorModel', () => {
  const read = (
    choice: CoordinatorModelChoice,
    held: CoordinatorSession | null,
    more: { mode?: string; mark?: string } = {},
  ) => coordinatorModel(modelRow([listed(choice)]), { session: held, mode: 'isolated', entries, ...more });

  it('没写 effort：写当前会话实际用的那一档', () => {
    expect(read(SONNET, session)).toEqual({
      row: { kind: 'runs', choice: { ...SONNET, effort: 'medium' }, spares: [], skipped: [] },
      hint: '没写 effort，这是默认档',
    });
  });

  it.each([
    ['还没有会话', null, 'isolated'],
    ['不知道实际的 effort', { ...session, observedEffort: null }, 'isolated'],
    ['下一条会话改成读项目，默认档可能不同', session, 'in-project'],
  ])('没写 effort，%s：照写默认', (_, held, mode) => {
    expect(read(SONNET, held, { mode })).toMatchObject({ row: { choice: SONNET }, hint: '' });
  });

  it('当前会话用的是别的模型或 effort：写它还是哪个', () => {
    expect(read(OPUS, session, { mark: '中途改的' })).toMatchObject({
      row: { choice: OPUS },
      hint: '中途改的。现在这条会话还是 Sonnet 5.5 medium，换一条会话后才按这个来',
    });
    expect(read(OPUS, { ...session, choice: { ...OPUS, effort: 'low' }, observedEffort: null }).hint).toBe(
      '现在这条会话还是 Opus 5.5 low，换一条会话后才按这个来',
    );
    expect(read(OPUS, { ...session, choice: OPUS, observedEffort: 'high' }).hint).toBe('');
  });
});

it('读项目和当前会话不一样：写它还是哪种', () => {
  expect(readingHint('in-project', session, '中途改的')).toBe(
    '中途改的。现在这条会话还是「不读」，换一条会话后才按这个来',
  );
  expect(readingHint('isolated', { ...session, mode: 'in-project' }, undefined)).toBe(
    '现在这条会话还是「可以读」，换一条会话后才按这个来',
  );
  expect(readingHint('isolated', session, undefined)).toBe('');
  expect(readingHint('in-project', null, undefined)).toBe('');
});

describe('来源 startSource 的运行中说法', () => {
  const file = (scope: 'project' | 'global', state: 'ok' | 'missing' | 'invalid') => ({
    scope,
    path: `/Users/dev/${scope === 'project' ? 'Code/app/' : ''}.agents/coordinator.yaml`,
    state,
    problems: state === 'invalid' ? ['第 2 行：roles 应为列表'] : [],
  });
  const of = (source: CoordinatorPreference['source'], states: ['ok' | 'missing' | 'invalid', 'ok' | 'missing']) =>
    startSource(
      { source, files: [file('project', states[0]), file('global', states[1])] } as CoordinatorPreference,
      true,
    );

  it('不说「这次」和「开工后」', () => {
    const said = [of('builtin', ['missing', 'missing']), of('project', ['ok', 'ok']), of('global', ['invalid', 'ok'])];
    for (const { line, why, faults } of said)
      expect([line, why, ...faults.map(({ text }) => text)].join()).not.toMatch(/这次|开工/);
    expect(said[2]!.faults[0]!.text).toBe('项目配置文件写错了，没有用它。第 2 行：roles 应为列表');
  });
});

describe('有配置文件之前开的 legacySettings', () => {
  it('每个 role 用它存下的模型，没存的和 Worker 一样；没存模型名的写默认模型', () => {
    const { router, worker, roles } = legacySettings({
      defaults: { router: SONNET, default: { agent: 'claude', model: null, effort: null }, plan: OPUS },
    });
    expect(modelRow(router.models)).toMatchObject({ kind: 'runs', choice: SONNET });
    expect(modelRow(worker.models)).toEqual({ kind: 'unchecked', text: '默认模型' });
    expect(roles.map(({ name }) => name)).toEqual(['plan', 'design', 'execute', 'review', 'verify']);
    expect(modelRow(roles[0]!.models)).toMatchObject({ kind: 'runs', choice: OPUS });
    expect(roles[1]!.models).toEqual([]);
    expect(
      legacySettings({ defaults: { router: SONNET, default: SONNET, advisor: OPUS } }).roles.find(
        (r) => r.name === 'advisor',
      )?.models[0]?.choice,
    ).toEqual(OPUS);
  });
});
