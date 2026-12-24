// The second stage of a package: signing the compiled files (unsigned.ts), writing build.json, and packing a
// reproducible tar with its release.json. The device programs go next to it, the ones for a Mac signed too, with their
// SHA-256 in the package's devices.json (devices.ts). This is the only stage that needs the Developer ID certificate,
// so it uses Node's built-ins and Apple's codesign, tar and python3 in /usr/bin and nothing else: no dependency, no
// git, and no program that was compiled is run (kb/docs/deployment.md「构建发布包」).
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { makePublicOutputDirectory } from '../public-artifacts.ts';
import {
  checkCompiled,
  describeDevices,
  DEVICE_PLATFORMS,
  devicePrograms,
  DEVICES_FILE,
  platformsOf,
  type DevicePlatform,
} from './devices.ts';
import {
  archiveName,
  CHANNELS,
  contentIdOf,
  hashFiles,
  isSemver,
  listFiles,
  releaseFileFor,
  sha256File,
  type BuildManifest,
  type Channel,
  type ReleaseManifest,
} from './manifest.ts';
import { signBinaries, signDevices } from './sign.ts';
import { checkUnsigned, readUnsigned, unsignedDevices, unsignedPackage } from './unsigned.ts';

/**
 * Every reader is macOS's tar, which finds out by itself: the name ends in .tar.gz either way, the only one the
 * installed versions of `vibench upgrade` take.
 */
const COMPRESSIONS = ['gzip', 'xz'] as const;
export type Compression = (typeof COMPRESSIONS)[number];

export interface PackageOptions {
  /** The folder the compile stage made. It stays as it is. */
  unsigned: string;
  /** The folder the tar and release.json go to. */
  out: string;
  version: string;
  channel: Channel;
  /** Default: xz for a package that is published, gzip for a local one, which nobody downloads. */
  compression?: Compression;
  /**
   * Signs the App, the two binaries and the Mac device programs with this identity (VIBENCH_CODESIGN_IDENTITY);
   * without it they are ad-hoc.
   */
  signIdentity?: string;
  /** The platforms whose device programs were compiled and do not go out with this package. */
  without?: readonly string[];
  /** The codesign to run; tests give a fake one. */
  codesign?: string;
  /** Default: the one next to this file. */
  appEntitlements?: string;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface BuildResult {
  archive: string;
  release: string;
  /** The device programs next to the archive. */
  devices: string[];
  /** The platforms of `without` there were programs for. */
  leftOut: DevicePlatform[];
  version: string;
  channel: Channel;
  compression: Compression;
  build: string;
  contentId: string;
  sha256: string;
  size: number;
  signed: string | null;
  testOnly: boolean;
}

/** What a package may be called, given what is known of its commit. Checked before any work. */
export function checkVersion(
  { version, channel, signIdentity }: Pick<PackageOptions, 'version' | 'channel' | 'signIdentity'>,
  commit: { tags: string[]; testOnly?: boolean },
): void {
  if (!CHANNELS.includes(channel)) throw new Error(`--channel must be local, nightly or stable: ${channel}`);
  if (channel !== 'local' && !signIdentity)
    throw new Error(`a ${channel} build is published: set VIBENCH_CODESIGN_IDENTITY to sign it`);
  if (!isSemver(version)) throw new Error(`--version must be a semantic version (semver.org): ${version}`);
  if (channel !== 'stable') return;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`a stable --version is X.Y.Z: ${version}`);
  if (commit.testOnly) throw new Error('a stable build cannot have a --test-break');
  // Built from the public commit, or before there is one from its private source, which `prepare` tagged.
  if (!commit.tags.includes('v' + version) && !commit.tags.includes('source/v' + version))
    throw new Error(`a stable build is made from its tag: neither v${version} nor source/v${version} is on this commit`);
}

/** Checked before any work: a name that is no platform would leave nothing out. */
function checkWithout(platforms: readonly string[]): void {
  const unknown = platforms.filter((platform) => !(DEVICE_PLATFORMS as readonly string[]).includes(platform));
  if (unknown.length)
    throw new Error(`--without must be one of ${DEVICE_PLATFORMS.join(', ')}: ${unknown.join(', ')}`);
}

/** Checked before any work. */
export function compressionOf({ channel, compression }: Pick<PackageOptions, 'channel' | 'compression'>): Compression {
  if (compression && !COMPRESSIONS.includes(compression))
    throw new Error(`--compression must be gzip or xz: ${compression}`);
  return compression ?? (channel === 'local' ? 'gzip' : 'xz');
}

