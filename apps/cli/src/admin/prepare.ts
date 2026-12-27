// Everything about a new version that can be found out with the services running (kb/plans/2026-12-23-in-app-update/
// updater.md P3): unpack it, who signed it, whether it runs, whether there is room, and whether its migrations go through
// on a copy of the database. Nothing changes but the folder it is unpacked into (staged.ts). upgrade.ts asks again what
// may have changed since, right before it stops anything.
import { CLI } from '../display-command.ts';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { at, type AdminContext } from './context.ts';
import { canClone, deviceStoreBytes, deviceStorePath } from './device-store.ts';
import { takeDevices } from './devices.ts';
import { affectsPhone } from './download.ts';
import { dbTools } from './node-admin.ts';
import {
  checkTree,
  notesSince,
  openPackage,
  parseBuild,
  parseRelease,
  TEST_PACKAGE_VARIABLE,
  type BuildManifest,
  type PackageSource,
} from './package.ts';
import { failsAs, UpdateError } from './progress.ts';
import { checkSigners, IDENTIFIERS, SIGNER_CHANGE_VARIABLE } from './signature.ts';
import { devicesIn, packageIn, writeReadyInfo, type Staged } from './staged.ts';
import { versionDir } from './state.ts';

export interface PrepareOptions {
  /** The version installed now. */
  from: string;
  /** Installs the version that is already current again. Never past the downgrade guard. */
  force: boolean;
  /** It came from the public release, which is always signed by us and has the App. */
  downloaded: boolean;
}

const DATABASE_FILES = ['vibench.sqlite', 'vibench.sqlite-wal', 'vibench.sqlite-shm'];

/** Unpacks `source` into `root` and checks all there is to check; `root` may be left half-made, the caller removes it. */
export function prepare(ctx: AdminContext, source: PackageSource, root: string, options: PrepareOptions): Staged {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const opened = failsAs('verify', () => {
    const allowTestOnly = ctx.env[TEST_PACKAGE_VARIABLE] === '1';
    const opened = openPackage(source, packageIn(root), { allowTestOnly });
    if (opened.build.testOnly)
      ctx.io.err(
        `\n!!! 警告：${opened.release.version} 是只给测试用的坏包（testOnly，它的 Server 起不来）。因为设了 ${TEST_PACKAGE_VARIABLE}=1 才接受它，升级会失败并自动退回 ${options.from} !!!\n\n`,
      );
    if (opened.release.version === options.from && !options.force)
      throw new Error(`已经是 ${opened.release.version} 了。要重新装同一个版本，加 --force`);
    installedAlready(ctx, opened.release.version, opened.build);
    takeDevices(source, opened, devicesIn(root));
    return opened;
  });
  const { release, build } = opened;
  at(ctx, 'unpacked');
  verifyPrograms(ctx, root, options, true);
  at(ctx, 'verified');
  rehearse(ctx, root, options.from);
  at(ctx, 'rehearsed');
  const now = Date.now();
  return writeReadyInfo(root, {
    schema: 1,
    version: release.version,
    from: options.from,
    contentId: build.contentId,
    ...notesSince(release, options.from),
    affectsPhone: affectsPhone(installedBuild(ctx), build),
    downloadedAt: now,
    checkedAt: now,
  });
}

/** versions/<version> is there with this very package (e.g. going up again to a version kept since). Another one: throws. */
export function installedAlready(ctx: AdminContext, version: string, build: BuildManifest): boolean {
  const target = versionDir(ctx.paths, version);
  if (!existsSync(target)) return false;
  const existing = buildOf(target);
  if (existing.contentId !== build.contentId)
    throw new Error(`${target} 已经有另一个也叫 ${version} 的包（内容不同），不能覆盖；先删掉它或换一个版本号的包`);
  return true;
}

export function buildOf(dir: string): BuildManifest {
  return parseBuild(readFileSync(join(dir, 'build.json'), 'utf8'), join(dir, 'build.json'));
}

export function installedBuild(ctx: AdminContext): BuildManifest {
  return parseBuild(readFileSync(ctx.paths.build, 'utf8'), ctx.paths.build);
}

/** What openPackage and install.sh add to a package's files. */
const LABELS = ['release.json', 'bin/vibench.version', 'bin/vibench-dispatcher.version'];

