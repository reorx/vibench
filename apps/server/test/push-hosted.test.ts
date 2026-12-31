import { createECDH, createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readPush } from '@vibench/connection/push';
import { pushEnvelopes } from '@vibench/connection/fixtures/push';
import { API_VERSION } from '@vibench/connection/version';
import type { PushNotice } from '@vibench/http';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from '@vibench/test-kit';
import { issues, issueRuns } from '../src/db/schema.ts';
import type { PushSender } from '../src/domain/push.ts';
import { callManagement } from '../src/relay/rpc.ts';
import { startSession, type TestServer } from './support/harness.ts';
import { HOST_ID, OTHER_HOST_ID, joinedHost, stateDir, writeRegistration } from './support/host.ts';
import { ORIGIN, count, hostedServer, loginDevice, registerDevice } from './support/passkeys.ts';
import { emitQuestion, livePlanQuestion } from './support/questions.ts';
import { TunnelClient } from './support/tunnel-client.ts';
import { waitFor } from './support/wait.ts';

// Hosted push (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md): who a subscription belongs to comes only
// from the entrance and the login, every send is checked against the subscription as it is now, and
// what goes out is the fixed envelope.

const SUBS = '/api/push/subscriptions';
const VIEW_KEYS = [
  'id',
  'name',
  'endpoint',
  'createdAt',
  'lastSuccessAt',
  'lastFailureAt',
  'lastFailure',
  'deliveryScope',
  'hostId',
  'requiresReenable',
  'goneAt',
];
const APPLE = 'https://web.push.apple.com/';
const FCM = 'https://fcm.googleapis.com/fcm/send/';

function input(endpoint: string, name = '手机') {
  const ec = createECDH('prime256v1');
  ec.generateKeys();
  return {
    endpoint,
    name,
    keys: { p256dh: ec.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
}

function recorder() {
  return vi.fn<PushSender>(async () => {});
}

async function server(sender = recorder(), dir = joinedHost(), dbPath?: string) {
  return {
    sender,
    dir,
    s: await hostedServer({ relayStateDir: dir, ...(dbPath ? { dbPath } : {}) }, { pushSender: sender }),
  };
}

/** The topic as the spec defines it, worked out independently of the Server. */
function topicOf(scope: 'local' | 'hosted', hostId: string | null, issueId: string): string {
  return createHash('sha256')
    .update(`vibench-push-topic-v1\0${scope}\0${hostId ?? 'local'}\0${issueId}`, 'utf8')
    .digest('base64url')
    .slice(0, 32);
}

function sent(sender: ReturnType<typeof recorder>) {
  return sender.mock.calls.map(([target, payload, options]) => ({
    endpoint: target.endpoint,
    payload,
    envelope: readPush(payload) as PushNotice,
    topic: options.topic,
  }));
}

function row(s: TestServer, endpoint: string) {
  return s.runtime.db.$client.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?').get(endpoint) as
    | Record<string, any>
    | undefined;
}

function userId(s: TestServer): string {
  return String(s.runtime.db.$client.prepare('SELECT id FROM users').get()!.id);
}

function passkeyId(s: TestServer, name: string): string {
  return String(s.runtime.db.$client.prepare('SELECT id FROM passkeys WHERE name = ?').get(name)!.id);
}

/** The keys of every level, so two notices compare by structure rather than by content. */
function shape(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return typeof value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, inner]) => [key, shape(inner)]),
  );
}

/** A question attention on a fresh issue; resolves once every subscription had its send. */
async function question(
  s: TestServer,
  sender: ReturnType<typeof recorder>,
  sends: number,
  edit?: (q: ReturnType<typeof livePlanQuestion>) => void,
) {
  sender.mockClear();
  const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
  const q = livePlanQuestion();
  edit?.(q);
  emitQuestion(dispatcher, sessionId, q);
  await dispatcher.waitForAck(sessionId, 2);
  await waitFor(() => sender.mock.calls.length >= sends);
  return issue as { id: string };
}

