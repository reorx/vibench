import type { FlagAction } from './coordinator-flag-reports.ts';
import { CancelledError, replaceEqualDeep, type QueryClient } from '@tanstack/react-query';
import { ApiError, type ApiClient } from './api/client.ts';
import type {
  ClaudeProvider,
  CoordinatorArtifactAnnotationsResponse,
  WorkerDisplayInput,
  CoordinatorBlockSummary,
  CreateCoordinatorInput,
  CoordinatorRouterModelInput,
  CoordinatorRouterThresholdInput,
  CoordinatorRouterSwitchResponse,
  CoordinatorDetail,
  CoordinatorGuidelinesInput,
  CoordinatorOverviewRead,
  CoordinatorParts,
  CoordinatorMessageInput,
  CoordinatorQuestion,
  CoordinatorQuestionFeedbackInput,
  CoordinatorQuestionGroupAnswerInput,
  CoordinatorQuestionGroupCancelInput,
  CoordinatorQuestionGroupCancelResponse,
  CoordinatorSummary,
  CoordinatorThreadPage,
  CoordinatorThreadQuery,
  CoordinatorUpdatedEvent,
  UpdateCoordinatorInput,
} from './api/types.ts';
import { takeoverConflict } from './coordinator-error.ts';
import { type Outgoing, outgoingInput } from './coordinator-outbox.ts';
import { refPictures, refSpot } from './coordinator-annotations.ts';
import { isCancelled, isQueuedInput, type ThreadEntry } from './coordinator-thread.ts';
import { workerViews } from './coordinator-view.ts';
import {
  applyEntry,
  applyRead,
  emptyThreadCache,
  keepAround,
  letGoOfTail,
  type InView,
  RECLAIM_OVER,
  newGeneration,
  nextRead,
  resumeRound,
  type SeqRange,
  startRound,
  type ThreadCache,
  type ThreadShown,
} from './coordinator-thread-cache.ts';
import { guidelinesChanged } from './own-guidelines.ts';
import { queryKeys } from './query-keys.ts';

// The Coordinator pages' share of the sync (kb/plans/coordinator/first-ui.md「粗刷新、分页和连接代次」):
// what is read, kept and dropped for the home page and the work page. Part of ServerSync, which hands
// it the pushes and each `ready`.
//
// - A connection generation starts with each `ready`. A response to a request of an earlier one is
//   dropped; a write answered late is read again instead, and never sent again by itself. `rev` is
//   only compared within a generation.
// - The first `ready` since the page opened (or since `forget`) finds the first reads on their way, sent
//   beside the push channel instead of after it. They still land, as the earlier generation's: anything
//   of this one is newer. What a page looks at is then read once more, for what happened in between.
// - A coarse push (`coordinator.updated`) updates the summary and has an open Coordinator read again:
//   the overview, then the Thread's pages past what is checked. At most one such round at a time per
//   Coordinator, one more after it for whatever asked meanwhile.
// - Only what a mounted page watches is read again, on a push, a `ready` or a catch-up (`poke`).

export type CoordinatorApi = Pick<
  ApiClient,
  | 'listCoordinators'
  | 'createCoordinator'
  | 'getCoordinator'
  | 'markCoordinatorActive'
  | 'markCoordinatorRead'
  | 'markCoordinatorDeputySeen'
  | 'markCoordinatorArtifactOpened'
  | 'inspectContext'
  | 'getCoordinatorThread'
  | 'getCoordinatorEntry'
  | 'getCoordinatorBlock'
  | 'sendCoordinatorMessage'
  | 'cancelCoordinatorMessage'
  | 'interruptCoordinatorWorker'
  | 'archiveCoordinatorWorker'
  | 'takeOverCoordinatorWorker'
  | 'handBackCoordinatorWorker'
  | 'answerCoordinatorQuestionGroup'
  | 'cancelCoordinatorQuestions'
  | 'lookAtCoordinatorQuestions'
  | 'showCoordinatorQuestion'
  | 'setCoordinatorQuestionFeedback'
  | 'addDeputyPassage'
  | 'removeDeputyPassage'
  | 'renameCoordinator'
  | 'updateCoordinator'
  | 'setCoordinatorGuidelines'
  | 'switchCoordinatorRouterModel'
  | 'setCoordinatorRouterThreshold'
  | 'switchCoordinatorRouter'
  | 'switchCoordinatorWorker'
  | 'setCoordinatorWorkerDisplay'
  | 'reloadCoordinatorPreference'
  | 'endCoordinator'
  | 'reopenCoordinator'
  | 'retryCoordinatorRouter'
  | 'interruptCoordinatorRouter'
>;

type Passages = NonNullable<NonNullable<CoordinatorQuestion['feedback']>['preferences']>;

export type CoordinatorThreadCache = ThreadCache<ThreadEntry, CoordinatorBlockSummary>;
/** What of the Thread's cache the work page draws (threadShown). */
export type CoordinatorThreadShown = ThreadShown<ThreadEntry, CoordinatorBlockSummary>;

/**
 * Whom the user's words go to besides the Router (POST /messages `to`, `via`, `reactivate`), or what words to the
 * Router point at (`refs`) and do with files to review (`review`); and what the page calls the message (`sendId`).
 */
type Target = Omit<CoordinatorMessageInput, 'text' | 'attachments'>;

/** Which read wrote a part. */
interface Stamp {
  gen: number;
  rev: number;
}

export interface CoordinatorList {
  coordinators: CoordinatorSummary[];
  stamps: Record<string, Stamp>;
}

/** `questions` is when the list was last read; what an answer's receipt wrote since is marked by `n`. */
type Part = 'summary' | 'meta' | 'router' | 'questions' | 'rest';

// A snapshot is the query value. Keep its identity through TanStack's structural sharing
// so the sync can associate ordering information with exactly this cache lifetime.
export class CoordinatorOverview {
  constructor(
    readonly detail: CoordinatorDetail,
    readonly reads: number,
    readonly denied?: ApiError,
  ) {}
}

interface OverviewRecord extends CoordinatorOverview {
  stamps: Record<Part, Stamp>;
  digests: Partial<CoordinatorOverviewRead['digests']>;
  /**
   * The Questions an answer's receipt wrote, by `n`, each with that receipt's stamp: two answers can
   * come back in either order, so one says nothing about how old what is held of another is.
   */
  answered: Record<number, Stamp>;
}

/** A command's answer brings some of the overview's parts. */
type Parts = Partial<Pick<CoordinatorDetail, 'summary' | 'meta' | 'router'>> & { rev: number };

interface Run {
  again: boolean;
  /** The first `ready` came while it was on its way: once it has landed, its generation is over. */
  crossed?: boolean;
  pendingPush?: string;
  done: Promise<void>;
  /** What the observer asked to be told when this run ends (read to its end, or not). */
  ended?: (completed: boolean) => void;
}

/** The traffic recorder's view of the rounds (lib/traffic-recorder.ts). Runs are named `list`, `coordinator <id>`. */
export interface RoundObserver {
  /** A push asked for this run: the Coordinator it is about is open. */
  asked(name: string): void;
  /**
   * The run starts; what it returns is called once the run ended: true when read to its end, false
   * when it failed or a new connection dropped it.
   */
  round(name: string): ((completed: boolean) => void) | undefined;
}

/** The names of the runs that read what a page looks at: the home page's list, a Coordinator (its ID follows). */
const LIST = 'list';
const COORDINATOR = 'coordinator ';

/** How many entries a page asks for while checking. */
const PAGE = 200;

