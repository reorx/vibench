import { GROUP_NOTE, isBlank, NO_ANSWER } from '@vibench/prompts';
import type { SaidText, SessionsApi } from '@vibench/sessions';
import { and, desc, eq, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { lastEntrySeq } from './store.ts';
import { entryId, entrySeq } from './entry-id.ts';
import { cancelled, notCancelled, saidInSession, type ThreadReader, visibleTo } from './entries.ts';
import type { Tx } from './host.ts';
import { crdEntries, crdWorkerSessions, type EntryRow } from './schema.ts';
import { isBuiltinCall, type OverviewCard, type OverviewText, type QuestionAnswer } from './types.ts';

// Finding words in a Thread (kb/plans/2026-12-22-message-search/thread-search.md): what of each entry can be
// searched, and in which scope. Read only. No index: every entry of the Coordinator is looked at on each search,
// which its size allows (index.md「方案」1). `searchThread` is the Thread alone, for the Router's and the advisors'
// `search` (router-search-tool.md beside it). `searchHistory` is the user's, with what the Workers wrote in their
// sessions on the way to a reply (worker-session-text.md): never for an Agent, for whom it is not there.

/** mine: what the user said and answered. received: what was said to the user. all: both, and the rest. */
export type SearchScope = 'mine' | 'received' | 'all';

/** Who reads the results: for the Router and an advisor, what is not there for them is left out (entries.ts). */
export type SearchViewer = 'user' | ThreadReader;

export interface SearchInput {
  query: string;
  scope: SearchScope;
  /** The cursor a page gave (`cursorOf`): what is older than it. */
  before?: string;
  limit?: number;
}

export interface NarrowedInput extends SearchInput {
  /** Only what this one said and did: user, router or a Worker's name. */
  from?: string;
  /** Only from this time on, and before that one, as entries keep theirs. */
  since?: string;
  until?: string;
}

/** The entry a host began with words of its own (a start from Issues), and where in it the user's begin. */
export interface SearchStart {
  seq: number;
  userTextStart: number;
}

const COLUMNS = {
  seq: crdEntries.seq,
  at: crdEntries.at,
  kind: crdEntries.kind,
  from: crdEntries.from,
  to: crdEntries.to,
  expects: crdEntries.expects,
  links: crdEntries.links,
  content: crdEntries.content,
  rejected: crdEntries.rejected,
  held: crdEntries.held,
  heldDetail: crdEntries.heldDetail,
};
export type SearchedEntry = Pick<EntryRow, keyof typeof COLUMNS>;

/** What a result shows of the text it was found in. */
interface Shown {
  /** The beginning without a query; else the stretch around the first place. */
  text: string;
  cutStart: boolean;
  cutEnd: boolean;
  /** The places in `text`, [start, end), in order, none over another. */
  hits: [number, number][];
  /** How many there are in the whole text. */
  hitCount: number;
}

export interface EntryHit extends Shown {
  entry: SearchedEntry;
  /** Of a direct talk in a Worker's session: the user's words there, and the turns only they caused. */
  inSession: boolean;
}

/** A passage a Worker wrote in its session, not in the Thread. */
export interface SaidHit extends Shown {
  /** Whose, in which of its sessions, and which item there. */
  said: { worker: string; n: number; sessionId: string; item: number; turn: number | null; at: string };
  /** The Worker's reply that ended the turn, in the Thread; null: none there (yet). */
  seq: number | null;
  /** The turn was only talk between the user and the Worker. */
  inSession: boolean;
}

export type SearchHit = EntryHit | SaidHit;

export interface SearchResult<Hit = SearchHit> {
  /** Newest first. */
  hits: Hit[];
  totals: Record<SearchScope, number>;
  /** null: nothing older. */
  before: string | null;
}

export interface ThreadSearchResult extends SearchResult<EntryHit> {
  /** All that match in any scope, by who said or did them (user, router, a Worker's name). */
  speakers: Map<string, number>;
}

const QUERY_MAX = 256;
const TERMS_MAX = 8;
const PAGE = 50;
const PAGE_MAX = 100;
/** Characters of a hit's text, and how many of them come before the first place. */
const TEXT = { length: 300, lead: 20 };

/** The part of a call's content that is read here. */
interface CallContent {
  result?: string;
  args: Record<string, unknown>;
  overview?: OverviewCard;
}
type Words = (call: CallContent) => unknown[];

const args =
  (...names: string[]): Words =>
  (call) =>
    names.map((name) => call.args[name]);

interface NewTask {
  title: string;
  content: string;
}
const openedWords: Words = ({ args }) => {
  const created = args.new_task as NewTask | undefined;
  return [args.message, created?.title, created?.content];
};

interface AskedQuestion {
  question: string;
  impact: string;
  recommend: string;
  options: { name: string; description?: string }[];
}
/** Those of a Worker released by their numbers have none here: the Worker's own call has them. */
const askedWords: Words = (call) =>
  ((call.args.questions ?? []) as AskedQuestion[]).flatMap(({ question, impact, recommend, options }) => [
    question,
    impact,
    recommend,
    ...options.flatMap(({ name, description }) => [name, description]),
  ]);

const recapWords: Words = ({ args }) => {
  const { headline, outcome, waiting, findings, done, decided, running } = args as Record<string, OverviewText[]> & {
    headline: string;
    outcome?: OverviewText;
  };
  return [headline, outcome?.text, ...[waiting, findings, done, decided, running].flat().map((item) => item?.text)];
};

const overviewWords: Words = ({ overview }) =>
  overview
    ? [
        overview.highlight?.text,
        ...overview.waiting.map((item) => item.text),
        ...overview.lines.flatMap((line) => [line.name, line.now?.text, ...line.rows.map((row) => row.text)]),
        overview.raw,
      ]
    : [];

/**
 * The calls the user may look for, by who made them: those whose arguments are words somebody wrote, and
 * which of them. Every other tool is in UNSEARCHED_CALLS; one in neither is not searched, and a test fails
 * (test/search.test.ts; for the host's tools the Server's).
 */
export const SEARCHED_CALLS: Record<'router' | 'worker', Record<string, Words>> = {
  router: {
    message_worker: args('message'),
    open_worker: openedWords,
    ask_user: askedWords,
    create_task: args('title', 'content'),
    set_task_status: args('note'),
    drop_task: args('reason'),
    cancel_question: args('reason'),
    request_review: args('note'),
    withdraw_review: args('reason'),
    record_decision: args('chose', 'why'),
    open_flag: args('title', 'state', 'impact'),
    update_flag: args('title', 'state', 'impact'),
    write_status: args('title', 'goal', 'summary', 'next'),
    set_reminder: args('text'),
    mute_check: args('reason'),
    comment_issue: args('text'),
    create_issue: args('title', 'description'),
    write_recap: recapWords,
    write_overview: overviewWords,
    broadcast_models: ({ result }) => [result],
  },
  worker: {
    propose_questions: askedWords,
    submit_artifact: args('title', 'path', 'for_user'),
    create_task: args('title', 'content'),
    drop_task: args('reason'),
    comment_issue: args('text'),
    create_issue: args('title', 'description'),
  },
};

const READS = ['read', 'read_status', 'list', 'search', 'read_issue', 'read_issue_file', 'list_issues'];

/** Nothing but numbers, states and names in the arguments, or written to the Thread as an entry of its own. */
export const UNSEARCHED_CALLS: Record<'router' | 'worker', readonly string[]> = {
  router: [
    ...READS,
    'archive_worker',
    'interrupt_worker',
    'cancel_reminder',
    'set_preference',
    'set_issue_state',
    'create_worktree',
    'remove_worktree',
    'initial_instructions',
    'get_recap_materials',
    'get_overview_materials',
  ],
  worker: [
    ...READS,
    'set_issue_state',
    'message_worker',
    'notify_router',
    'add_task_note',
    'answer_questions',
    'review_file',
    'create_worktree',
    'use_worktree',
  ],
};

/** Written after every few steps: found by its words, not listed without any. */
const FOUND_ONLY = 'write_status';

function callText(entry: Pick<EntryRow, 'kind' | 'content' | 'rejected'>): string {
  const { content, rejected, kind } = entry;
  const tools = SEARCHED_CALLS[kind === 'router.call' ? 'router' : 'worker'];
  const tool = String(content.tool);
  if (rejected || isBuiltinCall(content) || !Object.hasOwn(tools, tool)) return '';
  return tools[tool]!(content as unknown as CallContent)
    .filter((part) => typeof part === 'string' && !isBlank(part))
    .join('\n');
}

/** The words around an answer: as the page writes them (apps/web/src/lib/coordinator-my-messages.ts), and for an Agent. */
const PAGE_LABELS = { skipped: '没回答', note: '整组补充' };
const AGENT_LABELS = { skipped: NO_ANSWER, note: GROUP_NOTE };

/** Without the letters the page gives the options. */
function answerText(content: EntryRow['content'], labels = PAGE_LABELS): string {
  const { answers, note, option, text } = content as {
    answers?: QuestionAnswer[];
    note?: string;
    option?: string;
    text?: string;
  };
  const words = (answer: { option?: string; text?: string }) =>
    [answer.option, answer.text].filter((part) => part !== undefined).join('\n');
  const lines = answers
    ? answers.map((answer) => `Q${answer.n} ${answer.skipped ? labels.skipped : words(answer)}`)
    : [words({ option, text })];
  return [...lines, ...(note ? [`${labels.note} ${note}`] : [])].join('\n');
}

/**
 * What of an entry can be searched, and the narrowest scope it is in (`all`: in that one only); null: nothing,
 * it is in none. The user's words are there without any (files alone); anything else only with some.
 */
export function entryText(
  entry: Pick<EntryRow, 'kind' | 'to' | 'expects' | 'content' | 'rejected' | 'held' | 'heldDetail'>,
): { scope: SearchScope; text: string } | null {
  const { kind, content } = entry;
  switch (kind) {
    case 'user.message': {
      if (cancelled(entry)) return null;
      // Asked on the side: the Router never gets it, the Thread shows it with its answer.
      const toThread = (entry.expects !== null || !!content.btw) && !content.recap && !content.overview;
      return { scope: toThread ? 'mine' : 'all', text: String(content.text) };
    }
    case 'user.answer':
      return { scope: 'mine', text: answerText(content) };
    case 'router.turn_end':
    case 'worker.turn_end':
      return spoken('received', String(content.reply));
    case 'worker.message':
      return spoken(entry.to === 'router' ? 'received' : 'all', String(content.text));
    case 'router.call':
    case 'worker.call':
      return spoken('all', callText(entry));
    case 'system.event':
      return null;
  }
}

const spoken = (scope: SearchScope, text: string) => (isBlank(text) ? null : { scope, text });

/** Only ASCII letters, as SQLite's lower(): the same length, so that places in it are places in the text. */
const lower = (text: string) => text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

const allTerms = (query: string) => [...new Set(lower(query.toWellFormed()).split(/\s+/).filter(Boolean))];

/** The words of a query, all of which an entry must have. */
export const terms = (query: string): string[] => allTerms(query).slice(0, TERMS_MAX);

/** Whether a query has words, and all of them are looked for: `terms` leaves out those past the limit. */
export function searchable(query: string): boolean {
  const count = allTerms(query).length;
  return count > 0 && count <= TERMS_MAX;
}

const LOCAL_TIME = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d))?$/;

