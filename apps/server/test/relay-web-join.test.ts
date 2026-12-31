import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invalidInvites, validInvites, vbJoin } from '../../../packages/connection/fixtures/relay.ts';
import { commandSchema, relayCommandSchema } from '../src/relay/rpc.ts';
import fc from 'fast-check';
import { WebSocketServer, type WebSocket } from 'ws-npm';
import { afterEach, expect, it, vi } from '@vibench/test-kit';
import { RELAY_JOIN_OUTCOMES, RELAY_PROTOCOL, RELAY_SUBPROTOCOL } from '@vibench/connection/relay';
import { loadConfig } from '../src/config.ts';
import { hardware, fingerprint } from '../src/relay/machine.ts';
import { HostRelay } from '../src/relay/host.ts';
import { relayCommand } from '../src/relay/management.ts';
import { DEFAULT_RELAY_URL } from '../src/relay/state.ts';
import { USERNAME, PASSWORD, removeAfter, SECRET, startTestServer } from './support/harness.ts';
import { HOST_ID, tokenOf, runCli, stateDir, UNREACHABLE_RELAY } from './support/host.ts';
import { ORIGIN, PASSKEY } from './support/passkeys.ts';
import { TunnelClient } from './support/tunnel-client.ts';
import { SoftAuthenticator } from './support/soft-authenticator.ts';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';

const versions = { 'X-Vibench-Api-Version': String(API_VERSION), 'X-Vibench-Tunnel-Version': String(TUNNEL_VERSION) };
const code = 'ri_' + 'i'.repeat(43);
const credential = 'rc_' + 'c'.repeat(43);
const path = '/api/relay/join';
const joined = { kind: 'joined', hostId: HOST_ID, credential, joinedAt: '2026-12-19T00:00:00.000Z' };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) await close();
});