function queuedInputs(cache: CoordinatorThreadCache) {
  const queued: number[] = [];
  for (const [seq, { value }] of cache.entries) if (isQueuedInput(value)) queued.push(seq);
  return queued;
}

/** How many rounds in a row a higher watermark seen on the way may start without anything else asking. */
const CHAIN = 5;
/** What is read around one entry the user goes to: this many before it, in a page of `AROUND_PAGE`. */
const AROUND = 25;
const AROUND_PAGE = 50;

const newer = (held: Stamp | undefined, read: Stamp) =>
  !held || read.gen > held.gen || (read.gen === held.gen && read.rev >= held.rev);

export class CoordinatorSync {
  private readonly queryClient: QueryClient;
  private readonly api: CoordinatorApi;

  /** Reads a Worker session's timeline again (ServerSync.refreshTimeline). */
  private readonly catchUpSession: (sessionId: string) => Promise<void>;
  private gen = 0;
  /** A reconnect may repeat a read. A different login or pairing must not even issue it. */
  private loginStart = 0;
  /** The oldest generation whose reads still land: the one of now, but for the page's first reads. */
  private landing = 0;
  private readied = false;
  private listWatchers = 0;
  private readonly records = new WeakMap<CoordinatorOverview, OverviewRecord>();
  private readonly awaitingRead = new Set<string>();
  /** The versions of files the server was told the user opened. */
  private readonly opened = new Set<string>();
  private readonly lastRead = new Map<string, number>();
  private readonly watched = new Map<string, number>();
  private readonly kept = new Map<string, { push: () => void; stop: () => void; drop: () => void }>();
  private readonly sessions = new Map<string, number>();
  /** The first seq each open Thread has in view, for what a long catch-up reads first. */
  private readonly inView = new Map<string, InView>();
  /** Monotonic clock, advanced between scripted steps by the story runtime. */
  pushNow = () => performance.now();
  private readonly pushes = new Map<string, { next: number; timer?: ReturnType<typeof setTimeout> }>();
  private readonly runs = new Map<string, Run>();
  /** Rows pushed while the list was not read yet: merged into it when it is. */
  private readonly early = new Map<string, { summary: CoordinatorSummary; stamp: Stamp }>();
  private observer: RoundObserver | undefined;
  /** Who is told once a message the user asked to cancel is cancelled, by Coordinator and the message's seq. */
  private readonly cancels = new Map<string, Map<number, (entry: ThreadEntry) => void>>();

  constructor(queryClient: QueryClient, api: CoordinatorApi, catchUpSession: (sessionId: string) => Promise<void>) {
    this.queryClient = queryClient;
    this.api = api;
    this.catchUpSession = catchUpSession;
  }

  // ---- what is held ----

  list(): CoordinatorSummary[] | undefined {
    return this.queryClient.getQueryData<CoordinatorList>(queryKeys.coordinators)?.coordinators;
  }

  private snapshot(id: string) {
    return this.queryClient.getQueryData<CoordinatorOverview>(queryKeys.coordinator(id));
  }

  detail(id: string): OverviewRecord | undefined {
    const view = this.snapshot(id);
    return view && this.records.get(view);
  }

  private changeOverview(id: string, change: (held?: OverviewRecord) => OverviewRecord | undefined): void {
    const held = this.detail(id);
    const next = change(held);
    if (!next || next === held) return;
    // rev orders reads but is not itself displayed. Share unchanged parts even on a real update.
    const detail = held ? replaceEqualDeep(held.detail, { ...next.detail, rev: held.detail.rev }) : next.detail;
    if (held && detail === held.detail && held.reads === next.reads && held.denied === next.denied) {
      // Only the sync sees these fields. Never mutate the snapshot or the data sent with a read.
      held.stamps = next.stamps;
      held.digests = next.digests;
      held.answered = next.answered;
      return;
    }
    const shared = detail.rev === next.detail.rev ? detail : { ...detail, rev: next.detail.rev };
    const view = new CoordinatorOverview(shared, next.reads, next.denied);
    this.records.set(view, { ...next, detail: shared });
    this.queryClient.setQueryData(queryKeys.coordinator(id), view);
  }

  thread(id: string): CoordinatorThreadCache {
    return this.queryClient.getQueryData<CoordinatorThreadCache>(queryKeys.coordinatorThread(id)) ?? emptyThreadCache();
  }

  // ---- what is looked at ----

  watchList(): () => void {
    this.listWatchers += 1;
    return once(() => {
      this.listWatchers -= 1;
    });
  }

  /** Speculative reads never ask for a second round while a read is already in flight. */
  prefetch(id: string): Promise<void> {
    if (this.watched.has(id) || Date.now() - (this.lastRead.get(id) ?? -Infinity) <= 10_000) return Promise.resolve();
    return this.runs.get(COORDINATOR + id)?.done ?? this.refresh(id);
  }

