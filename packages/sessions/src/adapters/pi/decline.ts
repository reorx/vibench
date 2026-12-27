import type { JsonObject } from '@vibench/protocol';

/** How a dialog of Pi's is cancelled. */
export function piDecline(): JsonObject {
  return { cancelled: true };
}
