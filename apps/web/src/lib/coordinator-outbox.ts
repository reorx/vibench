import { ATTACHMENTS_PER_ISSUE } from '@vibench/connection/attachments';
import { UnconfirmedResponseError } from './api/client.ts';
import { operations } from './page-operations.ts';
import type { CoordinatorMessageInput, Item, UserMessageItem } from './api/types.ts';
import { keptAttachments } from './attachments.ts';
import { type DraftContent, fromKept, keptOf, release, workerDraftKey } from './coordinator-draft.ts';
import { answerLost, sendRefusal } from './coordinator-error.ts';
import { keptTarget, replyRefs } from './coordinator-refs.ts';
import type { ThreadEntry } from './coordinator-thread.ts';

// The user's words on their way to the host (kb/plans/2026-12-22-instant-send/index.md): pressed, they leave the
// draft for here, and the page draws them at the end of the conversation at once. One list per conversation, the
// Router's and each Worker's session's, under the drafts' keys. Of each list one message is on its way at a time:
// sent together, nothing says which arrives first.
//
// Words go again by themselves for two minutes from the press, when the answer was lost or once the connection is
// back; the host knows them by their `sendId` and writes them once. After that they wait for the user, as words the
// host refused do: an order from a while ago must not go out by itself. What was pressed after them waits behind.
//
// The list is in this tab's storage, so a reload goes on with it: the uploads by their ids, no bytes. A copy of the
// tab sends the same `sendId`s.

/** Nothing is said of words confirmed within it. */
const QUIET_MS = 600;
const SLOW_MS = 8000;
/** The connection away for less is not said, as at the top of the page (connection-signal.ts). */
const AWAY_GRACE_MS = 2000;
const GIVE_UP_MS = 120_000;
/** One request without an answer for so long is broken off. */
const REQUEST_MS = 15_000;
const RETRY_MS = [1000, 2000, 4000, 8000];
/** How long a bubble takes to fill (coordinator.css). */
const FILLING_MS = 200;
/** How long the pictures of a message that left the list are kept: the host's own are read meanwhile. */
const PICTURES_MS = 30_000;
const STORAGE_KEY = 'vibench.coordinator-outbox';

/** Words said in a Worker's session, and what the page saw as they were. */
export interface Talk {
  name: string;
  /** Whether the user had taken it over: the host refuses the words when that has changed. */
  takenOver: boolean;
  reactivate?: true;
  /** The last item of the session it had, for telling these words from earlier ones on its timeline; null: not read. */
  after: { session: string; item: number } | null;
  /** It was the first the user said to this Worker: the page offers to take it over once it arrived. */
  first?: true;
}

/** One message of the list. A change makes a new object. */
export interface Outgoing extends DraftContent {
  /** What the host knows it by, however often it goes. */
  sendId: string;
  /** Absent: from the Router's input. */
  to?: Talk;
  /** When it was pressed, or last asked for again: the two minutes count from it. */
  at: number;
  /** received: the host has it, and the conversation read so far does not. */
  state: 'waiting' | 'trying' | 'failed' | 'received';
  /** It may have reached the host. */
  left: boolean;
  /** Why it did not go, once failed: as it stands under the bubble. */
  why?: string;
  /** Its number in the Thread, once received. */
  seq?: number;
}

export interface OutboxOptions {
  /** Sends it, the files by their upload ids; answers the entry the host wrote, or wrote before. */
  deliver: (id: string, row: Outgoing, signal: AbortSignal) => Promise<ThreadEntry>;
  clock: { now: () => number; after: (ms: number, run: () => void) => () => void };
  /** Since when the page has been away from the host; undefined while connected. */
  connection: { downSince: () => number | undefined; watch: (listener: () => void) => () => void };
  /** Whether a request that failed so was never handed over. Only the tunnel can tell. */
  surelyUnsent: (error: unknown) => boolean;
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
  newId: () => string;
}

