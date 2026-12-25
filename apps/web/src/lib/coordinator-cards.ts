import type { CoordinatorCard } from './api/types.ts';
import { plainHit } from './coordinator-search.ts';
import { clockOn } from './format.ts';

// The cards of the commands, Recap and Overview, as a list and as something to go to
// (kb/plans/2026-12-25-recap-overview-panel/index.md): how each reads in the window's history, and which of them
// stand open in the Thread.

export interface CardRow {
  seq: number;
  /** 「14:06」, 「昨天 22:15」, 「12月22日 18:40」, as its card in the Thread says it. */
  time: string;
  /** What it says in short, without the Markdown marks. */
  text: string;
}

export function cardRow({ seq, at, headline }: CoordinatorCard, now: Date): CardRow {
  return { seq, time: clockOn(at, now), text: plainHit(headline, []).text };
}

/** An older card in the Thread: open or folded, and the last jump (its token) that led to it, null for none. */
export interface CardFold {
  open: boolean;
  jump: number | null;
}

/**
 * A card a jump leads to opens; folded by hand it stays so until the next jump to it. `jump`: null while the last
 * one led elsewhere, which leaves the card as it was.
 */
export function cardFold(held: CardFold, jump: number | null): CardFold {
  return jump === null || jump === held.jump ? held : { open: true, jump };
}
