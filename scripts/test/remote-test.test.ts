import { describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { whereToRun } from '../test-run.ts';

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'vrt-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const write = (name: string, data: string) => writeFileSync(join(cwd, name), data, { mode: 0o755 });
  git('init', '-q');
  write('.gitignore', 'ignored\n*.ignored\ntmp/\nvibench-remote/\n');
  write('tracked', 'original');
  write('pnpm-lock.yaml', 'lock');
  git('add', '.');
  const commit = (...args: string[]) =>
    git(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      ...args,
    );
  commit('-m', 'initial');
  commit('--allow-empty', '-m', 'current');
  write('tracked', 'staged');
  git('add', 'tracked');
  write('tracked', 'working');
  write('new', 'new');
  // Something that `--changed` has tests for.
  mkdirSync(join(cwd, 'scripts'));
  write('scripts/new.ts', '');
  write('secret.ignored', 'secret');
  mkdirSync(join(cwd, 'ignored'));
  return { cwd, git, write };
}

const FIXTURE = resolve(import.meta.dirname, 'fixtures/root-command.ts');

function run(cwd: string, host = '', group = ['unit', '--changed'], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [FIXTURE, ...group], {
    cwd,
    env: {
      ...process.env,
      HOME: join(cwd, 'ignored'),
      PATH: join(cwd, 'ignored') + ':' + process.env.PATH,
      VIBENCH_REMOTE_TEST_HOST: host,
      // These tests also run on the test machine, where it is 1.
      VIBENCH_TEST_LOCAL: '',
      VIBENCH_TEST_INSIDE: '',
      VIBENCH_TEST_FRESH: '',
      VIBENCH_TEST_PASSED_DIR: join(cwd, 'ignored/passed'),
      VRT_TEST_CLOCK: join(cwd, 'ignored/clock'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const listeners: (() => void)[] = [];
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      output += chunk;
      listeners.forEach((fn) => fn());
    });
  const done = new Promise<number | null>((resolve) => child.on('close', resolve));
  const until = (pattern: RegExp) =>
    Promise.race([
      new Promise<void>((resolve) => {
        const check = () => {
          if (pattern.test(output)) resolve();
        };
        listeners.push(check);
        check();
      }),
      done.then(() => {
        throw Error(output);
      }),
    ]);
  return { child, done, until, output: () => output };
}

function transport(t: TestContext, time = '1200') {
  const f = fixture(t);
  f.git('config', 'vibench.remoteTestHost', 'tester@local.invalid');
  f.write(
    'ignored/ssh',
    `#!/bin/bash
echo call >> "$HOME/ssh-calls"
if test -f "$HOME/asleep"; then
  # Asleep "till-0600": it answers from the second call after 06:00 on.
  test "$(cat "$HOME/asleep") $(cat "$HOME/clock")" != 'till-0600 0601' || rm "$HOME/asleep"
  echo 'ssh: connect to host local.invalid port 22: Operation timed out' >&2
  exit 255
fi
case "$*" in *tester@local.invalid*) ;; *) echo 'unexpected host' >&2; exit 255;; esac
cd "$HOME"
export VRT_TEST_CLOCK="$HOME/clock"
exec bash -c "\${!#}"
`,
  );
  const clock = (now: string) => {
    f.write('ignored/clock.new', now);
    renameSync(join(f.cwd, 'ignored/clock.new'), join(f.cwd, 'ignored/clock'));
  };
  clock(time);
  for (const cmd of ['mise', 'uv']) f.write('ignored/' + cmd, '#!/bin/sh\nexit 0');
  f.write(
    'ignored/pnpm',
    `#!/bin/sh
case "$1" in test|test:*) ;; *) exit 0;; esac
echo "start $1" >> "$HOME/order"
trap 'echo "end $1" >> "$HOME/order"' EXIT
git status --porcelain
echo "other lane $VIBENCH_TEST_OTHER_LANE"
echo "local $VIBENCH_TEST_LOCAL"
echo "shards <$VIBENCH_STORY_SHARDS>"
echo "fresh <$VIBENCH_TEST_FRESH> passed $VIBENCH_TEST_PASSED_DIR"
test "$(git rev-list --count HEAD)" = 1 || exit 19
git cat-file -e "$(git cat-file -p HEAD | awk '/^parent / {print $2;exit}')" 2>/dev/null && exit 20
git show :tracked
cat tracked new
test ! -f secret.ignored || exit 18
if test -f hold; then
  echo "holding $$"
  exec tail -f /dev/null
fi
mkdir -p tmp/test-runs && echo ran > tmp/test-runs/unit-1.log
exit 37`,
  );
  /** Starts a group. A held one keeps running until it is stopped. */
  const start = (group: string, hold = false) => {
    if (hold) f.write('hold', '');
    else rmSync(join(f.cwd, 'hold'), { force: true });
    const job = run(f.cwd, '', [group]);
    t.after(() => {
      job.child.kill();
    });
    return job;
  };
  return { ...f, clock, start };
}

const HOST = 'tester@local.invalid';

test('story shards: opt in only on the test machine for stories alone', async (t) => {
  const { cwd } = transport(t, '2359');
  const env = { VIBENCH_STORY_SHARDS: '3' };
  for (const [group, switches, expected] of [
    ['stories', {}, ''],
    ['stories', env, '3'],
    ['all', env, ''],
  ] as const) {
    const job = run(cwd, '', [group], switches);
    assert.equal(await job.done, 37, job.output());
    assert.match(job.output(), new RegExp('^shards <' + expected + '>$', 'm'));
    if (!expected) assert.doesNotMatch(job.output(), /shards <3>/);
  }
});
const NO_RESULT = /没有测试结果。等测试机恢复后重跑；急用先问用户，同意后加 --local/;

describe('which machine a root command uses', { concurrency: true, timeout: 30000 }, () => {
  test('where a root command runs: the test machine this repository names, or here with the reason', (t) => {
    const f = fixture(t);
    const where = (command: string, extra: string[], env: NodeJS.ProcessEnv = {}) =>
      whereToRun(command, extra, f.cwd, env);
    // No test machine: here, and nothing to say about it.
    assert.deepEqual(where('unit', []), { host: null, line: null });
    assert.deepEqual(where('unit', ['--local']), { host: null, line: null });
    assert.equal(where('stories', [], { VIBENCH_REMOTE_TEST_HOST: HOST }).host, HOST);

    f.git('config', 'vibench.remoteTestHost', HOST);
    for (const [command, ...extra] of [
      ['unit'],
      ['unit', '--changed', 'HEAD'],
      ['stories'],
      ['hosted'],
      ['all'],
    ]) {
      const { host, line } = where(command!, extra);
      assert.equal(host, HOST);
      assert.match(line!, /^在测试机 local\.invalid 上跑：pnpm test/);
    }
    assert.deepEqual(where('unit', ['--changed', '--local']), { host: null, line: '在本机跑（--local）' });
    // remote-test-host.sh sets it as well, so a command on the test machine is not sent on.
    assert.deepEqual(where('hosted', [], { VIBENCH_TEST_LOCAL: '1' }), {
      host: null,
      line: '在本机跑（VIBENCH_TEST_LOCAL=1）',
    });
    assert.deepEqual(where('deploy', []), { host: null, line: null });
  });

  test('a change without anything to test is looked at here; one with something goes to the test machine', (t) => {
    const f = fixture(t);
    f.git('config', 'vibench.remoteTestHost', HOST);
    f.git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'x');
    rmSync(join(f.cwd, 'scripts/new.ts'));
    f.write('README.md', 'changed');
    for (const command of ['unit', 'hosted']) {
      const { host, line } = whereToRun(command, ['--changed'], f.cwd, {});
      assert.equal(host, null, command);
      assert.match(line!, /^在本机跑（这次改动没有要跑的测试）/);
    }
    assert.equal(whereToRun('unit', [], f.cwd, {}).host, HOST);
    f.write('scripts/a.ts', '');
    assert.equal(whereToRun('unit', ['--changed'], f.cwd, {}).host, HOST);
  });

  test('--local, VIBENCH_TEST_LOCAL=1 and a documents-only change do not contact the test machine', async (t) => {
    const { cwd, write, git } = transport(t);
    write('.gitignore', 'ignored\n*.ignored\ntmp/\n');
    // The fake pnpm ends every package run with 0.
    rmSync(join(cwd, 'scripts/new.ts'));
    mkdirSync(join(cwd, 'packages/a'), { recursive: true });
    write('packages/a/package.json', '{}');
    write('pnpm-lock.yaml', 'lock');
    for (const [extra, env] of [
      [['--local'], {}],
      [[], { VIBENCH_TEST_LOCAL: '1' }],
    ] as [string[], Record<string, string>][]) {
      const job = run(cwd, '', ['unit', '--changed', ...extra], env);
      assert.equal(await job.done, 0, job.output());
      assert.match(job.output(), /^在本机跑（.*\n/);
      assert.match(job.output(), /✓ pnpm -r/);
    }
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x');
    write('README.md', 'changed');
    const docs = run(cwd);
    assert.equal(await docs.done, 0, docs.output());
    assert.match(docs.output(), /没有要跑单元测试的改动/);
    assert.ok(!existsSync(join(cwd, 'ignored/ssh-calls')));
  });

  test('--quiet only means something here', async (t) => {
    const { cwd } = transport(t);
    const job = run(cwd, '', ['unit', '--quiet']);
    assert.equal(await job.done, 2);
    assert.match(job.output(), /--quiet 只用于本机，要在本机跑再加 --local/);
    assert.ok(!existsSync(join(cwd, 'ignored/ssh-calls')));
  });

  test('a test machine that cannot be reached: 75, and what to do next', async (t) => {
    const { cwd, write } = transport(t);
    write('ignored/asleep', '');
    const job = run(cwd);
    assert.equal(await job.done, 75, job.output());
    assert.match(job.output(), /^在测试机 local\.invalid 上跑：pnpm test --changed\n/);
    assert.match(job.output(), /Operation timed out/);
    assert.match(job.output(), NO_RESULT);
    const invalid = run(cwd, '-oProxyCommand=x');
    assert.equal(await invalid.done, 75, invalid.output());
    assert.match(invalid.output(), /测试机地址无效/);
  });

  test('a base that is no commit here: 75, without blaming the test machine', async (t) => {
    const { cwd } = transport(t);
    const job = run(cwd, '', ['unit', '--changed', 'nowhere']);
    assert.equal(await job.done, 75, job.output());
    assert.match(job.output(), /没有测试结果。--changed 的基准 nowhere 不是本地的提交/);
    assert.doesNotMatch(job.output(), NO_RESULT);
  });

  test('status and clean ask the test machine; without one they say how to name it', async (t) => {
    const { cwd, git, start } = transport(t);
    const admin = async (...args: string[]) => {
      const job = run(cwd, '', ['unit', ...args]);
      return { code: await job.done, out: job.output() };
    };
    assert.deepEqual(await admin('status'), { code: 0, out: '没有远程任务\n' });
    const unit = start('unit', true);
    await unit.until(/holding/);
    assert.match((await admin('status')).out, / unit 运行中\n$/);
    const refused = await admin('clean');
    assert.equal(refused.code, 75);
    assert.match(refused.out, /仍有任务，不能清理/);
    unit.child.kill('SIGINT');
    assert.equal(await unit.done, 130);
    assert.match((await admin('clean')).out, /已清理专用目录/);
    assert.ok(!existsSync(join(cwd, 'ignored/vibench-remote')));
    assert.equal((await admin('status', 'x')).code, 2);

    git('config', '--unset', 'vibench.remoteTestHost');
    const missing = await admin('status');
    assert.equal(missing.code, 75);
    assert.match(missing.out, /git config --local vibench.remoteTestHost .*账号.*主机/);
  });
});

