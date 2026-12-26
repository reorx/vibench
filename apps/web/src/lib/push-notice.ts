import { readPushEnvelope } from '@vibench/connection/push';
import { API_VERSION } from '@vibench/connection/version';
import { paths, v1 } from '../app/paths.ts';
import type { PushNoticeContent } from './api/types.ts';
import { attentionLabel, waitingDetail } from './attention.ts';
import { isReportKind, remindWords, waitWords } from './report-kinds.ts';
import { askWords, reviewTitle } from './review-words.ts';

// What a Web Push says (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」; the words are
// kb/plans/2026-10-28-public-access/web-push.md's PRD 4). Every push is the fixed envelope
// { apiVersion, hostId, notice } (@vibench/connection/push reads its shell). The notice inside is
// put into words only when it belongs to this page's notifications now (NoticeOwner: the local
// entrance's carry hostId null, a hosted page's the host it is paired with, while they are on) and
// its version is this page's; then the card's own attentionLabel and waitingDetail say it, so a
// notification and the card never differ. Anything else still shows one, with nothing of the
// business in it. An open page shows a Coordinator's notice by itself in the same words (pageNotice).
// Runs in the service worker: nothing here may touch the DOM.

/**
 * Whose notifications this page shows now, as the service worker reads it: the local page's are
 * fixed; a hosted page's are the public record beside its pairing in IndexedDB (lib/tunnel/store.ts).
 */
export interface NoticeOwner {
  mode: 'local' | 'hosted';
  /** The pairing's generation (0 on the local page): a click's message carries it for the page to check. */
  generation: number;
  /** The host a hosted page is paired with; null after a disconnect, and on the local page. */
  activeHostId: string | null;
  /** Turned on here for this pairing (a hosted page's), and not turned off or disconnected since. */
  notificationEnabled: boolean;
}

/** The local page's: the local entrance's notifications (hostId null), on for as long as the browser has its subscription. */
export const LOCAL_OWNER: NoticeOwner = { mode: 'local', generation: 0, activeHostId: null, notificationEnabled: true };

/** What a notification carries for its click (Notification.data); the path is made here, never taken from the push. */
export interface NoticeData {
  kind: 'vibench-notice';
  /** The envelope's host, when its shell could be read: the click checks it against the owner again. */
  hostId: string | null;
  apiVersion: number | null;
  /** Where it is about: an Issue, a herdr Agent, the notifications page, or the home page for anything not read. */
  path: string;
}

export interface NoticeDisplay {
  title: string;
  body: string;
  /** One notification per Issue or herdr pane: a newer one takes the place of the one before. */
  tag?: string;
  renotify?: boolean;
  data: NoticeData;
}

export const NOTICE_ICON = '/icons/icon-192.png';

/** A notification as `showNotification` takes it, beside its title. */
export function notificationOptions(shown: NoticeDisplay): NotificationOptions & { renotify?: boolean } {
  return {
    body: shown.body,
    ...(shown.tag === undefined ? {} : { tag: shown.tag, ...(shown.renotify ? { renotify: true } : {}) }),
    icon: NOTICE_ICON,
    data: shown.data,
  };
}

/** The words of a notice that belongs here, before the click's data is added. */
export interface ContentDisplay {
  title: string;
  body: string;
  tag?: string;
  renotify?: boolean;
  path: string;
}

/** A push that cannot be read, or is of another version, still shows something: Safari drops a subscription after a few silent pushes. */
export const GENERIC_TEXT = { title: 'Vibench', body: 'Vibench 有新的待处理事项。' } as const;

/** A push of a host this page is no longer paired with: nothing of its Issue or project is shown. */
export const OTHER_HOST_TEXT = { title: 'Vibench', body: '这条通知来自之前的主机。' } as const;

/** The notifications from hosts before take one place: a disconnect may leave a few queued. */
const OTHER_HOST_TAG = 'vibench:other-host';

