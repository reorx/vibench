import type { CoordinatorDetail, CoordinatorRecap, CoordinatorRecapItem } from './api/types.ts';
import { storedId } from './coordinator-artifacts.ts';
import type { BlockRecap, ThreadBlock, ThreadEntry } from './coordinator-thread.ts';
import { firstMessage } from './deck-work.ts';
import { clockOn, formatClock, formatSpan } from './format.ts';

// Recap (kb/docs/coordinator/ui/02-work.md「Recap」): the rows to choose a start from and the words each
// sends, and how the card in the Thread reads. Where a Recap starts is the Server's and the Router's to
// say; here are only the words.

export type RecapChoices = CoordinatorDetail['recap'];

/** A row of 「要看从什么时候开始的事？」 and the words it sends. */
export interface RecapStart {
  key: string;
  label: string;
  /** The message it starts from; the window cuts it at two lines. */
  quote: string | null;
  note: string | null;
  send: string;
}

const COMMAND = '/recap';

const day = (date: Date, now: Date) => {
  const words = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === now.getFullYear() ? words : `${date.getFullYear()}年${words}`;
};

/**
 * The first 40 characters or so of a message, with nothing added: the Server finds the message by these
 * very words, line breaks included. Empty for blank words (files alone).
 */
export function recapQuote(text: string): string {
  return [...text.trim()].slice(0, 40).join('').trim();
}

/**
 * The rows, the one chosen at first on top. None before the user ever said something. `find`: the entries on
 * the page, for the user's own words of a first message the Server put others in front of.
 */
export function recapStarts(
  recap: RecapChoices,
  now: Date,
  find: (seq: number) => ThreadEntry | undefined = () => undefined,
): RecapStart[] {
  const { last, earlier, previous } = recap;
  if (!last) return [];
  const said = ({ seq, text }: { seq: number; text: string }) => {
    const entry = find(seq);
    return ((entry && firstMessage(entry)?.text) ?? text).trim();
  };
  const when = (at: string) => `${formatSpan(now.getTime() - Date.parse(at))}前（${clockOn(at, now)}）`;
  const files = '只有附件';
  return [
    {
      key: 'last',
      label: `你上一条消息，${when(last.at)}`,
      quote: said(last) || files,
      note: last.after > 0 ? `之后有 ${last.after} 条记录` : '之后还没有记录',
      send: COMMAND,
    },
    ...(previous
      ? [
          {
            key: 'previous',
            label: `上次 Recap 之后，${when(previous.at)}`,
            quote: null,
            note: null,
            send: `${COMMAND} 从上次 Recap 之后开始`,
          },
        ]
      : []),
    ...earlier.map((message) => {
      const { at } = message;
      const words = said(message);
      return {
        key: `m${message.seq}`,
        label: when(at),
        quote: words || files,
        note: null,
        send: words
          ? `${COMMAND} 从「${recapQuote(words)}」这条消息开始`
          : `${COMMAND} 从 ${day(new Date(at), now)} ${formatClock(at)} 那条消息开始`,
      };
    }),
  ];
}

/** What will be sent: what the user wrote, as written, else the chosen row's words. */
export function recapText(start: Pick<RecapStart, 'send'>, written: string): string {
  return written.trim() ? `${COMMAND} ${written}` : start.send;
}

export type RecapState = 'writing' | 'written' | 'failed' | 'interrupted';

/**
 * How the card of a command (a Recap, an Overview) in a block stands; null for no card: nobody asked, the Router
 * stopped or waits (the Thread says that already), or the page cannot tell (`gaps`: seqs after which a stretch is
 * not loaded). `returned`: what was written was sent back for more, so it is still being written while the turn
 * goes on.
 */
export function cardState(
  card: BlockRecap | undefined,
  { reply, processing, interrupted }: Pick<ThreadBlock, 'reply' | 'processing' | 'interrupted'>,
  { halted, gaps }: { halted: boolean; gaps: readonly number[] },
  returned = false,
): RecapState | null {
  if (!card) return null;
  const going = processing && !reply && !halted;
  if (card.written && !(returned && going)) return 'written';
  const { request } = card;
  if (!request) return card.written ? 'writing' : null;
  if (interrupted) return 'interrupted';
  if (reply) return gaps.some((after) => after >= request.seq && after < reply.seq) ? null : 'failed';
  return processing && !halted ? 'writing' : null;
}

/** How a block's Recap card stands (`cardState`). */
export function recapState(
  block: Pick<ThreadBlock, 'recap' | 'reply' | 'processing' | 'interrupted'>,
  seen: { halted: boolean; gaps: readonly number[] },
): RecapState | null {
  return cardState(block.recap, block, seen);
}

/** The block whose card is open by itself: the last with one, unless a later Recap is not loaded (`beyond`). */
export function latestRecap(
  blocks: readonly { n: number; state: RecapState | null }[],
  { beyond }: { beyond: boolean },
): number | null {
  return beyond ? null : (blocks.findLast(({ state }) => state !== null)?.n ?? null);
}

