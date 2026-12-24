// `pnpm release review-plans` on a repository with real git.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { scratch, write } from './release-fixture.ts';

const cli = resolve(import.meta.dirname, '../release/cli.ts');
const lists = 'scripts/public-snapshot/';

function repository(t: { after(fn: () => void): void }) {
  const cwd = scratch(t, 'review-plans-');
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-qb', 'master');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  const commit = (date: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) write(cwd, path, text);
    git('add', '-A');
    const env = { ...process.env, GIT_COMMITTER_DATE: date + 'T12:00:00Z', GIT_AUTHOR_DATE: date + 'T12:00:00Z' };
    execFileSync('git', ['commit', '-qm', date], { cwd, env });
  };
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'review-plans', ...args], { cwd, encoding: 'utf8' });
  const approved = () => readFileSync(join(cwd, lists + 'reviewed.txt'), 'utf8');
  commit('2026-12-01', {
    [lists + 'exclude.txt']: `# self\n${lists}exclude.txt\n# mine\nkb/notes/private.md\n`,
    [lists + 'include.txt']: `${lists} x\nkb/docs/ x\n`,
    [lists + 'reviewed.txt']: '# approved\n',
    'kb/notes/private.md': '# 只给自己看\n',
    'kb/docs/a.md': '# 说明\n',
    'kb/plans/one/index.md': '---\ntags: [x]\n---\n\n# 第一份方案\n',
    'kb/plans/one/mockups/a.html': '<title>原型</title>',
    'kb/notes/b.md': '# 笔记\n',
  });
  return { cwd, git, commit, run, approved };
}

test('按方案归组列出没批准过的和批准后改过的，批准的是当时那一版', (t) => {
  const { git, commit, run, approved } = repository(t);
  const first = run().stdout;
  assert.match(first, /有 2 份/);
  assert.match(first, /^- kb\/plans\/one\/「第一份方案」：没批准过 2 个文件，最后改动 2026-12-01$/m);
  assert.match(first, /^- kb\/notes\/b\.md「笔记」：没批准过 1 个文件/m);
  assert.doesNotMatch(first, /private|只给自己看|kb\/docs/);

  const done = run('--approve', 'kb/plans/one', 'kb/notes/b.md');
  assert.equal(done.status, 0, done.stderr);
  const blob = git('rev-parse', 'HEAD:kb/plans/one/index.md');
  assert.equal(
    approved(),
    ['# approved', ...['kb/notes/b.md', 'kb/plans/one/index.md', 'kb/plans/one/mockups/a.html'].map((path) => git('rev-parse', 'HEAD:' + path) + ' ' + path), ''].join('\n'),
  );
  commit('2026-12-08', { 'kb/plans/one/index.md': '# 改过的方案\n', 'kb/plans/two.md': '# 第二份\n' });
  const second = run().stdout;
  assert.match(second, /上次改批准名单是 2026-12-08.*有 2 份/);
  assert.match(second, /^- kb\/plans\/one\/「改过的方案」：批准后改过 1 个文件/m);
  assert.match(second, /two\.md/);
  assert.ok(approved().includes(blob), '改了文件不改批准的版本');

  git('rm', '-q', 'kb/plans/one/mockups/a.html');
  commit('2026-12-09', { 'kb/notes/c.md': 'no title\n' });
  run('--approve', 'kb/plans/one/');
  assert.ok(!approved().includes('a.html') && approved().includes(git('rev-parse', 'HEAD:kb/plans/one/index.md')));
  assert.ok(!approved().includes(blob));
  const since = run('--since', '2026-12-09').stdout;
  assert.match(since, /有 1 份/);
  assert.match(since, /^- kb\/notes\/c\.md：/m);
});

test('批准不了的不写进名单', (t) => {
  const { cwd, run, approved, commit } = repository(t);
  commit('2026-12-02', { 'kb/confidential/a.md': 'secret\n' });
  write(cwd, 'kb/notes/new.md', 'not committed');
  for (const [path, reason] of [
    ['kb/notes/private.md', /不公开.*private\.md/],
    ['kb/notes/new.md', /没有 kb\/notes\/new\.md，先提交/],
    ['kb/notes/', /一份方案或一个文件/],
    ['kb/docs/a.md', /一份方案或一个文件/],
    ['kb/confidential/a.md', /一份方案或一个文件/],
  ] as const) {
    const refused = run('--approve', 'kb/plans/one', path);
    assert.equal(refused.status, 1, path);
    assert.match(refused.stderr, reason);
  }
  assert.equal(approved(), '# approved\n');
  for (const bad of [['--approve'], ['kb/plans/one'], ['--since', 'yesterday'], ['--since', '2026-12-01', '--approve', 'x']])
    assert.notEqual(run(...bad).status, 0, bad.join(' '));
});
