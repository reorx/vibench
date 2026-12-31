// The root test commands (pnpm test, test:stories, test:hosted, test:deploy, test:all) all run through here. When this
// repository names a test machine (git config vibench.remoteTestHost), all but test:deploy run there (remote-test.ts);
// `--local` or VIBENCH_TEST_LOCAL=1 keeps them here. `pnpm test status` and `pnpm test clean` ask that machine.
// Here:
// every step runs even when an earlier one failed, the whole output goes to tmp/test-runs/, the end prints a
// summary, every command but test:deploy shares two machine-wide slots, and every command has a time limit.
// `pnpm test --changed [<base>]` runs only the changed packages and the ones that depend on them;
// `pnpm test:hosted --changed [<base>]` only the hosted checks the changes need (apps/e2e/src/hosted-changes.ts).
// What passed before on the very same code is skipped (test-passed.ts), so after a failure the same command runs only
// what did not pass; `--fresh` or VIBENCH_TEST_FRESH=1 runs all of it.
// `--quiet` (or VIBENCH_TEST_QUIET=1) on any of them: one package at a time and one worker each (two for the Server),
// see quietGroup. A pnpm step ended by its time limit lists, from its output, which packages finished and which did not.
// The summary also says how many cases the change adds and which test files took over 5 seconds.
// Behaviour: scripts/test/test-run.test.ts. Rules: the root AGENTS.md「测试」.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { API_VERSION_ONLY, CHECKS, onlyApiVersion, select, type Check } from '../apps/e2e/src/hosted-changes.ts';

import { changeSince, git, matchNotes, missingPaths, noteLines, pitfallNotes } from './pitfalls.ts';
import { formatChecklist, isDocument, matchChecklist } from './reliability-checklist.ts';
import { remoteAdmin, remoteHost, runRemote } from './remote-test.ts';
import {
  Code,
  declaredPackages,
  LOADED_BY_PATH,
  packageDirs,
  type Pass,
  passedBefore,
  type PassedStore,
  passedStore,
  recordPassed,
  ROOT_CONFIG,
  type Unit,
  withDependencies,
} from './test-passed.ts';
import { scanTerminology } from './residual.ts';
import { suggestedTrailer } from './verified.ts';

export const ROOT = dirname(import.meta.dirname);
import {
  acquireLock,
  enterOnce,
  reentryMessage,
  releaseLock,
  LOCK_DIR,
  trackGroup,
  sampleLoad,
  testTiming,
  type LockOwner,
} from './test-lock.ts';
export { acquireLock, releaseLock, LOCK_DIR, type LockOwner };
const TAIL_LINES = 15;
const MAX_FAILURES = 40;

export type Step = {
  label: string;
  command: string;
  args: string[];
  pnpmSummary?: boolean;
  env?: Record<string, string>;
  /** What test-passed.ts records it as when it passes; a pnpm -r step is recorded by package. */
  unit?: string;
};
export type Group = { name: string; limitSeconds: number; quietLimitSeconds?: number; steps: Step[] };
export type StepResult = {
  code: number | null;
  signal: string | null;
  ms: number;
  timedOut: boolean;
  aborted: boolean;
  skipped?: boolean;
  tail: string[];
  failures: string[];
  /** The test files with failures, each with the package pnpm -r named in front of it. */
  failedFiles?: { dir?: string; file: string }[];
  /** How long each test file took, as far as the output says. */
  fileTimes?: FileTime[];
  packages?: PackageResult[];
  /** Each package of a pnpm -r step as its output tells it, in the order they started. */
  progress?: PackageProgress[];
  /** The packages a pnpm -r step was to run, looked up when it ended before writing its summary; null: pnpm could not say. */
  scope?: string[] | null;
  /** The CPU time of the step's whole process tree; unknown without /usr/bin/perl or after a SIGKILL. */
  cpu?: { userMs: number; sysMs: number };
};
type PackageResult = { name: string; ok: boolean; ms: number; exitCode?: number };
type FileTime = { dir?: string; file: string; ms: number };

/** result: the last result line it printed, there whenever it passed or failed; failure: what an unfinished one showed. */
export type PackageProgress = {
  name: string;
  state: 'passed' | 'failed' | 'unfinished';
  result?: string;
  failure?: string;
};

const pnpm = (label: string, args: string[], unit?: string): Step => ({
  label,
  command: 'pnpm',
  args,
  ...(unit && { unit }),
});

export const HOSTED_SUITES = {
  'hosted-e2e': pnpm('pnpm --dir apps/e2e test:hosted', ['--dir', 'apps/e2e', 'test:hosted'], 'hosted:hosted-e2e'),
  'web-build': pnpm('pnpm --dir apps/web test:build', ['--dir', 'apps/web', 'test:build'], 'hosted:web-build'),
  'relay-slow': pnpm('pnpm --dir apps/relay test:slow', ['--dir', 'apps/relay', 'test:slow'], 'hosted:relay-slow'),
  // Not about hosting: a daily run leaves it out (BINARY), and the whole of these checks runs before every release.
  'cli-binary': pnpm(
    'pnpm --dir apps/cli test test/binary.test.ts',
    ['--dir', 'apps/cli', 'test', 'test/binary.test.ts'],
    'hosted:cli-binary',
  ),
};

// --no-sort: the packages' tests do not need each other built, and in dependency order the Dispatcher's
// minute and the Server's ran one after the other.
// Four at a time (KI-130, measured alone on the 10-core Mac): the Server keeps five cores busy for its minute,
// the cli and the Dispatcher less than one (they mostly wait on the processes they start), the Web three, the
// rest a few seconds each. Six at a time put about 20 busy processes on the 10 cores and a dozen tests timed out.
// In name order the Server is fifth, so it starts once the relay's few seconds are over.
const PACKAGE_TESTS = ['-r', '--no-bail', '--no-sort', '--workspace-concurrency=4', '--report-summary'];
const SCRIPT_TESTS: Step = {
  label: 'node --test scripts/test/*.test.ts',
  command: 'node',
  args: ['--test', 'scripts/test/*.test.ts'],
  unit: 'scripts',
};

const GROUPS: Record<string, Group> = {
  unit: {
    name: 'unit',
    limitSeconds: 8 * 60,
    quietLimitSeconds: 20 * 60,
    steps: [
      { label: 'pnpm -r --no-bail test', command: 'pnpm', args: [...PACKAGE_TESTS, 'test'], pnpmSummary: true },
      SCRIPT_TESTS,
    ],
  },
  stories: {
    name: 'stories',
    limitSeconds: 6 * 60,
    steps: [pnpm('pnpm --dir apps/web test:stories', ['--dir', 'apps/web', 'test:stories'], 'stories')],
  },
  hosted: {
    name: 'hosted',
    limitSeconds: 25 * 60,
    steps: Object.values(HOSTED_SUITES),
  },
  deploy: {
    name: 'deploy',
    limitSeconds: 5 * 60,
    steps: [
      {
        label: 'node --test deploy/test/{release,install,deploy-all,deploy-all-public}.test.ts',
        command: 'node',
        args: [
          '--test',
          'deploy/test/release.test.ts',
          'deploy/test/install.test.ts',
          'deploy/test/deploy-all.test.ts',
          'deploy/test/deploy-all-public.test.ts',
        ],
        unit: 'deploy',
      },
    ],
  },
};

/** Commands sharing the machine-wide test queue. */
const HEAVY = new Set(['unit', 'stories', 'hosted', 'all']);

export function groupsFor(command: string | undefined): Group[] | null {
  if (command === 'all') return ['unit', 'stories', 'hosted', 'deploy'].map((name) => GROUPS[name]);
  return command && Object.hasOwn(GROUPS, command) ? [GROUPS[command]] : null;
}

const scriptName = (command: string) => (command === 'unit' ? 'pnpm test' : `pnpm test:${command}`);

/**
 * The arguments after the command, less `--local` (start takes it): `--quiet` and `--fresh`
 * anywhere (VIBENCH_TEST_QUIET=1 and VIBENCH_TEST_FRESH=1 do the same) and, for unit and
 * hosted, `--changed [<base>]`. Anything else is refused: `pnpm test test/x.test.ts` at the root would otherwise
 * ignore the file and run everything.
 */
