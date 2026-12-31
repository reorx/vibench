import { useEffect, useMemo, useState } from 'react';
import { useStable } from '@/features/coordinator/stable.ts';
import { keepVisits, noteVisit, readVisits } from '@/lib/recent-coordinators.ts';
import { userClock } from './runtime.ts';

// Which Coordinators the user looked at last, and how each was left (lib/recent-coordinators.ts). Only the page in
// front of them counts: the one of the tab they are in.

/** What a work page has open over itself that its own address does not say. */
export interface OpenOver {
  /** What of an address opens it again: a file of the Coordinator's. */
  search: string;
  /** What has no address, such as a picture sent along: kept in this tab alone, as the page itself holds it. */
  held: unknown;
}

export interface Recent {
  /** Told by the work page as something opens over it, and null as it closes. */
  over: (open: OpenOver | null) => void;
  /** The page is on its way out: what closes from now on was open as it was left. */
  leave: () => void;
  /** What stood over that Coordinator's page as it was left, where no address says it. */
  held: (id: string) => unknown;
}

/** `id`: the Coordinator whose page is shown; null: none is. */
export function useRecent(id: string | null, search: string): Recent {
  const [now] = useState(() => ({ over: null as OpenOver | null, leaving: false, held: new Map<string, unknown>() }));
  const note = useStable(() => {
    if (id === null || now.leaving || document.visibilityState !== 'visible' || !userClock.focused()) return;
    // Read anew each time: another tab may have written since.
    keepVisits(window, noteVisit(readVisits(window), id, `${search}&${now.over?.search ?? ''}`));
    if (now.over?.held) now.held.set(id, now.over.held);
    else now.held.delete(id);
  });
  useEffect(() => {
    now.leaving = false;
    note();
  }, [now, note, id, search]);
  useEffect(() => {
    const seen = () => {
      now.leaving = false;
      note();
    };
    window.addEventListener('focus', seen);
    document.addEventListener('visibilitychange', seen);
    return () => {
      window.removeEventListener('focus', seen);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [now, note]);
  return useMemo(
    () => ({
      over: (open) => {
        now.over = open;
        note();
      },
      leave: () => {
        now.leaving = true;
      },
      held: (of) => now.held.get(of),
    }),
    [now, note],
  );
}
