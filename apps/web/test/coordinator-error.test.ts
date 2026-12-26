import { CancelledError } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient, OutcomeUnknownError } from '../src/lib/api/client.ts';
import {
  annotationFailure,
  cancelFailure,
  commandFailure,
  errorWords,
  muteFailure,
  shelveFailure,
} from '../src/lib/coordinator-error.ts';

// What a command that failed says (R5): refused, or the answer lost on the way, when nobody knows
// whether the server did it.

const refused = new ApiError(409, 'coordinator_ended', '这个 Coordinator 已经结束');
const lost = [
  new OutcomeUnknownError(),
  new ApiError(0, 'network_error', '连不上 Server', 'TypeError: Failed to fetch'),
];

describe('commandFailure：Coordinator 命令失败时说什么', () => {
  it('Server 拒绝的：说没成，带上它的原话', () => {
    expect(commandFailure('send', refused)).toBe('没发出去，原稿还在：这个 Coordinator 已经结束');
    expect(commandFailure('create', refused)).toBe('没有建成：这个 Coordinator 已经结束');
    expect(commandFailure('end', refused)).toBe('End 没成功：这个 Coordinator 已经结束');
    expect(commandFailure('reopen', refused)).toBe('Reopen 没成功：这个 Coordinator 已经结束');
    expect(commandFailure('rename', refused)).toBe('改名没成功：这个 Coordinator 已经结束');
    expect(commandFailure('retry', refused)).toBe('重试没成功：这个 Coordinator 已经结束');
    expect(commandFailure('reload', refused)).toBe('重新读取配置没成功：这个 Coordinator 已经结束');
  });

  it('列表里叫「结束」「重新打开」；命令没发出去就失败的一定没做成，不说不确定', () => {
    expect(commandFailure('end', refused, { name: '结束' })).toBe('结束没成功：这个 Coordinator 已经结束');
    expect(commandFailure('reopen', refused, { name: '重新打开' })).toBe('重新打开没成功：这个 Coordinator 已经结束');
    for (const error of lost) {
      expect(commandFailure('end', error, { name: '结束' })).toMatch(/^不确定这次结束成没成/);
      expect(commandFailure('end', error, { name: '结束', unsent: true })).toMatch(/^结束没成功：/);
    }
  });

  it('整组回答：别人先答了或 Router 取消了就照实说；丢了回执不说没成功、不叫人再试', () => {
    expect(commandFailure('answer', new ApiError(409, 'question_not_open', 'Question group is closed'))).toBe(
      '这一组问题已经答过或取消了，你的回答没有送出。页面上是现在的状态',
    );
    for (const error of lost) {
      const words = commandFailure('answer', error);
      expect(words).toMatch(/^不确定这次回答成没成/);
      expect(words).not.toMatch(/没成功|再试|重试/);
    }
  });

  it('回答丢在路上的：只说不确定，不说没发出去或没成功', () => {
    for (const error of lost) {
      for (const command of ['send', 'create', 'end', 'reopen', 'rename', 'retry'] as const) {
        const words = commandFailure(command, error);
        expect(words).toMatch(/^不确定/);
        expect(words).not.toMatch(/没发出去|没成功|没有建成/);
      }
      expect(commandFailure('send', error)).toContain('原稿还在');
    }
  });
});

/**
 * The direct entrance: fetch has answered with its status, and the body does not arrive whole. No
 * transport marks why (the tunnel does), so what is thrown is the platform's own error.
 */
const answering = (status: number, body: () => BodyInit) =>
  createApiClient({
    fetch: async () => new Response(body(), { status, headers: { 'content-type': 'application/json' } }),
  });
const dropped = () =>
  new ReadableStream({
    pull: (controller) => controller.error(new TypeError('network error')),
  });
const half = () => '{"rev":3,"entry":{"se';

const commands = (api: ReturnType<typeof createApiClient>) =>
  [
    ['send', () => api.sendCoordinatorMessage('crd_1', '接着做')],
    ['create', () => api.createCoordinator('p-notes')],
    ['rename', () => api.renameCoordinator('crd_1', '新名字')],
    ['end', () => api.endCoordinator('crd_1')],
    ['reopen', () => api.reopenCoordinator('crd_1')],
    ['retry', () => api.retryCoordinatorRouter('crd_1')],
    ['answer', () => api.answerCoordinatorQuestionGroup('crd_1', 7, { answers: [] })],
    ['cancel', () => api.cancelCoordinatorMessage('crd_1', 7)],
  ] as const;

