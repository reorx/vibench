import type { Outgoing } from './coordinator-outbox.ts';
import {
  askedOf,
  type AsideEntry,
  brokenTurnWords,
  excerpt,
  heldWords,
  isAside,
  isCancelled,
  type ThreadEntry,
} from './coordinator-thread.ts';
import { isBtw, type WorkerView } from './coordinator-view.ts';
import { systemWait, workerRetry } from './coordinator-work.ts';
import { retryWords } from './retrying.ts';

// A question asked on the side (kb/plans/2026-12-30-btw/index.md): `/btw` in the Router's input, or its button. A
// Worker of its own answers it. Until then the question is a line over the input; answered, one card of the Thread
// holds both (coordinator-thread.ts `aside`). The question itself has no row there.

/**
 * What a `/btw` asks, as written after the command; null for other words. The Server's rule
 * (packages/coordinator components/btw.ts btwQuestion), held to it by coordinator-btw.test.ts.
 */
export function btwQuestion(text: string): string | null {
  return /^\/btw(?:\s|$)/i.test(text) ? text.slice(4).trimStart() : null;
}

/** `/btw` with nothing after it: not sent, files or not. */
export const emptyBtw = (text: string): boolean => btwQuestion(text) === '';

export const EMPTY_BTW = '请在 /btw 后写上要问的问题。';

/** The words of a question without the command. One asked again in the Worker's session has none. */
export const questionWords = (text: string): string => btwQuestion(text) ?? text;

export type BtwQuestion = ThreadEntry & { kind: 'user.message' };

export const isQuestion = (entry: ThreadEntry): entry is BtwQuestion =>
  entry.kind === 'user.message' && entry.content.btw === true;

/** The Worker that answered, or did not. */
export const asideWorker = (entry: AsideEntry): string =>
  entry.kind === 'system.event' ? entry.content.worker : entry.from;

const FAILED: Record<(AsideEntry & { kind: 'system.event' })['content']['reason'], string> = {
  start_failed: 'Worker 没能启动',
  dead: 'Worker 中途停了',
  ended: 'Worker 在答完之前归档了',
};

/** Why there is no answer; null when there is one. */
export function unanswered(entry: AsideEntry): string | null {
  if (entry.kind === 'system.event') {
    const { reason, error } = entry.content;
    return [FAILED[reason], error].filter(Boolean).join('：');
  }
  return entry.content.outcome === 'interrupted'
    ? '你打断了它'
    : brokenTurnWords(entry.content.outcome, entry.content.error);
}

/** One line of what was asked, for the line that waits and for a card folded. */
export const questionLine = (text: string, files: readonly { name: string }[] = []): string =>
  excerpt(questionWords(text)) || files.map(({ name }) => name).join('、');

/**
 * The questions not answered yet, the first asked first. `endFrom`: where what is read up to the Thread's end
 * begins; undefined while that end is not read. Of a question before it the answer may be in a stretch not read:
 * it waits only while it is the last its Worker was asked and that is at work.
 */
export function btwWaiting(
  entries: readonly ThreadEntry[],
  workers: readonly Pick<WorkerView, 'name' | 'role' | 'status' | 'state'>[],
  endFrom: number | undefined,
): BtwQuestion[] {
  const settled = new Set(entries.filter(isAside).flatMap(askedOf));
  const open = entries.filter(
    (entry): entry is BtwQuestion => isQuestion(entry) && !settled.has(entry.seq) && !isCancelled(entry),
  );
  const busy = (name: string | null) => {
    const state = workers.find((worker) => worker.name === name && isBtw(worker))?.state?.state;
    return state === 'working' || state === 'waiting_system';
  };
  return open
    .filter(
      ({ seq, to }) =>
        (endFrom !== undefined && seq >= endFrom) ||
        (busy(to) && !entries.some((later) => isQuestion(later) && later.to === to && later.seq > seq)),
    )
    .sort((a, b) => a.seq - b.seq);
}

/** 「24 秒」, 「1 分 5 秒」, 「1 小时 2 分」: how long it has been, counted along. */
export function countedSpan(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/** How a question that waits is getting on. `going`: it is being answered now. */
export function waitingWords(
  question: ThreadEntry,
  worker: WorkerView | undefined,
  now: number,
): { text: string; going: boolean } {
  const held = heldWords(question);
  if (held) return { text: held.text, going: false };
  const waits = worker && systemWait(worker.state);
  if (waits) return { text: waits, going: false };
  const retrying = worker && workerRetry(worker);
  if (retrying) return { text: retryWords(retrying, worker.agent).short, going: true };
  return { text: `正在回答 ${countedSpan(now - Date.parse(question.at))}`, going: true };
}

/** Whether words on their way from the Router's input are a question: they stand over the input, not in the Thread. */
export const asksAside = ({ text }: Pick<Outgoing, 'text'>): boolean => btwQuestion(text) !== null;

/**
 * What the window holds once a question is asked again: its words after what was being written there, which is
 * nobody's to throw away. The same words are not put in twice.
 */
export function askedAgain(written: string, question: string): string {
  if (written.trim() === '') return question;
  return written.includes(question) ? written : `${written.trimEnd()}\n${question}`;
}
