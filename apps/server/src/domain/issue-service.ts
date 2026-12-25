import { listActivities } from './issue-views/activities.ts';
import { createDraftWithRun, editWithRun, type IssueFields } from './issue-sessions/drafts.ts';
export type { IssueFields } from './issue-sessions/drafts.ts';
import { runOf } from './issue-sessions/runs.ts';
import { checkEditRevision, issueChanged, revisionOf } from './issues/changes.ts';
import { issueView, listByProject } from './issue-views/issue.ts';
import { listRefs } from './issue-views/refs.ts';
import type { AttachmentUpload, IssueCreator, IssuePreviewInput, IssuePreview, IssueRef, SubmissionList } from '@vibench/http';
import { stageUpload, type UploadInput } from './issues/attachments.ts';
import { eq } from 'drizzle-orm';
import type { WebEventBus } from '../bus.ts';
import { recordActivity } from './issue-sessions/activities.ts';
import { readChoices } from './issue-sessions/issue-choices.ts';
import { clearAttention } from './issue-sessions/attention.ts';
import { checkComment, recordComment } from './issues/comments.ts';
import { listWorkbench } from './issue-views/workbench.ts';
import type { Db, Tx } from '../db/client.ts';
import { issues } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { type VersionAddress, getVersion, listIssueItems } from './issue-sessions/issue-items.ts';
import { initialInput } from './prompt-inputs.ts';
import { requireLiveIssue } from './queries.ts';
import { composeLaunch } from '@vibench/prompts';
import { moveCard, placeCard, placementOf, requireCategory } from './kanban/categories.ts';
import { submissionsOf } from './issue-sessions/submissions.ts';
import {
  type IssueItemVersionDetailView,
  type IssueItemView,
  type IssueView,
} from './views.ts';
import type { WorktreeService } from './issue-sessions/worktrees.ts';

/** The caller owns the transaction and publishes only after commit. */
function createDraftInTx(
  tx: Tx, projectId: string, input: IssueFields, userId: string, now: Date, by?: IssueCreator, activityId?: string,
) {
  const { id, events } = createDraftWithRun(tx, projectId, input, userId, now, by, activityId);
  const view = issueView(tx, id);
  // An external caller cannot insert its creation response into the open Web page's issue list.
  if (by) events.push(...issueChanged(tx, id, now.toISOString(), 'refreshed'));
  return { view, events };
}

export class IssueService {
  private readonly db: Db;
  private readonly bus: WebEventBus;
  private readonly now: () => Date;
  private readonly worktrees: WorktreeService;

  constructor(db: Db, bus: WebEventBus, now: () => Date, worktrees: WorktreeService) {
    this.db = db;
    this.bus = bus;
    this.now = now;
    this.worktrees = worktrees;
  }

  listByProject(projectId: string): IssueView[] {
    return listByProject(this.db, projectId);
  }

  listRefs(projectId: string): IssueRef[] {
    return listRefs(this.db, projectId);
  }

  get(issueId: string): IssueView {
    return issueView(this.db, issueId);
  }

  listActivities(issueId: string) {
    runOf(this.db, issueId);
    return listActivities(this.db, issueId);
  }

  addComment(issueId: string, text: string) {
    checkComment(text);
    const { webEvents } = this.db.transaction((tx) => {
      const issue = tx.select({ id: issues.id }).from(issues).where(eq(issues.id, issueId)).get();
      if (!issue) throw new AppError(404, 'issue_not_found', '找不到这个 Issue');
      requireLiveIssue(tx, issueId);
      const comment = recordComment(tx, issueId, { text, author: { type: 'user' } }, this.now().toISOString());
      if (!comment.webEvents.length) throw new Error('Missing activity subscription');
      return comment;
    });
    this.bus.publish(webEvents);
    return webEvents[0]!.activity;
  }

  listWorkbench() {
    return listWorkbench(this.db, this.now());
  }

  /** comment: the user's, kept exactly as written right after the shelved activity. */
  shelve(issueId: string, { comment }: { comment?: string } = {}): IssueView {
    if (comment !== undefined) checkComment(comment);
    const events = this.db.transaction((tx) => {
      const issue = runOf(tx, issueId);
      requireLiveIssue(tx, issueId);
      if (issue.attentionReason === null) throw new AppError(409, 'issue_not_waiting', '这个 Issue 现在不需要关注');
      const now = this.now().toISOString();
      const cleared = clearAttention(tx, issueId, { by: 'shelved' }, now);
      const shelved = recordActivity(tx, { issueId, kind: 'shelved', data: { reason: issue.attentionReason } }, now);
      const action = { activityId: shelved.id, kind: 'shelved' as const };
      return [
        ...cleared,
        ...shelved.webEvents,
        ...(comment === undefined ? [] : recordComment(tx, issueId, { text: comment, author: { type: 'user' }, action }, now).webEvents),
      ];
    });
    this.bus.publish(events);
    return issueView(this.db, issueId);
  }

