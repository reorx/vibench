import type {
  CoordinatorAcceptancePageResponse,
  CoordinatorArtifactAnnotationsResponse,
  CoordinatorMessageInput,
  CoordinatorMessageResponse,
  CoordinatorSearchResponse,
} from '@vibench/http';
import { claude, type NativeEvent } from '@vibench/sessions/testing';
import { expect, it } from '@vibench/test-kit';
import { deckAttention, deckCoordinators } from '../src/domain/deck/reads.ts';
import { coordinatorProject, started } from './support/coordinator.ts';
import { fullOverview } from './support/overview.ts';
import { reviewing } from './support/reviews.ts';
import { waitFor } from './support/wait.ts';

// Files the user is asked to review (kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md),
// through the Server's routes: what the pages read, what a message may do, and where the user is told of them.
// The rules of the states are tested in packages/coordinator/test/reviews*.test.ts, the pushes in
// coordinator-notices.test.ts.

async function setup() {
  const env = await coordinatorProject();
  const t = await reviewing(env);
  const { server } = env;
  const send = (body: Partial<CoordinatorMessageInput>) =>
    server.api.post<CoordinatorMessageResponse>(`${t.path}/messages`, { text: '', ...body });
  const detail = async () => (await fullOverview(server.api, t.path)).body;
  return { ...env, ...t, send, detail };
}

it('the page’s data: what to check, what it was submitted for, where each file stands and by which words', async () => {
  const { server, id, path, submit, call, send, detail } = await setup();
  await submit('plan.md', { title: 'Plan', for_user: '先后和范围' });
  await submit('notes.md', { title: 'Notes' });
  // Before API 214, ordinary files have no stored kind. Their titles do not classify them.
  server.runtime.db.$client.prepare('UPDATE crd_artifacts SET kind = NULL WHERE coordinator_id = ?').run(id);
  expect((await detail()).artifacts).toMatchObject([
    {
      n: 1,
      kind: null,
      follows: null,
      followedBy: [],
      forUser: '先后和范围',
      about: { task: null, text: 'Write the files.' },
    },
    { n: 2, kind: null, follows: null, followedBy: [], forUser: null, about: { task: null, text: 'Write the files.' } },
  ]);
  expect((await detail()).reviews).toEqual([]);
  expect(call('request_review', { artifacts: ['A1-1', 'A2-1'], note: '批准后开始做第一期' }).ok).toBe(true);
  const request = (await detail()).reviews[0]!.request!;
  expect((await detail()).reviews).toEqual([
    {
      n: 1,
      state: 'waiting',
      version: 1,
      request: { entry: request.entry, at: request.at, note: '批准后开始做第一期' },
      entry: request.entry,
      at: request.at,
      comments: 0,
      reason: null,
      due: null,
      started: null,
    },
    expect.objectContaining({ n: 2, state: 'waiting' }),
  ]);

  const said = await send({
    review: [{ artifact: 'A2-1', verdict: 'shelved' }],
    refs: [
      { to: 'A1-1', quote: '# ', text: '标题要改' },
      { to: 'A1-1', text: '整体太长' },
    ],
  });
  expect(said.status).toBe(201);
  const { seq } = said.body.entry;
  expect(said.body.entry).toMatchObject({
    expects: 'reply',
    links: expect.arrayContaining(['A1-1', 'A2-1']),
    content: { review: [{ artifact: 'A2-1', verdict: 'shelved' }] },
  });
  expect((await detail()).reviews).toMatchObject([
    { n: 1, state: 'comments', entry: seq, comments: 2, request: { entry: request.entry } },
    { n: 2, state: 'shelved', entry: seq, comments: 0 },
  ]);
  const annotations = await server.api.get<CoordinatorArtifactAnnotationsResponse>(
    `${path}/artifacts/A1-1/annotations`,
  );
  expect(annotations.body.annotations.map(({ quote, text }) => [quote, text])).toEqual([
    ['# ', '标题要改'],
    [null, '整体太长'],
  ]);
  const found = await server.api.post<CoordinatorSearchResponse>(`${path}/search`, { query: '', scope: 'mine' });
  expect(found.body.hits.map(({ seq, review }) => [seq, review])).toEqual([
    [seq, [{ artifact: 'A2-1', verdict: 'shelved' }]],
    [1, undefined],
  ]);

  // Cancelled before the Router read it: both wait again.
  expect((await server.api.post(`${path}/messages/${seq}/cancel`, {})).status).toBe(200);
  expect((await detail()).reviews.map((r) => r.state)).toEqual(['waiting', 'waiting']);
  expect(server.runtime.coordinator.coordinators.reviewRequests(id)).toHaveLength(1);
});

