import { createHash } from 'node:crypto';
import { cpSync, readFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { resolveModel } from '@vibench/coordinator';
import { toColon } from '@vibench/prompts';
import { afterEach, describe, expect, it } from '@vibench/test-kit';
import { resolveSlashed } from '../../../packages/coordinator/test/support/slash-notation.ts';
import { MIGRATIONS_DIR, openDatabase, openDatabaseReadOnly } from '../src/db/client.ts';
import { guideState, type Decisions } from '../src/domain/setup-guide/steps.ts';
import type { Logger } from '../src/logger.ts';
import { startTestServer, USERNAME } from './support/harness.ts';
import { exitPlanMode } from './support/plans.ts';
import { fc } from './support/property.ts';

// How the server migrates a database (src/db/client.ts): a backup before every pending migration; foreign keys
// off while migrating, so a DROP TABLE does not cascade; afterwards the foreign keys and the row counts are
// checked, and anything wrong undoes the whole migration. The data each migration moves or fills in was checked
// when it was written; those tests were removed once the migrations had run on live (up to
// 20261110170158_appearance_settings, 2026-11-11). A new migration that moves data gets its test here, and the
// test goes when the migration has run on live.

/** The first migrations, and the one that rebuilt the sessions table: the old database and a migration pending on it. */
const OLD = ['20260928093955_tired_firebird', '20260928145424_lazy_proudstar'];
const REBUILD = '20260930032720_sessions_per_issue';
/** VIBENCH_TEST_MIGRATIONS: a generated copy, to test a new migration before it goes into drizzle/. */
const ALL_MIGRATIONS = process.env.VIBENCH_TEST_MIGRATIONS ?? MIGRATIONS_DIR;

const T0 = '2026-09-29T09:11:00.000Z';
const T1 = '2026-09-30T02:05:00.000Z';
const USER_CLAUDE_SESSION = '00000000-0000-4000-8000-000000000004';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-migration-'));
  dirs.push(dir);
  return dir;
}

/** A migrations folder with the named migrations of the server, plus hand-written ones. */
function migrationsFolder(names: string[], extra: Record<string, string> = {}): string {
  const dir = tempDir();
  for (const name of names) cpSync(join(ALL_MIGRATIONS, name), join(dir, name), { recursive: true });
  for (const [name, sql] of Object.entries(extra)) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'migration.sql'), sql);
  }
  return dir;
}

/** Opens the database the way the server did before this migration existed, and fills it. */
function createOldDatabase(file: string): DatabaseSync {
  const client = new DatabaseSync(file);
  client.exec('PRAGMA journal_mode = WAL');
  client.exec('PRAGMA foreign_keys = ON');
  migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(OLD) });
  seed(client);
  return client;
}

function insert(client: DatabaseSync, table: string, row: Record<string, unknown>): void {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  client.prepare(sql).run(...(Object.values(row) as never[]));
}

const json = (value: unknown) => JSON.stringify(value);

it('Deck 关系只有组合主键限制，反向可查，任一端都不能级联删除历史', () => {
  const db = openDatabase(':memory:', { migrationsFolder: ALL_MIGRATIONS });
  using client = db.$client;
  const keys = client
    .prepare("SELECT name FROM pragma_table_info('coordinator_issues') WHERE pk > 0 ORDER BY pk")
    .all();
  expect(keys.map((row) => row.name)).toEqual(['coordinatorId', 'issueId']);
  const indexes = client.prepare("SELECT name FROM pragma_index_list('coordinator_issues') WHERE origin = 'c'").all();
  expect(indexes).toEqual([{ name: 'coordinator_issues_issue' }]);
  const reverse = client.prepare("SELECT name FROM pragma_index_info('coordinator_issues_issue') ORDER BY seqno").all();
  expect(reverse.map((row) => row.name)).toEqual(['issueId', 'coordinatorId']);
  const refs = client.prepare('PRAGMA foreign_key_list(coordinator_issues)').all();
  expect(refs.map((row) => [row.from, row.table, row.to, row.on_delete]).sort()).toEqual([
    ['coordinatorId', 'crd_coordinators', 'id', 'NO ACTION'],
    ['issueId', 'issues', 'id', 'NO ACTION'],
  ]);
});

it('keeps the end time unknown for both previously ended and open Coordinators', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((name) => /^\d{14}_/.test(name))
    .sort();
  const before = names.filter((name) => name <= '20261204010620_task_notes');
  using client = new DatabaseSync(':memory:');
  const db = drizzle({ client });
  migrate(db, { migrationsFolder: migrationsFolder(before) });
  for (const status of ['open', 'ended'])
    insert(client, 'crd_coordinators', {
      id: status,
      host_tag: 'project',
      created_by: 'user',
      device_id: 'mac',
      cwd: '/',
      status,
      router_mode: 'isolated',
      features: '{}',
      defaults: '{}',
      router_state: 'idle',
      router_state_since: T0,
      created_at: T0,
      updated_at: T1,
    });
  migrate(db, { migrationsFolder: ALL_MIGRATIONS });
  expect(client.prepare('SELECT status, ended_at FROM crd_coordinators ORDER BY id').all()).toEqual([
    { status: 'ended', ended_at: null },
    { status: 'open', ended_at: null },
  ]);
});

it('20261207170732_coordinator_files: replies written before it count as looked up; nothing else is held or checked', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((name) => /^\d{14}_/.test(name))
    .sort();
  using client = new DatabaseSync(':memory:');
  const db = drizzle({ client });
  migrate(db, {
    migrationsFolder: migrationsFolder(names.filter((name) => name < '20261207170732_coordinator_files')),
  });
  insert(client, 'crd_coordinators', {
    id: 'crd_1',
    host_tag: 'project',
    created_by: 'user',
    device_id: 'mac',
    cwd: '/',
    status: 'open',
    router_mode: 'isolated',
    features: '{}',
    defaults: '{}',
    router_state: 'idle',
    router_state_since: T0,
    created_at: T0,
    updated_at: T1,
  });
  const entry = (seq: number, kind: string, at: string) =>
    insert(client, 'crd_entries', {
      coordinator_id: 'crd_1',
      seq,
      at,
      kind,
      from: kind === 'user.message' ? 'user' : 'helper',
      links: '[]',
      content: json({ text: 'x' }),
    });
  entry(1, 'user.message', T0);
  entry(2, 'worker.turn_end', T1);
  migrate(db, { migrationsFolder: ALL_MIGRATIONS });
  expect(client.prepare('SELECT seq, held, held_detail, files_checked_at FROM crd_entries ORDER BY seq').all()).toEqual(
    [
      { seq: 1, held: null, held_detail: null, files_checked_at: null },
      { seq: 2, held: null, held_detail: null, files_checked_at: T1 },
    ],
  );
});

it('autopilot: the Coordinators there are have it off with 30 minutes, the other new columns are empty', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((name) => /^\d{14}_/.test(name))
    .sort();
  using client = new DatabaseSync(':memory:');
  const db = drizzle({ client });
  const added = names.findIndex((name) => name.endsWith('_autopilot'));
  migrate(db, { migrationsFolder: migrationsFolder(names.slice(0, added)) });
  for (const status of ['open', 'ended'])
    insert(client, 'crd_coordinators', {
      ...{ id: status, host_tag: 'project', created_by: 'user', device_id: 'mac', cwd: '/', status },
      ...{ router_mode: 'isolated', features: '{}', defaults: '{}', router_state: 'idle', router_state_since: T0 },
      ...{ created_at: T0, updated_at: T1 },
    });
  insert(client, 'crd_questions', {
    ...{ coordinator_id: 'open', n: 1, question: 'Which?', impact: 'x', options: '[]', recommend: 'a', links: '[]' },
    ...{ asked_entry: 1, status: 'open', status_since: T0, created_at: T0, updated_at: T0 },
  });
  insert(client, 'crd_read_marks', { coordinator_id: 'open', user: 'usr_1', seq: 3, updated_at: T0 });
  insert(client, 'crd_reviews', {
    ...{ coordinator_id: 'open', n: 1, state: 'waiting', version: 1, request_entry: 2, state_entry: 2 },
  });
  migrate(db, { migrationsFolder: ALL_MIGRATIONS });
  const off = { autopilot_since: null, autopilot_review_minutes: 30 };
  expect(
    client.prepare('SELECT id, autopilot_since, autopilot_review_minutes FROM crd_coordinators ORDER BY id').all(),
  ).toEqual([
    { id: 'ended', ...off },
    { id: 'open', ...off },
  ]);
  expect(client.prepare('SELECT n, deputy FROM crd_questions').all()).toEqual([{ n: 1, deputy: null }]);
  expect(client.prepare('SELECT seq, deputy_seq FROM crd_read_marks').all()).toEqual([{ seq: 3, deputy_seq: null }]);
  expect(client.prepare('SELECT n, due_entry FROM crd_reviews').all()).toEqual([{ n: 1, due_entry: null }]);
});

it('older end snapshots and recorded events have no known history evidence', () => {
  const name = '20261202121146_input_history';
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((entry) => /^\d{14}_/.test(entry))
    .sort();
  expect(names).toContain(name);
  const before = names.slice(0, names.indexOf(name));
  const client = new DatabaseSync(':memory:');
  const db = drizzle({ client });
  migrate(db, { migrationsFolder: migrationsFolder(before) });
  const lastEnd = { handed: [42] };
  insert(client, 'as_sessions', {
    id: 'as_old',
    owner: 'u',
    device_id: 'mac',
    cwd: '/',
    agent: 'claude',
    launch: '{}',
    status: 'ended',
    observe_git: 0,
    last_end: json(lastEnd),
    created_at: T0,
    updated_at: T0,
  });
  insert(client, 'as_outbox', {
    session_id: 'as_old',
    owner: 'u',
    kind: 'ended',
    payload: json({ reason: 'lost', lastEnd }),
    dedupe_key: 'run:1',
    state: 'ready',
    created_at: T0,
  });
  migrate(db, { migrationsFolder: migrationsFolder([...before, name]) });
  const snapshot = { ...lastEnd, inHistory: [] };
  expect(client.prepare('SELECT last_end FROM as_sessions').get()).toEqual({ last_end: json(snapshot) });
  expect(client.prepare('SELECT payload FROM as_outbox').get()).toEqual({
    payload: json({ reason: 'lost', lastEnd: snapshot }),
  });
  client.close();
});

it.each([false, true])('migrates Task notes without losing history (omit a source row: %s)', (omit) => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((name) => /^\d{14}_/.test(name))
    .sort();
  const before = names.filter((name) => name <= '20261203035530_remove_worker_charter');
  const file = join(tempDir(), 'notes.sqlite');
  const db = openDatabase(file, { migrationsFolder: migrationsFolder(before) }).$client;
  const texts = [null, '', '  ', '0', '\n😀'.repeat(240), 'duplicate task number'];
  const rows = texts.map((note, i) => ({
    coordinator_id: i === 5 ? 'b' : 'a',
    n: i === 5 ? 1 : i + 1,
    note,
    title: 'task',
    content: 'body',
    status: i === 4 ? 'done' : 'submitted',
    status_since: T0,
    depends_on: '[]',
    created_entry: 1,
    created_by: 'router',
    created_at: T0,
    updated_at: T1,
    approval_entry: i === 4 ? 2 : null,
  }));
  for (const row of rows) insert(db, 'crd_tasks', row);
  const assignment = { coordinator_id: 'a', task: 5, worker: 'builder', entry: 7, at: T0 };
  insert(db, 'crd_assignments', assignment);
  const ledger = db.prepare('SELECT * FROM __drizzle_migrations').all();
  db.close();
  const name = names.find((n) => n.endsWith('_task_notes'));
  expect(name).toBeDefined();
  const sql = readFileSync(join(ALL_MIGRATIONS, name!, 'migration.sql'), 'utf8');
  if (omit) {
    const broken = sql.replace('WHERE note IS NOT NULL', 'WHERE note IS NOT NULL AND n <> 2');
    expect(broken).not.toBe(sql);
    expect(() => openDatabase(file, { migrationsFolder: migrationsFolder(before, { [name!]: broken }) })).toThrow();
    using old = new DatabaseSync(file);
    expect(old.prepare('SELECT * FROM __drizzle_migrations').all()).toEqual(ledger);
    expect(
      old
        .prepare('SELECT note FROM crd_tasks ORDER BY coordinator_id,n')
        .all()
        .map((r) => r.note),
    ).toEqual(texts);
    expect(old.prepare("SELECT name FROM sqlite_schema WHERE name='crd_task_notes'").get()).toBeUndefined();
    return;
  }
  using after = openDatabase(file, { migrationsFolder: migrationsFolder([...before, name!]) }).$client;
  expect(
    after
      .prepare(
        'SELECT coordinator_id, task, n, author, hex(text) AS bytes, at FROM crd_task_notes ORDER BY coordinator_id,task',
      )
      .all(),
  ).toEqual(
    rows
      .filter((r) => r.note !== null)
      .map((r) => ({
        coordinator_id: r.coordinator_id,
        task: r.n,
        n: 1,
        author: null,
        bytes: Buffer.from(r.note!).toString('hex').toUpperCase(),
        at: T1,
      })),
  );
  expect(after.prepare('SELECT * FROM crd_tasks ORDER BY coordinator_id,n').all()).toEqual(
    rows.map(({ note, ...row }) => ({ ...row, dropped_reason: null, parent: null })),
  );
  expect(after.prepare('SELECT * FROM crd_assignments').all()).toEqual([assignment]);
});

