import type { QueryClient } from '@tanstack/react-query';
import { issueRef } from '@vibench/connection/issue-ref';
import { DeckSync } from './deck-sync.ts';
import type { ApiClient, ItemsQuery } from './api/client.ts';
import { type CoordinatorApi, CoordinatorSync } from './coordinator-sync.ts';
import type {
  AgentEntry,
  AgentVersion,
  AgentId,
  Appearance,
  AutopilotSettings,
  DeputyPrompt,
  NotificationPreferences,
  HostRelayStatus,
  DeckLayout,
  StartSettings,
  Device,
  DeviceDetail,
  HerdrDeviceView,
  Issue,
  IssueActivity,
  IssueItem,
  IssueItemVersion,
  IssueRef,
  ItemRemoval,
  Item,
  ItemPage,
  RequestItem,
  PromptView,
  PushSettings,
  PushSubscriptionView,
  SessionTemplate,
  SideAgentSettings,
  FollowUpAgentSettings,
  ClaudeRuntimeSettings,
  ClaudeApiCredentialsView,
  PushEvent,
  SetupGuide,
  Session,
  Submission,
  WorkbenchCard,
  WorkbenchList,
  UpdateStatus,
} from './api/types.ts';
import { tabOf } from './workbench.ts';
import type { Review } from './plan-review.ts';
import type { Samples } from './sound-edit.ts';
import { tabQuestionDrafts } from './question-draft.ts';
import { isPushMaintained, queryKeys } from './query-keys.ts';
import { type Timeline, oldestItemId, prependOlder, timelineFromPage, upsertItems } from './timeline.ts';
import { WholeSetting } from './whole-save.ts';

export interface ItemsReader {
  listItems(sessionId: string, query?: ItemsQuery): Promise<ItemPage>;
}

export type ReadTimelinePage = (query?: ItemsQuery) => Promise<ItemPage>;

interface HeldReview {
  review: Review;
  hold: number;
}

/**
 * The activities that say a session submitted something: the issue's submissions are read again.
 * verification_plan_uploaded: only in history, from before Reporter.
 */
const SUBMITTING_ACTIVITIES: ReadonlySet<string> = new Set([
  'verification_submitted',
  'review_submitted',
  'artifacts_submitted',
  'artifacts_deleted',
  'verification_plan_uploaded',
]);

/** A catch-up reads what is held and this many more, so that one read is enough when little was missed. */
const CATCH_UP_EXTRA = 20;
/** The most items the server gives in a page. */
const PAGE_MAX = 200;

/**
 * Writes what the server pushes, and what mutations return, into the query cache. Also reads
 * the timeline pages, because they have to be merged with pushes that arrive meanwhile.
 */
export class ServerSync {
  private readonly queryClient: QueryClient;
  private readonly api: ItemsReader;
  /** Pushes outside the loaded range stay separate so they cannot move its pagination boundary. */
  private readonly pendingItems = new Map<string, Map<number, Item>>();
  private readonly timelineReaders = new Map<string, number>();
  /** For each list of an issue's items as the cache holds it: the missing versions it was read again for. */
  private readonly askedFor = new WeakMap<IssueItem[], Set<string>>();
  /** How many reviews were held so far: each is told from the ones held after it by its number. */
  private holds = 0;
  private generation = 0;
  /** Counts disposals: what was being read before one belongs to another server and another cache. */
  private disposals = 0;
  private readonly catchingUp = new Map<string, Promise<void>>();
  /** Sessions asked to be caught up again while a catch-up of theirs was on its way. */
  private readonly catchUpAgain = new Set<string>();
  /** The Coordinator pages' share: their list, overviews and Threads (coordinator-sync.ts). */
  readonly coordinators: CoordinatorSync;
  readonly deck: DeckSync;
  /** Timeline reads on their way: their session, and whether a catch-up makes them (it goes once more instead). */
  private readonly reads = new Map<Map<number, Item>, { sessionId: string; catchUp: boolean }>();
  /**
   * Reads on their way when their session's subscription took effect: their answers may miss what
   * came before it. They are used all the same, and the timeline is caught up once it holds them.
   */
  private readonly crossed = new WeakSet<Map<number, Item>>();
  private readonly invalidations = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly removedHerdrDevices = new Set<string>();
  private readonly deletedSessions = new Set<string>();
  /**
   * Items deleted as a whole (a plan, an artifact left without a version): a new one is a new item,
   * so one deleted never comes back.
   */
  private readonly deletedItems = new Set<string>();
  /**
   * Versions deleted alone (one of the plan, the ones a batch of artifacts brought): their numbers
   * are not used again, so one deleted never comes back. Every way into the cache (a push, a write's
   * answer, a read) leaves them out, so mergeVersions only ever joins versions that are there.
   */
  private readonly deletedVersions = new Set<string>();
  /**
   * The same, by item and number: a number is not used again within its item, so it names the one
   * version, for a page whose address has the number (the version itself is gone from the cache).
   */
  private readonly deletedNumbers = new Set<string>();
  readonly appearance: WholeSetting<Appearance>;
  readonly notificationSettings: WholeSetting<NotificationPreferences>;
  readonly deckLayout: WholeSetting<DeckLayout>;
  readonly startSettings: WholeSetting<StartSettings>;
  readonly autopilot: WholeSetting<AutopilotSettings>;
  readonly deputyPrompt: WholeSetting<DeputyPrompt>;

  constructor(queryClient: QueryClient, api: ItemsReader & Partial<CoordinatorApi>) {
    this.queryClient = queryClient;
    this.api = api;
    this.appearance = new WholeSetting(queryClient, queryKeys.appearance);
    this.notificationSettings = new WholeSetting(queryClient, queryKeys.notificationSettings);
    this.deckLayout = new WholeSetting(queryClient, queryKeys.deckLayout);
    this.startSettings = new WholeSetting(queryClient, queryKeys.startSettings);
    this.autopilot = new WholeSetting(queryClient, queryKeys.autopilot);
    this.deputyPrompt = new WholeSetting(queryClient, queryKeys.deputyPrompt);
    // Only the Coordinator pages call these; a test of the rest may give the item reads alone.
    this.coordinators = new CoordinatorSync(queryClient, api as CoordinatorApi, (sessionId) =>
      this.refreshTimeline(sessionId),
    );
    this.deck = new DeckSync(queryClient, api as ApiClient, this.coordinators, (a) => this.storeActivity(a));
  }