/**
 * The day or the minute a text names in the host's own time, as the reads show times (recap.ts localTime): its
 * first moment and the first one after it. undefined: it names none.
 */
export function localSpan(text: string): { from: string; to: string } | undefined {
  const match = LOCAL_TIME.exec(text);
  if (!match) return undefined;
  const [year, month, day, hour = 0, minute = 0] = match.slice(1).map((part) => (part ? Number(part) : undefined)) as [
    number,
    number,
    number,
    number?,
    number?,
  ];
  const from = new Date(year, month - 1, day, hour, minute);
  // No 30 February, no 24:01: a Date takes them for the next month and the next day.
  if (from.getFullYear() !== year || from.getMonth() !== month - 1 || from.getDate() !== day) return undefined;
  if (hour > 23 || minute > 59) return undefined;
  const to = match[4] ? new Date(from.getTime() + 60_000) : new Date(year, month - 1, day + 1);
  return { from: from.toISOString(), to: to.toISOString() };
}

/** What narrows a search, before any word is looked for. */
interface Narrowing extends Pick<NarrowedInput, 'from' | 'since' | 'until'> {
  viewer: SearchViewer;
  /** Only what is before this entry: the call that searches. */
  beforeSeq: number;
  first: number;
}

function by(from: string) {
  if (from === 'user') return inArray(crdEntries.kind, ['user.message', 'user.answer']);
  if (from === 'router') return inArray(crdEntries.kind, ['router.turn_end', 'router.call']);
  return and(eq(crdEntries.from, from), inArray(crdEntries.kind, ['worker.turn_end', 'worker.message', 'worker.call']));
}

