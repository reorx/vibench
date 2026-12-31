// @vibench/prompts: everything the server sends an agent in its own words (kb/docs/agent-messages.md),
// and the rules that put it together. Outside the package, import from here only. Each kind of thing an
// agent receives has its entry here; the modules under sessions/ put each one together from the parts
// under blocks/ and the defaults under defaults/. The server reads the values from its data and calls
// these; the Storybook fake server and the e2e checks call the same with their own values.

import { type VerificationInput, composeVerification } from './sessions/verification.ts';
import { type ExecuteInput, composeExecute } from './sessions/execute.ts';
import { type InitialInput, composeInitial } from './sessions/initial.ts';
import { type ManualInput, composeManual } from './sessions/manual.ts';
import { type MergeInput, composeMerge } from './sessions/merge.ts';
import type { Message } from './sessions/message.ts';
import { type RebaseInput, composeRebase } from './sessions/rebase.ts';
import { type ReporterInput, composeReporter } from './sessions/reporter.ts';
import { type ReviewInput, composeReview } from './sessions/review.ts';
import { type SystemInput, composeSessionNote, systemAppend } from './sessions/system.ts';

// ---- 1. what a session starts with: its first message, and its system instructions ----

/** The first message of each kind of session, by the module that puts it together. */
export type MessageInput =
  | InitialInput // sessions/initial.ts: planning, design or default; the attachments' paths in the description
  | ExecuteInput // sessions/execute.ts: the execute prompt with the plan
  | MergeInput // sessions/merge.ts: the merge prompt
  | RebaseInput // sessions/rebase.ts: the rebase prompt
  | ReviewInput // sessions/review.ts: the Code Review prompt with the session that asked
  | VerificationInput // sessions/verification.ts: the verification prompt with the session that asked
  | ReporterInput // sessions/reporter.ts: the Reporter's prompt with the turn reported on
  | ManualInput; // sessions/manual.ts: what the user wrote, as written

export interface LaunchInput {
  message: MessageInput;
  /** A session of an issue has system instructions; the Reporter has none. */
  system?: SystemInput;
}

/** What a new session is started with. The server keeps the text, origin and session note on it. */
export interface Launch extends Message {
  /** The session note (sessions/system.ts); null without system instructions. */
  sessionNote: string | null;
  /** The placement note and the session note, joined (systemAppend); undefined for neither. */
  systemAppend: string | undefined;
}

/**
 * A session's first message and system instructions. The real start, the previews (new issue, merge
 * dialog, prompts page) and the e2e checks all come here. A retry or a resume does not: it sends what
 * the session keeps.
 */
export function composeLaunch(input: LaunchInput): Launch {
  const message = composeMessage(input.message);
  if (!input.system) return { ...message, sessionNote: null, systemAppend: undefined };
  const { note } = input.system;
  const sessionNote = composeSessionNote({ ...note, session: { ...note.session, prompt: message.text } });
  return {
    ...message,
    sessionNote,
    systemAppend: systemAppend({ placement: input.system.placement, note: sessionNote }),
  };
}

function composeMessage(message: MessageInput): Message {
  switch (message.kind) {
    case 'initial':
      return composeInitial(message);
    case 'execute':
      return composeExecute(message);
    case 'merge':
      return composeMerge(message);
    case 'rebase':
      return composeRebase(message);
    case 'review':
      return composeReview(message);
    case 'verification':
      return composeVerification(message);
    case 'reporter':
      return composeReporter(message);
    case 'manual':
      return composeManual(message);
  }
}

export type {
  VerificationInput,
  ExecuteInput,
  InitialInput,
  ManualInput,
  MergeInput,
  Message,
  RebaseInput,
  ReporterInput,
  ReviewInput,
  SystemInput,
};
export type { ReportedSession } from './sessions/reporter.ts';
export type { IssueFacts, SessionFacts, TemplateFacts } from './blocks/facts.ts';
export type { Requester } from './blocks/requester.ts';
export { attachedTexts, composePrompt, type Delivered } from './blocks/attachments.ts';

// ---- 2. the two blocks of the system instructions, and how they are joined (sessions/system.ts) ----

export { composePlacementNote, composeSessionNote, systemAppend } from './sessions/system.ts';
export type { SessionNoteInput, WorktreePlacement } from './sessions/system.ts';
export type { EarlierSession } from './blocks/session-note.ts';
export type { FollowUpUsage } from './blocks/cli-usage.ts';

// ---- 3. what the server sends while a session goes on (sessions/replies.ts) ----

export { composeReply } from './sessions/replies.ts';
export type { CodexDeclined, ReplyInput } from './sessions/replies.ts';
export type { AskedQuestion, GivenAnswer, GivenAnswers } from './blocks/answers.ts';
export type { Revision } from './blocks/plan-review.ts';

// ---- 4. drafts of a session the user adds (sessions/drafts.ts) ----

export { composeDraft } from './sessions/drafts.ts';
export type { Draft, DraftInput } from './sessions/drafts.ts';

// ---- 5. what the coordinator sends its Router (coordinator/): a batch, the Status, the system prompt, the tools ----
// Not in CATALOG. Each function takes only the plain data it declares; the coordinator package reads the
// values, formats the times and gives the batch's tag suffix. Its verbatim snapshots are in
// packages/coordinator/test/messages/.

