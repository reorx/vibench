// agent.version and agent.update (v47): what the drivers run, with which environment, and how each end is
// reported. Stand-in command lines (support/agent-cli.ts), no network, never a real claude, codex, agy or pi.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentId } from '@vibench/protocol';
import { AgyDriver } from '../src/agents/agy/driver.ts';
import { ClaudeGuard } from '../src/agents/claude/guard.ts';
import { SdkDriver } from '../src/agents/claude/sdk-driver.ts';
import { CodexDriver } from '../src/agents/codex/driver.ts';
import type { AgentDriver } from '../src/agents/interface.ts';
import { appWith } from '../src/agents/maintenance.ts';
import { PiDriver } from '../src/agents/pi/driver.ts';
import { OUTPUT_TAIL_BYTES, outputTail } from '../src/agents/run-command.ts';
import { CommandError } from '../src/errors.ts';
import { createLogger } from '../src/log.ts';
import { FakeCli, publisher } from './support/agent-cli.ts';
import { test as it } from './support/event-loop.ts';
import { traceHang } from './support/hang-trace.ts';
import { fc } from './support/property.ts';

const AGENTS: { agent: AgentId; version: (v: string) => string; published: (v: string) => string; asked: string }[] = [
  {
    agent: 'claude',
    version: (v) => `${v} (Claude Code)\n`,
    published: (v) => `${v}\n`,
    // Through the proxy: the address it asks for is the publisher's, not the proxy's own.
    asked: 'http://releases.test/latest',
  },
  {
    agent: 'codex',
    version: (v) => `codex-cli ${v}\n`,
    published: (v) => JSON.stringify({ assets: [{ name: 'codex-1.0.0' }], tag_name: `rust-v${v}` }),
    asked: '/channels/latest',
  },
  {
    agent: 'agy',
    version: (v) => `${v}\n`,
    published: (v) => JSON.stringify({ version: v, url: 'https://releases.test/9.9.9/agy' }),
    asked: `/manifests/darwin_${process.arch === 'arm64' ? 'arm64' : 'amd64'}.json`,
  },
  {
    agent: 'pi',
    version: (v) => `${v}\n`,
    published: (v) => JSON.stringify({ ok: true, version: v }),
    asked: '/api/latest-version',
  },
];

const signal = () => new AbortController().signal;
let dir: string;
let cleanups: (() => void)[] = [];
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-update-')));
  mkdirSync(join(dir, 'claude-config'));
  // What claude's driver reads the channel from: never the user's ~/.claude.
  setEnv('CLAUDE_CONFIG_DIR', join(dir, 'claude-config'));
  setEnv('VIBENCH_TEST_INHERITED', 'must not get through');
  setEnv('ANTHROPIC_API_KEY', 'must not get through');
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function setEnv(name: string, value: string): void {
  const before = process.env[name];
  process.env[name] = value;
  cleanups.push(() => (before === undefined ? delete process.env[name] : (process.env[name] = before)));
}

interface Setup {
  body?: string;
  status?: number;
  path?: string;
  update?: string;
}
/** A driver over a stand-in command line at 1.0.0, with 1.2.0 published unless said otherwise. */
function setup(agent: AgentId, { body, status, path, update }: Setup = {}) {
  const spec = AGENTS.find((entry) => entry.agent === agent)!;
  const cli = new FakeCli(dir, agent, spec.version('1.0.0'), update);
  const published = publisher(body ?? spec.published('1.2.0'), status);
  cleanups.push(published.stop);
  const recorded: { pid: number; agent: AgentId }[] = [];
  const record = (pid: number, of: AgentId) => void recorded.push({ pid, agent: of });
  const log = createLogger('error');
  const at = () => path ?? cli.path;
  const guard = new ClaudeGuard(dir);
  const drivers: Record<AgentId, () => AgentDriver> = {
    claude: () =>
      new SdkDriver(at, log, 'test', undefined, guard, published.url, record, undefined, dir, 'http://releases.test'),
    codex: () => new CodexDriver(at, undefined, record, published.url),
    agy: () => new AgyDriver(at, log, { home: join(dir, 'agy-home'), record, releases: published.url }),
    pi: () => new PiDriver(at, log, { stateDir: join(dir, 'state'), record, releases: published.url }),
  };
  return { driver: drivers[agent](), cli, published, recorded, guard, proxy: published.url };
}

const alive = (pid: number) => Bun.spawnSync(['/bin/kill', '-0', '--', `-${pid}`], { stderr: 'ignore' }).exitCode === 0;
async function until<T>(probe: () => T | undefined | false, what: string): Promise<T> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await Bun.sleep(5)) {
    const value = probe();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}
const failure = (run: Promise<unknown>) =>
  run.then(
    () => undefined,
    (error: unknown) => error as CommandError,
  );

