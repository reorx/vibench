import { nextPosition } from '../src/domain/issues/timeline.ts';
// 第 6 期 6BC·B6: the user's commands to one of an Issue's sessions on the device engine and what they read
// (kb/plans/2026-12-07-runtime-layering/issue-on-sessions.md「交付和验」B6): every entry's checks, I17's table of
// time limits (one example a row), a compaction in both its phases, a session its device lost (dead). The time limits
// are the service's timers (Limits): a test lets them run out, it never waits them out.
import { and, eq } from 'drizzle-orm';
import usageLimitHit from './fixtures/usage-limit-hit.json';
import { describe, expect, it } from '@vibench/test-kit';
import { devices, issueRunActivities, issueQueue, issueRuns, issueWorktrees, sessions } from '../src/db/schema.ts';
import { setRunStatus } from '../src/domain/issue-sessions/runs.ts';
import { OFFLINE } from '../src/domain/issue-sessions/guards.ts';
import { withFacts } from '../src/domain/issue-sessions/facts.ts';
import { removalBlocker } from '../src/domain/issue-sessions/removal.ts';
import { settledEvents } from './support/device-issue.ts';
import { FakeMachine } from './support/fake-machine.ts';
import { waitFor } from './support/harness.ts';
import { type Bench, bench, commandsOf, factsNow, startedIssue, startsOnDevice, turnOver } from './support/issue-bench.ts';
import { emitPlan, planVersionPath } from './support/plans.ts';
import { stopsSessions } from './support/queue.ts';
import { insertWorktree } from './support/worktrees.ts';

const ANSWER = { answers: [{ question: 0, labels: ['Cookie'] }] };
const REVIEW = { annotations: [], comment: '再想想登录' };
const CWD = '/Users/me/Code/demo';

const issueOf = (b: Bench, issueId: string) =>
  b.s.runtime.db.select().from(issueRuns).where(eq(issueRuns.issueId, issueId)).get()!;
const at = (b: Bench) => b.s.clock.now().toISOString();

/** The commands of a kind the session got from the server. */
const sent = (b: Bench, sessionId: string, kind: string) => commandsOf(b, sessionId).filter((c) => c.kind === kind);

/** The device's session asks a question (req_01) and waits for it. */
async function asks(b: Bench, sessionId: string): Promise<void> {
  b.dispatcher.emit('event.session.request.question', { sessionId });
  await waitFor(async () => (await request(b, sessionId, 'req_01'))?.state === 'pending', 'the question');
}

/** The device's session asks to use a tool (req_bash); the device allows it itself (requests 'ask'). */
async function asksPermission(b: Bench, sessionId: string): Promise<void> {
  const payload = { requestId: 'req_bash', toolUseId: 'toolu_bash', name: 'Bash', input: { command: 'ls' } };
  b.dispatcher.emit('event.session.request.question', { sessionId, payload } as never);
  await waitFor(async () => (await request(b, sessionId, 'req_bash'))?.state === 'answered', 'the permission allowed');
}

async function request(b: Bench, sessionId: string, requestId: string) {
  const response = await b.s.api.get(`/api/sessions/${sessionId}/requests/${requestId}`);
  return response.status === 200 ? response.body.item : undefined;
}

/** The turn the first message began ends: the session is idle. */
async function idle(b: Bench, sessionId: string): Promise<void> {
  b.dispatcher.emit('event.session.message.result', { sessionId });
  await waitFor(() => !factsNow(b, sessionId).turnActive, 'the turn to end');
}

/** The compaction the device runs ends, and the turn it was in. */
async function compacted(b: Bench, sessionId: string): Promise<void> {
  b.dispatcher.emitMessage(sessionId, {
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'manual', pre_tokens: 9000, post_tokens: 900 },
  });
  b.dispatcher.emit('event.session.message.result', { sessionId });
  await waitFor(
    () => factsNow(b, sessionId).compaction === null && !factsNow(b, sessionId).turnActive,
    'the compaction to end',
  );
}

/** The service is waiting for a time limit: the command was written and its answer is not there. */
async function waiting(b: Bench): Promise<void> {
  await waitFor(() => b.limits.waiting > 0, 'the wait for the answer');
}

/** The device comes back with a store that does not have the session any more (问题 3): it is dead. */
async function dead(b: Bench, sessionId: string): Promise<void> {
  await b.dispatcher.close();
  const fresh = await b.s.connectDispatcher({
    machine: new FakeMachine(b.dispatcher.machine!.id),
    prepare: (d) => d.replyWith('repo.status', 'result.repo.status'),
  });
  stopsSessions(fresh);
  b.dispatcher = fresh;
  await waitFor(() => factsNow(b, sessionId).readOnly === 'dead', 'the session dead');
  await settledEvents(b.s);
}

const refusal = (response: { status: number; body: { error?: { code: string; message: string } } }) => [
  response.status,
  response.body.error?.code,
];

