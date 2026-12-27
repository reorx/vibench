import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { EventEnvelope, SessionEndReason, SessionEvent } from './runner.ts';
import { attribute, markTaken } from './attribution.ts';
import { refreshBusy } from './busy.ts';
import { mergeContextUsage } from './context-usage.ts';
import { type Ctx, type GitJob, later, sessionRow, statusItems, updateSession } from './context.ts';
import { compactionProcessEnded, compactionTurnEnded, recordCompaction } from './compaction.ts';
import { endReasonOf, endSession, failStart, releasedItem } from './end.ts';
import { endSnapshot } from './busy.ts';
import type { CredentialBalanceChange, Tx } from './host.ts';
import type { DerivedView, ItemData, ViewContext } from './items.ts';
import { writeEvent } from './outbox.ts';
import { limitHit } from './quota.ts';
import { agentPlans, cancelledByAgent, expireContinued, plansArrived, requestArrived, toolResultSeen } from './requests.ts';
import { recoveryFailed } from './recovery.ts';
import { asEvents, asItems, type ItemRow, type SessionRow } from './schema.ts';
import { finishToolCalls, findRequest, findToolCall, insertItem, toContextUsageView, updateItem } from './store.ts';
import { backgroundWait, taskDetails } from './tasks.ts';
import { storedEvent } from './stored-event.ts';
import { clearOffline } from './wait.ts';
import type { SettleCause } from './types.ts';

// One event of the Dispatcher's into the database, in one transaction (kb/plans/coordinator/sessions-package.md
// 「入库」): the raw event, its items, the session row, the events for the package's users, the quota
// for the host. Then the gateway acknowledges the returned seq.

export interface Ingested {
  ack: number;
  stored: boolean;
  session?: SessionRow;
  created: number[];
  updated: number[];
  git: GitJob[];
  /** The process is there and the session is over: stop it. */
  kill: boolean;
  /** The process is gone: nothing to stop. */
  gone: boolean;
  credentialBalance?: CredentialBalanceChange;
}

/** Items that are no output of the agent's: they leave last_output_at alone. */
const NOT_OUTPUT = new Set(['session_started', 'session_ended', 'turn_end', 'user_message', 'unrenderable_event']);

