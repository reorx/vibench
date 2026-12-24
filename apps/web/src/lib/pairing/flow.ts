import type {
  PairingHost,
  PairingOffer,
  PairingUnavailableReason,
  PasskeyLinkState,
  VersionInfo,
  WebAuthnJSON,
} from '@vibench/http';
import { ApiError, createApiClient, OutcomeUnknownError, VersionMismatchError } from '../api/client.ts';
import { changePage, type PageSource, startChange } from '../connection/page-change.ts';
import { forgetReloads, type Reloader, type ReloadOutcome } from '../connection/reload.ts';
import {
  CLIENT_VERSIONS,
  type HostVersions,
  type VersionDirection,
  VersionGate,
  type VersionPair,
} from '../connection/version-gate.ts';
import { passkeyFailure, type WebAuthn } from '../passkey.ts';
import { pairingReasonOf } from './host-status.ts';
import type { SocketLike } from '../tunnel/channel.ts';
import { type ConnectionState, refusalError, TunnelConnection } from '../tunnel/connection.ts';
import {
  CandidateSlot,
  type KeepResult,
  type Pairing,
  type PairingInput,
  type PairingStore,
  StorageError,
} from '../tunnel/store.ts';
import type { TabSync } from '../tunnel/tabs.ts';

// Pairing this device with a host from its link (kb/plans/2026-10-29-hosted-pwa-relay/pairing-login.md
// 「配对信封与本地解析」「预认证、恢复与错误流程」). The link's relay, host and key are a candidate held
// in this page's memory (CandidateSlot), connected to over its own tunnel: the host has to prove the
// pinned key (Noise) and say the page's versions before the token goes to it. Only a valid token
// gets the host's name. A new passkey (one system verification) or the one this device already has
// logs in; only then is the pairing written to IndexedDB, with its login, in one transaction, and
// only into an empty slot. Nothing is written before, so giving up leaves nothing behind.

type LinkProblemCode =
  | 'passkey_link_used'
  | 'passkey_link_revoked'
  | 'passkey_link_expired'
  | 'passkey_link_invalid';

const LINK_CODES: readonly string[] = [
  'passkey_link_used',
  'passkey_link_revoked',
  'passkey_link_expired',
  'passkey_link_invalid',
];

/** What the host said of the link: good until `expiresAt`, with the host's own name; or why not. */
export type PairingLink =
  | { kind: 'valid'; host: PairingHost; expiresAt: string }
  | { kind: 'problem'; code: LinkProblemCode };

/** How the last thing tried on the ready page ended, when it did not pair. */
export type PairingNotice =
  /** Closed in the system's sheet (or it timed out): nothing to say, it can be tried again. */
  | { kind: 'cancelled' }
  /** This device already holds a passkey for this host: log in with it instead. */
  | { kind: 'exists' }
  /** Adding the passkey was sent and its answer lost: it may have been added; no adding again. */
  | { kind: 'unknown' }
  /** The passkey the system offered is not one this host has. */
  | { kind: 'no_passkey' }
  /** The passkey picked is another Mac's (every host shares one RP), or this one's before it joined the relay again: pick again. */
  | { kind: 'other_host' }
  /** The tunnel went while asking for options or logging in: nothing used up, try again. */
  | { kind: 'dropped' }
  | { kind: 'unsupported' }
  | { kind: 'error'; error: unknown };

export type PairingState =
  | { step: 'connecting' }
  /** Not through to the host for now (offline, the relay out of reach or busy); the connection tries again. */
  | { step: 'waiting'; connection: ConnectionState }
  /** Whoever answered could not prove the link's key: nothing is trusted, nothing kept. */
  | { step: 'identity_failed' }
  /** The host has other versions than this page: the page that goes with it is fetched, or why not (`outcome`). */
  | { step: 'version'; direction: VersionDirection; host: HostVersions; outcome: ReloadOutcome | undefined }
  | {
      step: 'ready';
      link: PairingLink;
      /** A passkey can still be added with this link (valid, and no adding of unknown outcome before). */
      canRegister: boolean;
      pending: 'register' | 'login' | undefined;
      notice: PairingNotice | undefined;
    }
  | { step: 'host_unavailable'; reason: PairingUnavailableReason }
  | { step: 'failed'; error: unknown }
  /** This device is paired already: a link never replaces a pairing. */
  | { step: 'already_paired'; hostName: string | null }
  | { step: 'storage_failed' }
  | { step: 'saving' }
  /** Logged in, but IndexedDB did not take the pairing: not paired, and nothing pretends it is. */
  | { step: 'save_failed' }
  /** Another tab paired this device meanwhile. */
  | { step: 'taken'; hostName: string | null }
  | { step: 'paired'; pairing: Pairing };

