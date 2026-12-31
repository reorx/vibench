import { backgroundLines, type BackgroundInput } from './background.ts';
import { taskApprovalWarning, workerSummary, type WorkerSummary } from './board.ts';
import { workerRoleInstructions } from './roles.ts';
import { USAGE_LIMIT_CONTINUE_PROMPT, CONTINUE_PROMPT } from '../blocks/resume.ts';
import { heading } from '../render.ts';
import { modelText } from './model-text.ts';
import { consecutiveFailures } from './refusals.ts';
import { USER_TALKED_TEXT } from './direct.ts';
import { submittedReviewLines } from './reviews.ts';
import { WORKTREE_TOOLS, worktreeAppend } from './worktree.ts';
import { pageGuides, pageLines, submitsPlanPages, type PageMark, type PageRecord } from './acceptance-page.ts';

/** When the user hands a direct conversation back to the Router (D247). */
export const WORKER_HANDBACK =
  "The user is handing you back to the Router. Write a standalone summary for the Router covering only what it did not see during the takeover: what you and the user discussed, what was concluded, which decisions were the user's, what is still open, and what should happen next.";

/** How a Worker's turn record starts the line of its usage-limit wait; the Router's prompt names both. */
export const MANUAL_WAIT = 'Needs attention';
export const TIMED_WAIT = 'Waiting until';
export const workerRecovery = {
  resume: {
    text: CONTINUE_PROMPT,
    textWithLost: 'Continue. {count} background tasks were lost. Check their work and restart any still needed.',
    origin: 'auto_resume',
  },
  continue: { text: USAGE_LIMIT_CONTINUE_PROMPT, origin: 'usage_limit_auto' },
};
interface Identity {
  name: string;
  role: string | null;
  roleDescription?: string | null;
  roleInstructions?: string | null;
  fullContext?: boolean;
  canWriteTasks: boolean;
  readOnly?: boolean;
  independentCheck?: boolean;
  notifyRouter?: boolean;
  workerMessages?: boolean;
  cliEnv?: boolean;
  /** An advisor's directory for longer answers (D300). */
  planDir?: string;
  /** It has the tools of the worktrees: the project is a git repository. */
  worktrees?: boolean;
  /** The one its session runs in. */
  worktree?: Omit<Parameters<typeof worktreeAppend>[0], 'readOnly'>;
}

