import { describe, expect, it } from '@vibench/test-kit';
import { memoryDb } from './support/db.ts';
import {
  bumpFailStreak,
  clearQuiet,
  endWorkerSession,
  insertReminder,
  markDeathCounted,
  resetFailStreak,
  setAutoRetries,
  setIdleReminded,
  setQuiet,
  setRouterItems,
  setRouterSwitch,
  setWorkerStall,
  setWorkerSwitch,
  settleReminder,
} from '../src/store.ts';

// The tables of kb/plans/coordinator/coordinator-loop.md「数据变动」, made from src/schema.ts: every key
// but the coordinator's own starts with the coordinator's id, and nothing points outside (K19). The worktrees are of
// a repository, whichever Coordinators work there (kb/plans/2026-12-25-coordinator-worktrees.md).

const KEYS: Record<string, string[]> = {
  crd_settings: ['id'],
  crd_deputy_preferences: ['n'],
  crd_deputy_prompts: ['n'],
  crd_coordinators: ['id'],
  crd_read_marks: ['coordinator_id', 'user'],
  crd_router_sessions: ['coordinator_id', 'n'],
  crd_entries: ['coordinator_id', 'seq'],
  crd_batches: ['coordinator_id', 'n'],
  crd_batch_attempts: ['coordinator_id', 'batch', 'n'],
  crd_decisions: ['coordinator_id', 'n'],
  crd_workers: ['coordinator_id', 'name'],
  crd_worker_sessions: ['coordinator_id', 'name', 'n'],
  crd_tasks: ['coordinator_id', 'n'],
  crd_task_notes: ['coordinator_id', 'task', 'n'],
  crd_assignments: ['coordinator_id', 'task', 'worker', 'entry'],
  crd_questions: ['coordinator_id','n'],
  crd_notices: ['coordinator_id','id'],
  crd_flags: ['coordinator_id', 'n'],
  crd_reminders: ['coordinator_id', 'n'],
  crd_worktrees: ['device_id', 'repo_path', 'name'],
  crd_worktree_uses: ['device_id', 'repo_path', 'worktree', 'coordinator_id', 'worker', 'how'],
};

