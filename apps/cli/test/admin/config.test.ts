// config.toml (spec 数据变动 4, C1): defaults, validation, the fixed-order writer, atomic 0600 writes,
// masking, the Server's environment, and `config import-live-env` with a made-up live.env.
import { loadConfig } from '@vibench/server/src/config.ts';
import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  generateAgentKey,
  getValue,
  importLiveEnv,
  initialConfig,
  fillDefaults,
  listEntries,
  parseConfig,
  parseEnvFile,
  readConfig,
  readDispatcherToml,
  serializeConfig,
  serverEnv,
  setValue,
  settings,
  unsetValue,
  updateDispatcherToml,
  writeConfig,
  type HostConfig,
} from '../../src/admin/config.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vibench-admin-config-');
afterAll(() => work.remove());

const KEY = 'k'.repeat(43);
const parsed = (text: string) => parseConfig(text).config;

test('update defaults and launcher overrides', () => {
  const base = initialConfig();
  expect(settings(base).update).toEqual({ check: true, manifestUrl: 'https://app.vibench.dev/release.json' });
  const url = 'https://example.org/release.json';
  const config = setValue(
    setValue(setValue(base, 'channel', 'local'), 'update.check', 'false'),
    'update.manifest_url',
    url,
  );
  expect(serverEnv(config, { version: '1.0.0' }, { build: 'test' }, '/test')).toMatchObject({
    VIBENCH_CHANNEL: 'local',
    VIBENCH_UPDATE_CHECK: 'false',
    VIBENCH_UPDATE_MANIFEST_URL: url,
  });
  expect(() => setValue(base, 'update.manifest_url', 'https://secret@example.org')).toThrow();
});

