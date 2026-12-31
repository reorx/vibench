import type { SetupGuideAction } from '@vibench/http';
import { storeTurnReport } from '../report-fixture.ts';
import type { SaveAgentPresetInput } from '@/lib/api/types.ts';
import { type ApiClient, ApiError, type ItemsQuery, OutcomeUnknownError } from '@/lib/api/client.ts';
import type {
  CoordinatorGuidelinesInput,
  CoordinatorQuestionFeedbackInput,
  CoordinatorQuestionGroupAnswerInput,
  DeputyPassageInput,
  AgentSelection,
  Category,
  CoordinatorMessageReview,
  CoordinatorModelChoice,
  CoordinatorRef,
  CreateSessionInput,
  Device,
  DeviceAgent,
  CancelIssueInput,
  Issue,
  IssueActivity,
  IssueInput,
  UpdateIssueInput,
  DeckStartInput,
  IssueItem,
  IssueItemVersion,
  Item,
  RebaseIssueInput,
  Project,
  PushEvent,
  RequestBody,
  RequestItem,
  SaveSessionTemplateInput,
  SaveFollowUpAgentSettingsInput,
  SaveClaudeRuntimeSettingsInput,
  DayPart,
  SaveAppearanceInput,
  SaveDeckLayoutInput,
  SaveSideAgentSettingsInput,
  Session,
  StartIssueInput,
  UpdateCoordinatorInput,
} from '@/lib/api/types.ts';
import { currentSelection } from '@/lib/agent-picker.ts';
import type { NoticeDisplay } from '@/lib/push-notice.ts';
import type { EventSourceLike } from '@/lib/stream.ts';
import { fixtureRequest } from '../agent-fixtures.ts';
import { categoryTypeFor, countTurns } from '../fixtures.ts';
import { ANONYMOUS_CALLS, passkeyLoginHere } from './account.ts';
import { itemAdded, itemChanged, sessionChanged, versionChanged } from './activities.ts';
import { claimVersion, recordedArtifacts } from './files.ts';
import { type IssueChanges, withChanges } from '../issue-changes.ts';
import type { PlayedSound } from './sound.ts';
import { streamAdmitted, versionsOf } from './version.ts';
import type {
  DeviceWrite,
  ExecutedPlan,
  PasskeyCall,
  PushBrowserCall,
  PushCall,
  WebAuthnCall,
  Failure,
  HeldIssueItem,
  HeldVersion,
  ReceivedDecision,
  ReceivedReview,
  VersionRef,
  World,
} from './world.ts';

/** How long a read takes; long enough to see the order things arrive in. */
const LATENCY_MS = 40;
const PING_MS = 15_000;
/** As the server's: a connection pushes at most this many sessions' timelines. */
const STREAM_SESSION_LIMIT = 32;
/** Each push connection's id, said in its ready. */
let streamCount = 0;

/**
 * Everything the pretend server holds for one story, in one place: the world, what came in, the
 * push connections, the timers of what is still to happen and the held responses. `reset` starts
 * all of it over for the next story. The calls (projects.ts, sessions.ts, questions.ts, plans.ts)
 * change the world through the writes at the end, which push each change the way the server does;
 * a story changes it with `quietly` and tells the page with `push`.
 */
