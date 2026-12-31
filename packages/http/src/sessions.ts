// Sessions and their timeline (the session view): items the web renders without knowing the
// agent's message format.
// kb/docs/glossary.md lists the values of the types here: a change goes there in the same commit.

import type { VerificationVerdict, SessionVerification } from './verification.ts';
import type { AttentionReason, StartResult } from './issues.ts';
import type { ClaudeRuntime } from './claude-runtime.ts';
import type { ClaudeProvider } from './claude-api.ts';
import type { AgentId, Open } from './common.ts';
import type { SubmissionKind } from './submissions.ts';
import type { PlanReview } from './items.ts';
import type { PermissionDecision, RequestAnswer, RequestBody } from './requests.ts';

export type SessionPurpose = 'planning' | 'design' | 'default';

export type SessionStatus = 'starting' | 'running' | 'interrupted' | 'ended' | 'failed';

/**
 * Why the agent tries its request to the model again. unreachable: nothing answered (no network, a proxy that does not
 * let it through). overloaded: the model has no room now. error: the model's service answered with an error.
 */
export type RetryCause = 'unreachable' | 'overloaded' | 'error';

/**
 * API 176: in its turn the agent gets no answer from the model and tries again by itself; gone with the model's next
 * answer or the turn's end. since: its first report of it. Codex and Pi say so.
 */
export interface SessionRetry {
  cause: Open<RetryCause>;
  since: string;
}

/**
 * Why a session was made, which is what the server's rules look at; its name is only shown.
 * start: the issue's first session, retries included. execute: executing a plan. merge: merging a
 * worktree issue. rebase: rebasing a worktree issue's task branch onto its target, then working on
 * there. manual: the user added it (新建会话). summary: a side agent the server started to
 * find where another session wrote its summary; such a session is never one of the issue's
 * sessions, so a client does not meet it there. verification: the server started it to check the
 * work against the issue's acceptance criteria, after a session asked for verification.
 */
export type SessionSource =
  | 'start'
  | 'execute'
  | 'merge'
  | 'rebase'
  | 'manual'
  | 'summary'
  | 'report'
  | 'review'
  | 'verification';

/**
 * Where finding a session's summary stands. locating: a side agent is looking for the file.
 * found: the file was read. not_found: the side agent found none; vibench never writes one in its
 * place. failed: the device was offline, the side agent failed or the file could not be read
 * (`error`).
 */
export type SummaryStatus = 'locating' | 'found' | 'not_found' | 'failed';

/**
 * The summary a session wrote itself, e.g. the file the kb skill writes under kb/sessions/, read into
 * vibench. Looked for when a newer session takes over from the session, when its issue is accepted
 * or cancelled (the main session's), and when the user asks for it; once its file is known, a later
 * look reads that file again.
 */
export interface SessionSummary {
  status: Open<SummaryStatus>;
  /** The file, relative to the session's working directory; null while none is known. */
  path: string | null;
  /** The file's text exactly as read, cut off after 256 KB (`truncated`); null until it is read. */
  text: string | null;
  /**
   * The first sentence of `text`, for the session card and the agent's command line, worked out
   * by the server (one rule, kb/docs/server-api.md "会话的总结"); null while there is no text or
   * the text holds nothing to show.
   */
  firstSentence: string | null;
  truncated: boolean;
  /** When the file was last read. */
  readAt: string | null;
  /** The raw error of the failure, to be shown as is; null unless failed. */
  error: string | null;
}

/** The user is needed: a blocking question, a plan to review, or another blocking request. */
export type WaitingForUser = 'question' | 'plan' | 'other' | null;

export interface UsageLimitView {
  phase: 'waiting' | 'continuing';
  hitAt: string;
  resetsAt: string | null;
  window: string | null;
  continueAt: string | null;
  manualReason: 'beyond_horizon' | 'reset_unknown' | 'rearm_cap' | 'cancelled' | 'halted' | null;
}

/** The persisted result of the latest applied Reporter report; null for older reports. */
export type ReportOutcome =
  | { verdict: VerificationVerdict }
  | { attention: Open<AttentionReason> }
  | { followUp: Open<'review' | 'verification'> }
  | { merge: Open<'pending' | 'done' | 'kept'>; attention?: Open<AttentionReason> };

