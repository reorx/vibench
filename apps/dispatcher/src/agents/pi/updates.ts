// What of Pi's events goes into the session's events (packages/sessions/src/adapters/pi reads it). Every reported message
// is a row of the device store, so what nothing reads is left out: the pieces of a text, the start of a tool, the
// copies of the whole conversation.
import type { JsonObject } from '@vibench/protocol';

/** The longest text of a tool's input or output that is kept. */
const MAX_TOOL_TEXT = 64 * 1024;

/** The model the session was opened with, and how much context it takes. */
export interface OpenedModel {
  id: string;
  contextWindow?: number;
}

export function shownOf(event: JsonObject, model?: OpenedModel): JsonObject | undefined {
  switch (event.type) {
    case 'message_end':
      return assistantMessage(event.message, model);
    case 'tool_execution_end':
      return toolEnd(event);
    case 'auto_retry_start':
    case 'auto_retry_end':
    case 'compaction_start':
      return event;
    case 'compaction_end': {
      // The summary is Pi's business; the entry in its transcript has it.
      const { result, ...said } = event;
      const { tokensBefore, estimatedTokensAfter } = objectOf(result);
      return { ...said, tokensBefore, tokensAfter: estimatedTokensAfter };
    }
  }
  return undefined;
}

function assistantMessage(message: unknown, model?: OpenedModel): JsonObject | undefined {
  const { role, content, provider, model: name, stopReason, errorMessage, usage } = objectOf(message);
  if (role !== 'assistant') return undefined;
  const cut = { any: false };
  const parts = listOf(content).flatMap((part): JsonObject[] => {
    if (part.type === 'text') return [{ type: 'text', text: part.text }];
    if (part.type === 'toolCall')
      return [{ type: 'toolCall', id: part.id, name: part.name, arguments: shorten(part.arguments, cut) }];
    // Thinking: nothing reads it.
    return [];
  });
  const { cost: _cost, ...tokens } = objectOf(usage);
  // Another model answered, an extension's choice: how much it takes is not known.
  const window = `${String(provider)}/${String(name)}` === model?.id ? model?.contextWindow : undefined;
  return {
    type: 'message_end',
    message: {
      role,
      content: parts,
      provider,
      model: name,
      stopReason,
      ...(errorMessage !== undefined && { errorMessage }),
      usage: tokens,
    },
    ...(window !== undefined && { contextWindow: window }),
    ...(cut.any && { truncated: true }),
  };
}

function toolEnd({ type, toolCallId, toolName, isError, durationMs, result }: JsonObject): JsonObject {
  const { content, details } = objectOf(result);
  const cut = { any: false };
  const parts = listOf(content).map((part) =>
    part.type === 'text'
      ? { type: 'text', text: shorten(part.text, cut) }
      : { type: part.type, mimeType: part.mimeType },
  );
  const { patch } = objectOf(details);
  return {
    type,
    toolCallId,
    toolName,
    isError: isError === true,
    durationMs,
    content: parts,
    ...(typeof patch === 'string' && { changed: changeIn(patch) }),
    ...(cut.any && { truncated: true }),
  };
}

/** The file a unified patch is of, named before the first hunk, and how many lines the hunks add and remove. */
export function changeIn(patch: string): { path: string; added: number; removed: number } {
  const lines = patch.split('\n');
  const first = lines.findIndex((line) => line.startsWith('@@'));
  const names = lines.slice(0, Math.max(first, 0));
  const hunks = lines.slice(names.length);
  const count = (sign: string) => hunks.filter((line) => line.startsWith(sign)).length;
  const path = names.find((line) => line.startsWith('+++ '))?.slice(4) ?? '';
  return { path, added: count('+'), removed: count('-') };
}

function shorten(value: unknown, cut: { any: boolean }): unknown {
  if (typeof value === 'string') {
    if (value.length <= MAX_TOOL_TEXT) return value;
    cut.any = true;
    // Not in the middle of a character of two halves.
    return value.slice(0, MAX_TOOL_TEXT).replace(/[\uD800-\uDBFF]$/, '');
  }
  if (Array.isArray(value)) return value.map((entry) => shorten(entry, cut));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shorten(entry, cut)]));
}

const objectOf = (value: unknown): JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
const listOf = (value: unknown): JsonObject[] => (Array.isArray(value) ? value.map(objectOf) : []);
