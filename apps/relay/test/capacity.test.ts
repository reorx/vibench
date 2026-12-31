import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RELAY_JOIN_OUTCOMES, RELAY_SUBPROTOCOL, type RelayServer } from '@vibench/connection/relay';
import { afterEach, expect, it } from 'vitest';
import WebSocket from 'ws';
import { adminRequest } from '../src/admin.ts';
import { Relay, type Peer } from '../src/relay.ts';
import { startRelay } from '../src/server.ts';
import { hashSecret, Store } from '../src/store.ts';
import { createChecker, syncOnce } from '../src/sync.ts';
import fixture from './fixtures/admission-sync.json' with { type: 'json' };

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const secret = fixture.secret;
const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';
const code = (i: number) => `vb_0${[...String(i).padStart(25, '0')].map((d) => alphabet[Number(d)]).join('')}`;
const uuid = (kind: 'm' | 'g' | 'l', i: number) =>
  `${{ m: 'aaaaaaaa', g: 'bbbbbbbb', l: 'cccccccc' }[kind]}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
const inDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'relay-capacity-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function open(path: string, now: () => number = Date.now) {
  const store = Store.open(path, now);
  cleanups.push(() => store.close());
  return store;
}
function seedHosts(store: Store, count: number) {
  store.sql.exec('BEGIN');
  const insert = store.sql.prepare(
    "INSERT INTO hosts(id, credentialHash, note, joinedAt) VALUES (?, 'x', 'seed', 'then')",
  );
  for (let i = 0; i < count; i++) insert.run(`seed${i}`);
  store.sql.exec('COMMIT');
}
/** A code the way the survey site registers it: tied to a member through a grant. */
function linked(store: Store, i: number, expiresAt = inDays(3)) {
  store.register({
    memberId: uuid('m', i),
    grantId: uuid('g', i),
    leaseId: uuid('l', i),
    expectedRevision: 0,
    tokenHash: hashSecret('invite', code(i)),
    expiresAt,
  });
  return code(i);
}

/** Current capacity rule plus the old site's queued refusal. */
function survey(mode: 'rule' | 'down' | 'hang' | 'wrong' | 'always' | 'legacy' = 'rule') {
  const state = { mode, calls: [] as any[], reports: [] as any[], inflight: 0, peak: 0 };
  const fetcher = async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (state.mode === 'down') throw new TypeError('network');
    if (path === '/access/claim') return Response.json({ version: 1, grants: [] });
    if (path === '/access/capacity') {
      state.reports.push(await req.json());
      return new Response(null, { status: 204 });
    }
    if (path !== '/access/admit') return new Response(null, { status: 204 });
    const body: any = await req.json();
    state.calls.push(body);
    state.inflight++;
    state.peak = Math.max(state.peak, state.inflight);
    try {
      if (state.mode === 'hang')
        await new Promise((_, reject) => req.signal.addEventListener('abort', () => reject(req.signal.reason)));
      if (state.mode === 'wrong')
        return Response.json({ version: 1, memberId: body.memberId, grantId: body.grantId, decision: 'maybe' });
      if (state.mode === 'always')
        return Response.json({ version: 1, memberId: body.memberId, grantId: body.grantId, decision: 'admit' });
      return Response.json({
        version: 1,
        memberId: body.memberId,
        grantId: body.grantId,
        decision: state.mode === 'legacy' ? 'queued' : body.used < body.limit ? 'admit' : 'full',
      });
    } finally {
      state.inflight--;
    }
  };
  return Object.assign(fetcher, { state });
}

// --- fixtures shared with the survey site ---------------------------------------------------------------------

it('the shared admission samples are exactly what the relay signs and accepts, with nothing personal in them', async () => {
  const dir = tempDir();
  const store = open(join(dir, 'relay.sqlite'), () => fixture.timestamp);
  const posts: Request[] = [];
  const check = createChecker(store, {
    secret,
    nonce: () => fixture.admit.nonce,
    fetcher: async (req) => {
      posts.push(req);
      return Response.json(fixture.admit.responses.admit);
    },
  });
  await expect(
    check(
      { memberId: fixture.admit.body.memberId, grantId: fixture.admit.body.grantId, limit: 300, used: 299 },
      new AbortController().signal,
    ),
  ).resolves.toBe('admit');
  const sent = posts[0]!;
  expect(sent.url).toBe('https://vibench.dev/access/admit');
  expect(sent.redirect).toBe('error');
  expect(sent.headers.get('X-Access-Signature')).toBe(fixture.admit.signature);
  expect(await sent.text()).toBe(fixture.admit.rawBody);
  store.seedLimit(300);
  seedHosts(store, 299);
  const reports: Request[] = [];
  await syncOnce(store, {
    secret,
    nonce: () => fixture.capacity.nonce,
    fetcher: async (req) => {
      if (req.url.endsWith('/claim')) return Response.json({ version: 1, grants: [] });
      reports.push(req);
      return new Response(null, { status: 204 });
    },
  });
  expect(reports).toHaveLength(1);
  expect(reports[0]!.url).toBe('https://vibench.dev/access/capacity');
  expect(reports[0]!.headers.get('X-Access-Signature')).toBe(fixture.capacity.signature);
  expect(await reports[0]!.text()).toBe(fixture.capacity.rawBody);
  const text = JSON.stringify(fixture);
  expect(text).not.toMatch(/@|vb_|ri_|tokenHash|credential|rh_|rc_/);
  expect(fixture.admit.rawBody.length).toBeLessThan(200);
  for (const bad of fixture.admit.unusable) {
    const checker = createChecker(store, {
      secret,
      fetcher: async () =>
        bad.body === null
          ? new Response(null, { status: bad.status })
          : Response.json(bad.body, { status: bad.status }),
    });
    await expect(
      checker(
        { memberId: fixture.admit.body.memberId, grantId: fixture.admit.body.grantId, limit: 300, used: 299 },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  }
});

// --- the limit itself -----------------------------------------------------------------------------------------

it('redeem rechecks the limit in its own transaction for manual and linked codes, and revoking a host frees one seat', () => {
  const store = open(join(tempDir(), 'relay.sqlite'));
  store.seedLimit(3);
  seedHosts(store, 2);
  const first = linked(store, 1);
  const second = linked(store, 2);
  const manual = store.createInvite('manual').invite;
  expect(store.redeem(first).hostId).toMatch(/^rh_/);
  expect(store.capacity()).toEqual({ limit: 3, used: 3 });
  expect(() => store.redeem(second)).toThrow('relay_full');
  expect(() => store.redeem(manual)).toThrow('relay_full_manual');
  // A refusal consumes nothing: the invites are still open and the member can still be admitted later.
  expect(store.listInvites()).toHaveLength(2);
  expect(store.showMember(uuid('m', 2))).toMatchObject({ state: 'registered' });
  store.revokeHost('seed0');
  expect(store.redeem(manual).hostId).toMatch(/^rh_/);
  expect(() => store.redeem(second)).toThrow('relay_full');
});
it('a store without a limit (self-hosted) never refuses, and an expired linked code says it can be renewed', () => {
  let now = 1_800_000_000_000;
  const store = open(join(tempDir(), 'relay.sqlite'), () => now);
  expect(store.capacity()).toBeUndefined();
  seedHosts(store, 400);
  const manual = store.createInvite('manual').invite;
  expect(store.redeem(manual).hostId).toMatch(/^rh_/);
  const renewable = linked(store, 1, new Date(now + 3 * 86400000).toISOString());
  now += 4 * 86400000;
  expect(() => store.redeem(renewable)).toThrow('invite_expired_linked');
  expect(() => store.screen(renewable)).toThrow('invite_expired_linked');
  const manualExpired = store.createInvite('old').invite;
  now += 8 * 86400000;
  expect(() => store.redeem(manualExpired)).toThrow('invite_expired');
});
it('raising names the current and the target value: repeating a confirmation, or a stale one, never adds more', () => {
  const store = open(join(tempDir(), 'relay.sqlite'));
  expect(() => store.raiseLimit(300, 400)).toThrow('capacity_not_enforced');
  store.seedLimit(300);
  expect(store.raiseLimit(300, 400)).toEqual({ limit: 400, changed: true });
  expect(store.raiseLimit(300, 400)).toEqual({ limit: 400, changed: false });
  expect(() => store.raiseLimit(300, 500)).toThrow('capacity_conflict');
  expect(() => store.raiseLimit(400, 400)).toThrow('capacity_invalid');
  expect(() => store.raiseLimit(400, 399)).toThrow('capacity_invalid');
  expect(() => store.raiseLimit(400, 100001)).toThrow('capacity_invalid');
  expect(store.capacity()).toMatchObject({ limit: 400 });
  expect(store.sql.prepare('SELECT count(*) AS n FROM capacity_changes').get()).toEqual({ n: 1 });
});
it('the limit lives in the database: reopening keeps it, the start flag cannot lower it, and nothing can lower or delete it', () => {
  const path = join(tempDir(), 'relay.sqlite');
  let store = open(path);
  store.seedLimit(300);
  store.raiseLimit(300, 350);
  seedHosts(store, 10);
  store.close();
  store = open(path);
  store.seedLimit(300);
  expect(store.capacity()).toEqual({ limit: 350, used: 10 });
  expect(() => store.sql.exec('UPDATE capacity SET hostLimit = 10')).toThrow();
  expect(() => store.sql.exec('DELETE FROM capacity')).toThrow();
  expect(store.capacity()).toMatchObject({ limit: 350 });
});

// --- migration, backup and restore ----------------------------------------------------------------------------

it('a database from before this change gets the capacity tables in place, still at schema 2, and a failed upgrade changes nothing', () => {
  const dir = tempDir();
  const path = join(dir, 'relay.sqlite');
  let store = open(path);
  store.close();
  const old = new DatabaseSync(path);
  old.exec(
    'DROP TRIGGER capacity_no_lower; DROP TRIGGER capacity_keep; DROP TABLE capacity_changes; DROP TABLE capacity',
  );
  old.exec(`INSERT INTO hosts(id, credentialHash, note, joinedAt) VALUES ('h', 'x', 'm', 't')`);
  old.close();
  store = open(path);
  expect(store.sql.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 2 });
  expect(store.capacity()).toBeUndefined();
  store.seedLimit(300);
  expect(store.capacity()).toEqual({ limit: 300, used: 1 });
  store.close();
  // A conflicting table of the same name makes the upgrade fail: all of it is rolled back and the lock is released.
  const broken = join(dir, 'broken.sqlite');
  open(broken).close();
  const db = new DatabaseSync(broken);
  db.exec(
    'DROP TRIGGER capacity_no_lower; DROP TRIGGER capacity_keep; DROP TABLE capacity_changes; DROP TABLE capacity; CREATE TABLE capacity (x)',
  );
  db.close();
  expect(() => Store.open(broken)).toThrow();
  const check = new DatabaseSync(broken);
  expect(check.prepare("SELECT name FROM sqlite_master WHERE name = 'capacity_changes'").get()).toBeUndefined();
  check.exec('DROP TABLE capacity');
  check.close();
  expect(open(broken).capacity()).toBeUndefined();
});
it('the backup program of the release and the six-hourly job reads a limited database, and a restore keeps the limit and the roster', () => {
  const dir = tempDir();
  const path = join(dir, 'relay.sqlite');
  const store = open(path);
  store.seedLimit(300);
  store.raiseLimit(300, 320);
  seedHosts(store, 5);
  store.revokeHost('seed0');
  const reader = readFileSync(new URL('../../../deploy/hosted/remote.py', import.meta.url), 'utf8').match(
    /SNAPSHOT_READER = """([\s\S]*?)"""/,
  )?.[1];
  expect(reader).toBeTruthy();
  const run = spawnSync('python3', ['-I', '-', path], { input: reader, maxBuffer: 64 * 1024 * 1024 });
  expect(run.status, String(run.stderr)).toBe(0);
  store.close();
  // Restore: a fresh directory holding only the snapshot, as after a disaster.
  const restoredPath = join(tempDir(), 'relay.sqlite');
  writeFileSync(restoredPath, run.stdout, { mode: 0o600 });
  const restored = open(restoredPath);
  expect(restored.capacity()).toEqual({ limit: 320, used: 4 });
  expect(restored.listHosts().filter((h) => h.revokedAt)).toHaveLength(1);
  expect(() => restored.sql.exec('UPDATE capacity SET hostLimit = 1')).toThrow();
  expect(() => restored.sql.exec('DELETE FROM capacity')).toThrow();
});
it('a limit the hosts already exceed pauses new joins only: nobody is removed and existing hosts still authenticate', () => {
  const store = open(join(tempDir(), 'relay.sqlite'));
  const host = store.redeem(store.createInvite('first').invite);
  store.seedLimit(2);
  seedHosts(store, 3);
  expect(store.capacity()).toEqual({ limit: 2, used: 4 });
  expect(() => store.redeem(store.createInvite('manual').invite)).toThrow('relay_full_manual');
  expect(store.authenticate(host.hostId, host.credential).id).toBe(host.hostId);
  expect(store.listHosts().filter((h) => !h.revokedAt)).toHaveLength(4);
});

// --- the relay engine: serial checks, timeouts, outcomes --------------------------------------------------------

class FakePeer implements Peer {
  bufferedAmount = 0;
  closed = 0;
  messages: RelayServer[] = [];
  sendJson(message: RelayServer) {
    this.messages.push(message);
  }
  sendBinary(_data: Uint8Array, done: (error?: Error) => void) {
    done();
  }
  pause() {}
  resume() {}
  close(code: number) {
    this.closed = code;
  }
  last() {
    return this.messages.at(-1) as any;
  }
}
function engine(limit: number, fetcher = survey(), hosts = limit - 1) {
  const dir = tempDir();
  let now = 1_800_000_000_000;
  const store = open(join(dir, 'relay.sqlite'), () => now);
  store.seedLimit(limit);
  seedHosts(store, hosts);
  const relay = new Relay(
    store,
    { joinBurst: 100, joinPerMinute: 100, joinGlobalPerMinute: 1000 },
    () => now,
    createChecker(store, { secret, fetcher }),
  );
  cleanups.push(() => relay.shutdown());
  const join_ = (invite: string, outcomes = true, machine?: string) => {
    const peer = new FakePeer();
    relay.accept(peer, '1', outcomes, machine);
    relay.receive(peer, JSON.stringify({ kind: 'join', relayProtocol: 1, invite }), false);
    return peer;
  };
  return {
    store,
    relay,
    fetcher,
    join: join_,
    advance: (ms: number) => {
      now += ms;
      relay.tick();
    },
    grant: (i: number) => linked(store, i, new Date(now + 3 * 86400000).toISOString()),
  };
}
const settled = (peer: FakePeer) => expect.poll(() => peer.messages.length).toBeGreaterThan(0);

it('only valid, unused codes reach the survey site, so it cannot be flooded with junk', async () => {
  const e = engine(5, survey());
  const used = e.grant(1);
  e.store.redeem(used);
  const revoked = e.grant(2);
  const revokedInvite = e.store.listInvites().find((i) => i.note === '')!;
  e.store.revokeInvite(revokedInvite.id);
  const junk = [code(99), used, revoked, `ri_${'a'.repeat(43)}`];
  for (const invite of junk) {
    const peer = e.join(invite);
    await settled(peer);
    expect(peer.last().kind).toBe('error');
  }
  expect(e.fetcher.state.calls).toHaveLength(0);
});
it.each(['rule', 'legacy'] as const)('rejects %s without promising a place or spending the code', async (mode) => {
  const f = survey(mode);
  const e = engine(2, f, 2);
  const a = e.grant(1);
  for (let i = 0; i < 2; i++) {
    const peer = e.join(a);
    await settled(peer);
    expect(peer.last().code).toBe('relay_full_manual');
  }
  e.store.revokeHost('seed0');
  f.state.mode = 'rule';
  const again = e.join(a);
  await settled(again);
  expect(again.last().kind).toBe('joined');
});
it('an older client that does not offer the join outcomes gets the generic refusal it already understood', async () => {
  const e = engine(2, survey(), 2);
  const full = e.join(e.grant(1), false);
  await settled(full);
  expect(full.last()).toMatchObject({ kind: 'error', code: 'capacity' });
  expect(full.closed).toBe(4429);
  const manual = e.join(e.store.createInvite('m').invite, false);
  await settled(manual);
  expect(manual.last().code).toBe('capacity');
  const down = engine(5, survey('down'), 1);
  const checking = down.join(down.grant(1), false);
  await settled(checking);
  expect(checking.last().code).toBe('service_unavailable');
  const expired = engine(5, survey(), 1);
  const code1 = expired.grant(1);
  expired.advance(5 * 86400000);
  const renew = expired.join(code1, false);
  await settled(renew);
  expect(renew.last().code).toBe('invite_expired');
  const renewNew = expired.join(code1, true);
  await settled(renewNew);
  expect(renewNew.last().code).toBe('invite_expired_linked');
});
it('manual codes are held to the same hard limit and tell the user to ask the maintainer', async () => {
  const e = engine(2, survey(), 2);
  const peer = e.join(e.store.createInvite('manual').invite);
  await settled(peer);
  expect(peer.last().code).toBe('relay_full_manual');
  expect(e.fetcher.state.calls).toHaveLength(0);
  expect(e.store.listInvites()).toHaveLength(1);
});
it('an unreachable, wrong or silent survey site never queues anyone and never uses the code', async () => {
  for (const mode of ['down', 'wrong'] as const) {
    const e = engine(5, survey(mode), 1);
    const peer = e.join(e.grant(1));
    await settled(peer);
    expect(peer.last()).toMatchObject({ code: 'relay_checking', retryAfterMs: 5000 });
    expect(peer.closed).toBe(4503);
    expect(e.store.listInvites()).toHaveLength(1);
  }
  const hang = engine(5, survey('hang'), 1);
  const silent = hang.join(hang.grant(1));
  await expect.poll(() => hang.fetcher.state.calls.length).toBe(1);
  expect(silent.messages).toHaveLength(0);
  hang.advance(hang.relay.config.joinCheckMs - 1);
  expect(silent.messages).toHaveLength(0);
  hang.advance(1);
  await settled(silent);
  expect(silent.last().code).toBe('relay_checking');
  expect(hang.store.listInvites()).toHaveLength(1);
  // Not even a late answer can use the code afterwards.
  expect(hang.relay.stats().connections).toBe(0);
});
it('checks run one at a time, the waiting line is bounded, and someone who leaves while waiting is not admitted', async () => {
  const f = survey('hang');
  const e = engine(50, f, 1);
  const peers = Array.from({ length: e.relay.config.joinQueue + 3 }, (_, i) => e.join(e.grant(i + 1)));
  const refused = peers.slice(e.relay.config.joinQueue);
  for (const peer of refused) {
    await settled(peer);
    expect(peer.last().code).toBe('relay_checking');
  }
  expect(f.state.calls).toHaveLength(1);
  expect(f.state.peak).toBe(1);
  e.relay.disconnect(peers[0]!);
  await expect.poll(() => f.state.calls.length).toBe(2);
  f.state.mode = 'rule';
  e.advance(e.relay.config.joinCheckMs);
  expect(e.store.capacity()).toEqual({ limit: 50, used: 1 });
});
it('a limit that cannot be read stops new joins and says it could not check', async () => {
  const e = engine(5, survey(), 1);
  e.store.sql.exec('ALTER TABLE capacity RENAME TO capacity_gone');
  const peer = e.join(e.store.createInvite('manual').invite);
  await settled(peer);
  expect(peer.last().code).toBe('relay_checking');
  expect(e.store.listHosts()).toHaveLength(1);
});

// --- real WebSocket, Unix socket, restart -------------------------------------------------------------------------

async function service(dir: string, f: ReturnType<typeof survey> | undefined, hostLimit?: number) {
  const socketPath = join(dir, 'admin.sock');
  const runtime = await startRelay({
    db: join(dir, 'relay.sqlite'),
    socketPath,
    port: 0,
    hostLimit,
    config: { joinBurst: 100, joinPerMinute: 100, joinGlobalPerMinute: 1000 },
    ...(f ? { sync: { secret, fetcher: f } } : {}),
  });
  let closed = false;
  const close = async () => {
    if (!closed) {
      closed = true;
      await runtime.close();
    }
  };
  cleanups.push(close);
  return {
    runtime,
    close,
    socketPath,
    url: `ws://127.0.0.1:${runtime.port}/ws`,
    admin: (command: string, args?: object) => adminRequest(socketPath, { command, ...args }),
  };
}
async function joiner(url: string, invite: string, outcomes = true) {
  const ws = new WebSocket(url, outcomes ? [RELAY_SUBPROTOCOL, RELAY_JOIN_OUTCOMES] : RELAY_SUBPROTOCOL);
  const messages: any[] = [];
  let closeCode = 0;
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  ws.on('close', (c) => {
    closeCode = c;
  });
  ws.on('error', () => {});
  cleanups.push(() => {
    ws.terminate();
  });
  await once(ws, 'open');
  ws.send(JSON.stringify({ kind: 'join', relayProtocol: 1, invite }));
  await expect.poll(() => messages.length, { timeout: 5000 }).toBeGreaterThan(0);
  await expect.poll(() => closeCode, { timeout: 5000 }).not.toBe(0);
  return { message: messages[0], closeCode };
}

