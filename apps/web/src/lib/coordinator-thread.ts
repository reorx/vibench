import { preferencesWords, reportWords, reviewedWords, switchedWords } from './autopilot.ts';
import { broadcastChanges } from './coordinator-broadcast.ts';
import type { CoordinatorEntryVNext, CoordinatorRouterReason, CoordinatorSessionSwitchReason } from './api/types.ts';
import { storedId } from './coordinator-artifacts.ts';
import { mergeRestarts, restartWords, type ThreadRestart, workerOf } from './coordinator-restart.ts';
import { providerErrorWords, SIGNAL_BOX_AGENTS } from './device-error.ts';
import { type IssueCall, issueCall, workerCallLine } from './coordinator-issue-card.ts';
import { modelsChangedLines } from './coordinator-models.ts';
import type { WorkerView } from './coordinator-view.ts';
import { decidedLine } from './coordinator-question.ts';
import { quotaName } from './devices.ts';
import { formatClock, formatSpan, formatWorkSpan } from './format.ts';
import { modelInWords, startErrorReason } from './labels.ts';
import { guidelineChangesWords } from './own-guidelines.ts';
import { overrideNames } from './running-preference.ts';
import { shortPath } from './storage.ts';

// How the Coordinator's Thread reads on the work page (kb/docs/coordinator/ui/02-work.md「中间栏：Thread」):
// a block is one turn of the Router, top to bottom in the order things happened: the batch sent in,
// what the Router did, its reply. Built from the entries and their persisted placement
// (`placement.inBatch`, `byBatch`); the block's state comes from the page's block summary.

/** A Thread entry as the page holds it; `truncated` marks a preview cut short. */
export type ThreadEntry = CoordinatorEntryVNext & { truncated?: boolean };

/** The writes are drawn above this reply, never counted as additional inputs. */
export type ThreadInput = ThreadEntry & { writes?: ThreadEntry[] };

/** What the grouping needs of a block's summary; the ranges say where the whole block is and its size, read or not. */
export interface BlockRef {
  n: number;
  state: string;
  /** When its batch was taken (the Server's `createdAt`): where the block stands among the records (`placeBlocks`). */
  createdAt?: string;
  inputs?: { firstSeq: number | null; lastSeq?: number | null; count?: number };
  outputs?: { firstSeq: number | null };
  /** The latest attempts, in order, and how many there are in all (see `retriedStops`). */
  attempts?: readonly AttemptRef[];
  attemptCount?: number;
}

/** What the Thread needs of an attempt for live calls and retried stops. */
interface AttemptRef {
  n: number;
  routerSession: number | null;
  startedAt: string;
  endedAt: string | null;
  outcome: string | null;
  reason: string | null;
}

export type ActionRow =
  | {
      kind: 'open_worker';
      entry: ThreadEntry;
      name: string;
      role: string | null;
      task: string | null;
      message: string;
    }
  | { kind: 'message_worker'; entry: ThreadEntry; name: string; message: string }
  | { kind: 'archive_worker'; entry: ThreadEntry; name: string }
  /** Where the Router asked: the answer card of the Question whose `askedEntry` is this entry. */
  | { kind: 'question'; entry: ThreadEntry }
  /** Where the Router asked the user to review files: the card that says how each stands. */
  | { kind: 'review'; entry: ThreadEntry }
  | { kind: 'broadcast'; entry: ThreadEntry; result: string }
  /** A successful call on an Issue of the project: a card of its own (lib/coordinator-issue-card.ts). */
  | { kind: 'issue'; entry: ThreadEntry; call: IssueCall }
  /** The Router's other tool calls in a row, one line: the tool and the object it touched. */
  | { kind: 'tools'; entries: ThreadEntry[]; labels: string[] };

export interface ThreadBlock {
  kind: 'block';
  n: number;
  /**
   * Its place in the Thread: the last seq written before its batch was taken, as far as the page and the
   * summary tell (`placeBlocks`). It stands just past that entry.
   */
  after: number;
  processing: boolean;
  /** The user stopped the Router on it. */
  interrupted?: InterruptedTurn;
  inputs: ThreadInput[];
  /** The user's words cancelled between its inputs, or after them before its batch was taken. */
  cancelled?: ThreadEntry[];
  actions: ActionRow[];
  reply: ThreadEntry | null;
  /** What a batch of more than one entry took in; see `blockCaption`. */
  caption: string | null;
  /** The Recap asked for in it, drawn as a card (lib/coordinator-recap.ts). */
  recap?: BlockRecap;
  cardCalls?: ThreadEntry[];
  /** The Overview asked for in it, drawn as a card (lib/coordinator-overview-card.ts). */
  overview?: BlockRecap;
}

/** What the last line of a block the user stopped says besides that. */
export interface InterruptedTurn {
  /** The Workers it had already sent words to: they go on. */
  workers: string[];
  /** How many other messages the Router had to handle in it, which it does later. */
  left: number;
}

/**
 * What of a command's card is on the page: the user's `/recap` or `/overview`, what the Router read for it, what
 * it wrote last.
 */
export interface BlockRecap {
  request: ThreadEntry | null;
  materials: ThreadEntry | null;
  written: ThreadEntry | null;
}

/** An entry outside any block: a Worker's Task operation, a record of the system. */
export interface ThreadBetween {
  kind: 'between';
  entry: ThreadEntry;
  inProgress?: true;
  /** A switch of the Router's session drawn just above the block it went with (`switchAnchor`): that block's number and place. */
  anchor?: { n: number; after: number };
}

/**
 * The user began talking with a Worker in its session: one row for the talk, never its words one by one
 * (prd.md 5.5). `worker` is whom it is with; `session` the number of the session the words went into, which a
 * later switch does not change (null: not known).
 */
interface ThreadTalk {
  kind: 'talk';
  entry: ThreadEntry;
  worker: string;
  session: number | null;
}

/** What waits for the Router's next turn. */
interface ThreadQueued {
  kind: 'queued';
  entries: ThreadInput[];
  /** The user's words cancelled after the first of them: they stand where they were said, and wait for nothing. */
  cancelled?: ThreadEntry[];
}

/** Words of the user nobody was given, cancelled next to each other: one line, opened to read them (Q57). */
export interface ThreadCancelled {
  kind: 'cancelled';
  entries: ThreadEntry[];
}

/** The answer to a question asked on the side, or the record that there is none (lib/coordinator-btw.ts). */
export type AsideEntry = ThreadEntry &
  ({ kind: 'worker.turn_end' } | { kind: 'system.event'; content: { event: 'btw_failed' } });

/** A question asked on the side with its answer, where the answer came. */
export interface ThreadAside {
  kind: 'aside';
  entry: AsideEntry;
  /** The questions it answers, those that are read. */
  asked: ThreadEntry[];
}

export type ThreadItem = ThreadBlock | ThreadBetween | ThreadTalk | ThreadQueued | ThreadCancelled | ThreadAside;

const SHORT_ID = /^(?:[TFDQ][1-9]\d*|A[1-9]\d*(?:-[1-9]\d*)?)$/;

/**
 * The Server credits built-ins only at turn end. Until then draw the open attempt's latest turn
 * with its other calls. Keep this local to the view: an independent turn can end without credit.
 */
function displayEntries(entries: readonly ThreadEntry[], blocks: readonly BlockRef[]): ThreadEntry[] {
  const sorted = [...entries].sort((a, b) => a.seq - b.seq);
  const block = blocks.findLast((item) => item.state === 'processing');
  const attempt = block?.attempts?.at(-1);
  if (!block || attempt?.endedAt !== null || attempt.routerSession === null) return sorted;
  const current = (entry: ThreadEntry) =>
    entry.kind === 'router.call' &&
    entry.session?.n === attempt.routerSession &&
    entry.turn !== null &&
    entry.seq > (block.inputs?.lastSeq ?? 0) &&
    entry.at >= attempt.startedAt;
  const turn = sorted.findLast(current)?.turn;
  if (turn == null) return sorted;
  return sorted.map((entry) => {
    if (!current(entry) || entry.turn !== turn || entry.placement.byBatch !== null || !('builtin' in entry.content))
      return entry;
    return { ...entry, placement: { ...entry.placement, byBatch: block.n, byAttempt: attempt.n } };
  });
}

interface WorkerProgress {
  workers: readonly WorkerView[];
  gaps?: readonly number[];
}

/** Only the latest contiguous page can establish that the turn hasn't ended. A Worker may already be
 * working again, or still busy with background tasks after its previous turn. */
function stillWorking(entry: ThreadEntry, { workers, gaps }: WorkerProgress): boolean {
  if (gaps?.some((after) => entry.seq <= after)) return false;
  const worker = workers.find((item) => item.name === entry.from);
  return (
    worker?.status === 'active' &&
    worker.currentSession?.id === entry.session?.id &&
    worker.state?.state === 'working' &&
    worker.state.since <= entry.at &&
    (!worker.lastTurnEndedAt || worker.lastTurnEndedAt < entry.at)
  );
}

