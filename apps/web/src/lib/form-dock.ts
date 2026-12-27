import { z } from 'zod';
import type {
  AgentSelection,
  ClaudeRuntimeOverride,
  InitialKind,
  Issue,
  IssueChoices,
  IssueInput,
  ProtocolError,
} from './api/types.ts';
import { keptAttachments } from './attachments.ts';
import { draftFollowUpForm, FOLLOW_UP_ROWS, followUpForm, type FollowUpForm } from './follow-ups.ts';
import type { DraftAttachment } from '../features/attachments/use-attachment-draft.ts';
import { issueStatusLabel } from './labels.ts';
import { displayStatus, needsReopen, reopenLabel } from './workflow-state.ts';

export const DOCK_KEY = 'vibench.form-dock.v1';
const EXPIRED_UPLOAD = '上传已超过 24 小时，Server 不再保留：删掉后重新添加';
export interface DraftData {
  input: IssueInput;
  followUps: FollowUpForm;
  override: ClaudeRuntimeOverride | null;
  attachments: DraftAttachment[];
  opening: string;
  base: string | null;
  body: 'issue' | 'settings';
  startError: ProtocolError | null;
}
export interface DockEntry {
  id: string;
  issueId?: string;
  projectId: string;
  view: 'detail' | 'form';
  form?: DraftData;
  recovered?: { title: string; description: string };
  updatedAt: number;
}
export interface DockData {
  entries: DockEntry[];
  tombstones: Record<string, number>;
  width: number;
}
export const emptyDock = (): DockData => ({ entries: [], tombstones: {}, width: 480 });

/**
 * A draft's or a started issue's form as it is saved; a new issue's from what the last new issue
 * chose (`choices`, 上次新建 Issue 的选择): the initial session's kind and switches and the four
 * follow-up rows. Its model is left unchosen, `defaultExecution` takes the last one while the
 * device can run it.
 */
export function seedDraft(issue?: Issue, choices?: IssueChoices | null): DraftData {
  const draft: DraftData = {
    input: issue
      ? {
          title: issue.title,
          description: issue.description,
          extraRequirements: issue.run.extraRequirements ?? '',
          workspace: issue.run.workspace === 'worktree' ? 'worktree' : 'main',
          initialKind: issue.run.initialKind,
          planMode: issue.run.planMode,
          designSkills: issue.run.designSkills,
          dependsOn: issue.dependsOn,
          agent: issue.run.agent,
          provider: issue.run.provider === 'api' ? 'api' : issue.run.agent === 'claude' ? 'subscription' : null,
          model: issue.run.model,
          effort: issue.run.effort,
        }
      : // Without a last choice, a new issue plans first, in plan mode, its design skills on should it design.
        {
          title: '',
          description: '',
          extraRequirements: '',
          workspace: 'main',
          initialKind: choices?.initialKind ?? 'planning',
          planMode: choices?.planMode ?? true,
          designSkills: choices?.designSkills ?? true,
          dependsOn: [],
        },
    followUps: draftFollowUpForm(issue?.run ?? choices ?? undefined),
    override: issue?.run.claudeRuntimeOverride ?? null,
    attachments: (issue?.attachments ?? []).map((saved) => ({
      key: saved.id,
      name: saved.name,
      mime: saved.mime,
      size: saved.size,
      status: 'saved',
      saved,
    })),
    opening: '',
    base: issue?.revision ?? null,
    body: issue && issue.run.status !== 'draft' ? 'settings' : 'issue',
    startError: null,
  };
  draft.opening = draftSignature(draft);
  return draft;
}

