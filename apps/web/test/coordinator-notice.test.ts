import { describe, expect, it } from 'vitest';
import { API_VERSION } from '@vibench/connection/version';
import { coordinatorNotices, digest, pushEnvelopes } from '@vibench/connection/fixtures/push';
import { paths } from '../src/app/paths.ts';
import { contentDisplay, GENERIC_TEXT, LOCAL_OWNER, pushDisplay } from '../src/lib/push-notice.ts';
import { clickEntry, noticeEntryUrl, noticeRoute, readNoticeEntry } from '../src/lib/notice-intent.ts';

// A Coordinator's notice (kb/plans/coordinator/http-and-push.md「通知」, 11b): its words, one notification per
// thing (the tag), and where a click goes: through the notification entry, checked against the host, to
// the work page at the thing (the Question's answer card, the Flag, the Router's stop, the Worker's session).

const id = coordinatorNotices.question.coordinator.id;

/** Where a click on the push of this envelope goes on the local page, after the entry page checked it. */
function landing(envelope: object): string {
  const display = pushDisplay(JSON.stringify(envelope), LOCAL_OWNER, 0);
  const entry = clickEntry(display.data, LOCAL_OWNER);
  const route = noticeRoute(entry.slice(entry.indexOf('?')), 'local');
  return route.kind === 'go' ? route.to : route.kind;
}

