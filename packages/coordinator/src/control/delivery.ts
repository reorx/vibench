import { matchedSeq } from '../entries.ts';
import { entryId, entrySeq } from '../entry-id.ts';
import { latestOverview } from '../components/overview-card.ts';
import { recapCalls } from '../components/recap.ts';
import type { SessionImage } from '@vibench/protocol';
import { and, asc, desc, eq, inArray, isNull, max, type SQL, sql } from 'drizzle-orm';
import { ballSomewhere, hasUnfinishedTasks } from '../clocks/quiet.ts';
import { askedInAttempt, questionRow } from '../components/questions.ts';
import { type ReminderInput, requestedInAttempt, unaskedFiles } from '../components/reviews.ts';
import { settleReports } from '../components/flags.ts';
import { firstSentence } from '../composer/truncate.ts';
import { attemptText, doneCalls, withRestart } from '../composer/attempt.ts';
import { batchSuffix, composeBatch, oneBatch, retryImages } from '../composer/batch.ts';
import { routerBrief } from '../composer/brief.ts';
import { type Ctx, coordinatorRow, routerContextLimit } from '../context.ts';
import type { Tx } from '../host.ts';
import {
  type BatchRow,
  type CoordinatorRow,
  crdBatchAttempts,
  crdBatches,
  crdCoordinators,
  crdEntries,
} from '../schema.ts';
import {
  type AttemptKey,
  assignBatch,
  closeAttempt,
  endAttempt,
  finishBatch,
  insertAttempt,
  insertBatch,
  lastEntrySeq,
  markUncertain,
  recordNotice,
  rewriteAttempt,
  noticeText,
  setAttemptInput,
  setAutoRetries,
  setRouterSwitch,
  updateCoordinator,
} from '../store.ts';
import type {
  AgentChoice,
  QuotaSwitch,
  AttemptVia,
  RouterInterrupt,
  RouterInterruptedContent,
  RouterMode,
  RouterReason,
  RouterState,
  RouterTurnEndContent,
  SessionSwitchedContent,
  SwitchReason,
  SystemEventContent,
} from '../types.ts';
import {
  type Failure,
  lastRouterSession,
  openAttempt,
  type Reply,
  type RouterReports,
  textFilesFor,
} from './router.ts';
import { type Handoff, onLimit, retryChoice } from './quota-switch.ts';
import { appendEntry, pendingForRouter } from './thread.ts';

// From an entry to the Router and back (kb/plans/coordinator/coordinator-loop.md「一条 entry 从产生到被处理」
// 「回报之后控制层做什么」): pump makes a batch and its first attempt in one transaction; what the Router's
// run reports moves the attempt, the batch and the Router's state.

/**
 * One look at a coordinator: open, its Router idle (an in-project session not in a turn of its own) and
 * something to wake it. Then, in one transaction,
 * the batch, its entries, its first attempt handed to the Router's run and the Router processing. A
 * stopped Router is not retried here: tick does it (router-clock.ts).
 */
