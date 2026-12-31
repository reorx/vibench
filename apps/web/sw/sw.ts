import { CLIENT_VERSIONS, type VersionPair } from '../src/lib/connection/versions.ts';
import { LOCAL_OWNER } from '../src/lib/push-notice.ts';
import {
  isShellAsk,
  NO_SHELL,
  readShellUse,
  SHELL_READY,
  SHELL_USED,
  type ShellManifest,
  type ShellReady,
} from '../src/lib/shell-protocol.ts';
import { DOWNLOAD_PATH } from '../src/lib/tunnel/download-protocol.ts';
import { PairingStore } from '../src/lib/tunnel/store.ts';
import { WEB_BUILD } from '../src/lib/web-build.ts';
import { DownloadBroker } from './download.ts';
import { onNotificationClick, onPush, pushData, type OwnerReader } from './handlers.ts';
import { OfflineShell } from './shell.ts';

// The service worker, built on its own into dist/sw.js as a classic script (vite.config.ts's
// serviceWorker(), which gives it the page's build). It shows Web Push notifications and opens what
// they are about (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」), and streams the hosted
// page's downloads (download.ts, kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「产物读取与下载」).
//
// The hosted build's worker is also the offline shell (shell.ts, kb/plans/2026-11-05-hosted-offline-shell.md):
// it is installed only once every file of the page that goes with the paired Mac is kept, then takes
// over at once, also the pages of the build before, and tells every window which build it serves
// (SHELL_READY), again to a page that asks; the page offers to reload into it. A page whose Mac has
// other versions now asks for the page that goes with them (SHELL_USE) and reloads into it by itself.
// The local page's worker keeps nothing: every request but the downloads goes to the network as it is.

declare const self: ServiceWorkerGlobalScope;

/** The page files the build gave this worker to keep; none for the local page and the development server. */
declare const __VIBENCH_SHELL__: ShellManifest | undefined;

const store = new PairingStore(self.indexedDB);

const shell = new OfflineShell(
  {
    ...(typeof __VIBENCH_SHELL__ === 'undefined' ? NO_SHELL : __VIBENCH_SHELL__),
    build: WEB_BUILD.build,
    versions: CLIENT_VERSIONS,
  },
  {
    caches: self.caches,
    fetch: (request, init) => fetch(request as RequestInfo, init),
    origin: self.location.origin,
    host: async () => (await store.readVersions())?.host,
  },
);

/**
 * Whose notifications this page shows: a hosted page's public record beside its pairing (never the
 * login), read afresh for every push and click; the local page's are fixed.
 */
const owner: OwnerReader = WEB_BUILD.mode === 'hosted' ? () => store.noticeOwner() : async () => LOCAL_OWNER;

/** The version of the page its notifications open in; the worker's own when the caches cannot be read. */
const servedApi = () =>
  shell.current().then(
    ({ versions }) => versions.apiVersion,
    () => CLIENT_VERSIONS.apiVersion,
  );

const downloads = new DownloadBroker({
  clients: self.clients,
  generation: () => store.generation(),
});

async function ready(): Promise<ShellReady> {
  const { build, versions } = await shell.current();
  return { type: SHELL_READY, build, ...versions };
}

async function tellWindows(): Promise<void> {
  const message = await ready();
  for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    client.postMessage(message);
}

/**
 * When a page from before SHELL_USE is opened, or the worker takes one over, it reaches its Mac and
 * writes down the Mac's versions within moments: the worker looks this long after (in ms, one after
 * another), one round at a time, until the Mac has said them. Every other page asks by itself, and
 * finds nothing left to do here.
 */
const LOOKS = [0, 2000, 3000, 5000, 5000];
let looking: Promise<void> | undefined;

function lookAfterHost(): Promise<void> {
  const since = Date.now();
  looking ??= (async () => {
    for (const wait of LOOKS) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      const said = (await store.readVersions())?.at ?? 0;
      const answer = await shell.follow();
      if (answer === 'unchanged' && said < since) continue;
      if (answer !== 'unchanged' && answer.type === SHELL_USED) await tellWindows();
      return;
    }
  })()
    .catch((error: unknown) => console.warn('could not look after the Mac', error))
    .finally(() => (looking = undefined));
  return looking;
}

/** A page asks for the page of its Mac: it hears how that went, and every window which build is served now. */
async function use(versions: VersionPair, port: MessagePort | undefined): Promise<void> {
  const answer = await shell.use(versions);
  port?.postMessage(answer);
  if (answer.type === SHELL_USED) await tellWindows();
}

self.addEventListener('install', (event) => {
  // A shell not kept whole fails the install: the worker before (if any) stays, and the browser tries again later.
  event.waitUntil(shell.install().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await shell.takeOver();
      await self.clients.claim();
      if (!shell.enabled) return;
      await tellWindows();
      // Not waited for: the pages' requests are held until the worker is active.
      void lookAfterHost();
    })(),
  );
});

self.addEventListener('push', (event) => {
  event.waitUntil(onPush(pushData(event, self.location.origin), self.registration, owner, Date.now(), servedApi));
});

self.addEventListener('notificationclick', (event) => {
  event.waitUntil(onNotificationClick(event.notification, self.clients, owner, self.location.origin, servedApi));
});

self.addEventListener('message', (event) => {
  if (isShellAsk(event.data)) {
    if (!shell.enabled) return;
    event.waitUntil(ready().then((message) => (event.source as Client | null)?.postMessage(message)));
    event.waitUntil(lookAfterHost());
    return;
  }
  const wanted = readShellUse(event.data);
  if (wanted) {
    if (shell.enabled) event.waitUntil(use(wanted, event.ports[0]));
    return;
  }
  const source = event.source as { id?: string } | null;
  downloads.register(event.data, source?.id ? { id: source.id } : null, event.ports[0]);
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith(DOWNLOAD_PATH)) {
    event.respondWith(downloads.respond(url.pathname));
    return;
  }
  const kept = shell.respond(event.request);
  if (!kept) return;
  event.respondWith(kept);
  if (event.request.mode === 'navigate') event.waitUntil(lookAfterHost());
});
