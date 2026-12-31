import { describe, expect, it } from 'vitest';
import type { AgentEntry, AgentSelection, ProtocolError } from '../src/lib/api/types.ts';
import { BUILT_IN_EXECUTION, defaultExecution, missingModel } from '../src/lib/agent-picker.ts';
import { missing } from '../src/lib/coordinator-models.ts';
import { selectionIssue, selectionProblem } from '../src/lib/selection-problem.ts';
import { agentDirectory, piEntry, piMissing } from '../src/storybook/fixtures.ts';

// Why a choice of agent, model and effort cannot start on the device (ri-tcc-explore 第 2、3 节). A
// failed check of the device's model directory comes back stale with an error: the error is said
// first, what it is and on which device (text), and what to do (hint), so that a timeout or a
// privacy prompt is no longer read as 设备离线. Stale alone is an older "yes" that is being checked
// again: a choice goes by it, as the server's start does. The picker shows the hint; the places that repeat the problem (不能启动：…, a
// folded follow-up row, a dialog's status line) only say what it is (selectionProblem).

const opus: AgentSelection = { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' };
const SETTINGS_JSON = '/Users/me/.claude/settings.json';
const IN_ICLOUD = '/Users/me/Library/Mobile Documents/com~apple~CloudDocs/share/settings.json';

/** The directory as the server answers once the check of `agent` failed: the models it had, stale, the error. */
function failed(error: ProtocolError, agent: AgentEntry['agent'] = 'claude'): AgentEntry[] {
  return agentDirectory().map((entry) => (entry.agent === agent ? { ...entry, stale: true, error } : entry));
}

const pending: ProtocolError = {
  code: 'privacy_pending',
  message: 'macOS is waiting for permission to access iCloud Drive',
  detail: `iCloud Drive, waiting for permission: ${SETTINGS_JSON} -> ${IN_ICLOUD}`,
};

describe('检查没答上来：先说原因，不再一律说设备离线', () => {
  it('Agent 超时（stale 且 agent_timeout）：哪台设备上的哪个 Agent 多少秒内没答复，可以刷新模型目录再试', () => {
    const entries = failed({ code: 'agent_timeout', message: 'claude inspection did not finish within 25 s' });
    const issue = selectionIssue(entries, opus, { device: 'Atlas' })!;
    expect(issue.text).toBe('Atlas 上的 Claude Code 25 秒内没有答复。');
    expect(issue.hint).toContain('再点「刷新模型目录」');
    expect(issue.hint).toContain('vibench logs dispatcher');
    expect(`${issue.text}${issue.hint}`).not.toContain('离线');
  });

  it('旧 Dispatcher 的超时（没写秒数）和 Codex：没有按时答复', () => {
    const entries = failed({ code: 'agent_timeout', message: 'Codex initialize cancelled' }, 'codex');
    const codex: AgentSelection = { agent: 'codex', model: 'gpt-6.1-sol', effort: 'medium' };
    expect(selectionProblem(entries, codex, { device: 'Atlas' })).toBe('Atlas 上的 Codex 没有按时答复。');
  });

  it('Server 等 Dispatcher 超时（command_timeout）：设备没有按时答复', () => {
    const entries = failed({ code: 'command_timeout', message: '等待 Dispatcher 答复超时' });
    expect(selectionProblem(entries, opus, { device: 'Atlas' })).toBe('Atlas 没有按时答复。');
  });

  it('设备离线（dispatcher_offline）：说设备离线，等它上线', () => {
    const entries = failed({ code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
    const issue = selectionIssue(entries, opus, { device: 'Atlas' })!;
    expect(issue.text).toBe('Atlas 离线。');
    expect(issue.hint).toContain('上线');
  });

  it('设备上的意外错误（internal_error）：说出错码和去哪看日志，旧 Dispatcher 送来的堆栈不显示', () => {
    const entries = failed({
      code: 'internal_error',
      message: 'Query closed before response received',
      detail: 'Error: Query closed before response received\n    at performCleanup (/$bunfs/root/vibench-dispatcher:33505:22)',
    });
    const issue = selectionIssue(entries, opus, { device: 'Atlas' })!;
    expect(issue.text).toBe('Atlas 上出了意外错误（internal_error）。');
    expect(issue.hint).toContain('vibench logs dispatcher');
    expect(`${issue.text}${issue.hint}`).not.toContain('performCleanup');
    expect(issue.detail).toBeUndefined();
  });

  it('不认识的错误码：设备、出错码和原始的 message', () => {
    const entries = failed({ code: 'agent_directory_changed', message: '设备已重新连接，请重试' });
    expect(selectionProblem(entries, opus, { device: 'Atlas' })).toBe(
      'Atlas 上检查 Claude Code 失败（agent_directory_changed）：设备已重新连接，请重试',
    );
  });

  it('Claude 保护暂停仍然先说暂停', () => {
    const entries = failed({ code: 'claude_halted', message: 'Claude 已暂停，等待保护解除后手动恢复', detail: '额度用完' });
    expect(selectionProblem(entries, opus, { device: 'Atlas' })).toBe('Claude 已暂停，等待保护解除后手动恢复');
  });
});

describe('在等隐私授权（privacy_pending）和被拒绝（privacy_denied）', () => {
  it('在等：哪台设备在等你允许 vibench 访问哪里，到那台 Mac 上点允许，弹框不见了去系统设置', () => {
    const issue = selectionIssue(failed(pending), opus, { device: 'Atlas' })!;
    expect(issue.text).toBe('Atlas 在等你允许 vibench 访问「iCloud 云盘」。');
    expect(issue.hint).toContain('到 Atlas 屏幕前');
    expect(issue.hint).toContain('点「允许」');
    expect(issue.hint).toContain('再点「刷新模型目录」');
    expect(issue.hint).toContain('系统设置 → 隐私与安全性 → 文件与文件夹');
    expect(`${issue.text}${issue.hint}`).not.toContain('离线');
  });

  it('重复说这个问题的地方（不能启动：…、折起的行、对话框的状态行）只说是什么问题，不带怎么做', () => {
    expect(selectionProblem(failed(pending), opus, { device: 'Atlas' })).toBe('Atlas 在等你允许 vibench 访问「iCloud 云盘」。');
  });

  it('detail 列出的位置翻成中文，一行一处，路径原样', () => {
    expect(selectionIssue(failed(pending), opus, { device: 'Atlas' })?.detail).toBe(
      `iCloud 云盘，在等授权：${SETTINGS_JSON} → ${IN_ICLOUD}`,
    );
  });

  it('被拒绝：设备上的 vibench 没有权限，去系统设置打开', () => {
    const denied: ProtocolError = {
      code: 'privacy_denied',
      message: 'macOS denied access to Documents',
      detail: 'Documents, denied: /Users/me/Documents/demo',
    };
    const issue = selectionIssue(failed(denied), opus, { device: 'Atlas' })!;
    expect(issue.text).toBe('Atlas 上的 vibench 没有访问「文稿」的权限。');
    expect(issue.hint).toContain('Atlas 的系统设置 → 隐私与安全性 → 文件与文件夹');
    expect(issue.detail).toBe('文稿，被拒绝：/Users/me/Documents/demo');
  });

  it('同时有在等的和被拒的：标题说在等的位置，两种都列出', () => {
    const both: ProtocolError = {
      code: 'privacy_pending',
      message: 'macOS is waiting for permission to access iCloud Drive',
      detail: `iCloud Drive, waiting for permission: ${SETTINGS_JSON} -> ${IN_ICLOUD}\nDesktop, denied: /Users/me/Desktop/notes`,
    };
    const issue = selectionIssue(failed(both), opus, { device: 'Atlas' })!;
    expect(issue.text).toContain('访问「iCloud 云盘」');
    expect(issue.text).not.toContain('「桌面」');
    expect(issue.detail?.split('\n')).toEqual([`iCloud 云盘，在等授权：${SETTINGS_JSON} → ${IN_ICLOUD}`, '桌面，被拒绝：/Users/me/Desktop/notes']);
  });

  it('没有 detail 时位置从 message 里取', () => {
    const bare: ProtocolError = { code: 'privacy_pending', message: 'macOS is waiting for permission to access iCloud Drive, Downloads' };
    expect(selectionProblem(failed(bare), opus, { device: 'Atlas' })).toContain('访问「iCloud 云盘」、「下载」');
  });

  it('不知道设备名时说「设备」', () => {
    expect(selectionProblem(failed(pending), opus)).toContain('设备在等你允许 vibench 访问「iCloud 云盘」');
  });
});

describe('只有 stale：上次能用，正在后台重查，照上次的判断', () => {
  const older = agentDirectory().map((entry) => ({ ...entry, stale: true }));
  const unheard = { agent: 'claude', model: 'claude-opus-5-6', effort: 'high' } as const;

  it('选的模型在旧的模型目录里：不拦', () => {
    expect(selectionIssue(older, opus)).toBeUndefined();
  });

  it('旧而有错：照旧拦并说原因', () => {
    expect(selectionProblem(failed(pending), opus)).toContain('设备在等你允许 vibench 访问');
  });

  it('选的模型不在旧的里：正在核对，不说没有；可以自己刷新', () => {
    expect(selectionIssue(older, unheard)).toMatchObject({ text: '正在核对这个模型…', recheck: true });
    expect(missingModel(older, unheard)).toBe(false);
    expect(missing(unheard, older)).toBe(false);
    // Checked now, it is not there.
    expect(selectionProblem(agentDirectory(), unheard)).toMatch(/^所选模型不可用/);
    expect(missingModel(agentDirectory(), unheard)).toBe(true);
    expect(missing(unheard, agentDirectory())).toBe(true);
  });

  it('新 Issue 没选过时沿用上次的选择：核对完之前不换成别的', () => {
    expect(defaultExecution(undefined, older, unheard)).toMatchObject(unheard);
    expect(defaultExecution(undefined, agentDirectory(), unheard)).toEqual(BUILT_IN_EXECUTION);
  });

  it('读不到模型目录：说是哪台设备的模型目录', () => {
    const entries = agentDirectory().map((entry) => ({ ...entry, inspection: null }));
    const problem = selectionProblem(entries, opus, { device: 'Atlas' })!;
    expect(problem).toContain('Atlas 的模型目录');
    expect(problem).not.toMatch(/(?<!模型)目录/);
  });
});

describe('哪些问题可以刷新模型目录', () => {
  it('设备的模型目录出了问题：recheck', () => {
    expect(selectionIssue(failed(pending), opus)?.recheck).toBe(true);
  });

  it('选择本身的问题和 Claude 保护暂停：不用刷新', () => {
    expect(selectionIssue(agentDirectory(), null)?.recheck).toBe(false);
    expect(selectionIssue(agentDirectory(), { ...opus, effort: 'xhigh' })?.recheck).toBe(false);
    const halted = failed({ code: 'claude_halted', message: 'Claude 已暂停，等待保护解除后手动恢复' });
    expect(selectionIssue(halted, opus)?.recheck).toBe(false);
  });

  it('能启动时没有问题', () => {
    expect(selectionIssue(agentDirectory(), opus)).toBeUndefined();
    expect(selectionProblem(agentDirectory(), opus, { planMode: true })).toBeUndefined();
  });

  it('规划模式和 effort 的选项照旧', () => {
    const noPlan = agentDirectory().map((entry) => ({ ...entry, capabilities: { ...entry.capabilities, planMode: false } }));
    expect(selectionProblem(noPlan, opus, { planMode: true })).toBe('所选 Agent 不支持规划模式，请关闭该模式或更换 Agent。');
    const noDefault = agentDirectory().map((entry) => ({
      ...entry,
      inspection: entry.inspection && { ...entry.inspection, models: entry.inspection.models.map(({ defaultEffort: _, ...model }) => model) },
    }));
    expect(selectionProblem(noDefault, { ...opus, effort: null })).toBe('无法确定默认 effort，请明确选择。');
    expect(selectionProblem(noDefault, { ...opus, effort: null }, { effortOptional: true })).toBeUndefined();
  });
});

describe('跟随最新的 Opus（kb/plans/2026-12-23-issue-default-model/index.md）', () => {
  it('这台设备有 Opus：能用；它没有 xhigh 时取最高一档，不算不支持', () => {
    expect(agentDirectory()[0]!.inspection!.models[0]!.efforts).not.toContain('xhigh');
    expect(selectionIssue(agentDirectory(), BUILT_IN_EXECUTION)).toBeUndefined();
  });

  it('用户自己选的 effort 仍然严格检查', () => {
    expect(selectionProblem(agentDirectory(), { ...BUILT_IN_EXECUTION, effort: 'ultra' })).toBe(
      '所选模型不支持 effort：ultra。',
    );
  });

  it('这台设备没有 Opus：写「最新的 Opus」，不写 opus', () => {
    const entries = agentDirectory();
    entries[0]!.inspection!.models.shift();
    delete entries[0]!.latest;
    expect(selectionProblem(entries, BUILT_IN_EXECUTION)).toBe(
      '所选模型不可用：最新的 Opus。请选择其他模型，或点「刷新模型目录」。',
    );
  });
});

describe('Pi 没装、没登录、没有这个模型', () => {
  const pi: AgentSelection = { agent: 'pi', model: 'anthropic/claude-opus-5-6', effort: 'high' };

  it('没装：说没有装，怎么装好以后登录', () => {
    expect(selectionIssue([piMissing()], pi)).toEqual({
      text: '这台设备没有装 Pi。',
      hint: '装好以后在终端运行 pi，输入 /login 登录一家供应商，再点「刷新模型目录」。',
      recheck: true,
    });
  });

  it('没登录：运行 pi 再输入 /login，不是 pi login', () => {
    const out = piEntry({
      authenticated: false,
      models: [],
      error: { code: 'agent_not_authenticated', message: 'no provider' },
    });
    expect(selectionIssue([out], pi)).toEqual({
      text: 'Pi 还没有登录任何供应商。',
      hint: '在设备的终端运行 pi，输入 /login 登录，再点「刷新模型目录」。',
      recheck: true,
    });
  });

  it('别的错误照原样说；没有这个模型时写明是 Pi 的', () => {
    const failed = piEntry({ installed: false, error: { code: 'agent_failed', message: 'pi exited (1)' } });
    expect(selectionProblem([failed], pi)).toBe('pi exited (1)');
    expect(selectionProblem([piEntry()], { ...pi, model: 'xai/grok-9' })).toBe(
      '所选模型不可用：Pi · xai/grok-9。请选择其他模型，或点「刷新模型目录」。',
    );
    expect(selectionProblem([piEntry()], pi)).toBeUndefined();
  });
});
