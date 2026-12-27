import type { McpServer } from '@vibench/protocol';
import { refreshBusy } from './busy.ts';
import {
  answered,
  type Ctx,
  inputIdOf,
  inputsIn,
  iso,
  laneOf,
  sessionRow,
  setDelivery,
  statusItems,
  updateSession,
} from './context.ts';
import { credentialOf } from './credential.ts';
import { endSession, failStart, notStarted } from './end.ts';
import { gate, reachable, serverHeld } from './gates.ts';
import type { Tx } from './host.ts';
import { writeEvent } from './outbox.ts';
import { recoveryFailed } from './recovery.ts';
import {
  BEFORE_WRITE,
  NO_ANSWER,
  isClaudeApiResumeBlocked,
  type LocalCommandPayload,
  type RunnerResult,
} from './runner.ts';
import { asItems, type ItemRow, type SessionRow } from './schema.ts';
import { findRequest, updateItem } from './store.ts';
import { allowResponse } from './adapters/allow.ts';
import { asks, pumpAnswers, selfAnswered } from './requests.ts';
import { pumpTasks } from './tasks.ts';
import { clearOffline, markOffline } from './wait.ts';
import { and, desc, eq } from 'drizzle-orm';
import { compactDue, sendCompact } from './compaction.ts';

// Each session's lane (kb/plans/coordinator/sessions-package.md「发命令的道」): commands go out in the
// order they were asked for, without waiting for the one before, but nothing goes before the start has
// succeeded. Each time the lane is woken it looks at the database and sends what is due, decided by the
// state of that moment. What is stored is the intent (the start, the inputs, the interrupt, the stop,
// the declines); the lane itself is rebuilt from it after a restart.

export function pump(ctx: Ctx, sessionId: string): void {
  if (ctx.closed) return;
  let row = sessionRow(ctx.host.db, sessionId);
  if (!row) return;
  const lane = laneOf(ctx, sessionId);
  // Answers whose native reply is due, or whose message has to go instead (requests.ts).
  if (lane.answers.size) pumpAnswers(ctx, row);
  if (row.status === 'ended') {
    // An ended session comes back only through its device's queue.
    if (row.recovering !== null) ctx.advance(row.deviceId);
    if (ctx.kill.has(row.id) && reachable(ctx, row) && !lane.killInFlight) kill(ctx, row);
    return;
  }
  row = noteGate(ctx, row);
  if (!reachable(ctx, row)) return;
  // Not for a session being stopped or released (review rl-p6-rev2 B5): its process takes its tasks with it.
  if (row.stopRequested || row.release?.runSeq === row.runSeq)
    lane.tasks = { ...lane.tasks, orphans: [], timeout: undefined };
  else if (lane.tasks.orphans.length || lane.tasks.timeout) pumpTasks(ctx, row);
  if (row.stopRequested) {
    if (row.startSentAt !== null && lane.stopSent !== row.runSeq) stop(ctx, row);
    return;
  }
  // An idle release under way: its stop goes, inputs wait for its outcome.
  if (row.release?.runSeq === row.runSeq) {
    if (lane.stopSent !== row.runSeq) stop(ctx, row);
    return;
  }
  if (row.status === 'starting') {
    if (row.startSentAt === null) start(ctx, row);
    return;
  }
  const held = heldForInterrupt(ctx, row);
  const queued = inputsIn(ctx.host.db, row.id, ['queued']).filter((item) => !held.has(item.id));
  const interruptDue = row.interruptPending && row.interruptTurn !== null && lane.interruptSent !== row.interruptSeq;
  if (interruptDue) {
    const after = row.interruptAfter ?? 0;
    sendInputs(
      ctx,
      row,
      queued.filter((item) => item.ord! <= after),
    );
    interrupt(ctx, row);
    sendInputs(
      ctx,
      row,
      queued.filter((item) => item.ord! > after),
    );
  } else sendInputs(ctx, row, queued);
  for (const requestId of row.pendingDeclines) if (!lane.declining.has(requestId)) decline(ctx, row, requestId);
  // Through the gate as a turn's input (review rl-p6-rev2 B3): Claude paused or the Dispatcher shutting down, it waits.
  if (compactDue(ctx, row) && gate(ctx, row) === null) sendCompact(ctx, row);
}

