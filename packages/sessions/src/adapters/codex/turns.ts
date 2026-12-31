import type { TurnReader } from '../interface.ts';

// turn/completed has only a summary. Collect echoes for each live main thread, deduplicating
// item/started and item/completed. A resume starts a new run and never inherits pending inputs.
const runs = new Map<string, { thread: string; turns: Map<string, Set<string>> }>();
// Ingest reads the same event twice, for delivery and again for attribution.
const completed = new WeakMap<object, string[]>();

export const codexTurnReader: TurnReader = {
  mcpServer({ name, detail }) {
    if (name !== 'mcpToolCall' || !isRecord(detail) || !isRecord(detail.input)) return undefined;
    return typeof detail.input.server === 'string' ? detail.input.server : undefined;
  },
  inputIds(event) {
    const empty = { mentioned: [], inHistory: [] };
    const id = event.sessionId;
    if (event.name === 'session.started') runs.set(id, { thread: event.payload.agentSessionId, turns: new Map() });
    if (event.name === 'session.ended') runs.delete(id);
    const run = runs.get(id);
    if (!run || event.name !== 'session.message') return empty;
    const { method, params } = event.payload.message;
    if (!isRecord(params) || params.threadId !== run.thread) return empty;
    const { turnId, item, turn } = params;
    if (
      (method === 'item/started' || method === 'item/completed') &&
      typeof turnId === 'string' &&
      isRecord(item) &&
      item.type === 'userMessage' &&
      typeof item.clientId === 'string' &&
      item.clientId
    ) {
      const ids = run.turns.get(turnId) ?? new Set<string>();
      ids.add(item.clientId);
      run.turns.set(turnId, ids);
      // Codex records the completed UserMessage with this client_id in its history.
      // The start proves delivery, but a restart may still lose the input.
      const recorded = method === 'item/completed' && turnId.length > 0;
      return { mentioned: [item.clientId], inHistory: recorded ? [item.clientId] : [] };
    }
    if (method === 'turn/completed' && isRecord(turn) && typeof turn.id === 'string') {
      const ids = run.turns.get(turn.id);
      if (ids) {
        completed.set(event, [...ids]);
        run.turns.delete(turn.id);
      }
      const handled = completed.get(event);
      if (handled) return { ...empty, handled };
    }
    return empty;
  },
  reply(event, agentSessionId) {
    if (event.name !== 'session.message') return undefined;
    const { method, params } = event.payload.message;
    if (method !== 'item/completed' || !isRecord(params) || !isRecord(params.item)) return undefined;
    // Child threads (subagents) answer their own turns; only the session's thread counts.
    if (params.threadId !== undefined && params.threadId !== agentSessionId) return undefined;
    const { type, text, phase } = params.item;
    if (type !== 'agentMessage' || typeof text !== 'string') return undefined;
    // commentary is talk along the way; a Codex that marks no phase gives its last agentMessage.
    if (phase !== undefined && phase !== null && phase !== 'final_answer') return undefined;
    return { text, final: phase === 'final_answer' };
  },
  mcpServers() {
    return undefined;
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
