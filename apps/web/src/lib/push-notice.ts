import { type NoticeTarget, noticeTarget, readNotice } from '@vibench/connection/notice-entry';
import { GENERIC_TEXT, readPush } from '@vibench/connection/push';
import { API_VERSION } from '@vibench/connection/version';
import { paths, v1 } from '../app/paths.ts';
import type { PushNoticeContent } from './api/types.ts';
import { notificationKey } from './tapped-notice.ts';
import { attentionLabel, waitingDetail } from './attention.ts';
import { formatSpan } from './format.ts';
import { nameInList } from './coordinator-name.ts';
import { remindWords, waitWords } from './report-kinds.ts';
import { askWords, reviewTitle } from './review-words.ts';

export { isHerdrId, isIssueId, isCoordinatorId, isWorkerName } from '@vibench/connection/notice-entry';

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
  key?: string;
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
export { GENERIC_TEXT };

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
  const envelope = text === null ? null : readPush(text);
  if (!envelope) return { ...GENERIC_TEXT, data: noticeData(null, null, paths.home()) };
  const { hostId } = envelope;
  const key = notificationKey(envelope, hostId);
  const generic = { ...GENERIC_TEXT, data: noticeData(hostId, envelope.apiVersion, paths.home()) };
  if (!owner) return generic;
  const belongs = noticeBelongs(hostId, owner);
  if (belongs === 'other_host')
    return { ...OTHER_HOST_TEXT, tag: OTHER_HOST_TAG, data: noticeData(hostId, envelope.apiVersion, paths.home()) };
  if (belongs === 'off') return generic;
  if (envelope.apiVersion !== apiVersion)
    return { ...GENERIC_TEXT, data: noticeData(hostId, envelope.apiVersion, paths.home(), key) };
  const content = contentDisplay(envelope.notice, hostId ?? 'local', now);
  if (!content) return generic;
  const { path, ...shown } = content;
  return { ...shown, data: noticeData(hostId, envelope.apiVersion, path, key) };
}

/** The notification an open page shows itself for a notice of its own host (null: the local page): the push's, word for word. */
export function pageNotice(notice: PushNoticeContent, hostId: string | null, now: number): NoticeDisplay | null {
  const content = contentDisplay(notice, hostId ?? 'local', now);
  if (!content) return null;
  const { path, ...shown } = content;
  return {
    ...shown,
    data: noticeData(hostId, API_VERSION, path, notice.kind === 'coordinator' ? notice.noticeId : undefined),
  };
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
  const content = readNotice(notice);
  if (!content) return null;
  return { ...words(content, scope, now), path: noticePath(noticeTarget(content)) };
}

/** The path stored with a notification is also the path opened after checking its entry. */
export function noticePath(target: NoticeTarget): string {
  if (target.kind === 'waits') return paths.waits();
  if (target.kind === 'herdr') return v1.herdrAgent(target.deviceId, target.paneId);
  if (target.kind === 'issue') return v1.issue(target.issueId);
  if (target.kind === 'coordinator') {
    const { coordinatorId, focus } = target;
    if (focus?.kind === 'worker')
      return `${paths.coordinator(coordinatorId)}?${new URLSearchParams({ worker: focus.name })}`;
    return paths.coordinator(coordinatorId, focus ? { target: focus } : {});
  }
  return target.kind === 'account' ? paths.account() : paths.notifications();
}

type Words = Omit<ContentDisplay, 'path'>;

function words(notice: PushNoticeContent, scope: string, now: number): Words {
  switch (notice.kind) {
    case 'enabled':
      return { title: '通知已开启', body: '有 Issue 等你处理时，这台设备会收到通知。' };
    case 'test':
      return { title: 'Vibench', body: '这是一条测试通知。' };
    case 'herdr':
      return herdrDisplay(notice, scope);
    case 'attention':
      return attentionDisplay(notice, scope, now);
    case 'coordinator':
      return coordinatorDisplay(notice, scope);
  }
}

type HerdrNotice = Extract<PushNoticeContent, { kind: 'herdr' }>;
function herdrDisplay({ device, agent, showDevice }: HerdrNotice, scope: string): Words {
  return {
    title: `${agent.name || agent.tab} 在等你`,
    body: [showDevice ? device.name : null, agent.workspace, agent.tab].filter((part) => part !== null).join(' · '),
    tag: `vibench:${scope}:herdr:${device.id}:${agent.paneId}`,
    renotify: true,
  };
}

type AttentionNotice = Extract<PushNoticeContent, { kind: 'attention' }>;

