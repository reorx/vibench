import type { RequestTiming } from '../http/web-entry.ts';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { TunnelBudget } from './budget.ts';
import type { TunnelRequest } from '@vibench/connection/tunnel';
import { API_VERSION_HEADER, TUNNEL_VERSION_HEADER } from '@vibench/connection/version';
import type { Authenticated } from '../auth/service.ts';

/** What one request through the tunnel took, filled in on its way; http-tunnel.ts writes its line. */
export interface TunnelTiming {
  operation?: RequestTiming;
  /** The method and the route's pattern, without IDs. Not set for a request that no route was looked up for. */
  route?: string;
  /** Until the API had its response. */
  handleMs?: number;
  /** Reading that response's JSON and compressing it. */
  gzipMs?: number;
}

/** What the HTTP layer may ask of the device channel a request arrived on. */
export interface TunnelContext {
  /** Of the one request this context is for. */
  readonly timing?: TunnelTiming;
  readonly connectionId: string;
  /** The login this channel is bound to, after its first passkey-authenticated request. */
  readonly loginHash: string | undefined;
  readonly budget?: TunnelBudget;
  /** Whether a passkey login/registration may still bind this channel; checked before verifying. */
  canLogin(): boolean;
  /** Binds the channel to the login and promotes it at the relay; throws (and closes) on any conflict. */
  authenticate(login: Authenticated): void;
  /** Ends the channel once the logout response has been delivered. */
  logout(): void;
}

interface ChannelHooks {
  /** Room in the host's authenticated pool. */
  hasRoom(): boolean;
  /** Called once, when the channel is bound to its login. */
  bound(login: Authenticated): void;
  /**
   * Its login ended on this channel: it leaves the revocation registry, so revoking the login does
   * not cut the logout response it still has to deliver.
   */
  loggedOut?(): void;
  close(): void;
}

/**
 * The login state of one device channel. A channel is bound to at most one passkey login for its
 * whole life: a different login, a password login or any login after logout closes it.
 */
export class ChannelAuth implements TunnelContext {
  readonly connectionId: string;
  readonly budget?: TunnelBudget;
  loginHash: string | undefined;
  loggedOutAt: number | undefined;
  closed = false;
  private hooks: ChannelHooks;
  constructor(connectionId: string, hooks: ChannelHooks, budget?: TunnelBudget) {
    this.connectionId = connectionId;
    this.hooks = hooks;
    this.budget = budget;
  }
  get authenticated(): boolean {
    return this.loginHash !== undefined;
  }
  canLogin(): boolean {
    return !this.closed && this.loggedOutAt === undefined && this.loginHash === undefined && this.hooks.hasRoom();
  }
  authenticate(login: Authenticated): void {
    if (
      this.closed ||
      this.loggedOutAt !== undefined ||
      !login.passkeyId ||
      (this.loginHash !== undefined && this.loginHash !== login.loginHash)
    ) {
      this.hooks.close();
      throw Error('tunnel_authentication');
    }
    if (this.loginHash !== undefined) return;
    if (!this.hooks.hasRoom()) {
      this.hooks.close();
      throw Error('capacity');
    }
    this.loginHash = login.loginHash;
    this.hooks.bound(login);
  }
  logout(): void {
    if (this.loggedOutAt !== undefined) return;
    this.loggedOutAt = Date.now();
    this.hooks.loggedOut?.();
  }
}

const contexts = new WeakMap<Request, TunnelContext>();

/** No HTTP header can enter this map. Only the in-process dispatch capability creates entries. */
export function tunnelContextOf(request: Request): TunnelContext | undefined {
  return contexts.get(request);
}

const notAllowed = () => new Error('route_not_allowed');
/** RFC 3986 unreserved characters: percent-encoding one only makes a second spelling of the same route. */
const UNRESERVED = /^[A-Za-z0-9._~-]$/;

/**
 * The route a raw path names (its decoded pathname), or undefined when a device may not ask for it.
 * Checked before any URL parsing, so nothing a parser would normalise reaches a route: printable ASCII
 * only, a single canonical `/api/` path without empty or dot segments (encoded or not), no encoded
 * separators, controls or percent signs, and never the password login. Percent-encoding in the path
 * must be canonical (security review #14): an encoded unreserved character would let `/api/%73tream`
 * reach the push channel uncounted, and bytes that are not UTF-8 name no route.
 */
export function tunnelRoute(path: string): string | undefined {
  if (!/^[\x21-\x7e]+$/.test(path) || path.includes('#') || path.includes('\\')) return undefined;
  const query = path.indexOf('?');
  const pathname = query < 0 ? path : path.slice(0, query);
  if (!pathname.startsWith('/api/') || pathname.includes('//')) return undefined;
  if (/%(?![0-9a-f]{2})/i.test(path) || /%(?:2f|5c|25|[01][0-9a-f]|7f)/i.test(pathname)) return undefined;
  for (const [, hex] of pathname.matchAll(/%([0-9a-f]{2})/gi))
    if (UNRESERVED.test(String.fromCharCode(parseInt(hex!, 16)))) return undefined;
  const route = decodeUtf8(pathname);
  if (route === undefined || route.split('/').some((part) => part === '.' || part === '..')) return undefined;
  if (route.replace(/\/$/, '') === '/api/auth/login') return undefined;
  return route;
}

/** `tunnelRoute`, refusing with `route_not_allowed`. */
export function validateTunnelPath(path: string): string {
  const route = tunnelRoute(path);
  if (route === undefined) throw notAllowed();
  return route;
}

