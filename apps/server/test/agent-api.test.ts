import { Limits } from './support/issue-bench.ts';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import type { Hello } from '@vibench/protocol';
import type { SessionEvent } from '@vibench/sessions';
import { composeSessionNote } from '@vibench/prompts';
import { asReplicaItems } from '@vibench/sessions';
import { devices, issueRunActivities, sessionItems, sessions } from '../src/db/schema.ts';
import type { FakeDispatcher, FakeDispatcherOptions } from './support/fake-dispatcher.ts';
import { loadFixture } from './support/fixtures.ts';
import usageLimitHit from './fixtures/usage-limit-hit.json';
import {
  SECRET,
  type TestServer,
  createIssue,
  createProject,
  getIssue,
  getItems,
  startSession,
  startTestServer,
} from './support/harness.ts';
import { emitPlan, getIssueItems, planVersionPath, versionPath } from './support/plans.ts';
import { waitFor } from './support/wait.ts';
import { given, issueService, runEngine, settles, startedBy, startsWhenOnDevice } from './support/engine.ts';
import { killDispatcher } from './support/restart.ts';

// The agents' command line reads its issue through /agent/v1 (kb/plans/2026-10-23-session-naming-and-acceptance/agent-cli-and-summary.md;
// PRD 验收标准 2–6). The server puts the session's address and credential into the agent's environment
// with every session.start, and answers a credential only with the data of that session's issue.

/** {{cliUsage}} of a session note (@vibench/prompts) for the command line at cli; null: it cannot be used there. */
function cliUsage(cli: string | null): string {
  return composeSessionNote({
    issue: { id: 'iss_1', number: 1, title: 't' }, project: { name: 'p' }, session: { name: 'n', title: null, prompt: '', deviceId: 'd' },
    earlier: [], cli, usage: {}, template: '{{cliUsage}}',
  });
}
const CLI_UNAVAILABLE = cliUsage(null);


const STARTED = loadFixture<SessionEvent & { payload: Record<string, unknown> }>('event.session.started');
const TRANSCRIPT_1 = '/Users/me/.claude/projects/-Users-me-Code-demo/11111111-planning.jsonl';
const TRANSCRIPT_2 = '/Users/me/.claude/projects/-Users-me-Code-demo/22222222-execution.jsonl';
const SELECTION = { agent: 'claude', model: 'claude-opus-5-5' };
const CLI_VERSION: string = JSON.parse(
  readFileSync(new URL('../../cli/package.json', import.meta.url), 'utf8'),
).version;
const PUBLIC_URL = 'http://atlas.example.ts.net:4620/';
/** How a dispatcher on another Mac reaches the server through `tailscale serve --tcp`: from 127.0.0.1, by the tailnet name. */
const THROUGH_TAILNET = { Host: 'atlas.example.ts.net:4620' };
const CLI_HOME = '/Users/me/.vibench/bin/vibench';

/** The spec's credential: base64url(HMAC-SHA256(agent key, 'vibench-cli:' + sessionId)); in tests the key is the dispatcher secret. */
function credential(sessionId: string): string {
  return createHmac('sha256', SECRET).update(`vibench-cli:${sessionId}`).digest('base64url');
}

function envOf(url: string, sessionId: string) {
  return { VIBENCH_URL: url, VIBENCH_SESSION: sessionId, VIBENCH_SESSION_AUTH: credential(sessionId) };
}

interface AgentResponse {
  status: number;
  body: any;
  headers: Headers;
}

/** A request of the command line: as the session sessionId, with its credential unless another is given. */
async function agent(
  server: TestServer,
  path: string,
  sessionId?: string,
  auth = sessionId && credential(sessionId),
): Promise<AgentResponse> {
  const headers: Record<string, string> = {};
  if (sessionId !== undefined) headers['X-Vibench-Session'] = sessionId;
  if (auth) headers.Authorization = `Bearer ${auth}`;
  const response = await fetch(`${server.url}/agent/v1${path}`, { headers });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, headers: response.headers };
}

function stopsSessions(dispatcher: FakeDispatcher): void {
  dispatcher.on('session.stop', (c) => {
    dispatcher.emit('event.session.ended.stopped', { sessionId: c.payload.sessionId });
    return { kind: 'result', name: c.name, ok: true, payload: {} };
  });
}

async function emit(dispatcher: FakeDispatcher, sessionId: string, message: Record<string, unknown>): Promise<void> {
  const event = dispatcher.emitMessage(sessionId, message);
  await dispatcher.waitForAck(sessionId, event.seq);
}

async function finishTurn(dispatcher: FakeDispatcher, sessionId: string): Promise<void> {
  const end = dispatcher.emit('event.session.message.result', { sessionId });
  await dispatcher.waitForAck(sessionId, end.seq);
}

const assistantText = (text: string) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'text', text }] },
});

const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
});

/**
 * Another started issue of the same project: one session, for which session.started has been stored.
 * A planning one: it runs beside the first, which holds the main branch (kb/docs/server-api.md「主分支持有与排队」).
 */
async function anotherIssue(server: TestServer, dispatcher: FakeDispatcher, projectId: string, title: string) {
  const issue = await startedBy(server, createIssue(server, projectId, { title, start: true, planMode: true }), dispatcher, { ...STARTED.payload, transcriptPath: TRANSCRIPT_1 });
  const sessionId: string = issue.run.session.id;
  return { issue, sessionId };
}

function startOf(dispatcher: FakeDispatcher, sessionId: string) {
  return dispatcher.commandsNamed('session.start').findLast((command) => command.payload.sessionId === sessionId)!;
}

function row(server: TestServer, sessionId: string) {
  return server.runtime.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!;
}