export interface Outbox {
  /** Reads what a reload left for this host, and goes on with it; another host's is thrown away. */
  start(host: string): void;
  /** The messages under `key` in the order pressed: the same array while nothing changed. */
  rows(key: string): readonly Outgoing[];
  /** Takes the words over and sends them when their turn comes; returns their `sendId`. */
  send(id: string, content: DraftContent, to?: Talk): string;
  /** The user asks for a failed one again; `takenOver`: as the page has it now. */
  retry(key: string, sendId: string, takenOver?: boolean): void;
  /** Takes one out for the input; null when it is gone or may be on its way. */
  takeBack(key: string, sendId: string): DraftContent | null;
  /**
   * The Thread now has `entries`, and its end from `endFrom` on: the messages among them have arrived, and the
   * Router's leave the list.
   */
  settle(id: string, entries: readonly ThreadEntry[], endFrom?: number): void;
  /** Drops messages said to a Worker that its session shows by now, up to the item `passed` of its timeline. */
  drop(key: string, sendIds: readonly string[], passed?: Talk['after']): void;
  /** How long the bubble of a message drawn from this list has been filling: 0 while in it, undefined once done. */
  filling(sendId: string): number | undefined;
  /** This page's own picture of a file of a message, also a moment after it left the list. */
  picture(sendId: string, name: string): string | undefined;
  /** Since when the page has been away from the host, as the words under the bubbles count it. */
  downSince(): number | undefined;
  /** Once for each message, as soon as the host is known to have it. */
  onReceived(listener: (key: string, row: Outgoing, entry: ThreadEntry) => void): () => void;
  /** Another account or host: forgets every message, the ones on their way too. */
  clear(): void;
  subscribe(listener: () => void): () => void;
}

/** What one list is doing. */
interface Lane {
  flight?: { sendId: string; controller: AbortController; before: boolean; stop: () => void };
  /** The wait before the next try. */
  wait?: () => void;
  /** The end of the two minutes of the first one. */
  deadline?: () => void;
  tries: number;
}

const NONE: readonly Outgoing[] = [];