it('a message with only LGTM or a comment on the whole file needs no words; one that is not open is refused', async () => {
  const { submit, call, send, detail } = await setup();
  await submit('a.md');
  await submit('b.md');
  const refused = { status: 409, body: { error: { code: 'review_not_open' } } };
  const lgtm = (artifact: string) => send({ review: [{ artifact, verdict: 'lgtm' }] });
  const shelve = (artifact: string) => send({ review: [{ artifact, verdict: 'shelved' }] });
  // Nobody asked for it.
  expect(await lgtm('A1-1')).toMatchObject(refused);
  expect(call('request_review', { artifacts: ['A1-1', 'A2-1'] }).ok).toBe(true);
  expect((await lgtm('A1-1')).status).toBe(201);
  // Dealt with on another device meanwhile: no longer to be put aside.
  expect(await shelve('A1-1')).toMatchObject(refused);
  expect(call('withdraw_review', { artifacts: ['A2-1'], reason: 'Settled in the chat.' }).ok).toBe(true);
  expect(await lgtm('A2-1')).toMatchObject(refused);
  expect((await detail()).reviews[1]).toMatchObject({ state: 'withdrawn', reason: 'Settled in the chat.' });
  // An opinion on a file is always taken.
  expect((await send({ refs: [{ to: 'A2-1', text: 'Shorter.' }] })).status).toBe(201);
  expect((await detail()).reviews.map((r) => r.state)).toEqual(['lgtm', 'comments']);

  const invalid = { status: 400, body: { error: { code: 'invalid_request' } } };
  expect(await send({ review: [] })).toMatchObject(invalid);
  expect(await send({ review: [{ artifact: 'A1-1', verdict: 'maybe' as 'lgtm' }] })).toMatchObject(invalid);
  expect(await send({ review: [{ artifact: 'A9-1', verdict: 'lgtm' }] })).toMatchObject({ status: 400 });
  expect(await send({ to: 'builder', text: 'x', review: [{ artifact: 'A1-1', verdict: 'lgtm' }] })).toMatchObject({
    status: 400,
  });
});

it('an acceptance page: its counts, the whole of it with what the user said last, and whose Task it is', async () => {
  const { dispatcher, server, path, submit, call, send, detail } = await setup();
  const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  dispatcher.files.set('/work/now.png', { bytes: picture, modifiedAt: server.clock.now().toISOString() });
  expect(call('create_task', { title: 'Show it', content: 'Show the version.' }).ok).toBe(true);
  expect(call('message_worker', { name: 'builder', message: 'Next.', task: 'T1' }).ok).toBe(true);
  const page = {
    format: 1,
    summary: '能看出有没有新版本。还没有发布。',
    items: [
      { id: 'C1', title: '版本旁写明有没有新版本', result: 'done', now: { image: 'now.png' } },
      { id: 'C5', title: '一句提示', result: 'needs_user', note: '方案里没写', now: { text: '不知道有没有成功' } },
      { id: 'C6', title: '没有对真实的 Agent 做过更新', result: 'not_checked' },
    ],
  };
  const write = (title: string, value: unknown = page) =>
    submit('result.acceptance.json', { title }, JSON.stringify(value));
  await write('能看到新版本');
  await submit('notes.md');
  const read = (key: string) => server.api.get<CoordinatorAcceptancePageResponse>(`${path}/artifacts/${key}/page`);
  expect((await detail()).artifacts).toMatchObject([
    {
      n: 1,
      forUser: '一句提示',
      page: { kind: 'acceptance', done: 1, not_done: 0, not_checked: 1, needs_user: 1, planned: 0, unsure: 0 },
    },
    { n: 2, forUser: null, page: null },
  ]);
  expect((await detail()).tasks).toMatchObject([{ n: 1, page: 'A1-1' }]);
  expect((await read('A1-1')).body).toEqual({
    page: { kind: 'acceptance', ...page },
    said: [],
    checked: { by: 'self', worker: 'builder', entry: null },
    unmatched: [],
  });
  for (const key of ['A1-2', 'A2-1', 'A9-1', 'A1']) expect((await read(key)).status).toBe(404);

  const said = await send({ refs: [{ to: 'A1-1', item: 'C5', text: '短一点' }] });
  expect(said.status).toBe(201);
  const annotations = await server.api.get<CoordinatorArtifactAnnotationsResponse>(
    `${path}/artifacts/A1-1/annotations`,
  );
  expect(annotations.body.annotations).toMatchObject([{ quote: null, item: 'C5', text: '短一点' }]);
  expect(await send({ refs: [{ to: 'A1-1', item: 'C7', text: 'x' }] })).toMatchObject({ status: 400 });
  expect(await send({ refs: [{ to: 'A2-1', item: 'C1', text: 'x' }] })).toMatchObject({ status: 400 });

  await write('改短了', { ...page, items: page.items.slice(0, 1) });
  const { seq, at } = said.body.entry;
  expect((await read('A1-2')).body.said).toEqual([
    {
      entry: seq,
      at,
      artifact: 'A1-1',
      item: { id: 'C5', title: '一句提示' },
      missing: true,
      quote: null,
      file: null,
      text: '短一点',
      images: [],
      spot: null,
    },
  ]);
  expect((await detail()).tasks).toMatchObject([{ n: 1, page: 'A1-2' }]);
});

