// Undoing an upgrade or a rollback that was cut short without anyone running a command
// (kb/plans/2026-12-23-in-app-update/transaction.md T7, T9): underway.ts sees that it is needed, this has the updater do it
// (updater.ts), or, where launchd or the old version does not have one, `vibench upgrade --recover` in a process of its own. Whether there is anything to undo is for that process to
// decide, once it has the lock (upgrade.ts recover).
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import type { AdminContext } from './context.ts';
import { deviceStorePath } from './device-store.ts';
import type { ServiceName } from './launchd.ts';
import { readBuild } from './manifest.ts';
import { dbTools } from './node-admin.ts';
import { linkedVersion, readMarker, withLock, writeMarker } from './state.ts';
import type { Recovery } from './underway.ts';

type Host = Pick<AdminContext, 'home' | 'osHome' | 'paths' | 'env' | 'runtime'>;

/**
 * Why the current version's `service` must not be started on the data as a failed recovery left it: a Server does not
 * know that its database is newer than itself, and one that finds none makes an empty one. The Dispatcher looks at its
 * store itself, but not whether there should be one.
 */
export function startProblem(host: Host, service: ServiceName): string | undefined {
  const { paths } = host;
  const marker = readMarker(paths);
  if (service === 'dispatcher') {
    const store = deviceStorePath(host);
    const had = marker?.deviceStores?.some((copy) => copy.path === store && copy.migrations !== 0);
    return store && had && !existsSync(store) ? `会话数据 ${store} 不见了，没有启动 Dispatcher` : undefined;
  }
  if (!existsSync(paths.database)) return marker?.snapshot ? `库 ${paths.database} 不见了，没有启动 Server` : undefined;
  const known = readBuild(paths.build).migrations;
  const applied = dbTools(host, paths.current).migrations(paths.database);
  return known !== undefined && applied > known
    ? `库有 ${applied} 条迁移，现在的版本 ${linkedVersion(paths.current)} 只认识 ${known} 条，没有启动 Server`
    : undefined;
}

/** VIBENCH_LAUNCHCTL: set for a host in a temporary HOME, whose recovery must not go to the real launchd either. */
const ENV = ['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'VIBENCH_HOME', 'VIBENCH_LAUNCHCTL'];

/** `inBackground` is updater.ts recoverInBackground: false when it could not be left to the updater. */
export function realRecovery(host: Host, inBackground: () => Promise<boolean>): Recovery {
  const { paths } = host;
  return {
    begin: async () => {
      if (await inBackground().catch(() => false)) return;
      mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
      const log = openSync(join(paths.logs, 'recover.log'), 'a', 0o600);
      try {
        const child = Bun.spawn([...host.runtime.binary(join(paths.bin, 'vibench')), 'upgrade', '--recover'], {
          cwd: host.home,
          env: Object.fromEntries(Object.entries(host.env).filter(([name, value]) => value && ENV.includes(name))),
          // A process group of its own: launchd ends the one of a service it stops.
          detached: true,
          stdin: 'ignore',
          stdout: log,
          stderr: log,
        });
        child.unref();
      } finally {
        closeSync(log);
      }
    },
    giveUp: (reason) =>
      withLock(paths, async () => {
        const marker = readMarker(paths);
        if (!marker || marker.recovery?.failedAt) return;
        const attempts = marker.recovery?.attempts ?? 0;
        writeMarker(paths, { ...marker, recovery: { attempts, failedAt: new Date().toISOString(), reason } });
      }),
    problem: (service) => startProblem(host, service),
  };
}