/** Keep even hidden turn ends to distinguish a direct talk from a live turn. */
function workerWrites(entries: readonly ThreadEntry[], current: WorkerProgress) {
  const ends = new Map<string, ThreadEntry>();
  const writes = new Map<number, ThreadEntry[]>();
  const grouped = new Set<number>();
  const live: ThreadBetween[] = [];
  for (const entry of entries) {
    if (entry.kind === 'worker.turn_end' && entry.session && entry.turn !== null)
      ends.set(`${entry.session.id}/${entry.turn}`, entry);
  }
  for (const entry of entries) {
    if (entry.kind !== 'worker.call' || !entry.session || entry.turn === null) continue;
    if (!issueCall(entry) && !workerCallLine(entry)) continue;
    const end = ends.get(`${entry.session.id}/${entry.turn}`);
    if (end && !talkedInSession(end) && entry.seq < end.seq) {
      const group = writes.get(end.seq) ?? [];
      group.push(entry);
      writes.set(end.seq, group);
    } else if (!end && stillWorking(entry, current)) {
      live.push({ kind: 'between', entry, inProgress: true });
    } else continue;
    grouped.add(entry.seq);
  }
  return { writes, grouped, live };
}

type Interruption = Extract<ThreadEntry, { kind: 'system.event' }> & {
  content: { event: 'router_interrupted'; batch: number; left: number[] };
};

/** The record of a block the user stopped has no row of its own: the block's last line says it. */
function isInterruption(entry: ThreadEntry): entry is Interruption {
  return entry.kind === 'system.event' && entry.content.event === 'router_interrupted';
}

/** Whom the block's calls sent words to. */
function toldWorkers(actions: readonly ActionRow[]): string[] {
  return [
    ...new Set(actions.flatMap((row) => (row.kind === 'open_worker' || row.kind === 'message_worker' ? [row.name] : []))),
  ];
}

/** The last line of a block the user stopped. */
export function interruptedWords({ workers, left }: InterruptedTurn): string {
  const many = workers.length > 1 ? ` 等 ${workers.length} 个 Worker` : '';
  return [
    '你打断了这一轮',
    workers.length > 0 && `已经发给 ${workers[0]}${many} 的话不会收回`,
    left > 0 && `这一轮里另外 ${left} 条消息会接着处理`,
  ]
    .filter(Boolean)
    .join('。');
}

/** The deputy left the whole group to the user: their Questions say why, the Thread has no line of it. */
function tookNone(entry: ThreadEntry): boolean {
  return entry.kind === 'system.event' && entry.content.event === 'question_decided' && entry.expects === null;
}

/** A Worker's calls without a row of their own: the reply of their turn has them as tags. */
export const TAGGED_CALLS = new Set(['submit_artifact', 'propose_questions']);

/** Same eligibility in the renderer and when deciding how far back a pending input pins the cache. */
export function isQueuedInput(entry: ThreadEntry): boolean {
  return (
    entry.placement.inBatch === null &&
    entry.expects !== null &&
    entry.placement.held !== 'dropped' &&
    !isCancelled(entry) &&
    !talkedInSession(entry) &&
    !isInterruption(entry) &&
    !silentReview(entry) &&
    !(entry.kind === 'worker.call' && TAGGED_CALLS.has(entry.content.tool)) &&
    !(entry.placement.byBatch !== null && (entry.kind === 'router.call' || entry.kind === 'router.turn_end'))
  );
}

export function threadView(
  source: readonly ThreadEntry[],
  blocks: readonly BlockRef[],
  current: WorkerProgress = { workers: [] },
): ThreadItem[] {
  const entries = displayEntries(source, blocks);
  const { writes, grouped, live } = workerWrites(entries, current);
  const summaries = new Map(blocks.map((block) => [block.n, block]));
  const items: ThreadItem[] = [];
  const open = new Map<number, ThreadBlock & { calls: ThreadEntry[] }>();
  const queued: ThreadInput[] = [];
  const cancelled: ThreadEntry[] = [];
  // By block, the answers to side questions its batch took along: drawn where they came, not in it.
  const asides = new Map<number, number>();
  const bySeq = new Map(entries.map((entry) => [entry.seq, entry]));
  // Workers whose talk began with words that were cancelled: the next ones open it.
  const unopened = new Set<string>();
  const interruptions = new Map<number, Interruption>();

  const blockOf = (n: number) => {
    let block = open.get(n);
    if (!block) {
      const summary = summaries.get(n);
      block = {
        kind: 'block',
        n,
        after: 0,
        processing: summary?.state === 'processing',
        inputs: [],
        actions: [],
        reply: null,
        caption: null,
        calls: [],
      };
      open.set(n, block);
      items.push(block);
    }
    return block;
  };

  for (const original of entries) {
    if (grouped.has(original.seq)) continue;
    const group = writes.get(original.seq);
    const entry = group ? { ...original, writes: group } : original;
    // A Worker submitting an Artifact or proposing Questions has no row of its own (D271): its reply shows what
    // the turn submitted and proposed.
    if (entry.kind === 'worker.call' && TAGGED_CALLS.has(entry.content.tool)) continue;
    if (isAside(entry)) {
      items.push({ kind: 'aside', entry, asked: askedOf(entry).flatMap((seq) => bySeq.get(seq) ?? []) });
      const { inBatch } = entry.placement;
      if (inBatch !== null) asides.set(inBatch, (asides.get(inBatch) ?? 0) + 1);
      continue;
    }
    // A question on the side stands over the input until it is answered, then with its answer.
    if (entry.kind === 'user.message' && entry.content.btw) {
      if (isCancelled(entry)) cancelled.push(entry);
      continue;
    }
    // The user's talk with a Worker in its session and the turns only it caused: the first words stand for it all.
    if (talkedInSession(entry)) {
      if (entry.kind !== 'user.message' || entry.to === null) continue;
      const opens = entry.content.opens === true;
      if (isCancelled(entry)) {
        if (!opens) continue;
        unopened.add(entry.to);
        cancelled.push(entry);
      } else if (unopened.delete(entry.to) || opens)
        items.push({ kind: 'talk', entry, worker: entry.to, session: entry.inputSession?.n ?? null });
      continue;
    }
    if (isCancelled(entry)) {
      cancelled.push(entry);
      continue;
    }
    if (tookNone(entry)) continue;
    const { inBatch, byBatch } = entry.placement;
    if (isInterruption(entry)) {
      interruptions.set(entry.content.batch, entry);
      if (inBatch === null) continue;
    }
    if (inBatch !== null) blockOf(inBatch).inputs.push(entry);
    else if (byBatch !== null && entry.kind === 'router.call') blockOf(byBatch).calls.push(entry);
    else if (byBatch !== null && entry.kind === 'router.turn_end') blockOf(byBatch).reply = entry;
    // What waits for the Router: not in a block yet and expecting something of it. `to` only names a receiver.
    // Words dropped because their attachments could not be put on the device never go: not queued (API 92).
    // A file shelved without a word asks nothing of it: the line stands by itself, and goes along with the next.
    else if (isQueuedInput(entry)) queued.push(entry);
    else items.push({ kind: 'between', entry });
  }

  for (const block of open.values()) {
    const recap = blockRecap(block.inputs, block.calls);
    if (recap) block.recap = recap;
    const overview = blockOverview(block.inputs, block.calls);
    if (overview) block.overview = overview;
    const cards = block.calls.filter((call) => recapCall(call) || overviewCall(call));
    if (cards.length) block.cardCalls = cards;
    block.actions = actionRows(block.calls.filter((call) => !recapCall(call) && !overviewCall(call)));
    block.caption = blockCaption(
      block.inputs,
      (summaries.get(block.n)?.inputs?.count ?? 0) - (asides.get(block.n) ?? 0),
    );
    const interruption = interruptions.get(block.n);
    if (interruption || summaries.get(block.n)?.state === 'interrupted')
      block.interrupted = { workers: toldWorkers(block.actions), left: interruption?.content.left.length ?? 0 };
    delete (block as Partial<typeof block>).calls;
  }
  const spans = blockSpans(entries, open, summaries);
  const anchors = new Map<ThreadEntry, ThreadBlock>();
  for (const entry of entries) {
    const block = switchAnchor(entry, spans);
    if (block) anchors.set(entry, block);
  }
  placeBlocks(entries, spans, anchors);
  for (const block of open.values()) block.inputs = block.inputs.filter((entry) => !isInterruption(entry));
  for (const item of items) {
    const block = item.kind === 'between' ? anchors.get(item.entry) : undefined;
    if (item.kind === 'between' && block) item.anchor = { n: block.n, after: block.after };
  }
  // Cancelled words keep their place among the words around them, waiting or since become a block.
  const waitingCancelled: ThreadEntry[] = [];
  for (const entry of cancelled) {
    const block = [...open.values()].find(
      ({ inputs, after }) => inputs.length > 0 && inputs[0]!.seq < entry.seq && entry.seq <= after,
    );
    if (block) (block.cancelled ??= []).push(entry);
    else if (queued.length > 0 && queued[0]!.seq < entry.seq) waitingCancelled.push(entry);
    else items.push({ kind: 'cancelled', entries: [entry] });
  }
  // A page can begin inside a block, past an earlier block's inputs: what was met first need not come first.
  items.sort(byPlace);
  if (queued.length === 0) return [...items, ...live];
  // Other records stand above the words that wait, where the block they become will stand. A request for a
  // new Router session made after the first of them, not yet answered, is what the user did last: the end,
  // below them (A2 review P2-01). Once they are a block, it stands above it and the switch it brought.
  const answered = lastRouterSwitch(entries);
  const below = (item: ThreadItem) =>
    item.kind === 'between' && item.entry.seq > queued[0]!.seq && unansweredRequest(item.entry, answered);
  return [
    ...items.filter((item) => !below(item)),
    { kind: 'queued', entries: queued, ...(waitingCancelled.length > 0 && { cancelled: waitingCancelled }) },
    ...items.filter(below),
    ...live,
  ];
}

