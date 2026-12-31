import type { DrawnPiece, ThreadEntry } from './coordinator-thread.ts';

// The faint marks between pieces of the Thread (kb/docs/coordinator/ui/02-work.md「时间分隔」): a line where
// the day changes, and a block's start time when it began an hour or more after what came before it on the
// same day. Only the entries read so far count: reading an older page draws them anew.

export interface TimeMark {
  kind: 'day' | 'gap';
  /** When the piece below it began. */
  at: string;
}

const HOUR = 3_600_000;

/** The entries a block holds: its inputs with their writes, the cancelled words, what it did and its reply. */
function blockEntries(piece: DrawnPiece & { kind: 'block' }): ThreadEntry[] {
  return [
    ...piece.inputs.flatMap((input) => [input, ...(input.writes ?? [])]),
    ...(piece.cancelled ?? []),
    ...piece.actions.flatMap((row) => (row.kind === 'tools' ? row.entries : [row.entry])),
    ...(piece.cardCalls ?? []),
    ...[piece.recap, piece.overview].flatMap((card) => (card ? [card.request, card.materials, card.written] : [])),
    ...(piece.reply ? [piece.reply] : []),
  ].filter((entry): entry is ThreadEntry => entry !== null);
}

const times = (entries: readonly ThreadEntry[]) => entries.map((entry) => Date.parse(entry.at));

/**
 * When a piece began and ended, as far as its entries on the page say; null for a gap or a piece with none.
 * A block begins with its earliest input (its earliest entry when none is read).
 */
export function pieceSpan(piece: DrawnPiece): { start: number; end: number } | null {
  if (piece.kind === 'gap') return null;
  if (piece.kind === 'between' || piece.kind === 'talk' || piece.kind === 'aside') {
    const at = Date.parse(piece.entry.at);
    return { start: at, end: at };
  }
  const all =
    piece.kind === 'block'
      ? times(blockEntries(piece))
      : times([...piece.entries, ...('cancelled' in piece ? (piece.cancelled ?? []) : [])]);
  if (all.length === 0) return null;
  const inputs = piece.kind === 'block' ? times([...piece.inputs, ...(piece.cancelled ?? [])]) : all;
  return { start: Math.min(...(inputs.length > 0 ? inputs : all)), end: Math.max(...all) };
}

/**
 * The mark above each piece that has one. The first piece with a time always has a day line; a gap is passed
 * over, the piece after it compared with the one before it.
 */
export function timeMarks(pieces: readonly DrawnPiece[]): Map<DrawnPiece, TimeMark> {
  const marks = new Map<DrawnPiece, TimeMark>();
  let last: number | null = null;
  for (const piece of pieces) {
    const span = pieceSpan(piece);
    if (!span) continue;
    const at = new Date(span.start).toISOString();
    if (last === null || new Date(last).toDateString() !== new Date(span.start).toDateString())
      marks.set(piece, { kind: 'day', at });
    else if (span.start - last >= HOUR) marks.set(piece, { kind: 'gap', at });
    last = span.end;
  }
  return marks;
}
