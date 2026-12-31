import type { Blocker } from './flags.ts';
import { NO_ANSWER } from '../blocks/answers.ts';
import { roleDescription } from './roles.ts';
import { worktreeToolText } from './worktree.ts';

export const callerRefusal = (reason: 'unknown' | 'ended' | 'mismatch' | 'archived' | 'replaced') =>
  ({
    unknown: 'Unknown or replaced session for this Coordinator. Stop making calls from this session.',
    ended: 'This Coordinator has ended. Stop making calls here.',
    mismatch: 'The MCP address does not match the registered caller. Report the connection mismatch.',
    archived: 'This Worker is archived. End this turn.',
    replaced: 'This session was replaced. End this turn.',
  })[reason];
export const QUESTION_LIMIT = 6;
export const proposedReceipt = (refs: string[]) =>
  refs.join(', ') + '. The Router will receive these when your turn ends. Say what waits for the answers.';
/** Added to the receipt of Questions that name a path on the device; nothing else about them changes. */
export const devicePathReminder = (refs: string[], by: 'router' | 'worker') =>
  `The user cannot open the device paths in ${refs.join(', ')} from the answer panel. ` +
  (by === 'router'
    ? 'Have the Worker submit what the user needs to see there as an Artifact first. Then cancel each one still open and ask it again, giving the versioned Artifact ID (e.g. A3-1) instead of the path.'
    : 'Submit what the user needs to see there as an Artifact in this turn.');

export const unknownOpenWorkerArgs = (keys: string[]) =>
  'Unknown open_worker arguments: ' +
  keys.join(', ') +
  '.' +
  (keys.includes('new_task')
    ? ' Use new_task_title and new_task_content instead of the new_task object. Optional fields are new_task_parent, new_task_depends_on and new_task_quote.'
    : '');

export const workToolsText = {
  propose_questions: `Propose 1 to ${QUESTION_LIMIT} related Questions for the Router to release unchanged. Use multiple calls for more. Write each as a one-line question in the user’s language, with what waits, the trade-offs and your recommendation. For a file the user has to look at or approve, set for_user in submit_artifact instead.`,
  ask_user: `Release 1 to ${QUESTION_LIMIT} proposed Questions from one Worker unchanged by ID, or write 1 to ${QUESTION_LIMIT} new Questions. Use separate calls for more. For new Questions only, write each as one line ending in a question mark. Explain what waits in impact and each trade-off in the option description. Set for_worker to ask the whole group on behalf of one Worker whose reply supplies the details.`,
  cancel_question: 'Cancel a proposed or open Question when later information resolves it. Give the reason.',
  request_review:
    'Ask the user to look at files Workers submitted: a plan or design to approve, screenshots to judge. They open each file and answer on it with LGTM, comments or shelving, or on a result with Read or comments. Name the files that belong together in one call. A later version submitted meanwhile takes the place of the one named, so do not ask again for it. For a choice, or for permission to release, delete, spend or do anything hard to undo, use ask_user.',
  withdraw_review:
    'Take back the request to review these files when the user no longer needs to look, such as after they approved in chat. Give the reason, shown to them. Other files of the same request keep waiting.',
  open_worker:
    'Open a Worker with a permanent name and initial message. For scoped work, create its Task in the same call with new_task_title and new_task_content, or assign an existing one with task. The call returns immediately.',
  message_worker:
    'Send a message to an active Worker. Omit task for follow-ups on the current Task, including decisions, answers and progress checks. An assignment adds the Task ID and title so the Worker can read the Task if needed. A working Worker receives the message during its turn. Refused while the user has taken over this Worker.',
  interrupt_worker:
    'Interrupt the current turn of a working Worker so that it stops what it is doing. Background tasks keep running. To change its direction, call this first, wait for the result, then call message_worker; never call both in the same step. Refused while the user has taken over this Worker.',
  archive_worker:
    'Stop and archive a Worker and return its unfinished Tasks. A doing or submitted Task must keep an active implementer. Refused while the user has taken over this Worker.',
  create_task: 'Create a Task with fixed content and optional parent or dependencies.',
  drop_task:
    'Drop a Task and its unfinished children and dependants. A material scope change requires replacement Tasks. The Router directs affected Workers after the drop.',
  add_task_note:
    'Append one sentence on progress to an assigned Task when a stage finishes, the approach changes or a long wait begins. Skip routine steps. A progress note does not wake the Router.',
  set_task_status:
    'Before a Task is done, pass id and note without status to append a note by itself. Mark delivered work submitted. Mark it done only with an entry explicitly approving this revision from the user or an independent Worker, unless the user guidelines accept the implementer’s own evidence, in which case cite its evidence entry. Use a new Task depending on this one for any work after done.',
  open_flag:
    'Record a finding the user needs to know or an action only the user can take: its impact, whether they can act on it now and whether Tasks wait for it. Name those Tasks in links.',
  update_flag: 'Update an open Flag or close it.',
};

