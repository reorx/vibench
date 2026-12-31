import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { asReplicaSessions, asReplicaSync } from '@vibench/sessions';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from '@vibench/test-kit';
import {
  bench,
  bytesOf,
  compareSaved,
  grow,
  growthReport,
  printReport,
  savedReport,
  startMeter,
} from '../src/cli/perf-bench.ts';
import { seedCoordinator } from './support/deck-link.ts';
import { cloneCopy, makeCopy } from '../src/cli/perf-copy.ts';
import { quantile, table } from '../src/cli/table.ts';
import { openDatabase, openDatabaseReadOnly } from '../src/db/client.ts';
import { removeAfter } from './support/harness.ts';

const AT = '2026-12-22T00:00:00.000Z';

it('只放大最大的 Coordinator，复制有空号的 Task、会话和提问，能读到复制的记录', async () => {
  const path = join(directory(), 'sample.sqlite');
  const db = openDatabase(path, { backup: false, logger: { info() {}, warn() {}, error() {} } });
  seedCoordinator(db, 'p', 'big');
  seedCoordinator(db, 'p', 'other');
  for (const id of ['s', 'w']) {
    db.insert(asReplicaSessions)
      .values({
        id,
        owner: 'coordinator',
        deviceId: 'mac',
        cwd: '/repo',
        agent: 'claude',
        launch: {},
        observeGit: false,
        status: 'ended',
        createdAt: AT,
        updatedAt: AT,
      })
      .run();
    db.insert(asReplicaSync).values({ sessionId: id, deviceId: 'mac', origin: 'device' }).run();
  }
  const client = db.$client;
  client.exec(`
 insert into crd_entries(coordinator_id,seq,at,kind,"from",links,content,send_id,session_id)
 values ('big',1,'${AT}','user.message','user','[]','{"text":"hi"}','send','s');
 insert into crd_tasks(coordinator_id,n,title,content,depends_on,status,status_since,created_by,created_entry,created_at,updated_at)
 values('big',2,'task','','[]','done','','router',1,'','');
 insert into crd_questions(coordinator_id,n,question,impact,options,recommend,links,asked_entry,status,status_since,created_at,updated_at)
 values('big',1,'?','','[]','','[]',1,'open','','','');
 insert into crd_router_sessions(coordinator_id,n,session_id,mode,started_at)
 values('big',1,'s','isolated','${AT}'),('other',1,'other','isolated','${AT}');
 insert into crd_worker_sessions(coordinator_id,n,name,session_id,started_at)
 values('big',1,'worker','w','${AT}');`);
  const dir = directory();
  const saved = join(dir, 'result.json');
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      'src/cli/perf-bench.ts',
      '--db',
      path,
      '--grow',
      '3',
      '--only',
      'thread',
      '--rounds',
      '1',
      '--save',
      saved,
      '--json',
    ],
    { env: { ...process.env, TMPDIR: dir + '/' } },
  );
  expect(JSON.parse(stdout).growthDetails).toContain('三倍');
  expect(JSON.parse(readFileSync(saved, 'utf8')).coordinators[0].entries).toBe(1);
  expect(readdirSync(dir).filter((f) => f.startsWith('vibench-perf-') && !f.endsWith('.lock'))).toEqual([]);
  grow(client, 'big', 3);
  expect(rows(client, 'as_replica_sessions s join as_replica_sync r on r.session_id=s.id')).toBe(6);
  for (const table of ['crd_entries', 'crd_tasks', 'crd_questions', 'crd_worker_sessions'])
    expect(rows(client, table)).toBe(3);
  expect(rows(client, 'crd_router_sessions')).toBe(4);
  expect(
    rows(
      client,
      'crd_entries e join crd_router_sessions s using(session_id) join crd_questions q on q.asked_entry=e.seq join crd_tasks t on t.created_entry=e.seq',
    ),
  ).toBe(3);
  client.exec('pragma journal_mode=DELETE');
  client.close();
  const report = await bench(path, { rounds: 1, only: 'thread' });
  expect(report.coordinators[0]?.entries).toBe(3);
  expect(report.cases[0]!.kb).toBeGreaterThan(0);
});

it('三倍数据按查询、行数和用时标出两倍，CPU 只列数', () => {
  const item = { name: '首页', queries: 2, rows: 1, p50Ms: 1, cpuMs: 1 };
  const result = growthReport([item], [{ ...item, queries: 4, rows: 3, cpuMs: 5 }], 3);
  expect(result.summary).toContain('首页 查询 2→4');
  expect(result.summary).toContain('行数 1→3');
  expect(result.summary).not.toContain('CPU');
  expect(result.details).toContain('5.00');
});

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