describe('发消息', () => {
  it('设备收下、时间线上有了：201 带这条消息，Issue 记下这句话；设备拒收：照设备的错误码回答', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);

    const response = await b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });

    expect(response.status).toBe(201);
    expect(response.body.item).toMatchObject({ kind: 'user_message', text: '接着做' });
    const activity = b.s.runtime.db
      .select()
      .from(issueRunActivities)
      .where(and(eq(issueRunActivities.issueId, issueId), eq(issueRunActivities.kind, 'user_message')))
      .get();
    expect(activity?.data).toEqual({ excerpt: '接着做', length: 3 });
    b.dispatcher.replyWith('sessions.send', 'result.sessions.send.stop-requested');

    const refused = await b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });

    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body.error.code).toBe('stop_requested');
  });

  it('到时限还没上时间线：201，item 是 null，pending，带 inputId 和会话；会话的 pendingInputs 有它', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);
    const release = b.dispatcher.hold('sessions.send');

    const response = b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });
    await waiting(b);
    b.limits.expire();
    const answered = await response;

    expect(answered.status).toBe(201);
    expect(answered.body).toMatchObject({ item: null, pending: true, inputId: expect.any(String) });
    expect(answered.body.session.id).toBe(sessionId);
    expect(answered.body.session.pendingInputs).toEqual([
      expect.objectContaining({ inputId: answered.body.inputId, text: '接着做' }),
    ]);
    expect((await b.s.api.get(`/api/sessions/${sessionId}`)).body.session.pendingInputs).toHaveLength(1);
    // The issue's reads carry it too (审阅组 6 B2): its detail, its project's list, the Workbench.
    const issue = (await b.s.api.get(`/api/issues/${issueId}`)).body.issue;
    expect(issue.run.session.pendingInputs).toHaveLength(1);
    const listed = (await b.s.api.get(`/api/projects/${issue.projectId}/issues`)).body.issues;
    expect(listed.find((each: any) => each.id === issueId).run.session.pendingInputs).toHaveLength(1);
    const workbench = (await b.s.api.get('/api/workbench')).body;
    const entry = JSON.stringify(workbench).includes(answered.body.inputId);
    expect(entry).toBe(true);
    release();
  });

  // Review rl-p6-rev8 S3: item numbers repeat between sessions; an activity elsewhere pointing at the same number does
  // not keep this message's activity from finding its item.
  it('到时限之后送达：活动找到自己的条目，别的会话同号的条目不挡它', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);
    const at = new Date().toISOString();
    for (let n = 1; n <= 40; n++)
      b.s.runtime.db.insert(issueRunActivities).values({ position: nextPosition(b.s.runtime.db), id: `act_other_${n}`, issueId, kind: 'interrupt', sessionId: null, sessionItemId: n, data: {}, createdAt: at, updatedAt: at }).run();
    const release = b.dispatcher.hold('sessions.send');
    const response = b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '晚到的一句' });
    await waiting(b);
    b.limits.expire();
    expect((await response).body).toMatchObject({ item: null, pending: true });
    release();
    const mine = () =>
      b.s.runtime.db.select().from(issueRunActivities).where(and(eq(issueRunActivities.sessionId, sessionId), eq(issueRunActivities.kind, 'user_message'))).all()
        .find((a) => (a.data as { excerpt?: string }).excerpt === '晚到的一句');
    await waitFor(() => mine()?.sessionItemId ?? undefined, 'the activity bound to its item');
  });

});

describe('入口的检查', () => {
  it('会话的目录不在了、Claude 保护暂停中、设备不在线：发消息各照自己的错误码回答，不写命令', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);
    insertWorktree(b.s, issueId, b.dispatcher.machine!.id, { path: CWD, observation: { exists: false } });
    const before = commandsOf(b, sessionId).length;

    const missing = await b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });

    expect(refusal(missing)).toEqual([409, 'worktree_missing']);
    expect(commandsOf(b, sessionId)).toHaveLength(before);
    b.s.runtime.db.delete(issueWorktrees).run();

    b.s.runtime.db
      .update(devices)
      .set({ claudeGuard: { state: 'halted', reason: 'test', changedAt: at(b) } })
      .run();

    const halted = await b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });

    expect(refusal(halted)).toEqual([409, 'claude_halted']);
    expect(commandsOf(b, sessionId)).toHaveLength(before);
    b.s.runtime.db.update(devices).set({ claudeGuard: null }).run();

    await b.dispatcher.close();
    await waitFor(
      async () => (await b.s.api.get('/api/devices')).body.devices[0].online === false,
      'the device offline',
    );

    const offline = await b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });

    expect(offline.body.error.code).toBe(OFFLINE.code);
    expect(commandsOf(b, sessionId)).toHaveLength(before);
  });

  it.each(['answer', 'cancel'] as const)('%s 提交时消息可以入队', async (op) => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await asks(b, sessionId);
    const release = b.dispatcher.hold(op === 'answer' ? 'sessions.answer' : 'sessions.cancel_request');
    const answering = b.s.api.post(
      `/api/sessions/${sessionId}/requests/req_01/${op}`,
      op === 'answer' ? ANSWER : undefined,
    );
    await waiting(b);
    const response = b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });
    await waitFor(() => sent(b, sessionId, 'send').length === 2 || undefined, 'queued');
    release();
    expect((await answering).status).toBe(200);
    expect((await response).status).toBe(201);
  });
});