describe('defaults', () => {
  test('an empty file gets the documented defaults', () => {
    expect(settings(parsed('version = 1\n'))).toEqual({
      channel: 'stable',
      update: { check: true, manifestUrl: 'https://app.vibench.dev/release.json' },
      host: { name: undefined },
      server: {
        webOrigin: 'https://app.vibench.dev',
        port: 4630,
        webPort: 4638,
        directPort: 4632,
        secureCookie: false,
        pushProxy: undefined,
        pushSubject: undefined,
        loginTtlDays: undefined,
        loginMaxFailures: undefined,
        loginLockMinutes: undefined,
        commandTimeoutMs: undefined,
        autoResume: undefined,
        claudeApiLocal: true,
      },
      devices: {
        publicUrl: undefined,
        bind: undefined,
        port: 4631,
        tlsCert: undefined,
        tlsKey: undefined,
        claudeApi: false,
      },
      portless: { name: undefined },
      agentEnv: {},
      service: { keepVersions: 3, keepSnapshots: 5, proxyWaitSeconds: 120, healthSeconds: 60 },
      secrets: { agentKey: undefined },
    });
  });

  test('the hosted site follows the channel unless web_origin is set (plan D12)', () => {
    expect(settings(parsed('version = 1\nchannel = "nightly"\n')).server.webOrigin).toBe('https://nightly.vibench.dev');
    expect(settings(parsed('version = 1\nchannel = "local"\n')).server.webOrigin).toBe('https://app.vibench.dev');
    const own = parsed('version = 1\nchannel = "nightly"\n[server]\nweb_origin = "https://vibench.example.com"\n');
    expect(settings(own).server.webOrigin).toBe('https://vibench.example.com');
  });

  test('initialConfig writes the product defaults and a fresh agent key, not what the Server defaults itself', () => {
    const config = initialConfig({ agentKey: KEY });
    expect(serializeConfig(config)).toBe(
      [
        'version = 1',
        'channel = "stable"',
        '',
        '[server]',
        'port = 4630',
        'web_port = 4638',
        'direct_port = 4632',
        'claude_api_local = true',
        'secure_cookie = false',
        '',
        '[update]',
        'check = true',
        'manifest_url = "https://app.vibench.dev/release.json"',
        '',
        '[devices]',
        'port = 4631',
        'claude_api = false',
        '',
        '[service]',
        'keep_versions = 3',
        'keep_snapshots = 5',
        'proxy_wait_seconds = 120',
        'health_seconds = 60',
        '',
        '[secrets]',
        `agent_key = "${KEY}"`,
        '',
      ].join('\n'),
    );
  });

  test('generateAgentKey: 32 random bytes, base64url', () => {
    const a = generateAgentKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateAgentKey()).not.toBe(a);
  });

  test('fillDefaults adds only what is missing and keeps an existing key', () => {
    const existing = parsed(`version = 1\n[server]\nport = 4650\n[secrets]\nagent_key = "${KEY}"\n`);
    const { config, added } = fillDefaults(existing);
    expect(getValue(config, 'server.port')).toBe('4650');
    expect(getValue(config, 'secrets.agent_key')).toBe(KEY);
    expect(added).toEqual([
      'channel',
      'server.web_port',
      'server.direct_port',
      'update.check',
      'update.manifest_url',
      'server.claude_api_local',
      'server.secure_cookie',
      'devices.port',
      'devices.claude_api',
      'service.keep_versions',
      'service.keep_snapshots',
      'service.proxy_wait_seconds',
      'service.health_seconds',
    ]);
    expect(fillDefaults(config).added).toEqual([]);
    expect(fillDefaults(parsed('version = 1\n')).config.values['secrets.agent_key']).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('validation', () => {
  test('every bad value is reported at once, by key, without the value', () => {
    const text = [
      'version = 1',
      'channel = "beta"',
      '[host]',
      'name = "   "',
      '[server]',
      'port = 70000',
      'web_port = "4638"',
      'direct_port = 0',
      'secure_cookie = "yes"',
      'web_origin = "http://vibench.example.com"',
      'push_subject = "http://example.com"',
      'login_ttl_days = 0',
      '[devices]',
      'bind = "my-mac.local"',
      'public_url = "ftp://x"',
      '[portless]',
      'name = "Vibench Live"',
      '[agent_env]',
      'VIBENCH_SESSION = "x"',
      'http_proxy = "http://127.0.0.1:7897"',
      'ANTHROPIC_API_KEY = 1',
      '[service]',
      'keep_versions = 1',
      'keep_snapshots = 0',
      'proxy_wait_seconds = -1',
      'health_seconds = 1.5',
      '[secrets]',
      'agent_key = "short-secret-value"',
    ].join('\n');
    let message = '';
    try {
      parseConfig(text);
    } catch (error) {
      message = (error as Error).message;
    }
    for (const key of [
      'channel',
      'host.name',
      'server.port',
      'server.web_port',
      'server.direct_port',
      'server.secure_cookie',
      'server.web_origin',
      'server.push_subject',
      'server.login_ttl_days',
      'devices.bind',
      'devices.public_url',
      'portless.name',
      'agent_env.VIBENCH_SESSION',
      'agent_env.http_proxy',
      'agent_env.ANTHROPIC_API_KEY',
      'service.keep_versions',
      'service.keep_snapshots',
      'service.proxy_wait_seconds',
      'service.health_seconds',
      'secrets.agent_key',
    ])
      expect(message).toContain(key);
    expect(message).not.toContain('short-secret-value');
  });

  test('the format version must be 1, and a TOML syntax error names the file', () => {
    expect(() => parseConfig('version = 2\n')).toThrow(/version/);
    expect(() => parseConfig('channel = "stable"\n')).toThrow(/version/);
    expect(() => parseConfig('version = 1\n[server\n', '/h/config.toml')).toThrow(/\/h\/config\.toml/);
  });

  test('accepted forms: localhost http origin, IPv6 bind, proxies and Anthropic variables', () => {
    const config = parsed(
      [
        'version = 1',
        '[server]',
        'web_origin = "http://localhost:4621"',
        'push_proxy = "http://127.0.0.1:7897"',
        'push_subject = "mailto:me@example.com"',
        '[devices]',
        'bind = "fd7a:115c:a1e0::1"',
        'public_url = "http://100.64.0.1:4631"',
        '[agent_env]',
        'ANTHROPIC_BASE_URL = "https://api.example.com"',
        'CODEX_HOME = "/Users/me/.codex"',
        'CLAUDE_CONFIG_DIR = "/Users/me/.claude"',
        'NO_PROXY = "localhost"',
        'HTTPS_PROXY = "http://127.0.0.1:7897"',
        'ALL_PROXY = "http://127.0.0.1:7897"',
      ].join('\n'),
    );
    expect(Object.keys(settings(config).agentEnv)).toHaveLength(6);
  });
});

describe('unknown keys', () => {
  test('are kept through a write and reported as warnings, so a rollback or a newer version loses nothing', () => {
    const text = [
      'version = 1',
      'future_top = "x"',
      '[server]',
      'port = 4650',
      'future_flag = true',
      '[relay]',
      'url = "wss://relay.example.com"',
      'retries = [1, 2]',
    ].join('\n');
    const { config, warnings } = parseConfig(text);
    expect(warnings.join('\n')).toMatch(/future_top.*\n.*server\.future_flag.*\n.*relay\.url.*\n.*relay\.retries/);
    const again = parseConfig(serializeConfig(setValue(config, 'server.web_port', '4658'))).config;
    expect(again.unknown).toEqual({
      future_top: 'x',
      'server.future_flag': true,
      'relay.url': 'wss://relay.example.com',
      'relay.retries': [1, 2],
    });
    expect(getValue(again, 'server.web_port')).toBe('4658');
  });
});

describe('the writer', () => {
  test('fixed order, and strings that survive a round trip', () => {
    let config = parsed('version = 1\n');
    for (const [key, raw] of [
      ['secrets.agent_key', KEY],
      ['agent_env.NO_PROXY', 'a"b\\c\nd\te\u007ff 中文'],
      ['service.health_seconds', '90'],
      ['host.name', 'Mac "mini"'],
      ['channel', 'nightly'],
      ['server.auto_resume', 'false'],
    ] as const)
      config = setValue(config, key, raw);
    const text = serializeConfig(config);
    expect(text.split('\n').filter((line) => line.startsWith('['))).toEqual([
      '[host]',
      '[server]',
      '[agent_env]',
      '[service]',
      '[secrets]',
    ]);
    expect(text.indexOf('channel')).toBeLessThan(text.indexOf('[host]'));
    expect(parsed(text)).toEqual(config);
  });

  test('writeConfig replaces atomically and leaves 0600, even over a looser file', () => {
    const path = join(work.path, 'atomic', 'config.toml');
    writeConfig(path, initialConfig({ agentKey: KEY }));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    chmodSync(path, 0o644);
    writeConfig(path, setValue(readConfig(path).config, 'server.port', '4650'));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(work.path, 'atomic'))).toEqual(['config.toml']);
    expect(getValue(readConfig(path).config, 'server.port')).toBe('4650');
  });

  test('writeConfig refuses an invalid configuration and leaves the file alone', () => {
    const path = join(work.path, 'invalid.toml');
    writeConfig(path, initialConfig({ agentKey: KEY }));
    const before = readFileSync(path, 'utf8');
    const broken: HostConfig = { ...parsed(before), values: { ...parsed(before).values, 'server.port': 0 } };
    expect(() => writeConfig(path, broken)).toThrow(/server\.port/);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  test('readConfig: a missing file points at setup; a readable-by-others file is a warning', () => {
    expect(() => readConfig(join(work.path, 'none.toml'))).toThrow(/vibench setup/);
    const path = join(work.path, 'loose.toml');
    writeFileSync(path, 'version = 1\n', { mode: 0o644 });
    chmodSync(path, 0o644);
    expect(readConfig(path).warnings.join('\n')).toMatch(/0644.*0600/);
  });
});

describe('set, unset, get', () => {
  const base = initialConfig({ agentKey: KEY });

  test('values are parsed by the key type and checked', () => {
    expect(getValue(setValue(base, 'server.secure_cookie', 'true'), 'server.secure_cookie')).toBe('true');
    expect(setValue(base, 'server.login_ttl_days', '30').values['server.login_ttl_days']).toBe(30);
    expect(() => setValue(base, 'server.port', '46a0')).toThrow(/server\.port/);
    expect(() => setValue(base, 'server.secure_cookie', 'yes')).toThrow(/true.*false/);
    expect(() => setValue(base, 'devices.bind', 'not-an-ip')).toThrow(/devices\.bind/);
  });

  test('the idle time limit takes 0 (off), not a negative number', () => {
    expect(setValue(base, 'server.idle_timeout_minutes', '0').values['server.idle_timeout_minutes']).toBe(0);
    expect(setValue(base, 'server.idle_timeout_minutes', '90').values['server.idle_timeout_minutes']).toBe(90);
    expect(() => setValue(base, 'server.idle_timeout_minutes', '-1')).toThrow(/server\.idle_timeout_minutes/);
    expect(getValue(base, 'server.idle_timeout_minutes')).toBeUndefined();
  });

  test('unknown keys and the format version cannot be set', () => {
    expect(() => setValue(base, 'server.prot', '4650')).toThrow(/不认识.*server\.prot/);
    expect(() => setValue(base, 'version', '2')).toThrow(/version/);
    expect(() => setValue(base, 'agent_env.PATH', '/bin')).toThrow(/agent_env\.PATH/);
  });

  test('agent_env takes the allowed names', () => {
    const config = setValue(base, 'agent_env.ANTHROPIC_BASE_URL', 'https://api.example.com');
    expect(settings(config).agentEnv).toEqual({ ANTHROPIC_BASE_URL: 'https://api.example.com' });
    expect(settings(unsetValue(config, 'agent_env.ANTHROPIC_BASE_URL')).agentEnv).toEqual({});
  });

  test('unset goes back to the default; get gives the effective value, unmasked', () => {
    const changed = setValue(base, 'server.port', '4650');
    expect(getValue(unsetValue(changed, 'server.port'), 'server.port')).toBe('4630');
    expect(unsetValue(changed, 'server.port').values['server.port']).toBeUndefined();
    expect(getValue(base, 'server.web_origin')).toBe('https://app.vibench.dev');
    expect(getValue(base, 'secrets.agent_key')).toBe(KEY);
    expect(getValue(base, 'server.push_proxy')).toBeUndefined();
    expect(() => getValue(base, 'server.nope')).toThrow(/不认识/);
  });
});

describe('listEntries', () => {
  test('masks secrets, secret-looking agent variables and URL passwords; marks defaults', () => {
    let config = initialConfig({ agentKey: KEY });
    config = setValue(config, 'agent_env.ANTHROPIC_AUTH_TOKEN', 'tok-123');
    config = setValue(config, 'agent_env.HTTPS_PROXY', 'http://me:pa55@127.0.0.1:7897');
    config = setValue(config, 'agent_env.CODEX_HOME', '/Users/me/.codex');
    config = setValue(config, 'server.push_proxy', 'http://me:pa55@127.0.0.1:7897');
    const entries = Object.fromEntries(listEntries(config).map((entry) => [entry.key, entry]));
    const text = JSON.stringify(entries);
    for (const secret of [KEY, 'tok-123', 'pa55']) expect(text).not.toContain(secret);
    expect(entries['secrets.agent_key']).toMatchObject({ origin: 'set' });
    expect(entries['agent_env.CODEX_HOME']?.value).toBe('/Users/me/.codex');
    expect(entries['agent_env.HTTPS_PROXY']?.value).toBe('http://me:***@127.0.0.1:7897');
    expect(entries['server.web_origin']).toEqual({
      key: 'server.web_origin',
      value: 'https://app.vibench.dev',
      origin: 'default',
    });
    expect(entries['server.login_ttl_days']).toMatchObject({ origin: 'default', value: '（Server 默认 180）' });
    expect(listEntries(config, { reveal: true }).find((entry) => entry.key === 'secrets.agent_key')?.value).toBe(KEY);
  });
});

describe('serverEnv', () => {
  const release = { version: '0.16.0-local.202611131200' };
  const build = { build: 'a'.repeat(40) };

  test('the server gets the configured local alias for the join origin check', () => {
    const config = setValue(initialConfig({ agentKey: KEY }), 'portless.name', 'my-mac');
    expect(serverEnv(config, release, build, '/h').VIBENCH_PORTLESS_NAME).toBe('my-mac');
  });

  test('the fixed routing, the paths under the home, and no shared Dispatcher secret', () => {
    expect(serverEnv(initialConfig({ agentKey: KEY }), release, build, '/h')).toEqual({
      VIBENCH_HOST: '127.0.0.1',
      VIBENCH_PORT: '4630',
      VIBENCH_WEB_PORT: '4638',
      VIBENCH_DIRECT_PORT: '4632',
      VIBENCH_WEB_DIST: '/h/current/web',
      VIBENCH_DB_PATH: '/h/data/vibench.sqlite',
      VIBENCH_PERF_DIR: '/h/logs/perf',
      VIBENCH_RELAY_STATE_DIR: '/h/relay',
      VIBENCH_RESOURCE_DIR: '/h/current/server',
      VIBENCH_DEVICE_BINARIES_DIR: '/h/device-binaries/0.16.0-local.202611131200',
      VIBENCH_CHANNEL: 'local',
      VIBENCH_UPDATE_CHECK: 'true',
      VIBENCH_UPDATE_MANIFEST_URL: 'https://app.vibench.dev/release.json',
      VIBENCH_VERSION: '0.16.0-local.202611131200',
      VIBENCH_BUILD_ID: 'a'.repeat(40),
      VIBENCH_COOKIE_SECURE: 'false',
      VIBENCH_WEB_ORIGIN: 'https://app.vibench.dev',
      VIBENCH_AGENT_KEY: KEY,
      VIBENCH_CLAUDE_API_LOOPBACK: 'true',
    });
  });

  test.each([
    ['server.artifact_retention_days', 'artifactRetentionDays', 60],
    ['server.step_detail_retention_days', 'stepDetailRetentionDays', 7],
  ] as const)('%s goes from config.toml through the launcher to Server', (key, field, fallback) => {
    const base = initialConfig({ agentKey: KEY });
    const days = (config: typeof base) =>
      loadConfig({
        ...serverEnv(parsed(serializeConfig(config)), release, build, '/h'),
        VIBENCH_WEB_DIST: undefined,
        VIBENCH_WEB_PORT: undefined,
      })[field];
    expect(days(base)).toBe(fallback);
    for (const value of [0, 17]) expect(days(setValue(base, key, String(value)))).toBe(value);
    expect(() => setValue(base, key, '-1')).toThrow();
  });

  test('every optional key, set', () => {
    let config = initialConfig({ agentKey: KEY });
    for (const [key, raw] of [
      ['host.name', 'Atlas'],
      ['server.port', '4650'],
      ['server.web_port', '4658'],
      ['server.direct_port', '4652'],
      ['server.secure_cookie', 'true'],
      ['server.web_origin', 'https://vibench.example.com'],
      ['server.push_proxy', 'http://127.0.0.1:7897'],
      ['server.push_subject', 'mailto:me@example.com'],
      ['server.login_ttl_days', '30'],
      ['server.login_max_failures', '3'],
      ['server.login_lock_minutes', '15'],
      ['server.command_timeout_ms', '60000'],
      ['server.auto_resume', 'false'],
      ['server.idle_timeout_minutes', '0'],
      ['server.web_bind', '192.168.0.7'],
      ['devices.public_url', 'http://100.64.0.1:4651'],
      ['devices.bind', '100.64.0.1'],
      ['devices.port', '4651'],
      ['devices.tls_cert', '/pki/test-cert.pem'],
      ['devices.tls_key', '/pki/test-key.pem'],
      ['devices.claude_api', 'true'],
      ['server.claude_api_local', 'false'],
      ['agent_env.HTTPS_PROXY', 'http://127.0.0.1:7897'],
    ] as const)
      config = setValue(config, key, raw);
    const env = serverEnv(config, release, build, '/h');
    expect(env).toMatchObject({
      VIBENCH_HOST_NAME: 'Atlas',
      VIBENCH_PORT: '4650',
      VIBENCH_WEB_PORT: '4658',
      VIBENCH_WEB_BIND: '192.168.0.7',
      VIBENCH_DIRECT_PORT: '4652',
      VIBENCH_COOKIE_SECURE: 'true',
      VIBENCH_WEB_ORIGIN: 'https://vibench.example.com',
      VIBENCH_PUSH_PROXY: 'http://127.0.0.1:7897',
      VIBENCH_PUSH_SUBJECT: 'mailto:me@example.com',
      VIBENCH_LOGIN_TTL_DAYS: '30',
      VIBENCH_LOGIN_MAX_FAILURES: '3',
      VIBENCH_LOGIN_LOCK_MINUTES: '15',
      VIBENCH_COMMAND_TIMEOUT_MS: '60000',
      VIBENCH_AUTO_RESUME: 'false',
      VIBENCH_IDLE_TIMEOUT_MINUTES: '0',
      VIBENCH_PUBLIC_URL: 'http://100.64.0.1:4651',
      VIBENCH_DEVICE_BIND: '100.64.0.1',
      VIBENCH_DEVICE_PORT: '4651',
      VIBENCH_DEVICE_TLS_CERT: '/pki/test-cert.pem',
      VIBENCH_DEVICE_TLS_KEY: '/pki/test-key.pem',
      VIBENCH_CLAUDE_API_PROTECTED_DEVICE_ENTRY: 'true',
      VIBENCH_CLAUDE_API_LOOPBACK: 'false',
    });
    // agent_env is the Dispatcher's (launcher.ts), never the Server's.
    expect(Object.keys(env).some((name) => name.endsWith('_PROXY') && name !== 'VIBENCH_PUSH_PROXY')).toBe(false);
    expect(env.VIBENCH_DISPATCHER_SECRET).toBeUndefined();
  });

  test('the device port goes out only with a bind address', () => {
    const env = serverEnv(setValue(initialConfig({ agentKey: KEY }), 'devices.port', '4651'), release, build, '/h');
    expect(env.VIBENCH_DEVICE_BIND).toBeUndefined();
    expect(env.VIBENCH_DEVICE_PORT).toBeUndefined();
  });

  test('without an agent key there is no Server to start', () => {
    expect(() => serverEnv(parsed('version = 1\n'), release, build, '/h')).toThrow(/secrets\.agent_key.*setup/);
  });
});

describe('import-live-env', () => {
  // Made up: the shape of live.env, none of its values.
  const LIVE_ENV = [
    '# live',
    'VIBENCH_DISPATCHER_SECRET="c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LXNlY3JldA=="',
    'VIBENCH_WEB_ORIGIN=https://app.vibench.dev',
    "VIBENCH_HOST_NAME='Atlas Mac'",
    'VIBENCH_PUSH_PROXY=http://127.0.0.1:7897',
    'VIBENCH_PUSH_SUBJECT=mailto:me@example.com',
    'VIBENCH_LOGIN_TTL_DAYS=90',
    'VIBENCH_LOGIN_MAX_FAILURES=6',
    'VIBENCH_LOGIN_LOCK_MINUTES=20',
    'VIBENCH_COMMAND_TIMEOUT_MS=45000',
    'VIBENCH_AUTO_RESUME=true',
    'VIBENCH_IDLE_TIMEOUT_MINUTES=90',
    'VIBENCH_CLAUDE_PATH=/Users/me/.local/bin/claude',
    'VIBENCH_CODEX_PATH=/Users/me/.local/bin/codex',
    'VIBENCH_HERDR=1',
    'VIBENCH_CLAUDE_PROXY=http://127.0.0.1:7897',
    'export ANTHROPIC_BASE_URL=https://api.example.com',
    'CODEX_HOME=/Users/me/.codex',
    'CLAUDE_CONFIG_DIR=/Users/me/.claude',
    'NO_PROXY=localhost,127.0.0.1',
    'HTTPS_PROXY=http://127.0.0.1:7897',
    'EMPTY_PROXY=',
    '',
  ].join('\n');

  test('each key to its place; the report has key names and places only', () => {
    const before = initialConfig({ agentKey: KEY });
    const result = importLiveEnv(LIVE_ENV, before);
    const s = settings(result.config);
    expect(s.secrets.agentKey).toBe('c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LXNlY3JldA==');
    expect(s.host.name).toBe('Atlas Mac');
    expect(s.server).toMatchObject({
      webOrigin: 'https://app.vibench.dev',
      pushProxy: 'http://127.0.0.1:7897',
      pushSubject: 'mailto:me@example.com',
      loginTtlDays: 90,
      loginMaxFailures: 6,
      loginLockMinutes: 20,
      commandTimeoutMs: 45000,
      autoResume: true,
      idleTimeoutMinutes: 90,
    });
    expect(s.agentEnv).toEqual({
      ANTHROPIC_BASE_URL: 'https://api.example.com',
      CODEX_HOME: '/Users/me/.codex',
      CLAUDE_CONFIG_DIR: '/Users/me/.claude',
      NO_PROXY: 'localhost,127.0.0.1',
      HTTPS_PROXY: 'http://127.0.0.1:7897',
    });
    expect(result.dispatcher).toEqual({
      claude_path: '/Users/me/.local/bin/claude',
      codex_path: '/Users/me/.local/bin/codex',
      herdr: true,
      claude_proxy: 'http://127.0.0.1:7897',
    });
    const routes = Object.fromEntries(result.routes.map((route) => [route.key, route.to]));
    expect(routes).toMatchObject({
      VIBENCH_DISPATCHER_SECRET: 'config.toml secrets.agent_key（替换了原有的值）',
      VIBENCH_CLAUDE_PATH: 'dispatcher.toml claude_path',
      VIBENCH_HERDR: 'dispatcher.toml herdr',
      VIBENCH_CLAUDE_PROXY: 'dispatcher.toml claude_proxy',
      HTTPS_PROXY: 'config.toml agent_env.HTTPS_PROXY',
      EMPTY_PROXY: '空值，跳过',
    });
    expect(result.routes).toHaveLength(23);
    expect(JSON.stringify(result.routes)).not.toMatch(/c2Vj|7897|Atlas|me@example/);
  });

  test('the two legacy defaults absent from live.env: its Portless name and the Secure cookie (P20)', () => {
    const fresh = importLiveEnv('VIBENCH_HERDR=1\n', initialConfig({ agentKey: KEY }));
    expect(settings(fresh.config).portless.name).toBe('vibench-live');
    expect(settings(fresh.config).server.secureCookie).toBe(true);
    // A new config.toml has secure_cookie = false written in it: that is a value replaced, as with the agent key.
    expect(fresh.routes.slice(-2)).toEqual([
      { key: 'portless.name = vibench-live', to: 'config.toml（live 的固定值）' },
      { key: 'server.secure_cookie = true', to: 'config.toml（live 的固定值）（替换了原有的值）' },
    ]);
    // Another name already there is replaced, and said so; the same value is not.
    const named = setValue(
      setValue(initialConfig({ agentKey: KEY }), 'portless.name', 'vibench'),
      'server.secure_cookie',
      'true',
    );
    expect(importLiveEnv('', named).routes).toEqual([
      { key: 'portless.name = vibench-live', to: 'config.toml（live 的固定值）（替换了原有的值）' },
      { key: 'server.secure_cookie = true', to: 'config.toml（live 的固定值）' },
    ]);
  });

  test('unknown keys and bad values stop the import, named by key only', () => {
    expect(() => importLiveEnv('VIBENCH_DB_PATH=/x\nFOO=bar\n', initialConfig({ agentKey: KEY }))).toThrow(
      /VIBENCH_DB_PATH.*FOO/s,
    );
    expect(() => importLiveEnv('VIBENCH_HERDR=maybe\n', initialConfig({ agentKey: KEY }))).toThrow(/VIBENCH_HERDR/);
    expect(() => importLiveEnv('VIBENCH_CLAUDE_PROXY=socks5://h:1\n', initialConfig({ agentKey: KEY }))).toThrow(
      /VIBENCH_CLAUDE_PROXY/,
    );
    let message = '';
    try {
      importLiveEnv('VIBENCH_LOGIN_TTL_DAYS=secret-ish\n', initialConfig({ agentKey: KEY }));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('VIBENCH_LOGIN_TTL_DAYS');
    expect(message).not.toContain('secret-ish');
  });

  test('parseEnvFile: comments, export, both quotes, escapes in double quotes', () => {
    expect(parseEnvFile('# c\n\nexport A=1\nB="x\\ny \\"q\\""\nC=\'raw\\n\'\nD=a=b\n')).toEqual({
      A: '1',
      B: 'x\ny "q"',
      C: 'raw\\n',
      D: 'a=b',
    });
    expect(() => parseEnvFile('not a line\n')).toThrow(/第 1 行/);
  });
});

describe('dispatcher.toml', () => {
  test('updateDispatcherToml keeps the other keys, writes 0600 atomically', () => {
    const path = join(work.path, 'dispatcher.toml');
    writeFileSync(path, 'server_url = "http://127.0.0.1:4630"\ntoken = "t"\nstate_dir = "/s"\n', { mode: 0o644 });
    updateDispatcherToml(path, { claude_proxy: 'none', herdr: false, state_dir: '/s2' });
    expect(readDispatcherToml(path)).toEqual({
      server_url: 'http://127.0.0.1:4630',
      token: 't',
      state_dir: '/s2',
      claude_proxy: 'none',
      herdr: false,
    });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(work.path).filter((name) => name.startsWith('dispatcher.toml'))).toEqual(['dispatcher.toml']);
  });

  test('a missing file reads as undefined and is created by an update', () => {
    const path = join(work.path, 'new', 'dispatcher.toml');
    expect(readDispatcherToml(path)).toBeUndefined();
    updateDispatcherToml(path, { claude_path: '/x' });
    expect(existsSync(path)).toBe(true);
    expect(readDispatcherToml(path)).toEqual({ claude_path: '/x' });
  });
});
