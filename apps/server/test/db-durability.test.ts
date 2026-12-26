import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from '@vibench/test-kit';
import { openReadOnly as openForCoordinatorInspect } from '../src/cli/coordinator-inspect.ts';
import { openReadOnly as openForDevToLive } from '../src/cli/dev-to-live.ts';
import { openReadOnly as openForSessionInspect } from '../src/cli/session-inspect.ts';
import { openDatabase } from '../src/db/client.ts';
import { clearDeviceToken } from '../src/db/tools.ts';

// Two things Bun's node:sqlite does differently (server-on-bun M3, M4): in WAL mode its default synchronous is
// NORMAL, and close() leaves what was written in the -wal once any statement has been prepared on the connection.
// Node passes both without help; they are here for the run under `bun test`.

const silent = { info() {}, warn() {}, error() {} };
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-db-durability-'));
  dirs.push(dir);
  return dir;
}

it('开库后 synchronous 是 FULL：每个提交都落盘，新库和已经迁移过的库都一样', () => {
  const path = join(temp(), 'vibench.sqlite');
  for (let opening = 0; opening < 2; opening++) {
    const db = openDatabase(path, { logger: silent, backup: false });
    expect(db.$client.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 });
    expect(db.$client.prepare('PRAGMA cache_size').get()).toEqual({ cache_size: -131072 });
    db.$client.close();
  }
});

it('清设备令牌之后，只看主文件就是清过的（改动不留在 -wal 里）', () => {
  const dir = temp();
  const path = join(dir, 'vibench.sqlite');
  const db = openDatabase(path, { logger: silent, backup: false });
  db.$client.exec(
    "INSERT INTO devices (id, name, version, os, arch, createdAt, tokenHash) VALUES ('dsp_x', 'Mac', '1', 'darwin', 'arm64', '2026-12-07T00:00:00Z', 'hash')",
  );
  db.$client.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.$client.close();

  clearDeviceToken(path, 'dsp_x');

  const copy = join(dir, 'copy.sqlite');
  copyFileSync(path, copy);
  const main = new DatabaseSync(copy);
  expect(main.prepare('SELECT tokenHash FROM devices').all()).toEqual([{ tokenHash: null }]);
  main.close();
});

// A read-only command may meet the moment another process closes the database and holds its lock (M4).
it.each([
  ['session-inspect', openForSessionInspect],
  ['coordinator-inspect', openForCoordinatorInspect],
  ['dev-to-live', openForDevToLive],
])('%s 的只读连接遇到锁会等 5 秒，不立刻报错', (_name, open) => {
  const path = join(temp(), 'vibench.sqlite');
  openDatabase(path, { logger: silent, backup: false }).$client.close();

  const client = (open(path) as unknown as { $client: DatabaseSync }).$client;

  expect(client.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
  client.close();
});

// Switching a database that is not in WAL mode needs the file to itself, and fails at once while another process reads
// it unless the timeout is already set. The order is what is checked: seeing the wait would take a real one.
it('开库先设等锁时限，再切 WAL', () => {
  const exec = vi.spyOn(DatabaseSync.prototype, 'exec');

  const db = openDatabase(join(temp(), 'vibench.sqlite'), { logger: silent, backup: false });

  expect(exec.mock.calls.slice(0, 2)).toEqual([['PRAGMA busy_timeout = 5000'], ['PRAGMA journal_mode = WAL']]);
  exec.mockRestore();
  db.$client.close();
});