export const recapFailed = { title: 'Recap 没写成', detail: 'Coordinator 回复了，但没有写出 recap' };
export const recapInterrupted = { title: 'Recap 已打断', detail: '你打断了这一轮，recap 没有写出来' };

type SectionKey = 'waiting' | 'findings' | 'done' | 'decided' | 'running';

export interface RecapSection {
  key: SectionKey;
  name: string;
  items: CoordinatorRecapItem[];
}

const SECTIONS: readonly [SectionKey, string][] = [
  ['waiting', '等你处理'],
  ['findings', '你该知道的'],
  ['done', '完成了'],
  ['decided', '你定下的'],
  ['running', '还在做的'],
];

/** By how soon the user needs to see it, never by time; the empty ones left out. */
export function recapSections(recap: CoordinatorRecap): RecapSection[] {
  return SECTIONS.flatMap(([key, name]) => {
    const items = recap[key] ?? [];
    return items.length > 0 ? [{ key, name, items }] : [];
  });
}

// What a lead is read through in one piece: `code`, **bold**, a bracketed or quoted stretch, something a colon is
// part of (1:30, E:3, https://…), a word. Then the colon that closes a lead, and what ends a sentence before one.
const LEAD_PIECES =
  /`[^`\n]+`|\*\*[^*\n]+\*\*|（[^（）\n]*）|\([^()\n]*\)|「[^「」\n]*」|“[^“”\n]*”|《[^《》\n]*》|\w+:+[!-~]+|\d{1,2}：\d{2}(?!\d)|\w+(?:\.\w+)*|(?<colon>[:：])|(?<end>[。！？；\n]|[.!?;](?=\s))|[^]/g;

/** The words before the colon a line opens with, 「测试机规划」 of 「测试机规划：正在写」; empty without one. */
export function recapLead(text: string): string {
  for (const { index, groups } of text.matchAll(LEAD_PIECES)) {
    if (groups?.colon) return text.slice(0, index);
    if (groups?.end) return '';
  }
  return '';
}

/** What the Router wrote; null for a call that wrote none. */
export function writtenRecap(entry: ThreadEntry | null): CoordinatorRecap | null {
  return entry?.kind === 'router.call' ? (entry.content.args as unknown as CoordinatorRecap) : null;
}

/** The entry a Recap starts from; null when nothing happened after it (it starts at the request then). */
export function recapFrom({ written, materials, request }: NonNullable<ThreadBlock['recap']>): number | null {
  const call = written ?? materials;
  const from = call?.kind === 'router.call' && 'recap' in call.content ? call.content.recap?.from : undefined;
  return from === undefined || (request && from >= request.seq) ? null : from;
}

/** 「13:40 到 15:33」 and 「1 小时 53 分」. */
export function recapRange({ from, until, now }: { from: string; until: string; now: Date }) {
  const [start, end] = [new Date(from), new Date(until)];
  const sameDay = start.toDateString() === end.toDateString();
  const today = sameDay && end.toDateString() === now.toDateString();
  const first = today ? formatClock(from) : `${day(start, now)} ${formatClock(from)}`;
  const last = sameDay ? formatClock(until) : `${day(end, now)} ${formatClock(until)}`;
  return { words: `${first} 到 ${last}`, length: formatSpan(end.getTime() - start.getTime()) };
}

/**
 * The words the Recap starts from, quoted above what came of them. Only when it starts from a message of the
 * user's: not from a time, nor from an entry that is none of their own words.
 */
export function recapMessage(materials: ThreadEntry | null, start: ThreadEntry | undefined): string | null {
  if (materials?.kind !== 'router.call') return null;
  const asked = (materials.content.args ?? {}) as Record<string, unknown>;
  if (asked.since_time !== undefined) return null;
  if (start?.kind !== 'user.message' || start.content.recap || start.content.via || start.placement.held) return null;
  return firstMessage(start)?.text ?? start.content.text;
}

export type RecapRef = { kind: 'entry'; seq: number; label: string } | { kind: 'object'; id: string };

/**
 * Where an item comes from: an entry by its time, an object by its ID. `sentence`: after the outcome, said
 * as what it leads to. 「原文」 while the entry is not read yet.
 */
export function recapRefs(
  refs: readonly string[],
  find: (seq: number) => ThreadEntry | undefined,
  now: Date,
  sentence = false,
): RecapRef[] {
  return refs.map((ref) => {
    if (!ref.startsWith('E:')) return { kind: 'object', id: storedId(ref) };
    const seq = Number(ref.slice(2));
    const entry = find(seq);
    const time = entry ? clockOn(entry.at, now) : '原文';
    if (!sentence) return { kind: 'entry', seq, label: time };
    if (!entry) return { kind: 'entry', seq, label: '看原文' };
    const replied = entry.kind === 'router.turn_end' || entry.kind === 'worker.turn_end';
    return { kind: 'entry', seq, label: `看 ${time} 的${replied ? '回复' : '记录'}` };
  });
}
