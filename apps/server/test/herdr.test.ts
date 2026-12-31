import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from '@vibench/test-kit';
import type { HerdrAgent, HerdrStateMessage, Hello } from '@vibench/protocol';
import type { HerdrDeviceView, PushNotice } from '@vibench/http';
import { API_VERSION } from '@vibench/connection/version';
import { PUSH_PAYLOAD_LIMIT, readPush } from '@vibench/connection/push';
import type { WebEvent } from '../src/bus.ts';
import { pushTopic, type PushSender } from '../src/domain/push.ts';
import { DeviceService } from '../src/domain/devices.ts';
import { HerdrDirectory } from '../src/domain/herdr.ts';
import { pushEnvelopes } from '@vibench/connection/fixtures/push';
import { hostedServer, registerDevice } from './support/passkeys.ts';
import { HOST_ID } from './support/host.ts';
import { loadFixture } from './support/fixtures.ts';
import { startTestServer, type TestServer } from './support/harness.ts';
import { waitFor } from './support/wait.ts';

const hello = loadFixture<Hello>('hello');
const deviceId = hello.dispatcher.id;
const connected = { state: 'connected', serverVersion: '0.9.5', binaryVersion: '0.9.5', protocol: 1 } as const;
const agent = (changes: Partial<HerdrAgent> = {}): HerdrAgent => ({
  paneId: 'w1:p1',
  workspaceId: 'w1',
  tabId: 't1',
  agent: 'claude',
  status: 'working',
  stateChangeSeq: 1,
  ...changes,
});
const state = (agents = [agent()], status: HerdrStateMessage['status'] = connected): HerdrStateMessage => ({
  kind: 'herdr.state',
  status,
  workspaces: [{ id: 'w1', number: 1, label: '工作区' }],
  tabs: [{ id: 't1', workspaceId: 'w1', label: '任务' }],
  agents,
});
const view = (s: TestServer) => s.runtime.herdr.view(deviceId)!;
async function setup() {
  const sender = vi.fn<PushSender>(async () => {});
  const s = await startTestServer({}, undefined, { pushSender: sender });
  const dispatcher = await s.connectDispatcher({ hello: { herdr: connected } });
  const ec = createECDH('prime256v1');
  ec.generateKeys();
  await s.api.post('/api/push/subscriptions', {
    endpoint: 'https://web.push.apple.com/herdr',
    name: '手机',
    keys: { p256dh: ec.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  });
  sender.mockClear();
  return { s, sender, dispatcher };
}

it('herdr 接口需登录，只列启用设备；设备、接口和实时整份视图一致，未知状态保留种类并归一化', async () => {
  const s = await startTestServer();
  s.clock.freeze();
  expect((await s.anonymous().get('/api/herdr')).status).toBe(401);
  await s.connectDispatcher();
  expect((await s.api.get('/api/herdr')).body).toEqual({ devices: [] });
  const dispatcher = await s.connectDispatcher({ hello: { herdr: connected } });
  const events: WebEvent[] = [];
  s.runtime.bus.subscribe((e) => events.push(e));
  dispatcher.emitHerdr(state([agent({ status: 'future_status', agent: 'future_agent' })]));
  await waitFor(() => events.find((e) => e.type === 'herdr.updated' && e.device.agents.length === 1), 'herdr snapshot');
  const response = await s.api.get<{ devices: HerdrDeviceView[] }>('/api/herdr');
  expect(response.status).toBe(200);
  const device = response.body.devices[0]!;
  expect(device).toEqual(view(s));
  expect(device).toMatchObject({
    deviceId,
    deviceName: hello.dispatcher.name,
    online: true,
    status: { state: 'connected', reason: null, serverVersion: '0.9.5', serverStale: false },
    agents: [{ kind: 'future_agent', status: 'unknown', name: null, title: null, cwd: null, blockedSince: null }],
  });
  expect(device.revision).toBeGreaterThanOrEqual(s.clock.now().getTime() - 5000);
  expect(events.filter((e) => e.type === 'herdr.updated').at(-1)).toEqual({ type: 'herdr.updated', device });
  expect((await s.api.get('/api/devices')).body.devices[0].herdr).toEqual(device.status);
});

it('状态时间按 pane 保留；元数据变化不重置；变化、离开 blocked、退出后重现都有新时间和 revision', async () => {
  const s = await startTestServer();
  s.clock.freeze();
  await s.connectDispatcher({ hello: { herdr: connected } });
  const directory = s.runtime.herdr;
  directory.recordState(deviceId, state());
  const first = view(s);
  s.clock.advance(1000);
  directory.recordState(deviceId, state([agent({ name: '新名字' })]));
  expect(view(s).agents[0]!.statusSince).toBe(first.agents[0]!.statusSince);
  expect(view(s).revision).toBeGreaterThan(first.revision);
  directory.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2 })]));
  const blocked = view(s).agents[0]!;
  expect(blocked.statusSince).toBe(s.clock.now().toISOString());
  expect(blocked.blockedSince).toBe(blocked.statusSince);
  s.clock.advance(1000);
  directory.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 3 })]));
  expect(view(s).agents[0]!.blockedSince).toBe(blocked.blockedSince);
  directory.recordState(deviceId, state([agent({ status: 'done' })]));
  expect(view(s).agents[0]).toMatchObject({
    status: 'done',
    blockedSince: null,
    statusSince: s.clock.now().toISOString(),
  });
  directory.recordState(deviceId, state([]));
  expect(directory.agent(deviceId, 'w1:p1')).toBeUndefined();
  s.clock.advance(1000);
  directory.recordState(deviceId, state());
  expect(view(s).agents[0]!.statusSince).toBe(s.clock.now().toISOString());
});

