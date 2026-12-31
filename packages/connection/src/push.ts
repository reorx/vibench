import { entryOf } from './notice-entry.ts';

// The fixed shell of every Web Push a host sends: `{ apiVersion, hostId, notice }`. Pushes do not go
// through the tunnel, so the service worker that receives one may be older or newer than the host;
// the shell never changes, and only the notice inside follows API_VERSION. No dependencies, so it runs
// in a service worker.

export const GENERIC_TEXT = { title: 'Vibench', body: 'Vibench 有新的待处理事项。' } as const;
const WEB_PUSH = 8030;

/** The envelope alone, before the optional Apple notification, in UTF-8 bytes. */
export const PUSH_PAYLOAD_LIMIT = 3000;
/** The most a receiver reads, in UTF-8 bytes; anything longer is not an envelope. */
export const PUSH_INPUT_LIMIT = 8192;

export interface PushEnvelope {
  apiVersion: number;
  /** The relay host ID of a hosted subscription; null for one made on the host's local entrance. */
  hostId: string | null;
  /** Interpret only when apiVersion equals the receiver's own API_VERSION. */
  notice: unknown;
}

/** Safari may show this notification without ever starting a service worker. */
export function declarativePush(envelope: PushEnvelope, origin: string) {
  return {
    web_push: WEB_PUSH,
    mutable: true,
    notification: { ...GENERIC_TEXT, navigate: new URL(entryOf(envelope), origin).href, data: envelope },
  };
}

const HOST_ID = /^rh_[A-Za-z0-9_-]{43}$/;
const KEYS = ['apiVersion', 'hostId', 'notice'];

/**
 * The shell of a push, or null when the text is not one: too long, not JSON, not exactly the three
 * fields, or one of them of the wrong type. The notice is handed over as it is, never interpreted.
 */
export function readPushEnvelope(text: string): PushEnvelope | null {
  return envelope(parse(text));
}

/** Older browsers deliver the whole Apple payload as text. Never trust its URL or words. */
export function readPush(text: string): PushEnvelope | null {
  const value = parse(text);
  if (value && typeof value === 'object' && 'web_push' in value) {
    if (value.web_push !== WEB_PUSH || !('notification' in value)) return null;
    const n = value.notification;
    return n && typeof n === 'object' && 'data' in n ? envelope(n.data) : null;
  }
  return envelope(value);
}

function parse(text: string): unknown {
  if (new TextEncoder().encode(text).length > PUSH_INPUT_LIMIT) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function envelope(value: unknown): PushEnvelope | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const object = value as Record<string, unknown>;
  if (Object.keys(object).length !== KEYS.length || !KEYS.every((key) => Object.hasOwn(object, key))) return null;
  const { apiVersion, hostId, notice } = object;
  if (typeof apiVersion !== 'number' || !Number.isSafeInteger(apiVersion) || apiVersion <= 0) return null;
  if (hostId !== null && (typeof hostId !== 'string' || !HOST_ID.test(hostId))) return null;
  if (notice === null || notice === undefined) return null;
  return { apiVersion, hostId, notice };
}
