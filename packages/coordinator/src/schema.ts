import type { DayPart, Level, Manual } from './autopilot/day.ts';
import type { WorktreeObservation } from '@vibench/protocol';
import type { Preference } from './preference/schema.ts';
import { and, isNotNull, isNull, sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type {
  AgentChoice,
  AlertsInForce,
  AttemptOutcome,
  AttemptVia,
  BatchState,
  CoordinatorStatus,
  EntryHeld,
  EntryKind,
  Expects,
  AcceptancePage,
  HeldDetail,
  NoticeEvent,
  NoticePayload,
  NoticeMute,
  NoticeSettlement,
  PageChecks,
  QuestionDeputy,
  QuestionFeedback,
  DeputyReview,
  ReminderStatus,
  ReviewState,
  RoleDefaults,
  RouterInterrupt,
  RouterMode,
  RouterReason,
  RouterState,
  SwitchReason,
  TitleSetBy,
  WorktreeUse,
} from './types.ts';

// The package's tables (kb/plans/coordinator/coordinator-loop.md「数据变动」). No foreign key leaves them
// (K19): devices, users and sessions are the host's strings. Every key but the coordinator's own starts
// with the coordinator's id; the worktrees' start with the repository, for they are of no one coordinator. The host generates the migrations from this file (phase 7); the package's
// tests make their tables from it too (K23). Every write to these tables is in src/store.ts.

/** One per host. Absence means defaults, including during the one-time import. */
export const crdSettings = sqliteTable('crd_settings', {
  id: integer('id').primaryKey(),
  day: text('day', { mode: 'json' }).$type<DayPart[]>().notNull(),
  deputyAlways: integer('deputy_always', { mode: 'boolean' }).notNull().default(false),
  preferences: text('preferences').notNull().default(''),
  preferencesBy: text('preferences_by', { mode: 'json' }).$type<{
    by: 'user' | 'router';
    coordinatorId: string | null;
    at: string;
  }>(),
  /** The user's version of the deputy's system prompt (crd_deputy_prompts); null: Vibench's own. */
  deputyPrompt: integer('deputy_prompt'),
});

/** Host-wide, append-only: every version of the deputy's system prompt there was, Vibench's own and the user's. */
export const crdDeputyPrompts = sqliteTable('crd_deputy_prompts', {
  n: integer('n').primaryKey(),
  /** The template, before it is filled (packages/prompts/src/coordinator/deputy.ts). */
  text: text('text').notNull(),
  by: text('by').$type<'builtin' | 'user'>().notNull(),
  at: text('at').notNull(),
});

/** Host-wide, append-only. The Question belongs to the Coordinator named in the same row. */
export const crdDeputyPreferences = sqliteTable('crd_deputy_preferences', {
  n: integer('n').primaryKey(),
  text: text('text').notNull(),
  by: text('by').$type<'user' | 'router'>().notNull(),
  coordinatorId: text('coordinator_id'),
  question: integer('question'),
  at: text('at').notNull(),
});

export const crdCoordinators = sqliteTable(
  'crd_coordinators',
  {
    id: text('id').primaryKey(),
    /** The host's mark of what it belongs to. The package only compares two for being equal (sameProject). */
    hostTag: text('host_tag').notNull(),
    createdBy: text('created_by').notNull(),
    deviceId: text('device_id').notNull(),
    cwd: text('cwd').notNull(),
    status: text('status').$type<CoordinatorStatus>().notNull(),
    endedAt: text('ended_at'),
    title: text('title'),
    titleSetBy: text('title_set_by').$type<TitleSetBy>(),
    routerMode: text('router_mode').$type<RouterMode>().notNull(),
    features: text('features', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    preference: text('preference', { mode: 'json' }).$type<Preference>(),
    /** The user's guidelines for this Coordinator alone, which a reload of the files keeps; null: none. */
    ownGuidelines: text('own_guidelines', { mode: 'json' }).$type<string[]>(),
    defaults: text('defaults', { mode: 'json' }).$type<RoleDefaults>().notNull(),
    goal: text('goal'),
    summary: text('summary'),
    next: text('next'),
    statusUpdatedAt: text('status_updated_at'),
    routerState: text('router_state').$type<RouterState>().notNull(),
    /** Why the Router is waiting or stopped; null when idle or processing. */
    routerReason: text('router_reason', { mode: 'json' }).$type<RouterReason>(),
    routerStateSince: text('router_state_since').notNull(),
    /** The user asked for a new Router session; it happens at the next delivery (10a). */
    routerSwitch: integer('router_switch', { mode: 'boolean' }).notNull().default(false),
    /** The user asked to stop the batch being processed; null: no, or it is over. */
    routerInterrupt: text('router_interrupt', { mode: 'json' }).$type<RouterInterrupt>(),
    /** Stopped with nothing of the user's waiting: no batch before this, unless they speak. The next batch clears it. */
    routerHoldUntil: text('router_hold_until'),
    /** The quiet clock (10b): how many times it woke the Router with nothing moving since. */
    quietCount: integer('quiet_count').notNull().default(0),
    /** When the quiet clock wakes the Router next; null: not counting. */
    quietNextAt: text('quiet_next_at'),
    /** The quiet is counted from after this entry (a seq, or 0 for none): an entry to act on or reply to after it is a stir. */
    quietEntry: integer('quiet_entry'),
    /** When the open Flags were last looked at (clocks/flag-check.ts), found any or not; null: never. */
    flagCheckedAt: text('flag_checked_at'),
    /** The same of the files submitted for the user (clocks/file-check.ts). */
    fileCheckedAt: text('file_checked_at'),
    /** The quota alerts given and not over (clocks/quota-alert.ts); null: none. */
    quotaAlerted: text('quota_alerted', { mode: 'json' }).$type<AlertsInForce>(),
    autopilotLevel: text('autopilot_level').$type<Level>().notNull().default('off'),
    autopilotManual: text('autopilot_manual', { mode: 'json' }).$type<Manual>(),
    autopilotRun: text('autopilot_run', { mode: 'json' }).$type<{ entry: number; until: string }>(),
    /** The user muted its notices (notices.ts); null: not. Not check_muted_until, which keeps the Router from being asked. */
    noticeMute: text('notice_mute', { mode: 'json' }).$type<NoticeMute>(),
    /** Latest accepted reply that left no work outstanding. Never inferred from earlier history. */
    settledReply: text('settled_reply', { mode: 'json' }).$type<{ seq: number; at: string; preview: string }>(),
    /** The last reopen (10b): the idle and Question clocks count from it at the earliest. */
    reopenedAt: text('reopened_at'),
    createdAt: text('created_at').notNull(),
    /** The last entry or change of a component. */
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('crd_coordinators_status').on(table.status, table.routerState)],
);

export const crdReadMarks = sqliteTable(
  'crd_read_marks',
  {
    coordinatorId: text('coordinator_id').notNull(),
    user: text('user').notNull(),
    seq: integer('seq').notNull(),
    updatedAt: text('updated_at').notNull(),
    /** Last input on this work page, independent of how far the user read. */
    activeAt: text('active_at'),
    /** The user looked at what the deputy took, up to this entry; null: never. */
    deputySeq: integer('deputy_seq'),
  },
  (table) => [primaryKey({ columns: [table.coordinatorId, table.user] })],
);

/** The Router's sessions, one after another: the current one is the last that has not been replaced. */
export const crdRouterSessions = sqliteTable(
  'crd_router_sessions',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    sessionId: text('session_id').notNull(),
    mode: text('mode').$type<RouterMode>().notNull(),
    /** Legacy sessions may retain a tool catalog from before /recap. */
    overviewTools: integer('overview_tools', { mode: 'boolean' }).notNull().default(false),
    recapTools: integer('recap_tools', { mode: 'boolean' }).notNull().default(false),
    startedAt: text('started_at').notNull(),
    /** Only when it was replaced. */
    endedAt: text('ended_at'),
    contextLimitOverride: integer('context_limit_override'),
    /** in-project: the last item of the session whose built-in tool calls are recorded (S7). */
    itemsCursor: integer('items_cursor'),
    /** in-project: the last turn whose end was handled (S7). */
    lastTurn: integer('last_turn'),
  },
  (table) => [
    primaryKey({ columns: [table.coordinatorId, table.n] }),
    uniqueIndex('crd_router_sessions_session').on(table.sessionId),
  ],
);

// SQLite matches partial indexes by expression. Keep their fixed predicates identical in DDL and reads.
export const handBack = sql`kind = 'system.event' and json_extract(content, '$.event') = 'handed_back'`;
export const reviewEntry = sql`(kind = 'user.message' or (kind = 'router.call' and json_extract(content, '$.tool') in ('request_review', 'withdraw_review')))`;
export const unfinished = sql`status in ('todo', 'doing', 'submitted')`;

export const crdEntries = sqliteTable(
  'crd_entries',
  {
    coordinatorId: text('coordinator_id').notNull(),
    /** From 1, no gaps among the committed ones: the entry's id (E:129). */
    seq: integer('seq').notNull(),
    /** When it happened. */
    at: text('at').notNull(),
    kind: text('kind').$type<EntryKind>().notNull(),
    from: text('from').notNull(),
    to: text('to'),
    /** null: not sent to the Router. */
    expects: text('expects').$type<Expects>(),
    links: text('links', { mode: 'json' }).$type<string[]>().notNull(),
    /** The whole content, by kind; never changed once written. */
    content: text('content', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    /** The batch it was sent to the Router in; filled once. */
    inBatch: integer('in_batch'),
    /** The attempt a router.call or router.turn_end came from; null: none. Filled when written. */
    byBatch: integer('by_batch'),
    byAttempt: integer('by_attempt'),
    /**
     * The Worker session input it became (phases 6, 9): the session and the input's id (what the sessions'
     * send returned, the events name it by); re-pointed when that session changes (phase 10). The Router's
     * inputs are on its attempts, never here.
     */
    inputSession: text('input_session'),
    inputId: text('input_id'),
    /** The session and turn that produced it; never changed. None for the user's words and system records. */
    sessionId: text('session_id'),
    turn: integer('turn'),
    /** A tool call that was rejected. */
    rejected: integer('rejected', { mode: 'boolean' }).notNull().default(false),
    /** The sessions' event that caused it, for tracing only. */
    source: text('source'),
    /**
     * attachments: waiting for the device copies; worker: ready, waiting for this Worker's earlier inputs
     * or turn record (including a hand back). dropped: never sent; null: nothing holds it.
     */
    held: text('held').$type<EntryHeld>(),
    /** Why it is held or dropped (HeldDetail). */
    heldDetail: text('held_detail', { mode: 'json' }).$type<HeldDetail>(),
    /**
     * worker.turn_end: when the paths its reply mentions were looked up on the device (crd_reply_files), or
     * found to have none, or given up on. null: still to look up.
     */
    filesCheckedAt: text('files_checked_at'),
    /** user.message: what the page that sent it calls it, so that sent again it is recognised. null: it gave no name. */
    sendId: text('send_id'),
  },
  (table) => [
    primaryKey({ columns: [table.coordinatorId, table.seq] }),
    uniqueIndex('crd_entries_send').on(table.coordinatorId, table.sendId).where(isNotNull(table.sendId)),
    index('crd_entries_hand_back').on(table.coordinatorId, table.seq).where(handBack),
    index('crd_entries_review')
      .on(table.coordinatorId, table.seq, table.links, table.rejected, table.held)
      .where(reviewEntry),
    index('crd_entries_batch').on(table.coordinatorId, table.inBatch),
    index('crd_entries_by_batch').on(table.coordinatorId, table.byBatch),
    index('crd_entries_input').on(table.inputSession, table.inputId),
    index('crd_entries_told').on(table.inputSession, table.coordinatorId, table.kind, table.rejected, table.seq),
    index('crd_entries_said').on(table.coordinatorId, table.kind, table.from, table.seq, table.sessionId, table.turn),
    // What the checks of every second look for (control/kick.ts). The partial ones hold next to nothing. SQLite uses
    // one only when the query's own conditions imply its WHERE, whatever is bound: no comparison with a value there.
    // in_batch, always null in the second, is there so that SQLite prefers it to crd_entries_batch, where the entries
    // never sent are most of the Thread.
    index('crd_entries_held').on(table.coordinatorId, table.seq).where(isNotNull(table.held)),
    index('crd_entries_unsent')
      .on(table.coordinatorId, table.inBatch, table.seq)
      .where(and(isNull(table.inBatch), isNotNull(table.expects))!),
    index('crd_entries_files').on(table.coordinatorId, table.kind, table.filesCheckedAt, table.seq),
    index('crd_entries_kind').on(table.coordinatorId, table.kind, table.seq),
    /** The latest activity: the clock may have gone back, so it is not always the last entry's. */
    index('crd_entries_at').on(table.coordinatorId, table.at, table.seq),
  ],
);

export const crdBatches = sqliteTable(
  'crd_batches',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    createdAt: text('created_at').notNull(),
    state: text('state').$type<BatchState>().notNull(),
    /** Last Thread seq visible at composition. Assignments are append-only and keyed by their call's seq. */
    throughEntry: integer('through_entry').notNull(),
    /** The batch as composed, without what a retry appends. */
    text: text('text').notNull(),
    /** The retries the package made of this batch by itself since a person last moved it (10a). */
    autoRetries: integer('auto_retries').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.coordinatorId, table.n] }),
    index('crd_batches_state').on(table.coordinatorId, table.state, table.n),
  ],
);