/** Compact facts for a human reading the Thread, independent of the Router's input budget. */
export function workerTurnFacts(c: Record<string, unknown>) {
  const usage = c.contextUsage as { usedTokens?: number } | undefined;
  const git = c.git as { branch?: string; head?: string; dirty?: number } | undefined;
  const submitted = c.artifacts as { id: string }[] | undefined;
  const facts = [
    c.outcome,
    c.sessionNumber != null && 'session ' + c.sessionNumber,
    c.turn != null && 'turn ' + c.turn,
    usage?.usedTokens != null && 'context ' + Math.round(usage.usedTokens / 1000) + 'K',
    git &&
      'git ' +
        [git.branch, git.head?.slice(0, 8), git.dirty ? git.dirty + ' uncommitted' : ''].filter(Boolean).join(' '),
    submitted?.length && 'submitted ' + submitted.map((a) => a.id).join(', '),
    ...['assigned', 'tasks', 'backgroundTasks', 'background', 'inferred', 'limit', 'error'].flatMap((key) => {
      const value = c[key];
      return value && (!Array.isArray(value) || value.length) ? [key + ' ' + JSON.stringify(value)] : [];
    }),
  ].filter(Boolean);
  return facts.length ? '(' + facts.join(' · ') + ')' : '';
}
interface Task {
  n: number;
  title: string;
  content: string;
}
const identity = (w: Identity) => ['Name: ' + w.name, ...workerRoleInstructions(w)];
const taskBlock = (t: Task) => 'Task T' + t.n + ': ' + t.title + '\n' + t.content;
export const workerAppend = (w: Identity) =>
  [
    ...identity(w),
    'A Router oversees this Coordinator’s work. The final reply of each turn goes to the Router right away; it does not see what you write mid-turn. When you need a decision, an authorization or something arranged, end the turn and say what you need and what work remains.',
    ...(w.notifyRouter
      ? [
          'When the Router must act on something now and you can keep working, tell it with notify_router instead of waiting for your final reply.',
        ]
      : []),
    w.workerMessages !== false
      ? 'To coordinate with another Worker, message it yourself with message_worker. When the message is refused, or the Worker it is for is not open yet, tell the Router what must be passed on. To answer a Worker’s message, use message_worker too: your final reply goes to the Router, not to that Worker.'
      : 'To tell another Worker something, tell the Router; it passes it on.',
    'The user can also talk to you here and may take you over. While taken over, your replies to the user are not sent to the Router.' +
      (w.workerMessages !== false
        ? w.notifyRouter
          ? ' What you send with message_worker or notify_router always is.'
          : ' What you send with message_worker always is.'
        : w.notifyRouter
          ? ' What you send with notify_router always is.'
          : ''),
    'Work within your assigned Tasks and the messages sent to you. If you lose context, use read to reread your assigned Tasks. Consult Status, Decisions and Flags as needed. For user answers, list questions and read the relevant Question by ID. Limit each commit to the paths you changed for your assignment.',
    ...(w.worktree ? [worktreeAppend({ ...w.worktree, readOnly: w.readOnly })] : []),
    ...(w.worktrees ? [WORKTREE_TOOLS] : []),
    'For work reports run "$VIBENCH_DEVICE_HOME/bin/vibench" work-report export --out <directory>. For publication use only the exported files, without adding titles. Add --with-internal-titles only when the user explicitly requests an unredacted report. Share that version only if the user explicitly asks to share it.',
    ...(w.cliEnv
      ? [
          "If a command says it is not logged in or not configured, look for its variable in $VIBENCH_TERMINAL_ONLY: names set in the user's terminal but not in this session. If it is there, run that one command as `\"$SHELL\" -lic '<command>'` before you ask the user to log in.",
        ]
      : []),
    'On an assigned Task, use add_task_note to record where things stand when you finish a stage, change direction or are about to wait a long time for a result. Skip routine steps. For progress alone, the note is enough.',
    'Before you wait for something in the background, work out how long it normally takes, then make the wait print progress and end with a report shortly after that time, not at an outer limit. When you end a turn while it runs, state what you are waiting for, how long it normally takes and has taken so far, its latest progress with the time, and when to look again. Never use &, nohup or setsid to start something whose result you need: nothing will wake you, and Vibench cannot see it.',
    'Include the Artifact version in replies and tool arguments (A3-1, A3-2). Only read may omit it to get the latest version. When the user says A3, use the latest version at the time of their message. Do not repeat the bare ID in replies. ' +
      (submitsPlanPages(w)
        ? 'Submit every design you write, and every spec as its plan page, even a draft not yet up for review;'
        : 'Submit every plan or design you write, even a draft not yet up for review;') +
      ' a path alone is not enough. Submit any other file, such as a report, only when the user needs to open it. If a page or document already shows the result, do not also submit screenshots of it.' +
      // An independent check has its own rule for screenshots (roles.ts).
      (!w.independentCheck
        ? ' When the user must judge screenshots before the work is finished, such as for looks or wording, submit one Markdown file showing them, with a line on what to check in each.'
        : '') +
      ` When work waits for the user to look at a file, such as a ${submitsPlanPages(w) ? '' : 'plan or '}design to approve, say what to check in for_user; do not propose a Question for it.` +
      ' Leave other screenshots in the working directory and give their paths in your reply.',
    ...pageGuides(w),
    "Answer the Router’s request once. When asked a question, answer only what the Router asked. Omit acknowledgments and thanks. End each turn with a self-contained reply in the user's language. State what you did, the result and who needs to do what next. Report any changes outside the Task’s boundaries. When the user needs to choose, use propose_questions for the choices before you reply. In the reply, say what work waits for the answers. For an action only the user can take, state what they need to do and why.",
  ].join('\n\n');
