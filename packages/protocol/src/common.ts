import { z } from 'zod';

/**
 * 2: session.ended can say shutdown.
 * 3: session.ended can say lost.
 * 4: neutral agent commands and native JSON responses.
 * 5: agent.inspect capability directory.
 * 6: Claude guard state.
 * 7: device identity and pairing.
 * 8: worktree.create / worktree.status / worktree.remove for worktree issues.
 * 9: session.start env. Optional, but an older dispatcher would drop it silently.
 * 10: fs.stat and fs.readBytes for file metadata and bounded binary reads.
 * 11: session.start claudeRuntime. Optional, but an older dispatcher would drop it silently.
 * 12: attachment.stat / attachment.write, and session.start images, which an older dispatcher would drop silently.
 * 13: herdr status in hello and herdr.state.
 * 14: herdr terminal open/write/close commands and frame/closed device messages.
 * 15: Reporter sessions with an explicit CLI path and restricted permissions.
 * 16: session.stop_task stops one background task of a Claude session.
 * 17: session.agent_session_changed: claude went on with another session id (after /clear).
 * 18: monitor.state samples of the recorded Agent process groups and the machine, and process.end.
 * 19: worktree.fast_forward, and mergeBase in every worktree observation.
 * 20: session.compact, native context compaction.
 * 21: project.changes for a completed turn.
 * 22: native herdr terminal scroll events in herdr.terminal.write.
 * 23: session.start mcpServers, mcpStrict, builtinTools, loadSettings, interactive, systemPrompt and
 *     ensureCwd. Optional, but an older dispatcher would drop them silently.
 * 24: builtinTools read_bash_write: read_bash plus Write (an advisor writing its plan).
 * 25: claudeAuth in agent.inspect and session.start.
 * 26: the sessions that run on the device: sessions.open / send / interrupt / stop, the sessions.* messages,
 *     sessionsStore and sync in hello, sync and sessionsConfig in welcome. attachment.* issueId is now scope.
 * 27: the dispatcher runs the sessions.* commands on its device store: hello says the store is ready (or why
 *     not), sessions.synced after each welcome. No message changed; the device's behaviour did (D26).
 * 28: the device's sessions reach their MCP servers through the dispatcher's MCP relay, which holds a call
 *     while the server cannot be reached (KI-147, KI-148). No message changed; the device's behaviour did.
 * 29: the sessions of an Issue run on the device (kb/plans/2026-12-07-runtime-layering/issue-on-sessions.md).
 *     sessions.answer / compact / release / configure / add_request / forget; sessions.open launch planMode,
 *     requests, permissions, cli, cliEnv, retryStart, options.policy and cliCredential; sessions.send images and
 *     fresh. Events: request, request_closed, input_delivered, and compact on turn_ended, started and
 *     recovered (the event body is not typed here). Gone in this version too (no second bump): the session.*
 *     commands, the event and ack messages, the sessions of hello and welcome (the device's own types are in
 *     packages/sessions); project.validate / status / prepare / changes are repo.*.
 * 30: sessions.cancel_request. Only detached permissions expire on continuation.
 * 31: devices include filenames and line counts in replicated Codex fileChange summaries (D26).
 * 32: sessions.send accepts images on subsequent inputs to Claude without fresh (D26).
 * 33: the session rows of sessions.replica have observedEffort, the effort the Agent says it runs at (D26).
 * 34: agy (Google's Antigravity CLI) is an agent: agent.inspect, sessions.open, monitor.state.
 * 36: agy sessions can ask questions, submit plans and report quota.
 * 35: terminal interactions refresh lastOutputAt; activity follows running tools (D26).
 * 37: storage.measure returns device paths and session sizes.
 * 38: session replicas and turn_ended carry background task details.
 * 39: required MCP servers on local session start and multi-agent session options.
 * 40: fs.create makes a new file on the device and never changes one that is there.
 * 41: remove repo.prepare after the last server caller was retired.
 * 42: device permissions.
 * 59: devices include recorded Codex inputs in ended.lastEnd.inHistory (D26). No message shape changed.
 * 58: pi (the Pi coding agent) is an agent, like agy in 34; fs.replace changes a file that is there.
 * 57: sessions.context reads a breakdown of the current window.
 * 56: command execution time and on-demand device diagnostics.
 * 55: sessions.open can select Claude tools. An older dispatcher would silently ignore that selection.
 * 54: monitor.state names the busiest member of each process group: busyCommand and busyStartedAt.
 * 53: fs.places, fs.folders, fs.recentFolders, fs.createFolder, dialog.chooseFolder, dialog.close and worktree.repair:
 *     choosing the folder of a Project, and choosing it again after it was moved.
 * 52: the welcome's sessionsConfig has stepDetailDays; the device clears the input and output of old steps (D26).
 * 51: agent_update_unsupported: an app updates the command line, as ChatGPT.app does its codex, which is found now (D26).
 * 50: background task details also have the command, its output file and how far that has got (D26).
 * 49: no message changes; an empty turn claude opens itself is no turn_ended any more (D26).
 * 48: the session rows of sessions.replica have retrying: the Agent tries its request to the model again (D26).
 * 47: agent.version and agent.update: the installed and the latest version of an Agent, and its own update command.
 * 46: local_network in permission.check has a real status, permission.request answers it like the others.
 * 45: sessions.inspect reads retained events without starting a session.
 * 44: repo.validate reports the directory and optional repository root.
 * 43: repo.commits across local branches by author date.
 */