export const crdBatchAttempts = sqliteTable(
  'crd_batch_attempts',
  {
    coordinatorId: text('coordinator_id').notNull(),
    batch: integer('batch').notNull(),
    n: integer('n').notNull(),
    /** The Router session (crd_router_sessions.n) it went to; null: none was opened. */
    routerSession: integer('router_session'),
    /** The input's id in that session (what the sessions' send returned); null: none was sent. */
    inputId: text('input_id'),
    /** All of what was sent this time. */
    text: text('text').notNull(),
    via: text('via').$type<AttemptVia>().notNull(),
    startedAt: text('started_at').notNull(),
    /** null: still open. */
    endedAt: text('ended_at'),
    outcome: text('outcome').$type<AttemptOutcome>(),
    sawTurnEnd: integer('saw_turn_end', { mode: 'boolean' }).notNull().default(false),
    reason: text('reason'),
    error: text('error'),
    /** The start of the device the text was written under (DeviceBoot.id); null: not known then. */
    deviceBoot: text('device_boot'),
  },
  (table) => [
    primaryKey({ columns: [table.coordinatorId, table.batch, table.n] }),
    index('crd_batch_attempts_open').on(table.coordinatorId, table.endedAt),
  ],
);

export const crdDecisions = sqliteTable(
  'crd_decisions',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    chose: text('chose').notNull(),
    why: text('why').notNull(),
    by: text('by').notNull(),
    links: text('links', { mode: 'json' }).$type<string[]>().notNull(),
    /** The seq of the call that made it. */
    createdEntry: integer('created_entry').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.coordinatorId, table.n] })],
);

