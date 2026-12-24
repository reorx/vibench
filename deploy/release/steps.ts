// The real build steps (spec A5「构建顺序」), run in the archived source: pnpm, Vite, and `bun build --compile` through
// each app's build script. The Server is compiled into bin/vibench with the command line
// (kb/plans/2026-12-07-runtime-layering/server-on-bun.md B6 C); a package carries no Node.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BuildSteps } from './build.ts';
import { smokePackage } from './verify.ts';

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): void {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...env, COPYFILE_DISABLE: '1' },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout || result.error}`);
}

/**
 * apps/cli's script that compiles bin/vibench: `build` for every package, `build:test-break` for a --test-break one
 * (the same compile with the break defined in, apps/cli/src/entries.ts).
 */
export function cliBuildScript(testBreak: 'server-start' | undefined): string {
  return testBreak ? 'build:test-break' : 'build';
}

function buildApp(source: string, bundle: string): void {
  const app = join(source, 'deploy/release/app');
  const contents = join(bundle, 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  cpSync(join(app, 'Info.plist'), join(contents, 'Info.plist'));
  cpSync(join(app, 'Resources'), join(contents, 'Resources'), { recursive: true });
  run(
    'clang',
    [
      '-arch',
      'arm64',
      '-mmacosx-version-min=15',
      '-Wall',
      '-Werror',
      '-Os',
      'main.c',
      '-o',
      join(contents, 'MacOS/Vibench'),
    ],
    app,
  );
  const temp = mkdtempSync(join(dirname(bundle), 'icon-'));
  try {
    const icons = join(temp, 'Vibench.iconset');
    mkdirSync(icons);
    for (const size of ['16', '32', '128', '256', '512']) {
      run(
        'sips',
        [
          '-z',
          size,
          size,
          'apps/web/public/icons/icon-512.png',
          '--out',
          join(icons, 'icon_' + size + 'x' + size + '.png'),
        ],
        source,
      );
    }
    run('iconutil', ['-c', 'icns', '-o', join(contents, 'Resources/Vibench.icns'), icons], source);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Runs a script of apps/<app>'s package.json. */
const script = (source: string, app: string, name: string, ...args: string[]) =>
  run('pnpm', ['--filter', '@vibench/' + app, name, ...args], source);

/** What Bun put into the program goes to apps/<app>/dist/modules.json, where notices.ts reads it. */
const GRAPH = '--metafile=dist/modules.json';

/** Compiles both programs, twice with `notices`: what is in them is known from exactly the command that makes them. */
function compile(source: string, scripts: { cli: string; dispatcher: string }, notices?: () => void): void {
  const both = (...args: string[]) => {
    for (const [app, name] of Object.entries(scripts)) script(source, app, name, ...args);
  };
  if (notices) {
    both(GRAPH);
    notices();
  }
  both();
}

export function realSteps(): BuildSteps {
  return {
    install: (source) => run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], source),
    // Only what the build needs from the environment: the local page takes its top bar and the like from it.
    web: (source, build) =>
      run('pnpm', ['--filter', '@vibench/web', 'build'], source, {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        VIBENCH_BUILD_ID: build,
        VIBENCH_WEB_MODE: 'local',
      }),
    binaries: (source, testBreak, notices) =>
      compile(source, { cli: cliBuildScript(testBreak), dispatcher: 'build' }, notices),
    devices: (source, platform, notices) =>
      compile(source, { cli: 'build:' + platform, dispatcher: 'build:' + platform }, notices),
    app: buildApp,
    smoke: (out, version) => void smokePackage(out, version),
  };
}
