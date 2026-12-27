// The Vibench home: the one directory a device keeps its Vibench files in (plan D1, D3), and the guard
// that keeps development and test processes out of the production one (D4). Node and Bun import this
// source directly; keep it to node: built-ins.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { accountHome } from './account.ts';

export { accountHome } from './account.ts';
export { dispatcherIdOf, dispatcherStateDir, type DispatcherPlace } from './dispatcher.ts';
export { lockHolder, managementLockHeld } from './lock.ts';
export { macosRefusal } from './macos.ts';
export { failureMessage, goneRun, UPDATER_GONE_MS, type Failure } from './update-failure.ts';
export {
  begunOnWeb,
  devicesNamed,
  parseReadyPackage,
  parseUpdateFile,
  programsFor,
  skippedBetween,
  updatePaths,
  updateRunOf,
  type ReadyPackage,
  type StoredRun,
  type UpdatePaths,
} from './update.ts';

/** Where things live under a Vibench home. Only what P1 uses; later phases add to it. */
export interface VibenchPaths {
  /** `bin/` */
  bin: string;
  /** `bin/vibench`: the command Agents use. */
  cli: string;
  /** `bin/vibench-dispatcher`: an installed Dispatcher. */
  dispatcherBin: string;
  /** `dispatcher.toml`: the Dispatcher's config. */
  dispatcherToml: string;
  /** `dispatcher/`: holds each Dispatcher's state_dir, `<id>@<host>/`. */
  dispatcher: string;
  /** `worktrees/` */
  worktrees: string;
  /** `issues/`: one directory per Issue ID; plan download writes plan.md inside it. */
  issues: string;
  /** `attachments/` */
  attachments: string;
  /** `ssh/` */
  ssh: string;
  /** `ssh/config` */
  sshConfig: string;
  /** `ssh-gate/` */
  sshGate: string;
  /** `logs/` */
  logs: string;
  perf: string;
  /** `agy/`: what Vibench adds to agy's own config (`--add-dir`), only `.agents/skills.json`. */
  agy: string;
  /** Private per-session --add-dir trees, discarded on restart. */
  agyAgents: string;
  /** `coordinators/`: one directory per Coordinator; an isolated Router works in its `router/`. */
  coordinators: string;
  /**
   * `device-binaries/`, on a host with a locally built version: the programs for its devices of another platform, in
   * `<version>/<platform>/`.
   */
  deviceBinaries: string;
}

/**
 * The Vibench home: `VIBENCH_HOME` (absolute, or starting with `~/`, which means `osHome`), else
 * `<osHome>/.vibench`. An empty `VIBENCH_HOME` counts as not set. Lexical only: links are not followed.
 */
export function resolveVibenchHome(env: Readonly<Record<string, string | undefined>>, osHome: string): string {
  const value = env.VIBENCH_HOME;
  if (value && isAbsolute(value)) return resolve(value);
  if (value && !value.startsWith('~/'))
    throw new Error(`VIBENCH_HOME must be an absolute path or start with ~/: ${value}`);
  if (!isAbsolute(osHome)) throw new Error(`the home directory must be an absolute path: ${osHome}`);
  return value ? resolve(osHome, value.slice(2)) : join(osHome, '.vibench');
}

/** The layout of a Vibench home. `root` is joined as it is, so `~/.vibench` gives `~/.vibench/bin/vibench`. */
export function vibenchPaths(root: string): VibenchPaths {
  const at = (...parts: string[]) => join(root, ...parts);
  return {
    bin: at('bin'),
    cli: at('bin', 'vibench'),
    dispatcherBin: at('bin', 'vibench-dispatcher'),
    dispatcherToml: at('dispatcher.toml'),
    dispatcher: at('dispatcher'),
    worktrees: at('worktrees'),
    attachments: at('attachments'),
    issues: at('issues'),
    ssh: at('ssh'),
    sshConfig: at('ssh', 'config'),
    sshGate: at('ssh-gate'),
    logs: at('logs'),
    perf: at('logs', 'perf'),
    agy: at('agy'),
    agyAgents: at('agy-agents'),
    coordinators: at('coordinators'),
    deviceBinaries: at('device-binaries'),
  };
}

/**
 * The real path of the production home, `~/.vibench` of the account this process runs as, whatever
 * HOME says. Asks the user database (account.ts): Bun's os.userInfo() returns $HOME instead.
 */
export function productionHome(): string {
  return realPath(join(accountHome(), '.vibench'));
}

/**
 * Throws unless `permitted` when `root` is the production home or inside it, after following links on
 * both sides; only installed services may use it. `production` defaults to `productionHome()`.
 */
export function assertHomeAllowed(root: string, permitted: boolean, production?: string): void {
  if (!isAbsolute(root)) throw new Error(`the Vibench home must be an absolute path: ${root}`);
  if (permitted) return;
  const real = realPath(root);
  const guarded = realPath(production ?? productionHome());
  if (real === guarded || real.startsWith(`${guarded}/`))
    throw new Error(
      `refusing to use ${root} as the Vibench home: it is the production home ${guarded}` +
        `${real === guarded ? '' : ' or inside it'}, which only installed services may use. ` +
        'Set VIBENCH_HOME to another directory (dev uses ~/.vibench.dev, tests a temporary directory).',
    );
}

/**
 * The path with links followed and case as on disk (realpath(3); Node's realpathSync without .native
 * keeps the case it was given). The part that does not exist yet is appended as it is: a broken link
 * counts as not existing.
 */
export function realPath(path: string): string {
  let existing = resolve(path);
  const missing: string[] = [];
  while (!existsSync(existing)) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  return join(realpathSync.native(existing), ...missing);
}