/** The seq of the latest switch of the Router's session on the page; -Infinity when none. */
function lastRouterSwitch(entries: readonly ThreadEntry[]): number {
  return entries.reduce((last, entry) => (routerSwitch(entry) ? Math.max(last, entry.seq) : last), -Infinity);
}

/**
 * A `switch_requested` record no switch of the Router's session followed (`answered`: the latest one's
 * seq). A Worker's switch says nothing of it. One followed stays answered even when the request is made to
 * stand again without a new record (a retry in a new session that failed).
 */
function unansweredRequest(entry: ThreadEntry, answered: number): boolean {
  return entry.kind === 'system.event' && entry.content.event === 'switch_requested' && entry.seq > answered;
}

/** A block's bounds, as far as the page and the summary tell; `block` is null for one not on the page. */
interface BlockSpan {
  n: number;
  block: ThreadBlock | null;
  /** Its last input's seq; -Infinity when none is known. */
  lastInput: number;
  /** Its first output's seq; Infinity while it has none. */
  firstOutput: number;
  /** When its batch was taken (`createdAt`). */
  taken: number | null;
}

/** The bounds of the blocks on the page and of those only summed up, in the order their batches were taken. */
function blockSpans(
  entries: readonly ThreadEntry[],
  open: ReadonlyMap<number, ThreadBlock>,
  summaries: ReadonlyMap<number, BlockRef>,
): BlockSpan[] {
  const firstOutputs = new Map<number, number>();
  for (const { seq, placement } of entries)
    if (placement.byBatch !== null)
      firstOutputs.set(placement.byBatch, Math.min(seq, firstOutputs.get(placement.byBatch) ?? Infinity));
  return [...new Set([...open.keys(), ...summaries.keys()])]
    .sort((a, b) => a - b)
    .map((n) => {
      const block = open.get(n) ?? null;
      const summary = summaries.get(n);
      const known = summary?.inputs?.lastSeq ?? summary?.inputs?.firstSeq ?? -Infinity;
      return {
        n,
        block,
        lastInput: Math.max(known, ...(block?.inputs.map(({ seq }) => seq) ?? [])),
        firstOutput: Math.min(summary?.outputs?.firstSeq ?? Infinity, firstOutputs.get(n) ?? Infinity),
        taken: summary?.createdAt ? Date.parse(summary.createdAt) : null,
      };
    });
}

/**
 * Where each block stands (KI-161, 02-work.md「turn 结束…它不用挪」): where its batch was taken, past every
 * record written before then and before every one written after, so that what came in while the Router was
 * on the block before keeps its place when the waiting words become this block. Its own inputs were all
 * written before it was taken, its outputs after; in between, a record's time against the batch's
 * `createdAt` tells, one written in the same millisecond counting as before it (the records written before
 * the batch in that millisecond do not move). A switch of the Router's session drawn above its block
 * (`switchAnchor`) is not timed: it is written after the batch is taken, often some milliseconds later.
 * Without `createdAt`, after its last input. Batches are taken in order: a block never stands above an
 * earlier one. The place is the same whatever page holds the entries, as long as the summary gives the
 * ranges.
 */
function placeBlocks(
  entries: readonly ThreadEntry[],
  spans: readonly BlockSpan[],
  anchors: ReadonlyMap<ThreadEntry, ThreadBlock>,
) {
  let floor = -Infinity;
  for (const { block, lastInput, firstOutput, taken } of spans) {
    if (!block) continue;
    // Nothing of its inputs known: just before its first output.
    let last = lastInput === -Infinity ? firstOutput - 1 : lastInput;
    if (taken !== null)
      for (const entry of entries)
        if (entry.seq > last && entry.seq < firstOutput && !anchors.has(entry) && Date.parse(entry.at) <= taken)
          last = entry.seq;
    floor = Math.max(floor, last);
    block.after = floor;
  }
}

function routerSwitch(entry: ThreadEntry): boolean {
  return entry.kind === 'system.event' && entry.content.event === 'session_switched' && entry.content.who === 'router';
}

/**
 * The block a switch of the Router's session goes with (A1 of the walkthrough fixes). The Server writes one
 * only when a batch begins an attempt, so its batch is the one being processed then: the latest taken no
 * later than the switch was written (the batch is taken first, never after) whose last input is before it.
 * Not a block taken later whose words were said before the switch, nor an earlier one that never had
 * output. Drawn above that block only when written before the block's first output; one written after
 * (tried again partway through) stays at its seq, below the block, on purpose: the block is one piece and
 * cannot be split. Null too when that block is not on the page.
 */
function switchAnchor(entry: ThreadEntry, spans: readonly BlockSpan[]): ThreadBlock | null {
  if (!routerSwitch(entry)) return null;
  const at = Date.parse(entry.at);
  const processing = spans.findLast(
    ({ lastInput, taken }) => lastInput !== -Infinity && lastInput < entry.seq && (taken === null || taken <= at),
  );
  return processing && entry.seq < processing.firstOutput ? processing.block : null;
}

/** A stretch of the Thread after `after` that is not loaded. */
export interface ThreadGap {
  kind: 'gap';
  after: number;
  before?: number;
}

/**
 * 「收到 1 条 Worker 消息，1 条用户消息」 for a batch of more than one entry. With only part of it loaded, how
 * many of each kind it took is not known: its size, from the summary, and how many are here. The record of a
 * block the user stopped is not counted; a batch of nothing else goes on with what that block left.
 */
function blockCaption(taken: readonly ThreadEntry[], all: number): string | null {
  const held = taken.filter((entry) => !isInterruption(entry));
  const total = all - (taken.length - held.length);
  const left = taken.findLast(isInterruption)?.content.left.length ?? 0;
  if (left > 0 && held.length === 0 && total <= 0) return `接着处理你打断的那一轮里的 ${left} 条消息`;
  if (total > 1 && total > held.length)
    return `收到 ${total} 条消息，这里${held.length > 0 ? `读到 ${held.length} 条` : '还没读到'}`;
  return held.length > 1 ? `收到 ${countWords(held)}` : null;
}

/**
 * Where a piece begins, for the gaps: a gap goes above a piece that begins past it. A block begins past
 * the last entry written before its batch was taken: a gap after that entry or later goes below it. A
 * switch drawn above its block begins where the block does: what is missing between them is drawn below.
 */
function startsAt(item: ThreadItem): number {
  if (item.kind === 'between') return item.anchor?.after ?? item.entry.seq;
  if (item.kind === 'talk' || item.kind === 'aside') return item.entry.seq;
  if (item.kind === 'queued' || item.kind === 'cancelled') return item.entries[0]!.seq;
  return item.after;
}

/**
 * Top to bottom: by place (a block just past the last entry written before its batch was taken, so are the
 * switches that go with it; anything else at its seq), then by block (two blocks can stand at one place),
 * a block's switches above it, then by seq.
 */
function byPlace(a: ThreadItem, b: ThreadItem): number {
  const [x, y] = [placeOf(a), placeOf(b)];
  return x.at - y.at || x.n - y.n || x.rank - y.rank || x.seq - y.seq;
}

function placeOf(item: ThreadItem): { at: number; n: number; rank: number; seq: number } {
  if (item.kind === 'block') return { at: item.after + 0.5, n: item.n, rank: 1, seq: 0 };
  if (item.kind === 'between' && item.anchor)
    return { at: item.anchor.after + 0.5, n: item.anchor.n, rank: 0, seq: item.entry.seq };
  return { at: startsAt(item), n: 0, rank: 0, seq: startsAt(item) };
}

