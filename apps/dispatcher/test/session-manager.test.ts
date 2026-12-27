import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalCommandPayload, SessionEvent } from '@vibench/sessions';
import { CodexDriver } from '../src/agents/codex/driver.ts';
import { DriverStartError } from '../src/agents/interface.ts';
import { CommandError } from '../src/errors.ts';
import { EventLog } from '../src/event-log.ts';
import { createLogger } from '../src/log.ts';
import { DriverRegistry } from '../src/agents/registry.ts';
import { SessionManager } from '../src/session-manager.ts';
import { McpRelay, MCP_AGENT_TIMEOUT_MS } from '../src/agents/mcp-relay.ts';
import { FakeCodex } from './support/fake-codex.ts';
import { FakeDriver } from './support/fake-driver.ts';
import { fixture } from './support/fixtures.ts';

const SESSION = 'ses_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A';
const cwd = mkdtempSync(join(tmpdir(), 'vibench-sm-'));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

let driver: FakeDriver;
let sent: SessionEvent[];
let manager: SessionManager;

beforeEach(() => {
  driver = new FakeDriver();
  sent = [];
  const events = new EventLog();
  events.online((event) => sent.push(event));
  manager = new SessionManager(new DriverRegistry([driver]), events, createLogger('error'));
});

function startPayload(name = 'session.start', patch: Record<string, unknown> = {}): LocalCommandPayload<'session.start'> {
  return { ...fixture(`command.${name}`).payload, cwd, ...patch };
}

function names() {
  return sent.map((e) => e.name);
}

async function rejection(promise: Promise<unknown>): Promise<CommandError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof CommandError)) throw new Error(`expected a CommandError, got ${error}`);
  return error;
}

it('routes compact to the selected process', async () => {
  await manager.start(startPayload());
  await manager.compact({sessionId: SESSION});
  expect(driver.last.compacts).toBe(1);
  expect((await rejection(manager.compact({sessionId: 'missing'}))).code).toBe('session_not_found');
});