describe('the tables', () => {
  it('are made from the schema, keyed by the coordinator, with no foreign key', async () => {
    const { client } = await memoryDb();
    for (const [table, key] of Object.entries(KEYS)) {
      const columns = client.prepare(`PRAGMA table_info(${table})`).all() as { name: string; pk: number }[];
      const pk = columns
        .filter((column) => column.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => column.name);
      expect(pk, table).toEqual(key);
      expect(client.prepare(`PRAGMA foreign_key_list(${table})`).all(), table).toEqual([]);
    }
  });

  it("keep an entry's two halves apart: the session that made it, the input it became", async () => {
    const { client } = await memoryDb();
    const names = (client.prepare('PRAGMA table_info(crd_entries)').all() as { name: string }[]).map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'in_batch',
        'by_batch',
        'by_attempt',
        'input_session',
        'input_id',
        'session_id',
        'turn',
        'rejected',
        'source',
      ]),
    );
    const attempts = (client.prepare('PRAGMA table_info(crd_batch_attempts)').all() as { name: string }[]).map(
      (c) => c.name,
    );
    expect(attempts).toEqual(
      expect.arrayContaining([
        'router_session',
        'input_id',
        'text',
        'via',
        'started_at',
        'ended_at',
        'outcome',
        'saw_turn_end',
        'reason',
        'error',
      ]),
    );
  });

  it("let a session be the Router's of one coordinator only", async () => {
    const { client } = await memoryDb();
    const insert = client.prepare(
      "INSERT INTO crd_router_sessions (coordinator_id, n, session_id, mode, started_at) VALUES (?, ?, 'as_1', 'isolated', 't')",
    );
    insert.run('crd_1', 1);
    expect(() => insert.run('crd_2', 1)).toThrow(/UNIQUE/);
  });

  it("10a's columns: a row written without them has their defaults", async () => {
    const { client } = await memoryDb();
    client.exec(`
      INSERT INTO crd_coordinators (id, host_tag, created_by, device_id, cwd, status, router_mode, features, defaults,
        router_state, router_state_since, created_at, updated_at)
        VALUES ('crd_1', 't', 'u', 'mac', '/w', 'open', 'isolated', '{}', '{}', 'idle', 't', 't', 't');
      INSERT INTO crd_router_sessions (coordinator_id, n, session_id, mode, started_at) VALUES ('crd_1', 1, 'as_r', 'isolated', 't');
      INSERT INTO crd_batches (coordinator_id, n, created_at, state, through_entry, text) VALUES ('crd_1', 1, 't', 'processing', 0, 'b');
      INSERT INTO crd_workers (coordinator_id, name, cwd, agent, can_write_tasks, status, created_at)
        VALUES ('crd_1', 'coder', '/w', 'claude', 0, 'active', 't');
      INSERT INTO crd_worker_sessions (coordinator_id, name, n, session_id, started_at) VALUES ('crd_1', 'coder', 1, 'as_w', 't');
    `);
    const row = (sql: string) => client.prepare(sql).get();
    expect(row('SELECT router_switch FROM crd_coordinators')).toEqual({ router_switch: 0 });
    expect(row('SELECT items_cursor, last_turn FROM crd_router_sessions')).toEqual({ items_cursor: null, last_turn: null });
    expect(row('SELECT auto_retries FROM crd_batches')).toEqual({ auto_retries: 0 });
    expect(row('SELECT tasks_after FROM crd_workers')).toEqual({ tasks_after: null });
    expect(row('SELECT switch_requested, fail_streak FROM crd_workers')).toEqual({ switch_requested: 0, fail_streak: 0 });
    expect(row('SELECT ended_reason, death_counted FROM crd_worker_sessions')).toEqual({ ended_reason: null, death_counted: 0 });
  });

  it("10a's writes change their own row only; a session's death is counted once", async () => {
    const { client, db } = await memoryDb();
    client.exec(`
      INSERT INTO crd_coordinators (id, host_tag, created_by, device_id, cwd, status, router_mode, features, defaults,
        router_state, router_state_since, created_at, updated_at)
        VALUES ('crd_1', 't', 'u', 'mac', '/w', 'open', 'isolated', '{}', '{}', 'idle', 't', 't', 't'),
               ('crd_2', 't', 'u', 'mac', '/w', 'open', 'isolated', '{}', '{}', 'idle', 't', 't', 't');
      INSERT INTO crd_router_sessions (coordinator_id, n, session_id, mode, started_at)
        VALUES ('crd_1', 1, 'as_r1', 'isolated', 't'), ('crd_1', 2, 'as_r2', 'in-project', 't');
      INSERT INTO crd_batches (coordinator_id, n, created_at, state, through_entry, text)
        VALUES ('crd_1', 1, 't', 'done', 0, 'b'), ('crd_1', 2, 't', 'processing', 0, 'b');
      INSERT INTO crd_workers (coordinator_id, name, cwd, agent, can_write_tasks, status, created_at)
        VALUES ('crd_1', 'coder', '/w', 'claude', 0, 'active', 't'), ('crd_1', 'guide', '/w', 'claude', 1, 'active', 't');
      INSERT INTO crd_worker_sessions (coordinator_id, name, n, session_id, started_at)
        VALUES ('crd_1', 'coder', 1, 'as_w1', 't'), ('crd_1', 'coder', 2, 'as_w2', 't'), ('crd_1', 'guide', 1, 'as_g1', 't');
    `);
    const all = (sql: string) => client.prepare(sql).all();
    setRouterSwitch(db, 'crd_1', true);
    expect(all('SELECT id, router_switch FROM crd_coordinators ORDER BY id')).toEqual([
      { id: 'crd_1', router_switch: 1 },
      { id: 'crd_2', router_switch: 0 },
    ]);
    setRouterItems(db, 'crd_1', 2, { itemsCursor: 41, lastTurn: 3 });
    setRouterItems(db, 'crd_1', 2, { lastTurn: 4 });
    expect(all('SELECT n, items_cursor, last_turn FROM crd_router_sessions ORDER BY n')).toEqual([
      { n: 1, items_cursor: null, last_turn: null },
      { n: 2, items_cursor: 41, last_turn: 4 },
    ]);
    setAutoRetries(db, 'crd_1', 2, 2);
    expect(all('SELECT n, auto_retries FROM crd_batches ORDER BY n')).toEqual([
      { n: 1, auto_retries: 0 },
      { n: 2, auto_retries: 2 },
    ]);
    setWorkerSwitch(db, 'crd_1', 'guide', true);
    expect(bumpFailStreak(db, 'crd_1', 'coder')).toBe(1);
    expect(bumpFailStreak(db, 'crd_1', 'coder')).toBe(2);
    expect(all('SELECT name, switch_requested, fail_streak FROM crd_workers ORDER BY name')).toEqual([
      { name: 'coder', switch_requested: 0, fail_streak: 2 },
      { name: 'guide', switch_requested: 1, fail_streak: 0 },
    ]);
    resetFailStreak(db, 'crd_1', 'coder');
    expect(all("SELECT fail_streak FROM crd_workers WHERE name = 'coder'")).toEqual([{ fail_streak: 0 }]);
    expect(markDeathCounted(db, 'as_w1')).toBe(true);
    expect(markDeathCounted(db, 'as_w1')).toBe(false);
    endWorkerSession(db, 'crd_1', 'coder', 1, 'then', 'dead');
    endWorkerSession(db, 'crd_1', 'coder', 1, 'later', 'tokens');
    expect(all('SELECT name, n, ended_at, ended_reason, death_counted FROM crd_worker_sessions ORDER BY name, n')).toEqual([
      { name: 'coder', n: 1, ended_at: 'then', ended_reason: 'dead', death_counted: 1 },
      { name: 'coder', n: 2, ended_at: null, ended_reason: null, death_counted: 0 },
      { name: 'guide', n: 1, ended_at: null, ended_reason: null, death_counted: 0 },
    ]);
  });

  it("10b's columns: a row written without them has their defaults; reminders are found by their index", async () => {
    const { client } = await memoryDb();
    client.exec(`
      INSERT INTO crd_coordinators (id, host_tag, created_by, device_id, cwd, status, router_mode, features, defaults,
        router_state, router_state_since, created_at, updated_at)
        VALUES ('crd_1', 't', 'u', 'mac', '/w', 'open', 'isolated', '{}', '{}', 'idle', 't', 't', 't');
      INSERT INTO crd_workers (coordinator_id, name, cwd, agent, can_write_tasks, status, created_at)
        VALUES ('crd_1', 'coder', '/w', 'claude', 0, 'active', 't');
    `);
    const row = (sql: string) => client.prepare(sql).get();
    expect(row('SELECT quiet_count, quiet_next_at, quiet_entry, reopened_at FROM crd_coordinators')).toEqual({
      quiet_count: 0,
      quiet_next_at: null,
      quiet_entry: null,
      reopened_at: null,
    });
    expect(row('SELECT stall_key, stall_count, stall_next_at, idle_reminded_for FROM crd_workers')).toEqual({
      stall_key: null,
      stall_count: 0,
      stall_next_at: null,
      idle_reminded_for: null,
    });
    const columns = (client.prepare('PRAGMA index_info(crd_reminders_due)').all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual(['coordinator_id', 'status', 'due_at']);
  });

  it("10b's writes: reminders numbered from 1 and never reused, settled once; the stall, idle and quiet marks of their own row", async () => {
    const { client, db } = await memoryDb();
    client.exec(`
      INSERT INTO crd_coordinators (id, host_tag, created_by, device_id, cwd, status, router_mode, features, defaults,
        router_state, router_state_since, created_at, updated_at)
        VALUES ('crd_1', 't', 'u', 'mac', '/w', 'open', 'isolated', '{}', '{}', 'idle', 't', 't', 't'),
               ('crd_2', 't', 'u', 'mac', '/w', 'open', 'isolated', '{}', '{}', 'idle', 't', 't', 't');
      INSERT INTO crd_workers (coordinator_id, name, cwd, agent, can_write_tasks, status, created_at)
        VALUES ('crd_1', 'coder', '/w', 'claude', 0, 'active', 't'), ('crd_1', 'guide', '/w', 'claude', 1, 'active', 't');
    `);
    const all = (sql: string) => client.prepare(sql).all();
    const remind = (id: string, text: string) => insertReminder(db, { coordinatorId: id, dueAt: 'due', text, createdAt: 'now' });
    expect([remind('crd_1', 'a'), remind('crd_1', 'b'), remind('crd_2', 'c')]).toEqual([1, 2, 1]);
    expect(settleReminder(db, 'crd_1', 2, 'cancelled', 'then')).toBe(true);
    expect(settleReminder(db, 'crd_1', 2, 'fired', 'later')).toBe(false);
    expect(remind('crd_1', 'd')).toBe(3);
    expect(all('SELECT coordinator_id, n, text, status, settled_at FROM crd_reminders ORDER BY coordinator_id, n')).toEqual([
      { coordinator_id: 'crd_1', n: 1, text: 'a', status: 'pending', settled_at: null },
      { coordinator_id: 'crd_1', n: 2, text: 'b', status: 'cancelled', settled_at: 'then' },
      { coordinator_id: 'crd_1', n: 3, text: 'd', status: 'pending', settled_at: null },
      { coordinator_id: 'crd_2', n: 1, text: 'c', status: 'pending', settled_at: null },
    ]);
    setWorkerStall(db, 'crd_1', 'coder', 'silent', { key: 'silent:as_1:t', count: 2, nextAt: 'next' });
    setIdleReminded(db, 'crd_1', 'guide', 'since');
    expect(
      all('SELECT name, stall_key, stall_count, stall_next_at, idle_reminded_for FROM crd_workers ORDER BY name'),
    ).toEqual([
      { name: 'coder', stall_key: 'silent:as_1:t', stall_count: 2, stall_next_at: 'next', idle_reminded_for: null },
      { name: 'guide', stall_key: null, stall_count: 0, stall_next_at: null, idle_reminded_for: 'since' },
    ]);
    setWorkerStall(db, 'crd_1', 'coder', 'silent', null);
    expect(all("SELECT stall_key, stall_count, stall_next_at FROM crd_workers WHERE name = 'coder'")).toEqual([
      { stall_key: null, stall_count: 0, stall_next_at: null },
    ]);
    setQuiet(db, 'crd_1', { quietCount: 1, quietNextAt: 'next', quietEntry: 9 });
    setQuiet(db, 'crd_1', { quietNextAt: null });
    expect(all('SELECT id, quiet_count, quiet_next_at, quiet_entry FROM crd_coordinators ORDER BY id')).toEqual([
      { id: 'crd_1', quiet_count: 1, quiet_next_at: null, quiet_entry: 9 },
      { id: 'crd_2', quiet_count: 0, quiet_next_at: null, quiet_entry: null },
    ]);
    clearQuiet(db, 'crd_1');
    expect(all("SELECT quiet_count, quiet_next_at, quiet_entry FROM crd_coordinators WHERE id = 'crd_1'")).toEqual([
      { quiet_count: 0, quiet_next_at: null, quiet_entry: null },
    ]);
  });
});
