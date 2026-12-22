// Release packages for the management commands' tests (spec C3「假包」): the layout and the two manifests of a
// real one (deploy/release), with a fake Server, db-tools and server scripts on Node (support/package/), shell
// scripts for the two binaries, and a JSON file for the database. installFake() lays one out under a home as
// install.sh does. The tests run the package's programs through an interpreter (testRuntime): every new
// executable file costs a serialized XProtect scan on its first exec.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { adminPaths } from '../../../src/admin/home.ts';
import { initialConfig, setValue, writeConfig, type HostConfig } from '../../../src/admin/config.ts';
import type { Runtime } from '../../../src/admin/node-admin.ts';
import { contentIdOf, installBinaries, listFiles, openPackage, sha256File } from '../../../src/admin/package.ts';

const SUPPORT = join(import.meta.dirname, 'package');
/** The Node the tests run the fake packages' scripts with (the one mise put on PATH for `pnpm test`). */
export const NODE = Bun.which('node') ?? '/usr/local/bin/node';

export const testRuntime: Runtime = {
  node: () => [NODE],
  binary: (path) => ['/bin/sh', path],
};

export interface FakePackageOptions {
  version: string;
  appVersion?: string;
  /** Folders in server/drizzle. */
  migrations: number;
  /** How the Server behaves: starts, exits at once (--test-break), or migrates and then exits. */
  start?: 'ok' | 'exit' | 'migrate-then-exit';
  /** The last migration fails migrate-check. */
  brokenMigration?: boolean;
  testOnly?: boolean;
  signing?: { identity: string; teamId: string } | null;
  /** A real binary to be bin/vibench (the compiled command line, C6). */
  vibench?: string;
  /**
   * false: a package without node/ and server/cli (the version that drops Node). Its bin/vibench stands in for
   * `__db-tools`: it records the call in FakePackage.calls and answers as db-tools does; for `__server`, as
   * server-main.mjs (its starts log `via`); and for `__server-cli <script>`, as ops.mjs. No server/main.mjs: the
   * tests' services start the Server as service-run does (childCommand), so a version without node/ is its bin/vibench.
   */
  node?: false;
}

export interface FakePackage {
  version: string;
  archive: string;
  release: string;
  /** The folder the tar was made from. */
  dir: string;
  build: string;
  /** Where the bin/vibench of the packages without node/ built next to this one record their __db-tools calls. */
  calls: string;
}

const script = (lines: string[]) => lines.join('\n') + '\n';

import { PLATFORM } from '../../../src/admin/package.ts';

