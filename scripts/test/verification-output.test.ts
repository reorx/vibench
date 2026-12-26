import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alsoRun } from '../test-run.ts';
import { readCommits, summarizeCommits } from '../verified.ts';

function repo(t: { after: (fn: () => void) => void }) {
  // Outside the checkout: old tmp/ folders get archived to an exFAT disk, where macOS adds ._ files that `git add .` commits.
  const root = mkdtempSync(join(tmpdir(), 'vibench-verification-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(root, 'README.md'), 'base'); git('add', '.'); git('commit', '-qm', 'docs');
  return { root, git };
}
function run(root: string, extra: string[] = ['--changed']) {
  return spawnSync(process.execPath, [new URL('./fixtures/fake-run.ts', import.meta.url).pathname], {
    encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, FAKE_PLAN: JSON.stringify({ command: 'unit', root, extra }), VIBENCH_TEST_QUIET: '', VIBENCH_TEST_VERBOSE: '' },
  });
}

test('changed script run prints R2 after results and a successful stamp; failure retains checklist without stamp', (t) => {
  const { root } = repo(t);
  mkdirSync(join(root, 'scripts/test'), { recursive: true });
  const file = join(root, 'scripts/test/example.test.ts');
  writeFileSync(file, "import { test } from 'node:test'; test('ok', () => {});");
  const passed = run(root);
  assert.equal(passed.status, 0, passed.stderr + passed.stdout);
  assert.match(passed.stdout, /R2.*未跟踪的源文件/);
  assert.ok(passed.stdout.indexOf('改动核对清单') > passed.stdout.indexOf('════'));
  assert.match(passed.stdout, /提交说明带上：Verified: unit/);
  writeFileSync(file, "import { test } from 'node:test'; test('fails', () => { throw Error('expected'); });");
  const failed = run(root);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /R2/);
  assert.doesNotMatch(failed.stdout, /提交说明带上/);
});

test('postmortems of the changed files follow the checklist; one whose file is gone is told even when only documents changed', (t) => {
  const { root, git } = repo(t);
  mkdirSync(join(root, 'scripts/test'), { recursive: true });
  mkdirSync(join(root, 'kb/notes'), { recursive: true });
  const file = join(root, 'scripts/test/example.test.ts');
  const passing = "import { test } from 'node:test'; test('ok', () => {});";
  writeFileSync(file, passing);
  writeFileSync(join(root, 'kb/notes/a.md'), '---\ncreated: 2026-12-24\npaths:\n  - scripts/test/example.test.ts\n---\n\n# It stopped\n');
  git('add', '.'); git('commit', '-qm', 'note');
  writeFileSync(file, `${passing}\n`);
  const related = run(root).stdout;
  assert.match(related, /没有命中\n这些文件以前的复盘：\n {2}复盘 · It stopped — kb\/notes\/a\.md\n.*要不要写复盘：kb\/docs\/reliability-checklist\.md/);
  assert.doesNotMatch(related, /对不上/);
  git('mv', 'scripts/test/example.test.ts', 'scripts/test/renamed.test.ts');
  const renamed = run(root).stdout;
  assert.match(renamed, /对不上的路径.*\n {2}kb\/notes\/a\.md：scripts\/test\/example\.test\.ts\n/);
  git('add', '.'); git('commit', '-qm', 'rename');
  writeFileSync(join(root, 'README.md'), 'changed');
  const docs = run(root).stdout;
  assert.match(docs, /对不上的路径/);
  assert.doesNotMatch(docs, /核对清单/);
});

test('the end says which other root commands the changed paths call for, and nothing when they call for none', (t) => {
  const { root } = repo(t);
  const change = (path: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), '');
  };
  change('apps/server/src/domain/x.ts');
  change('deploy/README.md');
  change('kb/x.md');
  assert.deepEqual(alsoRun(root, 'HEAD'), []);
  // Told although this change has no unit tests to run.
  change('deploy/release/x.ts');
  const deploy = run(root);
  assert.equal(deploy.status, 0, deploy.stderr);
  assert.match(deploy.stdout, /这次改动另外要跑[^\n]*：\n {2}pnpm test:deploy[^\n]*deploy\/release\/x\.ts/);
  assert.doesNotMatch(deploy.stdout, /test:stories|test:hosted/);
  change('apps/web/src/features/x/Panel.tsx');
  change('apps/relay/src/x.ts');
  const lines = alsoRun(root, 'HEAD').join('\n');
  assert.match(lines, /pnpm test:stories.*apps\/web\/src\/features\/x\/Panel\.tsx/);
  assert.match(lines, /pnpm test:hosted --changed.*apps\/relay\/src\/x\.ts/);
  assert.match(lines, /pnpm test:deploy/);
  assert.deepEqual(alsoRun(root, 'not-a-commit'), []);
});

test('docs-only runs no checks or stamp; invalid base warns without changing success', (t) => {
  const { root } = repo(t);
  writeFileSync(join(root, 'README.md'), 'changed');
  const docs = run(root);
  assert.equal(docs.status, 0);
  assert.doesNotMatch(docs.stdout, /核对清单|Verified:/);
  // Non-git root with injected cheap steps exercises the advisory failure boundary directly.
  const script = new URL('../test-run.ts', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { printChecklist } from ${JSON.stringify(script)}; printChecklist(${JSON.stringify(root)}, 'bad-base', console.log);`], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim().split('\n').length, 1);
  assert.match(result.stdout, /清单提示不可用/);
});

test('real git history: root docs exempt, body examples ignored, trailers and revision ranges honored', (t) => {
  const { root, git } = repo(t);
  writeFileSync(join(root, 'code.ts'), 'one'); git('add', '.');
  git('commit', '-qm', 'body example\n\nVerified: unit\n\nThis is not a trailer.');
  const missing = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'code.ts'), 'two'); git('add', '.');
  git('commit', '-qm', 'verified\n\nVerified: unit, manual');
  const result = summarizeCommits(readCommits(root));
  assert.deepEqual(result.missing.map((c) => c.hash), [missing]);
  assert.equal(result.eligible, 2);
  assert.equal(result.counts.unit, 1);
  assert.equal(readCommits(root, 'HEAD~1..HEAD').length, 1);
});
