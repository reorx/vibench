// deploy_all.sh (kb/plans/2026-11-13-release-install/live-switch.md 准备阶段 2): live is the installed version, so its
// online build comes from ~/.vibench/bin/vibench status --json and it is published with pnpm release build and
// vibench upgrade --from. Runs the real script in a throwaway repository and HOME: pnpm and vibench are fakes
// that log their arguments, so nothing reaches the VPS, live or the real ~/.vibench. All of it is about a release
// for this Mac alone (--local-only); the one for everybody is in deploy-all-public.test.ts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, watch, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { SESSION_MARKERS } from '../../apps/cli/src/admin/commands.ts';
import { BUILDER_IMPORTS, RELAY_COPIED, RELAY_SOURCE } from '../hosted/relay-changes.ts';
import { ARCHIVE, HOST, IDENTITY, KEYCHAIN, QUERIES, SHA_ONE, SHA_TWO, TEAM, UTF8, hostedDeploy, world as anyWorld, type T } from './deploy-all-fixture.ts';
import { fixtureRepo, scratch, write } from './release-fixture.ts';

async function world(t: T) {
  const w = await anyWorld(t);
  const run: typeof w.run = (args, ...rest) => w.run(['--local-only', ...args], ...rest);
  return { ...w, run };
}

test('nightly follows the selected commit’s direct and transitive Web workspace dependencies', async (t) => {
  const w = await world(t);
  w.write('packages/work-report/index.ts', 'export const report = 1;');
  const direct = await w.commit('report only');
  w.write('packages/formatter/index.ts', 'export const format = 1;');
  const indirect = await w.commit('formatter only');
  w.write(
    'apps/web/package.json',
    JSON.stringify({
      name: '@vibench/web',
      devDependencies: { '@vibench/missing': 'workspace:*' },
    }),
  );
  await w.commit('broken dependency on HEAD');
  const args = ['--dry-run', '--skip-relay', '--skip-live'];
  for (const [base, ref] of [
    [w.base, direct],
    [direct, indirect],
  ]) {
    w.online({ relay: base, hosted: base, live: base });
    const r = await w.run([...args, '--ref', ref]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`托管 Web +${w.short(base)} → ${w.short(ref)}`));
  }
  const broken = await w.run(args);
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /apps\/web.*@vibench\/missing/);
});

const MARKERS = {
  VIBENCH_DEVICE_HOME: '',
  VIBENCH_URL: 'url',
  VIBENCH_SESSION: 'session',
  VIBENCH_SESSION_AUTH: 'fake-auth',
};
const SESSION = {
  ...MARKERS,
  VIBENCH_CODESIGN_IDENTITY: IDENTITY,
  FAKE_CHECK_ENV: IDENTITY,
};

test('session: dry-run and --skip-live work without --detach', async (t) => {
  const w = await world(t);
  w.write('apps/server/src/main.ts', 'two\n');
  const head = await w.commit('server');
  w.online({ relay: head, hosted: head, live: w.base });
  const dry = await w.run(['--dry-run'], SESSION);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /live +\S+ →/);
  assert.deepEqual(dry.calls, QUERIES);
  const skip = await w.run(['--skip-live', '--yes'], SESSION);
  assert.equal(skip.status, 0, skip.stderr);
  assert.deepEqual(skip.calls, QUERIES.slice(1));
});

