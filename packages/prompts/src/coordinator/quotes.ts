import { isBlank } from '../text.ts';

// Entries the Router passes on by their IDs (`quote` of open_worker, message_worker and create_task): their
// words as written, after the Router's own.

export interface QuotedEntry {
  /** E:12 */
  id: string;
  /** The Worker whose reply it is; null: the user said it. */
  worker: string | null;
  /** What the deputy took in the user's place: not the user's words. */
  deputy?: boolean;
  text: string;
}

const speaker = ({ worker, deputy }: QuotedEntry) =>
  deputy ? "Deputy, in the user's place" : worker === null ? 'User' : `Worker ${worker}`;

export function withQuotes(text: string, quotes: readonly QuotedEntry[]): string {
  if (!quotes.length) return text;
  const said = quotes.map((entry) => `${speaker(entry)} (${entry.id}): ${entry.text}`);
  return [...(isBlank(text) ? [] : [text]), ...said].join('\n\n');
}
