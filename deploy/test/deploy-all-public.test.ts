// ./deploy_all.sh without --local-only (kb/docs/deployment.md「一次发布全部」): live is upgraded to the X.Y.Z package first,
// and only then is that version made public. The steps of `pnpm release public` itself are in release-public.test.ts.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { hostedDeploy, HOST, IDENTITY, QUERIES, world, type T } from './deploy-all-fixture.ts';

/** A version commit on master with its tag and the snapshot `pnpm release prepare` made, everything online behind. */
async function prepared(t: T) {
  const w = await world(t);
  w.write('.gitignore', 'tmp/\n');
  w.write('apps/server/src/main.ts', 'two\n');
  w.write('apps/web/src/main.ts', 'two\n');
  const parent = await w.commit('program');
  const version = async (branch = 'master') => {
    w.write('apps/cli/package.json', '{"name":"@vibench/cli","version":"1.4.0"}\n');
    w.write('CHANGELOG.md', '## 1.4.0\n');
    // Otherwise the same commit when made within the same second.
    return w.commit('release 1.4.0 on ' + branch);
  };
  const source = await version();
  const tree = 'a1b2c3d4e5f6' + '0'.repeat(28);
  const ready = async (commit: string) => {
    await w.git('tag', '-f', 'source/v1.4.0', commit);
    w.write('tmp/release/1.4.0/snapshot/prepared.json', JSON.stringify({ source: commit, tree }));
  };
  await ready(source);
  w.online({ relay: parent, hosted: w.base, live: w.base });
  const confirm = tree.slice(0, 12);
  const archive = join(w.repo, 'tmp/releases/vibench/vibench-1.4.0-darwin-arm64.tar.gz');
  return {
    ...w, parent, source, version, ready, confirm, archive,
    flag: (name: string, on = true) =>
      on ? writeFileSync(join(w.state, name), '') : rmSync(join(w.state, name), { force: true }),
    release: (...args: string[]) => w.run(['--confirm', confirm, '--yes', ...args]),
    /** What live says it is. */
    live: (version: string, build: string) =>
      writeFileSync(join(w.state, 'live.json'), JSON.stringify({ home: 'x', version, build })),
  };
}
const lastLine = (output: string) => output.trimEnd().split('\n').at(-1);
const onlineAfter = [
  `pnpm -s relay:release status --host ${HOST}`,
  'vibench status --json',
  `pnpm -s hosted status --profile nightly --host ${HOST}`,
];

