import { createContext, useContext, useEffect } from 'react';
import { warmRecent } from './coordinator-prefetch.ts';
import { recorder } from './runtime.ts';
import { operations } from '@/lib/page-operations.ts';

export const WarmPages = createContext<((id: string, search: string) => void) | undefined>(undefined);

/**
 * A page says that it now draws what it read rather than a stand-in: the traffic recorder, while it is on, takes the
 * first for how long the page took to open (lib/page-timing.ts).
 */
export function useContentShown(shown: boolean, coordinator?: string): void {
  const draw = useContext(WarmPages);
  useEffect(() => {
    if (!shown) return;
    recorder.contentDrawn();
    operations.drawn('opening');
    if (coordinator) operations.drawn('coordinator', coordinator);
    return warmRecent(coordinator, draw);
  }, [shown, coordinator, draw]);
}
