import { expect, it } from '@vibench/test-kit';
import fc from 'fast-check';
import { storedEvent } from '../src/stored-event.ts';
import { claude, codex, type NativeEvent } from '../src/testing.ts';
import { deviceRows, started, world } from './support/device.ts';

function imagePayload(data: string, text = 'read', extra = {}) {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data } };
  return {
    message: {
      type: 'user',
      parent_tool_use_id: null,
      ...extra,
      message: {
        role: 'user',
        content: [{ type: 'text', text }, image, { type: 'tool_result', tool_use_id: 'tool', content: [image] }],
      },
      tool_use_result: { type: 'image', file: { type: 'image/png', base64: data, dimensions: { width: 12 } } },
    },
  };
}

const diff = (turnId: string, diff: string) => ({
  message: { method: 'turn/diff/updated', params: { threadId: 'thread', turnId, diff } },
});
const message = (payload: Record<string, unknown>): NativeEvent => ({ name: 'session.message', payload });

it('only changes image bytes, once, without mutating the native message', () => {
  fc.assert(
    fc.property(fc.uint8Array(), fc.string(), fc.jsonValue(), (bytes, text, other) => {
      const data = Buffer.from(bytes).toString('base64');
      const input = imagePayload(data, text, { other });
      const summary = { type: 'image/png', bytes: bytes.length };
      const result = storedEvent('claude', input);
      const image = { type: 'image', source: summary };
      expect(result.payload).toEqual({
        message: {
          type: 'user',
          parent_tool_use_id: null,
          other,
          message: {
            role: 'user',
            content: [{ type: 'text', text }, image, { type: 'tool_result', tool_use_id: 'tool', content: [image] }],
          },
          tool_use_result: {
            type: 'image',
            file: { type: 'image/png', bytes: bytes.length, dimensions: { width: 12 } },
          },
        },
      });
      expect(input).toEqual(imagePayload(data, text, { other }));
      expect(storedEvent('claude', result.payload)).toEqual(result);
      expect(storedEvent('agy', input).payload).toBe(input);
      const plain = {
        message: {
          type: 'user',
          message: {
            content: [
              { type: 'text', text },
              { type: 'tool_use', input },
            ],
          },
        },
      };
      for (const agent of ['claude', 'codex', 'agy', 'pi'] as const) expect(storedEvent(agent, plain).payload).toBe(plain);
      const patch = diff('a', text);
      expect(storedEvent('codex', patch)).toEqual({ payload: patch, turnId: 'a' });
      expect(
        storedEvent('codex', { message: { method: 'item/completed', params: { diff: text } } }).turnId,
      ).toBeUndefined();
    }),
    { seed: 7317 },
  );
});

async function replay(agent: 'claude' | 'codex', events: NativeEvent[]) {
  const w = await world();
  w.connect();
  await w.settle();
  await started(w, 'as_test', { options: { agent } });
  w.emit('as_test', events);
  await w.settle();
  const raw = w.store.client.prepare('SELECT seq, payload FROM as_events ORDER BY seq').all();
  return { raw, items: deviceRows(w.store.db, 'as_test').items };
}

it('Claude tool calls and Codex replies produce identical timelines with full or reduced events', async () => {
  const payload = imagePayload('aGVsbG8=');
  const read = (body: Record<string, unknown>) => [
    claude.toolCall('tool', 'Read', { file_path: '/image.png' }),
    message(body),
    claude.text('done'),
    claude.result(),
  ];
  const full = await replay('claude', read(payload));
  expect(JSON.stringify(full.raw)).not.toContain('aGVsbG8=');
  expect(full.items).toEqual((await replay('claude', read(storedEvent('claude', payload).payload))).items);
  const updates = [message(diff('a', 'first')), message(diff('b', 'second')), message(diff('a', 'final'))];
  const stream = [codex.turnStarted(), ...updates, codex.agentMessage('reply', 'final_answer'), codex.turnCompleted()];
  const original = await replay('codex', stream);
  expect(original.raw.map((r) => r.seq)).toEqual([1, 2, 4, 5, 6, 7]);
  // Dropping an ignored notification must not renumber later events.
  const reduced = stream.map((e) => (e === updates[0] ? message({ message: { method: 'ignored' } }) : e));
  expect(original.items).toEqual((await replay('codex', reduced)).items);
});

it('resumes a partial rewrite across a store reopen, with new writes between batches', async () => {
  const messages: string[] = [];
  const w = await world({ log: { info: (line) => messages.push(line), warn() {}, error() {} } });
  w.connect();
  await w.settle();
  await started(w, 'as_a', { options: { agent: 'codex' } });
  await started(w, 'as_b');
  const insert = w.store.client.prepare("INSERT INTO as_events VALUES (?, ?, 'session.message', ?, 'x', NULL)");
  for (let i = 1; i <= 600; i++) {
    insert.run('as_a', i + 20, JSON.stringify(diff('a', String(i))));
    insert.run('as_b', i + 20, JSON.stringify(imagePayload('aGVsbG8=')));
  }
  const remaining = () =>
    (w.store.client.prepare("SELECT count(*) n FROM as_events WHERE instr(payload, 'aGVsbG8=')").get() as { n: number })
      .n;
  await w.tick();
  expect(remaining()).toBeLessThan(600);
  expect(remaining()).toBeGreaterThan(0);
  w.emit('as_b', [claude.text('still running')]);
  await w.settle();
  w.restart(w.copy());
  const first = remaining();
  await w.tick(1000);
  expect(remaining()).toBeLessThan(first);
  for (let i = 0; i < 20; i++) await w.tick(1000);
  w.restart(w.copy());
  await w.tick(1000);
  expect(messages.filter((line) => line.includes('finished reducing'))).toHaveLength(1);
  expect(remaining()).toBe(0);
  expect(w.store.client.prepare("SELECT seq FROM as_events WHERE session_id='as_a' AND seq>20").all()).toEqual([
    { seq: 620 },
  ]);
  expect(JSON.stringify(deviceRows(w.store.db, 'as_b').items)).toContain('still running');
});
