import { createHmac } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@vibench/test-kit';
import { loadConfig } from '../src/config.ts';
import { MIGRATIONS_DIR, migrationsDir } from '../src/db/client.ts';
import { createRuntime } from '../src/runtime.ts';
import { SECRET, startSession, startTestServer } from './support/harness.ts';

// The installed Server (kb/plans/2026-11-13-release-install/release-package.md, A4) gets its version from VIBENCH_VERSION,
// which the launcher reads from the package's release.json; the binaries it hands out are of that version.
// Without it (dev, e2e, the live worktree) it is still the version in the checkout's package.json files, read when
// asked. Its migrations are in VIBENCH_RESOURCE_DIR/drizzle when that is set, and a start during an upgrade, which
// has just taken its own snapshot, can turn off the copy the Server makes before migrating.

const DISPATCHER_VERSION: string = JSON.parse(
  readFileSync(new URL('../../dispatcher/package.json', import.meta.url), 'utf8'),
).version;
const CLI_VERSION: string = JSON.parse(
  readFileSync(new URL('../../cli/package.json', import.meta.url), 'utf8'),
).version;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-server-version-'));
  dirs.push(dir);
  return dir;
}

function file(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content, { mode: 0o755 });
  return path;
}

function credential(sessionId: string): string {
  return createHmac('sha256', SECRET).update(`vibench-cli:${sessionId}`).digest('base64url');
}

describe('VIBENCH_VERSION', () => {
  it.each(['0.16.0', '0.16.0-local.202611131200', '1.0.0-nightly.20261113.1', '1.0.0+build.7'])(
    '%s 是合法的版本',
    (value) => {
      expect(loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_VERSION: value }).version).toBe(value);
    },
  );

  it.each(['abc', '1.0', '01.0.0', '1.0.0 x', '1.0.0\r\nX-Evil: 1', 'v1.0.0'])('%j 不是 semver：启动失败', (value) => {
    expect(() => loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_VERSION: value })).toThrow(/VIBENCH_VERSION/);
  });

  it('不设就没有，空值同不设', () => {
    expect(loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET }).version).toBeUndefined();
    expect(loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_VERSION: '' }).version).toBeUndefined();
  });
});

describe('发给设备的两个二进制报的版本', () => {
  async function serving(overrides: Parameters<typeof startTestServer>[0] = {}) {
    const dir = temp();
    return startTestServer({
      dispatcherBinary: file(dir, 'vibench-dispatcher', 'dispatcher bytes'),
      cliBinary: file(dir, 'vibench', 'cli bytes'),
      ...overrides,
    });
  }

  const platform = process.arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';

  it('设了 VIBENCH_VERSION：Dispatcher、CLI 的下载和 /agent/v1 的响应都报它，不看 package.json', async () => {
    const server = await serving({ version: '0.16.0-local.202611131200' });
    const dispatcher = await fetch(`${server.url}/dispatcher/download/${platform}`);
    expect(dispatcher.status).toBe(200);
    expect(dispatcher.headers.get('x-vibench-version')).toBe('0.16.0-local.202611131200');
    const cli = await fetch(`${server.url}/cli/download/${platform}`);
    expect(cli.status).toBe(200);
    expect(cli.headers.get('x-vibench-cli-version')).toBe('0.16.0-local.202611131200');

    const { sessionId } = await startSession(server);
    const agent = await fetch(`${server.url}/agent/v1/issue`, {
      headers: { 'X-Vibench-Session': sessionId, Authorization: `Bearer ${credential(sessionId)}` },
    });
    expect(agent.status).toBe(200);
    expect(agent.headers.get('x-vibench-cli-version')).toBe('0.16.0-local.202611131200');
  });

  it('没设：仍是 apps/dispatcher、apps/cli 的 package.json 里的版本（dev、e2e、live worktree 行为不变）', async () => {
    const server = await serving();
    const dispatcher = await fetch(`${server.url}/dispatcher/download/${platform}`);
    expect(dispatcher.headers.get('x-vibench-version')).toBe(DISPATCHER_VERSION);
    const cli = await fetch(`${server.url}/cli/download/${platform}`);
    expect(cli.headers.get('x-vibench-cli-version')).toBe(CLI_VERSION);
  });

  it('Dispatcher 的版本是请求时读的 package.json（不是编译进去的），读不到就 404 dispatcher_unavailable', async () => {
    const dir = temp();
    const pkg = file(dir, 'package.json', JSON.stringify({ version: '9.9.9' }));
    const server = await serving({ dispatcherPackage: pkg });
    expect((await fetch(`${server.url}/dispatcher/download/${platform}`)).headers.get('x-vibench-version')).toBe(
      '9.9.9',
    );
    writeFileSync(pkg, JSON.stringify({ version: '9.9.10' }));
    expect((await fetch(`${server.url}/dispatcher/download/${platform}`)).headers.get('x-vibench-version')).toBe(
      '9.9.10',
    );

    rmSync(pkg);
    const missing = await fetch(`${server.url}/dispatcher/download/${platform}`);
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as any).error.code).toBe('dispatcher_unavailable');
  });

  it('安装版没有 package.json：设了 VIBENCH_VERSION 就照常下载', async () => {
    const dir = temp();
    const server = await serving({
      version: '0.16.0',
      dispatcherPackage: join(dir, 'missing.json'),
      cliPackage: join(dir, 'missing.json'),
    });
    expect((await fetch(`${server.url}/dispatcher/download/${platform}`)).status).toBe(200);
    expect((await fetch(`${server.url}/cli/download/${platform}`)).status).toBe(200);
  });
});