const ANNOTATION = {
  id: 'ann_1',
  quote: '加路由',
  start: 15,
  end: 18,
  comment: ' 路由放在 /api/auth 下 ',
  createdAt: '2026-10-24T04:00:00.000Z',
  updatedAt: '2026-10-24T04:00:00.000Z',
};
const PLAN_1 = '# 登录接口的实现计划\n\n1. 加路由\n';
const PLAN_2 = '# 登录接口的第二版计划\n\n1. 在 /api/auth 下加路由\n';

/**
 * A plan mode issue with three sessions: the planning session, which handed in a plan, had it sent
 * back with an annotation and handed in a second one; the session that executed the second one,
 * which talked and ran a tool; and a session the user added without a title.
 */
async function threeSessions() {
  const limits = new Limits();
  const server = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
  const dispatcher = await server.connectDispatcher();
  stopsSessions(dispatcher);
  const project = await createProject(server);
  const issue = await startedBy(server, createIssue(server, project.id, {
    title: '登录接口',
    description: '给项目加上登录接口',
    extraRequirements: '登录失败返回 401',
    planMode: true,
    start: true,
  }), dispatcher, { ...STARTED.payload, transcriptPath: TRANSCRIPT_1 });
  const planning: string = issue.run.session.id;
  emitPlan(dispatcher, planning, { input: { plan: PLAN_1, planFilePath: '/Users/me/.claude/plans/login.md' } });
  await dispatcher.waitForAck(planning, 2);
  const v1 = await planVersionPath(server, issue.id, 1);
  expect((await server.api.post(`${v1}/revise`, { annotations: [ANNOTATION], comment: '先看 Server。' })).status).toBe(
    200,
  );
  emitPlan(dispatcher, planning, {
    requestId: 'req_plan_2',
    toolUseId: 'toolu_plan_2',
    input: { plan: PLAN_2, planFilePath: '/Users/me/.claude/plans/login-2.md' },
  });
  await dispatcher.waitForAck(planning, 3);
  const executed = await startedBy(server, server.api.post(`${await planVersionPath(server, issue.id, 2)}/execute`), dispatcher, { ...STARTED.payload, transcriptPath: TRANSCRIPT_2 });
  expect(executed.body.startError).toBeNull();
  const execution: string = executed.body.issue.run.session.id;
  await emit(dispatcher, execution, assistantText('先看路由。'));
  await emit(dispatcher, execution, toolUse('toolu_bash', 'Bash', { command: 'pnpm test' }));
  await emit(dispatcher, execution, assistantText('测试通过。'));
  await finishTurn(dispatcher, execution);
  // The last session deliberately has no startedAt or transcript yet.
  const creating = server.api.post(`/api/issues/${issue.id}/sessions`, { goal: '返工：登录失败返回 401', templateId: 'blank',
    name: 'rework',
    prompt: '\n  返工：登录失败返回 401  \n其余照旧',
    ...SELECTION,
  });
  await dispatcher.waitForCommand('session.start', 2);
  limits.expire();
  const created = await creating;
  expect(created.body.startError).toBeNull();
  const rework: string = created.body.issue.run.session.id;
  return { server, dispatcher, project, issue, planning, execution, rework };
}

describe('凭据', () => {
  it('会话 ID 加上它的凭据才能读；没带、带错、拿别的会话的凭据、Authorization 不是 Bearer，都是 401 invalid_agent_credential；登录 cookie 不算；每个响应都带 X-Vibench-Cli-Version，出错的也带', async () => {
    const server = await startTestServer();
    const { dispatcher, project, sessionId } = await startSession(server);
    const other = await anotherIssue(server, dispatcher, project.id, '另一个');

    expect((await agent(server, '/issue', sessionId)).status).toBe(200);
    for (const [label, response] of [
      ['什么都没带', await agent(server, '/issue')],
      ['只有会话 ID', await agent(server, '/issue', sessionId, '')],
      ['凭据不对', await agent(server, '/issue', sessionId, 'not-the-credential')],
      ['别的会话的凭据', await agent(server, '/issue', sessionId, credential(other.sessionId))],
      ['凭据对，但会话不存在', await agent(server, '/issue', 'ses_nope', credential('ses_nope'))],
    ] as const) {
      expect(response.status, label).toBe(401);
      expect(response.body.error.code, label).toBe('invalid_agent_credential');
    }
    const basic = await fetch(`${server.url}/agent/v1/issue`, {
      headers: { 'X-Vibench-Session': sessionId, Authorization: `Basic ${credential(sessionId)}` },
    });
    expect(basic.status).toBe(401);

    // 不用登录 cookie：登录了也要凭据；会话凭据不能列出全部项目
    const withCookie = await fetch(`${server.url}/agent/v1/issue`, { headers: server.api.headers() });
    expect(withCookie.status).toBe(401);
    const api = await fetch(`${server.url}/api/projects`, {
      headers: { ...server.anonymous().headers(), 'X-Vibench-Session': sessionId, Authorization: `Bearer ${credential(sessionId)}` },
    });
    expect(api.status).toBe(403);
    expect(await api.json()).toMatchObject({ error: { code: 'session_not_allowed' } });

    // apps/cli/package.json 的版本
    for (const response of [
      await agent(server, '/issue', sessionId),
      await agent(server, '/issue', sessionId, 'wrong'),
      await agent(server, '/sessions/9', sessionId),
      await agent(server, '/plan', sessionId),
      await agent(server, '/sessions/x', sessionId),
    ]) {
      expect(response.headers.get('X-Vibench-Cli-Version')).toBe(CLI_VERSION);
    }
  });
});