const speaker = ({ kind, from }: SearchedEntry) =>
  kind.startsWith('user.') ? 'user' : kind.startsWith('router.') ? 'router' : from;

/**
 * The entries that may have the words, newest first. The database looks at the stored JSON, so it also lets
 * through what only has them in a field that is not searched. An answer always passes: the numbers of its
 * Questions are not in what is stored.
 */
function candidates(db: Tx, coordinatorId: string, words: readonly string[], narrow: Narrowing): SearchedEntry[] {
  const { viewer, beforeSeq, from, since, until } = narrow;
  const holds = (word: string) => {
    const stored = JSON.stringify(word).slice(1, -1);
    return or(eq(crdEntries.kind, 'user.answer'), sql`instr(lower(${crdEntries.content}), ${stored}) > 0`);
  };
  return db
    .select(COLUMNS)
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        ne(crdEntries.kind, 'system.event'),
        eq(crdEntries.rejected, false),
        viewer === 'user' ? notCancelled() : visibleTo(viewer),
        lt(crdEntries.seq, beforeSeq),
        gte(crdEntries.seq, narrow.first),
        from === undefined ? undefined : by(from),
        since === undefined ? undefined : gte(crdEntries.at, since),
        until === undefined ? undefined : lt(crdEntries.at, until),
        ...words.map(holds),
      ),
    )
    .orderBy(desc(crdEntries.seq))
    .all();
}

