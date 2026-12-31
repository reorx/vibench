import { uploads } from '../features/attachments/uploads.ts';
import { z } from 'zod';
import type { AttachmentItems, DraftAttachment } from '../features/attachments/use-attachment-draft.ts';
import { ApiError } from './api/client.ts';
import type {
  AgentEntry,
  ClaudeApiCredentialsView,
  CoordinatorModelChoice,
  DeckCreateIssueInput,
  DeckIssueDetail,
  DeckIssueRow,
  DeckProject,
  DeckProjectRow,
  DeckStartInput,
  StartSettings,
} from './api/types.ts';
import { claudeApiAvailable, directoryEntry } from './claude-provider.ts';
import { sendHold } from './coordinator-draft.ts';
import { checkTitle } from './coordinator-lifecycle.ts';
import { dateName } from './coordinator-name.ts';
import { errorWords } from './coordinator-error.ts';
import { issueTag } from './deck-issues.ts';
import { SIGNAL_BOX_AGENTS } from './device-error.ts';
import type { DeckSync } from './deck-sync.ts';
import { isBlank } from './forms.ts';

type Action = 'note' | 'start';
type Target = {
  projects: DeckProjectRow[] | undefined;
  confirmedProject?: DeckProject;
  scope: string | null;
  /** Where nothing written yet starts from, when the composer was opened for a project of 全部. */
  initialProjectId?: string;
  apiBlock?: string;
  settings?: StartSettings;
  now?: number;
};
type Tag = Pick<DeckIssueRow, 'id' | 'number' | 'projectId' | 'title'>;

/**
 * Whether a start offers Claude 订阅 or Claude API for the Coordinator. Off for now: how the user is to use an
 * API key here is still to be designed (kb/todo.md). The server and the requests keep both. Before turning it
 * on, the Coordinator's model picker has to list the presets of the Provider chosen (providerLocked leaves
 * out the API's).
 */
export const COORDINATOR_PROVIDER_CHOICE: boolean = false;

export interface StartDraft {
  /** Absent follows the account and today's date. Empty means explicitly cleared. */
  name?: string;
  projectId: string | null;
  tags: Tag[];
  text: string;
  attachments: DraftAttachment[];
  expanded: boolean;
  routerModel?: CoordinatorModelChoice;
  provider: 'subscription' | 'api';
  routerMode?: 'isolated' | 'in-project';
  notify?: boolean;
  messages?: boolean;
  pending?: Action;
  unknown?: Action;
  error?: string;
}

export function startDraft(scope: string | null): StartDraft {
  return {
    projectId: scope,
    tags: [],
    text: '',
    attachments: [],
    expanded: false,
    provider: 'subscription',
  };
}

const CROSS_PROJECT = '请先移除原来那个项目的 Issue 标签，再换项目。';

export function shownName(draft: StartDraft, settings: StartSettings, now = Date.now()) {
  return draft.name ?? (settings.dateName ? dateName(now) : '');
}

export function toggleDateName(draft: StartDraft, enabled: boolean, now = Date.now()): StartDraft {
  if (!enabled && draft.name === undefined) return { ...draft, name: dateName(now) };
  if (enabled && isBlank(draft.name ?? '')) return { ...draft, name: undefined };
  return draft;
}
export const TAGGED_NOTE = '带着 Issue 标签时只能开工。要记成新 Issue，请先移除标签。';

export function chooseProject(draft: StartDraft, id: string): StartDraft {
  if (draft.tags.some((tag) => tag.projectId !== id)) return { ...draft, error: CROSS_PROJECT };
  return { ...draft, projectId: id, error: undefined };
}

/**
 * The composer opened from a Coordinator: what is written keeps the project it was written for, anything
 * else starts in the Coordinator's. A draft without words is left by a word taken back or another project
 * tried.
 */
export function openIn(draft: StartDraft, projectId?: string): StartDraft {
  const { pending, unknown, text, attachments, tags } = draft;
  if (pending || unknown) return draft;
  const written = !isBlank(text) || attachments.length > 0 || tags.length > 0;
  if (!written && draft.name !== undefined && (isBlank(draft.name) || /^\d{2}-\d{2}$/.test(draft.name)))
    draft = { ...draft, name: undefined };
  if (projectId === undefined || draft.projectId === projectId || (written && draft.projectId)) return draft;
  return chooseProject(draft, projectId);
}

export function tagIssue(draft: StartDraft, issue: Tag): StartDraft {
  const { id, projectId, number, title } = issue;
  const next = chooseProject(draft, projectId);
  if (next.error || draft.tags.some((tag) => tag.id === id)) return next;
  return { ...next, tags: [...draft.tags, { id, projectId, number, title }] };
}

// Links outlive closure. Use the same current Issue and open links as the drawer, never a draft snapshot.
export function inProgress(issue: DeckIssueDetail) {
  const working = issueTag(issue)?.openCoordinators.map((c) => c.title ?? '新的 Coordinator');
  if (working?.length) return '#' + issue.number + ' 正在「' + working.join('」「') + '」里做。照样能再开一个。';
}

