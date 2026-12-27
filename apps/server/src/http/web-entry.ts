import type { Operation } from '@vibench/perf';
import { getRequestListener } from '@hono/node-server';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { API_VERSION, API_VERSION_HEADER, TUNNEL_VERSION, TUNNEL_VERSION_HEADER } from '@vibench/connection/version';
import sirv from 'sirv';

/** One request from entry to the last byte or cancellation. The header stops before transmission. */
export class RequestTiming {
  readonly op: Operation;
  private first?: number;
  private awaitingBody?: number;
  private firstTrip = 0;
  private handled?: number;
  private bytes?: number;

  constructor(op: Operation) {
    this.op = op;
  }

  waitForBody() {
    this.awaitingBody = this.op.elapsed();
  }

  firstByte() {
    this.first ??= this.op.elapsed();
    if (this.awaitingBody !== undefined) this.firstTrip = this.first - this.awaitingBody;
  }

  received(bytes?: number) {
    this.bytes = bytes;
    if (this.first !== undefined) this.op.span('receive', this.first, this.op.elapsed() - this.first);
    this.first = undefined;
  }

  save<T>(call: () => T): T {
    const start = this.op.elapsed();
    try {
      return call();
    } finally {
      this.op.span('save', start, this.op.elapsed() - start);
    }
  }

  /** Fill gaps with handler time. Parallel work is counted once on the time line, with the
   * individual commands underneath it. Only durations of the outer spans go in the header. */
  handledHeader(): string {
    if (this.op.ended) return '';
    // The handler may have rejected the upload before it consumed all the bytes.
    if (this.first !== undefined) this.received();
    const elapsed = (this.handled = this.op.elapsed());
    const spans = this.op.spans;
    spans.sort((a, b) => a[1] - b[1]);
    const count = spans.length;
    let cursor = 0;
    for (let i = 0; i < count; ) {
      const [name, start, ms] = spans[i]!;
      if (cursor < start) this.op.span('handle', cursor, start - cursor);
      cursor = start + ms;
      let j = i + 1;
      while (j < count && spans[j]![1] < cursor) {
        const part = spans[j++]!;
        cursor = Math.max(cursor, part[1] + part[2]);
      }
      if (j > i + 1) {
        const parent = this.op.span(name, start, cursor - start);
        for (let k = i; k < j; k++) spans[k]![3] = parent;
      }
      i = j;
    }
    if (!count || elapsed > cursor) this.op.span('handle', cursor, elapsed - cursor);
    const totals = new Map<string, number>();
    for (const [name, , ms, parent] of spans) {
      // Server-Timing measures the whole wait for a device. The local trace also separates its round trip.
      const outer = name === 'road' ? 'device' : name;
      if (parent === -1) totals.set(outer, (totals.get(outer) ?? 0) + ms);
    }
    // The local trace includes the entire handler lifetime. On the page the credit round trip
    // before the first upload chunk belongs to the network, just like sending the request headers.
    if (this.firstTrip) totals.set('handle', Math.max(0, (totals.get('handle') ?? 0) - this.firstTrip));
    return [...totals].map(([name, ms]) => name + ';dur=' + ms.toFixed(2)).join(', ');
  }

  gzip(ms: number) {
    if (this.handled === undefined) return;
    this.op.span('gzip', this.handled, ms);
    this.handled += ms;
  }

  finish(cut: boolean, bytes?: number) {
    if (this.op.ended) return;
    if (this.handled === undefined) this.handledHeader();
    else this.op.span('send', this.handled, Math.max(0, this.op.elapsed() - this.handled));
    this.op.end({ cut, bytes: this.bytes ?? bytes });
  }
}

const YEAR_SECONDS = 31_536_000;

// Main, device and tunnel listeners all share the app. No request header grants this capability.
const webRequests = new WeakMap<Request, { origin: string; lan: boolean }>();

export function webRequestOrigin(request: Request): string | undefined {
  return webRequests.get(request)?.origin;
}

export function isLanWebAddress(request: Request): boolean {
  return webRequests.get(request)?.lan === true;
}

/** Only trusted listener configuration goes through URL normalisation. Match incoming authorities literally. */
export function webAddresses(port: number, portlessName?: string, webBind?: string) {
  const origins = new Map<string, string>();
  function add(address: string) {
    const url = new URL(address);
    origins.set(url.host, url.origin);
    if (!url.port) origins.set(url.host + (url.protocol === 'https:' ? ':443' : ':80'), url.origin);
    return url.origin;
  }
  const local = add('http://127.0.0.1:' + port);
  add('http://localhost:' + port);
  if (portlessName) add('https://' + portlessName + '.localhost');
  const lan = webBind ? add('http://' + webBind + ':' + port) : undefined;
  function match(host: string | undefined, target = '/'): string | undefined {
    if (!host || !/^[a-zA-Z0-9.:-]+$/.test(host)) return;
    const origin = origins.get(host.toLowerCase());
    if (!origin || target.startsWith('/')) return origin;
    const absolute = /^(https?):\/\/([a-zA-Z0-9.:-]+)(?:[/?]|$)/.exec(target);
    if (absolute && origin.startsWith(absolute[1] + '://') && origins.get(absolute[2]!.toLowerCase()) === origin)
      return origin;
  }
  return { local, lan, match, port };
}

