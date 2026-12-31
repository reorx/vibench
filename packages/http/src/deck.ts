// API 110. Deck reads are projections, never replacements for cached Issue or Coordinator details.
import type { CommentAuthor, IssueActivity } from './activities.ts';
import type { Open, Project, ProtocolError } from './common.ts';
import type {
  CoordinatorDetailVNext,
  CoordinatorPreference,
  CoordinatorSummary,
  CreateCoordinatorInput,
} from './coordinators.ts';
import type { IssueCore, IssueInput, IssueQueue, IssueRun, IssueState } from './issues.ts';
import type { Session } from './sessions.ts';

/** POST /api/deck/start. Preserve explicit choices even if equal to the defaults. */
export interface DeckStartInput extends CreateCoordinatorInput {
  /** User's name. Without one, use a single Issue's title or leave naming to the Router. */
  title?: string;
  text: string;
  /** Distinct Issue IDs in selection order. With no tags or uploads, text must not be blank. */
  issueIds: string[];
  attachments?: string[];
}

/** GET, PUT /api/deck/start-settings. New accounts prefill the local date. */
export interface StartSettings {
  dateName: boolean;
}

/** 201 commits one user.message for the Router. Delivery may still be pending. */
export interface DeckStartResponse {
  coordinator: CoordinatorDetailVNext;
  firstSeq: number;
}

/**
 * GET /api/deck/preference. What a start with no choices of its own would use now: the files read from the
 * device, with models that cannot run kept as problems. Nothing is stored, and overrides is always empty.
 */
export interface DeckPreferenceResponse {
  preference: CoordinatorPreference;
}

export type DeckIssueRef = Pick<IssueCore, 'id' | 'number' | 'title'>;

export interface DeckStartMetadata {
  firstSeq: number;
  /** Exclusive UTF-16 end of the added sentence in the full text, before the separator. */
  prefixEnd: number;
  /** UTF-16 offset of the original text. Equals prefixEnd when there is no original text. */
  userTextStart: number;
  /** Selection order is fixed. Titles are read from the current Issues. */
  issues: DeckIssueRef[];
}

export interface DeckCreateIssueInput extends Pick<IssueInput, 'title' | 'description' | 'attachments'> {
  projectId: string;
}

type Editable = Pick<IssueInput, 'title' | 'description' | 'attachments' | 'dependsOn'>;

/** At least one field. Arrays replace the entire selection. Omitted fields remain unchanged. */
export type DeckUpdateIssueInput = { expectedUpdatedAt: string } & Partial<Editable> &
  {
    [K in keyof Editable]-?: Required<Pick<Editable, K>>;
  }[keyof Editable];

export interface DeckPlannedInput {
  expectedUpdatedAt: string;
  planned: boolean;
}

export interface DeckStateInput {
  expectedUpdatedAt: string;
  state: IssueState;
}

/** POST /issues and PATCH /issues/:id, PUT /issues/:id/{planned,state}. Reread for full details. */
export type DeckIssueWriteResponse = Pick<
  IssueCore,
  'id' | 'projectId' | 'number' | 'state' | 'planned' | 'updatedAt' | 'endedAt'
>;

export interface DeckScopeQuery {
  /** Omit for all projects. A missing project is a 404. */
  projectId?: string;
}

export interface DeckProject extends Project {
  deviceName: string;
}

interface DeckList<Row> {
  asOf: string;
  scope: DeckProject | null;
  rows: Row[];
}

interface ProjectLabel {
  projectId: string;
  projectName: string;
}

export interface DeckCounts {
  /** Coordinator attention only. */
  waitingCount: number;
  /** Unshelved Issue events waiting for the user. */
  issueWaitingCount: number;
  routerStopped: boolean;
  openIssueCount: number;
  openCoordinatorCount: number;
}

