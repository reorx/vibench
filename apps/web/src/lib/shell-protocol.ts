import type { VersionPair } from './connection/versions.ts';

// The hosted page's offline shell (kb/plans/2026-11-05-hosted-offline-shell.md): what the build hands
// the service worker, what the site keeps of every build's page, and what the worker and the page say
// to each other. No DOM: sw/ imports it too.
//
// The page follows its Mac's versions, the worker is always the site's latest: a page of months ago
// talks to the worker of today (kb/plans/2026-12-24-continuous-release/phone-page.md). So the messages
// here, and lib/tunnel/download-protocol.ts's, are only ever added to, never changed
// (test/fixtures/shell-messages.json).

/** What the service worker keeps of its build: the cache it fills and every page file with its SHA-256 in hex. */
export interface ShellManifest {
  /** `vibench-shell-<build>-<digest>`; empty when there is no shell (the local page, development). */
  cache: string;
  files: Record<string, string>;
}

/**
 * What the site keeps at pages/<api>-<tunnel>.json: the last build whose page has those versions
 * (deploy/hosted/remote.py writes it). Its assets are in /assets/ like every build's, its other files
 * under /pages/<build>/.
 */
export interface PageRecord extends ShellManifest {
  schema: 1;
  build: string;
  /** The Content-Security-Policy this build's page needs: the site sends every response the current build's. */
  csp: string;
}

/** The directory of the site the builds' pages are kept in. */
export const PAGES_DIR = 'pages';

export function pageRecordPath({ apiVersion, tunnelVersion }: VersionPair): string {
  return `${PAGES_DIR}/${apiVersion}-${tunnelVersion}.json`;
}

/** The record as the site has it, or undefined for anything else (a site that answers the path with its page). */
export function readPageRecord(value: unknown): PageRecord | undefined {
  if (!isRecord(value) || !isRecord(value.files)) return undefined;
  const { schema, build, cache, files, csp } = value;
  const ok =
    schema === 1 &&
    typeof build === 'string' &&
    /^[A-Za-z0-9._-]{1,128}$/.test(build) &&
    typeof cache === 'string' &&
    cache.startsWith(SHELL_CACHE_PREFIX) &&
    typeof csp === 'string' &&
    csp !== '' &&
    'index.html' in files &&
    Object.values(files).every((digest) => typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest));
  return ok ? (value as unknown as PageRecord) : undefined;
}

/** The local page's worker, and the hosted page's in development: nothing kept, nothing answered. */
export const NO_SHELL: ShellManifest = { cache: '', files: {} };

/** Every shell cache starts so; nothing else of the site's is in Cache Storage. */
export const SHELL_CACHE_PREFIX = 'vibench-shell-';

/**
 * Kept in a build's cache beside its files once its worker has taken over: the turn it took over in,
 * the later the higher. Never a file of the site.
 */
export const SHELL_TURN = '__vibench-shell/turn';

/** Kept in a build's cache beside its files: which build it is, its versions and its files (sw/shell.ts's Kept). */
export const SHELL_KEPT = '__vibench-shell/kept';

/** The bundled dependencies' licenses, beside the hosted page. */
export const LICENSES_FILE = 'third-party-licenses.md';

/**
 * The build's files the page never loads, so the shell neither keeps them nor answers for them: the
 * worker itself, the release's record (build.json), the licenses.
 */
export const NOT_IN_SHELL: readonly string[] = ['sw.js', 'build.json', 'release.json', 'install.sh', LICENSES_FILE];

/** The worker serves this build now, every file of it kept: posted on taking over and as the answer to SHELL_ASK. */
export const SHELL_READY = 'vibench:shell-ready';

/** The page asks the worker controlling it which build it serves. */
export const SHELL_ASK = 'vibench:shell-ask';

/** The page asks the worker to serve the page with these versions, its Mac's; answered on the port sent with it. */
export const SHELL_USE = 'vibench:shell-use';

/** The worker serves the page asked for, every file of it kept: a reload opens it. */
export const SHELL_USED = 'vibench:shell-used';

/** It does not, and serves what it served before. */
export const SHELL_NOT_THERE = 'vibench:shell-not-there';

/** With the build's versions: a page that waits for its Mac's knows by them that this is the one. */
export interface ShellReady extends VersionPair {
  type: typeof SHELL_READY;
  build: string;
}

export interface ShellAsk {
  type: typeof SHELL_ASK;
}

export interface ShellUse extends VersionPair {
  type: typeof SHELL_USE;
}

/** none: the site has no page with these versions. offline: it could not be asked, or not every file came through. */
export type ShellAnswer =
  | { type: typeof SHELL_USED; build: string }
  | { type: typeof SHELL_NOT_THERE; reason: 'none' | 'offline' };

/** What a worker says it serves: the build, and its versions (a worker from before they were said gives none). */
export interface ShellServes {
  build: string;
  versions?: VersionPair;
}

export function readShellReady(data: unknown): ShellServes | undefined {
  if (!isRecord(data) || data.type !== SHELL_READY) return undefined;
  const { build } = data;
  if (typeof build !== 'string' || build === '') return undefined;
  const versions = readVersions(data);
  return { build, ...(versions && { versions }) };
}

export function isShellAsk(data: unknown): boolean {
  return isRecord(data) && data.type === SHELL_ASK;
}

/** The versions a page asks for, or undefined for any other message. */
export function readShellUse(data: unknown): VersionPair | undefined {
  return isRecord(data) && data.type === SHELL_USE ? readVersions(data) : undefined;
}

/** The worker's answer to SHELL_USE; one this page does not know counts as not got. */
export function readShellAnswer(data: unknown): ShellAnswer {
  if (isRecord(data) && data.type === SHELL_USED && typeof data.build === 'string' && data.build !== '')
    return { type: SHELL_USED, build: data.build };
  const none = isRecord(data) && data.type === SHELL_NOT_THERE && data.reason === 'none';
  return { type: SHELL_NOT_THERE, reason: none ? 'none' : 'offline' };
}

function readVersions({ apiVersion, tunnelVersion }: Record<string, unknown>): VersionPair | undefined {
  return isVersion(apiVersion) && isVersion(tunnelVersion) ? { apiVersion, tunnelVersion } : undefined;
}

const isVersion = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