export const workerMessage = (message: string, t?: Task) =>
  t
    ? message +
      '\n\nTask T' +
      t.n +
      ': ' +
      t.title.replace(/[\r\n]+/g, ' ') +
      ". Use read to get the Task content if you don't know it."
    : message;
/** Who the Worker is and the other active Workers: how its first input begins, and its brief (D282). */
export function workerIntro(w: Identity, others: WorkerSummary[]): string[] {
  return [...identity(w), ...(others.length ? ['Other active Workers:\n' + others.map(workerSummary).join('\n')] : [])];
}
export const workerPeerMessage = (from: string, message: string) =>
  'Message from Worker ' + from + '. To answer, use message_worker; your final reply goes to the Router.\n' + message;
export const workerNotificationText = (text: string, act = false, brief = false) =>
  (act
    ? 'Sent mid-turn; the Worker kept working.' + (brief ? '' : ' If it needs a response, send it with message_worker.')
    : 'Sent mid-turn while the Worker was still working.') +
  '\n' +
  text;
export function workerFirst(w: Identity, others: WorkerSummary[], message: string, task?: Task) {
  return [
    ...workerIntro(w, others),
    ...(task ? [taskBlock(task)] : []),
    'Router message:\n' + message,
    'Use read_status, list and read' + (w.canWriteTasks ? ', create_task and drop_task' : '') + ' when needed.',
  ].join('\n\n');
}
const line = (name: string, value: unknown) =>
  value === undefined ? [] : [name + ': ' + (typeof value === 'string' ? value : JSON.stringify(value))];
