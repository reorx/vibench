import { it, expect } from '@vibench/test-kit';
import { claude, fail } from '@vibench/sessions/testing';
import { btwQuestion } from '../src/components/btw.ts';
import { crdNotices } from '../src/schema.ts';
import { changeFacts } from './support/facts.ts';
import { directWorld, MIN, SETTLE } from './support/direct.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { fc } from './support/property.ts';

it('only strips the command at the beginning, including its separator', () => {
  for (const text of ['/btwx', ' /btw why', '/btw?', '/btw/']) expect(btwQuestion(text)).toBeNull();
  expect(btwQuestion('/btw')).toBe('');
  fc.assert(
    fc.property(
      fc.tuple(fc.constantFrom('b', 'B'), fc.constantFrom('t', 'T'), fc.constantFrom('w', 'W')),
      fc.array(fc.constantFrom(' ', '\t', '\n', '\u3000'), { minLength: 1 }),
      fc.string(),
      (letters, spaces, rest) => {
        const cmd = '/' + letters.join('');
        expect(btwQuestion(cmd + spaces.join('') + rest)).toBe(rest.trimStart());
        expect(btwQuestion(cmd + 'x' + rest)).toBeNull();
      },
    ),
  );
});

async function world() {
  const files = new FakeFiles();
  const device = new FakeDeviceFiles();
  const t = await directWorld({ files, deviceFiles: device });
  const { w, id } = t;
  const worker = (name = 'btw') => w.coordinators.worker(id, name)!;
  const session = (name = 'btw') => worker(name).sessions.at(-1)!.sessionId;
  const ask = (text = 'why?', name = 'btw') =>
    w.coordinators.say(id, text, { to: name, via: 'session', takenOver: false });
  const up = async (name = 'btw') => {
    await w.settle();
    const sessionId = session(name);
    await w.started(id, { sessionId });
    return sessionId;
  };
  return { ...t, files, device, worker, session, up, ask };
}

it('validates before creating anything, and allows a one-off choice when the default is unavailable', async () => {
  const { w, id, worker } = await world();
  const model = { agent: 'codex' as const, model: 'test', effort: 'high' };
  expect(() => w.say(id, '/btw   ')).toThrow('请在 /btw 后写上要问的问题。');
  expect(() => w.coordinators.say(id, '/BTW x', { refs: [{ to: 'A1-1', text: 'note' }] })).toThrow('对文件的意见');
  expect(() => w.coordinators.say(id, '/btw x', { to: 'notes' })).toThrow();
  expect(() => w.coordinators.say(id, '/btwx', { model })).toThrow();
  w.host.agentCatalog = () => ({ claude: false, codex: { test: ['high'] } });
  expect(() => w.say(id, '/btw why')).toThrow('Worker 的默认模型现在用不了');
  expect(() => w.coordinators.say(id, '/btw why', { model: { ...model, model: 'missing' } })).toThrow();
  w.coordinators.say(id, '/btw why', { model });
  expect(worker()).toMatchObject(model);
});

