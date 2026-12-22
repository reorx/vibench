import { createConnection, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@vibench/test-kit';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { DISPATCHER_WS_PATH } from '@vibench/protocol';
import { loadConfig } from '../src/config.ts';
import { listenErrorCode } from '../src/http/device-entry.ts';
import { callManagement } from '../src/relay/rpc.ts';
import { FakeDispatcher } from './support/fake-dispatcher.ts';
import { SECRET, startTestServer, type TestServer } from './support/harness.ts';
import { stateDir } from './support/host.ts';
import { waitFor } from './support/wait.ts';

// The optional sub-device listener serves dispatcher traffic, downloads, /agent/v1 and /healthz.
// cli-clients.test.ts covers the CLI authorization flow and its limited /api routes here.

const versions = { 'X-Vibench-Api-Version': String(API_VERSION), 'X-Vibench-Tunnel-Version': String(TUNNEL_VERSION) };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function binary(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-device-entry-'));
  dirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, content, { mode: 0o755 });
  return path;
}

/** A request as written, without the URL normalisation fetch() does. */
function raw(port: number, request: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => socket.write(request));
    let text = '';
    socket.on('data', (chunk) => (text += chunk));
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
}

async function withEntry(
  overrides: Parameters<typeof startTestServer>[0] = {},
): Promise<{ server: TestServer; entry: string; port: number }> {
  const server = await startTestServer({
    deviceBind: '127.0.0.1',
    devicePort: 0,
    publicUrl: 'http://mini.tailnet.test:4631',
    dispatcherBinary: binary('vibench-dispatcher', 'dispatcher bytes'),
    cliBinary: binary('vibench', 'cli bytes'),
    ...overrides,
  });
  const address = server.runtime.deviceServer?.address() as AddressInfo;
  return { server, entry: `http://127.0.0.1:${address.port}`, port: address.port };
}

describe('配置', () => {
  it.each(['100.64.0.7', '192.168.1.20', '127.0.0.1', '0.0.0.0', '::', 'fd7a:115c:a1e0::1'])(
    'VIBENCH_DEVICE_BIND=%s：在这个地址上开，端口默认 4631',
    (bind) => {
      const config = loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_DEVICE_BIND: bind });
      expect(config.deviceBind).toBe(bind);
      expect(config.devicePort).toBe(4631);
    },
  );

  it.each(['localhost', 'mini.local', '100.64.0', 'http://100.64.0.7'])(
    'VIBENCH_DEVICE_BIND=%s 不是 IP 地址：启动失败',
    (bind) => {
      expect(() => loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_DEVICE_BIND: bind })).toThrow(
        /VIBENCH_DEVICE_BIND/,
      );
    },
  );

  it('VIBENCH_DEVICE_PORT 可改；不设 VIBENCH_DEVICE_BIND 就不开', () => {
    expect(
      loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_DEVICE_BIND: '100.64.0.7', VIBENCH_DEVICE_PORT: '4651' })
        .devicePort,
    ).toBe(4651);
    expect(loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET }).deviceBind).toBeUndefined();
  });
});

