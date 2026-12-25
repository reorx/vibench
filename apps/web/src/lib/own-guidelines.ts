import { editGuidelines, guidelinesProblem, OWN_GUIDELINES } from '@vibench/prompts';
import { ApiError } from './api/client.ts';
import type { CoordinatorGuidelineChange, CoordinatorGuidelinesInput } from './api/types.ts';
import { commandFailure } from './coordinator-error.ts';

// A Coordinator's own guidelines on the title menu, one line changed at a time
// (kb/plans/2026-12-24-autopilot/guidelines.md): what is being written, what a save sends, and what is said of it.
// The limits are the Server's own (@vibench/prompts).

export interface GuidelineDraft {
  /** The line it changes: its number and words as they stood when it was opened. Null: a new line at the end. */
  line: { n: number; text: string } | null;
  text: string;
  /**
   * The list it was begun on: a save after it changed elsewhere is refused, for the user to see that first.
   * Null once refused: the next save goes by the list shown.
   */
  was: readonly string[] | null;
}

export const newGuideline = (lines: readonly string[]): GuidelineDraft => ({ line: null, text: '', was: lines });
export const openGuideline = (lines: readonly string[], n: number): GuidelineDraft => ({
  line: { n, text: lines[n - 1]! },
  text: lines[n - 1]!,
  was: lines,
});

/** Something of the user's would be lost with it. */
export const draftDirty = (draft: GuidelineDraft | null): boolean => !!draft && draft.text !== (draft.line?.text ?? '');

/** The number its line has in `lines`, which may have moved; null: a new one, or its line is not there any more. */
export function draftPlace(lines: readonly string[], { line }: GuidelineDraft): number | null {
  if (!line) return null;
  if (lines[line.n - 1] === line.text) return line.n;
  return lines.indexOf(line.text) + 1 || null;
}

/** What a save sends. */
export function draftInput(lines: readonly string[], draft: GuidelineDraft): CoordinatorGuidelinesInput {
  const was = [...(draft.was ?? lines)];
  const n = draftPlace(was, draft) ?? undefined;
  return { lines: editGuidelines(was, { n, text: draft.text })!, was };
}

export const removalInput = (lines: readonly string[], n: number): CoordinatorGuidelinesInput => ({
  lines: editGuidelines(lines, { n, text: '' })!,
  was: [...lines],
});

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((line, i) => line === b[i]);

/** The draft after another line was removed here: that change is the user's own and refuses nothing. */
export const draftAfter = (draft: GuidelineDraft | null, { lines, was }: CoordinatorGuidelinesInput) =>
  draft?.was && same(draft.was, was) ? { ...draft, was: lines } : draft;

/** Why no line can be added; null: one can. */
export const guidelinesFull = (lines: readonly string[]): string | null =>
  lines.length >= OWN_GUIDELINES.lines ? `已经有 ${OWN_GUIDELINES.lines} 条，先去掉一条再加` : null;

/** Why the draft cannot be saved, said under it; null: it can, or it is blank, which says itself. */
export function draftProblem(lines: readonly string[], draft: GuidelineDraft): string | null {
  const problem = guidelinesProblem(draftInput(lines, draft).lines);
  if (problem?.kind === 'lines') return guidelinesFull(lines) ?? `最多 ${OWN_GUIDELINES.lines} 条`;
  if (problem?.kind !== 'words') return null;
  const most = OWN_GUIDELINES.words.toLocaleString('en-US');
  return `所有条目一共最多 ${most} 字，现在多了 ${(problem.count - OWN_GUIDELINES.words).toLocaleString('en-US')} 字`;
}

export const guidelinesChanged = (error: unknown) => error instanceof ApiError && error.code === 'guidelines_changed';

/** Why nothing was saved. `lost`: the line being changed is not in the list any more, so the words become a new one. */
export function guidelinesFailure(error: unknown, doing: 'save' | 'remove', lost = false): string {
  if (!guidelinesChanged(error)) return commandFailure('guidelines', error);
  const latest = '刚在别处改过，已经显示最新的';
  if (doing === 'remove') return `${latest}。还要去掉的话，再点一次`;
  return lost ? `${latest}。你改的那一条已经不在了，你写的还在，保存会加在末尾` : `${latest}。你写的还在，看过再保存`;
}

const CHANGES: Record<string, (change: CoordinatorGuidelineChange) => string> = {
  added: () => '加了 1 条',
  changed: ({ n }) => `改了第 ${n} 条`,
  removed: () => '去掉了 1 条',
};

/** A change of them as a line of the Thread, the words with it: a line removed is found there still. */
export function guidelineChangesWords(changes: readonly CoordinatorGuidelineChange[]): string {
  const said = changes.flatMap((change) => {
    const words = CHANGES[change.kind]?.(change);
    return words ? [`${words}：${change.text ?? ''}`] : [];
  });
  return `Guidelines ${said.join('；') || '改过了'}`;
}
