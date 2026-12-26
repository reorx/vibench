import { parseVersionInfo } from '@vibench/connection/version';
import type { VersionInfo } from '@vibench/http';
import { WEB_BUILD } from '../web-build.ts';
import { ApiError, VersionMismatchError } from '../api/client.ts';
import {
  CLIENT_VERSIONS,
  directionOf,
  headerVersions,
  samePair,
  type VersionPair,
  type VersionState,
  versionHeaders,
  withVersionQuery,
} from './versions.ts';

export { CLIENT_VERSIONS, withVersionQuery } from './versions.ts';
export type { HostVersions, VersionDirection, VersionPair, VersionState } from './versions.ts';

type FetchLike = (input: string, init?: RequestInit & { onSent?: (bytes: number) => void }) => Promise<Response>;

/** The codes of the fixed error envelope `{ error, versions }` the server refuses a request's versions with. */
const VERSION_ERRORS = new Set(['version_required', 'invalid_version', 'version_mismatch']);

export interface VersionGateOptions {
  /** The transport as it is: the version query must not go through the gate itself. */
  fetch: FetchLike;
  /** The page's versions; the ones it was built with unless a test says otherwise. */
  client?: VersionPair;
  url?: string;
}

/**
 * Lets the page use the server's API only while both say the same API and tunnel version
 * (kb/plans/2026-10-29-hosted-pwa-relay/api-version.md「Web 对接与草稿」). It asks GET /api/version once at a
 * time (`check`), holds what it found (`state`), sends requests only while equal (`fetch`, `admit`),
 * and looks at every answer before it is used (`inspect`, `inspectReady`): an answer from another
 * version is not used, whatever its status, so a 401 from a newer server does not send the page to
 * logging in. As the page opens, before the first answer, reads and the push channel go out beside the
 * query (`readsAhead`): what they bring is looked at all the same. A write cannot be taken back and
 * waits. The page asks again when it starts, when the network comes back and when it comes
 * back to the foreground; the push channel asks again when its connection fails.
 */
export class VersionGate {
  state: VersionState = { status: 'checking' };
  client: VersionPair;
  /** Only installed for an authenticated pairing. Written again with every discovery: the service worker looks for it (sw/sw.ts). */
  remember?: (page: VersionPair, host: VersionPair) => Promise<'written' | 'stale'>;
  saved?: Promise<'written' | 'stale' | 'failed'>;
  /**
   * Reads and the push channel do not wait for the first answer: on the Mac's own page it takes a round
   * trip of its own. In the hosted page it comes with the tunnel's handshake, before which nothing else
   * can go out either: they wait for it as before, and lose nothing.
   */
  readsAhead = true;
  private readonly built: VersionPair;
  private readonly raw: FetchLike;
  private readonly url: string;
  private checking: Promise<VersionState> | undefined;
  /** Why the last query did not get through, when the transport said (the hosted page's tunnel). */
  private refusal: ApiError | undefined;
  /** Discard checks started before a reset or an explicit address refusal. */
  private round = 0;
  private readonly listeners = new Set<() => void>();

  constructor({ fetch, client = CLIENT_VERSIONS, url = '/api/version' }: VersionGateOptions) {
    this.raw = fetch;
    this.client = client;
    this.built = client;
    this.url = url;
  }

  /** Asks the server for its versions; a check already on its way is the one answered. */
  check = (): Promise<VersionState> => {
    if (this.checking) return this.checking;
    const round = this.round;
    this.checking = this.ask().then((state) => {
      if (round !== this.round) return this.state;
      this.checking = undefined;
      this.set(state);
      return state;
    });
    return this.checking;
  };

  /** The state once it is known: a check on its way is waited for, and offline asks again. */
  ready = (): Promise<VersionState> => {
    if (this.checking) return this.checking;
    if (this.state.status === 'checking' || this.state.status === 'offline') return this.check();
    return Promise.resolve(this.state);
  };

