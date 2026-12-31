import type { AgentEntry } from './api/types.ts';

// The agents and models of a device as the pickers read them (GET /api/devices/:id/agents): the Server answers at
// once with the last check of an agent that could be used, and asks the device again behind it.

/** An older "yes" that is being asked again, as the Server's canGoBy has it: a choice goes by it meanwhile. */
export const beingChecked = (entry: AgentEntry | undefined): boolean => Boolean(entry?.stale && !entry.error);

/** After the slowest usual check, and after the longest one the device waits for (25 s). */
const REREAD_MS = [10_000, 30_000];

/**
 * What a check brought is pushed with the device, but not all of it: Claude API's, a refusal and no answer at all are
 * not. So an answer still being checked is read again, those two times and no more. Returns how to stop.
 */
export function rereadWhileChecked(read: () => void): () => void {
  const timers = REREAD_MS.map((ms) => setTimeout(read, ms));
  return () => timers.forEach(clearTimeout);
}
