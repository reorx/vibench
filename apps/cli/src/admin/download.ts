import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig, settings } from './config.ts';
import type { AdminContext } from './context.ts';
import { parseBuild, parseRelease, PLATFORM, type BuildManifest, type PackageSource } from './package.ts';

export function affectsPhone(
  current: BuildManifest,
  next: Pick<BuildManifest, 'apiVersion' | 'tunnelVersion'>,
): boolean {
  return (
    (next.apiVersion !== undefined && next.apiVersion !== current.apiVersion) ||
    (next.tunnelVersion !== undefined && next.tunnelVersion !== current.tunnelVersion)
  );
}

async function curl(env: AdminContext['env'], url: URL, args: string[], archive = false): Promise<string> {
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Error('下载地址必须使用 HTTPS（本机回环除外）');
  const child = Bun.spawn(
    [
      '/usr/bin/curl',
      '-q',
      '-fg',
      '--proto',
      local ? '=http,https' : '=https',
      '--connect-timeout',
      '10',
      ...(archive ? ['-L', '--proto-redir', '=https', '--progress-bar'] : ['-sS']),
      ...args,
      url.href,
    ],
    // runAdmin bypasses proxies for owner RPC. Downloads use the original proxy settings.
    { env: local ? { ...env, NO_PROXY: '*', no_proxy: '*' } : env, stdin: 'ignore', stdout: 'pipe', stderr: 'inherit' },
  );
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (code || output.length > 65536)
    throw new Error(`下载失败：${url.href} 。可设置 HTTPS_PROXY 或手工下载后用 --from 指定`);
  return output;
}

/** Under the upgrade lock. A killed download can leave only a download-<pid> folder. */
export async function download(
  ctx: AdminContext,
  current: string,
  options: { check?: boolean; json?: boolean; force: boolean },
): Promise<PackageSource | undefined> {
  const { paths, io } = ctx;
  for (const name of readdirSync(paths.run))
    if (/^download-\d+$/.test(name)) rmSync(join(paths.run, name), { recursive: true, force: true });
  const url = new URL(
    existsSync(paths.config)
      ? settings(readConfig(paths.config).config).update.manifestUrl
      : 'https://app.vibench.dev/release.json',
  );
  const text = await curl(ctx.env, url, ['--max-time', '15', '--max-filesize', '65536']);
  const release = parseRelease(text);
  const { version: latest, archive, minUpgradeFrom, notes, size } = release;
  if (
    release.channel !== 'stable' ||
    !/^\d+\.\d+\.\d+$/.test(latest) ||
    archive !== `vibench-${latest}-${PLATFORM}.tar.gz`
  )
    throw new Error(`release.json 不是 ${PLATFORM} 稳定版清单`);
  const build = parseBuild(readFileSync(join(paths.current, 'build.json'), 'utf8'));
  const available = current !== latest;
  if (options.json)
    io.out(JSON.stringify({ current, latest, available, affectsPhone: affectsPhone(build, release) }) + '\n');
  else if (!available) io.out(`已经是最新的 ${latest}\n`);
  else {
    io.out(`稳定版 ${current} → ${latest}\n`);
    if (notes) io.out(notes.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '') + '\n');
  }
  if (options.check || (!available && !options.force)) return;
  if (minUpgradeFrom && Bun.semver.order(current, minUpgradeFrom) < 0)
    throw new Error(`请先用 vibench upgrade --from <包> 升到 ${minUpgradeFrom}`);
  const fs = statfsSync(paths.run);
  if (fs.bavail * fs.bsize < size) throw new Error('磁盘剩余空间不足以下载升级包');
  const dir = join(paths.run, 'download-' + process.pid);
  mkdirSync(dir, { mode: 0o700 });
  const source = { archive: join(dir, archive), release: join(dir, 'release.json') };
  writeFileSync(source.release, text);
  const base = url.protocol === 'http:' ? url.origin : 'https://github.com';
  await curl(
    ctx.env,
    new URL(`${base}/reorx/vibench/releases/download/v${latest}/${archive}`),
    ['--max-time', '900', '--max-filesize', String(size), '-o', source.archive],
    true,
  );
  return source;
}