it('a plan page: its counts, where this version has the plan, which opens, and words on a passage of it', async () => {
  const { dispatcher, server, path, submit, send, detail } = await setup();
  const put = (at: string, bytes: Buffer) =>
    dispatcher.files.set(at, { bytes, modifiedAt: server.clock.now().toISOString() });
  put('/work/kb/plans/check/index.md', Buffer.from('# 计划\n\n[一期](phase-1.md)'));
  put('/work/kb/plans/check/phase-1.md', Buffer.from('# 一期'));
  const page = {
    format: 1,
    plan: '/work/kb/plans/check/index.md',
    summary: '停住的 Task 没人管。以后停满 20 分钟就提醒。',
    items: [
      { id: 'C1', title: '一条提醒', result: 'planned', before: { text: '没有' }, after: { text: 'T3 停住了' } },
      { id: 'C2', title: '夜里也检查', result: 'needs_user', note: '夜里最容易忘事。' },
      { id: 'C3', title: '会多叫几次只有估算', result: 'unsure', note: '一天最多约 19 次。' },
    ],
  };
  await submit('check.plan.json', { title: '停住的 Task 会有人管' }, JSON.stringify(page));
  await submit(
    'done.acceptance.json',
    {},
    JSON.stringify({
      format: 1,
      summary: '已完成',
      follows: 'A1-1',
      items: [{ id: 'C1', result: 'done', title: '提醒', now: { text: 'T3 停住了' } }],
    }),
  );
  expect((await detail()).artifacts).toMatchObject([
    { kind: 'plan', follows: null, followedBy: ['A2-1'] },
    { kind: 'result', follows: { artifact: 'A1-1', approved: false }, followedBy: [] },
  ]);
  const [artifact] = (await detail()).artifacts;
  expect(artifact).toMatchObject({
    forUser: '夜里也检查',
    page: { kind: 'plan', planned: 1, needs_user: 1, unsure: 1, left_out: 0, done: 0, not_done: 0, not_checked: 0 },
  });
  expect(artifact!.files.map((file) => file.path)).toEqual(['plan/index.md', 'plan/phase-1.md']);
  const read = await server.api.get<CoordinatorAcceptancePageResponse>(`${path}/artifacts/A1-1/page`);
  expect(read.body).toEqual({
    page: { ...page, kind: 'plan', plan: 'plan/index.md' },
    said: [],
    checked: null,
    unmatched: [],
  });
  const plan = await fetch(`${server.url}${path}/artifacts/A1-1/tree/${read.body.page.plan}`, {
    headers: server.api.headers(),
  });
  expect(await plan.text()).toContain('[一期](phase-1.md)');

  const on = { to: 'A1-1', quote: '一期', text: '先做这个' };
  expect(await send({ refs: [{ ...on, file: 'plan/index.md' }, on] })).toMatchObject({
    status: 201,
    body: { entry: { content: { refs: [{ ...on, file: 'plan/index.md' }, on] } } },
  });
  const annotations = await server.api.get<CoordinatorArtifactAnnotationsResponse>(
    `${path}/artifacts/A1-1/annotations`,
  );
  expect(annotations.body.annotations).toMatchObject([
    { file: 'plan/index.md', quote: '一期', text: '先做这个' },
    { file: null, quote: '一期' },
  ]);
  for (const ref of [
    { ...on, file: 'plan/phase-2.md' },
    { to: 'A1-1', text: '先做这个', file: 'plan/index.md' },
    { to: 'A1-1', item: 'C2', text: '先做这个', file: 'plan/index.md' },
  ])
    expect(await send({ refs: [ref as never] })).toMatchObject({ status: 400 });
});