// Intercept only the destination at the command boundary. The real queue, socket, WS and disk run locally.
async function fixture(reply: (socket: WebSocket, dir: string) => void = (ws) => ws.send(JSON.stringify(joined))) {
  const dir = removeAfter(mkdtempSync(join(tmpdir(), 'wj-')));
  const webDist = join(dir, 'web');
  mkdirSync(webDist);
  writeFileSync(join(webDist, 'index.html'), 'Web');
  const uuid = 'ABCD1234-1111-2222-3333-123456789ABC';
  vi.spyOn(hardware, 'read').mockResolvedValue(uuid);
  const machines: unknown[] = [];
  const offers: string[][] = [];
  const relay = new WebSocketServer({
    port: 0,
    host: '127.0.0.1',
    handleProtocols: (protocols) => {
      offers.push([...protocols]);
      return RELAY_SUBPROTOCOL;
    },
  });
  await once(relay, 'listening');
  const url = 'ws://127.0.0.1:' + (relay.address() as AddressInfo).port + '/ws';
  const joins: unknown[] = [];
  relay.on('connection', (_, req) => machines.push(req.headers['x-vibench-machine']));
  relay.on('connection', (ws) =>
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.kind === 'join') {
        joins.push(message);
        reply(ws, dir);
      }
      if (message.kind === 'host')
        ws.send(JSON.stringify({ kind: 'host_ready', generation: 'g'.repeat(22), heartbeatMs: 20000 }));
    }),
  );
  const commands: unknown[] = [];
  const queued = Promise.withResolvers<void>();
  const command = HostRelay.prototype.command;
  let destination = url;
  vi.spyOn(HostRelay.prototype, 'command').mockImplementation(function (this: HostRelay, input: unknown) {
    const value = input as { command: string; url?: string };
    if (value.command !== 'join') return command.call(this, input);
    commands.push(input);
    if (commands.length === 2) queued.resolve();
    return command.call(this, { ...value, url: destination });
  });
  const logs: unknown[] = [];
  const log = (...args: unknown[]) => {
    logs.push(args);
  };
  const config = loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_PORTLESS_NAME: 'my-mac' });
  const server = await startTestServer(
    {
      relayStateDir: dir,
      webDist,
      webPort: 0,
      deviceBind: '127.0.0.1',
      devicePort: 0,
      portlessName: config.portlessName,
      webOrigin: ORIGIN,
    },
    undefined,
    { logger: { info: log, warn: log, error: log } },
  );
  cleanup.push(async () => {
    await server.close();
    for (const ws of relay.clients) ws.terminate();
    await new Promise<void>((resolve) => relay.close(() => resolve()));
  });
  const web = 'http://127.0.0.1:' + (server.runtime.webServer!.address() as AddressInfo).port;
  const device = 'http://127.0.0.1:' + (server.runtime.deviceServer!.address() as AddressInfo).port;
  const headers = {
    ...server.api.headers(),
    'content-type': 'application/json',
    origin: web,
    'sec-fetch-site': 'same-origin',
  };
  async function post(body: unknown = { code }, overrides: Record<string, string> = {}, base = web, suffix = '') {
    const response = await fetch(base + path + suffix, {
      method: 'POST',
      headers: { ...headers, ...overrides },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    if (base !== device) expect(response.headers.get('cache-control')).toBe('no-store');
    const text = await response.text();
    expect(text + JSON.stringify(logs)).not.toMatch(new RegExp([code, ...validInvites, credential].join('|')));
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }
  server.clock.freeze();
  return {
    post,
    server,
    dir,
    device,
    web,
    joins,
    offers, machines, uuid,
    commands,
    url,
    queued,
    offline() {
      destination = UNREACHABLE_RELAY;
    },
  };
}

it.each(['localhost', '127.0.0.1', 'my-mac.localhost'])('%s 密码登录、加入、配对、设备登记', async (name) => {
  const { post, web, joins, dir, server } = await fixture();
  const origin = name === 'my-mac.localhost' ? 'https://' + name : web.replace('127.0.0.1', name);
  const headers = { host: new URL(origin).host, origin, ...versions, 'content-type': 'application/json' };
  for (const path of ['/', '/welcome', '/api/version']) expect((await fetch(web + path, { headers })).status).toBe(200);
  expect((await fetch(web + '/api/auth/me', { headers: { host: headers.host } })).status).toBe(401);
  const login = await fetch(web + '/api/auth/login', {
    method: 'POST',
    headers,
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  expect(login.status).toBe(200);
  const auth = { ...headers, cookie: login.headers.getSetCookie()[0]!.split(';')[0]! };
  expect((await post(undefined, auth)).status).toBe(200);
  expect(joins).toHaveLength(1);
  expect(readFileSync(join(dir, 'registration.json'), 'utf8')).toContain(HOST_ID);
  const status = await fetch(web + '/api/relay/status', { headers: auth });
  expect(await status.json()).toMatchObject({ membership: 'joined' });
  const links = web + '/api/passkey-links';
  const link = await fetch(links, { method: 'POST', headers: auth });
  expect(link.status).toBe(200);
  const { url } = (await link.json()) as { url: string };
  expect(new URL(url).origin).toBe(ORIGIN);
  const token = tokenOf(url);
  for (const [overrides, expected] of [
    [{ host: 'other.localhost' }, 403],
    [{ cookie: '' }, 401],
  ] as const)
    expect((await fetch(links, { method: 'POST', headers: { ...auth, ...overrides } })).status).toBe(expected);
  for (const suffix of ['/register/options', '/register']) {
    const local = await fetch(web + PASSKEY + suffix, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ token }),
    });
    expect(local.status).toBe(403);
    expect(await local.json()).toMatchObject({ error: { code: 'tunnel_required' } });
  }
  const device = new TunnelClient(server);
  const options = await device.json('POST', PASSKEY + '/register/options', { token });
  expect(options.status).toBe(200);
  const response = new SoftAuthenticator().register(options.body);
  expect((await device.json('POST', PASSKEY + '/register', { token, name: 'phone', response })).status).toBe(200);
  expect((await device.request('POST', path, { code })).status).toBe(403);
  const list = await fetch(web + '/api/passkeys', { headers: auth });
  expect(await list.json()).toMatchObject({ passkeys: [{ name: 'phone', usable: true }] });
  expect(joins).toHaveLength(1);
});

