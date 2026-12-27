import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from '@vibench/test-kit';
import type { Hello } from '@vibench/protocol';
import { loadFixture } from './support/fixtures.ts';
import { callManagement, commandSchema } from '../src/relay/rpc.ts';
import { readRecords } from '@vibench/perf';
import { removeAfter, startTestServer } from './support/harness.ts';

it('假设备执行两秒，路上五毫秒；旧答复不猜执行时间，失败也能计时', async () => {
  let now = Date.now();
  const perfDir = removeAfter(mkdtempSync(join(tmpdir(), 'device-perf-')));
  const server = await startTestServer({ perfDir }, undefined, { perfNow: () => now });
  const device = await server.connectDispatcher();
  for (const tookMs of [2000, undefined, 9000, 0]) {
    device.on('perf.memory', () => {
      now += 2005;
      const base = { kind: 'result', name: 'perf.memory', tookMs };
      return tookMs === 0
        ? { ...base, ok: false, error: { code: 'internal_error', message: 'test' } }
        : { ...base, ok: true, payload: { objects: {} } };
    });
    const op = server.runtime.perf!.recorder.begin('work', 'tick sessions');
    const result = await op.run(() => server.runtime.gateway.sendCommand('dsp_macmini', 'perf.memory', {}));
    const row = op.end();
    expect(result).toEqual(
      tookMs === 0
        ? { ok: false, error: { code: 'internal_error', message: 'test' } }
        : { ok: true, payload: { objects: {} } },
    );
    const own = Math.min(2005, tookMs ?? 2005);
    expect(row.spans).toContainEqual(['device', 0, own, -1, 'perf.memory']);
    expect(row.spans.filter((s) => s[0] === 'road')).toEqual(
      own === 2005 ? [] : [['road', own, 2005 - own, -1, 'perf.memory']],
    );
  }
  await server.close();
  expect(await readRecords(perfDir)).toContainEqual(
    expect.objectContaining({ kind: 'work', name: 'hello', spans: [['hello', 0, expect.any(Number), -1]] }),
  );
});

it('owner 只将 --device 转给本机设备，等待录制不挡内存命令，失败不转发原文', async () => {
  const root = removeAfter(mkdtempSync(join(tmpdir(), 'device-owner-')));
  const relayStateDir = join(root, 'relay');
  const server = await startTestServer({ relayStateDir, perfDir: join(root, 'perf'), perfSampler: false });
  const memory = () => callManagement(relayStateDir, { command: 'perf_memory', device: true });
  await expect(memory()).rejects.toThrow('dispatcher_offline');
  expect(commandSchema.safeParse({ command: 'perf_record', device: ' ' }).success).toBe(false);
  const device = await server.connectDispatcher();
  await expect(callManagement(relayStateDir, { command: 'perf_memory', device: 'dsp_offline' })).rejects.toThrow(
    'dispatcher_offline',
  );
  const other = await server.connectDispatcher({
    hello: { dispatcher: { ...loadFixture<Hello>('hello').dispatcher, id: 'dsp_other' } },
  });
  other.on('perf.memory', () => ({
    kind: 'result',
    name: 'perf.memory',
    ok: true,
    payload: { objects: { Object: 42 } },
  }));
  expect(await callManagement(relayStateDir, { command: 'perf_memory', device: 'dsp_other' })).toEqual({
    objects: { Object: 42 },
  });
  const release = device.hold('perf.record');
  const payload = { file: 'device-record-1798200000000.cpuprofile', stack: [['busy', 'device.ts', 1, 90]] };

  device.on('perf.memory', () => ({
    kind: 'result',
    ok: true,
    name: 'perf.memory',
    payload: { objects: { Object: 15 } },
  }));
  const record = () => callManagement(relayStateDir, { command: 'perf_record', seconds: 30, device: true });
  const pending = record();
  try {
    expect((await device.waitForCommand('perf.record')).payload.seconds).toBe(30);
    expect(await memory()).toEqual({ objects: { Object: 15 } });
  } finally {
    release({ kind: 'result', ok: true, name: 'perf.record', payload });
  }
  expect(await pending).toEqual(payload);
  for (const [code, expected] of [
    ['shutting_down', 'closing'],
    ['capability_unavailable', 'sampler_unavailable'],
  ] as const) {
    device.on('perf.record', () => ({
      kind: 'result',
      name: 'perf.record',
      ok: false,
      error: { code, message: 'private path' },
    }));
    await expect(record()).rejects.toThrow(expected);
  }
  for (const message of ['recording_busy', 'private path']) {
    device.on('perf.record', () => ({
      kind: 'result',
      ok: false,
      name: 'perf.record',
      error: { code: 'internal_error', message },
    }));
    await expect(record()).rejects.toThrow(message === 'recording_busy' ? message : 'internal_error');
  }
});

it('超时后的录制回执不结算下一条命令', async () => {
  const server = await startTestServer();
  const device = await server.connectDispatcher();
  const release = device.hold('perf.record');
  const send = (timeout: number) =>
    server.runtime.gateway.sendCommand('dsp_macmini', 'perf.record', { seconds: 5 }, timeout);
  const expired = send(0);
  await device.waitForCommand('perf.record');
  expect(await expired).toMatchObject({ ok: false, error: { code: 'command_timeout' } });
  const pending = send(5000);
  await device.waitForCommand('perf.record', 1);
  device.on('perf.record', () => ({
    kind: 'result',
    ok: false,
    name: 'perf.record',
    error: { code: 'internal_error', message: 'recording_busy' },
  }));
  release('result.perf.record', 1);
  expect(await pending).toMatchObject({ ok: false, error: { message: 'recording_busy' } });
});
