import { displayArgs } from '../src/composer/call-args.ts';
import { describe, expect, it, vi } from '@vibench/test-kit';
import { crdDecisions } from '../src/schema.ts';
import { insertEntry } from '../src/store.ts';
import type { Sent } from './support/scripted-router.ts';
import { broken, leaky, probe } from './support/tools.ts';
import { type Scripted, scripted, type WorldOptions } from './support/world.ts';

// Step 6 of kb/plans/coordinator/coordinator-loop.md「实施步骤」: the tool table and callTool (the caller
// checked, the seq taken first, the arguments checked, the handler in a savepoint, reads keeping only
// what they returned), the Status and the Decisions, the five tools, and their JSON Schemas. On the
// scripted Router (spec case 16).

/** A coordinator whose first batch went to the scripted Router: an attempt is open. */
async function processing(options: WorldOptions = {}) {
  const w = await scripted({ tools: [probe, leaky, broken], ...options });
  const id = w.create();
  w.say(id, 'hello');
  await w.settle();
  const sent = w.router.unplayed()[0]!;
  return { w, id, sent };
}

const calls = (w: Scripted, id: string) => w.thread(id).filter((entry) => entry.kind === 'router.call');
const lastCall = (w: Scripted, id: string) => calls(w, id).at(-1)!;

const FULL = { goal: 'a shop', summary: 'nothing yet', next: 'the cart', title: 'Shop' };

async function written(w: Scripted, sent: Sent) {
  expect(w.call(sent, 'write_status', FULL)).toMatchObject({ ok: true });
}

describe('callTool: the caller', () => {
  it('a replaced session is turned away: no entry, no look', async () => {
    const { w, id, sent } = await processing();
    w.router.play();
    await w.settle();
    w.router.unusable.add(sent.sessionId);
    w.say(id, 'again');
    await w.settle();
    expect(w.routerSessions(id)).toHaveLength(2);
    const before = w.thread(id).length;
    const transaction = vi.spyOn(w.db, 'transaction');
    expect(w.call(sent, 'probe')).toEqual({ ok: false, reason: expect.stringContaining('replaced') });
    await w.settle();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(w.thread(id)).toHaveLength(before);
  });

  it('an ended or unknown coordinator is turned away with no entry', async () => {
    const { w, id, sent } = await processing();
    const before = w.thread(id).length;
    expect(w.call({ ...sent, coordinatorId: 'crd_404' }, 'probe')).toEqual({ ok: false, reason: expect.any(String) });
    w.client.prepare("UPDATE crd_coordinators SET status = 'ended' WHERE id = ?").run(id);
    expect(w.call(sent, 'probe')).toEqual({ ok: false, reason: expect.any(String) });
    expect(w.thread(id)).toHaveLength(before);
  });
});

