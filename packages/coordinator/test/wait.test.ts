import { describe, expect, it } from '@vibench/test-kit';
import { claude, codex } from '@vibench/sessions/testing';
import type { WorkerStalledContent, WorkerWaitCheckContent } from '../src/types.ts';
import { waitCheckOf } from '../src/workers/stall.ts';
import { changeFacts } from './support/facts.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { DEVICE, seam, type WorldOptions } from './support/world.ts';

// The wait check (kb/plans/2026-12-22-background-wait-check.md, acceptance criteria 1 to 8): a Worker whose
// turn is over is asked to look at its background tasks by the age of the oldest, not by its own activity.
// The Thread records it without waking the Router, which reads it with the Worker's reply.
// One Router, the scripted: that the harness does the same is both.test.ts.

const MIN = 60_000;
const FAR = 100_000 * MIN;
const T0 = '2026-12-01T10:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * MIN).toISOString();
const LIMITS = { waitCheckMs: 20 * MIN, waitRepeatMs: 30 * MIN, backoffCapMs: 24 * 60 * MIN };

describe('waitCheckOf', () => {
  const none = { waitCheckedAt: null, waitCount: 0 };
  const due = (since: number, asked: Parameters<typeof waitCheckOf>[1], now: number, cacheTtlMinutes?: number) =>
    waitCheckOf({ since: at(since), cacheTtlMinutes }, asked, LIMITS, at(now));

  it('is first due once the oldest task has run for waitCheckMs, then waitRepeatMs after each check', () => {
    expect(due(0, none, 19.99)).toBeNull();
    expect(due(0, none, 20)).toBe(1);
    const first = { waitCheckedAt: at(20), waitCount: 1 };
    expect(due(0, first, 49.99)).toBeNull();
    expect(due(0, first, 50)).toBe(2);
    expect(due(0, { waitCheckedAt: at(50), waitCount: 2 }, 80)).toBe(3);
  });

  it('counts the next one from when the last was sent, however late that was', () => {
    const late = { waitCheckedAt: at(95), waitCount: 1 };
    expect(due(0, late, 124.99)).toBeNull();
    expect(due(0, late, 125)).toBe(2);
  });

  it('goes on for a task that ran at the last check, and starts again for one begun after it', () => {
    const asked = { waitCheckedAt: at(50), waitCount: 2 };
    expect(due(49, asked, 79.99)).toBeNull();
    expect(due(49, asked, 80)).toBe(3);
    expect(due(50, asked, 69.99)).toBeNull();
    expect(due(50, asked, 70)).toBe(1);
  });

  it('doubles for a cache that would run out between two checks, up to backoffCapMs', () => {
    for (const minutes of [5, 30]) {
      expect(due(0, none, 20, minutes)).toBe(1);
      expect(due(0, { waitCheckedAt: at(20), waitCount: 1 }, 59.99, minutes)).toBeNull();
      expect(due(0, { waitCheckedAt: at(20), waitCount: 1 }, 60, minutes)).toBe(2);
      expect(due(0, { waitCheckedAt: at(60), waitCount: 2 }, 139.99, minutes)).toBeNull();
      expect(due(0, { waitCheckedAt: at(60), waitCount: 2 }, 140, minutes)).toBe(3);
    }
    expect(due(0, { waitCheckedAt: at(0.5), waitCount: 30 }, 24 * 60 + 0.5, 5)).toBe(31);
    expect(due(0, { waitCheckedAt: at(20), waitCount: 1 }, 50, 60)).toBe(2);
  });
});

const name = 'builder';
type Task = [id: string, startedAt: number];

const listed = (tasks: Task[]) => ({
  name: 'session.message' as const,
  payload: {
    message: {
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: tasks.map(([id, started]) => ({
        task_id: id,
        description: 'Wait for ' + id,
        start_time: Date.parse(at(started)),
      })),
    },
  },
});

