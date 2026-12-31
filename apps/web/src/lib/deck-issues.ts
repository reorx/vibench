import type { UseInfiniteQueryResult } from '@tanstack/react-query';
import type {
  ActivityDataByKind,
  DeckActivity,
  DeckCoordinatorRef,
  DeckExecution,
  DeckIssueDetail,
  DeckIssueResponse,
  DeckIssueRow,
} from './api/types.ts';
import { activityDisplay } from './activities.ts';
import { attentionLabel } from './attention.ts';
import { homeIndicator, routerWaitTitle } from './coordinator-home.ts';
import { formatFull } from './format.ts';
import { queueTask } from './main-branch.ts';
import { usageLimitNext } from './usage-limit.ts';

export function drawerEscape(
  e: Pick<KeyboardEvent, 'key' | 'keyCode' | 'defaultPrevented' | 'repeat' | 'isComposing'>,
) {
  return e.key === 'Escape' && !e.defaultPrevented && !e.repeat && !e.isComposing && e.keyCode !== 229;
}

export const openGroups = ['准备做', '正在进行', '其余'] as const;

// Pages already use creation time and the ID tie-breaker. Preserve that order on regrouping.
export function issueGroups(rows: readonly DeckIssueRow[]) {
  const groups: Record<(typeof openGroups)[number], DeckIssueRow[]> = { 正在进行: [], 准备做: [], 其余: [] };
  for (const row of rows) {
    if (row.state !== 'open') continue;
    groups[row.openCoordinators.length ? '正在进行' : row.planned ? '准备做' : '其余'].push(row);
  }
  return groups;
}

export function stateName(state: string) {
  return state === 'done' ? '做完了' : state === 'dropped' ? '不做了' : state === 'open' ? '打开' : state;
}

export function rowMeta(row: DeckIssueRow, scope: string | null) {
  if (scope !== null && row.state !== 'open' && !row.endedAt) return stateName(row.state);
  const date = row.endedAt ?? row.createdAt;
  if (row.state === 'open') return scope === null ? row.projectName : '';
  return stateName(row.state) + ' · ' + (scope === null ? row.projectName : formatFull(date).slice(5, 10));
}

export function issueTag(issue: DeckIssueDetail | DeckIssueRow) {
  if (issue.state !== 'open') return null;
  const { id, number, title, projectId, projectName } = issue;
  const openCoordinators =
    'coordinators' in issue ? issue.coordinators.filter((c) => c.state === 'open') : issue.openCoordinators;
  return { id, number, title, projectId, projectName, openCoordinators };
}

export function coordinatorStatus(c: DeckCoordinatorRef) {
  const router = c.routerNeedsUser ? routerWaitTitle(c.router) : null;
  const { icon, wait } = homeIndicator(router, c.attentionCount, c.workingWorkerCount);
  return { icon, text: wait?.text ?? (icon === 'working' ? '在工作' : '空闲') };
}

export const planLabel = (planned: boolean) => (planned ? '去掉「准备做」' : '标上「准备做」');

/** Whether Signal Box has something to show: a session of its own, or one in the queue. */
export const hasExecution = ({ session, queue }: DeckExecution) => session !== null || queue !== null;

function executionEffect(run: DeckExecution, open: boolean, now: number) {
  const { status, queue, session, attention } = run;
  if (queue && !queue.failure && queue.position !== null) {
    const task = '「' + queueTask(queue) + '」';
    return open ? '关掉 Issue 会撤掉' + task + '的排队。' : task + '仍在排队。';
  }
  if (status === 'draft') return open ? '关掉后要先重新打开 Issue，才能启动执行。' : '重新打开 Issue 后才能启动执行。';
  if (status === 'done' || status === 'cancelled')
    return open ? '执行已结束，要重开请到 Signal Box。' : '执行已结束。这里只重新打开 Issue，不会重开执行。';
  if (status === 'usage_limited') {
    const next = usageLimitNext(session?.usageLimit ?? null, now);
    return next.kind === 'auto' ? '正在等额度，到时仍会继续。' : next.text;
  }
  if (status === 'pending_acceptance') return '执行仍待验收。';
  if (status === 'pending_merge') return '执行仍需处理合并。';
  const paused = session?.paused ? '会话已暂停，修改 Issue 状态不会唤醒它。' : '';
  if (attention) return paused + attentionLabel(attention.reason) + '仍等你处理。';
  if (paused) return paused;
  if (status === 'error' || status === 'needs_attention') return '执行仍等你处理。';
  if (run.toMergeAt) return '合并仍在进行。';
  return open ? '只关 Issue，执行仍会继续。' : '执行仍在进行。';
}

