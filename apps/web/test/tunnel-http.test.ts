import { TUNNEL_LIMITS, type TunnelMetadata } from '@vibench/connection/tunnel';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { TunnelHttp, TunnelRequestError } from '../src/lib/tunnel/http.ts';

// The device's side of the tunnel's HTTP streams (tunnel-spec「固定发现与业务帧」, the host side is
// apps/server/src/relay/http-tunnel.ts): what the page sends for a request, how it takes a response
// with credit, and which failure means the request was never sent and which that its outcome is unknown.

const VERSIONS = { apiVersion: 1, tunnelVersion: 1 };
const encoder = new TextEncoder();

function setup() {
  const sent: Array<{ metadata: TunnelMetadata; body: Uint8Array }> = [];
  const wire = {
    broken: false,
    buffered: () => 0,
    send(metadata: TunnelMetadata, body?: Uint8Array) {
      if (wire.broken) throw new Error('closed');
      sent.push({ metadata, body: body ?? new Uint8Array() });
    },
  };
  const http = new TunnelHttp(wire, VERSIONS);
  const kinds = (id?: number) =>
    sent
      .filter((f) => id === undefined || ('id' in f.metadata && f.metadata.id === id))
      .map((f) => summary(f.metadata));
  const respond = (id: number, status = 200, headers: [string, string][] = []) =>
    http.receive({ kind: 'response', id, status, headers, ...VERSIONS });
  const body = (id: number, bytes: Uint8Array) =>
    http.receive({ kind: 'body', id, direction: 'response', size: bytes.byteLength }, bytes);
  const end = (id: number) => http.receive({ kind: 'end', id, direction: 'response' });
  return { sent, wire, http, kinds, respond, body, end };
}

