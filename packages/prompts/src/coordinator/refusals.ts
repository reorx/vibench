import { QUESTION_LIMIT } from './work-tools.ts';
import { modelList, type ModelCatalog } from './preference.ts';
import { type WorktreeRefusal, worktreeRefusalText } from './worktree.ts';
const messages = {
  coordinator_closed: 'Coordinator is not open. Stop making calls here.',
  invalid_name:
    'Invalid worker name. Use at most 32 lowercase letters, digits or hyphens, starting with a letter and ending with a letter or digit. Avoid reserved names (user, router, system, deputy, btw) and a single letter followed only by digits.',
  duplicate_name:
    'Worker names are permanent. Archiving a Worker does not free its name. Choose a new name and call open_worker now without asking the user.',
  empty_brief: 'Supply a non-blank initial message and call open_worker again.',
  two_tasks: 'Supply task for an existing Task or new_task_title and new_task_content for a new one, not both.',
  incomplete_task: 'Supply new_task_title and new_task_content together to create a Task.',
  relative_cwd: 'Supply an absolute directory.',
  unknown_worker: 'Unknown Worker. List Workers and choose an active Worker.',
  deputy_worker:
    "The deputy answers Questions in the user's place and takes no other work, and only the user's switch opens and archives it. Ask a Question with ask_user, or use another Worker.",
  archived_worker: 'Worker archived. Give outstanding work to an active Worker or open a Worker with a new name.',
  no_current_session:
    'Worker has no current session. Assign any outstanding Task to an active Worker or open a Worker with a new name.',
  invalid_task_note: 'Supply a non-blank progress note of at most 200 Unicode code points.',
  note_task_status: 'Choose an assigned Task that is doing or submitted.',
  note_task_assignment: 'Choose a Task assigned to you, or ask the Router to assign this Task.',
  empty_status: 'Supply a status or note.',
  approval_required: 'Supply approval_entry for done and omit it for other updates.',
  invalid_approval:
    'Choose a user message, user answer, or Worker reply as approval. If the work has no approval yet, arrange independent verification before marking it done. Ask the user only when no Worker can check it independently.',
  completed_task:
    'This Task is already complete. Keep its record and create a new Task depending on it for follow-up work.',
  invalid_question: `Supply at most ${QUESTION_LIMIT} Questions. For each, give the question and its impact, at least two distinct non-blank option names, and recommend one of those options.`,
  invalid_release: 'Use distinct IDs of proposed Questions. List Questions to check their status.',
  mixed_workers: 'Release Questions from one Worker per call. Use separate calls for different Workers.',
  question_mode: 'Give either questions or release. Omit for_worker when releasing.',
  question_not_open: 'Choose a proposed or open Question. Use list to check its current status.',
  missing_cancel_reason: 'Supply a non-blank reason for cancelling the Question.',
  missing_withdraw_reason: 'Supply a non-blank reason for taking the request back.',
  repeated_artifact: 'Name each file once, by one version.',
  closed_flag: 'Choose an open flag.',
  flag_not_reported: 'The user has not reported this Flag as handled.',
  flag_task:
    'A blocking Flag names the Tasks it holds up, such as T3, in links. If it holds up no Task, set blocking to false. The links of an open Flag cannot change: to make one without a Task blocking, close it and open another.',
  worker_taken_over:
    'The user has taken over this Worker. Wait for the user to hand it back. If its work blocks something else, ask the user with ask_user.',
  worker_input_pending:
    'This Worker has an earlier input waiting for delivery. Wait for its next update before deciding whether to send your message again.',
  worker_settling:
    "This Worker's session has just changed and its record has not reached the Thread yet. Wait for that record, then decide whether to send this message again.",
  empty_flag_update: 'Supply a change to the flag.',
  worker_background_only:
    'This Worker has no turn to interrupt: only its background tasks are running. Message the Worker to check or stop them first. Archive it if that fails.',
  worker_not_working:
    'This Worker is not working, so there is no turn to interrupt. If it is still starting or resuming, messages already sent reach it once it runs.',
} as const;
export type WorkRefusal =
  | WorktreeRefusal
  | { kind: 'copy_override' }
  | { kind: 'unknown_role'; names: string[] }
  | { kind: 'role_models_unavailable'; models: string[]; catalog: ModelCatalog }
  | { kind: keyof typeof messages }
  | { kind: 'worker_taken_over'; proposing: true }
  | { kind: 'unavailable_agent' | 'unsupported_effort'; choices: string[] }
  /** more: how many are not among the choices. provider: written, and it has no such model or is not logged in. */
  | { kind: 'unknown_model'; choices: string[]; more?: number; provider?: string }
  | { kind: 'agent_mismatch'; agent: string; model: string }
  /** write: the model as it is to be written for Pi. */
  | { kind: 'pi_prefix'; model: string; write: string }
  | { kind: 'slash_effort'; write: string }
  | { kind: 'missing_question'; ref: string }
  | { kind: 'missing_artifact'; ref: string; versions: string[] }
  | { kind: 'cleared_artifact'; refs: string[] }
  | { kind: 'review_not_waiting'; refs: string[] }
  | { kind: 'missing_task'; n: number }
  | { kind: 'not_quotable'; ids: string[] }
  | {
      kind: 'worker_failing';
      name: string;
      failStreak: number;
      error?: {
        message?: string;
        detail?: string;
        code?: string;
        exitCode?: number | null;
        nativeReason?: string;
      } | null;
    }
  | { kind: 'last_implementer'; tasks: number[] };
