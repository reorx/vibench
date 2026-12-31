// /notification is a durable, same-origin intent. Entries survive upgrades from API 117 on.
// Only add parameters. Never change the meaning of a parameter already in use.
// Shared by the host, the service worker and the page. No DOM or notification wording.
import type { CoordinatorReportKind, PushNoticeContent } from '@vibench/http';
import type { PushEnvelope } from './push.ts';

export const FIRST_NOTICE_VERSION = 117;
export const NOTICE_PATH = '/notification';

export type NoticeTarget =
  | { kind: 'issue'; issueId: string }
  /** `account`: where the notifications were turned on before they had a page. */
  | { kind: 'account' | 'notifications' | 'waits' }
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

export const FOCUS_NAMES = ['question', 'flag', 'reply', 'request', 'focus', 'worker'] as const;

/** An entry: its host (`local` for the local entrance); a version and a target only for a notice of that host. */
export interface NoticeEntry {
  host: string;
  version?: number;
  target?: NoticeTarget;
}

export const HOST_ID = /^rh_[A-Za-z0-9_-]{43}$/;

/** The first version whose pages have the notifications page: one before is sent to the account page. */
export const NOTIFICATIONS_PAGE_SINCE = 208;

export function noticeEntryUrl(entry: NoticeEntry): string {
  const query = new URLSearchParams({ host: entry.host });
  if (entry.version !== undefined) query.set('version', String(entry.version));
  if (entry.target?.kind === 'issue') query.set('issue', entry.target.issueId);
  if (entry.target?.kind === 'herdr') {
    query.set('device', entry.target.deviceId);
    query.set('pane', entry.target.paneId);
  }
  if (entry.target?.kind === 'account' || entry.target?.kind === 'notifications' || entry.target?.kind === 'waits')
    query.set('page', entry.target.kind);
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
  if (versionText === null)
    return issue === null && page === null && !hasHerdr && coordinator === null ? { host } : null;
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
  if (page !== null)
    return page === 'account' || page === 'notifications' || page === 'waits'
      ? { host, version, target: { kind: page } }
      : null;
  return { host, version };
}

/** A Coordinator and at most one focus on its work page, from the focus names in `query` (others are not looked at). */
export function coordinatorTarget(coordinatorId: string, query: URLSearchParams): NoticeTarget | null {
  const names = FOCUS_NAMES.filter((name) => query.has(name));
  if (!isCoordinatorId(coordinatorId) || names.length > 1 || names.some((name) => query.getAll(name).length > 1))
    return null;
  const focus = names[0] === undefined ? null : readFocus(names[0], query.get(names[0])!);
  return focus === undefined ? null : { kind: 'coordinator', coordinatorId, focus };
}

/** One focus of the work page, from its query name and value; undefined when it is not one this page makes. */
function readFocus(name: (typeof FOCUS_NAMES)[number], value: string): CoordinatorFocus | undefined {
  if (name === 'focus') return value === 'router' ? { kind: 'router' } : undefined;
  if (name === 'worker') return isWorkerName(value) ? { kind: 'worker', name: value } : undefined;
  return /^[1-9][0-9]{0,8}$/.test(value) ? { kind: name, n: Number(value) } : undefined;
}

function isHost(value: string): boolean {
  return value === 'local' || HOST_ID.test(value);
}

export function isHerdrId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9:_-]{1,64}$/.test(value);
}
type HerdrNotice = Extract<PushNoticeContent, { kind: 'herdr' }>;
function isHerdrNotice(data: Record<string, unknown>): data is HerdrNotice {
  return (
    isRecord(data.device) &&
    isHerdrId(data.device.id) &&
    typeof data.device.name === 'string' &&
    typeof data.showDevice === 'boolean' &&
    isRecord(data.agent) &&
    isHerdrId(data.agent.paneId) &&
    typeof data.agent.kind === 'string' &&
    (data.agent.name === null || typeof data.agent.name === 'string') &&
    typeof data.agent.workspace === 'string' &&
    typeof data.agent.tab === 'string'
  );
}
type AttentionNotice = Extract<PushNoticeContent, { kind: 'attention' }>;

