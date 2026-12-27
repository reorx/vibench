// Installed-host commands for the Tailscale Serve route and the Server's direct entry.
import { CLI } from '../display-command.ts';
import { lookup } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { get } from 'node:https';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { inTailnet } from './config-command.ts';
import { readConfig, settings } from './config.ts';
import type { AdminContext } from './context.ts';
import { relayStatus, scriptFailure, serverScript } from './node-admin.ts';

interface DirectStatus {
  enabled: boolean;
  url: string | null;
  port: number | null;
  listening: boolean;
  error: string | null;
  devices: number;
  stale: boolean;
}

interface TailscaleStatus {
  BackendState: string;
  Self?: { DNSName?: string; TailscaleIPs?: string[] };
  CertDomains?: string[];
}

interface Handler {
  Proxy?: string;
  Path?: string;
  Text?: string;
  AcceptAppCaps?: string[];
}

interface ServeConfig {
  TCP?: Record<string, { HTTP?: boolean; TCPForward?: string }>;
  Web?: Record<string, { Handlers?: Record<string, Handler> }>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, ServeConfig>;
}

interface DirectNetwork {
  probe(url: URL, ip: string, timeoutMs: number): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  lookup(name: string): Promise<string>;
}

const RETRY_MS = 2000;
const CERTIFICATE_TIMEOUT_MS = 60_000;
const APP_BIN = '/Applications/Tailscale.app/Contents/MacOS';
const DNS_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DIRECT_URL = new RegExp('^wss://(?:' + DNS_LABEL + '[.])+ts[.]net/vibench/[A-Za-z0-9_-]{8}$');
const START_SERVER = `Vibench 的 Server 没在运行：先运行 ${CLI} service start server`;
const RESTART_SERVER = `先运行 ${CLI} service restart server，再运行 ${CLI} direct on`;

const realNetwork: DirectNetwork = {
  probe: (url, ip, timeoutMs) =>
    new Promise<void>((resolve, reject) => {
      // Connect to the literal IP, while verifying the certificate and sending Host for the Tailscale name.
      get({
        hostname: ip,
        servername: url.hostname,
        headers: { Host: url.hostname },
        path: url.pathname,
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
      }, (response) => {
        response.resume();
        resolve();
      }).on('error', reject);
    }),
  now: () => performance.now(),
  sleep: (ms) => Bun.sleep(ms),
  lookup: async (name) => (await lookup(name)).address,
};

function directStatus(ctx: AdminContext): DirectStatus;
function directStatus(ctx: AdminContext, allowUnsupported: true): DirectStatus | undefined;
function directStatus(ctx: AdminContext, allowUnsupported = false): DirectStatus | undefined {
  const ran = serverScript(ctx, 'direct', ['status'], { timeoutMs: 12_000 });
  if (ran.code === 0) return JSON.parse(ran.stdout) as DirectStatus;
  if (allowUnsupported && ran.code === 2 && ran.stderr.includes('用法：vibench __server-cli <')) return;
  throw new Error('读取直连状态失败：' + scriptFailure(ran));
}

function setDirect(ctx: AdminContext, address: URL, port: number): void {
  const ran = serverScript(ctx, 'direct', ['set', '--url', address.href], { timeoutMs: 12_000 });
  if (ran.code === 0) return;
  const error = scriptFailure(ran);
  if (error === 'direct_listen_failed') {
    throw new Error(
      `直连端口 ${port} 被占用：用 ${CLI} config set server.direct_port <端口> 换一个，${RESTART_SERVER}`,
    );
  }
  if (error === 'management_unavailable') throw new Error(START_SERVER);
  if (error === 'direct_unavailable') throw new Error('Server 的直连入口不可用：' + RESTART_SERVER);
  throw new Error('开启 Server 的直连入口失败：' + error);
}

