// The hosted Web for the checks and the hosted stack: built from this checkout for one origin and one
// relay address (a hosted build bakes both in, and its CSP names the relay), then served the way
// app.vibench.dev's Caddy serves it, CSP header included. Only loopback http/ws, which the build
// allows for tests on this Mac (apps/web/build/web-build.ts). With a sandbox origin, the build's
// sandbox/ (the shell HTML artifacts run in) is served on a second port of localhost the way
// artifact.vibench.dev serves it: another origin of the same site, as in production.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { join, extname, resolve, sep } from 'node:path';
import { E2E_DIR } from '../run.ts';

/**
 * The apps/web to build. VIBENCH_E2E_WEB_DIR points at another copy, e.g. `git archive HEAD apps/web`
 * with this checkout's node_modules linked in, when the working tree's Web is someone's unfinished work.
 */
const WEB_DIR = process.env.VIBENCH_E2E_WEB_DIR ?? resolve(E2E_DIR, '..', 'web');

export interface HostedBuild {
  dir: string;
  build: string;
  origin: string;
  relayUrl: string;
  apiVersion: number;
  tunnelVersion: number;
  /** The header the static site sends, from build.json. */
  csp: string;
  /** The page sandbox's origin and the header its site sends (build.json), when built with one. */
  sandboxOrigin?: string;
  sandboxCsp?: string;
}

export interface BuildOptions {
  origin: string;
  relayUrl: string;
  build?: string;
  /** Another API version than this checkout's, for a hosted Web newer than its host (version-hook.ts). */
  apiVersion?: number;
  /** VIBENCH_SANDBOX_ORIGIN: where HTML artifacts run (serveSandbox), as the release passes https://artifact.vibench.dev. */
  sandboxOrigin?: string;
  /** VIBENCH_DIRECT_ORIGINS, set only by checks that need a different allowlist from the release. */
  directOrigins?: string;
  /** apps/web of another checkout. */
  webDir?: string;
}

/** `pnpm run build:hosted` with only what the release passes; with apiVersion, the same config through Vite's API. */
export function buildHostedWeb(
  dir: string,
  { origin, relayUrl, build = 'e2e', apiVersion, sandboxOrigin, directOrigins, webDir = WEB_DIR }: BuildOptions,
): HostedBuild {
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    VIBENCH_WEB_MODE: 'hosted',
    VIBENCH_BUILD_ID: build,
    VIBENCH_WEB_ORIGIN: origin,
    VIBENCH_RELAY_URL: relayUrl,
    ...(sandboxOrigin ? { VIBENCH_SANDBOX_ORIGIN: sandboxOrigin } : {}),
    ...(directOrigins ? { VIBENCH_DIRECT_ORIGINS: directOrigins } : {}),
    ...(apiVersion ? { VIBENCH_E2E_API_VERSION: String(apiVersion) } : {}),
  };
  const result = apiVersion
    ? spawnSync(process.execPath, [join(E2E_DIR, 'src', 'hosted', 'build-web.ts'), dir], { cwd: WEB_DIR, env, encoding: 'utf8' })
    : spawnSync('pnpm', ['run', 'build:hosted', '--outDir', dir, '--emptyOutDir'], { cwd: webDir, env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`the hosted Web did not build:\n${result.stdout}\n${result.stderr}`);
  const record = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8')) as {
    csp: string;
    apiVersion: number;
    tunnelVersion: number;
    sandboxOrigin?: string;
    sandboxCsp?: string;
  };
  if (apiVersion && record.apiVersion !== apiVersion) throw new Error(`build.json says API ${record.apiVersion}, not ${apiVersion}`);
  if (record.sandboxOrigin !== sandboxOrigin)
    throw new Error(`build.json says the page sandbox is ${record.sandboxOrigin}, not ${sandboxOrigin}`);
  return {
    dir,
    build,
    origin,
    relayUrl,
    apiVersion: record.apiVersion,
    tunnelVersion: record.tunnelVersion,
    csp: record.csp,
    ...(sandboxOrigin ? { sandboxOrigin, sandboxCsp: record.sandboxCsp } : {}),
  };
}

/** What the Web keeps in IndexedDB once paired (apps/web/src/lib/tunnel/store.ts), minus the counters. */
export interface Pairing {
  relayUrl: string;
  hostId: string;
  /** The host's Noise public key, canonical base64url. */
  pinnedKey: string;
  hostName: string;
  session?: { value: string; expiresAt: number };
}