export function parseArgs(
  command: string,
  extra: string[],
  env: NodeJS.ProcessEnv,
): { quiet: boolean; fresh: boolean; base: string | null } | { error: string } {
  const rest = extra.filter((arg) => arg !== '--quiet' && arg !== '--fresh');
  const quiet = extra.includes('--quiet') || env.VIBENCH_TEST_QUIET === '1';
  const fresh = extra.includes('--fresh') || env.VIBENCH_TEST_FRESH === '1';
  const selectable = command === 'hosted' || command === 'unit';
  if (!rest.length) return { quiet, fresh, base: null };
  if (selectable && rest[0] === '--changed' && rest.length <= 2) return { quiet, fresh, base: rest[1] ?? 'HEAD' };
  return {
    error: `根目录的 ${scriptName(command)} 不接受参数（${rest.join(' ')}），只接受 ${selectable ? '--changed [<基准>]、' : ''}--fresh、--local 和 --quiet。只跑某个文件：到它的包目录里运行 pnpm test test/<文件>。`,
  };
}

// ---- --quiet ----

/**
 * Quiet mode, for when the machine has other work to do: one package at a time (the default is four), one worker
 * in each package's runner and two for the Server's. Measured 11-16 on the 10-core Mac, sampling the process
 * group: our processes at most 1.8 busy cores and 10 processes (the default 5 and 50). Since the Server's sessions
 * moved onto the device engine (B9, 12-10) its tests take about five times as long: on one worker 16-18.5 minutes
 * at 0.6 cores (KI-172, measured 12-14), which left the other packages too little of the 20 minutes. Two workers,
 * measured 12-14 on the 4 packages one --changed run picked: the Server 9 minutes, the run 12 minutes at about 1
 * core on average; the peak was not sampled the way the 1.8 was. Not measured, estimated: 14-15 minutes for the 11
 * packages a wider --changed run picked (12-14), a little more for all 15 packages with tests.
 * - --stream: one package at a time, pnpm would hand the output over without the package's name in front of each
 *   line; with it the log and the failure lines read as they do by default.
 * - VITEST_MAX_WORKERS: Vitest applies it after reading each config, over the package's own maxWorkers and over
 *   the e2e's fileParallelism: false. 1 is not above any package's own limit; 2 would make the e2e files parallel.
 * - BUN_OPTIONS: bun test already runs its files one after another in one process; --max-concurrency (default 20)
 *   caps the describe.concurrent tests. The Dispatcher takes as long, the cli twice as long (37 s to 74 s alone)
 *   without its bursts of freshly compiled binaries.
 * - VIBENCH_TEST_WORKERS: the worker processes of a package whose bun test runs its files in parallel (the Server's
 *   `bun test --parallel`, half the cores by default; 2, see above); BUN_OPTIONS cannot lower it, the script's own
 *   flag comes later.
 * node --test is left alone: the scripts' tests are one file, and the deploy files overlap little.
 */
export function quietGroup(group: Group, env: NodeJS.ProcessEnv = process.env): Group {
  const quietEnv = {
    VITEST_MAX_WORKERS: '1',
    BUN_OPTIONS: [env.BUN_OPTIONS, '--max-concurrency=1'].filter(Boolean).join(' '),
    VIBENCH_TEST_WORKERS: '2',
  };
  return {
    ...group,
    limitSeconds: group.quietLimitSeconds ?? group.limitSeconds,
    steps: group.steps.map((step) => ({
      ...step,
      args: step.args.flatMap((arg) =>
        arg.startsWith('--workspace-concurrency=') ? ['--workspace-concurrency=1', '--stream'] : [arg],
      ),
      env: { ...step.env, ...quietEnv },
    })),
  };
}

function quietLine(groups: Group[]): string {
  const longer = groups
    .filter((g) => g.quietLimitSeconds)
    .map((g) => `${scriptName(g.name)} 的时限从 ${g.limitSeconds / 60} 分钟放宽到 ${g.quietLimitSeconds! / 60} 分钟`);
  return `安静模式：包一个接一个跑，每个包的 Vitest 只用 1 个 worker、Bun 一次只跑 1 条测试，Server 的 bun test 用 2 个工作进程（--workspace-concurrency=1、VITEST_MAX_WORKERS=1、BUN_OPTIONS=--max-concurrency=1、VIBENCH_TEST_WORKERS=2），比平时慢${longer.length ? `，${longer.join('、')}` : ''}。`;
}

// ---- --changed ----

const VERSION_FILE = 'packages/connection/src/version.ts';

/**
 * The paths changed from `base` to the working tree, uncommitted and untracked files included; null when
 * `base` is no commit here. A version.ts whose diff only moves API_VERSION is given as API_VERSION_ONLY.
 */
export function changedPaths(root: string, base: string): string[] | null {
  if (spawnSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { cwd: root }).status !== 0)
    return null;
  const listed = [
    ...git(root, ['diff', '--name-only', '--no-renames', '-z', base]).split('\0'),
    ...git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0'),
  ].filter(Boolean);
  const paths = [...new Set(listed)].sort();
  const version = paths.indexOf(VERSION_FILE);
  if (version >= 0 && onlyApiVersion(git(root, ['diff', base, '--', VERSION_FILE]))) paths[version] = API_VERSION_ONLY;
  return paths;
}

/** What the page shows: its components and styles, the stories and the browser tests. */
const PAGES = /^apps\/web\/(src\/.*\.(tsx|css)$|src\/storybook\/|\.storybook\/|test\/[^/]*\.test\.tsx$)/;
const RELEASE_SCRIPTS = /^(deploy\/|deploy_all\.sh$)/;

/** The root commands besides `pnpm test --changed` that the changed paths call for, with why; none: no lines. */
export function alsoRun(root: string, base: string): string[] {
  const paths = (changedPaths(root, base) ?? []).filter((path) => !path.endsWith('.md'));
  const pages = paths.filter((path) => PAGES.test(path));
  const hosted = paths.filter((path) => select([path]).picked.size > 0);
  const release = paths.filter((path) => RELEASE_SCRIPTS.test(path));
  const lines = [
    pages.length && `  pnpm test:stories：改的是核心页面或相关交互时跑（${named(pages)}）`,
    hosted.length && `  pnpm test:hosted --changed：基准和这次一样，改到了托管专属的代码（${named(hosted)}）`,
    release.length && `  pnpm test:deploy：总在本机跑，约 4 分钟，不和别的测试叠着（${named(release)}）`,
  ].filter((line) => typeof line === 'string');
  return lines.length ? ['这次改动另外要跑（一条跑完再跑下一条）：', ...lines] : [];
}

/** Top-level advisory boundary: git/matching failures never change a test command's exit code. */
export function printChecklist(root: string, base: string, say: (line: string) => void, command = 'hosted'): void {
  try {
    const change = changeSince(root, base);
    const notes = pitfallNotes(root);
    const missing = missingPaths(root, notes).map(({ note, path }) => `  ${note.file}：${path}\n`);
    if (missing.length)
      say(`复盘的 paths 里有对不上的路径，顺手改好（文件改名或删掉了；目录要以 / 结尾）：\n${missing.join('')}`);
    if (change.paths.every(isDocument)) return;
    if (command === 'unit') for (const line of alsoRun(root, base)) say(`${line}\n`);
    say(`${formatChecklist(matchChecklist(change), noteLines(matchNotes(notes, change.paths)))}\n`);
  } catch (error) {
    say(`清单提示不可用：${error instanceof Error ? error.message.split('\n')[0] : String(error)}\n`);
  }
}

const checkName = (check: Check) =>
  check === 'web-build' ? 'Web test:build' : check === 'relay-slow' ? '中转 test:slow' : `test/${check}.test.ts`;

/** The steps for these checks: the e2e files in one vitest run, then the Web's build checks and the relay's slow test. */
export function hostedSteps(checks: Check[]): Step[] {
  const files = checks.filter((c) => c !== 'web-build' && c !== 'relay-slow').map((c) => `test/${c}.test.ts`);
  const steps: Step[] = [];
  if (files.length)
    steps.push(
      pnpm(
        `pnpm --dir apps/e2e test:hosted ${files.join(' ')}`,
        ['--dir', 'apps/e2e', 'test:hosted', ...files],
        'hosted:hosted-e2e',
      ),
    );
  for (const check of ['web-build', 'relay-slow'] as const)
    if (checks.includes(check)) steps.push(HOSTED_SUITES[check]);
  return steps;
}