export function pump(ctx: Ctx, coordinatorId: string): void {
  ctx.db.transaction((tx) => {
    const coordinator = coordinatorRow(tx, coordinatorId);
    if (!coordinator || coordinator.status !== 'open') return;
    if (coordinator.routerState !== 'idle') return;
    const pending = pendingForRouter(ctx, tx, coordinatorId);
    if (!pending.wakes) return;
    const now = ctx.now();
    // The user stopped the Router and has said nothing since: it waits for their words a while (closeInterrupted).
    const { routerHoldUntil: hold } = coordinator;
    if (hold !== null && !pending.fromUser && Date.parse(now) < Date.parse(hold)) return;
    // in-project: a turn of the session's own holds the batch, so that no Coordinator tool it calls meets an
    // open attempt; its end looks again. Not while only background tasks run, nor when the user asked for a
    // new session (the way out of a turn that does not end: plannedSwitch replaces it).
    const session = ctx.router.describe(tx, coordinatorId);
    if (session?.mode === 'in-project' && session.inTurn && !coordinator.routerSwitch) return;
    const n =
      (tx
        .select({ n: max(crdBatches.n) })
        .from(crdBatches)
        .where(eq(crdBatches.coordinatorId, coordinatorId))
        .get()?.n ?? 0) + 1;
    const entries = oneBatch(tx, pending.entries);
    const usable = ctx.router.usable(tx, coordinatorId);
    const planned = usable ? plannedSwitch(ctx, tx, coordinator) : session?.moved ? 'moved' : null;
    // A running Claude process retains its original MCP catalog across a Server upgrade.
    const recap = session && entries.some((r) => r.kind === 'user.message' && r.content.recap);
    const overview =
      session &&
      entries.some((r) => r.kind === 'user.message' && r.content.overview) &&
      !lastRouterSession(tx, coordinatorId)?.overviewTools;
    const refresh =
      recap &&
      !lastRouterSession(tx, coordinatorId)?.recapTools &&
      !tx
        .select({ seq: crdEntries.seq })
        .from(crdEntries)
        .where(
          and(
            eq(crdEntries.coordinatorId, coordinatorId),
            eq(crdEntries.sessionId, session.sessionId),
            eq(crdEntries.rejected, false),
            eq(crdEntries.kind, 'router.call'),
            sql`json_extract(${crdEntries.content},'$.tool')='get_recap_materials'`,
          ),
        )
        .limit(1)
        .get();
    const why =
      planned ?? (overview ? 'overview' : refresh ? 'recap' : cutShort(tx, coordinatorId) ? 'interrupted' : null);
    const via = usable && !why ? 'deliver' : 'replace';
    // Of the session this goes to: the one there, else the one opened for it.
    const mode =
      via === 'deliver'
        ? (session?.mode ?? coordinator.routerMode)
        : newSessionMode(tx, coordinator, switchReason(coordinator, via, why));
    const suffix = batchSuffix(ctx.host.random());
    const input = composeBatch(tx, entries, now, suffix, ctx.limits.truncate, textFilesFor(ctx.host, mode));
    const batch: BatchRow = {
      coordinatorId,
      n,
      createdAt: now,
      state: 'processing',
      throughEntry: lastEntrySeq(tx, coordinatorId),
      text: input.text,
      autoRetries: 0,
    };
    insertBatch(tx, batch);
    assignBatch(
      tx,
      coordinatorId,
      entries.map(({ seq }) => seq),
      n,
    );
    if (hold !== null) updateCoordinator(tx, coordinatorId, { routerHoldUntil: null });
    startAttempt(ctx, tx, coordinator, batch, via, why, input.images);
  });
}

/**
 * Whether what is sent to the Router now goes to a new session of its own accord (kb/plans/coordinator/
 * clocks-and-recovery.md「换 session」): the user asked (router_switch), or the session used more than
 * contextLimit. Only while the session is free; the user's request also while a turn of the session's own
 * runs (in-project), the one way out of a turn that does not end. null: the current session, or none yet.
 */
function plannedSwitch(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow): SwitchReason | null {
  const session = ctx.router.describe(tx, coordinator.id);
  if (!session) return null;
  if (coordinator.routerSwitch && (session.idle || session.inTurn || coordinator.preference?.broadcast))
    return 'requested';
  const { tokens } = routerContextLimit(ctx, coordinator, session.contextLimitOverride);
  if (session.idle && session.usedTokens !== null && session.usedTokens > tokens) return 'tokens';
  return null;
}

/**
 * The user stopped the last batch and the end of its turn was not seen (its session gone, or not over in time):
 * that session may still have the turn on hand, and the next batch goes to a new one, as a retry would.
 */
function cutShort(tx: Tx, coordinatorId: string): boolean {
  const last = tx
    .select({ outcome: crdBatchAttempts.outcome, sawTurnEnd: crdBatchAttempts.sawTurnEnd })
    .from(crdBatchAttempts)
    .where(eq(crdBatchAttempts.coordinatorId, coordinatorId))
    .orderBy(desc(crdBatchAttempts.batch), desc(crdBatchAttempts.n))
    .limit(1)
    .get();
  return last?.outcome === 'interrupted' && !last.sawTurnEnd;
}

type Switched = SessionSwitchedContent['reason'];

function newSessionMode(tx: Tx, coordinator: CoordinatorRow, switched: Switched | null): RouterMode {
  // A preference change takes effect on the next session. Legacy rows retain their switch rules.
  if (coordinator.preference || switched === 'requested') return coordinator.routerMode;
  return lastRouterSession(tx, coordinator.id)?.mode ?? coordinator.routerMode;
}

/** Any replace answers the user's request for a new session, whatever made it. */
const switchReason = (coordinator: CoordinatorRow, via: AttemptVia, asked: Switched | null): Switched | null =>
  via === 'replace' && coordinator.routerSwitch ? 'requested' : asked;

/**
 * A new attempt of the batch, handed to the Router's run; the Router is processing it. switched: why a
 * replace is a switch of the session (recorded for the user; a retry's is not: its stop has a record).
 * Any replace answers the user's request for a new session, and is that switch: the coordinator's mode,
 * recorded as requested, whatever made it. The request stays until a session opens: a retry of a replace
 * that could not open one asks for the same mode again.
 */
