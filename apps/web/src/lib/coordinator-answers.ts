import type { CoordinatorQuestion, CoordinatorQuestionGroupAnswerInput } from './api/types.ts';
import { isBlank } from './forms.ts';
import { answerInput, changeable, isJudging } from './coordinator-question.ts';
import { firstLine } from './coordinator-thread.ts';
import { type FeedbackDraft, feedbackBefore, sentFeedback } from './question-feedback.ts';

// What the user has chosen on the answer panel and not submitted (grouped-questions.md「答题面板」):
// the changes the panel makes, what counts as answered, which Question opens next, and what a
// submission sends. Questions are named by `n`; only those the panel has count (`panelQuestions`).

export interface AnswerChoice {
  option?: string;
  /** As written; blank words are no words when sent. */
  text: string;
  skipped: boolean;
  /** What is said of the Question besides the answer (question-feedback.ts). */
  feedback?: FeedbackDraft;
}

export type PanelDraft = Readonly<
  Record<number, AnswerChoice> & {
    note?: string;
    /** Last page on either screen. null is the review, absent in older drafts. */
    current?: number | null;
  }
>;

const NOTHING: AnswerChoice = { text: '', skipped: false };

export function choiceOf(draft: PanelDraft, n: number): AnswerChoice {
  return draft[n] ?? NOTHING;
}

const held = (draft: PanelDraft, n: number, fields: Partial<AnswerChoice>): PanelDraft => ({
  ...draft,
  [n]: { ...choiceOf(draft, n), ...fields },
});

export const pick = (draft: PanelDraft, n: number, option: string) => held(draft, n, { option, skipped: false });

export const write = (draft: PanelDraft, n: number, text: string) => held(draft, n, { text, skipped: false });

/** The user is not answering this one: what was chosen and written for it is dropped, what was said of it stays. */
export const skip = (draft: PanelDraft, n: number): PanelDraft => {
  const { feedback } = choiceOf(draft, n);
  return { ...draft, [n]: { text: '', skipped: true, ...(feedback && { feedback }) } };
};

/** Says something of the Question; nothing of the answer changes. */
export const comment = (draft: PanelDraft, n: number, change: FeedbackDraft): PanelDraft =>
  held(draft, n, { feedback: { ...choiceOf(draft, n).feedback, ...change } });

export function isAnswered(draft: PanelDraft, n: number): boolean {
  const { option, text, skipped } = choiceOf(draft, n);
  return !skipped && answerInput(option, text) !== null;
}

/** What the panel was opened with: the Questions open then, or the one the user came to change. */
export interface PanelScope {
  had: readonly number[];
  /** Only this one, which the deputy took: the others of the group are left alone. */
  change?: number;
}

/**
 * The Questions of a group the panel has: the open ones, and those the deputy took that it had open or that
 * something was written for, so that no words are lost. `scope.change`: only that one.
 */
export function panelQuestions(
  questions: readonly CoordinatorQuestion[],
  draft: PanelDraft,
  { had, change }: PanelScope,
): CoordinatorQuestion[] {
  if (change !== undefined) return questions.filter((question) => question.n === change && changeable(question));
  const kept = (question: CoordinatorQuestion) =>
    changeable(question) && (had.includes(question.n) || isAnswered(draft, question.n));
  return questions.filter((question) => question.status === 'open' || kept(question));
}

/** How far the panel's Questions are, and what becomes of the rest when it is submitted as it is. */
export interface PanelProgress {
  answered: number;
  total: number;
  /** Not answered, and recorded so. */
  missing: number[];
  /** Not answered, and the deputy still has them: they stay as they are. */
  judging: number[];
  /** Not answered, and the deputy's choice stands. */
  decided: number[];
}

/** `questions`: those the panel has. One that is over by now counts for nothing. */
export function progress(questions: readonly CoordinatorQuestion[], draft: PanelDraft): PanelProgress {
  const live = questions.filter(answerable);
  const rest = live.filter(({ n }) => !isAnswered(draft, n));
  const numbers = (some: CoordinatorQuestion[]) => some.map(({ n }) => n);
  const decided = numbers(rest.filter(changeable));
  const judging = numbers(rest.filter(isJudging));
  return {
    answered: live.length - rest.length,
    total: live.length,
    missing: numbers(rest).filter((n) => !decided.includes(n) && !judging.includes(n)),
    judging,
    decided,
  };
}

