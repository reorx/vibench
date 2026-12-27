// The Server's programs inside bin/vibench (kb/plans/2026-12-07-runtime-layering/server-on-bun.md B6 C,「接口变动」1):
// the hidden entries __server, __db-tools, __server-cli <script>, __service-plist and __update. Inside a Vibench session each is refused before
// anything of the Server loads; outside, each runs the Server's own module with the arguments after its name.
// __db-tools answers exactly as the Server's db-tools.ts the Node packages ran (private archive: 2026-12-07-rl-p4-bridge.md
//「__db-tools 约定」), and in the shape the upgrade tests' stand-in (support/package/db-tools.mjs) answers in.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HIDDEN_ENTRIES, SESSION_MARKERS, SESSION_REFUSAL } from '../src/admin/commands.ts';
import { SERVER_SCRIPTS } from '../src/entries.ts';
import { DatabaseSync } from 'node:sqlite';
import { ENTRY, run, tempDir, type Ran } from './support/run.ts';

const work = tempDir('vb-entries-');
afterAll(() => work.remove());
let count = 0;
const fresh = () => {
  const dir = join(work.path, String(++count));
  mkdirSync(dir, { recursive: true });
  return dir;
};

const SERVER_DIR = join(import.meta.dirname, '../../server');
const DB_TOOLS = join(SERVER_DIR, 'src/cli/db-tools.ts');
const MIGRATIONS = join(SERVER_DIR, 'drizzle');
const STAND_IN = join(import.meta.dirname, 'admin/support/package/db-tools.mjs');
const NODE = Bun.which('node') ?? '/usr/local/bin/node';
const silent = { info() {}, warn() {}, error() {} };
// A path, not a literal: tsc leaves the Server's source to the Server's own tsconfig (src/entries.ts).
const { openDatabase, openDatabaseReadOnly } = (await import(join(SERVER_DIR, 'src/db/client.ts'))) as {
  openDatabaseReadOnly(path: string): DatabaseSync;
  openDatabase(path: string, options: object): { $client: { exec(sql: string): void; close(): void } };
};

/** As vibench runs a version's db-tools (node-admin.ts): HOME, PATH and TMPDIR only, in the home. */
function plainEnv(home: string): Record<string, string> {
  return { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR ?? '/tmp' };
}

/** A database of this checkout with one user, out of WAL mode (Bun defers close while statements live). */
function database(dir: string): string {
  const path = join(dir, 'vibench.sqlite');
  const db = openDatabase(path, { logger: silent, backup: false });
  db.$client.exec(
    "INSERT INTO users (id, username, passwordHash, createdAt, updatedAt) VALUES ('usr_1', 'me', 'h', '2026-11-13T00:00:00Z', '2026-11-13T00:00:00Z')",
  );
  db.$client.exec('PRAGMA journal_mode = DELETE');
  db.$client.close();
  return path;
}

