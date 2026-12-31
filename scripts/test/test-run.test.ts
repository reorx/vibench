import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acquireLock,
  addedCases,
  changedPaths,
  failedFiles,
  failureLines,
  fileTimes,
  groupsFor,
  hostedChanged,
  hostedSteps,
  nodeVersionProblem,
  packageProgress,
  parseArgs,
  pnpmScope,
  quietGroup,
  releaseLock,
  rerunCommands,
  ROOT,
  runStep,
  unitChanged,
  type LockOwner,
  type Step,
} from '../test-run.ts';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'fake-run.ts');

function scratch(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-test-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

/** A pid that belonged to a process that has already exited. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'console.log(process.pid)']);
  return Number(r.stdout.toString().trim());
}

const node = (code: string) => ({ label: `node ${code.slice(0, 20)}`, command: process.execPath, args: ['-e', code] });

/** Runs scripts/test/fixtures/fake-run.ts: the real main() with fake steps, lock and root. */
function fakeRun(plan: object, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [FIXTURE], {
    env: {
      ...process.env,
      VIBENCH_TEST_VERBOSE: '',
      VIBENCH_TEST_LIMIT_SECONDS: '',
      // A root run in quiet mode passes these to this file's tests too.
      VIBENCH_TEST_QUIET: '',
      VIBENCH_TEST_FRESH: '',
      VITEST_MAX_WORKERS: undefined,
      BUN_OPTIONS: undefined,
      VIBENCH_TEST_WORKERS: undefined,
      ...env,
      FAKE_PLAN: JSON.stringify(plan),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  const done = new Promise<{ code: number | null; out: string }>((resolve) =>
    child.on('close', (code) => resolve({ code, out })),
  );
  return { child, done, output: () => out };
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('failure lines come from vitest, bun and node --test output, without colours, duplicates or passing lines', () => {
  const output = [
    'apps/server test:  \x1b[31mFAIL\x1b[39m  test/a.test.ts > suite > breaks',
    'apps/server test:    × suite > breaks 12ms',
    'apps/server test:    ✓ suite > works 3ms',
    'apps/dispatcher test: (fail) shutdown > waits [5002.10ms]',
    'apps/dispatcher test: (pass) shutdown > ends [1.00ms]',
    'not ok 3 - lock waits for a live owner',
    'ok 4 - lock is taken over',
    ' ERR_PNPM_RECURSIVE_FAIL  ',
    'apps/server test:    × suite > breaks 12ms',
    'Test Files  1 failed | 3 passed (4)',
  ].join('\n');
  assert.deepEqual(failureLines(output), [
    'apps/server test:  FAIL  test/a.test.ts > suite > breaks',
    'apps/server test:    × suite > breaks 12ms',
    'apps/dispatcher test: (fail) shutdown > waits [5002.10ms]',
    'not ok 3 - lock waits for a live owner',
  ]);
});

test('a passing case with × in its name is no failure; the runners that mark a failure with it still are', () => {
  const output = [
    '   ✓ grid > keeps a 3 × 4 layout 2ms',
    'apps/web test:    ✓ zoom ×2 stays sharp 1ms',
    'apps/server test: (pass) 2 × 2 workers [1.00ms]',
    '   × grid > breaks 3ms',
    'apps/web test:      × zoom > breaks 3ms',
  ].join('\n');
  assert.deepEqual(failureLines(output), ['   × grid > breaks 3ms', 'apps/web test:      × zoom > breaks 3ms']);
});

test('failed files: named by Vitest and node in the line, by bun test in the header before it; one command each', () => {
  const pnpmOutput = [
    'apps/dispatcher test: test/ok.test.ts:',
    'apps/web test:  FAIL   logic  test/a.test.ts > case > breaks',
    'apps/dispatcher test: (pass) fine [1.00ms]',
    'apps/dispatcher test: test/worktree.test.ts:',
    'apps/web test:  FAIL   logic  test/a.test.ts > case > breaks too',
    'apps/dispatcher test: (fail) one [1.00ms]',
    'apps/dispatcher test: (fail) two [1.00ms]',
    'packages/sessions test: test/late.test.ts:',
    'packages/sessions test: # Unhandled error between tests',
    // Bun lists every failure once more at the end, under the last file's header.
    'apps/dispatcher test: test/last.test.ts:',
    'apps/dispatcher test: (pass) fine [1.00ms]',
    'apps/dispatcher test: ',
    'apps/dispatcher test: 2 tests failed:',
    'apps/dispatcher test: (fail) one [1.00ms]',
    'apps/dispatcher test: (fail) two [1.00ms]',
    'apps/relay test:  FAIL  test/b.test.ts [ test/b.test.ts ]',
  ].join('\n');
  const pnpmStep = groupsFor('unit')![0].steps[0];
  assert.deepEqual(rerunCommands(pnpmStep, failedFiles(pnpmOutput)), [
    'pnpm --dir apps/web test test/a.test.ts',
    'pnpm --dir apps/dispatcher test test/worktree.test.ts',
    'pnpm --dir packages/sessions test test/late.test.ts',
    'pnpm --dir apps/relay test test/b.test.ts',
  ]);

  const [stories] = groupsFor('stories')![0].steps;
  assert.deepEqual(rerunCommands(stories, failedFiles(' FAIL   stories (chromium)  src/Deck.stories.tsx > Deck > Default')), [
    'pnpm --dir apps/web test:stories src/Deck.stories.tsx',
  ]);
  const scripts = groupsFor('unit')![0].steps[1];
  const nodeOutput = '✖ breaks (1ms)\n✖ failing tests:\n\ntest at scripts/test/x.test.ts:12:1\n✖ breaks (1ms)';
  assert.deepEqual(rerunCommands(scripts, failedFiles(nodeOutput)), ['mise exec -- node --test scripts/test/x.test.ts']);
  assert.deepEqual(failedFiles('test/a.test.ts:\n(pass) names test/b.test.ts and FAIL [1ms]'), []);
});

test('failure lines stop at 40', () => {
  const output = Array.from({ length: 60 }, (_, i) => `(fail) case ${i}`).join('\n');
  const lines = failureLines(output);
  assert.equal(lines.length, 40);
  assert.equal(lines[39], '(fail) case 39');
});

test("Bun's error outside any test is a failure line, with the file it came in", () => {
  // bun test prints no (fail) line for it, only this block under the file's header; the exit code is 1.
  const output = [
    'apps/server test: test/push-hosted.test.ts:',
    'apps/server test: (pass) push > sends [3.00ms]',
    'apps/server test: test/session-compact.test.ts:',
    'apps/dispatcher test: test/x.test.ts:',
    'apps/server test: # Unhandled error between tests',
    'apps/server test: -------------------------------',
    'apps/server test: DrizzleQueryError: Failed query: update "devices" set "lastDisconnectedAt" = ?',
    'test/load.test.ts:',
    '# Unhandled error between tests',
  ].join('\n');
  assert.deepEqual(failureLines(output), [
    'apps/server test: # Unhandled error between tests: test/session-compact.test.ts',
    '# Unhandled error between tests: test/load.test.ts',
  ]);
});

test('a Node whose major differs from mise.toml is refused with how to run it under mise', () => {
  const toml = '[tools]\nbun = "1.4"\nnode = "24"\n';
  assert.equal(nodeVersionProblem(toml, 'v24.18.0'), null);
  const problem = nodeVersionProblem(toml, 'v26.1.0');
  assert.ok(problem);
  assert.match(problem, /26\.1\.0/);
  assert.match(problem, /24/);
  assert.match(problem, /mise exec -- pnpm/);
  assert.equal(nodeVersionProblem('[tools]\nbun = "1.4"\n', 'v26.1.0'), null);
});

test('a file given to a root command is refused before anything runs, with where to run one file', () => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'test-run.ts'), 'unit', 'test/foo.test.ts'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /test\/foo\.test\.ts/);
  assert.match(r.stderr, /包目录里运行 pnpm test test\/<文件>/);
  assert.equal(r.stdout, '');
});

test('commands: unit runs every package without bailing plus the scripts tests; all runs unit, stories, hosted and deploy in order', () => {
  const [unit] = groupsFor('unit')!;
  assert.deepEqual(
    unit.steps.map((s) => [s.command, ...s.args].join(' ')),
    ['pnpm -r --no-bail --no-sort --workspace-concurrency=4 --report-summary test', 'node --test scripts/test/*.test.ts'],
  );
  assert.equal(unit.limitSeconds, 8 * 60);
  assert.deepEqual(
    groupsFor('hosted')![0].steps.map((s) => [s.command, ...s.args].join(' ')),
    [
      'pnpm --dir apps/e2e test:hosted',
      'pnpm --dir apps/web test:build',
      'pnpm --dir apps/relay test:slow',
      'pnpm --dir apps/cli test test/binary.test.ts',
    ],
  );
  assert.deepEqual(
    groupsFor('all')!.map((g) => [g.name, g.limitSeconds]),
    [
      ['unit', 480],
      ['stories', 360],
      ['hosted', 1500],
      ['deploy', 300],
    ],
  );
  assert.equal(groupsFor('live'), null);
});

test('the lock is taken when free, written with its owner, and only its owner releases it', async (t) => {
  const lock = join(scratch(t), 'heavy.lock');
  const owner: LockOwner = {
    pid: process.pid,
    command: 'pnpm test:stories',
    cwd: '/repo',
    startedAt: new Date().toISOString(),
  };
  await acquireLock(lock, owner, { pollMs: 10 });
  assert.deepEqual(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')), owner);
  releaseLock(lock, process.pid + 1);
  assert.ok(existsSync(lock), 'someone else cannot release it');
  releaseLock(lock, process.pid);
  assert.ok(!existsSync(lock));
});

test('the lock waits for a live owner, says who it is waiting for, and goes ahead once released', async (t) => {
  const lock = join(scratch(t), 'heavy.lock');
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  t.after(() => holder.kill('SIGKILL'));
  const owner: LockOwner = {
    pid: holder.pid!,
    command: 'pnpm test:hosted',
    cwd: '/other/checkout',
    startedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  };
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), JSON.stringify(owner));

  await acquireLock(lock, { ...owner, command: 'second' });
  const waits: LockOwner[] = [];
  let acquired = false;
  const me: LockOwner = {
    pid: process.pid,
    command: 'pnpm test:stories',
    cwd: '/repo',
    startedAt: new Date().toISOString(),
  };
  const pending = acquireLock(lock, me, { pollMs: 20, onWait: (h) => waits.push(h) }).then(() => (acquired = true));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(acquired, false);
  assert.deepEqual(waits[0], owner);

  releaseLock(lock, holder.pid!);
  await pending;
  assert.equal(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')).pid, process.pid);
});

test('the lock is taken over when its owner is gone or has held it far longer than any command may run', async (t) => {
  const dir = scratch(t);
  const me: LockOwner = {
    pid: process.pid,
    command: 'pnpm test:all',
    cwd: '/repo',
    startedAt: new Date().toISOString(),
  };

  const dead = join(dir, 'dead.lock');
  mkdirSync(dead);
  writeFileSync(join(dead, 'owner.json'), JSON.stringify({ ...me, pid: deadPid() }));
  await acquireLock(dead, me, { pollMs: 10 });
  assert.equal(JSON.parse(readFileSync(join(dead, 'owner.json'), 'utf8')).pid, process.pid);

  const stale = join(dir, 'stale.lock');
  mkdirSync(stale);
  writeFileSync(
    join(stale, 'owner.json'),
    JSON.stringify({ ...me, pid: process.ppid, startedAt: new Date(Date.now() - 5 * 3600_000).toISOString() }),
  );
  await acquireLock(stale, me, { pollMs: 10 });
  assert.equal(JSON.parse(readFileSync(join(stale, 'owner.json'), 'utf8')).pid, process.pid);
});

test('a step reports its exit code and output', async () => {
  let seen = '';
  const r = await runStep(node('console.log("hello"); console.error("FAIL  test/x.test.ts"); process.exit(3)'), {
    cwd: process.cwd(),
    limitMs: 10_000,
    onOutput: (s) => (seen += s),
  });
  assert.equal(r.code, 3);
  assert.equal(r.timedOut, false);
  assert.match(seen, /hello/);
  assert.deepEqual(r.failures, ['FAIL  test/x.test.ts']);
});

test('a step over its limit has its whole process group ended and keeps the last lines', async () => {
  let seen = '';
  const r = await runStep(
    node(
      `const g = require('child_process').spawn('sleep', ['30'], { stdio: 'ignore' }); console.log('grandchild ' + g.pid); for (let i = 1; i <= 20; i++) console.log('line ' + i); setInterval(() => {}, 1000)`,
    ),
    { cwd: process.cwd(), limitMs: 1000, onOutput: (s) => (seen += s) },
  );
  assert.equal(r.timedOut, true);
  assert.equal(r.tail.length, 15);
  assert.equal(r.tail.at(-1), 'line 20');
  const grandchild = Number(/grandchild (\d+)/.exec(seen)?.[1]);
  assert.ok(grandchild > 0);
  assert.ok(await gone(grandchild), 'the grandchild is ended with its parent');
});

test('a step that ignores SIGTERM is killed after the grace period', async () => {
  const started = Date.now();
  const r = await runStep(
    node(`process.on('SIGTERM', () => console.log('ignored')); console.log('ready'); setInterval(() => {}, 1000)`),
    {
      cwd: process.cwd(),
      limitMs: 800,
      graceMs: 200,
    },
  );
  assert.equal(r.timedOut, true);
  assert.equal(r.signal, 'SIGKILL');
  assert.ok(Date.now() - started < 3000);
});

/** Burns this much of the process's own CPU time, however fast the machine is. */
const burn = (ms: number) => `const s = process.cpuUsage(); while (process.cpuUsage(s).user < ${ms * 1000}) {}`;

test('a step reports the CPU time of every process under it, grandchildren included; its exit code passes through', async () => {
  const r = await runStep(
    node(
      `const g = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(burn(300))}], { stdio: 'ignore' }); g.on('exit', () => process.exit(3))`,
    ),
    { cwd: process.cwd(), limitMs: 20_000 },
  );
  assert.equal(r.code, 3);
  assert.ok(r.cpu, 'the CPU time is known');
  assert.ok(r.cpu.userMs >= 300, `user ${r.cpu.userMs} ms`);
});

test('the summary gives the CPU time of each step and of the run, and how many cores they kept busy on average', async (t) => {
  const root = scratch(t);
  const { done } = fakeRun({
    command: 'unit',
    root,
    groups: [{ name: 'unit', limitSeconds: 60, steps: [node(burn(200))] }],
  });
  const { code, out } = await done;
  assert.equal(code, 0);
  assert.match(out, /✓ node .+ · 退出码 0 · CPU \d+\.\d 秒，平均 \d+\.\d 核\n/);
  assert.match(out, /════ .+：通过，总用时 [^，]+，CPU \d+\.\d 秒，平均 \d+\.\d 核（本机 \d+ 核）\n/);
});

test('a failing step does not stop the next one; the log and the summary list both, the failures and the log path', async (t) => {
  const root = scratch(t);
  const { done } = fakeRun({
    command: 'unit',
    root,
    groups: [
      {
        name: 'unit',
        limitSeconds: 60,
        steps: [
          node('console.log("first output"); console.log(" FAIL  test/broken.test.ts > breaks"); process.exit(1)'),
          node('console.log("second output")'),
        ],
      },
    ],
  });
  const { code, out } = await done;
  assert.equal(code, 1);
  const logs = readdirSync(join(root, 'tmp', 'test-runs'));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^unit-\d{8}-\d{6}\.log$/);
  const log = readFileSync(join(root, 'tmp', 'test-runs', logs[0]), 'utf8');
  assert.match(log, /first output/);
  assert.match(log, /second output/);
  assert.doesNotMatch(out, /first output/, 'off a terminal, child output goes only to the log');
  assert.match(out, /FAIL {2}test\/broken\.test\.ts > breaks/);
  assert.match(out, /退出码 1/);
  assert.match(out, /退出码 0/);
  assert.ok(out.includes(join(root, 'tmp', 'test-runs', logs[0])));
  assert.ok(log.includes('FAIL  test/broken.test.ts > breaks'));
});

