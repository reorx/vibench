import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@vibench/test-kit';
import { assertHomeAllowed, productionHome, realPath, resolveVibenchHome, vibenchPaths } from '../src/index.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibench-home-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('resolveVibenchHome', () => {
  it('is ~/.vibench of the given home when VIBENCH_HOME is not set', () => {
    expect(resolveVibenchHome({}, '/Users/me')).toBe('/Users/me/.vibench');
  });

  it('treats an empty VIBENCH_HOME as not set, like ${VIBENCH_HOME:-…} in the install script', () => {
    expect(resolveVibenchHome({ VIBENCH_HOME: '' }, '/Users/me')).toBe('/Users/me/.vibench');
  });

  it('takes an absolute VIBENCH_HOME as it is, normalised', () => {
    expect(resolveVibenchHome({ VIBENCH_HOME: '/Users/me/.vibench.dev' }, '/Users/me')).toBe('/Users/me/.vibench.dev');
    expect(resolveVibenchHome({ VIBENCH_HOME: '/srv/vb/' }, '/Users/me')).toBe('/srv/vb');
    expect(resolveVibenchHome({ VIBENCH_HOME: '/srv/x/../vb' }, '/Users/me')).toBe('/srv/vb');
  });

  it('expands a VIBENCH_HOME that starts with ~/ against the given home', () => {
    expect(resolveVibenchHome({ VIBENCH_HOME: '~/.vibench.dev' }, '/Users/me')).toBe('/Users/me/.vibench.dev');
  });

  it('uses the home it is given, not HOME in the environment it reads VIBENCH_HOME from', () => {
    expect(resolveVibenchHome({ HOME: '/elsewhere' }, '/Users/me')).toBe('/Users/me/.vibench');
  });

  it.each(['vibench', './vibench', '.vibench.dev', '~', '~other/.vibench'])(
    'refuses the relative VIBENCH_HOME %s',
    (value) => {
      expect(() => resolveVibenchHome({ VIBENCH_HOME: value }, '/Users/me')).toThrow(/VIBENCH_HOME/);
    },
  );

  it('refuses a relative home when it would build the root from it', () => {
    expect(() => resolveVibenchHome({}, 'me')).toThrow(/home/);
    expect(() => resolveVibenchHome({ VIBENCH_HOME: '~/.vibench' }, 'me')).toThrow(/home/);
    expect(resolveVibenchHome({ VIBENCH_HOME: '/srv/vb' }, 'me')).toBe('/srv/vb');
  });
});

describe('vibenchPaths', () => {
  it('lays the root out as the plan says (D3)', () => {
    expect(vibenchPaths('/Users/me/.vibench')).toEqual({
      bin: '/Users/me/.vibench/bin',
      cli: '/Users/me/.vibench/bin/vibench',
      dispatcherBin: '/Users/me/.vibench/bin/vibench-dispatcher',
      dispatcherToml: '/Users/me/.vibench/dispatcher.toml',
      dispatcher: '/Users/me/.vibench/dispatcher',
      worktrees: '/Users/me/.vibench/worktrees',
      attachments: '/Users/me/.vibench/attachments',
      issues: '/Users/me/.vibench/issues',
      ssh: '/Users/me/.vibench/ssh',
      sshConfig: '/Users/me/.vibench/ssh/config',
      sshGate: '/Users/me/.vibench/ssh-gate',
      logs: '/Users/me/.vibench/logs',
      perf: '/Users/me/.vibench/logs/perf',
      agy: '/Users/me/.vibench/agy',
      agyAgents: '/Users/me/.vibench/agy-agents',
      coordinators: '/Users/me/.vibench/coordinators',
      deviceBinaries: '/Users/me/.vibench/device-binaries',
    });
  });

  it('keeps a root given as ~/.vibench as it is: the Server says that when a device reports no home', () => {
    expect(vibenchPaths('~/.vibench').cli).toBe('~/.vibench/bin/vibench');
    expect(vibenchPaths('~/.vibench').sshConfig).toBe('~/.vibench/ssh/config');
  });
});

describe('realPath', () => {
  it('follows the links of the part that exists and appends the rest as it is', () => {
    const real = join(realpathSync.native(dir), 'real');
    mkdirSync(real);
    symlinkSync(real, join(dir, 'link'));
    expect(realPath(join(dir, 'link', 'not', 'yet'))).toBe(join(real, 'not', 'yet'));
    expect(realPath(join(dir, 'link'))).toBe(real);
  });

  it('normalises a path given with .. and a trailing slash', () => {
    const real = realpathSync.native(dir);
    expect(realPath(`${dir}/a/../b/`)).toBe(join(real, 'b'));
  });
});