/** Where a package goes in `out`. Throws when one of that version is there already, or a device program of it. */
export function newArchive(out: string, version: string): string {
  const archive = join(out, archiveName(version));
  const programs = devicePrograms(DEVICE_PLATFORMS).map((each) => join(out, each.released(version)));
  for (const path of [archive, releaseFileFor(archive), ...programs])
    if (existsSync(path)) throw new Error(`${path} is already there: build another --version, or remove it first`);
  return archive;
}

/**
 * Puts a finished tar at `archive` with its release.json and the device programs (name → file) next to it. The tar
 * comes last: when it is there, all of them are, and when one fails, none is left.
 */
export function placeArchive(from: string, archive: string, programs: Record<string, string>): string[] {
  const partial = `${archive}.partial`;
  const placed: string[] = [];
  const place = (source: string, target: string) => {
    copyFileSync(source, target, constants.COPYFILE_FICLONE);
    placed.push(target);
    chmodSync(target, 0o644);
  };
  try {
    for (const [name, file] of Object.entries(programs)) place(file, join(dirname(archive), name));
    const devices = [...placed];
    place(releaseFileFor(from), releaseFileFor(archive));
    place(from, partial);
    renameSync(partial, archive);
    return devices;
  } catch (error) {
    for (const file of placed) rmSync(file, { force: true });
    throw error;
  }
}

const MiB = 1024 * 1024;

/**
 * How far back xz has to look to write bin/vibench-dispatcher as what differs from bin/vibench before it: both have
 * the same Bun in them. Whoever unpacks needs that much memory, so there is an end to it. `paths` are for the error.
 */
export function dictionaryMiB(sizes: number[], paths: string[] = []): number {
  const largest = Math.max(0, ...sizes);
  const dictionary = 2 ** Math.ceil(Math.log2(largest / MiB + 16));
  if (dictionary <= 512) return dictionary;
  const file = paths[sizes.indexOf(largest)] ?? 'the largest file';
  throw new Error(
    `${file} has ${Math.ceil(largest / MiB)} MiB: to compress it with xz takes a dictionary of more than 512 MiB`,
  );
}

/** Compresses `tar`, which has files of these `sizes`, into `archive`. */
export async function compress(
  tar: string,
  archive: string,
  compression: Compression,
  sizes: number[],
  python = '/usr/bin/python3',
): Promise<void> {
  if (compression === 'gzip') return pipeline(createReadStream(tar), createGzip(), createWriteStream(archive));
  const run = (...args: string[]) => spawnSync(python, ['-I', ...args], { encoding: 'utf8' });
  // Without the command line tools, /usr/bin/python3 only offers to install them.
  const found = run('-c', 'import lzma');
  if (found.status !== 0)
    throw new Error(
      `xz needs ${python} and its lzma module, which come with Xcode's command line tools: ` +
        `xcode-select --install\n${found.stderr || (found.error ?? '')}`,
    );
  const result = run(join(import.meta.dirname, 'xz.py'), tar, archive, String(dictionaryMiB(sizes)));
  if (result.status !== 0) throw new Error(`xz failed: ${result.stderr || (result.error ?? result.signal)}`);
}

/** Same modes and times for the same content, so that the same tree makes the same tar. */
function normalize(root: string, time: number): void {
  for (const path of listFiles(root)) {
    const file = join(root, path);
    chmodSync(file, statSync(file).mode & 0o111 ? 0o755 : 0o644);
    utimesSync(file, time, time);
  }
}

/**
 * The compressed tar of exactly `paths` under `root`, the same bytes for the same files: ustar, in the given order, no
 * owner names or extended attributes (no com.apple.* either), times as normalize() left them, and no name or time in
 * the header of gzip; xz has none.
 */
async function pack(
  root: string,
  paths: string[],
  archive: string,
  scratch: string,
  compression: Compression,
): Promise<void> {
  const sizes = paths.map((path) => statSync(join(root, path)).size);
  // Asked here too, where a file that is too big has a name.
  if (compression === 'xz') dictionaryMiB(sizes, paths);
  const list = join(scratch, 'files.txt');
  writeFileSync(list, paths.join('\n') + '\n');
  const tar = join(scratch, 'package.tar');
  const args = [
    '-c',
    '--format',
    'ustar',
    '--no-recursion',
    '--no-xattrs',
    '--no-acls',
    '--no-fflags',
    '--no-mac-metadata',
    '--uid',
    '0',
    '--gid',
    '0',
    '--uname',
    'root',
    '--gname',
    'wheel',
    '-f',
    tar,
    '-C',
    root,
    '-T',
    list,
  ];
  const env = { ...process.env, COPYFILE_DISABLE: '1' };
  const result = spawnSync('/usr/bin/tar', args, { encoding: 'utf8', env });
  if (result.status !== 0) throw new Error(`tar failed: ${result.stderr || result.error}`);
  await compress(tar, archive, compression, sizes);
}

