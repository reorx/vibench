import { expect, it } from '@vibench/test-kit';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResultPayload, Hello } from '@vibench/protocol';
import { loadFixture } from './support/fixtures.ts';
import { removeAfter, startTestServer, startSession } from './support/harness.ts';
import { storageTableKinds } from '../src/db/schema.ts';
import { storageResult } from '../src/domain/storage.ts';

const id = loadFixture<Hello>('hello').dispatcher.id;
const root = '/root';
const report: ResultPayload<'storage.measure'> = {
  root,
  diskTotalBytes: 5000,
  diskFreeBytes: 1024,
  store: { bytes: 100, freeBytes: 0, sessions: [] },
  entries: [],
};
const paths = {
  deviceBackup: ['dispatcher/id/sessions.sqlite.bak-1', 'dispatcher/id/sessions.sqlite.corrupt-1'],
  serverBackup: ['data/vibench.sqlite.b13-before-rollback', 'data/failed-1', 'data/vibench.sqlite.bak-1'],
  deviceStore: [
    'dispatcher/id/sessions.sqlite',
    'dispatcher/id/sessions.sqlite-wal',
    'dispatcher/id/sessions.sqlite-shm',
  ],
  manualBackup: ['backups/pre-1', 'backups/identity-x'],
  upgradeBackup: ['backups/20261216T131111.123Z-0.2.0'],
  worktree: ['worktrees/demo/1'],
  deviceAttachment: ['attachments'],
  version: ['versions/1'],
  bin: ['bin'],
  logs: ['logs'],
  other: [
    'relay',
    'unknown',
    'ssh',
    'config.toml',
    'run',
    'dispatcher/id/foo',
    'data/new',
    'issues',
    'agy',
    'coordinators',
  ],
};

it('every path contributes once and every byte belongs to one category (seed 69)', async () => {
  const {
    runtime: { db, config },
  } = await startTestServer();
  let seed = 69;
  const size = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let trial = 0; trial < 75; trial++) {
    const entries = Object.values(paths)
      .flat()
      .map((name) => ({ path: join(root, name), bytes: size() }));
    const result = storageResult(db, config, id, false, { ...report, entries: [...entries, ...entries] }, 'now');
    const expected = entries.reduce((n, e) => n + e.bytes, 0);
    expect(result.totalBytes).toBe(expected);
    expect(Object.values(result.categories).reduce((n, b) => n + b, 0)).toBe(expected);
    for (const [kind, names] of Object.entries(paths)) {
      const bytes = entries.filter((entry) => names.includes(entry.path.slice(6))).reduce((n, e) => n + e.bytes, 0);
      expect(result.items.filter((item) => item.kind === kind).reduce((n, e) => n + e.bytes, 0)).toBe(bytes);
    }
  }
});

it('classifies all actual tables; includes WAL, SHM and unused pages, and only once in home or outside', async () => {
  const dir = removeAfter(mkdtempSync(join(tmpdir(), 'storage-db-')));
  const dbPath = join(dir, 'dev.sqlite');
  const {
    runtime: { db, config },
  } = await startTestServer({ dbPath });
  const client = db.$client;
  const names = client
    .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
    .all()
    .map((r) => String(r.name));
  expect(names.filter((name) => !storageTableKinds.has(name))).toEqual([]);
  client.exec(
    'create table spare(x);insert into spare values(zeroblob(256000)); pragma wal_checkpoint(truncate);drop table spare;',
  );
  const bytes = (suffix = '') => statSync(dbPath + suffix).size;
  for (const inside of [true, false]) {
    const entries = inside
      ? ['', '-wal', '-shm'].map((suffix) => ({ path: dbPath + suffix, bytes: bytes(suffix) }))
      : [];
    const result = storageResult(
      db,
      config,
      id,
      true,
      {
        ...report,
        root: inside ? dir : root,
        entries: [...entries, { source: 'worktrees', path: '/ext/p/1', bytes: 222 }],
      },
      'now',
    );
    expect(result.server!.freeBytes).toBeGreaterThan(0);
    expect(result.server!.walBytes).toBeGreaterThan(0);
    expect(result.categories.worktree).toBe(222);
    expect(result.totalBytes).toBe(bytes() + bytes('-wal') + bytes('-shm') + 222);
  }
});

