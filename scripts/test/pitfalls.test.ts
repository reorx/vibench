// None of these read kb/notes/: the public repository does not have it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, type TestContext, test } from 'node:test';
import { fc } from '../../packages/connection/test/support/property.ts';
import {
  checksOf,
  main,
  matchNotes,
  missingPaths,
  type PitfallNote,
  pitfallHint,
  pitfallNotes,
  readNote,
} from '../pitfalls.ts';
import { matchChecklist, RULES } from '../reliability-checklist.ts';

const scripts = join(import.meta.dirname, '..');

const note = (paths: string[], { created = '2026-12-24', title = 'It stopped', lesson = 'Refuse' } = {}) =>
  [
    '---',
    `created: ${created}`,
    'paths:',
    ...paths.map((p) => `  - ${p}`),
    `lesson: ${lesson}`,
    '---',
    '',
    `# ${title}`,
    '',
    'Text',
  ].join('\n');

/** A file of each kind, and one postmortem. */
const DOC = `### R1 · 假 Server 和 e2e 的辅助代码没跟上 Server

- **触发**：x
- **核对**：
  1. First thing.
  2. Second thing.
- **来历**：y

### R11 · 发布和安装的脚本只对着替身验过

- **触发**：x
- **核对**：Run the real one.
- **来历**：y
`;
const CODE = {
  'kb/docs/reliability-checklist.md': DOC,
  'apps/server/src/http/app.ts': 'return c.json(result);\n',
  'apps/server/src/other.ts': 'export {};\n',
  'apps/cli/src/admin/recovery.ts': "run('launchctl');\n",
  'apps/cli/src/admin/plain.ts': 'export {};\n',
  'kb/notes/2026-12-24-stopped.md': note(['apps/cli/src/admin/recovery.ts']),
};

let template: string | undefined;
after(() => template && rmSync(template, { recursive: true, force: true }));

