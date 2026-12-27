// Declining a request these sessions do not take (K12), for a host that has the words as a table
// (D21, kb/plans/2026-12-07-runtime-layering/sessions-on-device.md): the format is the agent's own and
// lives here with the reading of its requests; the words are the server's, since the package writes none.
// A host builds its codexDeclined with codexDeclinedText and its declineRequest with declineResponse.
import type { AgentId, DeclineWords, JsonObject } from '@vibench/protocol';
import type { RequestData } from '../items.ts';
import { agyDecline } from './agy/decline.ts';
import { claudeDecline } from './claude/decline.ts';
import { codexDecline } from './codex/decline.ts';
import type { DeclinedText } from './codex/requests.ts';
import { piDecline } from './pi/decline.ts';

/** The words of a Codex request Vibench cannot answer, from the table: the request's name goes into `{name}`. */
export function codexDeclinedText(words: DeclineWords): DeclinedText {
  // A function as the replacement: a name may hold `$`, which a replacement string reads as its own.
  return (why) =>
    why.kind === 'unsupported_request'
      ? words.codex.unsupported_request.replace('{name}', () => why.name)
      : words.codex[why.kind];
}

/**
 * The response that declines a request. The words: the reason the adapter gave a request it reads as
 * unsupported; otherwise Claude's rejection of a tool use, and for Codex that the request is not supported.
 */
export function declineResponse(words: DeclineWords, agent: AgentId, request: RequestData): JsonObject {
  const unsupported = request.request.kind === 'other' ? request.request.unsupportedReason : undefined;
  if (agent === 'claude') return claudeDecline(unsupported ?? words.claude);
  if (agent === 'agy') return agyDecline();
  if (agent === 'pi') return piDecline();
  const reason = unsupported ?? codexDeclinedText(words)({ kind: 'unsupported_request', name: request.toolName });
  return codexDecline(request, reason);
}
