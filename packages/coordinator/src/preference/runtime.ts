import {
  BUILTIN_DEPUTY_MODELS,
  BUILTIN_PREFERENCE_YAML,
  modelText,
  withColon,
  WORKER_ROLES,
  workerRoleDefinition,
} from '@vibench/prompts';
import type { AgentId } from '@vibench/protocol';
import { coordinatorRow, type Ctx } from '../context.ts';
import type { AgentCatalog, CatalogInspection, Tx } from '../host.ts';
import type { CoordinatorRow } from '../schema.ts';
import type { AgentChoice, RoleDefaults, RouterMode } from '../types.ts';
import { appendEntry } from '../control/thread.ts';
import { updateCoordinator } from '../store.ts';
import { loadPreferences } from './load.ts';
import { effectivePreference, namesPi, patchPreference } from './effective.ts';
import { followPreference, type ModelMove, type ModelSkip } from './follow.ts';
import { shownModels } from './pi-names.ts';
import { firstChoice, resolveModel } from './resolve.ts';
import { ROUTER_AGENTS } from './router-agents.ts';
import { NO_CHECKS, type Patch, type Preference } from './schema.ts';

type Target = Pick<CoordinatorRow, 'deviceId' | 'createdBy'> & { cwd?: string };
export class PreferenceError extends Error {
  readonly userMessage: string;
  constructor(publicCode: PreferenceError['code'], message: string, userMessage = message) {
    super(message);
    this.userMessage = userMessage;
    this.code = publicCode;
  }
  readonly code: 'missing' | 'invalid' | 'unavailable' | 'ended' | 'offline';
}
/** Where the file of a home, or of a project, is. */
export const preferencePath = (base: string) => base.replace(/\/$/, '') + '/.agents/coordinator.yaml';

type Asking = (only?: readonly AgentId[]) => Promise<CatalogInspection>;
/** The models at hand, how the host is asked for them, or what to ask in its place. */
export type CatalogSource = AgentCatalog | 'known' | 'live' | Asking;

/** Pi is waited for only where it is named: a slow one, or one that fails, is of no concern to the others. */
export async function readModels(ask: Asking, pi: boolean): Promise<CatalogInspection> {
  const [{ catalog, unasked }, own] = await Promise.all([ask(), pi ? ask(['pi']) : undefined]);
  const { pi: last, ...others } = catalog;
  return {
    catalog: own ? { ...others, pi: own.catalog.pi } : catalog,
    unasked: [...unasked.filter((agent) => agent !== 'pi'), ...(own?.unasked ?? [])],
  };
}

/**
 * A host that already holds the catalog passes it. Otherwise the host is asked for it (inspectCatalog in host.ts says
 * what known and live wait for), and a failed check throws. router: a list that takes the place of the files'.
 */
