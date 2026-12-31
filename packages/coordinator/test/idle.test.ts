import { configureAdvisor } from './support/advisor.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { insertEntry, setIdleReminded } from '../src/store.ts';
import type { WorkerIdleContent } from '../src/types.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam, type WorldOptions } from './support/world.ts';

// Idle Workers (kb/plans/coordinator/clocks-and-recovery.md「时钟」「空闲」, B3; criterion 13): one idle past
// idleRemindMs, every turn it ended in the Thread, is recorded once a spell. A spell starts when
// it went idle, when a Question asked for it was settled, or when the coordinator was reopened.

const MIN = 60_000;
const IDLE = 10 * MIN;
/** The sessions package's settle: a Worker is idle this long after its turn ends (its idle counts from the end). */
const SETTLE = 3_000;
const name = 'builder';
const question = {
  question: 'Which database?',
  impact: 'The schema waits.',
  options: [{ name: 'sqlite' }, { name: 'postgres' }],
  recommend: 'sqlite',
};

/** A Worker that did its first turn (the Router has read it) and is idle since. The other clocks are far away. */
async function idle(options: WorldOptions = {}, role?: 'advisor', tasks: string[] = []) {
  const router = new ScriptedRouter();
  const w = await seam(
    {
      clockEveryMs: 0,
      idleRemindMs: IDLE,
      stallSilentMs: 1_000 * MIN,
      stallTurnMs: 1_000 * MIN,
      quietMs: 1_000 * MIN,
      questionRemindMs: 1_000 * MIN,
      taskCheckMs: 1_000 * MIN,
      ...options,
    },
    router,
  );
  const id = w.create();
  if (role) configureAdvisor(w, id);
  w.say(id, 'Start');
  await w.settle();
  for (const title of tasks) expect(w.call(id, 'create_task', { title, content: title }).ok).toBe(true);
  const task = tasks.length ? { task: 'T1' } : {};
  expect(w.call(id, 'open_worker', { name, message: 'Build it.', ...(role ? { role } : {}), ...task }).ok).toBe(true);
  const answer = async () => {
    for (const sent of router.unplayed()) router.play({}, sent);
    await w.settle();
  };
  await answer();
  const worker = () => w.coordinators.worker(id, name)!;
  const sessionId = worker().sessions[0]!.sessionId;
  await w.started(id, { sessionId });
  const input = w.inputs(id, sessionId)[0]!.inputId;
  const ended = w.clock.now().toISOString();
  const idles = () =>
    w
      .thread(id)
      .filter((entry) => entry.content.event === 'worker_idle')
      .map((entry) => ({ ...entry, content: entry.content as unknown as WorkerIdleContent }));
  return { w, id, router, sessionId, input, ended, worker, idles, answer };
}

/** The Worker's turn ends on the device and its event is handed over. */
async function finish(world: Awaited<ReturnType<typeof idle>>) {
  const { w, sessionId, input, answer } = world;
  w.device.emitAll(sessionId, claude.turn({ inputs: [input], reply: 'Done.' }));
  await w.settle();
  await w.tick(SETTLE);
  await answer();
}

it('keeps the settled reply across idle housekeeping, blank, failed and late turns', async () => {
  const world = await idle();
  const { w, id, router, answer } = world;
  const candidate = () => w.coordinators.get(id)!.settledReply;
  expect(candidate()).toBeNull();
  await finish(world);
  const last = w.thread(id).at(-1)!;
  const expected = { seq: last.seq, at: last.at, preview: 'done' };
  expect(candidate()).toEqual(expected);
  await w.tick(IDLE + 1);
  expect(world.idles()).toHaveLength(1);
  await answer();
  expect(candidate()).toEqual(expected);
  w.say(id, 'More');
  await w.settle();
  router.play({ end: { replied: '  ' } });
  await w.settle();
  w.say(id, 'Again');
  await w.settle();
  const failed = router.play({ end: { failed: 'turn_error', sawTurnEnd: true } });
  router.play({ end: { replied: 'too late' } }, failed);
  await w.settle();
  expect(candidate()).toEqual(expected);
});

