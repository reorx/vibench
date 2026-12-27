import { describe, expect, it } from '@vibench/test-kit';
import { claude, fail } from '../src/testing.ts';
import { eventsOf, running, sent, starts, stopSession, turn, working } from './support/flow.ts';
import { AUTO, DEVICE, kinds, rig, sendInput, type Rig, type RigOptions } from './support/host.ts';

// Before a claim and after the start (kb/plans/coordinator/sessions-recovery.md「认领之前」「启动的结果」,
// criteria 2, 3 and 6): what holds a recovery back, what gives it up, and what the start's outcome reports.

const MINUTE = 60_000;

/** A session at work (auto input on) whose Dispatcher dies and comes back. */
async function lostAtWork(options: RigOptions = {}): Promise<{ r: Rig; id: string }> {
  const r = await rig(options);
  const id = await running(r, { autoInput: AUTO });
  await working(r, id, 'one');
  crash(r);
  await r.settle();
  return { r, id };
}

function crash(r: Rig): void {
  r.runner.device(DEVICE).crash();
  r.runner.device(DEVICE).connect(r.sessions);
}

describe('what the start reports', () => {
  const ALONE = { systemPrompt: 'test', builtinTools: 'none', mcpStrict: true, loadSettings: false } as const;
  const agyEnded = (inputId: string) => ({
    method: 'vibench/turnEnded',
    params: { inputIds: [inputId], turnId: 't', stopReason: 'end_turn', interrupted: false },
  });
  const piEnded = (inputId: string) => ({
    type: 'vibench/turnEnded',
    inputIds: [inputId],
    turnId: 't',
    outcome: 'completed',
  });
  // Both are open before all is well, and close by themselves when it is not: agy with a prompt of ours, Pi always.
  const clean = claude.ended('exited', { exitCode: 0 });
  /** It did not go when it was asked to. */
  const killed = claude.ended('failed', { exitCode: null, message: 'exited with signal SIGTERM' });
  it.each([
    ['agy', ALONE, agyEnded, clean],
    ['pi', ALONE, piEnded, clean],
    ['pi', {}, piEnded, clean],
    ['pi', {}, piEnded, killed],
  ] as const)('%s closed before the resume is answered: the answer says why', async (agent, launch, ended, end) => {
    const r = await rig();
    const id = await running(r, { agent, launch });
    const device = r.runner.device(DEVICE);
    sendInput(r, id, 'first');
    await r.settle();
    device.emit(id, {
      name: 'session.message',
      payload: { message: ended(r.runner.inputId(id, 'first')) },
    });
    await r.settle();
    device.disconnect();
    const input = sendInput(r, id, 'hello');
    await r.settle();
    r.runner.start = async (_, payload) => {
      device.opened(id, payload.firstSeq!, payload.agent);
      device.emit(id, end);
      return fail('mcp_not_connected', 'the tools are not there');
    };
    crash(r);
    await r.settle();
    expect(eventsOf(r, 'recovery_failed')).toMatchObject([
      { retryable: true, error: { code: 'mcp_not_connected' }, inputs: [input] },
    ]);
    expect(r.sessions.get(id)?.dead).toBe(false);
  });

  it('lost at work: recovered, with the tasks that went with it; no started', async () => {
    const r = await rig();
    const id = await running(r, { autoInput: AUTO });
    await turn(r, id, 'one', { background: 2 });
    crash(r);
    await r.settle();
    r.runner.device(DEVICE).emit(id, claude.started());
    await r.settle();
    expect(kinds(r.taken)).toEqual(['started', 'turn_ended', 'ended', 'recovered']);
    expect(eventsOf(r, 'recovered')).toMatchObject([{ runSeq: 2, endRunSeq: 1, lostTasks: 2 }]);
    // It went on with its own words: the server records that it continued by itself.
    expect(eventsOf(r, 'recovered')[0]).toHaveProperty('continued', true);
  });

  it('lost with an input queued: recovered too', async () => {
    const r = await rig();
    const id = await running(r);
    await turn(r, id, 'one');
    r.runner.device(DEVICE).disconnect();
    sendInput(r, id, 'two');
    await r.settle();
    crash(r);
    await r.settle();
    r.runner.device(DEVICE).emit(id, claude.started());
    await r.settle();
    expect(kinds(r.taken)).toEqual(['started', 'turn_ended', 'ended', 'recovered']);
    // Back for the user's input: no words of its own.
    expect(eventsOf(r, 'recovered')[0]).not.toHaveProperty('continued');
  });

  it('back after an error exit or a stop: started, not recovered', async () => {
    const r = await rig();
    const id = await running(r);
    await turn(r, id, 'one');
    r.runner.device(DEVICE).fail(id, 1);
    await r.settle();
    sendInput(r, id, 'two');
    await r.settle();
    r.runner.device(DEVICE).emit(id, claude.started());
    await r.settle();
    expect(kinds(r.taken)).toEqual(['started', 'turn_ended', 'ended', 'started']);
  });
});

