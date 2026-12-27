// `vibench service use-app [--undo]` (onboarding phase 1 step 5): switch the host's Dispatcher between
// the legacy CLI identity (`bin/vibench service-run dispatcher`) and `Vibench.app` (`dev.vibench.host`),
// using fake launchctl, fake ServiceControl, permission-probe stand-ins, and a controllable clock.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  permissionId,
  type PermissionCheck,
  type PermissionId,
  type PermissionRequest,
  type PermissionResult,
} from '@vibench/protocol';
import {
  agentEntries as dispatcherAgentEntries,
  protectedLocations as dispatcherProtectedLocations,
  protectedTargets as dispatcherProtectedTargets,
} from '../../../dispatcher/src/privacy.ts';
import { runAdmin } from '../../src/admin/cli.ts';
import { SESSION_REFUSAL } from '../../src/admin/commands.ts';
import {
  APP_BUNDLE_ID,
  LABELS,
  PROBE_LABEL,
  plistContent,
  plistPath,
  probePlistContent,
  writePlist,
  type Launchctl,
  type ServiceName,
  type ServiceState,
} from '../../src/admin/launchd.ts';
import type { PermissionReport } from '../../src/admin/owner.ts';
import { launchdServices, plistPathValue, plistProgramArguments, type ServiceControl } from '../../src/admin/services.ts';
import { writeMarker } from '../../src/admin/state.ts';
import { unattended } from '../../src/admin/unattended.ts';
import {
  agentConfigEntries,
  createLaunchdAppProbe,
  discoverProtectedConfigTargets,
  protectedLocations,
  useAppCommand,
  type AppProbeClient,
  type ConfigAccess,
  type UseAppClock,
} from '../../src/admin/use-app.ts';
import { run, sessionEnv, tempDir } from '../support/run.ts';
import { fixedSystem, testContext } from './support/context.ts';
import { buildPackage, installFake, writeTestConfig } from './support/fake-package.ts';
import { listedLaunchd } from './support/listed-launchd.ts';

const work = tempDir('vb-use-app-');
afterAll(() => work.remove());
let count = 0;
const freshRoot = () => {
  const dir = join(work.path, String(++count));
  mkdirSync(dir, { recursive: true });
  return dir;
};

const FAKE_PROBE_SCRIPT = join(import.meta.dirname, '../../../dispatcher/test/support/fake-permission-probe.ts');

/** Controllable clock: sleep advances virtual time immediately with zero real wait (R3). */
function fakeClock(startMs = 1_700_000_000_000): UseAppClock & { sleptMs: number; advance(ms: number): void } {
  let current = startMs;
  const clock = {
    sleptMs: 0,
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    sleep: async (ms: number) => {
      clock.sleptMs += ms;
      current += ms;
    },
  };
  return clock;
}

type StatusMap = Partial<Record<PermissionId, 'granted' | 'denied' | 'not_determined' | 'unknown'>>;

function makeCheck(
  holder: { name: string; path: string; bundleId: string | null },
  overrides: StatusMap = {},
  screenLocked = false,
): PermissionCheck {
  return {
    holder,
    screenLocked,
    items: permissionId.options.map((id) => ({
      id,
      status:
        overrides[id] ??
        (id === 'local_network' || id === 'developer_tools' ? 'unknown' : 'not_determined'),
    })),
  };
}

function makeReport(
  holder: { name: string; path: string; bundleId: string | null },
  overrides: StatusMap = {},
  screenLocked = false,
): PermissionReport {
  return { ...makeCheck(holder, overrides, screenLocked), checkedAt: '2026-12-18T00:00:00.000Z' };
}

interface FakeServiceControl extends ServiceControl {
  calls: Array<{ op: 'start' | 'stop' | 'disable'; service: ServiceName; keepPlist?: boolean }>;
  running: Record<ServiceName, boolean>;
  failStart?: (attempt: number) => Error | undefined;
  failStop?: (attempt: number) => Error | undefined;
}

function makeServices(initial: Partial<Record<ServiceName, boolean>> = {}): FakeServiceControl {
  let startCount = 0;
  let stopCount = 0;
  const ctrl: FakeServiceControl = {
    calls: [],
    running: { server: initial.server ?? true, dispatcher: initial.dispatcher ?? true },
    start: async (service, options) => {
      ctrl.calls.push({ op: 'start', service, keepPlist: options?.keepPlist });
      startCount++;
      const err = ctrl.failStart?.(startCount);
      if (err) throw err;
      ctrl.running[service] = true;
    },
    stop: async (service) => {
      ctrl.calls.push({ op: 'stop', service });
      stopCount++;
      const err = ctrl.failStop?.(stopCount);
      if (err) throw err;
      ctrl.running[service] = false;
    },
    disable: async (service) => {
      ctrl.calls.push({ op: 'disable', service });
      ctrl.running[service] = false;
    },
    loaded: (service) => ctrl.running[service],
  };
  return ctrl;
}

