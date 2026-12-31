import { flagAttention } from './flags.ts';
// What the Router reads of the records the clocks write (kb/plans/coordinator/clocks-and-recovery.md「时钟」
// 「四种系统记录」, 10b): facts only, no advice (what to do is the system prompt's, B5). How long is worked out
// by the coordinator package from the record's time and since, and given here in ms.

import { backgroundText, ownBackgroundLines, spanText, type BackgroundInput } from './background.ts';
export { spanText } from './background.ts';
import type { PageKind } from './acceptance-page.ts';
import { reminderLine, type ReminderTextInput } from './board.ts';
import { shelvedText } from './reviews.ts';

/** reminder_due: the scheduled time and original note of every reminder due in this round. */
export function reminderDueText(reminders: readonly ReminderTextInput[]): string {
  const heading = reminders.length === 1 ? 'Reminder due:' : `${reminders.length} reminders due:`;
  return [heading, ...reminders.map(reminderLine)].join('\n');
}

const taskList = (tasks: string[]) => (tasks.length ? tasks.join(', ') : 'none');

export interface WorkerStalledInput {
  worker: string;
  session: number;
  line: 'silent' | 'turn';
  /** The how-manyth time this stall is told. */
  count: number;
  since: string;
  /** From since to the record's time. */
  lastedMs: number;
  lastOutputAt: string | null;
  activity: string | null;
  usedTokens: number | null;
  tasks: string[];
  backgroundOnly: boolean;
  background?: BackgroundInput;
}

/** worker_stalled: which line, for how long; a turn past its length is said to have run that long, not to have stopped. */
export function workerStalledText(s: WorkerStalledInput): string {
  const lasted = spanText(s.lastedMs);
  const head =
    s.line === 'turn'
      ? s.backgroundOnly
        ? `Worker ${s.worker}: its turn ended ${lasted} ago (${s.since}) and its background tasks are still running.`
        : `Worker ${s.worker}: its current turn has been running for ${lasted} (since ${s.since}).`
      : `Worker ${s.worker} has shown no output for ${lasted} (since ${s.since}).` +
        (s.backgroundOnly ? ' Its turn has ended; only background tasks are running.' : '');
  return [
    head + (s.count > 1 ? ` This is reminder ${s.count}.` : ''),
    `Session ${s.session}. Last output: ${s.lastOutputAt ?? 'none'}. Current step: ${s.activity ?? 'unknown'}. ` +
      `Tokens used: ${s.usedTokens ?? 'unknown'}. Its Tasks: ${taskList(s.tasks)}.` +
      (s.backgroundOnly ? '' : ' Its turn can be interrupted with interrupt_worker.'),
    ...backgroundText(s.background),
  ].join('\n');
}

/**
 * Sent to the Worker itself, not a record: the only words of the clocks that ask for something. Every run of a
 * check is the same but for its count, so the Worker sees that it was asked before.
 */
export function workerWaitCheck(count: number, background: BackgroundInput): string {
  return [
    `Your background tasks have been running for a while (check ${count}):`,
    ...ownBackgroundLines(background),
    'Look at each one now. In your reply, state what it waits for, how long that normally takes and how long it has taken, ' +
      'the evidence that it is still progressing (latest output, log or status, with its time), and when you will look again. ' +
      'If you cannot show progress, find out why and deal with it now instead of waiting.',
  ].join('\n');
}

export interface WorkerWaitCheckInput {
  worker: string;
  session: number;
  /** The how-manyth time in this wait. */
  count: number;
  /** From the start of the task that has run longest to the record's time. */
  lastedMs: number;
  tasks: string[];
  background?: BackgroundInput;
}

/** worker_wait_check: that the Worker was asked, the how-manyth time and about what. */
export function workerWaitCheckText(s: WorkerWaitCheckInput): string {
  return [
    `Worker ${s.worker} was asked to check its background tasks (check ${s.count}); the oldest has been running for ${spanText(s.lastedMs)}.`,
    `Session ${s.session}. Its Tasks: ${taskList(s.tasks)}.`,
    ...backgroundText(s.background),
  ].join('\n');
}

