export const preferencePassageError =
  'Give old exactly as it appears in one place. Read deputy_preferences with {} first.';
export const preferenceLengthError =
  'Judgement preferences cannot exceed 10,000 characters. Ask the user what to remove first.';
import { heading } from '../render.ts';
import { ownGuidelinesSection } from './own-guidelines.ts';
import { withColon, writtenProvider } from './model-text.ts';
import { BUILTIN_PREFERENCE_YAML } from './builtin-preference.ts';

interface Guidance {
  broadcast?: { mode: string };
  source: string;
  files: { path: string; state: string; problems: string[] }[];
  roles: { name: string; fullContext: boolean; independentCheck: boolean }[];
  guidelines: string;
}

export function preferenceGuidance(p: Guidance) {
  const errors = p.files.filter((f) => ['invalid', 'unreadable'].includes(f.state));
  return [
    'Read Preference in read_status. The project .agents/coordinator.yaml replaces the host ~/.agents/coordinator.yaml entirely. Use initial_instructions for paths, schema and models. For this Coordinator alone call set_preference. When asked to remember how the user decides for the deputy, use set_preference deputy_preferences. When the user states a rule for this Coordinator from now on, add it with set_preference guideline, in their own words and language. A wish for this once is not a rule. When they do not say whether a rule holds for this Coordinator alone or for all of them, ask before saving it. For a lasting change open a Worker to edit the file, then call set_preference with reload true. Start a new project file as a complete copy of the global file. Ask if the scope is unclear. Report whether the change was saved.',
    ...(p.broadcast
      ? [
          'The active preference is a ' +
            p.broadcast.mode +
            ' global copy. Use its roles. Omit agent, provider, model, effort and can_write_tasks on open_worker. Existing Workers keep their original roles and models. A full reload returns to project-first selection.',
        ]
      : []),
    ...(errors.length
      ? [
          'Before opening any Worker tell the user which file failed and why. Offer to have a Worker repair it and reload. Using ' +
            p.source +
            '. ' +
            errors.map((f) => f.path + ' ' + f.problems.join(', ')).join('\n'),
        ]
      : p.source === 'builtin'
        ? [
            'No coordinator.yaml exists. Before opening ANY Worker, call initial_instructions and ask exactly one Question via ask_user with three options: save the built-in configuration globally (recommended), adjust before saving, or use it this time without saving. Wait for the answer. After saving reload. Resume the original request. If the user already answered in this Coordinator honor that answer.',
          ]
        : []),
    ...(p.guidelines
      ? [
          "The user's guidelines for this Coordinator. Where they differ from the instructions above or from a tool's description, follow the guidelines.\n" +
            p.guidelines,
        ]
      : []),
  ];
}
export const initialDescription =
  'Inspect both coordinator.yaml files, show the schema, built-in YAML, device models and next steps. Does not change settings.';
export const preferenceFields = {
  reload: 'Read both files again and discard changes made during this Coordinator. Pass alone.',
  router: 'Router models, project access, notifications and Worker messages.',
  worker: 'Default model list for Workers.',
  roles: 'Patch existing roles by name or add a role with a name and description.',
  deputy: 'Model list of the deputy, which answers Questions in the user’s place while autopilot is on.',
  deputy_preferences:
    'Only at the user’s request, edit one passage of host-wide judgement preferences, then tell them what changed. Read first with {}. Append new verbatim including separators, or give an exact unique old and its replacement new (empty to delete). Update existing advice in place. Use only the user’s own decisions, answers or corrections, never proxy answers. Say when recommendations do not fit, exceptions, what need not be asked and what to leave to them. Name the project if specific. Use guideline for how to work.',
  guideline:
    "Add, change or remove one line of the user's own guidelines for this Coordinator. Without n, text is a new line at the end. With n, it replaces line n, and an empty text removes line n.",
};
export const setDescription =
  "Pass reload:true alone to reread both files, discarding session changes and preserving start choices and the user's own guidelines. Otherwise patch settings for this Coordinator only, except deputy_preferences which applies across the host. Roles merge by name. New roles need a description. guideline is one line of the user's own guidelines, which come before the guidelines of the file. To set aside a line of the file, add one that says so. quota_alerts and worktrees are set only in the file.";