test('even one empty session marker refuses foreground deployment before any work', async (t) => {
  const w = await world(t);
  assert.deepEqual(Object.keys(MARKERS).sort(), [...SESSION_MARKERS].sort());
  for (const marker of SESSION_MARKERS) {
    const r = await w.run(['--yes'], { [marker]: '' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /会话.*--detach.*--yes/);
    assert.deepEqual(r.calls, []);
  }
});

test('--detach requires --yes even outside a session', async (t) => {
  const w = await world(t);
  const r = await w.run(['--detach']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--yes/);
  assert.deepEqual(r.calls, []);
});

function finishedLog(path: string) {
  return new Promise<string>((resolve, reject) => {
    const watcher = watch(path, check);
    const timeout = AbortSignal.timeout(5000);
    timeout.onabort = () => {
      watcher.close();
      reject(new Error(readFileSync(path, 'utf8')));
    };
    function check() {
      const output = readFileSync(path, 'utf8');
      if (!/\nDONE \d+\n$/.test(output)) return;
      watcher.close();
      timeout.onabort = null;
      resolve(output);
    }
    check();
  });
}

test('--detach survives the original session and records the actual exit code with a private log', async (t) => {
  const w = await world(t);
  w.write('apps/server/src/main.ts', 'two\n');
  const head = await w.commit('server');
  w.online({ relay: head, hosted: head, live: w.base });
  for (const code of [37, 0]) {
    const r = await w.run(
      ['--detach', '--yes', '--ref', head],
      {
        ...SESSION,
        FAKE_UPGRADE_EXIT: code ? String(code) : '',
      },
      true,
    );
    assert.equal(r.signal, 'SIGTERM', r.stderr);
    const log = r.stdout.match(/日志：(.+)\n/)?.[1];
    assert.ok(log, r.stdout);
    assert.equal(dirname(log), join(w.repo, 'tmp/deploy-all'));
    assert.equal(statSync(log).mode & 0o077, 0);
    const output = await finishedLog(log);
    assert.ok(output.endsWith('DONE ' + code + '\n'), output);
    assert.doesNotMatch(output, /fake-auth/);
    if (!code) assert.ok(output.includes(head), output);
    assert.equal(readFileSync(join(w.state, 'release-identity'), 'utf8'), IDENTITY);
  }
});

// Independent worlds run concurrently; start the longest package-analysis scenario first.
describe('deploy all', { concurrency: 4 }, () => {
test('the relay is planned only when its package would change: its bundle, its dependencies, what is copied in as is', async (t) => {
  const w = await world(t);
  let online = w.base;
  /** Commits a change and plans it with only the relay behind: the relay's plan line and the run. */
  const plan = async (message: string, change: () => void) => {
    change();
    const head = await w.commit(message);
    w.online({ relay: online, hosted: head, live: head });
    online = head;
    const r = await w.run(['--dry-run'], {});
    assert.equal(r.status, 0, `${message}\n${r.stderr}${r.stdout}`);
    return { line: r.stdout.split('\n').find((line) => line.trimStart().startsWith('中转')) ?? '', r };
  };
  const edit = (path: string, from: string, to: string) => {
    const text = readFileSync(join(w.repo, path), 'utf8');
    assert.ok(text.includes(from), `${path} has ${from}`);
    w.write(path, text.replaceAll(from, to));
  };

  // None of these is in the relay's package: API_VERSION (next to TUNNEL_VERSION, which the relay uses),
  // packages/http, another package's dependency, a peer's own dependency, a comment in the relay's source.
  const none = await plan('nothing for the relay', () => {
    edit('packages/connection/src/version.ts', 'API_VERSION = 47', 'API_VERSION = 48');
    edit('packages/http/src/index.ts', 'apiVersion: number', 'apiVersion: number; tunnelVersion: number');
    edit('pnpm-lock.yaml', '1.3.0', '1.4.0');
    edit('pnpm-lock.yaml', '26.6.3', '26.7.0');
    edit('apps/relay/src/main.ts', '// limits', '// the record limits');
  });
  assert.match(none.line, /中转 +\S+ （中转包没有变化，跳过）/);
  assert.match(none.r.stdout, /都是最新的，没有要发布的/);

  const cases: [string, () => void, string][] = [
    ['TUNNEL_VERSION', () => edit('packages/connection/src/version.ts', 'TUNNEL_VERSION = 1', 'TUNNEL_VERSION = 2'), '代码：packages/connection/src/version\\.ts'],
    ['a file of packages/connection', () => edit('packages/connection/src/relay.ts', '65536', '131072'), '代码：packages/connection/src/relay\\.ts'],
    ['a dependency', () => edit('pnpm-lock.yaml', '4.6.5', '4.7.0'), '依赖：zod@4\\.6\\.5 → zod@4\\.7\\.0'],
    ['the builder\'s esbuild', () => edit('pnpm-lock.yaml', '0.28.2', '0.29.0'), '依赖：esbuild@0\\.28\\.2 → esbuild@0\\.29\\.0'],
    ['a migration', () => w.write('apps/relay/drizzle/0002_more/migration.sql', 'ALTER TABLE hosts ADD a text;\n'), 'apps/relay/drizzle/0002_more/migration\\.sql'],
    ['the builder', () => edit('deploy/hosted/cli.ts', '24.18.0', '24.19.0'), 'deploy/hosted/cli\\.ts'],
  ];
  for (const [message, change, reason] of cases)
    assert.match((await plan(message, change)).line, new RegExp(`中转 +\\S+ → \\S+（.*${reason}`), message);

  // A commit the analysis cannot bundle is planned, the reason printed above the plan.
  const broken = await plan('broken', () => w.write('apps/relay/src/broken.ts', "import './missing.ts';\n"));
  assert.match(broken.line, /中转 +\S+ → \S+（判断失败，按要发/);
  assert.match(broken.r.stderr, /missing\.ts/);
});

test('--dry-run plans live from vibench status --json, without a live worktree, and runs nothing else', async (t) => {
  const w = await world(t);
  w.write('apps/server/src/main.ts', 'two\n');
  const head = await w.commit('server');
  w.online({ relay: head, hosted: head, live: w.base });

  const r = await w.run(['--dry-run']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`live +${w.short(w.base)} → ${w.short(head)}`));
  assert.match(r.stdout, /中转 +\S+ （无相关改动，跳过）/);
  assert.match(r.stdout, /托管 Web +\S+ （无相关改动，跳过）/);
  assert.match(r.stdout, /--dry-run，到此为止/);
  assert.doesNotMatch(r.stdout + r.stderr, /worktree/);
  // VIBENCH_CODESIGN_IDENTITY is used as given: neither codesign nor the keychain is asked.
  assert.ok(r.stdout.includes(`live 签名：${IDENTITY}（VIBENCH_CODESIGN_IDENTITY）`), r.stdout);
  assert.deepEqual(r.calls, QUERIES);
});

test('live is skipped when only kb/ and .md changed since its build', async (t) => {
  const w = await world(t);
  w.write('kb/notes/a.md', 'two\n');
  w.write('README.md', 'readme\n');
  const head = await w.commit('docs');
  w.online({ relay: head, hosted: head, live: w.base });

  const r = await w.run(['--dry-run']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`live +${w.short(w.base)} （无相关改动，跳过）`));
  assert.match(r.stdout, /都是最新的，没有要发布的/);
});

/** What deploy_all.sh asks to find the identity when VIBENCH_CODESIGN_IDENTITY is unset. */
const signingQueries = (w: Awaited<ReturnType<typeof world>>, keychain = true) => [
  `codesign -dv ${w.vibench}`,
  ...(keychain ? ['security find-identity -v -p codesigning'] : []),
];

test('without VIBENCH_CODESIGN_IDENTITY, live is signed with the one Developer ID of the installed team in the keychain', async (t) => {
  const w = await world(t);
  w.write('apps/server/src/main.ts', 'two\n');
  const head = await w.commit('server');
  w.online({ relay: head, hosted: head, live: w.base });
  // Another team's Developer ID and the same team's Apple Development certificate are not candidates.
  w.signing(TEAM, [KEYCHAIN.developmentOfTeam, KEYCHAIN.otherTeam, KEYCHAIN.one]);

  const dry = await w.run(['--dry-run'], {});
  assert.equal(dry.status, 0, dry.stderr + dry.stdout);
  assert.ok(dry.stdout.includes(`live 签名：${IDENTITY}（钥匙串里团队 ${TEAM} 唯一的 Developer ID`), dry.stdout);
  assert.deepEqual(dry.calls, [...QUERIES, ...signingQueries(w)]);

  // An empty value is not an identity: it is looked up the same way.
  const r = await w.run(['--yes'], { VIBENCH_CODESIGN_IDENTITY: '' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.calls.slice(0, QUERIES.length + 4), [
    ...QUERIES,
    ...signingQueries(w),
    `pnpm -s release build --ref ${head} --devices none`,
    `vibench upgrade --from ${w.repo}/tmp/releases/vibench/${ARCHIVE} --yes`,
  ]);
  // The SHA-1, not the name: a renewed certificate keeps the name, and codesign refuses an ambiguous one.
  assert.equal(readFileSync(join(w.state, 'release-identity'), 'utf8'), SHA_ONE);
});

test('without VIBENCH_CODESIGN_IDENTITY, publishing live is refused while planning when no single identity fits', async (t) => {
  const w = await world(t);
  w.write('apps/server/src/main.ts', 'two\n');
  w.write('apps/web/src/main.ts', 'two\n');
  const head = await w.commit('server and web');
  w.online({ relay: head, hosted: w.base, live: w.base });

  const cases: [string, () => void, RegExp, string[]][] = [
    ['installed ad-hoc', () => w.signing('adhoc', [KEYCHAIN.one]), /没有 Developer ID 签名/, signingQueries(w, false)],
    ['installed unsigned', () => w.signing(null, [KEYCHAIN.one]), /没有 Developer ID 签名/, signingQueries(w, false)],
    [
      'no identity of the team',
      () => w.signing(TEAM, [KEYCHAIN.developmentOfTeam, KEYCHAIN.otherTeam]),
      new RegExp(`钥匙串里没有团队 ${TEAM}（现在装的 live 的签名团队）的 Developer ID`),
      signingQueries(w),
    ],
    [
      'two identities of the team',
      () => w.signing(TEAM, [KEYCHAIN.one, KEYCHAIN.two]),
      new RegExp(`团队 ${TEAM} 的 Developer ID.*不止一个[\\s\\S]*${SHA_ONE}[\\s\\S]*${SHA_TWO}`),
      signingQueries(w),
    ],
  ];
  for (const [label, arrange, reason, asked] of cases) {
    arrange();
    const r = await w.run(['--dry-run'], {});
    assert.notEqual(r.status, 0, `${label} must fail`);
    assert.match(r.stderr, reason, label);
    assert.match(r.stderr, /VIBENCH_CODESIGN_IDENTITY/, label);
    // The plan is still printed, so the reason is visible next to it; nothing past the lookup ran.
    assert.match(r.stdout, new RegExp(`live +${w.short(w.base)} → ${w.short(head)}`), label);
    assert.deepEqual(r.calls, [...QUERIES, ...asked], label);
  }

  // Without --dry-run it stops at the same place: nothing is built.
  const r = await w.run(['--yes'], {});
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.calls, [...QUERIES, ...signingQueries(w)]);
});

test('without VIBENCH_CODESIGN_IDENTITY, a plan without live goes on', async (t) => {
  const w = await world(t);
  w.write('apps/web/src/main.ts', 'two\n');
  const head = await w.commit('web');
  w.online({ relay: head, hosted: w.base, live: head });

  const r = await w.run(['--dry-run'], {});
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`托管 Web +${w.short(w.base)} → ${w.short(head)}`));
  assert.match(r.stdout, /live +\S+ （无相关改动，跳过）/);
});

