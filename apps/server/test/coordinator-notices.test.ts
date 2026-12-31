import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { expect, it } from '@vibench/test-kit';
import { API_VERSION } from '@vibench/connection/version';
import { crdCoordinators, crdQuestions, crdNotices, crdRouterSessions } from '@vibench/coordinator';
import { claude, type NativeEvent } from '@vibench/sessions/testing';
import { coordinatorNoticeDeliveries, pushSubscriptions } from '../src/db/schema.ts';
import { pushTopic } from '../src/domain/push.ts';
import { coordinatorProject } from './support/coordinator.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { reviewing } from './support/reviews.ts';
import { removeAfter, startFileTestServer, startTestServer } from './support/harness.ts';
import {
  another,
  asking,
  deliveries,
  flush,
  LAPTOP,
  notices,
  PHONE,
  pushService,
  question,
  settle,
  subscribe,
  tick,
} from './support/notices.ts';

// 11b of kb/plans/coordinator/http-and-push.md「通知」: a Coordinator's notices delivered to every Web Push
// subscription, each one accounted for apart (criterion 5). The PushService is the real one; the sender is
// the test's, answering each send as told; the clock is frozen and moved by hand, and the scheduler is run
// by hand (tick) or by the package's change notice. A crash is harness.crash(): no bookkeeping after it.

const MIN = 60_000;
const HOUR = 60 * MIN;
const options = { agentSessions: { tickMs: 0 } };
const NEW_PHONE = 'https://web.push.apple.com/new-phone';
const NOTICES_MIGRATION = '20261214050234_coordinator_notice_deliveries';

/** The Router's session on the fake device says these, and the Server has them. */
async function emit(dispatcher: FakeDispatcher, sessionId: string, events: NativeEvent[]) {
  let last = 0;
  for (const event of events) {
    const fixture = event.name === 'session.message' ? 'event.session.message.assistant' : `event.${event.name}`;
    last = dispatcher.emit(fixture, { sessionId, name: event.name, payload: event.payload } as never).seq;
  }
  await dispatcher.waitForAck(sessionId, last);
}

async function presenceCase(recent: boolean) {
  const push = pushService();
  const server = await startTestServer({}, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id, call, coordinators } = await asking(server, true);
  coordinators.markRead(id, 'u', 1);
  if (!recent) server.clock.advance(MIN + 1);
  expect(call('ask_user', { questions: [question('Choice?')] }).ok).toBe(true);
  await settle(server);
  return {
    server,
    push,
    id,
    active: (ms = 0) => coordinators.markActive(id, 'u', new Date(server.clock.now().getTime() - ms).toISOString()),
  };
}

it.each([false, true])('creates no delivery until due, including across a pause (recent %s)', async (recent) => {
  const { server, push, id } = await presenceCase(recent);
  const scheduler = server.runtime.coordinatorNotices;
  scheduler.halt();
  server.clock.advance((recent ? MIN : 5000) - 1);
  scheduler.resume();
  await tick(server);
  expect(deliveries(server)).toEqual([]);
  expect(push.sent).toHaveLength(0);
  expect(notices(server, id)[0]!.settledAs).toBeNull();
  scheduler.halt();
  server.clock.advance(1);
  scheduler.resume();
  await tick(server);
  expect(push.sent).toHaveLength(1);
  expect(notices(server, id)[0]!.settledAs).toBe('delivered');
});

it('settles seen without creating a delivery', async () => {
  const { server, push, id, active } = await presenceCase(false);
  server.clock.advance(1);
  active();
  await tick(server);
  expect(notices(server, id)[0]!.settledAs).toBe('seen');
  expect(deliveries(server)).toEqual([]);
  expect(push.sent).toHaveLength(0);
});

it.each([false, true])(
  'a late pre-notice input cannot delay the retry, a later action can still stop it (later action %s)',
  async (acts) => {
    const { server, push, id, active } = await presenceCase(false);
    push.answers.set(PHONE, 503);
    await tick(server, 5000);
    expect(deliveries(server)[0]).toMatchObject({ state: 'pending', attempts: 1 });
    active(6000);
    await tick(server, 29_999);
    expect(push.sent).toHaveLength(1);
    if (acts) active();
    await tick(server, 1);
    expect(push.sent).toHaveLength(acts ? 1 : 2);
    expect(notices(server, id)[0]!.settledAs).toBe(acts ? 'seen' : 'no_targets');
  },
);

const immediate = { coordinatorLimits: { noticeGraceMs: 0 } };