export type QuestionAnswerItem =
  /** was: the option the deputy had taken before the user answered otherwise. */
  (
    | { ref: string; question?: string; option?: string; text?: string; was?: string; skipped?: false }
    | { ref: string; question?: string; skipped: true }
  ) & { needless?: true; preferences?: string[] };

function questionHeading(item: QuestionAnswerItem): string {
  return item.question ? `${item.ref} · ${item.question}` : item.ref;
}

export function questionAnswersSummary(items: readonly QuestionAnswerItem[]): string {
  return items
    .flatMap((item) =>
      item.skipped
        ? [questionHeading(item), NO_ANSWER]
        : [questionHeading(item), item.option, item.text, item.was && changedFrom(item.was)],
    )
    .filter(Boolean)
    .join(' · ');
}

const changedFrom = (option: string) => `(The deputy had taken: ${option})`;

/** Before what the user wrote about a whole group of Questions. */
export const GROUP_NOTE = 'Group note:';

export function questionAnswersText(items: readonly QuestionAnswerItem[], note?: string): string {
  const answers = items
    .map((item) => {
      const hints = [
        ...(item.needless
          ? [
              'The user marked this as a kind of choice you need not bring to them. Settle the next ones like it yourself, the way they chose here, and say in your reply what you settled. With autopilot on, still put them through ask_user: the deputy answers. Releases, spending, deleting, speaking for them and what they reserved for themselves still go to them.',
            ]
          : []),
        ...(item.preferences ?? []).map((text) => 'They also noted for the deputy: ' + text),
      ];
      if (item.skipped) return [questionHeading(item), NO_ANSWER, ...hints].join('\n');
      const option = item.option === undefined ? undefined : `Option: ${item.option}`;
      const was = item.was === undefined ? undefined : changedFrom(item.was);
      return [questionHeading(item), option, item.text, was, ...hints]
        .filter((value) => value !== undefined)
        .join('\n');
    })
    .join('\n\n');
  return note?.trim() ? `${answers}\n\n${GROUP_NOTE}\n${note}` : answers;
}
export const openQuestionReminder = (refs: string[]) =>
  refs.length ? ' Open or proposed Questions: ' + refs.join(', ') + '. Decide whether to cancel them.' : '';
