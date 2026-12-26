// Transport checks against the real relay and Server processes; no Dispatcher, no Agent. They run
// in `pnpm test:hosted`. Numbers refer to the acceptance criteria of the hosted PWA plan.
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { RELAY_PROTOCOL, RELAY_SUBPROTOCOL } from '@vibench/connection/relay';
import { encodeFrame } from '@vibench/connection/tunnel';
import { API_VERSION } from '@vibench/connection/version';
import { E2E_DIR } from '../src/run.ts';
import { RP_ID, TunnelHarness, type TunnelOptions, WEB_ORIGIN, hostPublicKey, serverHooks } from '../src/tunnel/harness.ts';
import { TransportError, versions } from '../src/tunnel/device.ts';
import { parseOffer } from '../src/tunnel/offer.ts';
import { SoftAuthenticator } from '../src/tunnel/soft-authenticator.ts';
import { waitFor } from '../src/wait.ts';

const harnesses: TunnelHarness[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});
async function start(options: TunnelOptions = {}): Promise<TunnelHarness> {
  const harness = new TunnelHarness(options);
  harnesses.push(harness);
  return harness.start();
}

/**
 * Registers a passkey through the tunnel from a pairing link made on the local entry, connecting with
 * what the link says; the device ends up logged in.
 */
async function enrol(h: TunnelHarness, name = 'transport phone') {
  const link = await h.localApi('POST', '/api/passkey-links');
  const offer = parseOffer(link.json.url, WEB_ORIGIN);
  expect(offer).toMatchObject({ format: 1, relayUrl: h.url, hostId: h.hostId, hostPublicKey: hostPublicKey(h.stateDir) });
  const { token } = offer;
  const device = await h.device(new Uint8Array(Buffer.from(offer.hostPublicKey, 'base64url')));
  // Only a valid token gets the host's name.
  expect((await device.request('/api/auth/passkey/link', 'POST', { token })).json.host).toEqual({
    id: h.hostId,
    name: h.hostName,
    publicKey: offer.hostPublicKey,
  });
  const authenticator = new SoftAuthenticator();
  const options = await device.request('/api/auth/passkey/register/options', 'POST', { token });
  expect(options.status).toBe(200);
  expect((await h.relayDevices()).authenticated).toBe(0);
  const registered = await device.request('/api/auth/passkey/register', 'POST', {
    token,
    name,
    response: authenticator.register({
      challenge: options.json.challenge,
      origin: WEB_ORIGIN,
      rpId: RP_ID,
      userId: options.json.user.id,
    }),
  });
  expect(registered.status, registered.text).toBe(200);
  return { device, authenticator, token };
}

const contains = (records: { bytes: Uint8Array }[], secret: string) =>
  records.some((record) => Buffer.from(record.bytes).includes(Buffer.from(secret)));

describe('the Server of another checkout (ui-bench --compare)', () => {
  it('is spoken to in the API version it has, not in this checkout\'s', async () => {
    const h = await start({
      checkout: resolve(E2E_DIR, '..', '..'),
      serverEnv: serverHooks({ apiVersion: API_VERSION - 1 }),
    });
    expect(h.hostApiVersion).toBe(API_VERSION - 1);
    expect((await h.localApi('GET', '/api/passkeys')).status).toBe(200);
  });
});