/** Builds `vibench-<version>-<platform>.tar.gz` and its release.json in `out`. */
export function buildPackage(out: string, options: FakePackageOptions): FakePackage {
  const { version } = options;
  const dir = join(out, `package-${version}`);
  const calls = join(out, 'db-tools-calls.log');
  const withNode = options.node !== false;
  const put = (path: string, content: string | Buffer, mode = 0o644) => {
    const file = join(dir, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
    chmodSync(file, mode);
  };
  if (options.appVersion) {
    put(
      'app/Vibench.app/Contents/Info.plist',
      '<plist version="1.0"><dict><key>CFBundleVersion</key><string>' + options.appVersion + '</string></dict></plist>',
    );
    put('app/Vibench.app/Contents/MacOS/Vibench', options.appVersion, 0o755);
  }
  if (options.vibench) put('bin/vibench', readFileSync(options.vibench), 0o755);
  else
    put(
      'bin/vibench',
      script([
        '#!/bin/sh',
        `# fake vibench ${version}`,
        'if [ "$1" = --version ]; then cat "$0.version" 2>/dev/null || echo 0.0.1; exit 0; fi',
        ...(withNode
          ? []
          : [
              'if [ "$1" = __db-tools ]; then',
              '  shift',
              `  printf '%s\\n' "$0 $*" >> '${calls}'`,
              `  exec '${NODE}' '${join(SUPPORT, 'db-tools.mjs')}' "$@"`,
              'fi',
              'if [ "$1" = __server ]; then',
              '  export FAKE_SERVER_VIA="$0 $1"',
              `  exec '${NODE}' '${join(SUPPORT, 'server-main.mjs')}'`,
              'fi',
              'if [ "$1" = __server-cli ]; then',
              '  shift',
              `  exec '${NODE}' '${join(SUPPORT, 'ops.mjs')}' --via "$0" "$@"`,
              'fi',
            ]),
        'echo "fake vibench: $*" >&2',
        'exit 64',
      ]),
      0o755,
    );
  put(
    'bin/vibench-dispatcher',
    readFileSync(join(SUPPORT, 'vibench-dispatcher.sh'), 'utf8').replace('#!/bin/sh\n', `#!/bin/sh\n# ${version}\n`),
    0o755,
  );
  if (withNode) {
    put('node/bin/node', script(['#!/bin/sh', `exec ${NODE} "$@"`]), 0o755);
    put('node/LICENSE', 'fake\n');
  }
  if (withNode) put('server/main.mjs', `// ${version}\n` + readFileSync(join(SUPPORT, 'server-main.mjs'), 'utf8'));
  put('server/behaviour.json', JSON.stringify({ start: options.start ?? 'ok' }));
  if (withNode) {
    put('server/cli/db-tools.mjs', readFileSync(join(SUPPORT, 'db-tools.mjs')));
    for (const name of ['relay', 'set-user', 'session-stop', 'verification-remove', 'dev-to-live', 'smoke'])
      put(`server/cli/${name}.mjs`, readFileSync(join(SUPPORT, 'ops.mjs')));
  }
  for (let i = 1; i <= options.migrations; i++) {
    const broken = options.brokenMigration && i === options.migrations;
    put(`server/drizzle/${String(i).padStart(14, '0')}_m${i}${broken ? '_broken' : ''}/migration.sql`, `-- ${i}\n`);
  }
  put('web/index.html', `<!doctype html><title>${version}</title>\n`);
  const files = Object.fromEntries(listFiles(dir).map((path) => [path, sha256File(join(dir, path))]));
  const build = createHash('sha1').update(version).digest('hex');
  const manifest = {
    schema: 1,
    build,
    builtAt: '2026-11-13T00:00:00.000Z',
    contentId: contentIdOf(files),
    platform: PLATFORM,
    ...(withNode && { node: { version: '24.0.0', sha256: '0'.repeat(64) } }),
    apiVersion: 44,
    tunnelVersion: 1,
    protocolVersion: 9,
    migrations: options.migrations,
    signing: options.signing ?? null,
    files,
    ...(options.testOnly && { testOnly: true }),
  };
  writeFileSync(join(dir, 'build.json'), JSON.stringify(manifest, null, 2));
  const name = `vibench-${version}-${PLATFORM}`;
  const archive = join(out, `${name}.tar.gz`);
  const tar = Bun.spawnSync(
    ['/usr/bin/tar', '--no-xattrs', '-czf', archive, '-C', dir, 'build.json', ...Object.keys(files)],
    {
      env: { COPYFILE_DISABLE: '1', PATH: '/usr/bin:/bin' },
      stderr: 'pipe',
    },
  );
  if (tar.exitCode !== 0) throw new Error(`tar: ${tar.stderr.toString()}`);
  const release = join(out, `${name}.release.json`);
  writeFileSync(
    release,
    JSON.stringify({
      schema: 1,
      version,
      channel: 'local',
      build,
      contentId: manifest.contentId,
      archive: `${name}.tar.gz`,
      sha256: sha256File(archive),
      size: statSync(archive).size,
      createdAt: '2026-11-13T00:00:00.000Z',
    }),
  );
  return { version, archive, release, dir, build, calls };
}

/** What install.sh leaves: versions/<version> labelled, bin/ copied, `current`, the home 0700. */
export function installFake(home: string, pkg: FakePackage): void {
  mkdirSync(join(home, 'versions'), { recursive: true });
  chmodSync(home, 0o700);
  const target = join(home, 'versions', pkg.version);
  openPackage({ archive: pkg.archive, release: pkg.release }, target, { allowTestOnly: true });
  installBinaries(target, join(home, 'bin'));
  if (!existsSync(join(home, 'current'))) symlinkSync(join('versions', pkg.version), join(home, 'current'));
}

export interface FakeDatabase {
  migrations: number;
  rows: string[];
}

export function writeDb(home: string, db: FakeDatabase): void {
  mkdirSync(join(home, 'data'), { recursive: true });
  writeFileSync(adminPaths(home).database, JSON.stringify(db), { mode: 0o600 });
}

export function readDb(home: string): FakeDatabase {
  return JSON.parse(readFileSync(adminPaths(home).database, 'utf8'));
}

/** Two ports nothing listens on. */
export async function freePorts(count = 2): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<ReturnType<typeof createServer>>((resolve) => {
          const server = createServer();
          server.listen(0, '127.0.0.1', () => resolve(server));
        }),
    ),
  );
  const ports = servers.map((server) => (server.address() as { port: number }).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

/** config.toml with the given ports and a short health wait; `values` are more `config set`s. */
export function writeTestConfig(home: string, ports: number[], values: Record<string, string> = {}): HostConfig {
  let config = initialConfig({ agentKey: 'k'.repeat(43) });
  for (const [key, value] of Object.entries({
    'server.port': String(ports[0]),
    'server.web_port': String(ports[1]),
    'service.health_seconds': '5',
    ...values,
  }))
    config = setValue(config, key, value);
  writeConfig(adminPaths(home).config, config);
  return config;
}

/** What the fake Server logged at each start. */
export function serverStarts(home: string): Array<{
  version: string;
  migrationBackup: string | null;
  dispatcherSecret: string | null;
  agentKey: boolean;
  /** `node`, or what started it: `<home>/current/bin/vibench __server` for a version without node/. */
  via: string;
}> {
  const file = join(home, 'run', 'fake-server.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
