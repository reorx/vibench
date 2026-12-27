import { and, eq, lt, desc, sql } from 'drizzle-orm';
import type { PermissionDecision } from '@vibench/http';
import { refreshBusy } from './busy.ts';
import { continuedPermissions, isExpiredByContinuation } from './continuation.ts';
import {
  type Ctx,
  type Lane,
  answered as afterAnswer,
  inputIdOf,
  iso,
  laneOf,
  sessionRow,
  statusItems,
  updateSession,
} from './context.ts';
import { interrupt } from './control.ts';
import { reachable } from './gates.ts';
import { RequestDeliveryUnresolved, SessionsError, type Tx } from './host.ts';
import { send } from './input.ts';
import type { DerivedView, RequestData, Review, Submission, ViewContext } from './items.ts';
import { writeEvent } from './outbox.ts';
import { BEFORE_WRITE, NO_ANSWER, type RunnerResult } from './runner.ts';
import { asEvents, asItems, type ItemRow, OWN_TABLES, type ReadTables, type SessionRow } from './schema.ts';
import { findRequest, findToolCall, insertItem, updateItem } from './store.ts';
import type { Delivery, RequestClosedEvent, RequestReply } from './types.ts';

// The Agent's requests in a session that asks about them (issue-on-sessions.md 问题 2「请求」, I9). A session opened
// with launch.requests 'ask' keeps its questions and plans waiting for its user, who answers them (answer); the
// device allows its permissions itself; what nobody can answer is declined as in every session. Whether the
// process still holds a request only the device knows at the moment: an answer carries the native reply and the
// message to send instead, and the device takes one of them. A session with 'decline' (the default, the
// Coordinator's) declines every request, as before: nothing here touches it.
//
// What this moved from the server's old session module, rule for rule: answering (service.ts answerSelected,
// deliverAnswer, deliverAsMessage), the evidence that an answer arrived (ingest.ts recordUnseenAnswer,
// queries.ts settleAnsweredToolCall), detaching at the end (queries.ts detachPendingRequests, detachPendingPlans,
// lifecycle.ts withdrawPending), the refusal of a second answer (continuation.ts requireNoCompetingInput).

export type RequestItem = ItemRow & { data: RequestData };

/** An answer whose native reply is on its way, in the lane: the item says pending meanwhile (answerDelivery). */
export interface NativeAnswer extends RequestReply {
  sent: boolean;
  cancel: boolean;
}

/** The session's requests are asked about (launch.requests 'ask'). */
export function asks(row: Pick<SessionRow, 'launch'>): boolean {
  return row.launch.requests === 'ask';
}

function requestItem(row: ItemRow | undefined): RequestItem | undefined {
  return row?.data.kind === 'request' ? (row as RequestItem) : undefined;
}

/** A request that makes the Agent wait (the server's domain/waiting.ts isBlockingRequest): a question only when one of its questions blocks. */
export function blocking(data: RequestData): boolean {
  return data.request.kind !== 'question' || (data.request.questions?.some((question) => question.isBlocking) ?? true);
}

/**
 * The process holds it and waits for the user (I32): pending, not detached, native, and blocking. A plan nobody's
 * process waits on (the Reporter's, Codex's) and a detached request do not count.
 */
export function heldByProcess(data: RequestData): boolean {
  return data.state === 'pending' && !data.detached && data.request.native && blocking(data);
}

/**
 * At the process's end, whether its user was being waited for (endSnapshot's wasWorking; the server's agentAtWork):
 * as asking, but a detached request counts too. The Dispatcher cancels what its process held (detached) just
 * before it reports a shutdown, halt or release, and the session waited for its user all the same (review
 * rl-p6-rev1 B1).
 */
export function waitedOnAtEnd(tx: Tx, row: SessionRow, t: ReadTables = OWN_TABLES): number {
  if (!asks(row) || row.status === 'ended') return 0;
  return pendingRequests(tx, row.id, t).filter(
    (item) =>
      heldByProcess({ ...item.data, detached: undefined }) && !row.pendingDeclines.includes(item.data.requestId),
  ).length;
}

/** The session's requests that still wait (state pending), oldest first. */
export function pendingRequests(tx: Tx, sessionId: string, t: ReadTables = OWN_TABLES): RequestItem[] {
  return tx
    .select()
    .from(t.items)
    .where(
      and(
        eq(t.items.sessionId, sessionId),
        eq(t.items.kind, 'request'),
        sql`json_extract(${t.items.data}, '$.state') = 'pending'`,
      ),
    )
    .orderBy(t.items.id)
    .all()
    .flatMap((item) => (requestItem(item) ? [item as RequestItem] : []));
}

/**
 * How many requests the session's process holds that wait for the user: the session is not at work meanwhile
 * (idle release, settling). Those the device answers itself (pendingDeclines: declined or allowed) are not
 * waiting for anyone. Always 0 in a session that declines its requests.
 */