/** A repository of its own with CODE committed: a copy, as making one takes git five processes. */
function repo(t: TestContext) {
  const make = !template;
  template ??= mkdtempSync(join(tmpdir(), 'vibench-pitfalls-'));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd });
  const write = (root: string, path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  if (make) {
    git(template, 'init', '-q');
    git(template, 'config', 'user.name', 'test');
    git(template, 'config', 'user.email', 'test@example.invalid');
    for (const [path, text] of Object.entries(CODE)) write(template, path, text);
    git(template, 'add', '.');
    // Detached maintenance can remove .git/objects/maintenance.lock while cpSync walks the template.
    git(template, '-c', 'maintenance.auto=false', 'commit', '-qm', 'base');
  }
  const root = mkdtempSync(join(tmpdir(), 'vibench-pitfalls-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(template, root, { recursive: true });
  return { root, git: git.bind(null, root), write: write.bind(null, root) };
}

const found = (name: string, paths: string[], created = '2026-12-24'): PitfallNote => ({
  file: `kb/notes/${name}.md`,
  title: name,
  created,
  lesson: '',
  paths,
});

/** The command as the root's package.json runs it, on another repository. */
function pitfalls(t: TestContext, root: string, args: string[], from = root) {
  const log = t.mock.method(console, 'log', () => {});
  const status = main(args, { root, from });
  const out = log.mock.calls.map((call) => `${call.arguments[0]}\n`).join('');
  log.mock.restore();
  return { status, out };
}

// ---- notes ----

test('a note is read by its paths and its lesson, whichever way YAML lets them be written', () => {
  const text = `---
created: 2026-12-24
tags:
  - postmortem
paths:
  - apps/cli/src/admin/recovery.ts
  - "apps/e2e/upgrade-walk/"
lesson: 'It''s lost: one process further (#191)'
status: used
---

# The drill stopped the real one

# Not this one
`;
  assert.deepEqual(readNote('kb/notes/a.md', text), {
    file: 'kb/notes/a.md',
    title: 'The drill stopped the real one',
    created: '2026-12-24',
    lesson: "It's lost: one process further (#191)",
    paths: ['apps/cli/src/admin/recovery.ts', 'apps/e2e/upgrade-walk/'],
  });
  assert.deepEqual(readNote('a.md', '---\npaths: [a.ts, "b/"]\n---\n# T')?.paths, ['a.ts', 'b/']);
  assert.deepEqual(readNote('a.md', '---\npaths:\n- a.ts\n---\n# T')?.paths, ['a.ts']);
});

test('a note without paths is not one to look up', () => {
  for (const text of [
    '# T',
    '---\ncreated: 2026-12-24\nlesson: x\n---\n# T',
    '---\npaths:\nlesson: x\n---\n# T',
    '---\npaths: []\n---\n# T',
    '# T\n\n---\npaths:\n  - a.ts\n---\n',
  ])
    assert.equal(readNote('a.md', text), null, text);
});

test('any paths and lesson come back as they were written', () => {
  const words = fc.constantFrom(
    ':',
    ': ',
    '#',
    ' # ',
    '"',
    "'",
    '\\',
    '-',
    '[',
    ']',
    ',',
    '假的',
    'launchctl',
    'a',
    ' ',
  );
  const line = fc
    .array(words, { minLength: 1, maxLength: 12 })
    .map((parts) => parts.join('').trim())
    .filter(Boolean);
  const path = fc
    .array(fc.constantFrom('apps', 'cli', 'src', '中文 名', '[id]', 'a - b', 'a.ts', "it's"), { minLength: 1, maxLength: 4 })
    .chain((parts) => fc.constantFrom(parts.join('/'), `${parts.join('/')}/`));
  const written = (value: string, style: string) => {
    if (style === 'double') return `"${value.replace(/["\\]/g, '\\$&')}"`;
    // A plain value cannot start with a quote in YAML either.
    if (style === 'single' || /^['"[]/.test(value)) return `'${value.replaceAll("'", "''")}'`;
    return value;
  };
  const style = fc.constantFrom('plain', 'single', 'double');
  fc.assert(
    fc.property(fc.array(fc.tuple(path, style), { minLength: 1, maxLength: 5 }), line, style, (paths, lesson, how) => {
      const text = [
        '---',
        'created: 2026-12-24',
        'paths:',
        ...paths.map(([p, s]) => `  - ${written(p, s)}`),
        `lesson: ${written(lesson, how)}`,
        '---',
        '# T',
      ].join('\n');
      const read = readNote('a.md', text);
      assert.deepEqual(
        read?.paths,
        paths.map(([p]) => p),
      );
      assert.equal(read?.lesson, lesson);
    }),
  );
});

test('notes for the file itself come first, then the deepest directory, then the newest', () => {
  const notes = [
    found('shallow', ['apps/']),
    found('old-file', ['apps/cli/src/a.ts'], '2026-11-01'),
    found('deep', ['apps/cli/src/']),
    found('new-file', ['kb/x.md', 'apps/', 'apps/cli/src/a.ts'], '2026-12-01'),
    found('elsewhere', ['apps/web/']),
  ];
  assert.deepEqual(
    matchNotes(notes, ['apps/cli/src/b.ts', 'apps/cli/src/a.ts']).map((m) => [m.note.title, m.path]),
    [
      ['new-file', 'apps/cli/src/a.ts'],
      ['old-file', 'apps/cli/src/a.ts'],
      ['deep', 'apps/cli/src/b.ts'],
      ['shallow', 'apps/cli/src/b.ts'],
    ],
  );
  assert.deepEqual(matchNotes(notes, []), []);
});

test('a directory covers every file in it and none next to it that starts with the same letters', () => {
  const part = fc.constantFrom('apps', 'cli', 'client', 'src', 'a.ts', '中文');
  const parts = (min: number) => fc.array(part, { minLength: min, maxLength: 4 }).map((p) => p.join('/'));
  fc.assert(
    fc.property(parts(1), parts(1), part, (dir, rest, more) => {
      const notes = [found('n', [`${dir}/`])];
      assert.equal(matchNotes(notes, [`${dir}/${rest}`]).length, 1);
      assert.equal(matchNotes(notes, [`${dir}${more}/${rest}`]).length, 0);
      assert.equal(matchNotes([found('n', [dir])], [`${dir}/${rest}`]).length, 0);
    }),
  );
});

test('a path that is gone, or that can never match as written, is told with its note', (t) => {
  const { root, git, write } = repo(t);
  write('apps/new.ts', '');
  git('mv', 'apps/cli/src/admin/plain.ts', 'apps/renamed.ts');
  renameSync(join(root, 'apps/server/src/other.ts'), join(root, 'apps/moved.ts'));
  const right = found('right', ['apps/cli/src/admin/recovery.ts', 'apps/cli/', 'apps/new.ts', 'apps/moved.ts']);
  const gone = ['apps/cli/src/admin/plain.ts', 'apps/server/src/other.ts', 'apps/gone/', 'apps/cli', './apps/new.ts'];
  assert.deepEqual(
    missingPaths(root, [right, found('wrong', gone)]).map((m) => [m.note.title, m.path]),
    gone.map((path) => ['wrong', path]),
  );
});

test('only the notes at the top of kb/notes count, and a repository without the folder has none', (t) => {
  const { root, write } = repo(t);
  rmSync(join(root, 'kb/notes'), { recursive: true });
  assert.deepEqual(pitfallNotes(root), []);
  write('kb/notes/a.md', note(['apps/a.ts']));
  write('kb/notes/b.md', '# No paths');
  write('kb/notes/c.txt', note(['apps/a.ts']));
  write('kb/notes/old/d.md', note(['apps/a.ts']));
  assert.deepEqual(
    pitfallNotes(root).map((n) => n.file),
    ['kb/notes/a.md'],
  );
});

// ---- the checklist ----

test('the document has something to check for every rule', () => {
  const checks = checksOf(readFileSync(join(scripts, '../kb/docs/reliability-checklist.md'), 'utf8'));
  assert.deepEqual(
    Object.keys(checks),
    RULES.map((r) => r.id),
  );
  for (const [id, text] of Object.entries(checks)) {
    assert.ok(text.length > 10, id);
    assert.doesNotMatch(text, /\*\*(?:触发|核对|来历)\*\*/, id);
  }
});

test('before a change R1 does not ask for the companions and R2 is never there', () => {
  const path = 'apps/server/src/http/app.ts';
  const change = {
    paths: [path, 'apps/e2e/src/api.ts', 'scripts/new.ts'],
    addedLines: { [path]: ['return c.json(result);'] },
    untracked: ['scripts/new.ts'],
  };
  assert.deepEqual(
    matchChecklist(change, { before: true }).map((m) => [m.id, m.path]),
    [['R1', path]],
  );
  assert.deepEqual(
    matchChecklist(change).map((m) => [m.id, m.path]),
    [['R2', 'scripts/new.ts']],
  );
});

// ---- the command ----

test('a file shows its postmortems first, then the text of what to check, each with the file it is for', (t) => {
  const { root } = repo(t);
  const expected = `改 apps/cli/src/admin/ 之前，看这 2 条：

复盘 · It stopped
  Refuse
  因为 apps/cli/src/admin/recovery.ts。全文 kb/notes/2026-12-24-stopped.md

R11 · 发布和安装的脚本只对着替身验过
  Run the real one.
  因为 apps/cli/src/admin/recovery.ts
`;
  assert.deepEqual(pitfalls(t, root, ['apps/cli/src/admin/']), { status: 0, out: expected });
  // The same from inside the package, with the path from there or from the root.
  const inside = join(root, 'apps/cli');
  assert.equal(pitfalls(t, root, ['src/admin'], inside).out, expected);
  assert.equal(pitfalls(t, root, ['apps/cli/src/admin'], inside).out, expected);
  assert.equal(pitfalls(t, root, [join(inside, 'src/admin')]).out, expected);
  assert.match(pitfalls(t, root, ['apps/server/src/http/app.ts']).out, /R1 · .*\n {2}1\. First thing\.\n {2}2\. Second/);
});

test('no pitfalls is one line, for a file, a directory and no change at all', (t) => {
  const { root } = repo(t);
  for (const args of [['apps/server/src/other.ts'], ['apps/cli/src/admin/plain.ts'], ['kb/docs/'], []])
    assert.deepEqual(pitfalls(t, root, args), { status: 0, out: '没有相关的老坑\n' }, String(args));
});

test('a file that is not there is looked up by its path and its directory, and told', (t) => {
  const { root, write } = repo(t);
  write('kb/notes/2026-12-25-dir.md', note(['apps/cli/src/admin/'], { title: 'Whole directory' }));
  const { status, out } = pitfalls(t, root, ['src/admin/new.ts'], join(root, 'apps/cli'));
  assert.equal(status, 0);
  assert.match(out, /还没有 apps\/cli\/src\/admin\/new\.ts 这个文件/);
  assert.match(out, /复盘 · Whole directory/);
  assert.doesNotMatch(out, /It stopped/);
  assert.match(pitfalls(t, root, ['deploy/install.sh']).out, /还没有 deploy\/install\.sh[\s\S]*R11/);
  assert.match(pitfalls(t, root, ['apps/nowhere/x.ts']).out, /还没有 .*\n没有相关的老坑\n$/);
});

test('files that are not tracked yet count, in a directory and by name', (t) => {
  const { root, write } = repo(t);
  write('apps/server/src/fresh/[id] x.ts', "run('launchctl');\n");
  for (const arg of ['apps/server/src/fresh', 'apps/server/src/fresh/[id] x.ts']) {
    const { out } = pitfalls(t, root, [arg]);
    assert.match(out, /R11[\s\S]*因为 apps\/server\/src\/fresh\/\[id\] x\.ts/);
    assert.doesNotMatch(out, /还没有/);
  }
});

test('three postmortems in full, the names of the others', (t) => {
  const { root, write } = repo(t);
  for (const day of ['01', '02', '03', '04'])
    write(`kb/notes/n${day}.md`, note(['apps/server/'], { created: `2026-12-${day}`, title: day }));
  const { out } = pitfalls(t, root, ['apps/server/src/other.ts']);
  assert.deepEqual(
    [...out.matchAll(/^复盘 · (.+)$/gm)].map((m) => m[1]),
    ['04', '03', '02'],
  );
  assert.match(out, /看这 3 条/);
  assert.match(out, /另有 1 篇：kb\/notes\/n01\.md/);
});

test('without arguments the lookup is by the changes that are not committed', (t) => {
  const { root, write } = repo(t);
  // The file had a c.json before: only what the change adds counts.
  write('apps/server/src/http/app.ts', `${CODE['apps/server/src/http/app.ts']}const label = 1;\n`);
  assert.equal(pitfalls(t, root, []).out, '没有相关的老坑\n');
  write('apps/server/src/http/new.ts', 'return c.json(1);\n');
  assert.match(
    pitfalls(t, root, []).out,
    /按还没提交的改动，看这 1 条：\n\nR1 · [\s\S]*因为 apps\/server\/src\/http\/new\.ts\n$/,
  );
});

test('a path outside the repository and an option are not looked up in silence', (t) => {
  const { root } = repo(t);
  const { status, out } = pitfalls(t, root, ['/elsewhere/apps/a.ts']);
  assert.equal(status, 0);
  assert.match(out, /\/elsewhere\/apps\/a\.ts 不在/);
  const usage = pitfalls(t, root, ['--help']);
  assert.equal(usage.status, 2);
  assert.match(usage.out, /用法/);
});

// ---- the hint after a package's tests ----

const lock = (root: string, env: Record<string, string> = {}, exit = 0) => {
  const cwd = join(root, 'apps/cli');
  mkdirSync(cwd, { recursive: true });
  const result = spawnSync(
    process.execPath,
    [join(scripts, 'test-lock.ts'), process.execPath, '-e', `process.exit(${exit})`, '--'],
    {
      cwd,
      encoding: 'utf8',
      // Unlocked: the test itself must not wait for a slot.
      env: { ...process.env, npm_lifecycle_event: 'test', VIBENCH_TEST_LOCKED: '', VIBENCH_TEST_UNLOCKED: '1', ...env },
    },
  );
  return { status: result.status, err: result.stderr };
};

test('a package test ends with the pitfalls of what is not committed, whether it passed or failed', (t) => {
  const { root, write } = repo(t);
  write('apps/cli/src/admin/recovery.ts', `${CODE['apps/cli/src/admin/recovery.ts']}run('launchctl');\n`);
  write('apps/cli/src/admin/plain.ts', "run('sqlite3');\n");
  for (const exit of [0, 3]) {
    const { status, err } = lock(root, {}, exit);
    assert.equal(status, exit);
    assert.match(
      err,
      /运行 \d+\.\d{3}s\n老坑（按还没提交的改动）：\n {2}复盘 · It stopped — kb\/notes\/2026-12-24-stopped\.md\n {2}R11 · .* — apps\/cli\/src\/admin\/plain\.ts\n要核对什么：pnpm -w pitfalls apps\/cli\/src\/admin\/recovery\.ts apps\/cli\/src\/admin\/plain\.ts\n$/,
    );
  }
  assert.doesNotMatch(lock(root, { VIBENCH_TEST_LOCKED: '1' }).err, /老坑/);
  assert.doesNotMatch(lock(root, { npm_lifecycle_event: 'e2e' }).err, /老坑/);
});

test('nothing is added to a package test without a hit or outside a repository, and the result stands', (t) => {
  const { root, write } = repo(t);
  write('apps/server/src/other.ts', 'export const a = 1;\n');
  const bare = mkdtempSync(join(tmpdir(), 'vibench-pitfalls-bare-'));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  for (const dir of [root, bare])
    for (const exit of [0, 3]) {
      const { status, err } = lock(dir, {}, exit);
      assert.equal(status, exit);
      assert.match(err, /运行 \d+\.\d{3}s\n$/);
    }
});

test('the hint names the files that hit, quoted for the shell, and leaves them out when they are too many', (t) => {
  const { root, write } = repo(t);
  write('deploy/a b.sh', '');
  assert.match(pitfallHint(root), /\n要核对什么：pnpm -w pitfalls 'deploy\/a b\.sh'$/);
  for (const [path, line] of [
    ['apps/web/src/features/workbench/A.tsx', "import '../lib/delivery';"],
    ['apps/web/src/lib/attention.ts', ''],
    ['apps/web/src/lib/size.ts', 'new ResizeObserver(f);'],
    ['apps/dispatcher/src/a.ts', 'spawn(x);'],
    ['packages/sessions/src/idle.ts', ''],
  ])
    write(path!, `${line}\n`);
  const lines = pitfallHint(root).split('\n');
  assert.ok(lines.length > 7);
  assert.equal(lines.at(-1), '要核对什么：pnpm -w pitfalls');
  assert.ok(!lines.some((line) => line.includes('R2 ')));
});