describe('订阅归谁，只看入口和登录', () => {
  it('本机入口是 local、hostId 为 null（主机加入了中转也一样）；设备通道是 hosted、当前主机 ID、记下登录用的钥匙；视图不露钥匙和授权版本', async () => {
    const { s, sender } = await server();
    const local = await s.api.post(SUBS, input(APPLE + 'local'));
    expect(local.status).toBe(200);
    expect(local.body.subscription).toMatchObject({ deliveryScope: 'local', hostId: null, requiresReenable: false });
    const { device } = await registerDevice(s);
    const hosted = await device.json('POST', SUBS, input(FCM + 'hosted'));
    expect(hosted.status).toBe(200);
    expect(hosted.body.subscription).toMatchObject({
      deliveryScope: 'hosted',
      hostId: HOST_ID,
      requiresReenable: false,
    });
    for (const view of [local.body.subscription, hosted.body.subscription])
      expect(Object.keys(view).sort()).toEqual([...VIEW_KEYS].sort());
    expect(row(s, APPLE + 'local')).toMatchObject({
      deliveryScope: 'local',
      hostId: null,
      passkeyId: null,
      authorizationRevision: 1,
    });
    expect(row(s, FCM + 'hosted')).toMatchObject({
      deliveryScope: 'hosted',
      hostId: HOST_ID,
      passkeyId: passkeyId(s, 'phone'),
      authorizationRevision: 1,
    });
    // Both entrances list every subscription of the account.
    for (const list of [(await s.api.get('/api/push')).body, (await device.json('GET', '/api/push')).body])
      expect(list.subscriptions.map((view: any) => [view.deliveryScope, view.hostId])).toEqual([
        ['local', null],
        ['hosted', HOST_ID],
      ]);
    expect(sent(sender).map(({ envelope }) => envelope)).toEqual([
      { apiVersion: API_VERSION, hostId: null, notice: { kind: 'enabled' } },
      { apiVersion: API_VERSION, hostId: HOST_ID, notice: { kind: 'enabled' } },
    ]);
  });

  it('正文里伪造的 deliveryScope、hostId、passkeyId、授权版本都不起作用', async () => {
    const { s } = await server();
    const { device } = await registerDevice(s);
    const forged = { deliveryScope: 'hosted', hostId: OTHER_HOST_ID, passkeyId: 'pk_forged', authorizationRevision: 9 };
    expect((await s.api.post(SUBS, { ...input(APPLE + 'local'), ...forged })).status).toBe(200);
    expect(
      (await device.json('POST', SUBS, { ...input(FCM + 'hosted'), ...forged, deliveryScope: 'local', hostId: null }))
        .status,
    ).toBe(200);
    expect(row(s, APPLE + 'local')).toMatchObject({
      deliveryScope: 'local',
      hostId: null,
      passkeyId: null,
      authorizationRevision: 1,
    });
    expect(row(s, FCM + 'hosted')).toMatchObject({
      deliveryScope: 'hosted',
      hostId: HOST_ID,
      passkeyId: passkeyId(s, 'phone'),
      authorizationRevision: 1,
    });
  });

  it('设备通道里拿本机密码登录的 cookie 建不了订阅：401，什么都不写', async () => {
    const { s, sender } = await server();
    const device = new TunnelClient(s);
    device.cookies.set('vibench_session', s.api.cookie!.slice('vibench_session='.length));
    const result = await device.json('POST', SUBS, input(FCM + 'stolen'));
    expect(result.status).toBe(401);
    expect(count(s, 'push_subscriptions')).toBe(0);
    expect(sender).not.toHaveBeenCalled();
  });

  it('同一 endpoint 换了授权（本机与托管之间、换一把钥匙）返回 409 push_subscription_scope_mismatch，原订阅一点不变', async () => {
    const { s, sender } = await server();
    const a = await registerDevice(s, undefined, 'A');
    const b = await registerDevice(s, undefined, 'B');
    await s.api.post(SUBS, input(APPLE + 'local'));
    await a.device.json('POST', SUBS, input(FCM + 'a'));
    const before = [row(s, APPLE + 'local'), row(s, FCM + 'a')];
    sender.mockClear();
    for (const [client, endpoint] of [
      [a.device, APPLE + 'local'],
      [b.device, FCM + 'a'],
    ] as const) {
      const result = await client.json('POST', SUBS, input(endpoint));
      expect(result.status).toBe(409);
      expect(result.body.error.code).toBe('push_subscription_scope_mismatch');
    }
    const fromLocal = await s.api.post(SUBS, input(FCM + 'a'));
    expect([fromLocal.status, fromLocal.body.error.code]).toEqual([409, 'push_subscription_scope_mismatch']);
    expect([row(s, APPLE + 'local'), row(s, FCM + 'a')]).toEqual(before);
    expect(sender).not.toHaveBeenCalled();
  });

  it('同一授权再开一次：keys 变了授权版本加一，保留 id 和名字，不再发 enabled；keys 没变不加', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    const first = input(FCM + 'hosted');
    const created = (await device.json('POST', SUBS, first)).body.subscription;
    sender.mockClear();
    const same = await device.json('POST', SUBS, { ...first, name: '别的名字' });
    expect(same.body.subscription).toMatchObject({ id: created.id, name: '手机' });
    expect(row(s, FCM + 'hosted')!.authorizationRevision).toBe(1);
    const changed = await device.json('POST', SUBS, { ...input(FCM + 'hosted'), name: '别的名字' });
    expect(changed.body.subscription).toMatchObject({ id: created.id, name: '手机', deliveryScope: 'hosted' });
    expect(row(s, FCM + 'hosted')!.authorizationRevision).toBe(2);
    expect(sender).not.toHaveBeenCalled();
  });

  it('设备通道可以管理账号的全部订阅：改名、测试本机订阅、删掉', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    const local = (await s.api.post(SUBS, input(APPLE + 'local'))).body.subscription;
    expect((await device.json('PATCH', `${SUBS}/${local.id}`, { name: 'Mac' })).body.subscription).toMatchObject({
      name: 'Mac',
      deliveryScope: 'local',
    });
    expect((await device.json('POST', `${SUBS}/${local.id}/test`)).status).toBe(200);
    expect(sent(sender).at(-1)!.envelope).toEqual({ apiVersion: API_VERSION, hostId: null, notice: { kind: 'test' } });
    expect((await device.json('DELETE', `${SUBS}/${local.id}`)).status).toBe(204);
    expect(count(s, 'push_subscriptions')).toBe(0);
  });
});