export function createOutbox(options: OutboxOptions): Outbox {
  const { clock, connection } = options;
  let host: string | undefined;
  let lists: Readonly<Record<string, readonly Outgoing[]>> = {};
  let lanes = new Map<string, Lane>();
  /** When the host was known to have a message, and the messages that left the list a moment ago. */
  let arrived = new Map<string, number>();
  let gone = new Map<string, Outgoing>();
  let connected = connection.downSince() === undefined;
  const listeners = new Set<() => void>();
  const receivers = new Set<(key: string, row: Outgoing, entry: ThreadEntry) => void>();
  const rows = (key: string) => lists[key] ?? NONE;
  const lane = (key: string) => {
    const held = lanes.get(key) ?? { tries: 0 };
    lanes.set(key, held);
    return held;
  };

  const set = (key: string, next: readonly Outgoing[]) => {
    const { [key]: _, ...others } = lists;
    lists = next.length > 0 ? { ...others, [key]: next } : others;
    keep(options.storage, host, lists);
    for (const listener of listeners) listener();
  };
  const patch = (key: string, sendId: string, change: Partial<Outgoing>) =>
    set(
      key,
      rows(key).map((row) => (row.sendId === sendId ? { ...row, ...change } : row)),
    );
  const find = (key: string, sendId: string) => rows(key).find((row) => row.sendId === sendId);

  /** Nothing of the list runs on: no request, no wait. */
  const rest = (key: string) => {
    const { flight, wait, deadline } = lane(key);
    wait?.();
    deadline?.();
    flight?.stop();
    lanes.set(key, { tries: 0 });
    flight?.controller.abort();
  };

  /** Has the first message of the list go if it can. `asked`: by the user, who is not told to wait for the connection. */
  const pump = (key: string, asked = false) => {
    const at = lane(key);
    const row = first(rows(key));
    if (!row || row.state === 'failed') return;
    const over = row.at + GIVE_UP_MS - clock.now();
    if (over <= 0) return giveUp(key, row);
    at.deadline?.();
    at.deadline = clock.after(over, () => pump(key));
    if (at.flight || at.wait || (!connected && !asked)) return;
    attempt(key, row);
  };

  const giveUp = (key: string, row: Outgoing) => {
    rest(key);
    patch(key, row.sendId, {
      state: 'failed',
      why: row.left ? '2 分钟没收到确认，可能已经送到' : '没发出去：断开超过 2 分钟',
    });
  };

  const attempt = (key: string, row: Outgoing) => {
    const at = lane(key);
    const { sendId, left: before } = row;
    const controller = new AbortController();
    const flight = { sendId, controller, before, stop: clock.after(REQUEST_MS, () => lost(key, flight, true)) };
    at.flight = flight;
    // Said before it goes: a page gone meanwhile leaves words that may have arrived.
    patch(key, sendId, { state: 'trying', left: true });
    options.deliver(idOf(key), find(key, sendId)!, controller.signal).then(
      (entry) => received(key, sendId, entry),
      (error: unknown) => {
        if (lane(key).flight !== flight) return;
        if (answerLost(error) || error instanceof UnconfirmedResponseError)
          return lost(key, flight, !options.surelyUnsent(error));
        rest(key);
        patch(key, sendId, { state: 'failed', why: `没发出去：${sendRefusal(error)}` });
      },
    );
  };

  /** No answer to this try: again after a while, or once connected. */
  const lost = (key: string, flight: NonNullable<Lane['flight']>, maybe: boolean) => {
    const at = lane(key);
    flight.stop();
    at.flight = undefined;
    flight.controller.abort();
    patch(key, flight.sendId, { state: 'waiting', left: flight.before || maybe });
    if (connected) {
      at.wait = clock.after(RETRY_MS[Math.min(at.tries, RETRY_MS.length - 1)]!, () => {
        at.wait = undefined;
        pump(key);
      });
      at.tries += 1;
    }
    pump(key);
  };

  /** The host has it, by its answer or the Thread, whichever says so first; also after it was given up. */
  const received = (key: string, sendId: string, entry: ThreadEntry) => {
    const row = find(key, sendId);
    if (!row || row.state === 'received') return;
    const { flight } = lane(key);
    if (first(rows(key)) === row) {
      // The request may still be waiting for the answer the Thread gave: nobody needs it.
      if (flight) lane(key).flight = undefined;
      flight?.stop();
      rest(key);
    }
    arrived.set(sendId, clock.now());
    patch(key, sendId, { state: 'received', left: true, why: undefined, seq: entry.seq });
    for (const receiver of receivers) receiver(key, find(key, sendId)!, entry);
    pump(key);
  };

  /** The user dealt with the first one, by asking for it again or taking it back: the two minutes of what waits begin now. */
  const renewed = (list: readonly Outgoing[]) => {
    const now = clock.now();
    return list.map((row) => (row.state === 'waiting' && row.at < now ? { ...row, at: now } : row));
  };

  connection.watch(() => {
    const now = connection.downSince() === undefined;
    if (now === connected) return;
    connected = now;
    for (const key of Object.keys(lists)) {
      const at = lane(key);
      // It went before the connection was lost: whatever became of it, no answer comes on that one.
      if (connected && at.flight) lost(key, at.flight, true);
      at.wait?.();
      at.wait = undefined;
      at.tries = 0;
      if (connected) pump(key);
    }
    for (const listener of listeners) listener();
  });

  return {
    start: (to) => {
      host = to;
      lists = kept(options.storage, to);
      keep(options.storage, host, lists);
      for (const listener of listeners) listener();
      for (const key of Object.keys(lists)) pump(key);
    },
    rows,
    send: (id, { text, attachments, reply }, to) => {
      const key = to ? workerDraftKey(id, to.name) : id;
      const sendId = options.newId();
      operations.begin('message', sendId);
      const row: Outgoing = {
        text,
        attachments,
        ...(reply && { reply }),
        ...(to && { to }),
        sendId,
        at: clock.now(),
        state: 'waiting',
        left: false,
      };
      set(key, [...rows(key), row]);
      pump(key);
      return sendId;
    },
    retry: (key, sendId, takenOver) => {
      const row = find(key, sendId);
      if (row?.state !== 'failed') return;
      const to = row.to && { ...row.to, takenOver: takenOver ?? row.to.takenOver };
      const again: Outgoing = { ...row, ...(to && { to }), state: 'waiting', why: undefined };
      set(key, renewed(rows(key).map((held) => (held === row ? again : held))));
      pump(key, true);
    },
    takeBack: (key, sendId) => {
      const row = find(key, sendId);
      if (!row || !(row.state === 'failed' || (row.state === 'waiting' && !row.left))) return null;
      const list = rows(key).filter((held) => held !== row);
      set(key, row.state === 'failed' ? renewed(list) : list);
      pump(key);
      return { text: row.text, attachments: row.attachments, ...(row.reply && { reply: row.reply }) };
    },
    settle: (id, entries, endFrom) => {
      const mine = Object.keys(lists).filter((key) => idOf(key) === id);
      if (mine.length === 0) return;
      const read = bySendId(entries);
      for (const key of mine) {
        for (const row of rows(key)) {
          const entry = read.get(row.sendId);
          if (entry) received(key, row.sendId, entry);
        }
        if (key !== id) continue;
        const left = unsettled(rows(key), entries, endFrom);
        if (left.length === rows(key).length) continue;
        for (const row of rows(key)) if (!left.includes(row)) leave(row);
        set(key, left);
      }
    },
    drop: (key, sendIds, passed) => {
      if (sendIds.length === 0) return;
      const gone = rows(key).filter((row) => sendIds.includes(row.sendId));
      for (const row of gone) leave(row);
      if (gone.length > 0)
        set(
          key,
          rows(key)
            .filter((row) => !gone.includes(row))
            // Theirs come after: the same words said twice are two items.
            .map((row) => (row.to && passed ? { ...row, to: { ...row.to, after: later(row.to.after, passed) } } : row)),
        );
    },
    filling: (sendId) => {
      const at = arrived.get(sendId);
      if (at === undefined) return held(sendId) && 0;
      const since = clock.now() - at;
      return since < FILLING_MS ? since : undefined;
    },
    picture: (sendId, name) =>
      (held(sendId) ?? gone.get(sendId))?.attachments.find((item) => item.name === name)?.url,
    downSince: connection.downSince,
    onReceived: (listener) => {
      receivers.add(listener);
      return () => receivers.delete(listener);
    },
    clear: () => {
      for (const key of [...lanes.keys()]) rest(key);
      for (const row of [...Object.values(lists).flat(), ...gone.values()]) release(row.attachments);
      lanes = new Map();
      arrived = new Map();
      gone = new Map();
      lists = {};
      keep(options.storage, host, lists);
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  function held(sendId: string): Outgoing | undefined {
    return Object.values(lists)
      .flat()
      .find((row) => row.sendId === sendId);
  }

  /** The conversation draws it from now on. */
  function leave(row: Outgoing) {
    gone.set(row.sendId, row);
    clock.after(PICTURES_MS, () => {
      // Cleared meanwhile: let go of already.
      if (!gone.delete(row.sendId)) return;
      arrived.delete(row.sendId);
      release(row.attachments);
    });
  }
}

/** What a message is sent with besides its words (POST /messages). */
export function outgoingInput({
  sendId,
  attachments,
  reply,
  to,
}: Outgoing): { attachments: string[]; target: Omit<CoordinatorMessageInput, 'text' | 'attachments'> } {
  return {
    attachments: attachments.flatMap(({ upload }) => (upload ? [upload.id] : [])),
    target: {
      sendId,
      ...(reply && { refs: replyRefs(reply) }),
      ...(to && {
        to: to.name,
        via: 'session',
        takenOver: to.takenOver,
        ...(to.reactivate && { reactivate: true }),
      }),
    },
  };
}

/** The one whose turn it is: the first the host is not known to have. */
export function first(rows: readonly Outgoing[]): Outgoing | undefined {
  return rows.find((row) => row.state !== 'received');
}

/** Whether something of the list goes, or will go by itself. */
export function inFlight(rows: readonly Outgoing[]): boolean {
  const row = first(rows);
  return row !== undefined && row.state !== 'failed';
}

/** The Coordinator a list is of: its own id, or the part of a Worker's key before the name. */
function idOf(key: string): string {
  return key.split('\u0000', 1)[0]!;
}

function bySendId(entries: readonly ThreadEntry[]): Map<string, ThreadEntry> {
  return new Map(entries.flatMap((entry) => (entry.sendId === undefined ? [] : [[entry.sendId, entry]])));
}

/**
 * The messages the Thread read so far does not have, for its end: by their `sendId`, never by their words, which the
 * user may say twice. One the host has from before `endFrom`, where what is read up to the Thread's end begins, is in
 * a stretch not read, and not at its end. A later entry alone does not say so: a receipt can be there before what came
 * before it is read.
 */
export function unsettled(
  rows: readonly Outgoing[],
  entries: readonly ThreadEntry[],
  endFrom = 0,
): readonly Outgoing[] {
  if (rows.length === 0) return rows;
  const read = bySendId(entries);
  const left = rows.filter((row) => !read.has(row.sendId) && !(row.seq !== undefined && row.seq < endFrom));
  return left.length === rows.length ? rows : left;
}

/**
 * What became, on a Worker's timeline, of the messages the host has. `landed`: shown there, or not to be shown any
 * more: these leave the list, the last of them being the item `passed`. `hidden`: the foot of the session draws them
 * with what they wait for (unsentTalk), or the timeline came before the answer: that they arrived is a guess until
 * then, and they are drawn again if the host refuses them after all.
 * The others keep their bubble: the host has them, and the session shows them only once the Worker got them (measured:
 * 30 ms, 0.3 s when the session is resumed first, and not at all while its device is away).
 *
 * The timeline does not say which message an item is of. It is the first of the user's after the press that nothing
 * else was found for, with the same words; with files the words change (their paths), and a Worker started for them
 * has them in its brief.
 */
export function landing(
  rows: readonly Outgoing[],
  session: { sessionId: string; items: readonly Item[] | null; hasOlder?: boolean },
  entries: readonly ThreadEntry[],
): { landed: string[]; hidden: string[]; passed: Talk['after'] } {
  const read = bySendId(entries);
  const landed: string[] = [];
  const hidden: string[] = [];
  let reached: Talk['after'] = null;
  if (rows.length === 0) return { landed, hidden, passed: reached };
  let passed = 0;
  const inputs = (session.items ?? []).filter((item): item is UserMessageItem => item.kind === 'user_message');
  const oldest = session.hasOlder ? session.items?.[0]?.id : undefined;
  for (const row of rows) {
    const entry = read.get(row.sendId);
    const after = row.to?.after;
    const base = Math.max(passed, after?.session === session.sessionId ? after.item : 0);
    if (row.state !== 'received' && !entry) {
      // Only what can hardly be anything else: tried, and its very words, in the session it was said in.
      if (row.state === 'failed' || !row.left || row.attachments.length > 0) continue;
      if (after?.session !== session.sessionId) continue;
      const item = inputs.find((input) => input.id > base && !input.origin && input.text === row.text);
      if (!item) continue;
      passed = item.id;
      hidden.push(row.sendId);
      continue;
    }
    const held = entry?.placement.held;
    if (held === 'attachments' || held === 'worker') {
      hidden.push(row.sendId);
      continue;
    }
    if (held === 'dropped') {
      landed.push(row.sendId);
      continue;
    }
    const item = inputs.find((input) => input.id > base && isOf(input, row));
    if (item) {
      passed = item.id;
      reached = { session: session.sessionId, item: item.id };
    }
    if (item || (oldest !== undefined && oldest > base)) landed.push(row.sendId);
  }
  return { landed, hidden, passed: reached };
}

function later(known: Talk['after'], passed: NonNullable<Talk['after']>): Talk['after'] {
  return known?.session === passed.session && known.item > passed.item ? known : passed;
}

function isOf(item: UserMessageItem, row: Outgoing): boolean {
  if (item.origin === 'coordinator_brief') return row.attachments.length > 0 || item.text.includes(row.text);
  if (item.origin) return false;
  return row.attachments.length > 0 || item.text === row.text;
}

/** What stands under a bubble, and what the user can do there. */
export interface SendingWords {
  /** Empty: nothing to say yet. */
  text: string;
  /** Something is going on: the dots. */
  busy?: boolean;
  failed?: boolean;
  retry?: boolean;
  /** 放回输入框. */
  back?: boolean;
  /** When this says something else without anything new. */
  changesAt?: number;
}

const HEAD_WAITS = '等上一条发出';

/**
 * What to say under one message. `head`: its turn, nothing before it. `ended`: the Coordinator has no input any more
 * to put words back in.
 */
export function sendingWords(
  row: Outgoing,
  {
    head,
    downSince,
    ended = false,
    now,
  }: { head: boolean; downSince: number | undefined; ended?: boolean; now: number },
): SendingWords {
  if (row.state === 'received') return { text: '' };
  if (row.state === 'failed') return { text: row.why ?? '没发出去', failed: true, retry: true, back: !ended };
  const back = !row.left && row.state === 'waiting' && !ended;
  if (now < row.at + QUIET_MS) return { text: '', changesAt: row.at + QUIET_MS };
  if (!head) return { text: HEAD_WAITS, back };
  const away = downSince === undefined ? undefined : downSince + AWAY_GRACE_MS;
  if (away !== undefined && now >= away) return { text: '连接断开，恢复后自动发送', back };
  const slow = now > row.at + SLOW_MS;
  const changes = [away, slow ? undefined : row.at + SLOW_MS + 1].filter((at) => at !== undefined);
  return {
    text: slow ? '网络较慢，还在发送' : '发送中',
    busy: true,
    ...(changes.length > 0 && { changesAt: Math.min(...changes) }),
  };
}

/** Over the input while the message meant (`sendId`) is not in sight: one that failed, else the first on its way. */
export function outboxNote(
  rows: readonly Outgoing[],
  now: number,
): { text?: string; failed?: boolean; sendId?: string; changesAt?: number } | null {
  const row = first(rows);
  if (!row) return null;
  if (row.state === 'failed') return { text: '有消息没发出去', failed: true, sendId: row.sendId };
  if (now < row.at + QUIET_MS) return { sendId: row.sendId, changesAt: row.at + QUIET_MS };
  const count = rows.filter((each) => each.state !== 'received').length;
  return { text: `${count} 条消息发送中`, sendId: row.sendId };
}

/** Why a message cannot go back into the input now; undefined when it can. */
export function putBackHold(
  row: Pick<DraftContent, 'attachments'>,
  draft: Pick<DraftContent, 'attachments'>,
): string | undefined {
  return row.attachments.length + draft.attachments.length > ATTACHMENTS_PER_ISSUE
    ? `附件超过 ${ATTACHMENTS_PER_ISSUE} 个，先删掉几个再放回`
    : undefined;
}

// ---- this tab's storage ----

/** Reaching for the storage can itself be refused, and so can writing to it: the words go all the same. */
function attempted<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

function keep(storage: OutboxOptions['storage'], host: string | undefined, lists: Record<string, readonly Outgoing[]>) {
  if (host === undefined) return;
  const kept = Object.entries(lists).map(([key, rows]) => [
    key,
    rows.map((row) => ({ ...row, attachments: keptOf(row.attachments) })),
  ]);
  attempted(() => {
    if (kept.length === 0) storage()?.removeItem(STORAGE_KEY);
    else storage()?.setItem(STORAGE_KEY, JSON.stringify({ host, rows: Object.fromEntries(kept) }));
  });
}

type Shape = Record<string, unknown>;
const isShape = (value: unknown): value is Shape =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function kept(storage: OutboxOptions['storage'], host: string): Record<string, readonly Outgoing[]> {
  const held = attempted<unknown>(() => JSON.parse(storage()?.getItem(STORAGE_KEY) ?? 'null'));
  if (!isShape(held) || held.host !== host || !isShape(held.rows)) return {};
  return Object.fromEntries(
    Object.entries(held.rows).flatMap(([key, rows]) => {
      const list = Array.isArray(rows) ? rows.flatMap((row) => keptRow(row) ?? []) : [];
      return list.length > 0 ? [[key, list]] : [];
    }),
  );
}

const STATES: readonly unknown[] = ['waiting', 'trying', 'failed', 'received'] satisfies Outgoing['state'][];

function keptRow(row: unknown): Outgoing | undefined {
  if (!isShape(row)) return undefined;
  const { sendId, text, attachments, reply, to, at, state, left, why, seq } = row;
  if (typeof sendId !== 'string' || typeof text !== 'string' || typeof at !== 'number' || !STATES.includes(state))
    return undefined;
  const target = keptTarget(reply);
  const talk = to === undefined ? undefined : keptTalk(to);
  if (to !== undefined && !talk) return undefined;
  return {
    sendId,
    text,
    attachments: (keptAttachments(attachments) ?? []).map(fromKept),
    ...(target && { reply: target }),
    ...(talk && { to: talk }),
    at,
    // Its request went with the page.
    state: state === 'trying' ? 'waiting' : (state as Outgoing['state']),
    left: left === true,
    ...(typeof why === 'string' && { why }),
    ...(typeof seq === 'number' && { seq }),
  };
}

function keptTalk(value: unknown): Talk | undefined {
  if (!isShape(value) || typeof value.name !== 'string' || typeof value.takenOver !== 'boolean') return undefined;
  const { name, takenOver, reactivate, after, first } = value;
  const known = isShape(after) && typeof after.session === 'string' && typeof after.item === 'number';
  return {
    name,
    takenOver,
    ...(reactivate === true && { reactivate }),
    after: known ? { session: after.session as string, item: after.item as number } : null,
    ...(first === true && { first }),
  };
}
