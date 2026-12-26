import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { passkeyUserHandle } from '@vibench/connection/passkey';
import { API_VERSION, API_VERSION_HEADER, TUNNEL_VERSION, TUNNEL_VERSION_HEADER } from '@vibench/connection/version';
import type { TunnelMetadata } from '@vibench/connection/tunnel';
import type { PairingOffer, VersionInfo, WebAuthnJSON } from '@vibench/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RELOAD_MARK, reloadedForHost } from '../src/lib/connection/reload.ts';
import { PairingFlow, type PairingState } from '../src/lib/pairing/flow.ts';
import type { WebAuthn } from '../src/lib/passkey.ts';
import { SHELL_NOT_THERE, SHELL_USED, type ShellAnswer } from '../src/lib/shell-protocol.ts';
import { bytesBase64url } from '../src/lib/tunnel/keys.ts';
import { PairingStore } from '../src/lib/tunnel/store.ts';
import type { TabSignal } from '../src/lib/tunnel/tabs.ts';
import { FakeSocket, type FakeHostOptions, HOST_ID, hostKeys } from './support/fake-relay.ts';

// Pairing a device from a link (kb/plans/2026-10-29-hosted-pwa-relay/pairing-login.md「配对信封与本地解析」
// 「预认证、恢复与错误流程」): the link's host is connected to as a candidate kept in memory, its
// identity (the pinned key) and versions checked before the token goes to it, and nothing is saved
// before a passkey logged in. Against a relay and host doing the real handshake and frames.

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const PAGE: VersionInfo = {
  apiVersion: API_VERSION,
  tunnelVersion: TUNNEL_VERSION,
  dispatcherProtocolVersion: 1,
  build: 'web',
};
const HOST: VersionInfo = {
  apiVersion: API_VERSION,
  tunnelVersion: TUNNEL_VERSION,
  dispatcherProtocolVersion: 3,
  build: 'host',
};
const TOKEN = 'dG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tMDE';
const RELAY = 'wss://relay.vibench.dev/ws';
const SESSION_SET = 'vibench_session=tok_login; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict';
/** The user handle of usr_1's passkeys made by this host, and by another Mac on the same RP. */
const OUR_HANDLE = await passkeyUserHandle(HOST_ID, 'usr_1');
const THEIR_HANDLE = await passkeyUserHandle(`rh_${'M'.repeat(43)}`, 'usr_1');
const flush = async (rounds = 6) => {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

interface Seen {
  method: string;
  path: string;
  headers: [string, string][];
  body: string;
}
type Reply = { status: number; headers?: [string, string][]; body?: unknown } | 'cut';

/** What the host does with each request, by path; anything not listed is a 404. */
type Host = Record<string, (request: Seen) => Reply>;

const json = (body: unknown, status = 200, headers: [string, string][] = []): Reply => ({ status, headers, body });
const refused = (status: number, code: string) => json({ error: { code, message: code } }, status);
const cookie = (request: Seen) => request.headers.find(([name]) => name === 'cookie')?.[1] ?? '';

/** The host as A4-S answers (private archive: 2026-11-02-hosted-relay-pair-server.md「给 A4-W 的实际接口」). */
function host(keyB64: string, changes: Partial<Host> = {}): Host {
  return {
    'POST /api/auth/passkey/link': (request) =>
      JSON.parse(request.body).token === TOKEN
        ? json({ expiresAt: '2026-11-02T12:15:00.000Z', host: { id: HOST_ID, name: 'Atlas', publicKey: keyB64 } })
        : refused(404, 'passkey_link_invalid'),
    'POST /api/auth/passkey/register/options': () =>
      json(
        { challenge: 'c-reg', rp: { id: 'app.vibench.dev', name: 'Vibench' }, user: { id: 'h', name: 'u @ Atlas' } },
        200,
        [['set-cookie', 'vibench_preauth_register=pre_r; Max-Age=300; Path=/api/auth/passkey; HttpOnly']],
      ),
    'POST /api/auth/passkey/register': (request) =>
      cookie(request).includes('vibench_preauth_register=pre_r')
        ? json({ user: { id: 'usr_1', username: 'u' } }, 200, [['set-cookie', SESSION_SET]])
        : refused(401, 'passkey_failed'),
    'POST /api/auth/passkey/login/options': () =>
      json({ challenge: 'c-login', rpId: 'app.vibench.dev', userVerification: 'required' }, 200, [
        ['set-cookie', 'vibench_preauth_login=pre_l; Max-Age=300; Path=/api/auth/passkey; HttpOnly'],
      ]),
    'POST /api/auth/passkey/login': (request) => {
      const body = JSON.parse(request.body);
      if (body.id === 'cred_here' && cookie(request).includes('vibench_preauth_login=pre_l'))
        return json({ user: { id: 'usr_1', username: 'u' } }, 200, [['set-cookie', SESSION_SET]]);
      // Not held: one of its own it no longer has (its handle), else another host's (pairing spec, T12c).
      return body.response?.userHandle === OUR_HANDLE
        ? json({ error: { code: 'passkey_unknown', message: 'passkey_unknown', userId: 'usr_1' } }, 401)
        : refused(401, 'passkey_other_host');
    },
    'GET /api/relay/status': (request) =>
      cookie(request).includes('vibench_session=tok_login')
        ? json({
            host: { id: HOST_ID, name: 'Atlas Mini' },
            membership: 'joined',
            enabled: true,
            connection: 'connected',
            pairing: { available: true, reason: null },
          })
        : refused(401, 'unauthorized'),
    ...changes,
  };
}

/** Answers each request once its end arrives, with the page's versions on the response. */
function serve(socket: FakeSocket, routes: Host, seen: Seen[]) {
  const requests = new Map<number, Seen>();
  socket.onDeviceFrame = (metadata: TunnelMetadata, body: Uint8Array) => {
    if (metadata.kind === 'request') {
      requests.set(metadata.id, { method: metadata.method, path: metadata.path, headers: metadata.headers, body: '' });
      if (metadata.headers.some(([name, value]) => name === 'content-length' && value !== '0'))
        queueMicrotask(() => socket.hostSend({ kind: 'credit', id: metadata.id, direction: 'request', bytes: 32768 }));
    } else if (metadata.kind === 'body') requests.get(metadata.id)!.body += decoder.decode(body);
    else if (metadata.kind === 'end') {
      const request = requests.get(metadata.id)!;
      seen.push(request);
      const route = routes[`${request.method} ${request.path}`];
      const reply = route ? route(request) : refused(404, 'not_found');
      if (reply === 'cut') return queueMicrotask(() => socket.farClose());
      queueMicrotask(() => {
        socket.hostSend({
          kind: 'response',
          id: metadata.id,
          status: reply.status,
          headers: [
            ['content-type', 'application/json'],
            [API_VERSION_HEADER, String(API_VERSION)],
            [TUNNEL_VERSION_HEADER, String(TUNNEL_VERSION)],
            ...(reply.headers ?? []),
          ],
          apiVersion: API_VERSION,
          tunnelVersion: TUNNEL_VERSION,
        });
        const bytes = encoder.encode(JSON.stringify(reply.body ?? null));
        socket.hostSend({ kind: 'body', id: metadata.id, direction: 'response', size: bytes.length }, bytes);
        socket.hostSend({ kind: 'end', id: metadata.id, direction: 'response' });
      });
    }
  };
}

type SheetResult = 'ok' | 'cancel' | 'exists' | 'not_supported';

function fakeWebAuthn() {
  const sheet = (result: SheetResult) => {
    if (result === 'cancel')
      return Promise.reject(
        Object.assign(new Error('not allowed'), {
          name: 'NotAllowedError',
          code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
        }),
      );
    if (result === 'exists')
      return Promise.reject(
        Object.assign(new Error('previously registered'), {
          name: 'InvalidStateError',
          code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED',
        }),
      );
    if (result === 'not_supported')
      return Promise.reject(
        new DOMException(
          "Resident credentials or empty 'allowCredentials' lists are not supported at this time.",
          'NotSupportedError',
        ),
      );
    return undefined;
  };
  const calls: Array<{ call: 'register' | 'authenticate' | 'forget'; options?: WebAuthnJSON; args?: string[] }> = [];
  const next = {
    register: 'ok' as SheetResult,
    authenticate: 'ok' as SheetResult,
    credential: 'cred_here',
    handle: OUR_HANDLE,
  };
  const webauthn: WebAuthn = {
    supported: () => true,
    register: async (options) => {
      calls.push({ call: 'register', options });
      return (await sheet(next.register)) ?? { id: 'cred_new', type: 'public-key', response: {} };
    },
    authenticate: async (options) => {
      calls.push({ call: 'authenticate', options });
      return (
        (await sheet(next.authenticate)) ?? {
          id: next.credential,
          type: 'public-key',
          response: { userHandle: next.handle },
        }
      );
    },
    forget: async (rpId, credentialId) => {
      calls.push({ call: 'forget', args: [rpId, credentialId] });
    },
  };
  return { webauthn, calls, next };
}

async function setup(
  options: {
    routes?: (keyB64: string) => Partial<Host>;
    /** How each socket's relay and host behave, by the order they open. */
    sockets?: Array<Partial<Omit<FakeHostOptions, 'privateKey'>> & { wrongKey?: boolean }>;
    offer?: Partial<PairingOffer>;
    idb?: IDBFactory;
    start?: boolean;
    pages?: ReturnType<typeof pageSource>;
  } = {},
) {
  const keys = hostKeys();
  const keyB64 = bytesBase64url(keys.publicKey);
  const routes = host(keyB64, options.routes?.(keyB64));
  const idb = options.idb ?? new IDBFactory();
  const store = new PairingStore(idb);
  const sockets: FakeSocket[] = [];
  const seen: Seen[] = [];
  const posted: TabSignal[] = [];
  const auth = fakeWebAuthn();
  const offer: PairingOffer = {
    format: 1,
    relayUrl: RELAY,
    hostId: HOST_ID,
    hostPublicKey: keyB64,
    token: TOKEN,
    ...options.offer,
  };
  const flow = new PairingFlow({
    offer,
    store,
    versions: PAGE,
    webauthn: auth.webauthn,
    tabs: { post: (signal) => posted.push(signal), listen: () => () => undefined },
    random: () => 0.5,
    pages: options.pages,
    createSocket: (url, protocol) => {
      const behaviour = options.sockets?.[sockets.length] ?? {};
      const privateKey = behaviour.wrongKey ? hostKeys().privateKey : keys.privateKey;
      const socket = new FakeSocket(url, protocol, { versions: HOST, ...behaviour, privateKey });
      serve(socket, routes, seen);
      sockets.push(socket);
      return socket;
    },
  });
  const states: PairingState[] = [];
  flow.watch(() => states.push(flow.state));
  if (options.start !== false) {
    await flow.start();
    await flush();
  }
  return { flow, store, idb, sockets, seen, posted, auth, keyB64, states };
}

/** The page's worker and its reload; `answers` are how asking for the Mac's page ends, one after another. */
function pageSource(answers: ShellAnswer[], { build = 'this-page', supported = true, held = new Map<string, string>() } = {}) {
  const wanted: unknown[] = [];
  const reload = vi.fn();
  return {
    held,
    wanted,
    reload,
    shell: {
      supported,
      use: async (versions: { apiVersion: number; tunnelVersion: number }) => {
        wanted.push(versions);
        return answers.shift()!;
      },
    },
    reloader: {
      marks: {
        getItem: (key: string) => held.get(key) ?? null,
        setItem: (key: string, value: string) => void held.set(key, value),
        removeItem: (key: string) => void held.delete(key),
      },
      build,
      flushDrafts: () => true,
      reload,
    },
  };
}

const paths = (seen: Seen[]) => seen.map((request) => `${request.method} ${request.path}`);

/** A route whose first answer is lost with its tunnel; after that it answers as `then` does. */
function cutOnce(then: (request: Seen) => Reply): (request: Seen) => Reply {
  let cut = false;
  return (request) => {
    if (cut) return then(request);
    cut = true;
    return 'cut';
  };
}

afterEach(() => vi.restoreAllMocks());

describe('打开链接：先核对主机，再把 token 交给它', () => {
  it('有效的链接：握手、核对版本之后才问链接；主机名来自主机的回答；什么都还没存', async () => {
    const t = await setup();
    expect(t.flow.state).toMatchObject({
      step: 'ready',
      link: { kind: 'valid', host: { id: HOST_ID, name: 'Atlas', publicKey: t.keyB64 } },
      canRegister: true,
    });
    expect(paths(t.seen)).toEqual(['POST /api/auth/passkey/link']);
    expect(JSON.parse(t.seen[0]!.body)).toEqual({ token: TOKEN });
    // The relay saw only the hello with the host's id; the token travelled inside the tunnel.
    expect(t.sockets[0]!.texts).toEqual([{ kind: 'device', relayProtocol: 1, hostId: HOST_ID }]);
    expect(JSON.stringify(t.sockets[0]!.texts)).not.toContain(TOKEN);
    expect(await t.store.read()).toEqual({ status: 'unpaired', generation: 0 });
  });

  it('连上的一方拿不出链接里的公钥：身份验证失败，token 没有发出，什么都没存', async () => {
    const t = await setup({ sockets: [{ wrongKey: true }] });
    expect(t.flow.state.step).toBe('identity_failed');
    expect(t.seen).toEqual([]);
    expect(await t.store.read()).toEqual({ status: 'unpaired', generation: 0 });
  });

  it('主机的版本不一样：说版本不一致，token 没有发出', async () => {
    const t = await setup({ sockets: [{ versions: { ...HOST, apiVersion: API_VERSION + 1 } }] });
    expect(t.flow.state).toMatchObject({
      step: 'version',
      direction: 'web_older',
      host: { apiVersion: API_VERSION + 1 },
    });
    expect(t.seen).toEqual([]);
  });

  describe('主机的版本不一样：先换成和它配套的网页，再接着配对', () => {
    const MAC = { ...HOST, apiVersion: API_VERSION - 6 };
    const OTHER = { apiVersion: MAC.apiVersion, tunnelVersion: TUNNEL_VERSION };
    const old = { sockets: [{ versions: MAC }, { versions: MAC }, { versions: MAC }] };

    it('换好了就刷新一次；token 没有发出，什么都没存，刷新后还能用这条链接', async () => {
      const pages = pageSource([{ type: SHELL_USED, build: 'mac-page' }]);
      const t = await setup({ ...old, pages });

      expect(pages.wanted).toEqual([OTHER]);
      expect(pages.reload).toHaveBeenCalledOnce();
      expect(reloadedForHost(HOST_ID, pages.reloader.marks)).toBe(true);
      expect(t.states.filter(({ step }) => step === 'version')).toMatchObject([
        { direction: 'host_older', outcome: 'switching' },
        { direction: 'host_older', outcome: 'reloading' },
      ]);
      expect(t.seen).toEqual([]);
      expect(await t.store.read()).toEqual({ status: 'unpaired', generation: 0 });
    });

    it('刷新回来还是这个网页：停下，不来回刷；再试一次才重来', async () => {
      const held = pageSource([]).held;
      await setup({ ...old, pages: pageSource([{ type: SHELL_USED, build: 'mac-page' }], { held }) });
      const again = pageSource([{ type: SHELL_USED, build: 'mac-page' }], { held });
      const t = await setup({ ...old, pages: again });
      expect(t.flow.state).toMatchObject({ step: 'version', outcome: 'reloaded_before' });
      expect(again.reload).not.toHaveBeenCalled();

      await t.flow.retry();
      await flush();

      expect(again.reload).toHaveBeenCalledOnce();
    });

    it.each([
      ['站上没有', 'none', 'no_page'],
      ['换的时候断网', 'offline', 'switch_failed'],
    ] as const)('%s：说明，不刷新；再试一次重新去要', async (_name, reason, outcome) => {
      const pages = pageSource([{ type: SHELL_NOT_THERE, reason }, { type: SHELL_USED, build: 'mac-page' }]);
      const t = await setup({ ...old, pages });
      expect(t.flow.state).toMatchObject({ step: 'version', outcome });
      expect(pages.reload).not.toHaveBeenCalled();

      await t.flow.retry();
      await flush();

      expect(pages.wanted).toEqual([OTHER, OTHER]);
      expect(pages.reload).toHaveBeenCalledOnce();
    });

    it('换好之前用户点了返回：不刷新', async () => {
      const answer = Promise.withResolvers<ShellAnswer>();
      const pages = pageSource([]);
      pages.shell.use = () => answer.promise;
      const t = await setup({ ...old, pages, start: false });
      void t.flow.start();
      await flush();
      expect(t.flow.state).toMatchObject({ step: 'version', outcome: 'switching' });

      t.flow.close();
      answer.resolve({ type: SHELL_USED, build: 'mac-page' });
      await flush();

      expect(pages.reload).not.toHaveBeenCalled();
    });

    it('换过来的网页和主机对上了：清掉刷新的标记，接着问链接', async () => {
      const pages = pageSource([]);
      pages.held.set(RELOAD_MARK, 'left by the page before');
      const t = await setup({ pages });

      expect(t.flow.state.step).toBe('ready');
      expect(pages.held.size).toBe(0);
      expect(pages.wanted).toEqual([]);
    });
  });

  it('主机不在线：等着，带上连接的状态；按现在重试、主机回来了，接着问链接', async () => {
    const t = await setup({ sockets: [{ relay: { error: 'host_offline' } }] });
    expect(t.flow.state).toMatchObject({ step: 'waiting', connection: { status: 'host_offline' } });
    expect(t.seen).toEqual([]);
    t.flow.retry();
    await flush();
    expect(t.flow.state).toMatchObject({ step: 'ready', link: { kind: 'valid' } });
    expect(t.sockets).toHaveLength(2);
  });

  it('已用、作废、过期、不对的链接：说是哪一种，不能添加，但能用已有的通行密钥登录', async () => {
    for (const code of ['passkey_link_used', 'passkey_link_revoked', 'passkey_link_expired', 'passkey_link_invalid']) {
      const t = await setup({
        routes: () => ({
          'POST /api/auth/passkey/link': () => refused(code === 'passkey_link_invalid' ? 404 : 410, code),
        }),
      });
      expect(t.flow.state, code).toMatchObject({ step: 'ready', link: { kind: 'problem', code }, canRegister: false });
      t.flow.close();
    }
  });

  it('主机现在不能配对（没加入中转等）：说原因', async () => {
    const t = await setup({ routes: () => ({ 'POST /api/auth/passkey/link': () => refused(409, 'relay_unjoined') }) });
    expect(t.flow.state).toMatchObject({ step: 'host_unavailable', reason: 'relay_unjoined' });
  });

  it('这台设备已经配对了一台主机：不连，不覆盖', async () => {
    const idb = new IDBFactory();
    await new PairingStore(idb).pair({
      relayUrl: RELAY,
      hostId: HOST_ID,
      pinnedKey: 'q83vEjRWeJq83vEjRWeJq83vEjRWeJq83vEjRWeJq80',
      hostName: 'Old',
    });
    const t = await setup({ idb });
    expect(t.flow.state).toMatchObject({ step: 'already_paired', hostName: 'Old' });
    expect(t.sockets).toEqual([]);
  });
});

describe('添加通行密钥并连接', () => {
  it('一次系统验证：取选项、建通行密钥、注册（token 和名字原样）；之后才一次写下配对和登录，告诉别的标签页，关掉候选的隧道', async () => {
    const t = await setup();
    await t.flow.register(' 我的 iPhone ');
    await flush();
    expect(t.auth.calls.map((call) => call.call)).toEqual(['register']);
    expect(paths(t.seen)).toEqual([
      'POST /api/auth/passkey/link',
      'POST /api/auth/passkey/register/options',
      'POST /api/auth/passkey/register',
    ]);
    expect(JSON.parse(t.seen[2]!.body)).toMatchObject({
      token: TOKEN,
      name: ' 我的 iPhone ',
      response: { id: 'cred_new' },
    });
    const slot = await t.store.read();
    expect(slot).toMatchObject({
      status: 'paired',
      pairing: {
        relayUrl: RELAY,
        hostId: HOST_ID,
        pinnedKey: t.keyB64,
        hostName: 'Atlas',
        generation: 1,
        session: { value: 'tok_login' },
      },
    });
    expect(t.flow.state).toMatchObject({ step: 'paired' });
    expect(t.posted).toEqual([{ generation: 1, kind: 'credentials-changed' }]);
    expect(t.sockets.every((socket) => socket.readyState === 3)).toBe(true);
  });

  it('在系统面板里取消：不注册，链接没用掉，留在原处；再点重新取选项', async () => {
    const t = await setup();
    t.auth.next.register = 'cancel';
    await t.flow.register('iPhone');
    expect(t.flow.state).toMatchObject({
      step: 'ready',
      notice: { kind: 'cancelled' },
      canRegister: true,
      pending: undefined,
    });
    expect(paths(t.seen)).not.toContain('POST /api/auth/passkey/register');
    t.auth.next.register = 'ok';
    await t.flow.register('iPhone');
    expect(paths(t.seen).filter((path) => path.endsWith('/register/options'))).toHaveLength(2);
    expect(t.flow.state.step).toBe('paired');
  });

  it('这台设备已经有这台主机的通行密钥（排除列表命中）：不说成取消，改用已有的那把登录', async () => {
    const t = await setup();
    t.auth.next.register = 'exists';
    await t.flow.register('iPhone');
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'exists' } });
    await t.flow.login();
    expect(t.flow.state.step).toBe('paired');
    expect(await t.store.paired()).toMatchObject({ hostName: 'Atlas Mini', session: { value: 'tok_login' } });
  });

  it('选项之后隧道空闲被中转关掉：注册时开新隧道，预认证 cookie 还在，照常注册', async () => {
    const t = await setup({
      routes: () => ({
        'POST /api/auth/passkey/register/options': () =>
          json({ challenge: 'c' }, 200, [
            ['set-cookie', 'vibench_preauth_register=pre_r; Max-Age=300; Path=/api/auth/passkey'],
          ]),
      }),
    });
    const idle = t.sockets[0]!;
    t.auth.webauthn.register = async () => {
      // The relay ends an anonymous tunnel after a minute idle, while the sheet is up.
      idle.text({ kind: 'error', code: 'timeout' });
      idle.farClose(4408, 'timeout');
      await flush();
      return { id: 'cred_new', type: 'public-key', response: {} };
    };
    await t.flow.register('iPhone');
    await flush();
    expect(t.sockets).toHaveLength(2);
    expect(t.flow.state.step).toBe('paired');
  });

  it('注册的回答丢了（结果未确认）：不再注册，开新隧道，用已有的通行密钥登录后保存', async () => {
    const t = await setup({ routes: () => ({ 'POST /api/auth/passkey/register': () => 'cut' }) });
    await t.flow.register('iPhone');
    await flush();
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'unknown' }, canRegister: false });
    await t.flow.register('iPhone');
    expect(paths(t.seen).filter((path) => path === 'POST /api/auth/passkey/register')).toHaveLength(1);
    await t.flow.login();
    await flush();
    expect(t.flow.state.step).toBe('paired');
    expect(t.sockets.length).toBeGreaterThanOrEqual(2);
  });

  it('取选项途中隧道断了：说连接断了、再试一次（不是结果未确认），链接没用掉，还能添加；再点照常注册', async () => {
    let options!: (request: Seen) => Reply;
    const t = await setup({
      routes: (keyB64) => {
        options = host(keyB64)['POST /api/auth/passkey/register/options']!;
        return { 'POST /api/auth/passkey/register/options': cutOnce((request) => options(request)) };
      },
    });
    await t.flow.register('iPhone');
    await flush();
    expect(t.flow.state).toMatchObject({
      step: 'ready',
      notice: { kind: 'dropped' },
      canRegister: true,
      pending: undefined,
      link: { kind: 'valid' },
    });
    expect(t.auth.calls).toEqual([]);
    await t.flow.register('iPhone');
    await flush();
    expect(t.flow.state.step).toBe('paired');
    expect(paths(t.seen).filter((path) => path === 'POST /api/auth/passkey/register')).toHaveLength(1);
  });

  it('主机不认这次验证（选项发出后 Server 重启过）：原样说出主机的话，什么都没存，链接没用掉；再点用新的选项注册', async () => {
    let refusals = 1;
    const t = await setup({
      routes: (keyB64) => {
        const register = host(keyB64)['POST /api/auth/passkey/register']!;
        return {
          'POST /api/auth/passkey/register': (request) =>
            refusals-- > 0 ? refused(401, 'passkey_failed') : register(request),
        };
      },
    });
    await t.flow.register('iPhone');
    expect(t.flow.state).toMatchObject({
      step: 'ready',
      link: { kind: 'valid' },
      notice: { kind: 'error', error: { code: 'passkey_failed' } },
      canRegister: true,
      pending: undefined,
    });
    expect(await t.store.read()).toEqual({ status: 'unpaired', generation: 0 });
    await t.flow.register('iPhone');
    expect(paths(t.seen).filter((path) => path.endsWith('/register/options'))).toHaveLength(2);
    expect(t.flow.state.step).toBe('paired');
  });

  it('系统说不支持（NotSupportedError，例如没有能用的验证器）：说这个浏览器不支持，不当成别的错误', async () => {
    const t = await setup();
    t.auth.next.register = 'not_supported';
    await t.flow.register('iPhone');
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'unsupported' }, canRegister: true });
  });

  it('添加途中链接过期或已被用掉：说是哪一种，不能再添加', async () => {
    const t = await setup({
      routes: () => ({ 'POST /api/auth/passkey/register': () => refused(410, 'passkey_link_expired') }),
    });
    await t.flow.register('iPhone');
    expect(t.flow.state).toMatchObject({
      step: 'ready',
      link: { kind: 'problem', code: 'passkey_link_expired' },
      canRegister: false,
    });
  });
});

