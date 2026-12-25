import type { ApiClient } from '@/lib/api/client.ts';
import type { CancelIssueInput, Issue, IssueGlance, Item, RequestItem, Session } from '@/lib/api/types.ts';
import { checkIssueComment } from '@/lib/forms.ts';
import { planTitle } from '@/lib/plan-review.ts';
import { displayStatus, needsReopen } from '@/lib/workflow-state.ts';
import { tabOf } from '@/lib/workbench.ts';
import { clearAttention, ended, record, attend } from './activities.ts';
import { resumable, settle } from './sessions.ts';
import { apiError, isAlive, type Stage } from './stage.ts';
import { checkUnmerged, queueRecycle, reopenWorktree, restate, unmergedWork } from './worktrees.ts';

export function workbenchCalls(
  stage: Stage,
): Pick<
  ApiClient,
  'getWorkbench' | 'listActivities' | 'addIssueComment' | 'acceptIssue' | 'cancelIssue' | 'reopenIssue' | 'shelveIssue'
> {
  return {
    getWorkbench: () =>
      stage.answer('getWorkbench', () => ({
        projects: stage.liveProjects(),
        cards: stage.world.issues
          .filter((i) => tabOf(i) !== undefined && !stage.project(i.projectId).deletedAt)
          .map((issue) => ({ issue, glance: glanceOf(stage, issue) })),
      })),
    listActivities: (issueId) =>
      stage.answer('listActivities', () => {
        stage.issue(issueId);
        return (stage.world.activities ?? [])
          .filter((a) => a.issueId === issueId)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      }),
    addIssueComment: (id, { text }) =>
      stage.answer('addIssueComment', () => {
        checkComment(text);
        if (!stage.world.issues.some((issue) => issue.id === id)) {
          throw apiError({ status: 404, code: 'issue_not_found', message: '找不到这个 Issue' });
        }
        return record(stage, id, 'comment', { text, author: { type: 'user' } });
      }),
    acceptIssue: (id, input) => {
      stage.ends.push({ issueId: id, outcome: 'done', input: structuredClone(input ?? {}) });
      return stage.answer('acceptIssue', () => finish(stage, id, 'done', input));
    },
    cancelIssue: (id, input) => {
      stage.ends.push({ issueId: id, outcome: 'cancelled', input: structuredClone(input ?? {}) });
      return stage.answer('cancelIssue', () => {
        checkComment(input?.comment);
        return finish(stage, id, 'cancelled', input);
      });
    },
    reopenIssue: (id) =>
      stage.answer('reopenIssue', () => {
        const issue = stage.issue(id);
        if (!needsReopen(issue))
          throw apiError({ status: 409, code: 'issue_not_reopenable', message: 'Issue 尚未结束' });
        const wasClosed = issue.state !== 'open';
        if (!ended(issue)) {
          stage.setIssue(issue, { state: 'open', endedAt: null });
          record(stage, id, 'reopened', {});
          return issue;
        }
        const resumable = Boolean(issue.run.session?.agentSessionId);
        stage.setIssue(issue, {
          state: 'open',
          endedAt: null,
          run: {
            endedAt: null,
            status: issue.run.session === null ? 'draft' : resumable ? 'running' : 'error',
            errorText: resumable
              ? null
              : (issue.run.session?.errorDetail ?? issue.run.session?.errorMessage ?? issue.run.errorText),
            attention: null,
            shelf: null,
          },
        });
        if (issue.run.session) stage.setSession(issue.run.session, { canResume: resumable });
        // A recycled worktree is missing until it is made again at its path (worktree PRD「重新打开」).
        reopenWorktree(stage, issue);
        const a = wasClosed ? record(stage, id, 'reopened', {}) : undefined;
        if (issue.run.session !== null) attend(stage, issue, 'reopened', a);
        return issue;
      }),
    shelveIssue: (id, input) =>
      stage.answer('shelveIssue', () => {
        checkComment(input?.comment);
        const issue = stage.issue(id);
        if (!issue.run.attention)
          throw apiError({ status: 409, code: 'issue_not_waiting', message: 'Issue 当前不需要关注' });
        const shelf = { reason: issue.run.attention.reason, at: stage.now() };
        clearAttention(stage, issue, 'shelved');
        stage.setIssue(issue, { run: { shelf } });
        const operation = record(stage, id, 'shelved', { reason: shelf.reason });
        writeComment(stage, id, input?.comment, operation.id, 'shelved');
        return issue;
      }),
  };
}