export function asking(tx: Tx, row: SessionRow, t: ReadTables = OWN_TABLES): number {
  if (!asks(row) || row.status === 'ended') return 0;
  return pendingRequests(tx, row.id, t).filter(
    (item) => heldByProcess(item.data) && !row.pendingDeclines.includes(item.data.requestId),
  ).length;
}

/** Its closing is told (request_closed): a question or a plan the session's user was told of with a request event. */
function announced(row: SessionRow, data: RequestData): boolean {
  return (data.request.kind === 'question' || data.request.kind === 'plan') && (asks(row) || !data.request.native);
}

function close(
  tx: Tx,
  row: SessionRow,
  data: RequestData,
  state: RequestClosedEvent['state'],
  reason: RequestClosedEvent['reason'],
  input: string | null,
  now: string,
): void {
  if (!announced(row, data)) return;
  writeEvent(
    tx,
    row,
    'request_closed',
    `request_closed:${data.requestId}`,
    { at: now, request: data.requestId, state, reason, input },
    now,
  );
}

/**
 * A session.request is in (its item written): whether the device answers it itself, by declining it or (a
 * permission of a session that asks) allowing it. A question or a plan of a session that asks waits for the user
 * instead: the request event says so. Anything else of such a session waits for the user too, untold.
 */
export function requestArrived(
  tx: Tx,
  row: SessionRow,
  requestId: string,
  turn: number,
  now: string,
  updated: number[],
): boolean {
  if (!asks(row)) return true;
  const item = requestItem(findRequest(tx, row.id, requestId));
  if (!item) return true;
  const body = item.data.request;
  if (body.kind === 'other' && body.unsupportedReason) return true;
  if (body.kind === 'permission') return true;
  if (body.kind === 'question' || body.kind === 'plan') announce(tx, row, item, turn, now);
  if (body.kind === 'question') {
    for (const old of pendingRequests(tx, row.id)) {
      const d = old.data;
      if (
        d.requestId === requestId ||
        d.request.kind !== 'question' ||
        !d.detached ||
        d.answerDelivery === 'pending' ||
        d.answerDelivery === 'unknown'
      )
        continue;
      updateItem(tx, old, { data: { ...d, state: 'cancelled', closedReason: 'superseded' } }, now);
      close(tx, row, d, 'cancelled', 'superseded', null, now);
      updated.push(old.id);
    }
  }
  return false;
}

function announce(tx: Tx, row: SessionRow, item: RequestItem, turn: number, now: string): void {
  const body = item.data.request;
  if (body.kind !== 'question' && body.kind !== 'plan') return;
  writeEvent(
    tx,
    row,
    'request',
    `request:${item.data.requestId}`,
    { at: now, request: item.data.requestId, item: item.id, requestKind: body.kind, native: body.native, turn },
    now,
  );
}

/**
 * What the device answered itself, decided: a permission it allowed is answered, with the decision (auto); one
 * the Agent no longer has is cancelled. A declined request is cancelled, as before.
 */
export function selfAnswered(tx: Tx, row: SessionRow, requestId: string, allowed: boolean, now: string): number[] {
  const item = requestItem(findRequest(tx, row.id, requestId));
  if (item?.data.state !== 'pending') return [];
  if (!allowed) {
    updateItem(tx, item, { data: { ...item.data, state: 'cancelled' } }, now);
    return [item.id];
  }
  const decision: PermissionDecision = { allow: true, auto: true };
  return answeredWith(tx, row, item, { decision }, null, now);
}

// ---- answering ----

/** The input with this id the session has: one of the user's, or an answer that went as a message. */
function hasInput(tx: Tx, sessionId: string, inputId: string): boolean {
  return (
    tx
      .select({ id: asItems.id })
      .from(asItems)
      .where(and(eq(asItems.sessionId, sessionId), eq(asItems.inputUuid, inputId)))
      .get() !== undefined
  );
}

/** Waits for an answer: pending, and not a detached permission (its tool call went away with the process). */
function answerable(data: RequestData): boolean {
  return data.state === 'pending' && !(data.request.kind === 'permission' && data.detached);
}

/**
 * The user's answer (I9): the caller's transaction only writes; the lane hands it over. The request no longer
 * waits: nothing is done, its item says what became of it. An answer or input about it whose fate is open:
 * refused (request_delivery_unresolved), as the server's old module did. The process holds it and there is a
 * native reply: that goes (the lane); otherwise the message goes as an input, bringing an ended session back.
 * Returns the answer's id; the same id again changes nothing.
 */
