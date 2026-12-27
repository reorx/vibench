import { requireProjectGit } from '../project-git.ts';
import { checkEditRevision, issueChanged, startRevisionOf } from '../issues/changes.ts';
import type {
  AgentAttachment,
  AgentComment,
  AgentReportResult,
  IssueCreator,
  ClientActor,
  CreateSessionInput,
  ExecutePlanInput,
  ExecuteResult,
  ItemPage,
  ItemRemoval,
  MergeIssueInput,
  PermissionDecision,
  RebaseIssueInput,
  SendMessageResult,
  StartResult,
  SwitchToWorktreeInput,
} from '@vibench/http';
import type { ProtocolError } from '@vibench/protocol';
import type { SessionsProxy } from '@vibench/sessions';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { WebEvent, WebEventBus } from '../../bus.ts';
import type { Db, Tx } from '../../db/client.ts';
import {
  sessionReports,
  sessions,
  type QueueFailure,
  type QueuePayload,
  type StoredSessionRequest,
} from '../../db/schema.ts';
import { AppError, commandFailed, invalidRequest, startErrorOf } from '../../errors.ts';
import type { DispatcherGateway } from '../../gateway/gateway.ts';
import type { Logger } from '../../logger.ts';
import type { AgentAccess } from '../agent-access.ts';
import type { AgentDirectory } from '../agent-directory.ts';
import { executionSelection, lastKnownSelection, resolveSelection, type AgentSelection } from '../agent-selection.ts';
import { latestActivity, subjectActivityEvents } from './activities.ts';
import { issueAgent } from './agents.ts';
import { raiseAttention } from './attention.ts';
import { AttachmentDeliveryError, deliverAttachments, type Delivered } from '../attachment-delivery.ts';
import { runOf, setRunStatus } from './runs.ts';
import { assertClaudeAllowed, claudeIsBlocked } from '../claude-guard.ts';
import { agentComment, checkComment, recordComment } from '../issues/comments.ts';
import { deliverEach, deliverFile } from '../attachment-delivery.ts';
import { verifyReportFiles } from './report-input.ts';
import { reportRefusal, stageReport, type ReportInput } from './reports.ts';
import { turnReportsOf } from '../turn-reports.ts';
import { sessionUpdated, updateSession } from './writes.ts';
import { devices } from '../../db/schema.ts';
import { followUpSelection } from './follow-ups.ts';
import { type VersionAddress, updateVersion, versionView } from './issue-items.ts';
import { blockers, holders, holdOf, mainBranchBusy, projectPlace, release, type Place } from './main-branch.ts';
import { mergeOutcome } from '../merge-result.ts';
import { checkReview, type Review } from './plan-review.ts';
import { plannedRemoval, plannedVersionRemoval, removePlan, removePlanVersion } from './plan-removal.ts';
import type { PromptService } from '../prompts.ts';
import { mergeInput, rebaseInput, reviewInput, verificationInput } from '../prompt-inputs.ts';
import {
  findSessionOfIssue,
  isSuperseded,
  ownerUserId,
  requireLiveIssue,
  requireProject,
  requireSession,
  requireUserSession,
  sessionsOfIssue,
} from '../queries.ts';
import { markFailed, pendingOf, pendingRequest, stillPending, type PendingRequest } from './queue.ts';
import { decide, roundOf } from './report-decision.ts';
import { hasNewInput, type Reporter } from './reporter.ts';
import { VERIFICATION_SESSION_TITLE } from '../session-templates.ts';
import { NAME_BASES, autoNameOf, templateBase } from '../session-names.ts';
import { requirePendingVersion, writtenOn } from './requests.ts';
import { type RemovalScope, removalScope } from './removal-scope.ts';
import { ISSUE_DEVICE_LOCKED, requireMainDevice } from './guards.ts';
import type { Placement } from './worktrees.ts';
import { reportSubmitted } from './submissions.ts';
import { removeArtifactsSubmission } from './submission-removal.ts';
import { isBlank } from '../text.ts';
import {
  type IssueRow,
  type IssueReader,
  type IssueView,
  type IssueItemVersionRow,
  type IssueItemVersionView,
  type ItemDetailView,
  type ItemView,
  type SessionRow,
  type SessionView,
  isAlive,
  isEnded,
} from '../views.ts';
import { waitingForSessions } from '../waiting.ts';
import { type WorktreeService, noWorktree } from './worktrees.ts';
import { factsOf, onDevice, withFacts } from './facts.ts';
import { isUnattachedPlan } from '../waiting.ts';
import { requestAndSessionUpdated } from './plans.ts';
import {
  type FactRow,
  OFFLINE,
  TEMPORARY,
  cancelWaiting,
  deliveryFailed,
  mainNow,
  notQueued,
  queueIssue,
  requireIdle,
  requireMainIdle,
  requireOpen,
  requireUnended,
  restoreAfterQueue,
  sessionsNow,
} from './guards.ts';
import { InFlight } from './in-flight.ts';
import {
  type Append,
  type Claim,
  type DeviceLaunch,
  type LaunchDeps,
  activePolicy,
  appendOnDevice,
  configurePolicy,
  executeOnDevice,
  retryAsNew,
  retryOnDevice,
  startOnDevice,
  startOutcome,
} from './launch.ts';
import { enterToMerge, finishIssueEnd, reopenIssue } from './lifecycle.ts';
import { leaveProject, returnToProject } from './project-leave.ts';
import { removalBlocker, removeOnDevice } from './removal.ts';
import { type Timers, settleWithin } from './wait.ts';
import { reactionOn } from './events.ts';
import { startRefused } from './reactions/start-failed.ts';
import { IssueSessionCommands } from './commands.ts';
import type { Submission } from '../question-answer.ts';
import { type Page, getItem, getRequest, hasPendingRequest, listItems } from './items.ts';
import { agents } from '../../agents/registry.ts';

// The device engine's entries for the user's commands on an issue's sessions (issue-on-sessions.md 6BC
// 「service.ts」): one method for each of the old SessionService's, with the same checks in the same order and the
// same answers. What differs is how a session starts and stops: a launch writes the business row and opens the session
// on @vibench/sessions in one transaction (launch.ts), then waits for what the device made of it at most the command
// time limit (I17: then the start's result comes as a push); a stop is the package's stop, waited for at most
// STOP_WAIT_MS (a temporary error after, nothing changed). The issue's business, the queue, the main branch, the
// worktrees and the Reporter are the same modules the old service calls.

export interface IssueSessionOptions {
  issueView: IssueReader;
  sessions: SessionsProxy;
  worktrees: WorktreeService;
  prompts: PromptService;
  agentAccess: AgentAccess;
  reporter: Reporter;
  directory: AgentDirectory;
  /** How long the background tasks left after a turn may run (config.backgroundTimeoutMs). */
  backgroundTimeoutMs: number;
  /** How long a command's result is waited for (config.commandTimeoutMs, I17). */
  commandTimeoutMs: number;
  /** How long a stop is waited for before a start or an end (120 s; tests give less or a fake clock's timers). */
  stopWaitMs?: number;
  timers?: Timers;
}

/** A stop before a start or an end waits this long for the session to end (spec 6BC 各接口时限). */
const STOP_WAIT_MS = 120_000;

/** Admitting a queue entry (domain/issue-sessions/queue.ts); bypass: 立即开始, while others hold the place. */
export interface Admission {
  bypass: boolean;
}

interface StartOptions {
  expectedRevision?: string;
  by?: ClientActor;
}

export class IssueSessionService {
  private readonly inFlight = new InFlight();
  /** Issues being stopped: their sessions' events add history only (events.ts reads isEnding). */
  private readonly ending = new Set<string>();
  /** Commands of an issue past their first check: an end or a deletion is refused meanwhile. */
  private readonly issueCommands = new Map<string, number>();
  /** Admissions past their preflight, by issue: from there until the session is made a cancel is refused. */
  private readonly claiming = new Map<string, Claim>();
  private readonly settlingMerges = new Set<string>();
  /** The sessions whose follow-up is starting: the same session going idle again meanwhile starts none. */
  private readonly followUpStarts = new Set<string>();
  /** Follow-ups asked for again while one was under way (startFollowUp). */
  private readonly followUpAgain = new Set<string>();
  private queueRound: () => void = () => {};
  private closed = false;

  private readonly db: Db;
  private readonly gateway: DispatcherGateway;
  private readonly bus: WebEventBus;
  private readonly now: () => Date;
  private readonly logger: Logger;
  private readonly options: IssueSessionOptions;
  private readonly commands: IssueSessionCommands;

  constructor(
    db: Db,
    gateway: DispatcherGateway,
    bus: WebEventBus,
    now: () => Date,
    logger: Logger,
    options: IssueSessionOptions,
  ) {
    this.db = db;
    this.gateway = gateway;
    this.bus = bus;
    this.now = now;
    this.logger = logger;
    this.options = options;
    this.commands = new IssueSessionCommands({
      db,
      gateway,
      now,
      logger,
      api: options.sessions,
      issueView: options.issueView,
      worktrees: options.worktrees,
      reporter: options.reporter,
      agents,
      directory: options.directory,
      commandTimeoutMs: options.commandTimeoutMs,
      ...(options.timers ? { timers: options.timers } : {}),
      inFlight: this.inFlight,
      withIssueCommand: (issueId, work) => this.withIssueCommand(issueId, work),
      issueBusy: (issueId) => this.issueCommands.has(issueId) || this.ending.has(issueId),
      publish: (events) => this.publish(events),
      deliverAttachments: (deviceId, issueId) => this.deliverBestEffort(deviceId, issueId),
    });
  }

  get sessions(): SessionsProxy {
    return this.options.sessions;
  }

  // ---- one session: its commands (commands.ts) and its reads (items.ts) ----

  get(sessionId: string): SessionView {
    return this.commands.get(sessionId);
  }

  listItems(sessionId: string, page: Page): ItemPage {
    requireSession(this.db, sessionId);
    return listItems(this.db, sessionId, page);
  }

  getItem(sessionId: string, itemId: number): ItemDetailView {
    requireSession(this.db, sessionId);
    return getItem(this.db, sessionId, itemId);
  }

  getRequest(sessionId: string, requestId: string): ItemView {
    requireSession(this.db, sessionId);
    return getRequest(this.db, sessionId, requestId);
  }

