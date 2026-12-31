import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fc } from '../../packages/connection/test/support/property.ts';
import {
  Code,
  inputsOf,
  type KeyParts,
  keyOf,
  packageDirs,
  passedBefore,
  passedStore,
  PassedStore,
  recordPassed,
  type Unit,
  unitKey,
} from '../test-passed.ts';
import { ROOT } from '../test-run.ts';

const DAY = 24 * 3600_000;
const unit = (name: string, command = 'test'): Unit => ({ name, command });

/** A repository whose apps/a depends on packages/b and, through it, on packages/c; apps/x on nothing. */
function repository(t: TestContext, more: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-passed-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const files = {
    '.gitignore': 'ignored/\n',
    'package.json': '{}',
    'apps/a/package.json': '{"name":"@x/a","dependencies":{"@x/b":"workspace:*"}}',
    'apps/a/src/a.ts': 'a',
    'packages/b/package.json': '{"name":"@x/b","devDependencies":{"@x/c":"workspace:*"}}',
    'packages/b/src/b.ts': 'b',
    'packages/c/package.json': '{"name":"@x/c"}',
    'packages/c/src/c.ts': 'c',
    'apps/x/package.json': '{"name":"@x/x"}',
    'apps/x/src/x.ts': 'x',
    'deploy/install.sh': 'install',
    'kb/x.md': 'x',
    ...more,
  };
  for (const [path, content] of Object.entries(files)) write(path, content);
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-qm', 'base');
  let now = Date.now();
  const store = new PassedStore(join(dir, 'ignored/passed'), '本机', () => now);
  const later = (ms: number) => (now += ms);
  const units = ['apps/a', 'packages/b', 'packages/c', 'apps/x', 'stories', 'deploy'].map((name) => unit(name));
  const pass = () => recordPassed(units, new Code(dir), store);
  /** The units that would run now. */
  const left = () => {
    const passed = passedBefore(units, new Code(dir), store);
    return units.map(({ name }) => name).filter((name) => !passed.has(name));
  };
  return { dir, git, write, store, later, units, pass, left };
}

test('a unit that passed is skipped until something it reads changes: itself, what it depends on, the root configuration', (t) => {
  const r = repository(t);
  assert.deepEqual(r.left(), ['apps/a', 'packages/b', 'packages/c', 'apps/x', 'stories', 'deploy']);
  r.pass();
  assert.deepEqual(r.left(), []);

  const changed = (path: string, content: string) => {
    r.write(path, content);
    const left = r.left();
    r.git('checkout', '-q', '--', '.');
    r.git('clean', '-fdq');
    assert.deepEqual(r.left(), [], 'as it was: passed again');
    return left;
  };
  assert.deepEqual(changed('packages/c/src/c.ts', 'C'), ['apps/a', 'packages/b', 'packages/c', 'stories', 'deploy']);
  assert.deepEqual(changed('apps/x/src/x.ts', 'X'), ['apps/x', 'stories', 'deploy']);
  assert.deepEqual(changed('apps/a/test/new.test.ts', ''), ['apps/a', 'stories', 'deploy'], 'an untracked file');
  assert.deepEqual(
    changed('package.json', '{ }'),
    r.units.map(({ name }) => name),
  );
  assert.deepEqual(changed('kb/x.md', 'y'), ['deploy']);

  // Committing changes nothing that the tests read.
  r.git('commit', '-q', '--allow-empty', '-m', 'later');
  assert.deepEqual(r.left(), []);
});

test('an edit of the same length in the second in which git last looked at the file is seen', (t) => {
  const r = repository(t);
  // What git compares, but for the length and whole seconds: the change time cannot be set.
  r.git('config', 'core.trustctime', 'false');
  const then = new Date(Date.UTC(2026, 0, 1));
  const file = join(r.dir, 'packages/c/src/c.ts');
  utimesSync(file, then, then);
  r.git('add', '-A');
  utimesSync(join(r.dir, '.git/index'), then, then);
  r.pass();
  r.write('packages/c/src/c.ts', 'C');
  utimesSync(file, then, then);
  assert.deepEqual(r.left(), ['apps/a', 'packages/b', 'packages/c', 'stories', 'deploy']);
});

test('another command, runtime switch or unit is another key', (t) => {
  const r = repository(t);
  const code = new Code(r.dir);
  const key = (u: Unit, env = {}) => unitKey(u, code, env);
  const shards = { VIBENCH_STORY_SHARDS: '3' };
  assert.notEqual(key(unit('stories')), key(unit('stories'), shards));
  assert.equal(key(unit('apps/a')), key(unit('apps/a'), shards));
  assert.equal(key(unit('hosted:web')), key(unit('hosted:web'), shards));
  assert.equal(key(unit('apps/a')), key(unit('apps/a'), { HOME: '/elsewhere', VIBENCH_TEST_FRESH: '1' }));
  const keys = [
    key(unit('apps/a')),
    key(unit('apps/a', 'pnpm --dir apps/a test test/one.test.ts')),
    key(unit('packages/b')),
    key(unit('apps/a'), { VIBENCH_REAL_CLAUDE: '1' }),
  ];
  assert.equal(new Set(keys).size, keys.length);
});

