import { fullOverview } from './support/overview.ts';
import { crdEntries, crdReminders } from '@vibench/coordinator';
import type { CoordinatorEntryVNext, CoordinatorTaskDetail, CoordinatorThreadPageVNext } from '@vibench/http';
import { expect, it } from '@vibench/test-kit';
import { loadConfig } from '../src/config.ts';
import { coordinatorProject, started } from './support/coordinator.ts';
import { startTestServer } from './support/harness.ts';

const root = '/api/coordinators';
const minute = 60_000;
const options = { agentSessions: { tickMs: 0 } };

it('returns only this Coordinator’s pending reminders in due order and drops one once it fires', async () => {
  const server = await startTestServer({}, undefined, options);
  server.clock.freeze();
  const { project, host, user, coordinators } = await coordinatorProject(server);
  const id = await host.create(project.id, user);
  const other = await host.create(project.id, user);
  const now = server.clock.now().getTime();
  const at = (minutes: number) => new Date(now + minutes * minute).toISOString();
  const reminder = { coordinatorId: id, dueAt: at(1), createdAt: at(0) };
  server.runtime.db
    .insert(crdReminders)
    .values([
      { ...reminder, n: 1, dueAt: at(3), text: 'Later', status: 'pending' },
      { ...reminder, n: 2, text: '  Earlier\n', status: 'pending' },
      { ...reminder, n: 3, text: 'Cancelled', status: 'cancelled', settledAt: at(0) },
      { ...reminder, n: 4, dueAt: at(-1), text: 'Already fired', status: 'fired', settledAt: at(0) },
      { ...reminder, coordinatorId: other, n: 1, text: 'Other Coordinator', status: 'pending' },
    ])
    .run();
  const path = `${root}/${id}`;
  const later = { id: 'R1', dueAt: at(3), text: 'Later', createdAt: at(0) };
  const initial = await fullOverview(server.api, path);
  expect(initial.status).toBe(200);
  expect(initial.body.reminders).toEqual([{ id: 'R2', dueAt: at(1), text: '  Earlier\n', createdAt: at(0) }, later]);

  server.clock.advance(minute);
  coordinators.tick();
  expect((await fullOverview(server.api, path)).body.reminders).toEqual([later]);
});

it.each([
  { label: 'default', value: undefined, silentMs: 12 * minute },
  { label: 'environment override', value: '{"stallSilentMs":1000}', silentMs: 1_000 },
])('projects a Worker’s stall at the $label threshold', async ({ value, silentMs }) => {
  const { coordinatorLimits } = loadConfig({ VIBENCH_AGENT_KEY: 'test', VIBENCH_COORDINATOR_LIMITS: value });
  const server = await startTestServer({ coordinatorLimits }, undefined, options);
  server.clock.freeze();
  const { dispatcher, project, host, user, coordinators } = await coordinatorProject(server);
  const id = await host.create(project.id, user);
  const path = `${root}/${id}`;
  expect((await server.api.post(`${path}/messages`, { text: 'Start' })).status).toBe(201);
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', {
      name: 'builder',
      message: 'Begin',
    }).ok,
  ).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  await started(dispatcher, worker);
  await dispatcher.waitForCommand('session.send', 1);
  const output = dispatcher.emit('event.session.message.assistant', { sessionId: worker });
  await dispatcher.waitForAck(worker, output.seq);
  const since = server.clock.now().toISOString();

  const observe = async () => (await fullOverview(server.api, path)).body.workerStates[0];
  server.clock.advance(silentMs);
  // Keep the device reachable across the clock jump without adding session output.
  await dispatcher.heartbeat();
  expect(await observe()).toMatchObject({
    name: 'builder',
    state: { state: 'working' },
    stalled: null,
    lastActivityAt: since,
  });
  server.clock.advance(1);
  expect(await observe()).toMatchObject({ stalled: { line: 'silent', since } });

  const nextOutput = dispatcher.emit('event.session.message.assistant', { sessionId: worker });
  await dispatcher.waitForAck(worker, nextOutput.seq);
  expect(await observe()).toMatchObject({ stalled: null, lastActivityAt: server.clock.now().toISOString() });
});

