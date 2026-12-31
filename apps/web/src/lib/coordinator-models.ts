import { withColon, writtenProvider } from '@vibench/prompts';
import type {
  AgentEntry,
  CoordinatorEntryVNext,
  CoordinatorModelChoice,
  CoordinatorPreferredModel,
} from './api/types.ts';
import { beingChecked } from './agent-directory.ts';

export const MISSING_WORDS = '这台设备上没有';

type Problem = NonNullable<CoordinatorPreferredModel['problem']>;

const PROBLEM_WORDS: Record<Exclude<Problem, 'slash_effort'>, string> = {
  unknown_model: MISSING_WORDS,
  ambiguous_model: '名称对得上几个不同系列的模型',
  ambiguous_provider: 'Pi 里几家供应商都有，要写明哪一家，如 pi/anthropic/opus',
  unsupported_effort: '不支持这个 effort',
  agent_unavailable: 'Agent 不可用',
  catalog_unknown: '未取得模型列表',
  claude_only: '只能用 Claude',
  router_unsupported: '还不能运行 Coordinator',
};

/** Why a model written in a config file is passed over, by what is written there. */
export function problemWords(problem: Problem, text: string): string {
  if (problem === 'slash_effort') return `effort 要写在冒号后面，改成 ${withColon(text)}`;
  const provider = problem === 'unknown_model' && writtenProvider(text);
  return provider ? `Pi 没有登录 ${provider}，或者 ${provider} 没有这个型号` : PROBLEM_WORDS[problem];
}

/** The device is known not to have the choice. An Agent not read, not answered, being checked again or not logged in is unknown. */
export function missing(choice: CoordinatorModelChoice, directory: AgentEntry[] | undefined): boolean {
  const entry = directory?.find((entry) => entry.agent === choice.agent);
  const inspection = entry?.inspection;
  if (!inspection || inspection.error || beingChecked(entry)) return false;
  if (!inspection.installed) return true;
  if (!inspection.authenticated) return false;
  const model = inspection.models.find(({ id }) => id === choice.model);
  return !model || (choice.effort !== null && !model.efforts.includes(choice.effort));
}

type SystemContent = Extract<CoordinatorEntryVNext, { kind: 'system.event' }>['content'];
export type ModelsChanged = Extract<SystemContent, { event: 'models_changed' }>;
type ModelSkip = ModelsChanged['skipped'][number];

/** Under the record of changed models: what it does not touch. The link to the model page stands after it. */
export const MODELS_CHANGED_NOTE =
  '模型目录更新后改的：正在跑的 Worker 和 Coordinator 当前的会话不变，之后新开的 Worker、Coordinator 换会话以后才用新模型。';

/** What the words of a config file name now, a line each, with **bold** and `code`. A record cut short may lack any part. */
export function modelsChangedLines(content: ModelsChanged): string[] {
  const moved = (content.moved ?? []).map(({ alias, from, to }) =>
    from === null
      ? `**${alias}** 原来用不了，现在指向 \`${to}\``
      : `**${alias}** 的指向从 \`${from}\` 更新到了 \`${to}\``,
  );
  const lines = [...moved, ...(content.skipped ?? []).flatMap((skip) => skipLines(skip, content.preference))];
  return lines.length > 0 ? lines : ['模型目录变了'];
}

/** One entry out of use: a line for all who go on with the same one. */
function skipLines(skip: ModelSkip, preference: ModelsChanged['preference'] | undefined): string[] {
  const gone = `**${skip.text}** 用不了了：${skipReason(skip)}`;
  if (skip.usedBy.length === 0) return [`备用的 ${gone}`];
  const users = new Map<string, string[]>();
  for (const user of skip.usedBy) {
    const next = nextWords(user, preference);
    users.set(next, [...(users.get(next) ?? []), userName(user)]);
  }
  return [...users].map(([next, names]) => `${names.join('、').replaceAll(' 、', '、')}用的 ${gone}${next}`);
}

/** A space after a Latin name, before the Chinese that follows. */
const userName = (user: string) => (user === 'router' ? 'Coordinator ' : user === 'default' ? 'Worker 默认' : `${user} `);

function skipReason({ problem, model, text }: ModelSkip): string {
  const was = model ? `（原来是 \`${model}\`）` : '';
  switch (problem) {
    case 'unsupported_effort':
      // A slash in what the Thread has from before the colon.
      return model ? `\`${model}\` 不支持 ${text.split(/[/:]/).at(-1)}` : problemWords(problem, text);
    case 'unknown_model':
      return `模型目录里没有${model ? ` \`${model}\` ` : '它'}了`;
    case 'ambiguous_model':
      return `这个名字现在对得上几个不同系列的模型，分不清指哪个${was}。同一系列有新旧版本时不会这样，会用最新的`;
    case 'ambiguous_provider':
      return `${problemWords(problem, text)}${was}`;
    case 'router_unsupported':
      return `现在对得上的模型不能运行 Coordinator${was}`;
    default:
      return problemWords(problem, text) ?? problem;
  }
}

/** What the user goes on with, after the reason; empty when the record does not hold its list. */
function nextWords(user: string, preference: ModelsChanged['preference'] | undefined): string {
  const models =
    user === 'router'
      ? preference?.router?.models
      : user === 'default'
        ? preference?.worker?.models
        : preference?.roles?.find(({ name }) => name === user)?.models;
  if (!models) return '';
  const next = models.find(({ choice }) => choice);
  if (next?.choice) {
    const { model, effort } = next.choice;
    return `。现在用下一项 **${next.text}**（${[`\`${model}\``, effort].filter(Boolean).join(' · ')}）`;
  }
  return `。后面没有能用的模型了${user === 'default' ? '，改用 Coordinator 的模型' : ''}`;
}
