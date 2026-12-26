import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from '@vibench/test-kit';
import { HttpTunnel } from '../src/relay/http-tunnel.ts';
import { TunnelBudget } from '../src/relay/budget.ts';
import type { DispatchTunnel, TunnelContext } from '../src/relay/ingress.ts';
import { encodeFrame, type TunnelMetadata } from '@vibench/connection/tunnel';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';

const versions = {
  apiVersion: API_VERSION,
  tunnelVersion: TUNNEL_VERSION,
  dispatcherProtocolVersion: 1,
  build: 'test',
};
const request = (id = 1, extra: Partial<Extract<TunnelMetadata, { kind: 'request' }>> = {}) => ({
  kind: 'request' as const,
  id,
  method: 'GET' as const,
  path: '/api/version',
  headers: [] as [string, string][],
  apiVersion: API_VERSION,
  tunnelVersion: TUNNEL_VERSION,
  ...extra,
});
const end = (id = 1) => ({ kind: 'end' as const, id, direction: 'request' as const });
const credit = (id = 1, bytes = 262144) => ({ kind: 'credit' as const, id, direction: 'response' as const, bytes });
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function context(): TunnelContext {
  return { connectionId: 'one', loginHash: undefined, canLogin: () => true, authenticate: () => {}, logout: () => {} };
}

const open: HttpTunnel[] = [];
afterEach(() => {
  for (const tunnel of open.splice(0)) tunnel.close();
  vi.useRealTimers();
});

function setup(dispatch: DispatchTunnel, extra: { now?: () => number; context?: TunnelContext; budget?: TunnelBudget } = {}) {
  const sent: { metadata: TunnelMetadata; body?: Uint8Array }[] = [];
  let closed = 0;
  const tunnel = new HttpTunnel({
    versions,
    dispatch,
    // Like the channel's queue: a frame that cannot be framed throws.
    send: (metadata, body) => {
      encodeFrame(metadata, body);
      sent.push({ metadata, body: body?.slice() });
    },
    close: () => closed++,
    context: extra.context ?? context(),
    ...(extra.now ? { now: extra.now } : {}),
    ...(extra.budget ? { budget: extra.budget } : {}),
  });
  open.push(tunnel);
  return { tunnel, sent, kinds: () => sent.map((item) => item.metadata.kind), closed: () => closed };
}

