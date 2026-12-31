import { describe, expect, it } from '@vibench/test-kit';
import { workerWaitCheck } from '@vibench/prompts';
import { entryText } from '../src/composer/batch.ts';
import { backgroundInput } from '../src/composer/clocks.ts';
import type { EntryRow } from '../src/schema.ts';
import type { ClockRecordContent, TaskCheckContent, WorkerStalledContent, WorkerWaitCheckContent } from '../src/types.ts';

// The records the clocks write as the Router reads them in a batch (kb/plans/coordinator/clocks-and-recovery.md
// 「四种系统记录」), verbatim: fixed records through entryText. Recorded with
// `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test test/clock-records.test.ts`; read the diff before committing.

const AT = '2026-12-01T11:13:00.000Z';

function record(content: ClockRecordContent | import('../src/types.ts').QuotaSwitch, at = AT): EntryRow {
  return {
    coordinatorId: 'crd_1',
    seq: 9,
    at,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'act',
    links: [],
    content: { ...content },
    inBatch: null,
    byBatch: null,
    byAttempt: null,
    inputSession: null,
    inputId: null,
    sessionId: null,
    turn: null,
    rejected: false,
    source: null,
    held: null,
    heldDetail: null,
    filesCheckedAt: null,
    sendId: null,
  };
}

/** Of a page, by result. */
const counts = {
  ...{ done: 0, not_done: 0, not_checked: 0, needs_user: 0 },
  ...{ planned: 0, unsure: 0, left_out: 0 },
};

const stalled: WorkerStalledContent = {
  event: 'worker_stalled',
  worker: 'builder',
  session: 2,
  line: 'silent',
  count: 1,
  since: '2026-12-01T11:00:00.000Z',
  lastOutputAt: '2026-12-01T11:00:00.000Z',
  activity: 'Bash: pnpm test',
  usedTokens: 48_200,
  tasks: ['T2', 'T5'],
  backgroundOnly: false,
};

const waitCheck: WorkerWaitCheckContent = {
  event: 'worker_wait_check',
  worker: 'builder',
  session: 2,
  count: 1,
  oldestSince: '2026-12-01T10:52:00.000Z',
  tasks: ['T2'],
  backgroundTaskDetails: [
    { description: 'Wait for the unit tests on macOS 15', startedAt: '2026-12-01T10:52:00.000Z', timedOut: false },
  ],
};

const OUTPUT = '/private/tmp/claude-501/-w/3f0c/tasks/';
/** As the device tells of them since protocol 50: one has printed, one has not, one's file is not there. */
const withOutput: WorkerWaitCheckContent = {
  ...waitCheck,
  backgroundTaskDetails: [
    {
      ...waitCheck.backgroundTaskDetails[0]!,
      taskType: 'local_bash',
      command: './wait-for-run.sh 51013061676',
      outputPath: `${OUTPUT}b1.output`,
      outputBytes: 0,
    },
    {
      description: 'Watch the deploy',
      startedAt: '2026-12-01T11:00:00.000Z',
      timedOut: true,
      taskType: 'local_bash',
      command: 'tail -f deploy.log',
      outputPath: `${OUTPUT}b2.output`,
      outputBytes: 2_048,
      outputAt: '2026-12-01T11:10:30.000Z',
    },
    { description: 'Serve', startedAt: '2026-12-01T11:00:00.000Z', timedOut: false, taskType: 'local_bash' },
    { description: 'Read the logs', startedAt: '2026-12-01T11:00:00.000Z', timedOut: false, taskType: 'local_agent' },
  ],
};

const checked = (task: Pick<TaskCheckContent['tasks'][number], 'id' | 'status'> & Partial<TaskCheckContent['tasks'][number]>) => ({
  since: '2026-12-01T10:53:00.000Z',
  count: 1,
  workers: [],
  assigned: false,
  dependsOn: [],
  ...task,
});

