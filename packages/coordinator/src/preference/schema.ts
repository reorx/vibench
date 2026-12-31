import { z } from 'zod';
import { workSpan } from '../clocks/work-hours.ts';
import type { AgentChoice } from '../types.ts';

export const MAX_BYTES = 64 * 1024;
const modelForm = '写成 型号:effort，例如 opus:high';
/** `opus: high`, with a space, is a mapping of one key to YAML. In a list of models it can only mean opus:high. */
const fileModel = z.unknown().transform((entry, context) => {
  if (typeof entry === 'string') return entry;
  const [pair, ...more] = entry && typeof entry === 'object' && !Array.isArray(entry) ? Object.entries(entry) : [];
  if (pair && !more.length && typeof pair[1] === 'string') return pair.join(':');
  const empty = pair && !more.length && pair[1] === null;
  context.addIssue({ code: 'custom', message: empty ? '冒号后面没有写 effort' : modelForm });
  return z.NEVER;
});
const models = z.array(fileModel).optional();
const patchModels = z.array(z.string()).optional();
const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 };
/** A span as the file has it, such as 20m, 3h or 7d, in ms; null: not one. */
export function spanMs(text: string): number | null {
  const [, count, unit] = /^([1-9]\d{0,5})([mhd])$/.exec(text) ?? [];
  return count ? Number(count) * UNITS[unit as keyof typeof UNITS] : null;
}
function span(min: string, max: string) {
  const form = '写成数字加单位 m（分钟）、h（小时）或 d（天），例如 20m';
  return z
    .string({ error: form })
    .refine((text) => spanMs(text) !== null, form)
    .refine((text) => {
      const ms = spanMs(text);
      return ms === null || (ms >= spanMs(min)! && ms <= spanMs(max)!);
    }, `范围是 ${min} 到 ${max}`)
    .optional();
}
const checks = z.object({
  task_after: span('5m', '24h'),
  flag_every: span('1h', '24h'),
  file_every: span('15m', '24h'),
  mute_task_max: span('1m', '30d'),
  mute_flag_max: span('1m', '30d'),
});
export const movedHours = '请在「autopilot 和工作时段」页面设置工作时段，并从配置文件删除 work_hours';
const hoursForm = '写成时段的列表，例如 ["09:00-13:00", "15:00-23:00"]。跨午夜写 "22:00-02:00"，全天写 "00:00-24:00"';
const workHours = z
  .array(
    z.string({ error: hoursForm }).refine((text) => workSpan(text) !== null, hoursForm),
    { error: hoursForm },
  )
  .max(24, '最多 24 段');
