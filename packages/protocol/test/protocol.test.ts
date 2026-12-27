import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@vibench/test-kit';
import {
  CLOSE_CODES,
  COMMAND_NAMES,
  commandSchema,
  ERROR_CODES,
  HELLO_TIMEOUT_MS,
  PROTOCOL_VERSION,
  buildJsonSchema,
  dispatcherMessageSchema,
  parseDispatcherMessage,
  parseServerMessage,
  serverMessageSchema,
} from '../src/index.ts';
import { loadFixtures } from './fixtures.ts';

const schemaFor = { dispatcher: dispatcherMessageSchema, server: serverMessageSchema };

function fixture(name: string, group: 'valid' | 'invalid' = 'valid'): any {
  const found = loadFixtures(group).find((item) => item.name === `${name}.json`);
  if (!found) throw new Error(`no such fixture: ${name}`);
  return structuredClone(found.message);
}

describe('golden fixtures', () => {
  it.each(loadFixtures('valid'))('accepts $name and keeps every field', ({ direction, message }) => {
    expect(schemaFor[direction].parse(message)).toEqual(message);
  });

  it.each(loadFixtures('invalid'))('rejects $name', ({ direction, message }) => {
    expect(schemaFor[direction].safeParse(message).success).toBe(false);
  });

  it('does not accept a message sent in the wrong direction', () => {
    expect(serverMessageSchema.safeParse(fixture('hello')).success).toBe(false);
    expect(dispatcherMessageSchema.safeParse(fixture('command.fs.stat')).success).toBe(false);
  });
});

describe('forward compatibility', () => {
  it('ignores fields it does not know', () => {
    const message = fixture('command.fs.stat');
    message.payload.priority = 'high';
    message.traceId = 'abc';
    expect(serverMessageSchema.parse(message)).toEqual(fixture('command.fs.stat'));
  });
});

describe('what B10 took out of v29', () => {
  const events = [
    {
      kind: 'event',
      name: 'session.ended',
      sessionId: 'ses_1',
      seq: 1,
      ts: '2026-12-10T10:00:00.000Z',
      payload: { reason: 'stopped' },
    },
    { kind: 'event', sessionId: 'ses_1', seq: 1 },
  ];

  it.each(events)('is no message of the dispatcher: the raw event %#', (message) => {
    expect(dispatcherMessageSchema.safeParse(message).success).toBe(false);
  });

  it('is no message of the server: the ack of an event', () => {
    expect(serverMessageSchema.safeParse({ kind: 'ack', sessionId: 'ses_1', seq: 1 }).success).toBe(false);
  });

  it.each(['start', 'send', 'compact', 'interrupt', 'stop', 'stop_task', 'answer'])(
    'is no command: session.%s',
    (name) => {
      expect(COMMAND_NAMES).not.toContain(`session.${name}`);
      const message = fixture('command.sessions.stop');
      message.name = `session.${name}`;
      expect(serverMessageSchema.safeParse(message).success).toBe(false);
    },
  );

  it('has no sessions in hello and welcome: they are told by sync', () => {
    for (const [message, schema] of [
      [fixture('hello'), dispatcherMessageSchema],
      [fixture('welcome'), serverMessageSchema],
    ] as const) {
      expect(message).not.toHaveProperty('sessions');
      expect(schema.parse({ ...message, sessions: [{ sessionId: 'ses_1', lastSeq: 1 }] })).not.toHaveProperty(
        'sessions',
      );
    }
  });

  it('names the repository commands repo.*, with the payloads of project.* before them', () => {
    expect(COMMAND_NAMES.filter((name) => name.startsWith('repo.'))).toEqual([
      'repo.changes',
      'repo.commits',
      'repo.status',
      'repo.validate',
    ]);
    expect(COMMAND_NAMES.some((name) => name.startsWith('project.'))).toBe(false);
  });
});

