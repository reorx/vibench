import type { Level } from './autopilot/day.ts';
import type { GlobalPreview } from './host.ts';
import type { GuidelineChange, PageKind, PageMark, PageResult } from '@vibench/prompts';
import type { TaskRow } from './schema.ts';
import type { BackgroundTaskDetail, OpenOptions } from '@vibench/sessions';
import type { AgentId } from '@vibench/protocol';

// The package's own types: a coordinator, its Thread's entries, the Router's state and why
// (kb/plans/coordinator/coordinator-loop.md「数据变动」). The stored values are listed in
// kb/docs/glossary.md「Coordinator」: a value added, removed or changed changes it in the same commit.

export type ReportKind = 'plan' | 'result';
export type CoordinatorStatus = 'open' | 'ended';
export type RouterMode = 'isolated' | 'in-project';
export type TitleSetBy = 'router' | 'user';

/**
 * What the deputy made of a Question while autopilot is on (kb/plans/2026-12-24-autopilot/deputy.md). left without why
 * and sure: it came to nothing. entry: the question_decided that says it took the recommended option.
 */
export type QuestionDeputy = (
  | { state: 'judging' | 'looking'; since: string }
  | { state: 'left'; why: string | null; sure: number | null }
  | { state: 'returned'; why: string; sure: number; missing: string }
  | { state: 'decided'; why: string; sure: number; entry: number }
) & {
  touches?: 'easy' | 'dev' | 'live' | 'yours';
  missing?: string;
  again?: number;
  look?: 'asked' | 'always';
  shownAt?: string;
  preferences?: number;
  instead?: string;
  sessionId?: string;
  /** A preference from this very Question was already in the input. */
  prompted?: boolean;
  /** Autopilot was on at the original ask, before a manual retry. */
  automatic?: true;
};

export interface QuestionFeedback {
  needless?: true;
  differs?: 'advice' | 'idea' | 'unclear';
  why?: string;
  preferences?: { text: string; project: boolean; version: number }[];
  deputy?: 'right' | 'wrong';
  at: string;
}
export interface FeedbackChange {
  needless?: boolean;
  differs?: QuestionFeedback['differs'] | null;
  why?: string | null;
  deputy?: QuestionFeedback['deputy'] | null;
}

export interface DeputyReview {
  state: 'looking' | 'done' | 'failed';
  since: string;
  version: number;
  choices: { item: string; touches: 'live' | 'yours'; missing?: string }[];
}

/** A Question the deputy took: always with the recommended option. */
export interface DeputyDecision {
  n: number;
  option: string;
  why: string;
  sure: number;
}

/** What the deputy made of a group of Questions. For the Router once it took any, else for nobody. */
export interface QuestionDecidedContent {
  event: 'question_decided';
  /** The askedEntry of the group. */
  group: number;
  decided: DeputyDecision[];
  left: number[];
  returned?: { n: number; missing: string }[];
}

/** by: the user, or `system` when the Coordinator ends with it on. */
export interface AutopilotSwitchedContent {
  event: 'autopilot_switched';
  level: Level;
  by: 'user' | 'schedule' | 'system';
  until: string;
  reason?: 'deputy_unavailable';
}

/** Why the host ended a coordinator by itself, kept on the coordinator_ended record; none: the user did. */
export type EndCause = 'system_upgrade';

/** idle; processing: a batch went in, its turn has not ended; waiting: on the usage limit or the device; stopped: a person decides. */
export type RouterState = 'idle' | 'processing' | 'waiting' | 'stopped';

/** What the Router is to do with an entry: answer it, act on it, read it. null: not sent to the Router. */
export type Expects = 'reply' | 'act' | 'info';

/** Waiting for device copies or for the Worker queue, or permanently dropped. */
export type EntryHeld = 'attachments' | 'worker' | 'dropped';

/** crd_entries.held_detail. */
export type HeldDetail =
  /** Held: the last try that could not deliver, and how many there were. */
  | { kind: 'retrying'; code: string; at: string; tries: number; file?: string; message?: string }
  | { kind: 'worker_archived'; code: 'worker_archived'; at: string }
  /** Dropped: the user cancelled the words before they were given to anyone (entries.ts cancelled). */
  | { kind: 'cancelled'; at: string }
  /** Dropped: the files could not be delivered. */
  | { kind: 'attachments_failed'; code: string; at: string; file?: string; message?: string };

