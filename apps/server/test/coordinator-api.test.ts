import { startedBy } from './support/engine.ts';
import { fullOverview } from './support/overview.ts';
import { gzipSync } from 'node:zlib';
import { API_VERSION } from '@vibench/connection/version';
import type {
  CoordinatorDetailVNext,
  CoordinatorOverviewRead,
  CoordinatorTaskDetail,
  CoordinatorQuestionGroupAnswerResponse,
  CoordinatorQuestionGroupDetail,
  CoordinatorSearchResponse,
  CoordinatorWorkerItemsResponseVNext,
  ItemPage,
  ItemWithDetail,
} from '@vibench/http';
import { openStream } from './support/stream.ts';
import { expect, it, onTestFinished } from '@vibench/test-kit';
import { coordinatorProject, deviceId, started } from './support/coordinator.ts';
import { agentEnvOf, createIssue, startTestServer, waitFor } from './support/harness.ts';

const root = '/api/coordinators';
const denied = (code: string, status = 403) => ({ status, body: { error: { code } } });

it('records only newer activity on an existing personal mark, leaving read progress alone', async () => {
  const { server, project, user, host } = await coordinatorProject();
  server.clock.freeze();
  const id = await host.create(project.id, user);
  const path = root + '/' + id;
  const put = (idleMs: unknown) => server.api.put(path + '/presence', { idleMs });
  const mark = () =>
    server.runtime.db.$client
      .prepare('SELECT seq, updated_at, active_at FROM crd_read_marks WHERE coordinator_id=? AND user=?')
      .get(id, user);
  for (const ms of [-1, 1.5, 600001, '1', null]) expect(await put(ms)).toMatchObject(denied('invalid_request', 400));
  expect(await server.api.put(root + '/missing/presence', { idleMs: 0 })).toMatchObject(denied('not_found', 404));
  expect(await put(0)).toMatchObject({ status: 200, body: {} });
  expect(mark()).toBeUndefined();
  await server.api.post(path + '/end', {});
  await server.api.post(path + '/reopen', {});
  await server.api.put(path + '/read', { seq: 1 });
  const before = mark();
  expect(before).toMatchObject({ seq: 1, active_at: null });
  server.clock.advance(3000);
  const active = server.clock.now().toISOString();
  server.clock.advance(1000);
  for (const ms of [1000, 600000]) {
    expect(await put(ms)).toMatchObject({ status: 200, body: {} });
    expect(mark()).toEqual({ ...before, active_at: active });
  }
  await put(0);
  expect(mark()).toEqual({ ...before, active_at: server.clock.now().toISOString() });
});

it('strictly accepts only seq and advances no revision or Router on an open Thread', async () => {
  const server = await startTestServer({}, undefined, { coordinatorPushSchedule: () => () => {} });
  const { host, project, user, dispatcher, coordinators } = await coordinatorProject(server);
  const id = await host.create(project.id, user);
  const path = root + '/' + id;
  await server.api.post(path + '/end', {});
  await server.api.post(path + '/reopen', {});
  const read = path + '/read';
  expect(await server.api.put(read, { seq: 1, extra: 1 })).toMatchObject(denied('invalid_request', 400));
  const before = (await fullOverview(server.api, path)).body;
  expect(before).toMatchObject({ summary: { state: 'open' }, readSeq: null, router: { state: 'idle' } });
  const changes: string[] = [];
  onTestFinished(coordinators.onChange((changed) => changes.push(changed)));
  expect(await server.api.put(read, { seq: 1 })).toMatchObject({ status: 200, body: { readSeq: 1 } });
  expect((await fullOverview(server.api, path)).body).toEqual({
    ...before,
    rev: before.rev + 1,
    readSeq: 1,
    summary: { ...before.summary, readSeq: 1 },
  });
  expect(changes).toEqual([]);
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(0);
  expect(dispatcher.commandsNamed('session.send')).toHaveLength(0);
});

it('shares a monotone read position across logins without changing the ended Thread or waking the Router', async () => {
  const { server, project, user, host, coordinators } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const path = root + '/' + id;
  const read = path + '/read';
  const second = server.anonymous();
  expect(await second.put(read, { seq: 1 })).toMatchObject(denied('unauthorized', 401));
  await second.login();
  expect(await second.put(root + '/missing/read', { seq: 1 })).toMatchObject(denied('not_found', 404));
  expect(await second.put(read, { seq: 1 })).toMatchObject(denied('invalid_request', 400));
  for (const action of ['end', 'reopen', 'end']) await server.api.post(path + '/' + action, {});
  const before = (await fullOverview(server.api, path)).body;
  expect(before.summary).toMatchObject({ readSeq: null, settledReply: null });
  const changes: string[] = [];
  onTestFinished(coordinators.onChange((changed) => changes.push(changed)));
  for (const seq of [null, '1', 0, -1, 1.5, 4])
    expect(await second.put(read, { seq })).toMatchObject(denied('invalid_request', 400));
  const results = await Promise.all([3, 1, 2].map((seq, i) => (i ? second : server.api).put(read, { seq })));
  expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
  expect((await second.put(read, { seq: 1 })).body).toEqual({ readSeq: 3 });
  expect((await server.api.get(root)).body.coordinators[0]).toEqual({ ...before.summary, readSeq: 3 });
  expect((await fullOverview(second, path)).body).toEqual({
    ...before,
    rev: expect.any(Number),
    readSeq: 3,
    summary: { ...before.summary, readSeq: 3 },
  });
  expect(host.detail(id, 'different-user').readSeq).toBeNull();
  expect(host.updated(id)?.summary.readSeq).toBeNull();
  expect(changes).toEqual([]);
});

