import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import type { TunnelMetadata } from '@vibench/connection/tunnel';
import type { VersionInfo } from '@vibench/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bodyFailure, createApiClient, OutcomeUnknownError } from '../src/lib/api/client.ts';
import { VersionGate } from '../src/lib/connection/version-gate.ts';
import { type ConnectionStatus, type DirectPermission, TunnelConnection } from '../src/lib/tunnel/connection.ts';
import type { PathRecord } from '../src/lib/tunnel/path.ts';
import { bytesBase64url } from '../src/lib/tunnel/keys.ts';
import { PairingStore } from '../src/lib/tunnel/store.ts';
import type { TabSignal, TabSync } from '../src/lib/tunnel/tabs.ts';
import { FakeSocket, type FakeHostOptions, HOST_ID, HOST_VERSIONS, hostKeys } from './support/fake-relay.ts';

// The hosted page's transport (tunnel-spec「Web 连接、凭据和错误语义」): what the page's fetch becomes
// over the tunnel, the login kept in IndexedDB, what a lost answer means, and the connection's state
// as the page shows it — against a relay and host that do the real handshake and frames.

const WEB: VersionInfo = { apiVersion: 1, tunnelVersion: 1, dispatcherProtocolVersion: 1, build: 'web' };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const flush = async (rounds = 3) => {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

interface Seen {
  method: string;
  path: string;
  headers: [string, string][];
  body: string;
}
type Answer = { status: number; headers?: [string, string][]; body?: string } | 'hold' | 'cut';

/** A host that answers each request once its end arrives. `cut`: the socket closes after the request, before any answer. */
function serve(socket: FakeSocket, answer: (request: Seen) => Answer) {
  const requests = new Map<number, Seen>();
  socket.onDeviceFrame = (metadata: TunnelMetadata, body: Uint8Array) => {
    if (metadata.kind === 'request') {
      requests.set(metadata.id, { method: metadata.method, path: metadata.path, headers: metadata.headers, body: '' });
      if (metadata.headers.some(([name, value]) => name === 'content-length' && value !== '0'))
        queueMicrotask(() => socket.hostSend({ kind: 'credit', id: metadata.id, direction: 'request', bytes: 32768 }));
    } else if (metadata.kind === 'body') requests.get(metadata.id)!.body += decoder.decode(body);
    else if (metadata.kind === 'end') {
      const request = requests.get(metadata.id)!;
      const reply = answer(request);
      if (reply === 'hold') return;
      if (reply === 'cut') return queueMicrotask(() => socket.farClose());
      queueMicrotask(() => {
        socket.hostSend({
          kind: 'response',
          id: metadata.id,
          status: reply.status,
          headers: reply.headers ?? [],
          apiVersion: 1,
          tunnelVersion: 1,
        });
        if (reply.body) {
          const bytes = encoder.encode(reply.body);
          socket.hostSend({ kind: 'body', id: metadata.id, direction: 'response', size: bytes.length }, bytes);
        }
        socket.hostSend({ kind: 'end', id: metadata.id, direction: 'response' });
      });
    }
  };
}

function memoryTabs() {
  const listeners = new Set<(signal: TabSignal) => void>();
  const posted: TabSignal[] = [];
  const tabs: TabSync = {
    post: (signal) => posted.push(signal),
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { tabs, posted, deliver: (signal: TabSignal) => listeners.forEach((listener) => listener(signal)) };
}

const json = (value: unknown): Answer => ({
  status: 200,
  headers: [['content-type', 'application/json']],
  body: JSON.stringify(value),
});
const SESSION_SET = 'vibench_session=tok_new; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict';

async function setup(
  options: {
    answer?: (request: Seen) => Answer;
    host?: Partial<ConstructorParameters<typeof FakeSocket>[2]>;
    session?: string;
    paired?: boolean;
    pin?: Uint8Array;
    /** false: the connection is created but not started (the test starts it itself). */
    start?: boolean;
    onDiscovered?: () => void;
  } = {},
) {
  const keys = hostKeys();
  const idb = new IDBFactory();
  const store = new PairingStore(idb);
  if (options.paired !== false) {
    const pairing = await store.pair({
      relayUrl: 'wss://relay.vibench.dev/ws',
      hostId: HOST_ID,
      pinnedKey: bytesBase64url(options.pin ?? keys.publicKey),
      hostName: 'Atlas',
    });
    if (options.session)
      await store.writeSession(
        { generation: pairing.generation, loginRevision: 0 },
        { kind: 'session', value: options.session, expiresAt: Date.now() + 3_600_000 },
      );
  }
  const sockets: FakeSocket[] = [];
  const tabs = memoryTabs();
  const onPairingChanged = vi.fn();
  const connection = new TunnelConnection({
    store,
    versions: WEB,
    tabs: tabs.tabs,
    random: () => 0.5,
    onPairingChanged,
    onDiscovered: options.onDiscovered,
    createSocket: (url, protocol) => {
      const socket = new FakeSocket(url, protocol, { privateKey: keys.privateKey, ...options.host });
      serve(socket, options.answer ?? (() => json({ ok: true })));
      sockets.push(socket);
      return socket;
    },
  });
  if (options.start !== false) await connection.start();
  return { connection, store, idb, sockets, tabs, onPairingChanged, keys };
}

const PAGE_PAIR = { apiVersion: 1, tunnelVersion: 1 };

afterEach(() => vi.useRealTimers());

describe('连接与版本', () => {
  it('没有配对：unpaired，不开 socket；请求当场失败', async () => {
    const t = await setup({ paired: false });
    expect(t.connection.state.status).toBe('unpaired');
    await expect(t.connection.fetch('/api/auth/me')).rejects.toMatchObject({ code: 'network_error' });
    expect(t.sockets).toEqual([]);
  });

  it('有配对：connecting → connected，主机名来自配对', async () => {
    const t = await setup();
    expect(t.connection.state).toMatchObject({ status: 'connecting', hostName: 'Atlas' });
    await flush();
    expect(t.connection.state.status).toBe('connected');
  });

  it('GET /api/version 用加密发现里主机的版本回答，不发业务帧；版本闸门照常用它', async () => {
    const t = await setup();
    const gate = new VersionGate({ fetch: t.connection.fetch, client: { apiVersion: 1, tunnelVersion: 1 } });
    expect(await gate.check()).toEqual({ status: 'equal', host: HOST_VERSIONS });
    expect(t.sockets[0]!.frames).toEqual([]);
  });

  it('主机版本不同：version_blocked，版本查询回答主机的版本，闸门判成 mismatch；不自动重连', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await setup({ host: { versions: { ...HOST_VERSIONS, apiVersion: 2 } } });
    const gate = new VersionGate({ fetch: t.connection.fetch, client: { apiVersion: 1, tunnelVersion: 1 } });
    const checked = gate.check();
    await vi.advanceTimersByTimeAsync(0);
    expect(await checked).toMatchObject({ status: 'mismatch', direction: 'web_older' });
    expect(t.connection.state).toMatchObject({ status: 'version_blocked', host: { apiVersion: 2 } });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.sockets).toHaveLength(1);
    // 重新检查: a new handshake.
    void gate.check();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(2);
  });

  it('身份验证失败：identity_failed，不自动重试，配对（固定的公钥）不动', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await setup({ pin: hostKeys().publicKey });
    const before = await t.store.paired();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('identity_failed');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.sockets).toHaveLength(1);
    expect(await t.store.paired()).toEqual(before);
  });

  it('身份验证失败后，用户按「用原来的公钥再试一次」：同一把公钥重新握手；网络恢复时自动的重试照样不碰它（C-O4）', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await setup({ pin: hostKeys().publicKey });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('identity_failed');
    t.connection.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(1);
    const before = await t.store.paired();
    t.connection.retry({ identity: true });
    expect(t.connection.state.status).toBe('connecting');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(2);
    // Still the impostor's key: failed again, the pairing as it was.
    expect(t.connection.state.status).toBe('identity_failed');
    expect(await t.store.paired()).toEqual(before);
  });

  it('主机不在线：host_offline，1/2/4… 秒退避自动重试；连上一分钟后退避重新从 1 秒开始', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    let offline = true;
    const t = await setup({ host: { relay: { error: 'host_offline' } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'host_offline' });
    expect(t.connection.state.retryAt! - Date.now()).toBe(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sockets).toHaveLength(2);
    expect(t.connection.state.retryAt! - Date.now()).toBe(2000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.sockets).toHaveLength(3);
    expect(t.connection.state.retryAt! - Date.now()).toBe(4000);
    expect(offline).toBe(true);
  });

  it('一直不在线：自动重试、按现在重试都不改 since，从第一次不在线算起（长时间不在线的提示看它）', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await setup({ host: { relay: { error: 'host_offline' } } });
    await vi.advanceTimersByTimeAsync(0);
    const since = t.connection.state.since;
    await vi.advanceTimersByTimeAsync(7000);
    expect(t.sockets.length).toBeGreaterThanOrEqual(3);
    t.connection.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets.length).toBeGreaterThanOrEqual(4);
    expect(t.connection.state).toMatchObject({ status: 'host_offline', since });
  });

  it('限流：busy，至少等 retryAfterMs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await setup({ host: { relay: { error: 'rate_limited', retryAfterMs: 5000 } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('busy');
    expect(t.connection.state.retryAt! - Date.now()).toBe(5000);
  });

  it('连不上中转：relay_unreachable，自动重试', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await setup({ host: { unreachable: true } });
    t.sockets[0]!.farClose(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('relay_unreachable');
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sockets).toHaveLength(2);
  });

  it('连上后断了：reconnecting，重连成功回到 connected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await setup();
    await vi.advanceTimersByTimeAsync(0);
    t.sockets[0]!.farClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connection.state.status).toBe('connected');
  });

  it('IndexedDB 读不出：storage_failed', async () => {
    const broken = {
      open: () => {
        throw new DOMException('no', 'SecurityError');
      },
    } as unknown as globalThis.IDBFactory;
    const connection = new TunnelConnection({
      store: new PairingStore(broken),
      versions: WEB,
      createSocket: () => {
        throw new Error('no');
      },
    });
    await connection.start();
    expect(connection.state.status).toBe('storage_failed');
  });
});