it('says until when the check of a Task or Flag is muted and why, no longer than that, and nothing else of the check', async () => {
  const server = await startTestServer({}, undefined, options);
  server.clock.freeze();
  const { dispatcher, project, host, user, coordinators } = await coordinatorProject(server);
  const id = await host.create(project.id, user);
  const path = `${root}/${id}`;
  expect((await server.api.post(`${path}/messages`, { text: 'Start' })).status).toBe(201);
  const sessionId = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, sessionId);
  await dispatcher.waitForCommand('session.send');
  const call = (tool: string, args: unknown) =>
    expect(coordinators.callTool({ coordinatorId: id, sessionId }, tool, args)).toMatchObject({ ok: true });
  for (const title of ['Build', 'Test']) call('create_task', { title, content: title });
  for (const title of ['Slow', 'Old']) call('open_flag', { title, impact: 'Later', blocking: false });
  call('mute_check', { id: 'T1', minutes: 60, reason: '等上游发版' });
  call('mute_check', { id: 'F1', minutes: 60, reason: '要等一周' });

  const until = new Date(server.clock.now().getTime() + 60 * minute).toISOString();
  const read = async () => {
    const { tasks, flags } = (await fullOverview(server.api, path)).body;
    const one = await server.api.get<CoordinatorTaskDetail>(`${path}/tasks/1`);
    expect(one.status).toBe(200);
    const rows = [...tasks, ...flags, one.body];
    for (const row of rows) expect(Object.keys(row).filter((key) => /^check/.test(key))).toEqual(['checkMute']);
    return rows.map(({ checkMute }) => checkMute);
  };
  const [task, flag] = [{ until, reason: '等上游发版' }, { until, reason: '要等一周' }];
  expect(await read()).toEqual([task, null, flag, null, task]);
  server.clock.advance(60 * minute);
  expect(await read()).toEqual([null, null, null, null, null]);
});

it('preserves all clock records in the Thread page and individual entries', async () => {
  const { server, project, host, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const at = server.clock.now().toISOString();
  const contents = [
    { event: 'reminder_due', reminders: [{ id: 'R1', text: 'Check CI', dueAt: at }] },
    {
      event: 'worker_stalled',
      worker: 'builder',
      session: 2,
      line: 'turn',
      count: 1,
      since: at,
      lastOutputAt: null,
      activity: 'Read',
      usedTokens: 4321,
      tasks: ['T1'],
      backgroundOnly: false,
    },
    {
      event: 'worker_wait_check',
      worker: 'builder',
      session: 2,
      count: 1,
      oldestSince: at,
      tasks: ['T1'],
      backgroundTaskDetails: [{ description: 'Wait for CI', startedAt: at, timedOut: false }],
    },
    { event: 'conversation_idle', worker: 'builder', since: at, tasks: [] },
    { event: 'worker_idle', worker: 'builder', since: at, tasks: ['T1'] },
    { event: 'quiet', count: 2, tasks: [{ id: 'T1', status: 'doing' }], workers: [{ name: 'builder', state: 'idle' }] },
    {
      event: 'task_check',
      tasks: [
        {
          id: 'T1',
          status: 'doing',
          since: at,
          count: 1,
          workers: [{ name: 'builder', state: 'waiting' }],
          assigned: true,
          dependsOn: ['T2'],
        },
      ],
    },
    {
      event: 'flag_check',
      everyMs: 10_800_000,
      flags: [{ id: 'F1', openedAt: at, updatedAt: at, stale: false, finished: [{ id: 'T2', status: 'done' }] }],
    },
    {
      event: 'file_check',
      everyMs: 3_600_000,
      files: [
        {
          id: 'A2-3',
          page: { kind: 'plan', done: 0, not_done: 0, not_checked: 0, needs_user: 1, planned: 2, unsure: 0, left_out: 1 },
          task: { id: 'T1', status: 'doing' },
          submittedAt: at,
          dealt: { id: 'A2-1', state: 'comments' },
        },
        { id: 'A5-1', page: null, task: null, submittedAt: at, dealt: null },
      ],
    },
  ] satisfies Extract<CoordinatorEntryVNext, { kind: 'system.event' }>['content'][];
  const records = contents.map((content, index) => ({
    coordinatorId: id,
    seq: index + 1,
    at,
    kind: 'system.event' as const,
    from: 'system',
    links: [],
    content,
  }));
  server.runtime.db.insert(crdEntries).values(records).run();
  const path = `${root}/${id}/thread`;
  const page = await server.api.get<CoordinatorThreadPageVNext>(path);
  expect(page.status).toBe(200);
  expect(page.body.entries.map(({ content }) => content)).toEqual(contents);
  for (const { seq, content } of records) {
    const response = await server.api.get(`${path}/${seq}`);
    expect(response.status).toBe(200);
    expect(response.body.entry).toMatchObject({ kind: 'system.event', seq });
    expect(response.body.entry.content).toEqual(content);
  }
});
