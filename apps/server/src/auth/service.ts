import { createHash, randomBytes } from 'node:crypto';
import type { User } from '@vibench/http';
import { and, eq, isNotNull, lt, notInArray } from 'drizzle-orm';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { cliClients, logins, passkeys, users } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import { type HashParams, DEFAULT_HASH_PARAMS, hashPassword, verifyPassword } from './password.ts';
import { LoginThrottle } from './throttle.ts';

export type UserView = User;

export interface LoginResult {
  user: UserView;
  /** The cookie value. Only its hash is stored. */
  token: string;
}

export interface Authenticated {
  user: UserView;
  /** True when the expiry was pushed back and the cookie should be sent again. */
  renewed: boolean;
  loginHash: string;
  /** Self-declared statistics only. Never use for authorization. */
  agentCheck?: boolean;
  passkeyId: string | null;
  expiresAt: string;
  /** A passkey login's last user verification; null for a password login. */
  verifiedAt: string | null;
}

/**
 * Which logins a request may use. This Mac's own entrance takes password logins only (security
 * review #12); a device channel only a passkey login made for the scope (null when the host has none,
 * so none does), and `loginHash` pins the login the channel is bound to.
 */
export type Entrance = { local: true } | { passkey: PasskeyScope | null; loginHash?: string };

/** Logins that a committed transaction removed; their open streams and device channels must close. */
export interface Revocation {
  loginHashes: string[];
  passkeyIds?: string[];
  /** Push subscriptions the same transaction deleted; their pending retries are dropped. */
  pushSubscriptionIds?: string[];
}

/** Which passkeys may log in through a device channel now: made for this web origin and host identity. */
export interface PasskeyScope {
  rpId: string;
  hostId: string;
}

/** The expiry is pushed back at most this often, to avoid a write on every request. */
const RENEW_AFTER_MS = 60 * 60 * 1000;
/** How long a user verification lets a passkey login do a sensitive operation (security review B-O1). */
export const PASSKEY_VERIFICATION_WINDOW_MS = 5 * 60 * 1000;

export class AuthService {
  private readonly db: Db;
  private readonly config: Config;
  private readonly now: () => Date;
  private readonly loopbackThrottle: LoginThrottle;
  private readonly remoteThrottle: LoginThrottle;
  private decoyHash: Promise<string> | undefined;
  /** Called synchronously after the transaction that removed the logins has committed. */
  revoked: (revocation: Revocation) => void = () => {};

  constructor(db: Db, config: Config, now: () => Date) {
    this.db = db;
    this.config = config;
    this.now = now;
    const limits = { maxFailures: config.loginMaxFailures, lockMs: config.loginLockMs, now };
    this.loopbackThrottle = new LoginThrottle(limits);
    this.remoteThrottle = new LoginThrottle(limits);
  }

  /** The name of this host's one user; null before it is set up. */
  username(): string | null {
    return this.db.select({ username: users.username }).from(users).get()?.username ?? null;
  }

  /** Creates the user or replaces the password. There is one user; a second name is refused. */
  async setUser(username: string, password: string, params: HashParams = DEFAULT_HASH_PARAMS): Promise<UserView> {
    return this.setUserHash(username, await hashPassword(password, params));
  }

