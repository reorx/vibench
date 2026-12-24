import { versionRecord, type VersionRecord } from '../connection/version-record.ts';
import type { VersionPair } from '../connection/versions.ts';
import type { NoticeOwner } from '../push-notice.ts';
import { WEB_BUILD } from '../web-build.ts';
import { base64urlBytes } from './keys.ts';
import { currentPath, type PathRecord, pathWriteAllowed } from './path.ts';

// The hosted page's one pairing slot, in IndexedDB (kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「Web 连接、
// 凭据和错误语义」): the relay, the host and the key it is pinned to, the host's confirmed name, and
// the login. Every tab of the page shares it.
//
// Two counters keep late answers from undoing what replaced them. `generation` moves on with every
// pairing and every disconnect, and is kept after a disconnect, so an answer for the pairing before
// finds a different one and writes nothing. `loginRevision` moves on with every new login, logout and
// clearing; a request carries the revision it was sent at, and its Set-Cookie is written only while
// that is still the revision (a logout is a tombstone that a late renewal cannot overwrite). Each
// check and write is one readwrite transaction, so two tabs cannot both win.
//
// Beside the pairing, a small public record says whose notifications this page shows
// (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」): the generation, the paired host, and
// whether notifications were turned on for it. The service worker reads that record alone, never
// the pairing with its login. Pairing and disconnecting rewrite it in the same transaction; only
// turning notifications on (for the pairing of now) marks them on.
//
// Beside them, how this device reaches the host (path.ts, kb/plans/2026-12-04-hosted-direct-connect/
// direct-connection.md 关键决策 6): not a secret, so apart from the pairing and its login, and tied to
// the pairing's generation. Pairing and disconnecting delete it in the same transaction.

export interface PairingInput {
  relayUrl: string;
  hostId: string;
  /** The host's Noise static public key, canonical base64url of 32 bytes. */
  pinnedKey: string;
  hostName: string | null;
}

export interface Pairing extends PairingInput {
  schema: 1;
  /** The relay's origin, for the marks of the one reload per version (connection/reload.ts). */
  relayOrigin: string;
  generation: number;
  loginRevision: number;
  session: { value: string; expiresAt: number } | null;
}

export type SlotState = { status: 'paired'; pairing: Pairing } | { status: 'unpaired'; generation: number };

/** What a request was sent with: its Set-Cookie is written only while both still hold. */
export interface SentWith {
  generation: number;
  loginRevision: number;
}

export type SessionChange = { kind: 'session'; value: string; expiresAt: number } | { kind: 'session_cleared' };

/** A logout on this device: the pairing after it, and the login it cleared (its value, for asking the host to end it), if any. */
export interface LoggedOut {
  pairing: Pairing | undefined;
  ended: string | null;
}

/**
 * What a connection uses of its pairing slot: IndexedDB's, shared by the tabs (PairingStore), or
 * a pairing being made, in this page's memory only until it has logged in (CandidateSlot).
 */
export interface PairingSlot {
  read(): Promise<SlotState>;
  paired(): Promise<Pairing | undefined>;
  writeSession(sent: SentWith, change: SessionChange): Promise<'written' | 'stale'>;
  logout(generation: number): Promise<LoggedOut>;
  disconnect(): Promise<number>;
}

/** Saving a pairing that logged in: kept, or another one was in the slot by then (another tab paired). */
export type KeepResult = { status: 'kept'; pairing: Pairing } | { status: 'taken'; pairing: Pairing };

/** IndexedDB could not be opened, read or written, or holds what is not a pairing: nothing was saved. */
export class StorageError extends Error {
  constructor(cause?: unknown) {
    super('storage_failed', { cause });
    this.name = 'StorageError';
  }
}

const DB_NAME = 'vibench-hosted';
const STORE = 'state';
const PAIRING = 'pairing';
const GENERATION = 'generation';
const NOTICE = 'notice';
const PATH = 'path';
const VERSIONS = 'versions';

/** The notifications' public record as stored: a hosted page's owner (push-notice.ts's NoticeOwner). */
interface NoticeRecord extends NoticeOwner {
  schema: 1;
  mode: 'hosted';
}

export class PairingStore implements PairingSlot {
  private readonly idb: IDBFactory;
  /** The only relay a pairing may name (the hosted build's, C-O9); null: any this page could reach. */
  private readonly relayUrl: string | null;
  private opened: Promise<IDBDatabase> | undefined;

  constructor(idb: IDBFactory, { relayUrl = WEB_BUILD.relayUrl }: { relayUrl?: string | null } = {}) {
    this.idb = idb;
    this.relayUrl = relayUrl;
  }

