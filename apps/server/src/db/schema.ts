import { crdCoordinators } from '@vibench/coordinator';
import type {
  ActivityDataByKind,
  StorageTotals,
  StorageDevice,
  AppearanceSettings,
  ClaudeProvider,
  NotificationSettings,
  AttentionReason as HttpAttentionReason,
  CreateSessionInput,
  ExecutePlanInput,
  IssueChoices,
  IssueStatus as HttpIssueStatus,
  WorktreeObservation,
  WorktreeProblem,
  WorktreeProblemAction,
} from '@vibench/http';
import type { ClaudeRuntime, SessionImage, Hello, HerdrStatus } from '@vibench/protocol';
import { sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  blob,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { ClaudeRuntimeOverride } from '../domain/claude-runtime.ts';
import type { Annotation } from '../domain/issue-sessions/plan-review.ts';
import type { ItemData } from '@vibench/sessions';
import type { ItemDetail } from '@vibench/http';
import type { ContextUsageObservation, RateLimitObservation, UsageLimitWait } from '@vibench/sessions';

// Timestamps are ISO 8601 strings in UTC, the same format the protocol uses.

// The enums from here to SUBMISSION_FILE_ROLES are explained in kb/docs/glossary.md, which names this
// file as their source: adding, removing or renaming a value, or changing what it means, goes there
// in the same commit.
export const ISSUE_STATES = ['open', 'done', 'dropped'] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

export const ISSUE_STATUSES = [
  'draft',
  'waiting',
  'running',
  'needs_attention',
  'pending_acceptance',
  'pending_merge',
  'done',
  'cancelled',
  'error',
  'usage_limited',
] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

/** Persisted only on new attention edges; historical issues are never backfilled. */
export const ATTENTION_REASONS = [
  'question',
  'plan',
  'error',
  'usage_limit',
  'turn_end',
  'interrupted',
  'resume_needed',
  'reopened',
  'verification_passed',
  'verification_failed',
  'verification_missing',
  'review_missing',
  'verification_needs_user',
  'development_done',
  'merge_ready',
  'merge_incomplete',
  'merge_verification_failed',
  'merge_needs_user',
  'queue_failed',

] as const;
export type AttentionReason = (typeof ATTENTION_REASONS)[number];

export const ATTENTION_ACTIONS = [
  'continue',
  'answer',
  'revise',
  'execute',
  'retry',
  'resume',
  'message',
  'merge',
  'append',
] as const;
export type AttentionAction = (typeof ATTENTION_ACTIONS)[number];

export const ACTIVITY_KINDS = [
  'created',
  'coordinator_started',
  'coordinator_ended',
  'state_changed',
  'issue_created',
  'edited',
  'session_started',
  'question',
  'plan_version',
  'plan_executed',
  'plan_deleted',
  'plan_version_deleted',
  'agent_reply',
  'user_message',
  'interrupt',
  'error',
  'session_interrupted',
  'accepted',
  'cancelled',
  'reopened',
  'shelved',
  'usage_limit',
  'usage_limit_continued',
  'usage_limit_auto_cancelled',
  'verification_requested',
  'verification_submitted',
  'verification_plan_uploaded',
  'review_requested',
  'review_submitted',
  'artifacts_submitted',
  'artifacts_deleted',
  'queued',
  'dequeued',
  'main_released',
  'main_reclaimed',
  'worktree_fast_forwarded',
  'comment',
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export type ActivityData = ActivityDataByKind[ActivityKind];

export const ATTENTION_OUTCOMES = ['handled', 'shelved'] as const;
export type AttentionOutcome = (typeof ATTENTION_OUTCOMES)[number];

export const RESUME_NEEDED_NOTES = ['recently_resumed', 'auto_resume_off', 'session_lost'] as const;
export type ResumeNeededNote = (typeof RESUME_NEEDED_NOTES)[number];

export const CATEGORY_TYPES = ['backlog', 'todo', 'in_progress', 'in_review', 'to_merge', 'done'] as const;
export type CategoryType = (typeof CATEGORY_TYPES)[number];

export const WORKSPACES = ['main', 'worktree'] as const;
export type Workspace = (typeof WORKSPACES)[number];

export const SESSION_STATUSES = [
  /** session.start was sent, session.started has not arrived yet. */
  'starting',
  /** The claude process is alive. */
  'running',
  /** The dispatcher came back without this session. */
  'interrupted',
  /** The process ended without an error. */
  'ended',
  /** The process could not start or ended with an error. */
  'failed',
] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

// Initial kind and snapshotted session purpose: kb/docs/glossary.md.
export const INITIAL_KINDS = ['planning', 'design', 'default'] as const;
export const SESSION_PURPOSES = ['planning', 'design', 'default'] as const;

/**
 * Why a session was made; the rules look at this, never at its name. start: the issue's first
 * session (a retry keeps it). execute: executing a plan. merge: merging a worktree issue. manual:
 * the user added it. summary: a side agent (role side) looking for another session's summary.
 * verification: the server started it to check the work against the acceptance criteria.
 * Only a TypeScript set: later values need no migration.
 */
export const SESSION_SOURCES = ['start', 'execute', 'merge', 'rebase', 'manual', 'summary', 'verification', 'review', 'report'] as const;
export type SessionSource = (typeof SESSION_SOURCES)[number];

/**
 * Where finding a session's summary stands: a side agent is looking for the file, it was read, the
 * side agent found none, or something failed (sessions.summaryError).
 */
export const SUMMARY_STATUSES = ['locating', 'found', 'not_found', 'failed'] as const;
export type SummaryStatus = (typeof SUMMARY_STATUSES)[number];

export const AUTO_RESUME_MODES = ['idle', 'continue'] as const;
export type AutoResumeMode = (typeof AUTO_RESUME_MODES)[number];

/** A plan or a named artifact. The enum is a TypeScript type, the column has no CHECK. */
export const ISSUE_ITEM_TYPES = ['plan', 'artifact'] as const;
export type IssueItemType = (typeof ISSUE_ITEM_TYPES)[number];

/** What the user did with a version of a plan: sent it back with annotations, or had it carried out. */
export const PLAN_DECISIONS = ['revise', 'execute'] as const;
export type PlanDecision = (typeof PLAN_DECISIONS)[number];

/**
 * How a version of a plan stopped waiting without a decision: cancelled, a newer version came; closed,
 * its request was answered without a decision on record (older data, or an answer the server never saw).
 */
export const PLAN_ENDINGS = ['cancelled', 'closed'] as const;
export type PlanEnding = (typeof PLAN_ENDINGS)[number];

/** What a verification session concluded. */
export const VERIFICATION_VERDICTS = ['pass', 'fail', 'needs_user'] as const;
export type VerificationVerdict = (typeof VERIFICATION_VERDICTS)[number];

/**
 * What a session submitted (提交): a verification, a Code Review, or an artifacts submission (产物提交,
 * 一批 on the page).
 */
export const SUBMISSION_KINDS = ['verification', 'review', 'artifacts'] as const;
export type SubmissionKind = (typeof SUBMISSION_KINDS)[number];

/** What a file is in its submission. verification_plan: only verifications from before Reporter have one. */
export const SUBMISSION_FILE_ROLES = ['report', 'evidence', 'artifact', 'verification_plan'] as const;
export type SubmissionFileRole = (typeof SUBMISSION_FILE_ROLES)[number];

export const users = sqliteTable('users', {
  id: text().primaryKey(),
  username: text().notNull().unique(),
  passwordHash: text().notNull(),
  createdAt: text().notNull(),
  updatedAt: text().notNull(),
});

export const claudeApiCredentials = sqliteTable('claude_api_credentials', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  apiKeyEncrypted: text().notNull(),
  keyPreview: text().notNull(),
  balanceLowAt: text(),
  /** A completed check prevents an older billing observation from restoring a cleared warning. */
  balanceHealthyAt: text(),
  createdAt: text().notNull(),
  updatedAt: text().notNull(),
});

// Client login permissions and display names: kb/docs/glossary.md.
export const CLI_PERMISSIONS = ['read', 'write', 'start'] as const;

export const cliClients = sqliteTable('cli_clients', {
  id: text().primaryKey(),
  userId: text().references(() => users.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  permission: text({ enum: CLI_PERMISSIONS }),
  tokenHash: text().unique(),
  deviceCodeHash: text().unique(),
  userCode: text(),
  // Lets the browser see the decision after collection until the ten-minute window closes.
  userCodeHash: text().unique(),
  requestedAt: text().notNull(),
  expiresAt: text().notNull(),
  approvedAt: text(),
  deniedAt: text(),
  lastUsedAt: text(),
});

export const passkeys = sqliteTable('passkeys', {
  id: text().primaryKey(),
  userId: text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  credentialId: text().notNull().unique(),
  publicKey: blob({ mode: 'buffer' }).notNull(),
  counter: integer().notNull(),
  transports: text({ mode: 'json' }).$type<string[]>().notNull(),
  deviceType: text().$type<'singleDevice' | 'multiDevice'>().notNull(),
  backedUp: integer({ mode: 'boolean' }).notNull(),
  rpId: text().notNull(),
  name: text().notNull(),
  createdAt: text().notNull(),
  lastUsedAt: text(),
  /** Canonical base64url of the 32-byte user handle for (hostId, userId); see auth/passkeys.ts. */
  userHandle: text().notNull(),
  /** The relay host ID the passkey was made for; after leaving the relay it no longer logs in. */
  hostId: text().notNull(),
});

export const passkeyLinks = sqliteTable('passkey_links', {
  id: text().primaryKey(),
  tokenHash: text().notNull().unique(),
  createdAt: text().notNull(),
  expiresAt: text().notNull(),
  usedAt: text(),
  revokedAt: text(),
  passkeyId: text(),
  /** The host identity when the link was made; a link of another identity is revoked. Null only for links from before pairing. */
  hostId: text(),
  hostPublicKey: text(),
});

export const usageDaily = sqliteTable(
  'usage_daily',
  {
    day: text().notNull(),
    entry: text().notNull(),
    source: text().notNull(),
    count: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.entry, t.source] })],
);

