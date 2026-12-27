import type { ClaudeProvider } from '@vibench/http';
import type { AgentId, BuiltinTools, ClaudeRuntime, ClaudeTools, SessionImage } from '@vibench/protocol';
import type { RetryCause, TurnOutcome } from '@vibench/http';
import type { BackgroundStop, SessionPolicy } from './schema.ts';

// The package's own types: what a session is opened with, the state of an input, the events it hands
// to its users and what it reads out. kb/plans/coordinator/sessions-package.md.

export type SessionStatus = 'starting' | 'running' | 'ended';

/**
 * Why a session's process is gone. stopped: its user stopped it. lost: nobody asked, it went with
 * the Dispatcher or exited by itself. failed: it ended with an error or was killed, or its start
 * failed. halted: Claude was paused. released: the package stopped it after it was idle long enough.
 */
export type EndReason = 'stopped' | 'lost' | 'failed' | 'halted' | 'released';

/** What a run's start is: the session's first, harness's resume of it, or a new harness session in its place. */
export type StartKind = 'first' | 'resume' | 'fresh';

/**
 * The words the package sends on its own (kb/plans/coordinator/sessions-recovery.md「使用者选的一个开关」),
 * given when the session is opened: null is off. resume: after the process was lost or halted while at
 * work; textWithLost when background tasks went with it, its {count} the number of them. continue: when a
 * usage limit's wait is over.
 */
export interface AutoInput {
  resume: { text: string; textWithLost: string; origin: string };
  continue: { text: string; origin: string };
}

/** The Agent tries its request to the model again: since its first report of it after the model last answered. */
export interface SessionRetry {
  cause: RetryCause;
  since: string;
}

/** A device the session's start or input cannot reach: offline (or its Dispatcher going away), or Claude paused there. */
export type Unreachable = 'device_offline' | 'claude_halted';

/** Why a recovery did not happen. */
export type RecoveryFailedReason =
  | 'auto_resume_off'
  | 'resumed_recently'
  | 'start_failed'
  | 'start_timeout'
  | 'mcp_not_connected';

/** The last recovery that did not happen; cleared once a start succeeds. */
export interface RecoveryFailure {
  at: string;
  reason: RecoveryFailedReason;
  /** Whether the same session can be tried again (by an input); false: it is dead. */
  retryable: boolean;
  error: SessionError | null;
  /** The user's inputs that failed with it (their ids). */
  inputs: string[];
}

/**
 * Why a usage limit's wait needs a person: the package does not continue on its own. cancelled: its user said so
 * (configure's quota 'manual'); halted: Claude was paused while it waited, and the session's afterHalt is 'wait'.
 */
export type ManualReason = PlanManualReason | 'cancelled' | 'halted';

/** The reasons a plan itself gives (planWait): what a turn's end carries. */
export type PlanManualReason = 'reset_unknown' | 'beyond_horizon' | 'rearm_cap';

/** The plan of a usage limit's wait, as turn_ended carries it. */
export interface UsageLimitPlan {
  resetsAt: string | null;
  continueAt: string | null;
  manual: boolean;
  manualReason: PlanManualReason | null;
  rearms: number;
}

/** What a session waits for, the most pressing first: the usage limit, then a device it cannot reach. */
export interface SessionWait {
  kind: 'usage_limit' | Unreachable;
  since: string;
  /** The usage limit's continueAt; null otherwise or when a person has to. */
  until: string | null;
  manual: boolean;
  manualReason: ManualReason | null;
}

/**
 * An input's delivery. queued: not handed to the runner yet. sending: handed, no result. delivered:
 * the harness took it. failed. unknown: it may or may not have arrived. The contract's Delivery maps
 * queued and sending to pending.
 */
export type Delivery = 'queued' | 'sending' | 'delivered' | 'failed' | 'unknown';

/** What made a session go quiet: the turn ended, its background tasks ran out, an input failed or became unknown. */
export type SettleCause = 'turn_end' | 'background' | 'input';

export type OutboxKind =
  | 'started'
  | 'start_failed'
  | 'turn_ended'
  | 'settled'
  | 'ended'
  | 'input_failed'
  | 'input_unknown'
  | 'waiting'
  | 'resumed'
  | 'recovered'
  | 'recovery_failed'
  | 'request'
  | 'request_closed'
  | 'input_delivered'
  | 'turn_began'
  | 'interrupt_answered';
/** waiting: not to be delivered yet (git, the replay); ready; consumed by its user; void: never to be delivered. */
export type OutboxState = 'waiting' | 'ready' | 'consumed' | 'void';