export function answer(ctx: Ctx, tx: Tx, sessionId: string, requestId: string, reply: RequestReply): string {
  const row = sessionRow(tx, sessionId);
  if (!row) throw new SessionsError('not_found', `no session ${sessionId}`);
  const lane = laneOf(ctx, sessionId);
  const item = requestItem(findRequest(tx, sessionId, requestId));
  // The lane's intent counts only when the item says it is on its way: a rolled back transaction left it behind.
  const onItsWay = item?.data.answerDelivery === 'pending' && lane.answers.get(requestId)?.inputId === reply.inputId;
  if (hasInput(tx, sessionId, reply.inputId) || onItsWay) return reply.inputId;
  if (!item || !answerable(item.data)) return reply.inputId;
  requireNoCompetingInput(tx, sessionId, item.data);
  const now = iso(ctx.host.now());
  const submission = reply.submission as unknown as Submission | Review;
  const native = row.status === 'running' && !item.data.detached && reply.native !== null;
  // A permission is decided only by its process: never as a message (review rl-p6-rev1 B2), nor one without words.
  if ((item.data.request.kind === 'permission' || reply.message === null) && !native) return reply.inputId;
  if (native) {
    const { cancelInputId: _cancel, answerError: _error, ...data } = item.data;
    updateItem(
      tx,
      item,
      { data: { ...data, submission, answerDelivery: 'pending', answerInputId: reply.inputId } },
      now,
    );
    // An Issue's session: its user's answer ends the wait for the usage limit, as an input does (input.ts; the old module's endWait).
    if (statusItems(row) && row.usage?.phase === 'waiting') updateSession(tx, sessionId, { usage: null }, now);
    // Checked against the item when the lane looks: a rolled back transaction leaves the item as it was.
    lane.answers.set(requestId, { ...reply, cancel: false, sent: false });
    ctx.soon(sessionId, { updated: [item.id] });
    return reply.inputId;
  }
  asMessage(ctx, tx, row, item, reply, now);
  return reply.inputId;
}

/** A cancellation never becomes a message or starts a process. */
export function cancelRequest(
  ctx: Ctx,
  tx: Tx,
  sessionId: string,
  requestId: string,
  { inputId, native }: Pick<RequestReply, 'inputId' | 'native'>,
): string {
  const row = sessionRow(tx, sessionId);
  if (!row) throw new SessionsError('not_found', `no session ${sessionId}`);
  const item = requestItem(findRequest(tx, sessionId, requestId));
  if (
    !asks(row) ||
    !item ||
    item.data.state !== 'pending' ||
    item.data.request.kind !== 'question' ||
    item.data.cancelInputId === inputId
  )
    return inputId;
  requireNoCompetingInput(tx, sessionId, item.data);
  const now = iso(ctx.host.now());
  if (row.status !== 'running' || item.data.detached || !item.data.request.native) {
    ctx.soon(sessionId, { updated: cancelled(tx, row, item, null, now) });
    return inputId;
  }
  if (!native) throw new SessionsError('invalid_command', 'a live question needs a native cancellation');
  const { answerError: _error, answerInputId: _answer, ...data } = item.data;
  updateItem(tx, item, { data: { ...data, answerDelivery: 'pending', cancelInputId: inputId } }, now);
  laneOf(ctx, sessionId).answers.set(requestId, {
    inputId,
    native,
    message: null,
    submission: {},
    sent: false,
    cancel: true,
  });
  ctx.soon(sessionId, { updated: [item.id] });
  return inputId;
}

function cancelled(tx: Tx, row: SessionRow, item: RequestItem, input: string | null, now: string): number[] {
  const {
    answerDelivery: _delivery,
    answerInputId: _answer,
    cancelInputId: _cancel,
    answerError: _error,
    ...data
  } = item.data;
  updateItem(tx, item, { data: { ...data, ...(input === null ? { detached: true } : {}), state: 'cancelled', closedReason: 'user' } }, now);
  close(tx, row, data, 'cancelled', 'user', input, now);
  const call = item.toolUseId === null ? undefined : settleAnsweredToolCall(tx, row.id, item.toolUseId, now);
  return call ? [item.id, call] : [item.id];
}

/** The answer goes as an input; the request follows it (deliveryChanged). A message that interrupts first ends the turn there is. */
function asMessage(ctx: Ctx, tx: Tx, row: SessionRow, item: RequestItem, reply: RequestReply, now: string): void {
  const message = reply.message!;
  const interrupted = message.interrupt && row.status === 'running' && interrupt(ctx, tx, row.id) === 'turn';
  // The message waits for its own interrupt's result (lane.ts heldForInterrupt): refused, it does not go (决定 28 D5).
  // Kept on the input, so that neither the turn's end, a later interrupt nor a restart lets it go early (rl-p6-rev8 B4).
  send(ctx, tx, row.id, message.text, {
    origin: message.origin,
    inputId: reply.inputId,
    answerRequestId: item.data.requestId,
    ...(interrupted ? { afterInterrupt: sessionRow(tx, row.id)!.interruptSeq } : {}),
  });
  const current = requestItem(findRequest(tx, row.id, item.data.requestId))!;
  const { cancelInputId: _cancel, answerError: _error, ...data } = current.data;
  updateItem(
    tx,
    current,
    {
      data: {
        ...data,
        submission: reply.submission as unknown as Submission | Review,
        answerDelivery: 'pending',
        answerInputId: reply.inputId,
      },
    },
    now,
  );
}