it('serves one Question group in attention and one atomic answer in the Thread', async () => {
  const { server, dispatcher, project, host, coordinators, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const path = root + '/' + id;
  await server.api.post(path + '/messages', { text: 'go' });
  const sessionId = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, sessionId);
  await dispatcher.waitForCommand('session.send');
  const stream = await openStream(server);
  onTestFinished(() => stream.close());
  const input = {
    question: 'Which?',
    impact: 'Deploy waits.',
    options: [{ name: 'a', description: 'First' }, { name: 'b' }],
    recommend: 'a',
  };
  const caller = { coordinatorId: id, sessionId };
  const questions = [input, { ...input, question: 'Where?' }, { ...input, question: 'When?' }];
  expect(coordinators.callTool(caller, 'ask_user', { questions })).toMatchObject({ ok: true, text: 'Q1, Q2, Q3' });
  const detail = (await fullOverview(server.api, path)).body;
  const [q] = detail.questions;
  expect(q).toEqual({
    ...input,
    n: 1,
    askedEntry: 2,
    proposedEntry: null,
    links: [],
    sources: [],
    materials: [],
    about: { worker: null, task: null },
    forWorker: null,
    status: 'open',
    answer: null,
    answeredBy: null,
    cancelReason: null,
    cancelledBy: null,
    feedback: null,
    deputy: null,
    createdAt: expect.any(String),
    updatedAt: expect.any(String),
    statusSince: expect.any(String),
  });
  expect(detail.questions.map((q) => [q.n, q.askedEntry, q.status])).toEqual([
    [1, 2, 'open'],
    [2, 2, 'open'],
    [3, 2, 'open'],
  ]);
  const attention = [
    {
      kind: 'question',
      n: 1,
      count: 3,
      question: input.question,
      impact: input.impact,
      forWorker: null,
      askedEntry: 2,
      since: q!.createdAt,
    },
  ];
  expect(detail.summary.attention).toEqual(attention);
  expect(detail.summary.attentionCount).toBe(1);
  const opened = await stream.waitForEvent('coordinator.updated', (e) =>
    e.summary.attention.some(
      (item: CoordinatorDetailVNext['summary']['attention'][number]) => item.kind === 'question',
    ),
  );
  expect(opened.summary.attention).toEqual(attention);
  expect((await server.api.get(root)).body.coordinators[0].attention).toEqual(attention);
  const group = `${path}/question-groups/2`;
  const askedAt = coordinators.entry(id, 2)!.at;
  expect((await server.api.get<CoordinatorQuestionGroupDetail>(group)).body).toEqual({ askedAt, answer: null });
  for (const [path, code, status] of [
    [group.replace(/2$/, '3'), 'not_found', 404],
    [group.replace(/2$/, '1.5'), 'invalid_request', 400],
    [group.replace(id, 'missing'), 'not_found', 404],
  ] as const)
    expect(await server.api.get(path)).toMatchObject(denied(code, status));
  expect(await server.anonymous().get(group)).toMatchObject(denied('unauthorized', 401));
  const answer = `${group}/answer`;
  const cancel = `${group}/cancel`;
  expect(await server.anonymous().post(cancel, { numbers: [1] })).toMatchObject(denied('unauthorized', 401));
  for (const numbers of [[], [1, 1], [1, 4], [0], [1.5], [1, 2, 3, 4, 5, 6, 7]])
    expect(await server.api.post(cancel, { numbers })).toMatchObject(denied('invalid_request', 400));
  expect(await server.api.post(cancel, { numbers: [1], cancelledBy: 'router' })).toMatchObject(
    denied('invalid_request', 400),
  );
  expect(await server.api.post(`${path}/question-groups/99/cancel`, { numbers: [1] })).toMatchObject(
    denied('not_found', 404),
  );
  const one = (text: string) => ({ answers: [{ n: 2, text }] });
  expect(await server.anonymous().post(answer, one('denied'))).toMatchObject(denied('unauthorized', 401));
  for (const group of ['0', '1e0', '1.5'])
    expect(await server.api.post(`${path}/question-groups/${group}/answer`, one('x'))).toMatchObject(
      denied('invalid_request', 400),
    );
  for (const body of [
    {},
    one(' '),
    { ...one('x'), note: 1 },
    { answers: [{ n: 2, option: 'wrong' }] },
    { answers: [{ n: 2, text: 'x', answeredBy: 'forged' }] },
    { answers: [{ n: 4, text: 'another group' }] },
    {
      answers: [
        { n: 2, text: 'x' },
        { n: 2, text: 'y' },
      ],
    },
  ])
    expect(await server.api.post(answer, body)).toMatchObject(denied('invalid_request', 400));
  expect(await server.api.post(`${path}/question-groups/99/answer`, one('x'))).toMatchObject(denied('not_found', 404));
  expect((await server.api.post(`${path}/questions/1/answer`, { text: 'old route' })).status).toBe(404);
  expect(coordinators.callTool(caller, 'cancel_question', { id: 'Q1', reason: 'Resolved already.' }).ok).toBe(true);
  const remaining = (await fullOverview(server.api, path)).body;
  expect(remaining.summary.attention).toEqual([{ ...attention[0], n: 2, count: 2, question: 'Where?' }]);
  await server.api.post(path + '/end', {});
  expect((await fullOverview(server.api, path)).body.summary.attention).toEqual([]);
  expect(await server.api.post(answer, one('x'))).toMatchObject(denied('coordinator_ended', 409));
  expect(await server.api.post(cancel, { numbers: [2] })).toMatchObject(denied('coordinator_ended', 409));
  await server.api.post(path + '/reopen', {});
  const words = { option: 'b', text: '  保留\n 原文  ' };
  const note = '  整组\n 补充  ';
  const body = {
    note,
    answers: [
      { n: 1, option: 'obsolete' },
      { n: 2, ...words },
    ],
  };
  const other = server.anonymous();
  await other.login();
  const attempts = await Promise.all(
    [server.api, other].map((api) => api.post<CoordinatorQuestionGroupAnswerResponse>(answer, body)),
  );
  expect(attempts.map((result) => result.status).sort()).toEqual([200, 409]);
  const response = attempts.find((result) => result.status === 200)!;
  expect(response.status).toBe(200);
  expect(response.body.questions).toMatchObject([
    { n: 1, status: 'cancelled', cancelReason: 'Resolved already.' },
    { n: 2, status: 'answered', answer: words, answeredBy: user },
    { n: 3, status: 'skipped', answer: null, answeredBy: user },
  ]);
  const content = {
    note,
    answers: [
      { n: 2, ...words },
      { n: 3, skipped: true },
    ],
  };
  expect(response.body.entry).toMatchObject({ kind: 'user.answer', to: 'router', links: ['Q2', 'Q3'], content });
  expect((await server.api.get(path + '/thread/' + response.body.entry.seq)).body.entry.content).toEqual(content);
  expect((await server.api.get<CoordinatorQuestionGroupDetail>(group)).body).toEqual({
    askedAt,
    answer: { seq: response.body.entry.seq, note },
  });
  const settled = (await fullOverview(server.api, path)).body;
  const changed = await stream.waitForEvent('coordinator.updated', (e) => e.rev > response.body.rev);
  expect(changed.summary.attention).toEqual([]);
  expect(settled.questions).toEqual(response.body.questions);
  expect(settled.summary.attention).toEqual([]);
  expect(settled.rev).toBeGreaterThan(response.body.rev);
  expect(await server.api.post(answer, body)).toMatchObject(denied('question_not_open', 409));
});

