// The local runner's commands that the Issue-on-sessions step A7 wires (kb/plans/2026-12-07-runtime-layering/
// issue-on-sessions.md「每步的交付和验」A7): `compact`, `stopTask`, and the images of a `send`, each reaching the
// Agent's session through the SessionManager as the dispatcher's own commands do, and checked as the dispatcher
// checks a command from the server (the protocol's schema, Claude's pause).
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentId, SessionImage } from '@vibench/protocol';
import type { LocalCommandPayload, RunnerResult } from '@vibench/sessions';
import { ClaudeGuard } from '../src/agents/claude/guard.ts';
import { DriverRegistry } from '../src/agents/registry.ts';
import { LocalRunner } from '../src/local-runner.ts';
import { createLogger } from '../src/log.ts';
import { DEFAULT_DEADLINES, defaultPrivacy } from '../src/privacy.ts';
import { openDeviceStore } from '../src/session-store.ts';
import { FakeDriver } from './support/fake-driver.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-local-runner-commands-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const DEVICE = 'mac';

let places = 0;

/** A local runner over a fake driver of this Agent; a session as_1 is started on it. */
async function started(agent: AgentId = 'claude') {
  const dir = join(root, String(++places));
  mkdirSync(join(dir, 'work'), { recursive: true });
  const store = openDeviceStore(join(dir, 'sessions.sqlite'), { log: createLogger('error') });
  if (store.state !== 'ready') throw new Error(store.reason);
  // FakeDriver is Claude's; for Codex only the id the registry looks it up by changes.
  const driver = Object.assign(new FakeDriver(), { agent });
  const guard = new ClaudeGuard(join(dir, 'home'));
  mkdirSync(join(dir, 'home'), { recursive: true });
  const runner = new LocalRunner({
    deviceId: DEVICE,
    db: store.db,
    drivers: new DriverRegistry([driver]),
    guard,
    log: createLogger('error'),
    privacy: defaultPrivacy(join(dir, 'home'), {}),
    deadlines: DEFAULT_DEADLINES,
    place: { vibenchHome: join(dir, 'vibench'), serverHost: '127.0.0.1' },
    attachmentRoot: join(dir, 'attachments'),
    claim: () => {},
    stopping: () => false,
    claudeAuthReapFailed: () => false,
    onFailure: () => {},
  });
  // The package's event intake is not what is tested here: events the session reports are dropped.
  runner.events.online(() => {});
  const start: LocalCommandPayload<'session.start'> = {
    sessionId: 'as_1',
    permissions: 'full',
    cwd: join(dir, 'work'),
    prompt: 'hi',
    planMode: false,
    agent,
  };
  expect(await runner.start(DEVICE, start)).toEqual({ ok: true, value: undefined });
  return { dir, driver, guard, runner, session: driver.last, close: () => store.close() };
}

const failure = (result: RunnerResult<unknown>) => (result.ok ? undefined : result.error.code);

describe('compact', () => {
  it('reaches the Agent’s session, once, and answers ok', async () => {
    const r = await started();
    expect(await r.runner.compact(DEVICE, 'as_1')).toEqual({ ok: true, value: undefined });
    expect(r.session.compacts).toBe(1);
    r.close();
  });

  it('a Codex session is compacted too', async () => {
    const r = await started('codex');
    expect(await r.runner.compact(DEVICE, 'as_1')).toEqual({ ok: true, value: undefined });
    expect(r.session.compacts).toBe(1);
    r.close();
  });

  it('a session this runner does not have: session_not_found', async () => {
    const r = await started();
    expect(failure(await r.runner.compact(DEVICE, 'as_nope'))).toBe('session_not_found');
    expect(r.session.compacts).toBe(0);
    r.close();
  });

  it('Claude is paused: claude_halted, the Agent is not asked', async () => {
    const r = await started();
    writeFileSync(r.guard.path, 'pause');
    expect(failure(await r.runner.compact(DEVICE, 'as_1'))).toBe('claude_halted');
    expect(r.session.compacts).toBe(0);
    r.close();
  });

  it('Claude’s pause does not stop a Codex session’s compaction', async () => {
    const r = await started('codex');
    writeFileSync(r.guard.path, 'pause');
    expect(await r.runner.compact(DEVICE, 'as_1')).toEqual({ ok: true, value: undefined });
    expect(r.session.compacts).toBe(1);
    r.close();
  });
});

