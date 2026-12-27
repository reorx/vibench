import { onlineManager } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import { type LoaderFunctionArgs, matchPath, type ShouldRevalidateFunction, useNavigation } from 'react-router';
import type { DeckAttentionResponse, DeckCoordinatorsResponse } from '@/lib/api/types.ts';
import { holdFor, sameCoordinator } from '@/lib/coordinator-switch.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { operations } from '@/lib/page-operations.ts';
import { coordinatorRead } from './coordinator-prefetch.ts';
import { coordinatorCode } from './first-reads.ts';
import { queryClient, sync } from './runtime.ts';

// Going to a Coordinator (kb/docs/web/data.md「换到另一个 Coordinator」). React Router keeps the page before, at its own
// address, until the route's loader is back: it waits here for the next one's content, for a moment at most. The page
// before says that it is being left (useGoingTo); the one that comes says what is still missing (CoordinatorWaiting.tsx).

/** How the page came to be shown. */
export interface Arrival {
  /** The page before was held, faded: what is still missing stands in grey at once. */
  waited: boolean;
  /** It was read since the press, all of it: what the page opens with is no older than that. */
  read: boolean;
  /** When the user pressed, by `performance.now()`. */
  since: number;
}

/** How many pages on the screen can stay while another Coordinator is read. */
let staying = 0;
/** The Coordinator the router was last sent to: ahead of the page while the one before is still there. */
let heading: string | undefined;

/**
 * The Coordinator last read on the way to it, watched from the press until its page does so itself: what is pushed
 * meanwhile is read like for a page.
 */
let arriving: { id: string; release: () => void } | undefined;

/** For the page of `id`, once it watches: whether it was read on the way here, and needs no read of its own. */
export function readOnTheWay(id: string): boolean {
  if (arriving?.id !== id) return false;
  leaveWatch();
  return true;
}

function leaveWatch(): void {
  arriving?.release();
  arriving = undefined;
}

/** Its overview, and its Thread's latest page where it has one. */
function inCache(id: string): boolean {
  const held = sync.coordinators.detail(id);
  if (!held) return false;
  return !!held.denied || held.detail.lastSeq === null || sync.coordinators.thread(id).segments.length > 0;
}

/** Nothing to keep on the screen (the first page, the phone, a page of its own kind), or nothing to wait for. */
const atOnce = (id: string) =>
  staying === 0 || !onlineManager.isOnline() || (coordinatorCode.here !== undefined && inCache(id));

/** A read that fails is not told here: the page reads again by itself and says why. */
async function arrive(id: string, signal: AbortSignal): Promise<Arrival> {
  const since = performance.now();
  operations.begin('coordinator', id, since);
  if (atOnce(id)) return { waited: false, read: false, since };
  const release = sync.coordinators.watch(id);
  // staleTime: an overview alone, read for a list, is not all of it.
  const reading = queryClient.fetchQuery({ ...coordinatorRead(id), staleTime: 0 });
  const read = await holdFor(Promise.all([coordinatorCode(), reading]), signal);
  // Not there yet: the page joins the read that is on its way.
  if (read) {
    arriving = { id, release };
    signal.addEventListener('abort', release, { once: true });
  } else release();
  return { waited: true, read, since };
}

export async function coordinatorLoader({ params, request: { signal } }: LoaderFunctionArgs): Promise<Arrival> {
  const id = params.coordinatorId!;
  // One whose page never came: the user went on before that.
  leaveWatch();
  const before = heading;
  heading = id;
  const calledOff = () => void (heading = before);
  signal.addEventListener('abort', calledOff);
  return arrive(id, signal).finally(() => signal.removeEventListener('abort', calledOff));
}

export const shouldRevalidate: ShouldRevalidateFunction = (change) => !sameCoordinator(change);

/**
 * For a page that stays, faded, while another Coordinator is read: that one's ID, from the press until its page is
 * there. `here`: the page's own. `stays`: false on the phone, where the next page comes at once.
 */
export function useGoingTo(here?: string, stays = true): string | undefined {
  useLayoutEffect(() => {
    if (!stays) return;
    staying += 1;
    return () => void (staying -= 1);
  }, [stays]);
  const { location } = useNavigation();
  const id = location && matchPath('/coordinators/:id', location.pathname)?.params.id;
  return stays && id !== here ? id : undefined;
}

/**
 * Whether the router is on its way from the page of `id` to another Coordinator. Such a page leaves the address alone:
 * changing it would call the user's own press off. Asked when something is about to, so that nothing is drawn for it.
 */
export const headedElsewhere = (id: string): boolean => heading !== undefined && heading !== id;

/** What the lists beside it and on the home page call a Coordinator that is not read yet. */
export function listedCoordinator(id: string): { title: string | null; projectName: string } | undefined {
  return queryClient
    .getQueriesData<DeckCoordinatorsResponse>({ queryKey: queryKeys.deck.allCoordinators })
    .flatMap(([, list]) => list?.rows ?? [])
    .find((row) => row.id === id);
}

/** What 「等你处理」 calls one of its files, `A3-2`. */
export function listedArtifact(id: string, version: string): string | undefined {
  return queryClient
    .getQueriesData<DeckAttentionResponse>({ queryKey: queryKeys.deck.allAttention })
    .flatMap(([, list]) => list?.rows ?? [])
    .flatMap((row) => (row.kind === 'review' && row.coordinatorId === id ? row.artifacts : []))
    .find((file) => file.id === version)?.title;
}