/** Compare all components for equality, including ties at the same millisecond. */
export interface DeckActivityWatermark {
  /** Exact nonnegative decimal string, "0" for an empty project. Compare as BigInt, never as a timestamp. */
  activityTotal: string;
  issueUpdatedAt: string | null;
  commentPosition: number | null;
  coordinatorCreatedAt: string | null;
  entryAt: string | null;
  /** Opaque identity of all entries tied at entryAt, null for an empty Thread history. */
  entryKey: string | null;
}

export interface DeckProjectRow extends DeckProject, DeckCounts {
  lastActivityAt: string | null;
  watermark: DeckActivityWatermark;
}

export interface DeckProjectsResponse extends DeckList<DeckProjectRow> {
  scope: null;
  totals: DeckCounts;
}

export type DeckIssueGroup = 'open' | 'recent' | 'closed';

export interface DeckIssuesQuery extends DeckScopeQuery {
  group: DeckIssueGroup;
  /** Trimmed number or #number, otherwise a case-insensitive title substring. */
  q?: string;
  /** Opaque exclusive cursor within the same scope, group and trimmed query. */
  cursor?: string;
  /** Default 50, maximum 200. */
  limit?: number;
}

export interface DeckCoordinatorRef
  extends Pick<
    CoordinatorSummary,
    'id' | 'title' | 'state' | 'router' | 'activeWorkerCount' | 'workingWorkerCount' | 'attentionCount'
  > {
  routerNeedsUser: boolean;
}

export interface DeckIssueRow
  extends ProjectLabel,
    Pick<IssueCore, 'id' | 'number' | 'title' | 'createdAt' | 'updatedAt' | 'endedAt' | 'state' | 'planned'> {
  /** Filtered by Coordinator state only. A closed Issue never counts as in progress. */
  openCoordinators: DeckCoordinatorRef[];
}

export interface DeckIssuesResponse extends DeckList<DeckIssueRow> {
  group: DeckIssueGroup;
  /** recent is a subset of closed. All counts are for the whole scope before pagination. */
  counts: Record<DeckIssueGroup, number>;
  nextCursor: string | null;
  /** First expiry of a recent closure in this scope, even on the open page. */
  nextChangeAt: string | null;
}

export interface DeckIssueQuery {
  /** Exclusive position. Omit to read the latest activities. */
  before?: number;
  limit?: number;
}

export interface DeckExecution extends Pick<IssueRun, 'status' | 'attention' | 'shelf' | 'mainHold' | 'toMergeAt'> {
  queue: Pick<IssueQueue, 'kind' | 'position' | 'failure' | 'auto' | 'version' | 'sessionName'> | null;
  session: Pick<Session, 'paused' | 'status' | 'usageLimit'> | null;
}

export interface DeckIssueDetail extends IssueCore, ProjectLabel {
  /** created.by, or the user when the creation record omitted by. Null for missing history. */
  creator: CommentAuthor | null;
  dependencies: (DeckIssueRef & Pick<IssueCore, 'state'>)[];
  /** All links, including ended Coordinators and closed Issues. */
  coordinators: DeckCoordinatorRef[];
  execution: DeckExecution;
}

/** Issue history, including comments, in ascending position order. */
export type DeckActivity = IssueActivity & { position: number };

export interface DeckIssueResponse {
  asOf: string;
  issue: DeckIssueDetail;
  activities: DeckActivity[];
  nextBefore: number | null;
}

export interface DeckCoordinatorRow
  extends ProjectLabel,
    DeckCoordinatorRef,
    Pick<
      CoordinatorSummary,
      | 'started'
      | 'createdAt'
      | 'lastUserAt'
      | 'lastActivityAt'
      | 'endedAt'
      | 'autopilot'
      | 'deputyUnseen'
      | 'noticeMute'
    > {
  issues: DeckIssueRef[];
  /** API 189: whether its quota alerts are turned on; null: its preference has no rule for them. */
  quotaAlerts: 'on' | 'off' | null;
  pendingToolConfirmations?: number;
  /** API 227. Null once it has ended. */
  phase: DeckPhase | null;
  /** API 227. The last finished reply is past what this account has read. */
  unread: boolean;
  /** API 227. The start of its Status summary, at most 280 characters; null: not written yet. */
  progress: string | null;
}

