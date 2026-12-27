import { isDeepStrictEqual } from 'node:util';
import { recordOwnActivity } from '../issues/activities.ts';
import { createRecord } from '../issues/records.ts';
import type { IssueCreator, IssueEditChange, IssueInput } from '@vibench/http';
import type { WebEvent } from '../../bus.ts';
import type { Tx } from '../../db/client.ts';
import { AppError } from '../../errors.ts';
import { recordActivity } from './activities.ts';
import { markPresetUsed } from '../agent-presets.ts';
import { bindAttachments } from '../issues/attachments.ts';
import { type ClaudeRuntimeOverride, accountClaudeRuntime, diffOverride } from '../claude-runtime.ts';
import { issueChanged } from '../issues/changes.ts';
import { dependenciesOf, dependencySnapshots, replaceDependencies, updateIssueText } from '../issues/core.ts';
import { requireLiveProject } from '../queries.ts';
import { isEnded, type IssueRow, type ProjectRow } from '../views.ts';
import { accountFollowUpSelection, BUILT_IN_EXECUTION, followUpSelection } from './follow-ups.ts';
import { choicesChanged, rememberChoices } from './issue-choices.ts';
import { insertRun, runOf, updateSettings } from './runs.ts';
import type { WorktreeService } from './worktrees.ts';

/** Without Pi, which no Issue runs on. */
type WithoutPi<T> = { [Key in keyof T]: Exclude<T[Key], 'pi'> };

/** The fields of a new issue, and changes to one, as the request checks them: an override only of known values. */
export type IssueFields = WithoutPi<Omit<IssueInput, 'claudeRuntimeOverride'>> & {
  claudeRuntimeOverride?: ClaudeRuntimeOverride | null;
};

/** The caller owns the transaction and publishes only after commit. */
export function createDraftWithRun(
  tx: Tx,
  projectId: string,
  input: IssueFields,
  userId: string,
  now: Date,
  by?: IssueCreator,
  activityId?: string,
) {
  const project = requireLiveProject(tx, projectId);
  if (input.agent !== 'claude' && input.provider != null)
    throw new AppError(400, 'invalid_request', '只有 Claude 可以选择 Provider');
  assertDevice(project, input.deviceId);
  const timestamp = now.toISOString();
  const followUps = {
    executeProvider: input.executeProvider ?? null,
    executeAgent: input.executeAgent ?? null,
    executeModel: input.executeModel ?? null,
    executeEffort: input.executeEffort ?? null,
    verificationMode: input.verificationMode ?? 'auto',
    autoReview: input.autoReview ?? false,
    autoMerge: input.autoMerge ?? false,
    mergeProvider: input.mergeProvider ?? null,
    mergeAgent: input.mergeAgent ?? null,
    mergeModel: input.mergeModel ?? null,
    mergeEffort: input.mergeEffort ?? null,
    reviewProvider: input.reviewProvider ?? null,
    reviewAgent: input.reviewAgent ?? null,
    reviewModel: input.reviewModel ?? null,
    reviewEffort: input.reviewEffort ?? null,
    verificationProvider: input.verificationProvider ?? null,
    verificationAgent: input.verificationAgent ?? null,
    verificationModel: input.verificationModel ?? null,
    verificationEffort: input.verificationEffort ?? null,
  };
  const { id, number, events } = createRecord(tx, projectId, input, now, {
    by,
    activityId,
    extraRequirements: input.extraRequirements,
    // Match POST /api/attachments. A client or session acts under the account but owns its own uploads.
    ownerId: by?.type === 'client' ? by.clientId : (by?.sessionId ?? userId),
    allowLegacyUnowned: true,
  });
  insertRun(tx, {
    issueId: id,
    taskBranch: `vibench/${number}`,
    deviceId: input.deviceId,
    agent: input.agent,
    provider: input.agent === 'claude' ? (input.provider ?? 'subscription') : null,
    model: input.model,
    effort: input.effort,
    initialKind: input.initialKind ?? 'planning',
    designSkills: input.designSkills ?? true,
    planMode: input.planMode ?? true,
    workspace: input.workspace,
    extraRequirements: input.extraRequirements,
    ...followUps,
    claudeRuntimeOverride: diffOverride(accountClaudeRuntime(tx, userId), input.claudeRuntimeOverride ?? null),
    status: 'draft',
  });
  const created = runOf(tx, id);
  checkFollowUps(tx, userId, created);
  if (!by) {
    rememberChoices(tx, userId, created, timestamp);
    markPresetUsed(tx, userId, created, timestamp);
  }
  replaceDependencies(tx, id, projectId, input.dependsOn);
  if (by?.type === 'agent') {
    const source = recordOwnActivity(
      tx,
      {
        issueId: by.issueId,
        kind: 'issue_created',
        data: {
          issueId: id,
          issueNumber: number,
          title: input.title,
          sessionId: by.sessionId,
          sessionName: by.sessionName,
        },
      },
      timestamp,
    );
    events.push(...source.webEvents);
  }
  return { id, events };
}

