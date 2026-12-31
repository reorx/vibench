import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { connect as tcp, type Socket } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startRelay } from '../src/server.ts';
import { adminRequest } from '../src/admin.ts';
import fixture from '../../../landing-design/publish/test/access-sync.json' with { type: 'json' };
import { hashSecret } from '../src/store.ts';
import { vbJoin } from '../../../packages/connection/fixtures/relay.ts';
import * as stable from '../../../packages/connection/fixtures/stable-relay.ts';
import { parseRelayText, relayClientSchema, RELAY_SUBPROTOCOL } from '@vibench/connection/relay';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const versions = { apiVersion: 1, tunnelVersion: 1, dispatcherProtocolVersion: 10, build: 'test' };
async function setup(now?: () => number) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-net-')); const db = join(dir, 'relay.sqlite'); const socketPath = join(dir, 'admin.sock');
  const runtime = await startRelay({ db, socketPath, port: 0, now });
  cleanups.push(async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }); });
  const command = (command: string, args?: Record<string, string>) => adminRequest(socketPath, { command, ...args });
  return { runtime, db, socketPath, command, url: `ws://127.0.0.1:${runtime.port}/ws` };
}
// Waits for a child to print `text`: no time limit of its own, only the test's; fails when the child ends first, with what it printed.
// A fixed 3 s here failed whenever node started slowly on a loaded machine (KI-120).
function printed(child: ChildProcess, text: string) {
  let out = ''; let err = ''; child.stdout!.on('data', chunk => { out += chunk; }); child.stderr!.on('data', chunk => { err += chunk; });
  return new Promise<string>((resolve, reject) => {
    child.stdout!.on('data', () => { if (out.includes(text)) resolve(out); });
    child.on('close', code => reject(new Error(`exited with ${code} before printing ${text}\n${out}${err}`)));
  });
}
async function peer(url: string, first: unknown, origin?: string, machine?: string) {
  const headers = machine === undefined ? {} : { 'X-Vibench-Machine': machine };
  const ws = new WebSocket(url, RELAY_SUBPROTOCOL, { origin, headers }); const messages: any[] = []; const binary: Buffer[] = []; let code = 0;
  ws.on('message', (data, isBinary) => { if (isBinary) binary.push(Buffer.from(data as Buffer)); else messages.push(JSON.parse(data.toString())); });
  ws.on('close', value => { code = value; }); ws.on('error', () => {});
  cleanups.push(async () => { ws.terminate(); });
  await once(ws, 'open'); ws.send(JSON.stringify(first));
  const next = async (kind: string) => { await expect.poll(() => messages.find(m => m.kind === kind), { timeout: 3000 }).toBeTruthy(); return messages.find(m => m.kind === kind); };
  return { ws, messages, binary, next, code: () => code };
}
it.each([fixture.code, vbJoin.invite])('join races issue one credential, then reject both replays, replacement closes all channels before reissue', async (invite) => {
  const { runtime, socketPath, command, db, url } = await setup(() => fixture.timestamp);
  const grant = fixture.claim.response.grants[0]!;
  const id = grant.memberId;
  runtime.store.register(invite === fixture.code ? grant : { ...grant, tokenHash: hashSecret('invite', invite) });
  const joinMessage = { ...stable.clientMessages[0], invite };
  const peers = await Promise.all([peer(url, joinMessage), peer(url, joinMessage)]);
  await expect.poll(() => peers.flatMap((p) => p.messages).length).toBe(2);
  const messages = peers.flatMap((p) => p.messages);
  for (const message of messages) stable.relayServerSchema.parse(message);
  expect(messages.filter((m) => m.credential)).toHaveLength(1);
  expect(messages.find((m) => m.kind === 'error').code).toBe('invite_used');
  const { hostId, credential } = messages.find((m) => m.kind === 'joined');
  for (const replay of [joinMessage, { ...joinMessage }]) {
    const error = await (await peer(url, replay)).next('error');
    expect(error.code).toBe('invite_used');
    expect(error).not.toHaveProperty('credential');
  }
  const host = { ...stable.clientMessages[1], hostId, credential };
  const control = await peer(url, host);
  await control.next('host_ready');
  const device = await peer(url, { ...stable.clientMessages[2], hostId });
  const ticket = await control.next('incoming');
  const attach = await peer(url, { ...ticket, kind: 'attach', relayProtocol: 1, hostId });
  await attach.next('paired');
  const change = (action: string, revision: number) =>
    adminRequest(socketPath, { command: 'member.' + action, id, revision });
  const shown = await command('member.show', { id });
  expect(shown).toMatchObject({ hostId, state: 'redeemed', revision: 2 });
  expect(JSON.stringify(shown)).not.toMatch(/credential|Hash|ri_|vb_/);
  const raced = await Promise.allSettled([change('replace', 2), change('suspend', 2)]);
  expect(raced.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect((await control.next('error')).code).toBe('host_revoked');
  expect((await device.next('error')).code).toBe('host_offline');
  expect((await attach.next('error')).code).toBe('host_offline');
  const current = runtime.store.showMember(id);
  if (current.state === 'suspended') await change('resume', current.revision);
  const nextCode = 'ri_' + 'c'.repeat(43);
  const next = {
    ...grant,
    grantId: grant.leaseId,
    tokenHash: hashSecret('invite', nextCode),
    expectedRevision: runtime.store.showMember(id).revision,
  };
  expect(runtime.store.register(next).state).toBe('registered');
  await expect(change('replace', 2)).rejects.toThrow('member_revision_conflict');
  const joined = await (await peer(url, { ...joinMessage, invite: nextCode })).next('joined');
  await change('suspend', next.expectedRevision + 2);
  await runtime.close();
  const restarted = await startRelay({ db, socketPath, port: 0, now: () => fixture.timestamp });
  cleanups.push(() => restarted.close());
  expect(restarted.store.register(next).state).toBe('rejected');
  for (const frame of [host, { ...host, hostId: joined.hostId, credential: joined.credential }]) {
    const denied = await peer(`ws://127.0.0.1:${restarted.port}/ws`, frame);
    expect((await denied.next('error')).code).toBe('host_revoked');
  }
});

it('Unix admin creates/revokes; concurrent WS redemption is single-use; HTTP exposes health only', async () => {
  const { runtime, command, socketPath, url } = await setup();
  expect(statSync(socketPath).mode & 0o777).toBe(0o600);
  const invite = await command('invite.create', { note: 'network' }) as any;
  expect(invite.invite).toMatch(/^ri_[A-Za-z0-9_-]{43}$/);
  const peers = await Promise.all([peer(url, { kind: 'join', relayProtocol: 1, invite: invite.invite }), peer(url, { kind: 'join', relayProtocol: 1, invite: invite.invite })]);
  await expect.poll(() => peers.flatMap(p => p.messages).length).toBe(2);
  expect(peers.flatMap(p => p.messages).map(m => m.kind).sort()).toEqual(['error', 'joined']);
  expect(peers.flatMap(p => p.messages).find(m => m.kind === 'error').code).toBe('invite_used');
  expect(await command('invite.list')).toEqual([]);
  expect(await fetch(`http://127.0.0.1:${runtime.port}/healthz`).then(r => r.json())).toEqual({ ok: true });
  expect((await fetch(`http://127.0.0.1:${runtime.port}/admin`)).status).toBe(404);
});
it('real WS preserves bytes both ways; revoke disconnects all and restart preserves rejection', async () => {
  const { runtime, command, url, db, socketPath } = await setup(); const invite = await command('invite.create') as any;
  const joined = await (await peer(url, { kind: 'join', relayProtocol: 1, invite: invite.invite })).next('joined');
  const control = await peer(url, { kind: 'host', relayProtocol: 1, hostId: joined.hostId, credential: joined.credential, versions });
  await control.next('host_ready');
  const device = await peer(url, { kind: 'device', relayProtocol: 1, hostId: joined.hostId }); const ticket = await control.next('incoming');
  const attach = await peer(url, { ...ticket, kind: 'attach', relayProtocol: 1, hostId: joined.hostId });
  await device.next('paired'); await attach.next('paired');
  const bytes = Buffer.from([0, 255, 3, 0]); device.ws.send(bytes); attach.ws.send(bytes);
  await expect.poll(() => attach.binary[0]).toEqual(bytes); await expect.poll(() => device.binary[0]).toEqual(bytes);
  const hosts = await command('host.list') as any[]; expect(hosts[0]).toMatchObject({ bytesUp: 4, bytesDown: 4, connected: true });
  await command('host.revoke', { id: joined.hostId }); expect((await control.next('error')).code).toBe('host_revoked');
  expect((await device.next('error')).code).toBe('host_offline');
  await runtime.close();
  const restarted = await startRelay({ db, socketPath, port: 0 }); cleanups.push(() => restarted.close());
  const denied = await peer(`ws://127.0.0.1:${restarted.port}/ws`, { kind: 'host', relayProtocol: 1, hostId: joined.hostId, credential: joined.credential, versions });
  expect((await denied.next('error')).code).toBe('host_revoked');
});
it('upgrade rejects query, wrong protocol and Origin', async () => {
  const { runtime, url } = await setup();
  for (const [path, protocol, origin] of [[url + '?token=secret', RELAY_SUBPROTOCOL, undefined], [url, 'wrong', undefined], [url, RELAY_SUBPROTOCOL, 'https://evil.example']]) {
    const ws = new WebSocket(path!, protocol!, { origin }); ws.on('error', () => {});
    const [response] = await once(ws, 'unexpected-response'); expect(response).toBeTruthy(); ws.terminate();
  }
  expect(runtime.relay.stats().connections).toBe(0);
});
it('offline CLI refuses owner lock while online, then works without service and never prints raw errors', async () => {
  const { runtime, db, socketPath } = await setup();
  async function cli(args: string[]) {
    const child = spawn(process.execPath, ['src/cli.ts', ...args], { cwd: new URL('..', import.meta.url) });
    let out = ''; let err = ''; child.stdout.on('data', b => { out += b; }); child.stderr.on('data', b => { err += b; });
    const [code] = await once(child, 'exit'); return { code, out, err };
  }
  const online = await cli(['--socket', socketPath, 'invite', 'create', '--note', 'cli', '--json']);
  expect(online.code).toBe(0); expect(JSON.parse(online.out).invite).toMatch(/^ri_/);
  const locked = await cli(['--offline', '--db', db, 'host', 'list']); expect(locked.code).not.toBe(0); expect(locked.err).not.toContain(db);
  await runtime.close(); const offline = await cli(['--offline', '--db', db, 'invite', 'list']);
  expect(offline.code).toBe(0); expect(JSON.parse(offline.out)[0].note).toBe('cli');
});

it('real WS maxPayload rejects a 65536-byte message and closes the other endpoint with 1009', async () => {
  const { runtime, url } = await setup(); const joined = runtime.store.redeem(runtime.store.createInvite('large').invite);
  const control = await peer(url, { kind: 'host', relayProtocol: 1, hostId: joined.hostId, credential: joined.credential, versions }); await control.next('host_ready');
  const device = await peer(url, { kind: 'device', relayProtocol: 1, hostId: joined.hostId }); const ticket = await control.next('incoming');
  const attach = await peer(url, { ...ticket, kind: 'attach', relayProtocol: 1, hostId: joined.hostId }); await device.next('paired'); await attach.next('paired');
  device.ws.send(Buffer.alloc(65536)); await expect.poll(device.code).toBe(1009); await expect.poll(attach.code).toBe(1009);
  control.ws.send(JSON.stringify({ kind: 'ping', nonce: 'alive' })); expect((await control.next('pong')).nonce).toBe('alive');
});
it('spoofed X-Forwarded-For and X-Real-IP do not evade direct-listener pending limits', async () => {
  const { runtime, url } = await setup(); const sockets: WebSocket[] = [];
  for (let i = 0; i < 9; i++) {
    const ws = new WebSocket(url, RELAY_SUBPROTOCOL, { headers: { 'X-Forwarded-For': `192.0.2.${i}`, 'X-Real-IP': `192.0.2.${i}` } });
    sockets.push(ws); ws.on('error', () => {}); cleanups.push(async () => { ws.terminate(); });
    const messages: any[] = []; ws.on('message', data => messages.push(JSON.parse(data.toString()))); await once(ws, 'open');
    if (i === 8) await expect.poll(() => messages[0]?.code).toBe('capacity');
  }
  expect(runtime.relay.stats().connections).toBe(8);
});
it('SIGKILL releases owner lock; restart accepts existing unrevoked credential and preserves unused invitations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-crash-')); const db = join(dir, 'relay.sqlite'); const socketPath = join(dir, 'admin.sock');
  const service = spawn(process.execPath, ['test/fixtures/service.ts', db, socketPath], { cwd: new URL('..', import.meta.url) });
  const ready = printed(service, 'ready');
  cleanups.push(async () => { service.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
  const port = JSON.parse((await ready).trim()).port;
  const invite = await adminRequest(socketPath, { command: 'invite.create', note: 'crash' }) as any;
  const joined = await (await peer(`ws://127.0.0.1:${port}/ws`, { kind: 'join', relayProtocol: 1, invite: invite.invite })).next('joined');
  const unused = await adminRequest(socketPath, { command: 'invite.create', note: 'unused' }) as any;
  const exited = once(service, 'exit'); service.kill('SIGKILL'); await exited;
  const restarted = await startRelay({ db, socketPath, port: 0 }); cleanups.push(() => restarted.close());
  expect(restarted.store.listInvites()[0]?.id).toBe(unused.id);
  const control = await peer(`ws://127.0.0.1:${restarted.port}/ws`, { kind: 'host', relayProtocol: 1, hostId: joined.hostId, credential: joined.credential, versions });
  expect((await control.next('host_ready')).generation).toBeTruthy();
});

