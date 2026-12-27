import { API_VERSION_HEADER, TUNNEL_VERSION_HEADER } from '@vibench/connection/version';
import type { VersionInfo } from '@vibench/http';
import { ApiError, markBodyFailure, OutcomeUnknownError } from '../api/client.ts';
import type { EventSourceLike } from '../stream.ts';
import { type ChannelEnd, type SocketLike, TunnelChannel } from './channel.ts';
import { cutReason, isUp, refusalReason } from './connection-notice.ts';
import { cookieHeader, type HeldCookie, readSetCookie, SESSION_COOKIE } from './cookies.ts';
import { tunnelWireBytes } from '../traffic-recorder.ts';
import { TunnelHttp, TunnelRequestError, type TunnelRequestInit, type TunnelResponse } from './http.ts';
import { base64urlBytes } from './keys.ts';
import { afterChoice, afterProbe, allowedDirect, type PathChoice, pathDecision, type PathRecord, withOffer } from './path.ts';
import { createTunnelEventSource } from './sse.ts';
import { type Pairing, type PairingSlot, type SentWith, type SlotState, StorageError } from './store.ts';
import type { TabSignal, TabSync } from './tabs.ts';

// The hosted page's transport to its host (kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「Web 连接、凭据和错误
// 语义」): `fetch` and `createEventSource` as the runtime injects them, over one tunnel per tab, and the
// connection's state for the page to show. Each tab builds its own tunnel; the pairing and the login
// are in IndexedDB (store.ts), shared by the tabs, which tell each other only that something changed
// (tabs.ts).
//
// The version query (`GET /api/version`) is answered from the tunnel's encrypted discovery, the
// bootstrap channel: the version gate around this transport asks it as it asks a local server, and
// the answer is the host's own, never the relay's. Every other request is a business request. Each
// new tunnel is a new discovery, which `onDiscovered` tells the page so that its gate asks again.
//
// A request the connection cannot take now (the host offline, the relay busy…) fails with the
// reason its notice gives, and a read cut off says which side ended it (connection-notice.ts).
//
// A request whose frame never reached the wire was not sent and may go again. A write sent and not
// answered in full has an unknown outcome (OutcomeUnknownError): it is never sent again by itself,
// the connection counts it for the page to say so, and reconnecting reads the state again. A read
// that fails the same way is just a network error, asked again by the query layer.
//
// Given `paths`, the tunnel goes through the relay or straight to the host's direct address
// (kb/plans/2026-12-04-hosted-direct-connect/direct-connection.md, the rules in path.ts). The record of which is kept
// in memory beside the pairing, so `open()` stays synchronous: read on start(), again on resume()
// and when another tab says it changed, written after it is changed here. The host's address comes
// from the page (`offer`, from GET /api/relay/status once logged in); not decided yet, the address is
// probed on a tunnel of its own while the relay's goes on, and taking its place is not an outage.
// Set to direct, a tunnel that does not open is direct_unreachable, never the relay instead.

export type ConnectionStatus =
  | 'unpaired'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'host_offline'
  | 'relay_unreachable'
  /** Set to direct, and the host's direct address cannot be reached (or there is none to use). */
  | 'direct_unreachable'
  | 'busy'
  | 'identity_failed'
  | 'auth_required'
  | 'version_blocked'
  | 'storage_failed'
  /** 断开这台主机 could not clear the pairing on this device: stopped, and not used again (lib/tunnel/disconnect.ts). */
  | 'disconnect_failed';

export interface ConnectionState {
  status: ConnectionStatus;
  /** The way of the tunnel of now (or being opened): through the relay, or direct. */
  path: PathChoice;
  /** Connected and switching: the way chosen, its tunnel still shaking hands beside the one in use. */
  switching?: PathChoice;
  /** The paired host's confirmed name, when the pairing has one. */
  hostName: string | null;
  /** When this wait began: 「正在连接」 shows once it has gone on for a while. */
  since: number;
  /** The next try the connection makes by itself, for the statuses that retry. */
  retryAt: number | undefined;
  /** The host's versions, when they differ from the page's. */
  host: VersionInfo | undefined;
  /** Writes sent whose outcome is unknown, not acknowledged yet. */
  unknown: number;
  /** The relay itself refused the page (an outer protocol it does not speak): no retrying. */
  stopped: boolean;
  /** The tunnel was ready at least once for this pairing since the page opened: the app has been shown. */
  connectedOnce: boolean;
  /** The last ping's round trip on the tunnel of now; undefined until it has answered one. */
  rttMs?: number | undefined;
  /** When the tunnel of now became ready. */
  connectedAt?: number | undefined;
  /** Since when the connection has been away from connected (or auth_required): one outage, through its retries. */
  downSince?: number | undefined;
  /** How often this page had the connection and lost it, for this pairing: once for an outage. */
  reconnects: number;
  /** The last outage: what it had come to, and when it began. */
  lastEnd?: { status: ConnectionStatus; at: number } | undefined;
}

/**
 * 退出登录 on the hosted page (security review 5): whether the login was cleared on this device
 * (`failed`: IndexedDB refused, it is still here), and whether the host ended it too. `not_sent`: the
 * host never heard (offline, the relay busy, the versions differ…, said in `reason`), the login stays
 * valid there until it expires; `unknown`: asked, no answer in time.
 */
export type LogoutResult =
  | { local: 'cleared' | 'failed'; host: 'ended' | 'unknown' }
  | { local: 'cleared' | 'failed'; host: 'not_sent'; reason: string };

/** What the page's interface uses of the connection (the stories play it with a stand-in). */
export interface ConnectionControl {
  readonly busy?: boolean;
  readonly state: ConnectionState;
  /** The pairing's generation this tab works with; undefined when not paired. */
  readonly generation: number | undefined;
  /** The paired host's ID, as pinned with its key; undefined when not paired. */
  readonly hostId: string | undefined;
  /** The relay the pairing goes through; undefined when not paired. */
  readonly relayUrl: string | undefined;
  /** The host's direct address, of a shape this build allows; null when it gave none (direct cannot be chosen). */
  readonly directUrl: string | null;
  /** The user chose the way (the connection page, 改用中转): kept, told to the other tabs, the tunnel replaced. */
  usePath(choice: PathChoice): void;
  /** What the host said of its direct address (null: none); probed once if nothing was decided yet. */
  offer(url: string | null): void;
  watch(listener: () => void): () => void;
  /** Try now; `identity`: the user asked to try the pinned key again after the host's identity failed. */
  retry(options?: { identity?: boolean }): void;
  acknowledge(): void;
  networkLost(): void;
  resume(options?: { handshake: boolean }): Promise<void>;
  logout(): Promise<LogoutResult>;
  disconnect(): Promise<void>;
  close(status?: 'unpaired' | 'disconnect_failed'): void;
}

/** The browser's permission to reach the local network as last read: `prompt` while its sheet would show; `unknown` where it cannot be read. */
export type DirectPermission = 'granted' | 'denied' | 'prompt' | 'unknown';