const ofWorktree = (reason: WorkRefusal): reason is WorktreeRefusal => reason.kind.startsWith('worktree_');

export function workRefusalText(reason: WorkRefusal): string {
  if (ofWorktree(reason)) return worktreeRefusalText(reason);
  switch (reason.kind) {
    case 'worker_taken_over':
      return 'proposing' in reason
        ? 'The user has taken over. Ask them directly in your reply.'
        : messages.worker_taken_over;
    case 'copy_override':
      return 'The current global copy controls new Workers. Retry with a current role and omit agent, provider, model, effort and can_write_tasks.';
    case 'unknown_role':
      return 'unknown_role. Available roles: ' + reason.names.join(', ');
    case 'role_models_unavailable':
      return (
        'role_models_unavailable. Ask the user which agent and model to use before opening this Worker. Requested ' +
        reason.models.join(', ') +
        '. Available models:\n' +
        modelList(reason.catalog)
      );
    case 'missing_question':
      return `${reason.ref} is not a Question in this Coordinator. List Questions and use an existing ID.`;
    case 'missing_artifact':
      if (reason.versions.length)
        return `Specify an existing Artifact version instead of ${reason.ref}. Available: ${reason.versions.join(', ')}. Latest: ${reason.versions.at(-1)}.`;
      return `No such Artifact version: ${reason.ref}. List Artifacts and use an existing ID.`;
    case 'cleared_artifact':
      return `The content of ${reason.refs.join(', ')} has been cleared, so the user cannot open it. Have a Worker submit the file again.`;
    case 'review_not_waiting':
      return `${reason.refs.join(', ')} ${reason.refs.length === 1 ? 'is' : 'are'} not waiting for the user. Nothing was withdrawn. Name only files that wait; read_status lists them.`;
    case 'missing_task':
      return `T${reason.n} is missing or dropped. List Tasks and choose one that has not been dropped.`;
    case 'not_quotable':
      return `${reason.ids.join(', ')} cannot be quoted. Quote the user’s messages and answers, and Worker replies.`;
    case 'worker_failing': {
      const { name, failStreak, error } = reason;
      const latest =
        error?.message ??
        error?.detail ??
        error?.code ??
        (error?.exitCode != null
          ? `process exited with code ${error.exitCode}`
          : (error?.nativeReason ?? 'no error details available'));
      return (
        `Worker ${name} has ${consecutiveFailures(failStreak)}. Most recent failure: ${latest}. ` +
        'Tell the user what happened and ask how to proceed with ask_user. Do not send this Worker more messages. ' +
        'It comes back once the user talks with it directly; after that you can message it again. ' +
        'Open another Worker for the same work only if the user asks.'
      );
    }
    case 'last_implementer':
      return (
        'This is the last active implementer for ' +
        reason.tasks.map((n) => 'T' + n).join(', ') +
        '. Assign each Task to another Worker who will implement it, or mark it dropped, then archive this Worker.'
      );
    case 'unavailable_agent':
      return reason.choices.length
        ? 'Agent unavailable. Choose an available Agent: ' + reason.choices.join(', ') + '.'
        : 'No Agent is available. Ask the user to make an Agent available on this device.';
    case 'unknown_model':
      if (!reason.choices.length)
        return 'This device lists no models for the selected Agent. Check the role defaults in read_status. If they are usable and meet the request, retry open_worker without agent, model or effort. Otherwise choose a listed Agent and model that fit the request and role. If none fit, ask the user to make the required model available on this device.';
      return (
        (reason.provider
          ? `Pi is not logged in to ${reason.provider}, or ${reason.provider} has no such model. Another provider charges another account: ask the user before using it instead. Available models: `
          : 'Unknown model. Choose an available model: ') +
        reason.choices.join(', ') +
        (reason.more ? ` (${reason.more} more not listed)` : '')
      );
    case 'agent_mismatch':
      return `${reason.model} is a model of Pi, not of ${reason.agent}. For Pi, omit agent. For ${reason.agent}, pass one of its own models.`;
    case 'pi_prefix':
      return `${reason.model} without pi/ is never one of Pi’s, though this role runs on Pi. If the user said Pi, pass model ${reason.write}. If they only named the model, pass agent claude (or codex, agy) with a model of that Agent.`;
    case 'slash_effort':
      return `The effort goes after a colon. Pass model ${reason.write}.`;
    case 'unsupported_effort':
      if (!reason.choices.length)
        return 'This device lists no effort options for this selection. Check the role defaults in read_status. If effort is optional and omitting it leaves it unset, retry open_worker without effort. Otherwise choose a listed Agent and model that support the required settings and role. If none fit, ask the user how to proceed.';
      return 'Unsupported effort. Choose a supported effort: ' + reason.choices.join(', ');
    default:
      return messages[reason.kind];
  }
}

export function consecutiveFailures(count: number): string {
  return `${count} consecutive ${count === 1 ? 'failure' : 'failures'}`;
}