test('a release builds the package after the relay and the Web, then upgrades live between relay and hosted', async (t) => {
  const w = await world(t);
  w.write('apps/server/src/main.ts', 'two\n');
  w.write('apps/relay/src/main.ts', 'two\n');
  w.write('apps/web/src/main.ts', 'two\n');
  const head = await w.commit('everything');
  w.online({ relay: w.base, hosted: w.base, live: w.base });

  const r = await w.run(['--yes']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.calls, [
    ...QUERIES,
    'pnpm install --frozen-lockfile',
    'pnpm test:hosted',
    // Pinned to the planned commit: another agent committing in the checkout during the checks changes nothing.
    `pnpm relay:release build --ref ${head}`,
    `pnpm -s hosted build --profile nightly --ref ${head}`,
    `pnpm -s release build --ref ${head} --devices none`,
    hostedDeploy(w.repo, head, true),
    `pnpm relay:release deploy --host ${HOST} --yes`,
    // The archive the build printed, not the directory: tmp/releases/vibench keeps every earlier package too.
    `vibench upgrade --from ${w.repo}/tmp/releases/vibench/${ARCHIVE} --yes`,
    hostedDeploy(w.repo, head),
    `pnpm -s relay:release status --host ${HOST}`,
    'vibench status --json',
    `pnpm -s hosted status --profile nightly --host ${HOST}`,
  ]);
  assert.equal(readFileSync(join(w.state, 'release-identity'), 'utf8'), IDENTITY);
  // Another local build in the meantime removes older packages, but none that is open (deploy/release/tidy.ts).
  assert.notEqual(readFileSync(join(w.state, 'package-open'), 'utf8'), '', 'deploy_all.sh has the package open');
  assert.match(r.stdout, new RegExp(`中转 +${w.short(w.base)} → ${w.short(head)}（代码：apps/relay/src/main\\.ts；`));
  assert.match(r.stdout, new RegExp(`live +\\{"version":"0\\.19\\.0-local\\.202611140900","build":"${head}"\\}`));
});

