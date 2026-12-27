import { authorName } from './coordinator-author.ts';
import type {
  ActivityDataByKind, ActivityKind, ActivitySubjectByKind, Device, IssueActivity, IssueCreator, IssueEditChange,
  KnownIssueActivity, Session, UserMessageItem,
} from './api/types.ts';
import { attentionLabel, notResumedText } from './attention.ts';
import { formatSpan } from './format.ts';
import { INITIAL_KIND_NAMES } from './initial-session.ts';
import { pausedGist, verdictLabel } from './labels.ts';
import { queueTask } from './main-branch.ts';
import { versionLabel } from './plan-review.ts';
import { autoText, limitFacts, manualText } from './usage-limit.ts';

// kb/docs/glossary.md lists the activity kinds, the workspace names (editValue) and the message
// origins (messageOriginNote) worded in this file: a change goes there in the same commit.
const titles = {
  created: '创建', edited: '修改', session_started: '会话开始', question: '提问',
  coordinator_started: 'Coordinator 开始工作', coordinator_ended: 'Coordinator 已结束', state_changed: 'Issue 状态变更',
  plan_version: 'plan 版本', plan_executed: '执行 plan', plan_deleted: '删除 plan', plan_version_deleted: '删除 plan 的一版',
  agent_reply: 'Agent 回复',
  user_message: '你发的消息', interrupt: '打断', error: '出错', session_interrupted: '中断',
  accepted: '确认通过', cancelled: '取消', reopened: '重新打开', shelved: '搁置',
  usage_limit: '额度用完', usage_limit_continued: '继续', usage_limit_auto_cancelled: '取消自动继续',
  verification_plan_uploaded: '交了验证方案', artifacts_submitted: '交了产物', artifacts_deleted: '删除产物',
  verification_requested: '申请验证', verification_submitted: '交上验证结论',
  review_requested: '申请 Code Review', review_submitted: '交上 Code Review 报告',
  queued: '排队', dequeued: '离开队列', main_released: '释放主分支', main_reclaimed: '重新占用主分支',
  worktree_fast_forwarded: '快进', comment: '评论', issue_created: '建了 Issue',
} satisfies Record<ActivityKind, string>;

/** itemId is the numeric sessionItemId, never the plan's string itemId. */
export interface ActivitySessionTarget { sessionId: string; itemId: number | null }
export type ActivityItemTarget = ActivitySessionTarget & { itemId: number };
interface ActivityPlanTarget { issueId: string; itemId: string; version: number }
export interface ActivityNote { origin: NonNullable<UserMessageItem['origin']>; text: string }
type ActivityConfiguration = Pick<ActivityDataByKind['session_started'], 'agent' | 'model' | 'effort'> & { label: string };
interface ActivityEditDisplay { change: IssueEditChange; label: string; expandable: boolean; summary: string }
export type ActivityQuestionRow = ActivitySubjectByKind['question']['questions'][number] & { answerText: string; line: string };
/** One restart of the dispatcher the server got over on its own: the session interrupted, then resumed by the server. */
export interface RestartCycle { interruptedAt: string; resumedAt: string; continued: boolean }
export interface ActivityAttention {
  state: 'waiting' | 'handled' | 'shelved' | 'unknown';
  since: string;
  until: string | null;
  durationMs: number | null;
  label: string;
}

type ActivityText = { type: 'text'; truncated: boolean; fullTextTarget: ActivityItemTarget | null; delivery?: ActivitySubjectByKind['user_message']['delivery']; deliveryLabel?: string } & ActivityDataByKind['agent_reply'];

