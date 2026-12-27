import { createHash } from 'node:crypto';
import { describe, expect, it } from '@vibench/test-kit';
import {
  LOCAL_COMMAND_NAMES,
  REQUEST_CANCEL_REASONS,
  eventEnvelopeSchema,
  eventSchema,
  localCommandSchema,
  sessionEndReasonSchema,
  sessionEndedPayload,
} from '../src/index.ts';
import { runnerFixture as fixture, runnerFixtures } from './support/runner-fixtures.ts';

// The calls the Dispatcher's local runner takes and the events its drivers report. They were the protocol's
// session.* commands and event messages until B10 (kb/plans/2026-12-07-runtime-layering/issue-on-sessions.md
// 「B10 删的和改名的」); the examples are in packages/sessions/fixtures/, and the rules they do not show are below.

const COMMAND_FIXTURES = (group: 'valid' | 'invalid') =>
  runnerFixtures(group).filter(({ name }) => name.startsWith('command.session.'));
const EVENT_FIXTURES = (group: 'valid' | 'invalid') =>
  runnerFixtures(group).filter(({ name }) => name.startsWith('event.'));

function issuePaths(message: unknown) {
  return localCommandSchema.safeParse(message).error?.issues.map((issue) => issue.path) ?? [];
}

describe('golden fixtures', () => {
  it.each(COMMAND_FIXTURES('valid'))('accepts $name and keeps every field', ({ message }) => {
    expect(localCommandSchema.parse(message)).toEqual(message);
  });

  it.each(COMMAND_FIXTURES('invalid'))('rejects $name', ({ message }) => {
    expect(localCommandSchema.safeParse(message).success).toBe(false);
  });

  it.each(EVENT_FIXTURES('valid'))('accepts $name and keeps every field', ({ message }) => {
    expect(eventSchema.parse(message)).toEqual(message);
  });

  it.each(EVENT_FIXTURES('invalid'))('rejects $name', ({ message }) => {
    expect(eventSchema.safeParse(message).success).toBe(false);
  });

  it('has a call fixture for every call name', () => {
    const names = new Set(COMMAND_FIXTURES('valid').map(({ message }) => message.name));
    expect([...names].sort()).toEqual([...LOCAL_COMMAND_NAMES].sort());
  });

  it('ignores fields it does not know', () => {
    const message = fixture('command.session.send');
    message.payload.priority = 'high';
    message.traceId = 'abc';
    expect(localCommandSchema.parse(message)).toEqual(fixture('command.session.send'));
  });

  it('passes a raw claude message through untouched, including fields it has never seen', () => {
    const message = fixture('event.session.message.assistant');
    message.payload.message.some_future_field = { nested: [1, 2, 3] };
    expect(eventSchema.parse(message)).toEqual(message);
  });

  it('keeps the tool input of a request as is', () => {
    const message = fixture('event.session.request.question');
    message.payload.input.metadata = { source: 'future' };
    expect(eventSchema.parse(message)).toEqual(message);
  });
});

describe('session.start', () => {
  it('can open a new session without input', () => {
    const message = fixture('command.session.start');
    delete message.payload.prompt;
    expect(localCommandSchema.safeParse(message).success).toBe(true);
  });

  it('can resume a claude session without sending anything', () => {
    const message = fixture('command.session.start.resume');
    expect(message.payload.prompt).toBeUndefined();
    expect(localCommandSchema.safeParse(message).success).toBe(true);
  });

  it('can resume a claude session and send a message at once', () => {
    const message = fixture('command.session.start.resume');
    message.payload.prompt = '继续';
    expect(localCommandSchema.safeParse(message).success).toBe(true);
  });

  it('restarts a session under the same sessionId: a prompt and firstSeq, no resume', () => {
    const message = fixture('command.session.start.restart');
    expect(message.payload.resume).toBeUndefined();
    const parsed = localCommandSchema.parse(message);
    expect(parsed.name === 'session.start' && parsed.payload.firstSeq).toBe(4);
  });

  it('sends the prompt byte for byte', () => {
    const message = fixture('command.session.start');
    message.payload.prompt = '  保留首尾空白和换行\n\n';
    const parsed = localCommandSchema.parse(message);
    expect(parsed.name === 'session.start' && parsed.payload.prompt).toBe('  保留首尾空白和换行\n\n');
  });

  it('has the permissions of the session, not a role: coding, side and reporter are gone', () => {
    for (const [name, permissions] of [
      ['command.session.start', 'full'],
      ['command.session.start.side', 'read'],
      ['command.session.start.reporter', 'read_with_cli'],
    ] as const) {
      const message = fixture(name);
      expect(message.payload).not.toHaveProperty('role');
      expect(message.payload.permissions).toBe(permissions);
    }
    const old = fixture('command.session.start');
    delete old.payload.permissions;
    old.payload.role = 'coding';
    expect(issuePaths(old)).toContainEqual(['payload', 'permissions']);
  });

  it('refuses permissions it does not know', () => {
    expect(issuePaths(fixture('command.session.start.unknown-permissions', 'invalid'))).toContainEqual([
      'payload',
      'permissions',
    ]);
  });
});