// It takes no new group from 01:10 and is asleep, not reachable at all, from 01:30 to 06:00.
describe('while the test machine is closed', { concurrency: true, timeout: 30000 }, () => {
  test('shortly before 06:00 a command waits, then sends the files as they are by then', async (t) => {
    const { cwd, clock, write, start } = transport(t, '0545');
    write('ignored/asleep', 'till-0600');
    const job = start('unit');
    await job.until(/测试机 06:00 开始接单，已经排上，到时自动开始；这条命令放后台，先做别的/);
    write('tracked', 'edited while waiting');
    clock('0601');
    assert.equal(await job.done, 37, job.output());
    assert.match(job.output(), /按 06:01 的工作区跑/);
    assert.match(job.output(), /edited while waiting/);
    assert.equal(job.output().match(/已经排上/g)!.length, 1);
    // The log's own name for itself is a path on that machine; the last lines say where it is here.
    const [, dir, log] = /本机日志和截图 (\S+)\n {2}(\S+\.log)\n/.exec(job.output())!;
    assert.equal(readFileSync(join(dir!, log!), 'utf8'), 'ran\n');
  });

  test('earlier in the night it ends at once and says when to run it again', async (t) => {
    const { cwd, clock, write, start } = transport(t, '0110');
    const again = /没有测试结果。测试机 06:00 开始接单，06:00 后重跑这条命令：pnpm test:hosted --changed HEAD/;
    const early = () => run(cwd, '', ['hosted', '--changed', 'HEAD']);
    mkdirSync(join(cwd, 'apps/relay/src'), { recursive: true });
    write('apps/relay/src/a.ts', '');
    const answering = early();
    assert.equal(await answering.done, 75);
    assert.match(answering.output(), again);
    assert.doesNotMatch(answering.output(), /--local/);
    clock('0544');
    write('ignored/asleep', '');
    const asleep = early();
    assert.equal(await asleep.done, 75);
    assert.match(asleep.output(), again);
    clock('0600');
    rmSync(join(cwd, 'ignored/asleep'));
    assert.equal(await start('unit').done, 37);
  });

  test('a group still queued at 01:10 is given back the same way', async (t) => {
    const { clock, start } = transport(t, '0109');
    await start('unit', true).until(/holding/);
    const next = start('unit');
    await next.until(/等待 \S+ unit/);
    clock('0110');
    assert.equal(await next.done, 75, next.output());
    assert.match(next.output(), /06:00 后重跑这条命令：pnpm test\n/);
  });

  test('one that is still away well after 06:00 has no result, and a waiting command can be interrupted', async (t) => {
    const { clock, write, start } = transport(t, '0559');
    write('ignored/asleep', '');
    const away = start('unit');
    const stopped = start('stories');
    await Promise.all([away.until(/已经排上/), stopped.until(/已经排上/)]);
    stopped.child.kill('SIGINT');
    assert.equal(await stopped.done, 130, stopped.output());
    clock('0600');
    assert.equal(await away.done, 75, away.output());
    assert.match(away.output(), NO_RESULT);
  });
});

