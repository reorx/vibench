import { expect, it } from '@vibench/test-kit';
import fc from 'fast-check';
import { Recorder, StallWatch, currentOperation, type PerfRecord, type SlowRecord, type Source } from '../src/index.ts';

function setup(source: Source = 'server') {
  const rows: PerfRecord[] = [];
  let time = 0;
  const now = () => time;
  const watch = new StallWatch({ warn() {} }, now);
  const perf = new Recorder({
    source,
    version: '1.7.0',
    now,
    watch,
    stack: () => [['read', '/home/private/read.ts', 30, 80]],
    write: (row) => rows.push(row),
    names: ['read', 'write', 'tick', 'fs.stat', 'GET /api/items/:id'],
    codes: ['timeout'],
    messages: ['read failed', 'x'.repeat(70)],
  });
  return { rows, perf, watch, pass: (ms: number) => (time += ms) };
}

it('写日志时跨过截止点，停顿仍和日志共用发现时间', () => {
  let wall = 1000,
    mono = 0,
    logged: unknown;
  const watch = new StallWatch(
    {
      warn(_message, fields) {
        logged = fields?.ts;
        wall += 5;
        mono += 5;
      },
    },
    () => mono,
  );
  const rows: PerfRecord[] = [];
  new Recorder({ source: 'server', version: 'dev', now: () => wall, names: [], watch, write: (r) => rows.push(r) });
  mono = 500;
  watch.check();
  expect(rows[0]).toMatchObject({ kind: 'stall', at: 1000, mono: 500 });
  expect(logged).toBe(new Date(1000).toISOString());
});

it('首日同一分钟五次超标和阈值逐次保留，抽样不重复', () => {
  const { perf, rows, pass, watch } = setup();
  const hits = [460, 464, 426, 455, 529, 400, 999, 1000];
  for (const ms of [250, 399, ...hits]) {
    pass(ms + 100);
    watch.check();
  }
  expect(perf.minute().stall).toEqual([10, 649 + hits.reduce((a, b) => a + b), 1000]);
  expect(rows.filter((r) => r.kind === 'stall').map((r) => r.ms)).toEqual([...hits, 399]);
});

it('睡醒三次和回拨后按开始时间存档，耗时只算清醒时间', async () => {
  let wall = 86399900,
    elapsed = 0;
  const rows: PerfRecord[] = [];
  const perf = new Recorder({
    source: 'server',
    version: 'dev',
    names: ['read'],
    write: (r) => rows.push(r),
    now: () => wall,
    monotonic: () => elapsed,
  });
  for (const jump of [182000, 903000, 696000, -1781000]) {
    const at = wall;
    const op = perf.begin('work', 'read');
    wall += jump + 320;
    elapsed += 320;
    expect(op.elapsed()).toBe(320);
    expect(op.end()).toMatchObject({ at, ms: 320 });
    expect(perf.minute().at).toBe(at);
  }
  await perf.close();
  expect(rows.filter((r) => r.kind === 'work')).toHaveLength(4);
});

it('设备启动即使不到 300 毫秒，也立刻能读到并且关机不重复写', () => {
  const { perf, rows, pass } = setup('device');
  const op = perf.begin('startup', 'read');
  pass(25);
  op.end();
  expect(rows).toHaveLength(1);
  perf.close();
  expect(rows.filter((r) => r.kind === 'startup')).toHaveLength(1);
});

it('复用的语句跟着每次执行的操作、分钟和停顿窗口，结果和逐次登记相同', () => {
  const direct = setup();
  const prepared = setup();
  const statements = Array.from({ length: 15 }, (_, i) => 'SELECT ' + i);
  const calls = statements.map((sql) => prepared.perf.prepareQuery(sql));
  for (const sample of [direct, prepared]) {
    for (let n = 1; n <= 3; n++) {
      const op = sample.perf.begin('request', 'read');
      op.run(() => {
        statements.forEach((sql, i) => {
          const ms = (i * n) % 7;
          if (sample === direct) sample.perf.query(sql, ms, i);
          else calls[i]!(ms, i);
        });
      });
      sample.pass(1500);
      sample.watch.check();
      op.end();
      sample.perf.minute();
    }
  }
  const queries = (row: PerfRecord) => (row.kind === 'sql' ? row.text : 'sql' in row ? row.sql : undefined);
  expect(prepared.rows.map(queries)).toEqual(direct.rows.map(queries));
});