  sendMessage(sessionId: string, text: string): Promise<SendMessageResult> {
    return this.commands.sendMessage(sessionId, text);
  }

  resume(sessionId: string, text?: string): Promise<StartResult> {
    return this.commands.resume(sessionId, text);
  }

  interrupt(sessionId: string): Promise<SessionView> {
    return this.commands.interrupt(sessionId);
  }

  cancelQuestion(sessionId: string, requestId: string): Promise<ItemView> {
    return this.commands.cancelQuestion(sessionId, requestId);
  }

  answerQuestion(sessionId: string, requestId: string, submission: Submission): Promise<ItemView> {
    return this.commands.answerQuestion(sessionId, requestId, submission);
  }

  decidePermission(sessionId: string, requestId: string, decision: PermissionDecision): Promise<ItemView> {
    return this.commands.decidePermission(sessionId, requestId, decision);
  }

  revisePlan(address: VersionAddress, review: Review): Promise<IssueItemVersionView> {
    return this.commands.revisePlan(address, review);
  }

  compact(sessionId: string) {
    return this.commands.compact(sessionId);
  }

  /** By hand only: the device releases idle sessions by itself (C-4). */
  release(sessionId: string, _cause: 'manual'): Promise<void> {
    return this.commands.release(sessionId);
  }

  continueAfterLimit(sessionId: string, _by: 'user'): Promise<StartResult> {
    return this.commands.continueAfterLimit(sessionId);
  }

  cancelAutoContinue(sessionId: string) {
    return this.commands.cancelAutoContinue(sessionId);
  }

  close(): void {
    this.closed = true;
  }

  /**
   * What the previous run left unfinished, before any device or browser connects: the Reporters under way, and a
   * round of the queue. The rest waits for the devices (onReady). What the old module left of its sessions the
   * switch's migration wrote final (B9).
   */
  recoverAfterRestart(): void {
    this.options.reporter.recoverAfterRestart();
    this.queueRound();
  }

  /** The title of any session of an issue, shown at the top of its pane. Blank means none. Read-only ones too (C-3). */
  updateTitle(sessionId: string, title: string | null): SessionView {
    const updated = this.db.transaction((tx) => {
      requireUserSession(tx, sessionId);
      return updateSession(
        tx,
        sessionId,
        { title: title === null || isBlank(title) ? null : title },
        this.now().toISOString(),
      );
    });
    this.publish([sessionUpdated(updated)]);
    return updated;
  }

  listReports(sessionId: string) {
    return this.db.transaction((tx) => {
      requireSession(tx, sessionId);
      return turnReportsOf(tx, sessionId);
    });
  }

  // ---- what the command line does (http/agent.ts AgentCommands) ----

  /**
   * The issue's attachments on the device the session runs on, delivered now if they are not there:
   * each with its path, or without one and why. Nothing is refused, an offline device included.
   */
  issueAttachments(deviceId: string | null, issueId: string): Promise<AgentAttachment[]> {
    return deliverEach(this.db, this.gateway, deviceId, issueId);
  }

  deliverFile(deviceId: string | null, issueId: string, fileId: string): Promise<string> {
    return deliverFile(this.db, this.gateway, deviceId, issueId, fileId);
  }

  checkReport(reporterId: string): void {
    const refusal = reportRefusal(this.db, requireSession(this.db, reporterId));
    if (refusal) throw refusal;
  }

  async report(reporterId: string, input: ReportInput): Promise<AgentReportResult> {
    this.checkReport(reporterId);
    const reporter = requireSession(this.db, reporterId);
    const subject = requireSession(this.db, reporter.subjectSessionId!);
    const device = this.db.select().from(devices).where(eq(devices.id, subject.deviceId)).get();
    await verifyReportFiles(this.gateway, subject, input, device);
    const report = this.db.transaction((tx) =>
      stageReport(tx, requireSession(tx, reporterId), input, this.now().toISOString()),
    );
    return {
      report: { id: report.id, staged: true },
      message: '已收下。Reporter 正常结束回合后生效；要改就再交一次，以最后一次为准。',
    };
  }

  /** Records the command-line author's snapshot without changing the issue's status or attention. */
  comment(author: IssueCreator, issueId: string, text: string): AgentComment {
    checkComment(text);
    const data = { text, author };
    const timestamp = this.now().toISOString();
    this.publish(this.db.transaction((tx) => recordComment(tx, issueId, data, timestamp).webEvents));
    return agentComment(timestamp, data, (source) => {
      const index = sessionsOfIssue(this.db, source.issueId).findIndex((row) => row.id === source.sessionId);
      return index < 0 ? null : index + 1;
    });
  }

  /** Whether the issue is being stopped (events.ts: its sessions' events add history only). */
  isEnding(issueId: string): boolean {
    return this.ending.has(issueId);
  }

  // ---- starting an issue, and again ----

  startIssue(issueId: string, userId: string, options: StartOptions = {}): Promise<StartResult> {
    return this.withIssueCommand(issueId, () =>
      this.inFlight.run({ kind: 'start', issueId }, () => this.startSelectedIssue(issueId, userId, options)),
    );
  }

  private async startSelectedIssue(
    issueId: string,
    userId: string,
    options: StartOptions = {},
    admission?: Claim,
  ): Promise<StartResult> {
    const issue = runOf(this.db, issueId);
    checkEditRevision(issue.revision, options.expectedRevision);
    let expectedStart = issue.startRevision;
    const checkStart = (tx: Tx) => {
      if (admission && !stillPending(tx, issueId, admission.queuedId)) throw notQueued();
      if (startRevisionOf(tx, issueId) !== expectedStart)
        throw new AppError(409, 'issue_not_startable', 'Issue 已更新，请重新启动');
    };
    if (
      issue.status !== 'draft' &&
      issue.status !== 'error' &&
      issue.status !== 'usage_limited' &&
      !(admission && issue.status === 'waiting')
    ) {
      throw new AppError(
        409,
        issue.status === 'waiting' ? 'issue_queued' : 'issue_not_startable',
        issue.status === 'waiting' ? '已在排队，先取消排队或立即开始' : '只有草稿、出错和等待额度的 Issue 可以启动',
      );
    }
    if (isBlank(issue.description)) throw new AppError(409, 'issue_not_startable', '描述是空的，写好描述才能启动');
    const project = requireProject(this.db, issue.projectId);
    const existing = mainNow(this.db, issueId);
    const deviceId = project.deviceId;
    if ((issue.deviceId != null && issue.deviceId !== deviceId) || (existing && existing.deviceId !== deviceId))
      return this.unstarted(issueId, ISSUE_DEVICE_LOCKED);
    const anew = existing?.readOnly != null;
    const placed = existing && anew ? this.placeAfter(issueId, existing) : undefined;
    const makesWorktree = issue.workspace === 'worktree' && !existing;
    if (existing) {
      try {
        this.options.worktrees.requireUsable(issueId, placed?.cwd ?? existing.cwd);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        return this.unstarted(issueId, startErrorOf(error));
      }
    }
    if (!this.gateway.isOnline(deviceId)) return this.unstarted(issueId, OFFLINE);
    if (!admission) await requireProjectGit(this.db, this.gateway, project, this.now);
    if (!existing && !admission && issue.workspace === 'main' && issue.initialKind === 'default') {
      const place = { deviceId, cwd: project.path };
      if (blockers(this.db, project, place, issueId).length)
        return {
          issue: this.queueUp(issueId, place, { kind: 'start' }, userId, options.by),
          startError: null,
        };
    }
    let placement: Placement | undefined = placed;
    assertClaudeAllowed(this.db, deviceId, (existing ?? issue).agent);
    const resolved = await resolveSelection(
      this.options.directory,
      deviceId,
      project.id,
      existing ?? issue,
      existing?.planMode ?? (issue.initialKind === 'planning' && issue.planMode),
      Boolean(existing),
      existing ? (existing.claudeCredentialUserId ?? undefined) : userId,
    );
    if (resolved.error) return this.unstarted(issueId, resolved.error);
    checkStart(this.db);
    this.claimEntry(issueId, admission);
    let delivered: Delivered[];
    try {
      delivered = await deliverAttachments(this.db, this.gateway, deviceId, issueId);
    } catch (error) {
      if (!(error instanceof AttachmentDeliveryError)) throw error;
      return this.unstarted(issueId, deliveryFailed(error));
    }
    if (makesWorktree) {
      checkStart(this.db);
      try {
        const worktree = await this.options.worktrees.placementForStart(issue, project, expectedStart);
        placement = worktree;
        expectedStart = worktree.expectedRevision;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        return this.unstarted(issueId, startErrorOf(error));
      }
    }
    checkStart(this.db);
    if (existing && !anew) {
      const latest = withFacts(this.db, requireSession(this.db, existing.id));
      if (isAlive(latest)) await this.stopAndWait(latest);
    }
    const timestamp = this.now().toISOString();
    const quiet = this.ending.has(issueId);
    const claim = admission;
    const launch = this.db.transaction((tx) => {
      checkStart(tx);
      if (!existing) {
        return startOnDevice(tx, this.deps, {
          issueId,
          userId,
          timestamp,
          selection: resolved.selection,
          placement,
          delivered,
          claim,
          by: options.by,
          quiet,
        });
      }
      const session = requireSession(tx, existing.id);
      if (anew)
        return retryAsNew(tx, this.deps, {
          previous: session,
          placement: placed!,
          userId,
          timestamp,
          claim,
          by: options.by,
          quiet,
        });
      if (isAlive(withFacts(tx, session))) throw new AppError(409, 'issue_not_startable', '会话已经在运行');
      return retryOnDevice(tx, this.deps, {
        session,
        userId,
        timestamp,
        claim,
        by: options.by,
        quiet,
      });
    });
    return this.finish(launch);
  }

  // ---- adding a session to an issue ----

  createSession(issueId: string, input: CreateSessionInput, userId: string): Promise<StartResult> {
    return this.withIssueCommand(issueId, () =>
      this.inFlight.run({ kind: 'start', issueId }, () => this.createSelected(issueId, input, userId)),
    );
  }

