import { replaceEqualDeep } from '@tanstack/react-query';

// The Thread of a Coordinator's work page as it is read page by page, and what of it the page has
// checked against the server (kb/plans/coordinator/first-ui.md「粗刷新、分页和连接代次」3–4). Pure and
// immutable: whoever reads the pages hands each read in and gets a new cache back; the page draws
// `threadEntries` and `threadBlocks` through `threadView` as it does now.
//
// - Entries are kept by `seq`, block summaries by `n`, each with the generation and `rev` of the read
//   that brought it: a later copy wins within a generation, any copy of the current generation beats
//   one of an older generation, a read of an older generation changes nothing.
// - What is loaded are segments of `seq`, kept apart where nothing was read between them; at most one
//   reaches the end of the Thread (`tail`).
// - `verified` (S) is the watermark the client has checked: every loaded entry up to it is as the
//   server has it. A round fixes R, T and L from one detail; a read counts toward it only when it is
//   of the same generation, at `rev ≥ R` and `stableSeq ≥ T`. Only when every range the round needs
//   is covered does S move, and only to T. A higher `stableSeq` seen on the way is the next round's
//   target, never this one's.
// - What a round needs is fixed when it starts (past S in each segment, the tail on to L) and only
//   grows until reclamation: a range read during it within L joins it, a new tail elsewhere takes none of it back. A
//   round started with nothing loaded (the detail came back before the first latest page) asks for
//   the latest page first and cannot end before one lands.
// - An entry's placement comes from its newest copy, its content from the newest full copy read, in
//   whatever order they arrive: a late older full text fills a newer cut-short preview.
//
// The shapes of entries and blocks are left to the caller: the work page's entries today, the read
// model's once @vibench/http has it. Only `seq`, block `n` and an optional `truncated` are read here.

export type SeqRange = readonly [from: number, to: number];

export interface ThreadEntryLike {
  seq: number;
  content: unknown;
  /** A preview cut short: its full content, once read, is kept. */
  truncated?: boolean;
}

export interface ThreadBlockLike {
  n: number;
}

/** One page read from the server, as far as the cache needs it. */
export interface ThreadRead<E extends ThreadEntryLike, B extends ThreadBlockLike> {
  /** The connection generation the request went out in. */
  gen: number;
  rev: number;
  /** null on an empty Thread. */
  stableSeq: number | null;
  lastSeq: number | null;
  entries: readonly E[];
  /** Summaries of the blocks the entries are placed in. */
  blocks: readonly B[];
  /** The `seq` range the read holds in full: from the cursor to the page's last entry, or to `lastSeq` at the end. */
  covers: SeqRange;
  /** The read reaches the end of the Thread. */
  tail: boolean;
}

/** The watermarks of one detail read: they fix a round. */
export interface ThreadMarks {
  gen: number;
  rev: number;
  stableSeq: number | null;
  lastSeq: number | null;
}

export interface Segment {
  from: number;
  to: number;
  tail: boolean;
}

interface Kept<T> {
  value: T;
  gen: number;
  rev: number;
}

/** Which read an entry's full content came from, when it has it: content and placement are kept apart. */
interface KeptEntry<E> extends Kept<E> {
  full: { gen: number; rev: number } | null;
}

interface ThreadRound {
  rev: number;
  /** T: where `verified` goes when the round is complete. */
  target: number;
  /** L: how far the tail segment must be read in this round. */
  last: number;
  /**
   * What the round owes, fixed when it starts (past S in each segment, the tail to L) and only growing:
   * a range read later within L joins it, a later tail elsewhere does not take any of it back.
   */
  owed: readonly SeqRange[];
  /** Nothing was loaded when the round started: the latest page has to land before the round can end. */
  awaitingLatest: boolean;
  /** What qualifying reads of this round covered. */
  covered: readonly SeqRange[];
  /** Entries of qualifying reads since the round started or resumed: nextRead stops at the budget. */
  spent: number;
  budget: number;
}

export interface ThreadCache<E extends ThreadEntryLike, B extends ThreadBlockLike> {
  gen: number;
  entries: ReadonlyMap<number, KeptEntry<E>>;
  blocks: ReadonlyMap<number, Kept<B>>;
  segments: readonly Segment[];
  /** S. */
  verified: number;
  /** The highest `lastSeq` any read reported. */
  lastSeq: number;
  round: ThreadRound | null;
  /** A `stableSeq` above the current round's target, for the next round. */
  nextTarget: number | null;
  /** Ranges at or below S that a stale read brought new entries into: read again before trusting them. */
  doubt: readonly SeqRange[];
}