/**
 * The queued group as drawn: its bubbles with the cancelled lines and the gaps that fall between them, the
 * records of one restart in one line.
 */
interface ThreadQueuedRows extends ThreadQueued {
  rows: (ThreadInput | ThreadGap | ThreadCancelled | ThreadRestart)[];
}

/** A block as drawn: what its batch took in, with the cancelled lines between, the records of one restart in one line. */
interface ThreadBlockRows extends ThreadBlock {
  rows: (ThreadInput | ThreadCancelled | ThreadRestart)[];
}

export type DrawnPiece =
  | ThreadBlockRows
  | ThreadBetween
  | ThreadTalk
  | ThreadQueuedRows
  | ThreadGap
  | ThreadCancelled
  | ThreadAside;

/** Adds a row; a cancelled line right after another joins it. */
function pushRow<Row extends { kind: string }>(rows: (Row | ThreadCancelled)[], row: Row | ThreadCancelled): void {
  const last = rows.at(-1);
  if (row.kind === 'cancelled' && last?.kind === 'cancelled')
    rows[rows.length - 1] = {
      kind: 'cancelled',
      entries: [...(last as ThreadCancelled).entries, ...(row as ThreadCancelled).entries],
    };
  else rows.push(row);
}

/** Entries in order as rows: cancelled words become a line, the ones next to each other one line. */
export function cancelledRows<E extends ThreadEntry>(entries: readonly E[]): (E | ThreadCancelled)[] {
  const rows: (E | ThreadCancelled)[] = [];
  for (const entry of entries) pushRow(rows, isCancelled(entry) ? { kind: 'cancelled', entries: [entry] } : entry);
  return rows;
}

const inOrder = ({ entries, cancelled = [] }: { entries: ThreadInput[]; cancelled?: ThreadEntry[] }): ThreadInput[] =>
  [...entries, ...cancelled].sort((a, b) => a.seq - b.seq);

/**
 * Every gap exactly once. One with queued bubbles on both sides goes between them, whatever else starts
 * past it, since that one group holds messages from both sides. Any other goes before the first piece
 * that stands past it, else (it falls inside a block nothing follows) at the end: one among a block's
 * inputs goes above the block, since they were written before it was taken; one among its outputs below.
 */
export function withGaps(
  items: readonly ThreadItem[],
  gaps: readonly (number | Omit<ThreadGap, 'kind'>)[],
): DrawnPiece[] {
  const queued = items.flatMap((item) => (item.kind === 'queued' ? inOrder(item) : []));
  const amongQueued = (gap: number) => queued.length > 0 && gap >= queued[0]!.seq && gap < queued.at(-1)!.seq;
  const sorted = gaps.map((gap) => (typeof gap === 'number' ? { after: gap } : gap)).sort((a, b) => a.after - b.after);
  const left = sorted.filter((gap) => !amongQueued(gap.after));
  const among = sorted.filter((gap) => amongQueued(gap.after));
  const out: DrawnPiece[] = [];
  const before = <Row>(into: (Row | ThreadGap)[], from: typeof sorted, seq: number) => {
    while (from.length > 0 && seq > from[0]!.after) into.push({ kind: 'gap', ...from.shift()! });
  };
  for (const item of items) {
    before(out, left, startsAt(item));
    if (item.kind === 'block') {
      const rows = cancelledRows(inOrder({ entries: item.inputs, cancelled: item.cancelled }));
      out.push({ ...item, rows: mergeRestarts(rows) });
      continue;
    }
    if (item.kind !== 'queued') {
      pushRow(out, item);
      continue;
    }
    const rows: (ThreadInput | ThreadGap | ThreadCancelled)[] = [];
    for (const entry of inOrder(item)) {
      before(rows, among, entry.seq);
      pushRow(rows, isCancelled(entry) ? { kind: 'cancelled', entries: [entry] } : entry);
    }
    out.push({ ...item, rows: mergeRestarts(rows) });
  }
  before(out, left, Infinity);
  return out;
}

/**
 * 「1 条 Worker 消息，2 条用户消息」: Worker, then the user, then the system; kinds not there are left out. The talk
 * in a Worker's session is not counted (`talkedInSession`).
 */
export function countWords(entries: readonly ThreadEntry[]): string {
  const count = (kinds: string[]) =>
    entries.filter((entry) => kinds.includes(entry.kind) && !talkedInSession(entry)).length;
  return [
    [count(['worker.turn_end', 'worker.message']), ' Worker 消息'],
    [count(['user.message', 'user.answer']), '用户消息'],
    [count(['system.event']), '系统消息'],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, what]) => `${n} 条${what}`)
    .join('，');
}

/**
 * The user's words said in a Worker's session, or a turn only they caused: what expects nothing of those kinds
 * (packages/coordinator src/entries.ts hiddenFromRouter). Never in a batch; the Thread draws the talk as one row.
 */
export function talkedInSession(entry: ThreadEntry): boolean {
  return entry.expects === null && (entry.kind === 'user.message' || entry.kind === 'worker.turn_end');
}

/** What ends a question asked on the side: its answer, or the record that there is none. */
export function isAside(entry: ThreadEntry): entry is AsideEntry {
  return entry.kind === 'system.event'
    ? entry.content.event === 'btw_failed'
    : entry.kind === 'worker.turn_end' && entry.content.btw !== undefined;
}

/** The entries of the questions it is of. */
export function askedOf(entry: AsideEntry): number[] {
  const asked = entry.kind === 'system.event' ? entry.content.asked : (entry.content.btw?.asked ?? []);
  return asked.map((id) => Number(id.slice(2)));
}

/** Words the user cancelled before the Router or the Worker was given them: they were never said to anyone. */
export function isCancelled(entry: ThreadEntry): boolean {
  return entry.kind === 'user.message' && entry.placement.heldDetail?.kind === 'cancelled';
}

/** Words of the user that nobody has yet: they wait for the Router's next batch, or for a Worker's session or files. */
export function isWaiting(entry: ThreadEntry): boolean {
  const { held } = entry.placement;
  return entry.kind === 'user.message' && held !== 'dropped' && (held !== null || canCancel(entry));
}

/**
 * Words of the user that can still be cancelled (packages/coordinator commands.ts waitsToBeGiven): the Router's
 * until a batch takes them, a Worker's while something holds them. The Server has the last word.
 */
export function canCancel(entry: ThreadEntry): boolean {
  const { held, inBatch } = entry.placement;
  if (entry.kind !== 'user.message' || held === 'dropped') return false;
  if (entry.to === null || entry.to === 'router') return inBatch === null && held !== 'worker';
  return held !== null;
}

/** `back`: what of theirs is among what is not sent again (lib/coordinator-annotations.ts backWords). */
export function cancelledLine(entries: readonly ThreadEntry[], back: string | null = null): string {
  if (!back && entries.length && entries.every((e) => e.kind === 'user.message' && e.content.shelved?.on)) {
    const flags = entries.flatMap((e) => (e.kind === 'user.message' ? [e.content.shelved!.flag] : []));
    return '已取消搁置，' + flags.join('、') + ' 回到「等你处理」';
  }
  if (!back && entries.length && entries.every(onlyRead)) return '已取消已读，文件回到「需要你审阅」';
  if (!back && entries.every((e) => onlyShelved(e) && e.kind === 'user.message' && !e.content.shelved))
    return '已取消搁置，文件回到「需要你审阅」';
  return `已取消 ${entries.length} 条消息${back ? `，${back}放回「没发」` : ''}`;
}

export function onlyRead(entry: ThreadEntry): boolean {
  return entry.kind === 'user.message' && entry.content.review?.[0]?.verdict === 'read';
}

export function silentReview(entry: ThreadEntry): boolean {
  return onlyShelved(entry) || (onlyRead(entry) && entry.expects === 'info');
}

/** Only shelves files, with nothing said: a line of the Thread, not a bubble. */
export function onlyShelved(entry: ThreadEntry): boolean {
  if (entry.kind !== 'user.message') return false;
  const { review = [], refs = [], text } = entry.content;
  if (entry.content.shelved) return text.trim() === '';
  return (
    review.length > 0 &&
    review.every(({ verdict }) => verdict === 'shelved') &&
    refs.length === 0 &&
    text.trim() === '' &&
    !entry.attachments?.length
  );
}

/** The row that stands for a talk with a Worker in its session. */
export function talkWords(worker: string): string {
  return `你开始和 ${worker} 直接谈`;
}

/**
 * The Worker the user's words from the Router's box went straight to (`@name`, or `to`), marked under the
 * bubble; null for words to the Router and for private messages.
 */
export function sentDirectTo(entry: ThreadEntry): string | null {
  if (entry.kind !== 'user.message' || talkedInSession(entry)) return null;
  return entry.to !== null && entry.to !== 'router' ? entry.to : null;
}