it('answers concurrently during a batch, without a wake, and attaches only completed answers to the next batch', async () => {
  const { w, id, up, entry, worker, router, attempts, answer, turnEnds } = await world();
  w.say(id, 'normal');
  await w.settle();
  const before = attempts();
  const seq = w.coordinators.say(id, '/BtW /test  ', { refs: [{ to: 'E:1' }] });
  const second = w.say(id, '/btw second');
  expect(entry(seq)).toMatchObject({ expects: null, to: 'btw', content: { btw: true, text: '/BtW /test  ' } });
  expect(worker()).toMatchObject({ role: 'btw', readOnly: true, fullContext: false, agent: 'claude' });
  const first = await up();
  const next = await up('btw-2');
  expect(w.runner.of('start', first)[0]!.payload).toMatchObject({
    builtinTools: 'all',
    loadSettings: true,
    interactive: false,
    claudeTools: { without: ['Workflow', 'ScheduleWakeup', 'ListAgents', 'Edit', 'Write', 'NotebookEdit'] },
  });
  const input = w.inputs(id, first)[0]!;
  expect(input.text).toContain("## The user's question\n/test  ");
  expect(input.text).toContain('Start');
  expect(w.sessions.input(first, input.inputId)?.origin).toBe('coordinator_btw');
  expect(w.call(id, 'read_status', {}, first).ok).toBe(true);
  for (const name of ['message_worker', 'notify_router', 'propose_questions', 'create_task', 'comment_issue'])
    expect(w.call(id, name, {}, first).ok).toBe(false);
  await w.turn(id, { sessionId: next, reply: 'earlier' });
  await answer();
  await w.turn(id, { sessionId: first, reply: 'later' });
  expect(attempts()).toBe(before);
  expect(
    turnEnds()
      .slice(-2)
      .map((e) => [e.expects, e.content.btw]),
  ).toEqual([
    ['info', { asked: ['E:' + second] }],
    ['info', { asked: ['E:' + seq] }],
  ]);
  expect(
    w.db
      .select()
      .from(crdNotices)
      .all()
      .filter((n) => 'worker' in n.payload && n.payload.worker === 'btw'),
  ).toHaveLength(1);
  // Kept for the next batch, yet nothing the page has waiting.
  expect(w.coordinators.threadState(id).pendingCount).toBe(0);
  w.say(id, 'next');
  await w.settle();
  const text = router.unplayed()[0]!.text;
  expect(text).toContain('nothing to do or to answer');
  expect(text).toContain('Question: /test  ');
  expect(text.indexOf('earlier')).toBeLessThan(text.indexOf('later'));
});

it('lets the Router read the full answer after the batch has clipped it', async () => {
  const { w, id, up, router, turnEnds } = await world();
  w.say(id, '/btw long');
  const sessionId = await up();
  expect(
    w.coordinators
      .toolsFor({ coordinatorId: id, sessionId })
      .map((t) => t.name)
      .sort(),
  ).toEqual(['list', 'read', 'read_status', 'search', 'submit_artifact']);
  await w.turn(id, { sessionId, reply: 'x'.repeat(6500) + 'tail-marker' });
  w.say(id, 'next');
  await w.settle();
  const text = router.unplayed()[0]!.text;
  const ref = 'E:' + turnEnds().at(-1)!.seq;
  expect(text).toContain('Read ' + ref);
  expect(text).not.toContain('tail-marker');
  expect(JSON.stringify(w.call(id, 'read', { id: ref }))).toContain('tail-marker');
});

it('keeps a follow-up pending when the current turn consumed only the original input', async () => {
  const { w, id, up, ask, turnEnds } = await world();
  const first = w.say(id, '/btw first');
  const sessionId = await up();
  const firstId = w.inputs(id, sessionId)[0]!.inputId;
  w.device.emitAll(sessionId, claude.taken(firstId));
  await w.settle();
  const second = ask('second');
  await w.settle();
  await w.turn(id, { sessionId, inputs: [firstId], reply: 'one' });
  expect(turnEnds().at(-1)!.content.btw).toEqual({ asked: ['E:' + first] });
  await w.turn(id, { sessionId, reply: 'two' });
  expect(turnEnds().at(-1)!.content.btw).toEqual({ asked: ['E:' + second] });
});

it('can show an artifact without making the Router ask for review', async () => {
  const { w, id, up, device, answer, records, turnEnds, attempts } = await world();
  w.say(id, '/btw show the diagram');
  const sessionId = await up();
  device.write('/work/app/facts.md', '# Facts');
  const result = await w.coordinators.callToolAsync({ coordinatorId: id, sessionId }, 'submit_artifact', {
    kind: 'other',
    path: 'facts.md',
    title: 'Facts',
    for_user: 'Check diagram',
  });
  expect(result.ok).toBe(true);
  const before = attempts();
  await w.turn(id, { sessionId, reply: 'see diagram' });
  expect(turnEnds().at(-1)!.content.artifacts).toMatchObject([{ id: 'A1-1' }]);
  expect(attempts()).toBe(before);
  w.say(id, 'next');
  await w.settle();
  await answer();
  expect(records('review_reminder')).toEqual([]);
  await w.tick(61 * MIN);
  expect(records('file_check')).toEqual([]);
});