export type EntryKind =
  | 'user.message'
  | 'user.answer'
  | 'system.event'
  | 'router.call'
  | 'router.turn_end'
  | 'worker.call'
  | 'worker.message'
  | 'worker.turn_end';

/** Why a batch's attempt did not finish (the Router's failed report). */
export type FailReason =
  /** The turn ended in an error. */
  | 'turn_error'
  /** The turn was interrupted. */
  | 'interrupted'
  /** The turn ended on the usage limit: the Router waits, it is not stopped. */
  | 'usage_limit'
  /** The session's process went away. */
  | 'session_lost'
  /** Claude's pause stopped the session in the middle of the turn. */
  | 'session_halted'
  /** The session ended in an error. */
  | 'session_failed'
  /** Somebody stopped the session. */
  | 'session_stopped'
  /** The session did not come back. */
  | 'recovery_failed'
  /** The session did not start. */
  | 'start_failed'
  /** The input did not reach the session. */
  | 'input_failed'
  /** The turn did not end within the time limit after its input was handed to the agent (10a). */
  | 'turn_timeout';

/** What the Router waits for: the usage limit, or a device it cannot reach (offline, or Claude paused there). */
export type RouterWait = 'usage_limit' | 'device_offline' | 'claude_halted';

/** Why the Router is stopped: an attempt failed, or it is unknown whether its input arrived. */
export type RouterStop = Exclude<FailReason, 'usage_limit'> | 'uncertain' | 'end';

export type ManualReason = 'reset_unknown' | 'beyond_horizon' | 'rearm_cap';

/** router_reason: why the Router is waiting or stopped. */
export interface RouterReason {
  code: RouterWait | RouterStop;
  /** The seq of the system record written when the Router went into this state. */
  entry: number;
  /** The usage limit: when it may continue (null: not known, or a person has to), when it resets. */
  until?: string | null;
  resetsAt?: string | null;
  manual?: boolean;
  manualReason?: ManualReason | null;
  /** How many limits in a row. */
  rearms?: number;
  /** The original error, when the event had one. */
  error?: string;
  errorCode?: string;
  /** The device's wait this is (the sessions' waiting event). */
  waitSeq?: number;
  /** Stopped, and the package has made its automatic retries: only a person moves it on (10a). */
  final?: boolean;
}

/**
 * crd_notices.event: what the user is to be told of (a question asked, files to review, either of them waiting
 * (question_reminder); the Router needing a person, 10a; a reply to the user, a Flag starting to block, 11b).
 */
export type NoticeEvent = 'question' | 'review' | 'question_reminder' | 'router_stopped' | 'reply' | 'flag';

/**
 * How a notice was settled (11b): told, user active after the notice, no longer so, too old, nobody to tell,
 * nobody wants this type (off), or its Coordinator is muted.
 */
export type NoticeSettlement = 'delivered' | 'seen' | 'obsolete' | 'expired' | 'no_targets' | 'off' | 'muted';

/** crd_coordinators.notice_mute: the user is told of none of its notices. */
export interface NoticeMute {
  /** null: until it is turned off. May be over: the reader compares (isNoticeMuted). */
  until: string | null;
  /** When it was set: the pages show by it which of their choices this is. */
  since: string;
}

/**
 * crd_notices.payload of a new group or a reminder for all open Questions and files to review: of the oldest
 * of them, a file's title taking the place of the question.
 */
export interface QuestionNoticePayload {
  /** A reminder covering multiple Coordinators. Only the two busiest are named. */
  across?: { coordinators: number; top: { coordinatorId: string; things: number }[] };
  filesKind?: ReportKind | null;
  question: string;
  forWorker: string | null;
  askedEntry: number;
  /** How many Questions wait. */
  count?: number;
  /** A notice again: how many files wait for the user to review them; not there: a notice of before them. */
  files?: number;
  /** The oldest is a file. */
  file?: true;
  /** A notice again (10b): how long the group has waited since it was asked. */
  waitedMs?: number;
}

