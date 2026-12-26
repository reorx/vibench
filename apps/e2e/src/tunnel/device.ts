// A minimal device for the transport checks, and the reference for what the hosted Web must do:
// pin → NK → versions discovery → framed HTTP with credit. Written from the shared packages only.
import WebSocket from 'ws';
import { createInitiator, type SecureTransport } from '@vibench/noise';
import { RELAY_PROTOCOL, RELAY_SUBPROTOCOL } from '@vibench/connection/relay';
import {
  decodeDiscovery,
  decodeFrame,
  encodeDiscovery,
  encodeFrame,
  TUNNEL_LIMITS,
  type TunnelFrame,
  type TunnelMetadata,
  type TunnelRequest,
} from '@vibench/connection/tunnel';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';

/** The four-field versions record, as the shared discovery codec returns it. */
export type VersionInfo = ReturnType<typeof decodeDiscovery>;
import { waitFor } from '../wait.ts';

export const versions: VersionInfo = {
  apiVersion: API_VERSION,
  tunnelVersion: TUNNEL_VERSION,
  dispatcherProtocolVersion: 1,
  build: 'e2e',
};

export interface TunnelResponse {
  status: number;
  headers: [string, string][];
  body: Buffer;
  text: string;
  json: any;
}

/** `not_sent`: the request never reached WS.send. `outcome_unknown`: it did, and no complete response came back. */
export class TransportError extends Error {
  readonly code: 'not_sent' | 'outcome_unknown' | 'route_not_allowed' | 'request_limit' | 'timeout' | 'internal_error';
  constructor(code: TransportError['code']) {
    super(code);
    this.code = code;
  }
}

export class TestDevice {
  readonly ws: WebSocket;
  readonly ready: Promise<VersionInfo>;
  /** Every record this device put on the wire, in order; the first is the NK handshake message. */
  readonly sent: Uint8Array[] = [];
  readonly frames: TunnelFrame[] = [];
  readonly cookies = new Map<string, string>();
  transport?: SecureTransport;
  /** The versions this device states, in discovery and in every request frame. */
  readonly versions: VersionInfo;
  private id = 0;
  private failure?: Error;

  constructor(url: string, hostId: string, pin: Uint8Array, ownVersions: VersionInfo = versions) {
    const initiator = createInitiator(pin);
    this.versions = ownVersions;
    this.ws = new WebSocket(url, RELAY_SUBPROTOCOL, { perMessageDeflate: false });
    this.ready = new Promise((resolve, reject) => {
      let paired = false;
      let discovered = false;
      const fail = (error: Error) => {
        this.failure ??= error;
        reject(error);
        this.close();
      };
      const timeout = setTimeout(() => fail(Error('handshake_timeout')), 10000);
      this.ws.on('open', () => this.ws.send(JSON.stringify({ kind: 'device', relayProtocol: RELAY_PROTOCOL, hostId })));
      this.ws.on('message', (raw, binary) => {
        try {
          if (!paired) {
            const message = JSON.parse(raw.toString()) as { kind: string; code?: string };
            if (message.kind !== 'paired') throw Error(message.code ?? 'pair_failed');
            paired = true;
            this.put(initiator.start());
            return;
          }
          if (!binary) throw Error('text_after_pairing');
          const record = new Uint8Array(raw as Buffer);
          if (!this.transport) {
            this.transport = initiator.finish(record);
            this.put(this.transport.seal(encodeDiscovery(ownVersions)));
            return;
          }
          const plain = this.transport.open(record);
          if (!discovered) {
            const host = decodeDiscovery(plain);
            discovered = true;
            clearTimeout(timeout);
            resolve(host);
            return;
          }
          const frame = decodeFrame(plain);
          if (frame.metadata.kind === 'ping') return this.send({ kind: 'pong', nonce: frame.metadata.nonce });
          this.frames.push({ metadata: frame.metadata, body: frame.body.slice() });
        } catch (error) {
          clearTimeout(timeout);
          fail(error as Error);
        }
      });
      this.ws.on('error', (error) => fail(error));
      this.ws.on('close', () => {
        clearTimeout(timeout);
        initiator.destroy();
        this.transport?.close();
        if (!discovered) reject(this.failure ?? Error('closed'));
      });
    });
    this.ready.catch(() => {});
  }

  get closed(): boolean {
    return this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING;
  }

  nextId(): number {
    return ++this.id;
  }

  /** Seal and send in one step, so records leave in nonce order. */
  send(metadata: TunnelMetadata, body?: Uint8Array): void {
    this.put(this.transport!.seal(encodeFrame(metadata, body)));
  }

