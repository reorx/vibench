export { waitsForUser as flagWaitsForUser } from './components/flags.ts';
export type { GlobalPreview } from './host.ts';
import { artifactByFile, artifactFileId } from './components/artifacts.ts';
import { deputyAccuracy } from './components/deputy-accuracy.ts';
import { annotateQuestion, showQuestion, questionRow, questions } from './components/questions.ts';
import { readReviews, reviewRequests } from './components/reviews.ts';
import {
  readTasks,
  readFlags,
  readWorkers,
  readWorker,
  ownerOfSession,
  ownersOfSessions,
  threadState,
  readThreadPage,
  readEntry,
  blockPlacement,
  blockPlacements,
  readBlocks,
  tasksWithNotes,
  workerMessage,
  workerViews,
  readArtifactAnnotations,
  readPage,
  readArtifacts,
  entryFiles,
  readReplyFile,
  questionGroup,
  questionReferences,
  taskEvidence,
} from './reads.ts';
import { mcp, toolInfo } from './tools/mcp.ts';
import { resolveCaller, type CallerPath } from './tools/caller.ts';
import { broadcastTool } from './tools/broadcast.ts';
import { preferenceTools } from './tools/preference-tools.ts';
import {
  type CatalogSource,
  changePreference,
  followCatalog,
  inspectAgain,
  previewPreference,
  startPreference,
  PreferenceError,
} from './preference/runtime.ts';
export { PreferenceError };
export { preferencePath, previewModels } from './preference/runtime.ts';
export { parsePreference } from './preference/parse.ts';
export { MAX_BYTES as PREFERENCE_MAX_BYTES } from './preference/schema.ts';
export { ROUTER_AGENTS } from './preference/router-agents.ts';
export { resolveModel } from './preference/resolve.ts';
import { toolsFor } from './tools/table.ts';
import { coordinatorRow } from './context.ts';
import {
  proposeQuestionsTool,
  workerMessageTool,
  notifyRouterTool,
  workerNoteTool,
  workerTaskTools,
  workTools,
} from './tools/work-tools.ts';
import { artifactTool } from './tools/artifact-tool.ts';
import { type ProjectMove, projectMoved } from './worktrees/moved.ts';
export type { WorktreeScan } from './worktrees/recycle.ts';
import { scanWorktrees, type WorktreeScan } from './worktrees/recycle.ts';
import { restoreWorkerWorktree, restoreWorktrees } from './worktrees/restore.ts';
import { createWorktreeTool, removeWorktreeTool, useWorktreeTool } from './tools/worktree-tools.ts';
import { scheduleDeliveries } from './control/attachments.ts';
import { scheduleReplyFiles } from './files/reply-files.ts';
// @vibench/coordinator: the coordinator (kb/plans/coordinator/index.md). Phase 5
// (kb/plans/coordinator/coordinator-loop.md) is its main loop: the Thread, batches, the Router's run
// and its seam with the sessions package, retries; tools only a few; the host's reads (src/reads.ts) and
// the change notice.
//
// Four parts, depending downwards only (kb/docs/coordinator/foundation/02-modules.md): the control layer
// (src/control/, src/tools/), the work layer (phase 6), the Composer (src/composer/) and the components
// (src/components/).

import { and, eq } from 'drizzle-orm';
import { markActive, markDeputySeen, markRead, openArtifact, sentEntrySeq } from './store.ts';
import {
  answerGroup,
  lookAtQuestions,
  cancelQuestions,
  create,
  type CreateInput,
  type CoordinatorTransaction,
  end,
  handBack,
  archiveWorker,
  takeOver,
  interruptRouter,
  interruptWorker,
  cancelMessage,
  type NewAttachment,
  reopen,
  type SayOptions,
  retryRouter,
  say,
  command,
  switchRouterModel,
  type RouterModelInput,
  type RouterThresholdInput,
  setRouterSwitchThreshold,
  switchRouterSession,
  setWorkerDisplay,
  type WorkerDisplay,
  switchWorkerSession,
  rename,
  type NoticeMuteInput,
  setGuidelines,
  setNoticeMute,
  setQuotaAlerts,
  setAutopilotDay,
  setAutopilot,
} from './commands.ts';
import { nextInputSwitch, workerCounts } from './workers/sessions.ts';
import { checksInForce, type Ctx, type DeviceFiles, makeCtx, routerContextLimit } from './context.ts';
import { createReports, deviceConnected, pump } from './control/delivery.ts';
import { remember } from './kept.ts';
import { makeKick, tick } from './control/kick.ts';
import { CLOCKS, HOST_CLOCKS, type Clock, type HostClock } from './clocks/index.ts';
import { createHarness, type Harness } from './control/router-harness.ts';
import type { RouterFactory } from './control/router.ts';
import { onSessionEvent } from './events.ts';
import { type AgentCatalog, CoordinatorsError, type CoordinatorsHost, OWNER, type Tx } from './host.ts';
import {
  type BatchView,
  getCoordinator,
  listCoordinators,
  readBatch,
  readDecisions,
  readReminders,
  readStatus,
  readThread,
  recentBatches,
  type StatusRead,
  type ThreadPage,
} from './reads.ts';
import {
  type CoordinatorRow,
  crdCoordinators,
  crdReadMarks,
  type DecisionRow,
  type EntryRow,
  type NoticeRow,
} from './schema.ts';
import {
  checkNotice,
  type NoticeCheck,
  openNotices,
  type PurgedNotice,
  purge as purgeNotices,
  settle as settleNotices,
} from './notices.ts';
import type {
  AttemptVia,
  EndCause,
  NoticeSettlement,
  QuestionAnswerInput,
  FeedbackChange,
  RouterSwitched,
  SwitchReason,
} from './types.ts';
import {
  type SearchInput,
  type SearchResult,
  type SearchStart,
  type SearchViewer,
  searchHistory,
  searchThread,
} from './search.ts';
import { routerTools } from './tools/router-tools.ts';
import { answerQuestionsTool, reviewFileTool } from './tools/deputy-tool.ts';
import { overviewTools } from './tools/overview-tools.ts';
import { overviewCard } from './components/overview-card.ts';
import { workReport } from './components/work-report.ts';
import { recapTools } from './tools/recap-tools.ts';
import { recapChoices } from './components/recap.ts';
import { type CardKind, writtenCards } from './components/cards.ts';
import {
  callTool,
  callToolAsync,
  type ToolCaller,
  type ToolDef,
  toolJsonSchema,
  type ToolResult,
} from './tools/table.ts';