/** An MCP server of the host's: the path on the host's server, put together with the device's address on every start (K21). */
export interface McpServerOption {
  name: string;
  path: string;
  /** Not connected after the start: the start has failed. */
  required?: boolean;
}

/** How the session runs, sent the same on every start (session.start's options of protocol v23). */
export interface LaunchOptions {
  systemPrompt?: string;
  systemAppend?: string;
  mcpServers?: McpServerOption[];
  mcpStrict?: boolean;
  builtinTools?: BuiltinTools;
  loadSettings?: boolean;
  interactive?: boolean;
  ensureCwd?: boolean;
  claudeRuntime?: ClaudeRuntime;
  claudeTools?: ClaudeTools;
  /** Start in plan mode, and again on every resume (issue-on-sessions.md 问题 2「请求」). */
  planMode?: boolean;
  /**
   * What becomes of the Agent's requests. 'decline' (absent, the Coordinator's): every one is declined. 'ask':
   * questions and plans wait for the session's user (answer), permissions are allowed by the device, the ones
   * nobody can answer are declined. Not with interactive false, which switches the questions and plans off.
   */
  requests?: 'decline' | 'ask';
  /**
   * What the Agent may do (issue-on-sessions.md 问题 2「启动」): 'full' (absent), every tool; 'read', the read-only
   * tools; 'read_with_cli', those and the command line cli names, with the fixed read-only git rules.
   */
  permissions?: SessionPermissions;
  /** The one command line a read_with_cli session may run. */
  cli?: string;
  /** The process gets VIBENCH_URL, VIBENCH_SESSION and VIBENCH_SESSION_AUTH (the host's cliCredential). */
  cliEnv?: boolean;
  /** A failed start or recovery only ends the session: it is never dead (I18). */
  retryStart?: boolean;
}

export type SessionPermissions = 'full' | 'read' | 'read_with_cli';

/** send's options apart from the internal ones. */
export interface SendOptions {
  origin?: string;
  inputId?: string;
  /**
   * Claude accepts images on any input. Codex takes them on the first input or one with fresh
   * and refuses them later (images_refused).
   */
  images?: SessionImage[];
  /**
   * An ended session starts over (I18): what its last run left is cleared in the same transaction, then the input
   * goes in as any. A session not ended refuses it (session_not_ended).
   */
  fresh?: boolean;
  /** With an origin: the user changed the text the host wrote before it was sent. Kept on the item as edited. */
  edited?: boolean;
}

/**
 * The user's answer to a request (issue-on-sessions.md 问题 2「回答」). inputId: its key, and the input's id when it
 * goes as a message. native: the reply in the Agent's own terms, null for a request without one. message: what is
 * sent instead when the process no longer has the request (interrupt: the turn is interrupted first), null for one
 * only its process decides (a permission). submission: what the user handed in, kept on the request's item as it is.
 */
export interface RequestReply {
  inputId: string;
  native: Record<string, unknown> | null;
  message: { text: string; origin: string; interrupt: boolean } | null;
  submission: Record<string, unknown>;
}

export interface OpenOptions {
  /** The session's id, given by the server's proxy (D5); the package makes one otherwise. */
  id?: string;
  owner: string;
  deviceId: string;
  cwd: string;
  agent: AgentId;
  provider?: ClaudeProvider | null;
  claudeCredentialUserId?: string | null;
  model?: string | null;
  effort?: string | null;
  launch?: LaunchOptions;
  /** Look at git at each turn's end (default true). */
  observeGit?: boolean;
  /** What the package sends on its own; off (null) by default. */
  autoInput?: AutoInput | null;
  /** What else the server decides for it (SessionPolicy); what is left out is the default (afterHalt 'resume', tasks null). */
  policy?: Partial<SessionPolicy>;
}

/**
 * configure's patch: the policy's items it names (autoInput included); the current usage wait made manual or ended
 * (quota); the requests still waiting withdrawn as at a stop by its user (requests). The last two are what an Issue
 * going to To Merge asks (B8b 决定 26).
 */
export interface ConfigurePatch extends Partial<SessionPolicy> {
  autoInput?: AutoInput | null;
  quota?: 'manual' | 'end';
  requests?: 'withdraw';
}

/** An end's or a failed start's facts as they were reported, for people to read. */
export interface SessionError {
  /** A command's error code, for a failed start. */
  code?: string;
  /** The protocol's reason of session.ended. */
  nativeReason?: string;
  exitCode?: number | null;
  message?: string;
  detail?: string;
}