describe('stopTask', () => {
  it('hands the task id to the Agent’s session and answers ok', async () => {
    const r = await started();
    expect(await r.runner.stopTask(DEVICE, 'as_1', 'bg-1')).toEqual({ ok: true, value: undefined });
    expect(r.session.stoppedTasks).toEqual(['bg-1']);
    r.close();
  });

  it('a session this runner does not have: session_not_found', async () => {
    const r = await started();
    expect(failure(await r.runner.stopTask(DEVICE, 'as_nope', 'bg-1'))).toBe('session_not_found');
    expect(r.session.stoppedTasks).toEqual([]);
    r.close();
  });

  it('still goes while Claude is paused: stopping a task only takes work away', async () => {
    const r = await started();
    writeFileSync(r.guard.path, 'pause');
    expect(await r.runner.stopTask(DEVICE, 'as_1', 'bg-1')).toEqual({ ok: true, value: undefined });
    expect(r.session.stoppedTasks).toEqual(['bg-1']);
    r.close();
  });
});

describe('send with images', () => {
  const images: SessionImage[] = [
    { path: '/tmp/a.png', mime: 'image/png' },
    { path: '/tmp/b.jpg', mime: 'image/jpeg' },
  ];

  it('the images go to the Agent’s session with the text and the inputId, as given', async () => {
    const r = await started();
    const inputId = '3f2c8a1e-6b7d-4c9a-8e21-5d4f0b9a7c63';
    const text = '  look [Image #1: /tmp/a.png]\n';
    expect(await r.runner.send(DEVICE, { sessionId: 'as_1', text, inputId, images })).toEqual({
      ok: true,
      value: undefined,
    });
    expect(r.session.sent.slice(1)).toEqual([text]);
    expect(r.session.sentImages.slice(1)).toEqual([images]);
    expect(r.session.sentInputIds.slice(1)).toEqual([inputId]);
    r.close();
  });

  it('without images the Agent gets none, as before', async () => {
    const r = await started();
    await r.runner.send(DEVICE, { sessionId: 'as_1', text: 'next' });
    expect(r.session.sentImages.slice(1)).toEqual([undefined]);
    r.close();
  });

  it('a send that breaks the protocol (an image of no mime) is not run: invalid_command', async () => {
    const r = await started();
    const result = await r.runner.send(DEVICE, {
      sessionId: 'as_1',
      text: 'x',
      images: [{ path: '/tmp/a.png' }] as never,
    });
    expect(failure(result)).toBe('invalid_command');
    expect(r.session.sent).toEqual(['hi']);
    r.close();
  });
});

describe('start with the permissions the package translates', () => {
  // The package passes the permissions of the session through (lane.ts) and the Dispatcher hands them to the
  // driver as they are: each of the three reaches the driver's options with its cli.
  it.each([
    ['full', undefined],
    ['read', undefined],
    ['read_with_cli', '/usr/local/bin/vibench'],
  ] as const)('permissions %s reaches the driver’s options with its cli', async (permissions, cli) => {
    const r = await started();
    const result = await r.runner.start(DEVICE, {
      sessionId: 'as_2',
      permissions,
      cwd: join(r.dir, 'work'),
      prompt: 'hi',
      planMode: false,
      agent: 'claude',
      ...(cli && { cli }),
    });
    expect(result).toEqual({ ok: true, value: undefined });
    expect(r.driver.last.options).toMatchObject({ permissions });
    expect(r.driver.last.options.cli).toBe(cli);
    r.close();
  });
});