test("what a package reads outside itself counts, also through another package, unless only that one's tests read it", (t) => {
  const r = repository(t, {
    'apps/x/test/x.test.ts': "readFileSync(new URL('../../../deploy/install.sh', import.meta.url))",
    'packages/c/src/data.ts': "const kb = join(import.meta.dirname, '..', '..', '..', 'kb', 'x.md');",
    'packages/c/test/c.test.ts': "import '../../../apps/x/src/x.ts';",
  });
  const code = new Code(r.dir);
  assert.deepEqual(inputsOf('apps/x', code), ['apps/x', 'deploy/install.sh']);
  assert.deepEqual(inputsOf('packages/c', code), ['apps/x/src', 'kb/x.md', 'packages/c']);
  assert.deepEqual(inputsOf('apps/a', code), ['apps/a', 'kb/x.md', 'packages/b', 'packages/c']);
});

test('a file nobody has looked at that names the repository root makes its package read all of it', (t) => {
  const r = repository(t, { 'apps/x/test/x.test.ts': "const root = join(import.meta.dirname, '../../..');" });
  assert.deepEqual(inputsOf('apps/x', new Code(r.dir)), ['.']);
});

test('no package of this repository reads all of it, or it would never be skipped', () => {
  const code = new Code(ROOT);
  for (const dir of packageDirs(ROOT)) {
    const inputs = inputsOf(dir, code);
    assert.ok(
      inputs.some((path) => `${dir}/`.startsWith(`${path}/`)),
      `${dir}: ${inputs}`,
    );
    assert.ok(!inputs.includes('.'), `${dir} 的测试引用了仓库根，在 scripts/test-passed.ts 的 READS 写明它读哪些路径`);
  }
  // What pnpm does not know, and what a scan of the text has to find.
  const has = (unit: string, path: string) => assert.ok(inputsOf(unit, code).includes(path), `${unit}: ${path}`);
  has('apps/cli', 'deploy/release');
  has('apps/e2e', 'deploy/release');
  has('apps/web', 'apps/server');
  has('apps/web', 'packages/coordinator');
  has('packages/connection', 'apps/server');
  has('packages/prompts', 'apps/server/test/fixtures');
});

test('records older than a week are deleted and no longer count', (t) => {
  const r = repository(t);
  r.pass();
  r.later(7 * DAY - 60_000);
  assert.deepEqual(r.left(), []);
  assert.equal(readdirSync(r.store.dir).length, r.units.length);
  r.later(2 * 60_000);
  assert.equal(r.left().length, r.units.length);
  assert.deepEqual(readdirSync(r.store.dir), []);
});

test('a unit whose code was edited while it ran is not recorded; the others are', (t) => {
  const r = repository(t);
  const code = new Code(r.dir);
  r.write('packages/b/src/b.ts', 'edited');
  recordPassed(r.units, code, r.store);
  assert.deepEqual(r.left(), ['apps/a', 'packages/b', 'stories', 'deploy']);
  r.git('checkout', '-q', '--', '.');
  assert.deepEqual(r.left(), ['apps/a', 'packages/b', 'stories', 'deploy']);
});

test('each machine has its own records, neither in the repository nor in ~/.vibench', () => {
  const remote = passedStore({ VIBENCH_TEST_PASSED_DIR: '/there/passed' });
  assert.deepEqual([remote.dir, remote.host], ['/there/passed', '测试机']);
  const here = passedStore({});
  assert.equal(here.host, '本机');
  assert.match(here.dir, /(Library\/Caches|\.cache)\/vibench-test\/passed$/);
});

const word = fc.string({ maxLength: 8 });
const record = fc.dictionary(word, word, { maxKeys: 5 });
const parts: fc.Arbitrary<KeyParts> = fc.record({
  unit: word,
  command: word,
  inputs: record,
  runtime: fc.array(word, { maxLength: 4 }),
  switches: record,
});

test('key: the same for the same parts in any order, another one when any single part changes (fixed seed)', () => {
  const reversed = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).reverse());
  fc.assert(
    fc.property(parts, fc.nat(), word, (p, pick, other) => {
      const key = keyOf(p);
      assert.equal(keyOf({ ...p, inputs: reversed(p.inputs), switches: reversed(p.switches) }), key);

      const changes: KeyParts[] = [
        { ...p, unit: `${p.unit}+` },
        { ...p, command: `${p.command}+` },
        { ...p, runtime: [...p.runtime, other] },
        ...p.runtime.map((v, i) => ({ ...p, runtime: p.runtime.with(i, `${v}+`) })),
        ...(['inputs', 'switches'] as const).flatMap((part) => [
          { ...p, [part]: { ...p[part], [`new ${other}${Object.keys(p[part]).join()}`]: other } },
          ...Object.keys(p[part]).flatMap((name) => {
            const { [name]: value, ...rest } = p[part];
            return [
              { ...p, [part]: rest },
              { ...p, [part]: { ...p[part], [name]: `${value}+` } },
            ];
          }),
        ]),
      ];
      assert.notEqual(keyOf(changes[pick % changes.length]!), key);
    }),
  );
});