describe('回答提问', () => {
  it('设备的答复先到、副本后到：等副本说回答上了，不带着还在等的提问提前返回（审阅组 6 B4）', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await asks(b, sessionId);
    // The device takes the answer, but its result reaches the server before the rows the answer changed.
    const taken: Parameters<NonNullable<typeof b.dispatcher.machine>['command']>[0][] = [];
    b.dispatcher.on('sessions.answer', (command) => {
      taken.push(command);
      return { kind: 'result', name: command.name, ok: true, payload: {} };
    });
    const response = b.s.api.post(`/api/sessions/${sessionId}/requests/req_01/answer`, ANSWER);
    await waitFor(() => taken.length === 1 || undefined, 'the answer taken');
    await waitFor(() => sent(b, sessionId, 'answer')[0]?.state === 'done' || undefined, 'the result in');
    // Something else of the session's reaches the server meanwhile: the answer looks again, and must not end there.
    const said = b.dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text: '等你' }] } });
    await b.dispatcher.waitForAck(sessionId, said.seq);

    b.dispatcher.machine!.command(taken[0]!);
    const answered = await response;
    expect(answered.status).toBe(200);
    expect(answered.body.item).toMatchObject({ kind: 'request', state: 'answered' });
  });

  /** The process refuses the first native answer: its error, and the request keeps that refusal (answerDelivery failed). */
  async function refusedOnce(b: Bench, sessionId: string): Promise<void> {
    const refuse = (command: { name: string }) =>
      ({ kind: 'result', name: command.name, ok: false, error: { code: 'invalid_command', message: 'rejected' } }) as const;
    b.dispatcher.on('session.answer', refuse);
    // The process's error, as the old module returned it from session.answer.
    const refused = await b.s.api.post(`/api/sessions/${sessionId}/requests/req_01/answer`, ANSWER);
    expect([refused.status, refused.body.error]).toEqual([502, { code: 'invalid_command', message: 'rejected' }]);
    b.dispatcher.on('session.answer', (command) => ({ kind: 'result', name: command.name, ok: true, payload: {} }));
  }

  it('重答时副本先因进程没了改了这条请求（打上 detached）：不拿上一次的拒收当这次的，照消息送到（审阅组 7 B2）', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await asks(b, sessionId);
    await refusedOnce(b, sessionId);
    // The device's result for the second answer reaches the server before the device took it.
    const taken: Parameters<NonNullable<typeof b.dispatcher.machine>['command']>[0][] = [];
    b.dispatcher.on('sessions.answer', (command) => {
      taken.push(command);
      return { kind: 'result', name: command.name, ok: true, payload: {} };
    });
    const response = b.s.api.post(`/api/sessions/${sessionId}/requests/req_01/answer`, ANSWER);
    await waitFor(() => taken.length === 1 || undefined, 'the answer taken');
    await waitFor(() => sent(b, sessionId, 'answer')[1]?.state === 'done' || undefined, 'the result in');
    // Meanwhile its process goes: the request, still with the first answer's refusal, is detached.
    const gone = b.dispatcher.emit('event.session.ended.lost', { sessionId });
    await b.dispatcher.waitForAck(sessionId, gone.seq);
    await waitFor(async () => (await request(b, sessionId, 'req_01'))?.detached === true || undefined, 'detached');

    b.dispatcher.machine!.command(taken[0]!);
    const answered = await response;
    expect(answered.status).toBe(200);
  });

  it('到时限还没回答上：200 带还在等的提问，answerDelivery 是 pending；之后设备拒了，推送这条提问', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await asks(b, sessionId);
    const release = b.dispatcher.hold('sessions.answer');

    const response = b.s.api.post(`/api/sessions/${sessionId}/requests/req_01/answer`, ANSWER);
    await waiting(b);
    b.limits.expire();
    const answered = await response;

    expect(answered.status).toBe(200);
    expect(answered.body.item).toMatchObject({ kind: 'request', state: 'pending', answerDelivery: 'pending' });
    const pushed: unknown[] = [];
    const unsubscribe = b.s.runtime.bus.subscribe((event) => pushed.push(event));
    release({
      kind: 'result',
      name: 'sessions.answer',
      ok: false,
      error: { code: 'session_dead', message: 'gone' },
    } as never);
    await waitFor(
      () =>
        pushed.some(
          (event) =>
            (event as { type: string }).type === 'session.item.updated' &&
            (event as { item: { requestId?: string } }).item.requestId === 'req_01',
        ),
      'the request pushed',
    );
    unsubscribe();
  });

  it('进程在等：原生回答，200 带已回答的提问；Issue 在排队时回答主会话的提问：Issue 接着进行，队列里的这一项去掉（B-5）', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);
    await asks(b, sessionId);
    b.s.runtime.db.transaction((tx) => {
      setRunStatus(tx, issueId, { status: 'waiting', errorText: null }, at(b));
      tx.insert(issueQueue)
        .values({
          issueId,
          projectId: b.projectId,
          deviceId: b.dispatcher.machine!.id,
          cwd: CWD,
          kind: 'start',
          payload: {} as never,
          userId: 'u',
          createdAt: at(b),
        })
        .run();
    });

    const response = await b.s.api.post(`/api/sessions/${sessionId}/requests/req_01/answer`, ANSWER);

    expect(response.status).toBe(200);
    expect(response.body.item).toMatchObject({ kind: 'request', state: 'answered' });
    expect(sent(b, sessionId, 'answer')).toHaveLength(1);
    expect(issueOf(b, issueId).status).toBe('running');
    expect(b.s.runtime.db.select().from(issueQueue).where(eq(issueQueue.issueId, issueId)).all()).toEqual([]);
  });
});

