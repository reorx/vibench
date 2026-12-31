import { isPeerMessage } from './coordinator-fold.ts';
import type { CoordinatorQuestion, CoordinatorRef } from './api/types.ts';
import { mentionedAtStart } from './coordinator-mention.ts';
import { mine, ownStart } from './coordinator-own-words.ts';
import {
  excerpt,
  isCancelled,
  isWaiting,
  onlyShelved,
  onlyRead,
  talkedInSession,
  type ThreadEntry,
  workerReplyLine,
} from './coordinator-thread.ts';

// What the user's words point at (kb/plans/2026-12-21-worker-questions-and-artifact-loop/pointed-messages.md):
// a message of the Thread they reply to, or passages of an Artifact's version. The words go as written, and
// always to the Router; what they point at goes beside them as `refs`.

/** `who` of the user's own words. No Worker can have the name (coordinator-mention.ts workerName). */
export const SELF = 'user';

/** A message as what replies to it names it: who said it (null: the Coordinator) and how it starts. */
export interface ReplyTarget {
  seq: number;
  who: string | null;
  words: string;
}

/**
 * The entry as a target of a reply; null where there is none: calls, commands, the system's records, a line that
 * files were shelved, what Workers say to each other, what the Router does not see (cancelled, or talked in a
 * Worker's session), and the user's words that still wait. `questions` give the user's answer its options' letters.
 */
export function replyTarget(entry: ThreadEntry, questions: readonly CoordinatorQuestion[] = []): ReplyTarget | null {
  return isWaiting(entry) ? null : named(entry, questions);
}

function named(entry: ThreadEntry, questions: readonly CoordinatorQuestion[]): ReplyTarget | null {
  if (isCancelled(entry) || talkedInSession(entry)) return null;
  switch (entry.kind) {
    case 'router.turn_end':
      return { seq: entry.seq, who: null, words: excerpt(entry.content.reply) };
    case 'worker.turn_end':
      return { seq: entry.seq, who: entry.from, words: workerReplyLine(entry.content) };
    case 'worker.message':
      return !isPeerMessage(entry) ? { seq: entry.seq, who: entry.from, words: excerpt(entry.content.text) } : null;
    case 'user.message':
    case 'user.answer':
      return mine(entry) && !onlyShelved(entry) && !onlyRead(entry)
        ? { seq: entry.seq, who: SELF, words: ownStart(entry, questions) }
        : null;
    default:
      return null;
  }
}

/** The entry as words already sent name it, also from elsewhere: one that waits, or was cancelled since then. */
export function quotedMessage(entry: ThreadEntry, questions: readonly CoordinatorQuestion[] = []): ReplyTarget | null {
  return isCancelled(entry) && !talkedInSession(entry)
    ? { seq: entry.seq, who: SELF, words: '这条已取消' }
    : named(entry, questions);
}

/** 「回复 search-cli」, 「回复 Coordinator」, 「回复自己」. */
export function replyLabel({ who }: Pick<ReplyTarget, 'who'>): string {
  return who === SELF ? '回复自己' : `回复 ${who ?? 'Coordinator'}`;
}

/** For a reply to a message further back than what is read. */
export const REPLY_UNREAD = '回复较早的一条消息';

/** What goes with the words that reply to `target`. */
export function replyRefs(target: ReplyTarget | undefined): CoordinatorRef[] {
  return target ? [{ to: `E:${target.seq}` }] : [];
}

/** Why the words cannot go as a reply, as the input says it; undefined when nothing holds them. */
export function replyHold({ text, reply }: { text: string; reply?: ReplyTarget }): string | undefined {
  const name = reply && mentionedAtStart(text);
  return name ? `回复只发给 Coordinator。要直接对 ${name} 说，先取消回复` : undefined;
}

/** The entry the user's words reply to; null when they reply to none. */
export function replyTo(entry: ThreadEntry): number | null {
  if (entry.kind !== 'user.message') return null;
  const to = entry.content.refs?.find((ref) => !('quote' in ref) && ref.to.startsWith('E:'))?.to;
  return to === undefined ? null : Number(to.slice(2));
}

/** The messages replied to among `entries`, by their seq; one not read so far is not there. */
export function quotedMessages(
  entries: readonly ThreadEntry[],
  questions: readonly CoordinatorQuestion[] = [],
): Record<number, ReplyTarget> {
  const wanted = new Set(entries.flatMap((entry) => replyTo(entry) ?? []));
  if (wanted.size === 0) return {};
  return Object.fromEntries(
    entries.flatMap((entry) => {
      const target = wanted.has(entry.seq) ? quotedMessage(entry, questions) : null;
      return target ? [[entry.seq, target]] : [];
    }),
  );
}

/** A target a reload handed over; undefined for anything of another shape. */
export function keptTarget(value: unknown): ReplyTarget | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { seq, who, words } = value as Record<string, unknown>;
  if (!Number.isInteger(seq) || !(who === null || typeof who === 'string') || typeof words !== 'string')
    return undefined;
  return { seq: seq as number, who, words };
}
