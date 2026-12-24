// Builds a Vibench package from a commit in one go (kb/plans/2026-11-13-release-install/release-package.md A5,「逻辑变动」
// deploy/release/): the three stages after each other. GitHub Actions runs them apart, each on its own machine.
//   compile.ts       git archive → install → Web → the two Bun binaries, the device programs → Vibench.app
//   try-programs.ts  the programs for an Intel Mac are tried by Rosetta; when they do not run they are not packed
//   package.ts       signing → build.json → a reproducible, compressed tar and, outside it, release.json and the programs
//   verify.ts        the tar is what release.json says, and what is in it runs
//   tidy.ts          not after a nightly build, only when it is all there: the packages before the last ones are removed
// A stable package has no device programs unless it is asked for them: GitHub makes them once the version is public
// (device-release.ts).
// The Server is in bin/vibench (kb/plans/2026-12-07-runtime-layering/server-on-bun.md B6 C); its migrations and the Web
// stay on disk (M13: sirv cannot read files inside the binary). No Node: an old `vibench upgrade` runs a version's
// db-tools on its Node whenever node/ is there.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { makePublicOutputDirectory } from '../public-artifacts.ts';
import {
  checkDevicesFrom,
  checkTestBreak,
  commitAt,
  compileIn,
  git,
  versionTags,
  type CompileSteps,
  type DevicesFrom,
} from './compile.ts';
import { INTEL, tryPrograms, type Tried } from './try-programs.ts';
import { defaultLocalVersion, listFiles, parseRelease, releaseFileFor, type Channel } from './manifest.ts';
import {
  checkVersion,
  compressionOf,
  newArchive,
  packageRelease,
  placeArchive,
  type BuildResult,
  type PackageOptions,
} from './package.ts';
import { removeOlder, type Tidy } from './tidy.ts';
import { unsignedDevices } from './unsigned.ts';
import { checkRelease } from './verify.ts';

export interface BuildSteps extends CompileSteps {
  /** Throws unless the package at `out` works as `version`. */
  smoke(out: string, version: string): void;
}

export interface BuildOptions extends Pick<
  PackageOptions,
  'out' | 'compression' | 'signIdentity' | 'codesign' | 'now' | 'log'
> {
  /** The git repository to build from. */
  repo: string;
  ref: string;
  /**
   * Default for a local build: <apps/cli/package.json's version in `ref`>-local.<UTC yyyymmddHHMM>, or the patch after
   * that version once it has been released: x.y.z-local is less than x.y.z.
   */
  version?: string;
  channel?: Channel;
  /** Builds a package whose Server (bin/vibench __server) exits at once, marked testOnly in build.json. */
  testBreak?: 'server-start';
  /** Whether the device programs are made too. Default: `none` for a stable package, `local` for any other. */
  devices?: DevicesFrom;
  /** The arch that runs Intel programs; tests give a stand-in. */
  arch?: string;
  /** After a local or stable build, removes the older ones in `out`. Default: all stay. */
  tidy?: Tidy;
}

/** What came of trying the programs for an Intel Mac, said loud when the package goes out without them. */
async function tried(dir: string, options: Pick<BuildOptions, 'arch' | 'codesign' | 'log'>): Promise<Tried | null> {
  if (!existsSync(join(dir, INTEL))) return null;
  const { log = () => {} } = options;
  log('trying the programs for an Intel Mac');
  const intel = await tryPrograms(dir, INTEL, options);
  if (intel.result === 'failed')
    log(`!!! WITHOUT the programs for an Intel Mac (${INTEL}), which do not run: ${intel.reason}`);
  if (intel.result === 'not run') log(`warning: the programs for an Intel Mac were not tried: ${intel.reason}`);
  return intel;
}

/** The package is made by now, so what goes wrong here is only said. */
function tidyAfter(built: string, { out, tidy, log = () => {} }: BuildOptions): void {
  if (!tidy) return;
  try {
    removeOlder(out, { ...tidy, built, log });
  } catch (error) {
    log(`warning: could not remove all older packages in ${out}: ${(error as Error).message}`);
  }
}

/**
 * The command line's version in the commit, read from git like the rest of the build's input: the base of a local
 * build's default version. Only x.y.z, so that the default is <base>-local.<time> and nothing else.
 */
function cliVersionAt(repo: string, sha: string): string {
  const { version } = JSON.parse(git(repo, ['show', `${sha}:apps/cli/package.json`])) as { version?: unknown };
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new Error(
      `apps/cli/package.json of ${sha.slice(0, 12)} has no x.y.z version to base --version on: ${String(version)}`,
    );
  if (!git(repo, ['tag', '--list', 'source/v' + version])) return version;
  const [major, minor, patch] = version.split('.').map(Number);
  return [major, minor, patch! + 1].join('.');
}

export async function buildRelease(
  options: BuildOptions,
  steps: BuildSteps,
): Promise<BuildResult & { intel: Tried | null }> {
  const { repo, channel = 'local', signIdentity, codesign, now = () => new Date(), log = () => {} } = options;
  const { devices: from = channel === 'stable' ? 'none' : 'local' } = options;
  const sha = commitAt(repo, options.ref);
  if (channel !== 'local' && !options.version) throw new Error(`a ${channel} build needs its --version`);
  const version = options.version ?? defaultLocalVersion(cliVersionAt(repo, sha), now());
  checkVersion({ version, channel, signIdentity }, { tags: versionTags(repo, sha), testOnly: !!options.testBreak });
  checkTestBreak(options.testBreak);
  checkDevicesFrom(from);
  const compression = compressionOf({ channel, compression: options.compression });
  const archive = newArchive(options.out, version);

  const scratch = mkdtempSync(join(tmpdir(), 'vibench-release-'));
  try {
    compileIn(scratch, { repo, ref: sha, testBreak: options.testBreak, devices: from, log }, steps);
    const unsigned = join(scratch, 'unsigned');
    const intel = await tried(unsignedDevices(unsigned), options);
    const built = await packageRelease({
      unsigned,
      without: intel?.result === 'failed' ? [INTEL] : [],
      out: join(scratch, 'signed'),
      version,
      channel,
      compression,
      signIdentity,
      codesign,
      appEntitlements: join(scratch, 'source/deploy/release/app/entitlements.plist'),
      now,
      log,
    });

    log('smoke');
    const root = join(scratch, 'smoke');
    mkdirSync(root);
    const { build } = checkRelease(built.archive, parseRelease(readFileSync(built.release, 'utf8')), root);
    steps.smoke(root, version);
    const left = listFiles(root).filter((path) => path !== 'build.json' && !Object.hasOwn(build.files, path));
    if (left.length) throw new Error(`the smoke left files in the package: ${left.join(', ')}`);

    makePublicOutputDirectory(options.out);
    const programs = Object.fromEntries(built.devices.map((file) => [basename(file), file]));
    const devices = placeArchive(built.archive, archive, programs);
    if (channel !== 'nightly') tidyAfter(version, options);
    return { ...built, archive, release: releaseFileFor(archive), devices, intel };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