describe('默认读自己，按序号读同项目 Issue', () => {
  it('不带号只读自己的 Issue，另一个 Issue 有更多会话和 plan 也读不到；可按序号读同项目全部信息，列表按号排序，其他项目不可见，写路径不开放', async () => {
    const { server, dispatcher, project, issue, rework } = await threeSessions();
    const own = await anotherIssue(server, dispatcher, project.id, '调用者');
    const foreignProject = await createProject(server, '/repo/foreign');
    for (let number = 1; number <= 3; number++) await createIssue(server, foreignProject.id, { title: `外项目 ${number}` });
    // 列表、序号和 plan 都只算这条会话所属的 Issue
    {
      const issueView = await agent(server, '/issue', own.sessionId);
      expect(issueView.body.issue.id).toBe(own.issue.id);
      expect(issueView.body.issue.id).not.toBe(issue.id);
      const list = await agent(server, '/sessions', own.sessionId);
      expect(list.body.sessions.map((session: any) => session.id)).toEqual([own.sessionId]);
      for (const path of ['/sessions/2', '/sessions/3', '/sessions/2/messages?last=5', '/sessions/2/transcript']) {
        const response = await agent(server, path, own.sessionId);
        expect(response.status, path).toBe(404);
        expect(response.body.error.code, path).toBe('not_found');
        // The command line takes the router's own 404 for an older server.
        expect(response.body.error.message, path).not.toBe('接口不存在');
      }
      const plan = await agent(server, '/plan', own.sessionId);
      expect(plan.status).toBe(404);
      expect(plan.body.error.message).not.toBe('接口不存在');
    }
    // 按序号读同项目的
    {
      const foreign = await agent(server, '/issues/3', own.sessionId);
      expect(foreign.status).toBe(404);
      expect(foreign.body.error).toMatchObject({ code: 'issue_not_found', message: '这个项目没有 #3' });
      const list = await agent(server, '/issues', own.sessionId);
      expect(list.status).toBe(200);
      const target = await getIssue(server, issue.id);
      const caller = await getIssue(server, own.issue.id);
      expect(list.body.issues).toEqual([
        { number: issue.number, title: issue.title, status: target.run.status, current: false,
          attention: target.run.attention?.reason ?? null, updatedAt: target.revision },
        { number: own.issue.number, title: own.issue.title, status: 'running', current: true,
          attention: null, updatedAt: caller.revision },
      ]);
      const detail = await agent(server, `/issues/${issue.number}`, own.sessionId);
      expect(detail.body.issue).toMatchObject({ id: issue.id, number: issue.number, dependsOn: [] });
      for (const suffix of ['/sessions', '/sessions/1', '/sessions/1/messages?last=5', '/sessions/1/transcript', '/plan', '/plan?version=1']) {
        const read = await agent(server, `/issues/${issue.number}${suffix}`, own.sessionId);
        expect(read.status, suffix).toBe(200);
        if (!suffix.includes('sessions')) expect(read.body).toEqual((await agent(server, suffix, rework)).body);
      }
      const readSessions = await agent(server, `/issues/${issue.number}/sessions`, own.sessionId);
      expect(readSessions.body.sessions).toHaveLength(3);
      expect(readSessions.body.sessions.every((s: any) => !s.current)).toBe(true);
      const missing = await agent(server, '/issues/999', own.sessionId);
      expect(missing.status).toBe(404);
      expect(missing.body.error).toMatchObject({ code: 'issue_not_found', message: '这个项目没有 #999' });
      for (const n of ['0', '-1', '1.5', 'bad', '9999999999999999999999999']) {
        expect((await agent(server, `/issues/${n}`, own.sessionId)).status).toBe(400);
      }
      // The only write by number is comments (agent-comments.test.ts).
      for (const action of ['handoff', 'verification/submit', 'reviews', 'artifacts', 'reports']) {
        const response = await fetch(`${server.url}/agent/v1/issues/${issue.number}/${action}`, {
          method: 'POST', headers: { 'X-Vibench-Session': own.sessionId, Authorization: `Bearer ${credential(own.sessionId)}` },
        });
        expect(response.status).toBe(404);
      }
    }
    // transcript：按号读别的 Issue 的和自己读的一样，别的项目的 Issue 读不到
    {
      const byNumber = await agent(server, `/issues/${issue.number}/sessions/2/transcript`, own.sessionId);
      expect(byNumber.status).toBe(200);
      expect(byNumber.body).toEqual((await agent(server, '/sessions/2/transcript', rework)).body);
      expect((await agent(server, '/sessions/2/transcript', own.sessionId)).status).toBe(404);

      const foreign = await agent(server, '/issues/3/sessions/1/transcript', own.sessionId);
      expect(foreign.status).toBe(404);
      expect(foreign.body.error).toMatchObject({ code: 'issue_not_found', message: '这个项目没有 #3' });
    }
  });
});