it('with 299 hosts, twelve joins at once for the last seat admit exactly one; the rest keep their codes, even when they retry', async () => {
  const f = survey();
  const s = await service(tempDir(), f, 300);
  seedHosts(s.runtime.store, 299);
  const invites = Array.from({ length: 12 }, (_, i) => linked(s.runtime.store, i + 1));
  const results = await Promise.all(invites.map((invite) => joiner(s.url, invite)));
  expect(results.filter((r) => r.message.kind === 'joined')).toHaveLength(1);
  expect(results.filter((r) => r.message.code === 'relay_full_manual')).toHaveLength(11);
  expect(s.runtime.store.capacity()).toEqual({ limit: 300, used: 300 });
  expect(f.state.peak).toBe(1);
  const retry = await Promise.all(invites.map((invite) => joiner(s.url, invite)));
  expect(retry.filter((r) => r.message.kind === 'joined')).toHaveLength(0);
  // The admin sees the same numbers and nothing else moves.
  expect(await s.admin('capacity.show')).toEqual({ enforced: true, limit: 300, used: 300, free: 0 });
  const manual = await joiner(s.url, ((await s.admin('invite.create', { note: 'later' })) as any).invite);
  expect(manual.message.code).toBe('relay_full_manual');
});
it('raising the limit through the private socket lets the next person in; repeating the confirmation adds nothing', async () => {
  const f = survey();
  const s = await service(tempDir(), f, 2);
  seedHosts(s.runtime.store, 2);
  const invite = linked(s.runtime.store, 1);
  expect((await joiner(s.url, invite)).message.code).toBe('relay_full_manual');
  expect(await s.admin('capacity.raise', { from: 2, to: 3 })).toEqual({ limit: 3, changed: true });
  expect(await s.admin('capacity.raise', { from: 2, to: 3 })).toEqual({ limit: 3, changed: false });
  await expect(s.admin('capacity.raise', { from: 2, to: 9 })).rejects.toThrow('capacity_conflict');
  expect((await joiner(s.url, invite)).message.kind).toBe('joined');
  expect(await s.admin('capacity.show')).toEqual({ enforced: true, limit: 3, used: 3, free: 0 });
  await expect(s.admin('capacity.raise', { from: 3, to: 2 })).rejects.toThrow('capacity_invalid');
});
it('restarting or restoring keeps the limit and the roster, and with the survey site gone existing hosts still connect while new ones are paused', async () => {
  const dir = tempDir();
  const f = survey();
  let s = await service(dir, f, 5);
  seedHosts(s.runtime.store, 2);
  const host = (await joiner(s.url, linked(s.runtime.store, 1))).message;
  expect(host.kind).toBe('joined');
  await s.admin('capacity.raise', { from: 5, to: 6 });
  await s.close();
  f.state.mode = 'down';
  s = await service(dir, f, 5);
  expect(await s.admin('capacity.show')).toEqual({ enforced: true, limit: 6, used: 3, free: 3 });
  const paused = await joiner(s.url, linked(s.runtime.store, 2), true);
  expect(paused.message.code).toBe('relay_checking');
  const control = new WebSocket(s.url, RELAY_SUBPROTOCOL);
  const seen: any[] = [];
  control.on('error', (e) => console.log('CONTROL ERROR', e));
  control.on('message', (data) => seen.push(JSON.parse(data.toString())));
  cleanups.push(() => {
    control.terminate();
  });
  await once(control, 'open');
  control.send(
    JSON.stringify({
      kind: 'host',
      relayProtocol: 1,
      hostId: host.hostId,
      credential: host.credential,
      versions: { apiVersion: 1, tunnelVersion: 1, dispatcherProtocolVersion: 10, build: 'test' },
    }),
  );
  await expect.poll(() => seen.some((m) => m.kind === 'host_ready')).toBe(true);
  expect(((await s.admin('invite.list')) as any[]).length).toBe(1);
});
it('a relay with a limit and no survey channel still refuses to guess: linked codes wait, manual codes obey the limit', async () => {
  const s = await service(tempDir(), undefined, 3);
  seedHosts(s.runtime.store, 2);
  expect((await joiner(s.url, linked(s.runtime.store, 1))).message.code).toBe('relay_checking');
  const manual = ((await s.admin('invite.create', { note: 'ok' })) as any).invite;
  expect((await joiner(s.url, manual)).message.kind).toBe('joined');
  expect((await joiner(s.url, ((await s.admin('invite.create', { note: 'no' })) as any).invite)).message.code).toBe(
    'relay_full_manual',
  );
});
it('the upgrade accepts the join outcomes next to the relay protocol and nothing else', async () => {
  const s = await service(tempDir(), survey(), 300);
  for (const [protocols, ok] of [
    [[RELAY_SUBPROTOCOL, RELAY_JOIN_OUTCOMES], true],
    [[RELAY_SUBPROTOCOL], true],
    [[RELAY_JOIN_OUTCOMES], false],
    [[RELAY_SUBPROTOCOL, 'other'], false],
  ] as const) {
    const ws = new WebSocket(s.url, [...protocols]);
    ws.on('error', () => {});
    cleanups.push(() => {
      ws.terminate();
    });
    const opened = await Promise.race([
      once(ws, 'open').then(() => true),
      once(ws, 'unexpected-response').then(() => false),
      once(ws, 'error').then(() => false),
    ]);
    expect(opened, protocols.join()).toBe(ok);
    if (ok) expect(ws.protocol).toBe(RELAY_SUBPROTOCOL);
  }
});

