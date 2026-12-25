// From one Coordinator to another: how long the page before stays, and when the wait is said in words
// (kb/docs/coordinator/ui/02-work.md「换到另一个 Coordinator」). The routes' side is app/coordinator-switch.ts.

/** The page before stays this long at most, faded, while the next is read. */
export const HOLD_MS = 600;
/** From the press on: how long until the wait is said in words. */
export const WORDS_MS = 2000;

/**
 * Until `ready` settles, either way, for `HOLD_MS` at most, or until the user goes elsewhere. Whether it is there,
 * and was not called off or refused.
 */
export async function holdFor(ready: Promise<unknown>, signal: AbortSignal): Promise<boolean> {
  let end!: (there: boolean) => void;
  const ended = new Promise<boolean>((resolve) => (end = resolve));
  const giveUp = () => end(false);
  const timer = setTimeout(giveUp, HOLD_MS);
  signal.addEventListener('abort', giveUp, { once: true });
  ready.then(() => end(true), giveUp);
  const there = await ended;
  clearTimeout(timer);
  signal.removeEventListener('abort', giveUp);
  return there;
}

/** The address changed on the same Coordinator (a Flag, a Worker, a file): nothing to wait for. */
export function sameCoordinator({
  currentParams,
  nextParams,
}: Record<'currentParams' | 'nextParams', Params>): boolean {
  return currentParams.coordinatorId === nextParams.coordinatorId;
}

type Params = { readonly coordinatorId?: string | undefined };

/** How long from `now` until the wait that began `since` is said in words. */
export const wordsIn = (since: number, now: number): number => Math.max(0, since + WORDS_MS - now);
