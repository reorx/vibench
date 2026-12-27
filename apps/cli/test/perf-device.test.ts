import { expect, it } from 'bun:test';
import { perf, deviceError } from '../src/perf/index.ts';
import { recordingText } from '../src/perf/record.ts';
import { compareObjects } from '../src/perf/memory.ts';
import type { MinuteRecord } from '../../../packages/perf/src/types.ts';

it('设备录制没有 Server 查询一节，对象只和设备基线比较', async () => {
  const text = recordingText({ file: 'device-record-1798200000000.cpuprofile', stack: [['busy', 'device.ts', 1, 99]] });
  expect(text).toContain('logs/perf/device-record-1798200000000.cpuprofile');
  expect(text).not.toContain('查询');
  const row = { kind: 'minute', source: 'server', at: 1000, objects: { Object: 15 } } as unknown as MinuteRecord;
  const result = compareObjects(
    { Object: 12 },
    [row, { ...row, at: 999, source: 'device', objects: { Object: 10 } }],
    86401000,
    'device',
  );
  expect(result.types).toEqual([{ name: 'Object', count: 12, delta: 2 }]);
  for (const args of [
    ['slow', '--device'],
    ['memory', '--seconds', '10', '--device'],
    ['record', '--device', 'other', 'extra'],
  ])
    await expect(perf(args)).rejects.toThrow('vibench perf');
});

it('设备提示写出设备和接下来能做什么', () => {
  for (const device of [true, 'dsp_studio'] as const) {
    for (const problem of [
      'dispatcher_offline',
      'dispatcher_disconnected',
      'command_timeout',
      'sampler_unavailable',
      'closing',
    ]) {
      const text = deviceError(device, problem)!;
      expect(text).toContain(device === true ? '本机设备' : '设备「dsp_studio」');
      expect(text).toContain('请');
    }
  }
});
