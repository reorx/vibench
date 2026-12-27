import type { DatabaseSync } from 'node:sqlite';
import fc from 'fast-check';
import { describe, expect, it } from '@vibench/test-kit';
import { asMeta } from '../src/device/schema.ts';
import { OWN_TABLES } from '../src/schema.ts';
import { createStepClearing } from '../src/step-details.ts';
import type { FixtureName } from './support/fixtures.ts';
import { upgradedDeviceDb } from './support/db.ts';
import { rig, type Rig } from './support/host.ts';
import { play } from './support/play.ts';

// The triggers of the device store (sessions-on-device.md D12, step 5): whatever the package writes, a copy
// overwritten row by row from what as_changes lists ends up as the device's as_sessions and as_items. The copy
// here is the simplest one there can be: the rows by key in memory. The pushes are the step 6 sync's in their
// plainest form: the rows changed since the acknowledged number, read as they are now; an acknowledgement
// moves the number and drops the changes up to it.

const FIXTURES: FixtureName[] = [
  'claude-idle',
  'claude-mid-turn',
  'claude-two-at-once',
  'claude-error',
  'claude-interrupt-tool',
  'claude-interrupt-early',
  'claude-background',
  'claude-task-outputs',
  'claude-replies',
  'claude-resume-lost-task',
  'codex-turns',
  'agy-tools',
  'agy-background',
  'pi-tools',
  'pi-compact',
  'codex-interrupt',
  'codex-no-phase',
];

type Row = Record<string, unknown>;

/** How a push goes: landed and acknowledged; landed, its acknowledgement lost; only its first rows landed; lost. */
type Outcome = 'acked' | 'ack_lost' | 'partial' | 'lost';

class Copy {
  readonly sessions = new Map<string, Row>();
  readonly items = new Map<string, Row>();

  private readonly client: DatabaseSync;

  constructor(client: DatabaseSync) {
    this.client = client;
  }

  /** Pushes each session's rows changed since its acknowledged number. */
  push(outcome: Outcome): void {
    const syncs = this.client.prepare('SELECT session_id, change_seq, acked_seq FROM as_sync').all() as {
      session_id: string;
      change_seq: number;
      acked_seq: number;
    }[];
    for (const sync of syncs) this.pushSession(sync.session_id, sync.change_seq, sync.acked_seq, outcome);
  }

  private pushSession(sessionId: string, target: number, acked: number, outcome: Outcome): void {
    const changed = this.client
      .prepare('SELECT item_id FROM as_changes WHERE session_id = ? AND rev > ? ORDER BY item_id')
      .all(sessionId, acked) as { item_id: number }[];
    // Read now, as the device reads them: what the server gets is the row as it is when the batch goes.
    const rows = changed.map(({ item_id }) =>
      item_id === 0
        ? {
            key: sessionId,
            row: this.client.prepare('SELECT * FROM as_sessions WHERE id = ?').get(sessionId) as Row,
            session: true,
          }
        : {
            key: `${sessionId}/${item_id}`,
            row: this.client.prepare('SELECT * FROM as_items WHERE id = ?').get(item_id) as Row,
            session: false,
          },
    );
    if (outcome === 'lost') return;
    // Items in order of their number, the session's row last (with the last frame).
    const ordered = [...rows.filter((row) => !row.session), ...rows.filter((row) => row.session)];
    const landed = outcome === 'partial' ? ordered.slice(0, Math.floor(ordered.length / 2)) : ordered;
    for (const { key, row, session } of landed) (session ? this.sessions : this.items).set(key, { ...row });
    if (outcome !== 'acked') return;
    this.client.prepare('UPDATE as_sync SET acked_seq = ? WHERE session_id = ?').run(target, sessionId);
    this.client.prepare('DELETE FROM as_changes WHERE session_id = ? AND rev <= ?').run(sessionId, target);
  }

  /** Pushes until nothing is left to push. */
  drain(): void {
    this.push('acked');
    expect(this.client.prepare('SELECT count(*) AS n FROM as_changes').get()).toEqual({ n: 0 });
  }