function summary(metadata: TunnelMetadata): string {
  switch (metadata.kind) {
    case 'request':
      return `request ${metadata.method} ${metadata.path}`;
    case 'credit':
      return `credit ${metadata.direction} ${metadata.bytes}`;
    case 'body':
      return `body ${metadata.direction} ${metadata.size}`;
    case 'end':
      return `end ${metadata.direction}`;
    case 'cancel':
      return `cancel ${metadata.reason}`;
    default:
      return metadata.kind;
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);

it('gzip 按帧计数，解压交给上层，取消和断开穿过解压流', async () => {
  const data = '中文'.repeat(1024);
  const compressed = gzipSync(data);
  for (const mode of ['end', 'cancel', 'close']) {
    const t = setup();
    const pending = t.http.fetch('/api/projects', { method: 'GET', headers: [] });
    // The first stream starts synchronously.
    t.respond(1, 200, [['content-encoding', 'gzip']]);
    const result = await pending;
    expect(result.headers).toEqual([]);
    t.body(1, compressed.subarray(0, 5));
    if (mode === 'cancel') {
      await result.body.cancel();
      await vi.waitFor(() => expect(t.kinds()).toContain('cancel aborted'));
    } else if (mode === 'close') {
      t.http.close();
      await expect(new Response(result.body).text()).rejects.toBeInstanceOf(TunnelRequestError);
    } else {
      t.body(1, compressed.subarray(5));
      t.end(1);
      expect(await new Response(result.body).text()).toBe(data);
      expect(result.wireBytes()).toBe(compressed.length);
    }
  }
});

it('大文件等积压消退，小正文先走，进度不回退，取消和关闭都停掉计时', async () => {
  vi.useFakeTimers();
  try {
    for (const abort of [true, false]) {
      const { http, wire, kinds } = setup();
      const controller = new AbortController();
      const progress: number[] = [];
      const init = { method: 'POST' as const, headers: [], signal: controller.signal };
      const upload = http.fetch('/api/attachments', { ...init, body: bytes(200000), onSent: (n) => progress.push(n) });
      const small = http.fetch('/api/message', { ...init, body: bytes(1) });
      const ended = Promise.allSettled([upload, small]);
      let queued = 40000;
      wire.buffered = () => queued;
      const send = wire.send;
      wire.send = (frame, data) => {
        send(frame, data);
        queued += data?.length ?? 0;
      };
      for (const id of [1, 2]) http.receive({ kind: 'credit', direction: 'request', id, bytes: 200000 });
      expect(kinds(1)).toHaveLength(2);
      expect(kinds(2)).toContain('end request');
      for (const n of [0, 200000, 0, 0]) {
        queued = n;
        vi.advanceTimersByTime(50);
      }
      expect(kinds(1)).toHaveLength(5);
      expect(progress.at(-1)).toBe(65536);
      expect(progress).toEqual([...progress].sort((a, b) => a - b));
      if (abort) controller.abort();
      http.close();
      await ended;
      expect(vi.getTimerCount()).toBe(0);
    }
  } finally {
    vi.useRealTimers();
  }
});

describe('一个请求怎么发', () => {
  it('GET：request（版本在帧字段里）→ 响应方向授信 256 KiB → request end；收齐 response、body、end 才算完', async () => {
    const t = setup();
    const pending = t.http.fetch('/api/issues?x=1', { method: 'GET', headers: [['accept', 'application/json']] });
    await tick();
    expect(t.sent[0]!.metadata).toEqual({
      kind: 'request',
      id: 1,
      method: 'GET',
      path: '/api/issues?x=1',
      headers: [
        ['accept', 'application/json'],
        ['accept-encoding', 'gzip'],
      ],
      ...VERSIONS,
    });
    expect(t.kinds()).toEqual([
      'request GET /api/issues?x=1',
      `credit response ${TUNNEL_LIMITS.credit}`,
      'end request',
    ]);
    t.respond(1, 200, [
      ['content-type', 'application/json'],
      ['content-length', '7'],
    ]);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers).toEqual([
      ['content-type', 'application/json'],
      ['content-length', '7'],
    ]);
    t.body(1, encoder.encode('{"a":1}'));
    t.end(1);
    expect(await new Response(response.body).text()).toBe('{"a":1}');
    expect(t.http.size).toBe(0);
  });

  it('id 每个请求加一，不复用', async () => {
    const t = setup();
    void t.http.fetch('/api/a', { method: 'GET', headers: [] }).catch(() => {});
    void t.http.fetch('/api/b', { method: 'GET', headers: [] }).catch(() => {});
    await tick();
    expect(t.sent.filter((f) => f.metadata.kind === 'request').map((f) => 'id' in f.metadata && f.metadata.id)).toEqual(
      [1, 2],
    );
  });

  it('POST：等主机给 request 方向的 credit 才发正文，每条不超过拿到的 credit 和 32 KiB，最后 end', async () => {
    const t = setup();
    const payload = bytes(40_000);
    const pending = t.http.fetch('/api/issues', {
      method: 'POST',
      headers: [['content-type', 'application/json']],
      body: payload,
    });
    await tick();
    expect(t.kinds(1)).toEqual(['request POST /api/issues', `credit response ${TUNNEL_LIMITS.credit}`]);
    t.http.receive({ kind: 'credit', id: 1, direction: 'request', bytes: 32768 });
    await tick();
    expect(t.kinds(1).slice(2)).toEqual(['body request 32768']);
    t.http.receive({ kind: 'credit', id: 1, direction: 'request', bytes: 32768 });
    await tick();
    expect(t.kinds(1).slice(3)).toEqual(['body request 7232', 'end request']);
    t.respond(1, 201);
    t.end(1);
    expect((await pending).status).toBe(201);
  });

  it('主机在上传完之前就回了完整响应，随后 cancel：停止上传，响应照样有效', async () => {
    const t = setup();
    const pending = t.http.fetch('/api/issues', { method: 'POST', headers: [], body: bytes(100_000) });
    await tick();
    t.http.receive({ kind: 'credit', id: 1, direction: 'request', bytes: 32768 });
    await tick();
    t.respond(1, 401, [['content-type', 'application/json']]);
    t.body(1, encoder.encode('{}'));
    t.end(1);
    t.http.receive({ kind: 'cancel', id: 1, reason: 'aborted' });
    const response = await pending;
    expect(await new Response(response.body).text()).toBe('{}');
    await tick();
    expect(t.kinds(1).filter((k) => k.startsWith('body') || k === 'end request')).toEqual(['body request 32768']);
  });

  it('响应方向的 credit 攒到 128 KiB 才补一次，未消费的不超过 256 KiB', async () => {
    const t = setup();
    const pending = t.http.fetch('/api/file', { method: 'GET', headers: [] });
    t.respond(1, 200);
    const response = await pending;
    const reader = response.body.getReader();
    for (let i = 0; i < 8; i++) t.body(1, bytes(32768));
    expect(() => t.body(1, bytes(1))).toThrow();
  });

  it('读掉多少补多少：读完 4 块（128 KiB）补一次 131072', async () => {
    const t = setup();
    const pending = t.http.fetch('/api/file', { method: 'GET', headers: [] });
    t.respond(1, 200);
    const reader = (await pending).body.getReader();
    for (let i = 0; i < 8; i++) t.body(1, bytes(32768));
    for (let i = 0; i < 3; i++) await reader.read();
    expect(t.kinds(1).filter((k) => k.startsWith('credit'))).toEqual([`credit response ${TUNNEL_LIMITS.credit}`]);
    await reader.read();
    expect(t.kinds(1).filter((k) => k.startsWith('credit'))).toEqual([
      `credit response ${TUNNEL_LIMITS.credit}`,
      'credit response 131072',
    ]);
    for (let i = 0; i < 4; i++) t.body(1, bytes(32768));
    expect(() => t.body(1, bytes(1))).toThrow();
  });
});