export function emptyThreadCache<E extends ThreadEntryLike, B extends ThreadBlockLike>(): ThreadCache<E, B> {
  return {
    gen: 0,
    entries: new Map(),
    blocks: new Map(),
    segments: [],
    verified: 0,
    lastSeq: 0,
    round: null,
    nextTarget: null,
    doubt: [],
  };
}

/** A new connection (`ready`): reads in flight and the round are dropped; what is loaded and S stay. */
export function newGeneration<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
): ThreadCache<E, B> {
  return { ...cache, gen: cache.gen + 1, round: null };
}

/** Starts a round from one detail read. A detail of another generation changes nothing. */
export function startRound<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
  marks: ThreadMarks,
  budget = 1000,
): ThreadCache<E, B> {
  if (marks.gen !== cache.gen) return cache;
  const target = marks.stableSeq ?? 0;
  const last = marks.lastSeq ?? 0;
  let owed: SeqRange[] = [];
  for (const segment of cache.segments)
    owed = owe(owed, cache.verified, last, [segment.from, segment.to], segment.tail);
  const next = settle({
    ...cache,
    lastSeq: Math.max(cache.lastSeq, last),
    nextTarget: cache.nextTarget !== null && cache.nextTarget > target ? cache.nextTarget : null,
    round: {
      rev: marks.rev,
      target,
      last,
      owed,
      awaitingLatest: cache.segments.length === 0,
      covered: [],
      spent: 0,
      budget,
    },
  });
  // Only these fields can change when an empty round settles immediately.
  if (
    !cache.round &&
    !next.round &&
    !cache.doubt.length &&
    next.verified === cache.verified &&
    next.lastSeq === cache.lastSeq &&
    next.nextTarget === cache.nextTarget
  )
    return cache;
  return next;
}

/** The budget ran out and a later schedule goes on: what this round covered stays. */
export function resumeRound<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
): ThreadCache<E, B> {
  return cache.round ? { ...cache, round: { ...cache.round, spent: 0 } } : cache;
}

/** Takes in one read. A read of another generation changes nothing. */
export function applyRead<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
  read: ThreadRead<E, B>,
): ThreadCache<E, B> {
  if (read.gen !== cache.gen) return cache;
  const stable = read.stableSeq ?? 0;
  const entries = new Map(cache.entries);
  const fresh: number[] = [];
  for (const entry of read.entries) {
    const kept = entries.get(entry.seq);
    if (!kept) fresh.push(entry.seq);
    entries.set(entry.seq, mergeEntry(kept, entry, read));
  }
  const blocks = new Map(cache.blocks);
  for (const block of read.blocks) {
    const kept = blocks.get(block.n);
    if (!kept || wins(kept, read)) blocks.set(block.n, { value: block, gen: read.gen, rev: read.rev });
  }

  // A read older than what was checked brings entries the check never saw: those ranges are in doubt.
  const doubted = stable < cache.verified ? fresh.filter((seq) => seq <= cache.verified) : [];
  const doubt = doubted.length > 0 ? addRange(cache.doubt, [Math.min(...doubted), Math.max(...doubted)]) : cache.doubt;

  const round = cache.round;
  // Any qualifying read counts, the ones the user paged to as well; the budget only limits what nextRead asks for.
  const counts = round !== null && read.rev >= round.rev && stable >= round.target;
  const goal = round?.target ?? cache.verified;
  const segments = addSegment(cache.segments, read.covers, read.tail);
  return settle({
    ...cache,
    entries,
    blocks,
    segments,
    lastSeq: Math.max(cache.lastSeq, read.lastSeq ?? 0),
    nextTarget: stable > goal ? Math.max(cache.nextTarget ?? 0, stable) : cache.nextTarget,
    doubt,
    round: round && {
      ...round,
      // What this read loaded within L is the round's to check too, whether this read counts or not.
      owed: owe(round.owed, cache.verified, round.last, read.covers, read.tail),
      awaitingLatest: round.awaitingLatest && !segments.some((segment) => segment.tail),
      covered: counts ? addRange(round.covered, read.covers) : round.covered,
      spent: counts ? round.spent + read.entries.length : round.spent,
    },
  });
}

