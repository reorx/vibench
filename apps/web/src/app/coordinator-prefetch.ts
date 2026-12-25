import { onlineManager } from '@tanstack/react-query';
import { type PointerEvent, useEffect, useState } from 'react';
import { queryKeys } from '@/lib/query-keys.ts';
import { queryClient, sync } from './runtime.ts';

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
export function prefetchCoordinator(id: string): void {
  if (!onlineManager.isOnline() || sync.coordinators.detail(id)) return;
  void queryClient.prefetchQuery(coordinatorRead(id));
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