  read = async (): Promise<SlotState> => {
    const [pairing, generation] = await this.run('readonly', (store) =>
      Promise.all([get(store, PAIRING), get(store, GENERATION)]),
    );
    if (pairing === undefined)
      return { status: 'unpaired', generation: typeof generation === 'number' ? generation : 0 };
    return { status: 'paired', pairing: checked(pairing, this.relayUrl) };
  };

  /** The generation alone (the service worker's check of a download): never the login. */
  generation = async (): Promise<number> => {
    const generation = await this.run('readonly', (store) => get(store, GENERATION));
    return typeof generation === 'number' ? generation : 0;
  };

  /**
   * Whose notifications this page shows, for the service worker: the public record alone (the login
   * is never read); null when none was ever written. One that is not as this page writes it is a
   * StorageError, never taken as notifications on.
   */
  noticeOwner = async (): Promise<NoticeOwner | null> => {
    const record = await this.run('readonly', (store) => get(store, NOTICE));
    if (record === undefined) return null;
    const { mode, generation, activeHostId, notificationEnabled } = checkedNotice(record);
    return { mode, generation, activeHostId, notificationEnabled };
  };

  /**
   * Notifications turned on (or off) on this device for the pairing of `generation`: written only
   * while that is still the pairing, so a late answer cannot turn them on for a host since replaced.
   */
  setNotifications = (generation: number, enabled: boolean): Promise<'written' | 'stale'> =>
    this.run('readwrite', async (store) => {
      const held = await get(store, PAIRING);
      if (held === undefined) return 'stale';
      const pairing = checked(held, this.relayUrl);
      if (pairing.generation !== generation) return 'stale';
      await put(store, NOTICE, noticeRecord(pairing.generation, pairing.hostId, enabled));
      return 'written';
    });

  /** The service worker reads only this public record, never the login. */
  readVersions = async (): Promise<VersionRecord | undefined> =>
    versionRecord(await this.run('readonly', (store) => get(store, VERSIONS)));

  versionWriter({ generation, hostId }: Pick<Pairing, 'generation' | 'hostId'>) {
    return (page: VersionPair, { apiVersion, tunnelVersion }: VersionPair) =>
      this.writeVersions(generation, { schema: 1, hostId, page, host: { apiVersion, tunnelVersion }, at: Date.now() });
  }

  writeVersions = (generation: number, record: VersionRecord): Promise<'written' | 'stale'> =>
    this.run('readwrite', async (store) => {
      const notice = await get(store, NOTICE);
      if (!notice) return 'stale';
      const owner = checkedNotice(notice);
      if (owner.generation !== generation || owner.activeHostId !== record.hostId) return 'stale';
      await put(store, VERSIONS, record);
      return 'written';
    });

  /** How this device reaches the host of `generation`; undefined when none was kept, or it is not one this page writes. */
  readPath = async (generation: number): Promise<PathRecord | undefined> =>
    currentPath(await this.run('readonly', (store) => get(store, PATH)), generation);

  /**
   * Keeps how this device reaches the host, only while `record`'s pairing is the one in the slot and
   * as path.ts allows (an automatic result only where nothing was decided): two tabs that probed at
   * once decide once.
   */
  writePath = (record: PathRecord): Promise<'written' | 'stale'> =>
    this.run('readwrite', async (store) => {
      const held = await get(store, PAIRING);
      if (held === undefined || checked(held, this.relayUrl).generation !== record.generation) return 'stale';
      if (!pathWriteAllowed(currentPath(await get(store, PATH), record.generation), record)) return 'stale';
      await put(store, PATH, record);
      return 'written';
    });

  /**
   * The host's direct address, put into the record as IndexedDB holds it now: the choice in it is not
   * this write's to make (another tab may have just changed it). Nothing without a record of this pairing.
   */
  writePathAddress = (generation: number, directUrl: string | null): Promise<'written' | 'stale'> =>
    this.run('readwrite', async (store) => {
      const held = await get(store, PAIRING);
      if (held === undefined || checked(held, this.relayUrl).generation !== generation) return 'stale';
      const current = currentPath(await get(store, PATH), generation);
      if (!current) return 'stale';
      if (current.directUrl !== directUrl) await put(store, PATH, { ...current, directUrl });
      return 'written';
    });

  /** The pairing, or undefined when there is none. */
  paired = async (): Promise<Pairing | undefined> => {
    const slot = await this.read();
    return slot.status === 'paired' ? slot.pairing : undefined;
  };

  /** A new pairing in the slot, without a login (a test harness): the generation moves on. */
  pair = (input: PairingInput): Promise<Pairing> =>
    this.run('readwrite', async (store) => {
      const generation = ((await get(store, GENERATION)) as number | undefined) ?? 0;
      const pairing = checked({
        schema: 1,
        ...input,
        relayOrigin: new URL(input.relayUrl).origin,
        generation: generation + 1,
        loginRevision: 0,
        session: null,
      }, this.relayUrl);
      await put(store, GENERATION, pairing.generation);
      await put(store, PAIRING, pairing);
      await put(store, NOTICE, noticeRecord(pairing.generation, pairing.hostId, false));
      await del(store, PATH);
      await del(store, VERSIONS);
      return pairing;
    });