it('production entrypoint accepts pnpm argument separator, starts and shuts down cleanly', async () => {
  const { createServer } = await import('node:net'); const listener = createServer();
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = (listener.address() as { port: number }).port; await new Promise<void>(resolve => listener.close(() => resolve()));
  const dir = mkdtempSync(join(tmpdir(), 'relay-main-'));
  const child = spawn(process.execPath, ['src/main.ts', '--', '--db', join(dir, 'relay.sqlite'), '--socket', join(dir, 'admin.sock'), '--port', String(port), '--origin', 'https://app.vibench.dev', '--origin', 'https://nightly.vibench.dev'], { cwd: new URL('..', import.meta.url) });
  let exit: number | null | undefined; child.on('exit', code => { exit = code; }); const listening = printed(child, 'listening');
  cleanups.push(async () => { if (exit === undefined) { const done = once(child, 'exit'); child.kill('SIGKILL'); await done; } rmSync(dir, { recursive: true, force: true }); });
  await listening; expect(await fetch(`http://127.0.0.1:${port}/healthz`).then(r => r.json())).toEqual({ ok: true });
  const url = `ws://127.0.0.1:${port}/ws`;
  await expect(peer(url, {}, 'https://other.example')).rejects.toThrow();
  const pairs = [];
  for (const origin of ['https://app.vibench.dev', 'https://nightly.vibench.dev']) {
    const { invite } = await adminRequest(join(dir, 'admin.sock'), { command: 'invite.create' }) as { invite: string };
    const joiner = await peer(url, { ...stable.clientMessages[0], invite });
    const { hostId, credential } = await joiner.next('joined');
    const control = await peer(url, { ...stable.clientMessages[1], hostId, credential });
    await control.next('host_ready');
    const device = await peer(url, { ...stable.clientMessages[2], hostId }, origin);
    const ticket = await control.next('incoming');
    const attach = await peer(url, { ...stable.clientMessages[3], ...ticket, kind: 'attach', hostId });
    await device.next('paired');
    await attach.next('paired');
    for (const p of [joiner, control, device, attach]) {
      for (const message of p.messages) stable.relayServerSchema.parse(message);
    }
    pairs.push({ device, attach, origin });
  }
  for (const { device, attach, origin } of pairs) {
    device.ws.send(Buffer.from(origin));
    await expect.poll(() => attach.binary[0]).toEqual(Buffer.from(origin));
  }
  const done = once(child, 'exit'); child.kill('SIGTERM'); expect((await done)[0]).toBe(0);
});