export const crdWorkers = sqliteTable(
  'crd_workers',
  {
    coordinatorId: text('coordinator_id').notNull(),
    name: text('name').notNull(),
    role: text('role'),
    roleDescription: text('role_description'),
    roleInstructions: text('role_instructions'),
    cwd: text('cwd').notNull(),
    /** Worktree name in this project. For other repositories use the opened use and cwd. */
    worktree: text('worktree'),
    agent: text('agent').$type<AgentChoice['agent']>().notNull(),
    provider: text('provider').$type<NonNullable<AgentChoice['provider']>>(),
    model: text('model'),
    effort: text('effort'),
    readOnly: integer('read_only', { mode: 'boolean' }).notNull().default(false),
    independentCheck: integer('independent_check', { mode: 'boolean' }).notNull().default(false),
    fullContext: integer('full_context', { mode: 'boolean' }).notNull().default(false),
    canWriteTasks: integer('can_write_tasks', { mode: 'boolean' }).notNull(),
    status: text('status').$type<'active' | 'archived'>().notNull(),
    createdAt: text('created_at').notNull(),
    archivedAt: text('archived_at'),
    pinnedAt: text('pinned_at'),
    color: text('color'),
    tasksAfter: integer('tasks_after'),
    takenOverAt: text('taken_over_at'),
    takeoverAsked: integer('takeover_asked', { mode: 'boolean' }).notNull().default(false),
    /** Full context: the user asked for a new session; it happens at the next input while it is free (10a). */
    switchRequested: integer('switch_requested', { mode: 'boolean' }).notNull().default(false),
    /** Failures in a row without a turn that ended normally (D281). */
    failStreak: integer('fail_streak').notNull().default(0),
    /** The stall the Router was last told of (10b): its line, session and start (`silent:<session>:<since>`). */
    stallKey: text('stall_key'),
    /** How many times the Router was told of that stall. */
    stallCount: integer('stall_count').notNull().default(0),
    /** When it is told again. */
    stallNextAt: text('stall_next_at'),
    /** The start of the idle spell recorded on the Thread (10b). */
    idleRemindedFor: text('idle_reminded_for'),
    /** Long turns keep their own backoff across periods without output. */
    longTurnKey: text('long_turn_key'),
    longTurnCount: integer('long_turn_count').notNull().default(0),
    longTurnNextAt: text('long_turn_next_at'),
    /** When it was last asked about its background tasks (clocks/wait.ts); a task begun before then goes on with the count. */
    waitCheckedAt: text('wait_checked_at'),
    /** The how-manyth time that was for the same wait. */
    waitCount: integer('wait_count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.coordinatorId, t.name] })],
);
export type WorkerRow = typeof crdWorkers.$inferSelect;

export const crdWorkerSessions = sqliteTable(
  'crd_worker_sessions',
  {
    coordinatorId: text('coordinator_id').notNull(),
    name: text('name').notNull(),
    n: integer('n').notNull(),
    sessionId: text('session_id').notNull(),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
    /** Why it was switched for a new one; null: it was not (archived, or still current). */
    endedReason: text('ended_reason').$type<SwitchReason>(),
    /** Its death has been counted in the Worker's fail_streak (D281): once, by the event or the next input. */
    deathCounted: integer('death_counted', { mode: 'boolean' }).notNull().default(false),
    /** The turns of this session whose end the coordinator has taken (their events), whatever it did with them. */
    turnsSeen: integer('turns_seen').notNull().default(0),
    /** The run of this session whose failed exit is in the Worker's fail_streak (D281): by the event or the next input, once. */
    failedRun: integer('failed_run').notNull().default(0),
    /**
     * The message_worker calls (entry seqs) refused while this session's record was on its way
     * (worker_settling): the first record of it for the Router to act on or reply to names them, once.
     */
    settlingRefused: text('settling_refused', { mode: 'json' }).$type<number[]>().notNull().default([]),
    /** Of the deputy: the version of its system prompt this session started with (crd_deputy_prompts). */
    prompt: integer('prompt'),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.name, t.n] }),
    uniqueIndex('crd_worker_sessions_session').on(t.sessionId),
  ],
);
export type WorkerSessionRow = typeof crdWorkerSessions.$inferSelect;

