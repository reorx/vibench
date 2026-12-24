import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import { updateWatch } from '@/app/runtime.ts';

const AGAIN_MS = 2000;

/** Vibench is being restarted for an update: what does not answer now will. */
export const useRestarting = (): boolean => useSyncExternalStore(updateWatch.watch, () => updateWatch.quiet);

/**
 * For the one read a page cannot open without: when a restart is why it failed, it is read again until it succeeds or
 * fails with nobody restarting. True meanwhile: the page waits, with nothing to press.
 */
export function useThroughRestart({
  failed,
  read,
}: {
  failed: boolean;
  /** Resolves to whether it failed again. */
  read: () => Promise<boolean>;
}): boolean {
  const restarting = useRestarting();
  const [waiting, setWaiting] = useState(false);
  if (failed && restarting && !waiting) setWaiting(true);
  const again = useEffectEvent(async () => {
    const failedAgain = await read();
    if (!failedAgain || !updateWatch.quiet) setWaiting(false);
  });
  useEffect(() => {
    if (!waiting) return;
    if (!restarting) void again();
    const timer = setInterval(() => void again(), AGAIN_MS);
    return () => clearInterval(timer);
  }, [waiting, restarting]);
  return waiting;
}
