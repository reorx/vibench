import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { callManagement } from '../src/relay/rpc.ts';
import type { ServerStatus } from '../src/auth/owner-commands.ts';
import { stateDir } from './support/host.ts';
import { expect, it, vi } from '@vibench/test-kit';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import fc from 'fast-check';
import { webAddresses } from '../src/http/web-entry.ts';
import { loadConfig } from '../src/config.ts';
import { validateTunnelPath } from '../src/relay/ingress.ts';
import {
  SECRET,
  removeAfter,
  createIssue,
  createProject,
  startTestServer,
  type TestServer,
  USERNAME,
  PASSWORD,
} from './support/harness.ts';
import { waitFor } from './support/wait.ts';

function makeDist(): string {
  const dist = mkdtempSync(join(tmpdir(), 'vibench-web-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Vibench</title>');
  writeFileSync(join(dist, 'sw.js'), 'self.skipWaiting();');
  writeFileSync(join(dist, 'manifest.webmanifest'), '{"name":"Vibench"}');
  writeFileSync(join(dist, 'assets', 'x.js'), 'console.log(1);');
  return removeAfter(dist);
}

async function webServer(): Promise<{ server: TestServer; web: string; webPort: number }> {
  const server = await startTestServer({ webDist: makeDist(), webPort: 0 });
  const address = server.runtime.webServer?.address() as AddressInfo;
  return { server, web: `http://127.0.0.1:${address.port}`, webPort: address.port };
}

const versions = { 'X-Vibench-Api-Version': String(API_VERSION), 'X-Vibench-Tunnel-Version': String(TUNNEL_VERSION) };

it('安装版 Web 在页面和 API 分流之前拒绝不支持的 Host', async () => {
  const { web, webPort } = await webServer();
  const headers = { host: 'bad.localhost', 'x-forwarded-host': new URL(web).host };
  for (const path of [
    '/',
    '/welcome',
    '/assets/x.js',
    '/api/version',
    '/api/auth/me',
    '/api/auth/login',
    '/api/stream',
    '/api/issues/i/files/f',
    '/api/relay/status',
    '/api/relay/join',
    '/api/passkey-links',
  ]) {
    for (const method of ['GET', 'HEAD', 'POST']) {
      const response = await fetch(web + path + '?code=PRIVATE', { method, headers });
      expect(response.status, path).toBe(403);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      expect(response.headers.get('referrer-policy')).toBe('same-origin');
      const api = path.startsWith('/api/');
      if (api) for (const [key, value] of Object.entries(versions)) expect(response.headers.get(key)).toBe(value);
      const body = await response.text();
      expect(body).not.toMatch(/PRIVATE|bad\.localhost|<script/);
      if (method === 'HEAD') expect(body).toBe('');
      else if (api) expect(JSON.parse(body).error.code).toBe('web_host_forbidden');
      else {
        expect(body).toContain('~/.vibench/bin/vibench config set server.web_bind');
        for (const name of ['localhost', '127.0.0.1']) expect(body).toContain(`http://${name}:${webPort}`);
      }
    }
  }
});

it('浏览器入口：/api/auth/me 未登录是 401，登录接口能到达 Server，登录后能用', async () => {
  const { web } = await webServer();
  expect((await fetch(`${web}/api/auth/me`, { headers: versions })).status).toBe(401);
  const wrong = await fetch(`${web}/api/auth/login`, {
    method: 'POST',
    headers: { ...versions, 'content-type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: 'wrong' }),
  });
  expect(wrong.status).toBe(401);
  const login = await fetch(`${web}/api/auth/login`, {
    method: 'POST',
    headers: { ...versions, 'content-type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
  expect((await fetch(`${web}/api/auth/me`, { headers: { ...versions, cookie } })).status).toBe(200);
});

it('浏览器入口：推送流每一条事件在流结束前就收到', async () => {
  const { server, web } = await webServer();
  const abort = new AbortController();
  const response = await fetch(`${web}/api/stream?apiVersion=${API_VERSION}&tunnelVersion=${TUNNEL_VERSION}`, {
    headers: { ...server.api.headers(), accept: 'text/event-stream' },
    signal: abort.signal,
  });
  expect(response.status).toBe(200);
  let text = '';
  const reading = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>)
      text += decoder.decode(chunk, { stream: true });
  })().catch(() => undefined);
  await waitFor(() => text.includes('"ready"'), 'ready event');
  const before = text.length;
  await server.connectDispatcher();
  const project = await createProject(server);
  await createIssue(server, project.id);
  await waitFor(() => text.length > before, 'a later event on the open stream');
  abort.abort();
  await reading;
});

it('页面和 sw.js no-cache 带 ETag，带 If-None-Match 得 304；/ 之外的页面路径回落 index.html', async () => {
  const { web } = await webServer();
  for (const path of ['/', '/some/page', '/sw.js']) {
    const first = await fetch(web + path);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-cache');
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    const second = await fetch(web + path, { headers: { 'if-none-match': etag! } });
    expect(second.status).toBe(304);
  }
  expect(await (await fetch(`${web}/some/page`)).text()).toContain('<title>Vibench</title>');
  expect((await fetch(`${web}/manifest.webmanifest`)).headers.get('content-type')).toContain(
    'application/manifest+json',
  );
});

it('/assets/ 下的文件 immutable；缺失的 404、不回落、不带缓存头', async () => {
  const { web } = await webServer();
  const found = await fetch(`${web}/assets/x.js`);
  expect(found.status).toBe(200);
  expect(found.headers.get('cache-control')).toContain('immutable');
  expect(found.headers.get('cache-control')).toContain('max-age=31536000');
  const missing = await fetch(`${web}/assets/gone.js`);
  expect(missing.status).toBe(404);
  expect(missing.headers.get('cache-control')).toBeNull();
  expect(await missing.text()).not.toContain('<title>');
  expect((await fetch(`${web}/other.js`)).status).toBe(404);
});

it('申请返回正在监听的本机浏览器入口，批准页直接打开可加载 Web', async () => {
  const { server, web } = await webServer();
  const request = await server.anonymous().post('/api/cli/authorizations', { name: 'local' });
  expect(request.body.localUrl).toBe(web + '/account/cli/authorize?code=' + request.body.userCode);
  expect(await (await fetch(request.body.localUrl)).text()).toContain('<title>Vibench</title>');
});

it('内部接口在浏览器入口上是 404', async () => {
  const { web } = await webServer();
  for (const path of [
    '/dispatcher/x',
    '/agent/v1/issues',
    '/cli/download',
    '/healthz',
    '/cli/x',
    '/cli/authorize',
    '/mcp/crd_test/router',
  ])
    expect((await fetch(web + path)).status, path).toBe(404);
});

/** A request written by hand: fetch would normalise the dot segments before sending. */
function raw(port: number, path: string, method = 'GET', host = `127.0.0.1:${port}`): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () =>
      socket.write(
        `${method} ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\nContent-Type: application/json\r\n` +
          `Content-Length: 2\r\nX-Vibench-Api-Version: ${API_VERSION}\r\nX-Vibench-Tunnel-Version: ${TUNNEL_VERSION}\r\n\r\n{}`,
      ),
    );
    let text = '';
    socket.on('data', (chunk) => (text += chunk));
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
}