/**
 * A start or input due that the device cannot take begins the device wait; a device that can take them
 * again ends it (with a resumed when it was reported), before anything is sent. A wait the Dispatcher's
 * own refusal began ends when a command gets through.
 */
function noteGate(ctx: Ctx, row: SessionRow): SessionRow {
  const due =
    !row.stopRequested &&
    row.release?.runSeq !== row.runSeq &&
    (row.status === 'starting' ? row.startSentAt === null : inputsIn(ctx.host.db, row.id, ['queued']).length > 0);
  const state = gate(ctx, row);
  const unreachable = state === 'device_offline' || state === 'claude_halted';
  if (!(due && unreachable && !row.offline) && !(state === null && row.offline && !row.offline.refused)) return row;
  const at = now(ctx);
  const updated = ctx.host.db.transaction((tx) => {
    const current = sessionRow(tx, row.id)!;
    return unreachable ? markOffline(tx, current, at) : clearOffline(tx, current, at);
  });
  ctx.afterWrite(row.id, {}, false);
  return updated;
}

/** The Dispatcher refused a start or an input before running it: the device wait begins, of the kind it said. */
function refusedBy(ctx: Ctx, tx: Tx, row: SessionRow, code: string, at: string): void {
  if (code === 'shutting_down') ctx.shuttingDown.add(row.deviceId);
  markOffline(tx, sessionRow(tx, row.id)!, at, code === 'claude_halted' ? 'claude_halted' : 'device_offline');
}

function now(ctx: Ctx): string {
  return iso(ctx.host.now());
}

