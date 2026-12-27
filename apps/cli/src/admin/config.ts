// config.toml, the host's configuration (plan D11, spec T6 and 数据变动 4): read with Bun.TOML, checked
// key by key, written in a fixed order, atomically, 0600. The Server never reads it: serverEnv() turns
// it into the environment variables the Server already understands. Also `config import-live-env`,
// which moves live.env's allowed keys here and into dispatcher.toml.
import { CLI } from '../display-command.ts';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { webBindProblem } from '@vibench/connection/web-bind';
import { vibenchPaths } from '@vibench/home';
import { isIP } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';

const CHANNELS = ['local', 'nightly', 'stable'] as const;
type Channel = (typeof CHANNELS)[number];
type Scalar = string | number | boolean;

/** What config.toml holds, as written: no defaults filled in. */
export interface HostConfig {
  /** Known keys by dotted name: `channel`, `server.port`, `agent_env.NO_PROXY`. `version` is always 1. */
  values: Record<string, Scalar>;
  /** Keys this version does not know, kept as written so that an older or a newer `vibench` loses nothing. */
  unknown: Record<string, unknown>;
}

/** The configuration in effect: config.toml with the defaults. Undefined means the Server's own default. */
export interface Settings {
  channel: Channel;
  update: { check: boolean; manifestUrl: string };
  host: { name?: string };
  server: {
    webOrigin: string;
    port: number;
    webPort: number;
    webBind?: string;
    directPort: number;
    secureCookie: boolean;
    pushProxy?: string;
    pushSubject?: string;
    loginTtlDays?: number;
    loginMaxFailures?: number;
    loginLockMinutes?: number;
    commandTimeoutMs?: number;
    autoResume?: boolean;
    idleTimeoutMinutes?: number;
    artifactRetentionDays?: number;
    stepDetailRetentionDays?: number;
    claudeApiLocal: boolean;
  };
  devices: { publicUrl?: string; bind?: string; port: number; tlsCert?: string; tlsKey?: string; claudeApi: boolean };
  /** No name, no `portless alias` (setup asks before it sets one). */
  portless: { name?: string };
  /** Only for the Dispatcher's process, and so the Agents'. */
  agentEnv: Record<string, string>;
  service: { keepVersions: number; keepSnapshots: number; proxyWaitSeconds: number; healthSeconds: number };
  secrets: { agentKey?: string };
}

export interface ConfigEntry {
  key: string;
  value: string;
  /** `set` in the file, `default` not in it, `unknown` a key this version does not know. */
  origin: 'set' | 'default' | 'unknown';
}

/** What setup suggests for `portless.name`: every host's default entrance, https://vibench.localhost (P20). */
export const DEFAULT_PORTLESS_NAME = 'vibench';

const HOSTED_SITE: Record<Channel, string> = {
  stable: 'https://app.vibench.dev',
  local: 'https://app.vibench.dev',
  nightly: 'https://nightly.vibench.dev',
};

interface KeySpec {
  key: string;
  type: 'string' | 'integer' | 'boolean';
  /** The error, without the value (it may be a secret or carry credentials). */
  check?: (value: never) => string | undefined;
  /** A product default: setup writes it into the file (initialConfig, fillDefaults). */
  initial?: Scalar;
  /** What `config list` shows when the key is not set. */
  shown?: (config: HostConfig) => string;
  secret?: boolean;
}

const integerIn =
  (min: number, max: number) =>
  (value: number): string | undefined =>
    value >= min && value <= max ? undefined : `必须是 ${min}–${max} 之间的整数`;
const port = integerIn(1, 65535);
const positive = integerIn(1, 2 ** 31 - 1);
const durationOrOff = integerIn(0, 2 ** 31 - 1);
const serverDefault = (value: string) => () => `（Server 默认 ${value}）`;

function httpUrl(value: string, what: string, extra?: (url: URL) => boolean): string | undefined {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname || (extra && !extra(url)))
    return `必须是 ${what}`;
  return undefined;
}