  private async createSelected(
    issueId: string,
    input: StoredSessionRequest & Pick<CreateSessionInput, 'queue' | 'acknowledgeMainBusy'>,
    userId: string,
    admission?: Claim,
  ): Promise<StartResult> {
    if (input.writesCode && (input.planMode || input.purpose !== undefined || input.kind === 'review'))
      throw invalidRequest('改代码的会话不能是 plan mode、规划、设计或 Code Review');
    if (input.queue && input.acknowledgeMainBusy) throw invalidRequest('queue 和 acknowledgeMainBusy 不能同时带');
    const writesCode = input.kind === 'verification' || (input.kind === undefined && input.writesCode === true);
    if (!admission) this.requireNotQueued(issueId);
    const issue = runOf(this.db, issueId);
    const main = mainNow(this.db, issueId);
    if (!main) throw new AppError(409, 'issue_not_startable', 'Issue 还没有启动过，先启动它');
    requireMainDevice(this.db, main);
    const placement = this.placeAfter(issueId, main);
    this.options.worktrees.requireUsable(issueId);
    if (!this.gateway.isOnline(placement.deviceId)) throw commandFailed(OFFLINE);
    requireIdle(main, input.interrupt, '新建会话');
    if (!admission) await requireProjectGit(this.db, this.gateway, requireProject(this.db, issue.projectId), this.now);
    const holdsPlace = writesCode && !this.options.worktrees.has(issueId);
    const place = { deviceId: placement.deviceId, cwd: placement.cwd };
    const nameBase =
      input.name === undefined
        ? (input.nameBase ?? templateBase(this.db, userId, input.templateId ?? 'blank'))
        : undefined;
    const queueSession = (current: FactRow): StartResult => {
      const waitsFor = waitingForSessions(this.db, [current]).get(current.id) ?? '';
      if (
        isAlive(current) &&
        (current.backgroundTasks > 0 || (current.turnActive && !['question', 'plan'].includes(waitsFor)))
      )
        throw new AppError(409, 'issue_busy', 'Agent 正在工作，等它停下或打断后再排队');
      const { queue: _queue, acknowledgeMainBusy: _ack, ...request } = input;
      const stored: StoredSessionRequest = nameBase === undefined ? request : { ...request, nameBase };
      const before = runOf(this.db, issueId);
      const restore = {
        status: before.status,
        attention: before.attentionReason
          ? {
              reason: before.attentionReason,
              activityId: before.attentionActivityId,
              reportId: before.attentionReportId,
            }
          : null,
      };
      return {
        issue: this.queueUp(issueId, place, { kind: 'session', input: stored, restore }, userId),
        startError: null,
      };
    };
    if (holdsPlace && this.placeCheck(issueId, place, input, admission)) return queueSession(main);
    const chosen = { agent: input.agent, model: input.model, effort: input.effort ?? null, provider: input.provider };
    const planMode = input.planMode ?? false;
    assertClaudeAllowed(this.db, placement.deviceId, chosen.agent);
    const resolved = await resolveSelection(
      this.options.directory,
      placement.deviceId,
      issue.projectId,
      chosen,
      planMode,
      false,
      userId,
    );
    if (resolved.error) throw commandFailed(resolved.error);
    const latest = mainNow(this.db, issueId)!;
    if (latest.id !== main.id) throw new AppError(409, 'issue_not_startable', 'Issue 已经换了会话，请重新新建');
    requireIdle(latest, input.interrupt, '新建会话');
    if (holdsPlace && this.placeCheck(issueId, place, input, admission)) return queueSession(latest);
    this.claimEntry(issueId, admission);
    await this.deliverBestEffort(placement.deviceId, issueId);
    await this.stopAndWait(latest);
    return this.append(
      latest.id,
      {
        name: input.name ?? autoNameOf({ templateId: input.templateId, nameBase }),
        title:
          input.goal !== undefined || input.title === undefined || input.title === null || isBlank(input.title)
            ? null
            : input.title,
        goal: input.goal ?? null,
        templateId: input.templateId ?? null,
        source: input.kind ?? 'manual',
        purpose: input.purpose,
        designSkills: input.purpose === 'design' ? (input.designSkills ?? issue.designSkills) : undefined,
        message: { kind: 'manual', text: input.prompt },
        selection: resolved.selection,
        placement,
        planMode,
        writesCode,
        claim: admission,
        actions: ['append'],
        activity: { kind: 'session_started', data: { trigger: 'start' } },
      },
      userId,
    );
  }

  // ---- the plan of an issue ----

  /** Refuses unless the version is there and still waits. */
  requirePendingPlan(address: VersionAddress): void {
    requireUnended(this.db, address.issueId);
    this.inFlight.requireFree({ kind: 'lifecycle', issueId: address.issueId });
    requirePendingVersion(this.db, address);
  }

  /** Reviewing a plan: the draft of the annotations is saved as the user writes, nothing goes to the Agent. */
  reviewPlan(address: VersionAddress, review: Review): IssueItemVersionView {
    this.requirePendingPlan(address);
    const { version } = requirePendingVersion(this.db, address);
    this.inFlight.requireFree({ kind: 'version', versionId: version.id });
    checkReview(review, 'draft');
    const saved = this.db.transaction((tx) =>
      updateVersion(tx, version.id, writtenOn(review), this.now().toISOString()),
    );
    this.publish([saved]);
    return versionView(this.db, version.id);
  }

  async deletePlan(issueId: string, itemId: string): Promise<IssueView> {
    return this.withIssueCommand(issueId, async () => {
      const events = this.db.transaction((tx) => {
        const { versionIds } = plannedRemoval(tx, issueId, itemId);
        if (versionIds.some((versionId) => this.inFlight.isHeld({ kind: 'version', versionId })))
          throw new AppError(409, 'plan_busy', '正在发回或执行其中一版，等它结束再删除');
        return removePlan(tx, issueId, itemId, this.now().toISOString());
      });
      this.publish(events);
      return this.options.issueView(this.db, issueId);
    });
  }

  async deletePlanVersion(address: VersionAddress): Promise<{ issue: IssueView; deleted: ItemRemoval }> {
    return this.withIssueCommand(address.issueId, async () => {
      const { events, deleted } = this.db.transaction((tx) => {
        const { version } = plannedVersionRemoval(tx, address);
        if (this.inFlight.isHeld({ kind: 'version', versionId: version.id }))
          throw new AppError(409, 'plan_busy', '正在发回或执行这一版，等它结束再删除');
        return removePlanVersion(tx, address, this.now().toISOString());
      });
      this.publish(events);
      return { issue: this.options.issueView(this.db, address.issueId), deleted };
    });
  }

  async deleteArtifacts(issueId: string, submissionId: string): Promise<{ issue: IssueView; deleted: ItemRemoval }> {
    return this.withIssueCommand(issueId, async () => {
      const { events, deleted } = this.db.transaction((tx) =>
        removeArtifactsSubmission(tx, issueId, submissionId, this.now().toISOString()),
      );
      this.publish(events);
      return { issue: this.options.issueView(this.db, issueId), deleted };
    });
  }

  /**
   * Carries out a version of the plan: a new session of the issue starts after the one that submitted it, with the
   * plan as its first message (the old executePlan). The session that submitted it ends: it need not be there or be
   * resumable (B-8, KI-155 ⑦), nor take input (a read-only one's plan is executed all the same).
   */
  async executePlan(address: VersionAddress, override: ExecutePlanInput, userId: string): Promise<ExecuteResult> {
    return this.withIssueCommand(address.issueId, () => this.executeSelected(address, override, userId));
  }

  private async executeSelected(
    address: VersionAddress,
    override: ExecutePlanInput,
    userId: string,
    admission?: Claim,
  ): Promise<ExecuteResult> {
    if (override.queue && override.acknowledgeMainBusy) throw invalidRequest('queue 和 acknowledgeMainBusy 不能同时带');
    if (!admission) this.requireNotQueued(address.issueId);
    const { version, request } = requirePendingVersion(this.db, address);
    return this.inFlight.run({ kind: 'version', versionId: version.id }, async () => {
      // The session that submitted the version, as the old sourceOf: a plan no process waits on may be executed
      // from a session whose process is gone, not from one whose process is on its way (requireReachable).
      const sourceOf = (submitted: typeof request): FactRow | null => {
        if (!submitted) return null;
        const session = requireOpen(this.db, submitted.sessionId);
        if (isUnattachedPlan(submitted.data) && session.status === 'starting')
          throw new AppError(409, 'session_starting', '会话正在恢复，请稍后再试');
        return session;
      };
      const source = sourceOf(request);
      const issue = runOf(this.db, address.issueId);
      const takenOver = requireMainIdle(this.db, issue.id, source);
      const planning = source ?? takenOver!;
      this.inFlight.requireFree({ kind: 'start', issueId: issue.id });
      const project = requireProject(this.db, issue.projectId);
      const deviceId = project.deviceId;
      if (planning.deviceId !== deviceId || (override.deviceId !== undefined && override.deviceId !== deviceId))
        throw new AppError(409, ISSUE_DEVICE_LOCKED.code, ISSUE_DEVICE_LOCKED.message);
      const switching =
        override.switchToWorktree === true && issue.workspace === 'main' && !this.options.worktrees.has(issue.id);
      const checkBusy = (): Place | null => {
        if (issue.workspace === 'worktree' || switching) return null;
        return this.placeCheck(issue.id, { deviceId, cwd: planning.cwd }, override, admission);
      };
      const queueExecution = (place: Place): ExecuteResult => {
        const { queue: _queue, ...input } = override;
        const view = this.queueUp(
          issue.id,
          place,
          { kind: 'execute', itemId: address.itemId, version: version.version, input },
          userId,
        );
        return { issue: view, startError: null, version: versionView(this.db, version.id) };
      };
      const queueAt = checkBusy();
      if (queueAt) return queueExecution(queueAt);
      const base = followUpSelection(this.db, userId, issue, 'execute');
      const agent = override.agent ?? base.agent;
      if (agent !== 'claude' && override.provider != null)
        throw new AppError(400, 'invalid_request', '只有 Claude 可以选择 Provider');
      assertClaudeAllowed(this.db, deviceId, agent);
      if (!this.gateway.isOnline(deviceId)) throw commandFailed(OFFLINE);
      const worktree = issue.workspace === 'worktree' ? this.options.worktrees.placement(issue.id) : null;
      if (worktree) this.options.worktrees.requireUsable(issue.id);
      let placement = worktree ?? { deviceId, cwd: planning.cwd, systemAppend: null };
      const chosen = executionSelection(base, override);
      const resolved = await resolveSelection(
        this.options.directory,
        deviceId,
        project.id,
        chosen,
        false,
        false,
        userId,
      );
      if (resolved.error) throw commandFailed(resolved.error);
      this.inFlight.requireFree({ kind: 'start', issueId: issue.id });
      let current = requirePendingVersion(this.db, address);
      if (runOf(this.db, issue.id).workspace !== issue.workspace && !switching)
        throw new AppError(409, 'issue_not_startable', '工作区已经改变，请重新执行');
      const queueLater = checkBusy();
      if (queueLater) return queueExecution(queueLater);
      this.claimEntry(issue.id, admission);
      let latestSource = sourceOf(current.request);
      let main = requireMainIdle(this.db, issue.id, latestSource);
      if (switching) {
        await this.inFlight.run({ kind: 'start', issueId: issue.id }, () =>
          this.switchSelected(issue.id, { acknowledgeDirty: true }, planning.id),
        );
        placement = this.options.worktrees.placement(issue.id)!;
        current = requirePendingVersion(this.db, address);
        latestSource = sourceOf(current.request);
        main = requireMainIdle(this.db, issue.id, latestSource);
      }
      if (main) await this.stopAndWait(main);
      return this.carryOut(
        latestSource ?? main!,
        latestSource,
        current.version,
        resolved.selection,
        placement,
        userId,
        admission,
      );
    });
  }

