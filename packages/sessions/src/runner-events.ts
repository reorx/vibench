import { absolutePathSchema, idSchema, jsonObjectSchema, seqSchema, timestampSchema } from '@vibench/protocol';
import { z } from 'zod';

// What an Agent's driver reports about one session, as the package takes it in (ingest.ts). These were the
// protocol's `event` messages until B10; now the device's own: the Dispatcher's drivers produce them and the
// package on the same device takes them, so nothing crosses the wire in this shape any more.

// ---- payloads ----

/** The native session is ready for input. First event of every create/resume.
 * The handle need not have a persisted transcript before its first accepted input.
 */
export const sessionStartedPayload = z.object({
  agentSessionId: z.string().min(1),
  cwd: absolutePathSchema,
  model: z.string().optional(),
  /** The effort the Agent says it runs at, whatever was asked for; absent when it did not say. */
  effort: z.string().min(1).optional(),
  /**
   * claude's own record of the session: <config dir>/projects/<cwd, every character that is not a
   * letter or digit replaced by "-">/<agentSessionId>.jsonl, the config dir being CLAUDE_CONFIG_DIR
   * or ~/.claude. Worked out by that rule, the file is not looked at: it may not exist yet. Absent
   * from dispatchers that came before it.
   */
  transcriptPath: absolutePathSchema.optional(),
  /**
   * v23: whether each MCP server is connected, for Claude sessions started with mcpServers; the
   * agent's own list, its own words for the status (connected, failed, pending, ...), relayed as
   * they are. Looked up before the first input, so the Server knows before it sends one. Absent
   * from other sessions and from Codex, which has nothing to ask.
   */
  mcpServers: z.array(z.object({ name: z.string().min(1), status: z.string().min(1) })).optional(),
});

/**
 * Protocol v17. claude went on in a session of its own with another id: its messages carry this
 * session_id from now on (measured after /clear, kb/docs/claude-code-behavior.md M6). Sent before the
 * first message that carries it. Resuming takes this id from now on; transcriptPath is worked out by
 * the same rule as session.started's.
 */
export const sessionAgentSessionChangedPayload = z.object({
  agentSessionId: z.string().min(1),
  transcriptPath: absolutePathSchema.optional(),
});

/** An opaque native JSON object, forwarded without changing its contents. */

export const sessionMessagePayload = z.object({
  message: jsonObjectSchema,
});

/** claude is waiting for the user. It stays blocked until a session.answer call arrives. */
export const sessionRequestPayload = z.object({
  requestId: idSchema,
  /** e.g. AskUserQuestion, ExitPlanMode */
  name: z.string().min(1),
  toolUseId: z.string().min(1).optional(),
  /** The tool input exactly as claude produced it. */
  input: jsonObjectSchema,
});

/** A pending request will never be answered, e.g. the turn was interrupted. */
export const sessionRequestCancelledPayload = z.object({
  requestId: idSchema,
  /** Known values are listed in REQUEST_CANCEL_REASONS, others must be tolerated. */
  reason: z.string(),
});

export const REQUEST_CANCEL_REASONS = [
  'halted',
  /** The turn was ended by session.interrupt. */
  'interrupted',
  /** The session was ended by session.stop. */
  'stopped',
  /** The process ended on its own, crashed or exited. */
  'session_ended',
  /** claude withdrew the request itself, for none of the reasons above. */
  'withdrawn',
  /** The dispatcher is shutting down and ended the session; the server did not ask for it. */
  'shutdown',
] as const;

// A closed set: an event with a reason it does not know is not valid (it is stored as an unrenderable event).
export const sessionEndReasonSchema = z.enum([
  'halted',
  /** The process exited on its own with code 0. */
  'exited',
  /** The process was ended by session.stop. */
  'stopped',
  /** The process could not run or exited with an error. */
  'failed',
  /** The dispatcher is shutting down and ended the process; the server did not ask for it. */
  'shutdown',
  /**
   * The process vanished together with the dispatcher (killed, crashed) before anything could be
   * reported. The restarted dispatcher reports it.
   * Carries no exitCode: nobody saw the process exit.
   */
  'lost',
]);

/** The claude process is gone. No more events follow for this session. */
export const sessionEndedPayload = z.object({
  reason: sessionEndReasonSchema,
  exitCode: z.number().int().nullable().optional(),
  error: z
    .object({
      message: z.string(),
      /** Raw stderr of claude, to show to the user as is. */
      detail: z.string().optional(),
    })
    .optional(),
});

// ---- events ----

function event<Name extends string, Payload extends z.ZodType>(name: Name, payload: Payload) {
  return z.object({
    kind: z.literal('event'),
    name: z.literal(name),
    sessionId: idSchema,
    seq: seqSchema,
    /** When the dispatcher observed the event. */
    ts: timestampSchema,
    payload,
  });
}

export const eventSchema = z.discriminatedUnion('name', [
  event('session.started', sessionStartedPayload),
  event('session.agent_session_changed', sessionAgentSessionChangedPayload),
  event('session.message', sessionMessagePayload),
  event(
    'session.context_start',
    z.object({
      parts: z.array(
        z.object({
          kind: z.enum(['system', 'tools', 'instructions']),
          name: z.string(),
          tokens: z.int().nonnegative(),
          loaded: z.boolean(),
        }),
      ),
    }),
  ),
  event('session.request', sessionRequestPayload),
  event('session.request_cancelled', sessionRequestCancelledPayload),
  event('session.ended', sessionEndedPayload),
]);

/**
 * The part of an event that names it: the session and the place in that session's sequence. An event that
 * breaks its schema but still has these is stored as it arrived (ingestInvalidEvent), the sequence moves on.
 */
export const eventEnvelopeSchema = z.object({
  kind: z.literal('event'),
  sessionId: idSchema,
  seq: seqSchema,
});

export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;
export type SessionEvent = z.infer<typeof eventSchema>;
export type EventName = SessionEvent['name'];
export type EventOf<Name extends EventName> = Extract<SessionEvent, { name: Name }>;
export type EventPayload<Name extends EventName> = EventOf<Name>['payload'];
export type SessionEndReason = z.infer<typeof sessionEndReasonSchema>;
export type RequestCancelReason = (typeof REQUEST_CANCEL_REASONS)[number];