describe('20261209054930_sessions_replica: the sessions move to the devices, the old ones stay to be read', () => {
  const names = () =>
    readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
  const migration = () => names().find((name) => name.endsWith('_sessions_replica'))!;
  const T2 = '2026-12-09T05:00:00.000Z';
  /** A database just before the migration: the package's four tables as the server had them. */
  const before = (file = ':memory:') => {
    expect(migration()).toBeDefined();
    const client = new DatabaseSync(file);
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names().filter((name) => name < migration())) });
    return client;
  };
  // Up to this migration: the ones after it add columns of their own (the tests below compare rows column by column).
  const after = (client: DatabaseSync) =>
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names().filter((name) => name <= migration())) });
  const session = (client: DatabaseSync, id: string, row: Record<string, unknown> = {}) =>
    insert(client, 'as_sessions', {
      id,
      owner: 'crd_1',
      device_id: 'mac',
      cwd: '/',
      agent: 'claude',
      launch: json({ systemPrompt: 'x' }),
      status: 'ended',
      observe_git: 0,
      created_at: T0,
      updated_at: T1,
      ...row,
    });
  const item = (client: DatabaseSync, id: number, sessionId: string, row: Record<string, unknown> = {}) =>
    insert(client, 'as_items', {
      id,
      session_id: sessionId,
      ord: id,
      kind: 'user_message',
      data: json({ text: `input ${id}` }),
      delivery: 'delivered',
      input_uuid: `in-${id}`,
      created_at: T0,
      updated_at: T0,
      ...row,
    });
  const outbox = (client: DatabaseSync, id: number) =>
    insert(client, 'as_outbox', {
      id,
      session_id: 'as_a',
      owner: 'crd_1',
      kind: 'settled',
      payload: json({ turn: id }),
      dedupe_key: `settled:${id}`,
      state: 'consumed',
      created_at: T0,
    });
  const rows = (client: DatabaseSync, table: string, order: string) =>
    client.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all() as Row[];
  const byName = (row: Row) => Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)));

  it('items and the ended sessions come over as they were, numbers kept; what the server keeps of each is legacy and dead', () => {
    using client = before();
    session(client, 'as_a', {
      provider: 'api',
      claude_credential_user_id: 'u_1',
      run_seq: 3,
      turn_count: 2,
      last_seq: 41,
      end_reason: 'released',
      ended_at: T1,
      last_end: json({ stopRequested: false, wasWorking: false, failed: [], queued: [], handed: [] }),
      context_usage: json({ used: 1 }),
      model: 'sonnet',
      effort: 'high',
    });
    session(client, 'as_b', { agent: 'codex', status: 'ended', end_reason: 'start_failed', dead: 1, ended_at: T0 });
    for (const n of [1, 2, 7])
      item(
        client,
        n,
        'as_a',
        n === 7
          ? {
              kind: 'assistant_text',
              delivery: null,
              input_uuid: null,
              data: json({ text: 'done' }),
              detail: json({ raw: 1 }),
            }
          : {},
      );
    item(client, 9, 'as_b');
    const sessionsBefore = rows(client, 'as_sessions', 'id');
    const itemsBefore = rows(client, 'as_items', 'session_id, id');
    after(client);

    expect(rows(client, 'as_replica_items', 'session_id, id').map(byName)).toEqual(itemsBefore.map(byName));
    const sessionsAfter = rows(client, 'as_replica_sessions', 'id');
    // The one difference of an ended session: dead, so that nothing is sent to it again.
    expect(sessionsAfter.map(byName)).toEqual(sessionsBefore.map((row) => byName({ ...row, dead: 1 })));
    expect(rows(client, 'as_replica_sync', 'session_id')).toEqual([
      {
        session_id: 'as_a',
        device_id: 'mac',
        provider: 'api',
        credential_user_id: 'u_1',
        lost: 0,
        dead: 1,
        origin: 'legacy',
        replica_seq: 0,
        partial_seq: null,
        event_id: 0,
        offline: null,
        wait_seq: 0,
      },
      {
        session_id: 'as_b',
        device_id: 'mac',
        provider: null,
        credential_user_id: null,
        lost: 0,
        dead: 1,
        origin: 'legacy',
        replica_seq: 0,
        partial_seq: null,
        event_id: 0,
        offline: null,
        wait_seq: 0,
      },
    ]);
    expect(rows(client, 'as_commands', 'id')).toEqual([]);
  });

  it('a session not ended yet ends now, lost: its work and waits are cleared; its end time is the migration’s', () => {
    using client = before();
    session(client, 'as_run', {
      status: 'running',
      turn_active: 1,
      background_tasks: 2,
      busy_since: T1,
      busy_seq: 4,
      settle_due_at: T1,
      settle_cause: 'quiet',
      interrupt_pending: 1,
      interrupt_turn: 3,
      interrupt_after: 9,
      pending_declines: json(['r1']),
      activity: 'Bash',
      activity_since: T1,
      turn_reply: json({ text: 'half' }),
      quiet_since: T0,
      recovering: json({ since: T1, kind: 'lost' }),
      usage: json({ phase: 'waiting' }),
      offline: json({ since: T1 }),
      release: json({ at: T1 }),
      last_seq: 12,
    });
    session(client, 'as_queued', { status: 'starting', recovering: json({ since: T1, kind: 'lost' }) });
    const at = Date.now();
    after(client);
    const [queued, run] = rows(client, 'as_replica_sessions', 'id');
    expect(queued).toMatchObject({ id: 'as_queued', status: 'ended', end_reason: 'lost', dead: 1, recovering: null });
    expect(run).toMatchObject({
      id: 'as_run',
      status: 'ended',
      end_reason: 'lost',
      dead: 1,
      turn_active: 0,
      background_tasks: 0,
      busy_since: null,
      settle_due_at: null,
      settle_cause: null,
      interrupt_pending: 0,
      interrupt_turn: null,
      interrupt_after: null,
      pending_declines: '[]',
      activity: null,
      activity_since: null,
      turn_reply: null,
      recovering: null,
      usage: null,
      offline: null,
      release: null,
      // What says how far it got stays.
      last_seq: 12,
      busy_seq: 4,
      quiet_since: T0,
    });
    expect(Date.parse(String(run!.ended_at))).toBeGreaterThanOrEqual(at - 1000);
    expect(String(run!.ended_at)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('the events taken by the Coordinators keep their numbers: the new ones go on after the old ones; the old tables are gone', () => {
    using client = before();
    session(client, 'as_a');
    for (const id of [3, 17]) outbox(client, id);
    insert(client, 'as_events', {
      session_id: 'as_a',
      seq: 1,
      name: 'session.started',
      payload: '{}',
      at: T0,
    });
    after(client);
    insert(client, 'as_replica_outbox', {
      session_id: 'as_a',
      owner: 'crd_1',
      kind: 'settled',
      payload: '{}',
      dedupe_key: 'dev:x',
      state: 'ready',
      created_at: T2,
    });
    expect(client.prepare('SELECT id FROM as_replica_outbox').all()).toEqual([{ id: 18 }]);
    for (const table of ['as_sessions', 'as_items', 'as_events', 'as_outbox'])
      expect(tables(client)).not.toContain(table);
  });

  it('nothing to bring over: the tables are made empty and the events count from 1', () => {
    using client = before();
    after(client);
    for (const table of [
      'as_replica_sessions',
      'as_replica_items',
      'as_replica_sync',
      'as_replica_outbox',
      'as_commands',
      'as_device_stores',
    ])
      expect(rows(client, table, 'rowid')).toEqual([]);
    insert(client, 'as_replica_outbox', {
      session_id: 'as_a',
      owner: 'crd_1',
      kind: 'settled',
      payload: '{}',
      dedupe_key: 'dev:x',
      state: 'ready',
      created_at: T2,
    });
    expect(client.prepare('SELECT id FROM as_replica_outbox').all()).toEqual([{ id: 1 }]);
  });

  it('the server migrates it with its guards: the old tables may lose their rows, nothing else', () => {
    const file = join(tempDir(), 'replica.sqlite');
    const client = before(file);
    session(client, 'as_a', { status: 'running' });
    item(client, 1, 'as_a');
    outbox(client, 1);
    client.close();
    const db = openDatabase(file, { migrationsFolder: migrationsFolder(names()), backup: false });
    try {
      expect(db.$client.prepare('SELECT count(*) AS n FROM as_replica_items').get()).toEqual({ n: 1 });
      expect(db.$client.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally {
      db.$client.close();
    }
  });
});

it('backfills Worker behavior, including archived Workers, without overriding Task permissions', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((name) => /^\d{14}_/.test(name))
    .sort();
  const migration = names.find((name) => name.endsWith('_worker_behavior'));
  expect(migration).toBeDefined();
  using client = new DatabaseSync(':memory:');
  const db = drizzle({ client });
  migrate(db, { migrationsFolder: migrationsFolder(names.filter((name) => name < migration!)) });
  const roles = ['advisor', 'review', 'verify', 'plan', 'execute', 'design', null];
  for (const role of roles) {
    insert(client, 'crd_workers', {
      coordinator_id: 'c',
      name: role ?? 'other',
      role,
      cwd: '/project',
      agent: 'claude',
      status: 'archived',
      created_at: T0,
      can_write_tasks: Number(role === 'execute'),
    });
  }
  migrate(db, { migrationsFolder: migrationsFolder(names.filter((name) => name <= migration!)) });
  expect(
    client
      .prepare(
        'SELECT role, read_only, independent_check, full_context, can_write_tasks FROM crd_workers ORDER BY rowid',
      )
      .all(),
  ).toEqual(
    roles.map((role) => ({
      role,
      read_only: Number(role === 'advisor'),
      full_context: Number(role === 'advisor'),
      independent_check: Number(role === 'review' || role === 'verify'),
      can_write_tasks: Number(role === 'execute'),
    })),
  );
});

it('drops the Worker charter and preserves registrations, sessions and assignments', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((entry) => /^\d{14}_/.test(entry))
    .sort();
  const prior = names.indexOf('20261202121146_input_history');
  expect(prior).toBeGreaterThanOrEqual(0);
  const file = join(tempDir(), 'worker.sqlite');
  const client = new DatabaseSync(file);
  migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.slice(0, prior + 1)) });
  const worker = {
    coordinator_id: 'c',
    name: 'builder',
    role: 'execute',
    cwd: '/project',
    agent: 'claude',
    model: 'sonnet',
    effort: 'high',
    can_write_tasks: 0,
    status: 'active',
    created_at: T0,
    archived_at: null,
  };
  const session = {
    coordinator_id: 'c',
    name: worker.name,
    n: 1,
    session_id: 'as_worker',
    started_at: T0,
    ended_at: null,
  };
  const assignment = { coordinator_id: 'c', task: 1, worker: worker.name, entry: 2, at: T0 };
  insert(client, 'crd_workers', { ...worker, charter: 'Old scope' });
  insert(client, 'crd_worker_sessions', session);
  insert(client, 'crd_assignments', assignment);
  client.close();
  const db = openDatabase(file, { migrationsFolder: ALL_MIGRATIONS });
  try {
    // Later Worker columns keep their defaults, including all pre-reactivation assignments.
    expect(db.$client.prepare('SELECT * FROM crd_workers').all()).toEqual([
      {
        ...worker,
        worktree: null,
        pinned_at: null,
        color: null,
        role_description: null,
        role_instructions: null,
        read_only: 0,
        independent_check: 0,
        full_context: 0,
        provider: null,
        switch_requested: 0,
        fail_streak: 0,
        tasks_after: null,
        taken_over_at: null,
        takeover_asked: 0,
        stall_key: null,
        stall_count: 0,
        stall_next_at: null,
        long_turn_key: null,
        long_turn_count: 0,
        long_turn_next_at: null,
        wait_checked_at: null,
        wait_count: 0,
        idle_reminded_for: null,
      },
    ]);
    expect(db.$client.prepare('SELECT * FROM crd_worker_sessions').all()).toEqual([
      { ...session, ended_reason: null, death_counted: 0, turns_seen: 0, failed_run: 0, settling_refused: '[]' },
    ]);
    expect(db.$client.prepare('SELECT * FROM crd_assignments').all()).toEqual([assignment]);
    expect(db.$client.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.$client.close();
  }
});

it('keeps each old Artifact number and snapshot as version one, including paths submitted twice', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((n) => /^\d{14}_/.test(n))
    .sort();
  const index = names.findIndex((n) => n.endsWith('_coordinator_artifact_versions'));
  expect(index).toBeGreaterThan(0);
  const file = join(tempDir(), 'versions.sqlite');
  const client = new DatabaseSync(file);
  migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.slice(0, index)) });
  for (const n of [1, 2]) {
    insert(client, 'crd_artifacts', {
      coordinator_id: 'c',
      n,
      worker: 'writer',
      session_id: 's',
      turn: 1,
      entry: n,
      title: 'a',
      path: '/a',
      name: 'a',
      mime: 'text/plain',
      size: n,
      sha256: 'hash',
      file_id: 'f' + n,
      created_at: T1,
    });
    insert(client, 'crd_reply_files', {
      coordinator_id: 'c',
      n,
      entry: 3,
      path: '/' + n,
      artifact: n === 1 ? 2 : null,
    });
  }
  client.close();
  using migrated = openDatabase(file, { migrationsFolder: ALL_MIGRATIONS }).$client;
  expect(migrated.prepare('SELECT n, version, file_id, cleared_at FROM crd_artifacts ORDER BY n').all()).toEqual(
    [1, 2].map((n) => ({ n, version: 1, file_id: 'f' + n, cleared_at: null })),
  );
  expect(migrated.prepare('SELECT artifact, artifact_version FROM crd_reply_files ORDER BY n').all()).toEqual([
    { artifact: 2, artifact_version: 1 },
    { artifact: null, artifact_version: null },
  ]);
});

/**
 * A plan mode session that is running and waits for the user to approve its plan (the real plan of
 * the user's own session), with an answered question before it; an issue whose session failed; a draft.
 */