function start(ctx: Ctx, row: SessionRow): void {
  if (gate(ctx, row)) return;
  // Held silently (D18): before the address is asked, so a device never connected fails nothing.
  if (serverHeld(ctx, row)) return;
  // The Claude API key is asked for right before the start, and only then (D19); the host wakes the session.
  if (row.provider === 'api' && ctx.host.claudeApiReady && !ctx.host.claudeApiReady(row.id)) return;
  const servers = row.launch.mcpServers ?? [];
  const at = now(ctx);
  const auth =
    row.provider === 'api'
      ? (ctx.host.resolveClaudeApi?.(row.deviceId, row.claudeCredentialUserId, row.id) ?? {
          ok: false as const,
          error: { code: 'claude_api_key_missing', message: '请先配置 Claude API Key' },
        })
      : undefined;
  const sent = ctx.host.db.transaction((tx) => {
    const current = sessionRow(tx, row.id);
    if (current?.status !== 'starting' || current.startSentAt !== null || current.stopRequested) return undefined;
    return updateSession(
      tx,
      row.id,
      {
        runSeq: current.runSeq + 1,
        startSentAt: at,
        authSource: null,
        claudeCredentialVersion: auth?.ok ? auth.version : null,
      },
      at,
    );
  });
  if (!sent) return;
  ctx.afterWrite(row.id);
  // Each failure from here has this run's number, so each has an event of its own (issue-on-sessions.md 问题 2「启动」).
  const failed = (code: string, message: string) =>
    startResult(ctx, sent.id, sent.runSeq, { ok: false, error: { code, message } });
  if (auth && !auth.ok) {
    startResult(ctx, sent.id, sent.runSeq, auth);
    return;
  }
  const { launch } = sent;
  // Asked once the device is online: its address cannot be worked out before. Only a session that hands it to
  // its process needs it (MCP servers, cliEnv); a recovery's failure can be tried again (startResult).
  const needsAddress = servers.length > 0 || launch.cliEnv === true;
  const base = needsAddress ? ctx.host.serverUrl(sent.deviceId)?.replace(/\/+$/, '') : undefined;
  if (needsAddress && !base) {
    failed('no_server_url', 'the device has no address of this server');
    return;
  }
  const credential = mcpServersCredential(ctx, sent.id, servers.length > 0);
  // The same way as any start that fails: a recovery's is a recovery that failed (review S1).
  if (credential === null) {
    failed('mcp_credential_missing', 'no MCP credential for the session');
    return;
  }
  const cli = launch.cliEnv ? ctx.host.cliCredential?.(sent.id) : undefined;
  if (launch.cliEnv && !cli) {
    failed('cli_credential_missing', 'no command line credential for the session');
    return;
  }
  const mcpServers: McpServer[] = servers.map((server) => ({
    name: server.name,
    url: `${base}${server.path}`,
    ...(server.required !== undefined ? { required: server.required } : {}),
    bearerTokenEnv: 'VIBENCH_MCP_TOKEN',
  }));
  const env = {
    ...(credential ? { VIBENCH_MCP_TOKEN: credential } : {}),
    ...(cli ? { VIBENCH_URL: base!, VIBENCH_SESSION: sent.id, VIBENCH_SESSION_AUTH: cli } : {}),
  };
  const permissions = launch.permissions ?? 'full';
  const resume =
    sent.startKind === 'resume' && sent.agentSessionId
      ? { agent: sent.agent, agentSessionId: sent.agentSessionId }
      : null;
  const payload: LocalCommandPayload<'session.start'> = {
    sessionId: sent.id,
    agent: sent.agent,
    permissions,
    ...(permissions === 'read_with_cli' && launch.cli !== undefined ? { cli: launch.cli } : {}),
    cwd: sent.cwd,
    planMode: launch.planMode ?? false,
    firstSeq: sent.lastSeq + 1,
    ...(auth?.ok && { claudeAuth: auth.claudeAuth }),
    ...(resume ? { resume } : {}),
    ...(sent.model ? { model: sent.model } : {}),
    ...(sent.effort ? { effort: sent.effort } : {}),
    ...(credential ? { mcpServers } : {}),
    ...(Object.keys(env).length ? { env } : {}),
    ...(launch.mcpStrict !== undefined ? { mcpStrict: launch.mcpStrict } : {}),
    ...(launch.builtinTools !== undefined ? { builtinTools: launch.builtinTools } : {}),
    ...(launch.loadSettings !== undefined ? { loadSettings: launch.loadSettings } : {}),
    ...(launch.interactive !== undefined ? { interactive: launch.interactive } : {}),
    ...(launch.systemPrompt !== undefined ? { systemPrompt: launch.systemPrompt } : {}),
    ...(launch.systemAppend !== undefined ? { systemAppend: launch.systemAppend } : {}),
    ...(launch.ensureCwd !== undefined ? { ensureCwd: launch.ensureCwd } : {}),
    ...(launch.claudeRuntime !== undefined ? { claudeRuntime: launch.claudeRuntime } : {}),
    ...(launch.claudeTools !== undefined ? { claudeTools: launch.claudeTools } : {}),
  };
  answered(
    ctx,
    ctx.host.runner.start(sent.deviceId, payload).then((result) => startResult(ctx, sent.id, sent.runSeq, result)),
  );
}

/**
 * The MCP credential of a start that has MCP servers (D20): the host's when it gives one (the device, from
 * as_secrets), otherwise worked out from the key (the server). undefined: no servers, none needed; null: needed
 * and there is none (a device whose store lost it), and the start fails.
 */
function mcpServersCredential(ctx: Ctx, sessionId: string, needed: boolean): string | null | undefined {
  if (!needed) return undefined;
  // An empty one is none (review S1): the start would go without its MCP servers.
  const given = ctx.host.mcpCredential?.(sessionId);
  if (given) return given;
  return ctx.host.secret === undefined ? null : credentialOf(ctx.host.secret, sessionId);
}

/**
 * Errors of a resume that say nothing of the harness's record: the Dispatcher's own start deadline, and a
 * macOS privacy prompt waiting for someone (kb/plans/coordinator/sessions-recovery.md「启动的结果」).
 */
const RETRYABLE_RESUME = new Set(['agent_timeout', 'privacy_pending', 'mcp_not_connected']);

/**
 * The start's result. Success waits for session.started, which may have come first; a timeout waits too.
 * An explicit error fails the start; for a resume it is a recovery that cannot be retried (the harness's
 * record or the directory is gone), with the raw error for people to read, unless the error is one that
 * says nothing of the record. API credential and transport checks can also be retried after
 * their prerequisites are restored.
 */