type Addresses = ReturnType<typeof webAddresses>;

function singleHost(req: IncomingMessage): string | undefined {
  let host: string | undefined;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i]!.toLowerCase() !== 'host') continue;
    if (host !== undefined) return;
    host = req.rawHeaders[i + 1];
  }
  return host;
}

function forbidden(res: ServerResponse, api: boolean, head: boolean, port: number | undefined) {
  res.statusCode = 403;
  res.setHeader('Cache-Control', 'no-store');
  const message = '无法用这个地址访问 Vibench';
  if (api) {
    res.setHeader(API_VERSION_HEADER, String(API_VERSION));
    res.setHeader(TUNNEL_VERSION_HEADER, String(TUNNEL_VERSION));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(head ? undefined : JSON.stringify({ error: { code: 'web_host_forbidden', message } }));
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const where = port ? `http://localhost:${port} 或 http://127.0.0.1:${port}` : '安装时显示的地址';
  return res.end(
    head
      ? undefined
      : `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${message}</title>
<main style="max-width:36em;margin:12vh auto;padding:1rem;font:1rem/1.7 system-ui;overflow-wrap:anywhere">
<h1 style="font-size:1.5rem">${message}</h1>
<p>请在运行 Vibench 的 Mac 上打开 ${where}。如果安装时设置了 Portless，也可以使用安装时显示的地址。</p>
<p>要从局域网里的其他设备访问，在这台 Mac 上运行 <code>~/.vibench/bin/vibench config set server.web_bind &lt;这台 Mac 的 IP&gt;</code>，说明见文档的『远程访问』。</p></main></html>`,
  );
}

export interface WebEntryOptions {
  addresses: () => Addresses | undefined;
  /** The Web's compiled output (apps/web/dist). */
  dist: string;
  fetch: Parameters<typeof getRequestListener>[0];
  /** One line per finished request. */
  log: (line: string) => void;
}

/** Paths of the app that are not for a browser; without this the page fallback would answer them with the index. */
const INTERNAL = /^\/(dispatcher|agent|cli|healthz|mcp)(\/|$)/;

/**
 * The browser entrance of this Mac (live): the Web's files and /api/*, nothing else. The routes of the
 * dispatcher and the command line are not here, so they are 404 on this port without a deny list.
 */
export function createWebEntry(options: WebEntryOptions): RequestListener {
  const notFound = (res: ServerResponse) => {
    res.statusCode = 404;
    res.setHeader('Content-Length', '0');
    res.end();
  };
  const assets = sirv(options.dist, { etag: true, maxAge: YEAR_SECONDS, immutable: true });
  const pages = sirv(options.dist, {
    etag: true,
    single: true,
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
  });

  return (req, res) => {
    const startedAt = Date.now();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    // A response that sets its own (an artifact file: SAMEORIGIN) wins, writeHead() merges over this.
    res.setHeader('X-Frame-Options', 'DENY');
    const path = routePath(req);
    const addresses = options.addresses();
    const peer = addresses?.lan ? ' ' + (req.socket.remoteAddress ?? 'unknown') : '';
    if (path !== '/api/usage/pages')
      res.once('close', () =>
        options.log(`${req.method} ${pathOf(req)} ${res.statusCode} ${Date.now() - startedAt}ms${peer}`),
      );
    const api = path.startsWith('/api/');
    const origin = addresses?.match(singleHost(req), req.url);
    if (!origin) return forbidden(res, api, req.method === 'HEAD', addresses?.port);
    if (api) {
      return getRequestListener((request, bindings) => {
        webRequests.set(request, { origin, lan: origin === addresses?.lan });
        return options.fetch(request, bindings);
      })(req, res);
    }
    if (INTERNAL.test(path) || (req.method !== 'GET' && req.method !== 'HEAD')) return notFound(res);
    if (path.startsWith('/assets/')) return assets(req, res, () => notFound(res));
    return pages(req, res, () => notFound(res));
  };
}

/** The path only: a query string can carry a token, and the log should not. */
function pathOf(req: IncomingMessage): string {
  return (req.url ?? '/').split('?')[0]!;
}

/**
 * The path as the app will see it: the request URL is normalised the WHATWG way (dot segments, `%2e`) before the
 * router gets it, so `/api/../dispatcher/pair` must be judged as `/dispatcher/pair` (as in device-entry.ts).
 */
function routePath(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? '/', 'http://web-entry.invalid').pathname;
  } catch {
    return '';
  }
}
