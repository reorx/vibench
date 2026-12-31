import { fullOverview } from './support/overview.ts';
import type {
  CoordinatorEntryResponse,
  CoordinatorMessageResponse,
  CoordinatorThreadPageVNext,
  CoordinatorUpdatedEvent,
  CoordinatorWorkerActionResponse,
  CoordinatorWorkerItemsResponse,
  CoordinatorWorkerItemsResponseVNext,
} from '@vibench/http';
import { asReplicaItems, DEFAULTS, type SessionEvent } from '@vibench/sessions';
import { and, eq } from 'drizzle-orm';
import { expect, it } from '@vibench/test-kit';
import { coordinatorProject, started } from './support/coordinator.ts';
import { loadFixture } from './support/fixtures.ts';
import { startTestServer, type TestServer, waitFor } from './support/harness.ts';

const workerName = 'builder';
const error = (status: number, code: string) => ({ status, body: { error: { code } } });

async function setup(testServer?: TestServer, advisor = false) {
  const { server, dispatcher, project, host, coordinators, user } = await coordinatorProject(testServer);
  if (advisor) {
    dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
      modifiedAt: new Date().toISOString(),
      bytes: new TextEncoder().encode(
        'roles: [{name: advisor, description: Advice, read_only: true, full_context: true}]',
      ),
    });
  }
  const id = await host.create(project.id, user);
  const path = `/api/coordinators/${id}`;
  const api = server.api;
  const text = '  Start the Router.\n';
  expect(await api.post(`${path}/messages`, { text })).toMatchObject({
    status: 201,
    body: {
      rev: expect.any(Number),
      entry: { kind: 'user.message', to: 'router', expects: 'reply', content: { text } },
    },
  });
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  const call = (tool: string, args: unknown) =>
    coordinators.callTool({ coordinatorId: id, sessionId: router }, tool, args);
  expect(call('open_worker', { name: workerName, message: 'Begin' }).ok).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  await started(dispatcher, worker);
  const firstInput = (await dispatcher.waitForCommand('session.send', 1)).payload;
  const say = (body: Record<string, unknown>) => api.post<CoordinatorMessageResponse>(`${path}/messages`, body);
  const action = (name: 'interrupt' | 'hand-back' | 'take-over' | 'archive', who = workerName) =>
    api.post<CoordinatorWorkerActionResponse>(
      `${path}/workers/${who}/${name}`,
      name === 'hand-back' ? { summary: true } : undefined,
    );
  const detail = async () => (await fullOverview(api, path)).body;
  const thread = async () => (await api.get<CoordinatorThreadPageVNext>(`${path}/thread`)).body.entries;
  const turnEnds = async (...inputs: (string | undefined)[]) => {
    expect(inputs).toEqual(inputs.map(() => expect.any(String)));
    const { payload } = loadFixture<Extract<SessionEvent, { name: 'session.message' }>>('event.session.message.result');
    const event = dispatcher.emitMessage(worker, { ...payload.message, user_message_uuids: inputs });
    await dispatcher.waitForAck(worker, event.seq);
  };
  const settle = async () => {
    server.clock.advance(DEFAULTS.settleMs + 1);
    dispatcher.tick(server.clock.now());
    await waitFor(() => server.runtime.agentSessions.sessions.get(worker)?.busySince === null, 'the Worker settled');
  };
  const items = async () =>
    (await api.get<CoordinatorWorkerItemsResponse>(`${path}/workers/${workerName}/items`)).body.items;
  return {
    server,
    dispatcher,
    id,
    path,
    worker,
    firstInput,
    call,
    say,
    action,
    detail,
    thread,
    turnEnds,
    settle,
    items,
  };
}

it('names the Task that needs another implementer before the user can archive its Worker', async () => {
  const { action, call, detail } = await setup();
  expect(call('create_task', { title: 'Check', content: 'Check this.' }).ok).toBe(true);
  expect(call('message_worker', { task: 'T1', name: workerName, message: 'Check this.' }).ok).toBe(true);
  expect(await action('archive')).toMatchObject({
    status: 409,
    body: {
      error: { code: 'coordinator_worker_last_implementer', message: expect.stringContaining('T1 的唯一执行者') },
    },
  });
  expect((await detail()).workers[0]?.status).toBe('active');
});