function setupInstalled(
  options: {
    appVersion?: string;
    installAppFirst?: boolean;
    plistMode?: 'cli' | 'app' | 'none';
    customPath?: string;
    customPlistComment?: string;
    answers?: string[];
    interactive?: boolean;
    signing?: { identity: string; teamId: string } | null;
    system?: ReturnType<typeof fixedSystem>;
    healthSeconds?: number;
  } = {},
) {
  const root = freshRoot();
  const home = join(root, 'h');
  const pkgDir = join(root, 'p');
  mkdirSync(pkgDir, { recursive: true });
  const pkg = buildPackage(pkgDir, {
    version: '0.33.11-local.202612180001',
    migrations: 2,
    appVersion: options.appVersion === '' ? undefined : (options.appVersion ?? '1'),
    signing: options.signing ?? null,
    node: false,
  });
  installFake(home, pkg);
  writeTestConfig(home, [4630, 4638], {
    'service.health_seconds': String(options.healthSeconds ?? 5),
  });
  writeFileSync(
    join(home, 'dispatcher.toml'),
    'server_url = "http://127.0.0.1:4630"\ntoken = "tok_a"\ndispatcher_id = "dsp_host"\ndispatcher_name = "host"\nclaude_proxy = "none"\n',
    { mode: 0o600 },
  );
  const services = makeServices();
  const made = testContext(home, {
    answers: options.answers ?? [],
    interactive: options.interactive ?? true,
    services,
    system: options.system,
  });
  const { ctx, osHome } = made;
  const appExe = join(ctx.paths.app, 'Contents/MacOS/Vibench');
  const cliExe = join(ctx.paths.bin, 'vibench');
  if (options.installAppFirst !== false && options.appVersion !== '') {
    mkdirSync(dirname(appExe), { recursive: true });
    writeFileSync(
      join(ctx.paths.app, 'Contents/Info.plist'),
      `<plist version="1.0"><dict><key>CFBundleVersion</key><string>${options.appVersion ?? '1'}</string></dict></plist>`,
    );
    writeFileSync(appExe, options.appVersion ?? '1', { mode: 0o755 });
  }
  const path = options.customPath ?? '/opt/custom/bin:/usr/bin:/bin';
  const dispatcherPlist = plistPath(osHome, LABELS.dispatcher);
  if (options.plistMode !== 'none') {
    let xml =
      options.plistMode === 'app'
        ? plistContent({
            service: 'dispatcher',
            home,
            osHome,
            path,
            program: [appExe, 'dispatcher'],
            associatedBundle: APP_BUNDLE_ID,
          })
        : plistContent({ service: 'dispatcher', home, osHome, path });
    if (options.customPlistComment) {
      xml = xml.replace('<dict>', `<!-- ${options.customPlistComment} -->\n<dict>`);
    }
    writePlist(dispatcherPlist, xml);
  }
  return {
    ...made,
    root,
    home,
    services,
    dispatcherPlist,
    appExe,
    cliExe,
    path,
    cliHolder: { name: 'vibench', path: cliExe, bundleId: null },
    appHolder: { name: 'Vibench', path: ctx.paths.app, bundleId: APP_BUNDLE_ID },
  };
}

describe('CLI guards and argument parsing for service use-app', () => {
  test('refused inside a Vibench session for both use-app and --undo, touching nothing', async () => {
    for (const args of [
      ['service', 'use-app'],
      ['service', 'use-app', '--undo'],
    ]) {
      const home = freshRoot();
      const res = await run(args, {
        ...sessionEnv('http://127.0.0.1:1'),
        HOME: home,
        VIBENCH_HOME: join(home, 'vh'),
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      });
      expect(res.code).toBe(1);
      expect(res.stdout).toBe('');
      expect(res.stderr).toBe(`vibench：${SESSION_REFUSAL}\n`);
    }
  });

  test('rejects --yes, extra service name, --undo on other service actions, non-interactive terminal, and interrupted upgrade', async () => {
    const host = setupInstalled({ plistMode: 'cli', interactive: false });
    const sources = {
      env: { ...host.ctx.env, VIBENCH_HOME: host.home },
      osHome: host.osHome,
      execPath: process.execPath,
      compiled: false,
    };
    const original = readFileSync(host.dispatcherPlist, 'utf8');

    const captureErr = async (argv: string[]) => {
      let captured = '';
      const origWrite = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string | Uint8Array) => {
        captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      }) as typeof process.stderr.write;
      try {
        const code = await runAdmin(argv, sources, () => host.ctx);
        return { code, stderr: captured };
      } finally {
        process.stderr.write = origWrite;
      }
    };

    const yesRes = await captureErr(['service', 'use-app', '--yes']);
    expect(yesRes.code).toBe(1);
    expect(yesRes.stderr).toContain('不支持 --yes');

    const undoYesRes = await captureErr(['service', 'use-app', '--undo', '--yes']);
    expect(undoYesRes.code).toBe(1);
    expect(undoYesRes.stderr).toContain('不支持 --yes');

    const extraRes = await captureErr(['service', 'use-app', 'dispatcher']);
    expect(extraRes.code).toBe(1);
    expect(extraRes.stderr).toContain('不接受服务名');

    const badUndoRes = await captureErr(['service', 'restart', '--undo']);
    expect(badUndoRes.code).toBe(1);
    expect(badUndoRes.stderr).toContain('--undo 只能和');

    // Non-interactive terminal rejected
    await expect(useAppCommand(host.ctx, { undo: false })).rejects.toThrow('交互终端');
    await expect(useAppCommand(host.ctx, { undo: true })).rejects.toThrow('交互终端');

    // Interrupted upgrade refused by runAdmin before dispatching
    writeMarker(host.ctx.paths, {
      kind: 'upgrade',
      from: '0.33.10',
      to: '0.33.11',
      previous: null,
      phase: 'switching',
      snapshot: null,
      snapshotMigrations: null,
      createdVersion: true,
      startedAt: '2026-12-18T00:00:00.000Z',
    });
    const interruptedRes = await captureErr(['service', 'use-app']);
    expect(interruptedRes.code).toBe(1);
    expect(interruptedRes.stderr).toContain('在「switching」阶段中断了');
    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(original);
    expect(host.services.calls).toEqual([]);
  });

  test('help lists vibench service use-app [--undo]', async () => {
    const all = await run(['help', '--all'], {});
    expect(all.code).toBe(0);
    expect(all.stdout).toContain('~/.vibench/bin/vibench service use-app [--undo]');
  });
});

