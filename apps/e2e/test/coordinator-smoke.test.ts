import { smokeChoice } from '../src/coordinator-smoke/model.ts';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import type { Item } from '../../../packages/http/src/sessions.ts';
import { readPages, runSmoke, SmokeFailure, waitForEvidence } from '../src/coordinator-smoke/run.ts';
import {
  batchBody,
  assertPrivate,
  assertAttemptOrder,
  onlyInterruptionReferences,
  reminderEvent,
  routerQuietSince,
} from '../src/coordinator-smoke/evidence.ts';

describe('Coordinator smoke evidence', () => {
  it('extracts an E: reference even when the user mentions the same Issue number', () => {
    const text =
      'Brief\nBatch sent at noon. One entry of the Thread, each between <entry-abc> tags.\n\n' +
      '<entry-abc id="E:129" kind="user.message" from="user">\nSee #129\n</entry-abc>';
    expect(batchBody(text, 129, 'user.message')).toBe('See #129');
  });

  it('reads all pages and rereads delivery from the first page on the next observation', async () => {
    let delivery = 'pending';
    const read = vi.fn(async (after: number) => ({
      rows: after === 0 ? [{ id: 1, delivery }] : [{ id: 2, delivery: 'delivered' }],
      more: after === 0,
    }));
    const all = () => readPages(read, (row) => row.id);
    expect((await all())[0]?.delivery).toBe('pending');
    delivery = 'delivered';
    expect(await all()).toEqual([
      { id: 1, delivery },
      { id: 2, delivery },
    ]);
    expect(read.mock.calls).toEqual([[0], [1], [0], [1]]);
  });

  it('uses a clock to stop polling at the deadline', async () => {
    let now = 0;
    const read = vi.fn(async () => undefined);
    await expect(
      waitForEvidence('not delivered', 2500, read, {
        now: () => now,
        pause: async (ms) => {
          now += ms;
        },
      }),
    ).rejects.toMatchObject({ kind: 'unverified', message: 'not delivered' });
    expect(now).toBe(2500);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('checks saved Router inputs and full tool results in each session', async () => {
    const item = (sessionId: string, id: number, rest: object) => ({ sessionId, id, ...rest }) as Item;
    const items = {
      older: [
        item('older', 1, { kind: 'user_message', text: 'secret' }),
        item('older', 2, { kind: 'tool_call', state: 'done' }),
      ],
      newer: [item('newer', 1, { kind: 'user_message', text: 'public question', delivery: 'delivered' })],
    };
    await expect(
      assertPrivate('secret', { older: 1 }, items, async () => ({
        result: { text: 'private secret', truncated: false },
      })),
    ).rejects.toMatchObject({ kind: 'product', message: expect.stringContaining('older/2') });
    items.newer.push(item('newer', 2, { kind: 'user_message', text: 'private secret', delivery: 'delivered' }));
    await expect(
      assertPrivate('secret', { older: 1 }, items, async () => ({ result: { text: 'public', truncated: false } })),
    ).rejects.toMatchObject({ kind: 'product', message: expect.stringContaining('newer/2') });
    items.newer.pop();
    await expect(
      assertPrivate('secret', { older: 1 }, items, async () => ({ result: { text: 'public', truncated: false } })),
    ).resolves.toBeUndefined();
    await expect(
      assertPrivate('secret', { older: 1 }, items, async () => ({ result: { text: 'partial', truncated: true } })),
    ).rejects.toMatchObject({ kind: 'unverified' });
  });

  it('checks every new attempt, including older blocks updated after the baseline', () => {
    const at = '2026-12-11T12:00:05.000Z';
    const baseline = [{ block: { n: 1 }, attempts: [{ n: 1, startedAt: at }] }];
    const block = { block: { n: 2 }, attempts: [{ n: 1, startedAt: at }] };
    expect(() => assertAttemptOrder(baseline, [...baseline, block], 2, at)).not.toThrow();
    const updated = [{ block: { n: 1 }, attempts: [...baseline[0]!.attempts, { n: 2, startedAt: at }] }, block];
    expect(() => assertAttemptOrder(baseline, updated, 2, at)).toThrow(/1\/2/);
  });

  it('allows only this interruption’s unsent references before the next mention wakes the Router', () => {
    const allowed = [16, 17, 18];
    const placement = { inBatch: null, byBatch: null, byAttempt: null, held: null, heldDetail: null };
    const entries = allowed.map((seq) => ({ seq, placement, expects: 'info' }));
    expect(onlyInterruptionReferences(entries, 3, allowed)).toBe(true);
    expect(onlyInterruptionReferences(entries, 2, allowed)).toBe(false);
    expect(onlyInterruptionReferences([...entries, { seq: 19, placement, expects: 'info' }], 4, allowed)).toBe(false);
    expect(
      onlyInterruptionReferences([...entries.slice(0, 2), { seq: 18, placement, expects: 'act' }], 3, allowed),
    ).toBe(false);
  });

  it('checks reminder ID, uniqueness and the server timestamp', () => {
    const dueAt = '2026-12-11T12:03:00.000Z';
    const event = (id: string, at = dueAt) =>
      ({
        kind: 'system.event',
        seq: 12,
        at,
        content: { event: 'reminder_due', reminders: [{ id, dueAt, text: 'marker' }] },
      }) as const;
    expect(reminderEvent([event('R2')], { id: 'R1', dueAt, text: 'marker' })).toBeUndefined();
    const matching = event('R1');
    expect(reminderEvent([matching], { id: 'R1', dueAt, text: 'marker' })).toBe(matching);
    expect(() => reminderEvent([matching, matching], { id: 'R1', dueAt, text: 'marker' })).toThrow(/2/);
    expect(() => reminderEvent([event('R1', '2026-12-11T12:02:59.000Z')], { id: 'R1', dueAt, text: 'marker' })).toThrow(
      /提前/,
    );
  });

  it('waits for the Router session to settle after turn end before asking to switch', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE as_replica_sessions (
          id TEXT PRIMARY KEY, status TEXT, turn_active INTEGER,
          busy_since TEXT, recovering TEXT, quiet_since TEXT
        );
        INSERT INTO as_replica_sessions VALUES ('router', 'running', 0, '2026-12-11T12:00:00.000Z', NULL, NULL);
        INSERT INTO as_replica_sessions VALUES ('worker', 'running', 0, NULL, NULL, '2026-12-11T12:00:01.000Z');
      `);
      expect(routerQuietSince(db, 'router')).toBeUndefined();
      db.exec(
        "UPDATE as_replica_sessions SET quiet_since = '2026-12-11T12:00:02.000Z', busy_since = NULL WHERE id = 'router'",
      );
      expect(routerQuietSince(db, 'router')).toBe('2026-12-11T12:00:02.000Z');
      db.exec("UPDATE as_replica_sessions SET recovering = '{}' WHERE id = 'router'");
      expect(routerQuietSince(db, 'router')).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

describe('Coordinator smoke lifecycle', () => {
  it.each(['model', 'product', 'unverified'] as const)(
    'preserves %s failure and skips dependent steps',
    async (kind) => {
      const cleanup = vi.fn(async () => ({ clean: true }));
      const save = vi.fn();
      const next = vi.fn();
      const report = await runSmoke({
        start: async () => undefined,
        steps: [
          { name: 'passed', run: async () => {} },
          {
            name: 'failed',
            run: async () => {
              throw new SmokeFailure(kind, 'first failure');
            },
          },
          { name: 'dependent', run: next },
        ],
        cleanup,
        save,
        print: () => {},
        now: () => 0,
      });
      expect(report).toMatchObject({
        ok: false,
        steps: [
          { status: 'passed' },
          { status: 'failed', failure: { kind, message: 'first failure' } },
          { status: 'skipped' },
        ],
        cleanup: { clean: true },
      });
      expect(cleanup).toHaveBeenCalledOnce();
      expect(save).toHaveBeenLastCalledWith(report);
      expect(next).not.toHaveBeenCalled();
    },
  );

  it('cleans up after partial startup and saves the primary failure even if cleanup fails', async () => {
    const own = {
      down: vi.fn(async () => {
        throw new Error('cleanup failed');
      }),
    };
    const other = { down: vi.fn() };
    const save = vi.fn();
    const report = await runSmoke({
      start: async () => {
        throw new Error('startup failed after spawn');
      },
      steps: [{ name: 'first', run: vi.fn() }],
      cleanup: own.down,
      save,
      print: () => {},
      now: () => 0,
    });
    expect(report).toMatchObject({
      ok: false,
      failure: { message: 'startup failed after spawn' },
      steps: [{ status: 'skipped' }],
      cleanup: { clean: false, error: 'cleanup failed' },
    });
    expect(own.down).toHaveBeenCalledOnce();
    expect(other.down).not.toHaveBeenCalled();
    expect(save).toHaveBeenLastCalledWith(report);
  });
});

it('pins both sessions to the selected smoke model and rejects an unrelated model', () => {
  expect(smokeChoice(undefined)).toEqual({ agent: 'claude', model: 'claude-sonnet-5', effort: 'high' });
  expect(smokeChoice('codex')).toEqual({ agent: 'codex', model: 'gpt-6.2-sol', effort: 'medium' });
  expect(smokeChoice('agy')).toEqual({ agent: 'agy', model: 'gemini-4-neon', effort: 'medium' });
  for (const model of ['gemini-hydrogen:high', 'gemini-4-hydrogen:high']) {
    expect(smokeChoice('agy', model)).toEqual({ agent: 'agy', model: 'gemini-4-hydrogen', effort: 'high' });
    expect(() => smokeChoice('codex', model)).toThrow();
  }
  expect(smokeChoice('pi')).toEqual({ agent: 'pi', model: 'anthropic/claude-sonnet-5-6', effort: 'medium' });
  expect(smokeChoice('pi', 'openai-codex/gpt-6.2-sol:medium')).toEqual({
    agent: 'pi',
    model: 'openai-codex/gpt-6.2-sol',
    effort: 'medium',
  });
  for (const model of ['gpt-6.2-sol:medium', 'openai-codex/gpt-6.2-sol', 'openai-codex/:medium'])
    expect(() => smokeChoice('pi', model)).toThrow();
  expect(() => smokeChoice('agy', 'gemini-hydrogen:medium')).toThrow();
  expect(() => smokeChoice('other')).toThrow();
});