function seed(client: DatabaseSync): void {
  const plan = exitPlanMode();
  insert(client, 'users', { id: 'usr_dev', username: 'dev', passwordHash: 'hash', createdAt: T0, updatedAt: T0 });
  insert(client, 'logins', { tokenHash: 'tok', userId: 'usr_dev', createdAt: T0, lastSeenAt: T1, expiresAt: T1 });
  insert(client, 'devices', {
    id: 'dsp_mac',
    name: 'mac-mini',
    version: '0.1.0',
    os: 'darwin',
    arch: 'arm64',
    claudePath: '/Users/me/.local/bin/claude',
    claudeVersion: '2.1.283',
    createdAt: T0,
    lastConnectedAt: T1,
  });
  insert(client, 'projects', {
    id: 'prj_vibench',
    deviceId: 'dsp_mac',
    name: 'vibench',
    path: '/Users/me/Code/vibench',
    currentBranch: 'master',
    createdAt: T0,
  });
  const issue = (id: string, fields: Record<string, unknown>) =>
    insert(client, 'issues', {
      id,
      projectId: 'prj_vibench',
      title: `Issue ${id}`,
      description: '  分类和看板\n',
      planMode: 0,
      workspace: 'main',
      status: 'running',
      createdAt: T0,
      updatedAt: T1,
      ...fields,
    });
  issue('iss_plan', { planMode: 1 });
  issue('iss_failed', {
    acceptanceCriteria: '能打开',
    status: 'error',
    errorText: 'Not logged in · Please run /login',
  });
  issue('iss_draft', { status: 'draft' });
  insert(client, 'issue_dependencies', { issueId: 'iss_draft', dependsOnIssueId: 'iss_plan' });

  const session = (id: string, fields: Record<string, unknown>) =>
    insert(client, 'sessions', {
      id,
      deviceId: 'dsp_mac',
      role: 'coding',
      cwd: '/Users/me/Code/vibench',
      prompt: '  分类和看板\n',
      createdAt: T0,
      updatedAt: T1,
      ...fields,
    });
  session('ses_plan', {
    issueId: 'iss_plan',
    planMode: 1,
    claudeSessionId: USER_CLAUDE_SESSION,
    status: 'running',
    turnActive: 1,
    lastSeq: 5,
    startedAt: T0,
  });
  session('ses_failed', {
    issueId: 'iss_failed',
    planMode: 0,
    claudeSessionId: 'c0ffee00-0000-4000-8000-000000000000',
    status: 'failed',
    lastSeq: 2,
    endReason: 'failed',
    exitCode: 1,
    errorMessage: 'claude exited with code 1',
    errorDetail: 'Error: boom\n    at main (cli.js:1:1)\n',
    startedAt: T0,
    endedAt: T1,
  });

  const event = (sessionId: string, seq: number, name: string, payload: unknown, problem: string | null = null) =>
    insert(client, 'session_events', { sessionId, seq, name, ts: T0, payload: json(payload), receivedAt: T0, problem });
  event('ses_plan', 1, 'session.started', { claudeSessionId: USER_CLAUDE_SESSION, permissionMode: 'plan' });
  event('ses_plan', 2, 'session.message', {
    message: {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion' }] },
    },
  });
  event('ses_plan', 3, 'session.request', { requestId: 'req_q', toolName: 'AskUserQuestion', input: {} });
  event('ses_plan', 4, 'session.request', {
    requestId: 'req_plan',
    toolName: 'ExitPlanMode',
    toolUseId: plan.toolUseId,
    input: plan.input,
  });
  event('ses_plan', 5, '', { kind: 'event', sessionId: 'ses_plan', seq: 5 }, 'Invalid input: expected string');
  event('ses_failed', 1, 'session.started', { claudeSessionId: 'c0ffee00-0000-4000-8000-000000000000' });
  event('ses_failed', 2, 'session.ended', { reason: 'failed', exitCode: 1 });

  const item = (sessionId: string, seq: number | null, data: Record<string, unknown>, fields = {}) =>
    insert(client, 'session_items', {
      sessionId,
      seq,
      kind: data.kind,
      data: json(data),
      createdAt: T0,
      updatedAt: T1,
      ...fields,
    });
  item('ses_plan', null, { kind: 'user_message', text: '  分类和看板\n', delivery: 'delivered' });
  item('ses_plan', 1, { kind: 'session_started', resumed: false, permissionMode: 'plan' });
  item(
    'ses_plan',
    2,
    { kind: 'tool_call', toolUseId: 'toolu_q', name: 'AskUserQuestion', summary: '', state: 'done' },
    { toolUseId: 'toolu_q', detail: json({ input: {}, result: { text: 'answered', truncated: false } }) },
  );
  item(
    'ses_plan',
    3,
    {
      kind: 'request',
      requestId: 'req_q',
      toolName: 'AskUserQuestion',
      state: 'answered',
      input: {},
      answer: { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] },
    },
    { requestId: 'req_q', toolUseId: 'toolu_q' },
  );
  item(
    'ses_plan',
    4,
    { kind: 'request', requestId: 'req_plan', toolName: 'ExitPlanMode', state: 'pending', input: plan.input },
    { requestId: 'req_plan', toolUseId: plan.toolUseId },
  );
  item('ses_failed', null, { kind: 'user_message', text: '  分类和看板\n', delivery: 'delivered' });
  item('ses_failed', 2, { kind: 'session_ended', reason: 'failed', exitCode: 1 });
}

type Row = Record<string, unknown>;

function tables(client: DatabaseSync): string[] {
  return client
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
}

function columnsOf(client: DatabaseSync, table: string): string[] {
  return client
    .prepare('SELECT name FROM pragma_table_info(?)')
    .all(table)
    .map((row) => String(row.name));
}

const ORDER: Record<string, string> = {
  sessions: 'id',
  session_events: 'sessionId, seq',
  session_items: 'id',
  __drizzle_migrations: 'id',
};

function rowsOf(client: DatabaseSync, table: string, columns = columnsOf(client, table)): Row[] {
  const current = columnsOf(client, table);
  const list = columns
    .map((column) =>
      column === 'acceptanceCriteria' && !current.includes(column)
        ? '"extraRequirements" AS "acceptanceCriteria"'
        : column === 'claudeSessionId' && !current.includes(column)
          ? '"agentSessionId" AS "claudeSessionId"'
          : `"${column}"`,
    )
    .join(', ');
  return client.prepare(`SELECT ${list} FROM "${table}" ORDER BY ${ORDER[table] ?? 'rowid'}`).all() as Row[];
}

/** Every row of every table, with the columns the table had at the time. */
function snapshot(client: DatabaseSync): Record<string, Row[]> {
  return Object.fromEntries(tables(client).map((table) => [table, rowsOf(client, table)]));
}

function backupsOf(file: string): string[] {
  const dir = join(file, '..');
  const name = file.split('/').pop() as string;
  return readdirSync(dir)
    .filter((entry) => entry.startsWith(`${name}.bak-`))
    .map((entry) => join(dir, entry));
}

function recordingLogger(): Logger & { lines: Array<{ message: string; fields?: Record<string, unknown> }> } {
  const lines: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const log = (message: string, fields?: Record<string, unknown>) => void lines.push({ message, fields });
  return { lines, info: log, warn: log, error: log };
}

/** A database file with the old schema and data in it, and a snapshot of every row. */
function prepareOld(): { file: string; before: Record<string, Row[]> } {
  const file = join(tempDir(), 'dev.sqlite');
  const client = createOldDatabase(file);
  const before = snapshot(client);
  client.close();
  return { file, before };
}

function readOnly(file: string): DatabaseSync {
  return openDatabaseReadOnly(file);
}

function appliedMigrations(client: DatabaseSync): string[] {
  return rowsOf(client, '__drizzle_migrations', ['name']).map((row) => String(row.name));
}

describe('迁移前备份，没有待执行的迁移时什么都不做', () => {
  it('迁移之前自动备份一份完整的快照，还在 WAL 里没有写回的内容也在里面；日志里有备份的路径', () => {
    const file = join(tempDir(), 'dev.sqlite');
    // Kept open, like a server that crashed: what it wrote is still only in the WAL.
    const writer = createOldDatabase(file);
    writer.exec('PRAGMA wal_autocheckpoint = 0');
    insert(writer, 'session_items', {
      sessionId: 'ses_plan',
      seq: null,
      kind: 'interrupt',
      data: json({ kind: 'interrupt' }),
      createdAt: T1,
      updatedAt: T1,
    });
    const before = snapshot(writer);
    expect(statSync(`${file}-wal`).size).toBeGreaterThan(0);

    const logger = recordingLogger();
    const db = openDatabase(file, {
      migrationsFolder: migrationsFolder([...OLD, REBUILD]),
      logger,
      now: () => new Date('2026-09-30T03:30:05.000Z'),
    });
    db.$client.close();
    writer.close();

    const backup = `${file}.bak-20260930T033005Z-before-${REBUILD}`;
    expect(backupsOf(file)).toEqual([backup]);
    const copy = readOnly(backup);
    expect(snapshot(copy)).toEqual(before);
    expect(appliedMigrations(copy)).toEqual(OLD);
    expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    copy.close();
    expect(logger.lines).toContainEqual({
      message: 'database backed up before migrating',
      fields: expect.objectContaining({ backup, migrations: [REBUILD] }),
    });
  });

  it('没有待执行的迁移时不备份，也不改动数据库', () => {
    const { file } = prepareOld();
    const folder = migrationsFolder([...OLD, REBUILD]);
    openDatabase(file, { migrationsFolder: folder, logger: recordingLogger() }).$client.close();
    const backups = backupsOf(file);
    const client = readOnly(file);
    const after = snapshot(client);
    client.close();

    const logger = recordingLogger();
    openDatabase(file, { migrationsFolder: folder, logger }).$client.close();

    expect(backupsOf(file)).toEqual(backups);
    const again = readOnly(file);
    expect(snapshot(again)).toEqual(after);
    again.close();
    expect(logger.lines).toEqual([]);
  });

  it('内存里的数据库（测试用）照常建表，不备份', () => {
    const db = openDatabase(':memory:', { migrationsFolder: migrationsFolder([...OLD, REBUILD]) });
    expect(columnsOf(db.$client, 'sessions')).toContain('previousSessionId');
    expect(appliedMigrations(db.$client)).toEqual([...OLD, REBUILD]);
    db.$client.close();
  });

  it('为什么要关外键：外键开着时，这个迁移的 DROP TABLE 会删光 session_events 和 session_items', () => {
    const { file } = prepareOld();
    const client = new DatabaseSync(file);
    client.exec('PRAGMA foreign_keys = ON');
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...OLD, REBUILD]) });

    expect(client.prepare('SELECT count(*) AS n FROM sessions').get()).toEqual({ n: 2 });
    expect(client.prepare('SELECT count(*) AS n FROM session_events').get()).toEqual({ n: 0 });
    expect(client.prepare('SELECT count(*) AS n FROM session_items').get()).toEqual({ n: 0 });
    client.close();
  });

  it('Server 用完整的迁移链建库：迁移目录里的每个迁移按名字的顺序执行一次', () => {
    const db = openDatabase(':memory:', { migrationsFolder: ALL_MIGRATIONS });
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    expect(names.slice(0, 3)).toEqual([...OLD, REBUILD]);
    expect(appliedMigrations(db.$client)).toEqual(names);
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.$client.close();
  });
});

describe('迁移出了问题：抛错，数据库整个撤销回迁移之前，备份完好', () => {
  /** Runs openDatabase with a migration that goes wrong, returns the error. */
  function failingMigration(sql: string) {
    const { file, before } = prepareOld();
    const folder = migrationsFolder(OLD, { '20260930090000_goes_wrong': sql });
    let error: Error | undefined;
    try {
      openDatabase(file, { migrationsFolder: folder, logger: recordingLogger() });
    } catch (caught) {
      error = caught as Error;
    }
    return { file, before, error };
  }

  function expectUnchanged(file: string, before: Record<string, Row[]>): void {
    const client = readOnly(file);
    expect(snapshot(client)).toEqual(before);
    expect(appliedMigrations(client)).toEqual(OLD);
    client.close();
  }

  function expectBackupIntact(file: string, error: Error | undefined, before: Record<string, Row[]>): void {
    const [backup] = backupsOf(file);
    expect(backup).toBeDefined();
    expect(error?.message).toContain(backup);
    const copy = readOnly(backup as string);
    expect(snapshot(copy)).toEqual(before);
    copy.close();
  }

  it('迁移后某张表少了行：错误里写明是哪张表、少了几行、备份在哪里', () => {
    const { file, before, error } = failingMigration("DELETE FROM `session_items` WHERE `kind` = 'tool_call';");

    expect(error?.message).toMatch(/session_items.*7.*6/);
    expectUnchanged(file, before);
    expectBackupIntact(file, error, before);
  });

  it('迁移删掉了一张有数据的表：按少了全部的行处理', () => {
    const { file, before, error } = failingMigration('DROP TABLE `issue_dependencies`;');

    expect(error?.message).toMatch(/issue_dependencies/);
    expectUnchanged(file, before);
    expectBackupIntact(file, error, before);
  });

  it('迁移留下了违反外键的行：错误里写明是哪张表', () => {
    const { file, before, error } = failingMigration(
      "INSERT INTO `session_items` (`sessionId`, `kind`, `data`, `createdAt`, `updatedAt`) VALUES ('ses_gone', 'interrupt', '{}', 'x', 'x');",
    );

    expect(error?.message).toMatch(/foreign key.*session_items/i);
    expectUnchanged(file, before);
    expectBackupIntact(file, error, before);
  });

  it('迁移的 SQL 执行出错', () => {
    const { file, before, error } = failingMigration(
      'ALTER TABLE `sessions` ADD `transcriptPath` text;\n--> statement-breakpoint\nTHIS IS NOT SQL;',
    );

    expect(error).toBeDefined();
    expectUnchanged(file, before);
    expectBackupIntact(file, error, before);
  });

  it('备份失败时不迁移', () => {
    const { file, before } = prepareOld();
    const now = () => new Date('2026-09-30T03:30:05.000Z');
    // VACUUM INTO refuses to write over a file that is already there.
    writeFileSync(`${file}.bak-20260930T033005Z-before-${REBUILD}`, 'in the way');

    expect(() =>
      openDatabase(file, { migrationsFolder: migrationsFolder([...OLD, REBUILD]), logger: recordingLogger(), now }),
    ).toThrow(/backup/i);
    expectUnchanged(file, before);
  });
});

