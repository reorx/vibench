// The user's words to a Worker and the talk in its session (kb/plans/coordinator/coordinator-interactions.md
// 「直通」「在会话里直接谈」), as the Router reads them: facts only, what to do is the system prompt's.

/** Why the system cancelled the unresolved Questions for a Worker: kept on each as its reason (D248). */
export const QUESTIONS_CANCELLED_REASON = 'The user began talking with the Worker directly in its session.';

export function userCancelledQuestionsText(c: { questions: string[]; reason?: string }) {
  return (
    `The user cancelled ${c.questions.join(', ')}. Stop waiting for these answers. This authorizes no option and cancels no Task.` +
    (c.reason ? '\nReason from the user:\n' + c.reason : '')
  );
}

/** questions_cancelled: the Worker the user began talking with, and the Questions cancelled for it. */
export function questionsCancelledText(c: { worker: string; questions: readonly string[] }): string {
  return `The user began talking with Worker ${c.worker} directly in its session. These Questions for it were cancelled: ${c.questions.join(', ')}.`;
}

/** A Worker the user is talking with directly, as a list of Workers and the read of one say it. */
export const DIRECT_TALK_TEXT = 'taken over by the user';

/** A turn that handled the user's words in the Worker's session as well as other input: those words are not given. */
export const USER_TALKED_TEXT =
  'The user also talked with this Worker directly in its session during this turn. Those words are not shown here.';

export function workerArchivedText(worker: string, refs: readonly string[]): string {
  const followUp = refs.length ? ` Check the remaining tasks and unresolved questions: ${refs.join(', ')}.` : '';
  return `The user archived Worker ${worker}.${followUp}`;
}

export function workerReactivatedText(c: { worker: string }): string {
  return `The user reactivated Worker ${c.worker}.`;
}

/** handed_back: the user asked the Worker to summarize their direct conversation for the Router. */
export function handedBackText(c: { worker: string; event?: 'taken_over' | 'handed_back'; summary?: false }): string {
  if (c.event === 'taken_over') return `The user took over ${c.worker}.`;
  if (c.summary === false) return `The user handed ${c.worker} back without a summary.`;
  return `The user handed ${c.worker} back to the Router.`;
}

/** interrupt_requested: the user asked to interrupt the Worker's turn; how it ended is the turn's own record. */
export function interruptRequestedText(c: { worker: string }): string {
  return `The user requested an interrupt for Worker ${c.worker}. Its turn record says how the turn ended.`;
}

/** A turn of the Router the user stopped (router_interrupted), each list as the ids of its entries (E:129). */
export interface RouterInterruptedInput {
  /** What the user had said to the Router in it, with that of the turns stopped just before it. */
  words: string[];
  /** The calls that took effect: the call's entry, its tool and what it returned; no tool: only the entry is known here. */
  calls: { id: string; tool?: string; returned?: string[] }[];
  /** The other entries it had to handle. */
  left: string[];
  /** It went to an in-project session: what that ran is not among the calls. */
  ranCommands?: boolean;
}

/** router_interrupted: one text whether new words were waiting or not, for the Router may read either way. */
export function routerInterruptedText({ words, calls, left, ranCommands }: RouterInterruptedInput): string {
  const said = words.join(', ');
  const took = calls.map(
    ({ id, tool, returned }) => id + (tool ? ` ${tool}` : '') + (returned?.length ? ` → ${returned.join(', ')}` : ''),
  );
  return [
    'The user stopped your turn before it finished.',
    said
      ? `Go by what they say next: later words add to or replace what they asked in ${said}. If they have said nothing since, do not go on with ${said}.`
      : 'Go by what they say next, if anything.',
    took.length ? `These calls took effect: ${took.join('; ')}. If later words make one wrong, correct it.` : '',
    ranCommands ? 'Commands may already have run in that turn. Check the current state before you act on it.' : '',
    left.length ? `Still to handle from that turn: ${left.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
