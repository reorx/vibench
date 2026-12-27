import type { ClaudeProvider } from '@vibench/http';
import { parseQuota } from './quota.ts';
import type { EventOf, SessionEvent } from '../../runner.ts';
import {
  MAX_TOOL_RESULT_CHARS,
  type ContextUsagePatch,
  type DerivedView,
  type ViewContext,
  type ItemData,
  type ToolCallState,
  type ToolResult,
  type TurnOutcome,
} from '../../items.ts';
import { readRequest } from './requests.ts';
import type { FileTraces } from '../interface.ts';
import { commandLine, oneLine } from '../summary.ts';
export function deriveView(event: SessionEvent, context: ViewContext): DerivedView {
  const view: DerivedView = { items: [], toolResults: [], cancelledRequests: [], detachedRequests: [] };
  switch (event.name) {
    case 'session.started':
      view.items.push({ data: startedItem(event, context) });
      break;
    case 'session.message':
      addMessage(view, event.payload.message, context);
      break;
    case 'session.request': {
      const { requestId, toolUseId } = event.payload;
      view.items.push({ requestId, ...defined({ toolUseId }), data: requestItem(event) });
      break;
    }
    case 'session.request_cancelled': {
      const { requestId, reason } = event.payload;
      // The dispatcher shutting down is not the user's or claude's doing: the question stands.
      (reason === 'shutdown' || reason === 'halted' ? view.detachedRequests : view.cancelledRequests).push(requestId);
      break;
    }
    case 'session.ended':
      view.items.push({ data: endedItem(event) });
      break;
  }
  if (event.name === 'session.started') view.observedModel = event.payload.model;
  if (event.name === 'session.message') {
    const message = event.payload.message;
    const quota = parseQuota(event);
    if (context.provider !== 'api' && quota.rateLimit) view.rateLimit = quota.rateLimit;
    if (message.type === 'assistant' && message.error === 'billing_error') view.billingError = true;
    if (isTurnEnd(message)) view.turnActive = false;
    else if (isMainAssistantMessage(message)) view.turnActive = true;
    view.backgroundTasks = backgroundTaskCount(message);
    const usage = contextUsage(message);
    if (usage) view.contextUsage = usage;
    if (message.type === 'system' && message.subtype === 'init') {
      const source = message.apiKeySource;
      if (typeof source === 'string' && AUTH_SOURCES.has(source)) {
        view.authSource = source;
        const { provider } = context;
        if (provider && source !== context.authSource && authMismatch(provider, source))
          view.items.push({ data: { kind: 'auth_mismatch', provider, authSource: source } });
      }
      view.observedModel = typeof message.model === 'string' ? message.model : undefined;
      view.startedInfo = defined({
        model: view.observedModel,
        permissionMode: typeof message.permissionMode === 'string' ? message.permissionMode : undefined,
      });
    }
  }
  return view;
}

function startedItem(event: EventOf<'session.started'>, context: ViewContext): ItemData {
  const { model } = event.payload;
  return { kind: 'session_started', resumed: context.resumed, ...defined({ model }) };
}

function requestItem(event: EventOf<'session.request'>): ItemData {
  const { requestId, name: toolName, input } = event.payload;
  return { kind: 'request', requestId, toolName, state: 'pending', input, request: readRequest(toolName, input) };
}

function endedItem(event: EventOf<'session.ended'>): ItemData {
  const { reason, exitCode, error } = event.payload;
  // The dispatcher shut down or was killed: shown like a session the dispatcher came back without.
  if (reason === 'halted') return { kind: 'session_interrupted', reason };
  if (reason === 'shutdown' || reason === 'lost') return { kind: 'session_interrupted' };
  return {
    kind: 'session_ended',
    reason,
    ...defined({
      exitCode,
      errorText: error?.detail ?? error?.message,
      errorMessage: error?.message,
      errorDetail: error?.detail,
    }),
  };
}

// ---- claude messages ----
// The format is claude's stream-json output. Nothing about it is guaranteed by the protocol,
// so every field is checked before use and anything unknown is skipped.