/** crd_notices.payload of a request to review files: each as the user sees it then. */
export interface ReviewNoticePayload {
  kind?: ReportKind | null;
  entry: number;
  note: string | null;
  artifacts: { id: string; title: string; forUser: string | null }[];
}

/** crd_notices.payload when the Router comes to need a person (10a): why, and the attempt it stopped at. */
export interface RouterNoticePayload {
  code: RouterReason['code'];
  manualReason?: ManualReason | null;
  batch: number | null;
  attempt: number | null;
}

/**
 * crd_notices.payload of a reply (11b): why it is told (the user talked to the Router in the batch; everything
 * stopped after it, D245; a Worker answered the user in its own session, D249), whose, its words.
 */
export interface ReplyNoticePayload {
  why: 'answer' | 'settled' | 'worker';
  /** The Worker for why worker; null for the Router's. */
  worker: string | null;
  text: string;
}

/** crd_notices.payload of a Flag starting to block (11b). */
export interface FlagNoticePayload {
  title: string;
}

export type NoticePayload =
  | QuestionNoticePayload
  | ReviewNoticePayload
  | RouterNoticePayload
  | ReplyNoticePayload
  | FlagNoticePayload;

/**
 * crd_reviews.state: the user was asked to review the file and has not dealt with it / gave LGTM / read / wrote on it /
 * put it aside for now, which approves nothing / the Router took the request back.
 */
export type ReviewState = 'waiting' | 'lgtm' | 'read' | 'comments' | 'shelved' | 'withdrawn';

/** What the user does with a file in one of their messages; artifact: the version they looked at. */
export interface MessageReview {
  artifact: string;
  verdict: 'lgtm' | 'read' | 'shelved';
}

/** What an item of a page shows: a picture by its file name, or the exact text of the product. */
export type PageShown = { image: string } | { text: string };

export interface PageItem {
  /** C<n>, kept by later versions of the page while the item stays. */
  id: string;
  title: string;
  result: PageResult;
  note?: string;
  before?: PageShown;
  now?: PageShown;
  /** Of a plan page, in place of now: how it will be. */
  after?: PageShown;
}

/** An acceptance page or a plan page, as its Worker wrote it, checked when submitted (files/acceptance-page.ts). */
export interface AcceptancePage {
  format: 1;
  /** What makes it a plan page (pageKind): where the complete plan was on the device, made absolute when submitted. */
  plan?: string;
  follows?: string;
  summary: string;
  items: PageItem[];
}

/** What the Workers' sessions say of an acceptance page (files/page-checks.ts). */
export interface PageChecks {
  /** When each picture last changed on the device, by its name, as it was submitted. */
  changedAt: Record<string, string>;
  /** Settled once, when the turn that submitted the page has ended; null: it has not. */
  unmatched: PageMark[] | null;
}

export interface RequestReviewArgs {
  artifacts: string[];
  note?: string;
}

export interface WithdrawReviewArgs {
  artifacts: string[];
  reason: string;
}

export interface AgentChoice {
  agent: AgentId;
  provider?: OpenOptions['provider'];
  model: string | null;
  effort: string | null;
}

/** The default agent, model and effort of the Router and each role; `default` for the roles not named. */
export interface RoleDefaults {
  router: AgentChoice;
  default: AgentChoice;
  [role: string]: AgentChoice;
}

/** interrupted: the user stopped it before its turn ended (router_interrupted); not sent again. */
export type BatchState = 'processing' | 'done' | 'interrupted';
export type AttemptVia = 'deliver' | 'replace';
export type AttemptOutcome = 'replied' | 'failed' | 'uncertain' | 'interrupted';

/** The content of each kind of entry, as stored (written once, never changed). */
export interface UserMessageContent {
  btw?: true;
  recap?: true;
  overview?: true;
  broadcastModel?: true;
  text: string;
  /**
   * session: said in the Worker's own session (the entry's to), for nobody but the two of them; not there:
   * in the Router's input box, to the Router or with an @name to a Worker (coordinator-interactions.md「直通」).
   */
  via?: 'session';
  /** Said in a session, the first words of a direct talk: the Worker was not in one when they were said. */
  opens?: true;
  /** What they did with the files they were asked to review. */
  review?: MessageReview[];
  /** The Flag they report as handled, with its title. */
  handled?: { flag: string; title: string };
  shelved?: { flag: string; title: string; on: boolean };
  /** The attachments' file ids. */
  attachments?: string[];
}

