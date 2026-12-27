// db-tools of a fake package (apps/server/src/cli/db-tools.ts's commands and output) on the fake JSON
// database of server-main.mjs. A migration folder whose name has "broken" in it fails migrate-check.
// Each call is logged to $FAKE_DB_TOOLS_LOG when set.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [command, ...args] = process.argv.slice(2);
if (process.env.FAKE_DB_TOOLS_LOG) appendFileSync(process.env.FAKE_DB_TOOLS_LOG, JSON.stringify([command, ...args]) + '\n');
const fail = (error, message) => {
  console.error(JSON.stringify({ error, message }));
  process.exit(1);
};
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const print = (value) => console.log(JSON.stringify(value));

if (command === 'snapshot') {
  const [db, dir] = args;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, 'vibench.sqlite');
  if (existsSync(target)) fail('snapshot_failed', `${target} exists`);
  copyFileSync(db, target);
  print({ path: target, migrations: read(target).migrations, bytes: statSync(target).size });
} else if (command === 'migrations') {
  if (!existsSync(args[0])) fail('migrations_failed', `no database ${args[0]}`);
  print({ migrations: read(args[0]).migrations });
} else if (command === 'device-migrations') {
  if (!existsSync(args[0])) print({ migrations: 0, lastAppliedAt: null });
  else print({ migrations: read(args[0]).migrations, lastAppliedAt: statSync(args[0]).mtime.toISOString() });
} else if (command === 'end-device-sessions') {
  print({ ended: 0 });
} else if (command === 'project-paths') {
  print({ paths: read(args[0]).projects ?? [] });
} else if (command === 'integrity') {
  print({ ok: true, result: ['ok'] });
} else if (command === 'migrate-check') {
  const [copy, flag, dir] = args;
  if (flag !== '--migrations') fail('usage', 'no --migrations');
  const names = readdirSync(dir).filter((name) => !name.startsWith('.'));
  const broken = names.find((name) => name.includes('broken'));
  if (broken) fail('migrate_failed', `${broken}: no such table: missing`);
  const data = read(copy);
  data.migrations = names.length;
  writeFileSync(copy, JSON.stringify(data));
  print({ applied: names, migrations: names.length, migrationsDir: dir });
} else fail('usage', `unknown command ${command}`);
