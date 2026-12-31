import { btwQuestion, isBtw } from './components/btw.ts';
import { btwInput } from './composer/batch.ts';
import { failBtw } from './control/btw.ts';
import { openBtw, type BtwModel } from './workers/btw.ts';
import { ROUTER_AGENTS } from './preference/router-agents.ts';
import type { Preference } from './preference/schema.ts';
import { applyPreference, changePreference, followCatalog, type Inspection } from './preference/runtime.ts';
import { writeGuidelines } from './preference/own-guidelines.ts';
import { alertsInForce } from './clocks/quota-alert.ts';
import { effectiveFeatures, featureOn } from './features.ts';
import {
  HANDLED_DEFAULT_NOTE,
  isBlank,
  modelText,
  QUESTIONS_CANCELLED_REASON,
  WORKER_HANDBACK,
} from '@vibench/prompts';
import { flagRow, forgetReport, forgetShelf, reportFlag, shelveFlag, waitingFlag } from './components/flags.ts';
import { isDeputy, giveUp, judgingQuestions, questionGroup } from './components/deputy.ts';
import { askDeputy, archiveDeputy } from './workers/deputy.ts';
import {
  cancelOpenQuestions,
  cancelWorkerQuestions,
  openWorkerQuestionIds,
  saveGroupAnswer,
} from './components/questions.ts';
import { addressee, mentionedName } from './control/address.ts';
import { messageLinks, type MessageRef } from './components/message-refs.ts';
import { asksNothing, rereadReviews, reviewed } from './components/reviews.ts';
import { type Ctx, coordinatorRow, routerContextLimit } from './context.ts';
import { closeInterrupted, personRetries, processingBatch, sendInterrupt } from './control/delivery.ts';
import { appendEntry } from './control/thread.ts';
import { CoordinatorsError } from './host.ts';
import {
  clearQuiet,
  closeAttempt,
  endAttempt,
  insertCoordinator,
  saveSettings,
  patchQuestion,
  setTakeover,
  setRouterSwitch,
  setRouterThreshold,
  setWorkerSwitch,
  updateWorkerDisplay,
  updateCoordinator,
} from './store.ts';
import { lastRouterSession, openAttempt } from './control/router.ts';
import { cancelled, hasWaitingInputs } from './entries.ts';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { autopilotNow, normalizeDay, type AutopilotChange, type DayPart } from './autopilot/day.ts';
import { readSettings } from './autopilot/settings.ts';
import { autopilotClock, switchAutopilot } from './clocks/autopilot.ts';
import { acceptDeferredInput, sendToWorker, stopActiveWorkers, workerRow } from './workers/sessions.ts';
import {
  archiveWorker as archiveSession,
  interruptWorker as interruptSession,
  reactivate,
} from './workers/registry.ts';
import { requireWorktree, tellLostWorktrees } from './worktrees/restore.ts';
import { WorkRuleError } from './refusal.ts';
import { forgetDeliveries, forgetDelivery, scheduleDeliveries } from './control/attachments.ts';
import { scheduleReplyFiles } from './files/reply-files.ts';
import { lastEntrySeq, insertAttachments, recordWorkerInput, setHeld } from './store.ts';
import type { Tx } from './host.ts';
import { activeBtwRows, readEntry } from './reads.ts';
import { crdCoordinators, crdEntries, type EntryRow } from './schema.ts';
import type {
  AttemptVia,
  EndCause,
  HandedBackContent,
  WorkerReactivatedContent,
  WorkerArchivedContent,
  InterruptRequestedContent,
  MessageReview,
  NoticeMute,
  QuestionAnswerInput,
  QuestionsCancelledContent,
  UserCancelledQuestionsContent,
  QuotaAlertsSwitchedContent,
  RoleDefaults,
  RouterMode,
  RouterSwitched,
  SwitchRequestedContent,
  UserMessageContent,
} from './types.ts';

/** The host runs the callbacks in order immediately after its outermost commit, discarding them on rollback. */
export interface CoordinatorTransaction {
  tx: Tx;
  afterCommit(effect: () => void): void;
}

// Collect effects for this synchronous command, including any synchronous reports from the Router.
// A failed savepoint contributes nothing, even when the host catches the failure and commits other work.
export function command<T>(ctx: Ctx, scope: Partial<CoordinatorTransaction> | undefined, write: (tx: Tx) => T): T {
  const effects: (() => void)[] = [];
  const previous = ctx.afterCommit;
  ctx.afterCommit = (effect) => effects.push(effect);
  let result!: T;
  try {
    (scope?.tx ?? ctx.db).transaction((tx) => {
      result = write(tx);
    });
  } finally {
    ctx.afterCommit = previous;
  }
  const publish = () => {
    for (const effect of effects) effect();
  };
  if (scope?.afterCommit) scope.afterCommit(publish);
  else previous(publish);
  return result;
}

const TITLE_LIMIT = 80;
const TITLE_BREAK = /[\r\n\u0085\u2028\u2029]+/u;

function initialTitle(raw: string | undefined): string | null {
  if (!raw) return null;
  const line = raw.split(TITLE_BREAK).join(' ').trim();
  return Array.from(line).slice(0, TITLE_LIMIT).join('').trimEnd() || null;
}

export interface CreateInput {
  preference?: Preference;
  /** The host's mark of what it belongs to. */
  hostTag: string;
  createdBy: string;
  deviceId: string;
  /** The default directory of the work. */
  cwd: string;
  routerMode: RouterMode;
  /** An initial title supplied on the user's behalf. An empty title leaves naming to the Router. */
  title?: string;
  features?: Record<string, unknown>;
  /** The Router's and each role's agent, model and effort, as the host has them now: kept. */
  defaults: RoleDefaults;
}

const ROUTER_MODES: RouterMode[] = ['isolated', 'in-project'];

function checkMode(mode: RouterMode): void {
  if (!ROUTER_MODES.includes(mode)) throw new CoordinatorsError('not_supported', `no Router mode ${mode}`);
}

/** A new coordinator. Its Router starts with the first words, in the mode given. */
export function create(ctx: Ctx, input: CreateInput, scope?: CoordinatorTransaction): string {
  checkMode(input.routerMode);
  checkDefaults(input.defaults);
  const id = ctx.host.newId();
  const now = ctx.now();
  const title = initialTitle(input.title);
  command(ctx, scope, (tx) => {
    insertCoordinator(tx, {
      id,
      hostTag: input.hostTag,
      createdBy: input.createdBy,
      deviceId: input.deviceId,
      cwd: input.cwd,
      status: 'open',
      endedAt: null,
      title,
      titleSetBy: title ? 'user' : null,
      ...(input.preference
        ? applyPreference(input.preference, input.defaults.router.provider)
        : {
            preference: null,
            routerMode: input.routerMode,
            features: effectiveFeatures(input),
            defaults: input.defaults,
          }),
      goal: null,
      summary: null,
      next: null,
      statusUpdatedAt: null,
      routerState: 'idle',
      routerReason: null,
      routerStateSince: now,
      createdAt: now,
      updatedAt: now,
    });
    autopilotClock(ctx, tx, id, now);
    ctx.changed(id);
  });
  return id;
}

