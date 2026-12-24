// A Server started by an upgrade that is not confirmed yet: its doors stay shut until the marker is gone
// (kb/plans/2026-12-23-in-app-update/transaction.md T5, T6). startup-order.test.ts has the start without a marker.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from '@vibench/test-kit';
import { API_VERSION, API_VERSION_HEADER, TUNNEL_VERSION } from '@vibench/connection/version';
import type { Hello } from '@vibench/protocol';
import { PROTOCOL_VERSION } from '@vibench/protocol';
import { type Config, loadConfig } from '../src/config.ts';
import { Connector } from '../src/relay/connector.ts';
import { callManagement } from '../src/relay/rpc.ts';
import { FakeDispatcher } from './support/fake-dispatcher.ts';
import { loadFixture } from './support/fixtures.ts';
import { PASSWORD, SECRET, startTestServer, USERNAME, type TestServer } from './support/harness.ts';
import { HOST_ID, joinedHost } from './support/host.ts';
import { waitFor } from './support/wait.ts';

const LOCAL = loadFixture<Hello>('hello').dispatcher;
const OTHER = { ...LOCAL, id: 'dsp_other' };
const versions = { [API_VERSION_HEADER]: String(API_VERSION), 'X-Vibench-Tunnel-Version': String(TUNNEL_VERSION) };

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-held-'));
  dirs.push(dir);
  return dir;
}

interface Held {
  server: TestServer;
  relayDir: string;
  /** Starts of the connection to the relay. */
  relayStarts: () => number;
  /** As the upgrade does once the new version is confirmed. */
  confirm(): void;
}