it('HTTP 和管理命令逐字校验与中转相同的准入码，格式错误不出机', async () => {
  const { post, server, commands, joins } = await fixture((ws) =>
    ws.send(JSON.stringify({ kind: 'error', code: 'invite_used' })),
  );
  for (const invite of [...invalidInvites, ...validInvites]) {
    const valid = validInvites.includes(invite);
    const command = { command: 'join', invite };
    expect(commandSchema.safeParse(command).success).toBe(valid);
    expect(relayCommandSchema.safeParse(command).success).toBe(valid);
    server.clock.advance(60000);
    expect(await post({ code: invite })).toMatchObject(
      valid ? failure(409, 'invite_used') : failure(400, 'invite_invalid'),
    );
  }
  expect(commands).toHaveLength(validInvites.length);
  expect(joins).toEqual(validInvites.map((invite) => ({ ...vbJoin, invite })));
});

it.each([code, vbJoin.invite])(
  '安装版 Web 只向官方中转提交一次，返回 status 视图，后续加入不替换登记',
  async (code) => {
    const { post, joins, commands, dir, server, web } = await fixture();
    // The installed launcher's unversioned loopback health probe needs the node-server bindings.
    expect((await fetch(web + '/api/auth/me')).status).toBe(401);
    const result = await post({ code });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      ...(await server.api.get('/api/relay/status')).body,
      connection: result.body.connection,
    });
    expect(result.body).toMatchObject({
      membership: 'joined',
      host: { id: HOST_ID },
      enabled: true,
      pairing: { available: true },
    });
    expect(commands).toEqual([{ command: 'join', url: DEFAULT_RELAY_URL, invite: code }]);
    expect(DEFAULT_RELAY_URL).toBe('wss://relay.vibench.dev/ws');
    expect(joins).toEqual([{ kind: 'join', relayProtocol: RELAY_PROTOCOL, invite: code }]);
    const file = join(dir, 'registration.json');
    const saved = readFileSync(file, 'utf8');
    expect(saved).not.toContain(code);
    expect(await post({ code })).toMatchObject(failure(409, 'already_joined'));
    expect(readFileSync(file, 'utf8')).toBe(saved);
    expect(joins).toHaveLength(1);
  },
);

function failure(status: number, code: string) {
  return { status, body: { error: { code, message: expect.any(String) } } };
}