export const crdTasks = sqliteTable(
  'crd_tasks',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    parent: integer('parent'),
    dependsOn: text('depends_on', { mode: 'json' }).$type<number[]>().notNull(),
    status: text('status').$type<'todo' | 'doing' | 'submitted' | 'done' | 'dropped'>().notNull(),
    statusSince: text('status_since').notNull(),
    createdBy: text('created_by').notNull(),
    createdEntry: integer('created_entry').notNull(),
    approvalEntry: integer('approval_entry'),
    droppedReason: text('dropped_reason'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /** How many times the Router was told that nobody works on it (clocks/task-check.ts), since something last happened to it. */
    checkCount: integer('check_count').notNull().default(0),
    /** When it was last told so, or muted that or took the mute back. */
    checkAt: text('check_at'),
    /** The Router muted the check until then; null: it did not, or something ended the mute. */
    checkMutedUntil: text('check_muted_until'),
    checkMuteReason: text('check_mute_reason'),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.n] }),
    index('crd_tasks_unfinished').on(t.coordinatorId, t.n, t.status, t.checkMutedUntil).where(unfinished),
  ],
);
export type TaskRow = typeof crdTasks.$inferSelect;

export const crdTaskNotes = sqliteTable(
  'crd_task_notes',
  {
    coordinatorId: text('coordinator_id').notNull(),
    task: integer('task').notNull(),
    n: integer('n').notNull(),
    author: text('author'),
    text: text('text').notNull(),
    at: text('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.coordinatorId, t.task, t.n] })],
);

export const crdAssignments = sqliteTable(
  'crd_assignments',
  {
    coordinatorId: text('coordinator_id').notNull(),
    task: integer('task').notNull(),
    worker: text('worker').notNull(),
    entry: integer('entry').notNull(),
    at: text('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.coordinatorId, t.task, t.worker, t.entry] })],
);
export type AssignmentRow = typeof crdAssignments.$inferSelect;

export const crdFlags = sqliteTable(
  'crd_flags',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    title: text('title').notNull(),
    impact: text('impact').notNull(),
    blocking: integer('blocking', { mode: 'boolean' }).notNull(),
    blockingSince: text('blocking_since'),
    canActSince: text('can_act_since'),
    shelvedEntry: integer('shelved_entry'),
    shelvedAt: text('shelved_at'),
    state: text('state'),
    status: text('status').$type<'open' | 'closed'>().notNull(),
    statusSince: text('status_since').notNull(),
    links: text('links', { mode: 'json' }).$type<string[]>().notNull(),
    createdEntry: integer('created_entry').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /** The Router muted the check of it until then (mute_check); an update of the Flag ends that. */
    checkMutedUntil: text('check_muted_until'),
    checkMuteReason: text('check_mute_reason'),
    /** The user's message that reported it as handled, until something came of it (components/flags.ts). */
    reportedEntry: integer('reported_entry'),
    reportedAt: text('reported_at'),
    /** The Router said it is being verified; null without a report. */
    reportChecking: integer('report_checking', { mode: 'boolean' }),
  },
  (t) => [primaryKey({ columns: [t.coordinatorId, t.n] })],
);
export type Answer = { option?: string; text?: string };
export const crdQuestions = sqliteTable(
  'crd_questions',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    question: text('question').notNull(),
    impact: text('impact').notNull(),
    options: text('options', { mode: 'json' }).$type<{ name: string; description?: string }[]>().notNull(),
    recommend: text('recommend').notNull(),
    forWorker: text('for_worker'),
    links: text('links', { mode: 'json' }).$type<string[]>().notNull(),
    askedEntry: integer('asked_entry').notNull(),
    proposedEntry: integer('proposed_entry'),
    status: text('status').$type<'proposed' | 'open' | 'answered' | 'cancelled' | 'skipped'>().notNull(),
    statusSince: text('status_since').notNull(),
    answer: text('answer', { mode: 'json' }).$type<Answer>(),
    answeredBy: text('answered_by'),
    cancelledBy: text('cancelled_by').$type<'router' | 'system' | 'user' | 'deputy'>(),
    cancelReason: text('cancel_reason'),
    feedback: text('feedback', { mode: 'json' }).$type<QuestionFeedback>(),
    /** What the deputy made of it, kept once the user answers; null: it never had it. */
    deputy: text('deputy', { mode: 'json' }).$type<QuestionDeputy>(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.n] }),
    index('crd_questions_worker').on(t.coordinatorId, t.forWorker, t.status, t.createdAt),
  ],
);
export type QuestionRow = typeof crdQuestions.$inferSelect;

