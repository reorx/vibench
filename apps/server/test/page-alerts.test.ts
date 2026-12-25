import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from '@vibench/test-kit';
import type { StreamAlertsInput } from '@vibench/http';
import { PageAlerts } from '../src/domain/page-alerts.ts';
import type { ApiClient, TestServer } from './support/harness.ts';
import { removeAfter, startFileTestServer, startTestServer } from './support/harness.ts';
import {
  asking,
  deliveries,
  LAPTOP,
  notices,
  PHONE,
  pushService,
  question,
  settle,
  subscribe,
  tick,
} from './support/notices.ts';
import { openStream } from './support/stream.ts';
import { waitFor } from './support/wait.ts';

// kb/plans/2026-12-25-notification-sound/page-alerts.md: an open page tells the Server that it shows notices, is told
// each one on its push channel, and claims it before it shows it; its browser then gets no Web Push of that one. The
// push service is the test's; the clock is frozen and moved by hand.

const MIN = 60_000;
const options = { agentSessions: { tickMs: 0 } };
const immediate = { coordinatorLimits: { noticeGraceMs: 0 } };

async function setup() {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  return { push, server };
}

/** An open page of the user's: its push channel, and what it says and asks over it. */
async function openPage(server: TestServer, alerts?: StreamAlertsInput, api: ApiClient = server.api) {
  const stream = await openStream(server, '', api);
  const { streamId } = await stream.waitForEvent('ready');
  const path = `/api/stream/${streamId}/alerts`;
  const declare = (input: StreamAlertsInput) => api.put(path, input);
  if (alerts) expect((await declare(alerts)).status).toBe(204);
  return {
    streamId: streamId as string,
    declare,
    told: () => stream.events.filter((event) => event.type === 'notice'),
    notice: (ref: string) => stream.waitForEvent('notice', (event) => event.notice.ref === ref),
    claim: (key: string) => api.post(`${path}/claim`, { key }),
    close: () => stream.close(),
  };
}

const ask = (call: Awaited<ReturnType<typeof asking>>['call'], text: string) =>
  expect(call('ask_user', { questions: [question(text)] }).ok).toBe(true);
const states = (server: TestServer) => deliveries(server).map((row) => row.state);
const settled = (server: TestServer, id: string) => notices(server, id).map((notice) => notice.settledAs);

it('a notice is told to the open pages once, with what the push says; a retry tells them nothing', async () => {
  const { push, server } = await setup();
  await subscribe(server, PHONE);
  push.answers.set(PHONE, 503);
  const { id, call } = await asking(server);
  const page = await openPage(server, { notifies: false, endpoint: null });
  ask(call, 'Which database?');
  await settle(server);
  const event = await page.notice('Q1');
  expect(event).toEqual({ type: 'notice', key: `${id}:1`, notice: push.notices()[0] });
  await tick(server, 30_000);
  expect(push.sent).toHaveLength(2);
  ask(call, 'Which cache?');
  await page.notice('Q2');
  expect(page.told().map((told) => told.notice.ref)).toEqual(['Q1', 'Q2']);
  await page.close();
});

it('claimed within 3 seconds: that browser gets no push, the others theirs at once; the notice is delivered', async () => {
  const { push, server } = await setup();
  await subscribe(server, LAPTOP);
  await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  const page = await openPage(server, { notifies: true, endpoint: LAPTOP });
  ask(call, 'Which database?');
  await settle(server);
  expect(push.sent.map((s) => s.endpoint)).toEqual([PHONE]);
  const { key } = await page.notice('Q1');
  await tick(server, 2_900);
  expect((await page.claim(key)).body).toEqual({ show: true });
  await settle(server);
  expect(states(server)).toEqual(expect.arrayContaining(['sent', 'sent']));
  expect(settled(server, id)).toEqual(['delivered']);
  // Another page of the same browser may not show it a second time.
  expect((await page.claim(key)).body).toEqual({ show: false });
  await tick(server, MIN);
  expect(push.sent.map((s) => s.endpoint)).toEqual([PHONE]);
  await page.close();
});

it('not claimed in 3 seconds: the push goes out, and a claim after it is refused', async () => {
  const { push, server } = await setup();
  await subscribe(server, LAPTOP);
  const { id, call } = await asking(server);
  const page = await openPage(server, { notifies: true, endpoint: LAPTOP });
  ask(call, 'Which database?');
  await settle(server);
  const { key } = await page.notice('Q1');
  await tick(server, 2_999);
  expect(push.sent).toHaveLength(0);
  expect(settled(server, id)).toEqual([null]);
  await tick(server, 1);
  expect(push.sent.map((s) => s.endpoint)).toEqual([LAPTOP]);
  expect((await page.claim(key)).body).toEqual({ show: false });
  expect(settled(server, id)).toEqual(['delivered']);
  await page.close();
});

it('a page that only plays the sound takes no push away from anyone', async () => {
  const { push, server } = await setup();
  await subscribe(server, LAPTOP);
  const { call } = await asking(server);
  const page = await openPage(server, { notifies: false, endpoint: null });
  ask(call, 'Which database?');
  await settle(server);
  expect(push.sent.map((s) => s.endpoint)).toEqual([LAPTOP]);
  const { key } = await page.notice('Q1');
  expect((await page.claim(key)).body).toEqual({ show: true });
  await page.close();
});