/**
 * What was so when the process went away (kb/plans/coordinator/sessions-package.md「进程没了时的快照」). The
 * inputs are named by their ids (D10), as everywhere in the events.
 */
export interface LastEnd {
  runSeq: number;
  at: string;
  /** In a turn, background tasks running, inputs taken and not handled, or settling after the tasks ran out. */
  wasWorking: boolean;
  /** Tasks the harness no longer follows: their detached processes need not be dead. */
  backgroundTasks: number;
  stopRequested: boolean;
  /** Inputs failed together with this end (not reported one by one). */
  failed: string[];
  /** Inputs still queued and not failed: the session comes back with them. */
  queued: string[];
  /** Inputs handed over (sending, delivered, unknown) that no turn has handled. */
  handed: string[];
  /** The subset of handed for which the adapter observed evidence in the conversation history. */
  inHistory: string[];
  /**
   * The process's own answer told of the end (session_not_found to an input or an interrupt, 决定 28 D6): it does not
   * come back by itself, whatever it was doing (review rl-p6-rev8 S5: the server reads it so).
   */
  stayDown?: true;
}

export interface GitFacts {
  branch: string | null;
  head: string | null;
  dirty: number;
  /** HEAD differs from the last observation; null when there is no continuous one. */
  headChanged: boolean | null;
}

export interface ContextUsageView {
  usedTokens: number | null;
  windowTokens: number | null;
  estimated: boolean;
  cacheTtlMinutes: number;
  at: string;
  /** As the agent's terminal shows it; null while a number is unknown. */
  percent: number | null;
  /** When the prompt cache runs out; null while unknown or estimated. */
  promptCacheExpiresAt: string | null;
}

// The events name an input by its id (D10), the string send returned; an item's number only names an entry
// of the session's timeline (SessionChange, items, item).

interface EventBase {
  /** The outbox id: what consume takes. */
  id: number;
  sessionId: string;
  owner: string;
  /** When it happened. */
  at: string;
}

export interface StartedEvent extends EventBase {
  kind: 'started';
  runSeq: number;
  agentSessionId: string;
  mcpServers?: { name: string; status: string }[];
  /** Brought back to compact (issue-on-sessions.md 问题 2「压缩」). */
  compact?: boolean;
}

export interface StartFailedEvent extends EventBase {
  kind: 'start_failed';
  runSeq: number;
  error: SessionError;
  /** The queued inputs, failed with it. */
  failed: string[];
}

export interface BackgroundTaskDetail {
  taskId: string;
  description: string;
  startedAt: string;
  /** Only true for a task explicitly reported as initially in the foreground. */
  timedOut: boolean;
  /** claude's own word: local_bash, local_agent. Left out: not told, as in every record from before protocol 50. */
  taskType?: string;
  /** Of a Bash command: its first line, at most 200 characters. */
  command?: string;
  /** Of a Bash command: the file on the device claude writes its output to. */
  outputPath?: string;
  /** How long that file was at the last look (tasks.ts watchOutputs); left out: not looked at yet, or not found. */
  outputBytes?: number;
  /** When it last grew; left out while it is empty. */
  outputAt?: string;
}

export interface TurnEndedEvent extends EventBase {
  kind: 'turn_ended';
  /** The turn's number in the session, from 1. */
  turn: number;
  /** The inputs the turn handled. */
  inputs: string[];
  /** Those of inputs that were inferred, not listed by the harness. */
  inferred: string[];
  /** Inputs handed over whose turn cannot be told; usually empty. */
  unattributed: string[];
  outcome: TurnOutcome;
  /** The error's text, when the turn ended in one. */
  error: string | null;
  reply: string;
  hasReply: boolean;
  contextUsage: ContextUsageView | null;
  backgroundTasks: number;
  backgroundTaskDetails?: BackgroundTaskDetail[];
  /** null: not observed (off, timed out, not a repository, a resent turn). */
  git: GitFacts | null;
  /** The turn ended on a usage limit: the plan of the wait. */
  limit?: UsageLimitPlan;
  /** The turn of a manual compaction (issue-on-sessions.md 问题 2「压缩」): no turn of work to report. */
  compact: boolean;
}

export interface SettledEvent extends EventBase {
  kind: 'settled';
  busySeq: number;
  /** When this stretch of work began. */
  busySince: string;
  cause: SettleCause;
}