describe.each(AGENTS)('$agent', ({ agent, version, asked }) => {
  it('reads the installed and the latest version, and runs nothing but --version', async () => {
    const trace = traceHang(`agent-update ${agent}`, () => ({
      calls: cli.calls.map((call) => `${call.pid} ${call.command}`),
      asked: published.asked,
    }));
    cleanups.push(trace.end);
    const { driver, cli, published, recorded } = setup(agent);
    expect(await driver.version(signal())).toEqual({ agent, current: '1.0.0', latest: '1.2.0' });
    trace.step('versions read');
    expect(cli.calls.map((call) => call.command)).toEqual(['--version']);
    expect(published.asked.map((url) => url.replace(published.url, ''))).toEqual([asked]);
    // Its own process and the ones that ask for it.
    expect(recorded.length).toBeGreaterThanOrEqual(2);
    expect(recorded.every((entry) => entry.agent === agent)).toBe(true);
  });

  it('does not know the latest version when its publisher fails or says something else: the reason, not an error', async () => {
    const down = setup(agent, { status: 503 });
    expect(await down.driver.version(signal())).toMatchObject({
      current: '1.0.0',
      latest: null,
      error: { code: 'agent_latest_unreachable', detail: expect.stringContaining('503') },
    });
    rmSync(down.cli.path);
    const odd = setup(agent, { body: '<html>maintenance</html>' });
    expect(await odd.driver.version(signal())).toMatchObject({
      current: '1.0.0',
      latest: null,
      error: { code: 'agent_latest_unreachable' },
    });
  });

  it('asks nobody when it is not installed, and has nothing to update', async () => {
    const { driver, cli, published, recorded } = setup(agent, { path: join(dir, 'not-there') });
    expect(await driver.version(signal())).toEqual({ agent, current: null, latest: null });
    expect(await failure(driver.update(signal()))).toMatchObject({ code: 'agent_not_found' });
    expect([...cli.calls, ...published.asked, ...recorded]).toEqual([]);
  });

  it('updates: the versions around it, its output, a recorded process', async () => {
    const { driver, cli, recorded } = setup(agent, {
      update: `echo 'Downloading 1.2.0'; echo 'a note' >&2; printf '${version('1.2.0').trim()}' >"$dir/version"; echo Done`,
    });
    const report = await driver.update(signal());
    expect(report).toMatchObject({ agent, before: '1.0.0', after: '1.2.0' });
    expect(report.output.split('\n').toSorted()).toEqual(['Done', 'Downloading 1.2.0', 'a note']);
    expect(cli.calls.map((call) => call.command)).toEqual(['--version', 'update', '--version']);
    expect(recorded).toEqual(cli.calls.map(({ pid }) => ({ pid, agent })));
  });

  it('gives its processes no VIBENCH_ variable, and has its own directory on PATH', async () => {
    const { driver, cli } = setup(agent);
    await driver.update(signal());
    expect(cli.calls).toHaveLength(3);
    for (const call of cli.calls) expect(call).toMatchObject({ vibench: '', path: expect.arrayContaining([dir]) });
  });

  it('a wrapper that runs the one PATH finds is not sent back to itself', async () => {
    mkdirSync(join(dir, 'installed'));
    const { driver } = setup(agent);
    writeFileSync(join(dir, 'wrapper'), '');
    const real = new FakeCli(join(dir, 'installed'), agent, '1.0.0', `echo 1.2.0 >"$dir/version"`);
    setEnv('PATH', `${real.dir}:${process.env.PATH}`);
    expect(await driver.update(signal())).toMatchObject({ before: '1.0.0', after: '1.2.0' });
    expect(real.calls.map((call) => call.command)).toEqual(['--version', 'update', '--version']);
  });

  it('fails with what the update printed; the version stays', async () => {
    const { driver, cli } = setup(agent, { update: `echo 'Downloading'; echo 'no space left on device' >&2; exit 3` });
    const error = await failure(driver.update(signal()));
    expect(error).toMatchObject({ code: 'agent_update_failed', message: expect.stringContaining('exit 3') });
    expect(error?.detail).toContain('no space left on device');
    expect(cli.calls.map((call) => call.command)).toEqual(['--version', 'update']);
  });

  it('fails when what it installed does not run', async () => {
    const { driver } = setup(agent, { update: `rm "$dir/version"; echo Done` });
    expect(await failure(driver.update(signal()))).toMatchObject({ code: 'agent_update_failed', detail: 'Done' });
  });

  it('ends the update and what it started when it is aborted, and says what it had printed', async () => {
    const { driver, cli } = setup(agent, { update: `sleep 600 & echo 'Downloading 40%'; touch "$dir/running"; wait` });
    const controller = new AbortController();
    const updating = failure(driver.update(controller.signal));
    await until(() => existsSync(join(dir, 'running')), 'the update to run');
    const { pid } = cli.calls.find((call) => call.command === 'update')!;
    expect(alive(pid)).toBe(true);
    controller.abort();
    expect(await updating).toMatchObject({ code: 'agent_timeout', detail: 'Downloading 40%' });
    expect(alive(pid)).toBe(false);
  });
});