export { composePointedMessage } from './coordinator/pointed-message.ts';
export { batchEntryText, composeDoneCalls, composeRouterBatch, deviceRestarted } from './coordinator/batch.ts';
export type {
  RouterBatchEntry,
  RouterBatchEntryHeader,
  RouterBatchInput,
  RouterDoneCall,
} from './coordinator/batch.ts';
export { composeRouterStatus, deviceSections } from './coordinator/status.ts';
export {
  WORKER_BRIEF_TITLES,
  briefBlock,
  briefWords,
  briefBuiltinLine,
  briefDecisionLine,
  briefLine,
  briefMessage,
  briefOmitted,
  briefTag,
  briefTaskLine,
  composeBrief,
  routerBriefHead,
  routerBriefHistoryTitle,
  workerBriefHead,
} from './coordinator/brief.ts';
export type { BriefBlockHeader, BriefInput, BriefSection } from './coordinator/brief.ts';
export type { RouterStatusInput } from './coordinator/status.ts';
export { WORKER_ROLES, workerRoleDefinition, type WorkerRole } from './coordinator/roles.ts';
export {
  BUILTIN_DEPUTY_MODELS,
  BUILTIN_PREFERENCE,
  BUILTIN_PREFERENCE_YAML,
} from './coordinator/builtin-preference.ts';
export * from './coordinator/model-text.ts';
export * from './coordinator/preference.ts';
export * from './coordinator/own-guidelines.ts';
export * from './coordinator/btw.ts';
export * from './coordinator/deputy.ts';
export { approvalReminder, proposalReminder, routerSystemPrompt } from './coordinator/router.ts';
export * from './coordinator/reviews.ts';
export * from './coordinator/flags.ts';
export {
  conversationIdleText,
  quietText,
  reminderDueText,
  spanText,
  fileCheckText,
  flagCheckText,
  quotaAlertsOffText,
  quotaAlertText,
  quotaRecoveredText,
  taskCheckText,
  workerIdleText,
  workerStalledText,
  workerWaitCheck,
  workerWaitCheckText,
} from './coordinator/clocks.ts';
export {
  DIRECT_TALK_TEXT,
  QUESTIONS_CANCELLED_REASON,
  USER_TALKED_TEXT,
  workerReactivatedText,
  workerArchivedText,
  handedBackText,
  interruptRequestedText,
  questionsCancelledText,
  userCancelledQuestionsText,
  routerInterruptedText,
} from './coordinator/direct.ts';
export type { RouterInterruptedInput } from './coordinator/direct.ts';
export type {
  FileCheckInput,
  FlagCheckInput,
  QuietInput,
  TaskCheckInput,
  WorkerIdleInput,
  WorkerStalledInput,
} from './coordinator/clocks.ts';
export {
  LIST_ERRORS,
  ROUTER_TOOL_TEXT,
  SEARCH_ERRORS,
  composeDecisionRecorded,
  muteCheckReceipt,
  muteReasonError,
  reminderCancelledText,
  reminderSetText,
  reminderTextError,
  composeRouterList,
  composeRouterRecord,
  composeStatusWritten,
  composeToolRejection,
  omittedNote,
} from './coordinator/tools.ts';
export type {
  RouterDecisionLine,
  RouterListInput,
  RouterRecordInput,
  RouterToolName,
  RouterToolRejection,
  RouterToolText,
} from './coordinator/tools.ts';

// ---- the prompts page: each prompt's default, variables and sample; rendering and the check ----

export { CATALOG } from './catalog.ts';
export type { PromptDefault } from './catalog.ts';
export { TEMPLATE_VARIABLES } from './defaults/template.ts';
export { REWORK_SESSION_NAME } from './defaults/rework.ts';
export { checkPrompt, renderPrompt, renderSegments } from './render.ts';
export type { PromptValues } from './render.ts';
/** Read commands for `vibench skill` and `vibench --help`. */
export { READ_COMMANDS, READ_OTHER_ISSUE } from './blocks/cli-usage.ts';
export type { ReadCommand } from './blocks/cli-usage.ts';
/** The issue's materials as a tree: the session note's {{issueMaterials}} and `vibench tree` print it alike. */
export { renderIssueTree } from './blocks/issue-tree.ts';

// ---- rules the server also applies outside these texts ----

/** What counts as blank in what the user fills in (the server's text rule). */
export { isBlank } from './text.ts';
/** The title shown for a session without one: the agent API lists sessions with it too. */
export { shownTitle } from './blocks/session-note.ts';
/** How many replies and tool calls of a turn the Reporter reads: the server reads that many, and looks for a summary in those replies. */
export { LOCATOR_REPLIES, LOCATOR_TOOLS } from './blocks/reporter.ts';
export { workRefusalText, type WorkRefusal } from './coordinator/refusals.ts';
export * from './coordinator/issues.ts';
export * from './coordinator/worker.ts';
export {
  boardGroups,
  proposedHeading,
  composeBoardList,
  finishedTasksNote,
  composeReminderList,
  stalledText,
  taskApprovalWarning,
  taskNotesText,
} from './coordinator/board.ts';
export { type QuotedEntry, withQuotes } from './coordinator/quotes.ts';
export * from './coordinator/work-tools.ts';
export * from './coordinator/worktree.ts';
export * from './coordinator/artifacts.ts';
export * from './coordinator/acceptance-page.ts';
export * from './coordinator/recap.ts';
export * from './coordinator/overview-card.ts';
export * from './coordinator/report-labels.ts';

export { foldHead, foldText, needsFold, type FoldLimits } from './fold.ts';

export { fromCoordinator, threadEntry, threadGuide, type ThreadEntry, type ThreadOf } from './coordinator/thread.ts';
export { composeProjectSearch, composeSearch } from './coordinator/search.ts';
export * from './coordinator/roster.ts';
export type {
  ProjectSearchInput,
  ProjectSearchPlace,
  SearchInput as ThreadSearchInput,
  SearchLine,
} from './coordinator/search.ts';
/** What is written for a Question without an answer. */
export { NO_ANSWER } from './blocks/answers.ts';
export { backgroundFields, processText, waitingText } from './coordinator/background.ts';
export * from './coordinator/broadcast.ts';