describe('callTool: what is recorded', () => {
  it('a call is one router.call under the open attempt, with the result', async () => {
    const { w, id, sent } = await processing();
    expect(w.call(sent, 'probe', { n: 1 })).toEqual({ ok: true, text: 'probed' });
    expect(lastCall(w, id)).toMatchObject({
      seq: 2,
      byBatch: 1,
      byAttempt: 1,
      sessionId: sent.sessionId,
      turn: 1,
      rejected: false,
      content: { tool: 'probe', args: { n: 1 }, result: 'probed' },
    });
  });

  it('wrong arguments: the call is on the Thread, rejected, with why, the arguments as given', async () => {
    const { w, id, sent } = await processing();
    const result = w.call(sent, 'record_decision', { chose: 42 });
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/chose|why/) });
    expect(lastCall(w, id)).toMatchObject({
      rejected: true,
      content: { tool: 'record_decision', args: { chose: 42 }, rejection: expect.stringMatching(/chose|why/) },
    });
    expect(w.db.select().from(crdDecisions).all()).toEqual([]);
  });

  it('no such tool: rejected the same way', async () => {
    const { w, id, sent } = await processing();
    expect(w.call(sent, 'fly')).toEqual({ ok: false, reason: expect.stringContaining('fly') });
    expect(lastCall(w, id)).toMatchObject({ rejected: true, content: { tool: 'fly' } });
  });

  it('a handler that wrote and then refused: nothing it wrote stays, the seq goes on with no gap', async () => {
    const { w, id, sent } = await processing();
    expect(w.call(sent, 'leaky')).toEqual({ ok: false, reason: 'no, after all' });
    expect(w.coordinator(id).goal).toBeNull();
    expect(w.thread(id).map((entry) => entry.seq)).toEqual([1, 2]);
    expect(lastCall(w, id)).toMatchObject({ rejected: true, content: { rejection: 'no, after all' } });
    w.call(sent, 'probe');
    expect(w.thread(id).map((entry) => entry.seq)).toEqual([1, 2, 3]);
  });

  it('a handler that breaks: rejected, logged, nothing of it stays', async () => {
    const { w, id, sent } = await processing();
    expect(w.call(sent, 'broken')).toEqual({ ok: false, reason: expect.stringContaining('cannot read properties') });
    expect(lastCall(w, id)).toMatchObject({ rejected: true });
    expect(w.logs).toContainEqual(
      expect.objectContaining({ level: 'error', fields: expect.objectContaining({ tool: 'broken' }) }),
    );
  });

  it('a call with no attempt open (a stray turn) belongs to no batch', async () => {
    const { w, id, sent } = await processing();
    w.router.play();
    await w.settle();
    w.call(sent, 'probe');
    expect(lastCall(w, id)).toMatchObject({ byBatch: null, byAttempt: null });
  });
});

describe('write_status', () => {
  it('the first time: the three parts and the title, all of them', async () => {
    const { w, id, sent } = await processing();
    const result = w.call(sent, 'write_status', { goal: 'a shop', summary: 'nothing yet' });
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/next/) });
    expect(w.call(sent, 'write_status', { goal: 'a shop', summary: 's', next: 'n' })).toMatchObject({ ok: false });
    await written(w, sent);
    expect(w.coordinator(id)).toMatchObject({
      goal: 'a shop',
      summary: 'nothing yet',
      next: 'the cart',
      title: 'Shop',
      titleSetBy: 'router',
      statusUpdatedAt: '2026-12-01T10:00:00.000Z',
    });
  });

  it('the first time, the user has named it: the title is not used, and the result says so', async () => {
    const { w, id, sent } = await processing();
    w.client.prepare("UPDATE crd_coordinators SET title = 'Mine', title_set_by = 'user'").run();
    const result = w.call(sent, 'write_status', FULL);
    expect(result).toMatchObject({ ok: true, text: expect.stringMatching(/title/i) });
    expect(w.coordinator(id)).toMatchObject({ title: 'Mine', titleSetBy: 'user', goal: 'a shop' });
  });

  it('later: the parts given change, the others stay; none given, or a title, is rejected', async () => {
    const { w, id, sent } = await processing();
    await written(w, sent);
    w.clock.advance(1000);
    expect(w.call(sent, 'write_status', { next: 'payments' })).toMatchObject({ ok: true });
    expect(w.coordinator(id)).toMatchObject({ goal: 'a shop', summary: 'nothing yet', next: 'payments' });
    expect(w.coordinator(id).statusUpdatedAt).toBe('2026-12-01T10:00:01.000Z');
    expect(w.call(sent, 'write_status', {})).toMatchObject({ ok: false });
    expect(w.call(sent, 'write_status', { next: 'x', title: 'Other' })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/title/i),
    });
    expect(w.coordinator(id)).toMatchObject({ title: 'Shop', next: 'payments' });
    expect(calls(w, id).map((call) => call.rejected)).toEqual([false, false, true, true]);
  });
});

