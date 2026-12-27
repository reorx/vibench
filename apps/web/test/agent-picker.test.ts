import { describe, expect, it } from 'vitest';
import type { AgentEntry, AgentPreset } from '../src/lib/api/types.ts';
import {
  agentLine,
  BUILT_IN_EXECUTION,
  cardFace,
  cardWidth,
  currentSelection,
  currentText,
  defaultExecution,
  effortLevel,
  inOrder,
  markWidth,
  missingModel,
  modelLabel,
  modelOf,
  moreBarNote,
  moreWidth,
  narrowRow,
  newIssueEffort,
  presetOf,
  presetText,
  resolvedSelection,
  ROW_GAP,
  type RowCard,
  type RowPin,
  rowCards,
  rowFit,
  rowRoom,
  selectionText,
  followNote,
  shortText,
  stableOrder,
  textWidth,
} from '../src/lib/agent-picker.ts';
import { agentDirectory, piEntry } from '../src/storybook/fixtures.ts';

// The shared agent picker (follow-up PRD「共用的 Agent 选择组件」): which preset a choice is, and how a
// choice reads in its select. A choice with no effort runs with the model's default, so it is the
// preset that names that default; the device's directory tells which one it is.

const entries = agentDirectory();
const opusHigh: AgentPreset = {
  usedAt: null,
  id: 'pre_1',
  agent: 'claude',
  model: 'claude-opus-5-5',
  modelName: 'Opus 5.5',
  effort: 'high',
};
const solXhigh: AgentPreset = {
  usedAt: null,
  id: 'pre_2',
  agent: 'codex',
  model: 'gpt-6.1-sol',
  modelName: 'GPT-6.1 Sol',
  effort: 'xhigh',
};
const presets = [opusHigh, solXhigh];

