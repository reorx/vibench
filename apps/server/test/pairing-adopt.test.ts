import { readdirSync } from 'node:fs';
import { describe, expect, it } from '@vibench/test-kit';
import { runHostCommand } from '../src/auth/owner-commands.ts';
import { MIGRATIONS_DIR } from '../src/db/client.ts';
import { callManagement, type ManagementCommand } from '../src/relay/rpc.ts';
import { FakeDispatcher } from './support/fake-dispatcher.ts';
import { createProject, startTestServer, type TestServer } from './support/harness.ts';
import { stateDir } from './support/host.ts';

// The installed host pairs its own dispatcher like any other device (kb/plans/2026-11-13-release-install/release-package.md,
// T10): `vibench setup` asks the running Server for a pairing code on its owner socket (pair_code: no public address
// needed), and the dispatcher redeems it over loopback, which answers with the loopback address. The author's live
// host already has a device row, made by a dispatcher with the shared secret; adopting it gives that row a token
// instead of making a new device, so projects, sessions and worktrees stay on the same id, and the shared secret
// stops working for it. server_status tells `vibench status` and `setup` what the running Server is.

const machine = { name: 'Host Mac', version: '0.16.0', os: 'darwin', arch: 'arm64' };
const MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => /^\d{14}_/.test(name)).length;

async function owned(
  overrides: Parameters<typeof startTestServer>[0] = {},
): Promise<{ server: TestServer; dir: string }> {
  const dir = stateDir();
  return { server: await startTestServer({ relayStateDir: dir, ...overrides }), dir };
}

function owner(dir: string, command: Record<string, unknown>): Promise<any> {
  return callManagement(dir, command as ManagementCommand);
}

async function refused(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected the command to be refused');
}

