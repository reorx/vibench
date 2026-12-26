import { composeReply } from '@vibench/prompts';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import type { Config } from '../src/config.ts';
import { sessions } from '../src/db/schema.ts';
import type { RuntimeOptions } from '../src/runtime.ts';
import {
  checkIdle,
  givenTexts,
  issueService,
  replicated,
  runEngine,
  startPayloadOf,
  startedBy,
  startsWhenOnDevice,
} from './support/engine.ts';
import { type FakeDispatcher, timedOut } from './support/fake-dispatcher.ts';
import { type TestServer, getIssue, getItems, startSession, startTestServer, waitFor } from './support/harness.ts';
import { PLAN_REQUEST_ID, emitPlan, exitPlanMode, planVersion, planVersionPath } from './support/plans.ts';
import { REQUEST_ID, emitQuestion, livePlanQuestion } from './support/questions.ts';
import { stopsSessions } from './support/queue.ts';
import { CLAUDE_SESSION_ID, assistantText, detachedAnswerText, requestItem, restartDispatcher, toolUse } from './support/restart.ts';
import { sleep } from './support/wait.ts';

// Sessions that wait for the user with their process there, idle past the time limit, have the process
// released and become paused (kb/plans/2026-11-15-idle-reclaim-and-process-monitor/idle-reclaim.md, the
// table in 测试与验证). The clock is the server's own, frozen and moved on by hand.

const MINUTE = 60_000;
/** The time limit of these tests, in minutes. */
const LIMIT = 60;
const completed = { type: 'result', subtype: 'success', is_error: false, result: '做完了' };
/** What claude prints every ten minutes or so while it waits (kb/docs/claude-code-behavior.md E12). */
const commandsChanged = { type: 'system', subtype: 'commands_changed', commands: [] };
const ANNOTATION = {
  id: 'ann_1',
  quote: '看板视图',
  start: 10,
  end: 14,
  comment: ' 先不做拖拽 ',
  createdAt: '2026-09-30T04:00:00.000Z',
  updatedAt: '2026-09-30T04:00:00.000Z',
};
const REVIEW = { annotations: [ANNOTATION], comment: '  先看 Server。\n' };

type Options = Omit<RuntimeOptions, 'now' | 'logger' | 'agents'>;

function serve(config: Partial<Config> = {}, options: Options = {}): Promise<TestServer> {
  return startTestServer({ idleTimeoutMs: LIMIT * MINUTE, ...config }, undefined, {
  ...options,
  });
}

function watch(server: TestServer, running: { dispatcher: FakeDispatcher; issue: any; sessionId: string }) {
  const { issue, sessionId } = running;
  let dispatcher = running.dispatcher;
  const db = server.runtime.db;
  stopsSessions(dispatcher);
  server.clock.freeze();
  const f = {
    server,
    issue,
    sessionId,
    db,
    get dispatcher() {
      return dispatcher;
    },
    set dispatcher(next: FakeDispatcher) {
      dispatcher = next;
    },
    async emit(...messages: Record<string, unknown>[]) {
      for (const message of messages) {
        const event = dispatcher.emitMessage(sessionId, message);
        await dispatcher.waitForAck(sessionId, event.seq);
      }
    },
    /** After a heartbeat: with the clock moved on, a dispatcher that has not been heard from counts as offline. */
    async check() {
      await dispatcher.heartbeat();
      await checkIdle(server, dispatcher);
    },
    /** The release's end is there: on the device it comes after the check. */
    released: () => waitFor(async () => (await f.view()).status === 'interrupted', 'the session released'),
    /** The process the session is resumed on is ready: the old way's start carried the words, the device's takes them first. */
    async ready(count = 2) {
      await waitFor(() => f.starts().length >= count, 'session.start');
      await startsWhenOnDevice(server, dispatcher, sessionId);
    },
    /** Moves the clock on by minutes, then looks. */
    async after(minutes: number) {
      server.clock.advance(minutes * MINUTE);
      await f.check();
    },
    row: () => db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!,
    stops: () => dispatcher.commandsNamed('session.stop').filter((c) => c.payload.sessionId === sessionId).length,
    starts: () => dispatcher.commandsNamed('session.start'),
    view: async () => (await server.api.get(`/api/sessions/${sessionId}`)).body.session,
    items: () => getItems(server, sessionId),
    interruptions: async () =>
      (await server.api.get(`/api/issues/${issue.id}/activities`)).body.activities
        .filter((activity: any) => activity.kind === 'session_interrupted')
        .map((activity: any) => activity.data),
    attention: async () => (await getIssue(server, issue.id)).run.attention,
  };
  return f;
}
type Watch = ReturnType<typeof watch>;