/** A Worker in its first turn since T0; the Router opened it and is done. Only the stalls and the checks are near. */
async function working(options: WorldOptions = {}, agent: 'claude' | 'codex' = 'claude') {
  const scripted = new ScriptedRouter();
  const w = await seam(
    { clockEveryMs: 0, idleRemindMs: FAR, conversationIdleMs: FAR, quietMs: FAR, questionRemindMs: FAR, ...options },
    scripted,
  );
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  /** The Router reads what it was sent and does nothing. */
  const answer = async () => {
    while (w.attempts(id).some((attempt) => attempt.endedAt === null)) {
      scripted.play();
      await w.settle();
    }
  };
  const open = { name, message: 'Build it.', ...(agent === 'codex' ? { agent } : {}) };
  expect(w.call(id, 'open_worker', open)).toMatchObject({ ok: true });
  await answer();
  const worker = () => w.coordinators.worker(id, name)!;
  const sessionId = worker().sessions[0]!.sessionId;
  if (agent === 'codex') {
    w.device.emitAll(sessionId, [codex.started(), codex.turnStarted()]);
    await w.settle();
  } else await w.started(id, { sessionId });
  const inputs = () => w.inputs(id, sessionId);
  const take = async (input = inputs().at(-1)!.inputId) => {
    // The turn begins with claude's first words, not with the input it took.
    w.device.emitAll(sessionId, [...claude.taken(input), claude.text('Looking.')]);
    await w.settle();
  };
  const list = async (...tasks: Task[]) => {
    w.device.emit(sessionId, listed(tasks));
    await w.settle();
  };
  const end = async (reply = 'Waiting.', input = inputs().at(-1)!.inputId) => {
    w.device.emit(sessionId, claude.result({ inputs: [input], reply }));
    await w.settle();
  };
  if (agent === 'claude') await take();
  const events = <T>(event: string) =>
    w
      .thread(id)
      .filter((entry) => entry.content.event === event)
      .map((entry) => ({ ...entry, content: entry.content as unknown as T }));
  const checks = () => events<WorkerWaitCheckContent>('worker_wait_check');
  /** To that many minutes after T0, a minute at a time; the Router answers what it gets. */
  const until = async (minutes: number) => {
    while (w.clock.at < Date.parse(at(minutes))) {
      await w.tick(Math.min(MIN, Date.parse(at(minutes)) - w.clock.at));
      await answer();
    }
  };
  return {
    w,
    id,
    sessionId,
    worker,
    answer,
    inputs,
    take,
    list,
    end,
    until,
    checks,
    /** When each check was sent, in minutes after T0, and its count. */
    asked: () => checks().map((entry) => [(Date.parse(entry.at) - Date.parse(T0)) / MIN, entry.content.count]),
    stalls: () => events<WorkerStalledContent>('worker_stalled'),
    /** The Worker takes the last check and replies to it in a turn of no length. */
    async reply(text = 'Still going.') {
      await take();
      await end(text);
    },
  };
}

/** The same with its turn over at once, waiting for the tasks. */
async function waiting(tasks: Task[] = [['ci', 0]], options: WorldOptions = {}) {
  const t = await working(options);
  await t.list(...tasks);
  await t.end();
  await t.answer();
  return t;
}

