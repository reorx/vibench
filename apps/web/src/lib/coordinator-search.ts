import type {
  CoordinatorOverviewCard,
  CoordinatorSearchHit,
  CoordinatorSearchInput,
  CoordinatorSearchResponse,
  CoordinatorSearchScope,
} from './api/types.ts';
import { mineNote, myMessages } from './coordinator-my-messages.ts';
import { handledWords, shelfWords } from './coordinator-flags.ts';
import { verdictWords } from './coordinator-reviews.ts';
import { answerRange } from './coordinator-question.ts';
import { isCancelled, TAGGED_CALLS, type ThreadEntry, type ThreadItem } from './coordinator-thread.ts';
import { firstMessage } from './deck-work.ts';
import { isBlank } from './forms.ts';
import { operations } from './page-operations.ts';

// 「搜索消息」 (kb/docs/coordinator/ui/02-work.md「搜索消息」): how a result reads, where going to it lands, what of
// an entry can be searched, and one search as the user types it. The Server finds (POST …/search): what it can
// find in an entry is written twice, there and in `entryWords`, held together by coordinator-fake-contract.test.ts.

export const SEARCH_SCOPES: { key: CoordinatorSearchScope; name: string; hint: string }[] = [
  { key: 'mine', name: '我的消息', hint: '搜索你发过的消息和回答' },
  { key: 'received', name: '发给我的', hint: '搜索 Coordinator 的回复、Worker 的交回' },
  { key: 'all', name: '全部消息', hint: '搜索整个历史：消息、提问、Task、Decision…' },
];

export const scopeName = (scope: CoordinatorSearchScope) => SEARCH_SCOPES.find(({ key }) => key === scope)!.name;

/** What the Server takes at most (CoordinatorSearchInput). */
export const QUERY_MAX = 256;

// ---- the words ----

const TERMS_MAX = 8;

/** Only ASCII letters, as the Server's: the same length, so that places in it are places in the text. */
const lower = (text: string) => text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

/** The words of a query, all of which a message must have. */
export function searchTerms(query: string): string[] {
  const words = lower(query.toWellFormed()).split(/\s+/).filter(Boolean);
  return [...new Set(words)].slice(0, TERMS_MAX);
}