/** Every place of every word in order; of those over one another the first, and the longest from there. */
function places(text: string, words: readonly string[]): [number, number][] {
  const within = lower(text);
  const all: [number, number][] = [];
  for (const word of words)
    for (let at = within.indexOf(word); at >= 0; at = within.indexOf(word, at + word.length))
      all.push([at, at + word.length]);
  all.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let end = 0;
  return all.filter((place) => {
    if (place[0] < end) return false;
    end = place[1];
    return true;
  });
}

/** The index `count` characters after `from`, or before it when negative, never inside one of two units. */
function step(text: string, from: number, count: number): number {
  let at = from;
  for (let n = count; n > 0 && at < text.length; n--) at += text.codePointAt(at)! > 0xffff ? 2 : 1;
  for (let n = count; n < 0 && at > 0; n++) at -= at > 1 && text.codePointAt(at - 2)! > 0xffff ? 2 : 1;
  return at;
}

function stretch(text: string, words: readonly string[], size: typeof TEXT): Shown {
  const all = places(text, words);
  const start = all[0] ? step(text, all[0][0], -size.lead) : 0;
  const end = Math.max(step(text, start, size.length), all[0]?.[1] ?? 0);
  return {
    text: text.slice(start, end),
    cutStart: start > 0,
    cutEnd: end < text.length,
    hits: all.filter((place) => place[1] <= end).map(([from, to]) => [from - start, to - start]),
    hitCount: all.length,
  };
}

