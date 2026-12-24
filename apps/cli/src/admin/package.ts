// A release package as `vibench upgrade --from` takes it (spec 逻辑变动 package.ts, T1): the tar and its
// release.json, checked (size and SHA-256 of the tar, every file against build.json, the platform, test
// packages), unpacked into versions/.incoming-<pid> and labelled the way install.sh labels an install
// (release.json next to build.json, bin/<name>.version). The checks of build.json and contentId are a copy of
// deploy/release/manifest.ts: binary.test.ts compiles copies of src/ alone, so src/ cannot import from deploy/;
// test/admin/package.test.ts checks that the two agree.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { skippedBetween } from '@vibench/home';
import type { VersionNotes } from '@vibench/http';
import { isVersion } from '../version.ts';

const PLATFORM = 'darwin-arm64';
const BINARIES = ['vibench', 'vibench-dispatcher'] as const;
/** Lets `upgrade` take a package built with --test-break (testOnly), for the verification of the automatic revert. */
export const TEST_PACKAGE_VARIABLE = 'VIBENCH_ALLOW_TEST_PACKAGE';

export interface ReleaseManifest {
  schema: 1;
  version: string;
  channel: string;
  build: string;
  contentId: string;
  archive: string;
  sha256: string;
  size: number;
  createdAt: string;
  apiVersion?: number;
  tunnelVersion?: number;
  notes?: string;
  /** Of the versions before it, the newest first. */
  recent?: VersionNotes[];
  /** The other platforms whose device programs were public together with it. */
  devices?: string[];
  minUpgradeFrom?: string;
  promotedFrom?: string;
}

export interface BuildManifest {
  schema: 1;
  build: string;
  contentId: string;
  platform: string;
  apiVersion?: number;
  tunnelVersion?: number;
  migrations: number;
  /** Of the Dispatcher's device store. Without: a package from before it said so. */
  deviceMigrations?: number;
  signing: { identity: string; teamId: string } | null;
  files: Record<string, string>;
  testOnly?: true;
}

/** Where a package is: the tar and its release.json. */
export interface PackageSource {
  archive: string;
  release: string;
}

export interface OpenedPackage {
  /** The unpacked and labelled folder. */
  dir: string;
  release: ReleaseManifest;
  build: BuildManifest;
  /** The text of release.json as it came, written next to build.json. */
  releaseText: string;
}

const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;

/**
 * `--from`: a tar (its release.json is next to it, `<name>.release.json`) or a folder with exactly one
 * `*.release.json` and the tar it names.
 */
export function locatePackage(from: string): PackageSource {
  const path = resolve(from);
  if (!existsSync(path)) throw new Error(`没有这个文件或目录：${path}`);
  if (statSync(path).isDirectory()) {
    const releases = readdirSync(path).filter((name) => name.endsWith('.release.json'));
    if (releases.length !== 1)
      throw new Error(
        releases.length
          ? `${path} 里有 ${releases.length} 个 release.json（${releases.join('、')}），用 --from 指定其中一个包的 .tar.gz`
          : `${path} 里没有 <名字>.release.json，不是一个发布包的目录`,
      );
    const release = join(path, releases[0]!);
    const archive = join(path, parseRelease(readFileSync(release, 'utf8'), release).archive);
    if (!existsSync(archive)) throw new Error(`${release} 说包是 ${basename(archive)}，但目录里没有它`);
    return { archive, release };
  }
  if (!path.endsWith('.tar.gz')) throw new Error(`包是一个 .tar.gz 文件：${path}`);
  const release = path.slice(0, -'.tar.gz'.length) + '.release.json';
  if (!existsSync(release)) throw new Error(`包旁边没有它的 release.json：${release}`);
  return { archive: path, release };
}

/**
 * Checks the package and unpacks it into `dir` (created, must not exist), then labels it as an install does.
 * Throws with the reason; `dir` may be left half-made, the caller removes it. A testOnly package is refused
 * unless `allowTestOnly`.
 */