export const crdNotices = sqliteTable(
  'crd_notices',
  {
    coordinatorId: text('coordinator_id').notNull(),
    id: integer('id').notNull(),
    event: text('event').$type<NoticeEvent>().notNull(),
    ref: text('ref').notNull(),
    occurrence: integer('occurrence').notNull(),
    payload: text('payload', { mode: 'json' }).$type<NoticePayload>().notNull(),
    createdAt: text('created_at').notNull(),
    /** When the host settled it (11b); null while it is still to be delivered. */
    settledAt: text('settled_at'),
    settledAs: text('settled_as').$type<NoticeSettlement>(),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.id] }),
    uniqueIndex('crd_notices_occurrence').on(t.coordinatorId, t.event, t.ref, t.occurrence),
  ],
);
export type NoticeRow = typeof crdNotices.$inferSelect;

export type FlagRow = typeof crdFlags.$inferSelect;

/** What the Router asked to be reminded of (set_reminder, 10b): R<n>, numbered from 1, never reused. */
export const crdReminders = sqliteTable(
  'crd_reminders',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    dueAt: text('due_at').notNull(),
    text: text('text').notNull(),
    status: text('status').$type<ReminderStatus>().notNull(),
    createdAt: text('created_at').notNull(),
    /** When it was told to the Router or cancelled; null while pending. */
    settledAt: text('settled_at'),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.n] }),
    index('crd_reminders_due').on(t.coordinatorId, t.status, t.dueAt),
  ],
);
export type ReminderRow = typeof crdReminders.$inferSelect;