describe('选的是哪个 preset presetOf', () => {
  it('Agent、模型、effort 都相同：就是它', () => {
    expect(presetOf(presets, { agent: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' }, entries)).toBe(solXhigh);
  });

  it('没写 effort：按目录里模型的默认 effort 比，Opus 默认 high，就是 Opus high 那个', () => {
    expect(presetOf(presets, { agent: 'claude', model: 'claude-opus-5-5', effort: null }, entries)).toBe(opusHigh);
  });

  it('目录还没读到：没写 effort 的只和同样没写 effort 的 preset 相同', () => {
    expect(presetOf(presets, { agent: 'claude', model: 'claude-opus-5-5', effort: null }, undefined)).toBeUndefined();
    const bare = { ...opusHigh, id: 'pre_3', effort: null };
    expect(presetOf([...presets, bare], { agent: 'claude', model: 'claude-opus-5-5', effort: null }, undefined)).toBe(
      bare,
    );
  });

  it('effort 或模型不同、Agent 不同、或者没有选择：不是任何 preset', () => {
    expect(presetOf(presets, { agent: 'claude', model: 'claude-opus-5-5', effort: 'low' }, entries)).toBeUndefined();
    expect(presetOf(presets, { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' }, entries)).toBeUndefined();
    expect(presetOf(presets, { agent: 'codex', model: 'claude-opus-5-5', effort: 'high' }, entries)).toBeUndefined();
    expect(presetOf(presets, null, entries)).toBeUndefined();
  });
});

describe('没写 effort 时用哪个 resolvedSelection', () => {
  it('目录里模型有默认 effort：写上它；写了的照旧', () => {
    expect(resolvedSelection(entries, { agent: 'codex', model: 'gpt-6.1-sol', effort: null })).toEqual({
      agent: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'medium',
    });
    expect(resolvedSelection(entries, { agent: 'codex', model: 'gpt-6.1-sol', effort: 'low' }).effort).toBe('low');
  });

  it('目录里没有这个模型，或模型没有默认 effort：仍然没写', () => {
    expect(resolvedSelection(entries, { agent: 'claude', model: 'retired', effort: null }).effort).toBeNull();
    expect(resolvedSelection(undefined, { agent: 'claude', model: 'claude-opus-5-5', effort: null }).effort).toBeNull();
  });
});

describe('一份 Agent 配置怎么写 agentLine（设计稿：Claude 订阅 · claude-opus-5-5 · high）', () => {
  it('Agent 的名字 · 模型的 id · effort', () => {
    expect(agentLine('claude', 'claude-opus-5-5', 'high')).toBe('Claude 订阅 · claude-opus-5-5 · high');
    expect(agentLine('codex', 'gpt-5.5-codex', 'xhigh')).toBe('Codex · gpt-5.5-codex · xhigh');
  });

  it('没写 effort：写「默认」', () => {
    expect(agentLine('codex', 'gpt-5.5-codex', null)).toBe('Codex · gpt-5.5-codex · 默认');
    expect(agentLine('claude', 'claude-opus-5-5', undefined)).toBe('Claude 订阅 · claude-opus-5-5 · 默认');
  });
});

describe('下拉框里怎么写', () => {
  it('一个选择：照 agentLine 写，没写 effort 时是模型的默认', () => {
    expect(selectionText({ agent: 'claude', model: 'claude-opus-5-5', effort: 'max' }, entries)).toBe(
      'Claude 订阅 · claude-opus-5-5 · max',
    );
    expect(selectionText({ agent: 'claude', model: 'claude-sonnet-5-5', effort: null }, entries)).toBe(
      'Claude 订阅 · claude-sonnet-5-5 · medium',
    );
  });

  it('目录里没有这个模型或还没读到：照样写模型的 id；没有默认 effort 时写「默认」', () => {
    expect(selectionText({ agent: 'claude', model: 'retired', effort: null }, entries)).toBe(
      'Claude 订阅 · retired · 默认',
    );
    expect(selectionText({ agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' }, undefined)).toBe(
      'Codex · gpt-6.1-sol · high',
    );
  });

  it('preset：同样写模型的 id，effort 为空写「默认」', () => {
    expect(presetText(solXhigh)).toBe('Codex · gpt-6.1-sol · xhigh');
    expect(presetText({ ...opusHigh, effort: null })).toBe('Claude 订阅 · claude-opus-5-5 · 默认');
  });

  it('跟随卡下面那一行：当前是什么，写模型名和 effort；不知道当前的就没有这一行', () => {
    expect(
      currentText(
        { label: '跟随提示词页', current: { agent: 'claude', model: 'claude-opus-5-5', effort: null } },
        entries,
      ),
    ).toBe('当前：Claude 订阅 · Opus 5.5 · high');
    expect(currentText({ label: '与执行相同', current: null }, entries)).toBeUndefined();
  });

  it('目录还没读到：当前写模型的 id，没写的 effort 写「默认」', () => {
    expect(
      currentText(
        { label: '跟随最新的 Opus', current: { agent: 'claude', model: 'claude-opus-5-5', effort: null } },
        undefined,
      ),
    ).toBe('当前：Claude 订阅 · claude-opus-5-5 · 默认');
  });

  it('Provider 不在这里选（开工入口）：哪一种写法都不写它，Agent 写 Claude Code', () => {
    const follow = { label: '跟随配置文件', current: { agent: 'claude', model: 'claude-opus-5-5', effort: null } } as const;
    expect(currentText(follow, entries, true)).toBe('当前：Opus 5.5 · high');
    expect(presetText({ ...opusHigh, provider: 'subscription' }, true)).toBe('Claude Code · claude-opus-5-5 · high');
    expect(selectionText({ ...opusHigh, provider: 'subscription' }, entries, true)).toBe(
      'Claude Code · claude-opus-5-5 · high',
    );
    expect(shortText({ ...opusHigh, provider: 'subscription' }, entries, true)).toBe('Opus 5.5 · high');
  });
});

describe('没有可用 preset 时新 Issue 用哪档 effort newIssueEffort', () => {
  it('有 xhigh：就是 xhigh', () => {
    expect(newIssueEffort(['low', 'medium', 'high', 'xhigh', 'max'])).toBe('xhigh');
    expect(newIssueEffort(['xhigh', 'high'])).toBe('xhigh');
  });

  it('没有 xhigh：取最高的那一档', () => {
    expect(newIssueEffort(['low', 'medium', 'high', 'max'])).toBe('max');
    expect(newIssueEffort(['low', 'medium', 'high'])).toBe('high');
  });

  it('没有档位：不写 effort', () => {
    expect(newIssueEffort([])).toBeNull();
  });
});

describe('新建 Issue 的执行行默认选什么 defaultExecution', () => {
  /** A device like the real one: Opus gives five efforts, xhigh among them. */
  const withXhigh = () => {
    const agents = agentDirectory();
    agents[0]!.inspection!.models[0]!.efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    return agents;
  };

  it('最近用过的 preset 这台设备能用：就是它', () => {
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, entries)).toEqual({
      agent: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'xhigh',
    });
  });

  it('没有 preset，或者没用过、用过的已经删了：跟随最新的 Opus，存的是不带版本号的名字', () => {
    expect(defaultExecution({ presets: [], lastUsedId: null }, withXhigh())).toEqual(BUILT_IN_EXECUTION);
    expect(defaultExecution({ presets, lastUsedId: null }, withXhigh())).toEqual(BUILT_IN_EXECUTION);
    expect(defaultExecution({ presets, lastUsedId: 'pre_gone' }, withXhigh())).toEqual(BUILT_IN_EXECUTION);
  });

  it('现在的 Opus 没有 xhigh：存的还是跟随，开会话时才取最高的那一档', () => {
    expect(defaultExecution({ presets: [], lastUsedId: null }, entries)).toEqual(BUILT_IN_EXECUTION);
  });

  it('最近用过的 preset 这台设备用不了（没有那个模型、不支持那档 effort、Agent 没登录）：同样退回跟随最新的 Opus', () => {
    const retired = { ...solXhigh, model: 'gpt-retired' };
    expect(defaultExecution({ presets: [retired], lastUsedId: retired.id }, withXhigh())).toEqual(BUILT_IN_EXECUTION);
    const ultra = { ...solXhigh, effort: 'ultra' };
    expect(defaultExecution({ presets: [ultra], lastUsedId: ultra.id }, withXhigh())).toEqual(BUILT_IN_EXECUTION);
    const loggedOut = withXhigh();
    loggedOut[1]!.inspection!.authenticated = false;
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, loggedOut)).toEqual(BUILT_IN_EXECUTION);
  });

  it('preset 没写 effort：模型有默认 effort 时能用，没有时退回跟随最新的 Opus', () => {
    const bare = { ...opusHigh, effort: null };
    expect(defaultExecution({ presets: [bare], lastUsedId: bare.id }, entries)).toEqual({
      agent: 'claude',
      model: 'claude-opus-5-5',
      effort: null,
    });
    const noDefault = agentDirectory();
    delete noDefault[0]!.inspection!.models[0]!.defaultEffort;
    expect(defaultExecution({ presets: [bare], lastUsedId: bare.id }, noDefault)).toEqual(BUILT_IN_EXECUTION);
  });

  it('目录还没读到：先当最近用过的 preset 能用；没有 preset 时跟随最新的 Opus', () => {
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, undefined)).toEqual({
      agent: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'xhigh',
    });
    expect(defaultExecution({ presets: [], lastUsedId: null }, undefined)).toEqual(BUILT_IN_EXECUTION);
  });

  it('设备上没有 Opus：照样跟随它', () => {
    const noOpus = agentDirectory();
    noOpus[0]!.inspection!.models.shift();
    expect(defaultExecution({ presets: [], lastUsedId: null }, noOpus)).toEqual(BUILT_IN_EXECUTION);
  });

  it('presets 还没读到：先按没有 preset 算', () => {
    expect(defaultExecution(undefined, entries)).toEqual(BUILT_IN_EXECUTION);
  });
});

describe('这台设备没登录 Claude 时的新 Issue defaultExecution(…, last, execute)', () => {
  // 设置向导 sets the execute default to an agent that is signed in (kb/plans/2026-12-17-onboarding/setup-guide.md「Issue 默认 Agent」).
  const none = { presets: [], lastUsedId: null };
  const execute = { agent: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' } as const;
  const claude = (change: { installed?: boolean; authenticated?: boolean }) => {
    const agents = agentDirectory();
    Object.assign(agents[0]!.inspection!, change);
    return agents;
  };

  it('Claude 没登录或没装：用提示词页执行的默认', () => {
    expect(defaultExecution(none, claude({ authenticated: false }), null, execute)).toEqual(execute);
    expect(defaultExecution(none, claude({ installed: false }), null, execute)).toEqual(execute);
  });

  it('Claude 能用、没有答复、目录还没读到：还是跟随最新的 Opus', () => {
    expect(defaultExecution(none, entries, null, execute)).toEqual(BUILT_IN_EXECUTION);
    const unanswered = agentDirectory();
    unanswered[0]!.inspection = null;
    expect(defaultExecution(none, unanswered, null, execute)).toEqual(BUILT_IN_EXECUTION);
    expect(defaultExecution(none, undefined, null, execute)).toEqual(BUILT_IN_EXECUTION);
  });

  it('执行的默认没设，或者这台设备也用不了：还是跟随最新的 Opus', () => {
    const out = claude({ authenticated: false });
    expect(defaultExecution(none, out, null, null)).toEqual(BUILT_IN_EXECUTION);
    expect(defaultExecution(none, out, null, { ...execute, model: 'gpt-retired' })).toEqual(BUILT_IN_EXECUTION);
  });

  it('上次的选择、最近用过的 preset 能用时先用它们', () => {
    const out = claude({ authenticated: false });
    const last = { ...execute, effort: 'high' };
    expect(defaultExecution(none, out, last, execute)).toEqual(last);
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, out, null, last)).toMatchObject({ effort: 'xhigh' });
  });
});

describe('新建 Issue 沿用上次的选择 defaultExecution(…, last)', () => {
  // 上次新建 Issue 时初始会话的模型配置 (kb/docs/server-api.md「新建 Issue 的上次选择」): before the
  // preset used last; like it, only while this device can run it.
  const last = { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } as const;

  it('上次选的这台设备能用：就是它，不看最近用过的 preset', () => {
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, entries, last)).toEqual(last);
  });

  it('上次选的这台设备用不了：退回最近用过的 preset，再退回跟随最新的 Opus', () => {
    const unknown = { ...last, effort: 'ultra' };
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, entries, unknown)).toEqual({
      agent: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'xhigh',
    });
    expect(defaultExecution({ presets: [], lastUsedId: null }, entries, unknown)).toEqual(BUILT_IN_EXECUTION);
  });

  it('目录还没读到：先当上次选的能用；没有上次的选择照旧', () => {
    expect(defaultExecution(undefined, undefined, { ...last, effort: 'ultra' })).toEqual({ ...last, effort: 'ultra' });
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, entries, null)).toEqual({
      agent: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'xhigh',
    });
  });
});

