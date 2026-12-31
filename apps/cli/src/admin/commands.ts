// Which commands manage the installed host (spec 逻辑变动 apps/cli「子命令」) and the refusal to run them
// inside a Vibench session (C5). main.ts reads this before anything else and imports the rest of src/admin/
// only for a management command, so the Agent's read commands start as fast as before. Small and static on
// purpose: the refusal reads no file and sends no request.

/** The management commands `vibench --help --all` lists. */
export const ADMIN_COMMANDS = [
  'setup',
  'status',
  'worktree',
  'open',
  'diagnostics',
  'upgrade',
  'rollback',
  'pair-link',
  'user',
  'relay',
  'direct',
  'logs',
  'service',
  'config',
  'uninstall',
  'dir',
  // launchd's: a second copy run from a session would start a second Server or Dispatcher.
  'service-run',
] as const;

/** The author's database operations. */
export const OPS_COMMANDS = ['import-issues', 'stop-session', 'remove-verification', 'import-dev', 'sync-dev'] as const;

/**
 * The Server's programs inside bin/vibench, what an upgrade asks of the version it starts and the updater (src/entries.ts),
 * for service-run, the upgrade, the Server, launchd and install.sh only: not listed anywhere, refused in a session like service-run (a second
 * Server, the database opened from a session).
 */
export const HIDDEN_ENTRIES = ['__server', '__db-tools', '__server-cli', '__service-plist', '__update'] as const;

export function isHiddenEntry(name: string | undefined): boolean {
  return (HIDDEN_ENTRIES as readonly string[]).includes(name ?? '');
}

const ALL = new Set<string>([...ADMIN_COMMANDS, ...OPS_COMMANDS]);

/**
 * What tells that a process runs in a Vibench session: the three variables the Server gives a session
 * (client.ts SESSION_VARIABLES) and the device's home the Dispatcher adds (update.ts DEVICE_HOME_VARIABLE).
 */
export const SESSION_MARKERS = [
  'VIBENCH_URL',
  'VIBENCH_SESSION',
  'VIBENCH_SESSION_AUTH',
  'VIBENCH_DEVICE_HOME',
] as const;

export const SESSION_REFUSAL = '会话里不允许运行这条管理命令。请在会话外操作，停止服务前先征得用户同意。';

export function isAdminCommand(name: string | undefined): boolean {
  return name !== undefined && ALL.has(name);
}

/** Any of the markers, even empty: a guard against mistakes, not a permission boundary (`env -u` gets past it). */
export function inSession(env: Readonly<Record<string, string | undefined>>): boolean {
  return SESSION_MARKERS.some((name) => env[name] !== undefined);
}

/** Asking for a command's usage reads nothing and changes nothing: allowed anywhere. After `--` it is a name. */
export function asksForHelp(argv: readonly string[]): boolean {
  const options = argv.includes('--') ? argv.slice(0, argv.indexOf('--')) : argv;
  return options.includes('--help') || options.includes('-h');
}

/** Optional --from <package>, --yes and the explicit acknowledgement, in any order. */
export function sessionUpgradeSource(argv: readonly string[]): string | null | undefined {
  if (argv[0] !== 'upgrade' || (argv.length !== 5 && argv.length !== 3)) return;
  if (!argv.includes('--yes') || !argv.includes('--allow-stopping-all-sessions')) return;
  if (argv.length === 3) return null;
  const from = argv.indexOf('--from');
  const path = argv[from + 1];
  if (from > 0 && path && !path.startsWith('-')) return path;
}

/** Narrower than readsOnly, which also includes pairing links and unmasked configuration. */
export function allowedInSession(argv: readonly string[]): boolean {
  if (asksForHelp(argv)) return true;
  if (argv[0] === 'status') return argv.length === 1 || (argv.length === 2 && argv[1] === '--json');
  return sessionUpgradeSource(argv) !== undefined;
}
