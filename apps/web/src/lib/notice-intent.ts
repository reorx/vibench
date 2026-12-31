import { API_VERSION } from '@vibench/connection/version';
import { paths } from '../app/paths.ts';
import {
  coordinatorTarget,
  FIRST_NOTICE_VERSION,
  FOCUS_NAMES,
  HOST_ID,
  isIssueId,
  NOTICE_PATH,
  NOTIFICATIONS_PAGE_SINCE,
  type NoticeTarget,
  noticeEntryUrl,
  readNoticeEntry,
} from '@vibench/connection/notice-entry';
import { type NoticeData, type NoticeOwner, noticeBelongs, noticePath } from './push-notice.ts';

export { NOTICE_PATH, type NoticeEntry, noticeEntryUrl, readNoticeEntry } from '@vibench/connection/notice-entry';

// Where a click on a notification goes (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」).
// The service worker reads this page's notifications' owner again at the click (clickEntry) and
// opens, or tells an open window of this origin about, a same-origin entry:
// /notification?host=<host ID or local>&version=<API version>&issue=<ID> (or page=notifications). The entry
// holds no secret and is only an intent; it never changes the pairing. The page checks it again, after
// its tunnel, versions and login let it in (noticeRoute): a notification of another host leads to a
// page that says so, never to an Issue of the same ID on the host of now. Nothing a push carries is
// followed as a path, and neither is the { type: 'vibench:open', path } of a service worker before.
// Runs in the service worker as well: nothing here may touch the DOM.

function supported(version: number | undefined, page: number): boolean {
  return version !== undefined && version >= FIRST_NOTICE_VERSION && version <= page;
}

/**
 * The address a click opens, decided by the service worker against the owner read at the click:
 * the notice's own entry while it is still this page's and understood by this version; the page about the host
 * before when it is another host's (or the notifications were disconnected since); otherwise, and for
 * whatever it cannot read, the home page.
 */
export function clickEntry(data: unknown, owner: NoticeOwner | null, apiVersion: number = API_VERSION): string {
  // A push whose shell was not read says nothing of its host.
  if (!isNoticeData(data) || !owner || data.apiVersion === null) return paths.home();
  const host = data.hostId ?? 'local';
  const belongs = noticeBelongs(data.hostId, owner);
  if (belongs === 'other_host') return noticeEntryUrl({ host });
  if (belongs === 'off') return paths.home();
  if (!supported(data.apiVersion, apiVersion)) return paths.home();
  const target = targetOf(data.path, apiVersion);
  return target ? noticeEntryUrl({ host, version: apiVersion, target }) : paths.home();
}

/** What a notification's path is about: only the targets this page makes, and a page of this version has. */
function targetOf(path: string, apiVersion: number): NoticeTarget | null {
  if (path === paths.waits()) return { kind: 'waits' };
  if (path === paths.account()) return { kind: 'account' };
  if (path === paths.notifications())
    return { kind: apiVersion < NOTIFICATIONS_PAGE_SINCE ? 'account' : 'notifications' };
  const herdr = /^(?:\/v1)?\/herdr\/([A-Za-z0-9:_-]{1,64})\/([A-Za-z0-9:_-]{1,64})$/.exec(path.replace(/%3A/gi, ':'));
  if (herdr) return { kind: 'herdr', deviceId: herdr[1]!, paneId: herdr[2]! };
  const coordinator = /^\/coordinators\/([^/?#\\]+)(?:\?([^#]*))?$/.exec(path);
  if (coordinator) {
    const query = new URLSearchParams(coordinator[2] ?? '');
    if ([...query.keys()].some((name) => !(FOCUS_NAMES as readonly string[]).includes(name))) return null;
    return coordinatorTarget(coordinator[1]!, query);
  }
  const issue = /^(?:\/v1)?\/issues\/([^/?#\\]+)$/.exec(path);
  return issue && isIssueId(issue[1]) ? { kind: 'issue', issueId: issue[1] } : null;
}

function isNoticeData(data: unknown): data is NoticeData {
  if (typeof data !== 'object' || data === null) return false;
  const { kind, hostId, apiVersion, path } = data as Record<string, unknown>;
  return (
    kind === 'vibench-notice' &&
    (hostId === null || (typeof hostId === 'string' && HOST_ID.test(hostId))) &&
    (apiVersion === null || (Number.isSafeInteger(apiVersion) && (apiVersion as number) > 0)) &&
    typeof path === 'string'
  );
}

/** What the service worker posts to an open window of this origin when one of its notifications is clicked. */
export interface NoticeMessage {
  type: 'vibench:notice';
  /** The home page, or a notification entry. */
  entry: string;
  /** The pairing's generation the worker read at the click; null when it could not read it. */
  generation: number | null;
}

/** A message from the service worker; `old` is a worker before this one's, whose path is not followed. */
export function readNoticeMessage(data: unknown): NoticeMessage | 'old' | null {
  if (typeof data !== 'object' || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.type === 'vibench:open') return 'old';
  if (message.type !== 'vibench:notice' || typeof message.entry !== 'string') return null;
  const { entry, generation } = message;
  if (generation !== null && !Number.isSafeInteger(generation)) return null;
  if (entry !== paths.home()) {
    const url = new URL(entry, 'https://page.invalid');
    if (url.origin !== 'https://page.invalid' || url.pathname !== NOTICE_PATH || url.hash) return null;
    if (`${url.pathname}${url.search}` !== entry || !readNoticeEntry(url.search)) return null;
  }
  return { type: 'vibench:notice', entry, generation: generation as number | null };
}

/**
 * Where the page goes for a message, after reading its pairing again: the entry only while IndexedDB
 * and this tab both still have the generation the worker read; otherwise the home page (the tabs
 * are told of the change, and catch up).
 */
export function followNotice(
  message: NoticeMessage | 'old',
  current: { stored: number | undefined; page: number | undefined },
): string {
  if (message === 'old' || message.entry === paths.home()) return paths.home();
  if (current.stored === undefined || current.stored !== message.generation || current.page !== message.generation)
    return paths.home();
  return message.entry;
}

/** What the entry page does: go on to the notice's page, or say it came from the host before. */
export type NoticeRoute = { kind: 'go'; to: string } | { kind: 'other_host' };

/**
 * The entry page, once the tunnel, the versions and the login let it in: `currentHost` is the host the
 * page is paired with now (local on the local page; undefined when it has none).
 */
export function noticeRoute(
  search: string,
  currentHost: string | undefined,
  apiVersion: number = API_VERSION,
): NoticeRoute {
  const entry = readNoticeEntry(search);
  if (!entry || currentHost === undefined) return { kind: 'go', to: paths.home() };
  if (entry.host !== currentHost) return { kind: 'other_host' };
  if (!supported(entry.version, apiVersion) || !entry.target) return { kind: 'go', to: paths.home() };
  return { kind: 'go', to: noticePath(entry.target) };
}