describe('启动会话', () => {
  it('coding 会话按原样把 prompt、plan mode、模型交给 claude', async () => {
    await manager.start(startPayload('session.start.plan', { model: 'claude-sonnet-5' }));
    expect(driver.last.options).toEqual({
      sessionId: SESSION,
      permissions: 'full',
      cwd,
      planMode: true,
      model: 'claude-sonnet-5',
      resumeId: undefined,
      effort: undefined,
      // The open's deadline (privacy.ts withDeadline); the driver ends what it started when it fires.
      signal: expect.any(AbortSignal),
    });
  });

  it('prompt 的首尾空白和换行一字不差', async () => {
    await manager.start(startPayload('session.start', { prompt: '  保留首尾空白\n\n' }));
    expect(driver.last.sent[0]).toBe('  保留首尾空白\n\n');
  });

  it('首条消息的图片（v12）原样交给驱动，没有图片时不传', async () => {
    await manager.start(startPayload('session.start.images'));
    const payload = startPayload('session.start.images');
    expect(driver.last.sent).toEqual([payload.prompt!]);
    expect(driver.last.sentImages).toEqual([payload.images]);
    await manager.start(startPayload('session.start', { sessionId: 'ses_without_images' }));
    expect(driver.last.sentImages).toEqual([undefined]);
  });

  it('read_with_cli 的权限和 CLI 路径原样交给驱动', async () => {
    await manager.start(startPayload('session.start.reporter'));
    expect(driver.last.options).toMatchObject({ permissions: 'read_with_cli', cli: '/Users/me/.vibench/bin/vibench' });
  });

  it('side 会话以 read 权限启动', async () => {
    await manager.start(startPayload('session.start.side'));
    expect(driver.last.options.permissions).toBe('read');
  });

  it('恢复会话时可以不带 prompt', async () => {
    await manager.start(startPayload('session.start.resume'));
    expect(driver.last.sent[0]).toBeUndefined();
    expect(driver.last.options.resumeId).toBe('2017d63b-280b-49a1-85d9-1d572a218838');
  });

  it('claude 就绪后上报 session.started，带上 claude 自己的会话 ID 和会话记录的路径', async () => {
    await manager.start(startPayload());
    const agentSessionId = driver.last.agentSessionId;
    expect(sent[0]).toMatchObject({
      name: 'session.started',
      sessionId: SESSION,
      seq: 1,
      payload: {
        agentSessionId,
        cwd,
        transcriptPath: join(homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${agentSessionId}.jsonl`),
      },
    });
  });

  it('驱动报的 MCP 服务状态（v23）原样放进 session.started；驱动没报时不带', async () => {
    driver.startedMcpServers = [{ name: 'coordinator', status: 'connected' }, { name: 'shadcn', status: 'pending' }];
    await manager.start(startPayload('session.start.mcp'));
    expect(sent[0]).toMatchObject({ name: 'session.started', payload: { mcpServers: driver.startedMcpServers } });
    driver.startedMcpServers = undefined;
    await manager.start(startPayload('session.start', { sessionId: 'ses_without_mcp' }));
    const started = sent.filter((event) => event.name === 'session.started').at(-1)!;
    expect(started.sessionId).toBe('ses_without_mcp');
    expect('mcpServers' in started.payload).toBe(false);
  });

  it('恢复会话的事件从 firstSeq 接着编号', async () => {
    await manager.start(startPayload('session.start.resume'));
    expect(sent[0]).toMatchObject({ name: 'session.started', seq: 43 });
  });

  it('找不到 claude 时 session.start 失败，且不产生任何事件', async () => {
    driver.failNextStart = new DriverStartError('claude_not_found', 'claude not found', 'no such file: /x/claude');
    const error = await rejection(manager.start(startPayload()));
    expect(error.code).toBe('claude_not_found');
    expect(error.detail).toBe('no such file: /x/claude');
    expect(sent).toEqual([]);
  });

  it('工作目录不存在时 session.start 失败', async () => {
    const error = await rejection(manager.start(startPayload('session.start', { cwd: '/nonexistent/vibench' })));
    expect(error.code).toBe('path_not_found');
    expect(driver.sessions).toEqual([]);
  });

  it('同一个会话正在运行时再次启动返回 session_exists', async () => {
    await manager.start(startPayload());
    const error = await rejection(manager.start(startPayload()));
    expect(error.code).toBe('session_exists');
  });

  it('已结束、还有未确认事件的会话可以用同一个 sessionId 重新启动，不返回 session_exists', async () => {
    await manager.start(startPayload());
    driver.last.exit(1, { message: 'crashed' });
    // nothing was acknowledged in these tests: both events of the first run are still held
    await manager.start(startPayload('session.start.restart'));
    expect(driver.sessions).toHaveLength(2);
    expect(driver.last.sent).toEqual(['给项目加上登录接口']);
    expect(driver.last.options.resumeId).toBeUndefined();
    expect(sent.at(-1)).toMatchObject({ name: 'session.started', seq: 4 });
  });

  it('会话结束后可以用同一个 sessionId 恢复', async () => {
    await manager.start(startPayload());
    driver.last.exit(0);
    await manager.start(startPayload('session.start.resume', { firstSeq: 1 }));
    expect(driver.sessions).toHaveLength(2);
  });
});

describe('上报会话事件', () => {
  it('claude 的每条消息原样作为 session.message 上报', async () => {
    await manager.start(startPayload());
    const raw = fixture('event.session.message.assistant').payload.message;
    raw.some_future_field = { nested: [1, 2] };
    driver.last.message(raw);
    expect(sent.at(-1)).toMatchObject({ name: 'session.message', seq: 2 });
    expect(sent.at(-1)!.payload).toEqual({ message: raw });
  });

  it('claude 提问时上报 session.request，内容是工具名和原始输入', async () => {
    await manager.start(startPayload());
    const input = fixture('event.session.request.question').payload.input;
    const requestId = driver.last.request('AskUserQuestion', input, 'toolu_02');
    expect(sent.at(-1)).toMatchObject({
      name: 'session.request',
      payload: { requestId, name: 'AskUserQuestion', toolUseId: 'toolu_02', input },
    });
  });

  it('进程自己正常退出时上报 session.ended，reason 为 exited', async () => {
    await manager.start(startPayload());
    driver.last.exit(0);
    expect(sent.at(-1)).toMatchObject({ name: 'session.ended', payload: { reason: 'exited', exitCode: 0 } });
  });

  it('进程出错退出时上报 session.ended，reason 为 failed，claude 的标准错误原文放在 error.detail', async () => {
    await manager.start(startPayload());
    driver.last.exit(1, { message: 'claude exited with code 1', detail: 'Invalid API key · Please run /login\n' });
    expect(sent.at(-1)).toMatchObject({
      name: 'session.ended',
      payload: {
        reason: 'failed',
        exitCode: 1,
        error: { message: 'claude exited with code 1', detail: 'Invalid API key · Please run /login\n' },
      },
    });
  });

  it('进程非零退出但没有错误信息时，也以 failed 上报', async () => {
    await manager.start(startPayload());
    driver.last.exit(2);
    expect(sent.at(-1)!.payload).toMatchObject({
      reason: 'failed',
      exitCode: 2,
      error: { message: expect.any(String) },
    });
  });

  it('会话结束时仍在等待的请求先上报 request_cancelled', async () => {
    await manager.start(startPayload());
    const requestId = driver.last.request('AskUserQuestion', { questions: [] });
    driver.last.exit(1, { message: 'crashed' });
    expect(names().slice(-2)).toEqual(['session.request_cancelled', 'session.ended']);
    expect(sent.at(-2)!.payload).toMatchObject({ requestId });
  });
});

describe('追加消息', () => {
  it('发给 claude 的文本一字不差', async () => {
    await manager.start(startPayload());
    await manager.send({ sessionId: SESSION, text: '  顺便把登出接口也加上\n' });
    expect(driver.last.sent.slice(1)).toEqual(['  顺便把登出接口也加上\n']);
  });

  it('inputId（v23）原样交给驱动；不带时驱动收到的也没有', async () => {
    await manager.start(startPayload());
    await manager.send(fixture('command.session.send.input-id').payload);
    await manager.send({ sessionId: SESSION, text: 'hi' });
    expect(driver.last.sentInputIds.slice(1)).toEqual(['3f2c8a1e-6b7d-4c9a-8e21-5d4f0b9a7c63', undefined]);
  });

  it('对不存在的会话发消息返回 session_not_found', async () => {
    const error = await rejection(manager.send({ sessionId: 'ses_nope', text: 'hi' }));
    expect(error.code).toBe('session_not_found');
  });

  it('对已结束的会话发消息返回 session_not_found，不会自己去恢复', async () => {
    await manager.start(startPayload());
    driver.last.exit(0);
    const error = await rejection(manager.send({ sessionId: SESSION, text: 'hi' }));
    expect(error.code).toBe('session_not_found');
    expect(driver.sessions).toHaveLength(1);
  });
});

describe('回答请求', () => {
  it('response 原样交给 claude，包括 updatedPermissions', async () => {
    await manager.start(startPayload('session.start.plan'));
    const requestId = driver.last.request('ExitPlanMode', { plan: '# Plan' });
    const { response } = fixture('command.session.answer.approve-plan').payload;
    await manager.answer({ sessionId: SESSION, requestId, response });
    expect(driver.last.answers).toEqual([{ requestId, response }]);
  });

  it('拒绝时把 message 交给 claude', async () => {
    await manager.start(startPayload());
    const requestId = driver.last.request('ExitPlanMode', { plan: '# Plan' });
    const { response } = fixture('command.session.answer.deny').payload;
    await manager.answer({ sessionId: SESSION, requestId, response });
    expect(driver.last.answers[0]!.response).toEqual({
      behavior: 'deny',
      message: '> 1. 加登录接口\n\n还要限制失败次数。',
    });
  });

  it('回答不存在的请求返回 request_not_found', async () => {
    await manager.start(startPayload());
    const error = await rejection(
      manager.answer({ sessionId: SESSION, requestId: 'req_nope', response: { behavior: 'deny', message: 'x' } }),
    );
    expect(error.code).toBe('request_not_found');
  });

  it('同一个请求不能回答两次', async () => {
    await manager.start(startPayload());
    const requestId = driver.last.request('AskUserQuestion', {});
    await manager.answer({ sessionId: SESSION, requestId, response: { behavior: 'allow', updatedInput: {} } });
    const error = await rejection(
      manager.answer({ sessionId: SESSION, requestId, response: { behavior: 'allow', updatedInput: {} } }),
    );
    expect(error.code).toBe('request_not_found');
  });
});

describe('打断', () => {
  it('打断当前回合，进程保留', async () => {
    await manager.start(startPayload());
    await manager.interrupt({ sessionId: SESSION });
    expect(driver.last.interrupts).toBe(1);
    expect(driver.last.stopped).toBe(false);
    await manager.send({ sessionId: SESSION, text: '继续' });
    expect(driver.last.sent.slice(1)).toEqual(['继续']);
  });

  it('被打断时，等待中的请求上报 session.request_cancelled', async () => {
    await manager.start(startPayload());
    const requestId = driver.last.request('AskUserQuestion', {});
    await manager.interrupt({ sessionId: SESSION });
    expect(sent.at(-1)).toMatchObject({
      name: 'session.request_cancelled',
      payload: { requestId, reason: 'interrupted' },
    });
  });

  it('claude 自己撤回请求时只上报一次 request_cancelled', async () => {
    await manager.start(startPayload());
    driver.last.withdrawOnInterrupt = true;
    const requestId = driver.last.request('AskUserQuestion', {});
    await manager.interrupt({ sessionId: SESSION });
    const cancelled = sent.filter((e) => e.name === 'session.request_cancelled');
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]!.payload).toEqual({ requestId, reason: 'interrupted' });
  });

  it('被撤回的请求不能再回答', async () => {
    await manager.start(startPayload());
    const requestId = driver.last.request('AskUserQuestion', {});
    await manager.interrupt({ sessionId: SESSION });
    const error = await rejection(
      manager.answer({ sessionId: SESSION, requestId, response: { behavior: 'allow', updatedInput: {} } }),
    );
    expect(error.code).toBe('request_not_found');
  });

  it('打断不存在的会话返回 session_not_found', async () => {
    const error = await rejection(manager.interrupt({ sessionId: 'ses_nope' }));
    expect(error.code).toBe('session_not_found');
  });
});

describe('停后台任务（v16）', () => {
  it('把 task id 原样交给驱动，进程保留，不产生事件', async () => {
    await manager.start(startPayload());
    const before = sent.length;
    await manager.stopTask({ sessionId: SESSION, taskId: 'bdemo0001' });
    expect(driver.last.stoppedTasks).toEqual(['bdemo0001']);
    expect(driver.last.stopped).toBe(false);
    expect(sent.slice(before)).toEqual([]);
    await manager.send({ sessionId: SESSION, text: '继续' });
    expect(driver.last.sent.slice(1)).toEqual(['继续']);
  });

  it('对不存在的会话、已结束的会话返回 session_not_found', async () => {
    expect((await rejection(manager.stopTask({ sessionId: 'ses_nope', taskId: 'bdemo0001' }))).code).toBe('session_not_found');
    await manager.start(startPayload());
    driver.last.exit(0);
    expect((await rejection(manager.stopTask({ sessionId: SESSION, taskId: 'bdemo0001' }))).code).toBe('session_not_found');
    expect(driver.last.stoppedTasks).toEqual([]);
  });
});

describe('停止', () => {
  it('停止后上报 session.ended，reason 为 stopped', async () => {
    await manager.start(startPayload());
    await manager.stop({ sessionId: SESSION });
    expect(driver.last.stopped).toBe(true);
    await Bun.sleep(10);
    expect(sent.at(-1)).toMatchObject({ name: 'session.ended', payload: { reason: 'stopped', exitCode: 0 } });
  });

  it('停止时等待中的请求上报 request_cancelled', async () => {
    await manager.start(startPayload());
    const requestId = driver.last.request('AskUserQuestion', {});
    await manager.stop({ sessionId: SESSION });
    await Bun.sleep(10);
    expect(sent.at(-2)).toMatchObject({ name: 'session.request_cancelled', payload: { requestId, reason: 'stopped' } });
  });

  it('停止不存在的会话返回 session_not_found', async () => {
    const error = await rejection(manager.stop({ sessionId: 'ses_nope' }));
    expect(error.code).toBe('session_not_found');
  });

  it('Dispatcher 退出时结束所有会话，session.ended 的 reason 为 shutdown，返回时已经上报', async () => {
    await manager.start(startPayload());
    await manager.start(startPayload('session.start.side'));
    await manager.shutdownAll();
    expect(driver.sessions.every((s) => s.stopped)).toBe(true);
    const ended = sent.filter((e) => e.name === 'session.ended').map((e) => e.payload);
    expect(ended).toEqual([
      { reason: 'shutdown', exitCode: 0 },
      { reason: 'shutdown', exitCode: 0 },
    ]);
  });

  it('Dispatcher 退出时等待中的请求上报 request_cancelled，reason 为 shutdown', async () => {
    await manager.start(startPayload());
    const requestId = driver.last.request('AskUserQuestion', {});
    await manager.shutdownAll();
    expect(names().slice(-2)).toEqual(['session.request_cancelled', 'session.ended']);
    expect(sent.at(-2)!.payload).toEqual({ requestId, reason: 'shutdown' });
  });

  it('停止过程中 claude 自己撤回的请求，按停止的原因上报，不是 withdrawn', async () => {
    await manager.start(startPayload());
    driver.last.withdrawOnStop = true;
    const stopped = driver.last.request('AskUserQuestion', {});
    await manager.stop({ sessionId: SESSION });
    await manager.start(startPayload('session.start.side'));
    driver.last.withdrawOnStop = true;
    const shutdown = driver.last.request('AskUserQuestion', {});
    await manager.shutdownAll();
    const cancelled = sent.filter((e) => e.name === 'session.request_cancelled').map((e) => e.payload);
    expect(cancelled).toEqual([
      { requestId: stopped, reason: 'stopped' },
      { requestId: shutdown, reason: 'shutdown' },
    ]);
  });

  it('session.stop 返回时 session.ended 已经上报', async () => {
    await manager.start(startPayload());
    await manager.stop({ sessionId: SESSION });
    expect(sent.at(-1)).toMatchObject({ name: 'session.ended', payload: { reason: 'stopped' } });
  });

  it('启动途中收到停止：等进程起来再停，返回时 session.ended 已经上报；首条消息不再发', async () => {
    const gate = Promise.withResolvers<void>();
    const create = driver.create.bind(driver);
    driver.create = async (...args) => { await gate.promise; return create(...args); };
    const starting = manager.start(startPayload()).then(() => 'started', (error: unknown) => error);
    const stopping = manager.stop({ sessionId: SESSION }).then(() => 'stopped', (error: unknown) => error);
    gate.resolve();
    expect(await stopping).toBe('stopped');
    expect(await starting).toBe('started');
    expect(driver.last.stopped).toBe(true);
    expect(driver.last.sent).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ name: 'session.ended', payload: { reason: 'stopped' } });
  });

  it('启动途中收到停止、启动失败了：停止返回 session_not_found', async () => {
    const gate = Promise.withResolvers<void>();
    driver.create = async () => { await gate.promise; throw new DriverStartError('spawn_failed', 'no claude'); };
    const starting = manager.start(startPayload()).catch((error: unknown) => error);
    const stopping = rejection(manager.stop({ sessionId: SESSION }));
    gate.resolve();
    expect(await starting).toMatchObject({ code: 'spawn_failed' });
    expect((await stopping).code).toBe('session_not_found');
  });

  // The start of a working directory in a protected location waits for its probe before it registers the
  // session; the probe here waits for a file the test writes, so the stop surely comes during it.
  describe('工作目录在受保护的位置，探测途中收到停止', () => {
    let root: string;
    let gate: string;
    let probing: SessionManager;
    let project: string;

    beforeEach(() => {
      // The real path: the temporary directory is behind the /var link, and the locations are compared after links.
      root = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-sm-probe-')));
      project = join(root, 'Documents', 'demo');
      mkdirSync(project, { recursive: true });
      gate = join(root, 'gate');
      const events = new EventLog();
      events.online((event) => sent.push(event));
      const privacy = {
        home: root,
        env: {},
        locations: [{ path: join(root, 'Documents'), label: 'Documents' }],
        // Never reached: the probe ends when the test writes the gate.
        probeMs: 60_000,
        command: () => ['/bin/sh', '-c', 'while [ ! -e "$1" ]; do sleep 0.01; done', 'probe', gate],
      };
      probing = new SessionManager(new DriverRegistry([driver]), events, createLogger('error'), privacy);
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('停止等启动登记了会话再停：返回时 session.ended 已经上报，首条消息不发', async () => {
      const starting = probing.start(startPayload('session.start', { cwd: project })).then(() => 'started', (error: unknown) => error);
      const stopping = probing.stop({ sessionId: SESSION }).then(() => 'stopped', (error: unknown) => error);
      writeFileSync(gate, '');
      expect(await stopping).toBe('stopped');
      expect(await starting).toBe('started');
      expect(driver.sessions).toHaveLength(1);
      expect(driver.last.stopped).toBe(true);
      expect(driver.last.sent).toEqual([]);
      expect(sent.at(-1)).toMatchObject({ name: 'session.ended', payload: { reason: 'stopped' } });
    });

    it('启动在探测之后失败、没有登记：停止返回 session_not_found，什么都不停', async () => {
      driver.create = async () => { throw new DriverStartError('spawn_failed', 'no claude'); };
      const starting = probing.start(startPayload('session.start', { cwd: project })).catch((error: unknown) => error);
      const stopping = rejection(probing.stop({ sessionId: SESSION }));
      writeFileSync(gate, '');
      expect(await starting).toMatchObject({ code: 'spawn_failed' });
      expect((await stopping).code).toBe('session_not_found');
      expect(sent).toEqual([]);
    });
  });
});

// D7: events delivered in the same call stack (the session package running in the Dispatcher) bring commands
// back from inside driver.create, before the SessionManager has the Agent.
describe('启动还没做完时来的命令（D7）', () => {
  const PROMPT = '给项目加上登录接口';
  let react: (event: SessionEvent) => void;
  let own: SessionManager;

  beforeEach(() => {
    react = () => {};
    const events = new EventLog();
    events.online((event) => {
      sent.push(event);
      react(event);
    });
    own = new SessionManager(new DriverRegistry([driver]), events, createLogger('error'));
  });

  /** 'ok', or the code the command was refused with. Taken at once, so no rejection is left unhandled. */
  const outcome = (command: Promise<void>): Promise<string> =>
    command.then(
      () => 'ok',
      (error: unknown) => (error instanceof CommandError ? error.code : String(error)),
    );

  /** Issues the commands from inside the delivery of the first event of that name. */
  function during(name: SessionEvent['name'], commands: (event: SessionEvent) => Promise<void>[]): Promise<string[]> {
    const outcomes = Promise.withResolvers<string[]>();
    react = (event) => {
      if (event.name !== name) return;
      react = () => {};
      void Promise.all(commands(event).map(outcome)).then(outcomes.resolve);
    };
    return outcomes.promise;
  }

  /** The open waits for this gate before the driver does anything. */
  function gateOpen(then?: () => Promise<never>) {
    const gate = Promise.withResolvers<void>();
    const create = driver.create.bind(driver);
    driver.create = async (...args) => {
      await gate.promise;
      return then ? then() : create(...args);
    };
    return gate;
  }

  /** The Agent is there, but taking the initial prompt waits for the gate. */
  function gatePrompt() {
    const gate = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const create = driver.create.bind(driver);
    driver.create = async (...args) => {
      const agent = await create(...args);
      const send = agent.send.bind(agent);
      agent.send = async (text, ...rest) => {
        if (text === PROMPT) {
          reached.resolve();
          await gate.promise;
        }
        return send(text, ...rest);
      };
      return agent;
    };
    return { gate, reached: reached.promise };
  }

  describe('排着的输入', () => {
    it('started 的交付里送来的输入不丢：在初始 prompt 之后，按送来的顺序到 Agent', async () => {
      const outcomes = during('session.started', () => [
        own.send({ sessionId: SESSION, text: '第一条', inputId: '3f2c8a1e-6b7d-4c9a-8e21-5d4f0b9a7c63' }),
        own.send({ sessionId: SESSION, text: '第二条' }),
      ]);
      await own.start(startPayload('session.start', { prompt: PROMPT }));
      expect(await outcomes).toEqual(['ok', 'ok']);
      expect(driver.last.sent).toEqual([PROMPT, '第一条', '第二条']);
      expect(driver.last.sentInputIds[1]).toBe('3f2c8a1e-6b7d-4c9a-8e21-5d4f0b9a7c63');
    });

    it('没有初始 prompt 时，排着的输入是第一条', async () => {
      const outcomes = during('session.started', () => [own.send({ sessionId: SESSION, text: '第一条' })]);
      await own.start(startPayload('session.start', { prompt: undefined }));
      expect(await outcomes).toEqual(['ok']);
      expect(driver.last.sent).toEqual(['第一条']);
    });

    it('Agent 已经起来、初始 prompt 还没交给它时，输入不抢在前面', async () => {
      const { gate, reached } = gatePrompt();
      const starting = own.start(startPayload('session.start', { prompt: PROMPT }));
      await reached;
      const sending = outcome(own.send({ sessionId: SESSION, text: '第一条' }));
      expect(driver.last.sent).toEqual([]);
      gate.resolve();
      await starting;
      expect(await sending).toBe('ok');
      expect(driver.last.sent).toEqual([PROMPT, '第一条']);
    });

    it('compact 和 stopTask 同样等启动做完', async () => {
      const outcomes = during('session.started', () => [
        own.compact({ sessionId: SESSION }),
        own.stopTask({ sessionId: SESSION, taskId: 'bdemo0001' }),
      ]);
      await own.start(startPayload());
      expect(await outcomes).toEqual(['ok', 'ok']);
      expect(driver.last.compacts).toBe(1);
      expect(driver.last.stoppedTasks).toEqual(['bdemo0001']);
    });

    it('还在探工作目录时来的输入，等启动做完再送', async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-sm-d7-')));
      const project = join(root, 'Documents', 'demo');
      mkdirSync(project, { recursive: true });
      const gate = join(root, 'gate');
      const privacy = {
        home: root,
        env: {},
        locations: [{ path: join(root, 'Documents'), label: 'Documents' }],
        // Never reached: the probe ends when the test writes the gate.
        probeMs: 60_000,
        command: () => ['/bin/sh', '-c', 'while [ ! -e "$1" ]; do sleep 0.01; done', 'probe', gate],
      };
      const events = new EventLog();
      events.online((event) => sent.push(event));
      const probing = new SessionManager(
        new DriverRegistry([driver]),
        events,
        createLogger('error'),
        privacy,
      );
      const starting = probing.start(startPayload('session.start', { cwd: project, prompt: PROMPT }));
      const sending = outcome(probing.send({ sessionId: SESSION, text: '第一条' }));
      writeFileSync(gate, '');
      await starting;
      expect(await sending).toBe('ok');
      expect(driver.last.sent).toEqual([PROMPT, '第一条']);
      rmSync(root, { recursive: true, force: true });
    });

    it('初始 prompt 送失败时进程仍归这个会话，排着的输入照常交给它', async () => {
      const create = driver.create.bind(driver);
      driver.create = async (...args) => {
        const agent = await create(...args);
        const send = agent.send.bind(agent);
        agent.send = async (text, ...rest) => {
          if (text === PROMPT) throw new CommandError('send_unknown', 'no receipt');
          return send(text, ...rest);
        };
        return agent;
      };
      const outcomes = during('session.started', () => [own.send({ sessionId: SESSION, text: '第一条' })]);
      expect(await outcome(own.start(startPayload('session.start', { prompt: PROMPT })))).toBe('send_unknown');
      expect(await outcomes).toEqual(['ok']);
      expect(driver.last.sent).toEqual(['第一条']);
    });
  });

  describe('interrupt 和 answer', () => {
    it('started 的交付里来的打断，在初始 prompt 交给 Agent 之后做', async () => {
      let sentBeforeInterrupt: string[] | undefined;
      const create = driver.create.bind(driver);
      driver.create = async (...args) => {
        const agent = await create(...args);
        const interrupt = agent.interrupt.bind(agent);
        agent.interrupt = async () => {
          sentBeforeInterrupt = [...driver.last.sent];
          return interrupt();
        };
        return agent;
      };
      const outcomes = during('session.started', () => [own.interrupt({ sessionId: SESSION })]);
      await own.start(startPayload('session.start', { prompt: PROMPT }));
      expect(await outcomes).toEqual(['ok']);
      expect(sentBeforeInterrupt).toEqual([PROMPT]);
    });

    it('启动途中冒出的请求，在交付它的调用栈里回答也送得到', async () => {
      const response = { behavior: 'allow' as const, updatedInput: {} };
      const create = driver.create.bind(driver);
      driver.create = async (...args) => {
        await create(...args);
        driver.last.request('AskUserQuestion', {});
        return driver.last;
      };
      // The request is delivered before request() returns, so its id comes from the event.
      let requestId = '';
      const outcomes = during('session.request', (event) => {
        requestId = (event.payload as { requestId: string }).requestId;
        return [own.answer({ sessionId: SESSION, requestId, response })];
      });
      await own.start(startPayload());
      expect(await outcomes).toEqual(['ok']);
      expect(driver.last.answers).toEqual([{ requestId, response }]);
    });
  });

  describe('启动途中被停', () => {
    const queued = () => [
      own.send({ sessionId: SESSION, text: '第一条' }),
      own.interrupt({ sessionId: SESSION }),
      own.answer({ sessionId: SESSION, requestId: 'req_x', response: { behavior: 'deny', message: 'x' } }),
      own.compact({ sessionId: SESSION }),
      own.stopTask({ sessionId: SESSION, taskId: 'bdemo0001' }),
    ];
    function nothingReachedTheAgent() {
      expect(driver.last.sent).toEqual([]);
      expect(driver.last.interrupts).toBe(0);
      expect(driver.last.answers).toEqual([]);
      expect(driver.last.compacts).toBe(0);
      expect(driver.last.stoppedTasks).toEqual([]);
    }

    it('session.stop：排着的命令回 session_not_found，什么都不送给 Agent', async () => {
      const gate = gateOpen();
      const starting = outcome(own.start(startPayload('session.start', { prompt: PROMPT })));
      const waiting = Promise.all(queued().map(outcome));
      const stopping = outcome(own.stop({ sessionId: SESSION }));
      gate.resolve();
      expect(await stopping).toBe('ok');
      expect(await starting).toBe('ok');
      expect(await waiting).toEqual(Array(5).fill('session_not_found'));
      nothingReachedTheAgent();
    });

    it('started 的交付里来的 session.stop：进程被停，初始 prompt 不送', async () => {
      const outcomes = during('session.started', () => [own.stop({ sessionId: SESSION })]);
      await own.start(startPayload('session.start', { prompt: PROMPT }));
      expect(await outcomes).toEqual(['ok']);
      expect(driver.last.stopped).toBe(true);
      expect(driver.last.sent).toEqual([]);
      expect(sent.at(-1)).toMatchObject({ name: 'session.ended', payload: { reason: 'stopped' } });
    });

    it('Claude 被暂停：排着的命令回 claude_halted', async () => {
      const gate = gateOpen();
      const starting = outcome(own.start(startPayload('session.start', { prompt: PROMPT })));
      const waiting = Promise.all(queued().map(outcome));
      const halting = own.haltClaude();
      gate.resolve();
      await halting;
      expect(await starting).toBe('claude_halted');
      expect(await waiting).toEqual(Array(5).fill('claude_halted'));
      nothingReachedTheAgent();
    });

    it('Dispatcher 在退出：排着的命令回 shutting_down', async () => {
      const gate = gateOpen();
      const starting = outcome(own.start(startPayload('session.start', { prompt: PROMPT })));
      const waiting = Promise.all(queued().map(outcome));
      const shutdown = own.shutdownAll();
      gate.resolve();
      await shutdown;
      expect(await starting).toBe('shutting_down');
      expect(await waiting).toEqual(Array(5).fill('shutting_down'));
      nothingReachedTheAgent();
    });

    it('初始 prompt 还没交完时被停：排着的输入不送', async () => {
      const { gate, reached } = gatePrompt();
      const starting = outcome(own.start(startPayload('session.start', { prompt: PROMPT })));
      await reached;
      const sending = outcome(own.send({ sessionId: SESSION, text: '第一条' }));
      await own.stop({ sessionId: SESSION });
      gate.resolve();
      await starting;
      expect(await sending).toBe('session_not_found');
      expect(driver.last.sent).toEqual([]);
    });
  });

  describe('启动失败', () => {
    it('排着的命令等到启动失败，回 session_not_found', async () => {
      const gate = gateOpen(async () => {
        throw new DriverStartError('spawn_failed', 'no claude');
      });
      const order: string[] = [];
      const starting = outcome(own.start(startPayload())).then((code) => {
        order.push('start');
        return code;
      });
      const sending = outcome(own.send({ sessionId: SESSION, text: '第一条' })).then((code) => {
        order.push('send');
        return code;
      });
      await Promise.resolve();
      expect(order).toEqual([]);
      gate.resolve();
      expect(await starting).toBe('spawn_failed');
      expect(await sending).toBe('session_not_found');
      expect(order).toEqual(['start', 'send']);
      expect(sent).toEqual([]);
    });

    it('清理没确认、进程仍归这个会话时，排着的输入不送给它，之后还能停', async () => {
      const create = driver.create.bind(driver);
      const gate = gateOpen(async () => {
        const opened = await create(startPayload() as never, () => {});
        throw new DriverStartError('spawn_failed', 'initialization and cleanup failed', undefined, opened);
      });
      const starting = outcome(own.start(startPayload()));
      const sending = outcome(own.send({ sessionId: SESSION, text: '第一条' }));
      gate.resolve();
      expect(await starting).toBe('spawn_failed');
      expect(await sending).toBe('session_not_found');
      expect(driver.last.sent).toEqual([]);
      driver.last.exit(0);
    });
  });
});

it('unknown agent does not reserve a session or its outbox', async () => {
  await expect(manager.start(startPayload('session.start', { agent: 'codex' }))).rejects.toMatchObject({ code: 'agent_not_found' });
  expect(sent).toEqual([]);
  await manager.start(startPayload());
  expect(sent[0]?.seq).toBe(1);
});

it('shutdown waits for opening ownership and closes the newly opened process', async () => {
  const gate = Promise.withResolvers<void>();
  const create = driver.create.bind(driver);
  driver.create = async (...args) => { await gate.promise; return create(...args); };
  const starting = manager.start(startPayload('session.start', { prompt: undefined }));
  const outcome = starting.catch(error => error);
  const shutdown = manager.shutdownAll();
  gate.resolve();
  await shutdown;
  expect(await outcome).toMatchObject({ code: 'shutting_down' });
  expect(driver.last.stopped).toBe(true);
  expect(sent.at(-1)).toMatchObject({ name: 'session.ended', payload: { reason: 'shutdown' } });
});

it('shutdown rejects later starts and never sends the prompt of an in-flight open', async () => {
  const gate = Promise.withResolvers<void>();
  const create = driver.create.bind(driver);
  driver.create = async (...args) => { await gate.promise; return create(...args); };
  const starting = manager.start(startPayload());
  const outcome = starting.catch(error => error);
  const shutdown = manager.shutdownAll();
  const rejected = manager.start(startPayload('session.start.side')).catch(error => error);
  gate.resolve();
  await Promise.allSettled([starting, shutdown]);
  expect(await outcome).toMatchObject({ code: 'shutting_down' });
  expect(await rejected).toMatchObject({ code: 'shutting_down' });
  expect(driver.sessions).toHaveLength(1);
  expect(driver.last.sent).toEqual([]);
  expect(driver.last.stopped).toBe(true);
});

it('a failed stop retains session ownership and prevents replacement', async () => {
  await manager.start(startPayload());
  const stop = driver.last.stop.bind(driver.last);
  driver.last.stop = async () => { throw new Error('cannot close process'); };
  await expect(manager.stop({ sessionId: SESSION })).rejects.toThrow('cannot close');
  await expect(manager.start(startPayload())).rejects.toMatchObject({ code: 'session_exists' });
  expect(sent.filter(event => event.name === 'session.ended')).toEqual([]);
  driver.last.stop = stop;
  await manager.stop({ sessionId: SESSION });
});

it('failed open with unconfirmed cleanup keeps the process owned until a later stop',async()=>{
 const create=driver.create.bind(driver);
 driver.create=async(...args)=>{
  const opened=await create(...args);
  throw new DriverStartError('spawn_failed','initialization and cleanup failed',undefined,opened);
 };
 await expect(manager.start(startPayload())).rejects.toThrow('cleanup failed');
 await expect(manager.start(startPayload())).rejects.toMatchObject({code:'session_exists'});
 await manager.stop({sessionId:SESSION});expect(driver.last.stopped).toBe(true);
});

it('halts Claude only while Codex continues accepting input', async () => {
  const other = new FakeDriver();
  const codex = { agent: 'codex' as const, create: other.create.bind(other), resume: other.resume.bind(other),
    inspect: async () => ({ agent: 'codex' as const, installed: true, authenticated: true, models: [] }),
    version: other.version.bind(other), update: other.update.bind(other) };
  const events = new EventLog();
  events.online(event => sent.push(event));
  manager = new SessionManager(new DriverRegistry([driver, codex]), events, createLogger('error'));
  await manager.start(startPayload());
  await manager.start(startPayload('session.start', { sessionId: 'ses_codex', agent: 'codex' }));
  await manager.haltClaude();
  expect(sent.find(e => e.sessionId === SESSION && e.name === 'session.ended')?.payload).toMatchObject({ reason: 'halted' });
  expect(sent.some(e => e.sessionId === 'ses_codex' && e.name === 'session.ended')).toBe(false);
  await manager.send({ sessionId: 'ses_codex', text: 'continue codex' });
  expect(other.last.sent.at(-1)).toBe('continue codex');
  await manager.shutdownAll();
});

it('a process that was killed is called by the name of its Agent', async () => {
  const other = new FakeDriver();
  const pi = { agent: 'pi' as const, create: other.create.bind(other), resume: other.resume.bind(other),
    inspect: async () => ({ agent: 'pi' as const, installed: true, authenticated: true, models: [] }),
    version: other.version.bind(other), update: other.update.bind(other) };
  const events = new EventLog();
  events.online(event => sent.push(event));
  manager = new SessionManager(new DriverRegistry([driver, pi]), events, createLogger('error'));
  await manager.start(startPayload('session.start', { agent: 'pi' }));
  other.last.exit(null);
  expect(sent.at(-1)?.payload).toMatchObject({ reason: 'failed', error: { message: expect.stringMatching(/^pi exited with signal /) } });
});

it('keeps halt as the end reason when shutdown races with SDK close', async () => {
  await manager.start(startPayload());
  const halted = manager.haltClaude();
  await Promise.all([halted, manager.shutdownAll()]);
  expect(sent.find(e => e.name === 'session.ended')?.payload).toMatchObject({ reason: 'halted' });
});

describe('MCP 服务的主机（v23）', () => {
  const place = { vibenchHome: cwd, serverHost: 'mini.tailnet.ts.net' };
  function withPlace() {
    const events = new EventLog();
    events.online((event) => sent.push(event));
    return new SessionManager(new DriverRegistry([driver]), events, createLogger('error'), undefined, undefined, undefined, place);
  }
  const options = {
    env: { VIBENCH_MCP_TOKEN: 'credential' },
    mcpStrict: true,
    builtinTools: 'none',
    loadSettings: false,
    interactive: false,
    systemPrompt: 'You are a router.',
  };

  it('回环和 Dispatcher 连 Server 用的主机放行，启动选项原样交给驱动', async () => {
    const mcpServers = [
      { name: 'a', url: 'http://127.0.0.1:4620/mcp', bearerTokenEnv: 'VIBENCH_MCP_TOKEN' },
      { name: 'b', url: 'http://localhost:4620/mcp' },
      { name: 'c', url: 'http://[::1]:4620/mcp' },
      { name: 'd', url: 'https://MINI.tailnet.ts.net:4630/mcp/crd_1/worker?name=w-1' },
    ];
    await withPlace().start(startPayload('session.start', { ...options, mcpServers }));
    expect(driver.last.options).toMatchObject({ ...options, mcpServers, permissions: 'full', cwd });
  });

  it.each(['http://api.anthropic.com/mcp', 'http://127.0.0.2:4620/mcp', 'http://mini.tailnet.ts.net.evil.example/mcp', 'http://10.0.0.5:4620/mcp'])(
    '别的主机（%s）拒绝启动，不起进程、不发事件，两种 Agent 都一样',
    async (url) => {
      for (const agent of ['claude', 'codex']) {
        const error = await rejection(withPlace().start(startPayload('session.start', { agent, mcpServers: [{ name: 'x', url }] })));
        expect(error.code).toBe('invalid_command');
        expect(error.message).toContain(url);
      }
      expect(driver.sessions).toEqual([]);
      expect(sent).toEqual([]);
    },
  );

  it('凭据变量不能是 Dispatcher 自己设的 VIBENCH_DEVICE_HOME（会被换成根目录）：拒绝启动，不起进程', async () => {
    const mcpServers = [{ name: 'a', url: 'http://127.0.0.1:4620/mcp', bearerTokenEnv: 'VIBENCH_DEVICE_HOME' }];
    const error = await rejection(
      withPlace().start(startPayload('session.start', { env: { VIBENCH_DEVICE_HOME: '/home' }, mcpServers })),
    );
    expect(error.code).toBe('invalid_command');
    expect(error.message).toContain('VIBENCH_DEVICE_HOME');
    expect(driver.sessions).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('没有给 Server 的主机时只放行回环', async () => {
    await manager.start(startPayload('session.start', { mcpServers: [{ name: 'a', url: 'http://127.0.0.1:1/mcp' }] }));
    const error = await rejection(manager.start(startPayload('session.start', { sessionId: 'ses_2', mcpServers: [{ name: 'a', url: 'https://mini.tailnet.ts.net/mcp' }] })));
    expect(error.code).toBe('invalid_command');
  });
});

describe('MCP 中继（KI-147、KI-148）', () => {
  let relay: McpRelay;
  let upstream: ReturnType<typeof Bun.serve>;
  const reached: string[] = [];
  beforeEach(() => {
    relay = new McpRelay({ log: createLogger('error') });
    reached.length = 0;
    upstream = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (request) => {
        reached.push(new URL(request.url).pathname + new URL(request.url).search);
        const rpc = (await request.json()) as { id: number };
        return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
      },
    });
  });
  afterEach(async () => {
    await relay.stop();
    await upstream.stop(true);
  });
  function withRelay() {
    const events = new EventLog();
    events.online((event) => sent.push(event));
    const place = { vibenchHome: cwd, serverHost: 'mini.tailnet.ts.net', mcpRelay: relay };
    return new SessionManager(new DriverRegistry([driver]), events, createLogger('error'), undefined, undefined, undefined, place);
  }
  const post = (url: string) =>
    fetch(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }).then((response) => response.status);

  it('驱动拿到的是中继在回环上的地址和 Agent 的时限，名字和凭据变量不变；调用转到 Server 给的地址', async () => {
    const original = `http://127.0.0.1:${upstream.port}/mcp/crd_1/worker?role=execute&name=w-1`;
    await withRelay().start(
      startPayload('session.start', { env: { VIBENCH_MCP_TOKEN: 'credential' }, mcpServers: [{ name: 'coordinator', url: original, bearerTokenEnv: 'VIBENCH_MCP_TOKEN' }] }),
    );
    const { mcpServers, mcpToolTimeoutMs } = driver.last.options;
    expect(mcpToolTimeoutMs).toBe(MCP_AGENT_TIMEOUT_MS);
    expect(mcpServers).toHaveLength(1);
    expect(mcpServers![0]).toMatchObject({ name: 'coordinator', bearerTokenEnv: 'VIBENCH_MCP_TOKEN' });
    const relayed = new URL(mcpServers![0]!.url);
    expect(relayed.hostname).toBe('127.0.0.1');
    expect(relayed.pathname.startsWith('/mcp-relay/')).toBe(true);
    expect(await post(mcpServers![0]!.url)).toBe(200);
    expect(reached).toEqual(['/mcp/crd_1/worker?role=execute&name=w-1']);
  });

  it('Agent 自己的时限（mcpCallLimitMs）交给中继', async () => {
    const limits: (number | undefined)[] = [];
    const register = relay.register.bind(relay);
    relay.register = (servers, callLimitMs) => {
      limits.push(callLimitMs);
      return register(servers, callLimitMs);
    };
    const servers = [{ name: 'a', url: `http://127.0.0.1:${upstream.port}/mcp` }];
    await withRelay().start(startPayload('session.start', { mcpServers: servers }));
    driver = Object.assign(new FakeDriver(), { mcpCallLimitMs: 180_000 });
    await withRelay().start(startPayload('session.start', { mcpServers: servers }));
    expect(limits).toEqual([undefined, 180_000]);
    expect(driver.last.options.mcpToolTimeoutMs).toBe(180_000);
  });

  it('会话结束后它的地址不再转发', async () => {
    await withRelay().start(startPayload('session.start', { mcpServers: [{ name: 'a', url: `http://127.0.0.1:${upstream.port}/mcp` }] }));
    const url = driver.last.options.mcpServers![0]!.url;
    driver.last.exit(0);
    expect(await post(url)).toBe(404);
    expect(reached).toEqual([]);
  });

  it('启动失败也收回它的地址', async () => {
    const seen: string[] = [];
    const recording = new McpRelay({ log: createLogger('error') });
    const register = recording.register.bind(recording);
    recording.register = (servers) => {
      const registration = register(servers);
      seen.push(registration.servers[0]!.url);
      return registration;
    };
    relay = recording;
    driver.failNextStart = new DriverStartError('spawn_failed', 'no');
    const error = await rejection(withRelay().start(startPayload('session.start', { mcpServers: [{ name: 'a', url: `http://127.0.0.1:${upstream.port}/mcp` }] })));
    expect(error.code).toBe('spawn_failed');
    expect(seen).toHaveLength(1);
    expect(await post(seen[0]!)).toBe(404);
  });

  it('没有 MCP 服务的会话不经过中继，选项和以前一样', async () => {
    await withRelay().start(startPayload('session.start'));
    expect(driver.last.options.mcpServers).toBeUndefined();
    expect(driver.last.options).not.toHaveProperty('mcpToolTimeoutMs');
  });

  it('主机仍按 Server 给的原地址查：别的主机拒绝启动', async () => {
    const error = await rejection(withRelay().start(startPayload('session.start', { mcpServers: [{ name: 'x', url: 'http://10.0.0.5:4620/mcp' }] })));
    expect(error.code).toBe('invalid_command');
    expect(driver.sessions).toEqual([]);
  });
});

describe('建目录（ensureCwd，v23）', () => {
  // Not resolved: on macOS the temporary directory is behind the link /var, so the home is given through a link.
  // One directory for the whole group, a fresh case directory in it for each test, all removed at the end.
  const group = mkdtempSync(join(tmpdir(), 'vibench-sm-cwd-'));
  afterAll(() => rmSync(group, { recursive: true, force: true }));
  let base: string;
  let home: string;
  let outside: string;
  let place: { vibenchHome: string; serverHost: string };
  let own: SessionManager;
  beforeEach(() => {
    base = mkdtempSync(join(group, 'case-'));
    home = join(base, 'home');
    outside = join(base, 'outside');
    mkdirSync(home);
    mkdirSync(outside);
    place = { vibenchHome: home, serverHost: '127.0.0.1' };
    own = new SessionManager(new DriverRegistry([driver]), online(), createLogger('error'), undefined, undefined, undefined, place);
  });
  function online() {
    const events = new EventLog();
    events.online((event) => sent.push(event));
    return events;
  }
  const start = (dir: string, patch: Record<string, unknown> = {}) => own.start(startPayload('session.start', { cwd: dir, ensureCwd: true, ...patch }));

  it('根目录下还没有的目录在启动前建出来，驱动在里面启动', async () => {
    const dir = join(home, 'coordinators', 'crd_1', 'router');
    await start(dir);
    expect(existsSync(dir)).toBe(true);
    expect(driver.last.options.cwd).toBe(dir);
  });

  it('已经存在的目录不动', async () => {
    const dir = join(home, 'coordinators', 'crd_1', 'router');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'kept'), 'x');
    await start(dir);
    expect(readdirSync(dir)).toEqual(['kept']);
  });

  it('跟着已有的链接走：链接在根目录里面、指向根目录里面的，照样建', async () => {
    mkdirSync(join(home, 'real'));
    symlinkSync(join(home, 'real'), join(home, 'alias'));
    await start(join(home, 'alias', 'router'));
    expect(existsSync(join(home, 'real', 'router'))).toBe(true);
  });

  async function refused(dir: string, created: string[]) {
    const error = await rejection(start(dir));
    expect(error.code).toBe('invalid_command');
    for (const path of created) expect(existsSync(path)).toBe(false);
    expect(driver.sessions).toEqual([]);
    expect(sent).toEqual([]);
  }

  it('根目录外面的拒绝，什么都不建', async () => {
    await refused(join(outside, 'router'), [join(outside, 'router')]);
    await refused(join(home, '..', 'outside', 'router'), [join(outside, 'router')]);
  });

  it('上级是指到根目录外面的链接时拒绝，外面什么都不建', async () => {
    symlinkSync(outside, join(home, 'link'));
    await refused(join(home, 'link', 'router'), [join(outside, 'router')]);
  });

  it('最后一段是指到外面的链接时拒绝', async () => {
    symlinkSync(outside, join(home, 'last'));
    await refused(join(home, 'last'), []);
  });

  it('路径上有断掉的链接时拒绝，链接指的地方不建', async () => {
    symlinkSync(join(outside, 'missing'), join(home, 'broken'));
    await refused(join(home, 'broken', 'router'), [join(outside, 'missing')]);
    await refused(join(home, 'broken'), [join(outside, 'missing')]);
  });

  it('带着 .. 段的路径拒绝，什么都不建：链接/../ 在文件系统里是链接指向处的上一级，不是按名字折叠的那一级', async () => {
    mkdirSync(join(outside, 'deep'));
    symlinkSync(join(outside, 'deep'), join(home, 'hop'));
    // Written out, not through join: join would fold the .. away before the Dispatcher sees it.
    await refused(`${home}/hop/../made`, [join(outside, 'made'), join(home, 'made')]);
    await refused(`${home}/coordinators/../router`, [join(home, 'coordinators'), join(home, 'router')]);
  });

  it.each([false, true])('Codex 做不到的选项在建目录之前就拒绝（恢复：%p），目录和进程都没有', async (resume) => {
    const rpc = new FakeCodex();
    const codex = new SessionManager(new DriverRegistry([new CodexDriver(() => '/codex', rpc.factory)]), online(), createLogger('error'), undefined, undefined, undefined, place);
    const dir = join(home, 'coordinators', 'crd_1', 'router');
    const error = await rejection(
      codex.start(
        startPayload('session.start', {
          agent: 'codex',
          cwd: dir,
          ensureCwd: true,
          builtinTools: 'read_bash_write',
          claudeRuntime: undefined,
          ...(resume ? { resume: { agent: 'codex', agentSessionId: 'thread-1' } } : {}),
        }),
      ),
    );
    expect(error.code).toBe('capability_unavailable');
    expect(existsSync(join(home, 'coordinators'))).toBe(false);
    expect(rpc.handlers).toBeUndefined();
    expect(rpc.calls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('根目录本身不行', async () => {
    await refused(home, []);
    await refused(`${home}/`, []);
  });

  it('不带 ensureCwd 时照旧：目录不在就是 path_not_found，不建', async () => {
    const dir = join(home, 'coordinators', 'crd_1', 'router');
    const error = await rejection(start(dir, { ensureCwd: undefined }));
    expect(error.code).toBe('path_not_found');
    expect(existsSync(join(home, 'coordinators'))).toBe(false);
  });

  it('不知道根目录的 SessionManager 不建目录', async () => {
    const error = await rejection(manager.start(startPayload('session.start', { cwd: join(home, 'x'), ensureCwd: true })));
    expect(error.code).toBe('invalid_command');
    expect(existsSync(join(home, 'x'))).toBe(false);
  });
});

describe('会话的进程（v18）', () => {
  it('驱动报了进程号之后，运行表里有它，登记交给 claim；进程退出后从运行表里去掉', async () => {
    const claims: [number, string, string][] = [];
    const events = new EventLog();
    events.online(() => {});
    const own = new SessionManager(new DriverRegistry([driver]), events, createLogger('error'), undefined, undefined,
      (pid, agent, sessionId) => claims.push([pid, agent, sessionId]));
    await own.start(startPayload());
    expect(own.runningProcesses()).toEqual(new Map());
    driver.last.emit({ type: 'spawned', pid: 4321 });
    expect(own.runningProcesses()).toEqual(new Map([[4321, SESSION]]));
    expect(claims).toEqual([[4321, 'claude', SESSION]]);
    driver.last.exit(0);
    expect(own.runningProcesses()).toEqual(new Map());
  });
});