it('the join rate limits still come first: a flood from one address is refused before it can reach the survey site', async () => {
  const f = survey();
  const dir = tempDir();
  let now = 1_800_000_000_000;
  const store = open(join(dir, 'relay.sqlite'), () => now);
  store.seedLimit(2);
  seedHosts(store, 2);
  const relay = new Relay(store, {}, () => now, createChecker(store, { secret, fetcher: f }));
  cleanups.push(() => relay.shutdown());
  const invite = linked(store, 1, new Date(now + 3 * 86400000).toISOString());
  const peers = Array.from({ length: 9 }, () => {
    const peer = new FakePeer();
    relay.accept(peer, '9', true);
    relay.receive(peer, JSON.stringify({ kind: 'join', relayProtocol: 1, invite }), false);
    return peer;
  });
  await expect.poll(() => peers.every((p) => p.messages.length > 0)).toBe(true);
  expect(peers.filter((p) => p.last().code === 'rate_limited')).toHaveLength(4);
  expect(peers.filter((p) => p.last().code === 'relay_full_manual')).toHaveLength(5);
  expect(f.state.calls).toHaveLength(5);
});
it('a relay killed with SIGKILL comes back with the raised limit and the roster, whatever the start flag says', async () => {
  const dir = tempDir();
  const socketPath = join(dir, 'admin.sock');
  const db = join(dir, 'relay.sqlite');
  const child = spawn(process.execPath, ['test/fixtures/service.ts', db, socketPath, '2'], {
    cwd: new URL('..', import.meta.url),
  });
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit');
      child.kill('SIGKILL');
      await done;
    }
  });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  await expect.poll(() => out.includes('ready'), { timeout: 10000 }).toBe(true);
  const url = `ws://127.0.0.1:${JSON.parse(out.trim()).port}/ws`;
  const manual = async (note: string) =>
    ((await adminRequest(socketPath, { command: 'invite.create', note })) as any).invite;
  expect((await joiner(url, await manual('one'))).message.kind).toBe('joined');
  expect((await joiner(url, await manual('two'))).message.kind).toBe('joined');
  expect((await joiner(url, await manual('three'))).message.code).toBe('relay_full_manual');
  await adminRequest(socketPath, { command: 'capacity.raise', from: 2, to: 3 });
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
  const back = await service(dir, undefined, 2);
  expect(await back.admin('capacity.show')).toEqual({ enforced: true, limit: 3, used: 2, free: 1 });
  expect((await joiner(back.url, await manual('four'))).message.kind).toBe('joined');
  expect((await joiner(back.url, await manual('five'))).message.code).toBe('relay_full_manual');
});
it('the private command line shows and confirms the limit, online and offline, with fixed error codes', async () => {
  const dir = tempDir();
  const s = await service(dir, survey(), 4);
  // Asynchronous: the relay under test runs in this process and must keep answering while the command waits.
  const run = (...args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, ['src/cli.ts', ...args], { cwd: new URL('..', import.meta.url) });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  const online = (...args: string[]) => run('--socket', s.socketPath, ...args);
  expect(JSON.parse((await online('capacity', 'show')).stdout)).toEqual({ enforced: true, limit: 4, used: 0, free: 4 });
  expect(JSON.parse((await online('capacity', 'raise', '--from', '4', '--to', '6')).stdout)).toEqual({
    limit: 6,
    changed: true,
  });
  expect(JSON.parse((await online('capacity', 'raise', '--from', '4', '--to', '6')).stdout)).toEqual({
    limit: 6,
    changed: false,
  });
  for (const [args, code] of [
    [['capacity', 'raise', '--from', '4', '--to', '9'], 'capacity_conflict'],
    [['capacity', 'raise', '--from', '6', '--to', '5'], 'capacity_invalid'],
    [['capacity', 'raise', '--from', 'x', '--to', '9'], 'capacity_invalid'],
  ] as const) {
    const failed = await online(...args);
    expect(failed.status).toBe(1);
    expect(failed.stderr.trim()).toBe(code);
  }
  await s.close();
  const offline = await run('--offline', '--db', join(dir, 'relay.sqlite'), 'capacity', 'show');
  expect(JSON.parse(offline.stdout)).toEqual({ enforced: true, limit: 6, used: 0, free: 6 });
  const none = await run('--offline', '--db', join(tempDir(), 'relay.sqlite'), 'capacity', 'show');
  expect(JSON.parse(none.stdout)).toEqual({ enforced: false });
  expect(
    (
      await run('--offline', '--db', join(tempDir(), 'relay.sqlite'), 'capacity', 'raise', '--from', '1', '--to', '2')
    ).stderr.trim(),
  ).toBe('capacity_not_enforced');
});