it('omits an all-whitespace group note from the receipt and the stored answer', async () => {
  const { server, dispatcher, project, host, coordinators, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const path = root + '/' + id;
  await server.api.post(path + '/messages', { text: 'Start' });
  const sessionId = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, sessionId);
  await dispatcher.waitForCommand('session.send');
  const question = {
    question: 'Which?',
    impact: 'Deploy waits.',
    options: [{ name: 'a' }, { name: 'b' }],
    recommend: 'a',
  };
  expect(coordinators.callTool({ coordinatorId: id, sessionId }, 'ask_user', { questions: [question] }).ok).toBe(true);
  const group = coordinators.questions(id)[0]!.askedEntry;
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId }, 'ask_user', { questions: [question, question] }).ok,
  ).toBe(true);
  const cancel = path + '/question-groups/' + coordinators.questions(id)[1]!.askedEntry + '/cancel';
  const reason = '  超时\n了 ';
  expect(await server.api.post(cancel, { numbers: [2], reason })).toMatchObject({
    status: 200,
    body: {
      questions: [
        { n: 2, cancelledBy: 'user', cancelReason: reason },
        { n: 3, status: 'open' },
      ],
      entry: { links: ['Q2'], content: { event: 'user_cancelled_questions', questions: ['Q2'], reason } },
    },
  });
  expect(await server.api.post(cancel, { numbers: [3, 2] })).toMatchObject(denied('question_not_open', 409));
  expect(coordinators.question(id, 3)?.status).toBe('open');
  const result = await server.api.post(path + '/question-groups/' + group + '/answer', {
    answers: [],
    note: '  \n\t ',
  });
  expect(result.status).toBe(200);
  const { seq, content } = result.body.entry;
  expect(content).toEqual({ answers: [{ n: 1, skipped: true }] });
  expect((await server.api.get(path + '/thread/' + seq)).body.entry.content).toEqual(content);
});

