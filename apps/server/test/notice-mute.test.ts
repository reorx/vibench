import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from '@vibench/test-kit';
import { crdNotices } from '@vibench/coordinator';
import type { CoordinatorSummary, DeckAttentionRow, DeckCoordinatorRow } from '@vibench/http';
import { removeAfter, startFileTestServer, startTestServer, type TestServer } from './support/harness.ts';
import { asking, deliveries, notices, PHONE, pushService, question, settle, subscribe, tick } from './support/notices.ts';
import { openStream } from './support/stream.ts';

// kb/plans/2026-12-25-notification-sound/coordinator-mute.md: a Coordinator the user muted. Which notices the mute
// keeps back is the package's (packages/coordinator/test/notice-mute.test.ts); here that nothing of them leaves the
// Server, how it is set, and where the pages read it.

const MIN = 60_000;
const HOUR = 60 * MIN;
const options = { agentSessions: { tickMs: 0 } };
const immediate = { coordinatorLimits: { noticeGraceMs: 0 } };

async function setup() {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const asker = await asking(server);
  const ask = async (text: string) => {
    expect(asker.call('ask_user', { questions: [question(text)] }).ok).toBe(true);
    await settle(server);
  };
  return { push, server, ...asker, ask };
}

const at = (server: TestServer, ms: number) => new Date(server.clock.now().getTime() + ms).toISOString();
const mute = (server: TestServer, id: string, noticeMute: unknown) =>
  server.api.patch(`/api/coordinators/${id}`, { noticeMute });
const settled = (server: TestServer, id: string) => notices(server, id).map((notice) => notice.settledAs);

it('while it is muted nothing is sent, to a page or by push; what comes after is, and nothing is made up for', async () => {
  const { push, server, id, ask } = await setup();
  const stream = await openStream(server);
  const { streamId } = await stream.waitForEvent('ready');
  await server.api.put(`/api/stream/${streamId}/alerts`, { notifies: true, endpoint: null });
  expect((await mute(server, id, { until: at(server, HOUR) })).status).toBe(200);
  await ask('Which database?');
  await tick(server, HOUR - 1);
  await ask('Which cache?');
  expect(settled(server, id)).toEqual(['muted', 'muted']);
  expect([push.sent, deliveries(server)]).toEqual([[], []]);
  await tick(server, 1);
  expect(push.sent).toEqual([]);
  await ask('Which queue?');
  await stream.waitForEvent('notice', (event) => event.notice.ref === 'Q3');
  expect(stream.events.flatMap((event) => (event.type === 'notice' ? [event.notice.ref] : []))).toEqual(['Q3']);
  expect(push.notices().map((notice) => 'ref' in notice && notice.ref)).toEqual(['Q3']);
  // Until it is turned off, however long that is.
  await mute(server, id, { until: null });
  await tick(server, 100 * 24 * HOUR);
  await ask('Which index?');
  await mute(server, id, null);
  await ask('Which backup?');
  // Those before are deleted by now.
  expect(settled(server, id).slice(-2)).toEqual(['muted', 'delivered']);
  expect(push.notices().map((notice) => 'ref' in notice && notice.ref)).toEqual(['Q3', 'Q5']);
  await stream.close();
});

it('a notice waiting to be sent when it is muted is not sent; another Coordinator is told of as ever', async () => {
  const push = pushService();
  const server = await startTestServer({}, undefined, { ...options, pushSender: push.sender });
  await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await settle(server);
  expect(settled(server, id)).toEqual([null]);
  await mute(server, id, { until: null });
  await settle(server);
  expect(settled(server, id)).toEqual(['muted']);
  const { projectId } = server.runtime.coordinator.detail(id, 'user').summary;
  // The device last spoke a minute ago.
  server.clock.advance(-MIN);
  const other = await server.runtime.coordinator.create(projectId, 'user');
  server.clock.advance(MIN);
  server.runtime.db
    .insert(crdNotices)
    .values({
      ...{ coordinatorId: other, id: 1, event: 'reply', ref: 'E:1', occurrence: 1, createdAt: at(server, 0) },
      payload: { why: 'answer', worker: null, text: 'Done.' },
    })
    .run();
  await tick(server, MIN);
  expect(settled(server, other)).toEqual(['delivered']);
  expect(push.notices()).toMatchObject([{ coordinator: { id: other }, event: 'reply' }]);
});

