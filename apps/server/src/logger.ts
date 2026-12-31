import { currentOperation, Recorder, type RecorderOptions, type StallWatch } from '@vibench/perf';
import { COMMAND_NAMES, ERROR_CODES } from '@vibench/protocol';

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export const consoleLogger: Logger = {
  info: (message, fields) => console.log(format('info', message, fields)),
  warn: (message, fields) => console.warn(format('warn', message, fields)),
  error: (message, fields) => console.error(format('error', message, fields)),
};

export const stderrLogger: Logger = {
  ...consoleLogger,
  info: (message, fields) => console.error(format('info', message, fields)),
};

function format(level: string, message: string, fields: Record<string, unknown> = {}): string {
  return JSON.stringify({ ts: new Date().toISOString(), level, message, ...fields });
}

// Only literals maintained here can enter the files. In particular, fields.message, URLs, names
// supplied by peers, and the text of exceptions are never part of a grouping key.
const messages = `command failed
HTTP error
Claude API on the device entrance requires devices.tls_cert and devices.tls_key
Reporter start failed
a Claude API key was asked for a session it is not given for
a Coordinator could not follow the new models
a Coordinator notice could not be handled
a Coordinator notice delivery could not be booked
a Project folder was not looked at
a Worker input not delivered is no entry of its coordinator: not carried
stale coordinator read
a change listener failed
a clock of a coordinator failed
a command answer could not be handled
a coordinator.yaml could not be turned to the colon
a coordinator.yaml is left as it is
a device recovery queue failed
a follow-up opened with its preflight refused
a look at a coordinator failed
a queued issue could not be admitted
a replica frame does not fit
a replica frame is laid on another history of the session (both sides went back in time): it is lost
a report on an attempt that is not open
a session lane failed
a sessions change listener failed
a sessions event handler failed
a sessions event of a kind the Router does not know
a tool callback failed after commit
a tool failed
a tool failed to prepare
a worktree could not be brought back
a worktree could not be looked at
a worktree nobody uses could not be seen to
access check failed
admitting a queued issue failed
agent check failed
agent check threw
agent update failed
agent update threw
agent version check failed
an acknowledgement of a batch not on its way
an acknowledgement of an event not on its way
an event has no uid: it cannot be pushed
an event of a Reporter session failed
an event of an issue session the server has no record of
an issue session event failed, tried again later
an item is too large to push whole
attachments not delivered before a session start
coordinator.yaml files not turned to the colon yet
could not clear expired Artifacts
could not decline a request
could not delete old device samples
could not launch reported follow-up
could not publish Coordinator update
could not push an issue session change
could not read a public file
could not read how the update is going
could not reread summary
could not settle merge
could not stop a background task
could not vacuum the database
delivering attachments failed
device TLS entrance disabled
device check failed
direct entry unavailable
dispatcher connection error
dispatcher connection timed out
dispatcher reported an unclassified error
dropping dispatcher connection
file stream failed
herdr push consideration failed
herdr terminal write failed
looking up the files of a reply failed
permission check failed
push consideration failed
push delivery bookkeeping failed
push delivery failed
push payload over budget
relay refused the connection
report rewrite event failed
report rewrite launch failed
request failed
result without a pending command
security: a Claude API key was kept from an unprotected dispatcher connection
sending queued Worker inputs failed
session removal failed
session start refused by the device
the Coordinator notices tick failed
the Coordinator tick failed
the deputy could not be asked: its Questions are left to the user
the device has another store of sessions: its sessions there are lost
the device lost its record of a session
the device refused a sessions command
the folders shared with other devices were not updated
the folders used lately could not be read
the host failed on sessions.synced
the server has more of a session than the device ever had: pushed whole as rolled back
the sessions tick failed
the updater did not answer
the verification did not start
the window to choose a folder did not open
the words of a Worker input not delivered are gone: not carried
the worktrees nobody uses could not be gone through
the worktrees of a moved repository were not repaired
tunnel stream failed
unknown worker session event
what waits for the device could not be told that it restarted
words after a lost brief of a kind not carried
work report rewrite tick failed`.split('\n');
const codes = `access_revoking agent_check_unanswered agent_directory_changed answer_refused answer_submitting
artifact_cleared attachment_delivery_failed attachments_invalid authorization_expired
authorization_processed busy cancel_refused changed claude_api_key_missing claude_api_transport_unprotected
cli_unavailable client_not_allowed client_required closed command_retired comment_not_allowed
continue_in_progress coordinator_device_home_unknown coordinator_device_not_local coordinator_ended
coordinator_model_unavailable coordinator_not_ended coordinator_retry_refused coordinator_switch_refused
custom dependency_cycle device_check_changed device_is_master device_not_adoptable device_removed
device_required device_store_lost dispatcher_binary_missing dispatcher_offline dispatcher_unavailable end
entry_not_found file_manifest_mismatch file_too_large file_type_not_allowed file_unreadable
herdr_agent_gone herdr_terminal_not_live herdr_viewer_not_found host_busy interrupt_unknown
invalid_agent_credential invalid_attachment invalid_credentials invalid_dependency invalid_file_name
invalid_pairing_code invalid_report invalid_request invalid_session_goal invalid_session_name
invalid_ssh_target issue_admission_in_progress issue_busy issue_device_locked issue_edit_conflict
issue_ended issue_lifecycle_busy issue_limit issue_not_editable issue_not_endable issue_not_ended
issue_not_found issue_not_mergeable issue_not_movable issue_not_reopenable issue_not_startable
issue_not_waiting issue_queued login_locked lost_on_device macos_too_old main_branch_busy main_release_busy
main_session_busy master_dirty missing needs_earlier_version no_auto_continue no_device no_worktree
not_found not_holding not_installed not_queued not_reporter not_usage_limited nothing_to_check own_build
pairing_locked passkey_busy passkey_exists passkey_link_expired passkey_link_invalid passkey_link_revoked
passkey_link_used passkey_origin_mismatch passkey_verification_required password_not_allowed path_too_broad
plan_busy platform_unsupported preference_unreadable process_not_unattributed project_changed
project_deleted project_exists project_in_use public_url_missing push_endpoint_not_allowed
push_reenable_required push_subscription_exists push_subscription_not_found question_not_open report_closed
report_empty report_template_missing report_unavailable request_delivery_unresolved request_limit
request_not_pending request_too_large rewrite_running route_not_allowed session_compacting
session_not_allowed session_not_idle session_not_main session_not_resumable session_not_running
session_read_only session_removal_failed session_starting session_superseded side_session sound_invalid
sound_limit_reached sound_not_found start_failed start_timeout stream_not_found system_dialog_unavailable
template_builtin template_title_taken timeout too_large too_many_authorizations tunnel_not_allowed
tunnel_required tunnel_unavailable unauthorized unavailable uncertain unfinished unreachable unreadable
update_blocked update_changed update_not_cancellable update_not_ready update_start_failed updating
upload_limit usage_limit user_missing version_not_pending web_host_forbidden web_origin_missing
invalid_version version_required worker_archived worktree_busy worktree_of_issue worktree_unmerged`.split(/\s+/);

