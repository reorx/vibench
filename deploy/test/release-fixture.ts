// A repository of a few files and build steps that only write small files, so that deploy/release/build.ts
// can be tested without pnpm, Vite or Bun (spec「测试与验证」, deploy/test/release.test.ts). The package they make
// is a real one in layout (kb/plans/2026-12-07-runtime-layering/server-on-bun.md B6 C): bin/* are shell scripts that
// answer --version from their .version file, and bin/vibench answers its hidden entries (apps/cli/src/entries.ts)
// like the real one where the build, verify and install.sh read the answer.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { BuildSteps } from '../release/build.ts';
import { DEVICE_PLATFORMS, devicePrograms, type DevicePlatform } from '../release/devices.ts';
import { sha256File } from '../release/manifest.ts';
import { smokePackage } from '../release/verify.ts';

/** deploy/test/fake-codesign: one committed script, so that macOS scans only one new executable for the tests. */
export const FAKE_CODESIGN = join(import.meta.dirname, 'fake-codesign');
/** deploy/test/fake-arch, which runs the programs for Intel Macs. */
const FAKE_ARCH = join(import.meta.dirname, 'fake-arch');
/** For a Mac that runs no Intel program: what a build in a test has that is not about those programs. */
export const NO_INTEL = '/usr/bin/false';
/** What buildRelease and verifyRelease run in the tests, and the same for the command line. */
export const FAKE_TOOLS = { codesign: FAKE_CODESIGN, arch: FAKE_ARCH };
export const FAKE_TOOLS_ENV = { VIBENCH_CODESIGN: FAKE_CODESIGN, VIBENCH_ARCH: FAKE_ARCH };
export const TEST_IDENTITY = 'Developer ID Application: Test Person (TEAM123456)';

export function scratch(t: { after(fn: () => void): void }, prefix = 'vibench release test '): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function write(root: string, path: string, content: string | Buffer, mode?: number): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
  if (mode !== undefined) chmodSync(join(root, path), mode);
}

/** What a commit has that builds the device programs. */
const scriptsFor = (platforms: readonly DevicePlatform[]): Record<string, string> =>
  Object.fromEntries(platforms.map((platform) => ['build:' + platform, 'bun build']));

/** apps/cli/package.json of a fixture commit: its version is the base of a local build's default version. */
export const cliPackage = (version: string, scripts = scriptsFor(DEVICE_PLATFORMS)) =>
  JSON.stringify({ name: '@vibench/cli', version, scripts }, null, 2) + '\n';

/** A 64-bit Mach-O program for one processor, by its header: an Intel one, or CPU_TYPE_ARM64. */
export function machO(text: string, cpu = 0x01000007): Buffer {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(cpu, 4);
  header.writeUInt32LE(2, 12); // MH_EXECUTE
  // The line of a signature starts after it.
  return Buffer.concat([header, Buffer.from('\n' + text)]);
}

/** A device program that is one by its header: 64-bit, little-endian ELF or Mach-O for the platform's processor. */
export function deviceProgram(platform: DevicePlatform, text: string): Buffer {
  if (platform === 'darwin-x64') return machO(text);
  const header = Buffer.alloc(64);
  header.write('\x7fELF\x02\x01\x01', 'latin1');
  header.writeUInt16LE({ 'linux-x64': 62, 'linux-arm64': 183 }[platform], 18);
  return Buffer.concat([header, Buffer.from(text)]);
}

/** Puts the device programs of a package of `version` next to it, in `out`, and devices.json among its files in `root`. */
export function addDevices(
  root: string,
  out: string,
  version: string,
  devices: readonly DevicePlatform[] = DEVICE_PLATFORMS,
): { 'devices.json': string } {
  const platforms: Record<string, Record<string, object>> = {};
  for (const { platform, program, released } of devicePrograms(devices)) {
    const file = join(out, released(version));
    writeFileSync(file, deviceProgram(platform, `${program} for ${platform}\n`));
    (platforms[platform] ??= {})[program] = { sha256: sha256File(file), size: statSync(file).size };
  }
  writeFileSync(join(root, 'devices.json'), JSON.stringify({ schema: 1, platforms }));
  return { 'devices.json': sha256File(join(root, 'devices.json')) };
}

/**
 * A git repository with what the build reads from a commit: the interface versions, migrations, a page and the
 * command line's version (0.21.0, so that a default version that does not come from here shows). `devices`: the
 * platforms it builds device programs for; a commit from before there were any has none.
 */
