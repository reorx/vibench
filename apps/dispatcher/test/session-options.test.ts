// session.start options (protocol v23): the drivers only translate them into the Agent's own options
// and refuse what their Agent cannot do before starting anything. What they do in a real claude and
// codex is checked by scripts/mcp-real.ts (kb/docs/dispatcher-internals.md「真实 claude 的检查」).
import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeRuntime } from '@vibench/protocol';
import { SdkDriver } from '../src/agents/claude/sdk-driver.ts';
import { ARTIFACT_TOOLS } from '../src/agents/claude/runtime.ts';
import { CodexDriver } from '../src/agents/codex/driver.ts';
import type { DriverEvent, OpenOptions } from '../src/agents/interface.ts';
import { createLogger } from '../src/log.ts';
import { FakeCodex } from './support/fake-codex.ts';
import { FakeSdk } from './support/fake-sdk.ts';

const PROXY = 'http://127.0.0.1:7999';
const TOKEN = 'as_1.credential-value';
const URL_ROUTER = 'http://127.0.0.1:4620/mcp/crd_1/router';
const NO_ASK = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];
const plain: OpenOptions = { permissions: 'full', cwd: tmpdir(), planMode: false, env: { VIBENCH_SESSION: 's' } };
const coordinator = { name: 'coordinator', url: URL_ROUTER, bearerTokenEnv: 'VIBENCH_MCP_TOKEN' };
/** An isolated Router: MCP only, no built-in tools, no settings, its own system prompt. */
const isolated: OpenOptions = {
  ...plain,
  env: { VIBENCH_MCP_TOKEN: TOKEN },
  mcpServers: [coordinator],
  mcpStrict: true,
  builtinTools: 'none',
  loadSettings: false,
  interactive: false,
  systemPrompt: 'You are a router.',
};

/** The SDK options a new (or resumed) claude session gets; undefined when the driver refused it first. */
async function claudeOptions(open: OpenOptions, resume = false): Promise<Options> {
  const sdk = new FakeSdk();
  const driver = new SdkDriver(() => process.execPath, createLogger('error'), 'test', sdk.factory, undefined, PROXY);
  const session = resume
    ? await driver.resume({ agent: 'claude', agentSessionId: 'saved' }, open, () => {})
    : await driver.create(open, () => {});
  await session.stop();
  return sdk.options!;
}

/** Everything but the functions and the fresh session id, which differ on every start. */
function comparable(options: Options) {
  const { sessionId: _, ...rest } = options;
  return Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [key, typeof value === 'function' ? 'function' : value]),
  );
}

