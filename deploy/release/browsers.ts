// The hosted checks run on this Mac, in another checkout of the selected commit.
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { relayDependencies } from '../hosted/relay-changes.ts';
import { run } from './shell.ts';

const suites = [
  { name: 'hosted-e2e', dir: 'apps/e2e', browsers: ['chromium', 'chromium-headless-shell', 'webkit'] },
  { name: 'web-build', dir: 'apps/web', browsers: ['chromium-headless-shell', 'webkit'] },
];

/** Playwright's registry reads browsers.json, including this platform's revision overrides and cache location. */
function executables(dir: string, lock: string, browsers: string[]): string[] {
  const app = createRequire(new URL(`../../${dir}/package.json`, import.meta.url));
  const playwright = createRequire(app.resolve('playwright/package.json'));
  const version = playwright('playwright-core/package.json').version;
  const locked = relayDependencies(lock, [{ dir, name: 'playwright' }]);
  if (!locked.includes('playwright-core@' + version))
    throw Error(
      `${dir} 的 Playwright 与要发布的提交不一致。请在对应的检出目录里运行 pnpm install --frozen-lockfile 后再试。`,
    );
  const { registry } = playwright('playwright-core/lib/coreBundle').registry;
  return browsers.map((name) => registry.findExecutable(name).executablePath());
}

export function checkBrowsers(target: string, skip: string[] = []): void {
  const selected = suites.filter(({ name }) => !skip.includes(name));
  if (!selected.length) return;
  const lock = run('git', 'show', target + ':pnpm-lock.yaml');
  const missing = new Set<string>();
  const commands = [];
  for (const { dir, browsers } of selected) {
    const install = new Set<string>();
    for (const [i, path] of executables(dir, lock, browsers).entries()) {
      const file = statSync(path, { throwIfNoEntry: false });
      if (file?.isFile() && (file.mode & 0o111) !== 0) continue;
      if (missing.has(path)) continue;
      missing.add(path);
      install.add(browsers[i] === 'webkit' ? 'webkit' : 'chromium');
    }
    if (install.size)
      commands.push(`PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm --dir ${dir} exec playwright install ${[...install].join(' ')}`);
  }
  if (missing.size)
    throw Error(
      ['托管检查缺少可执行的 Playwright 浏览器', ...missing, '在仓库根目录补装后重跑', ...commands].join('\n'),
    );
}

if (import.meta.main) {
  try {
    checkBrowsers(process.argv[2], process.argv.slice(3));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
