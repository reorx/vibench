import { describe, expect, it } from 'vitest';
import { agentLabel, backgroundStopNotice, modelInWords, backgroundStoppedLine, issueStatusDescription, issueStatusLabel, pausedLine, pendingInputLabel, serverMessageLine, startErrorReason, verdictLabel } from '../src/lib/labels.ts';

// Why a start did not happen, for the start errors that leave the issue as it was (PRD「启动时创建
// worktree」: 原因说明). The raw text from the server is shown as well; a code with no words of its
// own is shown by its raw text alone.

describe('启动没有发生的原因', () => {
  it.each([
    ['worktree_no_target', '项目目录不在任何分支上（detached HEAD），无法确定目标分支'],
    ['worktree_branch_exists', '任务分支已经存在，可能在终端里建过同名分支'],
    ['worktree_path_exists', 'worktree 的目录已被占用'],
    ['issue_device_locked', 'Issue 只能在项目主设备上执行，旧的子设备会话仅供查看'],
    ['worktree_missing', 'worktree 的目录不在了'],
    ['privacy_pending', 'macOS 在等你允许 vibench 访问受保护的位置'],
    ['privacy_denied', 'vibench 没有访问受保护位置的权限'],
    ['internal_error', '设备上出了意外错误'],
    ['agent_timeout', 'Agent 没有按时答复'],
    ['command_timeout', '设备没有按时答复'],
    ['agent_check_unanswered', '检查设备上的 Agent 时没有得到答复'],
    ['path_not_found', '项目目录或附件在设备上不存在'],
  ])('%s：%s', (code, reason) => {
    expect(startErrorReason(code)).toBe(reason);
  });

  it('其他错误码（git 的其他失败、启动失败）没有说法，照原始错误显示', () => {
    expect(startErrorReason('git_failed')).toBeUndefined();
    expect(startErrorReason('spawn_failed')).toBeUndefined();
  });
});

describe('Server 停掉后台任务的那一行', () => {
  const tasks = (...descriptions: string[]) => descriptions.map((description, index) => ({ taskId: `b${index}`, description }));

  it('孤儿：已结束的子 agent 留下的，写明停了哪条', () => {
    expect(backgroundStoppedLine({ reason: 'orphan', tasks: tasks('cat > tmp/walkthrough/report.md <<EOF') }))
      .toBe('停掉了已结束的子 agent 留下的后台任务：cat > tmp/walkthrough/report.md <<EOF');
  });

  it('超时：等了几分钟，停掉的任务用「；」隔开', () => {
    expect(backgroundStoppedLine({ reason: 'timeout', minutes: 20, tasks: tasks('pnpm build \\', 'pnpm test') }))
      .toBe('后台任务在回合结束后等了 20 分钟，已停止：pnpm build \\；pnpm test');
    expect(backgroundStoppedLine({ reason: 'timeout', minutes: 1, tasks: tasks('sleep 600') }))
      .toBe('后台任务在回合结束后等了 1 分钟，已停止：sleep 600');
  });

  it('没带分钟数的超时、不认识的原因、没有任务：不编造', () => {
    expect(backgroundStoppedLine({ reason: 'timeout', tasks: tasks('sleep 600') })).toBe('后台任务在回合结束后等得太久，已停止：sleep 600');
    expect(backgroundStoppedLine({ reason: 'later', tasks: tasks('sleep 600') })).toBe('Server 停掉了后台任务：sleep 600');
    expect(backgroundStoppedLine({ reason: 'orphan', tasks: [] })).toBe('停掉了已结束的子 agent 留下的后台任务');
  });
});

describe('待你处理上方后台任务超时的提示', () => {
  const tasks = (...descriptions: string[]) => descriptions.map((description, index) => ({ taskId: `b${index}`, description }));
  const at = '2026-11-19T14:34:19.749Z';

  it('写出等了几分钟、停了哪些任务，提醒结论可能受影响', () => {
    expect(backgroundStopNotice({ at, minutes: 20, tasks: tasks('Inspect the failed check detail') })).toBe(
      '这条会话的回合结束后，后台任务过了 20 分钟还没结束，Server 停掉了它们：Inspect the failed check detail。Agent 交回的结论可能受影响，请留意它的说明。',
    );
    expect(backgroundStopNotice({ at, minutes: 1, tasks: tasks('pnpm build \\', 'pnpm test') })).toContain('过了 1 分钟还没结束，Server 停掉了它们：pnpm build \\；pnpm test。');
  });

  it('旧的记录没有分钟数：写过了时限，不编造', () => {
    expect(backgroundStopNotice({ at, minutes: null, tasks: tasks('sleep 600') })).toContain('后台任务过了时限还没结束，Server 停掉了它们：sleep 600。');
  });

  it('任务太长截断；没有任务就不写冒号', () => {
    const long = backgroundStopNotice({ at, minutes: 20, tasks: tasks('x'.repeat(500)) });
    expect(long).toContain(`：${'x'.repeat(299)}…。`);
    expect(backgroundStopNotice({ at, minutes: 20, tasks: [] })).toContain('Server 停掉了它们。Agent');
  });
});

