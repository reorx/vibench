import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { insertReminder } from '../src/store.ts';
import type { QuietContent } from '../src/types.ts';
import { changeFacts } from './support/facts.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam, type WorldOptions } from './support/world.ts';

// Nothing moving (kb/plans/coordinator/clocks-and-recovery.md「时钟」「全局静默」, B4; criterion 15): Tasks not
// done and the ball nowhere for quietMs, the Router is woken with a quiet record. Woken and still nothing,
// again after twice the span; a stir after the watermark (quiet_entry) and it counts from the start.

const MIN = 60_000;
const QUIET = 8 * MIN;
const FAR = 1_000 * 60 * MIN;
const name = 'builder';
const question = { question: 'Which?', impact: 'It waits.', options: [{ name: 'a' }, { name: 'b' }], recommend: 'a' };

/** A coordinator with two Tasks not done and no Worker; the Router has answered and is idle. Other clocks far away. */
async function still(options: WorldOptions = {}) {
  const router = new ScriptedRouter();
  const device = new FakeDeviceFiles();
  const files = new FakeFiles();
  const w = await seam(
    {
      clockEveryMs: 0,
      quietMs: QUIET,
      idleRemindMs: FAR,
      stallSilentMs: FAR,
      stallTurnMs: FAR,
      questionRemindMs: FAR,
      taskCheckMs: FAR,
      deviceFiles: device,
      files,
      ...options,
    },
    router,
  );
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  const call = (tool: string, args: unknown = {}) => w.call(id, tool, args);
  for (const title of ['One', 'Two']) expect(call('create_task', { title, content: title }).ok).toBe(true);
  const answer = async () => {
    for (const sent of router.unplayed()) router.play({}, sent);
    await w.settle();
  };
  await answer();
  const quiets = () =>
    w
      .thread(id)
      .filter((entry) => entry.content.event === 'quiet')
      .map((entry) => ({ ...entry, content: entry.content as unknown as QuietContent }));
  /** A Worker (on T1 unless told otherwise), its first turn taken; finish() ends it. */
  const worker = async (task: string | null = 'T1') => {
    expect(call('open_worker', { name, message: 'Look into it.', ...(task ? { task } : {}) }).ok).toBe(true);
    await answer();
    const sessionId = w.coordinators.worker(id, name)!.sessions[0]!.sessionId;
    await w.started(id, { sessionId });
    const input = w.inputs(id, sessionId)[0]!.inputId;
    w.device.emitAll(sessionId, claude.taken(input));
    await w.settle();
    const finish = async () => {
      w.device.emitAll(sessionId, claude.turn({ inputs: [input], reply: 'Done.' }).slice(2));
      await w.settle();
      await w.tick(3_000);
    };
    return { sessionId, input, finish };
  };
  return { w, id, router, device, files, call, answer, quiets, worker };
}