  /** previous: the session the execution comes after; source: the one that submitted the version, null once deleted. */
  private async carryOut(
    previous: SessionRow,
    source: SessionRow | null,
    version: IssueItemVersionRow,
    selection: AgentSelection,
    placement: Placement,
    userId: string,
    admission?: Claim,
  ): Promise<ExecuteResult> {
    assertClaudeAllowed(this.db, placement.deviceId, selection.agent);
    // Written down before the process is stopped: on the version, which the request reads answered by (plans.ts).
    const decide = (changes: Parameters<typeof updateVersion>[2]) =>
      this.publish(
        this.db.transaction((tx) => [
          updateVersion(tx, version.id, changes, this.now().toISOString()),
          ...this.requestPush(tx, version),
        ]),
      );
    decide({ decision: 'execute', decidedAt: this.now().toISOString() });
    try {
      const current = withFacts(this.db, requireSession(this.db, previous.id));
      if (isAlive(current) && current.readOnly === null) await this.stopAndWait(current);
      if (claudeIsBlocked(this.db, placement.deviceId, selection.agent))
        assertClaudeAllowed(this.db, placement.deviceId, selection.agent);
    } catch (error) {
      decide({ decision: null, decidedAt: null, executionSessionId: null });
      throw error;
    }
    await this.deliverBestEffort(placement.deviceId, previous.issueId);
    const quiet = this.ending.has(previous.issueId);
    const launch = this.db.transaction((tx) =>
      executeOnDevice(tx, this.deps, {
        previousId: previous.id,
        sourceId: source?.id ?? null,
        version,
        userId,
        timestamp: this.now().toISOString(),
        selection,
        placement,
        claim: admission,
        quiet,
      }),
    );
    const result = await this.finish(launch);
    return { ...result, version: versionView(this.db, version.id) };
  }

  /** The push of the request that brought the version, as it reads now. */
  private requestPush(tx: Tx, version: IssueItemVersionRow): WebEvent[] {
    if (version.sessionId === null || version.requestId === null) return [];
    return requestAndSessionUpdated(tx, version.sessionId, version.requestId);
  }

  // ---- the main branch: holding it, the queue for it ----

  attachQueue(round: () => void): void {
    this.queueRound = round;
  }

  private requireNotQueued(issueId: string): void {
    if (pendingOf(this.db, issueId)) throw new AppError(409, 'issue_queued', '已在排队，先取消排队或立即开始');
  }

  private placeCheck(
    issueId: string,
    place: Place,
    ask: { queue?: boolean; acknowledgeMainBusy?: boolean },
    admission?: Claim,
  ): Place | null {
    if (ask.acknowledgeMainBusy || admission?.bypass) return null;
    const project = requireProject(this.db, runOf(this.db, issueId).projectId);
    const blocking = admission ? holders(this.db, project, place, issueId) : blockers(this.db, project, place, issueId);
    if (!blocking.length) return null;
    if (ask.queue && !admission) return place;
    throw mainBranchBusy(blocking);
  }

  private queueUp(issueId: string, place: Place, payload: QueuePayload, userId: string, by?: ClientActor): IssueView {
    this.publish(
      this.db.transaction((tx) => queueIssue(tx, issueId, place, payload, userId, this.now().toISOString(), by)),
    );
    return this.options.issueView(this.db, issueId);
  }

  /** An agent at work (not waiting on a question or a plan), a Reporter at its report, or a follow-up asked for that has not started. */
  private unsettled(issueId: string, ignoreSessionId?: string): boolean {
    const all = sessionsNow(this.db, issueId);
    const waiting = waitingForSessions(this.db, all);
    const reporting = all.some((s) => s.reportStatus === 'reporting');
    const followUp = this.db
      .select()
      .from(sessionReports)
      .where(
        and(
          eq(sessionReports.issueId, issueId),
          eq(sessionReports.status, 'applied'),
          isNotNull(sessionReports.followUp),
          sql`${sessionReports.followUpAt} IS NULL`,
        ),
      )
      .get();
    return (
      reporting ||
      !!followUp ||
      all.some(
        (s) =>
          s.id !== ignoreSessionId &&
          isAlive(s) &&
          (s.backgroundTasks > 0 || (s.turnActive && !['question', 'plan'].includes(waiting.get(s.id) ?? ''))),
      )
    );
  }

  releaseMainBranch(issueId: string): Promise<IssueView> {
    return this.withIssueCommand(issueId, async () => {
      if (!holdOf(this.db, runOf(this.db, issueId)))
        throw new AppError(409, 'not_holding', '这个 Issue 没有占用主分支');
      if (this.unsettled(issueId))
        throw new AppError(409, 'main_release_busy', 'Agent 正在工作或 Reporter 正在整理，请等它停下来');
      this.publish(this.db.transaction((tx) => release(tx, issueId, 'user', this.now().toISOString())));
      return this.options.issueView(this.db, issueId);
    });
  }

  /**
   * 取消排队 (B-2): refused once an admission is past its preflight (claiming); an admission that comes after the cancel
   * finds no entry in its launch's transaction and makes nothing (launch.ts claimed).
   */
  cancelQueue(issueId: string): Promise<IssueView> {
    return this.withIssueCommand(issueId, async () => {
      if (this.isAdmitting(this.db, issueId)) throw notQueued();
      this.publish(this.db.transaction((tx) => cancelWaiting(tx, issueId, this.now().toISOString(), 'cancelled')));
      return this.options.issueView(this.db, issueId);
    });
  }

  runQueuedNow(issueId: string): Promise<StartResult> {
    return this.admitQueued(issueId, { bypass: true });
  }

  admitQueued(issueId: string, options: Admission): Promise<StartResult> {
    return this.withIssueCommand(issueId, async () => {
      const entry = this.db.transaction((tx) => pendingRequest(tx, issueId));
      if (!entry) throw notQueued();
      return this.admitEntry(entry, options);
    });
  }

  private async admitEntry(entry: PendingRequest, options: Admission): Promise<StartResult> {
    requireMainDevice(this.db, entry);
    const { issueId, payload, queuedId } = entry;
    const admission: Claim = { bypass: options.bypass, queuedId };
    try {
      switch (payload.kind) {
        case 'execute':
          return await this.executeSelected(
            { issueId, itemId: payload.itemId, version: String(payload.version) },
            payload.input,
            entry.userId,
            admission,
          );
        case 'start':
          return await this.inFlight.run({ kind: 'start', issueId }, () =>
            this.startSelectedIssue(issueId, entry.userId, {}, admission),
          );
        case 'session':
          return await this.inFlight.run({ kind: 'start', issueId }, () =>
            this.createSelected(issueId, payload.input, entry.userId, admission),
          );
        case 'merge': {
          const selection = payload.selection ?? this.options.prompts.merge(entry.userId, issueId).selection;
          const input = {
            agent: selection.agent,
            model: selection.model,
            effort: selection.effort,
            provider:
              selection.provider === 'api'
                ? ('api' as const)
                : selection.provider === 'subscription'
                  ? ('subscription' as const)
                  : null,
            ...(payload.prompt !== undefined && { prompt: payload.prompt }),
          };
          return await this.inFlight.run({ kind: 'start', issueId }, () =>
            this.mergeSelected(issueId, input, entry.userId, admission),
          );
        }
        default:
          throw new Error('Unknown queue request');
      }
    } finally {
      if (this.claiming.get(issueId) === admission) this.claiming.delete(issueId);
    }
  }

  /** Passed to the synchronous close command. After launch commits, the in-memory claim no longer blocks it. */
  readonly isAdmitting = (tx: Tx, issueId: string): boolean => {
    const claim = this.claiming.get(issueId);
    return !!claim && stillPending(tx, issueId, claim.queuedId);
  };

  private claimEntry(issueId: string, admission: Claim | undefined): void {
    if (!admission) return;
    if (!stillPending(this.db, issueId, admission.queuedId)) throw notQueued();
    this.claiming.set(issueId, admission);
  }

  /**
   * The queue pump admits the head of a queue. kept: it stays for the next try. failed: it is out of the queue with
   * why, the issue back as it was, with attention queue_failed: refused on the way, before its session was made. Once
   * made, the session's start failing is the session's (start_failed), as the old module's admitHead has it.
   */
  async admitHead(issueId: string): Promise<'admitted' | 'kept' | 'failed'> {
    if (
      this.closed ||
      this.issueCommands.has(issueId) ||
      this.inFlight.isHeld({ kind: 'start', issueId }) ||
      this.inFlight.isHeld({ kind: 'lifecycle', issueId })
    )
      return 'kept';
    let failure: QueueFailure;
    const entry = this.db.transaction((tx) => pendingRequest(tx, issueId));
    if (!entry) return 'admitted';
    try {
      const result = await this.withIssueCommand(issueId, () => this.admitEntry(entry, { bypass: false }));
      // Out of the queue: its session was made, or the user took it out meanwhile. A start that fails then is the
      // session's, as any start's (the issue's error, retried by the user), as the old module has it (审阅组 6 B6).
      if (!stillPending(this.db, issueId, entry.queuedId)) return 'admitted';
      if (!result.startError || TEMPORARY.has(result.startError.code)) return 'kept';
      failure = {
        code: result.startError.code,
        message: result.startError.message,
        ...(result.startError.detail ? { detail: result.startError.detail } : {}),
      };
    } catch (error) {
      if (!stillPending(this.db, issueId, entry.queuedId)) return 'admitted';
      if (!(error instanceof AppError)) {
        this.logger.warn('a queued issue could not be admitted', { issueId, error: String(error) });
        failure = { code: 'internal_error', message: String(error) };
      } else if (TEMPORARY.has(error.code)) return 'kept';
      else failure = { code: error.code, message: error.message, ...(error.detail ? { detail: error.detail } : {}) };
    }
    this.failAdmission(entry, failure);
    return 'failed';
  }

