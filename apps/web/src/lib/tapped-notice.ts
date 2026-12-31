import type { PushNoticeEntry } from './api/types.ts';

/** A page or worker writes NoticeData. Safari can also display the envelope as it came. */
export function notificationKey(data: unknown, hostId: string | null): string | undefined {
  if (!data || typeof data !== 'object' || !('hostId' in data) || data.hostId !== hostId) return;
  if ('kind' in data && data.kind === 'vibench-notice')
    return 'key' in data && typeof data.key === 'string' ? data.key : undefined;
  if (!('notice' in data)) return;
  const { notice } = data;
  if (
    notice &&
    typeof notice === 'object' &&
    'kind' in notice &&
    notice.kind === 'coordinator' &&
    'noticeId' in notice &&
    typeof notice.noticeId === 'string'
  )
    return notice.noticeId;
}

/** Sent oldest first. Keep all absences, including ambiguous ones, so a later return cannot replay them. */
export function tappedNotice(
  notices: readonly PushNoticeEntry[],
  present: ReadonlySet<string>,
  previous: readonly string[] | undefined,
): { missing: string[]; open?: PushNoticeEntry } {
  const absent = notices.filter((n) => !present.has(n.key));
  const missing = absent.map((n) => n.key);
  if (!previous) return { missing };

  // A single tag per host, even when the oldest item has changed hands.
  const latest = notices.findLast((n) => n.event === 'question_reminder');
  const seen = new Set(previous);
  const gone = absent.filter((n) => !seen.has(n.key) && (n.event !== 'question_reminder' || latest === n));
  return gone.length === 1 ? { missing, open: gone[0] } : { missing };
}