/** These are rendering data, not another HTTP contract. Snapshot/subject shapes come from HTTP. */
export type ActivityContent =
  /** by: created with the command line, by a client or a session of another issue; a snapshot. */
  | ({ type: 'created' } & ActivityDataByKind['created'])
  | ({ type: 'coordinator_started' } & ActivityDataByKind['coordinator_started'])
  | ({ type: 'coordinator_ended' } & ActivityDataByKind['coordinator_ended'])
  | ({ type: 'state_changed' } & ActivityDataByKind['state_changed'])
  /** A session of this issue created another: that issue and the session, as named then. */
  | ({ type: 'issue_created' } & ActivityDataByKind['issue_created'])
  | { type: 'edited'; changes: ActivityEditDisplay[] }
  /**
   * followUp: the server started this Code Review or verification session, once the session that asked
   * for it ended its turn.
   */
  | ({ type: 'session_started'; sessionName: string; triggerLabel: string; configuration: ActivityConfiguration; followUp?: 'review' | 'verification' } & ActivityDataByKind['session_started'])
  | ({ type: 'question'; rows: ActivityQuestionRow[]; reply?: ActivityText } & ActivityDataByKind['question'] & Omit<ActivitySubjectByKind['question'], 'questions' | 'reply'>)
  | ({ type: 'plan_version'; result: string; commentExcerpt?: string } & ActivityDataByKind['plan_version'] & ActivitySubjectByKind['plan_version'])
  | ({ type: 'plan_executed'; configuration: ActivityConfiguration } & ActivityDataByKind['plan_executed'])
  | ({ type: 'plan_deleted' } & ActivityDataByKind['plan_deleted'])
  | ({ type: 'plan_version_deleted' } & ActivityDataByKind['plan_version_deleted'])
  | ActivityText
  | ({ type: 'interrupt' } & ActivityDataByKind['interrupt'])
  | ({ type: 'error'; firstLine: string } & ActivityDataByKind['error'])
  | ({ type: 'session_interrupted'; reason: string } & ActivityDataByKind['session_interrupted'])
  | ({ type: 'shelved'; reasonLabel: string } & ActivityDataByKind['shelved'])
  /** facts: the window and the reset time; next: what the server decided at the time. */
  | ({ type: 'usage_limit'; facts: string; next: string } & ActivityDataByKind['usage_limit'])
  | ({ type: 'usage_limit_continued'; summary: string } & ActivityDataByKind['usage_limit_continued'])
  /** Restarts in a row of one session (`foldRestarts`), oldest first; `continued`: how many of them sent Continue. */
  | { type: 'restarts'; cycles: RestartCycle[]; continued: number }
  /** elsewhere: written by a session of another issue of the project. */
  | ({ type: 'comment'; elsewhere: boolean } & ActivityDataByKind['comment'])
  | { type: 'verification_plan_uploaded' }
  | ({ type: 'artifacts_submitted' } & ActivityDataByKind['artifacts_submitted'])
  | ({ type: 'artifacts_deleted' } & ActivityDataByKind['artifacts_deleted'])
  | ({ type: 'verification_requested' } & ActivityDataByKind['verification_requested'])
  | ({ type: 'verification_submitted'; verdictLabel: string } & ActivityDataByKind['verification_submitted'])
  | ({ type: 'review_requested' } & ActivityDataByKind['review_requested'])
  | ({ type: 'review_submitted' } & ActivityDataByKind['review_submitted'])
  /**
   * Said whole by who, the sentence and the line under it: the main branch (kb/docs/server-api.md
   * 「主分支持有与排队」) queued, out of the queue, released, taken back; a worktree's branch fast-forwarded.
   */
  | { type: 'queue'; actor: Actor; deed: string; gist: string }
  /**
   * Of an accepted: stage, the issue went to To Merge, or the server ended it once merged; direct,
   * the user ended it without a verification verdict (完成, not 确认通过).
   */
  | { type: 'operation'; stage?: ActivityDataByKind['accepted']['stage']; direct?: true }
  | { type: 'unknown'; data: IssueActivity['data']; subject: IssueActivity['subject'] };

export interface ActivityDisplay {
  id: string;
  kind: string;
  title: string;
  /** The event time, not its latest subject update time. */
  at: string;
  content: ActivityContent;
  attention: ActivityAttention | null;
  sessionTarget: ActivitySessionTarget | null;
  planTarget: ActivityPlanTarget | null;
  notes: ActivityNote[];
  /** The comment written with this cancelling or shelving, said in the same card (`foldComments`). */
  comment: string | null;
}

/** Input is the server/sync's oldest-first write order, including the order within a millisecond. */
export function newestActivities<T extends IssueActivity>(activities: readonly T[]): T[] {
  return activities.map((activity, index) => ({ activity, index }))
    .sort((a, b) => Date.parse(b.activity.createdAt) - Date.parse(a.activity.createdAt) || b.index - a.index)
    .map(({ activity }) => activity);
}

/** Call only after the complete activities query has loaded; an unloaded query is not history. */
export function hasEarlierHistory(activities: readonly IssueActivity[]): boolean {
  return !activities.some(activity => activity.kind === 'created');
}

/** What the timeline reads of a session of the issue; where it runs may be left out. */
export type ActivitySession = Pick<Session, 'id' | 'source'> & Partial<Pick<Session, 'deviceId' | 'agent'>>;

/** The session an event is in, as far as known: its source, its device's name and its agent. */
export interface EventSession {
  source?: string;
  device?: string;
  agent?: string;
}

/**
 * `activities`: as the query holds them, in the server's and sync's oldest-first order. They come out
 * newest first (`newestActivities`, ties within a millisecond by that order), so do not reverse them
 * beforehand.
 * `sessions`: the issue's, to tell a session the server started from one the user did (a Code Review
 * or a verification session, by its source), and where each runs: a resume the server could not do
 * names its device (by `devices`) and agent. Without them every start is the user's, as it was, and
 * the device is 设备.
 */
export function activityTimeline(
  activities: readonly IssueActivity[],
  sessions: readonly ActivitySession[] = [],
  devices: readonly Pick<Device, 'id' | 'name'>[] = [],
): { entries: ActivityDisplay[]; earlierNotice: string | null } {
  const sessionOf = (sessionId: string | null): EventSession => {
    const held = sessions.find(session => session.id === sessionId);
    if (!held) return {};
    return { source: held.source, device: devices.find(device => device.id === held.deviceId)?.name, agent: held.agent };
  };
  return {
    entries: foldComments(foldRestarts(newestActivities(activities).map(activity => activityDisplay(activity, sessionOf(activity.sessionId))))),
    earlierNotice: hasEarlierHistory(activities) ? '更早的动态没有记录，可以在会话里查看' : null,
  };
}

