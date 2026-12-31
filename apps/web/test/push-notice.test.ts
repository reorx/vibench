import {
  coordinatorNotices,
  digest,
  PUSH_FIXTURE_HOST_ID,
  pushEnvelopes,
  pushMalformed,
  pushOtherVersions,
} from '@vibench/connection/fixtures/push';
import { entryOf } from '@vibench/connection/notice-entry';
import oldPushes from './fixtures/old-pushes.json' with { type: 'json' };
import { clickEntry } from '../src/lib/notice-intent.ts';
import { API_VERSION } from '@vibench/connection/version';
import { describe, expect, it } from 'vitest';
import type { PushNoticeContent } from '../src/lib/api/types.ts';
import { paths } from '../src/app/paths.ts';
import { waitingDetail } from '../src/lib/attention.ts';
import {
  contentDisplay,
  GENERIC_TEXT,
  type NoticeOwner,
  noticeBelongs,
  notificationOptions,
  OTHER_HOST_TEXT,
  pageNotice,
  pushDisplay,
} from '../src/lib/push-notice.ts';

// What a Web Push says (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」; the words are
// kb/plans/2026-10-28-public-access/web-push.md's PRD 4 and 5). Every push is the fixed envelope
// { apiVersion, hostId, notice }: the shell is read first, the notice only when its version is this
// page's and it belongs to this page's notifications (the local entrance's carry null, a hosted
// page's its paired host). Anything else still shows a notification, with nothing of the business:
// the generic one, or the one that says it came from the host before. Safari drops a subscription
// after a few silent pushes, so every push shows something.

type AttentionNotice = Extract<PushNoticeContent, { kind: 'attention' }>;

const NOW = Date.parse('2026-10-28T09:00:00.000Z');
const OTHER_HOST = `rh_${'Z'.repeat(43)}`;

const LOCAL: NoticeOwner = { mode: 'local', generation: 0, activeHostId: null, notificationEnabled: true };
const HOSTED: NoticeOwner = {
  mode: 'hosted',
  generation: 3,
  activeHostId: PUSH_FIXTURE_HOST_ID,
  notificationEnabled: true,
};

const text = (value: unknown) => JSON.stringify(value);

it('每份信封在 Server 和 Web 生成相同的点击入口', () => {
  for (const envelope of [...Object.values(pushEnvelopes), ...oldPushes.pushes]) {
    const owner = envelope.hostId ? HOSTED : LOCAL;
    const display = pushDisplay(text(envelope), owner, NOW, envelope.apiVersion);
    expect(entryOf(envelope)).toBe(clickEntry(display.data, owner, envelope.apiVersion));
  }
});

function attention(parts: {
  reason: string;
  issue?: Partial<AttentionNotice['issue']>;
  glance?: AttentionNotice['glance'];
}): AttentionNotice {
  return {
    kind: 'attention',
    projectName: 'shop-api',
    issue: {
      id: 'iss_01JBXK7V3Q9W2M8N4P6R5T1Y0Z',
      number: 12,
      title: '结账页的优惠券校验',
      errorText: null,
      attention: { reason: parts.reason, since: '2026-10-28T08:59:00.000Z', note: null, reportId: null },
      session: null,
      ...parts.issue,
    },
    glance: parts.glance ?? {},
  };
}

const ATTENTION = pushEnvelopes.hostedAttention.notice as AttentionNotice;