export function ingestEvent(ctx: Ctx, tx: Tx, deviceId: string, event: SessionEvent, now: string): Ingested {
  const out: Ingested = { ack: event.seq, stored: false, created: [], updated: [], git: [], kill: false, gone: false };
  const row = sessionRow(tx, event.sessionId);
  // Acknowledged although not stored: otherwise the Dispatcher would keep and resend it forever.
  if (!row || row.deviceId !== deviceId) return out;
  if (event.seq <= row.lastSeq) return { ...out, ack: row.lastSeq };
  // Local metadata advances the runner cursor only. It is neither output nor a turn transition.
  if (event.name === 'session.context_start') {
    tx.insert(asEvents)
      .values({ sessionId: row.id, seq: event.seq, name: event.name, payload: event.payload, at: event.ts })
      .run();
    out.stored = true;
    out.session = updateSession(tx, row.id, { lastSeq: event.seq }, now);
    return out;
  }
  const observations = ctx.views[row.agent].readQuota?.(event) ?? [];
  if (row.provider !== 'api' && observations.length) ctx.host.recordQuota(tx, deviceId, row.agent, { sessionId: event.sessionId, seq: event.seq, ts: event.ts }, observations);
  const turn = row.turnCount + 1;
  const context: ViewContext = {
    mcpServers: row.launch.mcpServers,
    agentSessionId: row.agentSessionId,
    // An Issue's session stopped in a turn: the turn counts as interrupted, as the old module's stops count it
    // (stopToTakeOver). The Coordinator's (no statusItems) are left as they were.
    interruptPending: row.interruptTurn === turn || (row.stopRequested && statusItems(row)),
    compacting: row.compacting !== null,
    resumed: row.startedAt !== null,
    provider: row.provider,
    authSource: row.authSource,
  };
  const view = ctx.views[row.agent].deriveView(event, context);
  const { payload, turnId } = storedEvent(row.agent, event.payload);
  if (turnId) {
    // Seek backwards from the latest seq. The first match is the previous cumulative diff;
    // any older duplicates from before the upgrade are handled by the background rewrite.
    const previous = tx
      .select({ seq: asEvents.seq })
      .from(asEvents)
      .where(
        and(
          eq(asEvents.sessionId, row.id),
          eq(asEvents.name, 'session.message'),
          isNull(asEvents.problem),
          sql`json_extract(${asEvents.payload}, '$.message.method') = 'turn/diff/updated'`,
          sql`json_extract(${asEvents.payload}, '$.message.params.turnId') = ${turnId}`,
          sql`json_type(${asEvents.payload}, '$.message.params.diff') = 'text'`,
        ),
      )
      .orderBy(desc(asEvents.seq))
      .limit(1)
      .get();
    if (previous)
      tx.delete(asEvents)
        .where(and(eq(asEvents.sessionId, row.id), eq(asEvents.seq, previous.seq)))
        .run();
  }
  tx.insert(asEvents).values({ sessionId: row.id, seq: event.seq, name: event.name, payload, at: event.ts }).run();
  out.stored = true;
  const reader = ctx.readers[row.agent];
  const ids = reader.inputIds(event);
  out.updated.push(...markTaken(tx, row.id, ids.mentioned, now));
  if (ids.inHistory.length) {
    tx.update(asItems)
      .set({ inHistoryAt: now })
      .where(and(eq(asItems.sessionId, row.id), inArray(asItems.inputUuid, ids.inHistory), isNull(asItems.inHistoryAt)))
      .run();
  }

  // A session that is over (its start failed, it was stopped) still gets its late events stored and shown.
  if (row.status === 'ended') {
    writeItems(ctx, tx, row, event, view, turn, now, out, event.name === 'session.ended');
    if (event.name === 'session.started') out.kill = true;
    if (event.name === 'session.ended') out.gone = true;
    out.session = updateSession(tx, row.id, { lastSeq: event.seq }, now);
    return out;
  }

  const turnEnd = view.items.find((item) => item.data.kind === 'turn_end')?.data;
  // A compaction that completes after its user interrupted it was interrupted (the old module's ingest.ts).
  if (turnEnd?.kind === 'turn_end' && row.compacting && row.interruptTurn === turn && turnEnd.outcome === 'completed')
    turnEnd.outcome = 'interrupted';
  if (event.name === 'session.ended' && row.status === 'running' && statusItems(row))
    pausedEnd(tx, row, event.payload.reason, view, now);
  if (row.provider === 'api' && row.claudeCredentialUserId && row.claudeCredentialVersion) {
    const low = view.billingError && (row.authSource === 'apiKeyHelper' || row.authSource === null);
    // A compaction's turn says nothing of the balance (the old module's ingest.ts; review rl-p6-rev2 S4).
    const healthy =
      row.authSource === 'apiKeyHelper' &&
      !row.compacting &&
      turnEnd?.kind === 'turn_end' &&
      turnEnd.outcome === 'completed';
    if (low || healthy)
      out.credentialBalance = {
        userId: row.claudeCredentialUserId,
        version: row.claudeCredentialVersion,
        at: now,
        low: Boolean(low),
      };
  }
  // session.ended leaves the turn and the tasks as they were: the end's snapshot takes them, then clears them.
  const backgroundAfter = view.backgroundTasks ?? row.backgroundTasks;
  const turnActive = turnEnd ? false : (view.turnActive ?? row.turnActive);
  if (turnEnd?.kind === 'turn_end') {
    if (turnEnd.outcome === 'usage_limit') {
      const observed = row.rateLimit?.status === 'rejected' ? row.rateLimit : null;
      turnEnd.limit = { resetsAt: observed?.resetsAt ?? null, window: observed?.window ?? null };
    }
    // As the server's session_items say it: the turn completed while background tasks still ran.
    if (turnEnd.outcome === 'completed' && backgroundAfter > 0) turnEnd.backgroundPending = true;
  }
  agentPlans(ctx, tx, row, event, view, context);
  const lastResult = writeItems(
    ctx,
    tx,
    row,
    event,
    view,
    turn,
    now,
    out,
    event.name === 'session.ended' || view.turnActive === false,
  );
  plansArrived(tx, row, view, turn, now);
  // At work again: a resumed session's input went on past the detached questions before it (I29).
  if (view.turnActive === true) out.updated.push(...expireContinued(tx, row, now, true));

  const piece = reader.reply(event, row.agentSessionId);
  const activity = latestActivity(tx, row.id, turn, view, lastResult);
  const output =
    view.terminalInteraction ||
    view.toolResults.length > 0 ||
    view.items.some((item) => !NOT_OUTPUT.has(item.data.kind));
  const details = event.name === 'session.message' ? taskDetails(tx, row, event.payload.message, event.ts) : undefined;
  const patch: Partial<SessionRow> = {
    lastSeq: event.seq,
    turnActive,
    retrying: turnActive ? retryingAfter(row, view.retry, now) : null,
    backgroundTasks: backgroundAfter,
    ...(details ? { backgroundTaskDetails: details } : {}),
    contextUsage: mergeContextUsage(row.contextUsage, view.contextUsage, event.ts),
    ...(view.authSource !== undefined ? { authSource: view.authSource } : {}),
    ...(view.observedModel !== undefined ? { observedModel: view.observedModel } : {}),
    ...(view.rateLimit ? { rateLimit: view.rateLimit } : {}),
    ...(turnActive && !row.turnActive ? { turnStartedAt: now } : {}),
    ...(output ? { lastOutputAt: now } : {}),
    ...(activity !== undefined && activity !== row.activity ? { activity, activitySince: now } : {}),
    ...(piece && row.agent !== 'claude' && (piece.final || !row.turnReply?.final) ? { turnReply: piece } : {}),
  };
  // An Issue's session at work again: the server's to know (TurnBeganEvent). Its wait for the usage limit is over (the old
  // module's endWait on native working evidence): no continue goes to an Agent that works. A Coordinator's is as it was.
  if (view.turnActive === true && row.usage?.phase === 'waiting' && statusItems(row)) patch.usage = null;
  if (turnActive && !row.turnActive && statusItems(row))
    writeEvent(tx, row, 'turn_began', `turn_began:${row.runSeq}:${row.turnCount + 1}`, { at: now, turn: row.turnCount + 1 }, now);
  const backgroundWaitSince = backgroundWait(
    tx,
    row,
    {
      ended: event.name === 'session.ended',
      pending: turnEnd?.kind === 'turn_end' && turnEnd.backgroundPending === true,
      turnActive,
      tasksBefore: row.backgroundTasks,
      tasksAfter: backgroundAfter,
      listed: view.backgroundTasks !== undefined,
    },
    now,
  );
  if (backgroundWaitSince !== row.backgroundWaitSince) patch.backgroundWaitSince = backgroundWaitSince;
  // claude went on in a session of its own (/clear): where to resume it and its record change, as on the server's sessions.
  if (event.name === 'session.agent_session_changed') {
    patch.agentSessionId = event.payload.agentSessionId;
    patch.transcriptPath = event.payload.transcriptPath ?? null;
  }
  // The device answers it itself (declines it; allows a permission of a session that asks), or it waits for the user (requests.ts).
  if (
    event.name === 'session.request' &&
    !row.pendingDeclines.includes(event.payload.requestId) &&
    requestArrived(tx, row, event.payload.requestId, turn, now, out.updated)
  )
    patch.pendingDeclines = [...row.pendingDeclines, event.payload.requestId];
  if (view.cancelledRequests.length)
    patch.pendingDeclines = (patch.pendingDeclines ?? row.pendingDeclines).filter(
      (id) => !view.cancelledRequests.includes(id),
    );
  let current = updateSession(tx, row.id, patch, now);
  let cause: SettleCause = backgroundAfter < row.backgroundTasks && backgroundAfter === 0 ? 'background' : 'turn_end';

  // Once per run: a second session.started of a running session is stored and shown, and changes nothing.
  if (event.name === 'session.started' && row.status === 'starting') current = started(ctx, tx, current, event, now, out);
  if (turnEnd?.kind === 'turn_end') {
    current = turnEnded(ctx, tx, current, event, turnEnd, piece, now, out);
    cause = 'turn_end';
  }
  if (event.name === 'session.ended') {
    const error = {
      nativeReason: event.payload.reason,
      ...(event.payload.exitCode !== undefined ? { exitCode: event.payload.exitCode } : {}),
      ...(event.payload.error ? { message: event.payload.error.message } : {}),
      ...(event.payload.error?.detail !== undefined ? { detail: event.payload.error.detail } : {}),
    };
    // A stop, a pause or the Dispatcher's own exit it reports before the start answered is that end: the process was
    // there, and a failed answer after it does not make it a failed start (决定 25(b), as the old way kept it; a
    // Dispatcher that is leaving did not fail the start, which goes again once it is back, 决定 26(C)). An Issue's session
    // only (retryStart), and not a recovery's start, which would bring it back again and again (审阅组 7 B1). Any other
    // end of a start is its failure; the answer's error, when it fails after it, is added to it (lane.ts startResult).
    // The end only follows from a failure the answer names: let lane.startResult deliver the actual error.
    if (current.status === 'starting' && !current.stopRequested && closedAfterFailure(current, event.payload)) {
      out.gone = true;
      out.session = current;
      return out;
    }
    const confirmed =
      current.launch.retryStart === true &&
      current.recover === null &&
      (event.payload.reason === 'stopped' || event.payload.reason === 'halted' || event.payload.reason === 'shutdown');
    current =
      current.status === 'starting' && !current.stopRequested && !confirmed
        ? current.recover && current.startKind === 'resume'
          ? recoveryFailed(tx, current, { reason: 'start_failed', retryable: false, error }, now)
          : failStart(tx, current, error, now)
        : endSession(tx, current, { native: event.payload.reason, error }, now);
    // The Dispatcher is going away, said live: nothing more goes to the device before its next hello.
    if (event.payload.reason === 'shutdown' && event.seq > (ctx.helloSeq.get(row.id) ?? 0))
      ctx.shuttingDown.add(deviceId);
    out.gone = true;
  }
  refreshBusy(ctx, tx, row.id, now, cause);
  out.session = sessionRow(tx, row.id);
  return out;
}

