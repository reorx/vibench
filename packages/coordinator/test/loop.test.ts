import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import type { LocalCommandPayload } from '@vibench/sessions';
import { asItems, asSessions } from '@vibench/sessions';
import { claude } from '@vibench/sessions/testing';
import { probe } from './support/tools.ts';
import { RUNTIME, type Seam, seam, threadShape } from './support/world.ts';

// Step 2 of kb/plans/coordinator/coordinator-loop.md「实施步骤」, on the seam: create → say → pump (one
// transaction) → the Router's session opens, the input goes in → the native end of the turn → replied →
// router.turn_end (spec case 1's loop, with a test tool), and spec case 4: a restart after each step.

type Point = 'said' | 'batched' | 'sent' | 'called' | 'turn-stored' | 'replied';

/** The Router's inputs as the sessions package keeps them, over all its sessions. */
function routerInputs(w: Seam, id: string) {
  const sessions = w.routerSessions(id).map((row) => row.sessionId);
  return sessions.flatMap((sessionId) =>
    w.db
      .select()
      .from(asItems)
      .where(and(eq(asItems.sessionId, sessionId), eq(asItems.kind, 'user_message')))
      .all(),
  );
}

/** Say hello, the Router calls the probe and replies; restarted at the point given. */
async function story(w: Seam, at?: Point): Promise<string> {
  const id = w.create();
  w.say(id, 'hello');
  if (at === 'said') {
    expect(w.batches(id)).toEqual([]);
    w.restart();
  }
  // The look the words registered runs: the batch and the session's first input are written.
  await Promise.resolve();
  if (at === 'batched') {
    expect(w.batches(id)).toHaveLength(1);
    expect(w.runner.of('start')).toEqual([]);
    w.restart();
  }
  await w.settle();
  if (at === 'sent') w.runner.hold('send');
  await w.started(id);
  if (at === 'sent') {
    // The input went out and claude took it; the server restarts before the receipt. The device, connecting
    // again, resends what it logged meanwhile: the input's echo (spec case 6, the first case).
    expect(w.runner.pending('send')).toHaveLength(1);
    w.restart({ connect: false });
    w.runner.release('send');
    w.device.emitAll(w.current(id), claude.taken(w.inputs(id)[0]!.inputId, 'hello'));
    w.device.connect(w.sessions);
    await w.settle();
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
  }
  expect(w.call(id, 'probe', { n: 1 })).toEqual({ ok: true, text: 'probed' });
  if (at === 'called') {
    w.restart();
    await w.settle();
  }
  if (at === 'turn-stored') w.hold();
  await w.turn(id, { reply: 'hi there' });
  if (at === 'turn-stored') {
    // The turn's end is in the sessions' outbox, not handed over. The restarted server's handler gets
    // it when it registers: no tick, no release (review cb-p5-rv R2).
    expect(w.coordinator(id).routerState).toBe('processing');
    w.restart();
    await w.settle();
    expect(w.coordinator(id).routerState).toBe('idle');
  }
  if (at === 'replied') {
    w.restart();
    await w.settle();
  }
  return id;
}