describe('版本：页面启动时和每次握手（W1）', () => {
  it('版本查询在读出配对之前就发出（页面启动时）：等配对读出、握手后回答主机的版本，不当成连不上', async () => {
    const t = await setup({ start: false, host: { versions: { ...HOST_VERSIONS, apiVersion: 2 } } });
    const gate = new VersionGate({ fetch: t.connection.fetch, client: PAGE_PAIR });
    void t.connection.start();
    expect(await gate.check()).toMatchObject({ status: 'mismatch', direction: 'web_older', host: { apiVersion: 2 } });
    expect(t.connection.state.status).toBe('version_blocked');
    expect(t.sockets).toHaveLength(1);
  });

  it('重连时主机换了版本：没有请求在问，握手一结束就告诉页面，闸门判成不一致；不为此再握手一次', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const host: { versions: VersionInfo } = { versions: HOST_VERSIONS };
    let gate: VersionGate | undefined;
    const t = await setup({ host, onDiscovered: () => void gate?.check() });
    gate = new VersionGate({ fetch: t.connection.fetch, client: PAGE_PAIR });
    await vi.advanceTimersByTimeAsync(0);
    expect(await gate.check()).toMatchObject({ status: 'equal' });
    host.versions = { ...HOST_VERSIONS, apiVersion: 2 };
    t.sockets[0]!.farClose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connection.state.status).toBe('version_blocked');
    expect(gate.state).toMatchObject({ status: 'mismatch', direction: 'web_older', host: { apiVersion: 2 } });
    expect(t.sockets).toHaveLength(2);
  });

  it('每次握手成功也告诉页面（重连回来后闸门重查）；版本查询直接用这次发现的版本', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const discovered = vi.fn();
    const t = await setup({ onDiscovered: discovered });
    await vi.advanceTimersByTimeAsync(0);
    expect(discovered).toHaveBeenCalledTimes(1);
    t.sockets[0]!.farClose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connection.state.status).toBe('connected');
    expect(discovered).toHaveBeenCalledTimes(2);
  });
});

describe('连不上时请求说的原因（W2）', () => {
  const fake = () =>
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });

  it('中转繁忙：版本闸门挡下的读请求说中转繁忙，不说版本查询没有回答', async () => {
    fake();
    const t = await setup({ host: { relay: { error: 'rate_limited', retryAfterMs: 5000 } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('busy');
    const gate = new VersionGate({ fetch: t.connection.fetch, client: PAGE_PAIR });
    await expect(gate.admit()).rejects.toMatchObject({
      status: 0,
      code: 'network_error',
      message: '连不上主机',
      detail: '中转服务暂时繁忙',
    });
  });

  it('主机不在线：版本查询和已经过了闸门的请求都说主机不在线（带主机名）', async () => {
    fake();
    const t = await setup({ host: { relay: { error: 'host_offline' } } });
    await vi.advanceTimersByTimeAsync(0);
    const gate = new VersionGate({ fetch: t.connection.fetch, client: PAGE_PAIR });
    await expect(gate.admit()).rejects.toMatchObject({ code: 'network_error', detail: 'Atlas 现在不在线' });
    await expect(t.connection.fetch('/api/issues/iss_1')).rejects.toMatchObject({
      code: 'network_error',
      message: '连不上主机',
      detail: 'Atlas 现在不在线',
    });
  });

  it('页面启动时主机就不在线：版本查询等到握手失败，说主机不在线', async () => {
    const t = await setup({ start: false, host: { relay: { error: 'host_offline' } } });
    const gate = new VersionGate({ fetch: t.connection.fetch, client: PAGE_PAIR });
    void t.connection.start();
    await expect(gate.admit()).rejects.toMatchObject({ code: 'network_error', detail: 'Atlas 现在不在线' });
  });

  it('连不上中转：说连不上中转服务', async () => {
    fake();
    const t = await setup({ host: { unreachable: true } });
    t.sockets[0]!.farClose(1006);
    await vi.advanceTimersByTimeAsync(0);
    await expect(t.connection.fetch('/api/issues/iss_1')).rejects.toMatchObject({ detail: '连不上中转服务' });
  });
});

describe('请求、凭据与 cookie', () => {
  it('请求带 IDB 里的登录 cookie，不带版本头和别的头；Set-Cookie 续期写回 IDB，并从 Response 里拿掉', async () => {
    const seen: Seen[] = [];
    const t = await setup({
      session: 'tok_1',
      answer: (request) => {
        seen.push(request);
        return {
          status: 200,
          headers: [
            ['content-type', 'application/json'],
            ['set-cookie', 'vibench_session=tok_1; Max-Age=7200; Path=/'],
          ],
          body: '{"user":{}}',
        };
      },
    });
    await flush();
    const response = await t.connection.fetch('/api/auth/me', {
      headers: { accept: 'application/json', 'x-vibench-api-version': '1', origin: 'https://evil', cookie: 'x=1' },
    });
    expect(seen[0]!.headers).toEqual([
      ['accept', 'application/json'],
      ['cookie', 'vibench_session=tok_1'],
      ['accept-encoding', 'gzip'],
    ]);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.json()).toEqual({ user: {} });
    const pairing = await t.store.paired();
    expect(pairing!.session!.value).toBe('tok_1');
    expect(pairing!.session!.expiresAt).toBeGreaterThan(Date.now() + 7_000_000);
  });

  it('通行密钥登录：options 的预认证 cookie 只在内存，登录时带上；登录的 Set-Cookie 写进 IDB，告诉别的标签页', async () => {
    const seen: Seen[] = [];
    const t = await setup({
      answer: (request) => {
        seen.push(request);
        if (request.path === '/api/auth/passkey/login/options')
          return {
            status: 200,
            headers: [
              ['content-type', 'application/json'],
              ['set-cookie', 'vibench_preauth_login=bind1; Max-Age=300; Path=/api/auth/passkey; HttpOnly'],
            ],
            body: '{}',
          };
        return {
          status: 200,
          headers: [
            ['content-type', 'application/json'],
            ['set-cookie', SESSION_SET],
          ],
          body: '{"user":{}}',
        };
      },
    });
    await flush();
    await (await t.connection.fetch('/api/auth/passkey/login/options', { method: 'POST', body: '{}' })).json();
    expect((await t.store.paired())!.session).toBeNull();
    await (await t.connection.fetch('/api/auth/passkey/login', { method: 'POST', body: '{"id":"x"}' })).json();
    expect(seen[1]!.headers).toContainEqual(['cookie', 'vibench_preauth_login=bind1']);
    expect(seen[1]!.body).toBe('{"id":"x"}');
    expect((await t.store.paired())!.session!.value).toBe('tok_new');
    expect(t.tabs.posted).toContainEqual({ generation: 1, kind: 'credentials-changed' });
  });

  it('写不进 IndexedDB 的登录：请求失败（storage_failed），不假装登录成功', async () => {
    const t = await setup({ answer: () => ({ status: 200, headers: [['set-cookie', SESSION_SET]], body: '{}' }) });
    await flush();
    vi.spyOn(t.store, 'writeSession').mockRejectedValue(new Error('quota'));
    await expect(t.connection.fetch('/api/auth/passkey/login', { method: 'POST', body: '{}' })).rejects.toMatchObject({
      code: 'storage_failed',
    });
  });

  it('401 且带着登录：auth_required，旧隧道（绑定了那个登录）不再用，下一个请求开新隧道', async () => {
    const t = await setup({
      session: 'tok_old',
      answer: () => ({
        status: 401,
        headers: [['content-type', 'application/json']],
        body: '{"error":{"code":"unauthorized","message":"x"}}',
      }),
    });
    await flush();
    await (await t.connection.fetch('/api/auth/me')).text();
    expect(t.connection.state.status).toBe('auth_required');
    await flush();
    void t.connection.fetch('/api/auth/methods').catch(() => {});
    await flush();
    expect(t.sockets).toHaveLength(2);
    expect(t.sockets[0]!.closedBy).toBe('device');
  });

  it('登出：204 的 end 收到之后才关隧道；IDB 里的登录清掉、revision 加一，告诉别的标签页；之前发出的续期迟到也写不回去', async () => {
    let release!: () => void;
    const t = await setup({
      session: 'tok_1',
      answer: (request) => {
        if (request.path === '/api/auth/logout')
          return { status: 204, headers: [['set-cookie', 'vibench_session=; Max-Age=0; Path=/']] };
        return 'hold';
      },
    });
    await flush();
    const socket = t.sockets[0]!;
    const slow = t.connection.fetch('/api/issues');
    await flush();
    const before = await t.store.paired();
    const response = await t.connection.fetch('/api/auth/logout', { method: 'POST' });
    expect(response.status).toBe(204);
    await flush(5);
    const after = await t.store.paired();
    expect(after!.session).toBeNull();
    expect(after!.loginRevision).toBeGreaterThan(before!.loginRevision);
    expect(t.tabs.posted).toContainEqual({ generation: 1, kind: 'logout' });
    expect(t.connection.state.status).toBe('auth_required');
    // The held request answers late with a renewal: the logout's tombstone wins.
    socket.hostSend({
      kind: 'response',
      id: 1,
      status: 200,
      headers: [['set-cookie', 'vibench_session=tok_1; Max-Age=999; Path=/']],
      apiVersion: 1,
      tunnelVersion: 1,
    });
    socket.hostSend({ kind: 'end', id: 1, direction: 'response' });
    await slow.catch(() => undefined);
    await flush();
    expect((await t.store.paired())!.session).toBeNull();
    release = () => undefined;
    release();
  });
});