it('lists only this account and subscription’s sent notices, without text, for exactly a day', async () => {
  const opened: unknown[] = [];
  const server = await startTestServer(immediate, undefined, {
    ...options,
    pushSender: pushService().sender,
    logger: {
      info(message, fields) {
        if (message === 'opened notice on return') opened.push(fields);
      },
      warn() {},
      error() {},
    },
  });
  const subscriptionId = await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  call('ask_user', { questions: [question('A private question?')] });
  await settle(server);
  const key = id + ':' + notices(server, id)[0]!.id;
  const path = '/api/push/notices';
  const body = { endpoint: PHONE };
  const other = await another(server);
  expect((await other.post(path, body)).body).toEqual({ notices: [] });
  expect((await server.api.post(path, { endpoint: LAPTOP })).body).toEqual({ notices: [] });
  server.clock.advance(24 * HOUR);
  expect((await server.api.post(path, body)).body).toEqual({
    notices: [
      { key, event: 'question', entry: `/notification?host=local&version=${API_VERSION}&coordinator=${id}&question=1` },
    ],
  });
  await other.post(path + '/opened', { ...body, key });
  await server.api.post(path + '/opened', { ...body, key: id + ':200' });
  expect(opened).toEqual([]);
  expect((await server.api.post(path + '/opened', { ...body, key })).status).toBe(204);
  expect((await server.api.post(path + '/opened', { ...body, key, text: 'private' })).status).toBe(400);
  server.clock.advance(1);
  expect((await server.api.post(path, body)).body).toEqual({ notices: [] });
  await server.api.post(path + '/opened', { ...body, key });
  expect(opened).toEqual([{ subscriptionId, noticeId: key, sentAt: deliveries(server)[0]!.settledAt }]);
});

it('returns the last 100 in order, including page deliveries, excluding failed attempts', async () => {
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: pushService().sender });
  await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  call('ask_user', { questions: [question('A private question?')] });
  await settle(server);
  const notice = notices(server, id)[0]!;
  const delivery = deliveries(server)[0]!;
  const ids = Array.from({ length: 102 }, (_, i) => i + 2);
  server.runtime.db
    .insert(crdNotices)
    .values(ids.map((n) => ({ ...notice, id: n, ref: 'Q' + n })))
    .run();
  server.runtime.db
    .insert(coordinatorNoticeDeliveries)
    .values(
      ids.map((n) => ({
        ...delivery,
        noticeId: n,
        attempts: 0,
        state: n === 103 ? ('pending' as const) : delivery.state,
      })),
    )
    .run();
  const result = await server.api.post('/api/push/notices', { endpoint: PHONE });
  expect(result.body.notices.map((item: { key: string }) => item.key)).toEqual(
    ids.slice(1, -1).map((n) => id + ':' + n),
  );
});

it('a group of three Questions: one push to each subscription, with the IDs to find it; not again', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  await subscribe(server, LAPTOP);
  const { id, call } = await asking(server);
  await server.api.patch(`/api/coordinators/${id}`, { title: '结账页改版' });
  expect(
    call('ask_user', { questions: [question('Which database?'), question('Which cache?'), question('Which queue?')] })
      .ok,
  ).toBe(true);
  await settle(server);
  const [asked] = notices(server, id);
  const notice = {
    kind: 'coordinator',
    noticeId: `${id}:${asked!.id}`,
    coordinator: { id, title: '结账页改版', project: expect.any(String) },
    event: 'question',
    ref: 'Q1',
    occurrence: 1,
    text: 'Which database?',
    question: {
      forWorker: null,
      count: 3,
      files: 0,
      filesKind: null,
      askedEntry: (asked!.payload as { askedEntry: number }).askedEntry,
      waitedMinutes: null,
      across: null,
    },
  };
  expect(push.sent.map((s) => [s.endpoint, s.envelope, s.topic])).toEqual(
    [PHONE, LAPTOP].map((endpoint) => [
      endpoint,
      { apiVersion: API_VERSION, hostId: null, notice },
      pushTopic('local', null, `crd:${id}:question:Q1`),
    ]),
  );
  expect(notices(server, id)[0]).toMatchObject({ settledAs: 'delivered' });
  expect(deliveries(server).map((d) => d.state)).toEqual(['sent', 'sent']);
  await tick(server, HOUR);
  expect(push.sent).toHaveLength(2);
});

