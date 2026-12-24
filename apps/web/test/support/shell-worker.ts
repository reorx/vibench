import { vi } from 'vitest';
import type { VersionPair } from '../../src/lib/connection/versions.ts';
import type { ShellAnswer, ShellServes } from '../../src/lib/shell-protocol.ts';
import type { ShellWorker } from '../../src/lib/shell-update.ts';

// The browser's service worker as the hosted page sees it (src/lib/shell-update.ts's ShellWorker), for
// the logic tests: the test says which build it serves and how asking it for the Mac's page ends.

export function fakeWorker({ controlled = true }: { controlled?: boolean } = {}) {
  let heard: (serves: ShellServes) => void = () => {};
  let answered: ((answer: ShellAnswer) => void) | undefined;
  const worker = {
    asked: 0,
    updates: 0,
    registered: 0,
    /** The static site cannot be asked for a newer sw.js. */
    unreachable: false,
    /** The versions the page asked for, one after another. */
    wanted: [] as VersionPair[],
    register: vi.fn(async () => {
      worker.registered += 1;
    }),
    listen: (listener: (serves: ShellServes) => void) => {
      heard = listener;
    },
    ask: () => {
      worker.asked += 1;
    },
    controlled: () => controlled,
    update: async () => {
      worker.updates += 1;
      if (worker.unreachable) throw new TypeError('Failed to update a ServiceWorker');
    },
    use: (versions: VersionPair) => {
      worker.wanted.push(versions);
      return new Promise<ShellAnswer>((resolve) => {
        answered = resolve;
      });
    },
    /** A worker posts the build it serves; its versions, unless it is one from before it said them. */
    says: (build: string, versions?: VersionPair) => heard({ build, ...(versions && { versions }) }),
    /** How the last asking ends. */
    answers: async (answer: ShellAnswer) => {
      answered?.(answer);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  } satisfies ShellWorker & Record<string, unknown>;
  return worker;
}