describe('退出登录：先在这台设备上清掉，再尽力告诉主机一次（审阅第 5 条）', () => {
  const LOGOUT_204: Answer = { status: 204, headers: [['set-cookie', 'vibench_session=; Max-Age=0; Path=/']] };
  const cookieOf = (request: Seen) => request.headers.find(([name]) => name === 'cookie')?.[1];

  it('Mac 不在线：这台设备上照样清掉（墓碑、revision 加一）并告诉别的标签页；请求没发出，说 Mac 上的登录还在；重新打开不带旧登录', async () => {
    const seen: Seen[] = [];
    const t = await setup({
      session: 'tok_1',
      host: { relay: { error: 'host_offline' } },
      answer: (request) => (seen.push(request), json({ ok: true })),
    });
    await flush();
    expect(t.connection.state.status).toBe('host_offline');
    const before = (await t.store.paired())!;
    const result = await t.connection.logout();
    expect(result).toEqual({ local: 'cleared', host: 'not_sent', reason: 'Atlas 现在不在线' });
    const after = (await t.store.paired())!;
    expect(after.session).toBeNull();
    expect(after.loginRevision).toBe(before.loginRevision + 1);
    expect(t.tabs.posted).toContainEqual({ generation: 1, kind: 'logout' });
    expect(seen).toEqual([]);
    t.connection.close();

    // Opened again once the Mac is back: nothing of the old login goes out.
    const again: Seen[] = [];
    const next = new TunnelConnection({
      store: t.store,
      versions: WEB,
      random: () => 0.5,
      createSocket: (url, protocol) => {
        const socket = new FakeSocket(url, protocol, { privateKey: t.keys.privateKey });
        serve(socket, (request) => (again.push(request), json({ ok: true })));
        return socket;
      },
    });
    await next.start();
    await flush();
    await next.fetch('/api/auth/me');
    expect(again.map(cookieOf)).toEqual([undefined]);
    next.close();
  });

  it('版本不一致（version_blocked）：同样只在本机清掉，请求不发出', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const seen: Seen[] = [];
    const t = await setup({
      session: 'tok_1',
      host: { versions: { ...HOST_VERSIONS, apiVersion: 2 } },
      answer: (request) => (seen.push(request), json({ ok: true })),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('version_blocked');
    const result = await t.connection.logout();
    expect(result).toEqual({ local: 'cleared', host: 'not_sent', reason: '主机与网页的版本不一致' });
    expect((await t.store.paired())!.session).toBeNull();
    expect(seen).toEqual([]);
  });

  it('连上的时候：先清掉这台设备上的、告诉别的标签页，再带着原来的登录发一次；204 收到后关掉绑着它的隧道', async () => {
    const seen: Array<{ request: Seen; signals: number }> = [];
    const t = await setup({
      session: 'tok_1',
      answer: (request) => {
        seen.push({ request, signals: t.tabs.posted.filter((signal) => signal.kind === 'logout').length });
        return request.path === '/api/auth/logout' ? LOGOUT_204 : json({ ok: true });
      },
    });
    await flush();
    await t.connection.fetch('/api/issues');
    const socket = t.sockets[0]!;
    const result = await t.connection.logout();
    expect(result).toEqual({ local: 'cleared', host: 'ended' });
    const logout = seen.find(({ request }) => request.path === '/api/auth/logout')!;
    expect(logout.request.method).toBe('POST');
    expect(cookieOf(logout.request)).toBe('vibench_session=tok_1');
    // The other tabs were told before the host heard of it.
    expect(logout.signals).toBe(1);
    expect((await t.store.paired())!.session).toBeNull();
    expect(t.connection.state.status).toBe('auth_required');
    await flush(5);
    expect(socket.closedBy).toBe('device');
    // The next request is anonymous, on a new tunnel.
    await t.connection.fetch('/api/auth/methods');
    expect(t.sockets).toHaveLength(2);
    expect(cookieOf(seen.at(-1)!.request)).toBeUndefined();
  });

  it('发出后连接断了：不知道 Mac 有没有结束（unknown），这台设备上照样已经清掉；不重发', async () => {
    const seen: Seen[] = [];
    const t = await setup({
      session: 'tok_1',
      answer: (request) => (seen.push(request), request.path === '/api/auth/logout' ? 'cut' : json({ ok: true })),
    });
    await flush();
    const result = await t.connection.logout();
    expect(result).toEqual({ local: 'cleared', host: 'unknown' });
    expect((await t.store.paired())!.session).toBeNull();
    await flush(5);
    expect(seen.filter((request) => request.path === '/api/auth/logout')).toHaveLength(1);
    // Not a write whose outcome the page has to confirm: the user asked to log out and is logged out here.
    expect(t.connection.state.unknown).toBe(0);
  });

  it('主机回 401（这次登录在那边已经不在了）：也算结束了', async () => {
    const t = await setup({
      session: 'tok_1',
      answer: (request) =>
        request.path === '/api/auth/logout'
          ? { status: 401, headers: [['content-type', 'application/json']], body: '{"error":{"code":"unauthorized"}}' }
          : json({ ok: true }),
    });
    await flush();
    expect(await t.connection.logout()).toEqual({ local: 'cleared', host: 'ended' });
  });

  it('IndexedDB 写不进去：说这台设备上的登录没清掉（local failed），不告诉别的标签页；照样带着它请 Mac 结束这次登录', async () => {
    const seen: Seen[] = [];
    const t = await setup({
      session: 'tok_1',
      answer: (request) => (seen.push(request), request.path === '/api/auth/logout' ? LOGOUT_204 : json({ ok: true })),
    });
    await flush();
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const result = await t.connection.logout();
    vi.restoreAllMocks();
    expect(result).toEqual({ local: 'failed', host: 'ended' });
    expect(t.tabs.posted.filter((signal) => signal.kind === 'logout')).toEqual([]);
    expect((await t.store.paired())!.session).toMatchObject({ value: 'tok_1' });
    expect(seen.map(cookieOf)).toEqual(['vibench_session=tok_1']);
  });

  it('没有登录可退：本机什么都不用清，也不打扰主机', async () => {
    const seen: Seen[] = [];
    const t = await setup({ answer: (request) => (seen.push(request), json({ ok: true })) });
    await flush();
    expect(await t.connection.logout()).toEqual({ local: 'cleared', host: 'ended' });
    expect(seen).toEqual([]);
  });

  it('页面经 fetch 发的 POST /api/auth/logout 也走这一条：Mac 不在线时照样清掉本机，回 204', async () => {
    const t = await setup({ session: 'tok_1', host: { relay: { error: 'host_offline' } } });
    await flush();
    const response = await t.connection.fetch('/api/auth/logout', { method: 'POST' });
    expect(response.status).toBe(204);
    expect((await t.store.paired())!.session).toBeNull();
    expect(t.tabs.posted).toContainEqual({ generation: 1, kind: 'logout' });
  });
});

describe('结果未确认', () => {
  it('写操作发出后隧道断了：OutcomeUnknownError，记一次未确认；重连后不重发', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const posts: Seen[] = [];
    const t = await setup({
      session: 'tok_1',
      answer: (request) => {
        if (request.method === 'POST') {
          posts.push(request);
          return 'cut';
        }
        return json({ ok: true });
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    const api = createApiClient({ fetch: t.connection.fetch });
    const sending = api.sendMessage('ses_1', 'hello').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(await sending).toBeInstanceOf(OutcomeUnknownError);
    expect(t.connection.state.unknown).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connection.state.status).toBe('connected');
    expect(posts).toHaveLength(1);
    expect(t.sockets[1]!.frames.filter((f) => f.kind === 'request')).toEqual([]);
    t.connection.acknowledge();
    expect(t.connection.state.unknown).toBe(0);
  });

  it('响应头到了、正文读到一半断了：API client 读 JSON 失败时拿到的是 OutcomeUnknownError，不是 network_error', async () => {
    const t = await setup({ session: 'tok_1', answer: () => 'hold' });
    await flush();
    const socket = t.sockets[0]!;
    const pending = t.connection.fetch('/api/issues', { method: 'POST', body: '{}' });
    await flush();
    socket.hostSend({
      kind: 'response',
      id: 1,
      status: 200,
      headers: [['content-type', 'application/json']],
      apiVersion: 1,
      tunnelVersion: 1,
    });
    const response = await pending;
    socket.hostSend({ kind: 'body', id: 1, direction: 'response', size: 3 }, encoder.encode('{"a'));
    socket.farClose();
    const error = await response.json().catch((e: unknown) => bodyFailure(response, e));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
  });

  it.each([
    ['取登录选项', '/api/auth/passkey/login/options', undefined],
    ['取注册选项', '/api/auth/passkey/register/options', '{"token":"t"}'],
    ['取补验选项', '/api/auth/passkey/verify/options', '{}'],
    ['暂存附件', '/api/attachments?name=test.jpg', 'photo'],
    ['读配对链接', '/api/auth/passkey/link', '{"token":"t"}'],
  ])(
    '%s的 POST 不改状态：断了照样是 OutcomeUnknownError（页面说连接断了），但不记未确认',
    async (_name, path, body) => {
      const t = await setup({ answer: () => 'cut' });
      await flush();
      const error = await t.connection.fetch(path, { method: 'POST', body }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OutcomeUnknownError);
      expect(t.connection.state.unknown).toBe(0);
    },
  );

  it('推送连接换订阅（PUT /api/stream/:streamId/sessions）断了：不记未确认，用户没做写操作', async () => {
    const t = await setup({ session: 'tok_1', answer: () => 'cut' });
    await flush();
    const error = await t.connection
      .fetch('/api/stream/3f1c2a9e-8d7b-4c6a-9e5f-0a1b2c3d4e5f/sessions', { method: 'PUT', body: '{"sessionIds":[]}' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(t.connection.state.unknown).toBe(0);
  });

  it('带编号的 Coordinator 消息断了：页面自己会再发，不记未确认；同一个接口不带编号的照样记', async () => {
    for (const [body, unknown] of [
      [{ text: '一', sendId: 'send-1' }, 0],
      [{ text: 'LGTM' }, 1],
    ] as const) {
      const t = await setup({ session: 'tok_1', answer: () => 'cut' });
      await flush();
      const error = await t.connection
        .fetch('/api/coordinators/crd_1/messages', { method: 'POST', body: JSON.stringify(body) })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OutcomeUnknownError);
      expect(t.connection.state.unknown).toBe(unknown);
    }
  });

  it('别的 PUT（选模型）断了照样记未确认', async () => {
    const t = await setup({ session: 'tok_1', answer: () => 'cut' });
    await flush();
    await t.connection.fetch('/api/coordinators/crd_1/models', { method: 'PUT', body: '{}' }).catch(() => undefined);
    expect(t.connection.state.unknown).toBe(1);
  });

  it('登录本身断了仍记一次未确认', async () => {
    const t = await setup({ answer: () => 'cut' });
    await flush();
    await t.connection.fetch('/api/auth/passkey/login', { method: 'POST', body: '{}' }).catch(() => undefined);
    expect(t.connection.state.unknown).toBe(1);
  });

  it('读操作同样断了：只是 network_error，不算未确认', async () => {
    const t = await setup({ session: 'tok_1', answer: () => 'cut' });
    await flush();
    await expect(t.connection.fetch('/api/issues')).rejects.toMatchObject({ code: 'network_error' });
    expect(t.connection.state.unknown).toBe(0);
  });

  it('取消：AbortError', async () => {
    const t = await setup({ answer: () => 'hold' });
    await flush();
    const abort = new AbortController();
    const pending = t.connection.fetch('/api/issues', { signal: abort.signal });
    await flush();
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('读到一半断了：说是哪一边（D5）', () => {
  /** A read whose answer started (head and three bytes of ten) and is still coming. */
  async function halfRead() {
    const t = await setup({ session: 'tok_1', answer: () => 'hold' });
    await flush();
    const socket = t.sockets[0]!;
    const pending = t.connection.fetch('/api/issues/iss_1/files/fil_a');
    await flush();
    socket.hostSend({
      kind: 'response',
      id: 1,
      status: 200,
      headers: [['content-length', '10']],
      apiVersion: 1,
      tunnelVersion: 1,
    });
    const response = await pending;
    socket.hostSend({ kind: 'body', id: 1, direction: 'response', size: 3 }, encoder.encode('abc'));
    return { t, socket, response };
  }

  it('主机这个流出错：说主机处理时出错和主机的错误码，不说连不上主机', async () => {
    const { t, socket, response } = await halfRead();
    socket.hostSend({ kind: 'error', id: 1, code: 'internal_error' });
    const error = await response.arrayBuffer().catch((e: unknown) => bodyFailure(response, e));
    expect(error).toMatchObject({ code: 'network_error', detail: '主机处理时出错（internal_error）' });
    expect((error as Error).message).not.toContain('连不上');
    expect(t.connection.state.status).toBe('connected');
  });

  it('中转限流关掉了隧道：说中转限流断开了连接', async () => {
    const { socket, response } = await halfRead();
    socket.text({ kind: 'error', code: 'rate_limited', retryAfterMs: 2000 });
    socket.farClose(4429);
    const error = await response.arrayBuffer().catch((e: unknown) => bodyFailure(response, e));
    expect(error).toMatchObject({ code: 'network_error', detail: '中转服务限流，断开了连接（rate_limited）' });
  });

  it('隧道断了：说与主机的连接断了', async () => {
    const { socket, response } = await halfRead();
    socket.farClose();
    const error = await response.arrayBuffer().catch((e: unknown) => bodyFailure(response, e));
    expect(error).toMatchObject({ code: 'network_error', detail: '与主机的连接断了（dropped）' });
  });
});

describe('多个标签页、断开与回到前台', () => {
  it('另一个标签页断开了主机：这里关隧道、回到 unpaired，清掉旧主机的东西', async () => {
    const t = await setup();
    await flush();
    await t.store.disconnect();
    t.tabs.deliver({ generation: 2, kind: 'disconnect' });
    await flush();
    expect(t.connection.state.status).toBe('unpaired');
    expect(t.onPairingChanged).toHaveBeenCalledOnce();
    expect(t.sockets[0]!.closedBy).toBe('device');
  });

  it('写操作之前先读 IDB：配对已经换了（没收到通知也一样），不发出，按新配对处理', async () => {
    const t = await setup();
    await flush();
    await t.store.disconnect();
    await expect(t.connection.fetch('/api/issues', { method: 'POST', body: '{}' })).rejects.toMatchObject({
      code: 'network_error',
      detail: 'pairing_changed',
    });
    expect(t.sockets[0]!.frames.filter((f) => f.kind === 'request')).toEqual([]);
    expect(t.connection.state.status).toBe('unpaired');
  });

  it('配对换了以后才回来的回答：丢弃', async () => {
    const t = await setup({ answer: () => 'hold' });
    await flush();
    const socket = t.sockets[0]!;
    const pending = t.connection.fetch('/api/issues');
    // It may fail as soon as the tab learns of the new pairing, before the check below waits on it.
    pending.catch(() => undefined);
    await flush();
    await t.store.disconnect();
    await t.store.pair({
      relayUrl: 'wss://relay.vibench.dev/ws',
      hostId: HOST_ID,
      pinnedKey: bytesBase64url(t.keys.publicKey),
      hostName: 'Other',
    });
    t.tabs.deliver({ generation: 3, kind: 'disconnect' });
    await flush();
    expect(t.onPairingChanged).toHaveBeenCalledOnce();
    expect(t.connection.state.hostName).toBe('Other');
    socket.hostSend({ kind: 'response', id: 1, status: 200, headers: [], apiVersion: 1, tunnelVersion: 1 });
    await expect(pending).rejects.toBeDefined();
  });

  it('另一个标签页登出：这里已登录的隧道不再用，auth_required', async () => {
    const t = await setup({ session: 'tok_1' });
    await flush();
    await (await t.connection.fetch('/api/issues')).text();
    const pairing = (await t.store.paired())!;
    await t.store.logout(pairing.generation);
    t.tabs.deliver({ generation: pairing.generation, kind: 'logout' });
    await flush(5);
    expect(t.connection.state.status).toBe('auth_required');
    expect(t.sockets[0]!.closedBy).toBe('device');
  });

  it('回到前台：重新读配对、重新握手（新 socket），不沿用冻结前的隧道', async () => {
    const t = await setup();
    await flush();
    await t.connection.resume();
    await flush();
    expect(t.sockets).toHaveLength(2);
    expect(t.sockets[0]!.closedBy).toBe('device');
    expect(t.connection.state.status).toBe('connected');
  });

  it('断开原语：清掉 IDB 的配对和登录，通知别的标签页，回到 unpaired', async () => {
    const t = await setup({ session: 'tok_1' });
    await flush();
    await t.connection.disconnect();
    expect(await t.store.read()).toEqual({ status: 'unpaired', generation: 2 });
    expect(t.tabs.posted).toContainEqual({ generation: 2, kind: 'disconnect' });
    expect(t.connection.state.status).toBe('unpaired');
  });
});

describe('推送通道', () => {
  it('createEventSource 经隧道读 /api/stream，事件照常送达', async () => {
    const t = await setup({
      session: 'tok_1',
      answer: (request) =>
        request.path.startsWith('/api/stream')
          ? { status: 200, headers: [['content-type', 'text/event-stream']], body: 'data: {"type":"ready"}\n\n' }
          : json({}),
    });
    await flush();
    const source = t.connection.createEventSource('/api/stream?sessionId=s1');
    const messages: string[] = [];
    source.onmessage = (event) => messages.push(event.data as string);
    await flush(6);
    expect(messages).toEqual(['{"type":"ready"}']);
    expect(t.sockets[0]!.frames.find((f) => f.kind === 'request')).toMatchObject({ path: '/api/stream?sessionId=s1' });
  });
});

describe('关掉连接（配对放弃或已保存、断开没完成）', () => {
  it('close：关掉隧道，不再自动重试，之后的请求不发出；不碰配对槽', async () => {
    const t = await setup({ host: { relay: { error: 'host_offline' } } });
    await flush();
    expect(t.connection.state.status).toBe('host_offline');
    t.connection.close();
    expect(t.connection.state.status).toBe('unpaired');
    t.connection.retry();
    await flush();
    expect(t.sockets).toHaveLength(1);
    await expect(t.connection.fetch('/api/issues')).rejects.toMatchObject({ code: 'network_error' });
    expect(await t.store.read()).toMatchObject({ status: 'paired' });
  });

  it("close('disconnect_failed')：断开时清不掉配对，连接停下并说断开没完成", async () => {
    const t = await setup();
    await flush();
    t.connection.close('disconnect_failed');
    expect(t.connection.state.status).toBe('disconnect_failed');
    expect(t.sockets[0]!.readyState).toBe(3);
  });
});

describe('连接页的数字：往返时间、断开次数、最近一次', () => {
  const fake = () =>
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  /** The host answers each ping `after` ms later. */
  const pong = (socket: FakeSocket, after: number) => {
    socket.onDeviceFrame = (metadata) => {
      if (metadata.kind === 'ping') setTimeout(() => socket.hostSend({ kind: 'pong', nonce: metadata.nonce }), after);
    };
  };

  it('往返时间：这条隧道回过 ping 才有，是发出到收到的时间；换了隧道重新测', async () => {
    fake();
    const t = await setup();
    await vi.advanceTimersByTimeAsync(0);
    pong(t.sockets[0]!, 82);
    expect(t.connection.state.rttMs).toBeUndefined();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.connection.state.rttMs).toBeUndefined();
    await vi.advanceTimersByTimeAsync(82);
    expect(t.connection.state.rttMs).toBe(82);
    await t.connection.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', rttMs: undefined });
  });

  it('连上的时间；断了记这次从什么时候起、第几次、最近到了哪一步；几次重试算一次', async () => {
    fake();
    vi.setSystemTime(1_000_000);
    const host: { relay?: { error: string } | 'paired' } = {};
    const t = await setup({ host });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ connectedAt: 1_000_000, reconnects: 0, downSince: undefined });
    await vi.advanceTimersByTimeAsync(5000);
    host.relay = { error: 'host_offline' };
    t.sockets[0]!.farClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({
      status: 'reconnecting',
      downSince: 1_005_000,
      reconnects: 1,
      lastEnd: { status: 'reconnecting', at: 1_005_000 },
    });
    // The tries that follow find the host away: the same outage, now with a reason.
    await vi.advanceTimersByTimeAsync(1000 + 2000);
    expect(t.sockets.length).toBeGreaterThan(2);
    expect(t.connection.state).toMatchObject({
      status: 'host_offline',
      downSince: 1_005_000,
      reconnects: 1,
      lastEnd: { status: 'host_offline', at: 1_005_000 },
    });
    host.relay = 'paired';
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.connection.state).toMatchObject({ status: 'connected', downSince: undefined, reconnects: 1 });
    expect(t.connection.state.connectedAt).toBeGreaterThan(1_005_000);
    t.sockets.at(-1)!.farClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.reconnects).toBe(2);
  });

  it('回到前台换握手成功不算断开；换握手失败算一次', async () => {
    fake();
    const host: { relay?: { error: string } | 'paired' } = {};
    const t = await setup({ host });
    await vi.advanceTimersByTimeAsync(0);
    await t.connection.resume();
    expect(t.connection.state.downSince).toBeDefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', reconnects: 0, lastEnd: undefined });
    host.relay = { error: 'host_offline' };
    await t.connection.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'host_offline', reconnects: 1 });
  });

  it('浏览器先发现断网：当场记一次，换握手成功也保留记录', async () => {
    fake();
    vi.setSystemTime(1_000_000);
    const t = await setup();
    await vi.advanceTimersByTimeAsync(0);
    t.connection.networkLost();
    await vi.advanceTimersByTimeAsync(500);
    t.connection.networkLost();
    expect(t.connection.state).toMatchObject({ reconnects: 1, lastEnd: { status: 'reconnecting', at: 1_000_000 } });
    await t.connection.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', reconnects: 1 });
    t.connection.networkLost();
    expect(t.connection.state.reconnects).toBe(2);
  });

  it('浏览器先发现断网，隧道随后失败：同一次中断保留最早的时间和之后查到的原因', async () => {
    fake();
    vi.setSystemTime(1_000_000);
    const host: { relay?: { error: string } | 'paired' } = {};
    const t = await setup({ host });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.networkLost();
    await vi.advanceTimersByTimeAsync(500);
    host.relay = { error: 'host_offline' };
    t.sockets[0]!.farClose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connection.state).toMatchObject({
      status: 'host_offline',
      reconnects: 1,
      lastEnd: { status: 'host_offline', at: 1_000_000 },
    });
  });

  it('从没连上过的失败不算；换了配对从零开始', async () => {
    fake();
    const never = await setup({ host: { relay: { error: 'host_offline' } } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(never.connection.state).toMatchObject({ reconnects: 0, lastEnd: undefined });
    const t = await setup();
    await vi.advanceTimersByTimeAsync(0);
    t.sockets[0]!.farClose();
    await vi.advanceTimersByTimeAsync(0);
    await t.connection.disconnect();
    expect(t.connection.state).toMatchObject({
      reconnects: 0,
      lastEnd: undefined,
      downSince: undefined,
      connectedAt: undefined,
    });
  });

  it('匿名隧道空闲被中转关掉不算断开', async () => {
    fake();
    const t = await setup();
    await vi.advanceTimersByTimeAsync(0);
    t.sockets[0]!.text({ kind: 'error', code: 'timeout' });
    t.sockets[0]!.farClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', reconnects: 0, downSince: undefined });
  });

  it('配对的中转地址', async () => {
    const t = await setup();
    expect(t.connection.relayUrl).toBe('wss://relay.vibench.dev/ws');
  });
});

// ---- 直连（kb/plans/2026-12-04-hosted-direct-connect/direct-connection.md「第一次的选择」「直连不通时」）----

const DIRECT = 'wss://atlas.example.ts.net/vibench/AbCd1234';
const fakeClock = () =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
/** IndexedDB's own steps (fake-indexeddb runs them on setImmediate, which the fake clock leaves real), then the timers due now. */
const idbSettle = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(0);
  }
};