export const logins = sqliteTable('logins', {
  agentCheck: integer({ mode: 'boolean' }).notNull().default(false),
  passkeyId: text().references(() => passkeys.id, { onDelete: 'cascade' }),
  /** SHA-256 of the cookie value. The value itself is never stored. */
  tokenHash: text().primaryKey(),
  userId: text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: text().notNull(),
  lastSeenAt: text().notNull(),
  expiresAt: text().notNull(),
  /** A passkey login's last user verification (the login itself, or a later one); null for a password login. */
  verifiedAt: text(),
});

export const devices = sqliteTable('devices', {
  herdr: text({ mode: 'json' }).$type<HerdrStatus & { reportedAt: string }>(),
  tokenHash: text().unique(),
  removedAt: text(),
  home: text(),
  /**
   * The Vibench home the dispatcher reported in hello (vibenchHome); null for an old dispatcher, whose files are
   * under home + '/.vibench'. Paths handed to its agents are built from it (vibenchHomeOf in domain/devices.ts).
   */
  vibenchHome: text(),
  /** The start the device is on, by its last hello; null: that dispatcher does not say. Compare the ids, not the times. */
  boot: text({ mode: 'json' }).$type<NonNullable<Hello['dispatcher']['boot']>>(),
  hostname: text(),
  sshPublicKey: text(),
  sshTarget: text(),
  claudeProxy: text(),
  autoUpdate: integer({ mode: 'boolean' }).notNull().default(false),
  upgradeFrom: text(),
  upgradeSince: text(),
  updateProxyAllowedAt: text(),
  upgradeFailed: text().$type<NonNullable<Hello['dispatcher']['downloadFailed']>>(),
  permissionReport: text('permission_report', { mode: 'json' }).$type<
    import('@vibench/protocol').PermissionCheck & { checkedAt: string }
  >(),
  checkReport: text({ mode: 'json' }).$type<{
    checkedAt: string;
    items: Array<{ id: string; status: 'pass' | 'missing' | 'fail' | 'na'; detail?: string }>;
  }>(),
  /** The dispatcher id from hello. */
  id: text().primaryKey(),
  name: text().notNull(),
  version: text().notNull(),
  os: text().notNull(),
  arch: text().notNull(),
  claudePath: text(),
  claudeVersion: text(),
  claudeGuard: text({ mode: 'json' }).$type<{
    state: 'clear' | 'stopping' | 'halted';
    reason: string;
    changedAt: string;
  }>(),
  createdAt: text().notNull(),
  lastConnectedAt: text(),
  lastDisconnectedAt: text(),
});

export const projects = sqliteTable(
  'projects',
  {
    lastIssueNumber: integer().notNull().default(0),
    id: text().primaryKey(),
    deviceId: text()
      .notNull()
      .references(() => devices.id),
    name: text().notNull(),
    /** Registered directory, resolved to the repository root when added inside a repository. */
    path: text().notNull(),
    git: integer({ mode: 'boolean' }).notNull().default(true),
    gitCheckedAt: text(),
    currentBranch: text(),
    createdAt: text().notNull(),
    /**
     * Deleted in Project 管理: the row and all its records stay, no list or count has it (domain/
     * live-projects.ts), and it can be restored. It keeps its folder: adding that again restores it.
     */
    deletedAt: text(),
  },
  (table) => [uniqueIndex('projects_device_path').on(table.deviceId, table.path)],
);

export const categories = sqliteTable(
  'categories',
  {
    id: text().primaryKey(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    name: text().notNull(),
    type: text({ enum: CATEGORY_TYPES }).notNull(),
    description: text().notNull(),
    position: integer().notNull(),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
  },
  (table) => [index('categories_project_position').on(table.projectId, table.position)],
);

export const issues = sqliteTable(
  'issues',
  {
    id: text().primaryKey(),
    projectId: text().notNull().references(() => projects.id),
    number: integer().notNull(),
    title: text().notNull(),
    description: text().notNull(),
    state: text({ enum: ISSUE_STATES }).notNull().default('open'),
    planned: integer({ mode: 'boolean' }).notNull().default(false),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
    endedAt: text(),
  },
  (table) => [index('issues_project').on(table.projectId, table.createdAt), uniqueIndex('issues_project_number').on(table.projectId, table.number)],
);

export const reportLabels = sqliteTable(
  'coordinator_report_labels',
  {
    coordinatorId: text('coordinator_id')
      .notNull()
      .references(() => crdCoordinators.id, { onDelete: 'cascade' }),
    subject: text('subject').$type<import('@vibench/http').ReportSubject>().notNull(),
    confirmedText: text('confirmed_text'),
    confirmedAt: text('confirmed_at'),
    source: text('source').notNull(),
    text: text('text'),
    hidden: integer('hidden', { mode: 'boolean' }).notNull(),
    check: integer('check', { mode: 'boolean' }).notNull(),
    allowed: integer('allowed', { mode: 'boolean' }).notNull(),
    by: text('by', { enum: ['user', 'agent'] }).notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.coordinatorId, t.subject] })],
);

export const reportRewrites = sqliteTable('coordinator_report_rewrites', {
  coordinatorId: text('coordinator_id')
    .primaryKey()
    .references(() => crdCoordinators.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().unique(),
  state: text('state', { enum: ['running', 'partial', 'failed'] }).notNull(),
  asked: integer('asked').notNull(),
  error: text('error'),
  startedAt: text('started_at').notNull(),
});

/** The Server owns these links. Neither endpoint can silently delete the other's history. */
export const coordinatorIssues = sqliteTable(
  'coordinator_issues',
  {
    coordinatorId: text()
      .notNull()
      .references(() => crdCoordinators.id),
    issueId: text()
      .notNull()
      .references(() => issues.id),
    createdAt: text().notNull(),
    position: integer().notNull(),
    firstSeq: integer().notNull(),
    prefixEnd: integer().notNull(),
    userTextStart: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.issueId] }),
    index('coordinator_issues_issue').on(t.issueId, t.coordinatorId),
  ],
);

export const issueRevisions = sqliteTable('issue_revisions', {
  issueId: text().primaryKey().references(() => issues.id, { onDelete: 'cascade' }),
  revision: text().notNull(),
  startRevision: text(),
});

export const kanbanPlacements = sqliteTable('kanban_placements', {
  issueId: text().primaryKey().references(() => issues.id, { onDelete: 'cascade' }),
  categoryId: text().notNull().references(() => categories.id),
  previousCategoryId: text().references(() => categories.id, { onDelete: 'set null' }),
  updatedAt: text().notNull(),
}, (table) => [index('kanban_placements_category').on(table.categoryId)]);