it('并发操作经过 await 后仍各有自己的查询、用时和被别的工作占住的时段', async () => {
  const { perf, rows, pass, watch } = setup();
  const gate = Promise.withResolvers<void>();
  const a = perf.begin('request', 'read');
  const done = a.run(async () => {
    const finish = watch.begin('read');
    pass(10);
    await gate.promise;
    expect(currentOperation()).toBe(a);
    perf.query('select a from tbl', 2, 5);
    pass(90);
    finish();
    a.end();
  });
  const b = perf.begin('work', 'write');
  await b.run(async () => {
    await Promise.resolve();
    expect(currentOperation()).toBe(b);
    watch.run('write', () => {
      perf.query('select b from tbl', 20, 9);
      pass(310);
      watch.run('write', () => pass(10));
    });
    b.end();
  });
  watch.check();
  watch.run('tick', () => pass(20));
  gate.resolve();
  await done;
  expect(currentOperation()).toBeUndefined();
  expect(watch.busyMs).toBe(430);
  const ops = rows.filter((r): r is SlowRecord => r.kind === 'work' || r.kind === 'request');
  expect(ops[0]).toMatchObject({ name: 'write', ms: 320, blocked: [] });
  expect(ops[1]).toMatchObject({
    name: 'read',
    ms: 440,
    blocked: [
      [10, 320, 'write'],
      [330, 20, 'tick'],
    ],
  });
  expect(ops.map((r) => r.sql[0]!.slice(1))).toEqual([
    [1, 20, 9],
    [1, 2, 5],
  ]);
  expect(ops[0]!.sql[0]![0]).not.toBe(ops[1]!.sql[0]![0]);
});

it('每分钟清零，记全 300ms 起的操作，每小时每种名字另留一个平时的样本', () => {
  const { perf, pass, rows } = setup();
  for (const ms of [8, 299, 300, 301, 19]) {
    const op = perf.begin('request', 'GET /api/items/:id', 't');
    pass(ms);
    op.span('handle', 0, ms);
    op.end();
  }
  perf.minute({ memMb: 100, heapMb: 22 });
  perf.minute();
  expect(rows.filter((r): r is SlowRecord => r.kind === 'request').map((r) => r.ms)).toEqual([300, 301]);
  pass(3600000);
  perf.minute();
  expect(rows.filter((r): r is SlowRecord => r.kind === 'request').map((r) => r.ms)).toEqual([300, 301, 299]);
  const mins = rows.filter((r) => r.kind === 'minute');
  expect(mins[0]!.req['t GET /api/items/:id']).toEqual([5, 927, 301, [1, 1, 0, 0, 0, 3, 0, 0, 0]]);
  expect(mins[0]).toMatchObject({ memMb: 100, heapMb: 22 });
  expect(mins[1]!.req).toEqual({});
});

it('错误记次数和同类操作总数，正常的查无结果不算错误，括号内容丢弃', () => {
  const { perf } = setup('device');
  for (const code of ['path_not_found', 'not_a_file', 'timeout', 'timeout', null]) {
    const op = perf.begin('command', 'fs.stat');
    if (code === 'path_not_found') perf.error('read failed', { operation: 'fs.stat', code });
    else if (code) perf.error('read failed (private (nested))', { name: 'fs.stat', code });
    op.end();
  }
  perf.error('x'.repeat(70), { name: 'read' });
  const { err } = perf.minute();
  expect(err[0]).toEqual({ message: 'read failed', name: 'fs.stat', code: 'timeout', count: 2, total: 5 });
  expect(err[1]!.message).toBe('x'.repeat(60));
});

it('每分钟和停顿只留最费时的五种 SQL，不足 400ms 留最长的一次，400ms 起全留', () => {
  const { perf, rows, pass } = setup();
  for (const ms of [400, 700, 500, 1000, 1200]) {
    for (let i = 1; i <= 7; i++) perf.query('select col' + i + ' from tbl', i, 2);
    pass(ms);
    perf.stall({
      ms,
      cpuMs: 20,
      diskReadMb: 1,
      coreWaitMs: 10,
      pageReads: 0,
      load: 1,
      work: [],
      open: [],
      unnamedMs: ms,
    });
  }
  const min = perf.minute();
  expect(min.stall).toEqual([5, 3800, 1200]);
  expect(Object.values(min.sql).map((s) => s[1])).toEqual([35, 30, 25, 20, 15]);
  const stalls = rows.filter((r) => r.kind === 'stall');
  expect(stalls.map((r) => r.ms).sort((a, b) => a - b)).toEqual([400, 500, 700, 1000, 1200]);
  expect(stalls[0]!.sql.map((s) => s.slice(1))).toEqual([
    [1, 7, 2],
    [1, 6, 2],
    [1, 5, 2],
    [1, 4, 2],
    [1, 3, 2],
  ]);
});

