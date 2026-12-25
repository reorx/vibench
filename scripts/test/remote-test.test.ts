import { describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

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
  write('secret.ignored', 'secret');
  mkdirSync(join(cwd, 'ignored'));
  return { cwd, git, write };
}

function run(cwd: string, host = '', group = ['unit', '--changed']) {
  const child = spawn(process.execPath, [resolve('scripts/remote-test.ts'), ...group], {
    cwd,
    env: {
      ...process.env,
      HOME: join(cwd, 'ignored'),
      PATH: join(cwd, 'ignored') + ':' + process.env.PATH,
      VIBENCH_REMOTE_TEST_HOST: host,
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
test "$(git rev-list --count HEAD)" = 1 || exit 19
git cat-file -e "$(git cat-file -p HEAD | awk '/^parent / {print $2;exit}')" 2>/dev/null && exit 20
git show :tracked
cat tracked new
test ! -f secret.ignored || exit 18
if test -f hold; then
  echo "holding $$"
  exec tail -f /dev/null
fi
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

test('offline has no result', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'vrt-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'ignored'));
  writeFileSync(join(cwd, 'ignored/ssh'), '#!/bin/sh\nexit 255', { mode: 0o755 });
  const missing = run(cwd);
  assert.equal(await missing.done, 75);
  assert.match(missing.output(), /git config --local vibench.remoteTestHost .*账号.*主机/);
  const job = run(cwd, 'offline.invalid');
  assert.equal(await job.done, 75, job.output());
  assert.match(job.output(), /pnpm test --changed/);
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
    const second = run(cwd);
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
