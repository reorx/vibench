import type { PairingOffer } from '@vibench/http';
import { base64urlBytes, bytesBase64url } from '../tunnel/keys.ts';

// The pairing link (kb/plans/2026-10-29-hosted-pwa-relay/pairing-login.md「配对信封与本地解析」):
// `<the hosted page's origin>/#offer=<canonical unpadded base64url of the UTF-8 JSON>`, the JSON
// exactly {format:1, relayUrl, hostId, hostPublicKey, token} (apps/server/src/auth/pairing.ts writes
// it). What the page reads that is not exactly that is refused: the page never goes to a link's
// address, and connects only to the relay its own build names. The link lives only in the page's
// memory (never stored, logged or sent): the token goes to the host inside the tunnel.

/** The whole input, in UTF-8 bytes. */
export const OFFER_LIMIT = 8192;

/** Where this build's page lives and which relay it connects to (lib/web-build.ts). */
export interface OfferBuild {
  origin: string | null;
  relayUrl: string | null;
}

export type OfferProblem = 'too_long' | 'not_link' | 'other_site' | 'no_offer' | 'bad_offer' | 'other_relay';

export type OfferResult = { ok: true; offer: PairingOffer } | { ok: false; problem: OfferProblem };

const KEYS = ['format', 'relayUrl', 'hostId', 'hostPublicKey', 'token'];
const HOST_ID = /^rh_[A-Za-z0-9_-]{43}$/;
const FRAGMENT = /^#offer=([A-Za-z0-9_-]+)$/;

/** A pasted or opened pairing link, read as the spec has it: whitespace around a pasted one is not part of it. */
export function parseOffer(input: string, build: OfferBuild): OfferResult {
  if (new TextEncoder().encode(input).length > OFFER_LIMIT) return refused('too_long');
  const text = input.trim();
  if (/\s/.test(text) || !URL.canParse(text) || !/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return refused('not_link');
  const url = new URL(text);
  if (
    build.origin === null ||
    url.origin !== build.origin ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== ''
  )
    return refused('other_site');
  const payload = FRAGMENT.exec(url.hash)?.[1];
  if (payload === undefined) return refused('no_offer');
  const offer = decode(payload);
  if (!offer) return refused('bad_offer');
  if (offer.relayUrl !== build.relayUrl) return refused('other_relay');
  return { ok: true, offer };
}

/** The fragment a link carries this offer in: what the page before a reload leaves the one after it. */
export function offerFragment({ format, relayUrl, hostId, hostPublicKey, token }: PairingOffer): string {
  const json = JSON.stringify({ format, relayUrl, hostId, hostPublicKey, token });
  return `#offer=${bytesBase64url(new TextEncoder().encode(json))}`;
}

/** The offer's JSON, when it is exactly what the host writes. */
function decode(payload: string): PairingOffer | undefined {
  const bytes = base64urlBytes(payload);
  if (!bytes) return undefined;
  let json: string;
  let value: unknown;
  try {
    json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = objectKeys(json);
  if (!keys || new Set(keys).size !== keys.length) return undefined;
  if (keys.length !== KEYS.length || !KEYS.every((key) => keys.includes(key))) return undefined;
  const offer = value as Record<string, unknown>;
  const ok =
    offer.format === 1 &&
    typeof offer.relayUrl === 'string' &&
    typeof offer.hostId === 'string' &&
    HOST_ID.test(offer.hostId) &&
    typeof offer.hostPublicKey === 'string' &&
    base64urlBytes(offer.hostPublicKey)?.length === 32 &&
    typeof offer.token === 'string' &&
    base64urlBytes(offer.token)?.length === 32;
  return ok ? (offer as unknown as PairingOffer) : undefined;
}

/**
 * The keys of the JSON object in `json` (already parsed once, so well formed), duplicates and all:
 * JSON.parse keeps only the last of two equal keys, so it cannot tell.
 */
function objectKeys(json: string): string[] | undefined {
  let at = 0;
  const space = () => {
    while (/\s/.test(json[at] ?? '')) at += 1;
  };
  /** A string token from `at`, as JSON.parse reads it. */
  const string = (): string => {
    const start = at;
    at += 1;
    while (json[at] !== '"') at += json[at] === '\\' ? 2 : 1;
    at += 1;
    return JSON.parse(json.slice(start, at)) as string;
  };
  /** Steps over one value of any kind. */
  const skip = () => {
    if (json[at] === '"') return void string();
    let depth = 0;
    while (at < json.length) {
      const char = json[at]!;
      if (char === '"') {
        string();
        continue;
      }
      if (char === '{' || char === '[') depth += 1;
      else if (char === '}' || char === ']') {
        if (depth === 0) return;
        depth -= 1;
      } else if (char === ',' && depth === 0) return;
      at += 1;
    }
  };
  space();
  if (json[at] !== '{') return undefined;
  at += 1;
  const keys: string[] = [];
  space();
  if (json[at] === '}') return keys;
  for (;;) {
    space();
    if (json[at] !== '"') return undefined;
    keys.push(string());
    space();
    at += 1; // the colon
    space();
    skip();
    space();
    if (json[at] === '}') return keys;
    if (json[at] !== ',') return undefined;
    at += 1;
  }
}

function refused(problem: OfferProblem): OfferResult {
  return { ok: false, problem };
}

/** What the page says of a link it cannot use. The first two are the PRD's 格式不对. */
export function offerProblemText(problem: OfferProblem): string {
  switch (problem) {
    case 'too_long':
      return '内容太长，不是配对链接';
    case 'not_link':
      return '这不是配对链接，格式不对';
    case 'other_site':
      return '这不是这个网页的配对链接';
    case 'no_offer':
      return '链接里没有配对信息';
    case 'bad_offer':
      return '链接里的配对信息不完整，或者被改过';
    case 'other_relay':
      return '链接要连的中转服务不是这个网页用的';
  }
}

/**
 * An address the page was opened at that carries an offer, well formed or not: the link as it was
 * (kept in memory only, for copying) and the address without its fragment, which the page puts in
 * the address bar before anything else happens.
 */
export function offerInAddress(href: string): { link: string; cleaned: string } | undefined {
  const url = new URL(href);
  if (!/^#(?:.*&)?offer=/.test(url.hash)) return undefined;
  return { link: href, cleaned: url.pathname + url.search };
}