/** An Issue's ID as the server makes them (iss_ and a ULID): nothing that could change the path it goes into. */
export function isIssueId(value: unknown): value is string {
  return typeof value === 'string' && /^iss_[0-9A-Za-z]{1,64}$/.test(value);
}

/** Enough of an attention notice to put into words; a server newer or older than this page may differ. */
function isAttention(data: Record<string, unknown>): data is AttentionNotice {
  const { issue } = data;
  return (
    typeof data.projectName === 'string' &&
    isRecord(issue) &&
    isIssueId(issue.id) &&
    typeof issue.number === 'number' &&
    Number.isSafeInteger(issue.number) &&
    issue.number > 0 &&
    typeof issue.title === 'string' &&
    isRecord(issue.attention) &&
    typeof issue.attention.reason === 'string' &&
    (data.glance === undefined || isRecord(data.glance))
  );
}

type CoordinatorNotice = Extract<PushNoticeContent, { kind: 'coordinator' }>;

/** A Coordinator's ID as the server makes them (crd_ and a ULID). */
export function isCoordinatorId(value: unknown): value is string {
  return typeof value === 'string' && /^crd_[0-9A-Za-z]{1,64}$/.test(value);
}

/** A Worker's name as the package allows them (workers/registry.ts validName, loosely: nothing a path could take). */
export function isWorkerName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);
}

/**
 * Which ref each event carries: a Question group's Q<n>, a Flag's F<n>, a Thread entry's E:<seq>; a reminder that of
 * what waited longest, a group or a request to review.
 */
const COORDINATOR_REF: Record<string, RegExp> = {
  question: /^Q([1-9][0-9]{0,8})$/,
  review: /^E:([1-9][0-9]{0,8})$/,
  question_reminder: /^(?:Q|E:)([1-9][0-9]{0,8})$/,
  flag: /^F([1-9][0-9]{0,8})$/,
  reply: /^E:([1-9][0-9]{0,8})$/,
  router_stopped: /^E:([1-9][0-9]{0,8})$/,
};

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function validDistribution(value: unknown, total: number): boolean {
  if (value == null) return true; // A single Coordinator or a push from before API 239.
  if (!isRecord(value) || !isCount(value.coordinators) || value.coordinators < 2) return false;
  const { top, coordinators } = value;
  if (!Array.isArray(top) || top.length !== 2) return false;
  for (const row of top) {
    if (
      !isRecord(row) ||
      (row.title !== null && typeof row.title !== 'string') ||
      (row.project !== undefined && typeof row.project !== 'string') ||
      !isCount(row.things) ||
      !row.things
    )
      return false;
  }
  const rest = total - top[0].things - top[1].things;
  return top[0].things >= top[1].things && rest >= coordinators - 2 && rest <= (coordinators - 2) * top[1].things;
}

/**
 * The fields of its event are checked here too: the display reads them as there. A Mac before API 214 sends no kind
 * of its files: they read as files of no kind.
 */
