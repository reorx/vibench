// The database tools of the installed `vibench` (kb/plans/2026-11-13-release-install/release-package.md, B4), run by the
// package's own program: bin/vibench __db-tools <command> … (packages with Node ran server/cli/db-tools.mjs on it).
// One JSON line on standard output when it worked; exit code 1 and {"error","message"} as the last line of standard
// error when not. Logs go to standard error.
//
//   storage <database>               read a storage scan from stdin and return the local breakdown
//   snapshot <database> <dir>        VACUUM INTO <dir>/<file name> (0600), integrity_check before and after
//   integrity <database>             PRAGMA integrity_check
//   migrations <database>            how many migrations it has had
//   device-migrations <store>        the same of a Dispatcher's device store (<state_dir>/sessions.sqlite), and when the
//                                    last one ran; 0 when there is none
//   end-device-sessions <store> <agent>
//                                    end that Agent's sessions in a device store, for a version that does not know
//                                    the Agent; only with the Dispatcher stopped
//   project-paths <database> <device id>
//                                    the folders of the device's Projects, the deleted ones too
//   migrate-check <copy> [--migrations <dir>]
//                                    migrate a throwaway copy the way the Server would; the folder defaults to
//                                    $VIBENCH_RESOURCE_DIR/drizzle (this checkout's without it); usage when that
//                                    folder is not there (inside bin/vibench there is no checkout)
//   clear-device-token <database> <device id> [--state-dir <dir>]
//                                    the way back from the live switch (kb/plans/2026-11-13-release-install/live-switch.md, S5):
//                                    clear the token adoption gave a device. Only with the Server stopped: holds its
//                                    owner lock in <dir>, by default relay/ beside the database's data/ (the installed
//                                    layout, <home>/data/vibench.sqlite and <home>/relay)

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { json } from 'node:stream/consumers';
import { migrationsDir, openDatabaseReadOnly } from '../db/client.ts';
import type { Scan } from '../domain/storage.ts';
import {
  ToolError,
  appliedMigrations,
  checkIntegrity,
  clearDeviceToken,
  deviceMigrations,
  endDeviceSessions,
  migrateCheck,
  projectPaths,
  snapshot,
} from '../db/tools.ts';
import type { Logger } from '../logger.ts';
import { acquireOwner } from '../relay/state.ts';

class UsageError extends Error {}

const stderrLogger: Logger = {
  info: (message, fields) => console.error(JSON.stringify({ level: 'info', message, ...fields })),
  warn: (message, fields) => console.error(JSON.stringify({ level: 'warn', message, ...fields })),
  error: (message, fields) => console.error(JSON.stringify({ level: 'error', message, ...fields })),
};

/** The error code each command fails with: what went wrong is in the message. */
const FAILURES: Record<string, string> = {
  storage: 'storage_failed',
  snapshot: 'snapshot_failed',
  integrity: 'integrity_failed',
  migrations: 'migrations_failed',
  'device-migrations': 'migrations_failed',
  'end-device-sessions': 'end_sessions_failed',
  'project-paths': 'project_paths_failed',
  'migrate-check': 'migrate_failed',
  'clear-device-token': 'clear_failed',
};

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: { migrations: { type: 'string' }, 'state-dir': { type: 'string' } },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

async function storage(path: string) {
  const { storageResult } = await import('../domain/storage.ts');
  const { config, id, report, at, previous } = (await json(process.stdin)) as Scan;
  const client = openDatabaseReadOnly(path);
  try {
    client.exec('BEGIN');
    return storageResult({ $client: client }, { ...config, dbPath: path }, id, true, report, at, previous);
  } finally {
    client.close();
  }
}

function run(args: string[]): unknown {
  const { values, positionals } = parse(args);
  const [command, database, dir, ...rest] = positionals;
  const arity = {
    storage: 1,
    snapshot: 2,
    integrity: 1,
    migrations: 1,
    'device-migrations': 1,
    'end-device-sessions': 2,
    'project-paths': 2,
    'migrate-check': 1,
    'clear-device-token': 2,
  }[command ?? ''];
  if (arity === undefined || [database, dir].filter(Boolean).length !== arity || rest.length > 0)
    throw new UsageError(
      'usage: db-tools snapshot <database> <dir> | integrity <database> | migrations <database> | device-migrations <store> | end-device-sessions <store> <agent> | project-paths <database> <device id> | migrate-check <database> [--migrations <dir>] | clear-device-token <database> <device id> [--state-dir <dir>]',
    );
  if (values.migrations !== undefined && command !== 'migrate-check')
    throw new UsageError('--migrations is for migrate-check');
  if (values['state-dir'] !== undefined && command !== 'clear-device-token')
    throw new UsageError('--state-dir is for clear-device-token');
  if (command === 'clear-device-token')
    return withServerStopped(values['state-dir'] ?? join(dirname(dirname(resolve(database!))), 'relay'), () =>
      clearDeviceToken(database!, dir!),
    );
  if (command === 'storage') return storage(database!);
  if (command === 'snapshot') return snapshot(database!, dir!);
  if (command === 'integrity') return checkIntegrity(database!);
  if (command === 'migrations') return { migrations: appliedMigrations(database!) };
  if (command === 'device-migrations') return deviceMigrations(database!);
  if (command === 'end-device-sessions') return endDeviceSessions(database!, dir!);
  if (command === 'project-paths') return projectPaths(database!, dir!);
  const folder = values.migrations ?? migrationsDir();
  // In bin/vibench the default is inside the binary, where there are none: the caller names the package's folder.
  if (values.migrations === undefined && !existsSync(folder))
    throw new UsageError(`no migrations in ${folder}: give the package's folder with --migrations <dir>`);
  return migrateCheck(database!, folder, stderrLogger);
}

/**
 * Runs `change` holding the owner lock of a Server's relay state directory, the lock a running Server holds
 * (relay/state.ts, acquireOwner), so never beside one. The lock file must be there already: without it no Server has
 * run with that directory, so it is the wrong one, and a running Server would go unnoticed.
 */
function withServerStopped<T>(stateDir: string, change: () => T): T {
  if (!existsSync(join(stateDir, 'owner.sqlite')))
    throw new ToolError(
      'no_owner_lock',
      `no Server has run with ${stateDir} (no owner.sqlite in it): name its relay state directory with --state-dir`,
    );
  let lock: DatabaseSync;
  try {
    lock = acquireOwner(stateDir);
  } catch {
    throw new ToolError('server_running', `the owner lock in ${stateDir} is held: stop the Server first`);
  }
  try {
    return change();
  } finally {
    lock.close();
  }
}

const args = process.argv.slice(2).filter((arg) => arg !== '--');
try {
  console.log(JSON.stringify(await run(args)));
} catch (error) {
  const code =
    error instanceof UsageError
      ? 'usage'
      : error instanceof ToolError
        ? error.code
        : (FAILURES[args[0] ?? ''] ?? 'failed');
  console.error(JSON.stringify({ error: code, message: (error as Error).message }));
  process.exitCode = 1;
}
