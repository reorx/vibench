import type { CoordinatorRow } from './schema.ts';
import type { AgentId, ClaudeRuntime, CommandPayload, ProtocolError, ResultPayload } from '@vibench/protocol';
import type { OpenOptions, SessionsApi, WriteWatch } from '@vibench/sessions';
import type { SQLiteAsyncDatabase } from 'drizzle-orm/sqlite-core';

/** A synchronous drizzle database or a transaction of one: the host's connection (node:sqlite in the server). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CoordinatorsDb = SQLiteAsyncDatabase<'sync', any, any>;
/** The caller's transaction, or the database itself. Callbacks of a transaction must not await (K11). */
export type Tx = CoordinatorsDb;

export interface CoordinatorsLog {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** What the package needs from the system that runs it (kb/plans/coordinator/index.md「包和 host 之间」). */
/** A missing key is unknown, false is known absent, otherwise models map to their efforts. */
export type AgentCatalog = Partial<Record<AgentId, false | Readonly<Record<string, readonly string[]>>>>;
/** unasked: Agents whose part is an earlier answer, the device was not asked for it now. */
export interface CatalogInspection {
  catalog: AgentCatalog;
  unasked: readonly AgentId[];
}
/** A start of a device: the id the system gave it, new at each one, and when it was by the device's own clock. */
export interface DeviceBoot {
  id: string;
  at: string;
}
/** A quota of an Agent's account, as a session on the device last reported it. */
export interface AgentQuotaWindow {
  agent: AgentId;
  /** The Agent's own name for it, such as five_hour, seven_day or codex:10080. */
  window: string;
  /** In percent; null: not reported. */
  usedPercent: number | null;
  resetsAt: string | null;
  /** The Agent refuses work on it, or all of it is used. */
  exhausted: boolean;
}
/** The process group of a session, as its device last sampled it. */
export interface SessionProcess {
  /** The Agent's own process, which leads the group. */
  pid: number;
  leaderAlive: boolean;
  /** The processes alive in the group. */
  members: number;
  /** Of all of them since the sample before; 100 is one core. null: not known yet. */
  cpuPercent: number | null;
  /** Of all of them. */
  rssBytes: number;
  /** When the host got the sample. */
  at: string;
}
type WorktreeCommand = 'repo.validate' | 'worktree.create' | 'worktree.status' | 'worktree.remove';
/** What the device answered, or why it did not do it. A code of the host's own is allowed beside the protocol's. */
export type WorktreeAnswer<Name extends WorktreeCommand> =
  | { ok: true; payload: ResultPayload<Name> }
  | { ok: false; error: Omit<ProtocolError, 'code'> & { code: string } };
/** The git worktrees of a device: the protocol's repository and worktree commands, sent to the device given. */
export interface CoordinatorWorktrees {
  /** Whether the Coordinator's directory is a git repository, by what the host has at hand. */
  usable(coordinator: Pick<CoordinatorRow, 'hostTag' | 'deviceId' | 'cwd'>): boolean;
  projectBranch(deviceId: string, repoPath: string): string | null;
  validate(deviceId: string, path: string): Promise<WorktreeAnswer<'repo.validate'>>;
  /** Refuses a worktree that the host keeps for something else. */
  create(deviceId: string, payload: CommandPayload<'worktree.create'>): Promise<WorktreeAnswer<'worktree.create'>>;
  status(deviceId: string, payload: CommandPayload<'worktree.status'>): Promise<WorktreeAnswer<'worktree.status'>>;
  remove(deviceId: string, payload: CommandPayload<'worktree.remove'>): Promise<WorktreeAnswer<'worktree.remove'>>;
  /** Only the tool stops waiting. The device command and its queue entry stay alive. */
  waitForRemoval<T>(pending: Promise<T>, ms: number): Promise<T | null>;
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

export interface CoordinatorsHost {
  writes?: WriteWatch;
  monotonicNow?(): number;
  checkBroadcast?(tx: Tx, row: CoordinatorRow, defaults: CoordinatorRow['defaults']): void;
  confirmGlobal?(request: {
    coordinatorId: string;
    tool: string;
    instruction: string;
    text: string;
    preview: GlobalPreview;
    deadline: number;
    signal: AbortSignal;
  }): Promise<'approve' | 'reject'>;
  /** For a reader who looks into a Worker; null: no sample has the session. Only what is at hand: nothing is asked of the device. */
  sessionProcess?(sessionId: string): SessionProcess | null;
  /** Whether newly opened Worker sessions on this device can use the command line. */
  cliAvailable?(deviceId: string): boolean;
  localDeviceId?(): string | null;
  /** Waited for before a coordinator.yaml is read: after an update the host writes them in the notation of this version. */
  configReady?(): Promise<void>;
  /** Only the installed version moves work_hours out of the files. */
  installed?: boolean;
  autopilotUpdated?(): void;
  /**
   * known: an Agent that the device has said can be used is taken at that, and asked again in the background, whose
   * other models come by followCatalog. live: every Agent is asked and waited for. only: these Agents alone.
   * Without only, Pi is not waited for: its part is what it last said, and it is asked again in the background.
   */
  inspectCatalog?(
    deviceId: string,
    user: string,
    provider: OpenOptions['provider'],
    check: 'known' | 'live',
    only?: readonly AgentId[],
  ): Promise<CatalogInspection>;
  background?(coordinator: CoordinatorRow, who: 'router' | 'worker'): string | undefined;
  agentCatalog?(deviceId: string, userId?: string, provider?: OpenOptions['provider']): AgentCatalog;
  /** The same database the sessions package writes to: a tool call and the input it queues commit together. */
  db: CoordinatorsDb;
  now(): Date;
  /** The time zone of the machine the host runs on (IANA): the user's working hours are by its clock. */
  timeZone(): string;
  /** A number in [0, 1): the batch's tag suffix. */
  random(): number;
  /** A new coordinator id (crd_…). */
  newId(): string;
  /** The sessions package, for the Router's harness. A host whose Router runs another way gives none. */
  sessions?: SessionsApi;
  /**
   * The directory of an isolated Router on the device (K6); undefined when the host cannot give one:
   * the attempt fails as not started.
   */
  routerDir(deviceId: string, coordinatorId: string): string | undefined;
  /**
   * Where an advisor can write long answers for submission as Artifacts (D300).
   * Without this directory the advisor stays read-only.
   */
  planDir?(deviceId: string, coordinatorId: string): string | undefined;
  /** The Claude runtime snapshot for sessions of this person (asked when a session is opened). */
  claudeRuntime(createdBy: string): ClaudeRuntime | undefined;
  /**
   * Bytes the host keeps for the coordinator (foundation/08「附件」: the bytes are the host's, the package
   * keeps records). put: an Artifact's snapshot, in the caller's transaction; a mime not given is the
   * host's to tell. read: an attachment's bytes, to deliver them to the device. A host without it cannot
   * take attachments or Artifacts.
   */
  files?: CoordinatorFiles;
  /** Without it there are no tools for worktrees. */
  worktrees?: CoordinatorWorktrees;
  /** The device's $HOME (not Vibench's home), for paths that start with `~/`; undefined: not known. */
  deviceHome?(deviceId: string): string | undefined;
  /** The start the device is on, by its last hello (it calls deviceConnected then); undefined: not known. */
  deviceBoot?(deviceId: string): DeviceBoot | undefined;
  /** Synchronous device and protection gates after a quota refusal. */
  canStartRouter?(deviceId: string, agent: AgentId): boolean;
  /** The quotas of the accounts the device's Agents are logged in with now. Not given: no quota alerts. */
  agentQuota?(deviceId: string): readonly AgentQuotaWindow[];
  /** Bytes an Artifact may have at most (default 16 MiB, as an attachment). */
  artifactMaxBytes?: number;
  /** Both limits include the main file. */
  artifactBundleMaxBytes?: number;
  artifactBundleMaxFiles?: number;
  /** How long submit_artifact waits for the file at most (default 30 s). */
  artifactReadMs?: number;
  /** Paths taken from one reply at most (default 20). */
  mentionLimit?: number;
  /** How long after a delivery that could wait it is tried again (default 10 s). */
  attachmentRetryMs?: number;
  /** Shared device lookup budget for all paths in one reply (default 3 s). */
  replyFilesWaitMs?: number;
  /** How long after a look-up of a reply's paths that could not reach the device it is tried again (default 60 s). */
  replyFilesRetryMs?: number;
  /** Characters (code points) a long content keeps before it is cut (default 6000). */
  truncateLimit?: number;
  /** Entries a batch takes at most (default 200). */
  batchLimit?: number;
  // 10a (kb/plans/coordinator/clocks-and-recovery.md「选项」): positive; the cache threshold below the other.
  /** Sets the Router fallback and advisor threshold (defaults: Router 300000, advisor 400000). */
  contextLimit?: number;
  /** Tokens used after which an advisor's next input goes to a new session once its cache ran out (default 30000). */
  advisorCacheContextLimit?: number;
  /** Entries of the Thread a Router's brief keeps whole; replies an advisor's brief keeps whole (default 30). */
  briefRecentEntries?: number;
  /** Code points a brief aims to stay within, what is sent with it not counted (default 40000). */
  briefBudgetChars?: number;
  /** How long a Router's turn may run after its input was handed to the agent (default 30 minutes). */
  routerTurnTimeoutMs?: number;
  /** How long an attempt not known to have arrived waits for its reply before it is retried (default 60 s). */
  uncertainGraceMs?: number;
  /** Failures in a row after which the Router may not bring a Worker back (D281, default 3). */
  workerFailureCap?: number;
  // 10b: positive; clockEveryMs may be 0.
  /** A working Worker with no output for this long has stalled (default 12 minutes). */
  stallSilentMs?: number;
  /** Tell the Router when a Worker's turn runs this long (default 60 minutes). */
  stallTurnMs?: number;
  /** A Worker with its turn over is asked about its background tasks once the oldest has run this long (default 20 minutes). */
  waitCheckMs?: number;
  /** Then again this long after each time (default 30 minutes); keep it below the cache's lifetime. */
  waitRepeatMs?: number;
  /** An idle Worker is brought to the Router after this long (default 10 minutes). */
  idleRemindMs?: number;
  btwArchiveMs?: number;
  conversationIdleMs?: number;
  /** A Question group not answered is noted again after this long, the first time (default 10 minutes). */
  questionRemindMs?: number;
  /** Minimum delay before pushing a question or reply (default 5 seconds, zero allowed). */
  noticeGraceMs?: number;
  /** How far back to look for input before a notice (default 60 seconds). */
  noticePresenceMs?: number;
  /** Total wait from creation when the user was recently active (default 60 seconds). */
  noticeConfirmMs?: number;
  /** Nothing moving and Tasks not done for this long wakes the Router (default 8 minutes). */
  quietMs?: number;
  // What a Coordinator whose file has no `checks` takes (kb/plans/2026-12-22-coordinator-self-check.md).
  /** An unfinished Task nobody works on and nothing blocks is brought to the Router after this long (default 20 minutes). */
  taskCheckMs?: number;
  /** The open Flags are looked at after each such stretch of the user's working time (default 3 hours). */
  flagCheckMs?: number;
  /** The files for the user they have not opened are looked at after each such stretch of it (default 1 hour). */
  fileCheckMs?: number;
  /** The longest the Router may mute that check of a Task (default 24 hours), and of a Flag (default 7 days). */
  muteTaskMaxMs?: number;
  muteFlagMaxMs?: number;
  /** How often the quotas are looked at for the alerts of the file (default 60 seconds). */
  quotaAlertEveryMs?: number;
  /** Long timeout for never-used or occupied worktrees and idle notices (default 7 days). */
  worktreeRecycleMs?: number;
  /** A worktree nobody uses is looked at no more often than this (default 1 hour). */
  worktreeLookMs?: number;
  /** The doubling spans of the clocks go no longer than this (default 24 hours). */
  backoffCapMs?: number;
  /** How often the clocks run a round, at most; 0: at every tick (default 5 s). */
  clockEveryMs?: number;
  /** After the user stopped the Router with nothing said since, how long other entries wait for their words (default 5 minutes). */
  interruptHoldMs?: number;
  /** How long the Router's turn may go on after its interrupt before its session is replaced (default 15 s). */
  interruptGraceMs?: number;
  /** With autopilot on, how long a Question may be with the deputy before it is the user's (default 5 minutes). */
  deputyJudgeMs?: number;
  log?: CoordinatorsLog;
}

export interface CoordinatorFiles {
  put(
    tx: Tx,
    coordinatorId: string,
    file: {
      name: string;
      bytes: Uint8Array;
      sha256: string;
      mime?: string;
      width?: number | null;
      height?: number | null;
    },
  ): { id: string; mime: string };
  read(coordinatorId: string, fileId: string): Uint8Array | undefined;
}

export const DEFAULTS = {
  truncateLimit: 6_000,
  batchLimit: 200,
  artifactMaxBytes: 16 * 1024 * 1024,
  artifactReadMs: 30_000,
  artifactBundleMaxBytes: 16 * 1024 * 1024,
  artifactBundleMaxFiles: 50,
  mentionLimit: 20,
  attachmentRetryMs: 10_000,
  replyFilesWaitMs: 3000,
  replyFilesRetryMs: 60_000,
  /** A reply's paths not looked up within this are given up on. */
  replyFilesGiveUpMs: 24 * 60 * 60 * 1000,
  contextLimit: 300_000,
  advisorContextLimit: 400_000,
  advisorCacheContextLimit: 30_000,
  briefRecentEntries: 30,
  briefBudgetChars: 40_000,
  routerTurnTimeoutMs: 30 * 60 * 1000,
  uncertainGraceMs: 60_000,
  workerFailureCap: 3,
  stallSilentMs: 12 * 60 * 1000,
  stallTurnMs: 60 * 60 * 1000,
  waitCheckMs: 20 * 60 * 1000,
  waitRepeatMs: 30 * 60 * 1000,
  idleRemindMs: 10 * 60 * 1000,
  btwArchiveMs: 10 * 60 * 1000,
  conversationIdleMs: 30 * 60 * 1000,
  questionRemindMs: 10 * 60 * 1000,
  noticeGraceMs: 5_000,
  noticePresenceMs: 60_000,
  noticeConfirmMs: 60_000,
  quietMs: 8 * 60 * 1000,
  taskCheckMs: 20 * 60 * 1000,
  flagCheckMs: 3 * 60 * 60 * 1000,
  fileCheckMs: 60 * 60 * 1000,
  muteTaskMaxMs: 24 * 60 * 60 * 1000,
  muteFlagMaxMs: 7 * 24 * 60 * 60 * 1000,
  quotaAlertEveryMs: 60_000,
  worktreeRecycleMs: 7 * 24 * 60 * 60 * 1000,
  worktreeLookMs: 60 * 60 * 1000,
  backoffCapMs: 24 * 60 * 60 * 1000,
  clockEveryMs: 5_000,
  interruptHoldMs: 5 * 60 * 1000,
  interruptGraceMs: 15_000,
  deputyJudgeMs: 5 * 60 * 1000,
} as const;

/** The owner of every session the package opens (the sessions package hands their events back by it). */
export const OWNER = 'coordinator';

/**
 * worker_archived, worker_settling (not_allowed): the user's words to a Worker refused
 * (coordinator-interactions.md「直通和打断这一批的接口」): it is archived; words to a Worker carry no
 * attachments in this batch; its last turn's record is still on its way while its process is gone.
 * nothing_to_hand_back (not_allowed): the user has not taken over that Worker.
 * deputy_unavailable (not_allowed): autopilot cannot be turned on, none of the deputy's models can be used.
 * worker_last_implementer (not_allowed): archiving would leave the listed Tasks without an implementer.
 * worker_not_working (not_allowed): the user's interrupt found no turn to interrupt (only background tasks
 * running, not working, archived; the message says which).
 * router_not_processing (not_allowed): the user's interrupt found the Router waiting or stopped: no turn to interrupt.
 * message_already_sent (not_allowed): the words to cancel are with the Router or in the Worker's session;
 * message_not_sent (not_allowed): they were dropped for another reason; message_not_found (not_found): no
 * such entry, or not the user's words.
 * worktree_unavailable (not_allowed): the archived Worker's session runs in a worktree that was recycled and is not
 * back; the message says which, where, and why.
 */
export type CoordinatorsRefusal =
  | 'coordinator_ended'
  | 'switch_refused'
  | 'router_threshold_changed'
  | 'worker_not_found'
  | 'pin_archived'
  | 'worker_last_implementer'
  | 'worker_archived'
  | 'worker_settling'
  | 'takeover_changed'
  | 'worker_taken_over'
  | 'nothing_to_hand_back'
  | 'deputy_unavailable'
  | 'worker_not_working'
  | 'router_not_processing'
  | 'autopilot_day_changed'
  | 'deputy_preferences_changed'
  | 'deputy_prompt_changed'
  | 'guidelines_changed'
  | 'message_already_sent'
  | 'message_not_sent'
  | 'message_not_found'
  | 'flag_not_found'
  | 'flag_not_waiting'
  | 'flag_not_shelved'
  | 'invalid_review'
  | 'review_not_open'
  | 'worktree_unavailable';

/** The package's own error: refused commands. */
export class CoordinatorsError extends Error {
  readonly code:
    | 'not_found'
    | 'not_supported'
    | 'not_allowed'
    | 'coordinator_not_ended'
    | 'invalid_worker_display'
    | 'invalid_router_threshold'
    | 'invalid_title'
    | 'invalid_deputy_preferences'
    | 'invalid_deputy_prompt'
    | 'invalid_guidelines'
    | 'invalid_notice_mute'
    | 'invalid_answer'
    | 'invalid_defaults'
    | 'question_not_open'
    | 'question_not_found'
    | 'invalid_message';
  /**
   * Additional cause for the host; API 80 callers still catch not_allowed. switch_refused (not_allowed): the
   * Worker is not an advisor, or archived; worker_not_found (not_found): no such Worker (10a).
   */
  readonly refusal?: CoordinatorsRefusal;
  constructor(code: CoordinatorsError['code'], message: string, refusal?: CoordinatorsRefusal) {
    super(message);
    this.name = 'CoordinatorsError';
    this.code = code;
    this.refusal = refusal;
  }
}