/** A Dispatcher's store with one migration, as it notes them (apps/dispatcher/src/session-store.ts). */
function storeWithOne(path: string): string {
  const client = new DatabaseSync(path);
  client.exec('CREATE TABLE __device_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  client.exec("INSERT INTO __device_migrations VALUES ('0000_a', '2026-12-08T00:00:00.000Z')");
  client.close();
  return path;
}

async function spawn(command: string[], cwd: string, env: Record<string, string>, input?: string): Promise<Ran> {
  const stdin = input === undefined ? 'ignore' : new TextEncoder().encode(input);
  const child = Bun.spawn(command, { cwd, env, stdin, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

/** The last line of standard error as JSON, as vibench reads a failure. */
const lastError = (ran: Ran) => JSON.parse(ran.stderr.trim().split('\n').at(-1)!) as { error: string; message: string };
const lastJson = (ran: Ran) => JSON.parse(ran.stdout.trim().split('\n').at(-1)!) as Record<string, unknown>;
/** Keys and the type of each value: the shape a caller relies on. */
const shape = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).map(([key, v]) => [key, Array.isArray(v) ? 'array' : typeof v]));

describe('inside a session', () => {
  test('every hidden entry: exit 1 with the refusal, even with --help; nothing of the Server loaded or written', async () => {
    const typed: Record<string, string[]> = {
      __server: [],
      '__db-tools': ['migrations', 'nowhere.sqlite'],
      '__server-cli': ['relay', 'status'],
      '__service-plist': ['server'],
      __update: ['start', 'download', '--expect', '1.2.3'],
    };
    expect(([...HIDDEN_ENTRIES] as string[]).sort()).toEqual(Object.keys(typed).sort());
    for (const marker of SESSION_MARKERS)
      for (const [entry, args] of Object.entries(typed))
        for (const help of [[], ['--help']]) {
          const home = fresh();
          const r = await run([entry, ...args, ...help], { HOME: home, [marker]: '' }, undefined, home);
          expect({ entry, marker, help, code: r.code, stderr: r.stderr, stdout: r.stdout }).toEqual({
            entry,
            marker,
            help,
            code: 1,
            stderr: `vibench：${SESSION_REFUSAL}\n`,
            stdout: '',
          });
          expect(readdirSync(home)).toEqual([]);
        }
  }, 60_000);
});

describe('__db-tools', () => {
  test('answers byte for byte as the Server’s db-tools.ts on the same input: every command, success and failure', async () => {
    const dir = fresh();
    const db = database(dir);
    const store = storeWithOne(join(dir, 'sessions.sqlite'));
    const cases: Array<[string, (side: string) => string[]]> = [
      ['migrations', () => ['migrations', db]],
      ['device-migrations', () => ['device-migrations', store]],
      ['device-migrations of no store', () => ['device-migrations', join(dir, 'none.sqlite')]],
      ['device-migrations of something else', () => ['device-migrations', DB_TOOLS]],
      ['end-device-sessions of a store without any', () => ['end-device-sessions', store, 'pi']],
      ['integrity', () => ['integrity', db]],
      ['snapshot', (side) => ['snapshot', db, join(dir, `snap-${side}`)]],
      ['snapshot onto one already there', () => ['snapshot', db, dir]],
      ['migrations of no database', () => ['migrations', join(dir, 'missing.sqlite')]],
      ['an unknown command', () => ['vacuum', db]],
      ['too many arguments', () => ['integrity', db, 'extra']],
      ['--migrations on another command', () => ['migrations', db, '--migrations', MIGRATIONS]],
      ['a lone -- is ignored', () => ['--', 'migrations', db]],
    ];
    for (const [name, args] of cases) {
      const ours = await run(['__db-tools', ...args('vibench')], plainEnv(dir), undefined, dir);
      const theirs = await spawn([process.execPath, DB_TOOLS, ...args('server')], dir, plainEnv(dir));
      const plain = (ran: Ran) => ({
        code: ran.code,
        stdout: ran.stdout.replaceAll('snap-vibench', 'snap-X').replaceAll('snap-server', 'snap-X'),
        error: ran.code === 0 ? null : lastError(ran),
      });
      expect({ name, ...plain(ours) }).toEqual({ name, ...plain(theirs) });
    }
  }, 60_000);

  test('migrate-check migrates a copy as the Server’s does; without --migrations it says how to call it', async () => {
    const dir = fresh();
    const runs: Ran[] = [];
    for (const side of ['vibench', 'server']) {
      const copy = join(dir, `${side}.sqlite`);
      writeFileSync(copy, readFileSync(database(fresh())));
      const args = ['migrate-check', copy, '--migrations', MIGRATIONS];
      runs.push(
        side === 'vibench'
          ? await run(['__db-tools', ...args], plainEnv(dir), undefined, dir)
          : await spawn([process.execPath, DB_TOOLS, ...args], dir, plainEnv(dir)),
      );
    }
    expect(runs.map((ran) => ran.code)).toEqual([0, 0]);
    expect(lastJson(runs[0]!)).toEqual(lastJson(runs[1]!));
    expect(lastJson(runs[0]!)).toMatchObject({ applied: [], migrationsDir: MIGRATIONS });
    expect(existsSync(join(dir, 'vibench.sqlite-wal'))).toBe(false);

    // A compiled bin/vibench has no checkout to default to: the folder must be given.
    const copy = join(dir, 'vibench.sqlite');
    const missing = await run(
      ['__db-tools', 'migrate-check', copy],
      { ...plainEnv(dir), VIBENCH_RESOURCE_DIR: join(dir, 'nowhere') },
      undefined,
      dir,
    );
    expect(missing.code).toBe(1);
    expect(lastError(missing)).toEqual({ error: 'usage', message: expect.stringContaining('--migrations') });
  }, 60_000);

  // The one program of a new package that an old version's `vibench upgrade` runs on its database before it stops
  // anything: what it says is what the old version prints.
  test.skipIf(process.platform !== 'darwin')(
    'migrate-check below macOS 15: refused with the reason, the copy as it was; the other commands answer',
    async () => {
      const dir = fresh();
      const copy = database(dir);
      const bytes = readFileSync(copy);
      writeFileSync(join(dir, 'sw_vers'), '#!/bin/sh\nprintf \'%s\\n\' "$MACOS"\n', { mode: 0o755 });
      const env = (macos: string) => ({ ...plainEnv(dir), PATH: `${dir}:/usr/bin:/bin`, MACOS: macos });
      const check = ['__db-tools', 'migrate-check', copy, '--migrations', MIGRATIONS];
      for (const [macos, message] of [
        ['14.8.3', 'Vibench 需要 macOS 15 或更新版本，这台是 macOS 14.8.3'],
        ['', '读不出这台 Mac 的系统版本（sw_vers -productVersion 输出「」），Vibench 需要 macOS 15 或更新版本'],
      ] as const) {
        const ran = await run(check, env(macos), undefined, dir);
        expect({ code: ran.code, stdout: ran.stdout }).toEqual({ code: 1, stdout: '' });
        expect(lastError(ran)).toEqual({ error: 'macos_unsupported', message });
      }
      expect(readFileSync(copy).equals(bytes)).toBe(true);
      expect((await run(['__db-tools', 'migrations', copy], env('14.8.3'), undefined, dir)).code).toBe(0);
      expect((await run(check, env('15.0'), undefined, dir)).code).toBe(0);
    },
    60_000,
  );

  test('clear-device-token answers as the Server’s: cleared, then no token, an unknown device, no owner lock', async () => {
    const sides: Record<string, unknown[]> = {};
    for (const side of ['vibench', 'server']) {
      const dir = fresh();
      const db = database(dir);
      const client = new DatabaseSync(db);
      client.exec(
        "INSERT INTO devices (id, name, version, os, arch, createdAt, tokenHash) VALUES ('dsp_x', 'Mac', '1', 'darwin', 'arm64', '2026-12-07T00:00:00Z', 'hash')",
      );
      client.close();
      // A Server has run with this relay state directory (its owner lock file is there), and is not running now.
      const state = join(dir, 'relay');
      mkdirSync(state);
      writeFileSync(join(state, 'owner.sqlite'), '');
      const calls = [
        ['clear-device-token', db, 'dsp_x', '--state-dir', state],
        ['clear-device-token', db, 'dsp_x', '--state-dir', state],
        ['clear-device-token', db, 'dsp_none', '--state-dir', state],
        ['clear-device-token', db, 'dsp_x', '--state-dir', join(dir, 'never-ran')],
      ];
      sides[side] = [];
      for (const args of calls) {
        const ran =
          side === 'vibench'
            ? await run(['__db-tools', ...args], plainEnv(dir), undefined, dir)
            : await spawn([process.execPath, DB_TOOLS, ...args], dir, plainEnv(dir));
        sides[side]!.push(JSON.parse(JSON.stringify({ code: ran.code, out: ran.code ? lastError(ran) : lastJson(ran) }).replaceAll(dir, '<dir>')));
      }
    }
    expect(sides.vibench).toEqual(sides.server!);
    expect(sides.vibench!.map((r) => (r as { out: { error?: string } }).out.error ?? 'ok')).toEqual([
      'ok',
      'no_token',
      'device_not_found',
      'no_owner_lock',
    ]);
    expect(sides.vibench![0]).toEqual({ code: 0, out: { deviceId: 'dsp_x', changed: 1 } });
  }, 60_000);

  test('the upgrade tests’ stand-in answers in the same shape for what vibench calls', async () => {
    const dir = fresh();
    const db = database(dir);
    const fake = join(dir, 'fake.json');
    writeFileSync(fake, JSON.stringify({ migrations: 2, rows: [] }));
    const fakeMigrations = join(dir, 'fake-drizzle');
    mkdirSync(join(fakeMigrations, '00000000000001_m1'), { recursive: true });
    const copy = join(dir, 'copy.sqlite');
    writeFileSync(copy, readFileSync(db));
    const pairs: Array<[string[], string[]]> = [
      [
        ['snapshot', db, join(dir, 'a')],
        ['snapshot', fake, join(dir, 'b')],
      ],
      [
        ['migrations', db],
        ['migrations', fake],
      ],
      [
        ['device-migrations', join(dir, 'none')],
        ['device-migrations', join(dir, 'none')],
      ],
      [
        ['device-migrations', storeWithOne(join(dir, 'sessions.sqlite'))],
        ['device-migrations', fake],
      ],
      [
        ['integrity', db],
        ['integrity', fake],
      ],
      [
        ['migrate-check', copy, '--migrations', MIGRATIONS],
        ['migrate-check', fake, '--migrations', fakeMigrations],
      ],
    ];
    for (const [real, standIn] of pairs) {
      const ours = await run(['__db-tools', ...real], plainEnv(dir), undefined, dir);
      const theirs = await spawn([NODE, STAND_IN, ...standIn], dir, plainEnv(dir));
      expect({ command: real[0], code: ours.code, shape: shape(lastJson(ours)) }).toEqual({
        command: real[0],
        code: theirs.code,
        shape: shape(lastJson(theirs)),
      });
    }
  }, 60_000);
});

describe('__server-cli', () => {
  test('each script runs the Server’s own one, with the arguments after its name', async () => {
    const dir = fresh();
    // Each refuses its arguments in its own words: which module ran shows, and nothing is touched.
    const said: Record<(typeof SERVER_SCRIPTS)[number], { args: string[]; stderr: RegExp }> = {
      relay: { args: ['nonsense', 'extra'], stderr: /"error":"invalid_message"/ },
      direct: { args: ['nonsense'], stderr: /"error":"invalid_message"/ },
      'set-user': { args: [], stderr: /usage: pnpm user:set/ },
      'session-stop': { args: [], stderr: /session:stop: 用法/ },
      'verification-remove': { args: [], stderr: /^verification:remove: /m },
      'dev-to-live': { args: [], stderr: /usage: dev-to-live\.ts import/ },
      smoke: { args: [], stderr: /"error":"smoke_failed".*usage: smoke/ },
    };
    expect(Object.keys(said).sort()).toEqual([...SERVER_SCRIPTS].sort());
    for (const [script, { args, stderr }] of Object.entries(said)) {
      const r = await run(['__server-cli', script, ...args], plainEnv(dir), undefined, dir);
      expect({ script, code: r.code, stderr: r.stderr }).toEqual({
        script,
        code: 1,
        stderr: expect.stringMatching(stderr),
      });
    }
    expect(readdirSync(dir)).toEqual([]);
  }, 60_000);

  test('set-user and relay status run to the end as the Server’s own scripts do: the account is made, the status read', async () => {
    const results: Record<string, unknown> = {};
    for (const side of ['vibench', 'server']) {
      const dir = fresh();
      mkdirSync(join(dir, 'data'));
      const env = {
        ...plainEnv(dir),
        VIBENCH_DB_PATH: join(dir, 'data', 'vibench.sqlite'),
        VIBENCH_RELAY_STATE_DIR: join(dir, 'relay'),
        VIBENCH_RESOURCE_DIR: SERVER_DIR,
        VIBENCH_AGENT_KEY: 'k'.repeat(43),
      };
      const script = (name: string, args: string[], input?: string) =>
        side === 'vibench'
          ? spawn([process.execPath, ENTRY, '__server-cli', name, ...args], dir, env, input)
          : spawn([process.execPath, join(SERVER_DIR, 'src/cli', `${name}.ts`), ...args], dir, env, input);
      const user = await script('set-user', ['me'], 'password1\n');
      const status = await script('relay', ['status']);
      const db = openDatabaseReadOnly(env.VIBENCH_DB_PATH);
      const users = db.prepare('SELECT username FROM users').all();
      db.close();
      results[side] = {
        // The migration logs before it carry times and paths: the result is the last line.
        user: { code: user.code, said: user.stdout.trim().split('\n').at(-1) },
        status: { code: status.code, value: { ...(JSON.parse(status.stdout) as object), observedAt: '<time>' } },
        users,
      };
    }
    expect(results.vibench).toEqual(results.server);
    expect(results.vibench).toMatchObject({
      user: { code: 0, said: 'Password set for me. Existing logins were signed out.' },
      status: { code: 0, value: { membership: 'unjoined' } },
      users: [{ username: 'me' }],
    });
  }, 60_000);

  test('a script it does not know, or none: usage, exit 2', async () => {
    const dir = fresh();
    for (const args of [['__server-cli'], ['__server-cli', 'db-tools'], ['__server-cli', 'main']]) {
      const r = await run(args, plainEnv(dir), undefined, dir);
      expect({ args, code: r.code }).toEqual({ args, code: 2 });
      expect(r.stderr).toContain('__server-cli');
    }
  });
});

describe('__server', () => {
  test('starts the Server with the environment it is given, and stops on SIGTERM', async () => {
    const dir = fresh();
    const child = Bun.spawn([process.execPath, join(import.meta.dirname, '../src/main.ts'), '__server'], {
      cwd: dir,
      env: {
        ...plainEnv(dir),
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        VIBENCH_AGENT_KEY: 'k'.repeat(43),
        VIBENCH_DB_PATH: join(dir, 'vibench.sqlite'),
        VIBENCH_RELAY_STATE_DIR: join(dir, 'relay'),
        VIBENCH_MIGRATION_BACKUP: 'off',
        VIBENCH_HOST: '127.0.0.1',
        VIBENCH_PORT: '0',
        VIBENCH_RESOURCE_DIR: join(SERVER_DIR),
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const reader = child.stdout.getReader();
    let out = '';
    while (!out.includes('vibench server is listening')) {
      const { value, done } = await reader.read();
      if (done) break;
      out += new TextDecoder().decode(value);
    }
    expect(out).toContain('vibench server is listening');
    child.kill('SIGTERM');
    expect(await child.exited).toBe(0);
    expect(existsSync(join(dir, 'vibench.sqlite'))).toBe(true);
  }, 30_000);
});
