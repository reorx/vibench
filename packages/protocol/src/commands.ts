import { z } from 'zod';
import { herdrTerminalOpenPayload, herdrTerminalWritePayload, herdrTerminalClosePayload } from './herdr.ts';
import {
  dialogChooseFolderPayload,
  dialogChooseFolderResult,
  dialogClosePayload,
  fsCreateFolderPayload,
  fsCreateFolderResult,
  fsFoldersPayload,
  fsFoldersResult,
  fsPlacesResult,
  fsRecentFoldersResult,
  worktreeRepairPayload,
} from './folders.ts';
import { processEndPayload } from './monitor.ts';
import {
  agentIdSchema,
  resumeHandleSchema,
  absolutePathSchema,
  errorSchema,
  idSchema,
  jsonObjectSchema,
  seqSchema,
  timestampSchema,
} from './common.ts';

const bytes = z.number().int().nonnegative();
const measureError = z.enum(['timeout', 'denied', 'unavailable']);
export const storageMeasureResult = z.object({
  root: absolutePathSchema,
  diskTotalBytes: bytes.nullable(),
  diskFreeBytes: bytes.nullable(),
  entries: z.array(
    z.object({
      path: absolutePathSchema,
      source: z.enum(['worktrees', 'attachments', 'dispatcher']).optional(),
      bytes,
      error: measureError.optional(),
    }),
  ),
  store: z
    .object({
      bytes,
      freeBytes: bytes,
      sessions: z.array(
        z.object({
          id: idSchema,
          agent: agentIdSchema,
          eventBytes: bytes,
          itemBytes: bytes,
          agentBytes: bytes.nullable(),
        }),
      ),
    })
    .nullable(),
  storeError: measureError.optional(),
});

/** Protocol v25. Omit for Claude subscription authentication. */
export const claudeAuthSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('subscription') }),
  z.object({ mode: z.literal('api_key'), apiKey: z.string().min(1) }),
]);
export type ClaudeAuth = z.infer<typeof claudeAuthSchema>;

export const agentInspectPayload = z
  .object({ agent: agentIdSchema, claudeAuth: claudeAuthSchema.optional() })
  .refine((payload) => payload.claudeAuth === undefined || payload.agent === 'claude', {
    message: 'claudeAuth is for claude only',
    path: ['claudeAuth'],
  });
export const agentModelSchema = z.object({
  id: z.string().min(1),
  displayName: z.string(),
  isDefault: z.boolean(),
  efforts: z.array(z.string().min(1)),
  defaultEffort: z.string().min(1).optional(),
});
export const agentInspectionSchema = z.object({
  account: z
    .object({ label: z.string().min(1), plan: z.string().optional() })
    .nullable()
    .optional(),
  agent: agentIdSchema,
  installed: z.boolean(),
  version: z.string().optional(),
  authenticated: z.boolean(),
  models: z.array(agentModelSchema),
  error: errorSchema.optional(),
});
export type AgentInspection = z.infer<typeof agentInspectionSchema>;
export type AgentModel = z.infer<typeof agentModelSchema>;

/** agent.version and agent.update (v47). */
export const agentMaintenancePayload = z.object({ agent: agentIdSchema });
export const agentVersionResult = z.object({
  agent: agentIdSchema,
  /** null: the Agent is not installed. */
  current: z.string().min(1).nullable(),
  /** The newest version its installer publishes, read without installing it. null: not known, error says why. */
  latest: z.string().min(1).nullable(),
  error: errorSchema.optional(),
});
export type AgentVersionReport = z.infer<typeof agentVersionResult>;
export const agentUpdateResult = z.object({
  agent: agentIdSchema,
  /** null: the command line there was did not say its version. */
  before: z.string().min(1).nullable(),
  /** The same as before when it was the latest already. */
  after: z.string().min(1).nullable(),
  /** The end of what the update command printed, 4 KB of UTF-8 at most. */
  output: z.string().max(4096),
});
export type AgentUpdateReport = z.infer<typeof agentUpdateResult>;

export const permissionId = z.enum([
  'full_disk_access',
  'accessibility',
  'screen_recording',
  'automation_system_events',
  'automation_finder',
  'local_network',
  'developer_tools',
]);
export type PermissionId = z.infer<typeof permissionId>;
export const permissionStatus = z.enum(['granted', 'denied', 'not_determined', 'unknown']);
export const permissionCheckResult = z.strictObject({
  holder: z.strictObject({ name: z.string(), path: z.string(), bundleId: z.string().nullable() }),
  screenLocked: z.boolean(),
  items: z
    .array(z.strictObject({ id: permissionId, status: permissionStatus }))
    .length(permissionId.options.length)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
});
export type PermissionCheck = z.infer<typeof permissionCheckResult>;
export const permissionRequestPayload = z.strictObject({
  id: permissionId,
  mode: z.enum(['ask', 'settings']).optional(),
});
export const permissionRequestResult = z.strictObject({
  outcome: z.enum(['already_granted', 'prompted', 'settings_opened', 'screen_locked', 'unavailable']),
});
export type PermissionRequest = z.infer<typeof permissionRequestPayload>;
export type PermissionResult = z.infer<typeof permissionRequestResult>;
export const permissionProbeInput = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('check') }),
  permissionRequestPayload.extend({ op: z.literal('request') }),
]);
export type PermissionProbeInput = z.infer<typeof permissionProbeInput>;

