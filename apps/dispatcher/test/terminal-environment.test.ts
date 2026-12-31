import { afterEach, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from './support/event-loop.ts';
import { FakeDriver } from './support/fake-driver.ts';
import { DEVICE, localRunner } from './support/local-runner.ts';
import { agentEnvironment, sessionEnvironment, setTerminalVariables } from '../src/agents/environment.ts';
import { readTerminal, sortVariables, TerminalEnvironment } from '../src/agents/terminal-environment.ts';
import { createLogger } from '../src/log.ts';

const homes: string[] = [];
test('a stop during the initial read still reaches the session, one background refresh per open', async () => {
  const driver = new FakeDriver();
  const ready = Promise.withResolvers<void>();
  let refreshes = 0;
  const dir = mkdtempSync(join(tmpdir(), 'terminal-'));
  homes.push(dir);
  const r = localRunner({ dir, drivers: [driver], terminal: { ready: ready.promise, refresh: () => refreshes++ } });
  try {
    const start = r.runner.start(DEVICE, {
      sessionId: 'as_1',
      cwd: dir,
      agent: 'claude',
      permissions: 'full',
      planMode: false,
    });
    const stop = r.runner.stop(DEVICE, 'as_1');
    expect(driver.sessions).toHaveLength(0);
    setTerminalVariables({ passed: {}, names: ['TEST_TOKEN'] });
    ready.resolve();
    expect(await start).toMatchObject({ ok: true });
    expect(await stop).toMatchObject({ ok: true });
    expect(driver.last.options.env?.VIBENCH_TERMINAL_ONLY).toBe('TEST_TOKEN');
    expect(driver.last.stopped).toBe(true);
    expect(refreshes).toBe(1);
  } finally {
    ready.resolve();
    r.close();
  }
});
afterEach(() => {
  setTerminalVariables({ passed: {}, names: [] });
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture(script: string, name = 'zsh') {
  const home = mkdtempSync(join(tmpdir(), 'terminal-'));
  homes.push(home);
  const shell = join(home, name);
  writeFileSync(shell, '#!/bin/sh\n' + script, { mode: 0o700 });
  return { shell, env: { HOME: home, PATH: '/usr/bin:/bin', VIBENCH_DISPATCHER_TOKEN: 'private' } };
}

test('only paths and locales pass, the session and dispatcher win except for a changed SSH socket', async () => {
  const result = await sortVariables(
    {
      XDG_CONFIG_HOME: '/ok',
      LANG: 'en',
      LC_TIME: 'C',
      SSH_AUTH_SOCK: '/ok',
      PNPM_HOME: '/ok',
      LIST: '/ok:/ok',
      MISSING: '/no',
      UV_PUBLISH_TOKEN: 'private',
      EDITOR: '/ok',
      BROWSER: '/ok',
      http_proxy: '/ok',
      VIBENCH_SECRET: '/ok',
      CLAUDECODE: '/ok',
      ANTHROPIC_BASE_URL: '/ok',
      CODEX_HOME: '/ok',
      OPENAI_BASE_URL: '/ok',
      GEMINI_HOME: '/ok',
      PI_CODING_AGENT_DIR: '/ok',
      HERDR_SOCKET: '/ok',
      __MISE: '/ok',
      PATH: '/ok',
      PWD: '/ok',
      'not a name': 'private',
    },
    { PNPM_HOME: '/existing', SSH_AUTH_SOCK: '/old' },
    async (path) => path === '/ok',
  );
  expect(result.passed).toEqual({ XDG_CONFIG_HOME: '/ok', LANG: 'en', LC_TIME: 'C', SSH_AUTH_SOCK: '/ok' });
  expect(result.names).toEqual(['BROWSER', 'EDITOR', 'LIST', 'MISSING', 'UV_PUBLISH_TOKEN', 'http_proxy']);
  setTerminalVariables(result);
  expect(agentEnvironment().SSH_AUTH_SOCK).toBe('/ok');
  expect(agentEnvironment({ SSH_AUTH_SOCK: '/session' }).SSH_AUTH_SOCK).toBe('/session');
  expect(agentEnvironment().VIBENCH_TERMINAL_ONLY).toBeUndefined();
});

test('fixed seed: a name has just one destination, never expose a value as a name', async () => {
  let seed = 128;
  const next = (n: number) => (seed = (1664525 * seed + 1013904223) >>> 0) % n;
  const choices = ['/yes', '/no', '/yes:/more', 'relative', '', 'a=b\nc', '/with space'];
  for (let i = 0; i < 300; i++) {
    const name = ['LC_TEST', 'SSH_AUTH_SOCK', 'NAME_' + i, 'VALUE_' + i, 'X_' + i][next(5)]!;
    const value = choices[next(choices.length)]!;
    const own = next(3) ? {} : { [name]: 'keep' };
    const exists = (s: string) => s !== '/no';
    const { passed, names } = await sortVariables({ [name]: value }, own, async (s) => exists(s));
    const eligible = !Object.hasOwn(own, name) || name === 'SSH_AUTH_SOCK';
    const take = name === 'LC_TEST' || (value.startsWith('/') && !value.includes(':') && exists(value));
    expect(passed).toEqual(eligible && take ? { [name]: value } : {});
    expect(names).toEqual(!Object.hasOwn(own, name) && !take ? [name] : []);
  }
});

test('reads only the marked NUL dump, in HOME with no dispatcher credentials', async () => {
  const start = fixture(
    [
      'test "$1" = -lic && test "$VIBENCH_READING_ENVIRONMENT" = 1 || exit 1',
      'test -z "$VIBENCH_DISPATCHER_TOKEN" && test . -ef "$HOME" || exit 2',
      'echo "NOISE=/tmp"; export XDG_CONFIG_HOME="$HOME" LC_TEST="one=two\nthree" UV_PUBLISH_TOKEN=private',
      'exec /bin/sh -c "$2"',
    ].join('\n'),
  );
  expect(await readTerminal(start)).toEqual({
    passed: { XDG_CONFIG_HOME: start.env.HOME, LC_TEST: 'one=two\nthree' },
    names: ['UV_PUBLISH_TOKEN'],
  });
});

test('failure messages never include shell output or the shell path, a stalled startup is bounded', async () => {
  for (const [start, reason] of [
    [fixture('echo private; exit 9'), 'exit'],
    [fixture('echo private'), 'marker'],
    [fixture('head -c 5242880 /dev/zero; exec /bin/sh -c "$2"'), 'output limit'],
    [fixture('exit 0', 'untrusted'), 'unsupported'],
    [fixture("trap '' TERM; exec /bin/sleep 60"), 'timeout'],
  ] as const) {
    const error = await readTerminal({ ...start, timeoutMs: reason === 'timeout' ? 30 : 3000 }).catch((e) => e.message);
    expect(error).toBe(reason);
  }
});

test('timeout releases opens before process cleanup, shutdown observes a failed cleanup without leaking details', async () => {
  const stopped = Promise.withResolvers<void>();
  const lines: string[] = [];
  const terminal = new TerminalEnvironment(
    createLogger('debug', (line) => lines.push(line)),
    async ({ cleanup }) => {
      cleanup?.(stopped.promise);
      throw new Error('private');
    },
  );
  await terminal.ready;
  const closing = terminal.close();
  stopped.reject(new Error('private'));
  await expect(closing).rejects.toThrow('terminal shell cleanup failed');
  expect(lines.join('')).not.toContain('private');
});

test('shared deadline also bounds stat, a late result cannot update the snapshot', async () => {
  const stat = Promise.withResolvers<boolean>();
  const start = fixture('export CONFIG_DIR=/ok; exec /bin/sh -c "$2"');
  const result = await readTerminal({ ...start, exists: () => stat.promise, timeoutMs: 50 }).catch((e) => e.message);
  expect(result).toBe('timeout');
  stat.resolve(true);
  expect(agentEnvironment().CONFIG_DIR).not.toBe('/ok');
});

test('refresh coalesces overlapping opens, preserves the last success on failure and then replaces it', async () => {
  const lines: string[] = [];
  const reads = Array.from({ length: 3 }, () =>
    Promise.withResolvers<{ passed: Record<string, string>; names: string[] }>(),
  );
  let n = 0;
  const terminal = new TerminalEnvironment(
    createLogger('debug', (l) => lines.push(l)),
    () => reads[n++]!.promise,
  );
  const names = () => sessionEnvironment(undefined, '/home', 'pi').VIBENCH_TERMINAL_ONLY;
  reads[0]!.resolve({ passed: { TEST_CONFIG_PATH: '/private' }, names: ['TEST_TOKEN'] });
  await terminal.ready;
  expect(names()).toBe('TEST_TOKEN');
  terminal.refresh();
  terminal.refresh();
  expect(n).toBe(2);
  reads[1]!.reject(new Error('private'));
  await terminal.ready;
  expect(names()).toBe('TEST_TOKEN');
  terminal.refresh();
  reads[2]!.resolve({ passed: {}, names: [] });
  await terminal.ready;
  expect(names()).toBeUndefined();
  expect(agentEnvironment().TEST_CONFIG_PATH).toBeUndefined();
  expect(lines.join('')).not.toContain('private');
});