  /** The entry failed to be admitted: it stays to say why, out of the queue, and the issue is back as it was before it queued. */
  private failAdmission(entry: PendingRequest, failure: QueueFailure): void {
    this.publish(
      this.db.transaction((tx) => {
        const timestamp = this.now().toISOString();
        if (!stillPending(tx, entry.issueId, entry.queuedId)) return [];
        const activity = markFailed(tx, entry.issueId, failure, timestamp);
        return [
          ...activity.webEvents,
          ...restoreAfterQueue(tx, entry, timestamp, { activityId: activity.id, message: failure.message }),
        ];
      }),
    );
  }

  switchToWorktree(issueId: string, input: SwitchToWorktreeInput): Promise<IssueView> {
    return this.withIssueCommand(issueId, () =>
      this.inFlight.run({ kind: 'start', issueId }, () => this.switchSelected(issueId, input)),
    );
  }

  private async switchSelected(
    issueId: string,
    input: SwitchToWorktreeInput,
    ignoreSessionId?: string,
  ): Promise<IssueView> {
    const check = () => {
      const issue = runOf(this.db, issueId);
      if (issue.status === 'draft') throw new AppError(409, 'issue_not_editable', '草稿请在表单里修改工作区');
      if (isEnded(issue)) throw new AppError(409, 'issue_ended', 'Issue 已结束');
      if (this.options.worktrees.has(issueId)) return issue;
      this.requireNotQueued(issueId);
      if (issue.workspace !== 'main') throw new AppError(409, 'issue_not_editable', '这个 Issue 不能切换工作区');
      const project = requireProject(this.db, issue.projectId);
      const main = findSessionOfIssue(this.db, issueId);
      if (main) requireMainDevice(this.db, main);
      if (this.unsettled(issueId, ignoreSessionId))
        throw new AppError(409, 'worktree_busy', 'Agent 正在工作或 Reporter 正在整理，请等它停下来');
      if (!this.gateway.isOnline(project.deviceId)) throw commandFailed(OFFLINE);
      return issue;
    };
    let issue = check();
    if (this.options.worktrees.has(issueId)) return this.options.issueView(this.db, issueId);
    const project = requireProject(this.db, issue.projectId);
    if (!input.acknowledgeDirty) {
      const status = await this.gateway.sendCommand(project.deviceId, 'repo.status', { path: project.path });
      if (!status.ok) throw commandFailed(status.error);
      if (status.payload.dirty > 0)
        throw new AppError(409, 'master_dirty', '项目目录里有未提交的改动，这些改动不会带到 worktree 里');
    }
    issue = check();
    await this.options.worktrees.switchToWorktree(issue, project);
    return this.options.issueView(this.db, issueId);
  }

  fastForwardWorktree(issueId: string): Promise<IssueView> {
    return this.withIssueCommand(issueId, () =>
      this.inFlight.run({ kind: 'start', issueId }, async () => {
        if (this.unsettled(issueId))
          throw new AppError(409, 'worktree_busy', 'Agent 正在工作或 Reporter 正在整理，请等它停下来再快进');
        return this.options.worktrees.fastForward(issueId);
      }),
    );
  }

  private placeAfter(issueId: string, previous: SessionRow): Placement {
    return (
      this.options.worktrees.placement(issueId) ?? {
        deviceId: previous.deviceId,
        cwd: previous.cwd,
        systemAppend: previous.systemAppend,
      }
    );
  }

  // ---- merging and rebasing a worktree issue ----

  mergeIssue(issueId: string, input: MergeIssueInput, userId: string): Promise<StartResult> {
    return this.withIssueCommand(issueId, () =>
      this.inFlight.run({ kind: 'start', issueId }, () => this.mergeSelected(issueId, input, userId)),
    );
  }

  private async mergeSelected(
    issueId: string,
    input: MergeIssueInput,
    userId: string,
    admission?: Claim,
  ): Promise<StartResult> {
    if (input.queue && input.acknowledgeMainBusy) throw invalidRequest('queue 和 acknowledgeMainBusy 不能同时带');
    if (!admission) this.requireNotQueued(issueId);
    const issue = runOf(this.db, issueId);
    const placement = this.options.worktrees.placement(issueId);
    if (!placement) throw noWorktree();
    const current = mainNow(this.db, issueId);
    if (!current) throw new AppError(409, 'issue_not_mergeable', 'Issue 还没有启动过，没有可以合并的工作');
    this.options.worktrees.requireUsable(issueId);
    if (!this.gateway.isOnline(placement.deviceId)) throw commandFailed(OFFLINE);
    requireIdle(current, input.interrupt, '合并');
    const place = projectPlace(requireProject(this.db, issue.projectId));
    const queueMerge = () => {
      const selection = {
        agent: issueAgent(input.agent),
        model: input.model,
        effort: input.effort ?? null,
        provider: input.provider,
      };
      const payload = {
        kind: 'merge' as const,
        selection,
        auto: false,
        ...(input.prompt !== undefined && { prompt: input.prompt }),
      };
      return { issue: this.queueUp(issueId, place, payload, userId), startError: null };
    };
    if (this.placeCheck(issueId, place, input, admission)) return queueMerge();
    const chosen = { agent: input.agent, model: input.model, effort: input.effort ?? null, provider: input.provider };
    assertClaudeAllowed(this.db, placement.deviceId, chosen.agent);
    const resolved = await resolveSelection(
      this.options.directory,
      placement.deviceId,
      issue.projectId,
      chosen,
      false,
      false,
      userId,
    );
    if (resolved.error) throw commandFailed(resolved.error);
    const latest = mainNow(this.db, issueId)!;
    if (latest.id !== current.id) throw new AppError(409, 'issue_not_startable', 'Issue 已经换了会话，请重新合并');
    requireIdle(latest, input.interrupt, '合并');
    if (this.placeCheck(issueId, place, input, admission)) return queueMerge();
    this.claimEntry(issueId, admission);
    const { target } = this.options.prompts.merge(userId, issueId);
    const message = {
      ...mergeInput(this.db, userId, issueId),
      ...(input.prompt !== undefined && { edit: input.prompt }),
    };
    await this.deliverBestEffort(placement.deviceId, issueId);
    await this.stopAndWait(latest);
    return this.append(
      latest.id,
      {
        name: 'merge',
        title: `合并 ${this.options.issueView(this.db, issueId).run.worktree!.branch} 到 ${target}`,
        source: 'merge',
        message,
        selection: resolved.selection,
        placement,
        planMode: false,
        writesCode: true,
        claim: admission,
        actions: ['merge'],
        activity: { kind: 'session_started', data: { trigger: 'start' } },
      },
      userId,
    );
  }

  rebaseIssue(issueId: string, input: RebaseIssueInput, userId: string): Promise<StartResult> {
    return this.withIssueCommand(issueId, () =>
      this.inFlight.run({ kind: 'start', issueId }, () => this.rebaseSelected(issueId, input, userId)),
    );
  }

  private async rebaseSelected(issueId: string, input: RebaseIssueInput, userId: string): Promise<StartResult> {
    this.requireNotQueued(issueId);
    const issue = runOf(this.db, issueId);
    const placement = this.options.worktrees.placement(issueId);
    if (!placement) throw noWorktree();
    const current = mainNow(this.db, issueId);
    if (!current) throw new AppError(409, 'issue_not_startable', 'Issue 还没启动过，不能 rebase');
    this.options.worktrees.requireUsable(issueId);
    if (!this.gateway.isOnline(placement.deviceId)) throw commandFailed(OFFLINE);
    requireIdle(current, input.interrupt, '开始 rebase');
    const chosen = { agent: input.agent, model: input.model, effort: input.effort ?? null, provider: input.provider };
    assertClaudeAllowed(this.db, placement.deviceId, chosen.agent);
    const resolved = await resolveSelection(
      this.options.directory,
      placement.deviceId,
      issue.projectId,
      chosen,
      false,
      false,
      userId,
    );
    if (resolved.error) throw commandFailed(resolved.error);
    const latest = mainNow(this.db, issueId)!;
    if (latest.id !== current.id) throw new AppError(409, 'issue_not_startable', 'Issue 已经换了会话，请重新 rebase');
    requireIdle(latest, input.interrupt, '开始 rebase');
    const { target } = this.options.prompts.rebase(userId, issueId);
    const message = {
      ...rebaseInput(this.db, userId, issueId),
      ...(input.prompt !== undefined && { edit: input.prompt }),
    };
    await this.deliverBestEffort(placement.deviceId, issueId);
    await this.stopAndWait(latest);
    return this.append(
      latest.id,
      {
        name: 'rebase',
        title: `Rebase ${this.options.issueView(this.db, issueId).run.worktree!.branch} 到 ${target}`,
        source: 'rebase',
        message,
        selection: resolved.selection,
        placement,
        planMode: false,
        writesCode: true,
        actions: ['append'],
        activity: { kind: 'session_started', data: { trigger: 'start' } },
      },
      userId,
    );
  }

  // ---- ending, reopening, deleting ----