/**
 * Where the Router asked, in a block or between them: a call made with no attempt open is in no
 * block. A refused `ask_user` asked nothing.
 */
export function asksQuestion(entry: ThreadEntry): boolean {
  return entry.kind === 'router.call' && entry.content.tool === 'ask_user' && !entry.rejected;
}

/** Where the Router asked the user to review files. A refused call asked for none. */
export function asksReview(entry: ThreadEntry): boolean {
  return entry.kind === 'router.call' && entry.content.tool === 'request_review' && !entry.rejected;
}

/** A call that did something for a Recap: the card stands for it. A refused one reads in the tool line. */
function recapCall(entry: ThreadEntry): boolean {
  return entry.kind === 'router.call' && 'recap' in entry.content && entry.content.recap !== undefined;
}

function blockRecap(inputs: readonly ThreadEntry[], calls: readonly ThreadEntry[]): BlockRecap | null {
  const request = inputs.findLast((entry) => entry.kind === 'user.message' && entry.content.recap === true) ?? null;
  const last = (tool: string) =>
    calls.findLast((entry) => entry.kind === 'router.call' && entry.content.tool === tool && recapCall(entry)) ?? null;
  const written = last('write_recap');
  return request || written ? { request, materials: last('get_recap_materials'), written } : null;
}

/** A call that did something for an Overview: the card stands for it. A refused one reads in the tool line. */
function overviewCall(entry: ThreadEntry): boolean {
  if (entry.kind !== 'router.call' || entry.rejected) return false;
  const { tool } = entry.content;
  if (tool === 'get_overview_materials') return true;
  return tool === 'write_overview' && 'overview' in entry.content && entry.content.overview !== undefined;
}

function blockOverview(inputs: readonly ThreadEntry[], calls: readonly ThreadEntry[]): BlockRecap | null {
  const request = inputs.findLast((entry) => entry.kind === 'user.message' && entry.content.overview === true) ?? null;
  const last = (tool: string) =>
    calls.findLast((entry) => entry.kind === 'router.call' && entry.content.tool === tool && overviewCall(entry)) ??
    null;
  const written = last('write_overview');
  return request || written ? { request, materials: last('get_overview_materials'), written } : null;
}

function actionRows(calls: readonly ThreadEntry[]): ActionRow[] {
  const rows: ActionRow[] = [];
  for (const entry of calls) {
    if (entry.kind !== 'router.call') continue;
    const args = (entry.content.args ?? {}) as Record<string, unknown>;
    const text = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : null);
    const name = text('name');
    // A refused call did nothing: it reads in the tool line, marked, never as a Worker made or told.
    if (entry.content.tool === 'open_worker' && name && !entry.rejected) {
      rows.push({
        kind: 'open_worker',
        entry,
        name,
        role: text('role'),
        task: text('task'),
        message: text('message') ?? '',
      });
      continue;
    }
    if (entry.content.tool === 'message_worker' && name && !entry.rejected) {
      rows.push({ kind: 'message_worker', entry, name, message: text('message') ?? '' });
      continue;
    }
    if (entry.content.tool === 'archive_worker' && name && !entry.rejected) {
      rows.push({ kind: 'archive_worker', entry, name });
      continue;
    }
    if (entry.content.tool === 'broadcast_models' && !entry.content.builtin) {
      const call = entry.content;
      const result = 'result' in call ? call.result : 'rejection' in call ? call.rejection : call.returned.join('，');
      rows.push({ kind: 'broadcast', entry, result });
      continue;
    }
    if (asksQuestion(entry)) {
      rows.push({ kind: 'question', entry });
      continue;
    }
    if (asksReview(entry)) {
      rows.push({ kind: 'review', entry });
      continue;
    }
    const call = issueCall(entry);
    if (call) {
      rows.push({ kind: 'issue', entry, call });
      continue;
    }
    const label = toolLabel(entry);
    const last = rows.at(-1);
    if (last?.kind === 'tools') {
      last.entries.push(entry);
      last.labels.push(label);
    } else rows.push({ kind: 'tools', entries: [entry], labels: [label] });
  }
  return rows;
}

/**
 * A call on the tool line: a Coordinator tool with the short IDs it touched, marked when refused; a
 * built-in one of an in-project Router (`builtin`) with the values of its arguments, 「Read src/a.ts」.
 * A Worker's call is said the same; its name, first in `links`, is not a short ID.
 */
export function toolLabel(entry: ThreadEntry): string {
  if (entry.kind !== 'router.call' && entry.kind !== 'worker.call') return entry.kind;
  const content = entry.content;
  if ('builtin' in content && content.builtin === true) return [content.tool, ...Object.values(content.args)].join(' ');
  const words = [content.tool, ...entry.links.filter((link) => SHORT_ID.test(link)).map(storedId)].join(' ');
  return entry.rejected ? `${words}（被拒绝）` : words;
}

/** The Router's state in the header of the middle column; nothing while it is idle. */
export function routerHeadline(state: string, queued: number): { text: string; tone: 'plain' | 'error' } | null {
  if (state === 'processing') return { text: queued > 0 ? `处理中 · 还排着 ${queued} 条` : '处理中', tone: 'plain' };
  if (state === 'waiting') return { text: '在等', tone: 'plain' };
  if (state === 'stopped') return { text: '停下了', tone: 'error' };
  return null;
}

const STOP_WORDS: Record<string, string> = {
  turn_error: '这一批没有得到回复',
  turn_timeout: '这一轮太久没有结束',
  session_lost: 'Coordinator 的进程没了',
  session_failed: 'Coordinator 的 session 出错退出',
  session_halted: 'Claude 被暂停了',
  session_stopped: 'Coordinator 的 session 被停下了',
  start_failed: 'Coordinator 没有启动起来',
  input_failed: '这一批没能送进去',
  recovery_failed: '恢复 Coordinator 没有成功',
  uncertain: '不确定这一批有没有被处理',
  interrupted: '这一轮被打断了',
  usage_limit: '额度用完了',
  end: 'end 时停下了',
};

/** Why the Router stopped, one clause: the provider's words for its error, else the stop's with the error after it. */
export function stopWords(reason: Pick<CoordinatorRouterReason, 'code' | 'error' | 'errorCode'> | null): string {
  const provider = providerErrorWords(reason?.errorCode, SIGNAL_BOX_AGENTS);
  if (provider) return provider;
  const words = (reason && STOP_WORDS[reason.code]) ?? '出错了';
  return reason?.error ? `${words}：${reason.error}` : words;
}

const SWITCH_WORDS: Record<CoordinatorSessionSwitchReason, string> = {
  requested: '你要求的',
  tokens: '上下文用得多了',
  cache_expired: '隔得久了，缓存已过期',
  dead: '原来那条会话不能用了',
  moved: '项目换了文件夹',
  interrupted: '你打断的那一轮没能停下',
};

// Records outlive the device's catalog. Preserve unfamiliar IDs verbatim.
function quotaModelName(model: string) {
  const claude = /^claude-(sonnet|opus|haiku|fable)-(\d+)-(\d+)$/.exec(model);
  if (claude) return `Claude ${claude[1]![0]!.toUpperCase()}${claude[1]!.slice(1)} ${claude[2]}.${claude[3]}`;
  const gpt = /^gpt-([\d.]+)-(astra|sol)$/.exec(model);
  if (gpt) return `GPT‑${gpt[1]} ${gpt[2] === 'astra' ? 'Astra' : 'Sol'}`;
  return model === 'gemini-helium' ? 'Gemini Helium' : model;
}

/** Why a session was switched for a new one (`session_switched`, a Worker session's `endedReason`). */
export function switchWords(reason: string): string {
  return Object.hasOwn(SWITCH_WORDS, reason) ? SWITCH_WORDS[reason as CoordinatorSessionSwitchReason] : reason;
}

const WAIT_WORDS: Record<string, string> = {
  usage_limit: '额度',
  device_offline: '设备上线',
  claude_halted: 'Claude 解除暂停',
};

/**
 * What stands under the user's words while their files are being put on the device (held:
 * 'attachments'), with why the last try did not, or once they never will (held: 'dropped': the words
 * did not go, the user sends them again); null for words that are not held (API 92).
 */
