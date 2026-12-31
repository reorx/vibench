import {
  CancelledError,
  onlineManager,
  type InfiniteData,
  type Query,
  type QueryClient,
  type QueryFilters,
} from '@tanstack/react-query';
import { ApiError, OutcomeUnknownError, UnconfirmedResponseError, type ApiClient } from './api/client.ts';
import type {
  DeckCreateIssueInput,
  DeckIssueResponse,
  DeckPlannedInput,
  DeckStartInput,
  DeckStateInput,
  DeckUpdateIssueInput,
  DeckIssueWriteResponse,
  DeleteProjectInput,
  Issue,
  IssueActivity,
  IssueCommentInput,
  ProjectSummary,
  UpdateCoordinatorInput,
  User,
} from './api/types.ts';
import type { CoordinatorSync } from './coordinator-sync.ts';
import { DeckDrafts } from './deck-draft.ts';
import { deckQueries } from './deck-queries.ts';
import { queryKeys } from './query-keys.ts';

const deckOnly = { queryKey: queryKeys.deck.all };
type Detail = InfiniteData<DeckIssueResponse>;

function applies(query: Query, projects: Set<string>) {
  const [, kind, id] = query.queryKey;
  if (kind !== 'issue') return id == null || projects.has(String(id));
  const project = (query.state.data as Detail | undefined)?.pages[0]?.issue.projectId;
  return !project || projects.has(project);
}

// The three expiry times are in the Server's clock. Do not compare them with Date.now()
// on the client. Each active result owns at most one timer, even with several observers.
function expiry(query: Query) {
  const data = query.state.data as { pages?: unknown[] } | undefined;
  const first = (data?.pages?.[0] ?? data) as { asOf?: string; nextChangeAt?: string | null } | undefined;
  if (!first?.nextChangeAt || !first.asOf) return;
  return Date.parse(first.nextChangeAt) - Date.parse(first.asOf);
}

export class DeckSync {
  readonly drafts = new DeckDrafts();
  readonly read;
  private host = 'local';
  private user?: string;
  /** Nobody is known to be logged in since the page opened: what is read is read beside asking who is. */
  private opening = true;
  /** The push channel has been ready since the page opened, or since what was held was forgotten. */
  private readied = false;
  /** First reads the channel's first ready (or a change since) found on their way: kept, and read once more after. */
  private crossed = new Set<Query>();
  private generation = 0;
  private locks = new Set<string>();
  private pending = new Set<string>();
  private all = false;
  private legacy?: { projects: Set<string | undefined>; ids: Set<string | undefined> };
  private timers = new Map<Query, ReturnType<typeof setTimeout>>();

  constructor(
    private client: QueryClient,
    private api: ApiClient,
    private coordinators: CoordinatorSync,
    private storeComment: (activity: IssueActivity) => void,
  ) {
    this.read = deckQueries(api);
    this.user = client.getQueryData<User>(queryKeys.me)?.id;
    client.getQueryCache().subscribe((event) => {
      const q = event.query;
      if (q.queryKey[0] === 'me' && (event.type === 'removed' || event.type === 'updated')) {
        const next = event.type === 'removed' ? undefined : (q.state.data as User | undefined)?.id;
        if (next !== this.user) {
          // The page's first answer: what went out beside the question went out with the same login. A login
          // written by hand (the login page's) is another: whatever was asked before it is dropped.
          const same =
            this.opening && event.type === 'updated' && event.action.type === 'success' && !event.action.manual;
          if (!same) this.forget();
          this.user = next;
        }
        if (event.type === 'removed' || next !== undefined) this.opening = false;
      }
      if (q.queryKey[0] !== 'deck') return;
      // Keep stale content during a transient outage, but never for a vanished or inaccessible resource.
      if (event.type === 'updated' && event.action.type === 'error') {
        const error = q.state.error;
        if (error instanceof ApiError && (error.status === 403 || error.status === 404))
          q.setState({ data: undefined, dataUpdatedAt: 0 });
      }
      if (event.type === 'removed') this.crossed.delete(q);
      else if (event.type === 'updated' && q.state.fetchStatus === 'idle' && this.crossed.delete(q))
        queueMicrotask(() => void this.client.invalidateQueries({ queryKey: q.queryKey, exact: true }));
      // Appending retains the old head. Its timer must also survive a failed or slow
      // next page. Invalidation at the boundary cancels that page and refetches the head.
      if (event.type === 'removed' || !q.isActive()) {
        clearTimeout(this.timers.get(q));
        this.timers.delete(q);
      } else if (event.type === 'updated' && event.action.type === 'success' && !q.state.fetchMeta?.fetchMore) {
        this.schedule(q);
      }
    });
  }