export function editWithRun(
  tx: Tx,
  issueId: string,
  changes: Partial<IssueFields>,
  userId: string,
  now: () => Date,
  worktrees: WorktreeService,
): WebEvent[] {
  const events: WebEvent[] = [];
  const issue = runOf(tx, issueId);
  if (isEnded(issue)) throw new AppError(409, 'issue_ended', 'Issue 已结束，重新打开后才能修改');
  const beforeDeps = dependencySnapshots(tx, dependenciesOf(tx, issueId));
  if (issue.status !== 'draft' && Object.keys(changes).some((key) => !STARTED_FIELDS.has(key))) {
    throw new AppError(409, 'issue_not_editable', '只有草稿可以修改；已启动的 Issue 只能改 Agents 设置和额外验收要求');
  }
  const { dependsOn, attachments, ...fields } = changes;
  assertDevice(requireLiveProject(tx, issue.projectId), fields.deviceId);
  // A start may have made the worktree, or be making it, and then been refused: it stays.
  if (fields.workspace === 'main' && issue.workspace === 'worktree' && worktrees.holds(issueId)) {
    throw new AppError(409, 'issue_not_editable', 'worktree 已经建好或正在建，工作区不能再改成主分支');
  }
  if (fields.agent !== undefined && fields.agent !== issue.agent && fields.model === undefined) {
    throw new AppError(400, 'invalid_request', '切换 Agent 时请同时选择模型');
  }
  if (fields.agent !== undefined && fields.agent !== issue.agent && fields.provider === undefined)
    fields.provider = fields.agent === 'claude' ? 'subscription' : null;
  if ((fields.agent ?? issue.agent) === 'claude' && fields.provider === null) fields.provider = 'subscription';
  if ((fields.agent ?? issue.agent) !== 'claude' && fields.provider != null)
    throw new AppError(400, 'invalid_request', '只有 Claude 可以选择 Provider');
  if (
    ((fields.provider !== undefined && fields.provider !== issue.provider) ||
      (fields.agent !== undefined && fields.agent !== issue.agent) ||
      (fields.model !== undefined && fields.model !== issue.model)) &&
    fields.effort === undefined
  )
    fields.effort = null;
  for (const kind of ['execute', 'review', 'verification', 'merge'] as const) {
    const agentKey = `${kind}Agent` as const;
    const modelKey = `${kind}Model` as const;
    const providerKey = `${kind}Provider` as const;
    const effortKey = `${kind}Effort` as const;
    const switched = fields[agentKey] !== undefined && fields[agentKey] !== issue[agentKey];
    if (switched && fields[modelKey] === undefined) {
      throw new AppError(
        400,
        'invalid_request',
        `切换${kind === 'execute' ? '执行' : kind === 'review' ? 'Code Review' : kind === 'merge' ? '合并' : '验证'}用的 Agent 时请同时选择模型`,
      );
    }
    if (switched && fields[providerKey] === undefined)
      fields[providerKey] = fields[agentKey] === 'claude' ? 'subscription' : null;
    if (
      (switched ||
        (fields[providerKey] !== undefined && fields[providerKey] !== issue[providerKey]) ||
        (fields[modelKey] !== undefined && fields[modelKey] !== issue[modelKey])) &&
      fields[effortKey] === undefined
    )
      fields[effortKey] = null;
  }
  if (fields.claudeRuntimeOverride !== undefined)
    fields.claudeRuntimeOverride = diffOverride(accountClaudeRuntime(tx, userId), fields.claudeRuntimeOverride);
  const timestamp = now().toISOString();
  const { title, description, ...settings } = fields;
  updateIssueText(tx, issueId, title, description);
  const keys = Object.keys(settings) as (keyof typeof settings)[];
  if (keys.some((key) => settings[key] !== undefined && !isDeepStrictEqual(issue[key], settings[key])))
    updateSettings(tx, issueId, settings);
  if (dependsOn !== undefined) replaceDependencies(tx, issueId, issue.projectId, dependsOn);
  const boundAttachments =
    attachments === undefined
      ? null
      : bindAttachments(tx, issueId, attachments, now(), { ownerId: userId, allowLegacyUnowned: true });
  const updated = runOf(tx, issueId);
  checkFollowUps(tx, userId, updated);
  // A draft is still the new issue's form: its choices changed are the last ones made. A started issue's are its own.
  if (issue.status === 'draft' && choicesChanged(issue, updated)) {
    const timestamp = now().toISOString();
    rememberChoices(tx, userId, updated, timestamp);
    markPresetUsed(tx, userId, updated, timestamp);
  }
  const changed: IssueEditChange[] = [];
  for (const field of [
    'title',
    'description',
    'extraRequirements',
    'agent',
    'model',
    'effort',
    'initialKind',
    'designSkills',
    'planMode',
    'workspace',
  ] as const) {
    if (issue[field] !== updated[field])
      changed.push({ field, before: issue[field], after: updated[field] } as IssueEditChange);
  }
  const afterDeps = dependencySnapshots(tx, dependenciesOf(tx, issueId));
  if (beforeDeps.map((d) => d.id).join() !== afterDeps.map((d) => d.id).join())
    changed.push({ field: 'dependsOn', before: beforeDeps, after: afterDeps });
  if (boundAttachments?.changed)
    changed.push({ field: 'attachments', before: boundAttachments.before, after: boundAttachments.after });
  if (changed.length)
    events.push(
      ...recordActivity(tx, { issueId, kind: 'edited', data: { changes: changed } }, now().toISOString()).webEvents,
    );
  const core =
    fields.title !== undefined ||
    fields.description !== undefined ||
    dependsOn !== undefined ||
    attachments !== undefined;
  events.unshift(...issueChanged(tx, issueId, timestamp, core ? 'edited' : 'touched'));
  return events;
}

