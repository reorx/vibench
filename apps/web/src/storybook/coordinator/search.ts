import type {
  AssistantTextItem,
  CoordinatorSearchHit,
  CoordinatorSearchInput,
  CoordinatorSearchResponse,
} from '../../lib/api/types.ts';
import { myMessages } from '../../lib/coordinator-my-messages.ts';
import { entryWords, QUERY_MAX, searchTerms, SEARCH_SCOPES, wordRanges } from '../../lib/coordinator-search.ts';
import { talkedInSession, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import { apiError } from '../fake-server/stage.ts';
import type { WorkDemo } from './work-demo.ts';

// What the server finds in a Coordinator's Thread and its Workers' sessions, as packages/coordinator/src/search.ts
// does. A rule changed there changes here: test/coordinator-fake-contract.test.ts asks both the same.

const PAGE = 50;
const PAGE_MAX = 100;
const LENGTH = 300;
const LEAD = 20;

/** The beginning, or the stretch around the first place; counted in characters, never inside one. */
function stretch(
  text: string,
  query: string,
): Pick<CoordinatorSearchHit, 'text' | 'cutStart' | 'cutEnd' | 'hits' | 'hitCount'> {
  const all = wordRanges(text, query);
  const lead = [...text.slice(0, all[0]?.[0] ?? 0)].slice(-LEAD).join('');
  const start = (all[0]?.[0] ?? 0) - lead.length;
  const end = Math.max(start + [...text.slice(start)].slice(0, LENGTH).join('').length, all[0]?.[1] ?? 0);
  return {
    text: text.slice(start, end),
    cutStart: start > 0,
    cutEnd: end < text.length,
    hits: all.filter((place) => place[1] <= end).map(([from, to]) => [from - start, to - start]),
    hitCount: all.length,
  };
}

function hitView(entry: ThreadEntry, text: string, query: string): CoordinatorSearchHit {
  const { seq, at, kind, from, to, links } = entry;
  return {
    key: `E:${seq}`,
    seq,
    at,
    kind: kind as CoordinatorSearchHit['kind'],
    from,
    to,
    ...((entry.kind === 'router.call' || entry.kind === 'worker.call') && { tool: entry.content.tool }),
    // As the Server has it (search.ts found): a question on the side expects nothing and is said in the Thread.
    ...((entry.kind === 'user.message' ? entry.content.via === 'session' : talkedInSession(entry)) && {
      viaSession: true as const,
    }),
    ...((entry.kind === 'user.message' || entry.kind === 'worker.turn_end') && entry.content.btw && { btw: true as const }),
    ...stretch(text, query),
    files: entry.kind === 'user.message' ? (entry.attachments?.length ?? 0) : 0,
    ...(entry.kind === 'user.message' && entry.content.review && { review: entry.content.review }),
    ...(entry.kind === 'user.message' && entry.content.shelved && { shelved: entry.content.shelved }),
    ...(entry.kind === 'user.message' && entry.content.handled && { handled: entry.content.handled }),
    links,
  };
}

const received = (entry: ThreadEntry) =>
  entry.kind === 'router.turn_end' ||
  entry.kind === 'worker.turn_end' ||
  (entry.kind === 'worker.message' && entry.to === 'router');

/** By what the results are in order, the largest first: at an entry, under it what was written in the sessions. */
type Place = [seq: number, own: 0 | 1, at: string, session: string, item: number];
interface Found {
  place: Place;
  cursor: string;
  hit: CoordinatorSearchHit;
}

const atEntry = (seq: number): Place => [seq, 1, '', '', 0];

function newestFirst(a: Place, b: Place): number {
  const at = a.findIndex((part, index) => part !== b[index]);
  return at < 0 ? 0 : a[at]! < b[at]! ? 1 : -1;
}

/** Where a page ended: at an entry, or at what was written in a session; and the last entry the first page knew. */
interface Cursor {
  seq?: number;
  said?: [at: string, session: string, item: number];
  last?: number;
}

function cursorOf(text: string): Cursor | null {
  const [, seq, at, session, item, last] =
    /^(?:E:([1-9]\d*))?(?:~([^~]+)~([^~]+)~([1-9]\d*))?(?:@(\d+))?$/.exec(text) ?? [];
  if (!seq && !at) return null;
  return {
    ...(seq && { seq: Number(seq) }),
    ...(at && { said: [at, session!, Number(item)] }),
    ...(last && { last: Number(last) }),
  };
}

type TurnEnd = Extract<ThreadEntry, { kind: 'worker.turn_end' }>;

/** What the Workers wrote in their sessions with the words, and the reply of the turn, if there is one. */
function writtenInSessions({ work, sessions }: WorkDemo, words: readonly string[]) {
  if (!words.length) return [];
  const of = work.workers.flatMap(({ name, sessions }) => sessions.map(({ n, id }) => ({ worker: name, n, id })));
  return of.flatMap((session) =>
    (sessions[session.id] ?? []).flatMap((each) => {
      if (each.kind !== 'assistant_text') return [];
      const item = each as AssistantTextItem;
      if (!words.every((word) => wordRanges(item.text, word).length > 0)) return [];
      const end = work.entries.find(
        (entry): entry is TurnEnd =>
          entry.kind === 'worker.turn_end' && entry.session?.id === session.id && entry.turn === (item.turn ?? null),
      );
      return [{ session, item, end }];
    }),
  );
}

function writtenView(
  { session: { worker, n }, item, end }: ReturnType<typeof writtenInSessions>[number],
  query: string,
): CoordinatorSearchHit {
  return {
    key: `S:${item.sessionId}:${item.id}`,
    seq: end?.seq ?? null,
    at: item.createdAt,
    kind: 'session.text',
    from: worker,
    to: null,
    ...(end && talkedInSession(end) && { viaSession: true as const }),
    ...stretch(item.text, query),
    files: 0,
    links: [],
    session: { worker, n, item: item.id, turn: item.turn ?? null },
  };
}

export function searchView(
  demo: WorkDemo,
  { query, scope, before, limit = PAGE }: CoordinatorSearchInput,
): CoordinatorSearchResponse {
  const { entries } = demo.work;
  const after = before === undefined ? undefined : cursorOf(before);
  const known = SEARCH_SCOPES.some(({ key }) => key === scope);
  if (query.length > QUERY_MAX || !known || limit < 1 || limit > PAGE_MAX || after === null)
    throw apiError({ status: 400, code: 'invalid_request', message: '搜索的条件或位置无效，请重新搜索' });
  const words = searchTerms(query);
  const withWords = entries.flatMap((entry) => {
    const text = entryWords(entry);
    if (text === null || !words.every((word) => wordRanges(text, word).length > 0)) return [];
    // Written after every few steps: found by its words, not listed without any.
    if (!words.length && entry.kind === 'router.call' && entry.content.tool === 'write_status') return [];
    return [{ entry, place: atEntry(entry.seq), cursor: `E:${entry.seq}`, hit: hitView(entry, text, query) }];
  });
  const written = writtenInSessions(demo, words);
  const all = [...withWords.map(({ entry }) => entry), ...written.flatMap(({ end }) => end ?? [])];
  // The later pages are of the Thread as the first found it: a reply since then would move what is not listed yet.
  const last = after?.last ?? Math.max(0, ...all.map(({ seq }) => seq));
  const inThread = withWords.filter(({ entry }) => entry.seq <= last);
  const stand = all.filter(({ seq }) => seq <= last).sort((a, b) => a.seq - b.seq);
  /** At the reply of its turn; without one by its time, under the first entry later than it. */
  const placeOf = (seq: number | undefined, said: NonNullable<Cursor['said']>): Place => [
    seq ?? stand.find((entry) => entry.at > said[0])?.seq ?? Infinity,
    0,
    ...said,
  ];
  const inSessions = written.flatMap(({ end: ended, ...rest }): Found[] => {
    const end = ended && ended.seq <= last ? ended : undefined;
    if (end?.content.reply === rest.item.text) return [];
    const said: Cursor['said'] = [rest.item.createdAt, rest.session.id, rest.item.id];
    const cursor = `${end ? `E:${end.seq}` : ''}~${said.join('~')}`;
    return [{ place: placeOf(end?.seq, said), cursor, hit: writtenView({ ...rest, end }, query) }];
  });
  const mine = new Set(myMessages(entries).map((message) => message.seq));
  const scopes: Record<CoordinatorSearchInput['scope'], Found[]> = {
    mine: inThread.filter(({ entry }) => mine.has(entry.seq)),
    received: inThread.filter(({ entry }) => received(entry)),
    all: [...inThread, ...inSessions],
  };
  const from = after && (after.said ? placeOf(after.seq, after.said) : atEntry(after.seq!));
  const older = scopes[scope]
    .filter(({ place }) => !from || newestFirst(from, place) < 0)
    .sort((a, b) => newestFirst(a.place, b.place));
  const page = older.slice(0, limit);
  return {
    hits: page.map(({ hit }) => hit),
    totals: { mine: scopes.mine.length, received: scopes.received.length, all: scopes.all.length },
    before: older.length > limit ? `${page.at(-1)!.cursor}@${last}` : null,
  };
}