/** Where a match stands among the others: at an entry, or for a passage under one. */
interface Place {
  /** Under the reply that ended its turn, without one under the first entry later than it; null: none is. */
  seq: number | null;
  said?: Pick<SaidHit['said'], 'sessionId' | 'item' | 'at'>;
}
interface EntryMatch extends Place {
  seq: number;
  scope: SearchScope;
  text: string;
  entry: SearchedEntry;
}
interface SaidMatch extends Place {
  scope: 'all';
  text: string;
  said: SaidHit['said'];
  /** The reply that ended its turn, null without one. */
  reply: number | null;
  inSession: boolean;
}

/** The order of the results, newest first: by the entries, each before the passages under it, these by their times. */
function newestFirst(a: Place, b: Place): number {
  if (a.seq !== b.seq) return (b.seq ?? Infinity) - (a.seq ?? Infinity);
  if (!a.said || !b.said) return Number(a.said !== undefined) - Number(b.said !== undefined);
  const [x, y] = [a.said, b.said];
  return compare(y.at, x.at) || compare(y.sessionId, x.sessionId) || y.item - x.item;
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The place itself, not its number in the list: what is older than it is known also once it is gone. A passage
 * without a reply has only its time there, and `placeOf` no `seq` for it.
 */
function cursorOf(match: EntryMatch | SaidMatch): string {
  if ('entry' in match) return entryId(match.seq);
  const { reply, said } = match;
  return [reply === null ? '' : entryId(reply), said.at, said.sessionId, said.item].join('~');
}

/** A cursor read: the place, and with `@` the last entry the first page knew (`searchHistory`). */
function placeOf(cursor: string): (Place & { last?: number }) | undefined {
  const [, place = '', known] = /^([^]*?)(?:@(\d{1,15}))?$/.exec(cursor)!;
  const last = known === undefined ? undefined : Number(known);
  const [at = '', ...said] = place.split('~');
  const seq = at === '' ? null : entrySeq(at);
  if (seq === undefined) return undefined;
  if (!said.length) return seq === null ? undefined : { seq, last };
  const [time, sessionId, item] = said;
  if (said.length !== 3 || !time || !sessionId || !/^[1-9]\d*$/.test(item!)) return undefined;
  return { seq, said: { at: time, sessionId, item: Number(item) }, last };
}

/** What is asked for, checked: a RangeError for a query, a cursor or a size that is none. */
function asked({ query, before, limit = PAGE }: SearchInput) {
  if (query.length > QUERY_MAX) throw new RangeError('the query is too long');
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX) throw new RangeError('invalid limit');
  const after = before === undefined ? undefined : placeOf(before);
  if (before !== undefined && !after) throw new RangeError('invalid cursor');
  return { words: terms(query), limit, after };
}

/** Shared by every Thread and session in a search. No live cursor or transaction crosses a pause. */
export function searchSlices(
  size = 200,
  now = () => performance.now(),
  pause = () => new Promise<void>((resolve) => setImmediate(resolve)),
) {
  let start = now();
  return {
    size,
    async checkpoint() {
      if (now() - start < 20) return;
      await pause();
      start = now();
    },
  };
}
type Slices = ReturnType<typeof searchSlices>;

/** Bound the range scanned, even when not one row matches. */
async function threadMatches(
  db: Tx,
  coordinatorId: string,
  words: readonly string[],
  narrow: Omit<Narrowing, 'first'>,
  start: SearchStart | undefined,
  slices: Slices,
): Promise<EntryMatch[]> {
  const matches: EntryMatch[] = [];
  for (let beforeSeq = narrow.beforeSeq; beforeSeq > 1; beforeSeq -= slices.size) {
    const first = Math.max(1, beforeSeq - slices.size);
    for (const entry of candidates(db, coordinatorId, words, { ...narrow, first, beforeSeq })) {
      const part = entryText(entry);
      if (!part || (!words.length && entry.content.tool === FOUND_ONLY)) continue;
      const text = start?.seq === entry.seq ? part.text.slice(start.userTextStart) : part.text;
      if (words.length) {
        const within = lower(text);
        if (!words.every((word) => within.includes(word))) continue;
      }
      matches.push({ seq: entry.seq, scope: part.scope, text, entry });
    }
    await slices.checkpoint();
  }
  return matches;
}

