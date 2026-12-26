import { startedBy } from './support/engine.ts';
import { crdWorkerSessions } from '@vibench/coordinator';
import { claude } from '@vibench/sessions/testing';
import { eq } from 'drizzle-orm';
import { coordinatorProject, started } from './support/coordinator.ts';
import { describe, expect, it } from '@vibench/test-kit';
import type { Hello, MonitoredProcess, MonitorStateMessage } from '@vibench/protocol';
import type { Device, DeviceMonitor, MonitorHistory } from '@vibench/http';
import { deviceSamples, sessions } from '../src/db/schema.ts';
import { withFacts } from '../src/domain/issue-sessions/facts.ts';
import { loadFixture } from './support/fixtures.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { type TestServer, createIssue, createProject, startSession, startTestServer, waitFor } from './support/harness.ts';
import { settles, startsWhenOnDevice } from './support/engine.ts';
import { stopsSessions, turnEnds } from './support/queue.ts';

// The device page's processes, summary and charts (kb/plans/2026-11-15-idle-reclaim-and-process-monitor/
// process-monitor.md, 测试与验证). The dispatcher's sample is monitor.state; which process is a session's,
// working or idle, or belongs to no session is the server's call.

const deviceId = loadFixture<Hello>('hello').dispatcher.id;
const MINUTE = 60_000;
const GB = 1024 ** 3;

const MACHINE: MonitorStateMessage['machine'] = {
  cpuCount: 10,
  load1: 2.5,
  load5: 2,
  load15: 1.5,
  memTotalBytes: 32 * GB,
  memUsedBytes: 28 * GB,
  memPressure: 'normal',
  diskTotalBytes: 1000 * GB,
  diskFreeBytes: 400 * GB,
};

let nextPid = 50_000;
function group(changes: Partial<MonitoredProcess> = {}): MonitoredProcess {
  return {
    pid: ++nextPid,
    startedAt: '2026-11-15T09:00:00.000Z',
    agent: 'claude',
    held: true,
    leaderAlive: true,
    members: 3,
    rssBytes: 300_000_000,
    cpuPercent: 4.5,
    command: 'claude --output-format stream-json',
    ...changes,
  };
}

function state(processes: MonitoredProcess[], machine = MACHINE): MonitorStateMessage {
  return {
    kind: 'monitor.state',
    at: new Date().toISOString(),
    dispatcher: { pid: 4242, startedAt: '2026-11-15T08:00:00.000Z', rssBytes: 90_000_000 },
    machine,
    processes,
  };
}

async function monitorOf(s: TestServer): Promise<DeviceMonitor | null> {
  const response = await s.api.get<{ monitor: DeviceMonitor | null }>(`/api/devices/${deviceId}/monitor`);
  expect(response.status).toBe(200);
  return response.body.monitor;
}

async function sample(s: TestServer, dispatcher: { send(message: unknown): void }, processes: MonitoredProcess[]) {
  const before = s.runtime.monitor.received(deviceId);
  dispatcher.send(state(processes));
  await waitFor(() => s.runtime.monitor.received(deviceId) > before || undefined, 'monitor.state');
}

let projects = 0;
/** One more running session on the same device, in a project of its own: a second main-branch issue of one project waits. */
async function another(s: TestServer, dispatcher: FakeDispatcher) {
  const project = await createProject(s, `/Users/me/Code/other-${++projects}`);
  const issue = await startedBy(s, createIssue(s, project.id, { start: true }));
  const sessionId: string = issue.run.session.id;
  await dispatcher.waitForAck(sessionId, 1);
  return { dispatcher, project, issue, sessionId };
}

/** The session as the engine keeps it: the old module's row, or what the device's replica says. */
const factsOfSession = (s: TestServer, sessionId: string) =>
  withFacts(s.runtime.db, s.runtime.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!);

/** The session's process ends: it is not alive any more. At work, a session that went away comes back by itself on the device engine: its turn ends first. */
async function stopped(dispatcher: FakeDispatcher, sessionId: string) {
  await turnEnds(dispatcher, sessionId);
  const event = dispatcher.emit('event.session.ended.stopped', { sessionId });
  await dispatcher.waitForAck(sessionId, event.seq);
}

