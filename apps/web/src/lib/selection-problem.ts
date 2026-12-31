import type { AgentEntry, AgentSelection } from './api/types.ts';
import { beingChecked } from './agent-directory.ts';
import { currentSelection, latestName, modelOf } from './agent-picker.ts';
import { deviceErrorWords, inner, lead } from './device-error.ts';
import { agentLabel, modelInWords } from './labels.ts';
import { directoryEntry, providerOf } from './claude-provider.ts';

// Why a choice of agent, model and effort cannot start on the device, checked against the device's
// model directory (GET /api/devices/:id/agents). An entry whose check failed is stale and carries the
// error, which is said first: before, every failed check read 设备离线或目录已过期, a privacy prompt
// and a timeout alike (ri-tcc-explore 第 2 节). Stale alone is an older "yes" that is being asked again
// (beingChecked): the choice goes by it, as the Server's start does. The page never says 目录 alone: it is the 模型目录 (kb/docs/glossary.md).

/** What a choice of a halted Claude says, as the other places that refuse it while halted do. */
const CLAUDE_HALTED = 'Claude 已暂停，等待保护解除后手动恢复';
/** How the user checks the device again: the button beside the full choice (AgentSelector, AgentPicker). */
const RECHECK = '点「刷新模型目录」';

export interface SelectionOptions {
  /** The choice runs in plan mode: the agent has to have it. */
  planMode?: boolean;
  /** No effort is a choice of its own (the model's default), as for the side agent. */
  effortOptional?: boolean;
  /** The name of the device the choice runs on; 设备 when not known. */
  device?: string;
  /** Where the API key is set, as deviceErrorWords has it. */
  agentsPage?: string;
}

export interface SelectionProblem {
  /** What stops the choice: one sentence, which the places that repeat it say alone. */
  text: string;
  /** What to do about it, said where the choice is made (AgentSelector, AgentPicker). */
  hint?: string;
  /** Shown under it as it is: the locations a privacy prompt holds, or the inspection's raw error text. */
  detail?: string;
  /** What is wrong is the device's model directory, which 刷新模型目录 may change; not the choice itself. */
  recheck: boolean;
}

/** Why the choice cannot start on the device, undefined when it can. */
export function selectionIssue(
  entries: AgentEntry[] | undefined,
  value: AgentSelection | null,
  { planMode = false, effortOptional = false, device, agentsPage = 'Agents 页' }: SelectionOptions = {},
): SelectionProblem | undefined {
  const choice = (text: string): SelectionProblem => ({ text, recheck: false });
  const directory = (text: string, more: { hint?: string; detail?: string } = {}): SelectionProblem => ({
    text,
    recheck: true,
    ...(more.hint ? { hint: more.hint } : {}),
    ...(more.detail ? { detail: more.detail } : {}),
  });
  if (!value) return choice('请选择 Agent、模型和 effort。');
  if (!entries) return choice('正在读取设备的 Agent 和模型…');
  const api = providerOf(value) === 'api';
  const entry = directoryEntry(entries, value);
  if (!entry && api) return choice(`Claude API 需要可用的 API Key。请到 ${agentsPage}配置。`);
  if (!entry) return choice('这台设备没有所选 Agent。');
  const agent = agentLabel(entry.agent);
  if (entry.error?.code === 'claude_halted') return choice(CLAUDE_HALTED);
  if (entry.error) {
    const { code, message } = entry.error;
    const words = deviceErrorWords(entry.error, { device, retry: RECHECK, agent: entry.agent, agentsPage });
    if (!words) return directory(`${lead(device)}上检查 ${agent} 失败（${code}）：${message}`);
    return directory(`${words.title}${code === 'internal_error' ? '（internal_error）' : ''}。`, words);
  }
  const info = entry.inspection;
  if (!info) return directory(`暂时读不到${inner(device)}的模型目录，请${RECHECK}。`);
  const absent =
    (!info.installed || !info.authenticated) &&
    (!info.error || ['agent_not_found', 'agent_not_authenticated'].includes(info.error.code));
  if (entry.agent === 'pi' && absent)
    return info.installed
      ? directory('Pi 还没有登录任何供应商。', { hint: `在设备的终端运行 pi，输入 /login 登录，再${RECHECK}。` })
      : directory('这台设备没有装 Pi。', {
          hint: `装好以后在终端运行 pi，输入 /login 登录一家供应商，再${RECHECK}。`,
        });
  if (entry.agent === 'agy' && absent)
    return directory(info.installed ? 'Antigravity 未登录。' : '这台设备未安装 Antigravity。', {
      hint: (info.installed ? '' : '安装 Antigravity CLI 后，') + '在设备的终端运行 agy login，再' + RECHECK + '。',
    });
  if (info.error)
    return directory(info.error.message, info.error.code === 'internal_error' ? {} : { detail: info.error.detail });
  if (!info.installed) return directory(`${lead(device)}上没有安装 ${agent}。`);
  if (!info.authenticated)
    return api
      ? directory(`Claude API 在${inner(device)}上尚未就绪，请${RECHECK}。`)
      : directory(`请先在${inner(device)}上登录 ${agent}，再${RECHECK}。`);
  if (planMode && !entry.capabilities.planMode) return choice('所选 Agent 不支持规划模式，请关闭该模式或更换 Agent。');
  const model = modelOf(entries, value);
  if (!model) {
    if (!value.model) return choice('请选择模型。');
    if (beingChecked(entry))
      return directory('正在核对这个模型…', { hint: `上次的模型目录里没有它，正在后台重查。一直没有结果就${RECHECK}。` });
    const name = latestName(value) ?? modelInWords(value.agent, value.model);
    return directory(`所选模型不可用：${name}。请选择其他模型，或${RECHECK}。`);
  }
  const effort = currentSelection(entries, value).effort ?? model.defaultEffort;
  if (model.efforts.length && !effort && !effortOptional) return choice('无法确定默认 effort，请明确选择。');
  if (effort && !model.efforts.includes(effort)) return choice(`所选模型不支持 effort：${effort}。`);
  return undefined;
}

/** What stops the choice, without what to do: for the places that repeat it beside a picker that says more. */
export function selectionProblem(
  entries: AgentEntry[] | undefined,
  value: AgentSelection | null,
  options: SelectionOptions = {},
): string | undefined {
  return selectionIssue(entries, value, options)?.text;
}