  /** One owner per page. A push in a hidden tab leaves one read due, even if the throttle expires meanwhile. */
  keep(id: string, tab: EventTarget & { visibilityState: string } = document): () => void {
    let next = 0;
    let dirty = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      dirty = false;
    };
    const read = () => {
      if (!dirty || this.watched.has(id) || tab.visibilityState !== 'visible') return;
      const left = next - this.pushNow();
      if (left > 0) {
        clearTimeout(timer);
        timer = setTimeout(read, Math.ceil(left));
        return;
      }
      const run = this.runs.get(COORDINATOR + id);
      if (run) {
        run.pendingPush = id;
        return;
      }
      stop();
      next = this.pushNow() + 30_000;
      this.quietly(this.refresh(id));
    };
    const drop = once(() => {
      stop();
      tab.removeEventListener('visibilitychange', read);
      this.kept.delete(id);
      if (!this.watched.has(id)) {
        this.inView.delete(id);
        this.reclaim(id);
      }
    });
    tab.addEventListener('visibilitychange', read);
    this.kept.set(id, {
      push: () => {
        dirty = true;
        read();
      },
      stop,
      drop,
    });
    return drop;
  }

  watch(id: string): () => void {
    this.kept.get(id)?.stop();
    this.awaitingRead.add(id);
    const leave = counted(this.watched, id);
    return once(() => {
      leave();
      if (!this.watched.has(id)) {
        this.awaitingRead.delete(id);
        if (!this.kept.has(id)) this.inView.delete(id);
        this.reclaim(id);
        clearTimeout(this.pushes.get(id)?.timer);
        this.pushes.delete(id);
      }
    });
  }

  viewport(id: string, view: Omit<InView, 'leftAt'>): void {
    const previous = this.inView.get(id);
    // Remember what was already here when following stopped, even as the viewport moves.
    const leftAt = view.atEnd
      ? 0
      : previous && !previous.atEnd
        ? previous.leftAt
        : (this.thread(id).segments.at(-1)?.to ?? 0);
    this.inView.set(id, { ...view, leftAt });
    // A large batch can leave more than the limit pinned by the old viewport until the follower catches up.
    if (previous?.atEnd && view.atEnd && view.to > previous.to && this.thread(id).entries.size > RECLAIM_OVER)
      this.reclaim(id);
  }

  backToLatest(id: string): void {
    this.inView.delete(id);
    this.reclaim(id);
  }

  private reclaim(id: string) {
    const open = this.watched.has(id);
    this.changeThread(id, (cache) => keepAround(cache, this.inView.get(id), { open, queued: queuedInputs(cache) }));
  }

  /** A Worker session open in the right column: caught up along with the page. */
  watchSession(sessionId: string): () => void {
    return counted(this.sessions, sessionId);
  }

  // ---- reading ----

  refreshList(): Promise<void> {
    return this.single(LIST, () => this.readList());
  }

  async markActive(id: string, idleMs: number): Promise<void> {
    await this.api.markCoordinatorActive(id, { idleMs });
  }

  /** Personal progress has no business revision. An older snapshot can carry a newer mark. */
  async markRead(id: string, seq: number): Promise<void> {
    const gen = this.gen;
    const { readSeq } = await this.api.markCoordinatorRead(id, { seq });
    if (gen === this.gen) this.storeMarks(id, { readSeq });
  }

  /** The user looked at what the deputy took, up to entry `seq`: nothing of it is new to them any more. */
  async markDeputySeen(id: string, seq: number): Promise<void> {
    const gen = this.gen;
    const { deputySeenSeq } = await this.api.markCoordinatorDeputySeen(id, { seq });
    if (gen !== this.gen) return;
    this.storeMarks(id, { deputySeenSeq, deputyUnseen: 0 });
    // Their rows have the count only: no push says it changed.
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.deck.allCoordinators });
  }

  /**
   * The viewer shows this version of a file. Told once; what changes with it comes with the push. One that failed is
   * told again when it is shown again.
   */
  async markArtifactOpened(id: string, { n, version }: { n: number; version: number }): Promise<void> {
    const key = `${id} A${n}-${version}`;
    if (this.opened.has(key)) return;
    this.opened.add(key);
    try {
      await this.api.markCoordinatorArtifactOpened(id, { n, version });
    } catch (error) {
      this.opened.delete(key);
      throw error;
    }
  }

  private storeMarks(id: string, marks: Marks): void {
    this.mergeMarks(id, marks);
    this.queryClient.setQueryData<CoordinatorList>(
      queryKeys.coordinators,
      (held) =>
        held && {
          ...held,
          coordinators: held.coordinators.map((row) => (row.id === id ? withMarks(row, marks) : row)),
        },
    );
  }

  private mergeMarks(id: string, marks: Marks): void {
    const held = this.detail(id);
    if (!held) return;
    const summary = withMarks(held.detail.summary, marks);
    if (summary === held.detail.summary) return;
    this.changeOverview(id, () => ({
      ...held,
      digests: without(held.digests, 'summary'),
      detail: { ...held.detail, readSeq: summary.readSeq, summary },
    }));
  }

  refresh(id: string): Promise<void> {
    const push = this.pushes.get(id);
    if (push) {
      clearTimeout(push.timer);
      delete push.timer;
    }
    return this.single(COORDINATOR + id, () => this.readCoordinator(id));
  }

  /** The query function of the home page's list. */
  async loadList(): Promise<CoordinatorList> {
    return this.load(
      () => this.single(LIST, () => this.readList(), { join: true }),
      () => this.queryClient.getQueryData<CoordinatorList>(queryKeys.coordinators),
    );
  }

  /** The query function of a work page: the overview and the Thread's latest page. */
  async loadDetail(id: string): Promise<CoordinatorOverview> {
    return this.load(
      () => this.single(COORDINATOR + id, () => this.readCoordinator(id), { join: true }),
      () => this.snapshot(id),
    );
  }

  /** Who is told of each round (the traffic recorder, while it records). */
  observe(observer: RoundObserver | undefined): void {
    this.observer = observer;
  }

  private readonly inspections = new Set<AbortController>();
  private readonly contextUpdates = new Set<(id: string | null) => void>();

  onContextUpdate(fn: (id: string | null) => void) {
    this.contextUpdates.add(fn);
    return () => {
      this.contextUpdates.delete(fn);
    };
  }

  // A read-only snapshot is independent of the push stream. Logout and unmount invalidate even a late success.
  async inspect<T>(
    id: string,
    signal: AbortSignal,
    fn: (reader: ReturnType<ApiClient['inspectContext']>) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    this.inspections.add(controller);
    const combined = AbortSignal.any([signal, controller.signal]);
    try {
      combined.throwIfAborted();
      // The story server passes API methods through its asynchronous version gate.
      const reader = await this.api.inspectContext(id, combined);
      combined.throwIfAborted();
      const result = await fn(reader);
      combined.throwIfAborted();
      return result;
    } finally {
      this.inspections.delete(controller);
    }
  }

  ready(): void {
    this.gen += 1;
    if (this.readied) {
      this.landing = this.gen;
      this.dropRuns();
    }
    this.readied = true;
    this.early.clear();
    for (const [name, run] of this.runs) run.crossed = name === LIST || name.startsWith(COORDINATOR);
    for (const [key, cache] of this.queryClient.getQueriesData<CoordinatorThreadCache>({
      queryKey: ['coordinator-thread'],
    })) {
      // A first read on its way still belongs to the generation it began in: the Thread's turns after it.
      if (cache && !this.runs.has(COORDINATOR + String(key[1])))
        this.queryClient.setQueryData(key, newGeneration(cache));
    }
    this.catchUpCoordinators();
  }

  /** A first read that began before the channel was ready has ended: from here on this generation's, read again if looked at. */
  private afterCrossing(name: string, asked: boolean): void {
    if (name === LIST) {
      if (asked || this.listWatchers > 0) this.quietly(this.refreshList());
      return;
    }
    const id = name.slice(COORDINATOR.length);
    if (this.queryClient.getQueryData(queryKeys.coordinatorThread(id))) this.changeThread(id, newGeneration);
    if (asked || this.watched.has(id)) this.quietly(this.refresh(id));
  }

  /** Reads what is looked at again, without a push having said so: back in front, or the slow timer. */
  poke(): void {
    this.catchUpCoordinators();
    for (const sessionId of this.sessions.keys()) this.quietly(this.catchUpSession(sessionId));
  }

  updated({ rev, summary }: CoordinatorUpdatedEvent): void {
    for (const listener of this.contextUpdates) listener(summary.id);
    const stamp = { gen: this.gen, rev };
    if (this.queryClient.getQueryData(queryKeys.coordinators)) this.storeRow(summary, stamp);
    else if (newer(this.early.get(summary.id)?.stamp, stamp)) this.early.set(summary.id, { summary, stamp });
    this.storeParts(summary.id, { rev, summary }, this.gen);
    if (this.watched.has(summary.id)) this.observer?.asked(COORDINATOR + summary.id);
    this.pushRefresh(summary.id);
  }

  private pushRefresh(id: string) {
    if (!this.watched.has(id)) return this.kept.get(id)?.push();
    const run = this.runs.get(COORDINATOR + id);
    if (run) {
      run.pendingPush = id;
      return;
    }
    const now = this.pushNow();
    const push = this.pushes.get(id);
    if (push && now < push.next) {
      push.timer ??= setTimeout(
        () => {
          delete push.timer;
          this.pushRefresh(id);
        },
        Math.ceil(push.next - now),
      );
      return;
    }
    clearTimeout(push?.timer);
    this.pushes.set(id, { next: now + 1000 });
    this.quietly(this.refresh(id));
  }

  // ---- the Thread beyond what a round reads ----

  /** The page before the oldest entry held. */
  loadOlder(id: string): Promise<void> {
    return this.single(`older ${id}`, async () => {
      const first = this.thread(id).segments[0];
      if (first && first.from > 1) await this.readPage(id, { before: first.from });
      return false;
    });
  }

  /** What follows a stretch of history that stops at `after`. */
  loadGap(id: string, after: number): Promise<void> {
    return this.single(`gap ${id} ${after}`, async () => {
      await this.readPage(id, { after });
      return false;
    });
  }

  /** The other side of a gap, ending immediately before the lower stretch. */
  loadGapEnd(id: string, before: number): Promise<void> {
    return this.single(`gap-end ${id} ${before}`, async () => {
      await this.readPage(id, { before });
      return false;
    });
  }

  /** The latest page, for a reader who only has history loaded and asks for what is new. */
  loadLatest(id: string): Promise<void> {
    return this.single(`latest ${id}`, async () => {
      await this.readPage(id, {});
      return false;
    });
  }

  /**
   * A block the pages read hold nothing of (the Router's current one, from a link to it): found by
   * its number, then the page from where it starts.
   */
  loadBlock(id: string, n: number): Promise<void> {
    return this.single(`block ${id} ${n}`, async () => {
      const gen = this.gen;
      const { block } = await this.api.getCoordinatorBlock(id, n);
      if (gen < this.loginStart) return false;
      const first = Math.min(block.inputs.firstSeq ?? Infinity, block.outputs.firstSeq ?? Infinity);
      if (Number.isFinite(first)) await this.readPage(id, { after: first - 1 });
      return false;
    });
  }

  /**
   * The page holding entry `seq`, from a little before it: an answer card long past what is loaded.
   * `seq` runs from 1 without holes, so the cursor is arithmetic. A stretch read this way is a segment
   * like any other, with its gap to the rest.
   */
  loadAt(id: string, seq: number): Promise<void> {
    return this.single(`at ${id} ${seq}`, async () => {
      await this.readPage(id, { after: Math.max(0, seq - AROUND), limit: AROUND_PAGE });
      return false;
    });
  }

  /**
   * One entry in full, for what quotes it away from its place (a card showing a Worker's reply). It
   * is not put in the Thread's cache: an entry alone belongs to no loaded stretch and would be drawn
   * between whatever is there. What is already loaded in full is returned without asking.
   */
  async readEntry(id: string, seq: number): Promise<ThreadEntry> {
    const held = this.thread(id).entries.get(seq)?.value;
    if (held && !held.truncated) return held;
    return (await this.api.getCoordinatorEntry(id, seq)).entry;
  }

  /** An entry cut short, read in full. */
  loadEntry(id: string, seq: number): Promise<void> {
    return this.single(`entry ${id} ${seq}`, async () => {
      const gen = this.gen;
      const cacheGen = this.thread(id).gen;
      const { rev, entry, blocks } = await this.api.getCoordinatorEntry(id, seq);
      if (gen === this.gen) this.changeThread(id, (cache) => applyEntry(cache, { gen: cacheGen, rev, entry, blocks }));
      return false;
    });
  }

  // ---- commands: sent once; what an earlier connection answers is read again, not applied ----

  async create(
    projectId: string,
    provider?: ClaudeProvider,
    options?: Omit<CreateCoordinatorInput, 'projectId' | 'provider'>,
  ): Promise<string> {
    const gen = this.gen;
    try {
      const detail = await this.api.createCoordinator(projectId, provider, options);
      if (gen === this.gen) this.storeDetail(detail, gen);
      return detail.summary.id;
    } catch (error) {
      // Its answer may be all that was lost: the list says whether it is there.
      if (gen >= this.loginStart) this.quietly(this.refreshList());
      throw error;
    }
  }

  async send(
    id: string,
    text: string,
    attachments: string[] = [],
    target?: Target,
    signal?: AbortSignal,
  ): Promise<ThreadEntry> {
    // Without a target the words go as before: three arguments, the Server reads an @name itself.
    const gen = this.gen;
    const entry = await this.entryCommand(id, () =>
      target
        ? this.api.sendCoordinatorMessage(id, text, attachments, target, ...(signal ? [signal] : []))
        : this.api.sendCoordinatorMessage(id, text, attachments),
    );
    if (gen < this.loginStart) return entry;
    if (target?.refs) this.annotated(id, entry);
    if (target?.refs || target?.review) this.pagesAgain(id);
    return entry;
  }

  /** Reports a Flag as handled. Done once the page reads that it no longer waits for the user, not a moment before. */
  async reportFlag(id: string, n: number, note: string, sendId: string, action: FlagAction = 'report'): Promise<void> {
    const gen = this.gen;
    try {
      if (action === 'report') await this.send(id, note, [], { handled: `F${n}`, sendId });
      else if (typeof action === 'number') await this.undoShelf(id, n, action, sendId);
      else await this.send(id, note, [], { shelve: { flag: `F${n}`, on: true }, sendId });
    } finally {
      if (gen >= this.loginStart) await this.refresh(id).catch(() => {});
    }
  }

  async undoShelf(id: string, n: number, seq: number, sendId: string): Promise<void> {
    const known = this.thread(id).entries.get(seq)?.value;
    if (known?.placement.inBatch == null) {
      const cancelled = await this.cancelMessage(id, seq).catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'coordinator_message_already_sent') return null;
        throw error;
      });
      if (cancelled) return;
    }
    await this.send(id, '', [], { shelve: { flag: `F${n}`, on: false }, sendId });
  }

  /** Sends a message of the outbox, however often it asks. Refused as the takeover changed, who has the Worker is read again. */
  async deliver(id: string, row: Outgoing, signal: AbortSignal): Promise<ThreadEntry> {
    const gen = this.gen;
    const { attachments, target } = outgoingInput(row);
    return this.send(id, row.text, attachments, target, signal).catch((error: unknown) => {
      if (gen >= this.loginStart && takeoverConflict(error)) this.quietly(this.refresh(id));
      throw error;
    });
  }

  /** What the user said of a page, and that they gave it LGTM, is told on its later versions. */
  private pagesAgain(id: string): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.coordinatorPage(id) });
  }

  /** What a message said of Artifacts joins what the viewer lists of those versions, before they are read again. */
  private annotated(id: string, entry: ThreadEntry): void {
    if (entry.kind !== 'user.message') return;
    const passages = entry.content.refs?.filter((ref) => 'text' in ref) ?? [];
    for (const [artifact, refs] of Map.groupBy(passages, ({ to }) => to)) {
      const queryKey = queryKeys.coordinatorAnnotations(id, artifact);
      this.queryClient.setQueryData<CoordinatorArtifactAnnotationsResponse>(
        queryKey,
        (held) =>
          held && {
            annotations: [
              ...held.annotations.filter((each) => each.entry !== entry.seq),
              ...refs.map((ref) => ({
                entry: entry.seq,
                at: entry.at,
                quote: 'quote' in ref ? ref.quote : null,
                item: 'item' in ref ? ref.item : null,
                file: ('file' in ref && ref.file) || null,
                spot: refSpot(entry, ref),
                text: ref.text,
                images: refPictures(entry, ref),
              })),
            ],
          },
      );
      void this.queryClient.invalidateQueries({ queryKey });
    }
  }

  /**
   * Cancels words not given to anyone yet. Too late or not, the Thread is read again and shows what became of them.
   * `cancelled` is given the message in full once it is known to be cancelled: by the answer, or by the Thread when
   * the answer was lost. Never when it went.
   */
  async cancelMessage(
    id: string,
    seq: number,
    cancelled: (entry: ThreadEntry) => void = () => {},
  ): Promise<ThreadEntry> {
    const gen = this.gen;
    const waiting = this.cancels.get(id) ?? new Map<number, typeof cancelled>();
    this.cancels.set(id, waiting.set(seq, cancelled));
    const entry = await this.entryCommand(id, () => this.api.cancelCoordinatorMessage(id, seq));
    // An answer an earlier connection asked for is not in the Thread yet, but it says so all the same.
    if (gen >= this.loginStart) this.settleCancel(id, entry);
    return entry;
  }

  /** The message is cancelled: what it said of Artifacts is not said any more, and who asked is told, once. */
  private settleCancel(id: string, entry: ThreadEntry): void {
    const cancelled = this.cancels.get(id)?.get(entry.seq);
    if (!cancelled) return;
    this.cancels.get(id)!.delete(entry.seq);
    const queryKey = queryKeys.coordinatorAnnotations(id);
    this.queryClient.setQueriesData<CoordinatorArtifactAnnotationsResponse>(
      { queryKey },
      (held) => held && { annotations: held.annotations.filter((each) => each.entry !== entry.seq) },
    );
    void this.queryClient.invalidateQueries({ queryKey });
    this.pagesAgain(id);
    if (!entry.truncated) return cancelled(entry);
    const gen = this.gen;
    this.api.getCoordinatorEntry(id, entry.seq).then(
      (read) => {
        if (gen >= this.loginStart) cancelled(read.entry);
      },
      (error: unknown) => {
        if (gen < this.loginStart) return;
        // The next read of the Thread tries again.
        this.cancels.get(id)?.set(entry.seq, cancelled);
        console.warn('could not read the cancelled message', error);
      },
    );
  }

  /** Interrupts a Worker's turn; the record of the request goes into the Thread. */
  interruptWorker(id: string, name: string): Promise<ThreadEntry> {
    return this.entryCommand(id, () => this.api.interruptCoordinatorWorker(id, name));
  }

  archiveWorker(id: string, name: string): Promise<ThreadEntry> {
    return this.entryCommand(id, () => this.api.archiveCoordinatorWorker(id, name));
  }

  /** Hands the Worker the user talks with back to the Router; the record goes into the Thread. */
  takeOver(id: string, name: string): Promise<ThreadEntry> {
    return this.entryCommand(id, () => this.api.takeOverCoordinatorWorker(id, name));
  }
  handBack(id: string, name: string, summary = true): Promise<ThreadEntry> {
    return this.entryCommand(id, () => this.api.handBackCoordinatorWorker(id, name, summary));
  }

  /**
   * A command answered with the entry it recorded: merged into the Thread by its seq, then read again.
   * Resolves with the entry, so that the page can say what came of it (whom the words went to).
   */
  private async entryCommand(
    id: string,
    run: () => Promise<{ rev: number; entry: ThreadEntry }>,
  ): Promise<ThreadEntry> {
    const cacheGen = this.thread(id).gen;
    const answered: { entry?: ThreadEntry } = {};
    await this.command(
      id,
      async () => {
        const answer = await run();
        answered.entry = answer.entry;
        return answer;
      },
      ({ rev, entry }) =>
        this.changeThread(id, (cache) => applyEntry(cache, { gen: cacheGen, rev, entry, blocks: [] })),
    );
    return answered.entry!;
  }

  /**
   * The user's answers to a group of Questions, `group` being its `askedEntry`: the ones not listed
   * are skipped, unless this only changes (`change`) what the deputy took. Sent once; a refusal or a lost
   * receipt is settled by reading.
   */
  async answerGroup(
    id: string,
    group: number,
    answers: CoordinatorQuestionGroupAnswerInput['answers'],
    note?: string,
    change?: boolean,
  ): Promise<void> {
    const input = { answers, ...(note !== undefined && { note }), ...(change && { change: true as const }) };
    return this.groupCommand(id, () => this.api.answerCoordinatorQuestionGroup(id, group, input));
  }

  cancelQuestions(id: string, group: number, input: CoordinatorQuestionGroupCancelInput) {
    return this.groupCommand(id, () => this.api.cancelCoordinatorQuestions(id, group, input));
  }

  /** Has the deputy look at a group: it stays the user's to answer. */
  lookAtQuestions(id: string, group: number): Promise<void> {
    return this.command(
      id,
      () => this.api.lookAtCoordinatorQuestions(id, group),
      ({ questions }) => questions.forEach((question) => this.storeRemarks(id, question)),
    );
  }

  /** The user wants to see what the deputy said of it. */
  showQuestion(id: string, n: number): Promise<void> {
    return this.command(
      id,
      () => this.api.showCoordinatorQuestion(id, n),
      (question) => this.storeRemarks(id, question),
    );
  }

  setQuestionFeedback(id: string, n: number, input: CoordinatorQuestionFeedbackInput): Promise<void> {
    return this.command(
      id,
      () => this.api.setCoordinatorQuestionFeedback(id, n, input),
      (question) => this.storeRemarks(id, question),
    );
  }

  /** Adds to what the user wrote for the deputy, from a Question, whatever becomes of its answer. */
  addDeputyPassage(id: string, question: number, text: string, projectOnly: boolean): Promise<void> {
    return this.command(
      id,
      () => this.api.addDeputyPassage({ text, projectOnly, coordinatorId: id, question }),
      ({ version }) =>
        this.changePassages(id, question, (held) => [...held, { version, text, project: projectOnly }]),
    );
  }

  removeDeputyPassage(id: string, question: number, version: number): Promise<void> {
    return this.command(
      id,
      () => this.api.removeDeputyPassage(version),
      () => this.changePassages(id, question, (held) => held.filter((each) => each.version !== version)),
    );
  }

  async checkQuestions(id: string) {
    await Promise.all([this.confirmOverview(id), this.readPage(id, {})]);
    return this.detail(id)!.detail.questions;
  }

  private async groupCommand(id: string, run: () => Promise<CoordinatorQuestionGroupCancelResponse>) {
    const gen = this.gen;
    const cacheGen = this.thread(id).gen;
    await this.command(id, run, ({ rev, questions, entry }) => {
      // Every one of them, the skipped and the cancelled too: an older read must not reopen any.
      for (const question of questions) this.storeQuestion(id, question, { gen, rev });
      this.changeThread(id, (cache) => applyEntry(cache, { gen: cacheGen, rev, entry, blocks: [] }));
    });
  }

  rename(id: string, title: string): Promise<void> {
    return this.partsCommand(id, () => this.api.renameCoordinator(id, title));
  }

  setQuotaAlerts(id: string, on: boolean): Promise<void> {
    return this.partsCommand(id, () => this.api.updateCoordinator(id, { quotaAlerts: on }));
  }

  setAutopilot(id: string, autopilot: UpdateCoordinatorInput['autopilot']): Promise<void> {
    return this.partsCommand(id, () => this.api.updateCoordinator(id, { autopilot }));
  }

  /** `null` turns its notifications on again, on every device. */
  setNoticeMute(id: string, noticeMute: UpdateCoordinatorInput['noticeMute']): Promise<void> {
    return this.partsCommand(id, () => this.api.updateCoordinator(id, { noticeMute }));
  }

  /** Refused because they changed elsewhere: rejects once the list as it is now is on the page. */
  async setGuidelines(id: string, input: CoordinatorGuidelinesInput): Promise<void> {
    const gen = this.gen;
    try {
      await this.partsCommand(id, () => this.api.setCoordinatorGuidelines(id, input));
    } catch (error) {
      if (gen >= this.loginStart && guidelinesChanged(error)) await this.confirmOverview(id);
      throw error;
    }
  }

  async reloadPreference(id: string): Promise<string[]> {
    let dropped: string[] = [];
    await this.partsCommand(id, async () => {
      const response = await this.api.reloadCoordinatorPreference(id);
      dropped = response.dropped;
      return response;
    });
    return dropped;
  }

  end(id: string): Promise<void> {
    return this.partsCommand(id, () => this.api.endCoordinator(id));
  }

  /**
   * What an End would cut short, as it stands now: a list's row counts the working Workers and says nothing of
   * the queue or the reminders. Only read: nothing is kept of a Coordinator that is not open here.
   */
  async endFacts(id: string) {
    const { detail } = await this.overview(id);
    const { router, reminders } = detail;
    return {
      workers: workerViews(detail.workers, detail.workerStates),
      routerBusy: router.state === 'processing' || router.pending.count > 0,
      reminders,
    };
  }

  reopen(id: string): Promise<void> {
    return this.partsCommand(id, () => this.api.reopenCoordinator(id));
  }

  retry(id: string): Promise<void> {
    return this.partsCommand(id, () => this.api.retryCoordinatorRouter(id));
  }

  /** Stops the Router on `batch`, the block the page shows it on: a click that comes late stops no other. */
  interruptRouter(id: string, batch: number): Promise<void> {
    return this.partsCommand(id, () => this.api.interruptCoordinatorRouter(id, { batch }));
  }

  async setRouterThreshold(id: string, input: CoordinatorRouterThresholdInput) {
    const gen = this.gen;
    await this.partsCommand(id, () => this.api.setCoordinatorRouterThreshold(id, input));
    if (gen !== this.gen) throw new CancelledError();
  }

  /** A refresh may join a read started before the write. Confirm against a fresh overview. */
  async confirmOverview(id: string) {
    const gen = this.gen;
    const { detail, digests } = await this.overview(id);
    if (gen !== this.gen) throw new CancelledError();
    this.storeDetail(detail, gen, digests);
  }

  /**
   * Resolves with what the server did (switched now, noted for the next batch, or nothing to switch yet) and
   * the Router as it answered: a switch tried now whose session did not open still has the request.
   */
  switchRouterModel(id: string, input: CoordinatorRouterModelInput) {
    return this.switchRouter(id, input);
  }

  async switchRouter(
    id: string,
    input?: CoordinatorRouterModelInput,
  ): Promise<Pick<CoordinatorRouterSwitchResponse, 'switched' | 'router'>> {
    let answer: CoordinatorRouterSwitchResponse | undefined;
    await this.partsCommand(id, async () => {
      answer = input
        ? await this.api.switchCoordinatorRouterModel(id, input)
        : await this.api.switchCoordinatorRouter(id);
      return answer;
    });
    return { switched: answer!.switched, router: answer!.router };
  }

  setWorkerDisplay(id: string, name: string, input: WorkerDisplayInput): Promise<void> {
    return this.command(
      id,
      () => this.api.setCoordinatorWorkerDisplay(id, name, input),
      () => {},
    );
  }

  /** Noted for the Worker's next input; the read that follows every command shows it. */
  switchWorker(id: string, name: string): Promise<void> {
    return this.command(
      id,
      () => this.api.switchCoordinatorWorker(id, name),
      () => {},
    );
  }

  /** Another account or host: nothing waiting here is sent, and no answer on its way is applied. */
  forget(): void {
    for (const read of this.inspections) read.abort();
    for (const listener of this.contextUpdates) listener(null);
    this.gen += 1;
    this.loginStart = this.gen;
    this.landing = this.gen;
    this.readied = false;
    this.dropRuns();
    this.early.clear();
    this.cancels.clear();
    for (const kept of this.kept.values()) kept.drop();
    this.inView.clear();
    this.lastRead.clear();
    this.opened.clear();
  }

  /** Another server, another cache (the stories, between one and the next). */
  dispose(): void {
    this.forget();
    this.watched.clear();
    this.awaitingRead.clear();
    this.sessions.clear();
    this.listWatchers = 0;
  }

  // ---- the inside ----

  private catchUpCoordinators(): void {
    if (this.listWatchers > 0) this.quietly(this.refreshList());
    for (const id of this.watched.keys()) this.quietly(this.refresh(id));
  }

  /** A background read that failed leaves what is shown; the next push, `ready` or catch-up tries again. */
  private quietly(read: Promise<void>): void {
    read.catch((error: unknown) => console.warn('could not read the Coordinator again', error));
  }

  /**
   * One run of `name` at a time; one more after it for whatever asked meanwhile. `round` true: go
   * again. `join`: a first read, which the run on its way answers as well: it asks for nothing new.
   */
  private single(
    name: string,
    round: () => Promise<boolean>,
    { join = false, chain = 0 }: { join?: boolean; chain?: number } = {},
  ): Promise<void> {
    const held = this.runs.get(name);
    if (held) {
      if (!join) held.again = true;
      return held.done;
    }
    const gen = this.gen;
    const run = { again: false, ended: this.observer?.round(name) } as Run;
    this.runs.set(name, run);
    const finish = (more: boolean, completed: boolean) => {
      // A newer generation cleared it, and may have its own run under this name.
      if (this.runs.get(name) !== run) return;
      run.ended?.(completed);
      this.runs.delete(name);
      if (run.crossed) return this.afterCrossing(name, run.again);
      const chained = more && chain < CHAIN;
      if (gen === this.gen && (run.again || chained))
        this.quietly(this.single(name, round, { chain: run.again ? 0 : chain + 1 }));
      else if (gen === this.gen && run.pendingPush) this.pushRefresh(run.pendingPush);
    };
    run.done = round().then(
      (more) => finish(more, true),
      (error: unknown) => {
        finish(false, false);
        // A request of a connection since replaced: its successor reads instead.
        if (gen === this.gen) throw error;
      },
    );
    return run.done;
  }

  /** The runs on their way belong to what came before: none of them ends as read. */
  private dropRuns(): void {
    for (const run of this.runs.values()) run.ended?.(false);
    this.runs.clear();
    for (const push of this.pushes.values()) clearTimeout(push.timer);
    this.pushes.clear();
  }

  /** A query function: waits for the run, and for the next one if a `ready` replaced it. */
  private async load<T>(refresh: () => Promise<void>, held: () => T | undefined): Promise<T> {
    for (;;) {
      const gen = this.gen;
      await refresh();
      if (gen < this.loginStart) throw new CancelledError();
      const state = held();
      if (state !== undefined) return state;
      if (gen === this.gen) throw new Error('the read brought nothing');
    }
  }

  private async readList(): Promise<boolean> {
    const gen = this.gen;
    const { rev, coordinators } = await this.api.listCoordinators();
    if (gen < this.landing) return false;
    const stamp = { gen, rev };
    for (const row of coordinators) this.mergeMarks(row.id, row);
    this.queryClient.setQueryData<CoordinatorList>(queryKeys.coordinators, (held) =>
      [...coordinators.map((summary) => ({ summary, stamp })), ...[...this.early.values()]].reduce(
        (list, { summary, stamp }) =>
          withRow(list, {
            summary: withMarks(summary, this.detail(summary.id)?.detail.summary),
            stamp,
          }),
        held ?? { coordinators: [], stamps: {} },
      ),
    );
    this.early.clear();
    return false;
  }

  private async overview(id: string) {
    // Omitted parts belong to the snapshot sent with have. A command, another
    // read or even cache eviction may intervene before this request returns.
    const base = this.detail(id);
    const read = await this.api.getCoordinator(id, base?.digests);
    return { detail: assembleOverview(read, base?.detail), digests: read.digests };
  }

  /**
   * One round (「粗刷新」3): the overview fixes R, T and L, then pages are read until what the round
   * owes is covered. The first time, the latest page is read beside the overview. True when a higher
   * watermark was seen on the way, or an old read brought entries to check again.
   */
  private async readCoordinator(id: string): Promise<boolean> {
    const gen = this.gen;
    const held = this.thread(id);
    const cacheGen = held.gen;
    const overview = this.overview(id);
    const latest = held.segments.length === 0 ? this.api.getCoordinatorThread(id, {}) : undefined;
    // Awaited below; a failure while the overview is still on its way is not left unhandled.
    latest?.catch(() => undefined);
    const { detail, digests } = await overview.catch((error: unknown) => {
      if (gen === this.gen && error instanceof ApiError && [403, 404].includes(error.status)) {
        this.changeOverview(id, (held) => held && { ...held, denied: error });
      }
      throw error;
    });
    if (gen < this.landing) return false;
    this.storeDetail(detail, gen, digests);
    const { rev, stableSeq, lastSeq } = detail;
    const tail = held.segments.find((segment) => segment.tail);
    if (tail && (lastSeq ?? 0) - tail.to > RECLAIM_OVER) {
      const page = await this.api.getCoordinatorThread(id, {});
      if (gen < this.landing) return false;
      // Never publish a history-only state between dropping the old end and receiving the new one.
      this.changeThread(id, (cache) => {
        if (cache.gen !== cacheGen) return cache;
        const history = letGoOfTail(cache, this.inView.get(id), this.watched.has(id), queuedInputs(cache));
        return applyRead(startRound(history, { gen: cacheGen, rev, stableSeq, lastSeq }), {
          gen: cacheGen,
          rev: page.rev,
          stableSeq: page.stableSeq,
          lastSeq: page.lastSeq,
          entries: page.entries,
          blocks: page.blocks,
          covers: coveredBy({}, page),
          tail: true,
        });
      });
      this.lastRead.set(id, Date.now());
      // A still mutable piece of history can be checked on the next round, without delaying the new end.
      return false;
    }
    // A round the budget or a failure left open goes on from what it covered.
    const resumed = this.thread(id).round !== null;
    this.changeThread(id, (cache) =>
      cache.round ? resumeRound(cache) : startRound(cache, { gen: cacheGen, rev, stableSeq, lastSeq }),
    );
    if (latest) {
      const page = await latest;
      if (gen < this.landing) return false;
      this.applyPage(id, {}, page, cacheGen);
    }
    let asked: string | undefined;
    for (;;) {
      const next = nextRead(this.thread(id), this.inView.get(id)?.from);
      // The same range asked twice: that read did not count, so asking again would not end.
      if (!next || JSON.stringify(next) === asked) break;
      asked = JSON.stringify(next);
      const query = 'latest' in next ? {} : { after: next.after, limit: Math.min(PAGE, next.through - next.after) };
      const page = await this.api.getCoordinatorThread(id, query);
      if (gen < this.landing) return false;
      this.applyPage(id, query, page, cacheGen);
    }
    this.reclaim(id);
    this.lastRead.set(id, Date.now());
    const { round, nextTarget, verified, doubt } = this.thread(id);
    // A resumed round ended where it was fixed to: this overview's end may lie past it.
    return round === null && (resumed || (nextTarget ?? 0) > verified || doubt.length > 0);
  }

  /** One page the user asked for, read again if a `ready` came while it was on its way. */
  private async readPage(id: string, query: CoordinatorThreadQuery): Promise<void> {
    for (;;) {
      const gen = this.gen;
      const cacheGen = this.thread(id).gen;
      const page = await this.api.getCoordinatorThread(id, query);
      if (gen < this.loginStart) return;
      if (gen !== this.gen || cacheGen !== this.thread(id).gen) continue;
      this.applyPage(id, query, page, cacheGen);
      return;
    }
  }

  private applyPage(id: string, query: CoordinatorThreadQuery, page: CoordinatorThreadPage, gen: number): void {
    const { rev, stableSeq, lastSeq, entries, blocks, hasAfter } = page;
    const covers = coveredBy(query, page);
    const tail = query.before === undefined && !hasAfter;
    this.changeThread(id, (cache) => applyRead(cache, { gen, rev, stableSeq, lastSeq, entries, blocks, covers, tail }));
  }

  private changeThread(id: string, change: (cache: CoordinatorThreadCache) => CoordinatorThreadCache): void {
    const held = this.thread(id);
    const next = change(held);
    if (held === next) return;
    this.queryClient.setQueryData(queryKeys.coordinatorThread(id), next);
    for (const seq of [...(this.cancels.get(id)?.keys() ?? [])]) {
      const entry = next.entries.get(seq)?.value;
      if (entry && isCancelled(entry)) this.settleCancel(id, entry);
    }
  }

  private async command<T>(id: string, run: () => Promise<T>, apply: (answer: T) => void): Promise<void> {
    const gen = this.gen;
    try {
      const answer = await run();
      if (gen === this.gen) apply(answer);
    } finally {
      // The answer, or what became of a command whose outcome is unknown, is confirmed by reading.
      if (gen >= this.loginStart) this.quietly(this.refresh(id));
    }
  }

  private partsCommand(id: string, run: () => Promise<Parts>): Promise<void> {
    const gen = this.gen;
    return this.command(id, run, (answer) => {
      this.storeParts(id, answer, gen);
      if (answer.summary && this.queryClient.getQueryData(queryKeys.coordinators))
        this.storeRow(answer.summary, { gen, rev: answer.rev });
    });
  }

  private storeRow(summary: CoordinatorSummary, stamp: Stamp): void {
    this.queryClient.setQueryData<CoordinatorList>(queryKeys.coordinators, (held) =>
      held ? withRow(held, { summary, stamp }) : held,
    );
  }

  private storeDetail(detail: CoordinatorDetail, gen: number, received: OverviewRecord['digests'] = {}): void {
    const stamp = { gen, rev: detail.rev };
    const firstRead = this.awaitingRead.delete(detail.summary.id);
    const listed = this.list()?.find((row) => row.id === detail.summary.id);
    const incoming = withMarks(withMarks(detail.summary, listed), { readSeq: detail.readSeq });
    this.changeOverview(detail.summary.id, (held) => {
      const digests = { ...received };
      if (incoming !== detail.summary) delete digests.summary;
      if (!held) {
        const stamps = { summary: stamp, meta: stamp, router: stamp, questions: stamp, rest: stamp };
        return {
          detail: { ...detail, summary: incoming, readSeq: incoming.readSeq },
          stamps,
          digests,
          answered: {},
          reads: 1,
        };
      }
      const { stamps } = held;
      const rest = newer(stamps.rest, stamp) ? detail : held.detail;
      const summary = newer(stamps.summary, stamp)
        ? withMarks(incoming, held.detail.summary)
        : withMarks(held.detail.summary, incoming);
      // Only attach digests to values adopted intact. A receipt can supersede
      // one question even while the read wins for the rest of the list.
      if (rest !== detail) {
        // Personal read progress is independent of the business revision.
        return {
          ...held,
          detail: { ...rest, summary, readSeq: summary.readSeq },
          digests: summary === rest.summary ? held.digests : without(held.digests, 'summary'),
          reads: firstRead ? held.reads + 1 : held.reads,
        };
      }
      if (summary !== detail.summary) delete digests.summary;
      if (!newer(stamps.meta, stamp)) delete digests.meta;
      if (!newer(stamps.router, stamp)) delete digests.router;
      if (!newer(stamps.questions, stamp) || Object.values(held.answered).some((answer) => !newer(answer, stamp)))
        delete digests.questions;
      return {
        digests,
        detail: {
          ...rest,
          summary,
          readSeq: summary.readSeq,
          meta: newer(stamps.meta, stamp) ? detail.meta : held.detail.meta,
          router: newer(stamps.router, stamp) ? detail.router : held.detail.router,
          questions: newer(stamps.questions, stamp)
            ? readQuestions(held, detail.questions, stamp)
            : held.detail.questions,
        },
        answered: held.answered,
        reads: firstRead ? held.reads + 1 : held.reads,
        stamps: {
          summary: newer(stamps.summary, stamp) ? stamp : stamps.summary,
          meta: newer(stamps.meta, stamp) ? stamp : stamps.meta,
          router: newer(stamps.router, stamp) ? stamp : stamps.router,
          questions: newer(stamps.questions, stamp) ? stamp : stamps.questions,
          rest: newer(stamps.rest, stamp) ? stamp : stamps.rest,
        },
      };
    });
    if (this.queryClient.getQueryData(queryKeys.coordinators)) this.storeRow(incoming, stamp);
  }

  /** One Question as a command's answer has it, into a held overview. */
  private storeQuestion(id: string, question: CoordinatorQuestion, stamp: Stamp): void {
    this.changeOverview(id, (held) => {
      // A list read since this receipt, or a later receipt of the same Question, already says it.
      if (!held || !newer(held.stamps.questions, stamp) || !newer(held.answered[question.n], stamp)) return held;
      const questions = held.detail.questions.map((each) => (each.n === question.n ? question : each));
      return {
        ...held,
        digests: without(held.digests, 'questions'),
        detail: { ...held.detail, questions },
        answered: { ...held.answered, [question.n]: stamp },
      };
    });
  }

  /**
   * One Question after something was said of it. Such an answer has no revision: it is shown at once, and the read
   * that confirms each command settles it.
   */
  private storeRemarks(id: string, question: CoordinatorQuestion): void {
    this.changeOverview(id, (held) => {
      if (!held) return held;
      const questions = held.detail.questions.map((each) =>
        each.n === question.n && each.updatedAt <= question.updatedAt ? question : each,
      );
      return { ...held, digests: without(held.digests, 'questions'), detail: { ...held.detail, questions } };
    });
  }

  private changePassages(id: string, n: number, change: (held: Passages) => Passages): void {
    const question = this.detail(id)?.detail.questions.find((each) => each.n === n);
    if (!question) return;
    const { feedback, updatedAt } = question;
    const preferences = change(feedback?.preferences ?? []);
    this.storeRemarks(id, { ...question, feedback: { at: updatedAt, ...feedback, preferences } });
  }

  /** Some parts of a held overview, from a push or a command's answer. */
  private storeParts(id: string, { rev, summary, meta, router }: Parts, gen: number): void {
    const stamp = { gen, rev };
    if (summary) this.mergeMarks(id, summary);
    this.changeOverview(id, (held) => {
      if (!held) return held;
      const next = { ...held, digests: { ...held.digests }, detail: { ...held.detail }, stamps: { ...held.stamps } };
      if (summary && newer(next.stamps.summary, stamp)) {
        next.detail.summary = withMarks(summary, held.detail.summary);
        delete next.digests.summary;
        next.stamps.summary = stamp;
      }
      if (meta && newer(next.stamps.meta, stamp)) {
        next.detail.meta = meta;
        delete next.digests.meta;
        next.stamps.meta = stamp;
      }
      if (router && newer(next.stamps.router, stamp)) {
        next.detail.router = router;
        delete next.digests.router;
        next.stamps.router = stamp;
      }
      return next;
    });
  }
}

