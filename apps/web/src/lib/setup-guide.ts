import type { SetupGuide, SetupStep, SetupStepId, SetupStepStatus } from '@vibench/http';
import type { AgentEntry } from './api/types.ts';
import { deviceErrorWords, isPrivacyCode, privacyFault } from './device-error.ts';
import { AGENT_NAMES, accountText } from './devices.ts';

// What 设置向导 says and which step it stops at (kb/plans/2026-12-17-onboarding/setup-guide.md). Whether a step is
// done is the Server's word (GET /api/setup-guide); here it only becomes words, icons and buttons.

/** The steps' names, and how the home page's card says one is still to do. */
const STEPS: Record<SetupStepId, { name: string; missing: string }> = {
  permissions: { name: '系统授权', missing: '定好系统授权' },
  agents: { name: 'Agent', missing: '登录一个 Agent' },
  defaults: { name: '默认配置', missing: '确认默认配置' },
  phone: { name: '手机', missing: '连上手机' },
  project: { name: '第一个 Project', missing: '添加第一个 Project' },
  first_run: { name: '跑第一个 Coordinator', missing: '跑第一个 Coordinator' },
  app: { name: '安装 App', missing: '安装 App' },
};

export const STEP_IDS = Object.keys(STEPS) as SetupStepId[];

export const stepName = (id: SetupStepId) => STEPS[id].name;

/** Where the guide opens: the first step still to do, the last one when nothing is. */
export function firstStep(steps: readonly SetupStep[]): SetupStepId {
  return steps.find(({ status }) => status === 'todo')?.id ?? 'app';
}

export const stepStatus = ({ steps }: Pick<SetupGuide, 'steps'>, id: SetupStepId): SetupStepStatus =>
  steps.find((step) => step.id === id)?.status ?? 'todo';

/** The step in the address, if it is one. */
export function stepIn(value: string | null): SetupStepId | undefined {
  return STEP_IDS.find((id) => id === value);
}

export function neighbour(id: SetupStepId, by: 1 | -1): SetupStepId | undefined {
  return STEP_IDS[STEP_IDS.indexOf(id) + by];
}

/** The work page's task icons (.si-…): the step the user is on is half full until it is done or skipped. */
export function stepIcon(status: SetupStepStatus, current: boolean): 'done' | 'dropped' | 'doing' | 'todo' {
  if (status === 'done') return 'done';
  if (status === 'skipped') return 'dropped';
  return current ? 'doing' : 'todo';
}

export const STATUS_WORDS: Record<SetupStepStatus, string> = { todo: '没做', done: '已完成', skipped: '已跳过' };

/** The home page's card: how many steps are left and which. */
export function cardWords({ steps, remaining }: Pick<SetupGuide, 'steps' | 'remaining'>) {
  const left = steps.filter(({ status }) => status === 'todo').map(({ id }) => STEPS[id].missing);
  return { title: `设置还差 ${remaining} 步`, text: left.join('，') };
}

/** What the first Coordinator's page says is left once it answered, and where its button goes. */
export function afterFirstRun(guide: Pick<SetupGuide, 'steps' | 'remaining'>) {
  const step = firstStep(guide.steps);
  if (step === 'app') return { text: `还剩最后一步：${STEPS.app.missing}。`, act: '去最后一步', step };
  const { title, text } = cardWords(guide);
  return { text: `${title}：${text}。`, act: '接着设置', step };
}

// ---- 第 2 步：Agent ----

export const GUIDE_AGENTS = ['claude', 'codex', 'agy'] as const;
export type GuideAgent = (typeof GUIDE_AGENTS)[number];

type AgentState =
  | 'checking'
  | 'ready'
  /** Claude without a subscription login, with an API key that works: it runs Issues, not a Coordinator. */
  | 'api_key'
  | 'logged_out'
  | 'missing'
  /** Its files are where macOS asks first, so nothing about it can be told. */
  | 'privacy'
  | 'paused'
  | 'unanswered';

export interface GuideAgentRow {
  agent: GuideAgent;
  name: string;
  state: AgentState;
  /** Version and account, when it can be used. */
  meta: string;
  /** It is logged in and can run a Coordinator. */
  runs: boolean;
  /** Why nothing could be told, in the device's words. */
  reason?: string;
}

/** What is different when a Coordinator runs on it; Claude Code is what the others are compared with. */
export const COORDINATOR_NOTE: Partial<Record<GuideAgent, string>> = {
  codex: '用它运行 Coordinator 时，你写在 ~/.codex/AGENTS.md 里的个人说明也会被读到。',
  agy: '用它运行 Coordinator 时，额度用完不会自动接着跑，要你回来点「重试」。Neon 模型需要 Google AI Pro 或 Ultra。',
};

/** The errors of an inspection that did answer: not installed, not logged in. */
export const ANSWERED = ['agent_not_found', 'agent_not_authenticated'];

/** What the user runs in a terminal of the device to log an agent in. */
export const LOGIN: Record<GuideAgent, string> = { claude: 'claude', codex: 'codex login', agy: 'agy login' };

const usable = (entry: AgentEntry | undefined) =>
  !!entry?.inspection?.installed && entry.inspection.authenticated && !entry.error && !entry.inspection.error;