  /**
   * A pairing made in this page and logged in (kb/plans/2026-10-29-hosted-pwa-relay/pairing-login.md「配对信封与
   * 本地解析」): written with its login in one transaction, only while the slot is empty. A pairing
   * already there is never replaced, whoever wrote it.
   */
  keep = (input: PairingInput, session: { value: string; expiresAt: number }): Promise<KeepResult> =>
    this.run('readwrite', async (store) => {
      const held = await get(store, PAIRING);
      if (held !== undefined) return { status: 'taken', pairing: checked(held, this.relayUrl) };
      const generation = ((await get(store, GENERATION)) as number | undefined) ?? 0;
      const pairing = checked({
        schema: 1,
        ...input,
        relayOrigin: new URL(input.relayUrl).origin,
        generation: generation + 1,
        loginRevision: 1,
        session,
      }, this.relayUrl);
      await put(store, GENERATION, pairing.generation);
      await put(store, PAIRING, pairing);
      await put(store, NOTICE, noticeRecord(pairing.generation, pairing.hostId, false));
      await del(store, PATH);
      await del(store, VERSIONS);
      return { status: 'kept', pairing };
    });

  /**
   * Clears the pairing and its login, and with them this page's notifications (no host, off); returns
   * the new generation, which nothing sent before matches.
   */
  disconnect = (): Promise<number> =>
    this.run('readwrite', async (store) => {
      const generation = (((await get(store, GENERATION)) as number | undefined) ?? 0) + 1;
      await put(store, GENERATION, generation);
      await del(store, PAIRING);
      await del(store, VERSIONS);
      await del(store, PATH);
      await put(store, NOTICE, noticeRecord(generation, null, false));
      return generation;
    });

  /**
   * The login a response set or cleared, written only if the pairing and the login are still the ones
   * the request was sent with. A new value or a clearing is a new revision; the same value again
   * (a renewal) only moves its expiry.
   */
  writeSession = (sent: SentWith, change: SessionChange): Promise<'written' | 'stale'> =>
    this.run('readwrite', async (store) => {
      const current = await get(store, PAIRING);
      const next = current === undefined ? undefined : withSession(checked(current, this.relayUrl), sent, change);
      if (!next) return 'stale';
      await put(store, PAIRING, next);
      return 'written';
    });

  /**
   * Logging out on this device: the login cleared, a new revision, whatever was in flight. The login
   * read and cleared in the same transaction comes back, so the host is asked to end that one.
   */
  logout = (generation: number): Promise<LoggedOut> =>
    this.run('readwrite', async (store) => {
      const current = await get(store, PAIRING);
      if (current === undefined) return { pairing: undefined, ended: null };
      const pairing = checked(current, this.relayUrl);
      if (pairing.generation !== generation) return { pairing, ended: null };
      const next = loggedOut(pairing);
      await put(store, PAIRING, next);
      return { pairing: next, ended: pairing.session?.value ?? null };
    });

  private database(): Promise<IDBDatabase> {
    this.opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.idb.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new DOMException('blocked', 'InvalidStateError'));
    }).catch((error: unknown) => {
      this.opened = undefined;
      throw error;
    });
    return this.opened;
  }

  /** One transaction; any failure in it, or of it, is a StorageError and nothing of it is kept. */
  private async run<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    try {
      const db = await this.database();
      const transaction = db.transaction(STORE, mode);
      const done = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new DOMException('aborted', 'AbortError'));
        transaction.onerror = () => reject(transaction.error);
      });
      // Awaited below when the body succeeds; after the body failed, its abort is expected.
      done.catch(() => undefined);
      let result: T;
      try {
        result = await body(transaction.objectStore(STORE));
      } catch (error) {
        abort(transaction);
        throw error;
      }
      await done;
      return result;
    } catch (error) {
      throw error instanceof StorageError ? error : new StorageError(error);
    }
  }
}

/**
 * A pairing being made: the relay, the host and its key from the link, in this page's memory and
 * nowhere else, so that nothing is saved before it has logged in (or registered). The login the host
 * sets is written here under the same rules as the stored slot.
 */
export class CandidateSlot implements PairingSlot {
  private pairing: Pairing | undefined;
  private generation = 1;

  constructor(input: PairingInput) {
    this.pairing = checked({
      schema: 1,
      ...input,
      relayOrigin: new URL(input.relayUrl).origin,
      generation: this.generation,
      loginRevision: 0,
      session: null,
    }, WEB_BUILD.relayUrl);
  }

