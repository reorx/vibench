import { routerInterruptedText } from '@vibench/prompts';
import { entryId } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import type { EntryRow } from '../schema.ts';
import type { RouterInterruptedContent } from '../types.ts';
import { doneCalls, ranInProject } from './attempt.ts';

/**
 * A stopped batch as the Router reads it (router_interrupted). With tx, each call with its tool and what it
 * returned, and whether commands may have run; without (a line of a list, a search), the calls by their entries.
 */
export function interruptedRecordText(entry: EntryRow, tx?: Tx): string {
  const { batch, words, calls, left } = entry.content as unknown as RouterInterruptedContent;
  const known = new Map(tx && doneCalls(tx, entry.coordinatorId, batch).map((call) => [call.seq, call]));
  return routerInterruptedText({
    words: words.map(entryId),
    calls: calls.map((seq) => ({
      id: entryId(seq),
      tool: known.get(seq)?.tool,
      returned: known.get(seq)?.returned,
    })),
    left: left.map(entryId),
    ranCommands: tx !== undefined && ranInProject(tx, entry.coordinatorId, batch),
  });
}
