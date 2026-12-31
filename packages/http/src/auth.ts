export interface AuthMethods {
  /** This Mac's own entrance, or a device channel through the relay. Never decided by a request header. */
  ingress: 'local' | 'tunnel';
  /** Only on the local entrance. */
  password: boolean;
  /** Only in a device channel, and only when the Server has a web origin. */
  passkey: boolean;
  webOrigin: string | null;
  /** This Mac has no user yet, so nobody can log in until one is set up. Local entrance only: always false in a device channel. */
  accountMissing: boolean;
}

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** Made for the current web origin and host identity, so it can log in now; false after leaving the relay. */
  usable: boolean;
}

/** `url` is `<webOrigin>/#offer=<base64url of the PairingOffer JSON>`; the token is only in there. */
export interface PasskeyLink {
  url: string;
  expiresAt: string;
}

/**
 * What a pairing link carries after `#offer=`, as UTF-8 JSON with exactly these keys. `hostPublicKey`
 * is the host's Noise static key and `token` 32 random bytes, both canonical unpadded base64url.
 */
export interface PairingOffer {
  format: 1;
  relayUrl: string;
  hostId: string;
  hostPublicKey: string;
  token: string;
}

/** The host a valid link belongs to, as the host itself reports it. */
export interface PairingHost {
  id: string;
  /** For people to recognise the Mac; never an identity. */
  name: string;
  publicKey: string;
}

export interface PasskeyLinkState {
  expiresAt: string;
  host: PairingHost;
}

/** Why no pairing link can be made now. A connection that is only down for a while is not one of them. */
export type PairingUnavailableReason =
  | 'relay_unjoined'
  | 'relay_revoked'
  | 'relay_disabled'
  | 'web_origin_missing'
  | 'host_identity_unavailable';

/** POST /api/relay/join, only from the installed local Web. Never persist this single-use code. */
export interface RelayJoinRequest {
  code: string;
}

/**
 * In addition to the common version, authentication and request errors. Never retry automatically.
 * The code was not consumed by `relay_full`, `relay_waiting` (legacy), `relay_full_manual` (full for any code),
 * `invite_expired_linked` (renew from the application, no new questionnaire), `invite_expired` (ask whoever gave
 * the code), `relay_checking` and `relay_unreachable`. After `join_unknown` read the status first.
 */
export type RelayJoinErrorCode =
  | 'relay_join_forbidden'
  | 'invite_invalid'
  | 'invite_expired'
  | 'invite_expired_linked'
  | 'relay_full'
  | 'relay_waiting'
  | 'relay_full_manual'
  | 'relay_checking'
  | 'invite_used'
  | 'invite_revoked'
  | 'already_joined'
  | 'rate_limited'
  | 'relay_unreachable'
  | 'relay_unavailable'
  | 'relay_state_error'
  | 'join_unknown';

/** GET /api/relay/status and successful POST /api/relay/join. No credential, key or token. */
export interface HostRelayStatus {
  direct: { url: string } | null;
  host: { id: string | null; name: string };
  membership: 'unjoined' | 'joined' | 'revoked';
  enabled: boolean;
  connection: 'stopped' | 'connecting' | 'connected' | 'error';
  pairing: { available: boolean; reason: PairingUnavailableReason | null };
}

/**
 * Why a passkey login is refused, all 401. Every host shares one web origin (RP), so the system's
 * picker also offers the keys of other hosts:
 * - `passkey_unknown`: the key's handle is this host's current one and the host no longer has the
 *   key (deleted, or its registration never completed). The page may ask the browser to forget it,
 *   after checking the handle itself (PasskeyUnknownError).
 * - `passkey_other_host`: the handle is not this host's current one: another Mac, this Mac before it
 *   joined the relay again, or no handle at all. Leave the key alone and let the user pick again.
 * - `passkey_failed`: the check did not pass; ask for new options and try again.
 */
export type PasskeyLoginRefusal = 'passkey_unknown' | 'passkey_other_host' | 'passkey_failed';

/**
 * The `error` of a 401 `passkey_unknown`, which also names the user the refused key was made for.
 * The page forgets the key only when `passkeyUserHandle(<the host ID it pinned>, userId)` from
 * `@vibench/connection/passkey` equals the `userHandle` the authenticator returned, so no host, honest
 * or not, can make the browser forget another host's keys.
 */
export interface PasskeyUnknownError {
  code: 'passkey_unknown';
  message: string;
  userId: string;
}

/**
 * POST /api/auth/passkey/verify: a passkey login proved its user again (Face ID) with the key it
 * logged in with. Until `verifiedUntil` (five minutes on) it may do the operations that otherwise
 * answer 403 `passkey_verification_required`; logging in counts as one such proof.
 */
export interface PasskeyVerification {
  verifiedUntil: string;
}

/** WebAuthn JSON options and browser responses, forwarded unchanged; no library dependency. */
export type WebAuthnJSON = { [key: string]: unknown };
