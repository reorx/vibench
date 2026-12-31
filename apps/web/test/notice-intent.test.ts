import { PUSH_FIXTURE_HOST_ID } from '@vibench/connection/fixtures/push';
import { API_VERSION } from '@vibench/connection/version';
import { describe, expect, it } from 'vitest';
import { loginPathFor, nextPathFrom } from '../src/lib/auth-redirect.ts';
import {
  clickEntry,
  followNotice,
  noticeEntryUrl,
  noticeRoute,
  readNoticeEntry,
  readNoticeMessage,
} from '../src/lib/notice-intent.ts';
import type { NoticeData, NoticeOwner } from '../src/lib/push-notice.ts';

// Where a click on a notification goes (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」).
// The service worker reads this page's notifications' owner again at the click and opens a
// same-origin entry, /notification?host=…&version=…&issue=…, which holds no secret and is only an
// intent: the page checks it again (its pairing, its version, the login) before it goes anywhere. A
// notification from the host before goes to a page that says so; nothing of an old or unknown
// notification, nor a path one carries, is followed.

const OTHER_HOST = `rh_${'Z'.repeat(43)}`;
const ISSUE = 'iss_01JBXK7V3Q9W2M8N4P6R5T1Y0Z';
const HOSTED: NoticeOwner = {
  mode: 'hosted',
  generation: 3,
  activeHostId: PUSH_FIXTURE_HOST_ID,
  notificationEnabled: true,
};
const LOCAL: NoticeOwner = { mode: 'local', generation: 0, activeHostId: null, notificationEnabled: true };

const data = (parts: Partial<NoticeData> = {}): NoticeData => ({
  kind: 'vibench-notice',
  hostId: PUSH_FIXTURE_HOST_ID,
  apiVersion: API_VERSION,
  path: `/issues/${ISSUE}`,
  ...parts,
});

describe('通知入口的地址', () => {
  it('Issue：主机、版本、Issue 三项，都编码', () => {
    expect(
      noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID, version: API_VERSION, target: { kind: 'issue', issueId: ISSUE } }),
    ).toBe(`/notification?host=${PUSH_FIXTURE_HOST_ID}&version=${API_VERSION}&issue=${ISSUE}`);
  });

  it('「通知」页（开启、测试的通知）：page=notifications', () => {
    expect(noticeEntryUrl({ host: 'local', version: 4, target: { kind: 'notifications' } })).toBe(
      '/notification?host=local&version=4&page=notifications',
    );
  });

  it('账号页（「通知」页之前的开启、测试通知）：page=account', () => {
    expect(noticeEntryUrl({ host: 'local', version: 4, target: { kind: 'account' } })).toBe(
      '/notification?host=local&version=4&page=account',
    );
  });

  it('来自之前的主机：只有主机', () => {
    expect(noticeEntryUrl({ host: OTHER_HOST })).toBe(`/notification?host=${OTHER_HOST}`);
  });

  it.each([
    [
      `?host=${PUSH_FIXTURE_HOST_ID}&version=4&issue=${ISSUE}`,
      { host: PUSH_FIXTURE_HOST_ID, version: 4, target: { kind: 'issue', issueId: ISSUE } },
    ],
    ['?host=local&version=4&page=account', { host: 'local', version: 4, target: { kind: 'account' } }],
    ['?host=local&version=4&page=notifications', { host: 'local', version: 4, target: { kind: 'notifications' } }],
    [`?host=${OTHER_HOST}`, { host: OTHER_HOST }],
    ['?host=local&version=12', { host: 'local', version: 12 }],
  ])('读回 %s', (search, entry) => {
    expect(readNoticeEntry(search)).toEqual(entry);
  });

  it.each([
    ['空', ''],
    ['没有 host', `?version=4&issue=${ISSUE}`],
    ['host 不是主机 ID 也不是 local', `?host=rh_short&version=4&issue=${ISSUE}`],
    ['host 写了两次', `?host=local&host=${OTHER_HOST}&version=4`],
    ['版本 0', `?host=local&version=0&issue=${ISSUE}`],
    ['版本带前导 0', `?host=local&version=04&issue=${ISSUE}`],
    ['版本是小数', `?host=local&version=4.0&issue=${ISSUE}`],
    ['版本超出安全整数', `?host=local&version=9007199254740993&issue=${ISSUE}`],
    ['Issue ID 带斜杠', '?host=local&version=4&issue=iss_1%2F..%2Faccount'],
    ['Issue ID 带反斜线', '?host=local&version=4&issue=iss_1%5Cx'],
    ['Issue ID 是网址', '?host=local&version=4&issue=https%3A%2F%2Fevil.example%2F'],
    ['Issue ID 不是 iss_ 开头', '?host=local&version=4&issue=ses_1'],
    ['Issue 和账号页都有', `?host=local&version=4&issue=${ISSUE}&page=account`],
    ['不认识的 page', '?host=local&version=4&page=devices'],
    ['多余的参数', `?host=local&version=4&issue=${ISSUE}&next=%2F%2Fevil.example`],
    ['带 path 参数', '?host=local&version=4&path=%2Fissues%2Fiss_1'],
    ['有目标没有版本', `?host=local&issue=${ISSUE}`],
  ])('不认：%s', (_name, search) => {
    expect(readNoticeEntry(search)).toBeNull();
  });
});

