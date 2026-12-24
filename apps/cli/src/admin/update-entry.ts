// `vibench __update` (kb/plans/2026-12-23-in-app-update/updater.md P1), not for people: `start` and `cancel` are what the
// Server runs when the web asks, `get` when it looks for a new version, and answer with one line of JSON; `run` is what
// launchd runs (updater.ts). `get` takes no lock and writes nothing. From a session it is refused like every hidden entry
// (main.ts).
import { existsSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { assertHomeAllowed, resolveVibenchHome } from '@vibench/home';
import { DEVICE_PLATFORMS } from '@vibench/protocol';
import { bypassProxy } from '../client.ts';
import { isVersion } from '../version.ts';
import { realContext, type AdminContext } from './context.ts';
import { readPublic } from './download.ts';
import type { HomeSources } from './home.ts';
import { cancel, run, start, webRequest } from './updater.ts';

const USAGE = '用法：VIBENCH_HOME=… vibench __update start download|restart --expect <版本> | cancel | get release | get devices <版本> <平台> | run <download|restart> <id>';

/**
 * The home is always said: this program may be versions/<version>/bin/vibench, whose place names none (home.ts). The one it
 * is installed in is allowed, any other goes through the guard.
 */
export function updateHome({ env, osHome, execPath, compiled, production }: HomeSources): string {
  if (!env.VIBENCH_HOME) throw new Error(USAGE);
  const root = resolveVibenchHome(env, osHome);
  if (!existsSync(join(root, 'current'))) throw new Error(`这不是安装版的目录：${root} 下没有 current`);
  const installed = compiled && realpathSync.native(execPath).startsWith(realpathSync.native(root) + sep);
  assertHomeAllowed(root, installed, production);
  return root;
}

export async function updateEntry(
  args: string[],
  sources: HomeSources,
  context: (home: string) => AdminContext = (home) => realContext(home, sources.osHome, { ...sources.env }),
): Promise<void> {
  const [verb, action, ...rest] = args;
  // Whether this version has the entry at all (updater.ts recoverInBackground).
  if (verb === 'probe' && args.length === 1) return;
  const known = action === 'download' || action === 'restart';
  const asked = verb === 'start' && known && rest.length === 2 && rest[0] === '--expect' && isVersion(rest[1]!);
  const file = verb === 'get' ? publicFile(args.slice(1)) : undefined;
  if (!asked && !file && !(verb === 'run' && known && rest.length === 1) && !(verb === 'cancel' && args.length === 1))
    throw new Error(USAGE);
  const ctx = context(updateHome(sources));
  // Requests to this Mac's own services go to no proxy; what is downloaded has the proxies of ctx.env.
  bypassProxy();
  if (verb === 'run') return run(ctx, rest[0]!);
  const answer = file
    ? await readPublic(ctx, file)
    : verb === 'cancel'
      ? await cancel(ctx)
      : await start(ctx, webRequest(action as 'download' | 'restart', rest[1]!));
  ctx.io.out(`${JSON.stringify(answer)}\n`);
}

function publicFile([what, version = '', platform, ...more]: string[]): Parameters<typeof readPublic>[1] | undefined {
  if (what === 'release') return version ? undefined : 'release';
  const known = DEVICE_PLATFORMS.find((name) => name === platform);
  return what === 'devices' && isVersion(version) && known && more.length === 0 ? { version, platform: known } : undefined;
}

/** Not to sleep for want of a user while this process runs; a closed lid still does. */
export function keepAwake(): void {
  Bun.spawn(['/usr/bin/caffeinate', '-i', '-w', String(process.pid)], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  }).unref();
}
