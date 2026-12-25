import { type ApiClient, ApiError } from '@/lib/api/client.ts';
import type {
  AgentPresetState,
  Issue,
  IssueRun,
  IssueChoices,
  IssueEditChange,
  IssueInput,
  IssuePreview,
  IssuePreviewInput,
  Project,
  ProjectSummary,
  StartResult,
} from '@/lib/api/types.ts';
import { defaultCategories } from '../fixtures.ts';
import { start, ISSUE_DEVICE_LOCKED, wrongDevice } from './sessions.ts';
import { issueRef } from '@vibench/connection/issue-ref';
import { composeLaunch } from '@vibench/prompts';
import { initialInput } from './prompts.ts';
import { followUpSelection } from './submissions.ts';
import { BUILT_IN_EXECUTION } from '@/lib/agent-picker.ts';
import { apiError, notFound, type Stage } from './stage.ts';
import type { StoredPreset } from './world.ts';
import { savedOverride } from './claude-runtime.ts';
import { providerFailure } from './claude-api.ts';
import { directoryEntries } from './agent-directory.ts';
import { recheckAgents } from './coordinators.ts';
import { check } from './folders.ts';
import { restoreProject } from './project-management.ts';
import { setStep } from './setup-guide.ts';
import { providerOf } from '@/lib/claude-provider.ts';
import { ended, record } from './activities.ts';
import { bindAttachments } from './attachments.ts';
import { type IssueChanges, withChanges } from '../issue-changes.ts';

// The account, the devices and their agents, the projects with their categories, and the issues:
// reading them, creating and editing drafts, moving them between columns. Starting one, from the
// form, the board or the issue page, is sessions.ts's `start`.

export function projectCalls(
  stage: Stage,
): Pick<
  ApiClient,
  | 'listAgentPresets'
  | 'saveAgentPreset'
  | 'useAgentPreset'
  | 'deleteAgentPreset'
  | 'restoreAgentPreset'
  | 'getIssueChoices'
  | 'logout'
  | 'me'
  | 'listAgents'
  | 'listDevices'
  | 'listProjects'
  | 'getProject'
  | 'addProject'
  | 'listCategories'
  | 'moveIssue'
  | 'listIssues'
  | 'listIssueRefs'
  | 'getIssue'
  | 'createIssue'
  | 'updateIssue'
  | 'issuePreview'
  | 'previewPrompt'