describe('点开通知时去哪（service worker 再读一次归属）', () => {
  it('托管、现在的主机、版本相同：Issue 的入口', () => {
    expect(clickEntry(data(), HOSTED)).toBe(
      noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID, version: API_VERSION, target: { kind: 'issue', issueId: ISSUE } }),
    );
  });

  it('本机：host=local', () => {
    expect(clickEntry(data({ hostId: null }), LOCAL)).toBe(
      noticeEntryUrl({ host: 'local', version: API_VERSION, target: { kind: 'issue', issueId: ISSUE } }),
    );
  });

  it('开启、测试的通知：「通知」页的入口；页面还是没有这一页的旧版本时去账号页', () => {
    const shown = (apiVersion: number) => data({ path: '/notifications', apiVersion });
    expect(clickEntry(shown(API_VERSION), HOSTED)).toBe(
      noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID, version: API_VERSION, target: { kind: 'notifications' } }),
    );
    expect(clickEntry(shown(207), HOSTED, 207)).toBe(
      noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID, version: 207, target: { kind: 'account' } }),
    );
  });

  it('带着账号页的旧通知：账号页的入口', () => {
    expect(clickEntry(data({ path: '/account' }), HOSTED)).toBe(
      noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID, version: API_VERSION, target: { kind: 'account' } }),
    );
  });

  it('收到时还是现在的主机，点开前换了主机：去「来自之前的主机」，不去同名 Issue', () => {
    const repaired: NoticeOwner = { ...HOSTED, generation: 5, activeHostId: OTHER_HOST };
    expect(clickEntry(data(), repaired)).toBe(noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID }));
  });

  it('点开前断开了：同样去「来自之前的主机」', () => {
    const disconnected: NoticeOwner = { mode: 'hosted', generation: 4, activeHostId: null, notificationEnabled: false };
    expect(clickEntry(data(), disconnected)).toBe(noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID }));
  });

  it('托管页面上 hostId 为 null 的：去「来自之前的主机」，host=local', () => {
    expect(clickEntry(data({ hostId: null }), HOSTED)).toBe(noticeEntryUrl({ host: 'local' }));
  });

  it('本机页面上带主机 ID 的：去「来自之前的主机」', () => {
    expect(clickEntry(data(), LOCAL)).toBe(noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID }));
  });

  it('同一台主机、通知已在本机关闭：首页', () => {
    expect(clickEntry(data(), { ...HOSTED, notificationEnabled: false })).toBe('/');
  });

  it('读不到归属：首页', () => {
    expect(clickEntry(data(), null)).toBe('/');
  });

  it('版本不同（没解读的通知）：首页', () => {
    expect(clickEntry(data({ apiVersion: API_VERSION + 1, path: '/' }), HOSTED)).toBe('/');
    expect(clickEntry(data({ apiVersion: null, hostId: null, path: '/' }), HOSTED)).toBe('/');
  });

  it('data 里的版本和 service worker 的不同，即使带着路径：首页', () => {
    expect(clickEntry(data({ apiVersion: 116 }), HOSTED)).toBe('/');
  });

  it.each([
    ['旧的通知只有 path', { path: `/issues/${ISSUE}` }],
    ['旧的通知 path 指向外站', { path: '//evil.example/x' }],
    ['没有 data', undefined],
    ['kind 不对', { ...data(), kind: 'other' }],
    ['路径是外站', data({ path: 'https://evil.example/x' })],
    ['路径是 //', data({ path: '//evil.example/x' })],
    ['路径带反斜线', data({ path: '/\\evil.example' })],
    ['路径是别的页面', data({ path: '/devices' })],
    ['Issue 路径多一段', data({ path: `/issues/${ISSUE}/edit` })],
    ['Issue 路径带 query', data({ path: `/issues/${ISSUE}?next=//evil.example` })],
    ['hostId 不合法', data({ hostId: 'rh_short' })],
    ['版本不是正整数', data({ apiVersion: 0 })],
  ])('%s：首页，不跟着走', (_name, value) => {
    expect(clickEntry(value, HOSTED)).toBe('/');
  });
});

