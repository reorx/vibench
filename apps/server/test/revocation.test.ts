import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { describe, expect, it } from '@vibench/test-kit';
import { verifyPassword } from '../src/auth/password.ts';
import { openDatabaseReadOnly } from '../src/db/client.ts';
import { callManagement } from '../src/relay/rpc.ts';
import { acquireOwner } from '../src/relay/state.ts';
import { PASSWORD, SECRET, USERNAME, type TestServer } from './support/harness.ts';
import { OTHER_HOST_ID, joinedHost, runCli, stateDir, writeRegistration } from './support/host.ts';
import { PASSKEY, count, hostedServer, loginDevice, makeLink, registerDevice } from './support/passkeys.ts';
import { SoftAuthenticator } from './support/soft-authenticator.ts';
import { TunnelClient } from './support/tunnel-client.ts';
import { waitFor } from './support/wait.ts';

const HOUR = 3600_000;

/** A push channel on the local entrance with the given login cookie, read like EventSource does. */
async function localStream(server: TestServer, cookie: string) {
  const abort = new AbortController();
  const response = await fetch(`${server.url}/api/stream?apiVersion=${API_VERSION}&tunnelVersion=${TUNNEL_VERSION}`, {
    headers: { cookie: cookie.startsWith('vibench_session=') ? cookie : `vibench_session=${cookie}` },
    signal: abort.signal,
  });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('"ready"');
  let ended = false;
  const reading = (async () => {
    try {
      while (!(await reader.read()).done);
    } catch {}
    ended = true;
  })();
  return {
    /** Whether the Server ended it within a short while. */
    async ended(): Promise<boolean> {
      await Promise.race([reading, new Promise((resolve) => setTimeout(resolve, 300))]);
      if (!ended) abort.abort();
      return ended;
    },
  };
}

/** A device channel's own push channel: reading fails once the Server closes it. */
async function tunnelStream(device: TunnelClient) {
  const response = await device.request('GET', '/api/stream');
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('"ready"');
  return reader;
}

function passkeyId(server: TestServer, name: string): string {
  return String(server.runtime.db.$client.prepare('SELECT id FROM passkeys WHERE name = ?').get(name)?.id);
}

describe('删除通行密钥', () => {
  it('立即关掉它所有登录的连接：两条通道和通道里的推送，静默的也关；别的钥匙不受影响', async () => {
    const server = await hostedServer();
    const a = await registerDevice(server, undefined, 'A');
    const second = await loginDevice(server, a.authenticator);
    const b = await registerDevice(server, undefined, 'B');
    const channelStream = await tunnelStream(a.device);
    const secondStream = await tunnelStream(second.device);
    const response = await server.api.delete(`/api/passkeys/${passkeyId(server, 'A')}`);
    expect(response.status).toBe(204);
    // Already closed when the 204 arrives; nobody had to send another request.
    expect(a.device.closed).toBeGreaterThan(0);
    expect(second.device.closed).toBeGreaterThan(0);
    await expect(channelStream.read()).rejects.toThrow('stream_closed');
    await expect(secondStream.read()).rejects.toThrow('stream_closed');
    expect(count(server, 'logins', `passkeyId = '${passkeyId(server, 'B')}'`)).toBe(1);
    expect(count(server, 'passkeys')).toBe(1);
    expect(b.device.closed).toBe(0);
    expect((await b.device.request('GET', '/api/projects')).status).toBe(200);
    const again = new TunnelClient(server);
    again.cookies.set('vibench_session', a.device.cookies.get('vibench_session')!);
    expect((await again.request('GET', '/api/projects')).status).toBe(401);
  });

  it('设备自己删掉正在用的钥匙：它的通道也被关掉', async () => {
    const server = await hostedServer();
    const a = await registerDevice(server, undefined, 'A');
    await a.device.request('DELETE', `/api/passkeys/${passkeyId(server, 'A')}`);
    expect(a.device.closed).toBeGreaterThan(0);
    expect(count(server, 'passkeys')).toBe(0);
  });
});

