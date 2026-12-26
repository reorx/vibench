import { TUNNEL_LIMITS, type TunnelMetadata, type TunnelRequest } from '@vibench/connection/tunnel';

// The device's side of the HTTP streams inside one tunnel (kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「固定
// 发现与业务帧」; the rules are packages/connection/AGENTS.md's, the host's side is
// apps/server/src/relay/http-tunnel.ts). Only the device sends `request`; each stream is request →
// request body* → request end, answered by response → response body* → response end. Both
// directions start without credit: the host grants upload credit as its handler reads, this side
// grants response credit as its reader takes the bytes, never more than 256 KiB unread.
//
// What a failure means for the caller: `sent` says whether the request frame reached the wire. A
// request not sent can be sent again; one sent and not answered in full (the tunnel closing, a
// transport error, a cancel) has an unknown outcome, whatever the response head said.
//
// A frame that breaks the rules throws from `receive`; the caller closes the whole tunnel.

export type TunnelRequestCode =
  | 'not_sent'
  | 'outcome_unknown'
  | 'aborted'
  | 'request_limit'
  | 'route_not_allowed'
  | 'timeout'
  | 'internal_error';

export class TunnelRequestError extends Error {
  readonly code: TunnelRequestCode;
  /** The request frame went to the wire: the host may have run it. */
  readonly sent: boolean;
  /** What the host said ended the stream: its error code, or why it cancelled it. */
  readonly host: string | undefined;

  constructor(code: TunnelRequestCode, sent: boolean, host?: string) {
    super(code);
    this.name = code === 'aborted' ? 'AbortError' : 'TunnelRequestError';
    this.code = code;
    this.sent = sent;
    this.host = host;
  }
}

export interface Wire {
  buffered(): number;
  /** Seals and sends one frame now; throws when the tunnel cannot take it. */
  send(metadata: TunnelMetadata, body?: Uint8Array): void;
}

export interface TunnelRequestInit {
  method: TunnelRequest['method'];
  headers: [string, string][];
  body?: Uint8Array;
  signal?: AbortSignal;
  onSent?: (bytes: number) => void;
}

export interface TunnelResponse {
  wireBytes(): number;
  status: number;
  headers: [string, string][];
  /** Ends with the response end; errors with a TunnelRequestError when the stream fails or is cancelled. */
  body: ReadableStream<Uint8Array>;
}

/** Response credit is given back in batches: a credit frame is a control frame, and those are rate limited. */
const REGRANT = TUNNEL_LIMITS.credit / 2;

interface Flow {
  id: number;
  method: TunnelRequest['method'];
  sse: boolean;
  resolve: (response: TunnelResponse) => void;
  reject: (error: TunnelRequestError) => void;
  responded: boolean;
  noBody: boolean;
  expected: number | undefined;
  received: number;
  /** Response bytes the host may still send. */
  credit: number;
  /** Response bytes read since the last credit frame. */
  read: number;
  queue: Uint8Array<ArrayBuffer>[];
  ended: boolean;
  controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined;
  waiting: (() => void) | undefined;
  upload: Uint8Array | undefined;
  uploaded: number;
  reported: number;
  onSent?: (bytes: number) => void;
  retryUpload?: ReturnType<typeof setTimeout>;
  uploadCredit: number;
  requestEnded: boolean;
  /** The host answered in full before the upload finished and cancelled the rest. */
  uploadCancelled: boolean;
  unlisten: () => void;
}

interface Waiting {
  path: string;
  init: TunnelRequestInit;
  start: () => void;
  fail: (error: TunnelRequestError) => void;
}

export class TunnelHttp {
  private readonly wire: Wire;
  private readonly versions: { apiVersion: number; tunnelVersion: number };
  private readonly flows = new Map<number, Flow>();
  private readonly waiting: Waiting[] = [];
  /** Ids of streams that ended or were cancelled: their late frames are checked and dropped. */
  private readonly tombstones = new Map<number, number>();
  private lastId = 0;
  private closed = false;
  private readonly now: () => number;