export interface EndedEvent extends EventBase {
  kind: 'ended';
  runSeq: number;
  reason: EndReason;
  error: SessionError | null;
  lastEnd: LastEnd;
  /** The process's own answer told of the end (session_not_found, 决定 28 D6): it does not come back by itself. */
  stayDown?: true;
}

export interface InputFailedEvent extends EventBase {
  kind: 'input_failed';
  input: string;
  /** detail: the process's own text of it, when it gave one. */
  error: { code: string; message: string; detail?: string };
}

export interface InputUnknownEvent extends EventBase {
  kind: 'input_unknown';
  input: string;
  error: { code: string; message: string; detail?: string } | null;
}

/** A start or input could not reach the device for longer than the grace: it waits, kept. */
export interface WaitingEvent extends EventBase {
  kind: 'waiting';
  wait: Unreachable;
  /** When the first command could not go. */
  since: string;
  /** The session's queued inputs: kept, not lost. */
  inputs: string[];
  waitSeq: number;
}

/** A wait is over: the device can be reached again, or the usage limit's time came and the package continued. */
export interface ResumedEvent extends EventBase {
  kind: 'resumed';
  wait: 'usage_limit' | Unreachable;
  /** The waiting it ends; none for the usage limit. */
  waitSeq?: number;
}

/** A session whose process was lost or halted is back. */
export interface RecoveredEvent extends EventBase {
  kind: 'recovered';
  /** The run that started. */
  runSeq: number;
  /** The run whose end it recovers from. */
  endRunSeq: number;
  /** The background tasks that went with the process. */
  lostTasks: number;
  /** Brought back to compact (issue-on-sessions.md 问题 2「压缩」). */
  compact?: boolean;
  /** It went on with its own words (autoInput.resume): it continued by itself. */
  continued?: true;
}

export interface RecoveryFailedEvent extends EventBase {
  kind: 'recovery_failed';
  /** The run whose end it was to recover from. */
  endRunSeq: number;
  reason: RecoveryFailure['reason'];
  retryable: boolean;
  error: SessionError | null;
  /** The previous recovery failed with the same Claude API prerequisite error. A successful start resets it. */
  repeatedClaudeApiBlock?: true;
  /** The user's inputs that failed with it. */
  inputs: string[];
}

/**
 * A question or a plan began to wait for the session's user (one of a session with requests 'ask', or one added
 * with addRequest). item: its entry on the timeline. requestKind: the spec's `kind`, named apart from the event's
 * own kind (an event's payload is spread under it). native: the process waits on it (false: a plan nobody's
 * process waits on). turn: the turn it came in.
 */
export interface RequestEvent extends EventBase {
  kind: 'request';
  request: string;
  item: number;
  requestKind: 'question' | 'plan';
  native: boolean;
  turn: number;
}

/**
 * A request that waited for the user waits no more (a plan becoming detached does not count). reason: answered;
 * agent, the Agent withdrew it; continued, the session went on without it; ended, its user stopped the session.
 * user, its user cancelled a question; superseded, a new question replaced it.
 * input: the answering, continuing or native cancellation input id, null for a local closure.
 */
export interface RequestClosedEvent extends EventBase {
  kind: 'request_closed';
  request: string;
  state: 'answered' | 'cancelled';
  reason: 'answered' | 'agent' | 'continued' | 'ended' | 'user' | 'superseded';
  input: string | null;
}

/**
 * claude began a turn (an Issue's session only, policy.statusItems): the server's old module took any turn begun as
 * the Agent at work again (writes.ts clearIssueError). A turn for the user's words is said by input_delivered too.
 */
export interface TurnBeganEvent extends EventBase {
  kind: 'turn_began';
  turn: number;
}

/**
 * What the process made of an interrupt (an Issue's session only, policy.statusItems): done (error null) or refused
 * with its error. The server's interrupt waits for it, as the old module waited for the command (决定 28 D3).
 */
export interface InterruptAnsweredEvent extends EventBase {
  kind: 'interrupt_answered';
  error: { code: string; message: string } | null;
}

/** An input became delivered: its command succeeded, or a native message proved it arrived. */
export interface InputDeliveredEvent extends EventBase {
  kind: 'input_delivered';
  input: string;
}

export type SessionsEvent =
  | RequestEvent
  | RequestClosedEvent
  | InputDeliveredEvent
  | TurnBeganEvent
  | InterruptAnsweredEvent
  | StartedEvent
  | StartFailedEvent
  | TurnEndedEvent
  | SettledEvent
  | EndedEvent
  | InputFailedEvent
  | InputUnknownEvent
  | WaitingEvent
  | ResumedEvent
  | RecoveredEvent
  | RecoveryFailedEvent;