/** A plan mode session whose claude asks to leave plan mode with the real plan and waits for the review: seq 1 to 3. */
async function planWaits(config: Partial<Config> = {}, options: Options = {}) {
  const server = await serve(config, options);
  const f = watch(server, await startSession(server, { planMode: true }));
  await f.emit(toolUse(exitPlanMode().toolUseId, 'ExitPlanMode'));
  emitPlan(f.dispatcher, f.sessionId);
  await f.dispatcher.waitForAck(f.sessionId, 3);
  return Object.assign(f, { path: await planVersionPath(server, f.issue.id) });
}

/** A plan mode session whose claude asked a question and waits for the answer: seq 1 to 3. */
async function questionWaits(config: Partial<Config> = {}, options: Options = {}) {
  const fixture = livePlanQuestion();
  const server = await serve(config, options);
  const f = watch(server, await startSession(server, { planMode: true }));
  await f.emit(toolUse(fixture.toolUseId, 'AskUserQuestion', fixture.input));
  emitQuestion(f.dispatcher, f.sessionId, fixture);
  await f.dispatcher.waitForAck(f.sessionId, 3);
  return Object.assign(f, { input: fixture.input, path: `/api/sessions/${f.sessionId}/requests/${REQUEST_ID}/answer` });
}

/** A session whose turn completed with nothing left running: it waits for the user's next message. */
async function turnOver(config: Partial<Config> = {}, options: Options = {}) {
  const server = await serve(config, options);
  const f = watch(server, await startSession(server));
  await f.emit(assistantText('做完了'), completed);
  return f;
}

/** What a session released for idling leaves: paused, the interruption on the timeline and in the activity says so, nothing for the user to do. */
async function expectReleased(f: Watch, before: unknown) {
  await f.released();
  expect(f.stops()).toBe(1);
  expect(await f.view()).toMatchObject({
    status: 'interrupted',
    paused: true,
    canResume: true,
    busy: false,
  });
  const items = await f.items();
  expect(items.at(-1)).toMatchObject({
    kind: 'session_interrupted',
    reason: 'paused',
    pausedBy: 'idle',
    idleMinutes: LIMIT,
  });
  expect(items.filter((item) => item.kind === 'session_ended')).toEqual([]);
  expect(await f.interruptions()).toEqual([{ paused: true, pausedBy: 'idle', idleMinutes: LIMIT }]);
  expect(await f.attention()).toEqual(before);
  // The old table's columns, which the device has no counterpart of.
}

/**
 * The process of the session started again as `start` says, and its Agent was given `words`: the old way's start
 * carries them, the device hands them over once the process runs (an answer or a revision it sends itself).
 */
async function restartedWith(f: Watch, start: Record<string, unknown>, words: string) {
  expect(f.dispatcher.commandsNamed('session.start').at(-1)!.payload).toMatchObject(start);
  await waitFor(() => givenTexts(f.dispatcher, f.sessionId).includes(words) || undefined, 'the words at the agent');
}