it('projects all Task notes in write order with the original authors', async () => {
  const { server, host, project, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const client = server.runtime.db.$client;
  for (const n of [1, 2, 3])
    client
      .prepare(
        "INSERT INTO crd_tasks (coordinator_id,n,title,content,depends_on,status,status_since,created_by,created_entry,created_at,updated_at) VALUES (?,?,'t','c','[]','doing','then','router',1,'then','now')",
      )
      .run(id, n);
  const append = client.prepare(
    'INSERT INTO crd_task_notes (coordinator_id,task,n,author,text,at) VALUES (?,?,?,?,?,?)',
  );
  append.run(id, 1, 1, 'builder', 'private progress', 'now');
  append.run(id, 2, 1, null, '', 'then');
  append.run(id, 3, 1, null, 'old', 'then');
  append.run(id, 3, 2, null, 'latest', 'then');
  append.run(id, 3, 3, 'builder', 'private progress', 'now');
  const path = root + '/' + id;
  const content = '🔎'.repeat(201);
  client.prepare('UPDATE crd_tasks SET content=? WHERE coordinator_id=? AND n=3').run(content, id);
  const { body, status } = await server.api.get<CoordinatorOverviewRead>(path);
  expect(status).toBe(200);
  const tasks = body.parts.tasks!;
  expect(tasks[2]!.summary).toBe('🔎'.repeat(200));
  const full = await Promise.all(
    tasks.map(async ({ n }) => (await server.api.get<CoordinatorTaskDetail>(path + '/tasks/' + n)).body),
  );
  expect(full[2]!.content).toBe(content);
  expect((await server.api.get(path + '/tasks/4')).status).toBe(404);
  expect((await server.api.get(path + '/tasks/0')).status).toBe(400);
  expect(full.map((t) => t.notes)).toEqual([
    [{ by: 'builder', at: 'now', text: 'private progress' }],
    [{ by: null, at: 'then', text: '' }],
    [
      { by: null, at: 'then', text: 'old' },
      { by: null, at: 'then', text: 'latest' },
      { by: 'builder', at: 'now', text: 'private progress' },
    ],
  ]);
  const keys = [
    'n',
    'title',
    'content',
    'parent',
    'dependsOn',
    'status',
    'statusSince',
    'notes',
    'createdBy',
    'createdEntry',
    'approvalEntry',
    'approval',
    'droppedReason',
    'createdAt',
    'updatedAt',
    'ready',
    'workers',
    'evidence',
    'page',
    'checkMute',
  ].sort();
  for (const task of full) {
    expect(Object.keys(task).sort()).toEqual(keys);
    const { content, notes, ...rest } = task;
    expect(tasks[task.n - 1]).toEqual({
      ...rest,
      summary: [...content].slice(0, 200).join(''),
      latestNote: notes.at(-1),
    });
  }
  const have = Object.entries(body.digests)
    .map(([key, value]) => key + '.' + value)
    .join(',');
  const same = await server.api.get(path + '?have=unknown.abc,' + have);
  expect(same.body.parts).toEqual({});
  expect(same.body.digests).toEqual(body.digests);
  for (const invalid of ['', 'tasks', 'tasks.', '.abc', 'tasks.a.b', 'tasks.a,'])
    expect((await server.api.get(path + '?have=' + invalid)).status).toBe(400);
  append.run(id, 1, 2, null, 'next', 'now');
  const changed = await server.api.get(path + '?have=' + have);
  expect(Object.keys(changed.body.parts)).toEqual(['tasks']);
  expect(changed.body.parts.tasks[0].latestNote.text).toBe('next');
});

it('keeps Coordinator and actual session reads cookie-only, including historical Worker registrations', async () => {
  const { server, dispatcher, project, host, coordinators, user } = await coordinatorProject();
  const issue = await startedBy(
    server,
    createIssue(server, project.id, {
      start: true,
      agent: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'high',
    }),
    dispatcher,
  );
  const sessionId: string = issue.run.session.id;
  const session = server.anonymous();
  session.extraHeaders['X-Vibench-Session'] = sessionId;
  session.extraHeaders.Authorization = `Bearer ${agentEnvOf(server, sessionId).VIBENCH_SESSION_AUTH}`;
  const cli = server.anonymous();
  const {
    body: { userCode, deviceCode },
  } = await cli.post('/api/cli/authorizations', { name: 'Bench' });
  expect((await server.api.post(`/api/cli/authorizations/${userCode}/approve`, { permission: 'start' })).status).toBe(
    200,
  );
  const {
    body: { token },
  } = await cli.post('/api/cli/authorizations/token', { deviceCode });
  cli.extraHeaders.Authorization = `Bearer ${token}`;

  const id = await host.create(project.id, user);
  const target = `${root}/${id}`;
  for (const [api, code] of [
    [session, 'session_not_allowed'],
    [cli, 'client_not_allowed'],
  ] as const) {
    for (const response of [
      ...(api === session ? [await api.get(root), await api.get(root + '/current/work-report/export')] : []),
      await api.post(root, { projectId: project.id }),
      await api.get(target),
      await api.post(`${target}/messages`, { text: 'denied' }),
      await api.post(`${target}/question-groups/1/answer`, { answers: [{ n: 1, option: 'a' }] }),
      await api.get(`${target}/thread`),
      await api.get(`${target}/thread/1`),
      await api.get(`${target}/blocks/1`),
      await api.patch(target, { title: 'denied' }),
      await api.put(`${target}/models`, {}),
      await api.post(`${target}/end`),
      await api.post(`${target}/reopen`),
      await api.get(`${target}/workers/builder/items`),
      await api.post(`${target}/router/retry`),
      await api.post(`${target}/router/interrupt`, { batch: 1 }),
      await api.get(`${target}/files/cfl_any`),
      await api.get(`${target}/reply-files/1`),
      await api.get(`${target}/reply-files/1/state`),
    ])
      expect(response).toMatchObject(denied(code));
  }
  expect(coordinators.list().map((row) => row.id)).toEqual([id]);
  expect(coordinators.thread(id)).toEqual([]);

  const retry = await server.api.post(`${target}/router/retry`);
  expect(retry).toMatchObject(denied('coordinator_retry_refused', 409));
  // The page shows the reason as it is: no internal word in it.
  expect(retry.body.error.message).toMatch(/^the Coordinator is idle/);

  const text = '  Keep this whitespace\n';
  expect((await server.api.post(`${target}/messages`, { text })).status).toBe(201);
  const router = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', {
      name: 'builder',
      message: 'Begin',
    }).ok,
  ).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 2)).payload.sessionId;
  await started(dispatcher, worker, { effort: 'high' });
  await dispatcher.waitForCommand('session.send', 1);
  const otherId = await host.create(project.id, user);
  const otherTarget = `${root}/${otherId}`;
  expect((await server.api.post(`${otherTarget}/messages`, { text: 'Another Coordinator' })).status).toBe(201);
  const otherRouter = (await dispatcher.waitForCommand('session.start', 3)).payload.sessionId;
  expect((await fullOverview(server.api, target)).body.router.sessions).toEqual([{ n: 1, id: router }]);
  expect((await fullOverview(server.api, otherTarget)).body.router.sessions).toEqual([{ n: 1, id: otherRouter }]);

  const oldVersion = await fetch(server.url + target, {
    headers: { ...server.api.headers(), 'X-Vibench-Api-Version': String(API_VERSION - 1) },
  });
  expect(oldVersion.status).toBe(409);
  expect(oldVersion.headers.get('X-Vibench-Api-Version')).toBe(String(API_VERSION));
  const path = `/api/sessions/${worker}/items`;
  const dedicated = `${target}/workers/builder/items`;
  const page = (await server.api.get<CoordinatorWorkerItemsResponseVNext>(`${dedicated}?session=1&limit=1`)).body;
  expect(page).toMatchObject({ sessionId: worker, items: [{ id: expect.any(Number) }], turnsBefore: 0 });
  expect((await server.api.get(`${path}?limit=1`)).body).toEqual({
    items: page.items,
    hasMore: page.hasMore,
    turnsBefore: page.turnsBefore,
  });
  const workerInput = (await server.api.get<ItemPage>(path)).body.items.find((item) => item.kind === 'user_message')!;
  expect(workerInput).toMatchObject({ sessionId: worker, origin: 'coordinator_first_input', turn: null });
  dispatcher.emit('event.session.message.assistant', { sessionId });
  const issueMessage = dispatcher.emit('event.session.message.assistant', { sessionId });
  await dispatcher.waitForAck(sessionId, issueMessage.seq);
  const issuePath = `/api/sessions/${sessionId}/items`;
  const legacyPage = await server.api.get<ItemPage>(issuePath);
  expect(legacyPage).toMatchObject({ status: 200, body: { turnsBefore: 0, items: expect.any(Array) } });
  // Each device numbers its own items: a number of the worker's read through the Issue's session is not the worker's.
  const sameId = workerInput.id;
  expect(await server.api.get<{ item: ItemWithDetail }>(`${path}/${sameId}`)).toMatchObject({
    status: 200,
    body: { item: { ...workerInput, detail: null } },
  });
  const issueIds = legacyPage.body.items.map((item) => item.id);
  if (!issueIds.includes(sameId)) expect((await server.api.get(`${issuePath}/${sameId}`)).status).toBe(404);
  const legacyItem = legacyPage.body.items.find(
    (item) => item.id === (issueIds.includes(sameId) ? sameId : issueIds[0]),
  )!;
  expect(legacyItem.sessionId).toBe(sessionId);
  expect(legacyItem).not.toHaveProperty('turn');
  const legacyDetail = await server.api.get<{ item: ItemWithDetail }>(`${issuePath}/${legacyItem.id}`);
  expect(legacyDetail).toMatchObject({ status: 200, body: { item: legacyItem } });
  expect(legacyDetail.body.item).toHaveProperty('detail');
  expect(legacyDetail.body.item).not.toHaveProperty('turn');
  for (const [api, code] of [
    [session, 'session_not_allowed'],
    [cli, 'client_not_allowed'],
  ] as const) {
    for (const url of [
      path,
      `${path}/${sameId}`,
      issuePath,
      `${issuePath}/${sameId}`,
      `/api/sessions/${router}/items`,
    ]) {
      expect(await api.get(url)).toMatchObject(denied(code));
    }
  }
  for (const url of [path, `${path}/${sameId}`]) {
    expect(await server.anonymous().get(url)).toMatchObject(denied('unauthorized', 401));
    const mcp = server.anonymous();
    mcp.extraHeaders.Authorization = `Bearer ${server.runtime.agentSessions.sessions.credentialOf(worker)}`;
    expect((await mcp.get(url)).status).toBe(401);
  }
  expect(await server.api.get(`/api/sessions/${router}/items/${sameId}`)).toMatchObject(denied('not_found', 404));
  expect(await server.api.get('/api/sessions/as_missing/items')).toMatchObject(denied('not_found', 404));
  expect(await server.api.post(`/api/sessions/${worker}/messages`, { text: 'from the browser' })).toMatchObject(
    denied('not_found', 404),
  );

  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'archive_worker', { name: 'builder' }).ok,
  ).toBe(true);
  const archived = (await fullOverview(server.api, `${root}/${id}`)).body;
  expect((await server.api.get(target)).body.parts.archivedWorkerStates).toMatchObject([
    { name: 'builder', observedEffort: null },
  ]);
  expect(archived.workers).toContainEqual(
    expect.objectContaining({
      name: 'builder',
      status: 'archived',
      currentSession: null,
      sessions: [expect.objectContaining({ n: 1, id: worker, endedAt: expect.any(String) })],
    }),
  );
  expect(archived.workerStates).toContainEqual(
    expect.objectContaining({
      name: 'builder',
      activity: null,
      lastTurnEndedAt: null,
      lastActivityAt: null,
      backgroundTasks: null,
      contextUsage: null,
    }),
  );
  expect(await server.api.get(dedicated)).toMatchObject(denied('not_found', 404));
  expect((await server.api.get(`${dedicated}?session=1`)).body.sessionId).toBe(worker);
  expect((await server.api.get(path)).status).toBe(200);

  // Both registration and session owner must agree. The rows are isolated to this test database.
  const client = server.runtime.db.$client;
  client.prepare("UPDATE as_replica_sessions SET owner = 'other' WHERE id = ?").run(worker);
  expect(await server.api.get(path)).toMatchObject(denied('not_found', 404));
  expect(await server.api.get(`${dedicated}?session=1`)).toMatchObject(denied('not_found', 404));
  client.prepare("UPDATE as_replica_sessions SET owner = 'coordinator' WHERE id = ?").run(worker);
  client.prepare('DELETE FROM crd_worker_sessions WHERE session_id = ?').run(worker);
  expect(await server.api.get(path)).toMatchObject(denied('not_found', 404));
});

