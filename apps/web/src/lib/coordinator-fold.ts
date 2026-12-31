import type { ThreadRestart } from './coordinator-restart.ts';
import {
  type ActionRow,
  asksQuestion,
  asksReview,
  type DrawnPiece,
  type ThreadCancelled,
  type ThreadGap,
  type ThreadInput,
  type ThreadBetween,
  type ThreadEntry,
} from './coordinator-thread.ts';

// The Thread with its calls folded (kb/docs/coordinator/ui/02-work.md「展开和折叠」): calls next to each
// other become one line where they stood, everything else stays and keeps them apart. Grouping only: which
// lines are open is the page's (features/coordinator/CallFold.tsx).

/** Calls next to each other, drawn as one line. One seq is one call, however many share a row. */
export interface CallFold<Row> {
  kind: 'calls';
  /** The Worker who made them all; null for the Router. */
  worker: string | null;
  rows: Row[];
  seqs: number[];
  /** When the first of them was made: the line's time. */
  at: string;
}

/** Whether a row of the Router's actions is calls. A new kind has to say. */
const CALLS: Record<ActionRow['kind'], boolean> = {
  open_worker: true,
  message_worker: true,
  archive_worker: true,
  issue: true,
  tools: true,
  question: false,
  review: false,
  broadcast: false,
};

export function isFold<Row>(row: Row | CallFold<Row>): row is CallFold<Row> {
  return typeof row === 'object' && row !== null && 'kind' in row && row.kind === 'calls';
}

/** `callsOf`: the calls a row stands for and whose they are; null for a row that stays. */
function fold<Row>(
  rows: readonly Row[],
  callsOf: (row: Row) => { worker: string | null; seqs: number[]; at: string } | null,
): (Row | CallFold<Row>)[] {
  const out: (Row | CallFold<Row>)[] = [];
  for (const row of rows) {
    const calls = callsOf(row);
    const last = out.at(-1);
    if (!calls) out.push(row);
    else if (last !== undefined && isFold(last) && last.worker === calls.worker) {
      last.rows.push(row);
      last.seqs.push(...calls.seqs);
    } else out.push({ kind: 'calls', worker: calls.worker, rows: [row], seqs: [...calls.seqs], at: calls.at });
  }
  return out;
}

/** What the Router did in a block. */
export function foldActions(rows: readonly ActionRow[]): (ActionRow | CallFold<ActionRow>)[] {
  return fold(rows, (row) => {
    if (!CALLS[row.kind]) return null;
    const entries = row.kind === 'tools' ? row.entries : [row.entry];
    return { worker: null, seqs: entries.map((entry) => entry.seq), at: entries[0]!.at };
  });
}

/** What a Worker did in a turn, above the line of its reply. */
export function foldWrites(writes: readonly ThreadEntry[]): CallFold<ThreadEntry> | null {
  return writes.length > 0
    ? {
        kind: 'calls',
        worker: writes[0]!.from,
        rows: [...writes],
        seqs: writes.map((entry) => entry.seq),
        at: writes[0]!.at,
      }
    : null;
}

/** The calls that belong to no block, among the pieces of the Thread. */
export function foldPieces(pieces: readonly DrawnPiece[]): (DrawnPiece | CallFold<DrawnPiece>)[] {
  return fold(pieces, (piece) =>
    piece.kind === 'between' && isCall(piece)
      ? {
          worker: piece.entry.kind === 'worker.call' ? piece.entry.from : null,
          seqs: [piece.entry.seq],
          at: piece.entry.at,
        }
      : null,
  );
}

function isCall({ entry }: ThreadBetween): boolean {
  return entry.kind === 'worker.call' || (entry.kind === 'router.call' && !asksQuestion(entry) && !asksReview(entry));
}

export function foldWords(calls: number): string {
  return `进行了 ${calls} 次调用`;
}

export type PeerMessage = Extract<ThreadInput, { kind: 'worker.message' }> & { to: string };
export function isPeerMessage(entry: ThreadEntry): entry is PeerMessage {
  return entry.kind === 'worker.message' && entry.to !== null && entry.to !== 'router';
}

type InputRow = ThreadInput | ThreadCancelled | ThreadGap | ThreadRestart;
export interface PeerGroup {
  kind: 'peers';
  entries: PeerMessage[];
}

export function peerRuns(rows: readonly InputRow[]): (InputRow | PeerGroup)[] {
  const result: (InputRow | PeerGroup)[] = [];
  for (const row of rows) {
    const last = result.at(-1);
    if (!('seq' in row) || !isPeerMessage(row)) result.push(row);
    else if (last?.kind === 'peers') last.entries.push(row);
    else result.push({ kind: 'peers', entries: [row] });
  }
  return result;
}

const PEERS_SHOWN = 8;
export const PEERS_KEPT = 3;

export function splitRun(entries: PeerMessage[], keptFrom?: number) {
  const start = entries.length <= PEERS_SHOWN ? entries.length : PEERS_KEPT;
  const keep = entries.findIndex((entry) => entry.seq === keptFrom);
  const end = Math.max(start, Math.min(entries.length - PEERS_KEPT, keep < 0 ? entries.length : keep));
  return { head: entries.slice(0, start), middle: entries.slice(start, end), tail: entries.slice(end) };
}
