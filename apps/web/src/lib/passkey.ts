import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import { passkeyUserHandle } from '@vibench/connection/passkey';
import { ApiError } from './api/client.ts';
import type { WebAuthnJSON } from './api/types.ts';

// What the passkey pages make of the browser and of the server (kb/plans/2026-10-28-public-access/passkey-login.md,
// kb/plans/2026-10-29-hosted-pwa-relay/pairing-login.md): which failures of the system's passkey sheet the user
// caused, what a new device is called before the user names it (the push notifications' devices
// reuse it), and what the page says of a pairing link the host will not take. The browser library's types meet the server's JSON
// here and nowhere else.

/**
 * The system's passkey sheet, as the pages use it through the runtime (`webauthn` in app/runtime.ts;
 * the stories' stand-in in storybook/runtime.ts). Options and responses are the server's JSON as is.
 */
export interface WebAuthn {
  supported(): boolean;
  authenticate(options: WebAuthnJSON): Promise<WebAuthnJSON>;
  register(options: WebAuthnJSON): Promise<WebAuthnJSON>;
  /** Asks the system to hide a passkey the host no longer has (forgetUnknownPasskey). Best effort; it may not support it. */
  forget(rpId: string, credentialId: string): Promise<void>;
}

/** Only the paired login page can direct the user to disconnect. Other SecurityErrors need not involve the RP. */
export function passkeySiteMismatch(error: unknown): boolean {
  return (
    error instanceof Error && error.name === 'SecurityError' && 'code' in error && error.code === 'ERROR_INVALID_RP_ID'
  );
}

/** Why the system's passkey sheet failed, as far as the page cares. */
export type PasskeyFailure = 'cancelled' | 'already_registered' | 'unsupported' | 'other';

const UNSUPPORTED = 'WebAuthn is not supported in this browser';

/**
 * The user pressed 取消 in the sheet, or it was aborted (nothing to show); this device holds a passkey
 * for the account already; the browser has no WebAuthn at all, or nothing here can make or use a
 * passkey (NotSupportedError: no authenticator that does discoverable keys or the algorithms; the
 * library keeps the name when it wraps it); or anything else, shown as it came.
 */
export function passkeyFailure(error: unknown): PasskeyFailure {
  if (!(error instanceof Error)) return 'other';
  const code = 'code' in error ? error.code : undefined;
  if (error.name === 'NotAllowedError' || code === 'ERROR_CEREMONY_ABORTED') return 'cancelled';
  if (code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') return 'already_registered';
  if (error.message === UNSUPPORTED || error.name === 'NotSupportedError') return 'unsupported';
  return 'other';
}

/**
 * After a refused passkey login: asks the browser to forget the key only when the host said it is one
 * of its own it no longer has (401 passkey_unknown, with the user it was made for) and the key's user
 * handle is the one `hostId` — the host this page pinned, never whatever the host says — makes for that
 * user. Every host shares one RP, so the picker offers other hosts' keys too; those (passkey_other_host,
 * or a host claiming them) stay. Whether it asked; the signal itself is not waited for, since Safari's
 * may never settle (WebKit 298951).
 */
export async function forgetUnknownPasskey(
  webauthn: WebAuthn,
  hostId: string,
  error: unknown,
  options: WebAuthnJSON,
  response: WebAuthnJSON,
): Promise<boolean> {
  if (!(error instanceof ApiError) || error.code !== 'passkey_unknown' || error.userId === undefined) return false;
  const handle = (response.response as { userHandle?: unknown } | undefined)?.userHandle;
  if (typeof options.rpId !== 'string' || typeof response.id !== 'string' || typeof handle !== 'string') return false;
  if ((await passkeyUserHandle(hostId, error.userId)) !== handle) return false;
  webauthn.forget(options.rpId, response.id).catch(() => undefined);
  return true;
}

/**
 * The name a new passkey starts with, from the browser's user agent: iPhone, iPad, Mac, Android,
 * Windows, else 这台设备. iPadOS's Safari calls itself a Mac; `touchPoints` (navigator.maxTouchPoints)
 * tells it apart.
 */
export function guessDeviceName(userAgent: string, touchPoints = 0): string {
  if (/iPhone/.test(userAgent)) return 'iPhone';
  if (/iPad/.test(userAgent)) return 'iPad';
  if (/Macintosh|Mac OS X/.test(userAgent)) return touchPoints > 1 ? 'iPad' : 'Mac';
  if (/Android/.test(userAgent)) return 'Android';
  if (/Windows/.test(userAgent)) return 'Windows';
  return '这台设备';
}

/**
 * What the pairing page says of a link the host will not take (PRD 功能 2「链接有问题」); the page
 * adds where to make a new one. Revoked is a newer link made since, or the host's relay identity changed.
 */
export const LINK_PROBLEMS = {
  passkey_link_invalid: '主机不认这条配对链接',
  passkey_link_used: '这条配对链接已经用过了',
  passkey_link_revoked: '这条配对链接已经作废：Mac 上生成了新的链接，或者主机的中转身份变了',
  passkey_link_expired: '这条配对链接已经过期',
} as const;

const NAME_LIMIT = 60;

/**
 * Whether a passkey's name can be saved, as the server checks it: not blank, at most 60 characters
 * as they are seen. It is sent as written, spaces and all; a blank one just cannot be sent.
 */
export function checkPasskeyName(name: string): { ok: true } | { ok: false; reason?: string } {
  if (name.trim() === '') return { ok: false };
  if (Array.from(name).length > NAME_LIMIT) return { ok: false, reason: `名字不能超过 ${NAME_LIMIT} 个字` };
  return { ok: true };
}

// The server's JSON and the browser library's types are the same thing; these are the one place
// that says so.

export function requestOptions(json: WebAuthnJSON): PublicKeyCredentialRequestOptionsJSON {
  return json as unknown as PublicKeyCredentialRequestOptionsJSON;
}

export function creationOptions(json: WebAuthnJSON): PublicKeyCredentialCreationOptionsJSON {
  return json as unknown as PublicKeyCredentialCreationOptionsJSON;
}

export function responseJSON(response: AuthenticationResponseJSON | RegistrationResponseJSON): WebAuthnJSON {
  return response as unknown as WebAuthnJSON;
}