describe('当前版本、属于这个页面的推送：照卡片的说法显示', () => {
  it('托管页面收到配对主机的提问：Issue 标题、两行正文、tag 按主机和 Issue 分开，data 是固定的四项', () => {
    const shown = pushDisplay(text(pushEnvelopes.hostedAttention), HOSTED, NOW);
    expect(shown).toEqual({
      title: `#${ATTENTION.issue.number} ${ATTENTION.issue.title}`,
      body: 'vibench · 提问\n用哪种数据库？',
      tag: `vibench:${PUSH_FIXTURE_HOST_ID}:${ATTENTION.issue.id}`,
      renotify: true,
      data: {
        kind: 'vibench-notice',
        hostId: PUSH_FIXTURE_HOST_ID,
        apiVersion: API_VERSION,
        path: `/v1/issues/${ATTENTION.issue.id}`,
      },
    });
  });

  it('本机入口收到 hostId 为 null 的：tag 用 local', () => {
    const shown = pushDisplay(text(pushEnvelopes.localAttention), LOCAL, NOW);
    expect(shown.title).toBe(`#${ATTENTION.issue.number} ${ATTENTION.issue.title}`);
    expect(shown.tag).toBe(`vibench:local:${ATTENTION.issue.id}`);
    expect(shown.data).toEqual({
      kind: 'vibench-notice',
      hostId: null,
      apiVersion: API_VERSION,
      path: `/v1/issues/${ATTENTION.issue.id}`,
    });
  });

  it.each([
    ['托管', pushEnvelopes.hostedEnabled, HOSTED],
    ['本机', pushEnvelopes.localEnabled, LOCAL],
  ])('%s的「通知已开启」：没有 tag，点开到「通知」页', (_name, envelope, owner) => {
    const shown = pushDisplay(text(envelope), owner, NOW);
    expect(shown.title).toBe('通知已开启');
    expect(shown.body).toBe('有 Issue 等你处理时，这台设备会收到通知。');
    expect(shown.tag).toBeUndefined();
    expect(shown.data).toEqual({
      kind: 'vibench-notice',
      hostId: envelope.hostId,
      apiVersion: API_VERSION,
      path: '/notifications',
    });
  });

  it.each([
    ['托管', pushEnvelopes.hostedTest, HOSTED],
    ['本机', pushEnvelopes.localTest, LOCAL],
  ])('%s的测试通知', (_name, envelope, owner) => {
    const shown = pushDisplay(text(envelope), owner, NOW);
    expect(shown).toMatchObject({ title: 'Vibench', body: '这是一条测试通知。', data: { path: '/notifications' } });
    expect(shown.tag).toBeUndefined();
  });
});

