import type {
  CoordinatorEntryVNext,
  CoordinatorQuestion,
  CoordinatorQuestionAnswerInput,
  CoordinatorQuestionGroupDetail,
  CoordinatorTaskVNext,
} from './api/types.ts';
import { isBlank } from './forms.ts';
import { firstLine } from './coordinator-thread.ts';
import { clockOn, dayLabel, formatSpan } from './format.ts';

// A group of Questions on the work page and the home page (kb/docs/coordinator/ui/02-work.md「答题卡」
// 「底部」): which wait, and the words of the 「等你回答」 bar, the group card, the user's answer in the
// Thread and what the server is sent. The Questions of one `ask_user` call are a group: they share
// `askedEntry`. The bar, the cards, the panel, the Workers column and the home page all read them here.

/** The 「等你回答」 bar never opens up (D140): this many rows, then only 「还有 N 组」. */
const BAR_ROWS = 3;

export function askLabel(links: readonly string[]) {
  return ['ask_user', ...links.filter((id) => !id.startsWith('E:'))].join(' ');
}

export interface QuestionGroup {
  /** The Thread entry that asked: the group's identity. */
  askedEntry: number;
  /** By `n`, whatever became of each. */
  questions: CoordinatorQuestion[];
  forWorker: string | null;
  /** When the group was asked. */
  since: string;
}

/** Every group, in the order they were asked. */
export function questionGroups(questions: readonly CoordinatorQuestion[]): QuestionGroup[] {
  const held = new Map<number, CoordinatorQuestion[]>();
  for (const question of [...questions].sort((a, b) => a.n - b.n)) {
    if (question.proposedEntry === question.askedEntry) continue;
    const group = held.get(question.askedEntry);
    if (group) group.push(question);
    else held.set(question.askedEntry, [question]);
  }
  return [...held]
    .sort(([a], [b]) => a - b)
    .map(([askedEntry, all]) => ({
      askedEntry,
      questions: all,
      forWorker: all[0]!.forWorker,
      since:
        all[0]!.proposedEntry == null
          ? all[0]!.createdAt
          : (all.find((q) => q.status === 'open')?.statusSince ?? all[0]!.createdAt),
    }));
}

/** A Worker shows only actionable rows, but opens the original group for shared drafts and submission. */
export function workerQuestionCards(asked: readonly QuestionGroup[], ended: boolean) {
  const history: QuestionGroup[] = [];
  const pending: { group: QuestionGroup; card: QuestionGroup }[] = [];
  let count = 0;
  for (const group of asked) {
    const open = ended ? [] : group.questions.filter((q) => q.status === 'open');
    const closed = ended ? group.questions : group.questions.filter((q) => q.status !== 'open');
    if (open.length) pending.push({ group, card: { ...group, questions: open } });
    if (closed.length) history.push({ ...group, questions: closed });
    count += closed.length;
  }
  return { history, pending, count };
}

// The deputy (kb/plans/2026-12-24-autopilot/deputy.md) has a Question first while autopilot is on. It stays
// `open` meanwhile: the user may answer it, but it does not wait for them yet.

/** The deputy has it now. `deputy` stays as it was once the user answered. */
export function isJudging({ status, deputy }: CoordinatorQuestion): boolean {
  return status === 'open' && deputy?.state === 'judging';
}

/** Open, and the user's to answer. */
export function waitsForUser(question: CoordinatorQuestion): boolean {
  return question.status === 'open' && !isJudging(question);
}

/** The deputy's choice stands, and the user can change it until the Coordinator ends. */
export function changeable({ status, answeredBy }: CoordinatorQuestion): boolean {
  return status === 'answered' && answeredBy === 'deputy';
}

/** Under this the deputy is not sure of what it chose: said wherever its choice is, and listed first. */
export const SURE = 70;
export const isUnsure = (question: CoordinatorQuestion): boolean =>
  changeable(question) && (question.deputy?.sure ?? 100) < SURE;

/** The deputy sent it back to be asked again: it said nothing of a backup, a rehearsal or a way back. */
export const isReturned = ({ status, deputy }: CoordinatorQuestion): boolean =>
  status === 'cancelled' && deputy?.state === 'returned';