export const taskTurnInstruction = 'In your final reply this turn, explain which Tasks you changed and why.';
export const workParam: Record<string, string> = {
  questions: `1 to ${QUESTION_LIMIT} related Questions in the order the user should answer them.`,
  release: 'Distinct proposed Question IDs from one Worker. Omit questions and for_worker.',
  question: 'One-line question for the user.',
  options: 'At least two options with distinct names and optional descriptions.',
  recommend: 'Name of the recommended option.',
  again: 'For a single new Question that supplies what the deputy found missing, the returned Question ID.',
  from_review: 'Only for a choice left by file_reviewed. Give its exact file version and item ID.',
  for_worker: 'Active Worker asking this whole group of Questions.',
  name: 'Permanent name saying what the Worker does, such as export-planning or cli-pull. Leave out the role.',
  message: "Message for this assignment. Pass on the user's words with quote instead of copying them.",
  quote:
    "Entries to pass on whole, by ID (e.g. E:12): the user's messages and answers, and Worker replies. The system adds each one unchanged after your text, which may then be empty.",
  new_task_title: 'Title of the new Task. Supply it together with new_task_content. Use task for an existing Task.',
  role: roleDescription,
  task: 'Task ID: T followed by a positive integer without leading zeros.',
  messageTask:
    'Omit for follow-ups. Pass the Task ID (e.g. T1) to assign new work, switch back to another Task, reassign after reactivation or request independent verification of that Task.',
  cwd: 'Absolute working directory.',
  worktree: worktreeToolText.worktree,
  new_worktree: worktreeToolText.newWorktree,
  repo: worktreeToolText.repo + ' Only with worktree or new_worktree.',
  agent: 'Agent to run.',
  agentOrPi:
    'Agent to run. pi only when the user says Pi or the configuration gives this Worker a pi/ model. A model the user names without Pi, such as opus, is one of claude, codex or agy, even when you and the other Workers run on Pi.',
  provider:
    'Claude only. Pass subscription or api only when the user explicitly requests that Provider. Omit the field to inherit the role default.',
  model: 'Model to use.',
  modelOrPi: 'Model to use. One of Pi’s is written pi/[provider/]model[:effort].',
  effort: 'Reasoning effort.',
  can_write_tasks: 'Whether this Worker can create and drop Tasks. Omit to use the role setting.',
  title: 'Short title.',
  quotedContent:
    'For settled work, detailed scope, boundaries and completion criteria. For unsettled work, pass on the user’s words with quote and add only facts with their sources and existing limits, with no steps, suspected causes, outline or extra requirements of your own. Fixed after creation.',
  content:
    'For settled work, detailed scope, boundaries and completion criteria. For unsettled work, copy the user’s words unchanged (preserve all characters including ，。？！： and line breaks) and add only facts with their sources and existing limits, with no steps, suspected causes, outline or extra requirements of your own. Fixed after creation.',
  parent: 'Parent Task ID.',
  depends_on: 'Prerequisite Task IDs.',
  reason: 'Reason for this action.',
  id: 'Short ID of the record.',
  status: 'New status.',
  note: 'Progress in at most 200 Unicode code points.',
  approval_entry: 'Approval entry ID: E: followed by a positive integer without leading zeros.',
  impact: 'Impact if this remains unresolved.',
  blocking: 'Whether the Tasks in links cannot go on without it.',
  can_act_now:
    'Whether the user could do it right now, urgent or not. false while it waits for something else, or when it asks nothing of them. Left out, it follows blocking when that is given.',
  checking:
    'true while you or a Worker verify what the user reported as handled. Repeat it on every update until you know. Not for what only the user can see: their report settles it.',
  state: 'Current situation, or the exact steps for a user action.',
  links: 'Related record IDs. Artifact IDs require a version, e.g. A5-1 or A5-2.',
  artifacts: '1 to 10 Artifact versions of different files, e.g. A3-1, in the order the user should read them.',
  withdrawnArtifacts: '1 to 10 Artifact versions whose request to take back, e.g. A3-1.',
  reviewNote:
    'What starts once they give LGTM or have read it, in one line in their language, shown to them as written. Omit it when that is obvious.',
};
export const peerText = {
  description:
    'Send a message to another active Worker of this Coordinator, to coordinate work that touches both of you: shared files, interfaces, commits, test runs. The message is queued for it: a working Worker gets it during its turn, an idle one starts a turn for it. The Router sees every message, also while the user has taken you over, and is not woken by it. Do not assign or change work, report a verdict or acknowledge a message this way; those go to the Router. Do not wait for an answer: if one comes, it arrives as a message from that Worker. When a message is refused, or no Worker has that work yet, tell the Router what must be passed on. Use list to see the Workers.',
  name: 'The Worker to message.',
  message: 'What that Worker needs to know.',
  queued: (name: string) => 'Queued for ' + name + '. Do not resend it or wait for a reply.',
  refused(
    name: string,
    reason: 'self' | 'missing' | 'archived' | 'session' | 'taken' | 'waiting' | 'worker_settling' | 'worker_failing',
  ) {
    if (reason === 'self') return 'You cannot message yourself.';
    if (reason === 'missing') return 'No Worker is named ' + name + '. Use list to see the Workers.';
    const why = {
      archived: name + ' is archived',
      session: name + ' has no session right now',
      taken: 'the user has taken over ' + name,
      waiting: name + ' has earlier input waiting',
      worker_settling: name + '’s session has just changed; try again in a moment',
      worker_failing: name + ' keeps failing and takes no messages',
    };
    return 'Not sent: ' + why[reason] + '. If this must reach ' + name + ', tell the Router and it will pass it on.';
  },
};
export const notifyRouterText = {
  description: (peers: boolean) =>
    'Tell the Router something it must act on now while you keep working: a finding that changes other work, something a Task with no Worker yet depends on, a result that lets other work start. It wakes the Router. It returns no answer; if the Router responds, its message reaches you during your turn. Do not use it for progress (use add_task_note)' +
    (peers ? ' or for what you can send another Worker yourself' : '') +
    '. If you cannot continue without an answer, or have finished, end the turn with your reply.',
  message: 'What the Router must act on now.',
  blank: 'Write a non-blank message.',
  recorded: 'Sent. The Router is woken for it. Keep working; if it responds, its message reaches you during your turn.',
};
export const taskNoteRecorded = 'Progress recorded.';
export const taskNoteReadOption = 'Use all to read the entire Task note history; the default is the latest ten.';
/** Their read-only Workers are only told to be. */
const INSTRUCTIONS_ONLY = { codex: 'Codex', agy: 'Antigravity', pi: 'Pi' };
export const workerOpened = (name: string, instructionsOnly?: keyof typeof INSTRUCTIONS_ONLY, newTask?: string) =>
  (newTask ? `Created ${newTask}. ` : '') +
  'Accepted ' +
  name +
  '. Do not reopen this Worker. A startup failure will be reported separately.' +
  (instructionsOnly
    ? ` ${INSTRUCTIONS_ONLY[instructionsOnly]} follows the read-only request through instructions only. All tools remain available.`
    : '');