describe('the quiet', () => {
  it.each([true, false])('a blocked Task is mentioned once, never scheduled blindly (shelved %s)', async (shelved) => {
    const { call, w, id, quiets, answer, router } = await still({ taskCheckMs: QUIET });
    expect(call('create_task', { title: 'Third', content: 'Wait', depends_on: ['T1'] }).ok).toBe(true);
    expect(
      call('open_flag', {
        title: 'Try',
        impact: 'Release',
        links: ['T3'],
        blocking: true,
        can_act_now: shelved,
      }).ok,
    ).toBe(true);
    if (shelved) w.coordinators.say(id, '', { shelve: { flag: 'F1', on: true } });
    const done = (id: string) => call('set_task_status', { id, status: 'done', approval_entry: 'E:1' });
    done('T2');
    expect(done('T1')).toMatchObject({ ok: true, text: expect.stringContaining('T3 (held up by F1') });
    await w.tick(0);
    await w.tick(QUIET);
    expect(quiets()[0]?.content.flags).toEqual([{ id: 'F1', shelved, tasks: ['T3'] }]);
    expect(router.unplayed()[0]?.text).toContain('T3 is held up by F1');
    await answer();
    await w.tick(0);
    await w.tick(QUIET * 3);
    expect(quiets()).toHaveLength(1);
    expect(w.thread(id).some((e) => e.content.event === 'task_check')).toBe(false);
    expect(call('open_worker', { name, task: 'T3', message: 'Inspect' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('T3 is still held up by F1'),
    });
    expect(call('message_worker', { name, task: 'T3', message: 'Inspect' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('T3 is still held up by F1'),
    });
  });

  it('an open blocking Flag holds the quiet clock', async () => {
    const { call, w, quiets } = await still();
    expect(call('open_flag', { title: 'Enable access', impact: 'Blocked', blocking: true, links: ['T1'] }).ok).toBe(
      true,
    );
    await w.tick(0);
    await w.tick(QUIET);
    expect(quiets()).toEqual([]);
  });

  it('closing the blocking Flag starts a fresh span even with a nonblocking Flag open', async () => {
    const { call, w, quiets } = await still();
    expect(call('open_flag', { title: 'Enable access', impact: 'Blocked', blocking: true, links: ['T1'] }).ok).toBe(
      true,
    );
    expect(call('open_flag', { title: 'Notice', impact: 'Minor', blocking: false, can_act_now: true }).ok).toBe(true);
    await w.tick(0);
    await w.tick(QUIET / 2);
    expect(call('update_flag', { id: 'F1', status: 'closed' }).ok).toBe(true);
    await w.tick(0);
    await w.tick(QUIET - 1);
    expect(quiets()).toEqual([]);
    await w.tick(1);
    expect(quiets()).toHaveLength(1);
  });

  it('a muted Task holds it: the Router said the wait is as it should be; from the end of the mute, a fresh span', async () => {
    const { call, w, quiets } = await still();
    expect(call('mute_check', { id: 'T2', minutes: 60, reason: 'Upstream releases then.' }).ok).toBe(true);
    await w.tick(0);
    await w.tick(60 * MIN - 1);
    expect(quiets()).toEqual([]);
    await w.tick(1);
    await w.tick(QUIET - 1);
    expect(quiets()).toEqual([]);
    await w.tick(1);
    expect(quiets()).toHaveLength(1);
  });

  it('a muted Task that is done holds nothing', async () => {
    const { call, w, quiets } = await still();
    expect(call('mute_check', { id: 'T2', minutes: 600, reason: 'Upstream releases then.' }).ok).toBe(true);
    expect(call('drop_task', { id: 'T2' }).ok).toBe(true);
    await w.tick(0);
    await w.tick(QUIET);
    expect(quiets()).toHaveLength(1);
  });

  it('the check of the Tasks (task-check.ts) stirs nothing: the quiet goes on with its own count', async () => {
    const { w, answer, quiets } = await still({ taskCheckMs: 20 * MIN });
    await w.tick(0);
    for (let minute = 1; minute <= 60; minute++) {
      await w.tick(MIN);
      await answer();
    }
    // At 8, 24 and 56 minutes, each a round later than the Router was done; told of its Tasks at 20 and 60.
    expect(quiets().map((q) => q.content.count)).toEqual([1, 2, 3]);
  });

  it('the last Worker archived, Tasks not done: the Router woken once the span is over', async () => {
    const s = await still();
    const { w, call, answer, quiets } = s;
    const { finish } = await s.worker(null);
    await finish();
    await answer();
    expect(call('archive_worker', { name }).ok).toBe(true);
    await answer();
    await w.tick(0);
    await w.tick(QUIET - 1);
    expect(quiets()).toEqual([]);
    await w.tick(1);
    expect(quiets()).toHaveLength(1);
    const [told] = quiets();
    expect(told).toMatchObject({
      from: 'system',
      expects: 'act',
      links: ['T1', 'T2'],
      content: {
        event: 'quiet',
        count: 1,
        tasks: [
          { id: 'T1', status: 'todo' },
          { id: 'T2', status: 'todo' },
        ],
        workers: [],
      },
    });
    expect(told!.inBatch).not.toBeNull();
  });

  it('woken, a reply, nothing sent anywhere: again after twice the span, then four times; the user says something, once again', async () => {
    const { w, id, answer, quiets } = await still();
    await w.tick(0);
    await w.tick(QUIET);
    expect(quiets().map((q) => q.content.count)).toEqual([1]);
    await answer();
    await w.tick(0);
    await w.tick(2 * QUIET - 1);
    expect(quiets()).toHaveLength(1);
    await w.tick(1);
    expect(quiets().map((q) => q.content.count)).toEqual([1, 2]);
    await answer();
    await w.tick(0);
    await w.tick(4 * QUIET);
    expect(quiets().map((q) => q.content.count)).toEqual([1, 2, 3]);
    await answer();
    w.say(id, 'Anything left?');
    await w.settle();
    await w.tick(0);
    await answer();
    await w.tick(0);
    await w.tick(QUIET - 1);
    expect(quiets()).toHaveLength(3);
    await w.tick(1);
    expect(quiets().map((q) => q.content.count)).toEqual([1, 2, 3, 1]);
  });

  it('rounds while the Router is working on it keep the count: still twice the span after it is done', async () => {
    const { w, id, answer, quiets } = await still();
    await w.tick(0);
    await w.tick(QUIET);
    expect(quiets()).toHaveLength(1);
    await w.tick(MIN);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', quietCount: 1 });
    await answer();
    await w.tick(0);
    await w.tick(2 * QUIET - 1);
    expect(quiets()).toHaveLength(1);
    await w.tick(1);
    expect(quiets().map((q) => q.content.count)).toEqual([1, 2]);
  });

  it('a Router that called a tool when woken (its own turn) is no stir', async () => {
    const { w, router, quiets } = await still();
    await w.tick(0);
    await w.tick(QUIET);
    router.play({ calls: [{ tool: 'read_status' }, { tool: 'list', args: { what: 'tasks' } }] });
    await w.settle();
    await w.tick(0);
    await w.tick(QUIET);
    expect(quiets()).toHaveLength(1);
    await w.tick(QUIET);
    expect(quiets()).toHaveLength(2);
  });

  it('no Task not done: never; its counts cleared', async () => {
    const { w, id, call, quiets } = await still();
    await w.tick(0);
    for (const task of ['T1', 'T2']) expect(call('drop_task', { id: task }).ok).toBe(true);
    await w.tick(10 * QUIET);
    expect(quiets()).toEqual([]);
    expect(w.coordinator(id)).toMatchObject({ quietCount: 0, quietNextAt: null, quietEntry: null });
  });

  // Each makes one of the eight hold (with the one it brings along: a Question for a Worker is open too).
  const holds: [string, (s: Awaited<ReturnType<typeof still>>) => Promise<void>][] = [
    ['a Worker working', async (s) => void (await s.worker())],
    [
      'a Worker waiting for the system (a usage limit)',
      async (s) => {
        const { sessionId, input } = await s.worker();
        s.w.device.emit(sessionId, claude.rateLimit(new Date(s.w.clock.at + 600 * MIN)));
        s.w.device.emitAll(sessionId, claude.turn({ inputs: [input], end: 'usage_limit' }).slice(2));
        await s.w.settle();
        await s.answer();
        expect(s.w.coordinators.worker(s.id, name)!.state?.state).toBe('waiting_system');
      },
    ],
    [
      'a Worker waiting for the user (a Question for it)',
      async (s) => {
        const { finish } = await s.worker();
        await finish();
        await s.answer();
        expect(s.call('ask_user', { questions: [question], for_worker: name }).ok).toBe(true);
        await s.w.settle();
        expect(s.w.coordinators.worker(s.id, name)!.state?.state).toBe('waiting_user');
      },
    ],
    ['a Question open', async (s) => void expect(s.call('ask_user', { questions: [question] }).ok).toBe(true)],
    [
      'a reminder not due',
      async (s) =>
        void insertReminder(s.w.db, {
          coordinatorId: s.id,
          dueAt: '2026-12-09T10:00:00.000Z',
          text: 'CI',
          createdAt: '2026-12-01T10:00:00.000Z',
        }),
    ],
    [
      'the Router waiting (for its device)',
      async (s) => {
        s.w.say(s.id, 'One more thing');
        await s.w.settle();
        s.router.waiting(s.router.unplayed()[0]!, 'device_offline', 1);
        await s.w.settle();
        expect(s.w.coordinator(s.id).routerState).toBe('waiting');
      },
    ],
    [
      'words for the Router waiting for their attachments',
      async (s) => {
        s.device.hold('deliver');
        s.w.coordinators.say(s.id, 'See this', { attachments: [s.files.keep(s.id, 'a.md', 'bytes')] });
        await s.w.settle();
        expect(s.w.coordinator(s.id).routerState).toBe('idle');
      },
    ],
    [
      "a Worker's reply on its way",
      async (s) => {
        const { finish } = await s.worker();
        s.w.hold();
        await finish();
        expect(s.w.coordinators.worker(s.id, name)).toMatchObject({ state: { state: 'idle' }, replyInFlight: true });
      },
    ],
  ];

  it.each(holds)('the ball somewhere (%s): never woken', async (_, make) => {
    const s = await still();
    await make(s);
    await s.w.tick(0);
    for (let i = 0; i < 6; i++) await s.w.tick(QUIET);
    expect(s.quiets()).toEqual([]);
  });

  it('words dropped for their attachments: no hold', async () => {
    const s = await still();
    s.device.fail('deliver', 'invalid_request');
    s.w.coordinators.say(s.id, 'See this', { attachments: [s.files.keep(s.id, 'a.md', 'bytes')] });
    await s.w.settle();
    await s.w.tick(0);
    await s.w.tick(QUIET);
    expect(s.quiets()).toHaveLength(1);
  });

  it('words cancelled before the Router had them: no stir, the count goes on', async () => {
    const { w, id, answer, quiets } = await still();
    await w.tick(0);
    await w.tick(QUIET);
    expect(quiets().map((q) => q.content.count)).toEqual([1]);
    // Said while the Router is on the quiet record, and cancelled before its reply.
    w.coordinators.cancelMessage(id, w.say(id, 'Never mind'));
    await answer();
    await w.tick(0);
    await w.tick(2 * QUIET);
    expect(quiets().map((q) => q.content.count)).toEqual([1, 2]);
  });

  it("a Worker's reply on its way: not woken; in, and handled, and still nothing: from once the span", async () => {
    const s = await still();
    const { finish } = await s.worker(null);
    s.w.hold();
    await finish();
    await s.w.tick(3 * QUIET);
    expect(s.quiets()).toEqual([]);
    expect(s.call('archive_worker', { name }).ok).toBe(true);
    await s.w.release();
    await s.answer();
    await s.w.tick(0);
    await s.w.tick(QUIET - 1);
    expect(s.quiets()).toEqual([]);
    await s.w.tick(1);
    expect(s.quiets()).toHaveLength(1);
  });

  it("a dead session's turn on its way holds nothing: its events may never come", async () => {
    const s = await still();
    const { sessionId, finish } = await s.worker();
    s.w.hold();
    await finish();
    changeFacts(s.w.host.sessions!, (_, sid) => (sid === sessionId ? { dead: true, status: 'ended' } : {}));
    expect(s.w.coordinators.worker(s.id, name)).toMatchObject({ state: { state: 'error' }, replyInFlight: false });
    await s.w.tick(0);
    await s.w.tick(QUIET);
    expect(s.quiets()).toHaveLength(1);
  });

  // Review B2 of the spec: the first quiet spell, the user says something four seconds before it is due and
  // the Router answers in three. However often the clock looks, nobody is woken when it was due; once, a span
  // after the Router was done (from the round that first sees it quiet again: within one tick).
  it.each([1_000, MIN])(
    'a whole turn just before the first span is over (a round every %d ms): once, a span after it',
    async (every) => {
      // Two coarse ticks per span also keep the one-second case to 360 database rounds.
      const span = 2 * MIN;
      const { w, id, router, quiets } = await still({ quietMs: span });
      const start = w.clock.at;
      await w.tick(0);
      // Rounds on the grid start + k * every, whatever happens between them.
      let next = start + every;
      const until = async (t: number) => {
        while (next <= t) {
          await w.tick(next - w.clock.at);
          next += every;
        }
        w.clock.advance(t - w.clock.at);
      };
      await until(start + span - 4_000);
      w.say(id, 'Is T2 next?');
      await w.settle();
      await until(start + span - 1_000);
      router.play({});
      await w.settle();
      const done = w.clock.at;
      await until(start + 3 * span);
      await w.tick(0);
      const at = quiets().map((q) => Date.parse(q.at) - done);
      expect(at).toHaveLength(1);
      expect(at[0]).toBeGreaterThanOrEqual(span);
      expect(at[0]).toBeLessThanOrEqual(span + every);
    },
  );
});