export const issueRuns = sqliteTable(
  'issue_runs',
  {
    issueId: text().primaryKey().references(() => issues.id, { onDelete: 'cascade' }),
    taskBranch: text().notNull(),
    deviceId: text().references(() => devices.id),
    agent: text({ enum: ['claude', 'codex', 'agy'] })
      .notNull()
      .default('claude'),
    provider: text().$type<ClaudeProvider>(),
    /** opus, sonnet: the newest one, chosen as a session opens. Every insert gives it: the column's default is not used, and changing it would rebuild the table. */
    model: text().notNull().default('claude-opus-5-5'),
    effort: text(),
    initialKind: text('initial_kind', { enum: INITIAL_KINDS }).notNull().default('default'),
    designSkills: integer('design_skills', { mode: 'boolean' }).notNull().default(true),
    executeAgent: text('execute_agent', { enum: ['claude', 'codex', 'agy'] }),
    executeProvider: text('execute_provider').$type<ClaudeProvider>(),
    executeModel: text('execute_model'),
    executeEffort: text('execute_effort'),
    planMode: integer({ mode: 'boolean' }).notNull(),
    workspace: text({ enum: WORKSPACES }).notNull(),
    extraRequirements: text(),
    status: text({ enum: ISSUE_STATUSES }).notNull(),
    /** Raw error text of the last failure, shown to the user as is. */
    errorText: text(),
    /** Null until a new event or user action raises attention. These columns have no defaults. */
    attentionReason: text({ enum: ATTENTION_REASONS }),
    attentionSince: text(),
    attentionPushedSince: text(),
    /** Logical reference; null when attention has no activity (e.g. a textless turn). */
    attentionActivityId: text(),
    /**
     * Logical reference to session_reports.id: the report that raised the attention, only when a
     * report did. Written with the reason (raiseAttention in domain/issue-sessions/attention.ts).
     */
    attentionReportId: text(),
    /**
     * What the reason needs said: for resume_needed one of RESUME_NEEDED_NOTES, or the code of the
     * startError that refused the server's own resume (sessions/recovery.ts notStarted). null otherwise.
     */
    attentionNote: text(),
    shelvedReason: text({ enum: ATTENTION_REASONS }),
    shelvedAt: text(),
    endedAt: text(),
    /** Whether completed development automatically opens a verification session. */
    verificationMode: text({ enum: ['auto', 'off'] }).notNull().default('auto'),
    /** What verification sessions run on; null: follow the account default. */
    verificationAgent: text({ enum: ['claude', 'codex', 'agy'] }),
    verificationProvider: text().$type<ClaudeProvider>(),
    verificationModel: text(),
    verificationEffort: text(),
    autoReview: integer({ mode: 'boolean' }).notNull().default(false),
    reviewAgent: text({ enum: ['claude', 'codex', 'agy'] }),
    reviewProvider: text().$type<ClaudeProvider>(),
    reviewModel: text(),
    reviewEffort: text(),
    toMergeAt: text(),
    mergeAgent: text({ enum: ['claude', 'codex', 'agy'] }),
    mergeProvider: text().$type<ClaudeProvider>(),
    mergeModel: text(),
    mergeEffort: text(),
    /** A worktree issue entering To Merge queues its merge at once (domain/issue-sessions/queue.ts). */
    autoMerge: integer({ mode: 'boolean' }).notNull().default(false),
    /**
     * When the issue let its place on the main branch go (domain/issue-sessions/main-branch.ts): a verification passed,
     * the user released it, or it was reopened. null: not released, or a session that writes code
     * worked again since (mainReclaimedAt).
     */
    mainReleasedAt: text(),
    /** The last time a session that writes code took the place again after it was released. */
    mainReclaimedAt: text(),
    /**
     * The issue's changes to the account's Claude runtime (domain/claude-runtime.ts): only items that
     * differed from it when saved. null: it follows the account in everything; never an empty object.
     */
    claudeRuntimeOverride: text({ mode: 'json' }).$type<ClaudeRuntimeOverride>(),
  },
);

export const issueDependencies = sqliteTable(
  'issue_dependencies',
  {
    issueId: text()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    dependsOnIssueId: text()
      .notNull()
      .references(() => issues.id),
  },
  (table) => [primaryKey({ columns: [table.issueId, table.dependsOnIssueId] })],
);