  /** What is attached to the issue, oldest first: for now its plan, with every version of it. */
  listItems(issueId: string): IssueItemView[] {
    return listIssueItems(this.db, issueId);
  }

  /** One version of an item, with its content. */
  getItemVersion(address: VersionAddress): IssueItemVersionDetailView {
    return getVersion(this.db, address);
  }

  /** What the issue's sessions submitted, every kind, oldest first: 验证记录, Code Review 记录 and the artifacts. */
  listSubmissions(issueId: string): SubmissionList {
    return { submissions: submissionsOf(this.db, issueId) };
  }

  /** Holds a file for an issue's attachments until the issue is saved with its id. */
  uploadAttachment(input: UploadInput): AttachmentUpload {
    return this.db.transaction((tx) => stageUpload(tx, input, this.now()));
  }

  /**
   * The text a start would send right now: put together the way a start puts it together
   * (sessions/launch.ts prepareStart), with what the form has in place of what is saved.
   */
  preview(userId: string, input: IssuePreviewInput): IssuePreview {
    const issue = input.issueId ? runOf(this.db, input.issueId) : undefined;
    const { text, origin } = composeLaunch({
      message: initialInput(this.db, userId, {
        issueId: issue?.id,
        initialKind: input.initialKind ?? issue?.initialKind ?? 'planning',
        planMode: input.planMode ?? issue?.planMode ?? true,
        agent: input.agent ?? issue?.agent ?? 'claude',
        designSkills: input.designSkills ?? issue?.designSkills ?? true,
        description: input.description,
        title: input.title,
        extraRequirements: input.extraRequirements,
      }),
    });
    return origin === 'planning' || origin === 'design' ? { text, origin } : { text };
  }

  /** userId: whose Claude runtime the override is compared with, so that only what differs is kept. */
  createDraft(projectId: string, input: IssueFields, userId: string, by?: IssueCreator): IssueView {
    const result = this.db.transaction((tx) => createDraftInTx(tx, projectId, input, userId, this.now(), by));
    this.bus.publish(result.events);
    return result.view;
  }

  /** The initial session and follow-up rows userId's last new issue was saved with (上次新建 Issue 的选择). */
  choices(userId: string) {
    return readChoices(this.db, userId);
  }

  /** A dragged card may have targeted a second In Progress column. Recheck after the async start. */
  placeStartedCard(issueId: string, categoryId: string) {
    const events = this.db.transaction(tx => {
      const issue = runOf(tx, issueId);
      const placement = placementOf(tx, issueId);
      if (placement.categoryId === categoryId || requireCategory(tx, issue.projectId, placement.categoryId).type !== 'in_progress')
        return [];
      const timestamp = this.now().toISOString();
      placeCard(tx, issueId, categoryId, timestamp, placement.previousCategoryId);
      return issueChanged(tx, issueId, timestamp, 'touched');
    });
    this.bus.publish(events);
    return this.get(issueId);
  }

  moveTarget(issueId: string, categoryId: string) {
    const { issue, action, events } = this.db.transaction((tx) => {
      requireLiveIssue(tx, issueId);
      const result = moveCard(tx, issueId, categoryId, this.now().toISOString());
      return { ...result, issue: issueView(tx, issueId) };
    });
    this.bus.publish(events);
    return { issue, action };
  }

  /**
   * A draft takes any field. Started issues can change their additional requirements and all four
   * follow-up selections; ended ones nothing until reopened. New sessions use current values; existing
   * sessions keep their snapshots.
   * A follow-up agent different from execution needs a model; switching agent or model clears effort.
   * The Claude runtime override keeps only what differs from userId's runtime now.
   */
  update(issueId: string, input: Partial<IssueFields> & { expectedRevision?: string }, userId: string): IssueView {
    const { view, events } = this.db.transaction((tx) => {
      const { expectedRevision, ...changes } = input;
      checkEditRevision(revisionOf(tx, issueId), expectedRevision);
      const events = editWithRun(tx, issueId, changes, userId, this.now, this.worktrees);
      return { view: issueView(tx, issueId), events };
    });
    this.bus.publish(events);
    return view;
  }
}