describe('迁移删掉的行', () => {
  it('迁移只能从它写明的表里删行，没写明的照样整个撤销', () => {
    const file = join(tempDir(), 'declared.sqlite');
    const db = openDatabase(file, { migrationsFolder: ALL_MIGRATIONS }).$client;
    insert(db, 'users', { id: 'usr_declared', username: 'test', passwordHash: 'hash', createdAt: T0, updatedAt: T0 });
    insert(db, 'logins', { tokenHash: 'one', userId: 'usr_declared', createdAt: T0, lastSeenAt: T0, expiresAt: T1 });
    insert(db, 'passkey_links', { id: 'pkl_x', tokenHash: 'x'.repeat(64), createdAt: T0, expiresAt: T1 });
    db.close();
    const names = readdirSync(ALL_MIGRATIONS).filter((name) => /^\d{14}_/.test(name));
    const undeclared = migrationsFolder(names, {
      '29990101000000_drop_links': '-- vibench:removes-rows logins\nDELETE FROM passkey_links;',
    });
    expect(() => openDatabase(file, { migrationsFolder: undeclared })).toThrow(/rows would be lost: passkey_links/);
    const declared = migrationsFolder(names, {
      '29990101000000_drop_logins':
        '-- vibench:removes-rows logins, passkey_links\nDELETE FROM logins;\n--> statement-breakpoint\nDELETE FROM passkey_links;',
    });
    const upgraded = openDatabase(file, { migrationsFolder: declared }).$client;
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM logins').get()?.n).toBe(0);
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM passkey_links').get()?.n).toBe(0);
    expect(upgraded.prepare('SELECT COUNT(*) AS n FROM users').get()?.n).toBe(1);
    upgraded.close();
  });
});

describe('20261111140846_plan_version_ended_as：plan 版本的状态存到版本上', () => {
  const NAME = '20261111140846_plan_version_ended_as';

  it('没做决定的 plan 版本按请求回填：作废的是 cancelled，回答过的和找不到请求的是 closed，还在等的为空；做过决定的和产物不动', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const before = names.slice(0, names.indexOf(NAME));
    expect(before.length).toBeGreaterThan(0);
    // Only the rows the backfill reads: no issue, session or file behind them.
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    insert(client, 'issue_items', { id: 'ii_plan', issueId: 'iss', type: 'plan', createdAt: T0, updatedAt: T0 });
    insert(client, 'issue_items', {
      id: 'ii_art',
      issueId: 'iss',
      type: 'artifact',
      name: 'a.html',
      createdAt: T0,
      updatedAt: T0,
    });
    const version = (id: string, n: number, fields: Record<string, unknown> = {}) =>
      insert(client, 'issue_item_versions', {
        id,
        issueItemId: 'ii_plan',
        version: n,
        content: '# P',
        sessionId: 'ses',
        requestId: `req_${id}`,
        annotations: '[]',
        createdAt: T0,
        updatedAt: T0,
        ...fields,
      });
    const request = (versionId: string, state: string) =>
      insert(client, 'session_items', {
        sessionId: 'ses',
        kind: 'request',
        requestId: `req_${versionId}`,
        issueItemVersionId: versionId,
        data: json({ kind: 'request', requestId: `req_${versionId}`, state }),
        createdAt: T0,
        updatedAt: T0,
      });
    version('v_cancelled', 1);
    request('v_cancelled', 'cancelled');
    version('v_answered', 2);
    request('v_answered', 'answered');
    version('v_missing', 3);
    version('v_executed', 4, { decision: 'execute', decidedAt: T1 });
    request('v_executed', 'answered');
    version('v_revised', 5, { decision: 'revise', decidedAt: T1 });
    request('v_revised', 'cancelled');
    version('v_pending', 6);
    request('v_pending', 'pending');
    insert(client, 'issue_item_versions', {
      id: 'v_art',
      issueItemId: 'ii_art',
      version: 1,
      content: '',
      sessionId: 'ses',
      annotations: '[]',
      createdAt: T0,
      updatedAt: T0,
    });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });
    expect(client.prepare('SELECT id, endedAs FROM issue_item_versions ORDER BY id').all()).toEqual([
      { id: 'v_answered', endedAs: 'closed' },
      { id: 'v_art', endedAs: null },
      { id: 'v_cancelled', endedAs: 'cancelled' },
      { id: 'v_executed', endedAs: null },
      { id: 'v_missing', endedAs: 'closed' },
      { id: 'v_pending', endedAs: null },
      { id: 'v_revised', endedAs: null },
    ]);
    client.close();
  });
});

describe('20261111192804_auto_queue：改代码的会话、主分支的持有与排队', () => {
  const NAME = '20261111192804_auto_queue';

  it('writesCode 按来源回填：执行、验收、合并和直接执行的初始会话是 true；plan mode、规划、设计、手动、Code Review、Reporter 是 false', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const before = names.slice(0, names.indexOf(NAME));
    expect(before.length).toBeGreaterThan(0);
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    const session = (id: string, source: string, purpose: string | null, planMode = 0) =>
      insert(client, 'sessions', {
        id,
        issueId: 'iss',
        deviceId: 'dsp',
        role: source === 'report' ? 'side' : 'coding',
        cwd: '/p',
        prompt: 'p',
        planMode,
        name: id,
        source,
        purpose,
        status: 'ended',
        createdAt: T0,
        updatedAt: T0,
      });
    session('execute', 'execute', null);
    session('legacy_check', 'acceptance', null);
    session('merge', 'merge', null);
    session('start_default', 'start', 'default');
    session('start_default_plan_mode', 'start', 'default', 1);
    session('start_unknown', 'start', null);
    session('start_planning', 'start', 'planning', 1);
    session('start_design', 'start', 'design');
    session('manual', 'manual', null);
    session('review', 'review', null);
    session('report', 'report', null);
    insert(client, 'issues', {
      id: 'iss',
      number: 1,
      taskBranch: 'b',
      projectId: 'p',
      categoryId: 'c',
      title: 't',
      description: 'd',
      planMode: 0,
      workspace: 'main',
      status: 'running',
      createdAt: T0,
      updatedAt: T0,
    });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });
    expect(
      Object.fromEntries(
        (client.prepare('SELECT id, writesCode FROM sessions').all() as { id: string; writesCode: number }[]).map(
          (row) => [row.id, row.writesCode],
        ),
      ),
    ).toEqual({
      execute: 1,
      legacy_check: 1,
      merge: 1,
      start_default: 1,
      start_default_plan_mode: 0,
      start_unknown: 0,
      start_planning: 0,
      start_design: 0,
      manual: 0,
      review: 0,
      report: 0,
    });
    expect(client.prepare('SELECT autoMerge, mainReleasedAt, mainReclaimedAt FROM issues').get()).toEqual({
      autoMerge: 0,
      mainReleasedAt: null,
      mainReclaimedAt: null,
    });
    expect(client.prepare('SELECT count(*) AS n FROM issue_queue').get()).toEqual({ n: 0 });
    client.close();
  });
});

describe('20261112102405_background_wait：会话记下等后台任务的起点和超时停掉的任务', () => {
  const NAME = '20261112102405_background_wait';

  it('只加两列，不回填：进行中的会话（包括回合已结束、后台任务还在跑的）两列都是空，其余字段不变', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const before = names.slice(0, names.indexOf(NAME));
    expect(before.length).toBeGreaterThan(0);
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    const session = (id: string, fields: Record<string, unknown>) =>
      insert(client, 'sessions', {
        id,
        issueId: 'iss',
        deviceId: 'dsp',
        role: 'coding',
        cwd: '/p',
        prompt: 'p',
        planMode: 0,
        name: id,
        source: 'start',
        status: 'running',
        createdAt: T0,
        updatedAt: T0,
        ...fields,
      });
    session('waiting', { turnActive: 0, backgroundTasks: 2, turnCount: 3 });
    session('working', { turnActive: 1, backgroundTasks: 1 });
    session('ended', { status: 'ended', endedAt: T1 });
    const columns = 'id, status, turnActive, backgroundTasks, turnCount';
    const kept = client.prepare(`SELECT ${columns} FROM sessions ORDER BY id`).all();
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });
    expect(client.prepare(`SELECT ${columns} FROM sessions ORDER BY id`).all()).toEqual(kept);
    expect(client.prepare('SELECT id, backgroundWaitSince, backgroundStop FROM sessions ORDER BY id').all()).toEqual([
      { id: 'ended', backgroundWaitSince: null, backgroundStop: null },
      { id: 'waiting', backgroundWaitSince: null, backgroundStop: null },
      { id: 'working', backgroundWaitSince: null, backgroundStop: null },
    ]);
    client.close();
  });
});

describe('20261113105836_vibench_home：设备上报的 Vibench 根目录', () => {
  const NAME = '20261113105836_vibench_home';

  it('只加一列，不回填：已有设备（包括报过 HOME 的）都是空，下次 hello 才写；其余字段不变', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const before = names.slice(0, names.indexOf(NAME));
    expect(before.length).toBeGreaterThan(0);
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    const device = (id: string, fields: Record<string, unknown>) =>
      insert(client, 'devices', {
        id,
        name: id,
        version: '0.1.0',
        os: 'darwin',
        arch: 'arm64',
        createdAt: T0,
        ...fields,
      });
    device('dsp_master', {
      home: '/Users/me',
      claudeProxy: 'http://127.0.0.1:7897',
      autoUpdate: 1,
      lastConnectedAt: T1,
    });
    device('dsp_sub', { home: '/Users/sub', sshPublicKey: 'ssh-ed25519 AAAA', removedAt: T1 });
    device('dsp_old', {});
    const kept = client.prepare('SELECT * FROM devices ORDER BY id').all();
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });
    expect(client.prepare('SELECT * FROM devices ORDER BY id').all()).toEqual(
      kept.map((row) => ({ ...row, vibenchHome: null })),
    );
    client.close();
  });
});

describe('20261113132231_pairing_adopt：配对码可以领养已有的设备', () => {
  const NAME = '20261113132231_pairing_adopt';

  it('只加一列，不回填：已有的配对码（用过的、没用的）都是空，其余字段不变；新列指向 devices', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const before = names.slice(0, names.indexOf(NAME));
    expect(before.length).toBeGreaterThan(0);
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    insert(client, 'devices', {
      id: 'dsp_sub',
      name: 'sub',
      version: '0.1.0',
      os: 'darwin',
      arch: 'arm64',
      createdAt: T0,
      tokenHash: 'h',
    });
    insert(client, 'pairing_codes', {
      id: 'pair_used',
      codeHash: 'a',
      name: 'sub',
      createdAt: T0,
      expiresAt: T1,
      usedAt: T1,
      deviceId: 'dsp_sub',
    });
    insert(client, 'pairing_codes', { id: 'pair_open', codeHash: 'b', createdAt: T0, expiresAt: T1 });
    const kept = client.prepare('SELECT * FROM pairing_codes ORDER BY id').all();
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });
    expect(client.prepare('SELECT * FROM pairing_codes ORDER BY id').all()).toEqual(
      kept.map((row) => ({ ...row, adoptDeviceId: null })),
    );
    expect(
      client
        .prepare(
          'SELECT "table", "from", "to" FROM pragma_foreign_key_list(\'pairing_codes\') WHERE "from" = \'adoptDeviceId\'',
        )
        .all(),
    ).toEqual([{ table: 'devices', from: 'adoptDeviceId', to: 'id' }]);
    client.close();
  });
});
describe('20261116091032_agent_preset_usage：使用时间回填', () => {
  const NAME = '20261116091032_agent_preset_usage';
  for (const lastUsedId of ['middle', null, 'missing']) {
    it(`保留顺序，lastUsedId=${lastUsedId}，删列并补齐时间`, () => {
      const names = readdirSync(ALL_MIGRATIONS)
        .filter((name) => /^\d{14}_/.test(name))
        .sort();
      const before = names.filter((name) => name < NAME);
      const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
      migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
      const presets = ['last', 'middle', 'first'].map((id) => ({
        id,
        agent: 'codex',
        model: id,
        modelName: id,
        effort: null,
      }));
      insert(client, 'agent_presets', { userId: 'user', presets: json(presets), lastUsedId });
      insert(client, 'agent_presets', { userId: 'empty', presets: '[]', lastUsedId: null });
      const started = new Date().toISOString();
      migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });
      const ended = new Date().toISOString();
      const row = client.prepare("SELECT presets FROM agent_presets WHERE userId = 'user'").get()!;
      const filled = JSON.parse(row.presets as string);
      expect(filled.map((p: { id: string }) => p.id)).toEqual(['last', 'middle', 'first']);
      filled.forEach((p: { usedAt: string | null; deletedAt: string | null }, i: number) => {
        expect(p).toEqual({
          ...presets[i],
          usedAt: lastUsedId === presets[i]!.id ? expect.any(String) : null,
          deletedAt: null,
        });
        if (p.usedAt) {
          expect(p.usedAt >= started).toBe(true);
          expect(p.usedAt <= ended).toBe(true);
        }
      });
      expect(client.prepare("SELECT presets FROM agent_presets WHERE userId = 'empty'").get()!.presets).toBe('[]');
      expect(
        client
          .prepare('PRAGMA table_info(agent_presets)')
          .all()
          .map((c) => c.name),
      ).toEqual(['userId', 'presets']);
      client.close();
    });
  }
});

