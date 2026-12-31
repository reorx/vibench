import type { AgentId, Open } from './common.ts';
import type { ClaudeProvider } from './claude-api.ts';
import type { ItemPage, SessionRetry, TurnOutcome } from './sessions.ts';
import type { DeckStartMetadata } from './deck.ts';

type ManualReason = 'reset_unknown' | 'beyond_horizon' | 'rearm_cap';
type DeviceWait = 'device_offline' | 'claude_halted';
type UsageWait = {
  resetsAt: string | null;
  continueAt: string | null;
  manual: boolean;
  manualReason: ManualReason | null;
};
type SessionError = {
  code?: string;
  nativeReason?: string;
  exitCode?: number | null;
  message?: string;
  detail?: string;
};

export interface CoordinatorRouterReason {
  code: Open<
    | 'usage_limit'
    | DeviceWait
    | 'turn_error'
    | 'turn_timeout'
    | 'interrupted'
    | 'session_lost'
    | 'session_halted'
    | 'session_failed'
    | 'session_stopped'
    | 'recovery_failed'
    | 'start_failed'
    | 'input_failed'
    | 'uncertain'
    | 'end'
  >;
  entry: number;
  until?: string | null;
  resetsAt?: string | null;
  manual?: boolean;
  manualReason?: ManualReason | null;
  rearms?: number;
  error?: string;
  errorCode?: string;
  waitSeq?: number;
  /** The Router used all of its automatic retries. */
  final?: boolean;
}

export interface CoordinatorRouter {
  state: Open<'idle' | 'processing' | 'waiting' | 'stopped'>;
  reason: CoordinatorRouterReason | null;
  since: string;
  session: { n: number; id: string } | null;
}

export interface CoordinatorStatus {
  title: string | null;
  titleSetBy: Open<'router' | 'user'> | null;
  goal: string | null;
  summary: string | null;
  next: string | null;
  updatedAt: string | null;
}

/** The Coordinator had the system leave a Task or Flag unchecked until then, and why. */
export interface CoordinatorCheckMute {
  until: string;
  reason: string;
}

export interface CoordinatorTask {
  n: number;
  title: string;
  content: string;
  parent: number | null;
  dependsOn: number[];
  status: Open<'todo' | 'doing' | 'submitted' | 'done' | 'dropped'>;
  statusSince: string;
  note: string | null;
  createdBy: string;
  createdEntry: number;
  approvalEntry: number | null;
  /** Only for done Tasks. staleSince points at the first visible later implementation turn in the Thread. */
  approval: {
    kind: 'independent' | 'user' | 'self' | 'coordinator';
    by: string | null;
    staleSince: number | null;
  } | null;
  droppedReason: string | null;
  createdAt: string;
  updatedAt: string;
  ready: boolean;
  workers: string[];
  /** API 180: null when it is checked, or `until` has passed at the time of the response. */
  checkMute: CoordinatorCheckMute | null;
}

export interface CoordinatorDecision {
  n: number;
  chose: string;
  why: string;
  by: string;
  /** API 105: E:n names a Thread entry, #N names an Issue. */
  links: string[];
  createdEntry: number;
  createdAt: string;
}

export interface CoordinatorFlag {
  n: number;
  title: string;
  impact: string;
  blocking: boolean;
  blockingSince: string | null;
  /** Since the user can do it. Null while it must wait, or if it asks nothing of them. */
  canActSince: string | null;
  shelved: { entry: number; at: string } | null;
  state: string | null;
  status: Open<'open' | 'closed'>;
  statusSince: string;
  /** API 105: E:n names a Thread entry, #N names an Issue. */
  links: string[];
  createdEntry: number;
  createdAt: string;
  updatedAt: string;
  /** API 180: as on a Task. */
  checkMute: CoordinatorCheckMute | null;
  /**
   * API 199: reported as handled by the user, in that entry; checking: the Coordinator is having it verified. Null
   * once the Coordinator closed it or asked the user again, or passed it over twice, or the message was cancelled.
   */
  reported: { entry: number; at: string; checking: boolean } | null;
}

export interface CoordinatorQuestionAnswerInput {
  option?: string;
  text?: string;
}

export interface CoordinatorQuestionFeedback {
  needless?: true;
  differs?: 'advice' | 'idea' | 'unclear';
  why?: string;
  preferences?: { version: number; project: boolean; text: string }[];
  deputy?: 'right' | 'wrong';
  at: string;
}

export interface CoordinatorQuestionFeedbackInput {
  needless?: boolean;
  differs?: CoordinatorQuestionFeedback['differs'] | null;
  why?: string | null;
  deputy?: CoordinatorQuestionFeedback['deputy'] | null;
}

export type NumberedQuestionAnswer = CoordinatorQuestionAnswerInput & { n: number } & Pick<
    CoordinatorQuestionFeedback,
    'needless' | 'differs' | 'why'
  >;

export interface CoordinatorQuestionLookResponse {
  questions: CoordinatorQuestion[];
}

export interface CoordinatorPresenceInput {
  /** Milliseconds since the last input on this work page, from 0 through 600000. */
  idleMs: number;
}

export interface CoordinatorReadInput {
  seq: number;
}

export interface CoordinatorReadResponse {
  readSeq: number;
}

/** API 200: PUT /api/coordinators/:id/deputy-seen, as `read` is: the user looked at what the deputy took, up to this entry. */
export interface CoordinatorDeputySeenResponse {
  deputySeenSeq: number;
}

export interface CoordinatorQuestionGroupCancelInput {
  numbers: number[];
  reason?: string;
}

export interface CoordinatorQuestionGroupAnswerInput {
  note?: string;
  answers: NumberedQuestionAnswer[];
  /** API 200: changes what the deputy took. The Questions of the group that are not listed stay as they are. */
  change?: true;
}

type SubmittedQuestionAnswer = (
  | (CoordinatorQuestionAnswerInput & { n: number; skipped?: false })
  | { n: number; skipped: true }
) & { needless?: true; preferences?: string[] };

