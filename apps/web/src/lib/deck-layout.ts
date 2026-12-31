import { type MutationOptions, queryOptions } from '@tanstack/react-query';
import type { DeckLayout, SaveDeckLayoutInput } from './api/types.ts';
import { mutationKeys } from './mutation-keys.ts';
import { queryKeys } from './query-keys.ts';
import { type WholeSetting, wholeSaveOptions } from './whole-save.ts';

// The account's own order of its lists (kb/docs/server-api.md): which Coordinators are pinned, and the projects'.
// Shown at once when it is changed, back to what the server last said when that fails (lib/whole-save.ts).

/** Pushed after every save, from any device, and read again on reconnecting, so never stale otherwise. */
export function deckLayoutQuery(read: () => Promise<DeckLayout>, setting: Pick<WholeSetting<DeckLayout>, 'heard'>) {
  return queryOptions({
    queryKey: queryKeys.deckLayout,
    queryFn: async () => setting.heard(await read()),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
}

/** Only the half that changed is sent: the other stays as it is on the server. */
export function deckLayoutSaveOptions(
  save: (input: SaveDeckLayoutInput) => Promise<DeckLayout>,
  setting: Pick<WholeSetting<DeckLayout>, 'startSave' | 'saved' | 'notSaved'>,
): MutationOptions<DeckLayout, Error, SaveDeckLayoutInput> {
  return wholeSaveOptions(
    mutationKeys.deckLayout,
    save,
    (input, held) => ({ pinned: [], projects: [], updatedAt: '', ...held, ...input }),
    setting,
  );
}