describe('20261217033610_setup_guide：已经在用的安装不进设置向导', () => {
  const NAME = '20261217033610_setup_guide';
  const before = () =>
    readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name) && name < NAME)
      .sort();

  function migrated(fill: (client: DatabaseSync) => void) {
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before()) });
    fill(client);
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before(), NAME]) });
    const rows = client.prepare('SELECT * FROM setup_guide').all();
    client.close();
    return rows;
  }
  const user = (client: DatabaseSync) =>
    insert(client, 'users', { id: 'usr_1', username: USERNAME, passwordHash: 'x', createdAt: T0, updatedAt: T0 });

  it('有项目：每个用户直接算完成', () => {
    const started = new Date().toISOString();
    const rows = migrated((client) => {
      user(client);
      insert(client, 'projects', { id: 'prj_1', deviceId: 'dev_1', name: 'demo', path: '/demo', createdAt: T0 });
    });
    expect(rows).toHaveLength(1);
    expect({ ...rows[0] }).toEqual({
      userId: 'usr_1',
      skipped: '[]',
      defaultsConfirmedAt: null,
      firstCoordinatorId: null,
      closedAt: null,
      cardDismissedAt: null,
      completedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      acknowledgedRevision: 1,
    });
    expect((rows[0]!.completedAt as string) >= started).toBe(true);
  });

  it('有账号、没有项目：不插行，照样进向导', () => {
    expect(migrated(user)).toEqual([]);
  });

  it('空库：不插行', () => {
    expect(migrated(() => {})).toEqual([]);
  });
});

describe('20261225041801_setup_guide_app：第 7 步只出现在还没走完向导的人那里', () => {
  const NAME = '20261225041801_setup_guide_app';

  function migrated(fill: (client: DatabaseSync) => void) {
    const before = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name) && name < NAME)
      .sort();
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    fill(client);
    const held = client.prepare('SELECT * FROM setup_guide').all().map((row) => ({ ...row }));
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });
    const rows = client.prepare('SELECT * FROM setup_guide').all().map((row) => ({ ...row }));
    client.close();
    return { held, rows };
  }
  const row = (completedAt: string | null) => (client: DatabaseSync) => {
    insert(client, 'users', { id: 'usr_1', username: USERNAME, passwordHash: 'x', createdAt: T0, updatedAt: T0 });
    insert(client, 'setup_guide', {
      userId: 'usr_1',
      skipped: json(['permissions', 'phone']),
      defaultsConfirmedAt: T0,
      firstCoordinatorId: 'crd_1',
      completedAt,
      acknowledgedRevision: 1,
    });
  };
  /** Every fact there: only what is stored can still leave something to do. */
  const state = (stored: Record<string, unknown>) =>
    guideState(
      {
        permissionsGranted: null,
        agents: [{ agent: 'claude', ready: true }],
        coordinatorAgents: ['claude'],
        preferenceFile: 'present',
        phoneLinked: false,
        projects: 1,
        firstRunDelivered: true,
      },
      { ...stored, skipped: JSON.parse(stored.skipped as string) } as unknown as Decisions,
    );

  it('走完了的：别的列不变，照旧算完成', () => {
    const { held, rows } = migrated(row(T1));
    expect(rows).toEqual([{ ...held[0], appInstalledAt: null }]);
    expect(state(rows[0]!)).toMatchObject({ complete: true, remaining: 0 });
  });

  it('停在第 6 步的：还差第 7 步', () => {
    const { rows } = migrated(row(null));
    const { steps, remaining } = state(rows[0]!);
    expect(remaining).toBe(1);
    expect(steps.at(-1)).toEqual({ id: 'app', status: 'todo' });
  });

  it('没有行的：不插行', () => {
    expect(migrated(() => {}).rows).toEqual([]);
  });
});

describe('_coordinator_file_bytes：内容相同的文件只存一份字节', () => {
  const NAME = readdirSync(ALL_MIGRATIONS).find((name) => name.endsWith('_coordinator_file_bytes'))!;

  function migrated(files: { id: string; sha256: string; bytes: Buffer }[]) {
    const before = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name) && name < NAME)
      .sort();
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    for (const { id, sha256, bytes } of files)
      insert(client, 'coordinator_files', {
        id,
        coordinatorId: 'crd_1',
        name: `${id}.txt`,
        mime: 'text/plain',
        size: bytes.length,
        sha256,
        bytes,
        createdAt: T0,
      });
    const held = client.prepare('SELECT * FROM coordinator_files ORDER BY id').all();
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });
    return { client, held };
  }
  const file = (id: string, text: string) => {
    const bytes = Buffer.from(text);
    return { id, sha256: createHash('sha256').update(bytes).digest('hex'), bytes };
  };

  it('每个文件的内容和别的列都不变，相同的内容只剩一行，空文件也在', () => {
    const { client, held } = migrated([file('a', 'same'), file('b', 'same'), file('c', 'other'), file('d', '')]);
    const now = client
      .prepare('SELECT f.*, b.bytes FROM coordinator_files f JOIN coordinator_file_bytes b USING (sha256) ORDER BY f.id')
      .all();
    expect(now).toEqual(held);
    expect(client.prepare('SELECT count(*) n FROM coordinator_file_bytes').get()).toEqual({ n: 3 });
    client.close();
  });

  it('两个文件记着同一个 SHA-256、内容却不同：整个撤销，不丢任何一份', () => {
    expect(() => migrated([file('a', 'same'), { ...file('b', 'else'), sha256: file('a', 'same').sha256 }])).toThrow();
  });
});

describe('20261116153202_issue_choice_preset_usage：补记上次新建 Issue 的选择', () => {
  const NAME = '20261116153202_issue_choice_preset_usage';
  for (const scenario of [
    'match',
    'missing-preset',
    'removed',
    'no-choices',
    'null-effort',
    'different-effort',
  ] as const) {
    it(`${scenario}：只更新本账号匹配的未移除组合，GET 按补记的时间排序`, async () => {
      const names = readdirSync(ALL_MIGRATIONS)
        .filter((name) => /^\d{14}_/.test(name))
        .sort();
      const before = names.filter((name) => name < NAME);
      const dbPath = join(tempDir(), 'presets.sqlite');
      const db = openDatabase(dbPath, { migrationsFolder: migrationsFolder(before), backup: false });
      const client = db.$client;
      const userId = 'migration-user';
      insert(client, 'users', { id: userId, username: USERNAME, passwordHash: 'unused', createdAt: T0, updatedAt: T0 });
      const preset = {
        id: 'chosen',
        agent: 'claude',
        model: 'claude-opus-5-5',
        modelName: 'Opus 5.5',
        effort: scenario === 'null-effort' ? null : 'xhigh',
        usedAt: null,
        deletedAt: scenario === 'removed' ? T1 : null,
      };
      const presets = [preset, { ...preset, id: 'previous', effort: 'high', usedAt: T1, deletedAt: null }];
      insert(client, 'agent_presets', { userId, presets: json(presets) });
      insert(client, 'users', { id: 'other', username: 'other', passwordHash: 'unused', createdAt: T0, updatedAt: T0 });
      insert(client, 'agent_presets', { userId: 'other', presets: json(presets) });
      if (scenario !== 'no-choices')
        insert(client, 'issue_choices', {
          userId,
          updatedAt: T0,
          choices: json({
            agent: preset.agent,
            model: scenario === 'missing-preset' ? 'other' : preset.model,
            effort: scenario === 'different-effort' ? null : preset.effort,
            executeAgent: preset.agent,
            executeModel: preset.model,
            executeEffort: 'high',
          }),
        });
      const choicesBefore = client.prepare('SELECT * FROM issue_choices').all();
      const started = new Date().toISOString();
      migrate(db, { migrationsFolder: migrationsFolder([...before, NAME]) });
      const ended = new Date().toISOString();
      const filled = JSON.parse(
        client.prepare('SELECT presets FROM agent_presets WHERE userId = ?').get(userId)!.presets as string,
      );
      const matches = scenario === 'match' || scenario === 'null-effort';
      expect(filled).toEqual([{ ...preset, usedAt: matches ? expect.any(String) : null }, presets[1]]);
      if (matches) {
        expect(filled[0].usedAt >= started).toBe(true);
        expect(filled[0].usedAt <= ended).toBe(true);
      }
      expect(client.prepare('SELECT * FROM issue_choices').all()).toEqual(choicesBefore);
      expect(client.prepare("SELECT presets FROM agent_presets WHERE userId = 'other'").get()!.presets).toBe(
        json(presets),
      );
      client.close();
      // Start the current runtime only after checking this migration on its own.
      const server = await startTestServer({ dbPath }, undefined, {
        openDatabase: (path) => openDatabase(path, { migrationsFolder: ALL_MIGRATIONS, backup: false }),
      });
      const response = await server.api.get('/api/agent-presets');
      expect(response.status).toBe(200);
      expect(response.body.presets.map((p: { id: string }) => p.id)).toEqual(
        matches ? ['chosen', 'previous'] : scenario === 'removed' ? ['previous'] : ['previous', 'chosen'],
      );
      expect(response.body.lastUsedId).toBe(matches ? 'chosen' : 'previous');
    });
  }
});

describe('20261119152149_background_stop_not_attention：background_stopped 不再是等待原因', () => {
  const NAME = '20261119152149_background_stop_not_attention';

  it('还停在它上面的 Issue 按引起它的回报重新结算（待你确认、通过进 In Review）；搁置、回报的 outcome、外观设置里的它一并换掉；别的不动', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const before = names.slice(0, names.indexOf(NAME));
    expect(before.length).toBeGreaterThan(0);
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    for (const [id, projectId, type, position] of [
      ['prog', 'p', 'in_progress', 0],
      ['review-b', 'p', 'in_review', 1],
      ['review-a', 'p', 'in_review', 0],
      ['other-review', 'q', 'in_review', 0],
    ] as const)
      insert(client, 'categories', {
        id,
        projectId,
        name: id,
        type,
        description: '',
        position,
        createdAt: T0,
        updatedAt: T0,
      });
    let number = 0;
    const issue = (id: string, fields: Record<string, unknown>) =>
      insert(client, 'issues', {
        id,
        projectId: 'p',
        categoryId: 'prog',
        number: ++number,
        taskBranch: id,
        title: id,
        description: '',
        planMode: 0,
        workspace: 'main',
        status: 'running',
        createdAt: T0,
        updatedAt: T0,
        ...fields,
      });
    const report = (id: string, fields: Record<string, unknown>) =>
      insert(client, 'session_reports', {
        id,
        issueId: 'any',
        sessionId: 'ses',
        reporterSessionId: 'rep',
        turn: 1,
        verification: 'none',
        conclusion: id,
        status: 'applied',
        outcome: json({ attention: 'background_stopped' }),
        createdAt: T0,
        ...fields,
      });
    const stopped = (id: string, reportId: string | null) =>
      issue(id, {
        attentionReason: 'background_stopped',
        attentionSince: T1,
        attentionNote: 'pnpm test',
        attentionReportId: reportId,
        attentionActivityId: `act_${id}`,
      });
    report('r_needs', {
      development: 'done',
      verification: 'done',
      verdict: 'needs_user',
      confirmItems: json(['看一眼']),
    });
    report('r_pass', { verification: 'done', verdict: 'pass' });
    report('r_fail', { verification: 'done', verdict: 'fail' });
    report('r_dev', { development: 'done' });
    report('r_none', { development: 'none' });
    report('r_other', { development: 'done', outcome: json({ followUp: 'verification' }) });
    stopped('needs', 'r_needs');
    stopped('pass', 'r_pass');
    stopped('fail', 'r_fail');
    stopped('dev', 'r_dev');
    stopped('none', 'r_none');
    stopped('no_report', null);
    issue('shelved', { shelvedReason: 'background_stopped', shelvedAt: T1 });
    issue('question', {
      attentionReason: 'question',
      attentionSince: T1,
      attentionNote: null,
      attentionReportId: null,
    });
    insert(client, 'appearance_settings', {
      userId: 'u1',
      settings: json({ preset: 'signal', colors: {}, reasons: { background_stopped: 'fault', turn_end: 'decide' } }),
      updatedAt: T0,
    });
    insert(client, 'appearance_settings', {
      userId: 'u2',
      settings: json({ preset: 'signal', colors: {}, reasons: {} }),
      updatedAt: T0,
    });

    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });

    const columns =
      'id, status, categoryId, attentionReason, attentionSince, attentionNote, attentionReportId, attentionActivityId, shelvedReason';
    const rows = Object.fromEntries(
      (client.prepare(`SELECT ${columns} FROM issues`).all() as { id: string }[]).map(({ id, ...rest }) => [id, rest]),
    );
    const kept = (id: string, reportId: string | null) => ({
      attentionSince: T1,
      attentionNote: null,
      attentionReportId: reportId,
      attentionActivityId: `act_${id}`,
      shelvedReason: null,
    });
    expect(rows).toEqual({
      needs: {
        status: 'pending_acceptance',
        categoryId: 'review-a',
        attentionReason: 'verification_needs_user',
        ...kept('needs', 'r_needs'),
      },
      pass: {
        status: 'pending_acceptance',
        categoryId: 'review-a',
        attentionReason: 'verification_passed',
        ...kept('pass', 'r_pass'),
      },
      fail: {
        status: 'running',
        categoryId: 'prog',
        attentionReason: 'verification_failed',
        ...kept('fail', 'r_fail'),
      },
      dev: { status: 'running', categoryId: 'prog', attentionReason: 'development_done', ...kept('dev', 'r_dev') },
      none: { status: 'running', categoryId: 'prog', attentionReason: 'turn_end', ...kept('none', 'r_none') },
      no_report: { status: 'running', categoryId: 'prog', attentionReason: 'turn_end', ...kept('no_report', null) },
      shelved: {
        status: 'running',
        categoryId: 'prog',
        attentionReason: null,
        attentionSince: null,
        attentionNote: null,
        attentionReportId: null,
        attentionActivityId: null,
        shelvedReason: 'turn_end',
      },
      question: {
        status: 'running',
        categoryId: 'prog',
        attentionReason: 'question',
        attentionSince: T1,
        attentionNote: null,
        attentionReportId: null,
        attentionActivityId: null,
        shelvedReason: null,
      },
    });
    const outcomes = Object.fromEntries(
      (client.prepare('SELECT id, outcome FROM session_reports').all() as { id: string; outcome: string }[]).map(
        ({ id, outcome }) => [id, JSON.parse(outcome)],
      ),
    );
    expect(outcomes).toEqual({
      r_needs: { verdict: 'needs_user' },
      r_pass: { verdict: 'pass' },
      r_fail: { verdict: 'fail' },
      r_dev: { attention: 'development_done' },
      r_none: { attention: 'turn_end' },
      r_other: { followUp: 'verification' },
    });
    const settings = Object.fromEntries(
      (
        client.prepare('SELECT userId, settings FROM appearance_settings').all() as {
          userId: string;
          settings: string;
        }[]
      ).map(({ userId, settings }) => [userId, JSON.parse(settings)]),
    );
    expect(settings).toEqual({
      u1: { preset: 'signal', colors: {}, reasons: { turn_end: 'decide' } },
      u2: { preset: 'signal', colors: {}, reasons: {} },
    });
    client.close();
  });
});