it('names the two Coordinators at send time and keeps one topic when the oldest is muted', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id, call, coordinators } = await asking(server);
  coordinators.setAutopilotDay([{ from: '00:00', rest: null }], coordinators.autopilotSettings().day);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  const other = 'crd_other';
  const db = server.runtime.db;
  const original = db.select().from(crdCoordinators).where(eq(crdCoordinators.id, id)).get()!;
  db.insert(crdCoordinators)
    .values({ ...original, id: other, title: '文档站' })
    .run();
  const q = db.select().from(crdQuestions).where(eq(crdQuestions.coordinatorId, id)).get()!;
  db.insert(crdQuestions)
    .values({ ...q, coordinatorId: other, statusSince: server.clock.now().toISOString() })
    .run();
  server.clock.advance(10 * MIN);
  coordinators.tick();
  coordinators.rename(id, '结账页改版');
  await tick(server);
  const first = push.notices().at(-1)!;
  expect(first).toMatchObject({
    event: 'question_reminder',
    question: {
      count: 2,
      across: {
        coordinators: 2,
        top: expect.arrayContaining([
          expect.objectContaining({ title: '文档站', things: 1 }),
          expect.objectContaining({ title: '结账页改版', things: 1 }),
        ]),
      },
    },
  });
  const sent = await server.api.post('/api/push/notices', { endpoint: PHONE });
  expect(sent.body.notices.at(-1).entry).toBe('/notification?host=local&version=' + API_VERSION + '&page=waits');
  coordinators.setNoticeMute(id, { until: null });
  server.clock.advance(20 * MIN);
  coordinators.tick();
  await tick(server);
  expect(push.notices().at(-1)).toMatchObject({
    event: 'question_reminder',
    coordinator: { id: other },
    question: { count: 1, across: null },
  });
  expect(push.sent.slice(1).map((s) => s.topic)).toEqual(
    Array(2).fill(pushTopic('local', null, 'crd:question_reminder')),
  );
});

it('a Coordinator has one reminder topic even when the oldest group changes, separate from each initial push', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id, call, coordinators } = await asking(server);
  coordinators.setAutopilotDay([{ from: '00:00', rest: null }], coordinators.autopilotSettings().day);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  server.clock.advance(MIN);
  expect(call('ask_user', { questions: [question('Which cache?'), question('Which queue?')] }).ok).toBe(true);
  await settle(server);
  const [first, second] = coordinators.questions(id);
  server.clock.advance(10 * MIN + 59000);
  coordinators.tick();
  await tick(server);
  expect(push.notices().slice(2)).toMatchObject([
    {
      event: 'question_reminder',
      ref: 'Q1',
      occurrence: 1,
      text: 'Which database?',
      question: { forWorker: null, count: 3, askedEntry: first!.askedEntry, waitedMinutes: 11 },
    },
  ]);
  coordinators.answerGroup(id, first!.askedEntry, [{ n: 1, option: 'sqlite' }], 'user');
  server.clock.advance(20 * MIN);
  coordinators.tick();
  await tick(server);
  expect(push.notices().slice(3)).toMatchObject([
    {
      event: 'question_reminder',
      ref: 'Q2',
      occurrence: 2,
      text: 'Which cache?',
      question: { forWorker: null, count: 2, askedEntry: second!.askedEntry, waitedMinutes: 30 },
    },
  ]);
  const topic = (suffix: string) => pushTopic('local', null, `crd:${id}:${suffix}`);
  expect(push.sent.map((s) => s.topic)).toEqual([
    topic('question:Q1'),
    topic('question:Q2'),
    pushTopic('local', null, 'crd:question_reminder'),
    pushTopic('local', null, 'crd:question_reminder'),
  ]);
});

it('files to review: one push for all of a request, and one reminder with the Questions, of what waited longest', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  server.clock.freeze();
  const env = await coordinatorProject(server);
  const { id, call, submit } = await reviewing(env);
  const { coordinators } = env;
  coordinators.setAutopilotDay([{ from: '00:00', rest: null }], coordinators.autopilotSettings().day);
  const long = '看'.repeat(200);
  await submit('screens.md', { title: '窄屏截图', kind: 'plan', for_user: long });
  await submit('plan.md', { title: '总 plan', kind: 'plan' });
  server.clock.advance(MIN + 1);
  expect(call('request_review', { artifacts: ['A1-1', 'A2-1'], note: '之后开始做' }).ok).toBe(true);
  await settle(server);
  const { entry } = coordinators.reviewRequests(id)[0]!;
  expect(push.notices()).toMatchObject([
    {
      event: 'review',
      ref: 'E:' + entry,
      occurrence: 1,
      text: '窄屏截图',
      review: { count: 2, kind: 'plan', artifact: 'A1-1', forUser: long },
    },
  ]);
  server.clock.advance(MIN);
  expect(call('ask_user', { questions: [question('Which cache?'), question('Which queue?')] }).ok).toBe(true);
  await settle(server);
  server.clock.advance(11 * MIN);
  coordinators.tick();
  await tick(server);
  expect(push.notices().slice(2)).toEqual([
    expect.objectContaining({
      event: 'question_reminder',
      ref: 'E:' + entry,
      occurrence: 1,
      text: '窄屏截图',
      question: {
        across: null,
        forWorker: 'builder',
        count: 2,
        files: 2,
        filesKind: 'plan',
        askedEntry: entry,
        waitedMinutes: 12,
      },
    }),
  ]);
  // One put aside, one approved: the next is of the Questions alone.
  for (const [artifact, verdict] of [
    ['A1-1', 'shelved'],
    ['A2-1', 'lgtm'],
  ] as const)
    coordinators.say(id, '', { review: [{ artifact, verdict }] });
  server.clock.advance(HOUR);
  coordinators.tick();
  await tick(server);
  expect(push.notices().slice(3)).toMatchObject([
    { event: 'question_reminder', ref: 'Q1', text: 'Which cache?', question: { count: 2, files: 0 } },
  ]);
  const topic = (suffix: string) => pushTopic('local', null, `crd:${id}:${suffix}`);
  expect(push.sent.map((s) => s.topic)).toEqual([
    topic('review:E:' + entry),
    topic('question:Q1'),
    pushTopic('local', null, 'crd:question_reminder'),
    pushTopic('local', null, 'crd:question_reminder'),
  ]);
});