// Keep the reload cases in sync with apps/web/test/coordinator-fake-contract.test.ts.
it('selects one project file, preserves explicit Router choices and reloads atomically', async () => {
  const { server, project, dispatcher } = await coordinatorProject();
  const write = (text: string) =>
    dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
      bytes: new TextEncoder().encode(text),
      modifiedAt: new Date().toISOString(),
    });
  write('roles: [{name: inspect, description: Look, read_only: true}]');
  const created = await server.api.post(root, {
    projectId: project.id,
    routerMode: 'in-project',
    features: { notify_router: false },
  });
  expect(created).toMatchObject({
    status: 201,
    body: { meta: { preference: { source: 'project', roles: [{ name: 'inspect', readOnly: true }] } } },
  });
  const path = root + '/' + created.body.summary.id;
  const reload = () => server.api.post(path + '/preference/reload', {});
  expect((await server.api.put(path + '/models', {})).status).toBe(404);
  expect(await server.api.patch(path, { routerMode: 'isolated' })).toMatchObject(denied('invalid_request', 400));
  const globalPath = created.body.meta.preference.files[1].path;
  dispatcher.files.set(globalPath, { bytes: new TextEncoder().encode('{}'), modifiedAt: new Date().toISOString() });
  write('# project\nroles: false');
  expect(await reload()).toMatchObject({
    status: 422,
    body: {
      error: {
        code: 'coordinator_preference_invalid',
        message: '项目文件 ' + project.path + '/.agents/coordinator.yaml 格式错误（第 2 行）',
      },
    },
  });
  dispatcher.files.delete(globalPath);
  expect((await fullOverview(server.api, path)).body.meta).toEqual(created.body.meta);
  // What the checks go by: the file's where it has them, the defaults for the rest.
  const defaults = {
    workHours: ['09:00-13:00', '15:00-23:00'],
    taskAfterMs: 1_200_000,
    flagEveryMs: 10_800_000,
    fileEveryMs: 3_600_000,
  };
  expect(created.body.meta).toMatchObject({
    preference: { router: { workHours: null, checks: { taskAfterMs: null, flagEveryMs: null, fileEveryMs: null } } },
    checks: { ...defaults, muteTaskMaxMs: 86_400_000, muteFlagMaxMs: 604_800_000, worktreeAfterMs: 604_800_000 },
  });
  write(
    'router: {models: [opus:max], work_hours: ["22:00-02:00"], checks: {flag_every: 90m, file_every: 30m}}\nworktrees: {recycle_after: 12h}',
  );
  expect(await reload()).toMatchObject({
    status: 200,
    body: {
      dropped: [],
      meta: {
        preference: {
          router: {
            workHours: ['22:00-02:00'],
            checks: { taskAfterMs: null, flagEveryMs: 5_400_000, fileEveryMs: 1_800_000 },
          },
        },
        checks: {
          workHours: ['22:00-02:00'],
          taskAfterMs: 1_200_000,
          flagEveryMs: 5_400_000,
          fileEveryMs: 1_800_000,
          worktreeAfterMs: 43_200_000,
        },
        routerMode: 'in-project',
        features: { notify_router: false },
        defaults: { router: { model: 'claude-opus-5-5' } },
      },
    },
  });
  dispatcher.files.delete(project.path + '/.agents/coordinator.yaml');
  expect(await reload()).toMatchObject(denied('coordinator_preference_missing', 404));
  await server.api.post(path + '/end', {});
  expect(await reload()).toMatchObject(denied('coordinator_ended', 409));
});
it('falls through invalid YAML but refuses an unavailable Router unless explicitly overridden', async () => {
  const { server, project, dispatcher } = await coordinatorProject();
  const create = (routerModel?: unknown) => server.api.post(root, { projectId: project.id, routerModel });
  const write = (text: string) =>
    dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
      bytes: new TextEncoder().encode(text),
      modifiedAt: new Date().toISOString(),
    });
  write('roles: [');
  expect(await create()).toMatchObject({
    status: 201,
    body: {
      meta: {
        preference: {
          source: 'builtin',
          files: [{ state: 'invalid', problems: [expect.stringContaining('行')] }, { state: 'missing' }],
        },
      },
    },
  });
  write('router: {models: [missing]}');
  const unavailable = await create();
  expect(unavailable).toMatchObject(denied('coordinator_model_unavailable', 422));
  expect(unavailable.body.error.message).toContain(' 的 Coordinator 模型不可用：missing');
  expect(await create({ agent: 'claude', model: 'claude-sonnet-5-5', effort: null })).toMatchObject({ status: 201 });
});

