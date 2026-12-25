import { keepPreviousData, skipToken, useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { CATCH_UP_MS, startCatchUp } from '@/lib/catch-up.ts';
import type { CoordinatorCardKind, CoordinatorQuestion, CoordinatorTaskVNext } from '@/lib/api/types.ts';
import type {
  CoordinatorList,
  CoordinatorOverview,
  CoordinatorThreadCache,
  CoordinatorThreadShown,
} from '@/lib/coordinator-sync.ts';
import { threadShown } from '@/lib/coordinator-thread-cache.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { readOnTheWay } from './coordinator-switch.ts';
import { api, sync, version } from './runtime.ts';

// The Coordinator pages' reads. The cache is written by the sync alone (lib/coordinator-sync.ts); a
// page says here what it looks at, so that pushes, a new connection and the catch-up read that again. A
// first read does not wait for the push channel: once that is ready, what is looked at is read once more.

/** Kept while nobody looks: the list, small, for as long as the login lasts; a Coordinator, about 1 MB, for a while. */
const LIST_KEPT_MS = Number.POSITIVE_INFINITY;
const COORDINATOR_KEPT_MS = 30 * 60_000;

const configured = Number(import.meta.env.VITE_COORDINATOR_CATCHUP_MS);

const PUSH_ONLY = {
  staleTime: Number.POSITIVE_INFINITY,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

function useCatchUp(active = true): void {
  useEffect(
    () =>
      active
        ? startCatchUp({
            run: () => sync.coordinators.poke(),
            intervalMs: configured > 0 ? configured : CATCH_UP_MS,
            page: document,
            allowed: () => !['mismatch', 'unreadable'].includes(version.state.status),
          })
        : undefined,
    [active],
  );
}

/** What was sent of one Artifact version (`A3-2`), for the viewer; undefined: no version that can be annotated. */
export function useSentAnnotations(id: string, artifact: string | undefined) {
  return useQuery({
    queryKey: queryKeys.coordinatorAnnotations(id, artifact),
    queryFn: artifact === undefined ? skipToken : () => api.listCoordinatorAnnotations(id, artifact),
  });
}

/** One version of an acceptance page (`A9-2`); undefined: another file is shown. */
export function useAcceptancePage(id: string, artifact: string | undefined) {
  return useQuery({
    queryKey: queryKeys.coordinatorPage(id, artifact),
    queryFn: artifact === undefined ? skipToken : () => api.getCoordinatorPage(id, artifact),
  });
}

/** A page back on what it read before reads it again: it may have changed while nobody watched. */
function readAgain(held: boolean, read: () => Promise<void>): void {
  if (held) read().catch((error: unknown) => console.warn('could not read the Coordinator again', error));
}

/**
 * `subscribed`: false where the list is not read while `active` is false (the desktop work page's phone hook):
 * a push of any Coordinator changes the list, and a subscribed owner would be drawn again for nothing.
 */
export function useCoordinatorList(active = true, ownClock = true, subscribed = true) {
  useCatchUp(active && ownClock);
  useEffect(() => {
    if (!active) return;
    const release = sync.coordinators.watchList();
    readAgain(sync.coordinators.list() !== undefined, () => sync.coordinators.refreshList());
    return release;
  }, [active]);
  return useQuery<CoordinatorList>({
    queryKey: queryKeys.coordinators,
    queryFn: () => sync.coordinators.loadList(),
    enabled: active,
    gcTime: LIST_KEPT_MS,
    subscribed,
    ...PUSH_ONLY,
  });
}

/** One Coordinator: its overview, and the pages of its Thread loaded so far. */
export function useCoordinator(id: string) {
  useCatchUp();
  useEffect(() => {
    const release = sync.coordinators.watch(id);
    if (!readOnTheWay(id))
      readAgain(sync.coordinators.detail(id) !== undefined, () => sync.coordinators.refresh(id));
    return release;
  }, [id]);
  const overview = useQuery<CoordinatorOverview>({
    queryKey: queryKeys.coordinator(id),
    queryFn: () => sync.coordinators.loadDetail(id),
    gcTime: COORDINATOR_KEPT_MS,
    ...PUSH_ONLY,
  });
  // Only what the page draws: a read that brought nothing new leaves it as it was and the page is not told.
  const thread = useQuery<CoordinatorThreadCache, Error, CoordinatorThreadShown>({
    queryKey: queryKeys.coordinatorThread(id),
    queryFn: skipToken,
    gcTime: COORDINATOR_KEPT_MS,
    select: threadShown,
  });
  return { overview, thread: thread.data };
}

/** A Worker session open in the right column: caught up along with the page. */
export function useWatchedSession(sessionId: string | undefined): void {
  useEffect(() => (sessionId ? sync.coordinators.watchSession(sessionId) : undefined), [sessionId]);
}

export function useCoordinatorTask(id: string, task: CoordinatorTaskVNext) {
  return useQuery({
    queryKey: queryKeys.coordinatorTask(id, task.n, task.updatedAt, task.latestNote?.at),
    queryFn: () => api.getCoordinatorTask(id, task.n),
    placeholderData: keepPreviousData,
    retry: false,
    ...PUSH_ONLY,
  });
}

/** What the overview does not hold of a group of Questions: when it was sent, the answer's entry and its note. */
export function useCoordinatorQuestionGroup(id: string, questions: readonly CoordinatorQuestion[]) {
  const { askedEntry } = questions[0]!;
  const since = questions.reduce((at, { statusSince }) => (statusSince > at ? statusSince : at), '');
  return useQuery({
    queryKey: queryKeys.coordinatorQuestionGroup(id, askedEntry, since),
    queryFn: () => api.getCoordinatorQuestionGroup(id, askedEntry),
    retry: false,
    ...PUSH_ONLY,
  });
}

/**
 * The Recaps or the Overviews made so far, for the window they are listed in: read each time it opens, and again
 * when the page has another one (`newest`, the block of the last one written).
 */
export function useCoordinatorCards(id: string, kind: CoordinatorCardKind, newest: number | null) {
  const read = useQuery({
    queryKey: queryKeys.coordinatorCards(id, kind),
    queryFn: () => api.listCoordinatorCards(id, kind),
    select: ({ cards }) => cards,
    retry: false,
    ...PUSH_ONLY,
    refetchOnMount: 'always',
  });
  const { refetch } = read;
  const had = useRef(newest);
  useEffect(() => {
    if (had.current === newest) return;
    had.current = newest;
    void refetch();
  }, [newest, refetch]);
  return read;
}