export function heldWords(entry: ThreadEntry): { text: string; tone: 'plain' | 'error' } | null {
  const { held, heldDetail: detail } = entry.placement;
  // Said by the cancelled line, not under the words.
  if (detail?.kind === 'cancelled') return null;
  if (held === 'worker') return { text: '正在等待送入 Worker 会话', tone: 'plain' };
  if (held === 'attachments') {
    if (detail?.kind !== 'retrying') return { text: '附件还在送', tone: 'plain' };
    const file = detail.file ? `${detail.file} ` : '';
    const why = deliveryWhy(detail);
    const missed = `附件还在送。${file}第 ${detail.tries} 次没送到`;
    return { text: why.words ? `${missed}，因为${why.words}` : `${missed}（报错：${why.raw}）`, tone: 'plain' };
  }
  if (held === 'dropped') {
    if (detail?.kind === 'worker_archived') return { text: '没送出：Worker 已归档', tone: 'error' };
    const file = detail?.file ? `${detail.file} ` : '附件';
    const why = detail ? deliveryWhy(detail) : null;
    const missed = `没送出：${file}没能放到设备上`;
    if (why?.words) return { text: `${missed}，因为${why.words}。要发就重发一次`, tone: 'error' };
    return { text: `${missed}。要发就重发一次${why?.raw ? `（报错：${why.raw}）` : ''}`, tone: 'error' };
  }
  return null;
}

/** Why files could not be put on the device, said in Chinese by the code (packages/sessions files.ts, the dispatcher's). */
const DELIVERY_WORDS: Record<string, string> = {
  unreachable: '设备离线',
  dispatcher_offline: '设备离线',
  dispatcher_disconnected: '设备离线',
  command_timeout: '设备没有按时答复',
  timeout: '设备没有按时答复',
  shutting_down: '设备上的 Dispatcher 正在退出',
  access_denied: '设备上没有写入权限',
  checksum_mismatch: '送到设备上的文件和原文件对不上',
};

/** The same by the OS error a message starts with (`EACCES: permission denied, mkdir '…'`). */
const OS_WORDS: [RegExp, string][] = [
  [/^(EACCES|EPERM)\b/, '设备上没有写入权限'],
  [/^ENOSPC\b/, '设备的磁盘满了'],
];

/**
 * A failed delivery's reason: `words` when it is one the page knows, else `raw`, the device's own
 * text (or the code), for the end of the line and never as its main clause.
 */
function deliveryWhy(detail: { code: string; message?: string }): { words: string | null; raw: string } {
  const message = detail.message ?? '';
  const known = Object.hasOwn(DELIVERY_WORDS, detail.code) ? DELIVERY_WORDS[detail.code] : undefined;
  const words = known ?? OS_WORDS.find(([pattern]) => pattern.test(message))?.[1] ?? null;
  return { words, raw: message || detail.code };
}

/**
 * The Router's stops that were tried again, by the Server or by the user alike: the seqs of those
 * `router_stopped` records. Since S5 a record names its batch and attempt: tried again when that block
 * has an attempt numbered higher. An older record names neither; its attempt is the lost one that ended
 * at most `PAIRED_MS` before it (both are written in one transaction, the attempt's end first), each
 * attempt standing for one record only: a record whose attempt is not known (its block's summary not
 * read, or behind) never borrows an older one, and a block whose attempts were not all given (over ten)
 * tells nothing. Either way it counts when the block's summary is behind and the Router is already back
 * on that block.
 */
export function retriedStops(
  entries: readonly ThreadEntry[],
  blocks: readonly BlockRef[],
  router: { state: string; currentBlock: number | null },
): Set<number> {
  const retried = new Set<number>();
  const taken = new Set<string>();
  const back = (block: BlockRef) =>
    block.state === 'processing' && router.currentBlock === block.n && router.state !== 'stopped';
  for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (entry.kind !== 'system.event' || entry.content.event !== 'router_stopped') continue;
    const { batch, attempt } = entry.content;
    if (batch !== undefined && attempt !== undefined) {
      const block = blocks.find((held) => held.n === batch);
      if (block && ((block.attempts ?? []).some((held) => held.n > attempt) || back(block))) retried.add(entry.seq);
      continue;
    }
    if (entry.content.reason.code !== 'session_lost') continue;
    const found = lostAttemptOf(entry.at, blocks, taken);
    if (!found) continue;
    const { block, index } = found;
    taken.add(`${block.n}/${index}`);
    if (index + 1 < block.attempts!.length || back(block)) retried.add(entry.seq);
  }
  return retried;
}

/** How long after a lost attempt's end its `router_stopped` record can be written (the same transaction). */
const PAIRED_MS = 5_000;

const lostSession = (attempt: AttemptRef) =>
  attempt.endedAt !== null && attempt.outcome === 'failed' && attempt.reason === 'session_lost';

/**
 * The lost attempt not yet `taken` that ended last within `PAIRED_MS` before `at`, among blocks whose
 * attempts are all known.
 */
function lostAttemptOf(
  at: string,
  blocks: readonly BlockRef[],
  taken: ReadonlySet<string>,
): { block: BlockRef; index: number } | null {
  const written = Date.parse(at);
  let found: { block: BlockRef; index: number; ended: number } | null = null;
  for (const block of blocks) {
    const attempts = block.attempts;
    if (!attempts || attempts.length === 0 || attempts.length !== block.attemptCount) continue;
    attempts.forEach((attempt, index) => {
      if (!lostSession(attempt) || taken.has(`${block.n}/${index}`)) return;
      const ended = Date.parse(attempt.endedAt!);
      if (ended > written || written - ended > PAIRED_MS) return;
      if (!found || ended > found.ended) found = { block, index, ended };
    });
  }
  return found;
}

/**
 * The user's request for a new Router session that still waits for the next batch (API 113): the seq of
 * the `switch_requested` record whose line says so (`systemWords`), or null. Only the last one, while the
 * request stands and the Coordinator is open, and only when the page reaches the Thread's end: on a page
 * of history the last one held may be an old request that took effect long ago; nor when a switch of the
 * Router's session follows it (A2 review P2-02): the request stands again only after a retry in a new
 * session failed, which writes no record. Entries in any order.
 */
export function pendingSwitchRequest(
  entries: readonly ThreadEntry[],
  state: { switchRequested: boolean; open: boolean; atEnd: boolean },
): number | null {
  if (!state.switchRequested || !state.open || !state.atEnd) return null;
  let last: number | null = null;
  for (const entry of entries)
    if (
      entry.kind === 'system.event' &&
      entry.content.event === 'switch_requested' &&
      (last === null || entry.seq > last)
    )
      last = entry.seq;
  return last !== null && last > lastRouterSwitch(entries) ? last : null;
}

/**
 * What a system record says, as a line of the Thread. A kind this build does not know keeps its name.
 * `retried`: a stop that was tried again (`retriedStops`). `switchPending`: the user's request for a new
 * Router session still waits (`pendingSwitchRequest`), said as the title menu says it.
 */