it('rejects bad parameters and missing resources without storing a Coordinator or message', async () => {
  const { server, host, coordinators, project, user } = await coordinatorProject();
  expect(await server.api.post(root, {})).toMatchObject(denied('invalid_request', 400));
  expect(await server.api.post(root, { projectId: 'proj_missing' })).toMatchObject(denied('not_found', 404));
  expect(coordinators.list()).toEqual([]);
  const id = await host.create(project.id, user);
  const target = `${root}/${id}`;
  for (const response of [
    await server.api.post(`${target}/messages`, { text: ' \n\t' }),
    await server.api.get(`${target}/thread?limit=201`),
    await server.api.get(`${target}/thread?before=7&after=0`),
    await server.api.get(`${target}/thread?after=NaN`),
    await server.api.get(`${target}/thread?after=-1`),
    await server.api.get(`${target}/thread?before=Infinity`),
    await server.api.get(`${target}/thread?before=1.5`),
    await server.api.get(`${target}/workers/builder/items?session=0`),
    await server.api.get(`${target}/thread/0`),
    await server.api.get(`${target}/blocks/1.5`),
    await server.api.patch(target, { title: '', other: 'value' }),
    await server.api.patch(target, { title: '文'.repeat(81) }),
  ])
    expect(response).toMatchObject(denied('invalid_request', 400));
  for (const response of [
    await server.api.get(`${root}/crd_missing`),
    await server.api.post(`${root}/crd_missing/messages`, { text: 'hello' }),
    await server.api.get(`${root}/crd_missing/thread`),
    await server.api.get(`${root}/crd_missing/thread/1`),
    await server.api.get(`${root}/crd_missing/blocks/1`),
    await server.api.patch(`${root}/crd_missing`, { title: 'Missing' }),
    await server.api.post(`${root}/crd_missing/end`),
    await server.api.post(`${root}/crd_missing/reopen`),
    await server.api.get(`${target}/workers/missing/items`),
    await server.api.post(`${root}/crd_missing/router/retry`),
  ])
    expect(response).toMatchObject(denied('not_found', 404));
  expect(coordinators.thread(id)).toEqual([]);
});