it('even a survey site that wrongly admits everyone cannot take the relay past its limit, and nobody is told they are queued', async () => {
  const f = survey('always');
  const s = await service(tempDir(), f, 300);
  seedHosts(s.runtime.store, 299);
  const invites = Array.from({ length: 5 }, (_, i) => linked(s.runtime.store, i + 1));
  const results = await Promise.all(invites.map((invite) => joiner(s.url, invite)));
  expect(results.filter((r) => r.message.kind === 'joined')).toHaveLength(1);
  expect(results.filter((r) => r.message.code === 'relay_full_manual')).toHaveLength(4);
  expect(s.runtime.store.capacity()).toEqual({ limit: 300, used: 300 });
  expect(s.runtime.store.listInvites()).toHaveLength(4);
});

it('rejoins immediately at the hard limit without checking or queuing, but pauses if capacity is unreadable', () => {
  const e = engine(300);
  const invite = e.grant(1);
  const machine = 'm'.repeat(43);
  const old = e.store.redeem(invite, machine);
  const events = e.store.pendingEvents();
  const joined = e.join(invite, true, machine).last();
  expect(joined.kind).toBe('joined');
  expect(joined.hostId).not.toBe(old.hostId);
  expect(e.store.capacity()).toEqual({ limit: 300, used: 300 });
  expect(e.relay.stats().joinQueue).toBe(0);
  expect(e.store.pendingEvents()).toEqual(events);
  e.store.sql.exec('DROP TABLE capacity');
  expect(e.join(invite, true, machine).last().code).toBe('relay_checking');
  expect(e.store.authenticate(joined.hostId, joined.credential).id).toBe(joined.hostId);
  expect(e.fetcher.state.calls).toHaveLength(0);
});

it('seed 417: first joins and same-machine rejoins never exceed the limit', async () => {
  const e = engine(4, survey(), 0);
  const invites = Array.from({ length: 10 }, (_, i) => e.grant(i + 1));
  const joined = new Set<number>();
  let seed = 417;
  for (let i = 0; i < 40; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const id = seed % invites.length;
    const { limit } = e.store.capacity()!;
    if (i === 20) e.store.raiseLimit(limit, limit + 2);
    const peer = e.join(invites[id]!, true, String(id).repeat(43));
    await settled(peer);
    const current = e.store.capacity()!;
    if (joined.has(id) || joined.size < current.limit) {
      expect(peer.last().kind).toBe('joined');
      joined.add(id);
    } else expect(peer.last().code).toBe('relay_full_manual');
    expect(current.used).toBe(joined.size);
    expect(current.used).toBeLessThanOrEqual(current.limit);
  }
});
