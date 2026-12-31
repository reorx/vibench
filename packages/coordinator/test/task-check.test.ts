import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { eq } from 'drizzle-orm';
import { crdNotices } from '../src/schema.ts';
import type { TaskCheckContent } from '../src/types.ts';
import { NAME } from './support/direct.ts';
import { FakeDeviceFiles } from './support/files.ts';
import { reviewWorld } from './support/reviews.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam, type WorldOptions } from './support/world.ts';

// The check of every unfinished Task on its own (kb/plans/2026-12-22-coordinator-self-check.md, acceptance criteria 1
// to 10, 14, 15 and 17), through the whole package. The rule itself, for any facts: task-check.property.test.ts.
// The mute and the quiet (16): quiet.test.ts.
// One Router, the scripted: that the harness does the same is both.test.ts.

const MIN = 60_000;
const HOUR = 60;
const STEP = 5 * MIN;
const FAR = 100_000 * MIN;
const T0 = '2026-12-01T10:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * MIN).toISOString();

const question = (words = 'Which?') => ({
  question: words,
  impact: 'It waits.',
  options: [{ name: 'a' }, { name: 'b' }],
  recommend: 'a',
});

/** A Coordinator at T0 whose Router has answered. The other clocks are far away. */
async function world(options: WorldOptions = {}) {
  const scripted = new ScriptedRouter();
  const w = await seam(
    {
      clockEveryMs: 0,
      idleRemindMs: FAR,
      conversationIdleMs: FAR,
      quietMs: FAR,
      questionRemindMs: FAR,
      stallSilentMs: FAR,
      stallTurnMs: FAR,
      waitCheckMs: FAR,
      ...options,
    },
    scripted,
  );
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  /** The Router reads what it was sent, says that and does nothing. */
  const answer = async (reply = 'done') => {
    while (w.attempts(id).some((attempt) => attempt.endedAt === null)) {
      scripted.play({ end: { replied: reply } });
      await w.settle();
    }
  };
  await answer();
  const call = (tool: string, args: unknown) => {
    const result = w.call(id, tool, args);
    expect(result).toMatchObject({ ok: true });
    return result.ok ? result.text : '';
  };
  const task = (title: string, more: { parent?: string; depends_on?: string[] } = {}) =>
    call('create_task', { title, content: title, ...more });
  /**
   * To that many minutes after T0, with a round at every minute divisible by five and at the last; the Router answers
   * what it gets unless it is busy.
   */
  const until = async (minutes: number, { busy = false } = {}) => {
    const start = Date.parse(T0);
    while (w.clock.at < start + minutes * MIN) {
      const next = start + (Math.floor((w.clock.at - start) / STEP) + 1) * STEP;
      await w.tick(Math.min(next, start + minutes * MIN) - w.clock.at);
      if (!busy) await answer();
    }
  };
  /** The user accepts a Task. */
  const accept = (id: string) => call('set_task_status', { id, status: 'done', approval_entry: 'E:1' });
  /** A Worker, its first turn over at once unless told otherwise. */
  const worker = async (name: string, on?: string, { working = false, role = 'execute' } = {}) => {
    call('open_worker', { name, message: 'Build it.', role, ...(on ? { task: on } : {}) });
    await answer();
    const sessionId = w.coordinators.worker(id, name)!.sessions[0]!.sessionId;
    await w.started(id, { sessionId });
    /** It takes what it was sent last and begins a turn. */
    const take = async () => {
      const input = w.inputs(id, sessionId).at(-1)!.inputId;
      w.device.emitAll(sessionId, [...claude.taken(input), claude.text('Looking.')]);
      await w.settle();
    };
    const end = async (reply = 'Built.') => {
      w.device.emit(sessionId, claude.result({ inputs: [w.inputs(id, sessionId).at(-1)!.inputId], reply }));
      await w.settle();
    };
    await take();
    if (!working) {
      await end();
      await answer();
    }
    return { sessionId, take, end, state: () => w.coordinators.worker(id, name)!.state?.state };
  };
  const records = () =>
    w
      .thread(id)
      .filter((entry) => entry.content.event === 'task_check')
      .map((entry) => ({ ...entry, content: entry.content as unknown as TaskCheckContent }));
  return {
    w,
    id,
    answer,
    call,
    task,
    accept,
    until,
    worker,
    records,
    /** Every Task told, record by record: when, in minutes after T0, and which with the how-manyth time. */
    told: () =>
      records().map((entry) => [
        (Date.parse(entry.at) - Date.parse(T0)) / MIN,
        entry.content.tasks.map((t) => `${t.id}#${t.count}`).join(' '),
      ]),
    open: () => w.coordinators.questions(id).filter((q) => q.status === 'open'),
    /** The user answers every open Question. */
    reply: async () => {
      const open = w.coordinators.questions(id).filter((q) => q.status === 'open');
      for (const { askedEntry, n } of open) w.coordinators.answerGroup(id, askedEntry, [{ n, option: 'a' }], 'alice');
      await w.settle();
      await answer();
    },
  };
}