export const deviceCheckPayload = z.object({
  masters: z.array(z.object({ deviceId: idSchema, repos: z.array(absolutePathSchema) })),
});
export const deviceCheckResult = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      status: z.enum(['pass', 'missing', 'fail', 'na']),
      detail: z.string().optional(),
    }),
  ),
});
export type DeviceCheckItem = z.infer<typeof deviceCheckResult>['items'][number];

export const accessConfigurePayload = z.object({
  masters: z.array(
    z.object({
      deviceId: idSchema,
      sshTarget: z.string().min(1),
      hostKeys: z.array(z.string().min(1)).min(1),
    }),
  ),
});
export const accessAuthorizePayload = z.object({
  deviceId: idSchema,
  publicKey: z.string().min(1),
  roots: z.array(absolutePathSchema),
});
export const accessRevokePayload = z.object({ deviceId: idSchema });
export const accessSyncPayload = z.object({ roots: z.array(absolutePathSchema) });
export const accessAuthorizeResult = z.object({ hostKeys: z.array(z.string().min(1)).min(1) });

// ---- payloads (Server -> Dispatcher) ----

export const repoCommitsPayload = z.object({
  path: absolutePathSchema,
  since: timestampSchema,
  until: timestampSchema,
  max: z.number().int().positive(),
});
export const repoCommitsResult = z.object({
  commits: z.array(
    z.object({
      commit: z.string(),
      authoredAt: timestampSchema,
      title: z.string(),
      code: z.boolean(),
      own: z.boolean(),
    }),
  ),
  more: z.number().int().nonnegative(),
});

export const repoChangesPayload = z.object({
  path: absolutePathSchema,
  since: timestampSchema,
  until: timestampSchema,
  maxCommits: z.number().int().positive(),
  maxFiles: z.number().int().positive(),
});
const changedFile = z.object({ status: z.string(), path: z.string() });
export const repoChangesResult = z.object({
  commits: z.array(
    z.object({
      commit: z.string(),
      committedAt: timestampSchema,
      subject: z.string(),
      files: z.array(changedFile),
      moreFiles: z.number().int().nonnegative(),
    }),
  ),
  moreCommits: z.number().int().nonnegative(),
  uncommitted: z.array(changedFile),
  moreUncommitted: z.number().int().nonnegative(),
});

export const repoStatusPayload = z.object({ path: absolutePathSchema, branch: z.string().min(1).optional() });
export const repoStatusResult = z.object({
  currentBranch: z.string().nullable(),
  head: z.string().nullable(),
  dirty: z.number().int().nonnegative(),
  branchHead: z.object({ commit: z.string().min(1), committedAt: timestampSchema }).nullable(),
});

export const repoValidatePayload = z.object({
  path: absolutePathSchema,
});

/** Protocol v9. */
const sessionEnvNameSchema = z.string().regex(/^VIBENCH_[A-Z_]+$/);
export const sessionEnvSchema = z.record(sessionEnvNameSchema, z.string());

/** Protocol v23: lower-case letters, digits and underscores. It becomes a key of the Agent's MCP config. */
export const MCP_SERVER_NAME_PATTERN = /^[a-z0-9_]+$/;

/**
 * Protocol v23. An MCP server of the server's own the Agent connects to over HTTP. The dispatcher
 * only takes a loopback host or the host it reaches the server at, and lets the Agent reach it past
 * the Claude proxy.
 */
export const mcpServerSchema = z.object({
  /** The Agent names the tools mcp__<name>__<tool>. */
  name: z.string().regex(MCP_SERVER_NAME_PATTERN),
  url: z.url({ protocol: z.regexes.httpProtocol }),
  /**
   * The variable of env whose value the Agent sends as `Authorization: Bearer`. Only the name: the
   * Agent reads the value from its environment, so it never appears in a process's arguments.
   */
  bearerTokenEnv: sessionEnvNameSchema.optional(),
  required: z.boolean().optional(),
});
export type McpServer = z.infer<typeof mcpServerSchema>;

/**
 * Protocol v23. all: as the role gives; read_bash: Read, Grep, Glob and Bash; none: only MCP tools.
 * v24: read_bash_write: read_bash and Write.
 */
export const builtinToolsSchema = z.enum(['all', 'read_bash', 'read_bash_write', 'none']);
export type BuiltinTools = z.infer<typeof builtinToolsSchema>;

