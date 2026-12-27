import { readRequest } from './requests.ts';
import type { SessionEvent } from '../../runner.ts';
import {
  MAX_TOOL_RESULT_CHARS,
  type ContextUsagePatch,
  type DerivedView,
  type ItemData,
  type ToolResult,
  type ToolResultPatch,
  type ViewContext,
} from '../../items.ts';
import type { FileTraces } from '../interface.ts';
import { commandLine, oneLine } from '../summary.ts';

// The session/update messages of agy that the view reads, and the Dispatcher's own vibench/* ones: agy says
// neither when a turn begins nor when it ends (apps/dispatcher/src/agents/agy/turns.ts). The Dispatcher has put
// the pieces of a text together and left out what is not read here (updates.ts next to it).
type Json = Record<string, unknown>;

/** The file edit_file or write_file changed, the command run_command ran, and the file read_file opened. */
export function fileTraces(name: string, input: Record<string, unknown>): FileTraces {
  const edits = name === 'edit_file' || name === 'write_file';
  return {
    paths: edits && typeof input.Path === 'string' ? [input.Path] : [],
    commands: name === 'run_command' && typeof input.CommandLine === 'string' ? [input.CommandLine] : [],
    opened: name === 'read_file' && typeof input.Path === 'string' ? [input.Path] : [],
  };
}

export function deriveView(event: SessionEvent, context: ViewContext): DerivedView {
  const view: DerivedView = { items: [], toolResults: [], cancelledRequests: [], detachedRequests: [] };
  switch (event.name) {
    case 'session.started': {
      const { model } = event.payload;
      view.observedModel = model;
      view.items.push({
        data: { kind: 'session_started', resumed: context.resumed, ...(model ? { model } : {}) },
      });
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
    case 'session.request_cancelled':
      (event.payload.reason === 'shutdown' ? view.detachedRequests : view.cancelledRequests).push(
        event.payload.requestId,
      );
      break;
    case 'session.request': {
      const { requestId, toolUseId, name, input } = event.payload;
      const request = readRequest(name, input);
      view.items.push({
        requestId,
        toolUseId,
        data: { kind: 'request', requestId, toolName: name, input, request, state: 'pending' },
      });
      if (request.kind === 'other')
        view.items.push({ data: { kind: 'assistant_text', text: '[请求未获支持] ' + request.unsupportedReason } });
      break;
    }
    case 'session.message': {
      const { method, params } = event.payload.message;
      if (!isRecord(params)) break;
      if (method === 'session/update' && isRecord(params.update)) updateView(view, params.update, context);
      if (method === 'vibench/turnStarted') turnStarted(view, params, context);
      if (method === 'vibench/turnEnded') turnEnded(view, params);
      if (isCompaction(method)) {
        view.compaction = { state: 'done', key: String(params.turnId) };
        // The last number agy gave is the compaction's own call: what is left is known at the next one.
        view.contextUsage = { usedTokens: null };
      }
      break;
    }
  }
  return view;
}

function turnStarted(view: DerivedView, params: Json, context: ViewContext): void {
  view.turnActive = true;
  if (context.compacting) view.compaction = { state: 'running', key: String(params.turnId) };
}

function turnEnded(view: DerivedView, params: Json): void {
  const error = isRecord(params.error) ? params.error : undefined;
  const reason = typeof params.stopReason === 'string' ? params.stopReason : undefined;
  const outcome = turnOutcome(error !== undefined, reason, params.interrupted === true);
  view.turnActive = false;
  view.completedTurn = { id: String(params.turnId), successful: outcome === 'completed' };
  view.items.push({
    data: {
      kind: 'turn_end',
      outcome,
      subtype: reason ?? (error ? 'error' : 'unknown'),
      ...(typeof error?.message === 'string' ? { errorText: error.message } : {}),
    },
  });
}

/** An interrupt may come too late: a turn that came to its end by itself is completed. */
function turnOutcome(
  failed: boolean,
  reason: string | undefined,
  interrupted: boolean,
): Extract<ItemData, { kind: 'turn_end' }>['outcome'] {
  if (failed) return 'error';
  if (reason === 'end_turn') return 'completed';
  return interrupted && reason === 'cancelled' ? 'interrupted' : 'error';
}

function updateView(view: DerivedView, update: Json, context: ViewContext): void {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const text = textOf(update.content);
      if (text) view.items.push({ data: { kind: 'assistant_text', text } });
      return;
    }
    case 'tool_call': {
      const call = asMcpCall(update, context.mcpServers);
      const { toolCallId, name } = call;
      if (typeof toolCallId !== 'string' || typeof name !== 'string') return;
      view.items.push({
        toolUseId: toolCallId,
        data: { kind: 'tool_call', toolUseId: toolCallId, name, summary: toolSummary(call), state: 'running' },
        detail: { input: inputOf(call) },
      });
      // Fast tools can send their final status and output in this frame alone.
      if (update.status === 'completed' || update.status === 'failed') finishTool(view, update, context);
      return;
    }
    case 'tool_call_update': {
      finishTool(view, update, context);
      return;
    }
    case 'usage_update':
      view.contextUsage = contextUsage(update);
  }
}