/** The notification for a push's text, read against whose notifications this page shows now (null: unreadable). */
export function pushDisplay(
  text: string | null,
  owner: NoticeOwner | null,
  now: number,
  apiVersion: number = API_VERSION,
): NoticeDisplay {
  const envelope = text === null ? null : readPushEnvelope(text);
  if (!envelope) return { ...GENERIC_TEXT, data: noticeData(null, null, paths.home()) };
  const { hostId } = envelope;
  const generic = { ...GENERIC_TEXT, data: noticeData(hostId, envelope.apiVersion, paths.home()) };
  if (!owner) return generic;
  const belongs = noticeBelongs(hostId, owner);
  if (belongs === 'other_host')
    return { ...OTHER_HOST_TEXT, tag: OTHER_HOST_TAG, data: noticeData(hostId, envelope.apiVersion, paths.home()) };
  if (belongs === 'off' || envelope.apiVersion !== apiVersion) return generic;
  const content = contentDisplay(envelope.notice, hostId ?? 'local', now);
  if (!content) return generic;
  const { path, ...shown } = content;
  return { ...shown, data: noticeData(hostId, envelope.apiVersion, path) };
}

/** The notification an open page shows itself for a notice of its own host (null: the local page): the push's, word for word. */
export function pageNotice(notice: PushNoticeContent, hostId: string | null, now: number): NoticeDisplay | null {
  const content = contentDisplay(notice, hostId ?? 'local', now);
  if (!content) return null;
  const { path, ...shown } = content;
  return { ...shown, data: noticeData(hostId, API_VERSION, path) };
}

/**
 * Whether a push from `hostId` (null: the local entrance) belongs to this page's notifications now:
 * the local page takes only null, a hosted page only its paired host's; `off` is its own host with
 * the notifications turned off here since.
 */
export function noticeBelongs(hostId: string | null, owner: NoticeOwner): 'current' | 'other_host' | 'off' {
  if (owner.mode === 'local') return hostId === null ? 'current' : 'other_host';
  if (hostId === null || hostId !== owner.activeHostId) return 'other_host';
  return owner.notificationEnabled ? 'current' : 'off';
}

/**
 * The words for a notice of this page's version, from `scope` (the host's ID, or local); null for
 * one it cannot read. The tag keeps two hosts' notifications for the same Issue ID apart.
 */
export function contentDisplay(notice: unknown, scope: string, now: number): ContentDisplay | null {
  if (!isRecord(notice)) return null;
  switch (notice.kind) {
    case 'enabled':
      return { title: '通知已开启', body: '有 Issue 等你处理时，这台设备会收到通知。', path: paths.notifications() };
    case 'test':
      return { title: 'Vibench', body: '这是一条测试通知。', path: paths.notifications() };
    case 'herdr':
      return isHerdrNotice(notice) ? herdrDisplay(notice, scope) : null;
    case 'attention':
      return isAttention(notice) ? attentionDisplay(notice, scope, now) : null;
    case 'coordinator':
      return isCoordinatorNotice(notice) ? coordinatorDisplay(notice, scope) : null;
    default:
      return null;
  }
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
function herdrDisplay({ device, agent, showDevice }: HerdrNotice, scope: string): ContentDisplay {
  return {
    title: `${agent.name || agent.tab} 在等你`,
    body: [showDevice ? device.name : null, agent.workspace, agent.tab].filter(part => part !== null).join(' · '),
    tag: `vibench:${scope}:herdr:${device.id}:${agent.paneId}`,
    renotify: true,
    path: v1.herdrAgent(device.id, agent.paneId),
  };
}

type AttentionNotice = Extract<PushNoticeContent, { kind: 'attention' }>;

function attentionDisplay({ projectName, issue, glance }: AttentionNotice, scope: string, now: number): ContentDisplay {
  // The device a refused resume names, as the card has it; 设备 when the notice carries none.
  const detail = waitingDetail({ ...issue, session: issue.session ?? null }, glance ?? {}, now, issue.session?.deviceName ?? undefined);
  const heading = `${projectName} · ${attentionLabel(issue.attention.reason)}`;
  return {
    title: `#${issue.number} ${issue.title}`,
    body: detail ? `${heading}\n${detail}` : heading,
    tag: `vibench:${scope}:${issue.id}`,
    renotify: true,
    path: v1.issue(issue.id),
  };
}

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
    typeof issue.number === 'number' && Number.isSafeInteger(issue.number) && issue.number > 0 &&
    typeof issue.title === 'string' &&
    isRecord(issue.attention) &&
    typeof issue.attention.reason === 'string' &&
    (data.glance === undefined || isRecord(data.glance))
  );
}

type CoordinatorNotice = Extract<PushNoticeContent, { kind: 'coordinator' }>;
type Question = NonNullable<CoordinatorNotice['question']>;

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

/**
 * The fields of its event are checked here too: the display reads them as there. A Mac before API 214 sends no kind
 * of its files: they read as files of no kind.
 */