describe('session.start env', () => {
  function envOf(message: unknown) {
    const parsed = localCommandSchema.parse(message);
    return parsed.name === 'session.start' ? parsed.payload.env : 'not session.start';
  }

  it('carries VIBENCH_ variables for the Agent process, values as they are', () => {
    expect(envOf(fixture('command.session.start.env'))).toEqual({
      VIBENCH_URL: 'http://127.0.0.1:4620',
      VIBENCH_SESSION: 'ses_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A',
      VIBENCH_SESSION_AUTH: 'test-session-auth',
    });
  });

  it('carries the same env when a session is resumed', () => {
    const message = fixture('command.session.start.resume');
    message.payload.env = fixture('command.session.start.env').payload.env;
    expect(envOf(message)).toEqual(fixture('command.session.start.env').payload.env);
  });

  it('needs no env: a session started without one has none', () => {
    expect(envOf(fixture('command.session.start'))).toBeUndefined();
  });

  it.each([
    'PATH',
    'HTTP_PROXY',
    'https_proxy',
    'NO_PROXY',
    'NODE_OPTIONS',
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'vibench_url',
    'VIBENCH_url',
    'VIBENCH_',
    'XVIBENCH_URL',
  ])('rejects %s: only VIBENCH_ variables can be set', (name) => {
    const message = fixture('command.session.start.env');
    message.payload.env[name] = 'value';
    expect(issuePaths(message)).toContainEqual(['payload', 'env', name]);
  });

  it('rejects a value that is not a string', () => {
    const message = fixture('command.session.start.env');
    message.payload.env.VIBENCH_SESSION = 42;
    expect(localCommandSchema.safeParse(message).success).toBe(false);
  });
});

