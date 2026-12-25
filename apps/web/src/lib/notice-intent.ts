import { API_VERSION } from '@vibench/connection/version';
import { paths, v1 } from '../app/paths.ts';
import {
  isCoordinatorId,
  isHerdrId,
  isIssueId,
  isWorkerName,
  type NoticeData,
  type NoticeOwner,
  noticeBelongs,
} from './push-notice.ts';

// Where a click on a notification goes (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」).
// The service worker reads this page's notifications' owner again at the click (clickEntry) and
// opens, or tells an open window of this origin about, a same-origin entry:
// /notification?host=<host ID or local>&version=<API version>&issue=<ID> (or page=notifications). The entry
// holds no secret and is only an intent; it never changes the pairing. The page checks it again, after
// its tunnel, versions and login let it in (noticeRoute): a notification of another host leads to a
// page that says so, never to an Issue of the same ID on the host of now. Nothing a push carries is
// followed as a path, and neither is the { type: 'vibench:open', path } of a service worker before.
// Runs in the service worker as well: nothing here may touch the DOM.

export const NOTICE_PATH = '/notification';

type NoticeTarget =
  | { kind: 'issue'; issueId: string }
  /** `account`: where the notifications were turned on before they had a page. */
  | { kind: 'account' | 'notifications' }
  | { kind: 'herdr'; deviceId: string; paneId: string }
  | { kind: 'coordinator'; coordinatorId: string; focus: CoordinatorFocus | null };

/**
 * Where on a Coordinator's work page: a Question's answer card, a Flag, a reply, the files of a request to review,
 * the Router's stop, a Worker.
 */
type CoordinatorFocus =
  | { kind: 'question' | 'flag' | 'reply' | 'request'; n: number }
  | { kind: 'router' }
  | { kind: 'worker'; name: string };

const FOCUS_NAMES = ['question', 'flag', 'reply', 'request', 'focus', 'worker'] as const;

/** An entry: its host (`local` for the local entrance); a version and a target only for a notice of that host. */
export interface NoticeEntry {
  host: string;
  version?: number;
  target?: NoticeTarget;
}

const HOST_ID = /^rh_[A-Za-z0-9_-]{43}$/;

/** The first version whose pages have the notifications page: one before is sent to the account page. */
const NOTIFICATIONS_PAGE_SINCE = 208;

export function noticeEntryUrl(entry: NoticeEntry): string {
  const query = new URLSearchParams({ host: entry.host });
  if (entry.version !== undefined) query.set('version', String(entry.version));
  if (entry.target?.kind === 'issue') query.set('issue', entry.target.issueId);
  if (entry.target?.kind === 'herdr') {
    query.set('device', entry.target.deviceId);
    query.set('pane', entry.target.paneId);
  }
  if (entry.target?.kind === 'account' || entry.target?.kind === 'notifications') query.set('page', entry.target.kind);
  if (entry.target?.kind === 'coordinator') {
    query.set('coordinator', entry.target.coordinatorId);
    const { focus } = entry.target;
    if (focus?.kind === 'router') query.set('focus', 'router');
    else if (focus?.kind === 'worker') query.set('worker', focus.name);
    else if (focus) query.set(focus.kind, String(focus.n));
  }
  return `${NOTICE_PATH}?${query}`;
}