test('readings of the test machine that fail are named in the summary and do not touch the exit code', async (t) => {
  const root = scratch(t);
  // No process has this folder's name in its arguments, and the lane cannot be read as a file.
  const lane = join(root, `nobody-${process.pid}`, '2.lane');
  mkdirSync(lane, { recursive: true });
  for (const [script, exit] of [['', 0], ['process.exit(3)', 1]] as const) {
    const { code, out } = await fakeRun(
      {
        command: 'unit',
        root,
        lock: join(root, 'lock'),
        groups: [
          {
            name: 'unit',
            limitSeconds: 60,
            steps: [node(`console.log(' FAIL  lane ' + process.env.VIBENCH_TEST_OTHER_LANE); ${script}`)],
          },
        ],
      },
      { VIBENCH_TEST_OTHER_LANE: lane },
    ).done;
    assert.equal(code, exit, out);
    assert.match(
      out,
      /\n运行期间 1 分钟负载峰值 [\d.]+\n起跑时 1 分钟负载 [\d.]+\n测试机的另一条道：没取到（EISDIR.*）\n我们的测试之外占的 CPU：没取到（.*pgrep.*）\n排队 0\.000s，运行 [\d.]+s\n/,
    );
    if (exit) assert.match(out, /FAIL {2}lane undefined/, 'the step does not sample again');
  }
});

test('a pnpm step lists every package from pnpm-exec-summary.json and removes the file', async (t) => {
  const root = scratch(t);
  const summary = {
    executionStatus: {
      [join(root, 'apps/server')]: { status: 'passed', duration: 67000 },
      [join(root, 'apps/dispatcher')]: { status: 'failure', duration: 80200, error: { exitCode: 1 } },
    },
  };
  const write = `require('fs').writeFileSync('pnpm-exec-summary.json', ${JSON.stringify(JSON.stringify(summary))}); process.exit(1)`;
  const { done } = fakeRun({
    command: 'unit',
    root,
    groups: [{ name: 'unit', limitSeconds: 60, steps: [{ ...node(write), pnpmSummary: true }] }],
  });
  const { code, out } = await done;
  assert.equal(code, 1);
  assert.match(out, /✓ apps\/server 1m07s/);
  assert.match(out, /✗ apps\/dispatcher 1m20s/);
  assert.doesNotMatch(out, /已跑完的包|没跑完的包/, 'without a time limit hit, pnpm-exec-summary.json alone lists the packages');
  assert.ok(!existsSync(join(root, 'pnpm-exec-summary.json')));
});

test('VIBENCH_TEST_LIMIT_SECONDS shortens the limit; the summary says it timed out and shows where', async (t) => {
  const root = scratch(t);
  const step = { label: 'fake stories', command: 'false', args: [] };
  const { code, out } = await fakeRun(
    {
      command: 'stories',
      root,
      groups: [{ name: 'stories', limitSeconds: 600, steps: [step] }],
      results: { [step.label]: { output: '✓ story Home > default', timedOut: true } },
    },
    { VIBENCH_TEST_LIMIT_SECONDS: '1' },
  ).done;
  assert.equal(code, 1);
  assert.match(out, /fake step: limit 1s/, 'the step is given the shorter limit');
  assert.match(out, /超时（时限 1\.0s）/);
  assert.match(out, /✓ story Home > default/);
});