it('an acceptance page tells what no Worker looked at, once the turn that submitted it has ended', async () => {
  const { dispatcher, server, path, worker, submit } = await setup();
  const emit = async (events: NativeEvent[]) => {
    let last = 0;
    for (const { name, payload } of events) {
      const fixture = name === 'session.message' ? 'event.session.message.assistant' : `event.${name}`;
      last = dispatcher.emit(fixture, { sessionId: worker, name, payload } as never).seq;
    }
    await dispatcher.waitForAck(worker, last);
  };
  const sent = (await dispatcher.waitForCommand('session.send', dispatcher.commandsNamed('session.send').length - 1))
    .payload;
  await started(dispatcher, worker);
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const modifiedAt = '2026-01-01T00:00:00.000Z';
  dispatcher.files.set('/work/seen.png', { bytes: Buffer.from([...png, 1]), modifiedAt });
  dispatcher.files.set('/work/unseen.png', { bytes: Buffer.from([...png, 2]), modifiedAt });
  await emit([
    claude.toolCall('c1', 'Bash', { command: 'vibench update' }),
    claude.toolResult('c1', '已经是最新版本，没有要更新的内容'),
    claude.toolCall('c2', 'Read', { file_path: '/work/seen.png' }),
    claude.toolResult('c2', 'a picture'),
  ]);
  const done = { result: 'done' };
  const items = [
    { id: 'C1', title: 'One', ...done, before: { image: 'seen.png' }, now: { image: 'unseen.png' } },
    { id: 'C2', title: 'Two', ...done, now: { text: '已经是最新版本，没有要更新的内容' } },
    { id: 'C3', title: 'Three', ...done, now: { text: '更新失败，请稍后再试一次' } },
  ];
  await submit('r.acceptance.json', { title: 'Page' }, JSON.stringify({ format: 1, summary: 'Said.', items }));
  const read = async () =>
    (await server.api.get<CoordinatorAcceptancePageResponse>(`${path}/artifacts/A1-1/page`)).body.unmatched;
  // The Worker may still look at it.
  expect(await read()).toEqual([]);
  await emit(claude.turn({ inputs: [sent.inputId!], reply: 'Submitted A1-1.' }));
  await waitFor(async () => (await read()).length > 0);
  expect(await read()).toEqual([
    { item: 'C1', side: 'now', kind: 'image' },
    { item: 'C3', side: 'now', kind: 'text' },
  ]);
});

it('what waits for the user: one item a request, in the order of waiting with the Questions, before the Flags', async () => {
  const { server, id, submit, call, send, host, user } = await setup();
  const { db } = server.runtime;
  const { clock } = server;
  await submit('a.md', { title: 'Plan', for_user: 'the order' });
  await submit('b.md', { title: 'Phase one' });
  await submit('c.md', { title: 'Screens' });
  const wait = () => clock.advance(1000);
  expect(call('create_task', { title: 'Deploy', content: 'Deploy.' }).ok).toBe(true);
  expect(call('open_flag', { title: 'Key', impact: 'No deploy', blocking: true, links: ['T1'] }).ok).toBe(true);
  wait();
  expect(call('request_review', { artifacts: ['A2-1', 'A1-1'], note: 'Then phase one.' }).ok).toBe(true);
  wait();
  const options = [{ name: 'a' }, { name: 'b' }];
  expect(
    call('ask_user', { questions: [{ question: 'Which?', impact: 'It waits.', options, recommend: 'a' }] }).ok,
  ).toBe(true);
  wait();
  expect(call('request_review', { artifacts: ['A3-1'] }).ok).toBe(true);
  await submit('a.md', { title: 'Plan', kind: 'plan', for_user: 'the new order' });

  const listed = () => host.list(user).coordinators.find((c) => c.id === id)!;
  const { attention } = listed();
  expect(attention.map((a) => a.kind)).toEqual(['review', 'question', 'review', 'flag']);
  const [first] = coordinatorsRequests();
  expect(attention[0]).toEqual({
    kind: 'review',
    entry: first!.entry,
    artifacts: [
      { id: 'A2-1', title: 'Phase one', kind: null, forUser: null },
      { id: 'A1-2', title: 'Plan', kind: 'plan', forUser: 'the new order' },
    ],
    note: 'Then phase one.',
    since: first!.at,
    due: null,
  });
  const deck = () => deckAttention(db, {}, clock.now()).rows.filter((row) => row.coordinatorId === id);
  // The Deck orders by waiting alone.
  expect(deck().map((row) => row.kind)).toEqual(['flag', 'review', 'question', 'review']);
  expect(deck()[1]).toMatchObject(attention[0]!);
  expect(listed().attentionCount).toBe(4);
  expect(deckCoordinators(db, {}, clock.now()).rows[0]).toMatchObject({ attentionCount: 4 });

  // One of the two files dealt with: the request goes on with the other. Shelved: it waits no more.
  await send({ review: [{ artifact: 'A2-1', verdict: 'lgtm' }] });
  expect(listed().attention[0]).toMatchObject({ entry: first!.entry, artifacts: [{ id: 'A1-2' }] });
  await send({ review: [{ artifact: 'A1-2', verdict: 'shelved' }] });
  expect(listed().attention.map((a) => a.kind)).toEqual(['question', 'review', 'flag']);
  expect(deck()).toHaveLength(3);

  function coordinatorsRequests() {
    return host.coordinators.reviewRequests(id);
  }
});
