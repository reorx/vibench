// What a Vibench release is made of (kb/plans/2026-11-13-release-install/release-package.md T1–T3,「数据变动」2、3):
//   <name>.tar.gz          the package; build.json at its root lists every other file with its SHA-256
//   <name>.release.json    outside the tar: version and channel. Promoting a build (P5) writes a new one and
//                          leaves the tar as it is, byte for byte.
// Node built-ins only, so that Bun can import this file as it is.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const PLATFORM = 'darwin-arm64';
export const CHANNELS = ['local', 'nightly', 'stable'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface BuildManifest {
  schema: 1;
  /** The commit, 40 hex digits. Also the Web's build id. */
  build: string;
  builtAt: string;
  /** contentIdOf(files) */
  contentId: string;
  platform: typeof PLATFORM;
  /**
   * Only in the packages that still carried a Node in node/ (before kb/plans/2026-12-07-runtime-layering/
   * server-on-bun.md): its version and the SHA-256 of its archive. Not written any more; read and ignored.
   */
  node?: { version: string; sha256: string };
  apiVersion: number;
  tunnelVersion: number;
  protocolVersion: number;
  /** How many migrations server/drizzle has. A package with fewer than a database has had is older than it. */
  migrations: number;
  /**
   * How many migrations the Dispatcher's device store has had once this version has opened it (packages/sessions/
   * drizzle). Without: the package is from before it said so.
   */
  deviceMigrations?: number;
  /**
   * Who signed bin/vibench and bin/vibench-dispatcher (sign.ts); null: Bun's ad-hoc signature (privacy
   * grants: kb/plans/2026-11-16-privacy-consent-prompts.md).
   */
  signing: Signing | null;
  /** Every file of the package but build.json itself: path (with /) → SHA-256, in byte order of the paths. */
  files: Record<string, string>;
  /** Only on a package built with --test-break: its Server does not start. `vibench upgrade` refuses it. */
  testOnly?: true;
}

/** A Developer ID signature: the leaf certificate as codesign prints it, and its team. */
export interface Signing {
  identity: string;
  teamId: string;
}

export interface ReleaseManifest {
  schema: 1;
  version: string;
  channel: Channel;
  build: string;
  contentId: string;
  /** The file name of the tar. */
  archive: string;
  /** Of the tar. */
  sha256: string;
  size: number;
  createdAt: string;
  apiVersion?: number;
  tunnelVersion?: number;
  notes?: string;
  /** What the public versions before this one changed, the newest first: for whoever skipped some of them. */
  recent?: VersionNotes[];
  /** The other platforms whose device programs were public together with it; the others may still follow. */
  devices?: string[];
  minUpgradeFrom?: string;
  promotedFrom?: string;
}

export interface VersionNotes {
  version: string;
  notes: string;
}

/** semver.org 2.0.0. apps/cli/src/version.ts has the same expression. */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
/** A public version. */
export const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;

export function isSemver(text: string): boolean {
  return SEMVER.test(text);
}

/** semver precedence: < 0 when a comes before b. Build metadata does not count. */
export function compareSemver(a: string, b: string): number {
  const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
  if (!x || !y) throw new Error(`not a semantic version: ${!x ? a : b}`);
  for (const i of [1, 2, 3]) {
    const d = Number(x[i]) - Number(y[i]);
    if (d) return Math.sign(d);
  }
  if (!x[4] || !y[4]) return x[4] ? -1 : y[4] ? 1 : 0;
  const [p, q] = [x[4].split('.'), y[4].split('.')];
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    const [m, n] = [p[i]!, q[i]!];
    if (m === n) continue;
    const [mn, nn] = [/^\d+$/.test(m), /^\d+$/.test(n)];
    if (mn && nn) return Math.sign(Number(m) - Number(n)) || (m.length < n.length ? -1 : 1);
    if (mn || nn) return mn ? -1 : 1;
    return m < n ? -1 : 1;
  }
  return Math.sign(p.length - q.length);
}