describe('上次的选择认得出是哪个 preset：默认值就用这个 preset 的组合 defaultExecution（brief 决定 12）', () => {
  // The last new issue's choice may name no effort (the model's default). The picker reads it as the
  // preset that names that default, but the server only marks a preset used when the combination is
  // that preset's to the letter: so the default is the preset's own, with its effort.
  const bare = { agent: 'claude', model: 'claude-opus-5-5', effort: null } as const;

  it('上次没写 effort，按模型的默认档（high）认成 Opus 5.5 high：默认值是 Opus 5.5 high，带明确的 effort', () => {
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, entries, bare)).toEqual({
      agent: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
    });
  });

  it('认不成任何 preset：照旧原样，仍不写 effort', () => {
    expect(defaultExecution({ presets: [solXhigh], lastUsedId: solXhigh.id }, entries, bare)).toEqual(bare);
    expect(defaultExecution({ presets: [], lastUsedId: null }, entries, bare)).toEqual(bare);
  });

  it('目录还没读到，不知道默认档：先原样', () => {
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, undefined, bare)).toEqual(bare);
  });
});

describe('lastUsedId 现在新建 Issue 保存时也写：新 Issue 的默认不变', () => {
  // Before, only 执行 plan and 新建会话 set lastUsedId; now saving a new issue marks the preset its
  // initial session used too (plan「风险与待定」). defaultExecution reads it only after the last new
  // issue's choice, so a new issue still starts from that choice.
  const opusHighChoice = { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } as const;

  it('上次新建 Issue 用了 Opus high（于是它成了最近用过的）：默认就是它', () => {
    expect(defaultExecution({ presets, lastUsedId: opusHigh.id }, entries, opusHighChoice)).toEqual(opusHighChoice);
  });

  it('之后执行 plan 用了 GPT-6.1 Sol（最近用过的换成它）：新 Issue 仍从上次新建 Issue 的选择开始', () => {
    expect(defaultExecution({ presets, lastUsedId: solXhigh.id }, entries, opusHighChoice)).toEqual(opusHighChoice);
  });
});

describe('跟随卡下面的小字 followNote（大字是「跟随」）', () => {
  it('跟随谁：去掉开头的「跟随」', () => {
    expect(followNote('跟随提示词页')).toBe('提示词页');
  });

  it('不以「跟随」开头的照写', () => {
    expect(followNote('与执行相同')).toBe('与执行相同');
    expect(followNote('跟随最新的 Opus')).toBe('最新的 Opus');
  });
});

describe('档位条有几格 effortLevel', () => {
  it('low 到 max 是 1 到 5 格', () => {
    expect(['low', 'medium', 'high', 'xhigh', 'max'].map(effortLevel)).toEqual([1, 2, 3, 4, 5]);
  });

  it('没写 effort 或不认识的 effort：0，不画档位条', () => {
    expect(effortLevel(null)).toBe(0);
    expect(effortLevel(undefined)).toBe(0);
    expect(effortLevel('ultra')).toBe(0);
  });
});

describe('跟随最新版本：不带版本号的名字现在是哪个模型（kb/plans/2026-12-23-issue-default-model/index.md）', () => {
  /** A device that has Opus 5.6 beside 5.5; the server says which one opus is. */
  const newer = (efforts = ['low', 'medium', 'high', 'xhigh', 'max']): AgentEntry[] => {
    const agents = agentDirectory();
    const opus = agents[0]!.inspection!.models[0]!;
    agents[0]!.inspection!.models.push({ ...opus, id: 'claude-opus-5-6', displayName: 'Opus 5.6', efforts });
    agents[0]!.latest = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-5' };
    return agents;
  };
  const sonnet = { agent: 'claude', model: 'sonnet', effort: null } as const;

  it('按 Server 说的找；写了版本的就是那个版本；这台设备没有的找不到', () => {
    expect(modelOf(newer(), BUILT_IN_EXECUTION)?.id).toBe('claude-opus-5-6');
    expect(modelOf(newer(), sonnet)?.id).toBe('claude-sonnet-5-5');
    expect(modelOf(newer(), { agent: 'claude', model: 'claude-opus-5-5', effort: null })?.id).toBe('claude-opus-5-5');
    const none = newer();
    delete none[0]!.latest;
    expect(modelOf(none, BUILT_IN_EXECUTION)).toBeUndefined();
    expect(missingModel(none, BUILT_IN_EXECUTION)).toBe(true);
    expect(missingModel(newer(), BUILT_IN_EXECUTION)).toBe(false);
  });

  it('开会话时的样子：具体的模型，xhigh 不在就取最高一档，没有档位就不写', () => {
    const now = (efforts?: string[]) => currentSelection(newer(efforts), BUILT_IN_EXECUTION);
    expect(now()).toEqual({ agent: 'claude', model: 'claude-opus-5-6', effort: 'xhigh' });
    expect(now(['low', 'high'])).toEqual({ agent: 'claude', model: 'claude-opus-5-6', effort: 'high' });
    expect(now([])).toEqual({ agent: 'claude', model: 'claude-opus-5-6', effort: null });
  });

  it('只有默认那一份会换档位：用户自己选的 effort 照旧；写了版本的、目录还没读到的原样', () => {
    expect(currentSelection(newer(['low', 'high']), { ...BUILT_IN_EXECUTION, effort: 'max' }).effort).toBe('max');
    const fixed = { agent: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' } as const;
    expect(currentSelection(newer(), fixed)).toEqual(fixed);
    expect(currentSelection(undefined, BUILT_IN_EXECUTION)).toEqual(BUILT_IN_EXECUTION);
  });

  it('执行、合并这些弹层里认得出是哪个 preset，写出来、存成 preset 的都是具体的模型', () => {
    const top = { ...opusHigh, id: 'pre_56', model: 'claude-opus-5-6', modelName: 'Opus 5.6', effort: 'xhigh' };
    expect(presetOf([...presets, top], BUILT_IN_EXECUTION, newer())).toBe(top);
    expect(resolvedSelection(newer(), sonnet)).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'medium' });
    expect(selectionText(BUILT_IN_EXECUTION, newer())).toBe('Claude 订阅 · claude-opus-5-6 · xhigh');
  });

  it('当前：写这台设备上现在的版本；读到目录之前写「最新的 Opus」，不写版本号', () => {
    const follow = { label: '跟随最新的 Opus', current: BUILT_IN_EXECUTION };
    expect(currentText(follow, newer())).toBe('当前：Claude 订阅 · Opus 5.6 · xhigh');
    expect(currentText(follow, undefined)).toBe('当前：Claude 订阅 · 最新的 Opus · xhigh');
    expect(modelLabel(sonnet, undefined)).toBe('最新的 Sonnet');
  });

  it('只写配置、不读目录的地方：agentLine 写「最新的 Opus」「最新的 Sonnet」，别家的模型名不动', () => {
    expect(agentLine('claude', 'opus', 'xhigh')).toBe('Claude 订阅 · 最新的 Opus · xhigh');
    expect(agentLine('claude', 'sonnet', null)).toBe('Claude 订阅 · 最新的 Sonnet · 默认');
    expect(agentLine('codex', 'opus', null)).toBe('Codex · opus · 默认');
  });

  it('上次新建 Issue 选了跟随：新 Issue 仍然跟随，不变成现在正好相同的那个 preset', () => {
    const top = { ...opusHigh, id: 'pre_56', model: 'claude-opus-5-6', modelName: 'Opus 5.6', effort: 'xhigh' };
    const state = { presets: [top, solXhigh], lastUsedId: solXhigh.id };
    const last = { ...BUILT_IN_EXECUTION, provider: 'subscription' as const };
    expect(defaultExecution(state, newer(), last)).toEqual(last);
    // An Opus without xhigh runs it at its highest, so the choice holds there too.
    expect(defaultExecution(state, newer(['low', 'high']), last)).toEqual(last);
  });
});