it('the Router asks and replies in the same turn: only the Question is pushed; its reply to the answer is', async () => {
  // The user's call of 2026-12-14: a batch that asked Questions is told by their notice alone.
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id, call, coordinators, dispatcher, router, input } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?'), question('Which cache?')] }).ok).toBe(true);
  await emit(dispatcher, router, claude.turn({ inputs: [input.inputId!], reply: 'I have asked you two questions.' }));
  await settle(server);
  const told = () => push.notices().flatMap((n) => (n.kind === 'coordinator' ? [[n.event, n.text]] : []));
  expect(told()).toEqual([['question', 'Which database?']]);

  const { askedEntry } = coordinators.questions(id)[0]!;
  coordinators.answerGroup(
    id,
    askedEntry,
    [
      { n: 1, option: 'sqlite' },
      { n: 2, option: 'sqlite' },
    ],
    'user',
  );
  const next = (await dispatcher.waitForCommand('session.send', 1)).payload;
  await emit(dispatcher, router, claude.turn({ inputs: [next.inputId!], reply: 'Sqlite for both.' }));
  await tick(server, MIN);
  expect(told()).toEqual([
    ['question', 'Which database?'],
    ['reply', 'Sqlite for both.'],
  ]);
});

it('one subscription sent, the other failing for now: only the failing one is tried again, once, after 30 seconds', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  await subscribe(server, LAPTOP);
  push.answers.set(LAPTOP, 503);
  const { id, call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  expect(push.sent.map((s) => s.endpoint)).toEqual([PHONE, LAPTOP]);
  await tick(server, 30_000 - 1);
  expect(push.sent).toHaveLength(2);
  await tick(server, 1);
  expect(push.sent.map((s) => s.endpoint)).toEqual([PHONE, LAPTOP, LAPTOP]);
  expect(new Set(push.sent.map((s) => (s.envelope.notice as { noticeId: string }).noticeId)).size).toBe(1);
  expect(deliveries(server).map((d) => [d.state, d.attempts, d.lastStatus])).toEqual([
    ['sent', 1, null],
    ['rejected', 2, 503],
  ]);
  expect(notices(server, id)[0]).toMatchObject({ settledAs: 'delivered' });
  push.answers.set(LAPTOP, 'ok');
  await tick(server, HOUR);
  expect(push.sent).toHaveLength(3);
  // The push service keeps none of them for a device not connected now.
  expect(push.sent.map((s) => s.ttl)).toEqual([0, 0, 0]);
});

it('no answer from the push service at all: tried twice, then the notice is done with', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 'none');
  const { id, call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  for (let n = 0; n < 10; n++) await tick(server, 30_000);
  expect(push.sent).toHaveLength(2);
  expect(deliveries(server).map((d) => [d.state, d.attempts, d.lastStatus])).toEqual([['rejected', 2, null]]);
  expect(notices(server, id)[0]).toMatchObject({ settledAs: 'no_targets' });
});

it('the clock jumps 8 hours (the Mac slept): what was not sent by then never is, what is asked after it is', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 503);
  const { id, call } = await asking(server);
  // One waits for its retry, one was recorded and not seen to yet.
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  server.runtime.coordinatorNotices.halt();
  expect(call('ask_user', { questions: [question('Which cache?')] }).ok).toBe(true);
  await flush();
  server.runtime.coordinatorNotices.resume();
  push.answers.set(PHONE, 'ok');
  await tick(server, 8 * HOUR);
  expect(push.sent).toHaveLength(1);
  expect(notices(server, id).map((n) => n.settledAs)).toEqual(['no_targets', 'expired']);
  expect(deliveries(server).map((d) => [d.state, d.attempts])).toEqual([['skipped', 1]]);
  expect(call('ask_user', { questions: [question('Which queue?')] }).ok).toBe(true);
  await settle(server);
  expect(push.sent.map((s) => (s.envelope.notice as { ref: string }).ref)).toEqual(['Q1', 'Q3']);
});

it('sent to the subscriptions in the order they were made, whatever their IDs', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  await subscribe(server, LAPTOP);
  // The delivery rows' key holds the subscription's random ID: the first made gets the larger one here.
  for (const [endpoint, newId] of [
    [PHONE, 'psub_zz'],
    [LAPTOP, 'psub_aa'],
  ] as const)
    server.runtime.db
      .update(pushSubscriptions)
      .set({ id: newId })
      .where(eq(pushSubscriptions.endpoint, endpoint))
      .run();
  const { call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  expect(push.sent.map((s) => s.endpoint)).toEqual([PHONE, LAPTOP]);
});

