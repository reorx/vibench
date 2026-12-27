// Configuration comes from a TOML file and from environment variables; the environment wins.
// See dispatcher.example.toml for the file format.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { dispatcherIdOf, dispatcherStateDir, resolveVibenchHome, vibenchPaths } from '@vibench/home';
import { DISPATCHER_WS_PATH } from '@vibench/protocol';
import { validateClaudeProxy } from './agents/claude/proxy.ts';

export interface Config {
  /** HOME: `~` in configured paths, the hello's `home`, ~/.ssh for access grants. */
  home: string;
  /** The Vibench home (VIBENCH_HOME, see home.ts): every default path is under it, and the hello reports it. */
  vibenchHome: string;
  /** The config file that was read, if any; main.ts warns when it is the old location. */
  configPath?: string;
  /** Unset in tests that do not want an SSH key; loadConfig always sets it. */
  sshDir?: string;
  autoUpdate?: boolean;
  herdr?: boolean;
  herdrPath?: string;
  herdrSession?: string;
  /** WebSocket URL of the server's dispatcher endpoint. */
  serverUrl: string;
  /** Owner socket selected by the installed launcher for its local Server. */
  ownerSocket?: string;
  token: string;
  dispatcherId: string;
  dispatcherName: string;
  /** Explicit path of the claude executable. When unset, claude is looked up in PATH. */
  claudePath?: string;
  /** `none` or an HTTP(S) proxy URL; `none` (direct) when neither file nor environment names one, set in loadConfig only. */
  claudeProxy: string;
  /** Explicit path of the codex executable. When unset, resolveCodexPath looks for one. */
  codexPath?: string;
  /** Explicit path of the agy executable. When unset, agy is looked up in PATH. */
  agyPath?: string;
  /** An HTTP(S) proxy URL for agy processes. Unset (or `none` in the config): agy connects directly. */
  agyProxy?: string;
  /** Explicit path of the pi executable. When unset, pi is looked up in PATH. */
  piPath?: string;
  /** An HTTP(S) proxy URL for Pi processes. Unset (or `none` in the config): Pi connects directly. */
  piProxy?: string;
  worktreeRoot: string;
  /** Where copies of the server's files are delivered (protocol v12): <root>/<scope>/<itemId>/<name>. */
  attachmentRoot: string;
  /** What this dispatcher keeps across restarts: the device store (sessions.sqlite), the process records (agent-processes/) and the like. */
  stateDir: string;
}

const KEYS = {
  server_url: 'VIBENCH_SERVER_URL',
  token: 'VIBENCH_DISPATCHER_TOKEN',
  dispatcher_id: 'VIBENCH_DISPATCHER_ID',
  dispatcher_name: 'VIBENCH_DISPATCHER_NAME',
  claude_path: 'VIBENCH_CLAUDE_PATH',
  claude_proxy: 'VIBENCH_CLAUDE_PROXY',
  codex_path: 'VIBENCH_CODEX_PATH',
  agy_path: 'VIBENCH_AGY_PATH',
  agy_proxy: 'VIBENCH_AGY_PROXY',
  pi_path: 'VIBENCH_PI_PATH',
  pi_proxy: 'VIBENCH_PI_PROXY',
  worktree_root: 'VIBENCH_WORKTREE_ROOT',
  attachment_root: 'VIBENCH_ATTACHMENT_ROOT',
  state_dir: 'VIBENCH_STATE_DIR',
  auto_update: 'VIBENCH_AUTO_UPDATE',
  herdr: 'VIBENCH_HERDR',
  herdr_path: 'VIBENCH_HERDR_PATH',
  herdr_session: 'VIBENCH_HERDR_SESSION',
} as const;

type Key = keyof typeof KEYS;

export const CONFIG_PATH_ENV = 'VIBENCH_DISPATCHER_CONFIG';

export interface ConfigSources {
  argv: string[];
  env: Record<string, string | undefined>;
  home: string;
  /** Resolved and guarded by main.ts before the config is read (home.ts). */
  vibenchHome: string;
}