/** There is something to record: an answer, a Question left without one, or words for the whole group. */
export function submittable(questions: readonly CoordinatorQuestion[], draft: PanelDraft, scope: PanelScope): boolean {
  const { answered, missing } = progress(questions, draft);
  if (scope.change !== undefined) return answered > 0;
  return answered > 0 || missing.length > 0 || (!!draft.note && !isBlank(draft.note) && questions.some(isOpen));
}

const isOpen = ({ status }: CoordinatorQuestion) => status === 'open';
const answerable = (question: CoordinatorQuestion) => isOpen(question) || changeable(question);

/**
 * The Question to open after `n`: the next one the user has neither answered nor skipped, else the
 * first such one before it; null when there is none. One the deputy took has its answer.
 */
export function nextToExpand(questions: readonly CoordinatorQuestion[], draft: PanelDraft, n: number): number | null {
  const untouched = questions
    .filter(isOpen)
    .filter((question) => !choiceOf(draft, question.n).skipped && !isAnswered(draft, question.n))
    .map((question) => question.n);
  return untouched.find((each) => each > n) ?? untouched.find((each) => each < n) ?? null;
}

/** `questions`: those the panel has. One that is over by now sends nothing. */
export function submission(
  questions: readonly CoordinatorQuestion[],
  draft: PanelDraft,
): CoordinatorQuestionGroupAnswerInput['answers'] {
  return questions.filter(answerable).flatMap(({ n }) => {
    if (!isAnswered(draft, n)) return [];
    const { option, text, feedback } = choiceOf(draft, n);
    return [{ n, ...answerInput(option, text)!, ...(feedback && sentFeedback(feedback)) }];
  });
}

export function groupInput(
  questions: readonly CoordinatorQuestion[],
  draft: PanelDraft,
): CoordinatorQuestionGroupAnswerInput {
  const note = draft.note;
  return { answers: submission(questions, draft), ...(note && !isBlank(note) && { note }) };
}

/** What a submission of a group sends, as the panel stands. The words for the whole group go with all of it. */
export function answersFor(
  questions: readonly CoordinatorQuestion[],
  draft: PanelDraft,
  scope: PanelScope,
): CoordinatorQuestionGroupAnswerInput {
  const shown = panelQuestions(questions, draft, scope);
  return scope.change === undefined ? groupInput(shown, draft) : { answers: submission(shown, draft), change: true };
}

/** What was said of the Questions that their answers cannot carry: recorded first, or it would be lost. */
export function feedbackFirst(questions: readonly CoordinatorQuestion[], draft: PanelDraft, scope: PanelScope) {
  return panelQuestions(questions, draft, scope).flatMap((question) => {
    const { n } = question;
    const change = feedbackBefore(question, choiceOf(draft, n).feedback ?? {}, isAnswered(draft, n));
    return change ? [{ n, change }] : [];
  });
}

/** What becomes of what is not answered when the panel is submitted as it is, in lines. */
export function restNotes({ missing, judging, decided }: PanelProgress): string[] {
  const ids = (numbers: number[]) => numbers.map((n) => `Q${n}`).join('、');
  return [
    missing.length > 0 &&
      `还有 ${missing.length} 题没答，提交后 Coordinator 会看到「没回答」，这些题将离开等待。`,
    judging.length > 0 && `${ids(judging)} deputy 还在看，不算没答。`,
    decided.length > 0 && `${ids(decided)} 照 deputy 选的。`,
  ].filter((line) => line !== false);
}

/** A Question folded to one line, after its ID: what was chosen or written, or that it is skipped. */
export function collapsedWords(draft: PanelDraft, n: number): string | null {
  const { option, text, skipped } = choiceOf(draft, n);
  if (skipped) return '跳过';
  const answer = answerInput(option, text);
  if (!answer) return null;
  return [answer.option, answer.text === undefined ? null : firstLine(answer.text)]
    .filter((part) => part !== null && part !== undefined)
    .join('　');
}
