import type { VersionPair } from '@/lib/connection/versions.ts';
import {
  pageRecordPath,
  readShellAnswer,
  readShellReady,
  SHELL_ASK,
  SHELL_NOT_THERE,
  SHELL_USE,
  type ShellAnswer,
  type ShellAsk,
  type ShellUse,
} from '@/lib/shell-protocol.ts';
import type { ShellWorker } from '@/lib/shell-update.ts';

// The browser's service worker as the hosted page uses it (lib/shell-update.ts says what the answers
// mean): /sw.js for the whole site, the builds the workers say they serve, and the page of the paired
// Mac's versions asked for. Undefined without service workers.

/**
 * How long the page waits for the worker's answer: a page's files (about 6 MB) on a slow phone network,
 * or a worker the browser ended half-way, whose answer never comes. One that is done later says so all
 * the same (SHELL_READY).
 */
const USE_TIMEOUT_MS = 90_000;

export function browserShellWorker(): ShellWorker | undefined {
  if (!('serviceWorker' in navigator)) return undefined;
  const container = navigator.serviceWorker;
  return {
    register: async () => {
      await container.register('/sw.js', { scope: '/' });
    },
    // Messages a worker posts while the page loads wait until the document is parsed: the entry
    // listens before that.
    listen: (heard) => {
      container.addEventListener('message', (event: MessageEvent<unknown>) => {
        const serves = readShellReady(event.data);
        if (serves) heard(serves);
      });
    },
    ask: () => container.controller?.postMessage({ type: SHELL_ASK } satisfies ShellAsk),
    controlled: () => container.controller !== null,
    update: async () => {
      await (await container.getRegistration('/'))?.update();
    },
    use: (versions) =>
      Promise.race([asked(container, versions), givenUp(), ...(container.controller ? [] : [notOnSite(versions)])]),
  };
}

/** Asked of the worker in charge; the first one ever is waited for. */
async function asked(container: ServiceWorkerContainer, { apiVersion, tunnelVersion }: VersionPair): Promise<ShellAnswer> {
  const { active } = await container.ready;
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    port1.onmessage = (event: MessageEvent<unknown>) => {
      port1.close();
      resolve(readShellAnswer(event.data));
    };
    active?.postMessage({ type: SHELL_USE, apiVersion, tunnelVersion } satisfies ShellUse, [port2]);
  });
}

/**
 * Answers only when the site has no page for these versions. The first worker may never get installed: WebKit
 * leaves it installing when the only tab closes meanwhile, until the browser ends. The page says to update the
 * Mac without it.
 */
async function notOnSite(versions: VersionPair): Promise<ShellAnswer> {
  const status = await fetch(`/${pageRecordPath(versions)}`).then(
    (response) => response.status,
    () => undefined,
  );
  return status === 404 ? { type: SHELL_NOT_THERE, reason: 'none' } : new Promise(() => undefined);
}

function givenUp(): Promise<ShellAnswer> {
  return new Promise((resolve) =>
    setTimeout(() => resolve({ type: SHELL_NOT_THERE, reason: 'offline' }), USE_TIMEOUT_MS),
  );
}