function startAttempt(
  ctx: Ctx,
  tx: Tx,
  coordinator: CoordinatorRow,
  batch: BatchRow,
  via: AttemptVia,
  asked: Switched | null = null,
  images: SessionImage[] = retryImages(tx, coordinator.id, batch.n),
  handoff?: Handoff,
  choice?: AgentChoice,
): void {
  const switched = switchReason(coordinator, via, asked);
  const now = ctx.now();
  const last = tx
    .select({ n: max(crdBatchAttempts.n) })
    .from(crdBatchAttempts)
    .where(and(eq(crdBatchAttempts.coordinatorId, coordinator.id), eq(crdBatchAttempts.batch, batch.n)))
    .get();
  const key = { coordinatorId: coordinator.id, batch: batch.n, n: (last?.n ?? 0) + 1 };
  const boot = ctx.host.deviceBoot?.(coordinator.deviceId);
  const text = attemptText(tx, coordinator, batch, via, (before) => routerBrief(ctx, tx, coordinator, { before }));
  const attempt = {
    ...key,
    text: withRestart(tx, key, boot, text),
    via,
    ...(via === 'replace' ? { mode: newSessionMode(tx, coordinator, switched) } : {}),
  };
  insertAttempt(tx, { ...attempt, startedAt: now, deviceBoot: boot?.id ?? null });
  const input = { ...attempt, choice: handoff?.toModel ?? choice, ...(images.length && { images }) };
  setRouterState(ctx, tx, coordinator.id, 'processing', null);
  const from = via === 'replace' ? lastRouterSession(tx, coordinator.id)?.n : undefined;
  const usedTokens = switched ? ctx.router.describe(tx, coordinator.id)?.usedTokens : null;
  const delivered = via === 'deliver' ? ctx.router.deliver(tx, input) : ctx.router.replace(tx, input);
  // The Router's input is the attempt's only: the entries' input columns are a Worker's (phases 6, 9).
  if (delivered) setAttemptInput(tx, attempt, delivered.session, delivered.inputId);
  if (via !== 'replace') return;
  if (coordinator.routerSwitch && delivered) setRouterSwitch(tx, coordinator.id, false);
  if ((handoff || switched) && delivered && from !== undefined)
    recordSwitch(ctx, tx, coordinator.id, handoff ?? switched!, from, delivered.session, usedTokens);
}

/**
 * The device said which start it is on. What was written for a Router there under another one and still waits to go
 * is written under this one from here on, with the fact if it is due. What has gone stays: the next batch says it.
 */
export function deviceConnected(ctx: Ctx, tx: Tx, deviceId: string): void {
  const boot = ctx.host.deviceBoot?.(deviceId);
  if (!boot) return;
  const open = tx
    .select({ attempt: crdBatchAttempts })
    .from(crdCoordinators)
    .innerJoin(
      crdBatchAttempts,
      and(eq(crdBatchAttempts.coordinatorId, crdCoordinators.id), isNull(crdBatchAttempts.endedAt)),
    )
    .where(eq(crdCoordinators.deviceId, deviceId))
    .all();
  for (const { attempt } of open) {
    if (attempt.deviceBoot === boot.id) continue;
    const text = withRestart(tx, attempt, boot, attempt.text);
    if (ctx.router.rewrite(tx, attempt, text)) rewriteAttempt(tx, attempt, { text, deviceBoot: boot.id });
  }
}