describe('退出', () => {
  it('只结束这一个登录：同一登录的其他通道和它们的推送立即关闭，发起退出的通道留着送完 204；同一把钥匙的另一次登录、配对和推送订阅不动', async () => {
    const server = await hostedServer();
    const a = await registerDevice(server, undefined, 'A');
    const twin = new TunnelClient(server);
    twin.cookies.set('vibench_session', a.device.cookies.get('vibench_session')!);
    expect((await twin.request('GET', '/api/projects')).status).toBe(200);
    expect(twin.bound).toBe(1);
    const twinStream = await tunnelStream(twin);
    const sameKey = await loginDevice(server, a.authenticator);
    const b = await registerDevice(server, undefined, 'B');
    const response = await a.device.request('POST', '/api/auth/logout');
    expect(response.status).toBe(204);
    expect(a.device.closed).toBe(0);
    expect(a.device.auth.loggedOutAt).toBeTypeOf('number');
    expect(twin.closed).toBe(1);
    await expect(twinStream.read()).rejects.toThrow('stream_closed');
    expect(sameKey.device.closed).toBe(0);
    expect((await sameKey.device.request('GET', '/api/projects')).status).toBe(200);
    expect(b.device.closed).toBe(0);
    expect(count(server, 'passkeys')).toBe(2);
  });

  it('本机退出关掉这个登录的本机推送，不影响别的登录', async () => {
    const server = await hostedServer();
    const other = server.anonymous();
    await other.login();
    const own = await localStream(server, server.api.cookie!);
    const others = await localStream(server, other.cookie!);
    expect((await server.api.post('/api/auth/logout')).status).toBe(204);
    expect(await own.ended()).toBe(true);
    expect(await others.ended()).toBe(false);
  });
});

describe('还没登录的通道', () => {
  it('取选项之后通道断了：新通道带着预认证 cookie，用同一份选项注册成功', async () => {
    const server = await hostedServer();
    const token = await makeLink(server);
    const lost = new TunnelClient(server);
    const options = (await lost.json('POST', `${PASSKEY}/register/options`, { token })).body;
    const next = new TunnelClient(server);
    next.cookies.set('vibench_preauth_register', lost.cookies.get('vibench_preauth_register')!);
    const response = new SoftAuthenticator().register(options);
    const result = await next.json('POST', `${PASSKEY}/register`, { token, name: 'phone', response });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(next.bound).toBe(1);
    expect(count(server, 'passkeys')).toBe(1);
  });
});

describe('到期', () => {
  it('没有任何请求也按时关闭：到期的登录的通道和本机推送，各按自己的期限', async () => {
    const server = await hostedServer();
    const a = await registerDevice(server);
    const local = await localStream(server, server.api.cookie!);
    const { loginTtlMs, passkeyLoginTtlMs } = server.runtime.config;
    server.clock.advance(passkeyLoginTtlMs - 1000);
    server.runtime.tunnel.streams.sweep();
    expect(a.device.closed).toBe(0);
    server.clock.advance(2000);
    server.runtime.tunnel.streams.sweep();
    expect(a.device.closed).toBe(1);
    server.clock.advance(loginTtlMs - passkeyLoginTtlMs);
    server.runtime.tunnel.streams.sweep();
    expect(await local.ended()).toBe(true);
    const again = new TunnelClient(server);
    again.cookies.set('vibench_session', a.device.cookies.get('vibench_session')!);
    expect((await again.request('GET', '/api/projects')).status).toBe(401);
  });

  it('续期把关闭时间推后；推送的 ping 不续期', async () => {
    const server = await hostedServer();
    const a = await registerDevice(server);
    const ttl = server.runtime.config.passkeyLoginTtlMs;
    server.clock.advance(2 * HOUR);
    const renewed = await a.device.request('GET', '/api/projects');
    expect(renewed.headers.getSetCookie().some((cookie) => cookie.startsWith('vibench_session='))).toBe(true);
    server.clock.advance(ttl - HOUR);
    server.runtime.tunnel.streams.sweep();
    expect(a.device.closed).toBe(0);
    server.clock.advance(2 * HOUR);
    server.runtime.tunnel.streams.sweep();
    expect(a.device.closed).toBe(1);
  });
});