export function openPackage(source: PackageSource, dir: string, options: { allowTestOnly: boolean }): OpenedPackage {
  const releaseText = readFileSync(source.release, 'utf8');
  const release = parseRelease(releaseText, source.release);
  if (statSync(source.archive).size !== release.size)
    throw new Error(`${basename(source.archive)} 的大小和 release.json 说的不一样：包不完整或不是这个版本`);
  if (sha256File(source.archive) !== release.sha256)
    throw new Error(`${basename(source.archive)} 的 SHA-256 和 release.json 说的不一样：包不完整或不是这个版本`);
  mkdirSync(dir, { mode: 0o700 });
  const tar = Bun.spawnSync(['/usr/bin/tar', '-xzf', source.archive, '-C', dir], { stdout: 'pipe', stderr: 'pipe' });
  if (tar.exitCode !== 0) throw new Error(`解不开 ${source.archive}：${tar.stderr.toString().trim()}`);
  // A package a browser downloaded carries the quarantine flag, and tar passes it on to every file (install.sh).
  Bun.spawnSync(['/usr/bin/xattr', '-dr', 'com.apple.quarantine', dir], { stdout: 'ignore', stderr: 'ignore' });
  const buildPath = join(dir, 'build.json');
  if (!existsSync(buildPath)) throw new Error('包里没有 build.json');
  const build = parseBuild(readFileSync(buildPath, 'utf8'), 'build.json');
  if (build.build !== release.build) throw new Error('包里的 build.json 和 release.json 不是同一个提交');
  if (build.contentId !== release.contentId) throw new Error('包里的 build.json 和 release.json 不是同一个构建');
  if (build.platform !== PLATFORM) throw new Error(`这个包是给 ${build.platform} 的，不是给 Apple Silicon 的 macOS 的`);
  checkTree(dir, build);
  if (build.testOnly && !options.allowTestOnly)
    throw new Error(
      `这是只给测试用的坏包（build.json 的 testOnly，用 --test-break 构建）：它的 Server 起不来，不能装。` +
        `验证「起不来的包自动退回」时设 ${TEST_PACKAGE_VARIABLE}=1`,
    );
  writeFileSync(join(dir, 'release.json'), releaseText, { mode: 0o644 });
  for (const name of BINARIES) writeFileSync(join(dir, 'bin', `${name}.version`), `${release.version}\n`);
  return { dir, release, build, releaseText };
}

/**
 * Copies a version's two binaries and their version files to `binDir`, each through a temporary name and a
 * rename (a running service never sees half a file), each binary before its version file (an interruption
 * leaves the label old, never new; apps/cli/AGENTS.md「自我升级」).
 */
export function installBinaries(versionDir: string, binDir: string): void {
  mkdirSync(binDir, { recursive: true });
  for (const name of BINARIES) {
    for (const file of [name, `${name}.version`]) {
      const temp = join(binDir, `.${file}.tmp-${process.pid}`);
      copyFileSync(join(versionDir, 'bin', file), temp);
      chmodSync(temp, file === name ? 0o755 : 0o644);
      renameSync(temp, join(binDir, file));
    }
  }
}

function fail(what: string, problem: string): never {
  throw new Error(`${what}：${problem}`);
}

