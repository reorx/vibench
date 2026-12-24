// Checking a package (spec A5 `verify`): the tar is the one release.json describes, its files are the ones
// build.json lists, the binaries carry the signature build.json records, the device programs next to it are the ones
// its devices.json lists, the Mac ones with that signature too, and, labelled with the release's version the way an
// install labels them, the package runs: the Server's smoke by the package's own bin/vibench, and both binaries'
// --version. The Intel ones' too, where Intel programs run, but that is only reported: they were tried before they
// were packed (try-programs.ts), and by now nothing but a new package could leave them out. Node built-ins only.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  DEVICES_FILE,
  parseDevices,
  platformsOf,
  releasedProblems,
  type DevicePlatform,
  type DeviceProgram,
} from './devices.ts';
import { INTEL, plainEnv, runPacked, type Tried } from './try-programs.ts';
import {
  checkTree,
  isSemver,
  parseBuild,
  parseRelease,
  releaseFileFor,
  sha256File,
  type BuildManifest,
  type ReleaseManifest,
} from './manifest.ts';
import { checkDeviceSignatures, checkSignatures, DEFAULT_CODESIGN } from './sign.ts';

export interface SmokeReport {
  smoke: Record<string, unknown>;
  binaries: Record<string, string>;
}

/**
 * Runs the Server's smoke with the package's bin/vibench (`__server-cli smoke`: it migrates a throwaway database with
 * the package's migrations and starts the Server with the package's Web and binaries) and both binaries' --version.
 * With `binaryVersion` each must report it (they read bin/<name>.version); without, any semantic version (the one
 * compiled in).
 */
export function smokePackage(root: string, version: string, binaryVersion?: string): SmokeReport {
  const smoke = spawnSync(join(root, 'bin/vibench'), ['__server-cli', 'smoke', root, '--version', version], {
    cwd: root,
    encoding: 'utf8',
    env: plainEnv(),
    timeout: 180_000,
  });
  const line = smoke.stdout?.trim().split('\n').at(-1) ?? '';
  let report: Record<string, unknown> | undefined;
  try {
    report = JSON.parse(line);
  } catch {}
  if (smoke.status !== 0 || report?.ok !== true)
    throw new Error(`the smoke failed: ${(smoke.stderr ?? '').trim().split('\n').slice(-5).join('\n') || smoke.error}`);
  const binaries: Record<string, string> = {};
  for (const name of ['vibench', 'vibench-dispatcher']) {
    const run = spawnSync(join(root, 'bin', name), ['--version'], {
      cwd: root,
      encoding: 'utf8',
      env: plainEnv(),
      timeout: 60_000,
    });
    const said = run.stdout?.trim() ?? '';
    if (run.status !== 0 || !isSemver(said))
      throw new Error(`bin/${name} --version: ${run.status} ${said} ${(run.stderr ?? '').trim() || (run.error ?? '')}`);
    if (binaryVersion && said !== binaryVersion)
      throw new Error(`bin/${name} --version says ${said}, its version file ${binaryVersion}`);
    binaries[name] = said;
  }
  return { smoke: report, binaries };
}

/** Writes bin/<name>.version for both binaries, as an install does (one line, the release's version). */
export function labelBinaries(root: string, version: string): void {
  for (const name of ['vibench', 'vibench-dispatcher'])
    writeFileSync(join(root, 'bin', `${name}.version`), `${version}\n`);
}

/** Unpacks a package into `dir`. */
export function unpackRelease(archive: string, dir: string): void {
  const result = spawnSync('tar', ['-xzf', archive, '-C', dir], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`cannot unpack ${archive}: ${result.stderr.trim()}`);
}

/**
 * The tar is the one `release` describes (SHA-256 and size), and what it unpacks to is what its build.json
 * says (files, contentId, platform, the same build and contentId as release.json). Returns both manifests.
 */