function startResult(ctx: Ctx, sessionId: string, runSeq: number, result: RunnerResult): void {
  if (ctx.closed || result.ok || NO_ANSWER.has(result.error.code)) return;
  const at = now(ctx);
  const refused = BEFORE_WRITE.has(result.error.code);
  ctx.host.db.transaction((tx) => {
    const row = sessionRow(tx, sessionId);
    // The process ended before this answer and the start failed with it (ingest.ts): the answer says why.
    if (row && !refused && failedByItsEnd(row, runSeq)) {
      updateSession(tx, row.id, { error: { ...row.error, ...result.error } }, at);
      return;
    }
    if (row?.status !== 'starting' || row.runSeq !== runSeq || row.startSentAt === null) return;
    if (refused) {
      refusedBy(ctx, tx, row, result.error.code, at);
      notStarted(tx, sessionRow(tx, sessionId)!, at);
    } else if (row.recover && row.startKind === 'resume') {
      // No address says nothing of the harness's record either: the server's next welcome brings one.
      const retryable =
        RETRYABLE_RESUME.has(result.error.code) ||
        result.error.code === 'no_server_url' ||
        (row.provider === 'api' && isClaudeApiResumeBlocked(result.error.code));
      recoveryFailed(tx, row, { reason: 'start_failed', retryable, error: { ...result.error } }, at);
    } else failStart(tx, row, { ...result.error }, at);
  });
  ctx.afterWrite(sessionId, {}, !refused);
}

/** Whether this run's start failed when its process ended, before an answer to it said why. */
function failedByItsEnd(row: SessionRow, runSeq: number): boolean {
  return (
    row.runSeq === runSeq &&
    row.status === 'ended' &&
    row.endReason === 'failed' &&
    row.error?.nativeReason !== undefined &&
    row.error.code === undefined
  );
}

function sendInputs(ctx: Ctx, row: SessionRow, inputs: ItemRow[]): void {
  for (const input of inputs) {
    // D18: held silently while the server is out of reach; what goes around them (an interrupt, the declines) goes.
    if (gate(ctx, row) || serverHeld(ctx, row)) return;
    const at = now(ctx);
    const claimed = ctx.host.db.transaction((tx) => {
      const current = tx.select().from(asItems).where(eq(asItems.id, input.id)).get();
      if (current?.delivery !== 'queued') return false;
      setDelivery(tx, current, 'sending', at, { sentAt: at });
      return true;
    });
    if (!claimed) continue;
    ctx.afterWrite(row.id, { updated: [input.id] });
    const text = input.data.kind === 'user_message' ? input.data.text : '';
    const images = input.data.kind === 'user_message' ? input.data.images : undefined;
    answered(
      ctx,
      ctx.host.runner
        .send(row.deviceId, {
          sessionId: row.id,
          text,
          ...(input.inputUuid ? { inputId: input.inputUuid } : {}),
          ...(images?.length ? { images } : {}),
        })
        .then((result) => sendResult(ctx, row.id, input.id, result)),
    );
  }
}

/**
 * Only an input still sending changes: one a native message proved delivered stays so. Each change is a
 * change of what holds the session at work, brought up to date in the same transaction.
 */
