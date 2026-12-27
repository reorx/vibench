import { runOf } from './runs.ts';
import type { ActivityDataByKind, ClientActor } from '@vibench/http';
import type { ClaudeRuntime, ProtocolError, SessionImage } from '@vibench/protocol';
import { type MessageInput, composeLaunch, composeReply, systemAppend } from '@vibench/prompts';
import {
  type AutoInput,
  type SessionPolicy,
  type SessionsApi,
  TASKS_PLACEHOLDER,
  asReplicaOutbox,
} from '@vibench/sessions';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { WebEvent } from '../../bus.ts';
import type { Tx } from '../../db/client.ts';
import { sessions, type AttentionAction, type SessionSource } from '../../db/schema.ts';
import { AppError } from '../../errors.ts';
import { newId } from '../../ids.ts';
import type { CliLocator } from '../agent-access.ts';
import type { AgentSelection } from '../agent-selection.ts';
import { recordActivity, planTitle } from './activities.ts';
import { issueAgent } from './agents.ts';
import { clearAttention } from './attention.ts';
import type { Delivered } from '../attachment-delivery.ts';
import { assertClaudeAllowed } from '../claude-guard.ts';
import { designSkillsOn, newSessionClaudeRuntime, withDesignSkills } from '../claude-runtime.ts';
import { updateVersion } from './issue-items.ts';
import { executeInput, initialInput, systemInput } from '../prompt-inputs.ts';
import { findSessionOfIssue, requireLiveIssue, requireLiveProject, requireSession, sessionsOfIssue } from '../queries.ts';
import { dequeue, stillPending } from './queue.ts';
import type { MessageOrigin } from '@vibench/http';
import { type AutoName, nextName } from '../session-names.ts';
import { markIssueRunning } from './writes.ts';
import type { Placement } from './worktrees.ts';
import { type IssueItemVersionRow, type SessionRow, isEnded } from '../views.ts';
import { factsOf, onDevice } from './facts.ts';
import { itemData, itemTable } from './items.ts';
import { notQueued, requireMainDevice } from './guards.ts';

// The device engine's starts (issue-on-sessions.md 6BC「launch.ts」): the old module's launch.ts, with the session
// opened on @vibench/sessions. One transaction writes the business row (its state columns stay at their defaults:
// the facts are the replica's), opens the session with its policy, sends the first message, takes the entry out of
// the queue, records the start and ends what the start answers. What the device made of it comes as events
// (events.ts); the caller waits for the first of them (startOutcome).

/** What the launch wrote: the session, and where in the outbox its result is looked for. */
export interface DeviceLaunch {
  issueId: string;
  sessionId: string;
  deviceId: string;
  /** The first input's id. */
  inputId: string;
  /** The outbox's last id before the launch: the start's result is an event after it. */
  mark: number;
  webEvents: WebEvent[];
}

/** What the start of a session needs that is not in the transaction: the agents' words and the command line's place. */
export interface LaunchDeps {
  sessions: SessionsApi;
  cli: CliLocator;
  /** How long the background tasks left after a turn may run (config.backgroundTimeoutMs). */
  backgroundTimeoutMs: number;
}

/** Admitting a queue entry: 立即开始 while others hold the place. */
export interface Claim {
  queuedId: string;
  bypass: boolean;
}

/** The items of the policy that follow the business (I12): on for the main session of an issue that goes on. */
export interface IssuePolicy {
  autoInput: AutoInput | null;
  tasks: SessionPolicy['tasks'];
}

export const NO_POLICY: IssuePolicy = { autoInput: null, tasks: null };

/**
 * What the main session of an issue that goes on is given (spec 问题 2「policy」): the words of a resume and of a
 * usage limit's continue, and the background tasks stopped after the time limit with the server's message. The
 * package lists the tasks it stops where the message has TASKS_PLACEHOLDER, as the old module did.
 */
