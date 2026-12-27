import {
  absolutePathSchema,
  agentIdSchema,
  builtinToolsSchema,
  claudeAuthSchema,
  claudeRuntimeSchema,
  claudeToolsSchema,
  idSchema,
  jsonObjectSchema,
  mcpServerSchema,
  resumeHandleSchema,
  seqSchema,
  sessionEnvSchema,
  sessionImageSchema,
  sessionsPermissionsSchema,
  SESSION_IMAGES_MAX,
} from '@vibench/protocol';
import { z } from 'zod';

// The calls a SessionRunner makes to the device's Agent drivers (runner.ts). They were the protocol's
// session.* commands until B10: the Server no longer sends them, the package calls them on the same
// device, and the Dispatcher's local runner checks each call against `localCommandSchema` before it runs.
// The names stay `session.start` and the like: they are the device's own now, and the tests of the Server
// watch them go by in the fake machine.

/** The v23 options of a start. A session that is read only or in plan mode must not carry them. */
const SESSION_START_OPTIONS = [
  'mcpServers',
  'mcpStrict',
  'builtinTools',
  'claudeTools',
  'loadSettings',
  'interactive',
  'systemPrompt',
  'ensureCwd',
] as const;

export const sessionStartPayload = z
  .object({
    /** Assigned by the caller. Every later call and event refers to it. */
    sessionId: idSchema,
    agent: agentIdSchema,
    /** Omit to use the subscription for Claude. */
    claudeAuth: claudeAuthSchema.optional(),
    /** full: every tool; read: read and search files, nothing else; read_with_cli: read plus the command line `cli`. */
    permissions: sessionsPermissionsSchema,
    /** Required with permissions read_with_cli: the one command line the session may run. */
    cli: absolutePathSchema.optional(),
    cwd: absolutePathSchema,
    /** First user message, sent byte for byte. Omit to open without submitting input. */
    prompt: z.string().min(1).optional(),
    systemAppend: z.string().optional(),
    /** The session must start in plan mode. The driver does this with a launch flag; the prompt carries no prefix. */
    planMode: z.boolean(),
    /** Resume this native session instead of starting a new one. */
    resume: resumeHandleSchema.optional(),
    /**
     * seq of the first event of this run, so that a resumed or restarted session continues the sequence the
     * package already has. Defaults to 1. The driver continues from its own count instead when that is higher.
     */
    firstSeq: seqSchema.optional(),
    model: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
    /**
     * Added to the environment of the Agent process, and through it of every command the Agent runs.
     * Only VIBENCH_ names: the caller cannot change PATH, the proxy or anything else the Dispatcher sets.
     */
    env: sessionEnvSchema.optional(),
    /** Claude sessions only. */
    claudeRuntime: claudeRuntimeSchema.optional(),
    claudeTools: claudeToolsSchema.optional(),
    /**
     * Images to hand the Agent natively with prompt, in this order: delivered attachment copies. The driver
     * only translates them into the Agent's own input (a Claude image block, a Codex localImage).
     */
    images: z.array(sessionImageSchema).max(SESSION_IMAGES_MAX).optional(),
    /**
     * This and the six below: each says one thing about how the session runs, apart from permissions. Sessions
     * with permissions full and without planMode only. The driver only translates them into the Agent's options
     * and refuses, before starting anything, what its Agent cannot do.
     */
    mcpServers: z.array(mcpServerSchema).optional(),
    /** Connect only to mcpServers: leave out the servers of the user's and the project's own settings. */
    mcpStrict: z.boolean().optional(),
    builtinTools: builtinToolsSchema.optional(),
    /** false: none of the Agent's settings and the project's instructions (CLAUDE.md, hooks, plugins, skills). */
    loadSettings: z.boolean().optional(),
    /** false: none of the harness's own questions and plan mode. */
    interactive: z.boolean().optional(),
    /** The whole system prompt, instead of the Agent's own. Not with systemAppend. */
    systemPrompt: z.string().min(1).optional(),
    /** Make cwd when it does not exist. The driver only does it under its Vibench home. */
    ensureCwd: z.boolean().optional(),
  })
  .refine(
    (payload) =>
      SESSION_START_OPTIONS.every((name) => payload[name] === undefined) ||
      (payload.permissions === 'full' && !payload.planMode && payload.cli === undefined),
    {
      message: 'the session start options are for sessions with permissions full and without planMode or cli',
      path: ['permissions'],
    },
  )
  .refine((payload) => payload.systemPrompt === undefined || payload.systemAppend === undefined, {
    message: 'systemPrompt replaces the whole system prompt; it does not go with systemAppend',
    path: ['systemPrompt'],
  })
  .superRefine((payload, context) => {
    for (const [index, server] of (payload.mcpServers ?? []).entries())
      if (server.bearerTokenEnv !== undefined && payload.env?.[server.bearerTokenEnv] === undefined)
        context.addIssue({
          code: 'custom',
          message: 'bearerTokenEnv names a variable env does not have',
          path: ['mcpServers', index, 'bearerTokenEnv'],
        });
  })
  .superRefine((payload, context) => {
    const names = new Set<string>();
    for (const [index, server] of (payload.mcpServers ?? []).entries()) {
      if (names.has(server.name))
        context.addIssue({
          code: 'custom',
          message: 'two MCP servers of one name',
          path: ['mcpServers', index, 'name'],
        });
      names.add(server.name);
    }
  })
  .refine((payload) => payload.permissions !== 'read_with_cli' || payload.cli !== undefined, {
    message: 'permissions read_with_cli requires cli',
    path: ['cli'],
  })
  .refine((payload) => !payload.resume || payload.resume.agent === payload.agent, {
    message: 'resume agent must match session agent',
    path: ['resume'],
  })
  .refine((payload) => payload.claudeAuth === undefined || payload.agent === 'claude', {
    message: 'claudeAuth is for claude only',
    path: ['claudeAuth'],
  })
  .refine((payload) => !payload.claudeRuntime || payload.agent === 'claude', {
    message: 'claudeRuntime is for claude sessions only',
    path: ['claudeRuntime'],
  })
  .refine((payload) => !payload.claudeTools || payload.agent === 'claude', {
    message: 'claudeTools is for claude sessions only',
    path: ['claudeTools'],
  })
  .refine((payload) => !payload.images || payload.prompt !== undefined, {
    message: 'images go with a prompt',
    path: ['images'],
  });