function sendResult(ctx: Ctx, sessionId: string, itemId: number, result: RunnerResult): void {
  if (ctx.closed) return;
  const at = now(ctx);
  const refused = !result.ok && BEFORE_WRITE.has(result.error.code);
  ctx.host.db.transaction((tx) => {
    const item = tx.select().from(asItems).where(eq(asItems.id, itemId)).get();
    const row = sessionRow(tx, sessionId);
    if (item?.delivery !== 'sending' || !row) return;
    if (result.ok) {
      setDelivery(tx, item, 'delivered', at);
      // It got through: a wait the Dispatcher's refusal began is over.
      if (row.offline) clearOffline(tx, row, at);
      // Codex: a turn may have taken it before its receipt came; then it was all that held the session.
      return refreshBusy(ctx, tx, sessionId, at, 'turn_end');
    }
    const error = {
      code: result.error.code,
      message: result.error.message,
      ...(result.error.detail !== undefined ? { detail: result.error.detail } : {}),
    };
    // Refused before it went out: it goes again, unless the session is over and it never can.
    if (refused && row.status !== 'ended') {
      refusedBy(ctx, tx, row, error.code, at);
      return setDelivery(tx, item, 'queued', at, { sentAt: null });
    }
    const unknown = NO_ANSWER.has(error.code);
    setDelivery(
      tx,
      item,
      unknown ? 'unknown' : 'failed',
      at,
      unknown ? {} : { data: { ...item.data, delivery: 'failed', error: error.message } as ItemRow['data'] },
    );
    // After the end the ended event lists it as handed over: unknown says nothing more, a failure does.
    if (row.status !== 'ended' || !unknown)
      writeEvent(
        tx,
        row,
        unknown ? 'input_unknown' : 'input_failed',
        `item:${itemId}`,
        { at, input: inputIdOf(item), error },
        at,
      );
    // An Issue's session whose own continue (usage.input) did not go has its wait over, and does not try again (the old
    // module's failUsageLimit; the server makes of it the Issue's error). A Coordinator's stays as it was.
    if (statusItems(row) && row.usage?.input === itemId) updateSession(tx, sessionId, { usage: null }, at);
    refreshBusy(ctx, tx, sessionId, at, 'input');
    // The process is not there (决定 28 D6): an Issue's session ends as one the device lost, as the old module's
    // afterCommandFailure marked it interrupted; its tool calls are unfinished. A Coordinator's stays as it was.
    if (error.code === 'session_not_found' && statusItems(row) && row.status === 'running')
      endSession(tx, sessionRow(tx, sessionId)!, { stayDown: true }, at);
  });
  ctx.afterWrite(sessionId, { updated: [itemId] }, !refused);
}

/**
 * The answers' messages that wait for their interrupt's result (requests.ts asMessage, 决定 28 D5): their items. One
 * waits while its interrupt's command is out or still due; neither the turn's end nor a later interrupt lets it go
 * (review rl-p6-rev8 B4). One whose interrupt can no longer bring a result (its command's answer was lost with a
 * restart, the turn over) fails as one whose interrupt was not known to succeed: the question can be answered again.
 */
function heldForInterrupt(ctx: Ctx, row: SessionRow): Set<number> {
  const lane = laneOf(ctx, row.id);
  const held = new Set<number>();
  const lost: number[] = [];
  for (const item of inputsIn(ctx.host.db, row.id, ['queued'])) {
    const seq = holdOf(item);
    if (seq === undefined) continue;
    if (lane.interruptsOut.has(seq) || (row.interruptPending && row.interruptSeq === seq)) held.add(item.id);
    else lost.push(seq);
  }
  if (!lost.length) return held;
  const at = now(ctx);
  const error = { code: 'interrupt_unknown', message: 'the interrupt it waited for has no known result' };
  ctx.host.db.transaction((tx) => {
    for (const seq of new Set(lost)) settleHolds(ctx, tx, row.id, seq, error, at);
  });
  ctx.afterWrite(row.id);
  return held;
}

function holdOf(item: ItemRow): number | undefined {
  return item.data.kind === 'user_message' ? item.data.afterInterrupt : undefined;
}

/**
 * What the result of interrupt seq makes of the inputs that wait for it: succeeded, they may go; otherwise they fail
 * with its error and do not go (决定 28 D5).
 */
function settleHolds(
  ctx: Ctx,
  tx: Tx,
  sessionId: string,
  seq: number,
  error: { code: string; message: string } | null,
  at: string,
): void {
  for (const input of inputsIn(tx, sessionId, ['queued'])) {
    if (holdOf(input) !== seq || input.data.kind !== 'user_message') continue;
    const { afterInterrupt: _hold, ...data } = input.data;
    if (!error) {
      updateItem(tx, input, { data }, at);
      continue;
    }
    setDelivery(tx, input, 'failed', at, { data: { ...data, delivery: 'failed', error: error.message } });
    writeEvent(
      tx,
      sessionRow(tx, sessionId)!,
      'input_failed',
      `item:${input.id}`,
      { at, input: inputIdOf(input), error },
      at,
    );
    refreshBusy(ctx, tx, sessionId, at, 'input');
  }
}