  constructor(wire: Wire, versions: { apiVersion: number; tunnelVersion: number }, now: () => number = Date.now) {
    this.wire = wire;
    // Only these two go in a frame; the strict schema refuses anything more.
    this.versions = { apiVersion: versions.apiVersion, tunnelVersion: versions.tunnelVersion };
    this.now = now;
  }

  /** Streams open now. */
  get size(): number {
    return this.flows.size;
  }

  /** Resolves with the response head; its body streams as it arrives. */
  fetch(path: string, init: TunnelRequestInit): Promise<TunnelResponse> {
    return new Promise((resolve, reject) => {
      if (init.signal?.aborted) return reject(new TunnelRequestError('aborted', false));
      if (this.closed) return reject(new TunnelRequestError('not_sent', false));
      const sse = path.split('?')[0] === '/api/stream';
      const item: Waiting = {
        path,
        init,
        start: () => this.start(path, init, sse, resolve, reject),
        fail: reject,
      };
      if (this.hasRoom(sse)) return item.start();
      this.waiting.push(item);
      init.signal?.addEventListener(
        'abort',
        () => {
          const at = this.waiting.indexOf(item);
          if (at < 0) return;
          this.waiting.splice(at, 1);
          reject(new TunnelRequestError('aborted', false));
        },
        { once: true },
      );
    });
  }

  receive(metadata: TunnelMetadata, body: Uint8Array = new Uint8Array()): void {
    if (this.closed) return;
    if (metadata.kind === 'request' || metadata.kind === 'ping' || metadata.kind === 'pong')
      throw Error('invalid_frame');
    const flow = this.flows.get(metadata.id);
    if (!flow) return this.late(metadata);
    switch (metadata.kind) {
      case 'response':
        return this.respond(flow, metadata.status, metadata.headers);
      case 'body': {
        if (metadata.direction !== 'response' || !flow.responded || flow.ended || flow.noBody)
          throw Error('invalid_body');
        if (metadata.size > flow.credit) throw Error('invalid_credit');
        flow.credit -= metadata.size;
        flow.received += metadata.size;
        if (flow.expected !== undefined && flow.received > flow.expected) throw Error('invalid_length');
        flow.queue.push(body.slice());
        return this.deliver(flow);
      }
      case 'end': {
        if (metadata.direction !== 'response' || !flow.responded || flow.ended) throw Error('invalid_end');
        if (flow.expected !== undefined && flow.received !== flow.expected) throw Error('invalid_length');
        flow.ended = true;
        this.deliver(flow);
        if (flow.requestEnded || flow.uploadCancelled) this.retire(flow);
        return;
      }
      case 'credit': {
        if (
          metadata.direction !== 'request' ||
          flow.requestEnded ||
          flow.uploadCredit + metadata.bytes > TUNNEL_LIMITS.credit
        )
          throw Error('invalid_credit');
        flow.uploadCredit += metadata.bytes;
        return this.upload(flow);
      }
      case 'cancel':
        // The host's cancel follows a complete answer to an upload it did not need; anything else ends the stream.
        if (flow.ended) {
          flow.uploadCancelled = true;
          return this.retire(flow);
        }
        return this.fail(flow, new TunnelRequestError('outcome_unknown', true, metadata.reason));
      case 'error':
        return this.fail(
          flow,
          new TunnelRequestError(flow.responded ? 'outcome_unknown' : metadata.code, true, metadata.code),
        );
    }
  }