  get identity() {
    return JSON.stringify([this.host, this.user]);
  }
  get epoch() {
    return this.generation;
  }

  setHost(host: string) {
    if (host === this.host) return;
    this.host = host;
    this.forget();
  }

  forget() {
    this.generation++;
    this.locks.clear();
    this.drafts.clear();
    this.pending.clear();
    this.all = false;
    this.legacy = undefined;
    this.readied = false;
    this.client.removeQueries(deckOnly);
  }

  private schedule(q: Query) {
    clearTimeout(this.timers.get(q));
    this.timers.delete(q);
    const delay = expiry(q);
    if (!delay || delay < 0 || delay > 2147483647) return;
    this.timers.set(
      q,
      setTimeout(() => {
        this.timers.delete(q);
        if (q.isActive()) void this.client.invalidateQueries({ queryKey: q.queryKey, exact: true });
      }, delay),
    );
  }

  // A new connection replaces even an unfinished initial read (invalidate alone would join it). The
  // first one finds the page's first reads on their way, sent beside it: they are shown, then read again.
  ready() {
    this.pending.clear();
    this.all = false;
    this.legacy = undefined;
    if (this.readied) {
      void this.client.cancelQueries(deckOnly);
      void this.client.invalidateQueries(deckOnly);
      return;
    }
    this.readied = true;
    this.readAgain(deckOnly);
  }

  /** Reads what is shown again. A first read on its way has nothing to show in its place: it lands, then goes again. */
  private readAgain(filters: QueryFilters) {
    const first = (q: Query) => q.state.data === undefined && q.state.fetchStatus !== 'idle';
    for (const q of this.client.getQueryCache().findAll(filters)) if (first(q)) this.crossed.add(q);
    const others = { ...filters, predicate: (q: Query) => !first(q) && (filters.predicate?.(q) ?? true) };
    if (!this.client.getQueryCache().findAll(others).length) return;
    void this.client.cancelQueries(others);
    void this.client.invalidateQueries(others);
  }

  activity(id: string) {
    const project =
      this.client.getQueryData<Detail>(queryKeys.deck.issue(id))?.pages[0]?.issue.projectId ??
      this.client.getQueryData<Issue>(queryKeys.issue(id))?.projectId;
    this.refresh(project);
  }

  // Collapse a burst into one refresh per affected query. Even an uncooperative transport cannot
  // write its old response over newer content after TanStack cancels the request.
  refresh(projectId?: string) {
    if (this.all || (projectId && this.pending.has(projectId))) return;
    const enqueue = this.pending.size === 0;
    if (projectId) this.pending.add(projectId);
    else this.all = true;
    if (!enqueue) return;
    const generation = this.generation;
    queueMicrotask(() => {
      if (generation !== this.generation || (!this.all && !this.pending.size)) return;
      const projects = this.pending;
      const all = this.all;
      this.pending = new Set();
      this.all = false;
      const legacy = this.legacy;
      this.legacy = undefined;
      if (legacy) this.refreshLegacy(legacy.projects, legacy.ids);
      const filters = { ...deckOnly, predicate: (q: Query) => all || applies(q, projects) };
      this.readAgain(filters);
    });
  }

  // Thin acknowledgements never enter the old pages' complete, revisioned Issue caches.
  changed(projectId: string | undefined, issueIds?: string[]) {
    this.refresh(projectId);
    const legacy = (this.legacy ??= { projects: new Set<string | undefined>(), ids: new Set<string | undefined>() });
    legacy.projects.add(projectId);
    if (!issueIds) legacy.ids.add(undefined);
    else for (const id of issueIds) legacy.ids.add(id);
  }

  private refreshLegacy(projects: Set<string | undefined>, ids: Set<string | undefined>) {
    const filters = {
      predicate: (q: Query) => {
        const [kind, id] = q.queryKey;
        if (kind === 'projects' || kind === 'workbench') return true;
        const here = projects.has(undefined) || projects.has(String(id));
        if (kind === 'issues' || kind === 'issue-refs') return here;
        // Named by itself, not by an Issue of it: its name, or whether it is deleted.
        if (kind === 'project') return here && ids.has(undefined);
        return (kind === 'issue' || kind === 'activities') && (ids.has(undefined) || ids.has(String(id)));
      },
    };
    void this.client.cancelQueries(filters);
    void this.client.invalidateQueries(filters);
  }