export type InterruptResult = 'turn' | 'background_only' | 'idle' | 'not_running';
export type Blocked = Unreachable | null;

export interface SessionState {
  id: string;
  owner: string;
  deviceId: string;
  cwd: string;
  agent: AgentId;
  authSource: string | null;
  authMismatch: boolean;
  model: string | null;
  effort: string | null;
  status: SessionStatus;
  endReason: EndReason | null;
  error: SessionError | null;
  endedAt: string | null;
  /** Its start failed: send refuses it. */
  dead: boolean;
  runSeq: number;
  startedAt: string | null;
  agentSessionId: string | null;
  inTurn: boolean;
  turnStartedAt: string | null;
  turnEndedAt: string | null;
  turnCount: number;
  lastOutputAt: string | null;
  activity: string | null;
  activitySince: string | null;
  /** In a turn, the Agent cannot get an answer of the model's and tries again; null: it does not say so. */
  retrying: SessionRetry | null;
  backgroundTasks: number;
  backgroundTaskDetails: BackgroundTaskDetail[];
  contextUsage: ContextUsageView | null;
  /** At work (kb/plans/coordinator/sessions-package.md, PRD 14). */
  working: boolean;
  busySince: string | null;
  quietSince: string | null;
  /** There is a turn interrupt would end. */
  interruptible: boolean;
  /** Its old events are still being resent: nothing is sent to it meanwhile. */
  replaying: boolean;
  stopRequested: boolean;
  lastEnd: LastEnd | null;
  /** What it waits for now, the most pressing one; null when nothing. */
  wait: SessionWait | null;
  /** Queued on its device to come back. */
  recovering: boolean;
  /** The last recovery that did not happen, until a start succeeds. */
  recoveryFailed: RecoveryFailure | null;
  /** The usage limit's plan as stored; null when there is none. */
  usage: UsageWait | null;
  /** The requests its process holds that wait for the user (I32: neither a plan nobody's process waits on nor a detached one). */
  asking: number;
  /** A manual compaction under way: since when (inputs are refused meanwhile). */
  compacting: { since: string } | null;
  /** The model the Agent says it runs, as observed. */
  observedModel: string | null;
  /** The effort the Agent said it runs at when this run started, whatever was asked for; null: not known. */
  observedEffort: string | null;
  /** The background tasks the package stopped for running too long, until its user's next input (tasks.ts). */
  backgroundStop: BackgroundStop | null;
  /** A release of this run under way: who asked for it (idle.ts). */
  release: { at: string; cause: 'idle' | 'manual'; minutes: number | null } | null;
}

/** A usage limit's wait as the session row stores it (planWait's result and the turn that hit it). */
export interface UsageWait {
  phase: 'waiting' | 'continuing';
  hitAt: string;
  resetsAt: string | null;
  window: string | null;
  continueAt: string | null;
  manualReason: ManualReason | null;
  rearms: number;
  /** The turn that hit the limit. */
  turn: number;
  /** The continue the package queued when the time came (its item's number: the package's own, not in any event). */
  input?: number;
}

export interface InputState {
  inputId: string;
  /** Its entry on the session's timeline; null while the device has not made it yet (only the proxy says null). */
  item: number | null;
  delivery: Delivery;
  sentAt: string | null;
  /** The turn that handled it; null until known. */
  turn: number | null;
  inferred: boolean;
  /** Handed over, and which turn handled it cannot be told. */
  unattributed: boolean;
  origin: string | null;
}

/**
 * An input the server's proxy has not seen on the device yet (issue-on-sessions.md「接口变动」, step A6): waiting to
 * go or on its way; or failed before the device made its item, listed until the session has a later input.
 */
export interface PendingInput {
  inputId: string;
  text: string;
  origin: string | null;
  createdAt: string;
  state: 'waiting' | 'failed';
  error: string | null;
}

/** What became of a command of the server's proxy (开工前要核对 29): waiting (not answered yet), done, or failed. */
export interface CommandOutcome {
  key: string;
  kind: string;
  state: 'waiting' | 'done' | 'failed';
  error: { code: string; message: string } | null;
  createdAt: string;
}

/** What the users of the package are told after each commit, for the screens only (may be lost). */
export interface SessionChange {
  sessionId: string;
  owner: string;
  created: number[];
  updated: number[];
  /**
   * False: a frame of the device left the session as every read shows it (only how many events it has had, and when,
   * changed) and no item changed. True does not promise that something shows.
   */
  session: boolean;
}
