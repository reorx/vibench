import {
  parseRelayText,
  RELAY_PROTOCOL,
  RELAY_SUBPROTOCOL,
  type RelayErrorCode,
  relayServerSchema,
} from '@vibench/connection/relay';
import {
  decodeDiscovery,
  decodeFrame,
  encodeDiscovery,
  encodeFrame,
  type TunnelMetadata,
} from '@vibench/connection/tunnel';
import { compareVersions } from '@vibench/connection/version';
import type { VersionInfo } from '@vibench/http';
import { createInitiator, NoiseError, type SecureTransport } from '@vibench/noise';

// One tunnel to the host through the relay (kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「Noise 实现与生命周期」
// 「固定发现与业务帧」, the steps in private archive: 2026-10-29-hosted-relay-tunnel-server.md「交给 Web」):
//
//   1. WebSocket with the relay's subprotocol; the device's first text names the host.
//   2. The relay's `paired` (its versions are hearsay: never used for anything).
//   3. Noise NK to the pinned key: a host that cannot answer for it is identity_failed, never trusted
//      anew and never retried by itself.
//   4. Each side's first encrypted record is its versions; only equal ones make the tunnel ready.
//   5. Then each binary message is one record, opened in arrival order; a ping is answered here.
//
// Direct (kb/plans/2026-12-04-hosted-direct-connect/direct-connection.md「方案」): the socket goes to the host's
// own address over the user's tailnet, with the direct subprotocol, and there is no relay to pair
// with: once it opens, the first message is NK's, and every message is a record (a text is against
// the rules). It has 5 seconds to open (`connectDeadline`, off while the browser's permission sheet
// for the local network is up), then the same handshake and discovery limits; a socket that never
// opened is direct_unreachable.
//
// Anything wrong after the handshake (a record that does not open, a frame that does not decode, a
// pong never asked for) closes the whole tunnel: `dropped`. Sealing and sending are one synchronous
// step, so records leave in nonce order; a send that fails destroys the tunnel.

export interface SocketLike {
  readonly bufferedAmount: number;
  binaryType: string;
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

/** How a tunnel ended; the connection decides from it what to show and when to try again. */
export type ChannelEnd =
  | { kind: 'relay_unreachable' }
  /** Direct: the socket to the host's address did not open (in time). */
  | { kind: 'direct_unreachable' }
  | { kind: 'relay_error'; code: RelayErrorCode; retryAfterMs?: number }
  | { kind: 'identity_failed' }
  | { kind: 'version_mismatch'; host: VersionInfo }
  | { kind: 'timeout'; paired: boolean }
  | { kind: 'dropped' }
  | { kind: 'closed' };

export interface ChannelOptions {
  relayUrl: string;
  hostId: string;
  /** Straight to the host's direct address instead of the relay; `connectDeadline` false: no limit on opening. */
  direct?: { url: string; connectDeadline: boolean };
  /** The host's static public key from the pairing. */
  pin: Uint8Array;
  /** This page's versions, sent as its discovery record. */
  versions: VersionInfo;
  createSocket: (url: string, protocol: string) => SocketLike;
  onReady: (host: VersionInfo) => void;
  onFrame: (metadata: TunnelMetadata, body: Uint8Array) => void;
  onEnd: (end: ChannelEnd) => void;
  /** A ping was answered: the round trip's time. */
  onRtt?: (ms: number) => void;
}

const OPEN = 1;
/** From the socket to the relay's `paired`: the relay itself waits up to 10 s for the host to attach. */
const PAIR_MS = 15_000;
/** Direct: from the socket to its opening. */
const DIRECT_OPEN_MS = 5_000;
const DIRECT_SUBPROTOCOL = 'vibench-direct.v1';
const HANDSHAKE_MS = 10_000;
const DISCOVERY_MS = 5_000;
const PING_MS = 20_000;
const PONG_TIMEOUT_MS = 60_000;

export class TunnelChannel {
  state: 'connecting' | 'ready' | 'closed' = 'connecting';
  private readonly options: ChannelOptions;
  private readonly socket: SocketLike;
  private readonly initiator: ReturnType<typeof createInitiator>;
  private transport: SecureTransport | undefined;
  private paired = false;
  private opened = false;
  private discovered = false;
  /** How it ends once the socket closes: set by what happened first. */
  private end: ChannelEnd | undefined;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private pinger: ReturnType<typeof setInterval> | undefined;
  /** Pings sent and not yet answered, by nonce: when each went out. */
  private readonly pings = new Map<string, number>();

  constructor(options: ChannelOptions) {
    this.options = options;
    this.initiator = createInitiator(options.pin);
    const { direct } = options;
    this.socket = direct
      ? options.createSocket(direct.url, DIRECT_SUBPROTOCOL)
      : options.createSocket(options.relayUrl, RELAY_SUBPROTOCOL);
    this.socket.binaryType = 'arraybuffer';
    this.socket.onopen = () => this.guard(() => this.opening());
    this.socket.onmessage = (event) => this.guard(() => this.message(event.data));
    this.socket.onclose = () => this.closed();
    this.socket.onerror = () => {};
    if (!direct) this.limit(PAIR_MS);
    else if (direct.connectDeadline) this.limit(DIRECT_OPEN_MS, { kind: 'direct_unreachable' });
  }

  buffered(): number {
    return this.socket.bufferedAmount;
  }