async function device(s: TestServer): Promise<Device> {
  return (await s.api.get<{ device: Device }>(`/api/devices/${deviceId}`)).body.device;
}

describe('进程清单', () => {
  it('还没收到采样：monitor 是 null，Device.processes 是 null', async () => {
    const s = await startTestServer();
    await s.connectDispatcher();
    expect(await monitorOf(s)).toBeNull();
    expect((await device(s)).processes).toBeNull();
  });

  it('采样联到会话、Issue 和项目：活着的会话一行，按内存从大到小，带工作中或空闲了多久、在等什么', async () => {
    const s = await startTestServer();
    const working = await startSession(s);
    const idle = await another(s, working.dispatcher);
    await turnEnds(idle.dispatcher, idle.sessionId);
    settles(s, idle.dispatcher);
    await waitFor(() => factsOfSession(s, idle.sessionId).idleSince ?? undefined, 'the session quiet');
    const small = group({ sessionId: working.sessionId, rssBytes: 100_000_000 });
    const large = group({ sessionId: idle.sessionId, rssBytes: 500_000_000, agent: 'claude', cpuPercent: null });
    await sample(s, working.dispatcher, [small, large]);

    const monitor = (await monitorOf(s))!;
    expect(monitor).toMatchObject({
      stale: false,
      dispatcher: { rssBytes: 90_000_000, startedAt: '2026-11-15T08:00:00.000Z' },
      machine: {
        cpuCount: 10,
        load1: 2.5,
        memTotalBytes: 32 * GB,
        memUsedBytes: 28 * GB,
        memPressure: 'normal',
        diskFreeBytes: 400 * GB,
      },
      unattributed: [],
    });
    expect(monitor.processes.map((row) => row.pid)).toEqual([large.pid, small.pid]);
    const idleRow = factsOfSession(s, idle.sessionId);
    expect(monitor.processes[0]).toEqual({
      pid: large.pid,
      startedAt: large.startedAt,
      agent: 'claude',
      members: 3,
      rssBytes: 500_000_000,
      cpuPercent: null,
      command: null,
      commandSince: null,
      session: {
        id: idle.sessionId,
        name: idleRow.name,
        issueId: idle.issue.id,
        issueNumber: idle.issue.number,
        issueTitle: idle.issue.title,
        projectId: idle.project.id,
        projectName: idle.project.name,
      },
      state: 'idle',
      idleSince: idleRow.idleSince,
      waitingFor: 'reply',
    });
    expect(idleRow.idleSince).not.toBeNull();
    expect(monitor.processes[1]).toMatchObject({ pid: small.pid, state: 'working', idleSince: null, waitingFor: null });
    expect((await device(s)).processes).toEqual({ count: 2, rssBytes: 600_000_000, unattributed: 0 });
    expect((await s.api.get<{ devices: Device[] }>('/api/devices')).body.devices[0]!.processes).toEqual({
      count: 2,
      rssBytes: 600_000_000,
      unattributed: 0,
    });
  });

  it('带上最占 CPU 的命令和它的启动时间；都闲着是 null，旧设备不报这两项也是 null', async () => {
    const s = await startTestServer();
    const { dispatcher, sessionId } = await startSession(s);
    const busy = { busyCommand: 'bun test --isolate', busyStartedAt: '2026-11-15T09:55:00.000Z' };
    const seen = async (changes: Partial<MonitoredProcess>) => {
      await sample(s, dispatcher, [group({ sessionId, ...changes })]);
      const { command, commandSince } = (await monitorOf(s))!.processes[0]!;
      return { command, commandSince };
    };
    expect(await seen(busy)).toEqual({ command: busy.busyCommand, commandSince: busy.busyStartedAt });
    expect(await seen({ busyCommand: null, busyStartedAt: null })).toEqual({ command: null, commandSince: null });
    expect(await seen({})).toEqual({ command: null, commandSince: null });
  });

  it('断线后保留最后一份，连同在跑的命令，stale 为 true', async () => {
    const s = await startTestServer();
    const { dispatcher, sessionId } = await startSession(s);
    const busy = { busyCommand: 'bun test --isolate', busyStartedAt: '2026-11-15T09:55:00.000Z' };
    await sample(s, dispatcher, [group({ sessionId, ...busy })]);
    await dispatcher.close();
    await waitFor(async () => (await monitorOf(s))?.stale || undefined, 'stale monitor');
    expect((await monitorOf(s))!.processes).toMatchObject([
      { command: busy.busyCommand, commandSince: busy.busyStartedAt },
    ]);
  });
});