describe('temporary LaunchAgent probe (com.vibench.permission-probe) and two-identity stand-in', () => {
  test('probePlistContent writes valid Apple plist with exact 2 ProgramArguments, AssociatedBundleIdentifiers, and no KeepAlive', () => {
    const dir = freshRoot();
    const plist = probePlistContent({
      home: join(dir, 'h'),
      osHome: join(dir, 'u'),
      path: '/opt/homebrew/bin:/usr/bin:/bin',
      program: [join(dir, 'h/Vibench.app/Contents/MacOS/Vibench'), 'permission-probe'],
      associatedBundle: APP_BUNDLE_ID,
      stdinPath: join(dir, 'in.json'),
      stdoutPath: join(dir, 'out.log'),
      stderrPath: join(dir, 'err.log'),
    });
    const file = join(dir, `${PROBE_LABEL}.plist`);
    writePlist(file, plist);
    const lint = Bun.spawnSync(['/usr/bin/plutil', '-lint', file], { stdout: 'pipe', stderr: 'pipe' });
    expect(lint.exitCode).toBe(0);
    expect(plistProgramArguments(file)).toEqual([
      join(dir, 'h/Vibench.app/Contents/MacOS/Vibench'),
      'permission-probe',
    ]);
    expect(plist).toContain(`<string>${PROBE_LABEL}</string>`);
    expect(plist).toContain('AssociatedBundleIdentifiers');
    expect(plist).toContain(`<string>${APP_BUNDLE_ID}</string>`);
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(plist).not.toContain('<key>KeepAlive</key>');
    expect(plist).not.toContain('<key>ProcessType</key>');
    expect(plist).toContain('<key>StandardInPath</key>');
    expect(plist).toContain('<key>StandardOutPath</key>');
  });

  test('createLaunchdAppProbe executes fake-permission-probe via StandardInPath/StandardOutPath, returns different identity from old Dispatcher, and cleans up on every exit path', async () => {
    const host = setupInstalled({ plistMode: 'cli' });
    const fakeStateFile = join(host.root, 'app-permissions.json');
    writeFileSync(
      fakeStateFile,
      JSON.stringify({
        holder: host.appHolder,
        screenLocked: false,
        items: { accessibility: 'not_determined', screen_recording: 'granted' },
        delayMs: 0,
      }),
    );

    const events: string[] = [];
    let activeJob: { plist: string; state: ServiceState } | undefined;
    let simulateHang = false;
    const probePlistFile = plistPath(host.osHome, PROBE_LABEL);

    // Fake launchctl that reads StandardInPath/StandardOutPath from the temporary plist and runs
    // the real fake-permission-probe.ts stand-in from T66.
    const fakeCtl: Launchctl = {
      bootstrap: (plist) => {
        events.push(`bootstrap:${plist}`);
        const args = plistProgramArguments(plist);
        expect(args).toEqual([host.appExe, 'permission-probe']);
        const text = readFileSync(plist, 'utf8');
        expect(text).not.toContain('<key>KeepAlive</key>');
        const stdinPath = text.match(/<key>StandardInPath<\/key><string>([^<]+)<\/string>/)?.[1]!;
        const stdoutPath = text.match(/<key>StandardOutPath<\/key><string>([^<]+)<\/string>/)?.[1]!;
        activeJob = { plist, state: { state: 'running', pid: 9999, runs: 1, path: plist } };
        if (simulateHang) {
          // Probe emits prompted and stays running until booted out.
          writeFileSync(stdoutPath, JSON.stringify({ outcome: 'prompted' }) + '\n');
          return;
        }
        const ran = Bun.spawnSync([process.execPath, FAKE_PROBE_SCRIPT], {
          stdin: readFileSync(stdinPath),
          stdout: 'pipe',
          stderr: 'pipe',
          env: { ...process.env, VIBENCH_FAKE_PERMISSIONS: fakeStateFile },
        });
        writeFileSync(stdoutPath, ran.stdout);
        activeJob = {
          plist,
          state: { state: 'not running', runs: 1, lastExitCode: ran.exitCode, path: plist },
        };
      },
      bootout: (label) => {
        events.push(`bootout:${label}`);
        const was = activeJob !== undefined && label === PROBE_LABEL;
        activeJob = undefined;
        return was;
      },
      stop: async (label) => {
        const wasLoaded = fakeCtl.bootout(label);
        return { wasLoaded, gone: true };
      },
      print: (label) => (label === PROBE_LABEL ? activeJob?.state : undefined),
      kickstart: () => {},
      enable: () => {},
      disable: () => {},
      printDisabled: () => null,
    };
    host.ctx.launchctl = fakeCtl;

    const clock = fakeClock();
    const probe = createLaunchdAppProbe(host.ctx, host.path, clock);

    // 1. Check: returns Vibench.app identity (distinct from old CLI identity) and cleans up plist
    const checked = await probe.check();
    expect(checked.holder).toEqual(host.appHolder);
    expect(checked.items.find((i) => i.id === 'accessibility')?.status).toBe('not_determined');
    expect(checked.items.find((i) => i.id === 'screen_recording')?.status).toBe('granted');
    expect(existsSync(probePlistFile)).toBe(false);
    expect(activeJob).toBeUndefined();

    // 2. Request: fake-permission-probe transitions accessibility -> granted
    const req = await probe.request({ id: 'accessibility', mode: 'ask' });
    expect(req).toEqual({ outcome: 'prompted', timedOut: false });
    expect(existsSync(probePlistFile)).toBe(false);

    const rechecked = await probe.check();
    expect(rechecked.items.find((i) => i.id === 'accessibility')?.status).toBe('granted');
    expect(existsSync(probePlistFile)).toBe(false);

    // 3. Request 120s timeout with controllable clock (no real sleep!) -> unloads & cleans up
    simulateHang = true;
    const beforeMs = clock.now();
    const timed = await probe.request({ id: 'automation_finder', mode: 'ask' });
    expect(timed).toEqual({ outcome: 'prompted', timedOut: true });
    expect(clock.now() - beforeMs).toBeGreaterThanOrEqual(120_000);
    expect(existsSync(probePlistFile)).toBe(false);
    expect(activeJob).toBeUndefined();

    // 4. Crash / invalid output -> throws and still cleans up plist & job
    simulateHang = false;
    writeFileSync(fakeStateFile, JSON.stringify({ crash: true }));
    await expect(probe.check()).rejects.toThrow();
    expect(existsSync(probePlistFile)).toBe(false);
    expect(activeJob).toBeUndefined();
  });

  test('createLaunchdAppProbe waits past macOS launchd xpcproxy startup state before reading output', async () => {
    const host = setupInstalled({ plistMode: 'cli' });
    const probePlistFile = plistPath(host.osHome, PROBE_LABEL);
    let stdoutPath = '';
    let polls = 0;
    let loaded = false;

    const fakeCtl: Launchctl = {
      bootstrap: (plist) => {
        const text = readFileSync(plist, 'utf8');
        stdoutPath = text.match(/<key>StandardOutPath<\/key><string>([^<]+)<\/string>/)?.[1]!;
        polls = 0;
        loaded = true;
      },
      bootout: () => {
        const was = loaded;
        loaded = false;
        return was;
      },
      stop: async () => ({ wasLoaded: fakeCtl.bootout(PROBE_LABEL), gone: true }),
      print: (label) => {
        if (label !== PROBE_LABEL || !loaded) return undefined;
        polls++;
        if (polls === 1) {
          // Exact real macOS 26.7.1 launchctl print state right after bootstrap: xpcproxy with runs = 1 and pid set
          return { state: 'xpcproxy', pid: 40550, runs: 1, path: probePlistFile };
        }
        if (polls === 2) {
          return { state: 'running', pid: 40550, runs: 1, path: probePlistFile };
        }
        writeFileSync(stdoutPath, JSON.stringify(makeCheck(host.appHolder, { accessibility: 'granted' })) + '\n');
        return { state: 'not running', runs: 1, lastExitCode: 0, path: probePlistFile };
      },
      kickstart: () => {},
      enable: () => {},
      disable: () => {},
      printDisabled: () => null,
    };
    host.ctx.launchctl = fakeCtl;

    const probe = createLaunchdAppProbe(host.ctx, host.path, fakeClock());
    const result = await probe.check();
    expect(result.holder).toEqual(host.appHolder);
    expect(result.items.find((i) => i.id === 'accessibility')?.status).toBe('granted');
    expect(existsSync(probePlistFile)).toBe(false);
    expect(loaded).toBe(false);
  });
});