describe('权限请求（C-2）', () => {
  it('设备已经自己允许了：409 request_not_pending；会话不在运行：入口就是 409 session_not_running；都不写命令', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await asksPermission(b, sessionId);

    const response = await b.s.api.post(`/api/sessions/${sessionId}/requests/req_bash/decide`, { allow: true });

    expect(refusal(response)).toEqual([409, 'request_not_pending']);
    expect(sent(b, sessionId, 'answer')).toEqual([]);

    await turnOver(b, sessionId);
    await b.s.runtime.issueSessions.stopSession(sessionId);

    const stopped = await b.s.api.post(`/api/sessions/${sessionId}/requests/req_bash/decide`, { allow: true });

    expect(refusal(stopped)).toEqual([409, 'session_not_running']);
    expect(sent(b, sessionId, 'answer')).toEqual([]);
  });

});

describe('发回 plan', () => {
  it('进程在等：版本记成发回修改，200；到时限也是 200', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b, { planMode: true } as never);
    emitPlan(b.dispatcher, sessionId);
    const path = await waitFor(async () => planVersionPath(b.s, issueId).catch(() => undefined), 'the plan');
    // The process's request or a message: the device picks (replyOf); either is held.
    const releases = [b.dispatcher.hold('sessions.answer'), b.dispatcher.hold('sessions.send')];

    const response = b.s.api.post(`${path}/revise`, REVIEW);
    await waiting(b);
    b.limits.expire();
    const answered = await response;

    expect(answered.status).toBe(200);
    expect(answered.body.version).toMatchObject({ decision: 'revise' });
    for (const release of releases) release();
  });
});

describe('Codex 的 detached 提问（审阅组 6 B5）', () => {
  const QUESTIONS = {
    isBlocking: true,
    questions: [
      { id: 'lang', header: '语言', question: '用什么语言？', isOther: true, options: [{ label: 'TypeScript', description: '' }] },
      { id: 'name', header: '名字', question: '叫什么？', isOther: true, options: [{ label: '甲', description: '' }] },
    ],
  };

  /** The answer brings the released session back: the device says it started, then the answer is answered. */
  async function resumedBy<T>(b: Bench, answering: Promise<T>): Promise<T> {
    const before = b.dispatcher.commandsNamed('session.start').length;
    await Promise.race([startsOnDevice(b, before), answering]);
    return answering;
  }

  async function detachedQuestion(b: Bench) {
    const { sessionId } = await startedIssue(b, { agent: 'codex', model: 'gpt-6.1-sol', effort: 'low' });
    for (const [method, params] of [
      ['turn/started', { turn: { id: 't' } }],
      ['turn/completed', { turn: { id: 't', status: 'completed' } }],
    ] as const) {
      const event = b.dispatcher.emitMessage(sessionId, { method, params });
      await b.dispatcher.waitForAck(sessionId, event.seq);
    }
    await waitFor(() => !factsNow(b, sessionId).turnActive, 'the turn to end');
    const asked = b.dispatcher.emit('event.session.request.codex-question', {
      sessionId,
      payload: { requestId: 'req_codex', name: 'item/tool/requestUserInput', input: QUESTIONS },
    } as never);
    await b.dispatcher.waitForAck(sessionId, asked.seq);
    expect((await b.s.api.post(`/api/sessions/${sessionId}/release`)).status).toBe(204);
    await waitFor(async () => (await request(b, sessionId, 'req_codex'))?.detached === true, 'the question detached');
    return sessionId;
  }

  it('只答一部分、没写整体想法：照 detached 的说法改发消息，不 400', async () => {
    const b = await bench();
    const sessionId = await detachedQuestion(b);
    const submission = { answers: [{ question: 'lang', labels: ['TypeScript'] }] };
    const answered = await resumedBy(b, b.s.api.post(`/api/sessions/${sessionId}/requests/req_codex/answer`, submission));
    expect(answered.status).toBe(200);
    const answer = sent(b, sessionId, 'answer').at(-1)!.payload as {
      native: unknown;
      message: { text: string; interrupt: boolean };
    };
    expect(answer.native).toBeNull();
    expect(answer.message.interrupt).toBe(false);
    expect(answer.message.text).toContain('TypeScript');
  });

  it('带整体想法：不打断，用 detached 的说法', async () => {
    const b = await bench();
    const sessionId = await detachedQuestion(b);
    const answered = await resumedBy(
      b,
      b.s.api.post(`/api/sessions/${sessionId}/requests/req_codex/answer`, { answers: [], comment: '整体想法' }),
    );
    expect(answered.status).toBe(200);
    const answer = sent(b, sessionId, 'answer').at(-1)!.payload as {
      native: unknown;
      message: { text: string; interrupt: boolean };
    };
    expect(answer).toMatchObject({ native: null, message: { interrupt: false } });
  });
});

