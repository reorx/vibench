import { deputyUnseenOf } from '@vibench/coordinator';
import { expect, it } from '@vibench/test-kit';
import { coordinatorProject, deviceId, started } from './support/coordinator.ts';
import { fullOverview } from './support/overview.ts';
import { reviewing } from './support/reviews.ts';

// The switch of autopilot through the Server's routes (kb/plans/2026-12-24-autopilot/deputy.md「接口变动」), and the
// fields that come with it. The rules of the switch itself: packages/coordinator/test/autopilot.test.ts.

const root = '/api/coordinators';
const OFF = { on: false, reviewMinutes: 30 };

async function setup() {
  const { server, dispatcher, project, host, user, coordinators } = await coordinatorProject();
  server.clock.freeze();
  const { api } = server;
  const id = await host.create(project.id, user);
  const other = await host.create(project.id, user);
  /** What every read says of it: the page's data, the list and the Deck's rows. */
  const reads = async (of: string) => {
    const { meta, summary } = (await fullOverview(api, `${root}/${of}`)).body;
    const find = (rows: { id: string }[]) => rows.find((each) => each.id === of);
    return {
      meta: meta.autopilot,
      summary: summary.autopilot,
      list: find((await api.get(root)).body.coordinators),
      deck: find((await api.get('/api/deck/coordinators')).body.rows),
    };
  };
  const shown = (autopilot: { on: boolean; reviewMinutes: number | null }) => ({
    meta: autopilot,
    summary: autopilot.on,
    list: { autopilot: autopilot.on, deputySeenSeq: null, deputyUnseen: 0 },
    deck: { autopilot: autopilot.on, deputyUnseen: 0 },
  });
  const patch = (body: unknown, of = id) => api.patch(`${root}/${of}`, body);
  return { server, dispatcher, api, host, coordinators, id, other, path: `${root}/${id}`, reads, shown, patch };
}

it('PATCH 打开、改时间、关掉，工作页、列表和首页都读得到，别的 Coordinator 不变', async () => {
  const { id, other, reads, shown, patch, host } = await setup();
  expect(await reads(id)).toMatchObject(shown(OFF));

  expect(await patch({ autopilot: { on: true } })).toMatchObject({
    status: 200,
    body: {
      rev: expect.any(Number),
      summary: { id, autopilot: true },
      meta: { autopilot: { on: true, reviewMinutes: 30 } },
    },
  });
  expect(await reads(id)).toMatchObject(shown({ on: true, reviewMinutes: 30 }));
  // 发给所有登录的推送里有开关，没有个人的进度。
  expect(host.updated(id)).toMatchObject({ summary: { autopilot: true, deputySeenSeq: null, deputyUnseen: null } });

  for (const reviewMinutes of [1, 1_440, null]) {
    expect(await patch({ autopilot: { reviewMinutes } })).toMatchObject({ status: 200 });
    expect(await reads(id)).toMatchObject(shown({ on: true, reviewMinutes }));
  }
  expect(await patch({ autopilot: { on: false, reviewMinutes: 60 } })).toMatchObject({ status: 200 });
  expect(await reads(id)).toMatchObject(shown({ on: false, reviewMinutes: 60 }));
  expect(await reads(other)).toMatchObject(shown(OFF));
});

it('越界的分钟数、空的和不认识的都不收，什么也不改', async () => {
  const { id, reads, shown, patch } = await setup();
  const invalid = [
    ...[0, -1, 1_441, 1.5, '30', true].map((reviewMinutes) => ({ on: true, reviewMinutes })),
    ...[{}, null, true, { on: 'on' }, { on: null }, { on: true, since: 'now' }],
  ];
  for (const autopilot of invalid)
    expect(await patch({ autopilot })).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
  expect(await patch({ title: ' \n', autopilot: { on: true } })).toMatchObject({ status: 400 });
  expect(await reads(id)).toMatchObject(shown(OFF));
  expect(await patch({ title: '新标题', autopilot: { on: true } })).toMatchObject({
    status: 200,
    body: { meta: { title: '新标题', autopilot: { on: true } } },
  });
});

it('结束时关掉，等待时间留着；结束以后不能改，重新打开还是关的', async () => {
  const { api, id, path, reads, shown, patch } = await setup();
  await patch({ autopilot: { on: true, reviewMinutes: 120 } });
  expect(await api.post(`${path}/end`)).toMatchObject({ status: 200 });
  const ended = shown({ on: false, reviewMinutes: 120 });
  expect(await reads(id)).toMatchObject(ended);
  expect(await patch({ autopilot: { on: true } })).toMatchObject({
    status: 409,
    body: { error: { code: 'coordinator_ended' } },
  });
  expect(await api.post(`${path}/reopen`)).toMatchObject({ status: 200 });
  expect(await reads(id)).toMatchObject(ended);
});