describe('record_decision', () => {
  it("records D1 as the user's, made by this call, and returns its id", async () => {
    const { w, id, sent } = await processing();
    expect(w.call(sent, 'record_decision', { chose: 'Stripe', why: 'they use it', links: ['E:1'] })).toEqual({
      ok: true,
      text: expect.stringContaining('D1'),
    });
    expect(w.db.select().from(crdDecisions).all()).toEqual([
      expect.objectContaining({
        coordinatorId: id,
        n: 1,
        chose: 'Stripe',
        by: 'user',
        links: ['E:1'],
        createdEntry: 2,
      }),
    ]);
    expect(lastCall(w, id)).toMatchObject({ links: ['D1'] });
    expect(w.call(sent, 'record_decision', { chose: 'B', why: 'c' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('D2'),
    });
  });

  it('links that do not exist are rejected', async () => {
    const { w, sent } = await processing();
    expect(w.call(sent, 'record_decision', { chose: 'a', why: 'b', links: ['E:99', 'D7'] })).toEqual({
      ok: false,
      reason: expect.stringMatching(/E:99.*D7|D7.*E:99/),
    });
    expect(w.db.select().from(crdDecisions).all()).toEqual([]);
  });
});

describe('the reads', () => {
  it('read_status: the three parts, the recent Decisions and entries; the call keeps only what it returned', async () => {
    const { w, id, sent } = await processing();
    await written(w, sent);
    w.call(sent, 'record_decision', { chose: 'Stripe', why: 'they use it' });
    const result = w.call(sent, 'read_status');
    expect(result).toMatchObject({ ok: true });
    const text = (result as { text: string }).text;
    for (const part of ['a shop', 'nothing yet', 'the cart', 'Shop', 'D1', 'Stripe', '1 USER:', 'hello'])
      expect(text).toContain(part);
    expect(lastCall(w, id)).toMatchObject({
      content: { tool: 'read_status', args: {}, returned: expect.arrayContaining(['D1', 'E:1']) },
    });
    expect(lastCall(w, id).content).not.toHaveProperty('result');
  });

  it('list: Decisions, entries (before, limit), one line each', async () => {
    const { w, id, sent } = await processing();
    for (const n of [1, 2, 3]) w.call(sent, 'record_decision', { chose: `choice ${n}. More words.`, why: 'w' });
    const decisions = w.call(sent, 'list', { what: 'decisions' }) as { ok: true; text: string };
    expect(decisions.text.split('\n').filter((line) => /^D\d/.test(line))).toEqual([
      expect.stringContaining('choice 1.'),
      expect.stringContaining('choice 2.'),
      expect.stringContaining('choice 3.'),
    ]);
    expect(decisions.text).not.toContain('More words');
    const entries = w.call(sent, 'list', { what: 'entries', before: 'E:4', limit: 2 }) as { ok: true; text: string };
    expect(
      entries.text
        .split('\n')
        .filter((line) => /^\d/.test(line))
        .map((line) => line.split(' ')[0]),
    ).toEqual(['2', '3']);
    expect(lastCall(w, id).content).toMatchObject({ returned: ['E:2', 'E:3'] });
    expect(w.call(sent, 'list', { what: 'unknown' })).toMatchObject({ ok: false });
  });

  it('read_status and list show the entries before the call itself, not the call being made', async () => {
    const { w, sent } = await processing();
    const status = w.call(sent, 'read_status') as { ok: true; text: string };
    expect(status.text).toContain('1 USER:');
    expect(status.text).not.toContain('\n2 ');
    const entries = w.call(sent, 'list', { what: 'entries' }) as { ok: true; text: string };
    expect(
      entries.text
        .split('\n')
        .slice(1)
        .map((line) => line.split(' ')[0]),
    ).toEqual(['1', '2']);
  });

  it("a call's line: the tool, its arguments and what it gave, or that it was turned away; not cut at a sentence", async () => {
    const { w, sent } = await processing();
    w.call(sent, 'record_decision', { chose: 'Stripe. The user said so.', why: 'they use it' });
    w.call(sent, 'record_decision', { chose: 42 });
    const entries = w.call(sent, 'list', { what: 'entries' }) as { ok: true; text: string };
    const [decided, refused] = entries.text.split('\n').slice(2);
    expect(decided).toBe('2 record_decision({"chose":"Stripe. The user said so.","why":"they use it"}) → D1');
    expect(refused).toBe('3 record_decision({"chose":42}) rejected');
    w.call(sent, 'write_status', { ...FULL, summary: 'x'.repeat(400) });
    const long = (w.call(sent, 'list', { what: 'entries', limit: 1 }) as { ok: true; text: string }).text.split(
      '\n',
    )[1]!;
    expect(Array.from(long.slice(long.indexOf(' ') + 1))).toHaveLength(160);
    expect(long.endsWith('…')).toBe(true);
  });

  it('read an entry: all its fields; the call keeps the arguments and the id, not the entry again', async () => {
    const { w, id, sent } = await processing();
    const result = w.call(sent, 'read', { id: 'E:1' }) as { ok: true; text: string };
    expect(result.text).toContain('hello');
    expect(result.text).toContain('user.message');
    expect(lastCall(w, id)).toMatchObject({
      content: { tool: 'read', args: { id: 'E:1' }, returned: ['E:1'] },
      links: ['E:1'],
    });
    expect(JSON.stringify(lastCall(w, id).content)).not.toContain('hello');
  });

  it('read a Decision; one that is not there is rejected', async () => {
    const { w, sent } = await processing();
    w.call(sent, 'record_decision', { chose: 'Stripe', why: 'they use it', links: ['E:1'] });
    const result = w.call(sent, 'read', { id: 'D1' }) as { ok: true; text: string };
    for (const part of ['Stripe', 'they use it', 'E:1']) expect(result.text).toContain(part);
    expect(w.call(sent, 'read', { id: 'D9' })).toMatchObject({ ok: false, reason: expect.stringContaining('D9') });
    expect(w.call(sent, 'read', { id: 'E:99' })).toMatchObject({ ok: false });
    expect(w.call(sent, 'read', { id: 'x' })).toMatchObject({ ok: false });
  });

  it("read cuts a long content the way a batch does (spec case 17), but never the user's words", async () => {
    const { w, id, sent } = await processing({ truncateLimit: 40 });
    const why = 'w'.repeat(100);
    w.call(sent, 'record_decision', { chose: 'long', why });
    const decision = (w.call(sent, 'read', { id: 'D1' }) as { text: string }).text;
    expect(decision).not.toContain(why);
    expect(decision).toContain('w'.repeat(10));
    expect(decision).toMatch(/60/);
    const words = 'u'.repeat(100);
    w.say(id, words);
    const said = (w.call(sent, 'read', { id: `E:${w.thread(id).at(-1)!.seq}` }) as { text: string }).text;
    expect(said).toContain(words);
  });
});

describe('the tools as the Router sees them', () => {
  it('each has a description and a JSON Schema both harnesses take', async () => {
    const { w } = await processing();
    const tools = w.coordinators.routerTools();
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['list', 'read', 'read_status', 'record_decision', 'write_status']),
    );
    for (const tool of tools) {
      expect(tool.description).not.toBe('');
      const schema = tool.inputSchema;
      expect(schema.type).toBe('object');
      expect(schema).not.toHaveProperty('$schema');
      expect(schema).not.toHaveProperty('anyOf');
      expect(schema).not.toHaveProperty('oneOf');
      expect(JSON.stringify(schema)).not.toContain('$ref');
      // Optional is "may be left out", never "may be null".
      expect(JSON.stringify(schema)).not.toContain('"null"');
      // This command's usage and examples belong exclusively to the marked user batch.
      for (const [name, property] of Object.entries(
        (schema.properties ?? {}) as Record<string, { description?: string }>,
      ))
        if (tool.name === 'broadcast_models') expect(property.description).toBeUndefined();
        else expect(property.description, `${tool.name}.${name}`).toEqual(expect.any(String));
    }
    const write = tools.find((tool) => tool.name === 'write_status')!;
    expect(write.inputSchema.required ?? []).toEqual([]);
    const decide = tools.find((tool) => tool.name === 'record_decision')!;
    expect(decide.inputSchema.required).toEqual(['chose', 'why']);
  });
});