/** What a Question sent back lacked, and the number it was asked again under, among `questions`. */
export function returnedWords(question: CoordinatorQuestion, questions: readonly CoordinatorQuestion[] = []): string {
  const missing = (question.deputy?.missing ?? question.cancelReason ?? '').replace(/。$/, '');
  const again = questions.find(({ deputy }) => deputy?.again === question.n);
  return [missing, again && `补上后重新问了 Q${again.n}`].filter(Boolean).join('。');
}

/** It only looked, for the user or by itself: it decided nothing, and the Question was the user's all along. */
const onTrial = (deputy: CoordinatorQuestion['deputy']): boolean => !!deputy?.look && deputy.state !== 'judging';

/** What the deputy made of a Question that is still open; null when it never had it. */
export function deputyWords(question: CoordinatorQuestion): string | null {
  const { status, deputy } = question;
  if (status !== 'open' || !deputy || deputy.state === 'decided' || deputy.state === 'returned') return null;
  if (onTrial(deputy)) return null;
  if (deputy.state === 'judging') return 'deputy 在看';
  return deputy.why ? `留给你定：${deputy.why}` : 'deputy 没看成，等你定';
}

/** The user answered otherwise than the deputy had. It only ever takes the recommended option. */
function overruled({ status, answeredBy, answer, deputy, recommend }: CoordinatorQuestion): boolean {
  if (status !== 'answered' || answeredBy === 'deputy' || deputy?.state !== 'decided') return false;
  return answer?.option !== recommend;
}

/** What the deputy made of a Question, on its detail: it stays there once the user answered. */
export function deputyNote(
  question: CoordinatorQuestion,
  questions: readonly CoordinatorQuestion[] = [],
): { words: string; why: string | null } | null {
  const { status, deputy, recommend } = question;
  if (isReturned(question)) return { words: 'deputy 退回', why: returnedWords(question, questions) };
  if (deputy?.state === 'decided') {
    const words = `deputy ${changeable(question) ? '选了' : '原来选了'} ${optionWords(question, recommend)}`;
    return { words, why: deputy.why ?? null };
  }
  if (status === 'open') return isJudging(question) ? { words: 'deputy 在看', why: null } : leftNote(deputy);
  return deputy?.state === 'left' ? leftNote(deputy) : null;
}

function leftNote(deputy: CoordinatorQuestion['deputy']) {
  if (!deputy || onTrial(deputy)) return null;
  return deputy.why ? { words: 'deputy 留给你定', why: deputy.why } : { words: 'deputy 没看成', why: null };
}

/**
 * What the deputy took that the user has not looked at (`deputySeenSeq`), the least sure first, and the entry of
 * the latest of them. Those the user has changed since are theirs.
 */
export function deputyDecided(
  questions: readonly CoordinatorQuestion[],
  seenSeq: number | null,
): { questions: CoordinatorQuestion[]; seq: number | null } {
  const entry = ({ deputy }: CoordinatorQuestion) => deputy?.entry ?? 0;
  const unseen = questions
    .filter((question) => changeable(question) && entry(question) > (seenSeq ?? 0))
    .sort((a, b) => (a.deputy?.sure ?? 0) - (b.deputy?.sure ?? 0) || a.n - b.n);
  return { questions: unseen, seq: unseen.length > 0 ? Math.max(...unseen.map(entry)) : null };
}

type DecidedEvent = Extract<
  Extract<CoordinatorEntryVNext, { kind: 'system.event' }>['content'],
  { event: 'question_decided' }
>;

/** What the deputy did with a group, after its name: 「替你选了 Q1；Q2、Q3 留给你」, 「退回 Q4：没写怎么退回」. */
export function decidedLine({ decided, left, returned = [] }: Omit<DecidedEvent, 'event' | 'group'>): string {
  const ids = (numbers: number[]) => numbers.map((n) => `Q${n}`).join('、');
  return [
    decided.length > 0 && `替你选了 ${ids(decided.map(({ n }) => n))}`,
    ...returned.map(({ n, missing }) => `退回 Q${n}：${missing.replace(/。$/, '')}`),
    left.length > 0 && `${ids(left)} 留给你`,
  ]
    .filter(Boolean)
    .join('；');
}

/** Some of it can still be answered: those the deputy has count too. */
export function groupWaits(group: QuestionGroup): boolean {
  return group.questions.some((question) => question.status === 'open');
}

/** Every one of them was withdrawn: nothing was submitted and nothing can be. */
export function groupCancelled(group: QuestionGroup): boolean {
  return group.questions.every((question) => question.status === 'cancelled');
}

