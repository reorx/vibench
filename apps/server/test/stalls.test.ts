import { expect, it } from '@vibench/test-kit';
import { type StallLine, StallWatch } from '@vibench/perf';
import { coordinatorProject, started } from './support/coordinator.ts';
import { loadFixture } from './support/fixtures.ts';
import { startTestServer } from './support/harness.ts';
import { waitFor } from './support/wait.ts';

/** A watch whose time moves only when a test says so. */
function watch(usage?: ConstructorParameters<typeof StallWatch>[2]) {
  let time = 1000;
  const lines: StallLine[] = [];
  const logger = {
    info() {},
    error() {},
    warn: (message: string, fields?: Record<string, unknown>) => {
      if (message === 'main thread stalled') lines.push(fields as unknown as StallLine);
    },
  };
  const stalls = new StallWatch(logger, () => time, usage);
  return { stalls, lines, logger, pass: (ms: number) => void (time += ms) };
}

it('真实的 Server 里，请求、工具、推送、每秒的检查和设备的帧都有名字，不带 ID 和正文', async () => {
  const { stalls, lines, logger, pass } = watch();
  const flushes: (() => void)[] = [];
  const server = await startTestServer({}, undefined, {
    stalls,
    logger,
    coordinatorPushSchedule: (flush) => {
      flushes.push(flush);
      return () => {};
    },
    agentSessions: { tickMs: 5 },
  });
  const { host, coordinators, dispatcher, project, user } = await coordinatorProject(server);
  const { runtime, api } = server;
  const id = await host.create(project.id, user);
  coordinators.say(id, 'open the Router');
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);

  /** The next call of target[key] takes 500 ms: the line names it, whichever look comes first. */
  async function expectNamed(target: object, key: string, name: string, act: () => unknown = () => {}) {
    const calls = target as Record<string, (...args: unknown[]) => unknown>;
    const original = calls[key]!;
    lines.length = 0;
    calls[key] = (...args) => {
      calls[key] = original;
      pass(500);
      return original.apply(target, args);
    };
    await act();
    const line = await waitFor(() => {
      stalls.check();
      return lines.find(({ work }) => work.some(({ ms }) => ms >= 500));
    }, `a stall of ${name}`);
    expect(line.work.map((w) => w.name)).toEqual([name]);
  }

  await expectNamed(runtime.coordinator, 'thread', 'GET /api/coordinators/:id/thread', () =>
    api.get(`/api/coordinators/${id}/thread?limit=7`),
  );
  await expectNamed(coordinators, 'mcp', 'mcp read_status', () =>
    fetch(`${server.url}/mcp/${id}/router`, {
      method: 'POST',
      headers: { authorization: `Bearer ${runtime.agentSessions.sessions.credentialOf(router)}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'read_status', arguments: {} },
      }),
    }),
  );
  // A name that is not one could be anything the agent wrote.
  await expectNamed(coordinators, 'mcp', 'mcp unknown', () =>
    fetch(`${server.url}/mcp/${id}/router`, {
      method: 'POST',
      headers: { authorization: `Bearer ${runtime.agentSessions.sessions.credentialOf(router)}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'My Secret 1' } }),
    }),
  );
  await expectNamed(runtime.coordinator, 'updated', 'push coordinator.updated', () => {
    coordinators.say(id, 'again');
    for (const flush of flushes.splice(0)) flush();
  });
  await expectNamed(runtime.agentSessions.sessions, 'tick', 'tick sessions');
  await expectNamed(runtime.reportRewriter, 'tick', 'tick work report');
  await expectNamed(coordinators, 'tick', 'tick coordinators');
  await expectNamed(runtime.coordinatorNotices, 'tick', 'tick notices');
  await expectNamed(runtime.monitor, 'recordState', 'frame monitor.state', () =>
    dispatcher.send(loadFixture('monitor.state')),
  );
});