test('--with-devices: the plan names the device programs of the commit, and live is upgraded only with all of them built', async (t) => {
  const w = await world(t);
  const platforms = ['darwin-x64', 'linux-arm64', 'linux-x64'];
  const scripts = Object.fromEntries(['', ...platforms, 'test-break'].map((name) => [`build:${name}`, 'bun']));
  w.write('apps/cli/package.json', JSON.stringify({ name: '@vibench/cli', scripts }));
  const head = await w.commit('device programs');
  w.online({ relay: head, hosted: head, live: w.base });
  const dry = await w.run(['--dry-run', '--with-devices']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /live 带上的设备程序：darwin-x64、linux-arm64、linux-x64（/);
  assert.match(dry.stdout, /darwin-x64 打包前先试运行，没通过就不带它/);
  assert.deepEqual(dry.calls, QUERIES);

  const files = ['dispatcher', 'cli'].flatMap((program) =>
    platforms.map((platform) => join(w.root, `vibench-${program}-0.19.0-${platform}`)),
  );
  const built = (listed: string[]) => writeFileSync(join(w.state, 'devices'), JSON.stringify(listed));
  const refused = async (reason: RegExp) => {
    const r = await w.run(['--yes', '--with-devices']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, reason);
    assert.ok(!r.calls.some((call) => call.startsWith('vibench upgrade')), r.calls.join('\n'));
  };
  for (const file of files) writeFileSync(file, 'program');
  built(files.slice(1));
  await refused(/设备程序.*5 个.*6 个/);
  built(files);
  rmSync(files[2]!);
  await refused(new RegExp(`设备程序.*${files[2]}`));
  writeFileSync(files[2]!, 'program');
  const r = await w.run(['--yes', '--with-devices']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(r.calls.includes(`pnpm -s release build --ref ${head} --devices local`), r.calls.join('\n'));
  for (const file of files) assert.ok(r.stdout.includes(`设备程序：${file}`));
  assert.ok(r.calls.includes(`vibench upgrade --from ${w.repo}/tmp/releases/vibench/${ARCHIVE} --yes`));

  // Those for an Intel Mac did not run: the build says so, and live goes up without them.
  w.online({ relay: head, hosted: head, live: w.base });
  writeFileSync(join(w.state, 'left-out'), '["darwin-x64"]');
  await refused(/设备程序.*6 个.*4 个/);
  built(files.filter((file) => !file.endsWith('darwin-x64')));
  const fewer = await w.run(['--yes', '--with-devices']);
  assert.equal(fewer.status, 0, fewer.stderr + fewer.stdout);
  assert.match(fewer.stdout, /没有带上的设备程序：darwin-x64，试运行没有通过/);
  assert.ok(fewer.calls.some((call) => call.startsWith('vibench upgrade --from ')));

  // A commit from before there were any.
  w.write('apps/cli/package.json', JSON.stringify({ name: '@vibench/cli', scripts: { build: 'bun' } }));
  await w.commit('none');
  w.online({ relay: head, hosted: head, live: head });
  const without = await w.run(['--dry-run', '--with-devices']);
  assert.match(without.stdout, /live +\S+ →/);
  assert.doesNotMatch(without.stdout, /带上的设备程序/);
  assert.match(without.stdout, /这个提交还没有设备程序，--with-devices 不起作用/);
});

test('a package for this Mac alone has no device programs, and the plan says how to get them', async (t) => {
  const w = await world(t);
  const scripts = { build: 'bun', 'build:linux-x64': 'bun' };
  w.write('apps/cli/package.json', JSON.stringify({ name: '@vibench/cli', scripts }));
  const head = await w.commit('device programs');
  w.online({ relay: head, hosted: head, live: w.base });
  const r = await w.run(['--yes']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /live 不带 Linux 和 Intel Mac 的设备程序.*就加 --with-devices/);
  assert.ok(r.calls.includes(`pnpm -s release build --ref ${head} --devices none`), r.calls.join('\n'));
  // Nothing for live: nothing to say about it.
  const skipped = await w.run(['--dry-run', '--skip-live']);
  assert.doesNotMatch(skipped.stdout, /设备程序/);
});

test('a hosted archive unreadable by other users stops the release before relay deploy and live upgrade', async (t) => {
  const w = await world(t);
  w.write('apps/web/src/main.ts', 'two\n');
  const head = await w.commit('web');
  w.online({ relay: 'a'.repeat(40), hosted: w.base, live: w.base });
  writeFileSync(join(w.state, 'private-hosted-archive'), '');

  const r = await w.run(['--yes']);
  assert.notEqual(r.status, 0, r.calls.join('\n'));
  assert.match(r.stderr, /not readable by other users/);
  assert.deepEqual(r.calls.slice(-2), [
    `pnpm -s release build --ref ${head} --devices none`,
    hostedDeploy(w.repo, head, true),
  ]);
  assert.doesNotMatch(r.calls.join('\n'), /relay:release deploy|vibench upgrade|^(?:scp|ssh) /m);
  assert.equal(JSON.parse(readFileSync(join(w.state, 'live.json'), 'utf8')).build, w.base);
});

test('only live: no hosted checks, the package is built and live upgraded', async (t) => {
  const w = await world(t);
  w.write('apps/server/src/main.ts', 'two\n');
  const head = await w.commit('server');
  w.online({ relay: head, hosted: head, live: w.base });

  // -y is short for --yes.
  const r = await w.run(['-y']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.calls.slice(QUERIES.length, -3), [
    `pnpm -s release build --ref ${head} --devices none`,
    `vibench upgrade --from ${w.repo}/tmp/releases/vibench/${ARCHIVE} --yes`,
  ]);
});

test('without an installed live it stops with what to do, and --skip-live publishes the rest', async (t) => {
  const w = await world(t);
  w.write('apps/server/src/main.ts', 'two\n');
  w.write('apps/web/src/main.ts', 'two\n');
  const head = await w.commit('server and web');

  // The old form's ~/.vibench/bin/vibench is the session command line of a home without `current`: status fails.
  // An installed version whose build cannot be read is refused the same way.
  w.online({ relay: head, hosted: w.base, live: null });
  for (const broken of ['status fails', 'no build']) {
    if (broken === 'status fails') rmSync(join(w.state, 'live.json'));
    else w.online({ relay: head, hosted: w.base, live: null });
    const r = await w.run(['--dry-run']);
    assert.notEqual(r.status, 0, broken);
    assert.match(r.stderr, /读不出 live 的构建号/, broken);
    assert.match(r.stderr, /--local-only --skip-live/, broken);
    assert.deepEqual(r.calls, ['vibench status --json'], broken);
  }

  rmSync(w.vibench);
  let r = await w.run(['--dry-run']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`${w.vibench.replaceAll('.', '\\.')}`));
  assert.match(r.stderr, /--local-only --skip-live/);
  assert.deepEqual(r.calls, []);

  // --skip-live neither asks vibench nor needs a signing identity.
  r = await w.run(['--skip-live', '--yes'], {});
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /live +（--skip-live，跳过）/);
  assert.deepEqual(r.calls, [
    `pnpm -s relay:release status --host ${HOST}`,
    `pnpm -s hosted status --profile nightly --host ${HOST}`,
    'pnpm install --frozen-lockfile',
    'pnpm test:hosted',
    `pnpm -s hosted build --profile nightly --ref ${head}`,
    hostedDeploy(w.repo, head, true),
    hostedDeploy(w.repo, head),
    `pnpm -s relay:release status --host ${HOST}`,
    `pnpm -s hosted status --profile nightly --host ${HOST}`,
  ]);
});

