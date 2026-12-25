import { expect, it } from '@vibench/test-kit';
import { defaultNotificationSettings } from '@vibench/connection/notification-sounds';
import type { NotificationPreferences, NotificationSettings } from '@vibench/http';
import { createApiClient } from '../../web/src/lib/api/client.ts';
import {
  expectedNotificationSounds,
  notificationSoundsContract,
  tone,
} from '../../web/test/support/notification-sounds-contract.ts';
import { startTestServer, type TestServer } from './support/harness.ts';
import { another } from './support/notices.ts';
import { openStream } from './support/stream.ts';

// kb/plans/2026-12-25-notification-sound/custom-sounds.md: the sounds an account recorded, kept as WAV files in the
// database, the same on all its devices.

const SETTINGS = '/api/notification-settings';
const SOUNDS = '/api/notification-sounds';
type Caller = TestServer['api'];

/** The page's own client, on a login of the server. */
const clientOf = (server: TestServer, api: Caller = server.api) =>
  createApiClient({
    fetch: (path, init) => fetch(server.url + path, { ...init, headers: { ...api.headers(), ...init?.headers } }),
  });
const using = (id: string): NotificationSettings => {
  const settings = defaultNotificationSettings();
  settings.events.question = { notify: false, sound: { kind: 'custom', id } };
  settings.events.flag.sound = { kind: 'custom', id };
  settings.events.reply.sound = { kind: 'none' };
  return settings;
};

it('what is taken and what is refused, the same as the fake server of the stories', async () => {
  const server = await startTestServer();
  expect(await notificationSoundsContract(clientOf(server))).toEqual(expectedNotificationSounds);
});

it('the bytes come back as they were sent, to be kept by the browser for good', async () => {
  const server = await startTestServer();
  const { sounds } = await clientOf(server).addNotificationSound('有问题', tone(700));
  const response = await fetch(`${server.url}${SOUNDS}/${sounds[0]!.id}`, { headers: server.api.headers() });
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(tone(700)))).toBe(true);
  expect(response.headers.get('content-type')).toBe('audio/wav');
  expect(response.headers.get('content-length')).toBe(String(tone(700).length));
  expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
});

it('another account neither sees, reads, uses, renames nor deletes it', async () => {
  const server = await startTestServer();
  const { sounds } = await clientOf(server).addNotificationSound('有问题', tone(300));
  const { id } = sounds[0]!;
  const other = await another(server);
  expect(((await other.get(SETTINGS)).body as NotificationPreferences).sounds).toEqual([]);
  const refused = [
    await other.get(`${SOUNDS}/${id}`),
    await other.put(SETTINGS, using(id)),
    await other.patch(`${SOUNDS}/${id}`, { name: '我的' }),
    await other.delete(`${SOUNDS}/${id}`),
  ];
  expect(refused.map(({ status }) => status)).toEqual([404, 404, 404, 404]);
  expect(((await server.api.get(SETTINGS)).body as NotificationPreferences).sounds).toEqual(sounds);
  expect((await server.anonymous().get(`${SOUNDS}/${id}`)).status).toBe(401);
  // Its own twelve are its own: this one has none yet.
  expect((await clientOf(server, other).addNotificationSound('也叫有问题', tone(300))).sounds).toHaveLength(1);
});

it('deleted, every type that has it goes back to its own default, on or off as it was; the rest stay', async () => {
  const server = await startTestServer();
  server.clock.freeze();
  const client = clientOf(server);
  const id = (await client.addNotificationSound('有问题', tone(300))).sounds[0]!.id;
  const kept = (await client.addNotificationSound('别的', tone(400))).sounds[1]!;
  const settings = using(id);
  settings.events.review.sound = { kind: 'custom', id: kept.id };
  const { updatedAt } = await client.saveNotificationSettings(settings);
  server.clock.advance(1000);

  const after = await client.removeNotificationSound(id);
  const usual = defaultNotificationSettings().events;
  expect(after.settings.events).toEqual({
    ...settings.events,
    question: { notify: false, sound: usual.question.sound },
    flag: usual.flag,
  });
  expect(after.sounds).toEqual([kept]);
  expect(Date.parse(after.updatedAt!) - Date.parse(updatedAt!)).toBe(1000);
  expect((await server.api.get(SETTINGS)).body).toEqual(after);
});

it('every write tells the account’s own open pages, a refused one does not', async () => {
  const server = await startTestServer();
  const other = await another(server);
  const [mine, theirs] = [await openStream(server), await openStream(server, '', other)];
  const client = clientOf(server);
  const added = await client.addNotificationSound('有问题', tone(300));
  const { id } = added.sounds[0]!;
  const renamed = await client.renameNotificationSound(id, '有事找你');
  await client.addNotificationSound('太短', tone(10)).catch(() => undefined);
  const removed = await client.removeNotificationSound(id);
  const type = 'notification_settings.updated';
  const theirOwn = await clientOf(server, other).addNotificationSound('他们的', tone(300));
  const told = await theirs.waitForEvent(type);
  expect(told).toEqual({ type, preferences: theirOwn });
  expect(mine.events.filter((event) => event.type === type)).toEqual(
    [added, renamed, removed].map((preferences) => ({ type, preferences })),
  );
  expect(removed).toEqual({ settings: defaultNotificationSettings(), sounds: [], updatedAt: null });
  await Promise.all([mine.close(), theirs.close()]);
});
