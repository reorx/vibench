import type {
  AgentEntry,
  CoordinatorChecks,
  CoordinatorMeta,
  CoordinatorPreference,
  CoordinatorPreferredModel,
} from './api/types.ts';
import { formatSpan, formatWorkSpan } from './format.ts';
import type { CoordinatorSession } from './session-facts.ts';
import {
  ITEM_NAMES,
  type ModelRow,
  modelWords,
  optionWords,
  READ_OPTIONS,
  sameModel,
  spareWords,
} from './start-preference.ts';

// What the title menu says of the settings a Coordinator runs on (kb/plans/2026-12-16-title-menu-config/index.md):
// what differs from its file and since when, and what the session it is on does not follow yet. How a
// file and a list of models read is start-preference.ts's, shared with the start options.

type Overrides = CoordinatorPreference['overrides'];

const ROLE = 'roles.';
/** The settings an override names, in the menu's order; the roles come after them. */
const NAMES: Record<string, string> = {
  'router.models': ITEM_NAMES.model,
  'router.readProject': ITEM_NAMES.read,
  'router.notify': ITEM_NAMES.notify,
  'router.workerMessages': ITEM_NAMES.messages,
  guidelines: 'Guidelines',
  'worker.models': 'Worker 模型',
  'deputy.models': 'deputy 模型',
};

function overrideName(path: string): string {
  if (path.startsWith(ROLE)) return `Roles 里的 ${path.slice(ROLE.length)}`;
  return Object.hasOwn(NAMES, path) ? NAMES[path]! : path;
}

export function overrideNames(paths: readonly string[]): string {
  const order = Object.keys(NAMES);
  const place = (path: string) => (path in NAMES ? order.indexOf(path) : order.length);
  return [...paths]
    .sort((a, b) => place(a) - place(b))
    .map(overrideName)
    .join('、');
}

/** Beside a setting that is not its file's: when it was set. Undefined for the file's own. */
export function overrideMark(overrides: Overrides, path: string): string | undefined {
  const by = overrides.find((override) => override.path === path)?.by;
  return by && (by === 'start' ? '开工时选的' : by === 'user' ? '你中途换的' : '中途改的');
}

/** What reading the file again would take back; null when nothing was changed on the way. */
export function midwayChanges(overrides: Overrides, legacy = false): string | null {
  const count = overrides.filter(({ by }) => by === 'session').length;
  return count
    ? `中途改了 ${count} 项，只对当前 coordinator 生效，${legacy ? '改用配置文件' : '重新读取'}会取消`
    : null;
}

/** What a reload took back. `before`: the overrides it found, a choice of the start among them goes only when its model is gone. */
export function reloadedWords(dropped: readonly string[], before: Overrides, model = ''): string {
  const start = dropped.filter((path) => before.some((override) => override.path === path && override.by === 'start'));
  const user = dropped.filter((path) => before.some((o) => o.path === path && o.by === 'user'));
  const midway = dropped.filter((path) => !start.includes(path) && !user.includes(path));
  return [
    '已重新读取',
    midway.length && `取消了中途改的：${overrideNames(midway)}`,
    user.length && `你中途换的 Coordinator 的模型 ${model} 现在用不了，改按配置文件`,
    start.length && `开工时选的 ${overrideNames(start)}现在用不了，改按配置文件`,
  ]
    .filter(Boolean)
    .join('，');
}

const lag = (words: string, requested = false) =>
  `现在这条会话还是${words}，${requested ? '下一批话送进新会话后按这个来' : '换一条会话后才按这个来'}`;

/**
 * The Coordinator's model as its settings say it. With no effort written, the one its session really runs
 * at stands in its place, as long as the next session would run at the same. `session`: null also after an
 * End, when nothing runs to compare with.
 */
export function coordinatorModel(
  row: ModelRow,
  {
    session,
    mode,
    mark,
    entries,
    switchRequested,
  }: {
    switchRequested?: boolean;
    session: CoordinatorSession | null;
    mode: string;
    mark?: string;
    entries: AgentEntry[] | undefined;
  },
): { row: ModelRow; hint: string } {
  const hints = [mark];
  let shown = row;
  const { choice } = session ?? {};
  if (row.kind === 'runs' && session && choice?.model) {
    const runs = { agent: choice.agent, model: choice.model, effort: choice.effort };
    if (!sameModel(row.choice, runs))
      hints.push(
        lag(` ${modelWords({ ...runs, effort: session.observedEffort ?? runs.effort }, entries)}`, switchRequested),
      );
    else if (runs.effort === null && session.observedEffort && session.mode === mode) {
      shown = { ...row, choice: { ...row.choice, effort: session.observedEffort } };
      hints.push('没写 effort，这是默认档');
    }
  }
  hints.push(spareWords(row, entries));
  return { row: shown, hint: hints.filter(Boolean).join('。') };
}

/** Whether it reads the project, as its settings say it, beside the session that does not follow yet. */
export function readingHint(setting: string, session: CoordinatorSession | null, mark: string | undefined): string {
  const behind = session && session.mode !== setting;
  return [mark, behind && lag(`「${optionWords(READ_OPTIONS, session.mode === 'in-project')}」`)]
    .filter(Boolean)
    .join('。');
}

/** The roles a Coordinator had before there were config files (packages/coordinator workers/roles.ts). */
const LEGACY_ROLES = ['plan', 'design', 'execute', 'review', 'verify'];

/**
 * What the system brings back to the Coordinator, and how long that may hold off. No working hours: no Flags and no
 * files. And when it recycles a worktree on its own.
 */
export function checkWords(inForce: CoordinatorChecks) {
  const { workHours, taskAfterMs, flagEveryMs, fileEveryMs, muteTaskMaxMs, muteFlagMaxMs, worktreeAfterMs } = inForce;
  const flags = workHours.length > 0;
  return {
    checks: `Task ${formatSpan(taskAfterMs)}没人做${flags ? `、Flag ${formatSpan(flagEveryMs)}没更新` : ''}，就让 Coordinator 看一下`,
    files: flags ? `交给你看的文件超过 ${formatWorkSpan(fileEveryMs)}没打开过，也让它看一下` : null,
    mute: `它可以先静音，Task 最长 ${formatSpan(muteTaskMaxMs)}${flags ? `，Flag 最长 ${formatSpan(muteFlagMaxMs)}` : ''}`,
    worktree: `通常 1 小时，未用过或被占用时等 ${formatSpan(worktreeAfterMs)}`,
  };
}

/** The settings of a Coordinator opened before there were config files, in the shape of the others'. */
export function legacySettings({ defaults }: Pick<CoordinatorMeta, 'defaults'>): Pick<
  CoordinatorPreference,
  'worker' | 'roles'
> & {
  router: Pick<CoordinatorPreference['router'], 'models'>;
} {
  const models = (choice: CoordinatorMeta['defaults'][string] | undefined): CoordinatorPreferredModel[] =>
    choice ? [{ text: choice.model ?? '', choice, problem: null }] : [];
  return {
    router: { models: models(defaults.router) },
    worker: { models: models(defaults.default) },
    roles: (defaults.advisor ? ['advisor', ...LEGACY_ROLES] : LEGACY_ROLES).map((name) => ({
      name,
      description: '',
      instructions: '',
      models: models(defaults[name]),
      readOnly: false,
      canWriteTasks: false,
      independentCheck: false,
      fullContext: false,
    })),
  };
}