it('只允许登录后的 Web 入口、实际 Host 和精确同源，不能靠转发头、会话或混合凭据冒充', async () => {
  const { post, server, device, web, commands } = await fixture();
  expect(await post(undefined, { cookie: '' })).toMatchObject(failure(401, 'unauthorized'));
  expect(await post(undefined, {}, device)).toEqual({ status: 404, body: null });
  const missingOrigin = await fetch(web + path, { method: 'POST', headers: server.api.headers() });
  expect(missingOrigin.status).toBe(403);
  expect(await missingOrigin.json()).toMatchObject({ error: { code: 'relay_join_forbidden' } });
  expect(await post(undefined, { 'X-Vibench-Api-Version': String(API_VERSION + 1), origin: 'null' })).toMatchObject(
    failure(409, 'version_mismatch'),
  );
  const forged = { 'x-vibench-ingress': 'web', 'x-forwarded-host': new URL(web).host, 'x-forwarded-proto': 'http' };
  expect(await post(undefined, { ...forged, host: new URL(web).host }, server.url)).toMatchObject(
    failure(403, 'relay_join_forbidden'),
  );
  for (const headers of [
    { origin: '' },
    { origin: 'null' },
    { origin: web + '/' },
    { origin: server.url },
    { origin: 'https://app.vibench.dev' },
    { origin: 'https://my-mac.localhost' },
    { origin: web.replace('127.0.0.1', 'localhost') },
    { host: new URL(web.replace('127.0.0.1', 'localhost')).host, origin: web, ...forged },
    { host: 'my-mac.localhost', origin: 'http://my-mac.localhost' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { authorization: 'Bearer secret' },
    { 'x-vibench-session': 'session' },
  ] as Record<string, string>[])
    expect(await post(undefined, headers)).toMatchObject(failure(403, 'relay_join_forbidden'));
  for (const host of ['evil.example', 'evil.localhost'])
    expect(await post(undefined, { host, origin: 'https://' + host, ...forged })).toMatchObject(
      failure(403, 'web_host_forbidden'),
    );
  expect(commands).toHaveLength(0);
  const origin = web.replace('127.0.0.1', 'localhost');
  for (let i = 0; i < 4; i++)
    expect(
      await post({ code: 'bad' }, i % 2 ? { origin, host: new URL(origin).host.toUpperCase() } : {}),
    ).toMatchObject(failure(400, 'invite_invalid'));
  expect(
    (
      await post(undefined, {
        origin: 'https://my-mac.localhost',
        host: 'my-mac.localhost:443',
        'x-forwarded-proto': 'https',
      })
    ).status,
  ).toBe(200);
  expect(await post()).toMatchObject(failure(429, 'rate_limited'));
});

it('禁止管理命令、地址、查询、格式错误及过大正文，限流按主机计，假时钟释放名额', async () => {
  const { post, commands, server, web } = await fixture();
  for (const body of [{ code, command: 'leave', yes: true }, { code, url: 'ws://localhost/ws' }, { [code]: code }, '{'])
    expect(await post(body)).toMatchObject(failure(400, 'invalid_request'));
  expect(await post(undefined, {}, web, '?code=' + code)).toMatchObject(failure(400, 'invalid_request'));
  server.clock.advance(60000);
  expect(await post({ code: code.repeat(24) })).toMatchObject(failure(413, 'request_too_large'));
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: code.length - 1 }),
      fc.constantFrom('', '+', ' ', '中', 'aa'),
      async (i, replacement) => {
        server.clock.advance(60000);
        expect(await post({ code: code.slice(0, i) + replacement + code.slice(i + 1) })).toMatchObject(
          failure(400, 'invite_invalid'),
        );
      },
    ),
    { seed: 20261219, numRuns: 24 },
  );
  server.clock.advance(60000);
  for (let i = 0; i < 5; i++) expect(await post({ code: 'bad' })).toMatchObject(failure(400, 'invite_invalid'));
  expect(await post()).toMatchObject(failure(429, 'rate_limited'));
  expect(commands).toHaveLength(0);
  server.clock.advance(60000);
  expect((await post()).status).toBe(200);
});

it.each(['write-probe', 'registration.json'])('发送前 %s 不可用，不消耗准入码、不覆盖旧登记', async (name) => {
  const { post, dir, joins } = await fixture();
  const file = join(dir, name);
  if (name === 'write-probe') mkdirSync(file);
  else writeFileSync(file, '{broken', { mode: 0o600 });
  expect(await post()).toMatchObject(failure(503, 'relay_state_error'));
  expect(joins).toHaveLength(0);
  if (name === 'registration.json') expect(readFileSync(file, 'utf8')).toBe('{broken');
});

it('CLI 自建中转与网页同时加入，只有队首兑换并保存', async () => {
  const received = Promise.withResolvers<WebSocket>();
  const { post, dir, joins, url, queued } = await fixture((ws) => received.resolve(ws));
  const cli = relayCommand(dir, { command: 'join', invite: code, url });
  const ws = await received.promise;
  const web = post();
  const winner = await Promise.race([
    queued.promise.then(() => 'queued'),
    web.then(
      () => 'web',
      () => 'error',
    ),
  ]);
  ws.send(JSON.stringify(joined));
  expect(await cli).toMatchObject({ membership: 'joined', relayUrl: url });
  expect(winner).toBe('queued');
  expect(await web).toMatchObject(failure(409, 'already_joined'));
  expect(joins).toHaveLength(1);
});

