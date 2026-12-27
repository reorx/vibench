import { plainModel } from './agent-picker.ts';
import type {
  AgentEntry,
  CoordinatorModelChoice,
  CoordinatorPreference,
  CoordinatorPreferenceFile,
  CoordinatorPreferredModel,
} from './api/types.ts';
import { problemWords } from './coordinator-models.ts';
import type { StartDraft } from './deck-composer.ts';

// How a Coordinator's settings read, on the start options (kb/plans/2026-12-16-start-options/index.md) and on
// the title menu of one that runs (running-preference.ts): the file they come from, what is wrong with the
// files, which model of a list runs. And what the user changed for this start.

type File = CoordinatorPreferenceFile;
const NAMES: Record<File['scope'], string> = { project: '项目配置文件', global: '全局配置文件' };
const GLOBAL_FILE = '/.agents/coordinator.yaml';

/** A path with the device's home written ~. The global file stands right under it. */
export function homePath(path: string, files: readonly File[]): string {
  const global = files.find((file) => file.scope === 'global')?.path;
  const home = global?.endsWith(GLOBAL_FILE) ? global.slice(0, -GLOBAL_FILE.length) : '';
  return home.startsWith('/') && path.startsWith(home + '/') ? '~' + path.slice(home.length) : path;
}

const broken = (file: File | undefined) => file?.state === 'invalid' || file?.state === 'unreadable';

/** Why this file and not the other, in one sentence for the info icon beside the source. `running`: not the start's words. */
function whySource(
  source: CoordinatorPreference['source'],
  project: File | undefined,
  global: File | undefined,
  running: boolean,
) {
  if (source === 'project')
    return global?.state === 'missing'
      ? '这个项目有自己的配置文件，所以用它。'
      : `这个项目有自己的配置文件，所以用它，全局的${running ? '' : '这次'}不用。`;
  if (source === 'global') {
    if (project?.state === 'invalid') return '项目的配置文件写错了，所以先用全局的。';
    if (project?.state === 'unreadable') return '读不到项目的配置文件，所以先用全局的。';
    return '这个项目没有自己的配置文件，所以用全局的。';
  }
  if (broken(project) && broken(global)) return '两份配置文件都用不了，所以用内置配置。';
  if (broken(project)) return '项目的配置文件用不了，也没有全局的，所以用内置配置。';
  if (broken(global)) return '这个项目没有自己的配置文件，全局的也用不了，所以用内置配置。';
  return running
    ? '读的时候两份都没有，所以用内置配置。想存成配置文件的话，直接告诉 Coordinator。'
    : '现在两份都没有，所以用内置配置。开工后 Coordinator 会先问你要不要存成配置文件。';
}

export interface SourceFault {
  /** The file is not used. Otherwise it is, without what it does not know. */
  broken: boolean;
  text: string;
  path?: string;
}

/** Where the settings come from. `running`: those of a Coordinator at work, read when it started or at the last reload. */
export function startSource({ source, files, broadcast }: CoordinatorPreference, running = false) {
  const project = files.find((file) => file.scope === 'project');
  const global = files.find((file) => file.scope === 'global');
  const used = source === 'builtin' ? undefined : source === 'project' ? project : global;
  const faults: SourceFault[] = [];
  for (const file of [project, global]) {
    const why = file?.problems.join('；');
    // A global file the project's replaces is not read for this start, so what is wrong with it can wait.
    if (!file || (file !== used && source === 'project')) continue;
    if (broken(file))
      faults.push({
        broken: true,
        text: `${file.state === 'invalid' ? `${NAMES[file.scope]}写错了` : `读不到${NAMES[file.scope]}`}，${running ? '' : '这次'}没有用它。${why}`,
        path: homePath(file.path, files),
      });
    else if (file === used && why) faults.push({ broken: false, text: `文件里有不认识的内容，已忽略。${why}` });
  }
  if (broadcast) {
    const line = broadcast.mode === 'temporary' ? '当前使用临时副本' : '当前使用日常全局配置';
    return {
      line: line + '。重新读取后，优先用项目配置',
      path: used && homePath(used.path, files),
      why: '广播只替换了当前配置，项目文件和全局文件都没有改。',
      faults,
    };
  }
  return {
    line: used
      ? `以下来自${NAMES[used.scope]}`
      : broken(project) || broken(global)
        ? '配置文件用不了，以下是内置配置'
        : '没有找到配置文件，以下是内置配置',
    path: used && homePath(used.path, files),
    why: whySource(source, project, global, running),
    faults,
  };
}

