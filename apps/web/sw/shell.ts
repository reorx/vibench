import { samePair, type VersionPair } from '../src/lib/connection/versions.ts';
import {
  NOT_IN_SHELL,
  pageRecordPath,
  PAGES_DIR,
  readPageRecord,
  SHELL_CACHE_PREFIX,
  SHELL_KEPT,
  SHELL_NOT_THERE,
  SHELL_TURN,
  SHELL_USED,
  type ShellAnswer,
  type ShellManifest,
} from '../src/lib/shell-protocol.ts';

// The hosted page's offline shell (kb/plans/2026-11-05-hosted-offline-shell.md): the service worker
// keeps every page file of a build, each checked against its SHA-256, in a cache named for the build,
// and answers the page from it, so that opening the app waits for no download.
//
// Which build is the paired Mac's to say (kb/plans/2026-12-24-continuous-release/phone-page.md): the page
// and the Mac must have the same versions, and the site keeps the last page of every pair of them
// (pages/<api>-<tunnel>.json). Installing, the worker keeps the page of the versions the Mac said last;
// its own build (the manifest vite.config.ts hands it) when nothing is paired, when they are its own, or
// when the site has none for them. Later a page that finds its Mac changed asks for the Mac's (`use`),
// and for a page from before it could ask the worker looks at what it wrote down (`follow`). The worker
// itself is always the site's latest, whatever page it serves: the one place a mistake in choosing can
// still be mended on every phone.
//
// Keeping a build keeps all of its files or none: index.html goes in last, so a cache holds its whole
// build once it has index.html. One without it is part of an install, maybe of one the browser ended
// with no chance to clean up (kb/reviews/2026-11-06-hosted-offline-shell-review.md). Kept whole is not
// the same as served: when a build is taken into use, its cache records the turn it did (SHELL_TURN).
// The one with the latest turn is the one served, also by a worker the browser started again, and the
// build before is the one with the turn before, not the cache made last: a build served again has a
// cache made long ago. A navigation is answered with the kept index.html without trying the network
// first; a file is looked for in the served build's cache, then in the builds before it that are still
// kept, the latest first (a page of the build before still loads its own chunks), then on the network.
// Only the served build and the one before are kept. Without a manifest (the local page, development)
// it does nothing.

/** Goes into a build's cache after every other file (every hosted build has it): a cache that has it holds the whole build. */
const WHOLE = 'index.html';

/** A build as its cache holds it, written beside its files (SHELL_KEPT). */
export interface Kept extends ShellManifest {
  build: string;
  versions: VersionPair;
  /** Kept in place of the page of these versions, which the Mac said and the site had none for. */
  insteadOf?: VersionPair;
}

/** A build on the site: where its files are, and the CSP its page needs when it is not the site's own answer. */
interface OnSite {
  kept: Kept;
  at: (path: string) => string;
  csp?: string;
}

/** Cache Storage, as much of it as the shell uses. */
export interface ShellCacheStorage {
  open(name: string): Promise<{ put(url: string, response: Response): Promise<void> }>;
  /** In the order the caches were made. */
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
  match(url: string, options?: { cacheName?: string }): Promise<Response | undefined>;
}

/** A request as the fetch event has it (only what the shell reads). */
export interface ShellRequest {
  url: string;
  method: string;
  mode: string;
}

export interface ShellDeps {
  caches: ShellCacheStorage;
  fetch: (request: string | ShellRequest, init?: { signal?: AbortSignal }) => Promise<Response>;
  /** The site's origin (the worker's own). */
  origin: string;
  /** The versions the paired Mac said last; undefined without a pairing, or when it has said none yet. */
  host: () => Promise<VersionPair | undefined>;
}

/** The record is a few KB: a network that takes longer for it has none of the page's files to give either. */
const RECORD_TIMEOUT_MS = 15_000;

/** Paths the static site never answers with the page (deploy/hosted's PRIVATE_PATHS): the downloads' and a Mac host's. */
const NOT_A_PAGE = /^\/(api|dispatcher|agent|cli|__download)(\/|$)/;