it('只透出固定错误，格式无效、失效、已用和已撤销各有区别，断网未发出', async () => {
  let error = '';
  const { post, joins, server, offline } = await fixture((ws) =>
    ws.send(JSON.stringify({ kind: 'error', code: error })),
  );
  for (const [name, status] of [
    ['invite_invalid', 400],
    ['invite_expired', 410],
    ['invite_used', 409],
    ['invite_revoked', 410],
    ['rate_limited', 429],
  ] as const) {
    error = name;
    expect(await post()).toMatchObject(failure(status, name));
  }
  server.clock.advance(60000);
  error = code;
  expect(await post()).toMatchObject(failure(502, 'join_unknown'));
  offline();
  expect(await post()).toMatchObject(failure(503, 'relay_unreachable'));
  expect(joins).toHaveLength(6);
});

it.each(['lost', 'disk'])('%s 发出后丢回包或写盘失败均不确定，不能自动重试', async (mode) => {
  const { post, joins, server } = await fixture((ws, dir) => {
    if (mode === 'lost') return ws.terminate();
    mkdirSync(join(dir, 'registration.json'));
    ws.send(JSON.stringify(joined));
  });
  expect(await post()).toMatchObject(failure(502, 'join_unknown'));
  expect((await server.api.get('/api/relay/status')).body.membership).toBe('unjoined');
  expect(joins).toHaveLength(1);
});

it('离线加入首次建库时标准输出只有登记结果，迁移日志写到标准错误', async () => {
  const { url } = await fixture();
  const dir = stateDir();
  const env = { VIBENCH_RELAY_STATE_DIR: dir, VIBENCH_DB_PATH: join(dir, 'fresh.sqlite') };
  const result = await runCli('relay.ts', ['join', '--invite-stdin', '--url', url], env, code);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ membership: 'joined', hostId: HOST_ID });
  expect(result.stderr).toContain('database migrated');
});

it('内部 CLI 的不确定结果提示重新提交，不回显准入码', async () => {
  const { dir, url } = await fixture((ws) => ws.terminate());
  const result = await runCli(
    'relay.ts',
    ['join', '--invite-stdin', '--url', url],
    { VIBENCH_RELAY_STATE_DIR: dir },
    code,
  );
  expect(result.code).toBe(1);
  expect(result.stderr).toContain('join_unknown');
  expect(result.stderr).toContain('加入结果未确认。请再提交一次同一枚准入码。');
  expect(result.stderr + result.stdout).not.toContain(code);
});

// Each outcome is a refusal before anything is consumed (except join_unknown) and says what to do next: try later,
// ask whoever gave the code, renew from the application. Nothing is queued by this host.
const outcomes = [
  ['relay_full', 409, '请在有效期内稍后再试'],
  ['relay_waiting', 409, '请在有效期内稍后再试'],
  ['relay_full_manual', 409, '手工发放的码请联系发码人'],
  ['invite_expired_linked', 410, '输入填写问卷时用的邮箱即可获取新码'],
  ['relay_checking', 503, '暂时无法核对中转名额'],
] as const;

it('向中转声明能读加入结果，兼容旧满额回复，区分过期和核对失败', async () => {
  let error = '';
  const { post, joins, offers, machines, uuid, url, server } = await fixture((ws) => ws.send(JSON.stringify({ kind: 'error', code: error })));
  const messages = new Set<string>();
  for (const [name, status, hint] of outcomes) {
    error = name;
    server.clock.advance(60000);
    const result = await post();
    expect(result).toMatchObject(failure(status, name));
    expect(result.body.error.message).toContain(hint);
    messages.add(result.body.error.message);
  }
  expect(messages.size).toBe(3);
  expect(joins).toHaveLength(outcomes.length);
  expect(machines).toEqual(outcomes.map(() => fingerprint(url, uuid)));
  expect(offers).toEqual(outcomes.map(() => [RELAY_SUBPROTOCOL, RELAY_JOIN_OUTCOMES]));
});

