import { z } from 'zod';
import { errorSchema, idSchema, jsonObjectSchema, timestampSchema } from './common.ts';

/**
 * Protocol v26: the sessions that run on the device (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md).
 * The messages beside the sessions.* commands (commands.ts), and what hello and welcome say of them.
 *
 * The protocol defines the envelopes only. A row of the device's tables travels as drizzle reads it
 * (camelCase keys, JSON columns parsed, booleans) and is not listed column by column here: whoever takes
 * it checks its columns (packages/sessions).
 */

const countSchema = z.number().int().nonnegative();
const rowIdSchema = z.number().int().positive();

/**
 * The words a request the sessions do not take is declined with (@vibench/prompts, which the device's
 * side does not import): the server writes them, the device puts them into the agent's own format.
 */
export const declineWordsSchema = z.object({
  /** Claude: the message of the deny. */
  claude: z.string().min(1),
  /** Codex: by why it is declined. unsupported_request has `{name}` where the request's name goes. */
  codex: z.object({
    unsupported_request: z.string().min(1),
    question_format: z.string().min(1),
    secret_question: z.string().min(1),
    option_format: z.string().min(1),
    duplicate_question_id: z.string().min(1),
  }),
});
export type DeclineWords = z.infer<typeof declineWordsSchema>;

// ---- hello and welcome ----

/** Whether the device's store of sessions can be used; id tells one store from another and is left out when it cannot. */
export const sessionsStoreSchema = z
  .object({
    id: z.string().min(1).optional(),
    state: z.enum(['ready', 'unavailable']),
    reason: z.string().min(1).optional(),
  })
  .refine((store) => store.state !== 'ready' || store.id !== undefined, {
    message: 'a ready store has an id',
    path: ['id'],
  });
export type SessionsStore = z.infer<typeof sessionsStoreSchema>;

/** hello: the sessions of the device's store the server may have to catch up with, each at its change number. */
export const helloSyncSchema = z.array(z.object({ sessionId: idSchema, changeSeq: countSchema }));

/** welcome: what the server has of each of those, and of the sessions it expects on the device. */
export const welcomeSyncSchema = z.array(
  z.object({
    sessionId: idSchema,
    /** false: the server does not know the session. */
    known: z.boolean(),
    /** The change number the server's copy is at. */
    replicaSeq: countSchema,
    /** The newest change number the server has seen, which a batch it got only part of can put above replicaSeq. */
    seenSeq: countSchema,
    /** The device's number of the last event the server stored, 0 when none. */
    eventId: countSchema,
  }),
);

/** welcome: what only the server knows and the device needs to run its sessions. Kept in memory. */
export const sessionsConfigSchema = z.object({
  /** The address the device reaches the server at; left out when there is none. */
  serverUrl: z.url({ protocol: z.regexes.httpProtocol }).optional(),
  /** How long a quiet session keeps its process; 0 or less: always. */
  idleTimeoutMs: z.number(),
  /** How many days after its session ended a step keeps its full input and output; 0: always. */
  stepDetailDays: countSchema,
  autoResume: z.boolean(),
  declineWords: declineWordsSchema,
});
export type SessionsConfig = z.infer<typeof sessionsConfigSchema>;

// ---- Dispatcher -> Server ----

/** A row of as_items: only its id belongs to the protocol, every other column passes as it is. */
const replicaItemSchema = z.looseObject({ id: rowIdSchema });

/** What the device observed beside its rows, sent once: each with the change number it was written at. */
export const sessionsReportSchema = z.object({
  rev: countSchema,
  kind: z.enum(['quota', 'balance']),
  payload: jsonObjectSchema,
});
export type SessionsReport = z.infer<typeof sessionsReportSchema>;

const replicaFrame = {
  kind: z.literal('sessions.replica'),
  sessionId: idSchema,
  /** The change number this batch goes on from: the server's copy has to be at it, unless full. */
  base: countSchema,
  /** The change number the batch brings the copy to. */
  seq: countSchema,
  /** The whole session again, instead of the rows changed since base. */
  full: z.boolean().optional(),
  /** full: the id of the last item of the frame before, 0 for the first. */
  after: countSchema.optional(),
  items: z.array(replicaItemSchema),
};