export interface WorkerIdleInput {
  worker: string;
  since: string;
  /** From since to the record's time. */
  lastedMs: number;
  tasks: string[];
}

/** worker_idle: how long it has had nothing to do, and its Tasks. */
export function workerIdleText(s: WorkerIdleInput): string {
  return `Worker ${s.worker} has been idle for ${spanText(s.lastedMs)} (since ${s.since}). Its Tasks: ${taskList(s.tasks)}.`;
}

export function conversationIdleText(s: WorkerIdleInput): string {
  return `Worker ${s.worker} has been waiting while taken over by the user for ${spanText(s.lastedMs)} (since ${s.since}). Its Tasks: ${taskList(s.tasks)}.`;
}

interface PastMute {
  count: number;
  reason: string;
}

function muteText(mute?: PastMute): string {
  if (!mute) return '';
  const times = mute.count === 1 ? 'once' : `${mute.count} times`;
  return ` · muted ${times} · last reason: ${JSON.stringify(mute.reason)}`;
}

const verifyMute = (items: readonly { mute?: PastMute }[]) =>
  items.some((item) => item.mute) ? ['Before muting again, verify that the last reason still applies.'] : [];

export interface TaskCheckInput {
  id: string;
  mute?: PastMute;
  status: string;
  /** From the last thing that happened to it to the record's time. */
  lastedMs: number;
  /** The how-manyth time it is told. */
  count: number;
  /** The active Workers it is assigned to. waiting: for background tasks. */
  workers: { name: string; state: 'idle' | 'error' | 'waiting' }[];
  assigned: boolean;
  /** All done. */
  dependsOn: string[];
}

const OFF_WORK = {
  idle: 'has been idle',
  error: 'has stopped with an error',
  waiting: 'is waiting for background tasks and has not answered the system’s check of them',
};

function taskCheckLine(task: TaskCheckInput): string {
  const why = task.workers.length
    ? task.workers.map(({ name, state }) => `${name} ${OFF_WORK[state]}`)
    : task.assigned
      ? ['no active Worker holds it']
      : [...(task.dependsOn.length ? ['its dependencies are done'] : []), 'not assigned'];
  const before = task.count - 1;
  const raised = before === 0 ? [] : [before === 1 ? 'raised before' : `raised ${before} times before`];
  return (
    `- ${[`${task.id} (${task.status})`, ...why, spanText(task.lastedMs), ...raised].join(' · ')}` + muteText(task.mute)
  );
}

/**
 * task_check: the Tasks nobody has worked on and nothing open explains. The three checks (this, flag_check and
 * file_check) are the only records of the clocks that name a tool (the user's call,
 * kb/plans/2026-12-22-coordinator-self-check.md): the way out for a wait that is as it should be.
 */
export function taskCheckText(tasks: readonly TaskCheckInput[]): string {
  return [
    'Task check: nobody is working on these unfinished Tasks and nothing open blocks them.',
    ...tasks.map(taskCheckLine),
    ...verifyMute(tasks),
    'If a Task is expected to wait, call mute_check with the Task, how long and why.',
  ].join('\n');
}

export interface FlagCheckInput {
  /** The working time a Flag may go without an update. */
  everyMs: number;
  flags: {
    id: string;
    mute?: PastMute;
    attention?: keyof typeof flagAttention;
    openMs: number;
    /** null: never updated. */
    updatedMs: number | null;
    /** The Tasks it names, when all are finished. */
    finished: { id: string; status: string }[];
  }[];
}

/** In whole days from two on: a Flag may be open for weeks. */
const daysText = (ms: number) => (ms < 2 * 86_400_000 ? spanText(ms) : `${Math.floor(ms / 86_400_000)} days`);