export const sessions = sqliteTable(
  'sessions',
  {
    systemAppend: text(),
    deliveryBranch: text(),
    deliveryCommit: text(),
    deliveryCommittedAt: text(),
    id: text().primaryKey(),
    /**
     * An issue has more than one session once a plan is executed: the one that made the plan, then
     * the one that carries it out. The newest one is the issue's current session.
     */
    issueId: text()
      .notNull()
      .references(() => issues.id),
    /** The session this one took over from: for the session that executes a plan, the planning one. */
    previousSessionId: text().references((): AnySQLiteColumn => sessions.id),
    deviceId: text()
      .notNull()
      .references(() => devices.id),
    role: text({ enum: ['coding', 'side'] }).notNull(),
    cwd: text().notNull(),
    /** The first message exactly as it was sent. */
    prompt: text().notNull(),
    /** Whether the session is still in its planning phase. A resume passes this on. */
    planMode: integer({ mode: 'boolean' }).notNull(),
    /**
     * Given when the session is made, never changed, only shown: planning or execution for the
     * issue's first session (by its plan mode), execution, merge, or the user's own. Sessions from
     * before names got planning, execution or merge from what they were shown as.
     */
    name: text().notNull(),
    /**
     * One line on what the session does; the user can change it. null: none (older sessions, and a
     * session added from the new-session form until its Reporter writes one from its Goal).
     */
    title: text(),
    /**
     * 会话 Goal: what the user said in the new-session form the session is for, exactly as written. null
     * for every other session and for those from before it.
     */
    goal: text(),
    /**
     * The template the new-session form started from: blank (空白), a built-in id or the user's own
     * (stp_…), kept after that template is deleted. Names left to the server are numbered by it
     * (domain/session-names.ts). null for sessions made otherwise and for those from before it.
     */
    templateId: text(),
    source: text({ enum: SESSION_SOURCES }).notNull(),
    /** Historical purposes are unknown and must remain null. */
    purpose: text({ enum: SESSION_PURPOSES }),
    /**
     * 改代码: the session counts as changing code, which holds the main branch for a main-branch issue
     * (domain/issue-sessions/main-branch.ts). Given when it is made, kept by a retry or resume.
     */
    writesCode: integer({ mode: 'boolean' }).notNull().default(false),
    /**
     * The session note (会话说明) rendered when the session was made, sent after systemAppend in
     * the agent's system instructions; a resume or retry sends it again as it is. null for sessions
     * from before it.
     */
    sessionNote: text(),
    agent: text({ enum: ['claude', 'codex', 'agy'] })
      .notNull()
      .default('claude'),
    provider: text().$type<ClaudeProvider>(),
    authSource: text(),
    claudeCredentialUserId: text('claude_credential_user_id'),
    claudeCredentialVersion: text('claude_credential_version'),
    model: text(),
    effort: text(),
    observedModel: text(),
    agentSessionId: text(),
    /** Absolute path of claude's own record of the session, as the dispatcher reported it in session.started. */
    transcriptPath: text(),
    status: text({ enum: SESSION_STATUSES }).notNull(),
    /** A turn is in progress: a message was sent or claude started on its own, and no result has arrived. */
    turnActive: integer({ mode: 'boolean' }).notNull().default(false),
    /** Number of tasks in the newest background_tasks_changed message. */
    backgroundTasks: integer().notNull().default(0),
    /**
     * When the wait for the session's background tasks began: one of its turns completed while some
     * were still running (that turn_end is backgroundPending), as the server received it. Cleared once a
     * turn begins, the tasks are gone or the session ends. null: not waiting, and every session from
     * before it.
     */
    backgroundWaitSince: text(),
    /**
     * The background tasks the server stopped because they were still running too long after a turn
     * ended, kept until the user's next input to the session. null: none, and every session from before it.
     */
    backgroundStop: text({ mode: 'json' }).$type<BackgroundStop>(),
    /** session.interrupt was accepted and the result that ends the turn has not arrived yet. */
    interruptPending: integer({ mode: 'boolean' }).notNull().default(false),
    /**
     * Since when the session's process has been there with the agent not at work: waiting for the
     * user's answer or review, or its turn over with no background task running (autoResumeMode idle).
     * Written as the server got the event that made it so, cleared once the agent is at work again or
     * the session leaves running. The idle time limit counts from it (sessions/idle-watch.ts). null:
     * at work, no process, and every session from before it (the first idle check fills it in).
     */
    idleSince: text(),
    /**
     * The server sent session.stop to release the session's process (sessions/idle-watch.ts) and the
     * end it brings has not been dealt with yet: that end makes the session paused, not ended. Kept in
     * the database because the dispatcher resends the end after a server restart. withdrawnAt: the
     * stop did not answer in time, the session goes on as it was; the mark stays a while for a stop
     * that lands late (KI-128). Any end of the process takes it off. null: no release under way, and
     * every session from before it.
     */
    release: text({ mode: 'json' }).$type<SessionRelease>(),
    rateLimit: text({ mode: 'json' }).$type<RateLimitObservation>(),
    usageLimit: text({ mode: 'json' }).$type<UsageLimitWait>(),
    /**
     * The agent's context as it last reported it, in raw token counts; views.ts works out the
     * percent the web shows. null: nothing reported yet, and every session from before it.
     */
    contextUsage: text({ mode: 'json' }).$type<ContextUsageObservation>(),
    /** reply: the held reply of the old session module, which no request reaches any more (API 94). */
    compaction: text({ mode: 'json' }).$type<{ since: string; reply: { text: string; at: string } | null }>(),
    /**
     * Set when the session is interrupted together with its dispatcher, from what the agent was
     * doing then, or when the server released its process (release). continue: it was working; the
     * server resumes it once the dispatcher is back and tells it to carry on. idle: it was waiting for
     * the user or idle, or its process was released; the server leaves it paused (暂停连接, `paused`
     * in the session's view) until the user's next answer, review or message resumes it, and the mark
     * stays until the session starts again. null: nothing to resume.
     */
    autoResume: text({ enum: AUTO_RESUME_MODES }),
    /** When the server last resumed the session on its own. */
    autoResumedAt: text(),
    /** seq of the newest stored event, 0 if there is none. */
    lastSeq: integer().notNull().default(0),
    /** How many turn_end items the session has: one more each time one is written. */
    turnCount: integer().notNull().default(0),
    endReason: text(),
    exitCode: integer(),
    errorMessage: text(),
    /** Raw error text, shown to the user as is. */
    errorDetail: text(),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
    startedAt: text(),
    endedAt: text(),
    /**
     * The summary the session wrote itself (a file of its own, e.g. under kb/sessions/), exactly as
     * read and cut off after 256 KB (summaryTruncated). vibench finds and reads it, never writes one.
     */
    summary: text(),
    /** The summary file, relative to cwd. */
    summaryPath: text(),
    /** null: nobody has looked for the summary yet. */
    summaryStatus: text({ enum: SUMMARY_STATUSES }),
    /** The raw error of the last failure to find or read it. */
    summaryError: text(),
    /** When the file was last read. */
    summaryReadAt: text(),
    summaryTruncated: integer({ mode: 'boolean' }).notNull().default(false),
    /** Retired: historical verification plans remain in submissions; never write this pointer. */
    verificationPlanVersionId: text().references((): AnySQLiteColumn => issueItemVersions.id),
    reporterSessionId: text('summarySideSessionId').references((): AnySQLiteColumn => sessions.id),
    reportStatus: text({ enum: ['reporting', 'reported', 'failed'] }),
    reportError: text(),
    reportTurn: integer(),
    subjectSessionId: text().references((): AnySQLiteColumn => sessions.id),
    /**
     * The Claude runtime resolved when the session was made, sent again on every retry and resume
     * (protocol v11). null for Codex and side sessions, and for sessions from before it: those run
     * without one, as they always did.
     */
    claudeRuntime: text({ mode: 'json' }).$type<ClaudeRuntime>(),
    /**
     * The images that went with the first message natively (session.start images), in order: the
     * delivered copies of the issue's attachments. Sent again on a retry. null when there were none.
     */
    promptImages: text({ mode: 'json' }).$type<SessionImage[]>(),
  },
  (table) => [index('sessions_issue').on(table.issueId, table.createdAt)],
);

/**
 * A versioned plan or artifact. A removed session's artifacts go with it
 * (domain/issue-sessions/removal-scope.ts). The foreign keys to and from these tables do not cascade.
 */
export const issueItems = sqliteTable(
  'issue_items',
  {
    /** ii_… */
    id: text().primaryKey(),
    issueId: text()
      .notNull()
      .references(() => issues.id),
    type: text({ enum: ISSUE_ITEM_TYPES }).notNull(),
    createdAt: text().notNull(),
    /** Later with every change of the item or of one of its versions, like the updatedAt of a session. */
    updatedAt: text().notNull(),
    /**
     * An artifact's name, unique among the issue's artifacts: a later submission of the same name is
     * its next version. The name is null for the plan (NULLs never clash in the unique index).
     */
    name: text(),
    /**
     * The highest version number the item has ever had: the next version is this plus one, so a
     * deleted version's number is not used again. Goes with the item: a plan or an artifact deleted
     * as a whole starts again from 1. Like projects.lastIssueNumber.
     */
    lastVersion: integer().notNull().default(0),
  },
  (table) => [
    index('issue_items_issue').on(table.issueId, table.createdAt),
    uniqueIndex('issue_items_name').on(table.issueId, table.type, table.name),
  ],
);

/**
 * One version of an issue item. Of a plan: what claude submitted with one ExitPlanMode request, and
 * what the user wrote on it and did with it. Whether it still waits is the state of that request,
 * which stays on the timeline (session_items).
 */
export const issueItemVersions = sqliteTable(
  'issue_item_versions',
  {
    /** iiv_… */
    id: text().primaryKey(),
    issueItemId: text()
      .notNull()
      .references(() => issueItems.id),
    /**
     * From 1, in the order the versions came: the item's lastVersion plus one. Never changes; a cancelled
     * version keeps its number, and a deleted one's is not used again.
     */
    version: integer().notNull(),
    /** The full text exactly as it came. Never changes. */
    content: text().notNull(),
    /**
     * A plan's: the file claude keeps it in. Only shown, never read. null for a version with a file
     * (fileId): where that file was is on the file.
     */
    filePath: text(),
    /** An artifact's file. null for a plan's version. */
    fileId: text().references(() => files.id),
    /**
     * The session and the request that brought it. A plan's version outlives its session: both are
     * null once that session is deleted.
     */
    sessionId: text().references(() => sessions.id),
    requestId: text(),
    /** The draft while the version waits; what was sent once it was sent. */
    annotations: text({ mode: 'json' }).$type<Annotation[]>().notNull(),
    /** On the version as a whole. The same rule as annotations. */
    comment: text(),
    /** null: nothing yet, or the version was cancelled before the user did anything. */
    decision: text({ enum: PLAN_DECISIONS }),
    decidedAt: text(),
    /** For execute: the session that carries it out. */
    executionSessionId: text().references(() => sessions.id),
    /** A plan's version that stopped waiting without a decision; null while it waits or once decided. */
    endedAs: text({ enum: PLAN_ENDINGS }),
    /**
     * A plan's: which version of each of the issue's artifacts was the latest when it came, the
     * artifact's item id to that version's id (domain/issue-sessions/issue-items.ts addPlanVersion), `{}` without
     * artifacts. No foreign key: the ids stay when the version or the artifact is deleted. null: no
     * record, a plan's version from before it was kept, and every version with a file.
     */
    artifactVersions: text({ mode: 'json' }).$type<Record<string, string>>(),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
  },
  (table) => [
    uniqueIndex('issue_item_versions_number').on(table.issueItemId, table.version),
    index('issue_item_versions_request').on(table.sessionId, table.requestId),
    /** A file belongs to one version: deleting the version leaves it to nobody. */
    uniqueIndex('issue_item_versions_file')
      .on(table.fileId)
      .where(sql`${table.fileId} IS NOT NULL`),
  ],
);