it('手工码满额和过期不说已排队，也不指向调查页', async () => {
  let error = '';
  const { post, server } = await fixture((ws) => ws.send(JSON.stringify({ kind: 'error', code: error })));
  for (const name of ['relay_full_manual', 'invite_expired']) {
    error = name;
    server.clock.advance(60000);
    const text = JSON.stringify((await post()).body);
    expect(text).toContain(name === 'invite_expired' ? '联系发给你准入码的人' : '手工发放的码请联系发码人');
    expect(text).not.toMatch(/排队|邮件|获取准入码|survey/);
  }
});

it('只确认拒绝时没有用掉准入码，也不登记；回包丢失仍只查状态', async () => {
  const { post, server, dir } = await fixture((ws) => ws.send(JSON.stringify({ kind: 'error', code: 'relay_full' })));
  expect(await post()).toMatchObject(failure(409, 'relay_full'));
  expect(existsSync(join(dir, 'registration.json'))).toBe(false);
  expect((await server.api.get('/api/relay/status')).body.membership).toBe('unjoined');
});

it('中转发来不认识的错误或畸形回复，按结果未知处理，不当成可重兑', async () => {
  const { post, server } = await fixture((ws) => ws.send(JSON.stringify({ kind: 'error', code: 'queue_somewhere' })));
  expect(await post()).toMatchObject(failure(502, 'join_unknown'));
  server.clock.advance(60000);
  expect(await post()).toMatchObject(failure(502, 'join_unknown'));
});

const terminal: [string, RegExp[], RegExp[]][] = [
  ['invite_used', [/这枚准入码已用过，中转没有认出这台 Mac。只有当初用它加入的那台 Mac 可以再用。/], [/不要重试/]],
  ['relay_full', [/请在有效期内稍后再试。手工发放的码请联系发码人/], [/排队|邮件|survey/]],
  ['relay_waiting', [/请在有效期内稍后再试。手工发放的码请联系发码人/], [/排队|邮件|survey/]],
  ['relay_full_manual', [/请在有效期内稍后再试。手工发放的码请联系发码人/], [/排队|邮件|survey/]],
  ['invite_expired_linked', [/输入填写问卷时用的邮箱即可获取新码/, /获取准入码 {2}https:\/\/vibench\.dev\/survey#code/], []],
  ['invite_expired', [/准入码已过期，请联系发给你准入码的人/], [/排队|邮件|survey/]],
  ['relay_checking', [/暂时无法核对中转名额。这次没有用掉准入码，请稍后再试/], [/survey/]],
];
it.each(terminal)('终端 %s 的提示', async (name, has, lacks) => {
  const { dir, url } = await fixture((ws) => ws.send(JSON.stringify({ kind: 'error', code: name })));
  const result = await runCli('relay.ts', ['join', '--invite-stdin', '--url', url], { VIBENCH_RELAY_STATE_DIR: dir }, code);
  expect(result.code).toBe(1);
  const message = JSON.parse(result.stderr.trim().split('\n').at(-1)!).message as string;
  for (const pattern of has) expect(message).toMatch(pattern);
  for (const pattern of lacks) expect(message).not.toMatch(pattern);
  expect(result.stderr + result.stdout).not.toContain(code);
});

it('终端结果未知时提示手动提交原码', async () => {
  const { dir, url } = await fixture((ws) => ws.terminate());
  const result = await runCli('relay.ts', ['join', '--invite-stdin', '--url', url], { VIBENCH_RELAY_STATE_DIR: dir }, code);
  const message = JSON.parse(result.stderr.trim().split('\n').at(-1)!).message as string;
  expect(message).toBe('加入结果未确认。请再提交一次同一枚准入码。');
});

it.each(outcomes)('Server 在线时终端经管理套接字也收到 %s 且没有登记', async (name) => {
  const { dir, url } = await fixture((ws) => ws.send(JSON.stringify({ kind: 'error', code: name })));
  await expect(relayCommand(dir, { command: 'join', invite: code, url })).rejects.toThrow(name);
  expect(existsSync(join(dir, 'registration.json'))).toBe(false);
});