/** A switch of the Router's session, for the user only (expects null): who, why, from which to which. */
function recordSwitch(
  ctx: Ctx,
  tx: Tx,
  coordinatorId: string,
  reason: Switched | Handoff,
  from: number,
  to: number,
  usedTokens: number | null | undefined,
) {
  const content: SessionSwitchedContent | QuotaSwitch = {
    event: 'session_switched',
    who: 'router',
    from,
    to,
    ...(typeof reason === 'string' ? { reason } : { reason: 'usage_limit' as const, ...reason }),
  };
  if (usedTokens != null) content.usedTokens = usedTokens;
  appendEntry(ctx, tx, coordinatorId, {
    at: ctx.now(),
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

/** How a retry goes: refused (the input is kept and goes by itself), in the same session, or a new one. */
export type RetryWay = 'refused' | 'deliver' | 'replace';

/** The batch the Router is processing, when there is one. */
export function processingBatch(tx: Tx, coordinatorId: string): BatchRow | undefined {
  return tx
    .select()
    .from(crdBatches)
    .where(and(eq(crdBatches.coordinatorId, coordinatorId), eq(crdBatches.state, 'processing')))
    .get();
}

/**
 * The retry table of kb/plans/coordinator/coordinator-loop.md「重试」, by the facts of this moment, the
 * first row that holds. Without the check that the Router is stopped or waiting: the retryRouter command
 * makes it, phase 9's reopen and the automatic retries (router-clock.ts) do not. Neither whether the
 * device can be reached nor whether the usage limit's time has come is looked at: an input that cannot go
 * is kept by the sessions package, and the Router goes waiting after the grace. via: the second automatic
 * retry takes a new session whatever the table says (10a「Router 的故障」), and so does the user's switch of
 * a stopped Router. The second row gives way to a planned switch (10a: the user asked, or the tokens).
 */
export function retry(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow, via?: AttemptVia, handoff?: Handoff): RetryWay {
  const batch = processingBatch(tx, coordinator.id);
  if (!batch) throw new Error(`coordinator ${coordinator.id} has no batch in processing`);
  const open = openAttempt(tx, coordinator.id);
  // 1. Waiting for the device, the input kept: it goes once the device can be reached.
  const reason = coordinator.routerReason;
  if (coordinator.routerState === 'waiting' && reason && DEVICE_WAITS.includes(reason.code) && open) return 'refused';
  const last = tx
    .select()
    .from(crdBatchAttempts)
    .where(and(eq(crdBatchAttempts.coordinatorId, coordinator.id), eq(crdBatchAttempts.batch, batch.n)))
    .orderBy(desc(crdBatchAttempts.n))
    .get();
  // 2. The turn's end was seen and the session can be used: the same session. 3. Otherwise a new one
  // (also when there is no session: the package gave up and retired it).
  const same =
    last?.sawTurnEnd && ctx.router.describe(tx, coordinator.id) !== null && ctx.router.usable(tx, coordinator.id);
  const planned = via === undefined && same ? plannedSwitch(ctx, tx, coordinator) : null;
  const way =
    coordinator.routerSwitch && coordinator.preference?.broadcast
      ? 'replace'
      : (via ?? (same && !planned ? 'deliver' : 'replace'));
  if (open) closeAttempt(tx, open, ctx.now());
  const choice =
    way === 'replace' && !handoff && !coordinator.routerSwitch && last?.routerSession
      ? retryChoice(ctx, tx, coordinator.id, last.routerSession)
      : undefined;
  startAttempt(ctx, tx, coordinator, batch, way, planned, undefined, handoff, choice);
  return way;
}

/** How many times the package retries a batch by itself between two of a person's actions. */
const AUTO_RETRIES = 2;

/**
 * A person's retry (the retryRouter command, reopen, switchRouterSession on a stopped Router): the batch's
 * automatic retries counted from zero again, the package's giving up (final) gone with the new attempt.
 * A switch on request forces replace even when the retry table would reuse the session.
 */
export function personRetries(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow, via?: 'replace'): RetryWay {
  const batch = processingBatch(tx, coordinator.id);
  if (batch) setAutoRetries(tx, coordinator.id, batch.n, 0);
  return retry(ctx, tx, coordinator, via);
}

/**
 * One of the package's automatic retries of the stopped Router's batch, counted first (an attempt that
 * fails at once already finds it counted): the first by the table, the second in a new session.
 */
export function autoRetry(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow): void {
  const batch = processingBatch(tx, coordinator.id);
  if (!batch) throw new Error(`coordinator ${coordinator.id} has no batch in processing`);
  setAutoRetries(tx, coordinator.id, batch.n, batch.autoRetries + 1);
  retry(ctx, tx, coordinator, batch.autoRetries === 0 ? undefined : 'replace');
}

/** The automatic retries of the batch are used up. */
export function retriesUsed(tx: Tx, coordinatorId: string): boolean {
  return (processingBatch(tx, coordinatorId)?.autoRetries ?? 0) >= AUTO_RETRIES;
}

/**
 * The package gives up on the stopped Router (10a「Router 的故障」): final on its reason, the current
 * session retired, the notice. attempt: the one it stopped at. Only a person's action moves it on.
 */
export function giveUp(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow, attempt: AttemptKey | null): void {
  const reason = coordinator.routerReason;
  if (!reason) throw new Error(`coordinator ${coordinator.id} has no reason to give up on`);
  updateCoordinator(tx, coordinator.id, { routerReason: { ...reason, final: true } });
  ctx.router.retire(tx, coordinator.id);
  notifyNeedsUser(ctx, tx, coordinator.id, reason, attempt);
  ctx.changed(coordinator.id);
}

/**
 * The Router came to need a person (attention.ts routerNeedsUser): one notice, on the system record of
 * the stop (or of the wait on the limit).
 */
function notifyNeedsUser(ctx: Ctx, tx: Tx, coordinatorId: string, reason: RouterReason, attempt: AttemptKey | null) {
  recordNotice(tx, {
    coordinatorId,
    event: 'router_stopped',
    ref: entryId(reason.entry),
    occurrence: 1,
    payload: {
      code: reason.code,
      ...(reason.manualReason ? { manualReason: reason.manualReason } : {}),
      batch: attempt?.batch ?? null,
      attempt: attempt?.n ?? null,
    },
    at: ctx.now(),
  });
}

function setRouterState(
  ctx: Ctx,
  tx: Tx,
  coordinatorId: string,
  state: RouterState,
  reason: RouterReason | null,
): void {
  updateCoordinator(tx, coordinatorId, { routerState: state, routerReason: reason, routerStateSince: ctx.now() });
  ctx.changed(coordinatorId);
}

/** The entries of a batch, as a turn's links; or other entries, read the same way. */
function batchInputs(tx: Tx, coordinatorId: string, which: number | SQL) {
  return tx
    .select({
      seq: crdEntries.seq,
      expects: crdEntries.expects,
      kind: crdEntries.kind,
      to: crdEntries.to,
      event: sql<string | null>`json_extract(${crdEntries.content}, '$.event')`,
      btw: sql<number>`json_type(${crdEntries.content}, '$.btw') is not null`,
      role: sql<string | null>`json_extract(${crdEntries.content}, '$.role')`,
      from: crdEntries.from,
      links: crdEntries.links,
    })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        typeof which === 'number' ? eq(crdEntries.inBatch, which) : which,
      ),
    )
    .orderBy(typeof which === 'number' ? matchedSeq : asc(crdEntries.seq))
    .all();
}

type Inputs = ReturnType<typeof batchInputs>;

/** What stopped batches among the inputs left (router_interrupted), with the inputs themselves: all the turn had to handle. */
function withLeft(tx: Tx, coordinatorId: string, inputs: Inputs): Inputs {
  const left = inputs
    .filter((input) => input.event === 'router_interrupted')
    .flatMap((input) => input.links.flatMap((id) => entrySeq(id) ?? []));
  return left.length ? [...batchInputs(tx, coordinatorId, inArray(crdEntries.seq, left)), ...inputs] : inputs;
}

function remindProposals(ctx: Ctx, tx: Tx, key: AttemptKey, inputs: Inputs, at: string) {
  const links = inputs
    .filter((e) => e.kind === 'worker.turn_end')
    .flatMap((e) => e.links)
    .filter(
      (ref) =>
        /^Q[1-9]\d*$/.test(ref) && questionRow(tx, key.coordinatorId, Number(ref.slice(1)))?.status === 'proposed',
    );
  if (!links.length) return;
  appendEntry(ctx, tx, key.coordinatorId, {
    at,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'act',
    links,
    content: { event: 'proposal_reminder' },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}

/** Files the user may have to look at came in this batch, and it ended without asking them (components/reviews.ts). */
function remindReview(ctx: Ctx, tx: Tx, key: AttemptKey, inputs: ReminderInput[], at: string) {
  const files = unaskedFiles(tx, key.coordinatorId, key.batch, inputs);
  if (!files.length) return;
  appendEntry(ctx, tx, key.coordinatorId, {
    at,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'act',
    links: files.map((file) => file.id),
    content: { event: 'review_reminder', files },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}

/** The user reported Flags as handled and the Router, having read it, did nothing with them (components/flags.ts). */
function remindFlags(ctx: Ctx, tx: Tx, coordinatorId: string, turnEnd: number, at: string) {
  const flags = settleReports(tx, coordinatorId, turnEnd, at);
  if (!flags.length) return;
  appendEntry(ctx, tx, coordinatorId, {
    at,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'act',
    links: flags.map((n) => 'F' + n),
    content: { event: 'flag_reminder' },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}

/** Whether the attempt is the one still open; a report of any other changes nothing. */
function isOpen(ctx: Ctx, tx: Tx, key: AttemptKey, report: string): boolean {
  const open = openAttempt(tx, key.coordinatorId);
  if (open && open.batch === key.batch && open.n === key.n) return true;
  ctx.log.warn('a report on an attempt that is not open', { ...key, report });
  return false;
}

/**
 * The Router goes waiting or stopped: one system record for the user (not sent to the Router), and the
 * reason, all of it at once, pointing at that record. A stop's record names the attempt that stopped.
 */
function enter(
  ctx: Ctx,
  tx: Tx,
  coordinatorId: string,
  state: 'waiting' | 'stopped',
  reason: Omit<RouterReason, 'entry'>,
  source: string | undefined,
  attempt?: AttemptKey,
): RouterReason {
  const content: SystemEventContent =
    state === 'waiting'
      ? { event: 'router_waiting', reason }
      : { event: 'router_stopped', reason, ...(attempt ? { batch: attempt.batch, attempt: attempt.n } : {}) };
  const entry = appendEntry(ctx, tx, coordinatorId, {
    at: ctx.now(),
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
    source: source ?? null,
  });
  setRouterState(ctx, tx, coordinatorId, state, { ...reason, entry });
  return { ...reason, entry };
}

/** Whether the user asked to stop the batch of this attempt, and what became of it so far. */
function interruptOf(tx: Tx, key: AttemptKey): RouterInterrupt | null {
  const stop = coordinatorRow(tx, key.coordinatorId)?.routerInterrupt;
  return stop?.batch === key.batch ? stop : null;
}

/** The user's interrupt goes out to the Router's session, unless it has or there is no turn to interrupt yet. */
export function sendInterrupt(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow): void {
  const stop = coordinator.routerInterrupt;
  if (!stop || stop.sentAt !== null || !ctx.router.interrupt(tx, coordinator.id)) return;
  updateCoordinator(tx, coordinator.id, { routerInterrupt: { ...stop, sentAt: ctx.now() } });
}

/** What a stopped batch was about, for the next one (router_interrupted). */
function interruptedContent(tx: Tx, { coordinatorId, batch }: AttemptKey): RouterInterruptedContent {
  const words: number[] = [];
  const left: number[] = [];
  const entries = tx
    .select()
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, coordinatorId), eq(crdEntries.inBatch, batch)))
    .orderBy(matchedSeq)
    .all();
  for (const { seq, kind, to, expects, content } of entries) {
    if (kind === 'system.event' && content.event === 'router_interrupted') {
      const before = content as unknown as RouterInterruptedContent;
      words.push(...before.words);
      left.push(...before.left);
    } else if (expects !== 'reply' && expects !== 'act') continue;
    else if (kind === 'user.message' && to === 'router') words.push(seq);
    else left.push(seq);
  }
  const calls = doneCalls(tx, coordinatorId, batch).map((call) => call.seq);
  return { event: 'router_interrupted', batch, words, calls, left };
}

/**
 * The batch the user asked to stop is over without a reply, whatever became of it (kb/plans/2026-12-23-router-
 * interrupt/index.md): not sent again, nobody told, the Router idle. What it leaves goes with the next batch in a
 * record. With nothing of the user's to send, that one waits for their words for interruptHoldMs, whoever else has
 * something for the Router: they stopped it to say something.
 */
export function closeInterrupted(ctx: Ctx, tx: Tx, key: AttemptKey, end: Failure): void {
  const id = key.coordinatorId;
  const now = ctx.now();
  endAttempt(tx, key, {
    outcome: 'interrupted',
    sawTurnEnd: end.sawTurnEnd,
    reason: end.reason,
    error: end.error ?? null,
    at: now,
  });
  finishBatch(tx, id, key.batch, 'interrupted');
  const content = interruptedContent(tx, key);
  appendEntry(ctx, tx, id, {
    at: now,
    kind: 'system.event',
    from: 'system',
    to: 'router',
    expects: content.left.length ? 'act' : 'info',
    links: content.left.map(entryId),
    content: { ...content },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: end.source ?? null,
  });
  const holdUntil = new Date(Date.parse(now) + ctx.limits.interruptHoldMs).toISOString();
  updateCoordinator(tx, id, {
    routerInterrupt: null,
    routerHoldUntil: pendingForRouter(ctx, tx, id).fromUser ? null : holdUntil,
  });
  setRouterState(ctx, tx, id, 'idle', null);
}

/**
 * An attempt did not finish (the failed report, and the turn timeout of router-clock.ts). One the user asked to
 * stop is over (closeInterrupted): sent again it would do what they stopped. The usage limit is waited for; a plan only a person can continue is told. Anything else stops the Router: tick retries
 * it, and when the batch's automatic retries are used up it is given up here, in the same transaction.
 */
export function failAttempt(ctx: Ctx, tx: Tx, key: AttemptKey, failure: Failure): void {
  if (interruptOf(tx, key)) return closeInterrupted(ctx, tx, key, failure);
  endAttempt(tx, key, {
    outcome: 'failed',
    sawTurnEnd: failure.sawTurnEnd,
    reason: failure.reason,
    error: failure.error ?? null,
    at: ctx.now(),
  });
  if (failure.reason === 'usage_limit') {
    const row = coordinatorRow(tx, key.coordinatorId)!;
    const next = onLimit(ctx, tx, row, key, failure);
    if (next) {
      retry(ctx, tx, row, 'replace', next === 'requested' ? undefined : next);
      return;
    }
    const reason = enter(ctx, tx, key.coordinatorId, 'waiting', failureReason(failure), failure.source);
    if (reason.manual) notifyNeedsUser(ctx, tx, key.coordinatorId, reason, key);
    return;
  }
  const final = retriesUsed(tx, key.coordinatorId);
  const reason = enter(
    ctx,
    tx,
    key.coordinatorId,
    'stopped',
    { ...failureReason(failure), ...(final ? { final: true } : {}) },
    failure.source,
    key,
  );
  if (!final) return;
  ctx.router.retire(tx, key.coordinatorId);
  notifyNeedsUser(ctx, tx, key.coordinatorId, reason, key);
}

/** The reason of a failure: the usage limit's with its plan, written in whole. */
function failureReason(failure: Failure): Omit<RouterReason, 'entry'> {
  const error = failure.error !== undefined ? { error: failure.error } : {};
  const errorCode = failure.errorCode !== undefined ? { errorCode: failure.errorCode } : {};
  if (failure.reason !== 'usage_limit') return { code: failure.reason, ...error, ...errorCode };
  const plan = failure.limit;
  return {
    code: 'usage_limit',
    until: plan?.continueAt ?? null,
    resetsAt: plan?.resetsAt ?? null,
    manual: plan?.manual ?? true,
    manualReason: plan?.manualReason ?? null,
    rearms: plan?.rearms ?? 0,
    ...error,
    ...errorCode,
  };
}

/** A reply as a router.turn_end stores it: the context usage only when it is known. */
function turnEnd(reply: Reply): RouterTurnEndContent {
  return { reply: reply.text, ...(reply.contextUsage ? { contextUsage: reply.contextUsage } : {}) };
}

const DEVICE_WAITS: RouterReason['code'][] = ['device_offline', 'claude_halted'];
/** The clocks' records a turn on which alone decides nothing new for the user. */
const HOUSEKEEPING = ['worker_idle', 'conversation_idle', 'task_check', 'flag_check', 'file_check'];

export function createReports(ctx: Ctx): RouterReports {
  return {
    replied(tx, key, reply: Reply) {
      if (!isOpen(ctx, tx, key, 'replied')) return;
      const stop = interruptOf(tx, key);
      // Its writes were turned away: what it had to do is not done, and the reply only says so.
      if (stop?.refused) {
        closeInterrupted(ctx, tx, key, { reason: 'interrupted', sawTurnEnd: true, source: reply.source });
        return;
      }
      if (stop) updateCoordinator(tx, key.coordinatorId, { routerInterrupt: null });
      const now = ctx.now();
      const entries = batchInputs(tx, key.coordinatorId, key.batch);
      const inputs = withLeft(tx, key.coordinatorId, entries);
      const seq = appendEntry(ctx, tx, key.coordinatorId, {
        at: now,
        kind: 'router.turn_end',
        from: 'router',
        to: null,
        expects: null,
        links: entries.map((input) => entryId(input.seq)),
        content: { ...turnEnd(reply) },
        byBatch: key.batch,
        byAttempt: key.n,
        sessionId: reply.sessionId,
        turn: reply.turn,
        source: reply.source ?? null,
      });
      endAttempt(tx, key, { outcome: 'replied', sawTurnEnd: true, reason: null, error: null, at: now });
      finishBatch(tx, key.coordinatorId, key.batch);
      remindReview(ctx, tx, key, inputs, now);
      remindProposals(ctx, tx, key, inputs, now);
      remindFlags(ctx, tx, key.coordinatorId, seq, now);
      setRouterState(ctx, tx, key.coordinatorId, 'idle', null);
      // D245: reference-only entries alongside idle housekeeping do not make it a new decision.
      const substantive = inputs.some(
        (input) =>
          input.expects !== 'info' && !(input.kind === 'system.event' && HOUSEKEEPING.includes(String(input.event))),
      );
      const card = recapCalls(tx, key.coordinatorId, key.batch).find((r) => r.content.tool === 'write_recap')?.content
        .args as { headline: string } | undefined;
      const overview = latestOverview(tx, key.coordinatorId, key.batch)?.card;
      const said = !!overview || !!card || reply.text.trim() !== '';
      const settled =
        substantive &&
        said &&
        !hasUnfinishedTasks(tx, key.coordinatorId) &&
        !ballSomewhere(ctx, tx, key.coordinatorId, now).length;
      if (settled && !card && !overview) {
        updateCoordinator(tx, key.coordinatorId, {
          settledReply: { seq, at: now, preview: firstSentence(reply.text) },
        });
      }
      // 11b「通知」: told when the user talked to the Router in the batch (words to it, an answer), or when
      // everything stopped after it. An @name's words are for the Worker: not talking to the Router; nor is
      // shelving a file with nothing said (info). Not when this attempt asked the user Questions (the user's
      // call of 2026-12-14) or to review files: that notice is the one.
      const fromUser = inputs.some(
        (input) =>
          (input.kind === 'user.message' && input.to === 'router' && input.expects === 'reply') ||
          input.kind === 'user.answer',
      );
      if (said && (fromUser || settled) && !askedInAttempt(tx, key) && !requestedInAttempt(tx, key))
        recordNotice(tx, {
          coordinatorId: key.coordinatorId,
          event: 'reply',
          ref: entryId(seq),
          occurrence: 1,
          payload: {
            why: fromUser ? 'answer' : 'settled',
            worker: null,
            text: noticeText(overview?.highlight?.text ?? card?.headline ?? reply.text),
          },
          at: now,
        });
      ctx.kick(key.coordinatorId);
    },
    failed(tx, key, failure) {
      if (!isOpen(ctx, tx, key, 'failed')) return;
      failAttempt(ctx, tx, key, failure);
    },
    uncertain(tx, key, source) {
      if (!isOpen(ctx, tx, key, 'uncertain')) return;
      if (openAttempt(tx, key.coordinatorId)?.outcome === 'uncertain') return;
      if (interruptOf(tx, key)) {
        closeInterrupted(ctx, tx, key, { reason: 'interrupted', sawTurnEnd: false, source });
        return;
      }
      markUncertain(tx, key);
      // Given up, if it comes to that, by tick after the grace: its reply may still come.
      enter(ctx, tx, key.coordinatorId, 'stopped', { code: 'uncertain' }, source, key);
    },
    waiting(tx, coordinatorId, wait) {
      const coordinator = coordinatorRow(tx, coordinatorId);
      if (!coordinator || !openAttempt(tx, coordinatorId)) return;
      if (coordinator.routerState === 'processing') {
        enter(ctx, tx, coordinatorId, 'waiting', { code: wait.wait, waitSeq: wait.waitSeq }, wait.source);
        return;
      }
      // The same wait, another reason: the reason and its seq change; since when and the record do not.
      const reason = coordinator.routerReason;
      if (coordinator.routerState === 'waiting' && reason && DEVICE_WAITS.includes(reason.code)) {
        updateCoordinator(tx, coordinatorId, { routerReason: { ...reason, code: wait.wait, waitSeq: wait.waitSeq } });
        ctx.changed(coordinatorId);
      }
    },
    resumed(tx, coordinatorId, waitSeq) {
      const coordinator = coordinatorRow(tx, coordinatorId);
      if (coordinator?.routerState !== 'waiting' || coordinator.routerReason?.waitSeq !== waitSeq) return;
      if (!openAttempt(tx, coordinatorId)) return;
      setRouterState(ctx, tx, coordinatorId, 'processing', null);
      const stop = coordinator.routerInterrupt;
      // Sent before the device went: it goes now, after the input. Its time counts from here.
      if (stop?.sentAt) updateCoordinator(tx, coordinatorId, { routerInterrupt: { ...stop, sentAt: ctx.now() } });
      else sendInterrupt(ctx, tx, coordinator);
    },
    running(tx, coordinatorId) {
      const coordinator = coordinatorRow(tx, coordinatorId);
      if (coordinator?.routerState === 'processing') sendInterrupt(ctx, tx, coordinator);
    },
    stray(tx, coordinatorId, reply) {
      appendEntry(ctx, tx, coordinatorId, {
        at: ctx.now(),
        kind: 'router.turn_end',
        from: 'router',
        to: null,
        expects: null,
        links: [],
        content: { reply: reply.text },
        byBatch: null,
        byAttempt: null,
        sessionId: reply.sessionId,
        turn: reply.turn,
        source: reply.source ?? null,
      });
    },
  };
}
