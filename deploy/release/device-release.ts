// The two programs of one platform on their own, for a version that is public already
// (kb/plans/2026-12-24-continuous-release/device-programs.md). GitHub makes them once the Release is public
// (.github/workflows/devices.yml), every platform on a machine of its own:
//   buildDevice   compile.ts → try-programs.ts, from the version's tag: a folder with the two programs under the names
//                 the Release has them by, and the file with their checksums
//   signDevice    an Intel Mac's, where the certificate is; runs neither of them
//   attach-device.ts  the folder → the Release, the checksums last: once they are there, the platform is complete
// Node built-ins only.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileDevice, type CompileSteps } from './compile.ts';
import {
  asDevices,
  attachedFiles,
  checksumsName,
  describeDevices,
  DEVICE_PLATFORMS,
  devicePrograms,
  macPrograms,
  releasedProblems,
  type DevicePlatform,
  type DevicesManifest,
} from './devices.ts';
import { isSemver } from './manifest.ts';
import { signAlone } from './sign.ts';
import { tryPrograms } from './try-programs.ts';

/** The file with the checksums. The Server of a host reads it (apps/server/src/http/device-release.ts). */
export interface DeviceRelease {
  schema: 1;
  version: string;
  platform: DevicePlatform;
  /** The commit they are from. */
  build: string;
  programs: NonNullable<DevicesManifest['platforms'][DevicePlatform]>;
  /** Only between the two machines of a Mac's: such programs are never attached. */
  unsigned?: true;
}

/** Writes the checksums of the two programs that are in `dir` under their released names. */
function describe(dir: string, facts: Pick<DeviceRelease, 'version' | 'platform' | 'build' | 'unsigned'>): void {
  const { version, platform } = facts;
  const programs = describeDevices(dir, [platform], (each) => each.released(version)).platforms[platform]!;
  const { unsigned, ...rest } = facts;
  const file: DeviceRelease = { schema: 1, ...rest, programs, ...(unsigned ? { unsigned } : {}) };
  writeFileSync(join(dir, checksumsName(version, platform)), JSON.stringify(file, null, 2) + '\n');
}

/** What the folder is of. Throws unless exactly the files of one platform are in it, and they are the described ones. */
export function readDevice(dir: string): DeviceRelease {
  const names = readdirSync(dir);
  const [name, another] = names.filter((each) => /^vibench-devices-.*\.json$/.test(each));
  if (!name || another) throw new Error(`${dir} does not have exactly one vibench-devices-….json`);
  const file = JSON.parse(readFileSync(join(dir, name), 'utf8')) as DeviceRelease;
  const { schema, version, platform, build, programs } = file;
  const devices = asDevices({ schema, platforms: { [platform]: programs } }, name);
  if (typeof version !== 'string' || !isSemver(version) || name !== checksumsName(version, platform))
    throw new Error(`${name} is not the checksums of ${version} for ${platform}`);
  if (!/^[a-f0-9]{40}$/.test(build)) throw new Error(`${name}: build`);
  const own = attachedFiles(version, platform);
  const extra = names.filter((each) => each !== name && !own.programs.includes(each)).map((each) => `extra file ${each}`);
  const wrong = [...releasedProblems(devices, dir, version, name), ...extra];
  if (wrong.length) throw new Error(wrong.join('; '));
  return file;
}

export interface DeviceBuildOptions {
  /** The git repository to build from. */
  repo: string;
  /** Default: the tag of `version`. */
  ref?: string;
  version: string;
  platform: string;
  /** Where the files go: a folder that is empty or not there. */
  out: string;
  /** What runs and what signs the programs to try them; tests give stand-ins. */
  arch?: string;
  codesign?: string;
  log?: (line: string) => void;
}

export interface DeviceBuild {
  version: string;
  platform: DevicePlatform;
  build: string;
  out: string;
}

/** Makes the programs on a machine of their platform. What does not run there leaves nothing in `out`. */
export async function buildDevice(
  options: DeviceBuildOptions,
  steps: Pick<CompileSteps, 'install' | 'devices'>,
): Promise<DeviceBuild> {
  const { repo, version, out, arch, codesign, log = () => {} } = options;
  const platform = DEVICE_PLATFORMS.find((known) => known === options.platform);
  if (!platform) throw new Error(`the platform must be one of ${DEVICE_PLATFORMS.join(', ')}: ${options.platform}`);
  if (!isSemver(version)) throw new Error(`--version is not a semantic version: ${version}`);
  if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty: give another --out`);
  const scratch = mkdtempSync(join(tmpdir(), 'vibench-device-'));
  try {
    const build = compileDevice(scratch, { repo, ref: options.ref ?? 'v' + version, platform, log }, steps);
    const compiled = join(scratch, 'devices');
    log('trying them');
    const tried = await tryPrograms(compiled, platform, { arch, codesign });
    if (tried.result !== 'passed') throw new Error(`the programs for ${platform}: ${tried.result}, ${tried.reason}`);
    const ready = join(scratch, 'ready');
    mkdirSync(ready);
    for (const each of devicePrograms([platform])) cpSync(join(compiled, each.path), join(ready, each.released(version)));
    describe(ready, { version, platform, build, ...(macPrograms([platform]).length ? { unsigned: true } : {}) });
    cpSync(ready, out, { recursive: true });
    return { version, platform, build, out };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Signs what buildDevice left in `dir`, in place, and describes it again. */
export function signDevice(
  dir: string,
  options: { signIdentity?: string; codesign?: string; log?: (line: string) => void },
): DeviceBuild {
  const { version, platform, build, unsigned } = readDevice(dir);
  if (!unsigned) throw new Error(`the programs for ${platform} in ${dir} are not waiting for a signature`);
  const { signIdentity } = options;
  if (!signIdentity) throw new Error('VIBENCH_CODESIGN_IDENTITY is not set: these programs need a Developer ID');
  signAlone(macPrograms([platform]), (each) => join(dir, each.released(version)), signIdentity, options);
  describe(dir, { version, platform, build });
  return { version, platform, build, out: dir };
}