it('three 4 MiB uploads survive a five-second pause of the host behind the relay', async () => {
  const h = await start();
  const { device } = await enrol(h);
  const grants: number[] = [];
  const ready = Promise.withResolvers<void>();
  const host = h.server.child;
  let resume: ReturnType<typeof setTimeout> | undefined;
  const beforeUpload = async (credit: number) => {
    grants.push(credit);
    if (grants.length === 3) {
      // Only the Server started by this harness. Inject a stall while all three windows fill.
      process.kill(host.pid, 'SIGSTOP');
      resume = setTimeout(() => {
        if (host.running) process.kill(host.pid, 'SIGCONT');
        resume = undefined;
      }, 5000);
      ready.resolve();
    }
    await ready.promise;
  };
  try {
    // JSON string including the two quotes is exactly 4 MiB.
    const payload = 'x'.repeat(4 * 1024 * 1024 - 2);
    const results = await Promise.all(
      [1, 2, 3].map((i) =>
        device.request('/api/attachments?name=' + i + '.txt', 'POST', payload, [], { beforeUpload }),
      ),
    );
    expect(grants).toEqual([262144, 262144, 262144]);
    for (const result of results) {
      expect(result.status).toBe(201);
      expect(result.json.upload.size).toBe(4 * 1024 * 1024);
    }
    expect((await device.request('/api/projects')).status).toBe(200);
  } finally {
    clearTimeout(resume);
    if (resume && host.running) process.kill(host.pid, 'SIGCONT');
  }
});

describe('11 · the relay only carries opaque records', () => {
  it('requests, responses, cookies, link tokens and passkey data never appear in a relayed frame', async () => {
    const h = await start();
    const { device, authenticator, token } = await enrol(h, 'secret-device-name');
    expect((await device.request('/api/projects')).status).toBe(200);
    await waitFor('the relay to count the device as authenticated', async () => (await h.relayDevices()).authenticated === 1, {
      timeoutMs: 5000,
      everyMs: 50,
    });
    // The same passkey logs in on another channel, answering with the user handle it was registered with.
    const other = await h.device();
    const challenge = (await other.request('/api/auth/passkey/login/options', 'POST')).json.challenge;
    const login = await other.request(
      '/api/auth/passkey/login',
      'POST',
      authenticator.login({ challenge, origin: WEB_ORIGIN, rpId: RP_ID }),
    );
    expect(login.status, login.text).toBe(200);
    expect((await other.request('/api/projects')).status).toBe(200);
    const session = device.cookies.get('vibench_session')!;
    const secrets = [
      token,
      session,
      other.cookies.get('vibench_session')!,
      authenticator.userHandle!,
      'secret-device-name',
      'vibench_session',
      'vibench_preauth_register',
      '/api/auth/passkey/register',
      '/api/projects',
      'webauthn.create',
      'webauthn.get',
      'userHandle',
      'clientDataJSON',
      '"kind":"versions"',
      '"kind":"request"',
    ];
    const records = h.proxy.records;
    expect(records.length).toBeGreaterThan(10);
    for (const secret of secrets) expect(contains(records, secret), secret).toBe(false);
    // Text frames carry only the outer protocol: ids, tickets and versions, never business data.
    const text = h.proxy.frames
      .filter((frame) => !frame.binary)
      .map((frame) => Buffer.from(frame.bytes).toString())
      .join('\n');
    for (const secret of [token, session, authenticator.userHandle!, 'secret-device-name', '/api/'])
      expect(text.includes(secret), secret).toBe(false);
  });
});

describe('12 · a relay posing as the host', () => {
  it('a different static key cannot complete the handshake; the pin is untouched and the host stays usable', async () => {
    const h = await start();
    const wrong = new Uint8Array(32).fill(1);
    await expect(h.device(wrong)).rejects.toThrow();
    expect(wrong).toEqual(new Uint8Array(32).fill(1));
    expect((await (await h.device()).request('/api/version')).status).toBe(200);
  });
});