const KEYS: KeySpec[] = [
  {
    key: 'channel',
    type: 'string',
    initial: 'stable',
    check: (value: string) =>
      (CHANNELS as readonly string[]).includes(value) ? undefined : `必须是 ${CHANNELS.join('、')} 之一`,
  },
  {
    key: 'host.name',
    type: 'string',
    shown: () => '（系统主机名）',
    check: (value: string) =>
      value.trim() && [...value].length <= 60 ? undefined : '必须有 1–60 个字符，不能全是空白',
  },
  {
    key: 'server.web_origin',
    type: 'string',
    shown: (config) => HOSTED_SITE[channelOf(config)],
    check: (value: string) =>
      httpUrl(
        value,
        'HTTPS 地址（本机测试可以是 http://localhost），不带用户名、密码、路径、查询和片段',
        (url) =>
          (url.protocol === 'https:' || url.hostname === 'localhost') &&
          !url.username &&
          !url.password &&
          url.pathname === '/' &&
          !url.search &&
          !url.hash,
      ),
  },
  { key: 'server.port', type: 'integer', initial: 4630, check: port },
  { key: 'server.web_port', type: 'integer', initial: 4638, check: port },
  { key: 'server.web_bind', type: 'string', shown: () => '（不开局域网入口）', check: webBindProblem },
  { key: 'server.direct_port', type: 'integer', initial: 4632, check: port },
  { key: 'update.check', type: 'boolean', initial: true },
  {
    key: 'update.manifest_url',
    type: 'string',
    initial: 'https://app.vibench.dev/release.json',
    check: (value: string) =>
      httpUrl(value, '更新清单地址', (url) => !url.username && !url.password && !url.search && !url.hash),
  },
  { key: 'server.claude_api_local', type: 'boolean', initial: true },
  { key: 'server.secure_cookie', type: 'boolean', initial: false },
  { key: 'server.push_proxy', type: 'string', check: (value: string) => httpUrl(value, 'HTTP(S) 代理地址') },
  {
    key: 'server.push_subject',
    type: 'string',
    check: (value: string) => {
      const url = URL.canParse(value) ? new URL(value) : undefined;
      return url && ['mailto:', 'https:'].includes(url.protocol) ? undefined : '必须是 mailto: 或 https: 地址';
    },
  },
  { key: 'server.login_ttl_days', type: 'integer', check: positive, shown: serverDefault('180') },
  { key: 'server.login_max_failures', type: 'integer', check: positive, shown: serverDefault('5') },
  { key: 'server.login_lock_minutes', type: 'integer', check: positive, shown: serverDefault('10') },
  { key: 'server.command_timeout_ms', type: 'integer', check: positive, shown: serverDefault('30000') },
  { key: 'server.auto_resume', type: 'boolean', shown: serverDefault('true') },
  // Minutes a session may wait for the user before its process is released; 0 turns it off.
  { key: 'server.idle_timeout_minutes', type: 'integer', check: durationOrOff, shown: serverDefault('60') },
  { key: 'server.artifact_retention_days', type: 'integer', check: durationOrOff, shown: serverDefault('60') },
  { key: 'server.step_detail_retention_days', type: 'integer', check: durationOrOff, shown: serverDefault('7') },
  {
    key: 'devices.public_url',
    type: 'string',
    check: (value: string) =>
      httpUrl(
        value,
        'HTTP(S) 地址，不带用户名、密码、查询和片段',
        (url) => !url.username && !url.password && !url.search && !url.hash,
      ),
  },
  {
    key: 'devices.bind',
    type: 'string',
    shown: () => '（不开子设备入口）',
    check: (value: string) => (isIP(value) ? undefined : '必须是一个 IP 地址'),
  },
  { key: 'devices.port', type: 'integer', initial: 4631, check: port },
  {
    key: 'devices.tls_cert',
    type: 'string',
    check: (value: string) => (isAbsolute(value) ? undefined : '必须是 PEM 文件的绝对路径'),
  },
  {
    key: 'devices.tls_key',
    type: 'string',
    check: (value: string) => (isAbsolute(value) ? undefined : '必须是 PEM 文件的绝对路径'),
  },
  { key: 'devices.claude_api', type: 'boolean', initial: false },
  {
    key: 'portless.name',
    type: 'string',
    shown: () => '（不登记 Portless）',
    check: (value: string) =>
      /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(value) ? undefined : '只能有小写字母、数字和连字符',
  },
  { key: 'service.keep_versions', type: 'integer', initial: 3, check: integerIn(2, 100) },
  { key: 'service.keep_snapshots', type: 'integer', initial: 5, check: integerIn(1, 100) },
  { key: 'service.proxy_wait_seconds', type: 'integer', initial: 120, check: integerIn(0, 3600) },
  { key: 'service.health_seconds', type: 'integer', initial: 60, check: integerIn(1, 3600) },
  {
    key: 'secrets.agent_key',
    type: 'string',
    secret: true,
    check: (value: string) =>
      /^[A-Za-z0-9+/=_-]{32,}$/.test(value) ? undefined : '必须是至少 32 个字符的 base64 或 base64url',
  },
];

