import type {
  AgentId,
  AgentInspection,
  AgentUpdateReport,
  AgentVersionReport,
  BuiltinTools,
  ClaudeAuth,
  ClaudeRuntime,
  ClaudeTools,
  JsonObject,
  McpServer,
  ResumeHandle,
  SessionImage,
} from '@vibench/protocol';
import type { EventPayload, RequestCancelReason, SessionStartPayload } from '@vibench/sessions';

export interface InspectOptions {
  claudeAuth?: ClaudeAuth;
}

export interface OpenOptions {
  sessionId?: string;
  prepareMcp?: import('./mcp-relay.ts').RelayRegistration['prepare'];
  systemAppend?: string;
  /** full: every tool; read: read and search files only; read_with_cli: read plus the one command line `cli` (Reporter, v15). */
  permissions: SessionStartPayload['permissions'];
  /** Absolute path of the command line a read_with_cli session may run. */
  cli?: string;
  cwd: string;
  planMode: boolean;
  model?: string;
  effort?: string;
  /** Added to the Agent process's environment (session.start env, VIBENCH_ names only). */
  env?: Record<string, string>;
  /** session.start claudeRuntime (v11). Claude only; without it claude starts as it did before. */
  claudeRuntime?: ClaudeRuntime;
  claudeTools?: ClaudeTools;
  /** Used only when opening Claude. Never part of a stored launch snapshot. */
  claudeAuth?: ClaudeAuth;
  /**
   * session.start options (v23), each absent unless given: then the session starts as before. A driver
   * refuses with capability_unavailable, before starting anything, what its Agent cannot do. The
   * hosts are checked by the SessionManager; the credential values are in env, only named here.
   */
  mcpServers?: McpServer[];
  /** The servers are behind the MCP relay (mcp-relay.ts): how long a call may take, so that the relay answers first. */
  mcpToolTimeoutMs?: number;
  mcpStrict?: boolean;
  builtinTools?: BuiltinTools;
  loadSettings?: boolean;
  interactive?: boolean;
  systemPrompt?: string;
  /** Aborted when opening takes too long: the open fails and ends what it started. Ignored once open. */
  signal?: AbortSignal;
}
export type DriverEvent =
  | { type: 'spawned'; pid: number }
  | {
      type: 'started';
      agentSessionId: string;
      cwd: string;
      model?: string;
      /** What the Agent says it runs at, whatever was asked for; absent when it did not say. */
      effort?: string;
      transcriptPath?: string;
      mcpServers?: EventPayload<'session.started'>['mcpServers'];
    }
  /** claude went on in a session of its own with another id (after /clear): its messages carry it from now on. Before the first of them. */
  | { type: 'agent_session_changed'; agentSessionId: string; transcriptPath?: string }
  | { type: 'context_start'; parts: EventPayload<'session.context_start'>['parts'] }
  | { type: 'message'; message: JsonObject }
  | { type: 'request'; requestId: string; name: string; toolUseId?: string; input: JsonObject }
  | { type: 'request_cancelled'; requestId: string; reason: RequestCancelReason }
  | { type: 'exited'; exitCode: number | null; signal: string | null; error?: { message: string; detail?: string } };
export type EventListener = (event: DriverEvent) => void;

/** spawned first; started before output; exited exactly once and last.
 * Failed opens clean up before rejecting and never emit started. Buffer early output in order.
 */
export interface AgentDriver {
  readonly agent: AgentId;
  /** The longest this Agent waits for one MCP call, when that cannot be raised: the relay answers before it (mcp-relay.ts). */
  readonly mcpCallLimitMs?: number | ((options: OpenOptions) => number | undefined);
  extraOpenMs?(options: OpenOptions): number;
  inspect(signal: AbortSignal, options?: InspectOptions): Promise<AgentInspection>;
  /**
   * The dispatcher stops: ends what this driver still has running outside a session and a command, the processes of
   * inspections that have answered already, and waits for them. Not called before the inspections are over.
   */
  close?(): Promise<void>;
  /** The installed version and the latest one published; installs nothing (maintenance.ts). */
  version(signal: AbortSignal): Promise<AgentVersionReport>;
  /** Runs the Agent's own `update`. Aborted: ends it and fails with what it printed until then. */
  update(signal: AbortSignal): Promise<AgentUpdateReport>;
  /**
   * Throws capability_unavailable for options this Agent cannot honour. The SessionManager calls it before it
   * makes anything for the session (the ensureCwd directory); create and resume apply the same rule again.
   */
  assertSupported?(options: OpenOptions): void;
  /** Opens ready to receive input, without sending any. */
  create(options: OpenOptions, onEvent: EventListener): Promise<AgentSession>;
  /** Failure never creates a replacement. */
  resume(handle: ResumeHandle, options: OpenOptions, onEvent: EventListener): Promise<AgentSession>;
}
export interface AgentSession {
  /** Resolve on native acceptance; definite failures reject, send_unknown means uncertain receipt.
   * Never resend automatically. Input after interrupt cannot join the interrupted turn.
   * images (session.start, v12) go with the text as the Agent's native image input; an image that
   * cannot be read fails the send with path_not_found before anything is sent.
   * inputId (session.send, v23): Claude takes it as the input's native uuid instead of making one;
   * Codex has nowhere to put it and ignores it; agy has not either, and its driver names it when the turn ends.
   */
  send(text: string, images?: SessionImage[], inputId?: string): Promise<void>;
  compact(): Promise<void>;
  /** Resolve on acceptance; turn completion comes from events. Idle is a no-op. */
  interrupt(): Promise<void>;
  /** Validate native response; withdrawn requests reject with request_not_found. */
  answer(requestId: string, response: JsonObject): Promise<void>;
  /** session.stop_task (v16): stop one background task, keep the process. Agents without them reject capability_unavailable. */
  stopTask(taskId: string): Promise<void>;
  /** Coalesce concurrent stops. Resolve after exit and exited; retain ownership on failure. */
  stop(): Promise<void>;
}
export class DriverStartError extends Error {
  constructor(readonly code: 'claude_not_found' | 'spawn_failed', message: string, readonly detail?: string, readonly ownedSession?: AgentSession) {
    super(message);
    this.name = 'DriverStartError';
  }
}
