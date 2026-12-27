import type { ContextMakeup, ContextStartPart } from '@vibench/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  CELLS,
  cellsLegend,
  laterTools,
  longList,
  type Makeup,
  MakeupReader,
  makeupCells,
  makeupNote,
  makeupSlices,
  nothingWords,
  onlyTotalWords,
  projectParts,
  READ_GAP_MS,
  type Reading,
  returnedRows,
  shareWords,
  type SliceKind,
  tokenWords,
  toolGroups,
  toolName,
  usedWords,
} from '../src/lib/session-makeup.ts';

const part = (kind: ContextStartPart['kind'], name: string, tokens: number, loaded = true): ContextStartPart => ({
  kind,
  name,
  tokens,
  loaded,
});
const makeup = (fields: Partial<Makeup> = {}): Makeup => ({
  agent: 'claude',
  model: 'claude-opus-5-6',
  effort: 'high',
  device: { id: 'dev', name: 'mini' },
  state: 'available',
  usedTokens: 0,
  windowTokens: 1_000_000,
  start: { tokens: 0, parts: [] },
  input: 0,
  output: 0,
  summary: 0,
  tools: [],
  ...fields,
});
const start = (...parts: ContextStartPart[]) =>
  makeup({ start: { tokens: parts.reduce((n, p) => n + (p.loaded ? p.tokens : 0), 0), parts } });

it('writes tokens and shares as the detail does', () => {
  expect([0, 999, 1000, 5774, 99_949, 99_950, 221_768].map(tokenWords)).toEqual(['0', '999', '1.0K', '5.8K', '99.9K', '100K', '222K']);
  expect([shareWords(499, 100_000), shareWords(500, 100_000), shareWords(1, 3), shareWords(0, 10)]).toEqual(['<1%', '1%', '33%', '0%']);
  expect(usedWords(332_382, 1_000_000)).toBe('332,382 token，占 33%');
  expect(usedWords(332_382, null)).toBe('332,382 token');
  expect(usedWords(null, 1_000_000)).toBe('暂时没有读数');
});

describe('kinds', () => {
  it('keeps one order, leaves out what is not there, and counts what is loaded only', () => {
    const { start: there, grown } = makeupSlices({
      ...start(
        part('instructions', 'skills', 30),
        part('tools', 'system_tools', 20),
        part('system', 'system_prompt', 10),
        part('tools', 'system_tools_deferred', 900, false),
      ),
      output: 5,
      tools: [
        { name: 'Bash', calls: 1, tokens: 7, largest: [] },
        { name: 'Read', calls: 1, tokens: 1, largest: [] },
      ],
      summary: 4,
    });
    expect(there).toEqual([
      { kind: 'system', tokens: 10 },
      { kind: 'tools', tokens: 20 },
      { kind: 'project', tokens: 30 },
    ]);
    expect(grown).toEqual([
      { kind: 'own', tokens: 5 },
      { kind: 'results', tokens: 8 },
      { kind: 'summary', tokens: 4 },
    ]);
  });

  it('has the total alone where the device has no parts, and says why', () => {
    expect(makeupSlices(makeup({ start: { tokens: 9, parts: [] } })).start).toEqual([{ kind: 'start', tokens: 9 }]);
    expect(onlyTotalWords('agy', false)).toBe('只有合计。Antigravity 不提供这部分的明细。');
    expect(onlyTotalWords('codex', false)).toBe('只有合计。这条会话没有报这部分的明细，换一条会话后通常就有。');
    expect(onlyTotalWords('claude', true)).toBe('只有合计。这条会话没有报这部分的明细。');
    expect(makeupNote(makeup({ summary: 1 }))).toContain('压缩过');
    expect(makeupNote(makeup())).not.toContain('压缩');
    expect(makeupNote(makeup())).toContain('一般差 5% 左右，会话越小差得越多');
  });
});