export function fixtureRepo(
  t: { after(fn: () => void): void },
  { devices = DEVICE_PLATFORMS }: { devices?: readonly DevicePlatform[] } = {},
) {
  const repo = join(scratch(t), 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'master');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  write(
    repo,
    'packages/connection/src/version.ts',
    'export const API_VERSION = 44;\nexport const TUNNEL_VERSION = 1;\n',
  );
  write(repo, 'packages/protocol/src/common.ts', 'export const PROTOCOL_VERSION = 17;\n');
  write(repo, 'apps/server/drizzle/20260101000000_init/migration.sql', 'CREATE TABLE a (id text);\n');
  for (const name of ['20260101000000_store', '20260102000000_more'])
    write(repo, `packages/sessions/drizzle/${name}/migration.sql`, 'CREATE TABLE s (id text);\n');
  write(repo, 'apps/web/index.html', '<!doctype html><title>Vibench</title>\n');
  const scripts = scriptsFor(devices);
  write(repo, 'apps/cli/package.json', cliPackage('0.21.0', scripts));
  write(repo, 'apps/dispatcher/package.json', JSON.stringify({ name: '@vibench/dispatcher', scripts }));
  write(repo, 'LICENSE', 'fixture license');
  write(repo, 'mise.toml', 'bun = "1.4.2"');
  write(repo, 'apps/dispatcher/THIRD_PARTY_NOTICES.md', 'ws');
  for (const app of ['cli', 'dispatcher']) write(repo, 'apps/' + app + '/src/licenses.ts', '');
  write(repo, 'deploy/release/app/main.c', '// fixture');
  const commit = (message = 'change') => {
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const sha = commit('initial');
  return { repo, sha, git, commit, write: (path: string, content: string) => write(repo, path, content) };
}

const version = (fallback: string) =>
  `if [ "$1" = --version ]; then if [ -f "$0.version" ]; then cat "$0.version"; else echo ${fallback}; fi; exit 0; fi\n`;

/**
 * bin/vibench: the command line with the Server in it. `__server` starts and exits 0, or with the test-break exits 1
 * at once; `__server-cli smoke <root> --version <v>` answers like apps/server/src/cli/smoke.ts; `__db-tools
 * migrations <db>` reads the fake database, a file that holds the number of migrations it has had.
 */
const vibench = (testBreak: string | undefined) =>
  [
    '#!/bin/sh',
    version('0.16.0').trimEnd(),
    'case $1 in',
    testBreak
      ? `  __server) echo 'vibench test-break ${testBreak}: this package was built not to start (build.json testOnly)' >&2; exit 1 ;;`
      : '  __server) echo server; exit 0 ;;',
    `  __server-cli) [ "$2" = smoke ] && [ "$4" = --version ] || exit 2; printf '{"ok":true,"version":"%s","migrations":1,"checks":["fake"]}\\n' "$5"; exit 0 ;;`,
    `  __db-tools) [ "$2" = migrations ] || exit 2; printf '{"migrations":%s}\\n' "$(cat "$3")"; exit 0 ;;`,
    'esac',
    'exit 2',
  ].join('\n') + '\n';

/** What Bun says is in the two programs: one package each. */
function graphs(source: string): void {
  for (const app of ['cli', 'dispatcher']) {
    const base = 'apps/' + app;
    write(source, base + '/dist/modules.json', JSON.stringify({ inputs: { 'node_modules/pkg/index.js': {} } }));
    write(
      source,
      base + '/node_modules/pkg/package.json',
      JSON.stringify({ name: 'fixture-' + app, version: '1', license: 'MIT' }),
    );
    write(source, base + '/node_modules/pkg/LICENSE', 'MIT fixture');
  }
}

/**
 * Steps that stand in for pnpm install, the Web and the Bun builds. `calls` lists the steps in order, `testBreaks` what
 * each binaries step was asked to break. smoke runs the real one (deploy/release/verify.ts) only with `smoke: true`:
 * each run costs about half a second of fresh executables, and verifyRelease runs it anyway.
 */
export function fakeSteps(options: { smoke?: boolean } = {}): BuildSteps & {
  calls: string[];
  testBreaks: Array<string | undefined>;
} {
  const calls: string[] = [];
  const testBreaks: Array<string | undefined> = [];
  return {
    calls,
    testBreaks,
    install(source) {
      calls.push('install');
      mkdirSync(join(source, 'node_modules'), { recursive: true });
    },
    web(source, build) {
      calls.push('web');
      const page = readFileSync(join(source, 'apps/web/index.html'), 'utf8');
      write(source, 'apps/web/dist/index.html', page.replace('</title>', `</title><!-- ${build} -->`));
      write(source, 'apps/web/dist/third-party-licenses.md', 'fixture-font\\nfixture-web');
      write(source, 'apps/web/dist/assets/index.js', 'console.log("page");\n');
    },
    app(_source, bundle) {
      calls.push('app');
      write(
        bundle,
        'Contents/Info.plist',
        '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.vibench.host</string></dict></plist>',
      );
      write(bundle, 'Contents/MacOS/Vibench', '#!/bin/sh\nexit 0\n', 0o755);
    },
    binaries(source, testBreak, notices) {
      if (notices) graphs(source);
      notices?.();
      calls.push('binaries');
      testBreaks.push(testBreak);
      write(source, 'apps/cli/dist/vibench', vibench(testBreak), 0o755);
      write(source, 'apps/dispatcher/dist/vibench-dispatcher', `#!/bin/sh\n${version('0.1.0')}exit 2\n`, 0o755);
    },
    devices(source, platform, notices) {
      if (notices) graphs(source);
      notices?.();
      calls.push('devices ' + platform);
      for (const { program, built } of devicePrograms([platform]))
        write(source, built, deviceProgram(platform, `${program} for ${platform}\n`), 0o755);
    },
    smoke(out, version) {
      calls.push('smoke');
      if (options.smoke) smokePackage(out, version);
    },
  };
}