describe('不属于这个页面现在的通知', () => {
  const otherHost = { ...pushEnvelopes.hostedAttention, hostId: OTHER_HOST };

  it('托管页面收到别的主机的：只说来自之前的主机，不带项目、Issue 和正文，点开的路径是首页', () => {
    const shown = pushDisplay(text(otherHost), HOSTED, NOW);
    expect(shown).toEqual({
      ...OTHER_HOST_TEXT,
      tag: 'vibench:other-host',
      data: { kind: 'vibench-notice', hostId: OTHER_HOST, apiVersion: API_VERSION, path: '/' },
    });
    expect(JSON.stringify(shown)).not.toContain(ATTENTION.issue.title);
    expect(JSON.stringify(shown)).not.toContain(ATTENTION.issue.id);
    expect(JSON.stringify(shown)).not.toContain('vibench ·');
  });

  it('断开以后（没有配对的主机、通知关了）：同一台主机的也只说来自之前的主机', () => {
    const disconnected: NoticeOwner = { mode: 'hosted', generation: 4, activeHostId: null, notificationEnabled: false };
    const shown = pushDisplay(text(pushEnvelopes.hostedAttention), disconnected, NOW);
    expect(shown.title).toBe(OTHER_HOST_TEXT.title);
    expect(shown.body).toBe(OTHER_HOST_TEXT.body);
    expect(shown.data.path).toBe('/');
  });

  it('托管页面不把 hostId 为 null 的当成现在的主机', () => {
    const shown = pushDisplay(text(pushEnvelopes.localAttention), HOSTED, NOW);
    expect(shown.body).toBe(OTHER_HOST_TEXT.body);
    expect(shown.data).toEqual({ kind: 'vibench-notice', hostId: null, apiVersion: API_VERSION, path: '/' });
  });

  it('本机入口只认 hostId 为 null 的：带主机 ID 的只说来自之前的主机', () => {
    const shown = pushDisplay(text(pushEnvelopes.hostedAttention), LOCAL, NOW);
    expect(shown.body).toBe(OTHER_HOST_TEXT.body);
    expect(shown.data.path).toBe('/');
  });

  it('同一台主机、但这台设备的通知已在本机关闭：通用的一条，不带内容', () => {
    const off: NoticeOwner = { ...HOSTED, notificationEnabled: false };
    const shown = pushDisplay(text(pushEnvelopes.hostedAttention), off, NOW);
    expect(shown).toEqual({
      ...GENERIC_TEXT,
      data: { kind: 'vibench-notice', hostId: PUSH_FIXTURE_HOST_ID, apiVersion: API_VERSION, path: '/' },
    });
  });

  it('读不到这台设备的通知归属（存储出错）：通用的一条，壳里的主机仍记下，点开时再核对', () => {
    const shown = pushDisplay(text(pushEnvelopes.hostedAttention), null, NOW);
    expect(shown).toEqual({
      ...GENERIC_TEXT,
      data: { kind: 'vibench-notice', hostId: PUSH_FIXTURE_HOST_ID, apiVersion: API_VERSION, path: '/' },
    });
  });

  it('归属判断：current、other_host、off', () => {
    expect(noticeBelongs(PUSH_FIXTURE_HOST_ID, HOSTED)).toBe('current');
    expect(noticeBelongs(OTHER_HOST, HOSTED)).toBe('other_host');
    expect(noticeBelongs(null, HOSTED)).toBe('other_host');
    expect(noticeBelongs(PUSH_FIXTURE_HOST_ID, { ...HOSTED, notificationEnabled: false })).toBe('off');
    expect(noticeBelongs(null, LOCAL)).toBe('current');
    expect(noticeBelongs(PUSH_FIXTURE_HOST_ID, LOCAL)).toBe('other_host');
  });
});

describe('版本不同、格式不对：通用的一条，不解读 notice', () => {
  it.each(pushOtherVersions.map((envelope) => [envelope.apiVersion, envelope] as const))(
    'apiVersion %s：通用的一条，点开到首页；壳里的主机和版本照记',
    (_version, envelope) => {
      const owner = envelope.hostId === null ? LOCAL : HOSTED;
      const shown = pushDisplay(text(envelope), owner, NOW);
      expect(shown).toEqual({
        ...GENERIC_TEXT,
        data: { kind: 'vibench-notice', hostId: envelope.hostId, apiVersion: envelope.apiVersion, path: '/' },
      });
    },
  );

  it('别的版本里的 url、issue 都不进通知', () => {
    const shown = pushDisplay(text(pushOtherVersions[0]), HOSTED, NOW);
    // The shell keeps the envelope's version (API_VERSION + 1), which may itself be 42: only the rest is checked for the issue.
    const { apiVersion: _version, ...data } = shown.data;
    expect(JSON.stringify(shown)).not.toContain('evil');
    expect(JSON.stringify({ ...shown, data })).not.toContain('42');
  });

  it.each(pushMalformed.map(({ name, text: value }) => [name, value] as const))(
    '%s：通用的一条，data 里主机和版本都是 null',
    (_name, value) => {
      for (const owner of [LOCAL, HOSTED, null]) {
        expect(pushDisplay(value, owner, NOW)).toEqual({
          ...GENERIC_TEXT,
          data: { kind: 'vibench-notice', hostId: null, apiVersion: null, path: '/' },
        });
      }
    },
  );

  it('没有内容的推送：通用的一条', () => {
    expect(pushDisplay(null, HOSTED, NOW)).toEqual({
      ...GENERIC_TEXT,
      data: { kind: 'vibench-notice', hostId: null, apiVersion: null, path: '/' },
    });
  });

  it.each([
    ['不认识的 kind', { kind: 'later' }],
    ['attention 缺 issue', { kind: 'attention', projectName: 'p', glance: {} }],
    [
      'attention 的 issue 没有 attention',
      { kind: 'attention', projectName: 'p', issue: { id: 'iss_1', title: 't' }, glance: {} },
    ],
    ['Issue ID 带斜杠', { ...ATTENTION, issue: { ...ATTENTION.issue, id: 'iss_1/../../account' } }],
    ['Issue ID 是外部网址', { ...ATTENTION, issue: { ...ATTENTION.issue, id: 'https://evil.example/' } }],
    ['Issue ID 带反斜线', { ...ATTENTION, issue: { ...ATTENTION.issue, id: 'iss_1\\x' } }],
    ['notice 是字符串', 'attention'],
  ])('当前版本里读不懂的 notice（%s）：通用的一条，点开到首页', (_name, notice) => {
    const shown = pushDisplay(text({ apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice }), HOSTED, NOW);
    expect(shown).toEqual({
      ...GENERIC_TEXT,
      data: { kind: 'vibench-notice', hostId: PUSH_FIXTURE_HOST_ID, apiVersion: API_VERSION, path: '/' },
    });
  });

  it('两种提示怎么写', () => {
    expect(GENERIC_TEXT).toEqual({ title: 'Vibench', body: 'Vibench 有新的待处理事项。' });
    expect(OTHER_HOST_TEXT).toEqual({ title: 'Vibench', body: '这条通知来自之前的主机。' });
  });
});