it('reports a failed delivery immediately, only for the affected input', async () => {
  const { w, id, up, ask, entry, records, attempts } = await world();
  const before = attempts();
  w.say(id, '/btw first');
  const sessionId = await up();
  const second = ask('second');
  await w.settle();
  const input = entry(second).inputId!;
  await w.inject(sessionId, 'input_failed', {
    at: w.clock.now().toISOString(),
    input,
    error: { code: 'gone', message: 'not sent' },
  });
  expect(records('btw_failed')).toMatchObject([
    { expects: null, content: { reason: 'dead', error: 'not sent', asked: ['E:' + second] } },
  ]);
  expect(attempts()).toBe(before);
});

it('ignores a late turn after ending and reopening the Coordinator', async () => {
  const { w, id, up, records, attempts, turnEnds } = await world();
  w.say(id, '/btw first');
  const sessionId = await up();
  const input = w.inputs(id, sessionId)[0]!.inputId;
  w.coordinators.end(id);
  w.coordinators.reopen(id);
  await w.settle();
  const before = attempts();
  await w.inject(sessionId, 'turn_ended', {
    at: w.clock.now().toISOString(),
    turn: 1,
    inputs: [input],
    inferred: [],
    unattributed: [],
    outcome: 'completed',
    error: null,
    reply: 'late',
    hasReply: true,
    contextUsage: null,
    backgroundTasks: 0,
    git: null,
    compact: false,
  });
  expect(records('btw_failed')).toHaveLength(1);
  expect(turnEnds().some((entry) => entry.content.reply === 'late')).toBe(false);
  expect(attempts()).toBe(before);
});

it('does not retry a stopped Router', async () => {
  const { w, id, up, router, attempts } = await world();
  w.say(id, 'stop');
  await w.settle();
  router.play({ end: { failed: 'turn_error', sawTurnEnd: true } });
  await w.settle();
  const before = attempts();
  w.say(id, '/btw check');
  await w.turn(id, { sessionId: await up(), reply: 'ok' });
  expect(w.coordinator(id).routerState).toBe('stopped');
  expect(attempts()).toBe(before);
});

it('counts ten idle minutes from each latest reply, even across restart, and resumes in the same session', async () => {
  const { w, id, worker, ask, up, session, attempts, records, turnEnds } = await world();
  const before = attempts();
  w.say(id, '/btw first');
  w.say(id, '/btw other');
  const first = await up();
  await w.turn(id, { sessionId: first, reply: 'one' });
  await w.turn(id, { sessionId: await up('btw-2'), reply: 'two' });
  await w.tick(SETTLE);
  await w.tick(9 * MIN - SETTLE);
  expect(worker().status).toBe('active');
  expect(() => w.coordinators.takeOver(id, 'btw')).toThrow();
  expect(() => w.coordinators.handBack(id, 'btw', false)).toThrow();
  const follow = ask();
  await w.settle();
  await w.turn(id, { sessionId: first, reply: 'three' });
  expect(turnEnds().at(-1)!.content.btw).toEqual({ asked: ['E:' + follow] });
  await w.tick(SETTLE);
  w.restart();
  await w.settle();
  await w.tick(MIN + 1);
  expect(worker('btw-2').status).toBe('archived');
  expect(worker().status).toBe('active');
  await w.tick(9 * MIN);
  expect(worker().status).toBe('archived');
  ask('remember?');
  await w.settle();
  expect(worker().status).toBe('active');
  expect(session()).toBe(first);
  expect(records('worker_archived')).toHaveLength(0);
  expect(records('worker_reactivated')).toHaveLength(0);
  expect(attempts()).toBe(before);
});

