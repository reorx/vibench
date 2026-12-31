import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
import { USERNAME } from './support/harness.ts';
import { exitPlanMode } from './support/plans.ts';
import { fc } from './support/property.ts';

// How the server migrates a database (src/db/client.ts): a backup before every pending migration; foreign keys
// off while migrating, so a DROP TABLE does not cascade; afterwards the foreign keys and the row counts are
// checked, and anything wrong undoes the whole migration. Keep data migration tests for upgrades from any
// public release, starting with the first migration after 1.0.0 (which shipped through 20261217095122_overview_tools).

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

it('keeps the original preference text and author in version one with automatic looks off', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((name) => /^\d{14}_/.test(name))
    .sort();
  using client = new DatabaseSync(':memory:');
  const db = drizzle({ client });
  migrate(db, {
    migrationsFolder: migrationsFolder(
      names.slice(
        0,
        names.findIndex((n) => n.endsWith('_deputy_data')),
      ),
    ),
  });
  insert(client, 'crd_settings', {
    id: 1,
    day: '[]',
    preferences: '  example\n',
    preferences_by: JSON.stringify({ by: 'router', coordinatorId: 'demo', at: T0 }),
  });
  migrate(db, { migrationsFolder: ALL_MIGRATIONS });
  expect(client.prepare('SELECT * FROM crd_deputy_preferences').all()).toEqual([
    { n: 1, text: '  example\n', by: 'router', coordinator_id: 'demo', question: null, at: T0 },
  ]);
  expect(client.prepare('SELECT deputy_always FROM crd_settings').get()).toEqual({ deputy_always: 0 });
});

it('autopilot: the Coordinators there are start off without manual overrides, the other new columns are empty', () => {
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
  expect(client.prepare('SELECT * FROM crd_settings').all()).toEqual([]);
  const off = { autopilot_level: 'off', autopilot_manual: null, autopilot_run: null };
  expect(
    client
      .prepare('SELECT id, autopilot_level, autopilot_manual, autopilot_run FROM crd_coordinators ORDER BY id')
      .all(),
  ).toEqual([
    { id: 'ended', ...off },
    { id: 'open', ...off },
  ]);
  expect(client.prepare('SELECT n, deputy FROM crd_questions').all()).toEqual([{ n: 1, deputy: null }]);
  expect(client.prepare('SELECT seq, deputy_seq FROM crd_read_marks').all()).toEqual([{ seq: 3, deputy_seq: null }]);
  expect(client.prepare('SELECT n, due_entry, deputy FROM crd_reviews').all()).toEqual([
    { n: 1, due_entry: null, deputy: null },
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

it('preserves which Flags wait and since when, including an outstanding report', () => {
  const names = readdirSync(ALL_MIGRATIONS)
    .filter((n) => /^\d{14}_/.test(n))
    .sort();
  const own = names.findIndex((name) => name.endsWith('_flag_attention'));
  expect(own).toBeGreaterThan(0);
  const file = join(tempDir(), 'flags.sqlite');
  const client = new DatabaseSync(file);
  migrate(drizzle({ client }), { migrationsFolder: migrationsFolder(names.slice(0, own)) });
  for (const n of [1, 2, 3, 4])
    insert(client, 'crd_flags', {
      coordinator_id: 'crd_1',
      n,
      title: '试用',
      impact: '发布',
      blocking: n === 2 ? 0 : 1,
      blocking_since: n === 2 ? null : T0,
      reported_entry: n === 3 ? 4 : null,
      status: n === 4 ? 'closed' : 'open',
      status_since: T1,
      links: '[]',
      created_entry: n,
      created_at: T0,
      updated_at: T1,
    });
  const before = client
    .prepare(
      "SELECT n, blocking_since AS since FROM crd_flags WHERE status='open' AND blocking AND reported_entry IS NULL",
    )
    .all();
  client.close();
  using db = openDatabase(file, { migrationsFolder: migrationsFolder(names.slice(0, own + 1)) }).$client;
  expect(
    db
      .prepare(
        "SELECT n, can_act_since AS since FROM crd_flags WHERE status='open' AND can_act_since IS NOT NULL AND reported_entry IS NULL AND shelved_entry IS NULL",
      )
      .all(),
  ).toEqual(before);
  expect(
    db
      .prepare('SELECT can_act_since FROM crd_flags ORDER BY n')
      .all()
      .map((r) => r.can_act_since),
  ).toEqual([T0, null, T0, null]);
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

    const db = openDatabase(file, { migrationsFolder: migrationsFolder(names.slice(0, own + 1)) });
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