describe('squares', () => {
  const room = { used: 332_382, window: 1_000_000, limit: 400_000 };

  it('draws free squares up to the switch and grey ones past it, and names only what is drawn', () => {
    const cells = makeupCells([{ kind: 'results', tokens: 332_382 }], room);
    expect([cells.indexOf('free'), cells.indexOf('far')]).toEqual([66, 80]);
    expect(cellsLegend(cells, room, false).map(({ words }) => words)).toEqual([
      '一格 5K token，共 1M',
      '还能用',
      '满 400K 就自动换会话，后面的用不上',
    ]);
    const ended = { ...room, limit: null };
    expect(cellsLegend(makeupCells([], ended), ended, true).map(({ words }) => words)).toEqual(['一格 5K token，共 1M', '没有用到']);
    const outside = { used: 196_503, window: 258_400, limit: 400_000 };
    expect(makeupCells([], outside)).not.toContain('far');
    const past = { ...room, used: 500_000 };
    expect(cellsLegend(makeupCells([], past), past, false).map(({ cell }) => cell)).toEqual([undefined, 'far']);
  });

  it('fills them all where the window is not known', () => {
    const open = { used: 332_382, window: null, limit: 400_000 };
    const cells = makeupCells([], open);
    expect(new Set(cells)).toEqual(new Set(['wait']));
    expect(cellsLegend(cells, open, false).map(({ words }) => words)).toEqual(['一格 1.7K token。不知道窗口多大，只画已用的']);
  });

  it('always has 200, at least one for each kind in the order given, and as many used before they are told apart', () => {
    const kinds: SliceKind[] = ['system', 'tools', 'project', 'input', 'own', 'results', 'summary'];
    const some = fc
      .tuple(fc.subarray(kinds, { minLength: 1 }), fc.array(fc.integer({ min: 1, max: 400_000 }), { minLength: 7, maxLength: 7 }))
      .map(([held, tokens]) => held.map((kind, i) => ({ kind, tokens: tokens[i]! })));
    fc.assert(
      fc.property(
        some,
        fc.option(fc.integer({ min: 100_000, max: 2_000_000 })),
        fc.option(fc.integer({ min: 1000, max: 2_000_000 })),
        (slices, window, limit) => {
          const at = { used: slices.reduce((n, { tokens }) => n + tokens, 0), window, limit };
          const cells = makeupCells(slices, at);
          expect(cells).toHaveLength(CELLS);
          const taken = cells.filter((cell) => cell !== 'free' && cell !== 'far');
          expect(cells.slice(0, taken.length)).toEqual(taken);
          expect(taken.filter((cell, i) => cell !== taken[i - 1])).toEqual(slices.map(({ kind }) => kind));
          const waiting = makeupCells([], at).filter((cell) => cell === 'wait').length;
          expect(taken.length).toBe(Math.max(waiting, slices.length));
        },
      ),
    );
  });
});

