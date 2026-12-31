import { queryOptions } from '@tanstack/react-query';
import type { StartSettings } from './api/types.ts';
import { queryKeys } from './query-keys.ts';
import type { WholeSetting } from './whole-save.ts';

export function startSettingsQuery(read: () => Promise<StartSettings>, setting: WholeSetting<StartSettings>) {
  return queryOptions({
    queryKey: queryKeys.startSettings,
    queryFn: async ({ client }): Promise<StartSettings> => {
      try {
        return setting.heard(await read());
      } catch (error) {
        // Cache the first read's default too, so even the first failed save has a value to restore.
        if (client.getQueryData(queryKeys.startSettings)) throw error;
        return { dateName: true };
      }
    },
    retry: false,
    staleTime: Infinity,
  });
}