  /**
   * The password and the end of every login change in one transaction; the open streams of those
   * logins close once it has committed. A running Server is the only one that can close them, so the
   * command line sends the hash over the owner socket while it runs. With `rename` the one user also
   * takes the new name; its id stays, and with it the projects, the Issues and the passkeys.
   */
  setUserHash(username: string, passwordHash: string, options: { rename?: boolean } = {}): UserView {
    const timestamp = this.now().toISOString();
    const { user, revoked } = this.db.transaction((tx) => {
      const existing = tx.select().from(users).all();
      const current = existing.find((user) => user.username === username) ?? (options.rename ? existing[0] : undefined);
      if (current) {
        tx.update(users).set({ username, passwordHash, updatedAt: timestamp }).where(eq(users.id, current.id)).run();
        tx.delete(cliClients).where(eq(cliClients.userId, current.id)).run();
        const removed = tx
          .delete(logins)
          .where(eq(logins.userId, current.id))
          .returning({ tokenHash: logins.tokenHash })
          .all();
        return { user: { id: current.id, username }, revoked: removed.map((row) => row.tokenHash) };
      }
      if (existing.length > 0) throw new Error(`there is already a user: ${existing[0]?.username}`);
      const id = newId('usr');
      tx.insert(users).values({ id, username, passwordHash, createdAt: timestamp, updatedAt: timestamp }).run();
      return { user: { id, username }, revoked: [] };
    });
    if (revoked.length) this.revoked({ loginHashes: revoked });
    return user;
  }

  async login(username: string, password: string, loopback: boolean): Promise<LoginResult> {
    const throttle = loopback ? this.loopbackThrottle : this.remoteThrottle;
    const lockedForMs = throttle.lockedForMs();
    if (lockedForMs > 0) throw loginLocked(lockedForMs);

    const user = this.db.select().from(users).where(eq(users.username, username)).get();
    // An unknown name costs as much time as a wrong password.
    const matches = await verifyPassword(password, user?.passwordHash ?? (await this.decoy()));
    if (!user || !matches) {
      throttle.recordFailure();
      throw new AppError(401, 'invalid_credentials', '用户名或密码不正确');
    }
    throttle.recordSuccess();
    return { user: { id: user.id, username: user.username }, token: this.startLogin(user.id, null) };
  }

  /** The entrance is checked before any renewal or expiry write: a login it does not take is left alone. */
  authenticate(token: string | undefined, entrance: Entrance): Authenticated | undefined {
    if (!token) return undefined;
    const tokenHash = hashToken(token);
    const row = this.db
      .select({ login: logins, user: users, passkey: { rpId: passkeys.rpId, hostId: passkeys.hostId } })
      .from(logins)
      .innerJoin(users, eq(users.id, logins.userId))
      .leftJoin(passkeys, eq(passkeys.id, logins.passkeyId))
      .where(eq(logins.tokenHash, tokenHash))
      .get();
    if (!row) return undefined;
    if ('local' in entrance) {
      if (row.login.passkeyId) return undefined;
    } else {
      const scope = entrance.passkey;
      if (entrance.loginHash && entrance.loginHash !== tokenHash) return undefined;
      if (!scope || !row.passkey || row.passkey.rpId !== scope.rpId || row.passkey.hostId !== scope.hostId)
        return undefined;
    }
    const now = this.now();
    if (Date.parse(row.login.expiresAt) <= now.getTime()) {
      this.db.delete(logins).where(eq(logins.tokenHash, tokenHash)).run();
      return undefined;
    }
    const passkey = row.login.passkeyId !== null;
    const renewed = now.getTime() - Date.parse(row.login.lastSeenAt) >= RENEW_AFTER_MS;
    if (renewed) this.renew(tokenHash, now, passkey);
    return {
      user: { id: row.user.id, username: row.user.username },
      renewed,
      loginHash: tokenHash,
      agentCheck: row.login.agentCheck,
      passkeyId: row.login.passkeyId,
      expiresAt: renewed ? this.expiry(now, passkey) : row.login.expiresAt,
      verifiedAt: row.login.verifiedAt,
    };
  }

  /**
   * A passkey login does a sensitive operation (issuing access, deleting a passkey) only within five
   * minutes of a user verification; logging in is one. A password login is never asked (B-O1).
   */
  requireRecentPasskeyVerification(login: Authenticated): void {
    if (!login.passkeyId) return;
    if (login.verifiedAt && Date.parse(login.verifiedAt) + PASSKEY_VERIFICATION_WINDOW_MS > this.now().getTime())
      return;
    throw new AppError(403, 'passkey_verification_required', '这项操作要先用通行密钥验证一次');
  }

