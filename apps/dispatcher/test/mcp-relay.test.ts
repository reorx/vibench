// The MCP relay (KI-147, KI-148; kb/notes/2026-12-09-ki147-148-design.md and the decisions of rl-ki-decide):
// a session's MCP calls go through it, and while the server cannot be reached they are held instead of failing.
// A real upstream on loopback that starts and stops; the relay's clock is a fake one, so no test waits for real.
import { afterEach, describe, expect, test } from 'bun:test';
import { connect } from 'node:net';
import { mkdtempSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

test('stable MCP addresses survive release and restart, but fail closed on port conflict', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'relay-'));
  const make = () => new McpRelay({ stateDir, log: createLogger('error') });
  const servers = [
    { name: 'a', url: 'http://127.0.0.1:1' },
    { name: 'b', url: 'http://127.0.0.1:1' },
  ];
  const register = (sessionId: string, resume = false) => relay!.register(servers, undefined, { sessionId, resume });
  relay = make();
  try {
    const original = register('one');
    const url = original.servers[0]!.url;
    expect(statSync(join(stateDir, 'mcp-relay.json')).mode & 0o777).toBe(0o600);
    expect(original.servers[1]!.url).not.toBe(url);
    expect(register('two').servers[0]!.url).not.toBe(url);
    original.release();
    expect((await fetch(url)).status).toBe(404);
    const next = register('one', true);
    expect(next.servers).toEqual(original.servers);
    original.release();
    next.release();
    await relay.stop();
    relay = make();
    expect(register('one', true).servers).toEqual(original.servers);
    await relay.stop();
    const occupied = Bun.serve({ hostname: '127.0.0.1', port: Number(new URL(url).port), fetch: () => new Response() });
    try {
      relay = make();
      expect(() => register('one', true)).toThrow(expect.objectContaining({ code: 'mcp_not_connected' }));
      const fresh = register('fresh');
      expect(new URL(fresh.servers[0]!.url).port).not.toBe(new URL(url).port);
      await relay.stop();
      relay = make();
      expect(register('fresh', true).servers).toEqual(fresh.servers);
      expect(() => register('one', true)).toThrow(expect.objectContaining({ code: 'mcp_not_connected' }));
    } finally {
      await occupied.stop(true);
    }
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

import { join } from 'node:path';
import { createLogger } from '../src/log.ts';
import {
  MCP_AGENT_TIMEOUT_MS,
  MCP_FORWARD_MS,
  MCP_HOLD_MS,
  McpRelay,
  TIMED_OUT_TEXT,
  UNREACHABLE_TEXT,
  type RelayClock,
} from '../src/agents/mcp-relay.ts';
import { freePort } from './support/mcp-server.ts';

/** Sleeps that end only when the test moves the time on. */
class FakeClock implements RelayClock {
  private time = 0;
  private timers: { at: number; wake: () => void }[] = [];
  now(): number {
    return this.time;
  }
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((wake) => {
      if (signal?.aborted) return wake();
      const timer = { at: this.time + ms, wake };
      this.timers.push(timer);
      signal?.addEventListener('abort', () => {
        this.timers = this.timers.filter((other) => other !== timer);
        wake();
      });
    });
  }
  get waiting(): number {
    return this.timers.length;
  }
  /** Someone sleeps until at most ms from now: 500 tells a held call from one that is out, which has a minute. */
  wakesIn(ms: number): boolean {
    return this.timers.some((timer) => timer.at <= this.time + ms);
  }
  advance(ms: number): void {
    this.time += ms;
    const due = this.timers.filter((timer) => timer.at <= this.time);
    this.timers = this.timers.filter((timer) => timer.at > this.time);
    for (const timer of due) timer.wake();
  }
}

type Rpc = { jsonrpc: '2.0'; id?: number | string; method: string; params?: Record<string, unknown> };
type Seen = { path: string; authorization: string | null; rpc: Rpc };