it('archives a Worker from the page and returns a wake-up event only once', async () => {
  const { action, detail, thread, server, path } = await setup();
  expect(await action('archive', 'missing')).toMatchObject(error(404, 'not_found'));
  const result = await action('archive');
  expect(result).toMatchObject({
    status: 200,
    body: {
      rev: expect.any(Number),
      entry: {
        kind: 'system.event',
        expects: 'act',
        to: 'router',
        links: [workerName],
        content: { event: 'worker_archived', worker: workerName },
      },
    },
  });
  expect((await detail()).workers[0]?.status).toBe('archived');
  expect(await action('archive')).toMatchObject(error(409, 'coordinator_worker_archived'));
  expect(
    (await thread()).filter((e) => e.kind === 'system.event' && e.content.event === 'worker_archived'),
  ).toHaveLength(1);
  await server.api.post(`${path}/end`);
  expect(await action('archive')).toMatchObject(error(409, 'coordinator_ended'));
});

it('patches Worker display, publishes the changed registration and rejects invalid edits', async () => {
  const { server, path, detail, call, id, turnEnds, firstInput, settle } = await setup();
  const target = `${path}/workers/${workerName}`;
  const { api } = server;
  for (const body of [{}, { pinned: 1 }, { color: 'red' }, { other: true }])
    expect(await api.patch(target, body)).toMatchObject(error(400, 'invalid_request'));
  expect(await api.patch(`${path}/workers/missing`, { pinned: true })).toMatchObject(error(404, 'not_found'));
  const updates: CoordinatorUpdatedEvent[] = [];
  const unsubscribe = server.runtime.bus.subscribe((event) => {
    if (event.type === 'coordinator.updated' && event.summary.id === id) updates.push(event);
  });
  const change = await api.patch(target, { pinned: true, color: 'teal' });
  expect(change).toMatchObject({ status: 200, body: { worker: { pinnedAt: expect.any(String), color: 'teal' } } });
  await waitFor(() => updates.length > 0, 'Worker display push');
  unsubscribe();
  expect((await detail()).workers[0]).toEqual(change.body.worker);
  await turnEnds(firstInput.inputId);
  await settle();
  expect(call('archive_worker', { name: workerName }).ok).toBe(true);
  expect(await api.patch(target, { pinned: true })).toMatchObject(error(409, 'worker_archived'));
  expect(await api.patch(target, { color: null })).toMatchObject({ body: { worker: { pinnedAt: null, color: null } } });
});