function parseJson(text: string, what: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    fail(what, `不是有效的 JSON（${(error as Error).message}）`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(what, '不是 JSON 对象');
  return value as Record<string, unknown>;
}

function isVersionNotes(value: unknown): value is VersionNotes {
  const { version, notes } = (value ?? {}) as Partial<VersionNotes>;
  return typeof version === 'string' && isVersion(version) && typeof notes === 'string';
}

/** The notes of `release` and of the versions skipped on the way to it from `from`. */
export function notesSince(release: ReleaseManifest, from: string): { notes: string; skipped: VersionNotes[] } {
  const newer = (a: string, b: string) => Bun.semver.order(a, b) > 0;
  return { notes: release.notes ?? '', skipped: skippedBetween(release.recent, from, release.version, newer) };
}

export function parseRelease(text: string, what = 'release.json'): ReleaseManifest {
  const value = parseJson(text, what);
  if (value.schema !== 1) fail(what, `格式版本是 ${JSON.stringify(value.schema)}，这个 vibench 只认 1`);
  if (typeof value.version !== 'string' || !isVersion(value.version)) fail(what, 'version 不是语义化版本号');
  if (typeof value.channel !== 'string') fail(what, 'channel');
  if (typeof value.build !== 'string' || !COMMIT.test(value.build)) fail(what, 'build 不是提交');
  for (const key of ['contentId', 'sha256'] as const)
    if (typeof value[key] !== 'string' || !SHA256.test(value[key] as string)) fail(what, `${key} 不是 SHA-256`);
  if (typeof value.archive !== 'string' || !/^[0-9A-Za-z._+-]+\.tar\.gz$/.test(value.archive))
    fail(what, 'archive 不是文件名');
  if (!Number.isSafeInteger(value.size) || (value.size as number) <= 0) fail(what, 'size');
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
  if ('promotedFrom' in value && (typeof value.promotedFrom !== 'string' || !isVersion(value.promotedFrom)))
    fail(what, 'promotedFrom');
  return value as unknown as ReleaseManifest;
}

export function parseBuild(text: string, what = 'build.json'): BuildManifest {
  const value = parseJson(text, what);
  if (value.schema !== 1) fail(what, `格式版本是 ${JSON.stringify(value.schema)}，这个 vibench 只认 1`);
  if (typeof value.build !== 'string' || !COMMIT.test(value.build)) fail(what, 'build 不是提交');
  if (typeof value.platform !== 'string') fail(what, 'platform');
  if (typeof value.contentId !== 'string' || !SHA256.test(value.contentId)) fail(what, 'contentId');
  if (!Number.isSafeInteger(value.migrations) || (value.migrations as number) < 0) fail(what, 'migrations');
  if (
    'deviceMigrations' in value &&
    (!Number.isSafeInteger(value.deviceMigrations) || (value.deviceMigrations as number) < 0)
  )
    fail(what, 'deviceMigrations');
  const files = value.files as Record<string, unknown> | undefined;
  if (!files || typeof files !== 'object' || Array.isArray(files)) fail(what, 'files');
  for (const [path, sha] of Object.entries(files))
    if (typeof sha !== 'string' || !SHA256.test(sha) || path.startsWith('/') || path.split('/').includes('..'))
      fail(what, `files：${path}`);
  const signing = value.signing as Record<string, unknown> | null | undefined;
  if (
    signing !== undefined &&
    signing !== null &&
    (typeof signing !== 'object' || typeof signing.identity !== 'string' || typeof signing.teamId !== 'string')
  )
    fail(what, 'signing');
  if (value.testOnly !== undefined && value.testOnly !== true) fail(what, 'testOnly');
  return { ...(value as unknown as BuildManifest), signing: (signing ?? null) as BuildManifest['signing'] };
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Every file under `root`, relative with /, in byte order. A link or anything but files and folders is an error. */
export function listFiles(root: string, prefix = ''): string[] {
  const found: string[] = [];
  for (const name of readdirSync(join(root, prefix))) {
    const path = prefix + name;
    const stat = lstatSync(join(root, path));
    if (stat.isDirectory()) found.push(...listFiles(root, path + '/'));
    else if (stat.isFile()) found.push(path);
    else throw new Error(`包里只能有文件和目录：${path}`);
  }
  return prefix ? found : found.sort(byBytes);
}

/** SHA-256 of the lines `<sha256>  <path>\n` in byte order of the paths (deploy/release/manifest.ts contentIdOf). */
export function contentIdOf(files: Record<string, string>): string {
  const lines = Object.keys(files)
    .sort(byBytes)
    .map((path) => `${files[path]}  ${path}\n`)
    .join('');
  return createHash('sha256').update(lines).digest('hex');
}

/** Throws unless the files under `root` are exactly build.json, `extra` and the ones it lists, with their SHA-256. */
export function checkTree(root: string, manifest: BuildManifest, extra: string[] = []): void {
  const expected = new Set(Object.keys(manifest.files));
  const problems: string[] = [];
  for (const path of listFiles(root)) {
    if (path === 'build.json' || extra.includes(path)) continue;
    if (!expected.delete(path)) problems.push(`多了 ${path}`);
    else if (sha256File(join(root, path)) !== manifest.files[path]) problems.push(`${path} 和 build.json 不一样`);
  }
  for (const path of expected) problems.push(`少了 ${path}`);
  if (contentIdOf(manifest.files) !== manifest.contentId) problems.push('contentId 和文件对不上');
  if (problems.length) throw new Error(`包里的文件和它的 build.json 不一致：${problems.slice(0, 10).join('；')}`);
}
