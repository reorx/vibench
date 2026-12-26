// The Server of a fake package (test/admin/support/fake-package.ts): what `vibench upgrade`, `setup` and
// `status` ask of a Server, on Node built-ins. Its database is JSON, {"migrations": n, "rows": [...]}; it
// "migrates" to the number of folders in <VIBENCH_RESOURCE_DIR>/drizzle, keeping a .bak-<time> copy first unless
// VIBENCH_MIGRATION_BACKUP=off. behaviour.json next to it: start "ok", "exit" (a --test-break package) or
// "migrate-then-exit" (it migrates the database, then fails). Every start is logged to <home>/run/fake-server.log.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

const env = process.env;
const resources = env.VIBENCH_RESOURCE_DIR;
const db = env.VIBENCH_DB_PATH;
const home = dirname(dirname(db));
const behaviour = JSON.parse(readFileSync(join(resources, 'behaviour.json'), 'utf8'));
mkdirSync(join(home, 'run'), { recursive: true });
appendFileSync(
  join(home, 'run', 'fake-server.log'),
  JSON.stringify({
    version: env.VIBENCH_VERSION ?? null,
    migrationBackup: env.VIBENCH_MIGRATION_BACKUP ?? null,
    dispatcherSecret: env.VIBENCH_DISPATCHER_SECRET ?? null,
    agentKey: Boolean(env.VIBENCH_AGENT_KEY),
    webOrigin: env.VIBENCH_WEB_ORIGIN ?? null,
    deviceBind: env.VIBENCH_DEVICE_BIND ?? null,
    via: env.FAKE_SERVER_VIA ?? 'node',
  }) + '\n',
);
if (behaviour.start === 'exit') {
  console.error('fake server: this package does not start');
  process.exit(1);
}
/** What the fake Dispatcher wrote when it came online: `ready`, or `unavailable <why>`. */
const sessionsStore = () => {
  const online = join(home, 'run', 'fake-dispatcher.online');
  if (behaviour.reportsStore === false || !existsSync(online)) return {};
  const [state, ...reason] = readFileSync(online, 'utf8').split(' ');
  return { sessionsStore: { state, ...(reason.length && { reason: reason.join(' ') }) } };
};
const migrations = readdirSync(join(resources, 'drizzle')).filter((name) => !name.startsWith('.')).length;
mkdirSync(dirname(db), { recursive: true });
const data = existsSync(db) ? JSON.parse(readFileSync(db, 'utf8')) : { migrations: 0, rows: [] };
if (data.migrations < migrations) {
  if (env.VIBENCH_MIGRATION_BACKUP !== 'off' && existsSync(db)) copyFileSync(db, `${db}.bak-${Date.now()}`);
  data.migrations = migrations;
}
// A polling reader must see a complete snapshot, including while writeFileSync truncates its target.
const pending = db + '.pending-' + process.pid;
writeFileSync(pending, JSON.stringify(data), { mode: 0o600 });
renameSync(pending, db);
if (behaviour.start === 'migrate-then-exit') {
  console.error('fake server: migrated, then failed');
  process.exit(1);
}

const dispatcherId = () => {
  const toml = join(home, 'dispatcher.toml');
  if (!existsSync(toml)) return undefined;
  return /^dispatcher_id = "(.*)"$/m.exec(readFileSync(toml, 'utf8'))?.[1];
};

const main = createServer((req, res) => {
  res.writeHead(req.url === '/healthz' ? 200 : 404).end();
});
const web = createServer((req, res) => {
  res.writeHead(req.url === '/api/auth/me' ? 401 : 404).end();
});
const sock = join(env.VIBENCH_RELAY_STATE_DIR, 'control.sock');
mkdirSync(dirname(sock), { recursive: true });
rmSync(sock, { force: true });
const owner = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const command = JSON.parse(body);
    const answer = (result) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
    if (command.command === 'server_status') {
      const id = dispatcherId(); // Simulate a device removed from the Server.
      return answer({
        version: env.VIBENCH_VERSION ?? null,
        build: env.VIBENCH_BUILD_ID,
        migrations: data.migrations,
        devices: id && id !== 'dsp_removed'
          ? [{ id, name: 'host', online: existsSync(join(home, 'run', 'fake-dispatcher.online')), loopback: true, version: env.VIBENCH_VERSION, readiness: { state: 'ready', reasons: [] }, ...sessionsStore() }]
          : [],
        listeners: {
          server: { host: '127.0.0.1', port: Number(env.VIBENCH_PORT), listening: true, error: null },
          web: { host: '127.0.0.1', port: Number(env.VIBENCH_WEB_PORT), listening: true, error: null },
          devices: env.VIBENCH_DEVICE_BIND ? { host: env.VIBENCH_DEVICE_BIND, port: Number(env.VIBENCH_DEVICE_PORT), listening: false, error: 'EADDRNOTAVAIL' } : null,
        },
      });
    }
    if (command.command === 'pair_code') {
      appendFileSync(join(home, 'run', 'fake-pair-codes.log'), JSON.stringify(command) + '\n');
      return answer({ id: 'pc_1', code: 'CODE-1234', expiresAt: new Date(Date.now() + 900_000).toISOString() });
    }
    res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, code: 'invalid_message' }));
  });
});
main.listen(Number(env.VIBENCH_PORT), '127.0.0.1');
web.listen(Number(env.VIBENCH_WEB_PORT), '127.0.0.1');
owner.listen(sock);
const stop = () => {
  rmSync(sock, { force: true });
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