export class Stage {
  world: World;
  /** Every text sent to claude, exactly as received: first messages, messages, texts sent with a resume. */
  readonly received: string[] = [];
  readonly deckStarts: DeckStartInput[] = [];
  /** Every save of the pins or of the projects' order, exactly as received, failed ones included. */
  readonly layoutWrites: SaveDeckLayoutInput[] = [];
  /** Every decision on a permission request, exactly as received, failed ones included. */
  readonly receivedDecisions: ReceivedDecision[] = [];
  /** Every draft of a version's review saved (PUT …/review), exactly as received, failed ones included. */
  readonly receivedReviews: ReceivedReview[] = [];
  /** Every review sent to claude (POST …/revise), exactly as received, failed ones included. */
  readonly receivedRevisions: ReceivedReview[] = [];
  /** Every plan the user asked to execute, failed ones included. */
  readonly executed: ExecutedPlan[] = [];
  /** Every start of an issue (POST …/start) with its body when it had one, failed ones included. */
  readonly starts: Array<{ issueId: string; input?: StartIssueInput }> = [];
  /** The session of every 继续 after the usage limit (POST …/continue), refused and failed ones included. */
  readonly continues: string[] = [];
  /** Every 确认通过 and 取消 (POST …/accept, …/cancel) with its body, refused ones included. */
  readonly ends: Array<{ issueId: string; outcome: 'done' | 'cancelled'; input: CancelIssueInput }> = [];
  /** Every rebase (POST …/rebase) with its body, refused and failed ones included. */
  readonly rebases: Array<{ issueId: string; input: RebaseIssueInput }> = [];
  /** Every refresh, fast-forward, rebuild and recycle of a worktree, refused and failed ones included. */
  readonly worktreeCalls: Array<{
    call: 'refresh' | 'fast_forward' | 'rebuild' | 'recycle';
    issueId: string;
    force?: boolean;
  }> = [];
  /** Every save (with the content exactly as received) and reset of a prompt, refused and failed ones included. */
  readonly promptWrites: Array<{ call: 'save' | 'reset'; key: string; content?: string }> = [];
  /** Every preview of a prompt with its body, refused and failed ones included. */
  readonly promptPreviews: Array<{ key: string; content: string; issueId?: string }> = [];
  /** The session of every 取消自动继续 (POST …/auto-continue/cancel), refused and failed ones included. */
  readonly autoContinueCancels: string[] = [];
  /** Every new session (POST /api/issues/:id/sessions) with its body exactly as received, refused and failed ones included. */
  readonly sessionCreates: Array<{ issueId: string; input: CreateSessionInput }> = [];
  readonly sessionDeletes: string[] = [];
  /** Every deletion of a plan (DELETE /api/issues/:id/items/:itemId), refused and failed ones included. */
  readonly deletedPlans: Array<{ issueId: string; itemId: string }> = [];
  /** The files deleted with their batch: their addresses are still made, as the server's are; reading them is 404. */
  readonly goneFiles = new Set<string>();
  readonly sessionClears: string[] = [];
  /** Every write of a session template, with the body exactly as received, refused and failed ones included. */
  readonly templateWrites: Array<
    | { call: 'create'; input: SaveSessionTemplateInput }
    | { call: 'update'; id: string; input: SaveSessionTemplateInput }
    | { call: 'delete'; id: string }
  > = [];
  /** Every save of the side agent's model with its body exactly as received, refused and failed ones included. */
  readonly sideAgentWrites: SaveSideAgentSettingsInput[] = [];
  /** How many times the presets were read (GET /api/agent-presets): saving one makes every picker read them again. */
  presetReads = 0;
  /** Every save, use, removal and restore of a preset with its body exactly as received, refused and failed ones included. */
  readonly presetWrites: Array<
    { call: 'save'; input: SaveAgentPresetInput } | { call: 'use' | 'delete' | 'restore'; id: string }
  > = [];
  /** Every save of a follow-up's default on the prompts page with its body exactly as received, refused and failed ones included. */
  readonly followUpAgentWrites: SaveFollowUpAgentSettingsInput[] = [];
  /** Every save of the account's Claude runtime (Agents 页) with its body exactly as received, refused and failed ones included. */
  readonly claudeRuntimeWrites: SaveClaudeRuntimeSettingsInput[] = [];
  /** Every save of the account's appearance (外观) with its body exactly as received, refused and failed ones included. */
  readonly appearanceWrites: SaveAppearanceInput[] = [];
  /** Every save of the working hours, of what the user wrote for the deputy, and of whether it looks at each Question. */
  readonly autopilotWrites: (
    | { day: DayPart[] }
    | { text: string }
    | { prompt: string }
    | { passage: DeputyPassageInput }
    | { removed: number }
    | { always: boolean }
  )[] = [];
  /** The issue of every cancelled request for a follow-up (DELETE …/follow-up-request), refused and failed ones included. */
  readonly followUpCancels: string[] = [];
  /** The file of every read of the start of a text file (…/files/:fileId), refused and failed ones included. */
  readonly fileReads: string[] = [];
  /** The file of every read of how a submitted file stands now (…/files/:fileId/state), refused and failed ones included. */
  readonly fileStateReads: string[] = [];
  /** The sessions whose summary file is being read again (summaries.ts): a refresh meanwhile does nothing. */
  readonly summaryReads = new Set<string>();
  /** Issue write bodies at API entry, including attempts whose response fails. */
  readonly receivedIssueWrites: Array<{
    method: 'createIssue' | 'updateIssue';
    id: string;
    input: IssueInput | UpdateIssueInput;
    start?: boolean;
  }> = [];
  /** Every attachment upload at API entry (name and size as the browser gave them), failed ones included. */
  readonly receivedUploads: Array<{
    name: string;
    width: number | null;
    height: number | null;
    size: number;
    type: string;
  }> = [];
  /** Add-project bodies at API entry, including failed attempts, for device-routing stories. */
  readonly receivedProjects: Array<Parameters<ApiClient['addProject']>[0]> = [];
  deviceReads = 0;
  /** The reads of a device's agents and models, those that ask the device itself (`refresh`) told apart. */
  readonly agentReads: { refresh: boolean }[] = [];
  /** Every decision on 设置向导 at API entry, failed ones included. */
  readonly setupDecisions: SetupGuideAction[] = [];
  /** Every write to a device at API entry (SSH address, check, removal, access, pairing), failed ones included. */
  readonly deviceWrites: DeviceWrite[] = [];
  logoutCalls = 0;
  /** Every passkey call at API entry (logging in, registering, renaming, deleting, making a link), failed ones included. */
  readonly passkeyCalls: PasskeyCall[] = [];
  /** Every use of the system's passkey sheet (account.ts's `fakeWebAuthn`), failed ones included. */
  readonly webauthnCalls: WebAuthnCall[] = [];
  /** Every Web Push call at API entry (subscribing, renaming, removing, a test), failed ones included. */
  readonly pushCalls: PushCall[] = [];
  /** Every use of this browser's Web Push (push.ts's `fakePushClient`): subscribing and dropping it. */
  readonly pushBrowserCalls: PushBrowserCall[] = [];
  /** What the server sent to a device: 通知已开启 to a new one, a test. */
  readonly pushSent: Array<{ subscriptionId: string; kind: 'enabled' | 'test' }> = [];
  /** What the page told the service worker of this device's notifications, in order: on (true) or off. */
  readonly noticeMarks: boolean[] = [];
  /** The system notifications the page showed by itself, and the sounds it played (sound.ts). */
  readonly shown: NoticeDisplay[] = [];
  readonly sounds: PlayedSound[] = [];
  /** The page has the microphone (notification-sounds.ts). */
  microphoneOn = false;
  notificationSoundsMade = 1;
  readonly streamUrls: string[] = [];
  readonly timelineReads: Array<{ sessionId: string; query: ItemsQuery }> = [];
  /** Every Thread page read, in order (coordinators.ts). */
  readonly threadReads: Array<{ id: string; query: { after?: number; before?: number; limit?: number } }> = [];
  /** The sessions whose context was counted, in order (coordinators.ts). */
  readonly contextReads: string[] = [];
  /** Every Coordinator command at API entry, failed ones included, its words exactly as given (`create`: the project's id). */
  readonly coordinatorWrites: Array<{
    call: string;
    id: string;
    text?: string;
    group?: number;
    seq?: number;
    batch?: number;
    note?: string;
    answers?: CoordinatorQuestionGroupAnswerInput['answers'];
    feedback?: CoordinatorQuestionFeedbackInput;
    provider?: string;
    routerMode?: string;
    name?: string;
    via?: string;
    reactivate?: boolean;
    quotaAlerts?: boolean;
    autopilot?: UpdateCoordinatorInput['autopilot'];
    noticeMute?: UpdateCoordinatorInput['noticeMute'];
    guidelines?: CoordinatorGuidelinesInput;
    /** The names of the uploads sent with the words, when there are any. */
    files?: string[];
    /** What the words point at, when they do. */
    refs?: CoordinatorRef[];
    /** What they do with files the user was asked to review. */
    review?: CoordinatorMessageReview[];
    /** The Flag they report as handled. */
    handled?: string;
    /** What a question on the side is to be answered by, when not by the usual one. */
    model?: CoordinatorModelChoice;
    shelve?: { flag: string; on: boolean };
  }> = [];
  private readonly heldResponses = new Map<keyof ApiClient, Array<(failure?: Failure) => void>>();
  private readonly sources = new Set<FakeEventSource>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly sessionTimers = new Map<string, Set<ReturnType<typeof setTimeout>>>();
  coordinatorElapsed = 0;
  private lastTime = 0;
  private nextId = 1;

