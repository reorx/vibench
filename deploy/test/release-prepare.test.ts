// `pnpm release prepare` (deploy/release/prepare.ts): 1.0.0 is what everybody has, master is on 1.1.0 since and has a new
// program. Everything it asks is answered by the stand-ins; the relay's package is compared for real.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { HOSTED_ORIGIN, sandboxCsp } from '../../apps/web/build/web-build.ts';
import { notesFor } from '../release/candidate.ts';
import { attachedFiles, type DevicePlatform } from '../release/devices.ts';
import { compareSemver } from '../release/manifest.ts';
import { nextVersion, noteProblems, policyAt, registeredStable, withNotes } from '../release/prepare.ts';
import { publicBefore, lists, type T } from './private-release-fixture.ts';
import { releaseCli } from './public-release-fixture.ts';
import { cliPackage, write } from './release-fixture.ts';
import { browsers, WORKSPACE } from './relay-workspace.ts';

const repo = resolve(import.meta.dirname, '../..');
const SAMPLE = 'packages/connection/fixtures/stable-relay.ts';
const RELAY = 'packages/connection/src/relay.ts';
const POLICY = "default-src 'none'; script-src 'self' 'unsafe-inline' https://cdn.example; frame-ancestors 'self' https://app.vibench.dev";
const files = {
  ...WORKSPACE,
  '.gitignore': 'tmp/\nworld/\npackage/\n*.git/\n.vibench/\nnotes.txt\n',
  'README.md': '[更新记录](CHANGELOG.md)\n',
  'apps/cli/package.json': cliPackage('1.0.0'),
  'apps/server/src/main.ts': 'one\n',
  'apps/server/drizzle/20261224000000_init/migration.sql': '',
  'packages/sessions/drizzle/20261224000000_init/migration.sql': '',
  'packages/protocol/src/common.ts': 'export const PROTOCOL_VERSION = 10;\n',
  'packages/connection/src/version.ts': WORKSPACE['packages/connection/src/version.ts'].replace('API_VERSION = 47', 'API_VERSION = 2'),
  'packages/connection/src/artifact-page.ts':
    "export const PAGE_SCRIPT_SOURCES = ['https://cdn.example'];\nexport const PAGE_STYLE_SOURCES = [];\nexport const PAGE_FONT_SOURCES = [];\n",
  'apps/web/build/web-build.ts': [
    "import { PAGE_SCRIPT_SOURCES } from '@vibench/connection/artifact-page';",
    "export const HOSTED_ORIGIN = 'https://app.vibench.dev';",
    `const PAGE_SCRIPT_KEYWORDS = ["'unsafe-inline'"];`,
    'export function sandboxCsp(appOrigin: string): string {',
    '  return [',
    `    "default-src 'none'",`,
    "    `script-src 'self' ${[...PAGE_SCRIPT_KEYWORDS, ...PAGE_SCRIPT_SOURCES].join(' ')}`,",
    "    `frame-ancestors 'self' ${appOrigin}`,",
    "  ].join('; ');",
    '}',
    '',
  ].join('\n'),
  [SAMPLE]: "export const stableVersion = '1.0.0';\n",
};
const places = ['apps/', 'packages/', 'README.md', '.gitignore', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];

function world(t: T) {
  const f = publicBefore(t, files, places);
  const cache = browsers(f.at('world/browsers'));
  const { git, commit, at } = f;
  f.set('policy', POLICY);
  f.set('may-push', 'true\n');
  f.set('relay', f.before);
  f.set('identities', `  1) ${'A'.repeat(40)} "Developer ID Application: Test (TESTTEAM01)"\n     1 valid identities found\n`);
  f.set('live.json', JSON.stringify({ home: at('.vibench'), version: '1.1.0-local.1', server: { sessions: { working: 3, waiting: 1 } } }));
  f.set('daily', JSON.stringify([{ databaseId: 55, status: 'completed', conclusion: 'success', createdAt: new Date().toISOString(), url: 'https://run/55' }]));
  f.set('devices-runs', '[]');
  const program = commit('feat: 新的程序', { 'apps/cli/package.json': cliPackage('1.1.0'), 'apps/server/src/main.ts': 'two\n' });
  const head = commit('docs: 只改文档', { 'kb/docs/a.md': '改了\n', [lists + 'include.txt']: readFileSync(at(lists, 'include.txt'), 'utf8') + 'kb/docs/ x\n' });
  f.set('calls', '');
  const run = (args: string[], extra: Record<string, string> = {}) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(
        process.execPath,
        [releaseCli, 'prepare', ...args],
        { cwd: f.cwd, env: { ...f.env, PLAYWRIGHT_BROWSERS_PATH: cache, ...extra } },
        (error, stdout, stderr) => done({ status: error ? Number(error.code) : 0, stdout, stderr }),
      ),
    );
  const notes = (text: string) => {
    writeFileSync(at('notes.txt'), text);
    return ['--notes', at('notes.txt')];
  };
  /** What a prepare that refuses leaves as it was. */
  const state = () => ({ refs: git('for-each-ref'), status: git('status', '--porcelain', '--branch', '-uall') });
  const prepared = (version: string) => JSON.parse(readFileSync(at('tmp/release', version, 'snapshot/prepared.json'), 'utf8'));
  return { ...f, program, head, run, notes, state, prepared };
}

