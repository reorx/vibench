import { expect, it } from '@vibench/test-kit';
import type { Profiler } from 'node:inspector';
import { Sampler } from '../src/index.ts';

function profile(at: number): Profiler.Profile {
  const frame = (id: number, functionName: string, url: string) => ({
    id,
    callFrame: { functionName, url, scriptId: '1', lineNumber: 8, columnNumber: 0 },
  });
  return {
    startTime: at * 1000,
    endTime: (at + 3000) * 1000,
    nodes: [
      { ...frame(1, '(root)', ''), children: [2, 3, 4] },
      frame(2, 'earlier', 'file:///Users/private/a.ts'),
      frame(3, 'busy', 'file:///Users/private/b.ts'),
      frame(4, 'private', 'file:///Users/private/node_modules/lib/secrets.js'),
    ],
    samples: [2, 2, 2, 3, 3, 4],
    timeDeltas: [10, 20, 30, 2200000, 400000, 100000],
  };
}

it('编译后的程序没有文件扩展名，仍然能定位函数', async () => {
  const p = profile(0);
  p.nodes[2]!.callFrame.url = 'file:///$bunfs/root/vibench';
  const sampler = new Sampler({
    continuous: true,
    open: async () => ({
      async start() {},
      async stop() {
        return p;
      },
      disconnect() {},
    }),
  });
  await sampler.start();
  expect(await sampler.check(1200)).toEqual([['busy', 'vibench', 9, 100]]);
  await sampler.close();
});

function setup(continuous = true) {
  let now = 0,
    starts = 0,
    stops = 0,
    closed = 0;
  const ready = Promise.withResolvers<void>(),
    done = Promise.withResolvers<void>();
  const sampler = new Sampler({
    continuous,
    now: () => now,
    open: async () => ({
      async start() {
        starts++;
      },
      async stop() {
        stops++;
        return profile(now);
      },
      disconnect() {
        closed++;
      },
    }),
    delay: async (ms, signal) => {
      expect(ms).toBe(30000);
      ready.resolve();
      signal.addEventListener('abort', () => done.resolve(), { once: true });
      await done.promise;
    },
  });
  return {
    sampler,
    ready: ready.promise,
    finish: done.resolve,
    advance: (ms: number) => (now += ms),
    counts: () => [starts, stops, closed],
  };
}

it('到十秒才换窗口，跨边界的长停顿先取最近样本，不带用户目录', async () => {
  const x = setup();
  await x.sampler.start();
  x.advance(9999);
  await x.sampler.check(999);
  expect(x.counts()).toEqual([1, 0, 0]);
  x.advance(1);
  await x.sampler.check();
  expect(x.counts()).toEqual([2, 1, 0]);
  x.advance(11000);
  expect(await x.sampler.check(1000)).toEqual([['busy', 'b.ts', 9, 100]]);
  await x.sampler.close();
  expect(x.counts()).toEqual([3, 3, 1]);
});

it('手动录制独占，停顿时保留两段，录完接着常开', async () => {
  const x = setup();
  await x.sampler.start();
  const recording = x.sampler.record(30);
  await expect(x.sampler.record(30)).rejects.toThrow('recording_busy');
  await x.ready;
  x.advance(14000);
  await x.sampler.check();
  expect(await x.sampler.check(1000)).toEqual([['busy', 'b.ts', 9, 100]]);
  x.advance(16000);
  x.finish();
  const { profile, stack } = await recording;
  expect(profile.vibenchRecordingSeconds).toBe(30);
  expect(profile.endTime - profile.startTime).toBe(19000000);
  expect(stack[0]).toEqual(['earlier', 'a.ts', 9, 60]);
  expect(JSON.stringify(profile)).not.toContain('private');
  expect(profile.samples).toHaveLength(12);
  expect(profile.nodes.filter((n) => n.callFrame.functionName === '(root)')).toHaveLength(1);
  expect(profile.samples?.every((id) => profile.nodes.some((n) => n.id === id))).toBe(true);
  expect(await x.sampler.check(1000)).toHaveLength(1);
  await x.sampler.close();
});

it('按需录制时不常开，关机立即取消并且晚到的回调不重开', async () => {
  const x = setup(false);
  await x.sampler.start();
  await x.sampler.check(1500);
  expect(x.counts()).toEqual([0, 0, 0]);
  const result = x.sampler.record(30).catch((e) => e.message);
  await x.ready;
  await x.sampler.close();
  expect(await result).toBe('closing');
  expect(x.counts()).toEqual([1, 1, 1]);
  await expect(x.sampler.record(30)).rejects.toThrow('closing');
});

it('停机前已开始取栈，晚到的样本仍可用，采样不会重开', async () => {
  const entered = Promise.withResolvers<void>(),
    late = Promise.withResolvers<Profiler.Profile>();
  let starts = 0,
    disconnected = 0;
  const sampler = new Sampler({
    continuous: true,
    open: async () => ({
      async start() {
        starts++;
      },
      async stop() {
        entered.resolve();
        return late.promise;
      },
      disconnect() {
        disconnected++;
      },
    }),
  });
  await sampler.start();
  const result = sampler.check(1300);
  await entered.promise;
  const closed = sampler.close();
  late.resolve(profile(0));
  expect(await result).toEqual([['busy', 'b.ts', 9, 100]]);
  await closed;
  expect([starts, disconnected]).toEqual([1, 1]);
});

it('不可用时停顿仍能记，手动录制明确报告不可用', async () => {
  const sampler = new Sampler({
    continuous: true,
    open: async () => {
      throw Error('/private');
    },
  });
  await sampler.start();
  expect(await sampler.check(1200)).toBeNull();
  await expect(sampler.record(30)).rejects.toThrow('sampler_unavailable');
  await sampler.close();
});