describe('Coordinator 的进程归属', () => {
  it('列出活着的 Router 和 Worker，拒绝释放或结束，进程残留后可结束', async () => {
    const s = await startTestServer({}, undefined, { agentSessions: { tickMs: 0 } });
    s.clock.freeze();
    // The 10 s advance below stays inside this minute: the history's last 5-minute point averages the minute
    // rows in it, and a router-only row from the minute before would pull it under 600 MB.
    s.clock.advance(MINUTE - (s.clock.now().getTime() % MINUTE));
    const { host, coordinators, user, project, dispatcher } = await coordinatorProject(s);
    const id = await host.create(project.id, user);
    coordinators.say(id, 'Open a Worker');
    const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
    await started(dispatcher, router);
    await dispatcher.waitForCommand('session.send');
    const routerGroup = group({ sessionId: router, rssBytes: 400_000_000 });
    await sample(s, dispatcher, [routerGroup]);
    expect((await monitorOf(s))?.processes).toMatchObject([
      { coordinator: { id, title: null, who: 'router', sessionId: router } },
    ]);

    const caller = { coordinatorId: id, sessionId: router };
    expect(coordinators.callTool(caller, 'write_status', {
      title: 'Example', goal: 'Verify ownership', summary: 'Router is running', next: 'Ask the Worker',
    }).ok).toBe(true);
    expect(coordinators.callTool(caller, 'open_worker', { name: 'builder', message: 'Begin' }).ok).toBe(true);
    const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
    await started(dispatcher, worker);
    const input = (await dispatcher.waitForCommand('session.send', 1)).payload.inputId!;
    const last = claude.turn({ inputs: [input], reply: 'Ready' })
      .map((event) => dispatcher.emitMessage(worker, event.payload.message as Record<string, unknown>)).at(-1)!;
    await dispatcher.waitForAck(worker, last.seq);
    s.clock.advance(10_000);
    // The session's timer runs on the device (step 11); the server sees what it wrote in its copy.
    dispatcher.tick(s.clock.now());
    const quietSince = await waitFor(() => s.runtime.agentSessions.sessions.get(worker)?.quietSince ?? undefined, 'quiet');
    expect(quietSince).toEqual(expect.any(String));
    const workerGroup = group({ sessionId: worker, rssBytes: 200_000_000 });
    await sample(s, dispatcher, [routerGroup, workerGroup]);

    const monitor = await monitorOf(s);
    expect(monitor).toMatchObject({ processes: [
      { pid: routerGroup.pid, coordinator: { id, title: 'Example', who: 'router', sessionId: router }, state: 'working', idleSince: null, waitingFor: null },
      { pid: workerGroup.pid, coordinator: { id, title: 'Example', who: 'builder', sessionId: worker }, state: 'idle', idleSince: quietSince, waitingFor: null },
    ], unattributed: [] });
    expect(monitor?.processes.every((process) => !('session' in process))).toBe(true);
    expect((await device(s)).processes).toEqual({ count: 2, rssBytes: 600_000_000, unattributed: 0 });
    expect((await s.api.get<MonitorHistory>(`/api/devices/${deviceId}/monitor/history?range=24h`)).body.points.at(-1)
      ?.agentRssBytes).toBe(600_000_000);

    for (const process of [routerGroup, workerGroup]) {
      const end = `/api/devices/${deviceId}/processes/${process.pid}/end`;
      expect(await s.api.post(`/api/sessions/${process.sessionId}/release`)).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
      expect(await s.api.post(end, { startedAt: process.startedAt })).toMatchObject({ status: 409, body: { error: { code: 'process_not_unattributed' } } });
    }
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(dispatcher.commandsNamed('sessions.stop')).toHaveLength(0);
    expect(dispatcher.commandsNamed('process.end')).toHaveLength(0);

    const ended = dispatcher.emit('event.session.ended.stopped', { sessionId: router });
    await dispatcher.waitForAck(router, ended.seq);
    // An as_ session that says it belongs to a Coordinator but has no matching role falls back to unattributed.
    s.runtime.db.delete(crdWorkerSessions).where(eq(crdWorkerSessions.sessionId, worker)).run();
    await sample(s, dispatcher, [{ ...routerGroup, held: false }, workerGroup]);
    expect(await monitorOf(s)).toMatchObject({ processes: [], unattributed: [
      { pid: routerGroup.pid, reason: 'session_not_alive' }, { pid: workerGroup.pid, reason: 'session_not_alive' },
    ] });
    expect((await s.api.post(`/api/devices/${deviceId}/processes/${routerGroup.pid}/end`, { startedAt: routerGroup.startedAt })).status).toBe(204);
    expect(dispatcher.commandsNamed('process.end').map(({ payload }) => payload)).toEqual([
      { pid: routerGroup.pid, startedAt: routerGroup.startedAt },
    ]);
  });

  it('只保留 Router 当前持有的组，已退出组长的旧组可单独结束', async () => {
    const s = await startTestServer({}, undefined, { agentSessions: { tickMs: 0 } });
    const { host, coordinators, user, project, dispatcher } = await coordinatorProject(s);
    const id = await host.create(project.id, user);
    coordinators.say(id, 'Start the Router');
    const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
    await started(dispatcher, router);
    await dispatcher.waitForCommand('session.send');

    const current = group({ sessionId: router, startedAt: '2026-11-15T10:00:00.000Z' });
    const previous = group({ sessionId: router, held: false, leaderAlive: false });
    await sample(s, dispatcher, [current, previous]);
    const monitor = await monitorOf(s);
    const end = (pid: number, startedAt: string) =>
      s.api.post(`/api/devices/${deviceId}/processes/${pid}/end`, { startedAt });
    const currentEnd = await end(current.pid, current.startedAt);
    const wrongTime = await end(previous.pid, current.startedAt);
    const previousEnd = await end(previous.pid, previous.startedAt);

    expect({ monitor, currentEnd, wrongTime, previousEnd }).toMatchObject({
      monitor: {
        processes: [{ pid: current.pid, coordinator: { id, who: 'router', sessionId: router } }],
        unattributed: [{ pid: previous.pid, startedAt: previous.startedAt, reason: 'leftover' }],
      },
      currentEnd: { status: 409, body: { error: { code: 'process_not_unattributed' } } },
      wrongTime: { status: 409, body: { error: { code: 'process_not_unattributed' } } },
      previousEnd: { status: 204 },
    });
    expect(dispatcher.commandsNamed('process.end').map(({ payload }) => payload)).toEqual([
      { pid: previous.pid, startedAt: previous.startedAt },
    ]);
    expect(dispatcher.commandsNamed('session.stop')).toEqual([]);
    expect(dispatcher.commandsNamed('sessions.stop')).toEqual([]);
    expect(await monitorOf(s)).toMatchObject({ processes: [{ pid: current.pid }], unattributed: [] });
    expect((await device(s)).processes).toEqual({ count: 1, rssBytes: current.rssBytes, unattributed: 0 });
  });
});