/**
 * A stored file (kb/plans/2026-11-10-submission-model/file-layer.md): a submission's, an artifact's version's or
 * an attachment's, exactly as submitted; a text file's text is read from its bytes (fileText in
 * domain/files.ts). A file has no type: what it is follows from what points at it, an item version
 * (issue_item_versions.fileId), an attachment (issue_attachments.fileId) or a submission
 * (submission_files, with its role). It is deleted once nothing points at it (deleteUnreferencedFiles in domain/files.ts). mime is what the server took
 * the file for by its extension (an attachment's image by its first bytes), and what downloading it
 * answers with.
 */
export const files = sqliteTable(
  'files',
  {
    /** fil_… */
    id: text().primaryKey(),
    /** The issue it was submitted or attached to. */
    issueId: text()
      .notNull()
      .references(() => issues.id),
    /** As it was submitted or attached; an artifact's and an attachment's name when it was written. */
    name: text().notNull(),
    mime: text().notNull(),
    /** In bytes. */
    size: integer().notNull(),
    /** Of the bytes, hex. */
    sha256: text().notNull(),
    /** null when only its device has it: a submitted file over STORED_FILE_BYTES. */
    bytes: blob({ mode: 'buffer' }),
    /** The device a submitted file was on; null for an attachment. */
    deviceId: text(),
    /** Where a submitted file was on its device, absolute; null for an attachment. */
    path: text(),
    modifiedAt: text(),
    /** An attachment's image size in pixels, as the uploading browser measured it; null otherwise. */
    width: integer(),
    height: integer(),
    createdAt: text().notNull(),
  },
  (table) => [index('files_issue').on(table.issueId)],
);

/** One description attachment per name. The public ii_ id survives the move out of issue_items. */
export const issueAttachments = sqliteTable(
  'issue_attachments',
  {
    id: text().primaryKey(),
    issueId: text().notNull().references(() => issues.id),
    name: text().notNull(),
    fileId: text().notNull().references(() => files.id),
    createdAt: text().notNull(),
  },
  (table) => [
    uniqueIndex('issue_attachments_name').on(table.issueId, table.name),
    uniqueIndex('issue_attachments_file').on(table.fileId),
  ],
);

/**
 * Files uploaded for an issue's attachments before the issue is saved (POST /api/attachments):
 * saving an issue with an id from here turns the row into an attachment and deletes it. Belongs
 * to no issue; rows older than 24 hours are deleted (domain/issues/attachments.ts).
 */
export const attachmentUploads = sqliteTable('attachment_uploads', {
  /** upl_… */
  id: text().primaryKey(),
  /** cli_, ses_ or usr_ ID for the staging quota. Older uploads have no recorded caller. */
  ownerId: text(),
  /** Already made safe by attachmentName. */
  name: text().notNull(),
  mime: text().notNull(),
  size: integer().notNull(),
  sha256: text().notNull(),
  bytes: blob({ mode: 'buffer' }).notNull(),
  width: integer(),
  height: integer(),
  createdAt: text().notNull(),
}, (table) => [index('attachment_uploads_owner_size').on(table.ownerId, table.size)]);

/**
 * The bytes of a Coordinator's files (kb/plans/coordinator/artifacts.md, coordinator-interactions.md 9b):
 * the attachments of the user's words, moved here from attachment_uploads when the words are said, and the
 * snapshots Workers submit as Artifacts. Read by GET /api/coordinators/:id/files/:fileId. Never changed.
 */
export const coordinatorFiles = sqliteTable(
  'coordinator_files',
  {
    /** cfl_… */
    id: text().primaryKey(),
    /** The crd_coordinators row (the package's table: no foreign key across the boundary). */
    coordinatorId: text().notNull(),
    name: text().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    /** Of the bytes, hex. */
    sha256: text().notNull(),
    /** Images only, as the browser measured them; null otherwise. */
    width: integer(),
    height: integer(),
    createdAt: text().notNull(),
  },
  (table) => [
    index('coordinator_files_coordinator').on(table.coordinatorId),
    index('coordinator_files_sha256').on(table.sha256),
  ],
);

/** The bytes of coordinator_files, each content once however many files have it (domain/coordinator-files.ts). */
export const coordinatorFileBytes = sqliteTable('coordinator_file_bytes', {
  /** Of the bytes, hex. */
  sha256: text().primaryKey(),
  bytes: blob({ mode: 'buffer' }).notNull(),
});

/**
 * What a session submitted in one turn for one purpose (kb/plans/2026-11-10-submission-model/unified-submissions.md):
 * a verification, a Code Review, or an artifacts submission. One applied report (session_reports) makes
 * at most one of each kind. Its files are in submission_files.
 */
export const submissions = sqliteTable(
  'submissions',
  {
    /** sub_…; rows from before submissions keep their acs_… (verification, review) or aup_… (artifacts) id. */
    id: text().primaryKey(),
    issueId: text()
      .notNull()
      .references(() => issues.id),
    sessionId: text()
      .notNull()
      .references(() => sessions.id),
    kind: text({ enum: SUBMISSION_KINDS }).notNull(),
    /** From 1 within the issue and the kind: a verification's or a Code Review's "第 N 次". */
    number: integer().notNull(),
    /** The report it came from; null for submissions from before Reporter. */
    reportId: text().references(() => sessionReports.id),
    /** A verification's or a Code Review's. */
    conclusion: text(),
    /** Only a verification's. */
    verdict: text({ enum: VERIFICATION_VERDICTS }),
    /** Only a verification's: what the user has to confirm. */
    confirmItems: text({ mode: 'json' }).$type<string[]>(),
    /** Only an artifacts submission's: its name. */
    title: text(),
    /** A verification that never applied (未生效). Only old rows have one. */
    invalidatedAt: text(),
    createdAt: text().notNull(),
  },
  (table) => [
    uniqueIndex('submissions_number').on(table.issueId, table.kind, table.number),
    index('submissions_session').on(table.sessionId),
    index('submissions_report').on(table.reportId),
  ],
);
export type SubmissionRow = typeof submissions.$inferSelect;

/** The files of a submission, each in its role; position orders the files of one role. */
export const submissionFiles = sqliteTable(
  'submission_files',
  {
    submissionId: text()
      .notNull()
      .references(() => submissions.id),
    fileId: text()
      .notNull()
      .references(() => files.id),
    role: text({ enum: SUBMISSION_FILE_ROLES }).notNull(),
    position: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.submissionId, table.fileId] }),
    /** A file belongs to one submission: deleting the submission leaves it to nobody. */
    uniqueIndex('submission_files_file').on(table.fileId),
  ],
);

/** The session view: what the web renders. Derived from events when they are stored. */
export const sessionItems = sqliteTable(
  'session_items',
  {
    /** Grows with arrival order and doubles as the pagination cursor. */
    id: integer().primaryKey({ autoIncrement: true }),
    sessionId: text()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** The event this item was derived from. null for items the server created itself. */
    seq: integer(),
    kind: text().notNull(),
    toolUseId: text(),
    requestId: text(),
    data: text({ mode: 'json' }).$type<ItemData>().notNull(),
    /** Large content that is only returned when a single item is requested. */
    detail: text({ mode: 'json' }).$type<ItemDetail>(),
    /**
     * For a request that carries a plan: the version of the issue's plan it brought, as the old
     * session module's reads send it. Nothing joins by it: a version's request is the one of its
     * (sessionId, requestId). No foreign key, so that deleting a version leaves the row alone.
     */
    issueItemVersionId: text(),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
  },
  (table) => [
    index('session_items_session').on(table.sessionId, table.id),
    index('session_items_tool_use').on(table.sessionId, table.toolUseId),
    index('session_items_request').on(table.sessionId, table.requestId),
    index('session_items_kind').on(table.sessionId, table.kind, table.id),
    index('session_items_continuation')
      .on(table.sessionId, table.id)
      .where(sql`${table.kind} IN ('user_message', 'session_started', 'session_interrupted', 'session_ended')`),
  ],
);

export const agentPresets = sqliteTable('agent_presets', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  presets: text({ mode: 'json' })
    .$type<
      Array<{
        id: string;
        agent: 'claude' | 'codex' | 'agy' | 'pi';
        model: string;
        modelName: string;
        provider?: ClaudeProvider | null;
        effort: string | null;
        usedAt: string | null;
        deletedAt: string | null;
      }>
    >()
    .notNull(),
});

