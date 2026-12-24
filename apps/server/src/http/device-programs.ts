import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEVICE_PLATFORMS, type DevicePlatform } from '@vibench/protocol';
import { z } from 'zod';
import type { Config } from '../config.ts';
import { AppError } from '../errors.ts';
import { binaryResponse } from './binary-download.ts';
import { listedProgram, type ReleasedPrograms } from './device-release.ts';

// The dispatcher and the command line for a device of another platform than the host's
// (kb/plans/2026-12-22-device-pack.md, D3). The host sends the file when it has it, which only a locally built
// package or a checkout does; a stable release redirects to the file GitHub has, once it is there: GitHub builds it
// after the release is public (device-release.ts). Either way version, protocol and SHA-256 are in this answer, and the
// device believes no other. The host's own platform never comes here: its two programs are the package's own
// (dispatcher-download.ts, cli-download.ts).

/** What a program is called in `<dir>/<platform>/`, on a GitHub release, and in a message. */
const PROGRAMS = {
  dispatcher: { file: 'vibench-dispatcher', release: 'vibench-dispatcher', label: 'Dispatcher' },
  cli: { file: 'vibench', release: 'vibench-cli', label: '命令行' },
} as const;
export type DeviceProgram = keyof typeof PROGRAMS;

/** devices.json in the package's root: the device programs released together with this version. Not in every package. */
const manifest = z.object({
  schema: z.literal(1),
  platforms: z.record(z.string(), z.object({ dispatcher: listedProgram, cli: listedProgram })),
});

/** The platform a path names; 404 for one no program is built for. */
export function requestedPlatform(name: string): DevicePlatform {
  const platform = DEVICE_PLATFORMS.find((known) => known === name);
  if (platform) return platform;
  throw new AppError(404, 'platform_unsupported', `没有这个平台的设备程序，只有 ${DEVICE_PLATFORMS.join('、')}`);
}

/** `headers` say the version (and the protocol) of what this host hands out; the checksum is added here. */
export async function deviceProgramResponse(
  config: Config,
  released: ReleasedPrograms,
  program: DeviceProgram,
  platform: DevicePlatform,
  version: string,
  headers: Record<string, string>,
  method: string,
): Promise<Response> {
  const { file, release, label } = PROGRAMS[program];
  const local = config.deviceBinariesDir && join(config.deviceBinariesDir, platform, file);
  if (local && existsSync(local)) return binaryResponse(local, headers, method);
  if (config.update?.channel !== 'stable')
    throw new AppError(
      404,
      'device_binary_missing',
      `主机装的是本地构建的版本（${version}），没有 ${platform} 的${label}。请先在主机上装稳定版`,
    );
  const { sha256 } = (await publishedPrograms(config, released, platform, version))[program];
  const location = `${config.deviceDownloadBase}/v${version}/${release}-${version}-${platform}`;
  return new Response(null, { status: 302, headers: { ...headers, Location: location, 'X-Vibench-Sha256': sha256 } });
}

type Programs = z.output<typeof manifest>['platforms'][string];

/** The package's own list first: it is as old as the package. Then what GitHub has for this version by now. */
async function publishedPrograms(
  config: Config,
  released: ReleasedPrograms,
  platform: DevicePlatform,
  version: string,
): Promise<Programs> {
  const packed = packedPrograms(config);
  if (packed?.[platform]) return packed[platform];
  const found = await released(version, platform);
  switch (found.state) {
    case 'ready':
      return found.programs;
    case 'unreachable':
      throw new AppError(
        503,
        'device_program_unreachable',
        `主机读不到 GitHub 上 Vibench ${version} 的 ${platform} 程序（${found.reason}）。请确认主机能访问 github.com，再重试`,
      );
    case 'refused':
      throw new AppError(
        404,
        'device_binary_missing',
        `GitHub 上 Vibench ${version} 的 ${platform} 校验文件和这一版对不上（${found.reason}），不能下载。请先升级主机`,
      );
    case 'pending':
      // A package with a list of its own was released with everything it was going to have.
      if (packed)
        throw new AppError(
          404,
          'device_binary_missing',
          `主机的版本 ${version} 没有发布 ${platform} 的程序。请先升级主机`,
        );
      throw new AppError(
        404,
        'device_program_pending',
        `Vibench ${version} 的 ${platform} 程序还没有准备好，通常在这一版公开后半小时内完成。请过一会儿重试`,
      );
  }
}

/** Read when asked: small, and a package's files do not change while it runs. */
function packedPrograms(config: Config): Partial<z.output<typeof manifest>['platforms']> | undefined {
  if (!config.devicesManifest || !existsSync(config.devicesManifest)) return undefined;
  return manifest.parse(JSON.parse(readFileSync(config.devicesManifest, 'utf8'))).platforms;
}
