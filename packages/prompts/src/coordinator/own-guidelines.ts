import { heading } from '../render.ts';
import { isBlank } from '../text.ts';
import { indentRest } from './thread.ts';

// The guidelines a Coordinator has of its own, a line each, beside those of the config file
// (kb/plans/2026-12-24-autopilot/guidelines.md): what a list may hold, what an edit makes of it, and how the
// Router reads it. The Web uses the limits and the edits too (apps/web/src/lib/own-guidelines.ts).

/** words: code points of all the lines together. */
export const OWN_GUIDELINES = { lines: 20, words: 4000 } as const;

export interface GuidelineChange {
  kind: 'added' | 'changed' | 'removed';
  /** Where the line stands, or stood when it is gone; from 1. */
  n: number;
  text: string;
  /** changed: what it said before. */
  from?: string;
}

export type GuidelinesProblem = { kind: 'blank' } | { kind: 'lines' | 'words'; count: number };

const wordsOf = (lines: readonly string[]) => lines.reduce((sum, line) => sum + [...line].length, 0);

/** Why the list cannot be kept; null: it can. */
export function guidelinesProblem(lines: readonly string[]): GuidelinesProblem | null {
  if (lines.some(isBlank)) return { kind: 'blank' };
  if (lines.length > OWN_GUIDELINES.lines) return { kind: 'lines', count: lines.length };
  const count = wordsOf(lines);
  return count > OWN_GUIDELINES.words ? { kind: 'words', count } : null;
}

export interface GuidelineEdit {
  /** The line to change, from 1; without it the text is a new one at the end. */
  n?: number;
  /** Blank with n: the line goes. */
  text: string;
}

/** The list after one edit; null: it has no line n. */
export function editGuidelines(lines: readonly string[], { n, text }: GuidelineEdit): string[] | null {
  if (n === undefined) return [...lines, text];
  if (n > lines.length) return null;
  return isBlank(text) ? lines.toSpliced(n - 1, 1) : lines.with(n - 1, text);
}

/**
 * What makes the one list of the other: between what both begin and end with, the lines at the same place are changed
 * and the rest are added or removed. One edit is one change.
 */
export function guidelineChanges(was: readonly string[], lines: readonly string[]): GuidelineChange[] {
  const shorter = Math.min(was.length, lines.length);
  let head = 0;
  while (head < shorter && was[head] === lines[head]) head++;
  let tail = 0;
  while (tail < shorter - head && was.at(-1 - tail) === lines.at(-1 - tail)) tail++;
  const before = was.slice(head, was.length - tail);
  const after = lines.slice(head, lines.length - tail);
  return Array.from({ length: Math.max(before.length, after.length) }, (_, i): GuidelineChange => {
    const n = head + i + 1;
    if (i >= after.length) return { kind: 'removed', n, text: before[i]! };
    if (i >= before.length) return { kind: 'added', n, text: after[i]! };
    return { kind: 'changed', n, text: after[i]!, from: before[i]! };
  });
}

const numbered = (lines: readonly string[]) => lines.map((line, i) => `${i + 1}. ${indentRest(line)}`).join('\n');

/** At the end of the system prompt; none: nothing. */
export function ownGuidelinesPrompt(lines: readonly string[]): string[] {
  if (!lines.length) return [];
  return [
    "The user's own lines for this Coordinator. Where they differ from the guidelines or instructions above or from a tool's description, follow these.\n" +
      numbered(lines),
  ];
}

/** In read_status, a brief and what set_preference returns. always: also says that there are none. */
export function ownGuidelinesSection(lines: readonly string[], always = false): string[] {
  if (!lines.length && !always) return [];
  const words = lines.length
    ? "The user's own lines. They come before the Guidelines of the config file.\n" + numbered(lines)
    : 'None.';
  return [heading("This Coordinator's own guidelines") + '\n' + words];
}

/** What set_preference returns for a guideline: the whole list as it is now. */
export function ownGuidelinesResult(lines: readonly string[]): string {
  return [
    'Saved for this Coordinator. No file was written. Follow this list from now on, and say in your reply what you added, changed or removed.',
    ...ownGuidelinesSection(lines, true),
  ].join('\n\n');
}

/** guidelines_changed. In a brief the list as it is now stands above, and an old one would read as still in force. */
export function guidelinesChangedText(by: 'user' | 'router', lines: readonly string[], brief = false): string {
  const changed = `The ${by === 'user' ? 'user' : 'Router'} changed the user's own guidelines for this Coordinator.`;
  if (brief) return changed;
  if (!lines.length) return changed + ' There are none now.';
  return (
    changed +
    " Follow this list from now on, in place of any earlier one, also where it differs from the config file's guidelines. Leave work already assigned as it is.\n" +
    numbered(lines)
  );
}

/** Why set_preference did not take a guideline. count: how many lines there are now. */
export type GuidelineRefusal = { kind: 'no_line'; n: number; count: number } | GuidelinesProblem;

export function guidelineRefusalText(refusal: GuidelineRefusal): string {
  switch (refusal.kind) {
    case 'no_line': {
      const { n, count } = refusal;
      return `There is no line ${n}. The list has ${count ? `${count} ${count === 1 ? 'line' : 'lines'}` : 'none'}.`;
    }
    case 'blank':
      return 'Write the text of the guideline, or pass n with an empty text to remove that line.';
    case 'lines':
      return `The list already has ${OWN_GUIDELINES.lines} lines, the most it can hold. Ask the user which one to remove first.`;
    case 'words':
      return `The lines would have ${refusal.count} characters in all, and ${OWN_GUIDELINES.words} is the most. Ask the user what to shorten or remove.`;
  }
}