/** The user explicitly cancelled selected open Questions without submitting answers. */
export interface UserCancelledQuestionsContent {
  event: 'user_cancelled_questions';
  questions: string[];
  reason?: string;
}

/**
 * The user began talking with a Worker in its session and the Questions asked for it that were open are
 * cancelled (D248): one record a time, for the Router's reference, its links the Worker and these Questions.
 */
export interface QuestionsCancelledContent {
  event: 'questions_cancelled';
  worker: string;
  /** Their short ids (Q<n>), in order. */
  questions: string[];
}

/**
 * The user asked to interrupt a Worker's turn (coordinator-interactions.md「打断」, G4): the request, not what
 * came of it (the turn's own record says that). For the Router's reference, its links the Worker. The Router's
 * own interrupt is its router.call.
 */
export interface InterruptRequestedContent {
  event: 'interrupt_requested';
  worker: string;
}

/** crd_coordinators.router_interrupt: the user asked to stop the batch being processed, and it is not over yet. */
export interface RouterInterrupt {
  batch: number;
  /** When they asked. */
  at: string;
  /**
   * When the interrupt went out to the session, moved on while the device cannot be reached; null: not yet (the
   * session is starting).
   */
  sentAt: string | null;
  /** A call of the batch was refused because of it: the turn could not do its work, however it ends. */
  refused?: true;
}

/**
 * The user stopped the Router's batch before its turn ended (kb/plans/2026-12-23-router-interrupt/index.md). For
 * the Router, with the next batch: to act on when something is left (its links), else for reference. Every number
 * is an entry's seq.
 */
export interface RouterInterruptedContent {
  event: 'router_interrupted';
  batch: number;
  /** The user's words to the Router in it, with those of the batches stopped before it that it carried. */
  words: number[];
  /** Its calls that took effect. */
  calls: number[];
  /** The other entries it had to act on or reply to, a stopped batch it carried given as what that left. */
  left: number[];
}

/** The user handed this Worker back to the Router (D247). The entry points to the summary request input. */
export interface HandedBackContent {
  event: 'handed_back';
  summary?: false;
  worker: string;
}

export interface WorkerArchivedContent {
  event: 'worker_archived';
  worker: string;
}

export interface WorkerReactivatedContent {
  event: 'worker_reactivated';
  worker: string;
}

export interface QuestionAnswerInput extends Pick<QuestionFeedback, 'needless' | 'differs' | 'why'> {
  n: number;
  option?: string;
  text?: string;
}

export type QuestionAnswer = (
  | (Pick<QuestionAnswerInput, 'n' | 'option' | 'text'> & { skipped?: false })
  | { n: number; skipped: true }
) & { needless?: true; preferences?: string[] };

/** A Question the deputy had taken and the user answered otherwise. from: the option it took. */
export interface ChangedAnswer {
  n: number;
  from: string;
}

export interface SystemEventContent {
  /** router_waiting, router_stopped. */
  event: 'router_waiting' | 'router_stopped';
  reason: Omit<RouterReason, 'entry'>;
  /** router_stopped: the batch and the attempt that stopped (10a). */
  batch?: number;
  attempt?: number;
}

/**
 * What switchRouterSession did (10a): none, the Router had no session yet; next, noted for the next time
 * something is sent to it; now, switched at once (the Router was stopped).
 */
export type RouterSwitched = 'none' | 'next' | 'now';

/**
 * The user asked for a new Router session that waits for the next batch (switchRouterSession's next, the
 * first time). For the user only (expects null), like the switch it leads to; who: router.
 */
export interface SwitchRequestedContent {
  broadcast?: Omit<GlobalPreview['targets'][number], 'id' | 'title'> & {
    id: string;
    mode: 'temporary' | 'restore';
  };
  event: 'switch_requested';
  model?: AgentChoice & { model: string };
  followsFile?: true;
  who: string;
}

