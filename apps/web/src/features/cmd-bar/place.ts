import { useCallback } from 'react';
import { matchPath, useLocation } from 'react-router';
import { queryClient, sync } from '@/app/runtime.ts';
import { deckCoordinatorLink } from '@/features/deck/coordinator-link.ts';
import type { CoordinatorLink } from '@/features/deck/sections.ts';
import { middleLink } from '@/features/coordinator/window.ts';
import { deckOrigin } from '@/lib/deck-work.ts';
import { listLink } from '@/lib/sidebar-list.ts';

/** Where the user is as the command bar and 新开一个 Coordinator open: what is 「当前」, and where Home leads from the next page. */
export interface Place {
  /** The Coordinator whose work page is open. */
  coordinatorId: string | null;
  /** The project the user is in, if any; undefined also while its Coordinator has not been read. */
  projectId: string | undefined;
  /** The project's page open, null for the home page; undefined on any other. */
  deck: string | null | undefined;
  link: CoordinatorLink;
}

const projectOf = (id: string) =>
  sync.coordinators.detail(id)?.detail.summary.projectId ??
  sync.coordinators.list()?.find((row) => row.id === id)?.projectId ??
  // The sidebar can arrive before the work page. Give its links the right origin on their first render.
  queryClient.getQueryData(sync.deck.read.coordinators(null).queryKey)?.rows.find((row) => row.id === id)?.projectId;

/** What stands over the work page by its address: a jump leaves them, as it leaves the dialogs. */
const OVER = ['artifact', 'request', 'issue'] as const;

export function usePlace(): Place {
  const { pathname, search, state, key } = useLocation();
  const coordinatorId = matchPath('/coordinators/:id', pathname)?.params.id ?? null;
  const under = matchPath('/coordinators/:id/*', pathname)?.params.id;
  const projectId = matchPath('/projects/:id/*', pathname)?.params.id ?? (under && projectOf(under));
  const deck = matchPath('/', pathname) ? null : matchPath('/projects/:id', pathname)?.params.id;
  return {
    coordinatorId,
    projectId,
    deck,
    // On a work page as its list of every Coordinator leads, elsewhere as the home page does.
    link: useCallback<CoordinatorLink>(
      (id, target) => {
        if (coordinatorId === null)
          return deckCoordinatorLink(id, deck === undefined ? deckOrigin(state, projectId ?? null) : deck, target);
        const kept = new URLSearchParams(search);
        for (const name of OVER) kept.delete(name);
        const from = { id: coordinatorId, search: kept, state, key, projectId };
        return { ...listLink(id, target, from), onAuxClick: middleLink };
      },
      [coordinatorId, deck, key, projectId, search, state],
    ),
  };
}