export function routerOverrides({
  routerMode,
  routerModel,
  notify,
  messages,
}: Pick<StartDraft, 'routerMode' | 'routerModel' | 'notify' | 'messages'>) {
  return {
    ...(routerMode && { routerMode }),
    ...(routerModel && { routerModel }),
    ...((notify !== undefined || messages !== undefined) && {
      features: {
        ...(notify !== undefined && { notify_router: notify }),
        ...(messages !== undefined && { worker_messages: messages }),
      },
    }),
  };
}

export function apiProblem(credentials: ClaudeApiCredentialsView | undefined, entries: AgentEntry[] | undefined) {
  if (!credentials) return '正在检查 Claude API 凭据…';
  if (!claudeApiAvailable(credentials))
    return credentials.unreadable
      ? `Claude API Key 无法读取，请到 ${SIGNAL_BOX_AGENTS}替换。`
      : `请到 ${SIGNAL_BOX_AGENTS}配置 Claude API Key。`;
  if (!entries) return '正在检查这个项目的 Claude API…';
  const api = directoryEntry(entries, { agent: 'claude', provider: 'api' });
  const error = api?.error ?? api?.inspection?.error;
  if (error) return 'Claude API 不可用，' + error.message;
  if (!api?.inspection?.installed || !api.inspection.authenticated) return '这台设备的 Claude API 尚不可用。';
  return undefined;
}

export function composerKey(
  event: Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'shiftKey' | 'metaKey' | 'repeat'>,
): Action | undefined {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 || event.repeat) return;
  return event.metaKey ? 'note' : 'start';
}

export function expiredFile(draft: StartDraft, now = Date.now()) {
  const file = draft.attachments.find(
    (item) =>
      item.status === 'done' &&
      (!item.upload || item.uploadedAt === undefined || now - item.uploadedAt >= 24 * 3600_000),
  );
  return file && file.name + ' 的上传已过期，请移除后重新添加。';
}

type Request =
  | { kind: 'error'; reason: string }
  | { kind: 'note'; input: DeckCreateIssueInput }
  | { kind: 'start'; input: DeckStartInput };

// Only the project page can use its own scope confirmation. The global picker always needs a directory row.
export function composerProject(
  projectId: string | null,
  { scope, projects, confirmedProject }: Target,
): DeckProject | undefined {
  if (!projectId || (scope !== null && scope !== projectId)) return;
  if (scope !== null && confirmedProject) return confirmedProject.id === projectId ? confirmedProject : undefined;
  return projects?.find((row) => row.id === projectId);
}

export function composerRequest(draft: StartDraft, action: Action, target: Target): Request {
  const { projectId, text, tags, provider } = draft;
  if (!projectId) return { kind: 'error', reason: '请先选一个项目。' };
  if ((target.scope !== null && projectId !== target.scope) || tags.some((t) => t.projectId !== projectId))
    return { kind: 'error', reason: CROSS_PROJECT };
  if (!composerProject(projectId, target)) {
    if (target.scope !== null) return { kind: 'error', reason: '还没读到这个项目，请重新读取统计。' };
    return {
      kind: 'error',
      reason: target.projects ? '选的项目已经不在了，请重新选择。' : '还没读到项目列表，请刷新页面再试。',
    };
  }
  const hold = sendHold(draft) ?? expiredFile(draft, target.now);
  if (hold) return { kind: 'error', reason: hold };
  const attachments = draft.attachments.flatMap((item) => (item.upload ? [item.upload.id] : []));
  const base = { projectId, ...(attachments.length && { attachments }) };
  if (action === 'note') {
    if (tags.length) return { kind: 'error', reason: TAGGED_NOTE };
    const end = text.indexOf('\n');
    const title = end < 0 ? text : text.slice(0, end);
    if (isBlank(title)) return { kind: 'error', reason: '请在第一行写 Issue 标题。' };
    return { kind: 'note', input: { ...base, title, description: end < 0 ? '' : text.slice(end + 1) } };
  }
  if (!tags.length && !attachments.length && isBlank(text))
    return { kind: 'error', reason: '请写一句话、带上 Issue 或加附件再开工。' };
  if (provider === 'api' && target.apiBlock) return { kind: 'error', reason: target.apiBlock };
  const title = shownName(draft, target.settings ?? { dateName: true }, target.now).trim();
  const problem = title && checkTitle(title);
  if (problem) return { kind: 'error', reason: problem };
  return {
    kind: 'start',
    input: {
      ...base,
      ...(title && { title }),
      text,
      issueIds: tags.map((t) => t.id),
      ...routerOverrides(draft),
      ...(provider === 'api' && { provider }),
    },
  };
}

export interface ComposerSlot {
  get(): StartDraft | undefined;
  set(value: StartDraft | undefined): void;
  clearIf(snapshot: StartDraft): void;
  subscribe(listener: () => void): () => void;
}