describe('改密码', () => {
  function env(dir: string, dbPath: string) {
    return { VIBENCH_RELAY_STATE_DIR: dir, VIBENCH_DB_PATH: dbPath, VIBENCH_DISPATCHER_SECRET: SECRET };
  }

  it('Server 运行时经 owner socket 改：密码与删全部登录同一事务，所有登录的连接立即关闭', async () => {
    const dir = joinedHost();
    const dbPath = join(stateDir(), 'db.sqlite');
    const server = await hostedServer({ relayStateDir: dir, dbPath });
    const a = await registerDevice(server);
    const local = await localStream(server, server.api.cookie!);
    const result = await runCli('set-user.ts', [USERNAME], env(dir, dbPath), 'new password 123\n');
    expect(result.code, result.stderr).toBe(0);
    expect(a.device.closed).toBe(1);
    expect(await local.ended()).toBe(true);
    expect(count(server, 'logins')).toBe(0);
    expect((await server.anonymous().login(USERNAME, PASSWORD)).status).toBe(401);
    expect((await server.anonymous().login(USERNAME, 'new password 123')).status).toBe(200);
    expect(count(server, 'passkeys')).toBe(1);
  });

  it('命令行的 state dir 和 Server 的不同，找不到 owner socket 就直接改了库，绕过进程内的撤销（安全审阅第 13 条）：存量的通道和推送在一个复查周期内关闭', async () => {
    const dir = joinedHost();
    const dbPath = join(stateDir(), 'db.sqlite');
    const server = await hostedServer({ relayStateDir: dir, dbPath, streamPingMs: 50 });
    const a = await registerDevice(server);
    const local = await localStream(server, server.api.cookie!);
    const pushes = await tunnelStream(a.device);
    const result = await runCli('set-user.ts', [USERNAME], env(stateDir(), dbPath), 'elsewhere password\n');
    expect(result.code, result.stderr).toBe(0);
    expect(count(server, 'logins')).toBe(0);
    await waitFor(() => a.device.closed === 1, 'the device channel to close', 1000);
    expect(await local.ended()).toBe(true);
    await expect(
      (async () => {
        for (;;) if ((await pushes.read()).done) return 'done';
      })(),
    ).rejects.toThrow('stream_closed');
  });
});

describe('查看用户名、改名', () => {
  function env(dir: string, dbPath: string) {
    return { VIBENCH_RELAY_STATE_DIR: dir, VIBENCH_DB_PATH: dbPath, VIBENCH_DISPATCHER_SECRET: SECRET };
  }

  function user(dbPath: string) {
    const db = openDatabaseReadOnly(dbPath);
    try {
      const { id, username, passwordHash } = db.prepare('SELECT id, username, passwordHash FROM users').get()!;
      return { id: String(id), username: String(username), passwordHash: String(passwordHash) };
    } finally {
      db.close();
    }
  }

  it('--show 只在标准输出写一行 JSON：Server 运行时由它回答，停了在 owner 锁下读库；还没有库是 null，也不建库', async () => {
    const dir = joinedHost();
    const dbPath = join(stateDir(), 'db.sqlite');
    const server = await hostedServer({ relayStateDir: dir, dbPath });
    const shown = { code: 0, stdout: `${JSON.stringify({ username: USERNAME })}\n`, stderr: '' };
    // The Server holds the owner lock: an answer can only be its own.
    expect(await callManagement(dir, { command: 'get_user' })).toEqual({ username: USERNAME });
    expect(await runCli('set-user.ts', ['--show'], env(dir, dbPath))).toEqual(shown);
    await server.close();
    expect(await runCli('set-user.ts', ['--show'], env(dir, dbPath))).toEqual(shown);
    const missing = join(stateDir(), 'none.sqlite');
    expect(await runCli('set-user.ts', ['--show'], env(dir, missing))).toEqual({
      code: 0,
      stdout: '{"username":null}\n',
      stderr: '',
    });
    expect(existsSync(missing)).toBe(false);
  });

  it('Server 运行时改名：id 和通行密钥不变，新名字和通行密钥能登录，旧名字不能；登录和命令行客户端全部结束', async () => {
    const dir = joinedHost();
    const dbPath = join(stateDir(), 'db.sqlite');
    const server = await hostedServer({ relayStateDir: dir, dbPath });
    const a = await registerDevice(server);
    const local = await localStream(server, server.api.cookie!);
    const { deviceCode, userCode } = (await server.anonymous().post('/api/cli/authorizations', { name: 'x' })).body;
    await server.api.post(`/api/cli/authorizations/${userCode}/approve`, { permission: 'read' });
    expect((await server.anonymous().post('/api/cli/authorizations/token', { deviceCode })).body.status).toBe('approved');
    const before = user(dbPath);

    const refused = await runCli('set-user.ts', ['bob'], env(dir, dbPath), 'new password 123\n');
    expect(refused).toMatchObject({ code: 1, stderr: 'user_exists\n' });
    expect(user(dbPath)).toEqual(before);
    expect(a.device.closed).toBe(0);
    expect(count(server, 'cli_clients')).toBe(1);

    const renamed = await runCli('set-user.ts', ['bob', '--rename'], env(dir, dbPath), 'new password 123\n');
    expect(renamed.code, renamed.stderr).toBe(0);
    expect(user(dbPath)).toMatchObject({ id: before.id, username: 'bob' });
    expect(a.device.closed).toBe(1);
    expect(await local.ended()).toBe(true);
    expect(count(server, 'logins')).toBe(0);
    expect(count(server, 'cli_clients')).toBe(0);
    expect(count(server, 'passkeys')).toBe(1);
    expect((await server.anonymous().login(USERNAME, 'new password 123')).status).toBe(401);
    expect((await server.anonymous().login('bob', 'new password 123')).status).toBe(200);
    const again = await loginDevice(server, a.authenticator);
    expect(again.result.status, JSON.stringify(again.result.body)).toBe(200);
    expect((await again.device.json('GET', '/api/auth/me')).body.user).toMatchObject({ id: before.id, username: 'bob' });
  });

  it('Server 停着时拿 owner 锁直接改库，密码和名字都能改；锁被占且 socket 不在就报错不改；不带 --rename 仍是 user_exists，什么都不改', async () => {
    const dir = joinedHost();
    const dbPath = join(stateDir(), 'db.sqlite');
    const server = await hostedServer({ relayStateDir: dir, dbPath });
    await server.close();
    const before = user(dbPath);
    const lock = acquireOwner(dir);
    try {
      const busy = await runCli('set-user.ts', [USERNAME], env(dir, dbPath), 'busy password 1\n');
      expect(busy.code).toBe(1);
      expect(busy.stderr).toContain('state_busy');
    } finally {
      lock.close();
    }
    const refused = await runCli('set-user.ts', ['bob'], env(dir, dbPath), 'offline password\n');
    expect(refused).toMatchObject({ code: 1, stderr: 'user_exists\n' });
    expect(user(dbPath)).toEqual(before);

    const offline = await runCli('set-user.ts', [USERNAME], env(dir, dbPath), 'offline password\n');
    expect(offline.code, offline.stderr).toBe(0);
    const db = new DatabaseSync(dbPath);
    expect(db.prepare('SELECT COUNT(*) AS n FROM logins').get()?.n).toBe(0);
    db.close();
    const changed = user(dbPath);
    expect(changed).toMatchObject({ id: before.id, username: USERNAME });
    expect(await verifyPassword('offline password', changed.passwordHash)).toBe(true);
    expect(await verifyPassword('busy password 1', changed.passwordHash)).toBe(false);

    const renamed = await runCli('set-user.ts', ['bob', '--rename'], env(dir, dbPath), 'renamed password\n');
    expect(renamed.code, renamed.stderr).toBe(0);
    const after = user(dbPath);
    expect(after).toMatchObject({ id: before.id, username: 'bob' });
    expect(await verifyPassword('renamed password', after.passwordHash)).toBe(true);
  });
});