  constructor(world: World) {
    this.world = world;
    this.world.activities ??= [];
  }

  /** Starts over with a copy of the world: nothing from the story before stays. */
  reset(world: World): void {
    this.streamUrls.length = 0;
    this.timelineReads.length = 0;
    this.threadReads.length = 0;
    this.contextReads.length = 0;
    this.coordinatorWrites.length = 0;
    this.logoutCalls = 0;
    this.passkeyCalls.length = 0;
    this.webauthnCalls.length = 0;
    this.pushCalls.length = 0;
    this.pushBrowserCalls.length = 0;
    this.pushSent.length = 0;
    this.noticeMarks.length = 0;
    this.shown.length = 0;
    this.sounds.length = 0;
    this.microphoneOn = false;
    this.notificationSoundsMade = 1;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.sessionTimers.clear();
    // Its times go on from now: a story before may have run its clock ahead (storybook/clock.ts).
    this.lastTime = 0;
    this.coordinatorElapsed = 0;
    for (const source of this.sources) source.close();
    this.world = structuredClone(world);
    this.world.activities ??= [];
    this.received.length = 0;
    this.receivedDecisions.length = 0;
    this.receivedReviews.length = 0;
    this.receivedRevisions.length = 0;
    this.executed.length = 0;
    this.starts.length = 0;
    this.continues.length = 0;
    this.ends.length = 0;
    this.rebases.length = 0;
    this.worktreeCalls.length = 0;
    this.promptWrites.length = 0;
    this.promptPreviews.length = 0;
    this.autoContinueCancels.length = 0;
    this.sessionCreates.length = 0;
    this.sessionDeletes.length = 0;
    this.deletedPlans.length = 0;
    this.goneFiles.clear();
    this.sessionClears.length = 0;
    this.templateWrites.length = 0;
    this.sideAgentWrites.length = 0;
    this.presetReads = 0;
    this.presetWrites.length = 0;
    this.followUpAgentWrites.length = 0;
    this.claudeRuntimeWrites.length = 0;
    this.appearanceWrites.length = 0;
    this.autopilotWrites.length = 0;
    this.followUpCancels.length = 0;
    this.fileReads.length = 0;
    this.fileStateReads.length = 0;
    this.summaryReads.clear();
    this.receivedIssueWrites.length = 0;
    this.deckStarts.length = 0;
    this.layoutWrites.length = 0;
    this.receivedUploads.length = 0;
    this.receivedProjects.length = 0;
    this.deviceReads = 0;
    this.agentReads.length = 0;
    this.deviceWrites.length = 0;
    this.setupDecisions.length = 0;
    this.heldResponses.clear();
    const ids = Object.values(this.world.items).flatMap((items) => items.map((item) => item.id));
    this.nextId = Math.max(0, ...ids) + 1;
    // A scene that changed its timeline after it was built still counts its turns as the server does.
    countTurns(this.world);
  }