describe('直通和打断的拒绝（web.md P5）', () => {
  const refusal = (code: string) => new ApiError(409, code, 'the server says it in English');

  it('按错误码说，不用 Server 的英文原话', () => {
    expect(errorWords(refusal('coordinator_worker_settling'))).toBe('它上一轮的记录还没到齐，过几秒再发。');
    expect(errorWords(refusal('coordinator_worker_archived'))).toBe('它已经归档了。到它的会话里说话可以重新启用它。');
    expect(errorWords(refusal('coordinator_worker_not_working'))).toBe('它现在没有可以打断的回合。');
    for (const code of ['coordinator_worker_taken_over', 'coordinator_takeover_changed'])
      expect(commandFailure('send', refusal(code))).toBe('接管状态刚变了，请确认后再发');
    expect(errorWords(refusal('coordinator_nothing_to_hand_back'))).toBe('你现在没有接管这个 Worker。');
  });

  it('放进各自命令的说法里：发话留着原稿，交回、打断说没成功', () => {
    expect(commandFailure('send', refusal('coordinator_worker_settling'))).toBe(
      '没发出去，原稿还在：它上一轮的记录还没到齐，过几秒再发。',
    );
    expect(commandFailure('handback', refusal('coordinator_nothing_to_hand_back'))).toBe(
      '交回没成功：你现在没有接管这个 Worker。',
    );
    expect(commandFailure('interrupt', refusal('coordinator_worker_not_working'))).toBe(
      '打断没成功：它现在没有可以打断的回合。',
    );
    for (const error of lost) {
      expect(commandFailure('handback', error)).toMatch(/^不确定这次交回成没成/);
      expect(commandFailure('interrupt', error)).toMatch(/^不确定这次打断成没成/);
    }
  });
});

describe('直连：Server 已经回了 2xx，正文没读完整', () => {
  it.each([
    ['读到一半断线', dropped],
    ['正文只到了一半', half],
  ])('%s：每个命令都只说不确定', async (_name, body) => {
    for (const [command, run] of commands(answering(201, body))) {
      const error = await run().then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).not.toBeNull();
      const words = commandFailure(command, error);
      expect(words, command).toMatch(/^不确定/);
      expect(words, command).not.toMatch(/没发出去|没成功|没有建成/);
    }
  });

  it('Server 拒绝而正文读断：状态已经说明没成', async () => {
    const error = await answering(409, dropped)
      .sendCoordinatorMessage('crd_1', '接着做')
      .catch((thrown: unknown) => thrown);
    expect(commandFailure('send', error)).toMatch(/^没发出去，原稿还在/);
  });
});

describe('审阅没发出去', () => {
  it('Coordinator 已经撤回：照实说；写的意见还在', () => {
    const gone = new ApiError(409, 'review_not_open', 'the server says it in English');
    expect(annotationFailure(gone)).toBe('没发出去：Coordinator 已经撤回，不用看了。你处理的都还在，可以再发');
    expect(shelveFailure(gone)).toBe('没有搁置：Coordinator 已经撤回，不用看了');
  });
  it('答复丢在路上的：不说没搁置', () => {
    for (const error of lost) {
      expect(shelveFailure(error)).toMatch(/^不确定搁置了没有/);
      expect(annotationFailure(error)).toMatch(/^不确定送到没有/);
    }
  });
});

describe('静音没成', () => {
  it('说原因；取消静音没成也说是取消', () => {
    const past = new ApiError(400, 'invalid_request', '选的时间已经过了，请核对这台设备的时间');
    expect(muteFailure(past, false)).toBe('没有静音：选的时间已经过了，请核对这台设备的时间');
    expect(muteFailure(past, true)).toBe('没有取消静音：选的时间已经过了，请核对这台设备的时间');
    expect(muteFailure(new CancelledError(), false)).toBe('没有静音：连接换过了，可以再点一次');
  });
  it('答复丢在路上的：不说没静音', () => {
    for (const error of lost) {
      expect(muteFailure(error, false)).toMatch(/^不确定静音了没有.*名字后面没出现静音标记再点一次$/);
      expect(muteFailure(error, true)).toMatch(/^不确定取消静音了没有.*静音标记还在再点一次$/);
    }
  });
});

describe('取消发送没成', () => {
  const refusal = (code: string, status = 409) => new ApiError(status, code, 'the server says it in English');

  it('晚了一步：说谁已经收到', () => {
    const late = refusal('coordinator_message_already_sent');
    for (const to of ['router', null]) expect(cancelFailure(to, late)).toBe('Coordinator 已经收到，取消不了');
    expect(cancelFailure('builder', late)).toBe('builder 已经收到，取消不了');
  });

  it('别的原因照命令的说法；答复丢了只说不确定', () => {
    expect(cancelFailure('router', refusal('coordinator_message_not_sent'))).toBe(
      '取消发送没成功：这条消息没有送出，不用取消。',
    );
    for (const error of lost) expect(cancelFailure('builder', error)).toMatch(/^不确定这次取消发送成没成/);
  });
});
