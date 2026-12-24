// The device programs of a version (kb/plans/2026-12-22-device-pack.md): the Dispatcher and the command line for a
// device of another platform than the host's. They are no part of the package. They lie next to it, not packed, under
// the names a Release has them by, and devices.json in the package's root says what each has to be: the Server
// (apps/server/src/http/device-programs.ts) and `vibench upgrade` (apps/cli/src/admin/devices.ts) go by that.
// Node built-ins only.
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { listFiles, sha256File } from './manifest.ts';

/** With the host's PLATFORM, the DEVICE_PLATFORMS of packages/protocol. */
export const DEVICE_PLATFORMS = ['darwin-x64', 'linux-x64', 'linux-arm64'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/** `file` is what a program is called in its platform's folder, `released` what its name next to a package starts with. */
const PROGRAMS = {
  dispatcher: { app: 'dispatcher', file: 'vibench-dispatcher', released: 'vibench-dispatcher' },
  cli: { app: 'cli', file: 'vibench', released: 'vibench-cli' },
} as const;
type Program = keyof typeof PROGRAMS;
const programs = Object.keys(PROGRAMS) as Program[];

/** In the package's root, and like every other file of it in build.json. */
export const DEVICES_FILE = 'devices.json';

export interface DevicesManifest {
  schema: 1;
  platforms: Partial<Record<DevicePlatform, Record<Program, { sha256: string; size: number }>>>;
}

/** One program: where the build leaves it, where it is among the compiled ones, and what it is called next to a package. */
export interface DeviceProgram {
  platform: DevicePlatform;
  program: Program;
  /** In the source after apps/<app>'s script build:<platform>. */
  built: string;
  /** Under the folder of the compiled ones. */
  path: string;
  released(version: string): string;
}

export function devicePrograms(platforms: readonly DevicePlatform[]): DeviceProgram[] {
  return platforms.flatMap((platform) =>
    programs.map((program) => {
      const { app, file, released } = PROGRAMS[program];
      const path = `${platform}/${file}`;
      return {
        platform,
        program,
        built: `apps/${app}/dist/${path}`,
        path,
        released: (version: string) => `${released}-${version}-${platform}`,
      };
    }),
  );
}

export const platformsOf = (devices: DevicesManifest | undefined): DevicePlatform[] =>
  DEVICE_PLATFORMS.filter((platform) => devices?.platforms[platform]);

/** The ones for a Mac, which the package stage signs (sign.ts). A Linux one is released as it was compiled. */
export const macPrograms = (platforms: readonly DevicePlatform[]): DeviceProgram[] =>
  devicePrograms(platforms.filter((platform) => platform.startsWith('darwin-')));

/** The files next to the package of `version`, by name. */
export function deviceFiles(devices: DevicesManifest | undefined, version: string): string[] {
  return devicePrograms(platformsOf(devices)).map((each) => each.released(version));
}

/** The file with the checksums of one platform's programs that GitHub made (device-release.ts). */
export const checksumsName = (version: string, platform: DevicePlatform) =>
  `vibench-devices-${version}-${platform}.json`;

/** What a Release has of one platform: the two programs, and last the file that makes them count. */
export function attachedFiles(version: string, platform: DevicePlatform): { programs: string[]; checksums: string } {
  const programs = devicePrograms([platform]).map((each) => each.released(version));
  return { programs, checksums: checksumsName(version, platform) };
}

/** Every file that can come to a Release after it is public. */
export const attachedLater = (version: string): string[] =>
  DEVICE_PLATFORMS.flatMap((platform) => {
    const { programs, checksums } = attachedFiles(version, platform);
    return [...programs, checksums];
  });

/**
 * What the header of a program begins with, by offset: 64-bit and little-endian. A Mach-O with more than one
 * processor's code (universal) begins with something else.
 */
const elf = (machine: number): Header => [
  [0, Buffer.from('\x7fELF\x02\x01', 'latin1')],
  [18, uint(machine, 2)], // e_machine (elf.h)
];
const machO = (cpu: number): Header => [
  [0, uint(0xfeedfacf, 4)],
  [4, uint(cpu, 4)], // cputype (mach/machine.h)
  [12, uint(2, 4)], // filetype: MH_EXECUTE (mach-o/loader.h)
];
type Header = [offset: number, bytes: Buffer][];
function uint(value: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  bytes.writeUIntLE(value, 0, length);
  return bytes;
}
const HEADERS: Record<DevicePlatform, Header> = {
  'darwin-x64': machO(0x01000007),
  'linux-x64': elf(62),
  'linux-arm64': elf(183),
};

/** Goes by the file's header: it cannot be run here, and an artifact drops its modes. */
function isExecutableOf(file: string, platform: DevicePlatform): boolean {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    if (readSync(fd, header) < header.length) return false;
  } finally {
    closeSync(fd);
  }
  return HEADERS[platform].every(([offset, bytes]) =>
    header.subarray(offset, offset + bytes.length).equals(bytes),
  );
}