it('第一份 connected 快照为静默基线；进入 blocked 推一次，相同 seq 不推，seq 改变再推，新 pane 也推', async () => {
  const { s, sender } = await setup();
  const directory = s.runtime.herdr;
  directory.recordState(deviceId, state([agent({ status: 'blocked' })]));
  expect(sender).not.toHaveBeenCalled();
  directory.recordState(deviceId, state([agent({ status: 'blocked' })]));
  expect(sender).not.toHaveBeenCalled();
  directory.recordState(deviceId, state());
  directory.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2 })]));
  expect(sender).toHaveBeenCalledTimes(1);
  directory.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2, title: '改标题' })]));
  expect(sender).toHaveBeenCalledTimes(1);
  directory.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 3 })]));
  expect(sender).toHaveBeenCalledTimes(2);
  directory.recordState(deviceId, state([agent({ paneId: 'w1:p2', status: 'blocked' })]));
  expect(sender).toHaveBeenCalledTimes(3);
  const notice = JSON.parse(sender.mock.calls[0]![1]) as PushNotice;
  expect(notice).toEqual({
    apiVersion: API_VERSION,
    hostId: null,
    notice: {
      kind: 'herdr',
      device: { id: deviceId, name: hello.dispatcher.name },
      showDevice: false,
      agent: { paneId: 'w1:p1', kind: 'claude', name: '任务', workspace: '工作区', tab: '任务' },
    },
  });
  expect(sender.mock.calls[0]![2].topic).toBe(pushTopic('local', null, `herdr:${deviceId}:w1:p1`));
  expect(sender.mock.calls[2]![2].topic).not.toBe(sender.mock.calls[0]![2].topic);
});

it('每台设备分别建立基线；名称回退 name、title、tab；多台启用设备在通知显示设备名', async () => {
  const { s, sender } = await setup();
  const otherId = 'dsp_other';
  await s.connectDispatcher({ hello: { dispatcher: { ...hello.dispatcher, id: otherId }, herdr: connected } });
  s.runtime.herdr.recordState(deviceId, state());
  s.runtime.herdr.recordState(otherId, state([agent({ status: 'blocked' })]));
  expect(sender).not.toHaveBeenCalled();
  s.runtime.herdr.recordState(deviceId, state([agent({ status: 'blocked', name: '自选名字', title: '标题' })]));
  expect(JSON.parse(sender.mock.calls[0]![1]).notice).toMatchObject({ showDevice: true, agent: { name: '自选名字' } });
  s.runtime.herdr.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2, title: '标题' })]));
  expect(JSON.parse(sender.mock.calls[1]![1]).notice.agent.name).toBe('标题');
});