/**
 * Rechecked right before an answer is taken (the server's continuation.ts requireNoCompetingInput): its own answer
 * still on its way or unknown, an answer to it that went as a message and is still on its way or unknown, or an
 * input whose continuation names it.
 */
export function requireNoCompetingInput(tx: Tx, sessionId: string, request: RequestData): void {
  const open = tx
    .select({ data: asItems.data, origin: asItems.origin })
    .from(asItems)
    .where(
      and(
        eq(asItems.sessionId, sessionId),
        eq(asItems.kind, 'user_message'),
        sql`${asItems.delivery} IN ('queued', 'sending', 'unknown')`,
      ),
    )
    .all();
  if (
    request.answerDelivery === 'pending' ||
    request.answerDelivery === 'unknown' ||
    open.some(
      ({ data, origin }) =>
        data.kind === 'user_message' &&
        // The input's origin is its column here (the item's data has none).
        ((origin === 'question_answer' &&
          (data.answerRequestId === request.requestId || data.answerRequestId === undefined)) ||
          (isExpiredByContinuation(request) && data.continuation?.requestIds.includes(request.requestId))),
    )
  )
    throw new RequestDeliveryUnresolved(
      'an input is being sent or its delivery is unknown: an earlier answer cannot be handed in again',
    );
}

/**
 * The answer reached the Agent (its native reply succeeded, its message was delivered): answered, with what the
 * user handed in (a question's answer, a permission's decision), and its tool call settles.
 */
function answeredWith(
  tx: Tx,
  row: SessionRow,
  item: RequestItem,
  changes: { answer?: Submission; decision?: PermissionDecision },
  input: string | null,
  now: string,
): number[] {
  const {
    submission: _submission,
    answerDelivery: _delivery,
    answerInputId: _answer,
    answerError: _error,
    ...before
  } = item.data;
  updateItem(tx, item, { data: { ...before, state: 'answered', ...changes } }, now);
  const call = item.toolUseId === null ? undefined : settleAnsweredToolCall(tx, row.id, item.toolUseId, now);
  close(tx, row, item.data, 'answered', 'answered', input, now);
  return [item.id, ...(call ? [call] : [])];
}

/** What the user handed in, as the answered item keeps it: a question's answer, a permission's decision. */
function answerOf(data: RequestData): { answer?: Submission; decision?: PermissionDecision } {
  if (!data.submission) return {};
  if (data.request.kind === 'question') return { answer: data.submission as Submission };
  if (data.request.kind === 'permission') return { decision: data.submission as unknown as PermissionDecision };
  return {};
}

/** A call whose request was answered and whose result is an error is done: claude got the answer it waited for. */
function settleAnsweredToolCall(tx: Tx, sessionId: string, toolUseId: string, now: string): number | undefined {
  const request = tx
    .select()
    .from(asItems)
    .where(and(eq(asItems.sessionId, sessionId), eq(asItems.kind, 'request'), eq(asItems.toolUseId, toolUseId)))
    .get();
  if (
    request?.data.kind !== 'request' ||
    !(request.data.state === 'answered' || (request.data.state === 'cancelled' && request.data.closedReason === 'user'))
  )
    return undefined;
  const call = findToolCall(tx, sessionId, toolUseId);
  if (call?.data.kind !== 'tool_call' || call.data.state !== 'error') return undefined;
  updateItem(tx, call, { data: { ...call.data, state: 'done' } }, now);
  return call.id;
}

/**
 * An input changed its delivery (context.ts setDelivery). An answer that went as a message: the request follows
 * it, answered once it is delivered. A delivered input of a session that asks is told (input_delivered).
 */
export function deliveryChanged(tx: Tx, item: ItemRow, delivery: Delivery, now: string): void {
  if (item.data.kind !== 'user_message' || item.delivery === delivery) return;
  const row = sessionRow(tx, item.sessionId);
  if (!row) return;
  const requestId = item.data.answerRequestId;
  const request = requestId === undefined ? undefined : requestItem(findRequest(tx, row.id, requestId));
  if (request?.data.state === 'pending') {
    if (delivery === 'delivered') answeredWith(tx, row, request, answerOf(request.data), inputIdOf(item), now);
    else {
      const answerDelivery = delivery === 'failed' || delivery === 'unknown' ? delivery : 'pending';
      if (request.data.answerDelivery !== answerDelivery)
        updateItem(tx, request, { data: { ...request.data, answerDelivery } }, now);
    }
  }
  if (delivery === 'delivered' && asks(row))
    writeEvent(tx, row, 'input_delivered', `delivered:${inputIdOf(item)}`, { at: now, input: inputIdOf(item) }, now);
}