  /**
   * Changes the world without telling anyone, as when a push is lost or something happened on
   * another device while this one was away: the page finds out when it next asks or acts.
   */
  quietly(change: (world: World) => void): void {
    change(this.world);
  }

  /** Work and its pushes have finished, but the story has not released the HTTP response. */
  responseHeld(call: keyof ApiClient): boolean {
    return Boolean(this.heldResponses.get(call)?.length);
  }

  releaseResponse(call: keyof ApiClient, failure?: Failure): void {
    const release = this.heldResponses.get(call)?.shift();
    if (!release) throw new Error(`No held response for ${call}`);
    release(failure);
  }

  /** Pushes an item of an issue as it stands now, e.g. the push that follows a change made quietly. */
  pushIssueItem(itemId: string): void {
    const item = this.world.issueItems.find((held) => held.id === itemId);
    if (!item) throw notFound();
    this.push({ type: 'issue.item.updated', issueId: item.issueId, item: structuredClone(this.itemView(item)) });
  }

  /**
   * A push connection. One whose address does not carry the versions the server has is refused
   * (409), as the server does; the browser cannot read why and gives up on it.
   */
  createEventSource = (url: string): EventSourceLike => {
    this.streamUrls.push(url);
    const opening = !streamAdmitted(this, url) ? 'refused' : this.world.stream === 'open' ? 'open' : 'connecting';
    const source = new FakeEventSource(url, opening, versionsOf(this), () => this.sources.delete(source));
    this.sources.add(source);
    return source;
  };

  /**
   * The server comes back from an upgrade with these versions: every push connection is dropped,
   * as a restart drops them, and the page finds out when it reconnects or next asks.
   */
  upgrade(versions: unknown): void {
    this.world.versions = versions;
    for (const source of [...this.sources]) source.fail();
  }

  /**
   * PUT /api/stream/:streamId/sessions: the open connection of that id pushes these sessions'
   * timelines from now on (none other than a connection of this page is there to find).
   */
  changeStreamSessions(streamId: string, sessionIds: string[]): { sessionIds: string[] } {
    if (sessionIds.length > STREAM_SESSION_LIMIT)
      throw apiError({ status: 400, code: 'invalid_request', message: '订阅的会话太多' });
    const source = [...this.sources].find((held) => held.streamId === streamId && held.readyState === 1);
    if (!source) throw apiError({ status: 404, code: 'stream_not_found', message: '推送连接不存在' });
    source.sessionIds = [...new Set(sessionIds)];
    return { sessionIds: source.sessionIds };
  }

  /** An open push connection pushes this session's timeline. */
  subscribed(sessionId: string): boolean {
    return [...this.sources].some((source) => source.readyState === 1 && source.sessionIds.includes(sessionId));
  }

  /** Sends a push to every open connection; timeline items only to those subscribed to the session. */
  push(event: PushEvent): void {
    for (const source of this.sources) {
      if ('sessionId' in event && !source.sessionIds.includes(event.sessionId)) continue;
      source.deliver(event);
    }
  }

  // ---- answering a call ----

  /**
   * Runs a call after a short wait (`ms`, for a call the server answers only once its work is done),
   * unless the world says it answers otherwise.
   */
  answer<T>(call: keyof ApiClient, work: () => T, ms?: number): Promise<T> {
    const answer = this.world.answers[call];
    if (answer && 'hang' in answer) return new Promise(() => undefined);
    return new Promise((resolve, reject) => {
      this.later(
        answer && 'delayMs' in answer ? answer.delayMs : (ms ?? (call === 'moveIssue' ? 300 : LATENCY_MS)),
        () => {
          if (answer && 'fail' in answer) return reject(apiError(answer.fail));
          // The passkey this page logged in with was deleted: its login is gone with it (account.ts).
          // A login gone (deleted with its passkey), or a passkey login at the Mac's own entrance, which
          // takes the password only (decision 41): either way none.
          if ((this.world.loggedOut || passkeyLoginHere(this.world)) && !ANONYMOUS_CALLS.has(call)) {
            return reject(apiError({ status: 401, code: 'unauthorized', message: '请先登录' }));
          }
          try {
            const done = work();
            // A copy: what the web holds must not change when the world does.
            const result = structuredClone(done);
            if (answer && 'holdResponse' in answer) {
              const held = this.heldResponses.get(call) ?? [];
              held.push((failure) => (failure ? reject(apiError(failure)) : resolve(result)));
              this.heldResponses.set(call, held);
            } else resolve(result);
          } catch (error) {
            reject(error);
          }
        },
      );
    });
  }