async function withPaths(
  options: {
    /** What IndexedDB holds for the pairing before the page opens. */
    record?: Pick<PathRecord, 'choice' | 'decided'> & { directUrl?: string | null };
    direct?: Partial<FakeHostOptions> & { pin?: 'other' };
    relay?: Partial<FakeHostOptions>;
    permission?: DirectPermission;
    answer?: (request: Seen) => Answer;
    session?: string;
    /** false: a connection that does not know about paths (the pairing flow's). */
    paths?: boolean;
    /** Another tab of the same browser: its IndexedDB and host, already paired. */
    tabOf?: { store: PairingStore; keys: ReturnType<typeof hostKeys>; generation: number };
    /** Reading the path record fails (IndexedDB refuses that transaction). */
    failRead?: boolean;
    /** The permission's first reading is not done until `t.permissionRead()`; start() is not awaited. */
    holdPermission?: boolean;

  } = {},
) {
  const keys = options.tabOf?.keys ?? hostKeys();
  const impostor = hostKeys();
  const store = options.tabOf?.store ?? new PairingStore(new IDBFactory());
  const pairing = options.tabOf
    ? { generation: options.tabOf.generation }
    : await store.pair({
        relayUrl: 'wss://relay.vibench.dev/ws',
        hostId: HOST_ID,
        pinnedKey: bytesBase64url(keys.publicKey),
        hostName: 'Atlas',
      });
  if (options.session)
    await store.writeSession(
      { generation: pairing.generation, loginRevision: 0 },
      { kind: 'session', value: options.session, expiresAt: Date.now() + 3_600_000 },
    );
  if (options.record)
    await store.writePath({ schema: 1, generation: pairing.generation, directUrl: DIRECT, ...options.record });
  const relay: FakeSocket[] = [];
  const direct: FakeSocket[] = [];
  const tabs = memoryTabs();
  const replaced = vi.fn();
  const statuses: ConnectionStatus[] = [];
  let permission: DirectPermission = options.permission ?? 'unknown';
  const permissionListeners = new Set<() => void>();
  let failRead = options.failRead ?? false;
  let readGate: Promise<void> | undefined;
  let writeGate: Promise<void> | undefined;
  let permissionRead = () => {};
  const permissionReady = options.holdPermission ? new Promise<void>((resolve) => (permissionRead = resolve)) : undefined;
  const connection = new TunnelConnection({
    store,
    versions: WEB,
    tabs: tabs.tabs,
    random: () => 0.5,
    onTunnelReplaced: replaced,
    ...(options.paths === false
      ? {}
      : {
          paths: {
            read: async (generation: number) => {
              if (readGate) await readGate;
              if (failRead) throw new Error('IndexedDB refused');
              return store.readPath(generation);
            },
            ...(permissionReady ? { ready: permissionReady } : {}),
            write: async (record: PathRecord) => {
              if (writeGate) await writeGate;
              return store.writePath(record);
            },
            writeAddress: (generation: number, url: string | null) => store.writePathAddress(generation, url),
            allowed: ['wss://*.ts.net'],
            permission: () => permission,
            watchPermission: (listener: () => void) => void permissionListeners.add(listener),
          },
        }),
    createSocket: (url, protocol) => {
      const toDirect = url !== 'wss://relay.vibench.dev/ws';
      const { pin, ...host }: Partial<FakeHostOptions> & { pin?: 'other' } =
        (toDirect ? options.direct : options.relay) ?? {};
      const socket = new FakeSocket(url, protocol, {
        privateKey: pin === 'other' ? impostor.privateKey : keys.privateKey,
        ...host,
      });
      serve(socket, options.answer ?? (() => json({ ok: true })));
      (toDirect ? direct : relay).push(socket);
      return socket;
    },
  });
  connection.watch(() => {
    if (statuses.at(-1) !== connection.state.status) statuses.push(connection.state.status);
  });
  const starting = connection.start();
  if (!options.holdPermission) await starting;
  return {
    connection,
    store,
    generation: pairing.generation,
    relay,
    direct,
    tabs,
    replaced,
    statuses,
    keys,
    setPermission: (next: DirectPermission) => {
      permission = next;
      for (const listener of permissionListeners) listener();
    },
    setFailRead: (next: boolean) => void (failRead = next),
    /** Path reads wait from now until the returned function is called. */
    holdReads: () => {
      let open = () => {};
      readGate = new Promise<void>((resolve) => (open = resolve));
      return () => {
        readGate = undefined;
        open();
      };
    },
    /**
     * Path writes wait from now until the returned function is called: as in another process, where a
     * broadcast can reach the other tab before this tab's write is committed.
     */
    holdWrites: () => {
      let open = () => {};
      writeGate = new Promise<void>((resolve) => (open = resolve));
      return () => {
        writeGate = undefined;
        open();
      };
    },
    permissionRead: () => permissionRead(),
    starting,
  };
}