/** What `pnpm test:hosted --changed <base>` runs (null: nothing) and the lines that say why. */
export function hostedChanged(root: string, base: string): { group: Group | null; lines: string[] } {
  const paths = changedPaths(root, base);
  if (paths === null) return { group: GROUPS.hosted, lines: [`--changed：${base} 不是本地的提交，安全起见全部运行。`] };
  const { picked, unknown } = select(paths);
  const lines = [`--changed：${base} 到工作区有 ${paths.length} 个文件改动（含未提交、未跟踪的）。`];
  if (unknown.length)
    lines.push(`没有规则认得的路径，不为它们运行（规则在 apps/e2e/src/hosted-changes.ts）：${unknown.join('、')}`);
  if (!picked.size) return { group: null, lines: [...lines, '没有相关改动，不运行托管检查。'] };
  lines.push('挑中：');
  for (const [check, why] of picked) lines.push(`  ${checkName(check)} ← ${why.join('；')}`);
  const left = CHECKS.filter((c) => !picked.has(c));
  if (left.length) lines.push(`没挑中：${left.map(checkName).join('、')}`);
  return { group: { ...GROUPS.hosted, steps: hostedSteps([...picked.keys()]) }, lines };
}

// ---- pnpm test --changed ----

/**
 * A package that, when only a change in `by` brings it along, runs just these files: the ones that load `by`. The cli
 * loads the Server behind one hidden entry (apps/cli/src/entries.ts).
 */
const ONLY_WHEN_PULLED: Record<string, { by: string; what: string; files: string[] }> = {
  'apps/cli': {
    by: 'apps/server',
    what: '用到 Server 的',
    files: ['test/entries.test.ts', 'test/build.test.ts', 'test/admin/config.test.ts'],
  },
};

/**
 * The cli's test that compiles the command line twice (about 25 s): `--changed` leaves it out unless the change can
 * break what only the compiled one shows: how it starts, parses its arguments, updates itself, hands over to the
 * commands it loads, and is built and installed; or what the test itself uses.
 */
const BINARY = {
  dir: 'apps/cli',
  file: 'test/binary.test.ts',
  paths: [
    /^apps\/cli\/src\/(main|args|update|entries|version|client|client-args|client-mode|login|flock|skill|host-refusal|legacy|licenses|create-issue|work-report)\.ts$/,
    /^apps\/cli\/src\/admin\/(cli|commands|home|config|status|update-entry|updater|uninstall[\w-]*)\.ts$/,
    /^apps\/cli\/scripts\//,
    /^apps\/cli\/test\/(binary\.test\.ts$|support\/|admin\/support\/)/,
    /^deploy\//,
  ],
  env: { VIBENCH_TEST_BINARY: 'skip' },
};

/** The changed files that BINARY's test is for; the cli's package.json unless only its version moved. */
function binaryChanges(root: string, base: string, paths: string[]): string[] {
  const manifest = `${BINARY.dir}/package.json`;
  const content = (text: string) => JSON.stringify({ ...JSON.parse(text), version: '' });
  const rebuilt = () => {
    const before = spawnSync('git', ['show', `${base}:${manifest}`], { cwd: root, encoding: 'utf8' });
    if (before.status !== 0 || !existsSync(join(root, manifest))) return true;
    return content(before.stdout) !== content(readFileSync(join(root, manifest), 'utf8'));
  };
  return paths.filter((path) =>
    path === manifest ? rebuilt() : !path.endsWith('.md') && BINARY.paths.some((re) => re.test(path)),
  );
}

/** What raising API_VERSION changes in packages/connection: nobody else's tests look at it. */
const API_VERSION_FILES = [API_VERSION_ONLY, 'packages/connection/contracts/api-history.json'];

const named = (paths: string[]) => `${paths.slice(0, 3).join('、')}${paths.length > 3 ? ` 等 ${paths.length} 个` : ''}`;

/**
 * What `pnpm test --changed <base>` runs (null: nothing) and the lines that say why: the packages with changes
 * other than documents, with the packages that depend on them or load their source by path (LOADED_BY_PATH), some of
 * those only in part (ONLY_WHEN_PULLED, BINARY); packages/connection without them when only API_VERSION went up in it; the
 * scripts' tests when scripts/ changed; everything when the root configuration did.
 */
