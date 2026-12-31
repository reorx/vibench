import { PUSH_FIXTURE_HOST_ID, applePush, pushEnvelopes } from '@vibench/connection/fixtures/push';
import { API_VERSION } from '@vibench/connection/version';
import { describe, expect, it, vi } from 'vitest';
import { clickEntry, noticeEntryUrl } from '../src/lib/notice-intent.ts';
import { GENERIC_TEXT, LOCAL_OWNER, type NoticeOwner } from '../src/lib/push-notice.ts';
import oldPushes from './fixtures/old-pushes.json' with { type: 'json' };
import { onNotificationClick, onPush, pushData, type NotificationTarget, type WindowClients } from '../sw/handlers.ts';

// The service worker's two handlers (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」):
// every push shows a notification, read against this page's notifications' owner as IndexedDB has it
// now (a hosted page's public record; the local page's is fixed); a click reads the owner again,
// and opens the same-origin entry the page checks once more, in a window of this origin, or a new one.

interface Shown {
  title: string;
  options: NotificationOptions & { renotify?: boolean };
}

function registration() {
  const shown: Shown[] = [];
  return {
    shown,
    showNotification: async (title: string, options: NotificationOptions) => {
      shown.push({ title, options });
    },
  };
}

const text = (value: unknown) => ({ text: () => JSON.stringify(value) });
const NOW = Date.parse('2026-10-28T09:00:00.000Z');
const ORIGIN = 'https://app.vibench.dev';
const OTHER_HOST = `rh_${'Z'.repeat(43)}`;
const ISSUE = (pushEnvelopes.hostedAttention.notice as { issue: { id: string } }).issue.id;

const HOSTED: NoticeOwner = {
  mode: 'hosted',
  generation: 3,
  activeHostId: PUSH_FIXTURE_HOST_ID,
  notificationEnabled: true,
};

/** The owner as IndexedDB answers it, read every time it is asked. */
function owner(...answers: Array<NoticeOwner | null | Error>) {
  let reads = 0;
  const read = async () => {
    const answer = answers[Math.min(reads, answers.length - 1)];
    reads += 1;
    if (answer instanceof Error) throw answer;
    return answer ?? null;
  };
  return Object.defineProperty(read, 'reads', { get: () => reads }) as typeof read & { readonly reads: number };
}