describe('页面收到 service worker 的消息', () => {
  const entry = noticeEntryUrl({
    host: PUSH_FIXTURE_HOST_ID,
    version: API_VERSION,
    target: { kind: 'issue', issueId: ISSUE },
  });

  it('读出入口和 generation', () => {
    expect(readNoticeMessage({ type: 'vibench:notice', entry, generation: 3 })).toEqual({
      type: 'vibench:notice',
      entry,
      generation: 3,
    });
    expect(readNoticeMessage({ type: 'vibench:notice', entry: '/', generation: null })).toEqual({
      type: 'vibench:notice',
      entry: '/',
      generation: null,
    });
  });

  it('旧版 service worker 的 {type: vibench:open, path}：认出来，但不跟着 path 走', () => {
    expect(readNoticeMessage({ type: 'vibench:open', path: `/issues/${ISSUE}` })).toBe('old');
  });

  it.each([
    ['不是对象', 'vibench:notice'],
    ['别的消息', { type: 'vibench:download' }],
    ['入口是外站', { type: 'vibench:notice', entry: 'https://evil.example/', generation: 3 }],
    ['入口是业务页面', { type: 'vibench:notice', entry: `/issues/${ISSUE}`, generation: 3 }],
    ['入口读不懂', { type: 'vibench:notice', entry: '/notification?host=x', generation: 3 }],
    ['generation 不是整数', { type: 'vibench:notice', entry, generation: '3' }],
  ])('%s：不认', (_name, message) => {
    expect(readNoticeMessage(message)).toBeNull();
  });

  it('generation 和 IndexedDB、这个标签页的都一样：去入口', () => {
    expect(followNotice({ type: 'vibench:notice', entry, generation: 3 }, { stored: 3, page: 3 })).toBe(entry);
  });

  it.each([
    ['IndexedDB 里已经换了配对', { stored: 4, page: 3 }],
    ['这个标签页还是旧配对', { stored: 3, page: 2 }],
    ['读不出 IndexedDB', { stored: undefined, page: 3 }],
  ])('%s：首页', (_name, current) => {
    expect(followNotice({ type: 'vibench:notice', entry, generation: 3 }, current)).toBe('/');
  });

  it('入口本来就是首页：首页', () => {
    expect(followNotice({ type: 'vibench:notice', entry: '/', generation: null }, { stored: 3, page: 3 })).toBe('/');
  });

  it('旧版消息：首页', () => {
    expect(followNotice('old', { stored: 3, page: 3 })).toBe('/');
  });
});