interface TurnTask {
  n: number;
  status: string;
  staleApproval?: number;
}
/** The Artifacts the Worker submitted this turn, one line each: ID, title, where the file was. */
/** The message_worker calls refused while a record was on its way (worker_settling), named on it. */
function settlingRefusedLines(refs: unknown): string[] {
  return Array.isArray(refs) && refs.length
    ? [`Not sent: ${refs.join(', ')} (refused while this record was on its way). Decide now whether to send again.`]
    : [];
}
function artifactLines(artifacts: unknown): string[] {
  const list = Array.isArray(artifacts)
    ? (artifacts as (Parameters<typeof submittedReviewLines>[0] & {
        id: string;
        title: string;
        path: string;
        files?: number;
        kind?: 'plan' | 'result';
        page?: PageRecord;
        marks?: PageMark[];
      })[])
    : [];
  return list.length
    ? [
        'Artifacts:',
        ...list.flatMap((a) => [
          a.id +
            (a.kind ? ' [' + a.kind + ']' : '') +
            (a.files ? ' (+' + a.files + (a.files === 1 ? ' file)' : ' files)') : '') +
            ' ' +
            a.title +
            ': ' +
            a.path,
          // The page's own lines say what it has for the user to judge.
          ...submittedReviewLines(a.page ? { ...a, forUser: null } : a),
          ...(a.page ? pageLines(a.page, a.marks).map((text) => '  ' + text) : []),
        ]),
      ]
    : [];
}
export function workerTurnText(
  reply: string,
  c: Record<string, unknown> & {
    assigned?: TurnTask[];
    background?: BackgroundInput;
    proposals?: { n: number; question: string; options: { name: string }[]; recommend: string; status: string }[];
  },
  links: string[] = [],
  unsubmitted: { path: string; artifact: string | null }[] = [],
  brief = false,
) {
  const plan = c.limit as { manual?: boolean; manualReason?: string; resetsAt?: string; continueAt?: string } | null;
  const reasons: Record<string, string> = {
    reset_unknown: 'The reset time is unknown.',
    beyond_horizon: 'The reset is more than 24 hours away.',
    rearm_cap: 'The Worker has hit the limit at least four times in a row.',
  };
  return [
    reply,
    ...(!brief || c.outcome !== 'completed' ? line('Outcome', c.outcome) : []),
    ...(brief
      ? []
      : [
          ...line('Session', c.sessionNumber),
          ...line('Turn', c.turn),
          ...line('Assigned Tasks', c.assigned?.map((t) => `T${t.n} ${t.status}`).join(', ') || (c.assigned && 'none')),
          ...(c.assigned ?? []).flatMap(({ n, staleApproval }) =>
            staleApproval === undefined ? [] : [taskApprovalWarning(n, staleApproval)],
          ),
          ...line('Task changes', c.tasks),
          ...artifactLines(c.artifacts),
          ...(c.proposals?.length
            ? [
                'Questions proposed this turn',
                ...c.proposals.map(
                  (q) =>
                    `Q${q.n} (${q.status}) ${q.question} · ${q.options.map((o) => o.name).join(' / ')} · Recommended ${q.recommend}`,
                ),
              ]
            : []),
        ]),
    ...(unsubmitted.length
      ? [
          'Documents without an Artifact: ' +
            unsubmitted
              .map(({ path, artifact }) =>
                artifact === null ? path : path + ' (' + artifact + ' is an earlier version)',
              )
              .join(', '),
          ...(brief
            ? []
            : [
                'The system found these in the reply; this turn wrote or changed them. If one is a spec or design, or the user needs to open it, have the Worker submit it.',
              ]),
        ]
      : []),
    ...(brief
      ? []
      : [
          ...line('Context usage', c.contextUsage),
          ...line('Directory', c.cwd),
          ...line('Git', c.git),
          ...(c.git ? ['Git describes this directory. Other Workers can change its HEAD.'] : []),
          ...line('Background tasks', c.backgroundTasks),
          ...(c.background ? backgroundLines(c.background) : []),
          ...(c.backgroundTasks ? ['After background tasks finish, the Worker continues on its own.'] : []),
          ...(!c.unattributed && links.length ? line('In reply to', links) : []),
          ...(!c.unattributed ? line('Inferred', c.inferred) : []),
          ...(c.userTalked ? [USER_TALKED_TEXT] : []),
        ]),
    ...(c.error ? line('Error', c.error) : []),
    ...(brief ? [] : settlingRefusedLines(c.settlingRefused)),
    ...(plan
      ? [
          plan.manual
            ? MANUAL_WAIT + '. ' + (reasons[plan.manualReason ?? ''] ?? '')
            : TIMED_WAIT + ' ' + plan.continueAt + '.',
          ...(plan.resetsAt ? line('Quota reset', plan.resetsAt) : []),
        ]
      : []),
  ].join('\n');
}
export function workerEventText(c: Record<string, unknown>, links: string[]) {
  const error = c.error ? ' ' + JSON.stringify(c.error) : '';
  const cappedStreak = typeof c.failStreak === 'number' ? c.failStreak : null;
  const capped = cappedStreak !== null;
  let text: string;
  switch (c.event) {
    case 'start_failed':
      text = 'Startup failed.' + (capped ? '' : ' ' + NEXT_MESSAGE_SWITCHES) + error;
      break;
    case 'ended': {
      const inHistory: string[] = Array.isArray(c.inHistory) ? c.inHistory : [];
      const unconfirmed = c.resendHanded ? (c.handed as string[]).filter((ref) => !inHistory.includes(ref)) : [];
      text =
        (capped
          ? 'The process exited with an error.'
          : c.returnsOnMessage
            ? 'The process exited with an error. Send a message to bring it back.'
            : 'The process stopped.') +
        error +
        (Array.isArray(c.failed) && c.failed.length ? ' Undelivered: ' + c.failed.join(', ') + '.' : '') +
        (inHistory.length
          ? ' Already in the conversation history: ' +
            inHistory.join(', ') +
            (capped ? '.' : '. Send a new message to continue that work.')
          : '') +
        (unconfirmed.length
          ? (capped ? ' History unconfirmed: ' : ' The recovered process will probably not see ') +
            unconfirmed.join(', ') +
            (capped ? '.' : '. Send those instructions again if still needed.')
          : '');
      break;
    }
    case 'recovery_failed':
      text =
        'Recovery failed (' +
        c.reason +
        ').' +
        (capped ? '' : ' ' + (c.retryable ? 'Send another message to bring it back.' : NEXT_MESSAGE_SWITCHES)) +
        error;
      break;
    case 'recovered':
      text = 'The Worker recovered. Background tasks lost: ' + c.lostTasks + '.';
      break;
    case 'waiting':
      text = 'Waiting since ' + c.since + ': ' + c.wait + '.';
      break;
    case 'resumed':
      text = 'The wait ended: ' + c.wait + '.';
      break;
    case 'input_failed':
    case 'input_unknown':
      text =
        (c.automatic
          ? 'The automatic instruction to continue'
          : c.from
            ? 'The message from ' + c.from
            : 'The instruction') +
        (c.event === 'input_failed' ? ' was not delivered.' : ' may not have been delivered.') +
        (c.automatic ? ' The Worker may not be working.' : '') +
        error;
      break;
    default:
      return JSON.stringify(c);
  }
  if (cappedStreak !== null)
    text += ` This Worker has ${consecutiveFailures(cappedStreak)} and will not be brought back automatically.`;
  return [text, ...settlingRefusedLines(c.settlingRefused), ...line('Related', links)].join('\n');
}

