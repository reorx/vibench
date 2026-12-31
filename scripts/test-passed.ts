// What has passed, so that a root test command does not run it again on the same code: one small file per pass, named
// by a hash of everything the tests can read. A unit is a package's tests, or a whole step (the stories, a part of the
// hosted checks, deploy, the scripts' tests). scripts/test-run.ts asks before it runs and records afterwards.
// Behaviour: scripts/test/test-passed.test.ts. `--fresh` or VIBENCH_TEST_FRESH=1 does not ask.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, release, tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { snapshot } from './remote-test.ts';

/** Root files a change to which can affect every package. */
export const ROOT_CONFIG = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'mise.toml', 'tsconfig.base.json'];

/**
 * A package, and the ones whose tests load its source by path without declaring it: pnpm does not know that they
 * depend on it, so a change in it adds them here (#167).
 */
export const LOADED_BY_PATH: Record<string, string[]> = {
  'apps/server': ['apps/web', 'packages/connection'],
  'packages/coordinator': ['apps/web'],
};

/** Read by every unit: the root configuration, what the runners load, and the command around each package's tests. */
const EVERYWHERE = [...ROOT_CONFIG, 'patches', 'bunfig.toml', 'vitest.config.ts', 'scripts/test-lock.ts'];

/**
 * Files that work with the repository's root, or that only name paths: what their package's tests read through them,
 * in place of what the paths in their text say. Another file that names the root counts as reading all of it.
 */
const READS: Record<string, string[]> = {
  'apps/e2e/src/coordinator-smoke/main.ts': [],
  'apps/e2e/test/server-timing-hook.test.ts': ['apps/server/src', 'packages/coordinator/src', 'packages/sessions/src'],
  'apps/server/src/cli/perf-bench.ts': [],
  'apps/server/src/cli/sessions-real.ts': [],
  'apps/server/test/migration-sql.test.ts': ['packages/sessions/drizzle'],
  'apps/web/test/coordinator-btw.test.ts': ['packages/connection/test/support', 'packages/coordinator/src'],
  'apps/web/test/coordinator-fake-contract.test.ts': ['apps/server', 'packages/coordinator'],
  'deploy/hosted/cli.ts': [],
  'deploy/release/browsers.ts': [], // Only release checks resolve Playwright from the app directories.
  'deploy/release/cli.ts': [],
  'deploy/release/hotfix.ts': [],
  'packages/connection/scripts/tunnel-contract.ts': [],
  'packages/connection/src/contract.ts': [],
  'packages/connection/test/contract.test.ts': ['apps/server/src/http', 'packages/http/src'],
  'packages/connection/test/tunnel-contract.test.ts': [],
  'packages/coordinator/test/boundaries.test.ts': [],
  'packages/http/test/boundaries.test.ts': [],
  'packages/prompts/test/boundaries.test.ts': [],
  'packages/sessions/test/boundaries.test.ts': ['apps/dispatcher/src', 'packages/protocol/src'],
};

/** What a test compares with the last commit: these are read from HEAD as well. */
const FROM_HEAD: Record<string, string[]> = { 'packages/connection': ['packages/connection/contracts'] };

/** The switches that change which tests run, or on what. */
const SWITCHES =
  /^(STORIES$|VIBENCH_(E2E|REAL|PROPERTY|PROXY_SEEDS|RELAY_SLOW|TEST_MIGRATIONS|TEST_BINARY|DECK_EXPLAIN)|PROMPT_UNDO_)/;

const KEEP_MS = 7 * 24 * 3600_000;

export type Unit = { name: string; command: string };
export type Pass = { unit: string; at: string; host: string; command: string };

/** Code brings what its package depends on along; data is only itself. */
type Reference = { from: string; to: string; code: boolean };

const isTest = (path: string) => /\.test\.[cm]?[jt]sx?$/.test(path);
const packageOf = (path: string) => /^(?:apps|packages)\/[^/]+/.exec(path)?.[0];
const under = (path: string, dir: string) => dir === '.' || path === dir || path.startsWith(`${dir}/`);

// ---- the code ----

/** The files as they are now, uncommitted and untracked ones included, as git trees. */
export class Code {
  readonly root: string;
  readonly head: string;
  readonly tree: string;
  #entries = new Map<string, string>();
  #references: Reference[] | undefined;

  constructor(root: string) {
    this.root = root;
    const dir = mkdtempSync(join(tmpdir(), 'vibench-passed-'));
    try {
      ({ head: this.head, tree: this.tree } = snapshot(root, dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    for (const line of this.git('ls-tree', '-r', '-t', '-z', this.tree).split('\0')) {
      const tab = line.indexOf('\t');
      if (tab > 0) this.#entries.set(line.slice(tab + 1), line.slice(0, tab).split(' ')[2]!);
    }
    this.#entries.set('.', this.tree);
  }

  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.root, encoding: 'utf8', maxBuffer: 1 << 28 });
  }