// ---- a pnpm step ended by its time limit ----

/**
 * A pnpm workspace for `pnpm ls`: packages/d with a test script, apps/a, b, c that depend on it, packages/e that
 * depends on it without a test script, apps/x that does not depend on it.
 */
function workspace(t: { after: (fn: () => void) => void }): string {
  const root = scratch(t);
  const write = (path: string, json: object) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(json));
  };
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n');
  write('package.json', { name: 'root', private: true, scripts: { test: 'node scripts/test-run.ts unit' } });
  write('packages/d/package.json', { name: 'd', scripts: { test: 'bun test' } });
  for (const name of ['a', 'b', 'c'])
    write(`apps/${name}/package.json`, { name, scripts: { test: 'bun test' }, dependencies: { d: 'workspace:*' } });
  write('packages/e/package.json', { name: 'e', dependencies: { d: 'workspace:*' } });
  write('apps/x/package.json', { name: 'x', scripts: { test: 'bun test' } });
  return root;
}

/**
 * What pnpm -r test had written when its time limit ended it: apps/a passed (bun test), apps/b failed (Vitest),
 * apps/c passed its Vitest half and was in its bun test half, packages/d had not started. Lines of a and b
 * interleave as they do four at a time.
 */
const KILLED_PNPM = [
  'Scope: 4 of 7 workspace projects',
  'apps/a test$ mise exec -- bun test',
  'apps/b test$ vitest run',
  'apps/a test:  5 pass',
  'apps/b test:  Test Files  1 failed | 3 passed (4)',
  'apps/a test:  0 fail',
  'apps/b test:       Tests  1 failed | 9 passed (10)',
  'apps/a test: Ran 5 tests across 2 files. [1.00s]',
  'apps/b test: Failed',
  'apps/a test: Done',
  'apps/c test$ f() { vitest run "$@" && mise exec -- bun test --isolate "$@"; }; f',
  'apps/c test:  Test Files  2 passed (2)',
  'apps/c test:       Tests  7 passed (7)',
  'apps/c test: (pass) still running [1.00ms]',
];
/** On SIGTERM pnpm says the package it was running Failed. */
const KILLED = [...KILLED_PNPM, 'apps/c test: Failed'];

test('package progress from pnpm -r output: passed and failed come with their result lines, anything else is unfinished', () => {
  assert.deepEqual(packageProgress(KILLED.join('\n')), [
    { name: 'apps/a', state: 'passed', result: 'Ran 5 tests across 2 files. [1.00s]' },
    { name: 'apps/b', state: 'failed', result: 'Tests 1 failed | 9 passed (10)' },
    { name: 'apps/c', state: 'unfinished', result: 'Tests 7 passed (7)' },
  ]);
  // bun test's failing count, a package that never printed a result line, and output outside any package.
  assert.deepEqual(
    packageProgress(
      ['plain line', 'apps/z test: Done', 'packages/p test$ bun test', 'packages/p test:  2 fail', 'packages/p test: Ran 9 tests across 1 file. [0.10s]', 'packages/p test: Failed', 'apps/q test$ x', 'apps/q test: Done'].join('\n'),
    ),
    [
      { name: 'packages/p', state: 'failed', result: 'Ran 9 tests across 1 file. [0.10s]' },
      { name: 'apps/q', state: 'unfinished' },
    ],
  );
});

const TWO_PARTS = 'f() { vitest run "$@" && mise exec -- bun test --isolate "$@"; }; f';

test("a package passed only when its last part's result line is followed by pnpm's Done and nothing else", () => {
  const states = (lines: string[]) => packageProgress(lines.join('\n')).map((p) => `${p.name} ${p.state}`);
  // pnpm prefixes the package's own lines as it does its Done: the package printed Done, went on and was ended.
  assert.deepEqual(states(['apps/a test$ bun test', 'apps/a test: Done', 'apps/a test: (pass) still running', 'apps/a test: Failed']), ['apps/a unfinished']);
  // The log stops right after a Done the package printed itself.
  assert.deepEqual(states(['apps/a test$ bun test', 'apps/a test: (pass) x', 'apps/a test: Done']), ['apps/a unfinished']);
  // Vitest's half finished, bun test's half printed Done and the log stops there.
  assert.deepEqual(states([`packages/h test$ ${TWO_PARTS}`, 'packages/h test:       Tests  7 passed (7)', 'packages/h test: Done']), ['packages/h unfinished']);
  // More output after the Done, or the package started again.
  const ran = ['apps/a test$ bun test', 'apps/a test: Ran 5 tests across 2 files. [1.00s]', 'apps/a test: Done'];
  assert.deepEqual(states([...ran, 'apps/a test: late line']), ['apps/a unfinished']);
  assert.deepEqual(states([...ran, 'apps/a test: Failed']), ['apps/a unfinished']);
  assert.deepEqual(states([...ran, 'apps/a test$ bun test']), ['apps/a unfinished']);
  assert.deepEqual(states(ran), ['apps/a passed']);
  // Vitest prints its timings after the result line.
  assert.deepEqual(states(['apps/v test$ vitest run', 'apps/v test:       Tests  3 passed (3)', 'apps/v test:    Duration  1.00s', 'apps/v test: Done']), ['apps/v passed']);
  assert.deepEqual(
    states([`packages/h test$ ${TWO_PARTS}`, 'packages/h test:       Tests  7 passed (7)', 'packages/h test: Ran 3 tests across 1 file. [0.10s]', 'packages/h test: Done']),
    ['packages/h passed'],
  );
});

test('a package with failures and no result line to go with them is to be run again, showing the failure, not finished', () => {
  assert.deepEqual(packageProgress(['apps/a test$ bun test', 'apps/a test:  1 fail', 'apps/a test: Failed'].join('\n')), [
    { name: 'apps/a', state: 'unfinished', failure: '1 fail' },
  ]);
  // bun test's error between tests: no failing count and every test passed, but the exit code is 1.
  assert.deepEqual(
    packageProgress(
      ['apps/s test$ bun test --parallel=2', 'apps/s test: # Unhandled error between tests', 'apps/s test:  0 fail', 'apps/s test: Ran 9 tests across 1 file. [0.10s]', 'apps/s test: Failed'].join('\n'),
    ),
    [{ name: 'apps/s', state: 'unfinished', result: 'Ran 9 tests across 1 file. [0.10s]', failure: '# Unhandled error between tests' }],
  );
});

/** mulberry32: the same numbers for the same seed. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whole runs of one package, as pnpm prefixes them; each prints Done itself somewhere, as tests' own output may. */
const RUNS: { script: string; lines: string[]; end: 'Done' | 'Failed'; state: 'passed' | 'failed' | 'unfinished' }[] = [
  { script: 'mise exec -- bun test', lines: ['bun test v1.4.2', '(pass) a [1.00ms]', 'Done', ' 1 pass', ' 0 fail', 'Ran 1 test across 1 file. [0.10s]'], end: 'Done', state: 'passed' },
  { script: 'mise exec -- bun test', lines: ['(fail) a [1.00ms]', 'Done', ' 1 pass', ' 1 fail', 'Ran 2 tests across 1 file. [0.10s]'], end: 'Failed', state: 'failed' },
  // Not called a failure or a pass: the tests all passed and the exit code is 1; the rerun is to look into it.
  { script: 'mise exec -- bun test --parallel=2', lines: ['Done', '# Unhandled error between tests', ' 1 pass', ' 0 fail', 'Ran 1 test across 1 file. [0.10s]'], end: 'Failed', state: 'unfinished' },
  { script: 'vitest run', lines: [' RUN  v5.0.2 /repo', 'Done', ' Test Files  1 passed (1)', '      Tests  3 passed (3)', '   Start at  13:37:47', '   Duration  1.00s'], end: 'Done', state: 'passed' },
  { script: 'vitest run', lines: [' × a > b 1ms', 'Done', ' Test Files  1 failed (1)', '      Tests  1 failed | 2 passed (3)', '   Duration  1.00s'], end: 'Failed', state: 'failed' },
  { script: TWO_PARTS, lines: ['      Tests  3 passed (3)', '   Duration  1.00s', 'bun test v1.4.2', 'Done', ' 1 pass', ' 0 fail', 'Ran 1 test across 1 file. [0.10s]'], end: 'Done', state: 'passed' },
  { script: TWO_PARTS, lines: ['Done', '      Tests  1 failed | 2 passed (3)', '   Duration  1.00s'], end: 'Failed', state: 'failed' },
];

test('package progress over interleaved and cut-off logs (fixed seed): a package passed only if its whole run is there', () => {
  const random = seeded(20261214);
  const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)]!;
  for (let n = 0; n < 500; n++) {
    const names = ['apps/a', 'apps/b', 'packages/c', 'packages/d'].filter(() => random() < 0.7);
    const runs = new Map(names.map((name) => [name, pick(RUNS)]));
    const queues = names.map((name) => {
      const run = runs.get(name)!;
      return [`${name} test$ ${run.script}`, ...[...run.lines, run.end].map((line) => `${name} test: ${line}`)];
    });
    const log: string[] = [];
    while (queues.some((q) => q.length)) log.push(pick(queues.filter((q) => q.length)).shift()!);
    const cut = Math.floor(random() * (log.length + 1));
    const kept = log.slice(0, cut);
    const at = (name: string) => log.flatMap((line, i) => (line.startsWith(`${name} `) ? [i] : []));
    // Ended by the time limit, pnpm says Failed for each package still running; otherwise the log is cut off.
    const killed = random() < 0.5;
    if (killed) for (const name of names) if (at(name)[0]! < cut && at(name).at(-1)! >= cut) kept.push(`${name} test: Failed`);
    const input = kept.join('\n');
    const states = new Map(packageProgress(input).map((p) => [p.name, p.state]));
    for (const name of names) {
      if (at(name).at(-1)! < cut) assert.equal(states.get(name), runs.get(name)!.state, `${name} in case ${n}:\n${input}`);
      else assert.notEqual(states.get(name), 'passed', `${name} in case ${n}:\n${input}`);
    }
  }
});

