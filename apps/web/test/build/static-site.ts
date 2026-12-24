import { readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { shellManifest } from '../../build/web-build.ts';

// A static site for a built dist-hosted/, answering as app.vibench.dev's Caddy is to
// (kb/plans/2026-10-29-hosted-pwa-relay/relay-service.md「双机部署方案」): what is never the static site's is 404,
// a missing asset is 404, a file is itself, any other path is index.html. Every answer carries the CSP.
// Beside the build it serves, the pages of the releases before (deploy/hosted/pages.caddy). A check can make it serve another build (a release), go out of reach, or be slow or fail with some paths.

/** Paths the static site never answers with a page: no API, no download fallback. */
export const NOT_THE_SITE = /^\/(api|dispatcher|agent|cli|__download)(\/|$)/;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
};

/** What goes wrong with a path: answered `delay` ms late, never answered, not found, or its connection dropped unanswered. */
type Fault = { delay: number } | 'hang' | 'missing' | 'drop';

export interface StaticSite {
  url: string;
  /** Every path asked for, in order, answered or not. */
  asked: string[];
  /** The build it serves. */
  root: string;
  /** A release: serves this build, and keeps its page as the one of its versions (deploy/hosted/remote.py). */
  publish(root: string): void;
  /** Out of reach: every request's connection is dropped unanswered. */
  down: boolean;
  /** What goes wrong with a path, if anything. */
  fault: (pathname: string) => Fault | undefined;
  close(): Promise<void>;
}

export async function serveStatic(root: string, csp: string): Promise<StaticSite> {
  const pages = new KeptPages();
  const server: Server = createServer((request, response) => answer(site, pages, csp, request, response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  // localhost, not 127.0.0.1: an IP address cannot be a passkey's relying party.
  const site: StaticSite = {
    url: `http://localhost:${port}`,
    asked: [],
    root,
    publish: (next) => {
      site.root = next;
      pages.add(next);
    },
    down: false,
    fault: () => undefined,
    close: () => {
      // The requests left hanging would keep it open.
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
  return site;
}

/** pages/: `<api>-<tunnel>.json` names the last build of those versions, `<build>/` has its files; the builds' assets are shared. */
class KeptPages {
  private readonly builds = new Map<string, string>();
  private readonly records = new Map<string, object>();

  add(dir: string) {
    const { build, apiVersion, tunnelVersion, csp } = JSON.parse(readFileSync(path.join(dir, 'build.json'), 'utf8'));
    this.builds.set(build, dir);
    this.records.set(`${apiVersion}-${tunnelVersion}`, { schema: 1, build, ...shellManifest(dir, build), csp });
  }

  record(pathname: string): object | undefined {
    return this.records.get(/^\/pages\/([\d-]+)\.json$/.exec(pathname)?.[1] ?? '');
  }

  file(pathname: string): string | undefined {
    const [, build, name] = /^\/pages\/([^/]+)\/(.+)$/.exec(pathname) ?? [];
    const dir = this.builds.get(build ?? '');
    return dir && path.join(dir, name!);
  }

  asset(pathname: string): string | undefined {
    return [...this.builds.values()].map((dir) => path.join(dir, pathname)).find(isFile);
  }
}

function answer(
  site: StaticSite,
  pages: KeptPages,
  csp: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://site').pathname);
  site.asked.push(pathname);
  if (site.down) return request.socket.destroy();
  const fault = site.fault(pathname);
  if (fault === 'hang') return;
  if (fault === 'drop') return request.socket.destroy();
  response.setHeader('Content-Security-Policy', csp);
  if (fault === 'missing') return notFound(response);
  const root = site.root;
  const serve = () => {
    const file = path.join(root, pathname);
    const inside = file.startsWith(root + path.sep);
    if (NOT_THE_SITE.test(pathname) || !inside) return notFound(response);
    if (pathname.startsWith('/pages/')) {
      const record = pages.record(pathname);
      if (record) {
        response.setHeader('Content-Type', TYPES['.json']!);
        response.setHeader('Cache-Control', 'no-cache');
        return response.end(JSON.stringify(record));
      }
      const kept = pages.file(pathname);
      return kept && isFile(kept) ? send(response, kept, true) : notFound(response);
    }
    if (isFile(file)) return send(response, file, pathname.startsWith('/assets/'));
    if (pathname.startsWith('/assets/')) {
      const kept = pages.asset(pathname);
      return kept ? send(response, kept, true) : notFound(response);
    }
    return send(response, path.join(root, 'index.html'), false);
  };
  // The browser may have given up on it meanwhile.
  if (fault) setTimeout(() => request.socket.destroyed || serve(), fault.delay);
  else serve();
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function send(response: ServerResponse, file: string, immutable: boolean) {
  response.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  response.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
  response.end(readFileSync(file));
}

function notFound(response: ServerResponse) {
  response.statusCode = 404;
  response.end('not found');
}