describe('session.start claudeRuntime', () => {
  function runtimeOf(message: unknown) {
    const parsed = localCommandSchema.parse(message);
    return parsed.name === 'session.start' ? parsed.payload.claudeRuntime : 'not session.start';
  }

  it('carries the five settings of a claude session, skill names in the given order', () => {
    expect(runtimeOf(fixture('command.session.start.claude-runtime'))).toEqual({
      artifact: 'design_skills',
      claudeAiSkills: false,
      claudeAiPlugins: false,
      gitInstructions: true,
      manualOnlySkills: ['code-review', 'simplify', 'security-review', 'init', 'dataviz', 'engineering:standup'],
    });
  });

  it('carries the same snapshot when a session is resumed', () => {
    const message = fixture('command.session.start.resume');
    message.payload.claudeRuntime = fixture('command.session.start.claude-runtime').payload.claudeRuntime;
    expect(runtimeOf(message)).toEqual(message.payload.claudeRuntime);
  });

  it('needs no claudeRuntime: a session from before it existed has none', () => {
    expect(runtimeOf(fixture('command.session.start'))).toBeUndefined();
  });

  it.each(['off', 'design_skills', 'on'])('knows the Artifact mode %s', (artifact) => {
    const message = fixture('command.session.start.claude-runtime');
    message.payload.claudeRuntime.artifact = artifact;
    expect(runtimeOf(message)).toMatchObject({ artifact });
  });

  it('rejects an Artifact mode it does not know', () => {
    expect(issuePaths(fixture('command.session.start.claude-runtime-unknown-artifact', 'invalid'))).toContainEqual([
      'payload',
      'claudeRuntime',
      'artifact',
    ]);
  });

  it('is only for claude: a codex session with it is not valid', () => {
    expect(issuePaths(fixture('command.session.start.claude-runtime-codex', 'invalid'))).toContainEqual([
      'payload',
      'claudeRuntime',
    ]);
  });

  it.each(['artifact', 'claudeAiSkills', 'claudeAiPlugins', 'gitInstructions', 'manualOnlySkills'])(
    'needs %s: a whole snapshot, never a part of one',
    (field) => {
      const message = fixture('command.session.start.claude-runtime');
      delete message.payload.claudeRuntime[field];
      expect(issuePaths(message)).toContainEqual(['payload', 'claudeRuntime', field]);
    },
  );

  it('accepts an empty skill list and a name with a plugin prefix', () => {
    const message = fixture('command.session.start.claude-runtime');
    message.payload.claudeRuntime.manualOnlySkills = [];
    expect(runtimeOf(message)).toMatchObject({ manualOnlySkills: [] });
    message.payload.claudeRuntime.manualOnlySkills = ['plugin-dev:skill_1.2', 'A', 'x'.repeat(128)];
    expect(runtimeOf(message)).toMatchObject({ manualOnlySkills: ['plugin-dev:skill_1.2', 'A', 'x'.repeat(128)] });
  });

  it.each([
    '',
    ' code-review',
    'code review',
    '-loop',
    '__proto__',
    'a:b:c',
    'plugin:',
    ':skill',
    '../skill',
    'x'.repeat(129),
  ])('rejects the skill name %j: the driver writes names as settings keys', (name) => {
    const message = fixture('command.session.start.claude-runtime');
    message.payload.claudeRuntime.manualOnlySkills = ['init', name];
    expect(issuePaths(message)).toContainEqual(['payload', 'claudeRuntime', 'manualOnlySkills', 1]);
  });

  it('takes at most 100 skill names', () => {
    const message = fixture('command.session.start.claude-runtime');
    message.payload.claudeRuntime.manualOnlySkills = Array.from({ length: 100 }, (_, index) => `skill-${index}`);
    expect(localCommandSchema.safeParse(message).success).toBe(true);
    message.payload.claudeRuntime.manualOnlySkills.push('skill-100');
    expect(issuePaths(message)).toContainEqual(['payload', 'claudeRuntime', 'manualOnlySkills']);
  });
});