test(
  'closing SSH stdin releases the lane to the next isolated snapshot and preserves its exit code',
  { timeout: 30000 },
  async (t) => {
    const { cwd, write, git } = transport(t);
    const override = run(cwd, 'tester@offline.invalid');
    assert.equal(await override.done, 75);
    assert.match(override.output(), /unexpected host/);
    const status = git('status', '--porcelain');
    const index = readFileSync(join(cwd, '.git/index'));
    write('hold', '');
    const first = run(cwd);
    t.after(() => {
      first.child.kill();
    });
    await first.until(/holding \d+/);
    const pid = Number(first.output().match(/holding (\d+)/)![1]);
    rmSync(join(cwd, 'hold'));
    const second = run(cwd, '', ['unit', '--changed', '--fresh']);
    t.after(() => {
      second.child.kill();
    });
    await second.until(/排队/);
    first.child.kill('SIGINT');
    assert.equal(await first.done, 130);
    assert.equal(await second.done, 37, second.output());
    assert.ok(second.output().includes(status), second.output());
    assert.match(second.output(), /stagedworkingnew/);
    assert.match(second.output(), /^other lane \/.*\/vibench-remote\/2\.lane$/m);
    assert.match(second.output(), /^local 1$/m);
    assert.match(second.output(), /^fresh <1> passed \/.*\/vibench-remote\/passed$/m);
    assert.deepEqual(readFileSync(join(cwd, '.git/index')), index);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  },
);

