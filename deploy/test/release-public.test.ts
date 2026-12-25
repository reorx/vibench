// `pnpm release public` (deploy/release/public.ts): 1.0.0 is what everybody has, live runs the package of 1.1.0, and its
// snapshot is prepared.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { archiveName, releaseFileFor, sha256File } from '../release/manifest.ts';
import { order } from '../release/public.ts';
import { publicBefore, type T } from './private-release-fixture.ts';
import { websiteRun } from './public-release-fixture.ts';

const publisher = resolve(import.meta.dirname, '../../scripts/public-snapshot/publish.ts');

function world(t: T, { site = 'the same website' } = {}) {
  const f = publicBefore(t);
  const { cwd, env, git, commit, pack } = f;
  const source = commit('发布 1.1.0', {
    'CHANGELOG.md': '## 1.1.0\n\n- 新的\n\n## 1.0.0\n\n- 旧的\n',
    'landing-design/index.html': site,
  });
  git('tag', 'source/v1.1.0');
  const tar = pack('1.1.0', source, 'b'.repeat(64), 'tmp/releases/vibench');
  f.set('snapshot', 'Vibench 快照\n\nSnapshot-Of: ' + source);

  // Live runs the new version.
  writeFileSync(f.at('.vibench/current/release.json'), readFileSync(releaseFileFor(tar)));
  const running = { state: 'running' };
  const live = {
    home: f.at('.vibench'),
    version: '1.1.0',
    build: source,
    services: { server: running, dispatcher: running },
    server: { version: '1.1.0', devices: [{ online: true, version: '1.1.0' }] },
  };
  f.set('live.json', JSON.stringify(live));

  const prepare = `const { prepareSnapshot } = await import(${JSON.stringify(publisher)});
const { tree, problems } = prepareSnapshot({ source: '${source}', body: '- 新的', dir: 'tmp/release/1.1.0/snapshot' });
if (problems.length) throw Error(problems.join()); process.stdout.write(tree);`;
  const tree = execFileSync(process.execPath, ['--input-type=module', '-e', prepare], { cwd, env, encoding: 'utf8' }).slice(-40);
  f.set('calls', '');
  const args = ['public', '1.1.0', '--confirm', tree.slice(0, 12)];
  const run = (...flags: string[]) => f.cli([...args, ...flags], env);
  const publicHead = () => git('--git-dir=public.git', 'rev-parse', 'master');
  /** What changes something others see, without the steps' own rehearsals. */
  const changed = () =>
    f.calls().filter((call) =>
      /^git .*push|^gh (release (create|upload|edit|delete)|workflow run)|hosted (deploy|rollback)(?!.*--local-target)/.test(call),
    );
  /** The runs of the website that were started. The one for a version announces it on Discord. */
  const website = () => f.calls().filter((call) => call.startsWith('gh workflow run'));
  const announcing =
    'gh workflow run site-deploy.yml --repo reorx/vibench-full --ref source/v1.1.0 ' +
    `-f action=all -f commit=${source} -f version=1.1.0`;
  return { ...f, source, tree, tar, live, run, publicHead, changed, website, announcing };
}
type World = ReturnType<typeof world>;

const nothingPublic = (w: World) => {
  assert.deepEqual(w.changed(), []);
  assert.equal(w.publicHead(), w.oldPublic);
  assert.equal(w.appVersion(), '1.0.0');
};

/** The call that breaks each step, and what is said then. */
const failures: [step: string, call: string, now: RegExp][] = [
  ['核对安装包', 'release verify', /用户还是 1\.0\.0/],
  ['托管检查', 'test:hosted', /用户还是 1\.0\.0/],
  ['构建手机网页', 'hosted build', /用户还是 1\.0\.0/],
  ['在本机演练安装和切站', '--local-target', /用户还是 1\.0\.0/],
  ['推送公开快照', 'push --no-follow-tags --recurse-submodules', /用户还是 1\.0\.0/],
  ['建 GitHub 草稿', 'release create', /用户还是 1\.0\.0/],
  ['上传附件', 'SHA256SUMS', /用户还是 1\.0\.0/],
  ['公开 GitHub Release', 'release edit', /用户还是 1\.0\.0/],
  ['切换手机网页（app 站）', 'hosted deploy --profile app --host vibench-hosted --yes', /用户还是 1\.0\.0/],
  ['从官网地址真实安装一次', 'https://vibench.dev/install.sh', /1\.1\.0 已公开，手机网页已经切换/],
  ['把来源标签推到私有仓库', 'push --no-follow-tags origin', /1\.1\.0 已公开，本机、GitHub、手机网页一致/],
  ['发布官网', 'workflow run', /1\.1\.0 已公开，本机、GitHub、手机网页一致/],
];