/** Recover the original fields when an older pin stored only the resolved choice. */
export function restoreFollowUpDraft(draft: DraftData, issue: Issue): DraftData {
  if (draft.base !== issue.revision) return draft;
  let parts: unknown;
  try {
    parts = JSON.parse(draft.opening);
  } catch {
    return draft;
  }
  if (!Array.isArray(parts) || !isRecord(parts[1])) return draft;
  const saved = draftFollowUpForm(issue.run);
  const openingRows = { ...parts[1] };
  let followUps = draft.followUps;
  let upgraded = false;
  for (const kind of FOLLOW_UP_ROWS) {
    const { own, stored } = saved[kind];
    const opened = openingRows[kind];
    if (!stored || !isRecord(opened) || opened.stored || sign([opened.own]) !== sign([own])) continue;
    openingRows[kind] = { ...opened, stored };
    upgraded = true;
    const row = followUps[kind];
    if (!row.stored && sign([row.own]) === sign([opened.own])) {
      followUps = { ...followUps, [kind]: { ...row, stored } };
    }
  }
  if (!upgraded) return draft;
  parts[1] = openingRows;
  return { ...draft, followUps, opening: sign(parts) };
}
/**
 * A new issue's form moved to another project: the device and the issues it depends on belong to
 * the project it was on, so they go back to the new one's defaults (its main device, no
 * dependencies). What is written, the files and the other settings stay.
 */