/** A plan's request whose version the user deleted: it reads as cancelled (domain/issue-sessions/plans.ts). */
export const removedPlanRequests = sqliteTable(
  'removed_plan_requests',
  {
    sessionId: text().notNull(),
    requestId: text().notNull(),
    removedAt: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.requestId] })],
);

/** Position preserves write order across both tables even when the clock stands still. */
export const issueTimelineCounter = sqliteTable('issue_timeline_counter', {
  last: integer().notNull(),
});

const activityColumns = () => ({
  id: text().primaryKey(),
  issueId: text().notNull().references(() => issues.id),
  kind: text({ enum: ACTIVITY_KINDS }).notNull(),
  /** Immutable snapshot; interrupt failures may supplement it with an error. Live subjects are not stored. */
  data: text({ mode: 'json' }).$type<ActivityData>().notNull(),
  position: integer().notNull(),
  createdAt: text().notNull(),
  updatedAt: text().notNull(),
});

export const issueActivities = sqliteTable(
  'issue_activities',
  activityColumns(),
  (table) => [index('issue_activities_issue').on(table.issueId, table.createdAt)],
);

export const issueRunActivities = sqliteTable(
  'issue_run_activities',
  {
    ...activityColumns(),
    sessionId: text().references(() => sessions.id),
    /** Numbers repeat between sessions. Device items live in the replica, so there is no foreign key. */
    sessionItemId: integer(),
  },
  (table) => [index('issue_run_activities_issue').on(table.issueId, table.createdAt)],
);

/** The activity may belong to either table (in particular, reopened belongs to the Issue). */
export const issueAttentionSpans = sqliteTable(
  'issue_attention_spans',
  {
    activityId: text().primaryKey(),
    issueId: text().notNull().references(() => issues.id),
    since: text().notNull(),
    until: text(),
    outcome: text({ enum: ATTENTION_OUTCOMES }),
    updatedAt: text().notNull(),
  },
  (table) => [index('issue_attention_spans_issue').on(table.issueId)],
);

export type IssueActivityRow = typeof issueActivities.$inferSelect;
export type IssueRunActivityRow = typeof issueRunActivities.$inferSelect;
export type IssueAttentionSpan = typeof issueAttentionSpans.$inferSelect;

/**
 * The worktree of a worktree issue, one row per issue, written when it was first made. What vibench
 * decided lives here: where it is, which branches, whether vibench removed it, whether the branch
 * went with it and where tmp/ was kept. How the worktree stands is git's to say: `observation` is
 * only the last look, with its time. The state the web shows is worked out from both (views.ts).
 */
export const issueWorktrees = sqliteTable('issue_worktrees', {
  issueId: text()
    .primaryKey()
    .references(() => issues.id),
  /** The project's master device. */
  deviceId: text()
    .notNull()
    .references(() => devices.id),
  /** The issue's working directory. Never changes; a rebuild makes it again at the same path. */
  path: text().notNull(),
  /** Actual persisted task branch, matching the issue taskBranch when created. */
  branch: text().notNull(),
  /** The branch the project directory was on when the worktree was made. */
  target: text().notNull(),
  /** Where the worktree started from, or was rebuilt from: tells "no commits yet" from "merged". */
  baseCommit: text().notNull(),
  createdAt: text().notNull(),
  updatedAt: text().notNull(),
  /** When vibench removed the directory; cleared by a rebuild. */
  recycledAt: text(),
  /** Whether recycling deleted the branch too. */
  branchDeleted: integer({ mode: 'boolean' }),
  /** Where recycling copied tmp/ to; null when there was none. */
  preservedPath: text(),
  observation: text({ mode: 'json' }).$type<WorktreeObservation>(),
  /** The last failure of looking, recycling or rebuilding; cleared when that succeeds. */
  problem: text({ mode: 'json' }).$type<StoredWorktreeProblem>(),
});

export type IssueWorktreeRow = typeof issueWorktrees.$inferSelect;

export const QUEUE_KINDS = ['execute', 'start', 'session', 'merge'] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];
/**
 * A new session's request as a queue entry keeps it: what the user sent, and for a name left to the
 * server the base it is numbered from (the template's sessionName when it queued). Entries from before
 * API 74 have a name, maybe a title, and no goal, templateId or nameBase.
 */
export type StoredSessionRequest = Omit<CreateSessionInput, 'queue' | 'acknowledgeMainBusy' | 'goal' | 'templateId'> & {
  goal?: string;
  templateId?: string;
  nameBase?: string;
};
/** What a queue entry does once admitted, by kind (domain/issue-sessions/queue.ts). */
export type QueuePayload =
  | { kind: 'execute'; itemId: string; version: number; input: Omit<ExecutePlanInput, 'queue'> }
  | { kind: 'start' }
  | {
      kind: 'session';
      input: StoredSessionRequest;
      /** reportId: the attention's report (issue_runs.attentionReportId); entries from before it have none. */
      restore: { status: HttpIssueStatus; attention: { reason: HttpAttentionReason; activityId: string | null; reportId?: string | null } | null };
    }
  | {
      kind: 'merge';
      selection: {
        agent: 'claude' | 'codex' | 'agy';
        model: string;
        effort: string | null;
        provider?: ClaudeProvider | null;
      } | null;
      auto: boolean;
      /** The first message as the user changed it in the merge dialog, sent as written when admitted; entries from before it and unchanged ones have none. */
      prompt?: string;
    };
export interface QueueFailure {
  code: string;
  message: string;
  detail?: string;
}

/**
 * 排队: an issue waiting for a place on the main branch (deviceId, cwd), at most one entry each. A
 * pending entry (failedAt null) is what status waiting means; a failed one only says why it did not start.
 */
export const issueQueue = sqliteTable(
  'issue_queue',
  {
    issueId: text()
      .primaryKey()
      .references(() => issues.id, { onDelete: 'cascade' }),
    projectId: text().notNull(),
    deviceId: text().notNull(),
    cwd: text().notNull(),
    kind: text({ enum: QUEUE_KINDS }).notNull(),
    payload: text({ mode: 'json' }).$type<QueuePayload>().notNull(),
    /** Who queued it; for an automatic merge, who accepted the issue. */
    userId: text().notNull(),
    /** First come, first served by this. */
    createdAt: text().notNull(),
    failedAt: text(),
    failure: text({ mode: 'json' }).$type<QueueFailure>(),
  },
  (table) => [index('issue_queue_place').on(table.deviceId, table.cwd, table.createdAt)],
);
export type IssueQueueRow = typeof issueQueue.$inferSelect;

/** The server only records the steps it knows. */
export type StoredWorktreeProblem = Omit<WorktreeProblem, 'action'> & { action: WorktreeProblemAction };

/** Prompts a user changed. No row: the default in the code. Resetting deletes the row. */
export const prompts = sqliteTable(
  'prompts',
  {
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** e.g. merge */
    key: text().notNull(),
    /** Exactly as the user saved it. */
    content: text().notNull(),
    updatedAt: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] })],
);

/**
 * A user's own session templates. The built-in one (rework) is a prompt, not a row here; a title
 * is unique among a user's templates, the built-in one's included (checked in code).
 */
export const sessionTemplates = sqliteTable(
  'session_templates',
  {
    /** stp_… */
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    /** The name a session made from it gets by default. */
    sessionName: text().notNull(),
    /** Exactly as the user saved it. */
    content: text().notNull(),
    createdAt: text().notNull(),
    updatedAt: text().notNull(),
  },
  (table) => [uniqueIndex('session_templates_title').on(table.userId, table.title)],
);

export type SessionTemplateRow = typeof sessionTemplates.$inferSelect;

/**
 * What a user's side agent, the one that looks for session summaries, runs on. No row: the default
 * in the code (claude-haiku-5-5, no effort).
 */
export const sideAgentSettings = sqliteTable('side_agent_settings', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** Claude only: Codex has no read-only side sessions. */
  agent: text({ enum: ['claude'] }).notNull(),
  provider: text().$type<ClaudeProvider>(),
  model: text().notNull(),
  effort: text(),
});

/** What a session keeps of the agent's rate limit and context: @vibench/sessions' types (kb/plans/coordinator/adapter-move.md). */
export type { ContextUsageObservation, RateLimitObservation };
/** A usage limit's wait: @vibench/sessions' type since planWait moved there (kb/plans/coordinator/sessions-recovery.md). */
export type { UsageLimitWait };
/**
 * sessions.release: when the server sent the stop that releases the session's process, and why.
 * idle: idle longer than the time limit, minutes being the limit then; manual: the user released it.
 * withdrawnAt: when the server gave up waiting for that stop (it timed out); the release is no longer
 * under way, but a stop that lands shortly after still counts as its (sessions/idle-watch.ts releaseInEffect).
 */