describe('在等你的会话过了时限：释放进程，暂停连接', () => {
  it('等 plan 审阅：发出 session.stop，会话暂停连接；plan 仍在等你审阅（detached），说明写空闲超时，没有新的关注；之后发回批注，带着批注恢复会话，仍以 plan mode', async () => {
    const f = await planWaits();
    const before = await f.attention();
    expect(before).toMatchObject({ reason: 'plan' });

    await f.after(LIMIT - 1);
    expect(f.stops()).toBe(0);
    await f.after(1);

    await expectReleased(f, before);
    // The end the stop brought, stored as it came.
    expect(await f.view()).toMatchObject({ endReason: 'stopped' });
    expect(await requestItem(f.server, f.sessionId, PLAN_REQUEST_ID)).toMatchObject({
      state: 'pending',
      detached: true,
    });
    expect(await planVersion(f.server, f.issue.id)).toMatchObject({ state: 'pending' });
    expect(await f.view()).toMatchObject({ waitingForUser: 'plan' });
    expect((await getIssue(f.server, f.issue.id)).run).toMatchObject({ status: 'running' });

    const revised = await f.server.api.post(`${f.path}/revise`, REVIEW);
    expect(revised.status).toBe(200);
    await f.ready();
    await restartedWith(
      f,
      { sessionId: f.sessionId, planMode: true, resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID } },
      composeReply({ kind: 'revision', agent: 'claude', native: true, detached: true, review: REVIEW }),
    );
    expect(revised.body.version).toMatchObject({ state: 'revised', decision: 'revise' });
  });

  it('等提问：提问没有被作废，仍在等（detached）；之后回答，带着回答恢复会话', async () => {
    const f = await questionWaits();
    const before = await f.attention();
    await f.after(LIMIT);

    await expectReleased(f, before);
    expect(await requestItem(f.server, f.sessionId, REQUEST_ID)).toMatchObject({ state: 'pending', detached: true });

    const answers = { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] };
    const response = await f.server.api.post(f.path, answers);

    expect(response.status).toBe(200);
    await f.ready();
    await restartedWith(f, { planMode: true }, detachedAnswerText(f.input, answers));
    expect(await f.view()).toMatchObject({ paused: false });
  });

  it('回合结束后空闲：释放；你带着消息恢复，消息原样发出', async () => {
    const f = await turnOver();
    const before = await f.attention();
    await f.after(LIMIT);

    await expectReleased(f, before);
    const resumed = await startedBy(
      f.server,
      f.server.api.post(`/api/sessions/${f.sessionId}/resume`, { text: '  接着做\n' }),
      f.dispatcher,
    );

    expect(resumed.body.startError).toBeNull();
    await f.dispatcher.waitForCommand('session.start', 1);
    expect(startPayloadOf(f.dispatcher)).toMatchObject({
      sessionId: f.sessionId,
      resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID },
      prompt: '  接着做\n',
    });
  });

});