/** The groups waiting for the user, the one that waited longest first. */
export function openGroups(questions: readonly CoordinatorQuestion[]): QuestionGroup[] {
  return questionGroups(questions)
    .filter((group) => group.questions.some(waitsForUser))
    .sort((a, b) => a.since.localeCompare(b.since) || a.askedEntry - b.askedEntry);
}

export function askBar(questions: readonly CoordinatorQuestion[]): { rows: QuestionGroup[]; more: number } {
  const open = openGroups(questions);
  const rows = open.slice(0, BAR_ROWS);
  return { rows, more: open.length - rows.length };
}

/** Who a Question is asked for; the Router's own have no Worker. */
function asker(forWorker: string | null): string {
  return forWorker ?? 'Coordinator';
}

/** What of a group waits for the user, as the Server's summary has it: the first of them, and how many. */
export function groupWaiting({ questions, forWorker }: Pick<QuestionGroup, 'questions' | 'forWorker'>) {
  const open = questions.filter(waitsForUser);
  const { n, question, impact } = open[0]!;
  return { n, count: open.length, question, impact, forWorker };
}

/**
 * The one line of a group on the 「等你回答」 bar and the home page: who asked, how many when more than
 * one, and the first of them; of those that still wait (`groupWaiting`).
 */
export function groupHead({
  forWorker,
  count,
  question,
}: {
  forWorker: string | null;
  count: number;
  question: string;
}): { who: string; question: string } {
  const asked = count > 1 ? `问了 ${count} 个问题` : '问';
  return { who: `${asker(forWorker)} ${asked}：`, question };
}

/** The group card's first line; the Worker it was asked for is written after it. */
export function cardHead(count: number): string {
  return `Coordinator 问了 ${count} 个问题`;
}

/** The questions still waiting, the one that waited longest first. */
export function openQuestions(questions: readonly CoordinatorQuestion[]): CoordinatorQuestion[] {
  return questions
    .filter((question) => question.status === 'open')
    .sort((a, b) => a.statusSince.localeCompare(b.statusSince) || a.n - b.n);
}

// Questions a Worker proposed (kb/plans/2026-12-21-worker-questions-and-artifact-loop/worker-questions.md
// 「你看到什么」): `proposed` until the Coordinator sends them as a group, which moves `askedEntry` off
// `proposedEntry`. The page never calls the sender the Router.

/** The Coordinator sent it to the user, whatever became of it since. */
function wasSent(question: CoordinatorQuestion): boolean {
  return question.proposedEntry !== null && question.askedEntry !== question.proposedEntry;
}

export interface Proposal {
  /** The turn's Questions the page has, by number. */
  questions: CoordinatorQuestion[];
  /** The tag beside the Worker's reply. */
  words: string;
  /** Once none waits to be sent and some were: the Question whose group the tag opens. Else the tag reads them. */
  go: number | null;
}

/** What a Worker's turn proposed (`content.proposed`), as it stands now; null when the page has none of them. */
export function proposalOf(
  ids: readonly string[] | undefined,
  questions: readonly CoordinatorQuestion[],
): Proposal | null {
  const wanted = new Set((ids ?? []).map(questionNumber));
  const mine = questions.filter((question) => wanted.has(question.n)).sort((a, b) => a.n - b.n);
  if (mine.length === 0) return null;
  const total = mine.length;
  const held = mine.filter((question) => question.status === 'proposed').length;
  const sent = mine.filter(wasSent);
  const words =
    held === total
      ? `提了 ${total} 道题，还没发给你`
      : held > 0
        ? `提了 ${total} 道题，${held} 道还没发给你`
        : sent.length === total
          ? `提的 ${total} 道题已发给你`
          : sent.length > 0
            ? `提的 ${total} 道题发给你 ${sent.length} 道，取消了 ${total - sent.length} 道`
            : `提的 ${total} 道题都取消了`;
  return { questions: mine, words, go: held === 0 && sent.length > 0 ? sent[0]!.n : null };
}

/** Where one proposed Question stands, on the read-only list. */
export function proposedState(question: CoordinatorQuestion): string {
  if (question.status === 'cancelled') return closedWords(question, false)!;
  return question.status === 'proposed' ? '还没发给你' : '已发给你';
}

/** A, B, C … by the option's place. */
export function optionKey(index: number): string {
  return String.fromCharCode(65 + index);
}