const SPECS = new Map(KEYS.map((spec) => [spec.key, spec]));
const SECTIONS = ['host', 'server', 'update', 'devices', 'portless', 'agent_env', 'service', 'secrets'];
const AGENT_ENV = /^(ANTHROPIC_[A-Z0-9_]+|CODEX_HOME|CLAUDE_CONFIG_DIR|NO_PROXY|[A-Z][A-Z0-9_]*_PROXY)$/;
/** Names whose value is a secret in `config list`. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL/;

function agentEnvSpec(key: string): KeySpec | undefined {
  if (!key.startsWith('agent_env.')) return undefined;
  const name = key.slice('agent_env.'.length);
  return {
    key,
    type: 'string',
    check: () =>
      AGENT_ENV.test(name) && !name.startsWith('VIBENCH_')
        ? undefined
        : '不能传给 Agent：只允许 ANTHROPIC_*、CODEX_HOME、CLAUDE_CONFIG_DIR、NO_PROXY 和大写的 *_PROXY',
    secret: SECRET_NAME.test(name),
  };
}

function specOf(key: string): KeySpec | undefined {
  return SPECS.get(key) ?? agentEnvSpec(key);
}

/** The error for one value, or undefined. */
function problem(spec: KeySpec, value: unknown): string | undefined {
  const typed =
    spec.type === 'string'
      ? typeof value === 'string'
      : spec.type === 'boolean'
        ? typeof value === 'boolean'
        : typeof value === 'number' && Number.isInteger(value);
  if (!typed)
    return `${spec.key} ${spec.type === 'string' ? '必须是字符串' : spec.type === 'boolean' ? '必须是 true 或 false' : '必须是整数'}`;
  const error = spec.check?.(value as never);
  return error ? `${spec.key} ${error}` : undefined;
}

function channelOf(config: HostConfig): Channel {
  return (config.values.channel as Channel | undefined) ?? 'stable';
}

export function generateAgentKey(): string {
  return randomBytes(32).toString('base64url');
}

/** The product defaults and a new agent key (setup, first run). */
export function initialConfig(options: { agentKey?: string } = {}): HostConfig {
  return fillDefaults({ values: { version: 1 }, unknown: {} }, options).config;
}

/** Adds the product defaults that are missing, and an agent key when there is none; `added` lists them. */
export function fillDefaults(
  config: HostConfig,
  options: { agentKey?: string } = {},
): { config: HostConfig; added: string[] } {
  const values: Record<string, Scalar> = { ...config.values, version: 1 };
  const added: string[] = [];
  for (const spec of KEYS)
    if (spec.initial !== undefined && values[spec.key] === undefined) {
      values[spec.key] = spec.initial;
      added.push(spec.key);
    }
  if (values['secrets.agent_key'] === undefined) values['secrets.agent_key'] = options.agentKey ?? generateAgentKey();
  return { config: { values, unknown: { ...config.unknown } }, added };
}

