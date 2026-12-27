import {
  memo,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useIsMutating, useMutation, useMutationState } from '@tanstack/react-query';
import { useLoaderData, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useCoordinator, useCoordinatorList, useWatchedSession } from '@/app/coordinator-queries.ts';
import { useContentShown } from '@/app/content-shown.ts';
import { operations } from '@/lib/page-operations.ts';
import {
  type Arrival,
  headedElsewhere,
  listedArtifact,
  listedCoordinator,
  useGoingTo,
} from '@/app/coordinator-switch.ts';
import { paths } from '@/app/paths.ts';
import {
  useClaudeApiCredentials,
  useDeletedProject,
  useDevices,
  useProjects,
  useStreamState,
  useTimeline,
} from '@/app/queries.ts';
import {
  afterCancelled,
  annotationDrafts,
  answerDrafts,
  api,
  coordinatorDrafts,
  coordinatorOutbox,
  flagReports,
  sendReview,
  sync,
} from '@/app/runtime.ts';
import { CallDetail } from '@/features/coordinator/CallDetail.tsx';
import { closeViewer, middleLink } from '@/features/coordinator/window.ts';
import { CoordinatorFileViewer } from '@/features/coordinator/CoordinatorFileViewer.tsx';
import { ArtifactPage, RequestPage } from '@/features/coordinator/ArtifactPage.tsx';
import { CoordinatorWorkPage, type CoordinatorWork } from '@/features/coordinator/CoordinatorWorkPage.tsx';
import type { FlagReporting } from '@/features/coordinator/FlagReport.tsx';
import { CoordinatorFrame, usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { CoordinatorListPanel } from '@/features/coordinator/CoordinatorListPanel.tsx';
import {
  CoordinatorWaiting,
  FileWaiting,
  type Listed,
  useContentComesUp,
  Wait,
} from '@/features/coordinator/CoordinatorWaiting.tsx';
import { DeletedProjectNotice } from '@/features/projects/DeletedProjectNotice.tsx';
import { FirstRunStrip } from '@/features/setup-guide/FirstRunStrip.tsx';
import type { ListToggle } from '@/features/coordinator/WorkHead.tsx';
import { stepsHome, useMobileWork } from '@/features/coordinator/use-mobile-work.ts';
import { useRouterThreshold } from '@/features/coordinator/use-router-threshold.ts';
import type { ThreadReading } from '@/features/coordinator/ThreadColumn.tsx';
import type { WorkerSessionView, WorkerTalk } from '@/features/coordinator/WorkersColumn.tsx';
import { useStable } from '@/features/coordinator/stable.ts';
import type { NarrowList } from '@/features/deck/sections.ts';
import { useNow } from '@/features/workbench/use-now.ts';
import {
  cancelFailure,
  answerLost,
  type CoordinatorCommand,
  commandFailure,
  errorWords,
  shelveFailure,
  takeoverConflict,
} from '@/lib/coordinator-error.ts';
import { namedArtifact } from '@/lib/coordinator-artifacts.ts';
import { liveDraft } from '@/lib/coordinator-reviews.ts';
import { deckOrigin, focusState, otherAttention, workSearch } from '@/lib/deck-work.ts';
import type { HomeTarget } from '@/lib/coordinator-home.ts';
import {
  focusToken,
  keepListOpen,
  leftTarget,
  listLink,
  readListOpen,
  withoutLeftTarget,
} from '@/lib/coordinator-list.ts';
import { coordinatorQuota } from '@/lib/coordinator-quota.ts';
import { updateOffer } from '@/lib/coordinator-talk.ts';
import { emptyBroadcast } from '@/lib/coordinator-mention.ts';
import { workerDraftKey } from '@/lib/coordinator-draft.ts';
import type { Outgoing } from '@/lib/coordinator-outbox.ts';
import { changeable, groupWaits, questionGroups } from '@/lib/coordinator-question.ts';
import type { CoordinatorOverview, CoordinatorThreadShown } from '@/lib/coordinator-sync.ts';
import { emptyThreadCache, hasNewer, threadShown } from '@/lib/coordinator-thread-cache.ts';
import { sentDirectTo, type ThreadEntry } from '@/lib/coordinator-thread.ts';
import { workerViews } from '@/lib/coordinator-view.ts';
import { workerThought } from '@/lib/coordinator-work.ts';
import { redrawn } from '@/lib/redraws.ts';
import type { ReadTimelinePage } from '@/lib/sync.ts';

/** A Coordinator's work page (`/coordinators/:coordinatorId`). */
export function CoordinatorPage() {
  const { coordinatorId: id = '' } = useParams();
  const phone = usePhone();
  const navigate = useNavigate();
  const { state, key } = useLocation();
  const [search, setSearch] = useSearchParams();
  const read = useCoordinator(id);
  const rows = useCoordinatorList(!phone, false).data?.coordinators ?? [];
  // While another Coordinator is being read, its row says what the list needs of it.
  const summary = read.overview.data?.detail.summary ?? rows.find((row) => row.id === id);
  const projectId = summary?.projectId;
  // The user pressed on another one: this page stays, faded and out of reach, until that is here.
  const going = useGoingTo(id, !phone);
  const arrival = useLoaderData<Arrival>();

  const [wanted, setWanted] = useState(() => readListOpen(window));
  useEffect(() => keepListOpen(window, wanted), [wanted]);
  const open = wanted && !phone;
  // What the address newly points at in the left column is shown there: the list makes way, this once.
  const pointed = leftTarget(search);
  const place = `${id} ${pointed}`;
  const [lastPlace, setLastPlace] = useState<string>();
  // A list that is on the screen stays, beside the grey, until there is a left column to show.
  if (place !== lastPlace && (lastPlace === undefined || read.overview.data)) {
    setLastPlace(place);
    if (pointed && open) setWanted(false);
  }
  // The same thing pressed again has a new token; going on without one (an Issue's dialog) is not asking.
  const token = focusToken(state);
  const [asked, setAsked] = useState(token);
  if (token !== undefined && token !== asked) setAsked(token);

  const toggle = useStable(() => {
    setWanted(!open);
    // The user is done with the Flag or Task come for: named in the address, a reload would go to it again.
    if (!open && pointed) setSearch(withoutLeftTarget(search), { state, replace: true, preventScrollReset: true });
  });
  // Every push changes the list, another Coordinator's too: what the page below is given changes only with
  // what it shows, so that the work page is not drawn again for it.
  const waiting = otherAttention(rows, id);
  const list = useMemo<ListToggle | undefined>(
    () => (phone ? undefined : { open, waiting, toggle }),
    [phone, open, waiting, toggle],
  );

  const shell = useRef<HTMLDivElement>(null);
  const lastOpen = useRef(open);
  // Both layers have the switch: the focus goes to the one in sight, unless it is at work elsewhere.
  useLayoutEffect(() => {
    if (lastOpen.current === open) return;
    lastOpen.current = open;
    const held = document.activeElement;
    if (held && held !== document.body && !held.closest('[inert]')) return;
    shell.current
      ?.querySelector<HTMLElement>(`${open ? '.clist' : '.left'} .list-toggle`)
      ?.focus({ preventScroll: true });
  }, [open]);

  const link: NarrowList['link'] = (to, target) => ({
    ...listLink(to, target, { id, search, state, key, projectId }),
    onAuxClick: middleLink,
  });

  const version = search.get('artifact');
  const request = Number(search.get('request'));
  // What the cache held as this Coordinator was opened may lack the file a notification leads to.
  const { reads } = read.overview.data ?? {};
  const [opened, setOpened] = useState({ id, reads });
  if (opened.id !== id) setOpened({ id, reads });
  const detail = read.overview.data?.detail;
  const fresh = arrival.read || reads !== opened.reads;
  const toFile = version !== null || request > 0;
  if (toFile && detail)
    return (
      <Leaving to={going}>
        {version !== null ? (
          <ArtifactPage key={id} version={version} member={search.get('file')} detail={detail} fresh={fresh} />
        ) : (
          <RequestPage key={id} entry={request} detail={detail} fresh={fresh} />
        )}
      </Leaving>
    );
  if (toFile && !read.overview.error)
    return (
      <Leaving to={going}>
        <Wait value={{ since: arrival.since, now: arrival.waited }}>
          <FileWaiting
            version={version}
            title={version === null ? undefined : listedArtifact(id, version)}
            onClose={() => closeViewer(() => void navigate(paths.coordinator(id), { replace: true, state }))}
          />
        </Wait>
      </Leaving>
    );
  return (
    <CoordinatorFrame>
      <div ref={shell} data-coordinator-work-phone={phone ? '' : undefined} className="relative h-full">
        <Leaving to={going}>
          {/* Another Coordinator is another page: nothing of this one's state carries over. */}
          <Work
            key={id}
            id={id}
            arrival={arrival}
            listed={summary ?? listedCoordinator(id)}
            overview={read.overview.data}
            error={read.overview.error}
            refetch={read.overview.refetch}
            thread={read.thread}
            focusToken={asked}
            list={list}
          />
        </Leaving>
        {open && (
          <CoordinatorListPanel
            head={{
              title: summary && summary.title,
              onHome: () => void navigate(paths.deck(deckOrigin(state, projectId ?? null))),
              list,
            }}
            narrow={{ current: going ?? id, link }}
          />
        )}
      </div>
    </CoordinatorFrame>
  );
}

/** A page that gives way to the next, once that is here (waiting.css): what was pressed for this one goes nowhere now. */
function Leaving({ to, children }: { to: string | undefined; children: ReactNode }) {
  return (
    <div className="contents" data-leaving={to === undefined ? undefined : ''} inert={to !== undefined}>
      {children}
    </div>
  );
}

/** The Coordinator as read above (so that the list beside knows the project while the page changes), part by part. */
interface WorkProps {
  id: string;
  arrival: Arrival;
  listed: Listed | undefined;
  overview: CoordinatorOverview | undefined;
  error: Error | null;
  refetch: () => unknown;
  thread: CoordinatorThreadShown | undefined;
  focusToken: string | undefined;
  list: ListToggle | undefined;
}

const NO_THREAD: CoordinatorThreadShown = threadShown(emptyThreadCache());

/** Skipped while what it is given is the same: the list above changes with every push. */
const Work = memo(function Work({
  id,
  arrival,
  listed,
  overview,
  error,
  refetch,
  thread,
  focusToken,
  list,
}: WorkProps) {
  const phone = usePhone();
  const navigate = useNavigate();
  const { state } = useLocation();
  const denied = overview?.denied;
  const here = overview !== undefined && !denied;
  // Whether it came to the grey: that goes on in the Thread's place where the Thread comes last.
  const [grey, setGrey] = useState(!here);
  if (!here && !grey) setGrey(true);
  const [since, setSince] = useState(arrival.since);
  const wait = useMemo(() => ({ since, now: arrival.waited || (here && grey) }), [since, arrival, here, grey]);
  useContentComesUp(here, arrival.waited);
  // What the cache held as the page opened; anything read since is new.
  const [readBefore] = useState(overview?.reads);
  const readAgain = useStable(() => {
    setSince(performance.now());
    void refetch();
  });
  const failure = denied ?? error;
  const goHome = () => {
    const steps = stepsHome(state);
    if (!phone) void navigate(paths.deck(deckOrigin(state, listed?.projectId ?? null)));
    else if (steps !== null) void navigate(-steps);
    else void navigate(paths.coordinators(), { replace: true });
  };
  return (
    <Wait value={wait}>
      {here ? (
        <Opened
          key={id}
          id={id}
          overview={overview}
          refreshed={arrival.read || overview.reads !== readBefore}
          cache={thread ?? NO_THREAD}
          readError={error}
          onReadAgain={readAgain}
          focusToken={focusToken}
          list={list}
        />
      ) : (
        <CoordinatorWaiting
          id={id}
          listed={listed}
          list={list}
          onHome={goHome}
          error={failure ? errorWords(failure) : null}
          onReadAgain={readAgain}
        />
      )}
    </Wait>
  );
});

/** The work page of one Coordinator; skipped while what it is given is the same (apps/web/AGENTS.md). */
const Opened = memo(function Opened({
  id,
  overview,
  refreshed,
  cache,
  readError,
  onReadAgain,
  focusToken,
  list,
}: Pick<WorkProps, 'id' | 'focusToken' | 'list'> & {
  overview: CoordinatorOverview;
  refreshed: boolean;
  cache: CoordinatorThreadShown;
  readError: Error | null;
  onReadAgain: () => void;
}) {
  redrawn('Opened');
  const navigate = useNavigate();
  const now = useNow();
  const [search, setSearch] = useSearchParams();
  const { state } = useLocation();
  const replaceSearch = (change: Parameters<typeof workSearch>[2]) => {
    if (!headedElsewhere(id)) setSearch(...workSearch(search, state, change));
  };
  const { detail } = overview;
  const { summary, meta } = detail;
  const projects = useProjects();
  const phone = usePhone();
  // Kept while what is drawn of the cache is (useCoordinator): the Thread's blocks are skipped while what they are
  // given is the same.
  const { blocks, entries } = cache;
  const { mobile, issueNavigation } = useMobileWork(
    phone,
    detail,
    new Map(projects.data?.map((p) => [p.id, p.name])),
    new Date(now),
    blocks,
  );
  const routerKey = ['coordinator-router', id];
  const routerPending = useIsMutating({ mutationKey: routerKey }) > 0;
  const retry = useMutation({ mutationKey: routerKey, mutationFn: () => sync.coordinators.retry(id) });
  const switchModel = useMutation({
    mutationKey: routerKey,
    mutationFn: (input: import('@/lib/api/types.ts').CoordinatorRouterModelInput) =>
      sync.coordinators.switchRouterModel(id, input),
  });
  const switchRouter = useMutation({ mutationKey: routerKey, mutationFn: () => sync.coordinators.switchRouter(id) });
  const device = useDevices().data?.find((each) => each.id === meta.deviceId);
  const credentials = useClaudeApiCredentials().data;
  const connected = useStreamState() === 'open';
  const threshold = useRouterThreshold(id, detail.router.session, connected);
  const [commandError, setCommandError] = useState<string | null>(null);
  // Whom the last words from the Router's input went straight to: said under it until the user types or sends.
  const [sentTo, setSentTo] = useState<string | null>(null);

  const workers = useMemo(
    () => workerViews(detail.workers, detail.workerStates),
    [detail.workers, detail.workerStates],
  );
  const openName = search.get('worker');
  const opened = workers.find((worker) => worker.name === openName);
  const requestedSession = search.get('workerSession');
  const pickedSession =
    requestedSession === null ? undefined : opened?.sessions.find((held) => held.n === Number(requestedSession));
  const workerKey = ['coordinator-worker', id];
  // Switching panels does not change the command's recipient.
  const workerBusy = useMutationState({
    filters: { mutationKey: workerKey, status: 'pending' },
    select: (mutation) => {
      const value = mutation.state.variables as string | { name: string };
      return typeof value === 'string' ? value : value.name;
    },
  }).includes(openName ?? '');
  const interrupt = useMutation({
    mutationKey: workerKey,
    mutationFn: (name: string) => sync.coordinators.interruptWorker(id, name),
  });
  const interruptRouter = useMutation({
    mutationFn: (batch: number) => sync.coordinators.interruptRouter(id, batch),
  });
  const cancelKey = ['coordinator-cancel', id];
  const cancelMessage = useMutation({
    mutationKey: cancelKey,
    mutationFn: (seq: number) =>
      sync.coordinators.cancelMessage(id, seq, (entry) => annotationDrafts.takeBack(id, entry)),
  });
  const cancelling = useMutationState({
    filters: { mutationKey: cancelKey, status: 'pending' },
    select: (mutation) => mutation.state.variables as number,
  });
  // Said in the Worker's session it was pressed in, until something is cancelled or said there again.
  const [cancelRefused, setCancelRefused] = useState<{ name: string | null; text: string } | null>(null);
  const reporting = useMemo<FlagReporting>(
    () => ({
      subscribe: flagReports.subscribe,
      get: (n) => flagReports.get(id, n),
      write: (n, note) => flagReports.write(id, n, note),
      send: (n) => flagReports.send(id, n),
    }),
    [id],
  );
  useEffect(() => flagReports.settle(id, detail.flags), [id, detail.flags]);
  const [offers, setOffers] = useState(new Map<string, boolean>());
  const recordOffer = (name: string, event: 'first' | 'sent' | 'dismiss') => {
    setOffers((current) => new Map(current).set(name, updateOffer(current.get(name), event)));
  };
  const dismiss = (name: string) => recordOffer(name, 'dismiss');
  useEffect(() => {
    for (const worker of workers) {
      if (worker.takeover && offers.get(worker.name)) dismiss(worker.name);
    }
  }, [offers, workers]);
  const ownership = useMutation({
    mutationKey: workerKey,
    mutationFn: async ({ name, summary }: { name: string; summary?: boolean }) => {
      const taking = summary === undefined;
      const action = taking ? sync.coordinators.takeOver(id, name) : sync.coordinators.handBack(id, name, summary);
      return action.catch(async (error: unknown) => {
        const conflict = takeoverConflict(error);
        if (!conflict) throw error;
        await sync.coordinators.refresh(id);
        if (conflict !== (taking ? 'worker_taken_over' : 'nothing_to_hand_back')) throw error;
        return undefined;
      });
    },
    onSuccess: (_, { name }) => dismiss(name),
  });
  const missingSession = phone && requestedSession !== null && !pickedSession;
  const shownSession = missingSession
    ? undefined
    : (pickedSession ?? opened?.currentSession ?? opened?.sessions.at(-1));
  const session = useWorkerSession(id, opened?.name, shownSession);
  const visibleWorker = opened && (!shownSession || session?.items) ? opened.name : undefined;
  useEffect(() => {
    if (visibleWorker) operations.drawn('worker', visibleWorker);
  }, [visibleWorker]);

  // Each input reads its own draft (useDraft): a key typed does not draw this page again.
  const drafts = coordinatorDrafts;
  const outbox = coordinatorOutbox;
  // The draft as the words to the Router left it: written on before they arrived, nothing is said of them under it.
  const went = useRef(new Map<string, number>());
  const received = useEffectEvent((key: string, { sendId, to }: Outgoing, entry: ThreadEntry) => {
    if (to) {
      if (key === workerDraftKey(id, to.name)) recordOffer(to.name, to.first ? 'first' : 'sent');
      return;
    }
    const edit = went.current.get(sendId);
    went.current.delete(sendId);
    if (key === id && edit !== undefined && edit === drafts.get(id).edit) setSentTo(sentDirectTo(entry));
  });
  useEffect(() => outbox.onReceived((key, row, entry) => received(key, row, entry)), [outbox]);
  useSyncExternalStore(answerDrafts.subscribe, answerDrafts.version);
  // A group with nothing to answer or to change is closed for good: its draft says nothing any more.
  useEffect(() => {
    for (const group of questionGroups(detail.questions))
      if (!groupWaits(group) && !group.questions.some(changeable)) answerDrafts.clear(id, group.askedEntry);
  }, [id, detail.questions]);
  const attempt = (run: () => Promise<unknown>, failed: (error: unknown) => string) => {
    setCommandError(null);
    return run().catch((error: unknown) => setCommandError(failed(error)));
  };
  const read = (what: string, run: () => Promise<unknown>) => attempt(run, (error) => `${what}：${errorWords(error)}`);
  const command = (name: CoordinatorCommand, run: () => Promise<unknown>) => {
    answerDrafts.dismiss(id);
    return attempt(run, (error) => commandFailure(name, error));
  };
  // It ended with its Project, and is read only until that is restored.
  const deleted = useDeletedProject(meta.projectId ?? undefined) !== undefined;
  const deck = paths.deck(deleted ? null : deckOrigin(state, meta.projectId));
  const [endSucceeded, setEndSucceeded] = useState(false);
  const end = () =>
    command('end', async () => {
      await sync.coordinators.end(id);
      setEndSucceeded(true);
    });
  // The phone closes the title menu with history.back(). Wait for that pop before counting layers.
  const afterEnd = useEffectEvent(() => {
    if (mobile) mobile.home();
    else if (!headedElsewhere(id)) void navigate(deck, { replace: true });
  });
  const leaving = endSucceeded && mobile?.layer !== 'menu';
  useEffect(() => {
    if (leaving) afterEnd();
  }, [leaving]);

  const flag = Number(search.get('flag'));
  const goneTask = Number(search.get('task'));
  const asked = Number(search.get('question'));
  const focus: HomeTarget | null =
    asked > 0
      ? { kind: 'question', n: asked }
      : flag > 0
        ? { kind: 'flag', n: flag }
        : search.get('focus') === 'router'
          ? { kind: 'router' }
          : null;
  // A cached overview may predate the very question that brought the reader here.
  const came = !phone && refreshed && focus ? focusState(focus, detail) : null;
  // Waiting when the user came and handled while they were here, by them or elsewhere: they saw it, so the
  // address only lets go of it. Coming for something again asks anew.
  const arrival = focus && `${focus.kind} ${focus.kind === 'router' ? '' : focus.n} ${focusToken}`;
  const [arrived, setArrived] = useState({ arrival, waited: false });
  if (arrived.arrival !== arrival) setArrived({ arrival, waited: false });
  else if (came?.waits && !arrived.waited) setArrived({ arrival, waited: true });
  const letGo = useEffectEvent(() => replaceSearch({}));
  // After End the page is on its way to the home page: going to this address would call that off.
  const over = arrived.waited && !!came?.handled && !endSucceeded;
  useEffect(() => {
    if (over) letGo();
  }, [over]);
  const currentBlock = detail.router.currentBlock;

  // The Router's block may lie before what the pages read hold: read it by its number.
  const blockMissing =
    currentBlock !== null &&
    cache.segments.length > 0 &&
    !entries.some(({ placement }) => placement.inBatch === currentBlock || placement.byBatch === currentBlock);
  useEffect(() => {
    if (!blockMissing || currentBlock === null) return;
    sync.coordinators
      .loadBlock(id, currentBlock)
      .catch((error: unknown) => console.warn('could not read the current block', error));
  }, [id, currentBlock, blockMissing]);

  const unread = detail.lastSeq !== null && cache.segments.length === 0 && entries.length === 0;
  useContentShown(!unread, id);
  const gaps = useMemo(() => cache.segments.slice(0, -1).map((segment) => segment.to), [cache.segments]);
  const first = cache.segments[0];
  const reading: ThreadReading = {
    pending: unread && !readError,
    error: unread && readError ? errorWords(readError) : null,
    onRetry: onReadAgain,
    hasOlder: first !== undefined && first.from > 1,
    onOlder: () => read('读不到更早的', () => sync.coordinators.loadOlder(id)),
    gaps,
    onGap: (after) => read('读不到这一段', () => sync.coordinators.loadGap(id, after)),
    endFrom: cache.segments.find((segment) => segment.tail)?.from,
    hasNewer: cache.segments.length > 0 && hasNewer(cache),
    onNewer: () => read('读不到新内容', () => sync.coordinators.loadLatest(id)),
    onFull: (seq) => read('读不到全文', () => sync.coordinators.loadEntry(id, seq)),
    onAt: (seq) => read('读不到那条记录', () => sync.coordinators.loadAt(id, seq)),
    load: (seq) => sync.coordinators.loadAt(id, seq),
    focusBlock: !came?.handled && focus?.kind === 'router' ? currentBlock : null,
    focusToken,
    handled: came?.handled && !arrived.waited ? { words: came.handled, onClose: () => replaceSearch({}) } : undefined,
    onView: (seq) => sync.coordinators.viewport(id, seq),
  };

  const life = useMemo(() => ({ state: summary.state, endedAt: summary.endedAt }), [summary.state, summary.endedAt]);
  const work: CoordinatorWork = {
    title: summary.title,
    titleSetBy: meta.titleSetBy,
    life,
    where: {
      project: projects.data?.find((project) => project.id === meta.projectId)?.name ?? null,
      device: device?.name ?? meta.deviceId,
      cwd: meta.cwd,
    },
    router: detail.router,
    noticeMute: summary.state === 'ended' ? null : summary.noticeMute,
    meta,
    quota: coordinatorQuota(detail, { device, credentials, ended: summary.state === 'ended', now }),
    status: detail.status,
    flags: detail.flags,
    tasks: detail.tasks,
    decisions: detail.decisions,
    questions: detail.questions,
    artifacts: detail.artifacts,
    reviews: detail.reviews,
    reminders: detail.reminders,
    recap: detail.recap,
    overviewCard: detail.overviewCard,
    workers,
    renderThought: (sessionId) => <WorkerThought key={sessionId} sessionId={sessionId} />,
    entries,
    blocks,
    projectId: meta.projectId,
    // The desktop layout reports reading while the user is there; the phone's own reports it otherwise.
    readMark: phone
      ? undefined
      : { id, connected, settledSeq: summary.settledReply?.seq ?? null, readSeq: summary.readSeq },
  };

  const ended = summary.state === 'ended';
  const unsentAnnotations = useMemo(
    () => ({
      draft: (artifact: string) => {
        const draft = annotationDrafts.get(id, artifact);
        const file = namedArtifact(artifact, detail.artifacts);
        return file ? liveDraft(draft, file, { reviews: detail.reviews, list: detail.artifacts }) : draft;
      },
      back: (entry: ThreadEntry) => annotationDrafts.takenBack(id, entry),
      subscribe: annotationDrafts.subscribe,
    }),
    [id, detail.artifacts, detail.reviews],
  );
  const nowDate = useMemo(() => new Date(now), [now]);
  const talk: WorkerTalk = {
    drafts,
    draftKey: (name) => workerDraftKey(id, name),
    onDraft: (name, text) => drafts.edit(workerDraftKey(id, name), text),
    onCompose: (name) => drafts.compose(workerDraftKey(id, name)),
    attachments: true,
    onSend: (name, reactivate) => {
      setCancelRefused(null);
      const worker = workers.find((w) => w.name === name)!;
      const content = drafts.take(workerDraftKey(id, name));
      if (!content) return;
      const read = opened?.name === name && shownSession && session?.items ? shownSession.id : undefined;
      outbox.send(id, content, {
        name,
        takenOver: !reactivate && !!worker.takeover,
        ...(reactivate && { reactivate: true }),
        after: read === undefined ? null : { session: read, item: session?.items?.at(-1)?.id ?? 0 },
        ...(!worker.takeoverAsked && { first: true }),
      });
    },
    busy: workerBusy,
    offer: !!opened && !!offers.get(opened.name),
    onDismiss: dismiss,
    onTakeOver: (name) => ownership.mutateAsync({ name }),
    onHandBack: (name, summary) =>
      ownership.mutateAsync(
        { name, summary },
        {
          onSettled: summary ? mobile?.trackHandBack(name) : undefined,
        },
      ),
    onInterrupt: interrupt.mutateAsync,
  };
  return (
    <CoordinatorWorkPage
      mobile={mobile}
      issueNavigation={issueNavigation}
      work={work}
      now={nowDate}
      openWorker={opened ? opened.name : null}
      session={missingSession ? { items: null, missing: true } : session}
      reading={reading}
      commandError={commandError}
      focus={focus}
      focusToken={focusToken}
      // Named in the address still, it would open again on a reload or on the way back.
      onFlagRead={() => replaceSearch({})}
      focusTask={goneTask > 0 ? goneTask : null}
      onTask={(n) =>
        mobile ? mobile.open('global', (next) => next.set('task', String(n))) : replaceSearch({ task: n })
      }
      answering={{
        draft: (group) => answerDrafts.draft(id, group.askedEntry, group.questions),
        change: (group, change) => answerDrafts.change(id, group, change),
        sending: (group) => answerDrafts.sending(id, group),
        failures: answerDrafts.failures(id),
        submit: (group, { answers, note, change }) => {
          setCommandError(null);
          return answerDrafts.submit(
            id,
            group,
            () => sync.coordinators.answerGroup(id, group, answers, note, change),
            (error) => commandFailure('answer', error),
            change ? answers.map(({ n }) => n) : undefined,
          );
        },
        readEntry: (seq) => sync.coordinators.readEntry(id, seq),
        afterCancelled,
      }}
      deputySeen={{
        seq: summary.deputySeenSeq,
        // Not told, the line comes back with the next read: nothing the user has to act on.
        onSeen: (seq) => void sync.coordinators.markDeputySeen(id, seq).catch((error) => console.warn(error)),
      }}
      onOpenWorker={(name, session) => {
        if (mobile) return mobile.workerPanel(name, session);
        if (name) operations.begin('worker', name);
        else operations.cancel('worker');
        replaceSearch({ worker: name, workerSession: name ? (session ?? null) : null });
      }}
      onWorkerSession={(number) =>
        mobile ? mobile.workerPanel(openName, number, true) : replaceSearch({ workerSession: number })
      }
      drafts={drafts}
      draftKey={id}
      onDraft={(text) => {
        // Only when there is something to take away: setting it again would draw the page for each key.
        if (sentTo !== null) setSentTo(null);
        drafts.edit(id, text);
      }}
      onCompose={() => drafts.compose(id)}
      sentTo={sentTo}
      talk={ended ? undefined : talk}
      attachments
      files={{
        coordinatorId: id,
        url: (fileId) => api.coordinatorFileUrl(id, fileId),
        page: (fileId) => api.coordinatorPageUrl(id, fileId),
      }}
      viewer={(view) => <CoordinatorFileViewer coordinator={detail} ended={ended} {...view} />}
      unsentAnnotations={unsentAnnotations}
      outbox={outbox}
      onSend={() => {
        if (emptyBroadcast(drafts.get(id).text)) {
          setCommandError('请在 /broadcast_model 后写明要怎么改，或写『恢复到现在的全局配置』。');
          return;
        }
        const content = drafts.take(id);
        if (!content) return;
        setCommandError(null);
        setSentTo(null);
        answerDrafts.dismiss(id);
        const { edit } = drafts.get(id);
        went.current.set(outbox.send(id, content), edit);
      }}
      onCommand={
        ended
          ? undefined
          : (text, open) => {
              setCommandError(null);
              setSentTo(null);
              answerDrafts.dismiss(id);
              return sync.coordinators.send(id, text).then(
                () => null,
                (error: unknown) => {
                  const words =
                    text.startsWith('/broadcast_model ') && answerLost(error)
                      ? '还不确定是否已发送，请先查看对话'
                      : commandFailure('send', error);
                  if (!open?.()) setCommandError(words);
                  return words;
                },
              );
            }
      }
      strip={(menu) =>
        deleted ? (
          <DeletedProjectNotice projectId={meta.projectId ?? undefined} />
        ) : (
          <FirstRunStrip
            id={id}
            work={work}
            now={now}
            onRetry={ended ? undefined : () => command('retry', () => retry.mutateAsync())}
            onMenu={menu}
          />
        )
      }
      list={list}
      onHome={mobile?.home ?? (() => void navigate(deck))}
      onRename={ended ? undefined : (text) => command('rename', () => sync.coordinators.rename(id, text))}
      onEnd={ended ? undefined : end}
      onReopen={ended && !deleted ? () => command('reopen', () => sync.coordinators.reopen(id)) : undefined}
      routerPending={routerPending}
      onRetry={ended ? undefined : () => command('retry', () => retry.mutateAsync())}
      onReloadPreference={ended ? undefined : () => sync.coordinators.reloadPreference(id)}
      onQuotaAlerts={ended ? undefined : (on) => sync.deck.setQuotaAlerts(id, meta.projectId, on)}
      onNoticeMute={ended ? undefined : (mute) => sync.deck.setNoticeMute(id, meta.projectId, mute)}
      onGuidelines={ended ? undefined : (input) => sync.coordinators.setGuidelines(id, input)}
      threshold={ended ? undefined : threshold}
      onSwitchRouterModel={ended ? undefined : switchModel.mutateAsync}
      onSwitchRouter={ended ? undefined : () => switchRouter.mutateAsync()}
      onSearch={(input, signal) => api.searchCoordinator(id, input, signal)}
      onWorkerDisplay={(name, input) => sync.coordinators.setWorkerDisplay(id, name, input)}
      onArchiveWorker={
        ended
          ? undefined
          : async (name) => {
              await sync.coordinators.archiveWorker(id, name);
            }
      }
      onShelve={
        ended
          ? undefined
          : (artifact) => {
              setCommandError(null);
              const none = { words: '', wordPictures: [], items: [], marks: [], annotations: [] };
              return sendReview(id, [{ artifact, verdict: 'shelved', ...none }]).then(
                () => {
                  // An LGTM pressed in the viewer before and not sent no longer stands.
                  if (annotationDrafts.get(id, artifact).verdict) annotationDrafts.decide(id, artifact, null);
                  return true;
                },
                (error: unknown) => {
                  setCommandError(shelveFailure(error));
                  return false;
                },
              );
            }
      }
      onSwitchWorker={ended ? undefined : (name) => sync.coordinators.switchWorker(id, name)}
      interrupting={{
        stopping: interruptRouter.isPending,
        interrupt: async () => {
          const batch = detail.router.currentBlock;
          if (batch !== null)
            await attempt(
              () => interruptRouter.mutateAsync(batch),
              (error) => commandFailure('interrupt', error),
            );
        },
      }}
      reporting={reporting}
      cancelling={{
        pending: cancelling,
        failure: cancelRefused?.name === openName ? (cancelRefused?.text ?? null) : null,
        cancel: ({ seq, to }, place) => {
          setCancelRefused(null);
          const run = () => cancelMessage.mutateAsync(seq);
          if (place === 'thread') return attempt(run, (error) => cancelFailure(to, error));
          return run().catch((error: unknown) => setCancelRefused({ name: to, text: cancelFailure(to, error) }));
        },
      }}
    />
  );
});

/** Mounted only for visible working rows with text enabled. Share the open session's cache and pushes. */
function WorkerThought({ sessionId }: { sessionId: string }) {
  const { data } = useTimeline(sessionId);
  useWatchedSession(sessionId);
  const text = data && workerThought(data.items);
  // A long run of calls can fill a page. Stop at the first text or turn boundary.
  const before = text === undefined && data?.hasOlder ? data.items[0]?.id : undefined;
  useEffect(() => {
    if (before !== undefined)
      void sync.loadOlder(sessionId).catch((error: unknown) => console.warn('could not read Worker progress', error));
  }, [sessionId, before]);
  return text ?? null;
}

/** How many items of a Worker's session are read: the newest first, then more in front by itself, then as the user scrolls up. */
const SESSION_ITEMS = { first: 20, fill: 30, older: 50 };

/** The open Worker's session, read by its own `as_` id. */
function useWorkerSession(
  id: string,
  name: string | undefined,
  shown: { id: string; n: number } | undefined,
): WorkerSessionView | null {
  const sessionId = shown?.id;
  const readPage: ReadTimelinePage | undefined =
    shown && name
      ? async (query) => {
          const page = await api.listCoordinatorWorkerItems(id, name, shown.n, query);
          if (page.sessionId !== shown.id) throw new Error('Worker 会话已变化，请重读');
          return page;
        }
      : undefined;
  const timeline = useTimeline(sessionId, readPage, SESSION_ITEMS.first);
  useWatchedSession(sessionId);
  const [older, setOlder] = useState<{ sessionId: string; loading: boolean; error: string | null }>();
  /** The older page on its way: one at a time, whoever asks (the fill, the scroll, a reply looked for). */
  const reading = useRef<{ sessionId: string }>(undefined);
  const read = (limit: number) => {
    if (!sessionId || reading.current?.sessionId === sessionId) return;
    const mine = { sessionId };
    reading.current = mine;
    setOlder({ sessionId, loading: true, error: null });
    const settled = (error: string | null) => {
      // Another session was opened since: what is said there is its own.
      if (reading.current !== mine) return;
      reading.current = undefined;
      setOlder({ sessionId, loading: false, error });
    };
    sync.loadOlder(sessionId, readPage, limit).then(
      () => settled(null),
      (error: unknown) => settled(errorWords(error)),
    );
  };
  const held = timeline.data;
  const short = !!held?.hasOlder && held.items.length < SESSION_ITEMS.first + SESSION_ITEMS.fill;
  const filled = useRef<string>(undefined);
  const fill = useEffectEvent(() => read(SESSION_ITEMS.fill));
  useEffect(() => {
    if (!sessionId || !short || filled.current === sessionId) return;
    filled.current = sessionId;
    fill();
  }, [sessionId, short]);
  if (!sessionId) return null;
  const mine = older?.sessionId === sessionId ? older : undefined;
  const failed = timeline.error && !held ? errorWords(timeline.error) : null;
  const readOlder = () => read(SESSION_ITEMS.older);
  return {
    sessionId,
    items: held?.items ?? null,
    hasOlder: held?.hasOlder,
    turnsBefore: held?.turnsBefore,
    loadingOlder: mine?.loading,
    onOlder: readOlder,
    error: failed ?? mine?.error ?? null,
    // Reading the whole timeline again would drop the history paged to: an older page is asked for again by itself.
    onRetry: mine?.error ? readOlder : () => void timeline.refetch(),
    renderCall: (call) => <CallDetail call={call} />,
  };
}