/** The package in `root` is still the one that was checked: every file, who signed the programs. */
export function verifyAgain(ctx: AdminContext, { root, info }: Staged, options: Pick<PrepareOptions, 'downloaded'>): void {
  failsAs('damaged', () => {
    const dir = packageIn(root);
    const build = buildOf(dir);
    if (build.contentId !== info.contentId) throw new Error(`${dir} 不是检查过的那一份`);
    checkTree(dir, build, LABELS);
    installedAlready(ctx, info.version, build);
    verifyPrograms(ctx, root, { ...options, from: info.from, force: true }, false);
  });
}

/**
 * Who signed the programs, before any of them runs at all: one signed by someone else is not executed (P19,
 * signature.ts). Then the new command line says its version. `say`: what the person should know of the signatures.
 */
function verifyPrograms(ctx: AdminContext, root: string, options: PrepareOptions, say: boolean): void {
  const { paths, io } = ctx;
  const dir = packageIn(root);
  failsAs('verify', () => {
    const build = buildOf(dir);
    const version = parseRelease(readFileSync(join(dir, 'release.json'), 'utf8')).version;
    const target = versionDir(paths, version);
    const reuse = installedAlready(ctx, version, build);
    const hasApp = existsSync(join(dir, 'app'));
    if (options.downloaded) requireOurs(ctx, reuse ? [dir, target] : [dir]);
    const current = ctx.system.signature(join(paths.bin, 'vibench'));
    const inspect = (programs: string) =>
      checkSigners({
        home: ctx.home,
        version,
        current,
        incoming: Object.fromEntries(
          Object.keys(IDENTIFIERS)
            .filter((path) => path !== 'app/Vibench.app' || hasApp)
            .map((path) => [path, ctx.system.signature(join(programs, path))]),
        ),
        declared: build.signing,
        allow: ctx.env[SIGNER_CHANGE_VARIABLE] === '1',
      });
    const signers = inspect(dir);
    if (reuse) {
      // The incoming code runs the rehearsal, the retained copy is installed by switchTo.
      if (existsSync(join(target, 'app')) !== hasApp) throw new Error(`${target} 的 App 与新包不一致`);
      inspect(target);
    }
    if (say && signers.warning) io.err(signers.warning);
    if (say && signers.notice) io.err(`${signers.notice}\n`);
    const said = Bun.spawnSync([...ctx.runtime.binary(join(dir, 'bin', 'vibench')), '--version'], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: '/usr/bin:/bin', HOME: ctx.osHome },
    });
    const answer = said.stdout.toString().trim();
    if (said.exitCode !== 0 || answer !== version)
      throw new Error(`新包的 bin/vibench --version 报的是「${answer || said.stderr.toString().trim()}」，不是 ${version}`);
  });
}

/** A public release: with the App, and every program signed by our team under its identifier. */
function requireOurs(ctx: AdminContext, dirs: string[]): void {
  if (!existsSync(join(dirs[0]!, 'app/Vibench.app'))) throw new Error('稳定版缺少 Vibench.app');
  for (const dir of dirs) {
    for (const [path, id] of Object.entries(IDENTIFIERS)) {
      const requirement = `anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "YU3FMV36N2" and identifier "${id}"`;
      const verify = ['/usr/bin/codesign', '--verify', '--strict', '-R=' + requirement, join(dir, path)];
      if (ctx.system.run(verify, 15000).code !== 0) throw new Error(`${path} 签名团队或标识不符（${id}）`);
    }
  }
}

/**
 * Whether the new version can take the data there is: the package's own program runs its migrations on a copy of the
 * database (a snapshot by the current version's db-tools), removed after. The room for it all is looked at first.
 */