describe('session.start options', () => {
  function payloadOf(message: unknown) {
    const parsed = localCommandSchema.parse(message);
    if (parsed.name !== 'session.start') throw new Error('not session.start');
    return parsed.payload;
  }

  const OPTIONS = {
    claudeTools: { search: true, without: ['Workflow'] },
    mcpServers: [{ name: 'coordinator', url: 'http://127.0.0.1:4620/mcp/x' }],
    mcpStrict: true,
    builtinTools: 'none',
    loadSettings: false,
    interactive: false,
    systemPrompt: 'You are a router.',
    ensureCwd: true,
  } as const;

  it('carries every option of an isolated Router: MCP only, no built-in tools, no settings, its own system prompt', () => {
    expect(payloadOf(fixture('command.session.start.isolated'))).toMatchObject({
      mcpServers: [
        {
          name: 'coordinator',
          required: true,
          url: 'http://127.0.0.1:4620/mcp/crd_01K9C0K8M9N0P1Q2R3S4T5V6W7/router',
          bearerTokenEnv: 'VIBENCH_MCP_TOKEN',
        },
      ],
      mcpStrict: true,
      builtinTools: 'none',
      loadSettings: false,
      interactive: false,
      systemPrompt: expect.stringContaining('Router'),
      ensureCwd: true,
    });
  });

  it.each(['codex', 'agy', 'pi'])('rejects Claude tool selection on %s', (agent) => {
    const message = fixture('command.session.start');
    Object.assign(message.payload, { agent, claudeTools: OPTIONS.claudeTools });
    expect(issuePaths(message)).toContainEqual(['payload', 'claudeTools']);
  });

  it('names the credential by its variable in env; the value is only there', () => {
    const payload = payloadOf(fixture('command.session.start.mcp'));
    expect(payload.mcpServers).toEqual([
      expect.objectContaining({ bearerTokenEnv: 'VIBENCH_MCP_TOKEN', url: expect.not.stringContaining('test-session-auth') }),
    ]);
    expect(payload.env?.VIBENCH_MCP_TOKEN).toMatch(/^as_.+\..+$/);
  });

  it('leaves every option out of a session started as before', () => {
    const payload = payloadOf(fixture('command.session.start'));
    for (const name of Object.keys(OPTIONS)) expect(payload).not.toHaveProperty(name);
  });

  it.each(Object.entries(OPTIONS))('takes %s for a session with full permissions', (name, value) => {
    const message = fixture('command.session.start');
    message.payload[name] = value;
    expect(payloadOf(message)).toMatchObject({ [name]: value });
  });

  it.each(
    Object.entries(OPTIONS).flatMap(([name, value]) =>
      ['read', 'read_with_cli'].map((permissions) => [name, value, permissions]),
    ),
  )(
    'refuses %s for a session with permissions %s: the options say what the permissions say already',
    (name, value, permissions) => {
      const message = fixture('command.session.start.reporter');
      message.payload.permissions = permissions;
      if (permissions === 'read') delete message.payload.cli;
      message.payload[name as string] = value;
      expect(localCommandSchema.safeParse(message).success).toBe(false);
    },
  );

  it.each(Object.entries(OPTIONS))('refuses %s with planMode or cli', (name, value) => {
    const planned = fixture('command.session.start.plan');
    planned.payload[name] = value;
    expect(localCommandSchema.safeParse(planned).success).toBe(false);
    const withCli = fixture('command.session.start');
    withCli.payload.cli = '/Users/me/.vibench/bin/vibench';
    withCli.payload[name] = value;
    expect(localCommandSchema.safeParse(withCli).success).toBe(false);
  });

  it('refuses a system prompt together with systemAppend', () => {
    expect(issuePaths(fixture('command.session.start.system-prompt-and-append', 'invalid'))).toContainEqual([
      'payload',
      'systemPrompt',
    ]);
  });

  it('refuses a credential variable that env does not have', () => {
    expect(issuePaths(fixture('command.session.start.mcp-token-env-missing', 'invalid'))).toContainEqual([
      'payload',
      'mcpServers',
      0,
      'bearerTokenEnv',
    ]);
  });

  it('refuses a credential variable that env could not carry', () => {
    const message = fixture('command.session.start.mcp');
    message.payload.mcpServers[0].bearerTokenEnv = 'MCP_TOKEN';
    expect(localCommandSchema.safeParse(message).success).toBe(false);
  });

  it('refuses two servers of the same name', () => {
    expect(issuePaths(fixture('command.session.start.mcp-duplicate-name', 'invalid'))).toContainEqual([
      'payload',
      'mcpServers',
      1,
      'name',
    ]);
  });

  it.each(['Coordinator', 'my-server', 'a.b', '', 'a b', 'coordinator\n'])(
    'refuses the server name %j: it becomes a key of the Agent config',
    (name) => {
      const message = fixture('command.session.start.mcp');
      message.payload.mcpServers[0].name = name;
      expect(issuePaths(message)).toContainEqual(['payload', 'mcpServers', 0, 'name']);
    },
  );

  it.each(['ws://127.0.0.1:4620/mcp', 'file:///tmp/mcp', 'ftp://127.0.0.1/mcp', '127.0.0.1:4620/mcp', '/mcp'])(
    'refuses the address %s: only http and https',
    (url) => {
      const message = fixture('command.session.start.mcp');
      message.payload.mcpServers[0].url = url;
      expect(issuePaths(message)).toContainEqual(['payload', 'mcpServers', 0, 'url']);
    },
  );

  it('takes an https address and any host: which hosts are allowed is the driver’s check', () => {
    const message = fixture('command.session.start.mcp');
    message.payload.mcpServers[0].url = 'https://mini.tailnet.ts.net:4620/mcp/crd_x/worker?name=w-1';
    expect(localCommandSchema.safeParse(message).success).toBe(true);
  });

  it('knows four levels of built-in tools', () => {
    for (const builtinTools of ['all', 'read_bash', 'read_bash_write', 'none']) {
      const message = fixture('command.session.start.read-bash');
      message.payload.builtinTools = builtinTools;
      expect(payloadOf(message)).toMatchObject({ builtinTools });
    }
    const message = fixture('command.session.start.read-bash');
    message.payload.builtinTools = 'read_only';
    expect(issuePaths(message)).toContainEqual(['payload', 'builtinTools']);
  });

  it('carries the same options when a session is resumed', () => {
    const message = fixture('command.session.start.resume');
    const isolated = fixture('command.session.start.isolated').payload;
    isolated.claudeTools = { search: true };
    for (const name of [...Object.keys(OPTIONS), 'env']) message.payload[name] = isolated[name];
    const payload = payloadOf(message);
    expect(payload.resume).toBeDefined();
    for (const name of Object.keys(OPTIONS)) expect(payload).toHaveProperty(name, isolated[name]);
  });

  it('refuses an empty system prompt', () => {
    const message = fixture('command.session.start.isolated');
    message.payload.systemPrompt = '';
    expect(issuePaths(message)).toContainEqual(['payload', 'systemPrompt']);
  });
});