export class OfflineShell {
  /** The build the worker came with. */
  private readonly own: Kept;
  private readonly deps: ShellDeps;
  /** The build served, read back from the caches when the browser started the worker again. */
  private serving: Promise<Kept> | undefined;
  /** What `install` kept, to be served once the worker takes over. */
  private installed: Kept | undefined;
  /** Changing the build served, one at a time. */
  private changing: Promise<unknown> = Promise.resolve();

  constructor(own: Kept, deps: ShellDeps) {
    this.own = own;
    this.deps = deps;
  }

  /** There is something to keep: the hosted build's worker. */
  get enabled(): boolean {
    return this.own.cache !== '';
  }

  /** The build served now. */
  current(): Promise<Kept> {
    this.serving ??= this.readServing().catch((error: unknown) => {
      this.serving = undefined;
      throw error;
    });
    return this.serving;
  }

  /**
   * Keeps every file of the build that goes with the paired Mac, or of its own, or rejects and leaves no
   * cache of it behind: one that cannot be fetched or is not the build's (a release under way mixed in
   * the next one's) fails it, and the rest are let go. So does not knowing which build it is to be: the
   * page before goes on, and the browser tries again later.
   */
  async install(): Promise<void> {
    if (!this.enabled) return;
    const host = await this.deps.host();
    const other = host && !samePair(host, this.own.versions) ? host : undefined;
    const page = other && (await this.lookUp(other));
    this.installed = await this.keep(page ?? { kept: { ...this.own, insteadOf: other }, at: (path) => path });
  }

  /** The worker takes over (activate) and serves what it installed. */
  async takeOver(): Promise<void> {
    if (!this.enabled) return;
    await this.turnTo(await this.chosen());
  }

  /** Serves the page with these versions from now on, or says why it cannot and goes on as before. */
  use(versions: VersionPair): Promise<ShellAnswer> {
    const answer = this.changing.then(() => this.change(versions));
    this.changing = answer.catch(() => undefined);
    return answer;
  }

  /**
   * The same for the versions the Mac said last, whoever wrote them down: a page from before SHELL_USE
   * finds its Mac changed and cannot ask. `unchanged` when there is nothing to change.
   */
  async follow(): Promise<ShellAnswer | 'unchanged'> {
    const host = await this.deps.host();
    if (!host || samePair((await this.current()).versions, host)) return 'unchanged';
    return this.use(host);
  }

  private async change(versions: VersionPair): Promise<ShellAnswer> {
    const serving = await this.current();
    // Gone meanwhile (the site's storage cleared), it would be no answer: a reload gets the network's.
    if (samePair(serving.versions, versions) && (await this.isWhole(serving.cache)))
      return { type: SHELL_USED, build: serving.build };
    try {
      const page = await this.lookUp(versions);
      if (!page) return { type: SHELL_NOT_THERE, reason: 'none' };
      if (await this.turnTo(await this.keep(page))) return { type: SHELL_USED, build: page.kept.build };
    } catch (error) {
      console.warn('could not change to the page of the Mac', error);
    }
    return { type: SHELL_NOT_THERE, reason: 'offline' };
  }

