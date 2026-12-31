import { loadNoiseIdentity, type NoiseIdentity } from './identity.ts';
import { DirectEntry } from './direct.ts';
import { RelayData } from './data.ts';
import type { DispatchTunnel } from './ingress.ts';
import type { StreamRegistry } from './streams.ts';
import type { Logger } from '../logger.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Server } from 'node:http';
import type { VersionInfo } from '@vibench/http';
import {
  acquireOwner,
  clearDirect,
  preflight,
  readDirect,
  validDirectUrl,
  writeAtomic,
  type DirectRecord,
  readRegistration,
  saveRegistration,
  statusOf,
  type Registration,
  type RelayStatus,
} from './state.ts';
import { Connector, type ConnectorOptions } from './connector.ts';
import { hardware, fingerprint } from './machine.ts';
import { redeemInvite } from './join.ts';
import { commandSchema, startManagement, type HostCommand, type ManagementCommand, type OwnerUpgrade } from './rpc.ts';

/** What pairing needs to know about this host; no credential and no private key. */
export interface HostPairingState {
  direct: { url: string } | null;
  hostId: string | null;
  relayUrl: string | null;
  membership: RelayStatus['membership'];
  enabled: boolean;
  connection: RelayStatus['connection'];
  /** The Noise static public key; null when it cannot be used (missing, damaged, not loaded). */
  publicKey: string | null;
  /** The relay state could not be read or owned (configuration_error, state_error): the rest is unknown. */
  stateError: string | null;
}

export interface HostRelayHooks {
  /** Owner-socket commands that belong to the rest of the Server (pairing links, passwords). */
  hostCommand?: (command: HostCommand) => Promise<unknown>;
  /** After leave or join committed: the host identity that passkeys were made for is gone. */
  hostChanged?: () => void;
  /** The host's Dispatcher can upgrade the owner socket with its existing pairing token. */
  ownerUpgrade?: OwnerUpgrade;
}

type HostOptions = Omit<ConnectorOptions, 'machine'> & { readUuid?: () => Promise<string | undefined>; directPort?: number; hostedOrigin?: string };

export class HostRelay {
  private direct?: DirectEntry;
  private directRecord: DirectRecord | null = null;
  private directError: string | null = null;
  private readonly dir: string;
  private readonly versions: VersionInfo;
  private readonly options: HostOptions;
  private identity?: NoiseIdentity;
  /** Read without the private key by the offline command line. */
  private offlinePublicKey: string | null = null;
  private hooks: HostRelayHooks = {};
  private tunnel?: { dispatch: DispatchTunnel; streams: StreamRegistry; logger: Logger };
  private registration: Registration | null = null;
  private owner?: DatabaseSync;
  private management?: Server;
  private connector?: Connector;
  /** This Mac's hardware identifier: undefined before the first read, null when it could not be read. */
  private uuid?: string | null;
  private error: string | null = null;
  private online = false;
  private closing = false;
  /** Between start(true) and open(): only the owner socket is there. */
  private held = false;
  private pending = 0;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(dir: string, versions: VersionInfo, options: HostOptions = {}) {
    this.dir = dir;
    this.versions = versions;
    this.options = options;
  }
  /** Awaited before anything that sends the fingerprint. Once read it stays; one that failed is tried again. */
  private async loadUuid(): Promise<void> {
    const read = this.options.readUuid ?? hardware.read;
    // The relay works without a fingerprint, so failing to read it stops neither the start nor a join.
    this.uuid ??= (await read().catch(() => undefined)) ?? null;
  }
  private machine(url: string) {
    return this.uuid ? fingerprint(url, this.uuid) : undefined;
  }
  setHooks(hooks: HostRelayHooks): void {
    this.hooks = hooks;
  }
  /** The in-process API entry for device channels. Without it every incoming device is rejected. */
  setTunnelDispatch(dispatch: DispatchTunnel, streams: StreamRegistry, logger: Logger): void {
    this.tunnel = { dispatch, streams, logger };
  }
  /**
   * Runtime boundary: relay configuration/ownership failure never prevents local HTTP startup.
   * Resolves once the owner socket answers (or cannot); the connection to the relay is made after that.
   * `held`: neither direct access nor the relay until open().
   */
  async start(held = false): Promise<void> {
    this.held = held;
    try {
      this.openOffline();
      this.loadIdentity();
      this.online = true;
      if (!held) await this.restoreDirect();
      this.management = await startManagement(this.dir, (value) => this.command(value), this.hooks.ownerUpgrade);
      if (!held) this.connectFirst();
    } catch {
      await this.stopDirect();
      this.error = 'state_error';
      this.online = false;
      this.owner?.close();
      this.owner = undefined;
    }
  }
  /** What start(true) left out. */
  async open(): Promise<void> {
    if (!this.held) return;
    this.held = false;
    if (!this.online || this.closing) return;
    await this.restoreDirect();
    this.connectFirst();
  }

  private async restoreDirect(): Promise<void> {
    if (!this.directRecord) return;
    try {
      await this.listenDirect(this.directRecord.url);
    } catch (error) {
      this.reportDirectError(error);
    }
  }