export interface SessionRelease {
  at: string;
  cause: 'idle' | 'manual';
  minutes?: number;
  withdrawnAt?: string;
}

/**
 * sessions.backgroundStop: when the server stopped the background tasks, after how many minutes (not
 * kept before 2026-11-19), and which. Shown to the Web as Session.backgroundStop.
 */
export interface BackgroundStop {
  at: string;
  minutes?: number;
  tasks: { taskId: string; description: string }[];
}

export const pairingCodes = sqliteTable('pairing_codes', {
  id: text().primaryKey(),
  codeHash: text().notNull().unique(),
  name: text(),
  createdAt: text().notNull(),
  expiresAt: text().notNull(),
  usedAt: text(),
  deviceId: text().references(() => devices.id),
  /**
   * A code made to adopt this existing device (owner socket pair_code): redeeming it gives the device row a token
   * instead of making a new device. Only for a device that has none yet and is not removed (live's shared-secret one).
   */
  adoptDeviceId: text().references(() => devices.id),
});
export const deviceAgents = sqliteTable(
  'device_agents',
  {
    deviceId: text()
      .notNull()
      .references(() => devices.id),
    agent: text({ enum: ['claude', 'codex', 'agy', 'pi'] }).notNull(),
    installed: integer({ mode: 'boolean' }).notNull(),
    version: text(),
    authenticated: integer({ mode: 'boolean' }).notNull(),
    account: text({ mode: 'json' }).$type<{ label: string; plan?: string }>(),
    checkedAt: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.deviceId, t.agent] })],
);
export const deviceAccess = sqliteTable(
  'device_access',
  {
    subDeviceId: text()
      .notNull()
      .references(() => devices.id),
    masterDeviceId: text()
      .notNull()
      .references(() => devices.id),
    state: text({ enum: ['authorized', 'revoking'] }).notNull(),
    hostKeys: text({ mode: 'json' }).$type<string[]>().notNull(),
    authorizedAt: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.subDeviceId, t.masterDeviceId] })],
);
export const projectWorkspaces = sqliteTable(
  'project_workspaces',
  {
    projectId: text()
      .notNull()
      .references(() => projects.id),
    deviceId: text()
      .notNull()
      .references(() => devices.id),
    path: text().notNull(),
    preparedAt: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.deviceId] })],
);
/** Shared quota observation: sessionId is only provenance; removing that session clears it, preserving seq/time ordering. */
export const agentQuota = sqliteTable(
  'agent_quota',
  {
    deviceId: text()
      .notNull()
      .references(() => devices.id),
    agent: text({ enum: ['claude', 'codex', 'agy'] }).notNull(),
    account: text().notNull().default(''),
    window: text().notNull(),
    status: text(),
    usedPercent: real(),
    resetsAt: text(),
    observedAt: text().notNull(),
    sessionId: text().references(() => sessions.id),
    seq: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.deviceId, t.agent, t.account, t.window] })],
);

/**
 * A device's processes and machine, one row a minute from its dispatcher's samples (monitor.state,
 * domain/monitor.ts), for the charts of the device page. at is the server's time floored to the minute: a
 * later sample of the same minute replaces the row. Rows older than 7 days are deleted at run time; a
 * removed device's go with it.
 */
export const deviceSamples = sqliteTable(
  'device_samples',
  {
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    at: text().notNull(),
    /** Process groups of live sessions at work, of idle ones, and of none. */
    working: integer().notNull(),
    idle: integer().notNull(),
    unattributed: integer().notNull(),
    /** Memory of the process groups of live sessions together. */
    agentRssBytes: integer().notNull(),
    load1: real().notNull(),
    cpuCount: integer().notNull(),
    /** null when the device could not read it. */
    memUsedBytes: integer(),
    memTotalBytes: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.deviceId, t.at] })],
);

/**
 * How a user's Claude sessions run before an issue's override (Claude 运行方式, the Agents page).
 * No row: the built-in default in the code (BUILT_IN_CLAUDE_RUNTIME).
 */
export const claudeRuntimeSettings = sqliteTable('claude_runtime_settings', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  settings: text({ mode: 'json' }).$type<ClaudeRuntime>().notNull(),
  updatedAt: text().notNull(),
});

/**
 * An account's appearance (外观设置): the differences from the default colours and reason
 * categories, which only the web knows. No row: the signal scheme without any change.
 */
export const appearanceSettings = sqliteTable('appearance_settings', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  settings: text({ mode: 'json' }).$type<AppearanceSettings>().notNull(),
  updatedAt: text().notNull(),
});

/**
 * An account's own order of its lists (domain/list-layout.ts): the Coordinators pinned at the top and the Projects.
 * Pins survive ending. A Project loses its saved position when its last Coordinator ends.
 */
export const listLayouts = sqliteTable('list_layouts', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  pinned: text({ mode: 'json' }).$type<string[]>().notNull(),
  projects: text({ mode: 'json' }).$type<string[]>().notNull(),
  updatedAt: text().notNull(),
});

/**
 * Which types of a Coordinator's notices an account wants, and the sound of each (通知类型,
 * domain/notification-settings.ts). No row: every type on, with its default sound.
 */
export const notificationSettings = sqliteTable('notification_settings', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  settings: text({ mode: 'json' }).$type<NotificationSettings>().notNull(),
  updatedAt: text().notNull(),
});

export const startSettings = sqliteTable('start_settings', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  dateName: integer({ mode: 'boolean' }).notNull(),
  updatedAt: text().notNull(),
});

/**
 * The sounds an account recorded for its notices (我的提示音, domain/notification-sounds.ts): WAV files of one channel,
 * 24 kHz, 16 bits, 0.2 to 5 seconds, at most twelve of them. Only the name ever changes.
 */
export const notificationSounds = sqliteTable(
  'notification_sounds',
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    durationMs: integer().notNull(),
    wav: blob({ mode: 'buffer' }).notNull(),
    createdAt: text().notNull(),
  },
  (table) => [index('notification_sounds_user').on(table.userId)],
);

/**
 * 设置向导 (domain/setup-guide): what the user decided in it. Which steps are done is never stored, it is
 * worked out from the facts at every read. No row: nothing decided yet.
 */
export const setupGuide = sqliteTable('setup_guide', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  skipped: text({ mode: 'json' }).$type<('permissions' | 'phone' | 'app')[]>().notNull(),
  /** 就用这些 was pressed. */
  defaultsConfirmedAt: text(),
  /** When a page of the host's own entrance first said it runs as an App, or was just installed as one. */
  appInstalledAt: text(),
  /** The Coordinator opened in the step first_run. Not a foreign key: it may be gone. */
  firstCoordinatorId: text(),
  /** 以后再说 was pressed: the guide no longer opens by itself. */
  closedAt: text(),
  /** The home page's card was closed. */
  cardDismissedAt: text(),
  /** Written once, when everything needed was first there. */
  completedAt: text(),
  /** The revision of the checklist the user has seen; what a later version adds is above it. */
  acknowledgedRevision: integer().notNull(),
});

/**
 * 上次新建 Issue 的选择 (domain/issue-sessions/issue-choices.ts): the initial session and the follow-up rows the
 * account's last new issue was saved with. No row: no issue saved yet.
 */
export const issueChoices = sqliteTable('issue_choices', {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  choices: text({ mode: 'json' }).$type<IssueChoices>().notNull(),
  updatedAt: text().notNull(),
});

/** Per-account follow-up defaults. Missing row means use the issue execution selection. */
export const followUpAgentSettings = sqliteTable(
  'follow_up_agent_settings',
  {
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text({ enum: ['review', 'verification', 'merge', 'execute'] }).notNull(),
    agent: text({ enum: ['claude', 'codex', 'agy'] }).notNull(),
    provider: text().$type<ClaudeProvider>(),
    model: text().notNull(),
    effort: text(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.kind] })],
);