// A Worker's session that is dead is switched for a new one at the next message (kb/plans/coordinator/
// clocks-and-recovery.md「换 session」): what the Router is told instead of "unusable".
const NEXT_MESSAGE_SWITCHES = 'Your next message to this Worker starts a new session for it, with a brief of its work.';

/** A session switched for a new one (the content of session_switched). */
export interface SessionSwitched {
  /** router, or the Worker's name. */
  who: string;
  reason: 'dead' | 'moved' | 'requested' | 'tokens' | 'cache_expired' | 'interrupted' | 'usage_limit';
  from: number;
  to: number;
  error?: unknown;
  /** The calls refused while the old session's record was on its way ('E:seq'). */
  settlingRefused?: string[];
}

const switchedWhy = {
  dead: 'its session could not come back',
  moved: 'the project directory was moved',
  requested: 'the user asked for a new session',
  tokens: 'its context grew large',
  cache_expired: 'its prompt cache expired',
  interrupted: 'the turn the user stopped did not end properly',
  usage_limit: 'the previous model reached its usage limit and another model took over the same request',
} as const;

/** The switch as the Thread tells it; only one for a dead session goes to the Router. */
export function sessionSwitchedText(c: SessionSwitched, links: string[] = []): string {
  const who = c.who === 'router' ? 'The Router' : `Worker ${c.who}`;
  const text =
    `${who} moved from session ${c.from} to session ${c.to}: ${switchedWhy[c.reason]}. ` +
    'The new session began with a brief of the work; the old context is gone.' +
    (c.error ? ' ' + JSON.stringify(c.error) : '');
  return [text, ...settlingRefusedLines(c.settlingRefused), ...(links.length ? line('Related', links) : [])].join('\n');
}

/**
 * The user's request for a new Router session that waits for the next batch (switch_requested), as the
 * Agents' tools read it; never sent to the Router on its own.
 */
export function switchRequestedText(model?: { agent: string; model: string; effort: string | null }): string {
  if (model) return 'The user chose ' + modelText(model) + ' for the new Router session.';
  return 'The user asked for a new session of the Router; it switches when the next batch is sent.';
}

/** What a new Worker session begins with when nothing was waiting to be sent: the brief, then this. */
export const WORKER_SWITCH_CONTINUE = 'Continue your work from where it stopped.';

/**
 * A new Worker session's first input: the brief, then the messages still for it, oldest first, each as it
 * was sent (what its old session did not get, then what is sent now); none: the brief and to continue.
 */
export function workerSwitchInput(brief: string, messages: readonly string[]): string {
  if (!messages.length) return `${brief}\n\n${WORKER_SWITCH_CONTINUE}`;
  return [brief, heading('Messages for you not handled yet, oldest first'), messages.join('\n\n---\n\n')].join('\n\n');
}
