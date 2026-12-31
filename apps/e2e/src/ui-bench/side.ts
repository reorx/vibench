// One side of a bench: a checkout's own Server on its own copy of the data, and its production page. The local side is
// the page the Server serves; the relay side is the hosted page, over a real relay with a delay added. Neither has a
// Dispatcher, asks for updates or sends anything out, and what they leave is in their run's directory, which goes.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext } from 'playwright';
import { DEVICE_RATE_RAISED, HostedHarness } from '../hosted/harness.ts';
import { type Child, E2E_DIR, Run, childEnv } from '../run.ts';
import { freePort, startServer } from '../server.ts';
import { sleep } from '../wait.ts';
import { cloneDatabase } from './data.ts';
import type { Place } from './measure.ts';
import { type Conditions, type Request, SHOWN, prepare } from './page.ts';
import { type SlowLink, slowLink } from './slow-link.ts';

export const REPO = resolve(E2E_DIR, '..', '..');

export interface Side {
  /** Its pages under these conditions: a desktop's and a phone's can be measured on one Server. */
  place(conditions: Conditions): Promise<Place>;
  close(): Promise<void>;
}

/** What every Server of a bench runs with. */
function quietServer(root: string): Record<string, string> {
  return {
    VIBENCH_HOME: join(root, 'vibench-home'),
    VIBENCH_UPDATE_CHECK: 'false',
    VIBENCH_MIGRATION_BACKUP: 'off',
    VIBENCH_AUTO_RESUME: 'false',
  };
}

/** A run whose directory holds the user's data: nothing of it is kept, also when this process is killed. */
export function privateRun(): Run {
  return new Run({ prefix: 'vibench-ui-bench-', keepNothing: true });
}

/** A directory is taken as it is; anything else is a commit, taken out of git with its dependencies installed. */
export async function checkoutOf(run: Run, asked: string): Promise<string> {
  if (existsSync(join(asked, 'apps', 'web', 'package.json'))) return resolve(asked);
  const commit = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${asked}^{commit}`], {
    cwd: REPO,
    encoding: 'utf8',
  }).stdout.trim();
  if (!commit) throw new Error(`${asked} 既不是 Vibench 的目录，也不是这个仓库里的提交`);
  const directory = join(run.root, 'other');
  mkdirSync(directory);
  const take = `git -C "$1" archive "$2" -- . ':!kb' ':!landing-design' | tar -x -C "$3"`;
  await finish(run.spawn('checkout', '/bin/sh', ['-c', take, 'sh', REPO, commit, directory], childEnv({})));
  // Its mise.toml is this repository's.
  const env = childEnv({ MISE_TRUSTED_CONFIG_PATHS: directory });
  await finish(run.spawn('install', 'pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], env, directory));
  return directory;
}

/** `pnpm build` of a checkout, into the run's directory: its own dist/ stays as it is. */
export async function buildWeb(run: Run, checkout: string, name: string, profiling = false): Promise<string> {
  const out = join(run.root, name);
  const web = join(checkout, 'apps', 'web');
  const vite = join(web, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(vite)) throw new Error(`${checkout} 里没有装依赖，先在那里运行 pnpm install`);
  const args = profiling
    ? [join(import.meta.dirname, 'profile.ts'), out]
    : [vite, 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'];
  await finish(run.spawn(name, process.execPath, args, childEnv({}), web));
  return out;
}

async function finish(child: Child): Promise<void> {
  const { code } = await child.exited;
  if (code !== 0) throw new Error(`${child.name} 失败了：\n${child.output().slice(-4000)}`);
}

/** The page as this Mac's Server serves it. */
export async function localSide(
  browser: Browser,
  { checkout, dist, data }: { checkout: string; dist: string; data: string },
): Promise<Side> {
  const run = privateRun();
  try {
    await cloneDatabase(data, join(run.root, 'server.sqlite'));
    const port = await freePort();
    const server = await startServer(
      run,
      'bench',
      undefined,
      { ...quietServer(run.root), VIBENCH_WEB_PORT: String(port), VIBENCH_WEB_DIST: dist },
      join(checkout, 'apps', 'server'),
    );
    const origin = `http://127.0.0.1:${port}`;
    const cookies = await logIn(browser, origin, server);
    const links: SlowLink[] = [];
    return {
      place: async (conditions) => {
        const link = conditions.link && (await slowLink(port, conditions.link));
        if (link) links.push(link);
        return {
          conditions,
          origin,
          hinder: (on) => {
            if (link) link.slow = on;
          },
          context: async () => {
            const context = await browser.newContext({
              ...contextOptions(conditions),
              // Browsers do not use a proxy for this Mac's own addresses unless told to.
              ...(link && { proxy: { server: link.url, bypass: '<-loopback>' } }),
            });
            await prepare(context);
            await context.addCookies(cookies);
            return context;
          },
        };
      },
      close: async () => {
        await Promise.all(links.map((link) => link.close()));
        await end(run);
      },
    };
  } catch (error) {
    await end(run);
    throw error;
  }
}