describe('删除钥匙、退出', () => {
  it('删钥匙时在同一事务里删掉它在所有设备上建的订阅；别的钥匙和本机的留着', async () => {
    const { s } = await server();
    const a = await registerDevice(s, undefined, 'A');
    const twin = await loginDevice(s, a.authenticator);
    const b = await registerDevice(s, undefined, 'B');
    await a.device.json('POST', SUBS, input(FCM + 'a-phone'));
    await twin.device.json('POST', SUBS, input(APPLE + 'a-ipad'));
    await b.device.json('POST', SUBS, input(FCM + 'b'));
    await s.api.post(SUBS, input(APPLE + 'local'));
    expect((await s.api.delete(`/api/passkeys/${passkeyId(s, 'A')}`)).status).toBe(204);
    expect(
      s.runtime.db.$client
        .prepare('SELECT endpoint FROM push_subscriptions ORDER BY endpoint')
        .all()
        .map((r) => r.endpoint),
    ).toEqual([FCM + 'b', APPLE + 'local']);
  });

  it('退出登录不删订阅，之后的关注照常送到', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    await device.json('POST', SUBS, input(FCM + 'hosted'));
    expect((await device.request('POST', '/api/auth/logout')).status).toBe(204);
    expect(count(s, 'push_subscriptions')).toBe(1);
    const issue = await question(s, sender, 1);
    expect(sent(sender)).toMatchObject([
      {
        endpoint: FCM + 'hosted',
        envelope: { hostId: HOST_ID, notice: { kind: 'attention', issue: { id: issue.id } } },
      },
    ]);
  });
});

