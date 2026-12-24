import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { match, parseRules } from '../public-snapshot/rules.ts';
import { buildTree } from '../public-snapshot/tree.ts';
import { redactLine, anonymizeSessions } from '../public-snapshot/redaction.ts';

test('按首次出现顺序为 Coordinator 和会话分别编号，同一标识不变', () => {
  const a = '0'.repeat(26);
  const b = '1'.repeat(26);
  const input = `crd_${b} as_${a} crd_${a}\ncrd_${b} as_${a} as_${b} as_short`;
  const expected = 'Coordinator-01 会话-01 Coordinator-02\nCoordinator-01 会话-01 会话-02 as_short';
  assert.equal(anonymizeSessions(input), expected);
  assert.equal(anonymizeSessions(expected), expected);
});

test('定点脱敏只改指定位置，保留其他行、同名词及换行符', () => {
  let seed = 302;
  for (let i = 0; i < 16; i++) {
    seed = (seed * 16807) % 2147483647;
    const prefix = '字'.repeat(seed % 30);
    const before = 'demo\r\n' + prefix;
    const after = ' demo\r\n末行';
    assert.equal(redactLine(before + 'demo' + after, 2, prefix.length, 4), before + '验收机' + after);
  }
  assert.throws(() => redactLine('demo', 2, 0, 4));
  assert.throws(() => redactLine('demo', 1, 1, 4));
});

const cli = resolve(import.meta.dirname, '../public-snapshot/cli.ts');
const scratch = resolve('tmp/2026-12-18-public-snapshot');
const rules = 'scripts/public-snapshot/exclude.txt';
const lists = { places: 'scripts/public-snapshot/include.txt', reviewed: 'scripts/public-snapshot/reviewed.txt' };
const hideLists = Object.values(lists)
  .map((path) => '\n# list\n' + path)
  .join('');

test('注释归属、目录、隐藏文件和失效规则', () => {
  const list = parseRules('# a\n# b\nx/\n# c\n**/*.txt');
  assert.deepEqual(list[0], { pattern: 'x/', reason: 'a b', line: 3 });
  assert.deepEqual(
    match(list, ['x/.a', 'x/z/c', 'y.txt', 'z/a.txt']).map((r) => r.paths),
    [
      ['x/.a', 'x/z/c'],
      ['y.txt', 'z/a.txt'],
    ],
  );
  for (const bad of ['x', '# why\n!x', '# why\n/x', '# why\na/../x', '#\nx']) {
    assert.throws(() => parseRules(bad));
  }
  assert.throws(() => match(list, []), /3/);
});