// ---- what a native message says of the requests (ingest) ----

/**
 * The Agent withdrew a request (session.request_cancelled). In a session that asks: a plan is the issue's, it waits
 * for the user still, detached; so does a request an answer is on its way to (its interrupt made the Agent drop
 * it, the answer goes as a message); an idle release's stop leaves what it cancels waiting, detached. Otherwise
 * it is cancelled.
 */
export function cancelledByAgent(
  tx: Tx,
  row: SessionRow,
  requestId: string,
  reason: string | undefined,
  now: string,
): number[] {
  const item = requestItem(findRequest(tx, row.id, requestId));
  // A request that has been answered stays answered.
  if (item?.data.state !== 'pending') return [];
  const data = item.data;
  if (asks(row)) {
    const answering = data.answerDelivery === 'pending' || data.answerDelivery === 'unknown';
    const released = reason === 'stopped' && row.release?.runSeq === row.runSeq;
    if (data.cancelInputId && answering) {
      // A live driver removes the callback before announcing interruption or withdrawal.
      // The user's deny lost that race. Only process teardown makes this a local cancellation.
      if (reason === 'interrupted' || reason === 'withdrawn') return agentWithdrawal(tx, row, item, now);
      return cancelled(tx, row, item, null, now);
    }
    if (data.request.kind === 'plan' || answering || released) return detach(tx, item, now);
  }
  return agentWithdrawal(tx, row, item, now);
}

function agentWithdrawal(tx: Tx, row: SessionRow, item: RequestItem, now: string): number[] {
  const { cancelInputId, answerDelivery: _delivery, ...rest } = item.data;
  const data = cancelInputId ? rest : item.data;
  updateItem(tx, item, { data: { ...data, state: 'cancelled' } }, now);
  close(tx, row, data, 'cancelled', 'agent', null, now);
  return [item.id];
}

function detach(tx: Tx, item: RequestItem, now: string): number[] {
  if (item.data.detached) return [];
  updateItem(tx, item, { data: { ...item.data, detached: true } }, now);
  return [item.id];
}

/**
 * The result of a call a request still waits on: claude got an answer this device has no record of (the server's
 * old recordUnseenAnswer). The request is answered, what the answer was not known. Left alone: a detached one
 * (the result is what the end left behind), one the device answers itself, and one whose native answer is on its
 * way (its own result writes it down). Then the call settles.
 */
export function toolResultSeen(ctx: Ctx, tx: Tx, row: SessionRow, toolUseId: string, now: string): number[] {
  if (!asks(row)) return [];
  const item = requestItem(
    tx
      .select()
      .from(asItems)
      .where(and(eq(asItems.sessionId, row.id), eq(asItems.kind, 'request'), eq(asItems.toolUseId, toolUseId)))
      .get(),
  );
  const changed: number[] = [];
  const data = item?.data;
  if (
    item &&
    data?.state === 'pending' &&
    !data.detached &&
    !row.pendingDeclines.includes(data.requestId) &&
    !(data.answerDelivery === 'pending' && laneOf(ctx, row.id).answers.has(data.requestId))
  ) {
    // The tool result resolves a lost runner acknowledgement, whichever arrived first.
    if (data.cancelInputId && data.answerDelivery === 'unknown') return cancelled(tx, row, item, data.cancelInputId, now);
    const { answerDelivery: _delivery, answerInputId: _answer, answerError: _error, ...rest } = data;
    updateItem(tx, item, { data: { ...rest, state: 'answered' } }, now);
    close(tx, row, data, 'answered', 'answered', null, now);
    changed.push(item.id);
  }
  const call = settleAnsweredToolCall(tx, row.id, toolUseId, now);
  return call ? [...changed, call] : changed;
}

/**
 * The process is gone (end.ts endSession). In a session that asks: stopped by its user, the questions and
 * permissions are cancelled, a plan its process waited on waits still, detached (the server's withdrawPending);
 * lost with its device, halted or released, everything waiting waits on, detached (detachPendingRequests);
 * otherwise (it exited, failed) only the plans (detachPendingPlans).
 */
export function requestsAtEnd(tx: Tx, row: SessionRow, how: 'stopped' | 'away' | 'exited', now: string): number[] {
  if (!asks(row)) return [];
  const changed: number[] = [];
  for (const item of pendingRequests(tx, row.id)) {
    const data = item.data;
    const nativePlan = data.request.kind === 'plan' && data.request.native;
    if (data.cancelInputId && (data.answerDelivery === 'pending' || data.answerDelivery === 'unknown'))
      changed.push(...cancelled(tx, row, item, null, now));
    else if (how === 'stopped') changed.push(...withdraw(tx, row, item, now));
    else if (how === 'away' || nativePlan) changed.push(...detach(tx, item, now));
  }
  return changed;
}