/** `ref` changes the server and the Web; HEAD, one commit later, changes the relay and the server again. */
async function behind(w: Awaited<ReturnType<typeof world>>) {
  w.write('apps/server/src/main.ts', 'two\n');
  w.write('apps/web/src/main.ts', 'two\n');
  const ref = await w.commit('server and web');
  w.write('apps/relay/src/main.ts', 'two\n');
  w.write('apps/server/src/main.ts', 'three\n');
  const head = await w.commit('relay, not ready to ship');
  return { ref, head };
}

const worktrees = async (w: Awaited<ReturnType<typeof world>>) =>
  (await w.git('worktree', 'list', '--porcelain')).split('\n').filter((line) => line.startsWith('worktree '));

test('skip individual hosted checks, including when the release commit predates the options', async (t) => {
  const w = await world(t);
  const { ref, head } = await behind(w);
  w.online({ relay: head, hosted: w.base, live: head });
  const suites = ['hosted-e2e', 'web-build', 'relay-slow'];
  for (const [index, suite] of suites.entries()) {
    const target = index === 0 ? ref : head;
    const r = await w.run(['--yes', '--ref', target, '--skip-' + suite]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const selected = suites.filter((s) => s !== suite).join(' ');
    assert.ok(r.stdout.includes('运行 ' + selected), r.stdout);
    assert.ok(r.stdout.includes('跳过 ' + suite), r.stdout);
    assert.ok(
      r.calls.some((call) => call.endsWith('checks.ts ' + selected)),
      r.calls.join('\n'),
    );
    assert.ok(r.calls.includes('pnpm install --frozen-lockfile'));
    assert.ok(r.calls.includes('pnpm -s hosted build --profile nightly --ref ' + target));
    assert.equal(hostedCheck(w).commit, target);
  }
  const pair = ['--skip-web-build', '--skip-relay-slow'];
  const preview = await w.run(['--dry-run', ...pair]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /运行 hosted-e2e，跳过 web-build relay-slow/);
  assert.deepEqual(preview.calls, QUERIES);
  writeFileSync(join(w.state, 'hosted-fail'), '');
  const failed = await w.run(['--yes', ...pair]);
  assert.notEqual(failed.status, 0);
  assert.doesNotMatch(failed.calls.join('\n'), /build --ref|deploy --host|vibench upgrade/);
  const all = await w.run(['--yes', '--ref', ref, ...suites.map((s) => '--skip-' + s)]);
  assert.equal(all.status, 0, all.stderr + all.stdout);
  assert.ok(all.stdout.includes('跳过 ' + suites.join(' ')), all.stdout);
  assert.doesNotMatch(all.calls.join('\n'), /test:hosted|checks\.ts|pnpm install/);
  assert.ok(all.calls.includes('pnpm -s hosted build --profile nightly --ref ' + ref));
});

test('live is never released without the test of its compiled command line, when the commit has it as a check', async (t) => {
  const w = await world(t);
  w.write('scripts/deploy-checks.ts', '');
  w.write('scripts/test-run.ts', "'cli-binary'\n");
  w.write('apps/server/src/main.ts', 'two\n');
  const head = await w.commit('server');
  const check = 'pnpm exec node scripts/deploy-checks.ts cli-binary';

  w.online({ relay: head, hosted: head, live: w.base });
  const alone = await w.run(['--dry-run']);
  assert.equal(alone.status, 0, alone.stderr);
  assert.match(alone.stdout, /构建前检查：运行 cli-binary，在 .* 的临时 worktree 里跑/);
  const released = await w.run(['--yes']);
  assert.equal(released.status, 0, released.stderr + released.stdout);
  const build = released.calls.findIndex((call) => call.startsWith('pnpm -s release build'));
  assert.ok(released.calls.indexOf(check) >= 0 && released.calls.indexOf(check) < build, released.calls.join('\n'));

  // The options that skip hosted checks leave it; without them it is one of the whole.
  w.write('apps/relay/src/main.ts', 'two\n');
  await w.commit('relay');
  w.online({ relay: w.base, hosted: w.base, live: w.base });
  const skipping = await w.run(['--dry-run', '--skip-hosted-e2e', '--skip-web-build', '--skip-relay-slow']);
  assert.match(skipping.stdout, /运行 cli-binary，跳过 hosted-e2e web-build relay-slow/);
  const whole = await w.run(['--dry-run']);
  assert.match(whole.stdout, /构建前检查：pnpm test:hosted（hosted-e2e、web-build、relay-slow、cli-binary 全部/);
});

/** What the fake `pnpm test:hosted` saw: its directory, the commit checked out there and the environment files. */
const hostedCheck = (w: Awaited<ReturnType<typeof world>>) => {
  const [dir, commit, ...envFiles] = readFileSync(join(w.state, 'hosted-check'), 'utf8').trim().split('\n');
  return { dir, commit, envFiles };
};

test('--ref plans against the given commit, says it is not HEAD, and --dry-run makes no worktree', async (t) => {
  const w = await world(t);
  const { ref, head } = await behind(w);
  w.online({ relay: w.base, hosted: w.base, live: w.base });

  const r = await w.run(['--dry-run', '--ref', w.short(ref)]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`发布 ${w.short(ref)}（--ref，不是 master HEAD ${w.short(head)}`));
  assert.match(r.stdout, new RegExp(`live +${w.short(w.base)} → ${w.short(ref)}`));
  assert.match(r.stdout, new RegExp(`托管 Web +${w.short(w.base)} → ${w.short(ref)}`));
  // Only HEAD changed the relay: compared with HEAD it would be in the plan.
  assert.match(r.stdout, /中转 +\S+ （中转包没有变化，跳过）/);
  assert.match(r.stdout, new RegExp(`构建前检查：pnpm test:hosted.*${w.short(ref)} 的临时 worktree`));
  assert.match(r.stdout, /--dry-run，到此为止/);
  assert.deepEqual(r.calls, QUERIES);
  assert.equal((await worktrees(w)).length, 1);
  assert.ok(!existsSync(join(w.repo, 'tmp/deploy-all')));

  // A part whose online commit already contains the commit is not taken back to it (that is a rollback).
  w.online({ relay: w.base, hosted: ref, live: head });
  const back = await w.run(['--dry-run', '--ref', ref], {});
  assert.equal(back.status, 0, back.stderr + back.stdout);
  assert.match(back.stdout, new RegExp(`live +${w.short(head)} （线上已包含 ${w.short(ref)}，跳过`));
  assert.match(back.stdout, /都是最新的，没有要发布的/);
});

