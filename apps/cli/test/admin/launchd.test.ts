// The two LaunchAgents of an installed host (spec C2, 逻辑变动「launchd 任务」): the plist, checked by
// plutil, and the launchctl wrapper against a fake launchctl (VIBENCH_LAUNCHCTL). No real launchd here;
// the probes that ran against it are in private archive: 2026-11-13-ri-p3-admin1.md「实测」.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LABELS,
  launchctl,
  launchctlProgram,
  parsePrint,
  plistContent,
  plistPath,
  removePlist,
  writePlist,
  type Launchctl,
} from '../../src/admin/launchd.ts';
import { tempDir } from '../support/run.ts';
import { listedLaunchd } from './support/listed-launchd.ts';

const work = tempDir('vibench-admin-launchd-');
afterAll(() => work.remove());

const osHome = '/Users/someone';
const PATH = '/Users/someone/.local/bin:/opt/homebrew/bin:/usr/bin:/bin';

/** The plist as launchd will read it. */
function read(content: string): Record<string, unknown> {
  const file = join(work.path, `read-${Math.random().toString(36).slice(2)}.plist`);
  writeFileSync(file, content);
  const result = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', file]);
  expect(result.exitCode).toBe(0);
  return JSON.parse(result.stdout.toString());
}

describe('plistContent', () => {
  test('the Server: service-run under launchd, kept alive, in the Aqua session, group cleaned up', () => {
    const home = '/Users/someone/.vibench';
    expect(read(plistContent({ service: 'server', home, osHome, path: PATH }))).toEqual({
      Label: 'com.vibench.server',
      ProgramArguments: [`${home}/bin/vibench`, 'service-run', 'server'],
      WorkingDirectory: home,
      ProcessType: 'Interactive',
      EnvironmentVariables: { HOME: osHome, PATH },
      RunAtLoad: true,
      KeepAlive: true,
      ThrottleInterval: 10,
      ExitTimeOut: 30,
      LimitLoadToSessionType: 'Aqua',
      AbandonProcessGroup: false,
      StandardOutPath: `${home}/logs/launchd-server.log`,
      StandardErrorPath: `${home}/logs/launchd-server.log`,
    });
  });

  test('the Dispatcher keeps its old label and has 15 seconds to stop; a non-default home is passed on', () => {
    const home = '/Volumes/Data/vibench';
    const plist = read(plistContent({ service: 'dispatcher', home, osHome, path: PATH }));
    expect(plist).toMatchObject({
      Label: 'com.vibench.dispatcher',
      ProgramArguments: [`${home}/bin/vibench`, 'service-run', 'dispatcher'],
      ProcessType: 'Interactive',
      // Tells the Dispatcher that its job is Interactive, so that the commands Agents run go one step lower.
      EnvironmentVariables: { HOME: osHome, PATH, VIBENCH_HOME: home, VIBENCH_PROCESS_TYPE: 'Interactive' },
      ExitTimeOut: 15,
      StandardOutPath: `${home}/logs/launchd-dispatcher.log`,
    });
    expect(LABELS).toEqual({ server: 'com.vibench.server', dispatcher: 'com.vibench.dispatcher' });
  });

  test('XML special characters in paths survive', () => {
    const home = `/tmp/a&b<c>"d"'e'/vibench`;
    const path = `/x&y:/<bin>`;
    const plist = read(plistContent({ service: 'server', home, osHome: `/Users/o'neil`, path }));
    expect(plist.WorkingDirectory).toBe(home);
    expect(plist.EnvironmentVariables).toEqual({ HOME: `/Users/o'neil`, PATH: path, VIBENCH_HOME: home });
  });

  test('a label and program can be given (the launchd probes use their own labels)', () => {
    const plist = read(
      plistContent({
        service: 'dispatcher',
        home: '/h',
        osHome,
        path: PATH,
        label: 'dev.vibench.p3a-probe.signals',
        program: ['/probe/run', 'x'],
        exitTimeOut: 3,
      }),
    );
    expect(plist).toMatchObject({
      Label: 'dev.vibench.p3a-probe.signals',
      ProgramArguments: ['/probe/run', 'x'],
      ExitTimeOut: 3,
    });
  });
});