describe('20261124140140_item_last_version：item 记下出现过的最大版本号，删掉的号不再用', () => {
  const NAME = '20261124140140_item_last_version';

  it('按现有的最大版本号回填：plan 是它最大的那一版，有空号的产物照最大的号，附件是 1，没有版本的 item 是 0', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    expect(names).toContain(NAME);
    const before = names.slice(0, names.indexOf(NAME));
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    const item = (id: string, type: string, name: string | null) =>
      insert(client, 'issue_items', { id, issueId: 'iss', type, name, createdAt: T0, updatedAt: T0 });
    const version = (itemId: string, number: number) =>
      insert(client, 'issue_item_versions', {
        id: `${itemId}_v${number}`,
        issueItemId: itemId,
        version: number,
        content: '',
        annotations: '[]',
        createdAt: T0,
        updatedAt: T0,
      });
    item('plan', 'plan', null);
    for (const n of [1, 2, 3]) version('plan', n);
    // Versions 2 and 3 went with the session that submitted them.
    item('gap', 'artifact', 'a.html');
    for (const n of [1, 4]) version('gap', n);
    item('attachment', 'attachment', 'shot.png');
    version('attachment', 1);
    item('empty', 'artifact', 'b.html');

    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder([...before, NAME]) });

    const rows = client.prepare('SELECT id, lastVersion FROM issue_items').all() as {
      id: string;
      lastVersion: number;
    }[];
    expect(Object.fromEntries(rows.map(({ id, lastVersion }) => [id, lastVersion]))).toEqual({
      plan: 3,
      gap: 4,
      attachment: 1,
      empty: 0,
    });
    // The versions themselves stay as they were.
    expect(client.prepare('SELECT count(*) AS n FROM issue_item_versions').get()).toEqual({ n: 6 });
    client.close();
  });
});

describe('_issue_sessions_columns: the replica gets the columns the Issue sessions need (运行时分层第 6 期 A2)', () => {
  const names = () =>
    readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
  const migration = () => names().find((name) => name.endsWith('_issue_sessions_columns'))!;

  it('only adds: the rows keep their values, the new columns read as their defaults, and the two indexes are made', () => {
    expect(migration()).toBeDefined();
    const before = names().filter((name) => name < migration());
    const file = join(tempDir(), 'replica-columns.sqlite');
    const client = new DatabaseSync(file);
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(before) });
    insert(client, 'as_replica_sessions', {
      id: 'as_a',
      owner: 'crd_1',
      device_id: 'mac',
      cwd: '/',
      agent: 'claude',
      launch: json({}),
      status: 'running',
      observe_git: 0,
      created_at: T0,
      updated_at: T1,
      release: json({ at: T1, runSeq: 1 }),
    });
    insert(client, 'as_replica_items', {
      id: 4,
      session_id: 'as_a',
      kind: 'user_message',
      data: json({ text: 'x' }),
      created_at: T0,
      updated_at: T0,
    });
    insert(client, 'as_replica_sync', { session_id: 'as_a', device_id: 'mac', origin: 'device' });
    client.close();

    const db = openDatabase(file, { migrationsFolder: migrationsFolder(names()), backup: false });
    try {
      const c = db.$client;
      expect(
        c
          .prepare(
            'SELECT status, release, policy, compacting, background_wait_since, background_stop, observed_model FROM as_replica_sessions',
          )
          .get(),
      ).toEqual({
        status: 'running',
        release: json({ at: T1, runSeq: 1 }),
        policy: json({ afterHalt: 'resume', tasks: null }),
        compacting: null,
        background_wait_since: null,
        background_stop: null,
        observed_model: null,
      });
      expect(c.prepare('SELECT id, session_id FROM as_replica_items').all()).toEqual([{ id: 4, session_id: 'as_a' }]);
      expect(c.prepare('SELECT session_id, policy FROM as_replica_sync').all()).toEqual([
        { session_id: 'as_a', policy: null },
      ]);
      const indexes = (
        c.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'as_replica_items'").all() as {
          name: string;
        }[]
      ).map((row) => row.name);
      expect(indexes).toEqual(expect.arrayContaining(['as_replica_items_request', 'as_replica_items_tool_use']));
      expect(c.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally {
      db.$client.close();
    }
  });
});

describe('_issue_sessions_reads: items and activities lose a foreign key each, removed plan requests get a table (运行时分层第 6 期 B3)', () => {
  const names = () =>
    readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
  const migration = () => names().find((name) => name.endsWith('_issue_sessions_reads'))!;
  const indexes = (client: DatabaseSync) =>
    client
      .prepare(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('session_items', 'issue_activities') ORDER BY name",
      )
      .all();
  const referenced = (client: DatabaseSync, table: string) =>
    client.prepare('SELECT "from", "table" FROM pragma_foreign_key_list(?) ORDER BY "from"').all(table);

  it('keeps every row and index, drops the two keys, and goes on numbering where the table was', () => {
    expect(migration()).toBeDefined();
    const file = join(tempDir(), 'reads.sqlite');
    const client = createOldDatabase(file);
    // As the server migrates (db/client.ts): some of these rebuild tables.
    client.exec('PRAGMA foreign_keys = OFF');
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names().filter((name) => name < migration())) });
    insert(client, 'issue_items', {
      id: 'iit_1',
      issueId: 'iss_plan',
      type: 'plan',
      lastVersion: 1,
      createdAt: T0,
      updatedAt: T0,
    });
    insert(client, 'issue_item_versions', {
      id: 'iiv_1',
      issueItemId: 'iit_1',
      version: 1,
      content: 'plan',
      sessionId: 'ses_plan',
      requestId: 'req_plan',
      annotations: json([]),
      createdAt: T0,
      updatedAt: T0,
    });
    client.exec("UPDATE session_items SET issueItemVersionId = 'iiv_1' WHERE requestId = 'req_plan'");
    const asked = client.prepare("SELECT id FROM session_items WHERE requestId = 'req_q'").get()!.id as number;
    insert(client, 'issue_activities', {
      id: 'act_q',
      issueId: 'iss_plan',
      kind: 'question',
      sessionId: 'ses_plan',
      sessionItemId: asked,
      data: json({ requestId: 'req_q' }),
      createdAt: T0,
      updatedAt: T0,
    });
    // The newest item is gone: its number was used and stays used.
    const newest = client.prepare('SELECT max(id) AS id FROM session_items').get()!.id as number;
    client.prepare('DELETE FROM session_items WHERE id = ?').run(newest);
    const before = {
      items: rowsOf(client, 'session_items'),
      activities: rowsOf(client, 'issue_activities'),
      indexes: indexes(client),
    };
    client.close();

    const db = openDatabase(file, {
      migrationsFolder: migrationsFolder(names().filter((name) => name <= migration())),
      backup: false,
    });
    try {
      const c = db.$client;
      expect(rowsOf(c, 'session_items')).toEqual(before.items);
      expect(rowsOf(c, 'issue_activities')).toEqual(before.activities);
      expect(indexes(c)).toEqual(before.indexes);
      expect(referenced(c, 'session_items')).toEqual([{ from: 'sessionId', table: 'sessions' }]);
      expect(referenced(c, 'issue_activities')).toEqual([
        { from: 'issueId', table: 'issues' },
        { from: 'sessionId', table: 'sessions' },
      ]);
      expect(c.prepare('SELECT * FROM removed_plan_requests').all()).toEqual([]);
      expect(c.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(c.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      // With the foreign keys on, as the server runs.
      expect(c.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
      insert(c, 'issue_activities', {
        id: 'act_new',
        issueId: 'iss_plan',
        kind: 'question',
        sessionId: 'ses_plan',
        sessionItemId: 999_999,
        data: json({ requestId: 'req_new' }),
        createdAt: T0,
        updatedAt: T0,
      });
      c.exec("DELETE FROM issue_item_versions WHERE id = 'iiv_1'");
      expect(
        c.prepare("SELECT issueItemVersionId AS id FROM session_items WHERE requestId = 'req_plan'").get(),
      ).toEqual({ id: 'iiv_1' });
      insert(c, 'session_items', {
        sessionId: 'ses_plan',
        kind: 'assistant_text',
        data: json({ kind: 'assistant_text', text: 'x' }),
        createdAt: T0,
        updatedAt: T0,
      });
      expect(c.prepare('SELECT max(id) AS id FROM session_items').get()).toEqual({ id: newest + 1 });
    } finally {
      db.$client.close();
    }
  });

  it('numbers from one on a database without items', () => {
    const file = join(tempDir(), 'reads-empty.sqlite');
    const client = new DatabaseSync(file);
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names().filter((name) => name < migration())) });
    client.close();

    const db = openDatabase(file, { migrationsFolder: migrationsFolder(names()), backup: false });
    try {
      expect(db.$client.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'session_items'").all()).toEqual([
        { seq: 0 },
      ]);
    } finally {
      db.$client.close();
    }
  });
});

describe('20261210193501_coordinator_recovery：10a 的几列', () => {
  it('只加列：已有的 Coordinator、Router 会话、batch、Worker 和没有副本的会话，新列是默认值，其余字段不变', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const NAME = names.find((name) => name.endsWith('_coordinator_recovery'));
    expect(NAME).toBeDefined();
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.filter((name) => name < NAME!)) });
    insert(client, 'crd_coordinators', {
      id: 'crd_1',
      host_tag: 'prj_1',
      created_by: 'usr_dev',
      device_id: 'dsp_mac',
      cwd: '/p',
      status: 'open',
      router_mode: 'isolated',
      features: '{}',
      defaults: '{}',
      router_state: 'stopped',
      router_reason: json({ code: 'session_lost', entry: 3 }),
      router_state_since: T0,
      created_at: T0,
      updated_at: T1,
    });
    insert(client, 'crd_router_sessions', {
      coordinator_id: 'crd_1',
      n: 1,
      session_id: 'as_r1',
      mode: 'isolated',
      started_at: T0,
      ended_at: T1,
    });
    insert(client, 'crd_router_sessions', {
      coordinator_id: 'crd_1',
      n: 2,
      session_id: 'as_r2',
      mode: 'isolated',
      started_at: T1,
    });
    insert(client, 'crd_batches', {
      coordinator_id: 'crd_1',
      n: 1,
      created_at: T0,
      state: 'done',
      through_entry: 1,
      text: 'b1',
    });
    insert(client, 'crd_batches', {
      coordinator_id: 'crd_1',
      n: 2,
      created_at: T1,
      state: 'processing',
      through_entry: 4,
      text: 'b2',
    });
    insert(client, 'crd_workers', {
      coordinator_id: 'crd_1',
      name: 'coder',
      role: 'execute',
      cwd: '/p',
      agent: 'claude',
      provider: 'subscription',
      model: null,
      effort: null,
      can_write_tasks: 0,
      status: 'active',
      created_at: T0,
    });
    insert(client, 'crd_workers', {
      coordinator_id: 'crd_1',
      name: 'guide',
      role: 'advisor',
      cwd: '/p',
      agent: 'claude',
      can_write_tasks: 1,
      status: 'archived',
      created_at: T0,
      archived_at: T1,
    });
    insert(client, 'crd_worker_sessions', {
      coordinator_id: 'crd_1',
      name: 'coder',
      n: 1,
      session_id: 'as_w1',
      started_at: T0,
    });
    insert(client, 'crd_worker_sessions', {
      coordinator_id: 'crd_1',
      name: 'guide',
      n: 1,
      session_id: 'as_g1',
      started_at: T0,
      ended_at: T1,
    });
    const added: Record<string, Row> = {
      crd_coordinators: { router_switch: 0 },
      crd_router_sessions: { items_cursor: null, last_turn: null },
      crd_batches: { auto_retries: 0 },
      crd_workers: { switch_requested: 0, fail_streak: 0 },
      crd_worker_sessions: {
        ended_reason: null,
        death_counted: 0,
        turns_seen: 0,
        failed_run: 0,
        settling_refused: '[]',
      },
    };
    const all = (table: string) => client.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Row[];
    const kept = Object.fromEntries(Object.keys(added).map((table) => [table, all(table)]));
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.filter((name) => name <= NAME!)) });
    for (const [table, columns] of Object.entries(added))
      expect(all(table), table).toEqual(kept[table]!.map((row) => ({ ...row, ...columns })));
    client.close();
  });
});