/** The command of the latest call of interrupt; each call's goes once (a call's intent is its seq, not its turn). */
function interrupt(ctx: Ctx, row: SessionRow): void {
  const lane = laneOf(ctx, row.id);
  const seq = row.interruptSeq;
  lane.interruptSent = seq;
  lane.interruptsOut.add(seq);
  answered(
    ctx,
    ctx.host.runner.interrupt(row.deviceId, row.id).then((result) => {
      lane.interruptsOut.delete(seq);
      if (ctx.closed) return;
      // Refused before it went out: sent again next time the lane is woken.
      if (!result.ok && BEFORE_WRITE.has(result.error.code)) {
        if (lane.interruptSent === seq) lane.interruptSent = undefined;
        return;
      }
      // No answer is no result: the intent stays, and after a server restart it goes again while its turn is on. An
      // answer that waited for it is not known to follow a successful interrupt: it does not go (决定 28 D5).
      if (!result.ok && NO_ANSWER.has(result.error.code)) {
        const at = now(ctx);
        const error = { code: result.error.code, message: result.error.message };
        ctx.host.db.transaction((tx) => settleHolds(ctx, tx, row.id, seq, error, at));
        ctx.afterWrite(row.id);
        return;
      }
      const at = now(ctx);
      ctx.host.db.transaction((tx) => {
        const current = sessionRow(tx, row.id);
        // A later call's intent is its own command's to clear.
        // Refused, the turn is no interrupted one (review rl-p6-rev2 S1).
        if (current?.interruptPending && current.interruptSeq === seq)
          updateSession(
            tx,
            row.id,
            { interruptPending: false, ...(result.ok ? {} : { interruptTurn: null, interruptAfter: null }) },
            at,
          );
        // Refused: the turn goes on, and the interrupt's line says why (the old module's interrupt).
        if (!result.ok && current?.interruptSeq === seq) interruptFailed(tx, row.id, result.error.message, at);
        if (current && statusItems(current)) interruptAnswered(tx, current, seq, result, at);
        const error = result.ok ? null : { code: result.error.code, message: result.error.message };
        if (current) settleHolds(ctx, tx, row.id, seq, error, at);
        // Refused because the process is not there (决定 28 D6): an Issue's session ends as one the device lost.
        if (current && statusItems(current) && error?.code === 'session_not_found' && current.status === 'running')
          endSession(tx, sessionRow(tx, row.id)!, { stayDown: true }, at);
      });
      ctx.afterWrite(row.id);
    }),
  );
}

/**
 * An Issue's session (policy.statusItems) is told what became of each interrupt, as the old module's command
 * answered it (决定 28 D3): interrupt_answered, with the process's error when it refused. The answer's message that
 * waited for it (settleHolds) and the end when the process is not there (D6) follow it. A Coordinator's session gets
 * none of it.
 */
function interruptAnswered(tx: Tx, row: SessionRow, seq: number, result: RunnerResult, at: string): void {
  const error = result.ok ? null : { code: result.error.code, message: result.error.message };
  writeEvent(tx, row, 'interrupt_answered', `interrupt:${seq}`, { at, error }, at);
}

function interruptFailed(tx: Tx, sessionId: string, error: string, now: string): void {
  const marker = tx
    .select()
    .from(asItems)
    .where(and(eq(asItems.sessionId, sessionId), eq(asItems.kind, 'interrupt')))
    .orderBy(desc(asItems.id))
    .limit(1)
    .get();
  if (marker?.data.kind === 'interrupt' && !marker.data.error)
    updateItem(tx, marker, { data: { kind: 'interrupt', error } }, now);
}

/**
 * The user's stop, or an idle release's. The user's goes again until it has an answer. A release's
 * without one is withdrawn: the process may still be there, and inputs held for it go (a late end is an
 * unasked stop).
 */