export const sessionSendPayload = z.object({
  sessionId: idSchema,
  /** Sent byte for byte as a user message. */
  text: z.string().min(1),
  /**
   * The package's id for this input. Claude takes it as the input's own uuid, so the native messages that
   * show the input was taken (the user echo, command_lifecycle) carry it; Codex has nowhere to put it.
   */
  inputId: z.uuid().optional(),
  /** Images to hand the Agent with this message, as session.start's. */
  images: z.array(sessionImageSchema).max(SESSION_IMAGES_MAX).optional(),
});

export const sessionInterruptPayload = z.object({ sessionId: idSchema });

export const sessionStopPayload = z.object({ sessionId: idSchema });

/**
 * Stops one background task (a background command or subagent) of a running session; the process stays.
 * taskId is the task_id claude reported in its task and background_tasks_changed messages. Claude only: a
 * Codex session answers capability_unavailable.
 */
export const sessionStopTaskPayload = z.object({ sessionId: idSchema, taskId: z.string().min(1) });

export const sessionAnswerPayload = z.object({
  sessionId: idSchema,
  /** The requestId of the session.request event being answered. */
  requestId: idSchema,
  response: jsonObjectSchema,
});

function call<Name extends string, Payload extends z.ZodType>(name: Name, payload: Payload) {
  return z.object({ kind: z.literal('command'), id: idSchema, name: z.literal(name), payload });
}

/** A call of the local runner, as the Dispatcher checks it before it runs: the envelope and one of the payloads above. */
export const localCommandSchema = z.discriminatedUnion('name', [
  call('session.start', sessionStartPayload),
  call('session.send', sessionSendPayload),
  call('session.compact', sessionInterruptPayload),
  call('session.interrupt', sessionInterruptPayload),
  call('session.stop', sessionStopPayload),
  call('session.stop_task', sessionStopTaskPayload),
  call('session.answer', sessionAnswerPayload),
]);

export const LOCAL_COMMAND_NAMES = [
  'session.start',
  'session.send',
  'session.compact',
  'session.interrupt',
  'session.stop',
  'session.stop_task',
  'session.answer',
] as const;

export type LocalCommand = z.infer<typeof localCommandSchema>;
export type LocalCommandName = LocalCommand['name'];
export type LocalCommandOf<Name extends LocalCommandName> = Extract<LocalCommand, { name: Name }>;
export type LocalCommandPayload<Name extends LocalCommandName> = LocalCommandOf<Name>['payload'];
export type SessionStartPayload = z.infer<typeof sessionStartPayload>;
export type SessionSendPayload = z.infer<typeof sessionSendPayload>;
