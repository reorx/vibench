import { TunnelBudget } from './budget.ts';
import { TUNNEL_LIMITS, type TunnelMetadata, type TunnelRequest } from '@vibench/connection/tunnel';
import type { VersionInfo } from '@vibench/http';
import { tunnelRoute, type DispatchTunnel, type TunnelContext, type TunnelTiming } from './ingress.ts';
import type { Logger } from '../logger.ts';
import { BODY_LIMITS } from '../http/body.ts';

interface Flow {
  request: TunnelRequest;
  sse: boolean;
  abort: AbortController;
  input?: ReadableStreamDefaultController<Uint8Array>;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  /** The handler has produced a response (or failed); before that only the handler can be slow. */
  responded: boolean;
  requestEnd: boolean;
  requestCredit: number;
  requestExpected?: number;
  received: number;
  /** Request bytes handed to the handler since its last pull; their budget is returned on the next pull. */
  consumed: number;
  inputBytes: number;
  responseCredit: number;
  expected?: number;
  sent: number;
  pumping: boolean;
  /** Waiting for room in the channel's queue; resumed when queued records leave. */
  waiting: boolean;
  /**
   * The rest of the source chunk being sent. Not counted in the budget: the source decides its chunk
   * size (device artifacts read 4 MiB), the reader is not pulled again until it is sent, and only the
   * framed pieces cut from it enter the queue.
   */
  pending?: Uint8Array;
  touched: number;
  startedAt: number;
  timing: TunnelTiming;
  status?: number;
  /** The response's end is queued. */
  answered: boolean;
}

/** Framing overhead of one body record on top of its bytes: length prefix, metadata JSON, AEAD tag. */
const BODY_FRAME_SLACK = 256;
const LOGGED_REASONS = new Set(['queue_limit', 'invalid_frame', 'invalid_length', 'closed']);

interface Options {
  budget?: TunnelBudget;
  versions: VersionInfo;
  dispatch: DispatchTunnel;
  context: TunnelContext;
  /** Queues a frame; throws when it cannot (queue budget, framing, closed channel). */
  send(metadata: TunnelMetadata, body?: Uint8Array): void;
  close(): void;
  now?: () => number;
  logger?: Logger;
}

type Tombstone = { cancelled: boolean; at: number };

/**
 * Stream sequencing and credit for one device channel. Protocol violations throw; the record/WS
 * boundary catches them and closes the whole channel. Per-stream failures become `error` frames.
 */