test("pnpm's scope: the package dirs the step's filters pick that have a test script, without the root; null when pnpm cannot list them", (t) => {
  const root = workspace(t);
  assert.deepEqual(pnpmScope(root, ['-r', '--no-bail', '--filter', '...{./packages/d}', 'test'])?.sort(), [
    'apps/a',
    'apps/b',
    'apps/c',
    'packages/d',
  ]);
  assert.deepEqual(pnpmScope(root, ['-r', 'test'])?.sort(), ['apps/a', 'apps/b', 'apps/c', 'apps/x', 'packages/d']);
  assert.equal(pnpmScope(scratch(t), ['-r', 'test']), null);
});

/** A pnpm -r step as main() runs it, for the fake results below; its filters are what pnpm ls would be given. */
const PNPM_STEP = { label: 'pnpm -r --no-bail test', command: 'pnpm', args: ['-r', '--filter', '...{./packages/d}', 'test'], pnpmSummary: true };
const timedOutRun = (root: string, output: string[], scope: string[] | null) =>
  fakeRun({
    command: 'unit',
    root,
    groups: [{ name: 'unit', limitSeconds: 600, steps: [PNPM_STEP] }],
    results: { [PNPM_STEP.label]: { output: output.join('\n'), timedOut: true } },
    scope,
  }).done;

test('a pnpm step ended by its time limit: the summary lists the packages that finished, with their result lines, and the ones that did not; no Verified', async (t) => {
  const { code, out } = await timedOutRun(scratch(t), KILLED, ['apps/a', 'apps/b', 'apps/c', 'packages/d']);
  assert.equal(code, 1, out);
  assert.match(out, /超时/);
  assert.match(
    out,
    /\n {4}已跑完的包（按日志里各包的结果行）：\n {6}✓ apps\/a · Ran 5 tests across 2 files\. \[1\.00s\]\n {6}✗ apps\/b · Tests 1 failed \| 9 passed \(10\)\n/,
  );
  assert.match(out, /\n {4}没跑完的包：apps\/c、packages\/d。/);
  assert.match(out, /到这些包目录里 pnpm test 补跑/);
  assert.doesNotMatch(out, /✓ apps\/c/, 'half a package is not a pass');
  assert.doesNotMatch(out, /Verified/);
  const unknown = await timedOutRun(scratch(t), KILLED, null);
  assert.match(unknown.out, /没跑完的包：apps\/c。/);
  assert.match(unknown.out, /还没开始的包列不出（pnpm ls 失败），对照日志开头的 Scope 行/);
});

test('a pnpm step ended by its time limit: a package with failures it did not finish is listed to run again with what it showed, not as finished', async (t) => {
  const output = ['apps/e test$ mise exec -- bun test', 'apps/e test:  1 fail', 'apps/e test: Failed'];
  const { code, out } = await timedOutRun(scratch(t), output, ['apps/e', 'packages/d']);
  assert.equal(code, 1, out);
  assert.doesNotMatch(out, /已跑完的包/);
  assert.doesNotMatch(out, /[✓✗] apps\/e/);
  assert.match(out, /\n {4}没跑完的包：apps\/e、packages\/d。/);
  assert.match(out, /\n {4}其中日志里已见失败，补跑时先查：apps\/e（1 fail）\n/);
});

test("a pnpm-exec-summary.json left by an earlier run is not read as this run's: the step ended by its time limit lists its packages from its own output", async (t) => {
  const root = scratch(t);
  const old = { executionStatus: { [join(root, 'apps/web')]: { status: 'passed', duration: 30_000 } } };
  writeFileSync(join(root, 'pnpm-exec-summary.json'), JSON.stringify(old));
  const { code, out } = await timedOutRun(root, ['apps/server test$ mise exec -- bun test'], ['apps/server', 'apps/web']);
  assert.equal(code, 1, out);
  assert.doesNotMatch(out, /✓ apps\/web/);
  assert.match(out, /\n {4}没跑完的包：apps\/server、apps\/web。/);
});

test('a third heavy command waits for a free slot, then runs; SIGTERM ends its children and releases the lock', async (t) => {
  const root = scratch(t);
  const lock = join(root, 'heavy.lock');
  const marker = join(root, 'second-ran');
  const first = fakeRun({
    command: 'stories',
    root,
    lock,
    groups: [
      { name: 'stories', limitSeconds: 60, steps: [node('console.log("first started"); setInterval(() => {}, 1000)')] },
    ],
  });
  await until(() => existsSync(join(lock, 'owner.json')));
  const firstOwner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'));
  assert.equal(firstOwner.pid, first.child.pid);

  await acquireLock(lock, { ...firstOwner, pid: process.pid });
  const second = fakeRun({
    command: 'hosted',
    root,
    lock,
    pollMs: 30,
    groups: [
      { name: 'hosted', limitSeconds: 60, steps: [node(`require('fs').writeFileSync(${JSON.stringify(marker)}, '')`)] },
    ],
  });
  await until(() => second.output().includes('等待'));
  assert.match(
    second.output(),
    new RegExp(
      `pnpm test:stories（${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}，pid ${first.child.pid}，已跑 0 分钟）`,
    ),
  );
  assert.ok(!existsSync(marker));

  first.child.kill('SIGTERM');
  const firstDone = await first.done;
  assert.notEqual(firstDone.code, 0);
  assert.match(firstDone.out, /中断/);

  const secondDone = await second.done;
  assert.equal(secondDone.code, 0);
  assert.ok(existsSync(marker));
  assert.ok(!existsSync(lock), 'released after the second run');
});

test('pnpm test queues on the same lock as the heavy commands: the third run queues', async (t) => {
  const root = scratch(t);
  const lock = join(root, 'heavy.lock');
  const marker = join(root, 'unit-ran');
  const holder: LockOwner = {
    pid: process.pid,
    command: 'pnpm test',
    cwd: '/elsewhere',
    startedAt: new Date().toISOString(),
  };
  assert.equal(await acquireLock(lock, holder), lock);
  assert.equal(await acquireLock(lock, { ...holder }), lock + '.2');
  const run = fakeRun({
    command: 'unit',
    root,
    lock,
    pollMs: 30,
    groups: [{ name: 'unit', limitSeconds: 60, steps: [node(`require('fs').writeFileSync(${JSON.stringify(marker)}, '')`)] }],
  });
  await until(() => run.output().includes('等待'));
  assert.match(run.output(), new RegExp(`等待 pnpm test（/elsewhere，pid ${process.pid}`));
  assert.ok(!existsSync(marker));
  const queued = run.output();
  releaseLock(lock, process.pid);
  const { code, out } = await run.done;
  assert.match(queued, /正在排队.*后台.*先做别的事.*不用等/);
  assert.match(out, /排队 \d+\.\d{3}s，运行 \d+\.\d{3}s/);
  assert.equal(code, 0, out);
  assert.ok(existsSync(marker));
  assert.ok(!existsSync(lock));
});

// ---- pnpm test:hosted --changed ----

/** A git repository with these files committed; returns its path and a way to run git in it. */
function repo(t: { after: (fn: () => void) => void }, files: Record<string, string>) {
  const dir = scratch(t);
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  for (const [path, content] of Object.entries(files)) write(path, content);
  git('add', '-A');
  git('commit', '-qm', 'base');
  return { dir, git, write };
}

const VERSION = 'export const PROTOCOL = 3;\nexport const API_VERSION = 41;\n';

test('changed paths: from the base to the working tree, committed, staged, unstaged and untracked, names as they are', (t) => {
  const r = repo(t, { 'apps/relay/src/a.ts': '1', 'apps/web/src/b.ts': '1', 'kb/c.md': '1' });
  const base = r.git('rev-parse', 'HEAD');
  r.write('apps/relay/src/a.ts', '2');
  r.git('commit', '-qam', 'later');
  r.write('apps/web/src/b.ts', '2');
  r.write('kb/新的.md', 'staged');
  r.git('add', 'kb/新的.md');
  r.write('apps/web/src/untracked.ts', '');
  assert.deepEqual(changedPaths(r.dir, base), ['apps/relay/src/a.ts', 'apps/web/src/b.ts', 'apps/web/src/untracked.ts', 'kb/新的.md']);
  assert.deepEqual(changedPaths(r.dir, 'HEAD'), ['apps/web/src/b.ts', 'apps/web/src/untracked.ts', 'kb/新的.md']);
  assert.equal(changedPaths(r.dir, '0123456789abcdef0123456789abcdef01234567'), null);
  assert.equal(changedPaths(r.dir, 'no-such-branch'), null);
});

test('changed paths: a version.ts that only moves API_VERSION is named as such; any other change in it is not', (t) => {
  const r = repo(t, { 'packages/connection/src/version.ts': VERSION });
  r.write('packages/connection/src/version.ts', VERSION.replace('41', '42'));
  assert.deepEqual(changedPaths(r.dir, 'HEAD'), ['packages/connection/src/version.ts#API_VERSION']);
  r.write('packages/connection/src/version.ts', VERSION.replace('41', '42').replace('3', '4'));
  assert.deepEqual(changedPaths(r.dir, 'HEAD'), ['packages/connection/src/version.ts']);
});

