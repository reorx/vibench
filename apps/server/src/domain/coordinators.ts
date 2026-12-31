import { currentQuotas } from './agent-quota.ts';
import { ToolConfirmations } from './tool-confirmations.ts';
import { observeProjectGit, projectChanged } from './project-git.ts';
import type { WebEventBus } from '../bus.ts';
import type { ListLayoutService } from './list-layout.ts';
import type { CliLocator } from './agent-access.ts';
import { deckCoordinatorBackground, modelText } from '@vibench/prompts';
import type { AdmissionCheck } from './issues/core.ts';
import { isBlank } from './text.ts';
import { coordinatorTransaction, startDeck } from './deck/start.ts';
import { recordDeckLifecycle } from './deck/relations.ts';
import { coordinatorIssueTools } from './coordinator-issues.ts';
import { blindSession, contextReader } from './coordinator-context.ts';
import { join } from 'node:path';
import {
  btwQuestion,
  PreferenceError,
  ROUTER_AGENTS,
  previewModels,
  CoordinatorsError,
  createCoordinators,
  crdCoordinators,
  crdEntries,
  crdRouterSessions,
  crdWorkerSessions,
  crdWorkers,
  OWNER,
  type Coordinators,
  type CreateInput,
} from '@vibench/coordinator';
import type {
  ClaudeProvider,
  CoordinatorBlockResponse,
  CoordinatorDetailVNext,
  CoordinatorTaskDetail,
  CoordinatorCancelMessageResponse,
  CoordinatorEntryCommandResponse,
  CoordinatorEntryResponse,
  CoordinatorLifecycleResponse,
  CoordinatorListResponse,
  CoordinatorAcceptancePageResponse,
  CoordinatorArtifactAnnotationsResponse,
  CoordinatorMessageInput,
  CoordinatorMessageResponseVNext,
  CoordinatorPreferenceReloadResponse,
  CreateCoordinatorInput,
  CoordinatorQuestionGroupAnswerInput,
  CoordinatorQuestionGroupAnswerResponse,
  CoordinatorQuestionGroupCancelInput,
  CoordinatorQuestionGroupCancelResponse,
  CoordinatorQuestionGroupDetail,
  CoordinatorCardKind,
  CoordinatorCardsResponse,
  CoordinatorDeputySeenResponse,
  CoordinatorReadResponse,
  CoordinatorGuidelinesInput,
  CoordinatorRenameResponse,
  AutopilotSettings,
  UpdateAutopilotDayInput,
  UpdateDeputyPreferencesInput,
  CoordinatorQuestion,
  CoordinatorQuestionFeedbackInput,
  CoordinatorQuestionLookResponse,
  DeputyAccuracy,
  DeputyPrompt,
  UpdateDeputyPromptInput,
  DeputyPassageInput,
  DeputyPassageResponse,
  UpdateDeputyAlwaysInput,
  CoordinatorRetryResponseVNext,
  CoordinatorRouterModelInput,
  CoordinatorRouterThresholdInput,
  CoordinatorRouterSwitchResponse,
  CoordinatorSearchInput,
  CoordinatorSearchResponse,
  CoordinatorSummary,
  CoordinatorThreadPageVNext,
  CoordinatorThreadQuery,
  CoordinatorUpdatedEvent,
  CoordinatorWorkerActionResponse,
  CoordinatorWorkerItemsQuery,
  CoordinatorWorkerItemsResponseVNext,
  CoordinatorWorkerSwitchResponse,
  CoordinatorWorkReport,
  WorkerDisplayInput,
  WorkerDisplayResponse,
  DeckPreferenceResponse,
  DeviceCoordinatorPreferenceResponse,
  DeckStartInput,
  DeckStartResponse,
  Item,
  ItemPage,
  ItemWithDetail,
  UpdateCoordinatorInput,
} from '@vibench/http';
import { vibenchPaths } from '@vibench/home';
import type { AgentId } from '@vibench/protocol';
import type { SessionsApi } from '@vibench/sessions';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Config } from '../config.ts';
import type { Db, Tx } from '../db/client.ts';
import { devices, projects } from '../db/schema.ts';
import { AppError, commandFailed, invalidRequest, notFound } from '../errors.ts';
import { readCommits } from './work-report/commits-read.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import { newId } from '../ids.ts';
import type { Logger } from '../logger.ts';
import { canGoBy, type AgentCheck, type AgentDirectory } from './agent-directory.ts';
import { assertClaudeAllowed, claudeIsBlocked } from './claude-guard.ts';
import { accountClaudeRuntime } from './claude-runtime.ts';
import { vibenchHomeOf } from './devices.ts';
import type { MonitorDirectory } from './monitor.ts';
import { coordinatorFile, coordinatorFilesHost, takeAttachments, typeByName } from './coordinator-files.ts';
import type { ServedFile } from './file-serving.ts';
import { coordinatorWorktrees } from './coordinator-worktrees.ts';
import { requireLiveProject, requireProject } from './queries.ts';
import {
  blockView,
  coordinatorDetail,
  overviewRead,
  deckStartMetadata,
  questionView,
  coordinatorMeta,
  workerView,
  coordinatorRouter,
  coordinatorSummaries,
  entryBlocks,
  entryPreview,
  entryReads,
  entryView,
  pageView,
  saidView,
  searchHitView,
} from './coordinator-views.ts';

let revision = 0;

type AgentEntry = Awaited<ReturnType<AgentDirectory['list']>>['agents'][number];
type Login = DeviceCoordinatorPreferenceResponse['agents'][number]['login'];

function loginOf(agent: AgentId, entry?: AgentEntry): Login {
  const answer = entry?.inspection;
  if (!answer || !canGoBy(entry) || answer.agent !== agent) return 'unknown';
  if (answer.error && !['agent_not_found', 'agent_not_authenticated'].includes(answer.error.code)) return 'unknown';
  if (!answer.installed || answer.error?.code === 'agent_not_found') return 'not_installed';
  return answer.authenticated && !answer.error ? 'ready' : 'not_logged_in';
}