describe('用已有的通行密钥登录', () => {
  it('链接用过了也能登录：不发注册、不再用 token；主机名用登录后主机自己报的', async () => {
    const t = await setup({
      routes: () => ({ 'POST /api/auth/passkey/link': () => refused(410, 'passkey_link_used') }),
    });
    await t.flow.login();
    await flush();
    expect(paths(t.seen)).toEqual([
      'POST /api/auth/passkey/link',
      'POST /api/auth/passkey/login/options',
      'POST /api/auth/passkey/login',
      'GET /api/relay/status',
    ]);
    expect(t.seen.slice(1).some((request) => request.body.includes(TOKEN))).toBe(false);
    expect(await t.store.paired()).toMatchObject({ hostName: 'Atlas Mini', pinnedKey: t.keyB64 });
  });

  it('主机说不认识这把钥匙（handle 和链接里的主机对得上）：说清楚，什么都不存；不让系统忘掉它（C-O1：链接里的 hostId 没经过 Noise 核对，忘钥匙只在登录页做）', async () => {
    const t = await setup();
    t.auth.next.credential = 'cred_elsewhere';
    await t.flow.login();
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'no_passkey' } });
    expect(t.auth.calls.map((call) => call.call)).not.toContain('forget');
    expect(await t.store.read()).toEqual({ status: 'unpaired', generation: 0 });
  });

  it('选中的是别的 Mac 的通行密钥（passkey_other_host）：说是别的 Mac 的，不让系统忘掉它；还能添加，换一把就登录上', async () => {
    const t = await setup();
    t.auth.next.credential = 'cred_orbit';
    t.auth.next.handle = THEIR_HANDLE;
    await t.flow.login();
    expect(t.flow.state).toMatchObject({
      step: 'ready',
      notice: { kind: 'other_host' },
      canRegister: true,
      pending: undefined,
    });
    expect(t.auth.calls.map((call) => call.call)).not.toContain('forget');
    t.auth.next.credential = 'cred_here';
    t.auth.next.handle = OUR_HANDLE;
    await t.flow.login();
    await flush();
    expect(t.flow.state.step).toBe('paired');
  });

  it('主机说「不认识、删掉了」，但钥匙的 handle 不是链接里这台主机的：照样说没有能用的，但不让系统忘掉', async () => {
    const t = await setup({
      routes: () => ({
        'POST /api/auth/passkey/login': () =>
          json({ error: { code: 'passkey_unknown', message: 'passkey_unknown', userId: 'usr_1' } }, 401),
      }),
    });
    t.auth.next.credential = 'cred_orbit';
    t.auth.next.handle = THEIR_HANDLE;
    await t.flow.login();
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'no_passkey' } });
    expect(t.auth.calls.map((call) => call.call)).not.toContain('forget');
  });

  it('取登录选项途中隧道断了：说连接断了、再试一次，不打开系统面板；再点照常登录', async () => {
    let options!: (request: Seen) => Reply;
    const t = await setup({
      routes: (keyB64) => {
        options = host(keyB64)['POST /api/auth/passkey/login/options']!;
        return { 'POST /api/auth/passkey/login/options': cutOnce((request) => options(request)) };
      },
    });
    await t.flow.login();
    await flush();
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'dropped' }, pending: undefined });
    expect(t.auth.calls).toEqual([]);
    await t.flow.login();
    await flush();
    expect(t.flow.state.step).toBe('paired');
  });

  it('登录的回答丢了：也是连接断了、再试一次（登录不用链接），换新隧道后照常登录', async () => {
    let login!: (request: Seen) => Reply;
    const t = await setup({
      routes: (keyB64) => {
        login = host(keyB64)['POST /api/auth/passkey/login']!;
        return { 'POST /api/auth/passkey/login': cutOnce((request) => login(request)) };
      },
    });
    await t.flow.login();
    await flush();
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'dropped' }, canRegister: true });
    await t.flow.login();
    await flush();
    expect(t.flow.state.step).toBe('paired');
  });

  it('系统说不支持（NotSupportedError）：说这个浏览器不支持', async () => {
    const t = await setup();
    t.auth.next.authenticate = 'not_supported';
    await t.flow.login();
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'unsupported' } });
  });

  it('在面板里取消：什么都不显示成错误', async () => {
    const t = await setup();
    t.auth.next.authenticate = 'cancel';
    await t.flow.login();
    expect(t.flow.state).toMatchObject({ step: 'ready', notice: { kind: 'cancelled' } });
  });
});

