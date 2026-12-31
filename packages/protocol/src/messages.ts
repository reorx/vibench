import { z } from 'zod';
import { commandSchema, resultSchema } from './commands.ts';
import { absolutePathSchema, idSchema, timestampSchema } from './common.ts';
import {
  herdrStateMessageSchema,
  herdrStatusSchema,
  herdrTerminalFrameMessageSchema,
  herdrTerminalClosedMessageSchema,
} from './herdr.ts';
import { monitorStateMessageSchema } from './monitor.ts';
import {
  helloSyncSchema,
  sessionsClaudeApiMessageSchema,
  sessionsClaudeApiRequestMessageSchema,
  sessionsConfigSchema,
  sessionsEventAckMessageSchema,
  sessionsEventMessageSchema,
  sessionsReplicaAckMessageSchema,
  sessionsReplicaMessageSchema,
  sessionsStoreSchema,
  sessionsSyncedMessageSchema,
  welcomeSyncSchema,
} from './sessions.ts';

// ---- handshake ----

export const claudeGuardSchema = z.object({
  state: z.enum(['clear', 'stopping', 'halted']),
  reason: z.string(),
  changedAt: timestampSchema,
});
export type ClaudeGuardState = z.infer<typeof claudeGuardSchema>;
export const claudeGuardMessageSchema = z.object({ kind: z.literal('claude.guard'), guard: claudeGuardSchema });

/** First message on every connection, sent by the dispatcher. */
export const helloSchema = z.object({
  kind: z.literal('hello'),
  protocolVersion: z.number().int().positive(),
  claudeGuard: claudeGuardSchema,
  /** Left out when herdr integration is disabled on this device. */
  herdr: herdrStatusSchema.optional(),
  dispatcher: z.object({
    hostname: z.string().min(1).optional(),
    home: z.string().min(1).optional(),
    /**
     * The device's Vibench home (VIBENCH_HOME, default `~/.vibench`), expanded. The server builds the
     * paths it gives Agents from it; when it is left out (a dispatcher from before it existed), from
     * `home` + `/.vibench`. Optional, so no new protocol version: see kb/plans/2026-11-13-release-install/vibench-home.md.
     */
    vibenchHome: absolutePathSchema.optional(),
    /**
     * Which start of the device this is: the id the system gives each start (it stays over a sleep and a change of
     * the clock), and when it was, by the device's clock. Compare the ids, never the times. Left out by a
     * dispatcher from before it existed, and when the system does not say.
     */
    boot: z.object({ id: z.string().min(1), at: timestampSchema }).optional(),
    sshPublicKey: z.string().min(1).optional(),
    claudeProxy: z.string().min(1).optional(),
    /** Read before version negotiation. Keep this wire format stable. */
    downloadFailed: z.enum(['direct', 'proxy']).optional(),
    autoUpdate: z.boolean().optional(),
    /** Stable identity of this device, set in the dispatcher's config. */
    id: idSchema,
    name: z.string().min(1),
    version: z.string().min(1),
    os: z.string().min(1),
    arch: z.string().min(1),
  }),
  /** Left out when claude was not found. The dispatcher still connects. */
  claude: z
    .object({
      path: absolutePathSchema,
      version: z.string().optional(),
    })
    .optional(),
  /** v26: the device's store of sessions that run on it. */
  sessionsStore: sessionsStoreSchema,
  /** v26: its sessions the server may have to catch up with. */
  sync: helloSyncSchema,
});

/** The server's answer to hello. Commands flow only after it. */
export const welcomeSchema = z.object({
  kind: z.literal('welcome'),
  protocolVersion: z.number().int().positive(),
  serverTime: timestampSchema,
  /** v26: what the server has of the sessions that run on the device. */
  sync: welcomeSyncSchema,
  /** v26 */
  sessionsConfig: sessionsConfigSchema,
});

// ---- directions ----

/** Everything the dispatcher may send. */
export const dispatcherMessageSchema = z.union([
  helloSchema,
  resultSchema,
  claudeGuardMessageSchema,
  herdrStateMessageSchema,
  herdrTerminalFrameMessageSchema,
  herdrTerminalClosedMessageSchema,
  monitorStateMessageSchema,
  sessionsReplicaMessageSchema,
  sessionsEventMessageSchema,
  sessionsSyncedMessageSchema,
  sessionsClaudeApiRequestMessageSchema,
]);

/** Everything the server may send. */
export const serverMessageSchema = z.union([
  welcomeSchema,
  commandSchema,
  sessionsReplicaAckMessageSchema,
  sessionsEventAckMessageSchema,
  sessionsClaudeApiMessageSchema,
]);

export type Hello = z.infer<typeof helloSchema>;
export type Welcome = z.infer<typeof welcomeSchema>;
export type DispatcherMessage = z.infer<typeof dispatcherMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;

/** Parses one WebSocket text frame. Throws on malformed JSON or a message that breaks the protocol. */
export function parseDispatcherMessage(frame: string): DispatcherMessage {
  return dispatcherMessageSchema.parse(JSON.parse(frame));
}

/** Parses one WebSocket text frame. Throws on malformed JSON or a message that breaks the protocol. */
export function parseServerMessage(frame: string): ServerMessage {
  return serverMessageSchema.parse(JSON.parse(frame));
}

// ---- transport ----

export const DISPATCHER_WS_PATH = '/dispatcher/ws';

/** The server closes a connection whose hello has not arrived by then. */
export const HELLO_TIMEOUT_MS = 10_000;

/** The dispatcher sends a WebSocket ping this often. */
export const PING_INTERVAL_MS = 20_000;

/**
 * The server drops a connection that has been silent for this long. It cuts the connection
 * without a close code (the peer is not responding), so the dispatcher sees 1006.
 */
export const CONNECTION_TIMEOUT_MS = 60_000;

export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

export const CLOSE_CODES = {
  /**
   * A message broke the protocol. The dispatcher reconnects, unless this arrives before
   * welcome: sending the same hello again cannot help, so it exits.
   */
  protocolError: 4400,
  /** The secret in the upgrade request is wrong. The server reads nothing; the dispatcher exits. */
  unauthorized: 4401,
  /** hello did not arrive in time. */
  helloTimeout: 4408,
  /**
   * Another connection with the same dispatcher id took over. On the dispatcher's current
   * connection this means another process uses the same id: it exits. On a connection it has
   * already given up, it is ignored.
   */
  replaced: 4409,
  /** The protocol versions of the two sides do not match. */
  versionMismatch: 4426,
} as const;