/**
 * agy exits cleanly on warmup failure. Pi's driver checks what it opened and closes it when anything is wrong, by
 * signals if it must; when Pi goes by itself, the answer has its words.
 */
function closedAfterFailure(
  { agent, launch }: SessionRow,
  { reason, exitCode }: Extract<SessionEvent, { name: 'session.ended' }>['payload'],
): boolean {
  if (agent === 'pi') return reason === 'exited' || reason === 'failed';
  return agent === 'agy' && launch.systemPrompt !== undefined && reason === 'exited' && exitCode === 0;
}

/** The items of an event, the results of earlier calls and what became of the requests, as the server's applyView. */
function writeItems(
  ctx: Ctx,
  tx: Tx,
  row: SessionRow,
  event: SessionEvent,
  view: DerivedView,
  turn: number,
  now: string,
  out: Ingested,
  finishCalls: boolean,
): ItemRow | undefined {
  // Before the turn_end or session_ended item, so that a call never runs in a finished block.
  if (finishCalls) out.updated.push(...finishToolCalls(tx, row.id, now).map((item) => item.id));
  if (view.startedInfo) {
    const started = tx
      .select()
      .from(asItems)
      .where(and(eq(asItems.sessionId, row.id), eq(asItems.kind, 'session_started')))
      .orderBy(desc(asItems.id))
      .limit(1)
      .get();
    if (started?.data.kind === 'session_started') {
      updateItem(tx, started, { data: { ...started.data, ...view.startedInfo } }, now);
      out.updated.push(started.id);
    }
  }
  const seq = event.seq;
  // As the old module: the compaction's line before the event's items, then a compaction the turn's or the
  // process's end leaves running fails.
  if (view.compaction && statusItems(row)) {
    const changed = recordCompaction(tx, row.id, seq, turn, view.compaction, now);
    out.created.push(...changed.created);
    out.updated.push(...changed.updated);
  }
  const end = view.items.find((item) => item.data.kind === 'turn_end')?.data;
  if (end?.kind === 'turn_end') out.updated.push(...compactionTurnEnded(tx, row, end, now));
  if (event.name === 'session.ended') out.updated.push(...compactionProcessEnded(tx, row, now));
  for (const draft of view.items) {
    const settled = interruptBeforeInput(tx, row, seq, draft.data, turn, now);
    if (settled !== undefined) {
      out.updated.push(settled);
      continue;
    }
    const item = insertItem(tx, { sessionId: row.id, seq, ...draft, turn }, now);
    out.created.push(item.id);
  }
  let lastResult: ItemRow | undefined;
  for (const patch of view.toolResults) {
    const call = findToolCall(tx, row.id, patch.toolUseId);
    if (call?.data.kind !== 'tool_call') continue;
    lastResult = updateItem(
      tx,
      call,
      {
        data: { ...call.data, state: patch.state, summary: patch.summary ?? call.data.summary },
        // Cleared since (step-details.ts): it stays so, a result alone says nothing.
        detail: call.detail?.cleared ? call.detail : { ...call.detail, result: patch.result },
      },
      now,
    );
    out.updated.push(call.id);
    // The result of a call a request waits on: the answer got there (requests.ts).
    out.updated.push(...toolResultSeen(ctx, tx, row, patch.toolUseId, now));
  }
  const reason = event.name === 'session.request_cancelled' ? event.payload.reason : undefined;
  for (const requestId of view.cancelledRequests)
    out.updated.push(...cancelledByAgent(tx, row, requestId, reason, now));
  for (const requestId of view.detachedRequests)
    changeRequest(tx, row.id, requestId, now, out, (data) => (data.detached ? undefined : { ...data, detached: true }));
  return lastResult;
}