it('is on the summary, the Deck’s row and what waits, and sent to the other pages; the same thing waits as before', async () => {
  const { server, id, ask } = await setup();
  await ask('Which database?');
  const read = async () => {
    const [one, list, waits] = await Promise.all([
      server.api.get(`/api/coordinators/${id}`),
      server.api.get('/api/deck/coordinators'),
      server.api.get('/api/deck/attention'),
    ]);
    const { noticeMute, ...summary } = one.body.parts.summary as CoordinatorSummary;
    const [row] = list.body.rows as DeckCoordinatorRow[];
    const [wait] = waits.body.rows as DeckAttentionRow[];
    const { noticeMute: ofRow, ...rest } = row!;
    const { noticeMute: ofWait, ...waiting } = wait!;
    return { mutes: [noticeMute, ofRow, ofWait], rest: [summary, rest, waiting] };
  };
  const before = await read();
  expect(before.mutes).toEqual([null, null, null]);
  const stream = await openStream(server);
  await stream.waitForEvent('ready');
  const until = at(server, HOUR);
  const set = { until, since: at(server, 0) };
  const answer = await mute(server, id, { until });
  expect(answer.body.summary.noticeMute).toEqual(set);
  await stream.waitForEvent('deck.changed', (event) => event.coordinatorId === id);
  // The question's update can arrive after ready, before the mute.
  const updated = await stream.waitForEvent(
    'coordinator.updated',
    (event) => event.summary.id === id && event.rev >= answer.body.rev,
  );
  expect(updated.summary.noticeMute).toEqual(set);
  expect(await read()).toEqual({ mutes: [set, set, set], rest: before.rest });
  // Over, it is still given as it was set.
  server.clock.advance(2 * HOUR);
  expect((await read()).mutes).toEqual([set, set, set]);
  await mute(server, id, null);
  expect((await read()).mutes).toEqual([null, null, null]);
  await stream.close();
});

it('a time that is none or over is refused, with the rest of the request; so is an ended Coordinator', async () => {
  const { server, id } = await setup();
  const patch = (body: unknown) => server.api.patch(`/api/coordinators/${id}`, body);
  const now = () => server.runtime.coordinator.detail(id, 'user').summary;
  const day = { until: at(server, 24 * HOUR) };
  expect((await patch({ title: 'Checkout', noticeMute: day })).body.summary).toMatchObject({
    title: 'Checkout',
    noticeMute: day,
  });
  // Without a zone it would be read by the Server's.
  const zoneless = { until: at(server, 24 * HOUR).slice(0, -1) };
  for (const wrong of [{}, { until: 'tomorrow' }, zoneless, { until: null, since: at(server, 0) }, true, { until: 5 }])
    expect((await patch({ noticeMute: wrong })).status).toBe(400);
  const late = await patch({ title: 'Other', noticeMute: { until: at(server, -MIN) } });
  expect([late.status, late.body.error]).toMatchObject([
    400,
    { code: 'invalid_request', message: '选的时间已经过了，请核对这台设备的时间' },
  ]);
  expect(now()).toMatchObject({ title: 'Checkout', noticeMute: day });
  expect((await server.api.post(`/api/coordinators/${id}/end`)).status).toBe(200);
  const ended = await patch({ noticeMute: null });
  expect([ended.status, ended.body.error.code]).toEqual([409, 'coordinator_ended']);
  expect(now().noticeMute).toMatchObject(day);
});

it('muted until it is turned off, it still is after a restart', async () => {
  const push = pushService();
  const path = join(removeAfter(mkdtempSync(join(tmpdir(), 'vibench-mute-'))), 'server.sqlite');
  const start = () => startFileTestServer(path, immediate, undefined, { ...options, pushSender: push.sender });
  const server = await start();
  await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  await mute(server, id, { until: null });
  server.runtime.coordinatorNotices.halt();
  expect(call('ask_user', { questions: [question('Which database?')] }).ok).toBe(true);
  await server.crash();
  const again = await start();
  await tick(again);
  expect(settled(again, id)).toEqual(['muted']);
  expect(push.sent).toEqual([]);
});