function isCoordinatorNotice(data: unknown): data is CoordinatorNotice {
  if (!isRecord(data)) return false;
  const { coordinator, event, question, review, reply, router } = data;
  if (!isRecord(coordinator) || !isCoordinatorId(coordinator.id)) return false;
  if (coordinator.title !== null && typeof coordinator.title !== 'string') return false;
  if (coordinator.project !== undefined && typeof coordinator.project !== 'string') return false;
  // Only the table's own keys: a push may name what every object has (constructor, __proto__, toString).
  if (typeof event !== 'string' || !Object.hasOwn(COORDINATOR_REF, event) || typeof data.ref !== 'string') return false;
  if (!COORDINATOR_REF[event]!.test(data.ref) || typeof data.text !== 'string') return false;
  switch (event) {
    case 'question_reminder':
      return (
        isRecord(question) &&
        (question.forWorker === null || isWorkerName(question.forWorker)) &&
        isCount(question.count) &&
        isCount(question.files) &&
        validDistribution(question.across, question.count + question.files) &&
        isReportKind(question.filesKind ?? null) &&
        // What it is about is among what it counts.
        (data.ref.startsWith('Q') ? question.count : question.files) > 0 &&
        isCount(question.askedEntry) &&
        question.askedEntry > 0 &&
        isCount(question.waitedMinutes)
      );
    case 'review':
      return (
        isRecord(review) &&
        isCount(review.count) &&
        review.count > 0 &&
        isReportKind(review.kind ?? null) &&
        (review.forUser === null || typeof review.forUser === 'string')
      );
    case 'question':
      return (
        isRecord(question) &&
        (question.forWorker === null || typeof question.forWorker === 'string') &&
        question.across == null &&
        typeof question.count === 'number' &&
        (question.waitedMinutes === null || typeof question.waitedMinutes === 'number')
      );
    case 'reply':
      return (
        isRecord(reply) &&
        (reply.why === 'answer' || reply.why === 'settled' || (reply.why === 'worker' && isWorkerName(reply.worker)))
      );
    case 'router_stopped':
      return isRecord(router) && typeof router.waiting === 'boolean';
    default:
      return true;
  }
}

export const isReportKind = (value: unknown): value is CoordinatorReportKind | null =>
  value === null || value === 'plan' || value === 'result';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Check the same fields for the host's proposed entry and the Web's display. */
export function readNotice(notice: unknown): PushNoticeContent | null {
  if (!isRecord(notice)) return null;
  switch (notice.kind) {
    case 'enabled':
    case 'test':
      return { kind: notice.kind };
    case 'herdr':
      return isHerdrNotice(notice) ? notice : null;
    case 'attention':
      return isAttention(notice) ? notice : null;
    case 'coordinator':
      return isCoordinatorNotice(notice) ? notice : null;
    default:
      return null;
  }
}

function focusOf({ event, ref, reply }: CoordinatorNotice): CoordinatorFocus {
  const n = Number(COORDINATOR_REF[event]!.exec(ref)![1]);
  switch (event) {
    case 'review':
      return { kind: 'request', n };
    case 'question_reminder':
      return { kind: ref.startsWith('Q') ? 'question' : 'request', n };
    case 'reply':
      return reply?.why === 'worker' ? { kind: 'worker', name: reply.worker! } : { kind: 'reply', n };
    case 'router_stopped':
      return { kind: 'router' };
    case 'flag':
    case 'question':
      return { kind: event, n };
  }
}

export function noticeTarget(notice: PushNoticeContent): NoticeTarget {
  switch (notice.kind) {
    case 'enabled':
    case 'test':
      return { kind: 'notifications' };
    case 'herdr':
      return { kind: 'herdr', deviceId: notice.device.id, paneId: notice.agent.paneId };
    case 'attention':
      return { kind: 'issue', issueId: notice.issue.id };
    case 'coordinator':
      if (notice.event === 'question_reminder' && notice.question?.across) return { kind: 'waits' };
      return { kind: 'coordinator', coordinatorId: notice.coordinator.id, focus: focusOf(notice) };
  }
}

/** What the host proposes to open. The page still checks the pairing, version and login. */
export function entryOf({ hostId, apiVersion, notice }: PushEnvelope): string {
  const host = hostId ?? 'local';
  const content = readNotice(notice);
  if (!content || !isHost(host) || !Number.isSafeInteger(apiVersion) || apiVersion < FIRST_NOTICE_VERSION) return '/';
  const target = noticeTarget(content);
  if (target.kind === 'notifications' && apiVersion < NOTIFICATIONS_PAGE_SINCE) target.kind = 'account';
  return noticeEntryUrl({ host, version: apiVersion, target });
}