describe('session.start claudeAuth', () => {
  it.each(['claude', 'codex'])('keeps the field absent for %s when omitted', (agent) => {
    const message = fixture('command.session.start');
    message.payload.agent = agent;
    expect(localCommandSchema.parse(message)).toEqual(message);
  });

  it.each(['subscription', 'api-key'])('rejects the %s form on Codex at claudeAuth', (mode) => {
    const message = fixture(`command.session.start.${mode}`);
    message.payload.agent = 'codex';
    expect(issuePaths(message)).toContainEqual(['payload', 'claudeAuth']);
  });

  it.each(['', 123])('requires a nonempty string for apiKey, rejecting %j', (apiKey) => {
    const message = fixture('command.session.start.api-key');
    message.payload.claudeAuth.apiKey = apiKey;
    expect(issuePaths(message)).toContainEqual(['payload', 'claudeAuth', 'apiKey']);
  });

  it('preserves opaque API keys through JSON frames', () => {
    const message = fixture('command.session.start.api-key');
    for (let length = 0; length <= 32; length++) {
      const bytes = createHash('sha256').update(`claude-auth-fixture-seed:${length}`).digest();
      message.payload.claudeAuth.apiKey = `fake-key ${bytes.subarray(0, length).toString('latin1')} `;
      expect(localCommandSchema.parse(JSON.parse(JSON.stringify(message)))).toEqual(message);
    }
  });
});

describe('session.start images', () => {
  it('carries the images of the first message: absolute paths of the delivered copies, in order', () => {
    const message = fixture('command.session.start.images');
    expect(localCommandSchema.parse(message)).toEqual(message);
  });

  it('takes at most 20 images', () => {
    const message = fixture('command.session.start.images');
    const image = message.payload.images[0];
    message.payload.images = Array.from({ length: 20 }, () => image);
    expect(localCommandSchema.safeParse(message).success).toBe(true);
    message.payload.images.push(image);
    expect(localCommandSchema.safeParse(message).success).toBe(false);
  });

  it('rejects images with a relative path', () => {
    const message = fixture('command.session.start.images');
    message.payload.images[0].path = 'design-login.png';
    expect(localCommandSchema.safeParse(message).success).toBe(false);
  });

  it('needs no images: a session started without attachments has none', () => {
    expect(fixture('command.session.start').payload.images).toBeUndefined();
  });
});

describe('session.send', () => {
  function sendOf(message: unknown) {
    const parsed = localCommandSchema.parse(message);
    if (parsed.name !== 'session.send') throw new Error('not session.send');
    return parsed.payload;
  }

  it('carries the id the package gave this input', () => {
    expect(sendOf(fixture('command.session.send.input-id'))).toEqual({
      sessionId: 'ses_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A',
      text: 'batch 3：两条新消息',
      inputId: '3f2c8a1e-6b7d-4c9a-8e21-5d4f0b9a7c63',
    });
  });

  it('needs no inputId: an input without one is as before', () => {
    expect('inputId' in sendOf(fixture('command.session.send'))).toBe(false);
  });

  it.each(['batch-3', '', '3f2c8a1e6b7d4c9a8e215d4f0b9a7c63', '3F2C8A1E-6B7D-4C9A-8E21-5D4F0B9A7C63 '])(
    'rejects %j: the id is a uuid, the harness takes it as the input’s own',
    (inputId) => {
      const message = fixture('command.session.send.input-id');
      message.payload.inputId = inputId;
      expect(issuePaths(message)).toContainEqual(['payload', 'inputId']);
    },
  );

  it('carries the images of the first message, as the start does, and no more than 20', () => {
    const message = fixture('command.session.send.images');
    expect(sendOf(message).images).toEqual(message.payload.images);
    message.payload.images = Array.from({ length: 21 }, () => message.payload.images[0]);
    expect(localCommandSchema.safeParse(message).success).toBe(false);
  });
});