/** 「B：分词扩展」; just the name while the Question is not at hand. */
function optionWords(question: CoordinatorQuestion | undefined, name: string): string {
  const index = question?.options.findIndex((option) => option.name === name) ?? -1;
  return index < 0 ? name : `${optionKey(index)}：${name}`;
}

/** What the user answered, whole: the option, then the words as written. */
export function answerWords(question: CoordinatorQuestion | undefined, answer: CoordinatorQuestionAnswerInput): string {
  return [answer.option === undefined ? null : optionWords(question, answer.option), answer.text ?? null]
    .filter((part) => part !== null)
    .join('\n');
}

type AnswerContent = Extract<CoordinatorEntryVNext, { kind: 'user.answer' }>['content'];

/**
 * The user's bubble in the Thread: a line for each Question a submission covered. An answer from
 * before groups is one line without its number, its Question being the one in `links`.
 */
export function answerLines(
  content: AnswerContent,
  questions: readonly CoordinatorQuestion[],
  links: readonly string[] = [],
): { n: number | null; words: string }[] {
  const of = (n: number) => questions.find((question) => question.n === n);
  if (!('answers' in content)) return [{ n: null, words: answerWords(of(questionNumber(links[0])), content) }];
  const changed = new Set(content.changed?.map(({ n }) => n));
  const words = (n: number, answer: CoordinatorQuestionAnswerInput) =>
    `${changed.has(n) ? (answer.option === undefined ? '改成：' : '改成 ') : ''}${answerWords(of(n), answer)}`;
  return content.answers.map((item) => ({ n: item.n, words: item.skipped ? '没回答' : words(item.n, item) }));
}

/** 2 of 「Q2」; NaN for anything else. */
export function questionNumber(link: string | undefined): number {
  const match = /^Q([1-9]\d*)$/.exec(link ?? '');
  return match ? Number(match[1]) : Number.NaN;
}

/** The Questions a submission covered: 「Q1–Q3」 when they run on, else 「Q1、Q3」. */
export function answerRange(links: readonly string[]): string {
  const refs = links.filter((link) => !Number.isNaN(questionNumber(link)));
  const runsOn = refs.every((ref, index) => questionNumber(ref) === questionNumber(refs[0]) + index);
  return refs.length > 1 && runsOn ? `${refs[0]}–${refs.at(-1)}` : refs.join('、');
}

/** What the Questions of `links` ask, the first line of each, one after another; empty while none of them is read. */
export function questionsAsked(links: readonly string[], questions: readonly CoordinatorQuestion[]): string {
  return links
    .flatMap((link) => questions.find(({ n }) => n === questionNumber(link)) ?? [])
    .map(({ question }) => firstLine(question))
    .join(' ');
}

/** What the group card writes after a Question that can no longer be answered; null while it can. */
export function closedWords(question: CoordinatorQuestion, ended: boolean): string | null {
  if (isReturned(question)) return 'deputy 退回';
  if (question.status === 'cancelled') return question.cancelledBy === 'user' ? '你已取消' : '已取消';
  if (question.status === 'skipped') return '没回答';
  if (question.status !== 'answered') return ended ? 'end 时还没回答' : null;
  const { option, text } = question.answer ?? {};
  const written = text === undefined ? null : firstLine(text);
  const other = overruled(question);
  if (option === undefined) return `${other ? '你改成了' : '你回答'}：${written ?? ''}`;
  const verb = changeable(question) ? 'deputy 选了' : other ? '你改成了' : '你选了';
  const chosen = `${verb} ${optionWords(question, option)}`;
  return written === null ? chosen : `${chosen}，另外写了：${written}`;
}

/**
 * Why a cancelled Question was cancelled, under it on its card. The Router's reason as it wrote it. The system
 * cancels only when the user talks with the Worker it was asked for in its session (D248): its reason is
 * written for the Agents, the page says it in its own words.
 */
export function cancelWords(question: CoordinatorQuestion): string | null {
  if (question.status !== 'cancelled') return null;
  if (isReturned(question)) return returnedWords(question);
  if (question.cancelledBy === 'system')
    return question.forWorker ? `你直接对 ${question.forWorker} 说了话，程序取消了这个问题` : '程序取消了这个问题';
  return question.cancelReason;
}