/** The page of the matches, in order, that the scope and the cursor ask for; and the count of them all. */
function pageOf<Match extends EntryMatch | SaidMatch>(
  matches: readonly Match[],
  scope: SearchScope,
  { limit, after }: { limit: number; after?: Place },
): { page: Match[]; totals: SearchResult['totals']; before: string | null } {
  const totals = { mine: 0, received: 0, all: matches.length };
  for (const match of matches) if (match.scope !== 'all') totals[match.scope]++;
  const older = matches.filter(
    (match) => (scope === 'all' || scope === match.scope) && (!after || newestFirst(after, match) < 0),
  );
  const page = older.slice(0, limit);
  return { page, totals, before: older.length > limit ? cursorOf(page.at(-1)!) : null };
}

const toldInSession = (entry: Pick<EntryRow, 'kind' | 'expects'>) =>
  entry.kind === 'worker.turn_end' && entry.expects === null;

/** The entries of a Thread by their words. Throws a RangeError for a query, a cursor or a size that is none. */
export async function searchThread(
  db: Tx,
  search: {
    coordinatorId: string;
    input: NarrowedInput;
    viewer: SearchViewer;
    start?: SearchStart;
    beforeSeq?: number;
    /** Characters of each hit's text, and how many of them come before the first place. */
    text?: typeof TEXT;
  },
  slices = searchSlices(),
): Promise<ThreadSearchResult> {
  const { coordinatorId, input, viewer, start, beforeSeq, text: size = TEXT } = search;
  const ask = asked(input);
  const matches = await threadMatches(
    db,
    coordinatorId,
    ask.words,
    { ...input, viewer, beforeSeq: beforeSeq ?? lastEntrySeq(db, coordinatorId) + 1 },
    start,
    slices,
  );
  const { page, ...rest } = pageOf(matches, input.scope, ask);
  const speakers: ThreadSearchResult['speakers'] = new Map();
  for (const { entry } of matches) speakers.set(speaker(entry), (speakers.get(speaker(entry)) ?? 0) + 1);
  return { ...rest, hits: page.map((match) => entryHit(match, ask.words, viewer, size)), speakers };
}

function entryHit({ entry, text }: EntryMatch, words: readonly string[], viewer: SearchViewer, size = TEXT): EntryHit {
  // What is found is the same for every reader; an Agent gets an answer in its own words.
  const shown = viewer !== 'user' && entry.kind === 'user.answer' ? answerText(entry.content, AGENT_LABELS) : text;
  return { entry, inSession: saidInSession(entry) || toldInSession(entry), ...stretch(shown, words, size) };
}

/**
 * The user's search: the Thread, and with words also what the Workers wrote in their sessions, in the scope `all`.
 * That is counted whichever scope is asked for. Without words it is left out, as it would bury the Thread.
 *
 * The pages after the first are of the Thread as the first found it, and their cursors say up to which entry
 * (`E:12@40`): a reply that comes between two pages would take the passages of its turn along, past what is
 * listed. Throws as searchThread does.
 */