function redeem(server: TestServer, code: string, headers: Record<string, string> = {}) {
  return fetch(`${server.url}/dispatcher/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ code, ...machine }),
  }).then(async (response) => ({ status: response.status, body: (await response.json()) as any }));
}

function deviceRows(server: TestServer) {
  return server.runtime.db.$client.prepare('SELECT id, name, tokenHash, removedAt FROM devices ORDER BY id').all();
}

describe('owner socket 的 pair_code 和回环兑换', () => {
  it('没有 VIBENCH_PUBLIC_URL 也能生成：只有 id、code、expiresAt，不拼安装命令', async () => {
    const { server, dir } = await owned({ publicUrl: undefined });
    const before = server.clock.now().getTime();
    const result = await owner(dir, { command: 'pair_code', name: 'Host Mac' });
    expect(Object.keys(result).sort()).toEqual(['code', 'expiresAt', 'id']);
    expect(result.code).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    expect(Date.parse(result.expiresAt) - before).toBeGreaterThanOrEqual(15 * 60_000);
    expect((await server.api.get(`/api/devices/pairings/${result.id}`)).body).toMatchObject({ usedAt: null });
  });

  it('从本机兑换：返回 http://127.0.0.1:<主端口>（不是 publicUrl），建一台新设备，带配对码上的名字', async () => {
    const { server, dir } = await owned({ publicUrl: undefined });
    const { code } = await owner(dir, { command: 'pair_code', name: '书房 Mac' });
    const result = await redeem(server, code);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      deviceId: expect.stringMatching(/^dsp_/),
      token: expect.any(String),
      serverUrl: server.url,
      name: '书房 Mac',
    });
    await server.connectDispatcher({
      secret: result.body.token,
      hello: { dispatcher: { ...machine, id: result.body.deviceId } },
    });
    expect((await server.api.get('/api/devices')).body.devices).toMatchObject([
      { id: result.body.deviceId, online: true },
    ]);
  });

  it('设备页生成的码从本机兑换也返回回环地址；经转发（X-Forwarded-For 不是本机）来的返回 publicUrl', async () => {
    const { server } = await owned({ publicUrl: 'http://mini.tailnet.test:4620/' });
    const local = (await server.api.post('/api/devices/pairings', {})).body;
    expect(local.installCommand).toContain('http://mini.tailnet.test:4620/dispatcher/install.sh');
    expect((await redeem(server, local.code)).body.serverUrl).toBe(server.url);
    const remote = (await server.api.post('/api/devices/pairings', {})).body;
    const result = await redeem(server, remote.code, { 'X-Forwarded-For': '100.64.0.7' });
    expect(result.status).toBe(200);
    expect(result.body.serverUrl).toBe('http://mini.tailnet.test:4620');
  });

  it('不是从本机来、又没有 publicUrl：503 public_url_missing，码没用掉', async () => {
    const { server, dir } = await owned({ publicUrl: undefined });
    const { id, code } = await owner(dir, { command: 'pair_code' });
    const result = await redeem(server, code, { 'X-Forwarded-For': '100.64.0.7' });
    expect(result.status).toBe(503);
    expect(result.body.error.code).toBe('public_url_missing');
    expect((await server.api.get(`/api/devices/pairings/${id}`)).body.usedAt).toBeNull();
    expect((await redeem(server, code)).status).toBe(200);
  });

  it('参数不对：invalid_message', async () => {
    const { dir } = await owned();
    expect(await refused(owner(dir, { command: 'pair_code', extra: 1 }))).toBe('invalid_message');
    expect(await refused(owner(dir, { command: 'pair_code', name: '' }))).toBe('invalid_message');
    expect(await refused(owner(dir, { command: 'pair_code', adoptDeviceId: 42 }))).toBe('invalid_message');
  });

  it('只有运行中的 Server 能做：离线的命令行没有 pair_code、server_status', () => {
    for (const command of [{ command: 'pair_code' }, { command: 'server_status' }] as const)
      expect(() => runHostCommand(command, undefined as never, undefined as never)).toThrow('management_unavailable');
  });
});

describe('领养已有的设备（live 的共享密钥设备）', () => {
  /** A host whose dispatcher has connected with the shared secret, as live's has, and has a project. */
  async function sharedHost() {
    const { server, dir } = await owned();
    const shared = await server.connectDispatcher();
    const project = await createProject(server);
    const [device] = (await server.api.get('/api/devices')).body.devices;
    expect(deviceRows(server)).toEqual([{ id: device.id, name: device.name, tokenHash: null, removedAt: null }]);
    return { server, dir, shared, project, device };
  }

  it('兑换后还是同一个设备 id 和名字，只多了令牌；项目还在它上面；设备令牌能上线', async () => {
    const { server, dir, project, device } = await sharedHost();
    const { code } = await owner(dir, { command: 'pair_code', adoptDeviceId: device.id });
    const result = await redeem(server, code);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      deviceId: device.id,
      token: expect.any(String),
      serverUrl: server.url,
      name: device.name,
    });
    const rows = deviceRows(server) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: device.id, name: device.name, removedAt: null, tokenHash: expect.any(String) });

    await server.connectDispatcher({ secret: result.body.token, hello: { dispatcher: { ...machine, id: device.id } } });
    expect((await server.api.get('/api/devices')).body.devices).toMatchObject([{ id: device.id, online: true }]);
    expect((await server.api.get(`/api/projects/${project.id}`)).body.project.deviceId).toBe(device.id);
  });

  it('领养之后共享密钥连不上这台设备了（4401）', async () => {
    const { server, dir, device } = await sharedHost();
    const { code } = await owner(dir, { command: 'pair_code', adoptDeviceId: device.id });
    expect((await redeem(server, code)).status).toBe(200);
    const again = await FakeDispatcher.open({ url: server.wsUrl, secret: server.runtime.config.dispatcherSecret! });
    again.sendHello({ dispatcher: { ...machine, id: device.id } });
    expect((await again.waitForClose()).code).toBe(4401);
  });

  it('生成时就拒绝：没有这台设备、已移除、已经有令牌', async () => {
    const { server, dir } = await owned({ publicUrl: 'https://mini.example.test' });
    expect(await refused(owner(dir, { command: 'pair_code', adoptDeviceId: 'dsp_nobody' }))).toBe('device_not_found');

    const paired = await redeem(server, (await server.api.post('/api/devices/pairings', {})).body.code);
    expect(await refused(owner(dir, { command: 'pair_code', adoptDeviceId: paired.body.deviceId }))).toBe(
      'device_not_adoptable',
    );

    await server.connectDispatcher({ hello: { dispatcher: { ...machine, id: 'dsp_gone' } } });
    expect((await server.api.delete('/api/devices/dsp_gone')).status).toBe(204);
    expect(await refused(owner(dir, { command: 'pair_code', adoptDeviceId: 'dsp_gone' }))).toBe('device_not_adoptable');
    expect(server.runtime.db.$client.prepare('SELECT count(*) AS n FROM pairing_codes').get()?.n).toBe(1);
  });

  it('兑换时再查一次：同一台设备的第二个领养码 409 device_not_adoptable，第一次的令牌不变，码没用掉', async () => {
    const { server, dir, device } = await sharedHost();
    const first = await owner(dir, { command: 'pair_code', adoptDeviceId: device.id });
    const second = await owner(dir, { command: 'pair_code', adoptDeviceId: device.id });
    const adopted = await redeem(server, first.code);
    const tokenHash = (deviceRows(server) as any[])[0].tokenHash;
    const result = await redeem(server, second.code);
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('device_not_adoptable');
    expect((deviceRows(server) as any[])[0].tokenHash).toBe(tokenHash);
    expect((await server.api.get(`/api/devices/pairings/${second.id}`)).body.usedAt).toBeNull();
    await server.connectDispatcher({
      secret: adopted.body.token,
      hello: { dispatcher: { ...machine, id: device.id } },
    });
  });
});

describe('owner socket 的 server_status', () => {
  it('worktree scans go only to the running owner, with an explicit choice to apply', async () => {
    const { dir } = await owned();
    for (const apply of [false, true]) expect(await owner(dir, { command: 'worktree_scan', apply })).toEqual([]);
    expect(await refused(owner(dir, { command: 'worktree_scan' }))).toBe('invalid_message');
  });

  it('permission_check refuses offline and queries the local device online', async () => {
    const { server, dir } = await owned({});
    expect(await refused(owner(dir, { command: 'permission_check' }))).toBe('dispatcher_offline');
    await server.connectDispatcher();
    const result = await owner(dir, { command: 'permission_check' });
    expect(result.sessions).toEqual({ working: 0, waiting: 0 });
    expect(result.report.holder.name).toBe('Terminal');
  });
  it('版本、构建号、已应用的迁移条数、设备（在线、是否本机、版本、就绪）、监听器', async () => {
    const { server, dir } = await owned({ version: '0.16.0-local.202611131200', buildId: 'abc123' });
    const empty = await owner(dir, { command: 'server_status' });
    expect(empty).toEqual({
      sessions: { working: 0, waiting: 0 },
      update: { current: '0.16.0-local.202611131200', latest: null, waiting: null, checkedAt: null, error: null },
      otherDevices: [],
      version: '0.16.0-local.202611131200',
      build: 'abc123',
      migrations: MIGRATIONS,
      devices: [],
      listeners: {
        server: { host: '127.0.0.1', port: Number(new URL(server.url).port), listening: true, error: null },
        web: null,
        lan: null,
        devices: null,
      },
    });

    await server.connectDispatcher();
    await owner(dir, { command: 'permission_check' });
    const view = server.runtime.monitor.view;
    server.runtime.monitor.view = () =>
      ({
        unattributed: [],
        processes: [{ state: 'working' }, { state: 'idle' }, { state: 'idle' }].map((row) => ({ ...row, rssBytes: 1 })),
      }) as unknown as ReturnType<typeof view>;
    const status = await owner(dir, { command: 'server_status' });
    server.runtime.monitor.view = view;
    expect(status.sessions).toEqual({ working: 1, waiting: 2 });
    expect(status.devices).toEqual([
      {
        id: 'dsp_macmini',
        name: 'Mac mini',
        online: true,
        loopback: true,
        permissions: expect.any(Object),
        version: '0.1.0',
        readiness: { state: expect.any(String), reasons: expect.any(Array) },
      },
    ]);
  });

  it('checkout 里的 Server（没有 VIBENCH_VERSION）：version 是 null', async () => {
    const { dir } = await owned();
    expect((await owner(dir, { command: 'server_status' })).version).toBeNull();
  });

  it('多余的参数：invalid_message', async () => {
    const { dir } = await owned();
    expect(await refused(owner(dir, { command: 'server_status', verbose: true }))).toBe('invalid_message');
  });
});