/** A Coordinator with autopilot on whose Router asked these many Questions, and what the deputy says of them. */
async function asked(count: number) {
  const env = await coordinatorProject();
  const { server, dispatcher, coordinators } = env;
  const { id, path, call, submit } = await reviewing(env);
  const { api } = server;
  expect(await api.patch(path, { autopilot: { on: true } })).toMatchObject({ status: 200 });
  const ask = (n: number) =>
    call('ask_user', { questions: Array.from({ length: n }, (_, i) => question(`Question ${i + 1}?`)) });
  const before = dispatcher.commandsNamed('session.start').length;
  expect(ask(count).ok).toBe(true);
  const deputy = (await dispatcher.waitForCommand('session.start', before)).payload.sessionId as string;
  await started(dispatcher, deputy);
  const judge = (answers: { id: string; why: string; leave: boolean; sure: number }[]) =>
    coordinators.callTool({ coordinatorId: id, sessionId: deputy }, 'answer_questions', { answers });
  const read = async () => {
    const { questions, summary, workers } = (await fullOverview(api, path)).body;
    const find = (rows: { id: string }[]) => rows.find((each) => each.id === id) as unknown as Row;
    const list = find((await api.get(root)).body.coordinators);
    const deck = find((await api.get('/api/deck/coordinators')).body.rows);
    const waiting = (await api.get('/api/deck/attention')).body.rows as { kind: string }[];
    return { questions, summary, workers, list, deck, waiting };
  };
  return { env, api, id, path, call, submit, ask, deputy, judge, read };
}

type Row = { deputyUnseen: number | null; deputySeenSeq?: number | null; activeWorkerCount: number };
const question = (text: string) => ({
  ...{ question: text, impact: 'It waits.', options: [{ name: 'a' }, { name: 'b' }], recommend: 'a' },
});

it('deputy 在看的题谁也不用等；定了的和留下的带着理由，只有留下的算等待事项，deputy 不算 Worker', async () => {
  const { judge, read, submit, call } = await asked(3);
  const looked = await read();
  const judging = { state: 'judging', why: null, sure: null, entry: null };
  expect(looked.questions.map((q) => [q.status, q.deputy])).toEqual(Array(3).fill(['open', judging]));
  expect([looked.summary.attention, looked.summary.attentionCount, looked.waiting]).toEqual([[], 0, []]);
  // 工作页看得到它，数目里没有它。
  expect(looked.workers.map(({ name, role }) => [name, role])).toEqual([
    ['builder', null],
    ['deputy', 'deputy'],
  ]);
  for (const { activeWorkerCount } of [looked.summary, looked.list, looked.deck]) expect(activeWorkerCount).toBe(1);

  expect(
    judge([
      { id: 'Q1', why: '颜色，和他们以前选的一样。', leave: false, sure: 91 },
      { id: 'Q2', why: '两种都说得通。', leave: false, sure: 52 },
      { id: 'Q3', why: '要公开发布。', leave: true, sure: 88 },
    ]),
  ).toMatchObject({ ok: true });
  // 文件的期限等「到点先开工」做好（总 plan 的第 5 步）。
  await submit('plan.md', { title: 'Plan' });
  expect(call('request_review', { artifacts: ['A1-1'] }).ok).toBe(true);
  const { questions, summary, waiting } = await read();
  expect(questions.map((q) => [q.status, q.answeredBy, q.answer, q.deputy])).toEqual([
    [
      ...['answered', 'deputy', { option: 'a' }],
      { state: 'decided', why: '颜色，和他们以前选的一样。', sure: 91, entry: expect.any(Number) },
    ],
    ['open', null, null, { state: 'left', why: '两种都说得通。', sure: 52, entry: null }],
    ['open', null, null, { state: 'left', why: '要公开发布。', sure: 88, entry: null }],
  ]);
  const group = { kind: 'question', n: 2, count: 2, question: 'Question 2?' };
  expect(summary.attention).toMatchObject([group, { kind: 'review', due: null }]);
  expect(waiting).toMatchObject([group, { kind: 'review', due: null }]);
});