export async function inspectPreference(
  ctx: Ctx,
  target: Target,
  provider: AgentChoice['provider'],
  from: CatalogSource,
  router?: readonly string[],
) {
  const { deviceId, cwd, createdBy } = target;
  const local = ctx.host.localDeviceId?.() ?? deviceId;
  const home = ctx.host.deviceHome?.(local);
  await ctx.host.configReady?.();
  const files = await loadPreferences(
    {
      ...(cwd === undefined ? {} : { project: { deviceId, path: preferencePath(cwd) } }),
      global: { deviceId: local, path: home ? preferencePath(home) : '~/.agents/coordinator.yaml' },
    },
    (device, file, options) => ctx.files.readFile(device, file, options),
    10000,
    ctx.host.installed,
  );
  const ask: Asking = async (only) => {
    if (typeof from === 'function') return from(only);
    const asked =
      typeof from === 'string' && (await ctx.host.inspectCatalog?.(deviceId, createdBy, provider, from, only));
    return asked || { catalog: ctx.host.agentCatalog?.(deviceId, createdBy, provider) ?? {}, unasked: [] };
  };
  const { catalog, unasked } =
    typeof from === 'object' ? { catalog: from, unasked: [] } : await readModels(ask, namesPi(files, router));
  return { files, catalog, unasked, builtin: BUILTIN_PREFERENCE_YAML, appliedAt: ctx.now() };
}
export type Inspection = Awaited<ReturnType<typeof inspectPreference>>;
export function applyPreference(preference: Preference, provider: AgentChoice['provider'], catalog: AgentCatalog = {}) {
  const router = firstChoice(preference.router.models);
  if (!router) {
    const refused = (who: string) =>
      sourceLabel(preference) +
      ` 的 ${who} 模型不可用：` +
      preference.router.models
        .map((m) => m.text + ' (' + (m.problem === 'slash_effort' ? '改成 ' + withColon(m.text) : m.problem) + ')')
        .join('、') +
      '。设备模型：' +
      JSON.stringify(shownModels(catalog));
    // The Agent reads the first, the user the second: 「Router」 is not a word of the page.
    throw new PreferenceError('unavailable', refused('Router'), refused('Coordinator'));
  }
  const selected = router.agent === 'claude' && provider === 'api' ? { ...router, provider } : router;
  const defaults: RoleDefaults = {
    router: selected,
    default: firstChoice(preference.worker.models) ?? selected,
    ...Object.fromEntries(
      preference.roles.flatMap((r) => {
        const choice = firstChoice(r.models);
        return choice ? [[r.name, choice]] : [];
      }),
    ),
  };
  const routerMode: RouterMode = preference.router.readProject ? 'in-project' : 'isolated';
  return {
    preference,
    defaults,
    routerMode,
    features: { notify_router: preference.router.notify, worker_messages: preference.router.workerMessages ?? true },
  };
}
export function workerChoice(defaults: RoleDefaults, role?: string) {
  return (role && Object.hasOwn(defaults, role) && defaults[role]) || defaults.default;
}

/**
 * What the deputy runs on now: the first usable model of its list. A list the user set is not made up for from the
 * built-in one. null: none, so autopilot cannot be turned on and a Question goes to the user.
 */
export function deputyChoice(
  { host }: Pick<Ctx, 'host'>,
  row: Pick<CoordinatorRow, 'deviceId' | 'createdBy' | 'defaults' | 'preference'>,
): AgentChoice | null {
  const { router, default: worker } = row.defaults;
  const provider = [worker, router].find(({ agent }) => agent === 'claude')?.provider ?? 'subscription';
  const catalog = host.agentCatalog?.(row.deviceId, row.createdBy, provider) ?? {};
  const models = row.preference?.deputy?.models ?? BUILTIN_DEPUTY_MODELS.map((text) => resolveModel(text, catalog));
  // A list set earlier can name an Agent that was logged out since.
  const choice = models.find((m) => m.choice && catalog[m.choice.agent] !== false)?.choice;
  return choice ? { ...choice, provider: choice.agent === 'claude' ? provider : null } : null;
}

export function previewModels(preference: Preference) {
  if (!firstChoice(preference.router.models)) return null;
  const { defaults } = applyPreference(preference, 'subscription');
  function concrete({ agent, model, effort }: AgentChoice) {
    if (!model) throw new Error('resolved preference missing model');
    return { agent, model, effort };
  }
  return {
    coordinator: concrete(defaults.router),
    worker: concrete(defaults.default),
    roles: preference.roles.map(({ name }) => ({ name, choice: concrete(workerChoice(defaults, name)) })),
  };
}