describe('子设备入口', () => {
  it('没配置就不监听', async () => {
    const server = await startTestServer();
    expect(server.runtime.deviceServer).toBeUndefined();
  });

  it('白名单内的都通：/healthz、两个下载、安装脚本、配对、/agent/v1（要凭据）', async () => {
    const { entry } = await withEntry();
    expect((await fetch(`${entry}/healthz`)).status).toBe(200);
    const platform = process.arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';
    const dispatcher = await fetch(`${entry}/dispatcher/download/${platform}`);
    expect(dispatcher.status).toBe(200);
    expect(await dispatcher.text()).toBe('dispatcher bytes');
    const cli = await fetch(`${entry}/cli/download/${platform}`);
    expect(cli.status).toBe(200);
    expect(await cli.text()).toBe('cli bytes');
    const script = await fetch(`${entry}/dispatcher/install.sh`);
    expect(script.status).toBe(200);
    expect(await script.text()).toContain("server='http://mini.tailnet.test:4631'");
    const pair = await fetch(`${entry}/dispatcher/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'NOPE-NOPE', name: 'sub', version: '0.16.0', os: 'darwin', arch: 'arm64' }),
    });
    expect(pair.status).toBe(400);
    expect(((await pair.json()) as any).error.code).toBe('invalid_pairing_code');
    const agent = await fetch(`${entry}/agent/v1/issue`);
    expect(agent.status).toBe(401);
    expect(((await agent.json()) as any).error.code).toBe('invalid_agent_credential');
  });

  it('子设备从这里配对、连上来：兑换和 WebSocket 都经这个入口', async () => {
    const { server, entry, port } = await withEntry();
    const { code } = (await server.api.post('/api/devices/pairings', { name: 'Orbit' })).body;
    // From another Mac: the forward it came through says so.
    const pair = await fetch(`${entry}/dispatcher/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Forwarded-For': '100.64.0.9' },
      body: JSON.stringify({ code, name: 'orbit', version: '0.16.0', os: 'darwin', arch: 'arm64' }),
    });
    expect(pair.status).toBe(200);
    const paired = (await pair.json()) as any;
    expect(paired.serverUrl).toBe('http://mini.tailnet.test:4631');
    const dispatcher = await FakeDispatcher.connect({
      url: `ws://127.0.0.1:${port}`,
      secret: paired.token,
      hello: { dispatcher: { id: paired.deviceId, name: 'Orbit', version: '0.16.0', os: 'darwin', arch: 'arm64' } },
    });
    expect((await server.api.get('/api/devices')).body.devices).toMatchObject([{ id: paired.deviceId, online: true }]);
    await dispatcher.close();
  });

  it.each([
    '/api/version',
    '/api/auth/me',
    '/api/devices',
    '/',
    '/index.html',
    '/dispatcherx',
    '/agent/v2/issue',
    '/agent',
    '/clix/download/darwin-arm64',
    '/healthzz',
  ])('白名单外的 %s：404，什么都不给', async (path) => {
    const { entry } = await withEntry();
    const response = await fetch(`${entry}${path}`, { headers: versions });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });

  it('Coordinator MCP 在子设备入口上是 404', async () => {
    const { server, entry } = await withEntry();
    const token = server.runtime.agentSessions.sessions.credentialOf('as_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A');
    const response = await fetch(entry + '/mcp/crd_test/router', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });

  it('密码登录不在这里：POST /api/auth/login 404', async () => {
    const { entry } = await withEntry();
    const login = await fetch(`${entry}/api/auth/login`, {
      method: 'POST',
      headers: { ...versions, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'x' }),
    });
    expect(login.status).toBe(404);
  });

  it.each([
    '/dispatcher/../api/auth/me',
    '/agent/v1/../../api/version',
    '/healthz/%2e%2e/api/version',
    '/cli/download/.%2E/.%2e/api/devices',
  ])('经点号路径绕到白名单外（%s，Server 会把它规范成 /api/…）：仍是 404', async (path) => {
    const { port } = await withEntry();
    const answer = await raw(port, `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nX-Vibench-Api-Version: ${API_VERSION}\r\nX-Vibench-Tunnel-Version: ${TUNNEL_VERSION}\r\n\r\n`);
    expect(answer.split('\r\n')[0]).toBe('HTTP/1.1 404 Not Found');
    expect(answer).not.toContain('apiVersion');
  });

  it('别的路径的升级请求：404，连接关掉', async () => {
    const { port } = await withEntry();
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port }, () =>
        socket.write(
          'GET /api/stream HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
            'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
        ),
      );
      let text = '';
      socket.on('data', (chunk) => (text += chunk));
      socket.on('end', () => resolve(text));
      socket.on('error', reject);
    });
    expect(answer.startsWith('HTTP/1.1 404')).toBe(true);
  });

  it(`${DISPATCHER_WS_PATH} 经这个入口也要凭据：不对照样 4401`, async () => {
    const { port } = await withEntry();
    const wrong = await FakeDispatcher.open({ url: `ws://127.0.0.1:${port}`, secret: 'wrong' });
    wrong.sendHello();
    expect((await wrong.waitForClose()).code).toBe(4401);
  });

  it('Server 关闭时它也关闭，端口释放', async () => {
    const { server, port } = await withEntry();
    await server.close();
    await expect(fetch(`http://127.0.0.1:${port}/healthz`)).rejects.toThrow();
  });

  it('owner socket 的 server_status 报它的地址', async () => {
    const dir = stateDir();
    const { port } = await withEntry({ relayStateDir: dir });
    const status = (await callManagement(dir, { command: 'server_status' })) as any;
    expect(status.listeners.devices).toEqual({ host: '127.0.0.1', port, listening: true, error: null });
  });
});

