import { expect, it } from '@vibench/test-kit';
import fc from 'fast-check';
import { type StallLine, StallWatch } from '../src/stalls.ts';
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

it('停顿只算两次查看之间的实际读盘和等待 CPU 的时间，计数器不可用时留空', () => {
  let reading = { cpuMs: 200, pageReads: 2, diskBytes: 1_000_000, runnableMs: 300 } as {
    cpuMs: number;
    pageReads: number;
    diskBytes: number | null;
    runnableMs: number | null;
  };
  const { stalls, pass, lines } = watch(() => reading);
  pass(400);
  reading = { cpuMs: 300, pageReads: 5, diskBytes: 4_200_000, runnableMs: 550 };
  stalls.check();
  expect(lines[0]).toMatchObject({ cpuMs: 100, pageReads: 3, diskReadMb: 3.2, coreWaitMs: 150 });
  pass(400);
  reading = { cpuMs: 320, pageReads: 6, diskBytes: null, runnableMs: null };
  stalls.check();
  expect(lines[1]).toMatchObject({ cpuMs: 20, pageReads: 1, diskReadMb: null, coreWaitMs: null });
});

const work = (line: StallLine | undefined) => line?.work.map(({ name, ms, count }) => [name, ms, count]);

it('定时器晚到 250 毫秒以上记一行，写明停了多久、谁跑了多久；没超过不记', () => {
  const { stalls, lines, pass } = watch();
  stalls.run('tick sessions', () => pass(300));
  pass(49);
  stalls.check();
  expect(lines).toEqual([]);

  stalls.run('tick coordinators', () => pass(200));
  stalls.run('tick notices', () => pass(20));
  stalls.run('tick coordinators', () => pass(100));
  pass(30);
  stalls.check();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ ms: 250, unnamedMs: 30, open: [] });
  expect(work(lines[0])).toEqual([
    ['tick coordinators', 300, 2],
    ['tick notices', 20, 1],
  ]);

  // The next look starts from nothing.
  pass(100);
  stalls.check();
  expect(lines).toHaveLength(1);
});

it('里层有名字的工作不重复算进外层，抛错的也算', () => {
  const { stalls, lines, pass } = watch();
  stalls.run('POST /api/coordinators/:id/messages', () => {
    pass(1000);
    expect(() =>
      stalls.run('push coordinator.updated', () => {
        pass(400);
        throw new Error('x');
      }),
    ).toThrow('x');
    pass(600);
  });
  stalls.check();
  expect(work(lines[0])).toEqual([
    ['POST /api/coordinators/:id/messages', 1600, 1],
    ['push coordinator.updated', 400, 1],
  ]);
  expect(lines[0]).toMatchObject({ ms: 1900, unnamedMs: 0 });
});

it('等过别的东西的请求只算上一次准时之后的时间；没做完的列在 open', () => {
  const { stalls, lines, pass } = watch();
  let route = '';
  const waited = stalls.begin(() => route);
  stalls.begin('mcp submit_artifact');
  for (let i = 0; i < 50; i++) {
    pass(100);
    stalls.check();
  }
  route = 'POST /api/coordinators/:id/questions/:group/answer';
  pass(6600);
  waited();
  waited();
  stalls.check();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ ms: 6500, unnamedMs: 0, open: ['mcp submit_artifact'] });
  expect(work(lines[0])).toEqual([[route, 6600, 1]]);
});

it('任意嵌套和先后：各项的时间加上没名字的，正好是两次查看之间的时间', () => {
  type Step = { ms: number; name: string; inner: Step[] };
  const { step } = fc.letrec<{ step: Step }>((tie) => ({
    step: fc.record({
      ms: fc.integer({ min: 0, max: 500 }),
      name: fc.constantFrom('a', 'b', 'c'),
      inner: fc.oneof({ maxDepth: 3 }, fc.constant<Step[]>([]), fc.array(tie('step'), { maxLength: 3 })),
    }),
  }));
  fc.assert(
    fc.property(fc.array(step, { maxLength: 6 }), fc.integer({ min: 350, max: 900 }), (steps, idle) => {
      const { stalls, lines, pass } = watch();
      const own = new Map<string, number>();
      let total = 0;
      const go = ({ ms, name, inner }: Step) =>
        stalls.run(name, () => {
          pass(ms);
          total += ms;
          own.set(name, (own.get(name) ?? 0) + ms);
          inner.forEach(go);
        });
      steps.forEach(go);
      pass(idle);
      stalls.check();
      expect(lines[0]!.ms).toBe(total + idle - 100);
      expect(lines[0]!.unnamedMs).toBe(idle);
      for (const [name, ms] of own) expect(lines[0]!.work.find((w) => w.name === name)?.ms ?? 0).toBe(ms);
    }),
    { seed: 84, numRuns: 200 },
  );
});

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
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_status', arguments: {} } }),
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
