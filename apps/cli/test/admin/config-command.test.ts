// `vibench config` (spec D1, 数据变动 4): the sub-device entrance's address must be a concrete IP of this
// Mac, every address only with --allow-any, one outside Tailscale's ranges only after a warning about plain
// HTTP and a yes; changing the hosted site's address is confirmed; dispatcher.claude_proxy is set the same way;
// list masks the secrets; import-live-env prints where each key went, never a value.
import { afterAll, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE_PROXY_KEY, configCommand, inTailnet, type ConfigOptions } from '../../src/admin/config-command.ts';
import { readConfig, readDispatcherToml } from '../../src/admin/config.ts';
import { fixedSystem } from './support/context.ts';
import { installedHost } from './support/host.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-config-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));
const OPTIONS: ConfigOptions = { allowAny: false, yes: false, reveal: false, cwd: '/' };

async function host(answers: string[] = [], interactive = true) {
  return installedHost(root(), { running: false, answers, interactive });
}
const value = (h: Awaited<ReturnType<typeof host>>, key: string) => readConfig(h.ctx.paths.config).config.values[key];

test('Tailscale’s ranges', () => {
  for (const address of [
    '100.64.0.1',
    '100.101.102.103',
    '100.127.255.254',
    'fd7a:115c:a1e0::1',
    'FD7A:115C:A1E0:ab12::1',
  ])
    expect(inTailnet(address)).toBe(true);
  for (const address of ['100.63.255.255', '100.128.0.1', '192.168.1.5', '10.0.0.2', 'fd7a:115c:a1e1::1'])
    expect(inTailnet(address)).toBe(false);
});

describe.concurrent('server.web_bind', () => {
  const key = 'server.web_bind';
  test('明文风险需要确认，拒绝时不写，--yes 跳过，unset 关闭', async () => {
    const h = await host(['n', 'y']);
    const set = ['set', key, '192.168.1.5'];
    await expect(configCommand(h.ctx, set, OPTIONS)).rejects.toThrow('没有确认');
    expect(h.io.stderr).toContain('网页入口在 192.168.1.5 上是明文 HTTP');
    expect(value(h, key)).toBeUndefined();
    await configCommand(h.ctx, set, OPTIONS);
    expect(value(h, key)).toBe('192.168.1.5');
    expect(h.io.stdout).toContain('~/.vibench/bin/vibench service restart server');
    await configCommand(h.ctx, ['set', key, '10.2.3.4'], { ...OPTIONS, yes: true });
    expect(value(h, key)).toBe('10.2.3.4');
    await configCommand(h.ctx, ['unset', key], OPTIONS);
    expect(value(h, key)).toBeUndefined();
  });

  test('tailnet IPv4 不问，其他网段不能靠 --allow-any 打开', async () => {
    const h = await host([], false);
    await configCommand(h.ctx, ['set', key, '100.64.0.7'], OPTIONS);
    expect(h.io.stderr).toBe('');
    for (const [ip, reason] of [
      ['0.0.0.0', '通配'],
      ['::', '通配'],
      ['127.0.0.1', '回环'],
      ['8.8.8.8', '公网'],
      ['fd7a:115c:a1e0::1', 'IPv6'],
      ['host.local', 'IPv4'],
    ] as const)
      await expect(configCommand(h.ctx, ['set', key, ip], { ...OPTIONS, yes: true, allowAny: true })).rejects.toThrow(
        reason,
      );
    expect(value(h, key)).toBe('100.64.0.7');
  });
});