export { routerNeedsUser, routerRowNeedsUser } from './attention.ts';
export { btwQuestion } from './components/btw.ts';
export { workerIsWorking } from './workers/sessions.ts';
export { workerState } from './workers/state.ts';
export { lastActivityAt } from './workers/stall.ts';
export { featureOn } from './features.ts';
export type { Clock, ClockName, HostClock } from './clocks/index.ts';
export { ROUTER_MCP } from './composer/launch.ts';
export {
  checkDefaults,
  type CoordinatorTransaction,
  type CreateInput,
  type NewAttachment,
  type SayOptions,
} from './commands.ts';
export type { DeliverableFile, DeliveredFile, DeviceFiles, FileError, FilesResult } from './context.ts';
export { pageCounts, planMember } from './files/acceptance-page.ts';
export { mentionedPaths } from './files/mentions.ts';
export {
  settle,
  deputyUnseenOf,
  isDeputy,
  isProgramWorker,
  notProgramWorker,
  waitsForUser,
} from './components/deputy.ts';
export { type ReviewRequest, reviewRequestsOf } from './components/reviews.ts';
export { resolvePath } from './files/paths.ts';
export type {
  Attempt,
  AttemptKey,
  Delivered,
  Failure,
  Reply,
  RouterDescription,
  RouterEnv,
  RouterFactory,
  RouterReports,
  RouterRun,
  TurnRef,
} from './control/router.ts';
export {
  CoordinatorsError,
  DEFAULTS,
  OWNER,
  type CoordinatorFiles,
  type CoordinatorsDb,
  type CoordinatorsHost,
  type CoordinatorsLog,
  type CoordinatorsRefusal,
  type CoordinatorWorktrees,
  type AgentQuotaWindow,
  type DeviceBoot,
  type SessionProcess,
  type Tx,
} from './host.ts';
export type { BatchView, StatusRead, ThreadPage } from './reads.ts';
export { isNoticeMuted, type NoticeCheck, type PurgedNotice } from './notices.ts';
export { THREAD_PAGE } from './reads.ts';
export {
  SEARCHED_CALLS,
  type SearchHit,
  type SearchInput,
  type SearchResult,
  type SearchScope,
  type SearchStart,
  type SearchViewer,
  UNSEARCHED_CALLS,
} from './search.ts';
export { markArtifactsCleared } from './store.ts';
import { dayFromHours, type AutopilotChange, type DayPart } from './autopilot/day.ts';
import { deputyPrompt, keepBuiltinPrompt, writeDeputyPrompt } from './autopilot/prompt.ts';
import {
  autopilotSettings,
  readSettings,
  writeDeputyPreferences,
  addDeputyPassage,
  removeDeputyPassage,
  setDeputyAlways,
} from './autopilot/settings.ts';
import { currentAutopilot } from './clocks/autopilot.ts';
export { removeWorkHours } from './preference/remove-work-hours.ts';
import { insertDay } from './store.ts';
export * from './schema.ts';
export { ToolRejection, toolJsonSchema } from './tools/table.ts';
export type {
  ToolCaller,
  ToolContext,
  PrepareContext,
  Prepared,
  ToolDef,
  ToolOutput,
  ToolResult,
} from './tools/table.ts';
export type * from './types.ts';