describe('the seq of a call is taken before anything its handler writes', () => {
  it('the router.call is before the entry the handler wrote', async () => {
    const writer = {
      ...probe,
      name: 'writer',
      handler: (tx: Parameters<typeof probe.handler>[0], context: Parameters<typeof probe.handler>[1]) => {
        insertEntry(tx, context.caller.coordinatorId, {
          at: 't',
          kind: 'system.event',
          from: 'system',
          to: null,
          expects: null,
          links: [],
          content: { by: context.seq },
          byBatch: null,
          byAttempt: null,
          sessionId: null,
          turn: null,
          source: null,
        });
        return { text: 'ok' };
      },
    };
    const w2 = await scripted({ tools: [writer] });
    const id2 = w2.create();
    w2.say(id2, 'hello');
    await w2.settle();
    w2.call(w2.router.unplayed()[0]!, 'writer');
    expect(w2.thread(id2).map((entry) => [entry.seq, entry.kind])).toEqual([
      [1, 'user.message'],
      [2, 'router.call'],
      [3, 'system.event'],
    ]);
    expect(w2.thread(id2)[2]!.content).toEqual({ by: 2 });
  });
});

it('translates only the entry arguments of historical calls for display', () => {
  const args = { id: '#1', before: '#2', approval_entry: '#3', links: ['#4', 'D1', '#01'], note: '#5' };
  expect(displayArgs('read', args)).toEqual({ ...args, id: 'E:1' });
  expect(displayArgs('list', args)).toEqual({ ...args, before: 'E:2' });
  expect(displayArgs('set_task_status', args)).toEqual({ ...args, approval_entry: 'E:3' });
  expect(displayArgs('record_decision', args)).toEqual({ ...args, links: ['E:4', 'D1', '#01'] });
  expect(displayArgs('open_flag', args)).toEqual(args);
  expect(args.links).toEqual(['#4', 'D1', '#01']);
});