  /** The tunnel is gone: what was sent has an unknown outcome, what was waiting was never sent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const item of this.waiting.splice(0)) item.fail(new TunnelRequestError('not_sent', false));
    for (const flow of [...this.flows.values()])
      this.fail(flow, new TunnelRequestError('outcome_unknown', true), false);
  }

  private hasRoom(sse: boolean): boolean {
    if (this.flows.size >= TUNNEL_LIMITS.streams) return false;
    return !sse || [...this.flows.values()].filter((flow) => flow.sse).length < TUNNEL_LIMITS.sse;
  }

  private start(
    path: string,
    init: TunnelRequestInit,
    sse: boolean,
    resolve: (response: TunnelResponse) => void,
    reject: (error: TunnelRequestError) => void,
  ): void {
    if (this.closed) return reject(new TunnelRequestError('not_sent', false));
    const id = this.lastId + 1;
    const headers = init.headers.filter(([name]) => name.toLowerCase() !== 'accept-encoding');
    if (init.method === 'GET' && typeof DecompressionStream === 'function') headers.push(['accept-encoding', 'gzip']);
    if (init.body && !headers.some(([name]) => name.toLowerCase() === 'content-length'))
      headers.push(['content-length', String(init.body.byteLength)]);
    try {
      this.wire.send({ kind: 'request', id, method: init.method, path, headers, ...this.versions });
    } catch {
      return reject(new TunnelRequestError('not_sent', false));
    }
    this.lastId = id;
    const onAbort = () => this.abort(flow);
    const flow: Flow = {
      id,
      method: init.method,
      sse,
      resolve,
      reject,
      responded: false,
      noBody: init.method === 'HEAD',
      expected: undefined,
      received: 0,
      credit: 0,
      read: 0,
      queue: [],
      ended: false,
      controller: undefined,
      waiting: undefined,
      upload: init.body,
      uploaded: 0,
      reported: 0,
      onSent: init.onSent,
      uploadCredit: 0,
      requestEnded: false,
      uploadCancelled: false,
      unlisten: () => init.signal?.removeEventListener('abort', onAbort),
    };
    this.flows.set(id, flow);
    init.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      flow.credit = TUNNEL_LIMITS.credit;
      this.wire.send({ kind: 'credit', id, direction: 'response', bytes: TUNNEL_LIMITS.credit });
      if (!init.body?.byteLength) {
        flow.requestEnded = true;
        this.wire.send({ kind: 'end', id, direction: 'request' });
      }
    } catch {
      this.fail(flow, new TunnelRequestError('outcome_unknown', true));
    }
  }

  private upload(flow: Flow): void {
    const data = flow.upload;
    if (!data || flow.requestEnded || flow.uploadCancelled) return;
    while (flow.uploadCredit > 0 && flow.uploaded < data.byteLength) {
      if (data.byteLength > TUNNEL_LIMITS.body && this.wire.buffered() >= TUNNEL_LIMITS.body) {
        flow.retryUpload ??= setTimeout(() => {
          flow.retryUpload = undefined;
          try {
            this.upload(flow);
          } catch {
            // A failed send closes the channel. No receive callback owns this timer.
            this.close();
          }
        }, 50);
        return;
      }
      const size = Math.min(TUNNEL_LIMITS.body, flow.uploadCredit, data.byteLength - flow.uploaded);
      this.wire.send(
        { kind: 'body', id: flow.id, direction: 'request', size },
        data.subarray(flow.uploaded, flow.uploaded + size),
      );
      flow.uploaded += size;
      flow.uploadCredit -= size;
      const sent = flow.uploaded - this.wire.buffered();
      if (sent > flow.reported) {
        flow.reported = sent;
        flow.onSent?.(sent);
        if (!this.flows.has(flow.id)) return;
      }
    }
    if (flow.uploaded === data.byteLength) {
      flow.requestEnded = true;
      this.wire.send({ kind: 'end', id: flow.id, direction: 'request' });
      if (flow.ended) this.retire(flow);
    }
  }

  private respond(flow: Flow, status: number, headers: [string, string][]): void {
    if (flow.responded) throw Error('invalid_response');
    flow.responded = true;
    flow.noBody = flow.noBody || status === 204 || status === 304;
    const lengths = headers.filter(([name]) => name.toLowerCase() === 'content-length');
    if (lengths.length > 1) throw Error('invalid_length');
    if (lengths[0] && !flow.noBody) {
      if (!/^\d+$/.test(lengths[0][1]) || !Number.isSafeInteger(Number(lengths[0][1]))) throw Error('invalid_length');
      flow.expected = Number(lengths[0][1]);
    }
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        start: (controller) => {
          flow.controller = controller;
        },
        pull: () => {
          if (this.flows.get(flow.id) !== flow && !flow.queue.length && !flow.ended) return;
          return new Promise<void>((resolve) => {
            flow.waiting = resolve;
            this.deliver(flow);
          });
        },
        cancel: () => this.abort(flow),
      },
      { highWaterMark: 0 },
    );
    const gzip = headers.some(([name, value]) => name.toLowerCase() === 'content-encoding' && value === 'gzip');
    flow.resolve({
      status,
      wireBytes: () => flow.received,
      headers: gzip ? headers.filter(([name]) => name.toLowerCase() !== 'content-encoding') : headers,
      body: gzip ? body.pipeThrough(new DecompressionStream('gzip')) : body,
    });
  }

  /** Hands the next chunk to a waiting reader, closes after the last, and gives back read credit. */
  private deliver(flow: Flow): void {
    const resolve = flow.waiting;
    if (!resolve || !flow.controller) return;
    const chunk = flow.queue.shift();
    if (chunk) {
      flow.waiting = undefined;
      flow.controller.enqueue(chunk);
      flow.read += chunk.byteLength;
      if (flow.read >= REGRANT && !flow.ended && this.flows.get(flow.id) === flow) {
        const bytes = flow.read;
        flow.read = 0;
        flow.credit += bytes;
        try {
          this.wire.send({ kind: 'credit', id: flow.id, direction: 'response', bytes });
        } catch {
          // The tunnel is closing; close() fails the stream.
        }
      }
      resolve();
      return;
    }
    if (flow.ended) {
      flow.waiting = undefined;
      flow.controller.close();
      resolve();
    }
  }