function requireState(tx: Tx, id: string, state: 'open' | 'ended') {
  const row = coordinatorRow(tx, id);
  if (!row) throw new CoordinatorsError('not_found', `no coordinator ${id}`);
  if (row.status !== state) {
    if (row.status === 'ended')
      throw new CoordinatorsError('not_allowed', `coordinator ${id} has ended`, 'coordinator_ended');
    throw new CoordinatorsError('coordinator_not_ended', `coordinator ${id} is open`);
  }
  return row;
}

/** The Router and `default` are required, every choice names an Agent, and the Router's agent must be enabled. */
export function checkDefaults(defaults: RoleDefaults): void {
  const refuse = (why: string): never => {
    throw new CoordinatorsError('invalid_defaults', why);
  };
  for (const role of ['router', 'default']) if (!defaults[role]) refuse(`no Agent, Model and Effort for ${role}`);
  for (const [role, choice] of Object.entries(defaults)) if (!choice?.agent) refuse(`no Agent for ${role}`);
  if (!ROUTER_AGENTS.includes(defaults.router.agent)) refuse('this agent cannot run the Coordinator');
}

export function rename(ctx: Ctx, id: string, title: string, scope?: CoordinatorTransaction): void {
  command(ctx, scope, (tx) => {
    requireState(tx, id, 'open');
    const trimmed = title.trim();
    if (!trimmed || TITLE_BREAK.test(trimmed) || Array.from(trimmed).length > TITLE_LIMIT)
      throw new CoordinatorsError('invalid_title', 'a title must be one line of at most 80 code points');
    updateCoordinator(tx, id, { title: trimmed, titleSetBy: 'user', updatedAt: ctx.now() });
    ctx.changed(id);
  });
}

/**
 * The user is told of no notice of this Coordinator until then; until null: until they turn it off, which mute null
 * does. Nobody else is concerned: nothing on the Thread, and the Router does not know.
 */
export function setNoticeMute(ctx: Ctx, id: string, mute: NoticeMuteInput, scope?: CoordinatorTransaction): void {
  command(ctx, scope, (tx) => {
    requireState(tx, id, 'open');
    const since = ctx.now();
    const until = mute && (mute.until === null ? null : timeAfter(since, mute.until));
    updateCoordinator(tx, id, { noticeMute: mute && { until, since } });
    ctx.changed(id);
  });
}

export type NoticeMuteInput = Pick<NoticeMute, 'until'> | null;

function timeAfter(now: string, until: string): string {
  const time = Date.parse(until);
  if (!(time > Date.parse(now)))
    throw new CoordinatorsError('invalid_notice_mute', 'the notices are muted until a time to come');
  return new Date(time).toISOString();
}

/**
 * Whether this Coordinator gets quota alerts; as it is already, nothing happens. Turned off, the alerts in force are
 * over, and the Router is told when there were any. Turned on, the quotas are looked at in the next round of the clocks.
 */