/** Why a session was switched for a new one; also crd_worker_sessions.ended_reason (10a). */
export type SwitchReason = 'dead' | 'moved' | 'requested' | 'tokens' | 'cache_expired';

/**
 * A session was switched for a new one (10a). The entry's from is system; who it was is here. One for a
 * dead session is for the Router to read (info) and carries the error; the others are for the user only.
 */
export interface QuotaSwitch {
  event: 'session_switched';
  who: 'router';
  reason: 'usage_limit';
  fromModel: AgentChoice & { model: string };
  toModel: AgentChoice & { model: string };
  from: number;
  to: number;
  usedTokens?: number;
}
export interface SessionSwitchedContent {
  event: 'session_switched';
  /** router, or the Worker's name. */
  who: string;
  reason: SwitchReason | 'recap' | 'overview' | 'interrupted';
  usedTokens?: number;
  /** The numbers of the old session and the new one (crd_router_sessions.n, crd_worker_sessions.n). */
  from: number;
  to: number;
  /** The old session's error, when it died of one. */
  error?: { code?: string; message?: string; detail?: string };
  /** The message_worker calls refused while the old session's record was on its way ('E:seq'): the Router decides on them now. */
  settlingRefused?: string[];
}

export interface OverviewText {
  text: string;
  refs: string[];
}
export interface OverviewReview {
  /** The latest version then. */
  artifact: string;
  state: 'waiting' | 'shelved';
  /** The version it was asked for, or shelved. */
  version: number;
  title: string;
  /** The Task it belongs to. */
  task: number | null;
}
export interface OverviewCard {
  highlight: OverviewText | null;
  waiting: (OverviewText & { tasks: number[] })[];
  lines: { name: string; now: OverviewText | null; rows: (OverviewText & { tasks: number[] })[] }[];
  unplaced: number[];
  /** The files waiting for the user to review them or shelved when it was written; not there: a card of before. */
  reviews?: OverviewReview[];
  raw?: string;
  returned?: true;
  tasks: { n: number; status: TaskRow['status']; workers: string[] }[];
  cited: Record<string, string>;
}

/**
 * A tool call, as given (the arguments as the caller sent them). Filled in its own transaction with one
 * of: what a tool with side effects returned (result), the ids a read returned (returned: never what it
 * read, or a read would copy the Thread into itself), why it was rejected (rejection).
 */
export interface RouterCallContent {
  overview?: OverviewCard;
  recap?: { from: number; until: number };
  tool: string;
  args: unknown;
  /** null only until it is filled in, in the same transaction. */
  result?: string | null;
  returned?: string[];
  rejection?: string;
}

/**
 * A built-in tool call of an in-project Router's session (Read, Grep, Bash…), recorded from its items (S7):
 * no result, so it is never among the calls a retry says were made. Told apart by builtin. The session and
 * turn are the entry's own.
 */
export interface RouterBuiltinCallContent {
  /** The agent's own name of the tool. */
  tool: string;
  builtin: true;
  /** The arguments that say what it did (a path, a pattern, a command), each cut to the host's limit. */
  args: Record<string, string>;
  /** When it happened (the item's time; the entry's at is when it was recorded). */
  at: string;
  /** The item's number in the session. */
  item: number;
}

/** crd_reminders.status (10b): not due yet / due, and told to the Router / cancelled by it. */
export type ReminderStatus = 'pending' | 'fired' | 'cancelled';

/** Which line of a stall a Worker passed (10b): no output for too long / its turn running too long. */
export type StallLine = 'silent' | 'turn';

/**
 * The system records of the clocks (10b, kb/plans/coordinator/clocks-and-recovery.md「四种系统记录」, and the
 * wait check): from system, for the Router to act on, the wait check only to read. How long is never stored:
 * the entry's at less since.
 */
export interface ReminderDueContent {
  event: 'reminder_due';
  /** R<n>, what the Router wrote, when it was due; every reminder due in that round. */
  reminders: { id: string; text: string; dueAt: string }[];
}

/** A background task as a record keeps it. What may tell of private words is left out: description null, no command, no path (workers/stall.ts). */
export type ShownBackgroundTask = Omit<BackgroundTaskDetail, 'taskId' | 'description'> & { description: string | null };