function tailscaleCommand(ctx: AdminContext) {
  const executable = ctx.system.which('tailscale', ctx.env.PATH ?? '') ?? ctx.system.which('Tailscale', APP_BIN);
  if (!executable) throw new Error('没有找到 tailscale 命令：先安装 Tailscale 并登录');
  const program = ctx.runtime.binary(executable);
  return (args: string[], what: string): string => {
    const result = Bun.spawnSync([...program, ...args], {
      cwd: ctx.home,
      env: ctx.env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 10_000,
    });
    const stdout = result.stdout.toString();
    if (result.exitCode !== 0) {
      const reason = result.stderr.toString().trim() || stdout.trim() || (result.signalCode ? '命令超时' : `退出码 ${result.exitCode}`);
      throw new Error(what + '失败：' + reason);
    }
    return stdout;
  };
}

type TailscaleCommand = ReturnType<typeof tailscaleCommand>;

function tailscaleStatus(run: TailscaleCommand): TailscaleStatus {
  return JSON.parse(run(['status', '--json'], '读取 Tailscale 状态')) as TailscaleStatus;
}

function machineName(status: TailscaleStatus): string {
  return status.Self?.DNSName?.replace(/\.$/, '') ?? '';
}

function serveConfig(run: TailscaleCommand): ServeConfig {
  return (JSON.parse(run(['serve', 'status', '--json'], '读取 Tailscale 转发')) as ServeConfig | null) ?? {};
}

function handlers(config: ServeConfig, url: URL) {
  return config.Web?.[url.hostname + ':443']?.Handlers;
}

function checkServePort(config: ServeConfig, url: URL): void {
  const hostPort = url.hostname + ':443';
  const entries = [config, ...Object.values(config.Foreground ?? {})];
  // Setting HTTPS Serve also writes the port's listener and Funnel settings.
  if (entries.some((entry) => entry.AllowFunnel?.[hostPort]))
    throw new Error(`Tailscale Funnel 已占用 ${hostPort}，请先检查该端口的 Funnel 配置`);
  if (entries.some((entry) => entry.TCP?.['443']?.HTTP || entry.TCP?.['443']?.TCPForward))
    throw new Error('Tailscale Serve 的 443 已有其他监听，请先检查该端口的转发配置');
}

function describeHandler(handler: Handler): string {
  return handler.Proxy ?? handler.Path ?? '静态内容';
}

function localTarget(handler?: Handler): string | undefined {
  const target = handler?.Proxy;
  if (!target || handler.Path || handler.Text || handler.AcceptAppCaps?.length) return;
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(target)?.[1];
  if (port && Number(port) <= 65535) return 'http://127.0.0.1:' + port;
}

function serveArgs(url: URL, target: string): string[] {
  return ['serve', '--bg', '--https=443', '--set-path=' + url.pathname, target];
}

function removeForward(run: TailscaleCommand, url: URL, expected?: string): void {
  const config = serveConfig(run);
  const handler = handlers(config, url)?.[url.pathname];
  if (!handler) return;
  const target = localTarget(handler);
  if (!target || (expected && target !== expected))
    throw new Error(`转发 ${url.pathname} 已指向 ${describeHandler(handler)}，请先核对它的归属`);
  checkServePort(config, url);
  if (machineName(tailscaleStatus(run)) !== url.hostname)
    throw new Error(`Tailscale 当前的主机名与 ${url.hostname} 不一致，请先核对原主机的转发`);
  run(serveArgs(url, 'off'), '撤掉转发');
}

function cleanupForward(ctx: AdminContext, address: URL): void {
  try {
    removeForward(tailscaleCommand(ctx), address);
  } catch (error) {
    throw new Error(`直连转发清理失败：${(error as Error).message}\n核对转发后可手动运行 tailscale ${serveArgs(address, 'off').join(' ')}`);
  }
}