  /** The caller gave up (AbortSignal, or the body's reader cancelled): the host is told at once. */
  private abort(flow: Flow): void {
    if (this.flows.get(flow.id) !== flow) return;
    try {
      this.wire.send({ kind: 'cancel', id: flow.id, reason: 'aborted' });
    } catch {
      // The tunnel is closing anyway.
    }
    this.fail(flow, new TunnelRequestError('aborted', true));
  }

  private fail(flow: Flow, error: TunnelRequestError, bury = true): void {
    if (this.flows.get(flow.id) !== flow) return;
    // A response whose end arrived is complete: what the caller has not read yet is still its own.
    if (!flow.responded) flow.reject(error);
    else if (!flow.ended) {
      flow.queue = [];
      flow.waiting?.();
      flow.waiting = undefined;
      try {
        flow.controller?.error(error);
      } catch {
        // Already closed or errored.
      }
    }
    this.retire(flow, bury);
  }

  private retire(flow: Flow, bury = true): void {
    if (this.flows.get(flow.id) !== flow) return;
    this.flows.delete(flow.id);
    clearTimeout(flow.retryUpload);
    flow.unlisten();
    if (bury) this.bury(flow.id);
    while (this.waiting.length && this.hasRoom(this.waiting[0]!.path.split('?')[0] === '/api/stream'))
      this.waiting.shift()!.start();
  }

  private bury(id: number): void {
    const now = this.now();
    for (const [old, at] of this.tombstones) if (now - at > TUNNEL_LIMITS.tombstoneMs) this.tombstones.delete(old);
    this.tombstones.set(id, now);
    if (this.tombstones.size > TUNNEL_LIMITS.tombstones) this.tombstones.delete(this.tombstones.keys().next().value!);
  }

  /**
   * A frame for a stream no longer open. Only ids already used are possible; the frames the host can
   * still send because of a race (the rest of an answer to a cancelled stream, its cancel after an
   * early answer, upload credit) are dropped, nothing reopens a stream or gets credit again.
   */
  private late(metadata: Exclude<TunnelMetadata, { kind: 'request' | 'ping' | 'pong' }>): void {
    if (metadata.id > this.lastId) throw Error('invalid_id');
    if ((metadata.kind === 'body' || metadata.kind === 'end') && metadata.direction !== 'response')
      throw Error('invalid_frame');
    if (metadata.kind === 'credit' && metadata.direction !== 'request') throw Error('invalid_frame');
  }
}