describe('Claude', () => {
  test('without the new fields a coding session starts exactly as before v23', async () => {
    for (const resume of [false, true]) {
      const options = await claudeOptions(plain, resume);
      // The same keys as before (evidence/p1/sdk-options-before.json), in the same order.
      expect(Object.keys(options)).toEqual([
        'cwd',
        'pathToClaudeCodeExecutable',
        'settingSources',
        'systemPrompt',
        'canUseTool',
        'resume',
        'sessionId',
        'extraArgs',
        'effort',
        'model',
        'env',
        'settings',
        'spawnClaudeCodeProcess',
        'permissionMode',
        'allowDangerouslySkipPermissions',
      ]);
      expect(options).toMatchObject({
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        canUseTool: expect.any(Function),
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
      });
      expect(options.env).toMatchObject({ NO_PROXY: '', no_proxy: '', HTTPS_PROXY: PROXY });
    }
  });

  test('the defaults spelled out give the same options as leaving them out', async () => {
    const spelled = await claudeOptions({
      ...plain,
      mcpServers: [],
      mcpStrict: false,
      builtinTools: 'all',
      loadSettings: true,
      interactive: true,
    });
    expect(comparable(spelled)).toEqual(comparable(await claudeOptions(plain)));
  });

  test('an isolated Router: only the MCP tools, no settings, its own system prompt, no questions', async () => {
    const options = await claudeOptions(isolated);
    expect(options).toMatchObject({
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      systemPrompt: 'You are a router.',
      disallowedTools: NO_ASK,
      permissionMode: 'bypassPermissions',
      mcpServers: {
        coordinator: {
          type: 'http',
          url: URL_ROUTER,
          alwaysLoad: true,
          headers: { Authorization: 'Bearer ${VIBENCH_MCP_TOKEN}' },
        },
      },
    });
    expect(options.canUseTool).toBeUndefined();
    expect(options.env?.VIBENCH_MCP_TOKEN).toBe(TOKEN);
  });

  test('behind the MCP relay the servers get the time limit of a call (KI-147, KI-148)', async () => {
    const options = await claudeOptions({ ...isolated, mcpToolTimeoutMs: 690_000 });
    expect(options.mcpServers).toEqual({
      coordinator: {
        type: 'http',
        url: URL_ROUTER,
        alwaysLoad: true,
        timeout: 690_000,
        headers: { Authorization: 'Bearer ${VIBENCH_MCP_TOKEN}' },
      },
    });
    expect((await claudeOptions(isolated)).mcpServers?.coordinator).not.toHaveProperty('timeout');
  });

  test('the credential is in the environment only: nothing the SDK turns into arguments has it', async () => {
    const { env: _, ...rest } = await claudeOptions(isolated);
    expect(JSON.stringify(rest)).not.toContain(TOKEN);
  });

  test('read and Bash: the three read-only tools and Bash, the settings and CLAUDE.md as usual', async () => {
    const options = await claudeOptions({ ...plain, builtinTools: 'read_bash' });
    expect(options.tools).toEqual(['Read', 'Grep', 'Glob', 'Bash']);
    expect(options.settingSources).toEqual(['user', 'project', 'local']);
  });

  test('read, Bash and Write (v24): the read_bash tools and Write, the settings as usual', async () => {
    const options = await claudeOptions({ ...plain, builtinTools: 'read_bash_write' });
    expect(options.tools).toEqual(['Read', 'Grep', 'Glob', 'Bash', 'Write']);
    expect(options.settingSources).toEqual(['user', 'project', 'local']);
  });

  test('without questions and plan mode: no callback, the three tools disallowed with the runtime’s', async () => {
    const runtime: ClaudeRuntime = {
      artifact: 'design_skills',
      claudeAiSkills: false,
      claudeAiPlugins: false,
      gitInstructions: false,
      manualOnlySkills: [],
    };
    const options = await claudeOptions({ ...plain, interactive: false, claudeRuntime: runtime });
    expect(options.canUseTool).toBeUndefined();
    expect(options.disallowedTools).toEqual([...ARTIFACT_TOOLS, ...NO_ASK]);
    expect(options).not.toHaveProperty('tools');
  });

  test('adds ToolSearch only to explicit tool lists', async () => {
    const claudeTools = { search: true };
    expect((await claudeOptions({ ...isolated, claudeTools })).tools).toEqual(['ToolSearch']);
    expect((await claudeOptions({ ...plain, builtinTools: 'read_bash', claudeTools })).tools).toEqual([
      'Read',
      'Grep',
      'Glob',
      'Bash',
      'ToolSearch',
    ]);
    expect(await claudeOptions({ ...plain, builtinTools: 'all', claudeTools })).not.toHaveProperty('tools');
  });

  test('merges exclusions with runtime and interaction rules, including interactive starts', async () => {
    const without = ['Workflow', 'ScheduleWakeup', 'ListAgents'];
    const claudeTools = { without };
    const claudeRuntime: ClaudeRuntime = {
      artifact: 'design_skills',
      claudeAiSkills: false,
      claudeAiPlugins: false,
      gitInstructions: false,
      manualOnlySkills: [],
    };
    const worker = await claudeOptions({ ...plain, interactive: false, claudeRuntime, claudeTools });
    expect(worker.disallowedTools).toEqual([...ARTIFACT_TOOLS, ...NO_ASK, ...without]);
    expect((await claudeOptions({ ...plain, claudeTools })).disallowedTools).toEqual(without);
  });

  test('a server without a credential gets no headers', async () => {
    const options = await claudeOptions({
      ...plain,
      mcpServers: [{ name: 'local', url: 'http://localhost:4620/mcp' }],
    });
    expect(options.mcpServers).toEqual({ local: { type: 'http', url: 'http://localhost:4620/mcp', alwaysLoad: true } });
    expect(options).not.toHaveProperty('strictMcpConfig');
  });

  test('a credential variable env does not have refuses the start before claude is started', async () => {
    const sdk = new FakeSdk();
    const driver = new SdkDriver(() => process.execPath, createLogger('error'), 'test', sdk.factory, undefined, PROXY);
    await expect(driver.create({ ...isolated, env: {} }, () => {})).rejects.toMatchObject({ code: 'invalid_command' });
    expect(sdk.options).toBeUndefined();
  });

  test('a resumed session gets the options it is given again', async () => {
    const options = await claudeOptions(isolated, true);
    expect(options.resume).toBe('saved');
    expect(comparable({ ...options, resume: undefined })).toEqual(
      comparable({ ...(await claudeOptions(isolated)), resume: undefined }),
    );
  });
});