describe('deploy_all.sh for everybody', { concurrency: 4 }, () => {
test('missing Playwright browsers stop both preview and release before going online', async (t) => {
  const w = await prepared(t);
  const env = { PLAYWRIGHT_BROWSERS_PATH: join(w.root, 'empty') };
  for (const flag of ['--dry-run', '--yes']) {
    const r = await w.run(['--confirm', w.confirm, flag], env);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /chromium-\d+[^]*chromium_headless_shell-\d+[^]*webkit-\d+/);
    assert.match(r.stderr, /playwright install chromium webkit/);
    assert.deepEqual(r.calls, []);
  }
  const preview = (...skip: string[]) => w.run(['--local-only', '--dry-run', '--skip-live', ...skip], env);
  const local = await preview();
  assert.equal(local.status, 1);
  assert.match(local.stderr, /playwright install chromium webkit/);
  const skipped = await preview('--skip-hosted-e2e', '--skip-web-build');
  assert.equal(skipped.status, 0, skipped.stderr);
});

test('live gets the X.Y.Z package itself, and only then is that version made public', async (t) => {
  const w = await prepared(t);
  const dry = await w.run(['--confirm', w.confirm, '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr + dry.stdout);
  assert.match(dry.stdout, /公开 +1\.4\.0：.*a1b2c3d4e5f6.*Discord 公告/);
  assert.deepEqual(dry.calls, QUERIES);
  assert.ok(!existsSync(join(w.repo, 'tmp/deploy-all')), 'a plan takes no lock');

  const r = await w.release();
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.calls, [
    ...QUERIES,
    'pnpm install --frozen-lockfile',
    'pnpm test:hosted',
    'pnpm typecheck',
    `pnpm -s hosted build --profile nightly --ref ${w.source}`,
    `pnpm -s release build --ref ${w.source} --version 1.4.0 --channel stable --devices none`,
    hostedDeploy(w.repo, w.source, true),
    `pnpm -s release public 1.4.0 --confirm ${w.confirm} --before-live --package ${w.archive}`,
    `vibench upgrade --from ${w.archive} --yes`,
    hostedDeploy(w.repo, w.source),
    ...onlineAfter,
    `pnpm -s release public 1.4.0 --confirm ${w.confirm}`,
  ]);
  assert.equal(lastLine(r.stdout), '1.4.0 已公开，本机、GitHub、手机网页一致');
  assert.equal(JSON.parse(readFileSync(join(w.repo, 'tmp/release/1.4.0/checks.json'), 'utf8')).build, w.source);
  assert.ok(!existsSync(join(w.repo, 'tmp/deploy-all/lock')), 'the lock is given back');
});

test('after a failed upgrade nothing is made public; run again, it neither checks nor builds twice', async (t) => {
  const w = await prepared(t);
  const failed = await w.run(['--confirm', w.confirm, '--yes'], {
    VIBENCH_CODESIGN_IDENTITY: IDENTITY,
    FAKE_UPGRADE_EXIT: '37',
  });
  assert.equal(failed.status, 37);
  assert.equal(failed.calls.at(-1), `vibench upgrade --from ${w.archive} --yes`);
  assert.deepEqual(failed.calls.filter((call) => call.includes('release public') && !call.includes('--before-live')), []);
  assert.equal(lastLine(failed.stdout), '没有公开 1.4.0：停在「升级 live」，原因见上面');

  const again = await w.release();
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.deepEqual(again.calls.filter((call) => /install|test:hosted|typecheck|release build/.test(call)), []);
  assert.ok(again.calls.includes(`vibench upgrade --from ${w.archive} --yes`));
  assert.equal(again.calls.at(-1), `pnpm -s release public 1.4.0 --confirm ${w.confirm}`);
});

test('stopped after the upgrade, it says who has which version, and goes on without a second upgrade', async (t) => {
  const w = await prepared(t);
  w.flag('nightly-fail');
  const failed = await w.release();
  assert.equal(failed.status, 1);
  assert.ok(!failed.calls.includes(`pnpm -s release public 1.4.0 --confirm ${w.confirm}`));
  assert.equal(
    lastLine(failed.stdout),
    '本机已是 1.4.0，用户还是上一版。停在「发布托管 Web」。接着做：重跑同一条命令，本机不会再升级一次',
  );
  w.flag('nightly-fail', false);
  // In the last step `release public` itself says where it stands.
  w.flag('public-fail');
  const inPublic = await w.release();
  assert.equal(inPublic.status, 1);
  assert.doesNotMatch(inPublic.stdout, /停在/);
  assert.equal(lastLine(inPublic.stderr), '本机已是 1.4.0，用户还是 1.3.1。停在「上传附件」');
  w.flag('public-fail', false);
  // Even with everything of ours up to date.
  w.online({ relay: w.source, hosted: w.source, live: null });
  w.live('1.4.0', w.source);
  const again = await w.release();
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.match(again.stdout, /live +\S+ （已经是 1\.4\.0，不再升级）/);
  assert.deepEqual(again.calls, [...QUERIES, ...onlineAfter, `pnpm -s release public 1.4.0 --confirm ${w.confirm}`]);
});

test('without --local-only it refuses before querying anything: unread content, a skipped part, a commit that is no version', async (t) => {
  const w = await prepared(t);
  const cases: [string[], RegExp][] = [
    // What everybody ran when it only upgraded this Mac: told of both ways, and nothing gets out.
    [[], /公开给所有用户.*pnpm release prepare.*--confirm[^]*只升级本机.*--local-only/],
    [['--ref', w.source], /公开给所有用户.*--confirm/],
    [['--confirm'], /--confirm 后面要跟/],
    [['--local-only', '--confirm', w.confirm], /--confirm 是公开时用的/],
    [['--with-devices', '--confirm', w.confirm], /--with-devices 只和 --local-only 一起用/],
    [['--public', '--confirm', w.confirm], /未知参数：--public/],
    ...['--skip-live', '--skip-relay', '--skip-web-build', '--skip-hosted-e2e', '--skip-relay-slow'].map(
      (skip): [string[], RegExp] => [['--confirm', w.confirm, skip], /--skip-\* 只和 --local-only 一起用/],
    ),
    [['--skip-live'], /--skip-\* 只和 --local-only 一起用/],
    [['--confirm', 'ffffffffffff'], /不是 1\.4\.0 准备好的内容（a1b2c3d4e5f6）/],
    [['--confirm', w.confirm.slice(0, 11)], /不是 1\.4\.0 准备好的内容/],
    [['--confirm', w.confirm, '--ref', w.parent], /没有唯一的 source\/vX\.Y\.Z 标签（找到：没有）/],
  ];
  for (const [args, reason] of cases)
    for (const mode of ['--yes', '--dry-run']) {
      const r = await w.run([mode, ...args]);
      assert.notEqual(r.status, 0, args.join(' '));
      assert.match(r.stderr, reason, args.join(' '));
      assert.deepEqual(r.calls, [], args.join(' '));
    }
  // Prepared from another commit than the tag's: what was read is not what would go out.
  w.write('tmp/release/1.4.0/snapshot/prepared.json', JSON.stringify({ source: w.parent, tree: w.confirm }));
  const other = await w.release();
  assert.match(other.stderr, /不是 1\.4\.0 准备好的内容（）/);
  assert.deepEqual(other.calls, []);
});

test('publishing never takes live back, nor gives one version two contents', async (t) => {
  const w = await prepared(t);
  w.write('kb/notes/a.md', 'two\n');
  const docs = await w.commit('docs');
  w.write('apps/server/src/main.ts', 'three\n');
  const newer = await w.commit('server');
  const args = ['--confirm', w.confirm, '--ref', w.source, '--dry-run'];
  const cases: [string, string, RegExp | undefined][] = [
    ['1.4.0-local.202612250900', newer, /里有 1\.4\.0 没有的改动/],
    ['1.4.0', w.parent, /同一个版本号不能有两份内容/],
    ['1.4.0-local.202612250900', docs, undefined],
  ];
  for (const [version, build, refused] of cases) {
    w.live(version, build);
    const r = await w.run(args);
    assert.equal(r.status, refused ? 1 : 0, r.stderr + r.stdout);
    if (refused) assert.match(r.stderr, refused);
    else assert.match(r.stdout, /live +\S+ → /);
  }
});

test('a version commit right after a commit of master may stay off master, any other commit may not', async (t) => {
  const w = await prepared(t);
  await w.git('checkout', '-q', '-b', 'release/1.4.0', w.parent);
  const release = await w.version('release/1.4.0');
  w.write('apps/server/src/main.ts', 'slipped in\n');
  await w.git('add', '-A');
  await w.git('commit', '-q', '--amend', '-m', 'release 1.4.0 and more');
  const more = await w.git('rev-parse', 'HEAD');
  await w.git('checkout', '-q', '-b', 'second', release);
  w.write('CHANGELOG.md', '## 1.4.0\n\nagain\n');
  const second = await w.commit('a second one on top');
  await w.git('checkout', '-q', 'master');
  for (const commit of [more, second]) {
    const r = await w.run(['--local-only', '--dry-run', '--ref', commit]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /不在 master 上/);
    assert.deepEqual(r.calls, []);
  }
  await w.ready(release);
  const r = await w.release('--ref', release);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(r.calls.includes(`pnpm -s release build --ref ${release} --version 1.4.0 --channel stable --devices none`));
});

test('of two releases at the same time the second stops at once and says who is releasing', async (t) => {
  const w = await prepared(t);
  writeFileSync(join(w.state, 'second'), w.repo);
  const r = await w.release();
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const second = readFileSync(join(w.state, 'second-output'), 'utf8');
  assert.match(second, new RegExp(`已经有一次发布在进行：\\./deploy_all\\.sh 公开 1\\.4\\.0（提交 ${w.source.slice(0, 9)}`));
  assert.match(second, /exit 1\n$/);
  assert.ok(!existsSync(join(w.state, 'second-calls')), 'it did nothing');
});

// The website and the announcement on Discord are the last steps of `release public`, and nothing else starts them.
test('--local-only keeps a version that is ready to itself: a -local package, nothing public or announced, the shorter checks', async (t) => {
  const w = await prepared(t);
  for (const mode of ['--dry-run', '--yes']) {
    const r = await w.run(['--local-only', mode]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /live +\S+ → /);
    assert.doesNotMatch(r.calls.join('\n') + r.stdout, /release public|typecheck|公开|公告|stable/);
  }
});
});