describe('the wait check', () => {
  it('asks the Worker at 20 minutes, records it, and leaves the Router alone until the reply', async () => {
    const t = await waiting();
    await t.until(19);
    expect(t.inputs()).toHaveLength(1);
    expect(t.checks()).toEqual([]);
    const attempts = t.w.attempts(t.id).length;

    await t.w.tick(MIN);
    const check = t.inputs().at(-1)!;
    expect(t.inputs()).toHaveLength(2);
    expect(check.text).toContain('(check 1)');
    expect(check.text).toContain(`- Wait for ci · running for 20 minutes (since ${T0})`);
    expect(t.w.sessions.input(t.sessionId, check.inputId)?.origin).toBe('coordinator_wait_check');
    const [record] = t.checks();
    expect(record).toMatchObject({
      from: 'system',
      expects: 'info',
      links: [name],
      content: {
        event: 'worker_wait_check',
        worker: name,
        session: 1,
        count: 1,
        oldestSince: T0,
        tasks: [],
        backgroundTaskDetails: [{ description: 'Wait for ci', startedAt: T0, timedOut: false }],
      },
    });
    await t.w.tick(MIN);
    expect(t.w.attempts(t.id)).toHaveLength(attempts);

    await t.reply('Normally 5 minutes, 21 so far.');
    const sent = t.w.attempts(t.id);
    expect(sent).toHaveLength(attempts + 1);
    expect(sent.at(-1)!.text).toContain('check 1');
    expect(sent.at(-1)!.text).toContain('Normally 5 minutes, 21 so far.');
    const reply = t.w.thread(t.id).findLast((entry) => entry.kind === 'worker.turn_end')!;
    expect(reply.links).toContain(`E:${record!.seq}`);
  });

  it('asks again every 30 minutes and says which time it is', async () => {
    const t = await waiting();
    await t.until(20);
    await t.reply();
    await t.until(50);
    expect(t.inputs().at(-1)!.text).toContain('(check 2)');
    expect(t.inputs().at(-1)!.text).toContain('running for 50 minutes');
    await t.reply();
    await t.until(80);
    expect(t.asked()).toEqual([
      [20, 1],
      [50, 2],
      [80, 3],
    ]);
  });

  it('doubles the span for a session whose cache lasts 5 minutes', async () => {
    const t = await waiting();
    t.w.client
      .prepare("UPDATE as_sessions SET context_usage = json_set(coalesce(context_usage, '{}'), '$.cacheTtlMinutes', 5)")
      .run();
    await t.until(145);
    expect(t.asked()).toEqual([
      [20, 1],
      [60, 2],
      [140, 3],
    ]);
  });

  it("keeps the time and the count through the Worker's own turns", async () => {
    const t = await waiting();
    for (const minute of [12, 25, 41]) {
      await t.until(minute);
      expect(t.w.call(t.id, 'message_worker', { name, message: 'How is it going?' }).ok).toBe(true);
      await t.w.settle();
      await t.reply('Fine.');
    }
    await t.until(50);
    expect(t.asked()).toEqual([
      [20, 1],
      [50, 2],
    ]);
  });

  it('goes on with the time and the count when the oldest ends and the next one ran at the last check', async () => {
    const t = await waiting([
      ['ci', 0],
      ['deploy', 15],
    ]);
    await t.until(21);
    await t.reply();
    await t.list(['deploy', 15]);
    await t.until(50);
    expect(t.asked()).toEqual([
      [20, 1],
      [50, 2],
    ]);
    expect(t.inputs().at(-1)!.text).toContain('Wait for deploy · running for 35 minutes');
    expect(t.inputs().at(-1)!.text).not.toContain('Wait for ci');
  });

  it('starts again from the oldest left when that began after the last check', async () => {
    const t = await waiting();
    await t.until(20);
    await t.reply();
    await t.until(30);
    await t.list(['ci', 0], ['deploy', 30]);
    await t.list(['deploy', 30]);
    await t.until(80);
    expect(t.asked()).toEqual([
      [20, 1],
      [50, 1],
      [80, 2],
    ]);
  });

  it('waits for a turn to end, then asks once and counts from then', async () => {
    const t = await waiting();
    await t.until(15);
    t.w.call(t.id, 'message_worker', { name, message: 'Look at this.' });
    await t.w.settle();
    await t.take();
    await t.until(75);
    expect(t.checks()).toEqual([]);
    await t.end('Looked.');
    await t.until(76);
    await t.reply();
    await t.until(106);
    expect(t.asked()).toEqual([
      [76, 1],
      [106, 2],
    ]);
  });

  it('leaves a Worker the user has taken over alone until it is handed back', async () => {
    const t = await waiting();
    await t.until(10);
    t.w.coordinators.takeOver(t.id, name);
    await t.until(40);
    expect(t.checks()).toEqual([]);
    t.w.coordinators.handBack(t.id, name, false);
    await t.until(41);
    expect(t.asked()).toEqual([[41, 1]]);
  });

  it.each(['offline', 'halted'] as const)('does not ask over a device that cannot be reached (%s)', async (how) => {
    const t = await waiting();
    await t.until(10);
    if (how === 'halted') t.w.device.halted = true;
    else t.w.device.disconnect();
    await t.until(40);
    expect(t.checks()).toEqual([]);
    if (how === 'halted') t.w.device.halted = false;
    else t.w.device.connect(t.w.sessions);
    await t.w.settle();
    await t.until(41);
    expect(t.asked()).toEqual([[41, 1]]);
  });

  it('waits for a usage limit to pass', async () => {
    const t = await working();
    await t.list(['ci', 0]);
    t.w.device.emit(t.sessionId, claude.rateLimit(new Date(at(60))));
    t.w.device.emit(t.sessionId, claude.result({ inputs: [t.inputs()[0]!.inputId], end: 'usage_limit' }));
    await t.w.settle();
    await t.answer();
    expect(t.worker().state).toMatchObject({ state: 'waiting_system', reason: { kind: 'usage_limit' } });
    await t.until(59);
    expect(t.checks()).toEqual([]);
    await t.until(65);
    expect(t.checks()).toHaveLength(1);
  });

  it('tells the Router of no stall while only background tasks run, and still of one in a turn', async () => {
    const t = await waiting();
    await t.until(125);
    expect(t.stalls()).toEqual([]);
    expect(t.checks()).toHaveLength(4);
    await t.take();
    await t.until(138);
    expect(t.stalls().map((entry) => entry.content)).toMatchObject([{ line: 'silent', backgroundOnly: false }]);
  });

  it('would have asked once at 17:31 on 2026-12-22, where the Router was told of three stalls', async () => {
    // T0 is 16:56. The script the Worker waited with began at 17:11; its own turns kept clearing the stall.
    const clock = (time: string) => (Number(time.slice(0, 2)) - 16) * 60 + Number(time.slice(3)) - 56;
    const t = await waiting();
    const turn = async (time: string, reply: string, tasks: Task[]) => {
      await t.until(clock(time));
      t.w.call(t.id, 'message_worker', { name, message: 'Go on.' });
      await t.w.settle();
      await t.take();
      await t.list(...tasks);
      await t.end(reply);
    };
    const script: Task[] = [['the macOS 15 unit tests', clock('17:11')]];
    await turn('17:11', 'Waiting with a new script.', script);
    await turn('17:30', 'It has run for about 35 minutes; the limit is 60.', script);
    await t.until(clock('17:31'));
    await t.reply('Normally 5 minutes. It hangs after file 106.');
    await t.until(clock('17:56'));
    expect(t.stalls()).toEqual([]);
    expect(t.asked()).toEqual([[clock('17:31'), 1]]);
  });

  it('leaves a Codex Worker as it was: told of a stall in its turn, never asked', async () => {
    const t = await working({}, 'codex');
    await t.until(70);
    expect(t.stalls().map((entry) => entry.content.line)).toContain('silent');
    expect(t.stalls().map((entry) => entry.content.line)).toContain('turn');
    expect(t.checks()).toEqual([]);
  });

  it('shows the wait as past its line from the time of the first check, counted from the oldest task', async () => {
    const t = await waiting([['ci', 0]], { waitCheckMs: 5 * MIN });
    await t.until(4);
    expect(t.worker().stalled).toBeNull();
    await t.until(5);
    expect(t.worker().stalled).toEqual({ line: 'turn', since: T0 });
  });

  it('keeps a description that may tell of a private file out of the record, not out of the question', async () => {
    const files = new FakeFiles();
    const t = await waiting([['ci', 0]], { files, deviceFiles: new FakeDeviceFiles() });
    const file = files.keep(t.id, 'private-name.md', 'private');
    t.w.coordinators.takeOver(t.id, name);
    t.w.coordinators.say(t.id, 'Read it.', { to: name, via: 'session', takenOver: true, attachments: [file] });
    await t.w.settle();
    await t.reply('Read.');
    t.w.coordinators.handBack(t.id, name, false);
    await t.until(20);
    expect(t.checks()[0]!.content.backgroundTaskDetails).toMatchObject([{ description: null, startedAt: T0 }]);
    expect(t.inputs().at(-1)!.text).toContain('Wait for ci');
  });

  it('does not carry a check over to a new session: its tasks went with the old one', async () => {
    const t = await waiting();
    await t.until(20);
    const check = t.inputs().at(-1)!;
    changeFacts(t.w.host.sessions!, () => ({
      dead: true,
      status: 'ended',
      working: false,
      recovering: false,
      recoveryFailed: {
        at: t.w.clock.now().toISOString(),
        reason: 'start_failed',
        retryable: false,
        error: { code: 'device_store_lost', message: 'the device has no record of the session' },
        inputs: [check.inputId],
      },
    }));
    expect(t.w.call(t.id, 'message_worker', { name, message: 'Next: the cart.' })).toMatchObject({ ok: true });
    await t.w.settle();
    const sessions = t.worker().sessions;
    expect(sessions).toHaveLength(2);
    const first = t.w.runner.of('start', sessions[1]!.sessionId);
    expect(first).toHaveLength(1);
    await t.w.started(t.id, { sessionId: sessions[1]!.sessionId });
    const text = t.w.inputs(t.id, sessions[1]!.sessionId)[0]!.text;
    expect(text).toContain('Next: the cart.');
    expect(text).not.toContain('(check 1)');
    expect(text).not.toContain('was asked to check its background tasks');
  });
});

