// @vibench/sessions: one agent session. Phase 2 of kb/plans/coordinator/index.md moves the adapters in
// from the server (kb/plans/coordinator/adapter-move.md); the sessions themselves come in phase 3.
//
// What a session's events become: the items and the types they use, the adapters that derive them
// (deriveView) and read the agent's quota (readQuota), and the merge of what an event says about the
// agent's context. Each agent's functions one by one are at @vibench/sessions/claude, /codex, /agy and /pi.
export type {
  Answers,
  CompactionUpdate,
  ContextUsageObservation,
  ContextUsagePatch,
  DerivedView,
  ItemData,
  ItemDraft,
  ItemKind,
  Question,
  QuestionAnswer,
  RateLimitObservation,
  RequestBody,
  RequestData,
  Review,
  Submission,
  ToolResultPatch,
  ViewContext,
} from './items.ts';
export { MAX_SUMMARY_CHARS, MAX_TOOL_RESULT_CHARS } from './items.ts';
export type {
  CallReader,
  FileTraces,
  QuotaObservation,
  ReplyPiece,
  TurnReader,
  ViewAdapter,
} from './adapters/interface.ts';
export { claudeTurnReader } from './adapters/claude/turns.ts';
export { codexTurnReader } from './adapters/codex/turns.ts';
export { agyTurnReader } from './adapters/agy/turns.ts';
export { piTurnReader } from './adapters/pi/turns.ts';
export type { CodexDeclined, DeclinedText } from './adapters/codex/requests.ts';
// Declining a request in the agent's format with the server's words (D21): the device's host and the server's.
export { codexDeclinedText, declineResponse } from './adapters/decline.ts';
export { claudeViewAdapter } from './adapters/claude/adapter.ts';
export { codexViewAdapter } from './adapters/codex/adapter.ts';
export { agyViewAdapter } from './adapters/agy/adapter.ts';
export { piViewAdapter } from './adapters/pi/adapter.ts';
export { mergeContextUsage } from './context-usage.ts';
export { planWait, type UsageLimitWait } from './quota.ts';
export { TASKS_PLACEHOLDER } from './tasks.ts';
// The command line's credential the proxy sends with sessions.open; the Server's agent-access.ts checks the same.
export { cliCredentialOf } from './credential.ts';

// The sessions themselves (kb/plans/coordinator/sessions-package.md). SessionsApi is the half their users
// call; Sessions adds the half that takes the device's reports (sessions-on-device.md「接口变动」).
export {
  createSessions,
  type ItemsPage,
  type ItemsQuery,
  type Look,
  type SaidText,
  type Seen,
  type Sessions,
  type SessionsApi,
  type SessionsDevice,
  type SessionsRequestsApi,
  type SessionsControlApi,
} from './sessions.ts';
export type { HelloSession, SessionsHello, WelcomeSession } from './reconcile.ts';
export {
  DEFAULTS,
  RequestDeliveryUnresolved,
  SessionsError,
  type DeclinedRequest,
  type QuotaEvent,
  type SessionsDb,
  type SessionsHost,
  type SessionsLog,
  type Tx,
} from './host.ts';
export type {
  DeliverFile,
  DeliveredFile,
  DeviceFileRunner,
  FileError,
  FileRead,
  FilesEnv,
  FilesResult,
} from './files.ts';
export {
  deliverFiles,
  isNativeImage,
  isPathSegment,
  NATIVE_IMAGE_MAX_BYTES,
  NATIVE_IMAGE_MAX_PIXELS,
  readFile,
  statFile,
} from './files.ts';
export {
  BEFORE_WRITE,
  NO_ANSWER,
  isClaudeApiResumeBlocked,
  type DeviceFileRef,
  type GitStatus,
  type RunnerError,
  type RunnerResult,
  type SessionRunner,
} from './runner.ts';
// The device-internal calls and events (B10; they were the protocol's session.* commands and event messages):
// what a SessionRunner is called with and what an Agent's driver reports. See runner-commands.ts, runner-events.ts.
export * from './runner-commands.ts';
export * from './runner-events.ts';
export {
  asEvents,
  asItems,
  asOutbox,
  asSessions,
  itemColumns,
  OWN_TABLES,
  readTables,
  sessionColumns,
  type BackgroundStop,
  type ReadTables,
  type SessionPolicy,
} from './schema.ts';

// Where the sessions run elsewhere (sessions-on-device.md「新模块」): the server's proxy, and the device's side.
export { allowResponse } from './adapters/allow.ts';
// The server reads a replicated session as the old module's columns (facts.ts): its inputs not handled yet are work.
// among: a read of many rows by one parameter, for the packages that read their own tables beside these.
export { among, inputsUnhandled } from './reads.ts';
// The commands whose steps are never cleared are the ones the server's work report tells the commits by.
export { commandText, legacyCommandText, makesCommit, mentionsGit } from './step-details.ts';
export * from './remote/index.ts';
export * from './device/index.ts';
export type * from './types.ts';

export type { ClaudeApiAuthOutcome, CredentialBalanceChange } from './host.ts';

export { contextMakeup } from './context-makeup.ts';
export { contextUsage as claudeContextUsage } from './adapters/claude/view.ts';
export { inspectEvents, inspectText, inspectToolCopy, segment } from './inspect.ts';
export { mcpServer } from './context.ts';

export { watchWrites, rowRules, freezeRead, type WriteWatch, type WriteRule } from './writes.ts';