/** A user.message's attachments (9b): the bytes are the host's (files.read); the path once on the device. */
export const crdAttachments = sqliteTable(
  'crd_attachments',
  {
    coordinatorId: text('coordinator_id').notNull(),
    entry: integer('entry').notNull(),
    fileId: text('file_id').notNull(),
    /** Its place among the message's attachments, from 0. */
    position: integer('position').notNull(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    width: integer('width'),
    height: integer('height'),
    /** Where it is on the device; null until delivered. */
    path: text('path'),
    deliveredAt: text('delivered_at'),
  },
  (t) => [primaryKey({ columns: [t.coordinatorId, t.entry, t.fileId] })],
);
export type AttachmentRow = typeof crdAttachments.$inferSelect;

/** What a Worker submitted (submit_artifact): a snapshot, its bytes the host's (files.put). Never changed. */
export const crdArtifacts = sqliteTable(
  'crd_artifacts',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    version: integer('version').notNull(),
    clearedAt: text('cleared_at'),
    worker: text('worker').notNull(),
    sessionId: text('session_id').notNull(),
    turn: integer('turn'),
    /** The seq of the worker.call that submitted it. */
    entry: integer('entry').notNull(),
    title: text('title').notNull(),
    /** What the user is to check in it, in the Worker's words (submit_artifact's for_user); null: nothing. */
    forUser: text('for_user'),
    /** Null on pages and versions submitted before report types. */
    kind: text('kind').$type<'plan' | 'result' | 'other'>(),
    /** The acceptance page this version is, whole: its words outlive the bytes. null: another file. */
    page: text('page', { mode: 'json' }).$type<AcceptancePage>(),
    /** What of the page the Workers' sessions do not bear out; null: another file, or a page from before the checks. */
    pageChecks: text('page_checks', { mode: 'json' }).$type<PageChecks>(),
    bundleSha256: text('bundle_sha256'),
    bundleSize: integer('bundle_size'),
    /** Where it was on the device, absolute. */
    path: text('path').notNull(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    fileId: text('file_id').notNull(),
    /** When the user first opened this version; of one from before this was kept, when that began. null: never. */
    openedAt: text('opened_at'),
    /** When a check of the files told the Router of this version (clocks/file-check.ts); null: none did. */
    checkListedAt: text('check_listed_at'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.n, t.version] }),
    index('crd_artifacts_path').on(t.coordinatorId, t.path),
  ],
);
export type ArtifactRow = typeof crdArtifacts.$inferSelect;