describe('the shortest loop', () => {
  it("opens the Router's session as isolated, and only once it started sends one input: the batch of the words", async () => {
    const w = await seam({ tools: [probe] });
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    const [start, ...more] = w.runner.of('start');
    expect(more).toEqual([]);
    const payload = start!.payload as LocalCommandPayload<'session.start'>;
    expect(payload).toMatchObject({
      agent: 'claude',
      cwd: `/vb/coordinators/${id}/router`,
      model: 'claude-opus-5-5',
      effort: 'high',
      ensureCwd: true,
      builtinTools: 'none',
      loadSettings: false,
      interactive: false,
      mcpStrict: true,
      claudeRuntime: RUNTIME,
      claudeTools: { search: true },
      mcpServers: [{ name: 'coordinator', required: true, url: `http://127.0.0.1:4620/mcp/${id}/router` }],
    });
    expect(payload.systemPrompt).toEqual(expect.any(String));
    const session = w.db
      .select()
      .from(asSessions)
      .where(eq(asSessions.id, w.current(id)))
      .get()!;
    expect(session).toMatchObject({ owner: 'coordinator', observeGit: false, autoInput: null });
    expect(session.launch.mcpServers).toEqual([{ name: 'coordinator', path: `/mcp/${id}/router`, required: true }]);
    // Not before the session started.
    expect(w.runner.of('send')).toEqual([]);
    expect(w.coordinator(id).routerState).toBe('processing');

    await w.started(id);
    const inputs = w.inputs(id);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.text).toContain('hello');
    expect(inputs[0]!.text).toBe(w.batches(id)[0]!.text);
  });

  it('records the call and the reply under the attempt, and the Router is idle again', async () => {
    const w = await seam({ tools: [probe] });
    const id = await story(w);
    const sessionId = w.current(id);
    expect(threadShape(w.thread(id))).toEqual([
      expect.objectContaining({
        seq: 1,
        kind: 'user.message',
        from: 'user',
        expects: 'reply',
        content: { text: 'hello' },
        inBatch: 1,
      }),
      expect.objectContaining({
        seq: 2,
        kind: 'router.call',
        from: 'router',
        expects: null,
        byBatch: 1,
        byAttempt: 1,
        rejected: false,
      }),
      expect.objectContaining({
        seq: 3,
        kind: 'router.turn_end',
        from: 'router',
        expects: null,
        byBatch: 1,
        byAttempt: 1,
        content: { reply: 'hi there' },
      }),
    ]);
    const [said, call, reply] = w.thread(id);
    expect(call!.content).toEqual({ tool: 'probe', args: { n: 1 }, result: 'probed' });
    expect(call).toMatchObject({ sessionId, turn: 1 });
    expect(reply).toMatchObject({ sessionId, turn: 1 });
    // The Router's input is the attempt's: the entry's input columns are for a Worker's input (phase 6, 9)
    // and stay as they were (review R1).
    expect(said).toMatchObject({ sessionId: null, turn: null, inputSession: null, inputId: null });
    expect(w.batches(id)).toEqual([expect.objectContaining({ n: 1, state: 'done' })]);
    expect(w.attempts(id)).toEqual([
      expect.objectContaining({
        batch: 1,
        n: 1,
        via: 'deliver',
        outcome: 'replied',
        sawTurnEnd: true,
        routerSession: 1,
        inputId: routerInputs(w, id)[0]!.inputUuid,
      }),
    ]);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'idle', routerReason: null });
  });

  it("turns away a call from a session that is not the Router's current one, with no entry", async () => {
    const w = await seam({ tools: [probe] });
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    await w.started(id);
    expect(w.call(id, 'probe', {}, 'as_999')).toEqual({ ok: false, reason: expect.stringContaining('replaced') });
    expect(w.call('crd_404', 'probe', {}, w.current(id))).toEqual({
      ok: false,
      reason: expect.stringContaining('crd_404'),
    });
    expect(w.thread(id).map((entry) => entry.kind)).toEqual(['user.message']);
  });
});

describe('a restart after each step (spec case 4)', () => {
  it.each<Point>(['said', 'batched', 'sent', 'called', 'turn-stored', 'replied'])(
    'after %s: the same Thread, one input, one session.send',
    async (at) => {
      const plain = await seam({ tools: [probe] });
      const expected = threadShape(plain.thread(await story(plain)));
      const w = await seam({ tools: [probe] });
      const id = await story(w, at);
      expect(threadShape(w.thread(id))).toEqual(expected);
      expect(w.coordinator(id).routerState).toBe('idle');
      expect(w.attempts(id)).toHaveLength(1);
      expect(routerInputs(w, id)).toHaveLength(1);
      expect(w.runner.of('send')).toHaveLength(1);
      expect(w.routerSessions(id)).toHaveLength(1);
    },
  );
});
