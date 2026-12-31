import { describe, expect, it } from '@vibench/test-kit';
import { fc } from './support/property.ts';
import {
  composeBoardList,
  processText,
  quietText,
  spanText,
  fileCheckText,
  flagCheckText,
  taskCheckText,
  workerIdleText,
  workerStalledText,
  workerWaitCheck,
  workerWaitCheckText,
} from '../src/index.ts';

// The clocks' records as the Router reads them (coordinator/clocks.ts, 10b): structure and branches only;
// the wording is guarded by the coordinator package's verbatim snapshots (test/messages/clock-records.txt).

const stalled = {
  worker: 'builder',
  session: 2,
  line: 'silent' as const,
  count: 1,
  since: '2026-12-01T10:00:00.000Z',
  lastedMs: 13 * 60_000,
  lastOutputAt: null,
  activity: null,
  usedTokens: null,
  tasks: [],
  backgroundOnly: false,
};

describe('the clocks’ records', () => {
  it('a span: whole minutes, then hours and minutes', () => {
    expect([0, 59_999, 60_000, 61 * 60_000, 120 * 60_000, 121 * 60_000].map(spanText)).toEqual([
      '0 minutes',
      '0 minutes',
      '1 minute',
      '1 hour 1 minute',
      '2 hours',
      '2 hours 1 minute',
    ]);
  });

  it('a stall: which line and how long; a long turn is said to run, not to have stopped', () => {
    expect(workerStalledText(stalled)).toContain('no output for 13 minutes');
    const turn = workerStalledText({ ...stalled, line: 'turn' });
    expect(turn).toContain('has been running for 13 minutes');
    expect(turn).not.toContain('no output');
    expect(workerStalledText({ ...stalled, line: 'turn', backgroundOnly: true })).toContain(
      'background tasks are still running',
    );
    expect(workerStalledText({ ...stalled, backgroundOnly: true })).toContain('only background tasks');
  });

  it('a stall: what is not known says so; a reminder again says which', () => {
    expect(workerStalledText(stalled)).toMatch(/Last output: none.*step: unknown.*Tokens used: unknown.*Tasks: none/);
    const known = workerStalledText({
      ...stalled,
      lastOutputAt: 'then',
      activity: 'Bash',
      usedTokens: 900,
      tasks: ['T1', 'T3'],
      count: 3,
    });
    expect(known).toMatch(/Last output: then.*step: Bash.*Tokens used: 900.*Tasks: T1, T3/);
    expect(known).toContain('reminder 3');
    expect(workerStalledText(stalled)).not.toContain('reminder');
  });

  it('a wait check: the Worker is asked for evidence of each task, the Router told only that it was asked', () => {
    const task = (n: number, minutes: number) => ({
      description: `task ${n}`,
      startedAt: `s${n}`,
      timedOut: false,
      lastedMs: minutes * 60_000,
    });
    const background = { tasks: [task(1, 50), task(2, 35)] };
    const asked = workerWaitCheck(2, background);
    expect(asked).toMatch(/\(check 2\):\n- task 1 · running for 50 minutes .*\n- task 2 · running for 35 minutes /);
    for (const part of ['how long that normally takes', 'evidence', 'with its time', 'when you will look again', 'find out why'])
      expect(asked).toContain(part);
    const told = workerWaitCheckText({
      worker: 'builder',
      session: 1,
      count: 2,
      lastedMs: 50 * 60_000,
      tasks: ['T3'],
      background,
    });
    expect(told).toMatch(/builder.*check 2.*50 minutes\.\nSession 1\. Its Tasks: T3\.\nBackground tasks: 2\n- task 1/);
    expect(told).not.toContain('evidence');
  });

  it('a process: whole numbers a reader can compare, what is not known left out, a leader that has gone said', () => {
    const process = {
      pid: 7,
      leaderAlive: true,
      members: 1,
      cpuPercent: null,
      rssBytes: 1.6 * 1024 * 1024,
      sampledMs: 1_000,
    };
    expect(processText(process)).toBe('pid 7 · 1 process · memory 2 MB (sampled 1 second ago)');
    expect(processText({ ...process, leaderAlive: false, members: 2, cpuPercent: 99.96, sampledMs: 5 * 60_000 })).toBe(
      'pid 7 has exited · 2 processes left · CPU 100% · memory 2 MB (sampled 5 minutes ago)',
    );
  });

  it('idle: how long and its Tasks', () => {
    expect(workerIdleText({ worker: 'builder', since: 's', lastedMs: 11 * 60_000, tasks: ['T2'] })).toMatch(
      /builder.*idle for 11 minutes.*Tasks: T2/,
    );
  });

  it('a list of Workers says a stall only for a stalled one', () => {
    const row = {
      name: 'a',
      role: null,
      tasks: [],
      cwd: '/w',
      agent: 'claude',
      model: null,
      status: 'active',
      state: { state: 'working' },
    };
    expect(composeBoardList({ kind: 'workers', rows: [row] }).text).not.toContain('stalled');
    const list = composeBoardList({
      kind: 'workers',
      rows: [{ ...row, stalled: { line: 'silent', since: 's' } }],
    }).text;
    expect(list).toContain('stalled: no output since s');
  });

  it('task check: who holds each Task and in what state, or why it was free to be taken; again, how often before', () => {
    const task = { id: 'T1', status: 'doing', lastedMs: 20 * 60_000, count: 1, workers: [], assigned: false, dependsOn: [] };
    const line = (more: Partial<Parameters<typeof taskCheckText>[0][number]>) =>
      taskCheckText([{ ...task, ...more }]).split('\n')[1]!;
    const two = [
      { name: 'a', state: 'idle' as const },
      { name: 'b', state: 'error' as const },
    ];
    expect(line({ assigned: true, workers: two })).toMatch(/^- T1 \(doing\) · a .*idle · b .*error · 20 minutes$/);
    expect(line({ assigned: true, dependsOn: ['T2'] })).toMatch(/no active Worker/);
    expect(line({ dependsOn: ['T2'] })).toMatch(/dependencies are done · not assigned/);
    expect(line({})).not.toContain('dependencies');
    expect([1, 2, 3].map((count) => /raised.*$/.exec(line({ count }))?.[0])).toEqual([
      undefined,
      'raised before',
      'raised 2 times before',
    ]);
    // The way out for a wait that is as it should be, in the record itself.
    expect(taskCheckText([task])).toContain('mute_check');
  });

  it('keeps each previous reason on its own item, even if it contains line breaks or quotes', () => {
    fc.assert(
      fc.property(fc.string(), fc.integer({ min: 2, max: 100 }), (words, count) => {
        const mute = { count, reason: words + '\n- T2 "waiting"' };
        const task = { status: 'todo', lastedMs: 0, count: 1, workers: [], assigned: false, dependsOn: [] };
        const flag = { openMs: 0, updatedMs: null, finished: [] };
        for (const text of [
          taskCheckText([
            { ...task, id: 'T1', mute },
            { ...task, id: 'T2' },
          ]),
          flagCheckText({
            everyMs: 0,
            flags: [
              { ...flag, id: 'F1', mute },
              { ...flag, id: 'F2' },
            ],
          }),
        ]) {
          const lines = text.split('\n');
          expect(lines[1]).toContain(`muted ${count} times · last reason: ${JSON.stringify(mute.reason)}`);
          expect(lines[2]).not.toContain('muted');
        }
      }),
    );
  });

  it('flag check: how long each is open and since its last update, and its Tasks once all are finished', () => {
    const flag = { id: 'F1', openMs: 5 * 3_600_000, updatedMs: null, finished: [] };
    const line = (more: Partial<Parameters<typeof flagCheckText>[0]['flags'][number]>) =>
      flagCheckText({ everyMs: 3 * 3_600_000, flags: [{ ...flag, ...more }] }).split('\n')[1]!;
    expect(line({})).toBe('- F1 · open for 5 hours · never updated');
    expect(line({ updatedMs: 60 * 60_000 })).toBe('- F1 · open for 5 hours · last updated 1 hour ago');
    expect(line({ openMs: 150 * 3_600_000, updatedMs: 47 * 3_600_000 })).toBe('- F1 · open for 6 days · last updated 47 hours ago');
    const finished = [
      { id: 'T1', status: 'done' },
      { id: 'T2', status: 'dropped' },
    ];
    expect(line({ finished })).toMatch(/ · every Task it names is finished \(T1 done, T2 dropped\)$/);
    const text = flagCheckText({ everyMs: 90 * 60_000, flags: [flag] });
    expect(text).toMatch(/^Flag check: .*1 hour 30 minutes of working time/);
    // The way out for a Flag that is as it should be, in the record itself.
    expect(text).toContain('mute_check');
  });

  it('file check: what each file is, its Task, what the page leaves to the user and what they said of it before', () => {
    const page = { kind: 'acceptance' as const, needs_user: 0, not_done: 0, not_checked: 0 };
    const file = { id: 'A7-1', page, task: { id: 'T3', status: 'done' }, submittedMs: 80 * 60_000, dealt: null };
    const line = (more: Partial<Parameters<typeof fileCheckText>[0]['files'][number]>) =>
      fileCheckText({ everyMs: 3_600_000, files: [{ ...file, ...more }] }).split('\n')[1]!;
    expect(line({})).toBe('- A7-1 · acceptance page · T3 (done) · nothing for the user to judge · submitted 1 hour 20 minutes ago');
    expect(line({ page: { ...page, needs_user: 2, not_done: 1, not_checked: 3 } })).toContain(
      ' · 2 items for the user to judge · 1 not done · 3 not checked · ',
    );
    expect(line({ page: { ...page, needs_user: 1 } })).toContain(' · 1 item for the user to judge · ');
    // A plan waits for approval whether or not something in it is the user's to judge.
    expect(line({ page: { ...page, kind: 'plan' } })).toBe('- A7-1 · plan page · T3 (done) · submitted 1 hour 20 minutes ago');
    expect(line({ page: null, task: null })).toBe(
      '- A7-1 · file with something for the user to check · submitted 1 hour 20 minutes ago',
    );
    expect(line({ dealt: { id: 'A7-1', state: 'lgtm' } })).toContain(' · new version since the user’s LGTM on A7-1 · ');
    expect(line({ dealt: { id: 'A7-1', state: 'comments' } })).toContain(' · new version since the user’s comments on A7-1 · ');
    const text = fileCheckText({ everyMs: 90 * 60_000, files: [file] });
    expect(text).toMatch(/^File check: .*1 hour 30 minutes of working time ago/);
    expect(text).toContain('request_review');
  });

  it('quiet: the Tasks not done and the Workers; again, which time', () => {
    const first = quietText({ count: 1, tasks: [{ id: 'T2', status: 'todo' }], workers: [] });
    expect(first).toMatch(/Not done: T2 \(todo\)\.\nActive Workers: none\./);
    expect(first).not.toContain('reminder 1');
    const again = quietText({ count: 3, tasks: [{ id: 'T2', status: 'todo' }], workers: [{ name: 'a', state: 'idle' }] });
    expect(again).toContain('reminder 3');
    expect(again).toContain('Active Workers: a (idle).');
  });
});
