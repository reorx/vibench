import { describe, expect, it } from '@vibench/test-kit';
import { PUSH_INPUT_LIMIT, PUSH_PAYLOAD_LIMIT, declarativePush, readPush, readPushEnvelope } from '../src/push.ts';
import { applePush, digest, pushEnvelopes, pushMalformed, pushOtherVersions } from '../fixtures/push.ts';
import { fc } from './support/property.ts';
import { API_VERSION } from '../src/version.ts';

describe('声明式推送', () => {
  const origin = 'https://app.vibench.dev';

  it('通知自带通用文字和通知入口，最长的信封加上外壳和 aes128gcm 开销仍不超过 4096 字节', () => {
    expect(declarativePush(pushEnvelopes.hostedAttention, origin)).toEqual(applePush);
    const longest = declarativePush(pushEnvelopes.hostedCoordinatorAtLimit, origin);
    expect(new TextEncoder().encode(JSON.stringify(longest)).length + 103).toBeLessThanOrEqual(4096);
    expect(readPush(JSON.stringify(longest))).toEqual(pushEnvelopes.hostedCoordinatorAtLimit);
  });

  it('合并提醒的声明式入口打开待处理，损坏的件数或名字不带进页面', () => {
    const push = (across: unknown) =>
      declarativePush(
        {
          apiVersion: API_VERSION,
          hostId: null,
          notice: { ...digest, question: { ...digest.question, across } },
        },
        origin,
      ).notification.navigate;
    const { across } = digest.question;
    expect(push(across)).toBe(origin + '/notification?host=local&version=' + API_VERSION + '&page=waits');
    for (const top of [
      [],
      [...across.top, across.top[0]],
      [{ title: 42, things: 4 }, across.top[1]],
      [{ title: null, things: -1 }, across.top[1]],
      [{ title: null, things: 9 }, across.top[1]],
    ])
      expect(push({ ...across, top })).toBe(origin + '/');
  });

  it('任意有效题号都打开那组问题，格式不对就回首页', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000_000 }), fc.boolean(), (n, valid) => {
        const { notice, ...shell } = pushEnvelopes.localCoordinatorQuestion;
        const ref = valid ? 'Q' + n : 'Q' + n + '/bad';
        const push = declarativePush({ ...shell, notice: { ...notice, ref } }, origin);
        const entry =
          valid && n > 0 && n < 1_000_000_000
            ? `/notification?host=local&version=${API_VERSION}&coordinator=${notice.coordinator.id}&question=${n}`
            : '/';
        expect(push.notification.navigate).toBe(origin + entry);
      }),
    );
  });

  it('无论通知内容，两种格式都原样读回同一信封', () => {
    fc.assert(
      fc.property(
        fc.jsonValue().filter((notice) => notice !== null),
        (notice) => {
          const envelope = { ...pushEnvelopes.hostedAttention, notice };
          const wrapped = JSON.stringify(declarativePush(envelope, origin));
          if (new TextEncoder().encode(wrapped).length > PUSH_INPUT_LIMIT) return;
          expect(readPush(wrapped)).toEqual(envelope);
          expect(readPush(JSON.stringify(envelope))).toEqual(envelope);
        },
      ),
    );
  });

  it('不把错误标识、损坏的内层信封或过大的外壳当成通知', () => {
    expect(readPush(JSON.stringify({ ...applePush, web_push: 1 }))).toBeNull();
    expect(readPush(JSON.stringify({ ...applePush, notification: null }))).toBeNull();
    expect(readPush(JSON.stringify({ ...applePush, pad: '长'.repeat(3000) }))).toBeNull();
    for (const data of [null, false, { ...applePush.notification.data, path: '/' }, applePush])
      expect(readPush(JSON.stringify({ ...applePush, notification: { ...applePush.notification, data } }))).toBeNull();
  });
});