export function unitChanged(root: string, base: string): { group: Group | null; lines: string[] } {
  const paths = changedPaths(root, base);
  if (paths === null) return { group: GROUPS.unit, lines: [`--changed：${base} 不是本地的提交，安全起见全部运行。`] };
  const lines = [`--changed：${base} 到工作区有 ${paths.length} 个文件改动（含未提交、未跟踪的）。`];
  const config = paths.filter((path) => ROOT_CONFIG.includes(path));
  if (config.length)
    return { group: GROUPS.unit, lines: [...lines, `根目录的配置改了（${config.join('、')}），全部运行。`] };

  const dirs = packageDirs(root);
  const byPackage = new Map<string, string[]>();
  const scripts: string[] = [];
  const inConnection = paths.filter((path) => path.startsWith('packages/connection/') && !path.endsWith('.md'));
  const versionOnly = paths.includes(API_VERSION_ONLY) && inConnection.every((path) => API_VERSION_FILES.includes(path));
  for (const path of paths.map((p) => p.replace(/#.*$/, ''))) {
    if (path.endsWith('.md') || path.startsWith('kb/')) continue;
    if (path.startsWith('scripts/')) scripts.push(path);
    const dir = dirs.find((d) => path.startsWith(`${d}/`));
    if (dir) byPackage.set(dir, [...(byPackage.get(dir) ?? []), path]);
  }
  const binary = dirs.includes(BINARY.dir) ? binaryChanges(root, base, paths) : [];
  /** Whether the cli runs as a package, with the compiled one or without. */
  let withPackage = false;
  if (!byPackage.size && !scripts.length && !binary.length) return { group: null, lines: [...lines, '没有要跑单元测试的改动。'] };

  const steps: Step[] = [];
  if (byPackage.size) {
    const packages = [...byPackage.keys()].sort();
    const readers = new Map<string, string[]>();
    for (const dir of packages)
      for (const reader of LOADED_BY_PATH[dir] ?? [])
        if (!byPackage.has(reader)) readers.set(reader, [...(readers.get(reader) ?? []), dir]);
    const alone = (dir: string) => versionOnly && dir === 'packages/connection';
    const pulled = partlyPulled(
      root,
      packages.filter((dir) => !alone(dir)),
    );
    const filters = [
      ...packages.flatMap((dir) => ['--filter', alone(dir) ? `./${dir}` : `...{./${dir}}`]),
      ...[...readers.keys()].flatMap((reader) => ['--filter', `./${reader}`]),
      ...pulled.flatMap((dir) => ['--filter', `!./${dir}`]),
    ];
    lines.push(
      '跑这些包和依赖它们的包：',
      ...packages.map(
        (dir) =>
          `  ${dir}（${named(byPackage.get(dir)!)}${alone(dir) ? '，只加了接口版本号，不带依赖它的包' : ''}）`,
      ),
      ...[...readers].map(([reader, from]) => `  ${reader}（它的测试按路径引用 ${from.join('、')} 的源码）`),
      ...pulled.map((dir) => {
        const { what, files } = ONLY_WHEN_PULLED[dir]!;
        return `  ${dir}（只跑${what} ${files.length} 个文件）`;
      }),
    );
    const reached = withDependencies(declaredPackages(root), [BINARY.dir]);
    withPackage = !pulled.includes(BINARY.dir) && packages.some((dir) => !alone(dir) && reached.has(dir));
    const without = withPackage && !binary.length;
    if (without) lines.push(`  ${BINARY.dir} 的 ${BINARY.file.replace(/^test\//, '')} 不跑：没改到它守的文件，发布前必跑`);
    steps.push({
      label: `pnpm -r --no-bail test ${filters.join(' ')}`,
      command: 'pnpm',
      args: [...PACKAGE_TESTS, ...filters, 'test'],
      pnpmSummary: true,
      ...(without && { env: BINARY.env }),
    });
    for (const dir of pulled) {
      const { files } = ONLY_WHEN_PULLED[dir]!;
      steps.push(pnpm(`pnpm --dir ${dir} test ${files.join(' ')}`, ['--dir', dir, 'test', ...files], dir));
    }
  }
  if (binary.length && !withPackage) {
    lines.push(`  ${BINARY.dir} 的 ${BINARY.file.replace(/^test\//, '')}（${named(binary)}）`);
    steps.push(pnpm(`pnpm --dir ${BINARY.dir} test ${BINARY.file}`, ['--dir', BINARY.dir, 'test', BINARY.file], BINARY.dir));
  }
  if (scripts.length) {
    lines.push(`  根目录脚本（${named(scripts)}）`);
    steps.push(SCRIPT_TESTS);
  }
  return { group: { ...GROUPS.unit, steps }, lines };
}

/** The packages of ONLY_WHEN_PULLED that these changed ones bring along through `by` and nothing else. */
function partlyPulled(root: string, changed: string[]): string[] {
  const declared = declaredPackages(root);
  return Object.entries(ONLY_WHEN_PULLED).flatMap(([dir, { by }]) => {
    const reaches = (packages: Set<string>) => changed.some((path) => packages.has(path));
    const partly =
      reaches(withDependencies(declared, [dir])) && !reaches(withDependencies(declared, [dir], [dir, by]));
    return partly ? [dir] : [];
  });
}

// ---- what passed before ----

/** A package's script is part of its directory, which the key has: only what the step adds to it counts. */
const packageUnit = (name: string): Unit => ({ name, command: 'test' });
/** What a package has passed when this step ran it. */
const ranUnit = (name: string, step: Step): Unit =>
  name === BINARY.dir && step.env?.VIBENCH_TEST_BINARY ? { name, command: `test 不含 ${BINARY.file}` } : packageUnit(name);
const stepUnit = (step: Step): Unit => ({ name: step.unit!, command: [step.command, ...step.args].join(' ') });

/** The groups without what passed on this very code before, and a line for each of those. */
function withoutPassed(
  groups: Group[],
  code: Code,
  store: PassedStore,
  scopeOf: typeof pnpmScope,
): { groups: Group[]; lines: string[] } {
  const lines: string[] = [];
  const passed = (units: Unit[]) => {
    const found = passedBefore(units, code, store);
    for (const [name, pass] of found)
      lines.push(`${name}：同一份代码 ${passedAt(pass, store.now())} 在${pass.host}通过，跳过`);
    return found;
  };
  const left = (step: Step): Step[] => {
    if (step.unit) return passed([stepUnit(step)]).size ? [] : [step];
    const scope = step.pnpmSummary ? scopeOf(code.root, step.args) : null;
    if (!scope) return [step];
    // All of a package's tests stand for a part of them.
    const whole = passed(scope.map(packageUnit));
    const rest = scope.map((name) => ranUnit(name, step)).filter((unit) => unit.command !== 'test');
    const done = [...whole.keys(), ...passed(rest.filter(({ name }) => !whole.has(name))).keys()];
    if (done.length === scope.length) return [];
    const without = done.flatMap((dir) => ['--filter', `!./${dir}`]);
    return [{ ...step, args: [...step.args.slice(0, -1), ...without, ...step.args.slice(-1)] }];
  };
  const rest = groups.map((group) => ({ ...group, steps: group.steps.flatMap(left) }));
  return { groups: rest.filter((group) => group.steps.length), lines };
}

function passedAt({ at }: Pass, now: number): string {
  const [then, today] = [stamp(new Date(at)), stamp(new Date(now))];
  const time = `${then.slice(9, 11)}:${then.slice(11, 13)}`;
  return then.slice(0, 8) === today.slice(0, 8) ? time : `${then.slice(4, 6)}-${then.slice(6, 8)} ${time}`;
}

/** What of these steps passed: the packages by pnpm's own summary, which a step ended early does not have. */
function passedUnits(steps: { step: Step; result: StepResult }[]): Unit[] {
  return steps.flatMap(({ step, result }) => {
    if (step.unit) return stepFailed(result) ? [] : [stepUnit(step)];
    return (result.packages ?? []).filter((p) => p.ok).map((p) => ranUnit(p.name, step));
  });
}

// ---- output ----

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const FAILURE = [/(^|\s)FAIL\s/, /^(?:\S+ test: )?\s*×\s/, /\(fail\)/, /\bnot ok\b/, /✖/];
/** bun test's header before a file's output, after pnpm's `apps/server test: ` when there is one. */
const FILE_HEADER = /^(.*?)(\S+\.test\.[cm]?[jt]sx?):$/;
/** After its last file bun test lists the failures of them all once more, without their files. */
const BUN_RECAP = /^(.*?)\d+ tests? failed:$/;
const VITEST_FAILED_FILE = /^\s*FAIL\s.*?(\S+\.(?:test|stories)\.[cm]?[jt]sx?)(?:\s|$)/;
/** Vitest's line for a file, or case by case (--reporter=verbose) for each; bun test's for a case. */
const VITEST_FILE_TIME = /^\s*[✓❯×]\s.*?(\S+\.test\.[cm]?[jt]sx?) (?:\(\d+ tests?[^)]*\)|> .*) (\d+)ms$/;
const BUN_CASE_TIME = /^\((?:pass|fail)\) .*\[([\d.]+)ms\]$/;
const NODE_FAILED_FILE = /^\s*test at (\S+\.test\.[cm]?[jt]s):\d/;
/** bun test's error outside any test (a timer's throw, a rejection after the tests): it prints no (fail) line. */
const BETWEEN_TESTS = /^(.*?)# Unhandled error between tests$/;

/**
 * pnpm -r's lines for a package: `<dir> test$ <script>` when it starts, then each line of its output as
 * `<dir> test: <line>`, and `<dir> test: Done` when it exits with 0 (`Failed` otherwise). The package's own output
 * can say Done or Failed under the same prefix: only the last of its lines is pnpm's.
 */
const PNPM_START = /^(\S+) test\$ (.*)$/;
const PNPM_LINE = /^(\S+) test: ?(.*)$/;
type Runner = 'bun' | 'vitest';
/** A part's result line, printed once its tests are over: bun test's `Ran …`, Vitest's `Tests …`. */
const RESULT: [Runner, RegExp][] = [
  ['bun', /^\s*(Ran \d+ tests? across .*)$/],
  ['vitest', /^\s*(Tests\s+\d.*)$/],
];
/** A count of failures: bun test's `N fail`, Vitest's `Test Files N failed` or `Tests N failed`. */
const FAILING: [Runner, RegExp][] = [
  ['bun', /^\s*([1-9]\d* fail)$/],
  ['vitest', /^\s*((?:Test Files|Tests)\s+[1-9]\d* failed\b.*)$/],
];
const BETWEEN = '# Unhandled error between tests';

/** The runner of a test script's last part: `vitest run … && bun test …` is finished by bun test's result line. */
function lastRunner(script: string): Runner | undefined {
  const bun = script.lastIndexOf('bun test');
  const vitest = script.lastIndexOf('vitest');
  return bun < 0 && vitest < 0 ? undefined : bun > vitest ? 'bun' : 'vitest';
}

type Seen = { runner: Runner; text: string; at: number };
type PackageLog = { last?: Runner; result?: Seen; failing?: Seen; between: boolean; end?: 'Done' | 'Failed' };
const firstMatch = (patterns: [Runner, RegExp][], rest: string, at: number): Seen | undefined => {
  for (const [runner, re] of patterns) {
    const m = re.exec(rest);
    if (m) return { runner, text: m[1]!.replace(/\s+/g, ' '), at };
  }
  return undefined;
};

/**
 * Collects the lines of a step's output as it arrives: the failure lines (deduplicated, at most 40), the last few,
 * and each package of a pnpm -r run.
 */
class Lines {
  failures = new Set<string>();
  failedFiles = new Map<string, { dir?: string; file: string }>();
  fileTimes = new Map<string, FileTime>();
  tail: string[] = [];
  #packages = new Map<string, PackageLog>();
  #count = 0;
  #partial = new Map<string, string>();
  /** The test file bun test last named, by the pnpm prefix it came under. */
  #files = new Map<string, string>();

  push(chunk: string, stream = 'out'): void {
    const lines = ((this.#partial.get(stream) ?? '') + chunk).split('\n');
    this.#partial.set(stream, lines.pop()!);
    for (const line of lines) this.#line(line);
  }

  end(): void {
    for (const rest of this.#partial.values()) if (rest) this.#line(rest);
    this.#partial.clear();
  }

  #line(raw: string): void {
    const line = raw.replace(ANSI, '').replace(/\r/g, '').trimEnd();
    if (!line.trim()) return;
    this.tail.push(line);
    if (this.tail.length > TAIL_LINES) this.tail.shift();
    const header = FILE_HEADER.exec(line);
    if (header) this.#files.set(header[1]!, header[2]!);
    const recap = BUN_RECAP.exec(line);
    if (recap) this.#files.delete(recap[1]!);
    this.#package(line);
    this.#fileTime(line);
    const between = BETWEEN_TESTS.exec(line);
    const failure = between
      ? `${line}: ${this.#files.get(between[1]!) ?? 'file unknown'}`
      : FAILURE.some((re) => re.test(line))
        ? line
        : undefined;
    if (failure === undefined && !NODE_FAILED_FILE.test(line)) return;
    if (failure !== undefined && this.failures.size < MAX_FAILURES) this.failures.add(failure);
    this.#failedFile(line);
  }

  /** Cases that ran at the same time are added up too: bun test tells no time for a file. */
  #fileTime(line: string): void {
    const [, dir, rest] = /^(?:(\S+) test: ?)?(.*)$/.exec(line)!;
    const [, named, vitest] = VITEST_FILE_TIME.exec(rest!) ?? [];
    const file = named ?? this.#files.get(dir ? `${dir} test: ` : '');
    const ms = Number(vitest ?? BUN_CASE_TIME.exec(rest!)?.[1]);
    if (!file || !(ms >= 0)) return;
    const key = `${dir ?? ''} ${file}`;
    this.fileTimes.set(key, { ...(dir && { dir }), file, ms: ms + (this.fileTimes.get(key)?.ms ?? 0) });
  }

  /** Vitest and node name the file in the line, bun test in the last header before it. */
  #failedFile(line: string): void {
    const [, dir, rest] = /^(?:(\S+) test: ?)?(.*)$/.exec(line)!;
    const named = VITEST_FAILED_FILE.exec(rest!) ?? NODE_FAILED_FILE.exec(rest!);
    const bun = /^\s*(\(fail\)|# Unhandled error)/.test(rest!);
    const byHeader = bun ? this.#files.get(dir ? `${dir} test: ` : '') : undefined;
    const file = named?.[1] ?? byHeader;
    if (file) this.failedFiles.set(`${dir ?? ''} ${file}`, { ...(dir && { dir }), file });
  }

  #package(line: string): void {
    const at = this.#count++;
    const start = PNPM_START.exec(line);
    if (start) {
      // Started again: what it printed before no longer tells how this run ends. Map order stays the first start.
      this.#packages.set(start[1]!, { last: lastRunner(start[2]!), between: false });
      return;
    }
    const output = PNPM_LINE.exec(line);
    const p = output && this.#packages.get(output[1]!);
    if (!p) return;
    const rest = output[2]!;
    // Any line after a Done or Failed takes it back: that one was the package's own output.
    p.end = rest === 'Done' || rest === 'Failed' ? rest : undefined;
    p.result = firstMatch(RESULT, rest, at) ?? p.result;
    p.failing ??= firstMatch(FAILING, rest, at);
    if (rest.trim() === BETWEEN) p.between = true;
  }

  /**
   * Passed: the result line of the script's last part, no failures, and pnpm's Done as the package's last line.
   * Failed: a count of failures, then the result line of that part, and Failed as the last line. Anything else did
   * not finish: pnpm also says Failed for the package its time limit ended, a package half through (Vitest done,
   * bun test not) has a result line, and the package's own output can say Done. Failures it showed before it ended
   * go with it, so the rerun looks there first; so does bun test's error between tests, whose run passes its tests
   * and fails.
   */
  progress(): PackageProgress[] {
    return [...this.#packages].map(([name, p]) => {
      const clean = !p.failing && !p.between;
      const passed = p.end === 'Done' && clean && p.last !== undefined && p.result?.runner === p.last;
      const f = p.failing;
      const failed = p.end === 'Failed' && f && p.result?.runner === f.runner && p.result.at >= f.at;
      const failure = f?.text ?? (p.between ? BETWEEN : undefined);
      return {
        name,
        state: passed ? 'passed' : failed ? 'failed' : 'unfinished',
        ...(p.result && { result: p.result.text }),
        ...(!passed && !failed && failure !== undefined && { failure }),
      };
    });
  }
}