it('断线隐藏 Agent 和 agent()，重连比较之前的快照，同一次 blocked 不重复推送', async () => {
  const { s, sender, dispatcher } = await setup();
  s.runtime.herdr.recordState(deviceId, state());
  s.runtime.herdr.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2 })]));
  const revision = view(s).revision;
  const since = view(s).agents[0]!.blockedSince;
  await dispatcher.close();
  await waitFor(() => !view(s).online, 'offline');
  expect(view(s).agents).toEqual([]);
  expect(view(s).revision).toBeGreaterThan(revision);
  expect(s.runtime.herdr.agent(deviceId, 'w1:p1')).toBeUndefined();
  await s.connectDispatcher({ hello: { herdr: connected } });
  s.runtime.herdr.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2 })]));
  expect(sender).toHaveBeenCalledTimes(1);
  expect(view(s).agents[0]!.blockedSince).toBe(since);
  s.runtime.herdr.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 3 })]));
  expect(sender).toHaveBeenCalledTimes(2);
});

it('unavailable 不消费首次基线；herdr 暂时不可用隐藏 Agent，同 seq 恢复不重复通知', async () => {
  const { s, sender } = await setup();
  const directory = s.runtime.herdr;
  const unavailable = { state: 'unavailable', reason: 'not_running', detail: 'socket missing' } as const;
  directory.recordState(deviceId, state([], unavailable));
  directory.recordState(deviceId, state([agent({ status: 'blocked' })]));
  expect(sender).not.toHaveBeenCalled();
  directory.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2 })]));
  expect(sender).toHaveBeenCalledTimes(1);
  directory.recordState(deviceId, state([], unavailable));
  expect(view(s).agents).toEqual([]);
  expect(directory.agent(deviceId, 'w1:p1')).toBeUndefined();
  directory.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2 })]));
  expect(sender).toHaveBeenCalledTimes(1);
});

it('连接状态改变才写库并推 device.updated；hello 无 herdr 清空；移除不另发 herdr.updated', async () => {
  const s = await startTestServer();
  s.clock.freeze();
  const dispatcher = await s.connectDispatcher({ hello: { herdr: connected } });
  const events: WebEvent[] = [];
  s.runtime.bus.subscribe((e) => events.push(e));
  s.runtime.herdr.recordState(deviceId, state());
  const stored = () => s.runtime.db.$client.prepare('SELECT herdr FROM devices WHERE id = ?').get(deviceId)!.herdr;
  const initial = stored();
  s.clock.advance(1000);
  s.runtime.herdr.recordState(deviceId, state());
  expect(stored()).toBe(initial);
  expect(events.filter((e) => e.type === 'device.updated')).toEqual([]);
  s.runtime.herdr.recordState(deviceId, state([], { state: 'unavailable', reason: 'future_reason', detail: '原文' }));
  expect(JSON.parse(String(stored()))).toMatchObject({
    reason: 'future_reason',
    detail: '原文',
    reportedAt: s.clock.now().toISOString(),
  });
  expect(events.filter((e) => e.type === 'device.updated')).toHaveLength(1);
  await dispatcher.close();
  const disabled = await s.connectDispatcher();
  expect((await s.api.get('/api/herdr')).body.devices).toEqual([]);
  expect(stored()).toBeNull();
  await disabled.close();
  await s.connectDispatcher({ hello: { herdr: connected } });
  events.length = 0;
  expect((await s.api.delete(`/api/devices/${deviceId}`)).status).toBe(204);
  expect((await s.api.get('/api/herdr')).body.devices).toEqual([]);
  expect(events.filter((e) => e.type === 'herdr.updated')).toEqual([]);
});