/** A list of models as one start reads it: the first that runs, the others that could, and those passed over. */
export type ModelRow =
  | {
      kind: 'runs';
      choice: CoordinatorModelChoice;
      spares: CoordinatorModelChoice[];
      skipped: CoordinatorPreferredModel[];
    }
  /** Which model it is cannot be told: the device's models are not known now (the start checks them again), or none is named. */
  | { kind: 'unchecked'; text: string }
  /** None of them runs. */
  | { kind: 'none'; text: string };

export function modelRow(models: readonly CoordinatorPreferredModel[]): ModelRow {
  const [choice, ...spares] = models.flatMap(({ choice }) =>
    choice?.model ? [{ agent: choice.agent, model: choice.model, effort: choice.effort }] : [],
  );
  if (choice) return { kind: 'runs', choice, spares, skipped: models.filter((model) => model.problem) };
  const unchecked = models.find((model) => model.problem === 'catalog_unknown');
  if (unchecked) return { kind: 'unchecked', text: unchecked.text };
  const first = models[0];
  if (!first) return { kind: 'none', text: '没有写模型' };
  if (first.choice) return { kind: 'unchecked', text: '默认模型' };
  return { kind: 'none', text: first.problem ? `${first.text} · ${problemWords(first.problem, first.text)}` : first.text };
}

/** A model and its effort in a sentence (Opus 5.5 high, Pi · Claude Opus 5.6 high); with no effort the model alone. */
export const modelWords = (choice: CoordinatorModelChoice, entries: AgentEntry[] | undefined) =>
  [plainModel(choice, entries), choice.effort].filter(Boolean).join(' ');

/** The rest of a list after the model that runs: 备选 …。跳过了 …, or nothing. */
export function spareWords(row: ModelRow, entries: AgentEntry[] | undefined): string | undefined {
  if (row.kind !== 'runs') return undefined;
  const spares = row.spares.map((choice) => modelWords(choice, entries)).join('、');
  const skipped = row.skipped.map(({ text, problem }) => `${text}，${problemWords(problem!, text)}`).join('；');
  return [spares && `备选 ${spares}`, skipped && `跳过了 ${skipped}`].filter(Boolean).join('。') || undefined;
}

export type StartItem = 'model' | 'read' | 'notify' | 'messages';
export const ITEM_NAMES: Record<StartItem, string> = {
  model: 'Coordinator 模型',
  read: '读项目',
  notify: 'Worker 中途通知',
  messages: 'Worker 互发消息',
};

/** The two ways of a setting that is on or off, the default first. */
export type TwoOptions = readonly (readonly [value: boolean, words: string])[];
export const READ_OPTIONS: TwoOptions = [
  [false, '不读'],
  [true, '可以读'],
];
export const NOTIFY_OPTIONS: TwoOptions = [
  [false, '不接收'],
  [true, '接收'],
];
export const MESSAGES_OPTIONS: TwoOptions = [
  [true, '允许'],
  [false, '不允许'],
];
export const optionWords = (options: TwoOptions, value: boolean) => options.find(([option]) => option === value)![1];

/**
 * What this start changes, in the panel's order: chosen here and different from the files. While those
 * are not known, whatever is chosen counts.
 */
export function changedItems(
  { routerModel, routerMode, notify, messages }: Pick<StartDraft, 'routerModel' | 'routerMode' | 'notify' | 'messages'>,
  preference: CoordinatorPreference | undefined,
): StartItem[] {
  const router = preference?.router;
  const row = router && modelRow(router.models);
  const held = row?.kind === 'runs' ? row.choice : undefined;
  const changed: StartItem[] = [];
  if (routerModel && !(held && sameModel(routerModel, held))) changed.push('model');
  if (routerMode && (routerMode === 'in-project') !== router?.readProject) changed.push('read');
  if (notify !== undefined && notify !== router?.notify) changed.push('notify');
  if (messages !== undefined && messages !== router?.workerMessages) changed.push('messages');
  return changed;
}

export const sameModel = (a: CoordinatorModelChoice, b: CoordinatorModelChoice) =>
  a.agent === b.agent && a.model === b.model && a.effort === b.effort;

/** Beside 选项, folded or not: how many settings this start changes. */
export function optionsLabel(changed: readonly StartItem[]): string | undefined {
  return changed.length ? `改了 ${changed.length} 项` : undefined;
}

export function changeSummary(changed: readonly StartItem[]) {
  return { count: `这次改了 ${changed.length} 项`, names: changed.map((item) => ITEM_NAMES[item]).join('、') };
}
