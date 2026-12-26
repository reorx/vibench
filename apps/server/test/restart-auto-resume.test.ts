import { BUILT_IN_CLAUDE_RUNTIME } from '../src/domain/claude-runtime.ts';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { sessions } from '../src/db/schema.ts';
import { withFacts } from '../src/domain/issue-sessions/facts.ts';
import { byEngine } from './support/differences.ts';
import { commandsOf, givenTexts, issueService, startedBy, startedThere } from './support/engine.ts';
import { stopsSessions, turnEnds } from './support/queue.ts';
import { composeReply } from '@vibench/prompts';
import type { Hello } from '@vibench/protocol';
import type { FakeDispatcher, Release } from './support/fake-dispatcher.ts';
import { loadFixture } from './support/fixtures.ts';
import {
  type IssueInput,
  type TestServer,
  createIssue,
  getIssue,
  getItems,
  agentEnvOf,
  sessionNoteOf,
  startSession,
  startTestServer,
  waitFor,
} from './support/harness.ts';
import { Limits } from './support/issue-bench.ts';
import { REQUEST_ID } from './support/questions.ts';
import {
  CLAUDE_SESSION_ID,
  askQuestion,
  assistantText,
  detachedAnswerText,
  killDispatcher,
  planWaiting,
  reportStarted,
  requestItem,
  restartDispatcher,
  toolUse,
} from './support/restart.ts';
import { holdFirstPreflight } from './support/preflight.ts';
import { runEngine } from './support/engine.ts';
import { sleep } from './support/wait.ts';

// Dispatcher 重启之后的自动恢复和暂停连接（kb/plans/2026-09-30-restart-resilience.md）。

const MINUTE_MS = 60_000;

function sessionRow(server: TestServer, sessionId: string) {
  return withFacts(server.runtime.db, server.runtime.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!);
}

/** What the old way's start carries about the events (firstSeq, the first words): the device engine has neither in it. */
const transport = (firstSeq: number, prompt: string) =>
  byEngine('events-on-device', { legacy: { firstSeq, prompt }, device: {} });

/** A start command's payload as the old way carries it: the device engine leaves out its first seq and words. */
function startShape(payload: Record<string, any>): Record<string, any> {
  const { firstSeq: _seq, prompt: _words, ...rest } = payload;
  return byEngine('events-on-device', { legacy: payload, device: rest });
}

/**
 * What claude is given after a start the recovery sent: the old way's start carries the words; on the device engine
 * the process says started and the device then sends them as a message.
 */
async function wordsAfterStart(dispatcher: FakeDispatcher, sessionId: string, start: { payload: Record<string, any> }): Promise<string> {
  const before = givenTexts(dispatcher, sessionId).length;
  await reportStarted(dispatcher, sessionId);
  return waitFor(() => {
    const texts = givenTexts(dispatcher, sessionId);
    return texts.length > before ? texts.at(-1) : undefined;
  }, 'the words given after the start');
}

// ---- 自动恢复 ----

