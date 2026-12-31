import { randomToken, Store } from './store.ts';
import { defaults, type RelayConfig, type Limits } from './config.ts';
import { addressKey, Bucket, Rates } from './limits.ts';
import type { AdmitInput } from './sync.ts';
import { parseRelayText, relayFirstSchema, relayControlSchema, relayCloseCodes, relayErrorCodes, RELAY_RECORD_MAX_BYTES,
  type RelayFirst, type RelayControl, type RelayServer, type RelayErrorCode } from '@vibench/connection/relay';

export interface Peer {
  readonly bufferedAmount: number;
  sendJson(message: RelayServer): void;
  sendBinary(data: Uint8Array, done: (error?: Error) => void): void;
  pause(): void;
  resume(): void;
  close(code: number, reason: string): void;
}
type HostMessage = Extract<RelayFirst, { kind: 'host' }>;
/** ip: the address key (addressKey) that per-address limits count. pings: its WS-level ping bucket, made at the first ping. */
interface Client { peer: Peer; ip: string; since: number; role: 'pending' | 'joining' | 'control' | 'device' | 'attach'; host?: Host; pair?: Pair; pings?: Bucket; outcomes?: boolean; join?: Join; machine?: { value: string; snapshot: number } }
/** One join waiting for, or running, its turn: the checks and the redeem happen one join at a time. */
interface Join { client: Client; invite: string; link?: { memberId: string; grantId: string }; deadline: number; controller: AbortController; done: boolean }
/** Asks the survey site whether a member may take a seat now. Rejects on any failure. */
export type Checker = (input: AdmitInput, signal: AbortSignal) => Promise<'admit' | 'full' | 'queued'>;
/** What a client that did not offer the join outcomes (RELAY_JOIN_OUTCOMES) is told instead: codes its strict reader knows. */
const legacy: Partial<Record<RelayErrorCode, [RelayErrorCode, number]>> = {
  relay_full: ['capacity', 60000], relay_waiting: ['capacity', 60000], relay_full_manual: ['capacity', 60000],
  relay_checking: ['service_unavailable', 5000], invite_expired_linked: ['invite_expired', 0],
};
/** replies: answers (reject, device_state) the relay's incoming messages still allow without spending the control bucket. */
interface Host { id: string; generation: string; control: Client; versions: HostMessage['versions']; bucket: Bucket; replies: number; lastPong: number; lastPing: number; nonce?: string; pairs: Set<Pair> }
/** throttled: the source is over its byte rate; its socket stays paused until the bucket debt is repaid. */
interface Direction { source: Client; target: Client; queue: Uint8Array[]; bytes: number; sending: boolean; bucket: Bucket; throttled: boolean; blockedAt?: number }
/** closing: one member left normally; records it already sent still drain to the other member, bounded by closeDrainMs. */
interface Pair { id: string; token?: string; host: Host; device: Client; attach?: Client; created: number; anonymousSince: number; authenticated: boolean; directions: Direction[]; closed: boolean; closing?: { gone: Client; since: number } }