describe('Router 读到的进程行', () => {
  it('取最近一份采样里这条会话的组：没有采样就没有这一行，残留的旧组不算，断线后照样说采样是多久以前的', async () => {
    const s = await startTestServer({}, undefined, { agentSessions: { tickMs: 0 } });
    s.clock.freeze();
    const { host, coordinators, user, project, dispatcher } = await coordinatorProject(s);
    const id = await host.create(project.id, user);
    coordinators.say(id, 'Open a Worker');
    const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
    await started(dispatcher, router);
    await dispatcher.waitForCommand('session.send');
    const caller = { coordinatorId: id, sessionId: router };
    expect(coordinators.callTool(caller, 'open_worker', { name: 'builder', message: 'Begin' }).ok).toBe(true);
    const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
    await started(dispatcher, worker);
    const read = () => {
      const answer = coordinators.callTool(caller, 'read', { id: 'builder' });
      expect(answer.ok).toBe(true);
      return (answer as { text: string }).text.split('\n').filter((line) => line.startsWith('Process:'));
    };
    expect(read()).toEqual([]);

    const others = [group({ sessionId: router }), group({ sessionId: worker, held: false, leaderAlive: false, members: 1 })];
    await sample(s, dispatcher, others.slice(0, 1));
    expect(read()).toEqual([]);
    const current = group({ sessionId: worker, startedAt: '2026-11-15T10:00:00.000Z', rssBytes: 512 * 1024 ** 2 });
    await sample(s, dispatcher, [...others, current]);
    s.clock.advance(12_000);
    const line = (ago: string) => [`Process: pid ${current.pid} · 3 processes · CPU 4.5% · memory 512 MB (sampled ${ago} ago)`];
    expect(read()).toEqual(line('12 seconds'));
    s.runtime.monitor.disconnect(deviceId);
    s.clock.advance(5 * MINUTE);
    expect(read()).toEqual(line('5 minutes'));
  });
});