/** `session`: the session the event is in, as far as known. */
export function activityDisplay(activity: IssueActivity, session: EventSession = {}): ActivityDisplay {
  const { source } = session;
  const sessionTarget = activity.sessionId === null ? null : { sessionId: activity.sessionId, itemId: activity.sessionItemId };
  const display: ActivityDisplay = {
    id: activity.id, kind: activity.kind, title: activity.kind, at: activity.createdAt,
    content: { type: 'unknown', data: activity.data, subject: activity.subject },
    attention: activityAttention(activity.attention), sessionTarget, planTarget: null, notes: [], comment: null,
  };
  if (!isKnownActivity(activity)) return display;
  display.title = activity.kind === 'usage_limit_continued'
    ? activity.data.by === 'auto' ? '自动继续' : '手动继续'
    : activity.kind === 'accepted' && activity.data.stage === 'merged' ? '合并成功'
    : activity.kind === 'accepted' && activity.data.direct ? '完成' : titles[activity.kind];
  // An issue can keep its original attention interval across a replacement question.
  if (activity.kind === 'question' && activity.subject.state !== 'pending' && display.attention?.state === 'waiting') {
    display.attention = null;
  }
  display.content = knownContent(activity, sessionTarget, session);
  // The follow-up a session asked for, started by the server once that session's turn ended.
  if (display.content.type === 'session_started' && display.content.trigger === 'start' && (source === 'verification' || source === 'review')) display.content.followUp = source;
  if (activity.kind === 'plan_version' || activity.kind === 'plan_executed') {
    display.planTarget = { issueId: activity.issueId, itemId: activity.data.itemId, version: activity.data.version };
  }
  const origin = activity.kind === 'session_started' && activity.data.continued ? 'auto_resume'
    : activity.kind === 'question' && activity.subject.viaMessage ? 'question_answer'
    : activity.kind === 'usage_limit_continued' ? (activity.data.by === 'auto' ? 'usage_limit_auto' : 'usage_limit_manual') : undefined;
  const note = messageOriginNote(origin);
  if (note) display.notes.push(note);
  return display;
}

/** An interruption the server resumed on its own: nobody was asked to do anything about it. */
function isPlainInterruption(entry: ActivityDisplay | undefined): boolean {
  return entry?.content.type === 'session_interrupted' && entry.content.notResumed === undefined && entry.content.paused === undefined && entry.attention === null;
}

function isAutoResume(entry: ActivityDisplay | undefined): boolean {
  return entry?.content.type === 'session_started' && entry.content.trigger === 'auto_resume';
}

/**
 * Each restart of the dispatcher leaves two events: the session interrupted, and the server resuming
 * it. A session left waiting through days of restarts (a dev Dispatcher rebuilt again and again)
 * would fill the activity with them. Restarts in a row of one session, with nothing else between,
 * are one event here: where the newest happened, named for the oldest, so a new restart does not
 * make it another. An interruption not resumed yet, or one that waits on the user, stays as it is.
 * `entries` are newest first.
 */
function foldRestarts(entries: ActivityDisplay[]): ActivityDisplay[] {
  const shown: ActivityDisplay[] = [];
  let index = 0;
  while (index < entries.length) {
    const sessionId = entries[index]!.sessionTarget?.sessionId;
    let end = index;
    while (
      isAutoResume(entries[end]) && isPlainInterruption(entries[end + 1]) &&
      entries[end]!.sessionTarget?.sessionId === sessionId && entries[end + 1]!.sessionTarget?.sessionId === sessionId
    ) end += 2;
    if (end === index) {
      shown.push(entries[index]!);
      index += 1;
      continue;
    }
    shown.push(restartsDisplay(entries.slice(index, end)));
    index = end;
  }
  return shown;
}

/**
 * A comment written with a cancelling or shelving is said in that operation's card, not on a row of
 * its own. One whose operation is not in the list (the history is cut short, or it was written on
 * its own) stays a card by itself.
 */
function foldComments(entries: ActivityDisplay[]): ActivityDisplay[] {
  const operations = new Map(entries.filter(entry => entry.kind === 'cancelled' || entry.kind === 'shelved').map(entry => [entry.id, entry]));
  const folded = new Set<string>();
  const shown = entries.map(entry => {
    const content = entry.content;
    const operation = content.type === 'comment' && content.action ? operations.get(content.action.activityId) : undefined;
    if (content.type !== 'comment' || !content.action || operation?.kind !== content.action.kind) return entry;
    folded.add(entry.id);
    operations.set(operation.id, { ...operation, comment: content.text });
    return entry;
  });
  return shown.filter(entry => !folded.has(entry.id)).map(entry => operations.get(entry.id) ?? entry);
}