  private async once<T>(key: string, send: () => Promise<T>, settle: (answer?: T) => void): Promise<T> {
    if (!onlineManager.isOnline()) throw new ApiError(0, 'offline', '连接不可用，未发送。');
    if (this.locks.has(key)) throw new ApiError(409, 'deck_busy', '正在提交，请稍候。');
    const generation = this.generation;
    this.locks.add(key);
    let result: T | undefined;
    try {
      result = await send();
      if (this.generation !== generation) throw new CancelledError();
      return result;
    } catch (error) {
      if (this.generation !== generation) throw new CancelledError();
      if (error instanceof ApiError && !(error instanceof UnconfirmedResponseError) && error.code !== 'network_error')
        throw error;
      throw new OutcomeUnknownError(String(error));
    } finally {
      if (this.generation === generation) {
        this.locks.delete(key);
        settle(result);
      }
    }
  }

  start(input: DeckStartInput) {
    return this.once(
      'composer:' + input.projectId,
      () => this.api.startDeck(input),
      () => {
        this.changed(input.projectId, input.issueIds);
        this.coordinators.poke();
      },
    );
  }

  create(input: DeckCreateIssueInput) {
    return this.once(
      'composer:' + input.projectId,
      () => this.api.createDeckIssue(input),
      (answer) => this.changed(input.projectId, answer && [answer.id]),
    );
  }

  private project<T>(id: string, send: () => Promise<T>) {
    return this.once('project:' + id, send, () => this.changed(id));
  }
  renameProject(id: string, name: string) {
    return this.project(id, () => this.api.renameProject(id, name));
  }
  moveProject(id: string, path: string) {
    return this.project(id, () => this.api.moveProject(id, path));
  }
  /** One deleted before, of the same folder, comes back as it was. */
  addProject(input: { path: string; deviceId: string }) {
    return this.once(
      'project:add',
      () => this.api.addProject(input),
      (answer) => {
        if (answer) this.added(answer);
        this.changed(answer?.id);
      },
    );
  }
  /** There at once for the page that opens it, before the lists are read again. */
  private added({ dir: _dir, restored: _restored, ...project }: Awaited<ReturnType<ApiClient['addProject']>>) {
    this.client.setQueryData(queryKeys.project(project.id), project);
    this.client.setQueryData<ProjectSummary[]>(queryKeys.projects, (list) =>
      list && !list.some(({ id }) => id === project.id)
        ? [...list, { ...project, categoryCounts: [], lastActivityAt: null, lastIssueCreatedAt: null }]
        : list,
    );
  }
  /** Its Coordinators in `seen` are ended with it. */
  deleteProject(id: string, seen: DeleteProjectInput) {
    return this.project(id, () => this.api.deleteProject(id, seen)).finally(() => this.coordinators.poke());
  }
  restoreProject(id: string) {
    return this.project(id, () => this.api.restoreProject(id));
  }

  private write(id: string, send: () => Promise<DeckIssueWriteResponse>) {
    return this.once('issue:' + id, send, (answer) => this.changed(answer?.projectId, [id]));
  }

  update(id: string, input: DeckUpdateIssueInput) {
    return this.write(id, () => this.api.updateDeckIssue(id, input));
  }
  planned(id: string, input: DeckPlannedInput) {
    return this.write(id, () => this.api.setDeckPlanned(id, input));
  }
  state(id: string, input: DeckStateInput) {
    return this.write(id, () => this.api.setDeckState(id, input));
  }
  comment(id: string, input: IssueCommentInput) {
    return this.once(
      'comment:' + id,
      () => this.api.addIssueComment(id, input),
      (answer) => {
        if (answer) this.storeComment(answer);
        else this.changed(undefined, [id]);
      },
    );
  }
  end(id: string, projectId: string) {
    return this.once(
      'end:' + id,
      () => this.coordinators.end(id),
      () => this.refresh(projectId),
    );
  }
  /** From the row's menu and from the work page's title menu: the row says how it stands. */
  setQuotaAlerts(id: string, projectId: string, on: boolean) {
    return this.once(
      'quota-alerts:' + id,
      () => this.coordinators.setQuotaAlerts(id, on),
      () => this.refresh(projectId),
    );
  }
  /** From the card over its input, and from the page that lists those changed by hand. */
  setAutopilot(id: string, projectId: string | null, change: NonNullable<UpdateCoordinatorInput['autopilot']>) {
    return this.once(
      'autopilot:' + id,
      () => this.coordinators.setAutopilot(id, change),
      () => this.refresh(projectId ?? undefined),
    );
  }
  /** From every place that shows whether it is muted: the rows of all of them say so. */
  setNoticeMute(id: string, projectId: string, mute: UpdateCoordinatorInput['noticeMute']) {
    return this.once(
      'notice-mute:' + id,
      () => this.coordinators.setNoticeMute(id, mute),
      () => this.refresh(projectId),
    );
  }
  reopen(id: string, projectId: string) {
    return this.once(
      'reopen:' + id,
      () => this.coordinators.reopen(id),
      () => this.refresh(projectId),
    );
  }
}