/** The latest applied report for a single turn, keyed by its turn_end timeline item. */
export interface TurnReport {
  id: string;
  turnItemId: number;
  development: Open<'done' | 'unfinished' | 'none'> | null;
  verification: Open<'done' | 'none'>;
  verdict: VerificationVerdict | null;
  confirmItems: string[];
  conclusion: string;
  outcome: ReportOutcome | null;
  followUpAt: string | null;
  /** When this report was applied. */
  at: string;
  submissions: { id: string; kind: SubmissionKind; number: number }[];
}

export interface Session {
  /** The session's configured provider, null for Codex and sessions predating provider snapshots. */
  provider: Open<ClaudeProvider> | null;
  /** The authentication source reported by Claude, when available. */
  authSource: string | null;
  authMismatch: boolean;
  deviceId: string;
  delivery: BranchDelivery | null;
  systemAppend: string | null;
  usageLimit: UsageLimitView | null;
  id: string;
  issueId: string;
  /**
   * The session this one took over from: the planning session, for the session that executes its
   * plan; null otherwise.
   */
  previousSessionId: string | null;
  status: Open<SessionStatus>;
  /**
   * One line of at most 24 characters, shown as is and never translated. Given when the session is
   * made and never changed: planning or execution for an issue's first session (by plan mode),
   * execution for executing a plan, merge for merging, the user's own for a session they added, or
   * for one they left unnamed the server's: the template's type in the issue, numbered (design,
   * design-1…). Names can repeat. No rule looks at it (see `source`).
   */
  name: string;
  /**
   * One line saying what the session does. The built-in flows give the issue's title, the plan's
   * title or "合并 <branch> 到 <target>"; a session added from the new-session form has none until its
   * Reporter writes one from its Goal; the user can change it. null: a client shows the Goal (its
   * first 100 characters as one line), else the first non-blank line of the first message, cut at CRLF,
   * LF, CR, U+2028 and U+2029 (kb/docs/server-api.md「name、title、source 与回合数」).
   */
  title: string | null;
  /**
   * 会话 Goal: what the user said, in the new-session form, this session is for, exactly as written
   * (several lines possibly, at most 2000 characters). null for every other session and for those from
   * before it. Shown in place of a missing title, its first 100 characters as one line.
   */
  goal: string | null;
  source: Open<SessionSource>;
  /** Snapshotted purpose; null for historical and unclassified sessions. */
  purpose: SessionPurpose | null;
  /**
   * 改代码: whether the session counts as changing code, which holds the main branch for a main-branch
   * issue. Snapshotted when it is made; false for every manual session from before it.
   */
  writesCode: boolean;
  /**
   * The session note (会话说明) added to the agent's system instructions: which issue, which session
   * this is, where the earlier ones are recorded. Rendered once when the session was made and kept,
   * so a resume or retry sends the same text. null for sessions from before session notes.
   */
  sessionNote: string | null;
  /** How many turns of this session have ended (its `turn_end` items). */
  turns: number;
  /** The summary the session wrote; null while nobody has looked for one. */
  summary: SessionSummary | null;
  /** The latest attempt to report this session's turn. */
  report: {
    status: 'reporting' | 'reported' | 'failed';
    /** The turn_end item of this attempt, null if its turn cannot be located. */
    turnItemId: number | null;
    error: string | null;
    conclusion: string | null;
    at: string;
    /**
     * Fields of the latest applied report, retained while a new attempt is reporting or failed.
     * id: that report's id, null when the session has none applied.
     */
    id: string | null;
    development: Open<'done' | 'unfinished' | 'none'> | null;
    verification: Open<'done' | 'none'> | null;
    verdict: VerificationVerdict | null;
    confirmItems: string[];
    outcome: ReportOutcome | null;
    followUpAt: string | null;
    /** The submissions that report wrote, in the order it wrote them; [] when it wrote none. */
    submissions: TurnReport['submissions'];
  } | null;
  /**
   * The latest verification this session submitted that was not voided: its verdict and its number
   * (第 N 次). null until it submitted one.
   */
  verification: SessionVerification | null;
  /** The latest Code Review a Code Review session submitted: its number (第 N 次). null otherwise. */
  review: { number: number; submittedAt: string } | null;
  /** The agent is working: a turn is in progress, or background tasks are running. */
  busy: boolean;
  /** null for a session that can only be read. */
  retrying: SessionRetry | null;
  /**
   * The server stopped the session's background tasks because they still ran `minutes` after its
   * turn ended (null for stops recorded before the minutes were kept), and the user has not given the
   * session any input since. null otherwise. The Web warns about it over 待你处理; it changes nothing
   * about how the session's turns settle.
   */
  backgroundStop: { at: string; minutes: number | null; tasks: { taskId: string; description: string }[] } | null;
  /** Worked out from the session's valid pending requests. */
  waitingForUser: WaitingForUser;
  /** The pending blocking question, even outside the latest timeline page. */
  waitingRequestId: string | null;
  planMode: boolean;
  /** The configuration the session was started with. */
  agent: Open<AgentId>;
  agentSessionId: string | null;
  /** null for sessions from before the agent selection: unknown, never made up. */
  model: string | null;
  effort: string | null;
  /** The model the agent reported using; it does not change `model`. */
  observedModel: string | null;
  /**
   * The Claude runtime the session was made with: the account's, changed by the issue's override at
   * that moment. Retries and resumes keep it. null for Codex sessions and for Claude sessions from
   * before it, which run the way they always did; never made up.
   */
  claudeRuntime: ClaudeRuntime | null;
  /**
   * How full the agent's context is, as a whole percent of its model's context window, worked out
   * by the server the way the agent's own terminal shows it (Claude: the status line; Codex:
   * "Context N% used", which leaves out Codex's fixed baseline). Kept after the session ends. null
   * while it is not known: sessions from before it, a Claude session before its first turn has
   * ended, after a compaction or /clear until the agent's next call.
   * The rules: kb/docs/server-api.md "会话的 context 占用".
   */
  contextUsage: { percent: number; usedTokens: number; cacheTtlMinutes: number } | null;
  promptCacheExpiresAt: string | null;
  compaction: SessionCompaction | null;
  /** The last stored event's sequence number. */
  lastSeq: number;
  endReason: string | null;
  exitCode: number | null;
  errorMessage: string | null;
  /** Raw error text, to be shown as is. */
  errorDetail: string | null;
  /** Always false for a session of an ended issue. */
  canResume: boolean;
  /**
   * Interrupted with its dispatcher while the agent was not at work (waiting on the user, or idle),
   * or its process released by the server (idle past the time limit, or the user's release): the
   * server does not resume it on its own (暂停连接). The user's next answer, review or message
   * resumes it, the message going along.
   */
  paused: boolean;
  /**
   * Not null: the session can only be read. 'legacy': made before issue sessions ran through the
   * session package; 'dead': its device no longer has it (the device's session store was lost, or it
   * refused to open it). To go on, a new session is made in the same issue.
   */
  readOnly: Open<'legacy' | 'dead'> | null;
  /**
   * Inputs taken but not on the timeline yet: on their way to the device, or failed before they got
   * there. [] when there are none.
   */
  pendingInputs: PendingInput[];
  createdAt: string;
  /** Later with every change, also within one millisecond. A copy with an earlier one is older than the one held. */
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

/**
 * POST /api/issues/:id/sessions, which answers with a StartResult: a session added to a started
 * issue that takes over as its main session, where the main session runs. `name`: one line of at
 * most 24 characters, kept as written; left out, the server names it after the template
 * (kb/docs/server-api.md「新建会话」). `goal`: what the session is for, not blank, at most 2000
 * characters, kept as written (else 422 invalid_session_goal). `prompt`: the first message, sent
 * exactly as written and shown as the user's; the form keeps the Goal paragraph in it, the server
 * does not look. `templateId`: the template the form started from. The agent selection is chosen
 * like for executing a plan. `planMode`: start in plan mode, off when left out. interrupt: the main
 * session is at work and the user agreed to stop it.
 */
export interface CreateSessionInput {
  name?: string;
  /**
   * @deprecated Since API 74 a new session gets no title from its request: the Reporter writes one
   * from its Goal. Still accepted (one line of at most 200) and ignored.
   */
  title?: string | null;
  goal: string;
  /**
   * `blank` (空白), a built-in template's id (planning, design, rework, verification, review) or the
   * user's own (`stp_` and the 26-character ULID the server gave it; one whose template is gone is
   * still taken). It agrees with `kind` and `purpose` (API 75): `verification` and `review` come with
   * that kind, `planning` and `design` with that purpose, the others with neither; otherwise 400
   * invalid_request. Kept on the session, so it is known after the template is deleted; the
   * numbering of names left out counts by it.
   */
  templateId: string;
  prompt: string;
  agent: AgentId;
  provider?: ClaudeProvider | null;
  model: string;
  effort?: string | null;
  /** A checking session; cannot be combined with planMode: true. */
  kind?: 'verification' | 'review';
  /**
   * The planning or design template; cannot be combined with kind. design cannot be combined with
   * planMode: true either (422).
   */
  purpose?: 'planning' | 'design';
  /**
   * Only with purpose design (else 400): whether the session carries the design skills, which takes
   * effect with Claude only. Left out: the issue's design skills setting.
   */
  designSkills?: boolean;
  planMode?: boolean;
  interrupt?: boolean;
  /**
   * 改代码（占用主分支）: only for a session without kind and purpose, outside plan mode (else 400).
   * Left out: false. A verification always writes code.
   */
  writesCode?: boolean;
  /** For a session that writes code where others hold the place: wait for it (see ExecutePlanInput). */
  queue?: boolean;
  /** Start it although others hold the place. */
  acknowledgeMainBusy?: boolean;
}

/**
 * PATCH /api/sessions/:id, which answers with `{ session }` and pushes session.updated. A blank
 * title counts as null: back to showing the Goal, else the first non-blank line of the first message.
 */
export interface UpdateSessionInput {
  title: string | null;
}

/** Last task branch observed on the project's master; time is the Git commit time. */
export interface BranchDelivery {
  branch: string;
  commit: string;
  committedAt: string;
}

// ---- the timeline ----

export interface ItemBase {
  /** Grows with arrival order and doubles as the pagination cursor. */
  id: number;
  sessionId: string;
  /** The event the item was derived from; null for items the server created itself. */
  seq: number | null;
  /** The stored turn for an `as_` session item, or null when unassigned. Issue session items omit it. */
  turn?: number | null;
  /**
   * The version of a plan this item is the request of (an ExitPlanMode whose plan can be read);
   * null on every other item. Set once; null again once the user deleted the plan. Servers from
   * before the plan review do not send it.
   */
  issueItemVersionId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * unknown: nobody knows whether the agent got the message, e.g. the server restarted while it was on
 * its way, the command timed out or the connection dropped; `error` says so.
 */
export type Delivery = 'pending' | 'delivered' | 'failed' | 'unknown';

/**
 * Who put a message together when the user did not write it as it stands: the server telling the
 * agent to carry on after the dispatcher restarted (auto_resume), or passing on the user's answer
 * to a question (question_answer) or annotations on a plan (plan_review) that the agent no longer
 * waits for, or rendering the merge prompt as the first message of a merge session (merge), or the
 * rebase prompt as the first message of a rebase session (rebase), or the verification prompt as the first message of a verification session (verification), or telling the agent
 * that its background tasks ran too long after its turn ended and were stopped (background_timeout), or asking
 * a Coordinator's Worker what shows that its background tasks get on (coordinator_wait_check), or giving its
 * deputy a group of Questions (coordinator_questions, API 200).
 */
export type MessageOrigin =
  | 'planning'
  | 'design'
  | 'execute'
  | 'auto_resume'
  | 'question_answer'
  | 'plan_review'
  | 'usage_limit_auto'
  | 'usage_limit_manual'
  | 'merge'
  | 'rebase'
  | 'review'
  | 'verification'
  | 'background_timeout'
  | 'coordinator_batch'
  | 'coordinator_router'
  | 'coordinator_worker'
  | 'coordinator_first_input'
  | 'coordinator_brief'
  | 'coordinator_handback'
  | 'coordinator_wait_check'
  | 'coordinator_questions'
  | 'coordinator_btw';

/** unfinished: the call never got to the end, e.g. its turn, process or session ended or the user interrupted it. */
export type ToolCallState = 'running' | 'done' | 'error' | 'unfinished';

/** answered: the user's answer has reached the agent. cancelled: it can no longer be answered, e.g. the turn was interrupted. */
export type RequestState = 'pending' | 'answered' | 'cancelled';

export type TurnOutcome = 'completed' | 'interrupted' | 'error' | 'usage_limit';

/** What was sent to the agent as a message, the first one of a start included. */
export type UserMessageItem = ItemBase & {
  kind: 'user_message';
  text: string;
  delivery: Open<Delivery>;
  error?: string;
  /** Only on a message of the server's making. Such a message is not shown as the user's. */
  origin?: Open<MessageOrigin>;
  /** Only with an origin: the user changed the server's text in the merge or rebase dialog before it was sent. */
  edited?: boolean;
};

/** The agent's text, markdown. */
export type AssistantTextItem = ItemBase & { kind: 'assistant_text'; text: string };

/** A tool call folded into one line. `summary` is its key parameter, e.g. the file path or the command. */
export type ToolCallItem = ItemBase & {
  kind: 'tool_call';
  toolUseId: string;
  name: string;
  summary: string;
  state: Open<ToolCallState>;
};

/** The agent waits for the user: a question, a plan, or another request. */
export type RequestItem = ItemBase & {
  kind: 'request';
  request: RequestBody;
  /** What the user submitted and has not reached the agent yet. Kept when sending fails. */
  submission?: RequestAnswer | PlanReview;
  requestId: string;
  toolName: string;
  /**
   * The tool call the agent asked with (its `ToolCallItem.toolUseId`). The web shows that call by
   * this request when the user handled it and the call got no result (a plan executed, a detached
   * request answered). null when the agent did not say (the Reporter's plan, a Codex request
   * without an item).
   */
  toolUseId: string | null;
  state: Open<RequestState>;
  /** As the agent sent it. A plan's text is in it (`plan`), and stays in it. */
  input: Record<string, unknown>;
  /**
   * A question's answer, once answered. Answered without one: the answer reached the agent while the
   * server was restarting, and what it was is not kept. A plan's request carries none: its review
   * and what became of it are on its version (`issueItemVersionId`).
   */
  answer?: RequestAnswer;
  /** A permission request's decision, once it reached the agent. */
  decision?: PermissionDecision;
  /**
   * The process that asked went away with a restart of the dispatcher, but the request still
   * waits for the user: it is answered like any other, and the server passes the answer on to
   * the agent as a message. Not a permission: the tool call it asked about went away with the
   * process, so it can no longer be decided, and closes as continued once the session goes on.
   */
  detached?: boolean;
  /** A continued permission or historical question, a user cancellation, or a replacement by a new question. */
  closedReason?: 'continued' | 'user' | 'superseded';
  answerDelivery?: 'pending' | 'failed' | 'unknown';
};

export type TurnEndItem = ItemBase & {
  limit?: { resetsAt: string | null; window: string | null };
  kind: 'turn_end';
  outcome: Open<TurnOutcome>;
  subtype: string;
  durationMs?: number;
  numTurns?: number;
  errorText?: string;
  /**
   * The turn completed while background tasks of the agent still ran, so its work is not settled
   * yet: a later turn's report covers it too. Dropped once it is settled.
   */
  backgroundPending?: boolean;
};

/**
 * The server stopped background tasks of the session. orphan: a sub agent that has ended left the
 * task running, nobody waits for its result (stopped once the main turn is over). timeout: the tasks
 * still ran `minutes` after the turn ended; the server tells the agent so in a message of its own
 * (origin background_timeout). Each task as the agent described it, cut to its first line.
 */
export type BackgroundStoppedItem = ItemBase & {
  kind: 'background_stopped';
  reason: Open<'orphan' | 'timeout'>;
  /** timeout only: how long the tasks were waited for, the server's limit. */
  minutes?: number;
  tasks: { taskId: string; description: string }[];
};

/** The agent is ready. `resumed`: this was a resume. */
export type SessionStartedItem = ItemBase & {
  kind: 'session_started';
  resumed: boolean;
  model?: string;
  permissionMode?: string;
};

export type SessionEndedItem = ItemBase & {
  kind: 'session_ended';
  reason: string;
  exitCode?: number | null;
  errorText?: string;
  errorMessage?: string;
  errorDetail?: string;
};

/** The user pressed interrupt. `error`: the raw text of why the interrupt failed. */
export type InterruptItem = ItemBase & { kind: 'interrupt'; error?: string };

/**
 * The process went with the dispatcher. `halted`: Claude's guard stopped it, resumed by hand once
 * the guard is lifted. `paused`: the agent was not at work, so the server keeps it paused (暂停连接)
 * until the user's next answer, review or message, which resumes it.
 *
 * `pausedBy`, only with `paused`: the server released the process, not the dispatcher's restart.
 * `idle`: the session was idle longer than the time limit, `idleMinutes` (the limit then);
 * `manual`: the user released it. Absent: the dispatcher went away with the process.
 */
export type SessionInterruptedItem = ItemBase & {
  kind: 'session_interrupted';
  reason?: 'halted' | 'paused';
  pausedBy?: PausedBy;
  idleMinutes?: number;
};

/** Who released a paused session's process: the idle time limit, or the user. */
export type PausedBy = 'idle' | 'manual';

/** An event that broke the protocol stands here. Its original stays with the raw events. */
export type UnrenderableEventItem = ItemBase & { kind: 'unrenderable_event' };

/**
 * The agent's context was cleared here (Claude's /clear): it goes on in a new conversation and does
 * not remember what is above. Not a step of a turn.
 */
export type ContextClearedItem = ItemBase & { kind: 'context_cleared' };

/** The context is being compacted since then. No message is taken meanwhile (409 session_compacting). */
export interface SessionCompaction {
  since: string;
}

/** A message the server took that is not on the session's timeline. */
export interface PendingInput {
  inputId: string;
  text: string;
  /** null for the user's own words. */
  origin: Open<MessageOrigin> | null;
  createdAt: string;
  /** waiting: it goes as soon as the device takes it. failed: it did not get there; error says why. */
  state: 'waiting' | 'failed';
  error: string | null;
}

export type CompactResult = { session: Session; startError: StartResult['startError'] };
/**
 * POST /api/sessions/:id/messages. `item` is the message on the timeline; `pending`: it was taken but
 * its item did not appear in time, and `session.pendingInputs` holds it.
 */
export type SendMessageResult =
  | { item: UserMessageItem; inputId?: string }
  | { item: null; pending: true; inputId: string; session: Session };

export interface CompactionData {
  kind: 'compaction';
  state: 'running' | 'done' | 'failed';
  trigger: 'manual' | 'auto' | null;
  preTokens: number | null;
  postTokens: number | null;
  durationMs: number | null;
  hasSummary?: true;
  error?: string;
}
export type CompactionItem = ItemBase & CompactionData;

export type AuthMismatchItem = ItemBase & {
  kind: 'auth_mismatch';
  provider: Open<ClaudeProvider>;
  authSource: string;
};

export type KnownItem =
  | AuthMismatchItem
  | CompactionItem
  | UserMessageItem
  | AssistantTextItem
  | ToolCallItem
  | RequestItem
  | TurnEndItem
  | SessionStartedItem
  | SessionEndedItem
  | InterruptItem
  | UnrenderableEventItem
  | SessionInterruptedItem
  | BackgroundStoppedItem
  | ContextClearedItem;

/** An item of a kind a client built before it does not know. */
export type UnknownItem = ItemBase & { kind: string; [field: string]: unknown };

export type Item = KnownItem | UnknownItem;

export interface ToolResult {
  text: string;
  /** The part beyond 64 KiB is cut off. */
  truncated: boolean;
}

/** Only returned when a single item is read. */
export interface ItemDetail {
  summary?: string;
  /** The tool's full input. */
  input?: Record<string, unknown>;
  result?: ToolResult;
  /** The input and the result are past their days and gone (StorageItem.detailKeepDays); neither is there then. */
  cleared?: true;
}

export type ItemWithDetail = Item & { detail: ItemDetail | null };

export interface ItemPage {
  /** Oldest first. */
  items: Item[];
  /** There is more in the direction that was asked for: older by default and with before, newer with after. */
  hasMore: boolean;
  /**
   * How many turns of the session come before the first one the page shows content of; 0 for an
   * empty page. A block ends with a `turn_end`, `session_ended` or `session_interrupted` (the web's
   * `endsBlock`); it is a turn when it holds more than its end, the session getting ready and
   * interrupts, such as a message or a step of claude's (the web's `isTurn`). A page that begins
   * with what is left of a turn after its last message or step counts that turn here too: the web
   * draws such a tail as lines, not as a turn.
   */
  turnsBefore: number;
}