/** What the pairing page uses of a flow (the stories play it with a stand-in). */
export interface PairingControl {
  readonly state: PairingState;
  watch(listener: () => void): () => void;
  /** 添加通行密钥并连接, with the name as written. */
  register(name: string): Promise<void>;
  /** 已有通行密钥，直接登录. */
  login(): Promise<void>;
  /** 重试: of the connection while waiting, of reading the link after a failure, of saving, of changing the page. */
  retry(): Promise<void>;
  /** Given up: the candidate's tunnel closes. */
  close(): void;
}

export interface PairingFlowOptions {
  offer: PairingOffer;
  store: PairingStore;
  /** The page's discovery record. */
  versions: VersionInfo;
  createSocket: (url: string, protocol: string) => SocketLike;
  webauthn: WebAuthn;
  /** Told once the pairing is kept, so that the tabs still on 连接你的 Mac open it. */
  tabs?: TabSync;
  /** The page's versions, as its version gate compares them. */
  client?: VersionPair;
  /**
   * Changes the page for the host's (connection/page-change.ts); `reloader.reload` opens it with this link
   * again. Without it a host with other versions is only said.
   */
  pages?: { shell: PageSource; reloader: Reloader };
  now?: () => number;
  random?: () => number;
}

export class PairingFlow implements PairingControl {
  state: PairingState = { step: 'connecting' };
  private readonly options: PairingFlowOptions;
  private readonly offer: PairingOffer;
  private readonly candidate: CandidateSlot;
  private readonly connection: TunnelConnection;
  private readonly gate: VersionGate;
  private readonly api: ReturnType<typeof createApiClient>;
  private readonly listeners = new Set<() => void>();
  private watching: (() => void) | undefined;
  /** The name the pairing is kept with, for saving again after save_failed. */
  private keptName: string | null = null;
  private closed = false;

  constructor(options: PairingFlowOptions) {
    this.options = options;
    this.offer = options.offer;
    this.candidate = new CandidateSlot(this.input(null));
    this.connection = new TunnelConnection({
      store: this.candidate,
      versions: options.versions,
      createSocket: options.createSocket,
      now: options.now,
      random: options.random,
    });
    this.gate = new VersionGate({ fetch: this.connection.fetch, client: options.client ?? CLIENT_VERSIONS });
    this.api = createApiClient({ fetch: this.gate.fetch });
  }

  watch = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Checks the slot is empty, connects to the link's host and reads the link. */
  start = async (): Promise<void> => {
    let slot;
    try {
      slot = await this.options.store.read();
    } catch {
      return this.set({ step: 'storage_failed' });
    }
    if (slot.status === 'paired') return this.set({ step: 'already_paired', hostName: slot.pairing.hostName });
    this.watching ??= this.connection.watch(this.connectionChanged);
    await this.connection.start();
    await this.discover();
  };

  register = async (name: string): Promise<void> => {
    const state = this.state;
    if (state.step !== 'ready' || state.pending || !state.canRegister || state.link.kind !== 'valid') return;
    const { host } = state.link;
    this.update({ pending: 'register', notice: undefined });
    let sent = false;
    try {
      const options = await this.api.passkeyRegisterOptions(this.offer.token);
      const response = await this.options.webauthn.register(options);
      sent = true;
      await this.api.passkeyRegister(this.offer.token, name, response);
    } catch (error) {
      return this.registerFailed(error, sent);
    }
    await this.keep(host.name);
  };

  login = async (): Promise<void> => {
    const state = this.state;
    if (state.step !== 'ready' || state.pending) return;
    this.update({ pending: 'login', notice: undefined });
    let response: WebAuthnJSON | undefined;
    try {
      const options = await this.api.passkeyLoginOptions();
      response = await this.options.webauthn.authenticate(options);
      await this.api.passkeyLogin(response);
    } catch (error) {
      // A key the host no longer has is only said here, never forgotten: the link's host ID is
      // whatever the link says, the handshake proves the key and not the ID (a made-up link and a
      // relay could aim it at another Mac's keys, C-O1). The login page, pinned to its pairing, does it.
      return this.loginFailed(error, response !== undefined);
    }
    // The name the host gives once logged in; a link that was still good said it already.
    let name = state.link.kind === 'valid' ? state.link.host.name : null;
    try {
      const status = await this.api.relayStatus();
      if (status.host.id === this.offer.hostId) name = status.host.name;
    } catch {
      // Logged in all the same: the pairing is kept with what the link said, or without a name.
    }
    await this.keep(name);
  };