/** What a started issue can still change: new-session selections, follow-ups, the Claude runtime override and additional requirements. */
const STARTED_FIELDS = new Set<string>([
  'extraRequirements',
  'executeProvider',
  'executeAgent',
  'executeModel',
  'executeEffort',
  'autoReview',
  'autoMerge',
  'mergeProvider',
  'mergeAgent',
  'mergeModel',
  'mergeEffort',
  'reviewProvider',
  'reviewAgent',
  'reviewModel',
  'reviewEffort',
  'verificationMode',
  'verificationProvider',
  'verificationAgent',
  'verificationModel',
  'verificationEffort',
  'claudeRuntimeOverride',
]);

/** An explicitly selected agent different from execution needs its own model. */
function checkFollowUps(tx: Tx, userId: string, issue: IssueRow): void {
  const execution = BUILT_IN_EXECUTION;
  for (const kind of ['execute', 'review', 'verification', 'merge'] as const) {
    const base = kind === 'execute' ? execution : followUpSelection(tx, userId, issue, 'execute');
    const agent = issue[`${kind}Agent`];
    if (issue[`${kind}Provider`] !== null) {
      // An implicit execution Agent uses the account default for Provider validation.
      const providerAgent =
        agent ?? (kind === 'execute' ? (accountFollowUpSelection(tx, userId, kind)?.agent ?? base.agent) : base.agent);
      if (providerAgent !== 'claude') throw new AppError(400, 'invalid_request', '只有 Claude 可以选择 Provider');
    }
    if (agent !== null && agent !== base.agent && issue[`${kind}Model`] === null) {
      throw new AppError(
        400,
        'invalid_request',
        `${kind === 'execute' ? '执行' : kind === 'review' ? 'Code Review' : kind === 'merge' ? '合并' : '验证'}用的 Agent 与默认不同时，要同时选择它的模型`,
      );
    }
  }
}

function assertDevice(project: ProjectRow, deviceId: string | null | undefined) {
  if (deviceId != null && deviceId !== project.deviceId)
    throw new AppError(400, 'invalid_request', 'Issue 只能在项目主设备上执行');
}