/**
 * The interrupt's line becomes the turn's end in place when an input came after it before the native end (the old
 * module's settleInterruptBeforeInput): nothing is invented while waiting, ids and cursors never move. An interrupt
 * with no input after it keeps its line and gets its own end.
 */
function interruptBeforeInput(tx: Tx, row: SessionRow, seq: number, data: ItemData, turn: number, now: string): number | undefined {
  if (row.interruptTurn !== turn || data.kind !== 'turn_end' || data.outcome !== 'interrupted') return undefined;
  const marker = tx
    .select()
    .from(asItems)
    .where(and(eq(asItems.sessionId, row.id), eq(asItems.kind, 'interrupt')))
    .orderBy(desc(asItems.id))
    .limit(1)
    .get();
  if (marker?.data.kind !== 'interrupt' || marker.data.error) return undefined;
  const input = tx
    .select({ id: asItems.id })
    .from(asItems)
    .where(and(eq(asItems.sessionId, row.id), eq(asItems.kind, 'user_message'), gt(asItems.id, marker.id)))
    .limit(1)
    .get();
  if (!input) return undefined;
  updateItem(tx, marker, { kind: data.kind, data, seq, turn }, now);
  return marker.id;
}

/**
 * The end of a running session's process, before its items are written (the old module's ingest.ts): released, the
 * Agent's end becomes the pause the release made (暂停连接, by whom and after how long); gone with its device while not
 * at work, the interruption says it is a pause.
 */