it('第一次读以外单列没有新内容和刚交回的刷新', async () => {
  const path = join(directory(), 'refresh.sqlite');
  running(path).close();
  const db = openDatabase(path);
  seedCoordinator(db, 'p', 'big');
  db.$client.exec(`INSERT INTO crd_entries(coordinator_id,seq,at,kind,"from",links,content,session_id,turn)
    VALUES ('big',1,'${AT}','worker.turn_end','notes','[]','{"reply":"ok"}','s',1)`);
  db.$client.close();
  const report = await bench(path, { rounds: 1, only: '再刷新' });
  expect(report.cases.map((row) => row.name)).toEqual(['再刷新一次，没有新内容', '再刷新一次，刚有 Worker 交回']);
  expect(report.cases[0]!.queries).toBeLessThanOrEqual(20);
});

it('没有 Coordinator 和 Issue 的库也量得完，例行检查四项都在', async () => {
  const path = join(directory(), 'copy.sqlite');
  running(path).close();
  const report = await bench(path, { rounds: 1 });
  const saved = savedReport({ ...report, coordinators: [{ label: 'big', id: 'secret', workers: 3, entries: 42 }] });
  expect(saved.coordinators).toEqual([{ label: 'big', workers: 3, entries: 42 }]);
  expect(saved.cases[0]).toEqual({
    name: report.cases[0]!.name,
    queries: report.cases[0]!.queries,
    cpuMs: report.cases[0]!.cpuMs,
    firstReadMb: report.cases[0]!.firstReadMb,
    rows: report.cases[0]!.statements.reduce((n, s) => n + s.rows, 0),
  });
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

it('--against 有一边的 Server 报错就停下，说出是哪一边和报了什么，不给读数', async () => {
  const dir = directory();
  const path = join(dir, 'source.sqlite');
  running(path).close();
  const other = join(dir, 'other');
  const cli = join(other, 'apps', 'server', 'src', 'cli');
  mkdirSync(cli, { recursive: true });
  writeFileSync(
    join(cli, 'perf-bench.ts'),
    `console.error('Server 报错：a clock failed', { error: 'no such column: x' }); console.log('{"cases":[]}');`,
  );

  const run = promisify(execFile)(
    process.execPath,
    ['src/cli/perf-bench.ts', '--db', path, '--against', other, '--only', 'tick', '--rounds', '1'],
    { env: { ...process.env, TMPDIR: dir + '/' } },
  );

  const failed = await run.then(
    () => undefined,
    (error: { code: number; stdout: string; stderr: string }) => error,
  );
  expect(failed).toMatchObject({ code: 1, stdout: '' });
  for (const text of [other, 'a clock failed', 'no such column: x']) expect(failed!.stderr).toContain(text);
});

it('只比两边都有的读取，正好多三成也列出，数据量分开写', () => {
  const item = { name: 'deck', queries: 10, rows: 100, firstReadMb: null, cpuMs: 10 };
  const before = {
    cases: [item, { ...item, name: 'old' }],
    coordinators: [{ label: 'big', workers: 2, entries: 100 }],
  };
  expect(compareSaved(before, before).summary).toContain('没有一项增加 30% 或更多');
  const after = {
    cases: [
      { ...item, queries: 13, rows: 140, firstReadMb: 20, cpuMs: 12 },
      { ...item, name: 'new' },
    ],
    coordinators: [{ label: 'big', workers: 2, entries: 120 }],
  };
  const result = compareSaved(before, after);
  for (const text of ['deck 查询 10→13', '行数 100→140', '新增 new', '缺少 old', '100→120', '+20%'])
    expect(result.summary).toContain(text);
  expect(result.details).toContain('10→12');
  expect(compareSaved(before, { ...after, cases: [] }).summary).toContain('没有共同项目');
});

it('CPU 和拨快时钟时的读盘量只列数，其他读取第一次多读三成要提醒', () => {
  const sample = (name: string, n: number) => ({
    coordinators: [],
    cases: [{ name, queries: 0, rows: 0, firstReadMb: n, cpuMs: n }],
  });
  const compare = (name: string) => compareSaved(sample(name, 10), sample(name, 13)).summary;
  expect(compare('deck')).toContain('deck 第一次读 MB 10→13');
  expect(compare('deck')).toContain('仅供参考：deck CPU ms 10→13');
  expect(compare('tick coordinators + clocks')).toContain('没有一项增加 30% 或更多；仅供参考');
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