  /** The last build with these versions, as the site has it now; undefined when it has none. */
  private async lookUp(versions: VersionPair): Promise<OnSite | undefined> {
    const path = pageRecordPath(versions);
    const response = await this.deps.fetch(this.url(path), { signal: AbortSignal.timeout(RECORD_TIMEOUT_MS) });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`/${path}: ${response.status}`);
    const record = readPageRecord(await response.json());
    if (!record) throw new Error(`/${path} is not a page's record`);
    const { build, cache, files, csp } = record;
    return {
      kept: { build, cache, files, versions },
      at: (file) => (file.startsWith('assets/') ? file : `${PAGES_DIR}/${build}/${file}`),
      csp,
    };
  }

  /**
   * Keeps the build whole. One kept whole already (a build served before) stays as it is: it holds the
   * same files, and a page may be using them.
   */
  private async keep(page: OnSite): Promise<Kept> {
    const { caches } = this.deps;
    const { kept } = page;
    if (await this.isWhole(kept.cache)) {
      // Kept by a worker from before SHELL_KEPT, maybe.
      await this.describe(kept);
      return kept;
    }
    // There may be part of it: a try cut short before (iOS may end an installing worker), or another worker
    // keeping the same build now (a new one installing while a page asks the one before). Every file is
    // fetched and put again, so whichever is done first leaves it whole.
    const cache = await caches.open(kept.cache);
    const stop = new AbortController();
    let whole: Response | undefined;
    const files = Object.entries(kept.files).map(([path, digest]) =>
      this.download(page, path, digest, stop.signal)
        .then(async (response) => {
          if (path === WHOLE) whole = response;
          else await cache.put(this.url(path), response);
        })
        .catch((error: unknown) => {
          stop.abort();
          throw error;
        }),
    );
    const failed = (await Promise.allSettled(files)).find((result) => result.status === 'rejected');
    if (failed) {
      // Whole all the same: by the other worker, and maybe served already.
      if (!(await this.isWhole(kept.cache))) await caches.delete(kept.cache);
      throw failed.reason;
    }
    await this.describe(kept);
    if (whole) await cache.put(this.url(WHOLE), whole);
    // Dropped by another worker's clean-up while it was being filled: what was put went nowhere.
    if (!(await this.isWhole(kept.cache))) throw new Error(`${kept.cache} is gone`);
    return kept;
  }

  /** The file as the build has it, fetched from where the site keeps it and checked against its SHA-256. */
  private async download(page: OnSite, path: string, digest: string, signal: AbortSignal): Promise<Response> {
    const from = page.at(path);
    const response = await this.deps.fetch(this.url(from), { signal });
    if (!response.ok) throw new Error(`/${from}: ${response.status}`);
    const body = await response.arrayBuffer();
    if ((await sha256(body)) !== digest) throw new Error(`/${from} is not this build's`);
    const headers = new Headers(response.headers);
    if (page.csp) headers.set('Content-Security-Policy', page.csp);
    // Under pages/<build>/ a file never changes; at its own path the next page's is there after a change, and a
    // browser told otherwise would not ask the worker again.
    if (!path.startsWith('assets/')) headers.set('Cache-Control', 'no-cache');
    // A new answer: one the site redirected to could not answer a navigation.
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  }

  private async describe(kept: Kept): Promise<void> {
    const cache = await this.deps.caches.open(kept.cache);
    await cache.put(this.url(SHELL_KEPT), Response.json(kept));
  }

  /**
   * Serves the build: its cache records the turn it did, after every build's kept, and the caches not
   * needed any more are dropped. False when its cache is gone (the site's storage cleared): it is not
   * made anew without its files, and what was served goes on.
   */
  private async turnTo(kept: Kept): Promise<boolean> {
    const turns = await this.turns();
    const whole = await this.isWhole(kept.cache);
    if (whole) {
      const turn = Math.max(0, ...turns.values()) + 1;
      await (await this.deps.caches.open(kept.cache)).put(this.url(SHELL_TURN), new Response(String(turn)));
      turns.set(kept.cache, turn);
    }
    this.serving = whole ? Promise.resolve(kept) : undefined;
    await this.prune(turns);
    return whole;
  }

  /**
   * What to serve on taking over: what was installed, unless the Mac has said other versions meanwhile and
   * their page is kept (a page asked the worker before for it). A worker the browser ended after its
   * install and started again finds what it installed the same way. A page the site had no more when this
   * worker was installed is not served again, though it is kept: taken off, it must not be used
   * (kb/docs/deployment.md「停掉有漏洞的旧网页」).
   */
  private async chosen(): Promise<Kept> {
    const { installed } = this;
    const host = await this.deps.host().catch(() => undefined);
    if (!host || (installed && samePair(installed.versions, host))) return installed ?? this.own;
    const missing = (await this.described(this.own.cache))?.insteadOf;
    if (missing && samePair(missing, host)) return installed ?? this.own;
    return (await this.wholeWith(host)) ?? installed ?? this.own;
  }

  /** The build with these versions that is kept whole, the one made last if there are more. */
  private async wholeWith(versions: VersionPair): Promise<Kept | undefined> {
    const kept = await Promise.all(
      (await this.shells()).map(async (name) => ((await this.isWhole(name)) ? this.described(name) : undefined)),
    );
    return kept.findLast((each) => each && samePair(each.versions, versions));
  }

  private async readServing(): Promise<Kept> {
    const [latest] = latestFirst(await this.turns());
    return (latest !== undefined && (await this.described(latest))) || this.own;
  }

  private async described(cacheName: string): Promise<Kept | undefined> {
    const kept = await this.deps.caches.match(this.url(SHELL_KEPT), { cacheName });
    return kept && ((await kept.json()) as Kept);
  }

  /**
   * Drops the shell caches but the served build's, the build before's (the one with the turn before) and
   * the newest of all if it never had a turn: a newer worker's install may be under way. Any other cache
   * is one cut short, one installed but never served, or an older build's.
   */
  private async prune(turns: Map<string, number>): Promise<void> {
    const { caches } = this.deps;
    const shells = await this.shells();
    const newest = shells.at(-1);
    const keep = latestFirst(turns).slice(0, 2);
    if (newest !== undefined && !turns.has(newest)) keep.push(newest);
    await Promise.all(shells.filter((each) => !keep.includes(each)).map((each) => caches.delete(each)));
  }

  /** The shell caches, in the order they were made. */
  private async shells(): Promise<string[]> {
    return (await this.deps.caches.keys()).filter((name) => name.startsWith(SHELL_CACHE_PREFIX));
  }

  /** The turn each build was taken into use in, by its cache; one never served has none. */
  private async turns(): Promise<Map<string, number>> {
    const { caches } = this.deps;
    const names = await this.shells();
    const marks = await Promise.all(names.map((cacheName) => caches.match(this.url(SHELL_TURN), { cacheName })));
    const turns = new Map<string, number>();
    for (const [at, mark] of marks.entries()) if (mark) turns.set(names[at]!, Number(await mark.text()));
    return turns;
  }

  private async isWhole(name: string): Promise<boolean> {
    return (await this.deps.caches.match(this.url(WHOLE), { cacheName: name })) !== undefined;
  }

  /** The answer to a request the shell takes, or undefined for one it leaves to the network as it is. */
  respond(request: ShellRequest): Promise<Response> | undefined {
    if (!this.enabled || request.method !== 'GET') return undefined;
    const url = new URL(request.url);
    const path = url.pathname.slice(1);
    if (url.origin !== this.deps.origin || NOT_A_PAGE.test(url.pathname) || NOT_IN_SHELL.includes(path)) return undefined;
    return this.answer(request, path);
  }

  /** Which files are the page's is the served build's to say. Any other path of the site is the page. */
  private async answer(request: ShellRequest, path: string): Promise<Response> {
    const { caches, fetch } = this.deps;
    const { cache: cacheName, files } = await this.current();
    if (path in files || path.startsWith('assets/')) return this.file(request, path, cacheName);
    if (request.mode !== 'navigate') return fetch(request);
    // Its kept index.html, or the network's when it is gone.
    return (await caches.match(this.url(WHOLE), { cacheName })) ?? fetch(request);
  }

  private async file(request: ShellRequest, path: string, serving: string): Promise<Response> {
    const { caches, fetch } = this.deps;
    const own = await caches.match(this.url(path), { cacheName: serving });
    if (own) return own;
    for (const cacheName of latestFirst(await this.turns())) {
      const kept = await caches.match(this.url(path), { cacheName });
      if (kept) return kept;
    }
    return fetch(request);
  }

  private url(path: string): string {
    return `${this.deps.origin}/${path}`;
  }
}

/** The caches of the builds that had a turn, the latest first. */
function latestFirst(turns: Map<string, number>): string[] {
  return [...turns].toSorted(([, a], [, b]) => b - a).map(([name]) => name);
}

async function sha256(body: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