function flagCheckLine({ id, mute, attention, openMs, updatedMs, finished }: FlagCheckInput['flags'][number]): string {
  const tasks = finished.map((task) => `${task.id} ${task.status}`).join(', ');
  const facts = [
    ...(attention ? [flagAttention[attention]] : []),
    `open for ${daysText(openMs)}`,
    updatedMs === null ? 'never updated' : `last updated ${daysText(updatedMs)} ago`,
    ...(tasks ? [`every Task it names is finished (${tasks})`] : []),
  ];
  return `- ${[id, ...facts].join(' · ')}` + muteText(mute);
}

/** flag_check: the open Flags nobody has updated in the user's working hours, and those whose Tasks are all finished. */
export function flagCheckText({ everyMs, flags }: FlagCheckInput): string {
  return [
    `Flag check: each of these open Flags has gone ${spanText(everyMs)} of working time without an update, or names only finished Tasks.`,
    ...flags.map(flagCheckLine),
    ...verifyMute(flags),
    'Check can_act_now on each: true if the user could do it right now, urgent or not. Leave a shelved one as it is.',
    'Close a Flag that no longer holds or update its current state. If it is expected to stay as it is, call mute_check with the Flag, how long and why.',
  ].join('\n');
}

export interface FileCheckInput {
  /** The working time a file for the user may go unopened. */
  everyMs: number;
  files: {
    /** A<n>-<version>, the latest. */
    id: string;
    /** null: another file, submitted with what the user is to check. */
    page: { kind: PageKind; needs_user: number; not_done: number; not_checked: number } | null;
    /** The Task it was submitted for. */
    task: { id: string; status: string } | null;
    submittedMs: number;
    /** The earlier version the user dealt with, and how. */
    dealt: { id: string; state: 'lgtm' | 'read' | 'comments' } | null;
  }[];
}

function fileCheckLine({ id, page, task, submittedMs, dealt }: FileCheckInput['files'][number]): string {
  const facts = [
    page ? `${page.kind} page` : 'file with something for the user to check',
    task && `${task.id} (${task.status})`,
    page?.needs_user && `${page.needs_user} ${page.needs_user === 1 ? 'item' : 'items'} for the user to judge`,
    page?.kind === 'acceptance' && !page.needs_user && 'nothing for the user to judge',
    page?.not_done && `${page.not_done} not done`,
    page?.not_checked && `${page.not_checked} not checked`,
    dealt?.state === 'read'
      ? `new version since the user read ${dealt.id}`
      : dealt && `new version since the user’s ${dealt.state === 'lgtm' ? 'LGTM' : 'comments'} on ${dealt.id}`,
    `submitted ${daysText(submittedMs)} ago`,
  ];
  return `- ${[id, ...facts.filter(Boolean)].join(' · ')}`;
}

/** file_check: the files submitted for the user that they have not opened and were not asked to look at. */
export function fileCheckText({ everyMs, files }: FileCheckInput): string {
  return [
    `File check: the user has not opened these files, each submitted for them more than ${spanText(everyMs)} of working time ago, and nobody has asked them to look.`,
    ...files.map(fileCheckLine),
    'Call request_review for each one the user should see. Each file is listed once.',
  ].join('\n');
}

export interface QuotaInput {
  agent: string;
  /** The quota's own name, such as seven_day or codex:10080. */
  quota: string;
  /** The user's line, in percent. */
  below: number;
}

const AGENTS: Record<string, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
const MODEL_QUOTAS: Record<string, string> = {
  seven_day_opus: 'Opus',
  seven_day_sonnet: 'Sonnet',
  seven_day_overage_included: 'Fable',
};

/** Claude's 7-day quota, Claude's 7-day (Opus) quota; one of a name of its own keeps that name. */
function quotaName({ agent, quota }: QuotaInput): string {
  const own = MODEL_QUOTAS[quota] ?? /^seven_day_(.+)$/.exec(quota)?.[1] ?? /^(.+):\d+$/.exec(quota)?.[1];
  const model = own && own !== agent ? ` (${own})` : '';
  return `${AGENTS[agent] ?? agent}’s 7-day${model} quota`;
}