  /**
   * Before a request: resolves only while the versions are equal. Offline is a network error, as
   * before versions: the transport's own when it said why (the tunnel: the relay busy, the host offline).
   */
  admit = async (): Promise<void> => {
    const state = await this.ready();
    if (state.status === 'equal') return;
    if (state.status === 'offline')
      throw this.refusal ?? new ApiError(0, 'network_error', '连不上 Server', '版本查询没有回答');
    throw new VersionMismatchError(state);
  };

  /**
   * The API client's fetch: sent with the page's versions, and only an answer of the same versions
   * comes back. Never from the browser's HTTP cache: a stored file is kept there for a year with the
   * version headers of the server that sent it, and after an upgrade they would read as a mismatch,
   * then the check as a recovery, then the same cached answer again, without end.
   */
  fetch: FetchLike = async (input, init) => {
    const ahead = (init?.method ?? 'GET') === 'GET' && this.ahead();
    if (!ahead) await this.admit();
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(versionHeaders(this.client))) headers.set(name, value);
    const sent = this.raw(input, { ...init, headers, cache: 'no-store' });
    const response = ahead ? await this.answered(sent, init?.signal) : await sent;
    await this.inspect(response);
    return response;
  };

  /** Whether a read may go now although the versions are not known yet; the query is on its way beside it. */
  ahead = (): boolean => {
    if (!this.readsAhead || this.state.status !== 'checking') return false;
    void this.check();
    return true;
  };

  /** What became of a read sent ahead: when no server answered it, the version query says why, as for one that waited. */
  private async answered(sent: Promise<Response>, signal?: AbortSignal | null): Promise<Response> {
    let response: Response;
    try {
      response = await sent;
    } catch (error) {
      if (!signal?.aborted) await this.admit();
      throw error;
    }
    if (response.status >= 500 && headerVersions(response.headers) === 'missing') await this.admit();
    return response;
  }

  /**
   * Throws a VersionMismatchError for an answer that must not be used: one without the versions
   * (unless a proxy's own 5xx), with other versions, the server's version error, or one that comes
   * back after the gate found the versions differ.
   */
  inspect = async (response: Response): Promise<void> => {
    const said = headerVersions(response.headers);
    if (said === 'missing') {
      // A proxy answering for a server that is down: its own failure, not the host's answer.
      if (response.status >= 500) return;
      throw this.refuse({ status: 'unreadable' });
    }
    if (said === 'malformed') throw this.refuse({ status: 'unreadable' });
    // Keep the original refusal for the caller (e.g. the single-use join code).
    if (await addressRefused(response)) {
      // An older check still in flight must not reopen the gate.
      this.round++;
      this.checking = undefined;
      this.set({ status: 'unreadable', reason: 'web_host_forbidden' });
      return;
    }
    const envelope = await versionEnvelope(response);
    if (envelope) {
      const host = parsed(envelope.versions);
      const direction = host ? directionOf(this.client, host) : 'equal';
      // The same versions and still refused: the headers did not arrive as sent.
      throw this.refuse(
        host && direction !== 'equal' ? { status: 'mismatch', direction, host } : { status: 'unreadable' },
      );
    }
    const direction = directionOf(this.client, said);
    if (direction !== 'equal') throw this.refuse({ status: 'mismatch', direction, host: said });
    // The gate found otherwise while this answer was on its way.
    if (this.state.status === 'mismatch' || this.state.status === 'unreadable')
      throw new VersionMismatchError(this.state);
  };

  /**
   * The versions of a push connection's ready: true when the connection may be used. Versions it
   * cannot read block it and the versions are asked for again.
   */
  inspectReady = (versions: unknown): boolean => {
    const host = parsed(versions);
    if (!host) {
      void this.check();
      return false;
    }
    const direction = directionOf(this.client, host);
    if (direction !== 'equal') {
      this.set({ status: 'mismatch', direction, host });
      return false;
    }
    if (this.state.status === 'mismatch' || this.state.status === 'unreadable') return false;
    this.set({ status: 'equal', host });
    return true;
  };

  /**
   * Called when the versions are equal again after they differed or could not be read: what failed
   * meanwhile can be read again.
   */
  onRecover(listener: () => void): () => void {
    let before = this.state.status;
    return this.watch(() => {
      const now = this.state.status;
      if (now === 'equal' && (before === 'mismatch' || before === 'unreadable')) listener();
      before = now;
    });
  }

  /** For useSyncExternalStore and the push channel: called when the state changes. */
  watch = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Back to not knowing, as a new page: for the stories, each of which plays its own server, and
   * may play a page built with other versions.
   */
  reset(client: VersionPair = this.built): void {
    this.client = client;
    this.round += 1;
    this.checking = undefined;
    this.set({ status: 'checking' });
  }

  private async ask(): Promise<VersionState> {
    this.refusal = undefined;
    let response: Response;
    try {
      response = await this.raw(this.url, { method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    } catch (error) {
      if (error instanceof ApiError) this.refusal = error;
      return { status: 'offline' };
    }
    if (!response.ok) {
      if (await addressRefused(response)) return { status: 'unreadable', reason: 'web_host_forbidden' };
      // A proxy answering for a server that is down; otherwise a server that does not say (from before versions).
      const proxied = response.status >= 500 && headerVersions(response.headers) === 'missing';
      if (!proxied) return { status: 'unreadable' };
      return (await updating(response)) ? { status: 'offline', updating: true } : { status: 'offline' };
    }
    const host = parsed(await response.json().catch(() => undefined));
    if (!host) return { status: 'unreadable' };
    const direction = directionOf(this.client, host);
    return direction === 'equal' ? { status: 'equal', host } : { status: 'mismatch', direction, host };
  }

  /**
   * Takes what an answer said and returns the error for it. A difference the headers found says
   * only the two versions: the query is asked for the rest, once per difference.
   */
  private refuse(next: VersionState): VersionMismatchError {
    const current = this.state;
    const known = current.status === 'mismatch' && next.status === 'mismatch' && samePair(current.host, next.host);
    if (!known && this.set(next) && next.status === 'mismatch' && next.host.build === undefined) void this.check();
    return new VersionMismatchError(this.state);
  }

  private set(next: VersionState): boolean {
    if (next.status === 'equal' || next.status === 'mismatch') {
      this.saved = this.remember?.(this.client, next.host).catch(() => 'failed' as const);
    }
    if (JSON.stringify(next) === JSON.stringify(this.state)) return false;
    this.state = next;
    for (const listener of this.listeners) listener();
    return true;
  }
}

function parsed(value: unknown): VersionInfo | undefined {
  try {
    return parseVersionInfo(value);
  } catch {
    return undefined;
  }
}

/**
 * The server's version error, read from a copy before anyone reads the body as the API's JSON. A 428
 * is one even without a body (HEAD): only a missing version is answered with it.
 */
async function versionEnvelope(response: Response): Promise<{ versions: unknown } | undefined> {
  if (![400, 409, 428].includes(response.status)) return undefined;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  if (isRecord(body) && isRecord(body.error) && VERSION_ERRORS.has(body.error.code as string))
    return { versions: body.versions };
  return response.status === 428 ? { versions: undefined } : undefined;
}

/** The host's own 503 while a new version is being tried (kb/docs/server-api.md「正在更新」). */
async function updating(response: Response): Promise<boolean> {
  if (response.status !== 503) return false;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  return isRecord(body) && isRecord(body.error) && body.error.code === 'updating';
}

async function addressRefused(response: Response): Promise<boolean> {
  if (WEB_BUILD.mode !== 'local' || response.status !== 403) return false;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  return isRecord(body) && isRecord(body.error) && body.error.code === 'web_host_forbidden';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