describe('response streaming', () => {
  it('waits for credit; binary range and independent Set-Cookie survive; completion releases the stream', async () => {
    const { tunnel, sent, kinds } = setup(
      async () =>
        new Response(new Uint8Array([0, 255, 9]), {
          status: 206,
          headers: [
            ['content-length', '3'],
            ['set-cookie', 'a=1'],
            ['set-cookie', 'b=2'],
          ],
        }),
    );
    tunnel.receive(request());
    tunnel.receive(end());
    await tick();
    expect(kinds()).toEqual(['response']);
    expect(sent[0]!.metadata).toMatchObject({ status: 206 });
    expect(
      (sent[0]!.metadata as { headers: [string, string][] }).headers.filter(([name]) => name === 'set-cookie'),
    ).toEqual([
      ['set-cookie', 'a=1'],
      ['set-cookie', 'b=2'],
    ]);
    tunnel.receive(credit(1, 4));
    await tick();
    expect(kinds()).toEqual(['response', 'body', 'end']);
    expect(sent[1]!.body).toEqual(new Uint8Array([0, 255, 9]));
    expect(tunnel.size).toBe(0);
  });

  it('splits a large upstream chunk into 32 KiB bodies within credit', async () => {
    let bytes = 0;
    const { tunnel, sent } = setup(async () => new Response(new Uint8Array(1024 * 1024)));
    sent.length = 0;
    tunnel.receive(request());
    tunnel.receive(end());
    for (let n = 0; n < 5; n++) {
      tunnel.receive(credit());
      await tick();
    }
    for (const item of sent) bytes += item.body?.length ?? 0;
    expect(bytes).toBe(1024 * 1024);
    // How the upstream body arrives is the runtime's: one 1 MiB chunk under Node, 16 KiB and the rest under Bun.
    const bodies = sent.filter((item) => item.metadata.kind === 'body');
    expect(bodies.length).toBeGreaterThanOrEqual(32);
    expect(bodies.every((item) => item.body!.length <= 32768)).toBe(true);
    expect(Math.max(...sent.map((item) => item.body?.length ?? 0))).toBe(32768);
    expect(tunnel.size).toBe(0);
  });

  it('with no queue room a response waits instead of failing, and goes on when room frees', async () => {
    const budget = new TunnelBudget();
    const { tunnel, sent, kinds, closed } = setup(async () => new Response(new Uint8Array(100_000)), { budget });
    const filler = budget.room() - 1000;
    budget.reserve(filler);
    tunnel.receive(request());
    tunnel.receive(end());
    tunnel.receive(credit());
    await tick();
    expect(kinds()).toEqual(['response']);
    tunnel.resume();
    await tick();
    expect(kinds()).toEqual(['response']);
    budget.release(filler);
    tunnel.resume();
    await tick();
    expect(kinds()).toEqual(['response', 'body', 'body', 'body', 'body', 'end']);
    expect(sent.reduce((sum, item) => sum + (item.body?.length ?? 0), 0)).toBe(100_000);
    expect(closed()).toBe(0);
  });

  it('HEAD, 204 and 304 never emit a body; 416 keeps its status; a short body against content-length fails the stream', async () => {
    for (const [method, status] of [
      ['HEAD', 200],
      ['GET', 204],
      ['GET', 304],
    ] as const) {
      const { tunnel, kinds } = setup(async () => new Response(null, { status, headers: { 'content-length': '99' } }));
      tunnel.receive(request(1, { method }));
      tunnel.receive(end());
      await tick();
      expect(kinds()).toEqual(['response', 'end']);
    }
    const { tunnel, sent } = setup(
      async () => new Response('short', { status: 416, headers: { 'content-length': '99' } }),
    );
    tunnel.receive(request());
    tunnel.receive(end());
    tunnel.receive(credit());
    await tick();
    expect(sent[0]!.metadata).toMatchObject({ kind: 'response', status: 416 });
    expect(sent.at(-1)!.metadata).toEqual({ kind: 'error', id: 1, code: 'internal_error' });
  });

  it('a response whose headers cannot be framed fails that stream only', async () => {
    const headers = Array.from({ length: 70 }, (_, n) => [`x-h${n}`, String(n)] as [string, string]);
    const { tunnel, sent, closed } = setup(async () => new Response('x', { headers }));
    tunnel.receive(request());
    tunnel.receive(end());
    await tick();
    expect(sent.map((item) => item.metadata)).toEqual([{ kind: 'error', id: 1, code: 'internal_error' }]);
    expect(closed()).toBe(0);
  });

  it('route errors are reported as transport errors, not HTTP responses', async () => {
    const { tunnel, sent } = setup(async () => {
      throw Error('route_not_allowed');
    });
    tunnel.receive(request());
    await tick();
    expect(sent.map((item) => item.metadata)).toEqual([{ kind: 'error', id: 1, code: 'route_not_allowed' }]);
  });
});

