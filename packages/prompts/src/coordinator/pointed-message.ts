import { quoteBlock } from '../blocks/plan-review.ts';
import { type HandledFlag, handledLabel, type ShelvedFlag, shelvedLabel } from './flags.ts';

/**
 * A message replied to, a passage of an Artifact or of a file that went along with it, an item of an acceptance page,
 * a spot the user marked on one of these files, or an Artifact as a whole. pictures: those the user put in a comment,
 * each as an attachment is written.
 */
type Reference =
  | { to: string; from: string; excerpt: string }
  | { to: string; quote: string; text: string; file?: string; pictures?: readonly string[] }
  | { to: string; item: string; title: string; text: string; pictures?: readonly string[] }
  | { to: string; spot: Spot; text: string; pictures?: readonly string[] }
  | { to: string; text: string; pictures?: readonly string[] };

/** What was marked. shot: the picture taken of it, as an attachment is written; null: none could be. */
interface Spot {
  file?: string;
  picture?: { item: string; side: 'before' | 'now' | 'after' };
  element?: { words: string; selector: string };
  /** On a picture, in shares of it. */
  rect: { x: number; y: number; w: number; h: number };
  pageWidth?: number;
  shot: string | null;
}

interface Verdict {
  artifact: string;
  verdict: 'lgtm' | 'read' | 'shelved';
}

/**
 * Only the labels and the quoted context are generated. Keep all of the user's text verbatim. What they did with
 * a file comes before what they wrote on it. The pictures of a comment follow its words, a line each. handled: the
 * Flag they report, with nothing else.
 */
export function composePointedMessage(
  text: string,
  refs: readonly Reference[] = [],
  review: readonly Verdict[] = [],
  handled?: HandledFlag,
  shelved?: ShelvedFlag,
): string {
  if (shelved) return [text, shelvedLabel(shelved)].filter(Boolean).join('\n\n');
  if (handled) return [text, handledLabel(handled)].filter(Boolean).join('\n\n');
  if (!refs.length && !review.length) return text;
  const line = (words: string) => words.replace(/\s+/gu, ' ').trim();
  const parts = text ? [text] : [];
  for (const { artifact, verdict } of review)
    parts.push(
      verdict === 'read'
        ? `[System: the user read ${artifact} and had no comments]`
        : verdict === 'lgtm'
          ? `[System: LGTM on ${artifact}]`
          : `[System: the user shelved ${artifact}]`,
    );
  for (const ref of refs) {
    if ('excerpt' in ref) {
      parts.push(`[System: reply to ${ref.to} from ${ref.from}, excerpt below]\n${quoteBlock(ref.excerpt)}`);
      continue;
    }
    const { pictures = [] } = ref;
    // Nothing written: the pictures say it.
    const said = ref.text || !pictures.length ? [ref.text, ...pictures] : pictures;
    parts.push([on(ref, line), ...said].join('\n'));
  }
  return parts.join('\n\n');
}

/** What a comment is on. */
function on(ref: Exclude<Reference, { excerpt: string }>, line: (words: string) => string): string {
  if ('quote' in ref) {
    const file = ref.file === undefined ? '' : `, ${line(ref.file)}`;
    return `[System: annotation on ${ref.to}${file}, selected text below]\n${quoteBlock(ref.quote)}`;
  }
  if ('item' in ref) return `[System: comment on ${ref.item} of ${ref.to}, “${line(ref.title)}”]`;
  if ('spot' in ref) return `[System: comment on a spot of ${ref.to}, ${marked(ref.spot, line)}]`;
  return `[System: comment on ${ref.to} as a whole]`;
}

/** Where a spot is, in words, and the picture of it. An element's words and selector come from the file. */
function marked({ file, picture, element, rect, pageWidth, shot }: Spot, line: (words: string) => string): string {
  const percent = (from: number, size: number) => `${Math.round(from * 100)}–${Math.round((from + size) * 100)}%`;
  const words = element && line(element.words);
  const where = picture
    ? `in the ${picture.side} picture of ${picture.item}`
    : [
        element && `${words ? `“${words}” ` : ''}(${line(element.selector)})`,
        file === undefined ? !element && 'in the picture' : `in ${line(file)}`,
      ]
        .filter(Boolean)
        .join(' ');
  return [
    where,
    // Nothing else says where on a picture it is.
    !element && shot === null && `${percent(rect.x, rect.w)} across and ${percent(rect.y, rect.h)} down`,
    pageWidth !== undefined && `page ${Math.round(pageWidth)} px wide`,
    shot === null ? 'no screenshot' : `screenshot ${shot}`,
  ]
    .filter(Boolean)
    .join(', ');
}
