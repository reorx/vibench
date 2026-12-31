import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { BUILTIN_PREFERENCE_YAML, broadcastResult, globalErrors } from '@vibench/prompts';
import { crdCoordinators, type CoordinatorRow } from '../schema.ts';
import type { Ctx } from '../context.ts';
import type { GlobalPreview, Tx } from '../host.ts';
import { updateCoordinator } from '../store.ts';
import { requestRouterSwitch, switchTiming } from '../commands.ts';
import { processingBatch } from '../control/delivery.ts';
import { loadPreferences } from '../preference/load.ts';
import { parsePreference } from '../preference/parse.ts';
import { role } from '../preference/schema.ts';
import { effectivePreference, namesPi } from '../preference/effective.ts';
import { firstChoice } from '../preference/resolve.ts';
import { applyPreference, preferencePath, readModels } from '../preference/runtime.ts';
import { differences } from '../preference/broadcast-diff.ts';
import { ToolRejection, type ToolDef } from './table.ts';

const list = z.array(z.string().regex(/^[^\s]+$/)).min(1);
const shown = z.strictObject({
  instruction: z.string().regex(/^E:[1-9]\d*$/),
  mode: z.enum(['restore', 'temporary']),
  coordinator: list.optional(),
  worker: list.optional(),
  roles: z
    .array(z.strictObject({ name: role.shape.name, models: list }))
    .min(1)
    .max(30)
    .optional(),
});
const args = shown.refine(
  (a) =>
    (a.mode === 'temporary') === !!(a.coordinator || a.worker || a.roles) &&
    new Set(a.roles?.map((r) => r.name)).size === (a.roles?.length ?? 0),
);
type Input = z.infer<typeof args>;
function targets(tx: Tx) {
  return tx
    .select()
    .from(crdCoordinators)
    .where(eq(crdCoordinators.status, 'open'))
    .orderBy(crdCoordinators.id)
    .all()
    .map((row) => ({ row, switched: switchTiming(tx, row.id) }));
}
function version(tx: Tx, rows: ReturnType<typeof targets>) {
  return JSON.stringify(
    rows.map(({ row: r, switched }) => [
      r.id,
      r.deviceId,
      r.createdBy,
      r.defaults,
      r.preference,
      r.routerMode,
      r.routerSwitch,
      switched,
      switched === 'now' ? processingBatch(tx, r.id)?.n : null,
    ]),
  );
}

async function candidate(ctx: Ctx, row: CoordinatorRow, a: Input) {
  await ctx.host.configReady?.();
  const deviceId = ctx.host.localDeviceId?.() ?? row.deviceId;
  const home = ctx.host.deviceHome?.(deviceId);
  let bytes = '';
  const [file] = await loadPreferences(
    { global: { deviceId, path: preferencePath(home ?? '~') } },
    async (...params) => {
      const read = await ctx.files.readFile(...params);
      if (read.ok) bytes = new TextDecoder('utf8', { ignoreBOM: true }).decode(read.value.bytes);
      return read;
    },
    10000,
    ctx.host.installed,
  );
  if (!file?.data)
    throw new ToolRejection(
      file?.state === 'missing'
        ? '没有找到全局 coordinator.yaml，本次未广播。'
        : '全局配置无法读取或格式无效，本次未广播。',
    );
  // This parsed object belongs only to this request. It never goes back to the file.
  const data = file.data;
  if (a.coordinator) data.router = { ...data.router, models: a.coordinator };
  if (a.worker) data.worker = { models: a.worker };
  if (a.roles) {
    data.roles ??= parsePreference(BUILTIN_PREFERENCE_YAML).data?.roles ?? [];
    for (const patch of a.roles) {
      const target = data.roles.find((r) => r.name === patch.name);
      if (!target) throw new ToolRejection('全局配置没有角色 ' + patch.name + '，本次未广播。');
      target.models = patch.models;
    }
  }
  return { file, bytes };
}
async function resolve(ctx: Ctx, row: CoordinatorRow, file: Awaited<ReturnType<typeof candidate>>['file'], a: Input) {
  const { deviceId, createdBy } = row;
  const provider = row.defaults.router.provider;
  const { catalog } = await readModels(
    async (only) =>
      ctx.host.inspectCatalog?.(deviceId, createdBy, provider, 'live', only) ?? {
        catalog: ctx.host.agentCatalog?.(deviceId, createdBy, provider) ?? {},
        unasked: [],
      },
    namesPi([file]),
  );
  const p = effectivePreference([file], { builtin: BUILTIN_PREFERENCE_YAML, catalog, appliedAt: '' });
  const missing = [
    ...(!firstChoice(p.router.models) ? ['Coordinator'] : []),
    ...(a.worker && !firstChoice(p.worker.models) ? ['Worker'] : []),
    ...p.roles.filter((r) => a.roles?.some((x) => x.name === r.name) && !firstChoice(r.models)).map((r) => r.name),
  ];
  if (missing.length) throw new ToolRejection(missing.join('、') + ' 没有可用型号，本次未广播。');
  return applyPreference(p, provider, catalog);
}