it('随机标题、名字、ID、路径和错误正文不进三种记录', () => {
  fc.assert(
    fc.property(fc.uuid(), fc.string({ minLength: 8 }), (id, text) => {
      const secrets = [
        '标题' + text,
        'person' + id.replace(/[^a-z]/g, '') + 'private',
        id,
        '/Users/' + id,
        'Error: ' + text,
      ];
      for (const source of ['server', 'device', 'page'] as const) {
        const { perf, rows, pass } = setup(source);
        for (const secret of secrets) {
          const op = perf.begin('work', secret);
          op.blocked(op.at, 1, secret);
          op.span('device', 0, 1, -1, secret);
          op.run(() => perf.query("select * from tbl where k='" + secret.replaceAll("'", "''") + "'", 1, 1));
          perf.error('read failed (' + secret + ')', { name: secret, code: secret });
          perf.error(secret, { name: 'read' });
          pass(350);
          op.end();
        }
        perf.minute();
        const out = JSON.stringify(rows);
        expect(rows.some((row) => row.kind === 'work')).toBe(true);
        for (const secret of secrets) expect(out).not.toContain(JSON.stringify(secret).slice(1, -1));
      }
    }),
    { seed: 250, numRuns: 60 },
  );
});

it('HTTP 报错保留路由和所有入口的分母，name、code 限制小写，内存和堆栈只取规定字段', () => {
  const { perf, rows } = setup();
  const route = 'GET /api/items/:id';
  perf.count('request', route, 5, 't');
  perf.count('request', route, 10);
  perf.error('read failed', { operation: route, name: 'PRIVATE', code: '503' });
  const minute = perf.minute({ objects: { Array: 4, '/home/private': 100 } });
  expect(minute.err).toEqual([{ operation: route, message: 'read failed', name: '', code: '', count: 1, total: 2 }]);
  expect(minute.objects).toEqual({ Array: 4 });
  expect(JSON.stringify(rows)).not.toContain('private');
});

it('接入停顿表后排除上一次看表之前的查询，记录此次计算的程序占比', () => {
  const { perf, watch, pass, rows } = setup();
  perf.query('select old from tbl', 2, 3);
  pass(100);
  watch.check();
  watch.run('read', () => {
    perf.query('select new from tbl', 10, 12);
    pass(1100);
  });
  watch.check();
  const stall = rows.find((r) => r.kind === 'stall');
  expect(stall?.sql.map((q) => q.slice(1))).toEqual([[1, 10, 12]]);
  expect(stall?.stack).toEqual([['read', 'read.ts', 30, 80]]);
});

it('同一天跨分钟的同类 SQL 只写一份文本，跨日补写，旧的小时样本不会再写一次', () => {
  const { perf, rows, pass } = setup();
  const read = () => {
    const op = perf.begin('work', 'read');
    op.run(() => perf.query('select k from tbl where v in (?, ?, ?)', 2, 10));
    pass(100);
    op.end();
  };
  pass(86_340_000);
  perf.minute();
  read();
  pass(59_900);
  // The timer arrives after midnight before the final minute of yesterday is flushed.
  perf.stall({
    ms: 1000,
    cpuMs: 900,
    diskReadMb: 1,
    coreWaitMs: 0,
    pageReads: 0,
    load: 1,
    work: [],
    open: [],
    unnamedMs: 0,
  });
  perf.minute();
  read();
  pass(59_900);
  perf.minute();
  read();
  perf.close();
  const definitions = rows.filter((r) => r.kind === 'sql');
  expect(definitions.map((r) => Object.values(r.text))).toEqual([
    ['select k from tbl where v in (?…)'],
    ['select k from tbl where v in (?…)'],
  ]);
});

it('命令直接把操作交给停顿计时，阻塞只记在同时等着的操作上', () => {
  const { perf, watch, pass } = setup('device');
  const waiting = perf.begin('command', 'read');
  const owner = perf.begin('command', 'write');
  const end = watch.begin('write', false, owner);
  pass(350);
  end();
  expect(owner.end().blocked).toEqual([]);
  expect(waiting.end().blocked).toEqual([[0, 350, 'write']]);
});