  /**
   * Accepts or cancels an issue (the old endIssue). Its sessions are stopped on the device, each waited for
   * STOP_WAIT_MS at most: one that did not end leaves the issue as it is, with a temporary error.
   */
  async endIssue(
    issueId: string,
    outcome: 'done' | 'cancelled',
    userId: string,
    {
      interrupt = false,
      acknowledgeUnmerged = false,
      via,
      comment,
    }: { interrupt?: boolean; acknowledgeUnmerged?: boolean; via?: 'merge'; comment?: string } = {},
  ): Promise<IssueView> {
    return this.inFlight.run({ kind: 'lifecycle', issueId }, async () => {
      if (comment !== undefined) checkComment(comment);
      requireLiveIssue(this.db, issueId);
      this.inFlight.requireFree({ kind: 'start', issueId });
      if (this.issueCommands.has(issueId))
        throw new AppError(409, 'issue_lifecycle_busy', 'Issue 有命令正在提交，请稍后');
      const issue = runOf(this.db, issueId);
      if (issue.status === 'done' || issue.status === 'cancelled')
        throw new AppError(409, 'issue_not_endable', 'Issue 已结束，请先重新打开');
      const direct = issue.status !== 'pending_acceptance' || issue.toMergeAt !== null;
      const api = this.options.sessions;
      if (issue.status === 'draft') {
        this.publish(
          this.db.transaction((tx) =>
            finishIssueEnd(tx, api, issueId, outcome, this.now().toISOString(), { direct, comment }),
          ),
        );
        return this.options.issueView(this.db, issueId);
      }
      let alive = this.stoppable(issueId, interrupt);
      const worktree = this.options.worktrees.has(issueId);
      let enteringMerge = false;
      if (worktree && !acknowledgeUnmerged) {
        if (outcome === 'done' && issue.toMergeAt === null)
          enteringMerge = (await this.options.worktrees.unmergedWork(issueId)) !== null;
        else await this.options.worktrees.checkUnmerged(issueId);
        alive = this.stoppable(issueId, interrupt);
      }
      for (const session of sessionsOfIssue(this.db, issueId)) this.options.reporter.cancel(session.id);
      this.ending.add(issueId);
      try {
        for (const session of alive) await this.stopAndWait(session);
        const events = this.db.transaction((tx) => {
          const timestamp = this.now().toISOString();
          if (!enteringMerge) return finishIssueEnd(tx, api, issueId, outcome, timestamp, { via, direct, comment });
          const auto = runOf(tx, issueId).autoMerge;
          const entered = enterToMerge(tx, api, issueId, timestamp, !auto, direct);
          if (!auto) return entered;
          const place = projectPlace(requireProject(tx, runOf(tx, issueId).projectId));
          return [
            ...entered,
            ...queueIssue(tx, issueId, place, { kind: 'merge', selection: null, auto: true }, userId, timestamp),
          ];
        });
        this.publish(events);
        if (enteringMerge) {
          await this.configuredOnDevice(issueId);
          return this.options.issueView(this.db, issueId);
        }
        const main = findSessionOfIssue(this.db, issueId);
        const looked = main ? this.options.reporter.reread(main.id) : Promise.resolve();
        if (worktree) void looked.then(() => this.options.worktrees.queueRecycle(issueId));
        return this.options.issueView(this.db, issueId);
      } finally {
        this.ending.delete(issueId);
      }
    });
  }

  /**
   * Entering To Merge ended the waits on the device by command (enterToMerge, 决定 26(B)): the answer waits until its
   * sessions show no request waiting and no usage wait, or the device refused, as the old module's transaction had
   * them ended; the command time limit at most, the commands go on after it. A plan stays waiting there: not waited for.
   */
  private async configuredOnDevice(issueId: string): Promise<void> {
    const api = this.options.sessions;
    for (const session of sessionsOfIssue(this.db, issueId)) {
      if (!onDevice(this.db, session.id)) continue;
      await settleWithin(
        api,
        session.id,
        () => {
          if (api.lastCommand(session.id, 'configure', this.db)?.state === 'failed') return true;
          // What the withdraw ends: not a plan, which the device keeps waiting for the user's review (S4).
          const waits =
            hasPendingRequest(this.db, session.id, { plans: false }) || factsOf(this.db, session).usageLimit !== null;
          return waits ? undefined : true;
        },
        { timeoutMs: this.options.commandTimeoutMs, ...(this.options.timers ? { timers: this.options.timers } : {}) },
      );
    }
  }

  /** The coding sessions of the issue whose processes are there, the main session first; refused as the old module refuses. */
  private stoppable(issueId: string, interrupt: boolean): FactRow[] {
    const alive = sessionsNow(this.db, issueId)
      .filter((session) => session.role === 'coding' && isAlive(session) && session.readOnly === null)
      .reverse();
    this.requireStoppable(alive, interrupt);
    return alive;
  }

  /**
   * A compaction is work too: on the old way it was a turn once its receipt came; the device reads it as compacting
   * as it takes the command (I35), with no turn of its own.
   */
  private requireStoppable(alive: FactRow[], interrupt: boolean): void {
    const working = (session: FactRow) =>
      session.turnActive || session.backgroundTasks > 0 || session.compaction !== null;
    if (!interrupt && alive.some(working))
      throw new AppError(409, 'issue_busy', 'Agent 正在工作，确认后会先打断再结束会话');
    if (alive.some((session) => isAlive(session) && !this.gateway.isOnline(session.deviceId)))
      throw commandFailed(OFFLINE);
  }

  async reopenIssue(issueId: string): Promise<IssueView> {
    return this.inFlight.run({ kind: 'lifecycle', issueId }, async () => {
      requireLiveIssue(this.db, issueId);
      this.inFlight.requireFree({ kind: 'start', issueId });
      const reopenRun = isEnded(runOf(this.db, issueId));
      const events = this.db.transaction((tx) =>
        reopenIssue(tx, this.options.sessions, issueId, this.now().toISOString(), this.options.backgroundTimeoutMs),
      );
      this.publish(events);
      if (reopenRun && this.options.worktrees.has(issueId)) void this.options.worktrees.queueReopened(issueId);
      return this.options.issueView(this.db, issueId);
    });
  }

  /**
   * The Project is deleted, in the caller's transaction (project-leave.ts). settle is for after the commit: the
   * Reporters are called off, and until the sessions have ended their events add history only.
   */
  leaveProject(tx: Tx, projectId: string, timestamp: string): { events: WebEvent[]; settle: () => void } {
    const { events, stopped, sessionIds } = leaveProject(tx, this.options.sessions, projectId, timestamp);
    const settle = () => {
      for (const id of sessionIds) this.options.reporter.cancel(id);
      for (const { id, issueId } of stopped) void this.untilEnded(id, issueId);
    };
    return { events, settle };
  }

  private async untilEnded(sessionId: string, issueId: string): Promise<void> {
    this.ending.add(issueId);
    await this.sessionEnds(sessionId).finally(() => this.ending.delete(issueId));
  }

  /** The Project is back, in the caller's transaction. */
  returnToProject(tx: Tx, projectId: string): void {
    returnToProject(tx, this.options.sessions, projectId, this.options.backgroundTimeoutMs);
  }

  /** Stops one session from the host's command line (pnpm session:stop): as the old stopSession. */
  async stopSession(sessionId: string): Promise<{ sessionId: string }> {
    const original = requireUserSession(this.db, sessionId);
    return this.inFlight.run({ kind: 'lifecycle', issueId: original.issueId }, async () => {
      this.inFlight.requireFree({ kind: 'start', issueId: original.issueId });
      if (this.issueCommands.has(original.issueId))
        throw new AppError(409, 'issue_lifecycle_busy', 'Issue 有命令正在提交');
      const session = withFacts(this.db, requireUserSession(this.db, sessionId));
      this.requireStoppable([session], false);
      if (session.status === 'starting' || session.interruptPending || session.autoResume || session.usageLimit)
        throw new AppError(409, 'session_starting', '会话正在启动或等待恢复');
      this.ending.add(session.issueId);
      try {
        await this.stopAndWait(session);
        return { sessionId };
      } finally {
        this.ending.delete(session.issueId);
      }
    });
  }

  async deleteSession(_userId: string, sessionId: string): Promise<IssueView> {
    const session = this.removalSession(sessionId);
    return this.deleteSelectedSessions(session.issueId, sessionId);
  }

  async deleteAllSessions(_userId: string, issueId: string): Promise<IssueView> {
    return this.deleteSelectedSessions(issueId);
  }

  private removalSession(sessionId: string): SessionRow {
    if (!this.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get())
      throw new AppError(404, 'session_not_found', '这条会话不存在或已被删除');
    return requireUserSession(this.db, sessionId);
  }

  private checkedRemoval(tx: Tx, issueId: string, sessionId?: string): RemovalScope {
    requireUnended(tx, issueId);
    if (sessionId) {
      requireUserSession(tx, sessionId);
      if (findSessionOfIssue(tx, issueId)?.id !== sessionId)
        throw new AppError(409, 'session_not_main', '先删除后面的会话');
    }
    const scope = removalScope(tx, issueId, sessionId ? [sessionId] : undefined);
    for (const session of scope.selected) {
      if (session.role !== 'coding') continue;
      const blocker = removalBlocker(withFacts(tx, session));
      if (blocker) throw blocker;
    }
    return scope;
  }

  /**
   * Deletes sessions (spec 6BC「删除会话」): each process there is stopped and waited for first, not when its device is
   * offline (the proxy's forget goes when it is back); then the business rows go and the proxy forgets them, in one
   * transaction.
   */
  private async deleteSelectedSessions(issueId: string, sessionId?: string): Promise<IssueView> {
    return this.inFlight.run({ kind: 'lifecycle', issueId }, async () => {
      this.inFlight.requireFree({ kind: 'start', issueId });
      if (this.issueCommands.has(issueId))
        throw new AppError(409, 'issue_lifecycle_busy', 'Issue 有命令正在提交，请稍后');
      const scope = this.checkedRemoval(this.db, issueId, sessionId);
      if (!scope.ids.length) return this.options.issueView(this.db, issueId);
      const mainId = findSessionOfIssue(this.db, issueId)?.id;
      for (const session of sessionsOfIssue(this.db, issueId)) this.options.reporter.cancel(session.id);
      this.ending.add(issueId);
      try {
        for (const row of scope.selected) {
          const session = withFacts(this.db, row);
          if (!isAlive(session) || session.readOnly !== null || !this.gateway.isOnline(session.deviceId)) continue;
          await this.stopAndWait(session, '会话尚未停止，请稍后再删除');
        }
        const result = this.db.transaction((tx) => {
          const current = this.checkedRemoval(tx, issueId, sessionId);
          if (
            findSessionOfIssue(tx, issueId)?.id !== mainId ||
            current.ids.length !== scope.ids.length ||
            current.ids.some((id) => !scope.ids.includes(id))
          )
            throw new AppError(409, 'issue_lifecycle_busy', '会话状态已变化，请重试');
          const events = removeOnDevice(
            tx,
            this.options.sessions,
            runOf(tx, issueId),
            current,
            this.now().toISOString(),
          );
          // The session before it is the main one again: its policy comes back (审阅组 6 B8, spec 问题 2「policy」).
          const main = findSessionOfIssue(tx, issueId);
          if (main && main.id !== mainId)
            configurePolicy(tx, this.options.sessions, main, activePolicy(this.options.backgroundTimeoutMs));
          return { events, issue: this.options.issueView(tx, issueId) };
        });
        this.publish([{ type: 'session.deleted', issueId, sessionIds: scope.ids }, ...result.events]);
        for (const id of scope.ids) {
          this.followUpStarts.delete(id);
          this.followUpAgain.delete(id);
          this.options.reporter.cancel(id);
        }
        return result.issue;
      } catch (error) {
        if (error instanceof AppError) throw error;
        this.logger.error('session removal failed', { issueId, sessionIds: scope.ids, error: String(error) });
        throw new AppError(500, 'session_removal_failed', '没有删除会话，请重试');
      } finally {
        this.ending.delete(issueId);
      }
    });
  }