/** devices.json for the programs in `dir`, which are all there; `name` is what each is called in it. */
export function describeDevices(
  dir: string,
  platforms: readonly DevicePlatform[],
  name: (each: DeviceProgram) => string = (each) => each.path,
): DevicesManifest {
  const devices: DevicesManifest = { schema: 1, platforms: {} };
  for (const each of devicePrograms(platforms)) {
    const { platform, program } = each;
    const file = join(dir, name(each));
    if (!isExecutableOf(file, platform)) throw new Error(`${name(each)} is not a program for ${platform}`);
    const described = { sha256: sha256File(file), size: statSync(file).size };
    devices.platforms[platform] = { ...devices.platforms[platform]!, [program]: described };
  }
  return devices;
}

export function parseDevices(text: string, what = DEVICES_FILE): DevicesManifest {
  return asDevices(JSON.parse(text), what);
}

export function asDevices(value: unknown, what: string): DevicesManifest {
  const fail = (problem: string): never => {
    throw new Error(`${what}: ${problem}`);
  };
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  if (!object(value) || value.schema !== 1) return fail('schema is not 1');
  if (!object(value.platforms) || !Object.keys(value.platforms).length) return fail('platforms');
  for (const [platform, listed] of Object.entries(value.platforms)) {
    if (!(DEVICE_PLATFORMS as readonly string[]).includes(platform)) fail(`unknown platform ${platform}`);
    if (!object(listed) || Object.keys(listed).sort().join() !== [...programs].sort().join())
      return fail(`${platform} does not have exactly ${programs.join(' and ')}`);
    for (const program of programs) {
      const { sha256, size } = (listed[program] ?? {}) as Record<string, unknown>;
      if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) fail(`${platform} ${program}: sha256`);
      if (!Number.isSafeInteger(size) || (size as number) <= 0) fail(`${platform} ${program}: size`);
    }
  }
  return value as unknown as DevicesManifest;
}

/** What is wrong with the programs `devices` lists; `name` is what each is called in `dir`. */
function problems(
  devices: DevicesManifest | undefined,
  dir: string,
  name: (each: DeviceProgram) => string,
  what = DEVICES_FILE,
): string[] {
  return devicePrograms(platformsOf(devices)).flatMap((each) => {
    const file = join(dir, name(each));
    const { sha256, size } = devices!.platforms[each.platform]![each.program];
    if (!existsSync(file)) return [`missing ${name(each)}`];
    if (statSync(file).size !== size || sha256File(file) !== sha256)
      return [`${name(each)} is not the one in ${what}`];
    return isExecutableOf(file, each.platform) ? [] : [`${name(each)} is not a program for ${each.platform}`];
  });
}

/** What is wrong with the programs next to a package of `version`, in its folder. `what` lists them. */
export function releasedProblems(devices: DevicesManifest, dir: string, version: string, what?: string): string[] {
  return problems(devices, dir, (each) => each.released(version), what);
}

/** Throws unless the files in `dir` are exactly the programs that were compiled. */
export function checkCompiled(devices: DevicesManifest | undefined, dir: string): void {
  const expected = devicePrograms(platformsOf(devices)).map((each) => each.path);
  const found = existsSync(dir) ? listFiles(dir) : [];
  const extra = found.filter((path) => !expected.includes(path)).map((path) => `extra file ${path}`);
  const wrong = [...problems(devices, dir, (each) => each.path), ...extra];
  if (wrong.length) throw new Error(`the device programs are not the compiled ones: ${wrong.join('; ')}`);
}