export function activePolicy(backgroundTimeoutMs: number): IssuePolicy {
  const resume = composeReply({ kind: 'continue' });
  const minutes = Math.round(backgroundTimeoutMs / 60_000);
  return {
    autoInput: {
      resume: { text: resume, textWithLost: resume, origin: 'auto_resume' },
      continue: { text: composeReply({ kind: 'usage_limit_continue' }), origin: 'usage_limit_auto' },
    },
    tasks: {
      timeoutMs: backgroundTimeoutMs,
      message: {
        text: composeReply({ kind: 'background_timeout', minutes, tasks: [TASKS_PLACEHOLDER] }),
        origin: 'background_timeout',
      },
    },
  };
}

/** The policy a session of the issue has now: active for its main session while the issue goes on. */
function policyOf(tx: Tx, session: SessionRow, backgroundTimeoutMs: number): IssuePolicy {
  const main = findSessionOfIssue(tx, session.issueId);
  return main?.id === session.id && !isEnded(runOf(tx, session.issueId))
    ? activePolicy(backgroundTimeoutMs)
    : NO_POLICY;
}

/** Sets the session's policy, on the device engine and while the device has it; nothing for a read-only one. */
export function configurePolicy(tx: Tx, api: SessionsApi, session: SessionRow, policy: IssuePolicy): void {
  if (!onDevice(tx, session.id) || factsOf(tx, session).readOnly !== null) return;
  api.configure(tx, session.id, { autoInput: policy.autoInput, tasks: policy.tasks });
}

/** The outbox's last id now: a launch's result is an event after it. */
export function outboxMark(tx: Tx): number {
  return (
    tx.select({ id: asReplicaOutbox.id }).from(asReplicaOutbox).orderBy(desc(asReplicaOutbox.id)).limit(1).get()?.id ??
    0
  );
}

/**
 * The server reacted to the device closing the request (its request_closed consumed: the attention it raised is
 * recomputed), as the old module did in the answer's transaction. A request the device never announced has no such event.
 */
export function requestClosedSeen(tx: Tx, sessionId: string, requestId: string): boolean {
  const rows = tx
    .select({ kind: asReplicaOutbox.kind, state: asReplicaOutbox.state })
    .from(asReplicaOutbox)
    .where(
      and(
        eq(asReplicaOutbox.sessionId, sessionId),
        inArray(asReplicaOutbox.kind, ['request', 'request_closed']),
        sql`json_extract(${asReplicaOutbox.payload}, '$.request') = ${requestId}`,
      ),
    )
    .all();
  if (!rows.some((row) => row.kind === 'request')) return true;
  return rows.some((row) => row.kind === 'request_closed' && (row.state === 'consumed' || row.state === 'void'));
}

/**
 * What the process made of the session's first interrupt after mark (interrupt_answered, 决定 28 D3): null when it was
 * done, the process's error when it refused. undefined while the device has not said.
 */
export function interruptAnswer(tx: Tx, sessionId: string, mark: number): { error: ProtocolError | null } | undefined {
  const row = tx
    .select({ payload: asReplicaOutbox.payload })
    .from(asReplicaOutbox)
    .where(
      and(
        eq(asReplicaOutbox.sessionId, sessionId),
        gt(asReplicaOutbox.id, mark),
        eq(asReplicaOutbox.kind, 'interrupt_answered'),
      ),
    )
    .orderBy(asReplicaOutbox.id)
    .limit(1)
    .get();
  if (!row) return undefined;
  const error = (row.payload as { error?: { code: string; message: string } | null }).error ?? null;
  return { error: error && { code: error.code, message: error.message } };
}

/**
 * What a start came to, once the events about it are handled: started, or failed with the device's error. refused:
 * the failure is a command the device refused (the first input), which no start_failed event tells.
 */
export type StartOutcome = { ok: true } | { ok: false; error: ProtocolError; refused?: true };

/**
 * The first result of the session's start after mark that events.ts has handled (consumed): started or recovered, or
 * start_failed or recovery_failed with the device's error; the first input refused by the proxy (failed). undefined
 * while there is none.
 */