describe('_coordinator_clocks：10b 的提醒表和几列', () => {
  it('只加表和列、不回填：已有的 Coordinator 和 Worker 新列是默认值，其余字段不变；提醒表是空的、有到点的索引', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const NAME = names.find((name) => name.endsWith('_coordinator_clocks'));
    expect(NAME).toBeDefined();
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.filter((name) => name < NAME!)) });
    insert(client, 'crd_coordinators', {
      id: 'crd_1',
      host_tag: 'prj_1',
      created_by: 'usr_dev',
      device_id: 'dsp_mac',
      cwd: '/p',
      status: 'open',
      router_mode: 'isolated',
      features: '{}',
      defaults: '{}',
      router_state: 'idle',
      router_state_since: T0,
      created_at: T0,
      updated_at: T1,
    });
    insert(client, 'crd_coordinators', {
      id: 'crd_2',
      host_tag: 'prj_1',
      created_by: 'usr_dev',
      device_id: 'dsp_mac',
      cwd: '/p',
      status: 'ended',
      ended_at: T1,
      router_mode: 'in-project',
      features: '{}',
      defaults: '{}',
      router_state: 'stopped',
      router_reason: json({ code: 'end', entry: 9, final: true }),
      router_state_since: T1,
      created_at: T0,
      updated_at: T1,
    });
    insert(client, 'crd_workers', {
      coordinator_id: 'crd_1',
      name: 'coder',
      role: 'execute',
      cwd: '/p',
      agent: 'claude',
      provider: 'subscription',
      model: null,
      effort: null,
      can_write_tasks: 0,
      status: 'active',
      created_at: T0,
      fail_streak: 2,
    });
    insert(client, 'crd_workers', {
      coordinator_id: 'crd_1',
      name: 'guide',
      role: 'advisor',
      cwd: '/p',
      agent: 'claude',
      can_write_tasks: 1,
      status: 'archived',
      created_at: T0,
      archived_at: T1,
      switch_requested: 1,
    });
    const added: Record<string, Row> = {
      crd_coordinators: { quiet_count: 0, quiet_next_at: null, quiet_entry: null, reopened_at: null },
      crd_workers: { stall_key: null, stall_count: 0, stall_next_at: null, idle_reminded_for: null },
    };
    const all = (table: string) => client.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Row[];
    const kept = Object.fromEntries(Object.keys(added).map((table) => [table, all(table)]));
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.filter((name) => name <= NAME!)) });
    for (const [table, columns] of Object.entries(added))
      expect(all(table), table).toEqual(kept[table]!.map((row) => ({ ...row, ...columns })));
    expect(all('crd_reminders')).toEqual([]);
    const index = client.prepare('PRAGMA index_info(crd_reminders_due)').all() as { name: string }[];
    expect(index.map((column) => column.name)).toEqual(['coordinator_id', 'status', 'due_at']);
    client.close();
  });
});

describe('20261210193501_coordinator_recovery：Worker 会话迁移之前已经消费的事件', () => {
  it('收到的回合按已消费的回合事件回填，还在设备上或没交出的不算；旧会话按副本；已消费的死亡和出错退出算记过', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();
    const NAME = names.find((name) => name.endsWith('_coordinator_recovery'));
    expect(NAME).toBeDefined();
    const client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.filter((name) => name < NAME!)) });
    const replica = (id: string, turns: number, origin = 'device') => {
      insert(client, 'as_replica_sessions', {
        id,
        owner: 'coordinator',
        device_id: 'mac',
        cwd: '/p',
        agent: 'claude',
        launch: json({}),
        status: 'ended',
        observe_git: 1,
        turn_count: turns,
        created_at: T0,
        updated_at: T1,
      });
      insert(client, 'as_replica_sync', { session_id: id, device_id: 'mac', origin });
    };
    let key = 0;
    const event = (session: string, kind: string, state: string, payload: Record<string, unknown>) =>
      insert(client, 'as_replica_outbox', {
        session_id: session,
        owner: 'coordinator',
        kind,
        payload: json(payload),
        dedupe_key: `k${++key}`,
        state,
        created_at: T1,
      });
    const ended = (runSeq: number, reason: string, stopRequested = false) => ({
      reason,
      lastEnd: { runSeq, stopRequested },
    });
    // as_w1: three turns, all taken; a failed exit of run 2 taken, a stop-requested one of run 3; a retryable failure.
    replica('as_w1', 3);
    for (const turn of [1, 2, 3]) event('as_w1', 'turn_ended', 'consumed', { turn });
    event('as_w1', 'ended', 'consumed', ended(2, 'failed'));
    event('as_w1', 'ended', 'consumed', ended(3, 'failed', true));
    event('as_w1', 'recovery_failed', 'consumed', { retryable: true });
    // as_w2: five turns, the fourth and fifth not handed over (one held, one ready); its death taken, an exit not.
    replica('as_w2', 5);
    event('as_w2', 'turn_ended', 'consumed', { turn: 3 });
    event('as_w2', 'recovery_failed', 'consumed', { retryable: false });
    event('as_w2', 'turn_ended', 'waiting', { turn: 4 });
    event('as_w2', 'turn_ended', 'ready', { turn: 5 });
    event('as_w2', 'ended', 'ready', ended(4, 'failed'));
    // as_w3: no replica. as_w4 (R1): two turns, the second's event still on the device; its start failure taken, a
    // lost end too. as_w5: from before phase 5, no events here.
    replica('as_w4', 2);
    event('as_w4', 'turn_ended', 'consumed', { turn: 1 });
    event('as_w4', 'start_failed', 'consumed', {});
    event('as_w4', 'ended', 'consumed', ended(1, 'lost'));
    replica('as_w5', 4, 'legacy');
    const sessions = ['as_w1', 'as_w2', 'as_w3', 'as_w4', 'as_w5'].map((sessionId, n) => ({
      coordinator_id: 'crd_1',
      name: 'coder',
      n: n + 1,
      session_id: sessionId,
      started_at: T0,
      ended_at: n < 4 ? T1 : null,
    }));
    for (const row of sessions) insert(client, 'crd_worker_sessions', row);
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.filter((name) => name <= NAME!)) });
    expect(client.prepare('SELECT * FROM crd_worker_sessions ORDER BY n').all()).toEqual(
      sessions.map((row, n) => ({
        ...row,
        ended_reason: null,
        turns_seen: [3, 3, 0, 1, 4][n],
        death_counted: [0, 1, 0, 1, 0][n],
        failed_run: [2, 0, 0, 0, 0][n],
        settling_refused: '[]',
      })),
    );
    client.close();
  });
});

it('migrates only whole entry references, preserving original arguments, input bytes and integer keys', () => {
  using client = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  const db = drizzle({ client });
  const name = '20261212134500_coordinator_entry_refs';
  const before = readdirSync(ALL_MIGRATIONS)
    .filter((n) => /^\d{14}_/.test(n) && n < name)
    .sort();
  migrate(db, { migrationsFolder: migrationsFolder(before) });
  const common = { coordinator_id: 'crd_1', n: 1, created_at: T0 };
  const status = { status: 'open', status_since: T0, updated_at: T1 };
  const original = ['#1', 'D2', '#说明', '#01', '#0', 'see #3', '#3 ', '#23', '#1'];
  const expected = ['E:1', 'D2', '#说明', '#01', '#0', 'see #3', '#3 ', 'E:23', 'E:1'];
  const links = json(original);
  const text = '  <entry-a id="#1">\n#23\n</entry-a>\n';
  insert(client, 'crd_batches', { ...common, state: 'done', through_entry: 1, text });
  insert(client, 'crd_batch_attempts', {
    coordinator_id: 'crd_1',
    n: 1,
    batch: 1,
    text,
    via: 'deliver',
    started_at: T0,
  });
  insert(client, 'crd_worker_sessions', {
    coordinator_id: 'crd_1',
    name: 'w',
    n: 1,
    session_id: 's',
    started_at: T0,
    settling_refused: '[1,23]',
  });
  insert(client, 'crd_tasks', {
    ...common,
    ...status,
    title: 't',
    content: 'c',
    depends_on: '[]',
    created_by: 'router',
    created_entry: 1,
    approval_entry: 23,
  });
  insert(client, 'crd_decisions', { ...common, chose: '#1', why: '#23', by: 'user', links, created_entry: 1 });
  insert(client, 'crd_flags', { ...common, ...status, title: 'f', impact: 'i', blocking: 1, links, created_entry: 1 });
  insert(client, 'crd_questions', {
    ...common,
    ...status,
    question: 'q',
    impact: 'i',
    options: '[]',
    recommend: 'a',
    links,
    asked_entry: 23,
  });
  for (const [id, event, ref] of [
    [1, 'router_stopped', '#23'],
    [2, 'question', 'Q1'],
    [3, 'router_stopped', '#01'],
  ])
    insert(client, 'crd_notices', {
      coordinator_id: 'crd_1',
      id,
      event,
      ref,
      occurrence: 1,
      payload: '{}',
      created_at: T0,
    });
  const rows = (refs: string[]) =>
    [
      ['router.call', { tool: 'record_decision', args: { links: original, chose: '#1' }, returned: refs }],
      ['worker.turn_end', { inferred: refs, settlingRefused: refs, reply: '#1' }],
      ['system.event', { event: 'ended', failed: refs, handed: refs, inHistory: refs, settlingRefused: refs }],
      ['system.event', { event: 'session_switched', settlingRefused: refs }],
      ['user.message', { text: '#1', returned: original }],
    ] as const;
  rows(original).forEach(([kind, content], i) =>
    insert(client, 'crd_entries', {
      coordinator_id: 'crd_1',
      seq: i + 1,
      at: T0,
      kind,
      from: 'user',
      links,
      content: json(content),
    }),
  );
  const counts = () =>
    client
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name <> '__drizzle_migrations' ORDER BY name")
      .all()
      .map(({ name }) => [name, client.prepare(`SELECT count(*) AS n FROM "${name}"`).get()!.n]);
  const initial = counts();
  migrate(db, { migrationsFolder: migrationsFolder([...before, name]) });
  expect(counts()).toEqual(initial);
  expect(client.prepare("SELECT content -> '$.args' AS args FROM crd_entries WHERE seq = 1").get()!.args).toBe(
    json({ links: original, chose: '#1' }),
  );
  for (const table of ['crd_entries', 'crd_decisions', 'crd_questions', 'crd_flags'])
    for (const row of client.prepare(`SELECT links FROM ${table}`).all())
      expect(JSON.parse(String(row.links))).toEqual(expected);
  expect(
    client
      .prepare('SELECT content FROM crd_entries ORDER BY seq')
      .all()
      .map((r) => JSON.parse(String(r.content))),
  ).toEqual(rows(expected).map(([, content]) => content));
  expect(
    client
      .prepare('SELECT ref FROM crd_notices ORDER BY id')
      .all()
      .map((r) => r.ref),
  ).toEqual(['E:23', 'Q1', '#01']);
  expect(client.prepare('SELECT approval_entry FROM crd_tasks').get()!.approval_entry).toBe(23);
  expect(client.prepare('SELECT asked_entry FROM crd_questions').get()!.asked_entry).toBe(23);
  expect(client.prepare('SELECT settling_refused FROM crd_worker_sessions').get()!.settling_refused).toBe('[1,23]');
  for (const table of ['crd_batches', 'crd_batch_attempts'])
    expect(client.prepare(`SELECT text FROM ${table}`).get()!.text).toBe(text);
});

