import { deputyUnseenOf } from '@vibench/coordinator';
import { DEPUTY_PROMPT, DEPUTY_PROMPT_FIXED } from '@vibench/prompts';
import { expect, it } from '@vibench/test-kit';
import { coordinatorProject, deviceId, started } from './support/coordinator.ts';
import { fullOverview } from './support/overview.ts';
import { fc } from './support/property.ts';
import { coordinatorGroupAnswerBody } from '../src/http/schemas.ts';
import { questionView } from '../src/domain/coordinator-views.ts';
import { reviewing } from './support/reviews.ts';

// The switch of autopilot through the Server's routes (kb/plans/2026-12-24-autopilot/deputy.md「接口变动」), and the
// fields that come with it. The rules of the switch itself: packages/coordinator/test/autopilot.test.ts.

const root = '/api/coordinators';
const OFF = { level: 'off' };

it('主机时段和原样保存的偏好都有并发保护，手动覆盖单独列出', async () => {
  const { api, id, patch, reads, server } = await setup();
  const events: string[] = [];
  const unsubscribe = server.runtime.bus.subscribe(({ type }) => {
    if (type === 'autopilot.updated') events.push(type);
  });
  const path = '/api/autopilot';
  const { body: initial } = await api.get(path);
  expect(initial).toEqual({
    always: false,
    day: expect.any(Array),
    timeZone: expect.any(String),
    preferences: '',
    preferencesBy: null,
    coordinators: [],
    deputy: { ready: true, reason: null },
  });
  expect(initial.day.map(({ rest }: { rest: string | null }) => rest)).not.toContain('low');
  expect(await reads(id)).toMatchObject({ summary: false, meta: OFF });
  const day = [{ from: '00:00', rest: 'mid' }];
  for (const bad of [[], [...day, ...day], [{ from: '24:00', rest: null }], [{ from: '00:00', rest: 'top' }]]) {
    expect((await api.put(path + '/day', { day: bad, was: initial.day })).status).toBe(400);
  }
  expect((await api.put(path + '/day', { day, was: initial.day })).status).toBe(200);
  expect((await api.put(path + '/day', { day: initial.day, was: initial.day })).status).toBe(409);
  expect(await reads(id)).toMatchObject({ summary: true, meta: { level: 'mid', by: 'schedule', part: 'rest' } });
  await patch({ autopilot: { level: 'off' } });
  const text = '  # 标题\n\n- 先问我\n';
  expect((await api.put(path + '/preferences', { text, was: '' })).status).toBe(200);
  expect((await api.put(path + '/preferences', { text: '', was: '' })).status).toBe(409);
  expect((await api.put(path + '/preferences', { text: 'a'.repeat(10001), was: text })).status).toBe(400);
  expect((await api.put(path + '/preferences', { text, was: text })).status).toBe(200);
  unsubscribe();
  expect(events).toEqual(['autopilot.updated', 'autopilot.updated']);
  expect((await api.get(path)).body).toMatchObject({
    day,
    preferences: text,
    preferencesBy: { by: 'user', coordinatorId: null },
    coordinators: [{ id, level: 'off', until: expect.any(String) }],
  });
});

it('deputy 的系统提示词原样保存，别处改过、空的和太长的都不收，恢复后和没改过一样', async () => {
  const { api, server } = await setup();
  let events = 0;
  const unsubscribe = server.runtime.bus.subscribe(({ type }) => void (type === 'autopilot.updated' && events++));
  const path = '/api/autopilot/prompt';
  const { body: own } = await api.get(path);
  expect(own).toEqual({
    text: DEPUTY_PROMPT,
    builtin: DEPUTY_PROMPT,
    fixed: [...DEPUTY_PROMPT_FIXED],
    changedAt: null,
    outdated: false,
  });
  const text = '  $& {{别的}} {{rate}}%\n\n';
  const saved = { ...own, text, changedAt: server.clock.now().toISOString() };
  expect(await api.put(path, { text, was: own.text })).toMatchObject({ status: 200, body: saved });
  expect(await api.put(path, { text: 'x', was: own.text })).toMatchObject({
    status: 409,
    body: { error: { code: 'deputy_prompt_changed', message: '系统提示词刚在别处改过' } },
  });
  for (const bad of [' \n', 'a'.repeat(20_001)])
    expect(await api.put(path, { text: bad, was: text })).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_deputy_prompt' } },
    });
  expect((await api.get(path)).body).toEqual(saved);
  expect(await api.put(path, { text: own.text, was: text })).toMatchObject({ status: 200, body: own });
  unsubscribe();
  expect(events).toBe(2);
});