/**
 * Writes the pairing the way the Web's store does (PairingStore.pair): the next generation, a fresh
 * login revision, and the notifications' public record beside it (this host, off). Runs in the page
 * (page.evaluate, or the stack's seed page), so it uses nothing from outside.
 */
export function writePairing(pairing: Pairing): Promise<number> {
  return new Promise((done, failed) => {
    const opened = indexedDB.open('vibench-hosted', 1);
    opened.onupgradeneeded = () => opened.result.createObjectStore('state');
    opened.onerror = () => failed(opened.error);
    opened.onsuccess = () => {
      const transaction = opened.result.transaction('state', 'readwrite');
      const store = transaction.objectStore('state');
      const current = store.get('generation');
      let generation = 0;
      current.onsuccess = () => {
        generation = (typeof current.result === 'number' ? current.result : 0) + 1;
        store.put(generation, 'generation');
        store.put(
          {
            schema: 1,
            relayUrl: pairing.relayUrl,
            relayOrigin: new URL(pairing.relayUrl).origin,
            hostId: pairing.hostId,
            pinnedKey: pairing.pinnedKey,
            hostName: pairing.hostName,
            generation,
            loginRevision: 0,
            session: pairing.session ?? null,
          },
          'pairing',
        );
        store.put(
          { schema: 1, mode: 'hosted', generation, activeHostId: pairing.hostId, notificationEnabled: false },
          'notice',
        );
      };
      transaction.oncomplete = () => {
        opened.result.close();
        done(generation);
      };
      transaction.onerror = () => failed(transaction.error);
    };
  });
}

/** What the page holds in its pairing slot right now (undefined when nothing is paired). */
export function readPairing(): Promise<Record<string, unknown> | undefined> {
  return new Promise((done, failed) => {
    const opened = indexedDB.open('vibench-hosted', 1);
    opened.onupgradeneeded = () => opened.result.createObjectStore('state');
    opened.onerror = () => failed(opened.error);
    opened.onsuccess = () => {
      const read = opened.result.transaction('state', 'readonly').objectStore('state').get('pairing');
      read.onsuccess = () => {
        opened.result.close();
        done(read.result ?? undefined);
      };
      read.onerror = () => failed(read.error);
    };
  });
}

/** Never the static site's: answered 404, as Caddy does (sandbox/ is the sandbox site's only). */
const NOT_THE_SITE = /^\/(api|dispatcher|agent|cli|__download|sandbox)(\/|$)/;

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

export interface HostedSite {
  url: string;
  port: number;
  /** Every path asked for, in order. */
  asked: string[];
  close(): Promise<void>;
}

/** The hosted Web's site, where releases come one after another. */
export interface ReleaseSite extends HostedSite {
  /** A release: serves this build, and keeps its page as the one of its versions (deploy/hosted/remote.py). */
  publish(build: HostedBuild): void;
  /** Takes the page of this build's versions off the site, as `pnpm hosted prune` or a person does. */
  withdraw(build: HostedBuild): void;
  /** As if `build` had been the only release. */
  reset(build: HostedBuild): void;
}

/** What of a build is not its page (apps/web/src/lib/shell-protocol.ts NOT_IN_SHELL). */
const NOT_THE_PAGE = new Set(['sw.js', 'build.json', 'release.json', 'install.sh', 'third-party-licenses.md']);

/** pages/<api>-<tunnel>.json, as deploy/hosted/remote.py writes it. */
function pageRecord({ dir, build, csp }: HostedBuild): string {
  const { files } = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8')) as { files: Record<string, string> };
  const page = Object.fromEntries(
    Object.entries(files).filter(([name]) => !NOT_THE_PAGE.has(name) && !name.startsWith('sandbox/')),
  );
  const digest = createHash('sha256').update(JSON.stringify(page)).digest('hex').slice(0, 12);
  return JSON.stringify({ schema: 1, build, cache: `vibench-shell-${build}-${digest}`, files: page, csp });
}

const recordPath = ({ apiVersion, tunnelVersion }: HostedBuild) => `/pages/${apiVersion}-${tunnelVersion}.json`;

