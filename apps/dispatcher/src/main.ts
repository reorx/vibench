import { DevicePerformance } from './performance.ts';
import { installService } from './service.ts';
import { runGate } from './ssh-gate.ts';
import { pair } from './pair.ts';
// Entry point: vibench-dispatcher [--config <path>]
import { ClaudeGuard } from './agents/claude/guard.ts';
import { TerminalEnvironment } from './agents/terminal-environment.ts';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { vibenchPaths } from '@vibench/home';
import { AgyDriver } from './agents/agy/driver.ts';
import { CodexDriver } from './agents/codex/driver.ts';
import { PiDriver } from './agents/pi/driver.ts';
import { StdioTransport } from './agents/codex/transport.ts';
import { processRecorder } from './orphans.ts';
import { SdkDriver } from './agents/claude/sdk-driver.ts';
import { CONFIG_PATH_ENV, legacyConfigPath, loadConfig, resolveClaudePath, resolveCodexPath } from './config.ts';
import { Dispatcher, VERSION } from './dispatcher.ts';
import { runtimeHome } from './home.ts';
import { createLogger, isLogLevel } from './log.ts';
import { shutdownOnSignal } from './signals.ts';

const USAGE = `vibench-dispatcher ${VERSION}

Usage: vibench-dispatcher [--config <path>]
       vibench-dispatcher licenses
       vibench-dispatcher service install
       vibench-dispatcher pair --server <url> --code <code> [--name <name>] [--replace]

Connects to the Vibench server and runs claude sessions on its behalf.

Everything lives in the Vibench home: $VIBENCH_HOME (absolute, or starting with ~/), default ~/.vibench.
~/.vibench is for the installed service only (the binary is <home>/bin/vibench-dispatcher); anything else
must set VIBENCH_HOME to another directory, or it exits before writing anything.

pair writes <home>/dispatcher.toml and leaves an existing one alone; with --replace it redeems the code
anyway and replaces only server_url, token, dispatcher_id and dispatcher_name in the existing file.

The config file defaults to <home>/dispatcher.toml (or $${CONFIG_PATH_ENV}). With the default home, a
config at the old location ~/.config/vibench/dispatcher.toml is still read; service install moves it.
Every setting can also come from the environment, which wins over the file:
  VIBENCH_SERVER_URL, VIBENCH_DISPATCHER_TOKEN, VIBENCH_DISPATCHER_ID, VIBENCH_DISPATCHER_NAME,
  VIBENCH_CLAUDE_PATH, VIBENCH_CLAUDE_PROXY, VIBENCH_CODEX_PATH, VIBENCH_AGY_PATH, VIBENCH_AGY_PROXY,
  VIBENCH_PI_PATH, VIBENCH_PI_PROXY, VIBENCH_WORKTREE_ROOT, VIBENCH_ATTACHMENT_ROOT, VIBENCH_STATE_DIR
Events the server has not acknowledged are kept in the state directory and resent after a
restart. It defaults to <home>/dispatcher/<dispatcher id>@<server host>.
VIBENCH_LOG_LEVEL sets the log level: debug, info (default), warn, error. Logs go to stderr.
`;

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'permission-probe')
    process.exit(argv.length === 1 ? await (await import('./permissions/probe.ts')).probe() : 64);
  if (argv.length === 1 && argv[0] === 'licenses')
    return void process.stdout.write((await import('./licenses.ts')).default);
  // sshd starts the gate from an access grant; it reads its own --vibench-home and only reads files.
  if (argv[0] === 'ssh-gate') process.exit(await runGate(argv.slice(1)));
  if (argv.includes('--help') || argv.includes('-h')) return void process.stdout.write(USAGE);
  if (argv.includes('--version')) return void process.stdout.write(`${VERSION}\n`);
  // Before anything below can write: refuses the production home unless this is the installed service.
  const vibenchHome = runtimeHome(process.env, homedir(), process.execPath);

  if (argv[0] === 'service') {
    if (argv.length !== 2 || argv[1] !== 'install') throw new Error('Usage: service install');
    if (!import.meta.dirname.startsWith('/$bunfs/'))
      throw new Error('service install requires the compiled dispatcher');
    const left = await installService({
      home: homedir(),
      vibenchHome,
      executable: process.execPath,
      path: process.env.PATH ?? '/usr/bin:/bin',
      uid: process.getuid!(),
    });
    process.stdout.write(['后台服务已安装', ...left].join('\n') + '\n');
    return;
  }
  if (argv[0] === 'pair') {
    const option = (name: string) => {
      const i = argv.indexOf(name);
      return i < 0 ? undefined : argv[i + 1];
    };
    const server = option('--server'),
      code = option('--code');
    if (!server || !code) throw new Error('Usage: pair --server <url> --code <code> [--name <name>] [--replace]');
    await pair({
      server,
      code,
      name: option('--name'),
      home: homedir(),
      vibenchHome,
      replace: argv.includes('--replace'),
    });
    process.stdout.write('设备配对成功\n');
    return;
  }
  const level = process.env.VIBENCH_LOG_LEVEL;
  const perf = new DevicePerformance(vibenchPaths(vibenchHome).perf, createLogger(isLogLevel(level) ? level : 'info'));
  const log = perf.log;
  const config = loadConfig({ argv, env: process.env, home: homedir(), vibenchHome });
  if (config.configPath === legacyConfigPath(homedir()))
    log.warn('reading the config from its old location; run service install or move it to the Vibench home', {
      from: config.configPath,
      to: `${vibenchHome}/dispatcher.toml`,
    });
  const claudePath = () => resolveClaudePath(config.claudePath, process.env.PATH);
  const appDirs = ['/Applications', join(config.home, 'Applications')];
  const guard = new ClaudeGuard();
  // Every Agent process, sessions and probes, is recorded in state_dir as soon as it starts (orphans.ts).
  const record = processRecorder(config.stateDir, log);
  const driver = new SdkDriver(
    claudePath,
    log,
    `vibench-dispatcher/${VERSION}`,
    undefined,
    guard,
    config.claudeProxy,
    record,
    undefined,
    config.stateDir,
  );
  log.info('starting', {
    version: VERSION,
    server: config.serverUrl,
    dispatcherId: config.dispatcherId,
    vibenchHome,
    config: config.configPath ?? null,
    claude: claudePath() ?? null,
    worktreeRoot: config.worktreeRoot,
    attachmentRoot: config.attachmentRoot,
    stateDir: config.stateDir,
  });
  const dispatcher = new Dispatcher(config, {
    terminal: new TerminalEnvironment(log),
    perf,
    driver,
    guard,
    additionalDrivers: [
      new CodexDriver(
        () => resolveCodexPath(config.codexPath, process.env.PATH, appDirs),
        (path, handlers, env, config) => new StdioTransport(path, handlers, env, undefined, record, config),
        record,
        undefined,
        undefined,
        { log, stateDir: config.stateDir },
      ),
      new AgyDriver(() => config.agyPath ?? Bun.which('agy') ?? undefined, log, {
        home: vibenchPaths(vibenchHome).agy,
        agentRoot: vibenchPaths(vibenchHome).agyAgents,
        proxy: config.agyProxy,
        record,
        stateDir: config.stateDir,
      }),
      new PiDriver(() => config.piPath ?? Bun.which('pi') ?? undefined, log, {
        stateDir: config.stateDir,
        proxy: config.piProxy,
        record,
      }),
    ],
    log,
    record,
  });

  const stop = shutdownOnSignal(dispatcher, log);
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  await dispatcher.run();
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(
      `${new Date().toISOString()} ERROR ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  },
);
