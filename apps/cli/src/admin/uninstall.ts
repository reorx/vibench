import { CLI } from '../display-command.ts';
import { readdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import type { AdminContext } from './context.ts';
import { confirm } from './io.ts';
import { withLock } from './state.ts';
import { inspectRoot, backup, removeContents, finish, type Options } from './uninstall-root.ts';
import { inspectJobs, stopJobs, removeJobs, verifyGone } from './uninstall-services.ts';
import {
  cleanShared,
  inspectShared,
  info,
  pathLine,
  printable,
  verifyShared,
  type Shared,
} from './uninstall-shared.ts';
export { verifyCaller } from './uninstall-root.ts';
export { printable } from './uninstall-shared.ts';

const DOC = 'https://vibench.dev/docs/uninstall';
const DIRECT =
  `发现直连记录。先用 ${CLI} direct status 和 tailscale serve status 对照转发目标，仅在目标仍属于本安装时运行 ${CLI} direct off，再复查。目标变化请手动核对，勿关闭其他服务。`;
const INTERRUPTED = `检测到升级或回滚中断，先运行 ${CLI} upgrade --recover 或 ${CLI} rollback`;
const CANCEL = '没有确认，什么都没有改';
const IDENTITY =
  '主机身份也没了，手机和子设备需要重新配对。官方中转名额不会释放。这台 Mac 可以用原准入码重新加入，换一台 Mac 请联系维护者。';

export function uninstallOptions(args: string[]): Options {
  const yes = args.includes('--yes'),
    full = args.includes('--full'),
    purgeData = args.includes('--purge-data'),
    dryRun = args.includes('--dry-run');
  if (
    new Set(args).size !== args.length ||
    args.some((a) => !['--yes', '--full', '--purge-data', '--dry-run'].includes(a)) ||
    (full && (yes || purgeData)) ||
    (!full && dryRun)
  )
    throw new Error(`用法：${CLI} uninstall [--yes] 或 uninstall --purge-data --yes 或 uninstall --full [--dry-run]`);
  if (purgeData && !yes) throw new Error('--purge-data 会删掉整个目录（库、主机身份、worktree），要同时加 --yes');
  return { yes, full, purgeData, dryRun };
}

function inspect(ctx: AdminContext, opts: Options) {
  const root = inspectRoot(ctx, opts);
  const jobs = inspectJobs(ctx, root.host);
  const shared: Shared = opts.full ? inspectShared(ctx, root.host) : { items: [], notices: [] };
  return { root, jobs, shared };
}
type Plan = ReturnType<typeof inspect>;

function preview(ctx: AdminContext, { root, jobs, shared }: Plan) {
  const line = (s: string) => ctx.io.out(printable(s) + '\n');
  line('彻底卸载预览　' + (root.host ? '主机' : '独立子设备') + '　' + ctx.home);
  line('将结束这台设备上所有正在进行的会话。未提交的工作、数据和本地备份会丢失，请先把要保留的文件移出安装目录。');
  line(
    '请先在各设备撤销访问、退出客户端和解除配对。' +
      (root.host ? '删除后' + IDENTITY : '主机上的设备记录、授权和副本需另行处理。'),
  );
  for (const job of jobs) line((job.loaded ? '将停用并删除' : job.key ? '将删除' : '不存在') + '　' + job.path);
  for (const entry of root.entries)
    line('将删除　' + entry.path + (entry.link ? '（只删链接）' : entry.work ? '（有内容，未检查是否已提交）' : ''));
  line((info(ctx.paths.run) ? '将删除' : '不存在') + '　' + ctx.paths.run);
  for (const name of root.kept) line('保留未知条目　' + join(ctx.home, name));
  for (const item of shared.items) line((item.optional ? '可选，默认保留' : '将执行') + '　' + item.description);
  for (const notice of shared.notices) line(notice);
  for (const location of root.external) line('请核对　' + location + '（安装目录外的文件不会删除）');
  if (root.interrupted) line(INTERRUPTED);
  if (root.direct) line(DIRECT);
  line(
    '需手动核对　用 portless list 和 tailscale serve status 检查专用别名和转发，避免端口复用后其他服务可达。离线时请稍后复查。',
  );
  line(
    '请另查系统设置 → 隐私与安全性、旧设备凭据 ~/.config/vibench/dispatcher.toml、各设备和浏览器的站点数据、通行密钥及其他 SSH 授权。',
  );
  line('项目、Git 分支和登记、外部工作目录、Agent 登录、系统历史及外部备份请自行处理。本操作不保证磁盘安全擦除。');
  line(DOC);
}

async function choose(ctx: AdminContext, plan: Plan, opts: Options) {
  const { io } = ctx;
  const selected = new Set<string>();
  if (opts.full) {
    if (!io.tty) throw new Error(`彻底卸载必须在交互终端确认。仅查看请运行 ${CLI} uninstall --full --dry-run`);
    for (const item of plan.shared.items) {
      if (!item.optional || (await confirm(io, printable(item.description) + '？'))) selected.add(item.path);
    }
    if ((await io.ask('输入 uninstall 确认彻底卸载，其他输入取消：')) !== 'uninstall') throw new Error(CANCEL);
  } else {
    io.err(
      '将卸载 ' +
        printable(ctx.home) +
        '，结束所有正在进行的会话。' +
        (opts.purgeData ? '将删除全部数据、备份和工作目录。' : '将保留数据和身份。') +
        '\n',
    );
    if (!opts.yes && !io.interactive) throw new Error('没有终端可以确认，要继续就加 --yes');
    if (!opts.yes && !(await confirm(io, '继续吗？'))) throw new Error(CANCEL);
  }
  return selected;
}

function recheck(ctx: AdminContext, opts: Options, plan: Plan, stopped = false) {
  const current = inspect(ctx, opts);
  const jobs = stopped ? plan.jobs.map((job) => ({ ...job, loaded: false })) : plan.jobs;
  if (!isDeepStrictEqual(current, { ...plan, jobs })) throw new Error('安装、服务或共享文件有变化，请重新预览');
}

async function execute(ctx: AdminContext, opts: Options, plan: Plan, selected: Set<string>) {
  const { root, jobs, shared } = plan;
  const done = await withLock(ctx.paths, async (assertHeld) => {
    recheck(ctx, opts, plan);
    await stopJobs(ctx, jobs, root.host);
    assertHeld();
    recheck(ctx, opts, plan, true);
    ctx.io.err('本安装的后台服务已停止或未加载。\n');
    if (!opts.purgeData && !opts.full) backup(ctx);
    const completed = await cleanShared(ctx, shared, selected);
    assertHeld();
    removeJobs(ctx, jobs, root.host);
    assertHeld();
    removeContents(ctx, root);
    return completed;
  });
  finish(ctx, root, opts);
  verifyGone(ctx, jobs);
  verifyShared(done);
}

export async function uninstall(ctx: AdminContext, opts: Options): Promise<void> {
  if (opts.purgeData && !opts.yes)
    throw new Error('--purge-data 会删掉整个目录（库、主机身份、worktree），要同时加 --yes');
  const { io, home, osHome, paths } = ctx;
  let started = false;
  try {
    const plan = inspect(ctx, opts);
    if (opts.full) preview(ctx, plan);
    if (opts.dryRun) return;
    if (plan.root.interrupted) throw new Error(INTERRUPTED);
    if (plan.root.direct && opts.full) throw new Error(DIRECT);
    if (plan.root.direct) io.err(DIRECT + '\n');
    const selected = await choose(ctx, plan, opts);
    recheck(ctx, opts, plan);
    started = true;
    await execute(ctx, opts, plan, selected);
    if (!opts.full && plan.root.host)
      io.out(
        '如需重置同标识 App 的授权，请核对 tccutil reset All dev.vibench.host。\n终端配置中的 ' +
          printable(pathLine(home, osHome)) +
          ' 没有删。\n',
      );
    if ((opts.full || opts.purgeData) && plan.root.host) io.out(IDENTITY + '\n');
    io.out('已卸载。当前终端可能仍使用旧 PATH，请打开新终端核对。\n' + DOC + '\n');
  } catch (error) {
    if (started) io.err('卸载失败。已完成的步骤见上方记录，请用 launchctl print 核对未确认退出的任务。\n');
    if (info(home)?.isDirectory()) {
      io.err('当前目录 ' + printable(home) + '　' + readdirSync(home).map(printable).join('、') + '\n');
      if (started)
        io.err(
          info(paths.bin)?.isDirectory() && info(paths.cli)
            ? '请核对安装和服务，解决问题后重新预览或重试。\n'
            : '程序已移除，请按上方位置手动核对余项。\n',
        );
    }
    // Never echo parser diagnostics: Bun's TOML errors can include the offending token.
    if (error instanceof SyntaxError) throw new Error('配置或安装清单无法解析，请核对 ' + home);
    throw error;
  }
}