/** Parses and checks config.toml; every bad value in one error. Unknown keys are kept and warned about. */
export function parseConfig(text: string, source = 'config.toml'): { config: HostConfig; warnings: string[] } {
  let data: Record<string, unknown>;
  try {
    data = Bun.TOML.parse(text) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${source} 不是有效的 TOML：${(error as Error).message}`);
  }
  if (data.version !== 1) throw new Error(`${source} 的 version 必须是 1（这个版本的 vibench 只认这个格式）`);
  const values: Record<string, Scalar> = { version: 1 };
  const unknown: Record<string, unknown> = {};
  const errors: string[] = [];
  const take = (key: string, value: unknown) => {
    const spec = specOf(key);
    if (!spec) return void (unknown[key] = value);
    const error = problem(spec, value);
    if (error) errors.push(error);
    else values[key] = value as Scalar;
  };
  for (const [name, value] of Object.entries(data)) {
    if (name === 'version') continue;
    if (SECTIONS.includes(name) && isTable(value))
      for (const [inner, innerValue] of Object.entries(value)) take(`${name}.${inner}`, innerValue);
    else if (!SECTIONS.includes(name) && isTable(value))
      for (const [inner, innerValue] of Object.entries(value)) unknown[`${name}.${inner}`] = innerValue;
    else take(name, value);
  }
  if (errors.length) throw new Error(`${source} 有错：\n  ${errors.join('\n  ')}`);
  const warnings = Object.keys(unknown).map((key) => `${source}：这个版本不认识 ${key}，原样保留，不起作用`);
  return { config: { values, unknown }, warnings };
}

/** Reads config.toml. Warns when others can read it (it holds the agent key). */
export function readConfig(path: string): { config: HostConfig; warnings: string[] } {
  if (!existsSync(path)) throw new Error(`没有 ${path}：先运行 ${CLI} setup`);
  const result = parseConfig(readFileSync(path, 'utf8'), path);
  const mode = statSync(path).mode & 0o777;
  if (mode & 0o077)
    result.warnings.push(`${path} 的权限是 0${mode.toString(8)}，应该是 0600（里面有密钥）；下次写入时会改回`);
  return result;
}

/** Checks, then replaces the file atomically (temporary file, fsync, rename), 0600. */
export function writeConfig(path: string, config: HostConfig): void {
  const text = serializeConfig(config);
  parseConfig(text, path);
  atomicWrite(path, text);
}

/** Fixed order: top-level keys, then the known sections, then unknown ones; within a section the documented order. */
export function serializeConfig(config: HostConfig): string {
  const groups = new Map<string, [string, unknown][]>();
  const add = (section: string, name: string, value: unknown) => {
    if (!groups.has(section)) groups.set(section, []);
    groups.get(section)!.push([name, value]);
  };
  add('', 'version', 1);
  for (const spec of KEYS) {
    const value = config.values[spec.key];
    if (value === undefined) continue;
    const [section, name] = split(spec.key);
    add(section, name, value);
  }
  for (const key of Object.keys(config.values)
    .filter((key) => key.startsWith('agent_env.'))
    .sort())
    add('agent_env', key.slice('agent_env.'.length), config.values[key]);
  for (const key of Object.keys(config.unknown).sort()) {
    const [section, name] = split(key);
    add(section, name, config.unknown[key]);
  }
  const order = [
    '',
    ...SECTIONS,
    ...[...groups.keys()].filter((section) => section && !SECTIONS.includes(section)).sort(),
  ];
  const blocks: string[] = [];
  for (const section of order) {
    const entries = groups.get(section);
    if (!entries) continue;
    const lines = entries.map(([name, value]) => `${tomlKey(name)} = ${tomlValue(value)}`);
    blocks.push((section ? [`[${tomlKey(section)}]`, ...lines] : lines).join('\n'));
  }
  return blocks.join('\n\n') + '\n';
}

export function settings(config: HostConfig): Settings {
  const v = config.values;
  const get = <T extends Scalar>(key: string) => v[key] as T | undefined;
  const agentEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(v))
    if (key.startsWith('agent_env.')) agentEnv[key.slice('agent_env.'.length)] = value as string;
  const initial = (key: string) => (get<number | boolean | string>(key) ?? SPECS.get(key)!.initial) as never;
  return {
    channel: channelOf(config),
    update: { check: initial('update.check'), manifestUrl: initial('update.manifest_url') },
    host: { name: get('host.name') },
    server: {
      webOrigin: get<string>('server.web_origin') ?? HOSTED_SITE[channelOf(config)],
      port: initial('server.port'),
      webPort: initial('server.web_port'),
      webBind: get('server.web_bind'),
      directPort: initial('server.direct_port'),
      secureCookie: initial('server.secure_cookie'),
      pushProxy: get('server.push_proxy'),
      pushSubject: get('server.push_subject'),
      loginTtlDays: get('server.login_ttl_days'),
      loginMaxFailures: get('server.login_max_failures'),
      loginLockMinutes: get('server.login_lock_minutes'),
      commandTimeoutMs: get('server.command_timeout_ms'),
      autoResume: get('server.auto_resume'),
      idleTimeoutMinutes: get('server.idle_timeout_minutes'),
      artifactRetentionDays: get('server.artifact_retention_days'),
      stepDetailRetentionDays: get('server.step_detail_retention_days'),
      claudeApiLocal: initial('server.claude_api_local'),
    },
    devices: {
      publicUrl: get('devices.public_url'),
      bind: get('devices.bind'),
      port: initial('devices.port'),
      tlsCert: get('devices.tls_cert'),
      tlsKey: get('devices.tls_key'),
      claudeApi: initial('devices.claude_api'),
    },
    portless: { name: get('portless.name') },
    agentEnv,
    service: {
      keepVersions: initial('service.keep_versions'),
      keepSnapshots: initial('service.keep_snapshots'),
      proxyWaitSeconds: initial('service.proxy_wait_seconds'),
      healthSeconds: initial('service.health_seconds'),
    },
    secrets: { agentKey: get('secrets.agent_key') },
  };
}

/** `config set`: the text is read by the key's type and checked. Unknown keys and `version` are refused. */
export function setValue(config: HostConfig, key: string, raw: string): HostConfig {
  const spec = settable(key);
  let value: Scalar = raw;
  if (spec.type === 'integer') {
    if (!/^-?\d+$/.test(raw.trim())) throw new Error(`${key} 必须是整数`);
    value = Number(raw.trim());
  } else if (spec.type === 'boolean') {
    if (!['true', 'false'].includes(raw.trim())) throw new Error(`${key} 必须是 true 或 false`);
    value = raw.trim() === 'true';
  }
  const error = problem(spec, value);
  if (error) throw new Error(error);
  return { values: { ...config.values, [key]: value }, unknown: { ...config.unknown } };
}

/** `config unset`: back to the default. */
export function unsetValue(config: HostConfig, key: string): HostConfig {
  settable(key);
  const values = { ...config.values };
  delete values[key];
  return { values, unknown: { ...config.unknown } };
}

/** `config get`: the value in effect as text, unmasked; undefined when neither set nor defaulted here. */
export function getValue(config: HostConfig, key: string): string | undefined {
  const spec = specOf(key);
  if (!spec || key === 'version') throw new Error(`不认识的配置项：${key}`);
  const value = config.values[key] ?? spec.initial;
  if (value !== undefined) return String(value);
  return key === 'server.web_origin' ? HOSTED_SITE[channelOf(config)] : undefined;
}

/** `config list`: every known key, the agent variables and unknown keys; secrets masked unless `reveal`. */
export function listEntries(config: HostConfig, options: { reveal?: boolean } = {}): ConfigEntry[] {
  const shown = (spec: KeySpec, value: Scalar) =>
    options.reveal ? String(value) : spec.secret ? '********' : maskUrl(String(value));
  const entries: ConfigEntry[] = [];
  for (const spec of KEYS) {
    const value = config.values[spec.key];
    if (value !== undefined) entries.push({ key: spec.key, value: shown(spec, value), origin: 'set' });
    else
      entries.push({
        key: spec.key,
        value: spec.initial !== undefined ? String(spec.initial) : (spec.shown?.(config) ?? '（未设置）'),
        origin: 'default',
      });
  }
  for (const key of Object.keys(config.values)
    .filter((key) => key.startsWith('agent_env.'))
    .sort())
    entries.push({ key, value: shown(agentEnvSpec(key)!, config.values[key]!), origin: 'set' });
  for (const key of Object.keys(config.unknown).sort())
    entries.push({
      key,
      value: options.reveal ? tomlValue(config.unknown[key]) : '（不认识，原样保留）',
      origin: 'unknown',
    });
  return entries;
}

/**
 * The Server's environment (spec 数据变动 4): config.toml's keys plus the fixed paths under the home. Only
 * what is set goes out, so the Server's own defaults stay its own. No VIBENCH_DISPATCHER_SECRET: the
 * installed host's Dispatcher pairs (T9, T10).
 */
export function serverEnv(
  config: HostConfig,
  release: { version: string; channel?: string },
  build: { build: string },
  home: string,
): Record<string, string> {
  const s = settings(config);
  if (!s.secrets.agentKey) throw new Error(`config.toml 没有 secrets.agent_key：先运行 ${CLI} setup`);
  const env: Record<string, string> = {
    VIBENCH_HOST: '127.0.0.1',
    VIBENCH_PORT: String(s.server.port),
    VIBENCH_WEB_PORT: String(s.server.webPort),
    VIBENCH_DIRECT_PORT: String(s.server.directPort),
    VIBENCH_WEB_DIST: join(home, 'current', 'web'),
    VIBENCH_DB_PATH: join(home, 'data', 'vibench.sqlite'),
    VIBENCH_PERF_DIR: vibenchPaths(home).perf,
    VIBENCH_RELAY_STATE_DIR: join(home, 'relay'),
    VIBENCH_RESOURCE_DIR: join(home, 'current', 'server'),
    // By the version, not through `current`: only some versions have the programs of other platforms here.
    VIBENCH_DEVICE_BINARIES_DIR: join(vibenchPaths(home).deviceBinaries, release.version),
    VIBENCH_VERSION: release.version,
    VIBENCH_CHANNEL: s.channel === 'stable' ? (release.channel ?? 'local') : s.channel,
    VIBENCH_UPDATE_CHECK: String(s.update.check),
    VIBENCH_UPDATE_MANIFEST_URL: s.update.manifestUrl,
    VIBENCH_BUILD_ID: build.build,
    VIBENCH_COOKIE_SECURE: String(s.server.secureCookie),
    VIBENCH_WEB_ORIGIN: s.server.webOrigin,
    VIBENCH_AGENT_KEY: s.secrets.agentKey,
    VIBENCH_CLAUDE_API_LOOPBACK: String(s.server.claudeApiLocal),
  };
  const optional: [string, Scalar | undefined][] = [
    ['VIBENCH_HOST_NAME', s.host.name],
    ['VIBENCH_WEB_BIND', s.server.webBind],
    ['VIBENCH_PORTLESS_NAME', s.portless.name],
    ['VIBENCH_PUSH_PROXY', s.server.pushProxy],
    ['VIBENCH_PUSH_SUBJECT', s.server.pushSubject],
    ['VIBENCH_LOGIN_TTL_DAYS', s.server.loginTtlDays],
    ['VIBENCH_LOGIN_MAX_FAILURES', s.server.loginMaxFailures],
    ['VIBENCH_LOGIN_LOCK_MINUTES', s.server.loginLockMinutes],
    ['VIBENCH_COMMAND_TIMEOUT_MS', s.server.commandTimeoutMs],
    ['VIBENCH_AUTO_RESUME', s.server.autoResume],
    ['VIBENCH_IDLE_TIMEOUT_MINUTES', s.server.idleTimeoutMinutes],
    ['VIBENCH_ARTIFACT_RETENTION_DAYS', s.server.artifactRetentionDays],
    ['VIBENCH_STEP_DETAIL_RETENTION_DAYS', s.server.stepDetailRetentionDays],
    ['VIBENCH_PUBLIC_URL', s.devices.publicUrl],
    ['VIBENCH_DEVICE_BIND', s.devices.bind],
    ['VIBENCH_DEVICE_PORT', s.devices.bind ? s.devices.port : undefined],
    ['VIBENCH_DEVICE_TLS_CERT', s.devices.bind ? s.devices.tlsCert : undefined],
    ['VIBENCH_DEVICE_TLS_KEY', s.devices.bind ? s.devices.tlsKey : undefined],
    ['VIBENCH_CLAUDE_API_PROTECTED_DEVICE_ENTRY', s.devices.bind ? s.devices.claudeApi : undefined],
  ];
  for (const [name, value] of optional) if (value !== undefined) env[name] = String(value);
  return env;
}

type DispatcherValues = Record<string, string | boolean>;

export interface LiveImport {
  config: HostConfig;
  /** Keys for dispatcher.toml (updateDispatcherToml). */
  dispatcher: DispatcherValues;
  /** One per live.env key, in file order: where it went. Never a value. */
  routes: { key: string; to: string }[];
}

const LIVE_TO_CONFIG: Record<string, string> = {
  VIBENCH_DISPATCHER_SECRET: 'secrets.agent_key',
  VIBENCH_WEB_ORIGIN: 'server.web_origin',
  VIBENCH_HOST_NAME: 'host.name',
  VIBENCH_PUSH_PROXY: 'server.push_proxy',
  VIBENCH_PUSH_SUBJECT: 'server.push_subject',
  VIBENCH_LOGIN_TTL_DAYS: 'server.login_ttl_days',
  VIBENCH_LOGIN_MAX_FAILURES: 'server.login_max_failures',
  VIBENCH_LOGIN_LOCK_MINUTES: 'server.login_lock_minutes',
  VIBENCH_COMMAND_TIMEOUT_MS: 'server.command_timeout_ms',
  VIBENCH_AUTO_RESUME: 'server.auto_resume',
  VIBENCH_IDLE_TIMEOUT_MINUTES: 'server.idle_timeout_minutes',
  VIBENCH_ARTIFACT_RETENTION_DAYS: 'server.artifact_retention_days',
  VIBENCH_STEP_DETAIL_RETENTION_DAYS: 'server.step_detail_retention_days',
};
/**
 * The legacy import supplies two fixed values absent from live.env: its Portless name (the address the
 * author has always used; dev gave up `vibench`) and the Secure cookie that comes with it.
 */
const LIVE_FIXED: [key: string, value: string][] = [
  ['portless.name', 'vibench-live'],
  ['server.secure_cookie', 'true'],
];
const LIVE_TO_DISPATCHER: Record<string, string> = {
  VIBENCH_CLAUDE_PATH: 'claude_path',
  VIBENCH_AGY_PATH: 'agy_path',
  VIBENCH_AGY_PROXY: 'agy_proxy',
  VIBENCH_CODEX_PATH: 'codex_path',
  VIBENCH_HERDR: 'herdr',
  VIBENCH_CLAUDE_PROXY: 'claude_proxy',
};

/**
 * `config import-live-env <file>` (P3b's switch): live.env's allowed keys to
 * config.toml and dispatcher.toml, then live's two fixed values (LIVE_FIXED). The shared secret becomes the
 * agent key, so running sessions keep their credentials. Any key outside the list, or a bad value, stops the
 * whole import; messages name keys only (the fixed values are no secret and are shown).
 */
export function importLiveEnv(text: string, config: HostConfig): LiveImport {
  const env = parseEnvFile(text);
  const errors: string[] = [];
  const dispatcher: DispatcherValues = {};
  const routes: LiveImport['routes'] = [];
  let next = config;
  for (const [name, value] of Object.entries(env)) {
    if (value === '') {
      routes.push({ key: name, to: '空值，跳过' });
      continue;
    }
    const target =
      LIVE_TO_CONFIG[name] ?? (AGENT_ENV.test(name) && !name.startsWith('VIBENCH_') ? `agent_env.${name}` : undefined);
    if (target) {
      try {
        const replaced =
          target === 'secrets.agent_key' && next.values[target] !== undefined && next.values[target] !== value;
        next = setValue(next, target, value);
        routes.push({ key: name, to: `config.toml ${target}${replaced ? '（替换了原有的值）' : ''}` });
      } catch (error) {
        errors.push(`${name}（去 config.toml ${target}）：${(error as Error).message}`);
      }
      continue;
    }
    const key = LIVE_TO_DISPATCHER[name];
    if (!key) {
      errors.push(`${name}：不认识，live.env 只允许导入白名单里的键`);
      continue;
    }
    const error = dispatcherProblem(key, value);
    if (error) errors.push(`${name}（去 dispatcher.toml ${key}）：${error}`);
    else {
      dispatcher[key] = key === 'herdr' ? ['1', 'true'].includes(value) : value;
      routes.push({ key: name, to: `dispatcher.toml ${key}` });
    }
  }
  if (errors.length) throw new Error(`live.env 不能导入，什么都没有写：\n  ${errors.join('\n  ')}`);
  for (const [key, value] of LIVE_FIXED) {
    const before = next.values[key];
    next = setValue(next, key, value);
    const replaced = before !== undefined && before !== next.values[key];
    routes.push({
      key: `${key} = ${value}`,
      to: `config.toml（live 的固定值）${replaced ? '（替换了原有的值）' : ''}`,
    });
  }
  return { config: next, dispatcher, routes };
}

export function dispatcherProblem(key: string, value: string): string | undefined {
  if (key === 'herdr') return ['1', '0', 'true', 'false'].includes(value) ? undefined : '必须是 1、0、true 或 false';
  if (['claude_proxy', 'agy_proxy', 'pi_proxy'].includes(key))
    return value === 'none' ? undefined : httpUrl(value, 'none 或 HTTP(S) 代理地址（不支持 SOCKS）');
  return value.startsWith('/') || value.startsWith('~/') ? undefined : '必须是绝对路径或以 ~/ 开头';
}

/** A dotenv file as envops writes it: `KEY=value`, optional `export`, quotes, `#` comments. */
export function parseEnvFile(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  const lines = text.split('\n');
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) throw new Error(`env 文件第 ${index + 1} 行不是 KEY=value`);
    env[match[1]!] = unquote(match[2]!);
  }
  return env;
}

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"'))
    return value.slice(1, -1).replace(/\\(.)/g, (_, char: string) => ({ n: '\n', t: '\t', r: '\r' })[char] ?? char);
  return value;
}