describe('不释放', () => {
  /**
   * Arranged on a session whose turn is over; past the time limit it is still running and nothing was stopped. Those
   * with an undo run one after another on one session, which is released at the end: nothing of theirs is left.
   */
  const cases: [string, (f: Watch) => Promise<void> | void, ((f: Watch) => Promise<void> | void)?][] = [
    ['回合进行中', (f) => f.emit(assistantText('还在改')), () => {}],
    [
      '有后台任务在跑',
      (f) =>
        f.emit({
          type: 'system',
          subtype: 'background_tasks_changed',
          tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'sleep 3600' }],
        }),
      (f) => f.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }),
    ],
    [
      '在等额度重置',
      async (f) => {
        await f.emit({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit" });
        expect((await f.view()).usageLimit).toMatchObject({ phase: 'waiting' });
      },
      () => {},
    ],
    [
      '有送达未知的消息',
      async (f) => {
        f.dispatcher.timeOut('session.send');
        await f.server.api.post(`/api/sessions/${f.sessionId}/messages`, { text: '再加一个' });
        await waitFor(
          async () => (await f.items()).findLast((item) => item.kind === 'user_message')?.delivery === 'unknown',
          'the message unknown',
        );
        await f.emit(completed);
      },
    ],
    [
      '有等你决定的权限请求（自动允许没送到）',
      async (f) => {
        f.dispatcher.on('session.answer', (command) => timedOut(command.name));
        await f.emit(toolUse('toolu_write', 'Write', { file_path: '/tmp/a.md', content: 'a' }));
        const event = f.dispatcher.emit('event.session.request.question', {
          sessionId: f.sessionId,
          payload: {
            requestId: 'req_write',
            name: 'Write',
            toolUseId: 'toolu_write',
            input: { file_path: '/tmp/a.md', content: 'a' },
          },
        } as never);
        await f.dispatcher.waitForAck(f.sessionId, event.seq);
        await f.dispatcher.waitForCommand('session.answer');
        expect(await requestItem(f.server, f.sessionId, 'req_write')).toMatchObject({ state: 'pending' });
      },
    ],
    [
      'Claude 保护暂停',
      (f) => guard(f, 'halted'),
      (f) => guard(f, 'clear'),
    ],
  ];
  async function guard(f: Watch, state: 'halted' | 'clear') {
    f.dispatcher.send({ kind: 'claude.guard', guard: { state, reason: 'pause', changedAt: new Date().toISOString() } } as never);
    await waitFor(
      async () => (await f.server.api.get('/api/devices')).body.devices[0].claudeGuard?.state === state || undefined,
      state,
    );
  }
  async function stays(f: Watch, name: string) {
    await f.after(LIMIT + 1);
    await f.after(LIMIT + 1);
    expect(f.stops(), name).toBe(0);
    expect(await f.view(), name).toMatchObject({ status: 'running', paused: false });
  }
  const undone = cases.filter(([, , undo]) => undo);
  it(`${undone.map(([name]) => name).join('、')}：都不释放；都过去以后照样释放`, async () => {
    const f = await turnOver();
    for (const [name, arrange, undo] of undone) {
      await arrange(f);
      await stays(f, name);
      await undo!(f);
      await f.emit(assistantText('好了'), completed);
    }
    await f.after(LIMIT);
    await f.released();
    expect(f.stops()).toBe(1);
  });
  for (const [name, arrange] of cases.filter(([, , undo]) => !undo)) {
    it(name, async () => {
      const f = await turnOver();
      await arrange(f);
      await stays(f, name);
    });
  }

  it('plan 在等你、同时有后台任务在跑：不释放（停掉进程会连后台任务一起停）', async () => {
    const f = await planWaits();
    await f.emit({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'pnpm dev' }],
    });
    await f.after(LIMIT + 1);
    await f.after(LIMIT + 1);
    expect(f.stops()).toBe(0);
    expect(await f.view()).toMatchObject({ status: 'running', paused: false });
  });

});

describe('时限', () => {
  it('配成 0：不启动检查，过多久都不释放', async () => {
    const f = await planWaits({ idleTimeoutMs: 0 }, {});
    f.server.clock.advance(10 * LIMIT * MINUTE);
    await f.dispatcher.heartbeat();
    // The old way's own timer gets time to run; the device's check is the one this makes.
    await checkIdle(f.server, f.dispatcher);
    expect(f.stops()).toBe(0);
    expect(await f.view()).toMatchObject({ status: 'running', paused: false });
  });

  it('说明里的时长是配置的时限', async () => {
    const f = await turnOver({ idleTimeoutMs: 90 * MINUTE });
    await f.after(90);
    await f.released();
    expect((await f.items()).at(-1)).toMatchObject({ kind: 'session_interrupted', pausedBy: 'idle', idleMinutes: 90 });
  });
});