/** Its user stopped the session: the request nobody can answer any more is cancelled; a plan stays, detached when a process waited on it. */
export function withdraw(tx: Tx, row: SessionRow, item: RequestItem, now: string): number[] {
  const data = item.data;
  if (data.request.kind !== 'plan') {
    updateItem(tx, item, { data: { ...data, state: 'cancelled' } }, now);
    close(tx, row, data, 'cancelled', 'ended', null, now);
    return [item.id];
  }
  if (!data.request.native) return [];
  return detach(tx, item, now);
}

// ---- the lane: native answers ----

/**
 * The native answers of the session's lane. One whose request no longer waits for it (answered meanwhile, the
 * caller's transaction rolled back) is dropped. One whose process no longer holds the request (detached, the
 * session ended) goes as its message. Otherwise it goes to the runner once the device can take it.
 */
export function pumpAnswers(ctx: Ctx, row: SessionRow): void {
  const lane = laneOf(ctx, row.id);
  for (const [requestId, intent] of [...lane.answers]) {
    if (intent.sent) continue;
    const item = requestItem(findRequest(ctx.host.db, row.id, requestId));
    if (
      item?.data.state !== 'pending' ||
      item.data.answerDelivery !== 'pending' ||
      hasInput(ctx.host.db, row.id, intent.inputId)
    ) {
      lane.answers.delete(requestId);
      continue;
    }
    // Its user is stopping the session: nothing more goes to its process; once stopped, the answer failed.
    if (row.stopRequested && row.status !== 'ended') continue;
    // An idle release is under way, as for inputs (lane.ts) the answer waits for its outcome: ended, the request is
    // detached and the answer goes as its message; the stop given up on, the release is withdrawn and it goes natively.
    if (row.status === 'running' && row.release?.runSeq === row.runSeq) continue;
    if (
      row.endReason === 'stopped' ||
      (item.data.request.kind === 'permission' && (item.data.detached || row.status !== 'running'))
    ) {
      lane.answers.delete(requestId);
      answerFailed(ctx, row.id, requestId);
      continue;
    }
    if (item.data.detached || row.status !== 'running') {
      lane.answers.delete(requestId);
      if (intent.cancel) {
        const now = iso(ctx.host.now());
        const updated = ctx.host.db.transaction((tx) => cancelled(tx, row, item, null, now));
        ctx.afterWrite(row.id, { updated });
      } else instead(ctx, row.id, requestId, intent);
      continue;
    }
    if (!reachable(ctx, row)) continue;
    intent.sent = true;
    afterAnswer(
      ctx,
      ctx.host.runner
        .answer(row.deviceId, row.id, requestId, intent.native!)
        .then((result) => nativeResult(ctx, lane, row.id, requestId, intent, result)),
    );
  }
}

/** A native answer that can no longer go, nor its message (a permission's process is gone; the session was stopped). */
function answerFailed(ctx: Ctx, sessionId: string, requestId: string): void {
  const now = iso(ctx.host.now());
  const updated = ctx.host.db.transaction((tx) => {
    const item = requestItem(findRequest(tx, sessionId, requestId));
    if (item?.data.state !== 'pending' || item.data.answerDelivery !== 'pending') return [];
    updateItem(tx, item, { data: { ...item.data, answerDelivery: 'failed' } }, now);
    return [item.id];
  });
  ctx.afterWrite(sessionId, { updated });
}

/** The message of an answer whose native reply cannot go, in place of it. */
function instead(ctx: Ctx, sessionId: string, requestId: string, intent: NativeAnswer): void {
  const now = iso(ctx.host.now());
  const wrote = ctx.host.db.transaction((tx) => {
    const row = sessionRow(tx, sessionId);
    const item = requestItem(findRequest(tx, sessionId, requestId));
    if (
      !row ||
      item?.data.state !== 'pending' ||
      item.data.answerDelivery !== 'pending' ||
      hasInput(tx, sessionId, intent.inputId)
    )
      return false;
    if (row.dead || intent.message === null) {
      updateItem(tx, item, { data: { ...item.data, answerDelivery: 'failed' } }, now);
      return true;
    }
    asMessage(ctx, tx, row, item, intent, now);
    return true;
  });
  if (wrote) ctx.afterWrite(sessionId);
}

/**
 * The native reply's result (I9 step 3). Answered: written down. The process no longer has the request: a
 * permission is cancelled, anything else goes as its message (step 4). Refused before it went out: it goes again.
 * No answer: unknown, unless the call already has its result (then it got there). Any other error: failed, the
 * user may answer again.
 */
