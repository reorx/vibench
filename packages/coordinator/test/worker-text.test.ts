import { configureAdvisor } from './support/advisor.ts';
import { it, expect } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { crdAssignments, crdWorkers } from '../src/schema.ts';
import { workerComposer } from '../src/composer/first-input.ts';
import { directWorld, NAME } from './support/direct.ts';
import {
  workerRoleDefinition,
  workerAppend,
  workerRecovery,
  workerMessage,
  workerTurnText,
  workerEventText,
  sessionSwitchedText,
  switchRequestedText,
  workerSwitchInput,
  workRefusalText,
} from '@vibench/prompts';
import { seam } from './support/world.ts';
import { currentSession } from '../src/workers/sessions.ts';
it('sends the name, role method, current workers, whole task and verbatim instruction', async () => {
  const w = await seam();
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'start');
  await w.settle();
  await w.started(id);
  expect(w.call(id, 'create_task', { title: 'first', content: 'full task body' }).ok).toBe(true);
  for (const [name, role] of [
    ['other', undefined],
    ['guide', 'advisor'],
  ] as const) {
    expect(
      w.call(id, 'open_worker', {
        name,
        role,
        message: '  hello\n  ',
        task: role ? 'T1' : undefined,
      }).ok,
    ).toBe(true);
    const sessionId = currentSession(w.db, id, name)!.sessionId;
    await w.settle();
    await w.started(id, { sessionId });
    await expect(w.inputs(id, sessionId)[0]!.text).toMatchFileSnapshot('./messages/worker-' + name + '.txt');
  }
  const sent = w.coordinators.worker(id, 'guide')!.sessions[0]!.sessionId;
  expect(w.inputs(id, sent)[0]!.text).toContain('full task body');
  const sid = w.coordinators.worker(id, 'other')!.sessions[0]!.sessionId;
  const sessions = w.host.sessions!;
  const input = sessions.input;
  for (const delivery of ['first', 'unknown', 'failed', 'missing'] as const) {
    const message = 'Dispatch: ' + delivery;
    if (delivery !== 'first') {
      sessions.input = (...args) => {
        const record = input(...args);
        return record && delivery !== 'missing' ? { ...record, delivery } : undefined;
      };
    }
    expect(w.call(id, 'message_worker', { name: 'other', message, task: 'T1' }).ok).toBe(true);
    await w.settle();
    const text = w.inputs(id, sid).at(-1)!.text;
    expect(text).toContain(message);
    expect(text).toContain('T1: first');
    expect(text).not.toContain('full task body');
  }
  sessions.input = input;
  w.device.emitAll(sid, claude.taken(w.inputs(id, sid).at(-1)!.inputId));
  await w.settle();
  const before = w.db.select().from(crdAssignments).all();
  expect(before.filter((row) => row.worker === 'other')).toHaveLength(4);
  const args = { name: 'other', task: 'T1', message: '  Continue.\n  ' };
  for (let i = 0; i < 2; i++) {
    expect(w.call(id, 'message_worker', args).ok).toBe(true);
    await w.settle();
    expect(w.thread(id).at(-1)).toMatchObject({ content: { args }, links: ['other', 'T1'] });
  }
  expect(
    w
      .inputs(id, sid)
      .slice(-2)
      .map((input) => input.text),
  ).toEqual([args.message, args.message]);
  expect(w.db.select().from(crdAssignments).all()).toEqual(before);
  for (const [sessionId, name, advisor] of [
    [sent, 'guide', true],
    [sid, 'other', false],
  ] as const) {
    const start = w.runner.of('start', sessionId)[0]!.payload;
    expect(start).toMatchObject({
      builtinTools: advisor ? 'read_bash_write' : 'all',
      ...(!advisor && { claudeTools: { without: ['Workflow', 'ScheduleWakeup', 'ListAgents'] } }),
      loadSettings: true,
      interactive: false,
      mcpStrict: advisor,
      mcpServers: [
        expect.objectContaining({ name: 'coordinator', url: expect.stringContaining('/worker?name=' + name) }),
      ],
    });
    expect(JSON.stringify(start)).toContain('/mcp/' + id + '/worker?name=' + name + (advisor ? '&role=advisor' : ''));
    await expect(
      JSON.stringify(w.coordinators.toolsFor({ coordinatorId: id, sessionId }), null, 2) + '\n',
    ).toMatchFileSnapshot('./messages/worker-tools-' + name + '.json');
  }
});
it('keeps explicit assignments for blank messages, competing Tasks and switching back, even after completion', async () => {
  const t = await directWorld({ task: true });
  const { w, id } = t;
  const send = async (task: string, message: string) => {
    expect(w.call(id, 'message_worker', { name: NAME, task, message }).ok).toBe(true);
    await t.reply('Received.');
    return t.lastInput().text;
  };
  expect(await send('T1', 'Already started.')).toBe('Already started.');
  expect(await send('T1', ' \n ')).toContain('T1: Translate');
  expect(w.call(id, 'create_task', { title: 'Edit', content: 'Edit it.' }).ok).toBe(true);
  expect(await send('T2', 'Edit.')).toContain('T2: Edit');
  expect(await send('T2', 'Which task?')).toContain('T2: Edit');
  expect(w.call(id, 'set_task_status', { id: 'T2', status: 'done', approval_entry: 'E:1' }).ok).toBe(true);
  expect(await send('T1', 'Back.')).toContain('T1: Translate');
  expect(w.call(id, 'message_worker', { name: NAME, task: 'T99', message: 'Missing.' }).ok).toBe(false);
  expect(await send('T1', 'Finish.')).toBe('Finish.');
  expect(
    w.db
      .select()
      .from(crdAssignments)
      .orderBy(crdAssignments.entry)
      .all()
      .map((a) => a.task),
  ).toEqual([1, 1, 2, 2, 1]);
});
it('assigns the Task being verified on every independent check', async () => {
  const { w, id } = await directWorld({ task: true });
  const args = { name: 'checker', task: 'T1', message: 'Verify.' };
  expect(w.call(id, 'open_worker', { ...args, role: 'verify' }).ok).toBe(true);
  const sessionId = currentSession(w.db, id, args.name)!.sessionId;
  await w.settle();
  await w.started(id, { sessionId });
  w.device.emitAll(sessionId, claude.taken(w.inputs(id, sessionId)[0]!.inputId));
  await w.settle();
  expect(w.call(id, 'message_worker', args).ok).toBe(true);
  await w.settle();
  expect(w.inputs(id, sessionId).at(-1)!.text).toContain('T1: Translate');
  expect(
    w.db
      .select()
      .from(crdAssignments)
      .all()
      .filter((a) => a.worker === args.name),
  ).toHaveLength(2);
});
it('gives an advisor Write and its answer directory only when the host has one', async () => {
  for (const noPlanDir of [false, true]) {
    const w = await seam({ noPlanDir });
    const id = w.create();
    configureAdvisor(w, id);
    w.say(id, 'start');
    await w.settle();
    await w.started(id);
    expect(w.call(id, 'open_worker', { name: 'download-planning', role: 'advisor', message: 'plan it' }).ok).toBe(true);
    const sessionId = currentSession(w.db, id, 'download-planning')!.sessionId;
    await w.settle();
    await w.started(id, { sessionId });
    const start = w.runner.of('start', sessionId)[0]!.payload as { builtinTools: string; systemAppend?: string };
    const dir = `/vb/coordinators/${id}/plans`;
    expect(start.builtinTools).toBe(noPlanDir ? 'read_bash' : 'read_bash_write');
    expect(JSON.stringify(start).includes(dir)).toBe(!noPlanDir);
    expect(w.inputs(id, sessionId)[0]!.text.includes(dir)).toBe(!noPlanDir);
  }
});
it('only Workers with a session CLI get the terminal fallback instructions', async () => {
  const w = await seam();
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  await w.started(id);
  expect(w.call(id, 'open_worker', { name: 'helper', message: 'go' }).ok).toBe(true);
  const worker = w.db.select().from(crdWorkers).get()!;
  for (const available of [true, false]) {
    const { launch } = workerComposer(w.db, id, { cliAvailable: () => available }).launch(worker);
    expect(launch.systemAppend.includes('VIBENCH_TERMINAL_ONLY')).toBe(available);
    expect(launch.cliEnv).toBe(available);
  }
});
it('locks down the appended role methods, automatic inputs, attached task and turn and event wording', async () => {
  const blocks = ['design', 'plan', 'execute', 'review', 'verify', null].map((role) =>
    workerAppend({ name: 'helper', role, ...workerRoleDefinition(role) }),
  );
  blocks.push(
    workerAppend({
      name: 'helper',
      role: 'advisor',
      readOnly: true,
      canWriteTasks: true,
      planDir: '/vb/coordinators/crd_1/plans',
    }),
    // A role the project named itself, with its own instructions.
    workerAppend({
      name: 'helper',
      role: 'my-coder',
      cliEnv: true,
      roleDescription: 'General code writing.',
      roleInstructions: 'Look at the page once.',
      canWriteTasks: false,
    }),
  );
  blocks.push(
    workerRecovery.resume.text,
    workerRecovery.resume.textWithLost,
    workerRecovery.continue.text,
    workerMessage('  go  ', { n: 3, title: 'Build', content: 'full content' }),
  );
  blocks.push(
    workerTurnText(
      'Reply',
      {
        outcome: 'completed',
        sessionNumber: 1,
        turn: 2,
        assigned: [{ n: 3, status: 'submitted' }],
        tasks: [],
        cwd: '/repo',
        git: { branch: 'main', head: 'abcdef', dirty: 1, headChanged: null },
        contextUsage: { percent: 10 },
        backgroundTasks: 2,
        inferred: [],
      },
      ['E:4'],
    ),
  );
  for (const event of [
    'start_failed',
    'ended',
    'recovered',
    'recovery_failed',
    'waiting',
    'resumed',
    'input_failed',
    'input_unknown',
  ])
    blocks.push(
      workerEventText(
        {
          event,
          workerSession: 's',
          returnsOnMessage: true,
          retryable: false,
          reason: 'failed',
          failed: ['E:3'],
          handed: ['E:4'],
          resendHanded: true,
          automatic: true,
          since: '10:00',
          wait: 'device_offline',
          lostTasks: 2,
          error: { message: 'sample' },
        },
        ['helper', 'E:3'],
      ),
    );
  blocks.push(
    workerEventText(
      {
        event: 'ended',
        returnsOnMessage: true,
        failed: ['E:3'],
        handed: ['E:4', 'E:5'],
        inHistory: ['E:4'],
        resendHanded: true,
      },
      ['helper', 'E:3', 'E:4', 'E:5'],
    ),
  );
  // 10a: a session switched for a new one, and how a new session's first input is put together.
  for (const reason of ['dead', 'requested', 'tokens', 'cache_expired'] as const)
    blocks.push(
      sessionSwitchedText(
        { who: 'helper', reason, from: 1, to: 2, ...(reason === 'dead' ? { error: { message: 'sample' } } : {}) },
        ['helper'],
      ),
    );
  blocks.push(sessionSwitchedText({ who: 'router', reason: 'tokens', from: 2, to: 3 }));
  // Walkthrough fixes A2: the user's request for a new Router session, as the tools read it.
  blocks.push(switchRequestedText());
  blocks.push(workerSwitchInput('<brief>', []), workerSwitchInput('<brief>', ['  first as sent  ', 'second']));
  await expect(blocks.join('\n\n---\n\n')).toMatchFileSnapshot('./messages/worker-words.txt');
});