for (const outcome of ['ok', 'throw', 'reject', 'fill', 'rollback']) {
  it('host callbacks follow the outer commit: ' + outcome, async () => {
    const seen: string[] = [];
    const { w, id, sent } = await processing({
      hostTools: [
        {
          for: 'all',
          tool: {
            ...probe,
            handler(_, { afterCommit, coordinator }) {
              afterCommit(() => {
                throw Error('publish failed');
              });
              afterCommit(() => seen.push(coordinator.id));
              if (outcome === 'throw') throw Error('handler failed');
              if (outcome === 'reject') return { committedRefusal: { kind: 'worker_not_working' } };
              return { text: 'done' };
            },
          },
        },
      ],
    });
    const call = () => w.call(sent, 'probe');
    if (outcome === 'fill' || outcome === 'rollback') {
      if (outcome === 'fill') {
        w.client.exec(
          "CREATE TRIGGER fail_fill BEFORE UPDATE ON crd_entries BEGIN SELECT RAISE(ABORT, 'fill failed'); END",
        );
      } else {
        w.client.exec(`PRAGMA foreign_keys = ON;
          CREATE TABLE pending (id TEXT REFERENCES crd_coordinators(id) DEFERRABLE INITIALLY DEFERRED);
          CREATE TRIGGER fail_commit AFTER UPDATE ON crd_entries BEGIN INSERT INTO pending VALUES ('missing'); END;`);
      }
      expect(call).toThrow();
      expect(calls(w, id)).toHaveLength(0);
    } else {
      expect(call().ok).toBe(outcome === 'ok');
      if (outcome === 'ok') expect(JSON.stringify(w.logs)).toContain('publish failed');
    }
    expect(seen).toEqual(outcome === 'ok' ? [id] : []);
  });
}