export function forProject(draft: DraftData): DraftData {
  return { ...draft, input: { ...draft.input, deviceId: undefined, dependsOn: [] } };
}
export function draftSignature(draft: DraftData): string {
  // A merge row that follows the prompts page signs as none: drafts stored before the row signed
  // without it, and read back they are still the drafts they were.
  const { merge, ...followUps } = draft.followUps;
  return sign([
    draft.input,
    merge.own === null && !merge.autoMerge ? followUps : draft.followUps,
    draft.override,
    draft.attachments.map((item) => item.saved?.id ?? item.upload?.id ?? item.key),
  ]);
}
/** The signature's text: every object's keys sorted, so the order they were written in does not count. */
function sign(parts: unknown[]): string {
  return JSON.stringify(parts, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
}
export const isRewritten = (draft: DraftData) => draftSignature(draft) !== draft.opening;
export const uploadExpired = (uploadedAt: number, now = Date.now()) => now - uploadedAt >= 23 * 3600_000;
export const clampWidth = (width: number, viewport: number) =>
  Math.min(Math.max(420, width), Math.max(0, viewport - 40 - 320));
export const chipLabel = (entry: DockEntry, issue?: Issue) =>
  (entry.view === 'form' ? entry.form?.input.title : issue?.title) ||
  issue?.title ||
  (entry.issueId ? 'Issue' : '新建 Issue');
export function chipDetails(entry: DockEntry, project: string, issue?: Issue): string {
  return [
    chipLabel(entry, issue),
    project,
    issue ? issueStatusLabel(displayStatus(issue)) : entry.issueId ? '未读到状态' : '尚未创建',
    entry.view === 'form' ? '表单' : '详情',
    entry.form && isRewritten(entry.form) ? '有没保存的修改' : '没有没保存的修改',
    entry.form && issue && needsReopen(issue)
      ? '请先' + reopenLabel(issue)
      : externallyChanged(entry, issue) ? '在别处改过，请核对后再保存' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
const externallyChanged = (entry: DockEntry, issue?: Issue) =>
  Boolean(entry.view === 'form' && entry.form?.base && issue && issue.revision > entry.form.base);

/** No Issue runs on Pi. */
const issueAgent: z.ZodType<AgentSelection['agent']> = z.enum(['claude', 'codex', 'agy']);
const provider = z.enum(['subscription', 'api']).nullable().optional().catch(undefined);
const selection = z.object({
  agent: issueAgent,
  model: z.string(),
  effort: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
});
const nullableText = z.string().nullable();
const input = z.object({
  title: z.string().catch(''),
  description: z.string().catch(''),
  extraRequirements: nullableText.catch(''),
  workspace: z.enum(['main', 'worktree']).catch('main'),
  // Not readable (a draft from before the initial session): as the upgrade reads it, by plan mode.
  initialKind: z.enum(['planning', 'design', 'default']).optional().catch(undefined),
  planMode: z.boolean().catch(false),
  designSkills: z.boolean().optional().catch(true),
  dependsOn: z.array(z.string()).catch([]),
  agent: issueAgent.optional().catch(undefined),
  provider,
  model: z.string().optional().catch(undefined),
  effort: nullableText.optional().catch(undefined),
});
const override = z
  .object({
    artifact: z.enum(['off', 'design_skills', 'on']).optional(),
    claudeAiSkills: z.boolean().optional(),
    claudeAiPlugins: z.boolean().optional(),
    gitInstructions: z.boolean().optional(),
    manualOnlySkills: z.tuple([]).optional(),
  })
  .nullable()
  .catch(null);
const followUpChoice = z.object({
  own: selection.nullable(),
  stored: z
    .object({
      agent: issueAgent.nullable(),
      model: nullableText,
      effort: nullableText,
      provider: nullableText,
    })
    .optional()
    .catch(undefined),
});
const row = followUpChoice.extend({ on: z.boolean() });
const attachment = z.object({
  id: z.string(),
  name: z.string(),
  mime: z.string(),
  size: z.number().nonnegative(),
  width: z.number().nullable(),
  height: z.number().nullable(),
});
const tile = z.object({
  key: z.string(),
  name: z.string(),
  mime: z.string(),
  size: z.number(),
  status: z.enum(['saved', 'done', 'failed']),
  saved: attachment.extend({ createdAt: z.string() }).optional(),
  upload: attachment.optional(),
  uploadedAt: z.number().optional(),
  error: z.string().optional(),
});
const formShape = z.object({
  input: input.catch(seedDraft().input),
  followUps: z
    .object({
      // Drafts from before the execute row have none: it is read from the form (`upgraded`).
      execute: followUpChoice.optional().catch(undefined),
      review: row.catch(followUpForm().review),
      verification: row.catch(followUpForm().verification),
      // Drafts from before the merge row have none: it follows the prompts page.
      merge: followUpChoice.extend({ autoMerge: z.boolean().optional() }).catch(followUpForm().merge),
    })
    .catch({ ...followUpForm(), execute: undefined }),
  override,
  attachments: z
    .array(z.unknown())
    .catch([])
    .transform((items) =>
      items.flatMap((item) => {
        const read = tile.safeParse(item);
        if (!read.success || (!read.data.saved && !read.data.upload)) return [];
        const held = read.data;
        return [
          {
            ...held,
            ...(!held.saved && uploadExpired(held.uploadedAt ?? 0)
              ? { status: 'failed' as const, error: EXPIRED_UPLOAD }
              : {}),
          },
        ];
      }),
    ),
  opening: z.string().catch(''),
  base: nullableText.catch(null),
  body: z.enum(['issue', 'settings']).catch('issue'),
  startError: z.object({ code: z.string(), message: z.string(), detail: z.string().optional() }).nullable().catch(null),
});
const form = formShape.transform(upgraded);

/** New issues and older Web versions hand over just the text and uploaded files. */
export function readIssueText(kept: unknown, issue?: Issue, choices?: IssueChoices | null): DraftData | undefined {
  if (!isRecord(kept)) return;
  const { title, description, extraRequirements, attachments } = kept;
  if (typeof title !== 'string' || typeof description !== 'string') return;
  if (extraRequirements !== null && typeof extraRequirements !== 'string') return;
  const seed = seedDraft(issue, choices);
  const files = keptAttachments(attachments);
  return {
    ...seed,
    // A legacy draft has no revision. Never let it overwrite today's issue or become settings.
    body: 'issue',
    base: null,
    opening: issue ? '' : seed.opening,
    input: { ...seed.input, title, description, extraRequirements },
    attachments: files?.map(upload => seed.attachments.find(file => file.saved?.id === upload.id) ?? {
      key: upload.id,
      name: upload.name,
      mime: upload.mime,
      size: upload.size,
      status: 'done' as const,
      upload,
    }) ?? seed.attachments,
  };
}

/** The same editor may be handed over by a Web reload or restored from a pinned entry. */
export function readEditor(kept: unknown): DraftData | undefined {
  if (!isRecord(kept) || !isRecord(kept.input) || typeof kept.opening !== 'string') return;
  return form.safeParse(kept).data;
}

/**
 * A draft stored before the initial session and the execute row, read as the upgrade reads an issue
 * (session-kinds spec A「已有的 Issue」): plan mode on is 规划, off 默认; the design skills on; the
 * execute row the configuration the form had (its agent, model and effort), none chosen following.
 * Its opening is read the same way, so a draft not changed is still not changed.
 */
function upgraded(read: z.output<typeof formShape>): DraftData {
  const initialKind = read.input.initialKind ?? kindOf(read.input.planMode);
  const execute = read.followUps.execute ?? { own: executeOf(read.input) };
  return {
    ...read,
    input: { ...read.input, initialKind, designSkills: read.input.designSkills ?? true },
    followUps: { ...read.followUps, execute },
    opening:
      read.input.initialKind === undefined || read.followUps.execute === undefined
        ? upgradedOpening(read.opening)
        : read.opening,
  } as DraftData;
}

const kindOf = (planMode: unknown): InitialKind => (planMode === true ? 'planning' : 'default');

/** The execute row of a form from before it: what its execution row (the issue's agent, model, effort) was. */
function executeOf(held: {
  agent?: unknown;
  model?: unknown;
  effort?: unknown;
  provider?: unknown;
}): AgentSelection | null {
  const read = selection.safeParse({
    agent: held.agent,
    model: held.model,
    effort: held.effort ?? null,
    provider: held.provider,
  });
  return read.success ? read.data : null;
}

/** The opening of a draft from before the initial session, signed as `upgraded` reads the draft. */
function upgradedOpening(opening: string): string {
  try {
    const parts: unknown = JSON.parse(opening);
    if (!Array.isArray(parts) || !isRecord(parts[0]) || !isRecord(parts[1])) return opening;
    const [held, followUps, ...rest] = parts as [Record<string, unknown>, Record<string, unknown>, ...unknown[]];
    return sign([
      { initialKind: kindOf(held.planMode), designSkills: true, ...held },
      { execute: { own: executeOf(held) }, ...followUps },
      ...rest,
    ]);
  } catch {
    return opening;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const entry = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    issueId: z.string().min(1).optional(),
    view: z.enum(['detail', 'form']),
    updatedAt: z.number().finite(),
    form: form.optional(),
    recovered: z.object({ title: z.string(), description: z.string() }).optional(),
  })
  .refine((value) => (value.view === 'form' ? Boolean(value.form) : Boolean(value.issueId)));

/** Storage is untrusted; one malformed entry never hides the rest. */
export function readDock(text: string | null): DockData {
  try {
    const raw = z
      .object({
        entries: z.array(z.unknown()).catch([]),
        tombstones: z.record(z.string(), z.number().finite()).catch({}),
        width: z.number().finite().min(420).max(10000).catch(480),
      })
      .parse(JSON.parse(text ?? '{}'));
    const entries = raw.entries.flatMap((value) => {
      const read = entry.safeParse(value);
      return read.success ? [read.data] : [];
    });
    return { ...mergeDock(emptyDock(), { ...raw, entries }), width: raw.width };
  } catch {
    return emptyDock();
  }
}
export function mergeDock(local: DockData, remote: DockData, active?: string): DockData {
  const tombstones = { ...local.tombstones };
  for (const [id, stamp] of Object.entries(remote.tombstones)) tombstones[id] = Math.max(stamp, tombstones[id] ?? 0);
  const entries = new Map(local.entries.map((item) => [item.id, item]));
  for (const item of remote.entries)
    if (item.id !== active && item.updatedAt > (entries.get(item.id)?.updatedAt ?? -1)) entries.set(item.id, item);
  return {
    width: local.width,
    tombstones,
    entries: [...entries.values()]
      .filter((item) => item.id === active || item.updatedAt > (tombstones[item.id] ?? -1))
      .sort((a, b) => b.updatedAt - a.updatedAt),
  };
}
/** File and object URLs belong to a tab; only completed uploads survive reopening the browser. */
export function writeDock(data: DockData): string {
  return JSON.stringify(data, (key, value: unknown) =>
    key === 'file' || key === 'url'
      ? undefined
      : key === 'attachments' && Array.isArray(value)
        ? value.filter((item) => item.saved || item.upload)
        : value,
  );
}
