import { useEffect } from 'react';
import { sync } from '@/app/runtime.ts';
import type { CoordinatorArtifact } from '@/lib/api/types.ts';

/**
 * Tells the server that the viewer shows this version of a file, whatever asked for it: what they have opened is not
 * 「没看过」 any more, and the check of the files passes it over. Not while the page is out of sight, such as a tab opened
 * behind this one, nor of a file whose content was cleared. A failure is not said: it is told again the next time the
 * version is shown.
 */
export function useArtifactOpened(id: string, shown: CoordinatorArtifact | null): void {
  const file = shown && !shown.clearedAt ? shown : null;
  const { n, version } = file ?? {};
  useEffect(() => {
    if (n === undefined || version === undefined) return;
    const tell = () => {
      if (document.visibilityState !== 'visible') return;
      sync.coordinators.markArtifactOpened(id, { n, version }).catch(() => {});
    };
    tell();
    document.addEventListener('visibilitychange', tell);
    return () => document.removeEventListener('visibilitychange', tell);
  }, [id, n, version]);
}
