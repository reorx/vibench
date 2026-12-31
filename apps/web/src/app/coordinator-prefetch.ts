import { onlineManager } from '@tanstack/react-query';
import { type PointerEvent, useEffect, useState } from 'react';
import { queryKeys } from '@/lib/query-keys.ts';
import { OTHERS, readVisits } from '@/lib/recent-coordinators.ts';
import { queryClient, stream, sync, version } from './runtime.ts';

// A Coordinator is read a moment before it is opened: while the pointer or the keyboard's focus rests on its row,
// or a finger is on it. Only the page's own read, early: nothing is marked read, nobody is
// reported as looking, and pushes do not read it again (lib/coordinator-sync.ts `watch`).

/**
 * On the way to another row, the pointer and the focus stay on each for less; and a finger that scrolls has moved
 * by then, so the browser has taken the press away (pointercancel).
 */
const REST_MS = 100;

/**
 * Under the page's key and with its read, so a page opened meanwhile waits for this one instead of asking again.
 * Offline it would only queue up, to go out with all the others once the connection is back.
 */
export async function prefetchCoordinator(id: string): Promise<void> {
  if (!onlineManager.isOnline()) return;
  if (sync.coordinators.detail(id)) {
    await sync.coordinators.prefetch(id).catch(() => undefined);
  } else await queryClient.prefetchQuery(coordinatorRead(id));
}

let warmed: number | undefined;

/** The first drawn page of a login, including a phone opened directly on a conversation. */
export function warmRecent(current?: string, draw?: (id: string, search: string) => void): () => void {
  const epoch = sync.deck.epoch;
  const visits = readVisits(window);
  const ids = [...new Set(visits.map((visit) => visit.id))].filter((id) => id !== current);
  if (warmed === epoch || !ids.length) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let busy = false;
  let idle = false;
  const ready = () =>
    !stopped &&
    sync.deck.epoch === epoch &&
    document.visibilityState === 'visible' &&
    onlineManager.isOnline() &&
    stream.state === 'open' &&
    version.state.status === 'equal';
  const schedule = () => {
    clearTimeout(timer);
    idle = false;
    if (ready())
      timer = setTimeout(() => {
        idle = true;
        if (!busy) void read();
      }, 2000);
  };
  const events = ['pointerdown', 'keydown', 'wheel', 'touchmove', 'online', 'offline'];
  const unwatch = [stream.watch(schedule), version.watch(schedule)];
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    for (const off of unwatch) off();
    for (const event of events) window.removeEventListener(event, schedule, true);
    document.removeEventListener('visibilitychange', schedule);
  };
  async function read() {
    if (!ready()) return;
    busy = true;
    const list = sync.deck.read.coordinators(null);
    await queryClient.prefetchQuery({ ...list, staleTime: Infinity });
    const rows = queryClient.getQueryData(list.queryKey)?.rows ?? [];
    const open = new Set(rows.filter((row) => row.state === 'open').map((row) => row.id));
    for (const id of ids.filter((id) => open.has(id)).slice(0, OTHERS)) {
      if (!idle || !ready()) {
        busy = false;
        return;
      }
      await prefetchCoordinator(id);
      const search = visits.find((visit) => visit.id === id)!.search;
      const params = new URLSearchParams(search);
      const data = sync.coordinators.detail(id);
      if (ready() && idle && data && !data.denied && !params.has('artifact') && !params.has('request'))
        draw?.(id, search);
    }
    if (ready()) warmed = epoch;
    stop();
  }
  for (const event of events) window.addEventListener(event, schedule, { capture: true, passive: true });
  document.addEventListener('visibilitychange', schedule);
  schedule();
  return stop;
}

export const coordinatorRead = (id: string) => ({
  queryKey: queryKeys.coordinator(id),
  queryFn: () => sync.coordinators.loadDetail(id),
});

function createIntent() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drop = () => clearTimeout(timer);
  const wait = (id: string) => {
    drop();
    timer = setTimeout(() => prefetchCoordinator(id), REST_MS);
  };
  const row = (id: string) => ({
    onPointerEnter: ({ pointerType }: PointerEvent) => {
      if (pointerType !== 'touch') wait(id);
    },
    onPointerDown: ({ pointerType }: PointerEvent) => {
      if (pointerType === 'touch') wait(id);
    },
    // Lifted where it came down, it was no scroll: a tap, whose click comes next and has the page to draw first.
    onPointerUp: ({ pointerType }: PointerEvent) => {
      if (pointerType === 'touch') prefetchCoordinator(id);
    },
    onPointerLeave: drop,
    onPointerCancel: drop,
    onFocus: () => wait(id),
    onBlur: drop,
  });
  return { row, drop };
}

/** What each row of a list that opens Coordinators spreads on its link or button: `{...prefetch(id)}`. */
export function useCoordinatorPrefetch() {
  const [{ row, drop }] = useState(createIntent);
  useEffect(() => drop, [drop]);
  return row;
}