describe('各个路由的输出', () => {
  it('GET /issue：标题、描述、验收标准原样，状态；主分支 Issue 没有 worktree', async () => {
    const server = await startTestServer();
    const { issue, sessionId } = await startSession(server, {
      title: '登录接口',
      description: '  给项目加上登录接口\n',
      extraRequirements: '登录失败返回 401',
    });
    const response = await agent(server, '/issue', sessionId);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      issue: {
        id: issue.id,
        number: issue.number,
        dependsOn: [],
        title: '登录接口',
        description: '  给项目加上登录接口\n',
        extraRequirements: '登录失败返回 401',
        status: 'running',
        workspace: 'main',
        worktree: null,
        attachments: [],
        comments: 0,
      },
    });
  });

  it('GET /sessions、/sessions/:index、它的 messages 和 transcript', async () => {
    const { server, issue, planning, execution, rework } = await threeSessions();
    // GET /sessions：从 1 编号，name、title（没有时用第一条消息的第一行）、状态、总结的第一句、记录路径，标出主会话和自己
    {
      server.runtime.db
        .update(sessions)
        .set({
          summaryStatus: 'found',
          summaryPath: 'kb/sessions/plan.md',
          summary: '---\ncreated: 2026-10-24\n---\n\n# 规划完成\n\n两版。',
          summaryReadAt: '2026-10-24T05:00:00.000Z',
        })
        .where(eq(sessions.id, planning))
        .run();
      const statuses = (await getIssue(server, issue.id)).run.sessions.map((session: any) => session.status);

      const response = await agent(server, '/sessions', planning);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        sessions: [
          {
            index: 1,
            id: planning,
            name: 'planning',
            title: '登录接口',
            status: statuses[0],
            summaryFirstSentence: '规划完成',
            transcriptPath: TRANSCRIPT_1,
            main: false,
            current: true,
          },
          {
            index: 2,
            id: execution,
            name: 'execution',
            title: '登录接口的第二版计划',
            status: statuses[1],
            summaryFirstSentence: null,
            transcriptPath: TRANSCRIPT_2,
            main: false,
            current: false,
          },
          {
            index: 3,
            id: rework,
            name: 'rework',
            title: '返工：登录失败返回 401',
            status: statuses[2],
            summaryFirstSentence: null,
            transcriptPath: null,
            main: true,
            current: false,
          },
        ],
      });
      const fromMain = await agent(server, '/sessions', rework);
      expect(fromMain.body.sessions.map((session: any) => [session.main, session.current])).toEqual([
        [false, false],
        [false, false],
        [true, true],
      ]);
    }
    // GET /sessions/:index：第一条消息原样、总结全文（和会话视图相同）、工作目录、开始和结束时间
    {
      server.runtime.db
        .update(sessions)
        .set({
          summaryStatus: 'found',
          summaryPath: 'kb/sessions/plan.md',
          summary: '# 规划完成\n\n两版。',
          summaryReadAt: '2026-10-24T05:00:00.000Z',
        })
        .where(eq(sessions.id, planning))
        .run();
      const view = (await server.api.get(`/api/sessions/${planning}`)).body.session;
      const sent = (await getItems(server, planning)).find((item: any) => item.kind === 'user_message');

      const first = await agent(server, '/sessions/1', rework);
      expect(first.status).toBe(200);
      expect(first.body.session).toEqual({
        index: 1,
        id: planning,
        name: 'planning',
        title: '登录接口',
        status: view.status,
        summaryFirstSentence: '规划完成',
        transcriptPath: TRANSCRIPT_1,
        main: false,
        current: false,
        prompt: row(server, planning).prompt,
        turns: 1,
        lastTurn: { index: 1, message: { kind: 'user_message', text: row(server, planning).prompt, at: sent.createdAt }, reply: null },
        summary: view.summary,
        report: null,
        cwd: '/Users/me/Code/demo',
        createdAt: view.createdAt,
        startedAt: view.startedAt,
        endedAt: view.endedAt,
      });
      expect(first.body.session.summary).toMatchObject({
        status: 'found',
        path: 'kb/sessions/plan.md',
        text: '# 规划完成\n\n两版。',
      });

      const third = await agent(server, '/sessions/3', rework);
      expect(third.body.session).toMatchObject({
        index: 3,
        main: true,
        current: true,
        prompt: '\n  返工：登录失败返回 401  \n其余照旧',
        turns: 1,
        lastTurn: { index: 1, message: { text: '\n  返工：登录失败返回 401  \n其余照旧' }, reply: null },
        summary: null,
        startedAt: null,
        endedAt: null,
      });
    }
    // 序号不是从 1 开始的整数是 400，不存在是 404，消息的说法具体
    {
      for (const index of ['0', 'x', '-1', '1.5']) {
        const response = await agent(server, `/sessions/${index}`, rework);
        expect(response.status, index).toBe(400);
        expect(response.body.error.code, index).toBe('invalid_request');
      }
      const missing = await agent(server, '/sessions/4', rework);
      expect(missing.status).toBe(404);
      expect(missing.body.error).toMatchObject({ code: 'not_found' });
      expect(missing.body.error.message).toContain('4');
    }
    // GET /sessions/:index/messages?last=N：最近 N 条，用户的消息、Agent 的正文、工具调用的名字和一行摘要，旧的在前
    {
      const items = (await getItems(server, execution)).filter((item: any) =>
        ['user_message', 'assistant_text', 'tool_call'].includes(item.kind),
      );
      const at = items.map((item: any) => item.createdAt);

      const all = await agent(server, '/sessions/2/messages?last=200', rework);
      expect(all.status).toBe(200);
      expect(all.body).toEqual({
        messages: [
          { kind: 'user_message', text: row(server, execution).prompt, origin: 'execute', at: at[0] },
          { kind: 'assistant_text', text: '先看路由。', at: at[1] },
          { kind: 'tool_call', name: 'Bash', summary: 'pnpm test', at: at[2] },
          { kind: 'assistant_text', text: '测试通过。', at: at[3] },
        ],
      });
      const last = await agent(server, '/sessions/2/messages?last=2', rework);
      expect(last.body.messages.map((message: any) => message.kind)).toEqual(['tool_call', 'assistant_text']);
    }
    // last 要在 1 到 200 之间
    {
      for (const query of ['', '?last=0', '?last=201', '?last=x']) {
        const response = await agent(server, `/sessions/2/messages${query}`, rework);
        expect(response.status, query).toBe(400);
        expect(response.body.error.code, query).toBe('invalid_request');
      }
      expect((await agent(server, '/sessions/2/messages?last=200', rework)).status).toBe(200);
    }
    // GET /sessions/:index/transcript：整段对话按回合分，工具调用也在，和 messages 给的内容一致
    {
      const all = await agent(server, '/sessions/2/messages?last=200', rework);
      const response = await agent(server, '/sessions/2/transcript', rework);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ turns: [{ index: 1, messages: all.body.messages }] });
      expect(response.body.turns[0].messages.map((message: any) => message.kind)).toEqual(['user_message', 'assistant_text', 'tool_call', 'assistant_text']);
      expect(response.body.turns[0].messages[0]).toMatchObject({ text: row(server, execution).prompt, origin: 'execute' });
    }
    // transcript 的序号一样：不是从 1 开始的整数是 400，不存在是 404
    {
      for (const index of ['0', 'x', '-1', '1.5']) {
        const response = await agent(server, `/sessions/${index}/transcript`, rework);
        expect(response.status, index).toBe(400);
        expect(response.body.error.code, index).toBe('invalid_request');
      }
      const missing = await agent(server, '/sessions/4/transcript', rework);
      expect(missing.status).toBe(404);
      expect(missing.body.error).toMatchObject({ code: 'not_found' });
      expect(missing.body.error.message).toContain('4');
      expect(missing.body.error.message).not.toBe('接口不存在');
    }
  });

  it('GET /plan、?version=N、下载位置和删掉的版本；三条会话的 session.start 各带自己的 ID 和凭据', async () => {
    const { server, dispatcher, project, issue, planning, execution, rework } = await threeSessions();
    expect(startOf(dispatcher, planning).payload.env).toEqual(envOf(server.url, planning));
    expect(startOf(dispatcher, execution).payload.env).toEqual(envOf(server.url, execution));
    expect(startOf(dispatcher, rework).payload.env).toEqual(envOf(server.url, rework));
    // 默认最新一版的正文和文件；每一版的状态、交上它的会话序号、批注、整体意见和决定
    {
      const response = await agent(server, '/plan', rework);
      expect(response.status).toBe(200);
      const { plan } = response.body;
      expect(plan).toMatchObject({ version: 2, content: PLAN_2 });
      expect(plan).not.toHaveProperty('filePath');
      expect(plan.versions.map((v: any) => v.sha256)).toEqual([PLAN_1, PLAN_2].map(content => createHash('sha256').update(content).digest('hex')));
      expect(plan.versions).toHaveLength(2);
      expect(plan.versions[0]).toEqual({
        version: 1,
        sha256: createHash('sha256').update(PLAN_1).digest('hex'),
        state: 'revised',
        sessionIndex: 1,
        annotations: [{ quote: '加路由', comment: ' 路由放在 /api/auth 下 ' }],
        comment: '先看 Server。',
        decision: 'revise',
        decidedAt: expect.any(String),
        createdAt: expect.any(String),
      });
      expect(plan.versions[1]).toMatchObject({
        version: 2,
        state: 'executed',
        sessionIndex: 1,
        annotations: [],
        comment: null,
        decision: 'execute',
      });
    }
    // ?version=N：那一版；不存在 404，不是正整数 400；没有 plan 的 Issue 404
    {
      const first = await agent(server, '/plan?version=1', rework);
      expect(first.body.plan).toMatchObject({
        version: 1,
        content: PLAN_1,
        downloadPath: expect.any(String),
      });
      expect(first.body.plan.versions).toHaveLength(2);

      const missing = await agent(server, '/plan?version=3', rework);
      expect(missing.status).toBe(404);
      expect(missing.body.error.code).toBe('not_found');
      expect(missing.body.error.message).not.toBe('接口不存在');
      for (const version of ['0', 'x', '']) {
        expect((await agent(server, `/plan?version=${version}`, rework)).status, version).toBe(400);
      }

      const plain = await anotherIssue(server, dispatcher, project.id, '没有 plan');
      const none = await agent(server, '/plan', plain.sessionId);
      expect(none.status).toBe(404);
      expect(none.body.error.code).toBe('not_found');
      expect(none.body.error.message).not.toBe('接口不存在');
    }
    // 下载位置按调用会话的设备、被读 Issue 的 ID 计算；旧设备回退 HOME 或 null
    {
      const caller = await anotherIssue(server, dispatcher, project.id, 'caller');
      const db = server.runtime.db;
      const source = db.select().from(devices).where(eq(devices.id, row(server, rework).deviceId)).get()!;
      db.insert(devices).values({ ...source, id: 'download-device', vibenchHome: '/custom/vibench', home: '/other/home' }).run();
      db.update(sessions).set({ deviceId: 'download-device' }).where(eq(sessions.id, caller.sessionId)).run();
      const read = async () => (await agent(server, `/issues/${issue.number}/plan`, caller.sessionId)).body.plan;
      expect((await read()).downloadPath).toBe(`/custom/vibench/issues/${issue.id}/plan.md`);
      db.update(devices).set({ vibenchHome: null }).where(eq(devices.id, 'download-device')).run();
      expect((await read()).downloadPath).toBe(`/other/home/.vibench/issues/${issue.id}/plan.md`);
      db.update(devices).set({ home: null }).where(eq(devices.id, 'download-device')).run();
      expect((await read()).downloadPath).toBeNull();
    }
    // 删掉一版之后有空号：只列现有的版本，读删掉的那一版 404，写明现有的版本
    {
      const plan = (await getIssueItems(server, issue.id)).find((item) => item.type === 'plan');
      expect((await server.api.delete(versionPath(issue.id, plan.id, 1))).status).toBe(200);
      const latest = await agent(server, '/plan', rework);
      expect(latest.body.plan.version).toBe(2);
      expect(latest.body.plan.versions.map((v: any) => v.version)).toEqual([2]);
      const missing = await agent(server, '/plan?version=1', rework);
      expect(missing.status).toBe(404);
      expect(missing.body.error).toMatchObject({ code: 'not_found', message: `issue #${issue.number} 的 plan 没有第 1 版，现有的版本：2` });
    }
  });
});

