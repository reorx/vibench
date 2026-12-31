import { herdrStatusView } from './herdr-status.ts';
import { authMismatch } from '@vibench/sessions/claude';
import type { ClaudeRuntime } from '@vibench/protocol';
import type {
  VerificationVerdict,
  AgentId,
  ClaudeArtifactMode,
  ClaudeRuntime as ClaudeRuntimeView,
  Device,
  Issue,
  IssueItem,
  IssueItemFile,
  IssueItemType,
  IssueItemVersion,
  IssueItemVersionWithContent,
  IssueWorktree,
  ItemDetail,
  KnownItem,
  PlanDecision,
  Project,
  ProjectSummary,
  Session,
  SessionSource,
  SessionStatus,
  SummaryStatus,
  VersionState,
  WaitingForUser,
  WorktreeState,
} from '@vibench/http';
import type {
  SubmissionRow,
  SessionReportRow,
  ContextUsageObservation,
  IssueWorktreeRow,
  PlanEnding,
  devices,
  issueItemVersions,
  issueItems,
  projects,
  sessionItems,
  sessions,
} from '../db/schema.ts';
import { firstSentence } from './first-sentence.ts';

// What the web receives, as @vibench/http defines it. Rows never leave the server as they are.
// The contract leaves value sets open for clients; the server sends every field (the Required types
// below keep a field added as optional from being left out) and only known values (the `satisfies`
// in the mappings).

export type DeviceRow = typeof devices.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type IssueRow = import('./issue-sessions/runs.ts').RunSnapshot;
export type SessionRow = typeof sessions.$inferSelect;
export type SessionItemRow = typeof sessionItems.$inferSelect;
export type IssueItemRow = typeof issueItems.$inferSelect;
export type IssueItemVersionRow = typeof issueItemVersions.$inferSelect;

export type DeviceView = Required<Device>;
export type ProjectView = Project;
export type ProjectSummaryView = Required<ProjectSummary>;
export type SessionView = Required<Session>;
export type IssueView = Required<Issue>;
export type IssueReader = (tx: import('../db/client.ts').Tx, issueId: string) => IssueView;
/** Issue.run.queue and Issue.run.mainHold, which need the database (issue-views/issue.ts mainViewOf). */
export type MainView = Pick<IssueView['run'], 'queue' | 'mainHold'>;
/** The server only makes items of the kinds the contract knows, each with issueItemVersionId. */
export type ItemView = KnownItem & { issueItemVersionId: string | null };
export type ItemDetailView = ItemView & { detail: ItemDetail | null };
export type IssueItemVersionView = IssueItemVersion;
/** A single version as it is read: with the full text. */
export type IssueItemVersionDetailView = IssueItemVersionWithContent;
export type IssueItemView = IssueItem;

const RESUMABLE: ReadonlyArray<SessionRow['status']> = ['interrupted', 'ended', 'failed'];
const ALIVE: ReadonlyArray<SessionRow['status']> = ['starting', 'running'];

export function isAlive(session: Pick<SessionRow, 'status'>): boolean {
  return ALIVE.includes(session.status);
}

export function canResume(session: Pick<SessionRow, 'status' | 'agentSessionId'>): boolean {
  return session.agentSessionId !== null && RESUMABLE.includes(session.status);
}

export function toDeviceView(row: DeviceRow, online: boolean): DeviceView {
  return {
    herdr: herdrStatusView(row.herdr),
    readiness: { state: 'pending', reasons: [] },
    removed: row.removedAt !== null,
    sshTarget: row.sshTarget,
    autoUpdate: row.autoUpdate,
    updateProxyAllowed: row.updateProxyAllowedAt !== null,
    upgrade: null,
    sshTargetSuggestion: suggestSshTarget(row.home, row.hostname),
    claudeProxy: row.claudeProxy,
    masterOf: [],
    runningSessions: 0,
    processes: null,
    agents: [],
    id: row.id,
    name: row.name,
    version: row.version,
    os: row.os,
    arch: row.arch,
    claudeGuard: row.claudeGuard,
    claude: row.claudePath === null ? null : { path: row.claudePath, version: row.claudeVersion },
    online,
    lastConnectedAt: row.lastConnectedAt,
    lastDisconnectedAt: row.lastDisconnectedAt,
  };
}