// Every Question asked, to look back at (kb/plans/2026-12-22-question-history/index.md): the left column's
// groups, what a number says on hover, and what a detail tells of how it went. One group is what was asked
// at one time; Questions a Worker proposed and the Coordinator has not sent are a group too.

/**
 * Where a Question stands; `judging`, `decided`, `returned`: the deputy has it, took it, or sent it back; `left`,
 * `unsent`: it was still open, or not sent, when the Coordinator ended.
 */
export type QuestionState = CoordinatorQuestion['status'] | 'judging' | 'decided' | 'returned' | 'left' | 'unsent';

export const STATE_WORDS: Record<QuestionState, string> = {
  open: '等你回答',
  judging: 'deputy 在看',
  proposed: '还没发给你',
  answered: '已答',
  decided: 'deputy 选的',
  returned: 'deputy 退回的',
  left: 'end 时还没回答',
  unsent: 'end 时还没发给你',
  skipped: '没回答',
  cancelled: '已取消',
};

/** What a group with several of them goes by is the first here. */
const PRESSING = Object.keys(STATE_WORDS) as QuestionState[];

export function questionState(question: CoordinatorQuestion, ended: boolean): QuestionState {
  const { status } = question;
  if (changeable(question)) return 'decided';
  if (isReturned(question)) return 'returned';
  if (!ended) return isJudging(question) ? 'judging' : status;
  return status === 'open' ? 'left' : status === 'proposed' ? 'unsent' : status;
}

/** A group's state, and how it is said: 「已答，其中 1 题没回答」. */
export function groupState(questions: readonly CoordinatorQuestion[], ended: boolean) {
  const states = questions.map((question) => questionState(question, ended));
  const [state, ...rest] = PRESSING.filter((each) => states.includes(each));
  const others = rest.map((each) => {
    const words = STATE_WORDS[each];
    return `${states.filter((one) => one === each).length} 题${/^[a-z]/.test(words) ? ' ' : ''}${words}`;
  });
  const mixed = state === 'answered' && others.length > 0 ? `，其中 ${others.join('，')}` : '';
  return { state: state!, words: STATE_WORDS[state!] + mixed };
}

export interface BoardGroup {
  askedEntry: number;
  /** By `n`, whatever became of each. */
  questions: CoordinatorQuestion[];
  /** The Question the row writes: the first that waits, as on the bar; the first of all once none does. */
  title: string;
  state: ReturnType<typeof groupState>;
  /** What the row's time counts from: when it was asked, proposed, or over. */
  at: string;
}

export interface QuestionBoard {
  /** Waiting for the user, the one that waited longest first. */
  waiting: BoardGroup[];
  /** The deputy has all that is open of them, the one it was given first in front. */
  judging: BoardGroup[];
  /** Proposed by a Worker and not sent yet, by number. */
  held: BoardGroup[];
  /** The latest `limit` of those that are over, under the day each ended on. */
  days: { label: string; groups: BoardGroup[] }[];
  /** How many are over, those listed among them, and how many are not listed. */
  ended: number;
  more: number;
  total: number;
}

const latest = (questions: readonly CoordinatorQuestion[]) =>
  questions.reduce((at, { statusSince }) => (statusSince > at ? statusSince : at), '');

/** The left column's Questions, a row for each group. Once the Coordinator `ended`, nothing waits. */
export function questionBoard(
  questions: readonly CoordinatorQuestion[],
  { now, limit, ended }: { now: Date; limit: number; ended: boolean },
): QuestionBoard {
  const byEntry = Map.groupBy(
    [...questions].sort((a, b) => a.n - b.n),
    ({ askedEntry }) => askedEntry,
  );
  const groups = [...byEntry].map(([askedEntry, all]): BoardGroup => {
    const state = groupState(all, ended);
    const { question: first, forWorker } = all[0]!;
    const title = state.state === 'open' ? groupWaiting({ questions: all, forWorker }).question : first;
    const at =
      state.state === 'open' || state.state === 'judging'
        ? all.find(state.state === 'open' ? waitsForUser : isJudging)!.statusSince
        : state.state === 'proposed'
          ? all[0]!.createdAt
          : latest(all);
    return { askedEntry, questions: all, title, state, at };
  });
  const of = (state: QuestionState) => groups.filter((group) => group.state.state === state);
  const waiting = of('open');
  const judging = of('judging');
  const held = of('proposed');
  const over = groups.filter(({ state }) => !['open', 'judging', 'proposed'].includes(state.state));
  over.sort((a, b) => b.at.localeCompare(a.at) || b.askedEntry - a.askedEntry);
  const listed = over.slice(0, limit);
  return {
    waiting: waiting.sort((a, b) => a.at.localeCompare(b.at) || a.askedEntry - b.askedEntry),
    judging: judging.sort((a, b) => a.askedEntry - b.askedEntry),
    held: held.sort((a, b) => a.questions[0]!.n - b.questions[0]!.n),
    days: [...Map.groupBy(listed, ({ at }) => dayLabel(new Date(at), now))].map(([label, day]) => ({
      label,
      groups: day,
    })),
    ended: over.length,
    more: over.length - listed.length,
    total: groups.length,
  };
}