  read = async (): Promise<SlotState> =>
    this.pairing ? { status: 'paired', pairing: this.pairing } : { status: 'unpaired', generation: this.generation };

  paired = async (): Promise<Pairing | undefined> => this.pairing;

  writeSession = async (sent: SentWith, change: SessionChange): Promise<'written' | 'stale'> => {
    const next = this.pairing && withSession(this.pairing, sent, change);
    if (!next) return 'stale';
    this.pairing = next;
    return 'written';
  };

  logout = async (generation: number): Promise<LoggedOut> => {
    const ended = this.pairing?.generation === generation ? (this.pairing.session?.value ?? null) : null;
    if (this.pairing?.generation === generation) this.pairing = loggedOut(this.pairing);
    return { pairing: this.pairing, ended };
  };

  disconnect = async (): Promise<number> => {
    this.pairing = undefined;
    this.generation += 1;
    return this.generation;
  };
}

/**
 * The login a response set or cleared, for the pairing and login it was sent with; undefined when
 * either has moved on. A new value or a clearing is a new revision; a renewal only moves the expiry.
 */
function withSession(pairing: Pairing, sent: SentWith, change: SessionChange): Pairing | undefined {
  if (pairing.generation !== sent.generation || pairing.loginRevision !== sent.loginRevision) return undefined;
  const renewal = change.kind === 'session' && pairing.session?.value === change.value;
  return {
    ...pairing,
    loginRevision: renewal ? pairing.loginRevision : pairing.loginRevision + 1,
    session: change.kind === 'session' ? { value: change.value, expiresAt: change.expiresAt } : null,
  };
}

/** Logged out: the login cleared with a new revision, a tombstone a late renewal cannot overwrite. */
function loggedOut(pairing: Pairing): Pairing {
  return { ...pairing, loginRevision: pairing.loginRevision + 1, session: null };
}

function abort(transaction: IDBTransaction): void {
  try {
    transaction.abort();
  } catch {
    // Already finished.
  }
}

function request<T>(make: () => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = make();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const get = (store: IDBObjectStore, key: string) => request<unknown>(() => store.get(key));
const put = (store: IDBObjectStore, key: string, value: unknown) => request(() => store.put(value, key));
const del = (store: IDBObjectStore, key: string) => request(() => store.delete(key));

function noticeRecord(generation: number, activeHostId: string | null, notificationEnabled: boolean): NoticeRecord {
  return { schema: 1, mode: 'hosted', generation, activeHostId, notificationEnabled };
}

/** The notifications' record is as this page writes it: on only with a host. */
function checkedNotice(value: unknown): NoticeRecord {
  const record = value as NoticeRecord;
  const ok =
    typeof value === 'object' &&
    value !== null &&
    record.schema === 1 &&
    record.mode === 'hosted' &&
    Number.isSafeInteger(record.generation) &&
    record.generation >= 0 &&
    (record.activeHostId === null || (typeof record.activeHostId === 'string' && HOST_ID.test(record.activeHostId))) &&
    typeof record.notificationEnabled === 'boolean' &&
    (!record.notificationEnabled || record.activeHostId !== null);
  if (!ok) throw new StorageError('not a notice record');
  return record;
}

const HOST_ID = /^rh_[A-Za-z0-9_-]{43}$/;
const RELAY = /^wss:\/\/[^/?#@]+\/[^?#]*$|^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/[^?#]*$/;

/**
 * What the slot holds is a pairing as this page writes one, or it is not used at all; on the hosted
 * page, one naming its build's relay only (C-O9: a loopback relay is no pairing of app.vibench.dev's).
 */
function checked(value: unknown, relayUrl: string | null): Pairing {
  const pairing = value as Pairing;
  const counter = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;
  const session = pairing?.session;
  const ok =
    typeof value === 'object' &&
    value !== null &&
    pairing.schema === 1 &&
    typeof pairing.relayUrl === 'string' &&
    RELAY.test(pairing.relayUrl) &&
    (relayUrl === null || pairing.relayUrl === relayUrl) &&
    pairing.relayOrigin === new URL(pairing.relayUrl).origin &&
    typeof pairing.hostId === 'string' &&
    HOST_ID.test(pairing.hostId) &&
    typeof pairing.pinnedKey === 'string' &&
    base64urlBytes(pairing.pinnedKey)?.length === 32 &&
    (pairing.hostName === null || typeof pairing.hostName === 'string') &&
    counter(pairing.generation) &&
    pairing.generation > 0 &&
    counter(pairing.loginRevision) &&
    (session === null ||
      (typeof session === 'object' && typeof session.value === 'string' && Number.isFinite(session.expiresAt)));
  if (!ok) throw new StorageError('not a pairing');
  return pairing;
}