// From 19:00 to 24:00 someone else uses the test machine.
describe('one job at a time from 19:00 to 24:00', { concurrency: true, timeout: 30000 }, () => {
  test('a group for the free lane waits, and says why', async (t) => {
    const { start } = transport(t, '1900');
    const unit = start('unit', true);
    await unit.until(/holding/);
    const stories = start('stories');
    await stories.until(/排队 .*等待 \S+ unit.*19:00–24:00 一次只跑一组/);
    unit.child.kill('SIGINT');
    assert.equal(await stories.done, 37, stories.output());
    // The other lane is taken by the job itself, which must not count as another job.
    assert.match(stories.output(), /^other lane \/.*\/vibench-remote\/none$/m);
    assert.match(stories.output(), /^fresh <> passed/m);
  });

  test('before 19:00 the two lanes run side by side', async (t) => {
    const { start } = transport(t, '1859');
    await start('unit', true).until(/holding/);
    const stories = start('stories');
    assert.equal(await stories.done, 37, stories.output());
    assert.doesNotMatch(stories.output(), /排队/);
  });

  test('a job still waiting at 19:00 also waits for the other lane', async (t) => {
    const { start, clock } = transport(t, '1859');
    const unit = start('unit', true);
    await unit.until(/holding/);
    const stories = start('stories', true);
    await stories.until(/holding/);
    const next = start('unit');
    await next.until(/等待 \S+ unit/);
    clock('1900');
    unit.child.kill('SIGINT');
    await next.until(/等待 \S+ stories/);
    stories.child.kill('SIGINT');
    assert.equal(await next.done, 37, next.output());
  });

  test('a job still waiting at 24:00 needs only its own lane again', async (t) => {
    const { start, clock } = transport(t, '1859');
    await start('stories', true).until(/holding/);
    clock('2359');
    const unit = start('unit');
    await unit.until(/等待 \S+ stories/);
    clock('0000');
    assert.equal(await unit.done, 37, unit.output());
  });

  test('all runs its groups one after another', async (t) => {
    const { cwd, start } = transport(t, '2359');
    const all = start('all');
    assert.equal(await all.done, 37, all.output());
    assert.deepEqual(
      readFileSync(join(cwd, 'ignored/order'), 'utf8').trim().split('\n'),
      ['test', 'test:stories', 'test:deploy', 'test:hosted'].flatMap((name) => ['start ' + name, 'end ' + name]),
    );
  });
});