describe('pnpm release prepare', { concurrency: 4 }, () => {
  test('missing Playwright browsers stop preparation before any online check or version commit', async (t) => {
    const w = world(t);
    const before = w.state();
    const result = await w.run(w.notes('- 新功能。'), { PLAYWRIGHT_BROWSERS_PATH: w.at('world/empty') });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /chromium-\d+[^]*chromium_headless_shell-\d+[^]*webkit-\d+/);
    assert.match(
      result.stderr,
      /PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm --dir apps\/e2e exec playwright install chromium webkit/,
    );
    assert.deepEqual(w.calls(), []);
    assert.deepEqual(w.state(), before);
  });
  test('没有 live 或量到一半失败也能准备发布，失败不留下基准', async (t) => {
    const w = world(t);
    const args = w.notes('- 新功能。');
    const first = await w.run(args, { CI: '' });
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /性能对比：跳过，没有 live/);
    write(w.cwd, '.vibench/data/vibench.sqlite', 'fixture');
    w.commit('bench', {
      'apps/server/src/cli/perf-bench.ts': `import { writeFileSync } from 'node:fs';
      writeFileSync(process.argv[process.argv.indexOf('--save') + 1], 'partial');
      process.exit(1);`,
    });
    const second = await w.run(args, { CI: '' });
    assert.equal(second.status, 0, second.stderr + second.stdout);
    assert.match(second.stdout, /性能对比：没有读到。量测失败/);
    assert.deepEqual(
      readdirSync(w.at('tmp/release/1.1.0')).filter((name) => name.startsWith('perf-')),
      [],
    );
  });
  test('只用正式公开的提交作基准，准备过的同号版本不算', async (t) => {
    const w = world(t);
    write(w.cwd, '.vibench/data/vibench.sqlite', 'fixture');
    w.commit('bench', {
      'apps/server/src/cli/perf-bench.ts': `import { writeFileSync, readFileSync } from 'node:fs';
      const arg = key => process.argv[process.argv.indexOf(key) + 1];
      if(arg('--grow') !== '3') process.exit(1);
      writeFileSync(arg('--save'), 'current');
      const summary = process.argv.includes('--compare') ? readFileSync(arg('--compare'), 'utf8') : '';
      console.log(JSON.stringify({ summary, growth: '三倍数据：首页 查询 2→4' }));`,
    });
    const args = w.notes('- 新功能。');
    const first = await w.run(args, { CI: '' });
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /性能对比：没有基准，只保存了 1.1.0 的结果/);
    assert.match(first.stdout, /三倍数据：首页 查询 2→4/);
    const source = w.git('rev-parse', 'HEAD');
    assert.equal(readFileSync(w.at('tmp/release/1.1.0/perf-' + source + '.json'), 'utf8'), 'current');
    write(w.cwd, 'tmp/release/1.0.0/perf-' + w.before + '.json', 'deck 查询 10→13');
    const second = await w.run(args, { CI: '' });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /性能对比：与 1.0.0 比，deck 查询 10→13/);
  });
  test('the version commit, its tag and its snapshot; what is online is only read', async (t) => {
    const w = world(t);
    write(w.cwd, 'apps/server/src/main.ts', 'somebody is at work here\n');
    write(w.cwd, '.vibench/data/vibench.sqlite', 'fixture');
    const done = await w.run(w.notes('- 新功能。\n'), { CI: '' });
    assert.equal(done.status, 0, done.stderr + done.stdout);
    const source = w.git('rev-parse', 'HEAD');
    assert.equal(w.git('rev-parse', 'source/v1.1.0'), source);
    assert.equal(w.git('rev-parse', source + '^'), w.head);
    assert.equal(w.git('diff', '--name-only', w.head, source), 'CHANGELOG.md');
    assert.match(readFileSync(w.at('CHANGELOG.md'), 'utf8'), /^## 1\.1\.0\n\n- 新功能。\n\n## 1\.0\.0\n/);
    assert.equal(readFileSync(w.at('apps/server/src/main.ts'), 'utf8'), 'somebody is at work here\n');
    const { tree, source: of } = w.prepared('1.1.0');
    assert.equal(of, source);
    assert.ok(done.stdout.trimEnd().endsWith(`./deploy_all.sh --detach --yes --ref ${source} --confirm ${tree.slice(0, 12)}`), done.stdout);
    for (const line of [
      '更新说明\n- 新功能。',
      '会被打断的会话：3 条',
      '性能对比：跳过，工作区',
      '和 1.0.0 比：apiVersion 2 → 2',
      '退回 1.0.0 要恢复升级前的数据：主服务的数据库迁移 9 → 1，会话数据的迁移 4 → 1',
      '线上中转：不用发，它的包没有变化',
      '钥匙串里团队 TESTTEAM01 唯一的 Developer ID',
      'tmp/release/1.1.0/snapshot/prose.diff',
      ' 通过',
      '上次公开一批是 ',
    ])
      assert.ok(done.stdout.includes(line), line + '\n' + done.stdout);
    assert.deepEqual(w.calls().filter((call) => /^git .*push|^gh (release|workflow)|(hosted|release) (deploy|rollback)/.test(call)), []);
    assert.equal(w.git('--git-dir=public.git', 'rev-parse', 'master'), w.oldPublic);
    assert.ok(!existsSync(w.at('tmp/deploy-all/lock')));
  });

  test('without notes it lists what changed the program; everything in the way is said at once, and nothing stays', async (t) => {
    const w = world(t);
    w.commit('chore: 新文件夹', { 'secret-plans/a.txt': 'x', 'README.md': '[没有](kb/nowhere.md)\n', 'apps/server/src/host.ts': 'secret-host\n' });
    w.commit('fix: 中转的消息', { [SAMPLE]: "export const stableVersion = '0.9.0';\n" });
    w.set('may-push', 'false\n');
    w.set('policy', 'old');
    w.set('relay', 'null');
    w.set('identities', '     0 valid identities found\n');
    const before = w.state();
    const { status, stdout, stderr } = await w.run([]);
    assert.equal(status, 1);
    assert.match(stdout, /以来改到程序的提交：\n/);
    assert.match(stdout, /feat: 新的程序/);
    assert.doesNotMatch(stdout, /docs: 只改文档/);
    for (const problem of [
      /^- 更新说明：还没有写/m,
      /^- 中转兼容样例：.*登记的是 0\.9\.0/m,
      /^- GitHub 登录：.*不能写/m,
      /^- 签名身份：.*有 0 个/m,
      /^- 线上中转：读不出/m,
      /^- 沙箱站的响应头：.*CSP 不匹配/m,
      /secret-plans/,
      /^- README\.md 的链接在公开仓库里打不开：kb\/nowhere\.md/m,
      /^- 私有内容：.*host\.ts/m,
    ])
      assert.match(stderr, problem);
    assert.doesNotMatch(stderr, /secret-host/);
    assert.deepEqual(w.state(), before);
  });

  // The scripts for the Discord server are not in the public repository.
  const discord = join(repo, 'scripts/discord');
  test('the announcement goes out as it is, so it is shown, and refused when it cannot be', { skip: !existsSync(discord) }, async (t) => {
    const w = world(t);
    assert.match((await w.run(w.notes('- 新功能。'))).stdout, /^Discord 公告：跳过，这里没有 scripts\/discord\/cli\.ts$/m);
    symlinkSync(discord, w.at('scripts/discord'));
    const upgrade = '在网页首页点「下载更新」，或者在 Mac 上运行 `~/.vibench/bin/vibench upgrade`。';
    const shown = await w.run(w.notes(`- **新功能**：能用了。\n- ${upgrade}`));
    assert.equal(shown.status, 0, shown.stderr);
    const text = [
      '## Vibench 1.1.0 已发布',
      'https://github.com/reorx/vibench/releases/tag/v1.1.0',
      '',
      '- **新功能**：能用了。',
      '',
      '**升级**：' + upgrade,
    ].join('\n');
    assert.ok(shown.stdout.includes(`\n---\n${text}\n---\n`), shown.stdout);
    assert.match(shown.stdout, /把版本号、更新说明、Discord 公告和会打断几条会话告诉用户/);

    const before = w.state();
    const alone = /^- Discord 公告：.*`~\/\.vibench\/bin\/vibench upgrade`.*单独写成一条.*开头不加粗/m;
    for (const [notes, reason] of [
      ['- 新功能。', /^- Discord 公告：.*没写怎么升级/m],
      ['- 新功能，Router 更快。\n- ' + upgrade, /^- Discord 公告：.*Router/m],
      // It is moved to the end as a whole, behind a label of its own.
      ['- **在网页上更新**：点一下就行，旧版先运行 `vibench upgrade`。\n- 新功能。', alone],
      [`- 新功能。\n- 先运行 \`vibench upgrade\`。\n- ${upgrade}`, alone],
    ] as const) {
      const { status, stderr } = await w.run(w.notes(notes));
      assert.equal(status, 1, notes);
      assert.match(stderr, reason);
      assert.deepEqual(w.state(), before);
    }
  });

  test('a number nobody had is used again, one that a package was made of is not', async (t) => {
    const w = world(t);
    assert.equal((await w.run(w.notes('- 新功能。'))).status, 0);
    const first = w.git('rev-parse', 'HEAD');
    // Nothing new: the same commit.
    assert.equal((await w.run([])).status, 0);
    assert.equal(w.git('rev-parse', 'HEAD'), first);
    w.commit('fix: 又改了', { 'apps/server/src/main.ts': 'three\n' });
    const again = await w.run(w.notes('- 新功能，改过。'));
    assert.equal(again.status, 0, again.stderr);
    assert.equal(w.git('rev-parse', 'source/v1.1.0'), w.git('rev-parse', 'HEAD'));
    assert.equal(notesFor(readFileSync(w.at('CHANGELOG.md'), 'utf8'), '1.1.0'), '- 新功能，改过。');

    // Live may have had it, and it never became public.
    write(w.cwd, 'tmp/release/1.1.0/state.json', JSON.stringify({ tree: w.prepared('1.1.0').tree, done: 'rehearse' }));
    const next = await w.run(w.notes('- 新功能，再改。'));
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, /1\.1\.0 没有做完，停在「推送公开快照」.*pnpm release public 1\.1\.0 --confirm/);
    assert.equal(JSON.parse(w.git('show', 'source/v1.1.1:apps/cli/package.json')).version, '1.1.1');
    const minor = await w.run([...w.notes('- 新功能。'), '--minor']);
    assert.match(minor.stdout, /^1\.2\.0 ←/m);
  });

  test('only documents changed: no version', async (t) => {
    const w = world(t);
    w.git('tag', '-f', 'source/v1.0.0', w.program);
    const before = w.state();
    const { status, stderr } = await w.run(w.notes('- 新功能。'));
    assert.equal(status, 1);
    assert.match(stderr, /1\.0\.0 以来没有改到程序，不用发新版本/);
    assert.deepEqual(w.state(), before);
  });

  test('on an older commit of master the version commit gets its own branch, and off master only a hotfix gets one', async (t) => {
    const w = world(t);
    const { status, stdout, stderr } = await w.run(['--ref', w.program, ...w.notes('- 新功能。')]);
    assert.equal(status, 0, stderr);
    assert.equal(w.git('rev-parse', 'HEAD'), w.head);
    assert.equal(w.git('rev-parse', 'release/1.1.0^'), w.program);
    assert.equal(w.git('rev-parse', 'release/1.1.0'), w.git('rev-parse', 'source/v1.1.0'));
    assert.match(stdout, /git merge release\/1\.1\.0/);
    w.git('checkout', '-q', '-b', 'side');
    w.commit('feat: 还没合入', { 'apps/server/src/main.ts': 'four\n' });
    const before = w.state();
    assert.match((await w.run(w.notes('- 新功能。'))).stderr, /不在 master 上/);
    assert.deepEqual(w.state(), before);
    // The next version of 1.0, while master is on its way to 1.1.0.
    w.git('checkout', '-q', '-b', 'stable/1.0', w.before);
    const start = w.commit('fix: 急修', { 'apps/server/src/main.ts': 'fixed\n' });
    w.git('checkout', '-q', 'master');
    w.git('tag', '-d', 'source/v1.1.0');
    const hotfix = await w.run(['--ref', 'stable/1.0', ...w.notes('- 急修。')]);
    assert.equal(hotfix.status, 0, hotfix.stderr);
    assert.equal(w.git('rev-parse', 'source/v1.0.1^'), start);
    assert.match(hotfix.stdout, /这是急修/);
    assert.doesNotMatch(hotfix.stdout, /deploy_all\.sh --detach/);
  });

  test('the relay sample only has to follow when the messages changed; a daily run that failed stops nothing', async (t) => {
    const w = world(t);
    w.edit('daily', ([last]) => Object.assign(last, { conclusion: 'failure', createdAt: '2026-01-01T00:00:00Z' }));
    const failed = [{ name: 'upgrade', conclusion: 'failure', steps: [{ name: '退回', conclusion: 'failure' }] }];
    w.set('daily-jobs', JSON.stringify({ jobs: failed }));
    w.git('tag', 'source/v0.9.0', w.before);
    w.commit('test: 样例没有跟上', { [SAMPLE]: "export const stableVersion = '0.9.0';\n" });
    const { status, stdout, stderr } = await w.run(w.notes('- 新功能。'));
    assert.equal(status, 0, stderr);
    assert.match(stdout, /中转兼容样例：登记到 0\.9\.0，到 1\.0\.0 为止中转的消息没有变过/);
    assert.match(stdout, /每日检查：2026-01-01 没有通过（upgrade \/ 退回）：https:\/\/run\/55，已经 \d+ 天没有跑了/);
    // The messages of 1.0.0 are not the ones of 0.9.0.
    w.git('checkout', '-q', '-b', 'old', w.before);
    w.git('tag', '-f', 'source/v0.9.0', w.commit('older messages', { [RELAY]: 'export const RELAY_RECORD_MAX_BYTES = 1;\n' }));
    w.git('checkout', '-q', 'master');
    assert.match((await w.run([])).stderr, /中转兼容样例：.*变过/);
  });

  test('the platforms the last versions lack, and the run that did not pass; none of it stops a release', async (t) => {
    const w = world(t);
    const has = (version: string, ...platforms: DevicePlatform[]) => {
      const names = platforms.map((each) => attachedFiles(version, each)).flatMap((each) => [...each.programs, each.checksums]);
      return { tag_name: 'v' + version, draft: false, prerelease: false, assets: names.map((name) => ({ name, digest: 'sha256:1' })) };
    };
    const line = async () => {
      const { stdout } = await w.run([]);
      return /^其他平台的程序：(.*(?:\n {2}.*)*)/m.exec(stdout)?.[1] ?? stdout;
    };
    const releases = (...all: object[]) => w.set('releases', JSON.stringify(all));
    const every: DevicePlatform[] = ['darwin-x64', 'linux-x64', 'linux-arm64'];
    // Versions from before there was a devices.yml lack them all, and nothing can be done about it.
    releases(has('0.9.0'), has('1.0.0'));
    assert.equal(await line(), '还没有公开以后再附加的版本');
    w.git('checkout', '-q', '-b', 'published', w.before);
    const since = w.commit('ci: 其他平台', { '.github/workflows/devices.yml': 'name: devices\n' });
    for (const version of ['0.9.1', '1.0.0']) w.git('tag', '-f', 'source/v' + version, since);
    w.git('checkout', '-q', 'master');
    releases(has('1.0.0', ...every));
    assert.equal(await line(), '1.0.0 都有');
    assert.ok(!w.calls().some((call) => call.includes('devices.yml')));

    releases(has('0.9.0'), has('0.9.1', ...every), has('1.0.0', 'linux-x64'), { ...has('1.0.1'), draft: true });
    const failed = { databaseId: 56, status: 'completed', conclusion: 'failure', headBranch: 'v1.0.0', url: 'https://run/56' };
    const older = { ...failed, databaseId: 54, conclusion: 'success', url: 'https://run/54' };
    const other = { ...older, headBranch: 'v0.9.1', url: 'https://run/57' };
    w.set('devices-runs', JSON.stringify([other, failed, older]));
    const jobs = [
      { name: 'linux-x64', conclusion: 'success', steps: [] },
      { name: 'linux-arm64', conclusion: 'failure', steps: [{ name: 'Run pnpm release device', conclusion: 'failure' }] },
      { name: 'sign', conclusion: 'failure', steps: [{ name: 'Sign', conclusion: 'failure' }] },
      { name: 'attach-darwin-x64', conclusion: 'skipped', steps: [] },
    ];
    w.set('devices-jobs', JSON.stringify({ jobs }));
    const again = '。重跑：gh workflow run devices.yml --repo reorx/vibench --ref v1.0.0 -f version=1.0.0';
    assert.equal(
      await line(),
      '1.0.0 缺 darwin-x64、linux-arm64，没有通过（linux-arm64 / Run pnpm release device、sign / Sign）：https://run/56' + again,
    );
    w.set('devices-runs', JSON.stringify([{ ...failed, status: 'in_progress', conclusion: '' }, older]));
    assert.equal(await line(), '1.0.0 缺 darwin-x64、linux-arm64，正在打：https://run/56');
    w.set('devices-runs', JSON.stringify([other]));
    assert.equal(await line(), '1.0.0 缺 darwin-x64、linux-arm64，GitHub 没有打过' + again);
  });
});