describe('config readability target discovery matches apps/dispatcher/src/privacy.ts', () => {
  test('differential test: protectedLocations, agentConfigEntries, and symlink targets agree with privacy.ts', () => {
    const dir = freshRoot();
    const osHome = join(dir, 'user');
    const icloud = join(osHome, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
    const docs = join(osHome, 'Documents');
    mkdirSync(join(osHome, '.claude'), { recursive: true });
    mkdirSync(join(osHome, '.codex'), { recursive: true });
    mkdirSync(join(icloud, 'claude'), { recursive: true });
    mkdirSync(join(docs, 'codex'), { recursive: true });
    // Symlink Claude settings.json into iCloud Drive, Codex config.toml into Documents, CLAUDE.md local
    symlinkSync(join(icloud, 'claude', 'settings.json'), join(osHome, '.claude', 'settings.json'));
    symlinkSync(join(docs, 'codex', 'config.toml'), join(osHome, '.codex', 'config.toml'));
    writeFileSync(join(osHome, '.claude', 'CLAUDE.md'), '# local\n');

    expect(protectedLocations(osHome)).toEqual(dispatcherProtectedLocations(osHome));
    for (const env of [{}, { CLAUDE_CONFIG_DIR: join(osHome, '.claude-alt'), CODEX_HOME: join(osHome, '.codex-alt') }]) {
      for (const agent of ['claude', 'codex'] as const) {
        expect(agentConfigEntries(agent, osHome, env)).toEqual(dispatcherAgentEntries(agent, { home: osHome, env }));
      }
    }

    const ours = discoverProtectedConfigTargets(osHome, {});
    const expectedEntries = [
      ...dispatcherAgentEntries('claude', { home: osHome, env: {} }),
      ...dispatcherAgentEntries('codex', { home: osHome, env: {} }),
    ];
    const fromDispatcher = dispatcherProtectedTargets(expectedEntries, dispatcherProtectedLocations(osHome));
    expect(ours.map(({ entry, target, location }) => ({ entry, target, location }))).toEqual(fromDispatcher);
    expect(ours.map((t) => [t.agent, t.location.label])).toEqual([
      ['claude', 'iCloud Drive'],
      ['codex', 'Documents'],
    ]);
  });
});

describe('vibench service use-app (switching from CLI to Vibench.app)', () => {
  test('happy path: installs missing App without stopping services, lists missing permissions & protected config, grants via user actions, confirms with fresh session count, switches only Dispatcher, preserves PATH, verifies new holder', async () => {
    // Legacy upgrade left only current/app/Vibench.app, not <home>/Vibench.app
    const host = setupInstalled({
      plistMode: 'cli',
      installAppFirst: false,
      customPath: '/opt/my-tools/bin:/usr/bin:/bin',
      // 1 = grant FDA, '' = press Enter to recheck, 1s = open accessibility settings, '' = press Enter to recheck, y = confirm switch
      answers: ['1', '', '1s', '', 'y'],
    });
    // Put a Claude config symlink into iCloud Drive to verify config readability is checked separately!
    const icloudCfg = join(host.osHome, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'settings.json');
    mkdirSync(join(host.osHome, '.claude'), { recursive: true });
    symlinkSync(icloudCfg, join(host.osHome, '.claude', 'settings.json'));

    const clock = fakeClock();
    const appState: StatusMap = { full_disk_access: 'not_determined', accessibility: 'not_determined' };
    const requests: PermissionRequest[] = [];
    const configProbedBeforeFda: number[] = [];
    const configProbed: string[] = [];
    let switched = false;
    let checkCalls = 0;

    const appProbe: AppProbeClient = {
      check: async () => makeCheck(host.appHolder, appState),
      request: async (input) => {
        if (input.id === 'full_disk_access') configProbedBeforeFda.push(configProbed.length);
        requests.push(input);
        if (input.id === 'full_disk_access') {
          appState.full_disk_access = 'granted';
          return { outcome: 'settings_opened', timedOut: false };
        }
        appState[input.id] = 'granted';
        return { outcome: input.mode === 'settings' ? 'settings_opened' : 'prompted', timedOut: false };
      },
    };

    const origStart = host.services.start;
    host.services.start = async (service, options) => {
      await origStart(service, options);
      if (service === 'dispatcher') {
        const args = plistProgramArguments(host.dispatcherPlist);
        switched = args?.[0] === host.appExe;
      }
    };

    await useAppCommand(host.ctx, {
      undo: false,
      deps: {
        clock,
        appProbe,
        checkRunning: async () => {
          checkCalls++;
          // During granting (before switch), report 1 session; at final confirmation, report 3 sessions (2 working + 1 waiting)
          const sessions = checkCalls >= 4 ? { working: 2, waiting: 1 } : { working: 1, waiting: 0 };
          return {
            report: switched
              ? makeReport(host.appHolder, appState)
              : makeReport(host.cliHolder, { accessibility: 'granted' }),
            sessions,
          };
        },
        isDispatcherOnline: async () => host.services.running.dispatcher,
        probeConfigAccess: async (target) => {
          configProbed.push(target);
          return 'ok';
        },
      },
    });

    // App was installed without stopping services during preflight
    expect(existsSync(host.appExe)).toBe(true);
    // Only user-initiated requests were sent; initial check did not pop anything
    expect(requests).toEqual([
      { id: 'full_disk_access', mode: 'ask' },
      { id: 'accessibility', mode: 'settings' },
    ]);
    // Config readability was NOT probed before full_disk_access was granted, and WAS probed once granted
    expect(configProbedBeforeFda).toEqual([0]);
    expect(configProbed.length).toBeGreaterThanOrEqual(1);
    // Output explained unknown items including local_network errno 65 and background item notification
    expect(host.io.stdout).toContain('errno 65');
    expect(host.io.stdout).toContain('后台项目已添加');
    // Asked exact confirmation wording with refreshed session count (2 + 1 = 3)
    expect(host.io.asked.some((q) => q.includes('现在切换吗？会结束 3 个进行中的会话'))).toBe(true);
    // Server was NEVER stopped or started; only Dispatcher was stopped and started
    expect(host.services.calls).toEqual([
      { op: 'stop', service: 'dispatcher', keepPlist: undefined },
      { op: 'start', service: 'dispatcher', keepPlist: true },
    ]);
    // Final plist has App program, AssociatedBundleIdentifiers, and preserved original PATH
    expect(plistProgramArguments(host.dispatcherPlist)).toEqual([host.appExe, 'dispatcher']);
    expect(plistPathValue(host.dispatcherPlist)).toBe('/opt/my-tools/bin:/usr/bin:/bin');
    const plistXml = readFileSync(host.dispatcherPlist, 'utf8');
    expect(plistXml).toContain('AssociatedBundleIdentifiers');
    expect(plistXml).toContain(APP_BUNDLE_ID);
  });

  test('local network: what the App can read is said as it is, and never holds the switch back on its own', async () => {
    const said = async (status: StatusMap['local_network']) => {
      const host = setupInstalled({ plistMode: 'cli', answers: ['n'] });
      let requested = 0;
      await expect(
        useAppCommand(host.ctx, {
          undo: false,
          deps: {
            clock: fakeClock(),
            appProbe: {
              check: async () => makeCheck(host.appHolder, { accessibility: 'granted', local_network: status }),
              request: async () => {
                requested++;
                return { outcome: 'prompted', timedOut: false };
              },
            },
            // The legacy identity has no bundle id, so its local network stays unknown.
            checkRunning: async () => ({
              report: makeReport(host.cliHolder, { accessibility: 'granted', local_network: 'unknown' }),
              sessions: { working: 0, waiting: 0 },
            }),
            isDispatcherOnline: async () => true,
          },
        }),
        // Reaching the final question means there was no gap to fill first.
      ).rejects.toThrow('没有确认');
      expect(requested).toBe(0);
      expect(host.io.stdout).not.toContain('[缺]');
      return host.io.stdout.split('\n').find((line) => line.startsWith('  - 本地网络'))!;
    };
    expect(await said('unknown')).toContain('macOS 不允许自动查询授权结果');
    const known = {
      granted: await said('granted'),
      denied: await said('denied'),
      not_determined: await said('not_determined'),
    };
    for (const line of Object.values(known)) {
      expect(line).not.toContain('不允许自动查询');
      expect(line).not.toContain('errno 65');
    }
    expect(known.granted).toContain('已允许');
    expect(known.denied).toContain('「系统设置 → 隐私与安全性 → 本地网络」');
    expect(known.not_determined).toContain('弹框');
  });

  test('local network request: says the result cannot be read only when it cannot', async () => {
    const said = async (status: StatusMap['local_network']) => {
      const host = setupInstalled({ plistMode: 'cli', answers: ['1', 'q'] });
      await expect(
        useAppCommand(host.ctx, {
          undo: false,
          deps: {
            clock: fakeClock(),
            appProbe: {
              check: async () => makeCheck(host.appHolder, { local_network: status }),
              request: async () => ({ outcome: 'prompted', timedOut: false }),
            },
            checkRunning: async () => ({
              report: makeReport(host.cliHolder, { local_network: 'granted' }),
              sessions: { working: 0, waiting: 0 },
            }),
            isDispatcherOnline: async () => true,
          },
        }),
      ).rejects.toThrow('已取消切换');
      return host.io.stdout;
    };
    expect(await said('unknown')).toContain('系统不允许查询结果');
    const known = await said('not_determined');
    expect(known).not.toContain('系统不允许查询结果');
    expect(known).toContain('已发起「本地网络」授权请求，请在系统弹窗中点击「允许」。');
  });

  test('cancelling mid-grant or declining final confirmation keeps old service and plist unchanged', async () => {
    // 1. Cancel during grant loop ('q')
    const h1 = setupInstalled({ plistMode: 'cli', answers: ['q'] });
    const orig1 = readFileSync(h1.dispatcherPlist, 'utf8');
    let requested = 0;
    await expect(
      useAppCommand(h1.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          appProbe: {
            check: async () => makeCheck(h1.appHolder, { accessibility: 'not_determined' }),
            request: async () => {
              requested++;
              return { outcome: 'prompted', timedOut: false };
            },
          },
          checkRunning: async () => ({
            report: makeReport(h1.cliHolder, { accessibility: 'granted' }),
            sessions: { working: 1, waiting: 0 },
          }),
          isDispatcherOnline: async () => true,
        },
      }),
    ).rejects.toThrow('取消');
    expect(requested).toBe(0);
    expect(h1.services.calls).toEqual([]);
    expect(readFileSync(h1.dispatcherPlist, 'utf8')).toBe(orig1);

    // 2. Decline final confirmation ('n')
    const h2 = setupInstalled({ plistMode: 'cli', answers: ['n'] });
    const orig2 = readFileSync(h2.dispatcherPlist, 'utf8');
    await expect(
      useAppCommand(h2.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          appProbe: {
            check: async () => makeCheck(h2.appHolder, { accessibility: 'granted' }),
            request: async () => ({ outcome: 'already_granted', timedOut: false }),
          },
          checkRunning: async () => ({
            report: makeReport(h2.cliHolder, { accessibility: 'granted' }),
            sessions: { working: 2, waiting: 0 },
          }),
          isDispatcherOnline: async () => true,
        },
      }),
    ).rejects.toThrow('没有确认');
    expect(h2.services.calls).toEqual([]);
    expect(readFileSync(h2.dispatcherPlist, 'utf8')).toBe(orig2);
  });

  test('idempotent (重复执行): already running as Vibench.app explains and exits without touching service or plist', async () => {
    const host = setupInstalled({ plistMode: 'app' });
    const original = readFileSync(host.dispatcherPlist, 'utf8');
    let probed = false;
    await useAppCommand(host.ctx, {
      undo: false,
      deps: {
        clock: fakeClock(),
        appProbe: {
          check: async () => {
            probed = true;
            return makeCheck(host.appHolder);
          },
          request: async () => ({ outcome: 'already_granted', timedOut: false }),
        },
        checkRunning: async () => ({
          report: makeReport(host.appHolder, { full_disk_access: 'granted' }),
          sessions: { working: 0, waiting: 0 },
        }),
        isDispatcherOnline: async () => true,
      },
    });
    expect(probed).toBe(false);
    expect(host.io.stdout).toContain('Vibench.app');
    expect(host.services.calls).toEqual([]);
    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(original);
  });

  test('blocks without modifying service or plist on screen lock, offline Dispatcher, invalid App signature, request timeout without auto-reprompt, or unreadable protected config', async () => {
    // 1. Screen locked
    const hLocked = setupInstalled({ plistMode: 'cli' });
    await expect(
      useAppCommand(hLocked.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          appProbe: { check: async () => makeCheck(hLocked.appHolder), request: async () => ({ outcome: 'screen_locked', timedOut: false }) },
          checkRunning: async () => ({ report: makeReport(hLocked.cliHolder, {}, true), sessions: { working: 0, waiting: 0 } }),
          isDispatcherOnline: async () => true,
        },
      }),
    ).rejects.toThrow('锁屏');
    expect(hLocked.services.calls).toEqual([]);

    // 2. Old Dispatcher offline
    const hOffline = setupInstalled({ plistMode: 'cli' });
    await expect(
      useAppCommand(hOffline.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          checkRunning: async () => {
            throw new Error('Server 拒绝了 permission_check：dispatcher_offline');
          },
        },
      }),
    ).rejects.toThrow('dispatcher_offline');
    expect(hOffline.services.calls).toEqual([]);

    // 3. Tampered App signature refused before installing App
    const badSig = fixedSystem({
      signature: (file) =>
        file.endsWith('Vibench.app')
          ? { signature: null, unreadable: 'code object is not signed at all', invalid: 'tampered' }
          : { signature: { identifier: 'dev.vibench.cli', authority: 'Developer ID Application', teamId: 'TEAM123' }, unreadable: null, invalid: null },
    });
    const hSig = setupInstalled({
      plistMode: 'cli',
      installAppFirst: false,
      signing: { identity: 'Developer ID Application', teamId: 'TEAM123' },
      system: badSig,
    });
    await expect(
      useAppCommand(hSig.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          checkRunning: async () => ({ report: makeReport(hSig.cliHolder), sessions: { working: 0, waiting: 0 } }),
        },
      }),
    ).rejects.toThrow('签名');
    expect(existsSync(hSig.appExe)).toBe(false);
    expect(hSig.services.calls).toEqual([]);

    // 4. Request timeout does NOT auto-reprompt; informs user old dialog may still be open
    const hTimeout = setupInstalled({ plistMode: 'cli', answers: ['1', 'q'] });
    let requestCalls = 0;
    await expect(
      useAppCommand(hTimeout.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          appProbe: {
            check: async () => makeCheck(hTimeout.appHolder, { automation_finder: 'not_determined' }),
            request: async () => {
              requestCalls++;
              return { outcome: 'prompted', timedOut: true };
            },
          },
          checkRunning: async () => ({
            report: makeReport(hTimeout.cliHolder, { automation_finder: 'granted' }),
            sessions: { working: 0, waiting: 0 },
          }),
        },
      }),
    ).rejects.toThrow('取消');
    expect(requestCalls).toBe(1);
    expect(hTimeout.io.stdout).toContain('不会自动重新弹窗');
    expect(hTimeout.services.calls).toEqual([]);

    // 5. Protected config unreadable even with FDA -> blocks switch
    const hCfg = setupInstalled({ plistMode: 'cli', answers: ['q'] });
    const icloudCfg = join(hCfg.osHome, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'config.toml');
    mkdirSync(join(hCfg.osHome, '.codex'), { recursive: true });
    symlinkSync(icloudCfg, join(hCfg.osHome, '.codex', 'config.toml'));
    await expect(
      useAppCommand(hCfg.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          appProbe: {
            check: async () => makeCheck(hCfg.appHolder, { full_disk_access: 'granted' }),
            request: async () => ({ outcome: 'already_granted', timedOut: false }),
          },
          checkRunning: async () => ({
            report: makeReport(hCfg.cliHolder, { full_disk_access: 'granted' }),
            sessions: { working: 0, waiting: 0 },
          }),
          probeConfigAccess: async (): Promise<ConfigAccess> => 'denied',
        },
      }),
    ).rejects.toThrow('取消');
    expect(hCfg.io.stdout).toContain('denied');
    expect(hCfg.services.calls).toEqual([]);
  });

  test('automatic rollback when Dispatcher fails to come online within health_seconds (controllable clock), restoring original plist verbatim', async () => {
    const host = setupInstalled({
      plistMode: 'cli',
      customPlistComment: 'original-marker-v1',
      healthSeconds: 10,
      answers: ['y'],
    });
    const originalPlist = readFileSync(host.dispatcherPlist, 'utf8');
    const clock = fakeClock();
    const phases: string[] = [];
    let online = false;

    const origStart = host.services.start;
    host.services.start = async (service, options) => {
      await origStart(service, options);
      const args = plistProgramArguments(host.dispatcherPlist);
      if (args?.[0] === host.appExe) {
        phases.push('switched');
        online = false; // App fails to come online!
      } else {
        phases.push('rolled_back');
        online = true; // Restored CLI comes back online!
      }
    };

    await expect(
      useAppCommand(host.ctx, {
        undo: false,
        deps: {
          clock,
          appProbe: {
            check: async () => makeCheck(host.appHolder, { accessibility: 'granted' }),
            request: async () => ({ outcome: 'already_granted', timedOut: false }),
          },
          checkRunning: async () => ({
            report: makeReport(host.cliHolder, { accessibility: 'granted' }),
            sessions: { working: 0, waiting: 0 },
          }),
          isDispatcherOnline: async () => online,
        },
      }),
    ).rejects.toThrow('已自动恢复');

    expect(phases).toEqual(['switched', 'rolled_back']);
    expect(clock.sleptMs).toBeGreaterThanOrEqual(10_000);
    // Exact original plist restored verbatim!
    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(originalPlist);
    expect(host.services.calls).toEqual([
      { op: 'stop', service: 'dispatcher', keepPlist: undefined },
      { op: 'start', service: 'dispatcher', keepPlist: true },
      { op: 'stop', service: 'dispatcher', keepPlist: undefined },
      { op: 'start', service: 'dispatcher', keepPlist: true },
    ]);
  });

  test('automatic rollback when switched Dispatcher reports wrong holder identity', async () => {
    const host = setupInstalled({ plistMode: 'cli', customPlistComment: 'keep-me', answers: ['y'] });
    const originalPlist = readFileSync(host.dispatcherPlist, 'utf8');
    let checksAfterSwitch = 0;

    await expect(
      useAppCommand(host.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          appProbe: {
            check: async () => makeCheck(host.appHolder),
            request: async () => ({ outcome: 'already_granted', timedOut: false }),
          },
          checkRunning: async () => {
            if (host.services.calls.length > 0) checksAfterSwitch++;
            // Even after switching, Dispatcher still reports CLI holder -> mismatch triggers rollback,
            // then rollback verifies CLI holder matches restored original!
            return { report: makeReport(host.cliHolder), sessions: { working: 0, waiting: 0 } };
          },
          isDispatcherOnline: async () => true,
        },
      }),
    ).rejects.toThrow('授权主体不符');

    expect(checksAfterSwitch).toBe(2); // 1 for failed verify, 1 for rollback verify
    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(originalPlist);
  });

  test('when rollback ALSO fails: reports original config, running state, and log locations, and stops', async () => {
    const host = setupInstalled({
      plistMode: 'cli',
      customPath: '/opt/keep/bin:/usr/bin:/bin',
      healthSeconds: 5,
      answers: ['y'],
    });
    const originalPlist = readFileSync(host.dispatcherPlist, 'utf8');
    host.services.failStart = (attempt) => (attempt === 1 ? new Error('bootstrap app failed') : new Error('bootstrap restore failed'));

    let caught: Error | undefined;
    try {
      await useAppCommand(host.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          appProbe: {
            check: async () => makeCheck(host.appHolder),
            request: async () => ({ outcome: 'already_granted', timedOut: false }),
          },
          checkRunning: async () => ({ report: makeReport(host.cliHolder), sessions: { working: 0, waiting: 0 } }),
          isDispatcherOnline: async () => false,
        },
      });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeDefined();
    expect(caught!.message).toContain('自动恢复也失败');
    expect(caught!.message).toContain(host.dispatcherPlist);
    expect(caught!.message).toContain('/opt/keep/bin:/usr/bin:/bin');
    expect(caught!.message).toContain('dispatcher.log');
    expect(caught!.message).toContain('launchd-dispatcher.log');
    expect(caught!.message).toContain('运行状态');
    // Original plist was still written back before failed restart
    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(originalPlist);
  });

  test('user-initiated config recheck ("c") probes readability even without FDA, without leaking contents and still requiring FDA', async () => {
    const host = setupInstalled({ plistMode: 'cli', answers: ['c', 'q'] });
    const icloudCfg = join(host.osHome, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'secret.json');
    mkdirSync(join(host.osHome, '.claude'), { recursive: true });
    symlinkSync(icloudCfg, join(host.osHome, '.claude', 'settings.json'));
    const probed: string[] = [];

    await expect(
      useAppCommand(host.ctx, {
        undo: false,
        deps: {
          clock: fakeClock(),
          appProbe: {
            check: async () => makeCheck(host.appHolder, { full_disk_access: 'not_determined' }),
            request: async () => ({ outcome: 'settings_opened', timedOut: false }),
          },
          checkRunning: async () => ({ report: makeReport(host.cliHolder), sessions: { working: 0, waiting: 0 } }),
          probeConfigAccess: async (target) => {
            probed.push(target);
            return 'ok';
          },
        },
      }),
    ).rejects.toThrow('取消');

    expect(probed).toEqual([
      join(realpathSync(host.osHome), 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'secret.json'),
    ]);
    expect(host.io.stdout).toContain('可读（ok）');
    expect(host.io.stdout).toContain('完全磁盘访问');
    expect(host.services.calls).toEqual([]);
  });

  test('works end-to-end with real launchdServices + fake launchctl: switches to App, agrees with unattended, then --undo back to CLI', async () => {
    const host = setupInstalled({
      plistMode: 'cli',
      customPath: '/opt/real-launchd/bin:/usr/bin:/bin',
      answers: ['y', 'y'],
    });
    const { ctx } = host;
    const { ctl, calls } = listedLaunchd();
    ctx.launchctl = ctl;
    ctx.services = launchdServices({
      home: ctx.home,
      osHome: ctx.osHome,
      launchctl: ctx.launchctl,
      path: '/opt/fallback/bin:/usr/bin:/bin',
      binary: ctx.runtime.binary,
    });
    // Both listed by launchd, so that the Dispatcher is there to be switched
    await ctx.services.start('server');
    await ctx.services.start('dispatcher');

    const currentHolder = () =>
      plistProgramArguments(host.dispatcherPlist)?.[0] === host.appExe ? host.appHolder : host.cliHolder;

    // 1. Switch CLI -> App
    await useAppCommand(ctx, {
      undo: false,
      deps: {
        clock: fakeClock(),
        appProbe: {
          check: async () => makeCheck(host.appHolder),
          request: async () => ({ outcome: 'already_granted', timedOut: false }),
        },
        checkRunning: async () => ({ report: makeReport(currentHolder()), sessions: { working: 0, waiting: 0 } }),
        isDispatcherOnline: async () => ctx.services.loaded('dispatcher'),
      },
    });
    expect(plistProgramArguments(host.dispatcherPlist)).toEqual([host.appExe, 'dispatcher']);
    expect(plistPathValue(host.dispatcherPlist)).toBe('/opt/real-launchd/bin:/usr/bin:/bin');
    expect(unattended(ctx).services.dispatcher.matches).toBe(true);

    // 2. Undo App -> CLI
    await useAppCommand(ctx, {
      undo: true,
      deps: {
        clock: fakeClock(),
        checkRunning: async () => ({ report: makeReport(currentHolder()), sessions: { working: 0, waiting: 0 } }),
        isDispatcherOnline: async () => ctx.services.loaded('dispatcher'),
      },
    });
    expect(plistProgramArguments(host.dispatcherPlist)).toEqual([host.cliExe, 'service-run', 'dispatcher']);
    expect(plistPathValue(host.dispatcherPlist)).toBe('/opt/real-launchd/bin:/usr/bin:/bin');
    expect(readFileSync(host.dispatcherPlist, 'utf8')).not.toContain('AssociatedBundleIdentifiers');
    expect(unattended(ctx).services.dispatcher.matches).toBe(true);

    // Verify server LaunchAgent was never touched during use-app / --undo
    expect(calls.filter((call) => call.startsWith('bootout'))).toEqual([
      `bootout ${LABELS.dispatcher}`,
      `bootout ${LABELS.dispatcher}`,
    ]);
  });
});

