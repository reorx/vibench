import { randomUUID } from 'node:crypto';
import { createResponder, type NkResponder, type SecureTransport } from '@vibench/noise';
import {
  decodeDiscovery,
  decodeFrame,
  encodeDiscovery,
  encodeFrame,
  TUNNEL_LIMITS,
  type TunnelMetadata,
} from '@vibench/connection/tunnel';
import { compareVersions } from '@vibench/connection/version';
import type { VersionInfo } from '@vibench/http';
import { ChannelAuth, type DispatchTunnel } from './ingress.ts';
import { HttpTunnel } from './http-tunnel.ts';
import { TunnelBudget } from './budget.ts';
import type { StreamRegistry } from './streams.ts';
import type { Logger } from '../logger.ts';
import type { DATA_LIMITS } from './data.ts';

export interface DeviceChannelOptions {
  privateKey: Uint8Array;
  versions: VersionInfo;
  dispatch: DispatchTunnel;
  streams: StreamRegistry;
  logger?: Logger;
}

const PROTOCOL_ERRORS = new Set([
  'invalid_id',
  'invalid_body',
  'invalid_credit',
  'invalid_length',
  'invalid_end',
  'invalid_frame',
  'invalid_pong',
  'version_mismatch',
  'control_rate',
  'queue_limit',
]);

/** ChaChaPoly tag each sealed record adds to its plaintext. */
const NOISE_TAG_BYTES = 16;

interface Queued {
  bytes: Uint8Array;
  control: boolean;
  priority: boolean;
}

interface ChannelSocket {
  send(bytes: Uint8Array, done: (error?: Error) => void): void;
  readonly bufferedAmount: number;
  close(): void;
}

export class DeviceChannel {
  private socket: ChannelSocket;
  private limits: typeof DATA_LIMITS;
  private responder: NkResponder;
  private transport?: SecureTransport;
  private http?: HttpTunnel;
  private budget = new TunnelBudget();
  private queue: Queued[] = [];
  private closed = false;
  private ready = false;
  /** Version mismatch: waiting for the device to read our versions and leave; any record now closes. */
  private blocked = false;
  private deadline?: NodeJS.Timeout;
  private tick: NodeJS.Timeout;
  private nonce?: string;
  private readonly startedAt = Date.now();
  private pongAt = Date.now();
  private progressAt = Date.now();
  private inFlight = 0;
  private tokens: number;
  private tokenAt = Date.now();
  private unregister?: () => void;
  private auth: ChannelAuth;
  private options: DeviceChannelOptions;

  constructor(
    connectionId: string,
    options: DeviceChannelOptions,
    socket: ChannelSocket,
    limits: typeof DATA_LIMITS,
    hasRoom: () => boolean,
    onBound: () => void,
  ) {
    this.options = options;
    this.socket = socket;
    this.limits = limits;
    this.tokens = limits.controlBurst;
    this.responder = createResponder(options.privateKey);
    this.auth = new ChannelAuth(
      connectionId,
      {
        hasRoom,
        bound: (login) => {
          // Revoking the login (passkey deleted, password reset, host left, expiry) closes this channel like an SSE stream.
          this.unregister = options.streams.register(login, () => this.close('revoked'));
          onBound();
        },
        loggedOut: () => {
          // Logout revokes the login everywhere else; this channel lingers to deliver the 204, then closes.
          this.unregister?.();
          this.unregister = undefined;
        },
        close: () => this.close('auth'),
      },
      this.budget,
    );
    this.tick = setInterval(() => this.maintain(), 20);
    this.tick.unref();
  }

  startHandshake(): void {
    this.restartDeadline(this.limits.handshakeMs);
  }

  get authenticated(): boolean {
    return this.auth.authenticated;
  }

  close(reason = 'peer_closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.options.logger?.info('tunnel closed', { reason, durationMs: Date.now() - this.startedAt });
    this.auth.closed = true;
    clearTimeout(this.deadline);
    clearInterval(this.tick);
    this.http?.close();
    this.responder.destroy();
    this.transport?.close();
    this.queue = [];
    this.budget.close();
    this.unregister?.();
    this.socket.close();
  }