function without(held: OverviewRecord['digests'], key: keyof CoordinatorParts) {
  const next = { ...held };
  delete next[key];
  return next;
}

export function assembleOverview(
  { parts, digests: _digests, ...head }: CoordinatorOverviewRead,
  base?: CoordinatorDetail,
): CoordinatorDetail {
  const { status, workerStates, archivedWorkerStates, ...other } = parts;
  const result = { ...base, ...other, ...head } as CoordinatorDetail;
  if (status) {
    const { recap, overviewCard, ...fields } = status;
    result.status = fields;
    result.overviewCard = overviewCard;
    result.recap = recap;
  }
  if (workerStates || archivedWorkerStates || parts.workers) {
    const observations = new Map(base?.workerStates.map((w) => [w.name, w]));
    for (const state of workerStates ?? []) observations.set(state.name, state);
    for (const state of archivedWorkerStates ?? []) observations.set(state.name, state);
    result.workerStates = result.workers.map((w) => observations.get(w.name)!);
  }
  return result;
}

/** A read's Questions, but for those a later receipt wrote: an older read never reopens one. */
function readQuestions(held: OverviewRecord, read: CoordinatorQuestion[], stamp: Stamp): CoordinatorQuestion[] {
  const own = new Map(held.detail.questions.map((question) => [question.n, question]));
  return read.map((question) => (newer(held.answered[question.n], stamp) ? question : own.get(question.n)!));
}