/**
 * Takes in one entry read or answered on its own: a send's receipt, a long entry read in full. It says
 * nothing of what is around it, so no range counts as loaded or checked; the next round reads that.
 */
export function applyEntry<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
  read: { gen: number; rev: number; entry: E; blocks: readonly B[] },
): ThreadCache<E, B> {
  if (read.gen !== cache.gen) return cache;
  const entries = new Map(cache.entries);
  entries.set(read.entry.seq, mergeEntry(entries.get(read.entry.seq), read.entry, read));
  const blocks = new Map(cache.blocks);
  for (const block of read.blocks) {
    const kept = blocks.get(block.n);
    if (!kept || wins(kept, read)) blocks.set(block.n, { value: block, gen: read.gen, rev: read.rev });
  }
  return { ...cache, entries, blocks, lastSeq: Math.max(cache.lastSeq, read.entry.seq) };
}

/**
 * What to read next for the open round: the latest page while the round waits for it, else a range
 * as an exclusive `after` cursor; null when there is none or the budget is spent. With `viewport`,
 * the seq the reader has in view, what is still owed from there on comes first.
 */
export type ThreadNextRead = { latest: true } | { after: number; through: number };

export function nextRead<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
  viewport = 0,
): ThreadNextRead | null {
  const round = cache.round;
  if (!round || round.spent >= round.budget) return null;
  if (round.awaitingLatest) return { latest: true };
  const gaps = missing(needed(cache, round), round.covered);
  const seen = gaps.find(([, to]) => to >= viewport);
  const gap = seen ?? gaps[0];
  return gap ? { after: Math.max(gap[0], seen ? viewport : 0) - 1, through: gap[1] } : null;
}

/**
 * What of the cache the page draws: the entries and block summaries at hand in order, what is loaded, and how far
 * the Thread goes. Every read changes the cache (each entry keeps the revision it was read at, a round its
 * progress) while this mostly stays as it was: the page subscribes to this alone, shared with the last one where
 * it is equal (React Query's `select`), and is not drawn again for a read that brought nothing new.
 */
export interface ThreadShown<E, B> {
  entries: E[];
  blocks: B[];
  segments: readonly Segment[];
  lastSeq: number;
}

export function threadShown<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
): ThreadShown<E, B> {
  return { entries: threadEntries(cache), blocks: threadBlocks(cache), segments: cache.segments, lastSeq: cache.lastSeq };
}

/** Only history is loaded and the Thread has gone on past it: the page offers to read the latest. */
export function hasNewer(cache: Pick<ThreadShown<unknown, unknown>, 'segments' | 'lastSeq'>): boolean {
  if (cache.segments.some((segment) => segment.tail)) return false;
  return cache.lastSeq > Math.max(0, ...cache.segments.map((segment) => segment.to));
}

/** The entries at hand, by `seq`. */
export function threadEntries<E extends ThreadEntryLike, B extends ThreadBlockLike>(cache: ThreadCache<E, B>): E[] {
  return [...cache.entries.values()].map((kept) => kept.value).sort((a, b) => a.seq - b.seq);
}

/** The block summaries at hand, by `n`. */
export function threadBlocks<E extends ThreadEntryLike, B extends ThreadBlockLike>(cache: ThreadCache<E, B>): B[] {
  return [...cache.blocks.values()].map((kept) => kept.value).sort((a, b) => a.n - b.n);
}

/** A read beats what it would replace: a later generation, or the same one at the same rev or later. */
function wins(kept: { gen: number; rev: number }, read: { gen: number; rev: number }): boolean {
  return kept.gen < read.gen || read.rev >= kept.rev;
}

/**
 * Placement (everything but the content) from the newer copy. Content from the newest full copy read,
 * whichever order the copies came in; a cut-short preview only while no full copy has been read.
 */
function mergeEntry<E extends ThreadEntryLike>(
  kept: KeptEntry<E> | undefined,
  next: E,
  read: { gen: number; rev: number },
): KeptEntry<E> {
  const newer = !kept || wins(kept, read);
  const placed = newer ? { value: next, gen: read.gen, rev: read.rev } : kept;
  const takeFull = !next.truncated && (!kept?.full || wins(kept.full, read));
  const full = takeFull ? { gen: read.gen, rev: read.rev } : (kept?.full ?? null);
  const content = takeFull ? next.content : kept?.full ? kept.value.content : placed.value.content;
  const value = full ? { ...placed.value, content } : placed.value;
  if (full) delete value.truncated;
  return { ...placed, value: kept ? replaceEqualDeep(kept.value, value) : value, full };
}