export const PROTOCOL_VERSION = 59;

/** Opaque identifier. The side that creates it picks the format. */
export const idSchema = z.string().min(1);

/** Paths are always absolute paths on the dispatcher's machine. */
export const absolutePathSchema = z.string().startsWith('/');

/** Per-session event counter. Starts at 1 and grows; it may skip numbers, e.g. after a restart. */
export const seqSchema = z.number().int().positive();

/** ISO 8601 in UTC, e.g. 2026-09-28T10:15:30.123Z */
export const timestampSchema = z.iso.datetime();

/** Free-form JSON object that is passed along without being interpreted. */
export const jsonObjectSchema = z.record(z.string(), z.unknown());

export const errorSchema = z.object({
  /** Machine readable. Known values are listed in ERROR_CODES, others must be tolerated. */
  code: z.string().min(1),
  message: z.string(),
  /** Raw error text (stderr, OS error) to show to the user as is. */
  detail: z.string().optional(),
});

export const ERROR_CODES = [
  'access_denied',
  'claude_halted',
  'invalid_command',
  'agent_not_found',
  'agent_not_authenticated',
  'unsupported_agent_version',
  'model_unavailable',
  'effort_unsupported',
  'capability_unavailable',
  'agent_timeout',
  'agent_disconnected',
  'agent_protocol_error',
  'send_unknown',
  'internal_error',
  'shutting_down',
  'path_not_found',
  'path_occupied',
  'not_a_file',
  /** fs.create, fs.createFolder: something is at the path already, be it a symbolic link that leads nowhere. Nothing was written. */
  'file_exists',
  /** fs.replace: the file does not have the sha256 the command names. Nothing was written. */
  'file_changed',
  /** dialog.chooseFolder: this device has a folder window open already. */
  'dialog_open',
  'not_a_git_repo',
  'session_exists',
  'session_not_found',
  'request_not_found',
  'claude_not_found',
  'spawn_failed',
  'mcp_not_connected',
  'git_failed',
  /** worktree.create: no base was given and the repository is not on a branch, or the base branch does not exist. */
  'worktree_no_target',
  /** worktree.create in new mode: the branch exists already. */
  'worktree_branch_exists',
  /** worktree.create: something is at the path already. */
  'worktree_path_exists',
  /** worktree.remove without force, worktree.fast_forward: the worktree has uncommitted changes. */
  'worktree_dirty',
  'worktree_occupied',
  'worktree_unmerged',
  /** worktree.fast_forward: the branch has commits target does not have. */
  'not_fast_forward',
  /** attachment.write: the finished file does not have the size and sha256 it was sent with. */
  'checksum_mismatch',
  /** herdr terminal commands: integration is disabled on this device. */
  'herdr_disabled',
  /** herdr.terminal.open: another client already controls this pane. */
  'herdr_terminal_busy',
  /** herdr terminal control could not open or failed; detail preserves the original reason. */
  'herdr_terminal_failed',
  /**
   * macOS has not answered whether the dispatcher may open a file the Agent or the command needs in a
   * protected location (iCloud Drive, Desktop, Documents, Downloads, cloud storage, volumes): a privacy
   * prompt is waiting on the device. detail lists each location, one per line.
   */
  'privacy_pending',
  /** macOS refused the dispatcher such a file. detail as for privacy_pending. */
  'privacy_denied',
  /** process.end: no record of this pid with this start time, or the whole group is gone already. */
  'process_not_found',
  /** process.end: this dispatcher still holds the group (its session runs here); stop the session instead. */
  'process_held',
  /** sessions.send: the session cannot be used any more. */
  'session_dead',
  /** sessions.*: the session has ended. */
  'session_ended',
  /** sessions.send: a stop of the session is under way. */
  'stop_requested',
  /** sessions.*: the device cannot use its store of sessions; nothing was done. */
  'store_unavailable',
  /** sessions.claude_api: the server does not give this device a credential for this session. */
  'not_allowed',
  /** agent.update: the Agent's own update command failed; detail is the end of its output. The version stays. */
  'agent_update_failed',
  /** agent.update: this device is updating this Agent already; one at a time. */
  'agent_update_running',
  /** agent.version, beside latest null: the Agent came from a package manager, which has versions of its own. */
  'agent_latest_unsupported',
  /** agent.version, beside latest null: the place that publishes it did not answer; detail says why. */
  'agent_latest_unreachable',
  /**
   * agent.version, beside latest null, and agent.update, which runs nothing then: the command line is inside an app,
   * which updates it. message names the app.
   */
  'agent_update_unsupported',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
export type ProtocolError = z.infer<typeof errorSchema>;

export const agentIdSchema = z.enum(['claude', 'codex', 'agy', 'pi']);
export type AgentId = z.infer<typeof agentIdSchema>;
export type JsonObject = z.infer<typeof jsonObjectSchema>;
export const resumeHandleSchema = z.object({ agent: agentIdSchema, agentSessionId: z.string().min(1) });
export type ResumeHandle = z.infer<typeof resumeHandleSchema>;