it('uses local midnight, not 08:00; coalesces requests and keeps good samples on partial failure', async () => {
  const s = await startTestServer();
  s.clock.freeze();
  const move = (day: number, h: number, m = 0) =>
    s.clock.advance(new Date(2026, 11, day, h, m).getTime() - s.clock.now().getTime());
  move(16, 23, 59);
  const data = { ...report, entries: [{ path: '/root/logs', bytes: 23 }] } as typeof report;
  const d = await s.connectDispatcher({
    prepare: (d) =>
      d.on('storage.measure', () => ({ kind: 'result', name: 'storage.measure', ok: true, payload: data })),
  });
  const read = async () => {
    await s.runtime.storage.pending(id);
    const response = await s.api.get('/api/storage');
    expect(response.status).toBe(200);
    return response.body;
  };
  const run = async () => {
    await d.heartbeat();
    expect((await s.api.post('/api/storage/' + id + '/measure')).status).toBe(202);
    return (await read()).devices[0];
  };
  expect((await read()).today).toBe('2026-12-16');
  expect(d.commandsNamed('storage.measure')).toHaveLength(1);
  expect((await run()).history).toHaveLength(1);
  move(17, 0);
  expect((await run()).history).toHaveLength(2);
  move(17, 7, 59);
  await run();
  move(17, 8);
  const good = await run();
  expect(good.history.map((x: any) => x.date)).toEqual(['2026-12-16', '2026-12-17']);
  data.entries = [
    { path: '/root/logs', bytes: 0, error: 'timeout' },
    { path: '/root/bin', bytes: 100 },
  ];
  const partial = await run();
  expect(partial.result.items).toContainEqual(
    expect.objectContaining({ kind: 'logs', error: 'timeout', previousBytes: 23 }),
  );
  expect(partial.result.categories.program).toBe(100);
  expect(partial.history).toEqual(good.history);
  move(19, 0);
  expect((await run()).history.map((x: any) => [x.date, !!x.categories])).toEqual([
    ['2026-12-16', true],
    ['2026-12-17', true],
    ['2026-12-19', false],
  ]);
  move(120, 0);
  await d.heartbeat();
  s.runtime.storage.measure(id);
  await s.runtime.storage.pending(id);
  expect(s.runtime.storage.view().devices[0]!.history).toHaveLength(1);
  expect(s.runtime.db.$client.prepare('select count(*) n from storage_samples').get()!.n).toBe(1);
});

it('attributes device payloads to the Issue on this device without adding agent bytes to the total', async () => {
  const s = await startTestServer();
  const { issue, sessionId } = await startSession(s);
  const result = storageResult(
    s.runtime.db,
    s.runtime.config,
    id,
    false,
    {
      ...report,
      store: {
        bytes: 100,
        freeBytes: 1,
        sessions: [{ id: sessionId, agent: 'agy', eventBytes: 40, itemBytes: 2, agentBytes: 80 }],
      },
    },
    'now',
  );
  expect(result.largest[0]).toMatchObject({ kind: 'issue', id: issue.id, sessionBytes: 42 });
  expect(result.agents).toContainEqual({ agent: 'agy', count: 1, bytes: 80, missing: 0 });
  expect(result.totalBytes).toBe(0);
});

it('keeps device free pages out of payloads and preserves all backup and installation details', async () => {
  const {
    runtime: { db, config },
  } = await startTestServer();
  const data = {
    ...report,
    store: { bytes: 40960, freeBytes: 4096, sessions: [] },
    entries: [
      { path: root + '/dispatcher/id/sessions.sqlite', bytes: 40960 },
      { path: root + '/backups/a', bytes: 5 },
      { path: root + '/backups/b', bytes: 10 },
      { path: root + '/versions/1.2.3', bytes: 20 },
    ],
  };
  const r = storageResult(
    db,
    { ...config, keepSnapshots: 7, keepVersions: 6, version: '1.2.3' },
    id,
    true,
    data,
    'now',
  );
  expect(r.items.find((x) => x.kind === 'deviceStore')?.bytes).toBe(36864);
  expect(r.items.find((x) => x.kind === 'deviceStore')?.keepDays).toBe(7);
  expect(r.items.find((x) => x.kind === 'manualBackup')?.parts?.map((p) => p.bytes)).toEqual([5, 10]);
  expect(r.items.find((x) => x.kind === 'version')).toMatchObject({
    keepCount: 6,
    parts: [{ path: root + '/versions/1.2.3', current: true, bytes: 20 }],
  });
});

it('measures a file database without scanning tables on the server connection', async () => {
  const dbPath = join(removeAfter(mkdtempSync(join(tmpdir(), 'storage-scan-'))), 'server.sqlite');
  const s = await startTestServer({ dbPath });
  const client = s.runtime.db.$client;
  const prepare = client.prepare.bind(client);
  const scans: string[] = [];
  client.prepare = (sql) => {
    if (/dbstat|sum\(octet_length/i.test(sql)) scans.push(sql);
    return prepare(sql);
  };
  await s.connectDispatcher();
  await s.runtime.storage.pending(id);
  const result = s.runtime.storage.view().devices[0]!.result!;
  expect(result.server!.bytes).toBeGreaterThan(0);
  expect(result.complete).toBe(true);
  expect(scans).toEqual([]);
});

it('reuses the in-flight command; keeps the breakdown on a timeout, restart and offline day', async () => {
  const dbPath = join(removeAfter(mkdtempSync(join(tmpdir(), 'storage-restore-'))), 'server.sqlite');
  const s = await startTestServer({ dbPath });
  const d = await s.connectDispatcher();
  const service = s.runtime.storage;
  await service.pending(id);
  const before = service.view().devices[0]!.result;
  expect(before?.complete).toBe(true);
  const release = d.hold('storage.measure');
  service.measure(id);
  service.measure(id);
  await d.heartbeat();
  expect(d.commandsNamed('storage.measure')).toHaveLength(2);
  release({
    kind: 'result',
    name: 'storage.measure',
    ok: false,
    error: { code: 'command_timeout', message: 'timeout' },
  });
  await service.pending(id);
  expect(service.view().devices[0]).toMatchObject({ error: 'timeout', result: before });
  await s.close();
  const restarted = await startTestServer({ dbPath });
  restarted.clock.advance(86400000);
  const device = restarted.runtime.storage.view().devices[0]!;
  expect(device.online).toBe(false);
  expect(device.result).toEqual(before!);
  expect(device.history).toHaveLength(1);
});