type TaskTitle = Pick<CoordinatorTaskVNext, 'n' | 'title'>;

/**
 * Whose a group is and what work it was about. The Coordinator's own names the Worker whose reply it read,
 * when that is known; what is not known is not written.
 */
export function groupLines(questions: readonly CoordinatorQuestion[], tasks: readonly TaskTitle[]) {
  const { forWorker, about } = questions[0]!;
  const title = tasks.find(({ n }) => `T${n}` === about.task)?.title;
  const task = about.task && [about.task, title].filter(Boolean).join(' ');
  return {
    ids: answerRange(questions.map(({ n }) => `Q${n}`)),
    who: asker(forWorker),
    work: [forWorker ? null : about.worker, task].filter(Boolean).join(' · '),
  };
}

/** What became of a Question, in a line. */
function resultWords(question: CoordinatorQuestion, ended: boolean): string {
  const state = questionState(question, ended);
  const { forWorker } = question;
  if (state === 'open' || state === 'judging')
    return [deputyWords(question) ?? STATE_WORDS.open, forWorker && `来自 ${forWorker}`].filter(Boolean).join(' · ');
  if (state === 'proposed') return forWorker ? `${STATE_WORDS.proposed} · ${forWorker} 提的` : STATE_WORDS.proposed;
  if (state === 'cancelled' || state === 'returned')
    return [closedWords(question, ended), cancelWords(question)].filter(Boolean).join(' · ');
  return state === 'unsent' ? STATE_WORDS.unsent : closedWords(question, ended)!;
}

/**
 * When it was asked and when that was over. One a Worker proposed says when it was proposed once it is over:
 * when it was sent is read with the detail only.
 */
function timeWords(question: CoordinatorQuestion, now: Date): string {
  const { status, statusSince, createdAt, proposedEntry } = question;
  const clock = (at: string) => clockOn(at, now);
  if (status === 'open') return `${clock(statusSince)} 问的`;
  const made = `${clock(createdAt)} ${proposedEntry === null ? '问的' : '提出'}`;
  const over = status === 'cancelled' ? '取消' : changeable(question) ? STATE_WORDS.decided : '提交';
  return status === 'proposed' ? made : `${made} · ${clock(statusSince)} ${over}`;
}

/** A Question's number under the mouse. */
export function questionPreview(question: CoordinatorQuestion, now: Date, ended: boolean) {
  const { status, forWorker, recommend } = question;
  const waits = status === 'open' && !ended;
  const over = status !== 'open' && status !== 'proposed';
  const parts = [
    over ? forWorker : null,
    timeWords(question, now),
    waits ? `建议 ${optionWords(question, recommend)}` : null,
  ];
  return {
    title: question.question,
    summary: resultWords(question, ended),
    when: parts.filter(Boolean).join(' · '),
    waits,
  };
}

/** A row of the left column under the mouse: each of its Questions and what became of it. */
export function groupPreview(
  questions: readonly CoordinatorQuestion[],
  { tasks, now, ended }: { tasks: readonly TaskTitle[]; now: Date; ended: boolean },
) {
  const { who, work } = groupLines(questions, tasks);
  const { state } = groupState(questions, ended);
  const line = (question: CoordinatorQuestion) => {
    const each = questionState(question, ended);
    // Whose it is is said once, above.
    if (each === 'open') return deputyWords(question) ?? STATE_WORDS.open;
    return each === 'judging' || each === 'proposed' ? STATE_WORDS[each] : resultWords(question, ended);
  };
  return {
    who,
    work,
    lines: questions.map((question) => ({ n: question.n, question: question.question, words: line(question) })),
    when: timeWords(questions.find((question) => questionState(question, ended) === state)!, now),
  };
}

