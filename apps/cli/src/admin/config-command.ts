// `vibench config get|set|unset|list|import-live-env` (spec 数据变动 4, D1). config.ts checks each value;
// this adds what needs the person: the sub-device entrance's address (a concrete IP; 0.0.0.0 and :: only with
// --allow-any; outside Tailscale's ranges the entrance is plain HTTP on that network, so it warns and asks),
// the hosted site's address (changing it signs out every hosted device), and dispatcher.claude_proxy, a key of
// dispatcher.toml offered here so the Claude proxy is set the same way. Changes take effect when the service
// that reads them restarts; the command says which.
import { CLI } from '../display-command.ts';
import { existsSync, readFileSync } from 'node:fs';
import { inTailnet } from '@vibench/connection/web-bind';
import { isIP } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import {
  dispatcherProblem,
  getValue,
  importLiveEnv,
  initialConfig,
  listEntries,
  readConfig,
  readDispatcherToml,
  setValue,
  unsetValue,
  updateDispatcherToml,
  writeConfig,
  type HostConfig,
} from './config.ts';
import type { AdminContext } from './context.ts';
import { confirm } from './io.ts';
import { nameState, portlessRoutes, runWithSystem } from './portless.ts';
import { pathSnapshot } from './services.ts';

/** dispatcher.toml's claude_proxy, under a name of its own. */
export const CLAUDE_PROXY_KEY = 'dispatcher.claude_proxy';

const dispatcherKeys = new Map([
  [CLAUDE_PROXY_KEY, 'claude_proxy'],
  ['dispatcher.agy_proxy', 'agy_proxy'],
  ['dispatcher.pi_proxy', 'pi_proxy'],
  ['dispatcher.codex_path', 'codex_path'],
  ['dispatcher.agy_path', 'agy_path'],
  ['dispatcher.pi_path', 'pi_path'],
]);

/** The fields of dispatcherKeys that are a path, and what `list` says while one is not set. */
const pathFallbacks = new Map([
  ['codex_path', '（在 PATH 中查找，找不到再看 ChatGPT 应用自带的）'],
  ['agy_path', '（在 PATH 中查找）'],
  ['pi_path', '（在 PATH 中查找）'],
]);

export interface ConfigOptions {
  allowAny: boolean;
  yes: boolean;
  reveal: boolean;
  /** Where relative paths start (import-live-env). */
  cwd: string;
}

export { inTailnet };

async function confirmWebBind(ctx: AdminContext, ip: string, yes: boolean): Promise<void> {
  if (inTailnet(ip)) return;
  ctx.io.err(
    `网页入口在 ${ip} 上是明文 HTTP：登录密码和页面内容会以明文经过这个网络，拿到密码的人能在这台 Mac 上运行 Agent。只在你信任的网络上打开。\n`,
  );
  if (!(yes || (ctx.io.interactive && (await confirm(ctx.io, '仍然要这样设吗？')))))
    throw new Error('没有确认，什么都没有改（确定的话加 --yes）');
}

function loopback(address: string): boolean {
  return address === '::1' || (isIP(address) === 4 && address.startsWith('127.'));
}

/**
 * devices.bind (D1): a concrete address of this Mac. Every address (0.0.0.0, ::) only with --allow-any; one
 * outside a tailnet carries the Dispatchers' tokens in plain HTTP over that network, so the person confirms.
 */
async function checkBind(ctx: AdminContext, value: string, options: ConfigOptions): Promise<void> {
  if (!isIP(value)) throw new Error('devices.bind 必须是这台 Mac 的一个具体 IP 地址（例如 tailnet 里的 100.x.y.z）');
  const any = value === '0.0.0.0' || value === '::';
  if (any && !options.allowAny)
    throw new Error(`devices.bind = ${value} 会在所有网卡上开子设备入口：确实要这样就加 --allow-any`);
  if (loopback(value)) {
    ctx.io.err('提示：绑在回环地址上，只有这台 Mac 自己连得上，子设备连不上。\n');
    return;
  }
  if (inTailnet(value)) return;
  ctx.io.err(
    `${any ? '所有网卡' : value} 不在 Tailscale 的网段里：子设备入口是明文 HTTP，Dispatcher 的令牌和会话内容会以明文经过这个网络。\n`,
  );
  if (!(options.yes || (ctx.io.interactive && (await confirm(ctx.io, '仍然要这样设吗？')))))
    throw new Error('没有确认，什么都没有改（确定的话加 --yes）');
}

/**
 * `portless.name` that another port already holds (P20): set anyway (the old route may be a leftover), but say
 * that the launcher will not take it over. Silent when there is no portless or its routes cannot be read.
 */
async function warnHeldName(ctx: AdminContext, config: HostConfig, name: string): Promise<void> {
  const bin = ctx.system.which('portless', pathSnapshot(ctx.env.PATH, ctx.osHome));
  if (!bin) return;
  const listed = await portlessRoutes(runWithSystem(ctx.system.run, bin));
  if (!('routes' in listed)) return;
  const state = nameState(listed.routes, name, Number(getValue(config, 'server.web_port')));
  if (state.kind !== 'taken') return;
  ctx.io.err(
    `提示：https://${name}.localhost 已经指向 localhost:${state.port}（别的程序在用，或者是没清掉的旧路由）。` +
      `启动器不会覆盖它，所以这个名字现在登记不上；是旧路由就先 portless alias --remove ${name}。\n`,
  );
}