test('--ref runs the hosted checks in a throwaway worktree of that commit and removes it, failed or not, then builds that commit', async (t) => {
  const w = await world(t);
  const { ref } = await behind(w);
  w.online({ relay: w.base, hosted: w.base, live: w.base });
  // Not committed, as in the real checkout: the worktree gets copies.
  w.write('.pc_env', 'PC_PORT_NUM=4629\n');
  w.write('apps/web/.env', 'VITE_X=1\n');

  // A failed check stops before any build, and the worktree is still removed, its log kept.
  writeFileSync(join(w.state, 'hosted-fail'), '');
  const failed = await w.run(['--yes', '--ref', ref]);
  assert.notEqual(failed.status, 0, failed.stdout);
  assert.deepEqual(failed.calls, [...QUERIES, 'pnpm install --frozen-lockfile', 'pnpm test:hosted']);
  const first = hostedCheck(w);
  assert.equal(first.commit, ref);
  // Without it the check would go to the test machine that this repository names, also for its worktrees.
  assert.equal(readFileSync(join(w.state, 'hosted-check-env'), 'utf8'), 'local=1 fresh=1');
  assert.ok(!existsSync(first.dir), 'the failed check\'s worktree is removed');
  assert.equal((await worktrees(w)).length, 1);
  assert.ok(existsSync(join(w.repo, 'tmp/test-runs/hosted-fake.log')));
  rmSync(join(w.repo, 'tmp/test-runs'), { recursive: true });

  // Fixed, the next run is not in the way of the last one's leftovers.
  rmSync(join(w.state, 'hosted-fail'));
  const r = await w.run(['--yes', '--ref', ref]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.calls, [
    ...QUERIES,
    'pnpm install --frozen-lockfile',
    'pnpm test:hosted',
    `pnpm -s hosted build --profile nightly --ref ${ref}`,
    `pnpm -s release build --ref ${ref} --devices none`,
    hostedDeploy(w.repo, ref, true),
    `vibench upgrade --from ${w.repo}/tmp/releases/vibench/${ARCHIVE} --yes`,
    hostedDeploy(w.repo, ref),
    `pnpm -s relay:release status --host ${HOST}`,
    'vibench status --json',
    `pnpm -s hosted status --profile nightly --host ${HOST}`,
  ]);
  const check = hostedCheck(w);
  assert.ok(check.dir.startsWith(join(w.repo, 'tmp/deploy-all') + '/'), check.dir);
  assert.equal(check.commit, ref);
  assert.deepEqual(check.envFiles, ['.pc_env=PC_PORT_NUM=4629', 'apps/web/.env=VITE_X=1']);
  assert.ok(!existsSync(check.dir), 'the worktree is removed');
  assert.equal((await worktrees(w)).length, 1);
  // The check's log outlives the worktree.
  assert.equal(readFileSync(join(w.repo, 'tmp/test-runs/hosted-fake.log'), 'utf8'), 'fake hosted run\n');
  assert.match(r.stdout, new RegExp(`live +\\{"version":"[^"]+","build":"${ref}"\\}`));
});