export function systemWords(entry: ThreadEntry, retried = false, switchPending: boolean | 'first' = false): string {
  if (entry.kind !== 'system.event') return entry.kind;
  const content = entry.content;
  if (content.event === 'session_switched') {
    if (content.reason === 'usage_limit') {
      const { fromModel, toModel } = content;
      const effort = toModel.effort ? `（${toModel.effort}）` : '';
      return `${quotaModelName(fromModel.model)} 额度用完，Coordinator 已切换到 ${quotaModelName(toModel.model)}${effort}，继续处理原请求。`;
    }
    const command = content.reason === 'recap' || content.reason === 'overview';
    if (content.who === 'router' && (content.usedTokens != null || command)) {
      const usage = content.usedTokens == null ? '' : `已用 ${content.usedTokens.toLocaleString('en-US')} token`;
      const why =
        content.reason === 'recap'
          ? '原会话没有回顾工具，已为 /recap 换到'
          : content.reason === 'overview'
            ? '原会话没有 Overview 的工具，已为 /overview 换到'
            : content.reason === 'requested'
              ? '按你的要求换到'
              : '自动换到';
      return `Coordinator 第 ${content.from} 条会话${usage}，${why}第 ${content.to} 条会话`;
    }
    return `${content.who === 'router' ? 'Coordinator' : content.who} 换了一条会话（第 ${content.to} 条）· ${switchWords(content.reason)}`;
  }
  if (content.event === 'switch_requested') {
    const { model, followsFile } = content;
    const named = model && [modelInWords(model.agent, model.model), model.effort].filter(Boolean).join(' · ');
    if (content.broadcast) {
      const b = content.broadcast;
      return [
        b.mode === 'temporary' ? '广播模型 · 已套用全局配置的临时副本' : '广播模型 · 已恢复日常全局配置',
        b.switched === 'now'
          ? '已请求立即重试'
          : b.switched === 'none'
            ? '首次会话使用'
            : switchPending
              ? '下一批话生效'
              : '',
        ...broadcastChanges(b),
      ]
        .filter(Boolean)
        .join(' · ');
    }
    const change = followsFile ? '换回配置文件里的' : '换成';
    const words = named
      ? `你把 Coordinator 的模型${change} ${named}`
      : '你要求给 Coordinator 换一条会话';
    return words + (switchPending === 'first' ? ' · 第一句话开会话时用它' : switchPending ? ' · 下一批话生效' : '');
  }
  const named = (words: string) => `${workerOf(entry)} ${words}`;
  switch (content.event) {
    case 'preference_changed':
      return content.dropped.length ? `配置已更新，取消了这些改动：${overrideNames(content.dropped)}` : '配置已更新';
    case 'models_changed':
      return modelsChangedLines(content).join('\n');
    case 'coordinator_ended':
      return content.cause === 'system_upgrade'
        ? '系统升级，这个 Coordinator 已结束，可以 Reopen'
        : '这个 Coordinator end 了';
    case 'coordinator_reopened':
      return 'Reopen 了，接着做';
    case 'router_stopped':
      if (retried) return `Coordinator 停下了 · ${stopWords(content.reason)} · 已重试`;
      return content.reason.errorCode
        ? `Coordinator 停下了 · ${startErrorReason(content.reason.errorCode) ?? content.reason.errorCode}`
        : 'Coordinator 停下了';
    case 'router_interrupted':
      return '你打断了 Coordinator 的一轮';
    case 'router_waiting':
      return `Coordinator 在等${WAIT_WORDS[content.reason.code] ?? ''}`;
    case 'start_failed':
      return named('没有启动起来');
    case 'ended':
    case 'recovered':
      return restartWords([entry]);
    case 'recovery_failed':
      return named('恢复没有成功');
    case 'waiting':
      return named(`在等${WAIT_WORDS[content.wait] ?? ''}`);
    case 'resumed':
      return named('不用等了，接着做');
    case 'input_failed':
      return named('有一条没能送进去');
    case 'input_unknown':
      return named('有一条不确定送没送到');
    case 'reminder_due': {
      const reminders = content.reminders ?? [];
      if (systemDetail(entry).length === 0) return `提醒到点：${firstLine(reminders[0]?.text ?? '')}`;
      if (entry.truncated) return `至少 ${reminders.length} 个提醒到点`;
      return reminders.length > 1 ? `${reminders.length} 个提醒到点` : '提醒到点';
    }
    case 'worker_stalled':
      // Either line counts from the turn's end here: nothing happens on the session after it.
      if (content.backgroundOnly) {
        const tasks = content.backgroundTaskDetails ?? [];
        const descriptions = tasks
          .slice(0, 5)
          .map((task) => task.description)
          .filter(Boolean);
        const extra = tasks.length > 5 ? `，另有 ${tasks.length - 5} 个` : '';
        const detail = descriptions.length ? '：' + descriptions.join('、') + extra : '';
        return `${content.worker} 在等后台任务，回合已结束 ${formatSpan(Date.parse(entry.at) - Date.parse(content.since))}${detail}`;
      }
      if (content.line === 'turn') {
        const ago = content.lastOutputAt ? minutesBetween(content.lastOutputAt, entry.at) : null;
        const recent = ago === null ? '' : ago === 0 ? '，刚刚还有输出' : `，${ago} 分钟前还有输出`;
        return `${content.worker} ${stallLength(content.line, content.since, entry.at)}${recent}${
          content.activity ? `，在做 ${firstLine(content.activity)}` : ''
        }`;
      }
      return `${content.worker} 停滞：${stallLength(content.line, content.since, entry.at)}${
        content.activity ? `，在做 ${firstLine(content.activity)}` : ''
      }`;
    case 'worker_wait_check':
      return `已让 ${content.worker} 检查后台任务（第 ${content.count} 次，最老的已运行 ${formatSpan(
        Date.parse(entry.at) - Date.parse(content.oldestSince),
      )}）`;
    case 'conversation_idle':
      return `${content.worker} 等你继续说话或交回，已空闲 ${minutesBetween(content.since, entry.at)} 分钟`;
    case 'worker_idle':
      return `${content.worker} 空闲 ${minutesBetween(content.since, entry.at)} 分钟`;
    case 'quiet': {
      // A preview cut short keeps only the Tasks that fit: a floor, the whole record has the number (review B5).
      const count = `${entry.truncated ? '至少' : ''}还有 ${(content.tasks ?? []).length} 个 Task 没做完`;
      const shelved = content.shelved?.length ? `，你搁置了 ${content.shelved.map(({ id }) => id).join('、')}` : '';
      return `没人在工作，${count}${shelved}`;
    }
    case 'task_check': {
      const tasks = content.tasks ?? [];
      const shortest = Math.min(...tasks.map(({ since }) => Date.parse(entry.at) - Date.parse(since)));
      return `Task 检查：${tasks.map(({ id }) => id).join('、')} 超过 ${formatSpan(shortest)}没人在做，已让 Coordinator 看一下`;
    }
    case 'flag_check': {
      const flags = content.flags ?? [];
      const ids = (of: typeof flags) => of.map(({ id }) => id).join('、');
      const stale = flags.filter((flag) => flag.stale);
      const finished = flags.filter((flag) => !flag.stale);
      const why = [
        stale.length > 0 && `${ids(stale)} 在工作时段里有 ${formatSpan(content.everyMs)}没更新`,
        finished.length > 0 && `${ids(finished)} 关联的 Task 都结束了`,
      ];
      return `Flag 检查：${why.filter(Boolean).join('，')}，已让 Coordinator 看一下`;
    }
    case 'file_check': {
      const files = content.files ?? [];
      const ids = files.map(({ id }) => id);
      // A night of work can hand in dozens. A preview cut short keeps those that fit.
      const cut = entry.truncated || ids.length > 6;
      const which = cut ? `${ids.slice(0, 5).join('、')} 等${entry.truncated ? '至少' : ''} ${ids.length} 份文件` : `${ids.join('、')} `;
      return `文件检查：${which}交给你超过 ${formatWorkSpan(content.everyMs)}还没打开过，已让 Coordinator 看一下`;
    }
    case 'quota_alert': {
      const reset = content.resetsAt === null ? '' : `，${resetDay(content.resetsAt)} 重置`;
      const left = `${quotaName(content.agent, content.window)}还剩 ${content.left}%（低于 ${content.below}%）`;
      return `额度提醒：${left}${reset}。已把配置里的要求告诉 Coordinator`;
    }
    case 'quota_recovered':
      return `${quotaName(content.agent, content.window)}已重置，已告诉 Coordinator 可以恢复原来的模型`;
    case 'btw_failed':
      return `${content.worker} 没有答成你顺便问的问题`;
    case 'worktree_recycled': {
      const kept = content.preservedPath === null ? '' : `。里面的 tmp/ 存到了 ${shortPath(content.preservedPath)}`;
      return `worktree ${content.name} 有 ${unusedSpan(content.since, entry.at)}没人用，已合入 ${content.target}，系统回收了它${kept}`;
    }
    case 'worktree_idle': {
      const maker = content.madeBy ? `（「${content.madeBy.title ?? content.madeBy.id}」建的）` : ' ';
      return `worktree ${content.name}${maker}有 ${unusedSpan(content.since, entry.at)}没人用，${leftIn(content)}，系统没有回收，已让 Coordinator 处理`;
    }
    case 'worktree_restore_failed':
      return `worktree ${content.name} 没能在原处（${shortPath(content.path)}）接回来，${content.workers.join('、')} 的会话开不了，已让 Coordinator 处理：${content.problem}`;
    case 'quota_alerts_switched':
      return content.on ? '你打开了额度提醒' : '你关闭了额度提醒';
    case 'guidelines_changed':
      return guidelineChangesWords(content.changes ?? []);
    case 'autopilot_switched':
      return `Autopilot：${switchedWords(content)}`;
    case 'deputy_preferences_changed':
      return preferencesWords(content);
    case 'autopilot_report':
      return reportWords(content);
    case 'file_reviewed':
      return `deputy ${reviewedWords(content)}`;
    case 'question_decided':
      return `deputy ${decidedLine(content)}`;
    case 'taken_over':
      return `你接管了 ${content.worker}`;
    case 'handed_back':
      return `你交回了 ${content.worker}，${content.summary === false ? '没有写总结' : '请它写总结'}`;
    case 'worker_reactivated':
      return `你重新启用了 ${content.worker}`;
    case 'worker_archived':
      return `你归档了 ${content.worker}`;
    case 'interrupt_requested':
      // The request, not the outcome: the turn may end on its own before the interrupt reaches it. How it
      // ended is said where it ended, in the Worker's session.
      return `你请求打断 ${content.worker}`;
    case 'user_cancelled_questions':
      return '你已取消 ' + content.questions.join('、') + (content.reason ? ' · ' + content.reason : '');
    case 'questions_cancelled':
      return `你直接对 ${content.worker} 说了话，替它问的 ${content.questions.join('、')} 已取消`;
    case 'proposal_reminder':
      return `Worker 提的 ${entry.links.join('、')} 还没发给你，已提醒 Coordinator 处理`;
    case 'review_reminder':
      return `${(content.files ?? []).map(({ id }) => id).join('、')} 还没请你审阅，已提醒 Coordinator 处理`;
    case 'flag_reminder':
      return `${entry.links.join('、')} 你报告了已处理，已提醒 Coordinator 确认`;
    // Its predecessor, in old Threads only.
    case 'approval_reminder':
      return `${entry.links.join('、')} 还没请你审阅，已提醒 Coordinator 处理`;
    case 'attachment_delivery_failed':
      // Its entry's seq is shown nowhere on the page: the file names the words, under which the same file stands.
      return `${content.file ? `${content.file} ` : '附件'}没能放到设备上，${content.worker ? `给 ${content.worker} 的` : '带着它的'}那句话没有送出`;
    default:
      return (content as { event: string }).event;
  }
}