describe('收到推送', () => {
  it('所有种类的文字、tag 和点击入口不变，只有声明式事件需要 navigate', async () => {
    for (const data of Object.values(pushEnvelopes)) {
      const current = data.hostId ? HOSTED : LOCAL_OWNER;
      const target = registration();
      await onPush(text(data), target, owner(current), NOW);
      const original = target.shown[0]!;
      const notification = { ...applePush.notification, data, navigate: 'https://other.test/' };
      await onPush(pushData({ data: null, notification }, ORIGIN), target, owner(current), NOW);
      await onPush(pushData({ data: text({ ...applePush, notification }) }, ORIGIN), target, owner(current), NOW);
      expect(original.options).not.toHaveProperty('navigate');
      expect(target.shown[1]).toEqual({
        ...original,
        options: { ...original.options, navigate: ORIGIN + clickEntry(original.options.data, current) },
      });
      expect(target.shown[2]).toEqual(original);
    }
  });

  it('版本不同时只有声明式推送可以用核对过的本站入口，不能借地址绕过归属和通知开关', async () => {
    for (const { notification } of oldPushes.declarative) {
      const { navigate, data } = notification;
      const check = async (url: string | undefined, current = HOSTED, hostId = data.hostId) => {
        const target = registration();
        const event = { data: null, notification: { navigate: url, data: { ...data, hostId } } };
        await onPush(pushData(event, ORIGIN), target, owner(current), NOW, async () => data.apiVersion - 1);
        expect(target.shown).toHaveLength(1);
        return target.shown[0]!.options;
      };
      for (const url of [
        undefined,
        'bad',
        ORIGIN + '/',
        navigate.replace(ORIGIN, 'https://other.test'),
        navigate.replace('/notification', '/login'),
        navigate + '&question=3',
        navigate + '#other',
        navigate.replace(PUSH_FIXTURE_HOST_ID, OTHER_HOST),
        navigate.replace(`version=${data.apiVersion}`, `version=${data.apiVersion + 1}`),
      ])
        expect(await check(url)).toMatchObject({ navigate: ORIGIN + '/' });
      expect(await check(navigate, { ...HOSTED, notificationEnabled: false })).toMatchObject({
        navigate: ORIGIN + '/',
      });
      expect(await check(navigate, HOSTED, OTHER_HOST)).toMatchObject({ navigate: ORIGIN + '/' });
      expect(await check(navigate)).toMatchObject({ body: GENERIC_TEXT.body, navigate });
    }
  });

  it('两个字段都有时优先读事件正文，点开时仍校验主机', async () => {
    const target = registration();
    const data = text({ ...pushEnvelopes.hostedTest, hostId: OTHER_HOST });
    await onPush(pushData({ data, notification: applePush.notification }, ORIGIN), target, owner(HOSTED), NOW);
    expect(target.shown[0]?.options).toMatchObject({
      body: '这条通知来自之前的主机。',
      navigate: ORIGIN + noticeEntryUrl({ host: OTHER_HOST }),
    });
  });

  it('声明式推送读不到归属时也给出通用通知和本站首页', async () => {
    const target = registration();
    const data = pushData({ data: null, notification: applePush.notification }, ORIGIN);
    await onPush(data, target, owner(new Error('storage')), NOW);
    expect(target.shown).toMatchObject([
      {
        title: GENERIC_TEXT.title,
        options: { body: GENERIC_TEXT.body, navigate: ORIGIN + '/' },
      },
    ]);
  });

  it.each(['owner', 'servedApi'])('%s 卡住：5 秒后弹一条通用通知，迟到的结果不重复弹', async (which) => {
    vi.useFakeTimers();
    try {
      const target = registration();
      const gate = Promise.withResolvers<void>();
      const pending = onPush(
        text(pushEnvelopes.hostedAttention),
        target,
        async () => {
          if (which === 'owner') await gate.promise;
          return HOSTED;
        },
        NOW,
        async () => {
          if (which === 'servedApi') await gate.promise;
          return API_VERSION;
        },
      );
      await vi.advanceTimersByTimeAsync(4999);
      expect(target.shown).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(target.shown).toMatchObject([{ title: GENERIC_TEXT.title, options: { body: GENERIC_TEXT.body } }]);
      gate.resolve();
      await pending;
      expect(target.shown).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('托管页面收到配对主机的提问：照卡片的说法，tag 按主机和 Issue，data 是固定的四项', async () => {
    const target = registration();
    await onPush(text(pushEnvelopes.hostedAttention), target, owner(HOSTED), NOW);
    expect(target.shown).toEqual([
      {
        title: '#12 登录接口',
        options: {
          body: 'vibench · 提问\n用哪种数据库？',
          tag: `vibench:${PUSH_FIXTURE_HOST_ID}:${ISSUE}`,
          renotify: true,
          icon: '/icons/icon-192.png',
          data: {
            kind: 'vibench-notice',
            hostId: PUSH_FIXTURE_HOST_ID,
            apiVersion: API_VERSION,
            path: `/v1/issues/${ISSUE}`,
          },
        },
      },
    ]);
  });

  it('来自别的主机：只说来自之前的主机', async () => {
    const target = registration();
    await onPush(text({ ...pushEnvelopes.hostedAttention, hostId: OTHER_HOST }), target, owner(HOSTED), NOW);
    expect(target.shown).toEqual([
      {
        title: 'Vibench',
        options: {
          body: '这条通知来自之前的主机。',
          tag: 'vibench:other-host',
          icon: '/icons/icon-192.png',
          data: { kind: 'vibench-notice', hostId: OTHER_HOST, apiVersion: API_VERSION, path: '/' },
        },
      },
    ]);
  });

  it('读归属时 IndexedDB 出错：通用的一条，不因此相信这条通知', async () => {
    const target = registration();
    await onPush(text(pushEnvelopes.hostedAttention), target, owner(new Error('storage')), NOW);
    expect(target.shown).toEqual([
      {
        title: 'Vibench',
        options: {
          body: 'Vibench 有新的待处理事项。',
          icon: '/icons/icon-192.png',
          data: { kind: 'vibench-notice', hostId: PUSH_FIXTURE_HOST_ID, apiVersion: API_VERSION, path: '/' },
        },
      },
    ]);
  });

  it.each([
    ['旧的裸 payload', text({ kind: 'enabled' })],
    ['不是 JSON', { text: () => 'not json' }],
    ['没有内容', null],
    [
      '读内容时抛错',
      {
        text: () => {
          throw new Error('boom');
        },
      },
    ],
  ])('%s：也显示通用的一条', async (_name, data) => {
    const target = registration();
    await onPush(data, target, owner(HOSTED), NOW);
    expect(target.shown).toEqual([
      {
        title: 'Vibench',
        options: {
          body: 'Vibench 有新的待处理事项。',
          icon: '/icons/icon-192.png',
          data: { kind: 'vibench-notice', hostId: null, apiVersion: null, path: '/' },
        },
      },
    ]);
  });
});

function windows(...urls: string[]) {
  const calls: string[] = [];
  const list = urls.map((url, index) => ({
    url,
    focus: async () => {
      calls.push(`focus ${index}`);
      return list[index]!;
    },
    postMessage: (message: unknown) => {
      calls.push(`post ${index} ${JSON.stringify(message)}`);
    },
  }));
  const clients: WindowClients = {
    matchAll: async (options) => {
      calls.push(`matchAll ${JSON.stringify(options)}`);
      return list;
    },
    openWindow: async (url) => {
      calls.push(`open ${url}`);
      return null;
    },
  };
  return { clients, calls };
}

function notification(data: unknown): NotificationTarget & { closed: boolean } {
  const held = {
    data,
    closed: false,
    close: () => {
      held.closed = true;
    },
  };
  return held;
}

const ISSUE_DATA = {
  kind: 'vibench-notice',
  hostId: PUSH_FIXTURE_HOST_ID,
  apiVersion: API_VERSION,
  path: `/v1/issues/${ISSUE}`,
};
const ISSUE_ENTRY = noticeEntryUrl({
  host: PUSH_FIXTURE_HOST_ID,
  version: API_VERSION,
  target: { kind: 'issue', issueId: ISSUE },
});

describe('点开通知', () => {
  it('有开着的本站窗口：关掉通知、重读归属，告诉页面入口和 generation，再聚焦', async () => {
    const { clients, calls } = windows(`${ORIGIN}/workbench`);
    const clicked = notification(ISSUE_DATA);
    const read = owner(HOSTED);
    await onNotificationClick(clicked, clients, read, ORIGIN);
    expect(clicked.closed).toBe(true);
    expect(read.reads).toBe(1);
    expect(calls).toEqual([
      'matchAll {"type":"window","includeUncontrolled":true}',
      `post 0 ${JSON.stringify({ type: 'vibench:notice', entry: ISSUE_ENTRY, generation: 3 })}`,
      'focus 0',
    ]);
  });

  it('只用本站的窗口：别的网址的窗口不碰，没有本站的就开新窗口', async () => {
    const { clients, calls } = windows('https://evil.example/', `${ORIGIN}.evil.example/`);
    await onNotificationClick(notification(ISSUE_DATA), clients, owner(HOSTED), ORIGIN);
    expect(calls.slice(1)).toEqual([`open ${ISSUE_ENTRY}`]);
  });

  it('有几个本站窗口时用第一个', async () => {
    const { clients, calls } = windows('https://evil.example/', `${ORIGIN}/a`, `${ORIGIN}/b`);
    await onNotificationClick(notification(ISSUE_DATA), clients, owner(HOSTED), ORIGIN);
    expect(calls.slice(1)).toEqual([
      `post 1 ${JSON.stringify({ type: 'vibench:notice', entry: ISSUE_ENTRY, generation: 3 })}`,
      'focus 1',
    ]);
  });

  it('浏览器不给焦点（focus 被拒）时，页面也已经收到要去哪', async () => {
    const { clients, calls } = windows(`${ORIGIN}/workbench`);
    const [open] = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    open!.focus = async () => {
      throw new DOMException('Not allowed to focus', 'InvalidAccessError');
    };
    await expect(onNotificationClick(notification(ISSUE_DATA), clients, owner(HOSTED), ORIGIN)).rejects.toThrow(
      'Not allowed to focus',
    );
    expect(calls).toContain(`post 0 ${JSON.stringify({ type: 'vibench:notice', entry: ISSUE_ENTRY, generation: 3 })}`);
  });

  it('没有窗口（冷开）：打开本站的通知入口', async () => {
    const { clients, calls } = windows();
    await onNotificationClick(notification(ISSUE_DATA), clients, owner(HOSTED), ORIGIN);
    expect(calls.slice(1)).toEqual([`open ${ISSUE_ENTRY}`]);
  });

  it('收到时是现在的主机，点开前换了配对：去「来自之前的主机」', async () => {
    const { clients, calls } = windows();
    const repaired: NoticeOwner = { ...HOSTED, generation: 5, activeHostId: OTHER_HOST };
    await onNotificationClick(notification(ISSUE_DATA), clients, owner(repaired), ORIGIN);
    expect(calls.slice(1)).toEqual([`open ${noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID })}`]);
  });

  it('点开时读不到归属：首页，generation 是 null', async () => {
    const { clients, calls } = windows(`${ORIGIN}/`);
    await onNotificationClick(notification(ISSUE_DATA), clients, owner(new Error('storage')), ORIGIN);
    expect(calls.slice(1)).toEqual([
      `post 0 ${JSON.stringify({ type: 'vibench:notice', entry: '/', generation: null })}`,
      'focus 0',
    ]);
  });

  it('旧版的通知（data 只有 path）：首页，不跟着 path 走', async () => {
    const { clients, calls } = windows();
    await onNotificationClick(notification({ path: `/v1/issues/${ISSUE}` }), clients, owner(HOSTED), ORIGIN);
    await onNotificationClick(notification({ path: '//evil.example/x' }), clients, owner(HOSTED), ORIGIN);
    await onNotificationClick(notification(undefined), clients, owner(HOSTED), ORIGIN);
    expect(calls.filter((call) => call.startsWith('open'))).toEqual(['open /', 'open /', 'open /']);
  });
});

describe('worker 是站上最新的，网页和 Mac 是旧一点的那一版', () => {
  const { pushes } = oldPushes;
  const OLDER = 162;
  const from = (apiVersion: number, kind: string) =>
    pushes.find((push) => push.apiVersion === apiVersion && push.notice.kind === kind)!;

  it('样例里两个版本的每一种通知都写得出内容，点开进到对应的那一页', async () => {
    expect(new Set(pushes.map(({ apiVersion }) => apiVersion))).toEqual(new Set([162, 191]));
    for (const push of pushes) {
      const name = `API ${push.apiVersion} ${JSON.stringify(push.notice)}`;
      const servedApi = async () => push.apiVersion;
      const target = registration();
      await onPush(text(push), target, owner(HOSTED), NOW, servedApi);
      const shown = target.shown[0]!;
      expect(shown.options.body, name).not.toBe(GENERIC_TEXT.body);
      expect(`${shown.title}${shown.options.body}`, name).not.toMatch(/undefined|null|NaN/);

      const { clients, calls } = windows();
      await onNotificationClick(notification(shown.options.data), clients, owner(HOSTED), ORIGIN, servedApi);
      expect(calls.at(-1), name).toContain(`/notification?host=${PUSH_FIXTURE_HOST_ID}&version=${push.apiVersion}&`);
    }
  });

  it('Mac 刚更新、网页还是之前那一版：只说有新的待处理事项，点开到首页', async () => {
    const target = registration();
    await onPush(text(from(191, 'attention')), target, owner(HOSTED), NOW, async () => OLDER);
    expect(target.shown[0]!.options.body).toBe(GENERIC_TEXT.body);
    const { clients, calls } = windows();
    await onNotificationClick(notification(target.shown[0]!.options.data), clients, owner(HOSTED), ORIGIN, async () => OLDER);
    expect(calls.at(-1)).toBe('open /');
  });

  it('旧 Mac 的内容少了写字要用的部分：照样弹出一条，说有新的待处理事项', async () => {
    const push = structuredClone(from(OLDER, 'attention')) as { notice: { issue: Record<string, unknown> } };
    push.notice.issue.attention = { reason: 'error', since: '2026-11-02T08:00:00.000Z', note: null };
    // Not text, as this worker has it.
    push.notice.issue.errorText = { message: 'API Error: 500' };
    const target = registration();
    await onPush(text(push), target, owner(HOSTED), NOW, async () => OLDER);
    expect(target.shown.map(({ options }) => options.body)).toEqual([GENERIC_TEXT.body]);
  });
});

describe('herdr 通知端到端处理', () => {
  it('收到托管通知显示 pane 专属 tag，点击后打开经校验的 herdr 入口', async () => {
    const target = registration();
    await onPush(text(pushEnvelopes.hostedHerdr), target, owner(HOSTED), NOW);
    const shown = target.shown[0]!;
    expect(shown.title).toContain('在等你');
    expect(shown.options.tag).toContain(':herdr:');
    const { clients, calls } = windows();
    await onNotificationClick(notification(shown.options.data), clients, owner(HOSTED), ORIGIN);
    const notice = pushEnvelopes.hostedHerdr.notice as Extract<import('@vibench/http').PushNoticeContent, { kind: 'herdr' }>;
    expect(calls).toContain('open ' + noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID, version: API_VERSION, target: { kind: 'herdr', deviceId: notice.device.id, paneId: notice.agent.paneId } }));
  });
});