it('the change notice and a tick at the same moment both see it: sent once', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 'hold');
  const { call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  // The change notice runs it after the commit; a tick now finds it claimed.
  await flush();
  server.runtime.coordinatorNotices.tick();
  server.runtime.coordinatorNotices.tick();
  expect(push.sent).toHaveLength(1);
  push.sent[0]!.release('ok');
  await settle(server);
  expect(deliveries(server).map((d) => d.state)).toEqual(['sent']);
});

it('a send that came back failed after its claim ran out, another having sent meanwhile: still sent', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 'hold');
  const { call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await flush();
  expect(push.sent).toHaveLength(1);
  server.clock.advance(MIN + 1);
  server.runtime.coordinatorNotices.tick();
  expect(push.sent).toHaveLength(2);
  push.sent[1]!.release('ok');
  await flush();
  push.sent[0]!.release(503);
  await settle(server);
  expect(deliveries(server).map((d) => [d.state, d.attempts])).toEqual([['sent', 2]]);
  await tick(server, HOUR);
  expect(push.sent).toHaveLength(2);
});

it('a send that came back failed after its claim ran out, the newer one still out: it changes nothing', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 'hold');
  const { call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await flush();
  server.clock.advance(MIN + 1);
  server.runtime.coordinatorNotices.tick();
  expect(push.sent).toHaveLength(2);
  push.sent[0]!.release(503);
  await flush();
  // Its backoff would be due now; the row is still the newer send's.
  server.clock.advance(30_000);
  server.runtime.coordinatorNotices.tick();
  expect(push.sent).toHaveLength(2);
  push.sent[1]!.release('ok');
  await settle(server);
  expect(deliveries(server).map((d) => [d.state, d.attempts, d.lastStatus])).toEqual([['sent', 2, null]]);
});

it('answered, or the Coordinator ended, before it got through: not tried again, settled obsolete', async () => {
  for (const how of ['answered', 'ended'] as const) {
    const push = pushService();
    const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
    await subscribe(server, PHONE);
    push.answers.set(PHONE, 503);
    const { id, call, coordinators } = await asking(server);
    expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
    await settle(server);
    if (how === 'answered') {
      const group = coordinators.questions(id)[0]!.askedEntry;
      expect(
        (
          await server.api.post(`/api/coordinators/${id}/question-groups/${group}/answer`, {
            answers: [{ n: 1, option: 'sqlite' }],
          })
        ).status,
      ).toBeLessThan(300);
    } else expect((await server.api.post(`/api/coordinators/${id}/end`)).status).toBeLessThan(300);
    await tick(server, HOUR);
    expect([how, push.sent.length, notices(server, id)[0]!.settledAs]).toEqual([how, 1, 'obsolete']);
  }
});

it('a subscription gone (410) or removed is not sent to again and the notice still settles; with none it settles at once', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const laptop = await subscribe(server, LAPTOP);
  push.answers.set(PHONE, 410);
  push.answers.set(LAPTOP, 503);
  const { id, call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  expect((await server.api.delete(`/api/push/subscriptions/${laptop}`)).status).toBe(204);
  await tick(server, 30_000);
  expect(push.sent.map((s) => s.endpoint)).toEqual([PHONE, LAPTOP]);
  expect(deliveries(server).map((d) => [d.state, d.lastStatus])).toEqual(
    expect.arrayContaining([
      ['skipped', 410],
      ['skipped', null],
    ]),
  );
  expect(notices(server, id)[0]).toMatchObject({ settledAs: 'no_targets' });
  expect(call('ask_user', { questions: [question('Which cache?')] }).ok).toBe(true);
  await settle(server);
  expect(push.sent).toHaveLength(2);
  expect(notices(server, id)[1]).toMatchObject({ settledAs: 'no_targets' });
});

it('a refusal (403) settles that delivery rejected; nothing is sent to it again', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 403);
  const { id, call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  await tick(server, HOUR);
  expect(push.sent).toHaveLength(1);
  expect(deliveries(server).map((d) => [d.state, d.lastStatus])).toEqual([['rejected', 403]]);
  expect(notices(server, id)[0]).toMatchObject({ settledAs: 'no_targets' });
});

async function fileServer(push: ReturnType<typeof pushService>, path?: string) {
  const dbPath = path ?? join(removeAfter(mkdtempSync(join(tmpdir(), 'vibench-notices-'))), 'server.sqlite');
  const server = await startFileTestServer(dbPath, immediate, undefined, { ...options, pushSender: push.sender });
  return { server, dbPath };
}