  /** Messages of an unknown type, or without the fields they should have, are ignored. */
  applyPush(event: PushEvent): void {
    switch (event.type) {
      case 'claude_api.updated':
        if (typeof event.credentials?.configured === 'boolean') this.storeClaudeApiCredentials(event.credentials);
        return;
      case 'deck.changed':
        if (typeof event.projectId === 'string' && (event.issueIds === undefined || Array.isArray(event.issueIds)))
          this.deck.changed(event.projectId, event.issueIds);
        this.refreshSetupGuide();
        return;
      case 'coordinator.updated':
        if (hasStringId(event.summary) && Number.isSafeInteger(event.rev)) {
          this.coordinators.updated(event);
          this.deck.refresh(event.summary.projectId);
        }
        this.refreshSetupGuide();
        return;
      case 'session.deleted':
        if (typeof event.issueId === 'string' && Array.isArray(event.sessionIds))
          this.dropSessions(
            event.issueId,
            event.sessionIds.filter((id) => typeof id === 'string'),
          );
        return;
      case 'issue.item.deleted':
        if (typeof event.issueId === 'string' && typeof event.itemId === 'string')
          this.dropIssueItem(event.issueId, event.itemId);
        return;
      case 'issue.item.versions.deleted':
        if (typeof event.issueId === 'string' && Array.isArray(event.versionIds))
          this.dropVersions(
            event.issueId,
            event.versionIds.filter((id) => typeof id === 'string'),
          );
        return;
      case 'herdr.updated':
        if (
          typeof event.device?.deviceId === 'string' &&
          Number.isSafeInteger(event.device.revision) &&
          Array.isArray(event.device.agents)
        )
          this.storeHerdr([event.device]);
        return;
      case 'device.updated':
        if (hasStringId(event.device)) this.storeDevice(event.device);
        this.refreshSetupGuide();
        return;
      case 'issue.updated':
        if (hasStringId(event.issue)) this.storeIssue(event.issue);
        return;
      case 'issue.item.updated':
        if (isIssueItem(event.item)) this.storeIssueItem(event.item);
        return;
      case 'issue.activity.updated':
        if (isIssueActivity(event.activity) && event.activity.issueId === event.issueId)
          this.storeActivity(event.activity);
        return;
      case 'session.updated':
        if (hasStringId(event.session)) this.storeSession(event.session);
        return;
      case 'session.item.created':
      case 'session.item.updated':
        if (isItem(event.item)) this.storeItem(event.item);
        return;
      case 'setup_guide.updated':
        this.refreshSetupGuide();
        // A phone linked or turned on notifications, or the host joined the relay: the guide's phone step.
        void this.queryClient.invalidateQueries({ queryKey: queryKeys.relayStatus });
        void this.queryClient.invalidateQueries({ queryKey: queryKeys.passkeys });
        void this.queryClient.invalidateQueries({ queryKey: queryKeys.push });
        return;
      case 'appearance.updated':
        if (hasSettings(event.appearance)) this.appearance.store(event.appearance);
        return;
      case 'autopilot.updated':
        this.refreshAutopilot();
        return;
      case 'notification_settings.updated':
        if (hasSettings(event.preferences)) this.storeNotificationPreferences(event.preferences);
        return;
      case 'deck.layout.updated':
        if (hasPinned(event.layout)) this.deckLayout.store(event.layout);
        return;
      case 'deck.start_settings.updated':
        if (typeof event.settings?.dateName === 'boolean') this.startSettings.store(event.settings);
        return;
      case 'update.changed':
        void this.queryClient.invalidateQueries({ queryKey: queryKeys.update });
        return;
    }
  }