describe('the check of every Task', () => {
  it('1: an idle Worker with its Task, the Router busy with another: told at 20 minutes, read with the next batch', async () => {
    const t = await world();
    t.task('Build');
    await t.worker('builder', 'T1');
    const other = await t.worker('other', undefined, { working: true });
    await t.until(5);
    await other.end();
    const [busy] = t.w.attempts(t.id).filter((attempt) => attempt.endedAt === null);
    await t.until(19, { busy: true });
    expect(t.records()).toEqual([]);
    await t.until(25, { busy: true });
    expect(t.records()).toHaveLength(1);
    expect(t.records()[0]).toMatchObject({
      at: at(20),
      from: 'system',
      expects: 'act',
      links: ['T1', 'builder'],
      content: {
        event: 'task_check',
        tasks: [
          {
            id: 'T1',
            status: 'doing',
            since: T0,
            count: 1,
            workers: [{ name: 'builder', state: 'idle' }],
            assigned: true,
            dependsOn: [],
          },
        ],
      },
    });
    expect(t.w.attempts(t.id).at(-1)!.batch).toBe(busy!.batch);
    await t.answer();
    const sent = t.w.attempts(t.id).at(-1)!;
    expect(sent.batch).toBeGreaterThan(busy!.batch);
    expect(sent.text).toContain('- T1 (doing) · builder has been idle · 20 minutes\n');
    // 8: how to say that the wait is as it should be.
    expect(sent.text).toContain('call mute_check with the Task, how long and why');
  });

  it('several due in the same round share a record; one due later has its own', async () => {
    const t = await world();
    t.task('One');
    t.task('Two');
    await t.until(5);
    t.task('Three');
    await t.until(30);
    expect(t.told()).toEqual([
      [20, 'T1#1 T2#1'],
      [25, 'T3#1'],
    ]);
  });

  it('a blocking Flag names Tasks in its text as well as links, until it closes', async () => {
    const t = await world();
    for (const title of ['One', 'Two', 'Three', 'Four', 'Five']) t.task(title);
    t.call('open_flag', {
      title: '等T2的确认',
      impact: 'Blocks T3 and T50',
      state: 'T4 等 PORT5',
      links: ['T1'],
      blocking: true,
    });
    t.call('open_flag', { title: 'Note', impact: 'T5', blocking: false });
    await t.until(25);
    expect(t.told()).toEqual([[20, 'T5#1']]);
    t.call('update_flag', { id: 'F1', status: 'closed' });
    await t.until(45);
    expect(t.told().slice(1)).toEqual([[45, 'T1#1 T2#1 T3#1 T4#1']]);
  });

  const blocked: [string, (t: Awaited<ReturnType<typeof world>>) => Promise<() => Promise<unknown>>][] = [
    [
      'a blocking Flag that names it',
      async (t) => {
        t.call('open_flag', { title: 'Key', impact: 'No deploy', blocking: true, links: ['T1'] });
        return async () => t.call('update_flag', { id: 'F1', status: 'closed' });
      },
    ],
    [
      'a Flag that names it and blocks no longer',
      async (t) => {
        t.call('open_flag', { title: 'Key', impact: 'No deploy', blocking: true, links: ['T1'] });
        return async () => t.call('update_flag', { id: 'F1', blocking: false });
      },
    ],
    [
      'a Question for its Worker',
      async (t) => {
        t.call('ask_user', { questions: [question()], for_worker: 'builder' });
        return t.reply;
      },
    ],
    [
      'a Question whose words name it',
      async (t) => {
        await t.until(1);
        t.call('ask_user', { questions: [question('Is T1 good as it is?')] });
        return t.reply;
      },
    ],
    [
      'a reminder whose words name it',
      async (t) => {
        t.call('set_reminder', { after_minutes: 60, text: 'See whether T1 can go on' });
        return async () => {};
      },
    ],
    [
      'a reminder cancelled',
      async (t) => {
        t.call('set_reminder', { after_minutes: 600, text: 'T1: look again' });
        return async () => t.call('cancel_reminder', { id: 'R1' });
      },
    ],
  ];
  it.each(blocked)(
    '2: not while something open explains it (%s); once settled, 20 minutes from there',
    async (_, block) => {
      const t = await world();
      t.task('Build');
      await t.worker('builder', 'T1');
      const settle = await block(t);
      await t.until(60);
      expect(t.told()).toEqual([]);
      await settle();
      await t.until(79);
      expect(t.told()).toEqual([]);
      await t.until(80);
      expect(t.told()).toEqual([[80, 'T1#1']]);
    },
  );

  it('2: what is open about something else explains nothing: another Task, T12, no Task at all', async () => {
    const t = await world();
    for (let n = 1; n <= 12; n++) t.task('Task ' + n);
    for (let n = 2; n <= 11; n++) t.call('drop_task', { id: 'T' + n });
    t.call('open_flag', { title: 'Key', impact: 'No deploy', blocking: true, links: ['T12'] });
    t.call('ask_user', { questions: [question('What about T12, or PORT1?')] });
    t.call('set_reminder', { after_minutes: 600, text: 'T12' });
    await t.until(20);
    expect(t.told()).toEqual([[20, 'T1#1']]);
  });

  it('2: a Flag that never blocked: the Router rewriting it counts as looking, from there and from the first time', async () => {
    const t = await world();
    t.task('Build');
    t.call('open_flag', { title: 'Slow', impact: 'Later', blocking: false, links: ['T1'] });
    await t.until(30);
    expect(t.told()).toEqual([[20, 'T1#1']]);
    t.call('update_flag', { id: 'F1', state: 'Still slow, and that is fine' });
    await t.until(90);
    expect(t.told()).toEqual([
      [20, 'T1#1'],
      [50, 'T1#1'],
      [90, 'T1#2'],
    ]);
  });

  it('3: not while a Task it depends on is unfinished: that one is told; then 20 minutes from its end', async () => {
    const t = await world();
    t.task('First');
    t.task('Second', { depends_on: ['T1'] });
    await t.until(30);
    expect(t.told()).toEqual([[20, 'T1#1']]);
    t.accept('T1');
    await t.until(50);
    expect(t.told()).toEqual([
      [20, 'T1#1'],
      [50, 'T2#1'],
    ]);
    expect(t.w.attempts(t.id).at(-1)!.text).toContain(
      '- T2 (todo) · its dependencies are done · not assigned · 20 minutes',
    );
  });

  it('3: not while a part of it is unfinished: the part is told; a part that waits for the whole holds nothing up', async () => {
    const t = await world();
    t.task('Whole');
    t.task('Part', { parent: 'T1' });
    t.task('Loop');
    t.task('After the loop, and in it', { parent: 'T3', depends_on: ['T3'] });
    await t.until(30);
    expect(t.told()).toEqual([[20, 'T2#1 T3#1']]);
    for (const id of ['T2', 'T3']) t.accept(id);
    await t.until(50);
    expect(t.told().slice(1)).toEqual([[50, 'T1#1 T4#1']]);
  });

  it('4: not while its Worker is in a turn; 20 minutes from its end', async () => {
    const t = await world();
    t.task('Build');
    const builder = await t.worker('builder', 'T1', { working: true });
    await t.until(60);
    await builder.end();
    await t.until(79);
    expect(t.told()).toEqual([]);
    await t.until(80);
    expect(t.told()).toEqual([[80, 'T1#1']]);
  });

  const background = (...descriptions: string[]) => ({
    name: 'session.message' as const,
    payload: {
      message: {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: descriptions.map((description) => ({
          task_id: description,
          description,
          start_time: Date.parse(T0),
        })),
      },
    },
  });

  it('4: not while its Worker waits for background tasks', async () => {
    const t = await world();
    t.task('Build');
    const builder = await t.worker('builder', 'T1', { working: true });
    t.w.device.emit(builder.sessionId, background('ci'));
    await builder.end('Waiting for CI.');
    await t.until(90);
    expect(t.told()).toEqual([]);
  });

  it('17: its Worker leaves the question about its background tasks unanswered for 15 minutes: told', async () => {
    const t = await world({ waitCheckMs: 20 * MIN, waitRepeatMs: 10 * MIN, stallSilentMs: 12 * MIN });
    t.task('Build');
    const builder = await t.worker('builder', 'T1', { working: true });
    t.w.device.emit(builder.sessionId, background('ci'));
    await builder.end('Waiting for CI.');
    await t.until(34);
    // Asked twice: the 15 minutes are the first one's, or a later one would start them again.
    expect(t.w.thread(t.id).filter((entry) => entry.content.event === 'worker_wait_check')).toHaveLength(2);
    expect(t.told()).toEqual([]);
    await t.until(35);
    expect(t.told()).toEqual([[35, 'T1#1']]);
    expect(t.records()[0]!.content.tasks[0]!.workers).toEqual([{ name: 'builder', state: 'waiting' }]);
    // The stall does not find it: that is why the check has to.
    expect(t.w.thread(t.id).filter((entry) => entry.content.event === 'worker_stalled')).toEqual([]);

    await builder.take();
    await builder.end('Normal, five more minutes.');
    await t.answer();
    await t.until(49);
    expect(t.told()).toHaveLength(1);
  });

  it('4: not while the user talks to its Worker; 20 minutes from the hand-back', async () => {
    const t = await world();
    t.task('Build');
    await t.worker('builder', 'T1');
    await t.until(10);
    t.w.coordinators.takeOver(t.id, 'builder');
    await t.until(60);
    expect(t.told()).toEqual([]);
    t.w.coordinators.handBack(t.id, 'builder', false);
    await t.answer();
    await t.until(79);
    expect(t.told()).toEqual([]);
    await t.until(80);
    expect(t.told()).toEqual([[80, 'T1#1']]);
  });

  it('not while the device of its Worker cannot be reached', async () => {
    const t = await world();
    t.task('Build');
    await t.worker('builder', 'T1');
    await t.until(10);
    t.w.device.disconnect();
    await t.until(60, { busy: true });
    expect(t.told()).toEqual([]);
    t.w.device.connect(t.w.sessions);
    await t.w.settle();
    await t.until(61);
    expect(t.told()).toEqual([[61, 'T1#1']]);
  });

  it('5: submitted, its Worker archived: 20 minutes from the archiving', async () => {
    const t = await world();
    t.task('Report');
    // The last implementer of an unfinished Task cannot be archived, a verifier can.
    await t.worker('builder', 'T1', { role: 'verify' });
    t.call('set_task_status', { id: 'T1', status: 'submitted' });
    await t.until(10);
    t.call('archive_worker', { name: 'builder' });
    await t.until(29);
    expect(t.told()).toEqual([]);
    await t.until(30);
    expect(t.told()).toEqual([[30, 'T1#1']]);
    expect(t.w.attempts(t.id).at(-1)!.text).toContain('- T1 (submitted) · no active Worker holds it · 20 minutes');
  });

  it('6: muted for two hours: not told, then 20 minutes from its end; the reads say it while it lasts', async () => {
    const t = await world();
    t.task('Build');
    await t.worker('builder', 'T1');
    await t.until(20);
    const receipt = t.call('mute_check', { id: 'T1', minutes: 120, reason: '等上游发版' });
    expect(receipt).toBe(`The check of T1 is muted until ${at(140)}.`);
    const read = () => t.call('read', { id: 'T1' });
    expect(read()).toContain(at(140));
    expect(read()).toContain('等上游发版');
    await t.until(159);
    expect(t.told()).toEqual([[20, 'T1#1']]);
    expect(read()).not.toContain('等上游发版');
    await t.until(160);
    expect(t.told()).toEqual([
      [20, 'T1#1'],
      [160, 'T1#1'],
    ]);
  });

  it('6: a new status ends the mute, and so does a turn of its Worker', async () => {
    const t = await world();
    t.task('Build');
    t.task('Test');
    await t.worker('builder', 'T1');
    const tester = await t.worker('tester', 'T2');
    for (const id of ['T1', 'T2']) t.call('mute_check', { id, minutes: 600, reason: 'Later.' });
    await t.until(30);
    t.call('set_task_status', { id: 'T1', status: 'submitted' });
    t.call('message_worker', { name: 'tester', message: 'Run them again.' });
    await t.w.settle();
    await tester.take();
    await t.until(40);
    await tester.end();
    await t.until(60);
    expect(t.told()).toEqual([
      [50, 'T1#1'],
      [60, 'T2#1'],
    ]);
  });

  it('6: a second mute replaces the first, and 0 takes it back: 20 minutes from there', async () => {
    const t = await world();
    t.task('Build');
    t.call('mute_check', { id: 'T1', minutes: 600, reason: 'Long.' });
    t.call('mute_check', { id: 'T1', minutes: 30, reason: 'Shorter.' });
    expect(t.w.call(t.id, 'mute_check', { id: 'T1', minutes: 60, reason: ' ' }).ok).toBe(false);
    await t.until(55);
    expect(t.told()).toEqual([[50, 'T1#1']]);
    const first = 'muted 2 times · last reason: "Shorter."';
    expect(t.w.attempts(t.id).at(-1)!.text).toContain(first);
    expect(t.w.attempts(t.id).at(-1)!.text).toContain('Before muting again, verify');
    t.call('mute_check', { id: 'T1', minutes: 600, reason: 'Long.' });
    await t.until(70);
    expect(t.call('mute_check', { id: 'T1', minutes: 0, reason: 'It can go on.' })).toContain('T1 is checked again');
    await t.until(90);
    expect(t.told().slice(1)).toEqual([[90, 'T1#1']]);
    expect(t.w.attempts(t.id).at(-1)!.text).toContain('muted 3 times · last reason: "Long."');
    expect(t.call('read', { id: 'E:' + t.records()[0]!.seq })).toContain(first);
  });

  it('7: nothing done: after 40 minutes, then 80, up to 24 hours; a new status and it is 20 again', async () => {
    const t = await world({ backoffCapMs: 100 * MIN });
    t.task('Build');
    await t.until(340);
    expect(t.told()).toEqual([
      [20, 'T1#1'],
      [60, 'T1#2'],
      [140, 'T1#3'],
      [240, 'T1#4'],
      [340, 'T1#5'],
    ]);
    expect(t.w.attempts(t.id).at(-1)!.text).toContain('· raised 4 times before');
    await t.until(341);
    t.call('set_task_status', { id: 'T1', status: 'submitted' });
    await t.until(361);
    expect(t.told().slice(5)).toEqual([[361, 'T1#1']]);
  });

  it('7: a restart of the server keeps the count and the time', async () => {
    const t = await world();
    t.task('Build');
    await t.until(30);
    t.w.restart();
    await t.w.settle();
    await t.until(60);
    expect(t.told()).toEqual([
      [20, 'T1#1'],
      [60, 'T1#2'],
    ]);
  });

  it('8: a mute past the longest lasts the longest, and the receipt says so', async () => {
    const t = await world();
    t.task('Build');
    t.call('open_flag', { title: 'Slow', impact: 'Later', blocking: false });
    const day = 24 * HOUR;
    expect(t.call('mute_check', { id: 'T1', minutes: 3 * day, reason: 'Later.' })).toBe(
      `The check of T1 is muted until ${at(day)}, the longest allowed.`,
    );
    expect(t.call('mute_check', { id: 'F1', minutes: 30 * day, reason: 'Later.' })).toBe(
      `The check of F1 is muted until ${at(7 * day)}, the longest allowed.`,
    );
    expect(t.call('read', { id: 'F1' })).toContain(at(7 * day));
    t.call('update_flag', { id: 'F1', state: 'Changed' });
    expect(t.call('read', { id: 'F1' })).not.toContain(at(7 * day));
  });

  it('8: nothing to mute: a Task that is not there or finished, a closed Flag, no reason', async () => {
    const t = await world();
    t.task('Build');
    t.call('open_flag', { title: 'Slow', impact: 'Later', blocking: false });
    t.call('drop_task', { id: 'T1' });
    t.call('update_flag', { id: 'F1', status: 'closed' });
    const mute = (id: string, reason = 'Later.') => t.w.call(t.id, 'mute_check', { id, minutes: 60, reason });
    for (const id of ['T1', 'F1', 'T9', 'F9', 'Q1']) expect(mute(id)).toMatchObject({ ok: false });
    t.task('Test');
    for (const reason of ['', ' ', 'x'.repeat(301)]) expect(mute('T2', reason)).toMatchObject({ ok: false });
    expect(mute('T2')).toMatchObject({ ok: true });
  });

  it('9: a blocking Flag has to name a Task there is, from the start or when it comes to block', async () => {
    const t = await world();
    t.task('Build');
    const open = (blocking: boolean, links?: string[]) =>
      t.w.call(t.id, 'open_flag', { title: 'Key', impact: 'No deploy', blocking, ...(links ? { links } : {}) });
    for (const links of [undefined, [], ['T9'], ['E:1']]) expect(open(true, links)).toMatchObject({ ok: false });
    const refused = open(true);
    expect(refused.ok ? '' : refused.reason).toContain('names the Tasks it holds up');
    expect(open(false)).toMatchObject({ ok: true });
    expect(open(true, ['T1'])).toMatchObject({ ok: true });
    expect(open(false, ['T1'])).toMatchObject({ ok: true });
    const block = (id: string) => t.w.call(t.id, 'update_flag', { id, blocking: true });
    expect(block('F1')).toMatchObject({ ok: false });
    expect(block('F3')).toMatchObject({ ok: true });
    // One already open that blocks and names none (from before) can still be updated and closed.
    t.w.client.prepare("UPDATE crd_flags SET links = '[]' WHERE n = 3").run();
    expect(block('F3')).toMatchObject({ ok: true });
    expect(t.w.call(t.id, 'update_flag', { id: 'F3', status: 'closed' })).toMatchObject({ ok: true });
  });

  it('10: a Question the Router asks on what a Worker handed in holds up the Tasks of that Worker only', async () => {
    const t = await world();
    t.task('Build');
    t.task('Test');
    await t.worker('tester', 'T2');
    const builder = await t.worker('builder', 'T1', { working: true });
    await builder.end('Built, two ways to go on.');
    t.call('ask_user', { questions: [question()] });
    const handedIn = t.w.thread(t.id).findLast((entry) => entry.kind === 'worker.turn_end')!;
    expect(t.open()[0]!.links).toEqual([`E:${handedIn.seq}`]);
    await t.answer();
    await t.until(60);
    expect(t.told()).toEqual([
      [20, 'T2#1'],
      [60, 'T2#2'],
    ]);
    await t.reply();
    await t.until(80);
    expect(t.told().at(-1)).toEqual([80, 'T1#1']);
  });

  it('14: the file says 10 minutes and two hours at most: from the next reading of it on', async () => {
    const files = new FakeDeviceFiles();
    const t = await world({ deviceFiles: files, deviceHome: '/home' });
    t.w.host.agentCatalog = () => ({ claude: { sonnet: [] }, codex: false });
    t.task('Build');
    await t.until(5);
    files.write(
      '/home/.agents/coordinator.yaml',
      'coordinator: {models: [sonnet], checks: {task_after: 10m, mute_task_max: 2h, mute_flag_max: 1d}}',
    );
    await t.w.coordinators.reloadPreference(t.id);
    await t.until(75);
    expect(t.told()).toEqual([
      [10, 'T1#1'],
      [30, 'T1#2'],
      [70, 'T1#3'],
    ]);
    expect(t.call('mute_check', { id: 'T1', minutes: 5 * HOUR, reason: 'Later.' })).toContain(at(75 + 2 * HOUR));
    t.call('open_flag', { title: 'Slow', impact: 'Later', blocking: false });
    expect(t.call('mute_check', { id: 'F1', minutes: 48 * HOUR, reason: 'Later.' })).toContain(at(75 + 24 * HOUR));
    const set = await t.w.coordinators.callToolAsync(
      { coordinatorId: t.id, sessionId: t.w.current(t.id) },
      'set_preference',
      { router: { checks: { task_after: '1h' } } },
    );
    expect(set).toMatchObject({ ok: false });
  });

  it('15: what the Router says to a check is no notice, even when it was the last Task', async () => {
    const t = await world();
    t.task('Build');
    const notices = () => t.w.db.select().from(crdNotices).where(eq(crdNotices.coordinatorId, t.id)).all();
    const before = notices();
    await t.until(20, { busy: true });
    expect(t.told()).toEqual([[20, 'T1#1']]);
    t.call('drop_task', { id: 'T1' });
    await t.answer('T1 was done long ago, so it is closed.');
    expect(t.w.thread(t.id).at(-1)!.kind).toBe('router.turn_end');
    expect(notices()).toEqual(before);
  });
});