/** Pairs of a resume and the interruption before it, newest first, as one event. */
function restartsDisplay(pairs: ActivityDisplay[]): ActivityDisplay {
  const cycles: RestartCycle[] = [];
  for (let index = pairs.length - 2; index >= 0; index -= 2) {
    const resumed = pairs[index]!.content;
    cycles.push({
      interruptedAt: pairs[index + 1]!.at,
      resumedAt: pairs[index]!.at,
      continued: resumed.type === 'session_started' && resumed.continued === true,
    });
  }
  return {
    id: pairs.at(-1)!.id, kind: 'restarts', title: '中断后自动恢复', at: pairs[0]!.at,
    content: { type: 'restarts', cycles, continued: cycles.filter(cycle => cycle.continued).length },
    attention: null, sessionTarget: { sessionId: pairs[0]!.sessionTarget!.sessionId, itemId: null }, planTarget: null, notes: [], comment: null,
  };
}

/** Known kinds follow their HTTP shape. Unknown kinds stay generic without losing their payload. */
function isKnownActivity(activity: IssueActivity): activity is KnownIssueActivity {
  return Object.hasOwn(titles, activity.kind);
}

function knownContent(activity: KnownIssueActivity, target: ActivitySessionTarget | null, session: EventSession): ActivityContent {
  switch (activity.kind) {
    case 'verification_plan_uploaded': return { type: 'verification_plan_uploaded' };
    case 'artifacts_submitted': return { type: 'artifacts_submitted', ...activity.data };
    case 'artifacts_deleted': return { type: 'artifacts_deleted', ...activity.data };
    case 'created': return { type: 'created', ...activity.data };
    case 'coordinator_started': return { type: 'coordinator_started', ...activity.data };
    case 'coordinator_ended': return { type: 'coordinator_ended', ...activity.data };
    case 'state_changed': return { type: 'state_changed', ...activity.data };
    case 'issue_created': return { type: 'issue_created', ...activity.data };
    case 'edited': return { type: 'edited', changes: activity.data.changes.map(editDisplay) };
    case 'session_started': return {
      type: 'session_started', ...activity.data,
      // Activities recorded before sessions had names carry the phase instead, which was the name then.
      sessionName: activity.data.name ?? activity.data.phase ?? '',
      triggerLabel: { start: '启动', retry: '重试', resume: '恢复', auto_resume: '自动恢复' }[activity.data.trigger],
      configuration: configuration(activity.data),
    };
    case 'question': {
      const { questions, reply, ...subject } = activity.subject;
      return { type: 'question', ...activity.data, ...subject,
        ...(reply && { reply: textContent(reply, target && { sessionId: target.sessionId, itemId: reply.itemId }) }),
        rows: questions.map(row => questionRow(row, subject.state)) };
    }
    case 'plan_version':
      return {
        type: 'plan_version',
        ...activity.data,
        ...activity.subject,
        result: planResult(activity.subject),
        ...(activity.subject.comment !== undefined && { commentExcerpt: activity.subject.comment.slice(0, 300) }),
      };
    case 'plan_executed':
      return { type: 'plan_executed', ...activity.data, configuration: configuration(activity.data) };
    case 'plan_deleted':
      return { type: 'plan_deleted', ...activity.data };
    case 'plan_version_deleted':
      return { type: 'plan_version_deleted', ...activity.data };
    case 'agent_reply':
      return textContent(activity.data, target);
    case 'user_message':
      return {
        ...textContent(activity.data, target),
        delivery: activity.subject.delivery,
        deliveryLabel: labelOf(
          { pending: '发送中', delivered: '已送达', failed: '发送失败', unknown: '送达未知' },
          activity.subject.delivery,
        ),
      };
    case 'interrupt':
      return { type: 'interrupt', ...activity.data };
    case 'error':
      return { type: 'error', ...activity.data, firstLine: activity.data.text.split(/\r?\n/, 1)[0]! };
    case 'session_interrupted':
      return {
        type: 'session_interrupted',
        ...activity.data,
        reason: activity.data.paused
          ? pausedGist(activity.data)
          : // No raw text here (the issue keeps only the latest's): a privacy prompt's locations are not known.
            notResumedText(activity.data.notResumed, null, { device: session.device, agent: session.agent }) ||
            '会话随 Dispatcher 中断',
      };
    case 'shelved':
      return { type: 'shelved', ...activity.data, reasonLabel: attentionLabel(activity.data.reason) };
    case 'usage_limit': {
      // Times read against the day the limit was hit; the history rules its days apart.
      const at = Date.parse(activity.createdAt);
      const next = activity.data.continueAt === null ? manualText(activity.data.manualReason) : autoText(activity.data.continueAt, at);
      return { type: 'usage_limit', ...activity.data, facts: limitFacts(activity.data, at), next };
    }
    case 'usage_limit_continued': return {
      type: 'usage_limit_continued', ...activity.data,
      summary: `${activity.data.by === 'auto' ? '额度已重置，' : '你点了继续，'}${activity.data.resumed ? '已恢复会话让 Agent 继续' : '已让 Agent 继续'}`,
    };
    case 'accepted': return {
      type: 'operation',
      ...(activity.data.stage ? { stage: activity.data.stage } : {}),
      ...(activity.data.direct ? { direct: true as const } : {}),
    };
    case 'comment': return { type: 'comment', ...activity.data, elsewhere: activity.data.author.type === 'agent' && activity.data.author.issueId !== activity.issueId };
    case 'cancelled': case 'reopened': case 'usage_limit_auto_cancelled': return { type: 'operation' };
    // Not drawn yet (M3 W1): shown the way a kind this page does not know is.
    case 'verification_requested': return { type: 'verification_requested', ...activity.data };
    case 'verification_submitted': return { type: 'verification_submitted', ...activity.data, verdictLabel: verdictLabel(activity.data.verdict) };
    case 'review_requested': return { type: 'review_requested', ...activity.data };
    case 'review_submitted': return { type: 'review_submitted', ...activity.data };
    // by: a client asked to start it on creating it (API 62), and the main branch was held.
    case 'queued': return {
      type: 'queue', actor: activity.data.by ? 'agent' : activity.data.auto ? 'system' : 'you',
      deed: `${activity.data.by ? creatorName(activity.data.by, false) : ''}排队等主分支：${queueTask(activity.data)}`,
      gist: '前面的 Issue 结束、验证通过或释放后自动开始',
    };
    case 'dequeued': return dequeuedContent(activity.data);
    case 'main_released': return activity.data.by === 'verification'
      ? { type: 'queue', actor: 'system', deed: 'Agent 验证通过，放开了主分支', gist: '排队等它的 Issue 可以开始了' }
      : { type: 'queue', actor: 'you', deed: '释放了主分支', gist: '排队等它的 Issue 可以开始了' };
    case 'main_reclaimed': return { type: 'queue', actor: 'system', deed: '重新占用了主分支', gist: '改代码的会话又开始工作' };
    case 'worktree_fast_forwarded': return {
      type: 'queue', actor: 'you', deed: `把任务分支快进到了 ${activity.data.target}`,
      gist: `跟上了 ${activity.data.commits} 个提交，没有开会话 · ${activity.data.from.slice(0, 7)} → ${activity.data.to.slice(0, 7)}`,
    };
  }
}

