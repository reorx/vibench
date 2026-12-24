import { afterAll, afterEach, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { resolveVibenchHome } from '@vibench/home';
import { legacyConfigPath, loadConfig } from '../src/config.ts';
import { installService } from '../src/service.ts';
import { selfUpdate } from '../src/self-update.ts';
const homes: string[] = [];
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(true); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
function home() { const h = mkdtempSync(join(tmpdir(), 'vibench-g-')); homes.push(h); return h; }
for (const state of ['delayed', 'stuck', 'error'])
  it(`waits for bootout completion before bootstrap: ${state}`, async () => {
    const h = home(),
      bin = join(h, 'fake');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'launchctl'),
      `#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/calls"
case "$1" in
  print)
    if [ -f "$HOME/unloading" ]; then
      ${state === 'error' ? 'echo permission-denied >&2; exit 1' : ''}
      ${state === 'delayed' ? 'if [ -f "$HOME/polled" ]; then rm -f "$HOME/unloading" "$HOME/loaded"; exit 113; fi; touch "$HOME/polled"' : ''}
      exit 0
    fi
    [ -f "$HOME/loaded" ] && exit 0
    exit 113 ;;
  bootout) touch "$HOME/unloading" ;;
  bootstrap)
    if [ -f "$HOME/unloading" ]; then echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; fi
    touch "$HOME/loaded" ;;
esac
`,
      { mode: 0o700 },
    );
    const input = { home: h, vibenchHome: join(h, '.vibench'), executable: join(h, 'dispatcher'), path: bin + ':/usr/bin:/bin', uid: 1 };
    await installService(input);
    writeFileSync(join(h, 'calls'), '');
    const reload = installService({ ...input, path: input.path + ':/new-tools', ...(state === 'stuck' ? { bootoutTimeoutMs: 100 } : {}) });
    if (state === 'delayed') {
      await reload;
      const calls = readFileSync(join(h, 'calls'), 'utf8').trim().split('\n');
      expect(calls.map((call) => call.split(' ')[0])).toEqual(['print', 'bootout', 'print', 'print', 'bootstrap']);
    } else {
      await expect(reload).rejects.toThrow(
        state === 'stuck' ? 'Timed out waiting for launchctl bootout' : 'permission-denied',
      );
      expect(readFileSync(join(h, 'calls'), 'utf8')).not.toContain('bootstrap');
    }
  }, 15000);