describe.concurrent('devices.bind', () => {
  test('a tailnet address: set, and the next step said', async () => {
    const h = await host();
    await configCommand(h.ctx, ['set', 'devices.bind', '100.101.102.103'], OPTIONS);
    expect(value(h, 'devices.bind')).toBe('100.101.102.103');
    expect(h.io.stderr).toContain('~/.vibench/bin/vibench config set devices.public_url http://100.101.102.103:4631');
    expect(h.io.stdout).toContain('~/.vibench/bin/vibench service restart server 之后生效');
  });

  test('not an IP, or every address without --allow-any: refused, nothing written', async () => {
    const h = await host();
    const before = readFileSync(h.ctx.paths.config, 'utf8');
    await expect(configCommand(h.ctx, ['set', 'devices.bind', 'atlas.local'], OPTIONS)).rejects.toThrow(
      '必须是这台 Mac 的一个具体 IP 地址',
    );
    await expect(configCommand(h.ctx, ['set', 'devices.bind', '0.0.0.0'], OPTIONS)).rejects.toThrow('加 --allow-any');
    await expect(configCommand(h.ctx, ['set', 'devices.bind', '::'], OPTIONS)).rejects.toThrow('加 --allow-any');
    expect(readFileSync(h.ctx.paths.config, 'utf8')).toBe(before);
  });

  test('outside a tailnet: the plain-HTTP warning, then only with a yes', async () => {
    const script = await host([], false);
    await expect(configCommand(script.ctx, ['set', 'devices.bind', '192.168.1.5'], OPTIONS)).rejects.toThrow(
      '没有确认，什么都没有改',
    );
    expect(script.io.stderr).toContain('192.168.1.5 不在 Tailscale 的网段里：子设备入口是明文 HTTP');
    expect(value(script, 'devices.bind')).toBeUndefined();
    await configCommand(script.ctx, ['set', 'devices.bind', '0.0.0.0'], { ...OPTIONS, allowAny: true, yes: true });
    expect(script.io.stderr).toContain('所有网卡 不在 Tailscale 的网段里');
    expect(value(script, 'devices.bind')).toBe('0.0.0.0');
    const asked = await host(['n', 'y']);
    await expect(configCommand(asked.ctx, ['set', 'devices.bind', '10.0.0.2'], OPTIONS)).rejects.toThrow('没有确认');
    await configCommand(asked.ctx, ['set', 'devices.bind', '10.0.0.2'], OPTIONS);
    expect(value(asked, 'devices.bind')).toBe('10.0.0.2');
  });
});