describe('upload', () => {
  async function sendAll(length: number, count = 1) {
    const budget = new TunnelBudget();
    const { tunnel, sent } = setup(
      async (_, body) => {
        await new Response(body).arrayBuffer();
        return new Response(null, { status: 204 });
      },
      { budget, context: { ...context(), loginHash: 'login' } },
    );
    const remaining = new Map<number, number>();
    for (let id = 1; id <= count; id++) {
      tunnel.receive(request(id, { method: 'POST', headers: [['content-length', String(length)]] }));
      remaining.set(id, length);
    }
    const first: number[] = [];
    while (remaining.size) {
      await new Promise((resolve) => setImmediate(resolve));
      expect(sent.length).toBeGreaterThan(0);
      for (const { metadata } of sent.splice(0)) {
        if (metadata.kind !== 'credit') {
          expect(metadata.kind).not.toBe('error');
          continue;
        }
        const { id, bytes } = metadata;
        const left = remaining.get(id)!;
        if (left === length) first.push(bytes);
        expect(bytes).toBeLessThanOrEqual(left);
        for (let i = 0; i < bytes; i += 32768) {
          const size = Math.min(bytes - i, 32768);
          tunnel.receive({ kind: 'body', id, direction: 'request', size }, new Uint8Array(size));
        }
        if (bytes < left) remaining.set(id, left - bytes);
        else remaining.delete(id);
      }
    }
    // Let the handler pull once more before the device's end arrives.
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent.some(({ metadata }) => metadata.kind === 'credit')).toBe(false);
    for (let id = 1; id <= count; id++) tunnel.receive(end(id));
    await new Promise((resolve) => setImmediate(resolve));
    expect(tunnel.size).toBe(0);
    expect(budget.bytes).toBe(0);
    expect(sent.filter(({ metadata }) => metadata.kind === 'end').length).toBe(count);
    return first;
  }

  it('grants exactly the declared length, including whole chunks', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 2 ** 20 }), async (n) => {
        expect(await sendAll(n)).toEqual([Math.min(n, 262144)]);
      }),
      { seed: 214, numRuns: 25, examples: [[65536], [262144]] },
    );
  });

  it('sixteen simultaneous uploads fall back to one chunk and return every reservation', async () => {
    const first = await sendAll(524288, 16);
    expect(first).toContain(262144);
    expect(first).toContain(32768);
  });

  it('grants request credit only when the handler reads, and checks content-length', async () => {
    let text = '';
    const { tunnel, sent, kinds } = setup(async (_frame, body) => {
      text = await new Response(body).text();
      return new Response(null, { status: 204 });
    });
    tunnel.receive(request(1, { method: 'POST', headers: [['content-length', '5']] }));
    await tick();
    expect(sent[0]!.metadata).toEqual({ kind: 'credit', id: 1, direction: 'request', bytes: 5 });
    tunnel.receive({ kind: 'body', id: 1, direction: 'request', size: 5 }, new TextEncoder().encode('hello'));
    tunnel.receive(end());
    await tick();
    expect(text).toBe('hello');
    expect(kinds()).toEqual(['credit', 'response', 'end']);
    expect(tunnel.size).toBe(0);
  });

  it('an early response cancels the rest of the upload and absorbs its late frames', async () => {
    const { tunnel, kinds, closed } = setup(async () => new Response(null, { status: 204 }));
    tunnel.receive(request(1, { method: 'POST' }));
    await tick();
    expect(kinds()).toEqual(['response', 'end', 'cancel']);
    tunnel.receive({ kind: 'body', id: 1, direction: 'request', size: 1 }, new Uint8Array(1));
    tunnel.receive(end());
    expect(closed()).toBe(0);
  });

  it('more bytes than content-length or a short end close the channel', async () => {
    const { tunnel } = setup(async (_frame, body) => {
      await new Response(body).text();
      return new Response(null, { status: 204 });
    });
    tunnel.receive(request(1, { method: 'POST', headers: [['content-length', '1']] }));
    await tick();
    expect(() => tunnel.receive({ kind: 'body', id: 1, direction: 'request', size: 2 }, new Uint8Array(2))).toThrow();
    const short = setup(async (_frame, body) => {
      await new Response(body).text();
      return new Response(null, { status: 204 });
    });
    short.tunnel.receive(request(1, { method: 'POST', headers: [['content-length', '3']] }));
    await tick();
    expect(() => short.tunnel.receive(end())).toThrow('invalid_end');
  });
});