it.each([
  ['GET', '/api/../healthz'],
  ['GET', '/api/%2e%2e/cli/download/darwin-arm64'],
  ['GET', '/api/v1/../../dispatcher/download/darwin-arm64'],
  ['POST', '/api/.%2E/dispatcher/pair'],
  ['GET', '/api/../agent/v1/issue'],
  ['GET', '//x/api/../../../healthz'],
  ['GET', 'http://127.0.0.1:PORT/api/../healthz'],
])('经点号路径从 /api/ 绕到内部接口（%s %s，Server 会把它规范成内部路径）：仍是 404', async (method, path) => {
  const { webPort } = await webServer();
  const answer = await raw(webPort, path.replace('PORT', String(webPort)), method);
  expect(answer.split('\r\n')[0]).toBe('HTTP/1.1 404 Not Found');
  expect(answer).not.toMatch(/"ok":true|"error"/);
});

it('入口拒绝缺端口、重复 Host 和冲突的绝对请求目标', async () => {
  const { webPort } = await webServer();
  for (const host of ['127.0.0.1', `localhost:${webPort}\r\nHost: bad`, `other.localhost`])
    expect(await raw(webPort, '/', 'GET', host)).toMatch(/^HTTP\/1.1 (400|403)/);
  expect(await raw(webPort, `http://localhost:${webPort}/api/version`)).toMatch(/^HTTP\/1.1 403/);
});