it.each([
  ['0.9.4', '0.9.5', true],
  ['0.9.5', '0.9.5', false],
  ['0.10.0', '0.9.9', false],
  ['1.0.0-rc.1', '1.0.0', true],
  ['1.0.0-rc.2', '1.0.0-rc.10', true],
  ['1.0.0-1', '1.0.0-alpha', true],
  ['1.0.0-alpha', '1.0.0-alpha.1', true],
  ['1.0.0+build.1', '1.0.0+build.2', false],
  ['1.0.0', '1.0.0-rc.1', false],
  ['bad', '0.9.5', false],
  ['0.9.5', undefined, false],
  ['01.0.0', '2.0.0', false],
  ['1.0.0-01', '2.0.0', false],
])('serverStale 按 semver 比较 %s / %s → %s', async (serverVersion, binaryVersion, serverStale) => {
  const s = await startTestServer();
  s.clock.freeze();
  await s.connectDispatcher({ hello: { herdr: { state: 'connected', serverVersion, binaryVersion } } });
  expect(view(s).status!.serverStale).toBe(serverStale);
});

it('herdr 推送按最终信封预算缩短 Unicode、控制字符和种类；topic 按入口、主机、pane 区分', async () => {
  const { s, sender } = await setup();
  s.runtime.herdr.recordState(deviceId, state());
  const huge = '\u0000😺中文"\\'.repeat(1000);
  const snapshot = state([agent({ status: 'blocked', name: huge, agent: huge })]);
  snapshot.workspaces[0]!.label = huge;
  snapshot.tabs[0]!.label = huge;
  s.runtime.herdr.recordState(deviceId, snapshot);
  expect(sender).toHaveBeenCalledTimes(1);
  expect(Buffer.byteLength(sender.mock.calls[0]![1])).toBeLessThanOrEqual(PUSH_PAYLOAD_LIMIT);
  const payload = JSON.parse(sender.mock.calls[0]![1]);
  expect(payload.notice.agent.paneId).toBe('w1:p1');
  const key = `herdr:${deviceId}:w1:p1`;
  expect(pushTopic('local', null, key)).not.toBe(pushTopic('hosted', 'rh_one', key));
  expect(pushTopic('hosted', 'rh_one', key)).not.toBe(pushTopic('hosted', 'rh_two', key));
});

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});
it('重启仅持久化设备连接情况，Agent 不落库，第一份快照静默且 revision 从新启动时间开始', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-herdr-'));
  temporary.push(dir);
  const dbPath = join(dir, 'server.sqlite');
  const first = await startTestServer({ dbPath });
  const dispatcher = await first.connectDispatcher({ hello: { herdr: connected } });
  first.runtime.herdr.recordState(deviceId, state([agent({ status: 'blocked' })]));
  const before = view(first).revision;
  await dispatcher.close();
  await first.close();
  const next = await startTestServer({ dbPath });
  const persisted = (await next.api.get('/api/herdr')).body.devices[0];
  expect(persisted).toMatchObject({ deviceId, online: false, agents: [], status: { state: 'connected' } });
  expect(persisted.revision).toBeGreaterThan(before);
  const notify = vi.spyOn(next.runtime.push, 'notifyHerdr');
  await next.connectDispatcher({ hello: { herdr: connected } });
  next.runtime.herdr.recordState(deviceId, state([agent({ status: 'blocked' })]));
  expect(notify).not.toHaveBeenCalled();
  await next.close();
});