  put(record: Uint8Array): void {
    this.sent.push(record.slice());
    this.ws.send(record);
  }

  /**
   * One HTTP exchange: request → credit → (body on credit) → end; returns once the response end arrives.
   * Response credit is topped up as the body arrives, so a body of any size streams; `onProgress` is
   * told the response bytes received so far.
   */
  async request(
    path: string,
    method: TunnelRequest['method'] = 'GET',
    body?: unknown,
    extra: [string, string][] = [],
    {
      onProgress,
      beforeUpload,
      timeoutMs = 15000,
    }: {
      beforeUpload?: (credit: number) => Promise<void>;
      onProgress?: (received: number) => void;
      timeoutMs?: number;
    } = {},
  ): Promise<TunnelResponse> {
    if (this.closed || !this.transport) throw new TransportError('not_sent');
    const id = this.nextId();
    const headers: [string, string][] = [...extra];
    if (this.cookies.size)
      headers.push(['cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')]);
    const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    if (bytes) headers.push(['content-type', 'application/json'], ['content-length', String(bytes.length)]);
    this.send({ kind: 'request', id, method, path, headers, apiVersion: this.versions.apiVersion, tunnelVersion: this.versions.tunnelVersion });
    this.send({ kind: 'credit', id, direction: 'response', bytes: TUNNEL_LIMITS.credit });
    const mine = () => this.frames.filter((frame) => 'id' in frame.metadata && frame.metadata.id === id);
    let granted = TUNNEL_LIMITS.credit;
    let received = 0;
    let counted = 0;
    const settled = () => {
      if (this.closed) throw new TransportError('outcome_unknown');
      const frames = mine();
      const last = frames.at(-1)?.metadata;
      if (last?.kind === 'error') throw new TransportError(last.code);
      for (const frame of frames.slice(counted))
        if (frame.metadata.kind === 'body' && frame.metadata.direction === 'response') received += frame.metadata.size;
      counted = frames.length;
      if (received) onProgress?.(received);
      // Keep the window full in steps of half of it: few control frames, never above the 256 KiB balance.
      if (granted - received <= TUNNEL_LIMITS.credit / 2 && !frames.some((frame) => frame.metadata.kind === 'end' && frame.metadata.direction === 'response')) {
        const bytes = TUNNEL_LIMITS.credit - (granted - received);
        this.send({ kind: 'credit', id, direction: 'response', bytes });
        granted += bytes;
      }
      return (
        mine().some((frame) => frame.metadata.kind === 'end' && frame.metadata.direction === 'response') ||
        mine().some((frame) => frame.metadata.kind === 'cancel')
      );
    };
    if (bytes) {
      // Never more than the host has granted: it may stop granting at its body limit and answer first.
      const credited = () =>
        mine().reduce(
          (sum, frame) => (frame.metadata.kind === 'credit' && frame.metadata.direction === 'request' ? sum + frame.metadata.bytes : sum),
          0,
        );
      for (let offset = 0; offset < bytes.length; ) {
        await waitFor('request credit', () => settled() || credited() > offset, { timeoutMs: 10000, everyMs: 2 });
        if (mine().some((frame) => frame.metadata.kind === 'end' || frame.metadata.kind === 'cancel')) break;
        if (!offset && beforeUpload) await beforeUpload(credited());
        const chunk = bytes.subarray(offset, offset + Math.min(TUNNEL_LIMITS.body, credited() - offset));
        this.send({ kind: 'body', id, direction: 'request', size: chunk.length }, chunk);
        offset += chunk.length;
      }
    }
    this.send({ kind: 'end', id, direction: 'request' });
    await waitFor('response end', settled, { timeoutMs, everyMs: 2 });
    const response = mine().find((frame) => frame.metadata.kind === 'response')?.metadata;
    if (response?.kind !== 'response') throw new TransportError('outcome_unknown');
    for (const [name, value] of response.headers) {
      if (name !== 'set-cookie') continue;
      const pair = value.split(';')[0]!;
      const index = pair.indexOf('=');
      if (pair.slice(index + 1)) this.cookies.set(pair.slice(0, index), pair.slice(index + 1));
      else this.cookies.delete(pair.slice(0, index));
    }
    const data = Buffer.concat(
      mine()
        .filter((frame) => frame.metadata.kind === 'body')
        .map((frame) => frame.body),
    );
    const text = data.toString();
    return {
      status: response.status,
      headers: response.headers,
      body: data,
      text,
      json: parseJson(text),
    };
  }

  close(): void {
    this.transport?.close();
    this.ws.terminate();
  }
}

function parseJson(text: string): any {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}
