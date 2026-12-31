import { useEffect, useRef, useState } from 'react';
import { sync } from '@/app/runtime.ts';
import type { DeckAttentionRow } from '@/lib/api/types.ts';
import { reportFailure } from '@/lib/coordinator-error.ts';
import { attentionKey } from '@/lib/deck-work.ts';
import { localId } from '@/lib/local-id.ts';

export type WaitingFlag = Extract<DeckAttentionRow, { kind: 'flag' }>;
interface Shelf {
  row: WaitingFlag;
  index: number;
  /** The Thread's entry that shelved it, once it is written. */
  entry?: number;
  undoing?: boolean;
}

/** Hold the actual row across the push (which can precede the receipt). Never put it back in shared counts. */
export function useShelves(
  rows: readonly DeckAttentionRow[],
  refresh: () => Promise<unknown>,
  forgetWait: (key: string) => void,
) {
  const [held, setHeld] = useState(new Map<string, Shelf>());
  const [failure, setFailure] = useState('');
  const attempts = useRef(new Map<string, string>());
  const put = (key: string, shelf?: Shelf) =>
    setHeld((old) => {
      const next = new Map(old);
      if (shelf) next.set(key, shelf);
      else next.delete(key);
      return next;
    });
  // A new wait for the same Flag supersedes the Undo row, even while it has focus.
  useEffect(() => {
    for (const row of rows) {
      const key = attentionKey(row);
      const shelf = held.get(key);
      if (shelf && shelf.row.since !== row.since) put(key);
    }
  }, [rows, held]);
  const visible = rows.slice();
  for (const [key, { row, index }] of held)
    if (!rows.some((r) => attentionKey(r) === key)) visible.splice(index, 0, row);
  const act = async (row: WaitingFlag) => {
    const key = attentionKey(row);
    const shelf = held.get(key);
    if (shelf && (!shelf.entry || shelf.undoing)) return;
    const index = visible.findIndex((each) => attentionKey(each) === key);
    const attempt = key + ':' + row.since + ':' + (shelf?.entry ?? 'new');
    const sendId = attempts.current.get(attempt) ?? localId();
    attempts.current.set(attempt, sendId);
    setFailure('');
    put(key, shelf ? { ...shelf, undoing: true } : { row, index });
    try {
      if (shelf?.entry) {
        await sync.coordinators.undoShelf(row.coordinatorId, row.n, shelf.entry, sendId);
        // Keep the link and the hovered button mounted until the list has the restored row.
        await refresh();
        put(key);
      } else {
        const entry = await sync.coordinators.send(row.coordinatorId, '', [], {
          shelve: { flag: 'F' + row.n, on: true },
          sendId,
        });
        put(key, { row, index, entry: entry.seq });
      }
      attempts.current.delete(attempt);
    } catch (error) {
      put(key, shelf);
      setFailure(reportFailure(error));
    } finally {
      sync.deck.refresh(row.projectId);
    }
  };
  return {
    visible,
    held,
    act,
    remove: (key: string) => {
      put(key);
      forgetWait(key);
    },
    failure,
  };
}
export type Shelves = ReturnType<typeof useShelves>;