function isCoordinatorNotice(data: unknown): data is CoordinatorNotice {
  if (!isRecord(data)) return false;
  const { coordinator, event, question, review, reply, router } = data;
  if (!isRecord(coordinator) || !isCoordinatorId(coordinator.id)) return false;
  if (coordinator.title !== null && typeof coordinator.title !== 'string') return false;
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

/**
 * A Coordinator's notice: what is waiting, before whose it is, for the system cuts a long title off at its end; the
 * start of it; and the work page at that thing. One notification per thing (a group, a request to review, all reminders, a Flag, a reply, a stop):
 * telling it again
 * takes the place of the one before.
 */
function coordinatorDisplay(notice: CoordinatorNotice, scope: string): ContentDisplay {
  const { coordinator, event, ref, text } = notice;
  const n = Number(COORDINATOR_REF[event]!.exec(ref)![1]);
  const page = { title: '', body: text, path: paths.coordinator(coordinator.id) };
  switch (notice.event) {
    case 'review': {
      const { count, kind, forUser } = notice.review!;
      page.title = waitWords({ count, kind });
      page.body = reviewTitle(text, count) + (forUser ? `\n${askWords({ forUser })}` : '');
      page.path = paths.coordinator(coordinator.id, { target: { kind: 'request', n } });
      break;
    }
    case 'question_reminder':
      if (notice.question!.files > 0) {
        Object.assign(page, reminderWords(notice.question!, ref, text));
        page.path = paths.coordinator(coordinator.id, {
          target: { kind: ref.startsWith('Q') ? 'question' : 'request', n },
        });
        break;
      }
    // Falls through: Questions alone read as when they were asked, with how long ago.
    case 'question': {
      const { forWorker, count, waitedMinutes } = notice.question!;
      page.title = count > 1 ? `${count} 个问题等你回答` : '有问题等你回答';
      page.body = forWorker ? `${forWorker} 问：${text}` : text;
      if (waitedMinutes !== null) {
        const prefix = event === 'question_reminder' && count > 1 ? '最久的' : '';
        page.body += `\n${prefix}已经等了 ${waitedMinutes} 分钟`;
      }
      page.path = paths.coordinator(coordinator.id, { target: { kind: 'question', n } });
      break;
    }
    case 'reply': {
      const { why, worker } = notice.reply!;
      page.title = why === 'worker' ? `${worker} 回复了你` : why === 'answer' ? 'Coordinator 回复了你' : 'Coordinator 回复了，事情都停下来了';
      page.path =
        why === 'worker'
          ? `${paths.coordinator(coordinator.id)}?${new URLSearchParams({ worker: worker! })}`
          : paths.coordinator(coordinator.id, { target: { kind: 'reply', n } });
      break;
    }
    case 'flag':
      page.title = `${ref} 挡住了进展`;
      page.path = paths.coordinator(coordinator.id, { target: { kind: 'flag', n } });
      break;
    case 'router_stopped':
      page.title = notice.router!.waiting ? 'Coordinator 在等额度，要你处理' : 'Coordinator 停下了，要你处理';
      page.body = text || '打开看看怎么继续';
      page.path = paths.coordinator(coordinator.id, { target: { kind: 'router' } });
      break;
  }
  return {
    title: `${page.title} · ${coordinator.title ?? '新的 Coordinator'}`,
    body: page.body,
    tag: `vibench:${scope}:crd:${coordinator.id}:${event}${event === 'question_reminder' ? '' : ':' + ref}`,
    renotify: true,
    path: page.path,
  };
}

/** 「1 个文件和 3 个问题还在等你」, 「2 份方案还在等你批准」, with files among what waits; then what waited longest, and how long. */
function reminderWords({ forWorker, count, files, filesKind, waitedMinutes }: Question, ref: string, text: string) {
  const what = ref.startsWith('Q') && forWorker ? `${forWorker} 问：${text}` : text;
  const waited = `已经等了 ${waitedMinutes} 分钟`;
  return {
    title: count > 0 ? `${files} 个文件和 ${count} 个问题还在等你` : remindWords({ count: files, kind: filesKind }),
    body: files + count > 1 ? `最久的${waited}：${what}` : `${what}\n${waited}`,
  };
}

function noticeData(hostId: string | null, apiVersion: number | null, path: string): NoticeData {
  return { kind: 'vibench-notice', hostId, apiVersion, path };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