/** What a connection that may go direct needs (the pairing flow's goes through the relay only). */
interface PathOptions {
  /** The record for the pairing of `generation`; undefined when there is none (or not one of this page). */
  read(generation: number): Promise<PathRecord | undefined>;
  /** `stale`: another pairing in the slot, or another tab decided first. */
  write(record: PathRecord): Promise<'written' | 'stale'>;
  /** The host's address into the record as IndexedDB holds it, the choice there untouched (another tab's may be newer). */
  writeAddress(generation: number, directUrl: string | null): Promise<'written' | 'stale'>;
  /** The shapes of a direct address this build takes (WEB_BUILD.directOrigins). */
  allowed: readonly string[];
  /** Read synchronously when a direct tunnel opens: no limit on opening while the permission sheet is up. */
  permission(): DirectPermission;
  /** The permission's first reading: start() waits for it. */
  ready?: Promise<unknown>;
  /** Told when the permission changes: a direct socket opened while the sheet was up gets its deadline then. */
  watchPermission?(listener: () => void): void;
}

export interface TunnelConnectionOptions {
  /** IndexedDB's slot; a pairing being made has its own in memory (lib/pairing/flow.ts). */
  store: PairingSlot;
  /** The page's versions, its discovery record. */
  versions: VersionInfo;
  createSocket: (url: string, protocol: string) => SocketLike;
  tabs?: TabSync;
  now?: () => number;
  random?: () => number;
  /** The pairing changed under this tab: what belonged to the old one goes (queries, drafts, blobs). */
  onPairingChanged?: () => void;
  /** The login is gone in another tab, or refused here. */
  onLoggedOut?: () => void;
  /** A handshake found the host's versions (equal or not): the page's version gate asks again. */
  onDiscovered?: () => void;
  /** Through the relay or direct; without it, the relay only. */
  paths?: PathOptions;
  /** A connected tunnel was replaced by another (a probe that worked, a switch): the push channel opens again on the new one at once. */
  onTunnelReplaced?: () => void;
}

/** 1, 2, 4, 8, 16, 30 seconds, each ±20%; back to the start after a minute connected. */
const BACKOFF_S = [1, 2, 4, 8, 16, 30];
const STABLE_MS = 60_000;
const READY_WAIT_MS = 20_000;
const RETAIN_LOGIN_CHANNEL_MS = 5_000;
/** Away from the host and waiting for the next automatic try: a request is refused at once, with the reason. */
const WAITING: ConnectionStatus[] = ['host_offline', 'relay_unreachable', 'busy', 'direct_unreachable'];
/** Not trying by itself: another tab's choice of way does not start it again. */
const STAYS: ConnectionStatus[] = ['unpaired', 'storage_failed', 'disconnect_failed', 'identity_failed', 'version_blocked'];
/** How long 退出登录 waits for the host's answer before saying it does not know. */
const LOGOUT_WAIT_MS = 3_000;
/** What the host takes in a request; anything else the page's fetch carries stays here. */
const REQUEST_HEADERS = new Set(['content-type', 'accept', 'range', 'if-range']);
const NO_BODY = new Set([204, 205, 304]);

/**
 * POSTs that change nothing the user would have to check: asking for a passkey sheet's options,
 * reading a pairing link. Cut off, the page still says the connection dropped (OutcomeUnknownError,
 * and asking again is safe), but they are not counted among the writes whose outcome is unknown.
 */
const HARMLESS_POSTS = new Set([
  '/api/perf/page',
  '/api/attachments', // An unbound upload expires. Only the later send/save is a user write.
  '/api/auth/passkey/login/options',
  '/api/auth/passkey/register/options',
  '/api/auth/passkey/verify/options',
  '/api/auth/passkey/link',
]);

/**
 * The push channel's change of sessions (PUT /api/stream/:streamId/sessions): what the page looks at,
 * not a write of the user's. Cut off, PushStream reconnects with the sessions in its address; nothing
 * is left for the user to check.
 */
const STREAM_SESSIONS = /^\/api\/stream\/[^/]+\/sessions$/;

/**
 * A message with its `sendId`: it goes again by itself, the host writes it once, and its bubble says how it stands
 * (lib/coordinator-outbox.ts). The endpoint's other callers (LGTM, comments, a Recap) send none and are told of here.
 */
const MESSAGES = /^\/api\/coordinators\/[^/]+\/messages$/;
function sentById(path: string, body: RequestInit['body']): boolean {
  return MESSAGES.test(path) && typeof body === 'string' && 'sendId' in (JSON.parse(body) as object);
}

interface Live {
  /** The host's direct address it goes to; undefined through the relay. */
  directUrl: string | undefined;
  channel: TunnelChannel;
  http: TunnelHttp;
  ready: boolean;
  host: VersionInfo | undefined;
  /** No request on it carried the login: the relay closes such a tunnel after a minute idle. */
  anonymous: boolean;
  /** How it ended, for the reads it cut off. */
  end: ChannelEnd | undefined;
  /** The event streams on it (the push channel, a terminal): they never end by themselves. */
  streams: Set<AbortController>;
}

interface Waiter<T> {
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

const notSent = (detail: string) => new ApiError(0, 'network_error', '连不上主机', detail);
const abortError = () => new DOMException('The request was aborted', 'AbortError');
const storageError = () => new ApiError(0, 'storage_failed', '无法在这台设备上保存登录', 'IndexedDB');

/** A request the connection cannot take in this state: not sent, for the reason its notice gives. */
export function refusalError(state: Pick<ConnectionState, 'status' | 'hostName'>): ApiError {
  return new ApiError(0, 'network_error', '连不上主机', refusalReason(state));
}

export class TunnelConnection implements ConnectionControl {
  state: ConnectionState;
  private readonly options: TunnelConnectionOptions;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly listeners = new Set<() => void>();
  private pairing: Pairing | undefined;
  private live: Live | undefined;
  get busy() {
    const live = this.live;
    if (!live || this.state.status !== 'connected' || live.channel.buffered() > 0) return true;
    // An open SSE subscription is idle. A cancelled one no longer occupies an HTTP slot.
    const streams = [...live.streams].filter((stream) => !stream.signal.aborted);
    return live.http.size > streams.length;
  }
  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private stableTimer: ReturnType<typeof setTimeout> | undefined;
  private readyWaiters: Array<Waiter<Live>> = [];
  private discoveryWaiters: Array<Waiter<VersionInfo>> = [];
  private readonly preauth = new Map<string, HeldCookie>();
  /** The interruption since the last successful handshake is already one of `reconnects`. */
  private outageCounted = false;
  private starting: Promise<void> | undefined;
  /** Versions a handshake found different while no version query waited: the next one is answered with them. */
  private unheard: VersionInfo | undefined;
  /** `close` was called: the slot is not read again and no tunnel opened. */
  private closed = false;
  /** How this device reaches the host, as kept for the pairing of now (path.ts). */
  private record: PathRecord | undefined;
  /** The host's direct address as it last said it on this page; undefined until asked. */
  private offered: string | null | undefined;
  /** The tunnel probing the host's direct address, beside the one in use. */
  private probe: Live | undefined;
  /** A tunnel the other way on its way, while the one in use carries the requests until it is ready. */
  private switching: Live | undefined;
  /** Tunnels no new request uses, closing once what is on them finished. */
  private readonly retiring = new Set<Live>();
  /** The pairing's way to the host being read before its first tunnel opens. */
  private adopting: Promise<void> | undefined;
  /**
   * Counts the pairings taken (and the reads above: one that a later one, closing or another pairing
   * replaced does nothing); start() takes none once another was taken while it waited.
   */
  private adoptions = 0;

