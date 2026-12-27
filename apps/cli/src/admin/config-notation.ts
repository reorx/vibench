// Back to a version from before an effort stood after a colon (kb/plans/2026-12-25-pi-support/notation.md「回滚」): it reads
// opus/high alone, so the coordinator.yaml files the update has turned to opus:high (apps/server/src/domain/
// config-notation.ts) are turned back: the global one and that of every Project on this Mac. The database needs nothing,
// it goes back to its snapshot.
import { randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { rewriteModels, spacedModels } from '@vibench/coordinator/rewrite-models';
import { toSlash } from '@vibench/prompts';
import { readDispatcherToml } from './config.ts';
import type { AdminContext } from './context.ts';
import { dbTools } from './node-admin.ts';
import { versionDir } from './state.ts';

/** The migration that came with the colon, in the server/drizzle of every version that reads it. */
export const COLON_MIGRATION = /^\d{14}_coordinator_config_colon$/;
/** Behind a permission of macOS that nobody answers, a read does not come back. */
const READ_MS = 5_000;

export interface FilesToTurn {
  /** The version they are turned for. */
  to: string;
  paths: string[];
  /** Why those of the Projects are not among them. */
  problem?: string;
}

/**
 * The files that `from` may have turned and `to` cannot read, by the Projects in `database`, a database of `from`.
 * undefined: none, as `to` reads the colon, or `from` is not installed: it never ran, or this has been done before it
 * was removed.
 */
export function filesToTurn(
  ctx: AdminContext,
  { from, to, database }: { from: string; to: string; database: string },
): FilesToTurn | undefined {
  if (readsColon(ctx, to) || !existsSync(versionDir(ctx.paths, from))) return undefined;
  const file = (dir: string) => join(dir, '.agents', 'coordinator.yaml');
  const global = file(ctx.osHome);
  try {
    const id = readDispatcherToml(ctx.paths.dispatcherToml)?.dispatcher_id;
    if (typeof id !== 'string' || !existsSync(database)) return { to, paths: [global] };
    const { paths } = dbTools(ctx, versionDir(ctx.paths, from)).projectPaths(database, id);
    return { to, paths: [...new Set([global, ...paths.map(file)])] };
  } catch (error) {
    return { to, paths: [global], problem: (error as Error).message };
  }
}

/**
 * Turns them back and says what became of them. The change of version goes through whatever they are like: nothing here
 * makes it fail. Twice is the same as once.
 */
export async function turnBack(ctx: AdminContext, files: FilesToTurn | undefined): Promise<void> {
  if (!files) return;
  const { to, paths, problem } = files;
  const limit = ctx.waits?.readConfig ?? READ_MS;
  const results = await Promise.all(paths.map(async (path) => ({ path, ...(await turnFile(path, limit)) })));
  const turned = results.filter(({ changed }) => changed);
  const left = results.filter(({ why }) => why);
  if (turned.length)
    ctx.io.out(
      `${to} 只认 opus/high 这种写法，这些配置文件里的 effort 已从冒号换回斜线：\n` +
        turned.map(({ path, changed }) => `  ${path}（${changed} 处）\n`).join(''),
    );
  if (left.length)
    ctx.io.err(
      `这些配置文件没有换好，${to} 读不了 opus:high 这种写法，请自己改成 opus/high：\n` +
        left.map(({ path, why }) => `  ${path}：${why}\n`).join(''),
    );
  if (problem)
    ctx.io.err(
      `读不到项目的名单（${problem}）。项目里如果有自己的 .agents/coordinator.yaml，请把里面的 opus:high 改成 opus/high\n`,
    );
}

export function readsColon(ctx: AdminContext, version: string): boolean {
  const migrations = join(versionDir(ctx.paths, version), 'server', 'drizzle');
  return existsSync(migrations) && readdirSync(migrations).some((name) => COLON_MIGRATION.test(name));
}

interface Outcome {
  /** How many entries. */
  changed?: number;
  /** What the person has to do something about. */
  why?: string;
}

async function turnFile(path: string, readMs: number): Promise<Outcome> {
  try {
    const bytes = await read(path, readMs);
    if (!bytes) return {};
    const { turned, spaced } = models(bytes);
    if (turned) replace(path, bytes, turned.text);
    const why = spaced.length ? `冒号后面带空格的要自己改：${spaced.join('、')}` : undefined;
    return { changed: turned?.changed, why };
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    return { why: code === 'EACCES' || code === 'EPERM' || code === 'EROFS' ? '没有权限写' : message };
  }
}

function models(bytes: Buffer) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { turned: rewriteModels(text, toSlash), spaced: spacedModels(text) };
  } catch {
    throw new Error('格式有错误，或者认不出模型写在哪里');
  }
}

/** By a child that can be left behind. undefined: there is no such file. */
async function read(path: string, ms: number): Promise<Buffer | undefined> {
  const child = Bun.spawn(['/bin/cat', path], {
    env: { LC_ALL: 'C' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const answered = Promise.all([new Response(child.stdout).bytes(), new Response(child.stderr).text(), child.exited]);
  let timer: Timer | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(resolve, ms)));
  const answer = await Promise.race([answered, late]);
  clearTimeout(timer);
  if (!answer) {
    child.kill('SIGKILL');
    child.unref();
    throw new Error('读它要先在系统弹窗里授权，没有等到');
  }
  const [bytes, said, code] = answer;
  if (code === 0) return Buffer.from(bytes);
  if (/No such file or directory|Not a directory|Is a directory/.test(said)) return undefined;
  throw new Error(/Permission denied|not permitted/.test(said) ? '没有权限读' : said.trim());
}

/** As fs.replace of the Dispatcher does it: complete beside it, then renamed, through a symbolic link, with its mode. */
function replace(path: string, before: Buffer, text: string): void {
  const file = realpathSync(path);
  if (!readFileSync(file).equals(before)) throw new Error('刚被别的程序改过');
  // A rename needs the directory only: it would replace a file the user has made read-only.
  accessSync(file, constants.W_OK);
  const written = `${file}.${randomUUID()}`;
  try {
    const fd = openSync(written, 'wx', 0o600);
    try {
      writeFileSync(fd, text);
      fchmodSync(fd, statSync(file).mode & 0o7777);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(written, file);
  } catch (error) {
    rmSync(written, { force: true });
    throw error;
  }
}