describe('推送的固定信封', () => {
  it('herdr 通知在本机和托管入口携带同一份设备与 pane 信息', () => {
    expect(pushEnvelopes.localHerdr.hostId).toBeNull();
    expect(pushEnvelopes.hostedHerdr.hostId).toBe(pushEnvelopes.hostedEnabled.hostId);
    expect(pushEnvelopes.hostedHerdr.apiVersion).toBe(API_VERSION);
    expect(pushEnvelopes.localHerdr.notice).toEqual(pushEnvelopes.hostedHerdr.notice);
    expect(pushEnvelopes.hostedHerdr.notice).toEqual({
      kind: 'herdr',
      device: { id: 'dsp_macmini', name: 'Mac mini' },
      showDevice: true,
      agent: { paneId: 'w1:p1', kind: 'claude', name: 'backend', workspace: 'Vibench', tab: 'Server' },
    });
  });

  it('Coordinator 的每种通知本机和托管同一份内容；顶着上限的那条托管信封正好 3000 字节', () => {
    const pairs = [
      [pushEnvelopes.localCoordinatorQuestion, pushEnvelopes.hostedCoordinatorQuestion],
      [pushEnvelopes.localCoordinatorReply, pushEnvelopes.hostedCoordinatorReply],
      [pushEnvelopes.localCoordinatorFlag, pushEnvelopes.hostedCoordinatorFlag],
      [pushEnvelopes.localCoordinatorRouter, pushEnvelopes.hostedCoordinatorRouter],
      [pushEnvelopes.localCoordinatorReview, pushEnvelopes.hostedCoordinatorReview],
      [pushEnvelopes.localCoordinatorReminder, pushEnvelopes.hostedCoordinatorReminder],
    ] as const;
    expect(pairs.map(([local]) => local.notice.event)).toEqual([
      'question',
      'reply',
      'flag',
      'router_stopped',
      'review',
      'question_reminder',
    ]);
    for (const [local, hosted] of pairs) {
      expect([local.hostId, hosted.hostId]).toEqual([null, pushEnvelopes.hostedEnabled.hostId]);
      expect(local.notice).toEqual(hosted.notice);
    }
    const limit = JSON.stringify(pushEnvelopes.hostedCoordinatorAtLimit);
    expect(new TextEncoder().encode(limit).length).toBe(PUSH_PAYLOAD_LIMIT);
  });

  it('当前版本的每种通知原样读出三个字段，示例的最终 JSON 不超过 3000 字节', () => {
    expect([PUSH_PAYLOAD_LIMIT, PUSH_INPUT_LIMIT]).toEqual([3000, 8192]);
    for (const envelope of Object.values(pushEnvelopes)) {
      const text = JSON.stringify(envelope);
      expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(PUSH_PAYLOAD_LIMIT);
      expect(readPushEnvelope(text)).toEqual(envelope);
    }
  });

  it('别的版本照样读出外壳，notice 原样交出、不解释', () => {
    for (const envelope of pushOtherVersions) expect(readPushEnvelope(JSON.stringify(envelope))).toEqual(envelope);
  });

  it.each(pushMalformed)('不是信封：$name', ({ text }) => {
    expect(readPushEnvelope(text)).toBeNull();
  });

  it('按 UTF-8 字节数限长：8 KiB 以内的多字节内容可读，超出一个字节就不读', () => {
    const shell = JSON.stringify({ apiVersion: 1, hostId: null, notice: '' });
    const fill = (bytes: number) => '中'.repeat(Math.floor(bytes / 3)) + 'a'.repeat(bytes % 3);
    const exact = JSON.stringify({ apiVersion: 1, hostId: null, notice: fill(PUSH_INPUT_LIMIT - shell.length) });
    expect(new TextEncoder().encode(exact).length).toBe(PUSH_INPUT_LIMIT);
    expect(readPushEnvelope(exact)).not.toBeNull();
    const over = JSON.stringify({ apiVersion: 1, hostId: null, notice: fill(PUSH_INPUT_LIMIT - shell.length + 1) });
    expect(readPushEnvelope(over)).toBeNull();
  });
});