describe('worktree (v8)', () => {
  function parsedPayload(name: string) {
    const parsed = (name.startsWith('command.') ? serverMessageSchema : dispatcherMessageSchema).parse(fixture(name));
    return (parsed as { payload: Record<string, unknown> }).payload;
  }

  it('creates the worktree of a new issue from the repository and the branch alone: the dispatcher picks target and path', () => {
    const payload = parsedPayload('command.worktree.create');
    expect(payload).toEqual({
      repoPath: '/Users/me/Code/demo',
      branch: 'vibench/iss_01K8A1B2C3D4E5F6G7H8J9K0M1',
      mode: 'new',
    });
  });

  it('restores a worktree at its original path, from the target it was made from', () => {
    expect(parsedPayload('command.worktree.create.restore')).toMatchObject({
      mode: 'restore',
      base: 'main',
      path: expect.stringMatching(/^\//),
    });
  });

  it('tells where the worktree is, which branch it merges into, where it started and whether it made the branch', () => {
    expect(parsedPayload('result.worktree.create.ok')).toEqual({
      path: '/Users/me/.vibench/worktrees/demo/vibench-iss_01K8A1B2C3D4E5F6G7H8J9K0M1',
      branch: 'vibench/iss_01K8A1B2C3D4E5F6G7H8J9K0M1',
      target: 'main',
      baseCommit: '3f2a9c1d4e5b6a7f8091a2b3c4d5e6f708192a3b',
      createdBranch: true,
    });
  });

  it('rejects a create mode it does not know: a new one needs a new protocol version', () => {
    const message = fixture('command.worktree.create');
    message.payload.mode = 'reuse';
    expect(serverMessageSchema.safeParse(message).success).toBe(false);
  });

  it('observes a worktree: commits ahead and behind target, uncommitted changes, conflicts, whether it is merged', () => {
    expect(parsedPayload('result.worktree.status.ok')).toMatchObject({
      exists: true,
      branchExists: true,
      head: { subject: 'Add the login endpoint', committedAt: '2026-10-22T09:30:00.000Z' },
      ahead: 3,
      behind: 1,
      mergeBase: '5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d',
      dirty: 2,
      wouldConflict: false,
      integrated: false,
    });
  });

  it('still reports the branch when the directory is gone, but not the changes in it', () => {
    expect(parsedPayload('result.worktree.status.missing')).toMatchObject({
      exists: false,
      branchExists: true,
      ahead: 3,
      dirty: null,
    });
    expect(parsedPayload('result.worktree.status.gone')).toEqual({
      exists: false,
      branchExists: false,
      head: null,
      ahead: null,
      behind: null,
      mergeBase: null,
      dirty: null,
      wouldConflict: null,
      integrated: null,
    });
  });

  it('does not carry the time of the observation: the server records when it got the result', () => {
    const message = fixture('result.worktree.status.ok');
    message.payload.checkedAt = '2026-10-22T09:31:00.000Z';
    expect(dispatcherMessageSchema.parse(message)).toEqual(fixture('result.worktree.status.ok'));
  });

  it('removes a worktree: whether the branch went with it, and where tmp/ was kept', () => {
    expect(parsedPayload('command.worktree.remove')).toMatchObject({
      deleteMergedBranch: true,
      preserveTmpTo: expect.stringMatching(/^\/Users\/me\/Code\/demo\/tmp\//),
    });
    expect(parsedPayload('command.worktree.remove.force')).toMatchObject({ force: true });
    expect(parsedPayload('result.worktree.remove.ok')).toEqual({
      branchDeleted: true,
      preserved: '/Users/me/Code/demo/tmp/2026-10-22-vibench-iss_01K8A1B2C3D4E5F6G7H8J9K0M1',
    });
    const nothingKept = fixture('result.worktree.remove.ok');
    nothingKept.payload = { branchDeleted: false, preserved: null };
    expect(dispatcherMessageSchema.safeParse(nothingKept).success).toBe(true);
  });

  it('lists the worktree error codes', () => {
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining([
        'worktree_no_target',
        'worktree_branch_exists',
        'worktree_path_exists',
        'worktree_dirty',
        'git_failed',
      ]),
    );
    expect(dispatcherMessageSchema.parse(fixture('result.worktree.remove.dirty'))).toMatchObject({
      ok: false,
      error: { code: 'worktree_dirty' },
    });
  });

  it('knows the worktree commands', () => {
    expect(COMMAND_NAMES.filter((name) => name.startsWith('worktree.'))).toEqual([
      'worktree.create',
      'worktree.status',
      'worktree.remove',
      'worktree.fast_forward',
      'worktree.repair',
    ]);
  });
});

describe('worktree.fast_forward and mergeBase (v19)', () => {
  it('fast-forwards a worktree with the same references as worktree.status', () => {
    const parsed = serverMessageSchema.parse(fixture('command.worktree.fast_forward'));
    expect(parsed.kind === 'command' && parsed.name === 'worktree.fast_forward' && parsed.payload).toEqual({
      repoPath: '/Users/me/Code/demo',
      path: '/Users/me/.vibench/worktrees/demo/vibench-iss_01K8A1B2C3D4E5F6G7H8J9K0M1',
      branch: 'vibench/iss_01K8A1B2C3D4E5F6G7H8J9K0M1',
      target: 'main',
    });
  });

  it('answers with the head before and after and how many commits it moved by; equal heads and 0 when it was up to date', () => {
    expect(dispatcherMessageSchema.parse(fixture('result.worktree.fast_forward.ok'))).toMatchObject({
      ok: true,
      payload: {
        before: '3f2a9c1d4e5b6a7f8091a2b3c4d5e6f708192a3b',
        head: '7c1e5a9b3d2f4e6a8b0c1d2e3f4a5b6c7d8e9f01',
        commits: 12,
      },
    });
  });

  it('refuses a branch with commits of its own as not_fast_forward', () => {
    expect(ERROR_CODES).toContain('not_fast_forward');
    expect(dispatcherMessageSchema.parse(fixture('result.worktree.fast_forward.not-fast-forward'))).toMatchObject({
      ok: false,
      error: { code: 'not_fast_forward' },
    });
  });

  it('reports the merge base of the branch and target with every observation, null when there is none', () => {
    const message = fixture('result.worktree.status.ok');
    delete message.payload.mergeBase;
    expect(dispatcherMessageSchema.safeParse(message).success).toBe(false);
    message.payload.mergeBase = null;
    expect(dispatcherMessageSchema.safeParse(message).success).toBe(true);
  });
});

describe.each(['agent.inspect'])('%s claudeAuth (v25)', (name) => {
  it.each(['claude', 'codex'])('keeps the field absent for %s when omitted', (agent) => {
    const message = fixture(`command.${name}`);
    message.payload.agent = agent;
    expect(serverMessageSchema.parse(message)).toEqual(message);
  });

  it.each(['subscription', 'api-key'])('rejects the %s form on Codex at claudeAuth', (mode) => {
    const message = fixture(`command.${name}.${mode}`);
    message.payload.agent = 'codex';
    const issuePaths = commandSchema.safeParse(message).error?.issues.map((issue) => issue.path);
    expect(issuePaths).toContainEqual(['payload', 'claudeAuth']);
  });

  it.each(['', 123])('requires a nonempty string for apiKey, rejecting %j', (apiKey) => {
    const message = fixture(`command.${name}.api-key`);
    message.payload.claudeAuth.apiKey = apiKey;
    const issuePaths = commandSchema.safeParse(message).error?.issues.map((issue) => issue.path);
    expect(issuePaths).toContainEqual(['payload', 'claudeAuth', 'apiKey']);
  });

  it('preserves opaque API keys through JSON frames', () => {
    const message = fixture(`command.${name}.api-key`);
    for (let length = 0; length <= 32; length++) {
      const bytes = createHash('sha256').update(`claude-auth-fixture-seed:${length}`).digest();
      message.payload.claudeAuth.apiKey = `fake-key ${bytes.subarray(0, length).toString('latin1')} `;
      expect(parseServerMessage(JSON.stringify(message))).toEqual(message);
    }
  });
});

describe('device performance', () => {
  it('limits the recorder and rejects negative elapsed times, also on failures', () => {
    const cmd = fixture('command.perf.record');
    for (const seconds of [4, 121, 30.1]) {
      expect(serverMessageSchema.safeParse({ ...cmd, payload: { seconds } }).success).toBe(false);
    }
    const result = fixture('result.perf.memory');
    const failure = { ...result, ok: false, error: { code: 'internal_error', message: 'failed' } };
    expect(dispatcherMessageSchema.parse(failure)).toMatchObject({ tookMs: 30.2 });
    for (const r of [result, failure]) {
      expect(dispatcherMessageSchema.safeParse({ ...r, tookMs: -1 }).success).toBe(false);
      expect(dispatcherMessageSchema.safeParse({ ...r, tookMs: undefined }).success).toBe(true);
    }
  });
});

describe('connection constants', () => {
  it('is at protocol version 58: Pi is an agent, and a file that is there can be replaced', () => {
    expect(PROTOCOL_VERSION).toBe(58);
    expect(ERROR_CODES).toContain('file_changed');
    expect(ERROR_CODES).toContain('mcp_not_connected');
    expect(fixture('hello').protocolVersion).toBe(PROTOCOL_VERSION);
    expect(fixture('welcome').protocolVersion).toBe(PROTOCOL_VERSION);
  });

  it('gives the dispatcher 10 seconds to send hello', () => {
    expect(HELLO_TIMEOUT_MS).toBe(10_000);
  });

  it('has a close code for a wrong secret', () => {
    expect(CLOSE_CODES.unauthorized).toBe(4401);
  });

  it('uses every close code only once', () => {
    const codes = Object.values(CLOSE_CODES);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('parsing text frames', () => {
  it('parses a frame from the dispatcher', () => {
    expect(parseDispatcherMessage(JSON.stringify(fixture('hello')))).toEqual(fixture('hello'));
  });

  it('parses a frame from the server', () => {
    expect(parseServerMessage(JSON.stringify(fixture('command.fs.stat')))).toEqual(fixture('command.fs.stat'));
  });

  it('throws on a frame that is not JSON', () => {
    expect(() => parseServerMessage('{not json')).toThrow(/json/i);
  });

  it('names the field that is wrong', () => {
    const message = fixture('command.fs.readBytes');
    message.payload.length = 'seven';
    expect(() => parseServerMessage(JSON.stringify(message))).toThrow(/length/);
  });
});

describe('published JSON Schema', () => {
  it('is up to date with the zod schemas (run `pnpm gen:schema` if this fails)', () => {
    const published = JSON.parse(
      readFileSync(join(import.meta.dirname, '..', 'schema', 'protocol.schema.json'), 'utf8'),
    );
    expect(published).toEqual(buildJsonSchema());
  });

  it('carries the protocol version', () => {
    expect(buildJsonSchema().title).toBe(`Vibench dispatcher protocol v${PROTOCOL_VERSION}`);
  });
});

it('preserves the optional machine hostname independently from display name', () => {
  const hello = fixture('hello');
  expect(parseDispatcherMessage(JSON.stringify(hello))).toMatchObject({ dispatcher: { hostname: 'mini.local' } });
  delete hello.dispatcher.hostname;
  expect(dispatcherMessageSchema.safeParse(hello).success).toBe(true);
});

describe('hello vibenchHome (optional, since v17)', () => {
  it('reports the Vibench home of the device as an absolute path', () => {
    const parsed = dispatcherMessageSchema.parse(fixture('hello.vibench-home'));
    expect(parsed.kind === 'hello' && parsed.dispatcher.vibenchHome).toBe('/Users/me/.vibench.dev');
    expect(fixture('hello.vibench-home').protocolVersion).toBe(PROTOCOL_VERSION);
  });

  it('can do without it: a dispatcher from before it existed does not send it', () => {
    const parsed = dispatcherMessageSchema.parse(fixture('hello'));
    expect(parsed.kind === 'hello' && 'vibenchHome' in parsed.dispatcher).toBe(false);
  });

  it('rejects a path that is not absolute, ~/ included: the dispatcher expands it before it reports', () => {
    for (const vibenchHome of ['~/.vibench', '.vibench', '']) {
      const hello = fixture('hello.vibench-home');
      hello.dispatcher.vibenchHome = vibenchHome;
      expect(dispatcherMessageSchema.safeParse(hello).success, vibenchHome).toBe(false);
    }
    expect(dispatcherMessageSchema.safeParse(fixture('hello.relative-vibench-home', 'invalid')).success).toBe(false);
  });
});

describe('hello boot (optional, since v49)', () => {
  it('reports which start of the device this is, and when it was', () => {
    const parsed = dispatcherMessageSchema.parse(fixture('hello.boot'));
    expect(parsed.kind === 'hello' && parsed.dispatcher.boot).toEqual({
      id: '5A6153F5-6B82-4D90-AEC1-E8EDE0D31A2C',
      at: '2026-12-22T06:04:03.186Z',
    });
  });

  it('can do without it: a dispatcher from before it existed, or one that cannot read it, does not send it', () => {
    const parsed = dispatcherMessageSchema.parse(fixture('hello'));
    expect(parsed.kind === 'hello' && 'boot' in parsed.dispatcher).toBe(false);
  });

  it('rejects one that does not say which start it is, or when in a form that is no time', () => {
    for (const boot of [{ at: '2026-12-22T06:04:03.186Z' }, { id: '', at: '2026-12-22T06:04:03.186Z' }, { id: 'b' }, { id: 'b', at: 'Tue Dec 22' }]) {
      const hello = fixture('hello.boot');
      hello.dispatcher.boot = boot;
      expect(dispatcherMessageSchema.safeParse(hello).success, JSON.stringify(boot)).toBe(false);
    }
  });
});

describe('privacy errors (v17)', () => {
  // Known values of an open string: receivers tolerate codes they do not know, so no version bump.
  it('names the two macOS privacy outcomes without a new protocol version', () => {
    expect(ERROR_CODES).toEqual(expect.arrayContaining(['privacy_pending', 'privacy_denied']));
  });

  it('answers an inspection with them, the paths in detail', () => {
    expect(dispatcherMessageSchema.parse(fixture('result.agent.inspect.privacy-pending'))).toMatchObject({
      ok: false,
      error: { code: 'privacy_pending', detail: expect.stringContaining('Mobile Documents') },
    });
  });
});

describe('agent.version and agent.update (v47)', () => {
  it('takes the Agent and nothing about a version: what to install is the Agent’s own choice', () => {
    for (const name of ['agent.version', 'agent.update']) {
      expect(COMMAND_NAMES as readonly string[]).toContain(name);
      expect(serverMessageSchema.parse(fixture(`command.${name}`))).toMatchObject({ name, payload: { agent: 'claude' } });
    }
    expect(serverMessageSchema.safeParse(fixture('command.agent.update.unknown', 'invalid')).success).toBe(false);
  });

  it('says why the latest version is not known, and is null for both when the Agent is not installed', () => {
    const payload = (name: string) => (dispatcherMessageSchema.parse(fixture(name)) as { payload: unknown }).payload;
    expect(payload('result.agent.version')).toEqual({ agent: 'claude', current: '2.1.347', latest: '2.1.354' });
    expect(payload('result.agent.version.missing')).toEqual({ agent: 'agy', current: null, latest: null });
    expect(payload('result.agent.version.unreachable')).toMatchObject({
      latest: null,
      error: { code: 'agent_latest_unreachable', detail: expect.stringContaining('curl') },
    });
    expect(payload('result.agent.version.homebrew')).toMatchObject({ error: { code: 'agent_latest_unsupported' } });
    expect(payload('result.agent.version.app')).toMatchObject({
      current: '0.179.0',
      latest: null,
      error: { code: 'agent_update_unsupported', message: expect.stringContaining('ChatGPT.app') },
    });
    expect(
      dispatcherMessageSchema.safeParse(fixture('result.agent.version.without-latest', 'invalid')).success,
    ).toBe(false);
  });

  it('answers an update with the versions around it and at most 4 KB of its output; a failure has the output in detail', () => {
    const result = fixture('result.agent.update');
    expect(dispatcherMessageSchema.parse(result)).toMatchObject({ payload: { before: '2.1.347', after: '2.1.354' } });
    result.payload.output = 'x'.repeat(4096);
    expect(dispatcherMessageSchema.safeParse(result).success).toBe(true);
    result.payload.output += 'x';
    expect(dispatcherMessageSchema.safeParse(result).success).toBe(false);
    expect(dispatcherMessageSchema.parse(fixture('result.agent.update.failed'))).toMatchObject({
      ok: false,
      error: { code: 'agent_update_failed', detail: expect.stringContaining('mktemp') },
    });
    // Refused before the command is run (v51): nothing was printed.
    expect(dispatcherMessageSchema.parse(fixture('result.agent.update.app'))).toMatchObject({
      ok: false,
      error: { code: 'agent_update_unsupported' },
    });
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining([
        'agent_update_failed',
        'agent_update_running',
        'agent_latest_unsupported',
        'agent_latest_unreachable',
        'agent_update_unsupported',
      ]),
    );
  });
});