describe('入口开不起来（开机时 tailnet 地址还没有、端口被占）', () => {
  /** A port on 127.0.0.1 that something else holds. */
  async function heldPort(): Promise<{ port: number; release(): Promise<void> }> {
    const blocker = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    return {
      port: (blocker.address() as AddressInfo).port,
      release: () => new Promise<void>((resolve) => blocker.close(() => resolve())),
    };
  }

  it('Server 照常启动，本机的接口都能用；server_status 报没在监听和原因', async () => {
    const dir = stateDir();
    const held = await heldPort();
    const server = await startTestServer({ relayStateDir: dir, deviceBind: '127.0.0.1', devicePort: held.port });
    expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
    expect((await server.api.get('/api/auth/me')).status).toBe(200);
    const status = (await callManagement(dir, { command: 'server_status' })) as any;
    expect(status.listeners.devices).toEqual({ host: '127.0.0.1', port: held.port, listening: false, error: 'EADDRINUSE' });
    await held.release();
  });

  it('不是本机的地址（EADDRNOTAVAIL）也一样', async () => {
    const dir = stateDir();
    await startTestServer({ relayStateDir: dir, deviceBind: '192.0.2.1', devicePort: 0 });
    const status = (await callManagement(dir, { command: 'server_status' })) as any;
    expect(status.listeners.devices).toMatchObject({ host: '192.0.2.1', listening: false, error: 'EADDRNOTAVAIL' });
  });

  // Bun reports every failed listen as EADDRINUSE, errno 0 (server-on-bun M14); the test above runs under it.
  describe('listen 失败的错误码', () => {
    const inUse = Object.assign(new Error('Failed to start server. Is port 0 in use?'), { code: 'EADDRINUSE' });
    const interfaces = {
      lo0: [{ address: '127.0.0.1' }, { address: '::1' }],
      utun4: [{ address: '100.64.0.7' }, { address: 'fd7a:115c:a1e0::7' }],
    } as never;

    it('地址不在本机的网卡上：EADDRNOTAVAIL', () => {
      expect(listenErrorCode(inUse, '100.64.0.8', interfaces)).toBe('EADDRNOTAVAIL');
      expect(listenErrorCode(inUse, 'fd7a:115c:a1e0::8', interfaces)).toBe('EADDRNOTAVAIL');
    });

    it('本机的地址、通配地址、主机名：照记 EADDRINUSE', () => {
      for (const bind of ['100.64.0.7', 'fd7a:115c:a1e0::7', '127.0.0.1', '0.0.0.0', '::', 'localhost'])
        expect(listenErrorCode(inUse, bind, interfaces), bind).toBe('EADDRINUSE');
    });

    it('别的错误码照记；没有错误码记错误本身', () => {
      const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' });
      expect(listenErrorCode(denied, '100.64.0.8', interfaces)).toBe('EACCES');
      expect(listenErrorCode(new Error('odd'), '100.64.0.8', interfaces)).toBe('Error: odd');
    });
  });

  it('隔一会儿再试：地址空出来以后就开起来了', async () => {
    const held = await heldPort();
    const server = await startTestServer({ deviceBind: '127.0.0.1', devicePort: held.port }, undefined, { deviceEntryRetryMs: 20 });
    await expect(fetch(`http://127.0.0.1:${held.port}/healthz`)).rejects.toThrow();
    await held.release();
    await waitFor(async () => (await fetch(`http://127.0.0.1:${held.port}/healthz`).catch(() => undefined))?.status === 200);
    await server.close();
    await expect(fetch(`http://127.0.0.1:${held.port}/healthz`)).rejects.toThrow();
  });
});
