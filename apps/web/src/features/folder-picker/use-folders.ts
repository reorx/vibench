import { type Query, type QueryKey, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/app/runtime.ts';
import { ApiError } from '@/lib/api/client.ts';
import { privacyPlaces } from '@/lib/device-error.ts';
import { queryKeys } from '@/lib/query-keys.ts';

// What the window reads of the device. Folders change outside of Vibench and nothing pushes them: they are read each
// time they are shown, and again when the page comes back to the front.

/** What the device answered; or macOS is asking on its screen whether Vibench may look at 「文稿」. */
export type Answer<T> = { got: T; asking?: undefined } | { got?: undefined; asking: string };

const ASK_AGAIN_MS = 3_000;

/** Asked again until somebody has answered macOS, also from behind other windows: they may be at that Mac by then. */
function patient<T>(queryKey: QueryKey, read: (signal: AbortSignal) => Promise<T>) {
  return {
    queryKey,
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<Answer<T>> =>
      read(signal).then(
        (got) => ({ got }),
        (error: unknown) => {
          if (error instanceof ApiError && error.code === 'privacy_pending') return { asking: privacyPlaces(error) };
          throw error;
        },
      ),
    staleTime: 0,
    refetchInterval: (query: Query<Answer<T>>) => (query.state.data?.asking ? ASK_AGAIN_MS : false),
    refetchIntervalInBackground: true,
  } as const;
}

export function useFolderPlaces(deviceId: string | null, enabled = true) {
  return useQuery({
    queryKey: queryKeys.folderPlaces(deviceId ?? ''),
    queryFn: ({ signal }) => api.getFolderPlaces(deviceId!, signal),
    enabled: enabled && deviceId !== null,
    staleTime: 0,
  });
}

/** What is in a folder. */
export const folderList = (deviceId: string, path: string, hidden: boolean, enabled: boolean) => ({
  ...patient(queryKeys.folderList(deviceId, path, hidden), (signal) => api.listFolders(deviceId, path, { hidden }, signal)),
  enabled,
});

/** What adding it would do; a path of null: nothing to ask about. */
export const folderCheck = (deviceId: string | null, path: string | null) => ({
  ...patient(queryKeys.folderCheck(deviceId ?? '', path ?? ''), (signal) => api.checkFolder(deviceId!, path!, signal)),
  enabled: deviceId !== null && path !== null,
});

/** The system's own window, while it is open. The Server closes it when nobody asks any more. */
export function useFolderDialog(deviceId: string | null, id: string | null) {
  return useQuery({
    queryKey: queryKeys.folderDialog(deviceId ?? '', id ?? ''),
    queryFn: ({ signal }) => api.getFolderDialog(deviceId!, id!, signal),
    enabled: id !== null,
    refetchInterval: (query) => (query.state.data && query.state.data.state !== 'open' ? false : 1_000),
    refetchIntervalInBackground: true,
  });
}

/** The value as it is; one that follows close upon another only once it has stood still for a moment. */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  const changedAt = useRef(0);
  useEffect(() => {
    const now = performance.now();
    const wait = now - changedAt.current < ms ? ms : 0;
    changedAt.current = now;
    const timer = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const LAST_DEVICE = 'vibench.add-project.device';

/** The device a Project was added on last, in this browser. */
export function lastDevice(): string | null {
  try {
    return localStorage.getItem(LAST_DEVICE);
  } catch {
    return null;
  }
}

export function keepDevice(id: string): void {
  try {
    localStorage.setItem(LAST_DEVICE, id);
  } catch {
    // Storage is optional: the next time begins with the device Vibench runs on.
  }
}