export function initialInstructions(p: Guidance, catalog: ModelCatalog, agents: readonly string[]) {
  // Without Pi on the device not a word of it.
  const pi = !!catalog.pi;
  return [
    p.files.map((f) => f.path + ' ' + f.state + ' ' + f.problems.join(', ')).join('\n'),
    'Selected on reload if valid: ' + p.source,
    'All keys are optional. Model lists use [agent/]model[:effort] in priority order. Agents: claude, codex, agy (Antigravity)' +
      (pi
        ? ', pi. Pi’s models are written pi/[provider/]model[:effort], with the provider when several have the model. A name without pi/ never means Pi. Write it only when the user asks for Pi'
        : '') +
      '. Coordinator agents: ' +
      agents.filter((agent) => pi || agent !== 'pi').join(', ') +
      '. The coordinator key in the file corresponds to router in set_preference. read_project allows project inspection, notify lets Workers wake you mid-turn with notify_router, worker_messages lets Workers message each other. In the file only, context_limit sets the automatic Router session switch threshold in tokens (integer, 1000 to 10000000), work_hours lists the user’s working hours, the same every day by the clock of the Vibench host (default ["09:00-13:00", "15:00-23:00"], [] for none), and checks sets the checks of unfinished Tasks, open Flags and files for the user: task_after, how long a Task goes without anyone on it before you are told (default 20m), flag_every, how much working time passes between two looks at the Flags (default 3h, 1h to 24h), file_every, how much between two looks at the files the user has not opened (default 1h, 15m to 24h), mute_task_max and mute_flag_max, the longest mute_check may last (defaults 24h and 7d). Write the spans as a number and m, h or d. quota_alerts lists rules of agent (claude, codex or agy), below (a whole number, 1 to 99) and instructions (at most 2000 characters): when less than below percent of a 7-day quota of that agent is left, you are given the instructions, once until the quota resets. worktrees sets recycle_after, the idle time before a reminder or recycling a clean merged worktree even if occupied or never used by a Worker (default 7d, 1h to 90d). Change work_hours, checks, quota_alerts and worktrees only as the user asks. roles replaces all roles. Each needs a unique name and description. instructions go to the Worker. read_only limits editing (instructions only on ' +
      (pi ? 'Codex, Antigravity and Pi' : 'Codex and Antigravity') +
      '), can_write_tasks enables Task creation, independent_check excludes implementers, full_context includes Thread history. guidelines is free text for the Router.',
    'Example:\ncoordinator: {models: [sonnet], read_project: true, notify: false, worker_messages: true}\nworker: {models: [sonnet]}\nroles: [{name: scout, description: Inspect, read_only: true}]\nguidelines: Ask before deployment.',
    'Built-in coordinator.yaml (save verbatim):\n' + BUILTIN_PREFERENCE_YAML,
    'Available models:\n' + modelList(catalog),
    'Always give the Worker the exact absolute path above. Never use ~ or $HOME as the Worker home may differ. Ask about scope or first use, then open a Worker to write the chosen file and call set_preference({reload:true}). A project file replaces the global file entirely. Copy the full global file first when creating one.',
  ].join('\n\n');
}

/** Pi can have hundreds of models: of each family the newest is told, and at most this many. */
export const PI_MODELS_SHOWN = 40;

type AgentModels = Readonly<Record<string, readonly string[]>>;
/** pi: only when it can run. Those of its models that are told, and how many families are not. */
export type ModelCatalog = Partial<Record<'claude' | 'codex' | 'agy', false | AgentModels>> & {
  pi?: { models: AgentModels; more: number };
};
type Models = readonly { text: string; problem: string | null }[];

