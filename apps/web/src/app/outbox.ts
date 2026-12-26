import { createOutbox, type Outbox, type OutboxOptions } from '@/lib/coordinator-outbox.ts';
import { localId } from '@/lib/local-id.ts';
import type { PushStream } from '@/lib/stream.ts';

/**
 * The page's list of messages on their way to a Coordinator (lib/coordinator-outbox.ts), with the browser's clock.
 * Whether the page is connected is what its push channel says, as the notice at its top has it.
 */
export function createPageOutbox({
  stream,
  ...options
}: Pick<OutboxOptions, 'deliver' | 'surelyUnsent' | 'storage'> & { stream: PushStream }): Outbox {
  // A channel that never opened yet has no time it went away.
  const opened = Date.now();
  return createOutbox({
    ...options,
    clock: {
      now: () => Date.now(),
      after: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    },
    connection: pageConnection(stream, opened),
    newId: localId,
  });
}

export function pageConnection(stream: PushStream, opened = Date.now()): OutboxOptions['connection'] {
  return {
    downSince: () => (stream.state === 'open' ? undefined : (stream.downSince ?? opened)),
    // Wait until onReady has switched the page to this generation.
    watch: (listener) => stream.watch(() => queueMicrotask(listener)),
  };
}