describe('空闲的起点', () => {
  it('等 plan 期间不断有不改变状态的事件进来：起点不变，照样到时限；检查自己定时运行', async () => {
    const f = await planWaits();
    for (let i = 0; i < 5; i++) {
      f.server.clock.advance(10 * MINUTE);
      await f.emit(commandsChanged);
    }
    f.server.clock.advance((LIMIT - 50) * MINUTE);
    await f.dispatcher.heartbeat();
    // The device's own check runs every second of its clock: this is that second.
    f.dispatcher.tick();
    await f.released();
    expect(f.stops()).toBe(1);
  });

  it('你回答了提问：起点清空，Agent 又空闲下来时重新算', async () => {
    const f = await questionWaits();
    f.server.clock.advance(50 * MINUTE);
    await f.dispatcher.heartbeat();
    const answered = await f.server.api.post(f.path, { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] });
    expect(answered.status).toBe(200);

    await f.emit(assistantText('好的'), completed);
    await f.after(LIMIT - 1);
    expect(f.stops()).toBe(0);
    await f.after(1);
    await f.released();
    expect(f.stops()).toBe(1);
  });

  it('你发了消息：起点清空', async () => {
    const f = await turnOver();
    f.server.clock.advance(50 * MINUTE);
    await f.dispatcher.heartbeat();
    expect((await f.server.api.post(`/api/sessions/${f.sessionId}/messages`, { text: '再改一下' })).status).toBe(201);
    await f.after(20);
    expect(f.stops()).toBe(0);
  });

});

describe('释放没有成功', () => {
  it('stop 超时：标记撤回（留着撤回的时间），会话原样，下一轮再试', async () => {
    const f = await turnOver();
    const since = null;
    f.dispatcher.timeOut('session.stop');
    await f.after(LIMIT);
    await waitFor(() => f.stops() === 1 || undefined, 'the release stop');

    expect(f.stops()).toBe(1);
    expect(await f.view()).toMatchObject({ status: 'running', paused: false });

    stopsSessions(f.dispatcher);
    // The device gives up on the unanswered stop first, then the next check puts the mark on again.
    await waitFor(async () => {
      await f.check();
      return f.stops() === 2 || undefined;
    }, 'the second release stop');
    await f.released();
  });

  it('Dispatcher 已经没有这个进程（session_not_found）：会话直接成为暂停连接', async () => {
    const f = await questionWaits();
    const before = await f.attention();
    f.dispatcher.on('session.stop', (command) => ({
      kind: 'result',
      name: command.name,
      ok: false,
      error: { code: 'session_not_found', message: 'no such session' },
    }));
    await f.after(LIMIT);

    await expectReleased(f, before);
    expect(await requestItem(f.server, f.sessionId, REQUEST_ID)).toMatchObject({ state: 'pending', detached: true });
  });
});

describe('stop 超时、撤回标记之后进程才停下（KI-128）', () => {
  /** The release's stop times out at the server (30 seconds on), the mark is withdrawn; the dispatcher still has the stop. */
  async function stopTimesOut(f: Watch) {
    const answer = f.dispatcher.hold('session.stop');
    f.server.clock.advance(LIMIT * MINUTE);
    await f.dispatcher.heartbeat();
    const checking = checkIdle(f.server, f.dispatcher);
    await waitFor(() => f.stops() === 1 || undefined, 'the release stop');
    f.server.clock.advance(30_000);
    // The old way gives up on a stop nobody answered and withdraws the mark (KI-128). The device's stop stays out
    // until the process answers it (release-stop-stays-out): the release goes on, and the process's end is the release's.
    expect(await f.view()).toMatchObject({ status: 'running' });
  }

  /** The process has stopped after all: what the dispatcher says then, the requests it waited on cancelled and its end. */
  async function stopLands(f: Watch) {
    const { dispatcher, sessionId } = f;
    for (const requestId of dispatcher.pendingRequests(sessionId))
      dispatcher.emit('event.session.request_cancelled', { sessionId, payload: { requestId, reason: 'stopped' } } as never);
    const ended = dispatcher.emit('event.session.ended.stopped', { sessionId });
    await dispatcher.waitForAck(sessionId, ended.seq);
  }

  it('晚到的 stopped 仍是暂停连接：提问仍在等你（detached），回答时带着回答自动恢复', async () => {
    const f = await questionWaits();
    const before = await f.attention();
    await stopTimesOut(f);
    f.server.clock.advance(2 * MINUTE);
    await stopLands(f);

    await expectReleased(f, before);
    expect(await requestItem(f.server, f.sessionId, REQUEST_ID)).toMatchObject({ state: 'pending', detached: true });

    await f.dispatcher.heartbeat();
    const answers = { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] };
    expect((await f.server.api.post(f.path, answers)).status).toBe(200);
    await f.dispatcher.waitForCommand('session.start', 1);
    await f.ready();
    await restartedWith(f, {}, detachedAnswerText(f.input, answers));
  });


});

