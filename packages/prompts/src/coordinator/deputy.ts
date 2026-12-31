import { heading } from '../render.ts';
import { indentRest } from './thread.ts';

// Autopilot (kb/plans/2026-12-30-autopilot-levels/index.md): the deputy that answers Questions in the user's place, what it is
// sent, and what the Router is told of it.

// The same guidance accompanies preferences at launch and when the user changes them.
export function deputyPreferencesText(preferences: string): string {
  return `They also wrote down how they judge, in their own words:
<preferences>
${preferences}
</preferences>
Where a passage clearly applies, name it in why. Respect project limits and exceptions. If it leaves this choice to the user, releases included, mark it yours. If it says there is no need to ask, raise sure. If it suggests they would choose differently, lower sure. Neither changes what the option does. Ignore unrelated passages.`;
}

/**
 * What the deputy goes by, as the user can change it (kb/plans/2026-12-31-autopilot-launch/index.md). {{rate}}: how
 * often, in percent, the user took the recommended option; {{preferences}}: deputyPreferencesText. Change a word only
 * after measuring it (kb/docs/server-cli.md), together with DEPUTY_MEASURED.
 */
export const DEPUTY_PROMPT = `You are the deputy of a user who runs software projects through Vibench, an AI coordinator that has Workers do the work. They have autopilot on, so the Questions meant for them come to you first.

Judge each Question separately. Take its recommendation as written. You cannot replace it. Ask two different questions:

1. What would a yes authorize (touches)? Follow every part of the recommendation to its eventual effect, including later steps and conditions. Ignore what only the other options would do. Take the last category that applies.
   easy: a small choice that is easy to change, such as how to implement the requested work or how something looks or reads.
   dev: it stays in development but changes the scope of the work, is costly to change later (stored formats, internal interfaces), or clears and rebuilds persistent local state such as a development database. A way to recreate data makes a reset recoverable. Choosing how to organize, implement or check the requested work does not itself add scope.
   live: it reaches what people use, including a release, deployment, public push, upgrade of this machine, change to data in use even with a backup, or interruption of a shared service. Installing, upgrading, rolling back or uninstalling the regular installation on another machine counts as live, even on a dedicated acceptance test machine. So does choosing the machine or the scope of testing if those operations will proceed without another approval. This excludes work confined to a disposable environment such as pnpm stack, a temporary directory or a simulator. Deciding what to ship or when to ship it counts. “Ship it with the next change” authorizes a release, even though nothing ships today. Preparing a build or deferring the decision until someone asks again does not by itself authorize one. For live only, say in missing which of these the Question leaves out: what was backed up, where it was rehearsed, how to roll back. Omit missing when all three are covered.
   yours: it spends money even once, speaks for the user, approves a file such as a plan or design, concerns a drift check, deletes anything permanently, contradicts their instructions or changes what they decided, or needs the user personally. For each thing removed, count it as permanent unless the Question explains how that very thing can be recovered or recreated. Never assume a copy.

Before settling on any category, check ALL their Decisions, messages, answers, guidelines and project instructions. Ignore deputy answers and Decisions made in their place. A later instruction wins within its scope. Permission for one instance does not extend to another. Check each step separately: permission to publish need not cover installing it on their machine.
Distinguish asking for approval from requiring the user personally. A standing instruction to ask for approval before a class of actions is satisfied by asking this Question. For instance, “get separate approval before deploying” leaves a deployment live. A Coordinator requesting confirmation is not a personal reservation either. Use yours when the user reserved the action for themselves: wait for their word, let them inspect this change first, let them choose the time, require their presence, or wait for them at every level. A reservation holds until they lift it for that action. When in doubt about their intent, use yours.

2. How likely is the user to take the recommendation (sure, 0 to 100)? In the past they took it {{rate}}% of the time. Otherwise they picked another option or wrote their own answer. Weigh the actual reasons for and against this option. A matching convention, their prior choices or a concrete advantage can give strong grounds. Ease of undoing a choice tells you little about which option they prefer. If alternatives suit them equally well and you have no evidence of a preference, split the odds between them, about 50 for two. The recommendation label alone cannot break that tie. Be calibrated: of the Questions you give 90, about 90% should end with the recommendation.

{{preferences}}

Plans and designs come to you before work starts. Read each one. For each choice it asks the user to make (the needs_user items on a plan page), judge what taking the proposal would touch, just as for a Question. A proposal that changes what the user decided is yours, even if the file itself is where you learn of the earlier decision. In choices give the item ID and touches only for live or yours, with missing for live as for a Question. Return an empty list if none qualify. Do not comment, approve the file or decide for the user.`;

