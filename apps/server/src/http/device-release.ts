import type { DevicePlatform } from '@vibench/protocol';
import { z } from 'zod';
import { NotRead, type PublicFiles } from '../domain/public-files.ts';

// The programs GitHub Actions attached to a release that was public already (.github/workflows/devices.yml, plan
// kb/plans/2026-12-24-continuous-release/device-programs.md). Next to the two programs of a platform is a file with
// their checksums. It is attached last: when it is there, the platform is complete.

export const listedProgram = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
});
const programs = z.object({ dispatcher: listedProgram, cli: listedProgram });
const attached = z.object({ schema: z.literal(1), version: z.string(), platform: z.string(), programs });

export type Released =
  | { state: 'ready'; programs: z.output<typeof programs> }
  /** The release has no such file: not yet, or it never will. */
  | { state: 'pending' }
  /** Nobody knows: GitHub did not answer, or not with a file. */
  | { state: 'unreachable'; reason: string }
  /** What is there is not about these programs. */
  | { state: 'refused'; reason: string };

/** Never throws: every way it can end is a state. */
async function read({ devices }: Reads, version: string, platform: DevicePlatform): Promise<Released> {
  try {
    const file = await devices(version, platform);
    return file === null ? { state: 'pending' } : check(file, version, platform);
  } catch (error) {
    if (error instanceof RangeError) return { state: 'refused', reason: error.message };
    // The runtime's own words stay here: this goes to anybody who can reach the host.
    return { state: 'unreachable', reason: error instanceof NotRead ? error.message : '没有连上' };
  }
}

function check(file: string, version: string, platform: DevicePlatform): Released {
  const found = z.preprocess(parse, attached).safeParse(file);
  if (!found.success) return { state: 'refused', reason: '格式不对' };
  const { data } = found;
  if (data.version !== version || data.platform !== platform)
    return { state: 'refused', reason: `写的是 ${data.version} 的 ${data.platform}` };
  return { state: 'ready', programs: data.programs };
}

function parse(file: unknown): unknown {
  try {
    return JSON.parse(String(file));
  } catch {
    return undefined;
  }
}

type Reads = Pick<PublicFiles, 'devices'>;
export type ReleasedPrograms = (version: string, platform: DevicePlatform) => Promise<Released>;

/**
 * What the release of a version has for a platform, asked for once however many devices want it. An answer that will not
 * change is kept: the release's files are never replaced.
 */
export function releasedPrograms(files: Reads): ReleasedPrograms {
  const known = new Map<string, Promise<Released>>();
  return async (version, platform) => {
    const key = `${version} ${platform}`;
    const asked = known.get(key) ?? read(files, version, platform);
    known.set(key, asked);
    const released = await asked;
    if (released.state !== 'ready' && known.get(key) === asked) known.delete(key);
    return released;
  };
}