async function end(run: Run): Promise<void> {
  const { remaining } = await run.stopAll();
  run.remove();
  if (remaining.length) throw new Error(`这些进程没有停掉：${remaining.map(({ pid }) => pid).join(' ')}`);
}

function contextOptions({ viewport, isMobile, hasTouch }: Conditions) {
  return { viewport, isMobile, hasTouch };
}

/** Through the login page, as a user does, so that any version of the API will do. */
async function logIn(browser: Browser, origin: string, user: { username: string; password: string }) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/login`);
    await page.locator('#username').fill(user.username);
    await page.locator('#password').fill(user.password);
    await page.locator('button[type=submit]').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
    return await context.cookies();
  } finally {
    await context.close();
  }
}

/** The hosted page over a relay, the conditions' delay one way between it and its host. */
export async function relaySide(
  browser: Browser,
  { checkout, data }: { checkout: string; data: string },
): Promise<Side> {
  const run = privateRun();
  let harness: HostedHarness | undefined;
  const close = async () => {
    await harness?.close();
    await end(run);
  };
  try {
    const database = join(run.root, 'for-the-host.sqlite');
    await cloneDatabase(data, database);
    harness = await HostedHarness.start({
      checkout,
      database,
      serverEnv: quietServer(run.root),
      keepNothing: true,
      relayLimits: DEVICE_RATE_RAISED,
    });
    const { proxy, tunnel } = harness;
    const session = await harness.enrol();
    const log = () => tunnel.server.child.output();
    let logged = 0;
    const received = () => proxy.frames.filter(({ role, direction }) => role === 'device' && direction === 'down');
    let frames = 0;
    let changed = 0;
    // The page's network is the proxy's frames: another one since the last look is activity.
    const lastActivity = () => {
      if (proxy.frames.length !== frames) [frames, changed] = [proxy.frames.length, Date.now()];
      return changed;
    };
    const { origin } = harness;
    const tunnelled: Place['tunnel'] = {
      mark: () => {
        logged = log().length;
        proxy.frames.length = 0;
      },
      requests: () => tunnelRequests(log().slice(logged)),
      bytes: () => received().reduce((total, { bytes }) => total + bytes.length, 0),
      lastActivity,
    };
    const place = async (conditions: Conditions): Promise<Place> => ({
      conditions,
      origin,
      hinder: (on) => {
        proxy.delayMs = on ? (conditions.link?.delayMs ?? 0) : 0;
      },
      context: () => hostedContext(harness!, browser, conditions, session),
      tunnel: tunnelled,
    });
    return { place, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * The API requests in a Server's log that came through the tunnel. It writes a line once each has been answered, so a
 * push channel's is about the page before.
 */
export function tunnelRequests(log: string): Request[] {
  const lines = log.split('\n').filter((line) => line.startsWith('{') && line.includes('"message":"tunnel"'));
  return lines
    .flatMap((line): Request[] => {
      const { ts, access, bytes } = JSON.parse(line) as { ts: string; access: string; bytes: number };
      const [, method, path, status, took] = /^(\S+) (\S+) (\S+) (\d+)ms$/.exec(access) ?? [];
      if (!path?.startsWith('/api/') || path === '/api/stream') return [];
      const end = Date.parse(ts);
      const at = end - Number(took);
      return [{ method: method!, path, status: Number(status) || 0, at, firstByte: null, end, body: 0, wire: bytes }];
    })
    .sort((a, b) => a.at - b.at);
}

/** Paired and logged in, with the page's files kept by its service worker, as on a phone that has used it. */
async function hostedContext(
  harness: HostedHarness,
  browser: Browser,
  conditions: Conditions,
  session: Awaited<ReturnType<HostedHarness['enrol']>>,
): Promise<BrowserContext> {
  const context = await browser.newContext(contextOptions(conditions));
  await prepare(context);
  const { page } = await harness.open({ context, session });
  await page.evaluate((shown) => window.bench.until(shown, 0), SHOWN.home);
  await page.evaluate(async () => void (await navigator.serviceWorker.ready));
  await sleep(500);
  await page.close();
  return context;
}