describe('limits on an automatic recovery (criterion 6)', () => {
  it('lost twice in 5 minutes: the second is given up, and can be retried', async () => {
    const { r, id } = await lostAtWork();
    r.runner.device(DEVICE).emit(id, claude.started());
    await r.settle();
    r.runner
      .device(DEVICE)
      .emitAll(id, [...claude.taken(r.runner.inputId(id, 'go on'), 'go on'), claude.text('on it')]);
    await r.tick(5 * MINUTE - 1);
    crash(r);
    await r.settle();
    expect(starts(r, id)).toHaveLength(2);
    expect(eventsOf(r, 'recovery_failed')).toMatchObject([
      { reason: 'resumed_recently', retryable: true, inputs: [], endRunSeq: 2 },
    ]);
    expect(r.sessions.get(id)).toMatchObject({
      status: 'ended',
      dead: false,
      recovering: false,
      recoveryFailed: { reason: 'resumed_recently', retryable: true },
    });
    // Retried by an input: it comes back, and the record of the failure goes once it started.
    sendInput(r, id, 'again');
    await r.settle();
    expect(starts(r, id)).toHaveLength(3);
    r.runner.device(DEVICE).emit(id, claude.started());
    await r.settle();
    expect(r.sessions.get(id)?.recoveryFailed).toBeNull();
  });

  it('exactly 5 minutes after the last one: it recovers', async () => {
    const { r, id } = await lostAtWork();
    r.runner.device(DEVICE).emit(id, claude.started());
    await r.settle();
    r.runner
      .device(DEVICE)
      .emitAll(id, [...claude.taken(r.runner.inputId(id, 'go on'), 'go on'), claude.text('on it')]);
    await r.tick(5 * MINUTE);
    crash(r);
    await r.settle();
    expect(starts(r, id)).toHaveLength(3);
    expect(eventsOf(r, 'recovery_failed')).toEqual([]);
  });

  it('VIBENCH_AUTO_RESUME off: given up, can be retried; inputs still bring sessions back', async () => {
    const { r, id } = await lostAtWork({ autoResume: false });
    expect(starts(r, id)).toHaveLength(1);
    expect(eventsOf(r, 'recovery_failed')).toMatchObject([{ reason: 'auto_resume_off', retryable: true }]);
    sendInput(r, id, 'two');
    await r.settle();
    expect(starts(r, id)).toHaveLength(2);
  });

  it('the device has events of the session still to resend: no recovery and no report until they are in', async () => {
    const r = await rig();
    const id = await running(r, { autoInput: AUTO });
    await working(r, id, 'one');
    const device = r.runner.device(DEVICE);
    device.emit(id, claude.text('more'));
    device.disconnect();
    device.emit(id, claude.text('still more'));
    device.crash();
    device.connect(r.sessions, { replay: false });
    await r.tick(10_000);
    expect(starts(r, id)).toHaveLength(1);
    expect(kinds(r.taken)).toEqual(['started']);
    device.replay(id, 1);
    await r.tick(1_000);
    expect(starts(r, id)).toHaveLength(1);
    device.replay(id);
    await r.settle();
    expect(starts(r, id)).toHaveLength(2);
    expect(eventsOf(r, 'recovery_failed')).toEqual([]);
  });

  it('a Dispatcher’s graceful exit: no start at once; its next connection is reconciled first, then it recovers', async () => {
    const r = await rig();
    const id = await running(r, { autoInput: AUTO });
    await working(r, id, 'one');
    const device = r.runner.device(DEVICE);
    device.connected = true;
    device.shuttingDown = true;
    device.emit(id, claude.ended('shutdown'));
    await r.tick(5_000);
    expect(eventsOf(r, 'ended')).toMatchObject([{ reason: 'lost', lastEnd: { wasWorking: true } }]);
    expect(starts(r, id)).toHaveLength(1);
    device.disconnect();
    device.connect(r.sessions);
    await r.settle();
    expect(starts(r, id)).toHaveLength(2);
  });
});