test('--changed: nothing relevant runs nothing and says so; a picked check runs with the rule that picked it', (t) => {
  const r = repo(t, { 'README.md': '1', 'apps/relay/src/a.ts': '1', 'packages/connection/src/version.ts': VERSION });
  assert.deepEqual(hostedChanged(r.dir, 'HEAD'), {
    group: null,
    lines: ['--changed：HEAD 到工作区有 0 个文件改动（含未提交、未跟踪的）。', '没有相关改动，不运行托管检查。'],
  });
  r.write('README.md', '2');
  assert.equal(hostedChanged(r.dir, 'HEAD').group, null);

  r.write('apps/relay/src/a.ts', '2');
  const relay = hostedChanged(r.dir, 'HEAD');
  assert.deepEqual(
    relay.group!.steps.map((s) => s.label),
    [
      'pnpm --dir apps/e2e test:hosted test/tunnel.test.ts test/hosted.test.ts test/hosted-pairing.test.ts test/hosted-push.test.ts test/hosted-security.test.ts test/hosted-sandbox.test.ts test/hosted-direct.test.ts',
      'pnpm --dir apps/relay test:slow',
    ],
  );
  assert.equal(relay.group!.limitSeconds, groupsFor('hosted')![0].limitSeconds);
  assert.ok(relay.lines.includes('  中转 test:slow ← 中转（apps/relay/src/a.ts）'), relay.lines.join('\n'));
  assert.ok(relay.lines.includes('没挑中：Web test:build'), relay.lines.join('\n'));

  // An API_VERSION bump is daily work; the version comparison itself is not.
  r.git('checkout', '--', 'apps/relay/src/a.ts');
  r.write('packages/connection/src/version.ts', VERSION.replace('41', '42'));
  assert.equal(hostedChanged(r.dir, 'HEAD').group, null);
  r.write('packages/connection/src/version.ts', VERSION.replace('41', '42').replace('3', '4'));
  assert.equal(hostedChanged(r.dir, 'HEAD').group!.steps.length, 3);
});

test('--changed: a path no rule knows runs nothing and is named', (t) => {
  const r = repo(t, { 'README.md': '1' });
  r.write('stray/leftover.json', '{}');
  const { group, lines } = hostedChanged(r.dir, 'HEAD');
  assert.equal(group, null);
  assert.ok(lines.some((line) => line.includes('没有规则认得的路径') && line.includes('stray/leftover.json')), lines.join('\n'));
});

test('--changed: a base that is no commit here runs everything and says why', (t) => {
  const r = repo(t, { 'README.md': '1' });
  const { group, lines } = hostedChanged(r.dir, 'deadbeef');
  assert.deepEqual(group, groupsFor('hosted')![0]);
  assert.deepEqual(lines, ['--changed：deadbeef 不是本地的提交，安全起见全部运行。']);
});

test('--changed steps: the e2e files in one run, then the Web build and the relay slow test', () => {
  assert.deepEqual(
    hostedSteps(['hosted-sandbox', 'web-build']).map((s) => [s.command, ...s.args].join(' ')),
    ['pnpm --dir apps/e2e test:hosted test/hosted-sandbox.test.ts', 'pnpm --dir apps/web test:build'],
  );
  assert.deepEqual(
    hostedSteps(['relay-slow']).map((s) => s.label),
    ['pnpm --dir apps/relay test:slow'],
  );
});

test('pnpm test:hosted --changed with nothing relevant: exit 0, no lock, no log; other arguments are still refused', async (t) => {
  const r = repo(t, { 'README.md': '1' });
  r.write('README.md', '2');
  const lock = join(r.dir, 'heavy.lock');
  const { code, out } = await fakeRun({ command: 'hosted', root: r.dir, lock, extra: ['--changed'] }).done;
  assert.equal(code, 0, out);
  assert.match(out, /没有相关改动/);
  assert.ok(!existsSync(lock));
  assert.ok(!existsSync(join(r.dir, 'tmp', 'test-runs')));

  const script = join(import.meta.dirname, '..', 'test-run.ts');
  for (const args of [
    ['hosted', '--changed', 'HEAD', 'test/hosted.test.ts'],
    ['hosted', 'test/hosted.test.ts'],
    ['unit', '--changed', 'HEAD', 'test/x.test.ts'],
  ]) {
    const refused = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(refused.status, 2, args.join(' '));
    assert.equal(refused.stdout, '');
  }
  const hosted = spawnSync(process.execPath, [script, 'hosted', 'test/hosted.test.ts'], { encoding: 'utf8' });
  assert.match(hosted.stderr, /只接受 --changed \[<基准>\]/);
  const unit = spawnSync(process.execPath, [script, 'unit', 'test/x.test.ts'], { encoding: 'utf8' });
  assert.match(unit.stderr, /只接受 --changed \[<基准>\]/);
});

test('a root command started again by its own step is refused', async (t) => {
  const root = scratch(t);
  const runs = join(root, 'runs');
  // The step starts the command again and stops at the third time, guard or no guard.
  const again = `const fs = require('fs'); fs.appendFileSync(${JSON.stringify(runs)}, 'run\\n');
    if (fs.readFileSync(${JSON.stringify(runs)}, 'utf8').length < 12)
      process.exit(require('child_process').spawnSync(process.execPath, [${JSON.stringify(FIXTURE)}], { stdio: 'inherit' }).status)`;
  const { code, out } = await fakeRun(
    { command: 'unit', root, groups: [{ name: 'unit', limitSeconds: 10, steps: [node(again)] }] },
    { VIBENCH_TEST_VERBOSE: '1' },
  ).done;
  assert.equal(readFileSync(runs, 'utf8'), 'run\n');
  assert.equal(code, 1, out);
  assert.match(out, /已停止：.* pnpm test 又启动了它自己/);
});

// ---- pnpm test --changed ----

const PACKAGES = {
  'apps/web/package.json': '{}',
  'apps/server/package.json': '{}',
  'packages/http/package.json': '{}',
  'packages/connection/package.json': '{}',
  'packages/coordinator/package.json': '{}',
  'apps/web/src/a.ts': '1',
  'apps/server/src/b.ts': '1',
  'packages/http/src/c.ts': '1',
  'packages/connection/src/d.ts': '1',
  'packages/coordinator/src/e.ts': '1',
  'apps/web/AGENTS.md': '1',
  'scripts/test-run.ts': '1',
  'deploy/x.sh': '1',
  'kb/x.md': '1',
  'pnpm-lock.yaml': '1',
};
const commandLine = (s: Step) => [s.command, ...s.args].join(' ');
const UNIT = 'pnpm -r --no-bail --no-sort --workspace-concurrency=4 --report-summary';

test('pnpm test --changed: documents and files outside the packages run nothing; a package runs with the packages that depend on it', (t) => {
  const r = repo(t, PACKAGES);
  assert.deepEqual(unitChanged(r.dir, 'HEAD'), {
    group: null,
    lines: ['--changed：HEAD 到工作区有 0 个文件改动（含未提交、未跟踪的）。', '没有要跑单元测试的改动。'],
  });
  r.write('kb/x.md', '2');
  r.write('apps/web/AGENTS.md', '2');
  r.write('deploy/x.sh', '2');
  assert.equal(unitChanged(r.dir, 'HEAD').group, null);

  r.write('apps/web/src/a.ts', '2');
  r.write('apps/web/src/new.ts', '');
  const web = unitChanged(r.dir, 'HEAD');
  assert.deepEqual(web.group!.steps.map(commandLine), [`${UNIT} --filter ...{./apps/web} test`]);
  assert.equal(web.group!.steps[0].pnpmSummary, true);
  assert.equal(web.group!.limitSeconds, groupsFor('unit')![0].limitSeconds);
  assert.ok(web.lines.includes('  apps/web（apps/web/src/a.ts、apps/web/src/new.ts）'), web.lines.join('\n'));

  r.write('packages/http/src/c.ts', '2');
  r.write('scripts/test-run.ts', '2');
  assert.deepEqual(unitChanged(r.dir, 'HEAD').group!.steps.map(commandLine), [
    `${UNIT} --filter ...{./apps/web} --filter ...{./packages/http} test`,
    'node --test scripts/test/*.test.ts',
  ]);
});

// What a change to these files alone runs: the command, the packages pnpm picks for it in this repository, the lines.
function changedOnly(r: ReturnType<typeof repo>, ...paths: string[]) {
  r.git('checkout', '--', '.');
  for (const path of paths) r.write(path, '2');
  const { group, lines } = unitChanged(r.dir, 'HEAD');
  const [step] = group!.steps;
  return { command: commandLine(step), picked: pnpmScope(ROOT, step.args)!, lines };
}

test("pnpm test --changed: a Server change also runs the Web and the connection package, whose tests load the Server's source by path", (t) => {
  const { command, picked, lines } = changedOnly(repo(t, PACKAGES), 'apps/server/src/b.ts');
  for (const dir of ['apps/server', 'apps/web', 'packages/connection']) assert.ok(picked.includes(dir), `${dir}: ${command}`);
  assert.equal(command, `${UNIT} --filter ...{./apps/server} --filter ./apps/web --filter ./packages/connection test`);
  for (const dir of ['apps/web', 'packages/connection'])
    assert.ok(lines.includes(`  ${dir}（它的测试按路径引用 apps/server 的源码）`), lines.join('\n'));
});

test("pnpm test --changed: a change in the coordinator package also runs the Web, whose tests load its source by path", (t) => {
  const { command, picked, lines } = changedOnly(repo(t, PACKAGES), 'packages/coordinator/src/e.ts');
  for (const dir of ['packages/coordinator', 'apps/web']) assert.ok(picked.includes(dir), `${dir}: ${command}`);
  assert.equal(command, `${UNIT} --filter ...{./packages/coordinator} --filter ./apps/web test`);
  assert.ok(lines.includes('  apps/web（它的测试按路径引用 packages/coordinator 的源码）'), lines.join('\n'));
});

