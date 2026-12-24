import type { CoordinatorQuestion } from './api/types.ts';
import { looseFiles, pointedComments } from './coordinator-annotations.ts';
import { handledWords } from './coordinator-flags.ts';
import { answerLines, answerRange, questionNumber } from './coordinator-question.ts';
import { dealtLine } from './coordinator-reviews.ts';
import { quotedMessages, REPLY_UNREAD, replyLabel, replyTo } from './coordinator-refs.ts';
import { isCancelled, sentDirectTo, talkedInSession, type ThreadEntry } from './coordinator-thread.ts';
import { firstMessage } from './deck-work.ts';

// 「我的消息」 (kb/docs/coordinator/ui/02-work.md「搜索消息」): what the user said in the Thread and the answers they
// gave, among the entries read so far, for the rail on the desktop. The Server's search has the same rule over the
// whole Thread (packages/coordinator/src/search.ts), held to this one by coordinator-fake-contract.test.ts.

export interface MyMessage {
  seq: number;
  at: string;
  /** An answer to Questions rather than words of their own. */
  answer: boolean;
  /** The words as written; an answer one line per Question, 「Q1 …」. Empty for files alone. */
  text: string;
  /** The Questions an answer covered, 「Q1–Q2」; null for words. */
  range: string | null;
  files: number;
  /** The Worker the words went straight to. */
  to: string | null;
  /** What the words replied to, 「回复 search-cli」; null for words that replied to none. */
  reply: string | null;
  /** What was done with files or a Flag, 「LGTM A5-1，给 A3-2 提了 3 条意见」, 「已处理 F13 …」; null for nothing. */
  reviewed: string | null;
}

/** Said by the user to the Thread: not cancelled, not a command, not talked in a Worker's session. */
function mine(entry: ThreadEntry): boolean {
  if (entry.kind === 'user.answer') return true;
  if (entry.kind !== 'user.message' || isCancelled(entry) || talkedInSession(entry)) return false;
  return !entry.content.recap && !entry.content.overview;
}

function answerText(entry: ThreadEntry & { kind: 'user.answer' }, questions: readonly CoordinatorQuestion[]): string {
  const links = entry.links.filter((link) => !Number.isNaN(questionNumber(link)));
  const lines = answerLines(entry.content, questions, links).map(({ n, words }) =>
    n === null ? words : `Q${n} ${words}`,
  );
  const note = 'answers' in entry.content ? entry.content.note : undefined;
  return [...lines, ...(note ? [`整组补充 ${note}`] : [])].join('\n');
}

function dealtWith(entry: ThreadEntry): string | null {
  const { review = [], handled } = entry.kind === 'user.message' ? entry.content : {};
  return handled ? handledWords(handled) : dealtLine(review, pointedComments(entry)) || null;
}

/** The user's messages among `entries`, oldest first. `questions` give an answer's options their letters. */
export function myMessages(
  entries: readonly ThreadEntry[],
  questions: readonly CoordinatorQuestion[] = [],
): MyMessage[] {
  const seen = new Set<number>();
  const quoted = quotedMessages(entries);
  const replied = (entry: ThreadEntry) => {
    const seq = replyTo(entry);
    if (seq === null) return null;
    return quoted[seq] ? replyLabel(quoted[seq]) : REPLY_UNREAD;
  };
  return [...entries]
    .sort((a, b) => a.seq - b.seq)
    .filter((entry) => mine(entry) && !seen.has(entry.seq) && seen.add(entry.seq))
    .map((entry) => {
      const answer = entry.kind === 'user.answer';
      return {
        seq: entry.seq,
        at: entry.at,
        answer,
        text: answer
          ? answerText(entry, questions)
          : (firstMessage(entry)?.text ?? (entry.kind === 'user.message' ? entry.content.text : '')),
        range: answer ? answerRange(entry.links) || null : null,
        files: looseFiles(entry).length,
        to: sentDirectTo(entry),
        reply: replied(entry),
        reviewed: dealtWith(entry),
      };
    });
}

/** What a note is made of. A search result knows less of what the words point at than the entry does. */
type MineNoted = Pick<MyMessage, 'range' | 'files' | 'to'> & Partial<Pick<MyMessage, 'reply' | 'reviewed'>>;

/** What is said under a message: what it answered, replied to or did with files or a Flag, its attachments, whom it went straight to. */
export function mineNote(item: MineNoted): string {
  return [
    item.range ? `回答 ${item.range}` : '',
    item.reply ?? '',
    item.reviewed ?? '',
    item.files > 0 ? `${item.files} 个附件` : '',
    item.to ? `直接发给了 ${item.to}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The rail's slots in `room` px: 11 px each, pressed down to 5 px for many, then only the latest that fit.
 * `more`: some are left out for want of room.
 */
export function railSlots(count: number, room: number): { slot: number; shown: number; more: boolean } {
  const slot = Math.max(5, Math.min(11, Math.floor(room / Math.max(1, count))));
  const shown = Math.min(count, Math.max(0, Math.floor(room / slot)));
  return { slot, shown, more: shown < count };
}

/** Whether anything not said by the user came after `mark`: what turns 「回到最新」 into 「有新内容」. */
export function newBelow(entries: readonly ThreadEntry[], mark: number): boolean {
  return entries.some((entry) => entry.seq > mark && entry.kind !== 'user.message' && entry.kind !== 'user.answer');
}