  /** Whether the login still exists and has not expired; no writes. */
  isActive(loginHash: string, options?: { humanOnly: boolean }): boolean {
    const row = this.db
      .select({ expiresAt: logins.expiresAt, agentCheck: logins.agentCheck })
      .from(logins)
      .where(eq(logins.tokenHash, loginHash))
      .get();
    return Boolean(row && !(options?.humanOnly && row.agentCheck) && Date.parse(row.expiresAt) > this.now().getTime());
  }

  /** Ends this one login everywhere; others, the pairing and push subscriptions stay. */
  logout(token: string | undefined): void {
    if (!token) return;
    const removed = this.db
      .delete(logins)
      .where(eq(logins.tokenHash, hashToken(token)))
      .returning({ tokenHash: logins.tokenHash })
      .all();
    if (removed.length) this.revoked({ loginHashes: removed.map((row) => row.tokenHash) });
  }

  /**
   * The passkey logins a device channel would refuse now: all but those of `keep`, every one when it
   * is null. Left after leave or join (online, offline) or a changed web origin, they would only ever
   * be refused, so they go instead of waiting for their expiry (security review #12).
   */
  revokePasskeyLogins(keep: PasskeyScope | null): void {
    const removed = deletePasskeyLogins(this.db, keep);
    if (removed.length) this.revoked({ loginHashes: removed });
  }

  /** For tests: everything the database holds about users and logins. */
  debugDump(): unknown {
    return { users: this.db.select().from(users).all(), logins: this.db.select().from(logins).all() };
  }

  /** A passkey login starts verified: the ceremony that made it verified the user. */
  startLogin(userId: string, passkeyId: string | null): string {
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    this.db.delete(logins).where(lt(logins.expiresAt, now.toISOString())).run();
    this.db
      .insert(logins)
      .values({
        tokenHash: hashToken(token),
        userId,
        passkeyId,
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        expiresAt: this.expiry(now, passkeyId !== null),
        verifiedAt: passkeyId ? now.toISOString() : null,
      })
      .run();
    return token;
  }

  /** How long the cookie of this kind of login lasts. */
  ttlMs(passkey: boolean): number {
    return passkey ? this.config.passkeyLoginTtlMs : this.config.loginTtlMs;
  }

  private renew(tokenHash: string, now: Date, passkey: boolean): void {
    this.db
      .update(logins)
      .set({ lastSeenAt: now.toISOString(), expiresAt: this.expiry(now, passkey) })
      .where(eq(logins.tokenHash, tokenHash))
      .run();
  }

  private expiry(now: Date, passkey: boolean): string {
    return new Date(now.getTime() + this.ttlMs(passkey)).toISOString();
  }

  private decoy(): Promise<string> {
    this.decoyHash ??= hashPassword(randomBytes(16).toString('hex'));
    return this.decoyHash;
  }
}

/**
 * Deletes the passkey logins outside `keep` (all when null) and returns their hashes. The offline
 * command line uses it directly: no Server there has streams to close.
 */
export function deletePasskeyLogins(db: Db, keep: PasskeyScope | null): string[] {
  const kept = keep
    ? notInArray(
        logins.passkeyId,
        db
          .select({ id: passkeys.id })
          .from(passkeys)
          .where(and(eq(passkeys.rpId, keep.rpId), eq(passkeys.hostId, keep.hostId))),
      )
    : undefined;
  return db
    .delete(logins)
    .where(and(isNotNull(logins.passkeyId), kept))
    .returning({ tokenHash: logins.tokenHash })
    .all()
    .map((row) => row.tokenHash);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function loginLocked(lockedForMs: number): AppError {
  const seconds = Math.ceil(lockedForMs / 1000);
  return new AppError(429, 'login_locked', `登录失败次数过多，请在 ${seconds} 秒后再试`, undefined, {
    'Retry-After': String(seconds),
  });
}
