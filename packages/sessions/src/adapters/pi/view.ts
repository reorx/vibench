import type { SessionEvent } from '../../runner.ts';
import {
  MAX_TOOL_RESULT_CHARS,
  type CompactionUpdate,
  type ContextUsagePatch,
  type DerivedView,
  type ItemData,
  type ItemDraft,
  type ToolResult,
  type ToolResultPatch,
  type ViewContext,
} from '../../items.ts';
import type { FileTraces } from '../interface.ts';
import { commandLine, oneLine } from '../summary.ts';

// Pi's events as the driver passes them on, and its own vibench/* ones for where a turn begins and ends
// (apps/dispatcher/src/agents/pi/updates.ts and turns.ts): the thinking, the pieces of a text and the start of a tool
// are left out there. A tool's name is Pi's own; one of an MCP server is mcp__<server>__<tool>, as Claude has it.
type Json = Record<string, unknown>;
type Outcome = Extract<ItemData, { kind: 'turn_end' }>['outcome'];

/** The parameter that says the most about a call. Of any other tool it is the first text. */
const KEY_PARAMETER = new Map(Object.entries({ bash: 'command', read: 'path', edit: 'path', write: 'path' }));

/** The file edit or write changed, the command bash ran, and the file read opened. */
export function fileTraces(name: string, input: Record<string, unknown>): FileTraces {
  const path = typeof input.path === 'string' ? [input.path] : [];
  return {
    paths: name === 'edit' || name === 'write' ? path : [],
    commands: name === 'bash' && typeof input.command === 'string' ? [input.command] : [],
    opened: name === 'read' ? path : [],
  };
}

export function deriveView(event: SessionEvent, context: ViewContext): DerivedView {
  const view: DerivedView = { items: [], toolResults: [], cancelledRequests: [], detachedRequests: [] };
  switch (event.name) {
    case 'session.started': {
      const { model } = event.payload;
      view.observedModel = model;
      view.items.push({ data: { kind: 'session_started', resumed: context.resumed, ...(model ? { model } : {}) } });
      break;
    }
    case 'session.ended': {
      const { reason, exitCode, error } = event.payload;
      view.items.push({
        data: ['lost', 'shutdown'].includes(reason)
          ? { kind: 'session_interrupted' }
          : {
              kind: 'session_ended',
              reason,
              exitCode,
              errorText: error?.detail ?? error?.message,
              ...(error ? { errorMessage: error.message } : {}),
              ...(error?.detail !== undefined ? { errorDetail: error.detail } : {}),
            },
      });
      break;
    }
    case 'session.message':
      addMessage(view, event.payload.message, context);
      break;
  }
  return view;
}

function addMessage(view: DerivedView, message: Json, context: ViewContext): void {
  switch (message.type) {
    case 'vibench/turnStarted':
      view.turnActive = true;
      return;
    case 'vibench/turnEnded':
      turnEnded(view, message);
      return;
    case 'message_end':
      addAnswer(view, message);
      return;
    case 'tool_execution_end':
      if (typeof message.toolCallId === 'string')
        view.toolResults.push(toolResult(message.toolCallId, message, context));
      return;
    case 'auto_retry_start':
      view.retry = { cause: retryCause(message.errorMessage) };
      return;
    case 'auto_retry_end':
      view.retry = null;
      return;
    case 'compaction_start':
      view.compaction = { state: 'running', trigger: triggerOf(message) };
      return;
    case 'compaction_end':
      // One that was broken off gets its words from the end of its turn (compaction.ts).
      if (message.aborted === true) return;
      view.compaction = compactionEnd(message);
      // How much is left is known with the next answer: Pi only estimates it.
      if (view.compaction.state === 'done') view.contextUsage = { usedTokens: null };
  }
}

function turnEnded(view: DerivedView, { turnId, outcome: said, error }: Json): void {
  const outcome: Outcome = said === 'completed' || said === 'interrupted' ? said : 'error';
  const errorText = objectOf(error).message;
  view.turnActive = false;
  view.completedTurn = { id: String(turnId), successful: outcome === 'completed' };
  view.items.push({
    data: {
      kind: 'turn_end',
      outcome,
      subtype: typeof said === 'string' ? said : 'unknown',
      ...(typeof errorText === 'string' ? { errorText } : {}),
    },
  });
}