interface Options {
  db: Db;
  writes?: import('@vibench/sessions').WriteWatch;
  checkKept?: boolean;
  bus: WebEventBus;
  listLayout: ListLayoutService;
  gateway: DispatcherGateway;
  agentDirectory: AgentDirectory;
  sessions: SessionsApi;
  cli: CliLocator;
  isAdmitting: AdmissionCheck;
  now: () => Date;
  random: () => number;
  logger: Logger;
  coordinatorLimits?: Config['coordinatorLimits'];
  sessionProcess: MonitorDirectory['processOf'];
  configReady: () => Promise<void>;
  installed: boolean;
}

export class CoordinatorService {
  readonly confirmations = new ToolConfirmations((id) => {
    const event = this.updated(id);
    if (event)
      this.options.bus.publish([
        event,
        { type: 'deck.changed', projectId: event.summary.projectId, coordinatorId: id },
      ]);
  });
  readonly coordinators: Coordinators;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    const { db, now, random, sessions, logger } = options;
    this.coordinators = createCoordinators(
      {
        ...options.coordinatorLimits,
        writes: options.writes,
        confirmGlobal: (request) => this.confirmations.wait(request),
        checkBroadcast: (tx, { deviceId, createdBy }, defaults) =>
          this.checkRouter(tx as Tx, deviceId, createdBy, defaults),
        db,
        now,
        timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
        random,
        sessions,
        log: logger,
        cliAvailable: (deviceId) => options.cli(db, deviceId) !== null,
        background: ({ hostTag, cwd, deviceId }) => {
          const device = db.select({ name: devices.name }).from(devices).where(eq(devices.id, deviceId)).get();
          const project = requireProject(db, hostTag);
          return deckCoordinatorBackground(project.name, cwd, device?.name ?? deviceId, project.git);
        },
        newId: () => newId('crd'),
        routerDir: (deviceId, id) => {
          const home = deviceHome(db, deviceId);
          return home ? join(vibenchPaths(home).coordinators, id, 'router') : undefined;
        },
        planDir: (deviceId, id) => {
          const home = deviceHome(db, deviceId);
          return home ? join(vibenchPaths(home).coordinators, id, 'plans') : undefined;
        },
        claudeRuntime: (createdBy) => accountClaudeRuntime(db, createdBy),
        files: coordinatorFilesHost(db, now),
        worktrees: coordinatorWorktrees(db, options.gateway),
        // The device's $HOME, for ~/ in Workers' paths (B5): not the Vibench home.
        deviceHome: (deviceId) =>
          db.select({ home: devices.home }).from(devices).where(eq(devices.id, deviceId)).get()?.home ?? undefined,
        deviceBoot: (deviceId) =>
          db.select({ boot: devices.boot }).from(devices).where(eq(devices.id, deviceId)).get()?.boot ?? undefined,
        canStartRouter: (deviceId, agent) =>
          options.gateway.isOnline(deviceId) && !claudeIsBlocked(db, deviceId, agent),
        agentQuota: (deviceId) => currentQuotas(db, deviceId, now()),
        localDeviceId: () => options.gateway.localDeviceId(),
        configReady: options.configReady,
        installed: options.installed,
        autopilotUpdated: () => options.bus.publish([{ type: 'autopilot.updated' }]),
        sessionProcess: options.sessionProcess,
        inspectCatalog: (deviceId, userId, provider, check, only) => {
          this.assertDevice(db, deviceId);
          return this.readCatalog(deviceId, userId, provider, check, only);
        },
        agentCatalog: (deviceId, userId, provider) => this.agentCatalog(deviceId, userId, provider),
      },
      {
        checkKept: options.checkKept,
        tools: coordinatorIssueTools(db, options.gateway, sessions, options.bus, now, options.isAdmitting),
      },
    );
  }

  /**
   * In one read: each is what the directory has once the last of them has answered (list). only: these. Without it
   * Pi is not among those waited for (CoordinatorsHost.inspectCatalog).
   */
  private async readCatalog(
    deviceId: string,
    userId: string,
    provider: ClaudeProvider | null | undefined,
    check: AgentCheck,
    only?: readonly AgentId[],
  ) {
    const { agentDirectory, now } = this.options;
    const ids = only ?? (['claude', 'codex', 'agy'] as const);
    const choice = { provider: provider ?? 'subscription', userId };
    const from = now().toISOString();
    const listing = agentDirectory.list(deviceId, check, undefined, ids, choice);
    if (!only) agentDirectory.askAside(deviceId, 'pi', check);
    const { agents: entries } = await listing;
    const { pi } = agentDirectory.agentCatalog(deviceId);
    const catalog: ReturnType<AgentDirectory['agentCatalog']> = only || pi === undefined ? {} : { pi };
    const agents = ids.map((agent) => {
      const entry = entries.find((each) => each.agent === agent);
      const login = loginOf(agent, entry);
      if (login === 'ready')
        catalog[agent] = Object.fromEntries(entry!.inspection!.models.map(({ id, efforts }) => [id, efforts]));
      else if (login !== 'unknown') catalog[agent] = false;
      return { agent, canRunCoordinator: ROUTER_AGENTS.includes(agent), login };
    });
    const claude = entries.find(({ agent }) => agent === 'claude');
    if (provider === 'api' && claude?.error) throw commandFailed(claude.error);
    const unasked = entries
      .filter(({ error, checkedAt }) => !error && checkedAt && checkedAt < from)
      .map(({ agent }) => agent);
    return { catalog, agents, unasked };
  }

  agentCatalog(
    deviceId: string,
    userId?: string,
    provider?: ClaudeProvider | null,
  ): ReturnType<AgentDirectory['agentCatalog']> {
    return this.options.agentDirectory.agentCatalog(deviceId, userId, provider);
  }

  /**
   * The Server knows other models of the device than before: its open Coordinators follow, each with the catalog
   * of its own Claude login. One that fails is logged. It must neither fail the check that brought the models nor
   * keep the others from following, since the same models are not announced again.
   */
  followCatalog(deviceId: string): void {
    const { db, logger } = this.options;
    const open = db
      .select()
      .from(crdCoordinators)
      .where(and(eq(crdCoordinators.deviceId, deviceId), eq(crdCoordinators.status, 'open')))
      .all();
    for (const { id, hostTag, createdBy, defaults } of open) {
      try {
        const catalog = this.agentCatalog(deviceId, createdBy, defaults.router.provider);
        const { moved, skipped } = this.coordinators.followCatalog(id, catalog);
        if (moved.length || skipped.length) this.publishChange(id, hostTag);
      } catch (error) {
        logger.error('a Coordinator could not follow the new models', { coordinatorId: id, error: String(error) });
      }
    }
  }

  /**
   * The device's hello is recorded and nothing goes to it yet. A failure is logged: thrown, it would refuse the hello,
   * and the device could not connect at all.
   */
  deviceConnected(deviceId: string): void {
    try {
      this.coordinators.deviceConnected(deviceId);
    } catch (error) {
      this.options.logger.error('what waits for the device could not be told that it restarted', {
        deviceId,
        error: String(error),
      });
    }
  }

  async create(
    projectId: string,
    createdBy: string,
    provider: ClaudeProvider = 'subscription',
    options: Omit<CreateCoordinatorInput, 'projectId' | 'provider'> = {},
  ): Promise<string> {
    const prepared = await this.prepare(projectId, createdBy, provider, options);
    const id = coordinatorCommand(() =>
      coordinatorTransaction(this.options.db, (scope) => {
        this.checkPrepared(scope.tx, prepared);
        const id = this.coordinators.create(prepared, scope);
        this.options.listLayout.coordinatorChanged(scope, id);
        return id;
      }),
    );
    this.publishChange(id, projectId);
    return id;
  }

  async startDeck(input: DeckStartInput, createdBy: string): Promise<DeckStartResponse> {
    if (!input.issueIds.length && !input.attachments?.length && isBlank(input.text))
      throw invalidRequest('请选择 Issue、填写消息或添加附件');
    const prepared = await this.prepare(input.projectId, createdBy, input.provider ?? 'subscription', input, true);
    const { db, now, bus } = this.options;
    const { id, firstSeq, events } = coordinatorCommand(() =>
      coordinatorTransaction(db, (scope) => {
        this.checkPrepared(scope.tx, prepared);
        const started = startDeck(this.coordinators, scope, prepared, input, now());
        this.options.listLayout.coordinatorChanged(scope, started.id);
        return started;
      }),
    );
    bus.publish(events);
    return { coordinator: this.detail(id, createdBy), firstSeq };
  }

  async devicePreference(deviceId: string, createdBy: string): Promise<DeviceCoordinatorPreferenceResponse> {
    this.assertDevice(this.options.db, deviceId);
    let agents: DeviceCoordinatorPreferenceResponse['agents'] = [];
    const preference = await this.coordinators.previewPreference({ deviceId, createdBy }, async (only) => {
      const read = await this.readCatalog(deviceId, createdBy, 'subscription', 'known', only);
      if (!only) agents = read.agents;
      return read;
    });
    return { preference, agents, models: previewModels(preference) };
  }

  async previewPreference(projectId: string, createdBy: string): Promise<DeckPreferenceResponse> {
    const { db } = this.options;
    const { deviceId, path } = requireLiveProject(db, projectId);
    this.assertDevice(db, deviceId);
    return { preference: await this.coordinators.previewPreference({ createdBy, deviceId, cwd: path }, 'known') };
  }

  private async prepare(
    projectId: string,
    createdBy: string,
    provider: ClaudeProvider,
    options: Omit<CreateCoordinatorInput, 'projectId' | 'provider'>,
    validateRepo = false,
  ): Promise<CreateInput> {
    const { db } = this.options;
    const project = requireLiveProject(db, projectId);
    const { deviceId } = project;
    this.assertDevice(db, deviceId);

    const { routerMode, routerModel, features } = options;
    if (routerModel && !ROUTER_AGENTS.includes(routerModel.agent))
      throw invalidRequest('该 Agent 还不能运行 Coordinator');
    if (validateRepo) await observeProjectGit(db, this.options.gateway, project, this.options.now);
    const target = { hostTag: projectId, createdBy, deviceId, cwd: project.path };
    const settings = await this.coordinators
      .preparePreference(target, provider, {
        ...(routerMode ? { read_project: routerMode === 'in-project' } : {}),
        ...(routerModel ? { models: [modelText(routerModel)] } : {}),
        notify: features?.notify_router,
        worker_messages: features?.worker_messages,
      })
      .catch((error) => {
        if (
          error instanceof PreferenceError &&
          error.code === 'unavailable' &&
          (!routerModel || routerModel.agent === 'claude')
        )
          assertClaudeAllowed(db, deviceId, 'claude');
        return preferenceFailure(error);
      });
    return { ...target, ...settings };
  }

  private checkPrepared(tx: Tx, input: CreateInput) {
    const { hostTag, deviceId, cwd, createdBy, defaults } = input;
    const project = requireLiveProject(tx, hostTag);
    if (project.deviceId !== deviceId || project.path !== cwd) throw projectChanged();
    this.checkRouter(tx, deviceId, createdBy, defaults);
  }

  private checkRouter(tx: Tx, deviceId: string, createdBy: string, defaults: CreateInput['defaults']) {
    this.assertDevice(tx, deviceId);
    assertClaudeAllowed(tx, deviceId, defaults.router.agent);
    if (defaults.router.provider === 'api') {
      const error = this.options.agentDirectory.apiReadiness(deviceId, createdBy);
      if (error) throw commandFailed(error);
    }
  }

  private publishChange(coordinatorId: string, projectId: string) {
    this.options.bus.publish([{ type: 'deck.changed', projectId, coordinatorId }]);
  }

  async reloadPreference(id: string, user: string): Promise<CoordinatorPreferenceReloadResponse> {
    this.require(id);
    const dropped = await this.coordinators.reloadPreference(id).catch(preferenceFailure);
    const next = this.require(id);
    return { rev: ++revision, summary: this.summary(next, user), meta: coordinatorMeta(this.coordinators, next), dropped };
  }

  list(user: string): CoordinatorListResponse {
    const api = this.coordinators;
    const { db } = this.options;
    const deleted = db.select({ id: projects.id }).from(projects).where(isNotNull(projects.deletedAt)).all();
    const gone = new Set(deleted.map(({ id }) => id));
    const rows = api.list().filter(({ hostTag }) => !gone.has(hostTag));
    const coordinators = coordinatorSummaries(db, api, rows, { user, marks: api.readMarks(user) });
    const time = (row: (typeof coordinators)[number]) =>
      row.state === 'ended' ? (row.lastActivityAt ?? row.createdAt) : row.lastUserAt;
    coordinators.sort(
      (a, b) =>
        Number(a.state === 'ended') - Number(b.state === 'ended') ||
        time(b).localeCompare(time(a)) ||
        a.id.localeCompare(b.id),
    );
    return { rev: ++revision, coordinators };
  }

  detail(id: string, user: string): CoordinatorDetailVNext {
    return coordinatorDetail(
      this.options.db,
      this.coordinators,
      this.options.sessions,
      this.require(id),
      ++revision,
      { user, marks: this.coordinators.readMarks(user, id) },
    );
  }

  workReportCommits(id: string, report?: CoordinatorWorkReport) {
    return readCommits(this.options.db, this.options.gateway, this.coordinators, id, report);
  }

  overview(id: string, user: string, have?: Record<string, string>, human = false) {
    const read = () => {
      const detail = this.detail(id, user);
      if (human) {
        const cards = this.confirmations.list(id);
        if (cards.length) detail.meta.toolConfirmations = cards;
        detail.summary = this.confirmations.withCount(detail.summary);
      }
      return overviewRead(detail, have);
    };
    const result = this.options.writes?.reading(read) ?? read();
    if (!have) this.coordinators.recheck(id);
    return result;
  }

  task(id: string, n: number): CoordinatorTaskDetail {
    this.require(id);
    const found = this.coordinators.tasksWithNotes(id).find((task) => task.n === n);
    if (!found) throw notFound('Task');
    const { coordinatorId: _id, ...task } = found;
    return task;
  }

  questionGroup(id: string, group: number): CoordinatorQuestionGroupDetail {
    this.require(id);
    const found = this.coordinators.questionGroup(id, group);
    if (!found) throw notFound('Question');
    return found;
  }

  cards(id: string, kind: CoordinatorCardKind): CoordinatorCardsResponse {
    this.require(id);
    return { cards: this.coordinators.cards(id, kind) };
  }

  markActive(id: string, user: string, idleMs: number): void {
    this.require(id);
    this.coordinators.markActive(id, user, new Date(this.options.now().getTime() - idleMs).toISOString());
  }

  markRead(id: string, user: string, seq: number): CoordinatorReadResponse {
    const { settledReply, hostTag } = this.require(id);
    const before = this.coordinators.readMarks(user, id).get(id)?.seq ?? 0;
    const readSeq = this.coordinators.markRead(id, user, seq);
    if (readSeq === null) throw invalidRequest('已读位置必须在第一条和最后一条消息之间。');
    // The unread mark of the row goes, on this account's other pages too.
    if (settledReply && before < settledReply.seq && readSeq >= settledReply.seq)
      this.options.bus.publish([{ type: 'deck.changed', projectId: hostTag, coordinatorId: id }], user);
    return { readSeq };
  }

  markArtifactOpened(id: string, n: number, version: number): void {
    this.require(id);
    if (!this.coordinators.markArtifactOpened(id, n, version)) throw notFound('Artifact');
  }

  markDeputySeen(id: string, user: string, seq: number): CoordinatorDeputySeenResponse {
    this.require(id);
    const deputySeenSeq = this.coordinators.markDeputySeen(id, user, seq);
    if (deputySeenSeq === null) throw invalidRequest('看过的位置必须在第一条和最后一条消息之间。');
    return { deputySeenSeq };
  }

  lookAtQuestions(id: string, group: number): CoordinatorQuestionLookResponse {
    const api = this.coordinators;
    coordinatorCommand(() => api.lookAtQuestions(id, group));
    const refs = api.questionReferences(id);
    return {
      questions: api
        .questions(id)
        .filter((q) => q.askedEntry === group)
        .map((q) => questionView(q, refs)),
    };
  }

  showQuestion(id: string, n: number): CoordinatorQuestion {
    const api = this.coordinators;
    coordinatorCommand(() => api.showQuestion(id, n));
    return questionView(api.question(id, n)!, api.questionReferences(id));
  }

  setQuestionFeedback(id: string, n: number, input: CoordinatorQuestionFeedbackInput): CoordinatorQuestion {
    const api = this.coordinators;
    coordinatorCommand(() => api.setQuestionFeedback(id, n, input));
    return questionView(api.question(id, n)!, api.questionReferences(id));
  }

  answerGroup(
    id: string,
    group: number,
    input: CoordinatorQuestionGroupAnswerInput,
    by: string,
  ): CoordinatorQuestionGroupAnswerResponse {
    const api = this.coordinators;
    const { answers, note, change } = input;
    const seq = coordinatorCommand(() => api.answerGroup(id, group, answers, by, note, change));
    return this.groupResult(id, group, seq);
  }

  cancelQuestions(
    id: string,
    group: number,
    input: CoordinatorQuestionGroupCancelInput,
  ): CoordinatorQuestionGroupCancelResponse {
    const seq = coordinatorCommand(() => this.coordinators.cancelQuestions(id, group, input.numbers, input.reason));
    return this.groupResult(id, group, seq);
  }

  private groupResult(id: string, group: number, seq: number) {
    const api = this.coordinators;
    const entry = api.entry(id, seq);
    const references = api.questionReferences(id);
    const questions = api
      .questions(id)
      .filter((q) => q.askedEntry === group)
      .map((q) => questionView(q, references));
    if (!entry || !questions.length) throw new Error(`Missing committed Question group answer ${id}/${group}`);
    return { rev: ++revision, questions, entry: entryView(api, entry) };
  }

  artifactAnnotations(id: string, key: string): CoordinatorArtifactAnnotationsResponse {
    this.require(id);
    const annotations = this.coordinators.artifactAnnotations(id, key);
    if (!annotations) throw notFound('Artifact');
    return { annotations: annotations.map(saidView) };
  }

  artifactPage(id: string, key: string): CoordinatorAcceptancePageResponse {
    this.require(id);
    const read = this.coordinators.artifactPage(id, key);
    if (!read) throw notFound('Artifact');
    return { ...read, page: pageView(read.page), said: read.said.map(saidView) };
  }

  artifactFile(id: string, key: string, path: string): ServedFile {
    const fileId = this.coordinators.artifactFileId(id, key, path);
    if (!fileId) throw new AppError(404, 'not_found', '文件不存在');
    return this.file(id, fileId);
  }

  /** A file of the Coordinator (an attachment or an Artifact's snapshot), to serve; 404 for another's. */
  file(id: string, fileId: string): ServedFile {
    this.require(id);
    const row = coordinatorFile(this.options.db, id, fileId);
    if (!row) {
      if (this.coordinators.artifactByFile(id, fileId)?.clearedAt)
        throw new AppError(410, 'artifact_cleared', '这版 Artifact 的内容已清理');
      throw new AppError(404, 'not_found', '文件不存在');
    }
    const { name, mime, size, sha256, bytes, createdAt } = row;
    return { name, mime, size, sha256, bytes, deviceId: null, path: null, modifiedAt: createdAt };
  }

  /** A file a Worker's reply mentions, as it is now on the Coordinator's device: by its number only (B3). */
  replyFile(id: string, n: number): ServedFile & { deviceId: string; path: string } {
    const row = this.require(id);
    const file = this.coordinators.replyFile(id, n);
    if (!file) throw new AppError(404, 'not_found', '文件不存在');
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    return {
      name,
      mime: typeByName(name),
      size: 0,
      sha256: null,
      bytes: null,
      deviceId: row.deviceId,
      path: file.path,
      modifiedAt: null,
    };
  }

  /**
   * With attachments (upload ids of ownerId): moved into coordinator_files in the same transaction as the words.
   * Sent again under the same sendId, the message is there: its entry is the answer, whatever happened since (its
   * uploads used up, the Coordinator ended, a takeover).
   */
  say(id: string, input: CoordinatorMessageInput, ownerId: string): CoordinatorMessageResponseVNext {
    if (
      input.shelve &&
      ((!input.shelve.on && !isBlank(input.text)) ||
        Object.keys(input).some((k) => !['text', 'shelve', 'sendId'].includes(k)))
    )
      throw new AppError(400, 'invalid_message', '搁置 Flag 时只能写附言。');
    const { text, attachments = [], ...options } = input;
    const { db, now } = this.options;
    const { hostTag } = this.require(id);
    const seq = coordinatorCommand(
      () =>
        coordinatorTransaction(db, (scope) => {
          const sent = options.sendId ? this.coordinators.sentEntry(id, options.sendId, scope.tx) : null;
          if (sent !== null) return sent;
          const taken = takeAttachments(scope.tx, id, ownerId, attachments, now());
          return this.coordinators.say(id, text, { ...options, attachments: taken, ...scope });
        }),
      options.model !== undefined || btwQuestion(text) !== null,
    );
    this.publishChange(id, hostTag);
    return this.entryCommandResponse(id, seq);
  }

  /** Before say: the directory of an archived Worker that the words bring back, when its worktree was recycled. */
  async prepareSay(id: string, { to, reactivate, sendId, shelve }: CoordinatorMessageInput): Promise<void> {
    if (shelve || !reactivate || to === undefined) return;
    this.require(id);
    // Sent again, it brings nobody back.
    if (sendId && this.coordinators.sentEntry(id, sendId) !== null) return;
    await this.coordinators.restoreWorkerWorktree(id, to);
  }

  /** The user's words at seq, not given to the Router or a Worker yet. */
  cancelMessage(id: string, seq: number): CoordinatorCancelMessageResponse {
    return this.entryCommandResponse(
      id,
      coordinatorCommand(() => this.coordinators.cancelMessage(id, seq)),
    );
  }

  archiveWorker(id: string, name: string): CoordinatorWorkerActionResponse {
    return this.entryCommandResponse(
      id,
      coordinatorCommand(() => this.coordinators.archiveWorker(id, name)),
    );
  }

  interruptWorker(id: string, name: string): CoordinatorWorkerActionResponse {
    return this.entryCommandResponse(
      id,
      coordinatorCommand(() => this.coordinators.interruptWorker(id, name)),
    );
  }

  takeOver(id: string, name: string): CoordinatorWorkerActionResponse {
    return this.entryCommandResponse(
      id,
      coordinatorCommand(() => this.coordinators.takeOver(id, name)),
    );
  }

  handBack(id: string, name: string, summary: boolean): CoordinatorWorkerActionResponse {
    return this.entryCommandResponse(
      id,
      coordinatorCommand(() => this.coordinators.handBack(id, name, summary)),
    );
  }

  private entryCommandResponse(id: string, seq: number): CoordinatorEntryCommandResponse {
    const entry = this.coordinators.entry(id, seq);
    if (!entry) throw new Error(`Missing newly added Coordinator entry ${id}/${seq}`);
    return { rev: ++revision, entry: entryView(this.coordinators, entry) };
  }

  thread(id: string, page: CoordinatorThreadQuery): CoordinatorThreadPageVNext {
    this.require(id);
    const api = this.coordinators;
    const { entries, hasBefore, hasAfter, lastSeq, stableSeq } = api.threadPage(id, page);
    const start = deckStartMetadata(this.options.db, id);
    const reads = entryReads(api, id, entries);
    return {
      rev: ++revision,
      entries: entries.map((entry) => entryPreview(api, entry, start, reads)),
      blocks: entryBlocks(api, id, entries),
      hasBefore,
      hasAfter,
      lastSeq,
      stableSeq,
    };
  }

  entry(id: string, seq: number): CoordinatorEntryResponse {
    this.require(id);
    const api = this.coordinators;
    const entry = api.entry(id, seq);
    if (!entry) throw new AppError(404, 'entry_not_found', 'Thread 条目不存在');
    const start = deckStartMetadata(this.options.db, id);
    return { rev: ++revision, entry: entryView(api, entry, undefined, start), blocks: entryBlocks(api, id, [entry]) };
  }

  /**
   * The user's own reading: nothing is left out of it as it is for the Router, what the Workers wrote in their
   * sessions is in it, and it counts no revision.
   */
  async search(id: string, input: CoordinatorSearchInput): Promise<CoordinatorSearchResponse> {
    this.require(id);
    const deck = deckStartMetadata(this.options.db, id);
    const start = deck && { seq: deck.firstSeq, userTextStart: deck.userTextStart };
    const { hits, totals, before } = await searchRequest(() => this.coordinators.search(id, input, 'user', start));
    return { hits: hits.map(searchHitView), totals, before };
  }

  block(id: string, n: number): CoordinatorBlockResponse {
    this.require(id);
    const view = this.coordinators.batch(id, n);
    if (!view) throw notFound('Thread 块');
    return { rev: ++revision, ...blockView(this.coordinators, id, view) };
  }

  workerItems(
    id: string,
    name: string,
    { session, ...page }: CoordinatorWorkerItemsQuery,
  ): CoordinatorWorkerItemsResponseVNext {
    this.require(id);
    const worker = this.coordinators.worker(id, name);
    if (!worker) throw notFound('Worker');
    const selected = worker.sessions.findLast((row) =>
      session === undefined ? row.endedAt === null : row.n === session,
    );
    if (!selected) throw notFound('Worker 会话');
    const sessionId = selected.sessionId;
    const owner = this.sessionOwner(sessionId);
    if (owner?.coordinatorId !== id || owner.who !== name || owner.n !== selected.n) throw notFound('Worker 会话');
    return { sessionId, ...this.readItems(sessionId, page) };
  }

  blindSession(sessionId: string) {
    return blindSession(this.options.db, sessionId);
  }

  sessionItems(sessionId: string, page: CoordinatorThreadQuery): ItemPage {
    if (!this.sessionOwner(sessionId)) throw notFound('会话');
    return this.readItems(sessionId, page);
  }

  sessionItem(sessionId: string, itemId: number): ItemWithDetail {
    if (!this.sessionOwner(sessionId) || this.blindSession(sessionId)) throw notFound('会话');
    const item = this.options.sessions.item(sessionId, itemId);
    if (!item) throw notFound('会话条目');
    return item as ItemWithDetail;
  }

  context(id: string) {
    const row = this.require(id);
    return contextReader(this.options.db, this.options.gateway, id, row.deviceId, row.title ?? id, this.options.now);
  }

  sessionOwner(sessionId: string): ReturnType<Coordinators['ownerOfSession']> {
    if (this.options.sessions.describe(sessionId)?.owner !== OWNER) return null;
    return this.coordinators.ownerOfSession(sessionId);
  }

  retry(id: string, user: string): CoordinatorRetryResponseVNext {
    this.require(id);
    coordinatorCommand(() => this.coordinators.retryRouter(id));
    return this.routerResponse(id, user);
  }

  interruptRouter(id: string, batch: number, user: string): CoordinatorRetryResponseVNext {
    this.require(id);
    coordinatorCommand(() => this.coordinators.interruptRouter(id, batch));
    return this.routerResponse(id, user);
  }

  setRouterSwitchThreshold(
    id: string,
    input: CoordinatorRouterThresholdInput,
    user: string,
  ): CoordinatorRetryResponseVNext {
    coordinatorCommand(() => this.coordinators.setRouterSwitchThreshold(id, input));
    return this.routerResponse(id, user);
  }

  private routerResponse(id: string, user: string): CoordinatorRetryResponseVNext {
    const row = this.require(id);
    return { rev: ++revision, summary: this.summary(row, user), router: this.router(row) };
  }

  async switchRouterModel(
    id: string,
    input: CoordinatorRouterModelInput,
    by: string,
  ): Promise<CoordinatorRouterSwitchResponse> {
    const current = this.require(id);
    if (current.status !== 'open') throw new AppError(409, 'coordinator_ended', '这个 Coordinator 已经结束');
    const { db, agentDirectory } = this.options;
    this.assertDevice(db, current.deviceId);
    if ('model' in input) {
      const { agent } = input.model;
      if (!ROUTER_AGENTS.includes(agent)) throw invalidRequest('该 Agent 还不能运行 Coordinator');
      assertClaudeAllowed(db, current.deviceId, agent);
      if (agent === 'claude' && current.defaults.router.provider === 'api') {
        const error = agentDirectory.apiReadiness(current.deviceId, current.createdBy);
        if (error) throw commandFailed(error);
      }
    }
    const { switched } = await this.coordinators
      .switchRouterModel(id, input, by)
      .catch((error) => coordinatorCommand(() => preferenceFailure(error)));
    const row = this.require(id);
    return { rev: ++revision, summary: this.summary(row, by), router: this.router(row), switched };
  }

  switchRouterSession(id: string, by: string): CoordinatorRouterSwitchResponse {
    const { switched } = coordinatorCommand(() => this.coordinators.switchRouterSession(id, by));
    const row = this.require(id);
    return { rev: ++revision, summary: this.summary(row, by), router: this.router(row), switched };
  }

  setWorkerDisplay(id: string, name: string, input: WorkerDisplayInput): WorkerDisplayResponse {
    coordinatorCommand(() => this.coordinators.setWorkerDisplay(id, name, input));
    return { worker: workerView(this.coordinators.worker(id, name)!) };
  }

  switchWorkerSession(id: string, name: string, by: string): CoordinatorWorkerSwitchResponse {
    coordinatorCommand(() => this.coordinators.switchWorkerSession(id, name, by));
    return { rev: ++revision };
  }

  /** The title first: one that is refused leaves the rest as it was. */
  update(id: string, input: UpdateCoordinatorInput, by: string): CoordinatorRenameResponse {
    const { title, quotaAlerts, autopilot, noticeMute } = input;
    // All of it or nothing: autopilot can be refused where the rest is not.
    coordinatorCommand(() =>
      coordinatorTransaction(this.options.db, (scope) => {
        if (title !== undefined) this.coordinators.rename(id, title, scope);
        if (quotaAlerts !== undefined) this.coordinators.setQuotaAlerts(id, quotaAlerts, by, scope);
        if (autopilot !== undefined) this.coordinators.setAutopilot(id, autopilot, scope);
        if (noticeMute !== undefined) this.coordinators.setNoticeMute(id, noticeMute, scope);
      }),
    );
    return this.settingsChanged(id, by);
  }

  autopilot(): AutopilotSettings {
    return this.coordinators.autopilotSettings();
  }

  setAutopilotDay({ day, was }: UpdateAutopilotDayInput): AutopilotSettings {
    coordinatorCommand(() => this.coordinators.setAutopilotDay(day, was));
    return this.autopilot();
  }

  setDeputyAlways({ on }: UpdateDeputyAlwaysInput): AutopilotSettings {
    coordinatorCommand(() => this.coordinators.setDeputyAlways(on));
    return this.autopilot();
  }

  deputyAccuracy(): DeputyAccuracy {
    return this.coordinators.deputyAccuracy();
  }

  addDeputyPassage({ text, coordinatorId, question, projectOnly }: DeputyPassageInput): DeputyPassageResponse {
    const row = this.require(coordinatorId);
    const project = projectOnly ? requireProject(this.options.db, row.hostTag).name : null;
    return {
      version: coordinatorCommand(() => this.coordinators.addDeputyPassage(coordinatorId, question, text, project)),
    };
  }

  removeDeputyPassage(version: number) {
    coordinatorCommand(() => this.coordinators.removeDeputyPassage(version));
  }

  setDeputyPreferences({ text, was }: UpdateDeputyPreferencesInput): AutopilotSettings {
    coordinatorCommand(() => this.coordinators.setDeputyPreferences(text, was));
    return this.autopilot();
  }

  deputyPrompt(): DeputyPrompt {
    return this.coordinators.deputyPrompt();
  }

  setDeputyPrompt({ text, was }: UpdateDeputyPromptInput): DeputyPrompt {
    coordinatorCommand(() => this.coordinators.setDeputyPrompt(text, was));
    return this.deputyPrompt();
  }

  setGuidelines(id: string, { lines, was }: CoordinatorGuidelinesInput, by: string): CoordinatorRenameResponse {
    coordinatorCommand(() => this.coordinators.setGuidelines(id, lines, was));
    return this.settingsChanged(id, by);
  }

  private settingsChanged(id: string, by: string): CoordinatorRenameResponse {
    const row = this.require(id);
    this.publishChange(id, row.hostTag);
    return { rev: ++revision, summary: this.summary(row, by), meta: coordinatorMeta(this.coordinators, row) };
  }
  /**
   * At start, before the Coordinators are looked at: ends each open one whose Router's current session, or an
   * active Worker's current session, is from before the sessions ran on the devices (sessions-on-device.md
   * question 10). Such a session is on no device and dead; the Thread says the upgrade ended it, and the user
   * can reopen it. Once a Coordinator: reopened, it keeps its dead Workers until its Router opens others, and a
   * later start does not end it again.
   */
  endUpgraded(legacy: (sessionId: string) => boolean): void {
    const { db, logger } = this.options;
    const open = db
      .select({ id: crdCoordinators.id })
      .from(crdCoordinators)
      .where(eq(crdCoordinators.status, 'open'))
      .all();
    for (const { id } of open) {
      const router = db
        .select({ sessionId: crdRouterSessions.sessionId })
        .from(crdRouterSessions)
        .where(and(eq(crdRouterSessions.coordinatorId, id), isNull(crdRouterSessions.endedAt)))
        .all();
      const workers = db
        .select({ sessionId: crdWorkerSessions.sessionId })
        .from(crdWorkerSessions)
        .innerJoin(
          crdWorkers,
          and(
            eq(crdWorkers.coordinatorId, crdWorkerSessions.coordinatorId),
            eq(crdWorkers.name, crdWorkerSessions.name),
          ),
        )
        .where(
          and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.status, 'active'), isNull(crdWorkerSessions.endedAt)),
        )
        .all();
      if (![...router, ...workers].some(({ sessionId }) => legacy(sessionId))) continue;
      const endedBefore = db
        .select({ seq: crdEntries.seq })
        .from(crdEntries)
        .where(
          and(
            eq(crdEntries.coordinatorId, id),
            eq(crdEntries.kind, 'system.event'),
            sql`json_extract(${crdEntries.content}, '$.event') = 'coordinator_ended'`,
            sql`json_extract(${crdEntries.content}, '$.cause') = 'system_upgrade'`,
          ),
        )
        .get();
      if (endedBefore) continue;
      this.changeLifecycle(id, 'end', 'system_upgrade');
      logger.info('a Coordinator on sessions from before the upgrade is ended', { coordinatorId: id });
    }
  }

  private changeLifecycle(id: string, action: 'end' | 'reopen', cause?: 'system_upgrade') {
    const events = coordinatorCommand(() =>
      coordinatorTransaction(this.options.db, (scope) => {
        if (action === 'end') return this.endIn(scope, id, cause);
        requireLiveProject(scope.tx, this.require(id).hostTag);
        const { at } = this.coordinators.reopen(id, scope);
        this.options.listLayout.coordinatorChanged(scope, id);
        return recordDeckLifecycle(scope.tx, id, action, at);
      }),
    );
    this.options.bus.publish(events);
  }



  /** Within the caller's transaction, which publishes what this answers once it is committed. */
  private endIn(
    scope: Parameters<Parameters<typeof coordinatorTransaction>[1]>[0],
    id: string,
    cause?: 'system_upgrade',
  ) {
    const { at } = this.coordinators.end(id, cause, scope);
    this.options.listLayout.coordinatorChanged(scope, id);
    return recordDeckLifecycle(scope.tx, id, 'end', at);
  }

  /** Ends all of them in the transaction that deletes their Project: all or none. */
  endWithProject(scope: Parameters<Parameters<typeof coordinatorTransaction>[1]>[0], ids: readonly string[]) {
    return coordinatorCommand(() => ids.flatMap((id) => this.endIn(scope, id)));
  }

  lifecycle(id: string, action: 'end' | 'reopen', user: string): CoordinatorLifecycleResponse {
    this.changeLifecycle(id, action);
    const row = this.require(id);
    const meta = coordinatorMeta(this.coordinators, row);
    return { rev: ++revision, summary: this.summary(row, user), meta, router: this.router(row) };
  }

  async reopen(id: string, user: string): Promise<CoordinatorLifecycleResponse> {
    requireLiveProject(this.options.db, this.require(id).hostTag);
    await this.coordinators.restoreWorktrees(id);
    return this.lifecycle(id, 'reopen', user);
  }

  updated(id: string): CoordinatorUpdatedEvent | null {
    const row = this.coordinators.get(id);
    return row ? { type: 'coordinator.updated', rev: ++revision, summary: this.summary(row) } : null;
  }

  private summary(row: ReturnType<CoordinatorService['require']>, user?: string): CoordinatorSummary {
    // coordinator.updated is broadcast to every login. Never put a user's private cursor on it.
    const reader = user === undefined ? null : { user, marks: this.coordinators.readMarks(user, row.id) };
    return coordinatorSummaries(this.options.db, this.coordinators, [row], reader)[0]!;
  }

  private router(row: ReturnType<CoordinatorService['require']>) {
    return coordinatorRouter(
      this.options.db,
      this.coordinators,
      this.options.sessions,
      row,
      this.coordinators.threadState(row.id).pendingCount,
    );
  }

  private readItems(sessionId: string, page: CoordinatorThreadQuery): ItemPage {
    if (this.blindSession(sessionId)) throw notFound('会话');
    // Sessions returns the shared ItemPage shape with item JSON typed as records.
    return this.options.sessions.items(sessionId, page) as ItemPage;
  }

  private require(id: string) {
    const row = this.coordinators.get(id);
    if (!row) throw notFound('Coordinator');
    return row;
  }

  private assertDevice(tx: Tx, deviceId: string): void {
    const { gateway } = this.options;
    if (!gateway.isOnline(deviceId)) throw commandFailed({ code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
    // 放开非主机设备时要同时提供向主机写入全局 coordinator.yaml 的通道。
    if (!gateway.isLoopback(deviceId))
      throw new AppError(422, 'coordinator_device_not_local', '当前 Coordinator 只支持 Server 所在的设备');
    if (!deviceHome(tx, deviceId))
      throw new AppError(422, 'coordinator_device_home_unknown', '设备没有报告 Vibench 根目录或 HOME');
  }
}

function coordinatorCommand<T>(run: () => T, sideQuestion = false): T {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof CoordinatorsError)) throw error;
    if (sideQuestion && error.code === 'invalid_message') throw new AppError(400, 'invalid_message', error.message);
    switch (error.refusal) {
      case 'coordinator_ended':
        throw new AppError(409, 'coordinator_ended', error.message);
      case 'worker_not_found':
        throw notFound('Worker');
      case 'message_not_found':
        throw new AppError(404, 'entry_not_found', '没有这条消息');
      case 'flag_not_found':
        throw notFound('Flag');
      case 'flag_not_waiting':
      case 'flag_not_shelved':
        throw new AppError(409, error.refusal, error.message);
      case 'invalid_review':
        throw new AppError(400, 'invalid_message', error.message);
      case 'review_not_open':
        throw new AppError(409, error.refusal, '这个文件已经不在等你审阅');
      case 'switch_refused':
        throw new AppError(409, 'coordinator_switch_refused', error.message);
      case 'router_threshold_changed':
        throw new AppError(409, error.refusal, error.message);
      case 'autopilot_day_changed':
      case 'deputy_preferences_changed':
      case 'deputy_prompt_changed':
        throw new AppError(409, error.refusal, error.message);
      case 'guidelines_changed':
        throw new AppError(409, error.refusal, '这些 Guidelines 刚在别处改过');
      case 'pin_archived':
        throw new AppError(409, 'worker_archived', '已归档，不能置顶');
      case 'deputy_unavailable':
        throw new AppError(409, error.refusal, '没有能运行 deputy 的模型，autopilot 没有打开');
      case 'worker_last_implementer':
        throw new AppError(
          409,
          'coordinator_worker_last_implementer',
          `它是 ${error.message} 的唯一执行者，请先让 Coordinator 安排其他 Worker 接手或结束任务。`,
        );
      case 'worker_archived':
      case 'worker_settling':
      case 'worktree_unavailable':
      case 'worker_not_working':
      case 'worker_taken_over':
      case 'takeover_changed':
      case 'nothing_to_hand_back':
      case 'message_already_sent':
      case 'message_not_sent':
      case 'router_not_processing':
        throw new AppError(409, `coordinator_${error.refusal}`, error.message);
    }
    switch (error.code) {
      case 'not_found':
        throw notFound('Coordinator');
      case 'question_not_found':
        throw notFound('Question');
      case 'question_not_open':
        throw new AppError(409, 'question_not_open', error.message);
      case 'invalid_answer':
      case 'invalid_defaults':
      case 'invalid_worker_display':
      case 'invalid_router_threshold':
      case 'invalid_title':
      case 'invalid_deputy_preferences':
      case 'invalid_guidelines':
      case 'invalid_message':
        throw invalidRequest(error.message);
      case 'invalid_deputy_prompt':
        throw new AppError(400, error.code, error.message);
      // The page works the time out by its own clock.
      case 'invalid_notice_mute':
        throw invalidRequest('选的时间已经过了，请核对这台设备的时间');
      case 'coordinator_not_ended':
        throw new AppError(409, 'coordinator_not_ended', error.message);
      case 'not_allowed':
        throw new AppError(409, 'coordinator_retry_refused', error.message);
      default:
        throw error;
    }
  }
}

async function searchRequest<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof RangeError) throw invalidRequest('搜索的条件或位置无效，请重新搜索');
    throw error;
  }
}

function preferenceFailure(error: unknown): never {
  if (!(error instanceof PreferenceError)) throw error;
  const codes = {
    missing: [404, 'coordinator_preference_missing'],
    invalid: [422, 'coordinator_preference_invalid'],
    unavailable: [422, 'coordinator_model_unavailable'],
    ended: [409, 'coordinator_ended'],
    offline: [503, 'dispatcher_offline'],
  } as const;
  const [status, code] = codes[error.code];
  throw new AppError(status, code, error.userMessage);
}

function deviceHome(tx: Tx, deviceId: string): string | null {
  const row = tx
    .select({ home: devices.home, vibenchHome: devices.vibenchHome })
    .from(devices)
    .where(eq(devices.id, deviceId))
    .get();
  return row ? vibenchHomeOf(row) : null;
}
