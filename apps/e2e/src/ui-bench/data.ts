// What a bench measures on: a copy of the user's database without its credentials, and which of its Coordinators
// stand for a big and a small one. The copy is the user's real work: it lives in the run's directory and goes with it.
import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { E2E_DIR, childEnv } from '../run.ts';
import { serverBun } from '../server.ts';
import { sleep } from '../wait.ts';

const PERF_BENCH = resolve(E2E_DIR, '..', 'server', 'src', 'cli', 'perf-bench.ts');

/** The Server's own command makes the copy (kb/docs/server-cli.md): only it knows which rows are credentials. */
export function copyDatabase(target: string, source?: string): void {
  const made = spawnSync(
    serverBun(),
    ['--no-env-file', PERF_BENCH, '--make-copy', target, ...(source ? ['--db', resolve(source)] : [])],
    { env: childEnv({}), encoding: 'utf8' },
  );
  if (made.status !== 0) throw new Error(`做不出数据库副本：${made.stderr}${made.stdout}`);
}

/**
 * The same content again; on APFS it takes neither time nor space. Read through once, so that all of it is in the
 * system's file cache: a clone starts with none of it there, and a Server on a busy disk then took a minute to come up
 * and measured the disk rather than the page.
 */
export async function cloneDatabase(source: string, target: string): Promise<void> {
  copyFileSync(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  for await (const _ of createReadStream(target, { highWaterMark: 8 << 20 }));
}

export interface Chosen {
  label: 'big' | 'small';
  id: string;
  /** Only for finding its row on the home page: never printed. */
  title: string;
  workers: number;
  entries: number;
}

/** The open Coordinators with the most and the fewest Workers, of those the home pages show by a name of their own. */
export function chooseCoordinators(path: string): Chosen[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT c.id, c.title,
          (SELECT count(*) FROM crd_workers w WHERE w.coordinator_id = c.id) AS workers,
          (SELECT count(*) FROM crd_entries e WHERE e.coordinator_id = c.id) AS entries
        FROM crd_coordinators c
        WHERE c.status = 'open' AND trim(c.title) <> ''
          AND EXISTS (SELECT 1 FROM crd_batches b WHERE b.coordinator_id = c.id)
          AND (SELECT count(*) FROM crd_coordinators o WHERE o.title = c.title) = 1
        ORDER BY workers DESC, entries DESC, c.id`,
      )
      .all() as unknown as Omit<Chosen, 'label'>[];
    const [big] = rows;
    if (!big) throw new Error('这个数据库里没有打开的、有名字的 Coordinator，量不了');
    const small = rows.length > 1 ? rows.at(-1) : undefined;
    return [{ label: 'big', ...big }, ...(small ? [{ label: 'small' as const, ...small }] : [])];
  } finally {
    db.close();
  }
}

/** The session, including old registrations, with the most timeline items in this Coordinator's replica. */
export function longestWorkerSession(path: string, id: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare(`
      SELECT name, n, (SELECT count(*) FROM as_replica_items i WHERE i.session_id = s.session_id) AS items
      FROM crd_worker_sessions s WHERE coordinator_id = ? ORDER BY items DESC, name, n LIMIT 1
    `)
      .get(id) as { name: string; n: number; items: number } | undefined;
  } finally {
    db.close();
  }
}

/**
 * One measurement at a time on this Mac, perf:bench included (apps/server/src/cli/perf-bench.ts holds the same lock,
 * which goes with its process). Asked for again and again rather than waited for in SQLite, which would hold up
 * Ctrl-C too.
 */
export async function waitForTurn(
  say: (line: string) => void,
  path = join(tmpdir(), 'vibench-perf-bench.lock'),
): Promise<() => void> {
  const lock = new DatabaseSync(path);
  for (let told = false; !taken(lock); told = true) {
    if (!told) say('另一个测量正在跑，等它结束……');
    await sleep(500);
  }
  return () => lock.close();
}

function taken(lock: DatabaseSync): boolean {
  try {
    lock.exec('BEGIN EXCLUSIVE');
    return true;
  } catch (error) {
    if (!/locked|busy/.test(String(error))) throw error;
    return false;
  }
}