export interface CoordinatorQuestion {
  n: number;
  /** Nonempty replies (E:n), Worker(s) first and then the Router's explanation if available. */
  sources: string[];
  /** Latest version per source path at question time, overridden or extended by versions named in the question, impact or options. */
  materials: string[];
  /** API 183: the work it was about, as that stood when it was asked, or proposed. What came since changes nothing. */
  about: {
    /** forWorker; of the Coordinator's own the one Worker with a reply in the batch it asked from. null: none, or several. */
    worker: string | null;
    /** The Task that Worker had in hand (T<n>); null when it was never given one. */
    task: string | null;
  };
  question: string;
  impact: string;
  options: { name: string; description?: string }[];
  recommend: string;
  forWorker: string | null;
  /** Worker name and the proposing turn or latest delivered reply.
   * API 105: E:n names a Thread entry, #N names an Issue. */
  links: string[];
  askedEntry: number;
  /** Worker call that proposed this Question. Retained on release and cancellation. */
  proposedEntry: number | null;
  status: 'proposed' | 'open' | 'answered' | 'cancelled' | 'skipped';
  statusSince: string;
  answer: CoordinatorQuestionAnswerInput | null;
  feedback?: CoordinatorQuestionFeedback | null;
  /** The user's id, or `deputy` (API 200). */
  answeredBy: string | null;
  /**
   * API 200: what the deputy made of it. judging: it has it now, and the Question does not wait for the user yet.
   * left: it is the user's, why says so; without why and sure, the deputy came to nothing. decided: it took the
   * recommended option, entry being the question_decided that says so. Kept once the user answers or changes it.
   * null: the deputy never had it.
   */
  deputy: {
    state: 'judging' | 'looking' | 'left' | 'decided' | 'returned';
    look?: 'asked' | 'always';
    shown?: boolean;
    ready?: boolean;
    instead?: string;
    touches?: DeputyTouches | null;
    missing?: string | null;
    /** The earlier Question if this is a second attempt. */
    again?: number;
    why?: string | null;
    /** How likely the user would take the recommended option, 0 to 100. */
    sure?: number | null;
    entry?: number | null;
  } | null;
  cancelledBy: 'router' | 'system' | 'user' | 'deputy' | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export type CoordinatorQuestionGroupCancelResponse = CoordinatorQuestionGroupAnswerResponse;

export interface CoordinatorQuestionGroupAnswerResponse {
  rev: number;
  questions: CoordinatorQuestion[];
  entry: CoordinatorEntryVNext;
}

/** API 183: what only an opened group shows (GET question-groups/:group, by `askedEntry`). */
export interface CoordinatorQuestionGroupDetail {
  /** When it was sent to the user; null while it is a Worker's proposal, also one cancelled as such. */
  askedAt: string | null;
  /** The Thread entry of the submission; null while there is none and when every Question was cancelled. */
  answer: { seq: number; note: string | null } | null;
}

export type CoordinatorWorkerState = { since: string } & (
  /** API 178: review: a file it submitted waits for the user, and no Question of its does. */
  | { state: 'waiting_user'; waitingFor: 'question' | 'review' | 'conversation'; reason: null }
  | { state: 'working' | 'idle'; reason: null }
  | {
      state: 'error';
      reason: {
        kind: 'start_failed' | 'recovery_failed' | 'process_failed';
        error: SessionError | null;
        returnsOnMessage: boolean;
      };
    }
  | { state: 'waiting_system'; reason: { kind: DeviceWait } | ({ kind: 'usage_limit' } & UsageWait) }
);

/**
 * API 204: the git worktree a Worker's session runs in, its cwd, as the device last saw it. missing: its directory was
 * gone; recycled: it was removed, and is brought back when the Worker is reactivated.
 */
export interface CoordinatorWorkerWorktree {
  name: string;
  branch: string;
  /** The branch it was started from and merges into. */
  target: string;
  state: Open<'active' | 'missing' | 'recycled'>;
  /** Commits that are not in target. null, as dirty: git could not say, or nobody looked yet. */
  ahead: number | null;
  /** Files with changes that are not committed. */
  dirty: number | null;
  /** Its commits are in target; null: there is none on it yet, or git could not say. */
  integrated: boolean | null;
  observedAt: string | null;
}

export interface CoordinatorWorker {
  name: string;
  role: string | null;
  cwd: string;
  /** API 204: null: the session runs in no worktree the system made, in the project directory as a rule. */
  worktree: CoordinatorWorkerWorktree | null;
  agent: AgentId;
  provider: Open<ClaudeProvider> | null;
  model: string | null;
  effort: string | null;
  canWriteTasks: boolean;
  readOnly: boolean;
  independentCheck: boolean;
  fullContext: boolean;
  status: Open<'active' | 'archived'>;
  state: CoordinatorWorkerState | null;
  currentSessionId: string | null;
  sessions: {
    n: number;
    id: string;
    startedAt: string;
    endedAt: string | null;
    endedReason: CoordinatorSessionSwitchReason | null;
  }[];
}

interface ContextUsage {
  usedTokens: number | null;
  windowTokens: number | null;
  percent: number | null;
}

/** API 105: returned, inferred, failed, handed, inHistory and settlingRefused use E:n for entries.
 * Historical args are the unmodified call, including pre-105 references. */
type ToolCall = { tool: string; args: unknown } & ({ result: string } | { returned: string[] } | { rejection: string });

type BuiltinRouterCall = {
  tool: string;
  builtin: true;
  args: Record<string, string>;
  /** When the tool was called, from the corresponding session item. */
  at: string;
  item: number;
};

/**
 * interrupted (API 192): the turn the user stopped did not end, or nobody saw it end. moved (API 207): the folder of the
 * Project was moved.
 */
export type CoordinatorSessionSwitchReason =
  | 'dead'
  | 'moved'
  | 'requested'
  | 'tokens'
  | 'cache_expired'
  | 'interrupted';

/** API 96: the message_worker calls ('E:seq') refused while this Worker record was on its way (worker_settling), named once. */
type SettlingRefused = { settlingRefused?: string[] };

/** API 132. Description omitted from private conversations and after a private attachment. */
export interface WorkerBackgroundTask {
  description: string | null;
  startedAt: string;
  timedOut: boolean;
  // API 178: left out when not known, as in every record from before.
  /** claude's own word: local_bash, local_agent. */
  taskType?: string;
  /** The first line of a Bash command; left out where the description is null. */
  command?: string;
  /** The file on the device its output goes to; left out where the description is null. */
  outputPath?: string;
  /** How long that file was when the record was written; 0: nothing printed since the start. */
  outputBytes?: number;
  /** When it last grew. */
  outputAt?: string;
}

type WorkerTurnEnd = SettlingRefused & {
  /** API 230: question entry IDs. Absent while quota will resume automatically. */
  btw?: { asked: string[] };
  /** The user spoke in the Worker's session during a turn that is also visible to the Router. */
  userTalked?: true;
  workerSession: string;
  reply: string;
  outcome: Open<TurnOutcome | 'usage_limit'>;
  error: string | null;
  limit?: UsageWait & { rearms: number };
  git: { branch: string | null; head: string | null; dirty: number; headChanged: boolean | null } | null;
  contextUsage:
    | (ContextUsage & {
        estimated: boolean;
        cacheTtlMinutes: number;
        at: string;
        promptCacheExpiresAt: string | null;
      })
    | null;
  backgroundTasks: number;
  backgroundTaskDetails?: WorkerBackgroundTask[];
  tasks: { action: 'create_task' | 'drop_task'; ids: string[] }[];
  proposed?: string[];
  /** The last submission per path this turn, in submission order; absent when none (and on replies before API 92). */
  artifacts?: {
    id: string;
    title: string;
    path: string;
    files?: number;
    /** API 178: what the user should check in it, when the Worker wrote it. */
    for_user?: string;
    /** API 182: an acceptance page without what it shows: only whether that is a picture or a text. */
    page?: {
      summary: string;
      items: {
        id: string;
        title: string;
        result: CoordinatorPageResult;
        note?: string;
        before?: 'image' | 'text';
        now?: 'image' | 'text';
        /** API 187: of a plan page, in place of now. */
        after?: 'image' | 'text';
      }[];
      /** API 187: only a plan page has it: where the complete plan was on the device, absolute. */
      plan?: string;
    };
  }[];
  role: string | null;
  cwd: string;
  sessionNumber: number;
  turn: number;
  inferred: string[];
  unattributed: boolean;
};

type SystemEvent =
  | { event: 'preference_changed'; preference: CoordinatorPreference; dropped: string[] }
  /** API 165: the device lists other models, so the same words name others. preference: as it stands now. */
  | { event: 'models_changed'; moved: ModelMove[]; skipped: ModelSkip[]; preference: CoordinatorPreference }
  | { event: 'reminder_due'; reminders: Pick<CoordinatorReminder, 'id' | 'text' | 'dueAt'>[] }
  | ({ event: 'worker_stalled' } & CoordinatorWorkerStall & {
        worker: string;
        session: number;
        count: number;
        lastOutputAt: string | null;
        activity: string | null;
        usedTokens: number | null;
        tasks: string[];
        backgroundOnly: boolean;
        backgroundTaskDetails?: WorkerBackgroundTask[];
      })
  /** API 177: the system asked the Worker about its background tasks; expects info. */
  | {
      event: 'worker_wait_check';
      worker: string;
      session: number;
      /** The how-manyth time in this wait, from 1. */
      count: number;
      /** When the task that has run longest began. */
      oldestSince: string;
      tasks: string[];
      backgroundTaskDetails: WorkerBackgroundTask[];
    }
  | { event: 'worker_idle'; worker: string; since: string; tasks: string[] }
  | { event: 'conversation_idle'; worker: string; since: string; tasks: string[] }
  | {
      event: 'quiet';
      count: number;
      tasks: { id: string; status: string }[];
      workers: { name: string; state: string }[];
      /** API 178: the files the user shelved, as the version they shelved, each with its Task (T<n>). Absent: none. */
      shelved?: { id: string; task: string | null }[];
      flags?: { id: string; shelved: boolean; tasks: string[] }[];
    }
  /** API 180: the unfinished Tasks nobody worked on for a while and nothing open explained, for the Router; expects act. */
  | {
      event: 'task_check';
      tasks: {
        id: string;
        status: string;
        /** The last thing that happened to it. */
        since: string;
        /** The how-manyth time it is told since, from 1. */
        count: number;
        /** The active Workers it was assigned to: idle, error, or waiting (for background tasks, the check unanswered). */
        workers: { name: string; state: string }[];
        /** It was assigned, if only to Workers archived since. */
        assigned: boolean;
        dependsOn: string[];
      }[];
    }
  /** API 184: the open Flags nobody updated for a while in the working hours, or whose Tasks are all finished; expects act. */
  | {
      event: 'flag_check';
      /** The working time a Flag may go without an update. */
      everyMs: number;
      flags: {
        attention?: 'waiting' | 'later' | 'shelved' | 'reported';
        id: string;
        openedAt: string;
        updatedAt: string;
        /** Not updated for everyMs of working time. */
        stale: boolean;
        /** The Tasks it names, when all are done or dropped; else empty. */
        finished: { id: string; status: string }[];
      }[];
    }
  /**
   * API 212: files submitted for the user that they have not opened and nobody has asked them to look at, for the
   * Router; expects act. Each version is told once.
   */
  | {
      event: 'file_check';
      /** The working time since its submission a file may go unopened. */
      everyMs: number;
      files: {
        /** A<n>-<version>. */
        id: string;
        /** As CoordinatorArtifact.page of that version; null: another file. */
        page: CoordinatorArtifact['page'];
        /** The Task it was submitted for and its status then; null: none. */
        task: { id: string; status: string } | null;
        submittedAt: string;
        /** The earlier version the user read, gave LGTM or commented on last; null: none. */
        dealt: { id: string; state: 'lgtm' | 'read' | 'comments' } | null;
      }[];
    }
  /** API 189: a 7-day quota of an Agent went below a line of the file's `quota_alerts`, for the Router; expects info. */
  | {
      event: 'quota_alert';
      agent: string;
      /** The quota's own name, such as "seven_day" or "codex:10080". */
      window: string;
      /** What is left, a whole percentage rounded as the quota panel does; 0: used up. */
      left: number;
      below: number;
      resetsAt: string | null;
      /** What the user wrote in the rule, unchanged. */
      instructions: string;
    }
  /** API 189: that quota was reset, or is back at the line or above. alertSeq: the entry of its alert; expects info. */
  | { event: 'quota_recovered'; agent: string; window: string; below: number; alertSeq: number }
  /**
   * API 189: the user turned the quota alerts of this Coordinator on or off. inForce: the alerts not recovered from
   * when they were turned off, else empty. Expects info when there are any, else null: for the user only.
   */
  | {
      event: 'quota_alerts_switched';
      on: boolean;
      by: string;
      inForce: { agent: string; window: string; below: number; alertSeq: number }[];
    }
  /**
   * API 204: the system removed a worktree that nobody had used since `since`, everything in it committed and in target.
   * preservedPath: where its tmp/ was copied to. Expects info.
   */
  | {
      event: 'worktree_recycled';
      name: string;
      path: string;
      branch: string;
      target: string;
      branchDeleted: boolean;
      preservedPath: string | null;
      since: string;
    }
  /** API 204: nobody used a worktree as long, and the system left it, for what git said then (seen); expects act, once. */
  | {
      event: 'worktree_idle';
      /** API 226: null for the maker, absent in older entries. */
      madeBy?: { id: string; title: string | null } | null;
      name: string;
      path: string;
      branch: string;
      target: string;
      seen: {
        exists: boolean;
        branchExists: boolean;
        ahead: number | null;
        dirty: number | null;
        integrated: boolean | null;
      };
      since: string;
    }
  /** API 204: on reopening, the worktree the sessions of these Workers run in could not be brought back; expects act. */
  | { event: 'worktree_restore_failed'; name: string; path: string; workers: string[]; problem: string }
  /**
   * API 201: the user's own guidelines for this Coordinator, `lines` as they are after `changes`. By the user it goes
   * to the Router and expects info; the Router's own change is for the user only.
   */
  | { event: 'guidelines_changed'; by: Open<'user' | 'router'>; lines: string[]; changes: CoordinatorGuidelineChange[] }
  | { event: 'proposal_reminder' }
  /** What stood for review_reminder before API 178, its files in `links`: nothing writes it now, old Threads have it. */
  | { event: 'approval_reminder' }
  /**
   * API 178: files the Router asked nobody to review. for_user: the Worker wrote what to check; revised: a new
   * version of what the user commented on; plan: from a plan or design Worker, with nothing said about it.
   */
  | { event: 'review_reminder'; files: { id: string; why: 'for_user' | 'revised' | 'plan' }[] }
  /** API 199: the user reported the Flags in `links` as handled and a turn that read it did nothing with them. */
  | { event: 'flag_reminder' }
  | {
      event: 'autopilot_switched';
      level: AutopilotLevel;
      by: 'user' | 'schedule' | 'system';
      until: string;
      reason?: 'deputy_unavailable';
    }
  | { event: 'deputy_preferences_changed'; old: string; new: string }
  | { event: 'autopilot_report'; unsure: number[]; live: number[]; started: string[]; taken: number[] }
  | {
      event: 'file_reviewed';
      id: string;
      leave: DeputyReview['choices'];
      failed?: true;
    }
  /**
   * API 200: what the deputy made of a group of Questions, `group` their askedEntry, by number. Expects act once it
   * took any; with none taken, to and expects are null and the Thread does not show it.
   */
  | {
      event: 'question_decided';
      group: number;
      decided: { n: number; option: string; why: string; sure: number }[];
      left: number[];
      returned?: { n: number; missing: string }[];
    }
  | { event: 'questions_cancelled'; worker: string; questions: string[] }
  | { event: 'user_cancelled_questions'; questions: string[]; reason?: string }
  | { event: 'taken_over'; worker: string }
  | { event: 'handed_back'; worker: string; summary?: false }
  | { event: 'worker_reactivated'; worker: string }
  | { event: 'btw_failed'; worker: string; asked: string[]; reason: 'start_failed' | 'dead' | 'ended'; error?: string }
  | { event: 'worker_archived'; worker: string }
  | { event: 'interrupt_requested'; worker: string }
  /**
   * API 192: the user stopped the Router on this block. Entry numbers: words, what they had said to it there; calls,
   * the writes that had taken effect; left, the others it had to handle, which it does with this record's block.
   * Both words and left have those of the blocks stopped just before.
   */
  | { event: 'router_interrupted'; batch: number; words: number[]; calls: number[]; left: number[] }
  | { event: 'router_waiting'; reason: Omit<CoordinatorRouterReason, 'entry'> }
  | { event: 'router_stopped'; reason: Omit<CoordinatorRouterReason, 'entry'>; batch?: number; attempt?: number }
  | {
      event: 'session_switched';
      who: 'router';
      reason: 'usage_limit';
      fromModel: CoordinatorModelChoice;
      toModel: CoordinatorModelChoice;
      from: number;
      to: number;
      usedTokens?: number;
    }
  | {
      event: 'session_switched';
      who: string;
      reason: CoordinatorSessionSwitchReason | 'recap' | 'overview';
      usedTokens?: number;
      from: number;
      to: number;
      error?: Pick<SessionError, 'code' | 'message' | 'detail'>;
      /** Present only on a dead Worker's switch, whose record then expects act. */
      settlingRefused?: string[];
    }
  /** The user asked for a new session of the Router (next, the first time): for the user only, expects null (API 113). */
  | {
      event: 'switch_requested';
      who: string;
      model?: CoordinatorModelChoice;
      followsFile?: true;
      broadcast?: Omit<GlobalPreview['targets'][number], 'id' | 'title'> & { id: string; mode: GlobalPreview['mode'] };
    }
  | ({ workerSession: string } & SettlingRefused &
      (
        | { event: 'start_failed'; error: SessionError; sessionUnusable: boolean }
        | {
            event: 'ended';
            reason: 'failed' | 'lost' | 'halted';
            error: SessionError | null;
            failed: string[];
            handed: string[];
            resendHanded: boolean;
            returnsOnMessage: boolean;
          }
        | { event: 'recovered'; lostTasks: number }
        | {
            event: 'recovery_failed';
            reason: string;
            retryable: boolean;
            error: SessionError | null;
            returnsOnMessage: boolean;
          }
        | { event: 'waiting'; wait: 'usage_limit' | DeviceWait; since: string; waitSeq?: number }
        | { event: 'resumed'; wait: 'usage_limit' | DeviceWait; waitSeq?: number }
        | { event: 'input_failed' | 'input_unknown'; from?: string; automatic: boolean; error: SessionError | null }
      ))
  /** The user's words at entry could not be put on the device; they were dropped (held: 'dropped'). */
  | {
      event: 'attachment_delivery_failed';
      entry: number;
      code: string;
      file: string | null;
      message: string;
      worker?: string;
      via?: 'session';
    };

/**
 * E:<seq> for a reply, A<n>-<version> for an annotation; without a quote, a comment on the whole file (API 178);
 * item: on that item (C<n>) of an acceptance page, which that version must have (API 182).
 * file: the quote is from this Markdown file of the version, by its path among `files` (API 187); without it, from
 * the main file.
 * images: the pictures of a comment (API 193), which of the message's attachments they are, counted from 0; each an
 * image, in one comment only. With some, the text may be blank.
 * spot: on what the user marked on it (API 195).
 */
export type CoordinatorRef =
  | { to: string }
  | { to: string; quote: string; text: string; file?: string; images?: number[] }
  | { to: string; text: string; images?: number[] }
  | { to: string; item: string; text: string; images?: number[] }
  | { to: string; spot: CoordinatorSpot; text: string; images?: number[] };

/** API 195: a place marked on a web page or a picture. */
export interface CoordinatorSpot {
  /** On this one of the version's files, by its path among `files`; without it, on the main file. */
  file?: string;
  /** On this picture of an acceptance or plan page, which that version must have. */
  picture?: { item: string; side: 'before' | 'now' | 'after' };
  /** What of a web page was marked, as the page has it: up to 120 and 300 characters. A picture has none. */
  element?: { words: string; selector: string };
  /** On a picture, in shares of it (0–1); on a web page, in CSS pixels from the element's top left corner. */
  rect: { x: number; y: number; w: number; h: number };
  /** How wide the web page was, in CSS pixels. */
  pageWidth?: number;
  /** The picture taken of it, which of the message's attachments, as `images` are; null: none could be. */
  shot: number | null;
}

/** API 195: a spot as it is read, with the picture taken of it. */
export type CoordinatorShownSpot = Omit<CoordinatorSpot, 'shot'> & { shot: CoordinatorAttachment | null };

/** API 178: what the user did with a file they were asked to review, as the version they looked at (A<n>-<version>). */
export interface CoordinatorMessageReview {
  artifact: string;
  /** shelved: not now, which approves nothing. */
  verdict: 'lgtm' | 'read' | 'shelved';
}

export interface CoordinatorArtifactAnnotationsResponse {
  annotations: {
    entry: number;
    at: string;
    /** null: a comment on the whole file (API 178), or, with item, on that item of the page (API 182). */
    quote: string | null;
    item: string | null;
    /** API 187: the version's file the quote is from, by its path among `files`; null: the main file, or no quote. */
    file: string | null;
    /** API 195: what was marked; null: none of the marks. */
    spot: CoordinatorShownSpot | null;
    text: string;
    /** API 193: the pictures of the comment, in its order. */
    images: CoordinatorAttachment[];
  }[];
}

/** API 187. acceptance: what a Task changed for the user; plan: what a plan, which goes along with it, will change. */
export type CoordinatorPageKind = 'acceptance' | 'plan';

/** API 214: purpose of a report, independent of file format. */
export type CoordinatorReportKind = 'plan' | 'result';

/**
 * API 182. done: what the user now has; needs_user: what only they can judge. API 187, a plan page: planned, what they
 * will have; needs_user, what was decided for them and they may want otherwise; unsure, what the plan relies on and
 * nobody has checked; left_out, what they may expect and will not get.
 */
export type CoordinatorPageResult =
  | 'done'
  | 'not_done'
  | 'not_checked'
  | 'needs_user'
  | 'planned'
  | 'unsure'
  | 'left_out';

/** API 182: a picture, by the path it has among the version's files, or the exact text the product shows. */
export type CoordinatorPageShown = { image: string } | { text: string };

/**
 * API 182: an acceptance page, a file named *.acceptance.json: what a Task changed for the user, as its Worker wrote it.
 * API 187: or a plan page, a file named *.plan.json. The limits are checked when it is submitted.
 */
export interface CoordinatorAcceptancePage {
  follows?: string;
  /** API 187. */
  kind: CoordinatorPageKind;
  format: 1;
  /** API 187: only a plan page has it: the complete plan, by its path among the version's `files` (plan/index.md). */
  plan?: string;
  /** What is different for the user, and whether they have it yet; of a plan, what will be. */
  summary: string;
  /** 1 to 12, as written. The first is the main result and has a now, or an after on a plan page. */
  items: {
    /** C<n>, unique on the page, kept by later versions. */
    id: string;
    title: string;
    result: CoordinatorPageResult;
    /** Always there for needs_user and unsure. */
    note?: string;
    /** Only with a now or an after. */
    before?: CoordinatorPageShown;
    now?: CoordinatorPageShown;
    /** API 187: how it will be; a plan page has it in place of now. */
    after?: CoordinatorPageShown;
  }[];
}

/** API 182: GET /api/coordinators/:id/artifacts/:key/page. 404 when that version is neither kind of page. */
export interface CoordinatorAcceptancePageResponse {
  /** Whole, also after the version's files were cleared. */
  page: CoordinatorAcceptancePage;
  /** What the user last said of earlier versions and has not settled with LGTM or Read since, oldest first. */
  said: {
    entry: number;
    at: string;
    /** The version they wrote it on. */
    artifact: string;
    /** Titled as on that version; null: on the whole page. */
    item: { id: string; title: string } | null;
    /** This version has no such item. */
    missing: boolean;
    /** API 188: the passage it is on, in the version it was written on; null: on an item, or on the whole page. */
    quote: string | null;
    /** API 188: the file of that version the quote is from, by its path; null: the main file, or no quote. */
    file: string | null;
    /** API 195: what was marked on that version; one on a picture of an item has that `item`. */
    spot: CoordinatorShownSpot | null;
    text: string;
    /** API 193: the pictures of the comment, in its order. */
    images: CoordinatorAttachment[];
  }[];
  /**
   * Who checked this version last: a Worker with an independent check (the Router went on after its turn, or it
   * submitted the version), or the one who submitted it. entry: the turn to read about it, null until it ends.
   * null: a plan page (API 187), as nothing on it is made yet.
   */
  checked: { by: 'independent' | 'self'; worker: string; entry: number | null } | null;
  /** API 186: what the page shows that the Workers' sessions do not bear out, in the page's order. A plan page: pictures only. */
  unmatched: CoordinatorPageMark[];
}

/**
 * API 186: one picture or text of a page. Empty until the turn that submitted the version ended, and whenever it
 * cannot be told (a session's record is missing or cut, other Agents did a part of the work, the text is short).
 */
export interface CoordinatorPageMark {
  item: string;
  side: 'before' | 'now' | 'after';
  /** image: no Worker opened it since it last changed, nor another it may be in or made from; text: no tool put a line of it out. */
  kind: 'image' | 'text';
}

export interface CoordinatorHandledFlag {
  flag: string;
  title: string;
}

interface EntryContent {
  'user.message': {
    btw?: true;
    broadcastModel?: true;
    refs?: CoordinatorRef[];
    /** API 178. */
    review?: CoordinatorMessageReview[];
    /** API 199: the Flag they report as handled, with its title. */
    handled?: CoordinatorHandledFlag;
    shelved?: CoordinatorHandledFlag & { on: boolean };
    recap?: true;
    overview?: true;
    text: string;
    /** File ids (cfl_…), in order. The files are on the entry. */
    attachments?: string[];
    /** Omitted for words from the Router's composer, including direct address there. */
    via?: 'session';
    /** Legacy marker for the first message of a direct conversation in the Worker's session. */
    opens?: true;
  };
  'user.answer':
    | CoordinatorQuestionAnswerInput
    | {
        answers: SubmittedQuestionAnswer[];
        note?: string;
        /** API 200: those among them the deputy had taken otherwise, with the option it took. */
        changed?: { n: number; from: string }[];
      };
  'system.event': SystemEvent;
  'router.call':
    | (ToolCall & { builtin?: false; overview?: CoordinatorOverviewCard; recap?: { from: number; until: number } })
    | BuiltinRouterCall;
  'router.turn_end': { reply: string; contextUsage?: ContextUsage };
  'worker.call': ToolCall;
  /** Mid-turn notification (act, formerly info) or peer input (info). */
  'worker.message': { text: string };
  'worker.turn_end': WorkerTurnEnd;
}

export type CoordinatorEntry = {
  seq: number;
  at: string;
  from: string;
  to: string | null;
  expects: Open<'reply' | 'act' | 'info'> | null;
  /** API 105: E:n names a Thread entry, #N names an Issue. */
  links: string[];
  inBatch: number | null;
  byBatch: number | null;
  byAttempt: number | null;
  sessionId: string | null;
  turn: number | null;
  rejected: boolean;
} & { [Kind in keyof EntryContent]: { kind: Kind; content: EntryContent[Kind] } }[keyof EntryContent];

export interface CoordinatorBatchAttempt {
  n: number;
  routerSession: number | null;
  via: Open<'deliver' | 'replace'>;
  startedAt: string;
  endedAt: string | null;
  outcome: Open<'replied' | 'failed' | 'uncertain' | 'interrupted'> | null;
  sawTurnEnd: boolean;
  reason: string | null;
  error: string | null;
}

export interface CoordinatorBatch {
  n: number;
  createdAt: string;
  /** interrupted (API 192): the user stopped it; it is over, and not tried again. */
  state: Open<'processing' | 'done' | 'interrupted'>;
  entries: number[];
  attempts: CoordinatorBatchAttempt[];
}

export interface CoordinatorMessageInput {
  /** One Worker only, on /btw. */
  model?: CoordinatorModelChoice;
  /** At most 50 references. A /btw may include replies, but no annotations. */
  refs?: CoordinatorRef[];
  /**
   * API 231: Read alone for a waiting latest result, otherwise LGTM or shelving, at most one a file, for the Router only. 409 review_not_open when nobody asked for
   * the file or the request was withdrawn, when reading an older version or shelving/reading a file no longer waiting.
   */
  review?: CoordinatorMessageReview[];
  /** API 199: the Flag the user reports as handled, F13. For the Router only, with text and sendId alone. */
  handled?: string;
  /** Shelve a waiting Flag, or undo it. Only with text and sendId. */
  shelve?: { flag: string; on: boolean };
  /** May be blank when attachments, annotations, review, shelve or handled are given. Blank with handled: the default note stands in. */
  text: string;
  /** Upload ids (upl_…) from POST /api/attachments, at most 20, made by the same login, for the addressed Worker or Router. */
  attachments?: string[];
  /** Exact Worker name. When supplied, takes precedence over an @name at the start of text. */
  to?: string;
  /** Send in the Worker's session. Requires to. */
  via?: 'session';
  /** Required with via session. The takeover state observed by the sender. */
  takenOver?: boolean;
  /** Reactivate an archived Worker when sending this message. Requires to. */
  reactivate?: boolean;
  /**
   * API 185: what the sender calls this message, 1–64 characters, one per Coordinator. Sent again under the same
   * name it is not written again: the answer is the entry already there, whatever changed since.
   */
  sendId?: string;
}

/** Seq cursors, exclusive; omit both for the latest page. */
export interface CoordinatorThreadQuery {
  after?: number;
  before?: number;
  limit?: number;
}

/** Item cursors, exclusive; session is the Worker session's ordinal. */
export interface CoordinatorWorkerItemsQuery {
  after?: number;
  before?: number;
  limit?: number;
  session?: number;
}

type CoordinatorAttention =
  | {
      /** One group. API 190: only those of it still open are counted, and the words are the first of them. */
      kind: 'question';
      n: number;
      askedEntry: number;
      count: number;
      question: string;
      impact: string;
      forWorker: string | null;
      since: string;
    }
  | {
      /** API 178: one request to review files. */
      kind: 'review';
      /** The seq of the Router's request_review. */
      entry: number;
      /** Those still waiting, at least one, as asked: the latest version of each. */
      artifacts: { id: string; title: string; forUser: string | null; kind: CoordinatorReportKind | null }[];
      /** What starts after LGTM, in the Router's words. */
      note: string | null;
      since: string;
    }
  | { kind: 'router'; since: string }
  | { kind: 'flag'; n: number; title: string; impact: string; since: string };

/** API 213: the user is told of none of this Coordinator's notices, on any device. */
export interface CoordinatorNoticeMute {
  /** null: until it is turned off. May be in the past, and it is over then: the reader compares. */
  until: string | null;
  /** When it was set. */
  since: string;
}

export interface CoordinatorSummary {
  /** API 218: pending user decisions only. Absent when zero or unavailable to this login. */
  pendingToolConfirmations?: number;
  /** Shared stream events omit personal progress by sending null. */
  readSeq: number | null;
  settledReply: { seq: number; at: string; preview: string } | null;
  id: string;
  projectId: string;
  deviceId: string;
  title: string | null;
  state: Open<'open' | 'ended'>;
  createdAt: string;
  endedAt: string | null;
  /** Latest user message, answer, creation or reopening. */
  lastUserAt: string;
  /** Time of the last Thread entry. */
  lastActivityAt: string | null;
  started: boolean;
  router: Pick<CoordinatorRouter, 'state' | 'reason' | 'since'>;
  activeWorkerCount: number;
  workingWorkerCount: number;
  /**
   * At most 20: a Router that needs the user, then Questions and files to review by how long they have waited,
   * then Flags. Empty for an ended Coordinator.
   */
  attention: CoordinatorAttention[];
  attentionCount: number;
  /** API 200: whether autopilot is on. */
  autopilot: boolean;
  /** API 213. null: its notices are not muted. */
  noticeMute: CoordinatorNoticeMute | null;
  /** API 200: up to which entry the user looked at what the deputy took. Null: never, and on shared events. */
  deputySeenSeq: number | null;
  /** API 200: how many Questions the deputy took since. Null on shared events. */
  deputyUnseen: number | null;
}

export interface CoordinatorListResponse {
  /** A snapshot revision, comparable within the current connection generation. */
  rev: number;
  coordinators: CoordinatorSummary[];
}

type CoordinatorAgentChoice = Pick<CoordinatorWorker, 'agent' | 'model' | 'effort'> & {
  provider?: Open<ClaudeProvider> | null;
};

export type CoordinatorRouterMode = 'isolated' | 'in-project';

export interface CreateCoordinatorInput {
  projectId: string;
  /** The provider for the Router. */
  provider?: ClaudeProvider | null;
  /** Omitted settings come from coordinator.yaml. */
  routerModel?: CoordinatorModelChoice;
  features?: { notify_router?: boolean; worker_messages?: boolean };
  routerMode?: CoordinatorRouterMode;
}

export interface GlobalPreview {
  mode: 'temporary' | 'restore';
  summary: string[];
  targets: {
    id: string;
    title: string;
    switched: 'now' | 'next' | 'none';
    added: string[];
    removed: string[];
    changed: string[];
    settings: string[];
    models: string[];
  }[];
}

export interface CoordinatorToolConfirmation {
  key: string;
  tool: string;
  instruction: string;
  text: string;
  phase: 'pending' | 'checking';
  serverTime: string;
  deadline: string;
  preview: GlobalPreview;
}

export interface CoordinatorToolDecisionInput {
  decision: 'approve' | 'reject';
}

/** Only the decision was received. See the original router.call for the result. */
export interface CoordinatorToolDecisionResponse {
  ok: true;
}

export interface CoordinatorMeta {
  toolConfirmations?: CoordinatorToolConfirmation[];
  preference: CoordinatorPreference | null;
  /** API 201: the user's own guidelines for this Coordinator alone, before those of the file. [] without. */
  ownGuidelines: string[];
  projectId: string;
  deviceId: string;
  cwd: string;
  state: CoordinatorSummary['state'];
  createdAt: string;
  endedAt: string | null;
  title: CoordinatorStatus['title'];
  titleSetBy: CoordinatorStatus['titleSetBy'];
  /** The setting for the next Router session. */
  routerMode: Open<CoordinatorRouterMode>;
  features: Record<string, boolean> & {
    notify_router: boolean;
    worker_messages: boolean;
    /** API 189: whether quota alerts are given here, on unless the user turned them off. Also there without any rule. */
    quota_alerts: boolean;
  };
  /** The Router, fallback, and per-role defaults captured for this Coordinator. */
  defaults: Record<string, CoordinatorAgentChoice> & {
    router: CoordinatorAgentChoice;
    default: CoordinatorAgentChoice;
  };
  checks: CoordinatorChecks;
  /** Effective level, expiry and the automatic level that follows. */
  autopilot: AutopilotNow;
}

/** API 184: what the checks of Tasks, Flags and files go by now, the file's or the defaults. */
export interface CoordinatorChecks {
  /** Spans of every day in the time zone of the Vibench host, such as "09:00-13:00"; empty: neither the Flags nor the files are checked. */
  workHours: string[];
  taskAfterMs: number;
  /** Working time. */
  flagEveryMs: number;
  /** API 212: working time. */
  fileEveryMs: number;
  muteTaskMaxMs: number;
  muteFlagMaxMs: number;
  /** API 226: the idle limit for reminders and for occupied or never-used worktrees. */
  worktreeAfterMs: number;
}

export type WorkerColor = Open<'blue' | 'teal' | 'green' | 'violet' | 'magenta'>;

export interface WorkerDisplayInput {
  pinned?: boolean;
  color?: WorkerColor | null;
}

export interface WorkerDisplayResponse {
  worker: CoordinatorWorkerRegistration;
}

export interface CoordinatorWorkerRegistration extends Omit<CoordinatorWorker, 'state' | 'currentSessionId'> {
  switchRequested: boolean;
  pinnedAt: string | null;
  /** API 163: when it was last archived; null while active. */
  archivedAt: string | null;
  color: WorkerColor | null;
  contextSwitch: { tokens: number; cacheTokens: number } | null;
  currentSession: { n: number; id: string } | null;
}

interface CoordinatorWorkerStall {
  /**
   * turn, on an observation: the turn is over and the background task that has run longest, begun at since, has
   * run past the first wait check (API 177).
   */
  line: 'silent' | 'turn';
  /** The start of the period measured against this threshold. */
  since: string;
}

export interface CoordinatorWorkerObservation {
  /** Matches a name in the Worker registrations. */
  name: string;
  state: CoordinatorWorkerState | null;
  takeover: { since: string; talked: boolean } | null;
  takeoverAsked: boolean;
  interruptible: boolean;
  failStreak: number;
  failing: boolean;
  /** Whether an input arriving now would start a new session, and why. */
  nextInputSwitch: CoordinatorSessionSwitchReason | null;
  stalled: CoordinatorWorkerStall | null;
  /** Start of a still-running turn over the duration threshold, independent of silence. */
  longTurnSince: string | null;
  authSource: string | null;
  authMismatch: boolean;
  activity: { text: string; since: string } | null;
  /** Of the current session. */
  retrying: SessionRetry | null;
  /** Last instruction the Router successfully recorded for this Worker. */
  lastMessage: { text: string; at: string; seq: number } | null;
  backgroundTasks: number | null;
  lastTurnEndedAt: string | null;
  /** Latest input, output or turn boundary on the current session, if observed. */
  lastActivityAt: string | null;
  /** Effort reported on the current session's latest start, independent of the registration. */
  observedEffort: string | null;
  contextUsage: (ContextUsage & { at: string }) | null;
}

export interface CoordinatorRouterVNext extends CoordinatorRouter {
  /** `choice`: what the current session was opened with, which a later change of the defaults leaves as it is. */
  session: {
    n: number;
    id: string;
    mode: Open<CoordinatorRouterMode>;
    choice: { agent: AgentId; model: string | null; effort: string | null };
    /** API 122: when the session was opened. Its process may have gone and come back since. */
    startedAt: string;
    /** API 122: the last time anything went into it or came out of it; null: nothing yet. */
    lastActivityAt: string | null;
    /** API 122: the effort the Agent said it runs at, which `choice.effort` null leaves to it; null: not known. */
    observedEffort: string | null;
    /** API 122. */
    contextUsage: (ContextUsage & { at: string }) | null;
    /** Only this registration. An explicit override can equal a later host default. */
    contextSwitch: { defaultTokens: number; overrideTokens: number | null; tokens: number; measured: boolean };
  } | null;
  needsUser: boolean;
  /** Automatic retries of the current block, or zero when no block is processing. */
  autoRetries: number;
  switchRequested: boolean;
  /** API 192: the user stopped the current block, and it has not ended yet. */
  interrupting: boolean;
  /** API 192: stopped, the Router waits until then for the user to speak; whatever else comes queues. */
  holdUntil: string | null;
  /** All Router registrations, including the current session, in ascending ordinal order. */
  sessions: { n: number; id: string }[];
  authSource: string | null;
  authMismatch: boolean;
  /** Of the current session. */
  retrying: SessionRetry | null;
  currentBlock: number | null;
  /** Includes all eligible entries, even those behind the first pending entry. */
  pending: { count: number };
}

interface CoordinatorThreadWatermarks {
  /** Both watermarks are null for an empty Thread. */
  lastSeq: number | null;
  /** Seq through which placement and blocks are settled. Can be 0. */
  stableSeq: number | null;
}

export interface CoordinatorTaskDetail extends Omit<CoordinatorTask, 'note'> {
  /** All notes, oldest first. Router notes have a null author. */
  notes: { by: string | null; at: string; text: string }[];
  /** Artifact ids: those of the Worker reply that approved it (done), or its files the user accepted; else empty. */
  evidence: string[];
}

/**
 * A file a Worker submitted (A<n>-<version> including version one, legacy bare IDs pin version one), a snapshot taken then. Its bytes: GET /api/coordinators/:id/files/:fileId.
 */
export interface CoordinatorArtifact {
  kind: CoordinatorReportKind | null;
  /** The plan page this acceptance page implements, approved on this version or a later one. */
  follows: { artifact: string; approved: boolean } | null;
  /** Latest acceptance pages implementing any version of this plan page, in submission order. */
  followedBy: string[];
  /** Snapshot members relative to the main file's directory. Kept after clearing. */
  files: { path: string; fileId: string; name: string; mime: string; size: number }[];
  n: number;
  version: number;
  clearedAt: string | null;
  title: string;
  worker: string;
  /** The Worker session's ordinal; null if unknown. */
  sessionNumber: number | null;
  turn: number | null;
  /** The worker.turn_end of that turn; null until the turn ends. */
  turnEndEntry: number | null;
  /** The worker.call that submitted it. */
  entry: number;
  /** Absolute, on the device, when submitted. */
  path: string;
  name: string;
  mime: string;
  size: number;
  fileId: string;
  createdAt: string;
  /** API 178: what the user should check in it, in the Worker's words. A page: the titles of its needs_user items. */
  forUser: string | null;
  /** API 182: how many items of each result a page has, those its kind (API 187) does not know 0; null: another file. */
  page: ({ kind: CoordinatorPageKind } & Record<CoordinatorPageResult, number>) | null;
  /**
   * API 212: the latest version of a file submitted for the user (a report or one with forUser), its content there, that
   * the user has not opened (PUT …/artifacts/:n/versions/:version/opened).
   */
  unopened: boolean;
  /**
   * API 178: the Task (T<n>) the Worker had when it submitted the file, text its title. Without a Task, the first
   * line of what the turn was given. null: neither is known.
   */
  about: { task: string | null; text: string } | null;
}

/** API 178: where a file (A<n>, not a version of it) the user was asked to review, or commented on, stands now. */
export interface CoordinatorReview {
  n: number;
  /** withdrawn: the Router took the request back before the user dealt with it. */
  state: 'waiting' | 'lgtm' | 'read' | 'comments' | 'shelved' | 'withdrawn';
  /** The version asked for while it waits, otherwise the one dealt with or withdrawn. A newer one can exist. */
  version: number;
  /** The latest request. null: nobody asked, or it was withdrawn before the user commented. LGTM needs one. */
  request: { entry: number; at: string; note: string | null } | null;
  /** The entry that made it so: the request, the user's message or the withdrawal. */
  entry: number;
  at: string;
  /** How many comments on this file that message holds. */
  comments: number;
  /** Why it was withdrawn. */
  reason: string | null;
  deputy: DeputyReview | null;
  /** API 200: when work started on this version without a word from the user, who can still give one. */
  started: string | null;
}

/** A file the user attached to their words. Its bytes: GET /api/coordinators/:id/files/:fileId. */
export interface CoordinatorAttachment {
  fileId: string;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  /** Put on the device and available at its local path. */
  delivered: boolean;
}

/**
 * A file a Worker's reply mentions, as it is now on the device (not a snapshot). Read it by n:
 * GET /api/coordinators/:id/reply-files/:n, and /state.
 */
export interface CoordinatorReplyFile {
  n: number;
  /** Absolute, on the device. */
  path: string;
  name: string;
  /** The latest Artifact of the same path submitted before the reply; null: none. */
  artifact: number | null;
  artifactVersion: number | null;
}

/** GET /api/coordinators/:id/reply-files/:n/state: a stat, no hash. */
export type CoordinatorReplyFileState =
  | { state: 'live'; size: number; modifiedAt: string }
  | { state: 'gone' | 'offline' | 'unreadable' };

/** Why the user's words are held, or why they were dropped (placement.held). */
export type CoordinatorHeldDetail =
  | { kind: 'retrying'; code: string; at: string; tries: number; file?: string; message?: string }
  | { kind: 'attachments_failed'; code: string; at: string; file?: string; message?: string }
  | { kind: 'worker_archived'; code: 'worker_archived'; at: string }
  /** The user cancelled them (POST …/messages/:seq/cancel) before the Router or the Worker was given them. */
  | { kind: 'cancelled'; at: string };

interface CoordinatorReminder {
  /** The Coordinator's short ID, e.g. R3. */
  id: string;
  dueAt: string;
  text: string;
  createdAt: string;
}

export interface CoordinatorOverviewText {
  text: string;
  refs: string[];
}
export interface CoordinatorOverviewCard {
  highlight: CoordinatorOverviewText | null;
  waiting: (CoordinatorOverviewText & { tasks: number[] })[];
  lines: {
    name: string;
    now: CoordinatorOverviewText | null;
    rows: (CoordinatorOverviewText & { tasks: number[] })[];
  }[];
  unplaced: number[];
  /**
   * API 178: the files waiting for the user or shelved when the card was written, as the latest version then.
   * version: the one asked for or shelved. Absent on cards from before.
   */
  reviews?: {
    artifact: string;
    state: 'waiting' | 'shelved';
    version: number;
    title: string;
    task: number | null;
  }[];
  raw?: string;
  returned?: true;
  tasks: { n: number; status: CoordinatorTask['status']; workers: string[] }[];
  cited: Record<string, string>;
}

export interface CoordinatorRecapItem {
  text: string;
  refs: string[];
}
export interface CoordinatorRecap {
  headline: string;
  outcome?: CoordinatorRecapItem;
  waiting?: CoordinatorRecapItem[];
  findings?: CoordinatorRecapItem[];
  done?: CoordinatorRecapItem[];
  decided?: CoordinatorRecapItem[];
  running?: CoordinatorRecapItem[];
}
/** API 205: which cards GET /coordinators/:id/cards lists. */
export type CoordinatorCardKind = 'recap' | 'overview';
export interface CoordinatorCard {
  /** The Thread entry of the call that wrote it: where its card stands. */
  seq: number;
  /** When the user asked for the Recap; when the Overview was written. */
  at: string;
  /** Markdown of the Router's. The Recap's headline; what is most worth noticing in the Overview, else its lines by name. */
  headline: string;
}
/** API 205: every one written, the latest on top. */
export interface CoordinatorCardsResponse {
  cards: CoordinatorCard[];
}
type RecapMessage = { seq: number; at: string; text: string };
export interface CoordinatorTaskVNext extends Omit<CoordinatorTaskDetail, 'content' | 'notes'> {
  /**
   * API 182: the latest version (A<n>-<version>) of its acceptance page, whichever Worker submitted it; null: none.
   * API 187: of its plan page, while it has no acceptance page.
   */
  page: string | null;
  summary: string;
  latestNote: CoordinatorTaskDetail['notes'][number] | null;
}

/** Assembled overview, also returned by creation. */
export interface CoordinatorDetailVNext extends CoordinatorThreadWatermarks {
  overviewCard: { previous: { seq: number; at: string } | null };
  recap: {
    last: (RecapMessage & { after: number }) | null;
    earlier: RecapMessage[];
    previous: { seq: number; at: string } | null;
  };
  rev: number;
  summary: CoordinatorSummary;
  meta: CoordinatorMeta;
  status: Pick<CoordinatorStatus, 'goal' | 'summary' | 'next' | 'updatedAt'>;
  tasks: CoordinatorTaskVNext[];
  decisions: CoordinatorDecision[];
  flags: CoordinatorFlag[];
  workers: CoordinatorWorkerRegistration[];
  workerStates: CoordinatorWorkerObservation[];
  router: CoordinatorRouterVNext;
  questions: CoordinatorQuestion[];
  /** Every Artifact version in submission order. */
  artifacts: CoordinatorArtifact[];
  /** By file number. Files nobody asked about and the user never commented on are not there. */
  reviews: CoordinatorReview[];
  /** Pending reminders, soonest due first. */
  reminders: CoordinatorReminder[];
  readSeq: number | null;
}

type WorkerEnded = Extract<SystemEvent, { event: 'ended' }>;

type EntryContentVNext = Omit<EntryContent, 'system.event'> & {
  'system.event':
    | Exclude<SystemEvent, WorkerEnded>
    | (WorkerEnded & {
        /** Handed entry references confirmed in conversation history. Older entries may lack this evidence. */
        inHistory?: string[];
      })
    /** cause: why the Server ended it by itself; absent when the user did (API 93). */
    | { event: 'coordinator_ended'; cause?: 'system_upgrade' }
    | { event: 'coordinator_reopened' };
};

export type CoordinatorEntryVNext = Omit<
  CoordinatorEntry,
  'kind' | 'content' | 'sessionId' | 'inBatch' | 'byBatch' | 'byAttempt'
> & {
  /** The registration that produced the entry. `who` is `router` or the Worker name. */
  session: { who: string; n: number; id: string } | null;
  /**
   * The Worker session the entry's words went into (API 99): a user.message to a Worker, in its session or by
   * `@name`, and the Router's open_worker and message_worker calls; a session the words themselves switched to
   * included. Null for everything else and for words not put into a session.
   */
  inputSession: { n: number; id: string } | null;
  placement: {
    inBatch: number | null;
    byBatch: number | null;
    byAttempt: number | null;
    /**
     * 'attachments' until the files are on the device; 'worker' while waiting to send in order
     * to the Worker; 'dropped' for an entry that will never be sent.
     */
    held: 'attachments' | 'worker' | 'dropped' | null;
    heldDetail: CoordinatorHeldDetail | null;
  };
  /** Only the first user.message of a start with Issue tags. Also present on truncated previews. */
  deckStart?: DeckStartMetadata;
  /** user.message only: the `sendId` it was sent with. Also present on truncated previews. */
  sendId?: string;
  /** user.message with attachments only. */
  attachments?: CoordinatorAttachment[];
  /** worker.turn_end only: the files its reply mentions that were found to be files. */
  replyFiles?: CoordinatorReplyFile[];
  /** worker.turn_end only: whether its paths have been looked up (replyFiles can still grow until then). */
  replyFilesChecked?: boolean;
} & { [Kind in keyof EntryContentVNext]: { kind: Kind; content: EntryContentVNext[Kind] } }[keyof EntryContentVNext];

interface CoordinatorSeqRange {
  count: number;
  firstSeq: number | null;
  lastSeq: number | null;
}

export interface CoordinatorBlockSummary {
  n: number;
  createdAt: string;
  state: CoordinatorBatch['state'];
  inputs: CoordinatorSeqRange;
  outputs: CoordinatorSeqRange;
  replySeq: number | null;
  /** Up to the latest ten attempts, in attempt order. */
  attempts: CoordinatorBatchAttempt[];
  attemptCount: number;
}

/** Use CoordinatorThreadQuery with at most one exclusive cursor. `after: 0` starts at the beginning. Default limit 50, max 200. */
export interface CoordinatorThreadPageVNext extends CoordinatorThreadWatermarks {
  rev: number;
  /** Ascending by seq. Content over 64 KiB is marked truncated and can be read in full by seq. */
  entries: (CoordinatorEntryVNext & { truncated?: true })[];
  blocks: CoordinatorBlockSummary[];
  hasBefore: boolean;
  hasAfter: boolean;
}

/** Single entry with its full content and the summaries named by its placement. 404 entry_not_found. */
export interface CoordinatorEntryResponse {
  rev: number;
  entry: CoordinatorEntryVNext;
  blocks: CoordinatorBlockSummary[];
}

/** mine: the user's words in the Thread and answers. received: replies to them. all: both, and the rest that was written. */
export type CoordinatorSearchScope = 'mine' | 'received' | 'all';

/** POST /api/coordinators/:id/search: the whole Thread, whatever the page has read, and what the Workers wrote in their sessions. */
export interface CoordinatorSearchInput {
  /** At most 256 characters. Blank lists everything in the scope but write_status calls and 'session.text'. */
  query: string;
  scope: CoordinatorSearchScope;
  /** The cursor a previous page gave: what is older than it. */
  before?: string;
  /** 1–100, default 50. */
  limit?: number;
}

export interface CoordinatorSearchHit {
  /** Unique in a result list: 'E:129', for 'session.text' 'S:<sessionId>:<itemId>'. */
  key: string;
  /** The Thread entry a click goes to. null: 'session.text' of a turn that has no reply in the Thread (yet). */
  seq: number | null;
  at: string;
  kind:
    | 'user.message'
    | 'user.answer'
    | 'router.turn_end'
    | 'worker.turn_end'
    | 'worker.message'
    | 'router.call'
    | 'worker.call'
    /** What a Worker wrote in its session on the way to its reply. Not in the Thread; only in the scope `all`. */
    | 'session.text';
  /** 'user', 'router' or a Worker's name. */
  from: string;
  to: string | null;
  /** The tool of a call. */
  tool?: string;
  /**
   * Said in a Worker's session (a direct talk): the user's words there, the turn ends only they caused, and
   * 'session.text' of such a turn.
   */
  viaSession?: true;
  /** A question asked on the side, or its answer: the Thread draws both in one card, `viaSession` or not. */
  btw?: true;
  /** The beginning without a query; else the stretch around the first hit. */
  text: string;
  cutStart: boolean;
  cutEnd: boolean;
  /** Where in `text` the words are, [start, end), in order, none over another. */
  hits: [number, number][];
  /** How many places in the whole message; 0 without a query. */
  hitCount: number;
  /** user.message: how many attachments. */
  files: number;
  /** user.message (API 178): the files it read, gave LGTM or shelved; the other files among its links were commented on. */
  review?: CoordinatorMessageReview[];
  /** user.message (API 199): the Flag it reports as handled. */
  handled?: CoordinatorHandledFlag;
  shelved?: CoordinatorHandledFlag & { on: boolean };
  /**
   * The entry's links as the Thread gives them (API 105): the Questions an answer covered, the Task, Question,
   * Decision, Flag, Artifact or Issue a call made or changed, a Worker's name. Empty for 'session.text'.
   */
  links: string[];
  /** 'session.text': whose session, which of that Worker's, and the item and turn there. */
  session?: { worker: string; n: number; item: number; turn: number | null };
}

export interface CoordinatorSearchResponse {
  /** Newest first, of the scope asked for. */
  hits: CoordinatorSearchHit[];
  /** How many the same query finds in each scope, whichever was asked for. */
  totals: Record<CoordinatorSearchScope, number>;
  /** null: nothing older. */
  before: string | null;
}

export interface CoordinatorBlockResponse {
  rev: number;
  block: CoordinatorBlockSummary;
  /** All attempts, including any open attempt. */
  attempts: CoordinatorBatchAttempt[];
}

export interface CoordinatorEntryCommandResponse {
  rev: number;
  entry: CoordinatorEntryVNext;
}

export type CoordinatorMessageResponseVNext = CoordinatorEntryCommandResponse;
/** POST /api/coordinators/:id/messages/:seq/cancel, an empty body. The entry as it is now: cancelled. */
export type CoordinatorCancelMessageResponse = CoordinatorEntryCommandResponse;
/** Interrupt, archive, take over or hand back a Worker. The entry records the accepted request. */
export type CoordinatorWorkerActionResponse = CoordinatorEntryCommandResponse;

export interface CoordinatorRetryResponseVNext {
  rev: number;
  summary: CoordinatorSummary;
  router: CoordinatorRouterVNext;
}

/** API 192: POST /api/coordinators/:id/router/interrupt, answered as the retry is. The block the user saw it on. */
export interface CoordinatorRouterInterruptInput {
  batch: number;
}

export type AutopilotLevel = 'off' | 'low' | 'mid' | 'high';
export interface DayPart {
  from: string;
  rest: AutopilotLevel | null;
}
export interface AutopilotNow {
  level: AutopilotLevel;
  by: 'schedule' | 'user';
  until: string;
  part: 'work' | 'rest';
  next: AutopilotLevel;
}
export interface DeputyPassageInput {
  text: string;
  projectOnly: boolean;
  coordinatorId: string;
  question: number;
}
export interface DeputyPassageResponse {
  version: number;
}
export interface UpdateDeputyAlwaysInput {
  on: boolean;
}
export interface DeputyAccuracy {
  counted: number;
  since: string | null;
  levels: {
    level: Exclude<AutopilotLevel, 'off'>;
    taken: number;
    differs: number;
    excused: number;
    questions: {
      coordinatorId: string;
      n: number;
      question: string;
      title: string | null;
      result: 'same' | 'differs' | 'excused';
    }[];
  }[];
}
export interface AutopilotSettings {
  always: boolean;
  day: DayPart[];
  timeZone: string;
  preferences: string;
  preferencesBy: { by: 'user' | 'router'; coordinatorId: string | null; at: string } | null;
  coordinators: { id: string; title: string | null; level: AutopilotLevel; until: string }[];
  deputy: { ready: boolean; reason: string | null };
}
export interface UpdateAutopilotDayInput {
  day: DayPart[];
  was: DayPart[];
}
export interface UpdateDeputyPreferencesInput {
  text: string;
  was: string;
}
/** API 241: the deputy's system prompt, Vibench's own or the user's. */
export interface DeputyPrompt {
  /** The template in force: {{rate}} and {{preferences}} are filled as a session starts. */
  text: string;
  /** This version's own. */
  builtin: string;
  /** The two parts nobody can change, in the order they come. */
  fixed: string[];
  /** null: Vibench's own is in force. */
  changedAt: string | null;
  /** Vibench's own was updated after the user changed it. */
  outdated: boolean;
}
/** Vibench's own word for word goes back to it. was: the text the user saw. */
export interface UpdateDeputyPromptInput {
  text: string;
  was: string;
}
export type DeputyTouches = 'easy' | 'dev' | 'live' | 'yours';
export interface DeputyReview {
  state: 'looking' | 'done' | 'failed';
  since: string;
  version: number;
  choices: { item: string; touches: 'live' | 'yours'; missing?: string }[];
}

/** PATCH /api/coordinators/:id. At least one field is required. */
export interface UpdateCoordinatorInput {
  title?: string;
  /** API 189: turns the quota alerts of this Coordinator on or off. */
  quotaAlerts?: boolean;
  autopilot?: { level: AutopilotLevel; minutes?: 30 | 60 | 120 } | { follow: true };
  /**
   * API 213: mutes its notices until then, until null: until turned off; null turns that off. Nothing is written on the
   * Thread. 400 invalid_request: `until` is not to come.
   */
  noticeMute?: { until: string | null } | null;
}

/** One line of a Coordinator's own guidelines that changed. n: its number, of a removed one the number it had. */
export interface CoordinatorGuidelineChange {
  kind: Open<'added' | 'changed' | 'removed'>;
  n: number;
  text: string;
  /** changed: the text before. */
  from?: string;
}

/** API 201: PUT /api/coordinators/:id/guidelines. All the lines, and all those the user saw as they changed them. */
export interface CoordinatorGuidelinesInput {
  lines: string[];
  was: string[];
}

export interface CoordinatorRouterSwitchResponse extends CoordinatorRetryResponseVNext {
  switched: 'none' | 'next' | 'now';
}

export interface CoordinatorWorkerSwitchResponse {
  rev: number;
}

export interface CoordinatorRenameResponse {
  rev: number;
  summary: CoordinatorSummary;
  meta: CoordinatorMeta;
}

/** Agent, Model and Effort as the user picks them for a Coordinator; a null effort is not specified. */
export type CoordinatorRouterModelInput = { model: CoordinatorModelChoice } | { followFile: true };

export interface CoordinatorRouterThresholdInput {
  sessionId: string;
  expectedOverrideTokens: number | null;
  windowTokens: number | null;
  /** A whole number of thousands of tokens, or null to follow the host default. */
  tokens: number | null;
}

export interface CoordinatorModelChoice {
  agent: AgentId;
  model: string;
  effort: string | null;
}

export interface CoordinatorPreferredModel {
  text: string;
  choice: CoordinatorAgentChoice | null;
  problem:
    | 'unknown_model'
    | 'ambiguous_model'
    /** API 217: several of Pi's providers have it, and the entry does not say which: pi/opus. */
    | 'ambiguous_provider'
    | 'unsupported_effort'
    /** API 217: an effort after a slash, as it was written before the colon. */
    | 'slash_effort'
    | 'agent_unavailable'
    | 'catalog_unknown'
    | 'claude_only'
    | 'router_unsupported'
    | null;
}
/** API 165: an alias that names another model now. Without the Agent and the effort it was written with. */
export interface ModelMove {
  alias: string;
  /** null: it was not usable before. */
  from: string | null;
  to: string;
}
/** API 165: an entry that was usable and is not any more. */
export interface ModelSkip {
  text: string;
  problem: NonNullable<CoordinatorPreferredModel['problem']>;
  /** unsupported_effort: the model the words name now. Otherwise the one they named before. */
  model: string | null;
  /** Who ran on it and uses another entry now: router, default or a role. Empty for a spare. */
  usedBy: string[];
}
export interface CoordinatorRolePreference {
  name: string;
  description: string;
  instructions: string;
  /** Empty means follow the Worker default. Keep unavailable entries to distinguish an exhausted list. */
  models: CoordinatorPreferredModel[];
  readOnly: boolean;
  canWriteTasks: boolean;
  independentCheck: boolean;
  fullContext: boolean;
}
export interface CoordinatorPreferenceFile {
  scope: 'project' | 'global';
  path: string;
  state: 'ok' | 'invalid' | 'missing' | 'unreadable';
  problems: string[];
}
export interface CoordinatorPreference {
  broadcast?: { id: string; at: string; mode: GlobalPreview['mode'] };
  source: CoordinatorPreferenceFile['scope'] | 'builtin';
  files: CoordinatorPreferenceFile[];
  appliedAt: string;
  overrides: { path: string; by: 'start' | 'session' | 'user' }[];
  router: {
    fileModels?: CoordinatorPreferredModel[];
    models: CoordinatorPreferredModel[];
    readProject: boolean;
    notify: boolean;
    workerMessages: boolean;
    contextLimit: number | null;
    /** API 180: `checks` of the file in ms, null the default. Absent in snapshots of before. */
    checks?: {
      taskAfterMs: number | null;
      /** API 184. */
      flagEveryMs?: number | null;
      /** API 212. */
      fileEveryMs?: number | null;
      muteTaskMaxMs: number | null;
      muteFlagMaxMs: number | null;
    };
    /** API 184: `work_hours` of the file as written ("09:00-13:00"), null the default. Absent in snapshots of before. */
    workHours?: string[] | null;
  };
  worker: { models: CoordinatorPreferredModel[] };
  roles: CoordinatorRolePreference[];
  guidelines: string;
  /**
   * API 189: `quota_alerts` of the file: when less than `below` percent of a 7-day quota of the Agent is left, the
   * Router is given the instructions. Empty: no rules. Absent in snapshots of before.
   */
  quotaAlerts?: { agent: string; below: number; instructions: string }[];
  /** API 204: `worktrees` of the file: how long one that nobody uses stays, in ms; null the default. Absent as above. */
  worktrees?: { recycleAfterMs: number | null };
  /** API 200: what the deputy runs on. Absent in snapshots of before. */
  deputy?: { models: CoordinatorPreferredModel[] };
}

export interface CoordinatorPreferenceReloadResponse extends CoordinatorRenameResponse {
  dropped: string[];
}

/** End and Reopen have empty request bodies. */
export interface CoordinatorLifecycleResponse extends CoordinatorRenameResponse {
  router: CoordinatorRouterVNext;
}

/** Dedicated Worker item page. The query still selects by ordinal; the response identifies the actual session. */
export interface CoordinatorWorkerItemsResponseVNext extends ItemPage {
  sessionId: string;
}

export type CoordinatorDetail = CoordinatorDetailVNext;
export type CreateCoordinatorResponse = CoordinatorDetailVNext;
type OverviewHead = Pick<CoordinatorDetail, 'rev' | 'lastSeq' | 'stableSeq' | 'readSeq'>;
export interface CoordinatorParts
  extends Omit<CoordinatorDetail, keyof OverviewHead | 'recap' | 'overviewCard' | 'status'> {
  status: CoordinatorDetail['status'] & Pick<CoordinatorDetail, 'recap' | 'overviewCard'>;
  archivedWorkerStates: CoordinatorWorkerObservation[];
}
export type CoordinatorPart = keyof CoordinatorParts;
export interface CoordinatorOverviewRead extends OverviewHead {
  digests: Record<CoordinatorPart, string>;
  parts: Partial<CoordinatorParts>;
}
export type GetCoordinatorResponse = CoordinatorOverviewRead;
export type CoordinatorThreadPage = CoordinatorThreadPageVNext;
export type CoordinatorMessageResponse = CoordinatorMessageResponseVNext;
export type CoordinatorWorkerItemsResponse = CoordinatorWorkerItemsResponseVNext;
export type CoordinatorRetryResponse = CoordinatorRetryResponseVNext;

/** Global configuration on a device, before a project exists. */
export interface DeviceCoordinatorPreferenceResponse {
  preference: CoordinatorPreference;
  agents: {
    agent: AgentId;
    canRunCoordinator: boolean;
    login: 'ready' | 'not_installed' | 'not_logged_in' | 'unknown';
  }[];
  models: {
    coordinator: CoordinatorModelChoice;
    worker: CoordinatorModelChoice;
    roles: { name: string; choice: CoordinatorModelChoice }[];
  } | null;
}