const AUTH_SOURCES = new Set([
  'none',
  'apiKeyHelper',
  'ANTHROPIC_API_KEY',
  '/login managed key',
  'user',
  'project',
  'org',
  'temporary',
  'oauth',
]);

export function authMismatch(provider: ClaudeProvider | null, source: string | null): boolean {
  if (!source || !provider) return false;
  return provider === 'api' ? source !== 'apiKeyHelper' : source !== 'none' && source !== 'oauth';
}

type Json = Record<string, unknown>;

function addMessage(view: DerivedView, message: Json, context: ViewContext): void {
  if (message.type === 'result') {
    if (!isOwnEmptyTurn(message)) view.items.push({ data: turnEndItem(message, context) });
    return;
  }
  if (message.type === 'conversation_reset') {
    view.items.push({ data: { kind: 'context_cleared' } });
    return;
  }
  // Messages from inside a sub agent are left out. The Task tool call that started it is shown.
  if (typeof message.parent_tool_use_id === 'string') return;
  if (message.type === 'system' && message.subtype === 'status') {
    if (message.status === 'compacting') view.compaction = { state: 'running' };
    if (message.compact_result === 'failed')
      view.compaction = { state: 'failed', error: typeof message.compact_error === 'string' ? message.compact_error : undefined };
  }
  if (message.type === 'system' && message.subtype === 'compact_boundary') {
    const meta = isObject(message.compact_metadata) ? message.compact_metadata : {};
    view.compaction = {
      state: 'done', trigger: meta.trigger === 'manual' || meta.trigger === 'auto' ? meta.trigger : null,
      preTokens: numberOrUndefined(meta.pre_tokens) ?? null, postTokens: numberOrUndefined(meta.post_tokens) ?? null,
      durationMs: numberOrUndefined(meta.duration_ms) ?? null,
    };
  }
  if (message.type === 'user' && message.isSynthetic === true && isObject(message.message)) {
    const content = message.message.content;
    const summary = typeof content === 'string' ? content
      : contentBlocks(message).flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n');
    if (summary) view.compaction = { state: 'summary', text: summary };
  }
  if (context.compacting && message.type === 'assistant' && isObject(message.message) && message.message.model === SYNTHETIC_MODEL) return;
  if (message.type === 'assistant') addAssistantBlocks(view, contentBlocks(message));
  if (message.type === 'user') addToolResults(view, contentBlocks(message), context);
}

function contentBlocks(message: Json): Json[] {
  const inner = message.message;
  if (!isObject(inner) || !Array.isArray(inner.content)) return [];
  return inner.content.filter(isObject);
}

function addAssistantBlocks(view: DerivedView, blocks: Json[]): void {
  for (const block of blocks) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
      view.items.push({ data: { kind: 'assistant_text', text: block.text } });
    }
    if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
      const input = isObject(block.input) ? block.input : {};
      view.items.push({
        toolUseId: block.id,
        data: {
          kind: 'tool_call',
          toolUseId: block.id,
          name: block.name,
          summary: summarizeToolCall(block.name, input),
          state: 'running',
        },
        detail: { input },
      });
    }
  }
}

function addToolResults(view: DerivedView, blocks: Json[], context: ViewContext): void {
  for (const block of blocks) {
    if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
    view.toolResults.push({
      toolUseId: block.tool_use_id,
      state: toolCallState(block, context),
      result: toolResult(block.content),
    });
  }
}

/**
 * A tool that is running when the user interrupts gets an error result from claude ("The user
 * doesn't want to proceed with this tool use", measured with Claude Code 2.1.283). The tool did
 * not fail, it was stopped: the same reasoning as for the result that ends the interrupted turn.
 */
function toolCallState(block: Json, context: ViewContext): ToolCallState {
  if (block.is_error !== true) return 'done';
  return context.interruptPending ? 'unfinished' : 'error';
}

