import {
  constants,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { AdminContext } from './context.ts';
import type { HomeSources } from './home.ts';
import { parseRelease, parseBuild, PLATFORM } from './package.ts';
import { identity, info, ownedFile, printable } from './uninstall-shared.ts';
import { stamp } from './upgrade.ts';

const PROGRAMS = ['run', 'config.toml', 'Vibench.app', 'previous', 'versions', 'current', 'bin'];
const DATA = [
  'worktrees',
  'issues',
  'coordinators',
  'attachments',
  'agy-agents',
  'agy',
  'ssh-gate',
  'ssh',
  'dispatcher',
  'logs',
  'backups',
  'relay',
  'data',
  'dispatcher.toml',
];
const WORK = new Set(['worktrees', 'issues', 'coordinators', 'agy-agents']);
const broad = new Set([
  'Desktop',
  'Documents',
  'Downloads',
  'Library',
  'Applications',
  'Pictures',
  'Music',
  'Movies',
  'Public',
  '.ssh',
  '.config',
  '.agents',
  'bin',
  'Code',
  'Projects',
  'Developer',
  'src',
  '.local',
  '.vibench.dev',
]);

export function verifyCaller(sources: HomeSources, root: string) {
  if (!sources.compiled || realpathSync.native(sources.execPath) !== join(root, 'bin/vibench'))
    throw new Error('请用安装根目录里的 bin/vibench 卸载，不能从源码或其他副本卸载 ' + root);
  // Bun's homedir() and userInfo() both trust HOME. Only the isolated launchctl harness uses a synthetic HOME.
  const account = Bun.spawnSync(['/usr/bin/id', '-P']).stdout.toString().split(':')[8];
  const sandbox =
    sources.env.VIBENCH_LAUNCHCTL?.startsWith(sources.osHome + '/') &&
    sources.osHome !== account &&
    !root.startsWith(account + '/.vibench/') &&
    root !== account + '/.vibench' &&
    root.startsWith(sources.osHome + '/') &&
    sources.env.FAKE_TOOL_STATE?.startsWith(sources.osHome + '/');
  if (
    !account ||
    (!sandbox && account !== sources.osHome) ||
    root === account ||
    account.startsWith(root + '/') ||
    root.startsWith(join(account, '.vibench.dev') + '/') ||
    process.getuid!() !== process.geteuid!()
  )
    throw new Error('请在安装账号的原始 HOME 下运行，不能从开发目录卸载 ' + root);
  for (const link of [
    join(sources.osHome, '.vibench'),
    sources.env.VIBENCH_HOME?.replace(/^~\//, sources.osHome + '/'),
  ]) {
    if (link && info(link)?.isSymbolicLink() && realpathSync.native(link) === root)
      throw new Error('安装根为软链接，拒绝递归删除，请核对 ' + link + ' → ' + root);
  }
}

function requireDirectory(path: string) {
  const stat = info(path);
  if (!stat?.isDirectory() || stat.uid !== process.getuid!() || realpathSync.native(path) !== path)
    throw new Error(
      '无法确认安装目录归属或路径含链接 ' + path + (stat?.isSymbolicLink() ? ' → ' + readlinkSync(path) : ''),
    );
  return stat;
}

function file(path: string) {
  const stat = info(path);
  if (!stat || !ownedFile(stat)) throw new Error('安装文件缺失、归属不明或为链接，请重新安装后再试 ' + path);
  return stat;
}

function checkHost(ctx: AdminContext) {
  const { paths } = ctx;
  if (!info(paths.current)?.isSymbolicLink()) throw new Error('安装不完整，请重新安装后再试 ' + paths.current);
  requireDirectory(paths.versions);
  const link = readlinkSync(paths.current);
  const version = basename(link);
  const dir = join(paths.versions, version);
  if (link !== 'versions/' + version || dirname(dir) !== paths.versions)
    throw new Error('安装版本链接异常 ' + paths.current);
  requireDirectory(dir);
  const releasePath = join(dir, 'release.json'),
    buildPath = join(dir, 'build.json');
  file(releasePath);
  file(buildPath);
  const release = parseRelease(readFileSync(releasePath, 'utf8'));
  const build = parseBuild(readFileSync(buildPath, 'utf8'));
  if (
    release.version !== version ||
    release.build !== build.build ||
    release.contentId !== build.contentId ||
    build.platform !== PLATFORM ||
    !build.files['bin/vibench'] ||
    !build.files['bin/vibench-dispatcher']
  )
    throw new Error('安装清单不匹配，请重新安装后再试 ' + dir);
  return release.contentId;
}

export interface Options {
  yes: boolean;
  purgeData: boolean;
  full?: boolean;
  dryRun?: boolean;
}

export function inspectRoot(ctx: AdminContext, opts: Options) {
  const { paths, home, osHome } = ctx;
  const root = requireDirectory(home);
  requireDirectory(osHome);
  if (
    home === '/' ||
    home === osHome ||
    osHome.startsWith(home + '/') ||
    dirname(home) === '/' ||
    broad.has(basename(home)) ||
    home.includes('/versions/') ||
    info(join(home, '.git')) ||
    info(join(home, 'build.json')) ||
    info(join(home, 'release.json')) ||
    !info(paths.bin) ||
    printable(home) !== home
  )
    throw new Error(home + ' 不像 Vibench 的目录，请核对安装位置。不会删除任何文件');
  requireDirectory(paths.bin);
  const binaries = [paths.cli, paths.dispatcherBin].map((path) => {
    const stat = file(path);
    if (!(stat.mode & 0o111)) throw new Error('不是可执行的安装文件 ' + path);
    return identity(stat);
  });
  const host = !!(
    info(paths.current) ||
    info(paths.versions) ||
    info(paths.config) ||
    info(paths.data) ||
    info(paths.app)
  );
  const contentId = host ? checkHost(ctx) : undefined;
  if (info(paths.run)) {
    if (requireDirectory(paths.run).dev !== root.dev) throw new Error('请先卸载挂载点 ' + paths.run);
    if (info(paths.lock)) file(paths.lock);
  }
  const interrupted = !!info(paths.upgrade);
  const direct = !!(info(paths.relay)?.isDirectory() && info(join(paths.relay, 'direct.json')));
  if (!opts.full && !opts.purgeData && info(paths.config)) {
    file(paths.config);
    if (info(paths.backups) && requireDirectory(paths.backups).dev !== root.dev)
      throw new Error('请先卸载挂载点 ' + paths.backups);
  }
  const external: string[] = [];
  const config = info(paths.dispatcherToml);
  if ((!host || opts.full) && config && ownedFile(config)) {
    const values = Bun.TOML.parse(readFileSync(paths.dispatcherToml, 'utf8')) as Record<string, unknown>;
    if (
      !host &&
      ['server_url', 'dispatcher_id', 'token'].some((key) => typeof values[key] !== 'string' || !values[key])
    )
      throw new Error('子设备安装不完整，请核对 ' + paths.dispatcherToml);
    for (const key of ['state_dir', 'worktree_root', 'attachment_root']) {
      const value = values[key];
      if (typeof value === 'string') external.push(key + ' = ' + value);
    }
  } else if (!host) throw new Error('无法确认独立子设备安装，请核对 ' + paths.dispatcherToml);
  else external.push('无法读取 ' + paths.dispatcherToml + '，请核对自定义存储位置');
  const names = readdirSync(home).sort();
  const known = opts.full || opts.purgeData ? [...DATA, ...PROGRAMS] : PROGRAMS;
  const kept = names.filter((name) => !known.includes(name));
  if (opts.purgeData && kept.length)
    throw new Error('请先移出未知条目 ' + kept.map((name) => join(home, name)).join('、'));
  const entries = known
    .filter((name) => name !== 'run' && names.includes(name))
    .map((name) => {
      const path = join(home, name),
        s = info(path)!;
      if (s.dev !== root.dev) throw new Error('请先卸载挂载点 ' + path);
      const work = WORK.has(name) && s.isDirectory() && readdirSync(path).length > 0;
      return { name, path, key: identity(s), work, link: s.isSymbolicLink() };
    });
  return {
    host,
    key: identity(root),
    dev: root.dev,
    binaries,
    contentId,
    entries,
    kept,
    external,
    direct,
    interrupted,
  };
}

export type Installation = ReturnType<typeof inspectRoot>;

export function backup(ctx: AdminContext) {
  const { paths } = ctx;
  if (!info(paths.config)) return;
  file(paths.config);
  if (!info(paths.backups)) mkdirSync(paths.backups, { mode: 0o700 });
  requireDirectory(paths.backups);
  const dir = join(paths.backups, 'uninstall-' + stamp());
  mkdirSync(dir, { mode: 0o700 });
  const saved = join(dir, 'config.toml');
  copyFileSync(paths.config, saved, constants.COPYFILE_EXCL);
  ctx.io.out(
    `已备份　${printable(saved)}（含密钥）。重装后先放回 ${printable(paths.config)}，再运行 vibench setup。\n`,
  );
}

// Walk one device only. Never enter a directory via a symlink, including a nested worktree or backup.
function remove(path: string, dev: number, key?: string) {
  const s = info(path);
  if (!s) return;
  if (s.dev !== dev || (key && identity(s) !== key)) throw new Error('遇到挂载点或目录有变化 ' + path);
  if (!s.isDirectory()) return unlinkSync(path);
  for (const entry of readdirSync(path)) remove(join(path, entry), dev);
  rmdirSync(path);
}

export function removeContents(ctx: AdminContext, plan: Installation) {
  const { paths, home, io } = ctx;
  if (identity(requireDirectory(home)) !== plan.key) throw new Error('安装目录有变化 ' + home);
  if (requireDirectory(paths.run).dev !== plan.dev || info(paths.upgrade))
    throw new Error('运行目录有变化，请核对 ' + paths.run);
  for (const name of readdirSync(paths.run)) if (name !== 'vibench.lock') remove(join(paths.run, name), plan.dev);
  for (const entry of plan.entries) {
    remove(entry.path, plan.dev, entry.key);
    io.out('已删除　' + printable(entry.path) + '\n');
  }
}

export function finish(ctx: AdminContext, plan: Installation, opts: Options) {
  const { home, io, paths } = ctx;
  if (identity(requireDirectory(home)) !== plan.key) throw new Error('安装目录有变化 ' + home);
  rmdirSync(paths.run);
  io.out('已删除　' + printable(paths.run) + '\n');
  const left = readdirSync(home);
  if (left.some((name) => !plan.kept.includes(name) && !(name === 'backups' && !opts.purgeData && !opts.full)))
    throw new Error('仍有未清理的条目 ' + home);
  if (!left.length && (opts.purgeData || opts.full)) {
    rmdirSync(home);
    if (info(home)) throw new Error('安装目录仍在 ' + home);
    io.out('已删除　' + printable(home) + '\n');
  } else io.out('保留了 ' + printable(home) + ' 里的 ' + (left.map(printable).join('、') || '（空目录）') + '\n');
}
