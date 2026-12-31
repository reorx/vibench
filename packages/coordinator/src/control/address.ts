import { isProgramWorker } from '../components/deputy.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import type { WorkerRow } from '../schema.ts';
import { validName } from '../workers/registry.ts';
import { workerRow } from '../workers/sessions.ts';

// Who the user's words are for (kb/plans/coordinator/coordinator-interactions.md「直通」): the one place
// that tells, so that the page and the bench do not each read the words their own way.

/**
 * The name an @name at the start of the words gives: `@`, a valid Worker name, then whitespace or the end.
 * A name with punctuation right after it (`@search-api：look`) is none.
 */
export function mentionedName(text: string): string | null {
  const head = /^@(\S*)/u.exec(text);
  return head && validName(head[1]!) ? head[1]! : null;
}

/**
 * The Worker the words go to; null: the Router. to given: that Worker, refused when there is none (and the
 * start of the words is not read). Otherwise an @name at the start that is one of this coordinator's
 * Workers, archived or not (the caller refuses an archived one); a name of none goes to the Router, and so does the
 * deputy's, which is only talked with in its own session.
 */
export function addressee(tx: Tx, id: string, text: string, to?: string): WorkerRow | null {
  if (to !== undefined) {
    const worker = workerRow(tx, id, to);
    if (!worker) throw new CoordinatorsError('not_found', `no Worker ${to} in coordinator ${id}`, 'worker_not_found');
    return worker;
  }
  const name = mentionedName(text);
  const worker = name === null ? undefined : workerRow(tx, id, name);
  return worker && !isProgramWorker(worker) ? worker : null;
}
