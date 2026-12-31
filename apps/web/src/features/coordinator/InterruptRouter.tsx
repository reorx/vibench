import { createContext, useContext, useRef } from 'react';
import type { CoordinatorDetail } from '../../lib/api/types.ts';
import { canCancel, silentReview, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import { RetryLine } from './RetryLine.tsx';

// The user stops the turn the Router is on (kb/plans/2026-12-23-router-interrupt/index.md): 「打断」 where the page says
// it is at work, 「立刻发送」 under words that wait for that turn to end. Both ask for the same.

export interface RouterInterrupting {
  /** Asked for, and the turn has not ended yet. */
  stopping: boolean;
  interrupt: () => Promise<unknown>;
}

/** Null while there is no turn to stop: the Router is idle, waits or stopped, or the Coordinator ended. */
export const InterruptRouter = createContext<RouterInterrupting | null>(null);

function useInterrupt() {
  const router = useContext(InterruptRouter);
  // `stopping` arrives on the next render. Claim the click synchronously.
  const claimed = useRef(false);
  if (!router || router.stopping) return null;
  return () => {
    if (claimed.current) return;
    claimed.current = true;
    void router.interrupt().finally(() => {
      claimed.current = false;
    });
  };
}

const useStopping = () => useContext(InterruptRouter)?.stopping === true;

function InterruptButton() {
  const interrupt = useInterrupt();
  return interrupt ? (
    <button type="button" className="rt-int" onClick={interrupt}>
      <span className="wk-int">打断</span>
    </button>
  ) : null;
}

/** The last line of the block the Router is on. */
export function RouterAtWork({ router }: { router: Pick<CoordinatorDetail['router'], 'retrying' | 'session'> }) {
  const stopping = useStopping();
  return (
    <div className="th-row th-live" role="status">
      <span className="dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {stopping ? (
        <span>正在停下</span>
      ) : router.retrying ? (
        <RetryLine retry={router.retrying} agent={router.session?.choice.agent} />
      ) : (
        <span>处理中</span>
      )}
      <InterruptButton />
    </div>
  );
}

/** In the card of a Recap or an Overview while the Router writes it, in place of the block's last line. */
export function CardAtWork({ words }: { words: string }) {
  const stopping = useStopping();
  return (
    <div className="rc-wait">
      <p role="status">
        {stopping ? '正在停下' : words}
        {stopping ? null : <span>写好了就显示在这里</span>}
      </p>
      <InterruptButton />
    </div>
  );
}

/** Under the user's words that wait for the Router: all that waits goes, whichever it is pressed under. */
export function SendNowButton({ entry }: { entry: ThreadEntry }) {
  const interrupt = useInterrupt();
  if (!interrupt || !canCancel(entry) || silentReview(entry)) return null;
  if (entry.to !== null && entry.to !== 'router') return null;
  return (
    <button type="button" className="ub-cancel" onClick={interrupt}>
      立刻发送
    </button>
  );
}