export function startOutcome(
  tx: Tx,
  api: SessionsApi & {
    command?: (
      id: string,
      key: string,
      tx?: Tx,
    ) => { state: string; error: { code: string; message: string } | null } | undefined;
  },
  sessionId: string,
  mark: number,
  inputId: string,
): StartOutcome | undefined {
  const row = tx
    .select()
    .from(asReplicaOutbox)
    .where(
      and(
        eq(asReplicaOutbox.sessionId, sessionId),
        gt(asReplicaOutbox.id, mark),
        inArray(asReplicaOutbox.kind, ['started', 'recovered', 'start_failed', 'recovery_failed']),
      ),
    )
    .orderBy(asReplicaOutbox.id)
    .limit(1)
    .get();
  if (row) {
    if (row.state === 'ready') return undefined;
    if (row.kind === 'started' || row.kind === 'recovered') return { ok: true };
    const error = (row.payload as { error?: { code?: string; message?: string; detail?: string } | null }).error;
    return {
      ok: false,
      error: {
        code: error?.code ?? 'start_failed',
        message: error?.message ?? 'Agent 没能启动',
        ...(error?.detail ? { detail: error.detail } : {}),
      },
    };
  }
  const command = api.command?.(sessionId, inputId, tx);
  if (command?.state === 'failed')
    return {
      ok: false,
      error: { code: command.error?.code ?? 'start_failed', message: command.error?.message ?? 'Agent 没能启动' },
      refused: true,
    };
  return undefined;
}

/** The first message of a session, as it goes to the device. */
interface FirstInput {
  text: string;
  images: SessionImage[];
  origin: MessageOrigin | null;
  /** The user changed the server's text (a merge or rebase dialog): the item says so, as the old module's did. */
  edited?: boolean;
}

/**
 * Opens the session of the business row on the device with the issue's options and policy, and sends it its first
 * message (spec 6BC「launch.ts」, brief 决定 21 C-5: the device's and worktree's instructions and the session note go
 * as launch.systemAppend). Returns the input's id.
 */
function openOnDevice(tx: Tx, deps: LaunchDeps, session: SessionRow, first: FirstInput): string {
  const joined = systemAppend({ placement: session.systemAppend, note: session.sessionNote });
  const policy = policyOf(tx, session, deps.backgroundTimeoutMs);
  deps.sessions.open(tx, {
    id: session.id,
    owner: 'issue',
    deviceId: session.deviceId,
    cwd: session.cwd,
    agent: session.agent,
    provider: session.provider,
    claudeCredentialUserId: session.claudeCredentialUserId,
    model: session.model,
    effort: session.effort,
    launch: {
      ...(joined === undefined ? {} : { systemAppend: joined }),
      ...claudeRuntimeOf(session),
      planMode: session.planMode,
      requests: 'ask',
      // Only when the device has an address of this server: without one the session runs without the command line,
      // as its note says, and as the old module's start without env (a start that needs the address fails).
      cliEnv: deps.cli(tx, session.deviceId) !== null,
      retryStart: true,
    },
    autoInput: policy.autoInput,
    policy: { statusItems: true, afterHalt: 'resume', tasks: policy.tasks },
  });
  return deps.sessions.send(tx, session.id, first.text, {
    ...(first.origin === null ? {} : { origin: first.origin }),
    ...(first.images.length ? { images: first.images } : {}),
    ...(first.edited ? { edited: true } : {}),
  });
}

/** The Claude runtime a session runs with: its snapshot; none for Codex and for a session from before it. */
function claudeRuntimeOf(session: SessionRow): { claudeRuntime?: ClaudeRuntime } {
  return session.agent === 'claude' && session.claudeRuntime !== null ? { claudeRuntime: session.claudeRuntime } : {};
}

/** Admitting a queue entry takes it out of the queue in the transaction that makes the session: gone, nothing is made (B-2). */
function claimed(tx: Tx, issueId: string, claim: Claim | undefined, timestamp: string): WebEvent[] {
  if (!claim) return [];
  if (!stillPending(tx, issueId, claim.queuedId)) throw notQueued();
  return dequeue(tx, issueId, 'started', timestamp, claim.bypass).webEvents;
}