  // ---- merges to settle and follow-ups, after a report ----

  /**
   * The merge session's report said it merged: git says whether it did (the old settleMerge). Not while its device is
   * away: git's last look would be old (B-6); onReady settles it once the device is back.
   */
  async settleMerge(sessionId: string, reportId: string): Promise<void> {
    if (this.settlingMerges.has(reportId)) return;
    this.settlingMerges.add(reportId);
    let issueId: string | undefined;
    try {
      const report = this.mergeToSettle(this.db, sessionId, reportId);
      if (!report) return;
      issueId = report.issueId;
      if (!this.gateway.isOnline(requireSession(this.db, sessionId).deviceId)) return;
      const observation = await this.options.worktrees.observeNow(issueId);
      const result = this.db.transaction((tx) => {
        const fresh = this.mergeToSettle(tx, sessionId, reportId);
        if (!fresh) return null;
        const outcome = mergeOutcome(fresh.verdict, observation, fresh.createdAt);
        if ('attention' in outcome) return { end: false, events: this.keepMerge(tx, fresh, outcome.attention) };
        tx.update(sessionReports)
          .set({ outcome: { merge: 'done' } })
          .where(eq(sessionReports.id, reportId))
          .run();
        return { end: true, events: [] as WebEvent[] };
      });
      if (!result) return;
      this.publish(result.events);
      if (result.end)
        await this.endIssue(issueId, 'done', ownerUserId(this.db), { acknowledgeUnmerged: true, via: 'merge' });
    } catch (error) {
      // The server stopped while git was being looked at: the next start settles it (recoverAfterRestart, onReady).
      if (this.closed) return;
      this.logger.error('could not settle merge', { sessionId, reportId, error: String(error) });
      if (issueId)
        this.publish(
          this.db.transaction((tx) => {
            const report = this.mergeToSettle(tx, sessionId, reportId);
            return report ? this.keepMerge(tx, report, 'merge_incomplete') : [];
          }),
        );
    } finally {
      this.settlingMerges.delete(reportId);
    }
  }

  private mergeToSettle(tx: Tx, sessionId: string, reportId: string) {
    const report = tx.select().from(sessionReports).where(eq(sessionReports.id, reportId)).get();
    if (
      !report ||
      report.sessionId !== sessionId ||
      report.status !== 'applied' ||
      !['pending', 'done'].includes(report.outcome?.merge ?? '')
    )
      return null;
    const session = withFacts(tx, requireSession(tx, sessionId));
    const issue = runOf(tx, report.issueId);
    const latest = tx
      .select({ id: sessionReports.id })
      .from(sessionReports)
      .where(and(eq(sessionReports.sessionId, sessionId), eq(sessionReports.status, 'applied')))
      .orderBy(desc(sessionReports.id))
      .get();
    const stoppedAfterDecision =
      report.outcome?.merge === 'done' &&
      session.status === 'ended' &&
      session.endReason === 'stopped' &&
      !session.turnActive &&
      !session.backgroundTasks &&
      !session.interruptPending &&
      !hasNewInput(tx, session) &&
      !waitingForSessions(tx, [session]).get(sessionId);
    if (
      latest?.id !== reportId ||
      session.source !== 'merge' ||
      isSuperseded(tx, session) ||
      !issue.toMergeAt ||
      isEnded(issue) ||
      session.reportStatus !== 'reported' ||
      session.reportTurn !== report.turn ||
      session.turnCount !== report.turn ||
      !(this.idleForFollowUp(tx, sessionId) || stoppedAfterDecision)
    )
      return null;
    return report;
  }

  private keepMerge(
    tx: Tx,
    report: NonNullable<ReturnType<IssueSessionService['mergeToSettle']>>,
    attention: 'merge_incomplete' | 'merge_verification_failed' | 'merge_needs_user',
  ): WebEvent[] {
    const timestamp = this.now().toISOString();
    setRunStatus(tx, report.issueId, { status: 'pending_merge', errorText: null }, timestamp, 'defer');
    const activityId =
      (reportSubmitted(tx, report.id, 'verification')
        ? latestActivity(tx, report.sessionId, 'verification_submitted')
        : null
      )?.id ?? latestActivity(tx, report.sessionId, 'agent_reply')?.id;
    tx.update(sessionReports)
      .set({ outcome: { merge: 'kept', attention } })
      .where(eq(sessionReports.id, report.id))
      .run();
    const events = raiseAttention(tx, report.issueId, attention, { activityId, reportId: report.id }, timestamp);
    return [...events, ...issueChanged(tx, report.issueId, timestamp, 'refreshed')];
  }

  /** Its turn ended normally, no background task runs, and nothing it asked waits for the user; on its facts. */
  private idleForFollowUp(tx: Tx, sessionId: string): boolean {
    const session = withFacts(tx, requireSession(tx, sessionId));
    return (
      (session.status === 'running' || (session.status === 'interrupted' && session.autoResume === 'idle')) &&
      !session.turnActive &&
      session.backgroundTasks === 0 &&
      !session.interruptPending &&
      !hasNewInput(tx, session) &&
      (waitingForSessions(tx, [session]).get(session.id) ?? null) === null
    );
  }

  /**
   * Starts the verification or review the main session's report asked for (the old startFollowUp). Not while the
   * session's device is away: the stop it takes over with could not go, and the follow-up would be lost (B-3,
   * KI-155 ①); onReady starts it once the device is back. A preflight that refuses it opens the session all the same:
   * its start fails on the device and says why (the old module wrote the failed session without a start).
   */
  async startFollowUp(sessionId: string, kind: 'review' | 'verification', reportId: string): Promise<void> {
    if (this.closed) return;
    // One under way: asked again (Claude clear, the device back) while it was deciding to wait, it looks once more after.
    if (this.followUpStarts.has(sessionId)) {
      this.followUpAgain.add(sessionId);
      return;
    }
    const session = requireSession(this.db, sessionId);
    if (!this.gateway.isOnline(session.deviceId)) return;
    const { issueId } = session;
    this.followUpStarts.add(sessionId);
    try {
      await this.withIssueCommand(issueId, () =>
        this.inFlight.run({ kind: 'start', issueId }, () => this.followUpSelected(issueId, sessionId, kind, reportId)),
      );
    } catch (error) {
      this.logger.warn('the verification did not start', { issueId, sessionId, error: String(error) });
      // Its device went away meanwhile: it is started once that is back.
      if (!this.gateway.isOnline(session.deviceId)) return;
      this.finishFollowUp(sessionId, reportId, 'turn_end');
    } finally {
      this.followUpStarts.delete(sessionId);
    }
    if (this.followUpAgain.delete(sessionId)) await this.startFollowUp(sessionId, kind, reportId);
  }

  private finishFollowUp(sessionId: string, reportId: string, reason: 'turn_end' | 'development_done'): void {
    this.publish(
      this.db.transaction((tx) => {
        const report = tx.select().from(sessionReports).where(eq(sessionReports.id, reportId)).get();
        if (!report || report.followUpAt !== null) return [];
        const session = withFacts(tx, requireSession(tx, sessionId));
        const timestamp = this.now().toISOString();
        tx.update(sessionReports).set({ followUpAt: timestamp }).where(eq(sessionReports.id, reportId)).run();
        if (
          isSuperseded(tx, session) ||
          isEnded(runOf(tx, session.issueId)) ||
          session.turnActive ||
          session.backgroundTasks ||
          session.interruptPending ||
          hasNewInput(tx, session) ||
          session.turnCount !== report.turn
        )
          return [];
        return raiseAttention(
          tx,
          session.issueId,
          reason,
          { activityId: latestActivity(tx, sessionId, 'agent_reply')?.id, reportId },
          timestamp,
        );
      }),
    );
  }