function finishTool(view: DerivedView, update: Json, context: ViewContext): void {
  const { name, status, toolCallId, turnId } = update;
  const { ArtifactMetadata: meta, Content } = inputOf(update);
  if (
    name === 'write_file' &&
    status === 'completed' &&
    typeof toolCallId === 'string' &&
    typeof turnId === 'string' &&
    isRecord(meta) &&
    meta.RequestFeedback === true &&
    meta.UserFacing === true &&
    typeof Content === 'string' &&
    Content.trim()
  )
    view.planCandidate = { id: toolCallId, turnId, text: Content };
  if (typeof update.toolCallId === 'string') view.toolResults.push(toolResult(update.toolCallId, update, context));
}

/** agy opens a session with 0 used, resumed ones too: that says nothing of what is in the context. */
export function contextUsage({ used, size }: Json): ContextUsagePatch | undefined {
  return isPositive(used) && isPositive(size) ? { usedTokens: used, windowTokens: size } : undefined;
}

/** Only the updates that end a call get here. A call may end twice, the output coming with the second (measured). */
function toolResult(toolUseId: string, update: Json, context: ViewContext): ToolResultPatch {
  const exitCode = isRecord(update.rawOutput) ? update.rawOutput.exit_code : undefined;
  const failed = update.status === 'failed';
  // agy ends what runs when the user interrupts as failed. It did not fail, it was stopped.
  const state = failed && context.interruptPending ? 'unfinished' : failed || (typeof exitCode === 'number' && exitCode !== 0) ? 'error' : 'done';
  const summary = editSummary(update);
  return { toolUseId, state, result: resultText(update), ...(summary ? { summary } : {}) };
}

function resultText(update: Json): ToolResult {
  const text = outputOf(update);
  return {
    text: text.slice(0, MAX_TOOL_RESULT_CHARS),
    truncated: text.length > MAX_TOOL_RESULT_CHARS || update.truncated === true,
  };
}

/** A string, or a command's { output, exit_code }; an edit's is empty, what it changed is in its content. */
function outputOf({ rawOutput, content }: Json): string {
  if (typeof rawOutput === 'string') return rawOutput;
  if (isRecord(rawOutput) && typeof rawOutput.output === 'string') return rawOutput.output;
  const blocks = (Array.isArray(content) ? content : []).filter(isRecord).filter((block) => block.type === 'content');
  if (blocks.length) return blocks.map((block) => textOf(block.content) ?? `[${typeOf(block.content)}]`).join('\n');
  return isRecord(rawOutput) && Object.keys(rawOutput).length ? JSON.stringify(rawOutput) : '';
}

/** Eager tools use a flat name. Prefer the longest registered prefix, since both names may contain underscores. */
function asMcpCall(update: Json, servers: ViewContext['mcpServers']): Json {
  const name = update.name;
  if (typeof name !== 'string' || !name.startsWith('mcp_') || !servers) return update;
  let server = '';
  for (const candidate of servers) {
    const prefix = 'mcp_' + candidate.name + '_';
    if (candidate.name.length > server.length && name.startsWith(prefix) && name.length > prefix.length)
      server = candidate.name;
  }
  if (!server) return update;
  return {
    ...update,
    name: 'call_mcp_tool',
    rawInput: { ServerName: server, ToolName: name.slice(server.length + 5), Arguments: inputOf(update) },
  };
}

export function isCompaction(method: unknown) {
  return method === 'vibench/compacted';
}

export function toolSummary(update: Json): string {
  const { name, title } = update;
  const input = inputOf(update);
  const said = (typeof title === 'string' && oneLine(title)) || oneLine(String(name));
  if (name === 'run_command') return (typeof input.CommandLine === 'string' && commandLine(input.CommandLine)) || said;
  if (name === 'read_file' || name === 'edit_file' || name === 'write_file') return fileName(input.Path) || said;
  if (name === 'call_mcp_tool' && typeof input.ServerName === 'string' && typeof input.ToolName === 'string')
    return oneLine(`${input.ServerName} ${input.ToolName}`) || said;
  return said;
}

/** The lines an edit changed, which only its end tells. */
function editSummary({ content }: Json): string | undefined {
  const diffs = (Array.isArray(content) ? content : []).filter(isRecord).filter((entry) => entry.type === 'diff');
  const names = [...new Set(diffs.flatMap((diff) => fileName(diff.path) || []))];
  if (!names.length) return undefined;
  const count = (key: string) => diffs.reduce((sum, diff) => sum + (isCount(diff[key]) ? diff[key] : 0), 0);
  const lines = ` +${count('added')} −${count('removed')}`;
  return oneLine(names.join(', '), lines);
}

function fileName(path: unknown): string {
  return typeof path === 'string' ? oneLine(path.split('/').at(-1)!) : '';
}

/** The text of a content block; undefined when it is of another kind. */
function textOf(block: unknown): string | undefined {
  return isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : undefined;
}

const typeOf = (block: unknown) => (isRecord(block) && typeof block.type === 'string' ? block.type : 'unknown');
const inputOf = ({ rawInput }: Json): Json => (isRecord(rawInput) ? rawInput : {});
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isPositive = (value: unknown): value is number => isCount(value) && value > 0;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