describe('pnpm release public', { concurrency: 4 }, () => {
  test('cut short at every step, it goes on with the same command: nothing twice, and live is only looked at', async (t) => {
    const w = world(t, { site: 'a new website' });
    for (const [step, call, now] of failures) {
      w.set('fail', call);
      const failed = await w.run();
      assert.equal(failed.status, 1, step);
      assert.match(failed.stderr, /injected failure/, step);
      const last = failed.stderr.trim().split('\n').at(-1)!;
      assert.match(last, now, step);
      assert.ok(last.includes(`停在「${step}」`), last);
      assert.ok(last.endsWith(`接着做：pnpm release public 1.1.0 --confirm ${w.tree.slice(0, 12)}`), last);
      // Killed after the step before did its work and before that was written down: it is done again, to no effect.
      const checkpoint = join(w.dir, 'state.json');
      if (!existsSync(checkpoint)) continue;
      const state = JSON.parse(readFileSync(checkpoint, 'utf8'));
      const [changes, head] = [w.changed().length, w.publicHead()];
      writeFileSync(checkpoint, JSON.stringify({ ...state, done: order[order.indexOf(state.done) - 1] }));
      const again = await w.run();
      assert.match(again.stderr, /injected failure/, step);
      assert.equal(JSON.parse(readFileSync(checkpoint, 'utf8')).done, state.done, step);
      assert.equal(w.publicHead(), head, step);
      const repeated = w.changed().slice(changes).filter((made) => !made.includes(call));
      assert.deepEqual(repeated.filter((made) => !made.includes('push --no-follow-tags origin')), [], step);
    }
    w.set('fail', '');
    const done = await w.run();
    assert.equal(done.status, 0, done.stderr);

    const count = (text: string) => w.changed().filter((call) => call.includes(text)).length;
    assert.equal(w.git('--git-dir=public.git', 'rev-list', '--count', 'master'), '3', 'one snapshot more');
    assert.equal(w.git('--git-dir=public.git', 'rev-parse', 'master^{tree}'), w.tree);
    assert.equal(w.git('--git-dir=origin.git', 'for-each-ref', '--format=%(refname) %(objectname)'), 'refs/tags/source/v1.1.0 ' + w.source);
    // Each once besides the two refused ones; of the ten uploads only the missing one again.
    assert.deepEqual(['release create', 'release upload', 'release edit', 'hosted deploy', 'workflow run'].map(count), [3, 12, 3, 3, 3]);
    // Every one says which version it is, by which it is announced, and none of them announces one twice.
    assert.deepEqual([...new Set(w.website())], [w.announcing]);
    assert.equal(done.stdout.trim(), '1.1.0 已公开，本机、GitHub、手机网页一致');
    assert.ok(w.isPublic());
    assert.equal(w.appVersion(), '1.1.0');
    assert.deepEqual([...new Set(w.calls().filter((call) => call.startsWith('vibench ')))], ['vibench status --json']);

    // The files GitHub has are gone from here, and once more there is nothing to do.
    assert.deepEqual(readdirSync(w.dir).sort(), [
      'SHA256SUMS', 'build.json', 'candidate.json', 'checks.json', 'install.sh', 'release.json', 'state.json', 'web.json',
    ]);
    const before = w.changed();
    const again = await w.run();
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(w.changed(), before);
  });

  test('live on another version, another package or not healthy: nothing becomes public', async (t) => {
    const w = world(t);
    const refused = async (reason: RegExp) => {
      const { status, stderr } = await w.run();
      assert.equal(status, 1);
      assert.match(stderr, reason);
      assert.match(stderr.trim().split('\n').at(-1)!, /^没有公开 1\.1\.0/);
      nothingPublic(w);
    };
    const { live } = w;
    // What an upgrade that failed leaves: the version before.
    w.set('live.json', JSON.stringify({ ...live, version: '1.0.0', build: '1'.repeat(40) }));
    await refused(/本机是 1\.0\.0/);
    w.set('live.json', JSON.stringify({ ...live, services: { ...live.services, dispatcher: { state: 'stopped' } } }));
    await refused(/dispatcher 服务没有在运行/);
    w.set('live.json', JSON.stringify({ ...live, server: { ...live.server, devices: [{ online: false, version: '1.1.0' }] } }));
    await refused(/设备没有上线/);
    w.set('live.json', JSON.stringify(live));
    const installed = w.at('.vibench/current/release.json');
    const text = readFileSync(installed, 'utf8');
    writeFileSync(installed, text.replace(sha256File(w.tar), '0'.repeat(64)));
    await refused(/不是同一份/);
    writeFileSync(installed, text);

    // It is looked at once more right before the Release goes public.
    w.set('fail', 'release edit');
    assert.equal((await w.run()).status, 1);
    w.set('fail', '');
    w.set('live.json', JSON.stringify({ ...live, version: '1.0.0', build: '1'.repeat(40) }));
    const late = await w.run();
    assert.match(late.stderr, /本机是 1\.0\.0/);
    assert.ok(!w.isPublic());
  });

  const job = (name: string, conclusion: string) => ({ name, status: 'completed', conclusion });
  const [check, announcement] = ['公布前核对', 'Discord 公告 / 发公告'];
  const failed = (...jobs: object[]) =>
    JSON.stringify({ status: 'completed', conclusion: 'failure', jobs: [...websiteRun.jobs.slice(0, 3), ...jobs] });
  const noBot = JSON.stringify({ secrets: [{ name: 'CLOUDFLARE_API_TOKEN' }] });
  const silent: [name: string, site: string | undefined, change: (w: World) => void, reason: RegExp][] = [
    [
      'there is no bot yet',
      'a new website',
      (w) => {
        w.set('private-secrets', noBot);
        w.set('website', failed(job(check, 'success'), job(announcement, 'failure')));
      },
      /官网 1\.1\.0 已发布，Discord 公告没有发成，专用 Bot 还没启用（私有仓库没有密钥 DISCORD_RELEASE_BOT_TOKEN）/,
    ],
    [
      'Discord refuses it',
      'a new website',
      (w) => w.set('website', failed(job(check, 'success'), job(announcement, 'failure'))),
      /官网 1\.1\.0 已发布，Discord 公告没有发成：https:\S+\/90/,
    ],
    [
      'the check before it does not pass',
      'a new website',
      (w) => w.set('website', failed(job(check, 'failure'), job(announcement, 'skipped'))),
      /公布前核对没有通过，Discord 公告没有发：https:\S+\/90/,
    ],
    [
      'the run has no such job',
      'a new website',
      (w) => w.set('website', JSON.stringify({ ...websiteRun, jobs: websiteRun.jobs.slice(0, 3) })),
      /Discord 公告没有发成/,
    ],
    // Nobody misses a website that is the same as before.
    ['the website, with nothing new in it, is not published', undefined, (w) => w.set('fail', 'workflow run'), /Command failed: gh workflow run/],
    [
      'the website, with nothing new in it, cannot be published',
      undefined,
      (w) => w.set('private-secrets', JSON.stringify({ secrets: [] })),
      /没有密钥 CLOUDFLARE_API_TOKEN/,
    ],
  ];
  for (const [name, site, change, reason] of silent)
    test(`${name}: the version is public all the same, and the last line says that it is not announced`, async (t) => {
      const w = world(t, site ? { site } : {});
      change(w);
      const done = await w.run();
      assert.equal(done.status, 0, done.stderr);
      const last = done.stdout.trim().split('\n').at(-1)!;
      assert.match(last, /^1\.1\.0 已公开，本机、GitHub、手机网页一致。Discord 公告没有确认发出：.*「Discord 公告」$/);
      assert.match(last, reason);
      assert.ok(w.isPublic());
      assert.equal(w.appVersion(), '1.1.0');
      assert.ok(!existsSync(join(w.dir, archiveName('1.1.0'))), 'the step after it is done too');
      // Once more: nothing is started, and it is still said.
      w.set('fail', '');
      const before = w.changed();
      const again = await w.run();
      assert.deepEqual([again.status, again.stdout.trim()], [0, last], again.stderr);
      assert.deepEqual(w.changed(), before);
    });

  test('a new website that is not published is still to be done, and then it is announced', async (t) => {
    const w = world(t, { site: 'a new website' });
    w.set('website', JSON.stringify({ status: 'completed', conclusion: 'failure', jobs: [job('plan', 'success'), job('publish', 'failure')] }));
    const stopped = await w.run();
    assert.equal(stopped.status, 1);
    assert.match(stopped.stderr, /官网的发布没有通过（publish）[^]*停在「发布官网」/);
    w.set('website', JSON.stringify(websiteRun));
    const done = await w.run();
    assert.equal(done.status, 0, done.stderr);
    assert.equal(done.stdout.trim(), '1.1.0 已公开，本机、GitHub、手机网页一致');
    assert.deepEqual(w.website(), [w.announcing, w.announcing]);
  });

  test('before live is upgraded it gets everything ready and changes nothing online', async (t) => {
    const w = world(t);
    w.set('live.json', JSON.stringify({ ...w.live, version: '1.0.0' }));
    const moved = w.at('elsewhere');
    mkdirSync(moved);
    for (const name of readdirSync(w.at('tmp/releases/vibench'))) renameSync(w.at('tmp/releases/vibench', name), join(moved, name));
    const ready = await w.run('--before-live', '--package', join(moved, archiveName('1.1.0')));
    assert.equal(ready.status, 0, ready.stderr);
    nothingPublic(w);
    assert.ok(!w.calls().some((call) => call.startsWith('vibench')));
    const built = w.calls().filter((call) => /hosted build|test:hosted|--local-target/.test(call)).length;
    assert.equal(built, 3);
    w.set('live.json', JSON.stringify(w.live));
    const done = await w.run();
    assert.equal(done.status, 0, done.stderr);
    assert.equal(w.calls().filter((call) => /hosted build|test:hosted|--local-target/.test(call)).length, built, 'not made again');
    assert.deepEqual(w.website(), [w.announcing], 'also when the website has nothing new');
  });

  test('only the tree that was read goes out, and only when nothing else did in the meantime', async (t) => {
    const w = world(t);
    const other = await w.cli(['public', '1.1.0', '--confirm', '0'.repeat(12)], w.env);
    assert.match(other.stderr, /不是 1\.1\.0 准备好的那棵树/);
    assert.match((await w.cli(['public', '1.1.0', '--confirm', 'master'], w.env)).stderr, /树的前 12 位/);
    assert.match((await w.cli(['public', '1.2.0', '--confirm', w.tree.slice(0, 12)], w.env)).stderr, /source\/v1\.2\.0/);
    assert.match((await w.cli(['public', '1.1.0'], w.env)).stderr, /usage/);
    const moved = w.git('commit-tree', w.oldPublic + '^{tree}', '-p', w.oldPublic, '-m', 'Snapshot-Of: ' + w.git('rev-parse', 'source/v1.0.0'));
    w.git('push', '-q', w.at('public.git'), moved + ':refs/heads/master');
    assert.match((await w.run()).stderr, /公开 master 已变化|唯一/);
    assert.equal(w.publicHead(), moved);
    assert.deepEqual(w.changed(), []);
  });

  test('the draft of an earlier version that never went public makes way, somebody else’s stays', async (t) => {
    const w = world(t);
    w.git('tag', 'source/v1.0.5');
    const draft = (tag: string) => ({ tag_name: tag, draft: true, prerelease: false, assets: [] });
    w.edit('releases', (all) => all.push(draft('v1.0.5'), draft('v1.0.6')));
    const done = await w.run();
    assert.equal(done.status, 0, done.stderr);
    const tags = JSON.parse(w.world('releases')).map((release: { tag_name: string }) => release.tag_name);
    assert.deepEqual(tags, ['v1.0.0', 'v1.0.6', 'v1.1.0']);
  });

  test('the version before is the one the app site serves, also when GitHub is ahead of it', async (t) => {
    const w = world(t);
    w.edit('releases', (all) => all.push({ ...all[0], tag_name: 'v1.0.9' }));
    assert.equal((await w.run('--before-live')).status, 0);
    assert.equal(JSON.parse(readFileSync(join(w.dir, 'candidate.json'), 'utf8')).previous.version, '1.0.0');
    const next = world(t);
    next.edit('releases', (all) => all.push({ ...all[0], tag_name: 'v1.2.0' }));
    assert.match((await next.run()).stderr, /更高的 1\.2\.0/);
  });

  test('another repository gets the Release and nothing after it', async (t) => {
    const w = world(t);
    w.git('config', '--add', `url.${w.at('public.git')}.insteadOf`, 'git@github.com:someone/else.git');
    w.set('live.json', '{}');
    const args = ['public', '1.1.0', '--confirm', w.tree.slice(0, 12)];
    const done = await w.cli(args, { ...w.env, VIBENCH_RELEASE_REPO: 'someone/else' });
    assert.equal(done.status, 0, done.stderr);
    assert.ok(w.isPublic());
    assert.ok(w.changed().filter((call) => call.startsWith('gh')).every((call) => call.includes('--repo someone/else')));
    assert.equal(w.appVersion(), '1.0.0');
    assert.equal(w.git('--git-dir=origin.git', 'for-each-ref'), '');
    assert.ok(existsSync(join(w.dir, archiveName('1.1.0'))));
  });
});