describe('拆分 Issue 的迁移', () => {
  function legacy() {
    const path = join(tempDir(), 'legacy.sqlite');
    using db = new DatabaseSync(path);
    db.exec(readFileSync(join(import.meta.dirname, 'fixtures/decoupling/legacy.sql'), 'utf8'));
    return path;
  }

  function snapshot(path: string) {
    using db = new DatabaseSync(path);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    return Object.fromEntries(names.map(({ name }) => [String(name), db.prepare(`SELECT * FROM "${name}"`).all()]));
  }

  it('M3 同毫秒的附件保留原 ID、文件和写入顺序，其他 item 及其版本逐列不变', () => {
    const path = legacy();
    const before = snapshot(path);
    using db = openDatabase(path, { migrationsFolder: ALL_MIGRATIONS }).$client;
    const attachments = before.issue_items!.filter((row) => row.type === 'attachment');
    expect(attachments.map((row) => row.id)).toEqual(['ii_z', 'ii_a']);
    expect(db.prepare('SELECT * FROM issue_attachments ORDER BY rowid').all()).toEqual(
      attachments.map(({ id, issueId, name, createdAt }) => ({
        id,
        issueId,
        name,
        createdAt,
        fileId: before.issue_item_versions!.find((v) => v.issueItemId === id)!.fileId,
      })),
    );
    expect(db.prepare('SELECT * FROM issue_items').all()).toEqual(
      before.issue_items!.filter((row) => row.type !== 'attachment'),
    );
    expect(db.prepare('SELECT * FROM issue_item_versions').all()).toEqual(
      before.issue_item_versions!.filter((v) => !attachments.some((a) => a.id === v.issueItemId)),
    );
    expect(db.prepare('SELECT * FROM files').all()).toEqual(before.files!);
  });

  it('M3 附件缺版本时整批迁移回滚，旧表和文件都还在', () => {
    const path = legacy();
    const original = new DatabaseSync(path);
    original.exec("DELETE FROM issue_item_versions WHERE issueItemId = 'ii_z'");
    original.close();
    const before = snapshot(path);
    expect(() => openDatabase(path, { migrationsFolder: ALL_MIGRATIONS })).toThrow(/rolled back.*CHECK/i);
    expect(snapshot(path)).toEqual(before);
  });

  it('M2 按内容分开编辑和确认，保留每条动态的顺序和关注区间', () => {
    const path = legacy();
    const original = new DatabaseSync(path);
    original.exec("UPDATE issue_activities SET rowid = 999 WHERE id = 'input'");
    const before = original.prepare('SELECT rowid AS position, * FROM issue_activities ORDER BY rowid').all();
    original.close();
    using db = openDatabase(path, { migrationsFolder: ALL_MIGRATIONS }).$client;
    const own = new Set(['edit_title', 'new_issue', 'merged', 'again', 'a_comment', 'a_accept', 'cancel']);
    const isOwn = (id: string) => id.startsWith('create_') || own.has(id);
    const core = db.prepare('SELECT * FROM issue_activities ORDER BY position').all();
    const run = db.prepare('SELECT * FROM issue_run_activities ORDER BY position').all();
    const spans = db.prepare('SELECT * FROM issue_attention_spans ORDER BY activityId').all();
    const expected = before.map(({ attentionSince, attentionUntil, attentionOutcome, ...row }) => row);
    expect(core).toEqual(
      expected.filter((r) => isOwn(String(r.id))).map(({ sessionId, sessionItemId, ...row }) => row),
    );
    expect(run).toEqual(expected.filter((r) => !isOwn(String(r.id))));
    expect(spans).toEqual(
      before
        .filter((r) => r.attentionSince !== null)
        .map(({ id, issueId, attentionSince, attentionUntil, attentionOutcome, updatedAt }) => ({
          activityId: id,
          issueId,
          since: attentionSince,
          until: attentionUntil,
          outcome: attentionOutcome,
          updatedAt,
        }))
        .sort((a, b) => String(a.activityId).localeCompare(String(b.activityId))),
    );
    expect(db.prepare('SELECT * FROM issue_timeline_counter').all()).toEqual([{ last: 999 }]);
  });

  it('M2 本体动态带会话时整个迁移撤销', () => {
    const path = legacy();
    const original = new DatabaseSync(path);
    original.exec("UPDATE issue_activities SET sessionId = 's1' WHERE id = 'new_issue'");
    original.close();
    const before = snapshot(path);
    expect(() => openDatabase(path, { migrationsFolder: ALL_MIGRATIONS })).toThrow(/rolled back.*CHECK/i);
    expect(snapshot(path)).toEqual(before);
  });

  it('十种状态、两个结束时间、看板位置和版本逐行对应旧数据', () => {
    const path = legacy();
    const before = snapshot(path).issues!;
    expect(new Set(before.map((row) => row.status)).size).toBe(10);
    using db = openDatabase(path, { migrationsFolder: ALL_MIGRATIONS }).$client;
    expect(
      db
        .prepare("SELECT name FROM pragma_table_info('issues')")
        .all()
        .map((row) => row.name),
    ).toEqual([
      'id',
      'projectId',
      'number',
      'title',
      'description',
      'state',
      'planned',
      'createdAt',
      'updatedAt',
      'endedAt',
    ]);
    const select = (table: string, key = 'issueId') => db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`);
    for (const {
      id,
      projectId,
      number,
      title,
      description,
      createdAt,
      updatedAt,
      endedAt,
      categoryId,
      ...run
    } of before) {
      const state = run.status === 'cancelled' ? 'dropped' : run.status === 'done' ? 'done' : 'open';
      expect(select('issues', 'id').get(id!)).toEqual({
        id,
        projectId,
        number,
        title,
        description,
        state,
        planned: 0,
        createdAt,
        updatedAt,
        endedAt,
      });
      expect(select('issue_runs').get(id!)).toEqual({ issueId: id, ...run, endedAt });
      expect(select('issue_revisions').get(id!)).toEqual({ issueId: id, revision: updatedAt, startRevision: null });
      expect(select('kanban_placements').get(id!)).toEqual({
        issueId: id,
        categoryId,
        updatedAt,
        previousCategoryId: id === 'i23' ? 'a_todo' : null,
      });
    }
    db.exec('PRAGMA journal_mode = DELETE');
  });

  it('任一执行列复制错了，CHECK 让整次迁移回滚，每张表都和之前相同', () => {
    const path = legacy();
    const before = snapshot(path);
    const name = readdirSync(ALL_MIGRATIONS).find((name) => name.endsWith('_issue_runs'))!;
    const sql = readFileSync(join(ALL_MIGRATIONS, name, 'migration.sql'), 'utf8');
    const broken = sql.replace(
      'CREATE TABLE __check_issue_runs',
      "UPDATE issue_runs SET errorText = 'wrong';\n--> statement-breakpoint\nCREATE TABLE __check_issue_runs",
    );
    expect(broken).not.toBe(sql);
    const folder = migrationsFolder([], { [name]: broken });
    expect(() => openDatabase(path, { migrationsFolder: folder })).toThrow(/rolled back.*CHECK/i);
    expect(snapshot(path)).toEqual(before);
  });
});

it('_push_gone_at only adds: the devices that get notifications keep their values, none of them gone', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((n) => /^\d{14}_/.test(n))
    .sort();
  const file = join(tempDir(), 'push-gone.sqlite');
  const client = new DatabaseSync(file);
  const own = names.findIndex((name) => name.endsWith('_push_gone_at'));
  migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.slice(0, own)) });
  insert(client, 'users', { id: 'usr_1', username: 'dev', passwordHash: 'x', createdAt: T0, updatedAt: T0 });
  insert(client, 'push_subscriptions', {
    id: 'psub_1',
    userId: 'usr_1',
    endpoint: 'https://web.push.apple.com/one',
    p256dh: 'p',
    auth: 'a',
    name: 'iPhone',
    createdAt: T0,
    updatedAt: T0,
    lastSuccessAt: T1,
    deliveryScope: 'local',
    authorizationRevision: 1,
  });
  const before = rowsOf(client, 'push_subscriptions');
  client.close();
  const db = openDatabase(file, { migrationsFolder: ALL_MIGRATIONS });
  try {
    expect(rowsOf(db.$client, 'push_subscriptions')).toEqual(before.map((row) => ({ ...row, goneAt: null })));
  } finally {
    db.$client.close();
  }
});

it.each(['_artifact_opened', '_artifact_kind'])('%s preserves earlier versions', (suffix) => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((n) => /^\d{14}_/.test(n))
    .sort();
  const file = join(tempDir(), 'artifacts.sqlite');
  const client = new DatabaseSync(file);
  const own = names.findIndex((name) => name.endsWith(suffix));
  expect(own).toBeGreaterThan(0);
  migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.slice(0, own)) });
  insert(client, 'crd_coordinators', {
    id: 'crd_1',
    host_tag: 'prj_1',
    created_by: 'usr_dev',
    device_id: 'dsp_mac',
    cwd: '/p',
    status: 'open',
    router_mode: 'isolated',
    features: '{}',
    defaults: '{}',
    router_state: 'idle',
    router_state_since: T0,
    created_at: T0,
    updated_at: T0,
  });
  // A page in two versions, a file with something to check whose content is cleared, and one for nobody.
  for (const [n, version, forUser, clearedAt] of [
    [1, 1, null, null],
    [1, 2, null, null],
    [2, 1, '按钮的文字', T1],
    [3, 1, null, null],
  ] as const)
    insert(client, 'crd_artifacts', {
      coordinator_id: 'crd_1',
      n,
      version,
      worker: 'writer',
      session_id: 's',
      turn: 1,
      entry: n,
      title: 'a',
      path: '/a',
      name: 'a',
      mime: 'text/plain',
      size: 1,
      sha256: 'hash',
      file_id: `f${n}-${version}`,
      for_user: forUser,
      page: n === 1 ? json({ title: 'a' }) : null,
      cleared_at: clearedAt,
      created_at: T0,
    });
  const coordinators = rowsOf(client, 'crd_coordinators');
  const artifacts = rowsOf(client, 'crd_artifacts');
  client.close();
  // Up to its own: what later ones add to these tables is not its doing.
  using db = openDatabase(file, { migrationsFolder: migrationsFolder(names.slice(0, own + 1)) }).$client;
  if (suffix === '_artifact_kind') {
    expect(rowsOf(db, 'crd_artifacts')).toEqual(artifacts.map((row) => ({ ...row, kind: null })));
    expect(rowsOf(db, 'crd_coordinators')).toEqual(coordinators);
    return;
  }
  // When it was submitted, which no real opening is: whether they did is not known (`wasOpened`).
  expect(rowsOf(db, 'crd_artifacts')).toEqual(
    artifacts.map((row) => ({ ...row, opened_at: row.created_at, check_listed_at: null })),
  );
  expect(rowsOf(db, 'crd_coordinators')).toEqual(coordinators.map((row) => ({ ...row, file_checked_at: null })));
});

it('backfills takeover only for active Workers whose latest input was in their session', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((n) => /^\d{14}_/.test(n))
    .sort();
  const file = join(tempDir(), 'takeover.sqlite');
  const client = new DatabaseSync(file);
  migrate(drizzle({ client }), {
    migrationsFolder: migrationsFolder(names.slice(0, names.indexOf('20261215163948_coordinator_preference') + 1)),
  });
  let seq = 0;
  for (const name of ['active', 'archived', 'later', 'queued', 'summary', 'reactivated']) {
    const session = 'as_' + name;
    insert(client, 'crd_workers', {
      coordinator_id: 'c',
      name,
      role: 'execute',
      cwd: '/',
      agent: 'claude',
      model: 'sonnet',
      effort: 'high',
      can_write_tasks: 0,
      status: name === 'archived' ? 'archived' : 'active',
      created_at: T0,
      tasks_after: name === 'reactivated' ? seq + 2 : null,
    });
    insert(client, 'crd_worker_sessions', { coordinator_id: 'c', name, n: 1, session_id: session, started_at: T0 });
    const input = {
      coordinator_id: 'c',
      at: T1,
      kind: 'user.message',
      from: 'user',
      to: name,
      links: '[]',
      content: JSON.stringify({ via: 'session' }),
      input_session: session,
      input_id: 'i',
    };
    insert(client, 'crd_entries', {
      ...input,
      seq: ++seq,
      ...(name === 'queued' ? { input_session: null, input_id: null, held: 'attachments' } : {}),
    });
    if (name === 'later') insert(client, 'crd_entries', { ...input, seq: ++seq, input_id: 'j', content: '{}' });
    if (name === 'summary')
      insert(client, 'crd_entries', {
        ...input,
        seq: ++seq,
        input_session: null,
        input_id: null,
        held: 'worker',
        kind: 'system.event',
        to: 'router',
        content: JSON.stringify({ event: 'handed_back', worker: name }),
      });
  }
  client.close();
  const db = openDatabase(file, { migrationsFolder: ALL_MIGRATIONS });
  try {
    expect(
      db.$client
        .prepare('SELECT name FROM crd_workers WHERE taken_over_at = ? AND takeover_asked = 1 ORDER BY name')
        .all(T1),
    ).toEqual([{ name: 'active' }, { name: 'queued' }]);
    expect(
      db.$client
        .prepare('SELECT count(*) AS n FROM crd_workers WHERE taken_over_at IS NULL AND takeover_asked = 0')
        .get(),
    ).toEqual({ n: 4 });
  } finally {
    db.$client.close();
  }
});

describe('_coordinator_config_colon: the settings held write an effort after a colon', () => {
  const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const catalog = {
    claude: { 'claude-opus-5-6': ['high', 'max'], 'claude-opus-v1:0': ['low'], 'claude-sonnet-5-6': [] },
    codex: { 'gpt-6.2-sol': EFFORTS },
    agy: false as const,
  };
  const word = fc.constantFrom(...EFFORTS).chain((w) => fc.constantFrom(w, w[0]!.toUpperCase() + w.slice(1)));
  const name = fc.constantFrom('opus', 'claude/opus', 'codex/sol', 'sol', 'sonnet', 'agy/neon', 'opus-v1:0', 'missing');
  const entry = fc.oneof(
    { weight: 4, arbitrary: fc.tuple(name, word).map((words) => words.join('/')) },
    fc.constantFrom('opus', 'codex/sol', 'opus/hgih', 'opus:high', 'say "opus/high","choice":', 'opus/high","choice":'),
    fc.string(),
  );
  const settings = fc.record({
    guidelines: fc.constantFrom('', 'Use opus/high.', '"text":"opus/high","choice":null', '\\/high","choice":'),
    router: fc.record({ models: fc.array(entry, { maxLength: 4 }) }),
    roles: fc.array(fc.record({ name: fc.constant('review'), models: fc.array(entry, { maxLength: 3 }) }), { maxLength: 2 }),
  });
  type Settings = typeof settings extends fc.Arbitrary<infer T> ? T : never;
  const held = <Entry>({ guidelines, router, roles }: Settings, resolve: (text: string) => Entry) => ({
    guidelines,
    router: { models: router.models.map(resolve) },
    roles: roles.map((role) => ({ ...role, models: role.models.map(resolve) })),
  });

  it('names the same models as before, in every one, and changes nothing else', () => {
    const names = readdirSync(ALL_MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    const file = join(tempDir(), 'colon.sqlite');
    const client = new DatabaseSync(file);
    const own = names.findIndex((n) => n.endsWith('_coordinator_config_colon'));
    migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.slice(0, own)) });
    const written = fc.sample(settings, 300);
    const row = (id: string, preference: string | null) =>
      insert(client, 'crd_coordinators', {
        id,
        host_tag: 'prj_1',
        created_by: 'usr_1',
        device_id: 'dsp_1',
        cwd: '/repo',
        status: 'open',
        router_mode: 'isolated',
        features: '{}',
        defaults: '{}',
        router_state: 'idle',
        router_state_since: T0,
        created_at: T0,
        updated_at: T0,
        preference,
      });
    written.forEach((each, i) => row(`crd_${i}`, json(held(each, (text) => resolveSlashed(text, catalog)))));
    row('crd_none', null);
    const before = rowsOf(client, 'crd_coordinators');
    client.close();

    const db = openDatabase(file, { migrationsFolder: ALL_MIGRATIONS });
    try {
      const after = rowsOf(db.$client, 'crd_coordinators');
      expect(after.map((r) => ({ ...r, preference: null }))).toEqual(before.map((r) => ({ ...r, preference: null })));
      const preference = new Map(after.map((r) => [r.id, r.preference as string | null]));
      expect(preference.get('crd_none')).toBeNull();
      written.forEach((each, i) => {
        const now = JSON.parse(preference.get(`crd_${i}`)!);
        // What was chosen stays as it is, the words are the update's.
        expect(now).toEqual(held(each, (text) => ({ ...resolveSlashed(text, catalog), text: toColon(text) })));
        // And they are read as the same choice.
        const choices = (resolve: (text: string) => { choice: unknown }) => held(each, (text) => resolve(text).choice);
        expect(choices((text) => resolveModel(toColon(text), catalog))).toEqual(choices((text) => resolveSlashed(text, catalog)));
      });
      expect(rowsOf(db.$client, 'coordinator_config_rewrite')).toEqual([{ id: 1, remaining: null }]);
    } finally {
      db.$client.close();
    }
  });
});