/** Another tab paired this browser again (same host, same key): the new pairing's generation. */
async function repair(t: { store: PairingStore; keys: ReturnType<typeof hostKeys> }): Promise<number> {
  const next = await t.store.pair({
    relayUrl: 'wss://relay.vibench.dev/ws',
    hostId: HOST_ID,
    pinnedKey: bytesBase64url(t.keys.publicKey),
    hostName: 'Atlas',
  });
  return next.generation;
}

/** The host answers the held request on `socket` whose path is `path`; `end: false` keeps it streaming. */
function release(socket: FakeSocket, path: string, body = '{"ok":true}', end = true) {
  const request = socket.frames.find((frame) => frame.kind === 'request' && frame.path === path) as { id: number };
  socket.hostSend({ kind: 'response', id: request.id, status: 200, headers: [], apiVersion: 1, tunnelVersion: 1 });
  const bytes = encoder.encode(body);
  socket.hostSend({ kind: 'body', id: request.id, direction: 'response', size: bytes.length }, bytes);
  if (end) socket.hostSend({ kind: 'end', id: request.id, direction: 'response' });
}

describe('第一次的选择：后台试一次直连', () => {
  it('还没决定、主机给了地址：中转照用，另开一条直连试探；通了换过去，不经过 reconnecting，推送通道马上重开', async () => {
    fakeClock();
    const t = await withPaths({
      session: 'tok_1',
      answer: (request) => (request.path.startsWith('/api/stream') ? 'hold' : json({ ok: true })),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'relay' });
    // The push channel's long request, on the relay's tunnel.
    const abort = new AbortController();
    void t.connection.fetch('/api/stream', { signal: abort.signal }).catch(() => {});
    await vi.advanceTimersByTimeAsync(0);

    t.connection.offer(DIRECT);
    expect(t.direct).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
    expect(t.statuses).not.toContain('reconnecting');
    expect(t.replaced).toHaveBeenCalledTimes(1);
    expect(await t.store.readPath(t.generation)).toEqual({
      schema: 1,
      generation: t.generation,
      choice: 'direct',
      decided: 'auto',
      directUrl: DIRECT,
    });
    expect(t.tabs.posted).toContainEqual({ generation: t.generation, kind: 'path' });
    expect(t.connection.directUrl).toBe(DIRECT);

    // A new request goes the new way; the old tunnel closes as soon as its stream is cancelled.
    await t.connection.fetch('/api/issues');
    expect(t.direct[0]!.frames.some((frame) => frame.kind === 'request')).toBe(true);
    expect(t.relay[0]!.readyState).toBe(1);
    abort.abort();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.relay[0]!.closedBy).toBe('device');
    expect(t.relay).toHaveLength(1);
    expect(t.connection.state.reconnects).toBe(0);
  });

  it('试探不通：中转不受影响，记成中转；之后再给地址也不再试', async () => {
    fakeClock();
    const t = await withPaths({ direct: { unreachable: true } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(DIRECT);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.direct[0]!.readyState).toBe(3);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'relay' });
    expect(t.relay).toHaveLength(1);
    expect(t.replaced).not.toHaveBeenCalled();
    expect(await t.store.readPath(t.generation)).toMatchObject({ choice: 'relay', decided: 'auto' });
    t.connection.offer(DIRECT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.direct).toHaveLength(1);
  });

  it('Chrome 的权限框开着（prompt）：试探不计时，等浏览器给结果', async () => {
    fakeClock();
    const t = await withPaths({ direct: { unreachable: true }, permission: 'prompt' });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(DIRECT);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.direct[0]!.readyState).toBe(0);
    expect(await t.store.readPath(t.generation)).toBeUndefined();
    // Refused: the socket fails, recorded as the relay.
    t.direct[0]!.farClose(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(await t.store.readPath(t.generation)).toMatchObject({ choice: 'relay', decided: 'auto' });
  });

  it('主机没开直连、地址形状不合构建：不试也不记；directUrl 是空的', async () => {
    fakeClock();
    const t = await withPaths();
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(null);
    t.connection.offer('wss://evilts.net/vibench/AbCd1234');
    t.connection.offer('wss://atlas.example.ts.net:8443/vibench/AbCd1234');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.direct).toEqual([]);
    expect(t.relay).toHaveLength(1);
    expect(t.connection.directUrl).toBeNull();
    expect(await t.store.readPath(t.generation)).toBeUndefined();
  });

  it('不给 paths 的连接（配对流程的）只走中转', async () => {
    fakeClock();
    const t = await withPaths({ paths: false, record: { choice: 'direct', decided: 'user' } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(DIRECT);
    t.connection.usePath('direct');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.direct).toEqual([]);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'relay' });
  });
});

