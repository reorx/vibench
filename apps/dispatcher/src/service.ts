import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountHome, realPath, resolveVibenchHome, vibenchPaths } from '@vibench/home';
import { isDefaultVibenchHome, legacyConfigPath } from './config.ts';
import { installSystemdService } from './systemd.ts';
const LABEL = 'com.vibench.dispatcher';
function xml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}
// bootoutTimeoutMs: how long a reload waits for the old job to go (10 seconds; tests give a stuck launchctl less).
// platform: the system it runs on, unless a test says another.
export interface ServiceInput { home: string; vibenchHome: string; executable: string; path: string; uid: number; bootoutTimeoutMs?: number; platform?: NodeJS.Platform }
/** Installs and (re)starts the background service: launchd's on macOS, systemd's on Linux. Returns what is left for the user to do, a line each. */
export async function installService(input: ServiceInput): Promise<string[]> {
  if ((input.platform ?? process.platform) === 'linux') return installSystemdService(input);
  await installLaunchAgent(input);
  return [];
}
// The plist has no --config: the service reads <Vibench home>/dispatcher.toml, found from the HOME (and, when
// not the default, VIBENCH_HOME) the plist sets. A config at the old location is moved there first.
// ProcessType, and VIBENCH_PROCESS_TYPE that tells the Dispatcher so (agents/priority.ts): as in the installed host's
// plists (apps/cli src/admin/launchd.ts). Without them the Dispatcher and its Agents run as background work.
async function installLaunchAgent(input: ServiceInput): Promise<void> {
  const paths = vibenchPaths(input.vibenchHome);
  const directory = join(input.home, 'Library/LaunchAgents'), logs = paths.logs;
  const file = join(directory, LABEL + '.plist');
  // Both before anything is written.
  const launchctl = launchctlFor(input);
  const target = `gui/${input.uid}/${LABEL}`;
  const run = (args: string[]) => Bun.spawnSync([launchctl, ...args], { env: { ...process.env, HOME: input.home, PATH: input.path }, timeout: 5000 });
  const printed = run(['print', target]);
  const loaded = printed.exitCode === 0;
  if (loaded) refuseForeign(printed.stdout.toString(), file, input);
  mkdirSync(directory, { recursive: true }); mkdirSync(input.vibenchHome, { recursive: true, mode: 0o700 }); mkdirSync(logs, { recursive: true, mode: 0o700 });
  moveLegacyConfig(input);
  const vibenchHome = isDefaultVibenchHome(input.vibenchHome, input.home) ? '' : `<key>VIBENCH_HOME</key><string>${xml(input.vibenchHome)}</string>`;
  const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>${xml(input.executable)}</string></array>
<key>ProcessType</key><string>Interactive</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>EnvironmentVariables</key><dict><key>HOME</key><string>${xml(input.home)}</string><key>PATH</key><string>${xml(input.path)}</string>${vibenchHome}<key>VIBENCH_PROCESS_TYPE</key><string>Interactive</string></dict>
<key>StandardOutPath</key><string>${xml(join(logs, 'dispatcher.stdout.log'))}</string>
<key>StandardErrorPath</key><string>${xml(join(logs, 'dispatcher.stderr.log'))}</string>
</dict></plist>
`;
  const changed = !existsSync(file) || readFileSync(file, 'utf8') !== text;
  const temp = file + '.' + process.pid; writeFileSync(temp, text, { mode: 0o600 }); renameSync(temp, file);
  const checked = (args: string[]) => {
    const result = run(args);
    if (result.exitCode !== 0) throw new Error(`launchctl ${args[0]} failed: ${result.stderr.toString()}`);
  };
  // kickstart alone does not reload a changed PATH/plist from disk.
  if (loaded && changed) {
    checked(['bootout', target]);
    // bootout acknowledges the request before a SIGTERMed KeepAlive job disappears.
    // bootstrap during that interval fails with macOS error 5.
    const deadline = performance.now() + (input.bootoutTimeoutMs ?? 10_000);
    while (true) {
      const status = run(['print', target]);
      if (status.exitCode === 113) break; // launchctl: service not found in this domain
      if (status.exitCode !== 0) throw new Error(`launchctl print failed: ${status.stderr.toString()}`);
      if (performance.now() >= deadline) throw new Error(`Timed out waiting for launchctl bootout: ${target}`);
      await Bun.sleep(100);
    }
  }
  if (!loaded || changed) checked(['bootstrap', `gui/${input.uid}`, file]);
  else checked(['kickstart', '-k', target]);
}

/**
 * The launchctl in PATH: the real one only for the account's own home. The label is the same in every home, so an
 * installation in a temporary one that has lost its stand-in would replace the service the person uses.
 */
function launchctlFor(input: ServiceInput): string {
  const launchctl = Bun.which('launchctl', { PATH: input.path });
  if (!launchctl) throw new Error('launchctl not found in PATH');
  const account = accountHome(), found = statSync(launchctl), real = statSync('/bin/launchctl');
  if (found.ino === real.ino && found.dev === real.dev && realPath(input.home) !== realPath(account))
    throw new Error(`HOME (${input.home}) is not the home directory of this account (${account}), whose background services are not touched from there. Nothing was changed`);
  return launchctl;
}

/**
 * Throws when the job launchd has under our label was loaded from another plist or keeps its files in another Vibench
 * home: launchd has one job of a name for the whole account. What it does not say is not held against the job.
 */
function refuseForeign(print: string, file: string, input: ServiceInput): void {
  const plist = /^\tpath = (.*)$/m.exec(print)?.[1];
  const environment = /^\tenvironment = \{\n((?:\t\t.*\n)*)\t\}$/m.exec(print)?.[1] ?? '';
  const value = (name: string) => new RegExp(`^\\t\\t${name} => (.*)$`, 'm').exec(environment)?.[1];
  const home = value('HOME');
  const root = home && resolveVibenchHome({ VIBENCH_HOME: value('VIBENCH_HOME') }, home);
  const theirs = plist && realPath(plist) !== realPath(file) ? plist : root && realPath(root) !== realPath(input.vibenchHome) ? root : undefined;
  if (theirs)
    throw new Error(`the background service ${LABEL} belongs to another Vibench installation (${theirs}). Nothing was changed. If that one is no longer used, run: launchctl bootout gui/${input.uid}/${LABEL}`);
}

/**
 * A device paired before the Vibench home keeps its config at ~/.config/vibench/dispatcher.toml (plan D5).
 * Moved as it is (same bytes, same mode) when the default Vibench home has none; never into another home.
 */
function moveLegacyConfig(input: ServiceInput): void {
  const legacy = legacyConfigPath(input.home), target = vibenchPaths(input.vibenchHome).dispatcherToml;
  if (!isDefaultVibenchHome(input.vibenchHome, input.home) || existsSync(target) || !existsSync(legacy)) return;
  renameSync(legacy, target);
}