describe('Codex', () => {
  const codexPlain: OpenOptions = { ...plain, model: 'gpt-6.1-sol', effort: 'low' };

  function codex() {
    const rpc = new FakeCodex();
    const events: DriverEvent[] = [];
    return { rpc, events, driver: new CodexDriver(() => '/codex', rpc.factory) };
  }

  test.each([false, true])(
    'connects the MCP servers with -c arguments of the app-server, on resume too (%s)',
    async (resume) => {
      const { rpc, driver } = codex();
      const open = {
        ...codexPlain,
        env: { VIBENCH_MCP_TOKEN: TOKEN },
        mcpServers: [coordinator, { name: 'plain', url: 'http://localhost:1/mcp' }],
        interactive: false,
      };
      const session = resume
        ? await driver.resume({ agent: 'codex', agentSessionId: 'thread-1' }, open, () => {})
        : await driver.create(open, () => {});
      await session.stop();
      expect(rpc.config).toEqual([
        '-c',
        `mcp_servers.coordinator.url="${URL_ROUTER}"`,
        '-c',
        'mcp_servers.coordinator.bearer_token_env_var="VIBENCH_MCP_TOKEN"',
        '-c',
        'mcp_servers.plain.url="http://localhost:1/mcp"',
      ]);
      // The value goes to the app-server's environment; Codex reads it there.
      expect(rpc.env?.VIBENCH_MCP_TOKEN).toBe(TOKEN);
      expect(rpc.config!.join(' ')).not.toContain(TOKEN);
    },
  );

  test('behind the MCP relay each server gets tool_timeout_sec, in whole seconds (KI-147, KI-148)', async () => {
    const { rpc, driver } = codex();
    const open = { ...codexPlain, env: { VIBENCH_MCP_TOKEN: TOKEN }, mcpServers: [coordinator], interactive: false, mcpToolTimeoutMs: 690_000 };
    await (await driver.create(open, () => {})).stop();
    expect(rpc.config).toEqual([
      '-c',
      `mcp_servers.coordinator.url="${URL_ROUTER}"`,
      '-c',
      'mcp_servers.coordinator.bearer_token_env_var="VIBENCH_MCP_TOKEN"',
      '-c',
      'mcp_servers.coordinator.tool_timeout_sec=690',
    ]);
  });

  test('without MCP servers the app-server gets no extra arguments', async () => {
    const { rpc, driver } = codex();
    await (await driver.create(codexPlain, () => {})).stop();
    expect(rpc.config).toEqual([]);
  });

  test('quotes an address so that it stays one TOML string', async () => {
    const { rpc, driver } = codex();
    const url = 'http://127.0.0.1:4620/mcp/"x"\\y?name=a b';
    await (await driver.create({ ...codexPlain, mcpServers: [{ name: 'odd', url }] }, () => {})).stop();
    expect(rpc.config).toEqual(['-c', `mcp_servers.odd.url=${JSON.stringify(url)}`]);
  });

  test('client IDs follow both start and steer', async () => {
    const { rpc, driver } = codex();
    const session = await driver.create(codexPlain, () => {});
    await session.send('first', undefined, 'a');
    await session.send('second', undefined, 'b');
    expect(rpc.calls.slice(-2).map((c) => [c.method, c.params.clientUserMessageId])).toEqual([
      ['turn/start', 'a'],
      ['turn/steer', 'b'],
    ]);
    await session.stop();
  });

  test.each([false, true])('isolates tools and instructions on start and resume, resume=%p', async (resume) => {
    const { rpc, driver } = codex();
    rpc.handle = async (method, params) =>
      method === 'config/read'
        ? { config: { mcp_servers: resume ? {} : { personal: {}, project: {}, mine: {} } } }
        : rpc.result(method, params);
    const options: OpenOptions = {
      ...codexPlain,
      systemPrompt: 'base',
      builtinTools: 'none',
      loadSettings: false,
      mcpStrict: true,
      mcpServers: [{ name: 'mine', url: URL_ROUTER, required: true }],
    };
    const session = resume
      ? await driver.resume({ agent: 'codex', agentSessionId: 'thread-1' }, options, () => {})
      : await driver.create(options, () => {});
    expect(rpc.calls.at(-1)?.params).toMatchObject({
      baseInstructions: 'base',
      developerInstructions: '',
      environments: [],
      config: {
        project_doc_max_bytes: 0,
        'features.shell_tool': false,
        'features.code_mode': { enabled: false, direct_only_tool_namespaces: ['mcp__mine'] },
        ...(!resume ? { 'mcp_servers.personal.enabled': false, 'mcp_servers.project.enabled': false } : {}),
      },
    });
    expect(rpc.config).toContain('mcp_servers.mine.required=true');
    await session.stop();
  });

  test.each([['builtinTools: read_bash_write', { builtinTools: 'read_bash_write' }]] as const)(
    'refuses %s before starting the app-server',
    async (_label, field) => {
      for (const resume of [false, true]) {
        const { rpc, events, driver } = codex();
        const open = { ...codexPlain, ...field } as OpenOptions;
        const started = resume
          ? driver.resume({ agent: 'codex', agentSessionId: 'thread-1' }, open, (event) => events.push(event))
          : driver.create(open, (event) => events.push(event));
        await expect(started).rejects.toMatchObject({ code: 'capability_unavailable' });
        expect(rpc.handlers).toBeUndefined();
        expect(rpc.calls).toEqual([]);
        expect(events).toEqual([]);
      }
    },
  );

  test('takes the values that ask for nothing: all tools, settings loaded, not strict', async () => {
    const { rpc, driver } = codex();
    await (
      await driver.create(
        { ...codexPlain, builtinTools: 'all', loadSettings: true, mcpStrict: false, interactive: false },
        () => {},
      )
    ).stop();
    expect(rpc.calls.map((call) => call.method)).toContain('thread/start');
  });
});