/** The entry in an address's query, or null when it is anything but one this page makes. */
export function readNoticeEntry(search: string): NoticeEntry | null {
  const query = new URLSearchParams(search);
  const names = [...query.keys()];
  if (
    new Set(names).size !== names.length ||
    names.some(
      (name) => !['host', 'version', 'issue', 'page', 'device', 'pane', 'coordinator', ...FOCUS_NAMES].includes(name),
    )
  )
    return null;
  const host = query.get('host');
  if (host === null || !isHost(host)) return null;
  const versionText = query.get('version');
  const issue = query.get('issue');
  const page = query.get('page');
  const device = query.get('device');
  const pane = query.get('pane');
  const hasHerdr = device !== null || pane !== null;
  const coordinator = query.get('coordinator');
  const focusNames = FOCUS_NAMES.filter((name) => query.has(name));
  if (focusNames.length > 0 && coordinator === null) return null;
  if (versionText === null) return issue === null && page === null && !hasHerdr && coordinator === null ? { host } : null;
  if (!/^[1-9][0-9]*$/.test(versionText) || !Number.isSafeInteger(Number(versionText))) return null;
  const version = Number(versionText);
  if ([issue !== null, page !== null, hasHerdr, coordinator !== null].filter(Boolean).length > 1) return null;
  if (coordinator !== null) {
    const target = coordinatorTarget(coordinator, query);
    return target ? { host, version, target } : null;
  }
  if (hasHerdr) {
    return isHerdrId(device) && isHerdrId(pane)
      ? { host, version, target: { kind: 'herdr', deviceId: device, paneId: pane } }
      : null;
  }
  if (issue !== null) return isIssueId(issue) ? { host, version, target: { kind: 'issue', issueId: issue } } : null;
  if (page !== null) return page === 'account' || page === 'notifications' ? { host, version, target: { kind: page } } : null;
  return { host, version };
}

/** A Coordinator and at most one focus on its work page, from the focus names in `query` (others are not looked at). */
function coordinatorTarget(coordinatorId: string, query: URLSearchParams): NoticeTarget | null {
  const names = FOCUS_NAMES.filter((name) => query.has(name));
  if (!isCoordinatorId(coordinatorId) || names.length > 1 || names.some((name) => query.getAll(name).length > 1)) return null;
  const focus = names[0] === undefined ? null : readFocus(names[0], query.get(names[0])!);
  return focus === undefined ? null : { kind: 'coordinator', coordinatorId, focus };
}

/** One focus of the work page, from its query name and value; undefined when it is not one this page makes. */
function readFocus(name: (typeof FOCUS_NAMES)[number], value: string): CoordinatorFocus | undefined {
  if (name === 'focus') return value === 'router' ? { kind: 'router' } : undefined;
  if (name === 'worker') return isWorkerName(value) ? { kind: 'worker', name: value } : undefined;
  return /^[1-9][0-9]{0,8}$/.test(value) ? { kind: name, n: Number(value) } : undefined;
}

/**
 * The address a click opens, decided by the service worker against the owner read at the click:
 * the notice's own entry while it is still this page's and of this version; the page about the host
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
  const target = targetOf(data.path, apiVersion);
  // The last release before /v1 stored these three targets without a prefix.
  if (data.apiVersion !== apiVersion && !(data.apiVersion === 117 && apiVersion > 117 && target?.kind !== 'account'))
    return paths.home();
  return target ? noticeEntryUrl({ host, version: apiVersion, target }) : paths.home();
}

/** What a notification's path is about: only the targets this page makes, and a page of this version has. */
function targetOf(path: string, apiVersion: number): NoticeTarget | null {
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
  if (entry.version !== apiVersion || !entry.target) return { kind: 'go', to: paths.home() };
  if (entry.target.kind === 'herdr') {
    return { kind: 'go', to: v1.herdrAgent(entry.target.deviceId, entry.target.paneId) };
  }
  if (entry.target.kind === 'coordinator') return { kind: 'go', to: coordinatorPath(entry.target) };
  if (entry.target.kind === 'issue') return { kind: 'go', to: v1.issue(entry.target.issueId) };
  return { kind: 'go', to: entry.target.kind === 'account' ? paths.account() : paths.notifications() };
}

function coordinatorPath({ coordinatorId, focus }: Extract<NoticeTarget, { kind: 'coordinator' }>): string {
  if (focus?.kind === 'worker') return `${paths.coordinator(coordinatorId)}?${new URLSearchParams({ worker: focus.name })}`;
  return paths.coordinator(coordinatorId, focus ? { target: focus } : {});
}

function isHost(value: string): boolean {
  return value === 'local' || HOST_ID.test(value);
}