describe('Dispatcher 重启后自动恢复', () => {
  /** A session in which claude is in the middle of a turn: seq 1 and 2. */
  async function working(input: IssueInput = {}, timers?: Limits) {
    const server = await startTestServer({}, undefined, timers ? { issueSessions: { timers } } : {});
    const running = await startSession(server, input);
    running.dispatcher.emitMessage(running.sessionId, toolUse('toolu_bash', 'Bash', { command: 'pnpm test' }));
    await running.dispatcher.waitForAck(running.sessionId, 2);
    return { server, ...running };
  }

  it('被杀时 claude 正在工作：恢复时带一条"继续"，时间线上标明是 Server 发的；session.started 标为恢复，之后的事件接着保存', async () => {
    const { server, dispatcher, issue, sessionId } = await working();

    const reconnected = await killDispatcher(server, dispatcher, sessionId, 3);

    const start = await reconnected.waitForCommand('session.start');
    expect(startShape(start.payload)).toEqual({
      sessionId,
      agent: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
      permissions: 'full',
      cwd: '/Users/me/Code/demo',
      systemAppend: await sessionNoteOf(server, sessionId),
      env: agentEnvOf(server, sessionId),
      claudeRuntime: BUILT_IN_CLAUDE_RUNTIME,
      planMode: false,
      resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID },
      ...transport(4, 'Continue.'),
    });
    expect(composeReply({ kind: 'continue' })).toBe('Continue.');
    const before = await getIssue(server, issue.id);
    expect(before.run).toMatchObject({ status: 'running', errorText: null });
    expect(before.run.session).toMatchObject({ status: 'starting', busy: true });
    expect(await wordsAfterStart(reconnected, sessionId, start)).toBe('Continue.');
    await waitFor(async () => (await getItems(server, sessionId)).at(-1)?.delivery === 'delivered' || (await getItems(server, sessionId)).at(-2)?.delivery === 'delivered', 'delivered');
    const items = (await getItems(server, sessionId)).filter((item) => item.kind === 'session_interrupted' || item.kind === 'user_message');
    expect(items.slice(-2).map((item) => item.kind)).toEqual(['session_interrupted', 'user_message']);
    expect(items.at(-1)).toMatchObject({ text: 'Continue.', origin: 'auto_resume', delivery: 'delivered' });
    expect((await getIssue(server, issue.id)).run).toMatchObject({ status: 'running', errorText: null });

    const said = reconnected.emitMessage(sessionId, assistantText('接着跑测试。'));
    await reconnected.waitForAck(sessionId, said.seq);

    const after = await getItems(server, sessionId);
    expect(after.slice(-4).map((item) => item.kind)).toEqual([
      'session_interrupted',
      'user_message',
      'session_started',
      'assistant_text',
    ]);
    expect(after.at(-2)).toMatchObject({ resumed: true });
    expect((await server.api.get(`/api/sessions/${sessionId}`)).body.session).toMatchObject({
      status: 'running',
      lastSeq: said.seq,
    });
  });

  it('被杀时回合已结束但后台任务还在跑：算正在工作，恢复时带"继续"', async () => {
    const { server, dispatcher, sessionId } = await working();
    dispatcher.emit('event.session.message.background-tasks', { sessionId });
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 4);
    expect((await server.api.get(`/api/sessions/${sessionId}`)).body.session.busy).toBe(true);

    const reconnected = await killDispatcher(server, dispatcher, sessionId, 5);

    const start = await reconnected.waitForCommand('session.start');
    expect(await wordsAfterStart(reconnected, sessionId, start)).toBe('Continue.');
  });

  it('hello 里没有这个会话（它的事件都确认过，或者磁盘上的记录没了）：标为已中断后立即恢复', async () => {
    const { server, dispatcher, sessionId } = await working();

    const reconnected = await restartDispatcher(server, dispatcher);

    const start = await reconnected.waitForCommand('session.start');
    expect(start.payload).toMatchObject({
      sessionId,
      resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID },
      ...byEngine('events-on-device', { legacy: { firstSeq: 3 }, device: {} }),
    });
    expect(await wordsAfterStart(reconnected, sessionId, start)).toBe('Continue.');
  });


  describe('Dispatcher 正常退出（shutdown）', () => {
    it('shutdown 到达时 Dispatcher 正要退出：不在这条连接上恢复；它重新连上之后才恢复', async () => {
      const { server, dispatcher, sessionId } = await working();

      dispatcher.emit('event.session.ended.shutdown', { sessionId });
      await dispatcher.waitForAck(sessionId, 3);
      await sleep(50);
      // Only the start of the issue, nothing since.
      expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
      expect((await server.api.get(`/api/sessions/${sessionId}`)).body.session.status).toBe('interrupted');

      const reconnected = await restartDispatcher(server, dispatcher);

      const start = await reconnected.waitForCommand('session.start');
      expect(start.payload).toMatchObject({ sessionId, ...byEngine('events-on-device', { legacy: { firstSeq: 4 }, device: {} }) });
      expect(await wordsAfterStart(reconnected, sessionId, start)).toBe('Continue.');
    });

    it('在等提问时正常退出：作废先到（detached），重新连上之后不恢复，暂停连接', async () => {
      const { server, dispatcher, sessionId } = await askQuestion();
      dispatcher.emit('event.session.request_cancelled', {
        sessionId,
        payload: { requestId: REQUEST_ID, reason: 'shutdown' },
      } as never);
      dispatcher.emit('event.session.ended.shutdown', { sessionId });
      await dispatcher.waitForAck(sessionId, 5);

      const reconnected = await restartDispatcher(server, dispatcher);
      await sleep(50);

      expect(reconnected.commandsNamed('session.start')).toEqual([]);
      expect(await requestItem(server, sessionId, REQUEST_ID)).toMatchObject({ state: 'pending', detached: true });
      expect((await server.api.get(`/api/sessions/${sessionId}`)).body.session).toMatchObject({ status: 'interrupted', paused: true });
    });

  });

  describe('不恢复的情况', () => {
    it('正常结束、用户停止、出错结束的会话', async () => {
      for (const how of ['stop', 'event.session.ended.failed']) {
        const { server, dispatcher, sessionId } = await working();
        if (how === 'stop') {
          // The user's stop: the process is told to and ends. (A process that ends "stopped" on its own is not that.)
          stopsSessions(dispatcher);
          await turnEnds(dispatcher, sessionId);
          await issueService(server).stopSession(sessionId);
        } else {
          dispatcher.emit(how, { sessionId });
          await dispatcher.waitForAck(sessionId, 3);
        }

        const reconnected = await restartDispatcher(server, dispatcher);
        await sleep(50);

        expect(reconnected.commandsNamed('session.start')).toEqual([]);
      }
    });

    it('Issue 已经不是运行中（出错）', async () => {
      const { server, dispatcher, issue, sessionId } = await working();
      dispatcher.emit('event.session.message.result-error', { sessionId });
      await dispatcher.waitForAck(sessionId, 3);
      expect((await getIssue(server, issue.id)).run.status).toBe('error');

      const reconnected = await killDispatcher(server, dispatcher, sessionId, 4);
      await sleep(50);

      expect(reconnected.commandsNamed('session.start')).toEqual([]);
      expect(sessionRow(server, sessionId)).toMatchObject({ status: 'interrupted', autoResume: null });
    });

    it('claude 从未报告过会话 ID', async () => {
      const limits = new Limits();
      const server = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
      const dispatcher = await server.connectDispatcher();
      const project = (await server.api.post('/api/projects', { path: '/Users/me/Code/demo' })).body.project;
      const creating = createIssue(server, project.id, { start: true });
      await dispatcher.waitForCommand('session.start');
      limits.expire();
      const issue = await creating;

      const reconnected = await restartDispatcher(server, dispatcher);
      await sleep(50);

      // Nothing to resume. The device starts it over, fresh, where the old way left it interrupted for its user.
      const starts = reconnected.commandsNamed('session.start');
      expect(starts.map((start) => start.payload.resume)).toEqual(
        byEngine('start-resent-after-restart', { legacy: [], device: [undefined] }),
      );
      expect(sessionRow(server, issue.run.session.id)).toMatchObject(
        byEngine('start-resent-after-restart', {
          legacy: { status: 'interrupted', autoResume: null },
          device: { status: 'starting' },
        }),
      );
    });

    it('已经被执行会话取代的规划会话', async () => {
      const limits = new Limits();
      const { server, dispatcher, sessionId, path } = await planWaiting({ timers: limits });
      // Interrupted while its dispatcher was going down, so not resumed yet; then the user executes the plan.
      dispatcher.emit('event.session.ended.shutdown', { sessionId });
      await dispatcher.waitForAck(sessionId, 4);
      // The Dispatcher is going down: the device does not start it before the restart (决定 26(C)).
      const executing = server.api.post(`${path}/execute`);
      await waitFor(() => limits.waiting > 0, 'the wait for the start');
      limits.expire();
      const executed = await executing;
      const newSessionId: string = executed.body.version.executionSessionId;
      await startedThere(dispatcher, newSessionId);

      const reconnected = await restartDispatcher(server, dispatcher);

      const start = await reconnected.waitForCommand('session.start');
      await sleep(50);
      expect(reconnected.commandsNamed('session.start').map((command) => command.payload.sessionId)).toEqual([
        newSessionId,
      ]);
      expect(start.payload).toMatchObject({ planMode: false });
      const words = await wordsAfterStart(reconnected, newSessionId, start);
      // The old way resumes it with the server's words; the device starts it over with its first words.
      expect(words).toBe(byEngine('start-resent-after-restart', { legacy: 'Continue.', device: words }));
      expect(start.payload.resume).toBeUndefined();
      expect(words).toMatch(/^Implement the following plan/);
      expect(sessionRow(server, sessionId).autoResume).toBeNull();
    });

    it('过了 5 分钟再中断：照常自动恢复；5 分钟内又中断一次：不再自动恢复，留着"已中断"给用户', async () => {
      const { server, dispatcher, sessionId } = await working();
      const second = await killDispatcher(server, dispatcher, sessionId, 3);
      await second.waitForCommand('session.start');
      await reportStarted(second, sessionId);
      server.clock.advance(5 * MINUTE_MS + 1000);

      const third = await killDispatcher(server, second, sessionId, 5);
      expect((await third.waitForCommand('session.start')).payload).toMatchObject({ sessionId });
      await reportStarted(third, sessionId);
      server.clock.advance(4 * MINUTE_MS);

      const fourth = await killDispatcher(server, third, sessionId, 7);
      await sleep(50);

      expect(fourth.commandsNamed('session.start')).toEqual([]);
      expect(sessionRow(server, sessionId)).toMatchObject({ status: 'interrupted', autoResume: null });
      expect((await server.api.get(`/api/sessions/${sessionId}`)).body.session.canResume).toBe(true);
    });

    it('用户已经自己点了恢复：不再自动恢复', async () => {
      const limits = new Limits();
      const { server, dispatcher, sessionId } = await working({}, limits);
      dispatcher.emit('event.session.ended.shutdown', { sessionId });
      await dispatcher.waitForAck(sessionId, 3);
      expect(sessionRow(server, sessionId).autoResume).toBe('continue');

      // The Dispatcher is going down: the device holds the start for the one that comes after (决定 26(C)).
      const resuming = server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' });
      await waitFor(() => limits.waiting > 0, 'the wait for the start');
      // On the device before it goes: words still on their way come after the new one's own "Continue.".
      await waitFor(() => commandsOf(server, sessionId).every((c) => c.state === 'done'), 'the words on the device');
      limits.expire();
      const resumed = await resuming;
      const restarted = await restartDispatcher(server, dispatcher);

      expect(resumed.body.startError).toBeNull();
      const start = await restarted.waitForCommand('session.start', byEngine('start-resent-after-restart', { legacy: 1, device: 0 }));
      expect(sessionRow(server, sessionId).autoResume).toBe(byEngine('start-resent-after-restart', { legacy: null, device: 'continue' }));
      expect(await wordsAfterStart(restarted, sessionId, start)).toBe('接着做');
      await sleep(50);
      // The user's words, not the server's "Continue." as well: the one start, one set of words.
      expect(givenTexts(restarted, sessionId).filter((text) => text === 'Continue.')).toEqual([]);
    });

    it('关掉了自动恢复（VIBENCH_AUTO_RESUME=false）', async () => {
      const server = await startTestServer({ autoResume: false });
      const { dispatcher, sessionId } = await startSession(server);

      const reconnected = await killDispatcher(server, dispatcher, sessionId, 2);
      await sleep(50);

      expect(reconnected.commandsNamed('session.start')).toEqual([]);
      expect((await server.api.get(`/api/sessions/${sessionId}`)).body.session).toMatchObject({
        status: 'interrupted',
        canResume: true,
      });
    });
  });

  it('恢复的 session.start 失败：Issue 出错，不再试', async () => {
    const { server, dispatcher, issue, sessionId } = await working();

    const reconnected = await killDispatcher(server, dispatcher, sessionId, 3, (next) =>
      next.replyWith('session.start', 'result.session.start.error'),
    );

    await waitFor(async () => (await getIssue(server, issue.id)).run.status === 'error', 'issue in error');
    const current = await getIssue(server, issue.id);
    expect(current.run.errorText).toBe('exec: "claude": executable file not found in $PATH');
    expect(current.run.session).toMatchObject({ status: 'failed', canResume: true });
    await sleep(50);
    expect(reconnected.commandsNamed('session.start')).toHaveLength(1);
  });

  it('同一台设备上两个会话同时中断：一个恢复完（session.start 有了答复）才发下一个', async () => {
    const server = await startTestServer();
    const first = await startSession(server);
    // Planning: it starts beside the first, which holds the main branch.
    const issue = await startedBy(server, createIssue(server, first.project.id, { title: '第二个', start: true, planMode: true }), first.dispatcher);
    const secondId: string = issue.run.session.id;
    await startedThere(first.dispatcher, secondId);

    let release!: Release;
    const reconnected = await restartDispatcher(server, first.dispatcher, (next) => {
      release = next.hold('session.start');
    });

    const one = await reconnected.waitForCommand('session.start');
    await sleep(50);
    expect(reconnected.commandsNamed('session.start')).toHaveLength(1);

    // On the device the next is claimed once the start before has its outcome: the process said started.
    release();
    await reportStarted(reconnected, one.payload.sessionId);
    const two = await reconnected.waitForCommand('session.start', 1);

    expect([one.payload.sessionId, two.payload.sessionId].sort()).toEqual([first.sessionId, secondId].sort());
  });


  it('两台设备各排各的队：一台的恢复还没有答复，另一台照常恢复', async () => {
    const server = await startTestServer();
    const mac = await startSession(server);
    const otherHello = {
      dispatcher: { id: 'dsp_other', name: 'Other', version: '0.1.0', os: 'darwin', arch: 'arm64' },
    };
    const other = await server.connectDispatcher({ hello: otherHello });
    const project = (await server.api.post('/api/projects', { path: '/Users/me/Code/other', deviceId: 'dsp_other' }))
      .body.project;
    const issue = await startedBy(server, createIssue(server, project.id, { start: true }), other);
    const otherId: string = issue.run.session.id;
    await startedThere(other, otherId);

    const macBack = await restartDispatcher(server, mac.dispatcher, (next) => next.hold('session.start'));
    expect((await macBack.waitForCommand('session.start')).payload.sessionId).toBe(mac.sessionId);
    other.terminate();
    const otherBack = await server.connectDispatcher({ hello: otherHello, restarted: true });

    const start = await otherBack.waitForCommand('session.start');
    expect(start.payload).toMatchObject({ sessionId: otherId });
    expect(await wordsAfterStart(otherBack, otherId, start)).toBe('Continue.');
    // Not after the one on the other device timed out: that one is still waiting for its answer.
    expect(sessionRow(server, mac.sessionId).status).toBe('starting');
  });


  describe('恢复的预检途中收到 claude.guard', () => {
    /** What the dispatcher sends again right after welcome: the snapshot its hello carried. */
    const helloGuard = loadFixture<Hello>('hello').claudeGuard;

    /** The resume's look into Claude gets its answer only after the dispatcher has sent this guard. */
    const guardDuringPreflight = (guard: Hello['claudeGuard']) => (next: FakeDispatcher) => {
      next.on('agent.inspect', (command) => {
        if (command.payload.agent === 'claude') next.send({ kind: 'claude.guard', guard });
        return {
          kind: 'result',
          name: command.name,
          ok: true,
          payload: {
            agent: command.payload.agent,
            installed: true,
            authenticated: true,
            models: [
              {
                id: 'claude-opus-5-5',
                displayName: 'Test model',
                isDefault: true,
                efforts: ['high'],
                defaultEffort: 'high',
              },
            ],
          },
        };
      });
    };

    /** The dispatcher shut down and came back: the session is resumed right at hello, as in a real restart. */
    async function restartAfterShutdown(
      server: TestServer,
      dispatcher: FakeDispatcher,
      sessionId: string,
      guard: Hello['claudeGuard'],
    ) {
      const ended = dispatcher.emit('event.session.ended.shutdown', { sessionId });
      await dispatcher.waitForAck(sessionId, ended.seq);
      return restartDispatcher(server, dispatcher, guardDuringPreflight(guard));
    }

    it('空闲的会话：暂停连接，不做预检也不启动', async () => {
      const { server, dispatcher, sessionId } = await working();
      dispatcher.emit('event.session.message.result', { sessionId });
      await dispatcher.waitForAck(sessionId, 3);

      const reconnected = await restartAfterShutdown(server, dispatcher, sessionId, helloGuard);
      await sleep(50);

      expect(reconnected.commandsNamed('session.start')).toEqual([]);
      expect((await getItems(server, sessionId)).at(-1)).toMatchObject({ kind: 'session_interrupted', reason: 'paused' });
    });

    it('正在工作的会话：同样照常恢复，带一条"继续"', async () => {
      const { server, dispatcher, sessionId } = await working();

      const reconnected = await restartAfterShutdown(server, dispatcher, sessionId, helloGuard);

      const start = await reconnected.waitForCommand('session.start');
      expect(start.payload).toMatchObject({
        sessionId,
        resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID },
        ...byEngine('events-on-device', { legacy: { firstSeq: 4 }, device: {} }),
      });
      // The device has no preflight of the server's to meet the guard in (it looks at the guard itself).
      expect(await wordsAfterStart(reconnected, sessionId, start)).toBe('Continue.');
      await waitFor(async () => (await getItems(server, sessionId)).some((item) => item.delivery === 'delivered' && item.text === 'Continue.'), 'delivered');
      expect((await getItems(server, sessionId)).findLast((item) => item.kind === 'user_message')).toMatchObject({ text: 'Continue.', origin: 'auto_resume' });
    });

  });
});