function sourceLabel(p: Preference) {
  return p.files.find((f) => f.scope === p.source)?.path ?? '内置配置';
}
/** An earlier answer may start a Coordinator and not refuse one: without a Router model in it, the device is asked. */
export async function startPreference(
  ctx: Ctx,
  target: Target,
  provider: AgentChoice['provider'],
  start: Patch['router'],
) {
  const known = await inspectPreference(ctx, target, provider, 'known', start?.models);
  const preference = effectivePreference(known.files, known, start);
  const unasked = known.unasked.filter((agent) => ROUTER_AGENTS.includes(agent));
  if (firstChoice(preference.router.models) || !unasked.length)
    return applyPreference(preference, provider, known.catalog);
  const { deviceId, createdBy } = target;
  const live = await ctx.host.inspectCatalog?.(deviceId, createdBy, provider, 'live', unasked);
  const catalog = { ...known.catalog, ...live?.catalog };
  return applyPreference(effectivePreference(known.files, { ...known, catalog }, start), provider, catalog);
}
/** The files as a start would read them. Unlike a start, it keeps going when no Router model can run. */
export async function previewPreference(ctx: Ctx, target: Target, from: CatalogSource) {
  const inspection = await inspectPreference(ctx, target, 'subscription', from);
  return effectivePreference(inspection.files, inspection);
}
/** The files of an open Coordinator read again, and the models with them. */
export async function inspectAgain(ctx: Ctx, row: CoordinatorRow, follow = false) {
  const { overrides = [], router } = row.preference ?? {};
  // What a start or the user chose stays (reload).
  const kept = overrides.some(({ path, by }) => path === 'router.models' && by !== 'session');
  const models = kept ? router?.models.map(({ text }) => text) : undefined;
  const target = follow && row.preference?.broadcast ? { deviceId: row.deviceId, createdBy: row.createdBy } : row;
  const inspection = await inspectPreference(ctx, target, row.defaults.router.provider, 'live', models);
  if (coordinatorRow(ctx.db, row.id)?.preference?.broadcast?.id !== row.preference?.broadcast?.id)
    throw new PreferenceError('invalid', '配置已更新，请重新读取');
  return inspection;
}
export function legacy(row: CoordinatorRow, at: string): Preference {
  const model = (choice: AgentChoice) => [{ text: modelText(choice), choice, problem: null }];
  return {
    source: 'builtin',
    files: [],
    appliedAt: at,
    overrides: [],
    guidelines: '',
    quotaAlerts: [],
    router: {
      models: model(row.defaults.router),
      readProject: row.routerMode === 'in-project',
      notify: row.features.notify_router === true,
      contextLimit: null,
      workerMessages: row.features.worker_messages !== false,
      workHours: null,
      checks: NO_CHECKS,
    },
    worker: { models: model(row.defaults.default) },
    roles: WORKER_ROLES.map((name) => ({
      name,
      ...workerRoleDefinition(name),
      models: row.defaults[name] ? model(row.defaults[name]) : [],
    })),
  };
}
function checkFiles({ files }: Inspection) {
  const failed = files.filter((f) => f.state === 'unreadable' || f.state === 'invalid');
  if (failed.length)
    throw new PreferenceError(
      failed.some((f) => f.problems.includes('dispatcher_offline')) ? 'offline' : 'invalid',
      failed.map((f) => f.path + ' ' + f.problems.join('; ')).join('\n'),
      failed
        .map(({ scope, path, state, errorLines }) => {
          const file = (scope === 'project' ? '项目文件 ' : '全局文件 ') + path;
          if (state === 'unreadable') return file + ' 无法读取';
          if (!errorLines?.length) return file + ' 超过 64 KiB';
          return file + ' 格式错误（第 ' + errorLines.join('、') + ' 行）';
        })
        .join('\n'),
    );
  if (!files.some((f) => f.data)) throw new PreferenceError('missing', '没有找到 coordinator.yaml');
}
function followFile(current: Preference, inspection: Inspection) {
  checkFiles(inspection);
  const { models } = effectivePreference(inspection.files, inspection).router;
  return {
    preference: {
      ...current,
      router: { ...current.router, fileModels: undefined, models },
      appliedAt: inspection.appliedAt,
      overrides: current.overrides.filter((o) => o.path !== 'router.models'),
    },
    dropped: [],
  };
}
function reload(current: Preference, inspection: Inspection) {
  checkFiles(inspection);
  const { files, catalog } = inspection;
  const start: NonNullable<Patch['router']> = {};
  const dropped: string[] = [];
  for (const { by, path } of current.overrides) {
    if (by === 'session') {
      dropped.push(path);
      continue;
    }
    if (path === 'router.readProject') start.read_project = current.router.readProject;
    if (path === 'router.workerMessages') start.worker_messages = current.router.workerMessages;
    if (path === 'router.notify') start.notify = current.router.notify;
    if (path === 'router.models') {
      const models = current.router.models.map((m) => m.text);
      if (models.some((m) => resolveModel(m, catalog, true).choice)) start.models = models;
      else dropped.push(path);
    }
  }
  const preference = effectivePreference(files, inspection, start);
  const model = preference.overrides.find((o) => o.path === 'router.models');
  if (model && current.overrides.some((o) => o.path === model.path && o.by === 'user')) model.by = 'user';
  return { preference, dropped };
}
function patch(current: Preference, input: Patch, catalog: AgentCatalog, at: string, by: 'session' | 'user') {
  const names = new Set(current.roles.map((r) => r.name));
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const role of input.roles ?? []) {
    if (!names.has(role.name) && !role.description) problems.push(role.name + ' 缺少 description');
    if (seen.has(role.name)) problems.push(role.name + ' 重复');
    names.add(role.name);
    seen.add(role.name);
  }
  if (names.size > 30) problems.push('最多 30 个 role');
  if (problems.length) throw new PreferenceError('invalid', problems.join('\n'));
  return { preference: { ...patchPreference(current, input, catalog, by), appliedAt: at }, dropped: [] };
}
/**
 * The device's models changed: every entry resolved again, kept with a record on the Thread for reference.
 * Nothing is written when no entry changes, the Coordinator ended or is from before preferences, or the
 * Router would be left without a model. Sessions already open keep theirs.
 */