/** The server's rule for the comment written with an operation: not blank, at most 8192 characters; nothing is done before it. */
function checkComment(comment: string | undefined): void {
  if (comment !== undefined && (comment === '' || !checkIssueComment(comment).ok))
    throw apiError({ status: 400, code: 'invalid_request', message: '评论不能只有空白，最多 8192 个字符' });
}

/** The comment follows its operation, as the server writes both in one transaction. */
function writeComment(
  stage: Stage,
  issueId: string,
  text: string | undefined,
  activityId: string,
  kind: 'cancelled' | 'shelved',
): void {
  if (text !== undefined) record(stage, issueId, 'comment', { text, author: { type: 'user' }, action: { activityId, kind } });
}

function issueEnded() {
  return apiError({ status: 409, code: 'issue_ended', message: 'Issue 已经结束，请先重新打开' });
}
export function checkUnended(stage: Stage, issueId: string): void {
  if (ended(stage.issue(issueId))) throw issueEnded();
}

/**
 * As the server's write entries do for a session that can only be read (spec issue-on-sessions
 * 问题 3「写的入口对只读的会话」): sending, resuming, answering, deciding, sending a plan back,
 * compacting and interrupting are 409 session_read_only.
 */
export function checkWritable(session: Session): void {
  if (session.readOnly != null)
    throw apiError({ status: 409, code: 'session_read_only', message: '这条会话只能查看，不能再发消息或恢复，请新建会话' });
}

/** A message, an answer and a plan sent back are refused while the context is compacted by hand. */
export function checkNotCompacting(session: Session): void {
  if (session.compaction)
    throw apiError({ status: 409, code: 'session_compacting', message: '正在压缩上下文，压缩完成后才能发送' });
}

/**
 * Ending an issue, or accepting a worktree issue with work not merged (To Merge plan「进入 To Merge」):
 * its sessions stop as they would at the end, but it is marked to merge and waits for 合并
 * (`pending_merge`, `merge_ready`), its worktree kept. Once marked, accepting ends it, asking first
 * about work not merged as before.
 */