  /** Later with every call, like the server's updatedAt: two changes never share a time. */
  now(after?: string): string {
    this.lastTime = Math.max(Date.now(), this.lastTime + 1, after ? Date.parse(after) + 1 : 0);
    return new Date(this.lastTime).toISOString();
  }

  /** The number of the next thing made: an issue, a session, a timeline item… */
  newId(): number {
    return this.nextId++;
  }

  /**
   * A new session's id, numbered as anything made, past the ids the world's sessions have: a scene's
   * own (ses_1…) are not counted from, so two sessions never share one.
   */
  newSessionId(): string {
    const taken = new Set(this.world.issues.flatMap((issue) => this.sessionsOf(issue).map((session) => session.id)));
    for (;;) {
      const id = `ses_${this.newId()}`;
      if (!taken.has(id) && !(id in this.world.items)) return id;
    }
  }

  /** The number the next thing made will get, e.g. to name a tool call after its own timeline item. */
  peekId(): number {
    return this.nextId;
  }

  wait(): Promise<void> {
    return new Promise((resolve) => this.later(LATENCY_MS, resolve));
  }

  later(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }

  /** Agent work belongs to a session and stops when it is interrupted or ended. */
  laterFor(sessionId: string, ms: number, run: () => void): void {
    const timers = this.sessionTimers.get(sessionId) ?? new Set<ReturnType<typeof setTimeout>>();
    this.sessionTimers.set(sessionId, timers);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      timers.delete(timer);
      if (!timers.size) this.sessionTimers.delete(sessionId);
      run();
    }, ms);
    this.timers.add(timer);
    timers.add(timer);
  }

  cancelSessionWork(sessionId: string): void {
    for (const timer of this.sessionTimers.get(sessionId) ?? []) {
      clearTimeout(timer);
      this.timers.delete(timer);
    }
    this.sessionTimers.delete(sessionId);
  }

  // ---- finding things: 404 when they are not there ----

  /** A device that is not removed. */
  device(deviceId: string): Device {
    const device = this.world.devices.find((held) => held.id === deviceId && !held.removed);
    if (!device) throw notFound();
    return device;
  }

  /** A device as the server lists, pushes and patches it: with its agents, which its details hold. */
  deviceView(device: Device): Device {
    const monitor = this.world.monitors?.[device.id]?.monitor;
    return {
      ...device,
      agents: this.world.deviceDetails?.[device.id]?.agents ?? [
        unknownAgent('claude'),
        unknownAgent('codex'),
        unknownAgent('agy'),
        unknownAgent('pi'),
      ],
      processes: monitor
        ? {
            count: monitor.processes.length,
            rssBytes: monitor.processes.reduce((sum, row) => sum + row.rssBytes, 0),
            unattributed: monitor.unattributed.length,
          }
        : device.processes,
    };
  }

  /** Every one but the deleted. */
  liveProjects(): Project[] {
    return this.world.projects.filter((project) => !project.deletedAt);
  }

  project(projectId: string): Project {
    const project = this.world.projects.find((held) => held.id === projectId);
    if (!project) throw notFound();
    return project;
  }

  checkRevision(issue: Issue, expected: string) {
    if (!expected) throw apiError({ status: 400, code: 'invalid_request', message: '请提供 Issue 版本' });
    if (issue.revision !== expected)
      throw apiError({ status: 409, code: 'issue_edit_conflict', message: 'Issue 已更新，请重新读取后再提交' });
  }

  firstCategory(projectId: string, type: string): Category {
    const category = this.world.categories
      .filter((c) => c.projectId === projectId && c.type === type)
      .sort((a, b) => a.position - b.position)[0];
    if (!category) throw notFound();
    return category;
  }

  issue(issueId: string): Issue {
    const issue = this.world.issues.find((held) => held.id === issueId);
    if (!issue) throw notFound();
    return issue;
  }

  session(sessionId: string): Session {
    const session = this.findSession(sessionId);
    if (!session) throw notFound();
    return session;
  }

  /** An issue's sessions may be listed in `sessions`; the newest is `session` either way. */
  findSession(sessionId: string): Session | undefined {
    for (const issue of this.world.issues) {
      const found = this.sessionsOf(issue).find((held) => held.id === sessionId);
      if (found) return found;
    }
    return undefined;
  }

  sessionsOf(issue: Issue): Session[] {
    const listed = issue.run.sessions;
    return issue.run.session && !listed.some((s) => s.id === issue.run.session!.id)
      ? [...listed, issue.run.session]
      : listed;
  }

  items(sessionId: string): Item[] {
    const items = this.world.items[sessionId];
    if (!items) throw notFound();
    return items;
  }

  /** The version the address names, or 404: an item of another issue and a number that is not one count as missing. */
  version({ issueId, itemId, version }: VersionRef): HeldVersion {
    this.issue(issueId);
    const item = this.world.issueItems.find((held) => held.id === itemId && held.issueId === issueId);
    const held = item?.versions.find((one) => one.version === version);
    if (!held) throw notFound();
    return held;
  }

  itemOf(version: HeldVersion): HeldIssueItem {
    const item = this.world.issueItems.find((held) => held.id === version.issueItemId);
    if (!item) throw notFound();
    return item;
  }

  /** The request that brought the version. */
  requestOf(version: HeldVersion): RequestItem {
    const item = this.world.items[version.sessionId ?? '']?.find(
      (held): held is RequestItem => held.kind === 'request' && (held as RequestItem).requestId === version.requestId,
    );
    if (!item) throw notFound();
    return item;
  }

  // ---- how the server shows the versions of a plan ----

  /**
   * What the user did with the version, or else how its request stands: a request answered without
   * a decision was answered while the server was restarting (closed). A state of the request the
   * server's rule does not name is passed on as it is. An artifact's version waits on no one: closed.
   */
  stateOf(version: HeldVersion): IssueItemVersion['state'] {
    if (version.decision === 'revise') return 'revised';
    if (version.decision === 'execute') return 'executed';
    // A plan's version outlives the session that submitted it: nothing decided, it waits still.
    if (version.requestId === null) return this.itemOf(version).type === 'plan' ? 'pending' : 'closed';
    const { state } = this.requestOf(version);
    return state === 'answered' ? 'closed' : state;
  }

  /** As the server shows it: `sessionReadOnly` follows the session that submitted it, as factsOf says. */
  versionView(version: HeldVersion): IssueItemVersion {
    const { content: _content, ...listed } = version;
    const source = version.sessionId === null ? undefined : this.findSession(version.sessionId);
    const sessionReadOnly = version.sessionReadOnly || source?.readOnly != null;
    return { ...listed, sessionReadOnly, state: this.stateOf(version) };
  }

  itemView(item: HeldIssueItem): IssueItem {
    const { lastVersion: _kept, ...shown } = item;
    return { ...shown, versions: item.versions.map((version) => this.versionView(version)) };
  }

  // ---- changes, each pushed the way the server pushes it ----

  /** Changes a device (or adds one) and pushes it, the list's shape only, as the server does. */
  /**
   * The new Mac ran the install command: the pairing code (the newest made, unless named) is used by
   * `deviceId`. Nothing is pushed: the page reads the code's status. The device itself shows up with
   * setDevice.
   */
  redeemPairing(deviceId: string, pairingId?: string): void {
    const pairings = this.world.pairings ?? [];
    const status = pairingId === undefined ? pairings.at(-1) : pairings.find((held) => held.id === pairingId);
    if (!status) throw new Error(`No pairing code ${pairingId ?? 'made yet'}`);
    Object.assign(status, { usedAt: this.now(), deviceId });
  }

  setDevice(device: Device, changes: Partial<Device> = {}): void {
    Object.assign(device, changes);
    if (!this.world.devices.includes(device)) this.world.devices.push(device);
    this.push({ type: 'device.updated', device: structuredClone(this.deviceView(device)) });
  }

  /** The status and the merge marker (`toMergeAt`) decide the category together, as the server's setIssueStatus. */
  setIssue(issue: Issue, changes: IssueChanges): void {
    const own = Object.keys(changes).some((key) => key !== 'run' && key !== 'board');
    const run = changes.run ?? {};
    // An external close never ends the execution. A later run update cannot undo that decision.
    if (changes.state !== undefined && changes.endedAt !== undefined && run.endedAt === undefined)
      changes = { ...changes, run: { ...run, endedAt: issue.run.endedAt } };
    if (issue.state !== 'open' && changes.state === undefined && run.status !== undefined)
      changes = { ...changes, state: issue.state, endedAt: issue.endedAt, run: { endedAt: issue.run.endedAt, ...run } };
    if (run.status !== undefined || run.toMergeAt !== undefined || changes.state !== undefined) {
      const type = this.world.categories.find(
        (c) => c.id === (changes.board?.categoryId ?? issue.board.categoryId) && c.projectId === issue.projectId,
      )?.type;
      const status = run.status ?? issue.run.status;
      const toMerge = (run.toMergeAt === undefined ? issue.run.toMergeAt : run.toMergeAt) !== null;
      const state = withChanges(issue, changes).state;
      const allowed = ['draft', 'done', 'cancelled'].includes(status)
        ? state === 'open'
          ? ['backlog', 'todo']
          : ['done']
        : [categoryTypeFor(status, toMerge)];
      if (!type || !allowed.includes(type))
        changes = { ...changes, board: { categoryId: this.firstCategory(issue.projectId, allowed[0]!).id } };
    }
    // The issue's own `updatedAt` moves with its own fields only; the view's revision with any change.
    const now = this.now(issue.revision);
    Object.assign(issue, withChanges(issue, { ...changes, ...(own && { updatedAt: now }), revision: now }));
    this.push({ type: 'issue.updated', issue: structuredClone(issue) });
  }

  setSession(session: Session, changes: Partial<Session>): void {
    const previous = { ...session };
    Object.assign(session, changes, { updatedAt: this.now() });
    // An older session's question waits for the user as the main session's does; nobody waits on an ended issue.
    const issue = this.issue(session.issueId);
    Object.assign(
      session,
      issue.run.status === 'done' || issue.run.status === 'cancelled'
        ? { waitingForUser: null, waitingRequestId: null }
        : fixtureWaiting(session, this.world.items[session.id] ?? []),
    );
    if (changes.report?.status === 'reported') storeTurnReport(this.world, session);
    this.push({ type: 'session.updated', session: { ...session } });
    sessionChanged(this, session, previous);
  }

  addItem(sessionId: string, fields: Record<string, unknown> & { kind: string; seq: number | null }): Item {
    if (fields.kind === 'request' && !fields.request)
      fields.request = fixtureRequest(String(fields.toolName), fields.input as Record<string, unknown>);
    const now = this.now();
    // A plan's request brings a version of the issue's plan, pushed before the request itself.
    const request = fields.request as RequestBody | undefined;
    const version =
      fields.kind === 'request' && request?.kind === 'plan' && request.plan
        ? this.versionFor(sessionId, String(fields.requestId), request.plan, request.via)
        : undefined;
    const item = {
      id: this.nextId++,
      sessionId,
      issueItemVersionId: version?.id ?? null,
      createdAt: now,
      updatedAt: now,
      // The call a request was asked with, as the server sends it; none unless given.
      ...(fields.kind === 'request' && { toolUseId: null }),
      ...fields,
    } as Item;
    this.items(sessionId).push(item);
    if (item.seq !== null) {
      const session = this.findSession(sessionId);
      if (session) session.lastSeq = item.seq;
    }
    if (version) this.touch(version);
    this.push({ type: 'session.item.created', sessionId, item: { ...item } });
    // A turn ended: the server counts it on the session, which it pushes.
    if (item.kind === 'turn_end') {
      const session = this.session(sessionId);
      this.setSession(session, { turns: session.turns + 1 });
    }
    if (item.kind === 'request') this.setSession(this.session(sessionId), {});
    itemAdded(this, item);
    return item;
  }

  /** A change of a plan's request is a change of its version: the item is pushed first. */
  updateItem(item: Item, changes: Record<string, unknown>): void {
    Object.assign(item, changes, { updatedAt: this.now() });
    const version = this.world.issueItems
      .flatMap((held) => held.versions)
      .find((held) => held.id === item.issueItemVersionId);
    if (version) this.touch(version);
    this.push({ type: 'session.item.updated', sessionId: item.sessionId, item: { ...item } });
    if (item.kind === 'request') this.setSession(this.session(item.sessionId), {});
    itemChanged(this, item);
  }

  /** The version changed, or its request did: it and its item are later, and the whole item is pushed. */
  touch(version: HeldVersion): void {
    const item = this.itemOf(version);
    version.updatedAt = item.updatedAt = this.now();
    this.push({ type: 'issue.item.updated', issueId: item.issueId, item: structuredClone(this.itemView(item)) });
    versionChanged(this, version);
  }

  /** Replaces a complete activity and advances its revision, even at a frozen clock. */
  setActivity(activity: IssueActivity): void {
    activity.updatedAt = this.now(activity.updatedAt);
    this.push({ type: 'issue.activity.updated', issueId: activity.issueId, activity: structuredClone(activity) });
  }

  /**
   * The Reporter handed in the plan file of a planning session without plan mode (spec B): a request
   * of the server's making (`plan_report_<report>`, not one the agent asked with), which brings the
   * next version of the issue's plan, `via: 'reporter'`, as the server's applyPlan makes it.
   */
  handInPlan(sessionId: string, plan: string, planFilePath: string): RequestItem {
    return this.addItem(sessionId, {
      kind: 'request',
      seq: null,
      requestId: `plan_report_rpt_${this.peekId()}`,
      toolName: 'Plan',
      state: 'pending',
      input: {},
      request: { kind: 'plan', native: false, via: 'reporter', plan: { plan, planFilePath } },
    }) as RequestItem;
  }

  /** A request with a plan that can be read is a version of its issue's plan: the next number, whatever the session. */
  private versionFor(
    sessionId: string,
    requestId: string,
    input: Record<string, unknown>,
    via?: 'reporter',
  ): HeldVersion | undefined {
    if (typeof input.plan !== 'string') return undefined;
    const issueId = this.session(sessionId).issueId;
    const now = this.now();
    let item = this.world.issueItems.find((held) => held.issueId === issueId && held.type === 'plan');
    if (!item) {
      item = {
        id: `ii_${this.nextId++}`,
        issueId,
        type: 'plan',
        name: null,
        createdAt: now,
        updatedAt: now,
        versions: [],
      };
      this.world.issueItems.push(item);
    }
    const version: HeldVersion = {
      id: `iiv_${this.nextId++}`,
      issueItemId: item.id,
      version: claimVersion(item),
      content: input.plan,
      filePath: typeof input.planFilePath === 'string' ? input.planFilePath : null,
      sessionId,
      requestId,
      sessionReadOnly: false,
      file: null,
      annotations: [],
      decision: null,
      decidedAt: null,
      executionSessionId: null,
      artifactVersions: recordedArtifacts(this.world.issueItems, issueId),
      createdAt: now,
      updatedAt: now,
      ...(via && { via }),
    };
    item.versions.push(version);
    return version;
  }
}