export function failureLines(output: string): string[] {
  const lines = new Lines();
  lines.push(output);
  lines.end();
  return [...lines.failures];
}

/** The one package a step ran: pnpm puts no name in front of its lines then, so that its files come without a dir. */
function onlyPackage(step: Step, packages: PackageResult[] | undefined): string | undefined {
  if (step.args[0] === '--dir') return step.args[1];
  return step.pnpmSummary && packages?.length === 1 ? packages[0]!.name : undefined;
}

/** The commands that run only the files in which a step failed. */
export function rerunCommands(
  step: Step,
  files: NonNullable<StepResult['failedFiles']>,
  packages?: PackageResult[],
): string[] {
  const only = onlyPackage(step, packages);
  return files.flatMap(({ dir = only, file }) => {
    if (step.pnpmSummary) return dir ? [`pnpm --dir ${dir} test ${file}`] : [];
    if (step.command === 'node') return [`mise exec -- node --test ${file}`];
    if (step.unit === 'stories' && STORY_SHARD.test(file))
      return [`VIBENCH_STORY_SHARDS=3 pnpm --dir apps/web test:stories ${file}`];
    return step.args[0] === '--dir' ? [`pnpm ${step.args.slice(0, 3).join(' ')} ${file}`] : [];
  });
}

export function failedFiles(output: string): NonNullable<StepResult['failedFiles']> {
  const lines = new Lines();
  lines.push(output);
  lines.end();
  return [...lines.failedFiles.values()];
}

export function fileTimes(output: string): FileTime[] {
  const lines = new Lines();
  lines.push(output);
  lines.end();
  return [...lines.fileTimes.values()];
}

export function packageProgress(output: string): PackageProgress[] {
  const lines = new Lines();
  lines.push(output);
  lines.end();
  return lines.progress();
}

// ---- node version ----

export function nodeVersionProblem(miseToml: string, nodeVersion: string): string | null {
  const want = /^\s*node\s*=\s*"(\d+)/m.exec(miseToml)?.[1];
  const have = nodeVersion.replace(/^v/, '');
  if (!want || have.split('.')[0] === want) return null;
  return `Node ${have} 不是 mise.toml 固定的 ${want}。用 mise 运行：mise exec -- pnpm <命令>（根目录 package.json 的测试脚本自带 mise exec --）。`;
}

// ---- steps ----

/** Runs one step in its own process group, so a time limit or an abort ends everything it started. */
const PERL = '/usr/bin/perl';
/**
 * Runs a step's command and, once it has ended, writes the CPU seconds (user, system) of every process under
 * it that was waited for into the file named first: times() counts the children of the children too. Only this
 * parent ignores SIGTERM and SIGINT, after the fork, so the group's signals still end the command and the parent
 * then leaves the way it did: exit code, signal and the SIGKILL after the grace period are as without it. A
 * process nobody waits for (one left to launchd) is not counted.
 */
const CPU_WRAPPER = [
  'my $out = shift @ARGV;',
  'my $pid = fork() // die "fork: $!\\n";',
  'if ($pid == 0) { exec { $ARGV[0] } @ARGV; print STDERR "cannot run $ARGV[0]: $!\\n"; exit 127; }',
  "$SIG{TERM} = $SIG{INT} = 'IGNORE';",
  'waitpid($pid, 0);',
  'my $status = $?;',
  'my (undef, undef, $cu, $cs) = times;',
  'if (open(my $fh, ">", $out)) { print $fh "$cu $cs\\n"; close $fh; }',
  "if ($status & 127) { $SIG{TERM} = $SIG{INT} = 'DEFAULT'; kill($status & 127, $$); exit 128 + ($status & 127); }",
  'exit($status >> 8);',
].join('\n');

