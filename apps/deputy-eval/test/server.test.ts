// The local service answers its own name only, and only reads.
import { expect, it, onTestFinished } from '@vibench/test-kit';
import { importBundle } from '../src/import/bundle.ts';
import { allowedHost, serve } from '../src/server.ts';
import { oneRun, tempStore } from './support.ts';

it('answers a read under its own names, and nothing else', async () => {
  const db = tempStore();
  importBundle(db, oneRun([{ key: 'c#Q1' }]));
  const server = serve(db, 0);
  onTestFinished(() => server.stop(true));
  expect(server.hostname).toBe('127.0.0.1');
  const at = `http://127.0.0.1:${server.port}`;
  const status = async (path: string, init?: RequestInit) => (await fetch(at + path, init)).status;
  expect(await status('/api/runs')).toBe(200);
  expect(await status('/api/runs', { headers: { host: `evil.example:${server.port}` } })).toBe(403);
  expect(await status('/api/runs', { method: 'POST' })).toBe(405);
  expect(await status('/api/none')).toBe(404);
  expect(await status('/api/question')).toBe(404);
  expect(await status('/api/question?key=c%23Q9')).toBe(404);
  expect(await status('/constructor')).toBe(404);
});

it('knows its names with the port it listens on', () => {
  expect(allowedHost('127.0.0.1:4640', 4640)).toBe(true);
  expect(allowedHost('localhost:4640', 4640)).toBe(true);
  expect(allowedHost('deputy-eval.vibench-dev.localhost', 4640)).toBe(true);
  for (const host of ['127.0.0.1:4641', 'evil.example', '127.0.0.1.evil.example:4640', null])
    expect(allowedHost(host, 4640)).toBe(false);
});