function nativeResult(
  ctx: Ctx,
  lane: Lane,
  sessionId: string,
  requestId: string,
  intent: NativeAnswer,
  result: RunnerResult,
): void {
  if (ctx.closed) return;
  if (!result.ok && BEFORE_WRITE.has(result.error.code)) {
    intent.sent = false;
    return;
  }
  lane.answers.delete(requestId);
  const gone = !result.ok && (result.error.code === 'request_not_found' || result.error.code === 'session_not_found');
  const now = iso(ctx.host.now());
  if (gone && !intent.cancel) {
    const item = requestItem(findRequest(ctx.host.db, sessionId, requestId));
    if (item?.data.request.kind !== 'permission') return instead(ctx, sessionId, requestId, intent);
  }
  const updated = ctx.host.db.transaction((tx) => {
    const row = sessionRow(tx, sessionId);
    const item = requestItem(findRequest(tx, sessionId, requestId));
    if (!row || item?.data.state !== 'pending') return [];
    if (intent.cancel) {
      if (item.data.cancelInputId !== intent.inputId) return [];
      if (item.data.detached || row.status !== 'running') return cancelled(tx, row, item, null, now);
      if (!result.ok && result.error.code === 'request_not_found') return agentWithdrawal(tx, row, item, now);
      if (gone) return cancelled(tx, row, item, null, now);
    }
    if (result.ok) {
      // Its user's input reached the Agent: the background tasks stopped before are no longer news (tasks.ts).
      if (row.backgroundStop !== null) updateSession(tx, sessionId, { backgroundStop: null }, now);
      return intent.cancel
        ? cancelled(tx, row, item, intent.inputId, now)
        : answeredWith(tx, row, item, answerOf(item.data), intent.inputId, now);
    }
    if (gone) {
      updateItem(tx, item, { data: { ...item.data, state: 'cancelled' } }, now);
      return [item.id];
    }
    if (NO_ANSWER.has(result.error.code)) {
      const call = item.toolUseId === null ? undefined : findToolCall(tx, sessionId, item.toolUseId);
      // A turn ending also marks calls unfinished. Only a real result confirms the deny.
      if (intent.cancel && call?.detail?.result) return cancelled(tx, row, item, intent.inputId, now);
      if (!intent.cancel && call?.data.kind === 'tool_call' && call.data.state !== 'running')
        return answeredWith(tx, row, item, answerOf(item.data), intent.inputId, now);
    }
    const answerDelivery = NO_ANSWER.has(result.error.code) ? 'unknown' : 'failed';
    const answerError = { code: result.error.code, message: result.error.message };
    updateItem(
      tx,
      item,
      { data: { ...item.data, answerDelivery, ...(answerDelivery === 'failed' ? { answerError } : {}) } },
      now,
    );
    return [item.id];
  });
  // Answered, the session is at work again (the server's resetIdleSince; review rl-p6-rev1 S1).
  ctx.host.db.transaction((tx) => refreshBusy(ctx, tx, sessionId, now, 'turn_end'));
  ctx.afterWrite(sessionId, { updated });
}

/**
 * After the device restarted (reconcile.ts recoverAfterRestart): a native answer that was on its way has no lane
 * any more; whether it got there is not known (the server's old recoverQuestionDeliveries).
 */
export function unknownAnswersAfterRestart(tx: Tx, now: string): string[] {
  const rows = tx
    .select()
    .from(asItems)
    .where(
      and(
        sql`${asItems.kind} = 'request'`,
        sql`json_extract(${asItems.data}, '$.state') = 'pending'`,
        sql`json_extract(${asItems.data}, '$.answerDelivery') = 'pending'`,
      ),
    )
    .all();
  const touched: string[] = [];
  for (const row of rows) {
    const item = requestItem(row)!;
    if (item.data.cancelInputId) {
      const session = sessionRow(tx, item.sessionId);
      if (session) {
        cancelled(tx, session, item, null, now);
        touched.push(item.sessionId);
      }
      continue;
    }
    // One that goes as a message follows its input (one still queued; one being sent became unknown just before,
    // and the request with it). An earlier message that failed does not count (review rl-p6-rev1 S2).
    const message = tx
      .select({ id: asItems.id })
      .from(asItems)
      .where(
        and(
          eq(asItems.sessionId, item.sessionId),
          eq(asItems.kind, 'user_message'),
          eq(asItems.delivery, 'queued'),
          sql`json_extract(${asItems.data}, '$.answerRequestId') = ${item.data.requestId}`,
        ),
      )
      .get();
    if (message) continue;
    updateItem(tx, item, { data: { ...item.data, answerDelivery: 'unknown' } }, now);
    touched.push(item.sessionId);
  }
  return touched;
}

/**
 * A later input went on past detached permissions (I29, continuation.ts): each is cancelled, closed as continued,
 * with the input that did it. working: the session is at work again (a resumed session's input counts before it
 * is delivered). Only a session that asks.
 */
export function expireContinued(tx: Tx, row: SessionRow, now: string, working = false): number[] {
  if (!asks(row)) return [];
  return continuedPermissions(tx, row.id, working).map(({ question, by }) => {
    const data = question.data as RequestData;
    updateItem(tx, question, { data: { ...data, state: 'cancelled', closedReason: 'continued' } }, now);
    close(tx, row, data, 'cancelled', 'continued', by.inputUuid, now);
    return question.id;
  });
}