export function toProjectView(row: ProjectRow): ProjectView {
  return {
    id: row.id,
    deviceId: row.deviceId,
    name: row.name,
    path: row.path,
    git: row.git,
    currentBranch: row.currentBranch,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

/**
 * What the session view shows of a session's submissions: its latest of each kind not voided, its
 * latest applied report and the submissions that report wrote.
 */
export type SessionSubmissions = {
  turnItemId?: number;
  verification?: SubmissionRow;
  review?: SubmissionRow;
  report?: SessionReportRow;
  reportSubmissions?: Pick<SubmissionRow, 'id' | 'kind' | 'number'>[];
};

/**
 * ended: the session's issue is done or cancelled. Its sessions stay readable, but can no longer be
 * resumed and wait for nothing. A session older than the main one is shown as it is: the user can
 * go back to it, and its questions and plans wait in its own pane. submissions: latestSubmissionsOf
 * (submissions.ts) for the session.
 */
export function toSessionView(
  row: SessionRow & { retrying?: Session['retrying'] },
  ended: boolean,
  waitingForUser: WaitingForUser = null,
  submissions?: SessionSubmissions,
  pendingInputs: SessionView['pendingInputs'] = [],
  waitingRequestId: string | null = null,
): SessionView {
  // A read-only session (issue-on-sessions.md 问题 3) takes no input, is not at work and waits for nothing.
  const readOnly = 'readOnly' in row ? ((row as { readOnly: SessionView['readOnly'] }).readOnly ?? null) : null;
  const submission = submissions?.verification;
  const review = row.source === 'review' ? submissions?.review : undefined;
  const { rearms: _rearms, ...usageLimit } = row.usageLimit ?? {};
  return {
    deviceId: row.deviceId,
    delivery: row.deliveryBranch && row.deliveryCommit && row.deliveryCommittedAt
      ? { branch: row.deliveryBranch, commit: row.deliveryCommit, committedAt: row.deliveryCommittedAt } : null,
    systemAppend: row.systemAppend,
    usageLimit: !readOnly && row.usageLimit ? (usageLimit as NonNullable<Session['usageLimit']>) : null,
    id: row.id,
    issueId: row.issueId,
    previousSessionId: row.previousSessionId,
    status: row.status satisfies SessionStatus,
    name: row.name,
    title: row.title,
    goal: row.goal,
    source: row.source satisfies SessionSource,
    purpose: row.purpose,
    writesCode: row.writesCode,
    sessionNote: row.sessionNote,
    turns: row.turnCount,
    summary: toSessionSummary(row),
    report: row.reportStatus === null ? null : {
      status: row.reportStatus,
      turnItemId: submissions?.turnItemId ?? null,
      error: row.reportError,
      conclusion: submissions?.report?.conclusion ?? null,
      at: submissions?.report?.appliedAt ?? row.updatedAt,
      id: submissions?.report?.id ?? null,
      development: submissions?.report?.development ?? null,
      verification: submissions?.report?.verification ?? null,
      verdict: submissions?.report?.verdict ?? null,
      confirmItems: submissions?.report?.confirmItems ?? [],
      // Each writer persists one outcome variant; the database shape predates the HTTP union.
      outcome: (submissions?.report?.outcome ?? null) as NonNullable<Session['report']>['outcome'],
      followUpAt: submissions?.report?.followUpAt ?? null,
      submissions: submissions?.reportSubmissions ?? [],
    },
    review: review ? { number: review.number, submittedAt: review.createdAt } : null,
    verification: submission?.verdict
      ? { number: submission.number, verdict: submission.verdict satisfies VerificationVerdict, submittedAt: submission.createdAt }
      : null,
    busy: !readOnly && isAlive(row) && (row.turnActive || row.backgroundTasks > 0),
    retrying: readOnly ? null : (row.retrying ?? null),
    backgroundStop: readOnly ? null : row.backgroundStop && { at: row.backgroundStop.at, minutes: row.backgroundStop.minutes ?? null, tasks: row.backgroundStop.tasks },
    waitingRequestId: ended || readOnly ? null : waitingRequestId,
    waitingForUser: ended || readOnly ? null : waitingForUser,
    planMode: row.planMode,
    agentSessionId: row.agentSessionId,
    agent: row.agent satisfies AgentId,
    provider: row.agent === 'claude' ? row.provider : null,
    authSource: row.agent === 'claude' ? row.authSource : null,
    // The session consumer will compare the observation against the authentication actually sent.
    authMismatch: row.agent === 'claude' && authMismatch(row.provider, row.authSource),
    model: row.model,
    effort: row.effort,
    observedModel: row.observedModel,
    claudeRuntime: row.claudeRuntime && toClaudeRuntimeView(row.claudeRuntime),
    contextUsage: toContextUsage(row.agent, row.contextUsage),
    compaction: !readOnly && row.compaction ? { since: row.compaction.since } : null,
    promptCacheExpiresAt: !readOnly && row.contextUsage?.usedTokens != null && !row.contextUsage.estimated
      ? new Date(Date.parse(row.contextUsage.at) + (row.contextUsage.cacheTtlMinutes ?? 60) * 60_000).toISOString()
      : null,
    lastSeq: row.lastSeq,
    endReason: row.endReason,
    exitCode: row.exitCode,
    errorMessage: row.errorMessage,
    errorDetail: row.errorDetail,
    canResume: !ended && !readOnly && canResume(row),
    paused: !ended && !readOnly && row.status === 'interrupted' && row.autoResume === 'idle',
    readOnly,
    pendingInputs: readOnly ? [] : pendingInputs,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  };
}

/**
 * A session's Claude runtime as the contract knows it, item by item: the protocol's snapshot and the
 * HTTP contract are declared apart, and a drift between them fails here.
 */
function toClaudeRuntimeView(runtime: ClaudeRuntime): ClaudeRuntimeView {
  return {
    artifact: runtime.artifact satisfies ClaudeArtifactMode,
    claudeAiSkills: runtime.claudeAiSkills,
    claudeAiPlugins: runtime.claudeAiPlugins,
    gitInstructions: runtime.gitInstructions,
    manualOnlySkills: runtime.manualOnlySkills,
  };
}

/**
 * Codex's own baseline: tokens always in the context (prompts, tools and room to compact), which its
 * terminal's "Context N% used" leaves out of both the usage and the window. From codex-rs 0.164.0,
 * protocol/src/protocol.rs (BASELINE_TOKENS, percent_of_context_window_remaining); check it again
 * when Codex is upgraded.
 */
const CODEX_BASELINE_TOKENS = 12000;

/**
 * The context usage as a whole percent, the way the agent's terminal shows it (kb/docs/server-api.md
 * "会话的 context 占用"): Claude's status line divides by the model's window; Codex's terminal
 * takes its baseline off both sides first. null while either number is unknown.
 */
function toContextUsage(agent: SessionRow['agent'], usage: ContextUsageObservation | null): SessionView['contextUsage'] {
  if (!usage || usage.usedTokens === null || usage.windowTokens === null) return null;
  const { usedTokens: used, windowTokens: window } = usage;
  const counts = { usedTokens: used, cacheTtlMinutes: usage.cacheTtlMinutes ?? 60 };
  if (agent !== 'codex') return window > 0 ? { ...counts, percent: Math.round((used / window) * 100) } : null;
  if (window <= CODEX_BASELINE_TOKENS) return null;
  const effective = window - CODEX_BASELINE_TOKENS;
  const left = Math.min(Math.max((effective - Math.max(0, used - CODEX_BASELINE_TOKENS)) / effective, 0), 1);
  return { ...counts, percent: 100 - Math.round(left * 100) };
}

/** The session's summary as the web and /agent/v1 show it: null when nobody has looked for one. */
export function toSessionSummary(row: SessionRow): Session['summary'] {
  return row.summaryStatus === null ? null : {
    status: row.summaryStatus satisfies SummaryStatus,
    path: row.summaryPath,
    text: row.summary,
    firstSentence: firstSentence(row.summary),
    truncated: row.summaryTruncated,
    readAt: row.summaryReadAt,
    error: row.summaryError,
  };
}

export function isEnded(issue: Pick<IssueRow, 'status'>): boolean {
  return issue.status === 'done' || issue.status === 'cancelled';
}

export function toIssueWorktreeView(row: IssueWorktreeRow, ended: boolean): IssueWorktree {
  return {
    path: row.path,
    branch: row.branch,
    target: row.target,
    baseCommit: row.baseCommit,
    deviceId: row.deviceId,
    createdAt: row.createdAt,
    recycledAt: row.recycledAt,
    branchDeleted: row.branchDeleted,
    preservedPath: row.preservedPath,
    // Observations stored before protocol v19 have no mergeBase.
    observation: row.observation && { ...row.observation, mergeBase: row.observation.mergeBase ?? null },
    problem: row.problem,
    state: worktreeState(row, ended) satisfies WorktreeState,
  };
}

/**
 * How the worktree stands, from what vibench did and the last look at git; not stored, so that a
 * worktree removed or merged in a terminal never leaves a state behind that is no longer true.
 *
 * - An ended issue's worktree is removed after it ends: recycled once vibench removed it,
 *   recycle_failed when the last try failed, recycling until then. A directory seen gone before
 *   that is no loss, recycling only has to forget it.
 * - An open issue's worktree is missing when it was removed (reopened, and the rebuild has not
 *   happened or failed) or when the last look found no directory; active otherwise, also before
 *   the first look.
 */
export function worktreeState(
  row: Pick<IssueWorktreeRow, 'recycledAt' | 'observation' | 'problem'>,
  ended: boolean,
): WorktreeState {
  if (ended) {
    if (row.recycledAt !== null) return 'recycled';
    return row.problem?.action === 'recycle' ? 'recycle_failed' : 'recycling';
  }
  if (row.recycledAt !== null || row.observation?.exists === false) return 'missing';
  return 'active';
}

/**
 * Kept on the version, not on its request (kb/plans/2026-11-11-plan-as-issue-data.md): a plan's version
 * waits until the user decides on it or it ends without a decision (endedAs). An artifact version never waits.
 */
export function versionState(decision: PlanDecision | null, endedAs: PlanEnding | null, type: IssueItemRow['type']): VersionState {
  if (decision === 'revise') return 'revised';
  if (decision === 'execute') return 'executed';
  if (endedAs !== null) return endedAs;
  return type === 'plan' ? 'pending' : 'closed';
}

/** file: the file the version points at (fileId); null for a plan's, whose filePath is its own. */
export function toIssueItemVersionView(
  row: Omit<IssueItemVersionRow, 'content'>,
  type: IssueItemRow['type'],
  file: IssueItemFile | null,
): IssueItemVersionView {
  return {
    id: row.id,
    issueItemId: row.issueItemId,
    version: row.version,
    filePath: row.filePath,
    sessionId: row.sessionId,
    requestId: row.requestId,
    sessionReadOnly: false,
    file: file && {
      id: file.id,
      path: file.path,
      mime: file.mime,
      size: file.size,
      sha256: file.sha256,
      stored: file.stored,
      deviceId: file.deviceId,
      modifiedAt: file.modifiedAt,
      width: file.width,
      height: file.height,
    },
    state: versionState(row.decision, row.endedAs, type),
    annotations: row.annotations,
    ...(row.comment === null ? {} : { comment: row.comment }),
    decision: row.decision satisfies PlanDecision | null,
    decidedAt: row.decidedAt,
    executionSessionId: row.executionSessionId,
    ...(row.artifactVersions === null ? {} : { artifactVersions: row.artifactVersions }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toIssueItemView(row: IssueItemRow, versions: IssueItemVersionView[]): IssueItemView {
  return {
    id: row.id,
    issueId: row.issueId,
    type: row.type satisfies IssueItemType,
    name: row.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    versions,
  };
}

export function toItemView(row: SessionItemRow): ItemView {
  const base = {
    id: row.id,
    sessionId: row.sessionId,
    seq: row.seq,
    issueItemVersionId: row.issueItemVersionId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  // A request names the call it was asked with, which the web shows by it (API 41). The id of the answer its delivery
  // is about and why the process refused it (the device's answerInputId, answerError) are the server's to read.
  if (row.data.kind === 'request') {
    const {
      answerInputId: _answer,
      cancelInputId: _cancel,
      answerError: _error,
      ...data
    } = row.data as typeof row.data & { answerInputId?: string; cancelInputId?: string; answerError?: unknown };
    return { ...data, toolUseId: row.toolUseId, ...base };
  }
  // An answer's hold for its interrupt (the device's afterInterrupt, review rl-p6-rev8 B4) is the device's own.
  if (row.data.kind === 'user_message') {
    const { afterInterrupt: _hold, ...data } = row.data;
    return { ...data, ...base };
  }
  return { ...row.data, ...base };
}

export function toItemDetailView(row: SessionItemRow): ItemDetailView {
  return { ...toItemView(row), detail: row.detail };
}

/** This is a suggestion only, never saved as an SSH target or inferred from a display name. */
function suggestSshTarget(home: string | null, hostname: string | null): string | null {
  if (!home?.startsWith('/') || !hostname) return null;
  const user = home.replace(/\/+$/, '').split('/').at(-1);
  if (!user || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(user)) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(hostname)) return null;
  return user + '@' + hostname;
}
