import type {
  Issue,
  IssueItem,
  Item,
  RequestItem,
  Session,
  ToolCallItem,
  AssistantTextItem,
  UserMessageItem,
} from './api/types.ts';
import { formatClock, formatSpan } from './format.ts';
import { isBlank } from './forms.ts';
import { attentionLamp, type CategoryOf } from './attention.ts';
import { agentLabel } from './labels.ts';
import { versionLabel } from './plan-review.ts';
import { retryWords } from './retrying.ts';
import { isPaused, sessionActivity } from './session-state.ts';
import type { LampTone } from './signal-scheme.ts';
import { endsBlock } from './timeline.ts';
import {
  type EndTone,
  firstLine,
  isTurn,
  registerBlocks,
  replyPreview,
  turnEndState,
  turnSteps,
} from './turns.ts';

// The session list of the Workbench's issue column and the card of the session opened in it (the
// issue column spec「会话」, the M1 spec's「小卡片」 rewritten as this card): each row's lamp and info,
// and on the card what the session does, how its last turn ended, what claude does now and what
// waits for the user. A row reads only the session; the card works its lines out from the timeline
// of the session opened, which it reads; the session view does not carry them.

export interface SessionLampView {
  tone: LampTone;
  breathe: boolean;
  label: string;
}

/**
 * The lamp of a session's row: at work and breathing while claude works (the words then say so when
 * its agent tries the model again), waiting on you while it
 * waits for an answer, white while it is idle, a fault, unlit once the process is gone: 暂停连接 when
 * the server keeps it paused for the user's next answer, review or message (after a restart of the
 * dispatcher, or its process released after idling), 已停止 otherwise. `fault`:
 * the issue is in error and this is its main session, whose process may still be there
 * (server-api「出错但进程还在」); once claude is at it again, the session works.
 */
export function sessionLamp(session: Session, fault = false): SessionLampView {
  const activity = sessionActivity(session);
  if (session.report?.status === 'reporting') return { tone: 'work', breathe: true, label: '整理中' };
  if (session.status === 'failed') return { tone: 'fault', breathe: false, label: '出错' };
  if (activity === 'working' && session.waitingForUser) return { tone: 'ask', breathe: false, label: '等你回答' };
  if (activity === 'working') {
    const label = session.retrying ? retryWords(session.retrying, session.agent).short : '工作中';
    return { tone: 'work', breathe: true, label };
  }
  if (activity === 'starting') return { tone: 'work', breathe: true, label: '启动中' };
  if (fault && activity === 'idle') return { tone: 'fault', breathe: false, label: '出错' };
  if (activity === 'idle') return { tone: 'idle', breathe: false, label: '空闲' };
  if (isPaused(session)) return { tone: 'off', breathe: false, label: '暂停连接' };
  return { tone: 'off', breathe: false, label: '已停止' };
}

/**
 * The lamp of a row of the issue's session list: the session's (`sessionLamp`), the main one's lit
 * in the category of what the issue waits for while it waits (`attentionLamp`, as the user grouped
 * them), unless claude is at work. Its words stay the session's.
 */
export function sessionRowLamp(issue: Issue, session: Session, categoryOf: CategoryOf): SessionLampView {
  const main = session.id === issue.run.session?.id;
  const lamp = sessionLamp(session, issue.run.status === 'error' && main);
  if (!main || !issue.run.attention || lamp.breathe) return lamp;
  return { ...lamp, tone: attentionLamp(issue.run.attention.reason, categoryOf) };
}

/**
 * How the issue's main session stands, for the bar at the bottom of the issue page on a phone:
 * Agent 在工作 while claude works, its row's breathing lamp while it starts or reports, whatever
 * waits (the lamp at work is never the category's, as on its row: `sessionRowLamp`); then 等你回复
 * while something waits for the user (出错 for a fault, as on its row), its lamp the category's of
 * what waits (`attentionLamp`); its row's lamp and words otherwise; nothing before it has a session.
 */