describe('和别的操作撞上', () => {
  /** The release's stop is out and held; what the server is asked next is asked of a session being released. */
  async function releasing(f: Watch) {
    const release = f.dispatcher.hold('session.stop');
    f.server.clock.advance(LIMIT * MINUTE);
    await f.dispatcher.heartbeat();
    const checking = checkIdle(f.server, f.dispatcher);
    await waitFor(() => f.stops() === 1 || undefined, 'the release stop');
    await replicated(f.dispatcher, f.sessionId);
    return async () => {
      release();
      await checking;
    };
  }

  it('释放途中执行 plan（接替）：会话是已结束，不是暂停连接', async () => {
    const f = await planWaits();
    const settle = await releasing(f);

    const executing = startedBy(f.server, f.server.api.post(`${f.path}/execute`), f.dispatcher);
    // The old way sends its own stop; the device's stop in flight is the one the take-over waits for.
    await waitFor(() => f.dispatcher.commandsNamed('sessions.stop').length === 1 || undefined, 'the take-over stop');
    await settle();

    expect((await executing).status).toBe(200);
    expect(await f.view()).toMatchObject({ status: 'ended', paused: false });
    expect((await f.items()).filter((item) => item.kind === 'session_interrupted')).toEqual([]);
    expect(await f.interruptions()).toEqual([]);
  });

  it('释放途中回答提问：等释放落定，再带着回答恢复会话', async () => {
    const f = await questionWaits();
    const settle = await releasing(f);

    const answers = { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] };
    const answering = f.server.api.post(f.path, answers);
    await sleep(150);
    expect(f.dispatcher.commandsNamed('session.answer')).toEqual([]);
    await settle();

    expect((await answering).status).toBe(200);
    expect(f.dispatcher.commandsNamed('session.answer')).toEqual([]);
    await f.dispatcher.waitForCommand('session.start', 1);
    await f.ready();
    await restartedWith(f, {}, detachedAnswerText(f.input, answers));
  });

  it('释放途中发消息：等释放落定；会话已不在运行，照发消息接口对不活着的会话的返回', async () => {
    const f = await turnOver();
    const sendsBefore = f.dispatcher.commandsNamed('session.send').length;
    const settle = await releasing(f);

    const sending = f.server.api.post(`/api/sessions/${f.sessionId}/messages`, { text: '还在吗' });
    await sleep(150);
    await settle();

    const sent = await sending;
    expect(sent.status).toBe(409);
    expect(sent.body.error.code).toBe('session_not_running');
    expect(f.dispatcher.commandsNamed('session.send')).toHaveLength(sendsBefore);
    expect(await f.view()).toMatchObject({ paused: true });
  });
});