function fixture(t: import('node:test').TestContext) {
  mkdirSync(scratch, { recursive: true });
  const cwd = mkdtempSync(join(scratch, 'test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // 测试机不装 gitleaks。仅在这个裸库用例的子进程中模拟 dir 接口。
  writeFileSync(
    join(cwd, 'gitleaks'),
    `#!/bin/sh
test "$1" = dir && test -f README.md && test ! -e hidden || exit 2
if test -n "$FAKE_LEAK"; then
  while test "$1" != --report-path; do shift; done
  echo '[{"File":"README.md","RuleID":"example","StartLine":1}]' > "$2"
  exit 10
fi
exit 0
`,
    { mode: 0o700 },
  );
  const env = {
    ...process.env,
    PATH: cwd + ':' + process.env.PATH,
    FAKE_LEAK: '',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    VIBENCH_PUBLIC_REPO_URL: join(cwd, 'public.git'),
    VIBENCH_SNAPSHOT_SCAN_FILE: join(cwd, 'scan'),
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trimEnd();
  const write = (path: string, body: string) => writeFileSync(join(cwd, path), body);
  write('.gitleaks.toml', '[extend]\nuseDefault = true\n');
  git('init', '-q', '-b', 'master');
  git('config', 'user.name', 'Tester');
  git('config', 'user.email', 'test@example.org');
  return { cwd, env, git, write };
}

test('固定种子，临时索引与逐目录 mktree 一致，保留 blob 和模式', (t) => {
  const { cwd, write, git } = fixture(t);
  let seed = 456;
  const random = () => (seed = (seed * 16807) % 2147483647);
  for (let i = 0; i < 8; i++) {
    mkdirSync(join(cwd, 'd' + i));
    for (let j = 0; j < 6; j++) write('d' + i + '/' + j + '-' + random(), String(random()));
  }
  git('add', ...Array.from({ length: 8 }, (_, i) => 'd' + i));
  git('commit', '-qm', 'base');
  const paths = git('ls-files').split('\n');
  const mk = (rows: string[]) =>
    execFileSync('git', ['mktree'], { cwd, input: rows.join('\n') + '\n', encoding: 'utf8' }).trim();
  for (let i = 0; i < 5; i++) {
    const d = 'd' + (random() % 8);
    const prefix = String(random() % 6);
    const removed = match(parseRules('# reason\n' + d + '/\n# reason\n*/' + prefix + '-*'), paths).flatMap(
      (r) => r.paths,
    );
    const rows = git('ls-tree', 'HEAD')
      .split('\n')
      .map((row) => row.split('\t')[1])
      .filter((dir) => dir !== d)
      .map((dir) => {
        const keep = git('ls-tree', 'HEAD:' + dir)
          .split('\n')
          .filter((row) => !row.includes('\t' + prefix + '-'));
        return '040000 tree ' + mk(keep) + '\t' + dir;
      });
    assert.equal(buildTree('HEAD', removed, cwd), mk(rows));
  }
  assert.equal(git('diff', '--cached'), '');
});

test('只发布确认过的树，重扫并核对父提交，裸库仅增加一个快照', (t) => {
  const { cwd, env, write, git } = fixture(t);
  const run = (status: number, ...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, status, result.stderr + result.stdout);
    return result.stdout + result.stderr;
  };
  write('a', 'unchanged');
  mkdirSync(join(cwd, 'apps/server/drizzle/old'), { recursive: true });
  write('apps/server/drizzle/old/snapshot.json', '{}\n');
  git('add', 'a', 'apps');
  git('commit', '-qm', 'private');
  const trailer = 'Snapshot-Of: ' + git('rev-parse', 'HEAD');
  const root = git('commit-tree', 'HEAD^{tree}', '-m', trailer);
  git('init', '--bare', '-q', '-b', 'master', 'public.git');
  const remote = (...args: string[]) => git('--git-dir=public.git', ...args);
  git('push', '-q', env.VIBENCH_PUBLIC_REPO_URL, root + ':refs/heads/master');
  mkdirSync(join(cwd, 'scripts/public-snapshot'), { recursive: true });
  write(rules, '# self\n' + rules + '\n# private\nhidden');
  write('hidden', 'canary');
  write('README.md', 'before the lists');
  git('add', 'scripts', 'hidden', 'README.md');
  git('commit', '-qm', 'rules, before the lists');
  assert.match(run(2, 'prepare'), /没有登记名单.*从 master 取/s, '旧来源不能用来追加快照');
  write(lists.places, 'README.md x\na x\nimage.png x\npackages/ x\n');
  write(lists.reviewed, '');
  write(rules, readFileSync(join(cwd, rules), 'utf8') + hideLists);
  write('README.md', 'hidden\ncanary\nhello@example.org');
  write('image.png', 'image');
  git('rm', '-q', 'apps/server/drizzle/old/snapshot.json');
  mkdirSync(join(cwd, 'packages/sessions/drizzle/new'), { recursive: true });
  write('packages/sessions/drizzle/new/snapshot.json', '{\n}\n');
  write('packages/sessions/drizzle/new/migration.sql', 'SELECT 1;\n');
  git('add', 'scripts', 'README.md', 'image.png', 'hidden', 'packages');
  git('commit', '-qm', 'changes canary');
  write(rules, '# self\n' + rules + '\n# private\nhiddden' + hideLists);
  git('commit', '-qam', 'typo');
  assert.match(run(2, 'prepare'), /第 4 行/);
  write(rules, '# self\n' + rules + '\n# private\nhidden' + hideLists);
  git('commit', '-qam', 'restore');
  assert.match(run(2, 'prepare'), /清单/);
  write('scan', '测试\tcanary');
  const output = run(1, 'prepare');
  const dir = join(cwd, output.match(/tmp\/[^\s]+\/report.md/)![0], '..');
  const report = () => readFileSync(join(dir, 'report.md'), 'utf8');
  assert.doesNotMatch(report() + output, /canary/);
  assert.match(report(), /README.md:2/);
  write('scan', '测试\tabsent');
  env.FAKE_LEAK = '1';
  run(1, 'prepare');
  assert.match(report(), /example README.md:1/);
  env.FAKE_LEAK = '';
  run(0, 'prepare');
  assert.match(report(), /README.md:3/);
  assert.match(report(), /image.png/);
  assert.match(report(), /原始统计.*5 个文件，新增 7 行，删除 1 行/);
  assert.match(report(), /其中说明文字.*1 个文件，新增 3 行，删除 0 行/);
  const words = readFileSync(join(dir, 'prose.diff'), 'utf8');
  assert.match(words, /^新增或修改的图片 1 张，逐张打开看：\nimage\.png\n/);
  assert.match(words, /\+hello@example\.org/);
  assert.doesNotMatch(words, /migration\.sql/);
  const code = readFileSync(join(dir, 'code.diff'), 'utf8');
  assert.match(code, /migration\.sql/);
  assert.doesNotMatch(code, /README\.md/);
  assert.match(report(), /其中 Drizzle 结构快照.*2 个文件，新增 2 行，删除 1 行/);
  assert.match(report(), /扣除结构快照.*3 个文件，新增 5 行，删除 0 行/);
  const message = join(dir, 'message.txt');
  const publish = ['publish', '--rev', 'master', '--message', message];
  const confirmed = [...publish, '--confirm', dir.slice(-12)];
  run(0, ...publish);
  run(2, ...publish, '--confirm', '000000000000');
  run(2, ...confirmed);
  const body = readFileSync(message, 'utf8');
  writeFileSync(message, body.replace('待写', 'line\n'.repeat(9)));
  assert.match(run(2, ...confirmed), /1–8 行/);
  writeFileSync(message, body.replace('待写', 'one'));
  write('scan', '测试\tcanary');
  assert.match(run(2, ...confirmed), /不能发/);
  assert.equal(remote('rev-parse', 'master'), root);
  write('scan', '测试\tabsent');
  const moved = git('commit-tree', root + '^{tree}', '-p', root, '-m', trailer);
  git('push', '-q', env.VIBENCH_PUBLIC_REPO_URL, moved + ':refs/heads/master');
  run(2, ...confirmed);
  assert.equal(remote('rev-parse', 'master'), moved);
  run(0, 'prepare');
  run(0, ...confirmed);
  assert.equal(remote('rev-parse', 'master^'), moved);
  assert.equal(remote('rev-list', '--count', 'master'), '3');
  assert.equal(remote('rev-parse', 'master^{tree}').slice(0, 12), dir.slice(-12));
  assert.equal(
    remote('ls-tree', '-r', '--name-only', 'master'),
    'README.md\na\nimage.png\npackages/sessions/drizzle/new/migration.sql\npackages/sessions/drizzle/new/snapshot.json',
  );
  assert.match(run(0, 'prepare'), /没有变化/);
  mkdirSync(join(cwd, 'kb/confidential/nested'), { recursive: true });
  write('kb/confidential/nested/.hidden', 'never publish');
  write('kb/confidential/local-operations.md', 'never publish');
  git('add', 'kb');
  git('commit', '-qm', 'confidential documents without a rule');
  assert.match(run(2, 'prepare'), /缺少.*kb\/confidential\//);
  const before = readFileSync(join(cwd, rules), 'utf8');
  write(rules, before + '\n# partial\nkb/confidential/*.md');
  git('commit', '-qam', 'partial rule');
  assert.match(run(2, 'prepare'), /缺少.*kb\/confidential\//);
  write(rules, before + '\n# private documents\nkb/confidential/');
  git('commit', '-qam', 'complete rule');
  assert.match(run(0, 'prepare'), /没有变化/);
  write('kb/confidential/public-snapshot-scan.txt', '测试\tabsent');
  git('add', 'kb');
  git('commit', '-qm', 'private scan list');
  const { VIBENCH_SNAPSHOT_SCAN_FILE, ...defaults } = env;
  const result = spawnSync(process.execPath, [cli, 'prepare'], {
    cwd,
    env: { ...defaults, HOME: cwd },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /没有变化/);
});

test('标签只按网址推一个，已有的标签要写明原来在哪个提交才会移动', (t) => {
  const { cwd, env, git } = fixture(t);
  const [first, second] = ['一', '二'].map((message) =>
    git('commit-tree', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', '-m', message),
  );
  git('init', '-q', '--bare', env.VIBENCH_PUBLIC_REPO_URL);
  git('tag', 'v0.9.0', first);
  const tree = resolve(import.meta.dirname, '../public-snapshot/tree.ts');
  const push = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `(await import(${JSON.stringify(tree)})).pushTag(...process.argv.slice(1))`,
        ...args,
      ],
      { cwd, env, encoding: 'utf8' },
    );
  const tags = () => git('ls-remote', '--tags', env.VIBENCH_PUBLIC_REPO_URL);
  const pushed = push('v1.0.0', first);
  assert.equal(pushed.status, 0, pushed.stderr);
  assert.equal(tags(), first + '\trefs/tags/v1.0.0', '本地别的标签不带出去');
  assert.notEqual(push('v1.0.0', second).status, 0, '没说要移动');
  assert.notEqual(push('v1.0.0', second, second).status, 0, '说错了原来的位置');
  assert.equal(tags(), first + '\trefs/tags/v1.0.0');
  assert.equal(push('v1.0.0', second, first).status, 0);
  assert.equal(tags(), second + '\trefs/tags/v1.0.0');
});

/** 一个公开快照，加一个改了 files 的私有提交。返回对这个提交运行 prepare 的函数。 */
function changedSince(f: ReturnType<typeof fixture>, before: string, files: Record<string, string>) {
  const { cwd, env, write, git } = f;
  const put = (path: string, body: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    write(path, body);
    git('add', path);
  };
  put('README.md', 'base\n');
  for (const path of Object.keys(files)) put(path, before);
  git('commit', '-qm', 'base');
  const root = git('commit-tree', 'HEAD^{tree}', '-m', 'Snapshot-Of: ' + git('rev-parse', 'HEAD'));
  git('init', '--bare', '-q', '-b', 'master', 'public.git');
  git('push', '-q', env.VIBENCH_PUBLIC_REPO_URL, root + ':refs/heads/master');
  put(rules, '# self\n' + rules + hideLists + '\n');
  put(lists.places, ['README.md', ...Object.keys(files)].map((path) => path + ' x\n').join(''));
  put(lists.reviewed, '');
  put('README.md', 'updated\n');
  for (const [path, body] of Object.entries(files)) put(path, body);
  write('scan', '测试\tabsent\n');
  git('commit', '-qm', 'change');
  return (status: number, path = env.PATH) => {
    const result = spawnSync(process.execPath, [cli, 'prepare'], {
      cwd,
      env: { ...env, PATH: path },
      encoding: 'utf8',
    });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result.stdout + result.stderr;
  };
}

test('没登记的目录停下并逐个列出，登记或排除之后才能准备', (t) => {
  const f = fixture(t);
  const prepare = changedSince(f, '', { 'apps/a.ts': 'a\n' });
  const commit = (path: string, body: string) => {
    mkdirSync(dirname(join(f.cwd, path)), { recursive: true });
    f.write(path, body);
    f.git('add', path);
    f.git('commit', '-qm', path);
  };
  prepare(0);
  commit('apps-new/deep/a.ts', 'new\n');
  commit('drafts/b.md', 'draft\n');
  const stopped = prepare(1);
  assert.match(stopped, /^- apps-new\/deep\/a\.ts\n- drafts\/b\.md$/m);
  assert.match(stopped, /include\.txt.*exclude\.txt/);
  const dir = join(f.cwd, stopped.match(/tmp\/[^\s]+\/report.md/)![0], '..');
  assert.doesNotMatch(readFileSync(join(dir, 'code.diff'), 'utf8'), /apps-new/, '没登记的内容不进公开树');
  f.write(
    join(dir, 'message.txt').slice(f.cwd.length + 1),
    readFileSync(join(dir, 'message.txt'), 'utf8').replace('待写', 'one'),
  );
  const args = ['publish', '--rev', 'master', '--message', join(dir, 'message.txt'), '--confirm', dir.slice(-12)];
  const refused = spawnSync(process.execPath, [cli, ...args], { cwd: f.cwd, env: f.env, encoding: 'utf8' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /apps-new\/deep\/a\.ts/);
  assert.equal(f.git('--git-dir=public.git', 'rev-list', '--count', 'master'), '1');
  commit(lists.places, f.git('show', 'HEAD:' + lists.places) + '\napps-new/ x\n');
  commit(rules, f.git('show', 'HEAD:' + rules) + '\n# drafts\ndrafts/\n');
  prepare(0);
});

test('方案公开的是批准的那一版，之后的改动和没批准的留在私有仓库，README 的链接要打得开', (t) => {
  const f = fixture(t);
  const [plan, draft] = ['kb/plans/a.md', 'kb/plans/b.md'];
  const prepare = changedSince(f, '', { [plan]: 'approved\n', [draft]: 'draft\n' });
  const blob = f.git('rev-parse', 'HEAD:' + plan);
  f.write(lists.places, 'README.md x\n');
  f.write(lists.reviewed, `${blob} ${plan}\n`);
  f.write(plan, 'later\n');
  f.git('commit', '-qam', 'edited since');
  const output = prepare(0);
  const tree = output.match(/[a-f0-9]{40}/)![0];
  assert.equal(f.git('ls-tree', '-r', '--name-only', tree), 'README.md\n' + plan);
  assert.equal(f.git('show', tree + ':' + plan), 'approved');
  f.write('README.md', `[a](${plan}) [b](${draft})\n`);
  f.git('commit', '-qam', 'links');
  assert.match(prepare(1), /README\.md 的链接.*kb\/plans\/b\.md$/m);
  f.write(lists.reviewed, `${'0'.repeat(40)} ${plan}\n`);
  f.git('commit', '-qam', 'an object nobody has');
  assert.match(prepare(2), /找不到了.*kb\/plans\/a\.md/);
});

test('gitleaks 使用当前工作区的 .gitleaks.toml，而不是源提交树里的', (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.cwd, 'gitleaks'),
    `#!/bin/sh
config=""
report=""
while [ $# -gt 0 ]; do
  case "$1" in
    --config) config="$2"; shift 2 ;;
    --report-path) report="$2"; shift 2 ;;
    *) shift ;;
  esac
done
test -n "$config" || exit 2
grep -q '^# allow README$' "$config" && exit 0
echo '[{"File":"README.md","RuleID":"example","StartLine":1}]' > "$report"
exit 10
`,
    { mode: 0o700 },
  );
  const allow = '# allow README\n';
  const prepare = changedSince(f, '', { '.gitleaks.toml': '# nothing\n' });
  prepare(1);
  // 没提交的登记也算，源提交不用变。
  f.write('.gitleaks.toml', allow);
  prepare(0);
  // 源提交里登记了，工作区没有，就不算。
  f.git('commit', '-qam', 'registered in the commit');
  f.write('.gitleaks.toml', '# nothing\n');
  prepare(1);
  // 缺文件时 gitleaks 会自己去用扫描目录里的那份，所以直接停下。
  rmSync(join(f.cwd, '.gitleaks.toml'));
  assert.match(prepare(2), /缺少 \.gitleaks\.toml/);
});

const root = resolve(import.meta.dirname, '../..');
const allowed = [
  ...readFileSync(join(root, '.gitleaks.toml'), 'utf8').matchAll(
    /^\[\[allowlists\]\]\ndescription = ".+"\ntargetRules = \["(.+)"\]\ncondition = "AND"\npaths = \['''\^(.+)\$'''\]\nregexes = \['''\^(.+)\$'''\]$/gm,
  ),
].map(([, rule, path, value]) => ({ rule, path: path.replaceAll('\\.', '.'), value: value.replaceAll('\\.', '.') }));

test('误报登记每条都限定规则、完整路径和原值，原来的八处都在', () => {
  const text = readFileSync(join(root, '.gitleaks.toml'), 'utf8');
  assert.equal(allowed.length, text.split('[[allowlists]]').length - 1, '有一条没按固定写法写全');
  for (const { path, value } of allowed) {
    assert.match(path + value, /^[\w./=-]+$/, '不写通配');
    assert.ok(readFileSync(join(root, path), 'utf8').includes(value), path + ' 里已经没有这个值，删掉这条登记');
  }
  assert.deepEqual(
    allowed.map(({ path }) => path),
    [
      'apps/dispatcher/test/session-env.test.ts',
      'deploy/test/hosted.test.ts',
      'apps/dispatcher/test/dispatcher.test.ts',
      'landing-design/publish/test/access-sync.json',
      'apps/relay/test/network.test.ts',
      'apps/cli/test/admin/config.test.ts',
      'apps/web/test/traffic-recorder.test.ts',
      'apps/web/src/lib/coordinator-annotations.ts',
    ],
  );
});

const installed = spawnSync('gitleaks', ['version']).status === 0;
const real = { skip: installed ? false : '这台机器没装 gitleaks' };

test('真实 gitleaks：加行后登记照样有效，换值、换文件、命中别的规则都拦', real, (t) => {
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'leaks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, body: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  };
  // 运行时拼出来，这个文件自己不含会被扫到的字面值。
  const token = 'ghp_' + Array.from({ length: 36 }, (_, i) => ((i * 7 + 3) % 36).toString(36)).join('');
  const expected: string[] = [];
  for (const { rule, path, value } of allowed) {
    const body = readFileSync(join(root, path), 'utf8');
    const at = Math.floor(value.length / 2);
    const other = value.slice(0, at) + (value[at] === '7' ? '8' : '7') + value.slice(at + 1);
    write('same/' + path, '\n' + body);
    write('value/' + path, body.replaceAll(value, other));
    write('longer/' + path, body.replaceAll(value, 'x' + value));
    write('file/moved/' + path, body);
    write('rule/' + path, body + '\n' + token + '\n');
    expected.push(`value ${rule} ${path}`, `longer ${rule} ${path}`, `file ${rule} moved/${path}`);
    expected.push(`rule github-pat ${path}`);
  }
  const found = ['same', 'value', 'longer', 'file', 'rule'].flatMap((name) => {
    const report = join(dir, name + '.json');
    const args = ['dir', '--no-banner', '--config', join(root, '.gitleaks.toml'), '--report-path', report, '.'];
    const result = spawnSync('gitleaks', args, { cwd: join(dir, name), encoding: 'utf8' });
    assert.ok(result.status === 0 || result.status === 1, result.stderr);
    const findings: { RuleID: string; File: string }[] = JSON.parse(readFileSync(report, 'utf8'));
    return [...new Set(findings.map((finding) => `${name} ${finding.RuleID} ${finding.File}`))];
  });
  assert.deepEqual(found.sort(), expected.sort());
});

test(
  '真实 gitleaks：被忽略的测试文件在命中行之前加一行，prepare 仍通过；源提交里的 .gitleaksignore 不算',
  real,
  (t) => {
    const { path, value } = allowed[0];
    const body = readFileSync(join(root, path), 'utf8');
    const line = body.slice(0, body.indexOf(value)).split('\n').length;
    const changed = 'const added = 1;\n' + body.replace(value, value.replace('q3', 'q4'));
    const f = fixture(t);
    const prepare = changedSince(f, body, {
      [path]: 'const added = 1;\n' + body,
      '.gitleaksignore': `${path}:generic-api-key:${line + 1}\n`,
    });
    f.write('.gitleaks.toml', readFileSync(join(root, '.gitleaks.toml'), 'utf8'));
    prepare(0, process.env.PATH);
    f.write(path, changed);
    f.git('commit', '-qam', 'another value');
    const output = prepare(1, process.env.PATH);
    const report = readFileSync(join(f.cwd, output.match(/tmp\/[^\s]+\/report.md/)![0]), 'utf8');
    assert.ok(report.includes(`generic-api-key ${path}:${line + 1}`), report);
  },
);