async function waitForCertificate(network: DirectNetwork, url: URL, ip: string): Promise<void> {
  const deadline = network.now() + CERTIFICATE_TIMEOUT_MS;
  while (network.now() < deadline) {
    try {
      await network.probe(url, ip, Math.min(RETRY_MS, Math.ceil(deadline - network.now())));
      return;
    } catch (error) {
      if (!['ECONNRESET', 'ETIMEDOUT', 'ABORT_ERR'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw new Error('直连 HTTPS 检查失败：' + (error as Error).message);
      const pause = Math.min(RETRY_MS, deadline - network.now());
      if (pause > 0) await network.sleep(pause);
    }
  }
  throw new Error(`证书还没签下来：稍后再运行一次 ${CLI} direct on`);
}

async function tellDirectEnabled(ctx: AdminContext, address: URL, network: DirectNetwork, alreadyEnabled: boolean): Promise<void> {
  ctx.io.out(`已开启直连：${address.href}\n`);
  if (!alreadyEnabled)
    ctx.io.out('已配对的设备下次打开托管 Web 时会自动试一次直连。试过没通的设备可以在「连接」页里手动切换。\n');
  let problem: string;
  try {
    const ip = await network.lookup(address.hostname);
    if (inTailnet(ip)) return;
    problem = `系统把 ts.net 的名字解析成了 ${ip}`;
  } catch (error) {
    problem = '系统无法解析 ts.net 名字（' + (error as Error).message + '）';
  }
  ctx.io.err(`这台 Mac 上的浏览器直连可能失败：${problem}。处理办法见部署说明「Tailscale 直连」。\n`);
}

async function directOn(ctx: AdminContext, network: DirectNetwork): Promise<void> {
  const relay = relayStatus(ctx, 12_000);
  if ('error' in relay) throw new Error('读取中转状态失败：' + relay.error);
  if (relay.stale) throw new Error(START_SERVER);
  if (relay.membership === 'unjoined' || !relay.hostId)
    throw new Error(`直连要用加入中转时登记的主机身份，设备也要先经中转配对：先运行 ${CLI} relay join`);

  const run = tailscaleCommand(ctx);
  const tailscale = tailscaleStatus(run);
  const name = machineName(tailscale);
  const ip = tailscale.Self?.TailscaleIPs?.[0];
  if (tailscale.BackendState !== 'Running' || !name || !ip || !isIP(ip))
    throw new Error('Tailscale 没有登录（或没在运行）：先在 Tailscale 里登录');
  if (!tailscale.CertDomains?.length)
    throw new Error('这个 tailnet 还没开 HTTPS 证书：在 Tailscale 后台的 DNS 页打开「HTTPS Certificates」后再运行一次');

  const url = tailscaleAddress(`wss://${name}/vibench/${relay.hostId.slice(3, 11)}`);
  if (!url) throw new Error('直连地址的 Tailscale 主机名或挂载路径无效');
  const port = settings(readConfig(ctx.paths.config).config).server.directPort;
  const target = `http://127.0.0.1:${port}`;
  const current = directStatus(ctx);
  if (current.stale) throw new Error(START_SERVER);
  if (current.port !== port)
    throw new Error(`Server 还没有使用配置中的直连端口 ${port}：${RESTART_SERVER}`);

  const config = serveConfig(run);
  checkServePort(config, url);
  checkMount(config, url);
  const existing = handlers(config, url)?.[url.pathname];
  const existingTarget = localTarget(existing);
  if (existing && existingTarget !== target) {
    if (!existingTarget || current.url !== url.href)
      throw new Error(`Tailscale Serve 里 ${url.pathname} 已经指向 ${describeHandler(existing)}，没有覆盖`);
    removeForward(run, url, existingTarget);
  }
  const alreadyEnabled = existingTarget === target && current.url === url.href && current.listening;
  if (!alreadyEnabled) await enableDirect(ctx, network, run, url, ip, port, target, existingTarget !== target);
  await tellDirectEnabled(ctx, url, network, alreadyEnabled);
}

function tailscaleAddress(raw: string | null | undefined): URL | undefined {
  if (raw && DIRECT_URL.test(raw)) return new URL(raw);
}

function checkMount(config: ServeConfig, url: URL): void {
  // A Serve directory can occupy the same mount with a trailing slash, and a foreground handler is not ours.
  const equivalent = handlers(config, url)?.[url.pathname + '/'];
  const foreground = Object.values(config.Foreground ?? {}).map((entry) => handlers(entry, url))
    .find((entries) => entries?.[url.pathname] || entries?.[url.pathname + '/']);
  const conflict = equivalent ?? foreground?.[url.pathname] ?? foreground?.[url.pathname + '/'];
  if (conflict)
    throw new Error(`Tailscale Serve 里 ${url.pathname} 已经指向 ${describeHandler(conflict)}，没有覆盖`);
}

async function enableDirect(
  ctx: AdminContext, network: DirectNetwork, run: TailscaleCommand, url: URL, ip: string,
  port: number, target: string, add: boolean,
): Promise<void> {
  try {
    if (add) run(serveArgs(url, target), '加转发');
    await waitForCertificate(network, url, ip);
    const config = serveConfig(run);
    checkServePort(config, url);
    checkMount(config, url);
    if (localTarget(handlers(config, url)?.[url.pathname]) !== target)
      throw new Error(`等待证书时 Tailscale 转发已改变，请重新运行 ${CLI} direct on`);
    setDirect(ctx, url, port);
  } catch (error) {
    if (add) {
      try {
        removeForward(run, url, target);
      } catch (cleanupError) {
        ctx.io.err(`撤掉这次添加的转发失败：${(cleanupError as Error).message}\n` +
          `核对转发后可手动运行 tailscale ${serveArgs(url, 'off').join(' ')}\n`);
      }
    }
    throw error;
  }
}

function showForward(ctx: AdminContext, address: URL, port: number): string {
  try {
    const config = serveConfig(tailscaleCommand(ctx));
    checkServePort(config, address);
    const handler = handlers(config, address)?.[address.pathname];
    if (!handler) return `已丢失，请重新运行 ${CLI} direct on`;
    if (localTarget(handler) !== `http://127.0.0.1:${port}`)
      return `指向 ${describeHandler(handler)}，应指向 127.0.0.1:${port}，请检查后重新运行 ${CLI} direct on`;
    return '在';
  } catch (error) {
    return '无法确认（' + (error as Error).message + '）';
  }
}

function showDirectStatus(ctx: AdminContext, status: DirectStatus): void {
  const port = status.port ?? settings(readConfig(ctx.paths.config).config).server.directPort;
  ctx.io.out(`直连：${status.enabled ? '已开启' : '未开启'}${status.stale ? '（Server 未运行，从文件读取）' : ''}\n`);
  if (status.url) ctx.io.out(`地址：${status.url}\n`);
  ctx.io.out(`端口 ${port}：${status.listening ? '正在监听' : '未监听'}\n直连设备：${status.devices}\n`);
  if (status.error) ctx.io.out(`Server：${status.error}\n`);
  const address = tailscaleAddress(status.url);
  const forward = address ? showForward(ctx, address, port) : status.url ? '本机测试地址' : '无直连地址';
  ctx.io.out(`转发：${forward}\n`);
}

export async function directCommand(ctx: AdminContext, action: string | undefined, network = realNetwork): Promise<void> {
  if (action === 'on') return directOn(ctx, network);
  if (action !== 'status' && action !== 'off') throw new Error(`用法：${CLI} direct on | off | status`);
  const status = directStatus(ctx);
  if (action === 'status') return showDirectStatus(ctx, status);
  const ran = serverScript(ctx, 'direct', ['clear'], { timeoutMs: 12_000 });
  if (ran.code !== 0) throw new Error('关闭 Server 的直连入口失败：' + scriptFailure(ran));
  const address = tailscaleAddress(status.url);
  if (address) cleanupForward(ctx, address);
  ctx.io.out('已关闭直连。\n');
}

/** Let the current release own membership. Clean up Serve only after that release reports success. */
export function leaveWithDirectCleanup(ctx: AdminContext, leave: () => void): void {
  let address: string | null | undefined;
  let statusError: unknown;
  if (!existsSync(join(ctx.paths.current, 'node'))) {
    try {
      address = directStatus(ctx, true)?.url;
    } catch (error) {
      statusError = error;
    }
  }
  leave();
  if (statusError) ctx.io.err(`已离开中转，${(statusError as Error).message}，请用 tailscale serve status 检查旧转发。\n`);
  if (!address) return;
  try {
    const url = tailscaleAddress(address);
    if (url) cleanupForward(ctx, url);
  } catch (error) {
    ctx.io.err(`已离开中转，${(error as Error).message}\n`);
  }
}