it('关闭后重开 herdr 不复用较小的 revision，关闭事件清空目录，重新开启重新建立静默基线', async () => {
  const { s, sender } = await setup();
  const events: WebEvent[] = [];
  s.runtime.bus.subscribe(event => events.push(event));
  for (let i = 0; i < 5; i++) s.runtime.herdr.recordState(deviceId, state());
  const previous = view(s).revision;
  s.runtime.herdr.recordHello(deviceId, undefined);
  const disabled = events.filter(event => event.type === 'herdr.updated').at(-1)!;
  expect(disabled).toMatchObject({ device: { status: null, agents: [], workspaces: [], tabs: [] } });
  s.runtime.herdr.recordHello(deviceId, connected);
  s.runtime.herdr.recordState(deviceId, state([agent({ status: 'blocked' })]));
  expect(view(s).revision).toBeGreaterThan(previous);
  expect(sender).not.toHaveBeenCalled();
});


it('预留的 suppress 按设备和 pane 生效；被抑制的同一次 blocked 不补推', async () => {
  const s = await startTestServer();
  await s.connectDispatcher({ hello: { herdr: connected } });
  const suppress = vi.fn(() => true);
  const notifyHerdr = vi.fn();
  const directory = new HerdrDirectory(new DeviceService(s.runtime.db, s.runtime.gateway, s.runtime.bus, s.clock.now),
    s.runtime.bus, s.clock.now, { suppress, notifyHerdr });
  directory.recordState(deviceId, state());
  directory.recordState(deviceId, state([agent({ status: 'blocked' })]));
  expect(suppress).toHaveBeenCalledWith(deviceId, 'w1:p1');
  expect(notifyHerdr).not.toHaveBeenCalled();
  suppress.mockReturnValue(false);
  directory.recordState(deviceId, state([agent({ status: 'blocked' })]));
  expect(notifyHerdr).not.toHaveBeenCalled();
  directory.recordState(deviceId, state([agent({ status: 'blocked', stateChangeSeq: 2 })]));
  expect(notifyHerdr).toHaveBeenCalledTimes(1);
});

it('无法容纳的路由 ID 不阻塞快照处理，通知失败不影响目录更新', async () => {
  const { s, sender } = await setup();
  s.runtime.herdr.recordState(deviceId, state());
  expect(() => s.runtime.herdr.recordState(deviceId, state([agent({ paneId: 'x'.repeat(5000), status: 'blocked' })])))
    .not.toThrow();
  expect(sender).not.toHaveBeenCalled();
  expect(view(s).agents).toHaveLength(1);
});

it('同一 herdr 通知发送到本机和当前托管订阅，信封符合契约；撤销的托管订阅不再发送', async () => {
  const sender = vi.fn<PushSender>(async () => {});
  const s = await hostedServer({}, { pushSender: sender });
  const ec = createECDH('prime256v1'); ec.generateKeys();
  const input = (endpoint: string) => ({ endpoint, name: '手机',
    keys: { p256dh: ec.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } });
  expect((await s.api.post('/api/push/subscriptions', input('https://web.push.apple.com/local'))).status).toBe(200);
  const { device } = await registerDevice(s);
  expect((await device.json('POST', '/api/push/subscriptions', input('https://web.push.apple.com/hosted'))).status).toBe(200);
  sender.mockClear();
  s.runtime.push.notifyHerdr(pushEnvelopes.localHerdr.notice);
  expect(sender).toHaveBeenCalledTimes(2);
  const actual = sender.mock.calls.map(([, payload]) => readPush(payload));
  expect(actual).toEqual([pushEnvelopes.localHerdr, { ...pushEnvelopes.hostedHerdr, hostId: HOST_ID }]);
  expect(sender.mock.calls[0]![2].topic).not.toBe(sender.mock.calls[1]![2].topic);
  const passkey = s.runtime.db.$client.prepare('SELECT id FROM passkeys').get()!;
  expect((await s.api.delete('/api/passkeys/' + passkey.id)).status).toBe(204);
  sender.mockClear();
  s.runtime.push.notifyHerdr(pushEnvelopes.localHerdr.notice);
  expect(sender).toHaveBeenCalledTimes(1);
  expect(sender.mock.calls[0]![0].endpoint).toBe('https://web.push.apple.com/local');
});
