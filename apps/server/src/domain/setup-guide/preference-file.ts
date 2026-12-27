import { BUILTIN_PREFERENCE } from '@vibench/prompts';
import type { AgentId, ProtocolError } from '@vibench/protocol';
import { AppError, commandFailed } from '../../errors.ts';

/** The user reads it when they open the file; the parser and the Coordinator skip comments. */
const HEADER = `# Vibench 的 Coordinator 配置，对这台 Mac 上所有的 Project 生效。
# 管什么：Coordinator 和它派出的 Worker 各用什么模型、怎么分工。
# 怎么选：每一行从左到右，用第一个能用的模型。以后多登录一家，会自动用上。
# 怎么改：直接对 Coordinator 说，或者自己编辑这个文件。
# 删掉这个文件，就回到 Vibench 内置的配置。
`;

/** The settings of the checks, at their defaults and each a # away from being the file's. */
const CHECKS = `  # 工作时段：只在这些时段里看有没有 Flag 很久没更新、有没有交给你的文件你还没打开，按这台 Mac 的时间。写成 [] 就一直不看。
  # work_hours: ["09:00-13:00", "15:00-23:00"]
  # 定期检查：Task 或 Flag 停了多久，就让 Coordinator 看一下。单位是 m（分钟）、h（小时）、d（天）。
  # checks:
  #   task_after: 20m     # Task 多久没人做
  #   flag_every: 3h      # 在工作时段里，每隔多久看一遍 Flag
  #   file_every: 1h      # 在工作时段里，每隔多久看一遍你还没打开的文件
  #   mute_task_max: 24h  # Coordinator 觉得该等的 Task，一次最多多久不再提
  #   mute_flag_max: 7d   # Coordinator 觉得该留着的 Flag，一次最多多久不再提
`;

/** The one text a new ~/.agents/coordinator.yaml is written with, and what 看看内容 shows before that. */
export const PREFERENCE_TEXT = HEADER + BUILTIN_PREFERENCE.coordinator + CHECKS + BUILTIN_PREFERENCE.rest;

interface Choice {
  agent: AgentId;
  model: string;
  effort: string | null;
}

/** What 第 3 步 reads of GET /api/devices/:id/coordinator-preference. */
export interface DevicePreview {
  preference: {
    files: { scope: string; path: string; state: 'missing' | 'ok' | 'invalid' | 'unreadable'; problems: string[] }[];
  };
  agents: { agent: AgentId; login: 'ready' | 'not_installed' | 'not_logged_in' | 'unknown' }[];
  /** null: nothing the configuration names for the Coordinator can be used on the device. */
  models: { worker: Choice; roles: { name: string; choice: Choice }[] } | null;
}

interface Ports {
  preview: () => Promise<DevicePreview>;
  /** Makes a file on the device and never changes one (fs.create). */
  create: (path: string, content: string) => Promise<{ ok: true } | { ok: false; error: ProtocolError }>;
}

/** The device may have done it without our hearing: the file says. */
const UNHEARD = new Set(['command_timeout', 'dispatcher_disconnected']);

export const globalFile = ({ preference }: Pick<DevicePreview, 'preference'>) => preference.files.find(({ scope }) => scope === 'global')!;
const unreadable = (why: string) => new AppError(422, 'preference_unreadable', why);

/** Refuses a configuration the first Coordinator could not start with. */
function usable(read: DevicePreview): DevicePreview {
  const file = globalFile(read);
  if (file.state === 'unreadable') throw unreadable(`读不了 ${file.path}：${file.problems.join('；')}`);
  if (!read.models) throw new AppError(422, 'coordinator_model_unavailable', '设备上没有 Coordinator 能用的模型');
  return read;
}

/**
 * 「就用这些」: makes the configuration file when the device has none, and answers what is there after. One that is
 * there is the user's, right or wrong: never changed.
 */
export async function confirmDefaults({ preview, create }: Ports): Promise<DevicePreview> {
  const before = usable(await preview());
  const { path, state } = globalFile(before);
  if (state !== 'missing') return before;
  const made = await create(path, PREFERENCE_TEXT);
  const error = made.ok ? null : made.error;
  if (error && error.code !== 'file_exists' && !UNHEARD.has(error.code)) throw commandFailed(error);
  const after = usable(await preview());
  if (globalFile(after).state !== 'missing') return after;
  if (error && UNHEARD.has(error.code)) throw commandFailed(error);
  throw unreadable(`${path} 已经存在，但读不到内容。它可能是一个链接，指向的文件不在了`);
}

type IssueChoice = Choice & { agent: Exclude<AgentId, 'pi'> };
const runsIssues = (choice: Choice | undefined): choice is IssueChoice => !!choice && choice.agent !== 'pi';

/**
 * The agent of an Issue started on its own, where Claude is known not to be logged in: the built-in default is
 * Claude. An Issue does not run on Pi, so a choice of Pi is passed over. null: leave it. A Claude that only did not
 * answer is not replaced.
 */
export function issueDefault({ agents, models }: Pick<DevicePreview, 'agents' | 'models'>): IssueChoice | null {
  const claude = agents.find(({ agent }) => agent === 'claude')?.login;
  if (!models || (claude !== 'not_installed' && claude !== 'not_logged_in')) return null;
  const develop = models.roles.find(({ name }) => name === 'develop')?.choice;
  return [develop, models.worker].find(runsIssues) ?? null;
}