test('--ref refuses what is not a commit on master, before querying anything', async (t) => {
  const w = await world(t);
  const { ref } = await behind(w);
  w.online({ relay: w.base, hosted: w.base, live: w.base });
  await w.git('checkout', '-q', '-b', 'side', ref);
  w.write('apps/web/src/main.ts', 'side\n');
  const side = await w.commit('side');
  await w.git('checkout', '-q', 'master');

  const cases: [string[], RegExp][] = [
    [['--ref', 'no-such-commit'], /no-such-commit.*解析不出/],
    [['--ref', side], /不在 master 上/],
    [['--ref'], /--ref 后面要跟一个提交/],
  ];
  for (const [args, reason] of cases) {
    const r = await w.run(['--dry-run', ...args]);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, reason, args.join(' '));
    assert.deepEqual(r.calls, [], args.join(' '));
  }
});

test('the hosted checks run on the planned commit when the checkout moves on before or during them', async (t) => {
  const w = await world(t);
  w.write('apps/web/src/main.ts', 'two\n');
  // The release commit has its own runner: the checkout's may already be a newer one.
  w.write('scripts/deploy-checks.ts', '');
  const head = await w.commit('web');
  w.online({ relay: head, hosted: w.base, live: head });

  const cases: [string, string[], string][] = [
    ['before', [], 'pnpm test:hosted'],
    ['during', [], 'pnpm test:hosted'],
    ['before', ['--skip-hosted-e2e'], `pnpm exec node scripts/deploy-checks.ts web-build relay-slow`],
  ];
  for (const [when, options, command] of cases) {
    const label = [when, ...options].join(' ');
    await w.git('reset', '-q', '--hard', head);
    writeFileSync(join(w.state, `move-head-${when}`), w.repo);
    const r = await w.run(['--yes', ...options], {});
    assert.equal(r.status, 0, label + r.stderr + r.stdout);
    assert.notEqual(await w.git('rev-parse', 'HEAD'), head, `${label}: the checkout moved`);
    assert.match(r.stdout, new RegExp(`^master ${w.short(head)}$`, 'm'), label);
    const check = hostedCheck(w);
    assert.equal(check.commit, head, label);
    assert.ok(check.dir.startsWith(join(w.repo, 'tmp/deploy-all') + '/'), `${label}: ${check.dir}`);
    assert.ok(!existsSync(check.dir), `${label}: the worktree is removed`);
    assert.equal((await worktrees(w)).length, 1, label);
    assert.deepEqual(r.calls.slice(QUERIES.length, -3), [
      'pnpm install --frozen-lockfile',
      command,
      `pnpm -s hosted build --profile nightly --ref ${head}`,
      hostedDeploy(w.repo, head, true),
      hostedDeploy(w.repo, head),
    ], label);
  }
});

test('without --ref, or with --ref naming HEAD, the plan says the hosted checks run in a worktree of it, and a failed check removes that worktree', async (t) => {
  const w = await world(t);
  w.write('apps/web/src/main.ts', 'two\n');
  const head = await w.commit('web');
  w.online({ relay: head, hosted: w.base, live: head });

  for (const args of [[], ['--ref', w.short(head)]]) {
    const dry = await w.run(['--dry-run', ...args], {});
    assert.equal(dry.status, 0, dry.stderr + dry.stdout);
    assert.match(dry.stdout, new RegExp(`^master ${w.short(head)}$`, 'm'));
    assert.doesNotMatch(dry.stdout, /不是 master HEAD/);
    assert.match(dry.stdout, new RegExp(`构建前检查：pnpm test:hosted.*${w.short(head)} 的临时 worktree`));
    assert.ok(!existsSync(join(w.repo, 'tmp/deploy-all')));
  }

  writeFileSync(join(w.state, 'hosted-fail'), '');
  const failed = await w.run(['--yes'], {});
  assert.notEqual(failed.status, 0, failed.stdout);
  assert.deepEqual(failed.calls, [...QUERIES, 'pnpm install --frozen-lockfile', 'pnpm test:hosted']);
  assert.ok(!existsSync(hostedCheck(w).dir));
  assert.equal((await worktrees(w)).length, 1);
  assert.ok(existsSync(join(w.repo, 'tmp/test-runs/hosted-fake.log')));
});