/** One item of a session's conversation: the message sent (with its origin), the agent's text, a tool call and a turn's end. */
type Spec = ['user', string] | ['user', string, string] | ['text', string] | ['tool', string, string] | ['end'];

/**
 * Replaces the conversation of a session with these items, a second apart; returns their times. Written where the
 * server's replica of the device keeps them.
 */
function setItems(server: TestServer, sessionId: string, specs: Spec[]): string[] {
  const db = server.runtime.db;
  db.update(issueRunActivities).set({ sessionItemId: null }).where(eq(issueRunActivities.sessionId, sessionId)).run();
  db.delete(asReplicaItems).where(eq(asReplicaItems.sessionId, sessionId)).run();
  return specs.map((spec, at) => {
    const stamp = `2026-11-19T10:00:${String(at).padStart(2, '0')}.000Z`;
    const data =
      spec[0] === 'user' ? { kind: 'user_message', text: spec[1], delivery: 'delivered', ...(spec[2] ? { origin: spec[2] } : {}) }
        : spec[0] === 'text' ? { kind: 'assistant_text', text: spec[1] }
        : spec[0] === 'tool' ? { kind: 'tool_call', toolUseId: `tool_${at}`, name: spec[1], summary: spec[2], state: 'done' }
        : { kind: 'turn_end', outcome: 'completed', subtype: 'success' };
    const row = { sessionId, kind: data.kind, data: data as never, createdAt: stamp, updatedAt: stamp };
    db.insert(asReplicaItems)
        .values({
          ...row,
          id: 1000 + at,
          ...(spec[0] === 'user'
            ? { ord: 1000 + at, delivery: 'delivered' as const, origin: spec[2] ?? null, toolUseId: null }
            : spec[0] === 'tool' ? { toolUseId: `tool_${at}` } : {}),
        })
        .run();
    return stamp;
  });
}