it.each(['conversation_idle', 'worker_idle'] as const)('ignores %s even after the Worker is free', async (event) => {
  const world = await idle();
  const { w, id, router } = world;
  await finish(world);
  const prior = w.coordinators.get(id)!.settledReply;
  expect(prior).not.toBeNull();
  const at = w.clock.now().toISOString();
  // Replay a reminder with no remaining waiting_user state to mask the batch-only exclusion.
  const record = {
    at,
    kind: 'system.event' as const,
    from: 'system',
    to: null,
    links: [name],
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  };
  if (event === 'worker_idle') {
    insertEntry(w.db, id, { ...record, expects: 'info', content: { event: 'handed_back', worker: name } });
  }
  const seq = insertEntry(w.db, id, {
    ...record,
    expects: 'act',
    content: { event, worker: name, since: world.ended, tasks: [] },
  });
  await w.tick(1);
  const sent = router.play({ end: { replied: 'Housekeeping only' } });
  expect(w.coordinators.entry(id, seq)!.inBatch).toBe(sent.batch);
  if (event === 'worker_idle') expect(w.coordinators.entry(id, seq - 1)!.inBatch).toBe(sent.batch);
  expect(w.coordinators.get(id)!.settledReply).toEqual(prior);
});

it('clips only the settled preview at 160 Unicode code points', async () => {
  const router = new ScriptedRouter();
  const w = await seam({}, router);
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  const reply = '🪵'.repeat(161) + '。下一句。';
  router.play({ end: { replied: reply } });
  expect(w.coordinators.get(id)!.settledReply?.preview).toBe('🪵'.repeat(159) + '…');
  expect(w.thread(id).at(-1)!.content.reply).toBe(reply);
});

it('records only committed replies without outstanding Tasks, reminders or Questions', async () => {
  for (const blocker of ['task', 'reminder', 'question', 'none']) {
    const router = new ScriptedRouter();
    const w = await seam({}, router);
    const id = w.create();
    w.say(id, 'Start');
    await w.settle();
    if (blocker === 'task') expect(w.call(id, 'create_task', { title: 'Build', content: 'Build' }).ok).toBe(true);
    if (blocker === 'reminder') expect(w.call(id, 'set_reminder', { after_minutes: 60, text: 'Review' }).ok).toBe(true);
    if (blocker === 'question') expect(w.call(id, 'ask_user', { questions: [question] }).ok).toBe(true);
    router.play({ rollback: true });
    expect(w.coordinators.get(id)!.settledReply).toBeNull();
    router.play();
    await w.settle();
    const last = w.thread(id).at(-1)!;
    expect(w.coordinators.get(id)!.settledReply).toEqual(
      blocker === 'none' ? { seq: last.seq, at: last.at, preview: 'done' } : null,
    );
  }
});