describe('claude', () => {
  it('goes through the proxy with everything, and past it with nothing', async () => {
    const { driver, cli, proxy } = setup('claude');
    await driver.version(signal());
    await driver.update(signal());
    expect(cli.calls).toHaveLength(4);
    for (const call of cli.calls) expect(call).toMatchObject({ httpsProxy: proxy, noProxy: '', anthropicKey: '' });
  });

  it('follows the channel of the user’s settings', async () => {
    writeFileSync(join(dir, 'claude-config', 'settings.json'), '{\n  "autoUpdatesChannel" : "stable"\n}');
    const { driver, published } = setup('claude');
    await driver.version(signal());
    expect(published.asked).toEqual(['http://releases.test/stable']);
  });

  it('starts nothing while Claude is paused', async () => {
    const { driver, cli, published, recorded } = setup('claude');
    writeFileSync(join(dir, '.halt.claude'), 'quota');
    for (const run of [driver.version(signal()), driver.update(signal())])
      expect(await failure(run)).toMatchObject({ code: 'claude_halted', detail: 'quota' });
    expect([...cli.calls, ...published.asked, ...recorded]).toEqual([]);
  });

  it('is ended by a pause that comes while it updates, and says so', async () => {
    const { driver, cli, guard } = setup('claude', { update: `touch "$dir/running"; sleep 600` });
    const updating = failure(driver.update(signal()));
    await until(() => existsSync(join(dir, 'running')), 'the update to run');
    writeFileSync(join(dir, '.halt.claude'), 'quota');
    await guard.refresh();
    expect(await updating).toMatchObject({ code: 'claude_halted' });
    expect(alive(cli.calls.at(-1)!.pid)).toBe(false);
  });
});

describe('codex', () => {
  it('has the directory its installer installs into on PATH, so that the shell profile is left alone', async () => {
    setEnv('CODEX_INSTALL_DIR', join(dir, 'bin'));
    const { driver, cli } = setup('codex');
    await driver.update(signal());
    expect(cli.calls.find((call) => call.command === 'update')?.path).toContain(join(dir, 'bin'));
  });

  it('is done when the command is, and leaves the service it restarted running', async () => {
    const { driver } = setup('codex', { update: `sleep 600 & echo $! >"$dir/service"; echo Done` });
    expect(await driver.update(signal())).toMatchObject({ output: 'Done' });
    const service = Number(readFileSync(join(dir, 'service'), 'utf8'));
    // Throws when it is gone. Ours: this test started it.
    process.kill(service, 'SIGKILL');
  });
});

describe('agy', () => {
  it('does not follow Claude’s proxy, and only its updates by itself are off', async () => {
    const { driver, cli } = setup('agy');
    await driver.update(signal());
    for (const call of cli.calls) expect(call).toMatchObject({ httpsProxy: '', agyNoAutoUpdate: 'true' });
  });
});

it.each([
  ['Homebrew', 'Caskroom/codex/1.0.0'],
  ['npm', 'lib/node_modules/@openai/codex/bin'],
])('does not compare a command line of %s with the Agent’s own releases', async (manager, place) => {
  mkdirSync(join(dir, place), { recursive: true });
  const path = join(dir, place, 'codex');
  copyFileSync(new FakeCli(join(dir, place), 'unused', 'codex-cli 1.0.0').path, path);
  const { driver, published } = setup('codex', { path });
  const report = await driver.version(signal());
  expect(report).toMatchObject({ current: '1.0.0', latest: null, error: { code: 'agent_latest_unsupported' } });
  expect(report.error?.message).toContain(manager);
  expect(published.asked).toEqual([]);
});

