import { describe, expect, it } from '@vibench/test-kit';
import {
  COMMAND_NAMES,
  ERROR_CODES,
  dispatcherMessageSchema,
  parseDispatcherMessage,
  serverMessageSchema,
} from '../src/index.ts';
import { loadFixtures } from './fixtures.ts';

function fixture(name: string, group: 'valid' | 'invalid' = 'valid'): any {
  const found = loadFixtures(group).find((item) => item.name === `${name}.json`);
  if (!found) throw new Error(`no such fixture: ${name}`);
  return structuredClone(found.message);
}

describe('monitor.state (v18)', () => {
  it('is a whole snapshot from the dispatcher, without sessionId or seq', () => {
    const state = fixture('monitor.state');
    expect(parseDispatcherMessage(JSON.stringify(state))).toEqual(state);
    expect(state).not.toHaveProperty('seq');
    expect(serverMessageSchema.safeParse(state).success).toBe(false);
  });

  it('names each process group by its pid and the start time of its leader', () => {
    const state = fixture('monitor.state');
    expect(state.processes.map((group: any) => [group.pid, group.startedAt])).toEqual([
      [51234, '2026-11-15T09:12:04.000Z'],
      [52310, '2026-11-15T09:40:11.000Z'],
      [40001, '2026-11-14T22:05:47.000Z'],
    ]);
    for (const breakIt of [(group: any) => delete group.startedAt, (group: any) => (group.pid = 0)]) {
      const broken = fixture('monitor.state');
      breakIt(broken.processes[0]);
      expect(dispatcherMessageSchema.safeParse(broken).success).toBe(false);
    }
    expect(dispatcherMessageSchema.safeParse(fixture('monitor.state.process-without-started-at', 'invalid')).success).toBe(
      false,
    );
  });

  it('can leave out the session of a probe process, and has no cpu reading on the first sample', () => {
    const state = fixture('monitor.state');
    delete state.processes[0].sessionId;
    state.processes[0].cpuPercent = null;
    expect(dispatcherMessageSchema.parse(state)).toEqual(state);
  });

  it('names the busiest member and its start (v54): null when all are idle, left out by an older dispatcher', () => {
    const state = fixture('monitor.state');
    const parsed: any = dispatcherMessageSchema.parse(state);
    expect(parsed.processes.map((group: any) => [group.busyCommand, group.busyStartedAt])).toEqual([
      ['bun test --isolate', '2026-11-15T09:55:12.000Z'],
      [null, null],
      [undefined, undefined],
    ]);
    state.processes[0].busyStartedAt = 'five minutes ago';
    expect(dispatcherMessageSchema.safeParse(state).success).toBe(false);
  });

  it('reports the agent as claude or codex only', () => {
    const state = fixture('monitor.state');
    state.processes[0].agent = 'gemini';
    expect(dispatcherMessageSchema.safeParse(state).success).toBe(false);
  });

  it('can report no process at all, and a machine whose memory it could not read', () => {
    const state = fixture('monitor.state.empty');
    expect(dispatcherMessageSchema.parse(state)).toEqual(state);
    expect(state.machine.memUsedBytes).toBeNull();
    expect(state.machine.memPressure).toBeNull();
  });

  it('knows three memory pressure levels and needs the machine', () => {
    for (const level of ['normal', 'warn', 'critical']) {
      const state = fixture('monitor.state');
      state.machine.memPressure = level;
      expect(dispatcherMessageSchema.safeParse(state).success, level).toBe(true);
    }
    expect(dispatcherMessageSchema.safeParse(fixture('monitor.state.unknown-pressure', 'invalid')).success).toBe(false);
    expect(dispatcherMessageSchema.safeParse(fixture('monitor.state.missing-machine', 'invalid')).success).toBe(false);
  });
});

describe('process.end (v18)', () => {
  it('ends one recorded process group, named by pid and start time', () => {
    expect(COMMAND_NAMES).toContain('process.end');
    const parsed = serverMessageSchema.parse(fixture('command.process.end'));
    expect(parsed.kind === 'command' && parsed.name === 'process.end' && parsed.payload).toEqual({
      pid: 40001,
      startedAt: '2026-11-14T22:05:47.000Z',
    });
    expect(serverMessageSchema.safeParse(fixture('command.process.end.missing-started-at', 'invalid')).success).toBe(false);
    expect(serverMessageSchema.safeParse(fixture('command.process.end.zero-pid', 'invalid')).success).toBe(false);
  });

  it('answers with an empty payload, or says the group is gone or still held', () => {
    expect(ERROR_CODES).toEqual(expect.arrayContaining(['process_not_found', 'process_held']));
    expect(dispatcherMessageSchema.parse(fixture('result.process.end'))).toMatchObject({ ok: true, payload: {} });
    expect(dispatcherMessageSchema.parse(fixture('result.process.end.process-held'))).toMatchObject({
      ok: false,
      error: { code: 'process_held' },
    });
    expect(dispatcherMessageSchema.parse(fixture('result.process.end.process-not-found'))).toMatchObject({
      ok: false,
      error: { code: 'process_not_found' },
    });
  });
});