describe('the idle clock', () => {
  it.each([undefined, 'advisor'] as const)(
    'idle past the line (%s): the Router told once; kept, never again',
    async (role) => {
      const world = await idle({}, role);
      const { w, id, worker, idles, ended, answer, router } = world;
      await finish(world);
      const baseline = router.sent.length;
      expect(worker().state).toMatchObject({ state: 'idle', since: ended });
      await w.tick(IDLE - SETTLE);
      expect(idles()).toEqual([]);
      await w.tick(1);
      expect(idles()).toHaveLength(1);
      const [told] = idles();
      expect(told).toMatchObject({
        from: 'system',
        expects: 'act',
        links: [name],
        content: { event: 'worker_idle', worker: name, since: ended, tasks: [] },
      });
      expect(told!.inBatch).not.toBeNull();
      await answer();
      expect(w.coordinators.worker(id, name)!.idleRemindedFor).toBe(ended);
      for (let hour = 0; hour < 5; hour++) {
        await w.tick(60 * MIN);
        await answer();
      }
      expect(idles()).toHaveLength(1);
      expect(router.sent).toHaveLength(baseline + 1);
    },
  );

  it('shows idle with an unfinished Task only on the Thread, even after another batch', async () => {
    const world = await idle({}, undefined, ['Build']);
    const { w, id, router, ended, idles, worker } = world;
    await finish(world);
    expect(w.coordinators.tasks(id)[0]!.status).toBe('doing');
    const baseline = router.sent.length;
    await w.tick(IDLE + 1);
    await w.tick(3 * IDLE);
    expect(idles()).toMatchObject([
      {
        expects: null,
        inBatch: null,
        links: [name, 'T1'],
        content: { since: ended, tasks: ['T1'] },
      },
    ]);
    expect(worker().idleRemindedFor).toBe(ended);
    expect(router.sent).toHaveLength(baseline);
    w.say(id, 'What is next?');
    await w.settle();
    expect(router.sent).toHaveLength(baseline + 1);
    const sent = router.sent.at(-1)!;
    expect(idles()[0]!.inBatch).toBeNull();
    expect(sent.text).not.toContain('has been idle for');
    const list = w.call(id, 'list', { what: 'entries' });
    expect(list.ok && list.text).toContain('What is next?');
    expect(list.ok && list.text).not.toContain('has been idle for');
    expect(w.call(id, 'read', { id: 'E:' + idles()[0]!.seq }).ok).toBe(false);
    expect(sent.text).toContain('What is next?');
  });

  it.each(['done', 'dropped'] as const)('waits a full interval after the last Task is %s', async (status) => {
    const world = await idle({}, undefined, ['Build']);
    const { w, id, idles, router, ended } = world;
    await finish(world);
    await w.tick(IDLE + 1);
    w.say(id, 'Close the Task.');
    await w.settle();
    const reply = 'E:' + w.thread(id).find((entry) => entry.kind === 'worker.turn_end')!.seq;
    const result =
      status === 'done'
        ? w.call(id, 'set_task_status', { id: 'T1', status, approval_entry: reply })
        : w.call(id, 'drop_task', { id: 'T1' });
    expect(result.ok).toBe(true);
    const closed = w.clock.now().toISOString();
    await world.answer();
    const baseline = router.sent.length;
    await w.tick(0);
    await w.tick(IDLE);
    expect(idles()).toHaveLength(1);
    expect(router.sent).toHaveLength(baseline);
    await w.tick(1);
    expect(idles().map((e) => [e.expects, e.content.since])).toEqual([
      [null, ended],
      ['act', closed],
    ]);
    expect(router.sent).toHaveLength(baseline + 1);
  });

  it('does not repeat an idle spell already reported before the upgrade', async () => {
    const world = await idle({}, undefined, ['Build']);
    await finish(world);
    setIdleReminded(world.w.db, world.id, name, world.ended);
    await world.w.tick(10 * IDLE);
    expect(world.idles()).toEqual([]);
  });

  it('five idle Workers with Tasks and an open Question add no turns in 100 minutes', async () => {
    const world = await idle({ quietMs: 8 * MIN }, undefined, ['One', 'Two', 'Three', 'Four', 'Five']);
    const { w, id, router, idles } = world;
    await finish(world);
    for (let n = 2; n <= 5; n++) {
      const worker = 'builder' + n;
      expect(w.call(id, 'open_worker', { name: worker, message: 'Build it.', task: 'T' + n }).ok).toBe(true);
      const sessionId = w.coordinators.worker(id, worker)!.sessions[0]!.sessionId;
      await w.started(id, { sessionId });
      await finish({ ...world, sessionId, input: w.inputs(id, sessionId)[0]!.inputId });
    }
    expect(w.call(id, 'ask_user', { questions: [question] }).ok).toBe(true);
    await w.settle();
    const baseline = router.sent.length;
    for (let i = 0; i < 10; i++) await w.tick(IDLE);
    expect(router.sent).toHaveLength(baseline);
    expect(w.thread(id).some((entry) => entry.content.event === 'quiet')).toBe(false);
    expect(idles().map((e) => e.expects)).toEqual(Array(5).fill(null));
    expect(new Set(idles().map((e) => e.content.worker)).size).toBe(5);
  });

  it('lists the Tasks on its hands, not those done', async () => {
    const world = await idle({}, undefined, ['One', 'Two']);
    const { w, id, sessionId, idles } = world;
    await finish(world);
    const reply = 'E:' + w.thread(id).find((entry) => entry.kind === 'worker.turn_end')!.seq;
    expect(w.call(id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: reply }).ok).toBe(true);
    expect(w.call(id, 'message_worker', { name, message: 'Now the second.', task: 'T2' }).ok).toBe(true);
    await w.settle();
    await finish({ ...world, input: w.inputs(id, sessionId).at(-1)!.inputId });
    await w.tick(IDLE + 1);
    expect(idles().map((entry) => [entry.links, entry.content.tasks])).toEqual([[[name, 'T2'], ['T2']]]);
  });

  it('a Question asked for it, answered, and idle again past the line: told once more', async () => {
    const world = await idle();
    const { w, id, worker, idles, answer } = world;
    await finish(world);
    await w.tick(IDLE + 1);
    await answer();
    expect(idles()).toHaveLength(1);
    expect(w.call(id, 'ask_user', { questions: [question], for_worker: name }).ok).toBe(true);
    await w.settle();
    expect(worker().state?.state).toBe('waiting_user');
    await w.tick(3 * IDLE);
    await answer();
    expect(idles()).toHaveLength(1);
    const askedEntry = w.coordinators.questions(id)[0]!.askedEntry;
    w.coordinators.answerGroup(id, askedEntry, [{ n: 1, option: 'sqlite' }], 'alice');
    const answered = w.clock.now().toISOString();
    await w.settle();
    await answer();
    expect(worker().state?.state).toBe('idle');
    await w.tick(IDLE);
    expect(idles()).toHaveLength(1);
    await w.tick(1);
    expect(idles().map((entry) => entry.content.since)).toEqual([world.ended, answered]);
  });

  it('idle on the device, its last turn still held: not told, not marked; once it is in the Thread and still idle, told', async () => {
    const world = await idle();
    const { w, id, sessionId, input, worker, idles, ended } = world;
    w.hold();
    w.device.emitAll(sessionId, claude.turn({ inputs: [input], reply: 'Done.' }));
    await w.settle();
    await w.tick(SETTLE);
    expect(worker()).toMatchObject({ state: { state: 'idle', since: ended }, replyInFlight: true });
    await w.tick(3 * IDLE);
    expect(idles()).toEqual([]);
    expect(worker().idleRemindedFor).toBeNull();
    await w.release();
    expect(w.thread(id).some((entry) => entry.kind === 'worker.turn_end')).toBe(true);
    await w.tick(0);
    expect(idles().map((entry) => entry.content.since)).toEqual([ended]);
  });

  it('a reopened coordinator counts from the reopen: not told at once after days ended', async () => {
    const world = await idle();
    const { w, id, idles } = world;
    await finish(world);
    await w.tick(IDLE - MIN);
    w.coordinators.end(id);
    await w.tick(2 * 24 * 60 * MIN);
    w.coordinators.reopen(id);
    const reopened = w.clock.now().toISOString();
    await w.settle();
    await world.answer();
    await w.tick(IDLE);
    expect(idles()).toEqual([]);
    await w.tick(1);
    expect(idles().map((entry) => entry.content.since)).toEqual([reopened]);
  });

  it('released for being idle long (its process stopped): the same spell, not told again', async () => {
    const world = await idle({ idleTimeoutMs: 20 * MIN });
    const { w, sessionId, idles, answer } = world;
    await finish(world);
    await w.tick(IDLE + 1);
    await answer();
    expect(idles()).toHaveLength(1);
    for (let at = 0; at < 6; at++) {
      await w.tick(10 * MIN);
      await answer();
    }
    expect(w.runner.of('stop', sessionId).length).toBeGreaterThan(0);
    expect(idles()).toHaveLength(1);
  });
});