test('a hosted Web build under umask 077 produces a public tar and output directories', (t) => {
  const { repo, sha } = fixtureRepo(t);
  const cli = 'deploy/hosted/cli.ts';
  const remote = 'deploy/hosted/remote.py';
  const project = join(import.meta.dirname, '../..');
  mkdirSync(join(repo, 'deploy/hosted'), { recursive: true });
  for (const path of [cli, remote, 'deploy/public-artifacts.ts']) cpSync(join(project, path), join(repo, path));
  write(repo, 'package.json', '{"type":"module"}');
  symlinkSync(join(project, 'node_modules'), join(repo, 'node_modules'));

  const fixture = 'fixture';
  const files = Object.fromEntries(['index.html', 'sw.js', 'manifest.webmanifest'].map((file) => {
    const content = 'fixture ' + file;
    write(repo, join(fixture, file), content);
    return [file, createHash('sha256').update(content).digest('hex')];
  }));
  write(repo, join(fixture, 'build.json'), JSON.stringify({
    build: sha, mode: 'hosted', origin: 'https://nightly.vibench.dev', relayUrl: 'wss://relay.vibench.dev/ws',
    apiVersion: 1, tunnelVersion: 1, csp: "default-src 'self'", files,
  }));
  const run = spawnSync('/bin/bash', ['-c', 'umask 077; exec "$@"', 'hosted', process.execPath, cli, 'hosted', 'build', '--profile', 'nightly', '--fixture', fixture], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, ...UTF8, UV_OFFLINE: '1' },
  });
  assert.equal(run.status, 0, run.stderr);
  const { archive } = JSON.parse(run.stdout);
  const directories = ['tmp', 'tmp/releases', 'tmp/releases/hosted-nightly'].map((path) => join(repo, path));
  assert.deepEqual(
    [archive, ...directories].map((path) => (statSync(path).mode & 0o777).toString(8)),
    ['644', '755', '755', '755'],
  );
});

test('hosted deploy checks permissions and integrity before invoking scp or ssh', (t) => {
  const base = scratch(t);
  write(base, 'build.json', JSON.stringify({
    mode: 'hosted', origin: 'https://app.vibench.dev', sandboxOrigin: 'https://artifact.vibench.dev',
  }));
  const archive = join(base, 'hosted.tar');
  const tar = spawnSync('tar', ['-cf', archive, '-C', base, './build.json'], { encoding: 'utf8' });
  assert.equal(tar.status, 0, tar.stderr);
  chmodSync(archive, 0o640); // Group readability does not help the VPS service account.
  for (const tool of ['scp', 'ssh']) write(base, 'bin/' + tool, '#!/bin/sh\necho unexpected-network >&2\nexit 90\n', 0o755);
  const run = (...args: string[]) => spawnSync(process.execPath, [
    join(import.meta.dirname, '../hosted/cli.ts'), 'hosted', 'deploy', '--profile', 'app', '--host', HOST, '--yes', '--archive', archive, ...args,
  ], { encoding: 'utf8', env: { ...process.env, PATH: join(base, 'bin') + ':/usr/bin:/bin' } });

  const denied = run();
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /not readable by other users/);
  assert.doesNotMatch(denied.stderr, /unexpected-network/);

  chmodSync(archive, 0o644);
  const wrongDigest = run('--sha256', '0'.repeat(64), '--check-only');
  assert.equal(wrongDigest.status, 1);
  assert.match(wrongDigest.stderr, /local archive changed since build/);
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  const ready = run('--sha256', digest, '--check-only');
  assert.equal(ready.status, 0, ready.stderr);
});

test('relay-changes.ts knows everything relayBuild puts into the package', () => {
  const builder = readFileSync(join(import.meta.dirname, '../hosted/cli.ts'), 'utf8');
  const body = builder.slice(builder.indexOf('async function relayBuild('), builder.indexOf('\nfunction commit('));
  const read = new Set([...body.matchAll(/join\(source, '([^']+)'\)/g)].map((m) => m[1]));
  // The bundled directory, what is copied in as is, the lockfile (judged by the relay's dependencies) and Node's
  // download (its version is in the builder, which counts as copied in). A new one: teach relay-changes.ts about it.
  assert.deepEqual(
    [...read].sort(),
    [RELAY_SOURCE, ...RELAY_COPIED.filter((path) => path !== 'deploy/hosted/cli.ts'), 'node.tar.xz', 'pnpm-lock.yaml'].sort(),
  );
  assert.ok(RELAY_COPIED.includes('deploy/hosted/cli.ts'));
  // The builder's own third-party imports decide the bundle as well.
  const imported = [...builder.matchAll(/^import .* from '([^.][^']*)';$/gm)].map((m) => m[1]).filter((name) => !name.startsWith('node:'));
  assert.deepEqual(imported, BUILDER_IMPORTS.map((i) => i.name));
});

});