test('pnpm test --changed: a package added for its references by path is there once, and its own change does not run what it loads', (t) => {
  const r = repo(t, PACKAGES);
  const both = changedOnly(r, 'apps/server/src/b.ts', 'packages/coordinator/src/e.ts');
  assert.equal(
    both.command,
    `${UNIT} --filter ...{./apps/server} --filter ...{./packages/coordinator} --filter ./apps/web --filter ./packages/connection test`,
  );
  assert.ok(both.lines.includes('  apps/web（它的测试按路径引用 apps/server、packages/coordinator 的源码）'), both.lines.join('\n'));
  assert.equal(
    changedOnly(r, 'apps/server/src/b.ts', 'apps/web/src/a.ts').command,
    `${UNIT} --filter ...{./apps/server} --filter ...{./apps/web} --filter ./packages/connection test`,
  );

  assert.deepEqual(changedOnly(r, 'apps/web/src/a.ts').picked, ['apps/web']);
  // The Server depends on the connection package: that is pnpm's own choice, nothing is added to it.
  assert.equal(changedOnly(r, 'packages/connection/src/d.ts').command, `${UNIT} --filter ...{./packages/connection} test`);
});

// The packages of this repository and what they declare, to see what a change picks as it is today.
function thisRepository(t: { after: (fn: () => void) => void }) {
  const files = globSync('{apps,packages}/*/package.json', { cwd: ROOT }).map((path) => [
    path,
    readFileSync(join(ROOT, path), 'utf8'),
  ]);
  return repo(t, {
    ...Object.fromEntries(files),
    'packages/connection/src/version.ts': VERSION,
    'packages/connection/contracts/api-history.json': '[]',
  });
}
const CLI_FILES = 'test/entries.test.ts test/build.test.ts test/admin/config.test.ts';

test('pnpm test --changed: API_VERSION alone, with its recorded contract, runs only the connection package', (t) => {
  const r = thisRepository(t);
  r.write('packages/connection/src/version.ts', VERSION.replace('41', '42'));
  r.write('packages/connection/contracts/api-history.json', '[1]');
  const { group, lines } = unitChanged(r.dir, 'HEAD');
  assert.equal(group!.steps.length, 1);
  assert.deepEqual(pnpmScope(ROOT, group!.steps[0].args), ['packages/connection']);
  assert.ok(lines.some((line) => /^ {2}packages\/connection（.*只加了接口版本号/.test(line)), lines.join('\n'));

  // Changed packages bring theirs along as always.
  r.write('packages/http/src/x.ts', '');
  const http = pnpmScope(ROOT, unitChanged(r.dir, 'HEAD').group!.steps[0].args)!;
  for (const dir of ['packages/http', 'packages/connection', 'apps/web']) assert.ok(http.includes(dir), http.join(' '));

  // Anything else in the package is a change like any other.
  r.write('packages/connection/src/other.ts', '');
  const all = pnpmScope(ROOT, unitChanged(r.dir, 'HEAD').group!.steps[0].args)!;
  assert.ok(all.includes('apps/relay'), all.join(' '));
});

test('pnpm test --changed: the prompts and the connection package do not bring the Dispatcher along', (t) => {
  for (const dir of ['packages/prompts', 'packages/connection']) {
    const r = thisRepository(t);
    r.write(`${dir}/src/x.ts`, '');
    const picked = pnpmScope(ROOT, unitChanged(r.dir, 'HEAD').group!.steps[0].args)!;
    assert.ok(picked.includes(dir) && picked.includes('apps/server'), picked.join(' '));
    assert.ok(!picked.includes('apps/dispatcher'), picked.join(' '));
  }
});

test('pnpm test --changed: the cli runs only the files that use the Server when the Server alone brings it along', (t) => {
  const r = thisRepository(t);
  r.write('apps/server/src/x.ts', '');
  const { group, lines } = unitChanged(r.dir, 'HEAD');
  const picked = pnpmScope(ROOT, group!.steps[0].args)!;
  for (const dir of ['apps/server', 'apps/web', 'packages/connection']) assert.ok(picked.includes(dir), picked.join(' '));
  assert.ok(!picked.includes('apps/cli'), picked.join(' '));
  assert.deepEqual(group!.steps.slice(1).map(commandLine), [`pnpm --dir apps/cli test ${CLI_FILES}`]);
  assert.ok(lines.includes('  apps/cli（只跑用到 Server 的 3 个文件）'), lines.join('\n'));
  for (const file of CLI_FILES.split(' ')) assert.ok(existsSync(join(ROOT, 'apps/cli', file)), file);

  // Its own change, or one in something else it depends on, runs all of it.
  for (const path of ['apps/cli/src/x.ts', 'packages/prompts/src/x.ts']) {
    r.git('clean', '-fdq');
    r.write('apps/server/src/x.ts', '');
    r.write(path, '');
    const whole = unitChanged(r.dir, 'HEAD').group!;
    assert.equal(whole.steps.length, 1, path);
    assert.ok(pnpmScope(ROOT, whole.steps[0].args)!.includes('apps/cli'), path);
  }
});

const BINARY = 'pnpm --dir apps/cli test test/binary.test.ts';

test('pnpm test --changed: the compiled command line is tested only for a change that can break it, alone or with its package', (t) => {
  const r = thisRepository(t);
  r.write('apps/cli/test/binary.test.ts', '');
  r.write('apps/cli/src/main.ts', '');
  r.git('add', '-A');
  r.git('commit', '-qm', 'files');
  const steps = (change: () => void) => {
    r.git('checkout', '--', '.');
    r.git('clean', '-fdq');
    change();
    return unitChanged(r.dir, 'HEAD');
  };
  const pkg = JSON.parse(readFileSync(join(ROOT, 'apps/cli/package.json'), 'utf8'));
  const packageJson = (json: object) => () => r.write('apps/cli/package.json', JSON.stringify(json));

  // Its package without it, and a line that says so.
  for (const change of [
    () => r.write('apps/cli/test/login.test.ts', ''),
    () => r.write('apps/cli/src/render.ts', ''),
    () => r.write('packages/prompts/src/x.ts', ''),
    packageJson({ ...pkg, version: '99.0.0' }),
  ]) {
    const { group, lines } = steps(change);
    assert.deepEqual(group!.steps.map((s) => s.env), [{ VIBENCH_TEST_BINARY: 'skip' }], change.toString());
    assert.ok(pnpmScope(ROOT, group!.steps[0].args)!.includes('apps/cli'));
    assert.ok(lines.some((line) => /binary\.test\.ts 不跑/.test(line)), lines.join('\n'));
  }

  // With its package.
  for (const change of [
    ...['main', 'args', 'update', 'entries'].map((name) => () => r.write(`apps/cli/src/${name}.ts`, '2')),
    () => r.write('apps/cli/test/binary.test.ts', '2'),
    packageJson({ ...pkg, scripts: { ...pkg.scripts, build: 'other' } }),
  ]) {
    const { group } = steps(change);
    assert.deepEqual(group!.steps.map((s) => s.env), [undefined], change.toString());
  }

  // Alone, or next to the files that the Server's change runs.
  const deploy = steps(() => r.write('deploy/release/x.ts', ''));
  assert.deepEqual(deploy.group!.steps.map(commandLine), [BINARY]);
  assert.ok(deploy.lines.some((line) => /binary\.test\.ts（deploy\/release\/x\.ts）/.test(line)), deploy.lines.join('\n'));
  assert.equal(steps(() => r.write('deploy/README.md', '')).group, null);
  const both = steps(() => {
    r.write('deploy/release/x.ts', '');
    r.write('apps/server/src/x.ts', '');
  });
  assert.deepEqual(both.group!.steps.slice(1).map(commandLine), [`pnpm --dir apps/cli test ${CLI_FILES}`, BINARY]);
  // Neither has to do with it.
  const relay = steps(() => r.write('apps/relay/src/x.ts', ''));
  assert.ok(!relay.lines.some((line) => line.includes('binary')), relay.lines.join('\n'));
});

test('pnpm test --changed: only the root scripts run their own tests', (t) => {
  const r = repo(t, PACKAGES);
  r.write('scripts/test-run.ts', '2');
  assert.deepEqual(unitChanged(r.dir, 'HEAD').group!.steps.map(commandLine), ['node --test scripts/test/*.test.ts']);
});

test('pnpm test --changed: the root configuration runs every package; so does a base that is no commit here', (t) => {
  const r = repo(t, PACKAGES);
  r.write('pnpm-lock.yaml', '2');
  const all = unitChanged(r.dir, 'HEAD');
  assert.deepEqual(all.group, groupsFor('unit')![0]);
  assert.ok(all.lines.includes('根目录的配置改了（pnpm-lock.yaml），全部运行。'), all.lines.join('\n'));
  assert.deepEqual(unitChanged(r.dir, 'deadbeef'), {
    group: groupsFor('unit')![0],
    lines: ['--changed：deadbeef 不是本地的提交，安全起见全部运行。'],
  });
});

test('pnpm test --changed with nothing to test: exit 0, no lock, no log', async (t) => {
  const r = repo(t, PACKAGES);
  r.write('kb/x.md', '2');
  const lock = join(r.dir, 'heavy.lock');
  const { code, out } = await fakeRun({ command: 'unit', root: r.dir, lock, extra: ['--changed'] }).done;
  assert.equal(code, 0, out);
  assert.match(out, /没有要跑单元测试的改动/);
  assert.ok(!existsSync(lock));
  assert.ok(!existsSync(join(r.dir, 'tmp', 'test-runs')));
  const quiet = await fakeRun({ command: 'unit', root: r.dir, lock, extra: ['--changed', '--quiet'] }).done;
  assert.equal(quiet.code, 0, quiet.out);
  assert.match(quiet.out.split('\n')[0], /^安静模式：/);
  assert.match(quiet.out, /没有要跑单元测试的改动/);
});

// ---- what passed before ----