export function executionNote(run: DeckExecution, open: boolean, now = Date.now()) {
  const failed = run.queue?.failure ? '「' + queueTask(run.queue) + '」的排队失败记录会保留。' : '';
  const hold = run.mainHold ? '仍占用主分支，需要时请到 Signal Box 释放主分支。' : '';
  return failed + executionEffect(run, open, now) + hold;
}

// B6 orders Issue-owned events by position. A previous closure can have the very
// same timestamp and outcome, so never look through a reopen or a legacy ending.
function stateBoundary(a: DeckActivity) {
  return (
    a.kind === 'state_changed' ||
    a.kind === 'reopened' ||
    a.kind === 'cancelled' ||
    (a.kind === 'accepted' && a.data.stage !== 'to_merge') ||
    a.kind === 'created'
  );
}

export function closure(issue: DeckIssueDetail, activities: readonly DeckActivity[]) {
  if (issue.state === 'open' || !issue.endedAt) return;
  const a = activities.findLast(stateBoundary);
  if (a?.kind === 'state_changed' && a.createdAt === issue.endedAt && a.data.to === issue.state)
    return a.data as ActivityDataByKind['state_changed'];
}

export interface CommentTarget {
  coordinatorId: string;
  worker: string | null;
  text: string;
}

export function findIssueComment(activities: readonly DeckActivity[], target: CommentTarget) {
  return activities.findLast((event) => {
    if (event.kind !== 'comment') return false;
    const { author, text } = event.data as ActivityDataByKind['comment'];
    return (
      author.type === 'coordinator' &&
      author.coordinatorId === target.coordinatorId &&
      author.worker === target.worker &&
      text === target.text
    );
  })?.id;
}

/** Keep the same cursor during fetchNextPage. Only a new cursor should trigger another page. */
export function closurePage(
  {
    data,
    error,
    isPaused,
    isRefetching,
  }: Pick<UseInfiniteQueryResult<DeckIssueResponse>, 'data' | 'error' | 'isPaused' | 'isRefetching'>,
  target?: CommentTarget,
) {
  if (error || isPaused || isRefetching || !data) return null;
  if (target && !findIssueComment(data.activities, target)) return data.nextBefore;
  if (!data.issue.endedAt || data.issue.state === 'open') return null;
  return data.nextBefore !== null && !data.activities.some(stateBoundary) ? data.nextBefore : null;
}

export interface DrawerEvent {
  text: string;
  by?: DeckIssueDetail['creator'];
  coordinator?: Pick<ActivityDataByKind['coordinator_started'], 'coordinatorId' | 'title'>;
  body?: string;
  createdIssue?: ActivityDataByKind['issue_created'];
}

// B6 pages Issue-owned events. In particular, execution-only cancellations live in another table.
export function drawerEvent(a: DeckActivity): DrawerEvent | null {
  const c = activityDisplay(a).content;
  switch (c.type) {
    case 'created':
      return { by: c.by ?? { type: 'user' }, text: c.by ? '建了这个 Issue' : '记下了这个 Issue' };
    case 'issue_created':
      return { createdIssue: c, text: c.sessionName + ' 创建了' };
    case 'comment':
      return { by: c.author, text: '写了评论', body: c.text };
    case 'coordinator_started':
      return { coordinator: c, text: c.reopened ? '重新打开，继续对它工作' : '开始对它工作' };
    case 'coordinator_ended':
      return { coordinator: c, text: '已结束' };
    case 'state_changed':
      return {
        by: c.by,
        text:
          c.to === 'open'
            ? '重新打开 Issue'
            : '将 Issue ' + (c.from === 'open' ? '标为' : '改为') + '「' + stateName(c.to) + '」',
      };
    case 'edited': {
      const labels = c.changes.filter(({ change }) =>
        ['title', 'description', 'dependsOn', 'attachments'].includes(change.field),
      );
      return labels.length ? { by: { type: 'user' }, text: '修改了' + labels.map((x) => x.label).join('、') } : null;
    }
    case 'operation':
      if (a.kind === 'accepted' && c.stage !== 'to_merge') return { text: 'Issue 已标为「做完了」' };
      if (a.kind === 'cancelled') return { text: 'Issue 已标为「不做了」' };
      if (a.kind === 'reopened') return { text: '重新打开 Issue' };
      return null;
    case 'unknown':
      return { text: '未识别的动态（' + a.kind + '）' };
    default:
      return null;
  }
}