export interface WorkerStalledContent {
  event: 'worker_stalled';
  worker: string;
  /** The session's number (crd_worker_sessions.n). */
  session: number;
  line: StallLine;
  /** The how-manyth time this stall is told. */
  count: number;
  /** Where the line is counted from. */
  since: string;
  lastOutputAt: string | null;
  /** The step it is on; null: not known. */
  activity: string | null;
  /** null: estimated, or not known. */
  usedTokens: number | null;
  /** The Tasks on its hands (T<n>). */
  tasks: string[];
  /** Its turn has ended and only background tasks run. */
  backgroundOnly: boolean;
  backgroundTaskDetails?: ShownBackgroundTask[];
}

/** The Worker was asked about its background tasks (clocks/wait.ts); for the Router to read with the reply. */
export interface WorkerWaitCheckContent {
  event: 'worker_wait_check';
  worker: string;
  /** The session's number (crd_worker_sessions.n). */
  session: number;
  /** The how-manyth time in this wait. */
  count: number;
  /** When the task that has run longest began. */
  oldestSince: string;
  /** The Tasks on its hands (T<n>). */
  tasks: string[];
  backgroundTaskDetails: NonNullable<WorkerStalledContent['backgroundTaskDetails']>;
}

export interface WorkerIdleContent {
  event: 'worker_idle' | 'conversation_idle';
  worker: string;
  /** Where the idle spell starts. */
  since: string;
  tasks: string[];
}

export interface QuietContent {
  event: 'quiet';
  /** The how-manyth time the Router is woken with nothing moving. */
  count: number;
  /** The Tasks not done (T<n>). */
  tasks: { id: string; status: string }[];
  /** Every active Worker's state. */
  workers: { name: string; state: string }[];
  /** The files the user shelved, as the version they shelved, each with its Task (T<n>); not there: none. */
  shelved?: { id: string; task: string | null }[];
  flags?: { id: string; shelved: boolean; tasks: string[] }[];
}

/**
 * Unfinished Tasks nobody works on and nothing open blocks (clocks/task-check.ts), each past its time in that round.
 * How long is the entry's at less since, as everywhere here.
 */
export interface TaskCheckContent {
  event: 'task_check';
  tasks: {
    /** T<n>. */
    id: string;
    status: string;
    /** The last thing that happened to it. */
    since: string;
    /** The how-manyth time it is told since. */
    count: number;
    /** The active Workers it is assigned to; waiting: for background tasks, the system's check of them unanswered. */
    workers: { name: string; state: 'idle' | 'error' | 'waiting' }[];
    /** It was assigned, if only to Workers archived since. */
    assigned: boolean;
    /** The Tasks it depends on (T<n>), all done. */
    dependsOn: string[];
  }[];
}

/** What a look at the open Flags found (clocks/flag-check.ts), those the Router muted left out. */
export interface FlagCheckContent {
  event: 'flag_check';
  /** Current attention state is absent in older records. */
  /** The working time a Flag may go without an update, and between two looks. */
  everyMs: number;
  flags: {
    /** F<n>. */
    id: string;
    openedAt: string;
    updatedAt: string;
    attention?: 'waiting' | 'later' | 'shelved' | 'reported';
    /** Not updated for everyMs of working time. */
    stale: boolean;
    /** The Tasks it names (T<n>), when all are done or dropped. */
    finished: { id: string; status: string }[];
  }[];
}

/**
 * What a look at the files submitted for the user found (clocks/file-check.ts): their latest versions, which the user has
 * not opened and nobody asked them to look at.
 */
export interface FileCheckContent {
  event: 'file_check';
  /** The working time a file may go unopened before it is told, and between two looks. */
  everyMs: number;
  files: {
    /** A<n>-<version>. */
    id: string;
    /** How many items of each result the page has; null: another file, submitted with what the user is to check. */
    page: ({ kind: PageKind } & Record<PageResult, number>) | null;
    /** The Task its Worker had in hand then (T<n>), as it was at the look; null: none. */
    task: { id: string; status: string } | null;
    submittedAt: string;
    /** The earlier version the user gave LGTM to or commented on last; null: none. */
    dealt: { id: string; state: 'lgtm' | 'read' | 'comments' } | null;
  }[];
}

