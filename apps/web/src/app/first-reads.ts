import type { QueryClient } from '@tanstack/react-query';
import { matchPath } from 'react-router';
import type { ApiClient } from '@/lib/api/client.ts';
import { LOGIN_PATH } from '@/lib/auth-redirect.ts';
import { deckLayoutQuery } from '@/lib/deck-layout.ts';
import { startSettingsQuery } from '@/lib/start-settings.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import type { PushStream } from '@/lib/stream.ts';
import type { ServerSync } from '@/lib/sync.ts';

// What a page needs first, asked for as it opens: beside the version and the login instead of after them,
// so that its content is one round trip away (kb/docs/web/data.md「打开页面」). The page finds its reads in
// the cache, or on their way, when it is drawn: they go under the keys and functions its own hooks use.
// Nothing here says a word on failure: the page reads again by itself and says what went wrong.

/** A page's code: downloaded once, whoever asks first, and at hand in `here` from then on. */
export interface PageCode<Pages> {
  (): Promise<Pages>;
  here: Pages | undefined;
}

export function pageCode<Pages>(load: (() => Promise<Pages>) | PageCode<Pages>): PageCode<Pages> {
  if ('here' in load) return load;
  let coming: Promise<Pages> | undefined;
  const code: PageCode<Pages> = () => {
    coming ??= load().then(
      (pages) => (code.here = pages),
      (error: unknown) => {
        // The next to ask tries again.
        coming = undefined;
        throw error;
      },
    );
    return coming;
  };
  code.here = undefined;
  return code;
}

export const deckCode = pageCode(() => import('@/features/deck/DeckPage.tsx'));
/** Beside every main page on a desktop. */
export const sidebarCode = pageCode(() => import('@/features/sidebar/Sidebar.tsx'));
/** Around them on a phone, and its first page: the two lists. */
export const phoneCode = pageCode(() => import('@/features/sidebar/PhoneShell.tsx'));
export const coordinatorCode = pageCode(() => import('@/pages/coordinator-routes.ts'));

export type FirstPage =
  | { kind: 'login' }
  /** Behind the login, and with nothing of its own read ahead. */
  | { kind: 'other' }
  /** The two lists of a phone. */
  | { kind: 'lists' }
  | { kind: 'deck'; scope: string | null }
  | { kind: 'coordinator'; id: string };

/** Which page the address opens, as app/routes.tsx has it; `phone` as usePhone says. */
export function firstPage({ pathname, search }: { pathname: string; search: string }, phone: boolean): FirstPage {
  if (matchPath(LOGIN_PATH, pathname)) return { kind: 'login' };
  const id = matchPath('/coordinators/:id', pathname)?.params.id;
  if (id) return { kind: 'coordinator', id };
  if (matchPath('/', pathname)) return phone ? { kind: 'lists' } : { kind: 'deck', scope: null };
  if (matchPath('/deck', pathname)) return { kind: 'deck', scope: null };
  const scope = matchPath('/projects/:id', pathname)?.params.id;
  // An old project page's address: it goes on to Signal Box.
  const moved = new URLSearchParams(search).has('state');
  return scope === undefined || moved ? { kind: 'other' } : { kind: 'deck', scope };
}

interface Runtime {
  queryClient: QueryClient;
  api: ApiClient;
  sync: ServerSync;
  stream: PushStream;
}

/** Sends what the page asks first, all at once: who is logged in, the push channel, its code and its reads. */
export function startFirstReads(
  page: FirstPage,
  phone: boolean,
  { queryClient, api, sync, stream }: Runtime,
): void {
  if (page.kind === 'login') return;
  // As useMe has it.
  void queryClient.prefetchQuery({ queryKey: queryKeys.me, queryFn: api.me, staleTime: Infinity, retry: false });
  stream.startAhead();
  if (page.kind === 'other') return;
  if (page.kind !== 'lists') (page.kind === 'deck' ? deckCode : coordinatorCode)().catch(() => undefined);
  const { coordinators, deck } = sync;
  // On a phone the bar under a main page says how much waits; the lists are not beside it.
  if (!phone || page.kind !== 'coordinator') void queryClient.prefetchQuery(deck.read.attention(null));
  if (!phone || page.kind === 'lists') {
    void queryClient.prefetchQuery(deck.read.coordinators(null));
    void queryClient.prefetchQuery(deckLayoutQuery(api.getDeckLayout, sync.deckLayout));
  }
  (phone ? phoneCode : sidebarCode)().catch(() => undefined);
  if (page.kind === 'lists') void queryClient.prefetchQuery(deck.read.projects());
  else if (page.kind === 'coordinator') {
    // The overview and the Thread's latest page.
    const { id } = page;
    void queryClient.prefetchQuery({ queryKey: queryKeys.coordinator(id), queryFn: () => coordinators.loadDetail(id) });
    // The head says the project's name, which the overview does not have.
    void queryClient.prefetchQuery({ queryKey: queryKeys.projects, queryFn: api.listProjects });
  } else {
    const { scope } = page;
    void queryClient.prefetchQuery(deck.read.projects());
    void queryClient.prefetchQuery(startSettingsQuery(api.getStartSettings, sync.startSettings));
    void queryClient.prefetchQuery(deck.read.stats(scope));
    void queryClient.prefetchInfiniteQuery(deck.read.issues(scope, 'open'));
  }
}