/** The round is complete once everything it needs is covered: S moves to T, the doubt it read is gone. */
function settle<E extends ThreadEntryLike, B extends ThreadBlockLike>(cache: ThreadCache<E, B>): ThreadCache<E, B> {
  const round = cache.round;
  if (!round || round.awaitingLatest || missing(needed(cache, round), round.covered).length > 0) return cache;
  return {
    ...cache,
    verified: Math.max(cache.verified, round.target),
    round: null,
    doubt: [],
    nextTarget: cache.nextTarget !== null && cache.nextTarget > round.target ? cache.nextTarget : null,
  };
}

/** What a round must read: what it owes, and the ranges in doubt up to L. */
function needed<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
  round: ThreadRound,
): SeqRange[] {
  let ranges: SeqRange[] = [...round.owed];
  for (const [from, to] of cache.doubt) if (from <= Math.min(to, round.last)) ranges = addRange(ranges, [from, Math.min(to, round.last)]);
  return ranges;
}

/** Adds a loaded range to what a round owes: past S, up to L, a tail on to L. */
function owe(owed: readonly SeqRange[], verified: number, last: number, [from, to]: SeqRange, tail: boolean): SeqRange[] {
  return addRange(owed, [Math.max(verified, from - 1) + 1, tail ? last : Math.min(to, last)]);
}

/** The parts of `ranges` not in `covered`, in order. Both sorted and disjoint. */
function missing(ranges: readonly SeqRange[], covered: readonly SeqRange[]): SeqRange[] {
  const out: SeqRange[] = [];
  for (const [from, to] of ranges) {
    let at = from;
    for (const [lo, hi] of covered) {
      if (hi < at || lo > to) continue;
      if (lo > at) out.push([at, lo - 1]);
      at = Math.max(at, hi + 1);
      if (at > to) break;
    }
    if (at <= to) out.push([at, to]);
  }
  return out;
}

/** Adds a range to sorted disjoint ranges, joining those it overlaps or touches. Empty ranges are left out. */
function addRange(ranges: readonly SeqRange[], [from, to]: SeqRange): SeqRange[] {
  if (from > to) return [...ranges];
  let lo = from;
  let hi = to;
  const out: SeqRange[] = [];
  for (const [a, b] of ranges) {
    if (b + 1 < lo || a > hi + 1) out.push([a, b]);
    else {
      lo = Math.min(lo, a);
      hi = Math.max(hi, b);
    }
  }
  out.push([lo, hi]);
  return out.sort((x, y) => x[0] - y[0]);
}

/**
 * Adds what a read covers to the segments, joining those it overlaps or touches. A read reaching the
 * end makes its segment the tail and the old tail, if apart, history; an empty Thread's read is an
 * empty tail segment.
 */
function addSegment(segments: readonly Segment[], [from, to]: SeqRange, tail: boolean): Segment[] {
  let joined: Segment = { from, to: Math.max(to, from - 1), tail };
  const out: Segment[] = [];
  for (const segment of segments) {
    const touches = segment.to + 1 >= joined.from && segment.from <= joined.to + 1;
    if (touches) {
      joined = {
        from: Math.min(segment.from, joined.from),
        to: Math.max(segment.to, joined.to),
        tail: segment.tail || joined.tail,
      };
    } else out.push(tail ? { ...segment, tail: false } : segment);
  }
  // A read that is neither the end nor touches anything loaded, and holds nothing, adds no segment.
  if (joined.from <= joined.to || joined.tail) out.push(joined);
  return out.sort((a, b) => a.from - b.from);
}

export const RECLAIM_OVER = 200;
export const THREAD_PAGE = 50;

export interface InView {
  from: number;
  to: number;
  atEnd: boolean;
  /** The end when the reader stopped following new entries. */
  leftAt: number;
}

interface Retention {
  open: boolean;
  queued?: readonly number[];
  over?: number;
  latest?: number;
  above?: number;
  below?: number;
}

