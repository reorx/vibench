import { it, expect, vi } from '@vibench/test-kit';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync } from 'node:fs';
import { removeAfter, startTestServer } from './support/harness.ts';
import { callManagement, commandSchema } from '../src/relay/rpc.ts';
import { Sampler } from '@vibench/perf';
import { loadConfig } from '../src/config.ts';

function dirs() {
  const root = removeAfter(mkdtempSync(join(tmpdir(), 'pr-')));
  return { relayStateDir: join(root, 'relay'), perfDir: join(root, 'perf') };
}
it('owner 接受 5 到 120 秒的整数，默认 30 秒，关闭采样仍能看对象种类', async () => {
  for (const seconds of [4, 121, 6.5, '20'])
    expect(commandSchema.safeParse({ command: 'perf_record', seconds }).success).toBe(false);
  expect(commandSchema.parse({ command: 'perf_record' })).toEqual({ command: 'perf_record', seconds: 30 });
  const { relayStateDir, perfDir } = dirs();
  const config = loadConfig({ VIBENCH_PERF_SAMPLER: 'off', VIBENCH_DISPATCHER_SECRET: 'secret' });
  expect(config.perfSampler).toBe(false);
  await startTestServer({ relayStateDir, perfDir, perfSampler: false });
  await expect(callManagement(relayStateDir, { command: 'perf_record', seconds: 5 })).rejects.toThrow(
    'sampler_unavailable',
  );
  const snapshot = (await callManagement(relayStateDir, { command: 'perf_memory' })) as {
    objects: Record<string, number>;
  };
  expect(snapshot.objects.Object).toBeGreaterThan(0);
  expect(Object.values(snapshot.objects).every((v) => typeof v === 'number')).toBe(true);
});

it('录制时管理命令仍畅通，再录立即拒绝，文件留在服务端', async () => {
  const settings = dirs();
  const server = await startTestServer(settings);
  const entered = Promise.withResolvers<void>(),
    complete = Promise.withResolvers<void>();
  const spy = vi.spyOn(Sampler.prototype, 'record').mockImplementation(async () => {
    entered.resolve();
    await complete.promise;
    return { profile: { nodes: [], startTime: 0, endTime: 50 }, stack: [['busy', 'main', 20, 90]] };
  });
  const record = () => callManagement(settings.relayStateDir, { command: 'perf_record', seconds: 30 });
  try {
    const r = record();
    await entered.promise;
    expect(await callManagement(settings.relayStateDir, { command: 'get_user' })).toHaveProperty('username');
    await expect(record()).rejects.toThrow('recording_busy');
    server.runtime.db.$client.prepare('SELECT ? AS value').get('secret');
    complete.resolve();
    const data = (await r) as { file: string; sql: unknown[] };
    expect(data).not.toHaveProperty('profile');
    expect(data.file).toMatch(/^record-\d+\.cpuprofile$/);
    expect(data.sql.length).toBeGreaterThan(0);
    expect(data).toHaveProperty('operations', expect.arrayContaining([expect.objectContaining({ name: 'unknown' })]));
    expect(JSON.stringify(data)).not.toContain('secret');
    expect(JSON.parse(readFileSync(join(settings.perfDir, data.file), 'utf8')).endTime).toBe(50);
  } finally {
    complete.resolve();
    spy.mockRestore();
  }
});

it('停机时取消录制，不等 120 秒也不再接新录制', async () => {
  const server = await startTestServer(dirs());
  const perf = server.runtime.perf!;
  const pending = perf.record(120).catch((e) => e.message);
  await server.close();
  expect(await pending).toBe('closing');
  await expect(perf.record(5)).rejects.toThrow('closing');
});