function pausedEnd(tx: Tx, row: SessionRow, native: SessionEndReason, view: DerivedView, now: string): void {
  const reason = endReasonOf(native, row);
  if (reason === 'released' && row.release) {
    const released = releasedItem(row.release);
    view.items = view.items.map((item) => (item.data.kind === 'session_ended' ? { ...item, data: released } : item));
    return;
  }
  if (reason !== 'lost' || row.usage?.phase === 'waiting') return;
  if (endSnapshot(tx, row, reason, now).wasWorking) return;
  for (const item of view.items)
    if (item.data.kind === 'session_interrupted' && item.data.reason === undefined) item.data.reason = 'paused';
}

function changeRequest(
  tx: Tx,
  sessionId: string,
  requestId: string,
  now: string,
  out: Ingested,
  change: (data: Extract<ItemData, { kind: 'request' }>) => ItemData | undefined,
): void {
  const request: ItemRow | undefined = findRequest(tx, sessionId, requestId);
  // A request that has been answered stays answered.
  if (request?.data.kind !== 'request' || request.data.state !== 'pending') return;
  const data = change(request.data);
  if (!data) return;
  updateItem(tx, request, { data }, now);
  out.updated.push(request.id);
}

/** The model's answer ends it. A retry for another cause goes on from the same time: the user waits since then. */
function retryingAfter(row: SessionRow, retry: DerivedView['retry'], now: string): SessionRow['retrying'] {
  if (retry === undefined) return row.retrying;
  return retry && { cause: retry.cause, since: row.retrying?.since ?? now };
}

/** On completion prefer the most recently started tool still running in this turn.
 * A single notification may complete multiple calls in a different order. */
