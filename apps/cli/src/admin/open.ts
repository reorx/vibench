// `vibench open`: this Mac's web page by its port, in the default browser. The port rather than the Portless name on
// purpose: it is the way in when the port is forgotten, or when the name does not answer.
import { CLI } from '../display-command.ts';
import { readConfig, settings } from './config.ts';
import type { AdminContext } from './context.ts';
import { serverHealthy } from './services.ts';

/** False over SSH, where the window would open on a screen nobody is at, and when no browser opened. */
export function openInBrowser(ctx: AdminContext, url: string): boolean {
  const remote = Boolean(ctx.env.SSH_CONNECTION || ctx.env.SSH_TTY || ctx.env.SSH_CLIENT);
  return !remote && ctx.system.run(['/usr/bin/open', url], 10_000).code === 0;
}

export async function openCommand(ctx: AdminContext): Promise<void> {
  const s = settings(readConfig(ctx.paths.config).config);
  const url = `http://127.0.0.1:${s.server.webPort}`;
  if (!(await serverHealthy(s)))
    throw new Error(
      `Vibench 的网页没有响应（${url}），没有打开浏览器。运行 ${CLI} status 看后台服务，运行 ${CLI} logs server 看报错`,
    );
  ctx.io.out(`${openInBrowser(ctx, url) ? '已经在浏览器里打开' : '在这台 Mac 的浏览器里打开'}：${url}\n`);
  // Safari keeps no Secure cookie from an http address.
  if (s.server.secureCookie)
    ctx.io.out(
      `Safari 在这个地址上登录不了，请用 Chrome${s.portless.name ? `，或打开 https://${s.portless.name}.localhost` : ''}。\n`,
    );
}
