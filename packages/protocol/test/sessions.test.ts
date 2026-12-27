import { describe, expect, it } from '@vibench/test-kit';
import {
  COMMAND_NAMES,
  ERROR_CODES,
  commandSchema,
  dispatcherMessageSchema,
  serverMessageSchema,
} from '../src/index.ts';
import { loadFixtures } from './fixtures.ts';

// The sessions that run on the device (v26): kb/plans/2026-12-07-runtime-layering/sessions-on-device.md
// 「接口变动」. Their example messages are checked with all the others in protocol.test.ts; here are the
// rules the examples alone do not show.

function fixture(name: string): any {
  const found = loadFixtures('valid').find((item) => item.name === `${name}.json`);
  if (!found) throw new Error(`no such fixture: ${name}`);
  return structuredClone(found.message);
}

describe('sessions.* commands', () => {
  it('keeps the eleven stateful commands and two reads with no replay key', () => {
    expect(COMMAND_NAMES.filter((name) => name.startsWith('sessions.'))).toEqual([
      'sessions.open',
      'sessions.send',
      'sessions.interrupt',
      'sessions.stop',
      'sessions.answer',
      'sessions.cancel_request',
      'sessions.compact',
      'sessions.release',
      'sessions.configure',
      'sessions.add_request',
      'sessions.forget',
      'sessions.inspect',
      'sessions.context',
    ]);
    expect(fixture('command.sessions.inspect').payload).not.toHaveProperty('commandId');
    expect(fixture('command.sessions.open').payload.sessionId).toEqual(expect.any(String));
    expect(fixture('command.sessions.send').payload.inputId).toEqual(expect.any(String));
    expect(fixture('command.sessions.interrupt').payload.commandId).toEqual(expect.any(String));
    expect(fixture('command.sessions.stop').payload.commandId).toEqual(expect.any(String));
  });

  it('reads only one session, without options or a replay key, and limits the previews', () => {
    const read = fixture('command.sessions.context');
    expect(commandSchema.parse(read).payload).toEqual({ sessionId: 'ses_test' });
    read.payload.commandId = 'extra';
    expect(commandSchema.safeParse(read).success).toBe(false);
    const answer = fixture('result.sessions.context');
    expect(dispatcherMessageSchema.parse(answer)).toEqual(answer);
    answer.payload.tools[0].largest[0].text = 'x'.repeat(201);
    expect(dispatcherMessageSchema.safeParse(answer).success).toBe(false);
  });

  it('preserves Claude tool selection only on full, non-plan Claude starts', () => {
    const message = fixture('command.sessions.open.router');
    const options = message.payload.options;
    const tools = { search: true, without: Array(20).fill('Workflow') };
    options.launch = { claudeTools: tools };
    expect(commandSchema.parse(message)).toEqual(message);
    for (const agent of ['codex', 'agy', 'pi']) {
      options.agent = agent;
      expect(commandSchema.safeParse(message).success).toBe(false);
    }
    options.agent = 'claude';
    for (const extra of [{ planMode: true }, { permissions: 'read' }]) {
      options.launch = { claudeTools: tools, ...extra };
      expect(commandSchema.safeParse(message).success).toBe(false);
    }
  });

  it('accepts only a bounded list of built-in tool names, never permission rules or MCP tools', () => {
    const message = fixture('command.sessions.open.router');
    for (const without of [['Bash(git *)'], ['mcp__x__Y'], [''], Array(21).fill('Read')]) {
      message.payload.options.launch.claudeTools = { without };
      expect(commandSchema.safeParse(message).success).toBe(false);
    }
  });

  it('requires a native object or explicit null for cancellation', () => {
    const c = fixture('command.sessions.cancel_request');
    c.payload.native = { behavior: 'deny', message: 'cancelled' };
    expect(commandSchema.safeParse(c).success).toBe(true);
    delete c.payload.native;
    expect(commandSchema.safeParse(c).success).toBe(false);
  });

  it.each([
    ['sessions.send', 'inputId'],
    ['sessions.interrupt', 'commandId'],
    ['sessions.stop', 'commandId'],
  ])('%s takes only a uuid as its %s', (name, field) => {
    const message = fixture(`command.${name}`);
    message.payload[field] = 'not-a-uuid';
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('names an MCP server of sessions.open by its path on the server, not by an address', () => {
    const message = fixture('command.sessions.open.router');
    message.payload.options.launch.mcpServers[0].path = 'http://127.0.0.1:4620/mcp';
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it.each([0, 1])('hands over only a wait of the server, numbered below zero: not %i', (waitSeq) => {
    const message = fixture('command.sessions.send.wait');
    message.payload.wait.waitSeq = waitSeq;
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('takes an empty input no more than the device’s own session.send does', () => {
    const message = fixture('command.sessions.send');
    message.payload.text = '';
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('has an error code for each way the package refuses', () => {
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining(['session_dead', 'session_ended', 'stop_requested', 'store_unavailable', 'not_allowed']),
    );
  });
});

describe('sessions.replica (v26)', () => {
  it('keeps every column of a row, whatever its name: the columns are not the protocol’s', () => {
    const message = fixture('sessions.replica');
    message.items[0].aColumnFromLater = { nested: [1] };
    message.session.aColumnFromLater = null;
    expect(dispatcherMessageSchema.parse(message)).toEqual(message);
  });

  it('needs the session and the reports only on the last frame of a batch', () => {
    const partial = fixture('sessions.replica.partial');
    expect(partial.session).toBeUndefined();
    expect(dispatcherMessageSchema.safeParse(partial).success).toBe(true);
    for (const field of ['session', 'reports']) {
      const last = fixture('sessions.replica');
      delete last[field];
      expect(dispatcherMessageSchema.safeParse(last).success).toBe(false);
    }
  });

  it('needs after on every frame of a full push, eventId only on its last', () => {
    const middle = { ...fixture('sessions.replica.partial'), full: true };
    expect(dispatcherMessageSchema.safeParse(middle).success).toBe(false);
    expect(dispatcherMessageSchema.safeParse({ ...middle, after: 0 }).success).toBe(true);
  });

  it('takes an empty full push: a session with no items', () => {
    const message = { ...fixture('sessions.replica.full'), items: [] };
    expect(dispatcherMessageSchema.safeParse(message).success).toBe(true);
  });
});

describe('sessions.claude_api (v26)', () => {
  it('carries either a key and its version, or why there is none', () => {
    expect(serverMessageSchema.parse(fixture('sessions.claude_api'))).toEqual(fixture('sessions.claude_api'));
    const refused = serverMessageSchema.parse(fixture('sessions.claude_api.refused'));
    expect(refused).toEqual(fixture('sessions.claude_api.refused'));
  });

  it('does not take a subscription in place of a key', () => {
    const message = fixture('sessions.claude_api');
    message.claudeAuth = { mode: 'subscription' };
    expect(serverMessageSchema.safeParse(message).success).toBe(false);
  });

  it('does not quote the key when it refuses a frame that carries one', () => {
    const message = fixture('sessions.claude_api');
    delete message.version;
    const problem = serverMessageSchema.safeParse(message).error;
    expect(String(problem)).not.toContain(message.claudeAuth.apiKey);
  });
});

describe('the directions of the new messages (v26)', () => {
  it.each(['sessions.replica', 'sessions.event', 'sessions.synced', 'sessions.claude_api.request'])(
    '%s is only the dispatcher’s',
    (name) => {
      expect(dispatcherMessageSchema.safeParse(fixture(name)).success).toBe(true);
      expect(serverMessageSchema.safeParse(fixture(name)).success).toBe(false);
    },
  );

  it.each(['sessions.replica.ack', 'sessions.event.ack', 'sessions.claude_api'])('%s is only the server’s', (name) => {
    expect(serverMessageSchema.safeParse(fixture(name)).success).toBe(true);
    expect(dispatcherMessageSchema.safeParse(fixture(name)).success).toBe(false);
  });
});

// Protocol 29 (kb/plans/2026-12-07-runtime-layering/issue-on-sessions.md 「接口变动」): what an Issue's session
// needs on the device. The examples show the shapes; here are the rules they do not.

describe('the new sessions.* commands (v29)', () => {
  it.each([
    ['sessions.answer', 'inputId'],
    ['sessions.cancel_request', 'inputId'],
    ['sessions.compact', 'commandId'],
    ['sessions.release', 'commandId'],
    ['sessions.configure', 'commandId'],
    ['sessions.forget', 'commandId'],
  ])('%s takes only a uuid as its %s', (name, field) => {
    const message = fixture(`command.${name}`);
    expect(commandSchema.safeParse(message).success).toBe(true);
    message.payload[field] = 'not-a-uuid';
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('is keyed, for sessions.add_request, by the request alone: it has no commandId', () => {
    const message = fixture('command.sessions.add_request');
    expect(message.payload.commandId).toBeUndefined();
    expect(commandSchema.safeParse(message).success).toBe(true);
    delete message.payload.requestId;
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('takes a native answer or none: null is for a request that has no native form', () => {
    const message = fixture('command.sessions.answer.wait');
    expect(message.payload.native).toBeNull();
    expect(commandSchema.safeParse(message).success).toBe(true);
  });

  it('answers with the same empty payload sessions.send does', () => {
    for (const name of ['answer', 'compact', 'release', 'configure', 'add_request', 'forget']) {
      const result = fixture(`result.sessions.${name}`);
      expect(dispatcherMessageSchema.safeParse(result).success).toBe(true);
      result.payload = { anything: 1 };
      expect(dispatcherMessageSchema.parse(result)).toEqual({ ...result, payload: {} });
    }
  });

  it.each([0, 1])('hands over only a wait of the server for an answer too: not waitSeq %i', (waitSeq) => {
    const message = fixture('command.sessions.answer.wait');
    message.payload.wait.waitSeq = waitSeq;
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('configures with each of the policy, the quota or both, and each item of the policy alone', () => {
    const policyOnly = fixture('command.sessions.configure');
    delete policyOnly.payload.quota;
    expect(commandSchema.safeParse(policyOnly).success).toBe(true);
    for (const item of ['autoInput', 'afterHalt', 'tasks']) {
      const alone = fixture('command.sessions.configure');
      for (const other of ['autoInput', 'afterHalt', 'tasks']) if (other !== item) delete alone.payload.policy[other];
      expect(commandSchema.safeParse(alone).success).toBe(true);
    }
    expect(commandSchema.safeParse(fixture('command.sessions.configure.quota')).success).toBe(true);
  });

  it('ends the usage wait and withdraws the requests still waiting, each alone or together (B8b 决定 26)', () => {
    const both = fixture('command.sessions.configure.end-waits');
    expect(commandSchema.parse(both)).toEqual(both);
    for (const item of ['quota', 'requests']) {
      const alone = fixture('command.sessions.configure.end-waits');
      delete alone.payload[item];
      expect(commandSchema.safeParse(alone).success).toBe(true);
    }
  });

  it('does not take an empty message of a reply: it is the line sent when the process lost the request', () => {
    const message = fixture('command.sessions.answer');
    message.payload.message.text = '';
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('takes no message for a request that has none, a permission: only its process decides it', () => {
    const message = fixture('command.sessions.answer.permission');
    expect(commandSchema.parse(message)).toEqual(message);
    expect((commandSchema.parse(message).payload as { message: unknown }).message).toBeNull();
  });
});

describe('what sessions.open and sessions.send take beyond v26 (v29)', () => {
  it('keeps the new launch options, the policy and the Agent command line’s credential', () => {
    const message = fixture('command.sessions.open.issue');
    const parsed = commandSchema.parse(message);
    expect(parsed).toEqual(message);
    expect((parsed.payload as any).options.launch).toMatchObject({ requests: 'ask', cliEnv: true, retryStart: true });
    expect((parsed.payload as any).cliCredential).toEqual(expect.any(String));
  });

  it('puts planMode and the permissions in the launch options, whose defaults are the present behaviour', () => {
    const message = fixture('command.sessions.open');
    expect(message.payload.options.launch).toBeUndefined();
    expect(commandSchema.safeParse(message).success).toBe(true);
  });

  it.each(['mcpStrict', 'builtinTools', 'loadSettings', 'interactive', 'ensureCwd', 'systemPrompt', 'mcpServers'])(
    'does not take the v23 option %s from a session that is read only or in plan mode',
    (option) => {
      const value =
        ({ mcpStrict: true, builtinTools: 'none', loadSettings: false, interactive: false, ensureCwd: true } as any)[
          option
        ] ?? (option === 'systemPrompt' ? 'You are a Router.' : [{ name: 'router', path: '/mcp/x' }]);
      for (const name of ['command.sessions.open.reporter', 'command.sessions.open.plan-mode']) {
        const message = fixture(name);
        expect(commandSchema.safeParse(message).success).toBe(true);
        message.payload.options.launch[option] = value;
        expect(commandSchema.safeParse(message).success).toBe(false);
      }
      const full = fixture('command.sessions.open.issue');
      full.payload.options.launch[option] = value;
      expect(commandSchema.safeParse(full).success).toBe(option !== 'interactive');
    },
  );

  it('needs the command line that read_with_cli may run', () => {
    const message = fixture('command.sessions.open.reporter');
    delete message.payload.options.launch.cli;
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('asks for requests only where the harness can ask: interactive false takes them away', () => {
    const message = fixture('command.sessions.open.issue');
    message.payload.options.launch.interactive = false;
    expect(commandSchema.safeParse(message).success).toBe(false);
    message.payload.options.launch.requests = 'decline';
    expect(commandSchema.safeParse(message).success).toBe(true);
  });

  it('has the policy of the open options without autoInput: that stays in options.autoInput', () => {
    const message = fixture('command.sessions.open.issue');
    expect(Object.keys(message.payload.options.policy).sort()).toEqual(['afterHalt', 'statusItems', 'tasks']);
    message.payload.options.policy.autoInput = null;
    expect((commandSchema.parse(message).payload as any).options.policy).not.toHaveProperty('autoInput');
  });

  it('takes the images of the first message on sessions.send, with fresh', () => {
    const sessions = fixture('command.sessions.send.images');
    expect(commandSchema.parse(sessions).payload).toMatchObject({ images: sessions.payload.images, fresh: true });
  });

  it('says on sessions.send that the user changed the text the server wrote (edited)', () => {
    const message = fixture('command.sessions.send.edited');
    expect(commandSchema.parse(message).payload).toMatchObject({ origin: 'merge', edited: true });
  });

  it('takes at most 20 images, as the start of a session does', () => {
    const message = fixture('command.sessions.send.images');
    message.payload.images = Array.from({ length: 20 }, () => message.payload.images[0]);
    expect(commandSchema.safeParse(message).success).toBe(true);
    message.payload.images.push(message.payload.images[0]);
    expect(commandSchema.safeParse(message).success).toBe(false);
  });

  it('still takes a sessions.send without images', () => {
    expect(commandSchema.safeParse(fixture('command.sessions.send')).success).toBe(true);
  });
});

describe('the events of the sessions an Issue has (v29)', () => {
  // The protocol carries an event's kind and body as they are (packages/sessions types them); what it
  // owes the three new kinds and `compact` is that they get through the frame untouched.
  it.each([
    'sessions.event.request',
    'sessions.event.request_closed',
    'sessions.event.input_delivered',
    'sessions.event.turn_ended.compact',
    'sessions.event.started.compact',
    'sessions.event.recovered.compact',
  ])('lets %s through with its body as it is', (name) => {
    const message = fixture(name);
    expect(dispatcherMessageSchema.parse(message)).toEqual(message);
    expect(serverMessageSchema.safeParse(message).success).toBe(false);
  });

  it('carries compact as a boolean of the turn, and on the start that brought the session back to compact', () => {
    expect(fixture('sessions.event.turn_ended.compact').payload.compact).toBe(true);
    expect(fixture('sessions.event.started.compact').payload.compact).toBe(true);
    expect(fixture('sessions.event.recovered.compact').payload.compact).toBe(true);
    expect(fixture('sessions.event').payload.compact).toBeUndefined();
  });
});