describe('what happened on the live Coordinators', () => {
  it('the Worker of the docs page kept for nine hours while the rest went on', async () => {
    const t = await world();
    t.task('The docs page');
    await t.worker('docs-page', 'T1');
    t.task('Something longer');
    await t.worker('other', 'T2', { working: true });
    t.call('ask_user', { questions: [question('Which release goes first?')] });
    await t.until(9 * HOUR);
    expect(t.told()).toEqual([
      [20, 'T1#1'],
      [60, 'T1#2'],
      [140, 'T1#3'],
      [300, 'T1#4'],
    ]);
  });

  it('the recap report submitted for 27 hours: told until it is accepted', async () => {
    const t = await world();
    t.task('The recap report');
    await t.worker('recap', 'T1');
    await t.until(3);
    t.call('set_task_status', { id: 'T1', status: 'submitted' });
    await t.until(23);
    expect(t.told()).toEqual([[23, 'T1#1']]);
    t.call('set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:1' });
    t.call('archive_worker', { name: 'recap' });
    await t.until(27 * HOUR);
    expect(t.told()).toHaveLength(1);
  });

  it('a Question the user answered nine minutes later: never told while it goes on from there', async () => {
    const t = await world();
    t.task('Build');
    const builder = await t.worker('builder', 'T1', { working: true });
    await t.until(15);
    await builder.end('It needs a choice.');
    t.call('ask_user', { questions: [question()] });
    await t.answer();
    await t.until(24);
    await t.reply();
    await t.until(26);
    t.call('message_worker', { name: 'builder', message: 'The first one.' });
    await t.w.settle();
    await builder.take();
    await t.until(90);
    expect(t.told()).toEqual([]);
  });
});

