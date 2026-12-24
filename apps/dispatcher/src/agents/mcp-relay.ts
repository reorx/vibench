// The MCP relay (KI-147, KI-148; kb/notes/2026-12-09-ki147-148-design.md, decisions in
// tmp/2026-12-07-runtime-layering/rl-ki-decide/decision.md). A session's MCP servers (v23) are handed to its Agent
// as addresses on this relay, one path per session, each forwarded only to the URL the server gave. While that
// URL cannot be reached, a call is held instead of failing: claude takes two connection failures in a row as its
// MCP server gone and drops its tools for good (claude-code-behavior N14), and a Router that sees a failure ends
// its turn. To the Agent a held call is just a slow one.
//
// The relay always gives the Agent an answer of its own, never a dropped connection or a 5xx: those count as
// connection failures. Its two answers are what claude itself says in the same case, word for word.
// Knows nothing of what the calls are (sessions on the device know no business names).
import { CommandError } from '../errors.ts';
import { connect } from 'node:net';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@vibench/protocol';
import type { Logger } from '../log.ts';

/** How long one outage of the server is held for, from the first time it could not be reached. */
export const MCP_HOLD_MS = 600_000;
/** A call sent to the server gets this long to be answered: claude's own default per call (N12), which the
 *  relay keeps now that claude's is raised. Counted from the send, not including the hold. */
export const MCP_FORWARD_MS = 60_000;
/** What the Agent is told its MCP calls may take: the hold and the forward, and room for the relay to answer first. */
export const MCP_AGENT_TIMEOUT_MS = MCP_HOLD_MS + MCP_FORWARD_MS + 30_000;
/** What is left of an Agent's own limit per call after the hold and the forward, so that the relay answers first. */
const CALL_LIMIT_ROOM_MS = 20_000;
/** How often a held call tries the server again. */
const RETRY_MS = 500;
/** The TCP probe before each send. */
const PROBE_MS = 3_000;
/** JSON-RPC: claude's own code for a request that timed out; the Agent sees only the message. */
const TIMEOUT_CODE = -32001;
const INTERNAL_ERROR = -32603;
const CANCELLED_CODE = -32800;

/** A sent call not answered in MCP_FORWARD_MS: claude's words for its own time limit (N12). */
export const TIMED_OUT_TEXT = 'The operation timed out.';
/** The server away for MCP_HOLD_MS: claude's words when the connection is refused (spec question 11). */
export const UNREACHABLE_TEXT = 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?';

const PATH_PREFIX = '/mcp-relay/';
/** Not passed on: fetch sets its own, and has already decoded the body it hands back. */
const REQUEST_HEADERS_DROPPED = new Set([
  'host',
  'connection',
  'keep-alive',
  'content-length',
  'transfer-encoding',
  'accept-encoding',
]);
const RESPONSE_HEADERS_DROPPED = new Set([
  'connection',
  'keep-alive',
  'content-length',
  'content-encoding',
  'transfer-encoding',
]);

export interface RelayClock {
  now(): number;
  /** Resolves after ms, or as soon as signal aborts; an aborted sleep leaves no timer behind. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

const realClock: RelayClock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const wake = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      signal?.addEventListener('abort', wake);
    }),
};

interface RelayState {
  port: number;
  key: string;
  /** Hashes of the complete URLs assigned at creation. A different port invalidates them all. */
  addresses: string[];
}
export interface McpRelayOptions {
  stateDir?: string;
  log: Logger;
  clock?: RelayClock;
  /** Tests only. */
  holdMs?: number;
  retryMs?: number;
}

interface Route {
  target: string;
  queue: Queue;
  authorization?: string;
  listed?: () => void;
}

