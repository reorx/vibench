import { it, expect } from '@vibench/test-kit';
import { nativeBlocks, segment, inspectToolCopy } from '../src/inspect.ts';

it('never exposes internal Codex envelopes from replica previews, including a clipped envelope', () => {
  const input = {
    type: 'mcpToolCall',
    id: 'a',
    server: 'service',
    tool: 'read',
    arguments: { id: 7 },
    private: 'SECRET',
  };
  const text = JSON.stringify({ ...input, result: { content: [{ type: 'text', text: 'ok' }], headers: 'SECRET' } });
  const safe = inspectToolCopy(input, { text, truncated: false }, 'a');
  expect(safe.output).toBe('ok');
  expect(JSON.stringify(safe)).not.toContain('SECRET');
  expect(inspectToolCopy(input, { text: text.slice(0, -2), truncated: true }, 'a').output).toContain('省略');
});

it('preserves line breaks in a single text return and suppresses private SDK content', () => {
  const result = (content: unknown[]) =>
    nativeBlocks({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content }] } })[0]!;
  expect(result([{ type: 'text', text: '  first\n第二行  ' }]).text).toBe('  first\n第二行  ');
  expect(result([{ type: 'private', payload: 'SENTINEL' }]).text).not.toContain('SENTINEL');
});

it('reads what Pi said, called and got', () => {
  const said = nativeBlocks({
    type: 'message_end',
    message: {
      content: [
        { type: 'text', text: ' hi ' },
        { type: 'toolCall', id: 'a', name: 'bash', arguments: { command: 'ls', env: { x: 'SECRET' } } },
      ],
    },
  });
  expect(said).toMatchObject([
    { kind: 'text', text: ' hi ' },
    { kind: 'call', toolId: 'a', tool: 'bash' },
  ]);
  expect(JSON.stringify(said)).not.toContain('SECRET');
  expect(
    nativeBlocks({
      type: 'tool_execution_end',
      toolCallId: 'a',
      toolName: 'bash',
      isError: true,
      content: [{ type: 'text', text: 'a\nb' }],
    }),
  ).toMatchObject([{ kind: 'result', text: 'a\nb', toolId: 'a', tool: 'bash', failed: true, omitted: false }]);
  expect(nativeBlocks({ type: 'compaction_start', reason: 'manual' })).toMatchObject([{ kind: 'compact' }]);
  // A request that failed has no words but its error's.
  const failed = { content: [], stopReason: 'error', errorMessage: '401: no' };
  expect(nativeBlocks({ type: 'message_end', message: failed })).toMatchObject([{ kind: 'event', text: '401: no' }]);
});

it('keeps block order and explicit ids, drops private fields and unknown events', () => {
  const rows = nativeBlocks({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: ' hi ' },
        { type: 'tool_use', name: 'read', id: 'a', input: { id: 'T9', env: { x: 'SECRET' } } },
        { type: 'thinking', thinking: 'SECRET' },
      ],
    },
  });
  expect(rows.map((r) => r.kind)).toEqual(['text', 'call']);
  expect(JSON.stringify(rows)).not.toContain('SECRET');
  expect(
    nativeBlocks({
      method: 'item/completed',
      params: { item: { id: 'a', type: 'commandExecution', aggregatedOutput: 'done', headers: 'SECRET' } },
    })[0],
  ).toMatchObject({ kind: 'result', toolId: 'a', text: 'done' });
  expect(
    nativeBlocks({
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'b',
          name: 'run',
          rawInput: {},
          status: 'completed',
          rawOutput: 'ok',
        },
      },
    }).map((r) => r.kind),
  ).toEqual(['call', 'result']);
  expect(JSON.stringify(nativeBlocks({ method: 'private', params: { token: 'SECRET' } }))).not.toContain('SECRET');
});
it('reassembles every retained code point (seed 74)', () => {
  let n = 74;
  const s = Array.from(
    { length: 10000 },
    () => ['中文', '🙂', '\n', '\\', ' '][(n = (n * 16807) % 2147483647) % 5],
  ).join('');
  let out = '';
  while (out.length < s.length) {
    const part = segment(s, out.length, 51);
    expect(part.isWellFormed()).toBe(true);
    out += part;
  }
  expect(out).toBe(s);
});
