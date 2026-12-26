import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from '@vibench/test-kit';
import { bench, bytesOf, printReport, startMeter } from '../src/cli/perf-bench.ts';
import { cloneCopy, makeCopy } from '../src/cli/perf-copy.ts';
import { quantile, table } from '../src/cli/table.ts';
import { openDatabase, openDatabaseReadOnly } from '../src/db/client.ts';
import { removeAfter } from './support/harness.ts';

const AT = '2026-12-22T00:00:00.000Z';

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), 'perf-bench-test-'));
  removeAfter(path);
  return path;
}

/** A database as a running Server has it: the rows are still in the -wal. */
function running(path: string) {
  const quiet = { info() {}, warn() {}, error() {} };
  const client = openDatabase(path, { backup: false, logger: quiet }).$client;
  client.exec(`
    INSERT INTO users (id, username, passwordHash, createdAt, updatedAt) VALUES ('usr_1', 'me', 'hash', '${AT}', '${AT}');
    INSERT INTO push_vapid_keys (id, publicKey, privateKey, createdAt) VALUES ('default', 'public', 'private', '${AT}');
    INSERT INTO claude_api_credentials (userId, apiKeyEncrypted, keyPreview, createdAt, updatedAt)
      VALUES ('usr_1', 'secret', 'sk-…', '${AT}', '${AT}');
    INSERT INTO logins (tokenHash, userId, createdAt, lastSeenAt, expiresAt) VALUES ('token', 'usr_1', '${AT}', '${AT}', '${AT}');
  `);
  return client;
}

const rows = (client: DatabaseSync, name: string) => Number(client.prepare(`SELECT count(*) AS n FROM ${name}`).get()!.n);

it('副本有正在运行的库还没写回的行，没有凭据，只有自己能读；原库不变', () => {
  const dir = directory();
  const source = join(dir, 'source.sqlite');
  const copy = join(dir, 'copy.sqlite');
  const client = running(source);
  expect(statSync(`${source}-wal`).size).toBeGreaterThan(0);

  makeCopy(source, copy);

  const made = openDatabaseReadOnly(copy);
  expect(made.prepare('SELECT id, passwordHash FROM users').all().map((row) => ({ ...row }))).toEqual([
    { id: 'usr_1', passwordHash: '' },
  ]);
  for (const name of ['push_vapid_keys', 'claude_api_credentials', 'logins']) {
    expect(rows(made, name)).toBe(0);
    expect(rows(client, name)).toBe(1);
  }
  made.close();
  expect(statSync(copy).mode & 0o777).toBe(0o600);
  expect(existsSync(`${copy}-wal`)).toBe(false);
  // Never over a file that is there.
  expect(() => cloneCopy(copy, source)).toThrow();
  client.close();
});

it('Ctrl-C 来两次也删掉副本：经 pnpm 运行时，终端发一次，pnpm 再转一次', async () => {
  const dir = directory();
  const copies = JSON.stringify(new URL('../src/cli/perf-copy.ts', import.meta.url).pathname);
  // What else runs at the end takes a while, so the second one comes before the copy is removed.
  const script = `
    process.on('exit', () => { process.stdout.write('ending'); Bun.sleepSync(300); });
    (await import(${copies})).temporaryDirectory();
    process.stdout.write('ready');
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['-e', script], { env: { ...process.env, TMPDIR: `${dir}/` } });
  const ended = once(child, 'exit');
  await once(child.stdout, 'data');
  expect(readdirSync(dir)).toHaveLength(1);

  child.kill('SIGINT');
  await once(child.stdout, 'data');
  child.kill('SIGINT');

  expect(await ended).toEqual([130, null]);
  expect(readdirSync(dir)).toEqual([]);
});

it('查询数按执行次数算，复用的语句也算；停下后恢复原样', () => {
  const { prepare } = DatabaseSync.prototype;
  const meter = startMeter();
  const db = new DatabaseSync(':memory:');
  const statement = db.prepare('SELECT 1 AS one');
  for (let i = 0; i < 3; i++) statement.all();
  expect(meter.take()).toMatchObject([{ sql: 'SELECT 1 AS one', runs: 3, prepares: 1, rows: 3 }]);
  meter.stop();
  statement.all();
  expect(meter.take()).toEqual([]);
  expect(DatabaseSync.prototype.prepare).toBe(prepare);
  db.close();
});

it('没有 Coordinator 和 Issue 的库也量得完，例行检查四项都在', async () => {
  const path = join(directory(), 'copy.sqlite');
  running(path).close();
  const report = await bench(path, { rounds: 1 });
  expect(printReport(report)).toContain('第一次读 MB');
  for (const item of report.cases) {
    if (process.platform === 'darwin') expect(item.firstReadMb).toBeGreaterThanOrEqual(0);
    else expect(item.firstReadMb).toBeNull();
  }
  const names = report.cases.map((c) => c.name);
  for (const name of ['tick sessions', 'tick work report', 'tick coordinators', 'tick notices', 'GET /api/coordinators'])
    expect(names).toContain(name);
  expect(report.cases.find((c) => c.name === 'GET /api/deck/projects')!.queries).toBeGreaterThan(0);
});

it('大小按发出去的 UTF-8 字节算，HTTP 的回答已经是文字，不再转一遍', () => {
  expect(bytesOf({ title: '汉字' })).toBe(Buffer.byteLength('{"title":"汉字"}'));
  expect(bytesOf('{"title":"汉字"}')).toBe(Buffer.byteLength('{"title":"汉字"}'));
  expect(bytesOf(undefined)).toBe(0);
});

it('表格按显示宽度对齐，汉字占两格', () => {
  expect(table([['', '查询'], ['详情', '12'], ['ab', '3']])).toBe('      查询\n详情    12\nab       3');
  expect([quantile([3, 1, 2], 0.5), quantile([], 0.5)]).toEqual([2, 0]);
});
