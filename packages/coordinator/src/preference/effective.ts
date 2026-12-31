import type { AgentCatalog } from '../host.ts';
import type { LoadedFile } from './load.ts';
import { parsePreference } from './parse.ts';
import { resolveModel, splitAgent } from './resolve.ts';
import { ROUTER_AGENTS } from './router-agents.ts';
import {
  type CheckSettings,
  type Config,
  NO_CHECKS,
  type Patch,
  type Preference,
  type RolePreference,
  spanMs,
} from './schema.ts';

type Router = NonNullable<Config['router']>;
type RolePatch = NonNullable<Patch['roles']>[number];

const ms = (text: string | undefined) => (text === undefined ? null : spanMs(text));

function checkSettings({ checks }: Router, prior: CheckSettings = NO_CHECKS): CheckSettings {
  if (!checks) return prior;
  return {
    taskAfterMs: ms(checks.task_after),
    flagEveryMs: ms(checks.flag_every),
    fileEveryMs: ms(checks.file_every),
    muteTaskMaxMs: ms(checks.mute_task_max),
    muteFlagMaxMs: ms(checks.mute_flag_max),
  };
}

function routerSettings(input: Router, catalog: AgentCatalog, prior?: Preference['router']) {
  return {
    models: input.models?.map((text) => resolveModel(text, catalog, true)) ?? prior?.models ?? [],
    readProject: input.read_project ?? prior?.readProject ?? false,
    notify: input.notify ?? prior?.notify ?? false,
    contextLimit: input.context_limit ?? prior?.contextLimit ?? null,
    workerMessages: input.worker_messages ?? prior?.workerMessages ?? true,
    workHours: input.work_hours ?? prior?.workHours ?? null,
    checks: checkSettings(input, prior?.checks),
  };
}

function roleSettings(input: RolePatch, catalog: AgentCatalog, prior?: RolePreference): RolePreference {
  const description = input.description ?? prior?.description;
  if (!description) throw new Error('缺少 role 说明：' + input.name);
  return {
    name: input.name,
    description,
    instructions: input.instructions ?? prior?.instructions ?? '',
    models: input.models?.map((text) => resolveModel(text, catalog)) ?? prior?.models ?? [],
    readOnly: input.read_only ?? prior?.readOnly ?? false,
    canWriteTasks: input.can_write_tasks ?? prior?.canWriteTasks ?? false,
    independentCheck: input.independent_check ?? prior?.independentCheck ?? false,
    fullContext: input.full_context ?? prior?.fullContext ?? false,
  };
}

function deputySettings(input: Config['deputy'], catalog: AgentCatalog): Pick<Preference, 'deputy'> {
  return input?.models ? { deputy: { models: input.models.map((text) => resolveModel(text, catalog)) } } : {};
}

interface Options {
  builtin: string;
  catalog: AgentCatalog;
  appliedAt: string;
}

/** The file in force: the project's replaces the global one whole. */
const selectedFile = (files: readonly LoadedFile[]) =>
  files.find((f) => f.scope === 'project' && f.data) ?? files.find((f) => f.scope === 'global' && f.data);

/** Whether a model of Pi's is written where it can be used. router: what is chosen in place of the file's list. */
export function namesPi(files: readonly LoadedFile[], router: readonly string[] = []): boolean {
  const { router: own, worker, deputy, roles = [] } = selectedFile(files)?.data ?? {};
  const lists = [worker, deputy, ...roles].flatMap((list) => list?.models ?? []);
  if (ROUTER_AGENTS.includes('pi')) lists.push(...(own?.models ?? []), ...router);
  return lists.some((text) => splitAgent(text).agent === 'pi');
}

export function effectivePreference(
  files: LoadedFile[],
  { builtin, catalog, appliedAt }: Options,
  start?: Router,
): Preference {
  const defaults = parsePreference(builtin).data;
  if (!defaults) throw new Error('内置配置无效');
  const selected = selectedFile(files);
  const config = selected?.data ?? defaults;
  const result: Preference = {
    source: selected?.scope ?? 'builtin',
    files: files.map(({ data, errorLines, ...file }) => file),
    appliedAt,
    overrides: [],
    router: routerSettings({ ...defaults.router, ...config.router }, catalog),
    worker: {
      models: (config.worker?.models ?? defaults.worker?.models ?? []).map((text) => resolveModel(text, catalog)),
    },
    ...deputySettings(config.deputy, catalog),
    roles: (config.roles ?? defaults.roles ?? []).map((role) => roleSettings(role, catalog)),
    guidelines: config.guidelines ?? defaults.guidelines ?? '',
    quotaAlerts: config.quota_alerts ?? [],
    worktrees: { recycleAfterMs: ms(config.worktrees?.recycle_after) },
  };
  return start ? overlay(result, { router: start }, catalog, 'start') : result;
}

// The tool validates patches first. Only the lists in the patch are resolved: the others follow the
// device's models when those change (follow.ts), which also puts it on the Thread.
export function patchPreference(
  current: Preference,
  patch: Patch,
  catalog: AgentCatalog,
  by: 'session' | 'user' = 'session',
) {
  return overlay(current, patch, catalog, by);
}

function overlay(
  current: Preference,
  patch: Patch,
  catalog: AgentCatalog,
  by: 'start' | 'session' | 'user',
): Preference {
  const changed = new Set<string>();
  const roles = new Map(current.roles.map((r) => [r.name, r]));
  for (const role of patch.roles ?? []) {
    roles.set(role.name, roleSettings(role, catalog, roles.get(role.name)));
    changed.add('roles.' + role.name);
  }
  if (patch.router?.models) changed.add('router.models');
  if (patch.router?.worker_messages !== undefined) changed.add('router.workerMessages');
  if (patch.router?.notify !== undefined) changed.add('router.notify');
  if (patch.router?.read_project !== undefined) changed.add('router.readProject');
  if (patch.worker?.models) changed.add('worker.models');
  if (patch.deputy?.models) changed.add('deputy.models');
  const router: Preference['router'] = routerSettings(patch.router ?? {}, catalog, current.router);
  const manual = current.overrides.some((o) => o.path === 'router.models' && o.by !== 'session');
  const fileModels = current.router.fileModels ?? (manual ? undefined : current.router.models);
  if (patch.router?.models ? by !== 'session' && fileModels : current.router.fileModels) router.fileModels = fileModels;
  return {
    ...current,
    router,
    worker: { models: patch.worker?.models?.map((text) => resolveModel(text, catalog)) ?? current.worker.models },
    ...deputySettings(patch.deputy, catalog),
    roles: [...roles.values()],
    overrides: [
      ...current.overrides.filter((o) => !changed.has(o.path)),
      ...Array.from(changed, (path) => ({ path, by })),
    ],
  };
}