describe('打断', () => {
  it('设备回答了：200 带当前的会话；到时限也是 200', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    const release = b.dispatcher.hold('sessions.interrupt');

    const response = b.s.api.post(`/api/sessions/${sessionId}/interrupt`, {});
    await waiting(b);
    b.limits.expire();
    const answered = await response;

    expect(answered.status).toBe(200);
    expect(answered.body.session.id).toBe(sessionId);
    expect(sent(b, sessionId, 'interrupt')).toHaveLength(1);
    release();
  });

  // 决定 28 D6, review rl-p6-rev8 S5: the process said it is not there while at work, and nothing waits to go: the
  // device ends the run and does not bring it back. The server reads it so (no automatic resume), as the old module
  // cleared the session's autoResume: the user resumes it, and may delete it meanwhile.
  it('进程说没有这条会话（在工作时）：会话停住、不读成会自己回来，可以删', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    b.dispatcher.on('session.interrupt', (c) => ({
      kind: 'result',
      name: c.name,
      ok: false,
      error: { code: 'session_not_found', message: 'no such session' },
    }));
    expect((await b.s.api.post(`/api/sessions/${sessionId}/interrupt`, {})).status).not.toBe(200);
    await waitFor(() => factsNow(b, sessionId).status === 'interrupted' || undefined, 'the session ended');
    expect(factsNow(b, sessionId)).toMatchObject({ status: 'interrupted', autoResume: null });
    const row = b.s.runtime.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!;
    expect(removalBlocker(withFacts(b.s.runtime.db, row))).toBeNull();
  });

  it('空闲时再打断：不拿之前失败的那次打断的错误回答（审阅组 6 B10）', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    b.dispatcher.on('sessions.interrupt', (c) => ({
      kind: 'result',
      name: c.name,
      ok: false,
      error: { code: 'internal_error', message: 'interrupt failed' },
    }));
    expect((await b.s.api.post(`/api/sessions/${sessionId}/interrupt`, {})).status).toBe(502);
    await idle(b, sessionId);

    const again = await b.s.api.post(`/api/sessions/${sessionId}/interrupt`, {});
    expect(again.status).toBe(200);
    expect(sent(b, sessionId, 'interrupt')).toHaveLength(1);
  });
});

describe('释放（C-4）', () => {
  it('Agent 在工作、Issue 有命令正在提交、设备看见 Agent 在工作而拒绝：都是 409 带中文原因', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);

    const working = await b.s.api.post(`/api/sessions/${sessionId}/release`, {});

    expect(working.status).toBe(409);
    expect(working.body.error).toEqual({ code: 'session_not_idle', message: '会话现在不能释放：Agent 正在工作' });

    await idle(b, sessionId);
    const release = b.dispatcher.hold('sessions.send');
    const sending = b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });
    await waiting(b);

    const submitting = await b.s.api.post(`/api/sessions/${sessionId}/release`, {});

    expect(submitting.body.error).toEqual({ code: 'session_not_idle', message: 'Issue 有命令正在提交，请稍后' });
    expect(sent(b, sessionId, 'release')).toEqual([]);
    b.limits.expire();
    await sending;
    release();
    await waitFor(() => sent(b, sessionId, 'send').at(-1)?.state === 'done' || undefined, 'the message at the device');
    await waitFor(() => factsNow(b, sessionId).turnActive || undefined, 'its turn');
    await idle(b, sessionId);

    b.dispatcher.on('sessions.release', ({ name }) => ({
      kind: 'result', name, ok: false,
      error: { code: 'session_not_idle', message: 'the session cannot be released now: the Agent is at work' },
    }));

    const refused = await b.s.api.post(`/api/sessions/${sessionId}/release`, {});

    expect(refused.status).toBe(409);
    expect(refused.body.error).toEqual({ code: 'session_not_idle', message: '会话现在不能释放：Agent 正在工作' });
  });
});

describe('压缩', () => {
  it('带 text 的、Agent 在工作时的压缩请求被拒；压缩开始了才回答；压缩中发消息被拒，不写命令；压完之后可以', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);

    const withText = await b.s.api.post(`/api/sessions/${sessionId}/compact`, { text: '压完接着做' });

    expect(withText.status).toBe(400);
    expect(sent(b, sessionId, 'compact')).toEqual([]);

    const working = await b.s.api.post(`/api/sessions/${sessionId}/compact`, {});

    expect(working.body.error).toEqual({ code: 'session_not_idle', message: '会话现在不能压缩上下文' });

    await idle(b, sessionId);

    const response = await b.s.api.post(`/api/sessions/${sessionId}/compact`, {});

    expect(response.status).toBe(200);
    expect(response.body.session.compaction).not.toBeNull();
    await waitFor(() => sent(b, sessionId, 'compact').at(-1)?.state === 'done', 'the compact command receipt');
    const before = commandsOf(b, sessionId).length;
    const deviceSends = b.dispatcher.commandsNamed('sessions.send').length;
    // Also exercise the service directly: HTTP rejects a replica already marked compacting.
    await expect(b.s.runtime.issueSessions.sendMessage(sessionId, '接着做')).rejects.toMatchObject({ code: 'session_compacting' });
    const send = await b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });
    expect(refusal(send)).toEqual([409, 'session_compacting']);
    expect(commandsOf(b, sessionId)).toHaveLength(before);
    expect(b.dispatcher.commandsNamed('sessions.send')).toHaveLength(deviceSends);

    await compacted(b, sessionId);
    const after = await b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });
    expect(after.status).toBe(201);
  });

  it('压缩命令设备还没回答：发消息 session_compacting，不写命令；到时限 200；设备拒绝重复压缩：保留 409；回执先到：继续等副本确认压缩已开始', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await idle(b, sessionId);
    const release = b.dispatcher.hold('sessions.compact');

    const compacting = b.s.api.post(`/api/sessions/${sessionId}/compact`, {});
    await waiting(b);
    const before = commandsOf(b, sessionId).length;
    const send = await b.s.api.post(`/api/sessions/${sessionId}/messages`, { text: '接着做' });

    expect(refusal(send)).toEqual([409, 'session_compacting']);
    expect(commandsOf(b, sessionId)).toHaveLength(before);
    b.limits.expire();
    expect((await compacting).status).toBe(200);
    release();
    await waitFor(() => factsNow(b, sessionId).compaction !== null || undefined, 'the compaction');
    await compacted(b, sessionId);

    b.dispatcher.on('sessions.compact', ({ name }) => ({
      kind: 'result', name, ok: false,
      error: { code: 'session_compacting', message: 'session is compacting its context' },
    }));

    const refused = await b.s.api.post(`/api/sessions/${sessionId}/compact`, {});

    expect(refusal(refused)).toEqual([409, 'session_compacting']);

    b.dispatcher.on('sessions.compact', ({ name }) => ({ kind: 'result', name, ok: true, payload: {} }));

    const response = b.s.api.post(`/api/sessions/${sessionId}/compact`, {});
    await waitFor(() => sent(b, sessionId, 'compact').at(-1)?.state === 'done', 'the compact command receipt');
    const said = b.dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text: '准备整理上下文' }] } });
    await b.dispatcher.waitForAck(sessionId, said.seq);

    const stillWaiting = b.limits.waiting;
    b.limits.expire();
    const answered = await response;
    expect(stillWaiting).toBe(1);
    expect(answered.status).toBe(200);
    expect(answered.body.session.compaction).toBeNull();
  });

});