it('serves direct talk, a request to interrupt and a hand-back with their Thread entries and Worker observations', async () => {
  const pending = new Set<() => void>();
  const flush = () => {
    for (const callback of [...pending]) {
      pending.delete(callback);
      callback();
    }
  };
  const testServer = await startTestServer({}, undefined, {
    coordinatorPushSchedule: (callback) => {
      pending.add(callback);
      return () => {
        pending.delete(callback);
      };
    },
  });
  const {
    server,
    dispatcher,
    id,
    path,
    worker,
    firstInput,
    call,
    say,
    action,
    detail,
    thread,
    turnEnds,
    settle,
    items,
  } = await setup(testServer);
  expect(
    call('ask_user', {
      for_worker: workerName,
      questions: [
        { question: 'Which?', impact: 'Work waits.', options: [{ name: 'A' }, { name: 'B' }], recommend: 'A' },
      ],
    }).ok,
  ).toBe(true);
  flush();
  const updates: CoordinatorUpdatedEvent[] = [];
  const unsubscribe = server.runtime.bus.subscribe((event) => {
    if (event.type === 'coordinator.updated' && event.summary.id === id) updates.push(event);
  });
  const expectUpdate = (rev: number) => {
    flush();
    const emitted = updates.splice(0);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.rev).toBeGreaterThan(rev);
  };
  try {
    const text = '  @unknown Use A.\n';
    expect(await action('take-over')).toMatchObject({
      status: 200,
      body: { entry: { content: { event: 'taken_over' } } },
    });
    expect(await action('take-over')).toMatchObject(error(409, 'coordinator_worker_taken_over'));
    expect(await say({ text, to: workerName, via: 'session', takenOver: false })).toMatchObject(
      error(409, 'coordinator_takeover_changed'),
    );
    const spoken = await say({ text, to: workerName, via: 'session', takenOver: true });
    expect(spoken).toMatchObject({
      status: 201,
      body: {
        rev: expect.any(Number),
        entry: { kind: 'user.message', to: workerName, expects: null, content: { text, via: 'session' } },
      },
    });
    expectUpdate(spoken.body.rev);
    // Which of the Worker's sessions the words went into: the Thread's link opens that one, not the current one.
    expect(spoken.body.entry.inputSession).toEqual({ n: 1, id: worker });
    expect((await thread()).find((entry) => entry.to === 'router')?.inputSession).toBeNull();
    const directInput = (await dispatcher.waitForCommand('session.send', 2)).payload;
    expect(directInput).toMatchObject({ sessionId: worker, text });
    const directItem = await waitFor(async () =>
      (await items()).find((item) => item.kind === 'user_message' && item.text === text),
    );
    expect(directItem).not.toHaveProperty('origin');
    expect((await detail()).workerStates).toMatchObject([
      { name: workerName, takeover: { talked: true }, takeoverAsked: true, interruptible: true },
    ]);
    expect((await detail()).questions).toMatchObject([{ status: 'cancelled', cancelledBy: 'system' }]);
    expect(await thread()).toContainEqual(
      expect.objectContaining({
        kind: 'system.event',
        content: { event: 'questions_cancelled', worker: workerName, questions: ['Q1'] },
      }),
    );

    const interrupted = await action('interrupt');
    expect(interrupted).toMatchObject({
      status: 200,
      body: {
        rev: expect.any(Number),
        entry: { kind: 'system.event', expects: 'info', content: { event: 'interrupt_requested', worker: workerName } },
      },
    });
    expect((await dispatcher.waitForCommand('session.interrupt')).payload.sessionId).toBe(worker);
    expectUpdate(interrupted.body.rev);

    // A normal turn result may win the race with the interrupt. Its outcome comes from the result.
    await turnEnds(firstInput.inputId, directInput.inputId);
    await settle();
    expect((await detail()).workerStates).toMatchObject([
      {
        name: workerName,
        takeover: { talked: true },
        takeoverAsked: true,
        interruptible: false,
        state: { state: 'waiting_user', waitingFor: 'conversation' },
      },
    ]);
    expect(await thread()).toContainEqual(
      expect.objectContaining({
        kind: 'worker.turn_end',
        content: expect.objectContaining({ outcome: 'completed', userTalked: true }),
      }),
    );

    const handedBack = await action('hand-back');
    expect(handedBack).toMatchObject({
      status: 200,
      body: {
        rev: expect.any(Number),
        entry: { kind: 'system.event', expects: 'info', content: { event: 'handed_back', worker: workerName } },
      },
    });
    expectUpdate(handedBack.body.rev);
    expect((await dispatcher.waitForCommand('session.send', 3)).payload.sessionId).toBe(worker);
    expect((await detail()).workerStates).toMatchObject([{ takeover: null }]);
    await waitFor(
      async () =>
        (await items()).some((item) => item.kind === 'user_message' && item.origin === 'coordinator_handback'),
      'the hand-back input in the Worker session',
    );

    const entries = await thread();
    for (const { entry } of [spoken.body, interrupted.body, handedBack.body]) {
      expect(entries).toContainEqual(entry);
      const fetched = await server.api.get<CoordinatorEntryResponse>(`${path}/thread/${entry.seq}`);
      expect(fetched.body.entry).toEqual(entry);
    }
    expect(await action('hand-back')).toMatchObject(error(409, 'coordinator_nothing_to_hand_back'));
    expect(await thread()).toEqual(entries);
  } finally {
    unsubscribe();
  }
});

