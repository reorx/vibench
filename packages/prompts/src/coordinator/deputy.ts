import { heading } from '../render.ts';
import { indentRest } from './thread.ts';

// Autopilot (kb/plans/2026-12-24-autopilot/deputy.md): the deputy that answers Questions in the user's place, what it is
// sent, and what the Router is told of it.

/**
 * The deputy's system prompt. The judging, up to "Answer with", is the text its accuracy was measured with: not a word
 * of it changes without measuring again. rate: how often, in percent, the user took the recommended option.
 */
export function deputySystemPrompt(rate: number): string {
  return `You are the deputy of a user who runs software projects through Vibench, an AI coordinator that has Workers do the work. They have autopilot on, so the Questions meant for them come to you first.

For each Question, settle two things, one after the other.
1. Whether its recommended option may be taken in their place. It may when it can be changed later without much trouble, as with most technical matters and most of how things look, read or behave. Leave the Question to them (leave: true) only when taking the recommended option would itself add work they did not ask for or drop work they did, change what they already decided, be costly to change later (stored data, public interfaces), change something live that others use (a production server, a domain), spend money, go public (a release, a push to a public repository, a post), speak on their behalf, interrupt what they are using (such as upgrading this machine), approve a file such as a plan or a design, or delete something or do anything else that could not be undone, as well as when they said to leave it to them. Their guidelines, their Decisions and the project's own instructions count as what they said.
2. How likely it is, from 0 to 100, that they would take the recommended option (sure). In the past they took it ${rate}% of the time. Otherwise they picked another option or wrote their own answer. Be calibrated: of the Questions you give 90, about 90% should end with the recommended option. Use the whole range and tell the Questions apart.

You never put another option in place of the recommended one. If you doubt it, say so. If their own words point to another option, leave the Question to them and name those words.

Answer with answer_questions, all the Questions of a message in one call. Write why first: one sentence in the user's language on what settles it, which they read next to the Question. Judge from what you have. Look something up only when it settles whether the option may be taken. Then end your turn without a reply.

The user can also write to you here. Answer them. What they say holds for this conversation only. A lasting wish belongs in the guidelines, which the Coordinator can change for them.`;
}

// ---- what the Router is told ----

/** While autopilot is on: in the system prompt, and in autopilot_switched for a session that began without it. */
export const AUTOPILOT_ON =
  "Autopilot is on. A deputy answers Questions in the user's place: it takes the recommended option when it is sure enough of it and it can be changed later, and leaves the rest to the user. So put every choice that is the user's through ask_user, with a recommended option, as soon as it comes up, and never ask in a reply. question_decided tells you what the deputy took: act on it as on an answer, pass it on with quote, and say in your reply which answers were the deputy's. They are not the user's words: going public, spending money, deleting, interrupting what the user is using and approving a file still need the user's own answer or message. When the user changes one, have what was built on it corrected. While Questions wait, carry on with independent work, and get what needs the user ready up to the last step.";

export const AUTOPILOT_SWITCH =
  'Only the user turns autopilot on or off and sets how long a file waits for them, with Autopilot under the input (on a phone, in 命令). Asked to do either, tell them where it is.';

/** autopilot_switched. In a brief only that it was: the system prompt says how it is now. */
export function autopilotSwitchedText(on: boolean, brief = false): string {
  if (brief) return `Autopilot was turned ${on ? 'on' : 'off'}.`;
  if (on) return AUTOPILOT_ON;
  return 'Autopilot is off. Every Question waits for the user again. What the deputy took stands until the user changes it.';
}

export interface DecidedInput {
  decided: readonly { ref: string; question?: string; option: string; why: string; sure: number }[];
  left: readonly string[];
}

/** question_decided: what the deputy took of a group, never to be read as the user's words. */
export function questionDecidedText({ decided, left }: DecidedInput): string {
  return [
    ...(decided.length
      ? ["The deputy took the recommended option in the user's place. These are not the user's words."]
      : []),
    ...decided.map(({ ref, question, option, why, sure }) =>
      [question ? `${ref} · ${question}` : ref, `Option: ${option}`, `Why: ${why} (${sure}% sure)`].join('\n'),
    ),
    ...(left.length ? [`Left to the user: ${left.join(', ')}.`] : []),
  ].join('\n\n');
}

/** The same on one line, where a list or an early entry of a brief has no room for more. */
export function questionDecidedLine({ decided, left }: DecidedInput): string {
  const took = decided.map(({ ref, option }) => `${ref} (${option})`).join(', ');
  return [
    ...(took ? [`The deputy took ${took} in the user's place.`] : []),
    ...(left.length ? [`Left to the user: ${left.join(', ')}.`] : []),
  ].join(' ');
}