/** Restrict verification to the same ranges as the entries. Still owe any unread extension of the tail. */
function retain<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
  segments: Segment[],
  reset = false,
): ThreadCache<E, B> {
  const end = cache.segments.at(-1)?.to ?? 0;
  const entries = new Map(
    [...cache.entries].filter(([seq]) => seq > end || segments.some(({ from, to }) => seq >= from && seq <= to)),
  );
  const clip = (ranges: readonly SeqRange[], through = 0) =>
    segments.flatMap((segment) =>
      ranges.flatMap(([lo, hi]): SeqRange[] => {
        const from = Math.max(segment.from, lo);
        const to = Math.min(hi, segment.tail ? Math.max(through, segment.to) : segment.to);
        return from <= to ? [[from, to]] : [];
      }),
    );
  const round = reset ? null : cache.round;
  return settle({
    ...cache,
    entries,
    segments,
    doubt: clip(cache.doubt),
    round: round && { ...round, owed: clip(round.owed, round.last), covered: clip(round.covered) },
  });
}

/** Old stretches can be dropped independently. Pending messages only pin their span in each stretch. */
function queuedSpan(segment: Segment, queued: readonly number[]): SeqRange | undefined {
  let from = Infinity;
  let to = 0;
  for (const seq of queued) {
    if (seq < segment.from || seq > segment.to) continue;
    from = Math.min(from, seq);
    to = Math.max(to, seq);
  }
  return from <= to ? [from, to] : undefined;
}

/** A visible gap pins both sides. Never turn the missing entries between them into coverage. */
function readingRanges(
  segments: readonly Segment[],
  view: InView | undefined,
  open: boolean,
  above: number,
  below: number,
): Segment[] {
  if (!view || view.atEnd) return [];
  const through = Math.max(view.to + below, open ? view.leftAt : 0);
  return segments
    .filter((segment) => segment.from <= view.to && segment.to >= view.from)
    .map((segment) => ({
      from: open ? segment.from : Math.max(segment.from, view.from - above),
      to: Math.min(segment.to, through),
      tail: false,
    }));
}

/** History in the stretches being read stays until the reader moves on or leaves. */
export function keepAround<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
  view: InView | undefined,
  { open, queued = [], over = RECLAIM_OVER, latest = THREAD_PAGE, above = 25, below = THREAD_PAGE }: Retention,
): ThreadCache<E, B> {
  const tail = cache.segments.find((segment) => segment.tail);
  if (!tail || tail.to < tail.from) return cache;
  const reading = view && !view.atEnd;
  const read = readingRanges(cache.segments, view, open, above, below);
  if (reading && !read.length && open) return cache;
  const through = reading ? Math.max(view.to + below, view.leftAt) : 0;
  if (open) {
    if (reading && tail.to - Math.max(tail.from - 1, through) <= over) return cache;
    if (!reading && cache.entries.size <= over) return cache;
  }
  const queuedFrom = queuedSpan(tail, queued)?.[0] ?? Infinity;
  const from = Math.max(
    tail.from,
    Math.min(tail.to - latest + 1, queuedFrom, !reading && view ? view.from - above : Infinity),
  );
  let segments: Segment[] = [{ from, to: tail.to, tail: true }];
  for (const range of read) segments = addSegment(segments, [range.from, range.to], false);
  // A queued input can predate an existing hole. Never pretend the hole has been read.
  for (const segment of cache.segments) {
    if (segment.tail) continue;
    const span = queuedSpan(segment, queued);
    if (span) segments = addSegment(segments, span, false);
  }
  if (
    segments.length === cache.segments.length &&
    segments.every(({ from, to }, index) => cache.segments[index]!.from === from && cache.segments[index]!.to === to)
  )
    return cache;
  return retain(cache, segments);
}

/** The next latest page replaces a distant tail atomically. Keep the reader's history and queued inputs. */
export function letGoOfTail<E extends ThreadEntryLike, B extends ThreadBlockLike>(
  cache: ThreadCache<E, B>,
  view: InView | undefined,
  open: boolean,
  queued: readonly number[] = [],
): ThreadCache<E, B> {
  if (!cache.segments.some((segment) => segment.tail)) return cache;
  let kept = readingRanges(cache.segments, view, open, 25, THREAD_PAGE);
  for (const segment of cache.segments) {
    const span = queuedSpan(segment, queued);
    if (span) kept = addSegment(kept, span, false);
  }
  return retain(cache, kept, true);
}
