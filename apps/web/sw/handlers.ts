import { FIRST_NOTICE_VERSION, NOTICE_PATH, noticeEntryUrl, readNoticeEntry } from '@vibench/connection/notice-entry';
import { API_VERSION } from '@vibench/connection/version';
import { clickEntry, type NoticeMessage } from '../src/lib/notice-intent.ts';
import {
  type NoticeDisplay,
  type NoticeOwner,
  noticeBelongs,
  notificationOptions,
  pushDisplay,
} from '../src/lib/push-notice.ts';

// The service worker's work, apart from the events (sw.ts wires them; the tests call these directly):
// turning a push into a notification, and a click on one into the page it is about
// (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」). Both read whose notifications this
// page shows (`owner`: a hosted page's public record in IndexedDB, the local page's fixed) at the
// moment they run; one that cannot be read is never taken to mean the notification is this page's.
//
// The page is the one the worker serves, of the Mac's versions, maybe months older than the worker
// (shell.ts): a notice is of this page's version when it is of that page's (`servedApi`). So the newest
// worker reads what a Mac of up to ninety days ago sends (test/fixtures/old-pushes.json).

/** What a push brought (PushMessageData), or null for a push without data. */
export interface PushData {
  text(): string;
  /** Present only for an event with a proposed notification, never read from the payload. */
  navigateOrigin?: string;
  navigate?: string;
}

/** Safari supplies notification.data in place of PushMessageData for declarative pushes. */
export function pushData(
  event: { data: PushData | null; notification?: { data: unknown; navigate?: string } | null },
  origin: string,
): PushData | null {
  const { data, notification } = event;
  if (!notification) return data;
  return {
    text: () => (data ? data.text() : JSON.stringify(notification.data)),
    navigateOrigin: origin,
    navigate: notification.navigate,
  };
}

/** Where the notification is shown (the service worker's registration). */
export interface NotificationShower {
  showNotification(title: string, options: NotificationOptions): Promise<void>;
}

/** Whose notifications this page shows now; may reject when IndexedDB cannot be read. */
export type OwnerReader = () => Promise<NoticeOwner | null>;

/** The API version of the page the worker serves. */
export type ServedApi = () => Promise<number>;

const OWN_API: ServedApi = async () => API_VERSION;
const PUSH_READ_MS = 5000;

/** Shows the push as a notification. Every push shows one, even one that cannot be read. */
export async function onPush(
  data: PushData | null,
  registration: NotificationShower,
  owner: OwnerReader,
  now: number = Date.now(),
  servedApi: ServedApi = OWN_API,
  readTimeoutMs = PUSH_READ_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), readTimeoutMs);
  });
  const context = await Promise.race([Promise.all([owner(), servedApi()]), deadline])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
  const [current, apiVersion] = context ?? [null, API_VERSION];
  const shown = inWords(readText(data), current, now, apiVersion);
  const options: NotificationOptions & { navigate?: string } = notificationOptions(shown);
  if (data?.navigateOrigin) {
    const entry =
      shown.data.apiVersion === apiVersion
        ? clickEntry(shown.data, current, apiVersion)
        : proposedEntry(data.navigateOrigin, data.navigate, shown.data, current);
    options.navigate = new URL(entry, data.navigateOrigin).href;
  }
  await registration.showNotification(shown.title, options);
}

/** Across versions only trust a recognised entry matching the envelope and the current pairing. */
function proposedEntry(
  origin: string,
  navigate: string | undefined,
  data: NoticeDisplay['data'],
  owner: NoticeOwner | null,
): string {
  if (
    !owner ||
    !data.apiVersion ||
    data.apiVersion < FIRST_NOTICE_VERSION ||
    noticeBelongs(data.hostId, owner) !== 'current'
  )
    return '/';
  const url = navigate && URL.parse(navigate);
  if (!url || url.origin !== origin || url.pathname !== NOTICE_PATH || url.hash || url.username || url.password)
    return '/';
  const entry = readNoticeEntry(url.search);
  if (!entry?.target || entry.host !== (data.hostId ?? 'local') || entry.version !== data.apiVersion) return '/';
  return noticeEntryUrl(entry);
}

/** What an older Mac sent may lack what the words are made of: it is said without them, never not at all. */
function inWords(text: string | null, owner: NoticeOwner | null, now: number, apiVersion: number): NoticeDisplay {
  try {
    return pushDisplay(text, owner, now, apiVersion);
  } catch {
    return pushDisplay(null, owner, now, apiVersion);
  }
}

function readText(data: PushData | null): string | null {
  if (!data) return null;
  try {
    return data.text();
  } catch {
    return null;
  }
}

/** The notification clicked (only what the handler reads). */
export interface NotificationTarget {
  data: unknown;
  close(): void;
}

interface WindowClient {
  url: string;
  focus(): Promise<WindowClient>;
  postMessage(message: unknown): void;
}

/** The service worker's clients (only what the handler uses). */
export interface WindowClients {
  matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly WindowClient[]>;
  openWindow(url: string): Promise<unknown>;
}

/**
 * Opens what the notification is about, decided against the owner read now (lib/notice-intent.ts's
 * clickEntry): in a window of this origin that is already open (the page checks the entry and its
 * pairing again and goes there with its router, then the window is focused), or a new one at the entry.
 */
export async function onNotificationClick(
  notification: NotificationTarget,
  clients: WindowClients,
  owner: OwnerReader,
  origin: string,
  servedApi: ServedApi = OWN_API,
): Promise<void> {
  notification.close();
  const [current, apiVersion] = await Promise.all([owner().catch(() => null), servedApi()]);
  const entry = clickEntry(notification.data, current, apiVersion);
  const open = (await clients.matchAll({ type: 'window', includeUncontrolled: true })).find(
    (client) => URL.parse(client.url)?.origin === origin,
  );
  if (!open) {
    await clients.openWindow(entry);
    return;
  }
  // The page is told first: should the browser refuse the focus, it has still gone there.
  const message: NoticeMessage = { type: 'vibench:notice', entry, generation: current?.generation ?? null };
  open.postMessage(message);
  await open.focus();
}
