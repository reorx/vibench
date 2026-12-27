// The Vibench home of the management commands (spec C1): the installed binary's own place wins,
// otherwise VIBENCH_HOME or ~/.vibench under the P1 guard, and only an installed home (with current/)
// is accepted. The production home here is a temporary directory.
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminHome, adminPaths, ensureHomeDir, installedHome } from '../../src/admin/home.ts';
import { tempDir } from '../support/run.ts';
import { displayCommand } from '../../src/display-command.ts';

test('terminal hints address the installed launcher, including from a versioned updater', () => {
  const home = '/Users/lee';
  expect(displayCommand(home + '/.vibench/versions/1.0.0/bin/vibench', home, home + '/.vibench')).toBe('~/.vibench/bin/vibench');
  expect(displayCommand("/Volumes/Lee's Mac/bin/vibench", home)).toBe("'/Volumes/Lee'\\''s Mac/bin/vibench'");
});

test('custom paths survive pasting into a shell as one word (seed 20261226)', () => {
  let seed = 20261226;
  const letters = "ab 空'\`$*()!\\\"";
  const names = Array.from({ length: 32 }, () => {
    const name = Array.from({ length: 12 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return letters[seed % letters.length];
    }).join('');
    return '/Volumes/' + name + '/bin/vibench';
  });
  const words = names.map((name) => displayCommand(name, '/Users/lee'));
  expect(execFileSync('/bin/sh', ['-c', "printf '%s\\n' " + words.join(' ')], { encoding: 'utf8' })).toBe(names.join('\n') + '\n');
});

const work = tempDir('vibench-admin-home-');
afterAll(() => work.remove());
// Real paths: the installed binary's home is found through realpath, and /var is a link to /private/var.
const base = realpathSync(work.path);

const osHome = join(base, 'user');
const production = join(osHome, '.vibench');
mkdirSync(join(production, 'bin'), { recursive: true });
mkdirSync(join(production, 'current'), { recursive: true });
writeFileSync(join(production, 'bin/vibench'), '');

const other = join(base, 'other');
mkdirSync(join(other, 'bin'), { recursive: true });
writeFileSync(join(other, 'bin/vibench'), '');

const source = { osHome, production, compiled: false, execPath: '/opt/bun/bin/bun' };

describe('adminHome', () => {
  test('the installed binary names its home, whatever VIBENCH_HOME says', () => {
    const execPath = join(production, 'bin/vibench');
    expect(adminHome({ ...source, compiled: true, execPath, env: { VIBENCH_HOME: other } })).toBe(production);
    expect(adminHome({ ...source, compiled: true, execPath: join(other, 'bin/vibench'), env: {} })).toBe(other);
  });

  test('a link to the installed binary names the home it points at', () => {
    const link = join(base, 'link-bin');
    mkdirSync(link);
    symlinkSync(join(other, 'bin/vibench'), join(link, 'vibench'));
    expect(adminHome({ ...source, compiled: true, execPath: join(link, 'vibench'), env: {} })).toBe(other);
  });

  test('from source, or a binary outside <home>/bin, the home is VIBENCH_HOME', () => {
    expect(adminHome({ ...source, env: { VIBENCH_HOME: other } })).toBe(other);
    const dist = join(base, 'dist');
    mkdirSync(dist);
    writeFileSync(join(dist, 'vibench'), '');
    expect(
      adminHome({ ...source, compiled: true, execPath: join(dist, 'vibench'), env: { VIBENCH_HOME: other } }),
    ).toBe(other);
  });

  test('source mode does not take the production home: the P1 guard applies', () => {
    expect(() => adminHome({ ...source, env: {} })).toThrow(/production home/);
    expect(() => adminHome({ ...source, env: { VIBENCH_HOME: production } })).toThrow(/production home/);
  });
});

describe('installedHome', () => {
  test('requires current/, else says this is not an installed home', () => {
    expect(installedHome({ ...source, compiled: true, execPath: join(production, 'bin/vibench'), env: {} })).toBe(
      production,
    );
    expect(() => installedHome({ ...source, env: { VIBENCH_HOME: other } })).toThrow(/不是安装版的目录.*current/);
  });
});

describe('adminPaths', () => {
  test('the layout of an installed home (spec 数据变动 1)', () => {
    const paths = adminPaths('/h');
    expect(paths).toMatchObject({
      root: '/h',
      cli: '/h/bin/vibench',
      dispatcherBin: '/h/bin/vibench-dispatcher',
      dispatcherToml: '/h/dispatcher.toml',
      config: '/h/config.toml',
      current: '/h/current',
      previous: '/h/previous',
      versions: '/h/versions',
      state: '/h/run/state.json',
      upgrade: '/h/run/upgrade.json',
      lock: '/h/run/vibench.lock',
      restart: '/h/run/restart',
      boot: '/h/run/boot',
      logs: '/h/logs',
      backups: '/h/backups',
      database: '/h/data/vibench.sqlite',
      relay: '/h/relay',
    });
    expect(paths.release).toBe('/h/current/release.json');
    expect(paths.build).toBe('/h/current/build.json');
  });
});

describe('ensureHomeDir', () => {
  test('creates the home 0700 and tightens an existing one', () => {
    const root = join(base, 'fresh');
    ensureHomeDir(root);
    expect(statSync(root).mode & 0o777).toBe(0o700);
    const loose = join(base, 'loose');
    mkdirSync(loose, { mode: 0o755 });
    ensureHomeDir(loose);
    expect(statSync(loose).mode & 0o777).toBe(0o700);
  });
});