/** dispatcher.toml as a flat table, or undefined when there is none. */
export function readDispatcherToml(
  path: string,
  onInvalid?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return Bun.TOML.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    if (onInvalid) return onInvalid;
    throw new Error(`${path} 不是有效的 TOML：${(error as Error).message}`);
  }
}

/** Sets keys of dispatcher.toml and keeps the rest (pair writes the identity). Comments are not kept. */
export function updateDispatcherToml(path: string, values: Record<string, string | boolean | undefined>): void {
  const merged = { ...(readDispatcherToml(path) ?? {}), ...values };
  atomicWrite(
    path,
    Object.entries(merged)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${tomlKey(key)} = ${tomlValue(value)}`)
      .join('\n') + '\n',
  );
}

/** Temporary file next to the target, 0600, fsync, rename; the target is 0600 afterwards. */
function atomicWrite(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function settable(key: string): KeySpec {
  const spec = specOf(key);
  if (key === 'version') throw new Error('version 是文件格式的版本，不能改');
  if (!spec) throw new Error(`不认识的配置项：${key}`);
  return spec;
}

function split(key: string): [string, string] {
  const dot = key.indexOf('.');
  return dot < 0 ? ['', key] : [key.slice(0, dot), key.slice(dot + 1)];
}

function isTable(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function tomlKey(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : tomlString(name);
}

/** JSON's string escapes are TOML's, except DEL, which TOML wants escaped too. */
function tomlString(value: string): string {
  return JSON.stringify(value).replaceAll('\u007f', '\\u007F');
}

function tomlValue(value: unknown): string {
  if (typeof value === 'string') return tomlString(value);
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number')
    return Number.isNaN(value) ? 'nan' : Number.isFinite(value) ? String(value) : value > 0 ? 'inf' : '-inf';
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(', ')}]`;
  if (isTable(value))
    return `{ ${Object.entries(value)
      .map(([key, inner]) => `${tomlKey(key)} = ${tomlValue(inner)}`)
      .join(', ')} }`;
  // Dates come back from Bun.TOML as Temporal-like objects whose toString() is the TOML form.
  return String(value);
}

function maskUrl(value: string): string {
  if (!URL.canParse(value)) return value;
  const url = new URL(value);
  if (!url.password) return value;
  url.password = '***';
  return url.toString().replace(/\/$/, value.endsWith('/') ? '/' : '');
}