/**
 * <base>-local.<UTC yyyymmddHHMM>, a local build without --version. The base is the command line's version in the
 * commit built (build.ts): the one version development keeps (apps/cli/AGENTS.md「版本号」), so that a local build
 * is above the packages of earlier versions and, while it is 0.x, below every 1.0.0 nightly and stable (spec T2).
 */
export function defaultLocalVersion(base: string, now: Date): string {
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 12);
  return `${base}-local.${stamp}`;
}

/** vibench-<version>-darwin-arm64.tar.gz */
export function archiveName(version: string): string {
  return `vibench-${version}-${PLATFORM}.tar.gz`;
}

/** Where a tar's release.json is by default: next to it, `<name>.release.json` for `<name>.tar.gz`. */
export function releaseFileFor(archive: string): string {
  if (!archive.endsWith('.tar.gz')) throw new Error(`a package is a .tar.gz: ${archive}`);
  return archive.slice(0, -'.tar.gz'.length) + '.release.json';
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Every file under `root`, relative with /, in byte order. A link or anything but files and folders is an error. */
export function listFiles(root: string, prefix = ''): string[] {
  const found: string[] = [];
  for (const name of readdirSync(join(root, prefix))) {
    const path = prefix + name;
    const stat = lstatSync(join(root, path));
    if (stat.isDirectory()) found.push(...listFiles(root, path + '/'));
    else if (stat.isFile()) found.push(path);
    else throw new Error(`only files and folders can be in a package: ${path}`);
  }
  return prefix ? found : found.sort(byBytes);
}

export const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** path → SHA-256 of every file under `root` but `skip`, in byte order. */
export function hashFiles(root: string, skip: string[] = []): Record<string, string> {
  return Object.fromEntries(
    listFiles(root)
      .filter((path) => !skip.includes(path))
      .map((path) => [path, sha256File(join(root, path))]),
  );
}

/**
 * The SHA-256 of the lines `<sha256>  <path>\n` in byte order of the paths: what
 * `(cd <package> && find . -type f ! -path ./build.json | cut -c3- | LC_ALL=C sort | xargs shasum -a 256) | shasum -a 256`
 * prints for an unpacked package.
 */
export function contentIdOf(files: Record<string, string>): string {
  const lines = Object.keys(files)
    .sort(byBytes)
    .map((path) => `${files[path]}  ${path}\n`)
    .join('');
  return createHash('sha256').update(lines).digest('hex');
}

function fail(what: string, problem: string): never {
  throw new Error(`${what}: ${problem}`);
}

function isVersionNotes(value: unknown): value is VersionNotes {
  const { version, notes } = (value ?? {}) as Partial<VersionNotes>;
  return typeof version === 'string' && STABLE.test(version) && typeof notes === 'string';
}

export function parseRelease(text: string, what = 'release.json'): ReleaseManifest {
  const value = JSON.parse(text) as Record<string, unknown>;
  if (value.schema !== 1) fail(what, `schema ${JSON.stringify(value.schema)} is not 1`);
  if (typeof value.version !== 'string' || !isSemver(value.version)) fail(what, 'version is not a semantic version');
  if (!CHANNELS.includes(value.channel as Channel)) fail(what, `channel ${JSON.stringify(value.channel)}`);
  if (typeof value.build !== 'string' || !COMMIT.test(value.build)) fail(what, 'build is not a commit');
  for (const key of ['contentId', 'sha256'] as const)
    if (typeof value[key] !== 'string' || !SHA256.test(value[key] as string)) fail(what, `${key} is not a SHA-256`);
  if (typeof value.archive !== 'string' || !/^[0-9A-Za-z._+-]+\.tar\.gz$/.test(value.archive))
    fail(what, 'archive is not a file name');
  if (!Number.isSafeInteger(value.size) || (value.size as number) <= 0) fail(what, 'size');
  if (typeof value.createdAt !== 'string') fail(what, 'createdAt');
  for (const key of ['apiVersion', 'tunnelVersion'])
    if (key in value && (!Number.isSafeInteger(value[key]) || Number(value[key]) <= 0)) fail(what, key);
  if ('notes' in value && typeof value.notes !== 'string') fail(what, 'notes');
  if ('recent' in value && !(Array.isArray(value.recent) && value.recent.every(isVersionNotes))) fail(what, 'recent');
  if ('devices' in value && !(Array.isArray(value.devices) && value.devices.every((each) => typeof each === 'string')))
    fail(what, 'devices');
  if (
    'minUpgradeFrom' in value &&
    (typeof value.minUpgradeFrom !== 'string' ||
      !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value.minUpgradeFrom))
  )
    fail(what, 'minUpgradeFrom');
  if ('promotedFrom' in value && (typeof value.promotedFrom !== 'string' || !isSemver(value.promotedFrom)))
    fail(what, 'promotedFrom');
  return value as unknown as ReleaseManifest;
}