export const pushVapidKeys = sqliteTable('push_vapid_keys', {
  id: text('id').primaryKey(),
  publicKey: text('publicKey').notNull(),
  privateKey: text('privateKey').notNull(),
  createdAt: text('createdAt').notNull(),
});
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('userId')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    name: text('name').notNull(),
    createdAt: text('createdAt').notNull(),
    updatedAt: text('updatedAt').notNull(),
    lastSuccessAt: text('lastSuccessAt'),
    lastFailureAt: text('lastFailureAt'),
    lastFailure: text('lastFailure'),
    /** local: made on the host's own entrance; hosted: through a device channel, with a passkey login. */
    deliveryScope: text('deliveryScope').$type<'local' | 'hosted'>().notNull(),
    /** The relay host ID a hosted subscription was made for; set once, never filled in afterwards. */
    hostId: text('hostId'),
    /** The passkey whose login made a hosted subscription; deleting the passkey deletes the subscription. */
    passkeyId: text('passkeyId').references(() => passkeys.id, { onDelete: 'cascade' }),
    /** Goes up when the keys change: a send or retry started for an older revision does nothing. */
    authorizationRevision: integer('authorizationRevision').notNull(),
    /** When the push service said it does not exist (404, 410): sent nothing since, deleted 30 days later. */
    goneAt: text('goneAt'),
  },
  (table) => [
    check(
      'push_subscriptions_scope',
      sql`(${table.deliveryScope} = 'local' AND ${table.hostId} IS NULL AND ${table.passkeyId} IS NULL) OR (${table.deliveryScope} = 'hosted' AND ${table.hostId} IS NOT NULL AND ${table.passkeyId} IS NOT NULL)`,
    ),
    check('push_subscriptions_revision', sql`${table.authorizationRevision} >= 1`),
  ],
);

/**
 * Where a Coordinator's notice (crd_notices, 11b) went: one row per Web Push subscription it was meant for,
 * made the first time the notice is handled; a subscription made later gets none. No foreign key: a
 * subscription that goes keeps its rows as the record. The rows go with their notice, 7 days after it was
 * settled (domain/coordinator-notices.ts).
 */
export const coordinatorNoticeDeliveries = sqliteTable(
  'coordinator_notice_deliveries',
  {
    coordinatorId: text().notNull(),
    /** crd_notices.id, numbered per coordinator. */
    noticeId: integer().notNull(),
    subscriptionId: text().notNull(),
    /** The subscription's authorizationRevision when the row was made: sent only while it is the same. */
    revision: integer().notNull(),
    state: text({ enum: ['pending', 'sent', 'skipped', 'rejected'] }).notNull(),
    attempts: integer().notNull(),
    /** When a pending row is tried next. */
    nextAttemptAt: text().notNull(),
    /** Claimed for a send until then; null when not claimed. Bookkeeping writes only while it is the value it wrote. */
    claimedUntil: text(),
    /** The push service's status code of the last try; null: none (no answer, or not tried). */
    lastStatus: integer(),
    settledAt: text(),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.noticeId, t.subscriptionId] }),
    index('coordinator_notice_deliveries_pending').on(t.state, t.nextAttemptAt),
  ],
);

/**
 * A Reporter's durable staging area. Its files become submissions (submissions.reportId) and
 * artifact versions only when this report is applied.
 */
export const sessionReports = sqliteTable('session_reports', {
  id: text().primaryKey(),
  issueId: text().notNull().references(() => issues.id),
  sessionId: text().notNull().references(() => sessions.id),
  reporterSessionId: text().notNull().references(() => sessions.id),
  turn: integer().notNull(),
  development: text({ enum: ['done', 'unfinished', 'none'] }),
  verification: text({ enum: ['done', 'none'] }).notNull(),
  verdict: text({ enum: VERIFICATION_VERDICTS }),
  confirmItems: text({ mode: 'json' }).$type<string[]>(),
  conclusion: text().notNull(),
  title: text(),
  sessionTitle: text(),
  summaryPath: text(),
  status: text({ enum: ['staged', 'applied', 'superseded', 'void'] }).notNull(),
  outcome: text({ mode: 'json' }).$type<{ attention?: AttentionReason; verdict?: VerificationVerdict; followUp?: 'review' | 'verification'; merge?: 'pending' | 'done' | 'kept' }>(),
  followUp: text({ enum: ['review', 'verification'] }),
  followUpAt: text(),
  createdAt: text().notNull(),
  appliedAt: text(),
}, t => [index('session_reports_reporter').on(t.reporterSessionId, t.status), index('session_reports_subject').on(t.sessionId, t.turn)]);
export type SessionReportRow = typeof sessionReports.$inferSelect;

export const sessionReportFiles = sqliteTable('session_report_files', {
  reportId: text().notNull().references(() => sessionReports.id),
  position: integer().notNull(),
  role: text({ enum: ['report', 'review_report', 'plan', 'evidence', 'artifact'] }).notNull(),
  path: text().notNull(),
  name: text().notNull(),
  size: integer().notNull(),
  sha256: text().notNull(),
  modifiedAt: text(),
  bytes: blob({ mode: 'buffer' }),
}, t => [primaryKey({ columns: [t.reportId, t.position] })]);

/** Local calendar days on the Server. Partial readings never replace a complete sample. */
export const storageSamples = sqliteTable(
  'storage_samples',
  {
    deviceId: text()
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    date: text().notNull(),
    at: text().notNull(),
    categories: text({ mode: 'json' }).$type<StorageTotals>(),
  },
  (t) => [primaryKey({ columns: [t.deviceId, t.date] })],
);

/**
 * Turning the efforts in the coordinator.yaml files of this Mac from a slash into a colon, once, after an update
 * (domain/config-notation.ts). One row, made by the migration.
 */
export const coordinatorConfigRewrite = sqliteTable('coordinator_config_rewrite', {
  /** Work hours move independently of the earlier model notation rewrite. */
  hoursRemaining: text('hours_remaining', { mode: 'json' }).$type<{ path: string; error: string }[]>(),
  id: integer().primaryKey(),
  /** null: not done yet. Otherwise what could not be written, to be tried again at the next start; []: all is done. */
  remaining: text({ mode: 'json' }).$type<{ path: string; error: string }[]>(),
});

/** Keep one full breakdown even if this device is offline longer than the chart retention. */
export const storageLatest = sqliteTable('storage_latest', {
  deviceId: text()
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  reading: text({ mode: 'json' })
    .$type<Pick<StorageDevice, 'local' | 'result' | 'diskTotalBytes' | 'diskFreeBytes'>>()
    .notNull(),
});

// dbstat names indexes separately. Charge them to their table, including implicit indexes.
const storageTables = {
  replica:
    'as_commands as_device_stores as_replica_items as_replica_meta as_replica_outbox as_replica_sessions as_replica_sync',
  legacy: 'sessions session_items',
  issueFile: 'files attachment_uploads session_report_files submission_files issue_attachments',
  artifact: 'coordinator_files coordinator_file_bytes',
  serverOther: `sqlite_schema sqlite_sequence __drizzle_migrations storage_samples storage_latest
    issue_dependencies logins usage_daily projects users issue_item_versions issue_items categories agent_presets
    device_access device_agents pairing_codes project_workspaces devices issue_worktrees prompts session_templates
    side_agent_settings follow_up_agent_settings passkey_links passkeys push_vapid_keys push_subscriptions
    claude_runtime_settings agent_quota submissions session_reports appearance_settings list_layouts start_settings notification_settings notification_sounds setup_guide issue_choices issue_queue
    device_samples cli_clients crd_assignments crd_batch_attempts crd_batches crd_coordinators crd_decisions
    crd_entries crd_flags crd_router_sessions crd_tasks crd_worker_sessions crd_workers crd_task_notes crd_notices
    crd_questions claude_api_credentials crd_artifacts crd_artifact_files crd_attachments crd_reply_files removed_plan_requests
    crd_reminders crd_read_marks crd_reviews crd_settings crd_deputy_preferences crd_deputy_prompts issue_revisions issue_runs kanban_placements issues issue_attention_spans
    issue_run_activities issue_timeline_counter issue_activities coordinator_issues coordinator_notice_deliveries
    coordinator_report_labels coordinator_report_rewrites crd_worktrees crd_worktree_uses coordinator_config_rewrite`,
} as const;
export const storageTableKinds = new Map(
  Object.entries(storageTables).flatMap(([kind, names]) =>
    names.split(/\s+/).map((name) => [name, kind as keyof typeof storageTables] as const),
  ),
);