export async function packageRelease(options: PackageOptions): Promise<BuildResult> {
  const { version, channel, without = [], log = () => {}, now = () => new Date() } = options;
  const compression = compressionOf(options);
  checkWithout(without);
  const unsigned = readUnsigned(options.unsigned);
  checkVersion(options, unsigned);
  const target = newArchive(options.out, version);

  const scratch = mkdtempSync(join(tmpdir(), 'vibench-package-'));
  try {
    const stage = join(scratch, 'package');
    cpSync(unsignedPackage(options.unsigned), stage, { recursive: true, mode: constants.COPYFILE_FICLONE });
    checkUnsigned(stage, unsigned);
    const devicesDir = join(scratch, 'devices');
    if (existsSync(unsignedDevices(options.unsigned)))
      cpSync(unsignedDevices(options.unsigned), devicesDir, { recursive: true, mode: constants.COPYFILE_FICLONE });
    checkCompiled(unsigned.devices, devicesDir);
    const compiled = platformsOf(unsigned.devices);
    const platforms = compiled.filter((platform) => !without.includes(platform));
    for (const path of Object.keys(unsigned.files))
      chmodSync(join(stage, path), unsigned.executables.includes(path) ? 0o755 : 0o644);
    // Before the files are hashed: build.json lists the signed bytes, and devices.json does.
    log('signing');
    const signing = signBinaries(stage, options.signIdentity, {
      codesign: options.codesign,
      log,
      appEntitlements: options.appEntitlements,
    });
    signDevices(devicesDir, platforms, options.signIdentity, signing, { codesign: options.codesign, log });
    if (platforms.length) {
      const devices = describeDevices(devicesDir, platforms);
      writeFileSync(join(stage, DEVICES_FILE), JSON.stringify(devices, null, 2) + '\n', { mode: 0o644 });
    }

    const files = hashFiles(stage);
    const manifest: BuildManifest = {
      schema: 1,
      build: unsigned.build,
      builtAt: now().toISOString(),
      contentId: contentIdOf(files),
      platform: unsigned.platform,
      apiVersion: unsigned.apiVersion,
      tunnelVersion: unsigned.tunnelVersion,
      protocolVersion: unsigned.protocolVersion,
      migrations: unsigned.migrations,
      ...(unsigned.deviceMigrations !== undefined && { deviceMigrations: unsigned.deviceMigrations }),
      signing,
      files,
      ...(unsigned.testOnly ? { testOnly: true as const } : {}),
    };
    writeFileSync(join(stage, 'build.json'), JSON.stringify(manifest, null, 2) + '\n');
    normalize(stage, unsigned.committedAt);

    log(`packing with ${compression}`);
    const archive = join(scratch, archiveName(version));
    await pack(stage, ['build.json', ...Object.keys(files)], archive, scratch, compression);
    const release: ReleaseManifest = {
      schema: 1,
      version,
      channel,
      build: unsigned.build,
      contentId: manifest.contentId,
      archive: archiveName(version),
      sha256: sha256File(archive),
      apiVersion: manifest.apiVersion,
      tunnelVersion: manifest.tunnelVersion,
      size: statSync(archive).size,
      createdAt: now().toISOString(),
    };
    writeFileSync(releaseFileFor(archive), JSON.stringify(release, null, 2) + '\n');
    makePublicOutputDirectory(options.out);
    const programs = devicePrograms(platforms).map((each) => [each.released(version), join(devicesDir, each.path)]);
    const devices = placeArchive(archive, target, Object.fromEntries(programs));
    return {
      archive: target,
      release: releaseFileFor(target),
      devices,
      leftOut: compiled.filter((platform) => without.includes(platform)),
      version,
      channel,
      compression,
      build: unsigned.build,
      contentId: manifest.contentId,
      sha256: release.sha256,
      size: release.size,
      signed: signing?.identity ?? null,
      testOnly: !!unsigned.testOnly,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