/** Out of the queue: started (by the queue, or 立即开始), failed to start, cancelled, or dropped as the issue left 排队中. */
function dequeuedContent(data: ActivityDataByKind['dequeued']): Extract<ActivityContent, { type: 'queue' }> {
  const task = queueTask({ kind: data.kind });
  switch (data.outcome) {
    case 'started': return data.bypass
      ? { type: 'queue', actor: 'you', deed: '没等前面的 Issue，立即开始了', gist: task }
      : { type: 'queue', actor: 'system', deed: '排到了主分支，自动开始', gist: task };
    case 'failed': return { type: 'queue', actor: 'system', deed: '排队的任务没能开始', gist: [task, data.message].filter(Boolean).join('：') };
    case 'cancelled': return { type: 'queue', actor: 'you', deed: '取消了排队', gist: task };
    case 'dropped': return { type: 'queue', actor: 'system', deed: '不再排队', gist: `Issue 离开了排队中，不再${task}` };
    default: return { type: 'queue', actor: 'system', deed: `离开了队列（${data.outcome}）`, gist: task };
  }
}

function textContent(data: ActivityDataByKind['agent_reply'], target: ActivitySessionTarget | null): Extract<ActivityContent, { type: 'text' }> {
  return { type: 'text', excerpt: data.excerpt, length: data.length, truncated: data.length > data.excerpt.length, fullTextTarget: target?.itemId != null ? { sessionId: target.sessionId, itemId: target.itemId } : null };
}

function configuration(data: Omit<ActivityConfiguration, 'label'>): ActivityConfiguration {
  return { agent: data.agent, model: data.model, effort: data.effort, label: [agentLabel(data.agent), data.model ?? '配置未知', data.effort].filter(value => value != null).join(' · ') };
}

