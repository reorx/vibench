import type { SetupStep, SetupStepStatus } from '@vibench/http';
import { describe, expect, it } from 'vitest';
import type { AgentEntry } from '../src/lib/api/types.ts';
import {
  afterFirstRun,
  agentRow,
  agentsFoot,
  appFoot,
  cardWords,
  firstStep,
  folded,
  type GuideAgent,
  projectFault,
  firstAsk,
  STEP_IDS,
  stepIcon,
  wholePath,
} from '../src/lib/setup-guide.ts';

const steps = (...statuses: SetupStepStatus[]): SetupStep[] =>
  STEP_IDS.map((id, i) => ({ id, status: statuses[i] ?? 'todo' }));

describe('停在哪一步', () => {
  it('第一个没做的；跳过的不停；都做完停在最后一步', () => {
    expect(firstStep(steps())).toBe('permissions');
    expect(firstStep(steps('skipped', 'done', 'todo', 'done'))).toBe('defaults');
    expect(firstStep(steps('done', 'done', 'done', 'done', 'done', 'done'))).toBe('app');
    expect(firstStep(steps('done', 'done', 'done', 'done', 'done', 'done', 'done'))).toBe('app');
  });

  it('图标：没做是空方框，正在看的是半满，做完和跳过不受正在看影响', () => {
    expect(stepIcon('todo', false)).toBe('todo');
    expect(stepIcon('todo', true)).toBe('doing');
    expect(stepIcon('done', true)).toBe('done');
    expect(stepIcon('skipped', true)).toBe('dropped');
  });

  it('首页卡片写明差哪几步', () => {
    expect(cardWords({ steps: steps('skipped', 'done', 'done', 'done'), remaining: 3 })).toEqual({
      title: '设置还差 3 步',
      text: '添加第一个 Project，跑第一个 Coordinator，安装 App',
    });
  });
});

type Inspection = NonNullable<AgentEntry['inspection']>;
function entry(agent: GuideAgent, inspection: Partial<Inspection> | null, rest: Partial<AgentEntry> = {}): AgentEntry {
  return {
    agent,
    provider: agent === 'claude' ? 'subscription' : null,
    canRunCoordinator: true,
    capabilities: { planMode: true, questions: true, side: true },
    inspection: inspection && { agent, installed: true, authenticated: true, models: [], ...inspection },
    checkedAt: null,
    stale: false,
    ...rest,
  };
}
const rowOf = (agent: GuideAgent, ...entries: AgentEntry[]) => agentRow(agent, entries, 'Atlas');

describe('第 2 步的一行', () => {
  it('还没查到；可用时写版本和账号', () => {
    expect(agentRow('codex', undefined, 'Atlas').state).toBe('checking');
    const ready = entry('claude', { version: '2.1.212', account: { label: 'me', plan: 'Max 订阅' } });
    expect(rowOf('claude', ready)).toMatchObject({ state: 'ready', meta: '2.1.212 · me · Max 订阅', runs: true });
    expect(rowOf('codex', entry('codex', {}))).toMatchObject({ state: 'ready', runs: true });
    const shut = entry('agy', {}, { canRunCoordinator: false });
    expect(rowOf('agy', shut)).toMatchObject({ state: 'ready', runs: false });
  });

  it('没装、没登录，包括检查用错误来说的', () => {
    expect(rowOf('codex', entry('codex', { installed: false })).state).toBe('missing');
    expect(rowOf('codex', entry('codex', { authenticated: false })).state).toBe('logged_out');
    const notFound = { code: 'agent_not_found', message: 'no codex' };
    expect(rowOf('codex', entry('codex', { installed: false, authenticated: false, error: notFound })).state).toBe(
      'missing',
    );
    const loggedOut = { code: 'agent_not_authenticated', message: 'not logged in' };
    expect(rowOf('codex', entry('codex', { authenticated: false, error: loggedOut })).state).toBe('logged_out');
  });

  it('只有 Claude 的 API Key：单独一种，不能运行 Coordinator；Key 不能用时还是没登录', () => {
    const subscription = entry('claude', { authenticated: false });
    const key = entry('claude', {}, { provider: 'api' });
    expect(rowOf('claude', key, subscription)).toMatchObject({ state: 'api_key', runs: false });
    const bad = entry('claude', null, { provider: 'api', error: { code: 'claude_api_key_missing', message: '' } });
    expect(rowOf('claude', subscription, bad).state).toBe('logged_out');
  });

  it.each([
    ['privacy_pending', 'privacy'],
    ['privacy_denied', 'privacy'],
    ['claude_halted', 'paused'],
    ['agent_timeout', 'unanswered'],
    ['command_timeout', 'unanswered'],
  ])('%s：说不出登录没有，也不说没登录', (code, state) => {
    const row = rowOf('claude', entry('claude', null, { error: { code, message: 'raw' } }));
    expect(row.state).toBe(state);
    expect(row.reason).toBeTruthy();
  });
});