describe('卡片上的模型名 modelLabel', () => {
  it('preset：存 preset 时记下的显示名', () => {
    expect(modelLabel(solXhigh, entries)).toBe('GPT-6.1 Sol');
    expect(modelLabel({ ...opusHigh, modelName: 'Opus（旧名）' }, entries)).toBe('Opus（旧名）');
  });

  it('自定义和跟随：设备模型目录里的显示名', () => {
    expect(modelLabel({ agent: 'claude', model: 'claude-sonnet-5-5', effort: 'low' }, entries)).toBe('Sonnet 5.5');
  });

  it('都没有（目录里没有这个模型、目录还没读到、preset 没记显示名）：模型的 id', () => {
    expect(modelLabel({ agent: 'claude', model: 'retired', effort: null }, entries)).toBe('retired');
    expect(modelLabel({ agent: 'claude', model: 'claude-sonnet-5-5', effort: null }, undefined)).toBe(
      'claude-sonnet-5-5',
    );
    expect(modelLabel({ ...opusHigh, model: 'retired', modelName: '' }, entries)).toBe('retired');
  });
});

describe('短的写法 shortText（「已移除 …」「当前：…」）', () => {
  it('模型名 · effort，不写 Agent', () => {
    expect(shortText(solXhigh, entries)).toBe('GPT-6.1 Sol · xhigh');
  });

  it('preset 没写 effort：写「默认」，不按目录补', () => {
    expect(shortText({ ...opusHigh, effort: null }, entries)).toBe('Claude 订阅 · Opus 5.5 · 默认');
  });

  it('不是 preset 的选择：没写 effort 时是模型的默认 effort', () => {
    expect(shortText({ agent: 'claude', model: 'claude-sonnet-5-5', effort: null }, entries)).toBe(
      'Claude 订阅 · Sonnet 5.5 · medium',
    );
  });
});

describe('这台设备上有没有这个模型 missingModel', () => {
  it('目录里有：不算没有', () => {
    expect(missingModel(entries, solXhigh)).toBe(false);
  });

  it('目录里这个 Agent 没有这个模型：设备没有', () => {
    expect(missingModel(entries, { agent: 'codex', model: 'gpt-6-codex', effort: 'high' })).toBe(true);
  });

  it('不知道（目录还没读到，或这个 Agent 的检查失败、什么也没留下）：不说没有', () => {
    expect(missingModel(undefined, solXhigh)).toBe(false);
    const failed = agentDirectory();
    failed[1]!.inspection = null;
    expect(missingModel(failed, solXhigh)).toBe(false);
  });
});

/** Six presets as the server sorts them: the one used last first. */
const six: AgentPreset[] = [
  { ...opusHigh, id: 'p1', usedAt: '2026-11-16T10:00:00.000Z' },
  { ...solXhigh, id: 'p2', usedAt: '2026-11-16T09:00:00.000Z' },
  { ...opusHigh, id: 'p3', effort: 'max', usedAt: '2026-11-15T10:00:00.000Z' },
  { ...opusHigh, id: 'p4', model: 'claude-sonnet-5-5', modelName: 'Sonnet 5.5', effort: 'medium', usedAt: null },
  { ...solXhigh, id: 'p5', effort: 'low', usedAt: null },
  { ...opusHigh, id: 'p6', effort: 'low', usedAt: null },
];
const ids = (list: AgentPreset[]) => list.map((preset) => preset.id);
/** A row with room for `n` cards of 100px and the gaps between them, every card 100px wide. */
const cols = (n: number) => ({ room: n * (100 + ROW_GAP) - ROW_GAP, widthOf: () => 100 });
/** Each card as wide as given by its id (f for 跟随, custom), 100px when not given. */
const sized = (widths: Record<string, number>) => (card: RowCard) =>
  widths[card.kind === 'preset' ? card.preset.id : card.kind === 'follow' ? 'f' : 'custom'] ?? 100;
const pick = (preset: AgentPreset) => ({ agent: preset.agent, model: preset.model, effort: preset.effort });
/** What the row draws, short: f for 跟随, a preset's id, custom; the chosen one starred. */
const drawn = (row: ReturnType<typeof rowCards>) =>
  row.cards.map(
    (card) =>
      (card.kind === 'follow' ? 'f' : card.kind === 'preset' ? card.preset.id : 'custom') + (card.chosen ? '*' : ''),
  );

describe('顺序在选择组件出现时定下来 stableOrder', () => {
  it('第一次读到：照 Server 排好的顺序', () => {
    expect(stableOrder(undefined, ids(six))).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
  });

  it('再读一次，Server 那边换了顺序（别处刚用过 p5）：仍是原来的顺序', () => {
    const order = stableOrder(undefined, ids(six));
    const resorted = [six[4]!, ...six.slice(0, 4), six[5]!];
    expect(inOrder(stableOrder(order, ids(resorted)), resorted).map((p) => p.id)).toEqual(ids(six));
  });

  it('别处存了新 preset：加在已有的后面', () => {
    const order = stableOrder(undefined, ids(six));
    const fresh = { ...opusHigh, id: 'p7', effort: 'medium' };
    const next = [fresh, ...six];
    expect(inOrder(stableOrder(order, ids(next)), next).map((p) => p.id)).toEqual([...ids(six), 'p7']);
  });

  it('移除的去掉；撤销后回到原来的位置', () => {
    const order = stableOrder(undefined, ids(six));
    const without = six.filter((p) => p.id !== 'p2');
    const removed = stableOrder(order, ids(without));
    expect(inOrder(removed, without).map((p) => p.id)).toEqual(['p1', 'p3', 'p4', 'p5', 'p6']);
    // The server puts it back where its use says; the picker, where it was.
    const restored = [...without, six[1]!];
    expect(inOrder(stableOrder(removed, ids(restored)), restored).map((p) => p.id)).toEqual(ids(six));
  });

  it('第一次读到的是空的：之后存的按存的先后排', () => {
    const order = stableOrder(undefined, []);
    expect(stableOrder(stableOrder(order, ['p1']), ['p2', 'p1'])).toEqual(['p1', 'p2']);
  });
});

describe('等宽字体下一段字多宽 textWidth', () => {
  it('拉丁字符每个 0.616em（Overpass Mono 的字宽 1232 / 2000）', () => {
    expect(textWidth('Opus 5.5', 12)).toBeCloseTo(8 * 0.616 * 12);
    expect(textWidth('xhigh', 11)).toBeCloseTo(5 * 0.616 * 11);
  });

  it('中文和全角标点每个 1em（落到系统的中文字体）', () => {
    expect(textWidth('跟随', 12)).toBe(24);
    expect(textWidth('与执行相同', 11)).toBe(55);
    expect(textWidth('Opus（旧名）', 10)).toBeCloseTo(4 * 6.16 + 4 * 10);
  });

  it('空的是 0', () => {
    expect(textWidth('', 12)).toBe(0);
  });
});