it('no subscription at all: delivered when a page takes it, no_targets when none does or none is open', async () => {
  const { push, server } = await setup();
  const { id, call } = await asking(server);
  ask(call, 'Nobody here?');
  await settle(server);
  expect(settled(server, id)).toEqual(['no_targets']);

  const page = await openPage(server, { notifies: true, endpoint: null });
  ask(call, 'Which database?');
  await settle(server);
  expect(settled(server, id)).toEqual(['no_targets', null]);
  expect((await page.claim((await page.notice('Q2')).key)).body).toEqual({ show: true });
  await settle(server);
  expect(settled(server, id)).toEqual(['no_targets', 'delivered']);

  ask(call, 'Which cache?');
  await page.notice('Q3');
  await tick(server, 3_000);
  expect(settled(server, id)).toEqual(['no_targets', 'delivered', 'no_targets']);
  expect(push.sent).toHaveLength(0);
  await page.close();
});

it('a claim more than 10 seconds after it was told, or of a key not known, is refused', async () => {
  const { server } = await setup();
  const { call } = await asking(server);
  const page = await openPage(server, { notifies: true, endpoint: null });
  ask(call, 'Which database?');
  const { key } = await page.notice('Q1');
  await tick(server, 10_001);
  expect((await page.claim(key)).body).toEqual({ show: false });
  expect((await page.claim('crd_unknown:7')).body).toEqual({ show: false });
  await page.close();
});

it('after a restart of the Server, what was told before it can no longer be claimed', async () => {
  const push = pushService();
  const dbPath = join(removeAfter(mkdtempSync(join(tmpdir(), 'vibench-alerts-'))), 'server.sqlite');
  const start = () => startFileTestServer(dbPath, immediate, undefined, { ...options, pushSender: push.sender });
  const server = await start();
  const { id, call } = await asking(server);
  const page = await openPage(server, { notifies: true, endpoint: null });
  ask(call, 'Which database?');
  const { key } = await page.notice('Q1');
  // Nobody took it in time: settled. One not settled yet is told again by the next Server.
  await tick(server, 3_000);
  await server.crash();
  const again = await start();
  const reopened = await openPage(again, { notifies: true, endpoint: null });
  expect(key).toBe(`${id}:1`);
  expect((await reopened.claim(key)).body).toEqual({ show: false });
  await reopened.close();
});

it('the page closed: its browser is sent the push at once again', async () => {
  const { push, server } = await setup();
  await subscribe(server, LAPTOP);
  const { call } = await asking(server);
  const page = await openPage(server, { notifies: true, endpoint: LAPTOP });
  await page.close();
  await waitFor(() => !server.runtime.pageAlerts.anyNotifies(), 'the page to be dropped');
  ask(call, 'Which database?');
  await settle(server);
  expect(push.sent.map((s) => s.endpoint)).toEqual([LAPTOP]);
});

it('said again with notifications off, the page takes nothing from its browser any more', async () => {
  const { push, server } = await setup();
  await subscribe(server, LAPTOP);
  const { call } = await asking(server);
  const page = await openPage(server, { notifies: true, endpoint: LAPTOP });
  expect((await page.declare({ notifies: false, endpoint: LAPTOP })).status).toBe(204);
  ask(call, 'Which database?');
  await settle(server);
  expect(push.sent.map((s) => s.endpoint)).toEqual([LAPTOP]);
  await page.close();
});

it('another login can neither register nor claim for a page that is not its own', async () => {
  const { server } = await setup();
  const { call } = await asking(server);
  const page = await openPage(server, { notifies: true, endpoint: null });
  const other = server.anonymous();
  const path = `/api/stream/${page.streamId}/alerts`;
  expect((await other.put(path, { notifies: true, endpoint: null })).status).toBe(401);
  expect((await other.login()).status).toBe(200);
  ask(call, 'Which database?');
  const { key } = await page.notice('Q1');
  for (const response of [
    await other.put(path, { notifies: true, endpoint: null }),
    await other.post(`${path}/claim`, { key }),
    await server.api.put('/api/stream/none/alerts', { notifies: true, endpoint: null }),
  ])
    expect([response.status, response.body.error.code]).toEqual([404, 'stream_not_found']);
  expect((await page.claim(key)).body).toEqual({ show: true });
  await page.close();
});

it('two browsers: each shows a notice once, whichever of its pages asks', () => {
  let now = 0;
  const pages = new PageAlerts(() => new Date(now));
  pages.declare('a1', { notifies: true, subscriptionId: 'a' });
  pages.declare('a2', { notifies: true, subscriptionId: 'a' });
  pages.declare('b1', { notifies: true, subscriptionId: 'b' });
  pages.tell('n');
  expect([pages.claim('a1', 'n'), pages.claim('a2', 'n'), pages.claim('b1', 'n')]).toEqual([true, false, true]);
  expect([pages.shown('n', 'a'), pages.shown('n', 'c'), pages.shown('n')]).toEqual([true, false, true]);
  // Kept only as long as it could matter.
  now += 10 * MIN + 1;
  pages.tell('later');
  expect(pages.toldAt('n')).toBeUndefined();
});
