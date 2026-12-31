import { NOTICE_PATH, noticeEntryUrl, readNoticeEntry } from '@vibench/connection/notice-entry';
import { API_VERSION } from '@vibench/connection/version';
import type { ApiClient } from '@/lib/api/client.ts';
import type { PushNoticeEntry } from '@/lib/api/types.ts';
import { readNoticeMessage } from '@/lib/notice-intent.ts';
import type { NoticeOwner } from '@/lib/push-notice.ts';
import type { PushStream } from '@/lib/stream.ts';
import { notificationKey, tappedNotice } from '@/lib/tapped-notice.ts';
import { bytesBase64url } from '@/lib/tunnel/keys.ts';

interface Options {
  stream: Pick<PushStream, 'connectionId' | 'watch'>;
  api: Pick<ApiClient, 'pushNotices' | 'pushNoticeOpened'>;
  owner(): Promise<NoticeOwner | null>;
  endpoint(): Promise<string | undefined>;
  notifications(): Promise<{ data: unknown }[]>;
  open(entry: string): unknown;
}

const STORAGE = 'vibench.notice-return';

function previous(scope: string): string[] | undefined {
  const raw = localStorage.getItem(STORAGE);
  if (!raw) return;
  const saved = JSON.parse(raw);
  if (
    saved?.scope === scope &&
    Array.isArray(saved.missing) &&
    saved.missing.every((k: unknown) => typeof k === 'string')
  )
    return saved.missing;
}

function validEntry({ key, entry, event }: PushNoticeEntry, hostId: string | null): boolean {
  const parsed = readNoticeEntry(entry.slice(NOTICE_PATH.length));
  return (
    parsed?.host === (hostId ?? 'local') &&
    parsed.version === API_VERSION &&
    ((parsed.target?.kind === 'waits' && event === 'question_reminder') ||
      (parsed.target?.kind === 'coordinator' && key.startsWith(parsed.target.coordinatorId + ':'))) &&
    noticeEntryUrl(parsed) === entry
  );
}

interface Visit {
  suppressed: boolean;
  connection?: string;
}

/** WebKit can resume a suspended page without delivering a click or loading the notification URL.
 * Check once on each return, after the authenticated stream opens. A later visit supersedes any pending read. */
export function watchNoticeReturn({ stream, api, owner, endpoint, notifications, open }: Options) {
  let visit: Visit | undefined;

  async function compare(turn: Visit, connection: string) {
    const active = () => visit === turn && stream.connectionId === connection;
    const pairing = await owner();
    if (!pairing?.notificationEnabled || !active()) return;
    const { activeHostId: hostId, generation } = pairing;
    const url = await endpoint();
    if (!url || !active()) return;
    // One bounded record. Never put the subscription URL in storage.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
    const scope = [hostId ?? 'local', generation, bytesBase64url(new Uint8Array(digest))].join(':');
    if (!active()) return;
    const { notices } = await api.pushNotices(url);
    if (!active()) return;
    const present = new Set<string>();
    for (const n of await notifications()) {
      const key = notificationKey(n.data, hostId);
      if (key) present.add(key);
    }
    const current = await owner();
    if (
      !active() ||
      !current?.notificationEnabled ||
      current.activeHostId !== hostId ||
      current.generation !== generation
    )
      return;
    if (url !== (await endpoint()) || !active()) return;
    const result = tappedNotice(notices, present, previous(scope));
    localStorage.setItem(STORAGE, JSON.stringify({ scope, missing: result.missing }));
    visit = undefined;
    if (!result.open || turn.suppressed || window.location.pathname === NOTICE_PATH || !validEntry(result.open, hostId))
      return;
    await open(result.open.entry);
    if (stream.connectionId === connection) await api.pushNoticeOpened(url, result.open.key);
  }

  function check() {
    const id = stream.connectionId;
    if (!visit || !id || visit.connection === id) return;
    visit.connection = id;
    // A failed read or write gives no basis to infer a click. Don't log the endpoint.
    void compare(visit, id).catch(() => console.warn('could not check notices on return'));
  }
  function visibility() {
    visit =
      document.visibilityState === 'visible' ? { suppressed: window.location.pathname === NOTICE_PATH } : undefined;
    check();
  }
  function suppress() {
    if (visit) visit.suppressed = true;
  }
  function onMessage(event: MessageEvent<unknown>) {
    if (readNoticeMessage(event.data)) suppress();
  }
  const unwatch = stream.watch(check);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pointerdown', suppress, true);
  window.addEventListener('keydown', suppress, true);
  navigator.serviceWorker?.addEventListener('message', onMessage);
  visibility();
  return () => {
    visit = undefined;
    unwatch();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pointerdown', suppress, true);
    window.removeEventListener('keydown', suppress, true);
    navigator.serviceWorker?.removeEventListener('message', onMessage);
  };
}