/** After the device restarted: what the history shows was gone past, as the server's read once repaired. */
export function continuedAfterRestart(tx: Tx, now: string): string[] {
  const waiting = tx
    .select({ sessionId: asItems.sessionId, data: asItems.data })
    .from(asItems)
    .where(
      and(
        sql`${asItems.kind} = 'request'`,
        sql`json_extract(${asItems.data}, '$.state') = 'pending'`,
        sql`json_extract(${asItems.data}, '$.detached') = 1`,
      ),
    )
    .all();
  const ids = [
    ...new Set(waiting.filter(({ data }) => isExpiredByContinuation(data)).map(({ sessionId }) => sessionId)),
  ];
  return ids.filter((id) => {
    const row = sessionRow(tx, id);
    return row !== undefined && expireContinued(tx, row, now).length > 0;
  });
}

/**
 * Codex in plan mode (the server's domain/sessions/agent-plans.ts, as it was): the plan it wrote in a turn becomes a
 * plan request, not native (nobody's process waits on it), once that turn completed. Its candidates are in
 * as_events; only this turn's are looked at, so a restart between the plan and the turn's end needs nothing kept.
 * Neither a new turn nor the end cancels it.
 */
export function agentPlans(
  ctx: Ctx,
  tx: Tx,
  row: SessionRow,
  event: { seq: number },
  view: DerivedView,
  context: ViewContext,
): void {
  if (!row.launch.planMode || !view.completedTurn?.successful) return;
  for (const before of eventsBefore(tx, row.id, event.seq)) {
    if (before.problem) continue;
    if (before.name === 'session.started' || before.name === 'session.ended') break;
    const previous = ctx.views[row.agent].deriveView(
      {
        kind: 'event',
        name: before.name,
        sessionId: row.id,
        seq: before.seq,
        ts: before.at,
        payload: before.payload,
      } as never,
      context,
    );
    if (previous.completedTurn) break;
    const candidate = previous.planCandidate;
    if (candidate?.turnId === view.completedTurn.id) {
      const requestId = `plan_${event.seq}_${candidate.id}`;
      view.items.push({
        requestId,
        data: {
          kind: 'request',
          requestId,
          toolName: 'Plan',
          input: {},
          state: 'pending',
          request: { kind: 'plan', native: false, plan: { plan: candidate.text } },
        },
      });
      break;
    }
    if (previous.turnActive === true) break;
  }
}

/** Keyset pagination on (session, seq), stopping at the boundary. */
function* eventsBefore(tx: Tx, sessionId: string, before: number) {
  const pageSize = 64;
  while (true) {
    const rows = tx
      .select()
      .from(asEvents)
      .where(and(eq(asEvents.sessionId, sessionId), lt(asEvents.seq, before)))
      .orderBy(desc(asEvents.seq))
      .limit(pageSize)
      .all();
    yield* rows;
    if (rows.length < pageSize) return;
    before = rows[rows.length - 1]!.seq;
  }
}

/** A plan request that is not native came in (Codex's, agentPlans): it waits for the user, told with a request event. */
export function plansArrived(tx: Tx, row: SessionRow, view: DerivedView, turn: number, now: string): void {
  for (const entry of view.items) {
    if (entry.data.kind !== 'request' || entry.data.request.kind !== 'plan' || entry.data.request.native) continue;
    const item = requestItem(findRequest(tx, row.id, entry.data.requestId));
    if (item) announce(tx, row, item, turn, now);
  }
}

/**
 * A request the session's user adds to its timeline (the Reporter's plan; never native). Told with a request event,
 * which carries the item's number. The same request id again changes nothing.
 */
export function addRequest(
  ctx: Ctx,
  tx: Tx,
  sessionId: string,
  added: { requestId: string; request: RequestData['request'] },
): void {
  const row = sessionRow(tx, sessionId);
  if (!row) throw new SessionsError('not_found', `no session ${sessionId}`);
  if (findRequest(tx, sessionId, added.requestId)) return;
  if (row.dead) throw new SessionsError('session_dead', `session ${sessionId} cannot be brought back`);
  const now = iso(ctx.host.now());
  // As an event's item: the turn under way, or the next one.
  const turn = row.turnCount + 1;
  const data: RequestData = {
    kind: 'request',
    requestId: added.requestId,
    toolName: 'Plan',
    input: {},
    state: 'pending',
    request: { ...added.request, native: false } as RequestData['request'],
  };
  const item = insertItem(tx, { sessionId, seq: null, requestId: added.requestId, data, turn }, now);
  announce(tx, row, { ...item, data }, turn, now);
  ctx.soon(sessionId, { created: [item.id] });
}