export function parseBuild(text: string, what = 'build.json'): BuildManifest {
  const value = JSON.parse(text) as Record<string, unknown>;
  if (value.schema !== 1) fail(what, `schema ${JSON.stringify(value.schema)} is not 1`);
  if (typeof value.build !== 'string' || !COMMIT.test(value.build)) fail(what, 'build is not a commit');
  if (value.platform !== PLATFORM) fail(what, `platform ${JSON.stringify(value.platform)} is not ${PLATFORM}`);
  if (typeof value.contentId !== 'string' || !SHA256.test(value.contentId)) fail(what, 'contentId');
  for (const key of ['apiVersion', 'tunnelVersion', 'protocolVersion', 'migrations'] as const)
    if (!Number.isSafeInteger(value[key]) || (value[key] as number) < 0) fail(what, key);
  if (
    'deviceMigrations' in value &&
    (!Number.isSafeInteger(value.deviceMigrations) || (value.deviceMigrations as number) < 0)
  )
    fail(what, 'deviceMigrations');
  const files = value.files as Record<string, unknown> | undefined;
  if (!files || typeof files !== 'object' || Array.isArray(files)) fail(what, 'files');
  for (const [path, sha] of Object.entries(files))
    if (typeof sha !== 'string' || !SHA256.test(sha) || path.startsWith('/') || path.split('/').includes('..'))
      fail(what, `files: ${path}`);
  const signing = value.signing as Record<string, unknown> | null | undefined;
  if (
    signing !== null &&
    (typeof signing !== 'object' ||
      Array.isArray(signing) ||
      typeof signing.identity !== 'string' ||
      !signing.identity ||
      typeof signing.teamId !== 'string' ||
      !/^[A-Z0-9]{10}$/.test(signing.teamId))
  )
    fail(what, 'signing');
  if (value.testOnly !== undefined && value.testOnly !== true) fail(what, 'testOnly');
  return value as unknown as BuildManifest;
}

/**
 * Throws unless the files under `root` are exactly build.json and the ones it lists, with their SHA-256, and
 * contentId is theirs. `extra` are paths allowed besides them (an installed versions/<v>/ also has release.json
 * and bin/*.version), `what` is the file the list is from.
 */
export function checkTree(
  root: string,
  manifest: Pick<BuildManifest, 'files' | 'contentId'>,
  extra: string[] = [],
  what = 'build.json',
): void {
  const expected = new Set(Object.keys(manifest.files));
  const problems: string[] = [];
  for (const path of listFiles(root)) {
    if (path === 'build.json' || extra.includes(path)) continue;
    if (!expected.delete(path)) problems.push(`extra file ${path}`);
    else if (sha256File(join(root, path)) !== manifest.files[path]) problems.push(`${path} differs from ${what}`);
  }
  for (const path of expected) problems.push(`missing ${path}`);
  if (contentIdOf(manifest.files) !== manifest.contentId) problems.push('contentId does not match the files');
  if (problems.length)
    throw new Error(`the package is not what its ${what} says: ${problems.slice(0, 10).join('; ')}`);
}