/** Random numbers below n, the same ones every time. */
function seeded(seed = 134) {
  return (n: number) => (seed = (seed * 16807) % 2147483647) % n;
}

test('the next number: above every used one, and the program’s own when that is higher', () => {
  const cases: [string[], string, boolean, string][] = [
    [['1.3.1'], '1.3.1', false, '1.3.2'],
    [['1.3.1', '1.2.6'], '1.4.0', false, '1.4.0'],
    [['1.4.0'], '1.4.0', false, '1.4.1'],
    [['1.3.1'], '1.3.1', true, '1.4.0'],
    [['1.3.1'], '1.4.0', true, '1.4.0'],
    [[], '1.0.0', false, '1.0.0'],
  ];
  for (const [used, own, minor, next] of cases) assert.equal(nextVersion(used, own, minor), next);
  const random = seeded();
  const version = () => [random(4), random(13), random(13)].join('.');
  for (let i = 0; i < 500; i++) {
    const [used, own] = [Array.from({ length: 1 + random(6) }, version), version()];
    const next = nextVersion(used, own, !random(3));
    assert.ok(used.every((each) => compareSemver(next, each) > 0), `${next} after ${used}`);
    assert.ok(compareSemver(next, own) >= 0, `${next} for ${own}`);
  }
});

test('the notes come out of the changelog as they went in, and the other versions stay', () => {
  const random = seeded();
  const words = ['新功能', '修复 `a`', '## 不是标题', '$1 $&', '1.0.3', '（见下）', '- 二级'];
  const notes = () =>
    Array.from({ length: 1 + random(6) }, () => '- ' + words[random(words.length)] + words[random(words.length)]).join('\n');
  for (let i = 0; i < 500; i++) {
    const has = [9, 7, 5, 3, 1].filter(() => random(2));
    const old = new Map(has.map((patch) => ['1.0.' + patch, notes()]));
    const version = '1.0.' + random(10);
    const before = '# 更新记录\n\n' + [...old].map(([each, text]) => `## ${each}\n\n${text}\n`).join('\n');
    const mine = notes();
    const after = withNotes(before, version, mine);
    for (const [each, text] of new Map([...old, [version, mine]])) assert.equal(notesFor(after, each), text);
    assert.ok(after.startsWith(old.has(version) ? '# 更新记录\n\n' : `# 更新记录\n\n## ${version}\n\n`));
    assert.equal(withNotes(after, version, mine), after);
    assert.doesNotMatch(after, /\n{3}/);
  }
  assert.deepEqual(noteProblems('- 一\n- 二'), []);
  assert.equal(noteProblems('').length, 1);
  assert.equal(noteProblems(Array(7).fill('- 一').join('\n')).length, 1);
  assert.equal(noteProblems('## 标题\n- 待写').length, 2);
});

test('the real files are as prepare reads them', async () => {
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    assert.equal(await policyAt('HEAD'), sandboxCsp(HOSTED_ORIGIN));
  } finally {
    process.chdir(cwd);
  }
  assert.match(registeredStable(readFileSync(join(repo, SAMPLE), 'utf8')) ?? '', /^\d+\.\d+\.\d+$/);
  assert.match(readFileSync(join(repo, 'apps/cli/package.json'), 'utf8'), /^ {2}"version": "\d+\.\d+\.\d+",$/m);
  assert.match(readFileSync(join(repo, 'CHANGELOG.md'), 'utf8'), /^# .+\n\n## \d/);
});