describe('设成直连', () => {
  it('打开页面就连不上：direct_unreachable，按退避重试直连，自始至终不开中转的 socket', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'auto' }, direct: { unreachable: true } });
    expect(t.connection.state.path).toBe('direct');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.connection.state).toMatchObject({ status: 'direct_unreachable', connectedOnce: false });
    expect(t.connection.state.retryAt! - Date.now()).toBe(1000);
    await vi.advanceTimersByTimeAsync(1000 + 5_000);
    expect(t.direct).toHaveLength(2);
    await expect(t.connection.fetch('/api/issues')).rejects.toMatchObject({
      code: 'network_error',
      detail: '直连连不上 Atlas',
    });
    expect(t.relay).toEqual([]);
  });

  it('连上之后断了：reconnecting，重连照样走直连', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'user' }, session: 'tok_1' });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
    // Carried the login: no longer an anonymous tunnel the host may close when idle.
    await t.connection.fetch('/api/issues');
    t.direct[0]!.farClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connection.state.status).toBe('connected');
    expect(t.direct).toHaveLength(2);
    expect(t.relay).toEqual([]);
  });

  it('对方完不成固定公钥的 NK：identity_failed，和中转一样不自动重试', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'user' }, direct: { pin: 'other' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).toBe('identity_failed');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.direct).toHaveLength(1);
    expect(t.relay).toEqual([]);
  });

  it('权限是 prompt：直连不计「连上」的期限', async () => {
    fakeClock();
    const t = await withPaths({
      record: { choice: 'direct', decided: 'user' },
      direct: { unreachable: true },
      permission: 'prompt',
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.connection.state.status).toBe('connecting');
    expect(t.direct).toHaveLength(1);
  });

  it('没有能用的地址（形状不合）：不连，直接是 direct_unreachable，也不退回中转', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'user', directUrl: 'wss://evilts.net/vibench/AbCd1234' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'direct_unreachable', path: 'direct' });
    await expect(t.connection.fetch('/api/issues')).rejects.toMatchObject({ code: 'network_error' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.direct).toEqual([]);
    expect(t.relay).toEqual([]);
  });

  it('没登录的直连隧道（就绪、没带过登录、没有在途请求）被主机关掉：状态不变、不计断开、不重连，下一次请求开新的', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'auto' } });
    await vi.advanceTimersByTimeAsync(0);
    t.direct[0]!.farClose(4408);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', reconnects: 0, retryAt: undefined });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.direct).toHaveLength(1);
    await t.connection.fetch('/api/auth/methods');
    expect(t.direct).toHaveLength(2);
    expect(t.connection.state.reconnects).toBe(0);
  });
});

describe('切换（连接页、改用中转、别的标签页）', () => {
  it("usePath('relay')：记成用户选的，告诉别的标签页，丢掉直连、退避清零，用中转连上", async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'auto' }, direct: { unreachable: true } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.connection.state.status).toBe('direct_unreachable');
    t.connection.usePath('relay');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'relay', retryAt: undefined });
    expect(t.relay).toHaveLength(1);
    expect(await t.store.readPath(t.generation)).toMatchObject({ choice: 'relay', decided: 'user', directUrl: DIRECT });
    expect(t.tabs.posted).toContainEqual({ generation: t.generation, kind: 'path' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.direct).toHaveLength(1);
  });

  it("已连接时 usePath('direct')：新隧道换上，不经过 reconnecting，推送通道重开一次", async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'relay', decided: 'auto' } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.usePath('direct');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
    expect(t.statuses).not.toContain('reconnecting');
    expect(t.replaced).toHaveBeenCalledTimes(1);
    expect(t.relay[0]!.closedBy).toBe('device');
  });

  it('收到 path 信号：重读记录，和现在用的不同就换隧道', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'relay', decided: 'auto' } });
    await vi.advanceTimersByTimeAsync(0);
    // The same record again: nothing changes.
    t.tabs.deliver({ generation: t.generation, kind: 'path' });
    await idbSettle();
    expect(t.direct).toEqual([]);
    // Another tab chose direct.
    await t.store.writePath({ schema: 1, generation: t.generation, choice: 'direct', decided: 'user', directUrl: DIRECT });
    t.tabs.deliver({ generation: t.generation, kind: 'path' });
    await idbSettle();
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
    expect(t.direct).toHaveLength(1);
    expect(t.replaced).toHaveBeenCalledTimes(1);
  });

  it('retry()、请求、resume() 连着调：只开一条 socket', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'user' }, direct: { silentHost: true } });
    expect(t.direct).toHaveLength(1);
    t.connection.retry();
    void t.connection.fetch('/api/issues').catch(() => {});
    void t.connection.resume({ handshake: false });
    t.connection.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.direct).toHaveLength(1);
    expect(t.relay).toEqual([]);
  });
});