it('validates message options, keeps refused uploads, and reactivates only an explicitly addressed Worker', async () => {
  const { server, path, worker, call, say, action, detail, thread } = await setup();
  const entries = await thread();
  for (const fields of [
    { via: 'session' },
    { reactivate: false },
    { to: workerName, via: 'router' },
    { to: workerName, reactivate: 'true' },
  ]) {
    expect(await say({ text: 'Hi', ...fields })).toMatchObject(error(400, 'invalid_request'));
  }
  expect(await say({ text: 'Hi', to: 'missing' })).toMatchObject(error(404, 'not_found'));
  for (const name of ['interrupt', 'hand-back'] as const) {
    expect(await action(name, 'missing')).toMatchObject(error(404, 'not_found'));
    expect(await server.anonymous().post(`${path}/workers/${workerName}/${name}`)).toMatchObject(
      error(401, 'unauthorized'),
    );
  }
  const uploadFile = async () => {
    const uploaded = await fetch(`${server.url}/api/attachments?name=notes.txt`, {
      method: 'POST',
      headers: { ...server.api.headers(), 'content-type': 'application/octet-stream' },
      body: 'notes',
    });
    expect(uploaded.status).toBe(201);
    return ((await uploaded.json()) as { upload: { id: string } }).upload.id;
  };
  const attachment = await uploadFile();
  expect(await thread()).toEqual(entries);

  expect(call('archive_worker', { name: workerName }).ok).toBe(true);
  const archived = await detail();
  expect(archived.workers).toMatchObject([{ status: 'archived', archivedAt: expect.any(String) }]);
  expect(archived.workerStates).toMatchObject([{ takeover: null, interruptible: false }]);
  const before = await thread();
  expect(await say({ text: 'Hi', to: workerName })).toMatchObject(error(409, 'coordinator_worker_archived'));
  expect(await say({ text: '@builder Hi', attachments: [attachment] })).toMatchObject(
    error(409, 'coordinator_worker_archived'),
  );
  expect(await action('interrupt')).toMatchObject(error(409, 'coordinator_worker_not_working'));
  expect(await action('hand-back')).toMatchObject(error(409, 'coordinator_nothing_to_hand_back'));
  expect(await thread()).toEqual(before);

  const reactivated = await say({
    text: '  ',
    to: workerName,
    via: 'session',
    takenOver: false,
    reactivate: true,
    attachments: [attachment],
  });
  expect(reactivated).toMatchObject({
    status: 201,
    body: {
      entry: {
        to: workerName,
        content: { text: '  ', via: 'session' },
        inputSession: null,
        placement: { held: 'attachments' },
        attachments: [{ name: 'notes.txt', delivered: false }],
      },
    },
  });
  expect((await detail()).workers).toMatchObject([
    { status: 'active', archivedAt: null, currentSession: { id: worker } },
  ]);
  expect(await thread()).toContainEqual(
    expect.objectContaining({
      kind: 'system.event',
      content: { event: 'worker_reactivated', worker: workerName },
    }),
  );

  const mention = '@builder Continue with A.\n';
  expect(await say({ text: mention, attachments: [await uploadFile()] })).toMatchObject({
    status: 201,
    body: {
      entry: {
        to: workerName,
        expects: 'info',
        content: { text: mention },
        placement: { held: 'attachments' },
        attachments: [{ name: 'notes.txt', delivered: false }],
      },
    },
  });
  expect(await say({ text: 'Reuse', attachments: [attachment] })).toMatchObject(error(409, 'attachments_invalid'));

  expect((await server.api.post(`${path}/end`)).status).toBe(200);
  expect(await say({ text: 'Hi', to: workerName, via: 'session', takenOver: false, reactivate: true })).toMatchObject(
    error(409, 'coordinator_ended'),
  );
  expect(await action('interrupt')).toMatchObject(error(409, 'coordinator_ended'));
  expect(await action('hand-back')).toMatchObject(error(409, 'coordinator_ended'));
});

it('explains an idle or background-only interruption without sending a command', async () => {
  const { dispatcher, worker, firstInput, action, detail, thread, turnEnds, settle } = await setup();
  await turnEnds(firstInput.inputId);
  await settle();
  const before = await thread();
  expect((await detail()).workerStates).toMatchObject([{ interruptible: false, state: { state: 'idle' } }]);
  const idle = await action('interrupt');
  expect(idle).toMatchObject(error(409, 'coordinator_worker_not_working'));
  expect(idle.body).toMatchObject({ error: { message: expect.stringContaining('not working') } });

  const tasks = dispatcher.emit('event.session.message.background-tasks', { sessionId: worker });
  await dispatcher.waitForAck(worker, tasks.seq);
  const background = await action('interrupt');
  expect(background).toMatchObject(error(409, 'coordinator_worker_not_working'));
  expect(background.body).toMatchObject({
    error: { message: expect.stringContaining('only its background tasks are running') },
  });
  expect(dispatcher.commandsNamed('session.interrupt')).toEqual([]);
  expect(await thread()).toEqual(before);
});

it('refuses speech and hand-back while the Worker has exited and its last turn is still on its way', async () => {
  const { dispatcher, worker, firstInput, say, action, detail, thread, turnEnds } = await setup();
  expect((await action('take-over')).status).toBe(200);
  expect((await say({ text: 'Talk to me', to: workerName, via: 'session', takenOver: true })).status).toBe(201);
  const directInput = (await dispatcher.waitForCommand('session.send', 2)).payload;
  const releaseGit = dispatcher.hold('repo.status');
  try {
    await turnEnds(firstInput.inputId, directInput.inputId);
    const exited = dispatcher.emit('event.session.ended.failed', { sessionId: worker });
    await dispatcher.waitForAck(worker, exited.seq);
    const before = await thread();
    expect(await say({ text: 'Again', to: workerName, via: 'session', takenOver: true })).toMatchObject(
      error(409, 'coordinator_worker_settling'),
    );
    expect(await action('hand-back')).toMatchObject(error(409, 'coordinator_worker_settling'));
    expect(await thread()).toEqual(before);
    expect((await detail()).workerStates).toMatchObject([{ takeover: { talked: true }, takeoverAsked: true }]);
    expect(dispatcher.commandsNamed('session.send')).toHaveLength(3);
  } finally {
    releaseGit();
  }
});