  expectSameAsDevice(): void {
    const sessions = this.client.prepare('SELECT * FROM as_sessions ORDER BY id').all() as Row[];
    const items = this.client.prepare('SELECT * FROM as_items ORDER BY session_id, id').all() as Row[];
    expect([...this.sessions.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)))).toEqual(sessions);
    expect(
      [...this.items.values()].sort(
        (a, b) => String(a.session_id).localeCompare(String(b.session_id)) || Number(a.id) - Number(b.id),
      ),
    ).toEqual(items);
  }
}

/** Plays the recording, calling between(step) before each step; then lets the package's late work run. */
async function replay(r: Rig, name: FixtureName, between: (step: number) => void): Promise<void> {
  await play(r, name, {
    until: (step) => {
      between(step);
      return false;
    },
  });
  await r.settle();
  await r.tick(10_000);
}

describe('a copy overwritten from as_changes', () => {
  it.each(FIXTURES)('%s: pushed after every step, the copy is the device’s as_sessions and as_items', async (name) => {
    const r = await rig();
    const copy = new Copy(r.client);
    await replay(r, name, () => copy.push('acked'));
    copy.drain();
    copy.expectSameAsDevice();
    expect((r.client.prepare('SELECT count(*) AS n FROM as_items').get() as { n: number }).n).toBeGreaterThan(0);
  });

  it.each(FIXTURES)('%s: pushed only at the end, the same', async (name) => {
    const r = await rig();
    const copy = new Copy(r.client);
    await replay(r, name, () => {});
    copy.drain();
    copy.expectSameAsDevice();
  });

  it.each(FIXTURES)(
    '%s: pushes broken anywhere (lost, acknowledgement lost, half landed), pushed again from the acknowledged number: the same in the end (fixed seed)',
    async (name) => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.constantFrom<Outcome | 'none'>('none', 'acked', 'ack_lost', 'partial', 'lost'), {
            minLength: 1,
            maxLength: 80,
          }),
          async (plan) => {
            const r = await rig();
            const copy = new Copy(r.client);
            await replay(r, name, (step) => {
              const outcome = plan[step % plan.length]!;
              if (outcome !== 'none') copy.push(outcome);
            });
            copy.drain();
            copy.expectSameAsDevice();
          },
        ),
        { seed: 20261209, numRuns: 12 },
      );
    },
  );
});

// The clearing of old steps (step-details.ts) deletes rows and writes them again under their numbers: as_changes lists
// them like any other write.
describe('a copy overwritten from as_changes, once the old steps are cleared', () => {
  it.each(FIXTURES)('%s: the pushes broken between the batches, the same in the end', async (name) => {
    const r = await rig();
    const copy = new Copy(r.client);
    await replay(r, name, () => {});
    copy.push('acked');
    r.client.exec("UPDATE as_sessions SET status = 'ended', ended_at = updated_at");
    const clear = createStepClearing({
      db: r.db,
      tables: OWN_TABLES,
      meta: asMeta,
      log: { info() {}, warn() {}, error() {} },
      batch: { sessions: 2, steps: 1, bytes: 1 },
    });
    const later = (days: number) => new Date(r.clock.now().getTime() + days * 24 * 60 * 60_000);
    clear(later(0), 7);
    const outcomes: Outcome[] = ['lost', 'partial', 'ack_lost', 'acked'];
    let batches = 0;
    while (clear(later(8), 7)) {
      copy.push(outcomes[batches % outcomes.length]!);
      expect(++batches).toBeLessThan(500);
    }
    copy.drain();
    copy.expectSameAsDevice();
    const steps = [...copy.items.values()].filter((item) => item.kind === 'tool_call');
    expect(steps.every((item) => item.detail === '{"cleared":true}')).toBe(true);
    if (name === 'claude-background') expect(steps.length).toBeGreaterThan(0);
  });
});

// A store of the fifth period, migrated to the sixth (its rows from before are in it): the same copy rule holds.
describe('a copy overwritten from as_changes, on a store migrated from the fifth period', () => {
  it.each(FIXTURES)('%s: pushed after every step, the copy is the device’s rows, the old session’s too', async (name) => {
    const r = await rig({ store: upgradedDeviceDb() });
    const copy = new Copy(r.client);
    await replay(r, name, () => copy.push('acked'));
    copy.drain();
    copy.expectSameAsDevice();
    expect(copy.sessions.get('as_old')).toMatchObject({ cwd: '/tmp/old', policy: '{"afterHalt":"resume","tasks":null}' });
  });
});