describe('取消和迟到的帧', () => {
  it('发出之前取消：not_sent，什么都没发', async () => {
    const t = setup();
    const abort = new AbortController();
    abort.abort();
    await expect(t.http.fetch('/api/a', { method: 'GET', headers: [], signal: abort.signal })).rejects.toMatchObject({
      code: 'aborted',
      sent: false,
    });
    expect(t.sent).toEqual([]);
  });

  it('发出之后取消：同步发 cancel aborted；之后同 id 的 response、body、end、error 都被吸收', async () => {
    const t = setup();
    const abort = new AbortController();
    const pending = t.http.fetch('/api/a', { method: 'POST', headers: [], body: bytes(10), signal: abort.signal });
    await tick();
    abort.abort();
    expect(t.kinds(1).at(-1)).toBe('cancel aborted');
    await expect(pending).rejects.toMatchObject({ code: 'aborted', sent: true });
    t.respond(1, 200);
    t.body(1, bytes(10));
    t.end(1);
    t.http.receive({ kind: 'credit', id: 1, direction: 'request', bytes: 32768 });
    t.http.receive({ kind: 'error', id: 1, code: 'timeout' });
    expect(t.http.size).toBe(0);
  });

  it('读正文时取消：body 流报 AbortError，发 cancel，reader 释放', async () => {
    const t = setup();
    const abort = new AbortController();
    const pending = t.http.fetch('/api/file', { method: 'GET', headers: [], signal: abort.signal });
    t.respond(1, 200);
    const reader = (await pending).body.getReader();
    t.body(1, bytes(10));
    await reader.read();
    abort.abort();
    await expect(reader.read()).rejects.toMatchObject({ code: 'aborted' });
    expect(t.kinds(1).at(-1)).toBe('cancel aborted');
  });

  it('消费方放弃 body（reader.cancel）：发 cancel，流结束', async () => {
    const t = setup();
    const pending = t.http.fetch('/api/file', { method: 'GET', headers: [] });
    t.respond(1, 200);
    const reader = (await pending).body.getReader();
    await reader.cancel();
    expect(t.kinds(1).at(-1)).toBe('cancel aborted');
    expect(t.http.size).toBe(0);
  });
});