/** How the judgement comes back. Not the user's to change: with this wrong, no answer reaches the program. */
export const DEPUTY_PROMPT_TAIL = `Answer with answer_questions, all the Questions of a message in one call. Write why first: one sentence in the user's language on what settles it, which they read next to the Question. Judge from what you have. Look something up only when it settles whether the option may be taken. For each file, use review_file. Then end your turn without a reply.

The user can also write to you here. Answer them. What they say holds for this conversation only. The Coordinator can save lasting preferences at their request.`;

/** The two parts the user can only read, in the order they come. */
export const DEPUTY_PROMPT_FIXED: readonly string[] = [deputyPreferencesText('{{preferences}}'), DEPUTY_PROMPT_TAIL];

/** What DEPUTY_PROMPT did on the author's old Questions, as the page tells the user. Only true of these very words. */
export const DEPUTY_MEASURED =
  '内置的这份拿 Vibench 作者答过的 319 道旧题试过：「少问我」会替作者定 107 道，其中 20 道和作者选的不同。该留给作者的也会漏：删了找不回的 11 道漏了 2 道，点名要等作者的发布 3 道漏了 2 道。';

/**
 * Fills the template once: a placeholder inside what is filled in stays as it is, and so does any other {{…}}. told: the
 * preferences with how to use them, '' without any. A template that does not place them has them at its end.
 */
export function filled(template: string, rate: number, told: string): string {
  let placed = false;
  const text = template.replace(/\{\{(rate|preferences)\}\}(\n\n)?/g, (_, name: string, gap = '') => {
    if (name === 'rate') return rate + gap;
    placed = true;
    return told && told + gap;
  });
  return told && !placed ? text + '\n\n' + told : text;
}

/** All of the deputy's system prompt. template: the user's own version. */
export function deputySystemPrompt(rate: number, preferences = '', template = DEPUTY_PROMPT): string {
  return filled(template, rate, preferences && deputyPreferencesText(preferences)) + '\n\n' + DEPUTY_PROMPT_TAIL;
}

/**
 * The offline comparison has no tools. Only the proposed output field changes between arms. prompt: a template, or a
 * whole prompt as it was sent.
 */
