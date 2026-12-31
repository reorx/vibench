import type {
  CoordinatorQuestion,
  CoordinatorQuestionAnswerInput,
  CoordinatorQuestionFeedback,
  CoordinatorQuestionFeedbackInput,
  DeputyAccuracy,
} from './api/types.ts';
import { levelName } from './autopilot.ts';
import { answerInput, optionKey, SURE } from './coordinator-question.ts';
import { firstLine } from './coordinator-thread.ts';
import { isBlank } from './forms.ts';

// 「标注这道题」 (kb/plans/2026-12-30-deputy-data/index.md): what the user says of a Question besides the answer, what the
// deputy said of it on trial, and the words of both. The answer panel, the detail of a Question and its card in the
// Thread all read them here. What is not submitted yet is in the panel's draft (coordinator-answers.ts).

type Differs = NonNullable<CoordinatorQuestionFeedback['differs']>;

/** A text being written, and where it is to count. */
export interface Writing {
  text: string;
  use: Use;
}
export type Use = 'one' | 'project' | 'all';

/** Of one Question, on the panel and not submitted. A field that is absent is as the server has it. */
export interface FeedbackDraft {
  needless?: boolean;
  /** null: taken back. */
  differs?: Differs | null;
  why?: string;
  /** Not recorded with 「记下」 yet: `why` and `wrong` are one text. */
  writing?: { why?: Writing; preference?: Writing };
}

export interface Feedback {
  needless: boolean;
  differs: Differs | null;
  why: string;
  preferences: NonNullable<CoordinatorQuestionFeedback['preferences']>;
  verdict: 'right' | 'wrong' | null;
}

export function feedbackOf({ feedback }: CoordinatorQuestion, draft: FeedbackDraft = {}): Feedback {
  return {
    needless: draft.needless ?? feedback?.needless ?? false,
    differs: draft.differs === undefined ? (feedback?.differs ?? null) : draft.differs,
    why: draft.why ?? feedback?.why ?? '',
    preferences: feedback?.preferences ?? [],
    verdict: feedback?.deputy ?? null,
  };
}

/* ---- Against the recommended option ---- */

/** `null`: not answered. */
export type Given = CoordinatorQuestionAnswerInput | null;

/** Another option was chosen, or only words were written. */
export const chosenOtherwise = ({ recommend }: CoordinatorQuestion, given: Given): boolean =>
  given !== null && given.option !== recommend;

const recommended = ({ options, recommend }: CoordinatorQuestion) =>
  optionKey(options.findIndex(({ name }) => name === recommend));

export const askWhy = (question: CoordinatorQuestion) => `没选建议的 ${recommended(question)}，为什么？`;
export const adviceWords = (question: CoordinatorQuestion) => `建议的 ${recommended(question)}：${question.recommend}`;

/** Why the recommended option was not taken. The last two do not say that the deputy judged wrong. */
export const DIFFERS: readonly (readonly [Differs, string])[] = [
  ['advice', '建议不合适'],
  ['idea', '我有新想法'],
  ['unclear', '题没说清'],
];

/** They say why the recommended option was not taken: nothing to ask once it was. */
export const asksDiffers = (question: CoordinatorQuestion, given: Given) =>
  given === null || chosenOtherwise(question, given);

export function reasonWords(question: CoordinatorQuestion, given: Given, { differs, why }: Feedback): string | null {
  const chosen = asksDiffers(question, given) && DIFFERS.find(([key]) => key === differs)?.[1];
  return [chosen, isBlank(why) ? null : firstLine(why)].filter(Boolean).join('，') || null;
}

/** What was said of it, in words; empty when nothing was. */
export function feedbackWords(question: CoordinatorQuestion, given: Given, feedback: Feedback): string[] {
  const reason = reasonWords(question, given, feedback);
  const { length } = feedback.preferences;
  return [
    feedback.needless && '不该问我',
    reason && `原因：${reason}`,
    length > 0 && (length === 1 ? '记了一条偏好' : `记了 ${length} 条偏好`),
  ].filter((each) => typeof each === 'string');
}

/** What each place a text can count for does, said beside it. */
export function useWords(use: Use, project: string | null): string {
  if (use === 'one') return '只留作样本，不发给 Coordinator';
  return use === 'project' ? `记进偏好，deputy 判断 ${project} 的题时会看` : '记进偏好，deputy 判断时都会看';
}

/** 「记下」 has something to record: words, or for this Question alone a reason chosen or words taken back. */
export const recordable = ({ text, use }: Writing, { differs, why }: Feedback) =>
  !isBlank(text) || (use === 'one' && (differs !== null || why !== ''));

/** What goes with an answer. Nothing said, nothing goes. */
export function sentFeedback({ needless, differs, why }: FeedbackDraft) {
  return {
    ...(needless && { needless: true as const }),
    ...(differs && { differs }),
    ...(why && !isBlank(why) && { why }),
  };
}

/**
 * What an answer cannot carry, to be recorded before the group is submitted: all that was said of a Question left
 * without an answer, and what was taken back of what the server already has.
 */
export function feedbackBefore(
  { feedback }: CoordinatorQuestion,
  { needless, differs, why }: FeedbackDraft,
  answered: boolean,
): CoordinatorQuestionFeedbackInput | null {
  const change: CoordinatorQuestionFeedbackInput = {};
  if (needless !== undefined && needless !== !!feedback?.needless && !(answered && needless))
    change.needless = needless;
  if (differs !== undefined && differs !== (feedback?.differs ?? null) && !(answered && differs))
    change.differs = differs;
  if (why !== undefined && why !== (feedback?.why ?? '') && !(answered && !isBlank(why)))
    change.why = isBlank(why) ? null : why;
  return Object.keys(change).length > 0 ? change : null;
}