export function checkRelease(
  archive: string,
  release: ReleaseManifest,
  root: string,
): { build: BuildManifest; release: ReleaseManifest } {
  if (statSync(archive).size !== release.size)
    throw new Error(`${basename(archive)} is not the size release.json says`);
  if (sha256File(archive) !== release.sha256)
    throw new Error(`${basename(archive)} does not have the SHA-256 release.json says`);
  unpackRelease(archive, root);
  const build = parseBuild(readFileSync(join(root, 'build.json'), 'utf8'));
  if (build.build !== release.build)
    throw new Error(`build.json is of ${build.build}, release.json of ${release.build}`);
  if (build.contentId !== release.contentId) throw new Error('build.json and release.json have different contentId');
  checkTree(root, build);
  return { build, release };
}

/**
 * The programs next to `archive` are the ones the package unpacked at `root` lists. Returns their platforms and who
 * signed the Mac ones.
 */
export function checkDevices(
  archive: string,
  root: string,
  build: BuildManifest,
  version: string,
  codesign = DEFAULT_CODESIGN,
): { platforms: DevicePlatform[]; signatures: Record<string, string> } {
  if (!Object.hasOwn(build.files, DEVICES_FILE)) return { platforms: [], signatures: {} };
  const devices = parseDevices(readFileSync(join(root, DEVICES_FILE), 'utf8'));
  const problems = releasedProblems(devices, dirname(archive), version);
  if (problems.length) throw new Error(`the device programs next to ${basename(archive)}: ${problems.join('; ')}`);
  const platforms = platformsOf(devices);
  const fileOf = (each: DeviceProgram) => join(dirname(archive), each.released(version));
  return { platforms, signatures: checkDeviceSignatures(platforms, fileOf, build.signing, codesign) };
}

export interface VerifyReport {
  ok: true;
  version: string;
  channel: string;
  build: string;
  contentId: string;
  testOnly: boolean;
  files: number;
  /** The platforms there are device programs for. */
  devices: DevicePlatform[];
  /** Who signed the App, the two binaries and the Mac device programs. */
  signatures: Record<string, string>;
  smoke: Record<string, unknown>;
  /** What each of the package's own two says its version is. */
  binaries: Record<string, string>;
  /** Whether the programs for an Intel Mac say theirs. Null: the package has none. */
  intel: Tried | null;
}

/** Everything above, in a throwaway folder. `release` defaults to the release.json next to the tar. */
export async function verifyRelease(
  archive: string,
  options: { release?: string; codesign?: string; arch?: string } = {},
): Promise<VerifyReport> {
  const release = parseRelease(readFileSync(options.release ?? releaseFileFor(archive), 'utf8'));
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-verify-')));
  const root = join(scratch, 'package');
  mkdirSync(root);
  try {
    const { build } = checkRelease(archive, release, root);
    const devices = checkDevices(archive, root, build, release.version, options.codesign);
    // Older archives have no app/ at all. Never accept a partial bundle.
    if (Object.keys(build.files).some((file) => file.startsWith('app/'))) {
      const contents = join(root, 'app/Vibench.app/Contents');
      if (!statSync(join(contents, 'Info.plist')).isFile() || !(statSync(join(contents, 'MacOS/Vibench')).mode & 0o111))
        throw new Error('Invalid Vibench.app bundle');
    }
    const signatures = checkSignatures(root, build.signing, options.codesign ?? DEFAULT_CODESIGN);
    labelBinaries(root, release.version);
    const { smoke, binaries } = smokePackage(root, release.version, release.version);
    const released = (each: DeviceProgram) => join(dirname(archive), each.released(release.version));
    const intel = devices.platforms.includes(INTEL)
      ? await runPacked(released, release.version, join(scratch, 'devices'), options.arch)
      : null;
    return {
      ok: true,
      version: release.version,
      channel: release.channel,
      build: build.build,
      contentId: build.contentId,
      testOnly: build.testOnly === true,
      files: Object.keys(build.files).length + 1,
      devices: devices.platforms,
      signatures: { ...signatures, ...devices.signatures },
      smoke,
      binaries,
      intel,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