// What the Dispatcher puts around a start before the driver gets it (these were checked on the wire before B10).
describe('what a start hands the driver', () => {
  const fixtureOf = (name: string) => JSON.parse(readFileSync(Bun.resolveSync(`@vibench/sessions/fixtures/valid/command.session.start.${name}.json`, import.meta.dir), 'utf8')).payload;
  const secondStart = async (r: Awaited<ReturnType<typeof started>>, patch: Record<string, unknown>) =>
    r.runner.start(DEVICE, { ...fixtureOf('env'), sessionId: 'as_2', cwd: join(r.dir, 'work'), ...patch });

  it('the env goes to the driver as given, with VIBENCH_DEVICE_HOME of this Dispatcher added, on a resume too', async () => {
    const r = await started();
    const env = fixtureOf('env').env;
    const withHome = { ...env, VIBENCH_DEVICE_HOME: join(r.dir, 'vibench') };
    expect(await secondStart(r, {})).toEqual({ ok: true, value: undefined });
    expect(r.driver.last.options.env).toEqual(withHome);
    expect(await r.runner.stop(DEVICE, 'as_2')).toEqual({ ok: true, value: undefined });
    const resume = fixtureOf('resume').resume;
    expect(await secondStart(r, { resume, prompt: undefined })).toEqual({ ok: true, value: undefined });
    expect(r.driver.last.options).toMatchObject({ resumeId: resume.agentSessionId, env: withHome });
    r.close();
  });

  // KI-94: the command line only replaces itself when it is <its device's Vibench home>/bin/vibench, so every
  // session is told that home (apps/cli/src/update.ts ownership). The caller's env cannot change it.
  it('every session gets VIBENCH_DEVICE_HOME, also without an env, and the caller’s own value is replaced', async () => {
    const r = await started();
    const home = join(r.dir, 'vibench');
    expect(r.driver.last.options.env).toEqual({ VIBENCH_DEVICE_HOME: home });
    expect(await secondStart(r, { env: { ...fixtureOf('env').env, VIBENCH_DEVICE_HOME: '/somewhere/else' } })).toEqual({
      ok: true,
      value: undefined,
    });
    expect(r.driver.last.options.env).toMatchObject({
      VIBENCH_SESSION: fixtureOf('env').env.VIBENCH_SESSION,
      VIBENCH_DEVICE_HOME: home,
    });
    r.close();
  });

  it('passes Claude tool selection to the driver only when requested', async () => {
    const r = await started();
    expect(r.driver.last.options).not.toHaveProperty('claudeTools');
    const claudeTools = { search: true, without: ['Workflow'] };
    expect(await secondStart(r, { claudeTools })).toEqual({ ok: true, value: undefined });
    expect(r.driver.last.options.claudeTools).toEqual(claudeTools);
    r.close();
  });

  it('the claudeRuntime goes to the driver as given, and a start without one hands none', async () => {
    const r = await started();
    expect(r.driver.last.options.claudeRuntime).toBeUndefined();
    const claudeRuntime = fixtureOf('claude-runtime').claudeRuntime;
    expect(await secondStart(r, { claudeRuntime, env: undefined })).toEqual({ ok: true, value: undefined });
    expect(r.driver.last.options.claudeRuntime).toEqual(claudeRuntime);
    r.close();
  });

  it('a working directory that does not exist: path_not_found, no Agent started', async () => {
    const r = await started();
    const before = r.driver.sessions.length;
    expect(failure(await secondStart(r, { cwd: join(r.dir, 'missing') }))).toBe('path_not_found');
    expect(r.driver.sessions).toHaveLength(before);
    r.close();
  });

  it('a session whose process is still there cannot be started again: session_exists', async () => {
    const r = await started();
    expect(failure(await secondStart(r, { sessionId: 'as_1' }))).toBe('session_exists');
    r.close();
  });
});
