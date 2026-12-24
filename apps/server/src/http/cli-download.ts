import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DevicePlatform } from '@vibench/protocol';
import type { Config } from '../config.ts';
import { AppError } from '../errors.ts';
import { binaryResponse } from './binary-download.ts';
import { deviceProgramResponse } from './device-programs.ts';
import type { ReleasedPrograms } from './device-release.ts';

// The agents' command line, handed out like the dispatcher (dispatcher-download.ts). Its version is the installed
// one (config.version), or apps/cli/package.json's in a checkout, read when asked rather than imported: the file
// changes with a release of the command line while the server keeps running.

const DEFAULT_BINARY = fileURLToPath(new URL('../../../cli/dist/vibench', import.meta.url));
const DEFAULT_PACKAGE = fileURLToPath(new URL('../../../cli/package.json', import.meta.url));

/** The version of the command line this server hands out; undefined when it cannot tell. */
export function cliVersion(config: Config): string | undefined {
  if (config.version !== undefined) return config.version;
  const path = config.cliPackage ?? DEFAULT_PACKAGE;
  if (!existsSync(path)) return undefined;
  const { version } = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown };
  return typeof version === 'string' && version !== '' ? version : undefined;
}

/** Public artifact boundary; hash and body are of the same file (binary-download.ts). Another platform than the host's: device-programs.ts. */
export async function downloadCli(
  config: Config,
  released: ReleasedPrograms,
  platform: DevicePlatform,
  method: string,
): Promise<Response> {
  const version = cliVersion(config);
  if (version === undefined)
    throw new AppError(404, 'cli_unavailable', 'CLI 不可用：读不到 apps/cli/package.json 里的版本号');
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="vibench"',
    'X-Vibench-Cli-Version': version,
    'Cache-Control': 'no-store',
  };
  if (platform !== 'darwin-arm64') return deviceProgramResponse(config, released, 'cli', platform, version, headers, method);
  try {
    return await binaryResponse(config.cliBinary ?? DEFAULT_BINARY, headers, method);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new AppError(
        404,
        'cli_binary_missing',
        'CLI 二进制不存在，请先编译（pnpm --filter @vibench/cli build）或配置 VIBENCH_CLI_BINARY',
      );
    throw error;
  }
}