/** Percent-decoded text; undefined when the bytes are not UTF-8 (decodeURIComponent's URIError). */
function decodeUtf8(encoded: string): string | undefined {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

const compress = promisify(gzip);

// Only finite JSON reads. Anchor each route and constrain IDs so a new sibling
// (including a file or credentials endpoint) doesn't silently opt in.
const gzipRoutes = [
  /^\/api\/coordinators(?:\/crd_[^/]+(?:\/(?:thread(?:\/\d+)?|blocks\/\d+|tasks\/\d+|workers\/[^/]+\/items))?)?$/,
  /^\/api\/sessions\/(?:as|ses)_[^/]+(?:\/(?:reports|items(?:\/[^/]+)?|requests\/[^/]+))?$/,
  /^\/api\/issues\/iss_[^/]+(?:\/(?:activities|submissions|items(?:\/[^/]+\/versions\/\d+)?|preview|(?:merge|rebase)\/preview))?$/,
  /^\/api\/devices\/dsp_[^/]+\/folders(?:\/places)?$/,
  /^\/api\/projects(?:\/prj_[^/]+(?:\/(?:categories|details|devices|issues(?:\/refs)?))?)?$/,
  /^\/api\/deck\/(?:projects|project-list|issues(?:\/[^/]+)?|coordinators|attention|issue-events|stats|preference)$/,
];

async function readJsonBody(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const cancel = () => void reader.cancel(signal.reason).catch(() => {});
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) return Buffer.concat(chunks);
      chunks.push(part.value);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

const requestHeaders = new Set(['content-type', 'accept', 'range', 'if-range']);
const responseHeaders = new Set([
  'server-timing',
  'content-type',
  'content-length',
  'content-disposition',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'cache-control',
  'retry-after',
  API_VERSION_HEADER.toLowerCase(),
  TUNNEL_VERSION_HEADER.toLowerCase(),
]);
const cookies = new Set(['vibench_session', 'vibench_preauth_login', 'vibench_preauth_register']);

export type DispatchTunnel = (
  frame: TunnelRequest,
  body: ReadableStream<Uint8Array> | undefined,
  signal: AbortSignal,
  context: TunnelContext,
) => Promise<Response>;

/**
 * The only way into the API from a device channel. `origin` is the configured hosted Web origin;
 * headers from the device never decide where a request came from.
 */
export function createTunnelDispatch(
  fetch: (request: Request) => Response | Promise<Response>,
  origin: string,
): DispatchTunnel {
  const base = new URL(origin);
  return async (frame, body, signal, context) => {
    const route = validateTunnelPath(frame.path);
    const gzipAccepted = frame.headers.some(
      ([name, value]) => name.toLowerCase() === 'accept-encoding' && value.trim().toLowerCase() === 'gzip',
    );
    const headers = new Headers();
    const accepted: string[] = [];
    for (const [name, value] of frame.headers) {
      const lower = name.toLowerCase();
      if (lower === 'content-encoding') throw notAllowed();
      if (requestHeaders.has(lower)) headers.append(lower, value);
      if (lower === 'cookie') {
        for (const pair of value.split(';').map((part) => part.trim()))
          if (cookies.has(pair.split('=')[0]!)) accepted.push(pair);
      }
    }
    if (accepted.length) headers.set('cookie', accepted.join('; '));
    headers.set('origin', base.origin);
    headers.set(API_VERSION_HEADER, String(frame.apiVersion));
    headers.set(TUNNEL_VERSION_HEADER, String(frame.tunnelVersion));
    const url = new URL(frame.path, base);
    if (url.origin !== base.origin || url.pathname + url.search !== frame.path) throw notAllowed();
    const request = new Request(url, {
      method: frame.method,
      headers,
      signal,
      ...(body ? { body, duplex: 'half' } : {}),
    });
    contexts.set(request, context);
    const at = performance.now();
    const response = await fetch(request);
    const { timing } = context;
    if (timing) timing.handleMs = performance.now() - at;
    if (
      (response.status >= 300 && response.status < 400 && response.status !== 304) ||
      response.headers.has('content-encoding')
    ) {
      await response.body?.cancel();
      throw notAllowed();
    }
    const filtered = new Headers();
    for (const [name, value] of response.headers)
      if (responseHeaders.has(name.toLowerCase())) filtered.append(name, value);
    for (const cookie of response.headers.getSetCookie()) filtered.append('set-cookie', cookie);
    const init = { status: response.status, headers: filtered };
    if (
      !gzipAccepted ||
      frame.method !== 'GET' ||
      response.status !== 200 ||
      !response.body ||
      filtered.has('content-disposition') ||
      filtered.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json' ||
      !gzipRoutes.some((pattern) => pattern.test(route))
    )
      return new Response(response.body, init);

    // Hono JSON responses are already materialized and often have no length.
    const compressing = performance.now();
    const bytes = await readJsonBody(response.body, signal);
    signal.throwIfAborted();
    if (bytes.length < 1024) return new Response(bytes, init);
    const encoded = await compress(bytes);
    const gzipMs = performance.now() - compressing;
    if (timing) {
      timing.gzipMs = gzipMs;
      timing.operation?.gzip(gzipMs);
    }
    if (filtered.has('server-timing')) filtered.append('server-timing', 'gzip;dur=' + gzipMs.toFixed(2));
    signal.throwIfAborted();
    filtered.delete('content-length');
    filtered.set('content-encoding', 'gzip');
    return new Response(encoded, init);
  };
}