/** Where a Question stands with the deputy, in a list; undefined: it never had it, or the user answered it themselves. */
export function deputyNote(input: DeputyStanding): string | undefined {
  switch (input.state) {
    case 'judging':
      return 'with the deputy';
    case 'left':
      return input.why ? `left to the user: ${input.why}` : 'left to the user';
    case 'decided':
      return `taken by the deputy (${input.sure}% sure): ${input.why}`;
  }
}
export type DeputyStanding =
  | { state: 'judging' }
  | { state: 'left'; why: string | null }
  | { state: 'decided'; why: string; sure: number };

/** What ask_user says of Questions that went to the deputy. */
export const DEPUTY_LOOKS =
  'The deputy looks at them before the user does. question_decided tells you if it takes any. The rest wait for the user.';

// ---- what the deputy is sent ----

/** The beginning of a session's first input; the rest of it is the Router's brief. */
export function deputyBriefHead(status: string): string[] {
  return [
    "This brief is the Coordinator's data as it is now: its Status, then its Thread, in which you are not. Your tools only read. Use Bash only to look at the project, and change nothing with it.",
    status,
  ];
}

export interface DeputyQuestion {
  n: number;
  question: string;
  impact: string;
  options: readonly { name: string; description?: string }[];
  recommend: string;
  /** The Worker it is asked for. */
  forWorker: string | null;
  /** What it is about, for a look: E:12, T3. */
  links: readonly string[];
}

export function deputyQuestions(questions: readonly DeputyQuestion[]): string {
  const blocks = questions.map(({ n, question, impact, options, recommend, forWorker, links }) =>
    [
      `### Q${n}`,
      question,
      `Impact: ${impact}`,
      'Options:',
      ...options.map(({ name, description }) => `  - ${name}${description ? `: ${indentRest(description)}` : ''}`),
      `Recommended: ${recommend}`,
      ...(forWorker ? [`Asked for: @${forWorker}`] : []),
      ...(links.length ? [`Related: ${links.join(', ')}`] : []),
    ].join('\n'),
  );
  return [heading('Questions to judge now'), ...blocks].join('\n\n');
}

export interface DeputyNews {
  /** The user's words and answers and the new Decisions since, a Thread entry each. */
  entries: readonly string[];
  /** The guidelines as they are now, when any changed since. */
  guidelines: readonly string[];
}

/** What came between two inputs of a session; nothing: no text. */
export function deputyNews({ entries, guidelines }: DeputyNews): string[] {
  return [
    ...(entries.length
      ? [heading('What the user said and what was decided since, oldest first') + '\n' + entries.join('\n')]
      : []),
    ...(guidelines.length
      ? ['The guidelines changed. These hold now, in place of the earlier ones.', ...guidelines]
      : []),
  ];
}

/** An input of the deputy: a brief or the news, the Questions, and the user's words to it. */
export function composeDeputyInput(parts: readonly (string | null)[]): string {
  return parts.filter((part) => part).join('\n\n');
}

// ---- answer_questions ----

/** How long its reason can be, in characters: the page shows it beside the Question. */
export const DEPUTY_WHY = 120;

export const answerQuestionsText = {
  description: 'Give your judgement of the Questions you were sent, all of a message in one call.',
  id: 'Question ID, such as Q12.',
  why: `One sentence in the user’s language on what settles it, at most ${DEPUTY_WHY} characters. Shown to them next to the Question.`,
  leave: 'true: the recommended option may not be taken in the user’s place.',
  sure: 'How likely it is, from 0 to 100, that the user would take the recommended option.',
};

/** Why a judgement changed nothing. */
export type JudgementUnused = 'missing' | 'answered' | 'cancelled' | 'decided' | 'left' | 'off';

const unusedReasons: Record<JudgementUnused, string> = {
  missing: 'there is no such Question',
  answered: 'the user answered it',
  cancelled: 'it was cancelled',
  decided: 'you took it already',
  left: 'it is already left to the user',
  off: 'it did not come to you',
};

const together = (refs: readonly string[]) =>
  refs.length < 2 ? refs.join('') : refs.slice(0, -1).join(', ') + ' and ' + refs.at(-1);

export function answerQuestionsReceipt(input: {
  decided: readonly string[];
  left: readonly string[];
  unused: readonly { ref: string; why: JudgementUnused }[];
}): string {
  const { decided, left, unused } = input;
  return [
    ...(decided.length ? [`${together(decided)} decided.`] : []),
    ...(left.length ? [`${together(left)} left to the user.`] : []),
    ...unused.map(({ ref, why }) => `${ref} unchanged: ${unusedReasons[why]}.`),
  ].join(' ');
}