/** Member metadata survives cleanup, like the main file's. */
export const crdArtifactFiles = sqliteTable(
  'crd_artifact_files',
  {
    coordinatorId: text('coordinator_id').notNull(),
    n: integer('n').notNull(),
    version: integer('version').notNull(),
    relPath: text('rel_path').notNull(),
    fileId: text('file_id').notNull(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.n, t.version, t.relPath] }),
    uniqueIndex('crd_artifact_files_file_id').on(t.fileId),
  ],
);

/**
 * Where each file the user was asked to review, or wrote on, stands now: a row a file, not a version. What
 * the Thread read from the start says (components/reviews.ts), kept for the reads across Coordinators.
 */
export const crdReviews = sqliteTable(
  'crd_reviews',
  {
    coordinatorId: text('coordinator_id').notNull(),
    /** The Artifact's number. */
    n: integer('n').notNull(),
    state: text('state').$type<ReviewState>().notNull(),
    /** The version it was asked for, or that the user dealt with. */
    version: integer('version').notNull(),
    /** The seq of the last request_review; null: never asked, or withdrawn before the user wrote on it. */
    requestEntry: integer('request_entry'),
    /** The seq of the entry that made it so. */
    stateEntry: integer('state_entry').notNull(),
    /** The seq of the file_reviewed that had work start on this version without the user; null: none did. */
    dueEntry: integer('due_entry'),
    deputy: text('deputy', { mode: 'json' }).$type<DeputyReview>(),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.n] }),
    index('crd_reviews_waiting').on(t.coordinatorId).where(sql`state = 'waiting'`),
  ],
);
export type ReviewRow = typeof crdReviews.$inferSelect;