/**
 * Serves a hosted build on localhost:<port> (a passkey's RP cannot be an IP address), and the pages of the
 * releases before it under /pages/ (deploy/hosted/pages.caddy). With `seed`, also
 * /__stack/pair: a page that writes that pairing into the browser and opens the app, for walking
 * through the stack by hand. Phase 4's pairing link replaces it; it exists only in this harness.
 */
export async function serveHostedWeb(build: HostedBuild, port: number, seed?: () => Pairing): Promise<ReleaseSite> {
  const asked: string[] = [];
  let current = build;
  /** Every build released, by its id, and the record of each pair of versions, by its path. */
  const releases = new Map<string, HostedBuild>();
  const records = new Map<string, string>();
  const publish = (next: HostedBuild) => {
    current = next;
    releases.set(next.build, next);
    records.set(recordPath(next), pageRecord(next));
  };
  publish(build);
  const server: Server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://site').pathname);
    asked.push(pathname);
    response.setHeader('Content-Security-Policy', current.csp);
    if (seed && pathname === '/__stack/pair') return page(response);
    if (seed && pathname === '/__stack/pair.js') return script(response, seed());
    const root = resolve(current.dir);
    const file = join(root, pathname);
    if (NOT_THE_SITE.test(pathname) || !file.startsWith(root + sep)) return notFound(response);
    if (pathname.startsWith('/pages/')) {
      const record = records.get(pathname);
      if (record !== undefined) {
        response.setHeader('Content-Type', 'application/json');
        response.setHeader('Cache-Control', 'no-cache');
        return response.end(record);
      }
      const [, , id = '', ...name] = pathname.split('/');
      const kept = releases.get(id);
      const page = kept && join(resolve(kept.dir), ...name);
      return page && isFile(page) ? send(response, page, true) : notFound(response);
    }
    if (pathname.startsWith('/assets/')) {
      const shared = [...releases.values()].map(({ dir }) => join(resolve(dir), pathname)).find(isFile);
      return shared ? send(response, shared, true) : notFound(response);
    }
    if (isFile(file)) return send(response, file, false);
    return send(response, join(root, 'index.html'), false);
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  return {
    url: `http://localhost:${port}`,
    port,
    asked,
    publish,
    withdraw: (withdrawn) => void records.delete(recordPath(withdrawn)),
    reset: (only) => {
      releases.clear();
      records.clear();
      publish(only);
    },
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/** What the sandbox site answers: the shell's two files, nothing else. */
const SHELL = new Set(['/frame.html', '/frame.js']);

/**
 * The page sandbox of a build made with a sandbox origin, on localhost:<port>, the way artifact.vibench.dev's
 * Caddy serves it (the deploy repo's ansible/roles/vibench-web/templates/site.caddy.j2): read only, the build's
 * sandbox/frame.html and frame.js, every response with its sandboxCsp and nosniff, everything else 404.
 */
export async function serveSandbox(build: HostedBuild, port: number): Promise<HostedSite> {
  if (!build.sandboxOrigin || !build.sandboxCsp) throw new Error('this hosted build has no page sandbox');
  const url = `http://localhost:${port}`;
  if (url !== build.sandboxOrigin) throw new Error(`the build's page sandbox is ${build.sandboxOrigin}, not ${url}`);
  const asked: string[] = [];
  const root = resolve(build.dir, 'sandbox');
  const server: Server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://site').pathname;
    asked.push(pathname);
    response.setHeader('Content-Security-Policy', build.sandboxCsp!);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-cache');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.statusCode = 405;
      return response.end();
    }
    if (!SHELL.has(pathname)) return notFound(response);
    response.setHeader('Content-Type', TYPES[extname(pathname)]!);
    response.end(readFileSync(join(root, pathname)));
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  return {
    url,
    port,
    asked,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

function page(response: ServerResponse) {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end('<!doctype html><meta charset="utf-8"><title>写入配对</title><p id="state">正在写入配对…</p><script src="/__stack/pair.js"></script>\n');
}

function script(response: ServerResponse, pairing: Pairing) {
  response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(
    `(${writePairing.toString()})(${JSON.stringify(pairing)})` +
      `.then(() => location.replace('/'), (error) => { document.getElementById('state').textContent = '写不进 IndexedDB：' + error; });\n`,
  );
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function send(response: ServerResponse, file: string, immutable: boolean) {
  response.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
  response.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
  response.end(readFileSync(file));
}

function notFound(response: ServerResponse) {
  response.statusCode = 404;
  response.end('not found');
}