function finish(stage: Stage, id: string, status: 'done' | 'cancelled', input: CancelIssueInput = {}): Issue {
  const issue = stage.issue(id);
  if (ended(issue)) throw apiError({ status: 409, code: 'issue_not_endable', message: 'Issue 已结束，请先重新打开' });
  const wasClosed = issue.state !== 'open';
  const draft = issue.run.status === 'draft';
  // As the server records it: 确认通过 confirms a verdict In Review, anything else ends as 完成 (direct).
  const direct = issue.run.status !== 'pending_acceptance' || issue.run.toMergeAt !== null;
  const sessions = draft ? [] : stage.sessionsOf(issue);
  if (
    sessions.some((s) => {
      const work = stage.world.sessionWork?.[s.id];
      return work ? work.turnActive || work.backgroundTasks > 0 : s.busy;
    }) &&
    !input.interrupt
  )
    throw apiError({ status: 409, code: 'issue_busy', message: '会先打断，再结束会话' });
  if (
    sessions.some(isAlive) &&
    !stage.world.devices.find((d) => d.id === stage.project(issue.projectId).deviceId)?.online
  )
    throw apiError({ status: 503, code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
  const toMerge =
    !draft && status === 'done' && issue.run.worktree !== null && issue.run.toMergeAt === null && !input.acknowledgeUnmerged
      ? unmergedWork(issue) !== null
      : false;
  if (!draft && !toMerge) checkUnmerged(issue, input);
  clearAttention(stage, issue);
  stage.setIssue(
    issue,
    toMerge
      ? { run: { status: 'pending_merge', errorText: null, toMergeAt: stage.now(), attention: null, shelf: null } }
      : { run: { status, errorText: null, toMergeAt: null, endedAt: stage.now(), attention: null, shelf: null } },
  );
  // Ended: its worktree is recycled right away, after the answer (worktree PRD「结束后立即回收」).
  if (!draft && !toMerge) {
    restate(stage, issue);
    if (issue.run.worktree && issue.run.worktree.recycledAt === null) queueRecycle(stage, issue, false);
  }
  for (const session of sessions) {
    stage.cancelSessionWork(session.id);
    settle(stage, session.id);
    if (stage.world.sessionWork?.[session.id])
      stage.world.sessionWork[session.id] = { turnActive: false, backgroundTasks: 0 };
    stage.setSession(session, {
      ...(isAlive(session) ? { status: 'ended', busy: false, endReason: 'stopped', endedAt: stage.now() } : {}),
      // Waiting to be merged, the work can still go on: a message resumes the session.
      canResume: toMerge && resumable(session),
      usageLimit: null,
    });
  }
  if (toMerge)
    attend(
      stage,
      issue,
      'merge_ready',
      record(stage, id, 'accepted', direct ? { stage: 'to_merge', direct: true } : { stage: 'to_merge' }),
    );
  else {
    const end =
      status === 'done'
        ? record(stage, id, 'accepted', direct ? { direct: true } : {})
        : record(stage, id, 'cancelled', {});
    if (wasClosed) (stage.world.runOnlyEndings ??= new Set()).add(end.id);
    if (status === 'cancelled') writeComment(stage, id, input.comment, end.id, 'cancelled');
  }
  return issue;
}

function glanceOf(stage: Stage, issue: Issue): IssueGlance {
  const category = stage.world.categories.find((c) => c.id === issue.board.categoryId);
  const glance: IssueGlance = {
    category: { name: category?.name ?? '', type: category?.type ?? '' },
    dependencies: issue.dependsOn.flatMap((id) => {
      const dep = stage.world.issues.find((i) => i.id === id);
      return dep ? [{ id: dep.id, number: dep.number, title: dep.title, status: displayStatus(dep) }] : [];
    }),
  };
  if (!issue.run.session) return glance;
  const items = stage.world.items[issue.run.session.id] ?? [];
  const pending = items.filter((i): i is RequestItem => i.kind === 'request' && (i as RequestItem).state === 'pending');
  const question = pending.find(
    (i) => i.request.kind === 'question' && (i.request.questions?.some((q) => q.isBlocking) ?? true),
  );
  if (question?.request.kind === 'question')
    glance.question = {
      first:
        question.request.questions?.[0]?.question ?? question.request.previewQuestions?.[0]?.question ?? '无法读取提问',
      count: question.request.questions?.length ?? question.request.previewQuestions?.length ?? 0,
    };
  const plan = stage.world.issueItems
    .flatMap((i) => i.versions)
    .filter((v) => v.sessionId === issue.run.session!.id && stage.stateOf(v) === 'pending')
    .at(-1);
  if (plan) glance.plan = { itemId: plan.issueItemId, version: plan.version, title: planTitle(plan.content) ?? null };
  const lastText = items.findLast((i) => i.kind === 'assistant_text');
  if (lastText) glance.lastText = { excerpt: itemText(lastText).slice(0, 300), at: lastText.createdAt };
  const activity = items.findLast((i) => i.kind === 'assistant_text' || i.kind === 'tool_call');
  if (activity)
    glance.activity = {
      kind: activity.kind === 'tool_call' ? 'tool_call' : 'text',
      text: itemText(activity).slice(0, 300),
      at: activity.createdAt,
    };
  return glance;
}
function itemText(item: Item): string {
  return String(
    'text' in item ? item.text : 'summary' in item ? item.summary || ('name' in item ? item.name : '') : '',
  );
}