/**
 * What an appended session answers: the waits its actions end, for the main session of an issue not being ended. A
 * start's or retry's own wait (an error, the usage limit) ends when its first words reach the Agent (input-delivered.ts),
 * as the old module's finishLaunch did once the start went through: a retry that fails leaves the attention, and since.
 */
function answered(
  tx: Tx,
  session: SessionRow,
  actions: AttentionAction[],
  quiet: boolean,
  timestamp: string,
): WebEvent[] {
  if (quiet || !actions.length || findSessionOfIssue(tx, session.issueId)?.id !== session.id) return [];
  return clearAttention(tx, session.issueId, { by: 'user', actions }, timestamp);
}

/**
 * The first session of an issue (the old prepareStart without a session yet): its row, its first message and session
 * note put together from the issue as saved, opened on the device.
 */
export function startOnDevice(
  tx: Tx,
  deps: LaunchDeps,
  input: {
    issueId: string;
    userId: string;
    timestamp: string;
    selection: AgentSelection;
    placement?: Placement;
    delivered: Delivered[];
    claim?: Claim;
    by?: ClientActor;
    quiet: boolean;
  },
): DeviceLaunch {
  const { issueId, userId, timestamp, selection, placement } = input;
  const issue = runOf(tx, issueId);
  const project = requireLiveProject(tx, issue.projectId);
  if (findSessionOfIssue(tx, issueId)) throw new AppError(409, 'issue_not_startable', '会话已经在运行');
  const deviceId = placement?.deviceId ?? project.deviceId;
  const cwd = placement?.cwd ?? project.path;
  assertClaudeAllowed(tx, deviceId, selection.agent);
  const planMode = issue.initialKind === 'planning' && issue.planMode;
  const named = { name: issue.initialKind, title: issue.title };
  const first = composeLaunch({
    message: initialInput(
      tx,
      userId,
      {
        issueId,
        initialKind: issue.initialKind,
        planMode,
        agent: selection.agent,
        designSkills: issue.designSkills,
        description: issue.description,
      },
      input.delivered,
    ),
    system: systemInput(tx, userId, issueId, placement?.systemAppend ?? null, {
      ...named,
      goal: null,
      deviceId,
      cli: deps.cli(tx, deviceId),
      source: 'start',
      planMode,
      cwd,
    }),
  });
  const runtime = newSessionClaudeRuntime(tx, userId, issue.claudeRuntimeOverride, selection.agent);
  const mark = outboxMark(tx);
  const session = tx
    .insert(sessions)
    .values({
      id: newId('ses'),
      issueId,
      agent: issueAgent(selection.agent),
      model: selection.model,
      effort: selection.effort ?? null,
      role: 'coding',
      provider: selection.agent === 'claude' ? (selection.provider ?? 'subscription') : null,
      claudeCredentialUserId: selection.provider === 'api' ? userId : null,
      ...named,
      purpose: issue.initialKind,
      source: 'start',
      sessionNote: first.sessionNote,
      // 直接执行 changes code; planning and design do not (kb/docs/server-api.md「主分支持有与排队」).
      writesCode: issue.initialKind === 'default' && !planMode,
      claudeRuntime: issue.initialKind === 'design' && issue.designSkills ? withDesignSkills(runtime) : runtime,
      deviceId,
      cwd,
      systemAppend: placement?.systemAppend ?? null,
      prompt: first.text,
      promptImages: first.images.length ? first.images : null,
      planMode,
      // The facts are the replica's (「数据变动」6BC): the state columns stay at their defaults.
      status: 'ended',
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    .returning()
    .get();
  const webEvents = [
    ...claimed(tx, issueId, input.claim, timestamp),
    ...markIssueRunning(tx, issueId, timestamp, { source: session.source }),
  ];
  const inputId = openOnDevice(tx, deps, session, {
    text: first.text,
    images: first.images,
    origin: first.origin ?? null,
    edited: first.edited,
  });
  webEvents.push(
    ...recordActivity(
      tx,
      {
        issueId,
        sessionId: session.id,
        kind: 'session_started',
        data: {
          name: session.name,
          trigger: 'start',
          ...(input.by && { by: input.by }),
          agent: session.agent,
          model: session.model,
          effort: session.effort,
        },
      },
      timestamp,
    ).webEvents,
  );
  return { issueId, sessionId: session.id, deviceId, inputId, mark, webEvents };
}

/**
 * Starts the issue's main session again from the beginning (I18, the old prepareStart with a session): its policy
 * as the main session's, and its first message with its images sent fresh. The caller stopped its process and waited
 * for it to end. A read-only main session is not started again: retryAsNew opens a new one.
 */
export function retryOnDevice(
  tx: Tx,
  deps: LaunchDeps,
  input: {
    session: SessionRow;
    userId: string;
    timestamp: string;
    claim?: Claim;
    by?: ClientActor;
    quiet: boolean;
  },
): DeviceLaunch {
  const { session, timestamp } = input;
  runOf(tx, session.issueId);
  assertClaudeAllowed(tx, session.deviceId, session.agent);
  const mark = outboxMark(tx);
  const webEvents = [
    ...claimed(tx, session.issueId, input.claim, timestamp),
    ...markIssueRunning(tx, session.issueId, timestamp, {
      source: session.source,
    }),
  ];
  configurePolicy(tx, deps.sessions, session, policyOf(tx, session, deps.backgroundTimeoutMs));
  const images = session.promptImages ?? [];
  const { origin, edited } = firstMark(tx, session);
  const inputId = deps.sessions.send(tx, session.id, session.prompt, {
    fresh: true,
    ...(images.length ? { images } : {}),
    ...(origin === null ? {} : { origin }),
    ...(edited ? { edited: true } : {}),
  });
  webEvents.push(
    ...recordActivity(
      tx,
      {
        issueId: session.issueId,
        sessionId: session.id,
        kind: 'session_started',
        data: {
          name: session.name,
          trigger: 'retry',
          ...(input.by && { by: input.by }),
          agent: session.agent,
          model: session.model,
          effort: session.effort,
        },
      },
      timestamp,
    ).webEvents,
  );
  return { issueId: session.issueId, sessionId: session.id, deviceId: session.deviceId, inputId, mark, webEvents };
}

/**
 * Who made the first message of a session, when the user did not write it (a merge prompt, say), and whether the
 * user changed it: its first input's, as the old module read them off the first item (firstMessageMark). null for
 * the user's, or with none on the timeline.
 */
function firstMark(tx: Tx, session: SessionRow): { origin: MessageOrigin | null; edited: boolean } {
  const items = itemTable(tx, session.id);
  // itemData: on the replica a message's origin is a column of its own, not in its data.
  const first = tx
    .select({ data: itemData(items) })
    .from(items)
    .where(and(eq(items.sessionId, session.id), eq(items.kind, 'user_message')))
    .orderBy(asc(items.id))
    .limit(1)
    .get();
  if (first?.data.kind !== 'user_message') return { origin: null, edited: false };
  return { origin: (first.data.origin as MessageOrigin | undefined) ?? null, edited: first.data.edited === true };
}

/**
 * The retry of an issue whose main session is read only (spec 6BC「重试」): a new session after it, its snapshot the
 * main session's, its first message and images the ones stored, sent as they are; it runs where a new session would.
 */
export function retryAsNew(
  tx: Tx,
  deps: LaunchDeps,
  input: {
    previous: SessionRow;
    placement: Placement;
    userId: string;
    timestamp: string;
    claim?: Claim;
    by?: ClientActor;
    quiet: boolean;
  },
): DeviceLaunch {
  const { previous, placement, timestamp } = input;
  runOf(tx, previous.issueId);
  assertClaudeAllowed(tx, placement.deviceId, previous.agent);
  const mark = outboxMark(tx);
  const session = tx
    .insert(sessions)
    .values({
      id: newId('ses'),
      issueId: previous.issueId,
      previousSessionId: previous.id,
      name: previous.name,
      title: previous.title,
      goal: previous.goal,
      templateId: previous.templateId,
      source: previous.source,
      purpose: previous.purpose,
      deviceId: placement.deviceId,
      agent: previous.agent,
      model: previous.model,
      effort: previous.effort,
      provider: previous.provider,
      claudeCredentialUserId: previous.claudeCredentialUserId,
      role: 'coding',
      cwd: placement.cwd,
      systemAppend: placement.systemAppend,
      sessionNote: previous.sessionNote,
      claudeRuntime: previous.claudeRuntime,
      prompt: previous.prompt,
      promptImages: previous.promptImages,
      planMode: previous.planMode,
      writesCode: previous.writesCode,
      status: 'ended',
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    .returning()
    .get();
  const webEvents = [
    ...claimed(tx, previous.issueId, input.claim, timestamp),
    ...markIssueRunning(tx, previous.issueId, timestamp, {
      source: session.source,
    }),
  ];
  const inputId = openOnDevice(tx, deps, session, {
    text: session.prompt,
    images: session.promptImages ?? [],
    ...firstMark(tx, previous),
  });
  webEvents.push(
    ...recordActivity(
      tx,
      {
        issueId: session.issueId,
        sessionId: session.id,
        kind: 'session_started',
        data: {
          name: session.name,
          trigger: 'retry',
          ...(input.by && { by: input.by }),
          agent: session.agent,
          model: session.model,
          effort: session.effort,
        },
      },
      timestamp,
    ).webEvents,
  );
  return { issueId: session.issueId, sessionId: session.id, deviceId: session.deviceId, inputId, mark, webEvents };
}

/** A session appended to an issue: the old module's Append, without the failed start of a refused verification. */
export interface Append {
  purpose?: 'planning' | 'design';
  designSkills?: boolean;
  name: string | AutoName;
  title: string | null;
  goal?: string | null;
  templateId?: string | null;
  source: SessionSource;
  message: MessageInput;
  selection: AgentSelection;
  placement: Placement;
  planMode: boolean;
  writesCode: boolean;
  claim?: Claim;
  /**
   * Claude being paused does not refuse it: a follow-up whose main session was already stopped for it (review
   * rl-p6-rev8 B1). The session opens; the device holds its start until Claude is clear.
   */
  whilePaused?: true;
  actions: AttentionAction[];
  activity:
    | { kind: 'plan_executed'; data: Pick<ActivityDataByKind['plan_executed'], 'versionId' | 'itemId' | 'version'> }
    | { kind: 'session_started'; data: Pick<ActivityDataByKind['session_started'], 'trigger'> };
}

/**
 * A new session that takes over from previous as the issue's main session (the old prepareAppend): the one executing
 * a plan, merging, rebasing, one the user added, a follow-up. The one it takes over from does not resume or continue
 * by itself any more (its policy off). The caller stopped the process of previous.
 */
export function appendOnDevice(
  tx: Tx,
  deps: LaunchDeps,
  previous: SessionRow,
  append: Append,
  userId: string,
  timestamp: string,
  quiet: boolean,
): DeviceLaunch {
  const { selection, placement } = append;
  requireLiveIssue(tx, previous.issueId);
  if (!append.whilePaused) assertClaudeAllowed(tx, placement.deviceId, selection.agent);
  const main = findSessionOfIssue(tx, previous.issueId)!;
  for (const id of new Set([previous.id, main.id]))
    configurePolicy(tx, deps.sessions, requireSession(tx, id), NO_POLICY);
  const earlier = sessionsOfIssue(tx, previous.issueId);
  const name = typeof append.name === 'string' ? append.name : nextName(earlier, append.name);
  const goal = append.goal ?? null;
  const first = composeLaunch({
    message: append.message,
    system: systemInput(
      tx,
      userId,
      previous.issueId,
      placement.systemAppend,
      {
        name,
        title: append.title,
        goal,
        deviceId: placement.deviceId,
        cli: deps.cli(tx, placement.deviceId),
        source: append.source,
        planMode: append.planMode,
        cwd: placement.cwd,
      },
      earlier,
    ),
  });
  const runtime = newSessionClaudeRuntime(
    tx,
    userId,
    runOf(tx, previous.issueId).claudeRuntimeOverride,
    selection.agent,
  );
  const mark = outboxMark(tx);
  const session = tx
    .insert(sessions)
    .values({
      id: newId('ses'),
      issueId: previous.issueId,
      previousSessionId: previous.id,
      name,
      title: append.title,
      goal,
      templateId: append.templateId ?? null,
      source: append.source,
      purpose: append.purpose ?? null,
      deviceId: placement.deviceId,
      agent: issueAgent(selection.agent),
      model: selection.model,
      effort: selection.effort,
      provider: selection.agent === 'claude' ? (selection.provider ?? 'subscription') : null,
      claudeCredentialUserId: selection.provider === 'api' ? userId : null,
      role: 'coding',
      cwd: placement.cwd,
      systemAppend: placement.systemAppend,
      sessionNote: first.sessionNote,
      claudeRuntime:
        append.purpose === 'design' && designSkillsOn(selection.agent, append.designSkills ?? false)
          ? withDesignSkills(runtime)
          : runtime,
      prompt: first.text,
      planMode: append.planMode,
      writesCode: append.writesCode,
      status: 'ended',
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    .returning()
    .get();
  const webEvents = [
    ...claimed(tx, session.issueId, append.claim, timestamp),
    ...markIssueRunning(tx, session.issueId, timestamp, { source: session.source }),
  ];
  const inputId = openOnDevice(tx, deps, session, {
    text: first.text,
    images: [],
    origin: first.origin ?? null,
    edited: first.edited,
  });
  const anchor = { issueId: session.issueId, sessionId: session.id };
  const snapshot = { agent: session.agent, model: session.model, effort: session.effort };
  webEvents.push(
    ...(append.activity.kind === 'plan_executed'
      ? recordActivity(
          tx,
          { ...anchor, kind: 'plan_executed', data: { ...append.activity.data, ...snapshot } },
          timestamp,
        )
      : recordActivity(
          tx,
          { ...anchor, kind: 'session_started', data: { name: session.name, ...append.activity.data, ...snapshot } },
          timestamp,
        )
    ).webEvents,
    ...answered(tx, session, append.actions, quiet, timestamp),
  );
  return { issueId: session.issueId, sessionId: session.id, deviceId: session.deviceId, inputId, mark, webEvents };
}

/**
 * The session that executes a version of the plan, after previous (the old prepareExecution): the version says which
 * session carries it out. sourceId: the session that submitted it, null once deleted.
 */
export function executeOnDevice(
  tx: Tx,
  deps: LaunchDeps,
  input: {
    previousId: string;
    sourceId: string | null;
    version: IssueItemVersionRow;
    userId: string;
    timestamp: string;
    selection: AgentSelection;
    placement: Placement;
    claim?: Claim;
    quiet: boolean;
  },
): DeviceLaunch {
  const previous = requireSession(tx, input.previousId);
  const source = input.sourceId === null ? null : requireSession(tx, input.sourceId);
  const { version, placement } = input;
  if (source) requireMainDevice(tx, source);
  const transcript = source ? factsOf(tx, source).transcriptPath : null;
  const launch = appendOnDevice(
    tx,
    deps,
    previous,
    {
      name: 'execution',
      title: planTitle(version.content) ?? runOf(tx, previous.issueId).title,
      source: 'execute',
      message: executeInput(tx, input.userId, runOf(tx, previous.issueId), version.content, transcript),
      selection: input.selection,
      placement,
      planMode: false,
      writesCode: true,
      claim: input.claim,
      actions: ['execute'],
      activity: {
        kind: 'plan_executed',
        data: { versionId: version.id, itemId: version.issueItemId, version: version.version },
      },
    },
    input.userId,
    input.timestamp,
    input.quiet,
  );
  const executed = updateVersion(tx, version.id, { executionSessionId: launch.sessionId }, input.timestamp);
  return { ...launch, webEvents: [executed, ...launch.webEvents] };
}