it('按监听器放行实际端口的本机地址、局域网 IP 和显式配置的别名，标准化默认端口和 ASCII 大小写', () => {
  const ports = fc.oneof(fc.constantFrom(80, 443, 4638), fc.integer({ min: 1, max: 65535 }));
  fc.assert(
    fc.property(ports, ports, fc.boolean(), fc.boolean(), (port, attempted, alias, lan) => {
      const bind = '192.168.1.20';
      const { match, local } = webAddresses(port, alias ? 'desk' : undefined, lan ? bind : undefined);
      if (!lan) expect(match(bind + ':' + port)).toBeUndefined();
      const suffix = port === 80 ? '' : ':' + port;
      expect(local).toBe('http://127.0.0.1' + suffix);
      for (const name of ['localhost', '127.0.0.1', ...(lan ? [bind] : [])]) {
        const origin = 'http://' + name + suffix;
        expect(match(name.toUpperCase() + ':' + port)).toBe(origin);
        expect(match(name + ':' + port, origin + '/api/version')).toBe(origin);
        expect(match(name + ':' + port, 'https://' + name + suffix + '/')).toBeUndefined();
        expect(match(name)).toBe(port === 80 ? origin : undefined);
        expect(match(name + ':' + attempted)).toBe(attempted === port ? origin : undefined);
      }
      const aliasOrigin = alias ? 'https://desk.localhost' : undefined;
      for (const name of ['desk.localhost', 'DESK.localhost:443']) expect(match(name)).toBe(aliasOrigin);
      expect(match('desk.localhost:' + attempted)).toBe(attempted === 443 ? aliasOrigin : undefined);
      for (const name of [
        'localhost.',
        'x.localhost',
        '127.0.0.2',
        'localhost@localhost',
        'localhost/path',
        '192.168.0.1',
      ])
        expect(match(name + ':' + port)).toBeUndefined();
    }),
    { seed: 20261221 },
  );
});

it('规范化之后仍是 /api/ 的照常到 Server', async () => {
  const { webPort } = await webServer();
  for (const path of ['/api/./auth/me', '/assets/../api/auth/me'])
    expect((await raw(webPort, path)).split('\r\n')[0], path).toBe('HTTP/1.1 401 Unauthorized');
});

it('设了 dist 时 4630 上 GET / 仍是 404；隧道仍拒绝静态路径', async () => {
  const { server } = await webServer();
  expect((await fetch(`${server.url}/`)).status).toBe(404);
  expect((await fetch(`${server.url}/index.html`)).status).toBe(404);
  for (const path of ['/index.html', '/', '/assets/x.js', '/sw.js']) expect(() => validateTunnelPath(path)).toThrow();
});

it('三个安全头都在，API 已有的 X-Frame-Options 不被覆盖', async () => {
  const { server, web } = await webServer();
  for (const path of ['/', '/assets/x.js', '/assets/gone.js', '/healthz', '/api/auth/me']) {
    const response = await fetch(web + path, { headers: versions });
    expect(response.headers.get('x-content-type-options'), path).toBe('nosniff');
    expect(response.headers.get('referrer-policy'), path).toBe('same-origin');
    expect(response.headers.get('x-frame-options'), path).toBeTruthy();
  }
  void server;
});

it('访问日志一行文本，不含 Cookie 和 Authorization', async () => {
  const lines: string[] = [];
  const server = await startTestServer({ webDist: makeDist(), webPort: 0 }, undefined, {
    webLog: (line) => lines.push(line),
  });
  const { port } = server.runtime.webServer!.address() as AddressInfo;
  await fetch(`http://127.0.0.1:${port}/some/page`, {
    headers: { cookie: 'vibench_session=SECRET-VALUE', authorization: 'Bearer TOP' },
  });
  await waitFor(() => lines.length > 0, 'an access log line');
  expect(lines[0]).toMatch(/^GET \/some\/page 200 \d+ms$/);
  expect(lines.join('\n')).not.toMatch(/SECRET-VALUE|TOP/);
});

it('浏览器入口只监听 127.0.0.1', async () => {
  const { server } = await webServer();
  expect((server.runtime.webServer!.address() as AddressInfo).address).toBe('127.0.0.1');
});

it('两项配置：都不设时不开第二个端口，只设一项时报错', async () => {
  expect(loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET }).webDist).toBeUndefined();
  expect(() => loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_WEB_PORT: '4638' })).toThrow();
  expect(() => loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_WEB_DIST: makeDist() })).toThrow();
  const both = loadConfig({
    VIBENCH_DISPATCHER_SECRET: SECRET,
    VIBENCH_WEB_DIST: makeDist(),
    VIBENCH_WEB_PORT: '4638',
  });
  expect(both.webPort).toBe(4638);
  const plain = await startTestServer();
  expect(plain.runtime.webServer).toBeUndefined();
});