describe('a Coordinator notice', () => {
  it('a Question group waiting the second time: who asks, how many, how long; one tag for every time it is told', () => {
    expect(contentDisplay(coordinatorNotices.question, 'local', 0)).toEqual({
      title: '2 个问题等你回答 · 结账页改版',
      body: 'checkout 问：支付先接 Stripe 还是 Adyen？\n已经等了 35 分钟',
      tag: `vibench:local:crd:${id}:question:Q2`,
      renotify: true,
      path: paths.coordinator(id, { target: { kind: 'question', n: 2 } }),
    });
    const first = {
      ...coordinatorNotices.question,
      occurrence: 1,
      question: { forWorker: null, count: 1, askedEntry: 41, waitedMinutes: null },
    };
    expect(contentDisplay(first, 'rh_host', 0)).toMatchObject({
      title: '有问题等你回答 · 结账页改版',
      body: '支付先接 Stripe 还是 Adyen？',
      tag: `vibench:rh_host:crd:${id}:question:Q2`,
    });
  });

  it('a reply, a Flag, a stopped Router: their words and the place each opens', () => {
    expect(contentDisplay(coordinatorNotices.reply, 'local', 0)).toMatchObject({
      title: 'Coordinator 回复了，事情都停下来了 · 结账页改版',
      body: '三个 Task 都做完了，合并请求在 checkout 分支上。',
      path: paths.coordinator(id, { target: { kind: 'reply', n: 57 } }),
    });
    expect(
      contentDisplay({ ...coordinatorNotices.reply, reply: { why: 'answer', worker: null } }, 'local', 0),
    ).toMatchObject({
      title: 'Coordinator 回复了你 · 结账页改版',
    });
    const worker = { ...coordinatorNotices.reply, reply: { why: 'worker', worker: 'checkout' } };
    expect(contentDisplay(worker, 'local', 0)).toMatchObject({
      title: 'checkout 回复了你 · 结账页改版',
      path: `${paths.coordinator(id)}?worker=checkout`,
    });
    expect(contentDisplay(coordinatorNotices.flag, 'local', 0)).toMatchObject({
      title: 'F1 挡住了进展 · 结账页改版',
      body: '卡号不能经过我们的服务器',
      tag: `vibench:local:crd:${id}:flag:F1`,
      path: paths.coordinator(id, { target: { kind: 'flag', n: 1 } }),
    });
    expect(contentDisplay(coordinatorNotices.routerStopped, 'local', 0)).toMatchObject({
      title: 'Coordinator 停下了，要你处理 · 新的 Coordinator',
      body: 'API Error: 500',
      path: paths.coordinator(id, { target: { kind: 'router' } }),
    });
    const waiting = { ...coordinatorNotices.routerStopped, text: '', router: { code: 'usage_limit', waiting: true } };
    expect(contentDisplay(waiting, 'local', 0)).toMatchObject({
      title: 'Coordinator 在等额度，要你处理 · 新的 Coordinator',
      body: '打开看看怎么继续',
    });
  });

  it('a click goes through the entry to the work page at the thing; another host’s does not', () => {
    expect(landing(pushEnvelopes.localCoordinatorQuestion)).toBe(
      paths.coordinator(id, { target: { kind: 'question', n: 2 } }),
    );
    expect(landing(pushEnvelopes.localCoordinatorFlag)).toBe(paths.coordinator(id, { target: { kind: 'flag', n: 1 } }));
    expect(landing(pushEnvelopes.localCoordinatorRouter)).toBe(paths.coordinator(id, { target: { kind: 'router' } }));
    expect(landing(pushEnvelopes.localCoordinatorReply)).toBe(
      paths.coordinator(id, { target: { kind: 'reply', n: 57 } }),
    );
    expect(
      landing({
        ...pushEnvelopes.localCoordinatorReply,
        notice: { ...coordinatorNotices.reply, reply: { why: 'worker', worker: 'checkout' } },
      }),
    ).toBe(`${paths.coordinator(id)}?worker=checkout`);
    const entry = clickEntry(
      pushDisplay(JSON.stringify(pushEnvelopes.localCoordinatorFlag), LOCAL_OWNER, 0).data,
      LOCAL_OWNER,
    );
    expect(noticeRoute(entry.slice(entry.indexOf('?')), 'rh_' + 'a'.repeat(43))).toEqual({ kind: 'other_host' });
  });

  it('an entry takes one Coordinator and one place in it, with IDs of the right shape only', () => {
    const base = `?host=local&version=${API_VERSION}&coordinator=${id}`;
    expect(readNoticeEntry(base + '&question=2')?.target).toEqual({
      kind: 'coordinator',
      coordinatorId: id,
      focus: { kind: 'question', n: 2 },
    });
    expect(readNoticeEntry(base)?.target).toEqual({ kind: 'coordinator', coordinatorId: id, focus: null });
    for (const tail of [
      '&question=0',
      '&question=2&flag=1',
      '&focus=elsewhere',
      '&worker=Bad_Name',
      '&question=1.5',
      '&issue=iss_1',
    ])
      expect(readNoticeEntry(base + tail), tail).toBeNull();
    expect(readNoticeEntry(`?host=local&version=${API_VERSION}&coordinator=../x`)).toBeNull();
    expect(readNoticeEntry(`?host=local&version=${API_VERSION}&question=2`)).toBeNull();
    const target = {
      kind: 'coordinator' as const,
      coordinatorId: id,
      focus: { kind: 'worker' as const, name: 'checkout' },
    };
    expect(
      readNoticeEntry(noticeEntryUrl({ host: 'local', version: API_VERSION, target }).split('?')[1]!)?.target,
    ).toEqual(target);
  });

  it('nothing it cannot read: a bad ID or ref, an unknown event, is the generic notification', () => {
    for (const notice of [
      { ...coordinatorNotices.flag, coordinator: { id: '../issues', title: 'x' } },
      { ...coordinatorNotices.flag, ref: 'Q1' },
      { ...coordinatorNotices.question, ref: 'E:3' },
      { ...coordinatorNotices.reply, ref: 'F1' },
      { ...coordinatorNotices.flag, event: 'other' },
      { ...coordinatorNotices.reply, reply: { why: 'worker', worker: '../x' } },
      // Names every object has (inherited), and a ref that only reads as one once made a string.
      { ...coordinatorNotices.flag, event: 'constructor' },
      { ...coordinatorNotices.flag, event: '__proto__' },
      { ...coordinatorNotices.flag, event: 'toString' },
      { ...coordinatorNotices.flag, event: 'hasOwnProperty' },
      { ...coordinatorNotices.flag, ref: ['F1'] },
    ]) {
      expect(contentDisplay(notice, 'local', 0)).toBeNull();
      // What the service worker shows for it: the generic notification, to the home page.
      const envelope = JSON.stringify({ ...pushEnvelopes.localCoordinatorFlag, notice });
      expect(pushDisplay(envelope, LOCAL_OWNER, 0)).toEqual({
        ...GENERIC_TEXT,
        data: { kind: 'vibench-notice', hostId: null, apiVersion: API_VERSION, path: paths.home() },
      });
    }
  });
});

it('合并的推送从通知入口落到待处理', () => {
  expect(landing({ ...pushEnvelopes.localCoordinatorReminder, notice: digest })).toBe('/?list=waits');
});