describe('writePlist', () => {
  test('writes 0644 atomically and reports whether the content changed', () => {
    const file = plistPath(join(work.path, 'user'), 'com.vibench.server');
    expect(file).toBe(join(work.path, 'user/Library/LaunchAgents/com.vibench.server.plist'));
    const content = plistContent({ service: 'server', home: '/h', osHome, path: PATH });
    expect(writePlist(file, content)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(writePlist(file, content)).toBe(false);
    expect(writePlist(file, content.replace('/h', '/h2'))).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('/h2');
    removePlist(file);
    removePlist(file);
  });
});

describe('launchctl', () => {
  const state = join(work.path, 'loaded');
  const log = join(work.path, 'launchctl.log');
  const bin = join(work.path, 'launchctl');
  symlinkSync(join(import.meta.dirname, 'support/fake-tool'), bin);
  const env = { VIBENCH_LAUNCHCTL: bin, FAKE_TOOL_STATE: state, FAKE_TOOL_LOG: log };
  const calls = () => readFileSync(log, 'utf8').trim().split('\n');
  const plist = join(work.path, 'agents/com.vibench.server.plist');

  beforeEach(() => {
    rmSync(state, { recursive: true, force: true });
    mkdirSync(state, { recursive: true });
    writeFileSync(log, '');
    writePlist(plist, plistContent({ service: 'server', home: '/h', osHome, path: PATH }));
  });

  test('bootstrap, print, kickstart, bootout in the gui domain of this user', () => {
    const ctl = launchctl({ env, uid: 501 });
    expect(ctl.print('com.vibench.server')).toBeUndefined();
    ctl.bootstrap(plist);
    expect(ctl.print('com.vibench.server')).toMatchObject({ state: 'running', pid: 4242, runs: 2, lastExitCode: 143 });
    ctl.kickstart('com.vibench.server', { kill: true });
    expect(ctl.bootout('com.vibench.server')).toBe(true);
    expect(ctl.bootout('com.vibench.server')).toBe(false);
    ctl.enable('com.vibench.server');
    ctl.disable('com.vibench.server');
    expect(calls()).toEqual([
      'launchctl print gui/501/com.vibench.server',
      `launchctl bootstrap gui/501 ${plist}`,
      'launchctl print gui/501/com.vibench.server',
      'launchctl kickstart -k gui/501/com.vibench.server',
      'launchctl bootout gui/501/com.vibench.server',
      'launchctl bootout gui/501/com.vibench.server',
      'launchctl enable gui/501/com.vibench.server',
      'launchctl disable gui/501/com.vibench.server',
    ]);
  });

  test('listedLaunchd, for tests that have no process to spare, answers as this one does', () => {
    const label = 'com.vibench.server';
    const answers = (ctl: Launchctl) => {
      const said: unknown[] = [];
      const state = () => {
        const { path, program, args, osHome, root } = ctl.print(label) ?? {};
        return { path, program, args, osHome, root };
      };
      said.push(state(), ctl.bootout(label));
      ctl.enable(label);
      ctl.bootstrap(plist);
      said.push(state());
      try {
        ctl.bootstrap(plist);
      } catch (error) {
        said.push(/5: Input\/output error/.test((error as Error).message));
      }
      said.push(ctl.bootout(label), state(), ctl.printDisabled());
      return said;
    };
    const listed = listedLaunchd();
    const said = answers(listed.ctl);
    expect(said).toEqual(answers(launchctl({ env, uid: 501 })));
    expect(said[2]).toMatchObject({ path: plist, program: '/h/bin/vibench', root: '/h' });
    const inDomain = (call: string) => call.replace(/^launchctl /, '').replace(' gui/501/', ' ').replace(' gui/501', '');
    expect(listed.calls).toEqual(calls().map(inDomain));
  });

  test('a failure says what launchctl said', () => {
    const ctl = launchctl({ env, uid: 501 });
    ctl.bootstrap(plist);
    expect(() => ctl.bootstrap(plist)).toThrow(/launchctl bootstrap .*5: Input\/output error/);
    const broken = join(work.path, 'agents/com.vibench.broken.plist');
    writeFileSync(broken, '<plist/>');
    expect(() => ctl.bootstrap(broken)).toThrow(/Invalid argument/);
  });

  test('stop: bootout returns before the job is gone, so it waits until launchd no longer lists it', async () => {
    const ctl = launchctl({ env: { ...env, FAKE_LAUNCHCTL_LINGER: '3' }, uid: 501 });
    ctl.bootstrap(plist);
    expect(await ctl.stop('com.vibench.server', { timeoutMs: 5000, pollMs: 10 })).toEqual({
      wasLoaded: true,
      gone: true,
    });
    expect(calls().filter((call) => call.startsWith('launchctl print')).length).toBe(4);
    expect(await ctl.stop('com.vibench.server', { timeoutMs: 5000, pollMs: 10 })).toEqual({
      wasLoaded: false,
      gone: true,
    });
    ctl.bootstrap(plist);
    const slow = launchctl({ env: { ...env, FAKE_LAUNCHCTL_LINGER: '1000' }, uid: 501 });
    expect(await slow.stop('com.vibench.server', { timeoutMs: 100, pollMs: 10 })).toEqual({
      wasLoaded: true,
      gone: false,
    });
  });

  // On 2026-12-24 a recovery that had lost the variable stopped the installed host of the same Mac. Nothing here gets
  // to the real program should the check fail: a domain and a label that do not exist.
  describe('without a stand-in', () => {
    const account = () => '/Users/someone';

    test('the real one, but only in the home the account has in the system’s records', () => {
      expect(launchctlProgram({ osHome: '/Users/someone' }, account)).toBe('/bin/launchctl');
      expect(launchctlProgram({ env: { HOME: '/Users/someone' } }, account)).toBe('/bin/launchctl');
      expect(launchctlProgram({ osHome: work.path, env: { VIBENCH_LAUNCHCTL: bin } }, account)).toBe(bin);
    });

    test.each([
      ['another home', { osHome: work.path }, account],
      ['HOME is another one', { env: { HOME: work.path } }, account],
      ['HOME says it, but the host is elsewhere', { osHome: work.path, env: { HOME: '/Users/someone' } }, account],
      ['no HOME', { env: {} }, account],
      ['an empty stand-in', { osHome: work.path, env: { VIBENCH_LAUNCHCTL: '' } }, account],
    ])('%s: refused', (_what, options, who) => {
      expect(() => launchctlProgram(options, who)).toThrow('不是这个账号的主目录');
    });

    test('the account is not known: refused', () => {
      const unknown = () => {
        throw new Error('no such user');
      };
      expect(() => launchctlProgram({ osHome: '/Users/someone' }, unknown)).toThrow('no such user');
    });

    test('every verb fails before it starts anything', async () => {
      const ctl = launchctl({ env: { HOME: work.path }, uid: 1 });
      const label = 'dev.vibench.no-such-job';
      for (const act of [
        () => ctl.bootstrap(join(work.path, 'none.plist')),
        () => ctl.bootout(label),
        () => ctl.print(label),
        () => ctl.kickstart(label),
        () => ctl.enable(label),
        () => ctl.disable(label),
        () => ctl.printDisabled(),
      ])
        expect(act).toThrow('不是这个账号的主目录');
      await expect(ctl.stop(label)).rejects.toThrow('不是这个账号的主目录');
    });

  });

  test('the default uid is this process’s', () => {
    launchctl({ env }).print('com.vibench.server');
    expect(calls()).toEqual([`launchctl print gui/${process.getuid!()}/com.vibench.server`]);
  });
});

describe('parsePrint', () => {
  test('the fields status needs, from real launchctl print output', () => {
    const text = [
      'gui/501/com.vibench.server = {',
      '\tactive count = 1',
      '\tpath = /Users/someone/Library/LaunchAgents/com.vibench.server.plist',
      '\ttype = LaunchAgent',
      '\tstate = running',
      '',
      '\tprogram = /Users/someone/.vibench/bin/vibench',
      '\targuments = {',
      '\t\t/Users/someone/.vibench/bin/vibench',
      '\t\tservice-run',
      '\t}',
      '',
      '\truns = 1',
      '\tpid = 1428',
      '\tlast exit code = (never exited)',
      '}',
    ].join('\n');
    expect(parsePrint(text)).toEqual({
      program: '/Users/someone/.vibench/bin/vibench',
      args: ['/Users/someone/.vibench/bin/vibench', 'service-run'],
      state: 'running',
      pid: 1428,
      runs: 1,
      lastExitCode: undefined,
      path: '/Users/someone/Library/LaunchAgents/com.vibench.server.plist',
    });
    expect(parsePrint('x = {\n\tstate = not running\n\truns = 3\n\tlast exit code = 1\n}')).toEqual({
      state: 'not running',
      pid: undefined,
      runs: 3,
      lastExitCode: 1,
      path: undefined,
    });
  });
});
