import { realpathSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdminContext } from './context.ts';
import { LABELS, PROBE_LABEL, plistPath, removePlist, UPDATER_LABEL, type ServiceName } from './launchd.ts';
import { info, identity, ownedFile, printable } from './uninstall-shared.ts';

type Name = ServiceName | 'probe' | 'updater';
const labelOf = (name: Name) =>
  name === 'probe' ? PROBE_LABEL : name === 'updater' ? UPDATER_LABEL : LABELS[name];

/** versions/<version>/bin/vibench __update run … (updater.ts): it stays loaded after it is done. */
function updates(ctx: AdminContext, args: unknown): boolean {
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) return false;
  const [program, entry, verb] = args as string[];
  const [version, ...rest] = program!.startsWith(ctx.paths.versions + '/')
    ? program!.slice(ctx.paths.versions.length + 1).split('/')
    : [];
  return !!version && version !== '..' && rest.join('/') === 'bin/vibench' && entry === '__update' && verb === 'run';
}

function inspect(ctx: AdminContext, name: Name, host: boolean) {
  const label = labelOf(name);
  const path = name === 'updater' ? join(ctx.paths.run, 'updater.plist') : plistPath(ctx.osHome, label);
  const printed = ctx.launchctl.print(label);
  const stat = info(path);
  const refuse = () => new Error('无法确认任务归属，请核对 launchctl print 和 ' + path);
  if (printed && name === 'probe') throw new Error('权限探测任务仍在运行，请等待结束后重试');
  if (!stat) {
    if (printed) throw refuse();
    return { name, path, loaded: false, key: '' };
  }
  if (!ownedFile(stat) || realpathSync.native(path) !== path) throw refuse();
  const result = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', path], { stderr: 'ignore' });
  if (result.exitCode !== 0) throw refuse();
  const plist = JSON.parse(result.stdout.toString());
  const app = join(ctx.paths.app, 'Contents/MacOS/Vibench');
  const args = plist?.ProgramArguments;
  const same = (expected: string[]) => JSON.stringify(args) === JSON.stringify(expected);
  const valid =
    name === 'probe'
      ? same([app, 'permission-probe'])
      : name === 'updater'
        ? updates(ctx, args)
        : !host
        ? same([ctx.paths.dispatcherBin])
        : same([ctx.paths.cli, 'service-run', name]) || (name === 'dispatcher' && same([app, 'dispatcher']));
  const env = plist?.EnvironmentVariables;
  if (
    !valid ||
    plist.Label !== label ||
    plist.Program !== undefined ||
    env?.HOME !== ctx.osHome ||
    (env.VIBENCH_HOME ?? join(ctx.osHome, '.vibench')) !== ctx.home ||
    (host && plist.WorkingDirectory !== ctx.home)
  )
    throw refuse();
  if (
    printed &&
    (printed.path !== path ||
      printed.program !== args[0] ||
      !same(printed.args ?? []) ||
      printed.osHome !== ctx.osHome ||
      printed.root !== env.VIBENCH_HOME)
  )
    throw refuse();
  const key = identity(stat) + '/' + Bun.hash(readFileSync(path)).toString();
  return { name, path, loaded: !!printed, key };
}

export function inspectJobs(ctx: AdminContext, host: boolean) {
  // The updater first: it would start the services again.
  const names: Name[] = host ? ['updater', 'dispatcher', 'server', 'probe'] : ['dispatcher'];
  const jobs = names.map((name) => inspect(ctx, name, host));
  if (!host && !jobs[0]?.key)
    throw new Error('独立子设备缺少安装证据，请检查 ' + plistPath(ctx.osHome, LABELS.dispatcher) + ' 或重新安装');
  return jobs;
}

type Jobs = ReturnType<typeof inspectJobs>;
function verify(ctx: AdminContext, job: Jobs[number], host: boolean, loaded: boolean) {
  const now = inspect(ctx, job.name, host);
  if (now.key !== job.key || now.loaded !== loaded) throw new Error('服务状态或文件有变化，请重新预览 ' + job.path);
}

// Keep the plist until selected shared actions succeed. An independent device needs it as evidence on retry.
export async function stopJobs(ctx: AdminContext, jobs: Jobs, host: boolean) {
  for (const job of jobs) {
    if (!job.loaded || job.name === 'probe') continue;
    verify(ctx, job, host, true);
    ctx.io.out('等待退出　' + labelOf(job.name) + '\n');
    if (job.name !== 'updater') await ctx.services.stop(job.name);
    else if (!(await ctx.launchctl.stop(UPDATER_LABEL)).gone) throw new Error('更新程序停不下来，请稍后重试');
    verify(ctx, job, host, false);
    ctx.io.out('已停止　' + labelOf(job.name) + '\n');
  }
}

export function removeJobs(ctx: AdminContext, jobs: Jobs, host: boolean) {
  for (const job of jobs) {
    verify(ctx, job, host, false);
    if (!job.key) continue;
    // The standalone installer only bootstraps. A persistent disable would break the next install.
    if (host && (job.name === 'server' || job.name === 'dispatcher')) ctx.launchctl.disable(labelOf(job.name));
    verify(ctx, job, host, false);
    removePlist(job.path);
    ctx.io.out('已删除　' + printable(job.path) + '\n');
  }
  verifyGone(ctx, jobs);
}

export function verifyGone(ctx: AdminContext, jobs: Jobs) {
  for (const job of jobs)
    if (info(job.path) || ctx.launchctl.print(labelOf(job.name)))
      throw new Error('仍有任务或自启文件，请手动核对 ' + job.path);
}
