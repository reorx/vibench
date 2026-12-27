// The two manifests of an installed version (spec T1, 数据变动 2 and 3): build.json came in the tar and
// never changes; release.json sits next to it and carries the version and channel. Only the fields the
// management commands read are checked here; deploy/release writes them.
import { CLI } from '../display-command.ts';
import { existsSync, readFileSync } from 'node:fs';

export interface ReleaseInfo {
  version: string;
  channel?: string;
  build?: string;
}

export interface BuildInfo {
  /** The commit, 40 hex digits. */
  build: string;
  /** How many migrations the package's Server has (the downgrade guard of `upgrade`). */
  migrations?: number;
  testOnly?: boolean;
}

export function readRelease(path: string): ReleaseInfo {
  const data = readJson(path);
  if (typeof data.version !== 'string' || !data.version) throw new Error(`${path} 没有 version`);
  return {
    version: data.version,
    channel: typeof data.channel === 'string' ? data.channel : undefined,
    build: typeof data.build === 'string' ? data.build : undefined,
  };
}

export function readBuild(path: string): BuildInfo {
  const data = readJson(path);
  if (typeof data.build !== 'string' || !data.build) throw new Error(`${path} 没有 build`);
  return {
    build: data.build,
    migrations: typeof data.migrations === 'number' ? data.migrations : undefined,
    testOnly: data.testOnly === true ? true : undefined,
  };
}

function readJson(path: string): Record<string, unknown> {
  if (!existsSync(path)) throw new Error(`缺少 ${path}：安装不完整，重新运行安装脚本或 ${CLI} upgrade --from <包>`);
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${path} 不是有效的 JSON：${(error as Error).message}`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(`${path} 不是 JSON 对象`);
  return data as Record<string, unknown>;
}