describe('放弃中转资格、换主机身份', () => {
  it('leave 关掉全部设备通道并结束通行密钥登录；本机密码登录和它的推送留着，钥匙变成不可用', async () => {
    const dir = joinedHost();
    const server = await hostedServer({ relayStateDir: dir });
    const a = await registerDevice(server);
    const local = await localStream(server, server.api.cookie!);
    await callManagement(dir, { command: 'leave', yes: true });
    expect(a.device.closed).toBe(1);
    expect(count(server, 'logins', 'passkeyId IS NOT NULL')).toBe(0);
    expect((await server.api.get('/api/auth/me')).status).toBe(200);
    expect(await local.ended()).toBe(false);
    expect((await server.api.get('/api/passkeys')).body.passkeys[0].usable).toBe(false);
  });

  it('库里还在的旧主机身份的通行密钥登录，经设备通道进不来', async () => {
    const dir = joinedHost();
    const dbPath = join(stateDir(), 'db.sqlite');
    const first = await hostedServer({ relayStateDir: dir, dbPath });
    const a = await registerDevice(first);
    const cookie = a.device.cookies.get('vibench_session')!;
    const id = passkeyId(first, 'phone');
    await first.close();
    writeRegistration(dir, { hostId: OTHER_HOST_ID });
    const server = await hostedServer({ relayStateDir: dir, dbPath });
    const now = server.clock.now().toISOString();
    server.runtime.db.$client
      .prepare(
        'INSERT INTO logins (tokenHash, userId, passkeyId, createdAt, lastSeenAt, expiresAt) SELECT ?, id, ?, ?, ?, ? FROM users',
      )
      .run(createHash('sha256').update(cookie).digest('hex'), id, now, now, new Date(Date.now() + HOUR).toISOString());
    const device = new TunnelClient(server);
    device.cookies.set('vibench_session', cookie);
    expect((await device.request('GET', '/api/projects')).status).toBe(401);
    expect(device.bound).toBe(0);
  });
});
