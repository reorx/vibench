import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { notificationKey, tappedNotice } from '../src/lib/tapped-notice.ts';
import { coordinatorNotices, pushEnvelopes } from '@vibench/connection/fixtures/push';
import { LOCAL_OWNER, pageNotice, pushDisplay } from '../src/lib/push-notice.ts';

const item = (n: number, id = 'crd_1', event: 'question' | 'question_reminder' = 'question') => ({
  key: id + ':' + n,
  event,
  entry: '/notification?host=local&version=234&coordinator=' + id + '&question=' + n,
});
const a = item(1),
  b = item(2),
  c = item(3);

it('第一次只记，之后只认新少的一条，图标打开、少几条、已经处理过都不动', () => {
  const list = [a, b, c];
  const present = new Set([b.key, c.key]);
  const first = tappedNotice(list, present, undefined);
  expect(first).toEqual({ missing: [a.key] });
  expect(tappedNotice(list, present, first.missing).open).toBeUndefined();
  expect(tappedNotice(list, new Set(), first.missing)).toEqual({ missing: [a.key, b.key, c.key] });
  const next = tappedNotice(list, new Set([c.key]), first.missing);
  expect(next).toEqual({ open: b, missing: [a.key, b.key] });
  expect(tappedNotice(list, new Set([c.key]), next.missing).open).toBeUndefined();
  expect(tappedNotice([c], new Set([c.key]), next.missing)).toEqual({ missing: [] });
});
it('整台主机只认最后一条重复提醒的点击，首次提问不受影响', () => {
  const old = item(2, 'crd_1', 'question_reminder');
  const latest = item(3, 'crd_1', 'question_reminder');
  const other = item(1, 'crd_2', 'question_reminder');
  const list = [a, old, other, latest];
  expect(tappedNotice(list, new Set([a.key, other.key, latest.key]), []).open).toBeUndefined();
  expect(tappedNotice(list, new Set([a.key, other.key]), []).open).toBe(latest);
  expect(tappedNotice(list, new Set([a.key, latest.key]), []).open).toBeUndefined();
  expect(tappedNotice(list, new Set([other.key, latest.key]), []).open).toBe(a);
});
it('任意名单最多打开一条，而且只能打开这次新消失的那条', () => {
  fc.assert(
    fc.property(fc.array(fc.tuple(fc.boolean(), fc.boolean()), { maxLength: 100 }), (rows) => {
      const list = rows.map((_, i) => item(i + 1));
      const present = new Set(list.filter((_, i) => rows[i]![0]).map((n) => n.key));
      const previous = list.filter((_, i) => rows[i]![1]).map((n) => n.key);
      const next = tappedNotice(list, present, previous);
      const gone = list.filter((_, i) => !rows[i]![0] && !rows[i]![1]);
      expect(next.open).toEqual(gone.length === 1 ? gone[0] : undefined);
      expect(tappedNotice(list, present, next.missing).open).toBeUndefined();
    }),
  );
});
it('页面、推送和系统自带的通知都能读到同一条的 key，旧数据和其他主机不算', () => {
  const envelope = pushEnvelopes.localCoordinatorQuestion;
  const key = coordinatorNotices.question.noticeId;
  const page = pageNotice(coordinatorNotices.question, null, 0)!.data;
  const sw = pushDisplay(JSON.stringify(envelope), LOCAL_OWNER, 0).data;
  for (const data of [page, sw, envelope]) {
    expect(notificationKey(data, null)).toBe(key);
    expect(notificationKey(data, 'another')).toBeUndefined();
  }
  for (const data of [null, {}, { ...page, key: undefined }, pushEnvelopes.localAttention]) {
    expect(notificationKey(data, null)).toBeUndefined();
  }
});