/** crd_coordinators.quota_alerted: the quota alerts in force, by `<agent>/<below>/<window>`. */
export type AlertsInForce = Record<string, { at: string; seq: number; resetsAt: string | null }>;

/** An alert in force, as a record names it. */
export interface AlertInForce {
  agent: string;
  /** The quota's own name, such as seven_day or codex:10080. */
  window: string;
  below: number;
  /** The entry of its quota_alert. */
  alertSeq: number;
}

/** A 7-day quota went below a line of the file's `quota_alerts` (clocks/quota-alert.ts). */
export interface QuotaAlertContent {
  event: 'quota_alert';
  agent: string;
  window: string;
  /** The whole percentage left; 0: used up. */
  left: number;
  below: number;
  resetsAt: string | null;
  /** The user's words of the rule. */
  instructions: string;
}

/** That quota was reset, or is back at the line. */
export interface QuotaRecoveredContent extends AlertInForce {
  event: 'quota_recovered';
}

/** The user turned the quota alerts on or off. With any in force then, the Router is told too. */
export interface QuotaAlertsSwitchedContent {
  event: 'quota_alerts_switched';
  on: boolean;
  /** The host's id of the user. */
  by: string;
  /** Those that were when they were turned off, and are not any more; turned on: none. */
  inForce: AlertInForce[];
}

/** The user's own guidelines for this Coordinator, as they are after the changes. By the user: for the Router too. */
export interface GuidelinesChangedContent {
  event: 'guidelines_changed';
  by: 'user' | 'router';
  lines: string[];
  changes: GuidelineChange[];
}

/** How a Worker or the Router has to do with a worktree: made it, had its session opened in it, or registered to use it. */
export type WorktreeUse = 'created' | 'opened' | 'used';

/** The system removed a worktree nobody used, with nothing lost (worktrees/recycle.ts). */
export interface WorktreeRecycledContent {
  event: 'worktree_recycled';
  name: string;
  path: string;
  branch: string;
  target: string;
  branchDeleted: boolean;
  /** Where its tmp/ was copied to; null: it had none. */
  preservedPath: string | null;
  /** Since when nobody used it. */
  since: string;
}

/** Nobody uses a worktree, and something in it is not merged or not committed: told once. */
export interface WorktreeIdleContent {
  event: 'worktree_idle';
  madeBy?: { id: string; title: string | null } | null;
  name: string;
  path: string;
  branch: string;
  target: string;
  /** What git said then. */
  seen: {
    exists: boolean;
    branchExists: boolean;
    ahead: number | null;
    dirty: number | null;
    integrated: boolean | null;
  };
  since: string;
}

/** On reopening: the sessions of these Workers run in a worktree that was recycled and could not be brought back. */
export interface WorktreeRestoreFailedContent {
  event: 'worktree_restore_failed';
  name: string;
  path: string;
  workers: string[];
  problem: string;
}

export type ClockRecordContent =
  | ReminderDueContent
  | WorkerStalledContent
  | WorkerWaitCheckContent
  | WorkerIdleContent
  | QuietContent
  | TaskCheckContent
  | FlagCheckContent
  | FileCheckContent
  | QuotaAlertContent
  | QuotaRecoveredContent
  | QuotaAlertsSwitchedContent
  | WorktreeRecycledContent
  | WorktreeIdleContent
  | WorktreeRestoreFailedContent;

export function isBuiltinCall(content: unknown): content is RouterBuiltinCallContent {
  return typeof content === 'object' && content !== null && (content as { builtin?: unknown }).builtin === true;
}

export interface RouterTurnEndContent {
  reply: string;
  /** The session's context after the turn, when the turn's end told it (a reply of an attempt only). */
  contextUsage?: ContextUsage;
}

/** A usage limit's plan, as the turn that hit it carries it (the sessions' UsageLimitPlan). */
export interface LimitPlan {
  resetsAt: string | null;
  continueAt: string | null;
  manual: boolean;
  manualReason: ManualReason | null;
  rearms: number;
}

/** The Router session's context, as its turn's end reported it. */
export interface ContextUsage {
  usedTokens: number | null;
  windowTokens: number | null;
  percent: number | null;
}