  constructor(options: TunnelConnectionOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.state = {
      status: 'connecting',
      path: 'relay',
      hostName: null,
      since: this.now(),
      retryAt: undefined,
      host: undefined,
      unknown: 0,
      stopped: false,
      connectedOnce: false,
      rttMs: undefined,
      connectedAt: undefined,
      downSince: undefined,
      reconnects: 0,
      lastEnd: undefined,
    };
    options.tabs?.listen((signal) => void this.signal(signal));
    options.paths?.watchPermission?.(() => this.permissionChanged());
  }

  get generation(): number | undefined {
    return this.pairing?.generation;
  }

  get hostId(): string | undefined {
    return this.pairing?.hostId;
  }

  get relayUrl(): string | undefined {
    return this.pairing?.relayUrl;
  }

  get directUrl(): string | null {
    const paths = this.options.paths;
    if (!paths || !this.pairing) return null;
    const url = this.offered !== undefined ? this.offered : (this.record?.directUrl ?? null);
    return url !== null && allowedDirect(url, paths.allowed) ? url : null;
  }

  /** For useSyncExternalStore. */
  watch = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads the pairing and connects to its host, once: the page's first version query waits for it. */
  start = (): Promise<void> =>
    (this.starting ??= (async () => {
      await this.options.paths?.ready?.then(
        () => undefined,
        () => undefined,
      );
      const slot = await this.readSlot();
      // A pairing was taken while this waited (resume, a signal): it is in effect and followed from
      // there on; taken again here, it would be torn down, or overwritten by this older read.
      if (this.adoptions > 0) return;
      // Without a way to read first, adopted here and now (the tunnel opens before start() returns).
      const adopting = slot && this.adoptWithPath(slot);
      if (adopting) await adopting;
    })());

  offer = (url: string | null): void => {
    const paths = this.options.paths;
    const pairing = this.pairing;
    if (!paths || !pairing || this.closed) return;
    this.offered = url !== null && allowedDirect(url, paths.allowed) ? url : null;
    const updated = withOffer(this.record, pairing.generation, url, paths.allowed);
    if (updated) this.keepAddress(updated);
    // Until the pairing's record is read, nothing is decided from it.
    if (this.adopting) return this.set({});
    // A probe of an address the host no longer gives proves nothing: dropped, the new one is tried.
    if (this.probe && this.probe.directUrl !== this.offered) this.voidProbe();
    const decision = this.decision();
    if (decision.open === 'relay' && decision.probe !== undefined) this.probeDirect(decision.probe);
    // A tunnel (or a switch) to an address the host withdrew or changed goes the way the record says now.
    this.followRecord();
  };

  usePath = (choice: PathChoice): void => {
    const paths = this.options.paths;
    const pairing = this.pairing;
    if (!paths || !pairing || this.closed) return;
    this.keepPath(afterChoice(this.record, pairing.generation, choice, this.offered ?? null, paths.allowed));
    this.voidProbe();
    if (this.sameWay()) return;
    this.replaceTunnel();
  };

  /**
   * Try now (the page's 重试): a wait for the next automatic try ends. A host whose identity failed is
   * tried again only when the user asks (`identity`, C-O4): with the same pinned key, so nothing
   * trusts another; a relay that broke one handshake does not end the pairing by itself.
   */
  retry = ({ identity = false }: { identity?: boolean } = {}): void => {
    const { status } = this.state;
    if (!this.pairing || this.closed || ['unpaired', 'storage_failed'].includes(status)) return;
    if (status === 'identity_failed') {
      if (!identity) return;
      this.set({ status: 'connecting', since: this.now(), retryAt: undefined });
    }
    if (!this.live) this.open();
  };

  /** The user read the notice about writes whose outcome is unknown. */
  acknowledge = (): void => this.set({ unknown: 0 });

  /** The browser can see the outage before a half-open socket notices it. */
  networkLost = (): void => {
    if (!this.outageCounted) this.noteOutage('reconnecting', this.now());
  };

  /**
   * Back in the foreground: the pairing is read again (another tab may have changed it). After a
   * while away or a freeze (`handshake`), the old tunnel is not trusted to still be there: a new
   * handshake, and with it the versions, comes before anything else.
   */
  resume = async ({ handshake }: { handshake: boolean } = { handshake: true }): Promise<void> => {
    const slot = await this.readSlot();
    if (!slot) return;
    if (this.changed(slot)) return this.pairingChanged(slot);
    if (slot.status === 'paired') this.pairing = slot.pairing;
    if ((await this.rereadPath()) || !handshake) return;
    const old = this.live;
    this.live = undefined;
    if (old) this.dispose(old);
    // A probe from before a freeze proves nothing: tried again on the new handshake.
    const probing = this.probe !== undefined;
    this.voidProbe();
    this.voidSwitch();
    if (['identity_failed', 'unpaired', 'storage_failed'].includes(this.state.status) || this.state.stopped) return;
    this.open();
    const decision = this.decision();
    if (probing && decision.open === 'relay' && decision.probe !== undefined) this.probeDirect(decision.probe);
  };

  /**
   * 退出登录 (security review 5): the user's word, kept on this device whatever the host can hear
   * now. The login is cleared in IndexedDB with a new revision (a tombstone no late renewal
   * overwrites) and the other tabs told; only then is the host asked, once, to end the login as it
   * was, on the tunnel bound to it or a new one, for a few seconds at most. IndexedDB refusing is
   * said, never taken as logged out; the host is asked all the same, and once it has heard, the
   * login left here is no use to anyone.
   */
  logout = async (): Promise<LogoutResult> => {
    await this.starting;
    const pairing = this.pairing;
    if (!pairing) return { local: 'cleared', host: 'ended' };
    this.preauth.clear();
    let local: LogoutResult['local'] = 'cleared';
    let ended: string | null;
    try {
      const done = await this.options.store.logout(pairing.generation);
      ended = done.ended;
      if (done.pairing?.generation === pairing.generation) this.pairing = done.pairing;
    } catch {
      local = 'failed';
      ended = pairing.session?.value ?? null;
    }
    if (local === 'cleared') this.options.tabs?.post({ generation: pairing.generation, kind: 'logout' });
    // A tunnel that carried the login is bound to it for life: no request of this tab goes on it now.
    const live = this.live;
    const bound = live && !live.anonymous ? live : undefined;
    if (bound) {
      this.live = undefined;
      if (!bound.ready) this.dispose(bound);
    }
    if (this.state.status === 'connected') this.set({ status: 'auth_required' });
    if (!ended) return { local, host: 'ended' };
    const host = await within(LOGOUT_WAIT_MS, this.farewell(ended, bound?.ready ? bound : undefined), {
      host: 'unknown' as const,
    });
    return { local, ...host };
  };