describe('upload caps (security review #3)', () => {
  const ANONYMOUS = 64 * 1024;
  const AUTHENTICATED = 16 * 1024 * 1024;

  /** A handler with no limit of its own: reads every byte it is given. */
  function unbounded() {
    const seen = { bytes: 0, failed: false };
    const dispatch: DispatchTunnel = async (_frame, body) => {
      const reader = body!.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          seen.bytes += value.byteLength;
        }
      } catch {
        seen.failed = true;
      }
      return new Response(null, { status: 204 });
    };
    return { seen, dispatch };
  }

  /** A device that uploads whatever it is granted, giving up past `max`; returns the bytes it sent. */
  async function upload(tunnel: HttpTunnel, sent: { metadata: TunnelMetadata }[], max: number) {
    let offered = 0;
    let seen = 0;
    for (let idle = 0; idle < 50 && offered <= max; ) {
      await new Promise((resolve) => setImmediate(resolve));
      const fresh = sent.slice(seen).map((item) => item.metadata);
      seen = sent.length;
      if (fresh.some((metadata) => metadata.kind !== 'credit')) break;
      let bytes = fresh.reduce((sum, metadata) => sum + (metadata.kind === 'credit' ? metadata.bytes : 0), 0);
      if (!bytes) {
        idle++;
        continue;
      }
      idle = 0;
      while (bytes > 0) {
        const size = Math.min(bytes, 32768);
        tunnel.receive({ kind: 'body', id: 1, direction: 'request', size }, new Uint8Array(size));
        offered += size;
        bytes -= size;
      }
    }
    return offered;
  }

  it('an anonymous channel hands a request 64 KiB and one byte at most; asking for more fails the stream alone', async () => {
    const { seen, dispatch } = unbounded();
    const { tunnel, sent, closed } = setup(dispatch);
    tunnel.receive(request(1, { method: 'POST', path: '/api/auth/passkey/link' }));
    const offered = await upload(tunnel, sent, 4 * ANONYMOUS);
    expect(offered).toBe(ANONYMOUS + 1);
    expect(sent.at(-1)!.metadata).toEqual({ kind: 'error', id: 1, code: 'request_limit' });
    await tick();
    expect(seen).toEqual({ bytes: ANONYMOUS + 1, failed: true });
    // The rest of the upload is absorbed; the channel stays.
    tunnel.receive({ kind: 'body', id: 1, direction: 'request', size: 1 }, new Uint8Array(1));
    tunnel.receive(end());
    expect(closed()).toBe(0);
    expect(tunnel.size).toBe(0);
  });

  it('a declared length over the cap gets no more credit either', async () => {
    const { dispatch } = unbounded();
    const { tunnel, sent } = setup(dispatch);
    tunnel.receive(request(1, { method: 'POST', headers: [['content-length', String(10 * ANONYMOUS)]] }));
    expect(await upload(tunnel, sent, 10 * ANONYMOUS)).toBe(ANONYMOUS + 1);
    expect(sent.at(-1)!.metadata).toEqual({ kind: 'error', id: 1, code: 'request_limit' });
  });

  it('a channel bound to a login hands a request up to 16 MiB and one byte', async () => {
    const { dispatch } = unbounded();
    const { tunnel, sent } = setup(dispatch, { context: { ...context(), loginHash: 'login' } });
    tunnel.receive(request(1, { method: 'POST', path: '/api/issues/iss_1/sessions' }));
    expect(await upload(tunnel, sent, AUTHENTICATED + ANONYMOUS)).toBe(AUTHENTICATED + 1);
    expect(sent.at(-1)!.metadata).toEqual({ kind: 'error', id: 1, code: 'request_limit' });
  });

  it('a handler that stops at the cap answers itself, and the rest of the upload is cancelled', async () => {
    const { tunnel, sent, kinds } = setup(async (_frame, body) => {
      const reader = body!.getReader();
      let bytes = 0;
      while (bytes <= ANONYMOUS) bytes += (await reader.read()).value!.byteLength;
      reader.releaseLock();
      return new Response('too large', { status: 413 });
    });
    tunnel.receive(request(1, { method: 'POST' }));
    expect(await upload(tunnel, sent, 4 * ANONYMOUS)).toBe(ANONYMOUS + 1);
    expect(kinds().filter((kind) => kind !== 'credit')).toEqual(['response']);
    tunnel.receive(credit());
    await tick();
    expect(kinds().filter((kind) => kind !== 'credit')).toEqual(['response', 'body', 'end', 'cancel']);
    expect(sent.find((item) => item.metadata.kind === 'response')!.metadata).toMatchObject({ status: 413 });
  });
});