export async function searchHistory(
  db: Tx,
  sessions: Pick<SessionsApi, 'said'> | undefined,
  search: { coordinatorId: string; input: SearchInput; start?: SearchStart },
  slices = searchSlices(),
): Promise<SearchResult> {
  const { coordinatorId, input, start } = search;
  const { words, limit, after } = asked(input);
  const beforeSeq = lastEntrySeq(db, coordinatorId) + 1;
  const found = await threadMatches(db, coordinatorId, words, { viewer: 'user', beforeSeq }, start, slices);
  const passages =
    sessions && words.length ? await passagesWith(db, sessions, coordinatorId, words, beforeSeq, slices) : [];
  const ends = passages.flatMap(({ end }) => end ?? []);
  const last = after?.last ?? Math.max(0, ...[...found.slice(0, 1), ...ends].map(({ seq }) => seq));

  const known = ({ seq }: { seq: number }) => seq <= last;
  const entries = found.filter(known);
  // Where a passage stands by its time: under the first of these later than it. The first, as the clock may have
  // gone back in a Thread, whose own order is by `seq`.
  const stand = [...entries.map(({ entry }) => entry), ...ends.filter(known)].sort((a, b) => a.seq - b.seq);
  const under = (at: string) => stand.find((entry) => entry.at > at)?.seq ?? null;

  // A reply that says the same has the words too, so it is among the entries found.
  const replies = new Map(entries.map(({ seq, entry, text }) => [entry.kind === 'worker.turn_end' ? seq : null, text]));
  const said = passages.flatMap(({ said, text, end: ended }): SaidMatch[] => {
    const end = ended && known(ended) ? ended : undefined;
    if (end && replies.get(end.seq) === text) return [];
    const inSession = end !== undefined && toldInSession(end);
    return [{ seq: end?.seq ?? under(said.at), scope: 'all', text, said, reply: end?.seq ?? null, inSession }];
  });

  const matches = said.length ? [...entries, ...said].sort(newestFirst) : entries;
  const from = after?.said && after.seq === null ? { ...after, seq: under(after.said.at) } : after;
  const { page, before, totals } = pageOf<EntryMatch | SaidMatch>(matches, input.scope, { limit, after: from });
  const hits = page.map((match): SearchHit => {
    if ('entry' in match) return entryHit(match, words, 'user');
    const { said, reply, inSession, text } = match;
    return { said, seq: reply, inSession, ...stretch(text, words, TEXT) };
  });
  return { hits, totals, before: before && `${before}@${last}` };
}

/** The passages with the words in the sessions of the Coordinator's Workers, each with the reply that ended its turn. */
async function passagesWith(
  db: Tx,
  sessions: Pick<SessionsApi, 'said'>,
  coordinatorId: string,
  words: readonly string[],
  beforeSeq: number,
  slices: Slices,
) {
  const { name, n, sessionId } = crdWorkerSessions;
  const registered = db
    .select({ name, n, sessionId })
    .from(crdWorkerSessions)
    .where(eq(crdWorkerSessions.coordinatorId, coordinatorId))
    .all();
  const bySession = new Map(registered.map((session) => [session.sessionId, session]));
  const passages: SaidText[] = [];
  for (const id of bySession.keys()) {
    for (const passage of sessions.said([id], words)) passages.push(passage);
    await slices.checkpoint();
  }
  if (!passages.length) return [];
  const ends = new Map<string, ReturnType<typeof turnEnds>[number]>();
  for (let upper = beforeSeq; upper > 1; upper -= slices.size) {
    for (const end of turnEnds(db, coordinatorId, Math.max(1, upper - slices.size), upper))
      ends.set(`${end.turn} ${end.sessionId}`, end);
    await slices.checkpoint();
  }
  return passages.map(({ sessionId, id: item, turn, at, text }) => {
    const { name: worker, n } = bySession.get(sessionId)!;
    return { said: { worker, n, sessionId, item, turn, at }, text, end: ends.get(`${turn} ${sessionId}`) };
  });
}

/** The replies that ended the turns of the sessions these passages are from. */
function turnEnds(db: Tx, coordinatorId: string, first: number, beforeSeq: number) {
  const { seq, at, kind, expects, sessionId, turn } = crdEntries;
  return db
    .select({ seq, at, kind, expects, sessionId, turn })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        eq(crdEntries.kind, 'worker.turn_end'),
        gte(seq, first),
        lt(seq, beforeSeq),
      ),
    )
    .all();
}