describe('Issue 开始等你处理：和「待你处理」卡片同样的说法', () => {
  it('提问：标题是 Issue 标题，第一行是项目名和原因，第二行是第一题和题数', () => {
    const shown = contentDisplay(
      attention({ reason: 'question', glance: { question: { first: '优惠券过期了怎么提示？', count: 3 } } }),
      'local',
      NOW,
    );
    expect(shown).toEqual({
      title: '#12 结账页的优惠券校验',
      body: 'shop-api · 提问\n优惠券过期了怎么提示？（共 3 题）',
      tag: 'vibench:local:iss_01JBXK7V3Q9W2M8N4P6R5T1Y0Z',
      renotify: true,
      path: '/v1/issues/iss_01JBXK7V3Q9W2M8N4P6R5T1Y0Z',
    });
  });

  it('plan 待审阅：版本和标题', () => {
    const shown = contentDisplay(
      attention({ reason: 'plan', glance: { plan: { itemId: 'itm_1', version: 2, title: '改用服务端校验' } } }),
      'local',
      NOW,
    );
    expect(shown?.body).toBe('shop-api · plan 审阅\nV2 · 改用服务端校验');
  });

  it('出错：错误的第一行（Server 只带第一条非空行）', () => {
    const shown = contentDisplay(
      attention({ reason: 'error', issue: { errorText: 'Error: spawn claude ENOENT' } }),
      'local',
      NOW,
    );
    expect(shown?.body).toBe('shop-api · 出错\nError: spawn claude ENOENT');
  });

  it('自动恢复失败：note 是 startError 的 code，正文是它的说法；没有专门说法时用原文第一行（KI-85）', () => {
    const refused = (note: string, errorText: string) =>
      attention({
        reason: 'resume_needed',
        issue: { errorText, attention: { reason: 'resume_needed', since: '2026-10-28T08:59:00.000Z', note, reportId: null } },
      });
    expect(contentDisplay(refused('worktree_missing', 'worktree 的目录不在了。手动恢复之后点「重新检查」'), 'local', NOW)?.body)
      .toBe('shop-api · 中断，需要恢复\n自动恢复失败：worktree 的目录不在了');
    expect(contentDisplay(refused('agent_not_authenticated', '请先在设备上登录所选 Agent'), 'local', NOW)?.body)
      .toBe('shop-api · 中断，需要恢复\n自动恢复失败：请先在设备上登录所选 Agent');
    // A device's own error in the card's words, naming the device and agent the notice carries; 设备 without them.
    const lines = 'iCloud Drive, waiting for permission: /Users/me/a -> /Users/me/b';
    expect(contentDisplay(refused('privacy_pending', lines), 'local', NOW)?.body)
      .toBe('shop-api · 中断，需要恢复\n自动恢复失败：设备在等你允许 vibench 访问「iCloud 云盘」');
    const on = (note: string, errorText: string) => {
      const notice = refused(note, errorText);
      notice.issue.session = { errorMessage: null, errorDetail: null, usageLimit: null, verification: null, deviceName: 'Atlas', agent: 'claude' };
      return contentDisplay(notice, 'local', NOW)?.body;
    };
    expect(on('privacy_pending', lines)).toBe('shop-api · 中断，需要恢复\n自动恢复失败：Atlas 在等你允许 vibench 访问「iCloud 云盘」');
    expect(on('agent_timeout', 'claude inspection did not finish within 25 s'))
      .toBe('shop-api · 中断，需要恢复\n自动恢复失败：Atlas 上的 Claude Code 25 秒内没有答复');
  });

  it('额度：下一步，和卡片一样按收到的时刻说', () => {
    const notice = attention({
      reason: 'usage_limit',
      issue: {
        errorText: "You've hit your limit",
        session: {
          errorMessage: null,
          errorDetail: null,
          verification: null,
          deviceName: null,
          agent: null,
          usageLimit: {
            phase: 'waiting',
            hitAt: '2026-10-28T08:59:00.000Z',
            resetsAt: null,
            window: null,
            continueAt: null,
            manualReason: 'reset_unknown',
          },
        },
      },
    });
    expect(contentDisplay(notice, 'local', NOW)?.body).toBe('shop-api · 等待额度\n需要手动继续：不知道重置时间');
  });

  it('验证没通过：第几次验证和结论', () => {
    const notice = attention({
      reason: 'verification_failed',
      issue: { session: { errorMessage: null, errorDetail: null, usageLimit: null, verification: { number: 2, confirmCount: 0 }, deviceName: null, agent: null } },
    });
    expect(contentDisplay(notice, 'local', NOW)?.body).toBe('shop-api · 验证没通过\n第 2 次验证 · 结论是不通过');
  });

  it('待你确认：通知显示真实的确认项数量', () => {
    const notice = attention({ reason: 'verification_needs_user', issue: { session: {
      errorMessage: null, errorDetail: null, usageLimit: null, verification: { number: 2, confirmCount: 3 }, deviceName: null, agent: null,
    } } });
    expect(contentDisplay(notice, 'local', NOW)?.body).toBe('shop-api · 待你确认\n还有 3 项要你确认');
  });

  it('开发完成：通知使用新的关注名称', () => {
    const notice = attention({ reason: 'development_done', issue: { session: {
      errorMessage: null, errorDetail: null, usageLimit: null, verification: null, deviceName: null, agent: null,
    } } });
    expect(contentDisplay(notice, 'local', NOW)?.body).toBe('shop-api · 开发完成，等你看');
  });

  it('回合结束：Agent 最后一段话', () => {
    const notice = attention({
      reason: 'turn_end',
      glance: { lastText: { excerpt: '改好了，测试都过了。', at: '2026-10-28T08:59:00.000Z' } },
    });
    expect(contentDisplay(notice, 'local', NOW)?.body).toBe('shop-api · 回合结束\n改好了，测试都过了。');
  });

  it('和「待你处理」卡片的说明逐字相同', () => {
    const notice = attention({ reason: 'question', glance: { question: { first: '用哪个分支？', count: 1 } } });
    const detail = waitingDetail(notice.issue, notice.glance, NOW);
    expect(contentDisplay(notice, 'local', NOW)?.body.split('\n')[1]).toBe(detail);
    expect(detail).toBe('用哪个分支？');
  });

  it('没有说明时只有第一行，不留空行', () => {
    expect(contentDisplay(attention({ reason: 'turn_end' }), 'local', NOW)?.body).toBe('shop-api · 回合结束');
  });

  it('不认识的原因照原样写', () => {
    expect(contentDisplay(attention({ reason: 'brand_new' }), 'local', NOW)?.body).toBe('shop-api · brand_new');
  });

  it('标题和正文原样，空白不裁', () => {
    const shown = contentDisplay(
      attention({
        reason: 'question',
        issue: { title: '  两头有空格  ' },
        glance: { question: { first: ' 问 ', count: 1 } },
      }),
      'local',
      NOW,
    );
    expect(shown?.title).toBe('#12   两头有空格  ');
    expect(shown?.body).toBe('shop-api · 提问\n 问 ');
  });

  it('glance 缺了也照样拼，按没有说明处理', () => {
    const data = { kind: 'attention', projectName: 'shop-api', issue: attention({ reason: 'question' }).issue };
    expect(contentDisplay(data, 'local', NOW)?.body).toBe('shop-api · 提问');
  });
});