describe('stream state machine', () => {
  it('uncredited body, wrong direction, future id, over-credit and a reused id close the channel', () => {
    const bad: [TunnelMetadata, number][] = [
      [{ kind: 'body', id: 1, direction: 'request', size: 1 }, 1],
      [{ kind: 'end', id: 1, direction: 'response' }, 0],
      [{ kind: 'credit', id: 2, direction: 'response', bytes: 1 }, 0],
      [{ kind: 'credit', id: 1, direction: 'request', bytes: 1 }, 0],
      [
        { kind: 'response', id: 1, status: 200, headers: [], apiVersion: API_VERSION, tunnelVersion: TUNNEL_VERSION },
        0,
      ],
      [{ kind: 'error', id: 1, code: 'timeout' }, 0],
      [request(), 0],
    ];
    for (const [frame, size] of bad) {
      const { tunnel } = setup(() => new Promise(() => {}));
      tunnel.receive(request());
      expect(() => tunnel.receive(frame, new Uint8Array(size))).toThrow();
    }
    const over = setup(() => new Promise(() => {}));
    over.tunnel.receive(request());
    over.tunnel.receive(credit(1, 262144));
    expect(() => over.tunnel.receive(credit(1, 1))).toThrow('invalid_credit');
  });

  it('a version mismatch never reaches the handler', () => {
    let count = 0;
    const { tunnel } = setup(async () => {
      count++;
      return new Response();
    });
    expect(() => tunnel.receive(request(1, { apiVersion: API_VERSION + 1 }))).toThrow('version_mismatch');
    expect(() => tunnel.receive(request(2, { tunnelVersion: TUNNEL_VERSION + 1 }))).toThrow('version_mismatch');
    expect(count).toBe(0);
  });

  it('sixteen streams and two SSE slots are hard ceilings; a refused id still absorbs its credit and end', () => {
    const { tunnel, sent, closed } = setup(() => new Promise(() => {}));
    for (let id = 1; id <= 17; id++) tunnel.receive(request(id));
    expect(tunnel.size).toBe(16);
    expect(sent.at(-1)!.metadata).toEqual({ kind: 'error', id: 17, code: 'request_limit' });
    tunnel.receive(credit(17));
    tunnel.receive(end(17));
    expect(closed()).toBe(0);
    const sse = setup(() => new Promise(() => {}));
    for (let id = 1; id <= 3; id++) sse.tunnel.receive(request(id, { path: '/api/stream' }));
    expect(sse.tunnel.size).toBe(2);
    expect(sse.sent.at(-1)!.metadata).toEqual({ kind: 'error', id: 3, code: 'request_limit' });
  });

  it('a credit or cancel racing a completed response is absorbed; a late request body is not', async () => {
    const { tunnel, kinds } = setup(async () => new Response('x'));
    tunnel.receive(request());
    tunnel.receive(end());
    tunnel.receive(credit());
    await tick();
    expect(kinds()).toEqual(['response', 'body', 'end']);
    tunnel.receive(credit(1, 1));
    tunnel.receive({ kind: 'cancel', id: 1, reason: 'aborted' });
    expect(() => tunnel.receive({ kind: 'body', id: 1, direction: 'request', size: 1 }, new Uint8Array(1))).toThrow();
  });

  it('cancel aborts the handler and the reader; late frames are absorbed without recreating the stream', async () => {
    let signal: AbortSignal | undefined;
    let cancelled = 0;
    const { tunnel } = setup(async (_frame, _body, s) => {
      signal = s;
      return new Response(
        new ReadableStream({
          pull() {},
          cancel() {
            cancelled++;
          },
        }),
      );
    });
    tunnel.receive(request(1, { method: 'POST' }));
    tunnel.receive(credit());
    await tick();
    tunnel.receive({ kind: 'cancel', id: 1, reason: 'aborted' });
    await tick();
    expect(signal!.aborted).toBe(true);
    expect(cancelled).toBe(1);
    tunnel.receive({ kind: 'body', id: 1, direction: 'request', size: 1 }, new Uint8Array(1));
    tunnel.receive(credit(1, 1));
    expect(tunnel.size).toBe(0);
  });

  it('expired tombstones never grant credit or recreate a stream', () => {
    let now = 0;
    const { tunnel } = setup(() => new Promise(() => {}), { now: () => now });
    tunnel.receive(request());
    tunnel.receive({ kind: 'cancel', id: 1, reason: 'aborted' });
    now = 31000;
    (tunnel as unknown as { expire(): void }).expire();
    tunnel.receive({ kind: 'body', id: 1, direction: 'request', size: 1 }, new Uint8Array(1));
    tunnel.receive({ kind: 'cancel', id: 1, reason: 'aborted' });
    expect(tunnel.size).toBe(0);
    expect(() => tunnel.receive(credit(1, 1))).toThrow();
    expect(() => tunnel.receive(request(1))).toThrow('invalid_id');
  });

  it('tombstones are bounded to 256', () => {
    const { tunnel } = setup(() => new Promise(() => {}));
    for (let id = 1; id <= 300; id++) {
      tunnel.receive(request(id));
      tunnel.receive({ kind: 'cancel', id, reason: 'aborted' });
    }
    expect((tunnel as unknown as { tombstones: Map<number, unknown> }).tombstones.size).toBe(256);
  });
});