  /**
   * Not awaited: the Server's ports open after start(), and the hardware identifier may take 500 ms. In the queue, so
   * that no command after it connects before it and this connects once more.
   */
  private connectFirst(): void {
    this.queue = this.queue
      .then(() => this.loadUuid())
      .then(() => this.reconnect())
      .catch(() => {
        this.error = 'state_error';
      });
  }

  openOffline(): void {
    this.owner = acquireOwner(this.dir);
    try {
      this.registration = readRegistration(this.dir);
    } catch {
      this.error = 'configuration_error';
    }
    try {
      const record = readDirect(this.dir);
      if (record) {
        // Offline status can check the shape and identity, but it has no runtime port or Web origin.
        if (!this.registration || !validDirectUrl(record.url, this.registration.hostId, 'any'))
          throw Error('configuration_error');
      }
      this.directRecord = record;
    } catch {
      this.reportDirectError(Error('configuration_error'));
    }
  }

  private reportDirectError(error: unknown): void {
    this.directError = error instanceof Error ? error.message : 'configuration_error';
    if (this.directError === 'invalid_message') this.directRecord = null;
    this.tunnel?.logger.warn('direct entry unavailable', { code: this.directError });
  }

  private directStatus() {
    const state = this.direct?.state();
    return {
      enabled: this.directRecord !== null,
      url: this.directRecord?.url ?? null,
      port: state?.port ?? this.options.directPort ?? null,
      listening: state?.port != null,
      error: this.directError,
      devices: state?.devices ?? 0,
      stale: !this.online,
    };
  }