export function setQuotaAlerts(ctx: Ctx, id: string, on: boolean, by: string, scope?: CoordinatorTransaction): void {
  command(ctx, scope, (tx) => {
    const row = requireState(tx, id, 'open');
    if (featureOn(row, 'quota_alerts') === on) return;
    const inForce = on ? [] : alertsInForce(row.quotaAlerted);
    updateCoordinator(tx, id, { features: { ...row.features, quota_alerts: on }, quotaAlerted: null });
    const told = inForce.length > 0;
    appendEntry(ctx, tx, id, {
      at: ctx.now(),
      kind: 'system.event',
      from: 'system',
      to: told ? 'router' : null,
      expects: told ? 'info' : null,
      links: [],
      content: { event: 'quota_alerts_switched', on, by, inForce } satisfies QuotaAlertsSwitchedContent,
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
    ctx.afterCommit(() => ctx.quotaLookedAt.delete(id));
  });
}

export function setAutopilot(ctx: Ctx, id: string, change: AutopilotChange, scope?: CoordinatorTransaction) {
  command(ctx, scope, (tx) => {
    const row = requireState(tx, id, 'open');
    const { day } = readSettings(tx);
    const at = ctx.now();
    const schedule = autopilotNow(day, null, Date.parse(at), ctx.host.timeZone());
    const manual =
      'follow' in change || change.level === schedule.level
        ? null
        : {
            level: change.level,
            until: change.minutes ? new Date(Date.parse(at) + change.minutes * 60_000).toISOString() : schedule.until,
          };
    switchAutopilot(ctx, tx, row, day, manual, at, 'user');
  });
}

export function setAutopilotDay(ctx: Ctx, input: DayPart[], was: DayPart[]) {
  command(ctx, undefined, (tx) => {
    const current = readSettings(tx);
    if (JSON.stringify(current.day) !== JSON.stringify(was))
      throw new CoordinatorsError('not_allowed', '工作时段刚在别处改过', 'autopilot_day_changed');
    const day = normalizeDay(input);
    if (JSON.stringify(day) === JSON.stringify(current.day)) return;
    saveSettings(tx, { day });
    ctx.afterCommit(() => {
      ctx.day = day;
    });
    const at = ctx.now();
    const open = tx.select().from(crdCoordinators).where(eq(crdCoordinators.status, 'open')).all();
    for (const row of open) {
      switchAutopilot(ctx, tx, row, day, row.autopilotManual, at);
      ctx.changed(row.id);
    }
    ctx.afterCommit(() => ctx.host.autopilotUpdated?.());
  });
}

/**
 * The user's own guidelines for this Coordinator, the whole list. was: the list they saw; when it is another by now,
 * the command is refused and nothing changes. The Router changes them with set_preference.
 */
export function setGuidelines(ctx: Ctx, id: string, lines: readonly string[], was: readonly string[]): void {
  command(ctx, undefined, (tx) => writeGuidelines(ctx, tx, requireState(tx, id, 'open'), { lines, was, by: 'user' }));
}

type Lifecycle =
  | { event: 'coordinator_ended'; cause?: EndCause }
  | { event: 'coordinator_reopened' }
  | SwitchRequestedContent;

/** Expects nothing: for who reads the Thread, never sent to the Router. */
function lifecycleEntry(ctx: Ctx, tx: Tx, id: string, content: Lifecycle, at: string) {
  return appendEntry(ctx, tx, id, {
    at,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: null,
    links: [],
    content: { ...content },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}

export function end(ctx: Ctx, id: string, cause?: EndCause, scope?: CoordinatorTransaction) {
  return command(ctx, scope, (tx) => {
    // Asked to stop already: over with the end, so that a reopen does not send the batch again.
    const stopping = requireState(tx, id, 'open').routerInterrupt && openAttempt(tx, id);
    if (stopping) closeInterrupted(ctx, tx, stopping, { reason: 'interrupted', sawTurnEnd: false });
    const row = requireState(tx, id, 'open');
    const at = ctx.now();
    if (row.autopilotLevel !== 'off' || row.autopilotManual)
      switchAutopilot(ctx, tx, row, readSettings(tx).day, null, at, 'system');
    if (row.autopilotLevel === 'off') {
      giveUp(tx, id, judgingQuestions(tx, id), at);
      archiveDeputy(ctx, tx, id);
    }
    for (const { row } of activeBtwRows(tx, id)) {
      failBtw(ctx, tx, id, row.name, 'ended');
      archiveSession(ctx.host, tx, id, row.name, 'user');
    }
    const entry = lifecycleEntry(ctx, tx, id, { event: 'coordinator_ended', ...(cause && { cause }) }, at);
    updateCoordinator(tx, id, { status: 'ended', endedAt: at, routerHoldUntil: null, autopilotRun: null });
    const attempt = openAttempt(tx, id);
    // Stopped already: left for a person (final), so that neither reopen nor tick sends the batch again.
    if (row.routerState === 'stopped' && row.routerReason && !row.routerReason.final)
      updateCoordinator(tx, id, { routerReason: { ...row.routerReason, final: true } });
    if (attempt && row.routerState === 'stopped') closeAttempt(tx, attempt, at);
    else if (attempt) {
      endAttempt(tx, attempt, { at, outcome: 'failed', reason: 'end', sawTurnEnd: false, error: null });
      updateCoordinator(tx, id, { routerState: 'stopped', routerStateSince: at, routerReason: { code: 'end', entry } });
    }
    ctx.router.stop(tx, id);
    stopActiveWorkers(ctx.host, tx, id);
    ctx.afterCommit(() => forgetDeliveries(ctx, id));
    return { at, seq: entry };
  });
}

export function reopen(ctx: Ctx, id: string, scope?: CoordinatorTransaction) {
  return command(ctx, scope, (tx) => {
    const row = requireState(tx, id, 'ended');
    const at = ctx.now();
    // The idle and Question clocks count from the reopen at the earliest; the quiet starts again (10b).
    updateCoordinator(tx, id, { status: 'open', endedAt: null, reopenedAt: at });
    clearQuiet(tx, id);
    const seq = lifecycleEntry(ctx, tx, id, { event: 'coordinator_reopened' }, at);
    tellLostWorktrees(ctx, tx, row, at);
    // The device's models may have changed while it was ended. Before the retry, which can open a session.
    const catalog = ctx.host.agentCatalog?.(row.deviceId, row.createdBy, row.defaults.router.provider);
    if (catalog) followCatalog(ctx, tx, id, catalog);
    autopilotClock(ctx, tx, id, at);
    // A person's action: the batch it ended in counts its automatic retries from zero again.
    if (row.routerState === 'stopped' && row.routerReason?.code === 'end')
      personRetries(ctx, tx, { ...row, status: 'open' });
    // Stopped before the end on a version whose end did not mark final yet: left for a person all the same.
    else if (row.routerState === 'stopped' && row.routerReason && !row.routerReason.final)
      updateCoordinator(tx, id, { routerReason: { ...row.routerReason, final: true } });
    ctx.afterCommit(() => {
      scheduleDeliveries(ctx, id);
      scheduleReplyFiles(ctx, id);
    });
    return { at, seq };
  });
}

/** One decision from the user for the group, delivered together in one Thread entry. */
export function cancelQuestions(ctx: Ctx, id: string, group: number, numbers: readonly number[], reason?: string) {
  return command(ctx, undefined, (tx) => {
    requireState(tx, id, 'open');
    const at = ctx.now();
    const text = reason?.trim() ? reason : null;
    const questions = cancelOpenQuestions(tx, id, group, numbers, text, at);
    return appendEntry(ctx, tx, id, {
      at,
      kind: 'system.event',
      from: 'system',
      to: 'router',
      expects: 'act',
      links: questions,
      content: {
        event: 'user_cancelled_questions',
        questions,
        ...(text && { reason: text }),
      } satisfies UserCancelledQuestionsContent,
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
  });
}

export function lookAtQuestions(ctx: Ctx, id: string, group: number) {
  command(ctx, undefined, (tx) => {
    requireState(tx, id, 'open');
    const rows = questionGroup(tx, id, group);
    if (!rows.length) throw new CoordinatorsError('question_not_found', 'Question group does not exist');
    if (!rows.some((q) => q.status === 'open'))
      throw new CoordinatorsError('question_not_open', 'Question group is closed');
    const at = ctx.now();
    // A failed automatic judgement can be retried by hand, even after autopilot has been switched off.
    const lastSwitch = tx
      .select({ content: crdEntries.content })
      .from(crdEntries)
      .where(
        and(
          eq(crdEntries.coordinatorId, id),
          eq(crdEntries.kind, 'system.event'),
          lt(crdEntries.seq, group),
          sql`json_extract(${crdEntries.content}, '$.event') = 'autopilot_switched'`,
        ),
      )
      .orderBy(desc(crdEntries.seq))
      .limit(1)
      .get();
    const automatic = lastSwitch && lastSwitch.content.level !== 'off';
    for (const { n, status, deputy: d } of rows) {
      if (status !== 'open' || (d && !(d.state === 'left' && !d.why))) continue;
      patchQuestion(tx, id, n, {
        updatedAt: at,
        deputy: { state: 'looking', since: at, look: 'asked', again: d?.again, ...(automatic && { automatic: true }) },
      });
    }
    const asked = questionGroup(tx, id, group).filter((q) => q.deputy?.state === 'looking' && !q.deputy.sessionId);
    if (!asked.length) return;
    askDeputy(ctx, tx, id, asked, group);
    ctx.changed(id);
  });
}

export function answerGroup(
  ctx: Ctx,
  id: string,
  group: number,
  items: readonly QuestionAnswerInput[],
  by: string,
  note?: string,
  change = false,
) {
  return ctx.db.transaction((tx) => {
    requireState(tx, id, 'open');
    const at = ctx.now();
    const noted = !!note?.trim();
    const { links, answers, changed } = saveGroupAnswer(tx, id, group, items, by, at, { change, noted });
    return appendEntry(ctx, tx, id, {
      at,
      kind: 'user.answer',
      from: 'user',
      to: 'router',
      expects: 'reply',
      links,
      content: { answers, ...(changed.length ? { changed } : {}), ...(noted ? { note } : {}) },
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
  });
}

/** An attachment of the user's words, as the host keeps it (its bytes are the host's, files.read). */
export interface NewAttachment {
  fileId: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  width: number | null;
  height: number | null;
}

export interface SayOptions extends Partial<CoordinatorTransaction> {
  model?: BtwModel;
  refs?: MessageRef[];
  /** What the user does with files they were asked to review: only for the Router. */
  review?: MessageReview[];
  /** The Flag the user reports as handled (F13): only for the Router, with nothing but words. */
  handled?: string;
  shelve?: { flag: string; on: boolean };
  /** The Worker the words are for, by name; the start of the words is not read then. */
  to?: string;
  /** session: said in that Worker's own session (only with to). */
  via?: 'session';
  takenOver?: boolean;
  /** Brings an archived Worker back (only with to; G3). */
  reactivate?: boolean;
  attachments?: readonly NewAttachment[];
  /** What the sender calls the message: one per Coordinator. Sent again, the host answers with `sentEntry` instead. */
  sendId?: string;
}

/**
 * The user's words (kb/plans/coordinator/coordinator-interactions.md「直通」). For the Router, unless they are
 * for a Worker: to, or an @name at the start that is one of its Workers (control/address.ts). With
 * attachments: held until they are on the device, which is tried after the commit; the content
 * keeps the words as written and the attachments' ids. tx: the host's transaction, when it moves the bytes
 * in the same one (step 1 of「一句带附件的话」). Returns the entry's seq; whom it went to is its to.
 */
export function say(ctx: Ctx, coordinatorId: string, text: string, options: SayOptions = {}): number {
  const question = btwQuestion(text);
  if (question !== null) return sayBtw(ctx, coordinatorId, text, question, options);
  if (options.model !== undefined) throw new CoordinatorsError('invalid_message', '只有 /btw 可以指定模型。');
  if (options.handled !== undefined || options.shelve) return flagMessage(ctx, coordinatorId, text, options);
  const attachments = options.attachments ?? [];
  const refs = options.refs ?? [];
  const review = options.review ?? [];
  if (
    review.some(({ verdict }) => verdict === 'read') &&
    (review.length !== 1 || text || refs.length || attachments.length)
  )
    throw new CoordinatorsError('invalid_message', '标为已读时不能同时发意见、附件或其他表态', 'invalid_review');
  const comments = refs.filter((ref) => 'text' in ref);
  // Words on a file or an item are the user's own like the text: an opening @name would read as said to that Worker.
  const words = [text, ...comments.filter((ref) => !('quote' in ref)).map((ref) => ref.text)];
  if (refs.length || review.length) {
    const name = options.to ?? words.map(mentionedName).find((found) => found !== null) ?? null;
    if (name !== null || options.via !== undefined)
      throw new CoordinatorsError(
        'invalid_message',
        comments.length || review.length
          ? '对文件的意见、已读、LGTM 和搁置只发给 Coordinator。要直接对 Worker 说，请另发一条消息。'
          : `回复只发给 Coordinator。要直接对 ${name || 'Worker'} 说，先取消回复。`,
      );
    if (!text.trim() && !attachments.length && !comments.length && !review.length)
      throw new CoordinatorsError('invalid_message', '回复不能为空');
  } else if (options.review && !text.trim() && !attachments.length)
    throw new CoordinatorsError('invalid_message', '消息不能为空');
  if (options.to === undefined && (options.via !== undefined || options.reactivate !== undefined))
    throw new CoordinatorsError('invalid_message', 'via and reactivate are for words to a Worker named by to');
  if ((options.via === 'session') !== (typeof options.takenOver === 'boolean'))
    throw new CoordinatorsError('invalid_message', 'takenOver is required only for session messages');
  if (options.via !== undefined && options.via !== 'session')
    throw new CoordinatorsError('invalid_message', `no way of saying ${String(options.via)}`);
  return command(ctx, options, (tx) => {
    requireState(tx, coordinatorId, 'open');
    const worker = addressee(tx, coordinatorId, text, options.to);
    if (worker) return sayToWorker(ctx, tx, coordinatorId, worker.name, text, options);
    const broadcastModel = /^\/broadcast_model(?:\s|$)/.test(text);
    if (broadcastModel && !/^\/broadcast_model\s+\S/.test(text))
      throw new CoordinatorsError(
        'invalid_message',
        '请在 /broadcast_model 后写明要怎么改，或写「恢复到现在的全局配置」。',
      );
    const extra = !!(refs.length || text.trim() || attachments.length);
    const silent = asksNothing(tx, coordinatorId, review, extra);
    const links = messageLinks(tx, coordinatorId, refs, attachments);
    const content = { text, ...(refs.length ? { refs } : {}), ...(review.length ? { review } : {}) };
    const seq = appendEntry(ctx, tx, coordinatorId, {
      at: ctx.now(),
      kind: 'user.message',
      from: 'user',
      to: 'router',
      expects: silent ? 'info' : 'reply',
      links: [...new Set([...links, ...review.map(({ artifact }) => artifact)])],
      content: {
        ...content,
        ...(broadcastModel ? { broadcastModel: true } : {}),
        ...(/^\/overview(?:\s|$)/.test(text) ? { overview: true } : {}),
        ...(/^\/recap(?:\s|$)/.test(text) ? { recap: true } : {}),
        ...(attachments.length ? { attachments: attachments.map((a) => a.fileId) } : {}),
      },
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
      held: attachments.length ? 'attachments' : null,
      sendId: options.sendId,
    });
    const files = [...comments.map((ref) => ref.to), ...review.map(({ artifact }) => artifact)];
    if (files.length) reviewed(tx, coordinatorId, { seq, kind: 'user.message', content }, files);
    if (attachments.length) keepAttachments(ctx, tx, coordinatorId, seq, attachments);
    return seq;
  });
}

function sayBtw(ctx: Ctx, id: string, text: string, question: string, options: SayOptions) {
  const { refs = [], attachments = [], model } = options;
  if (!question) throw new CoordinatorsError('invalid_message', '请在 /btw 后写上要问的问题。');
  if (options.review?.length || refs.some((ref) => 'text' in ref))
    throw new CoordinatorsError('invalid_message', '对文件的意见只发给 Coordinator。要顺便问，请另发一条。');
  if (
    [options.handled, options.shelve, options.to, options.via, options.reactivate, options.takenOver].some(
      (v) => v !== undefined,
    )
  )
    throw new CoordinatorsError('invalid_message', '请单独发送 /btw 问题。');
  try {
    return command(ctx, options, (tx) => {
      const coordinator = requireState(tx, id, 'open');
      const links = messageLinks(tx, id, refs, attachments);
      const worker = openBtw(ctx, tx, coordinator, model);
      const seq = appendEntry(ctx, tx, id, {
        at: ctx.now(),
        kind: 'user.message',
        from: 'user',
        to: worker.name,
        expects: null,
        links,
        content: {
          text,
          btw: true,
          ...(refs.length ? { refs } : {}),
          ...(attachments.length ? { attachments: attachments.map((a) => a.fileId) } : {}),
        },
        byBatch: null,
        byAttempt: null,
        sessionId: null,
        turn: null,
        source: null,
        held: attachments.length ? 'attachments' : null,
        sendId: options.sendId,
      });
      if (attachments.length) keepAttachments(ctx, tx, id, seq, attachments);
      else worker.send(seq, btwInput(tx, readEntry(tx, id, seq)!));
      return seq;
    });
  } catch (error) {
    if (!(error instanceof WorkRuleError)) throw error;
    const reason =
      error.reason.kind === 'unsupported_effort'
        ? '不支持所选的 effort'
        : error.reason.kind === 'unavailable_agent'
          ? '设备上没有可用的 Agent'
          : '设备上找不到这个模型';
    throw new CoordinatorsError(
      'invalid_message',
      model
        ? '所选模型现在用不了：' + reason + '。请换一个模型再问。'
        : 'Worker 的默认模型现在用不了：' + reason + '。点「顺便问」换一个模型再问。',
    );
  }
}

/** Flag actions are always words for the Router. A note cannot turn into a command or an @mention. */
function flagMessage(ctx: Ctx, id: string, text: string, options: SayOptions): number {
  const { to, via, takenOver, reactivate, refs, review, attachments, shelve } = options;
  const more = [to, via, takenOver, reactivate].some((v) => v !== undefined) || !!attachments?.length;
  if (!shelve && (more || refs?.length || review?.length))
    throw new CoordinatorsError('invalid_message', '报告 Flag 已处理时只能写附言，只发给 Coordinator。');
  if (shelve && (more || refs || review || options.handled !== undefined || (!shelve.on && !isBlank(text))))
    throw new CoordinatorsError('invalid_message', '搁置和已处理只能单独发给 Coordinator，取消搁置不能写附言。');
  const ref = shelve?.flag ?? options.handled!;
  return command(ctx, options, (tx) => {
    requireState(tx, id, 'open');
    const n = /^F([1-9]\d*)$/.exec(ref)?.[1];
    const flag = n === undefined ? undefined : flagRow(tx, id, Number(n));
    if (!flag) throw new CoordinatorsError('not_found', `no Flag ${ref} in coordinator ${id}`, 'flag_not_found');
    if (shelve?.on && !waitingFlag(tx, id, flag.n))
      throw new CoordinatorsError(
        'not_allowed',
        flag.status === 'closed' ? '这个 Flag 已经关闭。' : '这个 Flag 已经不在等你处理。',
        'flag_not_waiting',
      );
    if (shelve?.on === false && flag.shelvedEntry === null)
      throw new CoordinatorsError('not_allowed', '这个 Flag 现在没有搁置。', 'flag_not_shelved');
    const at = ctx.now();
    const target = { flag: ref, title: flag.title };
    const content: UserMessageContent = shelve
      ? { text, shelved: { ...target, on: shelve.on } }
      : { text: isBlank(text) ? HANDLED_DEFAULT_NOTE : text, handled: target };
    const entry = appendEntry(ctx, tx, id, {
      at,
      kind: 'user.message',
      from: 'user',
      to: 'router',
      expects: shelve && isBlank(text) ? 'info' : 'reply',
      links: [ref],
      content: { ...content },
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
      sendId: options.sendId,
    });
    if (shelve) shelveFlag(tx, id, flag.n, entry, at, shelve.on);
    else reportFlag(tx, id, flag.n, { entry, at });
    return entry;
  });
}

function keepAttachments(
  ctx: Ctx,
  tx: Tx,
  coordinatorId: string,
  seq: number,
  attachments: readonly NewAttachment[],
): void {
  insertAttachments(
    tx,
    attachments.map((a, position) => ({
      coordinatorId,
      entry: seq,
      position,
      ...a,
      path: null,
      deliveredAt: null,
    })),
  );
  ctx.afterCommit(() => scheduleDeliveries(ctx, coordinatorId));
}

function settling(name: string): never {
  throw new CoordinatorsError(
    'not_allowed',
    `Worker ${name}'s last turn is still on its way: try again in a few seconds`,
    'worker_settling',
  );
}

/** The deputy comes and goes with autopilot and gives its judgements by itself: a person only talks with it. */
function notForDeputy(tx: Tx, id: string, name: string): void {
  const worker = workerRow(tx, id, name);
  if (worker && isDeputy(worker))
    throw new CoordinatorsError('not_allowed', 'deputy 随 autopilot 打开和关闭，不能接管、归档或打断。');
}

/**
 * Words for a Worker, in the caller's transaction: recorded, then sent through the one way in
 * (sendToWorker), as written and with no origin. During takeover, session speech is private and cancels open Questions for this Worker. Through
 * the Router's box (@name or to): for the Router's reference, which wakes nobody either. Either way a
 * person's words: they clear the Worker's failures in a row and are not refused at the cap (D281). Refused,
 * all of it rolled back: an archived Worker without explicit reactivation, or whose worktree is gone
 * (worktree_unavailable), or its last turn's record still on its way while its process is gone (worker_settling). To the deputy only in its session: they hold there and are
 * private without any takeover, and only autopilot brings it back.
 */
function sayToWorker(ctx: Ctx, tx: Tx, id: string, name: string, text: string, options: SayOptions): number {
  const worker = workerRow(tx, id, name)!;
  const archived = worker.status === 'archived';
  const deputy = isDeputy(worker);
  const btw = isBtw(worker);
  if (btw && options.via !== 'session') throw new CoordinatorsError('not_allowed', '请打开顺便问的 Worker 接着问。');
  if (deputy && options.via !== 'session')
    throw new CoordinatorsError('not_allowed', '对 deputy 说的话只在它自己的会话里算数，请到它的会话里说。');
  if (archived && !btw && (deputy || !(options.to !== undefined && options.reactivate === true)))
    throw new CoordinatorsError('not_allowed', `Worker ${name} is archived`, 'worker_archived');
  if (archived) requireWorktree(ctx, tx, id, worker);
  const attachments = options.attachments ?? [];
  const held = attachments.length ? 'attachments' : hasWaitingInputs(tx, id, name) ? 'worker' : null;
  const at = ctx.now();
  const inSession = options.via === 'session';
  const content: UserMessageContent = btw ? { text, btw: true } : { text };
  if (inSession) {
    if (options.takenOver !== (worker.takenOverAt !== null))
      throw new CoordinatorsError('not_allowed', 'Worker takeover changed', 'takeover_changed');
    content.via = 'session';
    if (!worker.takeoverAsked && !deputy && !btw) setTakeover(tx, id, name, worker.takenOverAt);
  }
  if (archived && btw) reactivate(tx, id, name, lastEntrySeq(tx, id));
  else if (archived) {
    const seq = appendEntry(ctx, tx, id, {
      at,
      kind: 'system.event',
      from: 'system',
      to: 'router',
      expects: 'info',
      links: [name],
      content: { event: 'worker_reactivated', worker: name } satisfies WorkerReactivatedContent,
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
    reactivate(tx, id, name, seq);
  }
  if (held && !acceptDeferredInput(ctx, tx, id, name)) settling(name);
  if (attachments.length) content.attachments = attachments.map((a) => a.fileId);
  if (inSession && worker.takenOverAt) {
    const questions = cancelWorkerQuestions(tx, id, name, QUESTIONS_CANCELLED_REASON, at);
    if (questions.length) {
      const record: QuestionsCancelledContent = { event: 'questions_cancelled', worker: name, questions };
      appendEntry(ctx, tx, id, {
        at,
        kind: 'system.event',
        from: 'system',
        to: 'router',
        expects: 'info',
        links: [name, ...questions],
        content: record as unknown as Record<string, unknown>,
        byBatch: null,
        byAttempt: null,
        sessionId: null,
        turn: null,
        source: null,
      });
    }
  }
  const seq = appendEntry(ctx, tx, id, {
    at,
    kind: 'user.message',
    from: 'user',
    to: name,
    expects: btw || deputy || (inSession && worker.takenOverAt) ? null : 'info',
    held,
    sendId: options.sendId,
    links: [],
    content: content as unknown as Record<string, unknown>,
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
  if (attachments.length) keepAttachments(ctx, tx, id, seq, attachments);
  if (held === 'worker') ctx.afterCommit(() => scheduleDeliveries(ctx, id, { due: true }));
  if (held) return seq;
  sendHumanInput(ctx, tx, id, name, text, seq, inSession ? 'direct' : 'addressed');
  return seq;
}

function sendHumanInput(
  ctx: Ctx,
  tx: Tx,
  id: string,
  name: string,
  text: string,
  seq: number,
  human: 'direct' | 'addressed',
  origin?: string,
): void {
  const sent = sendToWorker(ctx, tx, id, name, text, { seq, human, origin });
  if ('refusal' in sent) {
    if (sent.refusal.kind === 'worker_settling') settling(name);
    // Not for a person's words (human): never a refusal for the user.
    throw new Error(`Worker ${name} has failed ${sent.refusal.failStreak} times in a row`);
  }
  recordWorkerInput(tx, id, seq, sent.sessionId, sent.inputId);
}

/**
 * The user cancels words of theirs that nobody was given yet (08-thread.md「取消还没送出的话」): never sent, and
 * not there for the Router and the Workers (entries.ts cancelled). Whether they can still be cancelled is read
 * and written in one transaction, as giving them is (pump, sendToWorker): only one of the two happens. Again:
 * nothing changes. What saying them did (a Worker brought back, Questions cancelled, the takeover) stays. What
 * waited behind them goes on: the Router's by the look, a Worker's in order. Returns the seq. Refused:
 * message_not_found, message_already_sent, message_not_sent.
 */
export function cancelMessage(ctx: Ctx, id: string, seq: number, scope?: CoordinatorTransaction): number {
  return command(ctx, scope, (tx) => {
    requireState(tx, id, 'open');
    const entry = readEntry(tx, id, seq);
    if (entry?.kind !== 'user.message')
      throw new CoordinatorsError(
        'not_found',
        `no words of the user at ${seq} in coordinator ${id}`,
        'message_not_found',
      );
    if (cancelled(entry)) return seq;
    if (entry.held === 'dropped')
      throw new CoordinatorsError(
        'not_allowed',
        'the message was not sent: there is nothing to cancel',
        'message_not_sent',
      );
    if (!waitsToBeGiven(entry))
      throw new CoordinatorsError('not_allowed', 'the message was already sent', 'message_already_sent');
    setHeld(tx, id, seq, 'dropped', { kind: 'cancelled', at: ctx.now() });
    if (entry.content.btw && entry.content.via !== 'session' && entry.to) {
      failBtw(ctx, tx, id, entry.to, 'ended');
      archiveSession(ctx.host, tx, id, entry.to, 'user');
    }
    rereadReviews(tx, id, entry.links);
    const { handled, shelved } = entry.content as unknown as UserMessageContent;
    if (shelved?.on) forgetShelf(tx, id, Number(shelved.flag.slice(1)), seq);
    if (handled) forgetReport(tx, id, Number(handled.flag.slice(1)), seq);
    ctx.kick(id);
    ctx.afterCommit(() => {
      forgetDelivery(ctx, id, seq);
      if (entry.to !== 'router') scheduleDeliveries(ctx, id, { due: true });
    });
    return seq;
  });
}

/** The Router's words wait until a batch takes them; a Worker's only while something holds them. */
function waitsToBeGiven(entry: EntryRow): boolean {
  return entry.to === 'router' ? entry.inBatch === null : entry.held !== null;
}

/** The stop, registration and wake-up are committed together. A takeover protects against the Router, not the user. */
export function archiveWorker(ctx: Ctx, id: string, name: string): number {
  try {
    return command(ctx, undefined, (tx) => {
      requireState(tx, id, 'open');
      notForDeputy(tx, id, name);
      const tasks = archiveSession(ctx.host, tx, id, name, 'user');
      const btw = isBtw(workerRow(tx, id, name)!);
      if (btw) failBtw(ctx, tx, id, name, 'ended');
      const refs = openWorkerQuestionIds(tx, id, name);
      return appendEntry(ctx, tx, id, {
        at: ctx.now(),
        kind: 'system.event',
        from: 'system',
        to: btw ? null : 'router',
        expects: btw ? null : 'act',
        links: [name, ...tasks.map((n) => 'T' + n), ...refs],
        content: { event: 'worker_archived', worker: name } satisfies WorkerArchivedContent,
        byBatch: null,
        byAttempt: null,
        sessionId: null,
        turn: null,
        source: null,
      });
    });
  } catch (error) {
    if (!(error instanceof WorkRuleError)) throw error;
    switch (error.reason.kind) {
      case 'unknown_worker':
        throw new CoordinatorsError('not_found', 'No such Worker', 'worker_not_found');
      case 'archived_worker':
        throw new CoordinatorsError('not_allowed', 'Worker already archived', 'worker_archived');
      case 'last_implementer':
        throw new CoordinatorsError(
          'not_allowed',
          error.reason.tasks.map((n) => 'T' + n).join('、'),
          'worker_last_implementer',
        );
      default:
        throw error;
    }
  }
}

export function takeOver(ctx: Ctx, id: string, name: string): number {
  return changeTakeover(ctx, id, name, { event: 'taken_over', worker: name });
}

export function handBack(ctx: Ctx, id: string, name: string, summary: boolean): number {
  return changeTakeover(ctx, id, name, { event: 'handed_back', worker: name, ...(summary ? {} : { summary: false }) });
}

function changeTakeover(
  ctx: Ctx,
  id: string,
  name: string,
  content: HandedBackContent | { event: 'taken_over'; worker: string },
): number {
  return ctx.db.transaction((tx) => {
    requireState(tx, id, 'open');
    const worker = workerRow(tx, id, name);
    if (!worker) throw new CoordinatorsError('not_found', 'No such Worker', 'worker_not_found');
    notForDeputy(tx, id, name);
    if (isBtw(worker)) throw new CoordinatorsError('not_allowed', '顺便问的 Worker 只回答你的问题，无需接管或交回。');
    const take = content.event === 'taken_over';
    if (take && worker.status === 'archived')
      throw new CoordinatorsError('not_allowed', 'Worker is archived', 'worker_archived');
    if (take && worker.takenOverAt)
      throw new CoordinatorsError('not_allowed', 'Worker already taken over', 'worker_taken_over');
    if (!take && !worker.takenOverAt)
      throw new CoordinatorsError('not_allowed', 'Worker is not taken over', 'nothing_to_hand_back');
    const summary = !take && content.summary !== false;
    const waiting = summary && hasWaitingInputs(tx, id, name);
    if (waiting && !acceptDeferredInput(ctx, tx, id, name)) settling(name);
    const at = ctx.now();
    setTakeover(tx, id, name, take ? at : null);
    const seq = appendEntry(ctx, tx, id, {
      at,
      kind: 'system.event',
      from: 'system',
      to: 'router',
      expects: 'info',
      links: [name],
      content: { ...content },
      held: waiting ? 'worker' : null,
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
    if (!summary) return seq;
    if (waiting) {
      scheduleDeliveries(ctx, id, { due: true });
      return seq;
    }
    sendHumanInput(ctx, tx, id, name, WORKER_HANDBACK, seq, 'direct', 'coordinator_handback');
    return seq;
  });
}

/** Why there was nothing to interrupt, for the host's message. */
const NOT_WORKING = {
  background_only: (name: string) => `Worker ${name} has no turn to interrupt: only its background tasks are running`,
  idle: (name: string) => `Worker ${name} is not working: there is no turn to interrupt`,
  not_running: (name: string) =>
    `Worker ${name} is not working (not running yet or any more): there is no turn to interrupt`,
  archived: (name: string) => `Worker ${name} is archived and not working: there is no turn to interrupt`,
};

/**
 * The user interrupts a Worker's turn (coordinator-interactions.md「打断」): the command goes out and a record of
 * the request is kept for the Router's reference, which wakes nobody. Returns its seq. How the turn ends is its
 * own record's: an interrupted one is for reference, one that ended first a reply as usual. Refused, nothing
 * recorded and no command: worker_not_working (only background tasks running, not working, archived; the
 * message says which), worker_not_found.
 */
export function interruptWorker(ctx: Ctx, id: string, name: string): number {
  return ctx.db.transaction((tx) => {
    requireState(tx, id, 'open');
    const worker = workerRow(tx, id, name);
    if (!worker) throw new CoordinatorsError('not_found', `no Worker ${name} in coordinator ${id}`, 'worker_not_found');
    notForDeputy(tx, id, name);
    const outcome = worker.status === 'active' ? interruptSession(ctx.host, tx, id, name, 'user') : 'archived';
    if (outcome !== 'turn')
      throw new CoordinatorsError('not_allowed', NOT_WORKING[outcome](name), 'worker_not_working');
    const content: InterruptRequestedContent = { event: 'interrupt_requested', worker: name };
    return appendEntry(ctx, tx, id, {
      at: ctx.now(),
      kind: 'system.event',
      from: 'system',
      to: isBtw(worker) ? null : 'router',
      expects: isBtw(worker) ? null : 'info',
      links: [name],
      content: content as unknown as Record<string, unknown>,
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
  });
}

/**
 * The user stops the batch the Router is on (kb/plans/2026-12-23-router-interrupt/index.md): noted, and the
 * interrupt goes out now or as soon as the session has a turn. How the batch ends is its turn's to say
 * (delivery.ts closeInterrupted). That batch over already, or asked already: nothing changes; interrupting:
 * whether it is being stopped now. Refused (router_not_processing): the Router waits or stopped.
 */
export function interruptRouter(ctx: Ctx, id: string, batch: number): { interrupting: boolean } {
  return command(ctx, undefined, (tx) => {
    const coordinator = requireState(tx, id, 'open');
    if (processingBatch(tx, id)?.n !== batch) return { interrupting: false };
    if (coordinator.routerInterrupt) return { interrupting: true };
    if (coordinator.routerState !== 'processing')
      throw new CoordinatorsError(
        'not_allowed',
        `the Coordinator is ${coordinator.routerState}: there is no turn to interrupt`,
        'router_not_processing',
      );
    const routerInterrupt = { batch, at: ctx.now(), sentAt: null };
    updateCoordinator(tx, id, { routerInterrupt });
    sendInterrupt(ctx, tx, { ...coordinator, routerInterrupt });
    ctx.changed(id);
    return { interrupting: true };
  });
}

/**
 * The user's retry of the Router's batch: only when the Router is stopped or waiting. Refused while it
 * waits for the device with the input kept (it goes by itself). How it went: in the same session or a new
 * one. A person's action: the package's giving up gone, two automatic retries again (10a).
 */
export function retryRouter(ctx: Ctx, coordinatorId: string): { via: AttemptVia } {
  return ctx.db.transaction((tx) => {
    const coordinator = requireState(tx, coordinatorId, 'open');
    if (coordinator.routerState !== 'stopped' && coordinator.routerState !== 'waiting')
      throw new CoordinatorsError(
        'not_allowed',
        `the Coordinator is ${coordinator.routerState}: only a stopped or waiting one is retried`,
      );
    const way = personRetries(ctx, tx, coordinator);
    if (way === 'refused')
      throw new CoordinatorsError(
        'not_allowed',
        'the Coordinator waits for its device: the batch goes on by itself once the device can be reached',
      );
    return { via: way };
  });
}

/**
 * The user asks for a new session of the Router (kb/plans/coordinator/clocks-and-recovery.md「换 session」),
 * by its state. Stopped (not by an end): switched now, a retry in a new session in the coordinator's mode,
 * a person's action, with router_switch kept if the new session cannot be opened. Whether a session is
 * left does not matter (the package retires it when it gives up).
 * No session ever: none, the first is new anyway. Otherwise noted (router_switch) for the next time
 * something is sent to it (delivery.ts plannedSwitch), with a switch_requested record for the user; asked
 * already, nothing changes. by: who, for the log. The record's look (appendEntry) sends words held by an
 * in-project session's turn of its own to a new session at once: the request is the way out of that turn.
 */
export function switchRouterSession(ctx: Ctx, id: string, by: string) {
  return ctx.db.transaction((tx) => requestRouterSwitch(ctx, tx, id, by));
}

export type RouterModelInput = { model: NonNullable<SwitchRequestedContent['model']> } | { followFile: true };

export function switchRouterModel(ctx: Ctx, id: string, input: RouterModelInput, by: string, inspection?: Inspection) {
  return ctx.db.transaction((tx) => {
    const row = requireState(tx, id, 'open');
    if ('model' in input) {
      const { agent, model, effort } = input.model;
      const current = row.defaults.router;
      if (agent === current.agent && model === current.model && effort === current.effort) {
        const running = ctx.router.describe(tx, id)?.choice;
        if (
          row.routerSwitch ||
          !running ||
          (agent === running.agent && model === running.model && effort === running.effort)
        )
          return { switched: (row.routerSwitch ? 'next' : 'none') as RouterSwitched };
      } else changePreference(ctx, tx, id, undefined, { router: { models: [modelText(input.model)] } }, 'user');
    } else {
      if (!inspection) throw new Error('missing file inspection');
      changePreference(ctx, tx, id, inspection, {}, 'user');
    }
    const { agent, model, effort } = requireState(tx, id, 'open').defaults.router;
    if (!model) throw new Error('missing resolved model');
    return requestRouterSwitch(ctx, tx, id, by, {
      event: 'switch_requested',
      who: 'router',
      model: { agent, model, effort },
      ...('followFile' in input ? { followsFile: true } : {}),
    });
  });
}

export interface RouterThresholdInput {
  sessionId: string;
  expectedOverrideTokens: number | null;
  windowTokens: number | null;
  tokens: number | null;
}

/** A change to the next delivery decision only. No Thread entry or kick. */
export function setRouterSwitchThreshold(ctx: Ctx, id: string, input: RouterThresholdInput): void {
  ctx.db.transaction((tx) => {
    const coordinator = requireState(tx, id, 'open');
    const session = ctx.router.describe(tx, id);
    if (
      !session ||
      session.sessionId !== input.sessionId ||
      session.contextLimitOverride !== input.expectedOverrideTokens ||
      coordinator.routerSwitch
    )
      throw new CoordinatorsError(
        'not_allowed',
        '会话、阈值或切换请求已变化，请刷新后再试',
        'router_threshold_changed',
      );

    const { tokens } = input;
    if (tokens !== null) {
      const capacity = session.contextUsage?.windowTokens;
      if (capacity == null || capacity !== input.windowTokens)
        throw new CoordinatorsError('not_allowed', '上下文窗口未知或已变化，请刷新后再试', 'router_threshold_changed');
      if (!Number.isSafeInteger(tokens) || tokens < 1_000 || tokens % 1_000 !== 0 || tokens >= capacity)
        throw new CoordinatorsError('invalid_router_threshold', '阈值须为至少 1K 且小于窗口容量的整 K 数');
    }
    const override = tokens === routerContextLimit(ctx, coordinator, null).defaultTokens ? null : tokens;
    if (override === session.contextLimitOverride) return;
    setRouterThreshold(tx, id, session.n, override);
    ctx.changed(id);
  });
}

export function switchTiming(tx: Tx, id: string): RouterSwitched {
  const coordinator = requireState(tx, id, 'open');
  const retry =
    coordinator.routerState === 'stopped' && coordinator.routerReason?.code !== 'end' && processingBatch(tx, id);
  return retry ? 'now' : lastRouterSession(tx, id) ? 'next' : 'none';
}
export function requestRouterSwitch(
  ctx: Ctx,
  tx: Tx,
  id: string,
  by: string,
  record?: SwitchRequestedContent,
): { switched: RouterSwitched } {
  const coordinator = requireState(tx, id, 'open');
  const switched = switchTiming(tx, id);
  const retry = switched === 'now';
  const requested = switched === 'next' && !coordinator.routerSwitch;
  if (retry || requested) setRouterSwitch(tx, id, true);
  if (record || requested) {
    lifecycleEntry(ctx, tx, id, record ?? { event: 'switch_requested', who: 'router' }, ctx.now());
    ctx.changed(id);
  }
  if (retry) personRetries(ctx, tx, { ...coordinator, routerSwitch: true }, 'replace');
  ctx.log.info('a new Router session asked for', { coordinatorId: id, by, switched });
  return { switched };
}

export interface WorkerDisplay {
  pinned?: boolean;
  color?: string | null;
}

export function setWorkerDisplay(ctx: Ctx, id: string, name: string, { pinned, color }: WorkerDisplay) {
  if (
    (pinned === undefined && color === undefined) ||
    (color != null && !['blue', 'teal', 'green', 'violet', 'magenta'].includes(color))
  )
    throw new CoordinatorsError('invalid_worker_display', 'Expected a pin or a valid Worker color');
  ctx.db.transaction((tx) => {
    const worker = workerRow(tx, id, name);
    if (!worker) throw new CoordinatorsError('not_found', `no Worker ${name} in coordinator ${id}`, 'worker_not_found');
    if (pinned && worker.status === 'archived')
      throw new CoordinatorsError('not_allowed', `Worker ${name} is archived`, 'pin_archived');
    updateWorkerDisplay(tx, id, name, {
      pinnedAt: pinned === false ? null : (worker.pinnedAt ?? (pinned ? ctx.now() : null)),
      color: color === undefined ? worker.color : color,
    });
    ctx.changed(id);
  });
}

/**
 * The user asks for a new session of a Worker with full context (kb/plans/coordinator/clocks-and-recovery.md「换 session」):
 * only noted; it happens at its next input while it is free (workers/sessions.ts sendToWorker). Asked
 * already: nothing changes. by: who asked, for the log.
 */
export function switchWorkerSession(ctx: Ctx, id: string, name: string, by: string): void {
  ctx.db.transaction((tx) => {
    requireState(tx, id, 'open');
    const worker = workerRow(tx, id, name);
    if (!worker) throw new CoordinatorsError('not_found', `no Worker ${name} in coordinator ${id}`, 'worker_not_found');
    if (worker.status !== 'active')
      throw new CoordinatorsError('not_allowed', `Worker ${name} is archived`, 'switch_refused');
    if (!worker.fullContext)
      throw new CoordinatorsError(
        'not_allowed',
        `Worker ${name} is not an advisor: only an advisor's session is switched on request`,
        'switch_refused',
      );
    if (worker.switchRequested) return;
    setWorkerSwitch(tx, id, name, true);
    ctx.log.info('a new Worker session asked for', { coordinatorId: id, worker: name, by });
    ctx.changed(id);
  });
}