describe.concurrent('other keys', () => {
  test('the hosted site’s address: confirmed, it signs out every hosted device', async () => {
    const h = await host(['n', 'y']);
    await expect(
      configCommand(h.ctx, ['set', 'server.web_origin', 'https://vibench.example'], OPTIONS),
    ).rejects.toThrow('没有确认');
    expect(h.io.stderr).toContain('通行密钥和推送订阅都要重新做');
    await configCommand(h.ctx, ['set', 'server.web_origin', 'https://vibench.example'], OPTIONS);
    expect(value(h, 'server.web_origin')).toBe('https://vibench.example');
  });

  test.each([
    ['Antigravity', 'agy'],
    ['Pi', 'pi'],
  ])('%s 的路径和代理与 Claude 隔离，未设置时沿用 PATH 和直连', async (_name, agent) => {
    const h = await host();
    for (const [key, value] of [
      [`${agent}_path`, `/opt/${agent}`],
      [`${agent}_proxy`, 'http://localhost:7897'],
    ] as const) {
      const name = 'dispatcher.' + key;
      await configCommand(h.ctx, ['set', name, value], OPTIONS);
      await configCommand(h.ctx, ['get', name], OPTIONS);
      expect(h.io.stdout).toEndWith(value + '\n');
      await configCommand(h.ctx, ['list'], OPTIONS);
      expect(h.io.stdout).toContain(name + ' = ' + value);
      await configCommand(h.ctx, ['unset', name], OPTIONS);
      expect(readDispatcherToml(h.ctx.paths.dispatcherToml)).not.toHaveProperty(key);
    }
    await configCommand(h.ctx, ['list'], OPTIONS);
    expect(h.io.stdout).toContain(`dispatcher.${agent}_path = （在 PATH 中查找）  （dispatcher.toml）`);
    expect(h.io.stdout).toContain(`dispatcher.${agent}_proxy = （没有设置，不走代理）  （dispatcher.toml）`);
    expect(readDispatcherToml(h.ctx.paths.dispatcherToml)).toMatchObject({ claude_proxy: 'none', token: 'tok_a' });
    await expect(
      configCommand(h.ctx, ['set', `dispatcher.${agent}_proxy`, 'socks5://localhost:1080'], OPTIONS),
    ).rejects.toThrow('none 或 http(s)');
    await expect(configCommand(h.ctx, ['set', `dispatcher.${agent}_path`, agent], OPTIONS)).rejects.toThrow(
      '必须是绝对路径或以 ~/ 开头',
    );
  });

  test('Codex 的路径：设了看得到，清掉回到自动查找；相对路径被拒绝，什么都不写', async () => {
    const h = await host();
    const key = 'dispatcher.codex_path';
    const path = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
    const file = () => readFileSync(h.ctx.paths.dispatcherToml, 'utf8');
    const listed = async () => {
      const before = h.io.stdout.length;
      await configCommand(h.ctx, ['list'], OPTIONS);
      return h.io.stdout.slice(before).split('\n');
    };
    await configCommand(h.ctx, ['get', key], OPTIONS);
    expect(h.io.stdout).toBe('\n');
    expect(await listed()).toContain(
      `${key} = （在 PATH 中查找，找不到再看 ChatGPT 应用自带的）  （dispatcher.toml）`,
    );
    expect(await listed()).toContain('dispatcher.agy_path = （在 PATH 中查找）  （dispatcher.toml）');

    const before = file();
    for (const relative of ['codex', './bin/codex', '~codex', ''])
      await expect(configCommand(h.ctx, ['set', key, relative], OPTIONS)).rejects.toThrow(
        'dispatcher.codex_path 必须是绝对路径或以 ~/ 开头',
      );
    expect(file()).toBe(before);

    // Not there on this machine, or perhaps not: nobody looks.
    for (const value of ['~/nowhere/codex', path]) {
      await configCommand(h.ctx, ['set', key, value], OPTIONS);
      expect(h.io.stdout).toEndWith(
        `已设置 ${key}。~/.vibench/bin/vibench service restart dispatcher（会结束进行中的会话，之后自动恢复） 之后生效。\n`,
      );
      await configCommand(h.ctx, ['get', key], OPTIONS);
      expect(h.io.stdout).toEndWith(`${value}\n`);
      expect(await listed()).toContain(`${key} = ${value}  （dispatcher.toml）`);
    }
    expect(readDispatcherToml(h.ctx.paths.dispatcherToml)).toMatchObject({ codex_path: path });
    await configCommand(h.ctx, ['unset', key], OPTIONS);
    expect(readDispatcherToml(h.ctx.paths.dispatcherToml)).not.toHaveProperty('codex_path');
    expect(readDispatcherToml(h.ctx.paths.dispatcherToml)).toMatchObject({ claude_proxy: 'none', token: 'tok_a' });
  });

  test('dispatcher.claude_proxy lives in dispatcher.toml; it cannot be unset, only set to none', async () => {
    const h = await host();
    await configCommand(h.ctx, ['set', CLAUDE_PROXY_KEY, 'http://127.0.0.1:7897'], OPTIONS);
    expect(readDispatcherToml(h.ctx.paths.dispatcherToml)).toMatchObject({
      claude_proxy: 'http://127.0.0.1:7897',
      token: 'tok_a',
    });
    expect(h.io.stdout).toContain('~/.vibench/bin/vibench service restart dispatcher');
    await expect(configCommand(h.ctx, ['set', CLAUDE_PROXY_KEY, 'socks5://127.0.0.1:1080'], OPTIONS)).rejects.toThrow(
      'none 或 http(s)',
    );
    await expect(configCommand(h.ctx, ['unset', CLAUDE_PROXY_KEY], OPTIONS)).rejects.toThrow(
      'dispatcher.claude_proxy 不能清掉：要直连（不走代理）就设成 none，效果和没有这个键一样，但写明了是有意不用代理',
    );
    await configCommand(h.ctx, ['get', CLAUDE_PROXY_KEY], OPTIONS);
    expect(h.io.stdout).toEndWith('http://127.0.0.1:7897\n');
  });

  test('list masks the agent key and shows the Claude proxy; get, unset', async () => {
    const h = await host();
    await configCommand(h.ctx, ['list'], OPTIONS);
    expect(h.io.stdout).toContain('secrets.agent_key = ********');
    expect(h.io.stdout).not.toContain('k'.repeat(43));
    expect(h.io.stdout).toContain(`${CLAUDE_PROXY_KEY} = none  （dispatcher.toml）`);
    writeFileSync(h.ctx.paths.dispatcherToml, 'server_url = "http://127.0.0.1:1"\ntoken = "tok_a"\n');
    await configCommand(h.ctx, ['list'], OPTIONS);
    expect(h.io.stdout).toContain(`${CLAUDE_PROXY_KEY} = （没有设置，不走代理）  （dispatcher.toml）`);
    expect(h.io.stdout).toContain('server.push_proxy = （未设置）  （默认）');
    await configCommand(h.ctx, ['unset', 'service.health_seconds'], OPTIONS);
    await configCommand(h.ctx, ['get', 'service.health_seconds'], OPTIONS);
    expect(h.io.stdout).toEndWith('60\n');
    await expect(configCommand(h.ctx, ['set', 'no.such_key', '1'], OPTIONS)).rejects.toThrow('不认识');
  });

  test('import-live-env: where each key went, no values', async () => {
    const h = await host();
    const cwd = root();
    const { mkdirSync } = await import('node:fs');
    mkdirSync(cwd, { recursive: true });
    writeFileSync(
      join(cwd, 'live.env'),
      `VIBENCH_DISPATCHER_SECRET=${'S'.repeat(40)}\nVIBENCH_HERDR=1\nHTTPS_PROXY=http://127.0.0.1:7897\n`,
    );
    await configCommand(h.ctx, ['import-live-env', 'live.env'], { ...OPTIONS, cwd });
    expect(h.io.stdout).toBe(
      'VIBENCH_DISPATCHER_SECRET → config.toml secrets.agent_key（替换了原有的值）\nVIBENCH_HERDR → dispatcher.toml herdr\nHTTPS_PROXY → config.toml agent_env.HTTPS_PROXY\n' +
        'portless.name = vibench-live → config.toml（live 的固定值）\nserver.secure_cookie = true → config.toml（live 的固定值）（替换了原有的值）\n',
    );
    expect(value(h, 'portless.name')).toBe('vibench-live');
    expect(value(h, 'server.secure_cookie')).toBe(true);
    expect(value(h, 'secrets.agent_key')).toBe('S'.repeat(40));
    expect(h.io.stdout).not.toContain('SSSS');
    expect(readDispatcherToml(h.ctx.paths.dispatcherToml)?.herdr).toBe(true);
  });
});