/** Three commands in the background as claude tells of them, begun at T0: one prints, one does not, one's file is gone. */
async function commands(options: WorldOptions = {}) {
  const t = await working(options);
  const names = ['printing', 'silent', 'lost'];
  const path = (task: string) => `/tmp/tasks/${task}.output`;
  const message = (body: Record<string, unknown>) => ({ name: 'session.message' as const, payload: { message: body } });
  t.w.device.emitAll(t.sessionId, [
    ...names.map((task) => claude.toolCall('tu_' + task, 'Bash', { command: `./${task}.sh --all\necho more` })),
    message({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [
        ...names.map((task) => ({ task_id: task, task_type: 'local_bash', description: 'Run ' + task, start_time: Date.parse(T0) })),
        { task_id: 'helper', task_type: 'local_agent', description: 'Read the logs', start_time: Date.parse(T0) },
      ],
    }),
    ...names.map((task) =>
      claude.toolResult(
        'tu_' + task,
        `Command running in background with ID: ${task}. Output is being written to: ${path(task)}. You will be notified`,
      ),
    ),
  ]);
  t.w.runner.putFile(DEVICE, path('printing'), 'line', at(16.5));
  t.w.runner.putFile(DEVICE, path('silent'), '', T0);
  await t.end();
  await t.answer();
  const read = (args: Record<string, string>) => {
    const answer = t.w.call(t.id, 'what' in args ? 'list' : 'read', args);
    expect(answer.ok).toBe(true);
    return (answer as { text: string }).text;
  };
  return { ...t, read: () => read({ id: name }), list: () => read({ what: 'workers' }) };
}