/** The server's MCP endpoint as far as the relay can tell: it can be stopped and started on the same port. */
class Upstream {
  readonly port = freePort();
  readonly seen: Seen[] = [];
  /** Answers a call; the default echoes the method. */
  answer: (rpc: Rpc) => Response | Promise<Response> = (rpc) =>
    rpc.id === undefined
      ? new Response(null, { status: 202 })
      : Response.json(
          { jsonrpc: '2.0', id: rpc.id, result: { echo: rpc.method } },
          { headers: { 'x-upstream': 'yes' } },
        );
  private server?: ReturnType<typeof Bun.serve>;

  url(path: string): string {
    return `http://127.0.0.1:${this.port}${path}`;
  }
  start(): void {
    this.server = Bun.serve({
      port: this.port,
      hostname: '127.0.0.1',
      idleTimeout: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        const rpc = (await request.json()) as Rpc;
        this.seen.push({ path: url.pathname + url.search, authorization: request.headers.get('authorization'), rpc });
        return this.answer(rpc);
      },
    });
  }
  async stop(): Promise<void> {
    await this.server?.stop(true);
    this.server = undefined;
  }
  methods(): string[] {
    return this.seen.map((entry) => entry.rpc.method);
  }
}

let relay: McpRelay | undefined;
let upstream: Upstream | undefined;
afterEach(async () => {
  await relay?.stop();
  await upstream?.stop();
  relay = undefined;
  upstream = undefined;
});

function setup() {
  const clock = new FakeClock();
  upstream = new Upstream();
  relay = new McpRelay({ log: createLogger('error'), clock });
  const registration = relay.register([
    {
      name: 'coordinator',
      url: upstream.url('/mcp/crd_1/worker?role=execute&name=w-1'),
      bearerTokenEnv: 'VIBENCH_MCP_TOKEN',
    },
  ]);
  const url = registration.servers[0]!.url;
  return { clock, upstream, registration, url };
}

let nextId = 1;

test('relay preflight is private; only a successful agent list counts and only that route adds authorization', async () => {
  const { upstream, url } = setup();
  upstream.answer = (rpc) =>
    Response.json({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'read_status' }] } });
  upstream.start();
  const reg = relay!.register([{ name: 'a_b', url: upstream.url('/a'), bearerTokenEnv: 'KEY' }]);
  const ready = await reg.prepare({ KEY: 'example' });
  expect(ready.names).toEqual([['read_status']]);
  let listed = false;
  void ready.listed.then(() => (listed = true));
  await call(url, 'tools/list');
  expect(listed).toBe(false);
  const local = reg.servers[0]!.url;
  await call(local, 'tools/list');
  expect(listed).toBe(true);
  expect(upstream.seen.map((x) => x.authorization)).toEqual(['Bearer example', 'Bearer as_1.secret', 'Bearer example']);
  reg.release();
  expect((await fetch(local)).status).toBe(404);
});
test('unreachable MCP preflight fails without the hold', async () => {
  const { registration } = setup();
  await expect(registration.prepare({ VIBENCH_MCP_TOKEN: 'example' })).rejects.toMatchObject({
    code: 'mcp_not_connected',
  });
});

function call(
  url: string,
  method = 'tools/call',
  init: { signal?: AbortSignal; id?: number | null; params?: object } = {},
) {
  const id = init.id === null ? undefined : (init.id ?? nextId++);
  const body: Rpc = {
    jsonrpc: '2.0',
    method,
    ...(id !== undefined && { id }),
    ...(init.params && { params: init.params as Rpc['params'] }),
  };
  return fetch(url, {
    method: 'POST',
    headers: {
      authorization: 'Bearer as_1.secret',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
    signal: init.signal,
  }).then(async (response) => ({
    id,
    status: response.status,
    headers: response.headers,
    body: response.status === 202 ? null : await response.json(),
  }));
}

/** Waits for a condition the relay brings about by itself (a probe, a send); gives up after a real 5 s. */
async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(2);
  }
}

/** Settles or not by the time the relay has gone back to sleep. */
function settledYet(promise: Promise<unknown>): () => boolean {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  return () => settled;
}

/**
 * A POST to the relay on a raw socket, the body sent in two parts with `between` run after the first: so the
 * relay is inside its handler, reading the body, when `between` runs. Resolves with the status line's code.
 */