export function mainSessionStanding(issue: Issue, categoryOf: CategoryOf): SessionLampView | undefined {
  const { session, attention } = issue.run;
  if (!session) return undefined;
  const lamp = sessionLamp(session, issue.run.status === 'error');
  if (lamp.label === '工作中') return { tone: 'work', breathe: true, label: 'Agent 在工作' };
  if (lamp.breathe || !attention) return lamp;
  if (attention.reason !== 'error') {
    return { tone: attentionLamp(attention.reason, categoryOf), breathe: false, label: '等你回复' };
  }
  return { ...lamp, tone: attentionLamp(attention.reason, categoryOf) };
}

/** Characters of a Goal or a first line shown in place of a missing title, as the server's LINE_LIMIT. */
const TITLE_LINE_MAX = 100;

/** Line breaks of any kind: a Goal shown as a title shows each as a space, a first message is cut at them. */
const LINE_BREAKS = /\r\n|[\r\n\u2028\u2029]/g;

/**
 * What the session does, in one line, as the agents are told too (@vibench/prompts shownTitle,
 * kb/docs/server-api.md「name、title、source 与回合数」): its title; without one its Goal, each line
 * break a space and the whitespace around it left out; without either (from before Goals, or a
 * session the server made) the first line of its first message that is not blank, trimmed. A Goal
 * or line longer than 100 characters as seen is cut there, `…` after it. Nothing is made up when
 * none is there; undefined too while the first message is not read (`firstMessage` undefined).
 */
export function sessionTitle(session: Pick<Session, 'title' | 'goal'>, firstMessage: string | undefined): string | undefined {
  if (session.title !== null && !isBlank(session.title)) return session.title;
  if (session.goal !== null && !isBlank(session.goal)) return clippedLine(session.goal.replace(LINE_BREAKS, ' ').trim());
  const line = firstMessage?.split(LINE_BREAKS).find((held) => !isBlank(held));
  return line === undefined ? undefined : clippedLine(line.trim());
}

/** What changing the title says under its field: what the session goes by once the title is cleared (sessionTitle). */
export function titleClearedHint(session: Pick<Session, 'goal'>): string {
  const shown = session.goal !== null && !isBlank(session.goal) ? ' Goal' : '第一条消息的首个非空行';
  return `回车保存，Esc 取消。清空后显示${shown}。`;
}

/** At most TITLE_LINE_MAX characters as seen (an emoji is one), `…` after them. */
function clippedLine(text: string): string {
  const chars = [...text];
  return chars.length > TITLE_LINE_MAX ? `${chars.slice(0, TITLE_LINE_MAX).join('')}…` : text;
}

/** The session's first message, among entries read from its start; one of the server's making counts. */
export function firstMessageOf(items: Item[]): UserMessageItem | undefined {
  return items.find((item): item is UserMessageItem => item.kind === 'user_message');
}

export interface SessionResult {
  tone: EndTone;
  /** How it ended, as the register says it: 回合结束, 回合出错, 已被你打断, 额度用完, 进程已停止… */
  label: string;
  /** The first line of claude's last words in it, as plain text. */
  words: string | undefined;
}

/**
 * How the last turn that is over ended, and the start of claude's last words in it. A turn still
 * going on is not over; a block that is no turn (the empty ends after the usage limit, the process
 * stopping after the issue is cancelled) is not one.
 */
export function lastResult(items: Item[]): SessionResult | undefined {
  const turn = registerBlocks(items).findLast((block) => endsBlock(block.at(-1)!) && isTurn(block));
  if (!turn) return undefined;
  const { tone, label } = turnEndState(turn.at(-1));
  const said = turn.findLast((item): item is AssistantTextItem => item.kind === 'assistant_text');
  return { tone, label, words: said ? firstLine(replyPreview(said.text)) || undefined : undefined };
}

/**
 * The first sentence of the summary the session wrote, which the card shows in place of how its
 * last turn ended (M2): the server's, as given; nothing while there is none to show. A summary read
 * before keeps its sentence while it is read again or looked for afresh.
 */
export function summarySentence(session: Pick<Session, 'summary'>): string | undefined {
  return session.summary?.firstSentence ?? undefined;
}