describe('不属于任何会话的进程', () => {
  it('会话已经不是活着的、没有会话的、组长不在又没人握着的、会话活着但不是它握着的：都进未归属，带原因', async () => {
    const s = await startTestServer();
    const live = await startSession(s);
    const ended = await another(s, live.dispatcher);
    await stopped(live.dispatcher, ended.sessionId);
    const notAlive = group({ sessionId: ended.sessionId, rssBytes: 40 });
    const probe = group({ held: false, leaderAlive: false, rssBytes: 30, command: 'sleep 300' });
    const exited = group({ sessionId: live.sessionId, held: false, leaderAlive: false, rssBytes: 20 });
    const stray = group({ sessionId: live.sessionId, held: false, leaderAlive: true, rssBytes: 10 });
    const held = group({ sessionId: live.sessionId, rssBytes: 100 });
    await sample(s, live.dispatcher, [notAlive, probe, exited, stray, held]);

    const monitor = (await monitorOf(s))!;
    expect(monitor.processes.map((row) => row.pid)).toEqual([held.pid]);
    expect(monitor.unattributed.map((row) => [row.pid, row.reason])).toEqual([
      [notAlive.pid, 'session_not_alive'],
      [probe.pid, 'leftover'],
      [exited.pid, 'leftover'],
      [stray.pid, 'leftover'],
    ]);
    expect(monitor.unattributed[1]).toEqual({
      pid: probe.pid,
      startedAt: probe.startedAt,
      agent: 'claude',
      members: 3,
      rssBytes: 30,
      command: 'sleep 300',
      reason: 'leftover',
    });
    expect((await device(s)).processes).toEqual({ count: 1, rssBytes: 100, unattributed: 4 });
  });

  // Review rl-p6-rev9 B5: both by the group's identity (process.end); the session of a held one is not stopped (its
  // requests, inputs and recovery stay: the device stops the process alone, apps/dispatcher process-end.test.ts).
  it('结束：Dispatcher 还握着的和没人握着的都按进程组发 process.end，不停会话；结束后这一行马上消失', async () => {
    const s = await startTestServer();
    const live = await startSession(s);
    const ended = await another(s, live.dispatcher);
    await stopped(live.dispatcher, ended.sessionId);
    const heldByDispatcher = group({ sessionId: ended.sessionId });
    const nobodys = group({ held: false, leaderAlive: false });
    await sample(s, live.dispatcher, [heldByDispatcher, nobodys]);
    const end = (pid: number, startedAt: string) =>
      s.api.post(`/api/devices/${deviceId}/processes/${pid}/end`, { startedAt });

    const stops = live.dispatcher.commandsNamed('sessions.stop').length;
    expect((await end(heldByDispatcher.pid, heldByDispatcher.startedAt)).status).toBe(204);
    expect((await end(nobodys.pid, nobodys.startedAt)).status).toBe(204);
    expect(live.dispatcher.commands.filter((c) => c.name === 'process.end').map((c) => c.payload)).toEqual([
      { pid: heldByDispatcher.pid, startedAt: heldByDispatcher.startedAt },
      { pid: nobodys.pid, startedAt: nobodys.startedAt },
    ]);
    expect(live.dispatcher.commandsNamed('sessions.stop')).toHaveLength(stops);
    expect((await monitorOf(s))!.unattributed).toEqual([]);
  });

  it('已经不在未归属里（启动时间对不上、是活着的会话的）：409 process_not_unattributed；Dispatcher 说已经没了也算结束', async () => {
    const s = await startTestServer();
    const live = await startSession(s);
    const own = group({ sessionId: live.sessionId });
    const nobodys = group({ held: false, leaderAlive: false });
    await sample(s, live.dispatcher, [own, nobodys]);
    const end = (pid: number, startedAt: string) =>
      s.api.post(`/api/devices/${deviceId}/processes/${pid}/end`, { startedAt });

    expect(await end(own.pid, own.startedAt)).toMatchObject({
      status: 409,
      body: { error: { code: 'process_not_unattributed' } },
    });
    expect(await end(nobodys.pid, '2026-01-01T00:00:00.000Z')).toMatchObject({
      status: 409,
      body: { error: { code: 'process_not_unattributed' } },
    });
    expect(live.dispatcher.commands.some((c) => c.name === 'process.end')).toBe(false);
    live.dispatcher.replyWith('process.end', 'result.process.end.process-not-found');
    expect((await end(nobodys.pid, nobodys.startedAt)).status).toBe(204);
    expect((await end(nobodys.pid, nobodys.startedAt)).status).toBe(409);
  });

  it('Dispatcher 说它还握着：409 process_not_unattributed', async () => {
    const s = await startTestServer();
    const { dispatcher } = await startSession(s);
    const nobodys = group({ held: false, leaderAlive: false });
    await sample(s, dispatcher, [nobodys]);
    dispatcher.replyWith('process.end', 'result.process.end.process-held');
    const response = await s.api.post(`/api/devices/${deviceId}/processes/${nobodys.pid}/end`, {
      startedAt: nobodys.startedAt,
    });
    expect(response).toMatchObject({ status: 409, body: { error: { code: 'process_not_unattributed' } } });
  });

  it('设备离线：dispatcher_offline，不发命令', async () => {
    const s = await startTestServer();
    const { dispatcher } = await startSession(s);
    const nobodys = group({ held: false, leaderAlive: false });
    await sample(s, dispatcher, [nobodys]);
    await dispatcher.close();
    await waitFor(async () => (await monitorOf(s))?.stale || undefined, 'stale monitor');
    const response = await s.api.post(`/api/devices/${deviceId}/processes/${nobodys.pid}/end`, {
      startedAt: nobodys.startedAt,
    });
    expect(response).toMatchObject({ status: 503, body: { error: { code: 'dispatcher_offline' } } });
  });
});