export interface RouterToolInfo {
  _meta?: { 'anthropic/alwaysLoad': false };
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
export { threadLines } from './composer/thread.ts';

export { inspectionColumns } from './inspection.ts';

export interface HostTool {
  tool: ToolDef;
  for: 'router' | 'workers' | 'all';
}

export interface CoordinatorsOptions {
  checkKept?: boolean;
  /** Another run of the Router than the harness on host.sessions (the scripted one of the tests). */
  router?: RouterFactory;
  /** Host tools may have separate definitions for the Router and Workers. */
  tools?: HostTool[];
  /** The device's files other than through host.sessions (the tests'). */
  deviceFiles?: DeviceFiles;
  /** The clocks of 10b other than the package's five (the tests'), in the order they run. */
  clocks?: readonly Clock[];
  hostClocks?: readonly HostClock[];
}

/** By Coordinator, how far a user got: read up to an entry, and looked at what the deputy took. Null: not yet. */
export type ReadMarks = ReadonlyMap<string, { seq: number | null; deputySeq: number | null }>;

export interface Coordinators {
  preparePreference(
    target: Pick<CreateInput, 'deviceId' | 'createdBy' | 'cwd'>,
    provider: Parameters<typeof startPreference>[2],
    start: Parameters<typeof startPreference>[3],
  ): ReturnType<typeof startPreference>;
  /**
   * What a start with no choices of its own would use. from: the models the host has at hand, or how it asks for them,
   * which waits for Pi only when the files name it. Stores nothing.
   */
  previewPreference(
    target: Parameters<typeof previewPreference>[1],
    from: CatalogSource,
  ): ReturnType<typeof previewPreference>;
  reloadPreference(id: string): Promise<string[]>;
  /**
   * The device's models changed: the open Coordinator's words resolved again, with a models_changed record.
   * Both empty: nothing changed, nothing written. The host calls it for each open one of the device.
   */
  followCatalog(id: string, catalog: AgentCatalog): ReturnType<typeof followCatalog>;
  create(input: CreateInput, scope?: CoordinatorTransaction): string;
  question(id: string, n: number): ReturnType<typeof questionRow>;
  questions(id: string): ReturnType<typeof questions>;
  cancelQuestions(id: string, group: number, numbers: readonly number[], reason?: string): number;
  /** change: only the Questions listed, which the deputy took, and the others of the group stay as they are. */
  answerGroup(
    id: string,
    group: number,
    items: readonly QuestionAnswerInput[],
    by: string,
    note?: string,
    change?: boolean,
  ): number;
  markRead(id: string, user: string, seq: number): number | null;
  /** The user looked at what the deputy took, up to this entry. Null: no such entry. */
  markDeputySeen(id: string, user: string, seq: number): number | null;
  markActive(id: string, user: string, at: string): void;
  readMarks(user: string, id?: string): ReadMarks;
  rename(id: string, title: string, scope?: CoordinatorTransaction): void;
  /** Whether the user is told of its notices (kb/plans/2026-12-25-notification-sound/coordinator-mute.md). null: they are. */
  setNoticeMute(id: string, mute: NoticeMuteInput, scope?: CoordinatorTransaction): void;
  /** Turns the quota alerts of the Coordinator on or off (kb/plans/2026-12-23-quota-alert.md). by: the user. */
  setQuotaAlerts(id: string, on: boolean, by: string, scope?: CoordinatorTransaction): void;
  setAutopilot(id: string, change: AutopilotChange, scope?: CoordinatorTransaction): void;
  currentAutopilot(row: CoordinatorRow): ReturnType<typeof currentAutopilot>;
  autopilotSettings(): ReturnType<typeof autopilotSettings>;
  importWorkHours(hours: string[]): void;
  setAutopilotDay(day: DayPart[], was: DayPart[]): void;
  setDeputyPreferences(text: string, was: string): void;
  deputyPrompt(): ReturnType<typeof deputyPrompt>;
  setDeputyPrompt(text: string, was: string): void;
  setDeputyAlways(on: boolean): void;
  addDeputyPassage(id: string, n: number, text: string, project: string | null): number;
  removeDeputyPassage(version: number): void;
  deputyAccuracy(): ReturnType<typeof deputyAccuracy>;
  lookAtQuestions(id: string, group: number): void;
  showQuestion(id: string, n: number): void;
  setQuestionFeedback(id: string, n: number, change: FeedbackChange): void;
  /** The user's own guidelines for the Coordinator (kb/plans/2026-12-24-autopilot/guidelines.md). was: the list they saw. */
  setGuidelines(id: string, lines: readonly string[], was: readonly string[]): void;
  /** cause: the host ends it by itself, for this reason; the record on the Thread keeps it. */
  end(id: string, cause?: EndCause, scope?: CoordinatorTransaction): { at: string; seq: number };
  /** After restoreWorktrees: the Router is told of a worktree that did not come back. */
  reopen(id: string, scope?: CoordinatorTransaction): { at: string; seq: number };
  scanWorktrees(apply: boolean): Promise<WorktreeScan[]>;
  /** Before reopen: the worktrees that the sessions of its Workers run in and that were recycled, brought back. Never rejects. */
  restoreWorktrees(id: string): Promise<void>;
  /**
   * The folder of a Project whose Coordinators have all ended is somewhere else now: what is kept by its path goes along, in
   * the caller's transaction. Answers the worktrees that are inside it, where they are now.
   */
  projectMoved(tx: Tx, move: ProjectMove): string[];
  /**
   * Before say with reactivate: the worktree of the archived Worker, when it was recycled. say refuses the Worker
   * (worktree_unavailable) when it did not come back. Never rejects.
   */
  restoreWorkerWorktree(id: string, name: string): Promise<void>;
  blocks(id: string, ns: number[]): BatchView[];
  tasksWithNotes(id: string): ReturnType<typeof tasksWithNotes>;
  workerMessage(id: string, name: string): ReturnType<typeof workerMessage>;
  entry(id: string, seq: number): ReturnType<typeof readEntry>;
  overviewCard(id: string): ReturnType<typeof overviewCard>;
  workReport(id: string): ReturnType<typeof workReport>;
  recap(id: string): ReturnType<typeof recapChoices>;
  /** Every Recap, or every Overview, there is a card of, the latest on top. */
  cards(id: string, kind: CardKind): ReturnType<typeof writtenCards>;
  threadState(id: string): ReturnType<typeof threadState>;
  threadPage(id: string, page?: ThreadPage): ReturnType<typeof readThreadPage>;
  /**
   * The words of one Coordinator's Thread, in one of three scopes, newest first (src/search.ts). A RangeError for
   * a query, a cursor or a limit that is none. For the viewer 'user' also what the Workers wrote in their sessions;
   * for an Agent never, nor what is hidden from it. start: the entry the host began with words of its own, of which
   * only the user's are searched.
   */
  search(id: string, input: SearchInput, viewer: SearchViewer, start?: SearchStart): Promise<SearchResult>;
  blockPlacement(id: string, n: number): ReturnType<typeof blockPlacement>;
  blockPlacements(id: string, ns: number[]): ReturnType<typeof blockPlacements>;
  artifactFileId(id: string, key: string, path: string): string | undefined;
  artifactByFile(id: string, fileId: string): ReturnType<typeof artifactByFile>;
  /** Where every file the user was asked to review, or wrote on, stands now, by its number. */
  reviews(id: string): ReturnType<typeof readReviews>;
  /** What waits for the user to review it: a request each, the oldest first, with its files still waiting. */
  reviewRequests(id: string): ReturnType<typeof reviewRequests>;
  /** What the user wrote on the version, in message order (quote null: on the whole of it); undefined for an unknown one. */
  artifactAnnotations(id: string, key: string): ReturnType<typeof readArtifactAnnotations>;
  /** The version as an acceptance or plan page, with what the user last said of earlier ones; undefined: neither. */
  artifactPage(id: string, key: string): ReturnType<typeof readPage>;
  /** Every version in submission order. */
  artifacts(id: string): ReturnType<typeof readArtifacts>;
  /** The user opened this version of a file; the first time is the one kept. False: no such version. */
  markArtifactOpened(id: string, n: number, version: number): boolean;
  /** user.message attachments and worker.turn_end reply files of these entries. */
  entryFiles(id: string, seqs: number[]): ReturnType<typeof entryFiles>;
  replyFile(id: string, n: number): ReturnType<typeof readReplyFile>;
  /** Each Question's source entries, materials and the work it was about, and each Task's evidence. */
  questionReferences(id: string): ReturnType<typeof questionReferences>;
  /** A group of Questions opened, by its `askedEntry`: when it was sent and its answer; null for none. */
  questionGroup(id: string, group: number): ReturnType<typeof questionGroup>;
  taskEvidence(id: string): ReturnType<typeof taskEvidence>;
  /** Every coordinator, newest first. */
  list(): CoordinatorRow[];
  /** One coordinator whole (its Status, its Router's state, why and since when); null if none. */
  get(coordinatorId: string): CoordinatorRow | null;
  /** The Thread by seq, a page at a time, each entry with its batch. */
  thread(coordinatorId: string, page?: ThreadPage): EntryRow[];
  /** A batch and its attempts; null if none. */
  batch(coordinatorId: string, n: number): BatchView | null;
  /** The latest count batches, oldest first, with their attempts. */
  recentBatches(coordinatorId: string, count: number): BatchView[];
  /** The title and the Status's three parts; null if no such coordinator. */
  status(coordinatorId: string): StatusRead | null;
  /** Every Decision, oldest first. */
  decisions(coordinatorId: string): DecisionRow[];
  /** Pending reminders, earliest due first. */
  reminders(id: string): ReturnType<typeof readReminders>;
  /**
   * Told the id of a coordinator after a change to it is committed (for screens to read again); once
   * for many writes. Not a record: one can be missed, and one can come with nothing changed. Returns a
   * function to stop listening.
   */
  onChange(listener: (coordinatorId: string) => void): () => void;
  /**
   * The user's words; the entry's seq, whom they went to its to. For the Router, unless to names a Worker
   * or they start with an @name that is one (coordinator-interactions.md「直通」); via session: said in that
   * Worker's own session, private only during takeover. Refused (CoordinatorsError): invalid_message (via or
   * reactivate without to), worker_not_found (to names none), worker_archived, worktree_unavailable,
   * worker_settling; nothing is recorded then. With attachments they are held until
   * the files are on the device; tx: the host's transaction that moved their bytes.
   */
  say(coordinatorId: string, text: string, options?: SayOptions): number;
  /** The seq of the user's message said with this `sendId`, or null; tx: the transaction it may be said in next. */
  sentEntry(coordinatorId: string, sendId: string, tx?: Tx): number | null;
  /**
   * Cancels the user's words at seq, which neither the Router nor the Worker was given yet; the seq back.
   * Cancelled already: nothing changes. Refused (CoordinatorsError): message_not_found (none, or not the
   * user's words), message_already_sent, message_not_sent (dropped for another reason), coordinator_ended.
   */
  cancelMessage(id: string, seq: number, scope?: CoordinatorTransaction): number;
  /**
   * Ends takeover, optionally asking the Worker for a summary. Returns the reference
   * entry's seq. Refused (CoordinatorsError): worker_not_found, nothing_to_hand_back, worker_settling.
   */
  handBack(id: string, name: string, summary: boolean): number;
  takeOver(id: string, name: string): number;
  /** Stops and archives this Worker on behalf of the user. Returns the seq of the event waking the Router. */
  archiveWorker(id: string, name: string): number;
  /**
   * The user interrupts the Worker's turn: the command goes out, a record for the Router's reference (its seq
   * returned), nobody woken. Refused (CoordinatorsError): worker_not_working when there is no turn (only
   * background tasks, not working, archived; the message says which), worker_not_found.
   */
  interruptWorker(id: string, name: string): number;
  /** The user stops the batch the Router is on. Asked already, or that batch over: nothing changes. */
  interruptRouter(id: string, batch: number): { interrupting: boolean };
  /** Retries the Router's batch (stopped or waiting only): in the same session, or a new one. */
  retryRouter(coordinatorId: string): { via: AttemptVia };
  /**
   * The user asks for a new session of a Worker with full context: it happens at its next input while it is free. Refused
   * (CoordinatorsError): switch_refused when it lacks full context or is archived, worker_not_found.
   */
  setWorkerDisplay(id: string, name: string, display: WorkerDisplay): void;
  switchWorkerSession(id: string, name: string, by: string): void;
  /** Switch for a Router message or @name now. Direct talk and its hand back ignore 'tokens'. */
  nextInputSwitch(id: string, name: string): SwitchReason | null;
  /**
   * The user asks for a new session of the Router (10a): now when it is stopped (a retry in a new session),
   * none when it never had one, next otherwise (when something is sent to it next, it being free).
   */
  switchRouterModel(id: string, input: RouterModelInput, by: string): Promise<{ switched: RouterSwitched }>;
  switchRouterSession(id: string, by: string): { switched: RouterSwitched };
  routerContextLimit(
    row: Pick<CoordinatorRow, 'preference'>,
    overrideTokens: number | null,
  ): ReturnType<typeof routerContextLimit>;
  /** The working hours and the spans its checks go by: its file's, else the defaults. */
  checksInForce(row: Pick<CoordinatorRow, 'preference'>): ReturnType<typeof checksInForce>;
  setRouterSwitchThreshold(id: string, input: RouterThresholdInput): void;
  callTool(caller: ToolCaller, name: string, args: unknown): ToolResult;
  /** callTool for a tool that may wait (submit_artifact); the same as callTool for any other. */
  callToolAsync(caller: ToolCaller, name: string, args: unknown): Promise<ToolResult>;
  /** The Router's tools as an MCP server lists them: name, description, the arguments' JSON Schema. */
  routerTools(): RouterToolInfo[];
  tasks(id: string): ReturnType<typeof readTasks>;
  flags(id: string): ReturnType<typeof readFlags>;
  workers(id: string, archived?: boolean): ReturnType<typeof readWorkers>;
  worker(id: string, name: string): ReturnType<typeof readWorker>;
  workerViews(id: string): ReturnType<typeof workerViews>;
  workerCounts(ids: readonly string[]): ReturnType<typeof workerCounts>;
  ownerOfSession(sid: string): ReturnType<typeof ownerOfSession>;
  ownersOfSessions(sids: readonly string[]): ReturnType<typeof ownersOfSessions>;
  toolsFor(caller: ToolCaller): RouterToolInfo[];
  resolveCaller(id: string, path: CallerPath, sessionId: string): ReturnType<typeof resolveCaller>;
  mcp(
    id: string,
    path: CallerPath,
    sessionId: string,
    body: unknown,
    request?: { started: number; signal: AbortSignal },
  ): ReturnType<typeof mcp>;
  /**
   * The notices for the host to deliver (11b, kb/plans/coordinator/http-and-push.md「通知」): those not settled,
   * oldest first; whether one still holds at now; settling one (false when it was already); deleting those
   * settled before the cutoff but a Coordinator's latest (returns which; `also` deletes the host's rows of
   * them in the same transaction).
   */
  notices: {
    open(): NoticeRow[];
    check(coordinatorId: string, id: number, now: Date): NoticeCheck;
    settle(coordinatorId: string, id: number, as: NoticeSettlement, at: Date): boolean;
    purge(cutoff: Date, also?: (tx: Tx, gone: PurgedNotice[]) => void): PurgedNotice[];
  };
  /**
   * The device said hello, and deviceBoot answers by it; before any input goes to it. What still waits to go to a
   * Router there and was written before the device restarted gets the fact.
   */
  deviceConnected(deviceId: string): void;
  /** At start: a look at every open coordinator. */
  recover(): void;
  /** Every few seconds: looks again where something may have been missed. */
  recheck(id: string): void;
  tick(now?: Date): void;
  /** No look and no event any more (a server stopping, a test's restart). */
  close(): void;
}

export function createCoordinators(host: CoordinatorsHost, options: CoordinatorsOptions = {}): Coordinators {
  const ctx = makeCtx(host) as Ctx;
  const listeners = new Set<(coordinatorId: string) => void>();
  const changed = (coordinatorId: string) => {
    for (const check of ctx.globalChecks) check(coordinatorId);
    for (const listener of listeners)
      try {
        listener(coordinatorId);
      } catch (error) {
        ctx.log.error('a change listener failed', { coordinatorId, error: String(error) });
      }
  };
  const kept = remember(host, options.checkKept ?? false, changed, host.sessions?.recheckStates);
  ctx.clocks = options.clocks ?? CLOCKS;
  ctx.hostClocks = options.hostClocks ?? (options.clocks ? [] : HOST_CLOCKS);
  keepBuiltinPrompt(host.db, ctx.now());
  const kicks = makeKick(ctx, (coordinatorId) => pump(ctx, coordinatorId), changed);
  ctx.kick = (id) => ctx.afterCommit(() => kicks.kick(id));
  ctx.changed = (id) => ctx.afterCommit(() => kicks.changed(id));
  const reports = createReports(ctx);
  let harness: Harness | undefined;
  if (options.router)
    ctx.router = options.router({
      db: host.db,
      now: ctx.now,
      reports,
      transaction: (write) => command(ctx, undefined, write),
      afterCommit: (effect) => ctx.afterCommit(effect),
    });
  else if (host.sessions) ctx.router = harness = createHarness(ctx, reports, host.sessions);
  else throw new Error('a coordinator needs the sessions package or another run of its Router');
  const sessionFiles = host.sessions;
  ctx.files =
    options.deviceFiles ??
    (sessionFiles
      ? {
          deliverFiles: (deviceId, scope, files) => sessionFiles.deliverFiles(deviceId, scope, files),
          statFile: (deviceId, path, opts) => sessionFiles.statFile(deviceId, path, opts),
          readFile: (deviceId, path, opts) => sessionFiles.readFile(deviceId, path, opts),
        }
      : ctx.files);
  const work = workTools(ctx);
  for (const tool of [
    ...routerTools(ctx),
    ...recapTools,
    ...overviewTools(ctx),
    ...work,
    createWorktreeTool(ctx, 'router'),
    removeWorktreeTool(ctx),
    ...preferenceTools(ctx),
    broadcastTool(ctx),
  ])
    ctx.tools.set(tool.name, tool);
  for (const tool of [
    workerNoteTool(ctx),
    proposeQuestionsTool(ctx),
    workerMessageTool(ctx),
    notifyRouterTool(ctx),
    artifactTool(ctx),
    createWorktreeTool(ctx, 'worker'),
    useWorktreeTool(ctx),
    ...routerTools(ctx, true).filter((t) => !t.sideEffect),
    ...workerTaskTools(ctx),
  ])
    ctx.workerTools.set(tool.name, tool);
  const reads = routerTools(ctx, true, true).filter((t) => !t.sideEffect);
  for (const tool of [...ctx.workerTools.values(), ...reads]) ctx.fullContextTools.set(tool.name, tool);
  for (const tool of [answerQuestionsTool(ctx), reviewFileTool(ctx), ...reads]) ctx.deputyTools.set(tool.name, tool);
  for (const tool of reads) ctx.btwTools.set(tool.name, tool);
  ctx.btwTools.set('submit_artifact', artifactTool(ctx));
  for (const { tool, for: audience } of options.tools ?? []) {
    if (
      tool.scope === 'global' &&
      (audience !== 'router' || !tool.sideEffect || !tool.preview || tool.describe || tool.prepare)
    )
      throw new Error('Invalid global tool');
    if (audience !== 'workers') ctx.tools.set(tool.name, tool);
    if (audience !== 'router') {
      ctx.workerTools.set(tool.name, tool);
      ctx.fullContextTools.set(tool.name, tool);
      if (!tool.sideEffect) {
        ctx.deputyTools.set(tool.name, tool);
        if (tool.name === 'read_issue' || tool.name === 'list_issues') ctx.btwTools.set(tool.name, tool);
      }
    }
  }
  const sessions = host.sessions;
  const unsubscribe = sessions?.onEvent(OWNER, (event) => onSessionEvent(ctx, sessions, harness, event));
  return {
    preparePreference: (target, provider, start) => startPreference(ctx, target, provider, start),
    previewPreference: (target, from) => previewPreference(ctx, target, from),
    async reloadPreference(id) {
      const row = coordinatorRow(ctx.db, id);
      if (!row) throw new CoordinatorsError('not_found', 'Coordinator 不存在');
      if (row.status !== 'open') throw new PreferenceError('ended', '这个 Coordinator 已经结束');
      const data = await inspectAgain(ctx, row);
      return ctx.db.transaction((tx) => changePreference(ctx, tx, id, data).dropped);
    },
    followCatalog: (id, catalog) => ctx.db.transaction((tx) => followCatalog(ctx, tx, id, catalog)),
    deviceConnected: (deviceId) => ctx.db.transaction((tx) => deviceConnected(ctx, tx, deviceId)),
    create: (input, scope) => create(ctx, input, scope),
    list: () => listCoordinators(host.db),
    get: (coordinatorId) => getCoordinator(host.db, coordinatorId),
    thread: (coordinatorId, page) => readThread(host.db, coordinatorId, page),
    batch: (coordinatorId, n) => readBatch(host.db, coordinatorId, n),
    recentBatches: (coordinatorId, count) => recentBatches(host.db, coordinatorId, count),
    status: (coordinatorId) => readStatus(host.db, coordinatorId),
    decisions: (coordinatorId) => readDecisions(host.db, coordinatorId),
    reminders: (id) => readReminders(host.db, id),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    question: (id, n) => questionRow(ctx.db, id, n),
    questions: (id) => questions(ctx.db, id),
    answerGroup: (id, group, items, by, note, change) => answerGroup(ctx, id, group, items, by, note, change),
    cancelQuestions: (id, group, numbers, reason) => cancelQuestions(ctx, id, group, numbers, reason),
    markActive: (id, user, at) => markActive(ctx.db, id, user, at),
    markRead: (id, user, seq) => markRead(ctx.db, id, user, seq, ctx.now()),
    markDeputySeen: (id, user, seq) => markDeputySeen(ctx.db, id, user, seq),
    readMarks(user, id) {
      const rows = ctx.db
        .select()
        .from(crdReadMarks)
        .where(and(eq(crdReadMarks.user, user), id === undefined ? undefined : eq(crdReadMarks.coordinatorId, id)))
        .all();
      return new Map(rows.map(({ coordinatorId, seq, deputySeq }) => [coordinatorId, { seq: seq || null, deputySeq }]));
    },
    rename: (id, title, scope) => rename(ctx, id, title, scope),
    setNoticeMute: (id, mute, scope) => setNoticeMute(ctx, id, mute, scope),
    setQuotaAlerts: (id, on, by, scope) => setQuotaAlerts(ctx, id, on, by, scope),
    setAutopilot: (id, change, scope) => setAutopilot(ctx, id, change, scope),
    currentAutopilot: (row) => currentAutopilot(ctx, row),
    autopilotSettings: () => autopilotSettings(ctx),
    importWorkHours: (hours) => {
      insertDay(ctx.db, dayFromHours(hours));
      ctx.day = readSettings(ctx.db).day;
    },
    setAutopilotDay: (day, was) => setAutopilotDay(ctx, day, was),
    setDeputyAlways: (on) => command(ctx, undefined, (tx) => setDeputyAlways(ctx, tx, on)),
    addDeputyPassage: (id, n, text, project) =>
      command(ctx, undefined, (tx) => addDeputyPassage(ctx, tx, id, n, text, project)),
    removeDeputyPassage: (version) => command(ctx, undefined, (tx) => removeDeputyPassage(ctx, tx, version)),
    deputyAccuracy: () => deputyAccuracy(ctx.db),
    lookAtQuestions: (id, group) => lookAtQuestions(ctx, id, group),
    showQuestion: (id, n) =>
      command(ctx, undefined, (tx) => {
        showQuestion(tx, id, n, ctx.now());
        ctx.changed(id);
      }),
    setQuestionFeedback: (id, n, change) =>
      command(ctx, undefined, (tx) => {
        annotateQuestion(tx, id, n, change, ctx.now());
        ctx.changed(id);
      }),
    setDeputyPreferences: (text, was) => command(ctx, undefined, (tx) => writeDeputyPreferences(ctx, tx, text, was)),
    deputyPrompt: () => deputyPrompt(ctx.db),
    setDeputyPrompt: (text, was) => command(ctx, undefined, (tx) => writeDeputyPrompt(ctx, tx, text, was)),
    setGuidelines: (id, lines, was) => setGuidelines(ctx, id, lines, was),
    end: (id, cause, scope) => end(ctx, id, cause, scope),
    reopen: (id, scope) => reopen(ctx, id, scope),
    scanWorktrees: (apply) => scanWorktrees(ctx, apply),
    restoreWorktrees: (id) => restoreWorktrees(ctx, id),
    projectMoved,
    restoreWorkerWorktree: (id, name) => restoreWorkerWorktree(ctx, id, name),
    blocks: (id, ns) => readBlocks(ctx.db, id, ns),
    tasksWithNotes: (id) => tasksWithNotes(ctx.db, id, ctx.now()),
    workerMessage: (id, name) => workerMessage(ctx.db, id, name),
    entry: (id, seq) => readEntry(ctx.db, id, seq),
    overviewCard: (id) => overviewCard(ctx.db, id),
    workReport: (id) => workReport(ctx.db, id, ctx.now()),
    recap: (id) => recapChoices(ctx.db, id),
    cards: (id, kind) => writtenCards(ctx.db, id, kind),
    threadState: (id) => threadState(ctx.db, id),
    threadPage: (id, page) => readThreadPage(ctx.db, id, page),
    search: (id, input, viewer, start) =>
      viewer === 'user'
        ? searchHistory(ctx.db, host.sessions, { coordinatorId: id, input, start })
        : searchThread(ctx.db, { coordinatorId: id, input, viewer, start }),
    blockPlacement: (id, n) => blockPlacement(ctx.db, id, n),
    blockPlacements: (id, ns) => blockPlacements(ctx.db, id, ns),
    artifactFileId: (id, key, path) => artifactFileId(ctx.db, id, key, path),
    artifactByFile: (id, fileId) => artifactByFile(ctx.db, id, fileId),
    artifactAnnotations: (id, key) => readArtifactAnnotations(ctx.db, id, key),
    artifactPage: (id, key) => readPage(ctx.db, id, key),
    reviews: (id) => readReviews(ctx.db, id),
    reviewRequests: (id) => reviewRequests(ctx.db, id),
    artifacts: (id) => readArtifacts(ctx.db, id),
    markArtifactOpened(id, n, version) {
      const first = openArtifact(ctx.db, id, n, version, ctx.now());
      if (first) ctx.changed(id);
      return first !== null;
    },
    entryFiles: (id, seqs) => entryFiles(ctx.db, id, seqs),
    replyFile: (id, n) => readReplyFile(ctx.db, id, n),
    questionReferences: (id) => questionReferences(ctx.db, id),
    questionGroup: (id, group) => questionGroup(ctx.db, id, group),
    taskEvidence: (id) => taskEvidence(ctx.db, id),
    say: (coordinatorId, text, options) => say(ctx, coordinatorId, text, options),
    sentEntry: (coordinatorId, sendId, tx = ctx.db) => sentEntrySeq(tx, coordinatorId, sendId),
    handBack: (id, name, summary) => handBack(ctx, id, name, summary),
    takeOver: (id, name) => takeOver(ctx, id, name),
    archiveWorker: (id, name) => archiveWorker(ctx, id, name),
    interruptWorker: (id, name) => interruptWorker(ctx, id, name),
    interruptRouter: (id, batch) => interruptRouter(ctx, id, batch),
    cancelMessage: (id, seq, scope) => cancelMessage(ctx, id, seq, scope),
    retryRouter: (coordinatorId) => retryRouter(ctx, coordinatorId),
    setWorkerDisplay: (id, name, display) => setWorkerDisplay(ctx, id, name, display),
    switchWorkerSession: (id, name, by) => switchWorkerSession(ctx, id, name, by),
    nextInputSwitch: (id, name) => nextInputSwitch(ctx, ctx.db, id, name),
    async switchRouterModel(id, input, by) {
      if ('model' in input) return switchRouterModel(ctx, id, input, by);
      const row = coordinatorRow(ctx.db, id);
      if (!row) throw new CoordinatorsError('not_found', 'Coordinator 不存在');
      if (row.status !== 'open') throw new PreferenceError('ended', '这个 Coordinator 已经结束');
      const inspection = await inspectAgain(ctx, row, true);
      return switchRouterModel(ctx, id, input, by, inspection);
    },
    switchRouterSession: (id, by) => switchRouterSession(ctx, id, by),
    routerContextLimit: (row, override) => routerContextLimit(ctx, row, override),
    checksInForce: (row) => checksInForce(ctx, row),
    setRouterSwitchThreshold: (id, input) => setRouterSwitchThreshold(ctx, id, input),
    callTool: (caller, name, args) => callTool(ctx, caller, name, args),
    callToolAsync: (caller, name, args) => callToolAsync(ctx, caller, name, args),
    routerTools: () => [...ctx.tools.values()].map(toolInfo),
    tasks: (id) => readTasks(ctx.db, id, ctx.now()),
    flags: (id) => readFlags(ctx.db, id, ctx.now()),
    workers: (id, archived) => readWorkers(ctx, ctx.db, id, archived),
    worker: (id, name) => readWorker(ctx, ctx.db, id, name),
    workerViews: (id) => workerViews(ctx, ctx.db, id),
    workerCounts: (ids) => workerCounts(ctx, ctx.db, ids),
    ownerOfSession: (sid) => ownerOfSession(ctx.db, sid),
    ownersOfSessions: (sids) => ownersOfSessions(ctx.db, sids),
    toolsFor(caller) {
      const who = resolveCaller(ctx, ctx.db, caller.coordinatorId, caller.sessionId);
      return who.ok
        ? toolsFor(ctx, who.worker, caller, coordinatorRow(ctx.db, caller.coordinatorId)).map(toolInfo)
        : [];
    },
    resolveCaller: (id, path, sid) => resolveCaller(ctx, ctx.db, id, sid, path),
    mcp: (id, path, sid, body, request) => mcp(ctx, id, path, sid, body, request),
    notices: {
      open: () => openNotices(host.db),
      check: (coordinatorId, id, now) => checkNotice(host.db, coordinatorId, id, now, ctx.limits),
      settle: (coordinatorId, id, as, at) => settleNotices(host.db, coordinatorId, id, as, at),
      purge: (cutoff, also) => purgeNotices(host.db, cutoff, also),
    },
    recover() {
      for (const { id } of host.db
        .select({ id: crdCoordinators.id })
        .from(crdCoordinators)
        .where(eq(crdCoordinators.status, 'open'))
        .all())
        ctx.kick(id);
      scheduleDeliveries(ctx);
      scheduleReplyFiles(ctx);
    },
    recheck: (id) => kept?.recheck(id),
    tick: (now) => {
      tick(ctx, now);
      if (!ctx.closed) kept?.tick();
    },
    close() {
      ctx.closed = true;
      for (const check of ctx.globalChecks) check();
      listeners.clear();
      unsubscribe?.();
      harness?.close();
    },
  };
}