/**
 * The one state a Coordinator is in, the first that holds, and since when.
 * waiting: something waits for the user, the Router's stop included; since the earliest of it.
 * working: a Worker is at work; since the earliest start of those at work.
 * idle: the rest; since the user last spoke or a Worker last stopped, whichever is later.
 */
export interface DeckPhase {
  kind: 'waiting' | 'working' | 'idle';
  since: string;
}

/** API 227. GET and PUT /api/deck/layout: the account's own order of its lists, the same on every device. */
export interface DeckLayout {
  /** Pinned Coordinators in order. Ended ones stay in it, and are back in place once reopened. */
  pinned: string[];
  /** Every Project in order. One never placed comes last, by its creation. Deleted ones may be in it. */
  projects: string[];
  updatedAt: string;
}

/** PUT /api/deck/layout. At least one field; each given replaces the whole list. The later save wins. */
export type SaveDeckLayoutInput =
  | { pinned: string[]; projects?: string[] }
  | { pinned?: string[]; projects: string[] };

export interface DeckCoordinatorsResponse extends DeckList<DeckCoordinatorRow> {
  /** First expiry from the last seven days of ended Coordinators. */
  nextChangeAt: string | null;
}

type Attention = CoordinatorSummary['attention'][number];
/** n selects the first still-open question. API 190: firstN and lastN are the first and the last still open.
 * API 178: a request to review files is one row, whatever the number of its files. */
export type DeckAttentionRow = ProjectLabel & {
  coordinatorId: string;
  coordinatorTitle: string | null;
  /** API 213: as of its Coordinator. */
  noticeMute: CoordinatorSummary['noticeMute'];
  router: CoordinatorSummary['router'];
} & (
    | Exclude<Attention, { kind: 'question' }>
    | (Extract<Attention, { kind: 'question' }> & { firstN: number; lastN: number })
  );

export type DeckAttentionResponse = DeckList<DeckAttentionRow>;

export interface DeckIssueEventRow
  extends ProjectLabel,
    DeckIssueRef,
    Pick<NonNullable<IssueRun['attention']>, 'reason' | 'since'> {}

export type DeckIssueEventsResponse = DeckList<DeckIssueEventRow>;

export interface DeckStatsRow extends ProjectLabel, DeckCounts {}

export interface DeckStatsResponse extends DeckList<DeckStatsRow> {
  /** Rows include empty projects in the global scope, and are empty in a single project. */
  totals: DeckCounts & {
    /** Includes open Issues already in progress. */
    plannedCount: number;
    /** Currently done and closed this week. */
    doneThisWeekCount: number;
  };
  /** Monday midnight on the host and the start of its next week. */
  weekStart: string;
  nextChangeAt: string;
}

/** Invalidate after commit, even if no Issue revision changed. No personal read progress. */
export interface DeckChangedEvent {
  type: 'deck.changed';
  projectId: string;
  issueIds?: string[];
  coordinatorId?: string;
}

export type DeckErrorCode =
  | 'invalid_request'
  | 'invalid_dependency'
  | 'dependency_cycle'
  | 'not_found'
  | 'issue_edit_conflict'
  | 'issue_admission_in_progress'
  | 'issue_not_movable'
  | 'attachments_invalid'
  | 'project_changed'
  | 'claude_halted'
  | 'claude_api_key_missing'
  | 'claude_api_transport_unprotected'
  | 'agent_not_found'
  | 'agent_not_authenticated'
  | 'coordinator_model_unavailable'
  | 'coordinator_device_not_local'
  | 'coordinator_device_home_unknown'
  | 'dispatcher_offline'
  | 'agent_check_unanswered';

/** Normal HTTP error envelope. Preflight can also report gateway and repository errors. */
export interface DeckErrorResponse {
  error: ProtocolError & { code: Open<DeckErrorCode> };
}