describe('重试和撤权的竞态', () => {
  const actions = {
    钥匙删除: async (s: TestServer) => {
      expect((await s.api.delete(`/api/passkeys/${passkeyId(s, 'phone')}`)).status).toBe(204);
    },
    移除订阅: async (s: TestServer, id: string) => {
      expect((await s.api.delete(`${SUBS}/${id}`)).status).toBe(204);
    },
    '重新开启、换了 keys': async (s: TestServer, _id: string, device: TunnelClient) => {
      expect((await device.json('POST', SUBS, input(FCM + 'hosted'))).status).toBe(200);
      expect(row(s, FCM + 'hosted')!.authorizationRevision).toBe(2);
    },
    '主机 leave': async (_s: TestServer, _id: string, _device: TunnelClient, dir: string) => {
      await callManagement(dir, { command: 'leave', yes: true });
    },
  };
  it.each(Object.keys(actions) as Array<keyof typeof actions>)(
    '第一次 5xx 之后%s，30 秒的重试不发送',
    async (action) => {
      const { s, sender, dir } = await server();
      const { device } = await registerDevice(s);
      const sub = (await device.json('POST', SUBS, input(FCM + 'hosted'))).body.subscription;
      sender.mockClear();
      sender.mockRejectedValue({ statusCode: 500 });
      // shouldAdvanceTime: fetch (the actions over HTTP) waits about 3 s while setTimeout stands still. The real
      // milliseconds that pass are nowhere near the 30-second retry, which advanceTimersByTimeAsync reaches.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
      try {
        await expect(s.runtime.push.test(userId(s), sub.id)).rejects.toMatchObject({ code: 'push_failed' });
        expect(sender).toHaveBeenCalledTimes(1);
        await actions[action](s, sub.id, device, dir);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(sender).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('同一授权、keys 没变时重试照常（对照）', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    const sub = (await device.json('POST', SUBS, input(FCM + 'hosted'))).body.subscription;
    sender.mockClear();
    sender.mockRejectedValueOnce({ statusCode: 500 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      await expect(s.runtime.push.test(userId(s), sub.id)).rejects.toMatchObject({ code: 'push_failed' });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sender).toHaveBeenCalledTimes(2);
      expect(JSON.parse(sender.mock.calls[1]![1])).toEqual({
        apiVersion: API_VERSION,
        hostId: HOST_ID,
        notice: { kind: 'test' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('换 keys 之前发出的那次晚到 410，不删掉换过 keys 的新订阅', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    const sub = (await device.json('POST', SUBS, input(FCM + 'hosted'))).body.subscription;
    let fail!: (reason: unknown) => void;
    sender.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const testing = s.runtime.push.test(userId(s), sub.id).catch((error) => error);
    await waitFor(() => sender.mock.calls.length === 2);
    const renewed = input(FCM + 'hosted');
    expect((await device.json('POST', SUBS, renewed)).status).toBe(200);
    fail({ statusCode: 410 });
    expect(await testing).toMatchObject({ code: 'push_gone' });
    expect(row(s, FCM + 'hosted')).toMatchObject({ id: sub.id, authorizationRevision: 2, p256dh: renewed.keys.p256dh });
  });

  it('删钥匙之前已经交给发送端的那次撤不回；它晚到的结果不复活订阅，删除之后的关注不再发给它', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    const sub = (await device.json('POST', SUBS, input(FCM + 'hosted'))).body.subscription;
    await s.api.post(SUBS, input(APPLE + 'local'));
    let finish!: () => void;
    sender.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const testing = s.runtime.push.test(userId(s), sub.id).catch((error) => error);
    await waitFor(() => sender.mock.calls.length === 3);
    expect((await s.api.delete(`/api/passkeys/${passkeyId(s, 'phone')}`)).status).toBe(204);
    finish();
    await testing;
    expect(row(s, FCM + 'hosted')).toBeUndefined();
    await question(s, sender, 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent(sender).map(({ endpoint }) => endpoint)).toEqual([APPLE + 'local']);
  });
});

describe('主机身份换代', () => {
  it('在线 leave：托管订阅删掉，本机的留着、照常收到关注', async () => {
    const { s, sender, dir } = await server();
    const { device } = await registerDevice(s);
    await device.json('POST', SUBS, input(FCM + 'hosted'));
    await s.api.post(SUBS, input(APPLE + 'local'));
    await callManagement(dir, { command: 'leave', yes: true });
    expect((await s.api.get('/api/push')).body.subscriptions.map((view: any) => view.endpoint)).toEqual([
      APPLE + 'local',
    ]);
    await question(s, sender, 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent(sender).map(({ endpoint, envelope }) => [endpoint, envelope.hostId])).toEqual([
      [APPLE + 'local', null],
    ]);
  });

  it('Server 停着时换了主机 ID：旧托管订阅不再发送、列表里 requiresReenable，测试返回 409 push_reenable_required；同一 endpoint 在新身份下重开要先退订', async () => {
    const dir = joinedHost();
    const dbPath = join(stateDir(), 'db.sqlite');
    const first = await server(recorder(), dir, dbPath);
    const { device } = await registerDevice(first.s);
    await device.json('POST', SUBS, input(FCM + 'hosted'));
    await first.s.api.post(SUBS, input(APPLE + 'local'));
    await first.s.close();
    writeRegistration(dir, { hostId: OTHER_HOST_ID });
    const { s, sender } = await server(recorder(), dir, dbPath);
    const views = (await s.api.get('/api/push')).body.subscriptions;
    expect(views.map((view: any) => [view.endpoint, view.hostId, view.requiresReenable])).toEqual([
      [FCM + 'hosted', HOST_ID, true],
      [APPLE + 'local', null, false],
    ]);
    const tested = await s.api.post(`${SUBS}/${views[0].id}/test`);
    expect([tested.status, tested.body.error.code]).toEqual([409, 'push_reenable_required']);
    expect(sender).not.toHaveBeenCalled();
    await question(s, sender, 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent(sender).map(({ endpoint }) => endpoint)).toEqual([APPLE + 'local']);
    const again = await registerDevice(s);
    const reopened = await again.device.json('POST', SUBS, input(FCM + 'hosted'));
    expect([reopened.status, reopened.body.error.code]).toEqual([409, 'push_subscription_scope_mismatch']);
  });
});

describe('订阅事务里复查钥匙（安全审阅 P-1）', () => {
  it('钥匙不是这次的主机 ID 做的（读正文期间在线换了身份）：401，什么都不写；同一把钥匙在它自己的主机 ID 下照常', async () => {
    const { s } = await server();
    await registerDevice(s);
    const owner = { scope: 'hosted' as const, userId: userId(s), passkeyId: passkeyId(s, 'phone'), hostId: HOST_ID };
    // The identity changed while the body was read: the scope is the new host ID, the login's passkey the old one's.
    s.runtime.db.$client.prepare('UPDATE passkeys SET hostId = ? WHERE name = ?').run(OTHER_HOST_ID, 'phone');
    await expect(s.runtime.push.subscribe(owner, input(FCM + 'raced'))).rejects.toMatchObject({
      status: 401,
      code: 'unauthorized',
    });
    expect(row(s, FCM + 'raced')).toBeUndefined();
    s.runtime.db.$client.prepare('UPDATE passkeys SET hostId = ? WHERE name = ?').run(HOST_ID, 'phone');
    expect(await s.runtime.push.subscribe(owner, input(FCM + 'own'))).toMatchObject({
      hostId: HOST_ID,
      requiresReenable: false,
    });
  });
});

describe('托管网页的地址改了', () => {
  it('VIBENCH_WEB_ORIGIN 改了之后，旧 RP 的钥匙开的托管订阅不发、requiresReenable；改回来又照常', async () => {
    const dir = joinedHost();
    const dbPath = join(stateDir(), 'db.sqlite');
    const first = await server(recorder(), dir, dbPath);
    const { device } = await registerDevice(first.s);
    await device.json('POST', SUBS, input(FCM + 'hosted'));
    await first.s.close();
    const moved = await hostedServer({ relayStateDir: dir, dbPath, webOrigin: 'https://other.vibench.dev' }, { pushSender: recorder() });
    const [view] = (await moved.api.get('/api/push')).body.subscriptions;
    expect(view).toMatchObject({ hostId: HOST_ID, requiresReenable: true });
    expect((await moved.api.post(`${SUBS}/${view.id}/test`)).body.error.code).toBe('push_reenable_required');
    await moved.close();
    const back = await server(recorder(), dir, dbPath);
    expect((await back.s.api.get('/api/push')).body.subscriptions[0]).toMatchObject({ requiresReenable: false });
    expect((await back.s.api.post(`${SUBS}/${view.id}/test`)).status).toBe(200);
  });
});

describe('信封、topic 与载荷预算', () => {
  it('已知网页地址时，只有 Apple 收到自带通知入口和通用文字的推送，托管和本机各自保留原信封', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    await s.api.post(SUBS, input(APPLE + 'local'));
    await device.json('POST', SUBS, input('https://another.push.apple.com/hosted'));
    await device.json('POST', SUBS, input(FCM + 'other'));
    const apple = (data: PushNotice) => ({
      web_push: 8030,
      mutable: true,
      notification: {
        title: 'Vibench',
        body: 'Vibench 有新的待处理事项。',
        navigate: `${ORIGIN}/notification?host=${data.hostId ?? 'local'}&version=${API_VERSION}&page=notifications`,
        data,
      },
    });
    const hosted = { ...pushEnvelopes.hostedEnabled, hostId: HOST_ID };
    expect(sender.mock.calls.map(([, payload]) => JSON.parse(payload))).toEqual([
      apple(pushEnvelopes.localEnabled),
      apple(hosted),
      hosted,
    ]);
  });

  it('enabled、test、attention 都套固定信封：本机 hostId 为 null，托管是订阅时的主机 ID；attention 的 topic 按入口和主机隔离、32 个 base64url 字符；enabled/test 没有 topic', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    const local = (await s.api.post(SUBS, input(APPLE + 'local'))).body.subscription;
    const hosted = (await device.json('POST', SUBS, input(FCM + 'hosted'))).body.subscription;
    await s.api.post(`${SUBS}/${local.id}/test`);
    await s.api.post(`${SUBS}/${hosted.id}/test`);
    const tests = sent(sender);
    expect(tests.map(({ envelope }) => envelope)).toEqual([
      pushEnvelopes.localEnabled,
      { ...pushEnvelopes.hostedEnabled, hostId: HOST_ID },
      pushEnvelopes.localTest,
      { ...pushEnvelopes.hostedTest, hostId: HOST_ID },
    ]);
    expect(tests.map(({ topic }) => topic)).toEqual([undefined, undefined, undefined, undefined]);
    const issue = await question(s, sender, 2);
    const attention = sent(sender).sort((a, b) => (a.envelope.hostId === null ? -1 : 1) - (b.envelope.hostId === null ? -1 : 1));
    expect(attention.map(({ endpoint, envelope }) => [endpoint, envelope.apiVersion, envelope.hostId])).toEqual([
      [APPLE + 'local', API_VERSION, null],
      [FCM + 'hosted', API_VERSION, HOST_ID],
    ]);
    expect(attention.map(({ topic }) => topic)).toEqual([
      topicOf('local', null, issue.id),
      topicOf('hosted', HOST_ID, issue.id),
    ]);
    for (const { topic, payload, envelope } of attention) {
      expect(topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
      const wire = JSON.parse(payload);
      expect(wire.notification?.data ?? wire).toEqual(envelope);
      expect(Object.keys(envelope)).toEqual(['apiVersion', 'hostId', 'notice']);
      expect(shape(envelope.notice)).toEqual(shape(pushEnvelopes.hostedAttention.notice));
      expect(envelope.notice).toEqual(attention[0]!.envelope.notice);
    }
    expect(topicOf('hosted', OTHER_HOST_ID, issue.id)).not.toBe(attention[1]!.topic);
  });

  it('emoji、控制字符和超长内容：本机和托管的每条最终信封都不超过 3000 字节，仍是完整的信封', async () => {
    const { s, sender } = await server();
    const { device } = await registerDevice(s);
    await s.api.post(SUBS, input(APPLE + 'local'));
    await device.json('POST', SUBS, input(FCM + 'hosted'));
    const { id } = await question(s, sender, 2, (q) => {
      q.input.questions[0]!.question = '🦊\u0001"中文\\'.repeat(2000);
    });
    for (const { payload, envelope } of sent(sender)) {
      expect(Buffer.byteLength(JSON.stringify(envelope))).toBeLessThanOrEqual(3000);
      expect(Buffer.byteLength(payload) + 103).toBeLessThanOrEqual(4096);
      expect(envelope.notice.kind).toBe('attention');
    }
    // A title that only fits after shortening: both envelopes, each with its own shell, stay in budget.
    sender.mockClear();
    s.clock.advance(1000);
    s.runtime.db.update(issues).set({ title: '🦊\u0002'.repeat(1000) }).where(eq(issues.id, id)).run();
    s.runtime.db.update(issueRuns).set({ attentionSince: s.clock.now().toISOString() }).where(eq(issueRuns.issueId, id)).run();
    s.runtime.bus.publish([{ type: 'issue.updated', issue: (await s.api.get(`/api/issues/${id}`)).body.issue }]);
    await waitFor(() => sender.mock.calls.length === 2);
    for (const { payload, envelope } of sent(sender)) {
      expect(Buffer.byteLength(JSON.stringify(envelope))).toBeLessThanOrEqual(3000);
      expect(Buffer.byteLength(payload) + 103).toBeLessThanOrEqual(4096);
      expect((envelope.notice as any).issue.title.startsWith('🦊')).toBe(true);
    }
  });
});