async function heldServer(overrides: Partial<Config> = {}): Promise<Held> {
  const dir = folder();
  const marker = join(dir, 'upgrade.json');
  writeFileSync(marker, '{}');
  const dist = join(dir, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Vibench</title>');
  const relayDir = joinedHost();
  writeFileSync(
    join(relayDir, 'direct.json'),
    JSON.stringify({
      schema: 1,
      url: `wss://mini.tail.ts.net/vibench/${HOST_ID.slice(3, 11)}`,
      enabledAt: '2026-12-01T00:00:00.000Z',
    }),
    { mode: 0o600 },
  );
  const start = vi.spyOn(Connector.prototype, 'start').mockImplementation(() => {});
  const server = await startTestServer(
    {
      heldBy: marker,
      localDispatcherId: LOCAL.id,
      relayStateDir: relayDir,
      webOrigin: 'https://app.vibench.dev',
      directPort: 0,
      webDist: dist,
      webPort: 0,
      deviceBind: '127.0.0.1',
      devicePort: 0,
      ...overrides,
    },
    undefined,
    { heldPollMs: 5, agentSessions: { tickMs: 5 } },
  );
  return {
    server,
    relayDir,
    relayStarts: () => start.mock.calls.length,
    confirm: () => rmSync(marker),
  };
}

const direct = async (dir: string) =>
  ((await callManagement(dir, { command: 'direct_status' })) as { listening: boolean }).listening;

/** Opens a dispatcher's connection and says hello, without waiting for a welcome. */
async function hello(server: TestServer, overrides: Partial<Hello>): Promise<FakeDispatcher> {
  const dispatcher = await FakeDispatcher.open({ url: server.wsUrl, secret: SECRET });
  dispatcher.sendHello(overrides);
  return dispatcher;
}

describe('升级还没确认：不开门', () => {
  it('局域网、子设备、直连、中转都不开；网页入口、主端口、owner socket 照常；确认后依次打开', async () => {
    const { server, relayDir, relayStarts, confirm } = await heldServer({ webBind: '192.0.2.1' });
    const { runtime } = server;
    const lanListen = vi.spyOn(runtime.lanServer!, 'listen');
    expect(runtime.server.listening).toBe(true);
    expect(runtime.webServer!.listening).toBe(true);
    expect(runtime.deviceServer!.listening).toBe(false);
    expect(await direct(relayDir)).toBe(false);
    expect(relayStarts()).toBe(0);
    expect(await callManagement(relayDir, { command: 'server_status' })).toMatchObject({
      listeners: { devices: { listening: false } },
    });

    confirm();
    await waitFor(() => runtime.deviceServer!.listening, 'the entrance for the other Macs');
    expect(await direct(relayDir)).toBe(true);
    expect(relayStarts()).toBe(1);
    expect(lanListen).toHaveBeenCalledTimes(1);
  });

  it('接口都答 503 updating，不带版本；/healthz 照常', async () => {
    const { server } = await heldServer();
    expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
    for (const [method, path] of [
      ['GET', '/api/version'],
      ['POST', '/api/auth/login'],
      ['GET', '/api/projects'],
      ['GET', '/api/stream'],
      ['POST', '/api/projects'],
      ['GET', '/agent/v1/projects'],
      ['POST', '/dispatcher/pair'],
      ['GET', '/dispatcher/download/darwin-arm64'],
      ['GET', '/dispatcher/install.sh'],
      ['GET', '/cli/download/darwin-arm64'],
      ['POST', '/mcp/co_x/router'],
      ['POST', '/mcp/co_x/worker?name=a'],
    ] as const) {
      const response = await fetch(server.url + path, { method, headers: versions });
      expect({ path, status: response.status, body: await response.json() }).toEqual({
        path,
        status: 503,
        body: { error: { code: 'updating', message: 'Vibench 正在更新，稍后再试' } },
      });
      // A page of the old version would take the new one's number for a reason to reload; without it, it waits.
      expect(response.headers.get(API_VERSION_HEADER)).toBeNull();
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('/api/auth/me：不带登录照常 401（新旧命令行的健康检查），带着登录 cookie 是 503，不管有没有效', async () => {
    const { server, confirm } = await heldServer();
    const { token } = await server.runtime.auth.login(USERNAME, PASSWORD, true);
    const web = `http://127.0.0.1:${(server.runtime.webServer!.address() as AddressInfo).port}`;
    const me = (base: string, headers: Record<string, string>) => fetch(`${base}/api/auth/me`, { headers });
    for (const base of [server.url, web]) {
      expect((await me(base, {})).status).toBe(401);
      expect((await me(base, versions)).status).toBe(401);
      for (const cookie of [`vibench_session=${token}`, 'vibench_session=bogus'])
        expect((await me(base, { ...versions, cookie })).status).toBe(503);
      expect((await me(base, { ...versions, authorization: 'Bearer x' })).status).toBe(503);
    }
    expect(await (await fetch(web)).text()).toContain('<title>Vibench</title>');

    confirm();
    await waitFor(
      async () => (await me(web, { ...versions, cookie: `vibench_session=${token}` })).status === 200,
      'the same login after the opening',
    );
  });

  it('只收本机的 Dispatcher；别的设备在比较协议版本之前用 1013 断开，不会去换程序', async () => {
    const { server, confirm } = await heldServer();
    const local = await server.connectDispatcher();
    expect(local.welcome).toMatchObject({ kind: 'welcome' });

    for (const protocolVersion of [PROTOCOL_VERSION, PROTOCOL_VERSION - 1]) {
      const other = await hello(server, { dispatcher: OTHER, protocolVersion } as Partial<Hello>);
      expect(await waitFor(() => other.closed, 'the other device to be closed')).toMatchObject({ code: 1013 });
      expect(other.welcome).toBeUndefined();
    }
    expect(server.runtime.gateway.isOnline(OTHER.id)).toBe(false);
    expect(server.runtime.gateway.isOnline(LOCAL.id)).toBe(true);

    confirm();
    await waitFor(() => server.runtime.deviceServer!.listening, 'the opening');
    const other = await server.connectDispatcher({ hello: { dispatcher: OTHER } });
    expect(other.welcome).toMatchObject({ kind: 'welcome' });
    expect(local.closed).toBeUndefined();
  });

  it('本机的 Dispatcher 从 owner socket 连上也收', async () => {
    const { server } = await heldServer({ claudeApiLoopback: true });
    expect((await server.connectDispatcher()).welcome).toMatchObject({ kind: 'welcome' });
  });

  it('不知道本机是哪个 Dispatcher：一个都不收', async () => {
    const { server } = await heldServer({ localDispatcherId: undefined });
    const local = await hello(server, {});
    expect(await waitFor(() => local.closed, 'the connection to be closed')).toMatchObject({ code: 1013 });
  });

  it('不开始新的工作，也不清理文件：退回后库是旧的，文件回不来', async () => {
    const { server, confirm } = await heldServer({ artifactRetentionDays: 60 });
    const { runtime } = server;
    const sessions = vi.spyOn(runtime.agentSessions.sessions, 'tick');
    const coordinators = vi.spyOn(runtime.coordinator.coordinators, 'tick');
    const storage = vi.spyOn(runtime.storage, 'start');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([sessions, coordinators, storage].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
    confirm();
    await waitFor(() => sessions.mock.calls.length > 0 && coordinators.mock.calls.length > 0, 'the ticks');
    expect(storage).toHaveBeenCalledTimes(1);
  });

  it('这时从命令行接通中转或直连：记下来，不开门', async () => {
    const { server, relayDir, relayStarts, confirm } = await heldServer();
    await callManagement(relayDir, { command: 'off' });
    await callManagement(relayDir, { command: 'on' });
    expect(relayStarts()).toBe(0);
    const url = `wss://other.tail.ts.net/vibench/${HOST_ID.slice(3, 11)}`;
    await expect(callManagement(relayDir, { command: 'direct_set', url })).rejects.toThrow('direct_unavailable');
    expect(await direct(relayDir)).toBe(false);
    expect(existsSync(join(relayDir, 'direct.json'))).toBe(true);
    confirm();
    await waitFor(() => server.runtime.deviceServer!.listening, 'the opening');
    expect(relayStarts()).toBe(1);
  });

  it('没开门就停：停得下来，之后也不再开', async () => {
    const { server, relayStarts, confirm } = await heldServer();
    await server.close();
    confirm();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.runtime.deviceServer!.listening).toBe(false);
    expect(relayStarts()).toBe(0);
  });

  it('启动时标记已经没了：和平时一样直接开', async () => {
    const { server, relayStarts } = await heldServer({ heldBy: join(folder(), 'upgrade.json') });
    expect(server.runtime.deviceServer!.listening).toBe(true);
    await waitFor(() => relayStarts() === 1, 'the connection to the relay');
    expect((await server.api.get('/api/projects')).status).toBe(200);
  });
});

it('配置：两个变量由启动器给，标记要绝对路径', () => {
  const base = { VIBENCH_DISPATCHER_SECRET: SECRET };
  expect(loadConfig(base)).toMatchObject({ heldBy: undefined, localDispatcherId: undefined });
  expect(
    loadConfig({ ...base, VIBENCH_HELD_BY: '/h/run/upgrade.json', VIBENCH_LOCAL_DISPATCHER_ID: 'dsp_x' }),
  ).toMatchObject({ heldBy: '/h/run/upgrade.json', localDispatcherId: 'dsp_x' });
  expect(() => loadConfig({ ...base, VIBENCH_HELD_BY: 'run/upgrade.json' })).toThrow(/VIBENCH_HELD_BY/);
});