/**
 * One agent of the guide's second step. entries: its entries in the directory (Claude's subscription and
 * API ones), undefined while the first check is on its way.
 */
export function agentRow(
  agent: GuideAgent,
  entries: readonly AgentEntry[] | undefined,
  device: string | undefined,
): GuideAgentRow {
  const row = { agent, name: AGENT_NAMES[agent]!, meta: '', runs: false };
  if (!entries) return { ...row, state: 'checking' };
  const own = entries.filter((entry) => entry.agent === agent);
  const entry = own.find(({ provider }) => provider !== 'api');
  const inspection = entry?.inspection;
  const error = entry?.error ?? inspection?.error;
  if (error && !ANSWERED.includes(error.code)) {
    const reason = deviceErrorWords(error, { device, agent, retry: '重新检查' })?.title ?? error.message;
    const state = isPrivacyCode(error.code) ? 'privacy' : error.code === 'claude_halted' ? 'paused' : 'unanswered';
    return { ...row, state, reason };
  }
  if (!inspection) return { ...row, state: 'unanswered' };
  if (!inspection.installed || error?.code === 'agent_not_found') return { ...row, state: 'missing' };
  if (!usable(entry))
    return { ...row, state: usable(own.find(({ provider }) => provider === 'api')) ? 'api_key' : 'logged_out' };
  const meta = [inspection.version, inspection.account && accountText(inspection.account)].filter(Boolean).join(' · ');
  return { ...row, state: 'ready', meta, runs: entry!.canRunCoordinator };
}

export interface AgentsFoot {
  why: string;
  ready: boolean;
}

/** The bottom of the second step: one that can run a Coordinator is enough, whatever the others still do. */
export function agentsFoot(rows: readonly GuideAgentRow[]): AgentsFoot {
  if (rows.some(({ runs }) => runs)) return { why: '', ready: true };
  const some = rows.some(({ state }) => state === 'ready' || state === 'api_key');
  if (some) return { why: '还不能运行 Coordinator，请再登录一个。', ready: false };
  if (rows.some(({ state }) => state === 'checking')) return { why: '正在检查，有一个能用就能继续。', ready: false };
  return { why: '至少登录一个 Agent 才能继续。', ready: false };
}

/** An agent that is not installed takes one line once another can be used: nobody has to install all three. */
export const folded = (row: GuideAgentRow, rows: readonly GuideAgentRow[]) =>
  row.state === 'missing' && rows.some(({ state }) => state === 'ready' || state === 'api_key');

/** How long after a check the page coming back to the front asks again. */
export const RECHECK_AFTER_MS = 10_000;

// ---- 第 5 步：第一个 Project ----

export interface ProjectFault {
  text: string;
}

/** The project the first Coordinator starts in: the one added last on the guide's device. */
export function guideProject<P extends { deviceId: string; createdAt: string }>(
  projects: readonly P[] | undefined,
  deviceId: string | undefined,
): P | undefined {
  return projects
    ?.filter((project) => project.deviceId === deviceId)
    .reduce<P | undefined>((last, project) => (last && last.createdAt > project.createdAt ? last : project), undefined);
}

/** A path the Server takes: whole, or from the home directory. */
export const wholePath = (path: string) => /^~?\//.test(path);

/** Why the folder could not be added. */
export function projectFault(
  error: { code?: string; message: string; detail?: string | null },
  device: string | undefined,
): ProjectFault {
  if (error.code === 'path_too_broad') return { text: error.message };
  if (error.code === 'path_not_found')
    return { text: `「${device ?? '这台 Mac'}」上没有这个文件夹。看看路径有没有写错，再试一次。` };
  const privacy = privacyFault({ ...error, code: error.code ?? '' }, device, '试一次');
  if (privacy) return { text: `${privacy.title}。${privacy.hint}` };
  return { text: error.message };
}

// ---- 第 6 步 ----

/** This browser's note of the first Coordinator whose strip was closed after it answered. */
export const DONE_CLOSED_KEY = 'vibench.setup-guide.done-closed';

/** What the first Coordinator is asked, already written in the box; the user may change it. Sent as it is. */
export function firstAsk(git: boolean): string {
  const task = git
    ? '派一个 Worker 读一遍这个仓库，告诉我它是做什么的、怎么运行、怎么跑测试。不要改任何文件。'
    : '派一个 Worker 看一遍这个文件夹，告诉我里面有些什么、是怎么组织的。不要改任何文件。';
  return task + '\n做完以后，告诉我 Coordinator 的配置文件在哪、现在每个角色用什么模型，再问我要不要改。';
}

export const FIRST_ASK = firstAsk(true);

// ---- 第 7 步 ----

/** The button at the bottom of the last step, and the step it goes on to: the first one left, or home without one. */
export function appFoot(steps: readonly SetupStep[], installed: boolean): { label: string; next?: SetupStepId } {
  const next = steps.find(({ id, status }) => id !== 'app' && status === 'todo')?.id;
  const without = !installed && stepStatus({ steps: [...steps] }, 'app') === 'todo';
  if (next) return { label: without ? '先不装' : '继续', next };
  return { label: without ? '先不装，完成设置' : '完成设置', next };
}