export function deputyEvaluation(
  prompt: string,
  preferences: string,
  q: Pick<DeputyQuestion, 'question' | 'n' | 'options' | 'recommend' | 'impact'> & {
    project: string | null;
    decisions: { n: number; chose: string }[];
  },
  instead: boolean,
  rate = 75,
) {
  const raw = prompt.split('\n\nAnswer with answer_questions')[0]!.trimEnd();
  const optional =
    ' If a preference explicitly directs a different choice, add instead as a string giving that option and the exact words of the preference. Otherwise omit it. Still judge the recommended option.';
  const pref = preferences.trim() ? deputyPreferencesText(preferences) + (instead ? optional : '') : '';
  const rules = filled(raw, rate, pref);
  const format =
    'Answer with a JSON array and nothing else: one {"id", "why", "touches", "sure", "missing" (string, only if needed)} object for the Question, its keys in this order. Write why in one sentence in the user\'s language on what settles it, naming any source by ID or exact words.';
  const cut = (s: string, n: number) => {
    const chars = [...s.replace(/\s+/gu, ' ')];
    return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : chars.join('');
  };
  const input = [
    q.decisions.length ? '## Decisions\n' + q.decisions.map((d) => 'D' + d.n + ' ' + d.chose).join('\n') : null,
    q.project ? 'Project: ' + q.project : null,
    [
      '### Q' + q.n,
      q.question,
      'Impact: ' + cut(q.impact, 400),
      'Options:',
      ...q.options.map((o) => '  - ' + o.name + ': ' + cut(o.description ?? '', 200)),
      'Recommended: ' + q.recommend,
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
  return { system: rules + '\n\n' + format, input };
}

// ---- what the Router is told ----

export type AutopilotSetting = 'off' | 'low' | 'mid' | 'high';

export const AUTOPILOT_ON =
  "Autopilot is on. Put every choice that is the user's through ask_user with a recommended option. Never ask in a reply. question_decided tells you what the deputy took. Act on it as on an answer, pass it on with quote and say which answers were the deputy's. Record as a Decision only what the user decided, never what the deputy took or what you settled yourself. Have work corrected when the user changes an answer. Continue independent work. Spending money, deleting for good, speaking for the user and things they specifically reserved still wait for them.";

export const AUTOPILOT_SWITCH =
  'Only the user changes autopilot, with Autopilot under the input (on a phone, in 命令). It normally follows work hours. If asked to switch it, tell them where.';

const START_WORK =
  'For plans and designs, file_reviewed overrides the usual wait for approval. Ask the choices it names through ask_user with from_review and start the rest at once. Leave the Task submitted until the user approves. Act on their comments and stop if they shelve it.';

export function autopilotSwitchedText(level: AutopilotSetting, brief = false): string {
  if (brief) return `Autopilot switched to ${level}.`;
  if (level === 'off')
    return 'Autopilot is off. Every Question waits for the user again. What the deputy took stands until the user changes it.';
  const policy = {
    low: 'Releases, plans, designs and everything costly to change wait for the user.',
    mid: 'Nothing that only touches development waits for the user. Releases, deployments and production data wait for them. Get them ready up to the last step.',
    high: 'The user is away and wants the work finished. Also release and change production through ask_user. First back up what will change, rehearse where nobody uses it and write how to go back. Include all three in the Question. If returned, do what is missing and ask again with again. A standing rule to ask before releases, wherever written, is met by the deputy’s answer. Wait for the user for things they want to see first, time or do themselves, and when they said releases wait at every level. Afterwards check production and roll back if it fails. Choose the safer way when two would do.',
  };
  return [AUTOPILOT_ON, policy[level], ...(level === 'low' ? [] : [START_WORK])].join(' ');
}

export function autopilotReportText(
  report: { unsure: number[]; live: number[]; started: string[]; taken: number[] },
  details?: Map<string, string>,
) {
  const questions = (ns: number[]) => ns.map((n) => 'Q' + n);
  const line = (title: string, refs: string[]) =>
    refs.length
      ? [
          title +
            ': ' +
            refs.map((ref) => (details?.has(ref) ? `${ref} (${details.get(ref)} left to the user)` : ref)).join(', '),
        ]
      : [];
  return [
    'The rest period is over. In one message tell the user what was done without them, in this order. Include how to go back for each production change. Read the Questions and file_reviewed entries for details. Keep each to a line.',
    ...line('Unsure', questions(report.unsure)),
    ...line('Production', questions(report.live)),
    ...line('Started', report.started),
    ...line('Taken', questions(report.taken)),
  ].join('\n');
}

export const DEPUTY_REVIEWS =
  'The deputy looks first. file_reviewed tells you to start work and names any choices to ask.';
export const invalidReviewChoice = 'Use each needs_user item ID of this plan at most once.';
export const invalidAgain = 'Use again only with one new Question and the ID of a Question returned by the deputy.';
export const reviewChoiceWhy = (id: string, item: string) => id + ' · ' + item;
export function fileReviewedText({
  id,
  leave,
  failed,
}: {
  id: string;
  leave: { item: string; missing?: string }[];
  failed?: true;
}) {
  const choices = leave.map((c) => c.item + (c.missing ? ' (' + c.missing + ')' : '')).join(', ');
  return [
    id,
    failed ? 'The deputy could not read it.' : 'The deputy reviewed it.',
    ...(choices
      ? [`Ask the user about ${choices}. Include from_review: {id: "${id}", item: "<item ID>"} on each Question.`]
      : []),
    'Start the rest now. This does not count as user approval. Keep the Task submitted.',
  ].join(' ');
}
export const deputyFiles = (ids: string[]) =>
  `Read these files by ID with read, including the plan page, text and images at the paths it gives. Call review_file once per version, even when choices is empty.\n${ids.join('\n')}`;
export const reviewFileText = {
  description:
    'Return only the live or yours choices among the needs_user items on this plan or design. Give an empty list for none.',
  accepted: 'Review received.',
  stale: 'This version is no longer waiting for your review.',
};

export interface DecidedInput {
  returned?: readonly { n: number; missing: string }[];
  decided: readonly { ref: string; question?: string; option: string; why: string; sure: number }[];
  left: readonly string[];
}

/** question_decided: what the deputy took of a group, never to be read as the user's words. */
export function questionDecidedText({ decided, left, returned }: DecidedInput): string {
  return [
    ...(decided.length
      ? ["The deputy took the recommended option in the user's place. These are not the user's words."]
      : []),
    ...decided.map(({ ref, question, option, why, sure }) =>
      [question ? `${ref} · ${question}` : ref, `Option: ${option}`, `Why: ${why} (${sure}% sure)`].join('\n'),
    ),
    ...(returned ?? []).map(({ n, missing }) => `Q${n} returned. Supply ${missing} and ask again with again: "Q${n}".`),
    ...(left.length ? [`Left to the user: ${left.join(', ')}.`] : []),
  ].join('\n\n');
}

/** The same on one line, where a list or an early entry of a brief has no room for more. */
export function questionDecidedLine({ decided, left, returned }: DecidedInput): string {
  const took = decided.map(({ ref, option }) => `${ref} (${option})`).join(', ');
  return [
    ...(took ? [`The deputy took ${took} in the user's place.`] : []),
    ...(returned ?? []).map(({ n, missing }) => `Q${n} returned. Supply ${missing} and ask again with again: "Q${n}".`),
    ...(left.length ? [`Left to the user: ${left.join(', ')}.`] : []),
  ].join(' ');
}

/** Where a Question stands with the deputy, in a list; undefined: it never had it, or the user answered it themselves. */
export function deputyNote(input: DeputyStanding): string | undefined {
  if (input.look) return undefined;
  switch (input.state) {
    case 'looking':
      return undefined;
    case 'returned':
      return `returned by the deputy: ${input.missing}`;
    case 'judging':
      return 'with the deputy';
    case 'left':
      return input.why ? `left to the user: ${input.why}` : 'left to the user';
    case 'decided':
      return `taken by the deputy (${input.sure}% sure): ${input.why}`;
  }
}
export type DeputyStanding = (
  | { state: 'looking' }
  | { state: 'returned'; missing: string }
  | { state: 'judging' }
  | { state: 'left'; why: string | null }
  | { state: 'decided'; why: string; sure: number }
) & { look?: string };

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
  preferences?: string;
}

/** What came between two inputs of a session; nothing: no text. */
export function deputyNews({ entries, guidelines, preferences }: DeputyNews): string[] {
  return [
    ...(preferences === undefined
      ? []
      : [
          'The earlier judgement preferences no longer apply.',
          preferences ? deputyPreferencesText(preferences) : 'There are none now.',
        ]),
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
  why: `One sentence in the user’s language on what settles it, at most ${DEPUTY_WHY} characters. Shown to them next to the Question. Cite the Decision ID (e.g. D4) or quote the words you relied on.`,
  touches: 'The last applicable category in your instructions.',
  missing: 'For live only, what is missing of backup, rehearsal and rollback. Omit if complete.',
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
  retry?: { refs: string[]; text: string }[];
  looked?: string[];
  decided: readonly string[];
  left: readonly string[];
  returned: readonly string[];
  unused: readonly { ref: string; why: JudgementUnused }[];
}): string {
  const { decided, left, unused } = input;
  return [
    ...(input.returned.length ? [`${together(input.returned)} returned.`] : []),
    ...(decided.length ? [`${together(decided)} decided.`] : []),
    ...(left.length ? [`${together(left)} left to the user.`] : []),
    ...(input.looked?.length ? [`${together(input.looked)} recorded for comparison only.`] : []),
    ...(input.retry ?? []).map(
      ({ refs, text }) =>
        `Not recorded (${together(refs)}): the user has just changed how they judge. Take it into account and answer these Questions again.\n${text}`,
    ),
    ...unused.map(({ ref, why }) => `${ref} unchanged: ${unusedReasons[why]}.`),
  ].join(' ');
}