it('keeps a large first read below 110 KB gzip and one Worker step below 10 KB raw', async () => {
  const { server, host, project, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const db = server.runtime.db.$client;
  for (let n = 1; n <= 127; n++) {
    db.prepare(
      "INSERT INTO crd_workers (coordinator_id,name,cwd,agent,can_write_tasks,status,created_at) VALUES (?,?,'/work','codex',0,?,'then')",
    ).run(id, 'w' + n, n <= 8 ? 'active' : 'archived');
  }
  for (let n = 1; n <= 82; n++) {
    db.prepare(
      "INSERT INTO crd_tasks (coordinator_id,n,title,content,depends_on,status,status_since,created_by,created_entry,created_at,updated_at) VALUES (?,?,'t',?,'[]','doing','then','router',1,'then','now')",
    ).run(
      id,
      n,
      Array.from({ length: 1400 }, (_, i) => String.fromCodePoint(0x4e00 + ((n * 1117 + i * 1171) % 20000))).join(''),
    );
  }
  const path = root + '/' + id;
  const first = (await server.api.get<CoordinatorOverviewRead>(path)).body;
  expect(gzipSync(JSON.stringify(first)).length).toBeLessThanOrEqual(110000);
  expect(first.parts.archivedWorkerStates).toHaveLength(119);
  expect(first.parts.archivedWorkerStates![0]).toHaveProperty('lastActivityAt', null);
  expect(first.parts.workerStates).toHaveLength(8);
  const have = Object.entries(first.digests)
    .filter(([k]) => k !== 'summary')
    .map(([k, v]) => k + '.' + v)
    .join(',');
  db.prepare("UPDATE crd_workers SET fail_streak=1 WHERE coordinator_id=? AND name='w1'").run(id);
  const step = (await server.api.get(path + '?have=' + have)).body;
  expect(Object.keys(step.parts).sort()).toEqual(['summary', 'workerStates']);
  expect(Buffer.byteLength(JSON.stringify(step))).toBeLessThanOrEqual(10000);
});

it('follows only the file model and refuses both forms offline without changing settings or history', async () => {
  const { server, host, project, user, dispatcher, coordinators } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const path = root + '/' + id + '/router/switch-model';
  const model = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' };
  expect((await server.api.post(path, { model })).status).toBe(200);
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    bytes: new TextEncoder().encode('router: {models: [opus]}\nguidelines: do not adopt'),
    modifiedAt: new Date().toISOString(),
  });
  const prior = coordinators.get(id)!;
  expect(prior.preference?.overrides).toContainEqual({ path: 'router.models', by: 'user' });
  expect(await server.api.post(path, { followFile: true })).toMatchObject({ status: 200, body: { switched: 'none' } });
  const row = coordinators.get(id)!;
  expect(row.defaults.router.model).toBe('claude-opus-5-5');
  expect(row.preference?.guidelines).toBe(prior.preference?.guidelines);
  expect(row.preference?.overrides.some((o) => o.path === 'router.models')).toBe(false);
  await dispatcher.close();
  await waitFor(() => !server.runtime.gateway.isOnline(deviceId), 'Dispatcher offline');
  const before = (await server.api.get(root + '/' + id)).body;
  for (const input of [{ model }, { followFile: true }]) {
    expect(await server.api.post(path, input)).toMatchObject(denied('dispatcher_offline', 503));
  }
  expect((await server.api.get(root + '/' + id)).body.lastSeq).toBe(before.lastSeq);
  expect(coordinators.get(id)).toEqual(row);
});

it('switches to Sonnet high and rejects invalid or closed targets', async () => {
  const { server, host, project, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const model = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' };
  const change = (input: unknown, target = id) => server.api.post(root + '/' + target + '/router/switch-model', input);
  expect((await change({ model }, 'missing')).status).toBe(404);
  expect((await change({ model, followFile: true })).status).toBe(400);
  expect((await change({ model: { ...model, agent: 'unknown' } })).status).toBe(400);
  expect((await change({ model: { ...model, model: 'missing' } })).status).toBe(422);
  expect(await change({ model })).toMatchObject({ status: 200, body: { switched: 'none' } });
  await server.api.post(root + '/' + id + '/end');
  expect((await change({ model })).status).toBe(409);
});

it('searches the whole Thread of one Coordinator, ended or not', async () => {
  const { server, dispatcher, project, host, coordinators, user } = await coordinatorProject();
  const issue = await createIssue(server, project.id);
  const { coordinator, firstSeq } = await host.startDeck(
    { projectId: project.id, text: 'Find the Plan', issueIds: [issue.id] },
    user,
  );
  const id = coordinator.summary.id;
  const path = `${root}/${id}/search`;
  const sessionId = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, sessionId);
  await dispatcher.waitForCommand('session.send');
  const caller = { coordinatorId: id, sessionId };
  const options = [{ name: 'the short plan' }, { name: 'none' }];
  const question = { question: 'Which plan?', impact: 'Work waits.', options, recommend: 'none' };
  expect(coordinators.callTool(caller, 'ask_user', { questions: [question] }).ok).toBe(true);
  const status = { title: 'Search', goal: 'plan', summary: 'plan', next: 'plan' };
  expect(coordinators.callTool(caller, 'write_status', status).ok).toBe(true);
  const { askedEntry } = coordinators.questions(id)[0]!;
  const answered = await server.api.post(`${root}/${id}/question-groups/${askedEntry}/answer`, {
    answers: [{ n: 1, option: 'the short plan' }],
  });
  expect(answered.status).toBe(200);
  const later = coordinators.say(id, 'the secret plan');
  expect((await server.api.post(`${root}/${id}/messages/${later}/cancel`, {})).status).toBe(200);
  const search = async (input: Record<string, unknown>) => {
    const response = await server.api.post<CoordinatorSearchResponse>(path, { query: '', scope: 'all', ...input });
    expect(response.status).toBe(200);
    return response.body;
  };
  const answer = {
    key: `E:${askedEntry + 2}`,
    seq: askedEntry + 2,
    at: expect.any(String),
    kind: 'user.answer',
    from: 'user',
    to: 'router',
    text: 'Q1 the short plan',
    cutStart: false,
    cutEnd: false,
    hits: [[13, 17]],
    hitCount: 1,
    files: 0,
    links: ['Q1'],
  };
  const words = { key: `E:${firstSeq}`, seq: firstSeq, kind: 'user.message', text: 'Find the Plan', hits: [[9, 13]] };
  const mine = await search({ query: 'PLAN', scope: 'mine' });
  expect(mine).toEqual({
    hits: [answer, expect.objectContaining(words)],
    totals: { mine: 2, received: 0, all: 4 },
    before: null,
  });
  const all = await search({ query: 'plan', limit: 2 });
  expect(all).toMatchObject({
    hits: [answer, { tool: 'write_status', hitCount: 3 }],
    // The entry it ended at, and the last one the search found.
    before: `E:${askedEntry + 1}@${answer.seq}`,
  });
  expect(await search({ query: 'plan', limit: 2, before: all.before })).toMatchObject({
    hits: [{ kind: 'router.call', from: 'router', tool: 'ask_user', links: ['Q1'], hitCount: 2 }, words],
    totals: all.totals,
    before: null,
  });
  // The words the Server put before the user's are not the user's; the cancelled ones were never said.
  for (const query of [`#${issue.number}`, 'secret']) expect((await search({ query })).hits).toEqual([]);

  await server.api.post(`${root}/${id}/end`, {});
  expect(await search({ query: 'plan', scope: 'mine' })).toEqual(mine);

  for (const input of [
    { query: 'plan', scope: 'yours' },
    { query: 'plan', scope: 'all', limit: 101 },
    { query: 'plan', scope: 'all', before: '7' },
    { query: 'x'.repeat(257), scope: 'all' },
    { scope: 'all' },
  ])
    expect(await server.api.post(path, input), JSON.stringify(input)).toMatchObject(denied('invalid_request', 400));
  expect(await server.api.post(`${root}/crd_missing/search`, { query: '', scope: 'all' })).toMatchObject(
    denied('not_found', 404),
  );
});