describe('恢复、额度之后继续', () => {
  /** An idle session its user released: paused, it can be resumed. */
  async function released(b: Bench, sessionId: string): Promise<void> {
    await idle(b, sessionId);
    expect((await b.s.api.post(`/api/sessions/${sessionId}/release`, {})).status).toBe(204);
    expect(sent(b, sessionId, 'release')).toHaveLength(1);
    await waitFor(() => factsNow(b, sessionId).status !== 'running', 'the session released');
  }

  it('恢复：这句话带回会话，设备说启动了才回答；不带话 409', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await released(b, sessionId);
    expect(refusal(await b.s.api.post(`/api/sessions/${sessionId}/resume`, {}))).toEqual([409, 'session_not_resumable']);
    const starts = b.dispatcher.commandsNamed('session.start').length;

    const response = b.s.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' });
    await waitFor(() => b.dispatcher.commandsNamed('session.start').length > starts, 'the start');
    b.dispatcher.emit('event.session.started', { sessionId });
    const answered = await response;

    expect(answered.status).toBe(200);
    expect(answered.body.startError).toBeNull();
    expect(sent(b, sessionId, 'send').at(-1)!.payload).toMatchObject({ text: '接着做' });
  });

  it('额度之后继续：继续的话送出，记一条手动继续；之后不自动继续', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);
    // The turn hits the usage limit on the device (its wait is the device's: the issue's status alone plans nothing).
    const resetsAt = (b.s.clock.now().getTime() + 300_000) / 1000;
    for (const message of [
      { ...usageLimitHit['85'], rate_limit_info: { ...usageLimitHit['85'].rate_limit_info, resetsAt } },
      usageLimitHit['94'],
      usageLimitHit['95'],
    ]) {
      const event = b.dispatcher.emitMessage(sessionId, message);
      await b.dispatcher.waitForAck(sessionId, event.seq);
    }
    await waitFor(() => factsNow(b, sessionId).usageLimit?.phase === 'waiting' || undefined, 'the wait for the usage limit');

    const cancel = await b.s.api.post(`/api/sessions/${sessionId}/auto-continue/cancel`, {});
    const response = await b.s.api.post(`/api/sessions/${sessionId}/continue`, {});

    expect([cancel.status, cancel.body]).toEqual([200, expect.anything()]);
    expect(sent(b, sessionId, 'configure').at(-1)!.payload).toMatchObject({ quota: 'manual' });
    expect(response.status).toBe(200);
    expect(response.body.startError).toBeNull();
    expect(sent(b, sessionId, 'send').at(-1)!.payload).toMatchObject({ origin: 'usage_limit_manual' });
    const activity = b.s.runtime.db
      .select()
      .from(issueRunActivities)
      .where(and(eq(issueRunActivities.issueId, issueId), eq(issueRunActivities.kind, 'usage_limit_continued')))
      .get();
    expect(activity?.data).toEqual({ by: 'manual', resumed: false });
  });
});

describe('B0 的缺陷在新路上', () => {
  it('暂停的会话手动压缩：待验收的 Issue 不改回进行中（B-7）', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);
    await idle(b, sessionId);
    expect((await b.s.api.post(`/api/sessions/${sessionId}/release`, {})).status).toBe(204);
    await waitFor(() => factsNow(b, sessionId).status !== 'running', 'the session released');
    b.s.runtime.db.transaction((tx) => setRunStatus(tx, issueId, { status: 'pending_acceptance', errorText: null }, at(b)));
    const starts = b.dispatcher.commandsNamed('session.start').length;

    // A paused session's compaction answers once its start did (spec 时限表「压缩时先恢复的那一段」).
    const compacting = b.s.api.post(`/api/sessions/${sessionId}/compact`, {});
    await waitFor(() => b.dispatcher.commandsNamed('session.start').length > starts, 'the start to compact');
    b.dispatcher.emit('event.session.started', { sessionId });
    const response = await compacting;

    expect(response.status).toBe(200);
    expect(response.body.startError).toBeNull();
    await waitFor(() => factsNow(b, sessionId).status === 'running', 'the session back');
    await settledEvents(b.s);
    expect(issueOf(b, issueId).status).toBe('pending_acceptance');
  });

  it('回答在途时进程丢了：设备自己恢复，回答照样送到，不记 resume_needed（D-12）', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);
    await asks(b, sessionId);
    const release = b.dispatcher.hold('sessions.answer');
    const response = b.s.api.post(`/api/sessions/${sessionId}/requests/req_01/answer`, ANSWER);
    await waiting(b);
    const starts = b.dispatcher.commandsNamed('session.start').length;

    b.dispatcher.emit('event.session.ended.lost', { sessionId });
    release();
    b.limits.expire();
    await response;
    await waitFor(() => b.dispatcher.commandsNamed('session.start').length > starts, 'the device to bring it back');
    b.dispatcher.emit('event.session.started', { sessionId });
    await settledEvents(b.s);

    await waitFor(async () => {
      const items = (await b.s.api.get(`/api/sessions/${sessionId}/items`)).body.items as {
        kind: string;
        origin?: string;
        requestId?: string;
        state?: string;
      }[];
      return (
        items.some((item) => item.requestId === 'req_01' && item.state === 'answered') ||
        items.some((item) => item.kind === 'user_message' && item.origin === 'question_answer')
      );
    }, 'the answer delivered');
    expect(issueOf(b, issueId).attentionReason).not.toBe('resume_needed');
  });
});

