import { describe, expect, it } from '@vibench/test-kit';
import type { LocalCommandPayload } from '../src/runner.ts';
import type { TurnEndedEvent } from '../src/index.ts';
import { claude } from '../src/testing.ts';
import { DEVICE, kinds, openSession, rig, sendInput } from './support/host.ts';

// Criterion 1 (kb/plans/coordinator/sessions-package.md): open, start, one input, one turn. The events
// come as started, turn_ended, settled; turn_ended has the reply, the input it handled and git.

describe('open → start → started → one input → one turn', () => {
  it('hands over started, turn_ended and settled in this order, with the reply, the input and git', async () => {
    const r = await rig();
    const id = openSession(r);
    await r.settle();
    const [start] = r.runner.of('start', id);
    const payload = start!.payload as LocalCommandPayload<'session.start'>;
    expect(payload).toMatchObject({
      sessionId: id,
      agent: 'claude',
      permissions: 'full',
      cwd: '/tmp/work',
      planMode: false,
      firstSeq: 1,
    });
    expect(payload.prompt).toBeUndefined();

    const device = r.runner.device(DEVICE);
    device.emit(id, claude.started());
    await r.settle();
    const input = sendInput(r, id, 'Say hi.');
    await r.settle();
    const inputId = r.runner.inputId(id, 'Say hi.');
    device.emitAll(id, claude.turn({ inputs: [inputId], reply: 'hi' }));
    await r.settle();
    expect(kinds(r.taken)).toEqual(['started', 'turn_ended']);
    await r.tick(3_000);
    expect(kinds(r.taken)).toEqual(['started', 'turn_ended', 'settled']);

    const ended = r.taken[1] as TurnEndedEvent;
    expect(ended).toMatchObject({
      sessionId: id,
      owner: 'u',
      turn: 1,
      inputs: [input],
      inferred: [],
      unattributed: [],
      outcome: 'completed',
      error: null,
      reply: 'hi',
      hasReply: true,
      backgroundTasks: 0,
      git: { branch: 'main', head: 'c0ffee0', dirty: 0, headChanged: false },
    });
    expect(r.sessions.input(id, input)).toMatchObject({ delivery: 'delivered', turn: 1, inferred: false });
  });

  it('keeps the session’s items as the server’s are, each with its turn', async () => {
    const r = await rig();
    const id = openSession(r);
    await r.settle();
    const device = r.runner.device(DEVICE);
    device.emit(id, claude.started());
    sendInput(r, id, 'Say hi.', 'coordinator');
    await r.settle();
    device.emitAll(id, claude.turn({ inputs: [r.runner.inputId(id, 'Say hi.')], reply: 'hi' }));
    await r.settle();
    const { items, hasMore, turnsBefore } = r.sessions.items(id);
    expect(hasMore).toBe(false);
    expect(turnsBefore).toBe(0);
    expect(items.map((item) => [item.kind, item.turn])).toEqual([
      ['session_started', 1],
      ['user_message', 1],
      ['assistant_text', 1],
      ['turn_end', 1],
    ]);
    expect(items[1]).toMatchObject({
      kind: 'user_message',
      text: 'Say hi.',
      delivery: 'delivered',
      origin: 'coordinator',
      issueItemVersionId: null,
    });
    expect(r.sessions.get(id)).toMatchObject({
      status: 'running',
      inTurn: false,
      turnCount: 1,
      agentSessionId: 'claude-session',
    });
  });

  it('sends the MCP servers with their address on the device and the session’s credential', async () => {
    const r = await rig();
    const id = openSession(r, {
      launch: {
        mcpServers: [{ name: 'coordinator', path: '/mcp/coordinator' }],
        mcpStrict: true,
        builtinTools: 'none',
        claudeTools: { search: true },
      },
    });
    await r.settle();
    const payload = r.runner.of('start', id)[0]!.payload as LocalCommandPayload<'session.start'>;
    expect(payload).toMatchObject({
      mcpServers: [
        { name: 'coordinator', url: 'http://127.0.0.1:4620/mcp/coordinator', bearerTokenEnv: 'VIBENCH_MCP_TOKEN' },
      ],
      mcpStrict: true,
      builtinTools: 'none',
      claudeTools: { search: true },
      env: { VIBENCH_MCP_TOKEN: r.sessions.credentialOf(id) },
    });
    expect(r.sessions.verifyCredential(payload.env!.VIBENCH_MCP_TOKEN!)).toBe(id);
  });
});