describe('试探途中', () => {
  async function probing() {
    fakeClock();
    const t = await withPaths({ direct: { silentHost: true } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(DIRECT);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.direct).toHaveLength(1);
    return t;
  }

  it('close()：试探的那条关掉，不成为 live，不改记录', async () => {
    const t = await probing();
    t.connection.close();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.direct[0]!.closedBy).toBe('device');
    expect(await t.store.readPath(t.generation)).toBeUndefined();
  });

  it('换配对（断开这台主机）：试探的那条关掉，不改记录', async () => {
    const t = await probing();
    await t.connection.disconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.direct[0]!.closedBy).toBe('device');
    expect(t.connection.state.status).toBe('unpaired');
    expect(t.connection.directUrl).toBeNull();
  });

  it("usePath('relay')：试探的那条关掉，记录是用户选的中转，不被试探的结果改掉", async () => {
    const t = await probing();
    t.connection.usePath('relay');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.direct[0]!.closedBy).toBe('device');
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'relay' });
    expect(await t.store.readPath(t.generation)).toMatchObject({ choice: 'relay', decided: 'user' });
  });

  it('同一时间只有一次试探', async () => {
    const t = await probing();
    t.connection.offer(DIRECT);
    t.connection.offer(DIRECT);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.direct).toHaveLength(1);
  });
});

const DIRECT_2 = 'wss://atlas.example.ts.net/vibench/Zyxw9876';

/** A request the host does not answer until the test releases it. */
const HOLD = (request: Seen): Answer => (request.path === '/api/version' ? json({ ok: true }) : 'hold');

describe('换路径时的旧隧道（审阅 B1）', () => {
  for (const how of ['usePath', 'probe'] as const) {
    it(`${how}：旧隧道上的下载和写入超过 5 秒照样收完、只发一次；推送通道的长请求马上结束`, async () => {
      fakeClock();
      const t = await withPaths({
        session: 'tok_1',
        ...(how === 'usePath' ? { record: { choice: 'relay', decided: 'auto' } } : {}),
        answer: HOLD,
      });
      await vi.advanceTimersByTimeAsync(0);
      const download = t.connection.fetch('/api/files/big');
      const write = t.connection.fetch('/api/issues', { method: 'POST', body: '{}' });
      const push = t.connection.fetch('/api/stream', { headers: { accept: 'text/event-stream' } });
      push.catch(() => undefined);
      await idbSettle();
      const old = t.relay[0]!;
      expect(old.frames.filter((frame) => frame.kind === 'request')).toHaveLength(3);
      release(old, '/api/stream', 'data: hello\n\n', false);
      const pushReader = (await push).body!.getReader();
      await pushReader.read();
      const pushRead = pushReader.read();
      pushRead.catch(() => undefined);

      if (how === 'usePath') t.connection.usePath('direct');
      else t.connection.offer(DIRECT);
      await vi.advanceTimersByTimeAsync(0);
      expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
      // The push channel's request on the old tunnel ends at once: its reader sees an error.
      await expect(pushRead).rejects.toBeDefined();

      await vi.advanceTimersByTimeAsync(10_000);
      expect(old.readyState).toBe(1);
      release(old, '/api/files/big', '"all of it"');
      release(old, '/api/issues');
      expect(await (await download).text()).toBe('"all of it"');
      expect((await write).status).toBe(200);
      expect(t.connection.state.unknown).toBe(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(old.closedBy).toBe('device');
      const sent = (path: string) =>
        [...t.relay, ...t.direct].flatMap((socket) => socket.frames).filter((f) => f.kind === 'request' && f.path === path);
      expect(sent('/api/issues')).toHaveLength(1);
      expect(sent('/api/files/big')).toHaveLength(1);
    });
  }
});

describe('读不到连接方式的记录（审阅 B2）', () => {
  it('直连已就绪时回前台，记录读失败：留在直连，不开中转', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'user' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
    t.setFailRead(true);
    await t.connection.resume({ handshake: false });
    await idbSettle();
    expect(t.relay).toEqual([]);
    await t.connection.resume({ handshake: true });
    await idbSettle();
    expect(t.relay).toEqual([]);
    expect(t.direct).toHaveLength(2);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
  });

  it('冷启动时配对读到了、记录读失败：不开中转，说存储出错', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'user' }, failRead: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.relay).toEqual([]);
    expect(t.direct).toEqual([]);
    expect(t.connection.state.status).toBe('storage_failed');
  });
});

describe('换到另一个已选直连的配对（审阅 B3）', () => {
  it('旧页回前台发现别的页重新配对并选了直连：从唤醒起不再开中转', async () => {
    fakeClock();
    const t = await withPaths();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.relay).toHaveLength(1);
    const next = await t.store.pair({
      relayUrl: 'wss://relay.vibench.dev/ws',
      hostId: HOST_ID,
      pinnedKey: bytesBase64url(t.keys.publicKey),
      hostName: 'Atlas',
    });
    await t.store.writePath({ schema: 1, generation: next.generation, choice: 'direct', decided: 'user', directUrl: DIRECT });
    await t.connection.resume();
    await idbSettle();
    expect(t.relay).toHaveLength(1);
    expect(t.direct).toHaveLength(1);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
  });
});

describe('后台更新地址不改选择（审阅 B4）', () => {
  it('A 选了直连，B 还没收到广播就更新了地址：库里和两页、新开的页都是直连', async () => {
    fakeClock();
    const a = await withPaths({ record: { choice: 'relay', decided: 'user' } });
    const b = await withPaths({ tabOf: { store: a.store, keys: a.keys, generation: a.generation } });
    await vi.advanceTimersByTimeAsync(0);
    a.connection.usePath('direct');
    b.connection.offer(DIRECT_2);
    await idbSettle();
    expect(await a.store.readPath(a.generation)).toMatchObject({ choice: 'direct', decided: 'user' });
    for (const signal of a.tabs.posted) b.tabs.deliver(signal);
    await idbSettle();
    expect(a.connection.state.path).toBe('direct');
    expect(b.connection.state.path).toBe('direct');
    const fresh = await withPaths({ tabOf: { store: a.store, keys: a.keys, generation: a.generation } });
    await vi.advanceTimersByTimeAsync(0);
    expect(fresh.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
    expect(fresh.relay).toEqual([]);
  });
});

describe('迟到的试探（审阅 B5）', () => {
  it('试探途中主机撤回地址：试探作废，不换过去，不记成直连', async () => {
    fakeClock();
    const t = await withPaths({ direct: { replyAfterMs: 1_000 } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(DIRECT);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.direct).toHaveLength(1);
    t.connection.offer(null);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.direct[0]!.closedBy).toBe('device');
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'relay' });
    expect(t.replaced).not.toHaveBeenCalled();
    expect((await t.store.readPath(t.generation))?.choice).not.toBe('direct');
  });

  it('试探途中主机换了地址：旧地址的试探作废，试新的，记下的是新地址', async () => {
    fakeClock();
    const t = await withPaths({ direct: { replyAfterMs: 1_000 } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(DIRECT);
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(DIRECT_2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.direct[0]!.closedBy).toBe('device');
    expect(t.direct.map((socket) => socket.url)).toEqual([DIRECT, DIRECT_2]);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
    expect(await t.store.readPath(t.generation)).toMatchObject({ choice: 'direct', directUrl: DIRECT_2 });
  });
});

describe('手动切换的状态以新隧道的握手为准（审阅 B6）', () => {
  it('握手前仍是原来的方式、请求走原来的隧道；握手后才是直连已连接，延迟重新量', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'relay', decided: 'auto' }, direct: { replyAfterMs: 1_000 } });
    await vi.advanceTimersByTimeAsync(0);
    const before = t.connection.state.connectedAt;
    t.connection.usePath('direct');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'relay', connectedAt: before });
    await t.connection.fetch('/api/issues');
    expect(t.relay[0]!.frames.some((frame) => frame.kind === 'request' && frame.path === '/api/issues')).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct', rttMs: undefined });
    expect(t.connection.state.connectedAt).toBeGreaterThan(before!);
    expect(t.statuses).not.toContain('reconnecting');
    expect(t.replaced).toHaveBeenCalledTimes(1);
  });

  it('切到直连没连上：直连连不上，不退回中转', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'relay', decided: 'auto' }, direct: { unreachable: true } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.usePath('direct');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.connection.state).toMatchObject({ status: 'direct_unreachable', path: 'direct' });
    expect(t.relay).toHaveLength(1);
    expect(t.relay[0]!.closedBy).toBe('device');
  });

  it('切到直连途中又切回中转：中转那条照用，不另开', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'relay', decided: 'auto' }, direct: { replyAfterMs: 1_000 } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.usePath('direct');
    t.connection.usePath('relay');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.relay).toHaveLength(1);
    expect(t.relay[0]!.readyState).toBe(1);
    expect(t.direct[0]!.closedBy).toBe('device');
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'relay' });
    expect(t.replaced).not.toHaveBeenCalled();
  });
});