function attentionDisplay({ projectName, issue, glance }: AttentionNotice, scope: string, now: number): Words {
  // The device a refused resume names, as the card has it; 设备 when the notice carries none.
  const detail = waitingDetail(
    { ...issue, session: issue.session ?? null },
    glance ?? {},
    now,
    issue.session?.deviceName ?? undefined,
  );
  const heading = `${projectName} · ${attentionLabel(issue.attention.reason)}`;
  return {
    title: `#${issue.number} ${issue.title}`,
    body: detail ? `${heading}\n${detail}` : heading,
    tag: `vibench:${scope}:${issue.id}`,
    renotify: true,
  };
}

type CoordinatorNotice = Extract<PushNoticeContent, { kind: 'coordinator' }>;
type Question = NonNullable<CoordinatorNotice['question']>;

/**
 * A Coordinator's notice: what is waiting, before whose it is, for the system cuts a long title off at its end; the
 * start of it; and the work page at that thing. One notification per thing (a group, a request to review, all reminders, a Flag, a reply, a stop):
 * telling it again
 * takes the place of the one before.
 */
function coordinatorDisplay(notice: CoordinatorNotice, scope: string): Words {
  const { coordinator, event, ref, text } = notice;
  const tag =
    event === 'question_reminder'
      ? `vibench:${scope}:crd:question_reminder`
      : `vibench:${scope}:crd:${coordinator.id}:${event}:${ref}`;
  if (event === 'question_reminder' && notice.question?.across) {
    const { across, count, files, waitedMinutes } = notice.question;
    const names = across.top.map(
      ({ title, project, things }) => `${nameInList(title ?? '新的 Coordinator', project)} ${things} 件`,
    );
    if (across.coordinators > names.length) {
      const rest = count + files - across.top.reduce((n, item) => n + item.things, 0);
      names.push(`另外 ${across.coordinators - names.length} 个共 ${rest} 件`);
    }
    return {
      title: reminderTitle(notice.question),
      body: `${names.join(' · ')}\n最久的等了 ${formatSpan(waitedMinutes! * 60_000)}`,
      tag,
      renotify: true,
    };
  }
  const page = { title: '', body: text };
  switch (notice.event) {
    case 'review': {
      const { count, kind, forUser } = notice.review!;
      page.title = waitWords({ count, kind });
      page.body = reviewTitle(text, count) + (forUser ? `\n${askWords({ forUser })}` : '');
      break;
    }
    case 'question_reminder':
      if (notice.question!.files > 0) {
        Object.assign(page, reminderWords(notice.question!, ref, text));
        break;
      }
    // Falls through: Questions alone read as when they were asked, with how long ago.
    case 'question': {
      const { forWorker, count, waitedMinutes } = notice.question!;
      page.title = count > 1 ? `${count} 个问题等你回答` : '有问题等你回答';
      page.body = forWorker ? `${forWorker} 问：${text}` : text;
      if (waitedMinutes !== null) {
        const prefix = event === 'question_reminder' && count > 1 ? '最久的' : '';
        page.body += `\n${prefix}已经等了 ${formatSpan(waitedMinutes! * 60_000)}`;
      }
      break;
    }
    case 'reply': {
      const { why, worker } = notice.reply!;
      page.title =
        why === 'worker'
          ? `${worker} 回复了你`
          : why === 'answer'
            ? 'Coordinator 回复了你'
            : 'Coordinator 回复了，事情都停下来了';
      break;
    }
    case 'flag':
      page.title = `${ref} 挡住了进展`;
      break;
    case 'router_stopped':
      page.title = notice.router!.waiting ? 'Coordinator 在等额度，要你处理' : 'Coordinator 停下了，要你处理';
      page.body = text || '打开看看怎么继续';
      break;
  }
  return {
    title: `${page.title} · ${nameInList(coordinator.title ?? '新的 Coordinator', coordinator.project)}`,
    body: page.body,
    tag,
    renotify: true,
  };
}

/** 「1 个文件和 3 个问题还在等你」, 「2 份方案还在等你批准」, with files among what waits; then what waited longest, and how long. */
function reminderTitle({ count, files, filesKind }: Question) {
  if (!files) return `${count} 个问题还在等你回答`;
  return count > 0 ? `${files} 个文件和 ${count} 个问题还在等你` : remindWords({ count: files, kind: filesKind });
}

function reminderWords(question: Question, ref: string, text: string) {
  const { forWorker, count, files, waitedMinutes } = question;
  const what = ref.startsWith('Q') && forWorker ? `${forWorker} 问：${text}` : text;
  const waited = `已经等了 ${formatSpan(waitedMinutes! * 60_000)}`;
  return {
    title: reminderTitle(question),
    body: files + count > 1 ? `最久的${waited}：${what}` : `${what}\n${waited}`,
  };
}

function noticeData(hostId: string | null, apiVersion: number | null, path: string, key?: string): NoticeData {
  return { kind: 'vibench-notice', hostId, apiVersion, path, ...(key ? { key } : {}) };
}