describe('请用户审阅文件', () => {
  const { review, reminder } = coordinatorNotices;
  const id = review.coordinator.id;
  const show = (notice: unknown) =>
    pushDisplay(text({ apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice }), HOSTED, NOW);
  const opens = { path: paths.coordinator(id, { target: { kind: 'request', n: 70 } }) };

  it('只有日期名加上项目，旧通知没有项目名仍能看', () => {
    const display = (title: string, project?: string) =>
      show({ ...review, coordinator: { id, title, project } })?.title;
    expect(display('12-30', 'vibench')).toBe('请你审阅 2 个文件 · vibench 12-30');
    expect(display('12-30-1', 'vibench')).toBe('请你审阅 2 个文件 · vibench 12-30-1');
    expect(display('修登录', 'vibench')).toBe('请你审阅 2 个文件 · 修登录');
    expect(display('12-30')).toBe('请你审阅 2 个文件 · 12-30');
  });

  it('写几个文件、第一个是什么、要看什么；点开是那次请看的文件', () => {
    expect(show(review)).toMatchObject({
      title: '请你审阅 2 个文件 · 结账页改版',
      body: '窄屏结账页的截图，另有 1 个文件\n要你看：按钮的文字，和没有优惠券时的样子',
      tag: `vibench:${PUSH_FIXTURE_HOST_ID}:crd:${id}:review:E:70`,
      data: opens,
    });
    expect(show({ ...review, review: { ...review.review, count: 1, forUser: null } })).toMatchObject({
      title: '请你审阅 1 个文件 · 结账页改版',
      body: '窄屏结账页的截图',
    });
  });

  it('都是方案或都是结果的写是哪一种', () => {
    const title = (count: number, kind: unknown) => show({ ...review, review: { ...review.review, count, kind } }).title;
    expect(title(1, 'plan')).toBe('方案等你批准 · 结账页改版');
    expect(title(2, 'plan')).toBe('2 份方案等你批准 · 结账页改版');
    expect(title(1, 'result')).toBe('结果等你看 · 结账页改版');
    expect(title(1, 'other')).toBe('Vibench');
    const again = (count: number, files: number, filesKind: unknown) =>
      show({ ...reminder, question: { ...reminder.question, count, files, filesKind } }).title;
    expect(again(0, 2, 'plan')).toBe('2 份方案还在等你批准 · 结账页改版');
    expect(again(0, 1, 'result')).toBe('结果还在等你看 · 结账页改版');
    expect(again(3, 1, 'result')).toBe('1 个文件和 3 个问题还在等你 · 结账页改版');
  });

  it('和没答的问题合成一次提醒，写最久的是哪一个、等了多久', () => {
    expect(show(reminder)).toMatchObject({
      title: '2 个文件和 3 个问题还在等你 · 结账页改版',
      body: '最久的已经等了 1 小时：窄屏结账页的截图',
      tag: `vibench:${PUSH_FIXTURE_HOST_ID}:crd:question_reminder`,
      data: opens,
    });
    expect(show({ ...reminder, question: { ...reminder.question, count: 0, files: 1 } })).toMatchObject({
      title: '1 个文件还在等你审阅 · 结账页改版',
      body: '窄屏结账页的截图\n已经等了 1 小时',
      data: opens,
    });
    expect(show({ ...reminder, question: { ...reminder.question, count: 0 } })).toMatchObject({
      title: '2 个文件还在等你审阅 · 结账页改版',
      body: '最久的已经等了 1 小时：窄屏结账页的截图',
    });
    expect(show({ ...reminder, ref: 'Q6', text: '何时发？' })).toMatchObject({
      body: '最久的已经等了 1 小时：checkout 问：何时发？',
      data: { path: paths.coordinator(id, { target: { kind: 'question', n: 6 } }) },
    });
  });

  it('读不懂的只显示通用文字', () => {
    for (const fields of [{ count: 0 }, { count: '2' }, { forUser: undefined }])
      expect(show({ ...review, review: { ...review.review, ...fields } })).toMatchObject(GENERIC_TEXT);
    expect(show({ ...review, ref: 'Q2' })).toMatchObject(GENERIC_TEXT);
    expect(show({ ...review, review: undefined })).toMatchObject(GENERIC_TEXT);
  });
});