it('局域网只在开了网页入口时生效，环境变量也拒绝通配、回环、公网和 IPv6', () => {
  const base = { VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_WEB_BIND: '10.0.0.1' };
  expect(loadConfig(base).webBind).toBeUndefined();
  const web = { ...base, VIBENCH_WEB_PORT: '4638', VIBENCH_WEB_DIST: makeDist() };
  for (const ip of ['10.0.0.1', '172.16.1.2', '172.31.1.2', '192.168.0.5', '169.254.0.1', '100.127.0.2'])
    expect(loadConfig({ ...web, VIBENCH_WEB_BIND: ip }).webBind).toBe(ip);
  for (const ip of [
    '0.0.0.0',
    '::',
    '127.0.0.1',
    '8.8.8.8',
    'fd7a:115c:a1e0::1',
    '172.32.0.1',
    '100.63.0.1',
    '10.0.0.256',
  ])
    expect(() => loadConfig({ ...web, VIBENCH_WEB_BIND: ip })).toThrow(/VIBENCH_WEB_BIND/);
});

const absent = '192.0.2.1';
it('局域网地址不在本机时，本机网页可用，状态给出原因，10 秒后重试', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const dir = stateDir();
    const server = await startTestServer({ webDist: makeDist(), webPort: 0, webBind: absent, relayStateDir: dir });
    const { port } = server.runtime.webServer!.address() as AddressInfo;
    expect((await fetch('http://127.0.0.1:' + port)).status).toBe(200);
    const status = (await callManagement(dir, { command: 'server_status' })) as ServerStatus;
    expect(status.listeners.lan).toEqual({ host: absent, port, listening: false, error: 'EADDRNOTAVAIL' });
    const listener = server.runtime.lanServer!;
    const listen = vi.spyOn(listener, 'listen');
    const retry = once(listener, 'error');
    vi.advanceTimersByTime(9999);
    expect(listen).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await retry;
    expect(listen).toHaveBeenCalledWith(port, absent);
    listen.mockRestore();
    await server.close();
  } finally {
    vi.useRealTimers();
  }
});

// Exercise the LAN handler on a spare loopback port without exposing a test account on the network.
it.each([true, false])('局域网地址单独放行、同源校验、日志和登录 cookie，secure_cookie=%s', async (cookieSecure) => {
  const lines: string[] = [];
  const server = await startTestServer(
    {
      webDist: makeDist(),
      webPort: 0,
      webBind: absent,
      portlessName: 'desk',
      cookieSecure,
    },
    undefined,
    { webLog: (line) => lines.push(line) },
  );
  const { port } = server.runtime.webServer!.address() as AddressInfo;
  const host = absent + ':' + port;
  expect((await fetch('http://127.0.0.1:' + port, { headers: { host } })).status).toBe(403);
  const listener = server.runtime.lanServer!;
  listener.prependListener('request', (req) => {
    Object.defineProperty(req.socket, 'remoteAddress', { configurable: true, value: '192.168.1.40' });
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const url = 'http://127.0.0.1:' + (listener.address() as AddressInfo).port;
  expect((await fetch(url + '/api/auth/me', { headers: { host, 'x-forwarded-for': '127.0.0.1' } })).status).toBe(428);
  for (const path of ['/dispatcher/x', '/agent/v1/issues', '/cli/download', '/healthz', '/mcp/test/router'])
    expect((await fetch(url + path, { headers: { host } })).status).toBe(404);
  for (const other of ['10.0.0.1:' + port, 'example.org', absent + ':1']) {
    const denied = await fetch(url, { headers: { host: other } });
    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain(absent);
  }
  for (const name of ['localhost:' + port, '127.0.0.1:' + port, 'desk.localhost', host]) {
    const response = await fetch(url + '/api/auth/login?key=PRIVATE', {
      method: 'POST',
      headers: { ...versions, host: name, 'content-type': 'application/json' },
      body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie()[0]!;
    expect(cookie.includes('Secure')).toBe(name !== host && cookieSecure);
    if (name !== host) continue;
    for (const origin of ['http://' + host, 'http://localhost:' + port]) {
      const join = await fetch(url + '/api/relay/join', {
        method: 'POST',
        headers: { ...versions, host, origin, cookie: cookie.split(';')[0]!, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(join.status).toBe(origin === 'http://' + host ? 400 : 403);
    }
  }
  expect(lines.join('\n')).toMatch(/POST \/api\/auth\/login 200 .*192\.168\.1\.40/);
  expect(lines.join('\n')).not.toMatch(/PRIVATE|vibench_session/);
});

it('dist 里没有 index.html 时启动报错', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'vibench-web-empty-'));
  expect(() =>
    loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_WEB_DIST: empty, VIBENCH_WEB_PORT: '4638' }),
  ).toThrow(/index\.html/);
});