it('recorded, then the Server stopped before sending: sent after the restart', async () => {
  const push = pushService();
  const { server, dbPath } = await fileServer(push);
  await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  server.runtime.coordinatorNotices.halt();
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await flush();
  await server.crash();
  expect(push.sent).toHaveLength(0);
  const { server: again } = await fileServer(push, dbPath);
  await tick(again);
  expect(push.sent.map((s) => (s.envelope.notice as { ref: string }).ref)).toEqual(['Q1']);
  expect(notices(again, id)[0]).toMatchObject({ settledAs: 'delivered' });
});

it('the push service took it, the Server stopped before it was booked: sent again after the claim ran out, the same notice', async () => {
  const push = pushService();
  const { server, dbPath } = await fileServer(push);
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 'hold');
  const { call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await flush();
  expect(push.sent).toHaveLength(1);
  await server.crash();
  push.sent[0]!.release('ok');
  push.answers.set(PHONE, 'ok');
  const { server: again } = await fileServer(push, dbPath);
  again.clock.freeze();
  await tick(again);
  expect(push.sent).toHaveLength(1);
  await tick(again, MIN + 1);
  expect(push.sent).toHaveLength(2);
  expect(push.sent[1]!.envelope).toEqual(push.sent[0]!.envelope);
  expect(push.sent[1]!.topic).toBe(push.sent[0]!.topic);
  expect(deliveries(again).map((d) => [d.state, d.attempts])).toEqual([['sent', 2]]);
});

it.each([
  { down: MIN, told: true },
  { down: 2 * MIN + 1000, told: false },
])('down for $down ms with the Router still stopped: told only within 2 minutes ($told)', async ({ down, told }) => {
  const push = pushService();
  const { server, dbPath } = await fileServer(push);
  await subscribe(server, PHONE);
  const { id, coordinators } = await asking(server);
  server.runtime.coordinatorNotices.halt();
  const stop = (ref: number, at: Date) => {
    server.runtime.db
      .update(crdCoordinators)
      .set({
        routerState: 'stopped',
        routerReason: { code: 'turn_error', entry: ref, error: 'API Error: 500\nretry later', final: true },
      })
      .where(eq(crdCoordinators.id, id))
      .run();
    server.runtime.db
      .insert(crdNotices)
      .values({
        coordinatorId: id,
        id: ref,
        event: 'router_stopped',
        ref: 'E:' + ref,
        occurrence: 1,
        payload: { code: 'turn_error', batch: 1, attempt: 3 },
        createdAt: at.toISOString(),
      })
      .run();
  };
  // Recorded as the Server went down, so due at its next start: one whose stop is the Router's no more, one still holding.
  const downSince = server.clock.now().getTime() - down;
  stop(1, new Date(downSince - 1));
  stop(2, new Date(downSince));
  expect(coordinators.get(id)).toMatchObject({ routerState: 'stopped', routerReason: { entry: 2, final: true } });
  await server.crash();
  const { server: again } = await fileServer(push, dbPath);
  await tick(again);
  expect(push.sent.map((s) => s.envelope.notice)).toEqual(
    told
      ? [
          expect.objectContaining({
            event: 'router_stopped',
            ref: 'E:2',
            text: 'API Error: 500',
            router: { code: 'turn_error', waiting: false },
          }),
        ]
      : [],
  );
  expect(notices(again, id).map((n) => [n.ref, n.settledAs])).toEqual([
    ['E:1', 'obsolete'],
    ['E:2', told ? 'delivered' : 'expired'],
  ]);
});

it('a router_stopped notice over a day old with the Router still stopped: expired, not sent', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id } = await asking(server);
  server.runtime.coordinatorNotices.halt();
  server.runtime.db
    .update(crdCoordinators)
    .set({ routerState: 'stopped', routerReason: { code: 'turn_error', entry: 1, final: true } })
    .where(eq(crdCoordinators.id, id))
    .run();
  server.runtime.db
    .insert(crdNotices)
    .values({
      coordinatorId: id,
      id: 1,
      event: 'router_stopped',
      ref: 'E:1',
      occurrence: 1,
      payload: { code: 'turn_error', batch: 1, attempt: 3 },
      createdAt: server.clock.now().toISOString(),
    })
    .run();
  server.clock.advance(24 * HOUR + 1);
  server.runtime.coordinatorNotices.resume();
  await tick(server);
  expect(push.sent).toEqual([]);
  expect(notices(server, id)[0]).toMatchObject({ settledAs: 'expired' });
});