describe('timeouts', () => {
  it('a stream blocked on the peer for 30 seconds is cut and its reader cancelled', async () => {
    let now = 0;
    let cancelled = 0;
    const { tunnel, sent } = setup(
      async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled++;
            },
          }),
        ),
      { now: () => now },
    );
    tunnel.receive(request(1, { path: '/api/stream' }));
    tunnel.receive(end());
    await tick();
    now = 31000;
    (tunnel as unknown as { expire(): void }).expire();
    await tick();
    expect(tunnel.size).toBe(0);
    expect(cancelled).toBe(1);
    expect(sent.at(-1)!.metadata).toEqual({ kind: 'error', id: 1, code: 'timeout' });
  });

  it('a slow handler is not cut while the request is complete', async () => {
    let now = 0;
    const { tunnel, sent } = setup(() => new Promise(() => {}), { now: () => now });
    tunnel.receive(request());
    tunnel.receive(end());
    now = 120000;
    (tunnel as unknown as { expire(): void }).expire();
    expect(tunnel.size).toBe(1);
    expect(sent).toEqual([]);
  });
});

describe('logout', () => {
  it('ends every other active stream immediately and keeps the logout response', async () => {
    let logouts = 0;
    let sse: AbortSignal | undefined;
    const shared = {
      ...context(),
      logout: () => {
        logouts++;
      },
    };
    const { tunnel, sent } = setup(
      async (frame, _body, signal, ctx) => {
        if (frame.path === '/api/stream') {
          sse = signal;
          return new Response(new ReadableStream({ pull() {} }));
        }
        ctx.logout();
        return new Response(null, { status: 204 });
      },
      { context: shared },
    );
    tunnel.receive(request(1, { path: '/api/stream' }));
    tunnel.receive(end(1));
    await tick();
    tunnel.receive(request(2, { method: 'POST', path: '/api/auth/logout' }));
    tunnel.receive(end(2));
    await tick();
    expect(sse!.aborted).toBe(true);
    expect(logouts).toBe(1);
    expect(sent.filter((item) => 'id' in item.metadata && item.metadata.id === 2).map((item) => item.metadata.kind)).toEqual([
      'response',
      'end',
    ]);
    expect(tunnel.size).toBe(0);
  });
});