describe('会话暂停连接的那一行', () => {
  it('空闲超时释放：写明时限，整小时说小时，其余说分钟', () => {
    expect(pausedLine({ pausedBy: 'idle', idleMinutes: 60 })).toBe('会话暂停连接：空闲超过 1 小时，进程已释放。你回复时会自动恢复。');
    expect(pausedLine({ pausedBy: 'idle', idleMinutes: 120 })).toBe('会话暂停连接：空闲超过 2 小时，进程已释放。你回复时会自动恢复。');
    expect(pausedLine({ pausedBy: 'idle', idleMinutes: 90 })).toBe('会话暂停连接：空闲超过 90 分钟，进程已释放。你回复时会自动恢复。');
    expect(pausedLine({ pausedBy: 'idle', idleMinutes: 1 })).toBe('会话暂停连接：空闲超过 1 分钟，进程已释放。你回复时会自动恢复。');
  });

  it('你释放的、Dispatcher 重启留下的各一种说法；没带时限不编造', () => {
    expect(pausedLine({ pausedBy: 'manual' })).toBe('会话暂停连接：你释放了进程。你回复时会自动恢复。');
    expect(pausedLine({})).toBe('会话暂停连接：Dispatcher 重启时会话在等你，进程没有保留。你回复时会自动恢复。');
    expect(pausedLine({ pausedBy: 'idle' })).toBe('会话暂停连接：空闲超过时限，进程已释放。你回复时会自动恢复。');
  });
});

describe('Server 代发的消息在时间线上那一行', () => {
  it('后台任务超时：已送到、发送中、没送到各一种说法', () => {
    expect(serverMessageLine('background_timeout', 'delivered')).toBe('后台任务超时被停止，已让 Agent 收尾');
    expect(serverMessageLine('background_timeout', 'pending')).toBe('后台任务超时被停止，正在让 Agent 收尾…');
    expect(serverMessageLine('background_timeout', 'failed')).toBe('后台任务超时被停止，没能让 Agent 收尾');
  });

  it('其余照旧；不认识的 origin 照原样写出来', () => {
    expect(serverMessageLine('usage_limit_auto', 'delivered')).toBe('额度已重置，已让 Agent 继续');
    expect(serverMessageLine('auto_resume', 'unknown')).toBe('会话中断后已自动恢复，已让 Agent 继续');
    expect(serverMessageLine('later', 'delivered')).toBe('Server 代发了一条消息（later）');
  });

  it('Coordinator 的四种：换会话后的简报、开 Worker、Router 发来的、发给 Router 的一批', () => {
    expect(serverMessageLine('coordinator_brief', 'delivered')).toBe('换会话后的第一条输入：简报加当时要送的话');
    expect(serverMessageLine('coordinator_first_input', 'delivered')).toBe('开这个 Worker 时的第一条输入');
    expect(serverMessageLine('coordinator_router', 'delivered')).toBe('Coordinator 发来的话');
    expect(serverMessageLine('coordinator_batch', 'delivered')).toBe('发给 Coordinator 的一批话');
    expect(serverMessageLine('coordinator_brief', 'pending')).toBe('正在送：换会话后的第一条输入：简报加当时要送的话…');
    expect(serverMessageLine('coordinator_router', 'failed')).toBe('没有送到：Coordinator 发来的话');
    expect(serverMessageLine('coordinator_handback', 'delivered')).toBe('交回时程序发的');
  });
});

describe('验证结论的名字', () => {
  it('三种结论各有显示名，待你确认不原样显示 needs_user；不认识的照原样', () => {
    expect(['pass', 'fail', 'needs_user', 'later'].map(verdictLabel)).toEqual(['通过', '不通过', '待你确认', 'later']);
  });
});

describe('Issue 状态的名字', () => {
  it('待合并：worktree Issue 进了 To Merge，工作还没合进目标分支', () => {
    expect(issueStatusLabel('pending_merge')).toBe('待合并');
    expect(issueStatusDescription.pending_merge).toBe(
      '这个 worktree Issue 已经进入 To Merge，工作还没合进目标分支。点 Merge 开一条会话合并，合并成功后自动完成；合并没成时等你处理。',
    );
  });

  it('已完成：不说是谁验证的，确认通过和完成都记为 done', () => {
    expect(issueStatusDescription.done).toBe('已完成。会话进程已结束，会话记录照常可以读；可以重新打开。');
  });
});

describe('还没上时间线的输入（Session.pendingInputs）', () => {
  const input = { inputId: 'in_1', text: '继续', origin: null, createdAt: '2026-12-10T00:00:00Z', error: null };
  it('你发的：等设备回来，或没送到', () => {
    expect(pendingInputLabel({ ...input, state: 'waiting' })).toEqual({ who: '你', state: '等待设备接收' });
    expect(pendingInputLabel({ ...input, state: 'failed', error: '设备上的会话不在了' })).toEqual({ who: '你', state: '未送达' });
  });
  it('Server 代发的：说是哪一种代发', () => {
    expect(pendingInputLabel({ ...input, origin: 'background_timeout', state: 'waiting' })).toEqual({
      who: '后台任务超时被停止，正在让 Agent 收尾…',
      state: '等待设备接收',
    });
    expect(pendingInputLabel({ ...input, origin: 'background_timeout', state: 'failed' })).toEqual({
      who: '后台任务超时被停止，没能让 Agent 收尾',
      state: '未送达',
    });
  });
});

describe('Agent 和模型在只有文字的地方怎么写', () => {
  it('四种 Agent 各有名字，不认识的照原样', () => {
    const names = [undefined, 'claude', 'codex', 'agy', 'pi', 'future'].map(agentLabel);
    expect(names).toEqual(['Claude Code', 'Claude Code', 'Codex', 'Antigravity', 'Pi', 'future']);
  });

  it('只有 Pi 的模型前面写 Agent：它跑的是别家的模型，名字和别家的一样', () => {
    expect(modelInWords('pi', 'Claude Opus 5.6')).toBe('Pi · Claude Opus 5.6');
    expect(modelInWords('claude', 'Opus 5.6')).toBe('Opus 5.6');
    expect(modelInWords('codex', 'gpt-6.1-sol')).toBe('gpt-6.1-sol');
  });
});