describe('组长刚退出、Dispatcher 还握着的会话', () => {
  // The Agent exited (or crashed); its driver is ending what is left of its group and reports the end
  // seconds later. Until then the group is still the session's: ending it from here would stop the
  // session and turn its own end (exited, failed) into stopped.
  it('会话还活着：算这条会话的，在清单里；结束它是 409 process_not_unattributed，不发 session.stop', async () => {
    const s = await startTestServer();
    const live = await startSession(s);
    const ending = group({ sessionId: live.sessionId, held: true, leaderAlive: false });
    await sample(s, live.dispatcher, [ending]);
    const monitor = (await monitorOf(s))!;
    expect(monitor.processes.map((row) => row.pid)).toEqual([ending.pid]);
    expect(monitor.unattributed).toEqual([]);
    const response = await s.api.post(`/api/devices/${deviceId}/processes/${ending.pid}/end`, { startedAt: ending.startedAt });
    expect(response).toMatchObject({ status: 409, body: { error: { code: 'process_not_unattributed' } } });
    expect(live.dispatcher.commands.some((c) => c.name === 'session.stop' || c.name === 'sessions.stop' || c.name === 'process.end')).toBe(false);
  });
});

describe('启动和恢复途中的会话', () => {
  // From session.start until started the session is `starting`, which is alive: the dispatcher records
  // the group as soon as the Agent is spawned and may report it, and it must not be offered for ending.
  it('新会话的 session.start 还没有回执：进程组在清单里，不在未归属里', async () => {
    const s = await startTestServer();
    const dispatcher = await s.connectDispatcher();
    const release = dispatcher.hold('session.start');
    const project = await createProject(s);
    const creating = createIssue(s, project.id, { start: true });
    const { payload } = await dispatcher.waitForCommand('session.start');
    await waitFor(() => factsOfSession(s, payload.sessionId).status === 'starting' || undefined, 'the session starting');
    await sample(s, dispatcher, [group({ sessionId: payload.sessionId })]);
    const monitor = (await monitorOf(s))!;
    expect(monitor.processes.map((row) => row.session?.id)).toEqual([payload.sessionId]);
    expect(monitor.unattributed).toEqual([]);
    release();
    await startsWhenOnDevice(s, dispatcher, payload.sessionId);
    await creating;
  });

  it('释放后回复、恢复的 session.start 还没有回执：同样在清单里', async () => {
    const s = await startTestServer();
    const { dispatcher, sessionId } = await startSession(s);
    stopsSessions(dispatcher);
    await turnEnds(dispatcher, sessionId);
    expect((await s.api.post(`/api/sessions/${sessionId}/release`)).status).toBe(204);
    const release = dispatcher.hold('session.start');
    const resuming = s.api.post(`/api/sessions/${sessionId}/resume`, { text: '继续' });
    await dispatcher.waitForCommand('session.start', 1);
    await waitFor(() => factsOfSession(s, sessionId).status === 'starting' || undefined, 'the session starting');
    await sample(s, dispatcher, [group({ sessionId })]);
    const monitor = (await monitorOf(s))!;
    expect(monitor.processes.map((row) => row.session?.id)).toEqual([sessionId]);
    expect(monitor.unattributed).toEqual([]);
    release();
    await startsWhenOnDevice(s, dispatcher, sessionId);
    await resuming;
  });
});