export interface RoleLine {
  name: string;
  description: string;
  models: Models;
  readOnly?: boolean;
  canWriteTasks?: boolean;
  independentCheck?: boolean;
  fullContext?: boolean;
}

export interface PreferenceView {
  source: string;
  files: { scope: string; path: string }[];
  overrides: { path: string; by?: 'user' | 'session' | 'start' }[];
  roles: RoleLine[];
  guidelines: string;
  router: { models: Models; readProject: boolean; notify: boolean; workerMessages?: boolean };
  worker: { models: Models };
  /** Not there: the built-in list. */
  deputy?: { models: Models };
  quotaAlerts?: readonly { agent: string; below: number; instructions: string }[];
}

function choices(models: Models) {
  return models.map((m) => m.text + (m.problem ? ' (' + problemWords(m.problem, m.text) + ')' : '')).join(', ');
}

/** The Agent sets it right by itself when it is told how. */
function problemWords(problem: string, text: string) {
  if (problem === 'slash_effort') return 'write it as ' + withColon(text);
  if (problem === 'ambiguous_provider') return 'several providers in Pi have it, name one as in pi/anthropic/opus';
  const provider = problem === 'unknown_model' ? writtenProvider(text) : undefined;
  return provider ? `Pi is not logged in to ${provider}, or ${provider} has no such model` : problem;
}

export function roleList(roles: readonly RoleLine[], options: { models?: boolean } = {}) {
  return roles
    .map((role) => {
      const line = '- ' + role.name + ': ' + role.description;
      if (!options.models) return line;
      const details = [
        'Models: ' + (choices(role.models) || 'Worker default') + '.',
        role.readOnly && 'Read only.',
        role.canWriteTasks && 'Can write Tasks.',
        role.independentCheck && 'Independent check.',
        role.fullContext && 'Full context.',
      ];
      return line + '\n  ' + details.filter(Boolean).join(' ');
    })
    .join('\n');
}

export function modelList(catalog: ModelCatalog) {
  const names = (models: AgentModels) =>
    Object.entries(models)
      .map(([model, efforts]) => model + (efforts.length ? ' (' + efforts.join(', ') + ')' : ''))
      .join(', ') || 'none';
  const lines = (['claude', 'codex', 'agy'] as const).map((agent) => {
    const models = catalog[agent];
    return '- ' + agent + ': ' + (models === false ? 'unavailable' : !models ? 'unknown' : names(models));
  });
  const { pi } = catalog;
  if (pi)
    lines.push(
      '- pi (only when the user or the configuration names it, as pi/…; it runs on its own login, so a quota alert for ' +
        'another agent does not limit it unless the alert says so): ' +
        names(pi.models) +
        (pi.more ? `, and ${pi.more} more` : ''),
    );
  return lines.join('\n');
}

export function preferenceText(p: PreferenceView, options: { models?: boolean } = {}) {
  const file = p.files.find((f) => f.scope === p.source);
  return [
    'Config file: ' + (file ? file.path + ' (' + file.scope + ')' : 'none, built-in'),
    ...(p.overrides.length
      ? [
          'Changed for this Coordinator only: ' +
            p.overrides.map((o) => (o.by === 'user' ? o.path + ' (chosen by the user)' : o.path)).join(', '),
        ]
      : []),
    ...(options.models
      ? [
          'Router: ' +
            choices(p.router.models) +
            '. Project access ' +
            (p.router.readProject ? 'on' : 'off') +
            ', notifications ' +
            (p.router.notify ? 'on' : 'off') +
            ', Worker messages ' +
            (p.router.workerMessages === false ? 'off' : 'on') +
            '.',
          'Worker default: ' + choices(p.worker.models),
          ...(p.deputy ? ['Deputy (answers Questions while autopilot is on): ' + choices(p.deputy.models)] : []),
        ]
      : []),
    'Worker roles:',
    roleList(p.roles, options) || 'None.',
    ...(options.models && p.quotaAlerts?.length
      ? [
          'Quota alerts (follow one only once its alert reaches you; each covers only its own agent, not the same models run by another agent):',
          ...p.quotaAlerts.map(quotaAlertRule),
        ]
      : []),
  ].join('\n');
}