describe('a command line inside an app', () => {
  // Files and not links, which are resolved. Made once, and the same file twice: macOS scans each new one.
  const apps = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-apps-')));
  const ofChatGPT = join(apps, 'ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
  const ofItsOwn = join(apps, 'claude/versions/bundles/1.0.0@b8af/claude.app/Contents/MacOS/claude');
  beforeAll(() => {
    for (const path of [ofChatGPT, ofItsOwn]) mkdirSync(dirname(path), { recursive: true });
    copyFileSync(join(import.meta.dirname, 'support/fake-cli.sh'), ofChatGPT);
    linkSync(ofChatGPT, ofItsOwn);
  });
  afterAll(() => rmSync(apps, { recursive: true, force: true }));

  it.each(['its own path', 'a link'])('is left to the app that brought it, found by %s', async (by) => {
    const path = by === 'a link' ? join(dir, 'linked') : ofChatGPT;
    if (by === 'a link') symlinkSync(ofChatGPT, path);
    const { driver, published } = setup('codex', { path });
    // Its state is kept where it is called from.
    const cli = new FakeCli(dirname(path), 'unused', 'codex-cli 1.0.0\n');
    const error = { code: 'agent_update_unsupported', message: 'codex comes with ChatGPT.app, which updates it' };
    expect(await driver.version(signal())).toEqual({ agent: 'codex', current: '1.0.0', latest: null, error });
    expect(await failure(driver.update(signal()))).toMatchObject(error);
    expect(cli.calls.map((call) => call.command)).toEqual(['--version']);
    expect(published.asked).toEqual([]);
  });

  it('updates itself when the app is only its own wrapping, as Claude Code’s installer has it', async () => {
    const path = join(dir, 'linked');
    symlinkSync(ofItsOwn, path);
    const { driver } = setup('claude', { path, update: `echo '1.2.0 (Claude Code)' >"$dir/version"` });
    expect(await driver.version(signal())).toEqual({ agent: 'claude', current: '1.0.0', latest: '1.2.0' });
    expect(await driver.update(signal())).toMatchObject({ before: '1.0.0', after: '1.2.0' });
  });

  it('is told by its path: in the Resources of an app, the outermost one', () => {
    const chatGPT = '/Applications/ChatGPT.app/Contents/Resources/codex-cli';
    expect(appWith(`${chatGPT}/bin/codex`)).toBe('ChatGPT');
    expect(appWith(`${chatGPT}/CodexCLI.app/Contents/MacOS/codex`)).toBe('ChatGPT');
    for (const path of [
      '/Users/me/.local/share/claude/versions/bundles/2.1.354@b8af/claude.app/Contents/MacOS/claude',
      '/Users/me/.codex/packages/standalone/releases/0.179.0/bin/codex',
      '/opt/homebrew/Caskroom/codex/0.179.0/codex',
      '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js',
    ])
      expect(appWith(path)).toBeUndefined();

    const segment = fc.constantFrom('A.app', 'My App.app', '.app', 'Contents', 'Resources', 'MacOS', 'bin', 'x.apps');
    fc.assert(
      fc.property(fc.array(segment, { maxLength: 9 }), (parts) => {
        const at = parts.findIndex(
          (part, i) => /.\.app$/.test(part) && parts[i + 1] === 'Contents' && parts[i + 2] === 'Resources',
        );
        expect(appWith(`/${[...parts, 'codex'].join('/')}`)).toBe(at < 0 ? undefined : parts[at]!.slice(0, -4));
      }),
      { numRuns: 2000 },
    );
  });
});

it('is an error when the installed one does not say its version', async () => {
  const { driver, cli } = setup('codex');
  cli.install('nothing useful\n');
  expect(await failure(driver.version(signal()))).toMatchObject({ code: 'internal_error', detail: 'nothing useful' });
});

describe('outputTail', () => {
  it('reads like the terminal: no colours, no progress bar on the way, no links', () => {
    expect(outputTail('\x1b[32m✔\x1b[0m Downloaded\r\n10%\r50%\r100%\nDone\x07\n\n')).toBe('✔ Downloaded\n100%\nDone');
    expect(outputTail('see \x1b]8;;https://a.test\x1b\\the log\x1b]8;;\x1b\\')).toBe('see the log');
  });

  it('is the end of the text within the limit, cut between characters, whatever was printed', () => {
    const text = fc.string({ unit: fc.constantFrom('a', '中', '😀', '\n', ' ', 'é'), maxLength: 4000 });
    fc.assert(
      fc.property(text, fc.integer({ min: 4, max: OUTPUT_TAIL_BYTES }), (printed, limit) => {
        const tail = outputTail(printed, limit);
        const whole = printed.trim();
        expect(whole.endsWith(tail)).toBe(true);
        expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(limit);
        // Nothing is dropped that would have fitted: one more character is too long.
        const next = [...whole.slice(0, whole.length - tail.length)].at(-1);
        if (next !== undefined) expect(Buffer.byteLength(next + tail)).toBeGreaterThan(limit);
      }),
    );
  });

  it('leaves no control character, and takes no time over one long line', () => {
    const printed = fc.string({
      unit: fc.constantFrom('a', '\x1b', '[', ']', '\r', '\n', '\x07', '\x00', 'm', '3', ';'),
    });
    fc.assert(fc.property(printed, (value) => expect(outputTail(value)).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/)));
    expect(outputTail('x'.repeat(64 * 1024))).toHaveLength(OUTPUT_TAIL_BYTES);
  });
});