/**
 * The push channel of one connection. It says `ready` with the server's versions right away, unless
 * the world keeps it connecting; a refused one fails as the browser sees a 409.
 */
class FakeEventSource implements EventSourceLike {
  readyState = 0;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  /** Those in its address, until a change of sessions replaces them. */
  sessionIds: string[];
  readonly streamId = `str_story_${++streamCount}`;
  private readonly onClose: () => void;
  private readyTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;

  constructor(url: string, opening: 'open' | 'connecting' | 'refused', versions: unknown, onClose: () => void) {
    this.sessionIds = new URL(url, 'http://storybook').searchParams.getAll('sessionId');
    this.onClose = onClose;
    if (opening === 'connecting') return;
    this.readyTimer = setTimeout(() => {
      if (opening === 'refused') {
        this.fail();
        return;
      }
      this.readyState = 1;
      this.deliver({ type: 'ready', versions, streamId: this.streamId } as PushEvent);
      this.pingTimer = setInterval(() => this.deliver({ type: 'ping' }), PING_MS);
    }, 30);
  }

  /** The connection is gone and the browser gives up on it. */
  fail(): void {
    this.close();
    this.onerror?.(new Event('error'));
  }

  deliver(event: PushEvent): void {
    if (this.readyState !== 1) return;
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(event) }));
  }

  close(): void {
    this.readyState = 2;
    clearTimeout(this.readyTimer);
    clearInterval(this.pingTimer);
    this.onClose();
  }
}