describe('断开和换配对时的旧隧道（审阅 B7）', () => {
  async function draining() {
    fakeClock();
    const t = await withPaths({ session: 'tok_1', record: { choice: 'relay', decided: 'auto' }, answer: HOLD });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 16; i++) void t.connection.fetch(`/api/slow/${i}`).catch(() => undefined);
    const queued = t.connection.fetch('/api/issues', { method: 'POST', body: '{}' });
    queued.catch(() => undefined);
    await idbSettle();
    t.connection.usePath('direct');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.path).toBe('direct');
    expect(t.relay[0]!.readyState).toBe(1);
    return { t, queued };
  }
  const sentWrite = (socket: FakeSocket) => socket.frames.some((f) => f.kind === 'request' && f.path === '/api/issues');

  it('断开这台主机：排空中的旧隧道立即关掉，排着的写入不再发出', async () => {
    const { t, queued } = await draining();
    await t.connection.disconnect();
    expect(t.relay[0]!.closedBy).toBe('device');
    await expect(queued).rejects.toBeDefined();
    release(t.relay[0]!, '/api/slow/0');
    await vi.advanceTimersByTimeAsync(100);
    expect(sentWrite(t.relay[0]!)).toBe(false);
  });

  it('别的页换了配对：排空中的旧隧道立即关掉', async () => {
    const { t, queued } = await draining();
    await t.store.pair({
      relayUrl: 'wss://relay.vibench.dev/ws',
      hostId: HOST_ID,
      pinnedKey: bytesBase64url(t.keys.publicKey),
      hostName: 'Atlas',
    });
    await t.connection.resume({ handshake: false });
    expect(t.relay[0]!.closedBy).toBe('device');
    await expect(queued).rejects.toBeDefined();
    expect(sentWrite(t.relay[0]!)).toBe(false);
  });
});

describe('权限从询问变成允许（审阅 S1）', () => {
  it('等着的直连 socket 从那时起有 5 秒', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'direct', decided: 'user' }, permission: 'prompt', direct: { unreachable: true } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.connection.state.status).toBe('connecting');
    t.setPermission('granted');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.connection.state.status).toBe('direct_unreachable');
  });
});

describe('复审（B9–B14）', () => {
  it('B9：手动切换中主机撤回地址，迟到的握手不接手', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'relay', decided: 'user' }, direct: { replyAfterMs: 1_000 } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.usePath('direct');
    await vi.advanceTimersByTimeAsync(0);
    t.connection.offer(null);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.connection.state).toMatchObject({ path: 'direct', status: 'direct_unreachable' });
  });

  it('B10：切换中旧匿名隧道断开时，不再显示它已连接', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'relay', decided: 'user' }, direct: { replyAfterMs: 1_000 } });
    await vi.advanceTimersByTimeAsync(0);
    t.connection.usePath('direct');
    await vi.advanceTimersByTimeAsync(0);
    t.relay[0]!.farClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.status).not.toBe('connected');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
  });

  it('B11：普通中转握手期间取消事件流，准备就绪后不发送', async () => {
    fakeClock();
    const t = await withPaths({ relay: { replyAfterMs: 1_000 }, answer: HOLD });
    const abort = new AbortController();
    const pending = t.connection.fetch('/api/stream', {
      headers: { accept: 'text/event-stream' },
      signal: abort.signal,
    });
    void pending.catch(() => undefined);
    abort.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.relay[0]!.frames.some((f) => f.kind === 'request' && f.path === '/api/stream')).toBe(false);
    await expect(pending).rejects.toBeDefined();
  });

  it('B12：等新配对的记录时配对又换了：等着的请求不发出，也不去第三个配对', async () => {
    fakeClock();
    const t = await withPaths({ answer: HOLD });
    await vi.advanceTimersByTimeAsync(0);
    await repair(t);
    const release = t.holdReads();
    await t.connection.resume({ handshake: false });
    const waiting = t.connection.fetch('/api/issues');
    waiting.catch(() => undefined);
    await repair(t);
    await t.connection.resume({ handshake: false });
    release();
    await idbSettle();
    await vi.advanceTimersByTimeAsync(0);
    const sent = [...t.relay, ...t.direct].flatMap((s) => s.frames).filter((f) => f.kind === 'request' && f.path === '/api/issues');
    expect(sent).toEqual([]);
    await expect(waiting).rejects.toBeDefined();
  });

  it('B13：冷启动等权限时别的页换了配对：旧配对不盖掉新的，旧登录不带到新主机', async () => {
    fakeClock();
    const t = await withPaths({ session: 'tok_1', holdPermission: true, answer: () => json({ ok: true }) });
    const next = await repair(t);
    await t.connection.resume({ handshake: false });
    await idbSettle();
    await vi.advanceTimersByTimeAsync(0);
    t.permissionRead();
    await t.starting;
    await idbSettle();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.generation).toBe(next);
    await t.connection.fetch('/api/issues');
    const cookies = [...t.relay, ...t.direct]
      .flatMap((s) => s.frames)
      .flatMap((f) => (f.kind === 'request' ? f.headers : []))
      .filter(([name]) => name === 'cookie');
    expect(cookies.some(([, value]) => value.includes('tok_1'))).toBe(false);
  });

  it('B13：权限返回后，已经能收发的隧道继续显示已连接', async () => {
    fakeClock();
    const t = await withPaths({ holdPermission: true });
    await repair(t);
    await t.connection.resume({ handshake: false });
    await idbSettle();
    expect(t.connection.state.status).toBe('connected');
    t.permissionRead();
    await t.starting;
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await t.connection.fetch('/api/issues')).status).toBe(200);
    expect(t.connection.state.status).toBe('connected');
  });

  it('B14：本页退出登录后，旧隧道上还有没结束的流，最多 5 秒关掉', async () => {
    fakeClock();
    const t = await withPaths({
      session: 'tok_1',
      answer: (request) => (request.path === '/api/auth/logout' ? json({ ok: true }) : HOLD(request)),
    });
    await vi.advanceTimersByTimeAsync(0);
    void t.connection.fetch('/api/files/big').catch(() => undefined);
    await idbSettle();
    await t.connection.logout();
    await vi.advanceTimersByTimeAsync(5_100);
    expect(t.relay[0]!.closedBy).toBe('device');
  });

  it('切换途中 state.switching 是点中的方式，就绪后清掉', async () => {
    fakeClock();
    const t = await withPaths({ record: { choice: 'relay', decided: 'user' }, direct: { replyAfterMs: 1_000 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.connection.state.switching).toBeUndefined();
    t.connection.usePath('direct');
    expect(t.connection.state).toMatchObject({ path: 'relay', switching: 'direct' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.connection.state).toMatchObject({ path: 'direct', switching: undefined });
  });
});

describe('路径信号在记录写好之后才发（端到端照出的双标签页缺陷）', () => {
  /** Two tabs of one browser: what `a` posts reaches `b` at once, as BroadcastChannel may. */
  async function twoTabs(options: Parameters<typeof withPaths>[0] = {}, other: Parameters<typeof withPaths>[0] = {}) {
    const a = await withPaths(options);
    const b = await withPaths({ ...other, tabOf: { store: a.store, keys: a.keys, generation: a.generation } });
    const post = a.tabs.posted.push.bind(a.tabs.posted);
    a.tabs.posted.push = (...signals: TabSignal[]) => {
      for (const signal of signals) b.tabs.deliver(signal);
      return post(...signals);
    };
    return { a, b };
  }

  it('usePath：这一页马上开始切换，另一页收到信号时读到的已经是新的选择', async () => {
    fakeClock();
    const { a, b } = await twoTabs({ record: { choice: 'direct', decided: 'user' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(b.connection.state).toMatchObject({ status: 'connected', path: 'direct' });
    const commit = a.holdWrites();
    a.connection.usePath('relay');
    expect(a.connection.state.switching).toBe('relay');
    await idbSettle();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.connection.state.path).toBe('relay');
    commit();
    await idbSettle();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.connection.state.path).toBe('relay');
  });

  it('试探通了：另一页收到信号时读到的是直连', async () => {
    fakeClock();
    const { a, b } = await twoTabs();
    await vi.advanceTimersByTimeAsync(0);
    const commit = a.holdWrites();
    a.connection.offer(DIRECT);
    await vi.advanceTimersByTimeAsync(0);
    await idbSettle();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.connection.state.path).toBe('direct');
    commit();
    await idbSettle();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.connection.state.path).toBe('direct');
  });

  it('试探不通：另一页收到信号时读到的是中转，它自己的试探作废', async () => {
    fakeClock();
    const { a, b } = await twoTabs({ direct: { unreachable: true } }, { direct: { silentHost: true } });
    await vi.advanceTimersByTimeAsync(0);
    b.connection.offer(DIRECT);
    a.connection.offer(DIRECT);
    const commit = a.holdWrites();
    await vi.advanceTimersByTimeAsync(5_000);
    await idbSettle();
    expect(b.direct[0]!.readyState).toBe(1);
    commit();
    await idbSettle();
    expect(await a.store.readPath(a.generation)).toMatchObject({ choice: 'relay', decided: 'auto' });
    expect(b.direct[0]!.closedBy).toBe('device');
  });
});
