import { expect, it } from 'bun:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { DriverEvent } from '../src/agents/interface.ts';
import { SdkDriver } from '../src/agents/claude/sdk-driver.ts';
import { codexStart } from '../src/agents/codex/context-start.ts';
import { createLogger } from '../src/log.ts';
import { FakeSdk } from './support/fake-sdk.ts';

const summary = {
  categories: [
    { name: 'System prompt', tokens: 11 },
    { id: 'system_tools_deferred', tokens: 14 },
    { id: 'mcp_tools', tokens: 15 },
    { id: 'memory_files', tokens: 40 },
    { name: 'Messages', tokens: 110 },
  ],
  memoryFiles: [{ path: 'a.md', tokens: 40 }],
  mcpTools: [
    { name: 'always', tokens: 15, isLoaded: true },
    { name: 'optional', tokens: 30, isLoaded: false },
  ],
};

it.each(['ok', 'missing', 'failure', 'timeout', 'exit', 'changed'])(
  'Claude context summary %s never holds up the turn',
  async (mode) => {
    const sdk = new FakeSdk();
    const events: DriverEvent[] = [];
    const asked: unknown[] = [];
    const answer = Promise.withResolvers<unknown>();
    const timeout = Promise.withResolvers<void>();
    let delay = 0;
    const driver = new SdkDriver(
      () => process.execPath,
      createLogger('error'),
      'test',
      (args) => {
        const query = sdk.factory(args);
        if (mode !== 'missing')
          Object.assign(query, {
            getContextUsage: (options: unknown) => {
              asked.push(options);
              if (mode === 'failure') throw Error('unavailable');
              return answer.promise;
            },
          });
        return query;
      },
      undefined,
      undefined,
      undefined,
      {
        now: () => 0,
        sleep: (ms) => {
          delay = ms;
          return timeout.promise;
        },
      },
    );
    const session = await driver.create({ permissions: 'full', cwd: process.cwd(), planMode: false }, (e) =>
      events.push(e),
    );
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    const message = { type: 'assistant', message: { model: 'sonnet', usage: { input_tokens: 11 } } };
    sdk.emit({ ...message, parent_tool_use_id: 'child' } as unknown as SDKMessage);
    sdk.emit({ type: 'assistant', message: { model: 'sonnet' } } as unknown as SDKMessage);
    await flush();
    expect(asked).toHaveLength(0);
    sdk.emit(message as unknown as SDKMessage);
    sdk.emit(message as unknown as SDKMessage);
    sdk.emit({ type: 'result', subtype: 'success' } as SDKMessage);
    await flush();
    expect(asked).toEqual(mode === 'missing' ? [] : [{ detail: 'summary' }]);
    expect(events.at(-1)).toMatchObject({ type: 'message', message: { type: 'result' } });
    if (mode === 'timeout') {
      expect(delay).toBe(5000);
      timeout.resolve();
      await flush();
    }
    if (mode === 'exit') await session.stop();
    answer.resolve(
      mode === 'changed' ? { categories: [{ id: 'unknown', name: { toString: false }, tokens: 3 }] } : summary,
    );
    await flush();
    if (mode !== 'exit') await session.stop();
    const starts = events.filter((e) => e.type === 'context_start');
    expect(starts).toEqual(
      mode === 'ok'
        ? [
            {
              type: 'context_start',
              parts: [
                { kind: 'system', name: 'system_prompt', tokens: 11, loaded: true },
                { kind: 'tools', name: 'system_tools_deferred', tokens: 14, loaded: false },
                { kind: 'tools', name: 'always', tokens: 15, loaded: true },
                { kind: 'tools', name: 'optional', tokens: 30, loaded: false },
                { kind: 'instructions', name: 'a.md', tokens: 40, loaded: true },
              ],
            },
          ]
        : [],
    );
    expect(events.at(-1)?.type).toBe('exited');
  },
);

it('only the sizes and known labels survive a Codex transcript header', () => {
  const line = (type: string, payload: unknown) => JSON.stringify({ type, payload });
  const message = (role: string, text: string) =>
    line('response_item', { type: 'message', role, content: [{ type: 'input_text', text }] });
  const lines = [
    line('session_meta', { base_instructions: { text: 'SECRET' } }),
    line('response_item', { type: 'additional_tools', tools: [{ name: 'SECRET' }] }),
    message('developer', '<skills_instructions>SECRET'),
    message('user', '# AGENTS.md instructions for SECRET'),
    message('user', 'actual input'),
    line('token_usage_record', {}),
    message('developer', 'LATER'),
  ];
  const parts = codexStart(lines.join('\n'));
  expect(parts?.map((p) => p.name)).toEqual(['system_prompt', 'system_tools', 'skills', 'AGENTS.md']);
  expect(JSON.stringify(parts)).not.toContain('SECRET');
  expect(codexStart(lines.slice(0, 4).join('\n'))).toBeUndefined();
  expect(codexStart(lines.slice(1).join('\n'))).toBeUndefined();
});