describe('设备上没有了的会话（dead）', () => {
  it('只读：readOnly dead，不能恢复，还在等的提问读成已取消，不等人；写的入口都回答 session_read_only，不写命令；停止、结束 Issue、改标题可以', async () => {
    const b = await bench();
    const { issueId, sessionId } = await startedIssue(b);
    await asks(b, sessionId);
    await waitFor(() => issueOf(b, issueId).attentionReason === 'question', 'the attention');

    const gone = b.dispatcher.emit('event.session.ended.lost', { sessionId });
    await b.dispatcher.waitForAck(sessionId, gone.seq);
    await waitFor(async () => (await request(b, sessionId, 'req_01'))?.detached === true, 'the question detached');
    await dead(b, sessionId);

    const { session } = (await b.s.api.get(`/api/sessions/${sessionId}`)).body;
    expect(session).toMatchObject({ readOnly: 'dead', canResume: false, waitingForUser: null, pendingInputs: [] });
    expect((await request(b, sessionId, 'req_01')).state).toBe('cancelled');
    const items = (await b.s.api.get(`/api/sessions/${sessionId}/items`)).body.items;
    expect(items.find((item: { requestId?: string }) => item.requestId === 'req_01').state).toBe('cancelled');
    expect(issueOf(b, issueId).attentionReason).not.toBe('question');

    b.s.runtime.db.transaction((tx) =>
      setRunStatus(tx, issueId, { status: 'usage_limited', errorText: null }, at(b)),
    );
    const before = commandsOf(b, sessionId).length;
    const base = `/api/sessions/${sessionId}`;

    const writes = await Promise.all([
      b.s.api.post(`${base}/messages`, { text: '接着做' }),
      b.s.api.post(`${base}/resume`, { text: '接着做' }),
      b.s.api.post(`${base}/requests/req_01/answer`, ANSWER),
      b.s.api.post(`${base}/requests/req_01/cancel`),
      b.s.api.post(`${base}/compact`, {}),
      b.s.api.post(`${base}/interrupt`, {}),
      b.s.api.post(`${base}/release`, {}),
      b.s.api.post(`${base}/continue`, {}),
      b.s.api.post(`${base}/report`, {}),
    ]);

    expect(writes.map(refusal)).toEqual(Array(writes.length).fill([409, 'session_read_only']));
    expect(commandsOf(b, sessionId)).toHaveLength(before);
    expect((await b.s.api.patch(base, { title: '看看' })).status).toBe(200);
    await b.s.runtime.issueSessions.stopSession(sessionId);
    expect((await b.s.api.post(`/api/issues/${issueId}/accept`, {})).status).toBe(200);
  });

});

