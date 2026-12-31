import type { CoordinatorQuestion } from './api/types.ts';
import { descriptionParts } from './attachments.ts';
import { looseFiles, pointedComments } from './coordinator-annotations.ts';
import { handledWords, shelfWords } from './coordinator-flags.ts';
import { answerLines, questionNumber } from './coordinator-question.ts';
import { dealtLine } from './coordinator-reviews.ts';
import { excerpt, isCancelled, talkedInSession, type ThreadEntry } from './coordinator-thread.ts';
import { firstMessage } from './deck-work.ts';

// What the user said in the Thread, as words: for the list of their messages, for a reply to one, and to copy.

/** Said by the user to the Thread: not cancelled, not a command, not talked in a Worker's session. */
export function mine(entry: ThreadEntry): boolean {
  if (entry.kind === 'user.answer') return true;
  if (entry.kind !== 'user.message' || isCancelled(entry)) return false;
  // A question on the side is read in the Thread, with its answer.
  if (talkedInSession(entry) && !entry.content.btw) return false;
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

/** What was done with files or a Flag, 「LGTM A5-1，给 A3-2 提了 3 条意见」, 「已处理 F13 …」; null for nothing. */
export function dealtWith(entry: ThreadEntry): string | null {
  const { review = [], handled, shelved } = entry.kind === 'user.message' ? entry.content : {};
  return shelved
    ? shelfWords(shelved)
    : handled
      ? handledWords(handled)
      : dealtLine(review, pointedComments(entry)) || null;
}

/** The words as written; an answer one line per Question, 「Q1 …」. Empty for files alone, and for what is not the user's. */
export function ownText(entry: ThreadEntry, questions: readonly CoordinatorQuestion[] = []): string {
  if (entry.kind === 'user.answer') return answerText(entry, questions);
  return firstMessage(entry)?.text ?? (entry.kind === 'user.message' ? entry.content.text : '');
}

/** How it starts, in one line: the words, else what was done with files or a Flag, else the files' names. */
export function ownStart(entry: ThreadEntry, questions: readonly CoordinatorQuestion[] = []): string {
  const handled = entry.kind === 'user.message' && !!(entry.content.handled || entry.content.shelved);
  const names = looseFiles(entry).map(({ name }) => name);
  // A file in the words by its name, as the bubble has it.
  const said = descriptionParts(ownText(entry, questions), names)
    .map((part) => (part.kind === 'attachment' ? part.name : part.text))
    .join('');
  return (handled ? '' : excerpt(said)) || (dealtWith(entry) ?? names.join('、'));
}
