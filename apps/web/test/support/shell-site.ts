import { createHash } from 'node:crypto';
import type { VersionPair } from '../../src/lib/connection/versions.ts';
import { pageRecordPath, type PageRecord, SHELL_KEPT, SHELL_TURN } from '../../src/lib/shell-protocol.ts';
import { type Kept, OfflineShell, type ShellCacheStorage, type ShellRequest } from '../../sw/shell.ts';

// What the offline shell's tests run on (sw-shell.test.ts, sw-page.test.ts): builds, the browser's Cache
// Storage in memory, the static site with what can go wrong on it, and a worker of a build.

export const ORIGIN = 'https://app.vibench.dev';

/** What the site says of a file whose address always has the same content. */
export const IMMUTABLE = 'public, max-age=31536000, immutable';

export const sha256 = (body: string) => createHash('sha256').update(body).digest('hex');

export interface Build {
  manifest: Kept;
  files: Record<string, string>;
  csp: string;
}

export const versions = (apiVersion: number, tunnelVersion = 1): VersionPair => ({ apiVersion, tunnelVersion });

/** A build's page files, as the static site has them. */
export function build(name: string, files: Record<string, string>, pair = versions(1)): Build {
  const digests = Object.fromEntries(Object.entries(files).map(([path, body]) => [path, sha256(body)]));
  return {
    manifest: { build: name, versions: pair, cache: `vibench-shell-${name}-0123456789ab`, files: digests },
    files,
    csp: `default-src 'self'; script-src 'self' 'sha256-${name}'`,
  };
}

interface Stored {
  body: string;
  type: string;
  csp: string;
  cacheControl: string;
}

export type MemoryCaches = ShellCacheStorage & { held: Map<string, Map<string, Stored>> };

/** Cache Storage in memory: caches in the order they were made, each a map of URL to a stored answer. */
export function memoryCaches(): MemoryCaches {
  const held = new Map<string, Map<string, Stored>>();
  const answer = ({ body, type, csp, cacheControl }: Stored) =>
    new Response(body, {
      headers: { 'Content-Type': type, 'Cache-Control': cacheControl, ...(csp && { 'Content-Security-Policy': csp }) },
    });
  return {
    held,
    open: async (name) => {
      if (!held.has(name)) held.set(name, new Map());
      const cache = held.get(name)!;
      return {
        put: async (url, response) => {
          cache.set(url, {
            body: await response.text(),
            type: response.headers.get('Content-Type') ?? '',
            csp: response.headers.get('Content-Security-Policy') ?? '',
            cacheControl: response.headers.get('Cache-Control') ?? '',
          });
        },
      };
    },
    keys: async () => [...held.keys()],
    delete: async (name) => held.delete(name),
    match: async (url, options) => {
      const names = options?.cacheName ? [options.cacheName] : [...held.keys()];
      for (const name of names) {
        const stored = held.get(name)?.get(url);
        if (stored) return answer(stored);
      }
      return undefined;
    },
  };
}

/** The site's files a cache holds, without the shell's own notes in it. */
export function filesIn(caches: MemoryCaches, name: string): string[] {
  const notes = [SHELL_KEPT, SHELL_TURN].map((path) => `${ORIGIN}/${path}`);
  return [...(caches.held.get(name)?.keys() ?? [])].filter((url) => !notes.includes(url)).toSorted();
}

export type Fault = 'network' | 404 | 500 | 'wrong' | 'hang';

/** The static site: what it has now, and what goes wrong for which path. Every request is recorded. */
export function staticSite(files: Record<string, string>, faults: Record<string, Fault> = {}) {
  const site = {
    files,
    faults,
    asked: [] as string[],
    aborted: [] as string[],
    /** No network at all. */
    offline: false,
    fetch: async (input: string | ShellRequest, init?: { signal?: AbortSignal }): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      site.asked.push(url.pathname);
      const path = url.pathname.slice(1);
      const fault = site.faults[path];
      if (site.offline || fault === 'network') throw new TypeError('Failed to fetch');
      if (fault === 404 || fault === 500) return new Response('not this', { status: fault });
      if (fault === 'hang') {
        return new Promise((_, reject) =>
          init?.signal?.addEventListener('abort', () => {
            site.aborted.push(url.pathname);
            reject(new DOMException('aborted', 'AbortError'));
          }),
        );
      }
      // Any path the site does not have is the page, but under /pages/ (deploy/hosted's site rules).
      const body = site.files[path] ?? (path.startsWith('pages/') ? undefined : site.files['index.html']);
      if (body === undefined) return new Response('not found', { status: 404 });
      return new Response(fault === 'wrong' ? `${body} (another release)` : body, {
        headers: {
          'Content-Type': path.endsWith('.js') ? 'text/javascript' : 'text/html',
          'Cache-Control': /^(assets|pages\/[^/]+)\//.test(path) ? IMMUTABLE : 'no-cache',
        },
      });
    },
  };
  return site;
}

export type Site = ReturnType<typeof staticSite>;

/** The build's record on the site, as deploy/hosted/remote.py writes it. */
export function recordOf({ manifest, csp }: Build): PageRecord {
  const { build, cache, files } = manifest;
  return { schema: 1, build, cache, files, csp };
}

/** What a release leaves on the site beside the current page: the build's record, its own files, its assets. */
export function keptOnSite(of: Build): Record<string, string> {
  const own = Object.entries(of.files).map(([path, body]) => [
    path.startsWith('assets/') ? path : `pages/${of.manifest.build}/${path}`,
    body,
  ]);
  return { ...Object.fromEntries(own), [pageRecordPath(of.manifest.versions)]: JSON.stringify(recordOf(of)) };
}

/** The site after these releases, one after another: the last is current, and of each pair the last page is kept. */
export function released(...builds: Build[]): Record<string, string> {
  return Object.assign({}, ...builds.map(keptOnSite), builds.at(-1)!.files) as Record<string, string>;
}

/** A worker of the build: `host` is what the paired Mac said last, undefined without a pairing. */
export function shell(
  of: Pick<Build, 'manifest'>,
  caches = memoryCaches(),
  site = staticSite({}),
  host: () => VersionPair | undefined = () => undefined,
) {
  const deps = { caches, fetch: site.fetch, origin: ORIGIN, host: async () => host() };
  return { shell: new OfflineShell(of.manifest, deps), caches, site };
}

export const navigate = (path: string): ShellRequest => ({ url: ORIGIN + path, method: 'GET', mode: 'navigate' });
export const get = (path: string): ShellRequest => ({ url: ORIGIN + path, method: 'GET', mode: 'cors' });

/** The text a navigation to the start is answered with. */
export async function opened(served: OfflineShell): Promise<string | undefined> {
  return (await served.respond(navigate('/')))?.text();
}