function toolResult(content: unknown): ToolResult {
  const text = toolResultText(content);
  if (text.length <= MAX_TOOL_RESULT_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_TOOL_RESULT_CHARS), truncated: true };
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(isObject)
    .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : `[${block.type}]`))
    .join('\n');
}

function turnEndItem(message: Json, context: ViewContext): ItemData {
  const subtype = typeof message.subtype === 'string' ? message.subtype : 'unknown';
  const outcome = turnOutcome(message, subtype, context);
  return {
    kind: 'turn_end',
    outcome,
    subtype,
    ...defined({
      durationMs: numberOrUndefined(message.duration_ms),
      numTurns: numberOrUndefined(message.num_turns),
      errorText: outcome === 'error' || outcome === 'usage_limit' ? turnErrorText(message) : undefined,
    }),
  };
}

export const USAGE_LIMIT_PREFIXES = ["You've hit your", "You've reached your"] as const;

function turnOutcome(message: Json, subtype: string, context: ViewContext): TurnOutcome {
  // A turn the user interrupted ends with error_during_execution. That is not an error.
  if (subtype === 'error_during_execution' && context.interruptPending) return 'interrupted';
  if (
    message.api_error === 'usage_limit_reached' ||
    (message.api_error === undefined &&
      message.is_error === true &&
      typeof message.result === 'string' &&
      USAGE_LIMIT_PREFIXES.some((prefix) => (message.result as string).startsWith(prefix)))
  )
    return context.provider === 'api' ? 'error' : 'usage_limit';
  if (subtype === 'success' && message.is_error !== true) return 'completed';
  return 'error';
}

function turnErrorText(message: Json): string | undefined {
  if (typeof message.result === 'string' && message.result !== '') return message.result;
  if (Array.isArray(message.errors)) return message.errors.map(String).join('\n');
  return undefined;
}

/** True when the message says that a turn has ended, an empty one of claude's own too: claude is not at work after it. */
export function isTurnEnd(message: Json): boolean {
  return message.type === 'result';
}

/**
 * The result of a turn claude opened itself because a background task ended, and closed at once: the model was not
 * asked, nothing was said, no input handled (claude-code-behavior.md D7, L2). It is no turn of the session's: it has no
 * turn_end, so nothing is counted, handed over or attributed to it. The results of /compact and /clear are as empty,
 * but they list their input.
 */
function isOwnEmptyTurn(message: Json): boolean {
  return (
    message.subtype === 'success' &&
    message.is_error !== true &&
    message.num_turns === 0 &&
    message.result === '' &&
    !(Array.isArray(message.user_message_uuids) && message.user_message_uuids.length > 0) &&
    isObject(message.origin) &&
    message.origin.kind === 'task-notification'
  );
}

/** True when the message shows that claude itself is working in the main conversation. */
export function isMainAssistantMessage(message: Json): boolean {
  return (
    message.type === 'assistant' &&
    message.api_error !== 'usage_limit_reached' &&
    typeof message.parent_tool_use_id !== 'string'
  );
}

/**
 * Number of background tasks that are working, if the message reports them, undefined otherwise.
 * The message lists every live task. Ambient ones (e.g. watchers) are not activity, says the SDK.
 */
export function backgroundTaskCount(message: Json): number | undefined {
  return listedTasks(message)?.length;
}

export function listedTasks(message: Json): unknown[] | undefined {
  if (message.type !== 'system' || message.subtype !== 'background_tasks_changed') return undefined;
  if (!Array.isArray(message.tasks)) return undefined;
  return message.tasks.filter((task) => !(isObject(task) && task.ambient === true));
}

// ---- context usage ----
// What claude reports of its context (kb/docs/claude-code-behavior.md, M1–M6).

/** The model of an assistant message claude made itself, e.g. an API error's: no call was made. */
const SYNTHETIC_MODEL = '<synthetic>';

/**
 * A main loop call's tokens and model; a result's window of each model; null after a compaction
 * or /clear, until the next call. compact_boundary's post_tokens leaves out the system prompt and
 * the tools, so it is not used.
 */