  /** Seals and sends a frame now. Throws when the tunnel is not ready or cannot take it; the tunnel is then gone. */
  send(metadata: TunnelMetadata, body?: Uint8Array): void {
    if (this.state !== 'ready') throw new Error('tunnel_closed');
    try {
      if (this.socket.readyState !== OPEN) throw new Error('tunnel_closed');
      this.socket.send(this.transport!.seal(encodeFrame(metadata, body)));
    } catch (error) {
      this.fail({ kind: 'dropped' });
      throw error;
    }
  }

  /**
   * The browser's permission sheet was answered: a direct socket opened without a deadline (while the
   * sheet was up) and still not open has its 5 seconds from now.
   */
  openDeadline(): void {
    if (!this.options.direct || this.opened || this.state === 'closed' || this.deadline !== undefined) return;
    this.limit(DIRECT_OPEN_MS, { kind: 'direct_unreachable' });
  }

  /** Closes it from this side: `dropped` when the caller found it broken (a frame against the rules). */
  close(kind: 'closed' | 'dropped' = 'closed'): void {
    this.fail({ kind });
  }

  private opening(): void {
    this.opened = true;
    if (this.options.direct) return this.handshake();
    this.socket.send(JSON.stringify({ kind: 'device', relayProtocol: RELAY_PROTOCOL, hostId: this.options.hostId }));
  }

  /** NK's first message to the pinned key, on the relay's `paired` or as soon as a direct socket is open. */
  private handshake(): void {
    this.paired = true;
    this.limit(HANDSHAKE_MS);
    this.socket.send(this.initiator.start());
  }

  private message(data: unknown): void {
    if (typeof data === 'string') return this.text(data);
    if (!(data instanceof ArrayBuffer) || !this.paired) throw new Error('unexpected_binary');
    const record = new Uint8Array(data);
    if (!this.transport) {
      try {
        this.transport = this.initiator.finish(record);
      } catch {
        // The other end could not complete NK for the pinned key: not the paired host.
        this.end ??= { kind: 'identity_failed' };
        throw new Error('identity_failed');
      }
      this.socket.send(this.transport.seal(encodeDiscovery(this.options.versions)));
      this.limit(DISCOVERY_MS);
      return;
    }
    const plain = this.transport.open(record);
    if (!this.discovered) return this.discovery(plain);
    const { metadata, body } = decodeFrame(plain);
    if (metadata.kind === 'ping') return this.send({ kind: 'pong', nonce: metadata.nonce });
    if (metadata.kind === 'pong') {
      const sent = this.pings.get(metadata.nonce);
      if (sent === undefined) throw new Error('unknown_pong');
      this.pings.delete(metadata.nonce);
      this.options.onRtt?.(Date.now() - sent);
      return;
    }
    this.options.onFrame(metadata, body);
  }

  /** Before pairing: `paired` or an error. After: only the relay's error before it closes the pair. */
  private text(data: string): void {
    if (this.options.direct) throw new Error('unexpected_text');
    const message = parseRelayText(data, relayServerSchema);
    if (message.kind === 'error') {
      this.end ??= {
        kind: 'relay_error',
        code: message.code,
        ...(message.retryAfterMs ? { retryAfterMs: message.retryAfterMs } : {}),
      };
      return;
    }
    if (message.kind !== 'paired' || this.paired) throw new Error('unexpected_text');
    this.handshake();
  }

  private discovery(plain: Uint8Array): void {
    const host = decodeDiscovery(plain);
    this.discovered = true;
    if (compareVersions(this.options.versions, host) !== 'equal') {
      // The host sends nothing more and waits for this side to leave.
      this.fail({ kind: 'version_mismatch', host });
      return;
    }
    clearTimeout(this.deadline);
    this.state = 'ready';
    this.pinger = setInterval(() => this.guard(() => this.ping()), PING_MS);
    this.options.onReady(host);
  }

  private ping(): void {
    const now = Date.now();
    for (const sent of this.pings.values()) if (now - sent >= PONG_TIMEOUT_MS) return this.fail({ kind: 'dropped' });
    const nonce = randomNonce();
    this.pings.set(nonce, now);
    this.send({ kind: 'ping', nonce });
  }

  private limit(ms: number, end?: ChannelEnd): void {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.fail(end ?? { kind: 'timeout', paired: this.paired }), ms);
  }

  /** Runs one step; anything it throws ends the tunnel (the exception's text goes nowhere). */
  private guard(step: () => void): void {
    if (this.state === 'closed') return;
    try {
      step();
    } catch (error) {
      const identity = !this.transport && error instanceof NoiseError;
      this.fail(identity ? { kind: 'identity_failed' } : { kind: 'dropped' });
    }
  }

  private fail(end: ChannelEnd): void {
    this.end ??= end;
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.stop();
    try {
      this.socket.close(1000);
    } catch {
      // Closed already.
    }
    // A socket that never opened may never report closing.
    if (!this.opened) queueMicrotask(() => this.closed());
  }

  private stop(): void {
    clearTimeout(this.deadline);
    clearInterval(this.pinger);
    this.initiator.destroy();
    this.transport?.close();
  }

  private reported = false;

  /** The socket is closed: say once how the tunnel ended. */
  private closed(): void {
    if (this.reported) return;
    this.reported = true;
    if (this.state !== 'closed') {
      this.state = 'closed';
      this.stop();
    }
    const unreachable = this.options.direct ? ('direct_unreachable' as const) : ('relay_unreachable' as const);
    const end = this.end ?? (this.paired ? { kind: 'dropped' as const } : { kind: unreachable });
    this.options.onEnd(end);
  }
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