describe('13 · replay', () => {
  it('replaying a recorded first handshake and its transport records executes nothing', async () => {
    const h = await start();
    const { device } = await enrol(h);
    const passkey = (await device.request('/api/passkeys')).json.passkeys[0];
    expect((await device.request(`/api/passkeys/${passkey.id}`, 'PATCH', { name: 'replayed-name' })).status).toBe(200);
    const recorded = [...device.sent];
    expect((await h.localApi('PATCH', `/api/passkeys/${passkey.id}`, { name: 'local-name' })).status).toBe(200);

    const raw = new WebSocket(h.url, RELAY_SUBPROTOCOL);
    const received: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      raw.on('open', () =>
        raw.send(JSON.stringify({ kind: 'device', relayProtocol: RELAY_PROTOCOL, hostId: h.hostId })),
      );
      raw.on('message', (data, binary) => {
        if (!binary) {
          if (JSON.parse(data.toString()).kind === 'paired') for (const record of recorded) raw.send(record);
          return;
        }
        received.push(data as Buffer);
      });
      raw.on('close', () => resolve());
      raw.on('error', reject);
    });
    // The host answered the replayed first message with a fresh reply, then closed on the first old record.
    expect(received.length).toBeLessThanOrEqual(2);
    expect((await h.localApi('GET', '/api/passkeys')).json.passkeys[0].name).toBe('local-name');
  });

  // One host for the four, each on a channel and a passkey of its own; the replay goes last, since its
  // first copy is a real request that deletes that passkey.
  it('a tampered, reordered, oversized or replayed record closes the channel without business effects', async () => {
    const h = await start();
    for (const mode of ['tamper', 'reorder', 'oversize', 'replay'] as const) {
      const { device } = await enrol(h, `${mode} phone`);
      const before = (await h.localApi('GET', '/api/passkeys')).json.passkeys;
      const passkey = before.find((p: { name: string }) => p.name === `${mode} phone`);
      const remove = (id: number) =>
        encodeFrame({
          kind: 'request',
          id,
          method: 'DELETE',
          path: `/api/passkeys/${passkey.id}`,
          headers: [['cookie', `vibench_session=${device.cookies.get('vibench_session')}`]],
          apiVersion: API_VERSION,
          tunnelVersion: versions.tunnelVersion,
        });
      const first = device.transport!.seal(remove(device.nextId()));
      const second = device.transport!.seal(encodeFrame({ kind: 'end', id: 99, direction: 'request' }));
      if (mode === 'tamper') {
        first[10] = first[10]! ^ 1;
        device.ws.send(first);
      }
      if (mode === 'replay') {
        device.ws.send(first);
        device.ws.send(first);
      }
      if (mode === 'reorder') {
        device.ws.send(second);
        device.ws.send(first);
      }
      if (mode === 'oversize') device.ws.send(new Uint8Array(65536));
      await waitFor(`the channel to close (${mode})`, () => device.closed, { timeoutMs: 5000, everyMs: 20 });
      const after = (await h.localApi('GET', '/api/passkeys')).json.passkeys;
      // Only the replay's first copy ran: exactly its own passkey is gone.
      expect(after.map((p: { id: string }) => p.id), mode).toEqual(
        before.map((p: { id: string }) => p.id).filter((id: string) => mode !== 'replay' || id !== passkey.id),
      );
      expect((await fetch(`${h.local}/healthz`)).status).toBe(200);
      // enrol() expects no logged-in channel at the relay.
      await waitFor('the relay to drop the channel', async () => (await h.relayDevices()).authenticated === 0, {
        timeoutMs: 5000,
        everyMs: 50,
      });
    }
  });
});

