import type { VersionInfo } from '@vibench/http';

export const API_VERSION = 204;
export const TUNNEL_VERSION = 1;
export const API_VERSION_HEADER = 'X-Vibench-Api-Version';
export const TUNNEL_VERSION_HEADER = 'X-Vibench-Tunnel-Version';

/** Unknown discovery shapes must never drive reload or an inferred upgrade direction. */
export function parseVersionInfo(value: unknown): VersionInfo {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid VersionInfo');
  const object = value as Record<string, unknown>;
  const keys = ['apiVersion', 'tunnelVersion', 'dispatcherProtocolVersion', 'build'];
  if (Object.keys(object).length !== keys.length || !keys.every((key) => Object.hasOwn(object, key)))
    throw new Error('Invalid VersionInfo fields');
  for (const key of keys.slice(0, 3)) {
    if (typeof object[key] !== 'number' || !Number.isSafeInteger(object[key]) || object[key] <= 0)
      throw new Error('Invalid VersionInfo integer');
  }
  if (typeof object.build !== 'string' || object.build.length < 1 || object.build.length > 128)
    throw new Error('Invalid VersionInfo build');
  return {
    apiVersion: object.apiVersion as number,
    tunnelVersion: object.tunnelVersion as number,
    dispatcherProtocolVersion: object.dispatcherProtocolVersion as number,
    build: object.build,
  };
}

export function compareVersions(
  client: VersionInfo,
  server: VersionInfo,
): 'equal' | 'host_older' | 'web_older' | 'mixed' {
  const api = Math.sign(server.apiVersion - client.apiVersion);
  const tunnel = Math.sign(server.tunnelVersion - client.tunnelVersion);
  if (!api && !tunnel) return 'equal';
  if (api <= 0 && tunnel <= 0) return 'host_older';
  if (api >= 0 && tunnel >= 0) return 'web_older';
  return 'mixed';
}