describe('取消提问', () => {
  async function detached() {
    const b = await bench();
    const { sessionId, issueId } = await startedIssue(b);
    await asks(b, sessionId);
    await idle(b, sessionId);
    const gone = b.dispatcher.emit('event.session.ended.lost', { sessionId });
    await b.dispatcher.waitForAck(sessionId, gone.seq);
    await waitFor(async () => (await request(b, sessionId, 'req_01'))?.detached === true || undefined, 'detached');
    const base = '/api/sessions/' + sessionId;
    const path = base + '/requests/req_01';
    return { b, issueId, sessionId, base, path, cancel: () => b.s.api.post(path + '/cancel') };
  }

  it.each(['offline-process', 'idle', 'shelved', 'error'] as const)('记账取消 %s', async (state) => {
    const { b, sessionId, issueId, base, cancel } = await detached();
    if (state === 'idle') {
      const starts = b.dispatcher.commandsNamed('session.start').length;
      const resumed = b.s.api.post(base + '/resume', { text: 'other' });
      await startsOnDevice(b, starts);
      await resumed;
      await idle(b, sessionId);
    }
    expect((await b.s.api.get(base)).body.session.waitingRequestId).toBe('req_01');
    expect(issueOf(b, issueId).attentionReason).toBe('question');
    if (state === 'shelved') expect((await b.s.api.post('/api/issues/' + issueId + '/shelve', {})).status).toBe(200);
    if (state === 'error')
      b.s.runtime.db.update(issueRuns).set({ attentionReason: 'error' }).where(eq(issueRuns.issueId, issueId)).run();
    if (state === 'offline-process') {
      insertWorktree(b.s, issueId, b.dispatcher.machine!.id, { path: CWD, observation: { exists: false } });
      b.s.runtime.db
        .update(devices)
        .set({ claudeGuard: { state: 'halted', reason: 'test', changedAt: at(b) } })
        .run();
    }
    const before = b.dispatcher.commandsNamed('session.start').length;
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(res.body.item).toMatchObject({ state: 'cancelled', closedReason: 'user' });
    expect(res.body.item).not.toHaveProperty('cancelInputId');
    expect((await b.s.api.get(base)).body.session.waitingRequestId).toBeNull();
    expect(b.dispatcher.commandsNamed('session.start')).toHaveLength(before);
    const issue = issueOf(b, issueId);
    expect(issue.attentionReason).toBe(state === 'error' ? 'error' : 'turn_end');
    if (state !== 'error') expect(issue.attentionPushedSince).toBe(issue.attentionSince);
    expect(issue.shelvedReason).toBeNull();
    expect(refusal(await cancel())).toEqual([409, 'request_not_pending']);
  });

  it.each(['answer', 'cancel'] as const)('恢复期间接受 %s', async (op) => {
    const { b, sessionId, issueId, base, path, cancel } = await detached();
    const starts = b.dispatcher.commandsNamed('session.start').length;
    const resume = b.s.api.post(base + '/resume', { text: 'other' });
    await waitFor(
      () => b.dispatcher.commandsNamed('session.start').length > starts && factsNow(b, sessionId).status === 'starting',
      'starting',
    );
    const response = await (op === 'cancel' ? cancel() : b.s.api.post(path + '/answer', ANSWER));
    expect(response.status).toBe(200);
    if (op === 'cancel') expect(issueOf(b, issueId).attentionReason).toBeNull();
    else expect(response.body.item).toMatchObject({ state: 'pending', answerDelivery: 'pending' });
    b.dispatcher.emit('event.session.started', { sessionId });
    await resume;
    await waitFor(
      async () => (await request(b, sessionId, 'req_01')).state === (op === 'cancel' ? 'cancelled' : 'answered'),
      'closed',
    );
  });

  it('进程已恢复，消息仍在路上时取消只清关注', async () => {
    const { b, sessionId, base, issueId, cancel } = await detached();
    const starts = b.dispatcher.commandsNamed('session.start').length;
    const release = b.dispatcher.hold('session.send');
    const resume = b.s.api.post(base + '/resume', { text: 'other' });
    await waitFor(() => b.dispatcher.commandsNamed('session.start').length > starts, 'starting');
    b.dispatcher.emit('event.session.started', { sessionId });
    await waitFor(() => factsNow(b, sessionId).status === 'running', 'running');
    const response = await cancel();
    release();
    await resume;
    expect(response.status).toBe(200);
    expect(issueOf(b, issueId).attentionReason).toBeNull();
  });

  it('Issue 结束后不能取消', async () => {
    const { b, issueId, cancel } = await detached();
    expect((await b.s.api.post('/api/issues/' + issueId + '/accept', {})).status).toBe(200);
    expect(refusal(await cancel())).toEqual([409, 'issue_ended']);
  });

  it('原生取消失败可以再试，取消在途不泄露命令 ID，超时后仍能落定', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await asks(b, sessionId);
    const cancel = () => b.s.api.post('/api/sessions/' + sessionId + '/requests/req_01/cancel');
    b.dispatcher.on('session.answer', c => ({ kind: 'result', name: c.name, ok: false, error: { code: 'agent_error', message: 'failed' } }));
    expect((await cancel()).body.error.code).toBe('agent_error');
    b.dispatcher.on('session.answer', c => ({ kind: 'result', name: c.name, ok: true, payload: {} }));
    const release = b.dispatcher.hold('session.answer');
    const second = cancel();
    await waitFor(async () => (await request(b, sessionId, 'req_01')).answerDelivery === 'pending', 'in flight');
    b.limits.expire();
    const item = (await second).body.item;
    expect(item).toMatchObject({ state: 'pending', answerDelivery: 'pending' });
    expect(item).not.toHaveProperty('cancelInputId');
    expect(refusal(await cancel())).toEqual([409, 'request_delivery_unresolved']);
    release();
    await expect.poll(() => request(b, sessionId, 'req_01')).toMatchObject({ state: 'cancelled', closedReason: 'user' });
  });

  it('离线不写取消命令', async () => {
    const { b, cancel } = await detached();
    await b.dispatcher.close();
    await waitFor(async () => (await b.s.api.get('/api/devices')).body.devices[0].online === false, 'offline');
    expect(refusal(await cancel())).toEqual([503, 'dispatcher_offline']);
  });

  it('权限请求不能取消，Claude 暂停时不交付原生取消', async () => {
    const b = await bench();
    const { sessionId } = await startedIssue(b);
    await asksPermission(b, sessionId);
    const root = '/api/sessions/' + sessionId + '/requests/';
    expect(refusal(await b.s.api.post(root + 'req_bash/cancel'))).toEqual([400, 'invalid_request']);
    await asks(b, sessionId);
    b.s.runtime.db
      .update(devices)
      .set({ claudeGuard: { state: 'halted', reason: 'test', changedAt: at(b) } })
      .run();
    expect(refusal(await b.s.api.post(root + 'req_01/cancel'))).toEqual([409, 'claude_halted']);
  });
});