/** What claude is at in the turn going on: the call with what it was given, or the start of its newest words. */
export type LiveTail = { kind: 'tool'; name: string; summary: string } | { kind: 'text'; text: string };

/** The newest step of the turn going on; nothing once the turn is over, or before it has a step. */
export function liveTail(items: Item[]): LiveTail | undefined {
  const last = items.at(-1);
  if (!last || endsBlock(last)) return undefined;
  const block = registerBlocks(items).at(-1)!;
  const latest = turnSteps(block).latest;
  if (latest?.kind === 'tool_call') {
    const call = latest as ToolCallItem;
    return { kind: 'tool', name: call.name, summary: call.summary };
  }
  if (latest?.kind === 'assistant_text')
    return { kind: 'text', text: firstLine(replyPreview((latest as AssistantTextItem).text)) };
  return undefined;
}

/**
 * What waits for the user, by the server's say (`waitingForUser`): how many questions, which version
 * of the plan. What the request holds comes from the entries read, the version from the issue's
 * items; when either is not there yet, it says only that something waits.
 */
export function waitingText(session: Session, items: Item[], issueItems: IssueItem[] | undefined): string | undefined {
  const waiting = session.waitingForUser;
  if (!waiting) return undefined;
  const request = items.findLast(
    (item): item is RequestItem => item.kind === 'request' && (item as RequestItem).state === 'pending',
  );
  if (waiting === 'question') {
    const count = request?.request.kind === 'question' ? (request.request.questions?.length ?? 0) : 0;
    return count > 0 ? `等你回答：${count} 个问题` : '等你回答';
  }
  if (waiting === 'plan') {
    const version = issueItems
      ?.flatMap((held) => held.versions)
      .find((held) => request?.issueItemVersionId != null && held.id === request.issueItemVersionId);
    return version ? `Plan ${versionLabel(version.version)} 待审阅` : 'Plan 待审阅';
  }
  return '等你处理';
}

/** How long the session has gone on: from when it was made to its end, or to now while it is not over. */
export function sessionSpan(session: Pick<Session, 'createdAt' | 'endedAt'>, now: number): number {
  return (session.endedAt ? Date.parse(session.endedAt) : now) - Date.parse(session.createdAt);
}

/** A model by its short name, the vendor's `claude-` taken off its start: `opus-5-5`. Others as they are. */
export function shortModel(model: string): string {
  return model.replace(/^claude-/, '');
}

export interface SessionInfo {
  /** The model, short; the agent's name when no model is known (sessions from before the agent selection). */
  model: string;
  /** How long it has gone on while it is not over, how long it took once it is. */
  span: string;
  /** When it began: the clock on the day it began, with the date on any other day. */
  startedAt: string;
  /**
   * How full its context is, the server's whole percent, kept once it is over; nothing while that
   * is not known (sessions from before it, before Claude's first turn ends, after a compaction),
   * which is not 0%.
   */
  contextPercent: number | undefined;
}

/** What a row of the session list says of its session: `opus-5-5 • ctx 34% • 12 分钟（11:00 起）`. */
export function sessionInfo(
  session: Pick<Session, 'agent' | 'model' | 'observedModel' | 'createdAt' | 'endedAt' | 'contextUsage'>,
  now: number,
): SessionInfo {
  const model = session.model ?? session.observedModel;
  return {
    model: model ? shortModel(model) : agentLabel(session.agent),
    span: formatSpan(sessionSpan(session, now)),
    startedAt: startClock(session.createdAt, now),
    contextPercent: session.contextUsage?.percent,
  };
}

/**
 * The clock when it began that day, the date before it on another day; a year that is not this one
 * without the clock. Never how long ago (formatWhen's 20 分钟前): the row says how long already.
 */
function startClock(iso: string, now: number): string {
  const began = new Date(iso);
  const today = new Date(now);
  if (began.toDateString() === today.toDateString()) return formatClock(iso);
  const day = `${began.getMonth() + 1}月${began.getDate()}日`;
  return began.getFullYear() === today.getFullYear() ? `${day} ${formatClock(iso)}` : `${began.getFullYear()}年${day}`;
}