describe('失败：没发出去、结果未知、传输错误', () => {
  it('request_limit：没交给处理器', async () => {
    const t = setup();
    const pending = t.http.fetch('/api/a', { method: 'POST', headers: [], body: bytes(1) });
    await tick();
    t.http.receive({ kind: 'error', id: 1, code: 'request_limit' });
    await expect(pending).rejects.toMatchObject({ code: 'request_limit', sent: true });
  });

  it('响应头之前的 timeout / internal_error / route_not_allowed：拒绝并带上 code', async () => {
    for (const code of ['timeout', 'internal_error', 'route_not_allowed'] as const) {
      const t = setup();
      const pending = t.http.fetch('/api/a', { method: 'POST', headers: [], body: bytes(1) });
      await tick();
      t.http.receive({ kind: 'error', id: 1, code });
      await expect(pending).rejects.toMatchObject({ code, sent: true });
    }
  });

  it('响应头之后的 error：body 流以 outcome_unknown 失败', async () => {
    const t = setup();
    const pending = t.http.fetch('/api/a', { method: 'POST', headers: [], body: bytes(1) });
    t.respond(1, 200);
    const response = await pending;
    t.http.receive({ kind: 'error', id: 1, code: 'internal_error' });
    await expect(new Response(response.body).text()).rejects.toMatchObject({ code: 'outcome_unknown' });
  });

  it('隧道断了：已经发出、没收齐的是 outcome_unknown（含读到一半的 body），排队还没发的是 not_sent', async () => {
    const t = setup();
    const before = t.http.fetch('/api/a', { method: 'POST', headers: [], body: bytes(1) });
    const midway = t.http.fetch('/api/b', { method: 'GET', headers: [] });
    t.respond(2, 200);
    const response = await midway;
    t.body(2, bytes(5));
    await tick();
    t.http.close();
    await expect(before).rejects.toMatchObject({ code: 'outcome_unknown', sent: true });
    await expect(new Response(response.body).arrayBuffer()).rejects.toMatchObject({ code: 'outcome_unknown' });
    await expect(t.http.fetch('/api/c', { method: 'GET', headers: [] })).rejects.toMatchObject({
      code: 'not_sent',
      sent: false,
    });
  });

  it('收齐了 response end、只等主机 cancel 剩下的上传时隧道断了：响应完整，照样读得出来', async () => {
    const t = setup();
    const pending = t.http.fetch('/api/issues', { method: 'POST', headers: [], body: bytes(100_000) });
    await tick();
    t.respond(1, 401);
    t.body(1, encoder.encode('{}'));
    t.end(1);
    const response = await pending;
    t.http.close();
    expect(await new Response(response.body).text()).toBe('{}');
  });

  it('request 帧交给 send 时就失败：not_sent', async () => {
    const t = setup();
    t.wire.broken = true;
    await expect(t.http.fetch('/api/a', { method: 'POST', headers: [], body: bytes(1) })).rejects.toMatchObject({
      code: 'not_sent',
      sent: false,
    });
  });

  it('每条隧道同时最多 16 个请求：第 17 个在本地排队，前面的结束才发出', async () => {
    const t = setup();
    for (let i = 0; i < 16; i++) void t.http.fetch(`/api/${i}`, { method: 'GET', headers: [] }).catch(() => {});
    const seventeenth = t.http.fetch('/api/16', { method: 'GET', headers: [] });
    await tick();
    expect(t.sent.filter((f) => f.metadata.kind === 'request')).toHaveLength(16);
    t.respond(1, 204);
    t.end(1);
    await tick();
    expect(t.sent.filter((f) => f.metadata.kind === 'request')).toHaveLength(17);
    t.respond(17, 204);
    t.end(17);
    expect((await seventeenth).status).toBe(204);
  });
});

describe('协议违规：抛错，由调用方关闭整条隧道', () => {
  async function opened(method: 'GET' | 'HEAD' = 'GET', status = 200, headers: [string, string][] = []) {
    const t = setup();
    const pending = t.http.fetch('/api/a', { method, headers: [] });
    await tick();
    t.respond(1, status, headers);
    await pending;
    return t;
  }

  it('未来的 id、重复的 response、response 之前的 body、方向错误的帧', async () => {
    const t = setup();
    expect(() => t.respond(9)).toThrow();
    const a = await opened();
    expect(() => a.respond(1)).toThrow();
    const b = setup();
    void b.http.fetch('/api/a', { method: 'GET', headers: [] }).catch(() => {});
    await tick();
    expect(() => b.body(1, bytes(1))).toThrow();
    const c = await opened();
    expect(() => c.http.receive({ kind: 'credit', id: 1, direction: 'response', bytes: 1 })).toThrow();
    expect(() => c.http.receive({ kind: 'end', id: 1, direction: 'request' })).toThrow();
    expect(() =>
      c.http.receive({ kind: 'request', id: 2, method: 'GET', path: '/api/a', headers: [], ...VERSIONS }),
    ).toThrow();
  });

  it('HEAD、204、304 带正文', async () => {
    for (const [method, status] of [
      ['HEAD', 200],
      ['GET', 204],
      ['GET', 304],
    ] as const) {
      const t = await opened(method, status);
      expect(() => t.body(1, bytes(1)), `${method} ${status}`).toThrow();
    }
  });

  it('正文长度和 content-length 对不上', async () => {
    const over = await opened('GET', 200, [['content-length', '3']]);
    over.body(1, bytes(3));
    expect(() => over.body(1, bytes(1))).toThrow();
    const short = await opened('GET', 200, [['content-length', '3']]);
    short.body(1, bytes(2));
    expect(() => short.end(1)).toThrow();
  });

  it('超出 credit 的上传 credit（余额超过 256 KiB）', async () => {
    const t = setup();
    void t.http.fetch('/api/a', { method: 'POST', headers: [], body: bytes(1) }).catch(() => {});
    await tick();
    expect(() =>
      t.http.receive({ kind: 'credit', id: 1, direction: 'request', bytes: TUNNEL_LIMITS.credit + 1 }),
    ).toThrow();
  });
});

it('TunnelRequestError 说明请求有没有交出去', () => {
  expect(new TunnelRequestError('not_sent', false)).toMatchObject({ code: 'not_sent', sent: false });
});