  /**
   * The host asked to end the login whose value this is: on the tunnel already bound to it, else on
   * one the request binds (no other request uses it after). Sent once, never again by itself.
   */
  private async farewell(
    value: string,
    bound: Live | undefined,
  ): Promise<{ host: 'ended' | 'unknown' } | { host: 'not_sent'; reason: string }> {
    let live: Live;
    try {
      live = bound ?? (await this.ensure());
    } catch (error) {
      return {
        host: 'not_sent',
        reason: error instanceof ApiError && error.detail ? error.detail : refusalReason(this.state),
      };
    }
    live.anonymous = false;
    if (this.live === live) this.live = undefined;
    try {
      const answer = await live.http.fetch('/api/auth/logout', {
        method: 'POST',
        headers: [['cookie', `${SESSION_COOKIE}=${value}`]],
        body: undefined,
      });
      // Read to its end, after which the tunnel closes; a 401 is a login the host no longer has.
      void drain(answer.body);
      return answer.status < 300 || answer.status === 401 ? { host: 'ended' } : { host: 'unknown' };
    } catch (error) {
      if (error instanceof TunnelRequestError && (!error.sent || error.code === 'not_sent'))
        return { host: 'not_sent', reason: refusalReason(this.state) };
      return { host: 'unknown' };
    } finally {
      this.retireWhenIdle(live, RETAIN_LOGIN_CHANNEL_MS);
    }
  }

  /**
   * Forgets the host on this device: the pairing and its login cleared, the other tabs told, the
   * tunnel closed. Phase 4's 断开这台主机 calls it, after clearing what the page holds.
   */
  disconnect = async (): Promise<void> => {
    const generation = await this.options.store.disconnect();
    this.options.tabs?.post({ generation, kind: 'disconnect' });
    this.pairingChanged({ status: 'unpaired', generation });
  };

  /**
   * Done with this connection without touching the slot (a pairing that was given up or has been
   * kept; a disconnect whose clearing IndexedDB refused): the tunnel closed, nothing tried again,
   * whatever waited refused.
   */
  close = (status: 'unpaired' | 'disconnect_failed' = 'unpaired'): void => {
    this.closed = true;
    this.voidProbe();
    this.voidSwitch();
    this.closeRetiring();
    this.adopting = undefined;
    this.adoptions += 1;
    this.offered = undefined;
    const old = this.live;
    this.live = undefined;
    if (old) this.dispose(old);
    clearTimeout(this.retryTimer);
    clearTimeout(this.stableTimer);
    this.retryTimer = undefined;
    this.pairing = undefined;
    this.preauth.clear();
    for (const waiter of this.readyWaiters.splice(0)) waiter.reject(notSent('closed'));
    for (const waiter of this.discoveryWaiters.splice(0)) waiter.reject(notSent('closed'));
    this.set({ status, retryAt: undefined });
  };

  /** The push channel over the tunnel. */
  createEventSource = (url: string): EventSourceLike => createTunnelEventSource(url, this.fetch);

  fetch = async (input: string, init: RequestInit & { onSent?: (bytes: number) => void } = {}): Promise<Response> => {
    const url = new URL(input, 'https://page.invalid');
    const path = url.pathname + url.search;
    const method = (init.method ?? 'GET').toUpperCase() as TunnelRequestInit['method'];
    if (url.pathname === '/api/version' && method === 'GET') return this.versionResponse();
    // Logging out is one way however the page asks: here first, then the host (`logout`).
    if (url.pathname === '/api/auth/logout' && method === 'POST') return this.logoutResponse();
    if (init.signal?.aborted) throw abortError();
    const write = method !== 'GET' && method !== 'HEAD';
    const counted =
      write &&
      !(method === 'POST' && (HARMLESS_POSTS.has(url.pathname) || sentById(url.pathname, init.body))) &&
      !(method === 'PUT' && STREAM_SESSIONS.test(url.pathname));
    // A write goes out only for the pairing IndexedDB holds now: another tab may have changed it.
    if (write) await this.checkPairing();
    // An event stream is ended by this connection when its tunnel is replaced (its owner opens another);
    // the caller's signal is followed from now, while the tunnel may still be on its way.
    const stream = isEventStream(init.headers) ? new AbortController() : undefined;
    if (stream) init.signal?.addEventListener('abort', () => stream.abort(), { once: true });
    const asked = this.pairing?.generation;
    const live = await this.ensure();
    // Waited through another pairing (a new one's record being read): not for this host.
    if (this.pairing?.generation !== asked) throw notSent('pairing_changed');
    if (stream) live.streams.add(stream);
    const pairing = this.pairing!;
    const sentWith: SentWith = { generation: pairing.generation, loginRevision: pairing.loginRevision };
    const cookie = cookieHeader(url.pathname, pairing.session ?? undefined, this.preauth, this.now());
    const withLogin = cookie?.split('; ').some((pair) => pair.startsWith(`${SESSION_COOKIE}=`)) ?? false;
    if (withLogin) live.anonymous = false;
    let tunnel: TunnelResponse;
    try {
      tunnel = await live.http.fetch(path, {
        method,
        headers: requestHeaders(init.headers, cookie),
        body: await requestBody(init.body),
        onSent: init.onSent,
        signal: stream?.signal ?? init.signal ?? undefined,
      });
    } catch (error) {
      throw this.failure(error, write, counted, live);
    }
    // Answered for a pairing that is gone: nothing of it is used.
    if (this.pairing?.generation !== sentWith.generation) {
      void tunnel.body.cancel().catch(() => undefined);
      throw abortError();
    }
    await this.takeCookies(tunnel.headers, sentWith);
    if (tunnel.status === 401 && withLogin) this.loginRefused(live);
    return this.response(tunnel, method, write, counted, live);
  };

  /** POST /api/auth/logout as the page's fetch answers it: 204 once the login is gone here, whatever the host heard. */
  private async logoutResponse(): Promise<Response> {
    const { local } = await this.logout();
    if (local === 'failed') throw storageError();
    return new Response(null, { status: 204 });
  }

  // ---- the answer --------------------------------------------------------------------------