describe('assertHomeAllowed', () => {
  let production: string;
  beforeEach(() => {
    production = join(dir, 'account', '.vibench');
    mkdirSync(production, { recursive: true });
  });

  it('refuses the production home unless permitted', () => {
    expect(() => assertHomeAllowed(production, false, production)).toThrow(/production/);
    expect(() => assertHomeAllowed(production, true, production)).not.toThrow();
  });

  it('allows any other directory', () => {
    expect(() => assertHomeAllowed(join(dir, 'run', 'vibench-home'), false, production)).not.toThrow();
  });

  it('allows a sibling whose name only starts with the production name, like ~/.vibench.dev', () => {
    expect(() => assertHomeAllowed(`${production}.dev`, false, production)).not.toThrow();
    mkdirSync(`${production}.dev`);
    expect(() => assertHomeAllowed(`${production}.dev`, false, production)).not.toThrow();
  });

  it('refuses a directory inside the production home: it would still write there', () => {
    expect(() => assertHomeAllowed(join(production, 'dev'), false, production)).toThrow(/production/);
  });

  it('refuses a symlink that points at the production home', () => {
    const link = join(dir, 'innocent');
    symlinkSync(production, link);
    expect(() => assertHomeAllowed(link, false, production)).toThrow(/production/);
  });

  it('refuses a path through a symlinked parent that lands on the production home', () => {
    const link = join(dir, 'account-link');
    symlinkSync(join(dir, 'account'), link);
    expect(() => assertHomeAllowed(join(link, '.vibench'), false, production)).toThrow(/production/);
  });

  it('compares real paths on both sides, so a production home given through a symlink still counts', () => {
    const link = join(dir, 'production-link');
    symlinkSync(production, link);
    expect(() => assertHomeAllowed(production, false, link)).toThrow(/production/);
  });

  it('refuses the production home spelled with a trailing slash or ..', () => {
    expect(() => assertHomeAllowed(`${production}/`, false, production)).toThrow(/production/);
    expect(() => assertHomeAllowed(join(production, '..', '.vibench'), false, production)).toThrow(/production/);
  });

  it('refuses the production home before it exists', () => {
    const missing = join(dir, 'fresh', '.vibench');
    expect(() => assertHomeAllowed(missing, false, missing)).toThrow(/production/);
    expect(() => assertHomeAllowed(join(missing, 'x'), false, missing)).toThrow(/production/);
  });

  const caseInsensitive = existsSync(tmpdir().toUpperCase());
  it.runIf(caseInsensitive)('refuses the production home spelled in other case on a case-insensitive disk', () => {
    expect(() => assertHomeAllowed(production.replace('.vibench', '.VIBENCH'), false, production)).toThrow(
      /production/,
    );
  });

  it('refuses a relative root: it cannot say where that would write', () => {
    expect(() => assertHomeAllowed('.vibench', false, production)).toThrow(/absolute/);
  });
});

describe('productionHome', () => {
  // Node's userInfo() reads the user database; Bun's returns $HOME (see bun-probe.ts).
  const account = userInfo().homedir;
  const expected = existsSync(join(account, '.vibench'))
    ? realpathSync.native(join(account, '.vibench'))
    : join(realpathSync.native(account), '.vibench');

  let savedHome: string | undefined;
  beforeEach(() => {
    savedHome = process.env.HOME;
  });
  afterEach(() => {
    process.env.HOME = savedHome;
  });

  it("is the account's ~/.vibench, whatever HOME says", () => {
    process.env.HOME = dir;
    expect(productionHome()).toBe(expected);
  });

  it('is what the guard compares with when no production home is given', () => {
    expect(() => assertHomeAllowed(productionHome(), false)).toThrow(/production/);
    expect(() => assertHomeAllowed(productionHome(), true)).not.toThrow();
  });

  it('does not count <HOME>/.vibench as production when a test points HOME at a temporary directory', () => {
    process.env.HOME = dir;
    expect(() => assertHomeAllowed(join(dir, '.vibench'), false)).not.toThrow();
  });

  it('is the same under Bun, which takes HOME and USER for the user database', () => {
    const bun = spawnSync('mise', ['which', 'bun'], { encoding: 'utf8' }).stdout.trim();
    expect(bun, 'bun not found through mise').toMatch(/^\//);
    const probe = join(import.meta.dirname, 'support', 'bun-probe.ts');
    const run = (root: string) => {
      const result = spawnSync(bun, [probe, root], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: dir, USER: 'nobody' },
        timeout: 20_000,
      });
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout) as { production: string; refused: boolean };
    };
    expect(run(expected)).toEqual({ production: expected, refused: true });
    expect(run(join(dir, '.vibench'))).toEqual({ production: expected, refused: false });
  });
});