describe('names', () => {
  it('groups the tools by where they come from, unknown ones as they are', () => {
    const groups = toolGroups(
      start(
        part('tools', 'mcp_instructions', 582),
        part('tools', 'mcp__context7__query-docs', 980),
        part('tools', 'mcp__coordinator__read', 275),
        part('tools', 'mcp__coordinator__list', 199),
        part('tools', 'mcp__coordinator__read_issue', 201),
        part('tools', 'mcp__coordinator__submit_artifact', 1476),
        part('tools', 'system_tools', 5774),
        part('tools', 'something_new', 3),
        part('tools', 'mcp_tools', 40),
      ),
    );
    expect(groups.map(({ title, tokens, lines }) => [title, tokens, lines.map(({ name }) => name)])).toEqual([
      ['Claude Code 自带的', 5774, []],
      ['Vibench 的 4 个', 2151, ['submit_artifact', 'read', 'read_issue', 'list']],
      ['context7 的（你接的 MCP）', 980, ['query-docs']],
      ['MCP 的，合计', 40, []],
      ['MCP 的使用说明', 582, []],
      ['something_new', 3, []],
    ]);
  });

  it('keeps the ones loaded at their first use apart, totals last', () => {
    const later = laterTools(
      start(
        part('tools', 'system_tools', 1),
        part('tools', 'system_tools_deferred', 18_045, false),
        part('tools', 'mcp__coordinator__create_issue', 254, false),
        part('tools', 'mcp__linear__search', 900, false),
      ),
    );
    expect(later).toEqual({
      tools: [
        { name: 'search', note: 'linear', tokens: 900 },
        { name: 'create_issue', tokens: 254 },
      ],
      totals: [{ name: 'Claude Code 自带的，合计', tokens: 18_045 }],
    });
  });

  it('writes the instructions, the home as ~', () => {
    const parts = start(
      part('instructions', 'other_instructions', 7),
      part('instructions', '/Users/me/.claude/CLAUDE.md', 6),
      part('instructions', '/Users/me', 5),
      part('instructions', 'skills', 4),
      part('instructions', 'AGENTS.md', 3),
      part('instructions', 'custom_agents', 2),
      part('instructions', 'memory_files', 1),
    );
    expect(projectParts(parts, 'worker').map(({ name }) => name)).toEqual([
      '其他说明，如 AGENTS.md',
      '~/.claude/CLAUDE.md',
      '/Users/me',
      '技能的列表',
      'AGENTS.md',
      '子 Agent 的列表',
      '你的说明和记忆，合计',
    ]);
    expect(projectParts(parts, 'router')[0]!.name).toBe('其他说明');
  });

  it('cuts a list of more than six to its largest five', () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => ({ name: String(i), tokens: 1000 }));
    expect(longList(list(6))).toEqual({ shown: list(6) });
    expect(longList(list(13))).toEqual({ shown: list(5), more: '再看 8 个，合计 8.0K' });
  });
});

describe('what the tools returned', () => {
  const tool = (name: string, tokens: number, calls = 1, texts = ['x']) => ({
    name,
    calls,
    tokens,
    largest: texts.map((text) => ({ text, tokens })),
  });

  it('Antigravity 写 Vibench 的工具只用一个下划线', () => {
    expect(toolName('mcp_coordinator_read_status')).toEqual({ name: 'read_status', by: 'Vibench' });
    expect(toolName('mcp_linear_search')).toEqual({ name: 'mcp_linear_search' });
  });

  it('puts the ones past four in one row, but never one alone', () => {
    const six = [tool('Bash', 60, 5), tool('mcp__coordinator__read', 50), tool('Read', 40), tool('Edit', 30), tool('mcp__linear__get', 2, 2), tool('Write', 1)];
    expect(returnedRows(six.slice(0, 5)).map(({ name, by }) => [name, by])).toEqual([
      ['Bash', undefined],
      ['read', 'Vibench'],
      ['Read', undefined],
      ['Edit', undefined],
      ['get', 'linear'],
    ]);
    expect(returnedRows(six).at(-1)).toEqual({
      id: 'rest',
      name: '其余 2 种',
      calls: 3,
      tokens: 3,
      rest: [
        { name: 'get', note: 'linear', calls: 2, tokens: 2 },
        { name: 'Write', calls: 1, tokens: 1 },
      ],
    });
    expect(returnedRows([tool('Bash', 0)])).toEqual([]);
  });

  it('says whether the calls are all of them, and which had no arguments', () => {
    const [many, few] = returnedRows([tool('Bash', 9, 4, ['a', 'b', 'c']), tool('list', 2, 2, ['', '{}'])]);
    expect(many!.largest!.title).toBe('最大的 3 次');
    expect(few!.largest).toMatchObject({ title: '每一次', calls: [{ text: '没有参数' }, { text: '没有参数' }] });
  });
});