it('不标注时，整组提交的 JSON 原样通过，不补字段或改动空白', () => {
  const original = '{"note":" note ","answers":[{"n":1,"option":"a","text":"  more\\n"},{"n":3,"text":"  words "}]}';
  expect(JSON.stringify(coordinatorGroupAnswerBody.parse(JSON.parse(original)))).toBe(original);
});

it('按组试答不露出判断，主动看过就记下，补标只改本题，偏好可以撤销', async () => {
  const env = await coordinatorProject();
  const {
    server: { api },
    dispatcher,
    coordinators,
  } = env;
  const { id, path, call } = await reviewing(env);
  const settings = '/api/autopilot';
  const passages = settings + '/preferences/passages';
  const base = path + '/questions/';
  expect((await api.get(settings)).body.always).toBe(false);
  expect((await api.put(settings + '/always', { on: true })).body.always).toBe(true);
  const before = dispatcher.commandsNamed('session.start').length;
  expect(call('ask_user', { questions: [question('First?'), question('Second?')] })).toEqual({
    ok: true,
    text: 'Q1, Q2',
  });
  const group = coordinators.questions(id)[0]!.askedEntry;
  const deputy = (await dispatcher.waitForCommand('session.start', before)).payload.sessionId as string;
  await started(dispatcher, deputy);
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: deputy }, 'answer_questions', {
      answers: ['Q1', 'Q2'].map((id) => ({ id, why: 'blind reason', touches: 'dev', sure: 71 })),
    }).ok,
  ).toBe(true);
  const q = coordinators.questions(id)[0]!;
  const refs = coordinators.questionReferences(id);
  fc.assert(
    fc.property(
      fc.constantFrom('asked' as const, 'always' as const),
      fc.string(),
      fc.string(),
      fc.integer({ min: 0, max: 100 }),
      (look, why, instead, sure) => {
        const deputy = { ...q.deputy, state: 'left' as const, look, why: 'secret' + why, instead, sure };
        expect(questionView({ ...q, deputy }, refs).deputy).toEqual({ state: 'left', look, shown: false, ready: true });
      },
    ),
  );
  for (const route of [
    path + '/workers/deputy/items',
    '/api/sessions/' + deputy + '/items',
    path + '/context/sessions/' + deputy,
  ])
    expect((await api.get(route)).status).toBe(404);
  const hidden = { state: 'left', look: 'always', shown: false, ready: true };
  expect((await fullOverview(api, path)).body.questions[0]!.deputy).toEqual(hidden);
  expect((await api.post(base + group + '/look')).body.questions[0].deputy).toEqual(hidden);
  expect((await api.post(base + '1/shown')).body.deputy).toMatchObject({ shown: true, why: 'blind reason', sure: 71 });
  expect((await api.patch(base + '1/feedback', { deputy: 'wrong' })).body.feedback.deputy).toBe('wrong');
  const text = '  keep spaces\n';
  const add = () => api.post(passages, { text, coordinatorId: id, question: 1, projectOnly: true });
  const {
    body: { version },
  } = await add();
  expect((await api.get(settings)).body.preferences).toContain(text);
  expect((await api.delete(passages + '/' + version)).status).toBe(204);
  expect((await api.get(settings)).body.preferences).toBe('');
  const second = await add();
  const was = (await api.get(settings)).body.preferences;
  expect((await api.put(settings + '/preferences', { was, text: was.replace('keep', 'edited') })).status).toBe(200);
  expect((await api.delete(passages + '/' + second.body.version)).status).toBe(409);
  const answer = await api.post(path + '/question-groups/' + group + '/answer', {
    answers: [
      { n: 1, option: 'b', needless: true, differs: 'idea', why: 'private' },
      { n: 2, option: 'a' },
    ],
  });
  expect(answer.body.questions[0].feedback).toMatchObject({
    needless: true,
    differs: 'idea',
    why: 'private',
    deputy: 'wrong',
  });
  expect(JSON.stringify(answer.body.entry)).not.toContain('private');
  expect(answer.body.questions[1].deputy.why).toBe('blind reason');
  expect((await api.get('/api/sessions/' + deputy + '/items')).status).toBe(200);
  expect((await api.get(settings + '/accuracy')).body.counted).toBe(1);
  expect((await api.post(base + group + '/look')).status).toBe(409);
  expect((await api.patch(base + '1/feedback', { needless: false, why: null })).body.feedback.why).toBeUndefined();
  expect((await api.patch(base + '1/feedback', { preferences: [] })).status).toBe(400);
  expect((await api.patch(path, { title: 'Sample title' })).status).toBe(200);
  expect((await api.post(path + '/end')).status).toBe(200);
  expect((await api.get(settings + '/accuracy')).body.levels[1].questions).toEqual([
    { coordinatorId: id, n: 2, title: 'Sample title', question: 'Second?', result: 'same' },
  ]);
});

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
  const shown = (autopilot: { level: string }) => ({
    meta: autopilot,
    summary: autopilot.level !== 'off',
    list: { autopilot: autopilot.level !== 'off', deputySeenSeq: null, deputyUnseen: 0 },
    deck: { autopilot: autopilot.level !== 'off', deputyUnseen: 0 },
  });
  const patch = (body: unknown, of = id) => api.patch(`${root}/${of}`, body);
  return { server, dispatcher, api, host, coordinators, id, other, path: `${root}/${id}`, reads, shown, patch };
}