function agentLabel(agent: string): string {
  return labelOf({ claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', pi: 'Pi' }, agent);
}

function labelOf(labels: Record<string, string>, value: string): string {
  return Object.hasOwn(labels, value) ? labels[value]! : value;
}

const editLabels: Record<IssueEditChange['field'], string> = {
  title: '标题', description: '描述', extraRequirements: '额外验收要求', agent: 'Agent', model: 'Model',
  effort: 'Effort', planMode: 'Plan mode', workspace: '工作区', dependsOn: '依赖', attachments: '附件',
  initialKind: '初始会话', designSkills: '设计 skill',
};

function editDisplay(change: IssueEditChange): ActivityEditDisplay {
  const label = editLabels[change.field];
  const expandable = change.field === 'description' || change.field === 'extraRequirements';
  if (change.field === 'attachments') return { change, label, expandable, summary: `${label}：${attachmentChanges(change.before, change.after)}` };
  return { change, label, expandable, summary: expandable ? `修改了${label}` : `${label}：${editValue(change, 'before')} → ${editValue(change, 'after')}` };
}

/** Which attachments came and went, by name: 添加 …；删除 …. */
function attachmentChanges(before: string[], after: string[]): string {
  const added = after.filter(name => !before.includes(name));
  const removed = before.filter(name => !after.includes(name));
  return [added.length ? `添加 ${added.join('、')}` : '', removed.length ? `删除 ${removed.join('、')}` : ''].filter(Boolean).join('；');
}

function editValue(change: IssueEditChange, side: 'before' | 'after'): string {
  switch (change.field) {
    case 'agent': return agentLabel(change[side]);
    case 'initialKind': return labelOf(INITIAL_KIND_NAMES, change[side]);
    case 'planMode':
    case 'designSkills': return change[side] ? '开启' : '关闭';
    case 'workspace': return labelOf({ main: '主工作区', worktree: '独立工作区' }, change[side]);
    case 'dependsOn': return change[side].map(dependency => `${dependency.number === undefined ? '' : `#${dependency.number} `}${dependency.title}`).join('、') || '无';
    case 'attachments': return change[side].join('、') || '无';
    default: return change[side] ?? '未设置';
  }
}

export function questionRow(row: ActivitySubjectByKind['question']['questions'][number], state: string, closedLabel = '已关闭'): ActivityQuestionRow {
  const answerText = row.answer
    ? [row.answer.labels.join('、'), row.answer.custom].filter(value => value !== undefined && value !== '').join('；') || '未回答'
    : labelOf({ pending: '等你回答', answered: '未回答', cancelled: closedLabel }, state);
  return { ...row, answerText, line: `${row.question.question} → ${answerText}` };
}

function planResult(subject: ActivitySubjectByKind['plan_version']): string {
  if (subject.state === 'revised') return `已发回 ${subject.annotationCount} 条批注`;
  return labelOf({ pending: '等待审阅', executed: '已执行', cancelled: '已作废', closed: '已关闭（结果未记录）' }, subject.state);
}

function activityAttention(attention: IssueActivity['attention']): ActivityAttention | null {
  if (attention === null) return null;
  const durationMs = attention.until === null ? null : Math.max(0, Date.parse(attention.until) - Date.parse(attention.since));
  const base = { since: attention.since, until: attention.until, durationMs };
  if (attention.until === null) return { ...base, state: 'waiting', label: '等你' };
  if (attention.outcome === 'shelved') return { ...base, state: 'shelved', label: '已搁置' };
  if (attention.outcome === 'handled') return { ...base, state: 'handled', label: `等了${durationMs! < 60_000 ? '' : ' '}${formatSpan(durationMs!)}` };
  return { ...base, state: 'unknown', label: attention.outcome ?? '关注已结束' };
}

/** origin exists on the fetched session message, not on a user_message activity snapshot. */
export function messageOriginNote(origin: UserMessageItem['origin']): ActivityNote | null {
  if (!origin) return null;
  const origins: Record<string, string> = {
    auto_resume: 'Server 代发了 Continue.',
    question_answer: 'Server 将回答作为消息发送',
    plan_review: 'Server 将 plan 批注作为消息发送',
    usage_limit_auto: 'Server 代发了额度重置后的继续消息',
    usage_limit_manual: 'Server 代你发了继续消息',
    background_timeout: 'Server 代发了后台任务超时被停止的消息',
    merge: '按合并提示词生成的消息',
    rebase: '按 rebase 提示词生成的消息',
    review: '按 Code Review 提示词生成的消息',
    verification: '按验证提示词生成的消息',
    planning: '按规划提示词生成的消息',
    design: '按设计提示词生成的消息',
    execute: '按执行提示词生成的消息',
  };
  return { origin, text: Object.hasOwn(origins, origin) ? origins[origin]! : `Server 代发了一条消息（${origin}）` };
}

// How the activity (the issue column's 动态) words an event: who did it, what they did as the
// sentence after their name (你 修改了标题, Agent 问了你 2 个问题), the one line under it, and
// whether it is drawn as a card (what was said, a fault) or a line. The session's name comes from
// the caller, which knows the issue's sessions.

export type Actor = 'you' | 'agent' | 'system';

/**
 * Who did it: the user for every decision, the agent for what it said and asked and what it wrote,
 * created or started with the command line (a session's, or a client's: the agent in a terminal), the
 * system for faults, restarts and the server's continuing.
 */
export function actorOf(entry: ActivityDisplay): Actor {
  const content = entry.content;
  switch (content.type) {
    case 'created': return content.by ? 'agent' : 'you';
    case 'coordinator_started': case 'coordinator_ended': return 'system';
    case 'state_changed': return content.by.type === 'user' ? 'you' : 'agent';
    case 'issue_created': return 'agent';
    case 'text': return entry.kind === 'agent_reply' ? 'agent' : 'you';
    case 'verification_plan_uploaded': case 'artifacts_submitted': case 'question': case 'plan_version': case 'verification_requested': case 'verification_submitted': case 'review_requested': case 'review_submitted': return 'agent';
    case 'session_started': return content.by ? 'agent' : content.trigger === 'auto_resume' || content.followUp ? 'system' : 'you';
    case 'usage_limit_continued': return content.by === 'auto' ? 'system' : 'you';
    // Merged: git showed the branch merged after the merge session's turn, and the server ended the issue.
    case 'operation': return content.stage === 'merged' ? 'system' : 'you';
    case 'error': case 'session_interrupted': case 'restarts': case 'usage_limit': case 'unknown': return 'system';
    case 'queue': return content.actor;
    case 'comment': return content.author.type === 'user' ? 'you' : 'agent';
    default: return 'you';
  }
}

/** The name before the sentence: a fault or a stop is said of its session, a restart of the system. */
export function actorName(entry: ActivityDisplay, sessionName?: string): string {
  const actor = actorOf(entry);
  if (actor === 'you') return '你';
  if (actor === 'agent') return 'Agent';
  return entry.content.type === 'session_started' ? '系统' : (sessionName ?? '系统');
}

/** Whether the sentence already says which session the event is in, so the session is not named again after it. */
export function namesSession(entry: ActivityDisplay): boolean {
  return entry.content.type === 'session_started' || actorOf(entry) === 'system';
}

const stateDeeds: Record<ActivityDataByKind['state_changed']['to'], string> = {
  open: '重新打开了 Issue', done: '将 Issue 标为已完成', dropped: '将 Issue 标为已放弃',
};

const operations: Record<string, string> = {
  accepted: '确认通过了 Issue', cancelled: '取消了 Issue', reopened: '重新打开了 Issue', usage_limit_auto_cancelled: '取消了自动继续',
};

const acceptedStages: Record<NonNullable<ActivityDataByKind['accepted']['stage']>, string> = {
  to_merge: '确认通过，进入 To Merge 等待合并', merged: '合并成功，已完成',
};

/** An accepted with direct: ended, or sent to To Merge, without a verification verdict. */
function completedDeed(stage: ActivityDataByKind['accepted']['stage']): string {
  return stage === 'to_merge' ? '完成，进入 To Merge 等待合并' : '完成了 Issue';
}

/** What the actor did, as the sentence after their name; `sessionName` is the session the event is in. */
export function deedOf(entry: ActivityDisplay, sessionName?: string): string {
  const content = entry.content;
  switch (content.type) {
    case 'created': return `${content.by ? creatorName(content.by, true) : ''}创建了 Issue`;
    case 'issue_created': return `会话「${content.sessionName}」建了 #${content.issueNumber}`;
    case 'coordinator_started': case 'coordinator_ended': {
      const name = content.title ? `Coordinator『${content.title}』` : 'Coordinator ';
      if (content.type === 'coordinator_ended') return `${name}已结束`;
      return `${name}${content.reopened ? '重新' : ''}开始处理这个 Issue`;
    }
    case 'state_changed':
      return (content.by.type === 'coordinator' ? creatorName(content.by, false) : '') + labelOf(stateDeeds, content.to);
    case 'edited': return `修改了${content.changes.map(change => change.label).join('、')}`;
    case 'session_started':
      if (content.followUp === 'review') return `开始了 Code Review：${sessionName ?? 'Code Review 会话'}`;
      if (content.followUp === 'verification') return `开始了验证：${sessionName ?? '验证会话'}`;
      return `${content.by ? creatorName(content.by, false) : ''}${content.triggerLabel}了${sessionName ?? '会话'}`;
    case 'question': return `问了你 ${content.count} 个问题`;
    case 'plan_version': return content.version === 1 ? '给出了 plan' : '改好了 plan';
    case 'plan_executed': return `执行了 plan ${versionLabel(content.version)}`;
    case 'plan_deleted': return `删除了 plan（共 ${content.versions} 版）`;
    case 'plan_version_deleted': return `删除了 plan 的 ${versionLabel(content.version)}`;
    case 'text': return entry.kind === 'agent_reply' ? '回复了你' : '发了消息';
    case 'interrupt': return content.error === undefined ? '打断了回合' : '按了打断，没有成功';
    case 'error': return '出错了';
    case 'session_interrupted': return content.paused ? '暂停连接了' : '中断了';
    case 'restarts': return content.cycles.length === 1 ? '随 Dispatcher 重启中断，已自动恢复' : `随 Dispatcher 重启中断了 ${content.cycles.length} 次，每次都自动恢复了`;
    case 'shelved': return '搁置了 Issue';
    case 'usage_limit': return '撞到了额度上限';
    case 'usage_limit_continued': return content.by === 'auto' ? '在额度重置后继续了' : '点了继续';
    case 'verification_plan_uploaded': return '交了验证方案';
    case 'artifacts_submitted': return `交了产物「${content.title}」（${content.count} 个文件）`;
    case 'artifacts_deleted': return `删除了一批产物「${content.title}」（${content.count} 个文件）`;
    case 'verification_requested': return '申请了验证';
    case 'verification_submitted': return `交上了验证结论：${content.verdictLabel}`;
    case 'review_requested': return '申请了 Code Review';
    case 'review_submitted': return '交上了 Code Review 报告';
    case 'operation':
      if (content.direct && content.stage !== 'merged') return completedDeed(content.stage);
      return (content.stage && acceptedStages[content.stage]) ?? operations[entry.kind] ?? entry.title;
    case 'queue': return content.deed;
    case 'comment': return commentDeed(content);
    case 'unknown': return `记下了一件这个页面不认识的事（${entry.kind}）`;
  }
}

/**
 * Who used the command line, as named then: 客户端「名字」, or 会话「名字」, after #N 的 when it is another issue's;
 * a Coordinator or its Worker: a space before the deed when the name ends in Latin letters.
 */
function creatorName(by: IssueCreator, elsewhere: boolean): string {
  if (by.type === 'coordinator') return authorName(by).replace(/[^』]$/, '$& ');
  if (by.type === 'client') return `客户端「${by.name}」`;
  return `${elsewhere ? `#${by.issueNumber} 的` : ''}会话「${by.sessionName}」`;
}

/** A card of a comment on its own: by whom, and for a user's, with what. */
function commentDeed(content: Extract<ActivityContent, { type: 'comment' }>): string {
  const { author } = content;
  if (author.type !== 'user') return `${creatorName(author, content.elsewhere)}留了评论`;
  if (content.action) return `在${content.action.kind === 'shelved' ? '搁置' : '取消'}时写了评论`;
  return '写了评论';
}

/** The one line under an event drawn as a line: what it changed or set going; empty when the sentence says it all. */
export function gistOf(entry: ActivityDisplay): string {
  const content = entry.content;
  switch (content.type) {
    case 'created': case 'issue_created': return `「${content.title}」`;
    case 'edited': return content.changes.filter(change => !change.expandable).map(change => change.summary).join('；');
    case 'session_started': return [content.configuration.label, content.text].filter(Boolean).join(' · ');
    case 'plan_executed': return content.configuration.label;
    case 'session_interrupted': return content.reason;
    case 'restarts': return `会话进程随 Dispatcher 退出，Dispatcher 回来后 Server 自动恢复了会话${restartsContinued(content)}`;
    case 'shelved': return `搁置时在等：${content.reasonLabel}`;
    // The window and reset time, then what was decided at the time (约 17:01 自动继续, 需要手动继续：…).
    case 'usage_limit': return `${content.facts}；${content.next}`;
    case 'usage_limit_continued': return content.summary;
    case 'verification_requested': return fateOf('验证', content.cancelled);
    case 'verification_submitted': return `第 ${content.number} 次验证`;
    case 'review_requested': return fateOf('Code Review', content.cancelled);
    case 'review_submitted': return `第 ${content.number} 次 Code Review`;
    case 'queue': return content.gist;
    case 'unknown': return '这个版本的页面还不认识它';
    default: return '';
  }
}

/**
 * What became of a request for a follow-up (`what`: 验证, Code Review): still waiting for its turn to
 * end (or started), or cancelled, and by what: the user, the turn not ending normally, or both
 * follow-ups turned off before it started.
 */
function fateOf(what: string, cancelled: string | undefined): string {
  // A space between a Latin name and the Chinese around it.
  const pad = what === '验证' ? '' : ' ';
  switch (cancelled ?? '') {
    case '': return `这个回合正常结束后开始${pad}${what}`;
    case 'user': return `你取消了这次申请，没有开始${pad}${what}`;
    case 'turn_failed': return `${what}${pad}申请已取消：回合没有正常结束`;
    case 'settings_changed': return `${what}${pad}申请已取消：开始之前，后面要接力的会话都关掉了`;
    default: return `申请作废了（${cancelled}）`;
  }
}

function restartsContinued(content: Extract<ActivityContent, { type: 'restarts' }>): string {
  if (content.continued === 0) return '';
  return content.cycles.length === 1 ? '，并代发了 Continue.' : `；其中 ${content.continued} 次 Server 代发了 Continue.`;
}

/** A fault: an error, or an interrupt that did not go through. */
export function isFault(entry: ActivityDisplay): boolean {
  return entry.content.type === 'error' || (entry.content.type === 'interrupt' && entry.content.error !== undefined);
}

const said = new Set(['agent_reply', 'user_message', 'question', 'plan_version', 'comment']);

/** What was said between the user and the agent, and faults, are cards; the rest is a line. */
export function shapeOf(entry: ActivityDisplay): 'said' | 'line' {
  return said.has(entry.kind) || entry.comment !== null || isFault(entry) ? 'said' : 'line';
}

const waits: Record<string, string> = { agent_reply: '回复', question: '回答', plan_version: '审阅' };

/** What the user is to do about an event that waits on them: 等你回复, 等你回答, 等你审阅, 等你处理. */
export function waitingVerb(kind: string): string {
  return waits[kind] ?? '处理';
}

/** The agent's words as plain lines for a preview: no heading, list or quote marks, backticks or bold, no blank lines or code fences. */
export function plainPreview(text: string): string {
  return text.split('\n')
    .filter(line => !/^\s*```/.test(line))
    .map(line => line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/, '').replace(/`|\*\*/g, '').trim())
    .filter(line => line !== '')
    .join('\n');
}