describe('Question 的再通知', () => {
  const initial = {
    ...coordinatorNotices.question,
    occurrence: 1,
    question: {
      across: null,
      forWorker: 'checkout',
      count: 2,
      files: 0,
      filesKind: null,
      askedEntry: 41,
      waitedMinutes: null,
    },
  };
  const reminder = {
    ...initial,
    event: 'question_reminder',
    question: { ...initial.question, count: 5, waitedMinutes: 70 },
  };
  const id = initial.coordinator.id;
  const tag = `vibench:${PUSH_FIXTURE_HOST_ID}:crd:${id}`;
  const show = (notice: unknown) =>
    pushDisplay(text({ apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice }), HOSTED, NOW);

  it('每组首次各占一条，再通知换组后沿用同一个 tag，点开到当前最早一组', () => {
    expect(show(initial)).toMatchObject({
      title: '2 个问题等你回答 · 结账页改版',
      body: 'checkout 问：' + initial.text,
      tag: tag + ':question:Q2',
      data: { path: paths.coordinator(id, { target: { kind: 'question', n: 2 } }) },
    });
    expect(show(reminder)).toMatchObject({
      title: '5 个问题等你回答 · 结账页改版',
      body: 'checkout 问：' + initial.text + '\n最久的已经等了 1 小时 10 分',
      tag: `vibench:${PUSH_FIXTURE_HOST_ID}:crd:question_reminder`,
      renotify: true,
      data: { path: paths.coordinator(id, { target: { kind: 'question', n: 2 } }) },
    });
    expect(
      show({
        ...reminder,
        ref: 'Q6',
        text: '何时发？',
        question: {
          across: null,
          forWorker: null,
          count: 1,
          files: 0,
          filesKind: null,
          askedEntry: 55,
          waitedMinutes: 32,
        },
      }),
    ).toMatchObject({
      title: '有问题等你回答 · 结账页改版',
      body: '何时发？\n已经等了 32 分钟',
      tag: `vibench:${PUSH_FIXTURE_HOST_ID}:crd:question_reminder`,
      data: { path: paths.coordinator(id, { target: { kind: 'question', n: 6 } }) },
    });
  });

  it('读不懂的再通知只显示通用文字', () => {
    expect(show(reminder).tag).toBe(`vibench:${PUSH_FIXTURE_HOST_ID}:crd:question_reminder`);
    for (const question of [
      null,
      undefined,
      ...[
        { count: 0 },
        { count: 1.5 },
        { forWorker: 42 },
        { askedEntry: '41' },
        { waitedMinutes: null },
        { waitedMinutes: -1 },
        { files: undefined },
        { files: -1 },
        { filesKind: 'other' },
      ].map((fields) => ({ ...reminder.question, ...fields })),
    ])
      expect(show({ ...reminder, question })).toMatchObject(GENERIC_TEXT);
    expect(show({ ...reminder, ref: 'F2' })).toMatchObject(GENERIC_TEXT);
    // A file waited longest, and none is counted.
    expect(show({ ...reminder, ref: 'E:70' })).toMatchObject(GENERIC_TEXT);
  });
});