export class HttpTunnel {
  private flows = new Map<number, Flow>();
  private lastId = 0;
  private tombstones = new Map<number, Tombstone>();
  private budget: TunnelBudget;
  private closed = false;
  private options: Options;
  private now: () => number;
  private timer: NodeJS.Timeout;

  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.budget = options.budget ?? new TunnelBudget();
    this.timer = setInterval(() => {
      try {
        this.expire();
      } catch {
        this.close();
        this.options.close();
      }
    }, 1000);
    this.timer.unref();
  }

  get size(): number {
    return this.flows.size;
  }

  receive(frame: TunnelMetadata, body: Uint8Array = new Uint8Array()): void {
    if (this.closed) throw Error('closed');
    if (frame.kind === 'ping' || frame.kind === 'pong') throw Error('invalid_frame');
    if (frame.kind === 'request') return this.request(frame);
    const flow = this.flows.get(frame.id);
    if (!flow) return this.late(frame);
    flow.touched = this.now();
    if (frame.kind === 'cancel') return this.retire(flow, true);
    if (frame.kind === 'credit') {
      if (frame.direction !== 'response' || flow.responseCredit + frame.bytes > TUNNEL_LIMITS.credit)
        throw Error('invalid_credit');
      flow.responseCredit += frame.bytes;
      void this.pump(flow);
      return;
    }
    if (frame.kind === 'body') {
      if (
        frame.direction !== 'request' ||
        flow.requestEnd ||
        !flow.input ||
        body.byteLength !== frame.size ||
        frame.size > flow.requestCredit
      ) {
        throw Error('invalid_body');
      }
      flow.requestCredit -= frame.size;
      if (!flow.received && flow.timing.route === 'POST /api/attachments') flow.timing.operation?.firstByte();
      flow.received += frame.size;
      flow.consumed += frame.size;
      if (flow.requestExpected !== undefined && flow.received > flow.requestExpected) throw Error('invalid_length');
      flow.input.enqueue(body.slice());
      return;
    }
    if (frame.kind === 'end') {
      if (
        frame.direction !== 'request' ||
        flow.requestEnd ||
        (flow.requestExpected !== undefined && flow.received !== flow.requestExpected)
      ) {
        throw Error('invalid_end');
      }
      flow.requestEnd = true;
      flow.input?.close();
      return;
    }
    throw Error('invalid_frame');
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    for (const flow of [...this.flows.values()]) this.retire(flow, true);
  }

  /**
   * Frames for an id that has no live stream. Ids are never reused: only already-allocated ids are
   * accepted, and only frames a correct peer can still send because of a race are absorbed.
   */
  private late(frame: Exclude<TunnelMetadata, { kind: 'request' | 'ping' | 'pong' }>): void {
    if (frame.id > this.lastId) throw Error('invalid_id');
    const tombstone = this.tombstones.get(frame.id);
    // The peer may still be granting credit or cancelling while our response end is on the way.
    if (frame.kind === 'cancel' || (frame.kind === 'credit' && frame.direction === 'response' && tombstone)) return;
    // Upload remainder of a stream that we cancelled or answered early; it was authenticated and is dropped.
    if (
      (frame.kind === 'body' || frame.kind === 'end') &&
      frame.direction === 'request' &&
      (!tombstone || tombstone.cancelled)
    )
      return;
    throw Error('invalid_frame');
  }

  private request(request: TunnelRequest): void {
    if (request.id <= this.lastId) throw Error('invalid_id');
    if (
      request.apiVersion !== this.options.versions.apiVersion ||
      request.tunnelVersion !== this.options.versions.tunnelVersion
    ) {
      throw Error('version_mismatch');
    }
    this.lastId = request.id;
    // Judged on the route the path names, the way the router will see it (security review #14).
    const sse = tunnelRoute(request.path) === '/api/stream';
    const flows = [...this.flows.values()];
    if (
      flows.length >= TUNNEL_LIMITS.streams ||
      (sse && flows.filter((flow) => flow.sse).length >= TUNNEL_LIMITS.sse)
    ) {
      this.bury(request.id, true);
      this.options.send({ kind: 'error', id: request.id, code: 'request_limit' });
      return;
    }
    const lengths = request.headers.filter(([name]) => name.toLowerCase() === 'content-length');
    if (lengths.length > 1) throw Error('invalid_length');
    const flow: Flow = {
      request,
      sse,
      abort: new AbortController(),
      responded: false,
      requestEnd: false,
      requestCredit: 0,
      received: 0,
      consumed: 0,
      inputBytes: 0,
      responseCredit: 0,
      sent: 0,
      pumping: false,
      waiting: false,
      touched: this.now(),
      startedAt: this.now(),
      timing: {},
      answered: false,
      ...(lengths[0] ? { requestExpected: parseLength(lengths[0][1]) } : {}),
    };
    this.flows.set(request.id, flow);
    const body =
      request.method === 'GET' || request.method === 'HEAD'
        ? undefined
        : new ReadableStream<Uint8Array>(
            {
              start: (controller) => {
                flow.input = controller;
              },
              pull: () => this.grantUpload(flow),
              cancel: () => {
                if (this.live(flow)) this.retire(flow, true);
              },
            },
            { highWaterMark: 0 },
          );
    void this.dispatch(flow, body);
  }

  /**
   * Upload credit is granted only when the handler reads, and never for more than
   * the request's cap and one byte (security review #3): the byte past the cap tells the handler the
   * body is too large (the API answers 413), and a handler that still asks for more fails the stream.
   */
  private grantUpload(flow: Flow): void {
    if (!this.live(flow)) return;
    this.budget.release(flow.consumed);
    flow.inputBytes -= flow.consumed;
    flow.consumed = 0;
    const { requestCredit: outstanding, requestExpected: length, received } = flow;
    if (flow.requestEnd || outstanding >= TUNNEL_LIMITS.credit / 2) return;
    if (length !== undefined && received + outstanding >= length) return;
    // Judged when the handler reads: by then the API has bound the channel to this request's login, if it has one.
    const cap = this.options.context.loginHash === undefined ? BODY_LIMITS.anonymous : BODY_LIMITS.authenticated;
    const remaining = Math.min(length ?? Infinity, cap + 1) - received - outstanding;
    if (remaining <= 0) {
      if (!outstanding) this.fail(flow, 'request_limit');
      return;
    }
    // Spare room buys fewer round trips. Never compete for the last half with other streams.
    const refill = Math.min(remaining, TUNNEL_LIMITS.credit - outstanding);
    const wide = length !== undefined && this.budget.room() - refill >= TUNNEL_LIMITS.queue / 2;
    if (!wide && outstanding) return;
    const bytes = wide ? refill : Math.min(remaining, TUNNEL_LIMITS.body);
    try {
      this.budget.reserve(bytes);
    } catch (error) {
      return this.broken(flow, 'credit', error);
    }
    flow.inputBytes += bytes;
    flow.requestCredit += bytes;
    this.emit(flow, { kind: 'credit', id: flow.request.id, direction: 'request', bytes });
  }

  /** Streams that stopped for want of queue room go on once queued records have left. */
  resume(): void {
    for (const flow of [...this.flows.values()]) {
      if (!flow.waiting) continue;
      flow.waiting = false;
      void this.pump(flow);
    }
  }

  /** Async HTTP operation boundary: never send exception text to a peer. */
  private async dispatch(flow: Flow, body: ReadableStream<Uint8Array> | undefined): Promise<void> {
    try {
      const shared = this.options.context;
      const context: TunnelContext = {
        connectionId: shared.connectionId,
        get loginHash() {
          return shared.loginHash;
        },
        budget: shared.budget,
        timing: flow.timing,
        canLogin: () => shared.canLogin(),
        authenticate: (login) => shared.authenticate(login),
        logout: () => {
          for (const other of [...this.flows.values()]) if (other !== flow) this.retire(other, true);
          shared.logout();
        },
      };
      const response = await this.options.dispatch(flow.request, body, flow.abort.signal, context);
      flow.responded = true;
      flow.status = response.status;
      if (!this.live(flow)) {
        await response.body?.cancel();
        return;
      }
      const headers: [string, string][] = [];
      for (const [name, value] of response.headers) if (name !== 'set-cookie') headers.push([name, value]);
      for (const value of response.headers.getSetCookie()) headers.push(['set-cookie', value]);
      const noBody = flow.request.method === 'HEAD' || response.status === 204 || response.status === 304;
      const length = response.headers.get('content-length');
      if (!noBody && length !== null) flow.expected = parseLength(length);
      const metadata: TunnelMetadata = {
        kind: 'response',
        id: flow.request.id,
        status: response.status,
        headers,
        apiVersion: this.options.versions.apiVersion,
        tunnelVersion: this.options.versions.tunnelVersion,
      };
      // Headers that cannot be framed or queued fail this stream only, not the channel.
      if (!this.emit(flow, metadata)) return void (await response.body?.cancel());
      if (noBody || !response.body) {
        await response.body?.cancel();
        this.endResponse(flow);
        return;
      }
      flow.reader = response.body.getReader();
      await this.pump(flow);
    } catch (error) {
      flow.responded = true;
      if (error instanceof Error && error.message === 'route_not_allowed') this.fail(flow, 'route_not_allowed');
      else this.broken(flow, 'response', error);
    }
  }

  /**
   * One reader per response, never buffering an entire HTTP entity. Pieces are cut to the body limit
   * before they take queue budget; with no room the stream waits for `resume()` instead of failing.
   */
  private async pump(flow: Flow): Promise<void> {
    if (flow.pumping || !flow.reader || !this.live(flow)) return;
    flow.pumping = true;
    try {
      while (this.live(flow) && flow.responseCredit > 0) {
        if (!flow.pending) {
          const result = await flow.reader.read();
          if (!this.live(flow)) return;
          if (result.done) return this.endResponse(flow);
          flow.pending = result.value;
        }
        const length = Math.min(TUNNEL_LIMITS.body, flow.responseCredit, flow.pending.byteLength);
        if (length) {
          if (this.budget.room() < length + BODY_FRAME_SLACK) {
            flow.waiting = true;
            return;
          }
          if (flow.expected !== undefined && flow.sent + length > flow.expected) throw Error('invalid_length');
          const piece = flow.pending.subarray(0, length);
          if (!this.emit(flow, { kind: 'body', id: flow.request.id, direction: 'response', size: length }, piece)) return;
          flow.sent += length;
          flow.responseCredit -= length;
          flow.touched = this.now();
        }
        flow.pending = length === flow.pending.byteLength ? undefined : flow.pending.subarray(length);
      }
    } catch (error) {
      this.broken(flow, 'body', error);
    } finally {
      flow.pumping = false;
    }
  }

  private endResponse(flow: Flow): void {
    if (flow.expected !== undefined && flow.expected !== flow.sent) throw Error('invalid_length');
    if (!this.emit(flow, { kind: 'end', id: flow.request.id, direction: 'response' })) return;
    flow.answered = true;
    if (flow.requestEnd) return this.retire(flow, false);
    // Answered before the upload finished: stop the rest of it.
    if (!this.emit(flow, { kind: 'cancel', id: flow.request.id, reason: 'aborted' })) return;
    this.retire(flow, true);
  }

  /** Queues a frame of this stream; a failure ends the stream alone. */
  private emit(flow: Flow, metadata: TunnelMetadata, body?: Uint8Array): boolean {
    try {
      this.options.send(metadata, body);
      return true;
    } catch (error) {
      this.broken(flow, metadata.kind, error);
      return false;
    }
  }

  /** A stream the host itself could not carry on: logged (fixed codes only), then failed alone. */
  private broken(flow: Flow, frame: string, error: unknown): void {
    if (!this.live(flow)) return;
    const message = error instanceof Error ? error.message : '';
    this.options.logger?.warn('tunnel stream failed', {
      connectionId: this.options.context.connectionId, stream: flow.request.id, frame,
      reason: LOGGED_REASONS.has(message) ? message : 'source_error',
    });
    this.fail(flow, 'internal_error');
  }

  /** Ends a stream with a transport error. Only when even that cannot be queued is the channel lost. */
  private fail(flow: Flow, code: 'route_not_allowed' | 'request_limit' | 'internal_error' | 'timeout'): void {
    if (!this.live(flow)) return;
    try {
      this.options.send({ kind: 'error', id: flow.request.id, code });
    } catch {
      this.close();
      this.options.close();
      return;
    }
    this.retire(flow, true);
  }

  private live(flow: Flow): boolean {
    return !this.closed && this.flows.get(flow.request.id) === flow;
  }

  private bury(id: number, cancelled: boolean): void {
    this.tombstones.set(id, { cancelled, at: this.now() });
    if (this.tombstones.size > TUNNEL_LIMITS.tombstones) this.tombstones.delete(this.tombstones.keys().next().value!);
  }

  private retire(flow: Flow, abort: boolean): void {
    if (this.flows.get(flow.request.id) !== flow) return;
    this.flows.delete(flow.request.id);
    this.bury(flow.request.id, abort);
    flow.timing.operation?.finish(!flow.answered, flow.input ? flow.received : flow.sent);
    this.log(flow);
    this.budget.release(flow.inputBytes);
    flow.inputBytes = 0;
    flow.pending = undefined;
    flow.waiting = false;
    if (abort) {
      flow.abort.abort();
      if (!flow.requestEnd) flow.input?.error(Error('aborted'));
    }
    void flow.reader?.cancel().catch(() => {});
  }

  /** One line per request, as the browser entrance has (http/web-entry.ts), by its route: the raw path has IDs. */
  private log({ request, startedAt, timing, status, sent, received, input, answered }: Flow): void {
    const route = timing.route ?? `${request.method} (no route)`;
    if (route.endsWith(' /api/usage/pages')) return;
    const round = (ms: number | undefined) => ms && Math.round(ms);
    this.options.logger?.info('tunnel', {
      access: `${route} ${status ?? '-'} ${this.now() - startedAt}ms`,
      handleMs: round(timing.handleMs),
      gzipMs: round(timing.gzipMs),
      bytes: sent,
      ...(input && { received }),
      ...(answered ? {} : { cut: true }),
    });
  }

  /** A stream waiting on its peer for 30 seconds is cut; a slow handler is bounded by its own timeouts. */
  private expire(): void {
    const now = this.now();
    for (const [id, tombstone] of this.tombstones)
      if (now - tombstone.at > TUNNEL_LIMITS.tombstoneMs) this.tombstones.delete(id);
    for (const flow of [...this.flows.values()]) {
      const awaitingHandler = flow.requestEnd && !flow.responded;
      if (!awaitingHandler && now - flow.touched > 30000) this.fail(flow, 'timeout');
    }
  }
}

function parseLength(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('invalid_length');
  return Number(value);
}