/** quota_alert: which quota, and the user's instructions for it, unchanged and last. */
export function quotaAlertText(
  input: QuotaInput & { left: number; resetsAt: string | null; instructions: string },
): string {
  const { agent, left, below, resetsAt, instructions } = input;
  const subscription = agent === 'claude' ? ' on the subscription' : '';
  const exception = agent === 'codex' ? ', unless it is signed in with the same ChatGPT plan' : '';
  return [
    `Quota alert: ${quotaName(input)} is at ${left}% left, below the user’s line of ${below}%. ` +
      (resetsAt === null ? 'When it resets is not known.' : `It resets at ${resetsAt}.`),
    `It limits only Workers with agent ${agent}${subscription}. The same models run by another agent do not use this quota${exception}. ` +
      `A model the instructions name without an agent is ${agent}’s.`,
    'Carry out the user’s instructions below now, before you open another Worker. They hold until you are told that this ' +
      'alert is over. Before you change a setting, write down in the Status (write_status) what it was and what you ' +
      'change it to, so that you can put it back then. If the instructions stand in the way of a model the user has ' +
      'asked for by name, call ask_user in the same turn instead of waiting for the reset.',
    'The user’s instructions, from quota_alerts in coordinator.yaml:',
    instructions,
  ].join('\n');
}

const PUT_BACK =
  'Put back only what you changed for that, as the Status has it, with a set_preference patch. Do not use reload: it ' +
  'also drops what else was set for this Coordinator. Then update the Status.';

/** quota_recovered: one alert is over; others may still be in force. alert: its entry. */
export function quotaRecoveredText(input: QuotaInput & { alert: string }): string {
  return [
    `Quota alert over: ${quotaName(input)} was reset or is back at ${input.below}% or more. The instructions in ` +
      `${input.alert} no longer hold; those of other quota alerts still do.`,
    PUT_BACK,
  ].join('\n');
}

/** quota_alerts_switched, off while alerts were in force: all of them are over. */
export function quotaAlertsOffText(alerts: readonly (QuotaInput & { alert: string })[]): string {
  const over = alerts.map((alert) => `${alert.alert} (${quotaName(alert)}, below ${alert.below}%)`).join(', ');
  return [
    `The user turned quota alerts off for this Coordinator: its Workers may use the quotas up. The instructions in ${over} no longer hold.`,
    PUT_BACK,
  ].join('\n');
}

export interface QuietInput {
  /** The how-manyth time the Router is woken with nothing moving. */
  count: number;
  /** The Tasks not done. */
  tasks: { id: string; status: string }[];
  /** Every active Worker's state. */
  workers: { name: string; state: string }[];
  /** The files the user shelved, each with its Task; none or not there: nothing is said of them. */
  shelved?: { id: string; task: string | null }[];
  flags?: { id: string; shelved: boolean; tasks: string[] }[];
}

/** quiet: Tasks not done and the ball nowhere; which Tasks, and where the Workers are. */
export function quietText(q: QuietInput): string {
  const workers = q.workers.length ? q.workers.map((w) => `${w.name} (${w.state})`).join(', ') : 'none';
  return [
    'Nothing is moving: no Worker is working or waiting, no Question, file or blocking Flag waits for the user, no reminder is set and nothing is on ' +
      'its way to you, yet some Tasks are not done.' +
      (q.count > 1 ? ` This is reminder ${q.count}; nothing has moved since the last one.` : ''),
    `Not done: ${q.tasks.map((t) => `${t.id} (${t.status})`).join(', ')}.`,
    `Active Workers: ${workers}.`,
    ...(q.flags ?? []).map(
      ({ id, shelved, tasks }) =>
        tasks.join(', ') +
        (tasks.length === 1 ? ' is' : ' are') +
        ' held up by ' +
        id +
        (shelved ? ', which the user shelved.' : ', which the user cannot act on yet.') +
        ' Start only what does not need it, and set can_act_now to true once what they were waiting for has happened.',
    ),
    ...(q.shelved?.length ? [shelvedText(q.shelved)] : []),
  ].join('\n');
}
