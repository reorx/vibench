import type { QueryClient } from '@tanstack/react-query';
import { matchPath } from 'react-router';
import type { ApiClient } from '@/lib/api/client.ts';
import { LOGIN_PATH } from '@/lib/auth-redirect.ts';
import { deckEntry } from '@/lib/deck-shell.ts';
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
export const coordinatorCode = pageCode(() => import('@/pages/coordinator-routes.ts'));

export type FirstPage =
  | { kind: 'login' }
  /** Behind the login, and with nothing of its own read ahead. */
  | { kind: 'other' }
  | { kind: 'coordinators' }
  | { kind: 'deck'; scope: string | null }
  | { kind: 'coordinator'; id: string };

/** Which page the address opens, as app/routes.tsx has it; `phone` as usePhone says. */
export function firstPage({ pathname, search }: { pathname: string; search: string }, phone: boolean): FirstPage {
  if (matchPath(LOGIN_PATH, pathname)) return { kind: 'login' };
  const id = matchPath('/coordinators/:id', pathname)?.params.id;
  if (id) return { kind: 'coordinator', id };
  const scope = matchPath('/projects/:id', pathname)?.params.id ?? null;
  // An old project page's address: it goes on to Signal Box.
  const moved = scope !== null && new URLSearchParams(search).has('state');
  if (moved || (scope === null && !matchPath('/', pathname))) return { kind: 'other' };
  return deckEntry(phone, search) === 'deck' ? { kind: 'deck', scope } : { kind: 'coordinators' };
}

interface Runtime {
  queryClient: QueryClient;
  api: ApiClient;
  sync: ServerSync;
  stream: PushStream;
}

/** Sends what the page asks first, all at once: who is logged in, the push channel, its code and its reads. */
export function startFirstReads(page: FirstPage, { queryClient, api, sync, stream }: Runtime): void {
  if (page.kind === 'login') return;
  // As useMe has it.
  void queryClient.prefetchQuery({ queryKey: queryKeys.me, queryFn: api.me, staleTime: Infinity, retry: false });
  stream.startAhead();
  if (page.kind === 'other') return;
  const code = page.kind === 'deck' ? deckCode : coordinatorCode;
  code().catch(() => undefined);
  const { coordinators, deck } = sync;
  if (page.kind === 'coordinators') {
    void queryClient.prefetchQuery({ queryKey: queryKeys.coordinators, queryFn: () => coordinators.loadList() });
    // The rows say their project's name, which the list does not have.
    void queryClient.prefetchQuery({ queryKey: queryKeys.projects, queryFn: api.listProjects });
  } else if (page.kind === 'coordinator') {
    // The overview and the Thread's latest page.
    const { id } = page;
    void queryClient.prefetchQuery({ queryKey: queryKeys.coordinator(id), queryFn: () => coordinators.loadDetail(id) });
    // The head says the project's name, which the overview does not have.
    void queryClient.prefetchQuery({ queryKey: queryKeys.projects, queryFn: api.listProjects });
  } else {
    const { scope } = page;
    void queryClient.prefetchQuery(deck.read.projects());
    void queryClient.prefetchQuery(deck.read.stats(scope));
    void queryClient.prefetchQuery(deck.read.attention(scope));
    void queryClient.prefetchQuery(deck.read.coordinators(scope));
    void queryClient.prefetchInfiniteQuery(deck.read.issues(scope, 'open'));
  }
}