/** Protocol v11: a skill as Claude Code names it, optionally behind a plugin prefix (`plugin:skill`). */
export const CLAUDE_SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(:[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
export const CLAUDE_SKILL_NAME_MAX_LENGTH = 128;
export const CLAUDE_MANUAL_ONLY_SKILLS_MAX = 100;

export const claudeArtifactModeSchema = z.enum([
  'off',
  /** The Artifact skills without the Artifact tools, and without artifact-capabilities, which needs the tools. */
  'design_skills',
  'on',
]);

/**
 * Protocol v11. How a Claude session runs. The server resolves it once, when the session is created,
 * and sends the same snapshot on every resume. The dispatcher only translates it into Claude Code
 * settings, environment and disallowed tools; it cannot carry arbitrary settings.
 */
export const claudeRuntimeSchema = z.object({
  artifact: claudeArtifactModeSchema,
  /** Skills synced from claude.ai (`anthropic-skills:*`). */
  claudeAiSkills: z.boolean(),
  /** Plugins synced from claude.ai. */
  claudeAiPlugins: z.boolean(),
  /** Claude Code's own git rules, attribution reminder and git status snapshot. */
  gitInstructions: z.boolean(),
  /** Hidden from the model, still runnable as `/name`. */
  manualOnlySkills: z
    .array(z.string().max(CLAUDE_SKILL_NAME_MAX_LENGTH).regex(CLAUDE_SKILL_NAME_PATTERN))
    .max(CLAUDE_MANUAL_ONLY_SKILLS_MAX),
});
export type ClaudeArtifactMode = z.infer<typeof claudeArtifactModeSchema>;
export type ClaudeRuntime = z.infer<typeof claudeRuntimeSchema>;

/** Protocol v12: the image types both Claude and Codex take as input. */
export const ATTACHMENT_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const SESSION_IMAGES_MAX = 20;
export const sessionImageSchema = z.object({ path: absolutePathSchema, mime: z.enum(ATTACHMENT_IMAGE_MIMES) });
export type SessionImage = z.infer<typeof sessionImageSchema>;

export const fsReadPayload = z.object({
  path: absolutePathSchema,
  /** Content beyond this size is cut off. Defaults to DEFAULT_FS_READ_MAX_BYTES. */
  maxBytes: z.number().int().positive().optional(),
});

export const DEFAULT_FS_READ_MAX_BYTES = 1024 * 1024;

/** Protocol v10: bounded binary chunks, before base64 encoding. */
export const FS_READ_BYTES_MAX = 4 * 1024 * 1024;

/** What fs.create and fs.replace write at most, in UTF-8 bytes. */
export const FS_CREATE_MAX_BYTES = 64 * 1024;

/** UTF-8 text, written as it is. */
const fileContent = z
  .string()
  .max(FS_CREATE_MAX_BYTES)
  .refine((content) => new TextEncoder().encode(content).length <= FS_CREATE_MAX_BYTES, {
    message: `content is over ${FS_CREATE_MAX_BYTES} bytes`,
  });

/** Makes a new file, and the directories above it. Never changes one that is there (file_exists). */
export const fsCreatePayload = z.object({ path: absolutePathSchema, content: fileContent });

/**
 * Protocol v58: gives a file that is there (path_not_found) new content, all of it or, when anything fails, none.
 * The file a symbolic link leads to is the one replaced; its permissions stay.
 */
export const fsReplacePayload = z.object({
  path: absolutePathSchema,
  /** Of the bytes the new content was made from. The file has others by now: file_changed. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  content: fileContent,
});

export const fsStatPayload = z.object({
  path: absolutePathSchema,
  hash: z.boolean().optional(),
});

export const fsReadBytesPayload = z.object({
  path: absolutePathSchema,
  offset: z.number().int().nonnegative(),
  length: z.number().int().positive().max(FS_READ_BYTES_MAX),
});

export const fsStatResult = z.object({
  path: absolutePathSchema,
  size: z.number().int().nonnegative(),
  modifiedAt: timestampSchema,
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

export const fsReadBytesResult = z.object({
  path: absolutePathSchema,
  offset: z.number().int().nonnegative(),
  size: z.number().int().nonnegative(),
  modifiedAt: timestampSchema,
  base64: z.base64(),
  eof: z.boolean(),
});

/**
 * attachment.stat and attachment.write: protocol v12. The server delivers a copy of a file to
 * <attachment_root>/<scope>/<itemId>/<name> on the device; the copy is not business data, the server
 * keeps the original. scope (called issueId before v26) is whatever the server groups its copies by;
 * the device only uses it as the name of a directory.
 */
export const ATTACHMENT_CHUNK_MAX = FS_READ_BYTES_MAX;

/** One segment of a path: never `.`, `..`, empty, with a `/` or a NUL, or longer than a file name can be. */
export const pathSegmentSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => value !== '.' && value !== '..' && !/[/\u0000]/.test(value), 'not a single path segment');

const attachmentRef = {
  scope: pathSegmentSchema,
  itemId: pathSegmentSchema,
  name: pathSegmentSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative(),
};

export const attachmentStatPayload = z.object(attachmentRef);

export const attachmentWritePayload = z
  .object({
    ...attachmentRef,
    /** Where this chunk goes. 0 starts over: whatever an earlier attempt left is dropped. */
    offset: z.number().int().nonnegative(),
    /** At most ATTACHMENT_CHUNK_MAX bytes before encoding. The chunk that reaches size is the last. */
    base64: z.base64(),
  })
  .refine((payload) => base64Length(payload.base64) <= ATTACHMENT_CHUNK_MAX, {
    message: 'chunk is over ATTACHMENT_CHUNK_MAX',
    path: ['base64'],
  })
  .refine((payload) => payload.offset + base64Length(payload.base64) <= payload.size, {
    message: 'chunk runs past size',
    path: ['offset'],
  });

/** Decoded length of a valid base64 string. */
function base64Length(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

export const attachmentStatResult = z.object({
  path: absolutePathSchema,
  /** The file is at path, with the same size and sha256. */
  present: z.boolean(),
});

export const attachmentWriteResult = z.object({
  path: absolutePathSchema,
  /** The last chunk was written and the whole file checked; it is at path now. */
  complete: z.boolean(),
});

/** worktree.create, worktree.status and worktree.remove: protocol v8. */
export const worktreeCreatePayload = z.object({
  repoPath: absolutePathSchema,
  /** The task branch, e.g. vibench/12 or vibench/12-2. */
  branch: z.string().min(1),
  /** new: the branch must not exist yet. restore: use the branch when it exists, otherwise make it again from base. */
  mode: z.enum(['new', 'restore']),
  /** Local branch to start from, which is also the branch to merge into. Defaults to the branch checked out in repoPath. */
  base: z.string().min(1).optional(),
  /** Defaults to <worktree_root>/<directory name of the repository>/<last segment of branch>. */
  path: absolutePathSchema.optional(),
});

const worktreeRefsPayload = {
  repoPath: absolutePathSchema,
  /** The worktree directory. */
  path: absolutePathSchema,
  branch: z.string().min(1),
  /** The branch the work merges into. */
  target: z.string().min(1),
};

export const worktreeStatusPayload = z.object({ ...worktreeRefsPayload, checkOccupancy: z.boolean().optional() });

/**
 * worktree.fast_forward (v19): move the branch, checked out in a clean worktree, to target with
 * `git merge --ff-only`. Refused with not_fast_forward when the branch has commits target does not have.
 */
export const worktreeFastForwardPayload = z.object(worktreeRefsPayload);

export const worktreeRemovePayload = z.object({
  ...worktreeRefsPayload,
  /** Recheck the branch and merge before removing even the directory. */
  requireMerged: z.boolean().optional(),
  /** Refuse if a process is working in the directory or occupancy cannot be established. */
  unlessOccupied: z.boolean().optional(),
  /** Remove the directory even with uncommitted changes, which are lost. */
  force: z.boolean().optional(),
  /** Delete the branch as well when its head is an ancestor of target. */
  deleteMergedBranch: z.boolean(),
  /** Copy <path>/tmp here before removing the directory, keeping files that are already there. */
  preserveTmpTo: absolutePathSchema.optional(),
});

/**
 * sessions.*: protocol v26. The four commands of a session that runs on the device (packages/sessions),
 * each with a key that makes sending it again do nothing: the session's id, the input's id, or a commandId.
 */
const sessionsAutoWordsSchema = z.object({ text: z.string(), origin: z.string() });

const sessionsAutoInputSchema = z.object({
  resume: sessionsAutoWordsSchema.extend({ textWithLost: z.string() }),
  continue: sessionsAutoWordsSchema,
});

/**
 * v29: what the device decides for a session by what only the server knows (packages/sessions SessionPolicy).
 * Each item can be left out: an open takes the defaults (afterHalt 'resume', tasks null), a configure keeps
 * what it does not name. autoInput stays in the options of an open (options.autoInput); here it is only
 * for configure.
 */
export const sessionsPolicySchema = z.object({
  autoInput: sessionsAutoInputSchema.nullable().optional(),
  /** Claude's pause is over: a session stopped at work comes back ('resume') or waits for the user ('wait'). */
  afterHalt: z.enum(['resume', 'wait']).optional(),
  /**
   * The package writes the timeline's own lines about the session's state: the interrupt's mark, the pause of a
   * released or gone process, the end nobody reported, the compactions. Absent (false): only the Agent's lines, as
   * the Coordinator's sessions have them (issue-on-sessions.md 问题 2「时间线上原来由 Server 写的条目」).
   */
  statusItems: z.boolean().optional(),
  /** Background tasks left after a turn: stop them after timeoutMs, first saying message. null: leave them. */
  tasks: z.object({ timeoutMs: z.number().int().positive(), message: sessionsAutoWordsSchema }).nullable().optional(),
});
export type SessionsPolicy = z.infer<typeof sessionsPolicySchema>;

/** The tools a session may use: everything, read-only ones, or those with one command line besides. */
export const sessionsPermissionsSchema = z.enum(['full', 'read', 'read_with_cli']);

/** v55. Built-in tool names only, never MCP names or permission rules. */
export const claudeToolsSchema = z.object({
  search: z.boolean().optional(),
  without: z
    .array(z.string().regex(/^[A-Z][A-Za-z]*$/))
    .max(20)
    .optional(),
});
export type ClaudeTools = z.infer<typeof claudeToolsSchema>;

/** Launch options a session that is read only or in plan mode must not carry. */
const SESSIONS_LAUNCH_V23_OPTIONS = [
  'claudeTools',
  'mcpServers',
  'mcpStrict',
  'builtinTools',
  'loadSettings',
  'interactive',
  'systemPrompt',
  'ensureCwd',
] as const;

const sessionsLaunchSchema = z
  .object({
    systemPrompt: z.string().min(1).optional(),
    systemAppend: z.string().optional(),
    /** path is on the server: put together with serverUrl of the welcome at every start. */
    mcpServers: z
      .array(
        z.object({
          name: z.string().regex(MCP_SERVER_NAME_PATTERN),
          path: z.string().startsWith('/'),
          required: z.boolean().optional(),
        }),
      )
      .optional(),
    mcpStrict: z.boolean().optional(),
    builtinTools: builtinToolsSchema.optional(),
    loadSettings: z.boolean().optional(),
    interactive: z.boolean().optional(),
    ensureCwd: z.boolean().optional(),
    claudeRuntime: claudeRuntimeSchema.optional(),
    claudeTools: claudeToolsSchema.optional(),
    /** v29: start in plan mode, and again on every resume. */
    planMode: z.boolean().optional(),
    /** v29: 'decline' (absent): every request of the Agent is declined; 'ask': questions and plans wait for the user. */
    requests: z.enum(['decline', 'ask']).optional(),
    /** v29: absent is 'full'. read_with_cli needs cli. */
    permissions: sessionsPermissionsSchema.optional(),
    /** v29: the one command line a read_with_cli session may run. */
    cli: absolutePathSchema.optional(),
    /** v29: the session's process gets VIBENCH_URL, VIBENCH_SESSION and VIBENCH_SESSION_AUTH (cliCredential). */
    cliEnv: z.boolean().optional(),
    /** v29: a failed start or recovery only ends the session; it is never marked unusable. */
    retryStart: z.boolean().optional(),
  })
  .refine(
    (launch) =>
      SESSIONS_LAUNCH_V23_OPTIONS.every((name) => launch[name] === undefined) ||
      ((launch.permissions ?? 'full') === 'full' && !launch.planMode),
    {
      message: 'the session start options are for sessions that run with every tool and not in plan mode',
      path: ['permissions'],
    },
  )
  .refine((launch) => launch.permissions !== 'read_with_cli' || launch.cli !== undefined, {
    message: 'a session with permissions read_with_cli requires cli',
    path: ['cli'],
  })
  .refine((launch) => launch.requests !== 'ask' || launch.interactive !== false, {
    message: 'requests ask cannot go with interactive false: the questions and plans are switched off',
    path: ['requests'],
  });

/** packages/sessions OpenOptions on the wire. A field added there has to be added here, or it is dropped. */
export const sessionsOpenOptionsSchema = z
  .object({
    owner: z.string().min(1),
    deviceId: idSchema,
    cwd: absolutePathSchema,
    agent: agentIdSchema,
    provider: z.enum(['subscription', 'api']).nullable().optional(),
    claudeCredentialUserId: z.string().min(1).nullable().optional(),
    model: z.string().min(1).nullable().optional(),
    effort: z.string().min(1).nullable().optional(),
    launch: sessionsLaunchSchema.optional(),
    observeGit: z.boolean().optional(),
    autoInput: sessionsAutoInputSchema.nullable().optional(),
    /** v29. */
    policy: sessionsPolicySchema.omit({ autoInput: true }).optional(),
  })
  .refine((options) => !options.launch?.claudeTools || options.agent === 'claude', {
    message: 'claudeTools is for claude sessions only',
    path: ['launch', 'claudeTools'],
  });

/** A wait the server reported while the device was away, for the device to carry on and end. */
export const sessionsWaitSchema = z.object({
  since: timestampSchema,
  /** The server numbers its own waits below zero, so they never meet the device's. */
  waitSeq: z.number().int().negative(),
});

export const sessionsOpenPayload = z.object({
  sessionId: idSchema,
  options: sessionsOpenOptionsSchema,
  /** The session's MCP credential, worked out by the server: its key never leaves it. */
  credential: z.string().min(1),
  /** v29: the credential of the Agent's command line (`vibench`), beside credential and kept in the same way. */
  cliCredential: z.string().min(1).optional(),
  /** Stopped as soon as it is opened: no process starts. */
  stop: z.boolean().optional(),
  wait: sessionsWaitSchema.optional(),
});
export const sessionsSendPayload = z.object({
  sessionId: idSchema,
  inputId: z.uuid(),
  /** Sent byte for byte as a user message. */
  text: z.string().min(1),
  origin: z.string().optional(),
  wait: sessionsWaitSchema.optional(),
  /** v29: images for the message. Since v32 Claude takes them on any input. Codex keeps the first/fresh rule. */
  images: z.array(sessionImageSchema).max(SESSION_IMAGES_MAX).optional(),
  /** v29: an ended session starts over: the Agent's session of its last run is dropped, then this input goes in. */
  fresh: z.boolean().optional(),
  /** v29: with an origin, the user changed the text the server wrote (a merge or rebase dialog) before it was sent. */
  edited: z.boolean().optional(),
});
export const sessionsInterruptPayload = z.object({ sessionId: idSchema, commandId: z.uuid() });
export const sessionsStopPayload = z.object({ sessionId: idSchema, commandId: z.uuid() });

// v29: the commands an Issue's session needs beyond the four above. Each has its key (the input's id, a
// commandId, or the request's) and is answered like sessions.send, with an empty payload or an error.

/**
 * Answers a request that waits for the user. Key: inputId. native is the reply in the Agent's own terms,
 * null for a request without one; message is what is sent instead when the process no longer has the
 * request, null for one only its process decides (a permission); submission is what the user handed in,
 * kept as it is on the request's item.
 */
export const sessionsAnswerPayload = z.object({
  sessionId: idSchema,
  requestId: idSchema,
  inputId: z.uuid(),
  native: jsonObjectSchema.nullable(),
  message: z.object({ text: z.string().min(1), origin: z.string(), interrupt: z.boolean() }).nullable(),
  submission: jsonObjectSchema,
  wait: sessionsWaitSchema.optional(),
});
export const sessionsCancelRequestPayload = sessionsAnswerPayload.pick({
  sessionId: true,
  requestId: true,
  inputId: true,
  native: true,
});
export const sessionsCompactPayload = z.object({ sessionId: idSchema, commandId: z.uuid() });
export const sessionsReleasePayload = z.object({ sessionId: idSchema, commandId: z.uuid() });
export const sessionsConfigurePayload = z.object({
  sessionId: idSchema,
  commandId: z.uuid(),
  policy: sessionsPolicySchema.optional(),
  /**
   * The current wait for the usage limit: 'manual' becomes one that does not go on by itself, 'end' is over (the issue
   * went to To Merge, B8b 决定 26).
   */
  quota: z.enum(['manual', 'end']).optional(),
  /** The requests still waiting are withdrawn as when its user stopped the session (the issue went to To Merge). */
  requests: z.literal('withdraw').optional(),
});
/** Puts a request that the Agent did not make (the plan a Reporter handed in) on the timeline. Key: request:<requestId>. */
export const sessionsAddRequestPayload = z.object({
  sessionId: idSchema,
  requestId: idSchema,
  /** A RequestBody of @vibench/http, checked by the sessions package. */
  request: jsonObjectSchema,
});
/** Drops the session from the device: its process stops, its credential goes, its rows follow after 30 days. */
export const sessionsForgetPayload = z.object({ sessionId: idSchema, commandId: z.uuid() });
/** packages/sessions InterruptResult. */
export const sessionsInterruptResult = z.object({ result: z.enum(['turn', 'background_only', 'idle', 'not_running']) });

// ---- results (Dispatcher -> Server) ----

export const emptyResult = z.object({});

export const repoValidateResult = z.object({
  /** Requested directory and containing repository root, symlinks resolved. */
  dir: absolutePathSchema,
  gitRoot: absolutePathSchema.nullable(),
  /** null outside a repository or when HEAD is detached. */
  currentBranch: z.string().nullable(),
});

export const fsReadResult = z.object({
  path: absolutePathSchema,
  /** UTF-8 text. */
  content: z.string(),
  /** Size of the whole file in bytes. */
  size: z.number().int().nonnegative(),
  truncated: z.boolean(),
  modifiedAt: timestampSchema,
});

export const worktreeCreateResult = z.object({
  path: absolutePathSchema,
  branch: z.string().min(1),
  /** base, or the branch repoPath was on. */
  target: z.string().min(1),
  /** HEAD of the worktree right after it was made. */
  baseCommit: z.string().min(1),
  /** false when restore found the branch and checked it out. */
  createdBranch: z.boolean(),
});

const countSchema = z.number().int().nonnegative();

/** What git says about a worktree at one moment. The server adds when it looked. */
export const worktreeObservationSchema = z.object({
  /** The directory is there and is the root of a worktree. */
  exists: z.boolean(),
  branchExists: z.boolean(),
  /** Last commit of the branch. This and every field below except dirty are null when the branch or target is gone. */
  head: z.object({ commit: z.string().min(1), subject: z.string(), committedAt: timestampSchema }).nullable(),
  /** Commits on the branch that target does not have. */
  ahead: countSchema.nullable(),
  /** Commits on target that the branch does not have. */
  behind: countSchema.nullable(),
  /** `git merge-base` of target and the branch (v19). null when either is gone or they share no history. */
  mergeBase: z.string().min(1).nullable(),
  /** Entries of git status in the worktree, ignored files excluded. null when the directory is gone. */
  dirty: countSchema.nullable(),
  /** Merging the branch into target would conflict. */
  wouldConflict: z.boolean().nullable(),
  /** The head of the branch is an ancestor of target. */
  integrated: z.boolean().nullable(),
  /** Only for checkOccupancy. null means checked and free. */
  occupied: z.string().nullable().optional(),
});
export type WorktreeObservation = z.infer<typeof worktreeObservationSchema>;

export const worktreeFastForwardResult = z.object({
  /** Head of the branch before; equal to head when it was up to date already. */
  before: z.string().min(1),
  head: z.string().min(1),
  /** Commits the branch moved by, 0 when it was up to date. */
  commits: countSchema,
});

export const worktreeRemoveResult = z.object({
  /** The branch no longer exists. */
  branchDeleted: z.boolean(),
  /** Where tmp/ was copied to; null when nothing was copied. */
  preserved: absolutePathSchema.nullable(),
});

// ---- messages ----

function command<Name extends string, Payload extends z.ZodType>(name: Name, payload: Payload) {
  return z.object({ kind: z.literal('command'), id: idSchema, name: z.literal(name), payload });
}

/** Time spent executing the command on the device, excluding the wait before dispatch. */
const tookMs = z.number().nonnegative().optional();

function success<Name extends string, Payload extends z.ZodType>(name: Name, payload: Payload) {
  return z.object({
    kind: z.literal('result'),
    id: idSchema,
    name: z.literal(name),
    ok: z.literal(true),
    payload,
    tookMs,
  });
}

export const commandSchema = z.discriminatedUnion('name', [
  command('herdr.terminal.open', herdrTerminalOpenPayload),
  command('herdr.terminal.write', herdrTerminalWritePayload),
  command('herdr.terminal.close', herdrTerminalClosePayload),
  command('access.configure', accessConfigurePayload),
  command('access.authorize', accessAuthorizePayload),
  command('access.revoke', accessRevokePayload),
  command('access.sync', accessSyncPayload),
  command('permission.check', z.strictObject({})),
  command('permission.request', permissionRequestPayload),
  command('device.check', deviceCheckPayload),
  command('agent.inspect', agentInspectPayload),
  command('agent.version', agentMaintenancePayload),
  command('agent.update', agentMaintenancePayload),
  command('repo.changes', repoChangesPayload),
  command('repo.commits', repoCommitsPayload),
  command('repo.status', repoStatusPayload),
  command('repo.validate', repoValidatePayload),
  command('sessions.open', sessionsOpenPayload),
  command('sessions.send', sessionsSendPayload),
  command('sessions.interrupt', sessionsInterruptPayload),
  command('sessions.stop', sessionsStopPayload),
  command('sessions.answer', sessionsAnswerPayload),
  command('sessions.cancel_request', sessionsCancelRequestPayload),
  command('sessions.compact', sessionsCompactPayload),
  command('sessions.release', sessionsReleasePayload),
  command('sessions.configure', sessionsConfigurePayload),
  command('sessions.add_request', sessionsAddRequestPayload),
  command('sessions.forget', sessionsForgetPayload),
  command('fs.read', fsReadPayload),
  command('fs.create', fsCreatePayload),
  command('fs.replace', fsReplacePayload),
  command('fs.stat', fsStatPayload),
  command('fs.readBytes', fsReadBytesPayload),
  command('fs.places', z.object({}).strict()),
  command('fs.folders', fsFoldersPayload),
  command('fs.recentFolders', z.object({}).strict()),
  command('fs.createFolder', fsCreateFolderPayload),
  command('dialog.chooseFolder', dialogChooseFolderPayload),
  command('dialog.close', dialogClosePayload),
  command('attachment.stat', attachmentStatPayload),
  command('attachment.write', attachmentWritePayload),
  command('worktree.create', worktreeCreatePayload),
  command('worktree.status', worktreeStatusPayload),
  command('worktree.remove', worktreeRemovePayload),
  command('worktree.fast_forward', worktreeFastForwardPayload),
  command('worktree.repair', worktreeRepairPayload),
  command(
    'sessions.inspect',
    z
      .object({
        sessionId: idSchema,
        from: z.int().nonnegative(),
        to: z.int().nonnegative(),
        index: z.int().nonnegative().optional(),
        offset: z.int().nonnegative().optional(),
        toolId: z.string().max(512).optional(),
        query: z.string().min(1).max(256).optional(),
      })
      .strict(),
  ),
  command('sessions.context', z.strictObject({ sessionId: idSchema })),
  command('storage.measure', z.object({}).strict()),
  command('process.end', processEndPayload),
  command('perf.record', z.strictObject({ seconds: z.int().min(5).max(120) })),
  command('perf.memory', z.strictObject({})),
]);

export const COMMAND_NAMES = [
  'herdr.terminal.open',
  'herdr.terminal.write',
  'herdr.terminal.close',
  'access.configure',
  'access.authorize',
  'access.revoke',
  'access.sync',
  'permission.check',
  'permission.request',
  'device.check',
  'agent.inspect',
  'agent.version',
  'agent.update',
  'repo.changes',
  'repo.commits',
  'repo.status',
  'repo.validate',
  'sessions.open',
  'sessions.send',
  'sessions.interrupt',
  'sessions.stop',
  'sessions.answer',
  'sessions.cancel_request',
  'sessions.compact',
  'sessions.release',
  'sessions.configure',
  'sessions.add_request',
  'sessions.forget',
  'fs.read',
  'fs.create',
  'fs.replace',
  'fs.stat',
  'fs.readBytes',
  'fs.places',
  'fs.folders',
  'fs.recentFolders',
  'fs.createFolder',
  'dialog.chooseFolder',
  'dialog.close',
  'attachment.stat',
  'attachment.write',
  'worktree.create',
  'worktree.status',
  'worktree.remove',
  'worktree.fast_forward',
  'worktree.repair',
  'sessions.inspect',
  'sessions.context',
  'storage.measure',
  'process.end',
  'perf.record',
  'perf.memory',
] as const;

export const successResultSchema = z.discriminatedUnion('name', [
  success('herdr.terminal.open', emptyResult),
  success('herdr.terminal.write', emptyResult),
  success('herdr.terminal.close', emptyResult),
  success('access.configure', emptyResult),
  success('access.authorize', accessAuthorizeResult),
  success('access.revoke', emptyResult),
  success('access.sync', emptyResult),
  success('permission.check', permissionCheckResult),
  success('permission.request', permissionRequestResult),
  success('device.check', deviceCheckResult),
  success('agent.inspect', agentInspectionSchema),
  success('agent.version', agentVersionResult),
  success('agent.update', agentUpdateResult),
  success('repo.changes', repoChangesResult),
  success('repo.commits', repoCommitsResult),
  success('repo.status', repoStatusResult),
  success('repo.validate', repoValidateResult),
  success('sessions.open', emptyResult),
  success('sessions.send', emptyResult),
  success('sessions.interrupt', sessionsInterruptResult),
  success('sessions.stop', emptyResult),
  success('sessions.answer', emptyResult),
  success('sessions.cancel_request', emptyResult),
  success('sessions.compact', emptyResult),
  success('sessions.release', emptyResult),
  success('sessions.configure', emptyResult),
  success('sessions.add_request', emptyResult),
  success('sessions.forget', emptyResult),
  success('fs.read', fsReadResult),
  success('fs.create', emptyResult),
  success('fs.replace', emptyResult),
  success('fs.stat', fsStatResult),
  success('fs.readBytes', fsReadBytesResult),
  success('fs.places', fsPlacesResult),
  success('fs.folders', fsFoldersResult),
  success('fs.recentFolders', fsRecentFoldersResult),
  success('fs.createFolder', fsCreateFolderResult),
  success('dialog.chooseFolder', dialogChooseFolderResult),
  success('dialog.close', emptyResult),
  success('attachment.stat', attachmentStatResult),
  success('attachment.write', attachmentWriteResult),
  success('worktree.create', worktreeCreateResult),
  success('worktree.status', worktreeObservationSchema),
  success('worktree.remove', worktreeRemoveResult),
  success('worktree.fast_forward', worktreeFastForwardResult),
  success('worktree.repair', emptyResult),
  success(
    'sessions.inspect',
    z
      .object({
        state: z.enum(['available', 'missing', 'expired', 'empty']),
        rows: z
          .array(
            z
              .object({
                seq: z.int(),
                index: z.int(),
                at: z.string(),
                kind: z.enum(['call', 'result', 'text', 'event', 'compact', 'clear', 'input']),
                text: z.string(),
                length: z.int(),
                toolId: z.string().optional(),
                tool: z.string().optional(),
                failed: z.boolean().optional(),
                omitted: z.boolean().optional(),
                hits: z.array(z.int()).optional(),
              })
              .strict(),
          )
          .max(100),
        next: z.object({ seq: z.int(), index: z.int() }).optional(),
      })
      .strict(),
  ),
  success(
    'sessions.context',
    z.union([
      z.strictObject({
        state: z.enum(['missing', 'expired', 'empty', 'compacted', 'unsupported']),
        usedTokens: z.int().nonnegative().nullable(),
        windowTokens: z.int().positive().nullable(),
      }),
      z.strictObject({
        state: z.literal('available'),
        usedTokens: z.int().nonnegative(),
        windowTokens: z.int().positive().nullable(),
        start: z.strictObject({
          tokens: z.int().nonnegative(),
          parts: z.array(
            z.strictObject({
              kind: z.enum(['system', 'tools', 'instructions']),
              name: z.string(),
              tokens: z.int().nonnegative(),
              loaded: z.boolean(),
            }),
          ),
        }),
        input: z.int().nonnegative(),
        output: z.int().nonnegative(),
        summary: z.int().nonnegative(),
        tools: z.array(
          z.strictObject({
            name: z.string(),
            calls: z.int().positive(),
            tokens: z.int().nonnegative(),
            largest: z.array(z.strictObject({ text: z.string().max(200), tokens: z.int().nonnegative() })).max(3),
          }),
        ),
      }),
    ]),
  ),
  success('storage.measure', storageMeasureResult),
  success('process.end', emptyResult),
  success(
    'perf.record',
    z.strictObject({
      file: z.string().regex(/^device-record-\d{13}\.cpuprofile$/),
      stack: z
        .array(
          z.tuple([
            z.string().regex(/^[\w.$<>]+$/),
            z.string().regex(/^[\w.:-]+$/),
            z.int(),
            z.number().min(0).max(100),
          ]),
        )
        .max(10),
    }),
  ),
  success(
    'perf.memory',
    z.strictObject({
      file: z
        .string()
        .regex(/^device-memory-\d{13}\.json$/)
        .optional(),
      objects: z.record(z.string().regex(/^[\w.$<> ]+$/), z.int().nonnegative()),
    }),
  ),
]);

export const failureResultSchema = z.object({
  kind: z.literal('result'),
  /** The id of the command this answers. */
  id: idSchema,
  /** Not limited to known names: a command the dispatcher does not know is answered with invalid_command. */
  name: z.string().min(1),
  ok: z.literal(false),
  error: errorSchema,
  tookMs,
});

export const resultSchema = z.union([successResultSchema, failureResultSchema]);

export type Command = z.infer<typeof commandSchema>;
export type CommandName = Command['name'];
export type CommandOf<Name extends CommandName> = Extract<Command, { name: Name }>;
export type CommandPayload<Name extends CommandName> = CommandOf<Name>['payload'];

export type SuccessResult = z.infer<typeof successResultSchema>;
export type FailureResult = z.infer<typeof failureResultSchema>;
export type Result = SuccessResult | FailureResult;
export type ResultPayload<Name extends CommandName> = Extract<SuccessResult, { name: Name }>['payload'];