describe('模型名前的 logo 多宽 markWidth', () => {
  it('Anthropic 1em、OpenAI 0.8615em、Antigravity 0.8136em、Pi 0.7563em；不认识的 Agent 不画 logo，0', () => {
    expect(markWidth('claude')).toBe(1);
    expect(markWidth('codex')).toBe(0.8615);
    expect(markWidth('agy')).toBe(0.8136);
    expect(markWidth('pi')).toBe(0.7563);
    expect(markWidth('gemini')).toBe(0);
  });
});

/** What the picker hands cardFace: the directory, the follow card's label, the presets read. */
const face = { entries, followLabel: '跟随提示词页', known: true };

describe('卡片上画什么 cardFace', () => {
  it('preset：logo、存的显示名、effort 和它的档位条', () => {
    expect(cardFace({ kind: 'preset', preset: solXhigh, chosen: false }, face)).toEqual({
      agent: 'codex',
      name: 'GPT-6.1 Sol',
      second: 'xhigh',
      gauge: 'xhigh',
      notes: [],
      missing: false,
      full: 'Codex · gpt-6.1-sol · xhigh',
    });
  });

  it('preset 没写 effort：写「默认」，不画档位条', () => {
    expect(cardFace({ kind: 'preset', preset: { ...opusHigh, effort: null }, chosen: false }, face)).toMatchObject({
      second: '默认',
      gauge: null,
    });
  });

  it('不是 preset 的选择：presets 读到以后才标「自定义」；没写 effort 时是模型的默认', () => {
    const selection = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null } as const;
    expect(cardFace({ kind: 'custom', selection, chosen: true }, face)).toMatchObject({
      agent: 'claude',
      name: 'Sonnet 5.5',
      second: 'medium',
      gauge: 'medium',
      notes: ['自定义'],
    });
    expect(cardFace({ kind: 'custom', selection, chosen: true }, { ...face, known: false }).notes).toEqual([]);
  });

  it('设备没有这个模型：标「设备没有」', () => {
    const gone = { ...solXhigh, model: 'gpt-6-codex', modelName: 'GPT-6 Codex' };
    expect(cardFace({ kind: 'preset', preset: gone, chosen: false }, face)).toMatchObject({
      missing: true,
      notes: ['设备没有'],
    });
  });

  it('带 Provider 的 preset 写出来；Provider 不在这里选时小字只剩 effort', () => {
    const card = { kind: 'preset', preset: { ...opusHigh, provider: 'subscription' }, chosen: false } as const;
    expect(cardFace(card, face)).toMatchObject({ second: '订阅 · high' });
    expect(cardFace(card, { ...face, providerLocked: true })).toMatchObject({
      second: 'high',
      full: 'Claude Code · claude-opus-5-5 · high',
    });
  });

  it('跟随：大字「跟随」、小字跟谁，没有 logo 和档位条', () => {
    expect(cardFace({ kind: 'follow', chosen: true }, face)).toEqual({
      name: '跟随',
      second: '提示词页',
      gauge: null,
      notes: [],
      missing: false,
      full: '跟随提示词页',
    });
  });
});

describe('卡片多宽 cardWidth（等宽字体，宽度只看字符数）', () => {
  // No directory where the model is not in the fixture's, so that no card is tagged 设备没有.
  const bare = { ...face, entries: undefined };
  const presetFace = (preset: AgentPreset) => cardFace({ kind: 'preset', preset, chosen: false }, bare);
  const astra = { ...solXhigh, model: 'gpt-6-astra', modelName: 'GPT-6-Astra' };

  it('名称行（logo、间距、名称）和第二行取宽的，加上左右内边距 8px 和边框', () => {
    // 12 + 0.3 × 12 + 8 × 0.616 × 12 = 74.736; + 8 × 2 + 1 × 2
    expect(cardWidth(presetFace({ ...opusHigh, effort: 'xhigh' }), false)).toBe(93);
    // 0.8615 × 12 + 3.6 + 11 × 7.392 = 95.25; + 18
    expect(cardWidth(presetFace({ ...astra, effort: 'xhigh' }), false)).toBe(114);
  });

  it('窄的组件：名称 11px、左右内边距 6px', () => {
    // 11 + 3.3 + 8 × 0.616 × 11 = 68.508; + 6 × 2 + 2
    expect(cardWidth(presetFace(opusHigh), true)).toBe(83);
  });

  it('第二行比名称宽时按第二行：「跟随」卡跟的是「与执行相同」', () => {
    const follow = cardFace({ kind: 'follow', chosen: false }, { ...face, followLabel: '与执行相同' });
    // 「跟随」24px，第二行 5 × 11 = 55px
    expect(cardWidth(follow, false)).toBe(55 + 18);
  });

  it('标签算在第二行里：档位条 21、间距 6、effort，再加 6 的间距和标签（内边距 8、边框 2）', () => {
    const custom = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'max' } as const;
    // 21 + 6 + 3 × 6.776 + 6 + 10 + 3 × 11 = 96.328，比名称行的 89.52 宽
    expect(cardWidth(cardFace({ kind: 'custom', selection: custom, chosen: true }, face), false)).toBe(115);
  });

  it('名称超过 20 个字符（显示的是模型 id）：按 20 个字符封顶，名称在卡里折行', () => {
    const named = (model: string) =>
      cardFace({ kind: 'custom', selection: { agent: 'claude', model, effort: 'high' }, chosen: true }, bare);
    expect(cardWidth(named('x'.repeat(30)), false)).toBe(cardWidth(named('x'.repeat(20)), false));
    expect(cardWidth(named('x'.repeat(19)), false)).toBeLessThan(cardWidth(named('x'.repeat(20)), false));
  });
});

describe('一行给卡片多宽 rowRoom，「更多」多宽 moreWidth', () => {
  it('有 preset：减去「更多」和它前面的间距；没有 preset 就没有「更多」，整行都给卡片', () => {
    expect(rowRoom(640, true)).toBe(640 - 52 - ROW_GAP);
    expect(rowRoom(360, false)).toBe(360);
  });

  it('以 480 为界：窄的「更多」44，宽的 52', () => {
    expect(narrowRow(479)).toBe(true);
    expect(narrowRow(480)).toBe(false);
    expect(moreWidth(479)).toBe(44);
    expect(moreWidth(480)).toBe(52);
  });
});