  private async followUpSelected(
    issueId: string,
    sessionId: string,
    expectedKind: 'review' | 'verification',
    reportId: string,
  ): Promise<void> {
    const report = this.db.select().from(sessionReports).where(eq(sessionReports.id, reportId)).get();
    if (
      !report ||
      report.sessionId !== sessionId ||
      report.status !== 'applied' ||
      report.followUp !== expectedKind ||
      report.followUpAt !== null
    )
      return;
    const asked = () => {
      const current = this.db.select().from(sessionReports).where(eq(sessionReports.id, reportId)).get();
      return (
        current?.status === 'applied' &&
        current.followUpAt === null &&
        !isEnded(runOf(this.db, issueId)) &&
        findSessionOfIssue(this.db, issueId)?.id === sessionId &&
        this.idleForFollowUp(this.db, sessionId) &&
        factsOf(this.db, requireSession(this.db, sessionId)).turnCount === report.turn
      );
    };
    if (!asked()) return this.finishFollowUp(sessionId, reportId, 'turn_end');
    const requester = withFacts(this.db, requireSession(this.db, sessionId));
    const issue = runOf(this.db, issueId);
    if (requester.deviceId !== requireProject(this.db, issue.projectId).deviceId)
      return this.finishFollowUp(sessionId, reportId, 'turn_end');
    const placement = this.placeAfter(issueId, requester);
    const decision = (current: IssueRow) =>
      decide(
        { ...report, reviewReport: reportSubmitted(this.db, report.id, 'review') },
        {
          source: requester.source,
          autoReview: current.autoReview,
          verificationMode: current.verificationMode,
          round: roundOf(this.db, requester),
        },
      );
    const outcome = decision(issue);
    if (!('followUp' in outcome)) return this.finishFollowUp(sessionId, reportId, 'development_done');
    const kind = outcome.followUp;
    const userId = ownerUserId(this.db);
    const chosen = followUpSelection(this.db, userId, issue, kind);
    // Claude paused: the launch would be refused after the session it takes over from was stopped, and the follow-up
    // lost with it (审阅组 6 B9). It waits for Claude to be clear instead (onClaudeClear), nothing stopped, nothing marked.
    if (claudeIsBlocked(this.db, placement.deviceId, chosen.agent)) return;
    let resolvedSelection: AgentSelection | undefined;
    try {
      const resolved = await resolveSelection(
        this.options.directory,
        placement.deviceId,
        issue.projectId,
        chosen,
        false,
        false,
        userId,
      );
      if (resolved.error)
        this.logger.warn('a follow-up opened with its preflight refused', { issueId, error: resolved.error.code });
      else resolvedSelection = resolved.selection;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      this.logger.warn('a follow-up opened with its preflight refused', { issueId, error: error.code });
    }
    const selection =
      resolvedSelection ?? lastKnownSelection(this.options.directory, placement.deviceId, userId, chosen);
    if (!asked()) return this.finishFollowUp(sessionId, reportId, 'turn_end');
    const current = runOf(this.db, issueId);
    if (
      !('followUp' in decision(current)) ||
      (decision(current) as { followUp?: string }).followUp !== kind ||
      JSON.stringify(followUpSelection(this.db, userId, current, kind)) !== JSON.stringify(chosen)
    )
      return this.followUpSelected(issueId, sessionId, expectedKind, reportId);
    // Paused during the preflight: the same.
    if (claudeIsBlocked(this.db, placement.deviceId, selection.agent)) return;
    await this.stopAndWait(withFacts(this.db, requireSession(this.db, sessionId)));
    // The follow-up may be pointed at the issue's attachments too (the old launch() of a coding session).
    await this.deliverBestEffort(placement.deviceId, issueId);
    const cli = this.options.agentAccess.cliPath;
    const quiet = this.ending.has(issueId);
    const launch = this.db.transaction((tx) => {
      const previous = withFacts(tx, requireSession(tx, sessionId));
      tx.update(sessionReports)
        .set({ followUpAt: this.now().toISOString() })
        .where(eq(sessionReports.id, reportId))
        .run();
      return appendOnDevice(
        tx,
        this.deps,
        previous,
        {
          name: { type: kind, base: NAME_BASES[kind] },
          title: kind === 'review' ? 'Code Review' : VERIFICATION_SESSION_TITLE,
          source: kind,
          message:
            kind === 'review'
              ? reviewInput(tx, userId, previous.issueId, previous, cli)
              : verificationInput(tx, userId, previous.issueId, previous, cli),
          selection,
          placement,
          planMode: false,
          writesCode: kind === 'verification',
          // Paused once the session it takes over from is stopped: it opens, and starts once Claude is clear (B1).
          whilePaused: true,
          actions: ['append'],
          activity: { kind: 'session_started', data: { trigger: 'start' } },
        },
        userId,
        this.now().toISOString(),
        quiet,
      );
    });
    await this.finish(launch);
  }

  /**
   * What waited for the device after the server restarted or the device was away (B-3, B-6): the merges to settle and
   * the follow-ups not started of its sessions on the device.
   */
  onReady(deviceId: string): void {
    if (this.closed) return;
    for (const report of this.appliedOnDevice(deviceId)) {
      if (report.outcome?.merge === 'pending' || report.outcome?.merge === 'done')
        void this.settleMerge(report.sessionId, report.id);
      else if (report.followUp && report.followUpAt === null)
        void this.startFollowUp(report.sessionId, report.followUp, report.id);
    }
    this.queueRound();
  }

  /** Claude may run again on the device: the follow-ups that waited for it (followUpSelected). */
  onClaudeClear(deviceId: string): void {
    if (this.closed) return;
    for (const report of this.appliedOnDevice(deviceId))
      if (
        report.followUp &&
        report.followUpAt === null &&
        report.outcome?.merge !== 'pending' &&
        report.outcome?.merge !== 'done'
      )
        void this.startFollowUp(report.sessionId, report.followUp, report.id);
  }

  /** The applied reports of the sessions of the device that run on it. */
  private appliedOnDevice(deviceId: string) {
    return this.db
      .select()
      .from(sessionReports)
      .where(eq(sessionReports.status, 'applied'))
      .all()
      .filter((report) => {
        const session = this.db.select().from(sessions).where(eq(sessions.id, report.sessionId)).get();
        return session && session.deviceId === deviceId && onDevice(this.db, session.id);
      });
  }

  // ---- internals ----

  private get deps(): LaunchDeps {
    return {
      sessions: this.options.sessions,
      cli: this.options.agentAccess.cliPath,
      backgroundTimeoutMs: this.options.backgroundTimeoutMs,
    };
  }

  private append(previousId: string, append: Append, userId: string): Promise<StartResult> {
    const issueId = requireSession(this.db, previousId).issueId;
    const quiet = this.ending.has(issueId);
    const launch = this.db.transaction((tx) =>
      appendOnDevice(
        tx,
        this.deps,
        withFacts(tx, requireSession(tx, previousId)),
        append,
        userId,
        this.now().toISOString(),
        quiet,
      ),
    );
    return this.finish(launch);
  }

  /**
   * The launch is written: its events pushed, then what the device made of the start waited for, the command time
   * limit at most (I17). Not there by then: startError null, the session reads starting, the result comes as a push.
   */
  private async finish(launch: DeviceLaunch): Promise<StartResult> {
    this.publish(launch.webEvents);
    const api = this.options.sessions;
    const outcome = await settleWithin(
      api,
      launch.sessionId,
      () => startOutcome(this.db, api, launch.sessionId, launch.mark, launch.inputId),
      { timeoutMs: this.options.commandTimeoutMs, ...(this.options.timers ? { timers: this.options.timers } : {}) },
    );
    const startError = outcome && !outcome.ok ? outcome.error : null;
    // A refused first input: no start_failed event says the start failed, so the issue is told here (B5 交给协调者 3).
    if (outcome && !outcome.ok && outcome.refused) this.publish(this.startRefused(launch.sessionId, outcome.error));
    if (startError) {
      // The old launch's line, that the host's log is searched by.
      this.logger.warn('session start refused by the device', {
        issueId: launch.issueId,
        sessionId: launch.sessionId,
        deviceId: launch.deviceId,
        ...startError,
      });
      // A directory that is gone: one look says it is missing (KI-118).
      if (this.options.worktrees.has(launch.issueId)) void this.options.worktrees.queueObserve(launch.issueId);
    }
    return { issue: this.options.issueView(this.db, launch.issueId), startError };
  }

  /** What a start_failed event would have done for the session, its issue's error. */
  private startRefused(sessionId: string, error: ProtocolError): WebEvent[] {
    return this.db.transaction((tx) => {
      const r = reactionOn(tx, requireSession(tx, sessionId), {
        timestamp: this.now().toISOString(),
        ending: (issueId) => this.isEnding(issueId),
        inputWaiting: () => false,
      });
      startRefused(r, error);
      return r.webEvents;
    });
  }

  private unstarted(issueId: string, startError: ProtocolError): StartResult {
    return { issue: this.options.issueView(this.db, issueId), startError };
  }

  /** The issue's attachments on the device before a session that may point at them starts; not waited for if it fails. */
  private async deliverBestEffort(deviceId: string, issueId: string): Promise<void> {
    await deliverAttachments(this.db, this.gateway, deviceId, issueId).catch((error: unknown) =>
      this.logger.warn('attachments not delivered before a session start', { issueId, error: String(error) }),
    );
  }

  /**
   * Stops the session and waits for it to end (spec 6BC 时限表: at most STOP_WAIT_MS), before something takes over
   * from it or the issue ends. Its Reporter is called off. Not ended by then: 409 issue_busy, a temporary error.
   * Nothing for a session not alive or read only.
   */
  /** notStopped: what the user is told when it did not end in time, as the old module said it there. */
  private async stopAndWait(session: FactRow, notStopped = '会话还没有停下来，请稍后再试'): Promise<void> {
    this.options.reporter.cancel(session.id);
    if (!isAlive(session) || session.readOnly !== null || !onDevice(this.db, session.id)) return;
    if (!this.gateway.isOnline(session.deviceId)) throw commandFailed(OFFLINE);
    this.db.transaction((tx) => this.options.sessions.stop(tx, session.id));
    if (!(await this.sessionEnds(session.id))) throw new AppError(409, 'issue_busy', notStopped);
  }

  /** Told to stop: undefined when it has not ended after STOP_WAIT_MS. */
  private sessionEnds(sessionId: string): Promise<true | undefined> {
    return settleWithin(
      this.options.sessions,
      sessionId,
      () => (isAlive(withFacts(this.db, requireSession(this.db, sessionId))) ? undefined : true),
      {
        timeoutMs: this.options.stopWaitMs ?? STOP_WAIT_MS,
        ...(this.options.timers ? { timers: this.options.timers } : {}),
      },
    );
  }

  private async withIssueCommand<T>(issueId: string, work: () => Promise<T>): Promise<T> {
    requireUnended(this.db, issueId);
    requireLiveIssue(this.db, issueId);
    this.inFlight.requireFree({ kind: 'lifecycle', issueId });
    this.issueCommands.set(issueId, (this.issueCommands.get(issueId) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const remaining = this.issueCommands.get(issueId)! - 1;
      if (remaining) this.issueCommands.set(issueId, remaining);
      else this.issueCommands.delete(issueId);
    }
  }

  /** With the activities whose subject the events changed (a plan's draft, a request), as the old module's publish. */
  private publish(events: WebEvent[]): void {
    if (events.length) this.bus.publish([...events, ...subjectActivityEvents(this.db, events)]);
  }
}
