import { describe, expect, it } from 'vitest';
import type {
  CoordinatorModelChoice,
  CoordinatorPreference,
  CoordinatorPreferenceFile,
  CoordinatorPreferredModel,
} from '../src/lib/api/types.ts';
import {
  changedItems,
  changeSummary,
  homePath,
  modelRow,
  optionsLabel,
  spareWords,
  startSource,
} from '../src/lib/start-preference.ts';
import { agentDirectory, piEntry } from '../src/storybook/fixtures.ts';

// The start options (kb/plans/2026-12-16-start-options/index.md): where the settings come from, what is
// wrong with the files, and which settings the user changed for this start.

const HOME = '/Users/dev';
const entries = agentDirectory();
const SONNET: CoordinatorModelChoice = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null };
const OPUS: CoordinatorModelChoice = { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' };
const sonnet: CoordinatorPreferredModel = { text: 'sonnet', choice: SONNET, problem: null };
const opus: CoordinatorPreferredModel = { text: 'opus:high', choice: OPUS, problem: null };
const gone = (text: string, problem: CoordinatorPreferredModel['problem']): CoordinatorPreferredModel => ({
  text,
  choice: null,
  problem,
});

type State = CoordinatorPreferenceFile['state'];
function preference(
  source: CoordinatorPreference['source'],
  [project, global]: [State, State],
  problems: { project?: string[]; global?: string[] } = {},
): CoordinatorPreference {
  return {
    source,
    files: [
      {
        scope: 'project',
        path: HOME + '/Code/app/.agents/coordinator.yaml',
        state: project,
        problems: problems.project ?? [],
      },
      { scope: 'global', path: HOME + '/.agents/coordinator.yaml', state: global, problems: problems.global ?? [] },
    ],
    appliedAt: '2026-12-16T00:00:00.000Z',
    overrides: [],
    router: { models: [sonnet], readProject: false, notify: true, workerMessages: true, contextLimit: null },
    worker: { models: [sonnet] },
    roles: [],
    guidelines: '',
  };
}

describe('配置从哪来 startSource', () => {
  it.each<[string, CoordinatorPreference['source'], [State, State], string, string | undefined, string]>([
    [
      '只有全局',
      'global',
      ['missing', 'ok'],
      '以下来自全局配置文件',
      '~/.agents/coordinator.yaml',
      '这个项目没有自己的配置文件，所以用全局的。',
    ],
    [
      '两份都有',
      'project',
      ['ok', 'ok'],
      '以下来自项目配置文件',
      '~/Code/app/.agents/coordinator.yaml',
      '这个项目有自己的配置文件，所以用它，全局的这次不用。',
    ],
    [
      '只有项目',
      'project',
      ['ok', 'missing'],
      '以下来自项目配置文件',
      '~/Code/app/.agents/coordinator.yaml',
      '这个项目有自己的配置文件，所以用它。',
    ],
    [
      '两份都没有',
      'builtin',
      ['missing', 'missing'],
      '没有找到配置文件，以下是内置配置',
      undefined,
      '现在两份都没有，所以用内置配置。开工后 Coordinator 会先问你要不要存成配置文件。',
    ],
    [
      '项目写错',
      'global',
      ['invalid', 'ok'],
      '以下来自全局配置文件',
      '~/.agents/coordinator.yaml',
      '项目的配置文件写错了，所以先用全局的。',
    ],
    [
      '项目读不到',
      'global',
      ['unreadable', 'ok'],
      '以下来自全局配置文件',
      '~/.agents/coordinator.yaml',
      '读不到项目的配置文件，所以先用全局的。',
    ],
    [
      '全局写错',
      'builtin',
      ['missing', 'invalid'],
      '配置文件用不了，以下是内置配置',
      undefined,
      '这个项目没有自己的配置文件，全局的也用不了，所以用内置配置。',
    ],
    [
      '项目写错、没有全局',
      'builtin',
      ['invalid', 'missing'],
      '配置文件用不了，以下是内置配置',
      undefined,
      '项目的配置文件用不了，也没有全局的，所以用内置配置。',
    ],
    [
      '两份都坏',
      'builtin',
      ['invalid', 'unreadable'],
      '配置文件用不了，以下是内置配置',
      undefined,
      '两份配置文件都用不了，所以用内置配置。',
    ],
  ])('%s', (_, source, states, line, path, why) => {
    expect(startSource(preference(source, states))).toMatchObject({ line, path, why });
  });

  it.each(['temporary', 'restore'] as const)('广播 %s 不推断项目文件是否存在', (mode) => {
    const p = preference('global', ['missing', 'ok']);
    p.files = p.files.filter((file) => file.scope === 'global');
    p.broadcast = { id: 'first', at: p.appliedAt, mode };
    const source = startSource(p, true);
    expect(source.line).toContain(mode === 'temporary' ? '当前使用临时副本' : '当前使用日常全局配置');
    expect(source.line).toContain('重新读取后，优先用项目配置');
    expect(source.why).not.toContain('没有项目');
  });

  it('文件写错：写出哪份、第几行、在哪；被项目文件替换的全局文件坏了不提', () => {
    const problems = { project: ['第 2 行：roles: 应为列表', '第 5 行：router: 应为对象'] };
    expect(startSource(preference('global', ['invalid', 'ok'], problems)).faults).toEqual([
      {
        broken: true,
        text: '项目配置文件写错了，这次没有用它。第 2 行：roles: 应为列表；第 5 行：router: 应为对象',
        path: '~/Code/app/.agents/coordinator.yaml',
      },
    ]);
    expect(startSource(preference('builtin', ['missing', 'unreadable'], { global: ['没有权限'] })).faults).toEqual([
      { broken: true, text: '读不到全局配置文件，这次没有用它。没有权限', path: '~/.agents/coordinator.yaml' },
    ]);
    expect(startSource(preference('project', ['ok', 'invalid'], { global: ['第 1 行：坏了'] })).faults).toEqual([]);
  });

  it('在用的文件有不认识的内容：说已经忽略', () => {
    const problems = { global: ['第 3 行：router.speed: 不认识的字段'] };
    expect(startSource(preference('global', ['missing', 'ok'], problems)).faults).toEqual([
      { broken: false, text: '文件里有不认识的内容，已忽略。第 3 行：router.speed: 不认识的字段' },
    ]);
  });
});

describe('路径 homePath', () => {
  it('设备上用户目录下的写成 ~，别处的和名字只是开头相同的照写', () => {
    const { files } = preference('global', ['missing', 'ok']);
    expect(homePath(HOME + '/Code/app', files)).toBe('~/Code/app');
    expect(homePath('/Volumes/work/app', files)).toBe('/Volumes/work/app');
    expect(homePath('/Users/developer/app', files)).toBe('/Users/developer/app');
  });
});

describe('这次改了哪几项 changedItems', () => {
  const p = preference('global', ['missing', 'ok']);

  it('没动过、动了又和文件一样，都不算', () => {
    expect(changedItems({}, p)).toEqual([]);
    expect(changedItems({ routerMode: 'isolated', notify: true, routerModel: SONNET }, p)).toEqual([]);
  });

  it('和文件不同的才算，按面板的顺序', () => {
    expect(changedItems({ notify: false, routerMode: 'in-project', routerModel: OPUS }, p)).toEqual([
      'model',
      'read',
      'notify',
    ]);
    expect(changedItems({ routerModel: { ...SONNET, effort: 'low' } }, p)).toEqual(['model']);
  });

  it('还不知道文件写了什么：指定过的都算', () => {
    expect(changedItems({ routerMode: 'isolated' }, undefined)).toEqual(['read']);
  });

  it('文件里的模型都用不了：指定了就算', () => {
    const none = { ...p, router: { ...p.router, models: [gone('opus-9:high', 'unknown_model')] } };
    expect(changedItems({ routerModel: SONNET }, none)).toEqual(['model']);
  });

  it('按钮和提示条怎么写', () => {
    expect(optionsLabel([])).toBeUndefined();
    expect(optionsLabel(['model', 'read'])).toBe('改了 2 项');
    expect(changeSummary(['model', 'notify'])).toEqual({
      count: '这次改了 2 项',
      names: 'Coordinator 模型、Worker 中途通知',
    });
  });
});

describe('一份模型列表这次用哪个 modelRow', () => {
  it('第一个能用的；后面能用的是备选，用不了的写原因', () => {
    const row = modelRow([gone('neon:high', 'unknown_model'), opus, sonnet]);
    expect(row).toMatchObject({ kind: 'runs', choice: OPUS });
    expect(spareWords(row, entries)).toBe('备选 Sonnet 5.5。跳过了 neon:high，这台设备上没有');
    expect(spareWords(modelRow([opus]), entries)).toBeUndefined();
    const PI: CoordinatorModelChoice = { agent: 'pi', model: 'anthropic/claude-opus-5-6', effort: 'high' };
    const pi: CoordinatorPreferredModel = { text: 'pi/anthropic/opus:high', choice: PI, problem: null };
    expect(spareWords(modelRow([opus, pi]), [piEntry()])).toBe('备选 Pi · Claude Opus 5.6 high');
  });

  it('effort 还写在斜线后面的，写出要改成什么', () => {
    const old = gone('sonnet/high', 'slash_effort');
    expect(spareWords(modelRow([old, opus]), entries)).toBe('跳过了 sonnet/high，effort 要写在冒号后面，改成 sonnet:high');
    expect(modelRow([old])).toMatchObject({ kind: 'none', text: 'sonnet/high · effort 要写在冒号后面，改成 sonnet:high' });
  });

  it('Pi 的几种原因', () => {
    const why = (text: string, problem: CoordinatorPreferredModel['problem']) => modelRow([gone(text, problem)]);
    const expected: [string, CoordinatorPreferredModel['problem'], string][] = [
      ['pi/opsu', 'unknown_model', '这台设备上没有'],
      ['pi/anthropic/opus', 'unknown_model', 'Pi 没有登录 anthropic，或者 anthropic 没有这个型号'],
      ['pi/mini', 'ambiguous_model', '名称对得上几个不同系列的模型'],
      ['pi/opus', 'ambiguous_provider', 'Pi 里几家供应商都有，要写明哪一家，如 pi/anthropic/opus'],
      ['pi/opus:hgih', 'unsupported_effort', '不支持这个 effort'],
      ['pi/opus/high', 'slash_effort', 'effort 要写在冒号后面，改成 pi/opus:high'],
      ['pi/opus', 'agent_unavailable', 'Agent 不可用'],
    ];
    for (const [text, problem, words] of expected)
      expect(why(text, problem)).toMatchObject({ kind: 'none', text: `${text} · ${words}` });
  });

  it('一个都用不了：写第一个的原文和原因；列表是空的说没有写', () => {
    expect(modelRow([gone('opus-9:high', 'unknown_model'), gone('sol', 'claude_only')])).toMatchObject({
      kind: 'none',
      text: 'opus-9:high · 这台设备上没有',
    });
    expect(modelRow([])).toMatchObject({ kind: 'none', text: '没有写模型' });
  });

  it('没拿到设备的模型列表：不说用不了', () => {
    expect(modelRow([gone('sonnet', 'catalog_unknown')])).toMatchObject({ kind: 'unchecked', text: 'sonnet' });
  });
});