describe('回合：每条发给 Agent 的消息开始一个回合', () => {
  /** The session's detail and whole conversation after its items were replaced by these. */
  async function read(server: TestServer, sessionId: string, specs: Spec[]) {
    const at = setItems(server, sessionId, specs);
    const detail = (await agent(server, '/sessions/1', sessionId)).body.session;
    const turns = (await agent(server, '/sessions/1/transcript', sessionId)).body.turns;
    return { at, detail, turns };
  }

  /** The three readings follow one rule: the transcript's turns are the detail's turns, and its last turn is the detail's last turn. */
  function agree({ detail, turns }: { detail: any; turns: any[] }): void {
    expect(detail.turns).toBe(turns.length);
    expect(turns.map((turn) => turn.index)).toEqual(turns.map((_, at) => at + 1));
    const last = turns.at(-1);
    if (!last) return expect(detail.lastTurn).toBeNull();
    const sent = last.messages.filter((message: any) => message.kind === 'user_message');
    expect(sent).toHaveLength(1);
    expect(detail.lastTurn.index).toBe(turns.length);
    expect(detail.lastTurn.message).toEqual(sent[0]);
    const after = last.messages.slice(last.messages.indexOf(sent[0]) + 1).filter((message: any) => message.kind === 'assistant_text');
    expect(detail.lastTurn.reply).toEqual(after.length ? { text: after.at(-1).text, at: after.at(-1).at } : null);
  }

  it('0 个、1 个、多个回合，还没有回复的，没发过消息的，第一条消息之前有条目的', async () => {
    const server = await startTestServer();
    const { sessionId } = await startSession(server);
    const recall = (specs: Spec[]) => read(server, sessionId, specs);
    // 没有消息：0 个回合，没有最后一个回合，完整对话是空的
    {
      const result = await recall([]);
      expect(result.detail.turns).toBe(0);
      expect(result.detail.lastTurn).toBeNull();
      expect(result.turns).toEqual([]);
      agree(result);
    }
    // 只有一个回合：最后一个回合的回复是 Agent 最后一段文字，工具调用和回合结束的记录不算
    {
      const result = await recall([['user', '做第一件事'], ['text', '先看'], ['tool', 'Bash', 'ls'], ['text', '做完了'], ['end']]);
      expect(result.detail.turns).toBe(1);
      expect(result.detail.lastTurn).toEqual({
        index: 1,
        message: { kind: 'user_message', text: '做第一件事', at: result.at[0] },
        reply: { text: '做完了', at: result.at[3] },
      });
      expect(result.turns).toEqual([{ index: 1, messages: [
        { kind: 'user_message', text: '做第一件事', at: result.at[0] },
        { kind: 'assistant_text', text: '先看', at: result.at[1] },
        { kind: 'tool_call', name: 'Bash', summary: 'ls', at: result.at[2] },
        { kind: 'assistant_text', text: '做完了', at: result.at[3] },
      ] }]);
      agree(result);
    }
    // 多个回合：每条发给 Agent 的消息开一个，Server 代发的带 origin；最后一个回合只看它自己的回复
    {
      const result = await recall([
        ['user', '提两个方案'], ['text', '方案 A 和 B'], ['end'],
        ['user', '回答追问'], ['tool', 'Read', 'a.ts'], ['text', '第二个回合的回复'], ['end'],
        ['user', '继续', 'auto_resume'], ['text', '收到'], ['text', '做完了'], ['end'],
      ]);
      expect(result.detail.turns).toBe(3);
      expect(result.detail.lastTurn).toEqual({
        index: 3,
        message: { kind: 'user_message', text: '继续', origin: 'auto_resume', at: result.at[7] },
        reply: { text: '做完了', at: result.at[9] },
      });
      expect(result.turns.map((turn: any) => turn.messages.map((message: any) => message.kind))).toEqual([
        ['user_message', 'assistant_text'],
        ['user_message', 'tool_call', 'assistant_text'],
        ['user_message', 'assistant_text', 'assistant_text'],
      ]);
      agree(result);
    }
    // 最后一个回合还没有回复：reply 是 null，不拿上一个回合的文字顶替
    {
      const result = await recall([['user', '先做这个'], ['text', '做完了'], ['end'], ['user', '再做那个'], ['tool', 'Bash', 'pnpm test']]);
      expect(result.detail.turns).toBe(2);
      expect(result.detail.lastTurn).toEqual({ index: 2, message: { kind: 'user_message', text: '再做那个', at: result.at[3] }, reply: null });
      agree(result);
    }
    // 一条消息也没发过、但有 Agent 的文字：算 1 个回合，没有最后一个回合可显示
    {
      const result = await recall([['text', '自言自语'], ['tool', 'Bash', 'ls']]);
      expect(result.detail.turns).toBe(1);
      expect(result.detail.lastTurn).toBeNull();
      expect(result.turns.map((turn: any) => turn.messages.map((message: any) => message.kind))).toEqual([['assistant_text', 'tool_call']]);
    }
    // 第一条消息之前有条目：算进第 1 个回合，不多出一个回合
    {
      const result = await recall([['text', '先说一句'], ['tool', 'Bash', 'ls'], ['user', '开始'], ['text', '好'], ['user', '再来'], ['text', '好的']]);
      expect(result.detail.turns).toBe(2);
      expect(result.turns.map((turn: any) => turn.messages.map((message: any) => message.kind))).toEqual([
        ['assistant_text', 'tool_call', 'user_message', 'assistant_text'],
        ['user_message', 'assistant_text'],
      ]);
      agree(result);
      const only = await recall([['text', '先说一句'], ['user', '开始'], ['text', '好']]);
      expect(only.detail.turns).toBe(1);
      expect(only.turns).toHaveLength(1);
      expect(only.detail.lastTurn).toMatchObject({ index: 1, message: { text: '开始' }, reply: { text: '好' } });
      agree(only);
    }
  });
});