it('rows recorded before notices were delivered: settled by the same rules the first time they are seen', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id, call, coordinators } = await asking(server);
  server.runtime.coordinatorNotices.halt();
  expect(call('ask_user', { questions: [question('Old and answered?')] }).ok).toBe(true);
  coordinators.answerGroup(id, coordinators.questions(id)[0]!.askedEntry, [{ n: 1, option: 'sqlite' }], 'user');
  expect(call('ask_user', { questions: [question('Still open?')] }).ok).toBe(true);
  server.clock.advance(2 * MIN);
  expect(call('ask_user', { questions: [question('Asked lately?')] }).ok).toBe(true);
  server.clock.advance(MIN);
  server.runtime.coordinatorNotices.resume();
  await tick(server);
  expect(notices(server, id).map((n) => [n.ref, n.settledAs])).toEqual([
    ['Q1', 'obsolete'],
    ['Q2', 'expired'],
    ['Q3', 'delivered'],
  ]);
  expect(push.sent.map((s) => (s.envelope.notice as { ref: string }).ref)).toEqual(['Q3']);
});

it('upgraded from before notices were delivered, with rows waiting: each settled by the rules the first time, only the one that holds sent', async () => {
  const push = pushService();
  const { server, dbPath } = await fileServer(push);
  await subscribe(server, PHONE);
  // The story ends half a minute before the upgrade, which is now (the new Server's clock is the real one).
  server.clock.advance(-26 * HOUR);
  const { id, call, coordinators } = await asking(server);
  // What the Server before 20261214050234 left: question notices nobody read.
  server.runtime.coordinatorNotices.halt();
  expect(call('ask_user', { questions: [question('Old and answered?')] }).ok).toBe(true);
  coordinators.answerGroup(id, coordinators.questions(id)[0]!.askedEntry, [{ n: 1, option: 'sqlite' }], 'user');
  expect(call('ask_user', { questions: [question('Still open, long ago?')] }).ok).toBe(true);
  server.clock.advance(26 * HOUR - MIN / 2);
  expect(call('ask_user', { questions: [question('Asked lately?')] }).ok).toBe(true);
  await flush();
  // Back to the shape before the migration: no delivery table, no settled columns, the migration not applied
  // (on the stopping Server's own connection: the file stays its until it is gone).
  const old = server.runtime.db.$client;
  old.exec(`DROP TABLE coordinator_notice_deliveries;
    ALTER TABLE crd_notices DROP COLUMN settled_at;
    ALTER TABLE crd_notices DROP COLUMN settled_as;
    DELETE FROM __drizzle_migrations WHERE name = '${NOTICES_MIGRATION}';`);
  expect(old.prepare('SELECT ref FROM crd_notices WHERE coordinator_id = ? ORDER BY id').all(id)).toEqual([
    { ref: 'Q1' },
    { ref: 'Q2' },
    { ref: 'Q3' },
  ]);
  expect(old.prepare("SELECT name FROM pragma_table_info('crd_notices') WHERE name LIKE 'settled%'").all()).toEqual([]);
  await server.crash();
  // Starting, the Server migrates and looks at every notice not settled: the first scan.
  const { server: again } = await fileServer(push, dbPath);
  await settle(again);
  const ledger = again.runtime.db.$client
    .prepare('SELECT name FROM __drizzle_migrations ORDER BY id DESC LIMIT 1')
    .get();
  expect(ledger).toEqual({ name: NOTICES_MIGRATION });
  expect(notices(again, id).map((n) => [n.ref, n.settledAs])).toEqual([
    ['Q1', 'obsolete'],
    ['Q2', 'expired'],
    ['Q3', 'delivered'],
  ]);
  expect(push.sent.map((s) => [s.endpoint, (s.envelope.notice as { ref: string }).ref])).toEqual([[PHONE, 'Q3']]);
  again.clock.freeze();
  await tick(again, HOUR);
  expect(push.sent).toHaveLength(1);
});

it('a week after a notice is settled, it and its deliveries are deleted; the latest of a Coordinator stays', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  expect(call('ask_user', { questions: [question('Which cache?')] }).ok).toBe(true);
  await settle(server);
  const [first, latest] = notices(server, id);
  await tick(server, 7 * 24 * HOUR);
  expect([notices(server, id).length, deliveries(server).length]).toEqual([2, 2]);
  await tick(server, 11 * MIN);
  // The latest stays, so a notice recorded later never takes a number one had before.
  expect(notices(server, id).map((n) => n.id)).toEqual([latest!.id]);
  expect(deliveries(server).map((d) => d.noticeId)).toEqual([latest!.id]);
  expect(first!.id).toBeLessThan(latest!.id);
});