export const workerMessaged = (name: string, working: boolean) =>
  'Queued input for ' + name + '.' + (working ? ' It will be delivered during the turn.' : '') + ' Do not resend it.';
export const workerInterrupted = (name: string) =>
  'Interrupt requested for ' +
  name +
  '. Its turn record will say how the turn ended. Send new instructions with message_worker if needed.';
export function workResult(
  action: 'archived' | 'ready' | 'dropped',
  items: string[],
  blockers?: Map<string, Blocker[]>,
) {
  const list =
    items
      .map((id) => {
        const flags = blockers?.get(id);
        return flags?.length
          ? id + ' (held up by ' + flags.map((f) => f.id + (f.shelved ? ', shelved by the user' : '')).join(', ') + ')'
          : id;
      })
      .join(', ') || 'none';
  const except = items.some((id) => blockers?.has(id)) ? ', except what needs an open Flag.' : '.';
  switch (action) {
    case 'archived':
      return 'Unfinished Tasks: ' + list + '.' + (items.length ? ' Arrange the next step for each' + except : '');
    case 'ready':
      return 'Newly ready: ' + list + '.' + (items.length ? ' Arrange work on these Tasks' + except : '');
    case 'dropped':
      return (
        'Dropped Tasks: ' +
        list +
        '. The Router directs Workers still working on these Tasks. A Worker that dropped Tasks reports their IDs and reasons to the Router in its final reply this turn.'
      );
  }
}
export function readToolText(worker: boolean, fullContext: boolean) {
  const entries = !worker || fullContext;
  const what = !worker
    ? 'tasks, decisions, flags, workers, questions, artifacts, worktrees, coordinators, reminders or entries'
    : entries
      ? 'tasks, decisions, flags, workers, questions, artifacts, worktrees, coordinators or entries'
      : 'tasks, decisions, flags, workers, questions, artifacts, worktrees or coordinators';
  const records = 'Task, Decision, Flag, Question, Artifact' + (worker ? '' : ', reminder');
  const id =
    'Use the Worker name or a prefix followed by a positive integer without leading zeros. Prefixes: T for a Task, D for a Decision, F for a Flag, A for an Artifact, Q for a Question' +
    (worker ? '' : ', R for a reminder') +
    (entries ? ' and E: for an entry. Or the ID of a Coordinator of this project.' : '.');
  return {
    what,
    archived: 'Include archived Workers, recycled worktrees or ended Coordinators.',
    id,
    coordinator:
      'Another Coordinator of this project, by its ID: only its entries, Tasks, Decisions, Questions, Flags and Artifacts can be read.',
    list:
      'List ' +
      what +
      ', one per line. Worktrees are those of the whole project, also of its other Coordinators. Coordinators are the others open in this project, each with its goal, Tasks in progress and their Workers, last activity and whether it waits for the user.' +
      (worker ? '' : ' Reminders are pending only, earliest due first.'),
    read:
      'Read a ' +
      records +
      (entries ? ', entry, Worker or Coordinator' : ' or Worker') +
      '. A Question includes its options and any answer. For Artifacts, A5 reads the latest version and A5-2 reads version 2. Both show the latest ID. You get records only; to see the file, read its original path, which gives the file as it is now.' +
      (entries ? ' A Coordinator shows its Status, unfinished Tasks and the Workers at work with their worktrees.' : '') +
      (worker
        ? ''
        : ' Overview and Recap cards are omitted from new session briefs, so when the user refers to one, use id /overview or /recap to read the latest saved card.'),
    status:
      'Read the current Status, Tasks, Decisions, active Workers and open Flags, open and proposed Questions.' +
      (worker ? '' : ' Includes recent entries, pending reminders, role defaults and device choices.'),
  };
}