  private restartDeadline(ms: number): void {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.close(this.blocked ? 'version_mismatch' : 'handshake_timeout'), ms);
  }

  /** Records are opened strictly in wire order; any failure closes the channel (caller catches). */
  receive(record: Uint8Array): void {
    try {
      this.read(record);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      this.close(PROTOCOL_ERRORS.has(code) ? code : 'invalid_record');
      throw error;
    }
  }

  private read(record: Uint8Array): void {
    if (!this.transport) {
      const { reply, transport } = this.responder.accept(record);
      this.transport = transport;
      // The reply goes out before any transport record; every send below stays synchronous.
      this.socket.send(reply, (error) => {
        if (error) this.close('send_failed');
      });
      this.enqueue(encodeDiscovery(this.options.versions), true);
      this.restartDeadline(this.limits.discoveryMs);
      return;
    }
    if (this.blocked) throw Error('version_mismatch');
    const plaintext = this.transport.open(record);
    if (!this.ready) {
      // Business frames only after both sides announced identical versions; nothing is dispatched before.
      if (compareVersions(this.options.versions, decodeDiscovery(plaintext)) !== 'equal') {
        this.blocked = true;
        this.restartDeadline(this.limits.lingerMs);
        return;
      }
      this.ready = true;
      clearTimeout(this.deadline);
      this.http = new HttpTunnel({
        versions: this.options.versions,
        dispatch: this.options.dispatch,
        context: this.auth,
        budget: this.budget,
        send: (metadata, body) => this.queueFrame(metadata, body),
        close: () => this.close('http_failed'),
        logger: this.options.logger,
      });
      return;
    }
    const { metadata, body } = decodeFrame(plaintext);
    if (metadata.kind !== 'body') this.limitControl();
    if (metadata.kind === 'ping') return this.send({ kind: 'pong', nonce: metadata.nonce });
    if (metadata.kind === 'pong') {
      if (metadata.nonce !== this.nonce) throw Error('invalid_pong');
      this.nonce = undefined;
      this.pongAt = Date.now();
      return;
    }
    this.http!.receive(metadata, body);
  }

  private limitControl(): void {
    const now = Date.now();
    this.tokens = Math.min(
      this.limits.controlBurst,
      this.tokens + ((now - this.tokenAt) * this.limits.controlPerSecond) / 1000,
    );
    this.tokenAt = now;
    if (this.tokens < 1) throw Error('control_rate');
    this.tokens--;
  }

  /** Queues a stream's frame; throws (`invalid_frame`, `queue_limit`, `closed`) and the stream alone fails. */
  private queueFrame(metadata: TunnelMetadata, body?: Uint8Array): void {
    const control = metadata.kind === 'credit' || metadata.kind === 'cancel' || metadata.kind === 'error'
      || metadata.kind === 'ping' || metadata.kind === 'pong';
    const priority = metadata.kind === 'credit' || metadata.kind === 'ping' || metadata.kind === 'pong';
    this.enqueue(encodeFrame(metadata, body), control, priority);
  }

  /** The channel's own frames (ping, pong): if they cannot be queued, the channel is lost. */
  private send(metadata: TunnelMetadata): void {
    try {
      this.queueFrame(metadata);
    } catch {
      this.close('send_failed');
    }
  }

  /** Reserves the record as it will be on the wire (with its AEAD tag) until the socket has taken it. */
  private enqueue(bytes: Uint8Array, control: boolean, priority = true): void {
    if (this.closed) throw Error('closed');
    if (!this.queue.length && !this.inFlight) this.progressAt = Date.now();
    this.budget.reserve(bytes.byteLength + NOISE_TAG_BYTES, control);
    this.queue.push({ bytes, control, priority });
    this.drain();
  }

  /** Socket-side failures (seal, send) lose the whole channel, never just one stream. */
  private drain(): void {
    try {
      this.flush();
    } catch {
      this.close('send_failed');
    }
  }

  /**
   * Picks the next plaintext (credit/ping/pong first) and seals it right before handing it to the
   * socket, so sealed records are never reordered and a failed send cannot rewind a nonce.
   */
  private flush(): void {
    if (this.closed || !this.transport) return;
    while (this.queue.length && this.socket.bufferedAmount <= this.limits.highWater) {
      const index = this.queue.findIndex((item) => item.priority);
      const item = this.queue.splice(index < 0 ? 0 : index, 1)[0]!;
      const sealed = this.transport.seal(item.bytes);
      this.inFlight++;
      this.socket.send(sealed, (error) => {
        this.inFlight--;
        this.budget.release(sealed.byteLength);
        if (error) return this.close('send_failed');
        this.progressAt = Date.now();
        // Room freed: streams that stopped for want of it go on.
        this.http?.resume();
      });
    }
  }

  private maintain(): void {
    try {
      if (this.closed) return;
      const now = Date.now();
      if (now - this.pongAt >= TUNNEL_LIMITS.pongTimeoutMs) return this.close('pong_timeout');
      if ((this.queue.length || this.inFlight) && now - this.progressAt >= this.limits.stalledMs)
        return this.close('send_stalled');
      // After logout the device closes the channel; if it does not, the host does.
      const loggedOutAt = this.auth.loggedOutAt;
      if (loggedOutAt !== undefined && now - loggedOutAt >= this.limits.lingerMs) return this.close('logged_out');
      if (this.ready && !this.nonce && now - this.pongAt >= TUNNEL_LIMITS.pingMs) {
        this.nonce = randomUUID();
        this.send({ kind: 'ping', nonce: this.nonce });
      }
      if (this.socket.bufferedAmount <= this.limits.lowWater) this.flush();
      this.http?.resume();
    } catch {
      this.close('send_failed');
    }
  }
}