async function prepare(ctx: Ctx, source: CoordinatorRow, a: Input) {
  const { file, bytes } = await candidate(ctx, source, a);
  const rows = targets(ctx.db);
  const before = version(ctx.db, rows);
  const groups = new Map<string, ReturnType<typeof resolve>>();
  const applied = await Promise.all(
    rows.map(({ row }) => {
      const key = JSON.stringify([row.deviceId, row.createdBy, row.defaults.router.provider]);
      if (!groups.has(key)) groups.set(key, resolve(ctx, row, file, a));
      return groups.get(key)!;
    }),
  );
  for (const [i, { row }] of rows.entries()) ctx.host.checkBroadcast?.(ctx.db, row, applied[i]!.defaults);
  const counts = new Map<string, number>();
  const preview: GlobalPreview = {
    mode: a.mode,
    targets: rows.map(({ row, switched }, i) =>
      differences(row, applied[i]!, switched, counts, ctx.limits.worktreeRecycleMs),
    ),
    summary: Array.from(counts, ([line, n]) => n + ' 处　' + line),
  };
  return {
    preview,
    fingerprint: JSON.stringify([bytes, before, applied]),
    current: (tx: Tx) => before === version(tx, targets(tx)),
    value: { preview, applied },
  };
}

export function broadcastTool(ctx: Ctx): ToolDef<Input> {
  return {
    scope: 'global',
    name: 'broadcast_models',
    description: 'broadcast_models',
    onDemand: true,
    sideEffect: true,
    args,
    shown,
    preview: ({ coordinator }, a) => prepare(ctx, coordinator, a),
    handler(tx, { coordinator }, a, value) {
      const { preview, applied } = value as Awaited<ReturnType<typeof prepare>>['value'];
      const at = ctx.now(),
        id = crypto.randomUUID(),
        mode = a.mode;
      const rows = targets(tx);
      for (const [i, { row }] of rows.entries()) {
        const next = applied[i]!;
        ctx.afterCommit(() => ctx.quotaLookedAt.delete(row.id));
        ctx.host.checkBroadcast?.(tx, row, next.defaults);
        updateCoordinator(tx, row.id, {
          ...next,
          features: { ...row.features, ...next.features },
          preference: { ...next.preference, appliedAt: at, broadcast: { id, mode, at } },
          updatedAt: at,
        });
      }
      for (const [i, target] of preview.targets.entries()) {
        const { title: _, id: targetId, ...details } = target;
        const model = applied[i]!.defaults.router;
        if (!model.model) throw new ToolRejection(globalErrors.changed);
        const result = requestRouterSwitch(ctx, tx, targetId, coordinator.id, {
          event: 'switch_requested',
          who: 'router',
          model: { ...model, model: model.model },
          broadcast: { id, mode, ...details },
        });
        if (result.switched !== details.switched) throw new ToolRejection(globalErrors.changed);
      }
      return {
        args: { ...a, broadcastId: id },
        text: broadcastResult(
          mode,
          preview.targets.map((t) => t.switched),
          preview.summary,
        ),
      };
    },
  };
}