/** What of a summary is the user's own. A push goes to every login, without them. */
type Marks = Partial<Pick<CoordinatorSummary, 'readSeq' | 'deputySeenSeq' | 'deputyUnseen'>>;

/** The summary with what is known of the user's own marks: they only move on. The same object when it has them. */
function withMarks(summary: CoordinatorSummary, own: Marks = {}): CoordinatorSummary {
  const later = (held: number | null, seq: number | null = null) => (seq && seq > (held ?? 0) ? seq : held);
  const readSeq = later(summary.readSeq, own.readSeq);
  const deputySeenSeq = later(summary.deputySeenSeq, own.deputySeenSeq);
  // How many are new counts from where they had looked: with a later look goes its own count.
  const looked = deputySeenSeq !== summary.deputySeenSeq;
  const deputyUnseen = (looked ? own.deputyUnseen : (summary.deputyUnseen ?? own.deputyUnseen)) ?? null;
  const same = readSeq === summary.readSeq && !looked && deputyUnseen === summary.deputyUnseen;
  return same ? summary : { ...summary, readSeq, deputySeenSeq, deputyUnseen };
}

/** The list with a row in, unless what it holds of that Coordinator is newer. Rows never leave. */
function withRow(
  list: CoordinatorList,
  { summary, stamp }: { summary: CoordinatorSummary; stamp: Stamp },
): CoordinatorList {
  const known = list.coordinators.find((row) => row.id === summary.id);
  const replace = newer(list.stamps[summary.id], stamp);
  const next = replace || !known ? withMarks(summary, known) : withMarks(known, summary);
  if (next === known) return list;
  return {
    coordinators: known
      ? list.coordinators.map((row) => (row.id === summary.id ? next : row))
      : [...list.coordinators, summary],
    stamps: replace ? { ...list.stamps, [summary.id]: stamp } : list.stamps,
  };
}

/** The `seq` range a page holds in full: from its cursor, or its first entry, to where it stops. */
function coveredBy(
  { after, before }: CoordinatorThreadQuery,
  { entries, hasBefore, hasAfter, lastSeq }: CoordinatorThreadPage,
): SeqRange {
  const first = hasBefore ? (entries[0]?.seq ?? 1) : 1;
  if (before !== undefined) return [first, before - 1];
  if (after !== undefined)
    return [after + 1, hasAfter ? (entries.at(-1)?.seq ?? after) : Math.max(after, lastSeq ?? 0)];
  return [first, lastSeq ?? 0];
}

function once(run: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    run();
  };
}

function counted(map: Map<string, number>, key: string): () => void {
  map.set(key, (map.get(key) ?? 0) + 1);
  return once(() => {
    const left = (map.get(key) ?? 1) - 1;
    if (left > 0) map.set(key, left);
    else map.delete(key);
  });
}