// An open page shows a Coordinator's notice itself (kb/plans/2026-12-25-notification-sound/page-alerts.md, A1): what it
// shows must be what the push would have been, or the two would read as two things.
describe('页面自己弹的', () => {
  const owners = [
    ['托管', HOSTED, PUSH_FIXTURE_HOST_ID],
    ['本机', LOCAL, null],
  ] as const;
  for (const [name, owner, hostId] of owners)
    it.each(Object.entries(coordinatorNotices))(`${name}的 %s：和同一条的 Web Push 一字不差`, (_name, notice) => {
      const pushed = pushDisplay(text({ apiVersion: API_VERSION, hostId, notice }), owner, NOW);
      expect(pageNotice(notice, hostId, NOW)).toEqual(pushed);
      expect(pushed).not.toMatchObject(GENERIC_TEXT);
    });

  it('读不懂的：不弹，留给 Web Push 说', () => {
    expect(pageNotice({ ...coordinatorNotices.question, ref: 'x' }, null, NOW)).toBeNull();
  });

  it('交给浏览器的参数：没有 tag 时不带 renotify（浏览器会拒绝）', () => {
    const shown = pageNotice(coordinatorNotices.question, null, NOW)!;
    expect(notificationOptions(shown)).toMatchObject({ body: shown.body, tag: shown.tag, renotify: true, data: shown.data });
    const enabled = pushDisplay(text(pushEnvelopes.localEnabled), LOCAL, NOW);
    expect(notificationOptions({ ...enabled, renotify: true })).not.toHaveProperty('renotify');
  });
});

