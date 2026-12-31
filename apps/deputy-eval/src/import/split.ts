// A system prompt as it was sent, cut into what may be edited and how to answer, with the rate and the preferences
// turned back into placeholders. Filling them again with the product's filled has to give the very same text.
import { filled } from '@vibench/prompts';
import { TAIL_MARKS } from '../run/wording.ts';

export { TAIL_MARKS };

export interface PromptParts {
  text: string;
  tail: string;
  /** The text is as it was sent: putting placeholders back did not give the same text. */
  literal: boolean;
}

/** The system prompt these parts make. told: the paragraph for {{preferences}}, '' without any. */
export function assemble(parts: PromptParts, rate: number | null, told: string): string {
  const text = parts.literal ? parts.text : filled(parts.text, rate ?? 0, told);
  return parts.tail ? text + '\n\n' + parts.tail : text;
}

/** The one place `what` is at, replaced; unchanged when it is not there exactly once. */
function replaceOnce(text: string, what: string, by: string): string {
  const at = text.indexOf(what);
  if (at < 0 || text.indexOf(what, at + 1) >= 0) return text;
  return text.slice(0, at) + by + text.slice(at + what.length);
}

export function splitPrompt(system: string, rate: number | null, told: string): PromptParts {
  const at = TAIL_MARKS.map((mark) => system.lastIndexOf(mark)).find((i) => i >= 0) ?? -1;
  const head = at < 0 ? system : system.slice(0, at);
  const tail = at < 0 ? '' : system.slice(at + 2);
  let text = told ? replaceOnce(head, told, '{{preferences}}') : head;
  // A wording without preferences gets the placeholder from a sibling that has them, not here.
  if (rate !== null) text = replaceOnce(text, `${rate}%`, '{{rate}}%');
  const parts = { text, tail, literal: false };
  return assemble(parts, rate, told) === system ? parts : { text: head, tail, literal: true };
}
