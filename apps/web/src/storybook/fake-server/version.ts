import {
  API_VERSION,
  API_VERSION_HEADER,
  parseVersionInfo,
  TUNNEL_VERSION,
  TUNNEL_VERSION_HEADER,
} from '@vibench/connection/version';
import type { VersionInfo } from '@vibench/http';
import { type ApiClient, ApiError, VersionMismatchError } from '@/lib/api/client.ts';
import { HANDOVER_KEY, type HandoverStorage } from '@/lib/connection/reload-drafts.ts';
import type { VersionGate } from '@/lib/connection/version-gate.ts';

import type { Stage } from './stage.ts';

// The versions of the pretend server (kb/plans/2026-10-29-hosted-pwa-relay/api-version.md「固定接口契约」):
// GET /api/version, the two headers on every answer and the push channel's ready all say
// `world.versions`, the page's own without it. The pages reach the pretend server through the same
// version gate as the real one: its calls are not HTTP, so each answer is checked as a response
// with the headers the server has at the moment it answers. Also this tab's storage, which a story
// can make refuse writes, and the reload the page asks for, which is only counted.

/** What the pretend server says without a world of its own: the page's versions. */
export const STORY_VERSIONS: VersionInfo = {
  apiVersion: API_VERSION,
  tunnelVersion: TUNNEL_VERSION,
  dispatcherProtocolVersion: 10,
  build: 'storybook',
};

/** How long the version query takes: the story's own beforeEach has run by the time it answers. */
const QUERY_MS = 20;

/** What the server says its versions are now; anything for a server whose versions cannot be read. */
export function versionsOf(stage: Stage): unknown {
  return stage.world.versions ?? STORY_VERSIONS;
}

/** The two headers every answer carries; none from a server whose versions cannot be read. */
function headersOf(stage: Stage): Record<string, string> {
  const versions = readable(versionsOf(stage));
  if (!versions) return {};
  return { [API_VERSION_HEADER]: String(versions.apiVersion), [TUNNEL_VERSION_HEADER]: String(versions.tunnelVersion) };
}

/** Whether a push connection's address carries the versions the server has: otherwise it refuses it (409). */
export function streamAdmitted(stage: Stage, url: string): boolean {
  const versions = readable(versionsOf(stage));
  const query = new URL(url, 'http://storybook').searchParams;
  return (
    versions !== undefined &&
    query.get('apiVersion') === String(versions.apiVersion) &&
    query.get('tunnelVersion') === String(versions.tunnelVersion)
  );
}

/** GET /api/version, which the gate asks with the transport's own fetch. */
export function versionFetch(stage: Stage): (input: string, init?: RequestInit) => Promise<Response> {
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, QUERY_MS));
    if (stage.world.versionQuery === 'offline') throw new TypeError('Failed to fetch');
    if (stage.world.versionQuery === 'updating')
      return new Response(
        JSON.stringify({ error: { code: 'updating', message: 'Vibench 正在更新，稍后再试' } }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      );
    return new Response(JSON.stringify(versionsOf(stage)), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headersOf(stage) },
    });
  };
}

/** The calls that only say where a file is: an issue's and a Coordinator's. */
const ADDRESSES = new Set([
  ...['fileUrl', 'pageUrl', 'embedUrl'],
  ...['coordinatorFileUrl', 'coordinatorPageUrl', 'coordinatorMarkUrl'],
]);

/**
 * The pretend server's calls through the version gate, the way the real client's fetch goes through
 * it: a call is made only while the versions are equal, and its answer, a failure too, is used only
 * when the headers the server has when it answers say the same. A failure that is no answer
 * (status 0, the network) has no headers to look at.
 */
export function gatedApi(api: ApiClient, gate: VersionGate, stage: Stage): ApiClient {
  const calls = api as unknown as Record<string, (...args: unknown[]) => unknown>;
  const gated: Record<string, unknown> = {};
  for (const name of Object.keys(api)) {
    // An address, not a request: the browser asks for it by itself.
    if (ADDRESSES.has(name)) {
      gated[name] = (...args: unknown[]) => calls[name]!(...args);
      continue;
    }
    // Looked up at each call: a story may stand in for one of the pretend server's calls.
    gated[name] = async (...args: unknown[]) => {
      await gate.admit();
      // The server refuses a request of other versions before it does anything (409 version_mismatch).
      const refusal = refused(stage, gate.client);
      if (refusal) await gate.inspect(refusal);
      let result: unknown;
      try {
        result = await calls[name]!(...args);
      } catch (error) {
        if (!(error instanceof VersionMismatchError) && error instanceof ApiError && error.status >= 200) {
          await gate.inspect(answered(stage, error.status));
        }
        throw error;
      }
      await gate.inspect(answered(stage, name === 'reportPerformance' ? 204 : 200, name));
      return result;
    };
  }
  return gated as unknown as ApiClient;
}

/** This tab's storage (sessionStorage), refusing every write while the world says it is full. */
export function tabStorage(stage: Stage): HandoverStorage {
  return {
    getItem: (key) => window.sessionStorage.getItem(key),
    setItem: (key, value) => {
      if (stage.world.tabStorage === 'full')
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      window.sessionStorage.setItem(key, value);
    },
    removeItem: (key) => window.sessionStorage.removeItem(key),
  };
}

/** What a reload before the story left in this tab: its marks and the drafts it handed over. */
export function seedTab(stage: Stage): void {
  const { handedOver } = stage.world;
  if (handedOver) window.sessionStorage.setItem(HANDOVER_KEY, JSON.stringify(handedOver));
}

/** The server's 409 to a request whose versions are not its own; none from a server whose versions cannot be read. */
function refused(stage: Stage, client: { apiVersion: number; tunnelVersion: number }): Response | undefined {
  const versions = readable(versionsOf(stage));
  if (!versions || (versions.apiVersion === client.apiVersion && versions.tunnelVersion === client.tunnelVersion))
    return undefined;
  const body = { error: { code: 'version_mismatch', message: '页面与主机版本不一致' }, versions };
  return new Response(JSON.stringify(body), {
    status: 409,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headersOf(stage) },
  });
}

function answered(stage: Stage, status: number, name?: string): Response {
  const headers = headersOf(stage);
  if (name && !/login|logout|passkey|pair|auth|reportPerformance/i.test(name))
    headers['Server-Timing'] = 'handle;dur=0.00';
  return new Response(null, { status, headers });
}

function readable(value: unknown): VersionInfo | undefined {
  try {
    return parseVersionInfo(value);
  } catch {
    return undefined;
  }
}