const RECORDS: [string, EntryRow][] = [
  [
    'reminder_due, one reminder',
    record({
      event: 'reminder_due',
      reminders: [{ id: 'R1', dueAt: AT, text: 'Check CI' }],
    }),
  ],
  [
    'reminder_due, several reminders',
    record({
      event: 'reminder_due',
      reminders: [
        { id: 'R3', dueAt: '2026-12-01T11:11:00.000Z', text: 'Check the deploy' },
        { id: 'R2', dueAt: '2026-12-01T11:12:00.000Z', text: 'Read the report' },
      ],
    }),
  ],
  ['worker_stalled, no output', record(stalled)],
  [
    'worker_stalled, no output, its turn over, told the third time, nothing known',
    record({
      ...stalled,
      count: 3,
      backgroundOnly: true,
      lastOutputAt: null,
      activity: null,
      usedTokens: null,
      tasks: [],
    }),
  ],
  ['worker_stalled, a long turn', record({ ...stalled, line: 'turn', since: '2026-12-01T10:00:00.000Z' })],
  [
    'worker_stalled, background tasks long after the turn',
    record({ ...stalled, line: 'turn', since: '2026-12-01T10:00:00.000Z', backgroundOnly: true, count: 2 }),
  ],
  ['worker_wait_check, the first time', record(waitCheck)],
  ['worker_wait_check, with what the tasks run and print', record(withOutput)],
  [
    'worker_wait_check, again, what they do kept private',
    record({
      ...waitCheck,
      count: 3,
      tasks: [],
      backgroundTaskDetails: [
        { description: null, startedAt: '2026-12-01T10:52:00.000Z', timedOut: true },
        {
          description: null,
          startedAt: '2026-12-01T11:00:00.000Z',
          timedOut: false,
          taskType: 'local_bash',
          outputBytes: 0,
        },
      ],
    }),
  ],
  [
    'worker_idle',
    record({ event: 'worker_idle', worker: 'reviewer', since: '2026-12-01T10:58:30.000Z', tasks: ['T3'] }),
  ],
  [
    'conversation_idle',
    record({ event: 'conversation_idle', worker: 'notes', since: '2026-12-01T10:30:00.000Z', tasks: [] }),
  ],
  [
    'task_check, idle, submitted with its Worker archived, never assigned',
    record({
      event: 'task_check',
      tasks: [
        checked({ id: 'T201', status: 'doing', workers: [{ name: 'builder', state: 'idle' }], assigned: true }),
        checked({ id: 'T238', status: 'submitted', count: 2, since: '2026-12-01T10:33:00.000Z', assigned: true }),
        checked({ id: 'T29', status: 'todo', dependsOn: ['T20', 'T21'] }),
        checked({ id: 'T30', status: 'todo', count: 4, since: '2026-12-01T08:53:00.000Z' }),
      ],
    }),
  ],
  [
    'task_check, a Worker stopped by an error, one that did not answer the wait check',
    record({
      event: 'task_check',
      tasks: [
        checked({
          id: 'T4',
          status: 'doing',
          assigned: true,
          workers: [
            { name: 'builder', state: 'error' },
            { name: 'reviewer', state: 'waiting' },
          ],
        }),
      ],
    }),
  ],
  [
    'flag_check, never updated and all its Tasks finished, updated, updated just now with its Task dropped',
    record({
      event: 'flag_check',
      everyMs: 3 * 60 * 60_000,
      flags: [
        {
          id: 'F15',
          openedAt: '2026-12-01T06:13:00.000Z',
          updatedAt: '2026-12-01T06:13:00.000Z',
          stale: true,
          finished: [
            { id: 'T209', status: 'done' },
            { id: 'T210', status: 'dropped' },
          ],
        },
        { id: 'F6', openedAt: '2026-11-25T11:13:00.000Z', updatedAt: '2026-11-26T11:13:00.000Z', stale: true, finished: [] },
        {
          id: 'F20',
          openedAt: '2026-12-01T10:13:00.000Z',
          updatedAt: '2026-12-01T11:12:00.000Z',
          stale: false,
          finished: [{ id: 'T3', status: 'dropped' }],
        },
      ],
    }),
  ],
  [
    'file_check, a page with nothing to judge, one with everything, a plan page, a new version of each kind, a file',
    record({
      event: 'file_check',
      everyMs: 60 * 60_000,
      files: [
        {
          id: 'A124-1',
          page: { kind: 'acceptance', ...counts, done: 4, not_checked: 1 },
          task: { id: 'T171', status: 'done' },
          submittedAt: '2026-12-01T09:53:00.000Z',
          dealt: null,
        },
        {
          id: 'A9-2',
          page: { kind: 'acceptance', ...counts, done: 1, needs_user: 2, not_done: 1 },
          task: { id: 'T12', status: 'done' },
          submittedAt: '2026-11-29T09:13:00.000Z',
          dealt: null,
        },
        {
          id: 'A70-1',
          page: { kind: 'plan', ...counts, planned: 3, unsure: 1 },
          task: { id: 'T40', status: 'doing' },
          submittedAt: '2026-12-01T06:13:00.000Z',
          dealt: null,
        },
        {
          id: 'A79-3',
          page: { kind: 'acceptance', ...counts, done: 2 },
          task: { id: 'T88', status: 'done' },
          submittedAt: '2026-12-01T07:13:00.000Z',
          dealt: { id: 'A79-2', state: 'lgtm' },
        },
        {
          id: 'A80-4',
          page: { kind: 'plan', ...counts, planned: 2, needs_user: 1 },
          task: null,
          submittedAt: '2026-12-01T07:13:00.000Z',
          dealt: { id: 'A80-2', state: 'comments' },
        },
        { id: 'A81-1', page: null, task: { id: 'T3', status: 'doing' }, submittedAt: '2026-12-01T10:12:00.000Z', dealt: null },
      ],
    }),
  ],
  [
    'quota_alert, the quota of all models',
    record({
      event: 'quota_alert',
      agent: 'claude',
      window: 'seven_day',
      left: 4,
      below: 5,
      resetsAt: '2026-12-04T01:00:00.000Z',
      instructions: 'Open no new Worker on Opus or Fable. Sonnet is fine.\nTake both out of the list of every role.\n',
    }),
  ],
  [
    'quota_alert, Antigravity',
    record({
      event: 'quota_alert',
      agent: 'agy',
      window: 'gemini-weekly',
      left: 3,
      below: 5,
      resetsAt: null,
      instructions: 'Pause Gemini.',
    }),
  ],
  [
    'quota_alert, used up, one of its own, no reset known',
    record({
      event: 'quota_alert',
      agent: 'codex',
      window: 'gpt-6-spark:10080',
      left: 0,
      below: 20,
      resetsAt: null,
      instructions: '  Use Claude.  ',
    }),
  ],
  [
    'quota_recovered, one model’s',
    record({
      event: 'quota_recovered',
      agent: 'claude',
      window: 'seven_day_overage_included',
      below: 5,
      alertSeq: 12,
    }),
  ],
  [
    'session_switched after a usage limit',
    record({
      event: 'session_switched',
      reason: 'usage_limit',
      who: 'router',
      from: 1,
      to: 2,
      fromModel: { agent: 'claude', model: 'claude-sonnet-5-6', effort: 'high' },
      toModel: { agent: 'codex', model: 'gpt-6.3-astra', effort: 'medium' },
    }),
  ],
  [
    'quota_alerts_switched, off with two in force',
    record({
      event: 'quota_alerts_switched',
      on: false,
      by: 'usr_1',
      inForce: [
        { agent: 'claude', window: 'seven_day', below: 20, alertSeq: 12 },
        { agent: 'agy', window: 'gemini-weekly', below: 5, alertSeq: 31 },
      ],
    }),
  ],
  [
    'quiet, the first time',
    record({
      event: 'quiet',
      count: 1,
      tasks: [
        { id: 'T1', status: 'submitted' },
        { id: 'T2', status: 'todo' },
      ],
      workers: [],
    }),
  ],
  [
    'quiet, again, Workers left idle',
    record({
      event: 'quiet',
      count: 2,
      tasks: [{ id: 'T2', status: 'doing' }],
      workers: [
        { name: 'builder', state: 'idle' },
        { name: 'reviewer', state: 'error' },
      ],
    }),
  ],
];

describe('the clocks’ records as the Router reads them', () => {
  it('verbatim', async () => {
    const text = RECORDS.map(([name, entry]) => `### ${name}\n${entryText(entry)}`).join('\n\n');
    await expect(`${text}\n`).toMatchFileSnapshot('./messages/clock-records.txt');
  });

  it('the wait check as the Worker itself reads it, verbatim', async () => {
    const text = workerWaitCheck(2, backgroundInput(withOutput.backgroundTaskDetails, AT)!);
    await expect(`${text}\n`).toMatchFileSnapshot('./messages/worker-wait-check.txt');
  });
});