it('says why there are no parts', () => {
  const at = { device: { id: 'dev', name: 'mini' }, agent: 'claude' as const };
  const current = { total: true, last: false };
  expect(nothingWords({ ...at, state: 'offline' }, current)).toEqual({ title: '连不上 mini', text: '明细存在 mini 上，它连上以后会自动显示。' });
  expect(nothingWords({ ...at, state: 'missing' }, current).text).toBe('它的记录不在这台设备上了，只剩总数。');
  expect(nothingWords({ ...at, state: 'missing' }, { total: false, last: true }).text).toBe('它的记录不在这台设备上了。');
  expect(nothingWords({ ...at, state: 'empty' }, current)).toEqual({ title: '还没有读数', text: '它下一次回应以后就会显示。' });
  // Over, it does not answer again.
  expect(nothingWords({ ...at, state: 'compacted' }, { total: false, last: true }).text).not.toContain('下一次');
  expect(nothingWords({ ...at, state: 'timeout' }, current)).toMatchObject({ text: 'mini 没有及时回答。', again: true });
});

describe('MakeupReader', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Each read stays open until the test answers it. */
  function reader() {
    const reads: { settle: (answer: ContextMakeup | Error) => Promise<void>; signal: AbortSignal }[] = [];
    const shown: (string | number | undefined)[] = [];
    const said = (reading: Reading | undefined) =>
      reading && ('error' in reading ? 'error' : reading.answer.state === 'available' ? reading.answer.usedTokens : reading.answer.state);
    const held = new MakeupReader(
      (signal) =>
        new Promise((resolve, reject) => {
          reads.push({
            signal,
            settle: async (answer) => {
              if (answer instanceof Error) reject(answer);
              else resolve(answer);
              await vi.advanceTimersByTimeAsync(0);
            },
          });
        }),
      (reading) => shown.push(said(reading)),
    );
    return { held, reads, shown };
  }
  const away: ContextMakeup = { ...makeup(), state: 'offline', usedTokens: null };

  it('reads at once, then after a change but never within the gap, one at a time', async () => {
    const { held, reads, shown } = reader();
    expect(reads).toHaveLength(1);
    held.changed();
    held.changed();
    await reads[0]!.settle(makeup({ usedTokens: 1 }));
    await vi.advanceTimersByTimeAsync(READ_GAP_MS - 1);
    expect(reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(READ_GAP_MS * 3);
    held.changed();
    expect(reads).toHaveLength(2);
    await reads[1]!.settle(makeup({ usedTokens: 2 }));
    expect(reads).toHaveLength(3);
    await reads[2]!.settle(makeup({ usedTokens: 3 }));
    await vi.advanceTimersByTimeAsync(READ_GAP_MS * 3);
    expect(reads).toHaveLength(3);
    expect(shown).toEqual([1, 2, 3]);
  });

  it('keeps what it has when a later read fails, and not once the context is another', async () => {
    const { held, reads, shown } = reader();
    const next = async (answer: ContextMakeup | Error) => {
      held.changed();
      await vi.advanceTimersByTimeAsync(READ_GAP_MS);
      await reads.at(-1)!.settle(answer);
    };
    await reads[0]!.settle(away);
    await next(new Error('lost'));
    await next(makeup({ usedTokens: 1 }));
    await next(away);
    await next(new Error('lost'));
    await next({ ...away, state: 'compacted' });
    expect(shown).toEqual(['offline', 'error', 1, 'compacted']);
  });

  it('starts over when asked, and says nothing after it stopped', async () => {
    const { held, reads, shown } = reader();
    await reads[0]!.settle(new Error('lost'));
    held.again();
    held.again();
    expect(reads).toHaveLength(2);
    held.changed();
    held.stop();
    expect(reads[1]!.signal.aborted).toBe(true);
    await reads[1]!.settle(makeup({ usedTokens: 1 }));
    await vi.advanceTimersByTimeAsync(READ_GAP_MS * 2);
    expect(reads).toHaveLength(2);
    expect(shown).toEqual(['error', undefined]);
  });
});