describe('session.stop_task', () => {
  it('stops one background task of a session by the task id claude reported', () => {
    const parsed = localCommandSchema.parse(fixture('command.session.stop_task'));
    expect(parsed.name === 'session.stop_task' && parsed.payload).toEqual({
      sessionId: 'ses_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A',
      taskId: 'bdemo0001',
    });
  });

  it('needs a task id that is not empty', () => {
    const message = fixture('command.session.stop_task');
    message.payload.taskId = '';
    expect(localCommandSchema.safeParse(message).success).toBe(false);
    expect(localCommandSchema.safeParse(fixture('command.session.stop_task.missing-task', 'invalid')).success).toBe(
      false,
    );
  });
});

describe('permissions read_with_cli', () => {
  it('requires the command line only there', () => {
    const message = fixture('command.session.start.reporter');
    expect(localCommandSchema.parse(message)).toEqual(message);
    delete message.payload.cli;
    expect(issuePaths(message)).toContainEqual(['payload', 'cli']);
    for (const permissions of ['full', 'read']) {
      message.payload.permissions = permissions;
      expect(localCommandSchema.safeParse(message).success).toBe(true);
    }
  });

  it('takes an absolute path to the command line', () => {
    expect(issuePaths(fixture('command.session.start.reporter-relative-cli', 'invalid'))).toContainEqual([
      'payload',
      'cli',
    ]);
  });
});

describe('the calls of the local runner', () => {
  it('are the seven that the runner makes', () => {
    expect([...LOCAL_COMMAND_NAMES]).toEqual([
      'session.start',
      'session.send',
      'session.compact',
      'session.interrupt',
      'session.stop',
      'session.stop_task',
      'session.answer',
    ]);
  });

  it('refuse a name of the protocol: sessions.open and the like are not the runner’s', () => {
    const message = fixture('command.session.stop');
    message.name = 'sessions.stop';
    expect(localCommandSchema.safeParse(message).success).toBe(false);
  });
});