export function followCatalog(
  ctx: Ctx,
  tx: Tx,
  id: string,
  catalog: AgentCatalog,
): { moved: ModelMove[]; skipped: ModelSkip[] } {
  const nothing = { moved: [], skipped: [] };
  const row = coordinatorRow(tx, id);
  if (row?.status !== 'open' || !row.preference) return nothing;
  const { preference: followed, moved, skipped } = followPreference(row.preference, catalog);
  if (!moved.length && !skipped.length) return nothing;
  if (!firstChoice(followed.router.models)) return nothing;
  const { preference, defaults } = applyPreference(
    { ...followed, appliedAt: ctx.now() },
    row.defaults.router.provider,
    catalog,
  );
  updateCoordinator(tx, id, { preference, defaults });
  appendSystemEvent(ctx, tx, id, { event: 'models_changed', moved, skipped, preference });
  return { moved, skipped };
}
function appendSystemEvent(ctx: Ctx, tx: Tx, id: string, content: { event: string } & Record<string, unknown>) {
  appendEntry(ctx, tx, id, {
    at: ctx.now(),
    kind: 'system.event',
    from: 'system',
    to: 'router',
    expects: 'info',
    links: [],
    content,
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}
export function changePreference(
  ctx: Ctx,
  tx: Tx,
  id: string,
  inspection: Inspection | undefined,
  input: Patch = {},
  by: 'session' | 'user' = 'session',
) {
  const row = coordinatorRow(tx, id);
  if (row?.status !== 'open') throw new PreferenceError('ended', '这个 Coordinator 已经结束');
  const provider = row.defaults.router.provider;
  const current = row.preference ?? legacy(row, ctx.now());
  const catalog = inspection?.catalog ?? ctx.host.agentCatalog?.(row.deviceId, row.createdBy, provider) ?? {};
  const { preference, dropped } = inspection
    ? by === 'user'
      ? followFile(current, inspection)
      : reload(current, inspection)
    : patch(current, input, catalog, ctx.now(), by);
  const next = applyPreference(preference, provider, catalog);
  updateCoordinator(tx, id, { ...next, features: { ...row.features, ...next.features }, updatedAt: ctx.now() });
  if (inspection && by === 'session')
    appendSystemEvent(ctx, tx, id, { event: 'preference_changed', preference, dropped });
  return { preference, dropped };
}