function latestActivity(tx: Tx, id: string, turn: number, view: DerivedView, lastResult?: ItemRow): string | undefined {
  const running = lastResult
    ? tx
        .select({ data: asItems.data })
        .from(asItems)
        .where(
          and(
            eq(asItems.sessionId, id),
            eq(asItems.turn, turn),
            eq(asItems.kind, 'tool_call'),
            sql`json_extract(${asItems.data}, '$.state') = 'running'`,
          ),
        )
        .orderBy(desc(asItems.id))
        .limit(1)
        .get()
    : undefined;
  const call =
    running?.data ??
    view.items.findLast((item) => item.data.kind === 'tool_call')?.data ??
    (lastResult?.turn === turn ? lastResult.data : undefined);
  return call?.kind === 'tool_call' ? `${call.name} ${call.summary}`.trim() : undefined;
}

/**
 * session.started: running; the required MCP servers connected, or the start failed. A recovery's start
 * reports recovered when its end was lost or halted, started otherwise; one whose required MCP servers did
 * not connect is a recovery that can be tried again (the server's MCP service is most likely restarting).
 */
function started(
  ctx: Ctx,
  tx: Tx,
  row: SessionRow,
  event: Extract<SessionEvent, { name: 'session.started' }>,
  now: string,
  out: Ingested,
): SessionRow {
  // It got through: a device wait the Dispatcher's refusal began is over.
  const reached = row.offline ? clearOffline(tx, row, now) : row;
  const current = updateSession(
    tx,
    reached.id,
    {
      status: 'running',
      agentSessionId: event.payload.agentSessionId,
      transcriptPath: event.payload.transcriptPath ?? null,
      // An Issue's session: the time it was first ready, as the old module had it; a resume keeps it, a fresh start has
      // cleared it (I18). A Coordinator's: this run's, as its contract says (review rl-p6-rev8 B2).
      startedAt: statusItems(reached) ? (reached.startedAt ?? now) : now,
      // With no effort asked for, the Agent picks one, and it may pick another at the next start.
      observedEffort: event.payload.effort ?? null,
      lastOutputAt: null,
      activity: null,
      activitySince: null,
      endReason: null,
      error: null,
      endedAt: null,
    },
    now,
  );
  const servers = ctx.readers[row.agent].mcpServers(event);
  const required = (row.launch.mcpServers ?? []).filter((server) => server.required).map((server) => server.name);
  // Codex and agy cannot tell: nothing is checked.
  const missing =
    row.agent === 'claude'
      ? required.filter((name) => servers?.find((server) => server.name === name)?.status !== 'connected')
      : [];
  if (missing.length) {
    out.kill = true;
    const statuses = missing.map(
      (name) => `${name} (${servers?.find((server) => server.name === name)?.status ?? 'absent'})`,
    );
    const error = { code: 'mcp_not_connected', message: `required MCP servers not connected: ${statuses.join(', ')}` };
    if (current.recover)
      return recoveryFailed(tx, current, { reason: 'mcp_not_connected', retryable: true, error }, now);
    return failStart(tx, current, error, now);
  }
  const recover = current.recover;
  if (recover?.report)
    writeEvent(
      tx,
      current,
      'recovered',
      `run:${current.runSeq}`,
      {
        at: now,
        runSeq: current.runSeq,
        endRunSeq: recover.runSeq,
        lostTasks: recover.lostTasks,
        // Brought back to compact (compaction.ts): the server tells this start by it.
        ...(current.compacting ? { compact: true } : {}),
        ...(recover.continued ? { continued: true } : {}),
      },
      now,
    );
  else
    writeEvent(
      tx,
      current,
      'started',
      `run:${current.runSeq}`,
      {
        at: now,
        runSeq: current.runSeq,
        agentSessionId: event.payload.agentSessionId,
        ...(servers ? { mcpServers: servers } : {}),
        ...(current.compacting ? { compact: true } : {}),
      },
      now,
    );
  const settled = updateSession(tx, row.id, { recover: null, recoveryFailed: null }, now);
  if (!settled.observeGit) return settled;
  // Resent: HEAD now is not HEAD at the start. Nothing is asked, the baseline is unknown.
  if (event.seq <= (ctx.helloSeq.get(row.id) ?? 0)) {
    ctx.gitBaseFrom.set(row.id, settled.turnCount + 1);
    return updateSession(tx, row.id, { gitBase: null }, now);
  }
  out.git.push({ kind: 'base', runSeq: settled.runSeq, turn: settled.turnCount });
  return settled;
}