describe('手动释放', () => {
  it('空闲的会话：释放成功，会话成暂停连接，清单里马上没有这一行', async () => {
    const s = await startTestServer();
    const { dispatcher, sessionId } = await startSession(s);
    stopsSessions(dispatcher);
    await turnEnds(dispatcher, sessionId);
    await sample(s, dispatcher, [group({ sessionId })]);
    expect((await s.api.post(`/api/sessions/${sessionId}/release`)).status).toBe(204);
    expect((await monitorOf(s))!.processes).toEqual([]);
    expect(dispatcher.commands.filter((c) => c.name === 'session.stop')).toHaveLength(1);
    // 204: the device took it. That the process is gone it says on its own, a moment later.
    await waitFor(() => factsOfSession(s, sessionId).status === 'interrupted' || undefined, 'the session paused');
    expect((await monitorOf(s))!.processes).toEqual([]);
  });

  it('工作中的会话：409 session_not_idle，不发 session.stop', async () => {
    const s = await startTestServer();
    const { dispatcher, sessionId } = await startSession(s);
    await sample(s, dispatcher, [group({ sessionId })]);
    const response = await s.api.post(`/api/sessions/${sessionId}/release`);
    expect(response).toMatchObject({ status: 409, body: { error: { code: 'session_not_idle' } } });
    expect(dispatcher.commands.some((c) => c.name === 'session.stop')).toBe(false);
    expect((await monitorOf(s))!.processes).toHaveLength(1);
  });
});

