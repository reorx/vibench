import type {
  CoordinatorArtifact,
  CoordinatorEntryVNext,
  CoordinatorMessageReview,
  CoordinatorReview,
} from '../../lib/api/types.ts';
import { artifactId, parseArtifactId } from '../../lib/coordinator-artifacts.ts';

// Where each file stands with the user, as packages/coordinator/src/components/reviews.ts reads it from the Thread:
// each entry about a file goes through `after`, oldest first. The fake Server keeps nothing of it: cancelling the
// words that said it is enough to take it back. A rule changed there changes here
// (test/coordinator-fake-contract.test.ts puts both through the same entries).

export interface Standing {
  state: CoordinatorReview['state'];
  version: number;
  requestEntry: number | null;
  stateEntry: number;
  dueEntry: number | null;
}

type Entries = readonly CoordinatorEntryVNext[];

const stored = (id: string) => parseArtifactId(id) as { n: number; version: number };

const argsOf = (entry: CoordinatorEntryVNext) =>
  (entry.kind === 'router.call' ? entry.content.args : {}) as { artifacts: string[]; note?: string; reason?: string };

function commentsOn(entry: CoordinatorEntryVNext, n: number) {
  const refs = entry.kind === 'user.message' ? (entry.content.refs ?? []) : [];
  const files = refs.filter((ref) => 'text' in ref).map((ref) => stored(ref.to));
  const on = files.filter((file) => file.n === n);
  return { count: on.length, version: Math.max(0, ...on.map((file) => file.version)) };
}

export function after(before: Standing | undefined, entry: CoordinatorEntryVNext, n: number): Standing | undefined {
  const said = (state: Standing['state'], version: number, requestEntry: number | null): Standing => ({
    state,
    version,
    requestEntry,
    stateEntry: entry.seq,
    dueEntry: null,
  });
  const request = before?.requestEntry ?? null;
  if (entry.kind === 'router.call') {
    const file = argsOf(entry)
      .artifacts.map(stored)
      .find((each) => each.n === n);
    if (!file) return before;
    return entry.content.tool === 'request_review'
      ? said('waiting', file.version, entry.seq)
      : said('withdrawn', file.version, request);
  }
  if (entry.kind !== 'user.message') return before;
  const verdict = entry.content.review?.find(({ artifact }) => stored(artifact).n === n);
  if (verdict) return said(verdict.verdict, stored(verdict.artifact).version, request);
  const comments = commentsOn(entry, n);
  if (comments.count) return said('comments', comments.version, before?.state === 'withdrawn' ? null : request);
  return before;
}

const REVIEW_CALLS = ['request_review', 'withdraw_review'];

/** Says something of files, and reached somebody. */
const says = (entry: CoordinatorEntryVNext) =>
  !entry.rejected &&
  entry.placement.held !== 'dropped' &&
  (entry.kind === 'user.message' || (entry.kind === 'router.call' && REVIEW_CALLS.includes(entry.content.tool)));

function standings(entries: Entries): Map<number, Standing> {
  const saying = entries.filter(says).sort((a, b) => a.seq - b.seq);
  const found = new Map<number, Standing>();
  for (const n of new Set(saying.flatMap((entry) => entry.links.flatMap((link) => parseArtifactId(link)?.n ?? [])))) {
    const last = saying.reduce<Standing | undefined>((before, entry) => after(before, entry, n), undefined);
    if (last) found.set(n, last);
  }
  return found;
}

const noteOf = (entry: CoordinatorEntryVNext) => {
  const { note } = argsOf(entry);
  return note?.trim() ? note : null;
};

/** Mirror readReviews. */
export function reviewsOf(entries: Entries): CoordinatorReview[] {
  const by = new Map(entries.map((entry) => [entry.seq, entry]));
  return [...standings(entries)]
    .sort(([a], [b]) => a - b)
    .map(([n, { state, version, requestEntry, stateEntry }]) => {
      const entry = by.get(stateEntry)!;
      const request = requestEntry === null ? undefined : by.get(requestEntry)!;
      return {
        n,
        state,
        version,
        request: request ? { entry: request.seq, at: request.at, note: noteOf(request) } : null,
        entry: stateEntry,
        at: entry.at,
        comments: commentsOn(entry, n).count,
        reason: state === 'withdrawn' ? argsOf(entry).reason! : null,
        deputy: null,
        started: null,
      };
    });
}

const latestOf = (artifacts: readonly CoordinatorArtifact[], n: number) =>
  artifacts.filter((each) => each.n === n).reduce((a, b) => (b.version > a.version ? b : a));

/** Mirror reviewRequests: each request with the files of it still waiting, in the order asked, the oldest first. */
export function requestsOf(entries: Entries, artifacts: readonly CoordinatorArtifact[]) {
  const waiting = reviewsOf(entries).filter((review) => review.state === 'waiting');
  const asked = Map.groupBy(waiting, (review) => review.request!.entry);
  return [...asked]
    .sort(([a], [b]) => a - b)
    .map(([seq, files]) => {
      const { at, note } = files[0]!.request!;
      const order = argsOf(entries.find((entry) => entry.seq === seq)!).artifacts.map((id) => stored(id).n);
      return {
        entry: seq,
        at,
        note,
        artifacts: order.filter((n) => files.some((file) => file.n === n)).map((n) => latestOf(artifacts, n)),
      };
    });
}

/** Mirror reviewsNow (overview-card.ts): what a card written now says of the files. */
export function overviewReviews(entries: Entries, artifacts: readonly CoordinatorArtifact[]) {
  return reviewsOf(entries).flatMap(({ n, state, version }) => {
    if (state !== 'waiting' && state !== 'shelved') return [];
    const latest = latestOf(artifacts, n);
    const task = latest.about?.task ? Number(latest.about.task.slice(1)) : null;
    return [{ artifact: artifactId(latest), state, version, title: latest.title, task }];
  });
}

export type VerdictRefusal = 'missing' | 'repeated' | 'not_open' | 'kind';

/** Mirror checkVerdicts: why these cannot be said now; null when they can. */
export function verdictRefusal(
  entries: Entries,
  artifacts: readonly CoordinatorArtifact[],
  review: readonly CoordinatorMessageReview[],
): VerdictRefusal | null {
  const now = standings(entries);
  const seen = new Set<number>();
  for (const { artifact, verdict } of review) {
    const file = parseArtifactId(artifact);
    const row = file?.version && artifacts.find((each) => each.n === file.n && each.version === file.version);
    if (!file || !row) return 'missing';
    if ((verdict === 'read') !== (row.kind === 'result')) return 'kind';
    if (verdict === 'read' && artifacts.some((each) => each.n === row.n && each.version > row.version))
      return 'not_open';
    if (seen.has(file.n)) return 'repeated';
    seen.add(file.n);
    const held = now.get(file.n);
    const open =
      verdict === 'lgtm' ? held?.requestEntry != null && held.state !== 'withdrawn' : held?.state === 'waiting';
    if (!open) return 'not_open';
  }
  return null;
}