describe('vibench service use-app --undo (switching back from Vibench.app to CLI)', () => {
  test('happy path: confirms with session count, stops only Dispatcher, rewrites CLI plist without AssociatedBundleIdentifiers while preserving PATH, keeps Vibench.app, verifies CLI holder', async () => {
    const host = setupInstalled({
      plistMode: 'app',
      customPath: '/opt/undo-path/bin:/usr/bin:/bin',
      answers: ['y'],
    });
    let switchedToCli = false;
    const origStart = host.services.start;
    host.services.start = async (service, options) => {
      await origStart(service, options);
      if (service === 'dispatcher') {
        switchedToCli = plistProgramArguments(host.dispatcherPlist)?.[0] === host.cliExe;
      }
    };

    await useAppCommand(host.ctx, {
      undo: true,
      deps: {
        clock: fakeClock(),
        checkRunning: async () => ({
          report: switchedToCli ? makeReport(host.cliHolder) : makeReport(host.appHolder),
          sessions: { working: 1, waiting: 2 },
        }),
        isDispatcherOnline: async () => host.services.running.dispatcher,
      },
    });

    expect(host.io.asked.some((q) => q.includes('现在切换吗？会结束 3 个进行中的会话'))).toBe(true);
    expect(host.services.calls).toEqual([
      { op: 'stop', service: 'dispatcher', keepPlist: undefined },
      { op: 'start', service: 'dispatcher', keepPlist: true },
    ]);
    expect(plistProgramArguments(host.dispatcherPlist)).toEqual([host.cliExe, 'service-run', 'dispatcher']);
    expect(plistPathValue(host.dispatcherPlist)).toBe('/opt/undo-path/bin:/usr/bin:/bin');
    expect(readFileSync(host.dispatcherPlist, 'utf8')).not.toContain('AssociatedBundleIdentifiers');
    expect(existsSync(host.appExe)).toBe(true);
  });

  test('cancel: declining confirmation leaves App plist and service untouched', async () => {
    const host = setupInstalled({ plistMode: 'app', answers: ['n'] });
    const original = readFileSync(host.dispatcherPlist, 'utf8');
    await expect(
      useAppCommand(host.ctx, {
        undo: true,
        deps: {
          clock: fakeClock(),
          checkRunning: async () => ({ report: makeReport(host.appHolder), sessions: { working: 0, waiting: 0 } }),
          isDispatcherOnline: async () => true,
        },
      }),
    ).rejects.toThrow('没有确认');
    expect(host.services.calls).toEqual([]);
    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(original);
  });

  test('idempotent (重复执行): already running as CLI explains and exits without touching service or plist', async () => {
    const host = setupInstalled({ plistMode: 'cli' });
    const original = readFileSync(host.dispatcherPlist, 'utf8');
    await useAppCommand(host.ctx, {
      undo: true,
      deps: {
        clock: fakeClock(),
        checkRunning: async () => ({ report: makeReport(host.cliHolder), sessions: { working: 0, waiting: 0 } }),
        isDispatcherOnline: async () => true,
      },
    });
    expect(host.io.stdout).toContain('CLI');
    expect(host.services.calls).toEqual([]);
    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(original);
  });

  test('failure -> automatic rollback restores App plist verbatim and verifies App holder', async () => {
    const host = setupInstalled({
      plistMode: 'app',
      customPlistComment: 'app-original',
      healthSeconds: 5,
      answers: ['y'],
    });
    const originalAppPlist = readFileSync(host.dispatcherPlist, 'utf8');
    const clock = fakeClock();
    let online = false;

    const origStart = host.services.start;
    host.services.start = async (service, options) => {
      await origStart(service, options);
      // CLI fails to come online; restored App comes back online.
      online = plistProgramArguments(host.dispatcherPlist)?.[0] === host.appExe;
    };

    await expect(
      useAppCommand(host.ctx, {
        undo: true,
        deps: {
          clock,
          checkRunning: async () => ({ report: makeReport(host.appHolder), sessions: { working: 0, waiting: 0 } }),
          isDispatcherOnline: async () => online,
        },
      }),
    ).rejects.toThrow('已自动恢复');

    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(originalAppPlist);
  });

  test('failure -> rollback ALSO fails reports original App config, running state, and log paths', async () => {
    const host = setupInstalled({
      plistMode: 'app',
      customPath: '/opt/app-path/bin:/usr/bin:/bin',
      healthSeconds: 5,
      answers: ['y'],
    });
    const originalAppPlist = readFileSync(host.dispatcherPlist, 'utf8');
    host.services.failStart = () => new Error('launchd unavailable');

    let caught: Error | undefined;
    try {
      await useAppCommand(host.ctx, {
        undo: true,
        deps: {
          clock: fakeClock(),
          checkRunning: async () => ({ report: makeReport(host.appHolder), sessions: { working: 0, waiting: 0 } }),
          isDispatcherOnline: async () => false,
        },
      });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeDefined();
    expect(caught!.message).toContain('自动恢复也失败');
    expect(caught!.message).toContain(host.dispatcherPlist);
    expect(caught!.message).toContain('/opt/app-path/bin:/usr/bin:/bin');
    expect(caught!.message).toContain('dispatcher.log');
    expect(caught!.message).toContain('launchd-dispatcher.log');
    expect(readFileSync(host.dispatcherPlist, 'utf8')).toBe(originalAppPlist);
  });
});

test('a proxy alone is not a pairing and the existing file is not reported missing', async () => {
  const host = setupInstalled({ plistMode: 'cli' });
  writeFileSync(host.ctx.paths.dispatcherToml, 'claude_proxy = "none"');
  await expect(useAppCommand(host.ctx)).rejects.toThrow('本机尚未配对 Dispatcher，请先运行 ~/.vibench/bin/vibench setup。');
  expect(host.services.calls).toEqual([]);
});