/** A turn's end: which inputs it handled, its reply, and a turn_ended that waits for git. */
function turnEnded(
  ctx: Ctx,
  tx: Tx,
  row: SessionRow,
  event: SessionEvent,
  end: Extract<ItemData, { kind: 'turn_end' }>,
  piece: { text: string; final: boolean } | undefined,
  now: string,
  out: Ingested,
): SessionRow {
  const turn = row.turnCount + 1;
  const handled = ctx.readers[row.agent].inputIds(event).handled;
  const reply = row.agent !== 'claude' ? (row.turnReply ?? undefined) : piece;
  const hit = end.outcome === 'usage_limit' ? limitHit(ctx, row, turn, now) : undefined;
  const { inputs, inferred, unattributed, changed } = attribute(tx, row, handled, now);
  out.updated.push(...changed);
  const failed = end.outcome === 'error' || end.outcome === 'usage_limit';
  const replayed = event.seq <= (ctx.helloSeq.get(row.id) ?? 0);
  const observe = row.observeGit && !replayed;
  const id = writeEvent(
    tx,
    row,
    'turn_ended',
    `turn:${turn}`,
    {
      at: now,
      turn,
      inputs,
      inferred,
      unattributed,
      outcome: end.outcome,
      error: failed ? (end.errorText ?? null) : null,
      reply: failed ? '' : (reply?.text ?? ''),
      hasReply: !failed && reply !== undefined,
      contextUsage: toContextUsageView(row.agent, row.contextUsage),
      backgroundTasks: row.backgroundTasks,
      ...(row.backgroundTaskDetails.length ? { backgroundTaskDetails: row.backgroundTaskDetails } : {}),
      git: null,
      ...(hit ? { limit: hit.limit } : {}),
      // The turn of a manual compaction (compaction.ts): the server does not report it as a turn of work.
      compact: row.compacting !== null,
    },
    now,
    observe ? { until: later(now, ctx.gitWaitMs) } : undefined,
  );
  if (observe && id !== undefined) out.git.push({ kind: 'turn', outboxId: id, turn });
  if (replayed && row.observeGit) ctx.gitBaseFrom.set(row.id, turn + 1);
  const interrupt =
    row.interruptTurn === turn ? { interruptPending: false, interruptTurn: null, interruptAfter: null } : {};
  return updateSession(
    tx,
    row.id,
    {
      turnCount: turn,
      turnActive: false,
      turnEndedAt: now,
      compacting: null,
      turnReply: null,
      activity: null,
      activitySince: null,
      ...(replayed && row.observeGit ? { gitBase: null } : {}),
      ...interrupt,
      // A hit plans the wait; a turn that completes ends the plan (and its count of continues in a row).
      ...(hit ? { usage: hit.usage } : end.outcome === 'completed' ? { usage: null } : {}),
    },
    now,
  );
}

/** An event that broke the protocol: stored as it came, a notice in its place, the seq moves on. */
export function ingestInvalidEvent(
  tx: Tx,
  deviceId: string,
  envelope: EventEnvelope,
  frame: Record<string, unknown>,
  problem: string,
  now: string,
): Ingested {
  const out: Ingested = {
    ack: envelope.seq,
    stored: false,
    created: [],
    updated: [],
    git: [],
    kill: false,
    gone: false,
  };
  const row = sessionRow(tx, envelope.sessionId);
  if (!row || row.deviceId !== deviceId) return out;
  if (envelope.seq <= row.lastSeq) return { ...out, ack: row.lastSeq };
  tx.insert(asEvents)
    .values({
      sessionId: row.id,
      seq: envelope.seq,
      name: typeof frame.name === 'string' ? frame.name : '',
      payload: frame,
      at: typeof frame.ts === 'string' ? frame.ts : now,
      problem,
    })
    .run();
  const item = insertItem(
    tx,
    { sessionId: row.id, seq: envelope.seq, data: { kind: 'unrenderable_event' }, turn: row.turnCount + 1 },
    now,
  );
  out.stored = true;
  out.created.push(item.id);
  out.session = updateSession(tx, row.id, { lastSeq: envelope.seq }, now);
  return out;
}