describe('入口页（登录之后）', () => {
  it('现在的主机、版本相同：换成 Issue 页', () => {
    expect(
      noticeRoute(`?host=${PUSH_FIXTURE_HOST_ID}&version=${API_VERSION}&issue=${ISSUE}`, PUSH_FIXTURE_HOST_ID),
    ).toEqual({
      kind: 'go',
      to: `/v1/issues/${ISSUE}`,
    });
  });

  it('「通知」页', () => {
    expect(noticeRoute(`?host=local&version=${API_VERSION}&page=notifications`, 'local')).toEqual({
      kind: 'go',
      to: '/notifications',
    });
  });

  it('账号页', () => {
    expect(noticeRoute(`?host=local&version=${API_VERSION}&page=account`, 'local')).toEqual({
      kind: 'go',
      to: '/account',
    });
  });

  it('别的主机：说明页，不读同名 Issue', () => {
    expect(noticeRoute(`?host=${OTHER_HOST}&version=${API_VERSION}&issue=${ISSUE}`, PUSH_FIXTURE_HOST_ID)).toEqual({
      kind: 'other_host',
    });
    expect(noticeRoute(`?host=${OTHER_HOST}`, PUSH_FIXTURE_HOST_ID)).toEqual({ kind: 'other_host' });
  });

  it('本机页面上托管的、托管页面上本机的：说明页', () => {
    expect(noticeRoute(`?host=${PUSH_FIXTURE_HOST_ID}&version=${API_VERSION}&issue=${ISSUE}`, 'local')).toEqual({
      kind: 'other_host',
    });
    expect(noticeRoute(`?host=local&version=${API_VERSION}&issue=${ISSUE}`, PUSH_FIXTURE_HOST_ID)).toEqual({
      kind: 'other_host',
    });
  });

  it.each([117, 118, API_VERSION - 1])('升级后仍能点开 API %i 的入口和已弹出的通知', (version) => {
    const path = '/coordinators/crd_123?question=2';
    const entry = clickEntry(data({ apiVersion: version, path }), HOSTED);
    expect(noticeRoute(new URL(entry, 'https://app.test').search, PUSH_FIXTURE_HOST_ID)).toEqual({
      kind: 'go',
      to: path,
    });
    expect(noticeRoute(`?host=local&version=${version}&coordinator=crd_123&question=2`, 'local')).toEqual({
      kind: 'go',
      to: path,
    });
  });

  it('早于 117 或比页面新的版本，即使目标认得也回首页', () => {
    expect(clickEntry(data({ apiVersion: API_VERSION + 1 }), HOSTED)).toBe('/');
    expect(noticeRoute(`?host=local&version=116&issue=${ISSUE}`, 'local')).toEqual({ kind: 'go', to: '/' });
    expect(noticeRoute(`?host=local&version=${API_VERSION + 1}&issue=${ISSUE}`, 'local')).toEqual({
      kind: 'go',
      to: '/',
    });
  });

  it('现在的主机但没有目标：首页', () => {
    expect(noticeRoute('?host=local', 'local')).toEqual({ kind: 'go', to: '/' });
  });

  it('读不懂的入口：首页', () => {
    expect(noticeRoute('?host=local&version=4&path=%2F%2Fevil.example', 'local')).toEqual({ kind: 'go', to: '/' });
  });

  it('还不知道现在的主机（没有配对）：首页', () => {
    expect(noticeRoute(`?host=${PUSH_FIXTURE_HOST_ID}&version=${API_VERSION}&issue=${ISSUE}`, undefined)).toEqual({
      kind: 'go',
      to: '/',
    });
  });
});

describe('没登录时去登录页', () => {
  it('登录页的 next 带的是入口（主机绑定的意图），不是 Issue 页；登录后回到入口再核对一次', () => {
    const entry = noticeEntryUrl({ host: PUSH_FIXTURE_HOST_ID, version: API_VERSION, target: { kind: 'issue', issueId: ISSUE } });
    const [pathname, search] = entry.split('?') as [string, string];
    const login = loginPathFor({ pathname, search: `?${search}` });
    expect(login).toBe(`/login?${new URLSearchParams({ next: entry })}`);
    const next = nextPathFrom(login.slice('/login'.length));
    expect(next).toBe(entry);
    // Paired with another host by then: the entry says so instead of opening the Issue.
    expect(noticeRoute(next.slice(next.indexOf('?')), OTHER_HOST)).toEqual({ kind: 'other_host' });
  });
});

it.each([
  [`/issues/${ISSUE}`, `/v1/issues/${ISSUE}`],
  [`/v1/issues/${ISSUE}`, `/v1/issues/${ISSUE}`],
  ['/herdr/d/p%3A1', '/v1/herdr/d/p%3A1'],
  ['/v1/herdr/d/p%3A1', '/v1/herdr/d/p%3A1'],
  ['/coordinators/crd_123?question=1', '/coordinators/crd_123?question=1'],
  ['/coordinators/crd_123?request=70', '/coordinators/crd_123?request=70'],
])('已显示的 %s 经入口打开对应界面', (path, to) => {
  for (const apiVersion of [117, 118]) {
    const entry = clickEntry(data({ path, apiVersion }), HOSTED, 118);
    expect(noticeRoute(new URL(entry, 'https://example.org').search, PUSH_FIXTURE_HOST_ID, 118)).toEqual({ kind: 'go', to });
  }
});

it('合并提醒只接受待处理列表，保留主机检查', () => {
  const entry = clickEntry(data({ path: '/?list=waits' }), HOSTED);
  expect(entry).toBe('/notification?host=' + PUSH_FIXTURE_HOST_ID + '&version=' + API_VERSION + '&page=waits');
  const search = entry.slice(entry.indexOf('?'));
  expect(noticeRoute(search, PUSH_FIXTURE_HOST_ID)).toEqual({ kind: 'go', to: '/?list=waits' });
  expect(noticeRoute(search, OTHER_HOST)).toEqual({ kind: 'other_host' });
  expect(readNoticeEntry(search + '&coordinator=crd_1')).toBeNull();
});
