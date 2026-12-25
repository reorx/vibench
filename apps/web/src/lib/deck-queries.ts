import { infiniteQueryOptions, queryOptions, type InfiniteData } from '@tanstack/react-query';
import type { ApiClient } from './api/client.ts';
import type { DeckIssueGroup, DeckIssueResponse, DeckIssuesResponse } from './api/types.ts';
import { queryKeys } from './query-keys.ts';

export type DeckScope = string | null;
const scope = (projectId: DeckScope) => (projectId === null ? {} : { projectId });

/** `q`: the words these rows were read with. The rows shown while others are read are still the ones before. */
type IssuePage = DeckIssuesResponse & { q: string };

// Refetch the head and follow its new cursors on invalidation. Keeping the page parameters
// with the result prevents old page boundaries from surviving a change in group membership.
function issueRows({ pages }: InfiniteData<IssuePage>): IssuePage {
  const rows = new Map<string, DeckIssuesResponse['rows'][number]>();
  for (const page of pages) for (const row of page.rows) if (!rows.has(row.id)) rows.set(row.id, row);
  return { ...pages[0]!, rows: [...rows.values()], nextCursor: pages.at(-1)!.nextCursor };
}

function history({ pages }: InfiniteData<DeckIssueResponse>): DeckIssueResponse {
  const byId = new Map<string, DeckIssueResponse['activities'][number]>();
  for (const page of pages)
    for (const a of page.activities) {
      const held = byId.get(a.id);
      if (!held || held.updatedAt < a.updatedAt) byId.set(a.id, a);
    }
  const activities = [...byId.values()].sort((a, b) => a.position - b.position);
  return { ...pages[0]!, activities, nextBefore: pages.at(-1)!.nextBefore };
}

export function deckQueries(api: ApiClient) {
  const keys = queryKeys.deck;
  const fresh = { staleTime: 0, retry: false } as const;
  // The home page's lists stay for as long as the login does (DeckSync.forget): back on it after any time, the
  // page is drawn with them and reads again. Small, and one of each per project looked at.
  const kept = { ...fresh, gcTime: Number.POSITIVE_INFINITY } as const;
  return {
    projects: () =>
      queryOptions({
        ...kept,
        queryKey: keys.projects,
        queryFn: ({ signal }) => api.getDeckProjects(signal),
      }),
    projectList: () =>
      queryOptions({
        ...kept,
        queryKey: keys.projectList,
        queryFn: ({ signal }) => api.getProjectList(signal),
      }),
    projectDetails: (id: string) =>
      queryOptions({
        ...fresh,
        queryKey: keys.projectDetails(id),
        queryFn: ({ signal }) => api.getProjectDetails(id, signal),
      }),
    stats: (id: DeckScope) =>
      queryOptions({
        ...kept,
        queryKey: keys.stats(id),
        queryFn: ({ signal }) => api.getDeckStats(scope(id), signal),
      }),
    attention: (id: DeckScope) =>
      queryOptions({
        ...kept,
        queryKey: keys.attention(id),
        queryFn: ({ signal }) => api.getDeckAttention(scope(id), signal),
      }),
    coordinators: (id: DeckScope) =>
      queryOptions({
        ...kept,
        queryKey: keys.coordinators(id),
        queryFn: ({ signal }) => api.listDeckCoordinators(scope(id), signal),
      }),
    issues: (id: DeckScope, group: DeckIssueGroup, { enabled = true, q = '' } = {}) =>
      infiniteQueryOptions({
        // Not what was typed on the way to a search: a list for each word.
        ...(q ? fresh : kept),
        queryKey: keys.issues(id, group, q),
        enabled,
        initialPageParam: undefined as string | undefined,
        queryFn: async ({ signal, pageParam }): Promise<IssuePage> => {
          const query = { ...scope(id), group, ...(q && { q }), ...(pageParam && { cursor: pageParam }) };
          return { ...(await api.listDeckIssues(query, signal)), q };
        },
        placeholderData: (before, query) =>
          query?.queryKey[2] === id && query.queryKey[3] === group ? before : undefined,
        getNextPageParam: (page) => page.nextCursor,
        select: issueRows,
      }),
    issue: (id: string | null) =>
      infiniteQueryOptions({
        ...fresh,
        queryKey: keys.issue(id),
        enabled: id !== null && id.length > 0,
        initialPageParam: undefined as number | undefined,
        queryFn: ({ signal, pageParam }) => api.getDeckIssue(id!, { before: pageParam }, signal),
        getNextPageParam: (page) => page.nextBefore,
        select: history,
      }),
  };
}