it('locks down the fault records and refusal when the Worker reaches its failure cap', async () => {
  const records = [
    { event: 'start_failed', failStreak: 1, error: { message: 'Directory missing' } },
    {
      event: 'ended',
      failStreak: 3,
      reason: 'failed',
      error: { exitCode: 137 },
      failed: ['E:2'],
      handed: ['E:3', 'E:4'],
      inHistory: ['E:3'],
      resendHanded: true,
    },
    {
      event: 'recovery_failed',
      failStreak: 3,
      reason: 'start_failed',
      retryable: false,
      error: { code: 'cwd_not_found' },
    },
  ];
  const blocks = records.map((record) => workerEventText(record, ['helper']));
  blocks.push(workRefusalText({ kind: 'worker_failing', name: 'helper', failStreak: 3, error: { exitCode: 137 } }));
  blocks.push(workRefusalText({ kind: 'worker_settling' }));
  blocks.push(workRefusalText({ kind: 'worker_input_pending' }));
  // KI-158: the first record for the Router after such refusals names them.
  blocks.push(
    workerEventText({ event: 'ended', reason: 'failed', returnsOnMessage: true, settlingRefused: ['E:7', 'E:9'] }, [
      'helper',
    ]),
    sessionSwitchedText({ who: 'helper', reason: 'dead', from: 1, to: 2, settlingRefused: ['E:7'] }, ['helper']),
    workerTurnText('Done.', { outcome: 'completed', sessionNumber: 1, turn: 2, settlingRefused: ['E:7'] }, ['E:5']),
  );
  await expect(blocks.join('\n\n---\n\n')).toMatchFileSnapshot('./messages/worker-failure-words.txt');
});