/** 「7 天」, whole days from two on: hours say nothing of a directory that lay there for days. */
function unusedSpan(since: string, until: string): string {
  const ms = Date.parse(until) - Date.parse(since);
  const days = Math.floor(ms / 86_400_000);
  return days < 2 ? formatSpan(ms) : `${days} 天`;
}

/** What the system would have lost with a worktree: why it left it. */
function leftIn({ seen, target }: { seen: { ahead: number | null; dirty: number | null }; target: string }): string {
  const left = [
    seen.ahead ? `${seen.ahead} 个提交还没合入 ${target}` : null,
    seen.dirty ? `${seen.dirty} 个文件没提交` : null,
  ].filter((what) => what !== null);
  return left.length ? left.join('、') : `没能确认它已合入 ${target}`;
}

/** 「12 月 25 日 09:00」, always with its day: the record is read on other days too. */
function resetDay(iso: string): string {
  const date = new Date(iso);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${formatClock(iso)}`;
}

/**
 * What a system record carries beyond its line, each whole, to show under it: the due reminders' words
 * (review B4: what is on a second line is part of what the Router was told), what the user wrote for a quota
 * alert, what a guideline said before it was changed. None when the line says it all: one reminder of one line,
 * however long (the line wraps, `systemWraps`).
 */
export function systemDetail(entry: ThreadEntry): string[] {
  if (entry.kind !== 'system.event') return [];
  if (entry.content.event === 'quota_alert') return [entry.content.instructions];
  if (entry.content.event === 'deputy_preferences_changed') {
    const { old, new: now } = entry.content;
    return [old && `原来是：${old}`, now].filter(Boolean);
  }
  if (entry.content.event === 'guidelines_changed')
    return (entry.content.changes ?? []).flatMap(({ from }) => (from ? [`原来是：${from}`] : []));
  if (entry.content.event !== 'reminder_due') return [];
  const reminders = entry.content.reminders ?? [];
  if (!entry.truncated && reminders.length === 1 && singleLine(reminders[0]!.text)) return [];
  return reminders.map((reminder) => reminder.text);
}

/**
 * A system record whose line carries words the Router was told, a due reminder's, or says which Worker's
 * process stopped or came back and what it lost: the line wraps rather than ending in an ellipsis, since how
 * much of one line a row shows depends on its width, and the words cut off can turn the meaning around
 * (review B4). So do a quota alert, the one that the models changed, a line for each alias, the user's own
 * guidelines: a removed one is read here only, what became of a worktree, whose path or reason comes last, and the
 * files the user has not opened, whose IDs come before what is said of them.
 */
export function systemWraps(entry: ThreadEntry): boolean {
  const wrapping = [
    ...['reminder_due', 'ended', 'recovered', 'models_changed', 'quota_alert', 'guidelines_changed'],
    ...['worktree_recycled', 'worktree_idle', 'worktree_restore_failed', 'file_check'],
    ...['autopilot_switched', 'autopilot_report', 'deputy_preferences_changed', 'file_reviewed'],
  ];
  return entry.kind === 'system.event' && wrapping.includes(entry.content.event);
}

/** At most one line that is not blank. */
function singleLine(text: string): boolean {
  return text.split('\n').filter((line) => line.trim() !== '').length <= 1;
}

/** Whole minutes from `since` to `until`, never below zero. */
function minutesBetween(since: string, until: string): number {
  return Math.max(0, Math.floor((new Date(until).getTime() - new Date(since).getTime()) / 60_000));
}

/**
 * Which line a stalled Worker is over, and how far: 「15 分钟没有输出」, 「这一轮已经跑了 72 分钟」. The
 * Thread's record counts to when it was written, a Worker's session head to now (10b).
 */
export function stallLength(line: 'silent' | 'turn', since: string, until: string): string {
  const minutes = minutesBetween(since, until);
  return line === 'silent' ? `${minutes} 分钟没有输出` : `这一轮已经跑了 ${minutes} 分钟`;
}

/** A one-line excerpt: the first line that is not blank, without the marks of `code` and **bold**. */
export function excerpt(text: string): string {
  return firstLine(text)
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1');
}

/** What a turn that did not complete says of itself, null for one that did. */
export function brokenTurnWords(outcome: string, error: string | null): string | null {
  if (outcome === 'interrupted') return '这一轮被打断了';
  if (outcome === 'usage_limit') return '额度用完了';
  if (outcome === 'error') return error ? `这一轮出错了：${error}` : '这一轮出错了';
  return null;
}

/** A Worker's reply in one line. A turn that broke before a word was said (Pi puts no error in the reply) says why. */
export function workerReplyLine({
  reply,
  outcome,
  error,
}: Pick<(ThreadEntry & { kind: 'worker.turn_end' })['content'], 'reply' | 'outcome' | 'error'>): string {
  return excerpt(reply) || excerpt(brokenTurnWords(outcome, error) ?? '');
}

/** The first line of a text, for a one-line excerpt. */
export function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim() !== '') ?? '';
}

// A line written by the user or an agent: **bold**, `code`, and the Worker names and short IDs in it,
// which are references.

export type InlineToken =
  | { kind: 'text'; text: string; raw: string }
  | { kind: 'bold'; text: string; raw: string }
  | { kind: 'code'; text: string; raw: string }
  | { kind: 'worker'; text: string; raw: string }
  | { kind: 'ref'; text: string; raw: string };

const WORD = /[A-Za-z0-9_-]/;

const sortedNames = new WeakMap<readonly string[], readonly string[]>();

/** Splits a line into its pieces; the pieces' `raw` put back together is the line itself. */
export function inlineTokens(line: string, workerNames: readonly string[]): InlineToken[] {
  let names = sortedNames.get(workerNames);
  if (!names) {
    names = [...workerNames].sort((a, b) => b.length - a.length);
    sortedNames.set(workerNames, names);
  }
  const codePattern = /`([^`\n]+)`/y;
  const boldPattern = /\*\*([^*\n]+)\*\*/y;
  const refPattern = /(?:A[1-9]\d*(?:-[1-9]\d*)?|[TFDQ#][1-9]\d*)/y;
  const tokens: InlineToken[] = [];
  let plainStart = 0;
  const push = (token: InlineToken) => {
    if (plainStart < at) {
      const plain = line.slice(plainStart, at);
      tokens.push({ kind: 'text', text: plain, raw: plain });
    }
    plainStart = at + token.raw.length;
    tokens.push(token);
  };
  // Not part of a longer word, a path or a file name: docs/search-api.md holds no Worker.
  const standsAlone = (at: number, length: number) => {
    const before = line[at - 1] ?? '';
    const after = line[at + length] ?? '';
    const joined = (mark: string, next: string) => (mark === '/' || mark === '.') && WORD.test(next);
    return (
      !WORD.test(before) &&
      before !== '/' &&
      !(before === '.' && WORD.test(line[at - 2] ?? '')) &&
      !WORD.test(after) &&
      !joined(after, line[at + length + 1] ?? '')
    );
  };

  let at = 0;
  while (at < line.length) {
    codePattern.lastIndex = at;
    const code = codePattern.exec(line);
    if (code) {
      push({ kind: 'code', text: code[1]!, raw: code[0] });
      at += code[0].length;
      continue;
    }
    boldPattern.lastIndex = at;
    const bold = boldPattern.exec(line);
    if (bold) {
      push({ kind: 'bold', text: bold[1]!, raw: bold[0] });
      at += bold[0].length;
      continue;
    }
    const name = names.find((candidate) => line.startsWith(candidate, at) && standsAlone(at, candidate.length));
    if (name) {
      push({ kind: 'worker', text: name, raw: name });
      at += name.length;
      continue;
    }
    refPattern.lastIndex = at;
    const ref = refPattern.exec(line);
    if (ref && standsAlone(at, ref[0].length)) {
      push({ kind: 'ref', text: ref[0], raw: ref[0] });
      at += ref[0].length;
      continue;
    }
    at += 1;
  }
  const plain = line.slice(plainStart);
  if (plain) tokens.push({ kind: 'text', text: plain, raw: plain });
  return tokens;
}