  /**
   * The day, what the user wrote for the deputy, its system prompt or who was changed by hand is another: read again
   * where it shows, with how well the deputy does, which counts one prompt only.
   */
  refreshAutopilot(): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.autopilot });
  }

  /**
   * The account's notification settings and recorded sounds, pushed or as the answer to a write of a sound; what this
   * page holds of a sound that is gone goes with it.
   */
  storeNotificationPreferences(preferences: NotificationPreferences): void {
    this.notificationSettings.store(preferences);
    const kept = new Set(preferences.sounds.map(({ id }) => id));
    this.queryClient.removeQueries({
      predicate: ({ queryKey: [kind, id] }) => kind === queryKeys.notificationSound('')[0] && !kept.has(String(id)),
    });
  }

  /** A sound as it was recorded here: it need not be fetched back. */
  storeNotificationSound(id: string, samples: Samples): void {
    this.queryClient.setQueryData<Samples>(queryKeys.notificationSound(id), samples);
  }

  storeRelayStatus(status: HostRelayStatus): void {
    // A read started before registration must not bring the input back.
    void this.queryClient.cancelQueries({ queryKey: queryKeys.relayStatus });
    this.queryClient.setQueryData(queryKeys.relayStatus, status);
  }

  /** The update as an action on it answered. A read on its way does not know of that yet. */
  async storeUpdate(status: UpdateStatus): Promise<void> {
    const queryKey = queryKeys.update;
    const reading = this.queryClient.isFetching({ queryKey }) > 0;
    await this.queryClient.cancelQueries({ queryKey });
    this.queryClient.setQueryData<UpdateStatus>(queryKey, status);
    // It may have begun for a later step than the answer's.
    if (reading) void this.queryClient.invalidateQueries({ queryKey });
  }

  storeSetupGuide(guide: SetupGuide): void {
    this.queryClient.setQueryData<SetupGuide>(queryKeys.setupGuide, guide);
  }

  /** Read again what 设置向导 shows, only while it is not over: completed is for good. */
  refreshSetupGuide(): void {
    const held = this.queryClient.getQueryData<SetupGuide>(queryKeys.setupGuide);
    if (held && !held.completedAt) void this.queryClient.invalidateQueries({ queryKey: queryKeys.setupGuide });
  }

  /** Whole device views, from reads and pushes, merged by revision through this one cache entry. */
  storeHerdr(incoming: HerdrDeviceView[]): HerdrDeviceView[] {
    const held = this.queryClient.getQueryData<HerdrDeviceView[]>(queryKeys.herdr) ?? [];
    const byId = new Map(
      held
        .filter((device) => !this.removedHerdrDevices.has(device.deviceId))
        .map((device) => [device.deviceId, device]),
    );
    for (const device of incoming) {
      if (this.removedHerdrDevices.has(device.deviceId)) continue;
      const previous = byId.get(device.deviceId);
      if (!previous || device.revision > previous.revision) byId.set(device.deviceId, device);
    }
    const result = [...byId.values()];
    this.queryClient.setQueryData(queryKeys.herdr, result);
    return result;
  }

  /**
   * A removed device leaves the list, as it does on the server. The push carries only the list's
   * shape, so a device's details (agents, checks, access) are read again.
   */
  storeDevice(device: Device): void {
    this.storeListedDevice(device);
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.device(device.id), exact: true });
  }

  /**
   * A prompt as saving or resetting returned it, in place of the one with its key. Without a list
   * read yet there is nothing to change: one prompt is not the list.
   */
  storePrompt(prompt: PromptView): void {
    this.queryClient.setQueryData<PromptView[]>(queryKeys.prompts, (list) =>
      list?.map((held) => (held.key === prompt.key ? prompt : held)),
    );
    // Each built-in template follows only its corresponding prompt.
    if (['rework', 'verification', 'review'].includes(prompt.key)) {
      this.queryClient.setQueryData<SessionTemplate[]>(queryKeys.sessionTemplates, (list) =>
        list?.map((held) =>
          held.builtin && held.id === prompt.key
            ? { ...held, content: prompt.content, updatedAt: prompt.updatedAt }
            : held,
        ),
      );
    }
  }

  /** A template as making or changing it returned it: in place of the one with its id, or after the others. */
  storeSessionTemplate(template: SessionTemplate): void {
    this.queryClient.setQueryData<SessionTemplate[]>(
      queryKeys.sessionTemplates,
      (list) => list && replaceOrAppend(list, template),
    );
  }

  /** The side agent's model as saving returned it. */
  storeSideAgentSettings(settings: SideAgentSettings): void {
    this.queryClient.setQueryData<SideAgentSettings>(queryKeys.sideAgentSettings, settings);
  }

  storeFollowUpAgentSettings(settings: FollowUpAgentSettings): void {
    this.queryClient.setQueryData<FollowUpAgentSettings>(queryKeys.followUpAgentSettings, settings);
  }

  /** The account's Claude runtime as saving or resetting it returned it. */
  storeClaudeRuntimeSettings(settings: ClaudeRuntimeSettings): void {
    this.queryClient.setQueryData<ClaudeRuntimeSettings>(queryKeys.claudeRuntimeSettings, settings);
  }

  private storeClaudeApiCredentials(credentials: ClaudeApiCredentialsView): void {
    const held = this.queryClient.getQueryData<ClaudeApiCredentialsView>(queryKeys.claudeApiCredentials);
    void this.queryClient.cancelQueries({ queryKey: queryKeys.claudeApiCredentials, exact: true });
    this.queryClient.setQueryData(queryKeys.claudeApiCredentials, credentials);
    if (
      held?.configured !== credentials.configured ||
      held?.updatedAt !== credentials.updatedAt ||
      held?.unreadable !== credentials.unreadable
    )
      this.refreshClaudeApiAvailability();
  }

  async refreshClaudeApiCredentials(): Promise<void> {
    const filters = { queryKey: queryKeys.claudeApiCredentials, exact: true };
    await this.queryClient.cancelQueries(filters);
    this.refreshClaudeApiAvailability();
    await this.queryClient.invalidateQueries(filters);
  }

  private refreshClaudeApiAvailability(): void {
    const filters = { queryKey: ['agents'] };
    void this.queryClient.cancelQueries(filters).then(() => this.queryClient.invalidateQueries(filters));
  }

  /**
   * A picker's own refresh: what the device has just said. A read on its way holds what was before it. The device's
   * other directories are read again as its agents are pushed (`storeListedDevice`).
   */
  async storeAgentDirectory(deviceId: string, projectId: string | undefined, entries: AgentEntry[]): Promise<void> {
    const queryKey = queryKeys.agentDirectory(deviceId, projectId);
    await this.queryClient.cancelQueries({ queryKey, exact: true });
    this.queryClient.setQueryData<AgentEntry[]>(queryKey, entries);
  }

  /**
   * An agent checked again on the model page. A read on its way holds what was before the check. The pickers'
   * directories of the device are read again; the other agents were not looked at.
   */
  async storeDeviceAgent(deviceId: string, agent: AgentId, entries: AgentEntry[]): Promise<void> {
    const queryKey = queryKeys.deviceAgent(deviceId, agent);
    await this.queryClient.cancelQueries({ queryKey, exact: true });
    this.queryClient.setQueryData<AgentEntry[]>(queryKey, entries);
    void this.queryClient.invalidateQueries({
      queryKey: ['agents', deviceId],
      predicate: (query) => query.queryKey.length < queryKey.length,
    });
  }

  /** An agent's update has started, as the Server answered it. A read on its way does not know of it. */
  async storeAgentVersion(deviceId: string, version: AgentVersion): Promise<void> {
    const queryKey = queryKeys.agentVersions(deviceId);
    await this.queryClient.cancelQueries({ queryKey, exact: true });
    this.queryClient.setQueryData<AgentVersion[]>(queryKey, (versions) =>
      versions?.map((held) => (held.agent === version.agent ? version : held)),
    );
  }

  /** A preset was saved: every picker reads the list again. Done once the list is read. */
  refreshAgentPresets(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.agentPresets, exact: true });
  }

  /** A device that gets notifications, as subscribing, renaming or testing it returned it: in place of the one with its id, or after the others. */
  storePushSubscription(subscription: PushSubscriptionView): void {
    this.queryClient.setQueryData<PushSettings>(
      queryKeys.push,
      (settings) => settings && { ...settings, subscriptions: replaceOrAppend(settings.subscriptions, subscription) },
    );
  }

  /** The devices that get notifications, read again: the server marked one failed, or dropped one. */
  refreshPushSettings(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.push, exact: true });
  }

  /** A device removed, or gone at the push service: off the list. */
  dropPushSubscription(id: string): void {
    this.queryClient.setQueryData<PushSettings>(
      queryKeys.push,
      (settings) => settings && { ...settings, subscriptions: settings.subscriptions.filter((held) => held.id !== id) },
    );
  }

  /** A template deleted: off the list. */
  dropSessionTemplate(id: string): void {
    this.queryClient.setQueryData<SessionTemplate[]>(queryKeys.sessionTemplates, (list) =>
      list?.filter((held) => held.id !== id),
    );
  }

  /** A device's details as a write returned them (access granted, checked again): nothing to read again. */
  storeDeviceDetail(detail: DeviceDetail): void {
    const { access: _access, checks: _checks, permissions: _permissions, ...device } = detail;
    this.storeListedDevice(device);
    this.queryClient.setQueryData(queryKeys.device(detail.id), detail);
  }


  private storeListedDevice(device: Device): void {
    if (device.removed || device.herdr === null) {
      this.removedHerdrDevices.add(device.id);
      this.queryClient.setQueryData<HerdrDeviceView[]>(queryKeys.herdr, (held) =>
        held?.filter((view) => view.deviceId !== device.id),
      );
    } else this.removedHerdrDevices.delete(device.id);
    const previous = this.queryClient.getQueryData<Device[]>(queryKeys.devices)?.find((d) => d.id === device.id);
    this.queryClient.setQueryData<Device[]>(
      queryKeys.devices,
      (devices) =>
        devices &&
        (device.removed ? devices.filter((held) => held.id !== device.id) : replaceOrAppend(devices, device)),
    );
    if (previous?.claudeGuard?.state !== device.claudeGuard?.state) {
      void this.queryClient.invalidateQueries({ queryKey: ['agents', device.id] });
    }
    // The Server answers with what it knows and checks the agents behind it: here is a check. It asks none again
    // within a minute, so reading for each check does not bring the next one.
    const checked = device.agents.filter(({ agent, checkedAt }) => {
      const held = previous?.agents.find((each) => each.agent === agent);
      return held && held.checkedAt !== checkedAt;
    });
    for (const { agent } of checked)
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.deviceAgent(device.id, agent), exact: true });
    if (checked.length > 0) this.rereadDirectories(device.id);
  }

  /** The directories of the device that the pickers show, once for the agents that answer about together. */
  private rereadDirectories(deviceId: string): void {
    const id = `agents:${deviceId}`;
    if (this.invalidations.has(id)) return;
    const timer = setTimeout(() => {
      this.invalidations.delete(id);
      void this.queryClient.invalidateQueries({
        queryKey: ['agents', deviceId],
        predicate: ({ queryKey }) =>
          queryKey.length === queryKeys.agentDirectory(deviceId, undefined).length && queryKey[2] !== 'versions',
      });
    }, 500);
    timer.unref?.();
    this.invalidations.set(id, timer);
  }

  /**
   * A copy older than the one in the cache is ignored, and so is an older session inside it. The
   * project list counts issues by category and holds the projects' latest stir, which is not pushed:
   * a new issue, or one that changed as the Workbench re-reads for, reads it again.
   */
  storeIssue(issue: Issue): void {
    this.deck.refresh(issue.projectId);
    this.rememberMissingSessions(issue);
    issue = this.withoutDeleted(issue);
    const before = this.heldIssue(issue);
    if (!before || workbenchChanged(before, newerIssue(before, issue)))
      this.invalidateLater('projects', queryKeys.projects, 1000);
    this.queryClient.setQueryData<Issue>(queryKeys.issue(issue.id), (held) => newerIssue(held, issue));
    this.queryClient.setQueryData<Issue[]>(
      queryKeys.issues(issue.projectId),
      (list) => list && upsertIssue(list, issue),
    );
    this.queryClient.setQueryData<IssueRef[]>(
      queryKeys.issueRefs(issue.projectId),
      (list) => list && upsertRef(list, issueRef(issue)),
    );
    this.queryClient.setQueryData<WorkbenchList>(queryKeys.workbench, (list) => {
      if (!list) return;
      const held = list.cards.find((c) => c.issue.id === issue.id);
      const merged = newerIssue(held?.issue, this.freshIssue(issue));
      const renamedDependency =
        held && held.issue.title !== merged.title && list.cards.some((c) => c.issue.dependsOn.includes(merged.id));
      if (!held || renamedDependency || workbenchChanged(held.issue, merged))
        this.invalidateLater('workbench', queryKeys.workbench, 1000);
      const cards = held
        ? list.cards.map((c) => (c === held ? { ...c, issue: merged } : c))
        : [...list.cards, emptyCard(merged)];
      return { ...list, cards };
    });
    this.touchActivities(issue.id);
  }

  /**
   * The issue as the cache holds it now, `issue` itself when it holds none. What a page does right
   * after an answer was stored, before it renders again (go to the main session a new session or a
   * plan's execution made, or the one left after a deletion), reads the issue here: the copy it
   * rendered with still has the old main session.
   */
  currentIssue(issue: Issue): Issue {
    return this.heldIssue(issue) ?? issue;
  }

  /** The copy of the issue the cache holds: the Workbench's card, the issue page's, or its project's list. */
  private heldIssue(issue: Issue): Issue | undefined {
    return (
      this.queryClient.getQueryData<WorkbenchList>(queryKeys.workbench)?.cards.find((c) => c.issue.id === issue.id)
        ?.issue ??
      this.queryClient.getQueryData<Issue>(queryKeys.issue(issue.id)) ??
      this.queryClient.getQueryData<Issue[]>(queryKeys.issues(issue.projectId))?.find((held) => held.id === issue.id)
    );
  }

  /**
   * A copy older than the one in the cache is ignored. An issue can have several sessions (a plan
   * executed in a new one): a change of an earlier one leaves the issue's newest session in place.
   */
  storeSession(session: Session): void {
    if (this.deletedSessions.has(session.id)) return;
    const before = this.queryClient.getQueryData<Session>(queryKeys.pushedSession(session.id));
    this.queryClient.setQueryData<Session>(queryKeys.pushedSession(session.id), (held) =>
      held ? newerCopy(held, session) : session,
    );
    // Its latest verification or Code Review changed (one voided, which the server then skips): the
    // submissions are read again.
    const after = this.queryClient.getQueryData<Session>(queryKeys.pushedSession(session.id));
    if (
      before &&
      after !== before &&
      (JSON.stringify(before.verification) !== JSON.stringify(after?.verification) ||
        JSON.stringify(before.review) !== JSON.stringify(after?.review))
    )
      this.touchSubmissions(session.issueId);
    if (after !== before && JSON.stringify(before?.report ?? null) !== JSON.stringify(after?.report ?? null)) {
      const queryKey = queryKeys.sessionReports(session.id);
      // invalidateQueries reuses an initial fetch with no cached data. Discard its pre-push snapshot.
      const state = this.queryClient.getQueryState(queryKey);
      if (state?.fetchStatus === 'fetching' && state.data === undefined)
        void this.queryClient.cancelQueries({ queryKey });
      void this.queryClient.invalidateQueries({ queryKey });
    }
    const withSession = (issue: Issue): Issue =>
      issue.id === session.issueId ? issueWithSession(issue, session) : issue;
    this.queryClient.setQueryData<Issue>(queryKeys.issue(session.issueId), (issue) => issue && withSession(issue));
    this.queryClient.setQueriesData<Issue[]>({ queryKey: ['issues'] }, (list) => {
      if (!list?.some((issue) => issue.id === session.issueId)) return list;
      return list.map(withSession);
    });
    this.queryClient.setQueryData<WorkbenchList>(
      queryKeys.workbench,
      (list) => list && { ...list, cards: list.cards.map((c) => ({ ...c, issue: withSession(c.issue) })) },
    );
    this.touchActivities(session.issueId);
  }

  /**
   * An issue that was just read, merged with the one in the cache. A read can be answered before
   * a push that arrives earlier, e.g. while reading everything again after a reconnection.
   */
  freshIssue(issue: Issue): Issue {
    this.rememberMissingSessions(issue);
    issue = this.withoutDeleted(issue);
    const card = this.queryClient
      .getQueryData<WorkbenchList>(queryKeys.workbench)
      ?.cards.find((c) => c.issue.id === issue.id);
    let merged = newerIssue(card?.issue, newerIssue(this.heldIssue(issue), issue));
    for (const [, session] of this.queryClient.getQueriesData<Session>({ queryKey: ['session-pushed'] }))
      if (session?.issueId === issue.id && !this.deletedSessions.has(session.id))
        merged = issueWithSession(merged, session);
    return merged;
  }

  /** A newer full snapshot is authoritative about sessions missing after a reconnect. */
  private rememberMissingSessions(issue: Issue): void {
    const held = this.heldIssue(issue);
    if (!held || held.revision >= issue.revision) return;
    const known = withNewest(held.run.sessions, held.run.session);
    const incoming = new Set(withNewest(issue.run.sessions, issue.run.session).map((s) => s.id));
    const missing = known.filter((s) => !incoming.has(s.id) && s.updatedAt < issue.revision);
    if (missing.length)
      this.dropSessions(
        issue.id,
        missing.map((s) => s.id),
      );
  }

  private withoutDeleted(issue: Issue): Issue {
    const sessions = withNewest(issue.run.sessions, issue.run.session).filter((s) => !this.deletedSessions.has(s.id));
    const session =
      issue.run.session && !this.deletedSessions.has(issue.run.session.id) ? issue.run.session : (sessions.at(-1) ?? null);
    return { ...issue, run: { ...issue.run, session, sessions } };
  }

  /** Tombstones also cover responses already on their way when the deletion arrived. */
  dropSessions(issueId: string, ids: string[]): void {
    for (const id of ids) {
      this.deletedSessions.add(id);
      this.pendingItems.delete(id);
    }
    const filter = (issue: Issue) => (issue.id === issueId ? this.withoutDeleted(issue) : issue);
    this.queryClient.setQueryData<Issue>(queryKeys.issue(issueId), (issue) => issue && filter(issue));
    this.queryClient.setQueriesData<Issue[]>({ queryKey: ['issues'] }, (list) => list?.map(filter));
    this.queryClient.setQueryData<WorkbenchList>(
      queryKeys.workbench,
      (list) => list && { ...list, cards: list.cards.map((c) => ({ ...c, issue: filter(c.issue) })) },
    );
    const sessionKeys = new Set(['session-pushed', 'session-reports', 'timeline', 'item']);
    const issueKeys = new Set([
      'activities',
      'activities-pushed',
      'issue-items',
      'issue-items-pushed',
      'issue-item-version',
      'file-text',
      'file-state',
      'held-review',
      'submissions',
    ]);
    const filters = {
      predicate: (query: { queryKey: readonly unknown[] }) =>
        (sessionKeys.has(String(query.queryKey[0])) && ids.includes(String(query.queryKey[1]))) ||
        (issueKeys.has(String(query.queryKey[0])) && query.queryKey[1] === issueId),
    };
    void this.queryClient.cancelQueries(filters);
    // Removing an observed query leaves its observer holding the old result. Reset even disabled
    // observers: losing the last report can disable the submissions query before it gets to refetch.
    this.queryClient.removeQueries({ predicate: (q) => filters.predicate(q) && q.getObserversCount() === 0 });
    void this.queryClient.resetQueries({ predicate: (q) => filters.predicate(q) && q.getObserversCount() > 0 });
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.workbench, exact: true });
  }

  /**
   * An item of the issue was deleted as a whole (its plan, or an artifact a deleted batch left without
   * a version), from this page or elsewhere (the response or the push): it leaves the issue's items,
   * and what was read of its versions and their files and the issue's activities is read again, as
   * when a session is deleted (dropSessions). A tombstone keeps a late push or read from bringing it
   * back. Whether the page was on it: isDeletedItem.
   */
  dropIssueItem(issueId: string, itemId: string): void {
    this.deletedItems.add(itemId);
    const fileIds = this.filesOf(
      issueId,
      (item) => item.id === itemId,
      () => true,
    );
    const without = (list: IssueItem[] | undefined) => list?.filter((item) => item.id !== itemId);
    this.queryClient.setQueryData<IssueItem[]>(queryKeys.issueItems(issueId), without);
    this.queryClient.setQueryData<IssueItem[]>(queryKeys.pushedIssueItems(issueId), without);
    const ofItem = new Set(['issue-item-version', 'held-review']);
    this.forgetRead(issueId, ([kind, , item]) => ofItem.has(String(kind)) && item === itemId, fileIds);
  }

  isDeletedItem(itemId: string): boolean {
    return this.deletedItems.has(itemId);
  }

  /**
   * Versions of the issue's items were deleted (one of the plan, or the ones a batch of artifacts
   * brought), from this page or elsewhere (the response or the push); their items stay. They leave the
   * issue's items, what was read of them (their text, a held review, their files) goes or is read
   * again, and so are the issue's activities and submissions. A tombstone keeps a late push, a
   * write's answer or a read from bringing them back. Whether the page was on one: isDeletedVersion.
   */
  dropVersions(issueId: string, versionIds: string[]): void {
    const ids = new Set(versionIds);
    for (const id of ids) this.deletedVersions.add(id);
    const deleted = (version: IssueItemVersion) => ids.has(version.id);
    const fileIds = this.filesOf(issueId, () => true, deleted);
    // Their addresses (item and number), for the reads kept by number.
    const addresses = new Set(
      [queryKeys.issueItems(issueId), queryKeys.pushedIssueItems(issueId)]
        .flatMap((key) => this.queryClient.getQueryData<IssueItem[]>(key) ?? [])
        .flatMap((item) => item.versions.filter(deleted).map((v) => `${v.issueItemId}:${v.version}`)),
    );
    for (const address of addresses) this.deletedNumbers.add(address);
    const without = (list: IssueItem[] | undefined) =>
      list?.flatMap((item) => {
        if (!item.versions.some(deleted)) return [item];
        const versions = item.versions.filter((version) => !deleted(version));
        return versions.length ? [{ ...item, versions }] : [];
      });
    this.queryClient.setQueryData<IssueItem[]>(queryKeys.issueItems(issueId), without);
    this.queryClient.setQueryData<IssueItem[]>(queryKeys.pushedIssueItems(issueId), without);
    const ofVersion = new Set(['issue-item-version', 'held-review']);
    this.forgetRead(
      issueId,
      ([kind, , item, number], data) =>
        ofVersion.has(String(kind)) &&
        (addresses.has(`${String(item)}:${String(number)}`) || ids.has(String((data as { id?: unknown })?.id))),
      fileIds,
    );
    this.touchSubmissions(issueId);
  }

  /**
   * A batch of artifacts was deleted from this page: it leaves the issue's submissions at once. What
   * it brought goes with applyRemoval; the list is read again shortly after (touchSubmissions).
   */
  dropSubmission(issueId: string, submissionId: string): void {
    const key = queryKeys.submissions(issueId);
    void this.queryClient.cancelQueries({ queryKey: key, exact: true });
    this.queryClient.setQueryData<Submission[]>(key, (list) => list?.filter((held) => held.id !== submissionId));
    this.touchSubmissions(issueId);
  }

  isDeletedVersion(versionId: string): boolean {
    return this.deletedVersions.has(versionId);
  }

  /** Whether the version of the item with this number was deleted alone, as far as this page heard. */
  isDeletedNumber(itemId: string, version: number): boolean {
    return this.deletedNumbers.has(`${itemId}:${version}`);
  }

  /** What a deletion answered was deleted: whole items, and versions of items that stay. */
  applyRemoval(issueId: string, deleted: ItemRemoval): void {
    for (const itemId of deleted.itemIds) this.dropIssueItem(issueId, itemId);
    if (deleted.versionIds.length) this.dropVersions(issueId, deleted.versionIds);
  }

  /** The files of the versions that match, in what the web holds of the issue's items. */
  private filesOf(
    issueId: string,
    ofItem: (item: IssueItem) => boolean,
    ofVersion: (version: IssueItemVersion) => boolean,
  ): Set<string> {
    return new Set(
      [queryKeys.issueItems(issueId), queryKeys.pushedIssueItems(issueId)]
        .flatMap((key) => this.queryClient.getQueryData<IssueItem[]>(key) ?? [])
        .filter(ofItem)
        .flatMap((item) => item.versions.filter(ofVersion).flatMap((v) => (v.file ? [v.file.id] : []))),
    );
  }

  /**
   * After a deletion: the issue's reads that match, those of the files and the issue's activities are
   * dropped when nobody shows them and read again when somebody does (a file then answers it is
   * gone); the workbench is read again.
   */
  private forgetRead(
    issueId: string,
    matches: (key: readonly unknown[], data: unknown) => boolean,
    fileIds: Set<string>,
  ): void {
    const ofIssue = new Set(['activities', 'activities-pushed']);
    const ofFile = new Set(['file-text', 'file-state']);
    const filters = {
      predicate: (query: { queryKey: readonly unknown[]; state: { data: unknown } }) => {
        const [kind, issue, third] = query.queryKey;
        if (issue !== issueId) return false;
        return (
          ofIssue.has(String(kind)) ||
          (ofFile.has(String(kind)) && fileIds.has(String(third))) ||
          matches(query.queryKey, query.state.data)
        );
      },
    };
    void this.queryClient.cancelQueries(filters);
    this.queryClient.removeQueries({ predicate: (q) => filters.predicate(q) && q.getObserversCount() === 0 });
    void this.queryClient.resetQueries({ predicate: (q) => filters.predicate(q) && q.getObserversCount() > 0 });
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.workbench, exact: true });
  }

  /** The versions still there: none of a deleted session, none deleted alone. */
  private liveVersions(versions: IssueItemVersion[]): IssueItemVersion[] {
    return versions.filter(
      (v) => (!v.sessionId || !this.deletedSessions.has(v.sessionId)) && !this.deletedVersions.has(v.id),
    );
  }

  /** Polls/reconnect reads keep newer entity pushes and newly created cards that overtook the read. */
  freshWorkbench(incoming: WorkbenchList): WorkbenchList {
    const held = this.queryClient.getQueryData<WorkbenchList>(queryKeys.workbench);
    const cards = incoming.cards.map((card) => {
      const previous = held?.cards.find((c) => c.issue.id === card.issue.id);
      const newerGlance =
        previous &&
        (previous.issue.revision > card.issue.revision ||
          (previous.issue.run.session?.id === card.issue.run.session?.id &&
            (previous.issue.run.session?.updatedAt ?? '') > (card.issue.run.session?.updatedAt ?? '')));
      return { ...card, glance: newerGlance ? previous.glance : card.glance, issue: this.freshIssue(card.issue) };
    });
    const known = [
      ...(held?.cards ?? []),
      ...this.queryClient
        .getQueriesData<Issue>({ queryKey: ['issue'] })
        .flatMap(([, issue]) => (issue ? [emptyCard(issue)] : [])),
    ];
    for (const card of known)
      if (!cards.some((c) => c.issue.id === card.issue.id)) cards.push({ ...card, issue: this.freshIssue(card.issue) });
    return {
      projects: incoming.projects,
      cards: cards.filter(
        (card) => tabOf(card.issue) !== undefined && incoming.projects.some((p) => p.id === card.issue.projectId),
      ),
    };
  }

  storeActivity(activity: IssueActivity): void {
    if (activity.sessionId && this.deletedSessions.has(activity.sessionId)) return;
    this.deck.activity(activity.issueId);
    const key = queryKeys.activities(activity.issueId);
    const loaded = this.queryClient.getQueryData(key) !== undefined;
    this.queryClient.setQueryData<IssueActivity[]>(
      loaded ? key : queryKeys.pushedActivities(activity.issueId),
      (held = []) => mergeActivities(held, [activity]),
    );
    this.touchActivities(activity.issueId);
    if (SUBMITTING_ACTIVITIES.has(activity.kind)) this.touchSubmissions(activity.issueId);
  }

  freshActivities(issueId: string, incoming: IssueActivity[]): IssueActivity[] {
    const pushedKey = queryKeys.pushedActivities(issueId);
    const held = [
      ...(this.queryClient.getQueryData<IssueActivity[]>(queryKeys.activities(issueId)) ?? []),
      ...(this.queryClient.getQueryData<IssueActivity[]>(pushedKey) ?? []),
    ];
    this.queryClient.removeQueries({ queryKey: pushedKey, exact: true });
    // The server's equal-time order is authoritative; merge by id without sorting by id.
    return mergeActivities(incoming, held).filter((a) => !a.sessionId || !this.deletedSessions.has(a.sessionId));
  }

  touchActivities(issueId: string): void {
    this.invalidateLater(`activities:${issueId}`, queryKeys.activities(issueId), 500);
  }

  /**
   * Something was submitted (its activity, an artifact, or a session's verification or Code Review
   * says so): the issue's submissions are read again, once for the burst. Submissions are never
   * pushed themselves.
   */
  private touchSubmissions(issueId: string): void {
    this.invalidateLater(`submissions:${issueId}`, queryKeys.submissions(issueId), 300);
  }

  private invalidateLater(id: string, key: readonly unknown[], ms: number): void {
    if (this.invalidations.has(id)) return;
    // Remember the Query instance to avoid invalidating a new account's cache after a clear/reset.
    const query = this.queryClient.getQueryCache().find({ queryKey: key, exact: true });
    const timer = setTimeout(() => {
      this.invalidations.delete(id);
      if (query && this.queryClient.getQueryCache().find({ queryKey: key, exact: true }) === query)
        void this.queryClient.invalidateQueries({ queryKey: key, exact: true });
    }, ms);
    timer.unref?.();
    this.invalidations.set(id, timer);
  }

  /**
   * For disposal of a runtime/test fixture (Storybook calls it before every story). No observer owns
   * these shared invalidation timers. What was being read or caught up belongs to the server and the
   * cache that were there: a catch-up still waiting on them may never settle, and the next ready
   * must read again instead of joining it.
   */
  dispose(): void {
    for (const timer of this.invalidations.values()) clearTimeout(timer);
    this.invalidations.clear();
    this.generation++;
    this.disposals++;
    this.catchingUp.clear();
    this.catchUpAgain.clear();
    this.coordinators.dispose();
    this.deck.forget();
    this.reads.clear();
    this.pendingItems.clear();
    this.deletedSessions.clear();
    this.deletedItems.clear();
    this.deletedVersions.clear();
    this.deletedNumbers.clear();
    this.removedHerdrDevices.clear();
    this.appearance.forget();
    this.notificationSettings.forget();
    this.deckLayout.forget();
    this.startSettings.forget();
    this.autopilot.forget();
    this.deputyPrompt.forget();
  }

  /** A project's issues that were just read, each merged with the one in the cached list. */
  freshIssues(projectId: string, issues: Issue[]): Issue[] {
    return issues.map((issue) => this.freshIssue(issue));
  }

  /** The same for references. What was pushed of an Issue while the read was on its way is under its own key. */
  freshIssueRefs(refs: IssueRef[]): IssueRef[] {
    return refs.map((ref) => {
      const pushed = this.queryClient.getQueryData<Issue>(queryKeys.issue(ref.id));
      return pushed ? newerRef(issueRef(pushed), ref) : ref;
    });
  }

  storeItem(item: Item): void {
    if (this.deletedSessions.has(item.sessionId)) return;
    // A question can be older than the contiguous timeline. Keep its separate read current too.
    if (item.kind === 'request') {
      const request = item as RequestItem;
      // A detached answer can be confirmed after the form has unmounted.
      if (request.state === 'answered' && request.request?.kind === 'question') tabQuestionDrafts().clear(request);
      const key = queryKeys.request(item.sessionId, request.requestId);
      if (this.queryClient.getQueryState(key)) {
        this.queryClient.setQueryData<RequestItem>(key, (held) =>
          held && held.updatedAt > request.updatedAt ? held : request,
        );
      }
    }
    // Item ids are numbered per session table: only a read of the same session takes the push.
    for (const [pushed, { sessionId }] of this.reads) {
      if (sessionId !== item.sessionId) continue;
      const held = pushed.get(item.id);
      if (!held || held.updatedAt <= item.updatedAt) pushed.set(item.id, item);
    }
    const key = queryKeys.timeline(item.sessionId);
    const timeline = this.queryClient.getQueryData<Timeline>(key);
    const oldest = timeline && oldestItemId(timeline);
    if (timeline && (oldest === undefined || item.id >= oldest)) {
      this.queryClient.setQueryData(key, upsertItems(timeline, [item]));
      return;
    }
    const pending = this.pendingItems.get(item.sessionId) ?? new Map<number, Item>();
    const held = pending.get(item.id);
    if (!held || held.updatedAt <= item.updatedAt) pending.set(item.id, item);
    this.pendingItems.set(item.sessionId, pending);
  }

  /**
   * An item of an issue (its plan, an artifact, an attachment) with all its versions. A copy older than the one in the cache
   * is ignored, and so is an older version inside it. A list that was never read is not made up
   * from a push: the item is kept aside for the read that may be on its way.
   */
  storeIssueItem(item: IssueItem): void {
    if (this.deletedItems.has(item.id)) return;
    const versions = this.liveVersions(item.versions);
    if (item.versions.length && !versions.length) return;
    item = { ...item, versions };
    const key = queryKeys.issueItems(item.issueId);
    const held = this.queryClient.getQueryData<IssueItem[]>(key) !== undefined;
    this.queryClient.setQueryData<IssueItem[]>(held ? key : queryKeys.pushedIssueItems(item.issueId), (list = []) =>
      upsertIssueItem(list, item),
    );
    this.touchActivities(item.issueId);
    // A new version of an artifact came with an artifacts submission.
    if (item.type === 'artifact') this.touchSubmissions(item.issueId);
  }

  /**
   * An issue's items that were just read, merged with the ones in the cache and with what was
   * pushed while the read was on its way: a read can be answered before a push that arrives earlier.
   */
  freshIssueItems(issueId: string, items: IssueItem[]): IssueItem[] {
    const pushedKey = queryKeys.pushedIssueItems(issueId);
    const known = [
      ...(this.queryClient.getQueryData<IssueItem[]>(queryKeys.issueItems(issueId)) ?? []),
      ...(this.queryClient.getQueryData<IssueItem[]>(pushedKey) ?? []),
    ];
    this.queryClient.removeQueries({ queryKey: pushedKey, exact: true });
    // The read goes in last: at equal times it is the one taken.
    return [...known, ...items]
      .flatMap((item) => {
        if (this.deletedItems.has(item.id)) return [];
        const versions = this.liveVersions(item.versions);
        return item.versions.length && !versions.length ? [] : [{ ...item, versions }];
      })
      .reduce<IssueItem[]>(upsertIssueItem, []);
  }

  /** One version as a write returned it (a draft saved, a plan sent back or executed), put into its item. */
  storeVersion(issueId: string, version: IssueItemVersion): void {
    if (version.sessionId && this.deletedSessions.has(version.sessionId)) return;
    if (this.deletedItems.has(version.issueItemId) || this.deletedVersions.has(version.id)) return;
    this.queryClient.setQueryData<IssueItem[]>(
      queryKeys.issueItems(issueId),
      (list) => list && withVersion(list, version),
    );
    this.touchActivities(issueId);
  }

  /**
   * A review the page was still saving on a version when it went away. Until the save is back the
   * cache holds the version as it was before, so a page that opens the version meanwhile starts
   * from this. Returns what to release it with.
   */
  holdReview(issueId: string, itemId: string, version: number, review: Review): number {
    const hold = ++this.holds;
    this.queryClient.setQueryData<HeldReview>(queryKeys.heldReview(issueId, itemId, version), { review, hold });
    return hold;
  }

  heldReview(issueId: string, itemId: string, version: number): Review | undefined {
    return this.queryClient.getQueryData<HeldReview>(queryKeys.heldReview(issueId, itemId, version))?.review;
  }

  /** The save is over: the review is no longer held, unless a later one was held for the version since. */
  releaseReview(issueId: string, itemId: string, version: number, hold: number): void {
    const key = queryKeys.heldReview(issueId, itemId, version);
    if (this.queryClient.getQueryData<HeldReview>(key)?.hold !== hold) return;
    this.queryClient.removeQueries({ queryKey: key, exact: true });
  }

  /** What the web holds of an issue's items is known to be out of date: pages that show them read them again. */
  refreshIssueItems(issueId: string): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.issueItems(issueId), exact: true });
  }

  /**
   * An entry of the register points at a version the list of its issue does not have: the push
   * that brought the version was lost, or the entry overtook it. The list is read again, once for
   * each state of the list, so that a version the server does not have either is not asked for forever.
   */
  ensureVersion(issueId: string, versionId: string): void {
    const key = queryKeys.issueItems(issueId);
    const list = this.queryClient.getQueryData<IssueItem[]>(key);
    if (!list || list.some((item) => item.versions.some((version) => version.id === versionId))) return;
    const asked = this.askedFor.get(list) ?? new Set<string>();
    if (asked.has(versionId)) return;
    this.askedFor.set(list, asked.add(versionId));
    this.refreshIssueItems(issueId);
  }

  /**
   * The query function of a timeline: the newest page (of `limit` items, else the server's own size),
   * with what was pushed while it was on its way.
   */
  async loadTimeline(sessionId: string, readPage?: ReadTimelinePage, limit?: number): Promise<Timeline> {
    const { page, behind } = await this.readItems(sessionId, limit === undefined ? undefined : { limit }, readPage);
    // The query puts the page into the cache within this turn of the event loop, after this returned it.
    if (behind) setTimeout(() => this.fillIn(sessionId), 0);
    return this.mergePending(sessionId, timelineFromPage(page));
  }

  /** Reads the page before the oldest item held, of `limit` items, else the server's own size. */
  async loadOlder(sessionId: string, readPage?: ReadTimelinePage, limit?: number): Promise<void> {
    const key = queryKeys.timeline(sessionId);
    const timeline = this.queryClient.getQueryData<Timeline>(key);
    const before = timeline?.hasOlder ? oldestItemId(timeline) : undefined;
    if (before === undefined) return;
    const { page, behind } = await this.readItems(
      sessionId,
      { ...(limit !== undefined && { limit }), before },
      readPage,
    );
    this.queryClient.setQueryData<Timeline>(
      key,
      (current) => current && this.mergePending(sessionId, prependOlder(current, page)),
    );
    if (behind) this.fillIn(sessionId);
  }

  /** Catches up over a page that was on its way when the pushes began; the next `ready` covers a failure. */
  private fillIn(sessionId: string): void {
    this.refreshTimeline(sessionId).catch((error: unknown) =>
      console.warn('could not catch up over a page read before the pushes', error),
    );
  }

  /**
   * The push channel keeps no history. After every (re)connection: read the pages again and
   * fill in what the subscribed timelines missed, including updates anywhere already loaded.
   */
  async afterReady(sessionIds: string[]): Promise<void> {
    this.generation++;
    this.coordinators.ready();
    this.deck.ready();
    void this.queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] !== 'deck' && !isPushMaintained(query.queryKey),
    });
    await Promise.all(
      sessionIds.map((sessionId) => {
        if (!this.queryClient.getQueryData(queryKeys.timeline(sessionId))) return;
        return this.catchingUp.get(sessionId) ?? this.startCatchUp(sessionId);
      }),
    );
  }

  /**
   * The open connection now also pushes these sessions' timelines (PushStream's change of sessions):
   * only they missed anything, so neither a new generation nor a read of the rest. What happened
   * before the change took effect is read: a timeline held is caught up (once more after the
   * catch-up on its way), and again when a page on its way (the first, an older one) has landed, for
   * it was asked for before.
   */
  afterSubscribed(sessionIds: string[]): Promise<void> {
    for (const [read, { sessionId, catchUp }] of this.reads)
      if (sessionIds.includes(sessionId) && !catchUp) this.crossed.add(read);
    return Promise.all(sessionIds.map((sessionId) => this.refreshTimeline(sessionId))).then(() => undefined);
  }

  /**
   * Catches one timeline up without a new connection: what a lost push left behind. Merged into the
   * catch-up already on its way, which then goes once more.
   */
  refreshTimeline(sessionId: string): Promise<void> {
    if (!this.queryClient.getQueryData(queryKeys.timeline(sessionId))) return Promise.resolve();
    const pending = this.catchingUp.get(sessionId);
    if (!pending) return this.startCatchUp(sessionId);
    this.catchUpAgain.add(sessionId);
    return pending;
  }

  private startCatchUp(sessionId: string): Promise<void> {
    const run = async () => {
      for (;;) {
        const generation = this.generation;
        try {
          await this.catchUp(sessionId);
          if (!this.catchUpAgain.delete(sessionId)) return;
        } catch (error) {
          // A failed request must not consume what was asked for since: its successor's ready, another catch-up.
          if (generation === this.generation && !this.catchUpAgain.delete(sessionId)) throw error;
        }
      }
    };
    // A catch-up from before a dispose that ends late must not unregister its successor.
    const work: Promise<void> = run().finally(() => {
      if (this.catchingUp.get(sessionId) !== work) return;
      this.catchingUp.delete(sessionId);
      this.catchUpAgain.delete(sessionId);
    });
    this.catchingUp.set(sessionId, work);
    return work;
  }

  /**
   * Shared timeline readers release buffered history only after the last reader leaves: the pending
   * area and the Session pane read the same session, and when the pending area unmounts first the
   * pane still merges these pushes in as it pages back.
   */
  retainTimeline(sessionId: string): () => void {
    this.timelineReaders.set(sessionId, (this.timelineReaders.get(sessionId) ?? 0) + 1);
    let retained = true;
    return () => {
      if (!retained) return;
      retained = false;
      const remaining = this.timelineReaders.get(sessionId)! - 1;
      if (remaining > 0) this.timelineReaders.set(sessionId, remaining);
      else {
        this.timelineReaders.delete(sessionId);
        this.forget(sessionId);
      }
    };
  }

  /** Drops what was kept for a timeline that is no longer looked at. */
  forget(sessionId: string): void {
    this.pendingItems.delete(sessionId);
  }

  /** Consume buffered updates only when their page is loaded; equal-time pushes win. */
  private mergePending(sessionId: string, timeline: Timeline): Timeline {
    const pending = this.pendingItems.get(sessionId);
    if (!pending) return timeline;
    const oldest = oldestItemId(timeline) ?? 0;
    const loaded: Item[] = [];
    for (const item of pending.values()) {
      if (item.id < oldest) continue;
      loaded.push(item);
      pending.delete(item.id);
    }
    if (pending.size === 0) this.pendingItems.delete(sessionId);
    return upsertItems(timeline, loaded);
  }

  private async catchUp(sessionId: string): Promise<void> {
    const key = queryKeys.timeline(sessionId);
    for (;;) {
      const generation = this.generation;
      const timeline = this.queryClient.getQueryData<Timeline>(key);
      if (!timeline) return;
      const oldest = oldestItemId(timeline) ?? 0;
      let before: number | undefined;
      let limit = Math.min(PAGE_MAX, timeline.items.length + CATCH_UP_EXTRA);
      // Walk backwards from one newest page: ongoing output cannot move this scan's end.
      // Never scan history preceding the range already loaded by the user.
      while (generation === this.generation) {
        const query = { limit, ...(before !== undefined && { before }) };
        const { page } = await this.readItems(sessionId, query, undefined, true);
        if (generation !== this.generation) break;
        this.queryClient.setQueryData<Timeline>(
          key,
          (current) =>
            current &&
            this.mergePending(
              sessionId,
              upsertItems(
                current,
                page.items.filter((item) => item.id >= oldest),
              ),
            ),
        );
        const first = page.items[0];
        if (!page.hasMore || !first || first.id <= oldest) return;
        before = first.id;
        // More was missed than expected: the rest in as few reads as possible.
        limit = PAGE_MAX;
      }
    }
  }

  /**
   * One page, with what was pushed while it was on its way. `behind`: a subscription or a new
   * connection took effect meanwhile, so the page may miss what happened before it.
   */
  private async readItems(
    sessionId: string,
    query?: ItemsQuery,
    readPage?: ReadTimelinePage,
    catchUp = false,
  ): Promise<{ page: ItemPage; behind: boolean }> {
    const nothing = { page: { items: [], hasMore: false, turnsBefore: 0 }, behind: false };
    for (;;) {
      if (this.deletedSessions.has(sessionId)) return nothing;
      const { generation, disposals } = this;
      const pushed = new Map<number, Item>();
      this.reads.set(pushed, { sessionId, catchUp });
      let page: ItemPage;
      try {
        page = await (readPage ? readPage(query) : this.api.listItems(sessionId, query));
      } finally {
        this.reads.delete(pushed);
      }
      if (this.deletedSessions.has(sessionId)) return nothing;
      if (disposals !== this.disposals) continue;
      // On equal timestamps, a push received during the read wins over its response.
      const items = page.items.map((item) => {
        const update = pushed.get(item.id);
        return update && update.updatedAt >= item.updatedAt ? update : item;
      });
      return { page: { ...page, items }, behind: generation !== this.generation || this.crossed.has(pushed) };
    }
  }
}