it('two sessions of one Worker: each read on its own by its number, the current one without a number', async () => {
  const { server, dispatcher, path, call, say } = await setup(undefined, true);
  const api = server.api;
  expect(
    call('open_worker', {
      name: 'helper',
      message: 'Look around.',
      role: 'advisor',
      agent: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'high',
    }).ok,
  ).toBe(true);
  const first = (await dispatcher.waitForCommand('session.start', 2)).payload.sessionId;
  await started(dispatcher, first, { effort: 'xhigh' });
  const observe = async () => (await fullOverview(api, path)).body.workerStates.find((w) => w.name === 'helper')!;
  expect((await observe()).observedEffort).toBe('xhigh');
  const firstInput = (await dispatcher.waitForCommand('session.send', 2)).payload;
  // Its turn ended and the session settled: free, so the next words go to a new session.
  const { payload } = loadFixture<Extract<SessionEvent, { name: 'session.message' }>>('event.session.message.result');
  await dispatcher.waitForAck(
    first,
    dispatcher.emitMessage(first, { ...payload.message, user_message_uuids: [firstInput.inputId] }).seq,
  );
  server.clock.advance(DEFAULTS.settleMs + 1);
  dispatcher.tick(server.clock.now());
  await waitFor(() => server.runtime.agentSessions.sessions.get(first)?.busySince === null, 'the advisor settled');
  expect((await api.post(`${path}/workers/helper/switch-session`)).status).toBe(200);
  expect((await say({ text: 'Go on.', to: 'helper', via: 'session', takenOver: false })).status).toBe(201);
  const second = (await dispatcher.waitForCommand('session.start', 3)).payload.sessionId;
  expect((await observe()).observedEffort).toBeNull();
  await started(dispatcher, second, { effort: 'medium' });
  expect((await observe()).observedEffort).toBe('medium');
  const secondInput = (await dispatcher.waitForCommand('session.send', 3)).payload;
  await dispatcher.waitForAck(second, dispatcher.emit('event.session.message.assistant', { sessionId: second }).seq);
  const overview = (await fullOverview(api, path)).body;
  expect(overview.workerStates.find(({ name }) => name === 'helper')?.lastActivityAt).toBe(
    server.runtime.agentSessions.sessions.get(second)!.lastOutputAt,
  );
  // The device numbers items of all its sessions in one run; the replica keys them by session and number. Two devices
  // may well number two items alike: the earlier session is given one with the number the later one's text has.
  const db = server.runtime.db;
  const text = db
    .select()
    .from(asReplicaItems)
    .where(and(eq(asReplicaItems.sessionId, second), eq(asReplicaItems.kind, 'assistant_text')))
    .get()!;
  const stamp = '2026-12-14T00:00:00.000Z';
  db.insert(asReplicaItems)
    .values({
      sessionId: first,
      id: text.id,
      kind: 'assistant_text',
      data: { kind: 'assistant_text', text: 'Said in the first.' },
      createdAt: stamp,
      updatedAt: stamp,
    })
    .run();
  const read = async (n?: number) =>
    (await api.get<CoordinatorWorkerItemsResponseVNext>(`${path}/workers/helper/items${n ? `?session=${n}` : ''}`))
      .body;
  const inFirst = await read(1);
  const inSecond = await read(2);
  expect(inFirst.sessionId).toBe(first);
  expect(inSecond.sessionId).toBe(second);
  expect(await read()).toEqual(inSecond);
  const sameId = (page: CoordinatorWorkerItemsResponseVNext) => page.items.find((item) => item.id === text.id);
  expect(sameId(inFirst)).toMatchObject({ sessionId: first, text: 'Said in the first.' });
  expect(sameId(inSecond)).toMatchObject({ sessionId: second, text: (text.data as { text: string }).text });
  expect(
    inFirst.items.every((item) => item.sessionId === first) &&
      inSecond.items.every((item) => item.sessionId === second),
  ).toBe(true);
  for (const [sessionId, said] of [
    [first, 'Said in the first.'],
    [second, (text.data as { text: string }).text],
  ] as const)
    expect(
      (await api.get<{ item: { text: string } }>(`/api/sessions/${sessionId}/items/${text.id}`)).body.item.text,
    ).toBe(said);
});