describe('外层按宽度放几张 rowCards（每张按自己的宽度，从左往右放到放不下为止）', () => {
  // #87 的截图里的 6 个 preset。目录不认得这几个模型，所以不给目录，免得都标成「设备没有」。
  const shot: AgentPreset[] = [
    { id: 'opus', agent: 'claude', model: 'claude-opus-5-5', modelName: 'Opus 5.5', effort: 'xhigh', usedAt: null },
    { id: 'fable', agent: 'claude', model: 'claude-fable-5-2', modelName: 'Fable 5.2', effort: 'high', usedAt: null },
    {
      id: 'sonnet',
      agent: 'claude',
      model: 'claude-sonnet-5-5',
      modelName: 'Sonnet 5.5',
      effort: 'xhigh',
      usedAt: null,
    },
    { id: 'astraX', agent: 'codex', model: 'gpt-6-astra', modelName: 'GPT-6-Astra', effort: 'xhigh', usedAt: null },
    { id: 'astraM', agent: 'codex', model: 'gpt-6-astra', modelName: 'GPT-6-Astra', effort: 'medium', usedAt: null },
    { id: 'haiku', agent: 'claude', model: 'claude-haiku-5-5', modelName: 'Haiku 5.5', effort: 'low', usedAt: null },
  ];
  /** The row of a picker this wide, its cards as wide as cardWidth says. */
  const pickerOf = (width: number) => ({
    room: rowRoom(width, true),
    widthOf: (card: RowCard) => cardWidth(cardFace(card, { ...face, entries: undefined }), narrowRow(width)),
    entries: undefined,
  });

  it('截图里的合并对话框（约 640 宽）：露出 5 张，「更多」+1', () => {
    const row = rowCards({ presets: shot, value: pick(shot[0]!), follow: false, ...pickerOf(640) });
    expect(drawn(row)).toEqual(['opus*', 'fable', 'sonnet', 'astraX', 'astraM']);
    expect(row.hidden).toBe(1);
  });

  it('手机上新 Issue 的「模型配置」（390 宽的屏幕上 332 宽）：名称都不超过 9 个字符时露出 3 张', () => {
    const short = [shot[0]!, shot[1]!, shot[5]!, shot[2]!, shot[3]!];
    const row = rowCards({ presets: short, value: pick(short[0]!), follow: false, ...pickerOf(332) });
    expect(drawn(row)).toEqual(['opus*', 'fable', 'haiku']);
    expect(row.hidden).toBe(2);
  });

  it('放到放不下为止：后面更窄的那张不越过放不下的那张补进来', () => {
    const widthOf = sized({ p1: 100, p2: 200, p3: 50 });
    const row = rowCards({ presets: six, value: null, follow: false, room: 300, widthOf, entries });
    expect(drawn(row)).toEqual(['p1']);
    expect(row.hidden).toBe(5);
  });

  it('选中的比被顶替的宽、放不下：再让出前面一张，选中的仍在最后', () => {
    const widthOf = sized({ p1: 60, p2: 60, p3: 60, p4: 60, p6: 120 });
    const row = rowCards({
      presets: six,
      value: pick(six[5]!),
      follow: false,
      room: 4 * 60 + 3 * ROW_GAP,
      widthOf,
      entries,
    });
    expect(drawn(row)).toEqual(['p1', 'p2', 'p6*']);
    expect(row.hidden).toBe(3);
  });

  it('选中的比被顶替的窄：只顶替最后一张，不多放一张', () => {
    const widthOf = sized({ p6: 40 });
    const row = rowCards({ presets: six, value: pick(six[5]!), follow: false, ...cols(4), widthOf, entries });
    expect(drawn(row)).toEqual(['p1', 'p2', 'p3', 'p6*']);
  });

  it('全部放得下、还有空：「自定义」放在它们后面；放不下时才顶替最后一张', () => {
    const custom = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'low' } as const;
    const two = six.slice(0, 2);
    const roomy = rowCards({ presets: two, value: custom, follow: false, ...cols(4), entries });
    expect(drawn(roomy)).toEqual(['p1', 'p2', 'custom*']);
    expect(roomy.hidden).toBe(0);
    const tight = rowCards({ presets: two, value: custom, follow: false, ...cols(2), entries });
    expect(drawn(tight)).toEqual(['p1', 'custom*']);
    expect(tight.hidden).toBe(1);
  });

  it('宽度是 0（还没量到）：至少 1 张；有跟随时跟随和选中的都在，跟随不让出', () => {
    expect(
      drawn(rowCards({ presets: six, value: pick(six[2]!), follow: false, room: 0, widthOf: () => 100, entries })),
    ).toEqual(['p3*']);
    expect(drawn(rowCards({ presets: six, value: null, follow: true, room: 0, widthOf: () => 100, entries }))).toEqual([
      'f*',
      'p1',
    ]);
    const wide = sized({ p5: 400 });
    expect(
      drawn(rowCards({ presets: six, value: pick(six[4]!), follow: true, room: 0, widthOf: wide, entries })),
    ).toEqual(['f', 'p5*']);
  });

  it('「更多」+N 只数 preset：跟随和「自定义」不算', () => {
    const custom = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'low' } as const;
    const row = rowCards({ presets: six, value: custom, follow: true, ...cols(4), entries });
    expect(drawn(row)).toEqual(['f', 'p1', 'p2', 'custom*']);
    expect(row.hidden).toBe(4);
  });
});

describe('一行放几张 rowFit（手机两列两行，issue 80 方案 A）', () => {
  it('手机（视口窄于 640px）：不看组件多宽、名称多长，四格', () => {
    for (const [width, widthOf] of [
      [342, () => 100],
      [288, () => 1000],
      [0, () => 10],
    ] as const) {
      const row = rowCards({
        presets: six,
        value: pick(six[0]!),
        follow: false,
        ...rowFit(width, true, true, widthOf),
        entries,
      });
      expect(drawn(row)).toEqual(['p1*', 'p2', 'p3', 'p4']);
      expect(row.hidden).toBe(2);
    }
  });

  it('桌面照旧一行，按卡片自己的宽度放到放不下为止', () => {
    const widthOf = () => 100;
    expect(rowFit(614, true, false, widthOf)).toEqual({ room: rowRoom(614, true), widthOf });
    const row = rowCards({
      presets: six,
      value: pick(six[0]!),
      follow: false,
      ...rowFit(614, true, false, widthOf),
      entries,
    });
    expect(drawn(row)).toEqual(['p1*', 'p2', 'p3', 'p4', 'p5']);
  });

  it('手机上「跟随」占第一格，后面三张 preset', () => {
    const row = rowCards({ presets: six, value: null, follow: true, ...rowFit(342, true, true, () => 100), entries });
    expect(drawn(row)).toEqual(['f*', 'p1', 'p2', 'p3']);
    expect(row.hidden).toBe(3);
  });

  it('手机上选中的排得靠后：顶替第四格', () => {
    const row = rowCards({
      presets: six,
      value: pick(six[5]!),
      follow: false,
      ...rowFit(342, true, true, () => 100),
      entries,
    });
    expect(drawn(row)).toEqual(['p1', 'p2', 'p3', 'p6*']);
  });
});

describe('手机上卡片下面那一整条「全部 preset N」右边写什么 moreBarNote', () => {
  it('收着：还有几个没露出来；都露出来了写「展开」', () => {
    expect(moreBarNote(false, 6)).toBe('还有 6 个');
    expect(moreBarNote(false, 0)).toBe('展开');
  });

  it('展开着：收起', () => {
    expect(moreBarNote(true, 6)).toBe('收起');
    expect(moreBarNote(true, 0)).toBe('收起');
  });
});

