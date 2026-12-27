import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { relaunchServer } from '../src/server.ts';
import { Stack } from '../src/stack.ts';

// `stack server start --installed <version>`: the Server as an installed one, which writes to coordinator.yaml files
// below the HOME of the device it has. That must be the run's own.

vi.mock('../src/server.ts', async (original) => ({ ...(await original<object>()), relaunchServer: vi.fn() }));

const roots: string[] = [];
afterEach(() => {
  vi.mocked(relaunchServer).mockClear();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function stopped(homes: (root: string) => (string | null)[]) {
  const root = mkdtempSync(join(tmpdir(), 'vibench-stack-installed-'));
  roots.push(root);
  const db = new DatabaseSync(join(root, 'server.sqlite'));
  db.exec('CREATE TABLE devices (id TEXT PRIMARY KEY, home TEXT)');
  const add = db.prepare('INSERT INTO devices VALUES (?, ?)');
  homes(root).forEach((home, i) => add.run(`dsp_${i}`, home));
  db.close();
  const env: Record<string, string> = { VIBENCH_PORT: '1' };
  const stack = Object.assign(Object.create(Stack.prototype), {
    run: { root },
    server: { child: { running: false, pid: 1 }, env },
    log: vi.fn(),
    save: vi.fn(),
  }) as Stack;
  return { stack, env };
}

it('设备的 HOME 是这次运行的 agent-home：带着版本启动；下次不写就又不带', async () => {
  const { stack, env } = stopped((root) => [join(root, 'agent-home')]);
  await stack.startServer('1.6.0');
  expect(env).toEqual({ VIBENCH_PORT: '1', VIBENCH_VERSION: '1.6.0' });
  await stack.startServer();
  expect(env).toEqual({ VIBENCH_PORT: '1' });
  expect(relaunchServer).toHaveBeenCalledTimes(2);
});

it.each<[string, (root: string) => (string | null)[]]>([
  ['是用户自己的', () => [homedir()]],
  ['有一台不是', (root) => [join(root, 'agent-home'), homedir()]],
  ['没有报过', () => [null]],
  ['还没有设备连过', () => []],
])('设备的 HOME %s：拒绝，不启动', async (_what, homes) => {
  const { stack, env } = stopped(homes);
  await expect(stack.startServer('1.6.0')).rejects.toThrow('agent-home');
  expect(relaunchServer).not.toHaveBeenCalled();
  expect(env).toEqual({ VIBENCH_PORT: '1' });
});
