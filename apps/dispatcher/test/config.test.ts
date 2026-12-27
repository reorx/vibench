import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { legacyConfigPath, loadConfig, resolveClaudePath, resolveCodexPath } from '../src/config.ts';
import { claudeProxy } from './support/claude-proxy.ts';

const dir = mkdtempSync(join(tmpdir(), 'vibench-config-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const home = join(dir, 'home');
mkdirSync(home);
/** The default Vibench home of `home`: the only one that still reads the old config location. */
const defaultRoot = join(home, '.vibench');
/** A Vibench home somewhere else, the way dev and tests set VIBENCH_HOME. */
const otherRoot = join(dir, 'other-root');

function writeConfig(name: string, content: string) {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

function writeAt(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

const minimalEnv = { VIBENCH_SERVER_URL: 'http://127.0.0.1:3000', VIBENCH_DISPATCHER_TOKEN: 'secret' };

describe('配置', () => {
  it('从配置文件读取所有配置项', () => {
    const path = writeConfig(
      'full.toml',
      `server_url = "https://vibench.example.com"
token = "file-secret"
dispatcher_id = "dsp_macmini"
dispatcher_name = "Mac mini"
claude_path = "/opt/claude/bin/claude"
worktree_root = "/data/worktrees"
attachment_root = "/data/attachments"
state_dir = "/data/dispatcher-state"
claude_proxy = "http://127.0.0.1:8888"
`,
    );
    expect(loadConfig({ argv: ['--config', path], env: {}, home, vibenchHome: otherRoot })).toEqual({
      home,
      vibenchHome: otherRoot,
      configPath: path,
      sshDir: join(otherRoot, 'ssh'),
      autoUpdate: false,
      herdr: false,
      serverUrl: 'wss://vibench.example.com/dispatcher/ws',
      token: 'file-secret',
      dispatcherId: 'dsp_macmini',
      dispatcherName: 'Mac mini',
      claudePath: '/opt/claude/bin/claude',
      claudeProxy: 'http://127.0.0.1:8888',
      worktreeRoot: '/data/worktrees',
      attachmentRoot: '/data/attachments',
      stateDir: '/data/dispatcher-state',
    });
  });

  it('没配的路径都在 Vibench 根目录下，不在 HOME 下', () => {
    const config = loadConfig({ argv: [], env: minimalEnv, home, vibenchHome: otherRoot });
    expect(config).toMatchObject({
      vibenchHome: otherRoot,
      sshDir: join(otherRoot, 'ssh'),
      worktreeRoot: join(otherRoot, 'worktrees'),
      attachmentRoot: join(otherRoot, 'attachments'),
    });
    expect(config.stateDir.startsWith(join(otherRoot, 'dispatcher') + '/')).toBe(true);
    expect(JSON.stringify(config)).not.toContain(defaultRoot);
  });

  it('state_dir 默认在 <根目录>/dispatcher 下，按 Dispatcher 的 id 和 Server 的地址分开', () => {
    const env = { ...minimalEnv, VIBENCH_DISPATCHER_ID: 'dsp_macmini' };
    expect(loadConfig({ argv: [], env, home, vibenchHome: otherRoot }).stateDir).toBe(
      join(otherRoot, 'dispatcher', 'dsp_macmini@127.0.0.1_3000'),
    );
  });

  it('同一台机器上 id 相同、连不同 Server 的两个 Dispatcher，默认的 state_dir 不同', () => {
    const dirOf = (serverUrl: string) =>
      loadConfig({
        argv: [],
        env: { VIBENCH_SERVER_URL: serverUrl, VIBENCH_DISPATCHER_TOKEN: 't', VIBENCH_DISPATCHER_ID: 'dsp_mac' },
        home,
        vibenchHome: defaultRoot,
      }).stateDir;
    expect(dirOf('http://127.0.0.1:4620')).not.toBe(dirOf('http://127.0.0.1:4630'));
    expect(dirOf('https://vibench.example.com')).toBe(join(defaultRoot, 'dispatcher', 'dsp_mac@vibench.example.com'));
  });

  it('id 里的路径字符不会让默认的 state_dir 跑到别处', () => {
    const env = { ...minimalEnv, VIBENCH_DISPATCHER_ID: '../../etc' };
    expect(loadConfig({ argv: [], env, home, vibenchHome: otherRoot }).stateDir).toBe(
      join(otherRoot, 'dispatcher', '.._.._etc@127.0.0.1_3000'),
    );
  });

  it('VIBENCH_STATE_DIR 覆盖默认位置，~ 照常按 HOME 展开', () => {
    const env = { ...minimalEnv, VIBENCH_STATE_DIR: '~/state/dsp' };
    expect(loadConfig({ argv: [], env, home, vibenchHome: otherRoot }).stateDir).toBe(join(home, 'state', 'dsp'));
  });

  it('环境变量覆盖配置文件', () => {
    const path = writeConfig(
      'override.toml',
      'server_url = "http://a:1"\ntoken = "file"\ndispatcher_id = "from-file"\n',
    );
    const config = loadConfig({
      argv: [],
      env: { VIBENCH_DISPATCHER_CONFIG: path, VIBENCH_DISPATCHER_TOKEN: 'env', VIBENCH_DISPATCHER_ID: 'from-env' },
      home,
      vibenchHome: otherRoot,
    });
    expect(config.token).toBe('env');
    expect(config.dispatcherId).toBe('from-env');
    expect(config.serverUrl).toBe('ws://a:1/dispatcher/ws');
    expect(config.configPath).toBe(path);
  });

  it('只用环境变量也能运行，其余项有默认值，没有读任何配置文件', () => {
    const config = loadConfig({ argv: [], env: minimalEnv, home, vibenchHome: otherRoot });
    expect(config.serverUrl).toBe('ws://127.0.0.1:3000/dispatcher/ws');
    expect(config.claudePath).toBeUndefined();
    expect(config.configPath).toBeUndefined();
    expect(config.dispatcherId.length).toBeGreaterThan(0);
    expect(config.dispatcherName.length).toBeGreaterThan(0);
  });

  it('路径里的 ~ 展开为用户主目录', () => {
    const config = loadConfig({
      argv: [],
      env: {
        ...minimalEnv,
        VIBENCH_CLAUDE_PATH: '~/bin/claude',
        VIBENCH_WORKTREE_ROOT: '~/wt',
        VIBENCH_ATTACHMENT_ROOT: '~/att',
      },
      home,
      vibenchHome: otherRoot,
    });
    expect(config.claudePath).toBe(join(home, 'bin', 'claude'));
    expect(config.worktreeRoot).toBe(join(home, 'wt'));
    expect(config.attachmentRoot).toBe(join(home, 'att'));
  });

  it('缺少 Server 地址或密钥时报错并指出缺哪一项', () => {
    const load = (env: Record<string, string>) => () => loadConfig({ argv: [], env, home, vibenchHome: otherRoot });
    expect(load({ VIBENCH_SERVER_URL: 'http://a' })).toThrow(/token/);
    expect(load({ VIBENCH_DISPATCHER_TOKEN: 't' })).toThrow(/server_url/);
  });
});

describe('配置文件的位置（D5）', () => {
  it('默认读 <根目录>/dispatcher.toml', () => {
    const root = join(dir, 'root-new');
    const path = writeAt(join(root, 'dispatcher.toml'), 'server_url = "ws://h:9/custom/path"\ntoken = "t"\n');
    const config = loadConfig({ argv: [], env: {}, home, vibenchHome: root });
    expect(config.serverUrl).toBe('ws://h:9/custom/path');
    expect(config.configPath).toBe(path);
  });

  it('默认根目录下，新位置没有文件时读旧位置 ~/.config/vibench/dispatcher.toml，并记下读的是它', () => {
    const configHome = join(dir, 'home-legacy-only');
    const legacy = writeAt(legacyConfigPath(configHome), 'server_url = "ws://old:9/p"\ntoken = "t"\n');
    expect(legacy).toBe(join(configHome, '.config', 'vibench', 'dispatcher.toml'));
    const config = loadConfig({ argv: [], env: {}, home: configHome, vibenchHome: join(configHome, '.vibench') });
    expect(config.serverUrl).toBe('ws://old:9/p');
    expect(config.configPath).toBe(legacy);
  });

  it('新位置和旧位置都有时只读新位置', () => {
    const configHome = join(dir, 'home-both');
    writeAt(legacyConfigPath(configHome), 'server_url = "ws://old:9/p"\ntoken = "old"\n');
    const current = writeAt(
      join(configHome, '.vibench', 'dispatcher.toml'),
      'server_url = "ws://new:9/p"\ntoken = "new"\n',
    );
    const config = loadConfig({ argv: [], env: {}, home: configHome, vibenchHome: join(configHome, '.vibench') });
    expect({ serverUrl: config.serverUrl, token: config.token, configPath: config.configPath }).toEqual({
      serverUrl: 'ws://new:9/p',
      token: 'new',
      configPath: current,
    });
  });

  it('非默认根目录（dev、测试）不读旧位置，拿不到正式设备的凭据', () => {
    const configHome = join(dir, 'home-dev');
    writeAt(legacyConfigPath(configHome), 'server_url = "ws://old:9/p"\ntoken = "production-secret"\n');
    const root = join(configHome, '.vibench.dev');
    expect(() => loadConfig({ argv: [], env: {}, home: configHome, vibenchHome: root })).toThrow(/server_url/);
    const config = loadConfig({ argv: [], env: minimalEnv, home: configHome, vibenchHome: root });
    expect(config.token).toBe('secret');
    expect(config.configPath).toBeUndefined();
  });

  it('显式的 --config 和 VIBENCH_DISPATCHER_CONFIG 优先于两个默认位置', () => {
    const configHome = join(dir, 'home-explicit');
    writeAt(legacyConfigPath(configHome), 'server_url = "ws://old:9/p"\ntoken = "old"\n');
    writeAt(join(configHome, '.vibench', 'dispatcher.toml'), 'server_url = "ws://new:9/p"\ntoken = "new"\n');
    const explicit = writeConfig('explicit.toml', 'server_url = "ws://explicit:9/p"\ntoken = "explicit"\n');
    const sources = { home: configHome, vibenchHome: join(configHome, '.vibench') };
    expect(loadConfig({ ...sources, argv: ['--config', explicit], env: {} }).token).toBe('explicit');
    expect(loadConfig({ ...sources, argv: [], env: { VIBENCH_DISPATCHER_CONFIG: explicit } }).token).toBe('explicit');
  });

  it('老的 launchd 服务带 --config <旧位置>：照样读，不当成旧位置的兜底', () => {
    const configHome = join(dir, 'home-old-plist');
    const legacy = writeAt(legacyConfigPath(configHome), 'server_url = "ws://old:9/p"\ntoken = "old"\n');
    const config = loadConfig({
      argv: ['--config', legacy],
      env: {},
      home: configHome,
      vibenchHome: join(configHome, '.vibench'),
    });
    expect(config.token).toBe('old');
    expect(config.configPath).toBe(legacy);
  });

  it('指定的配置文件不存在时报错', () => {
    expect(() =>
      loadConfig({ argv: ['--config', join(dir, 'missing.toml')], env: minimalEnv, home, vibenchHome: otherRoot }),
    ).toThrow(/missing\.toml/);
  });
});

describe('claude 的路径', () => {
  it('配置了路径时用配置的路径', () => {
    expect(resolveClaudePath('/opt/claude', '/usr/bin')).toBe('/opt/claude');
  });

  it('没有配置时从 PATH 里找', () => {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\n');
    chmodSync(join(bin, 'claude'), 0o755);
    expect(resolveClaudePath(undefined, `/nonexistent:${bin}`)).toBe(join(bin, 'claude'));
  });

  it('PATH 里也没有时返回 undefined', () => {
    expect(resolveClaudePath(undefined, '/nonexistent')).toBeUndefined();
  });
});

describe('codex 的路径', () => {
  const CLI = 'Contents/Resources/codex-cli/bin/codex';
  const root = join(dir, 'codex-lookup');
  const [system, user, empty] = [join(root, 'Applications'), join(root, 'home/Applications'), join(root, 'empty')];
  const executable = (path: string) => {
    writeAt(path, '#!/bin/sh\n');
    chmodSync(path, 0o755);
    return path;
  };
  const inPath = executable(join(root, 'bin/codex'));
  const inApp = executable(join(system, 'ChatGPT.app', CLI));
  const inUserApp = executable(join(user, 'Codex.app', CLI));

  it('配置了路径时用配置的，不看文件在不在', () => {
    expect(resolveCodexPath('/opt/codex', dirname(inPath), [system, user])).toBe('/opt/codex');
  });

  it('PATH 里有就用 PATH 里的，应用里也有时一样', () => {
    expect(resolveCodexPath(undefined, `/nonexistent:${dirname(inPath)}`, [system, user])).toBe(inPath);
  });

  it('PATH 里没有时用应用自带的：先看前一个目录，再看后一个，应用叫 ChatGPT 或 Codex', () => {
    expect(resolveCodexPath(undefined, '/nonexistent', [system, user])).toBe(inApp);
    expect(resolveCodexPath(undefined, undefined, [empty, user])).toBe(inUserApp);
    const both = join(root, 'both');
    executable(join(both, 'Codex.app', CLI));
    expect(resolveCodexPath(undefined, '', [both])).toBe(join(both, 'Codex.app', CLI));
    const renamed = executable(join(both, 'ChatGPT.app', CLI));
    expect(resolveCodexPath(undefined, '', [both])).toBe(renamed);
  });

  it('哪里都没有，或者那个位置不是文件时，返回 undefined', () => {
    expect(resolveCodexPath(undefined, '/nonexistent', [empty])).toBeUndefined();
    const other = join(root, 'other');
    mkdirSync(join(other, 'ChatGPT.app', CLI), { recursive: true });
    expect(resolveCodexPath(undefined, '/nonexistent', [other])).toBeUndefined();
  });
});

describe.each([
  { name: 'agy', prefix: 'VIBENCH_AGY', path: 'agyPath', proxy: 'agyProxy' },
  { name: 'pi', prefix: 'VIBENCH_PI', path: 'piPath', proxy: 'piProxy' },
] as const)('$name', ({ name, prefix, path, proxy }) => {
  const load = (env: Record<string, string>, toml?: string) =>
    loadConfig({ argv: toml ? ['--config', writeConfig(`${name}.toml`, toml)] : [], env, home, vibenchHome: otherRoot });

  it('没配代理或写 none 都是直连，不跟着 claude_proxy', () => {
    expect(load({ ...minimalEnv, VIBENCH_CLAUDE_PROXY: 'http://127.0.0.1:8888' })[proxy]).toBeUndefined();
    const toml = `${name}_proxy = "http://127.0.0.1:7890"`;
    expect(load({ ...minimalEnv, [`${prefix}_PROXY`]: 'none' }, toml)[proxy]).toBeUndefined();
  });

  it('路径和代理从 TOML 或环境变量来，格式和 claude_proxy 一样', () => {
    const toml = `${name}_path = "~/bin/${name}"\n${name}_proxy = "http://127.0.0.1:7890"`;
    expect(load(minimalEnv, toml)).toMatchObject({
      [path]: join(home, 'bin', name),
      [proxy]: 'http://127.0.0.1:7890',
    });
    expect(load({ ...minimalEnv, [`${prefix}_PATH`]: `/opt/${name}` }, toml)[path]).toBe(`/opt/${name}`);
    expect(() => load({ ...minimalEnv, [`${prefix}_PROXY`]: 'socks5://127.0.0.1:1' })).toThrow(`${name}_proxy must be`);
  });
});

describe('Claude 代理', () => {
  it('没配时 claudeProxy 是 none（不走代理）：文件和环境变量都没有 claude_proxy', () => {
    expect(loadConfig({ argv: [], env: minimalEnv, home, vibenchHome: otherRoot }).claudeProxy).toBe('none');
    const path = writeConfig('no-proxy.toml', 'server_url = "http://127.0.0.1:3000"\ntoken = "secret"\n');
    expect(loadConfig({ argv: ['--config', path], env: {}, home, vibenchHome: otherRoot }).claudeProxy).toBe('none');
  });

  it('环境变量优先于 TOML，空值不会被当成直连', () => {
    const path = writeConfig('proxy.toml', 'claude_proxy = "https://proxy.example:8443"');
    const load = (env: Record<string, string>) =>
      loadConfig({ argv: ['--config', path], env, home, vibenchHome: otherRoot });
    expect(load(minimalEnv).claudeProxy).toBe('https://proxy.example:8443');
    expect(load({ ...minimalEnv, VIBENCH_CLAUDE_PROXY: 'http://127.0.0.1:8888' }).claudeProxy).toBe(
      'http://127.0.0.1:8888',
    );
    expect(load({ ...minimalEnv, VIBENCH_CLAUDE_PROXY: 'none' }).claudeProxy).toBe('none');
    for (const value of ['', 'socks5://127.0.0.1:7897']) {
      expect(() => load({ ...minimalEnv, VIBENCH_CLAUDE_PROXY: value })).toThrow();
    }
  });

  it('真实 claude 的测试和探测脚本：外层 VIBENCH_CLAUDE_PROXY，否则 dev 配置里的 claude_proxy，都没有才是 none', () => {
    const devConfig = writeAt(join(dir, 'dev-home', 'dispatcher.toml'), 'claude_proxy = "http://127.0.0.1:7897"\n');
    expect(claudeProxy({ VIBENCH_CLAUDE_PROXY: 'http://127.0.0.1:8888' }, devConfig)).toBe('http://127.0.0.1:8888');
    expect(claudeProxy({ VIBENCH_CLAUDE_PROXY: 'none' }, devConfig)).toBe('none');
    expect(claudeProxy({}, devConfig)).toBe('http://127.0.0.1:7897');
    expect(claudeProxy({}, join(dir, 'no-such', 'dispatcher.toml'))).toBe('none');
    const noProxy = writeAt(join(dir, 'dev-home-2', 'dispatcher.toml'), 'token = "t"\n');
    expect(claudeProxy({}, noProxy)).toBe('none');
    expect(() => claudeProxy({ VIBENCH_CLAUDE_PROXY: '' }, devConfig)).toThrow();
    expect(() => claudeProxy({}, writeAt(join(dir, 'dev-home-3', 'dispatcher.toml'), 'claude_proxy = "socks5://h:1"\n'))).toThrow();
  });

  it('默认位置的 dispatcher.toml 里写的代理生效（dev 的代理就写在这里）', () => {
    const root = join(dir, 'root-proxy');
    writeAt(join(root, 'dispatcher.toml'), 'claude_proxy = "http://127.0.0.1:7897"\n');
    expect(loadConfig({ argv: [], env: minimalEnv, home, vibenchHome: root }).claudeProxy).toBe(
      'http://127.0.0.1:7897',
    );
    writeAt(join(root, 'dispatcher.toml'), 'claude_proxy = "none"\n');
    expect(loadConfig({ argv: [], env: minimalEnv, home, vibenchHome: root }).claudeProxy).toBe('none');
  });
});
