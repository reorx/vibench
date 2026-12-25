import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useSetupDecision, useSetupGuide } from '@/app/queries.ts';
import { appInstall, hosted } from '@/app/runtime.ts';
import { tellsInstalled } from '@/lib/app-install.ts';

export const useInstallFacts = () => useSyncExternalStore(appInstall.watch, appInstall.facts);

/** Tells the Server once that this host's page is installed as an App. One that fails is told the next time it opens. */
export function useTellInstalled(): void {
  const guide = useSetupGuide().data;
  const { installed } = useInstallFacts();
  const { mutate } = useSetupDecision();
  const told = useRef(false);
  const tells = tellsInstalled(guide, { local: !hosted.connection, installed });
  useEffect(() => {
    if (!tells || told.current) return;
    told.current = true;
    mutate({ action: 'app_installed' });
  }, [tells, mutate]);
}