export function contextUsage(message: Json): ContextUsagePatch | undefined {
  // A sub agent's calls are about its own context.
  if (typeof message.parent_tool_use_id === 'string') return undefined;
  if (message.type === 'assistant') return callUsage(message.message);
  if (message.type === 'result') return modelWindows(message.modelUsage);
  if (message.type === 'system' && message.subtype === 'compact_boundary') return { usedTokens: null };
  if (message.type === 'conversation_reset') return { usedTokens: null };
  return undefined;
}

/** In the context: the input, cache writes and cache reads of the call, without its output, as the status line counts it. */
function callUsage(inner: unknown): ContextUsagePatch | undefined {
  if (!isObject(inner) || !isObject(inner.usage)) return undefined;
  if (typeof inner.model !== 'string' || inner.model === SYNTHETIC_MODEL) return undefined;
  const { input_tokens: input, cache_creation_input_tokens: written, cache_read_input_tokens: read } = inner.usage;
  if (!isCount(input)) return undefined;
  const usedTokens = input + (isCount(written) ? written : 0) + (isCount(read) ? read : 0);
  const cache = inner.usage.cache_creation;
  const ttl = isObject(cache) && isCount(cache.ephemeral_1h_input_tokens) && cache.ephemeral_1h_input_tokens > 0 ? 60
    : isObject(cache) && isCount(cache.ephemeral_5m_input_tokens) && cache.ephemeral_5m_input_tokens > 0 ? 5 : undefined;
  return usedTokens > 0 ? { usedTokens, model: inner.model, ...defined({cacheTtlMinutes: ttl}) } : undefined;
}

/** modelUsage covers the whole session, sub agents' models too; it is {} in the turn of a /clear. */
function modelWindows(modelUsage: unknown): ContextUsagePatch | undefined {
  if (!isObject(modelUsage)) return undefined;
  const windows: NonNullable<ContextUsagePatch['windows']> = {};
  for (const [model, usage] of Object.entries(modelUsage)) {
    if (!isObject(usage) || !isCount(usage.contextWindow) || usage.contextWindow === 0) continue;
    const canonicalModel = typeof usage.canonicalModel === 'string' ? usage.canonicalModel : undefined;
    windows[model] = { contextWindow: usage.contextWindow, ...defined({ canonicalModel }) };
  }
  return Object.keys(windows).length > 0 ? { windows } : undefined;
}

// ---- tool call summary ----

/** The parameter that says the most about a call, per tool. */
const KEY_PARAMETER: Record<string, string> = {
  Read: 'file_path',
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
  Bash: 'command',
  Grep: 'pattern',
  Glob: 'pattern',
  WebFetch: 'url',
  WebSearch: 'query',
  Task: 'description',
  Agent: 'description',
  Skill: 'skill',
};

/** The parameter holding the file a tool writes or edits. */
const WRITTEN_FILE: Record<string, string> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};

/** The file a writing tool wrote, the command Bash ran, and the file Read opened. */
export function fileTraces(name: string, input: Record<string, unknown>): FileTraces {
  const key = WRITTEN_FILE[name];
  const path = key === undefined ? undefined : input[key];
  return {
    paths: typeof path === 'string' ? [path] : [],
    commands: name === 'Bash' && typeof input.command === 'string' ? [input.command] : [],
    opened: name === 'Read' && typeof input.file_path === 'string' ? [input.file_path] : [],
  };
}

export function summarizeToolCall(name: string, input: Record<string, unknown>): string {
  const key = KEY_PARAMETER[name];
  const value = key !== undefined && typeof input[key] === 'string' ? input[key] : firstString(input);
  return name === 'Bash' ? commandLine(value ?? '') : oneLine(value ?? '');
}

function firstString(input: Record<string, unknown>): string | undefined {
  return Object.values(input).find((value): value is string => typeof value === 'string');
}

// ---- helpers ----

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/** Drops keys whose value is undefined, so that stored JSON and test expectations stay clean. */
function defined<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}
