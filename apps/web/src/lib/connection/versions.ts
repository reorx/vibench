import {
  API_VERSION,
  API_VERSION_HEADER,
  compareVersions,
  TUNNEL_VERSION,
  TUNNEL_VERSION_HEADER,
} from '@vibench/connection/version';
import type { VersionInfo } from '@vibench/http';
import { WEB_BUILD } from '../web-build.ts';

// The two versions the page and the server compare before the page uses the server's API, and what
// the page knows of them (kb/plans/2026-10-29-hosted-pwa-relay/api-version.md「固定接口契约」). The Dispatcher's
// protocol and the build are only shown, never compared.

/** The two versions that decide whether the page may use the server: the API's and the tunnel's. */
export interface VersionPair {
  apiVersion: number;
  tunnelVersion: number;
}

export function samePair(a: VersionPair, b: VersionPair): boolean {
  return a.apiVersion === b.apiVersion && a.tunnelVersion === b.tunnelVersion;
}

/** Which side is behind; mixed is one higher and one lower, where nobody can say which to upgrade. */
export type VersionDirection = 'host_older' | 'web_older' | 'mixed';

/** The host's versions as far as known: the two compared, and the rest once a full answer said them. */
export type HostVersions = VersionPair & Partial<Pick<VersionInfo, 'dispatcherProtocolVersion' | 'build'>>;

/**
 * What the page knows of the host's versions. checking: not asked yet; offline: asking failed on
 * the network, or (`updating`) the host is there and lets nobody in until its new version has proved
 * itself; unreadable: an answer came that does not say them in the fixed shape.
 */
export type VersionState =
  | { status: 'checking' }
  | { status: 'equal'; host: VersionInfo }
  | { status: 'mismatch'; direction: VersionDirection; host: HostVersions }
  | { status: 'unreadable'; reason?: 'web_host_forbidden' }
  | { status: 'offline'; updating?: true };

/** This page's versions: the ones it was built with. */
export const CLIENT_VERSIONS: VersionPair = { apiVersion: API_VERSION, tunnelVersion: TUNNEL_VERSION };

/**
 * The hosted page's own record in a tunnel's discovery: the fixed four fields. The page speaks no
 * Dispatcher protocol, so it says 1.
 */
export const PAGE_DISCOVERY: VersionInfo = {
  ...CLIENT_VERSIONS,
  dispatcherProtocolVersion: 1,
  build: WEB_BUILD.build,
};

/**
 * The address with the versions in its query, for what the browser asks for by itself and so
 * without headers: the push channel (EventSource) and a file in an img, iframe or link.
 */
export function withVersionQuery(path: string, client: VersionPair = CLIENT_VERSIONS): string {
  const params = new URLSearchParams({
    apiVersion: String(client.apiVersion),
    tunnelVersion: String(client.tunnelVersion),
  });
  return `${path}${path.includes('?') ? '&' : '?'}${params}`;
}

/** The headers every API request carries. */
export function versionHeaders(client: VersionPair): Record<string, string> {
  return { [API_VERSION_HEADER]: String(client.apiVersion), [TUNNEL_VERSION_HEADER]: String(client.tunnelVersion) };
}

/** Equal, or which side is behind. The Dispatcher's protocol and the build do not count. */
export function directionOf(client: VersionPair, host: VersionPair): VersionDirection | 'equal' {
  return compareVersions(full(client), full(host));
}

/**
 * The versions a response's headers say: missing when it has neither header (not the host's own
 * answer, or a host from before versions), malformed when either is not a positive whole number.
 */
export function headerVersions(headers: Headers): VersionPair | 'missing' | 'malformed' {
  const api = headers.get(API_VERSION_HEADER);
  const tunnel = headers.get(TUNNEL_VERSION_HEADER);
  if (api === null && tunnel === null) return 'missing';
  const apiVersion = positive(api);
  const tunnelVersion = positive(tunnel);
  if (apiVersion === undefined || tunnelVersion === undefined) return 'malformed';
  return { apiVersion, tunnelVersion };
}

function positive(text: string | null): number | undefined {
  if (text === null || !/^[1-9][0-9]*$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** compareVersions reads only the two compared versions; the rest is filled in to fit its type. */
function full(pair: VersionPair): VersionInfo {
  return { apiVersion: pair.apiVersion, tunnelVersion: pair.tunnelVersion, dispatcherProtocolVersion: 1, build: '-' };
}