const work = [
  'tick sessions',
  'tick coordinators',
  'tick work report',
  'tick notices',
  'purge Artifacts',
  'push coordinator.updated',
  'push session.item',
  'push issue',
  ...`initialize notifications/initialized ping tools/list
add_task_note answer_questions archive_worker ask_user cancel_question cancel_reminder create_task
create_worktree drop_task get_overview_materials get_recap_materials interrupt_worker list message_worker
mute_check notify_router open_flag open_worker propose_questions read read_status record_decision
remove_worktree request_review review_file search set_preference set_reminder set_task_status submit_artifact
update_flag use_worktree withdraw_review write_overview write_recap write_status`
    .split(/\s+/)
    .map((name) => 'mcp ' + name),
  ...`invalid result monitor.state herdr.state herdr.terminal.frame herdr.terminal.closed
claude.guard hello sessions.claude_api sessions.claude_api.request sessions.event sessions.event.ack
sessions.replica sessions.replica.ack sessions.synced welcome`
    .split(/\s+/)
    .map((kind) => 'frame ' + kind),
];

export function serverRecorder(
  version: string,
  watch: StallWatch,
  write: RecorderOptions['write'],
  now?: () => number,
) {
  const perf = new Recorder({
    source: 'server',
    version,
    write,
    now,
    watch,
    names: [...COMMAND_NAMES, ...work],
    messages,
    codes: [...ERROR_CODES, ...codes],
  });
  watch.onWork((name, ms, owner) => {
    perf.count('work', name, ms);
    if (owner && ms) owner.span('handle', Math.max(0, owner.elapsed() - ms), ms, -1, name);
  });
  return perf;
}

// The catch outside stalls.run reports these after the named work has already ended.
const failedWork = new Map([
  ['the sessions tick failed', 'tick sessions'],
  ['the Coordinator tick failed', 'tick coordinators'],
  ['the Coordinator notices tick failed', 'tick notices'],
  ['work report rewrite tick failed', 'tick work report'],
  ['could not clear expired Artifacts', 'purge Artifacts'],
  ['could not publish Coordinator update', 'push coordinator.updated'],
]);

export function recordErrors(logger: Logger, perf: Recorder): Logger {
  const record = (message: string, fields?: Record<string, unknown>) => {
    // sendCommand records this warning with its code when the same reply settles.
    if (message === 'dispatcher reported an unclassified error') return;
    const name = typeof fields?.name === 'string' ? fields.name : undefined;
    const code = typeof fields?.code === 'string' ? fields.code : undefined;
    const command = typeof fields?.command === 'string' ? fields.command : undefined;
    perf.error(message, {
      name,
      code,
      operation: name ?? command ?? failedWork.get(message) ?? currentOperation()?.name,
    });
  };
  return {
    info: (message, fields) => logger.info(message, fields),
    warn(message, fields) {
      record(message, fields);
      logger.warn(message, fields);
    },
    error(message, fields) {
      record(message, fields);
      logger.error(message, fields);
    },
  };
}