describe('14 · what a channel can reach', () => {
  it('no Dispatcher, Agent, CLI or password login, whatever the device puts in its headers; the local entry stays the local one whatever is in its', async () => {
    const h = await start();
    const device = await h.device();
    for (const path of [
      '/dispatcher/pair',
      '/dispatcher/install.sh',
      '/agent/v1/issues',
      '/cli/download/darwin-arm64',
      '/healthz',
      '/api/auth/login',
      '/api/../healthz',
      '/api/%2e%2e/agent/v1/issues',
      '/api//auth/login',
    ]) {
      await expect(
        device.request(path, 'POST', { username: h.server.username, password: h.server.password }),
        path,
      ).rejects.toMatchObject({ code: 'route_not_allowed' });
    }
    const forged: [string, string][] = [
      ['x-vibench-ingress', 'local'],
      ['host', '127.0.0.1'],
      ['origin', 'http://127.0.0.1'],
      ['x-forwarded-for', '127.0.0.1'],
    ];
    expect((await device.request('/api/auth/methods', 'GET', undefined, forged)).json).toMatchObject({
      ingress: 'tunnel',
      password: false,
      accountMissing: false,
    });
    expect((await device.request('/api/auth/me', 'GET', undefined, forged)).status).toBe(401);
    const local = await fetch(`${h.local}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...h.localVersions },
      body: JSON.stringify({ username: h.server.username, password: h.server.password }),
    });
    device.cookies.set('vibench_session', local.headers.getSetCookie()[0]!.split(';')[0]!.split('=')[1]!);
    expect((await device.request('/api/projects')).status).toBe(401);
    expect(device.closed).toBe(false);

    // Nor do headers make the local entry another one: the password logs in there, a passkey never.
    for (const ingress of ['public', 'tunnel', 'local']) {
      const headers = {
        'content-type': 'application/json',
        'x-vibench-ingress': ingress,
        'x-forwarded-for': '203.0.113.9',
        'x-forwarded-host': 'app.vibench.dev',
        'x-forwarded-proto': 'https',
        origin: 'https://app.vibench.dev',
        ...h.localVersions,
      };
      const post = (path: string, body: unknown) =>
        fetch(h.local + path, { method: 'POST', headers, body: JSON.stringify(body) });
      const { username, password } = h.server;
      expect((await post('/api/auth/login', { username, password })).status, ingress).toBe(200);
      const methods = await (await fetch(`${h.local}/api/auth/methods`, { headers })).json();
      expect(methods, ingress).toMatchObject({ ingress: 'local', password: true, passkey: false, accountMissing: false });
      for (const path of ['link', 'register/options', 'register', 'login/options', 'login']) {
        const response = await post(`/api/auth/passkey/${path}`, { token: 'A'.repeat(43), name: 'x', response: {} });
        expect(response.status, `${ingress} ${path}`).toBe(403);
        expect(await response.json(), `${ingress} ${path}`).toMatchObject({ error: { code: 'tunnel_required' } });
        expect(response.headers.getSetCookie(), `${ingress} ${path}`).toEqual([]);
      }
    }
  });
});

describe('17 · a lost response', () => {
  it('the write runs once; the device reports outcome_unknown, reconnects and reads the result without resending', async () => {
    const h = await start();
    const { device } = await enrol(h);
    const passkey = (await device.request('/api/passkeys')).json.passkeys[0];
    // The PATCH goes up as four records: request, response credit, body, end. The first one down after them is its
    // answer: cut there. Not the second one down: a cancel of the GET above (answered before its own end had come)
    // may still be on its way, and would be counted.
    let up = 0;
    let cut = false;
    h.proxy.fault = (frame) => {
      if (frame.role !== 'device' || cut) return 'forward';
      if (frame.direction === 'up') up++;
      else if (up >= 4) cut = true;
      return cut ? 'close' : 'forward';
    };
    await expect(
      device.request(`/api/passkeys/${passkey.id}`, 'PATCH', { name: 'renamed-once' }),
    ).rejects.toMatchObject({ code: 'outcome_unknown' });
    expect(cut).toBe(true);
    expect((await h.localApi('GET', '/api/passkeys')).json.passkeys[0].name).toBe('renamed-once');
    expect((await h.localApi('PATCH', `/api/passkeys/${passkey.id}`, { name: 'changed-locally' })).status).toBe(200);
    const fresh = await h.device();
    fresh.cookies.set('vibench_session', device.cookies.get('vibench_session')!);
    expect((await fresh.request('/api/passkeys')).json.passkeys[0].name).toBe('changed-locally');
    await expect(device.request('/api/passkeys')).rejects.toBeInstanceOf(TransportError);
  });
});

// 18 (anonymous devices beyond the limits, a control-frame flood): test/hosted.test.ts「18 · pressure」, with the
// hosted page as the logged-in device; the flood's own channel closing is also apps/server/test/tunnel-data.test.ts.

describe('logout and versions', () => {
  it('logout delivers a complete 204; the host ends the channel after its linger (5 s, here 1 s) and the relay drops the authenticated count', async () => {
    const h = await start({ lingerMs: 1000 });
    const { device } = await enrol(h);
    await waitFor('authenticated at the relay', async () => (await h.relayDevices()).authenticated === 1, {
      timeoutMs: 5000,
      everyMs: 50,
    });
    const stream = device.nextId();
    device.send({
      kind: 'request',
      id: stream,
      method: 'GET',
      path: '/api/stream',
      headers: [['cookie', `vibench_session=${device.cookies.get('vibench_session')}`]],
      apiVersion: API_VERSION,
      tunnelVersion: versions.tunnelVersion,
    });
    device.send({ kind: 'credit', id: stream, direction: 'response', bytes: 262144 });
    device.send({ kind: 'end', id: stream, direction: 'request' });
    await waitFor(
      'the SSE ready event',
      () => device.frames.some((frame) => frame.metadata.kind === 'body' && frame.metadata.id === stream),
      { timeoutMs: 5000, everyMs: 20 },
    );
    expect(
      Buffer.from(
        device.frames.find((frame) => frame.metadata.kind === 'body' && frame.metadata.id === stream)!.body).toString(),
    ).toMatch(/^data: \{"type":"ready"/);
    expect((await device.request('/api/auth/logout', 'POST')).status).toBe(204);
    // The Web closes the channel itself after logout; this device does not, so the host does after its linger.
    const loggedOut = Date.now();
    await waitFor('the channel to end', () => device.closed, { timeoutMs: 5000, everyMs: 20 });
    // Not before: the linger is there so the 204 gets through the relay first.
    expect(Date.now() - loggedOut).toBeGreaterThanOrEqual(900);
    await waitFor('the relay to forget the login', async () => (await h.relayDevices()).authenticated === 0, {
      timeoutMs: 5000,
      everyMs: 50,
    });
  });

  it('a device with another API version learns the host versions and gets no business frame', async () => {
    const h = await start();
    const device = await h.device(h.pin, { ...versions, apiVersion: API_VERSION + 1 });
    expect((await device.ready).apiVersion).toBe(API_VERSION);
    // Anything but leaving is refused once the versions differ.
    device.send({ kind: 'ping', nonce: 'after-mismatch' });
    await waitFor('the mismatched channel to close', () => device.closed, { timeoutMs: 5000, everyMs: 20 });
    expect(device.frames).toEqual([]);
    const opened = await h.device();
    expect((await opened.request('/api/version')).status).toBe(200);
  });
});

describe('10, 19 · relay off and relay restart', () => {
  it('off ends every channel while the local entry works; on brings channels back', async () => {
    const h = await start();
    const device = await h.device();
    await h.hostCli(['off']);
    await waitFor('the channel to end', () => device.closed, { timeoutMs: 5000, everyMs: 20 });
    expect((await fetch(`${h.local}/healthz`)).status).toBe(200);
    await expect(h.device()).rejects.toThrow();
    await h.hostCli(['on']);
    await h.connected();
    expect((await (await h.device()).request('/api/version')).status).toBe(200);
  });

  it('a restarted relay brings the host back by itself; the local entry never stops', async () => {
    const h = await start();
    const device = await h.device();
    await h.relay.stop();
    await waitFor('the channel to end', () => device.closed, { timeoutMs: 5000, everyMs: 20 });
    expect((await fetch(`${h.local}/healthz`)).status).toBe(200);
    expect((await h.localApi('GET', '/api/projects')).status).toBe(200);
    await h.startRelay();
    await h.connected();
    expect((await (await h.device()).request('/api/version')).status).toBe(200);
  });
});