describe('保存', () => {
  it('写不进 IndexedDB：停在保存失败，不算配好；重试写进去', async () => {
    const t = await setup();
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    await t.flow.register('iPhone');
    await flush();
    expect(t.flow.state.step).toBe('save_failed');
    put.mockRestore();
    expect(await t.store.read()).toEqual({ status: 'unpaired', generation: 0 });
    await t.flow.retry();
    await flush();
    expect(t.flow.state.step).toBe('paired');
    expect(await t.store.paired()).toMatchObject({ session: { value: 'tok_login' } });
  });

  it('保存前另一个标签页配好了别的主机：不覆盖，说被占了', async () => {
    const t = await setup();
    const other = await t.store.pair({
      relayUrl: RELAY,
      hostId: `rh_${'o'.repeat(43)}`,
      pinnedKey: t.keyB64,
      hostName: 'Other',
    });
    await t.flow.register('iPhone');
    await flush();
    expect(t.flow.state).toMatchObject({ step: 'taken', hostName: 'Other' });
    expect(await t.store.paired()).toEqual(other);
  });

  it('放弃（返回）：关掉隧道，之后不再连', async () => {
    const t = await setup({ sockets: [{ relay: { error: 'host_offline' } }] });
    t.flow.close();
    t.flow.retry();
    await flush();
    expect(t.sockets).toHaveLength(1);
  });
});