/** The failure as the page's client throws it; an answer lost on the way is the tunnel's own kind. */
export function apiError(failure: Failure): ApiError {
  if (failure.code === 'outcome_unknown') return new OutcomeUnknownError(failure.detail);
  return new ApiError(
    failure.status,
    failure.code,
    failure.message,
    failure.detail,
    failure.retryAfterSeconds,
    failure.userId,
    undefined,
    failure.use,
  );
}

export function notFound(): ApiError {
  return apiError({ status: 404, code: 'not_found', message: '对象不存在' });
}

/** What a session opens on (the server's resolveSelection, of which only a name without a version is played): opus as the model it is now. */
export function openedOn(stage: Stage, selection: AgentSelection): { model: string; effort: string | null } {
  const { model, effort } = currentSelection(stage.world.agents, selection);
  return { model, effort: effort ?? null };
}

export function isAlive(session: Session): boolean {
  return session.status === 'starting' || session.status === 'running';
}

/** Fixture lifecycle projection; list stories can supply the API field without any items. */
export function fixtureWaiting(session: Session, items: Item[]): Pick<Session, 'waitingForUser' | 'waitingRequestId'> {
  const pending = items
    .filter((item): item is RequestItem => item.kind === 'request')
    .filter((item) => item.state === 'pending' && (item.detached || isAlive(session)))
    // A permission's call went away with the process: nothing is left to decide.
    .filter((item) => !(item.detached && item.request.kind === 'permission'))
    .filter(
      (item) =>
        item.request.kind !== 'question' || (item.request.questions?.some((question) => question.isBlocking) ?? true),
    );
  const question = pending.findLast((item) => item.request.kind === 'question');
  return {
    waitingForUser: question
      ? 'question'
      : pending.some((item) => item.request.kind === 'plan')
        ? 'plan'
        : pending.length
          ? 'other'
          : null,
    waitingRequestId: question?.requestId ?? null,
  };
}

/** One of the two agents nobody has checked yet: what the server has for a device that never reported them. */
export function unknownAgent(agent: DeviceAgent['agent']): DeviceAgent {
  return {
    agent,
    installed: false,
    version: null,
    authenticated: false,
    account: null,
    checkedAt: null,
    stale: true,
    quota: { offline: false, windows: [] },
  };
}
