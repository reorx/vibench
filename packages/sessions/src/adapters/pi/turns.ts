import type { SessionEvent } from '../../runner.ts';
import type { TurnReader } from '../interface.ts';

// What the sessions package reads of Pi's messages besides the items. The driver knows which inputs a turn was made of
// and lists them at its end, so which turn handled an input is never inferred. The reply is the last answer with a text:
// Pi does not mark one. Its MCP servers' status is not reported: a session whose servers of ours are not all connected is
// not opened, and of the user's own Pi says nothing.

export const piTurnReader: TurnReader = {
  mcpServer({ name }) {
    return typeof name === 'string' ? /^mcp__(.+?)__/.exec(name)?.[1] : undefined;
  },
  inputIds(event) {
    const recorded = idsIn(messageOf(event, 'vibench/inputsRecorded'));
    if (recorded) return { mentioned: recorded, inHistory: recorded };
    const handled = idsIn(messageOf(event, 'vibench/turnEnded'));
    return { mentioned: handled ?? [], inHistory: [], ...(handled && { handled }) };
  },
  reply(event) {
    const { content, stopReason } = objectOf(messageOf(event, 'message_end')?.message);
    // Pi asks again without what a failed answer said, and the timeline does not show it.
    if (stopReason === 'error' || !Array.isArray(content)) return undefined;
    const texts = content
      .map(objectOf)
      .flatMap(({ type, text }) => (type === 'text' && typeof text === 'string' && text ? [text] : []));
    return texts.length ? { text: texts.join('\n\n'), final: false } : undefined;
  },
  mcpServers() {
    return undefined;
  },
};

function idsIn(message: Record<string, unknown> | undefined): string[] | undefined {
  if (!Array.isArray(message?.inputIds)) return undefined;
  return message.inputIds.filter((id): id is string => typeof id === 'string');
}

function messageOf(event: SessionEvent, type: string): Record<string, unknown> | undefined {
  if (event.name !== 'session.message' || event.payload.message.type !== type) return undefined;
  return event.payload.message;
}

const objectOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