export function composerUploads(slot: ComposerSlot, projectId: string | null): AttachmentItems {
  return {
    get: () => slot.get()?.attachments ?? [],
    editText(change) {
      const draft = slot.get();
      if (draft && !draft.pending) slot.set({ ...draft, text: change(draft.text) });
    },
    set(change) {
      const latest = slot.get() ?? startDraft(projectId);
      if (latest.pending) return;
      const before = latest.attachments;
      const after = change(before);
      // An upload can finish after its tile was removed or its entire draft submitted.
      if (before.length === after.length && before.every((item, i) => item === after[i])) return;
      slot.set({ ...latest, attachments: after });
      for (const file of after) {
        let url = file.url;
        if (before.some((old) => old.key === file.key)) continue;
        // Keep previews across unmounts. attachmentDraft revokes individual removals.
        const release = slot.subscribe(() => {
          const next = slot.get();
          const current = next?.attachments.find((item) => item.key === file.key);
          if (!current) {
            uploads.cancel(file.key);
            if (!next && url) URL.revokeObjectURL(url);
            release();
          } else url = current.url;
        });
      }
    },
  };
}

// The slot, including its lock and any lost reply, survives leaving this scope. It never replays a POST.
export async function submitComposer(
  slot: ComposerSlot,
  action: Action,
  target: Target,
  deck: Pick<DeckSync, 'start' | 'create'>,
) {
  const draft = slot.get() ?? startDraft(target.initialProjectId ?? target.scope);
  if (draft.pending || draft.unknown) return;
  const request = composerRequest(draft, action, target);
  if (request.kind === 'error') {
    slot.set({ ...draft, error: request.reason });
    return;
  }
  const sent = { ...draft, pending: action, error: undefined };
  slot.set(sent);
  if (slot.get() !== sent) return;
  try {
    const id =
      request.kind === 'start'
        ? (await deck.start(request.input)).coordinator.summary.id
        : (await deck.create(request.input)).id;
    if (slot.get() !== sent) return;
    slot.clearIf(sent);
    return { kind: action, id };
  } catch (error) {
    if (slot.get() !== sent) return;
    const unknown = !(error instanceof ApiError) || ['outcome_unknown', 'network_error'].includes(error.code);
    const reason =
      error instanceof ApiError && error.code === 'attachments_invalid'
        ? errorWords(error) + ' 请移除无效附件后重新添加。'
        : errorWords(error);
    slot.set(unknown ? { ...draft, unknown: action, error: undefined } : { ...draft, error: reason });
  }
}

// Version handover contains no File, blob URL or live operation. A missing file still blocks both actions.
const model = z.object({
  agent: z.enum(['claude', 'codex', 'agy', 'pi']),
  model: z.string(),
  effort: z.string().nullable(),
});
const kept = z.object({
  name: z.string().optional(),
  projectId: z.string().nullable(),
  text: z.string(),
  expanded: z.boolean(),
  rolesOpen: z.boolean().optional(),
  tags: z.array(
    z.object({
      id: z.string(),
      projectId: z.string(),
      number: z.number(),
      title: z.string(),
    }),
  ),
  provider: z.enum(['subscription', 'api']),
  routerMode: z.enum(['isolated', 'in-project']).optional(),
  notify: z.boolean().optional(),
  messages: z.boolean().optional(),
  routerModel: model.optional(),
  models: z.object({ router: model.optional() }).optional(),
  unknown: z.enum(['start', 'note']).optional(),
  attachments: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      mime: z.string(),
      size: z.number(),
      uploadedAt: z.number().optional(),
      upload: z
        .object({
          id: z.string(),
          name: z.string(),
          mime: z.string(),
          size: z.number(),
          width: z.number().nullable(),
          height: z.number().nullable(),
        })
        .optional(),
    }),
  ),
});

export function handOver(draft: StartDraft | undefined) {
  if (!draft) return;
  const { pending, unknown, attachments, ...fields } = draft;
  return {
    ...fields,
    unknown: pending ?? unknown,
    attachments: attachments.map(({ key, name, mime, size, status, upload, uploadedAt }) => ({
      key,
      name,
      mime,
      size,
      ...(status === 'done' && { upload, uploadedAt }),
    })),
  };
}

export function restoreComposer(value: unknown): StartDraft | undefined {
  const result = kept.safeParse(value);
  if (!result.success) return;
  // Only the old format persisted rolesOpen, even when the section was closed.
  const { rolesOpen, models, ...draft } = result.data;
  if (rolesOpen !== undefined) {
    draft.routerModel = models?.router;
    if (draft.routerMode === 'isolated') delete draft.routerMode;
    if (draft.notify === true) delete draft.notify;
  }
  return {
    ...draft,
    // Kept from before the choice was taken away: the page has nothing to change it back with.
    provider: COORDINATOR_PROVIDER_CHOICE ? draft.provider : 'subscription',
    attachments: result.data.attachments.map((item) =>
      item.upload
        ? { ...item, status: 'done' }
        : { ...item, status: 'failed', error: '上传未完成，请移除后重新选择文件。' },
    ),
  };
}
