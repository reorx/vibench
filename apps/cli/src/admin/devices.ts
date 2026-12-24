// The device programs that come with a package built on this Mac (kb/plans/2026-12-22-device-pack.md, D4): the
// Dispatcher and the command line for the devices of another platform, next to the tar. `vibench upgrade --from` puts
// them in device-binaries/<version>/<platform>/, where the Server takes them from (VIBENCH_DEVICE_BINARIES_DIR). A
// released version has them on GitHub instead, and its Server sends the devices there. The names and the check of
// devices.json are a copy of deploy/release/devices.ts, for the reason package.ts gives; test/admin/devices.test.ts
// holds the two together.
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { sha256File, type OpenedPackage, type PackageSource } from './package.ts';

/** In devices.json → its file in the platform's folder, and what its name next to a package starts with. */
const PROGRAMS = {
  dispatcher: { file: 'vibench-dispatcher', released: 'vibench-dispatcher' },
  cli: { file: 'vibench', released: 'vibench-cli' },
} as const;
type Program = keyof typeof PROGRAMS;
const programs = Object.keys(PROGRAMS) as Program[];

const DEVICES_FILE = 'devices.json';

interface DevicesManifest {
  schema: 1;
  /** Also platforms this version does not know: they are only a folder here. */
  platforms: Record<string, Record<Program, { sha256: string; size: number }>>;
}

export function parseDevices(text: string, what = DEVICES_FILE): DevicesManifest {
  const fail = (problem: string): never => {
    throw new Error(`${what}：${problem}`);
  };
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  const value: unknown = JSON.parse(text);
  if (!object(value) || value.schema !== 1) return fail('格式版本不是 1');
  if (!object(value.platforms) || !Object.keys(value.platforms).length) return fail('platforms');
  for (const [platform, listed] of Object.entries(value.platforms)) {
    if (!/^[a-z0-9]+-[a-z0-9]+$/.test(platform)) fail(`平台 ${platform}`);
    if (!object(listed) || Object.keys(listed).sort().join() !== [...programs].sort().join()) return fail(platform);
    for (const program of programs) {
      const { sha256, size } = (listed[program] ?? {}) as Record<string, unknown>;
      if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) fail(`${platform} ${program} 的 sha256`);
      if (!Number.isSafeInteger(size) || (size as number) <= 0) fail(`${platform} ${program} 的 size`);
    }
  }
  return value as unknown as DevicesManifest;
}

/**
 * Copies the programs next to the package into `dir`, each checked against the package's devices.json, and returns
 * their platforms. None there: `dir` is not made. Throws with the reason; `dir` may be left half-made.
 */
export function takeDevices(
  source: PackageSource,
  { build, release, dir: root }: OpenedPackage,
  dir: string,
): string[] {
  const from = dirname(source.archive);
  const there = new Set(readdirSync(from));
  const starts = programs.map((program) => `${PROGRAMS[program].released}-${release.version}-`);
  // Not even read without one, so that a later devices.json does not stop an upgrade that has no use for it.
  if (!Object.hasOwn(build.files, DEVICES_FILE) || ![...there].some((name) => starts.some((s) => name.startsWith(s))))
    return [];
  const { platforms } = parseDevices(readFileSync(join(root, DEVICES_FILE), 'utf8'), `包里的 ${DEVICES_FILE}`);
  const taken: string[] = [];
  for (const [platform, listed] of Object.entries(platforms)) {
    const files = programs.map((program) => ({
      name: `${PROGRAMS[program].released}-${release.version}-${platform}`,
      to: join(dir, platform, PROGRAMS[program].file),
      ...listed[program],
    }));
    const missing = files.filter(({ name }) => !there.has(name)).map(({ name }) => name);
    if (missing.length === files.length) continue;
    if (missing.length)
      throw new Error(
        `包旁边 ${platform} 的设备程序不全，少了 ${missing.join('、')}：把它也放到包旁边，或者把 ${platform} 的都拿走`,
      );
    mkdirSync(join(dir, platform), { recursive: true });
    for (const { name, to, sha256, size } of files) {
      copyFileSync(join(from, name), to, constants.COPYFILE_FICLONE);
      // The copy is what a device gets, so that is what is checked.
      if (statSync(to).size !== size || sha256File(to) !== sha256)
        throw new Error(
          `包旁边的 ${name} 大小或 SHA-256 和包里 ${DEVICES_FILE} 说的不一样：没复制完，或者不是这个包的。重新复制它，或者把 ${platform} 的都拿走`,
        );
      chmodSync(to, 0o755);
    }
    taken.push(platform);
  }
  return taken;
}

/** Makes what takeDevices left in `dir` the programs at `target`; their platforms. Nothing in `dir`: what is at `target` stays. */
export function placeDevices(dir: string, target: string): string[] {
  if (!existsSync(dir)) return [];
  rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  renameSync(dir, target);
  return readdirSync(target).sort();
}

/** Removes the programs of the versions that are not in `versions` any more. Returns `device-binaries/<version>` for each. */
export function pruneDevices(deviceBinaries: string, versions: string): string[] {
  if (!existsSync(deviceBinaries)) return [];
  const gone = readdirSync(deviceBinaries).filter((name) => !name.startsWith('.') && !existsSync(join(versions, name)));
  for (const name of gone) rmSync(join(deviceBinaries, name), { recursive: true, force: true });
  return gone.map((name) => `device-binaries/${name}`);
}