/** Every place of the query's words in order; of those over one another the first, and the longest from there. */
export function wordRanges(text: string, query: string): [number, number][] {
  const within = lower(text);
  const all: [number, number][] = [];
  for (const word of searchTerms(query))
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

const MARKS = /\*\*|`|^[ \t]*(?:#{1,6}|[-*])[ \t]+/gm;
const TABLE_ROW = /^[ \t]*\|.*$/gm;
const TABLE_RULE = /^[ \t|:-]+$/;

/**
 * A stretch of a message on one line without its Markdown marks, the places of the words moved along. A mark that
 * is itself looked for stays.
 */
export function plainHit(text: string, hits: readonly [number, number][]): { text: string; hits: [number, number][] } {
  // For each character: kept, left out, or a space in its place.
  const as: ('drop' | 'space' | undefined)[] = [];
  const fill = (from: number, to: number, value: (typeof as)[number]) => {
    for (let at = from; at < to; at++) as[at] = value;
  };
  for (const { index, 0: mark } of text.matchAll(MARKS)) fill(index, index + mark.length, 'drop');
  for (const { index, 0: row } of text.matchAll(TABLE_ROW)) {
    if (TABLE_RULE.test(row)) fill(index, index + row.length, 'space');
    else for (const pipe of row.matchAll(/\|/g)) as[index + pipe.index] = 'space';
  }
  for (const { index } of text.matchAll(/[\r\n]/g)) as[index] = 'space';
  for (const [from, to] of hits) fill(from, to, undefined);
  let out = '';
  let space = false;
  const moved = new Map<number, number>();
  for (let at = 0; at < text.length; at++) {
    if (as[at] === 'space') space = true;
    if (as[at]) continue;
    const char = text[at]!;
    if (/\s/.test(char) && (space || out === '')) continue;
    if (space && out !== '' && !out.endsWith(' ')) out += ' ';
    space = false;
    moved.set(at, out.length);
    out += char;
  }
  return {
    text: out.trimEnd(),
    hits: hits.map(([from, to]) => [moved.get(from)!, moved.get(from)! + to - from]),
  };
}

// ---- what of an entry can be searched ----

interface Call {
  result?: string;
  args: Record<string, unknown>;
  overview?: CoordinatorOverviewCard;
}
type Words = (call: Call) => unknown[];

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

interface Asked {
  question: string;
  impact: string;
  recommend: string;
  options: { name: string; description?: string }[];
}
const askedWords: Words = (call) =>
  ((call.args.questions ?? []) as Asked[]).flatMap(({ question, impact, recommend, options }) => [
    question,
    impact,
    recommend,
    ...options.flatMap(({ name, description }) => [name, description]),
  ]);

const recapWords: Words = ({ args }) => {
  const parts = args as Record<string, { text: string }[] | undefined>;
  const outcome = args.outcome as { text: string } | undefined;
  const items = [parts.waiting, parts.findings, parts.done, parts.decided, parts.running].flat();
  return [args.headline, outcome?.text, ...items.map((item) => item?.text)];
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

/** The calls whose arguments are words somebody wrote, and which of them: the Server's SEARCHED_CALLS. */
const CALL_WORDS: Record<'router' | 'worker', Record<string, Words>> = {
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

export const SEARCHED_TOOLS = {
  router: Object.keys(CALL_WORDS.router),
  worker: Object.keys(CALL_WORDS.worker),
};

const written = (text: string) => (isBlank(text) ? null : text);

/** What of an entry can be searched, as written; null: nothing. The user's words are there even when blank. */
export function entryWords(entry: ThreadEntry): string | null {
  switch (entry.kind) {
    case 'user.message':
      return isCancelled(entry) ? null : (firstMessage(entry)?.text ?? entry.content.text);
    case 'user.answer':
      return myMessages([entry])[0]!.text;
    case 'router.turn_end':
    case 'worker.turn_end':
      return written(entry.content.reply);
    case 'worker.message':
      return written(entry.content.text);
    case 'router.call':
    case 'worker.call': {
      const tools = CALL_WORDS[entry.kind === 'router.call' ? 'router' : 'worker'];
      const { tool } = entry.content;
      if (entry.rejected || ('builtin' in entry.content && entry.content.builtin) || !Object.hasOwn(tools, tool))
        return null;
      const parts = tools[tool]!(entry.content as unknown as Call);
      return written(parts.filter((part) => typeof part === 'string' && !isBlank(part)).join('\n'));
    }
    default:
      return null;
  }
}

// ---- how a result reads ----

/** 「T54–T56」 when they run on, else 「T5、T7」; of the links those that begin with `letter`. */
function idRange(links: readonly string[], letter: string): string {
  const ids = links.filter((link) => link.startsWith(letter) && /^.\d+(-\d+)?$/.test(link));
  const number = (id: string) => Number(id.slice(1));
  const runsOn = ids.every((id, index) => number(id) === number(ids[0]!) + index);
  return ids.length > 1 && runsOn ? `${ids[0]}–${ids.at(-1)}` : ids.join('、');
}

const CALL_LINES: Record<string, (links: readonly string[]) => string> = {
  message_worker: (links) => `发给 ${links[0] ?? ''}`,
  open_worker: (links) => `建了 Worker ${links[0] ?? ''}`,
  ask_user: (links) => `提问 ${answerRange(links)}`,
  cancel_question: (links) => `取消了提问 ${answerRange(links)}`,
  request_review: (links) => `请你审阅 ${idRange(links, 'A')}`,
  withdraw_review: (links) => `撤回了审阅 ${idRange(links, 'A')}`,
  create_task: (links) => `建了 Task ${idRange(links, 'T')}`,
  set_task_status: (links) => `更新了 Task ${idRange(links, 'T')}`,
  drop_task: (links) => `不做 Task ${idRange(links, 'T')}`,
  record_decision: (links) => `记了 Decision ${idRange(links, 'D')}`,
  open_flag: (links) => `提了 Flag ${idRange(links, 'F')}`,
  update_flag: (links) => `更新了 Flag ${idRange(links, 'F')}`,
  write_status: () => '更新了 Status',
  set_reminder: () => '设了提醒',
  mute_check: (links) => `静音了 ${links[0] ?? ''} 的检查`,
  comment_issue: (links) => `评论了 Issue ${idRange(links, '#')}`,
  create_issue: (links) => `建了 Issue ${idRange(links, '#')}`,
  write_recap: () => '写了 Recap',
  write_overview: () => '写了 Overview',
  broadcast_models: () => '广播模型',
  propose_questions: (links) => `提了问题 ${answerRange(links)}`,
  submit_artifact: (links) => `提交了 Artifact ${idRange(links, 'A')}`,
};

const called = (name: string) => (name === 'router' ? 'Coordinator' : name === 'user' ? '你' : name);

/** The Worker the user's words went straight to, from the Router's input. */
const sentTo = (hit: CoordinatorSearchHit) =>
  hit.kind === 'user.message' && !hit.viaSession && !hit.btw && hit.to !== null && hit.to !== 'router' ? hit.to : null;

/** The first line of a result: who, and what it is. */
export function hitLine(hit: CoordinatorSearchHit): { who: string; what: string } {
  return { who: called(hit.from), what: whatItIs(hit).trimEnd() };
}

function whatItIs(hit: CoordinatorSearchHit): string {
  switch (hit.kind) {
    case 'user.message':
      if (hit.btw) return '顺便问';
      if (hit.viaSession) return `在 ${hit.to} 的会话里说`;
      return sentTo(hit) ? `直接发给 ${hit.to}` : '';
    case 'user.answer':
      return `回答 ${answerRange(hit.links)}`;
    case 'router.turn_end':
      return '回复';
    case 'worker.turn_end':
      if (hit.btw) return '回答你顺便问的';
      return hit.viaSession ? '在会话里回复你' : `交回 ${idRange(hit.links, 'T')}`;
    case 'worker.message':
      return `发给 ${called(hit.to ?? 'router')}`;
    case 'session.text':
      return '在自己的会话里写的';
    default:
      return CALL_LINES[hit.tool ?? '']?.(hit.links) ?? '操作';
  }
}

/**
 * What the user's words point at, as far as a result tells: its links name the message replied to and the versions
 * it says something of, not who said it or how many comments; `review` those it gave LGTM or shelved, `handled` the
 * Flag it reports.
 */
export function pointedAt(hit: CoordinatorSearchHit): { reply: string | null; reviewed: string | null } {
  const links = hit.kind === 'user.message' ? hit.links : [];
  const review = hit.review ?? [];
  const dealt = new Set(review.map(({ artifact }) => artifact));
  const commented = links.filter((link) => /^A\d+-\d+$/.test(link) && !dealt.has(link));
  const words = [
    ...(hit.shelved ? [shelfWords(hit.shelved)] : []),
    ...(hit.handled ? [handledWords(hit.handled)] : []),
    ...review.map(verdictWords),
    ...(commented.length > 0 ? [`给 ${commented.join('、')} 提了意见`] : []),
  ];
  return {
    reply: links.some((link) => /^E:\d+$/.test(link)) ? '回复一条消息' : null,
    reviewed: words.join('，') || null,
  };
}

/** What stands for the words of a result that has none; null for one that has. */
export function wordless(hit: CoordinatorSearchHit): string | null {
  if (hit.text !== '') return null;
  if (hit.files > 0) return '（只有附件）';
  return `（${pointedAt(hit).reviewed ?? '从 Issue 开始，没有另外写字'}）`;
}

/**
 * The small words under a result: in 「我的消息」 nothing else says what it answered, whom it went to, how often.
 * What a Worker wrote in its session is not in the Thread: where going to it leads instead.
 */
export function hitNote(hit: CoordinatorSearchHit, scope: CoordinatorSearchScope): string {
  if (hit.kind === 'session.text') {
    if (hit.seq === null) return '这一回合没有交回，点了打开它的会话';
    return hit.viaSession ? '点了跳到你和它直接谈的地方' : '点了跳到这一回合的交回';
  }
  const { reply, reviewed } = pointedAt(hit);
  // Where nothing was written it stands for the words already.
  const pointed = { reply, reviewed: hit.text === '' && hit.files === 0 ? null : reviewed };
  if (scope !== 'mine') return mineNote({ range: null, files: hit.files, to: null, ...pointed });
  const range = hit.kind === 'user.answer' ? answerRange(hit.links) || null : null;
  const note = mineNote({ btw: hit.btw, range, files: hit.files, to: sentTo(hit), ...pointed });
  return [note, manyPlaces(hit)].filter(Boolean).join(' · ');
}

/** 「3 处」, once there is more than the one shown. */
export const manyPlaces = (hit: CoordinatorSearchHit) => (hit.hitCount > 1 ? `${hit.hitCount} 处` : '');

// ---- where going to a result lands ----

/** Calls the Thread draws as a card, or under the reply of their turn. */
const DRAWN_CALLS = new Set([
  'ask_user',
  'request_review',
  'write_recap',
  'write_overview',
  'broadcast_models',
  'submit_artifact',
]);

/** The Thread shows its words where it lands; else one line of them, and the words are shown under it. */
export function foundWhole(hit: CoordinatorSearchHit): boolean {
  if (hit.btw) return true;
  if (hit.viaSession) return false;
  if (hit.kind === 'router.call' || hit.kind === 'worker.call') return DRAWN_CALLS.has(hit.tool ?? '');
  return hit.kind !== 'worker.turn_end' && hit.kind !== 'session.text';
}

export type FoundLanding =
  /** The entry to go to, read or not. */
  | { entry: number }
  /** Where it lands is not known yet: read the stretch around this entry first. */
  | { read: number }
  /** Nothing in the Thread stands for it: the Worker's session, by its number. */
  | { worker: string; session?: number };

/** How far past such a call the reply of its turn is looked for (live: 151 at most, 2026-12-22). */
const TURN_END_WITHIN = 200;

/**
 * Where a result is gone to. Most are entries with a place of their own. What was said in a Worker's session has
 * the row of that talk, read already or not at all; an Artifact submitted and Questions proposed have the reply of
 * their turn, whose tags they are. What a Worker wrote in its session comes with the reply of its turn; without one
 * it is only in that session.
 */
export function foundLanding(
  hit: CoordinatorSearchHit,
  thread: {
    entries: readonly ThreadEntry[];
    items: readonly ThreadItem[];
    /** Seqs after which a stretch is not read. */
    gaps: readonly number[];
    hasNewer: boolean;
  },
): FoundLanding {
  const seq = hit.seq;
  if (seq === null) return foundSession(hit, undefined);
  if (hit.btw) return foundAside(hit, seq, thread);
  const tagged = hit.kind === 'worker.call' && TAGGED_CALLS.has(hit.tool ?? '');
  if (!hit.viaSession && !tagged) return { entry: seq };
  const entry = thread.entries.find((each) => each.seq === seq);
  if (!entry) return { read: seq };
  if (tagged) {
    const end = thread.entries.find(
      (each) =>
        each.kind === 'worker.turn_end' &&
        each.seq > seq &&
        each.turn === entry.turn &&
        each.session?.id === entry.session?.id,
    );
    if (end) return { entry: end.seq };
    const gap = thread.gaps.filter((after) => after >= seq).sort((a, b) => a - b)[0];
    const until = gap ?? Math.max(...thread.entries.map((each) => each.seq));
    if ((gap !== undefined || thread.hasNewer) && until - seq < TURN_END_WITHIN) return { read: until + 1 };
    return foundSession(hit, entry);
  }
  const session = foundSession(hit, entry);
  const talk = thread.items
    .filter((item) => item.kind === 'talk' && item.worker === session.worker && item.entry.seq <= seq)
    .map((item) => (item as Extract<ThreadItem, { kind: 'talk' }>).entry.seq)
    .sort((a, b) => b - a)[0];
  // Past a stretch not read, that talk need not be the one it was said in.
  if (talk !== undefined && !thread.gaps.some((after) => after >= talk && after < seq)) return { entry: talk };
  return session;
}

/** The card a side question and its answer are drawn in; the session of its Worker while there is none. */
function foundAside(
  hit: CoordinatorSearchHit,
  seq: number,
  { entries, items }: { entries: readonly ThreadEntry[]; items: readonly ThreadItem[] },
): FoundLanding {
  const entry = entries.find((each) => each.seq === seq);
  if (!entry) return { read: seq };
  const card = items.find(
    (item) => item.kind === 'aside' && (item.entry.seq === seq || item.asked.some((each) => each.seq === seq)),
  );
  return card ? { entry: seq } : foundSession(hit, entry);
}

/** The Worker's session a result was said in, by the entry it is. */
export function foundSession(
  hit: CoordinatorSearchHit,
  entry: ThreadEntry | undefined,
): { worker: string; session?: number } {
  const toWorker = hit.kind === 'user.message';
  const session = hit.session?.n ?? (toWorker ? entry?.inputSession : entry?.session)?.n;
  return { worker: toWorker ? hit.to! : hit.from, ...(session !== undefined && { session }) };
}

// ---- one search ----

/** The results of one query in one scope, as many pages as were read. */
interface Results {
  scope: CoordinatorSearchScope;
  query: string;
  hits: CoordinatorSearchHit[];
  totals: CoordinatorSearchResponse['totals'];
  before: string | null;
  pages: number;
}

export interface SearchView {
  scope: CoordinatorSearchScope;
  /** What is in the box, as typed. */
  text: string;
  /** The last results in, of the scope and words they were asked for. They stay while others are awaited. */
  shown: Results | null;
  /** The result Enter goes to, by key. */
  picked: string | null;
  /** The user went to a result: the search stays once the list closes, until `over`. */
  held: boolean;
  /** That result. */
  gone: string | null;
  /** Asked and not answered yet, and for long enough to say so. */
  waiting: boolean;
  slow: boolean;
  /** An older page is being read. */
  reading: boolean;
  failed: string | null;
  /** The older page could not be read. */
  moreFailed: string | null;
}

const FRESH: SearchView = {
  scope: 'mine',
  text: '',
  shown: null,
  picked: null,
  held: false,
  gone: null,
  waiting: false,
  slow: false,
  reading: false,
  failed: null,
  moreFailed: null,
};

/** A page read after the ones there: what came again (something new pushed the pages along) is not listed twice. */
function joined(results: Results, page: CoordinatorSearchResponse): Results {
  const have = new Set(results.hits.map((hit) => hit.key));
  return {
    ...results,
    hits: [...results.hits, ...page.hits.filter((hit) => !have.has(hit.key))],
    before: page.before,
    pages: results.pages + 1,
  };
}

export type AskSearch = (input: CoordinatorSearchInput, signal: AbortSignal) => Promise<CoordinatorSearchResponse>;

/**
 * One search as the user types it, held by the Thread's column: it outlives the list that shows it, not the page.
 * Asked again on every change; only the last asked is shown, the ones before it aborted.
 */
export class MessageSearch {
  view: SearchView = FRESH;
  private readonly listeners = new Set<() => void>();
  private composing = false;
  private call = new AbortController();
  private typed: ReturnType<typeof setTimeout> | undefined;
  private typedAt?: number;
  private slow: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly ask: AskSearch,
    /** Why a search failed, for the user. */
    private readonly explain: (error: unknown) => string,
    /** Milliseconds: from the last key to the search, and until a search still out is said to be. */
    private readonly delays = { typed: 200, slow: 300 },
  ) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(change: Partial<SearchView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }

  /** Nothing asked before this counts any more. */
  private drop(): void {
    clearTimeout(this.typed);
    clearTimeout(this.slow);
    this.call.abort();
  }

  /** The list is there: asked anew, what was read before again as far as it was. */
  open(): void {
    void this.send(this.view.shown?.pages);
  }

  /** The list is gone. With no result gone to, the search is over. */
  close(): void {
    operations.cancel('search');
    this.typedAt = undefined;
    this.drop();
    this.composing = false;
    if (this.view.held) this.set({ waiting: false, slow: false, reading: false });
    else this.over();
  }

  over(): void {
    this.drop();
    this.set(FRESH);
  }

  type(text: string): void {
    this.set({ text });
    if (!this.composing) this.soon();
  }

  /** An input method began picking characters, or is done. */
  compose(composing: boolean): void {
    this.composing = composing;
    if (composing) clearTimeout(this.typed);
    else this.soon();
  }

  setScope(scope: CoordinatorSearchScope): void {
    if (scope === this.view.scope) return;
    this.set({ scope });
    void this.send();
  }

  clear(): void {
    this.set({ text: '' });
    void this.send();
  }

  retry(): void {
    void this.send();
  }

  pick(key: string): void {
    if (key !== this.view.picked) this.set({ picked: key });
  }

  /** The result `by` further down the list. */
  step(by: number): void {
    const hits = this.view.shown?.hits ?? [];
    const at = hits.findIndex((hit) => hit.key === this.view.picked);
    const next = hits[Math.max(0, Math.min(hits.length - 1, at + by))];
    if (next) this.pick(next.key);
  }

  /** The result to go to: only of the words now in the box, which are searched first. */
  enter(): CoordinatorSearchHit | null {
    const { shown, text, waiting, picked } = this.view;
    if (waiting) return null;
    if (shown && shown.query === text) return shown.hits.find((hit) => hit.key === picked) ?? null;
    void this.send();
    return null;
  }

  /** The user goes to this one of the results shown: they and what they were asked for are kept. */
  go(hit: CoordinatorSearchHit): void {
    const { shown } = this.view;
    if (!shown) return;
    this.drop();
    this.set({ scope: shown.scope, text: shown.query, picked: hit.key, gone: hit.key, held: true, waiting: false });
  }

  more(): void {
    const { shown, waiting, reading } = this.view;
    if (!shown?.before || waiting || reading) return;
    void this.sendMore(shown, shown.before);
  }

  private soon(): void {
    this.typedAt = performance.now();
    clearTimeout(this.typed);
    this.typed = setTimeout(() => void this.send(), this.delays.typed);
  }

  private async send(pages = 1): Promise<void> {
    this.drop();
    operations.begin('search', '', this.typedAt);
    this.typedAt = undefined;
    const call = (this.call = new AbortController());
    const { scope, text: query } = this.view;
    this.set({ waiting: true, slow: false, reading: false, failed: null, moreFailed: null });
    this.slow = setTimeout(() => this.set({ slow: true }), this.delays.slow);
    const answer = await this.read({ scope, query }, pages, call.signal).then(
      (shown) => ({ shown, failed: null }),
      (error: unknown) => ({ shown: null, failed: this.explain(error) }),
    );
    if (call !== this.call || call.signal.aborted) return;
    clearTimeout(this.slow);
    const picked = [this.view.picked, answer.shown?.hits[0]?.key].find((key) =>
      answer.shown?.hits.some((hit) => hit.key === key),
    );
    this.set({ ...answer, picked: picked ?? null, waiting: false, slow: false });
  }

  private async read(
    input: { scope: CoordinatorSearchScope; query: string },
    pages: number,
    signal: AbortSignal,
  ): Promise<Results> {
    let results: Results = { ...input, ...(await this.ask({ ...input }, signal)), pages: 1 };
    while (results.pages < pages && results.before)
      results = joined(results, await this.ask({ ...input, before: results.before }, signal));
    return results;
  }

  private async sendMore(shown: Results, before: string): Promise<void> {
    const { call } = this;
    this.set({ reading: true, moreFailed: null });
    const change = await this.ask({ scope: shown.scope, query: shown.query, before }, call.signal).then(
      (page) => ({ shown: joined(shown, page) }),
      (error: unknown) => ({ moreFailed: this.explain(error) }),
    );
    if (call === this.call && !call.signal.aborted) this.set({ ...change, reading: false });
  }
}