it('PATCH 打开、改时间、关掉，工作页、列表和首页都读得到，别的 Coordinator 不变', async () => {
  const { id, other, reads, shown, patch, host } = await setup();
  expect(await reads(id)).toMatchObject(shown(OFF));

  expect(await patch({ autopilot: { level: 'low' } })).toMatchObject({
    status: 200,
    body: {
      rev: expect.any(Number),
      summary: { id, autopilot: true },
      meta: { autopilot: { level: 'low' } },
    },
  });
  expect(await reads(id)).toMatchObject(shown({ level: 'low' }));
  // 发给所有登录的推送里有开关，没有个人的进度。
  expect(host.updated(id)).toMatchObject({ summary: { autopilot: true, deputySeenSeq: null, deputyUnseen: null } });

  for (const minutes of [30, 60, 120]) {
    expect(await patch({ autopilot: { level: 'mid', minutes } })).toMatchObject({ status: 200 });
    expect(await reads(id)).toMatchObject(shown({ level: 'mid' }));
  }
  expect(await patch({ autopilot: { follow: true } })).toMatchObject({ status: 200 });
  expect(await reads(id)).toMatchObject(shown(OFF));
  expect(await reads(other)).toMatchObject(shown(OFF));
});

it('越界的分钟数、空的和不认识的都不收，什么也不改', async () => {
  const { id, reads, shown, patch } = await setup();
  const invalid = [
    ...[0, -1, 90, 1.5, '30', true].map((minutes) => ({ level: 'low', minutes })),
    { on: true },
    { level: 'low', reviewMinutes: 30 },
    { level: 'off', follow: true },
    { follow: false },
    ...[{}, null, true, { on: 'on' }, { on: null }, { on: true, since: 'now' }],
  ];
  for (const autopilot of invalid)
    expect(await patch({ autopilot })).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
  expect(await patch({ title: ' \n', autopilot: { level: 'low' } })).toMatchObject({ status: 400 });
  expect(await reads(id)).toMatchObject(shown(OFF));
  expect(await patch({ title: '新标题', autopilot: { level: 'low' } })).toMatchObject({
    status: 200,
    body: { meta: { title: '新标题', autopilot: { level: 'low' } } },
  });
});