test('story shards: one failure fails the step, reruns only that page and leaves no pass', async (t) => {
  const r = repo(t, { '.gitignore': 'tmp/\npassed/\n', 'apps/web/package.json': '{}' });
  const [step] = groupsFor('stories')![0].steps;
  const go = (code: number) =>
    fakeRun(
      {
        command: 'stories',
        root: r.dir,
        passed: join(r.dir, 'passed'),
        results: {
          [step.label]: { output: code ? ' FAIL  stories 2 (chromium)  test/stories-2.test.tsx > Example' : '', code },
        },
      },
      { VIBENCH_STORY_SHARDS: '3' },
    ).done;
  const failed = await go(1);
  assert.equal(failed.code, 1, failed.out);
  const fixed = await go(0);
  assert.equal(fixed.code, 0, fixed.out);
  assert.doesNotMatch(fixed.out, /同一份代码/);
  assert.match((await go(0)).out, /同一份代码/);
  assert.match(failed.out, /VIBENCH_STORY_SHARDS=3 pnpm --dir apps\/web test:stories test\/stories-2\.test\.tsx/);
});

test('after a failure the same command runs only what did not pass; a changed dependency and --fresh run it again', async (t) => {
  const r = repo(t, {
    '.gitignore': 'tmp/\npassed/\npnpm-exec-summary.json\n',
    'packages/c/package.json': '{"name":"c"}',
    'packages/c/src/c.ts': '1',
    'apps/a/package.json': '{"name":"a","dependencies":{"c":"workspace:*"}}',
    'apps/b/package.json': '{"name":"b"}',
    'apps/b/src/b.ts': 'broken',
  });
  const step = { label: 'packages', command: 'pnpm', args: ['-r', 'test'], pnpmSummary: true };
  const other = { label: 'others', command: 'pnpm', args: ['--dir', 'x', 'test'], unit: 'stories' };
  const failing = 'apps/b test: test/b.test.ts:\napps/b test: (fail) breaks [1.00ms]';
  const lock = join(r.dir, 'passed', 'heavy.lock');
  const go = (packages: Record<string, boolean>, o: { extra?: string[]; timedOut?: boolean } = {}) => {
    const ok = Object.values(packages).every(Boolean) && !o.timedOut;
    const plan = {
      command: 'unit',
      root: r.dir,
      lock,
      extra: o.extra,
      passed: join(r.dir, 'passed', 'records'),
      scope: ['apps/a', 'apps/b'],
      groups: [{ name: 'unit', limitSeconds: 60, steps: [step, other] }],
      results: {
        packages: { output: ok ? '' : failing, code: ok ? 0 : 1, timedOut: o.timedOut, ...(!o.timedOut && { packages }) },
        others: { output: '', code: 0 },
      },
    };
    return fakeRun(plan, { VIBENCH_TEST_VERBOSE: '1' }).done;
  };
  const skipped = (out: string) => [...out.matchAll(/^(\S+)：同一份代码 \d\d:\d\d 在本机通过，跳过$/gm)].map((m) => m[1]);
  const AGAIN = '再跑同一条命令只会重跑没通过的包。';

  // Ended by its time limit, the step says nothing about its packages: neither is on record.
  const late = await go({}, { timedOut: true });
  assert.equal(late.code, 1, late.out);
  assert.ok(!late.out.includes(AGAIN), late.out);

  const first = await go({ 'apps/a': true, 'apps/b': false });
  assert.equal(first.code, 1, first.out);
  assert.deepEqual(skipped(first.out), ['stories']);
  assert.match(first.out, /fake args: -r test\n/);
  assert.match(first.out, /只补跑失败的文件：\n +pnpm --dir apps\/b test test\/b\.test\.ts\n/);
  assert.ok(first.out.trimEnd().endsWith(AGAIN), first.out);

  const second = await go({ 'apps/b': false });
  assert.deepEqual(skipped(second.out), ['apps/a', 'stories']);
  assert.match(second.out, /fake args: -r --filter !\.\/apps\/a test\n/);
  assert.equal(second.code, 1);

  r.write('apps/b/src/b.ts', 'mended');
  const third = await go({ 'apps/b': true });
  assert.equal(third.code, 0, third.out);
  // The stories' key has every package.
  assert.deepEqual(skipped(third.out), ['apps/a']);

  const logs = readdirSync(join(r.dir, 'tmp', 'test-runs')).length;
  const nothing = await go({});
  assert.equal(nothing.code, 0, nothing.out);
  assert.deepEqual(skipped(nothing.out), ['apps/a', 'apps/b', 'stories']);
  assert.match(nothing.out, /Verified: unit\n/);
  assert.doesNotMatch(nothing.out, /fake args/);
  assert.equal(readdirSync(join(r.dir, 'tmp', 'test-runs')).length, logs, 'no log: nothing ran');

  const fresh = await go({ 'apps/a': true, 'apps/b': true }, { extra: ['--fresh'] });
  assert.deepEqual(skipped(fresh.out), []);
  assert.match(fresh.out, /fake args: -r test\n/);

  r.write('packages/c/src/c.ts', '2');
  const dependency = await go({ 'apps/a': true });
  assert.deepEqual(skipped(dependency.out), ['apps/b']);
});

test('a pass of a package without the compiled command line does not stand for one with it, but the other way round', async (t) => {
  const r = repo(t, { '.gitignore': 'tmp/\npassed/\npnpm-exec-summary.json\n', 'apps/cli/package.json': '{"name":"c"}' });
  const go = (env?: Record<string, string>) =>
    fakeRun({
      command: 'unit',
      root: r.dir,
      passed: join(r.dir, 'passed'),
      scope: ['apps/cli'],
      groups: [
        {
          name: 'unit',
          limitSeconds: 60,
          steps: [{ label: 'p', command: 'pnpm', args: ['-r', 'test'], pnpmSummary: true, env }],
        },
      ],
      results: { p: { output: '', code: 0, packages: { 'apps/cli': true } } },
    }).done;
  const skip = { VIBENCH_TEST_BINARY: 'skip' };
  const ran = async (env?: Record<string, string>) => /▶ p/.test((await go(env)).out);
  assert.equal(await ran(skip), true);
  assert.equal(await ran(skip), false);
  assert.equal(await ran(), true, 'the whole package has not passed yet');
  r.write('apps/cli/x.ts', '');
  assert.equal(await ran(), true);
  assert.equal(await ran(skip), false, 'the whole package has it all');
});

// ---- what grows ----

test('added cases: the it( and test( lines that the change adds to test files, by package, new files included', (t) => {
  const r = repo(t, {
    'apps/server/test/a.test.ts': "it('old', () => {});\n",
    'apps/web/test/b.test.tsx': "test('gone', () => {});\n",
    'apps/server/src/c.ts': '',
  });
  assert.deepEqual(addedCases(r.dir, 'HEAD'), []);
  r.write(
    'apps/server/test/a.test.ts',
    [
      "it('old', () => {});",
      "it('one', () => {});",
      "  test('two', () => {});",
      "  it.each([1, 2])('three %d', () => {});",
      "  test.skipIf(!mac)('four', () => {});",
      '  it.each<[string]>([])(',
      "  await submit('no case');",
      "  // it('is not one');",
      '',
    ].join('\n'),
  );
  r.write('apps/web/test/b.test.tsx', '');
  r.write('apps/web/test/new.test.ts', "test('five', () => {});\ntest('six', () => {});\n");
  r.write('apps/server/src/c.ts', "test('not a test file');\n");
  r.write('scripts/test/d.test.ts', "test('seven', () => {});\n");
  assert.deepEqual(addedCases(r.dir, 'HEAD'), [
    { where: 'apps/server', count: 5 },
    { where: 'apps/web', count: 2 },
    { where: 'scripts', count: 1 },
  ]);
  r.git('add', '-A');
  r.git('commit', '-qm', 'later');
  assert.deepEqual(addedCases(r.dir, 'HEAD'), []);
  assert.equal(addedCases(r.dir, 'HEAD~1').length, 3);
});

const SLOW_OUTPUT = [
  'apps/server test: test/slow.test.ts:',
  'apps/web test:  ✓  logic  test/quick.test.ts (10 tests) 4847ms',
  'apps/server test: (pass) one [3000.50ms]',
  'apps/server test: test/other.test.ts:',
  'apps/server test: (pass) between [10.00ms]',
  'apps/web test:  ❯  logic  test/failed.test.ts (17 tests | 1 failed) 10390ms',
  'apps/server test: test/slow.test.ts:',
  'apps/server test: (fail) two [3000.50ms]',
  // Listed once more at the end.
  'apps/server test: 1 tests failed:',
  'apps/server test: (fail) two [3000.50ms]',
  'apps/web test:      × a case of its own 9999ms',
].join('\n');

test('file times: one line per file from Vitest, the cases of a file added up from bun test and from Vitest case by case', () => {
  assert.deepEqual(fileTimes(SLOW_OUTPUT), [
    { dir: 'apps/web', file: 'test/quick.test.ts', ms: 4847 },
    { dir: 'apps/server', file: 'test/slow.test.ts', ms: 6001 },
    { dir: 'apps/server', file: 'test/other.test.ts', ms: 10 },
    { dir: 'apps/web', file: 'test/failed.test.ts', ms: 10390 },
  ]);
  const cases = [
    ' ✓  stories (chromium)  test/x.browser.test.tsx > draws 260ms',
    ' ×  stories (chromium)  test/x.browser.test.tsx > moves > far 1300ms',
  ].join('\n');
  assert.deepEqual(fileTimes(cases), [{ file: 'test/x.browser.test.tsx', ms: 1560 }]);
});

