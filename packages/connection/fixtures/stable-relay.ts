// Frozen client examples of the stable versions and the readers for messages returned to those clients.
/**
 * The newest stable version this file covers. When src/relay.ts changed between it and the version everybody has,
 * `pnpm release prepare` refuses the next one: compare that version's src/relay.ts with this file, freeze what is
 * new, then change this line.
 * 1.0.0 to 1.1.2 speak what was frozen before 1.0; 1.2.3 added the join outcomes below and vb_ codes; 1.2.4 and
 * 1.2.5 added only the optional machine header, which is outside the messages; 1.2.6 and 1.3.1 changed nothing here.
 * Up to 1.8.0 only comments changed: the same messages and codes (1.8.0 sends relay_full_manual for every full relay).
 */
export const stableVersion = '1.8.0';
export const hostId = `rh_${'a'.repeat(43)}`;
export const credential = `rc_${'b'.repeat(43)}`;
export const generation = 'c'.repeat(22);
export const connectionId = 'd'.repeat(22);
export const attachToken = 'e'.repeat(43);
export const versions = { apiVersion: 1, tunnelVersion: 1, dispatcherProtocolVersion: 10, build: 'test' };
export const clientMessages = [
  { kind: 'join', relayProtocol: 1, invite: `ri_${'f'.repeat(43)}` },
  { kind: 'host', relayProtocol: 1, hostId, credential, versions },
  { kind: 'device', relayProtocol: 1, hostId },
  { kind: 'attach', relayProtocol: 1, hostId, generation, connectionId, attachToken },
  { kind: 'reject', connectionId, code: 'tunnel_unavailable' },
  { kind: 'ping', nonce: 'n' }, { kind: 'pong', nonce: 'n' },
  { kind: 'device_state', connectionId, state: 'authenticated' },
  { kind: 'join', relayProtocol: 1, invite: 'vb_2x4y6z8a0b1c2d3e4f5g6h7j8k' },
];
export const serverMessages = [
  { kind: 'joined', hostId, credential, joinedAt: '2026-10-29T00:00:00.000Z' },
  { kind: 'host_ready', generation, heartbeatMs: 20000 },
  { kind: 'paired', connectionId, versions },
  { kind: 'incoming', generation, connectionId, attachToken },
  { kind: 'ping', nonce: 'n' }, { kind: 'pong', nonce: 'n' },
  { kind: 'error', code: 'capacity', retryAfterMs: 1000 },
];

import { z } from 'zod';
export const RELAY_SUBPROTOCOL = 'vibench-relay-v1';
/** What a join of 1.2.3 and later offers next to RELAY_SUBPROTOCOL, and the only extra codes its reader knows. */
export const RELAY_JOIN_OUTCOMES = 'vibench-relay-join-outcomes-v1';
export const joinOutcomeCodes = ['relay_full', 'relay_waiting', 'relay_full_manual', 'invite_expired_linked', 'relay_checking'] as const;
function stableReader(outcomes: readonly string[] = []) {
  const opaque = (prefix: string, length: number) => z.string().regex(new RegExp(`^${prefix}[A-Za-z0-9_-]{${length}}$`));
  const hostId = opaque('rh_', 43);
  const credential = opaque('rc_', 43);
  const connectionId = opaque('', 22);
  const generation = opaque('', 22);
  const attachToken = opaque('', 43);
  const versions = z.strictObject({
    apiVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    tunnelVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    dispatcherProtocolVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    build: z.string().min(1).max(128),
  });
  const ping = z.strictObject({ kind: z.literal('ping'), nonce: z.string().min(1).max(128) });
  const pong = z.strictObject({ kind: z.literal('pong'), nonce: z.string().min(1).max(128) });
  const relayErrorCodes = [
    'invalid_message', 'unsupported_relay_protocol', 'invite_invalid', 'invite_expired', 'invite_used', 'invite_revoked',
    'host_unauthorized', 'host_revoked', 'host_offline', 'attach_invalid', 'host_replaced', 'rate_limited', 'capacity',
    'service_unavailable', 'timeout',
  ] as const;
  return z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('joined'), hostId, credential, joinedAt: z.iso.datetime() }),
    z.strictObject({ kind: z.literal('host_ready'), generation, heartbeatMs: z.literal(20000) }),
    z.strictObject({ kind: z.literal('paired'), connectionId, versions }),
    z.strictObject({ kind: z.literal('incoming'), generation, connectionId, attachToken }),
    ping, pong,
    z.strictObject({ kind: z.literal('error'), code: z.enum([...relayErrorCodes, ...outcomes]), retryAfterMs: z.number().int().min(1).max(60000).optional() }),
  ]);
}
export const relayServerSchema = stableReader();
/** The reader of a join that offered RELAY_JOIN_OUTCOMES. */
export const relayJoinOutcomeSchema = stableReader(joinOutcomeCodes);