  /** The hash of a file or directory, 'none' when there is none. */
  oid(path: string): string {
    return this.#entries.get(path) ?? 'none';
  }

  /** The same, in the last commit. */
  committed(path: string): string {
    const r = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${this.head}:${path}`], { cwd: this.root });
    return r.status ? 'none' : String(r.stdout).trim();
  }

  declared = (() => {
    let found: Map<string, string[]> | undefined;
    return () => (found ??= declaredPackages(this.root));
  })();

  /** Where files name a path outside their own package, and what that makes them read. */
  references(): Reference[] {
    if (this.#references) return this.#references;
    const quoted = `['"\`](\\.\\./)*\\.\\.(/[^'"\`]*)?['"\`]`;
    const args = ['grep', '-I', '-E', quoted, this.tree, '--', 'apps', 'packages', 'deploy', ':!*.md', ':!*.json'];
    const r = spawnSync('git', args, { cwd: this.root, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0 && r.status !== 1) throw new Error(`git grep：${r.stderr.trim()}`);
    const found = new Map<string, Reference>();
    for (const line of r.stdout.split('\n')) {
      const [, from, text] = /^[0-9a-f]+:([^:]+):(.*)$/.exec(line) ?? [];
      if (from === undefined || READS[from]) continue;
      for (const read of outside(from, text!).flatMap((path) => this.#read(path)))
        found.set(`${from}\0${read.to}`, { from, ...read });
    }
    for (const [from, paths] of Object.entries(READS))
      if (this.#entries.has(from)) for (const to of paths) found.set(`${from}\0${to}`, { from, to, code: true });
    this.#references = [...found.values()];
    return this.#references;
  }

  /** What naming this path reads: data is itself, code the source around it, which it imports from. */
  #read(path: string): Omit<Reference, 'from'>[] {
    if (path === '.' || path.startsWith('..')) return [{ to: '.', code: false }];
    // A path cut short by a `${…}`: whatever is in its directory.
    const known = path.endsWith('*') ? posix.dirname(path) : path;
    if (!this.#entries.has(known)) return [];
    if (!/\.[cm]?[jt]sx?$/.test(known) || known.startsWith('scripts/')) return [{ to: known, code: false }];
    const source = /^(?:apps|packages)\/[^/]+\/src\//.exec(known)?.[0].slice(0, -1);
    return [{ to: source ?? posix.dirname(known), code: true }];
  }
}

/** The paths outside its own package that a line of a file names, joined segments included; '*' for a cut end. */
function outside(from: string, line: string): string[] {
  const own = packageOf(from) ?? from.split('/')[0]!;
  const joined = line.replace(
    /'\.\.'(?:,\s*'[^']*')+/g,
    (all) => `'${[...all.matchAll(/'([^']*)'/g)].map((m) => m[1]).join('/')}'`,
  );
  return [...joined.matchAll(/['"`]((?:\.\.\/)*\.\.(?:\/[^'"`$]*)?)(\$?)/g)]
    .map(([, path, cut]) =>
      posix.normalize(posix.join(posix.dirname(from), path! + (cut ? '*' : ''))).replace(/\/$/, ''),
    )
    .filter((path) => !under(path, own));
}

/** Every workspace package with the workspace packages it declares, development ones included. */
export function declaredPackages(root: string): Map<string, string[]> {
  const read = packageDirs(root).map((dir) => {
    const json = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    return { dir, name: json.name as string, names: Object.keys({ ...json.dependencies, ...json.devDependencies }) };
  });
  const dirs = new Map(read.map(({ dir, name }) => [name, dir]));
  return new Map(read.map(({ dir, names }) => [dir, names.flatMap((name) => dirs.get(name) ?? [])]));
}

/** The workspace packages in this checkout: apps/* and packages/* with a package.json. */
export function packageDirs(root: string): string[] {
  return ['apps', 'packages']
    .filter((parent) => existsSync(join(root, parent)))
    .flatMap((parent) => readdirSync(join(root, parent)).map((name) => `${parent}/${name}`))
    .filter((dir) => existsSync(join(root, dir, 'package.json')));
}

/** These packages and all they depend on; `without` leaves a dependency out: [package, what it no longer declares]. */
export function withDependencies(
  declared: Map<string, string[]>,
  packages: string[],
  without?: [string, string],
): Set<string> {
  const found = new Set<string>();
  const add = (dir: string) => {
    if (found.has(dir)) return;
    found.add(dir);
    for (const next of declared.get(dir) ?? []) if (without?.[0] !== dir || without[1] !== next) add(next);
  };
  packages.forEach(add);
  return found;
}

/** The files and directories a unit's tests can read, besides EVERYWHERE. */
export function inputsOf(unit: string, code: Code): string[] {
  // What deploy/release builds with is in the last two.
  if (unit === 'stories' || unit.startsWith('hosted:'))
    return ['apps', 'deploy', 'packages', 'landing-design/publish', 'scripts'];
  // The scripts' tests check the whole repository, deploy's build parts of it.
  if (!packageOf(unit)) return ['.'];
  const declared = code.declared();
  const found = new Set<string>();
  const pending: string[] = [];
  const add = (path: string, code = true) => {
    if ([...found].some((dir) => under(path, dir))) return;
    found.add(path);
    pending.push(path);
    const owner = packageOf(path);
    if (code && owner && path !== owner)
      for (const dir of withDependencies(declared, [owner])) if (dir !== owner) add(dir);
  };
  const loaded = Object.keys(LOADED_BY_PATH).filter((dir) => LOADED_BY_PATH[dir]!.includes(unit) && declared.has(dir));
  for (const dir of withDependencies(declared, [unit, ...loaded])) add(dir);
  // Nobody imports a test file: what another package's tests read does not matter here.
  while (pending.length) {
    const dir = pending.pop()!;
    for (const { from, to, code: isCode } of code.references())
      if (under(from, dir) && (dir === unit || !isTest(from)) && !under(to, unit)) add(to, isCode);
  }
  return [...found].filter((path) => ![...found].some((dir) => dir !== path && under(path, dir))).sort();
}

// ---- the key ----

export type KeyParts = {
  unit: string;
  command: string;
  /** Path to hash, of all the unit reads. */
  inputs: Record<string, string>;
  runtime: string[];
  switches: Record<string, string>;
};

export function keyOf({ unit, command, inputs, runtime, switches }: KeyParts): string {
  const sorted = (record: Record<string, string>) => Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256')
    .update(JSON.stringify([unit, command, sorted(inputs), runtime, sorted(switches)]))
    .digest('hex');
}

const bunVersion = (() => {
  let version: string | undefined;
  return () => (version ??= spawnSync('bun', ['--version'], { encoding: 'utf8' }).stdout?.trim() || 'none');
})();

export function unitKey({ name, command }: Unit, code: Code, env: NodeJS.ProcessEnv = process.env): string {
  const inputs = [...EVERYWHERE, ...inputsOf(name, code)].map((path) => [path, code.oid(path)]);
  const committed = (FROM_HEAD[name] ?? []).map((path) => [`HEAD:${path}`, code.committed(path)]);
  return keyOf({
    unit: name,
    command,
    inputs: Object.fromEntries([...inputs, ...committed]),
    runtime: [process.version, bunVersion(), process.platform, process.arch, release()],
    switches: Object.fromEntries(
      Object.entries(env).filter(
        ([key]) => SWITCHES.test(key) || (name === 'stories' && key === 'VIBENCH_STORY_SHARDS'),
      ),
    ) as Record<string, string>,
  });
}

// ---- the records ----

/** Where this machine keeps them and what it is called; remote-test-host.sh names the test machine's directory. */
export function passedStore(env: NodeJS.ProcessEnv = process.env): PassedStore {
  if (env.VIBENCH_TEST_PASSED_DIR) return new PassedStore(env.VIBENCH_TEST_PASSED_DIR, '测试机');
  const caches =
    process.platform === 'darwin' ? join(homedir(), 'Library/Caches') : env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return new PassedStore(join(caches, 'vibench-test/passed'), '本机');
}

export class PassedStore {
  readonly dir: string;
  readonly host: string;
  readonly now: () => number;

  constructor(dir: string, host: string, now: () => number = Date.now) {
    this.dir = dir;
    this.host = host;
    this.now = now;
  }

  /** Deletes the records older than a week. */
  tidy(): void {
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const file = join(this.dir, name);
      const written = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
      if (written !== undefined && this.now() - written > KEEP_MS) rmSync(file, { force: true });
    }
  }

  read(key: string): Pass | undefined {
    const file = join(this.dir, key);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Pass) : undefined;
  }

  write(key: string, { name, command }: Unit): void {
    mkdirSync(this.dir, { recursive: true });
    const pass: Pass = { unit: name, at: new Date(this.now()).toISOString(), host: this.host, command };
    // Whole or not there at all, for another run that reads it now.
    const part = join(this.dir, `${key}.${process.pid}`);
    writeFileSync(part, `${JSON.stringify(pass)}\n`);
    renameSync(part, join(this.dir, key));
  }
}

/** Those of the units that passed on this very code within a week. */
export function passedBefore(units: Unit[], code: Code, store: PassedStore): Map<string, Pass> {
  store.tidy();
  return new Map(
    units.flatMap((unit) => {
      const pass = store.read(unitKey(unit, code));
      return pass ? [[unit.name, pass] as const] : [];
    }),
  );
}

/** Records that the units passed, less the ones whose code was edited while they ran: nobody knows what they saw. */
export function recordPassed(units: Unit[], code: Code, store: PassedStore): void {
  if (!units.length) return;
  const now = new Code(code.root);
  const same = now.tree === code.tree && now.head === code.head;
  for (const unit of units) {
    const key = unitKey(unit, code);
    if (same || unitKey(unit, now) === key) store.write(key, unit);
  }
}