describe('历史', () => {
  /** Samples written straight into the directory, at the server's clock. */
  async function history(s: TestServer, range: '24h' | '7d'): Promise<MonitorHistory> {
    const response = await s.api.get<MonitorHistory>(`/api/devices/${deviceId}/monitor/history?range=${range}`);
    expect(response.status).toBe(200);
    return response.body;
  }

  async function serve() {
    const s = await startTestServer();
    const live = await startSession(s);
    s.clock.freeze();
    // The start of a five-minute bucket and of a thirty-minute one.
    const start = Math.ceil(s.clock.now().getTime() / (30 * MINUTE)) * 30 * MINUTE;
    s.clock.advance(start - s.clock.now().getTime());
    const at = (minutes: number, processes: MonitoredProcess[], load1 = 1) => {
      s.clock.advance(start + minutes * MINUTE - s.clock.now().getTime());
      s.runtime.monitor.recordState(deviceId, state(processes, { ...MACHINE, load1 }));
    };
    return { s, live, start, at };
  }

  it('每分钟一行，同一分钟后一份覆盖前一份；按会话的工作状态记三类数量和清单的合计内存', async () => {
    const { s, live, start, at } = await serve();
    at(0, [group({ sessionId: live.sessionId, rssBytes: 100 })], 1);
    at(
      0.5,
      [group({ sessionId: live.sessionId, rssBytes: 200 }), group({ held: false, leaderAlive: false, rssBytes: 7 })],
      3,
    );
    const rows = s.runtime.db.select().from(deviceSamples).all();
    expect(rows).toEqual([
      {
        deviceId,
        at: new Date(start).toISOString(),
        working: 1,
        idle: 0,
        unattributed: 1,
        agentRssBytes: 200,
        load1: 3,
        cpuCount: 10,
        memUsedBytes: 28 * GB,
        memTotalBytes: 32 * GB,
      },
    ]);
  });

  it('24 小时按 5 分钟一桶、7 天按 30 分钟一桶：数量取最大，负载和内存取平均；没有数据的桶不出现', async () => {
    const { s, live, start, at } = await serve();
    const one = [group({ sessionId: live.sessionId, rssBytes: 100 })];
    const two = [...one, group({ sessionId: live.sessionId, rssBytes: 300 })];
    at(0, one, 1);
    at(1, two, 3);
    at(2, one, 2);
    at(16, one, 4);
    const day = await history(s, '24h');
    expect(day.bucketMs).toBe(5 * MINUTE);
    expect(day.points).toEqual([
      {
        at: new Date(start).toISOString(),
        working: 2,
        idle: 0,
        unattributed: 0,
        agentRssBytes: 200,
        load1: 2,
        cpuCount: 10,
      },
      {
        at: new Date(start + 15 * MINUTE).toISOString(),
        working: 1,
        idle: 0,
        unattributed: 0,
        agentRssBytes: 100,
        load1: 4,
        cpuCount: 10,
      },
    ]);
    const week = await history(s, '7d');
    expect(week.bucketMs).toBe(30 * MINUTE);
    expect(week.points).toEqual([
      {
        at: new Date(start).toISOString(),
        working: 2,
        idle: 0,
        unattributed: 0,
        agentRssBytes: 175,
        load1: 2.5,
        cpuCount: 10,
      },
    ]);
  });

  it('两分钟以上没有采样的一段是断口；24 小时以外的行不在 24 小时里', async () => {
    const { s, live, start, at } = await serve();
    const one = [group({ sessionId: live.sessionId })];
    at(0, one);
    at(1, one);
    at(4, one);
    at(5, one);
    const day = await history(s, '24h');
    expect(day.gaps).toEqual([
      { from: new Date(start + 2 * MINUTE).toISOString(), to: new Date(start + 4 * MINUTE).toISOString() },
    ]);
    s.clock.advance(25 * 60 * MINUTE);
    expect((await history(s, '24h')).points).toEqual([]);
    expect((await history(s, '7d')).points).toHaveLength(1);
  });

  it('超过 7 天的行被删掉；移除设备时它的行一起删', async () => {
    const { s, live, at } = await serve();
    at(0, [group({ sessionId: live.sessionId })]);
    at(60, [group({ sessionId: live.sessionId })]);
    s.clock.advance(7 * 24 * 60 * MINUTE - 30 * MINUTE);
    expect(s.runtime.monitor.purge()).toBe(1);
    expect(s.runtime.db.select().from(deviceSamples).all()).toHaveLength(1);
    s.runtime.monitor.remove(deviceId);
    expect(s.runtime.db.select().from(deviceSamples).all()).toHaveLength(0);
    expect(s.runtime.monitor.view(deviceId)).toBeNull();
  });

  it('range 只认 24h 和 7d', async () => {
    const { s } = await serve();
    expect((await s.api.get(`/api/devices/${deviceId}/monitor/history?range=1h`)).status).toBe(400);
  });
});