describe('第 2 步的底部', () => {
  const ready = rowOf('claude', entry('claude', {}));
  const codex = rowOf('codex', entry('codex', {}, { canRunCoordinator: false }));
  const missing = rowOf('agy', entry('agy', { installed: false }));
  const checking = agentRow('agy', undefined, 'Atlas');
  it('有一个能运行 Coordinator 就能继续，不等还在查的', () => {
    expect(agentsFoot([ready, checking])).toEqual({ why: '', ready: true });
  });
  it('能用的都还不能运行 Coordinator；一个都没有；还在查', () => {
    expect(agentsFoot([codex, missing])).toEqual({ why: '还不能运行 Coordinator，请再登录一个。', ready: false });
    expect(agentsFoot([missing]).why).toBe('至少登录一个 Agent 才能继续。');
    expect(agentsFoot([missing, checking]).why).toContain('正在检查');
  });
  it('没装的：有别的能用才收成一行', () => {
    expect(folded(missing, [ready, missing])).toBe(true);
    expect(folded(missing, [missing, checking])).toBe(false);
  });
});

describe('第 5 步', () => {
  it('位置太大时原样显示 Server 给出的原因，不提供初始化命令', () => {
    const message = '不能把整个个人文件夹作为项目。\n请选择具体文件夹。';
    expect(projectFault({ code: 'path_too_broad', message }, 'Atlas')).toEqual({ text: message });
    expect(projectFault({ code: 'not_a_git_repo', message: 'raw' }, 'Atlas')).toEqual({ text: 'raw' });
  });
  it('其他失败：没有这个文件夹、在等授权，别的用 Server 的原文', () => {
    expect(projectFault({ code: 'path_not_found', message: 'raw' }, 'Atlas').text).toContain('「Atlas」上没有');
    const privacy = { code: 'privacy_pending', message: 'raw', detail: '/x: waiting for permission' };
    expect(projectFault(privacy, 'Atlas').text).toContain('允许');
    expect(projectFault({ code: 'project_exists', message: '已经添加过了' }, 'Atlas')).toEqual({
      text: '已经添加过了',
    });
  });
  it('只收完整路径和 ~/ 开头的', () => {
    expect(['/a', '~/a'].every(wholePath)).toBe(true);
    expect(['a/b', '~a', '', './a'].some(wholePath)).toBe(false);
  });
});

describe('第一个 Coordinator 跑通以后', () => {
  const ran = (...before: SetupStepStatus[]) => steps(...before, 'done');
  it('只差第 7 步：说是最后一步，按钮直接去', () => {
    expect(afterFirstRun({ steps: ran('done', 'done', 'done', 'skipped', 'done'), remaining: 1 })).toEqual({
      text: '还剩最后一步：安装 App。',
      act: '去最后一步',
      step: 'app',
    });
  });
  it('前面跳着走、还差别的：不说是最后一步，去第一个没做的', () => {
    expect(afterFirstRun({ steps: ran('todo', 'done', 'done', 'done', 'done'), remaining: 2 })).toEqual({
      text: '设置还差 2 步：定好系统授权，安装 App。',
      act: '接着设置',
      step: 'permissions',
    });
  });
});

describe('第 7 步的底部', () => {
  const at = (app: SetupStepStatus, phone: SetupStepStatus = 'done') =>
    steps('done', 'done', 'done', phone, 'done', 'done', app);
  it('前面都做完了：没装是「先不装，完成设置」，装好了是「完成设置」', () => {
    expect(appFoot(at('todo'), false)).toEqual({ label: '先不装，完成设置', next: undefined });
    expect(appFoot(at('todo'), true)).toEqual({ label: '完成设置', next: undefined });
    expect(appFoot(at('done'), true)).toEqual({ label: '完成设置', next: undefined });
  });
  it('前面还有没做完的：去第一个没做的', () => {
    expect(appFoot(at('todo', 'todo'), false)).toEqual({ label: '先不装', next: 'phone' });
    expect(appFoot(at('done', 'todo'), true)).toEqual({ label: '继续', next: 'phone' });
    expect(appFoot(at('skipped', 'todo'), false)).toEqual({ label: '继续', next: 'phone' });
  });
});

describe('第 6 步', () => {
  const config = '做完以后，告诉我 Coordinator 的配置文件在哪、现在每个角色用什么模型，再问我要不要改。';
  it('仓库保留原来的请求', () => {
    expect(firstAsk(true)).toBe('派一个 Worker 读一遍这个仓库，告诉我它是做什么的、怎么运行、怎么跑测试。不要改任何文件。\n' + config);
  });
  it('普通文件夹只问内容和组织方式', () => {
    expect(firstAsk(false)).toBe('派一个 Worker 看一遍这个文件夹，告诉我里面有些什么、是怎么组织的。不要改任何文件。\n' + config);
  });
});