export function rehearse(ctx: AdminContext, root: string, from: string): void {
  const { paths } = ctx;
  if (!existsSync(paths.database)) return;
  const dir = packageIn(root);
  const build = buildOf(dir);
  const version = parseRelease(readFileSync(join(dir, 'release.json'), 'utf8')).version;
  const current = dbTools(ctx, versionDir(paths, from));
  failsAs('rehearse', () => {
    const applied = current.migrations(paths.database);
    if (build.migrations < applied)
      throw new Error(
        `${version} 比现在的库旧：库已经有 ${applied} 条迁移，${version} 只有 ${build.migrations} 条，装上会让旧 Server 跑在新表结构上（--force 也不行）。` +
          `要回到旧版本用 ${CLI} rollback（它会恢复升级前的快照）`,
      );
  });
  checkDiskSpace(ctx, root);
  const copy = join(paths.run, `precheck-${process.pid}`);
  failsAs('rehearse', () => {
    try {
      const snapshot = current.snapshot(paths.database, copy);
      dbTools(ctx, dir).migrateCheck(snapshot.path, join(dir, 'server', 'drizzle'));
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
}

/** What the upgrade is about to write, and into which folder. */
export interface DiskNeed {
  dir: string;
  bytes: number;
  what: string;
}

/**
 * What an upgrade writes besides the programs: the copy of the database they are tried on and its snapshot exist at the
 * same time. The new Dispatcher copies its store before migrating it, and where the store cannot be cloned so does the
 * upgrade. `same`: both versions leave the store with the same migrations.
 */
function dataNeeds(ctx: AdminContext, same: boolean): DiskNeed[] {
  const { paths } = ctx;
  const needs: DiskNeed[] = [{ dir: paths.data, bytes: databaseBytes(ctx) * 2, what: '两份库' }];
  const store = deviceStorePath(ctx);
  if (store && existsSync(store) && !same) {
    const bytes = deviceStoreBytes(store);
    needs.push({ dir: dirname(store), bytes, what: '一份会话数据' });
    if (!canClone(store, paths.run)) needs.push({ dir: paths.root, bytes, what: '升级前的会话数据' });
  }
  return needs;
}

/** Throws unless every volume has room for what goes on it. The package is unpacked: bin/ and the App get a second copy. */
export function checkDiskSpace(ctx: AdminContext, root: string): void {
  if (!existsSync(ctx.paths.database)) return;
  const dir = packageIn(root);
  const programs = ['bin', 'app'].reduce((sum, name) => sum + treeBytes(join(dir, name)), 0);
  requireRoom([
    ...dataNeeds(ctx, sameStore(installedBuild(ctx), buildOf(dir))),
    { dir: ctx.paths.root, bytes: programs, what: '程序' },
  ]);
}

/** The same before anything is downloaded: `size` of the package, and unpacked about as much as the version there is. */
export function checkDownloadSpace(ctx: AdminContext, size: number): void {
  const { paths } = ctx;
  requireRoom([
    { dir: paths.run, bytes: size, what: '安装包' },
    { dir: paths.versions, bytes: treeBytes(paths.current), what: '解开后的程序' },
    ...(existsSync(paths.database) ? dataNeeds(ctx, true) : []),
  ]);
}

function requireRoom(needs: DiskNeed[]): void {
  const problem = diskProblem(needs, volumeOf);
  if (problem) throw new UpdateError('disk', problem.message, problem.missing);
}

function volumeOf(dir: string): { id: string; free: number } {
  const fs = statfsSync(dir);
  return { id: String(statSync(dir).dev), free: fs.bavail * fs.bsize };
}

/** How much is missing on the first volume that has too little room; undefined when all have enough. */
export function diskProblem(
  needs: DiskNeed[],
  volume: (dir: string) => { id: string; free: number },
): { message: string; missing: number } | undefined {
  const volumes = new Map<string, { free: number; needs: DiskNeed[] }>();
  for (const need of needs) {
    const { id, free } = volume(need.dir);
    volumes.set(id, { free, needs: [...(volumes.get(id)?.needs ?? []), need] });
  }
  for (const { free, needs: here } of volumes.values()) {
    const bytes = here.reduce((sum, need) => sum + need.bytes, 0);
    if (free >= bytes) continue;
    const parts = here.map((need) => `${need.what} ${mib(need.bytes)}`).join('、');
    const missing = bytes - free;
    return {
      missing,
      message: `磁盘不够：升级要 ${mib(bytes)}（${parts}），${here[0]!.dir} 所在的磁盘只剩 ${mib(free)}，还差 ${mib(missing)}。先腾出空间`,
    };
  }
  return undefined;
}

export function databaseBytes(ctx: AdminContext): number {
  return DATABASE_FILES.map((name) => join(ctx.paths.data, name))
    .filter((file) => existsSync(file))
    .reduce((sum, file) => sum + statSync(file).size, 0);
}

/** Of what is in `path`, a link to a folder included. */
function treeBytes(path: string): number {
  if (!existsSync(path)) return 0;
  const size = (at: string): number => {
    const stat = lstatSync(at);
    return stat.isDirectory() ? readdirSync(at).reduce((sum, name) => sum + size(join(at, name)), 0) : stat.size;
  };
  return statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0) : size(path);
}

function mib(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

/** Whether both versions leave the device store with the same migrations: known of both, or not. */
export function sameStore(a: BuildManifest, b: BuildManifest): boolean {
  return a.deviceMigrations !== undefined && a.deviceMigrations === b.deviceMigrations;
}