/** Which service reads a key, for the hint after a change. */
function readBy(key: string): string {
  if (key === 'server.claude_api_local') return `${CLI} service restart（会结束进行中的会话，之后自动恢复）`;
  if (dispatcherKeys.has(key) || key.startsWith('agent_env.'))
    return `${CLI} service restart dispatcher（会结束进行中的会话，之后自动恢复）`;
  if (key.startsWith('service.')) return '下一次升级或服务启动';
  return `${CLI} service restart server`;
}

function load(ctx: AdminContext): HostConfig {
  return readConfig(ctx.paths.config).config;
}

async function set(ctx: AdminContext, key: string, value: string, options: ConfigOptions): Promise<void> {
  const field = dispatcherKeys.get(key);
  if (field && pathFallbacks.has(field)) {
    const error = dispatcherProblem(field, value);
    if (error) throw new Error(key + ' ' + error);
    updateDispatcherToml(ctx.paths.dispatcherToml, { [field]: value });
  } else if (field) {
    if (value !== 'none' && !/^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(value))
      throw new Error(`${key} 必须是 none 或 http(s)://主机:端口`);
    updateDispatcherToml(ctx.paths.dispatcherToml, { [field]: value });
  } else {
    const config = load(ctx);
    if (key === 'devices.bind') await checkBind(ctx, value, options);
    if (key === 'server.web_origin' && getValue(config, key) !== value) {
      ctx.io.err('改托管网页的地址会让所有经托管网页配对的设备失效：通行密钥和推送订阅都要重新做。\n');
      if (!(options.yes || (ctx.io.interactive && (await confirm(ctx.io, '继续吗？')))))
        throw new Error('没有确认，什么都没有改（确定的话加 --yes）');
    }
    const next = setValue(config, key, value);
    if (key === 'server.web_bind') await confirmWebBind(ctx, value, options.yes);
    writeConfig(ctx.paths.config, next);
    if (key === 'portless.name') await warnHeldName(ctx, next, value);
    if (key === 'devices.bind' && next.values['devices.public_url'] === undefined)
      ctx.io.err(
        `还要设子设备连主机用的地址，设备页才能给出安装命令：${CLI} config set devices.public_url http://${value.includes(':') ? `[${value}]` : value}:${getValue(next, 'devices.port')}\n`,
      );
  }
  ctx.io.out(`已设置 ${key}。${readBy(key)} 之后生效。\n`);
}

export async function configCommand(ctx: AdminContext, args: string[], options: ConfigOptions): Promise<void> {
  const [action, key, value, ...rest] = args;
  const usage = `用法：${CLI} config get <键> | set <键> <值> | unset <键> | list [--reveal] | import-live-env <文件>`;
  switch (action) {
    case 'get': {
      if (!key || value !== undefined) throw new Error(usage);
      const field = dispatcherKeys.get(key);
      const shown = field ? readDispatcherToml(ctx.paths.dispatcherToml)?.[field] : getValue(load(ctx), key);
      ctx.io.out(`${shown === undefined ? '' : String(shown)}\n`);
      return;
    }
    case 'set':
      if (!key || value === undefined || rest.length) throw new Error(usage);
      return set(ctx, key, value, options);
    case 'unset':
      if (!key || value !== undefined) throw new Error(usage);
      if (key === CLAUDE_PROXY_KEY)
        throw new Error(
          `${CLAUDE_PROXY_KEY} 不能清掉：要直连（不走代理）就设成 none，效果和没有这个键一样，但写明了是有意不用代理`,
        );
      if (dispatcherKeys.has(key))
        updateDispatcherToml(ctx.paths.dispatcherToml, { [dispatcherKeys.get(key)!]: undefined });
      else writeConfig(ctx.paths.config, unsetValue(load(ctx), key));
      ctx.io.out(`已恢复 ${key} 的默认值。${readBy(key)} 之后生效。\n`);
      return;
    case 'list': {
      if (key) throw new Error(usage);
      const { config, warnings } = readConfig(ctx.paths.config);
      for (const entry of listEntries(config, { reveal: options.reveal }))
        ctx.io.out(`${entry.key} = ${entry.value}${entry.origin === 'default' ? '  （默认）' : ''}\n`);
      const dispatcher = readDispatcherToml(ctx.paths.dispatcherToml);
      for (const [name, field] of dispatcherKeys) {
        const fallback = pathFallbacks.get(field) ?? '（没有设置，不走代理）';
        ctx.io.out(`${name} = ${dispatcher?.[field] ?? fallback}  （dispatcher.toml）\n`);
      }
      for (const warning of warnings) ctx.io.err(`${warning}\n`);
      return;
    }
    case 'import-live-env': {
      if (!key || value !== undefined) throw new Error(usage);
      const file = isAbsolute(key) ? key : resolve(options.cwd, key);
      if (!existsSync(file)) throw new Error(`没有这个文件：${file}`);
      const config = existsSync(ctx.paths.config) ? load(ctx) : initialConfig();
      const imported = importLiveEnv(readFileSync(file, 'utf8'), config);
      writeConfig(ctx.paths.config, imported.config);
      if (Object.keys(imported.dispatcher).length) updateDispatcherToml(ctx.paths.dispatcherToml, imported.dispatcher);
      for (const route of imported.routes) ctx.io.out(`${route.key} → ${route.to}\n`);
      return;
    }
    default:
      throw new Error(usage);
  }
}