async function paired(url: string, joined: { hostId: string; credential: string }, control: Awaited<ReturnType<typeof peer>>) {
  const seen = control.messages.filter(m => m.kind === 'incoming').length;
  const device = await peer(url, { kind: 'device', relayProtocol: 1, hostId: joined.hostId });
  await expect.poll(() => control.messages.filter(m => m.kind === 'incoming').length).toBe(seen + 1);
  const ticket = control.messages.filter(m => m.kind === 'incoming')[seen];
  const attach = await peer(url, { ...ticket, kind: 'attach', relayProtocol: 1, hostId: joined.hostId });
  await device.next('paired'); await attach.next('paired');
  return { device, attach, ticket };
}
it('real WS: a device leaving while the host promotes or rejects it does not close the host control', async () => {
  const { runtime, url } = await setup(); const joined = runtime.store.redeem(runtime.store.createInvite('race').invite);
  const control = await peer(url, { kind: 'host', relayProtocol: 1, hostId: joined.hostId, credential: joined.credential, versions }); await control.next('host_ready');
  const { device, ticket } = await paired(url, joined, control);
  device.ws.close(); await expect.poll(() => runtime.relay.stats().pairs).toBe(0);
  control.ws.send(JSON.stringify({ kind: 'device_state', connectionId: ticket.connectionId, state: 'authenticated' }));
  control.ws.send(JSON.stringify({ kind: 'ping', nonce: 'after-promote' }));
  await expect.poll(() => control.messages.find(m => m.kind === 'pong' || m.kind === 'error')).toEqual({ kind: 'pong', nonce: 'after-promote' });
  const pending = await peer(url, { kind: 'device', relayProtocol: 1, hostId: joined.hostId });
  await expect.poll(() => control.messages.filter(m => m.kind === 'incoming').length).toBe(2);
  pending.ws.close(); await expect.poll(() => runtime.relay.stats().pairs).toBe(0);
  control.ws.send(JSON.stringify({ kind: 'reject', connectionId: control.messages.filter(m => m.kind === 'incoming')[1].connectionId, code: 'host_busy' }));
  control.ws.send(JSON.stringify({ kind: 'ping', nonce: 'alive' }));
  await expect.poll(() => control.messages.filter(m => m.kind === 'pong').at(-1)?.nonce).toBe('alive');
  expect(control.messages.find(m => m.kind === 'error')).toBeUndefined(); expect(control.code()).toBe(0);
  expect(runtime.relay.stats().staleControl).toBe(2);
});
it('real WS: whichever end writes its last records and closes, the other end receives all of them first', async () => {
  const { runtime, url } = await setup(); const joined = runtime.store.redeem(runtime.store.createInvite('drain').invite);
  const control = await peer(url, { kind: 'host', relayProtocol: 1, hostId: joined.hostId, credential: joined.credential, versions }); await control.next('host_ready');
  const records = Array.from({ length: 64 }, (_, i) => Buffer.alloc(512, i));
  // terminate: the closer's process exits or the page unloads right after writing, without the WS close handshake.
  for (const [closer, mode] of [['attach', 'close'], ['device', 'close'], ['attach', 'terminate'], ['device', 'terminate']] as const) {
    const pair = await paired(url, joined, control);
    const [from, to] = closer === 'attach' ? [pair.attach, pair.device] : [pair.device, pair.attach];
    for (const record of records) from.ws.send(record);
    from.ws[mode]();
    await expect.poll(to.code).toBe(1000);
    expect(to.binary.length, `${closer} ${mode}`).toBe(records.length); expect(to.binary).toEqual(records);
  }
  expect(runtime.relay.stats()).toMatchObject({ pairs: 0, queuedBytes: 0 });
});
/** A masked client frame (RFC 6455 5.3); payloads under 64 KiB. */
function clientFrame(opcode: number, payload = Buffer.alloc(0)) {
  const mask = Buffer.from([1, 2, 3, 4]); const length = payload.byteLength;
  const head = length < 126 ? Buffer.from([0x80 | opcode, 0x80 | length]) : Buffer.from([0x80 | opcode, 0x80 | 126, length >> 8, length & 255]);
  return Buffer.concat([head, mask, Buffer.from(payload.map((b, i) => b ^ mask[i % 4]!))]);
}
/** A raw WS client that sends its first message, reads until `until` shows up (if given), then never reads again. */
async function rawClient(port: number, first?: unknown, until?: string) {
  const socket: Socket = tcp(port, '127.0.0.1'); let closed = false; let seen = '';
  socket.on('error', () => {}); socket.on('close', () => { closed = true; }); cleanups.push(async () => { socket.destroy(); });
  await once(socket, 'connect');
  socket.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Protocol: ${RELAY_SUBPROTOCOL}\r\n\r\n`);
  socket.on('data', chunk => { seen += chunk.toString('latin1'); });
  await expect.poll(() => seen.includes('101 Switching Protocols')).toBe(true);
  if (first) socket.write(clientFrame(1, Buffer.from(JSON.stringify(first))));
  if (until) await expect.poll(() => seen.includes(until)).toBe(true);
  socket.removeAllListeners('data'); socket.pause();
  return { socket, closed: () => closed };
}
it('real WS: WS pings from a client that never reads end its connection with bounded memory; other pairs go on (security review #1)', async () => {
  const { runtime, url } = await setup(); const port = runtime.port; const joined = runtime.store.redeem(runtime.store.createInvite('ping').invite);
  const control = await peer(url, { kind: 'host', relayProtocol: 1, hostId: joined.hostId, credential: joined.credential, versions }); await control.next('host_ready');
  const good = await paired(url, joined, control);
  // Logged in, so the three anonymous flooders below fit the per-address anonymous limit of this one loopback address.
  control.ws.send(JSON.stringify({ kind: 'device_state', connectionId: good.ticket.connectionId, state: 'authenticated' }));
  await expect.poll(() => runtime.relay.listHosts()[0]?.devices.authenticated).toBe(1);
  // 1 MiB of empty masked pings: about 175,000 of them (one 6-byte frame repeated; concatenating 175,000 frames took 0.1-0.3 s).
  const ping = clientFrame(9); const pings = Buffer.alloc(Math.floor(1024 * 1024 / ping.length) * ping.length, ping);
  // The relay cutting a flooder off shows up as EPIPE on its next write: that ends its flood, it is not a failure
  // (events.once would reject on the 'error').
  const writable = (socket: Socket) => socket.destroyed ? Promise.resolve() : new Promise<void>((resolve) => {
    const done = () => { socket.off('drain', done); socket.off('close', done); socket.off('error', done); resolve(); };
    socket.on('drain', done); socket.on('close', done); socket.on('error', done);
  });
  const flood = async (client: Awaited<ReturnType<typeof rawClient>>, mib: number) => {
    for (let i = 0; i < mib && !client.closed() && !client.socket.destroyed; i++) if (!client.socket.write(pings)) await writable(client.socket);
  };
  const before = runtime.relay.stats().connections; let peak = process.memoryUsage().heapUsed; const base = peak;
  const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage().heapUsed); }, 10);
  try {
    const pending = await rawClient(port);
    const waiting = await rawClient(port, { kind: 'device', relayProtocol: 1, hostId: joined.hostId });
    await expect.poll(() => runtime.relay.listHosts()[0]?.devices.pending).toBe(1);
    const third = rawClient(port, { kind: 'device', relayProtocol: 1, hostId: joined.hostId }, '"paired"');
    await expect.poll(() => control.messages.filter(m => m.kind === 'incoming').length).toBe(3);
    const next = control.messages.filter(m => m.kind === 'incoming')[2];
    const attach = await peer(url, { ...next, kind: 'attach', relayProtocol: 1, hostId: joined.hostId }); await attach.next('paired');
    const pairedClient = await third;
    expect(runtime.relay.stats().connections).toBe(before + 4);
    const started = performance.now();
    await Promise.all([flood(pending, 8), flood(waiting, 8), flood(pairedClient, 8)]);
    // The relay drops all three within a second or so, long before the 5-second first-message or 60-second anonymous limits.
    await expect.poll(() => runtime.relay.stats().connections, { timeout: 3000 }).toBe(before);
    expect(performance.now() - started).toBeLessThan(3000);
    await expect.poll(() => attach.code(), { timeout: 3000 }).toBe(4429);
  } finally { clearInterval(sample); }
  expect(peak - base).toBeLessThan(64 * 1024 * 1024);
  // The paired flooder's pair ends for both of its members.
  expect(runtime.relay.stats().failures.rate_limited).toBe(4);
  good.device.ws.send(Buffer.from('still paired')); await expect.poll(() => good.attach.binary.at(-1)?.toString()).toBe('still paired');
  control.ws.send(JSON.stringify({ kind: 'ping', nonce: 'after-flood' }));
  await expect.poll(() => control.messages.find(m => m.kind === 'pong' && m.nonce === 'after-flood')).toBeTruthy();
  // A client that pings now and then still gets its pong.
  const polite = await peer(url, { kind: 'device', relayProtocol: 1, hostId: joined.hostId }); let pongs = 0; polite.ws.on('pong', () => { pongs++; });
  polite.ws.ping(); await expect.poll(() => pongs).toBe(1); expect(polite.code()).toBe(0);
}, 20000);
it('real WS: a host sending a download above 4 MiB/s is slowed by TCP backpressure, not disconnected (D3)', async () => {
  const { runtime, url } = await setup(); const joined = runtime.store.redeem(runtime.store.createInvite('rate').invite);
  const control = await peer(url, { kind: 'host', relayProtocol: 1, hostId: joined.hostId, credential: joined.credential, versions }); await control.next('host_ready');
  const { device, attach } = await paired(url, joined, control);
  // 2.5 MiB: well above the 1 MiB burst, and at 4 MiB/s at least 0.34 s (6 MiB took at least 1.25 s).
  const record = Buffer.alloc(65535, 0x5a); const count = 40; const total = record.byteLength * count;
  let received = 0; device.ws.on('message', (data, binary) => { if (binary) received += (data as Buffer).byteLength; });
  const started = performance.now();
  for (let i = 0; i < count; i++) attach.ws.send(record);
  await expect.poll(() => received, { timeout: 10000, interval: 20 }).toBe(total);
  const seconds = (performance.now() - started) / 1000;
  // Above a 1 MiB burst at 4 MiB/s, the rest cannot arrive faster; allow one read chunk of debt.
  expect(seconds).toBeGreaterThanOrEqual((total - 1024 * 1024 - 128 * 1024) / (4 * 1024 * 1024));
  expect(seconds).toBeLessThan(4);
  expect(device.code()).toBe(0); expect(attach.code()).toBe(0);
  const stats = runtime.relay.stats(); expect(stats.failures.rate_limited).toBeUndefined(); expect(stats.throttles).toBeGreaterThan(0);
  device.ws.send(Buffer.from('still paired')); await expect.poll(() => attach.binary.at(-1)?.toString()).toBe('still paired');
});

it('accepts the stable outer protocol', () => {
  expect(RELAY_SUBPROTOCOL).toBe(stable.RELAY_SUBPROTOCOL);
  for (const message of stable.clientMessages)
    expect(parseRelayText(JSON.stringify(message), relayClientSchema)).toEqual(message);
});

it('only accepts canonical HTTPS origins', async () => {
  const { relayOrigins } = await import('../src/origins.ts');
  expect(relayOrigins(undefined)).toBeUndefined();
  expect(relayOrigins(['https://example.org:8443'])).toEqual(['https://example.org:8443']);
  for (const value of ['', 'http://a', 'https://a/', 'https://user@a', 'https://a?q', 'https://a#x', 'https://a/x', 'https://*.example.org'])
    expect(() => relayOrigins([value])).toThrow();
});

it.each([undefined, 'wrong-format', 'm'.repeat(43)])('accepts stable frames and binds only valid machine headers (%s)', async initial => {
  const { runtime, command, url } = await setup();
  const machine = 'm'.repeat(43);
  const invite = runtime.store.createInvite('network').invite;
  const join = { ...stable.clientMessages[0], invite };
  const first = await (await peer(url, join, undefined, initial)).next('joined');
  stable.relayServerSchema.parse(first);
  expect(await command('host.list')).toMatchObject([{ machineBound: initial === machine, replacedBy: null }]);
  const host = { ...stable.clientMessages[1], hostId: first.hostId, credential: first.credential };
  const control = await peer(url, host, undefined, initial === machine ? undefined : machine);
  stable.relayServerSchema.parse(await control.next('host_ready'));
  for (const header of [undefined, 'x'.repeat(43), 'bad']) {
    const error = await (await peer(url, join, undefined, header)).next('error');
    expect(stable.relayServerSchema.parse(error)).toMatchObject({ code: 'invite_used' });
  }
  const device = await peer(url, { ...stable.clientMessages[2], hostId: first.hostId });
  const ticket = await control.next('incoming');
  const attach = await peer(url, { ...ticket, kind: 'attach', relayProtocol: 1, hostId: first.hostId });
  await attach.next('paired');
  const next = await (await peer(url, join, undefined, machine)).next('joined');
  stable.relayServerSchema.parse(next);
  expect(next.hostId).not.toBe(first.hostId);
  expect(await control.next('error')).toMatchObject({ code: 'host_revoked' });
  expect(await device.next('error')).toMatchObject({ code: 'host_offline' });
  expect(await attach.next('error')).toMatchObject({ code: 'host_offline' });
  const listed = await command('host.list');
  expect(listed).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: first.hostId, replacedBy: next.hostId, connected: false }),
    expect.objectContaining({ id: next.hostId, machineBound: true, replacedBy: null }),
  ]));
  expect(JSON.stringify(listed)).not.toMatch(/Hash|credential|m{43}|[0-9a-f]{64}/);
});

it('only one of two simultaneous WS upgrades can replace the current registration', async () => {
  const { runtime, url } = await setup();
  const invite = runtime.store.createInvite('race').invite;
  const machine = 'r'.repeat(43);
  runtime.store.redeem(invite, machine);
  const clients = [0, 1].map(() => {
    const ws = new WebSocket(url, RELAY_SUBPROTOCOL, { headers: { 'X-Vibench-Machine': machine } });
    cleanups.push(async () => { ws.terminate(); });
    return ws;
  });
  await Promise.all(clients.map(ws => once(ws, 'open')));
  const replies = await Promise.all(clients.map(async ws => {
    const reply = once(ws, 'message');
    ws.send(JSON.stringify({ ...stable.clientMessages[0], invite }));
    return stable.relayServerSchema.parse(JSON.parse(String((await reply)[0])));
  }));
  expect(replies.map(m => m.kind === 'error' ? m.code : m.kind).sort()).toEqual(['invite_used', 'joined']);
  expect(runtime.store.listHosts()).toHaveLength(2);
});

it('a stable client can parse a full refusal and use the same invite after capacity opens', async () => {
  const { runtime, url } = await setup();
  runtime.store.seedLimit(1);
  const first = runtime.store.redeem(runtime.store.createInvite('first').invite);
  const invite = runtime.store.createInvite('second').invite;
  const join = { ...stable.clientMessages[0], invite };
  const error = await (await peer(url, join)).next('error');
  expect(stable.relayServerSchema.parse(error)).toMatchObject({ code: 'capacity' });
  runtime.store.revokeHost(first.hostId);
  stable.relayServerSchema.parse(await (await peer(url, join)).next('joined'));
});