/** Files a Worker's reply mentions that are files on the device (D272): read live, no snapshot. Only unsubmitted documents are flagged to the Router. */
export const crdReplyFiles = sqliteTable(
  'crd_reply_files',
  {
    coordinatorId: text('coordinator_id').notNull(),
    /** The id in the route (/reply-files/:n): the path stays out of URLs. */
    n: integer('n').notNull(),
    /** The worker.turn_end's seq. */
    entry: integer('entry').notNull(),
    path: text('path').notNull(),
    /** The latest Artifact of the same path submitted before the turn ended; null: none. */
    artifact: integer('artifact'),
    artifactVersion: integer('artifact_version'),
    unsubmitted: integer('unsubmitted', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.coordinatorId, t.n] }),
    uniqueIndex('crd_reply_files_entry_path').on(t.coordinatorId, t.entry, t.path),
  ],
);
export type ReplyFileRow = typeof crdReplyFiles.$inferSelect;

/**
 * The git worktrees made or taken on by the tools (kb/plans/2026-12-25-coordinator-worktrees.md). One is known by the
 * repository, as a directory of a device, and its name there: every Coordinator with that directory shares them. What git
 * says of one is observed, never kept as a state.
 */
export const crdWorktrees = sqliteTable(
  'crd_worktrees',
  {
    deviceId: text('device_id').notNull(),
    /** The repository root on this device, possibly outside the Coordinator's project. */
    repoPath: text('repo_path').notNull(),
    name: text('name').notNull(),
    /** Who made it, or brought it back last: a Coordinator, and `router` or the name of a Worker of it. */
    coordinatorId: text('coordinator_id').notNull(),
    createdBy: text('created_by').notNull(),
    /** It or its branch was there already, and only recorded. */
    adopted: integer('adopted', { mode: 'boolean' }).notNull(),
    /** What it was made for: the number of a Task of that Coordinator. */
    task: integer('task'),
    path: text('path').notNull(),
    branch: text('branch').notNull(),
    /** The branch it started from, and merges into. */
    target: text('target').notNull(),
    baseCommit: text('base_commit').notNull(),
    createdAt: text('created_at').notNull(),
    /** Its directory was removed, by a Coordinator (its id) or by `system`. null: it is there. */
    recycledAt: text('recycled_at'),
    recycledBy: text('recycled_by'),
    branchDeleted: integer('branch_deleted', { mode: 'boolean' }),
    /** Where its tmp/ was copied to then; null: it had none. */
    preservedPath: text('preserved_path'),
    /** The last answer of git, and when. */
    observation: text('observation', { mode: 'json' }).$type<WorktreeObservation>(),
    observedAt: text('observed_at'),
    /** When a Router was told that nobody uses it and it cannot be recycled; cleared when it is used again. */
    idleNoticedAt: text('idle_noticed_at'),
    /** Why the last thing asked of the device about it failed; null: it did not. */
    problem: text('problem'),
  },
  (t) => [primaryKey({ columns: [t.deviceId, t.repoPath, t.name] })],
);
export type WorktreeRow = typeof crdWorktrees.$inferSelect;

/** Who made a worktree, had a session opened in it or registered to use it. Rows are added, never taken away. */
export const crdWorktreeUses = sqliteTable(
  'crd_worktree_uses',
  {
    deviceId: text('device_id').notNull(),
    repoPath: text('repo_path').notNull(),
    worktree: text('worktree').notNull(),
    coordinatorId: text('coordinator_id').notNull(),
    /** The name of a Worker, or `router`. */
    worker: text('worker').notNull(),
    how: text('how').$type<WorktreeUse>().notNull(),
    /** The last time. */
    at: text('at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.deviceId, t.repoPath, t.worktree, t.coordinatorId, t.worker, t.how] }),
    index('crd_worktree_uses_worker').on(t.coordinatorId, t.worker),
  ],
);
export type WorktreeUseRow = typeof crdWorktreeUses.$inferSelect;

export type CoordinatorRow = typeof crdCoordinators.$inferSelect;
export type RouterSessionRow = typeof crdRouterSessions.$inferSelect;
export type EntryRow = typeof crdEntries.$inferSelect;
export type BatchRow = typeof crdBatches.$inferSelect;
export type AttemptRow = typeof crdBatchAttempts.$inferSelect;
export type DecisionRow = typeof crdDecisions.$inferSelect;
