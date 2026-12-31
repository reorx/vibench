import { expect, it } from '@vibench/test-kit';
import { defaultNotificationSettings } from '@vibench/connection/notification-sounds';
import type { NoticeEvent, NotificationSettings } from '@vibench/http';
import { createApiClient } from '../../web/src/lib/api/client.ts';
import {
  expectedNotificationSettings,
  notificationSettingsContract,
} from '../../web/test/support/notification-settings-contract.ts';
import { type ApiClient, startTestServer, type TestServer } from './support/harness.ts';
import {
  another,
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

// kb/plans/2026-12-25-notification-sound/notice-types.md: which types of notice the account wants, and their sounds. A
// type turned off reaches none of the account's devices, neither its open pages nor its Web Push.

const PATH = '/api/notification-settings';
const MIN = 60_000;
const options = { agentSessions: { tickMs: 0 } };
const immediate = { coordinatorLimits: { noticeGraceMs: 0 } };

async function setup() {
  const push = pushService();
  const server = await startTestServer(immediate, undefined, { ...options, pushSender: push.sender });
  return { push, server };
}

const without = (...events: NoticeEvent[]): NotificationSettings => {
  const settings = defaultNotificationSettings();
  for (const event of events) settings.events[event].notify = false;
  return settings;
};
const save = async (api: ApiClient, settings: NotificationSettings) =>
  expect((await api.put(PATH, settings)).status).toBe(200);
const ask = (call: Awaited<ReturnType<typeof asking>>['call'], text: string) =>
  expect(call('ask_user', { questions: [question(text)] }).ok).toBe(true);
const settled = (server: TestServer, id: string) => notices(server, id).map((notice) => notice.settledAs);

it('never saved: all six types on with their default sounds; saved, it reads the same, with the time', async () => {
  const server = await startTestServer();
  server.clock.freeze();
  const never = { settings: defaultNotificationSettings(), sounds: [], updatedAt: null };
  expect((await server.api.get(PATH)).body).toEqual(never);
  const settings = without('reply');
  settings.events.question.sound = { kind: 'builtin', id: 'bell' };
  settings.events.review.sound = { kind: 'none' };
  const saved = await server.api.put(PATH, settings);
  expect(saved.body).toEqual({ settings, sounds: [], updatedAt: server.clock.now().toISOString() });
  expect((await server.api.get(PATH)).body).toEqual(saved.body);
  expect((await server.anonymous().get(PATH)).status).toBe(401);
  expect((await server.anonymous().put(PATH, settings)).status).toBe(401);
});

it('what is taken and what is refused, the same as the fake server of the stories', async () => {
  const server = await startTestServer();
  const api = createApiClient({
    fetch: (path, init) =>
      fetch(server.url + path, { ...init, headers: { ...server.api.headers(), ...init?.headers } }),
  });
  expect(await notificationSettingsContract(api)).toEqual(expectedNotificationSettings);
});

it('each account has its own, and only its own connections are told of a save', async () => {
  const server = await startTestServer();
  const other = await another(server);
  const [mine, theirs] = [await openStream(server), await openStream(server, '', other)];
  const saved = await server.api.put(PATH, without('reply'));
  const theirSave = await other.put(PATH, without('flag'));
  const told = { type: 'notification_settings.updated', preferences: saved.body };
  await mine.waitForEvent(told.type);
  const event = await theirs.waitForEvent(told.type);
  expect(event).toEqual({ type: told.type, preferences: theirSave.body });
  expect(mine.events.filter(({ type }) => type === told.type)).toEqual([told]);
  expect((await server.api.get(PATH)).body).toEqual(saved.body);
  await Promise.all([mine.close(), theirs.close()]);
});

it('a type turned off: no page is told, no delivery is made, settled off; turned on again it is not sent later', async () => {
  const { push, server } = await setup();
  await subscribe(server, PHONE);
  const { id, call } = await asking(server);
  const page = await openStream(server);
  await save(server.api, without('question'));
  ask(call, 'Which database?');
  await settle(server);
  expect(settled(server, id)).toEqual(['off']);
  expect(deliveries(server)).toEqual([]);

  await save(server.api, defaultNotificationSettings());
  await tick(server);
  expect(push.sent).toHaveLength(0);
  ask(call, 'Which cache?');
  await settle(server);
  await page.waitForEvent('notice');
  expect(page.events.filter(({ type }) => type === 'notice').map(({ notice }) => notice.ref)).toEqual(['Q2']);
  expect(push.notices().map((notice) => notice.kind === 'coordinator' && notice.ref)).toEqual(['Q2']);
  await page.close();
});

it('one account with it on, one with it off: only the first one’s pages and subscriptions', async () => {
  const { push, server } = await setup();
  const other = await another(server);
  await subscribe(server, PHONE);
  await subscribe(server, LAPTOP, other);
  const { id, call } = await asking(server);
  const [mine, theirs] = [await openStream(server), await openStream(server, '', other)];
  await save(server.api, without('question'));
  ask(call, 'Which database?');
  await settle(server);
  await theirs.waitForEvent('notice');
  expect(mine.events.filter(({ type }) => type === 'notice')).toEqual([]);
  expect(push.sent.map((sent) => sent.endpoint)).toEqual([LAPTOP]);
  expect(settled(server, id)).toEqual(['delivered']);

  await save(other, without('question'));
  ask(call, 'Which cache?');
  await settle(server);
  expect(push.sent).toHaveLength(1);
  expect(settled(server, id)).toEqual(['delivered', 'off']);
  await Promise.all([mine.close(), theirs.close()]);
});

it('the question off, the reminder on: nothing when it is asked, the reminder when it has waited', async () => {
  const { push, server } = await setup();
  await subscribe(server, PHONE);
  const { id, call, coordinators } = await asking(server);
  coordinators.setAutopilotDay([{ from: '00:00', rest: null }], coordinators.autopilotSettings().day);
  await save(server.api, without('question'));
  ask(call, 'Which database?');
  await settle(server);
  expect(push.sent).toHaveLength(0);
  server.clock.advance(11 * MIN);
  coordinators.tick();
  await tick(server);
  expect(push.notices()).toMatchObject([{ event: 'question_reminder', ref: 'Q1' }]);
  expect(settled(server, id)).toEqual(['off', 'delivered']);
});