it('结束时关掉；结束以后不能改，重新打开还是关的', async () => {
  const { api, id, path, reads, shown, patch } = await setup();
  await patch({ autopilot: { level: 'mid', minutes: 120 } });
  expect(await api.post(`${path}/end`)).toMatchObject({ status: 200 });
  const ended = shown(OFF);
  expect(await reads(id)).toMatchObject(ended);
  expect(await patch({ autopilot: { level: 'low' } })).toMatchObject({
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
  expect(await api.patch(path, { autopilot: { level: 'low' } })).toMatchObject({ status: 200 });
  const ask = (n: number) =>
    call('ask_user', { questions: Array.from({ length: n }, (_, i) => question(`Question ${i + 1}?`)) });
  const before = dispatcher.commandsNamed('session.start').length;
  expect(ask(count).ok).toBe(true);
  const deputy = (await dispatcher.waitForCommand('session.start', before)).payload.sessionId as string;
  await started(dispatcher, deputy);
  const judge = (answers: { id: string; why: string; touches: string; sure: number }[]) =>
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
  const judging = { state: 'judging', touches: null, missing: null, why: null, sure: null, entry: null };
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
      { id: 'Q1', why: '颜色，和他们以前选的一样。', touches: 'easy', sure: 91 },
      { id: 'Q2', why: '两种都说得通。', touches: 'easy', sure: 52 },
      { id: 'Q3', why: '要公开发布。', touches: 'live', sure: 88 },
    ]),
  ).toMatchObject({ ok: true });
  // 文件还在等用户审阅。
  await submit('plan.md', { title: 'Plan' });
  expect(call('request_review', { artifacts: ['A1-1'] }).ok).toBe(true);
  const { questions, summary, waiting } = await read();
  expect(questions.map((q) => [q.status, q.answeredBy, q.answer, q.deputy])).toEqual([
    [
      ...['answered', 'deputy', { option: 'a' }],
      {
        state: 'decided',
        touches: 'easy',
        missing: null,
        why: '颜色，和他们以前选的一样。',
        sure: 91,
        entry: expect.any(Number),
      },
    ],
    [
      'open',
      null,
      null,
      { state: 'left', touches: 'easy', missing: null, why: '两种都说得通。', sure: 52, entry: null },
    ],
    ['open', null, null, { state: 'left', touches: 'live', missing: null, why: '要公开发布。', sure: 88, entry: null }],
  ]);
  const group = { kind: 'question', n: 2, count: 2, question: 'Question 2?' };
  expect(summary.attention).toMatchObject([group, { kind: 'review' }]);
  expect(waiting).toMatchObject([group, { kind: 'review' }]);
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
  judge(['Q1', 'Q2'].map((q) => ({ id: q, why: '好改。', touches: 'easy', sure: 90 })));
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
  judge([{ id: 'Q3', why: '好改。', touches: 'easy', sure: 90 }]);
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
    { id: 'Q1', why: '好改。', touches: 'easy', sure: 90 },
    { id: 'Q2', why: '说不准。', touches: 'easy', sure: 40 },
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
  expect(await patch({ title: '新标题', autopilot: { level: 'low' } })).toMatchObject({
    status: 409,
    body: { error: { code: 'deputy_unavailable', message: '没有能运行 deputy 的模型，autopilot 没有打开' } },
  });
  expect(await reads(id)).toMatchObject(shown(OFF));
  expect((await fullOverview(api, `${root}/${id}`)).body.meta.title).toBeNull();
});

it('换到推到底后题可退回，文件先开工和等用户并存，Thread 只发公开字段', async () => {
  const { api, path, env, id, call, deputy, submit } = await asked(1);
  const file = await submit('design.html', { kind: 'plan' });
  expect(call('request_review', { artifacts: [file] }).ok).toBe(true);
  expect((await api.patch(path, { autopilot: { level: 'high' } })).status).toBe(200);
  const tool = (name: string, args: object) =>
    env.coordinators.callTool({ coordinatorId: id, sessionId: deputy }, name, args);
  expect(
    tool('answer_questions', { answers: [{ id: 'Q1', touches: 'live', missing: 'backup', why: 'D1', sure: 90 }] }).ok,
  ).toBe(true);
  expect(tool('review_file', { id: file, choices: [] }).ok).toBe(true);
  const { questions, reviews } = (await fullOverview(api, path)).body;
  expect(questions).toMatchObject([
    { status: 'cancelled', cancelledBy: 'deputy', deputy: { state: 'returned', missing: 'backup', touches: 'live' } },
  ]);
  expect(reviews).toMatchObject([
    { state: 'waiting', started: expect.any(String), deputy: { state: 'done', version: 1 } },
  ]);
  const { entries } = (await api.get(path + '/thread')).body;
  expect(entries.map((e: { content: object }) => e.content)).toContainEqual({
    event: 'file_reviewed',
    id: file,
    leave: [],
  });
});