it('keeps an upload from blocking normal messages, wraps the delivered question, and retires cancelled starts', async () => {
  const { w, id, files, device, worker, up, router } = await world();
  device.hold('deliver');
  const send = () => w.coordinators.say(id, '/btw read', { attachments: [files.keep(id, 'file.txt', 'words')] });
  send();
  const cancelled = send();
  const sessionId = await up();
  await up('btw-2');
  w.say(id, 'ordinary');
  await w.settle();
  expect(router.unplayed()).toHaveLength(1);
  await w.tick(11 * MIN);
  expect(worker().status).toBe('active');
  w.coordinators.cancelMessage(id, cancelled);
  expect(worker('btw-2').status).toBe('archived');
  device.release('deliver');
  await w.settle();
  expect(w.inputs(id, sessionId)[0]!.text).toContain("## The user's question\nread");
  expect(w.inputs(id, sessionId)[0]!.text).toContain('file.txt');
});

it('waits for background work before counting idle minutes', async () => {
  const { w, id, up, worker } = await world();
  w.say(id, '/btw files');
  const sessionId = await up();
  await w.turn(id, { sessionId, background: 1 });
  await w.tick(11 * MIN);
  expect(worker().status).toBe('active');
  w.device.emit(sessionId, claude.background(0));
  await w.settle();
  await w.tick(SETTLE);
  await w.tick(11 * MIN);
  expect(worker().status).toBe('archived');
});

it.each([1, 26])('waits only for automatically resuming quota (%i hours)', async (hours) => {
  const { w, id, up, worker, turnEnds, attempts } = await world();
  const before = attempts();
  const seq = w.say(id, '/btw quota');
  const sessionId = await up();
  w.device.emit(sessionId, claude.rateLimit(new Date(w.clock.now().getTime() + hours * 60 * MIN)));
  await w.turn(id, { sessionId, end: 'usage_limit' });
  expect(turnEnds().at(-1)).toMatchObject({ expects: null });
  expect(turnEnds().at(-1)!.content.btw).toEqual(hours === 1 ? undefined : { asked: ['E:' + seq] });
  await w.tick(11 * MIN);
  expect(worker().status).toBe(hours === 1 ? 'active' : 'archived');
  expect(attempts()).toBe(before);
});

it('keeps interruptions and manual archives private', async () => {
  const { w, id, up, turnEnds, attempts } = await world();
  const before = attempts();
  const seq = w.say(id, '/btw check');
  const sessionId = await up();
  w.device.emitAll(sessionId, claude.taken(w.inputs(id, sessionId)[0]!.inputId));
  await w.settle();
  w.coordinators.interruptWorker(id, 'btw');
  await w.turn(id, { sessionId, end: 'interrupted' });
  expect(turnEnds().at(-1)).toMatchObject({ expects: null, content: { btw: { asked: ['E:' + seq] } } });
  w.coordinators.archiveWorker(id, 'btw');
  await w.settle();
  expect(attempts()).toBe(before);
});

it.each(['start_failed', 'dead', 'ended'])('closes pending questions once on %s', async (reason) => {
  const { w, id, worker, session, records, attempts } = await world();
  const before = attempts();
  if (reason === 'start_failed') w.runner.next('start', fail('cwd_not_found', 'gone'));
  const seq = w.say(id, '/btw question');
  await w.settle();
  if (reason === 'ended') {
    w.coordinators.end(id);
    expect(() => w.say(id, '/btw closed')).toThrow();
  } else if (reason === 'dead') {
    const lost = session();
    changeFacts(w.host.sessions!, (_, sid) =>
      sid === lost ? { dead: true, status: 'ended', working: false, recovering: false } : {},
    );
    await w.inject(lost, 'recovery_failed', {
      at: w.clock.now().toISOString(),
      reason: 'start_failed',
      retryable: false,
      inputs: [],
      error: { code: 'device_store_lost' },
    });
  }
  await w.tick(1);
  expect(records('btw_failed')).toMatchObject([{ expects: null, to: null, content: { reason, asked: ['E:' + seq] } }]);
  expect(worker().status).toBe('archived');
  expect(worker().sessions).toHaveLength(1);
  expect(attempts()).toBe(before);
  if (reason === 'ended') {
    w.coordinators.reopen(id);
    w.say(id, '/btw again');
    expect(worker('btw-2').status).toBe('active');
  }
});