describe('外层画哪几张卡片 rowCards', () => {
  it('按最近使用的顺序放满这一行，还有几个没露出来', () => {
    const row = rowCards({ presets: six, value: pick(six[0]!), follow: false, ...cols(4), entries });
    expect(drawn(row)).toEqual(['p1*', 'p2', 'p3', 'p4']);
    expect(row.hidden).toBe(2);
    expect(rowCards({ presets: six, value: pick(six[0]!), follow: false, ...cols(3), entries }).hidden).toBe(3);
  });

  it('全部都露出来：没有剩下的', () => {
    const row = rowCards({ presets: six, value: pick(six[1]!), follow: false, ...cols(8), entries });
    expect(drawn(row)).toEqual(['p1', 'p2*', 'p3', 'p4', 'p5', 'p6']);
    expect(row.hidden).toBe(0);
  });

  it('选中的不在外层（从清单里选了靠后的）：顶替最后一张，前面的卡片不动', () => {
    const row = rowCards({ presets: six, value: pick(six[5]!), follow: false, ...cols(4), entries });
    expect(drawn(row)).toEqual(['p1', 'p2', 'p3', 'p6*']);
    expect(row.hidden).toBe(2);
  });

  it('没写 effort 的选择：按模型的默认 effort 认出是哪个 preset', () => {
    const row = rowCards({
      presets: six,
      value: { agent: 'claude', model: 'claude-opus-5-5', effort: null },
      follow: false,
      ...cols(4),
      entries,
    });
    expect(drawn(row)).toEqual(['p1*', 'p2', 'p3', 'p4']);
  });

  it('值不对应任何 preset（细选里只用于这一行，或 preset 被移除）：「自定义」顶替最后一张', () => {
    const custom = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'low' } as const;
    const row = rowCards({ presets: six, value: custom, follow: false, ...cols(4), entries });
    expect(drawn(row)).toEqual(['p1', 'p2', 'p3', 'custom*']);
    expect(row.cards[3]).toMatchObject({ kind: 'custom', selection: custom });
    expect(row.hidden).toBe(3);
  });

  it('有跟随：第一张是跟随，跟随时选中它', () => {
    const row = rowCards({ presets: six, value: null, follow: true, ...cols(4), entries });
    expect(drawn(row)).toEqual(['f*', 'p1', 'p2', 'p3']);
    expect(row.hidden).toBe(3);
  });

  it('有跟随、选了靠后的 preset：跟随仍是第一张，选中的顶替最后一张', () => {
    const row = rowCards({ presets: six, value: pick(six[4]!), follow: true, ...cols(3), entries });
    expect(drawn(row)).toEqual(['f', 'p1', 'p5*']);
    expect(row.hidden).toBe(4);
  });

  it('只放得下 1 张：选中的那张；有跟随时跟随和选中的都在', () => {
    expect(drawn(rowCards({ presets: six, value: pick(six[2]!), follow: false, ...cols(1), entries }))).toEqual([
      'p3*',
    ]);
    expect(drawn(rowCards({ presets: six, value: pick(six[2]!), follow: true, ...cols(1), entries }))).toEqual([
      'f',
      'p3*',
    ]);
  });

  it('还没有 preset：只有当前值一张；跟随时只有跟随；什么都没选又没有跟随就没有卡片', () => {
    const custom = { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } as const;
    const empty = rowCards({ presets: [], value: custom, follow: false, ...cols(4), entries });
    expect(drawn(empty)).toEqual(['custom*']);
    expect(empty.hidden).toBe(0);
    expect(drawn(rowCards({ presets: [], value: null, follow: true, ...cols(4), entries }))).toEqual(['f*']);
    expect(drawn(rowCards({ presets: [], value: null, follow: false, ...cols(4), entries }))).toEqual([]);
  });

  it('什么都没选又没有跟随（执行 plan 的默认还没读到）：照常放 preset，哪张都不选中', () => {
    const row = rowCards({ presets: six, value: null, follow: false, ...cols(4), entries });
    expect(drawn(row)).toEqual(['p1', 'p2', 'p3', 'p4']);
  });
});

type RowInput = Omit<Parameters<typeof rowCards>[0], 'pin'>;

/**
 * The row as the picker keeps it while shown: each draw hands on what holds the last place (`pin`)
 * from the draw before, as AgentPicker keeps it in its state. A draw takes what changed since.
 */
function shownPicker(start: RowInput) {
  let input = start;
  let pin: RowPin | undefined;
  return (change: Partial<RowInput> = {}) => {
    input = { ...input, ...change };
    const row = rowCards({ ...input, pin });
    pin = row.pin;
    return row;
  };
}