describe('the recovery start fails', () => {
  it('no record of the session: given up for good, the raw error, the queued inputs failed and listed', async () => {
    const r = await rig();
    const id = await running(r);
    await turn(r, id, 'one');
    r.runner.device(DEVICE).disconnect();
    const two = sendInput(r, id, 'two');
    await r.settle();
    r.runner.next('start', fail('resume_failed', 'No conversation found with session ID: claude-session'));
    crash(r);
    await r.settle();
    expect(eventsOf(r, 'recovery_failed')).toMatchObject([
      {
        reason: 'start_failed',
        retryable: false,
        error: { code: 'resume_failed', message: 'No conversation found with session ID: claude-session' },
        inputs: [two],
      },
    ]);
    expect(kinds(r.taken)).toEqual(['started', 'turn_ended', 'ended', 'recovery_failed']);
    expect(r.sessions.input(id, two)?.delivery).toBe('failed');
    expect(r.sessions.get(id)).toMatchObject({ status: 'ended', dead: true });
    expect(() => sendInput(r, id, 'three')).toThrow(/cannot be used/);
  });

  it('the automatic one: the resume words are not listed and go with it', async () => {
    const r = await rig();
    const id = await running(r, { autoInput: AUTO });
    await working(r, id, 'one');
    r.runner.next('start', fail('resume_failed', 'no record'));
    crash(r);
    await r.settle();
    expect(eventsOf(r, 'recovery_failed')).toMatchObject([{ reason: 'start_failed', retryable: false, inputs: [] }]);
    expect(sent(r, id)).toEqual(['one']);
  });

  // The Dispatcher's own start deadline and a macOS prompt waiting for someone say nothing of the
  // harness's record: as a start with no answer, it can be tried again (decision of b43d1ba3, review R7).
  const NOT_THE_RECORD = [
    { code: 'mcp_not_connected', message: 'required server unavailable' },
    { code: 'agent_timeout', message: 'claude did not open within 25 s' },
    { code: 'privacy_pending', message: 'macOS is waiting for permission to access Documents', detail: 'Documents' },
  ];

  it.each(NOT_THE_RECORD)(
    'the Dispatcher’s $code on a resume: given up, can be retried, the raw error',
    async (error) => {
      const r = await rig();
      const id = await running(r);
      await turn(r, id, 'one');
      r.runner.device(DEVICE).disconnect();
      const two = sendInput(r, id, 'two');
      await r.settle();
      r.runner.next('start', { ok: false, error });
      crash(r);
      await r.settle();
      expect(eventsOf(r, 'recovery_failed')).toMatchObject([
        { reason: 'start_failed', retryable: true, error, inputs: [two] },
      ]);
      expect(eventsOf(r, 'start_failed')).toEqual([]);
      expect(r.sessions.input(id, two)?.delivery).toBe('failed');
      expect(r.sessions.get(id)).toMatchObject({ status: 'ended', dead: false, recoveryFailed: { retryable: true } });
      sendInput(r, id, 'three');
      await r.settle();
      expect(starts(r, id)).toHaveLength(3);
    },
  );

  it.each(NOT_THE_RECORD)('the Dispatcher’s $code on a fresh start: a failed start, as any', async (error) => {
    const r = await rig();
    const id = await running(r);
    r.runner.device(DEVICE).disconnect();
    const one = sendInput(r, id, 'one');
    await r.settle();
    r.runner.next('start', { ok: false, error });
    crash(r);
    await r.settle();
    expect(eventsOf(r, 'start_failed')).toMatchObject([{ error, failed: [one] }]);
    expect(eventsOf(r, 'recovery_failed')).toEqual([]);
    expect(r.sessions.get(id)).toMatchObject({ status: 'ended', dead: true });
  });

  it('a fresh start that fails is a failed start, as any', async () => {
    const r = await rig();
    const id = await running(r);
    r.runner.device(DEVICE).disconnect();
    const one = sendInput(r, id, 'one');
    await r.settle();
    r.runner.next('start', fail('cwd_not_found', 'gone'));
    crash(r);
    await r.settle();
    expect(eventsOf(r, 'start_failed')).toMatchObject([{ error: { code: 'cwd_not_found' }, failed: [one] }]);
    expect(eventsOf(r, 'recovery_failed')).toEqual([]);
  });

  it('a required MCP server did not connect: the process is stopped, given up, can be retried', async () => {
    const r = await rig();
    const device = r.runner.device(DEVICE);
    const id = r.db.transaction((tx) =>
      r.sessions.open(tx, {
        owner: 'u',
        deviceId: DEVICE,
        cwd: '/tmp/work',
        agent: 'claude',
        observeGit: false,
        launch: { mcpServers: [{ name: 'coord', path: '/mcp/x', required: true }] },
      }),
    );
    await r.settle();
    device.emit(id, claude.started({ mcpServers: [{ name: 'coord', status: 'connected' }] }));
    await r.settle();
    await turn(r, id, 'one');
    device.disconnect();
    const two = sendInput(r, id, 'two');
    await r.settle();
    crash(r);
    await r.settle();
    device.emit(id, claude.started({ mcpServers: [{ name: 'coord', status: 'failed' }] }));
    await r.settle();
    expect(eventsOf(r, 'recovery_failed')).toMatchObject([
      { reason: 'mcp_not_connected', retryable: true, inputs: [two] },
    ]);
    expect(eventsOf(r, 'start_failed')).toEqual([]);
    expect(r.runner.order(id).at(-1)).toBe('stop');
    expect(r.sessions.get(id)).toMatchObject({ status: 'ended', dead: false });
    sendInput(r, id, 'three');
    await r.settle();
    expect(starts(r, id)).toHaveLength(3);
  });

  it('two sessions to come back on a device: the second is claimed after the first failed', async () => {
    const r = await rig();
    const a = await running(r, {}, 'claude-a');
    await turn(r, a, 'a1');
    const b = await running(r, {}, 'claude-b');
    await turn(r, b, 'b1');
    r.runner.device(DEVICE).disconnect();
    sendInput(r, a, 'a2');
    sendInput(r, b, 'b2');
    await r.settle();
    r.runner.hold('start');
    crash(r);
    await r.settle();
    expect([starts(r, a).length, starts(r, b).length]).toEqual([2, 1]);
    r.runner.pending('start')[0]!.resolve(fail('resume_failed', 'gone'));
    await r.settle();
    expect(starts(r, b)).toHaveLength(2);
  });

  it('a start that gets no answer for the time limit: given up, can be retried, and its process is stopped', async () => {
    const r = await rig();
    const id = await running(r);
    await turn(r, id, 'one');
    stopSession(r, id);
    await r.settle();
    r.runner.device(DEVICE).emit(id, claude.ended('stopped'));
    await r.settle();
    r.runner.hold('start');
    sendInput(r, id, 'two');
    await r.settle();
    await r.tick(2 * MINUTE);
    expect(eventsOf(r, 'recovery_failed')).toMatchObject([{ reason: 'start_timeout', retryable: true }]);
    expect(eventsOf(r, 'start_failed')).toEqual([]);
    expect(r.sessions.get(id)).toMatchObject({ status: 'ended', dead: false });
    expect(r.runner.order(id).at(-1)).toBe('stop');
  });
});