describe('VIBENCH_RESOURCE_DIR（安装版的 current/server）', () => {
  it('发给设备的两个二进制默认是同一个包里 bin/ 下的；显式的 VIBENCH_CLI_BINARY、VIBENCH_DISPATCHER_BINARY 优先', () => {
    const config = loadConfig({ VIBENCH_AGENT_KEY: 'k', VIBENCH_RESOURCE_DIR: '/Users/me/.vibench/current/server' });
    expect(config.resourceDir).toBe('/Users/me/.vibench/current/server');
    expect(config.cliBinary).toBe('/Users/me/.vibench/current/bin/vibench');
    expect(config.dispatcherBinary).toBe('/Users/me/.vibench/current/bin/vibench-dispatcher');
    const explicit = loadConfig({
      VIBENCH_AGENT_KEY: 'k',
      VIBENCH_RESOURCE_DIR: '/Users/me/.vibench/current/server',
      VIBENCH_CLI_BINARY: '/opt/vibench',
      VIBENCH_DISPATCHER_BINARY: '/opt/vibench-dispatcher',
    });
    expect([explicit.cliBinary, explicit.dispatcherBinary]).toEqual(['/opt/vibench', '/opt/vibench-dispatcher']);
  });

  it('没设：两个二进制仍是 checkout 的 dist（undefined）；相对路径启动失败', () => {
    const config = loadConfig({ VIBENCH_AGENT_KEY: 'k' });
    expect([config.resourceDir, config.cliBinary, config.dispatcherBinary]).toEqual([undefined, undefined, undefined]);
    expect(() => loadConfig({ VIBENCH_AGENT_KEY: 'k', VIBENCH_RESOURCE_DIR: 'current/server' })).toThrow(/VIBENCH_RESOURCE_DIR/);
  });

  it('Server 从它的 drizzle/ 迁移', async () => {
    const dir = temp();
    const resources = join(dir, 'server');
    cpSync(MIGRATIONS_DIR, join(resources, 'drizzle'), { recursive: true });
    mkdirSync(join(resources, 'drizzle', '29991231000000_harmless'));
    writeFileSync(join(resources, 'drizzle', '29991231000000_harmless', 'migration.sql'), 'ALTER TABLE `users` ADD `nickname` text;');
    const config = {
      ...loadConfig({ VIBENCH_AGENT_KEY: 'k', VIBENCH_DB_PATH: join(dir, 'vibench.sqlite'), VIBENCH_RESOURCE_DIR: resources }),
      relayStateDir: undefined,
    };
    const runtime = createRuntime(config, { logger: { info() {}, warn() {}, error() {} } });
    const last = runtime.db.$client.prepare('SELECT name FROM __drizzle_migrations ORDER BY id DESC LIMIT 1').get()?.name;
    await runtime.close();
    expect(last).toBe('29991231000000_harmless');
  });
});

describe('迁移文件的位置', () => {
  it('VIBENCH_RESOURCE_DIR 设了就是它下面的 drizzle，没设是 apps/server/drizzle', () => {
    expect(migrationsDir({ VIBENCH_RESOURCE_DIR: '/Users/me/.vibench/current/server' })).toBe(
      '/Users/me/.vibench/current/server/drizzle',
    );
    expect(migrationsDir({})).toBe(MIGRATIONS_DIR);
    expect(migrationsDir({ VIBENCH_RESOURCE_DIR: '' })).toBe(MIGRATIONS_DIR);
    expect(readdirSync(MIGRATIONS_DIR)).toContain('20261113105836_vibench_home');
  });
});

describe('VIBENCH_MIGRATION_BACKUP', () => {
  it('默认迁移前备份；off 才不备份；别的值启动失败', () => {
    expect(loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET }).migrationBackup).toBe(true);
    expect(loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_MIGRATION_BACKUP: 'off' }).migrationBackup).toBe(
      false,
    );
    expect(() => loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_MIGRATION_BACKUP: 'no' })).toThrow();
  });

  it.each([
    [true, 1],
    [false, 0],
  ])(
    'Server 打开有待执行迁移的库：migrationBackup=%s 时留下 %i 份 .bak-*，迁移都执行了',
    async (migrationBackup, backups) => {
      const dir = temp();
      const config = {
        ...loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_DB_PATH: join(dir, 'vibench.sqlite') }),
        relayStateDir: undefined,
        migrationBackup,
      };
      const silent = { info() {}, warn() {}, error() {} };
      const runtime = createRuntime(config, { logger: silent });
      const applied = runtime.db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()?.n;
      await runtime.close();
      expect(applied).toBe(readdirSync(MIGRATIONS_DIR).filter((name) => /^\d{14}_/.test(name)).length);
      expect(readdirSync(dir).filter((name) => name.includes('.bak-'))).toHaveLength(backups);
    },
  );
});