  /** The Response the page reads: Set-Cookie taken out, the body's failure kept for the API client. */
  private response(tunnel: TunnelResponse, method: string, write: boolean, counted: boolean, live: Live): Response {
    const headers = new Headers();
    for (const [name, value] of tunnel.headers) if (name.toLowerCase() !== 'set-cookie') headers.append(name, value);
    if (method === 'HEAD' || NO_BODY.has(tunnel.status)) {
      // Nothing to read, but the answer is complete only at its end.
      void drain(tunnel.body);
      return new Response(null, { status: tunnel.status, headers });
    }
    const reader = tunnel.body.getReader();
    let failed: ApiError | undefined;
    const body = new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          try {
            const { done, value } = await reader.read();
            if (done) controller.close();
            else controller.enqueue(value);
          } catch (error) {
            failed = this.failure(error, write, counted, live) as ApiError;
            controller.error(failed);
          }
        },
        cancel: (reason) => reader.cancel(reason),
      },
      { highWaterMark: 0 },
    );
    const response = new Response(body, { status: tunnel.status, headers });
    tunnelWireBytes.set(response, tunnel.wireBytes);
    markBodyFailure(response, () => failed);
    return response;
  }

  /** What a failed request means for the page; `counted`: a write whose unknown outcome the page says (not a harmless POST). */
  private failure(error: unknown, write: boolean, counted: boolean, live: Live): unknown {
    if (!(error instanceof TunnelRequestError))
      return error instanceof ApiError || error instanceof DOMException ? error : notSent(String(error));
    if (error.code === 'aborted') return abortError();
    // Queued when its tunnel ended: the reason is what the page now shows.
    if (error.code === 'not_sent') return refusalError(this.state);
    if (!error.sent || error.code === 'request_limit') return notSent(error.code);
    if (!write) return new ApiError(0, 'network_error', '没有收到主机完整的回答', cutReason(error.host, live.end));
    if (counted) this.set({ unknown: this.state.unknown + 1 });
    return new OutcomeUnknownError(error.code);
  }

  /** The cookies the host set, kept as the jar's rules say; the login is written only for the login it was sent with. */
  private async takeCookies(headers: [string, string][], sentWith: SentWith): Promise<void> {
    for (const [name, value] of headers) {
      if (name.toLowerCase() !== 'set-cookie') continue;
      const change = readSetCookie(value, this.now());
      if (!change) continue;
      if (change.kind === 'preauth')
        this.preauth.set(change.name, { value: change.value, expiresAt: change.expiresAt });
      else if (change.kind === 'preauth_cleared') this.preauth.delete(change.name);
      else {
        let written: 'written' | 'stale';
        try {
          written = await this.options.store.writeSession(sentWith, change);
        } catch {
          throw storageError();
        }
        if (written === 'stale') continue;
        this.pairing = (await this.options.store.paired().catch(() => undefined)) ?? this.pairing;
        this.options.tabs?.post({ generation: sentWith.generation, kind: 'credentials-changed' });
        if (change.kind === 'session' && this.state.status === 'auth_required') this.set({ status: 'connected' });
      }
    }
  }

  /**
   * The host refused the login this tunnel carried: the tunnel stays bound to it for life, so a new
   * login needs a new one. The old one closes once its streams are done.
   */
  private loginRefused(live: Live): void {
    this.set({ status: 'auth_required' });
    if (this.live !== live) return;
    this.live = undefined;
    this.retireWhenIdle(live, RETAIN_LOGIN_CHANNEL_MS);
  }

  /**
   * Closes a tunnel no new request uses, after what is on it finished (the relay drops what is unsent),
   * at the latest after `deadlineMs` (Infinity: a tunnel left for another way). Closed at once when the pairing changes or the connection closes.
   */
  private retireWhenIdle(live: Live, deadlineMs: number): void {
    this.retiring.add(live);
    const started = this.now();
    const check = () => {
      if (!this.retiring.has(live)) return;
      if (live.http.size === 0 || this.now() - started >= deadlineMs) {
        this.retiring.delete(live);
        return this.dispose(live);
      }
      setTimeout(check, 50);
    };
    check();
  }

  /**
   * The tunnel the connection went another way from: requests on it finish there however long they
   * take, each sent once; its event streams, which never finish, end now and are opened again on the
   * new tunnel by their owners (the push channel at once, onTunnelReplaced).
   */
  private retireOld(old: Live): void {
    if (!old.ready) return this.dispose(old);
    for (const stream of old.streams) stream.abort();
    this.retireWhenIdle(old, Infinity);
  }

  /** The pairing changed or the connection closed: nothing more goes out on an old tunnel, queued or not. */
  private closeRetiring(): void {
    for (const live of this.retiring) this.dispose(live);
    this.retiring.clear();
  }

  // ---- the version bootstrap ---------------------------------------------------------------

  /** GET /api/version, answered from the encrypted discovery of the current or next tunnel. */
  private async versionResponse(): Promise<Response> {
    const host = await this.discovery();
    return new Response(JSON.stringify(host), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        [API_VERSION_HEADER]: String(host.apiVersion),
        [TUNNEL_VERSION_HEADER]: String(host.tunnelVersion),
      },
    });
  }

  private async discovery(): Promise<VersionInfo> {
    // The page asks as it starts, before the pairing may have been read: waited for here, which is
    // why hosted-app.tsx calls start() before startRuntime (until then `starting` is unset).
    await this.starting;
    await this.adopting;
    if (this.live?.ready && this.live.host) return this.live.host;
    const unheard = this.unheard;
    this.unheard = undefined;
    if (unheard && this.state.status === 'version_blocked') return unheard;
    const { status } = this.state;
    if (['unpaired', 'identity_failed', 'storage_failed'].includes(status) || this.state.stopped || !this.pairing)
      throw refusalError(this.state);
    if (WAITING.includes(status) && this.retryTimer !== undefined) throw refusalError(this.state);
    // A version_blocked page asking again shakes hands again: the host may have been upgraded.
    if (!this.live) this.open();
    // Set to direct with no address to use: nothing was opened.
    if (!this.live) throw refusalError(this.state);
    return new Promise((resolve, reject) => this.discoveryWaiters.push({ resolve, reject }));
  }

  // ---- the tunnel's life -------------------------------------------------------------------

  /** A ready tunnel for a request: an idle one is opened, one on its way waited for. */
  private ensure(): Promise<Live> {
    if (this.live?.ready) return Promise.resolve(this.live);
    // A new pairing's way is being read: its first tunnel opens after.
    if (this.adopting) return this.adopting.then(() => this.ensure());
    const { status } = this.state;
    if (
      !this.pairing ||
      ['unpaired', 'identity_failed', 'storage_failed', 'version_blocked'].includes(status) ||
      this.state.stopped
    )
      return Promise.reject(refusalError(this.state));
    if (WAITING.includes(status) && !this.live) return Promise.reject(refusalError(this.state));
    if (!this.live) this.open();
    if (!this.live) return Promise.reject(refusalError(this.state));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((waiter) => waiter !== entry);
        reject(notSent('timeout'));
      }, READY_WAIT_MS);
      const entry: Waiter<Live> = {
        resolve: (live) => {
          clearTimeout(timer);
          resolve(live);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      this.readyWaiters.push(entry);
    });
  }

  /**
   * Opens the tunnel the way the record says. `quiet`: in place of a connected one (a switch), which
   * is not an outage: the status stays connected while it is on its way.
   */
  private open(quiet = false): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const pairing = this.pairing;
    if (!pairing || this.live || this.closed || this.adopting) return;
    // A new handshake: what an earlier one found is not the answer any more.
    this.unheard = undefined;
    const decision = this.decision();
    if (decision.open === 'direct' && decision.url === null) {
      // Set to direct with no address this build takes: said as unreachable, never the relay instead.
      if (this.state.path !== 'direct') this.set({ path: 'direct' });
      return this.later('direct_unreachable');
    }
    const live = this.tunnel(pairing, decision.open === 'direct' ? decision.url! : undefined);
    this.live = live;
    const { status } = this.state;
    const path = decision.open;
    if (status === 'connected' && !quiet)
      this.set({ status: 'reconnecting', since: this.now(), retryAt: undefined, path });
    else if (['unpaired', 'storage_failed', 'connecting'].includes(status))
      this.set({ status: 'connecting', retryAt: undefined, path });
    else if (this.state.path !== path) this.set({ path });
  }

  /** A tunnel to the pairing's host: through its relay, or to the direct address. */
  private tunnel(pairing: Pairing, directUrl: string | undefined): Live {
    const live = {} as Live;
    live.directUrl = directUrl;
    live.ready = false;
    live.anonymous = true;
    live.host = undefined;
    live.end = undefined;
    live.streams = new Set();
    live.http = new TunnelHttp(
      { buffered: () => live.channel.buffered(), send: (metadata, body) => live.channel.send(metadata, body) },
      this.options.versions,
    );
    live.channel = new TunnelChannel({
      relayUrl: pairing.relayUrl,
      hostId: pairing.hostId,
      pin: base64urlBytes(pairing.pinnedKey)!,
      versions: this.options.versions,
      createSocket: this.options.createSocket,
      // While the browser's sheet asks for the local network, opening waits for the user.
      ...(directUrl
        ? { direct: { url: directUrl, connectDeadline: this.options.paths?.permission() !== 'prompt' } }
        : {}),
      onReady: (host) => {
        if (this.probe === live) return this.probed(live, host);
        if (this.switching === live) return this.switched(live, host);
        this.ready(live, host);
      },
      onFrame: (metadata, body) => {
        try {
          live.http.receive(metadata, body);
        } catch {
          live.channel.close('dropped');
        }
      },
      onEnd: (end) => this.ended(live, end),
      onRtt: (rttMs) => {
        if (this.live === live) this.set({ rttMs });
      },
    });
    return live;
  }

  private ready(live: Live, host: VersionInfo): void {
    if (this.live !== live) return live.channel.close();
    live.ready = true;
    live.host = host;
    this.outageCounted = false;
    clearTimeout(this.stableTimer);
    this.stableTimer = setTimeout(() => (this.failures = 0), STABLE_MS);
    this.set({
      status: this.state.status === 'auth_required' ? 'auth_required' : 'connected',
      path: live.directUrl ? 'direct' : 'relay',
      retryAt: undefined,
      host: undefined,
      stopped: false,
      connectedOnce: true,
      connectedAt: this.now(),
      rttMs: undefined,
    });
    for (const waiter of this.discoveryWaiters.splice(0)) waiter.resolve(host);
    for (const waiter of this.readyWaiters.splice(0)) waiter.resolve(live);
    this.options.onDiscovered?.();
  }

  private ended(live: Live, end: ChannelEnd): void {
    live.end = end;
    // Whether anything was on it, before closing fails what was.
    const idle = live.http.size === 0;
    live.http.close();
    this.retiring.delete(live);
    if (this.probe === live) return this.probeFailed(live);
    if (this.switching === live) {
      // The other way did not get through: said as such, never back to the old tunnel by itself.
      this.switching = undefined;
      const old = this.live;
      this.live = live;
      if (old) this.retireOld(old);
      this.set({ path: live.directUrl ? 'direct' : 'relay' });
    }
    if (this.live !== live) return;
    this.live = undefined;
    if (this.switching) return this.carryOn(live, idle);
    clearTimeout(this.stableTimer);
    if (end.kind === 'version_mismatch') {
      const asking = this.discoveryWaiters.splice(0);
      for (const waiter of asking) waiter.resolve(end.host);
      if (asking.length === 0) this.unheard = end.host;
    }
    this.settle(live, end, idle);
    this.noteOutage();
    // What waited for this tunnel was not sent: the reason is what the page shows now.
    const refusal = refusalError(this.state);
    for (const waiter of this.readyWaiters.splice(0)) waiter.reject(refusal);
    for (const waiter of this.discoveryWaiters.splice(0)) waiter.reject(refusal);
    if (end.kind === 'version_mismatch') this.options.onDiscovered?.();
  }

  /**
   * One outage can be seen first by the browser and later by the tunnel. Keep its first time and
   * update its reason as retries learn more. A foreground handshake alone is not an outage.
   */
  private noteOutage(status = this.state.status, at = this.state.downSince): void {
    if (!this.state.connectedOnce || at === undefined) return;
    const { lastEnd, reconnects } = this.state;
    const counted = this.outageCounted;
    this.outageCounted = true;
    this.set({
      rttMs: undefined,
      reconnects: counted ? reconnects : reconnects + 1,
      lastEnd: { status, at: counted ? (lastEnd?.at ?? at) : at },
    });
  }

  /** The connection's state once its tunnel ended this way; `idle`: nothing was on it. */
  private settle(live: Live, end: ChannelEnd, idle: boolean): void {
    const wasReady = live.ready;
    if (live.directUrl) return this.settleDirect(end, wasReady, wasReady && live.anonymous && idle);
    switch (end.kind) {
      case 'closed':
        return;
      case 'identity_failed':
        return this.set({ status: 'identity_failed', retryAt: undefined });
      case 'version_mismatch':
        return this.set({ status: 'version_blocked', host: end.host, retryAt: undefined });
      case 'relay_unreachable':
        return this.later('relay_unreachable');
      case 'timeout':
        return this.later(end.paired ? 'host_offline' : 'relay_unreachable');
      case 'dropped':
        return this.later(wasReady ? 'reconnecting' : 'host_offline');
      case 'relay_error':
        if (end.code === 'rate_limited' || end.code === 'capacity')
          return this.later('busy', Math.min(Math.max(end.retryAfterMs ?? 1000, 1000), 30_000));
        if (end.code === 'unsupported_relay_protocol')
          return this.set({ status: 'relay_unreachable', stopped: true, retryAt: undefined });
        // The relay ends an anonymous tunnel after a minute idle; the next request opens a new one.
        if (end.code === 'timeout' && wasReady && live.anonymous && idle) return;
        return this.later(wasReady && end.code === 'timeout' ? 'reconnecting' : 'host_offline');
    }
  }

  /**
   * A direct tunnel ended: no relay to say why. One that was never ready could not reach the host;
   * an anonymous one closed while idle (the host's minute without a login, or anything else) is not
   * an outage, the next request opens another (关键决策 12, without looking at the close code).
   */
  private settleDirect(end: ChannelEnd, wasReady: boolean, idleAnonymous: boolean): void {
    if (end.kind === 'closed') return;
    if (end.kind === 'identity_failed') return this.set({ status: 'identity_failed', retryAt: undefined });
    if (end.kind === 'version_mismatch')
      return this.set({ status: 'version_blocked', host: end.host, retryAt: undefined });
    if (idleAnonymous) return;
    return this.later(wasReady ? 'reconnecting' : 'direct_unreachable');
  }

  /** Waits and tries again, longer each time it fails in a row. */
  private later(status: ConnectionStatus, atLeastMs = 0): void {
    const base = BACKOFF_S[Math.min(this.failures, BACKOFF_S.length - 1)]! * 1000;
    const delay = Math.max(Math.round(base * (0.8 + this.random() * 0.4)), atLeastMs);
    this.failures += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.open();
    }, delay);
    const keep = status === 'reconnecting' && this.state.status === 'auth_required';
    // `since` stays while the status does: an offline host is timed from its first failure, through
    // the automatic tries and 现在重试 alike (open() leaves the status be), for LONG_OFFLINE_MS
    // (connection-notice.ts). Resetting it here would keep 断开这台主机 from ever being offered.
    this.set({
      status: keep ? 'auth_required' : status,
      retryAt: this.now() + delay,
      since: this.state.status === status ? this.state.since : this.now(),
    });
  }

  private dispose(live: Live): void {
    live.channel.close();
    live.http.close();
  }

  // ---- the pairing -------------------------------------------------------------------------

  private async readSlot(): Promise<SlotState | undefined> {
    if (this.closed) return undefined;
    try {
      return await this.options.store.read();
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      this.set({ status: 'storage_failed', retryAt: undefined });
      return undefined;
    }
  }

  private adopt(slot: SlotState): void {
    if (slot.status === 'unpaired') {
      this.pairing = undefined;
      return this.set({ status: 'unpaired', hostName: null, retryAt: undefined });
    }
    this.pairing = slot.pairing;
    this.set({ hostName: slot.pairing.hostName, status: 'connecting', since: this.now() });
    this.open();
  }

  /**
   * Takes the slot's pairing with its way to the host read first, so that its first tunnel already
   * goes that way (another tab may have paired and chosen direct). A record IndexedDB will not give is
   * said as storage_failed, never taken as undecided: that could open the relay for a page set to direct.
   */
  private adoptWithPath(slot: SlotState): Promise<void> | undefined {
    if (slot.status !== 'paired' || !this.options.paths) {
      this.adopt(slot);
      return undefined;
    }
    const { pairing } = slot;
    this.pairing = pairing;
    this.set({ hostName: pairing.hostName, status: 'connecting', since: this.now() });
    const run = ++this.adoptions;
    const adopting = (async () => {
      const read = await this.readPath(pairing.generation);
      if (run !== this.adoptions) return;
      this.adopting = undefined;
      if (this.closed || this.pairing?.generation !== pairing.generation) return;
      if (!read.ok) {
        // Not taken: the next resume() reads the slot as a change and tries again.
        this.pairing = undefined;
        return this.set({ status: 'storage_failed', retryAt: undefined });
      }
      this.record = read.record;
      this.open();
    })();
    this.adopting = adopting;
    return adopting;
  }

  private changed(slot: SlotState): boolean {
    if (slot.status === 'unpaired') return this.pairing !== undefined;
    return slot.pairing.generation !== this.pairing?.generation;
  }

  /** Before a write: IndexedDB still holds this tab's pairing (and the login of now). */
  private async checkPairing(): Promise<void> {
    let slot: SlotState;
    try {
      slot = await this.options.store.read();
    } catch {
      throw storageError();
    }
    if (this.changed(slot)) {
      this.pairingChanged(slot);
      throw notSent('pairing_changed');
    }
    if (slot.status === 'paired') this.pairing = slot.pairing;
  }

  /** Another pairing (or none) is in the slot: nothing of the old one carries over. */
  private pairingChanged(slot: SlotState): void {
    const old = this.live;
    this.live = undefined;
    if (old) this.dispose(old);
    this.voidProbe();
    this.voidSwitch();
    this.closeRetiring();
    this.adopting = undefined;
    this.adoptions += 1;
    this.record = undefined;
    this.offered = undefined;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.preauth.clear();
    this.failures = 0;
    this.unheard = undefined;
    for (const waiter of this.readyWaiters.splice(0)) waiter.reject(notSent('pairing_changed'));
    for (const waiter of this.discoveryWaiters.splice(0)) waiter.reject(new TypeError('pairing changed'));
    this.outageCounted = false;
    this.set({
      unknown: 0,
      host: undefined,
      stopped: false,
      connectedOnce: false,
      rttMs: undefined,
      connectedAt: undefined,
      downSince: undefined,
      reconnects: 0,
      lastEnd: undefined,
    });
    this.options.onPairingChanged?.();
    // Another tab may have paired and chosen already: read before anything opens.
    void this.adoptWithPath(slot);
  }

  private async signal(signal: TabSignal): Promise<void> {
    const slot = await this.readSlot();
    if (!slot) return;
    if (signal.kind === 'disconnect' || this.changed(slot)) return this.pairingChanged(slot);
    if (slot.status !== 'paired') return;
    const before = this.pairing;
    this.pairing = slot.pairing;
    if (signal.kind === 'path') {
      await this.rereadPath();
      return;
    }
    if (signal.kind === 'logout' && before?.session) {
      // This tab's tunnel may be bound to the login that just ended.
      const live = this.live;
      if (live && !live.anonymous) {
        this.live = undefined;
        this.retireWhenIdle(live, RETAIN_LOGIN_CHANNEL_MS);
      }
      this.set({ status: 'auth_required' });
      this.options.onLoggedOut?.();
    } else if (signal.kind === 'credentials-changed' && slot.pairing.session && this.state.status === 'auth_required') {
      this.set({ status: 'connected' });
    }
  }

  // ---- the way to the host (path.ts) -------------------------------------------------------

  /** Which way to open now, by the record in memory; the relay without `paths`. */
  private decision(): ReturnType<typeof pathDecision> {
    const paths = this.options.paths;
    const pairing = this.pairing;
    if (!paths || !pairing) return { open: 'relay' };
    return pathDecision({
      record: this.record,
      offer: this.offered ?? null,
      allowed: paths.allowed,
      generation: pairing.generation,
    });
  }

  /** The tunnel in use (or on its way; without one, the way of the last) already goes the way the record says. */
  private sameWay(): boolean {
    const live = this.switching ?? this.live;
    if (!live) return this.decision().open === this.state.path;
    return this.goesTheWay(live);
  }

  private goesTheWay(live: Live): boolean {
    const decision = this.decision();
    return decision.open === 'direct' ? live.directUrl === decision.url : live.directUrl === undefined;
  }

  /** Failing to read is not the same as no record: what this page knows then stands. */
  private async readPath(generation: number): Promise<{ ok: true; record: PathRecord | undefined } | { ok: false }> {
    try {
      return { ok: true, record: await this.options.paths?.read(generation) };
    } catch {
      return { ok: false };
    }
  }

  /**
   * Changed here first (this tab goes the new way at once), then kept; the other tabs are told only
   * once IndexedDB has committed it, or they would read the record of before. A write that fails is
   * not said (this page goes on with it, the next one finds nothing decided) and not told. Refused
   * because another tab decided first: theirs is read back.
   */
  private keepPath(record: PathRecord): void {
    this.record = record;
    const paths = this.options.paths;
    if (!paths) return;
    void paths.write(record).then(
      (result) => {
        if (result === 'written') this.options.tabs?.post({ generation: record.generation, kind: 'path' });
        else void this.rereadPath();
      },
      () => undefined,
    );
  }

  /** The host's address, changed here and in IndexedDB's record without touching the choice kept there. */
  private keepAddress(record: PathRecord): void {
    this.record = record;
    void this.options.paths?.writeAddress(record.generation, record.directUrl).catch(() => undefined);
  }

  /**
   * The record as IndexedDB holds it now (another tab changed it, or this page came back): a decision
   * cancels a probe, and a way other than the tunnel's replaces it. True when it did.
   */
  private async rereadPath(): Promise<boolean> {
    const pairing = this.pairing;
    if (!this.options.paths || !pairing) return false;
    const read = await this.readPath(pairing.generation);
    if (this.closed || this.pairing?.generation !== pairing.generation || !read.ok) return false;
    const { record } = read;
    this.record = record;
    if (record) this.voidProbe();
    return this.followRecord();
  }

  /** The tunnel (or the switch) goes another way than the record says now: replaced. True when it was. */
  private followRecord(): boolean {
    // Stopped for a reason of its own (the host's identity, the versions…): the next try goes the new way.
    if (this.sameWay() || STAYS.includes(this.state.status) || this.state.stopped) {
      this.set({});
      return false;
    }
    this.replaceTunnel();
    return true;
  }

  /**
   * Another tunnel the way the record says, in place of the one of now; the backoff starts over.
   * Connected, it is not an outage: the new one opens beside the one in use, which carries the
   * requests and is what the state says (its way, its latency) until the new one is ready
   * (switched); what is on it finishes there. Not connected, the new one opens in its place.
   */
  private replaceTunnel(): void {
    this.voidProbe();
    this.voidSwitch();
    const { status } = this.state;
    const pairing = this.pairing;
    if (!pairing || this.closed || ['unpaired', 'storage_failed', 'disconnect_failed'].includes(status)) return;
    const old = this.live;
    // Switched back before the other way was ready: the tunnel of now already goes this way.
    if (old && this.goesTheWay(old)) return this.set({});
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.failures = 0;
    const decision = this.decision();
    if (old?.ready && isUp(status) && !(decision.open === 'direct' && decision.url === null)) {
      this.switching = this.tunnel(pairing, decision.open === 'direct' ? decision.url! : undefined);
      return this.set({});
    }
    this.live = undefined;
    if (old) this.retireOld(old);
    if (!isUp(status))
      this.set({
        status: this.state.connectedOnce ? 'reconnecting' : 'connecting',
        since: this.now(),
        retryAt: undefined,
        stopped: false,
      });
    this.open(true);
  }

  /** The other way is ready: it takes the place of the tunnel of now, which finishes what is on it. */
  private switched(next: Live, host: VersionInfo): void {
    this.switching = undefined;
    const old = this.live;
    const wasUp = !!old?.ready && isUp(this.state.status);
    this.live = next;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.ready(next, host);
    if (old) this.retireOld(old);
    if (wasUp) this.options.onTunnelReplaced?.();
  }

  /** The tunnel in use ended while the other way was on its way: that one carries on in its place. */
  private carryOn(ended: Live, idle: boolean): void {
    const next = this.switching!;
    this.switching = undefined;
    this.live = next;
    clearTimeout(this.stableTimer);
    // No tunnel is ready now: not said as connected. One the relay ended idle without a login is not
    // counted as an outage (as settle() has it), the rest are.
    this.set({
      status: 'reconnecting',
      since: this.now(),
      retryAt: undefined,
      path: next.directUrl ? 'direct' : 'relay',
      rttMs: undefined,
    });
    if (!(ended.ready && ended.anonymous && idle)) this.noteOutage();
  }

  /** Not decided yet and the host gave its address: one tunnel straight to it, beside the one in use. */
  private probeDirect(url: string): void {
    const pairing = this.pairing;
    if (this.probe || this.closed || !pairing) return;
    this.probe = this.tunnel(pairing, url);
  }

  /** The probe worked: kept as direct, told to the other tabs, and it takes the place of the tunnel of now. */
  private probed(probe: Live, host: VersionInfo): void {
    this.probe = undefined;
    const pairing = this.pairing;
    const decided = pairing && afterProbe(this.record, pairing.generation, probe.directUrl!, true);
    // Only for the address the host gives now (it may have withdrawn or changed it meanwhile).
    if (!pairing || !decided || probe.directUrl !== this.offered) return probe.channel.close();
    this.keepPath(decided);
    const old = this.live;
    const wasUp = !!old?.ready && isUp(this.state.status);
    this.live = probe;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.ready(probe, host);
    if (old) this.retireOld(old);
    if (wasUp) this.options.onTunnelReplaced?.();
  }

  /** The probe did not get through (in time): kept as the relay; the tunnel in use is not touched. */
  private probeFailed(probe: Live): void {
    this.probe = undefined;
    const pairing = this.pairing;
    const decided = pairing && afterProbe(this.record, pairing.generation, probe.directUrl!, false);
    if (!pairing || !decided) return;
    this.keepPath(decided);
    this.set({});
  }

  /** A probe whose answer no longer counts (closed, another pairing, the user chose): closed, nothing kept. */
  private voidProbe(): void {
    const probe = this.probe;
    this.probe = undefined;
    if (probe) this.dispose(probe);
  }

  /** A switch on its way that no longer counts (chosen again, another pairing, closed). */
  private voidSwitch(): void {
    const next = this.switching;
    this.switching = undefined;
    if (next) {
      this.dispose(next);
      this.set({});
    }
  }

  /** The permission sheet was answered: direct sockets opened while it was up get their deadline now. */
  private permissionChanged(): void {
    if (this.options.paths?.permission() === 'prompt') return;
    for (const live of [this.live, this.probe, this.switching]) if (live?.directUrl) live.channel.openDeadline();
  }

  private set(changes: Partial<ConnectionState>): void {
    const next = { ...this.state, ...changes };
    // Said from the tunnel itself, never set apart from it.
    next.switching = this.switching ? (this.switching.directUrl ? 'direct' : 'relay') : undefined;
    if (
      next.status !== this.state.status &&
      changes.since === undefined &&
      !['connecting', 'reconnecting'].includes(this.state.status)
    )
      next.since = this.now();
    // Away from an app that was shown: from here until it is up again, however the status changes.
    if (isUp(next.status)) next.downSince = undefined;
    else if (isUp(this.state.status) && next.connectedOnce) next.downSince = this.now();
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

/** The headers the host takes, the cookie the jar has for the path; the versions travel in the frame. */
function requestHeaders(init: HeadersInit | undefined, cookie: string | undefined): [string, string][] {
  const headers: [string, string][] = [];
  for (const [name, value] of new Headers(init)) if (REQUEST_HEADERS.has(name)) headers.push([name, value]);
  if (cookie) headers.push(['cookie', cookie]);
  return headers;
}

function isEventStream(headers: HeadersInit | undefined): boolean {
  return new Headers(headers).get('accept')?.includes('text/event-stream') ?? false;
}

/** Reads a body to its end, whatever it says: the answer is complete, and its stream done, only then. */
async function drain(body: ReadableStream<Uint8Array>): Promise<void> {
  const reader = body.getReader();
  try {
    while (!(await reader.read()).done);
  } catch {
    // Cut off: it is over all the same.
  }
}

function within<T, F>(ms: number, work: Promise<T>, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<F>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function requestBody(body: BodyInit | null | undefined): Promise<Uint8Array | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return new Uint8Array(await new Response(body).arrayBuffer());
}