describe('a file waiting for the user', () => {
  it('a shelved file holds only the Task it was submitted for, until the user returns to it', async () => {
    const t = await reviewWorld({ task: true, taskCheckMs: 20 * MIN });
    const file = await t.submit('plan.md');
    t.asked([file]);
    t.shelve(file);
    await t.w.settle();
    await t.answer();
    const { w, id } = t;
    expect(w.call(id, 'create_task', { title: 'Next', content: 'Build' }).ok).toBe(true);
    expect(w.call(id, 'message_worker', { name: NAME, task: 'T2', message: 'Next.' }).ok).toBe(true);
    await t.reply('Ready.');
    await t.answer();
    const checks = () =>
      t
        .thread()
        .filter((e) => e.content.event === 'task_check')
        .map((e) => e.links);
    await w.tick(25 * MIN);
    await t.answer();
    expect(checks()).toEqual([['T2', NAME]]);
    t.lgtm(file);
    await w.settle();
    await t.answer();
    await w.tick(19 * MIN);
    expect(checks()).toHaveLength(1);
    await w.tick(MIN);
    expect(checks().at(-1)).toContain('T1');
  });
  it.each(['active', 'archived'])('holds up the Tasks of the Worker (%s) that handed it in; then 20 minutes from the verdict', async (status) => {
    const t = await reviewWorld({ task: true, taskCheckMs: 20 * MIN });
    await t.reply('Here is the plan.');
    const artifact = await t.submit('plan.md');
    t.asked([artifact]);
    if (status === 'archived') {
      // Another goes on with the Task first: its last implementer cannot be archived.
      expect(t.w.call(t.id, 'open_worker', { name: 'next', message: 'Go on.', task: 'T1' })).toMatchObject({ ok: true });
      await t.w.settle();
      const { sessionId } = t.w.coordinators.worker(t.id, 'next')!.sessions[0]!;
      await t.w.started(t.id, { sessionId });
      await t.w.turn(t.id, { sessionId, reply: 'Read it.' });
      expect(t.w.call(t.id, 'archive_worker', { name: NAME })).toMatchObject({ ok: true });
    }
    await t.answer();
    const checks = () => t.thread().filter((entry) => entry.content.event === 'task_check');
    const pass = async (minutes: number) => {
      for (let i = 0; i < minutes; i++) {
        await t.w.tick(MIN);
        await t.answer();
      }
    };
    await pass(60);
    expect(checks()).toEqual([]);
    t.lgtm(artifact);
    await t.w.settle();
    await t.answer();
    await pass(19);
    expect(checks()).toEqual([]);
    await pass(1);
    expect(checks()).toHaveLength(1);
  });
});