const PROCESS = {
  pid: 12345,
  leaderAlive: true,
  members: 5,
  cpuPercent: 0.27,
  rssBytes: 512 * 1024 * 1024,
  at: at(19.8),
};

describe('what there is to look into a wait with (criterion 9)', () => {
  it('a Worker read, alone and in the list: each command, how far its output has got, the process', async () => {
    const seen: string[] = [];
    const t = await commands({
      waitCheckMs: FAR,
      sessionProcess: (sessionId) => {
        seen.push(sessionId);
        return PROCESS;
      },
    });
    await t.until(20);
    const lines = [
      'Background tasks: 4',
      `- Run printing · running for 20 minutes (since ${T0})`,
      '  Command: ./printing.sh --all',
      '  Output: last 3 minutes ago · /tmp/tasks/printing.output',
      `- Run silent · running for 20 minutes (since ${T0})`,
      '  Command: ./silent.sh --all',
      '  Output: none since start · /tmp/tasks/silent.output',
      `- Run lost · running for 20 minutes (since ${T0})`,
      '  Command: ./lost.sh --all',
      '  Output: unknown · /tmp/tasks/lost.output',
      `- Read the logs · running for 20 minutes (since ${T0})`,
      'Process: pid 12345 · 5 processes · CPU 0.3% · memory 512 MB (sampled 12 seconds ago)',
    ].join('\n');
    expect(t.read()).toContain(lines);
    expect(t.list()).toContain(lines);
    expect(new Set(seen)).toEqual(new Set([t.sessionId]));
  });

  it('no sample, or no host that has one: no line of a process', async () => {
    const none = await commands({ waitCheckMs: FAR, sessionProcess: () => null });
    expect(none.read()).not.toContain('Process:');
    expect(none.list()).not.toContain('Process:');
    expect((await commands({ waitCheckMs: FAR })).read()).not.toContain('Process:');
  });

  it('asked to look, the Worker is told which of its tasks has printed nothing', async () => {
    const t = await commands();
    await t.until(20);
    const told = t.inputs().at(-1)!.text.split('\n').filter((line) => line.startsWith('- '));
    expect(told).toEqual([
      `- Run printing · running for 20 minutes (since ${T0})`,
      `- Run silent · running for 20 minutes (since ${T0}) · no output since it started`,
      `- Run lost · running for 20 minutes (since ${T0})`,
      `- Read the logs · running for 20 minutes (since ${T0})`,
    ]);
    expect(t.checks()[0]!.content.backgroundTaskDetails[0]).toEqual({
      description: 'Run printing',
      startedAt: T0,
      timedOut: false,
      taskType: 'local_bash',
      command: './printing.sh --all',
      outputPath: '/tmp/tasks/printing.output',
      outputBytes: 4,
      outputAt: at(16.5),
    });
  });

  it.each(['taken over', 'sent a private file'] as const)('%s: neither command nor path, anywhere', async (how) => {
    const files = new FakeFiles();
    const t = await commands({ files, deviceFiles: new FakeDeviceFiles(), sessionProcess: () => PROCESS });
    t.w.coordinators.takeOver(t.id, name);
    if (how === 'sent a private file') {
      const file = files.keep(t.id, 'private-name.md', 'private');
      t.w.coordinators.say(t.id, 'Read it.', { to: name, via: 'session', takenOver: true, attachments: [file] });
      await t.w.settle();
      await t.reply('Read.');
      t.w.coordinators.handBack(t.id, name, false);
    }
    await t.until(20);
    for (const text of [t.read(), t.list()]) {
      expect(text).toContain('  Output: none since start');
      expect(text).toContain('Process: pid 12345');
      expect(text).not.toMatch(/Command:|\.sh|\/tmp\/tasks|Run printing/);
    }
    // Kept in the Thread, and what the Router was sent.
    const kept = t.w.thread(t.id).filter((entry) => entry.at > at(1));
    expect(JSON.stringify(kept)).not.toMatch(/printing\.sh|\/tmp\/tasks/);
    if (how === 'sent a private file') expect(t.checks()).toHaveLength(1);
  });

  it('a record from before has none of it, and reads as it did', async () => {
    const t = await waiting([['ci', 0]], { waitCheckMs: FAR });
    await t.until(20);
    const text = (t.w.call(t.id, 'read', { id: name }) as { text: string }).text;
    expect(text).toContain(`Background tasks: 1\n- Wait for ci · running for 20 minutes (since ${T0})`);
    expect(text).not.toMatch(/Command:|Output:/);
  });
});
