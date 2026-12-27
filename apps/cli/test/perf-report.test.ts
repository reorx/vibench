import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PerfFiles, Sampler } from '../../../packages/perf/src/index.ts';
import { aggregate } from '../src/perf/index.ts';
import { render } from '../src/perf/report.ts';
import { readCaptures } from '../src/perf/captures.ts';

it('新旧录制只展示安全摘要，录制秒数与实际覆盖分开，并与采样器一致', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'report-'));
  const now = 1798258479000;
  const files = new PerfFiles({
    dir,
    owner: 'device',
    maxBytes: 50000000,
    now: () => now,
    onError: (e) => {
      throw e;
    },
  });
  const sampler = new Sampler({
    continuous: false,
    delay: async () => {},
    open: async () => ({
      async start() {},
      disconnect() {},
      async stop() {
        const frame = {
          functionName: 'work',
          url: '/Users/private/work.ts',
          scriptId: '1',
          lineNumber: 15,
          columnNumber: 0,
        };
        return {
          startTime: 1000,
          endTime: 27681000,
          nodes: [
            { id: 1, callFrame: { ...frame, url: '' }, children: [2] },
            { id: 2, callFrame: frame },
          ],
          samples: [2],
          timeDeltas: [1000],
        };
      },
    }),
  });
  try {
    const { profile, stack } = await sampler.record(30);
    const file = await files.writeProfile(profile);
    await files.writeProfile({ ...profile, vibenchRecordingSeconds: undefined });
    await files.writeMemory({ Object: 10 });
    await files.writeMemory({ Object: 15, Function: 2 });
    writeFileSync(join(dir, 'record-' + now + '.cpuprofile'), '{');
    symlinkSync(join(dir, file), join(dir, 'record-' + (now + 3) + '.cpuprofile'));
    const captures = await readCaptures(dir, now, now + 4);
    expect(captures).toHaveLength(4);
    const data = aggregate([], [], now, now + 4, undefined, captures);
    expect(data.recordings).toHaveLength(2);
    expect(data.recordings[1]).toMatchObject({ source: '设备', seconds: 30, coverageMs: 27680, stack });
    expect(data.recordings[0]?.seconds).toBeUndefined();
    expect(data.objects).toContainEqual({ name: '设备 · Object', count: 15, delta: 5 });
    const limited = aggregate([], [], now, now + 1, undefined, captures);
    expect(limited.recordings).toHaveLength(1);
    expect(limited.objects).toEqual([{ name: '设备 · Object', count: 10, delta: null }]);
    const html = render([data]);
    expect(html).not.toContain('/Users/');
    expect(html).not.toContain(file);
    expect(html).toContain('录制时长未记录');
    expect(html).toContain('样本覆盖');
    expect(html).toContain('设备启动');
  } finally {
    await sampler.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