async function toolNames(route: Route, signal: AbortSignal): Promise<string[]> {
  const headers = new Headers({ 'content-type': 'application/json', accept: 'application/json, text/event-stream' });
  if (route.authorization) headers.set('authorization', route.authorization);
  const response = await fetch(route.target, {
    method: 'POST',
    headers,
    signal,
    redirect: 'error',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  if (!response.ok) throw Error('MCP unavailable');
  return namesFrom(await response.json());
}

function namesFrom(body: unknown): string[] {
  const tools = (body as { result?: { tools?: unknown } })?.result?.tools;
  if (!Array.isArray(tools) || !tools.length || tools.some((tool) => typeof tool?.name !== 'string' || !tool.name))
    throw Error('Invalid tool list');
  return tools.map((tool) => tool.name);
}

export interface RelayRegistration {
  /** Opt in before starting an agent that cannot carry headers in its config. */
  prepare(env: Record<string, string>, signal?: AbortSignal): Promise<{ names: string[][]; listed: Promise<void> }>;
  /** The session's servers with the relay's addresses. */
  servers: McpServer[];
  /** The session is over: its held calls are dropped, its paths answer 404. Can be called more than once. */
  release(): void;
}

type JsonRpcId = string | number;

interface Call {
  target: string;
  method: string;
  headers: Headers;
  body?: ArrayBuffer;
  /** The JSON-RPC ids of the body; none for a notification or a body that does not parse. */
  ids: JsonRpcId[];
  batch: boolean;
  /** Handed to the server: from then on it is not dropped or held again. */
  sent: boolean;
  done: boolean;
  /** When it got here, on the relay's clock. */
  arrivedAt: number;
  answer: (response: Response) => void;
  /** The Agent's request: aborted when the client went away. */
  signal: AbortSignal;
  /** Aborted when the call is answered: wakes a wait for the next try at once. */
  answered: AbortController;
}

/** One session's calls, forwarded one at a time in the order they came. */
interface Queue {
  calls: Call[];
  running: boolean;
  released: boolean;
  /** An Agent with a limit of its own per call: one not handed to the server this long after it came is given up. */
  callHoldMs?: number;
  /** Why it was released: what a call of it still waiting is answered. */
  endedAs?: string;
}

/** One server address as the relay probes it, shared by every session that uses it. */
interface Upstream {
  host: string;
  port: number;
  /** When it was first found unreachable in the outage going on; cleared by any answer from it. */
  downSince?: number;
  expiredLogged?: boolean;
}

export class McpRelay {
  private readonly clock: RelayClock;
  private readonly holdMs: number;
  private readonly retryMs: number;
  private readonly routes = new Map<string, Route>();
  private readonly upstreams = new Map<string, Upstream>();
  private server?: ReturnType<typeof Bun.serve>;
  private state?: RelayState;

  constructor(private readonly options: McpRelayOptions) {
    this.clock = options.clock ?? realClock;
    this.holdMs = options.holdMs ?? MCP_HOLD_MS;
    this.retryMs = options.retryMs ?? RETRY_MS;
  }

  /**
   * callLimitMs: the Agent gives up a call after this long and cannot be told otherwise (AgentDriver). Were it to
   * do so first, it would not know whether the tool had run.
   */
  register(
    servers: readonly McpServer[],
    callLimitMs?: number,
    stable?: { sessionId: string; resume: boolean },
  ): RelayRegistration {
    const base = this.listen();
    const queue: Queue = {
      calls: [],
      running: false,
      released: false,
      ...(callLimitMs !== undefined && { callHoldMs: callLimitMs - MCP_FORWARD_MS - CALL_LIMIT_ROOM_MS }),
    };
    const paths = servers.map((server) => {
      const key = stable
        ? createHmac('sha256', this.state!.key)
            .update(JSON.stringify([stable.sessionId, server.name]))
            .digest('hex')
        : randomUUID();
      return PATH_PREFIX + key;
    });
    if (stable) {
      const state = this.state!;
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(paths.map((p) => base + p).sort()))
        .digest('hex');
      if (!state.addresses.includes(fingerprint)) {
        if (stable.resume) throw new CommandError('mcp_not_connected', 'The original MCP relay address is unavailable');
        this.save({ ...state, addresses: [...state.addresses, fingerprint] });
      }
    }
    paths.forEach((path, i) => this.routes.set(path, { target: servers[i]!.url, queue }));
    return {
      servers: servers.map((server, at) => ({ ...server, url: `${base}${paths[at]}` })),
      prepare: async (env, signal) => {
        const limit = AbortSignal.timeout(10000);
        const deadline = signal ? AbortSignal.any([signal, limit]) : limit;
        const seen = servers.map(() => Promise.withResolvers<void>());
        const names = await Promise.all(
          servers.map(async (server, i) => {
            const route = this.routes.get(paths[i]!)!;
            if (server.bearerTokenEnv) route.authorization = 'Bearer ' + env[server.bearerTokenEnv];
            route.listed = seen[i]!.resolve;
            return toolNames(route, deadline);
          }),
        ).catch(() => {
          throw new CommandError('mcp_not_connected', 'Unable to list MCP tools');
        });
        return { names, listed: Promise.all(seen.map((s) => s.promise)).then(() => {}) };
      },
      release: () => {
        endQueue(queue, 'the session ended');
        for (const path of paths) if (this.routes.get(path)?.queue === queue) this.routes.delete(path);
      },
    };
  }

  /** The dispatcher is going away: every held call is dropped. */
  async stop(): Promise<void> {
    for (const { queue } of this.routes.values()) endQueue(queue, 'the dispatcher stopped');
    this.routes.clear();
    await this.server?.stop(true);
    this.server = undefined;
  }

  private save(state: RelayState) {
    if (this.options.stateDir) {
      const file = join(this.options.stateDir, 'mcp-relay.json');
      const temp = file + '.' + randomUUID();
      writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
    }
    this.state = state;
  }

  /** Reserve the saved port before accepting a registration. Never redirect a resumed
   * agent to the process now listening at its old address. */
  private listen(): string {
    if (!this.server) {
      const file = this.options.stateDir && join(this.options.stateDir, 'mcp-relay.json');
      const saved: RelayState | undefined =
        file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : this.state;
      if (saved) {
        try {
          this.server = this.bind(saved.port);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
        }
      }
      this.server ??= this.bind(0);
      if (saved && saved.port === this.server.port) this.state = saved;
      else this.save({ port: this.server.port!, key: randomBytes(32).toString('hex'), addresses: [] });
    }
    return `http://127.0.0.1:${this.server.port}`;
  }

  private bind(port: number) {
    return Bun.serve({
      port,
      hostname: '127.0.0.1',
      // The default (10 s) would close a held connection.
      idleTimeout: 0,
      fetch: (request) => this.handle(request),
    });
  }

  private async handle(request: Request): Promise<Response> {
    const route = this.routes.get(new URL(request.url).pathname);
    if (!route) return new Response(null, { status: 404 });
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
    const rpc = parseRpc(body);
    const { queue } = route;
    // Either may have happened while the body was read; the abort listener below would not hear of the latter.
    if (queue.released) return new Response(null, { status: 404 });
    if (request.signal.aborted) return rpcError(rpc, CANCELLED_CODE, 'the client went away');
    // An interrupt (N16): claude does not close the call, it sends this. A call still held never reaches the server.
    if (rpc.method === 'notifications/cancelled' && rpc.cancels !== undefined) {
      const held = queue.calls.find((call) => !call.sent && !call.done && call.ids.includes(rpc.cancels!));
      if (held) {
        finish(held, rpcError(held, CANCELLED_CODE, 'cancelled'));
        return new Response(null, { status: 202 });
      }
    }
    const { promise, resolve } = Promise.withResolvers<Response>();
    const call: Call = {
      target: route.target,
      method: request.method,
      headers: forwardedHeaders(request.headers),
      body,
      ids: rpc.ids,
      batch: rpc.batch,
      sent: false,
      done: false,
      arrivedAt: this.clock.now(),
      answer: resolve,
      signal: request.signal,
      answered: new AbortController(),
    };
    if (route.authorization) call.headers.set('authorization', route.authorization);
    if (route.listed && rpc.method === 'tools/list') {
      const listed = route.listed;
      call.answer = (response) => {
        if (response.ok)
          void response
            .clone()
            .json()
            .then(namesFrom)
            .then(() => listed())
            .catch(() => {});
        resolve(response);
      };
    }
    request.signal.addEventListener('abort', () => {
      if (!call.sent) finish(call, rpcError(call, CANCELLED_CODE, 'the client went away'));
    });
    queue.calls.push(call);
    void this.pump(queue);
    return promise;
  }

  private async pump(queue: Queue): Promise<void> {
    if (queue.running) return;
    queue.running = true;
    try {
      while (queue.calls.length > 0) {
        const call = queue.calls[0]!;
        if (!settled(call, queue)) await this.deliver(call, queue);
        queue.calls.shift();
      }
    } finally {
      queue.running = false;
    }
  }

  /** Probe, send; while the server cannot be reached and the outage is under the hold, wait and do it again. */
  private async deliver(call: Call, queue: Queue): Promise<void> {
    const upstream = this.upstream(call.target);
    while (!settled(call, queue)) {
      if (queue.callHoldMs !== undefined && this.clock.now() - call.arrivedAt >= queue.callHoldMs) {
        finish(call, rpcError(call, TIMEOUT_CODE, UNREACHABLE_TEXT));
        return;
      }
      if (await probe(upstream.host, upstream.port)) {
        if (settled(call, queue)) return;
        if (await this.send(call, upstream)) return;
      }
      // A refused send comes back here: its session or client may have gone while it was out.
      if (settled(call, queue)) return;
      const now = this.clock.now();
      if (upstream.downSince === undefined) {
        upstream.downSince = now;
        this.options.log.warn('MCP relay: the server cannot be reached; holding the calls to it', {
          host: upstream.host,
          port: upstream.port,
        });
      }
      if (now - upstream.downSince >= this.holdMs) {
        if (!upstream.expiredLogged) {
          upstream.expiredLogged = true;
          this.options.log.warn(
            'MCP relay: the server has been unreachable too long; calls to it fail until it is back',
            {
              host: upstream.host,
              port: upstream.port,
              heldMs: now - upstream.downSince,
            },
          );
        }
        finish(call, rpcError(call, TIMEOUT_CODE, UNREACHABLE_TEXT));
        return;
      }
      await this.clock.sleep(this.retryMs, call.answered.signal);
    }
  }

  /**
   * false: the request never got to the server (the connection was refused), or the server turned it away unread while
   * it is being updated, so it can be tried again.
   */
  private async send(call: Call, upstream: Upstream): Promise<boolean> {
    call.sent = true;
    const controller = new AbortController();
    const exchange = fetch(call.target, {
      method: call.method,
      headers: call.headers,
      body: call.body,
      redirect: 'manual',
      signal: controller.signal,
    }).then(async (response) => ({ response, content: await response.arrayBuffer() }));
    // Called off once the race is decided: a forward that was answered leaves no timer of a minute behind.
    const limit = new AbortController();
    const outcome = await Promise.race([
      exchange,
      this.clock.sleep(MCP_FORWARD_MS, limit.signal).then(() => 'timeout' as const),
    ])
      .catch((error: unknown) => ({ error }))
      .finally(() => limit.abort());
    if (outcome === 'timeout') {
      controller.abort();
      exchange.catch(() => {});
      finish(call, rpcError(call, TIMEOUT_CODE, TIMED_OUT_TEXT));
      return true;
    }
    if ('error' in outcome) {
      if (refused(outcome.error)) {
        call.sent = false;
        return false;
      }
      finish(call, rpcError(call, INTERNAL_ERROR, messageOf(outcome.error)));
      return true;
    }
    // Not an answer: the outage goes on, and its ten minutes with it.
    if (updating(outcome)) {
      call.sent = false;
      return false;
    }
    if (upstream.downSince !== undefined)
      this.options.log.info('MCP relay: the server is back', {
        host: upstream.host,
        port: upstream.port,
        awayMs: this.clock.now() - upstream.downSince,
      });
    upstream.downSince = undefined;
    upstream.expiredLogged = false;
    const { response, content } = outcome;
    const headers = new Headers();
    response.headers.forEach((value, name) => {
      if (!RESPONSE_HEADERS_DROPPED.has(name.toLowerCase())) headers.append(name, value);
    });
    finish(
      call,
      new Response(response.status === 204 || response.status === 202 ? null : content, {
        status: response.status,
        headers,
      }),
    );
    return true;
  }

  private upstream(target: string): Upstream {
    const url = new URL(target);
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    const key = `${url.hostname}:${port}`;
    let upstream = this.upstreams.get(key);
    if (!upstream) {
      upstream = { host: url.hostname.replace(/^\[(.*)\]$/, '$1'), port };
      this.upstreams.set(key, upstream);
    }
    return upstream;
  }
}

/** The server is up but takes nothing yet (the Server's http/held-gate.ts). Any other 503 is an answer. */
function updating({ response, content }: { response: Response; content: ArrayBuffer }): boolean {
  if (response.status !== 503) return false;
  try {
    return JSON.parse(new TextDecoder().decode(content))?.error?.code === 'updating';
  } catch {
    return false;
  }
}

function finish(call: Call, response: Response): void {
  if (call.done) return;
  call.done = true;
  call.answered.abort();
  call.answer(response);
}

/** The session is over: every call of it not handed to the server is answered now. */
function endQueue(queue: Queue, why: string): void {
  queue.released = true;
  queue.endedAs = why;
  for (const call of queue.calls) if (!call.sent) finish(call, rpcError(call, CANCELLED_CODE, why));
}

/** Nothing more to do for the call: answered, or (when not out to the server) its session or client is gone. */
function settled(call: Call, queue: Queue): boolean {
  if (!call.done && !call.sent && queue.released) finish(call, rpcError(call, CANCELLED_CODE, queue.endedAs!));
  if (!call.done && !call.sent && call.signal.aborted)
    finish(call, rpcError(call, CANCELLED_CODE, 'the client went away'));
  return call.done;
}

/** HTTP 200 with a JSON-RPC error for each id; 202 for a notification, which has nobody to tell. */
function rpcError(call: Pick<Call, 'ids' | 'batch'>, code: number, message: string): Response {
  if (call.ids.length === 0) return new Response(null, { status: 202 });
  const errors = call.ids.map((id) => ({ jsonrpc: '2.0', id, error: { code, message } }));
  return Response.json(call.batch ? errors : errors[0]);
}

/** The ids and method of a JSON-RPC body; a body that does not parse counts as one without ids. */
function parseRpc(body: ArrayBuffer | undefined): {
  ids: JsonRpcId[];
  batch: boolean;
  method?: string;
  cancels?: JsonRpcId;
} {
  if (!body || body.byteLength === 0) return { ids: [], batch: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { ids: [], batch: false };
  }
  const messages = (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object',
  );
  const ids = messages.flatMap((entry) =>
    typeof entry.id === 'string' || typeof entry.id === 'number' ? [entry.id] : [],
  );
  const first = messages[0];
  const method = !Array.isArray(parsed) && typeof first?.method === 'string' ? first.method : undefined;
  const params = first?.params as Record<string, unknown> | undefined;
  const cancels =
    typeof params?.requestId === 'string' || typeof params?.requestId === 'number' ? params.requestId : undefined;
  return { ids, batch: Array.isArray(parsed), method, cancels };
}

function forwardedHeaders(incoming: Headers): Headers {
  const headers = new Headers();
  incoming.forEach((value, name) => {
    if (!REQUEST_HEADERS_DROPPED.has(name.toLowerCase())) headers.append(name, value);
  });
  return headers;
}

/**
 * Whether the server's port takes a connection, without sending anything. Not fetch's error: with HTTP_PROXY in the
 * dispatcher's environment Bun's fetch (and node:http) go through the proxy even for loopback, and an unreachable
 * server comes back as the proxy's 502 (rl-ki-decide). The probe also tells a host that does not answer at all.
 */
function probe(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (up: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(up);
    };
    const timer = setTimeout(() => done(false), PROBE_MS);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** The server died between the probe and the send: the request did not get there either. */
function refused(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return code === 'ConnectionRefused' || code === 'ECONNREFUSED';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