  retry = async (): Promise<void> => {
    if (this.closed) return;
    switch (this.state.step) {
      case 'waiting':
        return this.connection.retry();
      case 'failed':
        return this.discover();
      case 'save_failed':
        return this.keep(this.keptName);
      case 'version':
        return this.changeAgain(this.state.outcome);
      case 'storage_failed':
        return this.start();
    }
  };

  close = (): void => {
    this.closed = true;
    this.watching?.();
    this.connection.close();
  };

  // ---- reaching the host -------------------------------------------------------------------

  /** The host's versions over the tunnel (its encrypted discovery): only equal ones go on to the link. */
  private async discover(): Promise<void> {
    this.set({ step: 'connecting' });
    const versions = await this.gate.check();
    if (this.closed) return;
    switch (versions.status) {
      case 'equal':
        forgetReloads(this.options.pages?.reloader.marks);
        return this.readLink();
      case 'mismatch':
        return this.toHostPage(versions.direction, versions.host);
      case 'unreadable':
        return this.set({ step: 'failed', error: new VersionMismatchError(versions) });
      default:
        return this.stalled();
    }
  }

  /** The host proved its key and has other versions: the page that has them goes on with this link. */
  private async toHostPage(direction: VersionDirection, host: HostVersions): Promise<void> {
    const { pages } = this.options;
    const { hostId, relayUrl } = this.offer;
    const { apiVersion, tunnelVersion } = host;
    const target = { relayOrigin: new URL(relayUrl).origin, hostId, apiVersion, tunnelVersion };
    const outcome = pages && startChange(target, direction, pages.shell, pages.reloader);
    const state: PairingState = { step: 'version', direction, host, outcome };
    this.set(state);
    if (!pages || outcome !== 'switching') return;
    const changed = await changePage(target, pages.shell, pages.reloader, () => this.state === state && !this.closed);
    if (changed) this.set({ ...state, outcome: changed });
  }

  /** 再试一次: asked anew. The mark of the reload could not be written: the user's reload needs none. */
  private async changeAgain(outcome: ReloadOutcome | undefined): Promise<void> {
    const reloader = this.options.pages?.reloader;
    if (outcome === 'switching' || outcome === 'reloading') return;
    if (outcome === 'mark_unsaved') return reloader?.reload();
    forgetReloads(reloader?.marks);
    await this.discover();
  }

  /** The versions could not be asked: why, as the connection has it. */
  private stalled(): void {
    const connection = this.connection.state;
    if (connection.status === 'identity_failed') return this.set({ step: 'identity_failed' });
    if (['host_offline', 'relay_unreachable', 'busy', 'reconnecting'].includes(connection.status))
      return this.set({ step: 'waiting', connection });
    this.set({ step: 'failed', error: refusalError(connection) });
  }

  private connectionChanged = (): void => {
    if (this.state.step !== 'waiting' || this.closed) return;
    const connection = this.connection.state;
    if (connection.status === 'identity_failed') return this.set({ step: 'identity_failed' });
    if (connection.status === 'connected' || connection.status === 'version_blocked') return void this.discover();
    this.set({ step: 'waiting', connection });
  };

  private async readLink(): Promise<void> {
    let link: PasskeyLinkState;
    try {
      link = await this.api.passkeyLinkState(this.offer.token);
    } catch (error) {
      const code = linkCode(error);
      if (code) return this.ready({ kind: 'problem', code });
      const reason = pairingReasonOf(error);
      if (reason) return this.set({ step: 'host_unavailable', reason });
      return this.set({ step: 'failed', error });
    }
    // Noise proved the key; a host naming another one for its link is not the one the link was for.
    if (link.host.id !== this.offer.hostId || link.host.publicKey !== this.offer.hostPublicKey)
      return this.set({ step: 'identity_failed' });
    this.ready({ kind: 'valid', host: link.host, expiresAt: link.expiresAt });
  }

  // ---- what an action ended with -------------------------------------------------------------