describe('session events', () => {
  it('lists the known reasons for a cancelled request', () => {
    expect(REQUEST_CANCEL_REASONS).toEqual([
      'halted',
      'interrupted',
      'stopped',
      'session_ended',
      'withdrawn',
      'shutdown',
    ]);
  });

  it('tells a session the dispatcher ended because it shuts down from one that was stopped', () => {
    expect(sessionEndReasonSchema.options).toEqual(['halted', 'exited', 'stopped', 'failed', 'shutdown', 'lost']);
    const shutdown = eventSchema.parse(fixture('event.session.ended.shutdown'));
    expect(shutdown.name === 'session.ended' && shutdown.payload.reason).toBe('shutdown');
    const cancelled = eventSchema.parse(fixture('event.session.request_cancelled.shutdown'));
    expect(cancelled.name === 'session.request_cancelled' && cancelled.payload.reason).toBe('shutdown');
  });

  it('tells a session whose process vanished with the dispatcher, without an exit code', () => {
    const lost = eventSchema.parse(fixture('event.session.ended.lost'));
    expect(lost.name === 'session.ended' && lost.payload).toEqual({ reason: 'lost' });
    expect(sessionEndedPayload.parse({ reason: 'halted' })).toEqual({ reason: 'halted' });
  });

  it('rejects an end reason it does not know', () => {
    const message = fixture('event.session.ended.shutdown');
    message.payload.reason = 'reason_from_a_later_version';
    expect(eventSchema.safeParse(message).success).toBe(false);
  });

  it('accepts a cancel reason it does not know', () => {
    const message = fixture('event.session.request_cancelled');
    message.payload.reason = 'reason_from_a_later_version';
    expect(eventSchema.parse(message)).toEqual(message);
  });

  it('carries the background tasks of claude in a list named tasks', () => {
    const { message } = fixture('event.session.message.background-tasks').payload;
    expect(message).toMatchObject({ type: 'system', subtype: 'background_tasks_changed' });
    expect(message.tasks).toHaveLength(1);
  });

  it('passes on a turn that ended in an error with the error text in result', () => {
    const { message } = fixture('event.session.message.result-error').payload;
    expect(message).toMatchObject({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'Not logged in · Please run /login',
    });
  });

  it('can do without model and permissionMode when a session is resumed without a prompt', () => {
    const message = fixture('event.session.started');
    delete message.payload.model;
    delete message.payload.permissionMode;
    expect(eventSchema.safeParse(message).success).toBe(true);
  });

  it('tells where claude keeps its own record of the session, as an absolute path', () => {
    const message = fixture('event.session.started');
    expect(eventSchema.parse(message)).toMatchObject({
      payload: {
        transcriptPath: '/Users/me/.claude/projects/-Users-me-Code-demo/2017d63b-280b-49a1-85d9-1d572a218838.jsonl',
      },
    });
  });

  it('can do without the path of the record', () => {
    const message = fixture('event.session.started');
    delete message.payload.transcriptPath;
    expect(eventSchema.safeParse(message).success).toBe(true);
  });

  it('carries each MCP server’s name and the status the agent gave it', () => {
    const started = eventSchema.parse(fixture('event.session.started.mcp'));
    expect(started.name === 'session.started' && started.payload.mcpServers).toEqual([
      { name: 'coordinator', status: 'connected' },
      { name: 'linear', status: 'failed' },
    ]);
  });

  it('passes on a status it does not know: the driver only relays it', () => {
    const message = fixture('event.session.started.mcp');
    message.payload.mcpServers = [
      { name: 'coordinator', status: 'needs-auth' },
      { name: 'later', status: 'something-new' },
    ];
    const started = eventSchema.parse(message);
    expect(started.name === 'session.started' && started.payload.mcpServers?.map((server) => server.status)).toEqual([
      'needs-auth',
      'something-new',
    ]);
  });

  it('needs no mcpServers: a session started without MCP servers is as before', () => {
    const started = eventSchema.parse(fixture('event.session.started'));
    expect(started.name === 'session.started' && 'mcpServers' in started.payload).toBe(false);
  });

  it.each([
    ['no name', [{ status: 'connected' }]],
    ['an empty name', [{ name: '', status: 'connected' }]],
    ['no status', [{ name: 'coordinator' }]],
    ['an empty status', [{ name: 'coordinator', status: '' }]],
    ['not a list', { coordinator: 'connected' }],
  ])('rejects an MCP server entry with %s', (_, mcpServers) => {
    const message = fixture('event.session.started.mcp');
    message.payload.mcpServers = mcpServers;
    expect(eventSchema.safeParse(message).success).toBe(false);
  });

  it('can do without the path of the record when the session id changes, and needs a new id that is not empty', () => {
    const message = fixture('event.session.agent_session_changed');
    delete message.payload.transcriptPath;
    expect(eventSchema.safeParse(message).success).toBe(true);
    message.payload.agentSessionId = '';
    expect(eventSchema.safeParse(message).success).toBe(false);
  });
});

describe('an event that breaks its schema', () => {
  function brokenEvent() {
    const message = fixture('event.session.message.assistant');
    message.payload.message = [];
    return message;
  }

  it('is not a valid event', () => {
    expect(eventSchema.safeParse(brokenEvent()).success).toBe(false);
  });

  it('can still be told by its sessionId and seq', () => {
    expect(eventEnvelopeSchema.parse(brokenEvent())).toEqual({
      kind: 'event',
      sessionId: 'ses_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A',
      seq: 2,
    });
  });

  it.each([
    ['sessionId is missing', (message: any) => delete message.sessionId],
    ['seq is not a positive integer', (message: any) => (message.seq = 0)],
    ['it is not an event', (message: any) => (message.kind = 'result')],
  ])('cannot be told when %s', (_label, breakMore) => {
    const message = brokenEvent();
    breakMore(message);
    expect(eventEnvelopeSchema.safeParse(message).success).toBe(false);
  });
});