describe('手动释放（二期的按钮调同一个方法）', () => {
  it('空闲的会话：不看时限，释放成功，说明是你释放的', async () => {
    const f = await turnOver();
    await issueService(f.server).release(f.sessionId, 'manual');
    await f.released();

    expect(f.stops()).toBe(1);
    expect(await f.view()).toMatchObject({ status: 'interrupted', paused: true });
    const last = (await f.items()).at(-1);
    expect(last).toMatchObject({ kind: 'session_interrupted', reason: 'paused', pausedBy: 'manual' });
    expect(last).not.toHaveProperty('idleMinutes');
    expect(await f.interruptions()).toEqual([{ paused: true, pausedBy: 'manual' }]);
  });

  it('正在工作的会话：409 session_not_idle，什么都不发；你停止它，是已结束，不是暂停连接', async () => {
    const f = await turnOver();
    await f.emit(assistantText('还在改'));
    await expect(issueService(f.server).release(f.sessionId, 'manual')).rejects.toMatchObject({
      status: 409,
      code: 'session_not_idle',
    });
    expect(f.stops()).toBe(0);
    await f.emit(completed);
    await issueService(f.server).stopSession(f.sessionId);
    expect(await f.view()).toMatchObject({ status: 'ended', paused: false });
    expect((await f.items()).at(-1)).toMatchObject({ kind: 'session_ended' });
    expect(await f.interruptions()).toEqual([]);
  });

  // 审阅组 6 B3：在等你回答提问、审阅 plan 的会话不算在工作，手动释放不拦。
  it('等提问：释放成功，提问仍在等（detached）', async () => {
    const f = await questionWaits();
    await issueService(f.server).release(f.sessionId, 'manual');
    await f.released();

    expect(f.stops()).toBe(1);
    expect(await requestItem(f.server, f.sessionId, REQUEST_ID)).toMatchObject({ state: 'pending', detached: true });
    expect((await f.items()).at(-1)).toMatchObject({ kind: 'session_interrupted', pausedBy: 'manual' });
  });

  it('等 plan 审阅：释放成功，plan 仍在等你审阅；之后执行 plan 不用再停，直接另起执行会话', async () => {
    const f = await planWaits();
    await issueService(f.server).release(f.sessionId, 'manual');
    await f.released();

    expect(f.stops()).toBe(1);
    expect(await planVersion(f.server, f.issue.id)).toMatchObject({ state: 'pending' });
    expect(await f.view()).toMatchObject({ waitingForUser: 'plan', paused: true });

    const executed = await startedBy(f.server, f.server.api.post(`${f.path}/execute`), f.dispatcher);
    expect(executed.status).toBe(200);
    const start = await f.dispatcher.waitForCommand('session.start', 1);
    expect(start.payload.sessionId).toBe(executed.body.version.executionSessionId);
    expect(f.stops()).toBe(1);
  });
});

describe('Codex 会话', () => {
  async function codex() {
    const server = await serve();
    // The device reads the messages as the Agent the session was opened for: it is started as Codex.
    const running = await startSession(server, { planMode: true, agent: 'codex', model: 'gpt-6.1-sol', effort: 'low' });
    const f = watch(server, running);
    const say = (method: string, params: Record<string, unknown>) =>
      f.emit({ method, params: { threadId: CLAUDE_SESSION_ID, ...params } });
    return Object.assign(f, { say });
  }

  it('等 plan 审阅过了时限：释放，plan 仍在等你审阅', async () => {
    const f = await codex();
    await f.say('turn/started', { turn: { id: 't1' } });
    await f.say('item/completed', { turnId: 't1', item: { id: 'p1', type: 'plan', text: '# Plan\n\nDo work.\n' } });
    await f.say('turn/completed', { turn: { id: 't1', status: 'completed' } });
    expect(await planVersion(f.server, f.issue.id)).toMatchObject({ state: 'pending' });
    const before = await f.attention();

    await f.after(LIMIT);

    await expectReleased(f, before);
    expect(await planVersion(f.server, f.issue.id)).toMatchObject({ state: 'pending' });
  });

  it('回合结束后空闲被释放，之后发消息：带着消息恢复 Codex 的会话', async () => {
    const f = await codex();
    await f.say('turn/started', { turn: { id: 't1' } });
    await f.say('turn/completed', { turn: { id: 't1', status: 'completed' } });
    const before = await f.attention();
    await f.after(LIMIT);
    await expectReleased(f, before);

    const resumed = await startedBy(
      f.server,
      f.server.api.post(`/api/sessions/${f.sessionId}/resume`, { text: '继续' }),
      f.dispatcher,
    );

    expect(resumed.body.startError).toBeNull();
    await f.dispatcher.waitForCommand('session.start', 1);
    expect(startPayloadOf(f.dispatcher)).toMatchObject({
      sessionId: f.sessionId,
      agent: 'codex',
      resume: { agent: 'codex', agentSessionId: CLAUDE_SESSION_ID },
      prompt: '继续',
    });
  });
});