  private registerFailed(error: unknown, sent: boolean): void {
    const sheet = passkeyFailure(error);
    if (sheet === 'cancelled') return this.update({ pending: undefined, notice: { kind: 'cancelled' } });
    if (sheet === 'already_registered') return this.update({ pending: undefined, notice: { kind: 'exists' } });
    if (sheet === 'unsupported') return this.update({ pending: undefined, notice: { kind: 'unsupported' } });
    if (!(error instanceof ApiError)) return this.update({ pending: undefined, notice: { kind: 'error', error } });
    // The options' answer lost: they use up nothing, the link included.
    if (!sent && error instanceof OutcomeUnknownError)
      return this.update({ pending: undefined, notice: { kind: 'dropped' } });
    if (sent && (error instanceof OutcomeUnknownError || error.code === 'unauthorized')) {
      // It may have been added: never sent again; a new tunnel for logging in with it.
      void this.connection.resume({ handshake: true });
      return this.update({ pending: undefined, canRegister: false, notice: { kind: 'unknown' } });
    }
    if (error.code === 'passkey_exists') return this.update({ pending: undefined, notice: { kind: 'exists' } });
    const code = linkCode(error);
    if (code) return this.update({ pending: undefined, canRegister: false, link: { kind: 'problem', code } });
    const reason = pairingReasonOf(error);
    if (reason) return this.set({ step: 'host_unavailable', reason });
    this.update({ pending: undefined, notice: { kind: 'error', error } });
  }

  /** `sent`: the login itself went to the host (not only the options). */
  private loginFailed(error: unknown, sent: boolean): void {
    const sheet = passkeyFailure(error);
    if (sheet === 'cancelled') return this.update({ pending: undefined, notice: { kind: 'cancelled' } });
    if (sheet === 'unsupported') return this.update({ pending: undefined, notice: { kind: 'unsupported' } });
    if (error instanceof ApiError && error.code === 'passkey_unknown')
      return this.update({ pending: undefined, notice: { kind: 'no_passkey' } });
    if (error instanceof ApiError && error.code === 'passkey_other_host')
      return this.update({ pending: undefined, notice: { kind: 'other_host' } });
    // A tunnel that may now be bound to a login this page never got: logging in again needs a new one.
    if (sent && (error instanceof OutcomeUnknownError || (error instanceof ApiError && error.code === 'unauthorized')))
      void this.connection.resume({ handshake: true });
    // Logging in uses up no link: lost on the way, it is simply tried again.
    if (error instanceof OutcomeUnknownError) return this.update({ pending: undefined, notice: { kind: 'dropped' } });
    this.update({ pending: undefined, notice: { kind: 'error', error } });
  }

  // ---- keeping it ----------------------------------------------------------------------------

  /** Writes the pairing and its login to IndexedDB, into an empty slot only. */
  private async keep(hostName: string | null): Promise<void> {
    this.keptName = hostName;
    this.set({ step: 'saving' });
    const session = (await this.candidate.paired())?.session;
    if (!session)
      return this.set({ step: 'failed', error: new ApiError(0, 'session_missing', '主机没有给这台设备登录') });
    let result: KeepResult;
    try {
      result = await this.options.store.keep(this.input(hostName), session);
    } catch (error) {
      if (error instanceof StorageError) return this.set({ step: 'save_failed' });
      throw error;
    }
    this.close();
    if (result.status === 'taken') return this.set({ step: 'taken', hostName: result.pairing.hostName });
    this.options.tabs?.post({ generation: result.pairing.generation, kind: 'credentials-changed' });
    this.set({ step: 'paired', pairing: result.pairing });
  }

  private input(hostName: string | null): PairingInput {
    return { relayUrl: this.offer.relayUrl, hostId: this.offer.hostId, pinnedKey: this.offer.hostPublicKey, hostName };
  }

  private ready(link: PairingLink): void {
    this.set({ step: 'ready', link, canRegister: link.kind === 'valid', pending: undefined, notice: undefined });
  }

  /** Changes to the ready page. */
  private update(changes: Partial<Extract<PairingState, { step: 'ready' }>>): void {
    if (this.state.step !== 'ready') return;
    this.set({ ...this.state, ...changes });
  }

  private set(state: PairingState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

function linkCode(error: unknown): LinkProblemCode | undefined {
  return error instanceof ApiError && LINK_CODES.includes(error.code) ? (error.code as LinkProblemCode) : undefined;
}