it('installs escaped plist, snapshots PATH and uses fake launchctl bootstrap then kickstart', async () => {
  const h = home(), bin = join(h, 'fake'); mkdirSync(bin);
  writeFileSync(join(bin, 'launchctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/calls"\nif [ "$1" = print ]; then test -f "$HOME/loaded"; else touch "$HOME/loaded"; fi\n', { mode: 0o700 });
  const input = { home: h, vibenchHome: join(h, '.vibench'), executable: join(h, 'bin & tools/dispatcher'), path: bin + ':/usr/bin:/bin', uid: 1 };
  await installService(input); await installService(input);
  const plist = readFileSync(join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist'), 'utf8');
  expect(plist).toContain('bin &amp; tools/dispatcher'); expect(plist).toContain(input.path);
  expect(plist).toContain('<key>RunAtLoad</key><true/>'); expect(plist).toContain('<key>KeepAlive</key><true/>');
  const calls = readFileSync(join(h, 'calls'), 'utf8');
  expect(calls).toContain(`bootstrap gui/1 ${h}/Library/LaunchAgents/com.vibench.dispatcher.plist`);
  expect(calls).toContain('kickstart -k gui/1/com.vibench.dispatcher');
});
for (const failure of ['protocol', 'checksum', 'http', 'reason', 'none']) it(`self-update validates ${failure}, preserves old binary on failure and backs off across restarts`, async () => {
  const h = home(), executable = join(h, 'dispatcher'), stateDir = join(h, 'state');
  writeFileSync(executable, 'old'); const bytes = Buffer.from('new executable'); let requests = 0;
  const server = Bun.serve({ port: 0, fetch() { requests++; return new Response(bytes, { status: failure === 'http' ? 503 : 200, headers: {
    'X-Vibench-Protocol': failure === 'protocol' ? '7' : '8',
    'X-Vibench-Sha256': failure === 'checksum' ? 'bad' : createHash('sha256').update(bytes).digest('hex'),
  } }); } }); servers.push(server);
  const input = { serverUrl: `ws://127.0.0.1:${server.port}/dispatcher/ws`, executable, stateDir, reason: failure === 'reason' ? 'unparseable' : 'server speaks protocol version 8', now: 1000 };
  if (failure === 'none') {
    expect(await selfUpdate(input)).toBe('updated');
    expect(readFileSync(executable, 'utf8')).toBe('new executable'); expect(statSync(executable).mode & 0o777).toBe(0o700);
  } else {
    await expect(selfUpdate(input)).rejects.toThrow();
    expect(readFileSync(executable, 'utf8')).toBe('old');
    const before = requests;
    expect(await selfUpdate({ ...input, now: 600_999 })).toBe('backoff'); expect(requests).toBe(before);
    await expect(selfUpdate({ ...input, now: 601_000 })).rejects.toThrow();
    expect(existsSync(join(stateDir, 'self-update-backoff.json'))).toBe(true);
  }
});
/**
 * A launchctl that records its calls in $HOME/calls; `print` succeeds once something was bootstrapped. One
 * file for the tests below (installService gives it each test's HOME): every new executable costs a malware
 * scan on its first run.
 */
const shared = mkdtempSync(join(tmpdir(), 'vibench-g-launchctl-'));
afterAll(() => rmSync(shared, { recursive: true, force: true }));
writeFileSync(join(shared, 'launchctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/calls"\nif [ "$1" = print ]; then test -f "$HOME/loaded" || exit 113; elif [ "$1" = bootout ]; then rm -f "$HOME/loaded"; else touch "$HOME/loaded"; fi\n', { mode: 0o700 });
const launchctlPath = shared + ':/usr/bin:/bin';
/** The plist as launchd reads it, through plutil: also checks that it is well formed. */
function readPlist(h: string): { ProcessType?: string; ProgramArguments: string[]; EnvironmentVariables: Record<string, string>; StandardOutPath: string; StandardErrorPath: string } {
  const result = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist')]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}
it('the plist has no --config, logs under the Vibench home, and HOME is all launchd needs to find the config', async () => {
  const h = home(), root = join(h, '.vibench'), path = launchctlPath, executable = join(root, 'bin/vibench-dispatcher');
  mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'dispatcher.toml'), 'server_url = "http://127.0.0.1:9"\ntoken = "t"\n');
  await installService({ home: h, vibenchHome: root, executable, path, uid: 1 });
  const plist = readPlist(h);
  expect(plist.ProgramArguments).toEqual([executable]);
  expect(plist.ProcessType).toBe('Interactive');
  expect(plist.EnvironmentVariables).toEqual({ HOME: h, PATH: path, VIBENCH_PROCESS_TYPE: 'Interactive' });
  expect(plist.StandardOutPath).toBe(join(root, 'logs/dispatcher.stdout.log'));
  expect(plist.StandardErrorPath).toBe(join(root, 'logs/dispatcher.stderr.log'));
  expect(statSync(join(root, 'logs')).mode & 0o777).toBe(0o700);
  expect(existsSync(join(h, '.config'))).toBe(false);
  // Started by launchd with only these variables and no --config: Bun's homedir() is the plist's HOME, not the
  // working directory, and from it the default Vibench home and its dispatcher.toml.
  const child = Bun.spawnSync([process.execPath, '-e', 'process.stdout.write(require("node:os").homedir())'], { env: plist.EnvironmentVariables, cwd: '/' });
  const osHome = child.stdout.toString();
  expect(osHome).toBe(h);
  const env = plist.EnvironmentVariables;
  expect(loadConfig({ argv: plist.ProgramArguments.slice(1), env, home: osHome, vibenchHome: resolveVibenchHome(env, osHome) }).configPath).toBe(join(root, 'dispatcher.toml'));
});
it('a non-default Vibench home goes into the plist as VIBENCH_HOME', async () => {
  const h = home(), root = join(h, 'vibench & home'), path = launchctlPath;
  await installService({ home: h, vibenchHome: root, executable: join(root, 'bin/vibench-dispatcher'), path, uid: 1 });
  const plist = readPlist(h);
  expect(plist.EnvironmentVariables).toEqual({ HOME: h, PATH: path, VIBENCH_HOME: root, VIBENCH_PROCESS_TYPE: 'Interactive' });
  expect(plist.StandardErrorPath).toBe(join(root, 'logs/dispatcher.stderr.log'));
  expect(resolveVibenchHome(plist.EnvironmentVariables, h)).toBe(root);
});
it('the install script always passes VIBENCH_HOME; $HOME/.vibench in any spelling is still the default home', async () => {
  // dispatcher-install.ts runs `VIBENCH_HOME="$HOME/.vibench" … service install` even when the user set nothing.
  const h = home(), legacy = legacyConfigPath(h);
  mkdirSync(dirname(legacy), { recursive: true }); writeFileSync(legacy, 'token = "old"\n', { mode: 0o600 });
  for (const [osHome, value] of [[h, `${h}/.vibench`], [h, `${h}//.vibench/`], [h, '~/.vibench'], [`${h}/`, `${h}/.vibench`]] as const) {
    const vibenchHome = resolveVibenchHome({ VIBENCH_HOME: value }, osHome);
    await installService({ home: osHome, vibenchHome, executable: join(vibenchHome, 'bin/vibench-dispatcher'), path: launchctlPath, uid: 1 });
    expect(Object.keys(readPlist(h).EnvironmentVariables).sort()).toEqual(['HOME', 'PATH', 'VIBENCH_PROCESS_TYPE']);
  }
  expect(readFileSync(join(h, '.vibench', 'dispatcher.toml'), 'utf8')).toBe('token = "old"\n');
  expect(existsSync(legacy)).toBe(false);
});
it('moves a config at the old location into the default Vibench home, keeping its bytes and mode', async () => {
  const h = home(), root = join(h, '.vibench'), path = launchctlPath, legacy = legacyConfigPath(h);
  const content = 'server_url = "http://127.0.0.1:9"\ntoken = "secret"\ndispatcher_id = "dsp_orbit"\nauto_update = true\n';
  mkdirSync(dirname(legacy), { recursive: true }); writeFileSync(legacy, content, { mode: 0o600 });
  await installService({ home: h, vibenchHome: root, executable: join(root, 'bin/vibench-dispatcher'), path, uid: 1 });
  expect(existsSync(legacy)).toBe(false);
  expect(readFileSync(join(root, 'dispatcher.toml'), 'utf8')).toBe(content);
  expect(statSync(join(root, 'dispatcher.toml')).mode & 0o777).toBe(0o600);
  expect(statSync(root).mode & 0o777).toBe(0o700);
});
it('leaves the old config alone when the Vibench home already has one, or is not the default', async () => {
  for (const which of ['both', 'other-home'] as const) {
    const h = home(), root = which === 'both' ? join(h, '.vibench') : join(h, '.vibench.dev'), path = launchctlPath, legacy = legacyConfigPath(h);
    mkdirSync(dirname(legacy), { recursive: true }); writeFileSync(legacy, 'token = "old"\n', { mode: 0o600 });
    if (which === 'both') { mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'dispatcher.toml'), 'token = "new"\n'); }
    await installService({ home: h, vibenchHome: root, executable: join(root, 'bin/vibench-dispatcher'), path, uid: 1 });
    expect(readFileSync(legacy, 'utf8')).toBe('token = "old"\n');
    expect(existsSync(join(root, 'dispatcher.toml'))).toBe(which === 'both');
  }
});
it('reloads a running service whose old plist still has --config <old location>', async () => {
  const h = home(), root = join(h, '.vibench'), path = launchctlPath, executable = join(root, 'bin/vibench-dispatcher');
  const legacy = legacyConfigPath(h); mkdirSync(dirname(legacy), { recursive: true }); writeFileSync(legacy, 'token = "t"\n', { mode: 0o600 });
  const file = join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist'); mkdirSync(dirname(file), { recursive: true });
  // What service install wrote before the Vibench home, loaded and running.
  writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>com.vibench.dispatcher</string><key>ProgramArguments</key><array><string>${executable}</string><string>--config</string><string>${legacy}</string></array></dict></plist>\n`);
  writeFileSync(join(h, 'loaded'), '');
  await installService({ home: h, vibenchHome: root, executable, path, uid: 1 });
  const calls = readFileSync(join(h, 'calls'), 'utf8').trim().split('\n').map((call) => call.split(' ')[0]);
  expect(calls).toEqual(['print', 'bootout', 'print', 'bootstrap']);
  expect(readPlist(h).ProgramArguments).toEqual([executable]);
  expect(existsSync(join(root, 'dispatcher.toml'))).toBe(true);
});
it('reloads a running service whose plist has no ProcessType yet', async () => {
  // An automatic update replaces the binary only: the plist gets it when service install runs again.
  const h = home(), root = join(h, '.vibench');
  const input = { home: h, vibenchHome: root, executable: join(root, 'bin/vibench-dispatcher'), path: launchctlPath, uid: 1 };
  await installService(input);
  const file = join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist'), text = readFileSync(file, 'utf8');
  writeFileSync(file, text.replace('<key>ProcessType</key><string>Interactive</string>\n', '').replace('<key>VIBENCH_PROCESS_TYPE</key><string>Interactive</string>', ''));
  expect(readPlist(h).ProcessType).toBeUndefined();
  rmSync(join(h, 'calls'));
  await installService(input);
  expect(readPlist(h).ProcessType).toBe('Interactive');
  expect(readFileSync(join(h, 'calls'), 'utf8').trim().split('\n').map((call) => call.split(' ')[0])).toEqual(['print', 'bootout', 'print', 'bootstrap']);
});
/** What launchctl print says of a job, as far as the installer reads it (macOS 26.5). */
const printed = (plist: string, environment: Record<string, string>) =>
  `gui/1/com.vibench.dispatcher = {\n\tpath = ${plist}\n\tstate = running\n\n\tprogram = /somewhere/vibench-dispatcher\n` +
  `\tinherited environment = {\n\t\tVIBENCH_HOME => /inherited\n\t}\n\n` +
  `\tenvironment = {\n${Object.entries(environment).map(([name, value]) => `\t\t${name} => ${value}\n`).join('')}\t}\n}\n`;
/** A launchctl whose print answers with $HOME/loaded. */
const answering = mkdtempSync(join(tmpdir(), 'vibench-g-launchctl-'));
afterAll(() => rmSync(answering, { recursive: true, force: true }));
writeFileSync(join(answering, 'launchctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/calls"\ncase "$1" in print) cat "$HOME/loaded" 2>/dev/null || exit 113 ;; bootout) rm "$HOME/loaded" ;; esac\n', { mode: 0o700 });
const everything = (h: string) => readdirSync(h, { recursive: true }).map(String).sort();
for (const [who, job] of [
  ['another HOME', (h: string) => printed('/Users/someone/Library/LaunchAgents/com.vibench.dispatcher.plist', { HOME: '/Users/someone', PATH: `${h}/bin` })],
  ['another VIBENCH_HOME', (h: string) => printed(join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist'), { HOME: h, VIBENCH_HOME: join(h, '.vibench.dev') })],
  ['the default Vibench home', (h: string) => printed(join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist'), { HOME: h })],
] as const)
  it(`leaves the service of an installation with ${who} alone: launchd has one job of this name per account`, async () => {
    const h = home(), root = join(h, 'mine');
    writeFileSync(join(h, 'loaded'), job(h));
    const file = join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist'); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'theirs');
    const before = everything(h);
    const install = installService({ home: h, vibenchHome: root, executable: join(root, 'bin/vibench-dispatcher'), path: `${answering}:/usr/bin:/bin`, uid: 1 });
    await expect(install).rejects.toThrow('belongs to another Vibench installation');
    expect(readFileSync(join(h, 'calls'), 'utf8')).toBe('print gui/1/com.vibench.dispatcher\n');
    expect(readFileSync(file, 'utf8')).toBe('theirs');
    expect(everything(h)).toEqual([...before, 'calls'].sort());
  });
for (const root of ['.vibench', 'elsewhere'])
  it(`reloads its own service in ${root}, wherever the program it ran was`, async () => {
    const h = home(), file = join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist');
    // Links on the way to it, as in /tmp and /var, are the same place.
    writeFileSync(join(h, 'loaded'), printed(realpathSync(h) + file.slice(h.length), { HOME: h, ...(root === '.vibench' ? {} : { VIBENCH_HOME: join(realpathSync(h), root) }) }));
    await installService({ home: h, vibenchHome: join(h, root), executable: join(h, 'dispatcher'), path: `${answering}:/usr/bin:/bin`, uid: 1 });
    expect(readFileSync(join(h, 'calls'), 'utf8').trim().split('\n').map((call) => call.split(' ')[0])).toEqual(['print', 'bootout', 'print', 'bootstrap']);
  });
for (const way of ['in PATH', 'through a link'])
  it(`without a stand-in, a HOME that is not the account’s own never reaches the real launchctl: ${way}`, async () => {
    const h = home(), root = join(h, '.vibench'), links = home();
    symlinkSync('/bin/launchctl', join(links, 'launchctl'));
    const install = installService({ home: h, vibenchHome: root, executable: join(root, 'bin/vibench-dispatcher'), path: way === 'in PATH' ? '/usr/bin:/bin' : links, uid: 1 });
    await expect(install).rejects.toThrow('is not the home directory of this account');
    expect(everything(h)).toEqual([]);
  });
it('refreshes a loaded service when PATH changes and exposes launchctl failures', async () => {
  const h = home(), bin = join(h, 'fake'); mkdirSync(bin);
  writeFileSync(join(bin, 'launchctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/calls"\nif [ -f "$HOME/fail" ]; then echo refused >&2; exit 1; fi\nif [ "$1" = print ]; then test -f "$HOME/loaded" || exit 113; elif [ "$1" = bootout ]; then rm -f "$HOME/loaded"; else touch "$HOME/loaded"; fi\n', { mode: 0o700 });
  const input = { home: h, vibenchHome: join(h, '.vibench'), executable: join(h, 'dispatcher'), path: bin + ':/usr/bin:/bin', uid: 1 };
  await installService(input); await installService({ ...input, path: input.path + ':/new-tools' });
  expect(readFileSync(join(h, 'calls'), 'utf8')).toContain('bootout gui/1/com.vibench.dispatcher');
  expect(readFileSync(join(h, 'Library/LaunchAgents/com.vibench.dispatcher.plist'), 'utf8')).toContain('/new-tools');
  writeFileSync(join(h, 'fail'), '');
  await expect(installService(input)).rejects.toThrow('refused');
});
it('self-update writes the version the Server gives next to the new binary; without one a stale one goes; a failure keeps both', async () => {
  const h = home(), executable = join(h, 'vibench-dispatcher'), stateDir = join(h, 'state'), label = `${executable}.version`;
  const bytes = Buffer.from('new executable');
  let version: string | null = '0.16.0-local.202611131200', sha = createHash('sha256').update(bytes).digest('hex');
  const server = Bun.serve({ port: 0, fetch: () => new Response(bytes, { headers: {
    'X-Vibench-Protocol': '8', 'X-Vibench-Sha256': sha, ...(version === null ? {} : { 'X-Vibench-Version': version }),
  } }) }); servers.push(server);
  const input = { serverUrl: `ws://127.0.0.1:${server.port}/dispatcher/ws`, executable, stateDir, reason: 'server speaks protocol version 8', now: 1000 };
  writeFileSync(executable, 'old'); writeFileSync(label, '0.1.0\n');
  expect(await selfUpdate(input)).toBe('updated');
  expect(readFileSync(executable, 'utf8')).toBe('new executable');
  expect(readFileSync(label, 'utf8')).toBe('0.16.0-local.202611131200\n');
  expect(readdirSync(h).sort()).toEqual(['state', 'vibench-dispatcher', 'vibench-dispatcher.version']);
  sha = 'bad'; writeFileSync(executable, 'old');
  await expect(selfUpdate({ ...input, now: 2000 })).rejects.toThrow('checksum');
  expect(readFileSync(executable, 'utf8')).toBe('old');
  expect(readFileSync(label, 'utf8')).toBe('0.16.0-local.202611131200\n');
  version = null; sha = createHash('sha256').update(bytes).digest('hex');
  expect(await selfUpdate({ ...input, now: 700_000 })).toBe('updated');
  expect(existsSync(label)).toBe(false);
  // A version header that is not one counts as none.
  version = 'latest'; writeFileSync(label, '0.1.0\n');
  expect(await selfUpdate({ ...input, now: 800_000 })).toBe('updated');
  expect(existsSync(label)).toBe(false);
});