export class Relay {
  readonly config: Limits;
  readonly store: Store;
  readonly now: () => number;
  private readonly log: NonNullable<RelayConfig['log']>;
  private clients = new Map<Peer, Client>();
  private hosts = new Map<string, Host>();
  private pairs = new Map<string, Pair>();
  private rates: Rates;
  private failures: Record<string, number> = {}; private reported: Record<string, number> = {};
  private queuedBytes = 0; private queuePeak = 0; private bytes = 0; private replacements = 0; private disconnects = 0; private staleControl = 0; private throttles = 0;
  private attachCount = 0; private attachTotalMs = 0; private attachMaxMs = 0;
  private flow = new Map<string, { up: number; down: number }>();
  private joins: Join[] = []; private joining = false; private readonly checker?: Checker;
  private lastFlush: number; private lastSeen: number; private lastReport: number;
  constructor(store: Store, config: RelayConfig = {}, now: () => number = Date.now, checker?: Checker) {
    this.store = store; this.now = now; this.checker = checker;
    this.config = { ...defaults, ...config }; this.log = config.log ?? (() => {});
    this.rates = new Rates(this.config.rateKeys); this.lastFlush = this.lastSeen = this.lastReport = now();
  }
  accept(peer: Peer, address: string, outcomes = false, machine?: string): boolean {
    const ip = addressKey(address); const pending = [...this.clients.values()].filter(c => c.role === 'pending');
    if (pending.length >= this.config.pendingGlobal || pending.filter(c => c.ip === ip).length >= this.config.pendingPerIp) {
      this.error(peer, 'capacity'); return false;
    }
    const binding = machine ? { value: machine, snapshot: this.store.joinSnapshot() } : undefined;
    this.clients.set(peer, { peer, ip, role: 'pending', since: this.now(), outcomes, machine: binding }); return true;
  }
  /**
   * A WS-level ping; true when the caller should answer it. Heartbeats in this protocol are JSON or tunnel frames, so no
   * client needs these, but an occasional one still gets its pong. Pinging faster than pingPerSecond, or while the socket
   * is not taking what the relay already wrote, ends the connection: unread pongs would otherwise pile up in memory
   * (security review #1).
   */
  ping(peer: Peer): boolean {
    const client = this.clients.get(peer); if (!client) return false;
    const now = this.now(); client.pings ??= new Bucket(this.config.pingPerSecond, this.config.pingBurst, now);
    if (client.pings.take(now) && peer.bufferedAmount <= this.config.pongBufferBytes) return true;
    this.fail(client, 'rate_limited'); return false;
  }
  // Network boundary: only known error codes escape; neither parser nor database exceptions are logged.
  receive(peer: Peer, data: string | Uint8Array, binary: boolean) {
    const client = this.clients.get(peer); if (!client) return;
    try {
      if (client.pair?.attach) {
        if (!binary) return this.closePair(client.pair, 'invalid_message');
        const payload = typeof data === 'string' ? Buffer.from(data) : data;
        if (payload.byteLength > RELAY_RECORD_MAX_BYTES) return this.closePair(client.pair, undefined, 1009);
        return this.forward(client.pair, client, payload);
      }
      if (binary) return this.fail(client, 'invalid_message');
      const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
      if (client.role === 'pending') this.first(client, parseRelayText(text, relayFirstSchema));
      else if (client.role === 'control') this.control(client, parseRelayText(text, relayControlSchema));
      else this.fail(client, 'invalid_message');
    } catch (error) {
      const code = error instanceof Error && relayErrorCodes.includes(error.message as RelayErrorCode) ? error.message as RelayErrorCode : 'invalid_message';
      this.fail(client, code);
    }
  }
  private first(client: Client, message: RelayFirst) {
    const c = this.config; const now = this.now(); const ip = client.ip;
    if (message.kind === 'join') {
      if (!this.rates.take('join:global', now, c.joinGlobalPerMinute / 60, c.joinGlobalPerMinute) || !this.rates.take(`join:${ip}`, now, c.joinPerMinute / 60, c.joinBurst)) return this.fail(client, 'rate_limited');
      return this.join(client, message.invite);
    }
    const machine = client.machine?.value;
    client.machine = undefined;
    if (message.kind === 'host') {
      // Other addresses filling the limiter table skip this address's limit instead of refusing the attempt: only a
      // credential that verifies gets in, so a registered host can always reconnect (security review #6).
      const key = `host:${ip}`;
      if (!this.rates.full(key, now) && !this.rates.take(key, now, c.hostPerMinute / 60, c.hostBurst)) return this.fail(client, 'rate_limited');
      this.store.authenticate(message.hostId, message.credential, machine);
      const old = this.hosts.get(message.hostId);
      const host: Host = { id: message.hostId, generation: randomToken('', 16), control: client, versions: message.versions,
        bucket: new Bucket(c.controlPerSecond, c.controlBurst, now), replies: 0, lastPong: now, lastPing: now, pairs: new Set() };
      client.role = 'control'; client.host = host; this.hosts.set(host.id, host);
      if (old) { this.replacements++; this.closeHost(old, 'host_replaced'); }
      this.store.record(host.id, 0, 0);
      client.peer.sendJson({ kind: 'host_ready', generation: host.generation, heartbeatMs: 20000 });
      this.log({ code: 'host_ready', host: host.id.slice(0, 11) }); return;
    }
    if (message.kind === 'device') return this.device(client, message.hostId);
    this.attach(client, message);
  }
  /**
   * Used codes never reach the survey site. A matching machine can replace its own host locally.
   * A relay with a hard limit takes new joins through one line, one at a time: check with the survey site, then redeem in
   * its own immediate transaction. The network wait holds no transaction and never outlives joinCheckMs.
   */
  private join(client: Client, invite: string) {
    let link: Join['link'];
    let rejoin: Client['machine'];
    try { link = this.store.screen(invite); }
    catch (error) {
      if (!(error instanceof Error && error.message === 'invite_used' && client.machine)) throw error;
      rejoin = client.machine;
    }
    let capped: boolean;
    try { capped = !!this.store.capacity(); } catch { return this.fail(client, 'relay_checking'); }
    if (rejoin) {
      const { joined, oldHostId } = this.store.rejoin(invite, rejoin.value, rejoin.snapshot);
      this.disconnectRevoked(oldHostId);
      return this.sendJoined(client, joined);
    }
    if (!capped) return this.finishJoin(client, invite);
    if (this.joins.length >= this.config.joinQueue) return this.fail(client, 'relay_checking');
    const join: Join = { client, invite, link, deadline: this.now() + this.config.joinCheckMs, controller: new AbortController(), done: false };
    client.role = 'joining'; client.join = join; this.joins.push(join); this.pump();
  }
  private pump() {
    if (this.joining) return;
    const next = this.joins.find(join => !join.done); if (!next) { this.joins = []; return; }
    this.joining = true;
    void this.runJoin(next).finally(() => { this.joining = false; this.joins = this.joins.filter(join => !join.done); this.pump(); });
  }
  // Top-level boundary for a join: every failure becomes one known code; nothing leaks the cause.
  private async runJoin(join: Join) {
    const { client } = join;
    try {
      const cap = this.store.capacity();
      if (cap && join.link) {
        if (!this.checker) throw new Error('relay_checking');
        const decision = await this.checker({ memberId: join.link.memberId, grantId: join.link.grantId, limit: cap.limit, used: cap.used }, join.controller.signal);
        if (join.done) return;
        if (decision !== 'admit') { join.done = true; return this.fail(client, 'relay_full_manual'); }
      }
      if (join.done || this.clients.get(client.peer) !== client) return;
      this.finishJoin(client, join.invite); join.done = true;
    } catch (error) {
      if (join.done) return;
      join.done = true;
      const code = error instanceof Error && relayErrorCodes.includes(error.message as RelayErrorCode) ? error.message as RelayErrorCode : 'relay_checking';
      // Older clients interpret relay_full as a promise of email notification.
      this.fail(client, code === 'relay_full' ? 'relay_full_manual' : code);
    }
  }
  private finishJoin(client: Client, invite: string) {
    this.sendJoined(client, this.store.redeem(invite, client.machine?.value));
  }
  private sendJoined(client: Client, joined: ReturnType<Store['redeem']>) {
    client.peer.sendJson({ kind: 'joined', ...joined });
    this.clients.delete(client.peer); client.peer.close(1000, 'joined');
  }
  private device(client: Client, hostId: string) {
    const host = this.hosts.get(hostId); if (!host) return this.fail(client, 'host_offline');
    const c = this.config; const now = this.now();
    if (!this.rates.take(`device:${client.ip}`, now, c.deviceIpPerMinute / 60, c.deviceIpPerMinute) ||
      !this.rates.take(`device:${client.ip}:${hostId}`, now, c.devicePerMinute / 60, c.deviceBurst)) return this.fail(client, 'rate_limited');
    // Reserve the pair maximum before admission: a noisy peer cannot consume an existing pair's share.
    if (!this.hasRoom(host, client.ip, false) || (this.pairs.size + 1) * c.pairQueueBytes > c.totalQueueBytes) return this.fail(client, 'capacity');
    const pair: Pair = { id: randomToken('', 16), token: randomToken(), host, device: client, created: now, anonymousSince: now,
      authenticated: false, directions: [], closed: false };
    client.role = 'device'; client.host = host; client.pair = pair; host.pairs.add(pair); this.pairs.set(pair.id, pair);
    host.control.peer.sendJson({ kind: 'incoming', generation: host.generation, connectionId: pair.id, attachToken: pair.token! });
    // The host answers with a reject, or with a promotion and maybe a later downgrade; late answers count too.
    host.replies += 2;
  }
  private attach(client: Client, message: Extract<RelayFirst, { kind: 'attach' }>) {
    const pair = this.pairs.get(message.connectionId);
    if (!pair || !pair.token || pair.token !== message.attachToken || pair.host.id !== message.hostId ||
      pair.host.generation !== message.generation || this.hosts.get(message.hostId) !== pair.host || this.now() - pair.created >= this.config.attachMs) {
      return this.fail(client, 'attach_invalid');
    }
    pair.token = undefined; pair.attach = client; client.role = 'attach'; client.pair = pair; client.host = pair.host;
    pair.directions = [this.direction(pair.device, client), this.direction(client, pair.device)];
    const messageOut: RelayServer = { kind: 'paired', connectionId: pair.id, versions: pair.host.versions };
    pair.device.peer.sendJson(messageOut); client.peer.sendJson(messageOut);
    const elapsed = this.now() - pair.created; this.attachCount++; this.attachTotalMs += elapsed; this.attachMaxMs = Math.max(this.attachMaxMs, elapsed);
  }
  private direction(source: Client, target: Client): Direction {
    return { source, target, queue: [], bytes: 0, sending: false, throttled: false, bucket: new Bucket(this.config.bytesPerSecond, this.config.byteBurst, this.now()) };
  }
  private control(client: Client, message: RelayControl) {
    const host = client.host!;
    // Answers to the relay's own incoming never spend the control bucket: anyone who knows the hostId can make the
    // host refuse devices as fast as admission allows, and must not get it closed that way (security review #2).
    const reply = message.kind === 'reject' || message.kind === 'device_state';
    if (reply && host.replies > 0) host.replies--;
    else if (!host.bucket.take(this.now())) return this.fail(client, 'rate_limited');
    if (message.kind === 'ping') { client.peer.sendJson({ kind: 'pong', nonce: message.nonce }); return; }
    if (message.kind === 'pong') { if (host.nonce === message.nonce) { host.lastPong = this.now(); host.nonce = undefined; } return; }
    const pair = this.pairs.get(message.connectionId);
    // The device can leave while the host's answer is in flight; the host cannot know, so this is not its protocol error.
    if (!pair || pair.host !== host || pair.closing) { this.staleControl++; return; }
    if (message.kind === 'reject') { this.closePair(pair, 'service_unavailable'); return; }
    const authenticated = message.state === 'authenticated';
    if (pair.authenticated === authenticated) return;
    if (!pair.attach) return this.fail(client, 'invalid_message');
    if (!this.hasRoom(host, pair.device.ip, authenticated)) return this.closePair(pair, 'capacity');
    pair.authenticated = authenticated; if (!authenticated) pair.anonymousSince = this.now();
  }
  private hasRoom(host: Host, ip: string, authenticated: boolean) {
    const all = [...this.pairs.values()].filter(p => p.authenticated === authenticated);
    const own = all.filter(p => p.host === host); const c = this.config;
    return authenticated ? own.length < c.authenticatedPerHost && all.length < c.authenticatedGlobal :
      own.length < c.anonymousPerHost && all.length < c.anonymousGlobal && own.filter(p => p.device.ip === ip).length < c.anonymousPerIpHost &&
      all.filter(p => p.device.ip === ip).length < c.anonymousPerIp;
  }
  private forward(pair: Pair, source: Client, payload: Uint8Array) {
    if (pair.closing) return;
    const direction = pair.directions.find(d => d.source === source)!; const size = payload.byteLength; const c = this.config;
    // Over the rate: stop reading the source (TCP backpressure reaches the sender) until tick sees the debt repaid; never close.
    if (!direction.bucket.charge(this.now(), size) && !direction.throttled) { direction.throttled = true; this.throttles++; source.peer.pause(); }
    if (direction.queue.length + Number(direction.sending) >= c.directionQueueRecords || direction.bytes + size > c.directionQueueBytes || pair.directions.reduce((sum, d) => sum + d.bytes, size) > c.pairQueueBytes || this.queuedBytes + size > c.totalQueueBytes) return this.closePair(pair, 'capacity');
    // Own a copy: callers and the WS decoder may reuse their input storage after receive returns.
    direction.queue.push(Uint8Array.from(payload)); direction.bytes += size; this.queuedBytes += size;
    this.queuePeak = Math.max(this.queuePeak, this.queuedBytes);
    this.drain(pair, direction);
  }
  private drain(pair: Pair, direction: Direction) {
    if (pair.closed || direction.target === pair.closing?.gone) return;
    const c = this.config;
    if (direction.bytes >= c.highWaterBytes || direction.target.peer.bufferedAmount >= c.highWaterBytes || direction.sending) {
      direction.source.peer.pause(); direction.blockedAt ??= this.now();
    }
    if (direction.sending || direction.target.peer.bufferedAmount >= c.highWaterBytes) return;
    const payload = direction.queue.shift();
    if (!payload) {
      if (direction.target.peer.bufferedAmount <= c.lowWaterBytes) this.unblock(direction);
      return;
    }
    direction.sending = true; direction.blockedAt ??= this.now();
    direction.target.peer.sendBinary(payload, error => {
      if (error) { if (!pair.closed && direction.target !== pair.closing?.gone) this.closePair(pair, 'service_unavailable'); return; }
      this.bytes += payload.byteLength;
      const flow = this.flow.get(pair.host.id) ?? { up: 0, down: 0 };
      if (direction.source.role === 'attach') flow.up += payload.byteLength; else flow.down += payload.byteLength;
      this.flow.set(pair.host.id, flow);
      // closePair already released this payload's queue accounting.
      if (pair.closed) return;
      direction.sending = false; direction.bytes -= payload.byteLength; this.queuedBytes -= payload.byteLength;
      if (direction.bytes === 0 && direction.target.peer.bufferedAmount <= c.lowWaterBytes) this.unblock(direction);
      this.drain(pair, direction);
    });
    // Records handed to the socket precede its close frame, so the drain ends once nothing waits in user space.
    if (pair.closing && !direction.queue.length) this.closePair(pair);
  }
  private unblock(direction: Direction) {
    direction.blockedAt = undefined; if (!direction.throttled) direction.source.peer.resume();
  }
  tick() {
    const now = this.now(); const c = this.config;
    for (const client of this.clients.values()) if (client.role === 'pending' && now - client.since >= c.firstMessageMs) this.fail(client, 'timeout');
    for (const join of this.joins) if (!join.done && now >= join.deadline) { join.done = true; this.fail(join.client, 'relay_checking'); }
    for (const host of this.hosts.values()) {
      if (now - host.lastPong >= c.heartbeatTimeoutMs) { this.closeHost(host, 'timeout'); continue; }
      if (now - host.lastPing >= c.heartbeatMs) {
        host.lastPing = now; host.nonce ??= randomToken('', 16); host.control.peer.sendJson({ kind: 'ping', nonce: host.nonce });
      }
    }
    for (const pair of this.pairs.values()) {
      if (pair.closing && now - pair.closing.since >= c.closeDrainMs) { this.closePair(pair, 'timeout'); continue; }
      if ((!pair.attach && now - pair.created >= c.attachMs) || (!pair.authenticated && now - pair.anonymousSince >= c.anonymousMs)) { this.closePair(pair, 'timeout'); continue; }
      for (const direction of pair.directions) {
        if (direction.blockedAt !== undefined && now - direction.blockedAt >= c.slowMs) { this.closePair(pair, 'timeout'); break; }
        if (direction.throttled && direction.bucket.charge(now, 0)) direction.throttled = false;
        this.drain(pair, direction);
      }
    }
    if (now - this.lastFlush >= c.flushMs) { this.flush(); this.lastFlush = now; }
    if (now - this.lastSeen >= c.seenMs) { for (const host of this.hosts.values()) this.store.record(host.id, 0, 0); this.lastSeen = now; }
    this.rates.sweep(now);
    if (now - this.lastReport >= c.logMs) { this.report(); this.lastReport = now; }
  }
  /**
   * One line with the failures since the previous one, at most once per logMs; never a line per attempt: anonymous
   * clients decide how often they fail, and could otherwise flush the relay's 100 MB journal (security review D-O6).
   */
  private report() {
    const counts = Object.fromEntries(Object.entries(this.failures).map(([code, n]) => [code, n - (this.reported[code] ?? 0)] as const).filter(([, n]) => n > 0));
    this.reported = { ...this.failures };
    if (Object.keys(counts).length) this.log({ code: 'failures', counts });
  }
  private error(peer: Peer, code: RelayErrorCode, retryAfterMs = ['capacity', 'rate_limited'].includes(code) ? 1000 : code === 'relay_checking' ? 5000 : 0) {
    this.failures[code] = (this.failures[code] ?? 0) + 1;
    peer.sendJson({ kind: 'error', code, ...(retryAfterMs ? { retryAfterMs } : {}) });
    peer.close(relayCloseCodes[code], code);
  }
  private fail(client: Client, code: RelayErrorCode) {
    if (client.join) { client.join.done = true; client.join.controller.abort(); }
    if (client.role === 'control') this.closeHost(client.host!, code);
    else if (client.pair) this.closePair(client.pair, code);
    else {
      this.clients.delete(client.peer);
      const old = client.outcomes ? undefined : legacy[code];
      if (old) this.error(client.peer, old[0], old[1]); else this.error(client.peer, code);
    }
  }
  private closePair(pair: Pair, code?: RelayErrorCode, closeCode = 1000) {
    if (pair.closed) return; pair.closed = true; pair.token = undefined;
    this.pairs.delete(pair.id); pair.host.pairs.delete(pair);
    for (const direction of pair.directions) { this.queuedBytes -= direction.bytes; direction.bytes = 0; direction.queue = []; }
    for (const client of [pair.device, pair.attach]) {
      if (!client) continue; this.clients.delete(client.peer); client.peer.resume();
      if (code) this.error(client.peer, code); else client.peer.close(closeCode, closeCode === 1009 ? 'record_too_large' : 'closed');
    }
    this.disconnects++;
  }
  private closeHost(host: Host, code: RelayErrorCode) {
    if (this.hosts.get(host.id) === host) this.hosts.delete(host.id);
    this.clients.delete(host.control.peer);
    for (const pair of host.pairs) this.closePair(pair, 'host_offline');
    this.error(host.control.peer, code); this.store.record(host.id, 0, 0); this.flush();
  }
  transportTooLarge(peer: Peer) {
    const client = this.clients.get(peer); if (!client) return;
    if (client.pair) this.closePair(client.pair, undefined, 1009);
    else this.fail(client, 'invalid_message');
  }
  disconnect(peer: Peer) {
    const client = this.clients.get(peer); if (!client) return;
    if (client.join) { client.join.done = true; client.join.controller.abort(); }
    if (client.role === 'control') this.closeHost(client.host!, 'host_offline');
    else if (client.pair) this.leave(client.pair, client);
    this.clients.delete(peer);
  }
  /** A member's last records may still wait in user space; deliver them before closing the other member. */
  private leave(pair: Pair, gone: Client) {
    const toOther = pair.directions.find(d => d.source === gone);
    if (pair.closing || !toOther?.queue.length) return this.closePair(pair, undefined, 1000);
    pair.closing = { gone, since: this.now() };
  }
  disconnectRevoked(id: string) {
    const host = this.hosts.get(id);
    if (host) this.closeHost(host, 'host_revoked');
  }
  revokeHost(id: string) {
    this.store.revokeHost(id);
    this.disconnectRevoked(id);
    return { ok: true };
  }
  flush() { for (const [id, flow] of this.flow) this.store.record(id, flow.up, flow.down); this.flow.clear(); }
  listHosts() {
    this.flush();
    return this.store.listHosts().map(host => {
      const online = this.hosts.get(host.id); const pairs = [...online?.pairs ?? []];
      return { ...host, connected: !!online, devices: { pending: pairs.filter(p => !p.attach).length,
        anonymous: pairs.filter(p => p.attach && !p.authenticated).length, authenticated: pairs.filter(p => p.authenticated).length } };
    });
  }
  stats() { return { joinQueue: this.joins.filter(join => !join.done).length, hosts: this.hosts.size, pairs: this.pairs.size, connections: this.clients.size, failures: { ...this.failures }, staleControl: this.staleControl, throttles: this.throttles,
    queuedBytes: this.queuedBytes, queuePeak: this.queuePeak, bytes: this.bytes, replacements: this.replacements, disconnects: this.disconnects,
    attach: { count: this.attachCount, totalMs: this.attachTotalMs, maxMs: this.attachMaxMs }, rateKeys: this.rates.size }; }
  shutdown() { for (const host of this.hosts.values()) this.closeHost(host, 'service_unavailable'); for (const client of this.clients.values()) this.fail(client, 'service_unavailable'); this.flush(); this.report(); }
}