function stop(ctx: Ctx, row: SessionRow): void {
  const lane = laneOf(ctx, row.id);
  const runSeq = row.runSeq;
  lane.stopSent = runSeq;
  answered(
    ctx,
    ctx.host.runner.stop(row.deviceId, row.id).then((result) => {
      if (ctx.closed || result.ok) return;
      const at = now(ctx);
      const notFound = result.error.code === 'session_not_found';
      if (!notFound && lane.stopSent === runSeq) lane.stopSent = undefined;
      const wrote = ctx.host.db.transaction((tx) => {
        const current = sessionRow(tx, row.id);
        if (!current || current.status === 'ended' || current.runSeq !== runSeq) return false;
        // The process was not there in the first place.
        if (notFound) return Boolean(endSession(tx, current, {}, at));
        if (current.stopRequested || current.release?.runSeq !== runSeq) return false;
        updateSession(tx, row.id, { release: null }, at);
        return true;
      });
      if (wrote) ctx.afterWrite(row.id);
    }),
  );
}

/** A process the package no longer counts: its start failed, or the hello said it lives after its end. */
function kill(ctx: Ctx, row: SessionRow): void {
  const lane = laneOf(ctx, row.id);
  lane.killInFlight = true;
  answered(
    ctx,
    ctx.host.runner.stop(row.deviceId, row.id).then((result) => {
      lane.killInFlight = false;
      if (ctx.closed) return;
      if (result.ok || !(BEFORE_WRITE.has(result.error.code) || NO_ANSWER.has(result.error.code))) {
        ctx.kill.delete(row.id);
        // A claim of the session may have waited for it.
        ctx.advance(row.deviceId);
      }
    }),
  );
}

/**
 * A request these sessions do not take is declined, so that the session does not hang on it. A permission of a
 * session that asks is allowed instead (requests.ts, KI-101): allowed, it is answered; the Agent no longer has it,
 * cancelled; refused, it waits for the user, who may decide it.
 */
function decline(ctx: Ctx, row: SessionRow, requestId: string): void {
  const lane = laneOf(ctx, row.id);
  const request = findRequest(ctx.host.db, row.id, requestId);
  const allow = request?.data.kind === 'request' && asks(row) ? allowResponse(row.agent, request.data) : undefined;
  const done = (outcome: 'answered' | 'gone' | 'waits' = 'gone') => {
    const at = now(ctx);
    const updated = ctx.host.db.transaction((tx) => {
      const current = sessionRow(tx, row.id);
      if (current?.pendingDeclines.includes(requestId))
        updateSession(tx, row.id, { pendingDeclines: current.pendingDeclines.filter((id) => id !== requestId) }, at);
      if (allow && current) {
        if (outcome !== 'waits') return selfAnswered(tx, current, requestId, outcome === 'answered', at);
        // It waits for the user now: the session is not at work meanwhile (review rl-p6-rev1 S1).
        refreshBusy(ctx, tx, row.id, at, 'turn_end');
        return [];
      }
      // The record that stays: declined, as the server's sessions have it.
      const item = findRequest(tx, row.id, requestId);
      if (item?.data.kind !== 'request' || item.data.state !== 'pending') return [];
      updateItem(tx, item, { data: { ...item.data, state: 'cancelled' } }, at);
      return [item.id];
    });
    ctx.afterWrite(row.id, { updated });
  };
  if (request?.data.kind !== 'request') return done();
  lane.declining.add(requestId);
  let response;
  try {
    response = allow ?? ctx.host.declineRequest(row.agent, request.data);
  } catch (error) {
    lane.declining.delete(requestId);
    ctx.log.error('could not decline a request', { sessionId: row.id, requestId, error: String(error) });
    return;
  }
  answered(
    ctx,
    ctx.host.runner.answer(row.deviceId, row.id, requestId, response).then((result) => {
      lane.declining.delete(requestId);
      if (ctx.closed) return;
      // Not written: it goes again. A decline that got no answer goes again too; an allow that got none waits for the
      // user, as one refused (the server's old module, KI-101).
      if (!result.ok && (BEFORE_WRITE.has(result.error.code) || (!allow && NO_ANSWER.has(result.error.code)))) return;
      // Answered, or the request is gone (request_not_found and the like): done either way. An allow refused otherwise waits for the user.
      if (!allow) return done();
      done(result.ok ? 'answered' : result.error.code === 'request_not_found' ? 'gone' : 'waits');
    }),
  );
}