test('the summary says how many cases the change adds and which files took over 5 seconds, the changed ones first; it fails nothing', async (t) => {
  const r = repo(t, {
    '.gitignore': 'tmp/\n',
    'apps/server/test/slow.test.ts': '',
    'apps/web/test/failed.test.ts': '',
  });
  const plan = (output: string, step = {}) => ({
    command: 'unit',
    root: r.dir,
    groups: [
      { name: 'unit', limitSeconds: 60, steps: [{ label: 'p', command: 'pnpm', args: ['-r', 'test'], pnpmSummary: true, ...step }] },
    ],
    results: { p: { output, code: 0, packages: { 'apps/server': true } } },
  });
  const nothing = await fakeRun(plan('')).done;
  assert.doesNotMatch(nothing.out, /新增|超过 5 秒/);

  r.write('apps/server/test/slow.test.ts', "it('a', () => {});\nit('b', () => {});\n");
  r.write('apps/web/test/new.test.ts', "test('c', () => {});\n");
  const { code, out } = await fakeRun(plan(SLOW_OUTPUT)).done;
  assert.equal(code, 0, out);
  assert.match(out, /\n这次改动新增 3 条用例（apps\/server 2、apps\/web 1）。\n/);
  assert.match(
    out,
    /\n超过 5 秒的文件：apps\/server\/test\/slow\.test\.ts 6\.0s（本次改动过）、apps\/web\/test\/failed\.test\.ts 10\.4s\n/,
  );

  // So has a run of only one package, by its result.
  const bare = SLOW_OUTPUT.split('\n').flatMap((line) => line.match(/^apps\/server test: (.*)/)?.[1] ?? []).join('\n');
  const one = plan(bare);
  one.results.p.code = 1;
  one.results.p.packages['apps/server'] = false;
  const alone = await fakeRun(one).done;
  assert.match(alone.out, /超过 5 秒的文件：apps\/server\/test\/slow\.test\.ts 6\.0s（本次改动过）\n/);
  assert.match(alone.out, /只补跑失败的文件：\n +pnpm --dir apps\/server test test\/slow\.test\.ts\n/);

  // A step in one package has no prefix; a long list is cut; the file that draws every story says nothing.
  const many = Array.from({ length: 14 }, (_, i) => ` ✓ test/f${i}.test.ts (1 test) ${6000 + i}ms`);
  const single = await fakeRun(
    plan([...many, ' ✓ test/stories.test.tsx > all 200000ms', ' ✓ test/stories-3.test.tsx > part 60000ms'].join('\n'), {
      args: ['--dir', 'apps/web', 'test:stories'],
      pnpmSummary: false,
    }),
  ).done;
  assert.match(single.out, /超过 5 秒的文件：apps\/web\/test\/f13\.test\.ts 6\.0s、.* 等 14 个\n/);
  assert.doesNotMatch(single.out, /stories\.test\.tsx/);
});

// ---- --quiet ----

const QUIET_UNIT = 'pnpm -r --no-bail --no-sort --workspace-concurrency=1 --stream --report-summary';
const QUIET_ENV = { VITEST_MAX_WORKERS: '1', BUN_OPTIONS: '--max-concurrency=1', VIBENCH_TEST_WORKERS: '2' };

test('arguments: --quiet and --fresh go anywhere, alone or with --changed [<base>]; their variables do the same', () => {
  const fresh = (extra: string[], env = {}) => parseArgs('unit', extra, env);
  assert.deepEqual(fresh(['--fresh']), { quiet: false, fresh: true, base: null });
  assert.deepEqual(fresh(['--changed', '--fresh', 'main', '--quiet']), { quiet: true, fresh: true, base: 'main' });
  assert.deepEqual(fresh(['--changed'], { VIBENCH_TEST_FRESH: '1' }), { quiet: false, fresh: true, base: 'HEAD' });
  assert.deepEqual(parseArgs('unit', [], {}), { quiet: false, fresh: false, base: null });
  assert.deepEqual(parseArgs('unit', ['--quiet'], {}), { quiet: true, fresh: false, base: null });
  assert.deepEqual(parseArgs('unit', ['--changed', '--quiet'], {}), { quiet: true, fresh: false, base: 'HEAD' });
  assert.deepEqual(parseArgs('unit', ['--quiet', '--changed', 'main'], {}), { quiet: true, fresh: false, base: 'main' });
  assert.deepEqual(parseArgs('unit', ['--changed', 'main', '--quiet'], {}), { quiet: true, fresh: false, base: 'main' });
  assert.deepEqual(parseArgs('hosted', ['--changed'], {}), { quiet: false, fresh: false, base: 'HEAD' });
  assert.deepEqual(parseArgs('all', ['--quiet'], {}), { quiet: true, fresh: false, base: null });
  assert.deepEqual(parseArgs('unit', [], { VIBENCH_TEST_QUIET: '1' }), { quiet: true, fresh: false, base: null });
  assert.deepEqual(parseArgs('unit', ['--changed'], { VIBENCH_TEST_QUIET: '' }), { quiet: false, fresh: false, base: 'HEAD' });
});

test('arguments: anything else is refused, saying what the command takes', () => {
  const refused = (command: string, extra: string[]) => {
    const r = parseArgs(command, extra, {});
    assert.ok('error' in r, `${command} ${extra.join(' ')}`);
    return r.error;
  };
  assert.match(refused('unit', ['--quiet', 'test/x.test.ts']), /（test\/x\.test\.ts）.*只接受 --changed \[<基准>\]、--fresh、--local 和 --quiet/);
  assert.match(refused('all', ['--changed']), /pnpm test:all 不接受参数（--changed），只接受 --fresh、--local 和 --quiet/);
  assert.match(refused('stories', ['--quiet', 'Home']), /（Home）/);
  refused('unit', ['--changed', 'HEAD', 'x']);
});

test('quiet mode: one package at a time, one Vitest worker, one Bun test at a time, two Server workers, 20 minutes for pnpm test; the default is untouched', (t) => {
  const [unit] = groupsFor('unit')!;
  const quiet = quietGroup(unit, {});
  assert.deepEqual(quiet.steps.map(commandLine), [`${QUIET_UNIT} test`, 'node --test scripts/test/*.test.ts']);
  for (const step of quiet.steps) assert.deepEqual(step.env, QUIET_ENV);
  assert.equal(quiet.limitSeconds, 20 * 60);
  assert.equal(commandLine(groupsFor('unit')![0].steps[0]), `${UNIT} test`);
  assert.equal(groupsFor('unit')![0].limitSeconds, 8 * 60);
  assert.equal(groupsFor('unit')![0].steps[0].env, undefined);
  assert.equal(quietGroup(unit, { BUN_OPTIONS: '--smol' }).steps[0].env!.BUN_OPTIONS, '--smol --max-concurrency=1');

  const r = repo(t, PACKAGES);
  r.write('apps/web/src/a.ts', '2');
  const changed = quietGroup(unitChanged(r.dir, 'HEAD').group!, {});
  assert.deepEqual(changed.steps.map(commandLine), [`${QUIET_UNIT} --filter ...{./apps/web} test`]);
  assert.equal(changed.limitSeconds, 20 * 60);

  // The other commands keep their steps and limits; only the runners' parallelism goes down.
  for (const group of groupsFor('all')!.slice(1)) {
    const q = quietGroup(group, {});
    assert.deepEqual([q.limitSeconds, q.steps.map(commandLine)], [group.limitSeconds, group.steps.map(commandLine)]);
    for (const step of q.steps) assert.deepEqual(step.env, QUIET_ENV);
  }
});

test('pnpm test --quiet or VIBENCH_TEST_QUIET=1: the first line says so, the steps run quietly, the summary names it', async (t) => {
  const root = scratch(t);
  const show = `console.log('seen ' + process.argv.slice(1).join(' ') + ' VITEST_MAX_WORKERS=' + process.env.VITEST_MAX_WORKERS + ' BUN_OPTIONS=' + process.env.BUN_OPTIONS + ' VIBENCH_TEST_WORKERS=' + process.env.VIBENCH_TEST_WORKERS)`;
  const step = { label: 'fake pnpm', command: process.execPath, args: ['-e', show, '--', '--workspace-concurrency=4'] };
  const plan = (extra: string[]) => ({ command: 'unit', root, extra, groups: [{ name: 'unit', limitSeconds: 60, steps: [step] }] });
  const [flag, env, plain] = await Promise.all([
    fakeRun(plan(['--quiet']), { VIBENCH_TEST_VERBOSE: '1' }).done,
    fakeRun(plan([]), { VIBENCH_TEST_VERBOSE: '1', VIBENCH_TEST_QUIET: '1' }).done,
    fakeRun(plan([]), { VIBENCH_TEST_VERBOSE: '1' }).done,
  ]);
  for (const quiet of [flag, env]) {
    assert.equal(quiet.code, 0, quiet.out);
    assert.match(quiet.out.split('\n')[0], /^安静模式：.*Server 的 bun test 用 2 个工作进程.*VIBENCH_TEST_WORKERS=2/);
    assert.match(quiet.out, /seen --workspace-concurrency=1 --stream VITEST_MAX_WORKERS=1 BUN_OPTIONS=--max-concurrency=1 VIBENCH_TEST_WORKERS=2\n/);
    assert.match(quiet.out, /════ pnpm test --quiet：通过/);
  }
  assert.equal(plain.code, 0, plain.out);
  assert.doesNotMatch(plain.out, /安静模式/);
  assert.match(plain.out, /seen --workspace-concurrency=4 VITEST_MAX_WORKERS=undefined BUN_OPTIONS=undefined VIBENCH_TEST_WORKERS=undefined\n/);
  assert.match(plain.out, /════ pnpm test：通过/);
  for (const run of [flag, env, plain]) assert.match(run.out, /Verified: unit\n/);
});

test('deployment checks reference existing test files', () => {
  for (const step of groupsFor('deploy')![0]!.steps)
    for (const file of step.args.filter((arg) => arg.endsWith('.test.ts')))
      assert.ok(existsSync(join(import.meta.dirname, '../..', file)), file);
});