function postInTwoParts(url: string, between: () => void): Promise<number> {
  const target = new URL(url);
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' });
  return new Promise((resolve, reject) => {
    const socket = connect({ host: target.hostname, port: Number(target.port) });
    let received = '';
    socket.on('data', (chunk) => {
      received += chunk.toString('utf8');
      const status = /^HTTP\/1\.1 (\d+)/.exec(received);
      if (status) {
        socket.destroy();
        resolve(Number(status[1]));
      }
    });
    socket.on('error', reject);
    socket.write(
      `POST ${target.pathname} HTTP/1.1\r\nHost: ${target.host}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body.slice(0, 5)}`,
    );
    // The headers are in: the relay's handler is waiting for the rest of the body.
    void Bun.sleep(20).then(() => {
      between();
      socket.write(body.slice(5));
    });
  });
}

/** Waits for a call while moving the fake time on in retry steps, so a call that is held again gets resent. */
async function answerMovingTime<T>(pending: Promise<T>, clock: FakeClock): Promise<T> {
  const settled = settledYet(pending);
  await until('the call to be answered', () => {
    clock.advance(500);
    return settled();
  });
  return pending;
}

describe('MCP 中继', () => {
  test('交给 Agent 的地址在回环上、每条会话一个路径；Agent 的时限盖过扣住和转发', () => {
    const { registration, url } = setup();
    expect(new URL(url).hostname).toBe('127.0.0.1');
    expect(registration.servers[0]).toMatchObject({ name: 'coordinator', bearerTokenEnv: 'VIBENCH_MCP_TOKEN' });
    const other = relay!.register([{ name: 'coordinator', url: upstream!.url('/mcp/crd_1/router') }]);
    expect(other.servers[0]!.url).not.toBe(url);
    expect(MCP_AGENT_TIMEOUT_MS).toBe(MCP_HOLD_MS + MCP_FORWARD_MS + 30_000);
    expect([MCP_HOLD_MS, MCP_FORWARD_MS]).toEqual([600_000, 60_000]);
  });

  test('Server 在：原样转到登记的地址（带查询串和凭据），状态和内容原样转回', async () => {
    const { upstream, url } = setup();
    upstream.start();
    const answer = await call(url, 'tools/list');
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ jsonrpc: '2.0', id: answer.id, result: { echo: 'tools/list' } });
    expect(answer.headers.get('x-upstream')).toBe('yes');
    expect(upstream.seen).toEqual([
      {
        path: '/mcp/crd_1/worker?role=execute&name=w-1',
        authorization: 'Bearer as_1.secret',
        rpc: expect.objectContaining({ method: 'tools/list' }),
      },
    ]);
    const notified = await call(url, 'notifications/initialized', { id: null });
    expect(notified.status).toBe(202);
  });

  test('Server 不在时的调用扣着，Server 回来后拿到它的应答，只到 Server 一次', async () => {
    const { clock, upstream, url } = setup();
    const pending = call(url);
    const settled = settledYet(pending);
    await until('the relay to hold the call', () => clock.waiting > 0);
    clock.advance(10_000);
    await until('the relay to hold it again', () => clock.waiting > 0);
    expect(settled()).toBe(false);
    upstream.start();
    clock.advance(500);
    const answer = await pending;
    expect(answer.body).toEqual({ jsonrpc: '2.0', id: answer.id, result: { echo: 'tools/call' } });
    expect(upstream.methods()).toEqual(['tools/call']);
  });

  test('一次停机满 10 分钟：扣着的回连接被拒的原文，新来的立刻回同一句；Server 回来后照常，时限清零', async () => {
    const { clock, upstream, url } = setup();
    const held = call(url);
    await until('the relay to hold the call', () => clock.waiting > 0);
    clock.advance(MCP_HOLD_MS - 1);
    await until('the relay to hold it again', () => clock.waiting > 0);
    clock.advance(500);
    const expired = await held;
    expect(expired.status).toBe(200);
    expect(expired.body).toEqual({
      jsonrpc: '2.0',
      id: expired.id,
      error: { code: -32001, message: UNREACHABLE_TEXT },
    });
    expect(UNREACHABLE_TEXT).toBe('ECONNREFUSED: Unable to connect. Is the computer able to access the url?');

    // Not another ten minutes: the outage is what counts, not the call.
    const next = await call(url);
    expect(next.body).toEqual({ jsonrpc: '2.0', id: next.id, error: { code: -32001, message: UNREACHABLE_TEXT } });
    const notice = await call(url, 'notifications/cancelled', { id: null, params: { requestId: 999 } });
    expect(notice.status).toBe(202);

    upstream.start();
    const back = await call(url);
    expect(back.body).toEqual({ jsonrpc: '2.0', id: back.id, result: { echo: 'tools/call' } });

    // The next outage starts from naught.
    await upstream.stop();
    const again = call(url);
    const settled = settledYet(again);
    await until('the relay to hold the call', () => clock.waiting > 0);
    clock.advance(MCP_HOLD_MS - 1);
    await until('the relay to hold it again', () => clock.waiting > 0);
    expect(settled()).toBe(false);
    upstream.start();
    clock.advance(500);
    expect((await again).body).toMatchObject({ result: { echo: 'tools/call' } });
  });

  // The Server of a version that is not confirmed yet answers everything so, before it looks at the request.
  describe('Server 起来了，但答 503 updating（正在更新）', () => {
    const updating = () => Response.json({ error: { code: 'updating', message: 'x' } }, { status: 503 });

    test('当作还没回来：扣着再试，开门后拿到它的应答', async () => {
      const { clock, upstream, url } = setup();
      const normal = upstream.answer;
      upstream.answer = updating;
      upstream.start();
      const pending = call(url);
      const settled = settledYet(pending);
      await until('the relay to hold the call', () => clock.wakesIn(500));
      clock.advance(500);
      await until('the relay to hold it again', () => upstream.seen.length === 2 && clock.wakesIn(500));
      expect(settled()).toBe(false);
      upstream.answer = normal;
      clock.advance(500);
      expect((await pending).body).toMatchObject({ result: { echo: 'tools/call' } });
    });

    test('不算收到了回答：10 分钟从最早连不上的那一刻算起', async () => {
      const { clock, upstream, url } = setup();
      const pending = call(url);
      await until('the relay to hold the call', () => clock.waiting > 0);
      upstream.answer = updating;
      upstream.start();
      clock.advance(MCP_HOLD_MS - 1);
      await until('the Server to refuse it', () => upstream.seen.length === 1 && clock.wakesIn(500));
      clock.advance(500);
      expect((await pending).body).toMatchObject({ error: { code: -32001, message: UNREACHABLE_TEXT } });
    });

    test('扣着的时候被取消：不再发', async () => {
      const { clock, upstream, url } = setup();
      upstream.answer = updating;
      upstream.start();
      const pending = call(url);
      await until('the relay to hold the call', () => upstream.seen.length === 1 && clock.wakesIn(500));
      const id = upstream.seen[0]!.rpc.id;
      expect((await call(url, 'notifications/cancelled', { id: null, params: { requestId: id } })).status).toBe(202);
      expect((await pending).body).toMatchObject({ error: { message: 'cancelled' } });
      expect(upstream.methods()).toEqual(['tools/call']);
    });

    test('别的 503 照旧原样转回', async () => {
      const { upstream, url } = setup();
      upstream.start();
      for (const body of ['busy', JSON.stringify({ error: { code: 'other' } }), 'null']) {
        upstream.answer = () => new Response(body, { status: 503 });
        const answer = await fetch(url, {
          method: 'POST',
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' }),
        });
        expect({ status: answer.status, body: await answer.text() }).toEqual({ status: 503, body });
      }
    });
  });

  // agy gives up a call after 180 s whatever it is told: the relay has to answer before that, or the Agent does
  // not know whether the tool ran.
  describe('自己有时限的 Agent（agy，一次调用 180 秒）', () => {
    const LIMIT = 180_000;
    function both() {
      const made = setup();
      const limited = relay!.register([{ name: 'coordinator', url: made.upstream.url('/mcp') }], LIMIT);
      return { ...made, limitedUrl: limited.servers[0]!.url };
    }

    test('Server 停着：它的调用扣 100 秒就回连不上，同时扣着的 claude 调用还等着', async () => {
      const { clock, url, limitedUrl } = both();
      const patient = call(url);
      const limited = call(limitedUrl);
      const settled = { patient: settledYet(patient), limited: settledYet(limited) };
      await until('both calls to be held', () => clock.waiting === 2);
      clock.advance(99_999);
      await until('both to be held again', () => clock.waiting === 2);
      expect(settled.limited()).toBe(false);
      clock.advance(500);
      const answer = await limited;
      expect(answer.body).toMatchObject({ id: answer.id, error: { code: -32001, message: UNREACHABLE_TEXT } });
      expect(settled.patient()).toBe(false);
      // Each call has its own time: the outage going on does not use it up.
      const next = call(limitedUrl);
      const nextSettled = settledYet(next);
      await until('the next call to be held', () => clock.waiting === 2);
      clock.advance(60_000);
      await until('it to be held again', () => clock.waiting === 2);
      expect(nextSettled()).toBe(false);
      clock.advance(40_000);
      expect((await next).body).toMatchObject({ error: { message: UNREACHABLE_TEXT } });
      expect(settled.patient()).toBe(false);
    });

    test('快到 100 秒时 Server 回来却不回答：到 160 秒也有应答', async () => {
      const { clock, upstream, limitedUrl } = both();
      upstream.answer = () => new Promise<Response>(() => {});
      const limited = call(limitedUrl);
      await until('the call to be held', () => clock.waiting === 1);
      clock.advance(99_000);
      await until('it to be held again', () => clock.waiting === 1);
      upstream.start();
      clock.advance(500);
      await until('the call to reach the server', () => upstream.seen.length === 1);
      await until('the relay to time it', () => clock.waiting === 1);
      clock.advance(MCP_FORWARD_MS);
      expect((await limited).body).toMatchObject({ error: { message: TIMED_OUT_TEXT } });
      expect(clock.now()).toBeLessThanOrEqual(160_000);
    });

    test('排在慢调用后面超过 100 秒的不再发给 Server：确定没有做过', async () => {
      const { clock, upstream, limitedUrl } = both();
      upstream.answer = () => new Promise<Response>(() => {});
      upstream.start();
      const calls = ['a', 'b', 'c'].map((name) => call(limitedUrl, 'tools/call', { params: { name } }));
      for (const sent of [1, 2]) {
        await until('the next call to reach the server', () => upstream.seen.length === sent);
        await until('the relay to time it', () => clock.waiting === 1);
        // All three came before any time passed.
        if (sent === 1) await Bun.sleep(20);
        clock.advance(MCP_FORWARD_MS);
        await calls[sent - 1];
      }
      expect((await calls[2]!).body).toMatchObject({ error: { message: UNREACHABLE_TEXT } });
      expect(upstream.seen).toHaveLength(2);
    });
  });

  test('转给 Server 之后 60 秒没回：回超时的原文，和 claude 自己的一样', async () => {
    const { clock, upstream, url } = setup();
    upstream.answer = () => new Promise<Response>(() => {});
    upstream.start();
    const pending = call(url);
    await until('the call to reach the server', () => upstream.seen.length === 1);
    await until('the relay to time the call', () => clock.waiting > 0);
    const settled = settledYet(pending);
    clock.advance(MCP_FORWARD_MS - 1);
    // An answer would come back over loopback: give it the time to.
    await Bun.sleep(20);
    expect(settled()).toBe(false);
    clock.advance(1);
    const answer = await pending;
    expect(answer.body).toEqual({ jsonrpc: '2.0', id: answer.id, error: { code: -32001, message: TIMED_OUT_TEXT } });
    expect(TIMED_OUT_TEXT).toBe('The operation timed out.');
  });

  test('转给 Server 之后它死在处理当中：不重发，回中继拿到的错误原文', async () => {
    const { clock, upstream, url } = setup();
    upstream.answer = () => {
      void upstream.stop();
      return new Promise<Response>(() => {});
    };
    upstream.start();
    const answer = await call(url);
    expect(answer.body).toMatchObject({ jsonrpc: '2.0', id: answer.id, error: { code: -32603 } });
    expect(typeof (answer.body as { error: { message: string } }).error.message).toBe('string');
    upstream.answer = (rpc) => Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
    upstream.start();
    clock.advance(MCP_HOLD_MS);
    await Bun.sleep(20);
    expect(upstream.methods()).toEqual(['tools/call']);
  });

  test('同一条会话的调用按到达顺序一个一个转：前一个有了结果才发下一个', async () => {
    const { clock, upstream, url } = setup();
    const first = call(url, 'tools/call', { params: { name: 'first' } });
    await until('the relay to hold the first call', () => clock.waiting > 0);
    const second = call(url, 'tools/call', { params: { name: 'second' } });
    await Bun.sleep(20);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    upstream.answer = async (rpc) => {
      if (rpc.params?.name === 'first') await gate;
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { name: rpc.params?.name } });
    };
    upstream.start();
    clock.advance(500);
    await until('the first call to reach the server', () => upstream.seen.length === 1);
    await Bun.sleep(20);
    expect(upstream.seen.length).toBe(1);
    release();
    expect((await first).body).toMatchObject({ result: { name: 'first' } });
    expect((await second).body).toMatchObject({ result: { name: 'second' } });
    expect(upstream.seen.map((entry) => entry.rpc.params?.name)).toEqual(['first', 'second']);
  });

  test('扣着的调用收到对应的 notifications/cancelled：通知回 202，Server 回来后两条都没到 Server', async () => {
    const { clock, upstream, url } = setup();
    const held = call(url);
    await until('the relay to hold the call', () => clock.waiting > 0);
    const heldId = (await Promise.resolve(nextId - 1)) as number;
    const notice = await call(url, 'notifications/cancelled', {
      id: null,
      params: { requestId: heldId, reason: 'AbortError: remote-cancel' },
    });
    expect(notice.status).toBe(202);
    expect((await held).body).toMatchObject({ jsonrpc: '2.0', id: heldId, error: expect.any(Object) });
    upstream.start();
    clock.advance(500);
    const after = await call(url);
    expect(after.body).toMatchObject({ result: { echo: 'tools/call' } });
    expect(upstream.methods()).toEqual(['tools/call']);
    expect(upstream.seen[0]!.rpc.id).toBe(after.id!);
  });

  test('已经转给 Server 的调用收到取消通知：通知照常转发', async () => {
    const { upstream, url } = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    upstream.answer = async (rpc) => {
      if (rpc.method === 'tools/call') await gate;
      return rpc.id === undefined
        ? new Response(null, { status: 202 })
        : Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
    };
    upstream.start();
    const sent = call(url);
    await until('the call to reach the server', () => upstream.seen.length === 1);
    const sentId = upstream.seen[0]!.rpc.id;
    const notice = call(url, 'notifications/cancelled', { id: null, params: { requestId: sentId } });
    release();
    await sent;
    expect((await notice).status).toBe(202);
    expect(upstream.methods()).toEqual(['tools/call', 'notifications/cancelled']);
  });

  test('会话注销后 Server 回来：扣着的没到 Server，之后的请求 404', async () => {
    const { clock, upstream, registration, url } = setup();
    const held = call(url).catch(() => undefined);
    await until('the relay to hold the call', () => clock.waiting > 0);
    registration.release();
    await held;
    upstream.start();
    clock.advance(500);
    await Bun.sleep(20);
    expect(upstream.seen).toEqual([]);
    expect((await call(url)).status).toBe(404);
  });

  test('客户端断开：扣着的调用丢掉，Server 回来后没到 Server', async () => {
    const { clock, upstream, url } = setup();
    const controller = new AbortController();
    const held = call(url, 'tools/call', { signal: controller.signal }).catch(() => 'aborted');
    await until('the relay to hold the call', () => clock.waiting > 0);
    controller.abort();
    expect(await held).toBe('aborted');
    await Bun.sleep(20);
    upstream.start();
    clock.advance(500);
    await Bun.sleep(20);
    expect(upstream.seen).toEqual([]);
  });

  test('正常转发之后不留计时：60 秒的转发时限随应答取消', async () => {
    const { clock, upstream, url } = setup();
    upstream.start();
    expect((await call(url)).body).toMatchObject({ result: { echo: 'tools/call' } });
    expect(clock.waiting).toBe(0);
  });

  test('扣着的调用被取消时，等下一次重试的那一段跟着醒来：同一条会话的下一个调用不用等', async () => {
    const { clock, upstream, url } = setup();
    const heldId = nextId;
    const held = call(url);
    await until('the relay to hold the call', () => clock.waiting > 0);
    await call(url, 'notifications/cancelled', { id: null, params: { requestId: heldId } });
    expect((await held).body).toMatchObject({ error: { code: -32800 } });
    upstream.start();
    // No time moves on: the next call goes as soon as the relay is free.
    const next = call(url);
    const settled = settledYet(next);
    await until('the next call to be answered', settled);
    expect((await next).body).toMatchObject({ result: { echo: 'tools/call' } });
    expect(upstream.methods()).toEqual(['tools/call']);
  });

  test('发出的那一刻连接被拒、而会话已经注销：不再扣、不再发，回会话已结束', async () => {
    const { clock, upstream, registration, url } = setup();
    upstream.start();
    const original = globalThis.fetch;
    let forwards = 0;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).startsWith(upstream.url('/'))) return original(input, init);
      forwards += 1;
      if (forwards > 1) return original(input, init);
      // The session ends while this send is under way, and the server turns out to have gone in between.
      registration.release();
      return Promise.reject(Object.assign(new TypeError('Unable to connect'), { code: 'ConnectionRefused' }));
    }) as typeof fetch;
    try {
      const answer = await answerMovingTime(call(url), clock);
      expect(forwards).toBe(1);
      expect(answer.body).toEqual({ jsonrpc: '2.0', id: answer.id, error: { code: -32800, message: 'the session ended' } });
    } finally {
      globalThis.fetch = original;
    }
  });

  test('读请求体的当中会话注销：不入队，回 404，什么都不转', async () => {
    const { upstream, registration, url } = setup();
    upstream.start();
    const status = postInTwoParts(url, () => registration.release());
    const settled = settledYet(status);
    await until('the relay to answer', settled);
    expect(await status).toBe(404);
    expect(upstream.seen).toEqual([]);
  });

  test('真实的时钟：一次转发、中继和上游都停之后，进程自己结束，不被计时拉住', async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'support', 'mcp-relay-exit.ts')], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const started = Date.now();
    // The forward limit is 60 s: a timer of it left behind keeps the process far past this.
    const killer = setTimeout(() => child.kill(), 4000);
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    clearTimeout(killer);
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(JSON.parse(out)).toMatchObject({ result: { echo: 'tools/call' } });
    expect(Date.now() - started).toBeLessThan(4000);
  }, 10_000);

  test('没登记的路径 404，什么都不转', async () => {
    const { upstream, url } = setup();
    upstream.start();
    const other = new URL(url);
    other.pathname = '/mcp-relay/unknown';
    expect((await call(other.toString())).status).toBe(404);
    expect(upstream.seen).toEqual([]);
  });

  test('Dispatcher 的进程环境带着 HTTP_PROXY 时，Server 不在仍然是扣着，不把代理的应答转回去', async () => {
    // Bun's fetch would go to the proxy even for loopback: whether the server is there is told by a TCP probe.
    // The variables only take effect in a process started with them (apps/dispatcher/AGENTS.md).
    const proxy = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response('proxy says no', { status: 502 }),
    });
    try {
      const child = Bun.spawn(
        [process.execPath, join(import.meta.dir, 'support', 'mcp-relay-proxy-env.ts'), String(freePort())],
        {
          env: {
            ...process.env,
            HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
            http_proxy: `http://127.0.0.1:${proxy.port}`,
            NO_PROXY: '',
            no_proxy: '',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect({ code, err }).toEqual({ code: 0, err: '' });
      expect(JSON.parse(out)).toEqual({
        status: 200,
        body: { jsonrpc: '2.0', id: 1, error: { code: -32001, message: UNREACHABLE_TEXT } },
      });
    } finally {
      await proxy.stop(true);
    }
  });
});