describe('Dispatcher 重启时 Agent 不在工作：暂停连接，等用户的下一次操作', () => {
  async function activities(server: TestServer, issueId: string): Promise<any[]> {
    return (await server.api.get(`/api/issues/${issueId}/activities`)).body.activities;
  }

  async function sessionOf(server: TestServer, sessionId: string): Promise<any> {
    return (await server.api.get(`/api/sessions/${sessionId}`)).body.session;
  }

  /** What a pause leaves: the session paused, a paused interruption on the timeline and in the activity, no resume. */
  async function expectPaused(server: TestServer, reconnected: FakeDispatcher, issueId: string, sessionId: string) {
    await sleep(50);
    expect(reconnected.commandsNamed('session.start')).toEqual([]);
    expect(await sessionOf(server, sessionId)).toMatchObject({ status: 'interrupted', paused: true, canResume: true, busy: false });
    expect(sessionRow(server, sessionId).autoResume).toBe('idle');
    const items = await getItems(server, sessionId);
    expect(items.at(-1)).toMatchObject({ kind: 'session_interrupted', reason: 'paused' });
    expect(items.filter((item) => item.kind === 'session_started' && item.resumed)).toEqual([]);
    const history = await activities(server, issueId);
    expect(history.filter((activity) => activity.kind === 'session_interrupted').map((activity) => activity.data)).toEqual([{ paused: true }]);
    expect(history.filter((activity) => activity.kind === 'session_started').map((activity) => activity.data.trigger)).toEqual(['start']);
  }

  it('被杀时 claude 在等提问（lost）：不恢复，暂停连接；提问仍在等，关注仍是提问，不要你恢复；又重启两次，时间线和动态一条不多；Claude 保护暂停又解除，Server 不去启动它；你回答提问：带着回答恢复会话', async () => {
    const { server, dispatcher, issue, sessionId, path, input } = await askQuestion();

    let current = await killDispatcher(server, dispatcher, sessionId, 4);

    await expectPaused(server, current, issue.id, sessionId);
    expect(await requestItem(server, sessionId, REQUEST_ID)).toMatchObject({ state: 'pending', detached: true });
    expect(await sessionOf(server, sessionId)).toMatchObject({ waitingForUser: 'question' });
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason: 'question' });

    const items = await getItems(server, sessionId);
    const history = await activities(server, issue.id);

    for (let restart = 0; restart < 2; restart++) {
      server.clock.advance(20 * MINUTE_MS);
      current = await restartDispatcher(server, current);
    }

    await sleep(50);
    expect(current.commandsNamed('session.start')).toEqual([]);
    expect(await getItems(server, sessionId)).toEqual(items);
    expect(await activities(server, issue.id)).toEqual(history);
    expect(await sessionOf(server, sessionId)).toMatchObject({ status: 'interrupted', paused: true });

    const guard = { state: 'halted', reason: 'pause', changedAt: new Date().toISOString() };
    current.send({ kind: 'claude.guard', guard } as never);
    await waitFor(async () => (await server.api.get('/api/devices')).body.devices[0].claudeGuard?.state === 'halted', 'halted');
    current.send({ kind: 'claude.guard', guard: { ...guard, state: 'clear', reason: '' } } as never);
    await waitFor(async () => (await server.api.get('/api/devices')).body.devices[0].claudeGuard?.state === 'clear', 'clear');

    await sleep(50);
    expect(current.commandsNamed('session.start')).toEqual([]);
    expect(await sessionOf(server, sessionId)).toMatchObject({ status: 'interrupted', paused: true });

    const answers = { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] };
    const response = await startedBy(server, server.api.post(path, answers), current);

    expect(response.status).toBe(200);
    const start = await current.waitForCommand('session.start');
    expect(givenTexts(current, sessionId).at(-1)).toBe(detachedAnswerText(input, answers));
    expect(start.payload.planMode).toBe(true);
    expect(await sessionOf(server, sessionId)).toMatchObject({ paused: false });
  });

  it('在等 plan 的审阅时 Dispatcher 正常退出（shutdown）：重新连上之后也不恢复，暂停连接', async () => {
    const { server, dispatcher, issue, sessionId } = await planWaiting();
    dispatcher.emit('event.session.ended.shutdown', { sessionId });
    await dispatcher.waitForAck(sessionId, 4);

    const reconnected = await restartDispatcher(server, dispatcher);

    await expectPaused(server, reconnected, issue.id, sessionId);
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason: 'plan' });
  });

  it('空闲（回合已结束），hello 里没有这个会话：同样暂停连接，不置位关注', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 2);
    const before = (await getIssue(server, issue.id)).run.attention;

    const reconnected = await restartDispatcher(server, dispatcher);

    await expectPaused(server, reconnected, issue.id, sessionId);
    expect((await getIssue(server, issue.id)).run.attention).toEqual(before);
  });

  it('关掉了自动恢复（VIBENCH_AUTO_RESUME=false）也一样暂停连接，不记"自动恢复已关闭"', async () => {
    const { server, dispatcher, issue, sessionId } = await askQuestion({ autoResume: false });

    const reconnected = await killDispatcher(server, dispatcher, sessionId, 4);

    await expectPaused(server, reconnected, issue.id, sessionId);
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason: 'question' });
  });

  it('空闲时被杀（lost），暂停连接；你带着消息恢复：消息原样作为第一条发出，会话不再是暂停连接', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 2);
    const reconnected = await killDispatcher(server, dispatcher, sessionId, 3);
    await expectPaused(server, reconnected, issue.id, sessionId);

    const resumed = await startedBy(server, server.api.post(`/api/sessions/${sessionId}/resume`, { text: '  接着做\n' }), reconnected);

    expect(resumed.body.startError).toBeNull();
    const start = await reconnected.waitForCommand('session.start');
    expect(start.payload).toMatchObject({
      sessionId,
      resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID },
    });
    expect(givenTexts(reconnected, sessionId).at(-1)).toBe('  接着做\n');
    // The old way's resume has no started until the case says it; the device's request is answered with it.
    await startedThere(reconnected, sessionId);
    expect(await sessionOf(server, sessionId)).toMatchObject({ status: 'running', paused: false });
    expect(sessionRow(server, sessionId).autoResume).toBeNull();
    const started = (await activities(server, issue.id)).filter((activity) => activity.kind === 'session_started');
    expect(started.at(-1)!.data).toMatchObject({ trigger: 'resume', text: '  接着做\n' });
  });

  it('执行暂停连接时留下的 plan：直接另起执行会话，规划会话不再暂停连接', async () => {
    const { server, dispatcher, issue, sessionId, path } = await planWaiting();
    const reconnected = await killDispatcher(server, dispatcher, sessionId, 4);
    await expectPaused(server, reconnected, issue.id, sessionId);

    const executed = await startedBy(server, server.api.post(`${path}/execute`), reconnected);

    expect(executed.status).toBe(200);
    const start = await reconnected.waitForCommand('session.start');
    expect(start.payload.sessionId).toBe(executed.body.version.executionSessionId);
    expect(reconnected.commandsNamed('session.stop')).toEqual([]);
    expect(await sessionOf(server, sessionId)).toMatchObject({ paused: false, canResume: true });
    expect(sessionRow(server, sessionId).autoResume).toBeNull();
  });
});