it('says where a found entry was said and how many files came with it', async () => {
  const { server, project, host, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const insert = server.runtime.db.$client.prepare(
    `INSERT INTO crd_entries (coordinator_id,seq,at,kind,"from","to",expects,links,content) VALUES (?,?,'then',?,?,?,?,'[]',?)`,
  );
  for (const [n, [kind, from, to, expects, content]] of (
    [
      ['user.message', 'user', 'router', 'reply', { text: '', attachments: ['cfl_1', 'cfl_2'] }],
      ['user.message', 'user', 'build', 'info', { text: 'in passing', via: 'session' }],
      ['worker.turn_end', 'build', 'router', null, { reply: 'to you alone' }],
      ['worker.turn_end', 'build', 'router', 'act', { reply: 'done' }],
    ] as const
  ).entries())
    insert.run(id, n + 1, kind, from, to, expects, JSON.stringify(content));
  const { hits } = (
    await server.api.post<CoordinatorSearchResponse>(`${root}/${id}/search`, { query: '', scope: 'all' })
  ).body;
  expect(hits.map(({ seq, files, viaSession }) => ({ seq, files, viaSession }))).toEqual([
    { seq: 4, files: 0, viaSession: undefined },
    { seq: 3, files: 0, viaSession: true },
    { seq: 2, files: 0, viaSession: true },
    { seq: 1, files: 2, viaSession: undefined },
  ]);
});

it('finds what a Worker wrote in its session on the way to a reply, at that reply', async () => {
  const { server, project, host, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const db = server.runtime.db.$client;
  const entry = db.prepare(
    `INSERT INTO crd_entries (coordinator_id,seq,at,kind,"from","to",expects,links,content,session_id,turn) VALUES (?,?,?,'worker.turn_end','build','router',?,'["T1"]',?,'as_1',?)`,
  );
  const at = (second: number) => `2026-12-22T00:00:0${second}.000Z`;
  entry.run(id, 1, at(3), 'act', JSON.stringify({ reply: 'Moved the lock.' }), 1);
  entry.run(id, 2, at(5), null, JSON.stringify({ reply: 'Yes.' }), 2);
  entry.run(id, 3, at(8), 'act', JSON.stringify({ reply: 'No lock is left.' }), 4);
  db.prepare(
    `INSERT INTO crd_worker_sessions (coordinator_id,name,n,session_id,started_at) VALUES (?,'build',2,'as_1','then')`,
  ).run(id);
  const wrote = db.prepare(
    `INSERT INTO as_replica_items (id,session_id,kind,turn,data,created_at,updated_at) VALUES (?,'as_1',?,?,?,?,'')`,
  );
  for (const [item, kind, turn, data] of [
    [1, 'assistant_text', 1, { text: 'First the lock file.' }],
    [2, 'tool_call', 1, { name: 'Bash', input: { command: 'rm lock pick' } }],
    [3, 'assistant_text', 1, { text: 'Moved the lock.' }],
    [4, 'assistant_text', 2, { text: 'You ask about the lock.' }],
    [6, 'assistant_text', 3, { text: 'Now the next lock.' }],
    [9, 'assistant_text', 5, { text: 'A lock again.' }],
  ] as const)
    wrote.run(item, kind, turn, JSON.stringify(data), at(item));
  const search = async (input: Record<string, unknown>) => {
    const response = await server.api.post<CoordinatorSearchResponse>(`${root}/${id}/search`, {
      query: 'lock',
      scope: 'all',
      ...input,
    });
    expect(response.status).toBe(200);
    return response.body;
  };
  const passage = (item: number, turn: number, seq: number | null, text: string) => ({
    key: `S:as_1:${item}`,
    seq,
    at: at(item),
    kind: 'session.text',
    from: 'build',
    to: null,
    text,
    cutStart: false,
    cutEnd: false,
    hits: [[text.indexOf('lock'), text.indexOf('lock') + 4]],
    hitCount: 1,
    files: 0,
    links: [],
    session: { worker: 'build', n: 2, item, turn },
  });
  // Turn 3 was cut off and turn 5 goes on: no reply, so each by its own time.
  const found = [
    passage(9, 5, null, 'A lock again.'),
    expect.objectContaining({ key: 'E:3', kind: 'worker.turn_end' }),
    passage(6, 3, null, 'Now the next lock.'),
    { ...passage(4, 2, 2, 'You ask about the lock.'), viaSession: true },
    expect.objectContaining({ key: 'E:1', kind: 'worker.turn_end' }),
    passage(1, 1, 1, 'First the lock file.'),
  ];
  const totals = { mine: 0, received: 2, all: 6 };
  expect(await search({})).toEqual({ hits: found, totals, before: null });
  expect(await search({ scope: 'received' })).toEqual({ hits: [found[1], found[4]], totals, before: null });
  const pages: unknown[] = [];
  for (let before: string | undefined; ; ) {
    const page = await search({ limit: 1, before });
    pages.push(...page.hits);
    if (page.before === null) break;
    before = page.before;
  }
  expect(pages).toEqual(found);
  expect((await search({ query: 'pick' })).totals.all).toBe(0);
  expect((await search({ query: '' })).hits.map((hit) => hit.key)).toEqual(['E:3', 'E:2', 'E:1']);
});