/** What the wrapper wrote, removing its file; undefined when it wrote nothing (it was killed). */
function takeCpu(path: string): StepResult['cpu'] {
  if (!existsSync(path)) return undefined;
  const [user, sys] = readFileSync(path, 'utf8').trim().split(/\s+/).map(Number);
  rmSync(path, { force: true });
  if (!Number.isFinite(user) || !Number.isFinite(sys)) return undefined;
  return { userMs: Math.round(user * 1000), sysMs: Math.round(sys * 1000) };
}

export function runStep(
  step: Step,
  opts: {
    lockDir?: string | null;
    cwd: string;
    limitMs: number;
    graceMs?: number;
    onOutput?: (chunk: string) => void;
    signal?: AbortSignal;
    env?: Record<string, string>;
  },
): Promise<StepResult> {
  const started = Date.now();
  const lines = new Lines();
  // The same Node as this script (already checked against mise.toml), whatever comes first on PATH.
  const command = step.command === 'node' ? process.execPath : step.command;
  const cpuFile = existsSync(PERL) ? join(tmpdir(), `vibench-step-cpu-${randomUUID()}`) : undefined;
  const child = spawn(
    cpuFile ? PERL : command,
    cpuFile ? ['-e', CPU_WRAPPER, cpuFile, command, ...step.args] : step.args,
    {
      cwd: opts.cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...step.env, ...opts.env, ...(opts.lockDir ? { VIBENCH_TEST_LOCKED: '1' } : {}) },
    },
  );
  if (opts.lockDir && child.pid) trackGroup(opts.lockDir, child.pid);
  let timedOut = false;
  let aborted = false;
  let killTimer: NodeJS.Timeout | undefined;

  const stop = () => {
    if (killTimer || child.exitCode !== null || child.signalCode !== null) return;
    signalGroup(child.pid, 'SIGTERM');
    killTimer = setTimeout(() => signalGroup(child.pid, 'SIGKILL'), opts.graceMs ?? 5000);
  };
  const limit = setTimeout(
    () => {
      timedOut = true;
      stop();
    },
    Math.max(opts.limitMs, 0),
  );
  const onAbort = () => {
    aborted = true;
    stop();
  };
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  for (const [name, stream] of [
    ['out', child.stdout],
    ['err', child.stderr],
  ] as const) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      lines.push(chunk, name);
      opts.onOutput?.(chunk);
    });
  }

  return new Promise((resolve) => {
    const finish = (code: number | null, signal: string | null) => {
      clearTimeout(limit);
      clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      lines.end();
      const cpu = cpuFile && takeCpu(cpuFile);
      const progress = lines.progress();
      resolve({
        code,
        signal,
        ms: Date.now() - started,
        timedOut,
        aborted,
        tail: lines.tail,
        failures: [...lines.failures],
        ...(lines.failedFiles.size && { failedFiles: [...lines.failedFiles.values()] }),
        ...(lines.fileTimes.size && { fileTimes: [...lines.fileTimes.values()] }),
        ...(progress.length && { progress }),
        ...(cpu && { cpu }),
      });
    };
    child.on('error', (error) => {
      opts.onOutput?.(`${error.message}\n`);
      finish(127, null);
    });
    child.on('exit', (code, signal) => {
      // Normally the pipes close right after; a leftover grandchild holding them open does not keep the step waiting.
      const grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code, signal);
      }, 3000);
      child.on('close', () => {
        clearTimeout(grace);
        finish(code, signal);
      });
    });
  });
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone.
  }
}

/** pnpm -r --report-summary writes how each package did into the workspace root, when it ends on its own. */
const PNPM_SUMMARY = 'pnpm-exec-summary.json';

function readPnpmSummary(root: string): PackageResult[] | undefined {
  const file = join(root, PNPM_SUMMARY);
  let data: { executionStatus?: Record<string, { status: string; duration?: number; error?: { exitCode?: number } }> };
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  rmSync(file, { force: true });
  return Object.entries(data.executionStatus ?? {}).map(([dir, s]) => ({
    name: relative(root, dir) || dir,
    ok: s.status === 'passed',
    ms: s.duration ?? 0,
    exitCode: s.error?.exitCode,
  }));
}

/**
 * The package dirs a pnpm -r step with these arguments runs `test` in: what `pnpm ls` gives for its --filter
 * arguments, less the root and the packages without a test script. Null when pnpm cannot list them.
 * Top-level advisory boundary: only the summary of a step that ended early uses it.
 */