describe.concurrent('portless.name (P20)', () => {
  const LIST = '/usr/bin/env NO_COLOR=1 /opt/portless list';
  const listed = (stdout: string) =>
    fixedSystem({ which: { portless: '/opt/portless' }, runs: { [LIST]: { code: 0, stdout } } });

  test('a name another port holds: set anyway, with a word that the launcher will not take it over', async () => {
    const h = await installedHost(root(), {
      running: false,
      system: listed('\nActive routes:\n\n  https://vibench.localhost  ->  localhost:4621  (alias)\n\n'),
    });
    await configCommand(h.ctx, ['set', 'portless.name', 'vibench'], OPTIONS);
    expect(value(h, 'portless.name')).toBe('vibench');
    expect(h.io.stderr).toContain('https://vibench.localhost 已经指向 localhost:4621');
    expect(h.io.stderr).toContain('启动器不会覆盖它');
  });

  test('a free name, or no Portless to ask: set without a word', async () => {
    for (const system of [listed('No active routes.\n'), fixedSystem()]) {
      const h = await installedHost(root(), { running: false, system });
      await configCommand(h.ctx, ['set', 'portless.name', 'my-mac'], OPTIONS);
      expect(value(h, 'portless.name')).toBe('my-mac');
      expect(h.io.stderr).toBe('');
    }
  });
});