  private async listenDirect(url: string): Promise<void> {
    if (!this.online) throw Error('management_unavailable');
    if (this.held) throw Error('direct_unavailable');
    if (this.error) throw Error(this.error);
    if (!this.registration) throw Error('not_joined');
    if (!this.identity) throw Error('configuration_error');
    const { directPort, hostedOrigin } = this.options;
    if (directPort === undefined || !hostedOrigin || !this.tunnel) throw Error('direct_unavailable');
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(hostedOrigin).hostname);
    const port = this.direct?.state().port ?? directPort;
    const allowedPort = loopback ? (port || 'any') : undefined;
    if (!validDirectUrl(url, this.registration.hostId, allowedPort)) throw Error('invalid_message');
    if (this.direct) return;
    const entry = new DirectEntry({ ...this.tunnel, privateKey: this.identity.privateKey, versions: this.versions }, hostedOrigin);
    let actualPort: number;
    try {
      actualPort = await entry.start(directPort, new URL(url).pathname);
    } catch {
      await entry.stop();
      throw Error('direct_listen_failed');
    }
    if (!validDirectUrl(url, this.registration.hostId, loopback ? actualPort : undefined)) {
      await entry.stop();
      throw Error('invalid_message');
    }
    this.direct = entry;
  }

  private async stopDirect(): Promise<void> {
    const entry = this.direct;
    this.direct = undefined;
    await entry?.stop();
  }

  private async clearDirect(): Promise<void> {
    clearDirect(this.dir);
    this.directRecord = null;
    this.directError = null;
    await this.stopDirect();
  }

  private async setDirect(url: string) {
    if (this.direct && this.directRecord?.url === url) return this.directStatus();
    const hadListener = !!this.direct;
    try {
      await this.listenDirect(url);
      const record: DirectRecord = { schema: 1, url, enabledAt: new Date().toISOString() };
      writeAtomic(this.dir, 'direct.json', record);
      this.directRecord = record;
      this.directError = null;
      return this.directStatus();
    } catch (error) {
      if (!hadListener) await this.stopDirect();
      if (error instanceof Error && error.message === 'direct_listen_failed') {
        await this.clearDirect();
        this.reportDirectError(error);
      }
      throw error;
    }
  }
  /** Online only: a missing or damaged key stops the connector instead of silently changing identity. */
  private loadIdentity(): void {
    if (this.error) return;
    try {
      this.identity = loadNoiseIdentity(this.dir);
    } catch {
      this.error = 'configuration_error';
    }
  }
  /** Offline command line only: the public key of an established identity, never creating one. */
  readPublicKey(): void {
    if (this.error) return;
    try {
      const identity = loadNoiseIdentity(this.dir, { create: false });
      identity.privateKey.fill(0);
      this.offlinePublicKey = identity.publicKey;
    } catch {
      this.offlinePublicKey = null;
    }
  }
  status(): RelayStatus {
    const base = statusOf(this.registration, !this.online, this.error);
    return { ...base, ...(this.connector?.status() ?? {}) };
  }
  pairingState(): HostPairingState {
    const status = this.status();
    return {
      direct: this.direct?.state().port && this.directRecord ? { url: this.directRecord.url } : null,
      hostId: status.hostId,
      relayUrl: status.relayUrl,
      membership: status.membership,
      enabled: status.enabled,
      connection: status.connection,
      publicKey: this.error ? null : (this.identity?.publicKey ?? this.offlinePublicKey),
      stateError: this.error,
    };
  }
  command(value: unknown): Promise<unknown> {
    if (this.closing) return Promise.reject(new Error('closing'));
    const parsed = commandSchema.safeParse(value);
    if (!parsed.success) return Promise.reject(new Error('invalid_message'));
    // A recording must neither block owner commands nor queue a second recording.
    if (
      parsed.data.command === 'perf_record' ||
      parsed.data.command === 'perf_memory' ||
      parsed.data.command === 'worktree_scan'
    )
      return this.execute(parsed.data);
    if (this.pending >= 16) return Promise.reject(new Error('capacity'));
    this.pending++;
    const result = this.queue.then(() => this.execute(parsed.data));
    this.queue = result
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        this.pending--;
      });
    return result;
  }
  private async execute(command: ManagementCommand): Promise<unknown> {
    if (command.command === 'status') return this.status();
    if (
      command.command === 'pair_link' ||
      command.command === 'get_user' ||
      command.command === 'set_user' ||
      command.command === 'stop_session' ||
      command.command === 'pair_code' ||
      command.command === 'worktree_scan' ||
      command.command === 'permission_check' ||
      command.command === 'perf_record' ||
      command.command === 'perf_memory' ||
      command.command === 'server_status'
    ) {
      if (!this.hooks.hostCommand) throw new Error('management_unavailable');
      return this.hooks.hostCommand(command);
    }
    if (!this.owner) throw new Error('state_busy');
    if (command.command === 'direct_status') return this.directStatus();
    if (command.command === 'direct_set') return this.setDirect(command.url);
    if (command.command === 'direct_clear') {
      await this.clearDirect();
      return this.directStatus();
    }
    if (command.command === 'leave') {
      if (!command.yes) throw new Error('confirmation_required');
      await this.clearDirect();
      saveRegistration(this.dir, null);
      this.registration = null;
      this.error = null;
      this.reconnect();
      this.hooks.hostChanged?.();
      return this.status();
    }
    if (this.error) throw new Error(this.error);
    if (command.command === 'join') {
      if (this.registration) throw new Error('already_joined');
      try {
        // An earlier rename may have succeeded before the directory sync failed.
        // Never redeem over a registration that exists only on disk.
        if (readRegistration(this.dir)) throw new Error('state_error');
        preflight(this.dir);
      } catch {
        throw new Error('state_error');
      }
      await this.loadUuid();
      const joined = await redeemInvite(command.url, command.invite, undefined, this.machine(command.url));
      const next: Registration = {
        schema: 1,
        relayUrl: command.url,
        hostId: joined.hostId,
        credential: joined.credential,
        enabled: true,
        membership: 'joined',
        generation: 1,
      };
      // Join transaction boundary: a consumed invite cannot be replayed if durable storage fails.
      try {
        if (readRegistration(this.dir)) throw new Error('state_error');
        saveRegistration(this.dir, next);
      } catch {
        throw new Error('join_unknown');
      }
      this.registration = next;
      this.hooks.hostChanged?.();
    } else {
      if (command.command === 'on') await this.loadUuid();
      if (!this.registration) throw new Error('not_joined');
      if (command.command === 'on' && this.registration.membership === 'revoked') throw new Error('host_revoked');
      const next = {
        ...this.registration,
        enabled: command.command === 'on',
        generation: this.registration.generation + 1,
        lastError: null,
      };
      saveRegistration(this.dir, next);
      this.registration = next;
    }
    this.reconnect();
    return this.status();
  }
  private reconnect(): void {
    this.connector?.stop();
    this.connector = undefined;
    const registration = this.registration;
    if (
      this.closing ||
      this.held ||
      !this.online ||
      this.error ||
      !registration ||
      !registration.enabled ||
      registration.membership === 'revoked' ||
      registration.lastError
    )
      return;
    const identity = this.identity;
    const tunnel = this.tunnel;
    this.connector = new Connector(
      registration,
      this.versions,
      (code) => {
        // Connector terminates itself first; never let an old generation overwrite a new registration.
        if (this.registration !== registration) return;
        const next = {
          ...registration,
          membership: code === 'host_revoked' ? ('revoked' as const) : registration.membership,
          lastError: code as NonNullable<Registration['lastError']>,
        };
        this.registration = next;
        saveRegistration(this.dir, next);
      },
      {
        ...this.options,
        machine: this.machine(registration.relayUrl),
        ...(tunnel?.logger ? { logger: tunnel.logger } : {}),
        ...(identity && tunnel
          ? { createData: () => new RelayData({ privateKey: identity.privateKey, versions: this.versions, ...tunnel }) }
          : {}),
      },
    );
    this.connector.start();
  }
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.connector?.stop();
    await this.queue;
    await this.stopDirect();
    if (this.management) {
      const closed = new Promise<void>((resolve) => this.management!.close(() => resolve()));
      this.management.closeAllConnections();
      await closed;
      this.management = undefined;
    }
    this.identity?.privateKey.fill(0);
    this.owner?.close();
    this.owner = undefined;
    this.online = false;
  }
}