const router = z.object({
  models,
  read_project: z.boolean().optional(),
  notify: z.boolean().optional(),
  context_limit: z.number().int().min(1000).max(10_000_000).optional(),
  worker_messages: z.boolean().optional(),
  work_hours: workHours.optional(),
  checks: checks.optional(),
});
const worker = z.object({ models });
const limited = (max: number) => z.string().refine((s) => [...s].length <= max, '最多 ' + max + ' 字');
export const role = z.object({
  name: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/)
    .refine((s) => !['router', 'default', 'user', 'system', 'deputy', 'btw'].includes(s), '保留名称'),
  description: limited(500).refine((s) => s.trim().length > 0, '说明不能为空'),
  instructions: limited(2000).optional(),
  models,
  read_only: z.boolean().optional(),
  can_write_tasks: z.boolean().optional(),
  independent_check: z.boolean().optional(),
  full_context: z.boolean().optional(),
});
const quotaAlert = z.object({
  agent: z.enum(['claude', 'codex', 'agy'], { error: '写 claude、codex 或 agy' }),
  below: z
    .int({ error: '写 1 到 99 的整数，剩余低于这个百分比时提醒' })
    .min(1, '写 1 到 99 的整数，剩余低于这个百分比时提醒')
    .max(99, '写 1 到 99 的整数，剩余低于这个百分比时提醒'),
  instructions: z
    .string({ error: '写明到时要 Coordinator 做什么' })
    .refine((s) => s.trim().length > 0, '写明到时要 Coordinator 做什么')
    .refine((s) => [...s].length <= 2000, '最多 2000 字'),
});
const worktrees = z.object({ recycle_after: span('1h', '90d') });
export const preferenceSchema = z.object({
  router: router.optional(),
  worker: worker.optional(),
  roles: z.array(role).max(30).optional(),
  deputy: worker.optional(),
  guidelines: limited(8000).optional(),
  quota_alerts: z.array(quotaAlert, { error: '写成规则的列表' }).max(10, '最多 10 条').optional(),
  worktrees: worktrees.optional(),
});
// Not the Router's to change: the checks look after its own work, the quota alerts are the user's word to it, and
// when a worktree is recycled holds for every Coordinator of the project.
// The file's guidelines change in the file: here the user has lines of their own (own-guidelines.ts).
export const patchSchema = preferenceSchema.omit({ quota_alerts: true, guidelines: true, worktrees: true }).extend({
  router: router
    .omit({ context_limit: true, work_hours: true, checks: true })
    .extend({ models: patchModels })
    .optional(),
  worker: z.object({ models: patchModels }).optional(),
  deputy: z.object({ models: patchModels }).optional(),
  roles: z
    .array(role.partial({ description: true }).extend({ models: patchModels }))
    .max(30)
    .optional(),
});
export const fields = {
  root: { ...preferenceSchema.shape, coordinator: router.optional() },
  router: router.shape,
  checks: checks.shape,
  worker: worker.shape,
  deputy: worker.shape,
  role: role.shape,
  quotaAlert: quotaAlert.shape,
  worktrees: worktrees.shape,
};
export type Config = z.infer<typeof preferenceSchema>;
export type Patch = z.infer<typeof patchSchema>;
export interface PreferredModel {
  text: string;
  choice: AgentChoice | null;
  problem:
    | 'unknown_model'
    | 'ambiguous_model'
    | 'ambiguous_provider' // Pi: several have it, and their prices differ
    | 'unsupported_effort'
    | 'agent_unavailable'
    | 'catalog_unknown'
    | 'slash_effort'
    | 'claude_only' // stored snapshots
    | 'router_unsupported'
    | null;
}
export interface RolePreference {
  name: string;
  description: string;
  instructions: string;
  /** Empty means follow the Worker default. Keep unavailable entries to distinguish an exhausted list. */
  models: PreferredModel[];
  readOnly: boolean;
  canWriteTasks: boolean;
  independentCheck: boolean;
  fullContext: boolean;
}
/** A rule of `quota_alerts`: when less than `below` percent of a 7-day quota is left, the Router gets the instructions. */
export type QuotaAlertRule = z.infer<typeof quotaAlert>;
export interface PreferenceFile {
  scope: 'project' | 'global';
  path: string;
  state: 'ok' | 'invalid' | 'missing' | 'unreadable';
  problems: string[];
}
/** `checks` of the file, in ms; null: the default. */
export interface CheckSettings {
  taskAfterMs: number | null;
  /** Not there: a snapshot of before. */
  flagEveryMs?: number | null;
  /** The same. */
  fileEveryMs?: number | null;
  muteTaskMaxMs: number | null;
  muteFlagMaxMs: number | null;
}
export const NO_CHECKS: CheckSettings = {
  taskAfterMs: null,
  flagEveryMs: null,
  fileEveryMs: null,
  muteTaskMaxMs: null,
  muteFlagMaxMs: null,
};
export interface Preference {
  broadcast?: { id: string; at: string; mode: 'temporary' | 'restore' };
  source: PreferenceFile['scope'] | 'builtin';
  files: PreferenceFile[];
  appliedAt: string;
  overrides: { path: string; by: 'start' | 'session' | 'user' }[];
  router: {
    fileModels?: PreferredModel[];
    models: PreferredModel[];
    readProject: boolean;
    notify: boolean;
    workerMessages: boolean;
    contextLimit: number | null;
    /** `work_hours` of the file, null the default. Not there, as checks: a snapshot of before. */
    workHours?: string[] | null;
    checks?: CheckSettings;
  };
  worker: { models: PreferredModel[] };
  /** What the deputy runs on. Not there: nobody set it, and the built-in list holds (runtime.ts deputyChoice). */
  deputy?: { models: PreferredModel[] };
  roles: RolePreference[];
  guidelines: string;
  /** Only from the file, as worktrees. Not there: a snapshot of before. */
  quotaAlerts?: QuotaAlertRule[];
  /** How long a worktree that nobody uses stays, in ms; null: the default. */
  worktrees?: { recycleAfterMs: number | null };
}