describe('外层的卡片在选择组件出现时定下来 rowCards(…, pin)', () => {
  // live, 2026-11-16 (tmp/2026-11-12-model-picker/screenshots/user-live-0*): the new issue form opened
  // on Opus 5.5 xhigh, fifth in the order, so it took the fourth card's place. Clicking GPT-6-Astra
  // xhigh turned the fourth card back into GPT-6-Astra medium. A click on the row only chooses.
  const live: AgentPreset[] = [
    {
      id: 'fable',
      agent: 'claude',
      model: 'claude-fable-5-2',
      modelName: 'Fable 5.2',
      effort: 'high',
      usedAt: '2026-11-16T10:16:48.289Z',
    },
    {
      id: 'astraX',
      agent: 'codex',
      model: 'gpt-6-astra',
      modelName: 'GPT-6-Astra',
      effort: 'xhigh',
      usedAt: '2026-11-16T10:16:00.000Z',
    },
    {
      id: 'sonnet',
      agent: 'claude',
      model: 'claude-sonnet-5-5',
      modelName: 'Sonnet 5.5',
      effort: 'xhigh',
      usedAt: '2026-11-16T10:15:50.000Z',
    },
    {
      id: 'astraM',
      agent: 'codex',
      model: 'gpt-6-astra',
      modelName: 'GPT-6-Astra',
      effort: 'medium',
      usedAt: '2026-11-16T10:15:35.809Z',
    },
    { id: 'opus', agent: 'claude', model: 'claude-opus-5-5', modelName: 'Opus 5.5', effort: 'xhigh', usedAt: null },
    { id: 'opus5', agent: 'claude', model: 'claude-opus-5', modelName: 'Opus 5', effort: 'high', usedAt: null },
  ];
  const byId = (list: AgentPreset[], id: string) => pick(list.find((preset) => preset.id === id)!);

  it('用户的两步：打开时 Opus 顶替第 4 张；点 GPT-6-Astra xhigh、再点 Fable 5.2，外层都不变', () => {
    const draw = shownPicker({ presets: live, value: byId(live, 'opus'), follow: false, ...cols(4), entries });
    expect(drawn(draw())).toEqual(['fable', 'astraX', 'sonnet', 'opus*']);
    expect(drawn(draw({ value: byId(live, 'astraX') }))).toEqual(['fable', 'astraX*', 'sonnet', 'opus']);
    expect(drawn(draw({ value: byId(live, 'fable') }))).toEqual(['fable*', 'astraX', 'sonnet', 'opus']);
    expect(draw().hidden).toBe(2);
  });

  it('什么都没变的时候交回同一个 pin（组件存在 state 里，不会一直重画）', () => {
    const draw = shownPicker({ presets: six, value: pick(six[5]!), follow: false, ...cols(4), entries });
    const first = draw().pin;
    expect(first).toEqual({ kind: 'preset', id: 'p6' });
    expect(draw({ value: pick(six[0]!) }).pin).toBe(first);
    expect(draw().pin).toBe(first);
  });

  it('从清单选了不在外层的：占进最后一格，之后一直留着；直到下一次从清单选了别的不在外层的', () => {
    const draw = shownPicker({ presets: six, value: pick(six[0]!), follow: false, ...cols(4), entries });
    expect(drawn(draw())).toEqual(['p1*', 'p2', 'p3', 'p4']);
    expect(drawn(draw({ value: pick(six[5]!) }))).toEqual(['p1', 'p2', 'p3', 'p6*']);
    expect(drawn(draw({ value: pick(six[1]!) }))).toEqual(['p1', 'p2*', 'p3', 'p6']);
    expect(drawn(draw({ value: pick(six[4]!) }))).toEqual(['p1', 'p2', 'p3', 'p5*']);
    // p4 left the row when p6 took its place: from the list, it takes the last place in turn.
    expect(drawn(draw({ value: pick(six[3]!) }))).toEqual(['p1', 'p2', 'p3', 'p4*']);
    expect(drawn(draw({ value: pick(six[0]!) }))).toEqual(['p1*', 'p2', 'p3', 'p4']);
  });

  it('从清单选了已经在外层的：只是选中，最后一格还是原来那张', () => {
    const draw = shownPicker({ presets: six, value: pick(six[5]!), follow: false, ...cols(4), entries });
    draw();
    expect(drawn(draw({ value: pick(six[1]!) }))).toEqual(['p1', 'p2*', 'p3', 'p6']);
  });

  it('「自定义」（细选里只用于这一行）：占进最后一格；点了别的卡片它还在，点回去又选中它', () => {
    const custom = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'low' } as const;
    const draw = shownPicker({ presets: six, value: pick(six[0]!), follow: false, ...cols(4), entries });
    draw();
    expect(drawn(draw({ value: custom }))).toEqual(['p1', 'p2', 'p3', 'custom*']);
    const away = draw({ value: pick(six[1]!) });
    expect(drawn(away)).toEqual(['p1', 'p2*', 'p3', 'custom']);
    expect(away.cards[3]).toMatchObject({ kind: 'custom', selection: custom, chosen: false });
    expect(drawn(draw({ value: custom }))).toEqual(['p1', 'p2', 'p3', 'custom*']);
  });

  it('「自定义」存为 preset（或细选里存为 preset）：新 preset 加在顺序最后，就是最后一格那张', () => {
    const custom = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'low' } as const;
    const draw = shownPicker({ presets: six, value: custom, follow: false, ...cols(4), entries });
    expect(drawn(draw())).toEqual(['p1', 'p2', 'p3', 'custom*']);
    const saved = [...six, { ...opusHigh, ...custom, id: 'p7', modelName: 'Sonnet 5.5', usedAt: null }];
    expect(drawn(draw({ presets: saved }))).toEqual(['p1', 'p2', 'p3', 'p7*']);
    expect(drawn(draw({ value: pick(six[0]!) }))).toEqual(['p1*', 'p2', 'p3', 'p7']);
    // It is a preset now: removed while not chosen, it leaves the row, no 自定义 left behind.
    expect(drawn(draw({ presets: six }))).toEqual(['p1*', 'p2', 'p3', 'p4']);
  });

  it('移除最后一格那张（选中的）：变成「自定义」；撤销后回到最后一格', () => {
    const draw = shownPicker({ presets: six, value: pick(six[5]!), follow: false, ...cols(4), entries });
    draw();
    const without = six.filter((preset) => preset.id !== 'p6');
    expect(drawn(draw({ presets: without }))).toEqual(['p1', 'p2', 'p3', 'custom*']);
    expect(drawn(draw({ presets: six }))).toEqual(['p1', 'p2', 'p3', 'p6*']);
  });

  it('移除最后一格那张（没选中）：后面的补上来；撤销后它回到最后一格', () => {
    const draw = shownPicker({ presets: six, value: pick(six[5]!), follow: false, ...cols(4), entries });
    draw();
    draw({ value: pick(six[0]!) });
    const without = six.filter((preset) => preset.id !== 'p6');
    expect(drawn(draw({ presets: without }))).toEqual(['p1*', 'p2', 'p3', 'p4']);
    expect(drawn(draw({ presets: six }))).toEqual(['p1*', 'p2', 'p3', 'p6']);
  });

  it('有跟随：点「跟随」、点外层别的卡片，最后一格都不退回去', () => {
    const draw = shownPicker({ presets: six, value: pick(six[4]!), follow: true, ...cols(3), entries });
    expect(drawn(draw())).toEqual(['f', 'p1', 'p5*']);
    expect(drawn(draw({ value: null }))).toEqual(['f*', 'p1', 'p5']);
    expect(drawn(draw({ value: pick(six[0]!) }))).toEqual(['f', 'p1*', 'p5']);
  });

  it('打开时 presets 还没读到（只有一张当前值）：读到以后它是 preset，照样顶替最后一张，不留「自定义」', () => {
    const draw = shownPicker({ presets: [], value: pick(six[5]!), follow: false, ...cols(4), entries });
    expect(drawn(draw())).toEqual(['custom*']);
    expect(drawn(draw({ presets: six }))).toEqual(['p1', 'p2', 'p3', 'p6*']);
    expect(drawn(draw({ value: pick(six[0]!) }))).toEqual(['p1*', 'p2', 'p3', 'p6']);
  });

  it('打开时值没写 effort、目录还没读到：读到以后认出是外层第 1 张，最后一格不留「自定义」', () => {
    const bare = { agent: 'claude', model: 'claude-opus-5-5', effort: null } as const;
    const draw = shownPicker({ presets: six, value: bare, follow: false, ...cols(4), entries: undefined });
    expect(drawn(draw())).toEqual(['p1', 'p2', 'p3', 'custom*']);
    expect(drawn(draw({ entries }))).toEqual(['p1*', 'p2', 'p3', 'p4']);
    expect(drawn(draw({ value: pick(six[1]!) }))).toEqual(['p1', 'p2*', 'p3', 'p4']);
  });

  it('变窄了，选中的被挤出去：它顶替最后一张，选中的总看得见', () => {
    const draw = shownPicker({ presets: six, value: pick(six[5]!), follow: false, ...cols(4), entries });
    draw();
    draw({ value: pick(six[2]!) });
    expect(drawn(draw(cols(3)))).toEqual(['p1', 'p2', 'p3*']);
    expect(drawn(draw(cols(2)))).toEqual(['p1', 'p3*']);
  });
});

describe('Pi 的模型（kb/plans/2026-12-25-pi-support）', () => {
  const pi = [...agentDirectory().filter(({ agent }) => agent !== 'pi'), piEntry()];
  const piOpus = { agent: 'pi', model: 'anthropic/claude-opus-5-6', effort: 'high' } as const;
  const piPreset: AgentPreset = {
    ...piOpus,
    id: 'pre_pi',
    modelName: 'Claude Opus 5.6',
    usedAt: '2026-12-25T10:00:00.000Z',
  };

  it('有标记的地方只写模型名，只有文字的地方前面写 Pi，和 Claude Code 的 Opus 分得开', () => {
    expect(modelLabel(piOpus, pi)).toBe('Claude Opus 5.6');
    expect(shortText(piOpus, pi)).toBe('Pi · Claude Opus 5.6 · high');
    expect(shortText(piPreset, undefined, true)).toBe('Pi · Claude Opus 5.6 · high');
    expect(currentText({ label: '跟随配置文件', current: piOpus }, pi, true)).toBe('当前：Pi · Claude Opus 5.6 · high');
    expect(presetText(piPreset, true)).toBe('Pi · anthropic/claude-opus-5-6 · high');
  });

  it('新建 Issue 不默认用 Pi：最近用过的是 Pi 的组合时，用它之前用过的那个别家的', () => {
    const used = (preset: AgentPreset, usedAt: string) => ({ ...preset, usedAt });
    const opus = used(opusHigh, '2026-12-23T10:00:00.000Z');
    const sol = used({ ...solXhigh, effort: 'high' }, '2026-12-24T10:00:00.000Z');
    const chosen = { agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' };
    for (const presets of [
      [piPreset, sol, opus, { ...opusHigh, id: 'pre_never', effort: 'low' }],
      [opus, sol, piPreset],
    ])
      expect(defaultExecution({ presets, lastUsedId: piPreset.id }, pi)).toEqual(chosen);
    expect(defaultExecution({ presets: [piPreset], lastUsedId: piPreset.id }, pi)).toEqual(BUILT_IN_EXECUTION);
    expect(defaultExecution({ presets: [piPreset, opusHigh], lastUsedId: piPreset.id }, undefined)).toEqual(
      BUILT_IN_EXECUTION,
    );
  });
});