export function pnpmScope(root: string, args: string[]): string[] | null {
  const filters = args.flatMap((arg, i) => (arg === '--filter' && args[i + 1] ? ['--filter', args[i + 1]!] : []));
  const r = spawnSync('pnpm', ['-r', ...filters, 'ls', '--depth', '-1', '--json'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) return null;
  try {
    const base = realpathSync(root);
    const dirs = (JSON.parse(r.stdout) as { path: string }[])
      .map((p) => relative(base, realpathSync(p.path)))
      .filter((dir) => dir && JSON.parse(readFileSync(join(base, dir, 'package.json'), 'utf8')).scripts?.test);
    return dirs.length ? dirs : null;
  } catch {
    return null;
  }
}

// ---- what grows ----

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
/** `it(`, `test(`, and their it.each(…), test.skipIf(…). */
const CASE = /^\s*(?:it|test)(?:\.\w+(?:<.*>)?(?:\([^)]*\))?)*\(/;
const SLOW_MS = 5000;
const SLOW_LISTED = 10;
/** Draws every story one after another: how long it takes is not up to a change in it. */
const STORY_SHARD = /^test\/stories-[123]\.test\.tsx$/;

/** The lines with a case that the change since `base` adds to test files, by package or top directory, most first. */
export function addedCases(root: string, base: string): { where: string; count: number }[] {
  const counts = new Map<string, number>();
  const count = (path: string, lines: string[]) => {
    const where = /^(?:(?:apps|packages)\/)?[^/]+/.exec(path)![0];
    const added = TEST_FILE.test(path) ? lines.filter((line) => CASE.test(line)).length : 0;
    if (added) counts.set(where, (counts.get(where) ?? 0) + added);
  };
  let path = '';
  const lines = new Map<string, string[]>();
  for (const line of git(root, ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '-U0', base]).split('\n'))
    if (line.startsWith('+++ ')) path = line.slice(6);
    else if (line.startsWith('+')) lines.set(path, [...(lines.get(path) ?? []), line.slice(1)]);
  for (const [file, added] of lines) count(file, added);
  for (const file of git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0'))
    if (TEST_FILE.test(file)) count(file, readFileSync(join(root, file), 'utf8').split('\n'));
  return [...counts].map(([where, n]) => ({ where, count: n })).sort((a, b) => b.count - a.count);
}

/** Two hints that never fail a run; each only when there is something to say. */
function growthLines(root: string, base: string, steps: { step: Step; result: StepResult }[]): string[] {
  const paths = changedPaths(root, base);
  if (!paths) return [];
  const out: string[] = [];
  const added = addedCases(root, base);
  const total = added.reduce((sum, { count }) => sum + count, 0);
  if (total)
    out.push(`这次改动新增 ${total} 条用例（${added.map(({ where, count }) => `${where} ${count}`).join('、')}）。`);
  const slow = steps
    .flatMap(({ step, result }) => {
      const own = onlyPackage(step, result.packages);
      return (result.fileTimes ?? []).map(({ dir = own, file, ms }) => ({ path: dir ? `${dir}/${file}` : file, ms }));
    })
    .filter(({ path, ms }) => ms > SLOW_MS && !/^apps\/web\/test\/stories(?:-[123])?\.test\.tsx$/.test(path))
    .map((file) => ({ ...file, changed: paths.includes(file.path) }))
    .sort((a, b) => Number(b.changed) - Number(a.changed) || b.ms - a.ms);
  const listed = slow.slice(0, Math.max(SLOW_LISTED, slow.filter(({ changed }) => changed).length));
  const names = listed.map(
    ({ path, ms, changed }) => `${path} ${formatDuration(ms)}${changed ? '（本次改动过）' : ''}`,
  );
  if (slow.length)
    out.push(`超过 5 秒的文件：${names.join('、')}${slow.length > listed.length ? ` 等 ${slow.length} 个` : ''}`);
  return out;
}

/** Top-level advisory boundary: hints that cannot be made are left out. */
function growth(root: string, base: string, steps: { step: Step; result: StepResult }[]): string[] {
  try {
    return growthLines(root, base, steps);
  } catch (error) {
    return [`新增用例数和慢文件没取到（${error instanceof Error ? error.message.split('\n')[0] : String(error)}）`];
  }
}

// ---- summary ----

export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

function stepFailed(r: StepResult): boolean {
  return r.skipped || r.timedOut || r.aborted || r.code !== 0;
}

function formatSummary(
  title: string,
  ran: { group: Group; limitMs: number; steps: { step: Step; result: StepResult }[] }[],
  ms: number,
  log: string,
  /** Whether what passed is on record, so that the same command runs only the rest. */
  recorded: boolean,
  hints: string[],
): string {
  const failed = ran.some((g) => g.steps.some((s) => stepFailed(s.result)));
  const aborted = ran.some((g) => g.steps.some((s) => s.result.aborted));
  const measured = ran.flatMap((g) => g.steps.flatMap((s) => (s.result.cpu ? [cpuMs(s.result.cpu)] : [])));
  const total = measured.length
    ? `，${formatCpu(
        measured.reduce((a, b) => a + b, 0),
        ms,
      )}（本机 ${availableParallelism()} 核）`
    : '';
  const out = [
    '',
    `════ ${title}：${aborted ? '被中断' : failed ? '失败' : '通过'}，总用时 ${formatDuration(ms)}${total}`,
  ];
  for (const { group, limitMs, steps } of ran) {
    if (ran.length > 1) out.push(`── ${group.name}`);
    for (const { step, result: r } of steps) {
      if (r.skipped) {
        out.push(`- ${step.label}：没有运行（${r.aborted ? '已中断' : `时限 ${formatDuration(limitMs)} 已到`}）`);
        continue;
      }
      const status = r.timedOut
        ? `超时（时限 ${formatDuration(limitMs)}）`
        : r.aborted
          ? '中断'
          : r.code === null
            ? `被信号 ${r.signal} 结束`
            : `退出码 ${r.code}`;
      const cpu = r.cpu ? ` · ${formatCpu(cpuMs(r.cpu), r.ms)}` : '';
      out.push(`${stepFailed(r) ? '✗' : '✓'} ${step.label} · ${formatDuration(r.ms)} · ${status}${cpu}`);
      if (r.packages)
        out.push(`    ${r.packages.map((p) => `${p.ok ? '✓' : '✗'} ${p.name} ${formatDuration(p.ms)}`).join('  ')}`);
      else if (step.pnpmSummary && (r.timedOut || r.aborted)) out.push(...progressLines(r.progress ?? [], r.scope));
      if (stepFailed(r) && r.failures.length) out.push('    失败的行：', ...r.failures.map((l) => `      ${l.trim()}`));
      const rerun = stepFailed(r) ? rerunCommands(step, r.failedFiles ?? [], r.packages) : [];
      if (rerun.length) out.push('    只补跑失败的文件：', ...rerun.map((command) => `      ${command}`));
      if (r.timedOut || r.aborted) out.push(`    最后 ${r.tail.length} 行输出：`, ...r.tail.map((l) => `      ${l}`));
    }
  }
  out.push(...hints, `日志：${log}`);
  if (failed && recorded) out.push('再跑同一条命令只会重跑没通过的包。');
  out.push('');
  return out.join('\n');
}

/**
 * pnpm ended before writing pnpm-exec-summary.json: which packages finished, by their result lines, and which did
 * not, under the names of their dirs, where they are run again.
 */
function progressLines(progress: PackageProgress[], scope: string[] | null | undefined): string[] {
  const out: string[] = [];
  const finished = progress.filter((p) => p.state !== 'unfinished');
  if (finished.length)
    out.push(
      '    已跑完的包（按日志里各包的结果行）：',
      ...finished.map((p) => `      ${p.state === 'passed' ? '✓' : '✗'} ${p.name} · ${p.result}`),
    );
  const seen = new Set(progress.map((p) => p.name));
  const unfinished = [
    ...progress.filter((p) => p.state === 'unfinished').map((p) => p.name),
    ...(scope ?? []).filter((dir) => !seen.has(dir)).sort(),
  ];
  if (unfinished.length)
    out.push(`    没跑完的包：${unfinished.join('、')}。只到这些包目录里 pnpm test 补跑，已通过的不用重跑`);
  const failing = progress.filter((p) => p.failure !== undefined);
  if (failing.length)
    out.push(`    其中日志里已见失败，补跑时先查：${failing.map((p) => `${p.name}（${p.failure}）`).join('、')}`);
  if (!scope) out.push('    还没开始的包列不出（pnpm ls 失败），对照日志开头的 Scope 行');
  return out;
}

const cpuMs = (cpu: NonNullable<StepResult['cpu']>) => cpu.userMs + cpu.sysMs;

/** CPU seconds, and the cores they kept busy on average over the wall time. */
function formatCpu(cpu: number, wallMs: number): string {
  return `CPU ${(cpu / 1000).toFixed(1)} 秒，平均 ${(cpu / Math.max(wallMs, 1)).toFixed(1)} 核`;
}

// ---- main ----

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function openLog(dir: string, command: string): { fd: number; path: string } {
  mkdirSync(dir, { recursive: true });
  const base = `${command}-${stamp()}`;
  for (let n = 1; ; n++) {
    const path = join(dir, n === 1 ? `${base}.log` : `${base}-${n}.log`);
    try {
      return { fd: openSync(path, 'wx'), path };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/** Top-level advisory boundary: without a repository to take the code from, everything runs. */
function codeOf(root: string): Code | null {
  try {
    return new Code(root);
  } catch (error) {
    console.error(`通过记录用不了，全部重跑：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    return null;
  }
}

/** Top-level advisory boundary: a pass that is not recorded only runs again. */
function record(units: Unit[], code: Code, store: PassedStore): boolean {
  try {
    recordPassed(units, code, store);
    return true;
  } catch (error) {
    console.error(`没记下通过的包：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    return false;
  }
}

export async function main(
  command: string | undefined,
  o: {
    root?: string;
    groups?: Group[];
    lockDir?: string | null;
    pollMs?: number;
    extra?: string[];
    /** Tests only: a step's run and a pnpm step's scope, without real processes or time limits. */
    runStep?: typeof runStep;
    pnpmScope?: typeof pnpmScope;
    /** Where the passes are recorded; null: nowhere, and nothing is skipped. */
    passed?: PassedStore | null;
  } = {},
): Promise<number> {
  const root = o.root ?? ROOT;
  const run = o.runStep ?? runStep;
  const scopeOf = o.pnpmScope ?? pnpmScope;
  let groups = o.groups ?? groupsFor(command);
  if (!command || !groups) {
    console.error('用法：node scripts/test-run.ts <unit|stories|hosted|deploy|all> [--changed [<基准>]] [--fresh] [--quiet]');
    return 2;
  }
  const args = parseArgs(command, o.extra ?? [], process.env);
  if ('error' in args) {
    console.error(args.error);
    return 2;
  }
  const problem = nodeVersionProblem(readFileSync(join(ROOT, 'mise.toml'), 'utf8'), process.version);
  if (problem) {
    console.error(problem);
    return 2;
  }
  const entry = `${root} ${scriptName(command)}`;
  const inside = enterOnce(entry, process.env);
  if (!inside) {
    console.error(reentryMessage(entry, [], process.env));
    return 2;
  }
  let picked: string[] = [];
  if (args.base !== null) {
    const { group, lines } = command === 'hosted' ? hostedChanged(root, args.base) : unitChanged(root, args.base);
    // Full script tests already check the repository. A package-only or docs-only selection skips those tests.
    if (command === 'unit' && !group?.steps.includes(SCRIPT_TESTS)) {
      const { unknown } = scanTerminology(root);
      if (unknown.length) {
        console.error('术语未分类：\n' + unknown.join('\n'));
        return 1;
      }
    }
    if (!group) {
      console.log([...(args.quiet ? [quietLine([])] : []), ...lines].join('\n'));
      printChecklist(root, args.base, (line) => process.stdout.write(line), command);
      return 0;
    }
    groups = [group];
    picked = lines;
  }
  const store = o.passed === undefined ? passedStore() : o.passed;
  const code = store && codeOf(root);
  if (store && code && !args.fresh) {
    const rest = withoutPassed(groups, code, store, scopeOf);
    if (!rest.groups.length) {
      console.log([...picked, ...rest.lines, `${scriptName(command)}：都在同一份代码上通过过，没有要重跑的`].join('\n'));
      if (args.base !== null) printChecklist(root, args.base, (line) => process.stdout.write(line), command);
      console.log(suggestedTrailer(command, true));
      return 0;
    }
    groups = rest.groups;
    picked = [...picked, ...rest.lines];
  }
  const quiet = args.quiet ? quietLine(groups) : '';
  if (args.quiet) groups = groups.map((group) => quietGroup(group));
  const title = `${scriptName(command)}${args.quiet ? ' --quiet' : ''}`;

  const env = process.env;
  const stream = process.stdout.isTTY || env.VIBENCH_TEST_VERBOSE === '1';
  const override = Number(env.VIBENCH_TEST_LIMIT_SECONDS) || 0;
  let lockDir = HEAVY.has(command) ? (o.lockDir === undefined ? LOCK_DIR : o.lockDir) : null;
  const log = openLog(join(root, 'tmp', 'test-runs'), command);
  const toLog = (s: string) => writeSync(log.fd, s);
  const say = (s: string) => {
    process.stdout.write(s);
    toLog(s);
  };

  const controller = new AbortController();
  const onSignal = (signal: NodeJS.Signals) => controller.abort(signal);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  let finish: ReturnType<typeof sampleLoad> | undefined;
  let started = Date.now();
  const timing = testTiming();
  const ran: { group: Group; limitMs: number; steps: { step: Step; result: StepResult }[] }[] = [];
  try {
    if (quiet) say(`${quiet}\n`);
    say(
      `${title}：完整输出写在 ${log.path}${stream ? '' : '（这里只打印每一步的结果，VIBENCH_TEST_VERBOSE=1 同时打印到屏幕）'}\n`,
    );
    if (picked.length) say(`${picked.join('\n')}\n`);
    if (lockDir) {
      const owner = {
        pid: process.pid,
        command: title,
        cwd: root,
        startedAt: new Date().toISOString(),
        summary: groups.some((g) => g.steps.some((step) => step.pnpmSummary)),
      };
      const onWait = (h: LockOwner) =>
        say(
          `等待 ${h.command}（${h.cwd}，pid ${h.pid}，已跑 ${Math.floor((Date.now() - Date.parse(h.startedAt)) / 60_000)} 分钟）结束（全机最多同时跑两组）\n`,
        );
      const slot = await acquireLock(lockDir, owner, {
        pollMs: o.pollMs,
        onWait,
        onQueue: timing.onQueue,
        signal: controller.signal,
      });
      if (!slot) {
        say(timing.summary() + '\n');
        say('等锁时被中断\n');
        return 130;
      }
      lockDir = slot;
      finish = sampleLoad();
      started = Date.now();
    }
    timing.start();
    for (const group of groups) {
      const limitMs = (override || group.limitSeconds) * 1000;
      const deadline = Date.now() + limitMs;
      const entry = { group, limitMs, steps: [] as { step: Step; result: StepResult }[] };
      ran.push(entry);
      for (const step of group.steps) {
        const left = deadline - Date.now();
        if (left <= 0 || controller.signal.aborted) {
          const result = {
            code: null,
            signal: null,
            ms: 0,
            timedOut: left <= 0,
            aborted: controller.signal.aborted,
            skipped: true,
            tail: [],
            failures: [],
          };
          entry.steps.push({ step, result });
          continue;
        }
        say(`\n▶ ${step.label}\n`);
        // One left by an earlier pnpm (run by hand, or by a runner that died before reading it) would stand in for
        // this step's when its time limit ends it before it writes its own.
        if (step.pnpmSummary) rmSync(join(root, PNPM_SUMMARY), { force: true });
        const result = await run(step, {
          lockDir,
          cwd: root,
          limitMs: left,
          signal: controller.signal,
          env: inside,
          onOutput: stream ? say : toLog,
        });
        if (step.pnpmSummary) result.packages = readPnpmSummary(root);
        if (step.pnpmSummary && !result.packages && (result.timedOut || result.aborted))
          result.scope = scopeOf(root, step.args);
        entry.steps.push({ step, result });
        if (!stream)
          process.stdout.write(`${stepFailed(result) ? '✗' : '✓'} ${step.label} · ${formatDuration(result.ms)}\n`);
      }
    }
    if (finish) say(finish() + '\n');
    say(timing.summary() + '\n');
    const recorded = !!store && !!code && record(passedUnits(ran.flatMap((g) => g.steps)), code, store);
    // A pnpm step ended early says nothing about its packages, so all of them would run again.
    const whole = ran.every((g) => g.steps.every((s) => !s.step.pnpmSummary || s.result.packages));
    const hints = growth(
      root,
      args.base ?? 'HEAD',
      ran.flatMap((g) => g.steps),
    );
    say(formatSummary(title, ran, Date.now() - started, log.path, recorded && whole, hints));
    if (args.base !== null) printChecklist(root, args.base, say, command);
    if (controller.signal.aborted) return controller.signal.reason === 'SIGTERM' ? 143 : 130;
    const failed = ran.some((g) => g.steps.some((s) => stepFailed(s.result)));
    if (!failed) say(`${suggestedTrailer(command, true)}\n`);
    return failed ? 1 : 0;
  } finally {
    if (finish && lockDir) releaseLock(lockDir, process.pid);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    closeSync(log.fd);
  }
}

// ---- where ----

const typed = (command: string, extra: string[]) =>
  [scriptName(command), ...extra.map((arg) => (/^[\w./~-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`))].join(
    ' ',
  );

/**
 * The test machine a root command goes to (null: it runs here) and the line that says which, null when there is
 * nothing to choose: no test machine, test:deploy, or arguments that main refuses.
 */
export function whereToRun(
  command: string | undefined,
  extra: string[],
  root: string,
  env: NodeJS.ProcessEnv,
): { host: string | null; line: string | null } {
  const here = (why?: string) => ({ host: null, line: why ? `在本机跑（${why}）` : null });
  const rest = extra.filter((arg) => arg !== '--local');
  if (!command || !HEAVY.has(command)) return here();
  const args = parseArgs(command, rest, env);
  const host = remoteHost(root, env);
  if ('error' in args || !host) return here();
  if (rest.length < extra.length) return here('--local');
  if (env.VIBENCH_TEST_LOCAL === '1') return here('VIBENCH_TEST_LOCAL=1');
  if (args.base !== null && !(command === 'hosted' ? hostedChanged : unitChanged)(root, args.base).group)
    return here('这次改动没有要跑的测试');
  return { host, line: `在测试机 ${host.replace(/^.*@/, '')} 上跑：${typed(command, rest)}` };
}

/** A root command as typed: `pnpm test status` and `clean`, or a group on the test machine or here. */
export async function start(
  command: string | undefined,
  extra: string[],
  o: { root?: string; lockDir?: string | null; pollMs?: number } = {},
): Promise<number> {
  const root = o.root ?? ROOT;
  const [mode] = extra;
  if (command === 'unit' && (mode === 'status' || mode === 'clean')) {
    if (extra.length === 1) return remoteAdmin(remoteHost(root), mode);
    console.error(`用法：pnpm test ${mode}`);
    return 2;
  }
  const { host, line } = whereToRun(command, extra, root, process.env);
  if (host && extra.includes('--quiet')) {
    console.error('--quiet 只用于本机，要在本机跑再加 --local');
    return 2;
  }
  if (line) console.log(line);
  const fresh = extra.includes('--fresh') || process.env.VIBENCH_TEST_FRESH === '1';
  if (!host) return main(command, { ...o, extra: extra.filter((arg) => arg !== '--local') });
  const at = extra.indexOf('--changed');
  const base = extra.slice(at + 1).find((arg) => arg !== '--fresh');
  return runRemote(host, {
    root,
    group: command!,
    base: at < 0 ? null : (base ?? 'HEAD'),
    fresh,
    command: typed(command!, extra),
    pollMs: o.pollMs,
  });
}

if (import.meta.main) process.exitCode = await start(process.argv[2], process.argv.slice(3));