it('the purge failing half way, then a restart and a new phone: the next Question goes to the new phone', async () => {
  const push = pushService();
  const { server, dbPath } = await fileServer(push);
  const old = await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  expect(call('ask_user', { questions: [question('Which queue?')] }).ok).toBe(true);
  await settle(server);
  expect(deliveries(server).map((d) => [d.noticeId, d.state])).toEqual([
    [1, 'sent'],
    [2, 'sent'],
  ]);
  // Deleting the deliveries fails (the Server dies right after the notices went, as far as the old order went).
  server.runtime.db.run(
    sql.raw(
      "create trigger no_delivery_delete before delete on coordinator_notice_deliveries begin select raise(abort, 'down'); end",
    ),
  );
  server.clock.advance(7 * 24 * HOUR + 11 * MIN);
  expect(() => server.runtime.coordinatorNotices.tick()).toThrow();
  await server.crash();
  const { server: again } = await fileServer(push, dbPath);
  again.runtime.db.run(sql.raw('drop trigger no_delivery_delete'));
  again.clock.freeze();
  again.clock.advance(7 * 24 * HOUR + 11 * MIN);
  await tick(again);
  expect((await again.api.delete(`/api/push/subscriptions/${old}`)).status).toBe(204);
  await subscribe(again, NEW_PHONE);
  const coordinators = again.runtime.coordinator.coordinators;
  const router = coordinators.get(id)!;
  expect(router.status).toBe('open');
  const session = again.runtime.db
    .select({ sessionId: crdRouterSessions.sessionId })
    .from(crdRouterSessions)
    .where(eq(crdRouterSessions.coordinatorId, id))
    .get()!.sessionId;
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: session }, 'ask_user', {
      questions: [question('Which cache?')],
    }).ok,
  ).toBe(true);
  await settle(again);
  const asked = notices(again, id).at(-1)!;
  expect(asked).toMatchObject({ ref: 'Q3', settledAs: 'delivered' });
  expect(push.sent.slice(2).map((s) => [s.endpoint, (s.envelope.notice as { noticeId: string }).noticeId])).toEqual([
    [NEW_PHONE, `${id}:${asked.id}`],
  ]);
  expect(asked.id).toBe(3);
  expect(deliveries(again).map((d) => d.noticeId)).toEqual([2, 3]);
});

it('autopilot 开着：deputy 看完才推，只说留给用户的几题，定了的不推', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id, call, coordinators, dispatcher } = await asking(server, true);
  expect(await server.api.patch(`/api/coordinators/${id}`, { autopilot: { level: 'low' } })).toMatchObject({
    status: 200,
  });
  const routers = dispatcher.commandsNamed('session.start').length;
  const judge = async (questions: string[], left: string[]) => {
    expect(call('ask_user', { questions: questions.map(question) }).ok).toBe(true);
    const deputy = (await dispatcher.waitForCommand('session.start', routers)).payload.sessionId as string;
    const all = coordinators.questions(id).slice(-questions.length);
    return coordinators.callTool({ coordinatorId: id, sessionId: deputy }, 'answer_questions', {
      answers: all.map((q) => ({
        id: `Q${q.n}`,
        why: 'Because.',
        touches: left.includes(q.question) ? 'yours' : 'easy',
        sure: 90,
      })),
    });
  };
  expect(await judge(['Which colour?', 'Release it?', 'Delete it?'], ['Release it?', 'Delete it?'])).toMatchObject({
    ok: true,
  });
  await tick(server, 2 * MIN);
  expect(push.notices()).toMatchObject([
    { event: 'question', ref: 'Q2', text: 'Release it?', question: { count: 2, waitedMinutes: null } },
  ]);
  // 全由 deputy 定了：没有什么要用户看。
  expect(await judge(['Which font?'], [])).toMatchObject({ ok: true });
  await tick(server, 2 * MIN);
  expect(push.sent).toHaveLength(1);
});

it('关着时问的，推送失败正等着重试时打开 autopilot：看完再推，说的是留给用户的那几题', async () => {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 500);
  const { id, call, coordinators, dispatcher } = await asking(server);
  expect(call('ask_user', { questions: ['Which colour?', 'Release it?', 'Delete it?'].map(question) }).ok).toBe(true);
  await tick(server);
  expect(push.notices()).toMatchObject([{ ref: 'Q1', text: 'Which colour?', question: { count: 3 } }]);
  // The clock was moved: without this the device counts as away.
  await dispatcher.heartbeat();
  const routers = dispatcher.commandsNamed('session.start').length;
  expect(await server.api.patch(`/api/coordinators/${id}`, { autopilot: { level: 'low' } })).toMatchObject({
    status: 200,
  });
  const deputy = (await dispatcher.waitForCommand('session.start', routers)).payload.sessionId as string;
  push.answers.delete(PHONE);
  await tick(server, MIN);
  expect(push.sent).toHaveLength(1);
  const answers = [1, 2, 3].map((n) => ({ id: `Q${n}`, why: 'Because.', touches: n > 1 ? 'yours' : 'easy', sure: 90 }));
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: deputy }, 'answer_questions', { answers }),
  ).toMatchObject({
    ok: true,
  });
  await tick(server, 2 * MIN);
  expect(push.notices().slice(1)).toMatchObject([{ ref: 'Q2', text: 'Release it?', question: { count: 2 } }]);
  await tick(server, HOUR);
  expect(push.sent).toHaveLength(2);
  expect(notices(server, id)).toMatchObject([{ ref: 'Q2', settledAs: 'delivered' }]);
});