it('没看过的数目按用户算，看过就清零；位置只往前，不当成读过 Thread', async () => {
  const { api, env, id, path, judge, read, ask } = await asked(2);
  const seen = (seq: unknown, of = path) => api.put(`${of}/deputy-seen`, { seq });
  const marks = ({ summary, list, deck }: Awaited<ReturnType<typeof read>>) => [
    [summary.deputySeenSeq, summary.deputyUnseen],
    [list.deputySeenSeq, list.deputyUnseen],
    deck.deputyUnseen,
  ];
  expect(marks(await read())).toEqual([[null, 0], [null, 0], 0]);
  judge(['Q1', 'Q2'].map((q) => ({ id: q, why: '好改。', leave: false, sure: 90 })));
  const taken = await read();
  expect(marks(taken)).toEqual([[null, 2], [null, 2], 2]);
  const { entry } = taken.questions[0]!.deputy!;
  for (const seq of [0, 1.5, '1', null]) expect(await seen(seq)).toMatchObject({ status: 400 });
  expect(await seen(10_000)).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
  expect(await seen(1, `${root}/crd_none`)).toMatchObject({ status: 404 });
  expect(await seen(entry! - 1)).toMatchObject({ status: 200, body: { deputySeenSeq: entry! - 1 } });
  expect(marks(await read())[2]).toBe(2);
  expect((await seen(entry)).body).toEqual({ deputySeenSeq: entry });
  expect((await seen(1)).body).toEqual({ deputySeenSeq: entry });
  const after = await read();
  expect(marks(after)).toEqual([[entry, 0], [entry, 0], 0]);
  expect([after.summary.readSeq, after.questions[0]!.status]).toEqual([null, 'answered']);
  // 之后读 Thread、再定新的，两个进度各走各的。
  expect((await api.put(`${path}/read`, { seq: 1 })).body).toEqual({ readSeq: 1 });
  expect(ask(1).ok).toBe(true);
  judge([{ id: 'Q3', why: '好改。', leave: false, sure: 90 }]);
  const again = await read();
  expect(marks(again)).toEqual([[entry, 1], [entry, 1], 1]);
  expect(again.summary.readSeq).toBe(1);
  // 别的用户还没看过；发给所有登录的推送里没有个人的进度。
  const { coordinators, host } = env;
  expect(coordinators.readMarks('someone', id).get(id)).toBeUndefined();
  expect(deputyUnseenOf(env.server.runtime.db, [id], 'someone').get(id)).toBe(3);
  expect(host.updated(id)).toMatchObject({ summary: { deputySeenSeq: null, deputyUnseen: null } });
});

it('改 deputy 定了的题：只改列出的那一道，记下原来选的', async () => {
  const { api, path, judge, read } = await asked(3);
  judge([
    { id: 'Q1', why: '好改。', leave: false, sure: 90 },
    { id: 'Q2', why: '说不准。', leave: false, sure: 40 },
  ]);
  const { askedEntry } = (await read()).questions[0]!;
  const answer = `${path}/question-groups/${askedEntry}/answer`;
  expect(await api.post(answer, { answers: [], change: false })).toMatchObject({ status: 400 });
  const changed = await api.post(answer, { answers: [{ n: 1, option: 'b' }], change: true });
  expect(changed).toMatchObject({
    status: 200,
    body: {
      questions: [
        { status: 'answered', answer: { option: 'b' }, deputy: { state: 'decided', sure: 90 } },
        { status: 'open', deputy: { state: 'left' } },
        { status: 'open', deputy: { state: 'judging' } },
      ],
      entry: { kind: 'user.answer', content: { answers: [{ n: 1, option: 'b' }], changed: [{ n: 1, from: 'a' }] } },
    },
  });
  expect((await read()).summary.deputyUnseen).toBe(0);
});

it('没有能运行 deputy 的模型：打不开并说明原因，同时改的标题也不生效', async () => {
  const { dispatcher, api, id, patch, reads, shown } = await setup();
  dispatcher.on('agent.inspect', ({ name, payload: { agent } }) => ({
    ...{ kind: 'result', name, ok: true },
    payload: { agent, installed: false, authenticated: false, models: [] },
  }));
  expect(await api.get(`/api/devices/${deviceId}/agents?refresh=1`)).toMatchObject({ status: 200 });
  expect(await patch({ title: '新标题', autopilot: { on: true } })).toMatchObject({
    status: 409,
    body: { error: { code: 'deputy_unavailable', message: '没有能运行 deputy 的模型，autopilot 没有打开' } },
  });
  expect(await reads(id)).toMatchObject(shown(OFF));
  expect((await fullOverview(api, `${root}/${id}`)).body.meta.title).toBeNull();
});