/** Nothing of a failed answer is shown: Pi asks again without it, and what goes wrong for good is in the turn's end. */
function addAnswer(view: DerivedView, { message, contextWindow }: Json): void {
  const { content, provider, model, stopReason, usage } = objectOf(message);
  view.contextUsage = contextUsage(objectOf(usage).totalTokens, contextWindow);
  if (stopReason === 'error') return;
  view.retry = null;
  if (typeof provider === 'string' && typeof model === 'string') view.observedModel = `${provider}/${model}`;
  for (const part of listOf(content)) {
    if (part.type === 'text' && isText(part.text))
      view.items.push({ data: { kind: 'assistant_text', text: part.text } });
    // Pi does not run the calls of an answer that was broken off.
    if (part.type === 'toolCall' && stopReason !== 'aborted') view.items.push(...toolCall(part));
  }
}

function toolCall({ id, name, arguments: args }: Json): ItemDraft[] {
  if (typeof id !== 'string' || typeof name !== 'string') return [];
  const input = objectOf(args);
  return [
    {
      toolUseId: id,
      data: { kind: 'tool_call', toolUseId: id, name, summary: summaryOf(name, input), state: 'running' },
      detail: { input },
    },
  ];
}

function summaryOf(name: string, input: Json): string {
  const key = KEY_PARAMETER.get(name);
  const value = key === undefined ? Object.values(input).find((entry) => typeof entry === 'string') : input[key];
  if (typeof value !== 'string') return '';
  if (key === 'command') return commandLine(value);
  return oneLine(key === 'path' ? fileName(value) : value);
}

function toolResult(toolUseId: string, message: Json, context: ViewContext): ToolResultPatch {
  const failed = message.isError === true;
  // Pi ends what runs when the user interrupts as failed. It did not fail, it was stopped.
  const state = failed ? (context.interruptPending ? 'unfinished' : 'error') : 'done';
  const summary = changeOf(message.changed);
  return { toolUseId, state, result: resultOf(message), ...(summary ? { summary } : {}) };
}

function resultOf({ content, truncated }: Json): ToolResult {
  const text = listOf(content)
    .map((part) => (typeof part.text === 'string' ? part.text : `[${String(part.type)}]`))
    .join('\n');
  return {
    text: text.slice(0, MAX_TOOL_RESULT_CHARS),
    truncated: text.length > MAX_TOOL_RESULT_CHARS || truncated === true,
  };
}

/** The lines an edit changed, which only its end tells. */
function changeOf(changed: unknown): string | undefined {
  const { path, added, removed } = objectOf(changed);
  if (!isText(path) || !isCount(added) || !isCount(removed)) return undefined;
  return oneLine(fileName(path), ` +${added} −${removed}`);
}

function contextUsage(used: unknown, window: unknown): ContextUsagePatch | undefined {
  if (!isCount(used) || used === 0) return undefined;
  return { usedTokens: used, ...(isCount(window) && window > 0 ? { windowTokens: window } : {}) };
}

function compactionEnd(message: Json): CompactionUpdate {
  const { errorMessage, tokensBefore, tokensAfter } = message;
  const trigger = triggerOf(message);
  if (typeof errorMessage === 'string') return { state: 'failed', trigger, error: errorMessage };
  const count = (tokens: unknown) => (isCount(tokens) ? tokens : null);
  return { state: 'done', trigger, preTokens: count(tokensBefore), postTokens: count(tokensAfter) };
}

/** Pi's own are for the threshold and for an answer that did not fit any more. */
const triggerOf = ({ reason }: Json) => (reason === 'manual' ? 'manual' : 'auto');

/**
 * Why Pi asks the model again. Its providers' errors begin with the HTTP status when there was an answer; without one the
 * words are all there is (Pi goes by them too, pi-ai's utils/retry.js).
 */
function retryCause(error: unknown): 'unreachable' | 'overloaded' | 'error' {
  if (typeof error !== 'string') return 'error';
  const status = /^\d{3}\b/.exec(error)?.[0];
  if (status) return status === '503' || status === '529' ? 'overloaded' : 'error';
  if (/overloaded|busy|high demand|at capacity/i.test(error)) return 'overloaded';
  const unanswered =
    /connection|network|fetch failed|socket|getaddrinfo|ECONN|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|timed? ?out|terminated|other side closed|reset before|ended (?:without|before)/i;
  return unanswered.test(error) ? 'unreachable' : 'error';
}

const fileName = (path: string) => path.split('/').at(-1)!;
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const objectOf = (value: unknown): Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.map(objectOf) : []);