/** Rows of one session that changed, in one or more frames; the last one carries the session itself. */
export const sessionsReplicaMessageSchema = z
  .discriminatedUnion('last', [
    z.object({ ...replicaFrame, last: z.literal(false) }),
    z.object({
      ...replicaFrame,
      last: z.literal(true),
      /** The row of as_sessions. */
      session: jsonObjectSchema,
      reports: z.array(sessionsReportSchema),
      /** full: the device's number of the last event of the session it has had acknowledged, 0 when none. */
      eventId: countSchema.optional(),
      /** full: the device's store went back in time (a power cut). */
      rolledBack: z.boolean().optional(),
    }),
  ])
  .refine((frame) => !frame.full || frame.after !== undefined, {
    message: 'a frame of a full push says what it goes after',
    path: ['after'],
  })
  .refine((frame) => !frame.full || !frame.last || frame.eventId !== undefined, {
    message: 'the last frame of a full push says the last event id',
    path: ['eventId'],
  });

/** One event of the device's outbox. */
export const sessionsEventMessageSchema = z.object({
  kind: z.literal('sessions.event'),
  sessionId: idSchema,
  /** The device's number of the event, which sessions.event.ack answers. */
  id: rowIdSchema,
  /** Random, made with the event: the server keeps it once by this, as numbers come again after a power cut. */
  uid: z.string().min(1),
  owner: z.string().min(1),
  /** The kind of the event (packages/sessions OutboxKind). */
  event: z.string().min(1),
  payload: jsonObjectSchema,
  at: timestampSchema,
  /** The change number the server's copy has to be at before it takes the event. */
  replicaSeq: countSchema,
});

/** The device has gone over what the welcome said and sent what it had to; commands may come now. */
export const sessionsSyncedMessageSchema = z.object({
  kind: z.literal('sessions.synced'),
  /** Sessions the welcome listed that the device does not have. */
  missing: z.array(idSchema),
});

/** Asked right before a session that uses the Claude API is started. */
export const sessionsClaudeApiRequestMessageSchema = z.object({
  kind: z.literal('sessions.claude_api.request'),
  requestId: idSchema,
  sessionId: idSchema,
});

// ---- Server -> Dispatcher ----

export const sessionsReplicaAckMessageSchema = z.object({
  kind: z.literal('sessions.replica.ack'),
  sessionId: idSchema,
  /** The seq of the batch this answers. */
  seq: countSchema,
  /** The server does not know the session and kept nothing. */
  unknown: z.boolean().optional(),
  /** base did not match the server's copy and the frame was not kept: what the server has. */
  stale: z.object({ replicaSeq: countSchema, seenSeq: countSchema, eventId: countSchema }).optional(),
});

export const sessionsEventAckMessageSchema = z.object({
  kind: z.literal('sessions.event.ack'),
  sessionId: idSchema,
  id: rowIdSchema,
  unknown: z.boolean().optional(),
});

/**
 * The answer to sessions.claude_api.request: the key and its version, or why there is none (not_allowed
 * among the codes). The key is at the top of the frame, and the frame is never logged.
 */
export const sessionsClaudeApiMessageSchema = z.union([
  z.object({
    kind: z.literal('sessions.claude_api'),
    requestId: idSchema,
    claudeAuth: z.object({ mode: z.literal('api_key'), apiKey: z.string().min(1) }),
    version: z.string().min(1),
  }),
  z.object({ kind: z.literal('sessions.claude_api'), requestId: idSchema, error: errorSchema }),
]);

export type SessionsReplicaMessage = z.infer<typeof sessionsReplicaMessageSchema>;
export type SessionsEventMessage = z.infer<typeof sessionsEventMessageSchema>;
export type SessionsSyncedMessage = z.infer<typeof sessionsSyncedMessageSchema>;
export type SessionsClaudeApiRequestMessage = z.infer<typeof sessionsClaudeApiRequestMessageSchema>;
export type SessionsReplicaAckMessage = z.infer<typeof sessionsReplicaAckMessageSchema>;
export type SessionsEventAckMessage = z.infer<typeof sessionsEventAckMessageSchema>;
export type SessionsClaudeApiMessage = z.infer<typeof sessionsClaudeApiMessageSchema>;

/** The four messages about sessions only the dispatcher sends, and the three only the server sends. */
export type SessionsUpMessage =
  | SessionsReplicaMessage
  | SessionsEventMessage
  | SessionsSyncedMessage
  | SessionsClaudeApiRequestMessage;
export type SessionsDownMessage = SessionsReplicaAckMessage | SessionsEventAckMessage | SessionsClaudeApiMessage;