/** `one` in place of the entry with its id, or after the others. */
function replaceOrAppend<Entry extends { id: string }>(list: Entry[], one: Entry): Entry[] {
  const index = list.findIndex((held) => held.id === one.id);
  if (index === -1) return [...list, one];
  return list.map((held, position) => (position === index ? one : held));
}

function emptyCard(issue: Issue): WorkbenchCard {
  return { issue, glance: { category: { name: '', type: '' }, dependencies: [] } };
}

function workbenchChanged(a: Issue, b: Issue): boolean {
  return (
    a.state !== b.state ||
    a.endedAt !== b.endedAt ||
    JSON.stringify(a.dependsOn) !== JSON.stringify(b.dependsOn) ||
    a.run.status !== b.run.status ||
    a.board.categoryId !== b.board.categoryId ||
    a.run.endedAt !== b.run.endedAt ||
    JSON.stringify(a.run.attention) !== JSON.stringify(b.run.attention) ||
    JSON.stringify(a.run.shelf) !== JSON.stringify(b.run.shelf)
  );
}

function mergeActivities(initial: IssueActivity[], incoming: IssueActivity[]): IssueActivity[] {
  const byId = new Map(initial.map((a) => [a.id, a]));
  for (const activity of incoming) {
    const held = byId.get(activity.id);
    if (!held || held.updatedAt <= activity.updatedAt) byId.set(activity.id, activity);
  }
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function isIssueActivity(value: unknown): value is IssueActivity {
  if (!hasStringId(value)) return false;
  const a = value as Partial<IssueActivity>;
  return (
    typeof a.issueId === 'string' &&
    typeof a.kind === 'string' &&
    typeof a.createdAt === 'string' &&
    typeof a.updatedAt === 'string' &&
    typeof a.data === 'object' &&
    a.data !== null
  );
}

/** The list is newest first, like the server returns it. */
function upsertIssue(list: Issue[], issue: Issue): Issue[] {
  const held = list.find((item) => item.id === issue.id);
  if (held) return list.map((item) => (item === held ? newerIssue(held, issue) : item));
  return [...list, issue].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

/** The references with one in its place, by number, the highest first, as the server lists them. */
function upsertRef(list: IssueRef[], ref: IssueRef): IssueRef[] {
  if (list.some((held) => held.id === ref.id)) return list.map((held) => (held.id === ref.id ? newerRef(held, ref) : held));
  return [...list, ref].sort((a, b) => b.number - a.number);
}

function newerRef(held: IssueRef, incoming: IssueRef): IssueRef {
  return held.updatedAt > incoming.updatedAt ? held : incoming;
}

/**
 * The newer of two copies of an issue, carrying the newer copy of each of its sessions: the issue
 * and its sessions change separately, so an issue that is newer may still bring an older session.
 */
function newerIssue(held: Issue | undefined, incoming: Issue): Issue {
  if (!held) return incoming;
  const issue = held.revision > incoming.revision ? held : incoming;
  const older = issue === incoming ? held : incoming;
  const authoritative = withNewest(issue.run.sessions, issue.run.session);
  const ids = new Set(authoritative.map((s) => s.id));
  const retained = withNewest(older.run.sessions, older.run.session).filter(
    (s) => ids.has(s.id) || s.updatedAt >= issue.revision,
  );
  const sessions = mergeSessions(retained, authoritative);
  const main = retained.filter((s) => !ids.has(s.id)).reduce<Session | null>(newerSession, issue.run.session);
  const session = sessions.find((s) => s.id === main?.id) ?? null;
  if (issue.run.session === session && issue.run.sessions === sessions) return issue;
  return { ...issue, run: { ...issue.run, session, sessions } };
}

/** The issue with one of its sessions changed. */
function issueWithSession(issue: Issue, session: Session): Issue {
  const newest = newerSession(issue.run.session, session);
  const sessions = withNewest(mergeSessions(issue.run.sessions, [session]), newest);
  return { ...issue, run: { ...issue.run, session: newest, sessions } };
}

/**
 * The issue's newest session. Two copies of the same session: the later one; equal times mean the
 * same state and the incoming copy is taken. Two different sessions:
 * the one created later, which took over from the other (a plan executed in a new session).
 */
function newerSession(held: Session | null, incoming: Session | null): Session | null {
  if (!incoming) return held;
  if (!held) return incoming;
  if (held.id !== incoming.id) return createdOrder(held, incoming) < 0 ? incoming : held;
  return newerCopy(held, incoming);
}

function newerCopy(held: Session, incoming: Session): Session {
  return held.updatedAt > incoming.updatedAt ? held : incoming;
}

/** Oldest first, as the server lists them. */
function createdOrder(a: Session, b: Session): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

/** Every session of both lists, the newer copy of each, oldest first. */
function mergeSessions(held: Session[], incoming: Session[]): Session[] {
  const byId = new Map(held.map((session) => [session.id, session]));
  for (const session of incoming) {
    const other = byId.get(session.id);
    byId.set(session.id, other ? newerCopy(other, session) : session);
  }
  return [...byId.values()].sort(createdOrder);
}

/** The list with the newest session in it, as the copy the issue carries. */
function withNewest(sessions: Session[], newest: Session | null): Session[] {
  if (new Set(sessions.map((s) => s.id)).size !== sessions.length) sessions = mergeSessions([], sessions);
  if (!newest) return sessions;
  const index = sessions.findIndex((session) => session.id === newest.id);
  if (index === -1) return [...sessions, newest].sort(createdOrder);
  if (sessions[index] === newest) return sessions;
  return sessions.map((session, position) => (position === index ? newest : session));
}

/** The list is oldest first, like the server returns it. */
function upsertIssueItem(list: IssueItem[], item: IssueItem): IssueItem[] {
  const held = list.find((one) => one.id === item.id);
  if (held) return list.map((one) => (one === held ? newerIssueItem(held, item) : one));
  return [...list, item].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * The newer of two copies of an item, carrying the newer copy of each of its versions: a version
 * a write just returned may be newer than the one a push of the whole item brings after it.
 */
function newerIssueItem(held: IssueItem, incoming: IssueItem): IssueItem {
  const item = held.updatedAt > incoming.updatedAt ? held : incoming;
  return { ...item, versions: mergeVersions(held.versions, incoming.versions) };
}

/** Every version of both lists, the newer copy of each, by number. Equal times: the incoming copy. */
function mergeVersions(held: IssueItemVersion[], incoming: IssueItemVersion[]): IssueItemVersion[] {
  const byId = new Map(held.map((version) => [version.id, version]));
  for (const version of incoming) {
    const other = byId.get(version.id);
    byId.set(version.id, other && other.updatedAt > version.updatedAt ? other : version);
  }
  return [...byId.values()].sort((a, b) => a.version - b.version);
}

/** The list with one version put into its item. The text a version read on its own carries stays out of the list. */
function withVersion(list: IssueItem[], version: IssueItemVersion): IssueItem[] {
  const { content: _content, ...listed } = version as IssueItemVersion & { content?: string };
  return list.map((item) =>
    item.id === version.issueItemId ? { ...item, versions: mergeVersions(item.versions, [listed]) } : item,
  );
}

function hasSettings(value: unknown): boolean {
  const settings = typeof value === 'object' && value !== null ? (value as { settings?: unknown }).settings : undefined;
  return typeof settings === 'object' && settings !== null;
}

function hasPinned(value: unknown): boolean {
  return typeof value === 'object' && value !== null && Array.isArray((value as { pinned?: unknown }).pinned);
}

function hasStringId<T>(value: T | undefined): value is T & { id: string } {
  return typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string';
}

function isIssueItem(value: unknown): value is IssueItem {
  if (!hasStringId(value)) return false;
  const { issueId, versions } = value as { issueId?: unknown; versions?: unknown };
  return typeof issueId === 'string' && Array.isArray(versions);
}

function isItem(value: unknown): value is Item {
  if (typeof value !== 'object' || value === null) return false;
  const { id, sessionId } = value as { id?: unknown; sessionId?: unknown };
  return typeof id === 'number' && typeof sessionId === 'string';
}