const CANCELLED_BY: Record<string, string> = { user: '你已取消', system: '程序取消', deputy: 'deputy 退回' };

export interface QuestionStep {
  words: string;
  /** Null while the time is not known. */
  at: string | null;
  why: string | null;
  /** Where in the Thread it can be seen: the card that asked, or the entry with the answer. */
  go: { to: 'card' } | { to: 'answer'; seq: number } | null;
}

/**
 * How the Questions shown, one or a whole group, went. `detail` is read when they are opened: without it the
 * page still knows when those asked directly were, and that the others were sent.
 */
export function questionSteps(
  questions: readonly CoordinatorQuestion[],
  detail: CoordinatorQuestionGroupDetail | undefined,
): QuestionStep[] {
  const { forWorker, proposedEntry, askedEntry, createdAt } = questions[0]!;
  const waiting = questions.find(({ status }) => status === 'open');
  const proposed = proposedEntry !== null;
  const steps: QuestionStep[] = [];
  if (proposed) steps.push({ words: `${forWorker ?? 'Worker'} 提出`, at: createdAt, why: null, go: null });
  const asked = detail?.askedAt ?? (proposed ? (waiting?.statusSince ?? null) : createdAt);
  if (proposedEntry !== askedEntry) {
    const words = proposed ? 'Coordinator 发给你' : forWorker ? `Coordinator 替 ${forWorker} 问你` : 'Coordinator 问你';
    steps.push({ words, at: asked, why: null, go: { to: 'card' } });
  }
  const over: (QuestionStep & { at: string })[] = [];
  // All of those shown need no numbers.
  const which = (some: readonly CoordinatorQuestion[]) =>
    some.length < questions.length ? ` ${answerRange(some.map(({ n }) => `Q${n}`))}` : '';
  const taken = questions.filter(({ status, deputy }) => status === 'answered' && deputy?.state === 'decided');
  if (taken.length > 0) {
    steps.push({
      words: `deputy 替你选了${which(taken)}`,
      // Once the user changed one, when it was taken is not kept.
      at: taken.find(changeable)?.statusSince ?? null,
      why: null,
      go: { to: 'answer', seq: taken[0]!.deputy!.entry! },
    });
  }
  const answered = questions.filter((question) => question.status === 'answered' && !changeable(question));
  const submitted = answered[0] ?? questions.find(({ status }) => status === 'skipped');
  if (submitted) {
    const none = questions.length === 1 ? '你提交时没回答这题' : '你提交时都没回答';
    const only = answered.length > 0 && answered.every(overruled);
    over.push({
      words: submitted.status === 'skipped' ? none : only ? '你改了 deputy 选的' : '你回答了',
      at: submitted.statusSince,
      why: asked && !only ? `等了 ${formatSpan(Date.parse(submitted.statusSince) - Date.parse(asked))}` : null,
      go: detail?.answer ? { to: 'answer', seq: detail.answer.seq } : null,
    });
  }
  const cancelled = questions.filter(({ status }) => status === 'cancelled');
  for (const off of Map.groupBy(cancelled, (q) => q.cancelledBy + '/' + q.statusSince).values()) {
    const by = off[0]!.cancelledBy;
    over.push({
      words: `${CANCELLED_BY[by ?? ''] ?? 'Coordinator 取消'}${which(off)}`,
      at: latest(off),
      why: null,
      go: null,
    });
  }
  return [...steps, ...over.sort((a, b) => a.at.localeCompare(b.at))];
}

/**
 * What goes to the server for one Question: the chosen option, and the words exactly as written unless
 * there is nothing but blanks in them. Null when that leaves nothing to send.
 */
export function answerInput(option: string | undefined, text: string): CoordinatorQuestionAnswerInput | null {
  const input: CoordinatorQuestionAnswerInput = {};
  if (option !== undefined) input.option = option;
  if (!isBlank(text)) input.text = text;
  return option === undefined && input.text === undefined ? null : input;
}

/** The Worker's latest reply the Router had when it asked: the `E:seq` among the links. */
export function replySeq(links: readonly string[]): number | null {
  for (const link of links) {
    const match = /^E:([1-9]\d*)$/.exec(link);
    if (match && Number.isSafeInteger(Number(match[1]))) return Number(match[1]);
  }
  return null;
}
