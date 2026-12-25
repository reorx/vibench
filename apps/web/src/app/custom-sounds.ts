import { queryOptions } from '@tanstack/react-query';
import { CUSTOM_SOUND_LIMITS } from '@vibench/connection/notification-sounds';
import { queryKeys } from '@/lib/query-keys.ts';
import { type Samples, toMono } from '@/lib/sound-edit.ts';

// The recorded sounds as this page plays and draws them (kb/plans/2026-12-25-notification-sound/custom-sounds.md, C5):
// the file fetched from the Mac through the API, since a hosted page points no element at the host, and decoded here.

const { sampleRate } = CUSTOM_SOUND_LIMITS;

/** Whatever this browser can play, a file of ours or its own recording, as channels at the rate a sound is kept in. */
export async function decodeAudio(file: ArrayBuffer): Promise<Float32Array[]> {
  // An offline context decodes at its own rate, and needs no press on the page.
  const decoded = await new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(file);
  return Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
}

/**
 * One recorded sound, fetched when it is first drawn or played. What is behind an ID never changes: it is not read
 * again on reconnecting either; lib/sync.ts drops it once the account has it no more.
 */
export const customSoundQuery = (
  id: string,
  read: (id: string) => Promise<ArrayBuffer>,
  decode: typeof decodeAudio = decodeAudio,
) =>
  queryOptions({
    queryKey: queryKeys.notificationSound(id),
    queryFn: async (): Promise<Samples> => ({ samples: toMono(await decode(await read(id))), sampleRate }),
    staleTime: 'static',
    gcTime: Number.POSITIVE_INFINITY,
  });
