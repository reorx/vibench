import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { relayInviteSchema } from '@vibench/connection/relay';
import { relayUrlSchema, DEFAULT_RELAY_URL } from './state.ts';

const directCommands = [
  z.strictObject({ command: z.literal('direct_set'), url: z.string().min(1).max(2048) }),
  z.strictObject({ command: z.literal('direct_clear') }),
  z.strictObject({ command: z.literal('direct_status') }),
] as const;
export const directCommandSchema = z.discriminatedUnion('command', directCommands);

const relayCommands = [
  z.strictObject({ command: z.literal('status') }),
  z.strictObject({ command: z.literal('on') }),
  z.strictObject({ command: z.literal('off') }),
  z.strictObject({ command: z.literal('leave'), yes: z.boolean().optional() }),
  z.strictObject({
    command: z.literal('join'),
    url: relayUrlSchema.default(DEFAULT_RELAY_URL),
    invite: relayInviteSchema,
  }),
] as const;
/**
 * Commands of the Server that only its owner may carry out while it runs, because they must reach
 * its open streams: a pairing link (one writer of links and host state), a new password or user name
 * (every login's streams close), and stopping a session (the live Dispatcher connection). get_user reads
 * the user name the same way: the command line's process never opens a running Server's database. pair_code and
 * server_status are only for a running Server (no offline fallback): a code for the host's own
 * dispatcher to pair with over loopback (`vibench setup`), and what that Server is (`vibench status`).
 */
const perfDevice = z.union([z.literal(true), z.string().min(1).max(100).regex(/^\S+$/)]).optional();
const hostCommands = [
  z.strictObject({
    command: z.literal('pair_code'),
    name: z.string().min(1).max(200).optional(),
    adoptDeviceId: z.string().min(1).max(100).optional(),
  }),
  z.strictObject({ command: z.literal('worktree_scan'), apply: z.boolean() }),
  z.strictObject({ command: z.literal('permission_check') }),
  z.strictObject({ command: z.literal('server_status') }),
  z.strictObject({
    command: z.literal('perf_record'),
    device: perfDevice,
    seconds: z.number().int().min(5).max(120).default(30),
  }),
  z.strictObject({ command: z.literal('perf_memory'), device: perfDevice }),
  z.strictObject({ command: z.literal('stop_session'), sessionId: z.string().min(1), dbPath: z.string().min(1) }),
  z.strictObject({ command: z.literal('pair_link') }),
  z.strictObject({ command: z.literal('get_user') }),
  z.strictObject({
    command: z.literal('set_user'),
    username: z.string().min(1).max(200),
    passwordHash: z.string().regex(/^\$argon2id\$[!-~]{1,500}$/),
    /** Gives the existing user this name; without it another name is refused (user_exists). */
    rename: z.boolean().optional(),
  }),
] as const;
export const relayCommandSchema = z.discriminatedUnion('command', relayCommands);
export const commandSchema = z.discriminatedUnion('command', [...relayCommands, ...directCommands, ...hostCommands]);
export type RelayCommand = z.infer<typeof relayCommandSchema>;
export type HostCommand = z.infer<(typeof hostCommands)[number]>;
export type ManagementCommand = z.infer<typeof commandSchema>;
/**
 * How long a stop_session call may take, on the client and on the management socket: longer than the server's
 * own wait for the session's end (domain/agent-sessions.ts STOP_WAIT_MS, 120 s), so that its answer
 * (session_not_stopped) reaches the client instead of being cut off as management_unavailable.
 */
export const STOP_SESSION_TIMEOUT_MS = 135_000;
const errorCodes = new Set([
  'recording_busy',
  'worktrees_unavailable',
  'worktree_scan_busy',
  'sampler_unavailable',
  'record_write_failed',
  'state_busy',
  'direct_unavailable',
  'direct_listen_failed',
  'database_mismatch',
  'issue_busy',
  'issue_lifecycle_busy',
  'issue_not_startable',
  'session_starting',
  'session_not_stopped',
  'session_ended',
  'side_session',
  'not_found',
  'dispatcher_offline',
  'dispatcher_disconnected',
  'command_timeout',
  'internal_error',
  'invalid_command',
  'invalid_result',
  'state_error',
  'configuration_error',
  'already_joined',
  'confirmation_required',
  'not_joined',
  'host_revoked',
  'host_unauthorized',
  'host_replaced',
  'invalid_message',
  'unsupported_relay_protocol',
  'invite_invalid',
  'invite_expired',
  'invite_used',
  'invite_revoked',
  'invite_expired_linked',
  'relay_full',
  'relay_waiting',
  'relay_full_manual',
  'relay_checking',
  'rate_limited',
  'capacity',
  'timeout',
  'service_unavailable',
  'join_unknown',
  'relay_unreachable',
  'management_unavailable',
  'closing',
  'relay_unjoined',
  'relay_revoked',
  'relay_disabled',
  'web_origin_missing',
  'host_identity_unavailable',
  'user_missing',
  'user_exists',
  'device_not_found',
  'device_not_adoptable',
]);
/** A fixed code for the other end; an application error carries its code, anything else is state_error. */
export function safeError(error: unknown): string {
  if (!(error instanceof Error)) return 'state_error';
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && errorCodes.has(code)) return code;
  return errorCodes.has(error.message) ? error.message : 'state_error';
}
export type OwnerUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

/** Only called after acquiring ownership: a leftover pathname cannot belong to another valid writer. */
export async function startManagement(
  dir: string,
  handle: (value: unknown) => Promise<unknown>,
  upgrade?: OwnerUpgrade,
): Promise<Server> {
  const path = join(dir, 'control.sock');
  if (existsSync(path)) unlinkSync(path);
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/') throw new Error('invalid_message');
      let body = '';
      for await (const chunk of req) {
        body += chunk.toString();
        if (Buffer.byteLength(body) > 8192) throw new Error('invalid_message');
      }
      const value = JSON.parse(body);
      if (value?.command === 'worktree_scan') req.socket.setTimeout(900_000);
      if (value?.command === 'stop_session') req.socket.setTimeout(STOP_SESSION_TIMEOUT_MS);
      if (value?.command === 'perf_record') req.socket.setTimeout(135000);
      const result = await handle(value);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, result }));
    } catch (error) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, code: safeError(error) }));
    }
  });
  if (upgrade) server.on('upgrade', upgrade);
  server.maxConnections = 16;
  server.timeout = 10000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      chmodSync(path, 0o600);
      resolve();
    });
  });
  return server;
}
export function callManagement(
  dir: string,
  command: ManagementCommand,
  timeoutMs = command.command === 'perf_record' ? (command.seconds + 15) * 1000 : 10000,
): Promise<unknown> {
  const limit = command.command === 'perf_memory' || command.command === 'perf_record' ? 256 * 1024 : 8192;
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(command);
    const req = request(
      {
        socketPath: join(dir, 'control.sock'),
        agent: false,
        path: '/',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => {
          text += chunk.toString();
          if (Buffer.byteLength(text) > limit) req.destroy(new Error('management_unavailable'));
        });
        res.on('error', () => reject(new Error('management_unavailable')));
        res.on('end', () => {
          try {
            const value = JSON.parse(text);
            if (value.ok) resolve(value.result);
            else reject(new Error(errorCodes.has(value.code) ? value.code : 'state_error'));
          } catch {
            reject(new Error('management_unavailable'));
          }
        });
      },
    );
    const timer = setTimeout(
      () => req.destroy(new Error(command.command === 'join' ? 'join_unknown' : 'management_unavailable')),
      timeoutMs,
    );
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end(body);
  });
}