describe('启动会话时注入的环境变量', () => {
  it('启动、恢复、重试：每次 session.start 都带 VIBENCH_URL、VIBENCH_SESSION 和同一个凭据，凭据能读接口', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    dispatcher.replyWith('session.start', 'result.session.start.error');
    const project = await createProject(server);
    const issue = await createIssue(server, project.id, { start: true });
    const sessionId: string = issue.run.session.id;
    expect(startOf(dispatcher, sessionId).payload.env).toEqual(envOf(server.url, sessionId));

    // Retry after the failed start.
    dispatcher.replyWith('session.start', 'result.session.start.ok');
    expect((await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`), dispatcher, { ...STARTED.payload, transcriptPath: TRANSCRIPT_1 })).body.startError).toBeNull();
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(2);
    expect(startOf(dispatcher, sessionId).payload.env).toEqual(envOf(server.url, sessionId));

    // The user stops it once its turn is over.
    await finishTurn(dispatcher, sessionId);
    stopsSessions(dispatcher);
    await issueService(server).stopSession(sessionId);
    const resuming = server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' });
    expect((await startedBy(server, resuming, dispatcher)).body.startError).toBeNull();
    const resumed = startOf(dispatcher, sessionId).payload;
    expect(resumed.resume).toBeDefined();
    expect(resumed.env).toEqual(envOf(server.url, sessionId));

    const env = resumed.env!;
    const response = await agent(server, '/issue', env.VIBENCH_SESSION, env.VIBENCH_SESSION_AUTH);
    expect(response.status).toBe(200);
    expect(response.body.issue.id).toBe(issue.id);
  });

  it('合并：合并会话也带；它的第一条消息在 messages 里标着 origin', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    dispatcher.on('worktree.create', (c) => ({
      kind: 'result',
      name: c.name,
      ok: true,
      payload: {
        path: `/Users/me/.vibench/worktrees/demo/${c.payload.branch.replaceAll('/', '-')}`,
        branch: c.payload.branch,
        target: 'main',
        baseCommit: 'c'.repeat(40),
        createdBranch: true,
      },
    }));
    stopsSessions(dispatcher);
    const project = await createProject(server);
    const issue = await startedBy(server, createIssue(server, project.id, { workspace: 'worktree', start: true }), dispatcher, { ...STARTED.payload, transcriptPath: TRANSCRIPT_1 });
    const first: string = issue.run.session.id;
    await finishTurn(dispatcher, first);
    settles(server, dispatcher);
    await expect.poll(() => dispatcher.commandsNamed('worktree.status').length).toBe(2);

    const merged = await startedBy(server, server.api.post(`/api/issues/${issue.id}/merge`, SELECTION));
    expect(merged.body.startError).toBeNull();
    const merge: string = merged.body.issue.run.session.id;
    expect(startOf(dispatcher, merge).payload.env).toEqual(envOf(server.url, merge));

    const view = await agent(server, '/issue', merge);
    expect(view.body.issue).toMatchObject({
      workspace: 'worktree',
      worktree: {
        branch: issue.run.taskBranch,
        target: 'main',
        path: `/Users/me/.vibench/worktrees/demo/vibench-${issue.number}`,
      },
    });
    const messages = await agent(server, '/sessions/2/messages?last=1', merge);
    expect(messages.body.messages).toEqual([
      { kind: 'user_message', text: row(server, merge).prompt, origin: 'merge', at: expect.any(String) },
    ]);
  });

  it('Dispatcher 重启后自动恢复的那次 session.start 也带', async () => {
    const server = await startTestServer();
    const { dispatcher, sessionId } = await startSession(server);
    await emit(dispatcher, sessionId, toolUse('toolu_bash', 'Bash', { command: 'pnpm test' }));
    const reconnected = await killDispatcher(server, dispatcher, sessionId, 3);
    const start = await reconnected.waitForCommand('session.start');
    await startsWhenOnDevice(server, reconnected, sessionId);
    expect(given(reconnected, sessionId).map((input) => input.text)).toEqual(['Continue.']);
    expect(start.payload.env).toEqual(envOf(server.url, sessionId));
  });

  it('额度用完后继续（进程不在了，恢复着继续）也带', async () => {
    const server = await startTestServer({}, undefined, { usageLimit: { random: () => 0.5 } });
    server.clock.freeze();
    const { dispatcher, sessionId } = await startSession(server);
    const resetsAt = (server.clock.now().getTime() + 300_000) / 1000;
    await emit(dispatcher, sessionId, {
      ...usageLimitHit['85'],
      rate_limit_info: { ...usageLimitHit['85'].rate_limit_info, resetsAt },
    });
    await emit(dispatcher, sessionId, usageLimitHit['94']);
    await emit(dispatcher, sessionId, usageLimitHit['95']);
    // The process is gone: the Dispatcher was killed and is back (a live shutdown is the Dispatcher going away, and
    // the device sends nothing more before its next hello).
    const back = await killDispatcher(server, dispatcher, sessionId, 4);

    const before = back.commandsNamed('session.start').length;
    expect((await startedBy(server, server.api.post(`/api/sessions/${sessionId}/continue`), back)).status).toBe(200);
    const start = (await back.waitForCommand('session.start', before)).payload;
    expect(start.resume).toBeDefined();
    expect(start.env).toEqual(envOf(server.url, sessionId));
  });
});

// Which device counts as on this machine is a table in loopback.test.ts.
describe('Agent 拿到的 Server 地址', () => {
  async function connect(server: TestServer, options: Partial<FakeDispatcherOptions>) {
    const dispatcher = await server.connectDispatcher(options);
    const project = await createProject(server);
    const issue = await startedBy(server, createIssue(server, project.id, { start: true }));
    return { dispatcher, issue, sessionId: issue.run.session.id as string };
  }

  it('从本机回环连进来的设备：http://127.0.0.1:<端口>，会话说明写着 CLI 的绝对路径和用法', async () => {
    const server = await startTestServer({ publicUrl: PUBLIC_URL });
    const { dispatcher, issue, sessionId } = await connect(server, {});
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(startOf(dispatcher, sessionId).payload.env).toEqual(envOf(server.url, sessionId));
    expect(issue.run.session.sessionNote.includes(`\n\n${cliUsage(CLI_HOME)}`)).toBe(true);
  });

  it('经 tailscale serve --tcp 转进来的设备：TCP 来自 127.0.0.1，但 Host 是 tailnet 的名字，用 VIBENCH_PUBLIC_URL（去掉结尾的 /）', async () => {
    const server = await startTestServer({ publicUrl: PUBLIC_URL });
    const { dispatcher, sessionId } = await connect(server, { headers: THROUGH_TAILNET });
    expect(startOf(dispatcher, sessionId).payload.env).toEqual(envOf('http://atlas.example.ts.net:4620', sessionId));
  });

  it('不是本机、又没有配置公开地址：不注入 env，会话说明写明不能用', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await connect(server, { headers: THROUGH_TAILNET });
    expect(startOf(dispatcher, sessionId).payload).not.toHaveProperty('env');
    expect(issue.run.session.sessionNote.includes(`\n\n${CLI_UNAVAILABLE}`)).toBe(true);
  });

  it('设备没有报告 HOME：路径写成 ~/.vibench/bin/vibench', async () => {
    const server = await startTestServer();
    const hello = loadFixture<Hello>('hello');
    const { home: _home, ...dispatcher } = hello.dispatcher;
    const { issue } = await connect(server, { hello: { dispatcher } });
    expect(issue.run.session.sessionNote.includes(`\n\n${cliUsage('~/.vibench/bin/vibench')}`)).toBe(true);
  });

});

describe('提示词页的会话说明', () => {
  it('变量里有 cliUsage；示例预览是示例路径的用法；按 Issue 预览时看主会话的设备能不能用', async () => {
    const server = await startTestServer();
    const prompts = (await server.api.get('/api/prompts')).body.prompts;
    const note = prompts.find((prompt: any) => prompt.key === 'session_note');
    expect(note.variables.map((variable: any) => variable.name)).toContain('cliUsage');
    expect(note.defaultContent.endsWith('\n\n{{cliUsage}}')).toBe(true);

    const sample = await server.api.post('/api/prompts/session_note/preview', { content: '{{cliUsage}}' });
    expect(sample.body.text).toBe(cliUsage('/Users/me/.vibench/bin/vibench'));

    const tailnet = await server.connectDispatcher({ headers: THROUGH_TAILNET });
    const project = await createProject(server);
    const issue = await startedBy(server, createIssue(server, project.id, { start: true }));
    expect(tailnet.commandsNamed('session.start')).toHaveLength(1);
    const forIssue = await server.api.post('/api/prompts/session_note/preview', {
      content: '{{cliUsage}}',
      issueId: issue.id,
    });
    expect(forIssue.body.text).toBe(CLI_UNAVAILABLE);
  });
});

it('按号读取的依赖包含项目内序号，详情带附件列表', async () => {
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher();
  const project = await createProject(server);
  const dependency = await createIssue(server, project.id, { title: '前置工作' });
  const target = await createIssue(server, project.id, { title: '依赖它', dependsOn: [dependency.id] });
  const own = await anotherIssue(server, dispatcher, project.id, '调用者');
  const read = await agent(server, `/issues/${target.number}`, own.sessionId);
  expect(read.status).toBe(200);
  expect(read.body.issue.dependsOn).toEqual([{ number: dependency.number, title: '前置工作', status: 'draft' }]);
  expect(read.body.issue.attachments).toEqual([]);
});