/* ---- deputy 试答 ---- */

export type Trial =
  /** Not looked at, or not worth a word: asking for it has it looked at. */
  | { state: 'none' }
  /** `decides`: autopilot is on, and it may take the Question. */
  | { state: 'looking'; decides: boolean }
  /** It has its judgement; the server gives it once the user wants to see it. */
  | { state: 'hidden' }
  | { state: 'failed' }
  | { state: 'said'; chooses: string; why: string; levels: string | null };

export function trialOf(question: CoordinatorQuestion): Trial {
  const { deputy } = question;
  if (!deputy) return { state: 'none' };
  if (deputy.state === 'looking' || deputy.state === 'judging')
    return { state: 'looking', decides: deputy.state === 'judging' };
  if (deputy.why)
    return { state: 'said', chooses: choosesWords(question), why: deputy.why, levels: levelsWords(question) };
  if (deputy.look && deputy.ready && !deputy.shown) return { state: 'hidden' };
  // It looks at each one unasked, and says nothing when that came to nothing.
  return deputy.look === 'always' && !deputy.shown ? { state: 'none' } : { state: 'failed' };
}

/** Said beside the button while it looks: only once the user asked. */
export const looksForUser = ({ deputy }: CoordinatorQuestion) => deputy?.state === 'looking' && deputy.look === 'asked';

function sureWords(sure: number | null | undefined): string {
  if (sure == null) return '';
  return sure < SURE ? `，没把握（${sure}%）` : `，把握 ${sure}%`;
}

function choosesWords(question: CoordinatorQuestion, also = ''): string {
  const { touches, sure } = question.deputy!;
  return touches === 'yours' ? '会留给你' : `${also}会选 ${recommended(question)}${sureWords(sure)}`;
}

const LOW = `「${levelName('low')}」`;
const MID = `「${levelName('mid')}」`;
const HIGH = `「${levelName('high')}」`;

/** From which level on it takes the Question; as `settle` (packages/coordinator/src/components/deputy.ts) has it. */
function levelsWords(question: CoordinatorQuestion): string | null {
  const { touches, sure, missing, again } = question.deputy!;
  const takes = `替你选 ${recommended(question)}`;
  switch (touches) {
    case 'easy':
      if ((sure ?? 0) >= SURE) return `${LOW}起就${takes}`;
      return `${LOW}时会留给你，${MID}起${takes}`;
    case 'dev':
      return `${LOW}时会留给你，${MID}起${takes}`;
    case 'live': {
      if (!missing) return `只有${HIGH}时才${takes}`;
      const lacks = missing.replace(/。$/, '');
      return again ? `哪一档都留给你：还缺${lacks}` : `${HIGH}时会先退回：缺${lacks}`;
    }
    case 'yours':
      return '哪一档都留给你';
    default:
      return null;
  }
}

/** Under an answer in the Thread: what the deputy said on trial, once the user answered by themselves; null without one. */
export function trialLine(question: CoordinatorQuestion): { words: string; other: boolean } | null {
  const { status, answeredBy, deputy, answer } = question;
  if (status !== 'answered' || answeredBy === 'deputy' || !deputy?.look || !deputy.why) return null;
  const other = chosenOtherwise(question, answer);
  return {
    words: `deputy 试答：${choosesWords(question, other ? '' : '也')}`,
    other: other && deputy.touches !== 'yours',
  };
}

export const rightWord = (question: CoordinatorQuestion, given: Given) =>
  chosenOtherwise(question, given) ? '也可以' : '对';

/** What stands in the answer panel's draft for a Question, as an answer. */
export const givenBy = (choice: { option?: string; text: string; skipped: boolean }): Given =>
  choice.skipped ? null : answerInput(choice.option, choice.text);

/* ---- deputy 准不准 ---- */

/** Under this many the numbers say nothing yet. */
const ENOUGH = 30;
/** The latest this many count. */
const LATEST = 100;

export interface AccuracyView {
  head: string;
  /** null: not enough yet. */
  rows: { level: string; taken: number; differs: DeputyAccuracy['levels'][number]['questions'] }[] | null;
  note: string;
}

/**
 * null: nothing to show while it never looked at any by itself. changed: the user's own system prompt is in force; only
 * what was judged with it counts.
 */
export function accuracyView({ counted, levels }: DeputyAccuracy, always: boolean, changed = false): AccuracyView | null {
  if (!always && counted === 0) return null;
  const over = always ? '' : ' · 已停止积累';
  if (counted < ENOUGH)
    return {
      head: `已攒 ${counted} 题${over}`,
      rows: null,
      note: `${changed ? '改过系统提示词，从 0 重新攒。' : ''}攒满 ${ENOUGH} 题以后，这里写出 Autopilot 开到每一档时，它会替你定几题、几题和你选的不同。`,
    };
  const excused = Math.max(...levels.map((each) => each.excused));
  const others = excused > 0 ? `另有 ${excused} 题是你有了新想法、题没说清，或你说它那样选也可以，不算它错。` : '';
  return {
    head: `最近 ${Math.min(counted, LATEST)} 题${over}`,
    rows: levels.map(({ level, taken, questions }) => ({
      level: levelName(level),
      taken,
      differs: questions.filter(({ result }) => result === 'differs'),
    })),
    note: `${others}提交前你看过它答案的题不在里面。`,
  };
}