it('合并提醒在页面和系统里共用名字、件数、等待时间和同一个替换标记', () => {
  const expected = {
    title: '7 个文件和 2 个问题还在等你',
    body: '文档站 4 件 · 结账页改版 2 件 · 另外 2 个共 3 件\n最久的等了 1 天 15 小时',
    tag: 'vibench:local:crd:question_reminder',
    renotify: true,
    data: { path: '/?list=waits' },
  };
  expect(pageNotice(digest, null, NOW)).toMatchObject(expected);
  expect(pushDisplay(text({ ...pushEnvelopes.localCoordinatorReminder, notice: digest }), LOCAL, NOW)).toMatchObject(
    expected,
  );
  const across = {
    coordinators: 2,
    top: [
      { title: '文档站', things: 3 },
      { title: '结账页改版', things: 2 },
    ],
  };
  const question = { ...digest.question, count: 5, files: 0, across, waitedMinutes: 185 };
  expect(contentDisplay({ ...digest, question, ref: 'Q1' }, 'local', NOW)).toMatchObject({
    title: '5 个问题还在等你回答',
    body: '文档站 3 件 · 结账页改版 2 件\n最久的等了 3 小时 5 分',
  });
  expect(
    contentDisplay({ ...digest, question: { ...question, count: 0, files: 5, filesKind: 'plan' } }, 'local', NOW)
      ?.title,
  ).toBe('5 份方案还在等你批准');
});