> {
  return {
    listAgentPresets: () => {
      stage.presetReads++;
      return stage.answer('listAgentPresets', () => presetView(stage.world.agentPresets ?? []));
    },
    // As the server's AgentPresets: one per agent, model and effort; saving a removed one again
    // brings it back as if saved now (no last use, after the others), restoring keeps both.
    saveAgentPreset: (input) => {
      stage.presetWrites.push({ call: 'save', input: structuredClone(input) });
      return stage.answer('saveAgentPreset', () => {
        const provider = providerOf(input);
        if (input.agent && input.agent !== 'claude' && input.provider != null)
          throw apiError({ status: 400, code: 'invalid_request', message: '只有 Claude 可以选择 Provider' });
        const stored = (stage.world.agentPresets ??= []);
        const existing = stored.find(
          (p) =>
            p.agent === input.agent &&
            providerOf(p) === provider &&
            p.model === input.model &&
            p.effort === input.effort,
        );
        if (existing) {
          existing.modelName = input.modelName;
          if (existing.deletedAt) {
            Object.assign(existing, { deletedAt: null, usedAt: null });
            stored.push(...stored.splice(stored.indexOf(existing), 1));
          }
        } else stored.push({ id: `preset-${stored.length + 1}`, ...input, provider, usedAt: null, deletedAt: null });
        return presetView(stored);
      });
    },
    useAgentPreset: (id) => {
      stage.presetWrites.push({ call: 'use', id });
      return stage.answer('useAgentPreset', () =>
        changePreset(stage, id, false, (preset) => (preset.usedAt = new Date().toISOString())),
      );
    },
    deleteAgentPreset: (id) => {
      stage.presetWrites.push({ call: 'delete', id });
      return stage.answer('deleteAgentPreset', () =>
        changePreset(stage, id, false, (preset) => (preset.deletedAt = new Date().toISOString())),
      );
    },
    restoreAgentPreset: (id) => {
      stage.presetWrites.push({ call: 'restore', id });
      return stage.answer('restoreAgentPreset', () =>
        changePreset(stage, id, true, (preset) => (preset.deletedAt = null)),
      );
    },
    getIssueChoices: () =>
      stage.answer('getIssueChoices', () => stage.world.issueChoices ?? { choices: null, updatedAt: null }),
    logout: () => {
      stage.logoutCalls++;
      return stage.answer('logout', () => undefined);
    },
    me: () => stage.answer('me', () => stage.world.user),

    listAgents: (deviceId, _projectId, refresh, agent) =>
      stage.answer('listAgents', () => {
        if (refresh) recheckAgents(stage, deviceId, agent);
        return directoryEntries(stage, deviceId).filter((entry) => agent === undefined || entry.agent === agent);
      }),
    listDevices: () => {
      stage.deviceReads++;
      // A removed device is no longer listed.
      return stage.answer('listDevices', () =>
        stage.world.devices.filter((device) => !device.removed).map((device) => stage.deviceView(device)),
      );
    },
    listProjects: () =>
      stage.answer('listProjects', () => stage.liveProjects().map((project) => summary(stage, project))),
    getProject: (projectId) => stage.answer('getProject', () => stage.project(projectId)),
    addProject: (input) => {
      const snapshot = structuredClone(input);
      stage.receivedProjects.push(snapshot);
      return stage.answer('addProject', () => addProject(stage, snapshot));
    },

    listCategories: (projectId) =>
      stage.answer('listCategories', () => {
        stage.project(projectId);
        return stage.world.categories.filter((c) => c.projectId === projectId).sort((a, b) => a.position - b.position);
      }),
    moveIssue: (issueId, categoryId) => stage.answer('moveIssue', () => moveIssue(stage, issueId, categoryId)),
    listIssues: (projectId) =>
      stage.answer('listIssues', () =>
        stage.world.issues
          .filter((issue) => issue.projectId === projectId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      ),
    listIssueRefs: (projectId) =>
      stage.answer('listIssueRefs', () =>
        stage.world.issues
          .filter((issue) => issue.projectId === projectId)
          .sort((a, b) => b.number - a.number)
          .map(issueRef),
      ),
    getIssue: (issueId) => stage.answer('getIssue', () => stage.issue(issueId)),
    createIssue: (projectId, input, { start }) => {
      stage.receivedIssueWrites.push({ method: 'createIssue', id: projectId, input: structuredClone(input), start });
      return stage.answer('createIssue', () => createIssue(stage, projectId, input, start));
    },
    updateIssue: (issueId, input) => {
      stage.receivedIssueWrites.push({ method: 'updateIssue', id: issueId, input: structuredClone(input) });
      return stage.answer('updateIssue', () => {
        const { expectedRevision, ...changes } = input;
        stage.checkRevision(stage.issue(issueId), expectedRevision);
        return updateIssue(stage, issueId, changes);
      });
    },
    issuePreview: (issueId) =>
      stage.answer('issuePreview', () => preview(stage, { issueId, description: stage.issue(issueId).description })),
    previewPrompt: (input) => stage.answer('previewPrompt', () => preview(stage, input)),
  };
}

/**
 * A project as the project list has it: every category with its number of issues, and the latest
 * updatedAt of its issues and their sessions; null without issues (kb/docs/server-api.md, 项目).
 */
/**
 * The presets as the server lists them (domain/agent-presets.ts's `view`): removed ones left out,
 * the used ones by their last use, the newest first, then the never used, saved last first;
 * lastUsedId is the first when it was ever used.
 */
function presetView(stored: StoredPreset[]): AgentPresetState {
  const presets = stored
    .map((preset, index) => ({ preset, index }))
    .filter(({ preset }) => !preset.deletedAt)
    .sort((a, b) => {
      if (a.preset.usedAt !== b.preset.usedAt) {
        if (a.preset.usedAt === null) return 1;
        if (b.preset.usedAt === null) return -1;
        return a.preset.usedAt > b.preset.usedAt ? -1 : 1;
      }
      return b.index - a.index;
    })
    .map(({ preset: { deletedAt: _deletedAt, ...preset } }) => ({ ...preset, provider: providerOf(preset) }));
  return { presets, lastUsedId: presets[0]?.usedAt ? presets[0].id : null };
}

/** Changes the preset that is (`removed`: is not) listed; 404 not_found for any other, as the server. */
function changePreset(
  stage: Stage,
  id: string,
  removed: boolean,
  change: (preset: StoredPreset) => void,
): AgentPresetState {
  const stored = stage.world.agentPresets ?? [];
  const preset = stored.find((p) => p.id === id && Boolean(p.deletedAt) === removed);
  if (!preset) throw new ApiError(404, 'not_found', 'Preset 不存在');
  change(preset);
  return presetView(stored);
}

function summary(stage: Stage, project: Project): ProjectSummary {
  const issues = stage.world.issues.filter((issue) => issue.projectId === project.id);
  const times = issues.flatMap((issue) => [
    issue.updatedAt,
    ...stage.sessionsOf(issue).map((session) => session.updatedAt),
  ]);
  return {
    ...project,
    categoryCounts: stage.world.categories
      .filter((category) => category.projectId === project.id)
      .sort((a, b) => a.position - b.position)
      .map(({ id, type, name, position }) => ({
        categoryId: id,
        type,
        name,
        position,
        count: issues.filter((issue) => issue.board.categoryId === id).length,
      })),
    lastActivityAt: times.reduce<string | null>((latest, at) => (latest === null || at > latest ? at : latest), null),
    lastIssueCreatedAt: issues.reduce<string | null>(
      (latest, { createdAt }) => (latest === null || createdAt > latest ? createdAt : latest),
      null,
    ),
  };
}


function addProject(stage: Stage, input: Parameters<ApiClient['addProject']>[0]) {
  const devices = stage.world.devices.filter((device) => !device.removed);
  if (input.deviceId === undefined) {
    if (devices.length === 0) throw apiError({ status: 409, code: 'no_device', message: '还没有 Dispatcher 连接过' });
    if (devices.length > 1)
      throw apiError({ status: 400, code: 'device_required', message: '有多台设备，需要指定 deviceId' });
  }
  const device = input.deviceId === undefined ? devices[0] : devices.find((device) => device.id === input.deviceId);
  if (!device) throw notFound();
  if (!device.online) throw apiError({ status: 503, code: 'dispatcher_offline', message: '所选 Dispatcher 不在线' });
  const { path: dir, root: path, git, branch, tooBroad } = check(stage, device.id, input.path);
  if (tooBroad) throw apiError({ status: 400, code: 'path_too_broad', message: '不能把整个个人文件夹作为项目' });
  const held = stage.world.projects.find((project) => project.deviceId === device.id && project.path === path);
  if (held?.deletedAt) return { ...restoreProject(stage, held.id), dir, restored: true };
  if (held) throw apiError({ status: 409, code: 'project_exists', message: '这个仓库已经添加过了' });
  const project: Project = {
    id: `prj_${stage.newId()}`,
    deviceId: device.id,
    name: input.name ?? path.split('/').at(-1) ?? path,
    path,
    git,
    currentBranch: branch,
    createdAt: stage.now(),
    deletedAt: null,
  };
  stage.world.projects.push(project);
  stage.world.categories.push(...defaultCategories(project.id));
  if (stage.world.setupGuide) stage.world.setupGuide = setStep(stage.world.setupGuide, 'project', 'done');
  stage.push({ type: 'deck.changed', projectId: project.id });
  return { ...project, dir, restored: false };
}

/**
 * The first message a start would send (the server's IssueService.preview): the description; for a
 * design session, the design prompt with it and the page format of a session with the design skills
 * (Claude, the switch on) or without (Codex, or the switch off), `origin: 'design'`; for a planning
 * session without plan mode, the planning prompt with it, `origin: 'planning'` (spec B). What the
 * request leaves out is the issue's (`issueId`), else a new issue's default (规划 in plan mode, skills
 * on, Claude); the prompt's other values the issue's, overlaid with the request's title and
 * additional requirements, without an issue empty.
 */
function preview(stage: Stage, input: IssuePreviewInput): IssuePreview {
  const issue = input.issueId ? stage.issue(input.issueId) : undefined;
  const { text, origin } = composeLaunch({
    message: initialInput(stage, {
      issue,
      initialKind: input.initialKind ?? issue?.run.initialKind ?? 'planning',
      planMode: input.planMode ?? issue?.run.planMode ?? true,
      agent: input.agent ?? issue?.run.agent ?? 'claude',
      designSkills: input.designSkills ?? issue?.run.designSkills ?? true,
      description: input.description,
      title: input.title,
      extraRequirements: input.extraRequirements,
    }),
  });
  return origin === 'planning' || origin === 'design' ? { text, origin } : { text };
}

export function createIssue(
  stage: Stage,
  projectId: string,
  input: IssueInput,
  startNow: boolean,
  light = false,
): StartResult {
  stage.project(projectId);
  // A new issue plans first; with plan mode, or without it by the planning prompt (spec B).
  if (startNow && input.description === '') {
    throw apiError({ status: 400, code: 'invalid_request', message: '✖ 启动时描述不能为空\n  → at description' });
  }
  if (input.agent && input.agent !== 'claude' && input.provider != null)
    throw apiError({ status: 400, code: 'invalid_request', message: '只有 Claude 可以选择 Provider' });
  if (wrongDevice(stage, projectId, input.deviceId))
    throw apiError({ status: 400, code: 'invalid_request', message: ISSUE_DEVICE_LOCKED });
  const now = stage.now();
  const { attachments, title, description, dependsOn, ...fields } = input;
  const number = Math.max(0, ...stage.world.issues.filter((i) => i.projectId === projectId).map((i) => i.number)) + 1;
  const run: IssueRun = {
    ...fields,
    taskBranch: `vibench/${number}`,
    // The server refuses a new issue without agent and model; the stories always give them.
    deviceId: input.deviceId ?? null,
    agent: input.agent ?? 'claude',
    provider: input.agent && input.agent !== 'claude' ? null : (input.provider ?? 'subscription'),
    model: input.model ?? BUILT_IN_EXECUTION.model,
    effort: input.effort ?? null,
    initialKind: input.initialKind ?? 'planning',
    designSkills: input.designSkills ?? true,
    // The execute row following the prompts page.
    executeAgent: input.executeAgent ?? null,
    executeProvider: input.executeProvider ?? null,
    executeModel: input.executeModel ?? null,
    executeEffort: input.executeEffort ?? null,
    delivery: null,
    worktree: null,
    // New issues: verification ticked, Code Review not, both following the prompts page.
    autoReview: input.autoReview ?? false,
    reviewAgent: input.reviewAgent ?? null,
    reviewProvider: input.reviewProvider ?? null,
    reviewModel: input.reviewModel ?? null,
    reviewEffort: input.reviewEffort ?? null,
    verificationMode: input.verificationMode ?? 'auto',
    verificationAgent: input.verificationAgent ?? null,
    verificationProvider: input.verificationProvider ?? null,
    verificationModel: input.verificationModel ?? null,
    verificationEffort: input.verificationEffort ?? null,
    mergeAgent: input.mergeAgent ?? null,
    mergeProvider: input.mergeProvider ?? null,
    mergeModel: input.mergeModel ?? null,
    mergeEffort: input.mergeEffort ?? null,
    autoMerge: input.autoMerge ?? false,
    toMergeAt: null,
    queue: null,
    mainHold: null,
    mainReleasedAt: null,
    // Kept as the items that differ from the account's runtime now (只记差异); none without.
    claudeRuntimeOverride: savedOverride(stage, input.claudeRuntimeOverride ?? null),
    status: 'draft',
    errorText: null,
    session: null,
    sessions: [],
    attention: null,
    shelf: null,
    endedAt: null,
  };
  const issue: Issue = {
    id: `iss_${stage.newId()}`,
    projectId,
    number,
    title,
    description,
    attachments: [],
    dependsOn,
    state: 'open',
    planned: false,
    createdAt: now,
    updatedAt: now,
    endedAt: null,
    run,
    board: { categoryId: stage.firstCategory(projectId, 'backlog').id },
    revision: now,
  };
  checkFollowUps(stage, issue);
  if (attachments?.length) bindAttachments(stage, issue, attachments);
  stage.world.issues.push(issue);
  if (!light) rememberChoices(stage, issue);
  record(stage, issue.id, 'created', {
    title: issue.title,
    description: issue.description,
    extraRequirements: issue.run.extraRequirements,
  });
  if (startNow) return start(stage, issue, 'createIssue');
  return { issue, startError: null };
}

/** Into In Progress it is the start's, with its confirmation of the master's uncommitted changes (KI-86). */
function moveIssue(stage: Stage, issueId: string, categoryId: string): StartResult {
  const issue = stage.issue(issueId);
  const category = stage.world.categories.find((c) => c.id === categoryId && c.projectId === issue.projectId);
  if (!category) throw apiError({ status: 400, code: 'invalid_request', message: '类别不存在或不属于这个项目' });
  if (issue.board.categoryId === categoryId) return { issue, startError: null };
  if (
    (category.type !== 'in_progress' && issue.state !== 'open') ||
    issue.run.status !== 'draft' ||
    !['backlog', 'todo', 'in_progress'].includes(category.type)
  )
    throw apiError({
      status: 409,
      code: 'issue_not_movable',
      message: '已启动的 Issue 不能换列；In Review、To Merge 和 Done 由系统决定',
    });
  if (category.type === 'in_progress') {
    const device = stage.world.devices.find((d) => d.id === stage.project(issue.projectId).deviceId);
    if (!device?.online) return { issue, startError: { code: 'dispatcher_offline', message: 'Dispatcher 不在线' } };
    return start(stage, issue, 'moveIssue', categoryId);
  }
  stage.setIssue(issue, { board: { categoryId } });
  return { issue, startError: null };
}

/**
 * What a started issue can still change, as the server has it: its four rows (execution, Code
 * Review, verification, merge), the two ticks, its Claude runtime override and its additional verification
 * requirements, for the sessions after. Not its initial session's configuration, which has run
 * (session-kinds spec A「已启动的 Issue」): 409 issue_not_editable.
 */
const STARTED_FIELDS = new Set([
  'extraRequirements',
  'claudeRuntimeOverride',
  'executeAgent',
  'executeProvider',
  'executeModel',
  'executeEffort',
  'autoReview',
  'autoMerge',
  'reviewAgent',
  'reviewProvider',
  'reviewModel',
  'reviewEffort',
  'verificationMode',
  'verificationAgent',
  'verificationProvider',
  'verificationModel',
  'verificationEffort',
  'mergeAgent',
  'mergeProvider',
  'mergeModel',
  'mergeEffort',
]);

/** The follow-up settings and the Claude runtime override: not among the edits the activity records. */
const FOLLOW_UP_SETTINGS = new Set([
  'claudeRuntimeOverride',
  'executeAgent',
  'executeProvider',
  'executeModel',
  'executeEffort',
  'autoReview',
  'autoMerge',
  'reviewAgent',
  'reviewProvider',
  'reviewModel',
  'reviewEffort',
  'verificationMode',
  'verificationAgent',
  'verificationProvider',
  'verificationModel',
  'verificationEffort',
  'mergeAgent',
  'mergeProvider',
  'mergeModel',
  'mergeEffort',
]);

const ROW_NAMES = { execute: '执行', review: 'Code Review', verification: '验证', merge: '合并' } as const;

/**
 * The server's rules for the rows (IssueService.update): the initial session's agent switching names
 * its model; planning keeps plan mode; each of the four rows switching agent names its model;
 * switching agent or model without an effort clears it. The rows as saved then pass `checkFollowUps`.
 */
function checkRows(issue: Issue, changes: Partial<IssueInput>): Partial<IssueInput> {
  const fields = { ...changes };
  const invalid = (message: string) => apiError({ status: 400, code: 'invalid_request', message });
  const switched = fields.agent !== undefined && fields.agent !== issue.run.agent;
  if (switched && fields.model === undefined) throw invalid('切换 Agent 时请同时选择模型');
  if (switched && fields.provider === undefined) fields.provider = fields.agent !== 'claude' ? null : 'subscription';
  if ((fields.agent ?? issue.run.agent) !== 'claude' && fields.provider != null)
    throw invalid('只有 Claude 可以选择 Provider');
  if (
    (switched ||
      (fields.provider !== undefined && fields.provider !== issue.run.provider) ||
      (fields.model !== undefined && fields.model !== issue.run.model)) &&
    fields.effort === undefined
  )
    fields.effort = null;
  if (fields.provider === null && (fields.agent ?? issue.run.agent) === 'claude') fields.provider = 'subscription';
  for (const kind of ['execute', 'review', 'verification', 'merge'] as const) {
    const [agentKey, modelKey, effortKey, providerKey] = [
      `${kind}Agent`,
      `${kind}Model`,
      `${kind}Effort`,
      `${kind}Provider`,
    ] as const;
    const own = fields[agentKey] !== undefined && fields[agentKey] !== issue.run[agentKey];
    if (own && fields[modelKey] === undefined) throw invalid(`切换${ROW_NAMES[kind]}用的 Agent 时请同时选择模型`);
    if (own && fields[providerKey] === undefined)
      fields[providerKey] = fields[agentKey] === 'claude' ? 'subscription' : null;
    if (
      (own ||
        (fields[providerKey] !== undefined && fields[providerKey] !== issue.run[providerKey]) ||
        (fields[modelKey] !== undefined && fields[modelKey] !== issue.run[modelKey])) &&
      fields[effortKey] === undefined
    )
      fields[effortKey] = null;
  }
  return fields;
}

/**
 * A row's own agent other than its base's has a model (the server's checkFollowUps): the execute
 * row's base is the built-in default, the others' what the execute row runs on (followUpSelection).
 */
function checkFollowUps(stage: Stage, issue: Issue): void {
  for (const kind of ['execute', 'review', 'verification', 'merge'] as const) {
    const base = kind === 'execute' ? BUILT_IN_EXECUTION : followUpSelection(stage, issue, 'execute');
    const effectiveAgent =
      kind === 'execute' ? (stage.world.followUpAgentSettings?.execute?.agent ?? base.agent) : base.agent;
    if ((issue.run[`${kind}Agent`] ?? effectiveAgent) !== 'claude' && issue.run[`${kind}Provider`] !== null)
      throw apiError({ status: 400, code: 'invalid_request', message: '只有 Claude 可以选择 Provider' });
    if (
      issue.run[`${kind}Agent`] !== null &&
      issue.run[`${kind}Agent`] !== base.agent &&
      issue.run[`${kind}Model`] === null
    )
      throw apiError({
        status: 400,
        code: 'invalid_request',
        message: `${ROW_NAMES[kind]}用的 Agent 与默认不同时，要同时选择它的模型`,
      });
  }
}

/** An edit's fields as changes to the issue: the issue's own at the top, the rest its execution's. */
function issueChanges(fields: Omit<Partial<IssueInput>, 'attachments'>): IssueChanges {
  const { title, description, dependsOn, ...run } = fields;
  return {
    ...(title !== undefined && { title }),
    ...(description !== undefined && { description }),
    ...(dependsOn !== undefined && { dependsOn }),
    run,
  };
}

function updateIssue(stage: Stage, issueId: string, changes: Partial<IssueInput>): Issue {
  const issue = stage.issue(issueId);
  if (ended(issue)) throw apiError({ status: 409, code: 'issue_ended', message: 'Issue 已结束，重新打开后才能修改' });
  const startedOnly = Object.keys(changes).every((field) => STARTED_FIELDS.has(field));
  if (issue.run.status !== 'draft' && !startedOnly) {
    throw apiError({
      status: 409,
      code: 'issue_not_editable',
      message: '只有草稿可以修改；已启动的 Issue 只能改 Agents 设置和额外验收要求',
    });
  }
  if (wrongDevice(stage, issue.projectId, changes.deviceId))
    throw apiError({ status: 400, code: 'invalid_request', message: ISSUE_DEVICE_LOCKED });
  // A start made its worktree and was then turned down: it stays a worktree issue (S1, 8da515d).
  if (changes.workspace === 'main' && issue.run.workspace === 'worktree' && issue.run.worktree)
    throw apiError({
      status: 409,
      code: 'issue_not_editable',
      message: 'worktree 已经建好或正在建，工作区不能再改成主分支',
    });
  changes = checkRows(issue, changes);
  if (changes.claudeRuntimeOverride !== undefined)
    changes = { ...changes, claudeRuntimeOverride: savedOverride(stage, changes.claudeRuntimeOverride) };
  const { attachments, ...fields } = changes;
  checkFollowUps(stage, withChanges(issue, issueChanges(fields)));
  applyEdit(stage, issue, changes, 'form');
  return issue;
}

/** Whether a write took place. A form can save run settings even without an edited activity. */
export function applyEdit(stage: Stage, issue: Issue, changes: Partial<IssueInput>, source: 'form' | 'deck'): boolean {
  const edits: IssueEditChange[] = [];
  const { attachments, ...fields } = changes;
  const bound = attachments === undefined ? undefined : bindAttachments(stage, issue, attachments);
  for (const field of Object.keys(fields) as Array<keyof typeof fields>) {
    // The follow-up settings are not among the edits the activity records.
    if (FOLLOW_UP_SETTINGS.has(field) || field === 'provider') continue;
    const before =
      field === 'title' || field === 'description' || field === 'dependsOn' ? issue[field] : issue.run[field];
    const after = fields[field];
    const same =
      field === 'dependsOn'
        ? JSON.stringify([...(before as string[])].sort()) === JSON.stringify([...(after as string[])].sort())
        : before === after;
    if (same) {
      if (source === 'deck' && field === 'dependsOn') delete fields.dependsOn;
      continue;
    }
    const snapshot = (ids: string[]) =>
      ids.map((id) => ({ id, number: stage.issue(id).number, title: stage.issue(id).title }));
    edits.push(
      field === 'dependsOn'
        ? { field, before: snapshot(before as string[]), after: snapshot(after as string[]) }
        : ({ field, before, after } as IssueEditChange),
    );
  }
  if (bound?.changed) edits.push({ field: 'attachments', before: bound.before, after: bound.after });
  if (source === 'deck' && !edits.length) return false;
  const before = choicesOf(issue);
  const wasDraft = issue.run.status === 'draft';
  stage.setIssue(issue, { ...issueChanges(fields), ...(bound && { attachments: issue.attachments }) });
  // A draft is still the new issue's form: its choices changed are the last ones made.
  if (wasDraft && JSON.stringify(before) !== JSON.stringify(choicesOf(issue))) rememberChoices(stage, issue);
  if (edits.length) record(stage, issue.id, 'edited', { changes: edits });
  return true;
}

/** The fields of 上次新建 Issue 的选择, as the server's domain/issue-choices.ts. */
const CHOICES = [
  'initialKind',
  'planMode',
  'designSkills',
  'agent',
  'provider',
  'model',
  'effort',
  'executeAgent',
  'executeProvider',
  'executeModel',
  'executeEffort',
  'autoReview',
  'reviewAgent',
  'reviewProvider',
  'reviewModel',
  'reviewEffort',
  'verificationMode',
  'verificationAgent',
  'verificationProvider',
  'verificationModel',
  'verificationEffort',
  'mergeAgent',
  'mergeProvider',
  'mergeModel',
  'mergeEffort',
] as const satisfies readonly (keyof IssueChoices)[];

function choicesOf(issue: Issue): IssueChoices {
  return Object.fromEntries(CHOICES.map((field) => [field, issue.run[field]])) as IssueChoices;
}

/** The issue's choices become the account's last (上次新建 Issue 的选择). */
function rememberChoices(stage: Stage, issue: Issue): void {
  stage.world.issueChoices = { choices: choicesOf(issue), updatedAt: stage.now() };
}