export function loadConfig({ argv, env, home, vibenchHome }: ConfigSources): Config {
  const configPath = configFilePath(argv, env, home, vibenchHome);
  const file = configPath ? readConfigFile(configPath) : {};
  const paths = vibenchPaths(vibenchHome);
  const value = (key: Key) => env[KEYS[key]] || file[key];
  const required = (key: Key) => {
    const found = value(key);
    if (!found) throw new Error(`missing config: set ${key} in the config file or ${KEYS[key]} in the environment`);
    return found;
  };
  const defaultName = hostname().replace(/\.local$/, '');
  const claudePath = value('claude_path');
  const codexPath = value('codex_path');
  const agyPath = value('agy_path');
  const piPath = value('pi_path');
  // Settings of their own: neither claude_proxy nor the dispatcher's environment stands in for them (user decision Q71).
  const agyProxy = validateClaudeProxy(env.VIBENCH_AGY_PROXY ?? file.agy_proxy ?? 'none', 'agy_proxy');
  const piProxy = validateClaudeProxy(env.VIBENCH_PI_PROXY ?? file.pi_proxy ?? 'none', 'pi_proxy');
  const herdrPath = value('herdr_path');
  const herdrSession = env.VIBENCH_HERDR_SESSION ?? file.herdr_session;
  if (herdrSession !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(herdrSession)) throw new Error('invalid herdr_session');
  const serverUrl = toDispatcherUrl(required('server_url'));
  const dispatcherId = dispatcherIdOf({ dispatcher_id: value('dispatcher_id') });
  return {
    home,
    vibenchHome,
    ...(configPath && { configPath }),
    sshDir: paths.ssh,
    autoUpdate: parseBoolean(env.VIBENCH_AUTO_UPDATE ?? file.auto_update ?? 'false', 'auto_update'),
    herdr: parseBoolean(env.VIBENCH_HERDR ?? file.herdr ?? 'false', 'herdr'),
    herdrPath: herdrPath ? expandHome(herdrPath, home) : undefined,
    herdrSession,
    serverUrl,
    ownerSocket: env.VIBENCH_DISPATCHER_OWNER_SOCKET,
    claudeProxy: validateClaudeProxy(env.VIBENCH_CLAUDE_PROXY ?? file.claude_proxy ?? 'none'),
    token: required('token'),
    dispatcherId,
    dispatcherName: value('dispatcher_name') ?? defaultName,
    codexPath: codexPath ? expandHome(codexPath, home) : undefined,
    agyPath: agyPath ? expandHome(agyPath, home) : undefined,
    agyProxy: agyProxy === 'none' ? undefined : agyProxy,
    piPath: piPath ? expandHome(piPath, home) : undefined,
    piProxy: piProxy === 'none' ? undefined : piProxy,
    claudePath: claudePath ? expandHome(claudePath, home) : undefined,
    worktreeRoot: configuredPath(value('worktree_root'), home) ?? paths.worktrees,
    attachmentRoot: configuredPath(value('attachment_root'), home) ?? paths.attachments,
    stateDir: dispatcherStateDir(
      paths,
      { dispatcher_id: dispatcherId, server_url: serverUrl, state_dir: value('state_dir') },
      { osHome: home, cwd: process.cwd() },
    ),
  };
}

/** Where Dispatchers before the Vibench home kept their config. Only the default Vibench home still reads it. */
export function legacyConfigPath(home: string): string {
  return join(home, '.config', 'vibench', 'dispatcher.toml');
}

/** True for `<HOME>/.vibench`, the Vibench home an unset VIBENCH_HOME gives. */
export function isDefaultVibenchHome(vibenchHome: string, home: string): boolean {
  return vibenchHome === resolveVibenchHome({}, home);
}

function configuredPath(value: string | undefined, home: string): string | undefined {
  return value ? expandHome(value, home) : undefined;
}

/** The claude executable to use: the configured one, or the first `claude` in PATH. */
export function resolveClaudePath(configured: string | undefined, path: string | undefined): string | undefined {
  return configured ?? Bun.which('claude', { PATH: path ?? '' }) ?? undefined;
}

/** The ChatGPT app has a codex of its own, and was called Codex before. Where in it is OpenAI's own affair: undocumented. */
const CODEX_APPS = ['ChatGPT.app', 'Codex.app'];
const CODEX_IN_APP = 'Contents/Resources/codex-cli/bin/codex';

/** The codex executable to use: the configured one, the first `codex` in PATH, or the one of the ChatGPT app in `appDirs`. */
export function resolveCodexPath(
  configured: string | undefined,
  path: string | undefined,
  appDirs: string[],
): string | undefined {
  return (
    configured ??
    Bun.which('codex', { PATH: path ?? '' }) ??
    appDirs
      .flatMap((dir) => CODEX_APPS.map((app) => join(dir, app, CODEX_IN_APP)))
      .find((file) => statSync(file, { throwIfNoEntry: false })?.isFile())
  );
}

/**
 * The config file to read (plan D5): an explicit one (which must exist), else <Vibench home>/dispatcher.toml,
 * else, for the default Vibench home only, the old ~/.config/vibench/dispatcher.toml. Undefined when there is none.
 */
function configFilePath(argv: string[], env: ConfigSources['env'], home: string, vibenchHome: string): string | undefined {
  const flag = argv.indexOf('--config');
  const explicit = flag >= 0 ? argv[flag + 1] : env[CONFIG_PATH_ENV];
  if (explicit) {
    const path = expandHome(explicit, home);
    if (!existsSync(path)) throw new Error(`config file not found: ${path}`);
    return path;
  }
  const candidates = [vibenchPaths(vibenchHome).dispatcherToml];
  // A dev or test home never falls back to it: that file holds the credentials of the installed Dispatcher.
  if (isDefaultVibenchHome(vibenchHome, home)) candidates.push(legacyConfigPath(home));
  return candidates.find((path) => existsSync(path));
}

function readConfigFile(path: string): Partial<Record<Key, string>> {
  const parsed = Bun.TOML.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const values: Partial<Record<Key, string>> = {};
  for (const key of Object.keys(KEYS) as Key[]) {
    const found = parsed[key];
    if (found === undefined) continue;
    if ((key === 'auto_update' || key === 'herdr') && typeof found === 'boolean') {values[key] = String(found); continue;}
    if (key === 'auto_update' || key === 'herdr') throw new Error(`${key} must be a boolean`);
    if (typeof found !== 'string') throw new Error(`config ${key} in ${path} must be a string`);
    values[key] = found;
  }
  return values;
}

/** Accepts http(s)/ws(s) URLs. A URL without a path gets the dispatcher endpoint appended. */
export function toDispatcherUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.pathname === '/' || url.pathname === '') url.pathname = DISPATCHER_WS_PATH;
  return url.toString();
}

function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return isAbsolute(path) ? path : resolve(path);
}

function parseBoolean(value: string, key: string): boolean {
  if (value !== 'true' && value !== 'false') throw new Error(`${key} must be true or false`);
  return value === 'true';
}