function quotaAlertRule({ agent, below, instructions }: NonNullable<PreferenceView['quotaAlerts']>[number]) {
  return `- ${agent} below ${below}% of a 7-day quota:\n` + instructions.trimEnd().replace(/^/gm, '  ');
}

/** The guidelines of the file and the user's own for this Coordinator. always: also says that there are none of these. */
export function guidelinesSections(guidelines: string, own: readonly string[], always = false): string[] {
  return [
    ...(guidelines.trim() ? [heading('Guidelines') + '\n' + guidelines] : []),
    ...ownGuidelinesSection(own, always),
  ];
}

export function preferenceSections(p: PreferenceView, models: boolean, own: readonly string[] = []) {
  return [...guidelinesSections(p.guidelines, own), heading('Preference') + '\n' + preferenceText(p, { models })];
}

export function preferenceChanged(p: PreferenceView, dropped: string[], brief = false) {
  if (brief) return 'Configuration reloaded.';
  return [
    'Configuration reloaded. Dropped: ' +
      (dropped.join(', ') || 'none') +
      ". The user's own guidelines for this Coordinator, if any, stay.",
    ...preferenceSections(p, true),
  ].join('\n\n');
}

export interface ModelsChanged {
  /** from: null when the entry could not be used before. */
  moved: readonly { alias: string; from: string | null; to: string }[];
  /** usedBy: router, default (Workers) or a role, those that ran on it. */
  skipped: readonly { text: string; problem: string; model: string | null; usedBy: readonly string[] }[];
  preference: PreferenceView;
}

const skipReasons: Record<string, string> = {
  unsupported_effort: 'does not support that effort',
  unknown_model: 'is no longer in the device model catalog',
};

/** The device's models changed and the aliases with them. In a brief the new session already runs on them. */
export function modelsChanged({ moved, skipped, preference }: ModelsChanged, brief = false) {
  const now = (name: string) => {
    const [who, models] =
      name === 'router'
        ? ['Router', preference.router.models]
        : name === 'default'
          ? ['Worker default', preference.worker.models]
          : name === 'deputy'
            ? ['The deputy', preference.deputy?.models ?? []]
            : [name, preference.roles.find((r) => r.name === name)?.models ?? []];
    const next = models.find((m) => !m.problem);
    return ' ' + who + (next ? ' now uses ' + next.text : ' has no usable model left') + '.';
  };
  return [
    ...moved.map(({ alias, from, to }) => alias + ' now points to ' + to + ' (was ' + (from ?? 'not usable') + ').'),
    ...skipped.map(({ text, problem, model, usedBy }) => {
      const reason = model && skipReasons[problem] ? model + ' ' + skipReasons[problem] : problemWords(problem, text);
      return text + ' is no longer usable: ' + reason + '.' + usedBy.map(now).join('');
    }),
    ...(brief ? [] : ['This applies to new Workers and your next session. Open sessions keep their models.']),
  ].join('\n');
}

export function preferenceResult(
  preference: PreferenceView,
  dropped: string[],
  changed: string[],
  own: readonly string[] = [],
) {
  return [
    'Changed: ' +
      changed.join(', ') +
      '. Dropped: ' +
      (dropped.join(', ') || 'none') +
      '. No file was written. Use these guidelines and roles now. Worker settings apply to new Workers and Router model and project access to its next session. Ignore models with a problem. Ask the user before opening a role with no usable model.',
    ...preferenceSections(preference, true, own),
  ].join('\n\n');
}
export function openRoleHelp(roles: RoleLine[]) {
  return (
    'Current roles and behavior:\n' +
    roleList(roles, { models: true }) +
    '\nAlways check read_status for changes. When a role or guidelines require a different model, explicitly pass the first available alternative distinct from the implementer.'
  );
}
