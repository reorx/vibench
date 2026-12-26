import { insertIssue } from './support/insert-issue.ts';
import { memoryDatabase } from './support/harness.ts';
import { describe, expect, it } from '@vibench/test-kit';
import {
  type Entry,
  filterEntries,
  findSession,
  formatEntry,
  parseRange,
  parseTranscript,
  readLegacyEvents,
  readItems,
  summarize,
} from '../src/cli/session-inspect.ts';
import type { Db } from '../src/db/client.ts';
import { categories, devices, projects, sessionItems, sessions } from '../src/db/schema.ts';

// 会话检查工具：按会话 ID 读出一条会话的全部内容（Dispatcher 发来的事件、时间线上的条目、claude 自己的
// 记录），按类型、内容块、工具、范围、关键字筛选，默认每块只显示一行。

const T0 = '2026-09-29T09:00:00.000Z';
const SESSION = 'ses_1';
const LONG_PLAN = `# 标题\n\n${'先做这一步。'.repeat(100)}关键的一句在这里。${'再做那一步。'.repeat(100)}`;

function assistant(content: unknown[], parent: string | null = null) {
  return { message: { type: 'assistant', parent_tool_use_id: parent, message: { role: 'assistant', content } } };
}

function user(content: unknown, parent: string | null = null) {
  return { message: { type: 'user', parent_tool_use_id: parent, message: { role: 'user', content } } };
}

const EVENTS: Array<{ name: string; payload: Record<string, unknown> }> = [
  { name: 'session.started', payload: { claudeSessionId: 'c-1', cwd: '/code/vibench', model: 'claude-opus-5-5' } },
  { name: 'session.message', payload: { message: { type: 'system', subtype: 'init', tools: ['Bash', 'Read'] } } },
  {
    name: 'session.message',
    payload: assistant([
      { type: 'thinking', thinking: '先看看目录。' },
      { type: 'text', text: '我先看一下目录。' },
      { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls -la', description: '列出文件' } },
    ]),
  },
  {
    name: 'session.message',
    payload: user([{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'README.md\nsrc' }]),
  },
  {
    name: 'session.message',
    payload: assistant([{ type: 'tool_use', id: 'toolu_2', name: 'Agent', input: { description: '查代码' } }]),
  },
  {
    name: 'session.message',
    payload: assistant([{ type: 'tool_use', id: 'toolu_3', name: 'Read', input: { file_path: '/a.ts' } }], 'toolu_2'),
  },
  {
    name: 'session.message',
    payload: user(
      [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_3',
          is_error: true,
          content: [{ type: 'text', text: '没有这个文件' }],
        },
      ],
      'toolu_2',
    ),
  },
  {
    name: 'session.message',
    payload: { message: { type: 'system', subtype: 'commands_changed', commands: ['a', 'b'] } },
  },
  {
    name: 'session.request',
    payload: { requestId: 'req_1', toolName: 'ExitPlanMode', toolUseId: 'toolu_4', input: { plan: LONG_PLAN } },
  },
  { name: 'session.message', payload: { message: { type: 'result', subtype: 'success', duration_ms: 1200 } } },
];

function seed(): Db {
  const db = memoryDatabase(':memory:');
  db.insert(devices)
    .values({ id: 'dsp_mac', name: 'mac', version: '0.1.0', os: 'darwin', arch: 'arm64', createdAt: T0 })
    .run();
  db.insert(projects)
    .values({ id: 'prj_a', deviceId: 'dsp_mac', name: 'vibench', path: '/code/vibench', createdAt: T0 })
    .run();
  db.insert(categories).values({ id: 'cat_inspect', projectId: 'prj_a', name: 'In Progress', type: 'in_progress', description: '', position: 0, createdAt: T0, updatedAt: T0 }).run();
  insertIssue(db, {
    number: 1, taskBranch: 'vibench/1',
    id: 'iss_1',
    projectId: 'prj_a',
    categoryId: 'cat_inspect',
    title: '分类和看板',
    description: '说明\n',
    planMode: true,
    workspace: 'main',
    status: 'needs_attention',
    createdAt: T0,
    updatedAt: T0,
  });
  db.insert(sessions)
    .values({
      id: SESSION,
      issueId: 'iss_1',
      deviceId: 'dsp_mac',
      role: 'coding',
      cwd: '/code/vibench',
      prompt: '分类和看板\n\n说明\n',
      planMode: true,
      name: 'planning',
      source: 'start',
      status: 'running',
      lastSeq: EVENTS.length,
      createdAt: T0,
      updatedAt: T0,
    })
    .run();
  // The table as a backup from before the switch has it (B9 dropped it, issue-on-sessions.md 问题 4).
  db.$client.exec(
    'CREATE TABLE session_events (sessionId text NOT NULL, seq integer NOT NULL, name text NOT NULL, ts text NOT NULL, receivedAt text NOT NULL, payload text NOT NULL)',
  );
  const insert = db.$client.prepare('INSERT INTO session_events VALUES (?, ?, ?, ?, ?, ?)');
  EVENTS.forEach((event, index) => insert.run(SESSION, index + 1, event.name, T0, T0, JSON.stringify(event.payload)));
  db.insert(sessionItems)
    .values([
      item(1, { kind: 'user_message', text: '分类和看板\n\n说明\n', delivery: 'delivered' }),
      {
        ...item(3, { kind: 'tool_call', toolUseId: 'toolu_1', name: 'Bash', summary: 'ls -la', state: 'done' }),
        toolUseId: 'toolu_1',
        detail: { input: { command: 'ls -la' }, result: { text: 'README.md\nsrc', truncated: false } },
      },
      {
        ...item(9, {
          kind: 'request',
      request: { kind: 'plan', native: true },
          requestId: 'req_1',
          toolName: 'ExitPlanMode',
          state: 'pending',
          input: { plan: LONG_PLAN },
        }),
        requestId: 'req_1',
      },
    ])
    .run();
  return db;
}

function item(seq: number, data: (typeof sessionItems.$inferInsert)['data']) {
  return { sessionId: SESSION, seq, kind: data.kind, data, createdAt: T0, updatedAt: T0 };
}

/** The events of the seeded session, read from the old table of a backup. */
function events(db: Db): Entry[] {
  const read = readLegacyEvents(db, SESSION);
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

function numbers(entries: Entry[]): number[] {
  return entries.map((entry) => entry.no);
}

describe('找会话', () => {
  it('带上它的 Issue 的标题', () => {
    const found = findSession(seed(), SESSION);
    expect(found.session.id).toBe(SESSION);
    expect(found.issueTitle).toBe('分类和看板');
  });

  it('没有这条会话时说明白', () => {
    expect(() => findSession(seed(), 'ses_missing')).toThrow('没有 ses_missing 这条会话');
  });
});

describe('读一条会话的事件', () => {
  it('库里没有旧的事件表（升级之后）：说去升级前的备份里读', () => {
    const db = seed();
    db.$client.exec('DROP TABLE session_events');
    const read = readLegacyEvents(db, SESSION);
    expect(read.ok).toBe(false);
    expect(read.ok ? '' : read.reason).toContain('升级前的备份');
  });

  it('每个事件一条，按 seq 排序；claude 的消息的类型是它的 type 和 subtype，其余是事件名', () => {
    const entries = events(seed());
    expect(numbers(entries)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(entries.map((entry) => entry.type)).toEqual([
      'session.started',
      'system/init',
      'assistant',
      'user',
      'assistant',
      'assistant',
      'user',
      'system/commands_changed',
      'session.request',
      'result/success',
    ]);
    expect(entries.every((entry) => entry.ts === T0 && entry.bytes > 0)).toBe(true);
  });

  it('assistant 的消息按内容块拆开：思考、文字、工具调用', () => {
    const [, , message] = events(seed());
    expect(message?.parts).toEqual([
      { kind: 'thinking', text: '先看看目录。' },
      { kind: 'text', text: '我先看一下目录。' },
      { kind: 'tool_use', tool: 'Bash', toolUseId: 'toolu_1', text: 'command: ls -la\ndescription: 列出文件' },
    ]);
  });

  it('工具结果标着是哪个工具的、是不是出错', () => {
    const entries = events(seed());
    expect(entries[3]?.parts).toEqual([
      { kind: 'tool_result', tool: 'Bash', toolUseId: 'toolu_1', text: 'README.md\nsrc' },
    ]);
    expect(entries[6]?.parts).toEqual([
      { kind: 'tool_result', tool: 'Read', toolUseId: 'toolu_3', error: true, text: '没有这个文件' },
    ]);
  });

  it('子 agent 里的消息标出来', () => {
    const entries = events(seed());
    expect(entries.filter((entry) => entry.sub).map((entry) => entry.no)).toEqual([6, 7]);
  });

  it('提问和 plan 带着工具名，输入里的文字原样（不是转义过的 JSON）', () => {
    const request = events(seed())[8];
    expect(request?.parts).toEqual([
      { kind: 'request', tool: 'ExitPlanMode', toolUseId: 'toolu_4', text: `plan: ${LONG_PLAN}` },
    ]);
  });

  it('其余的消息是一块数据', () => {
    const init = events(seed())[1];
    expect(init?.parts).toEqual([{ kind: 'data', text: 'tools: ["Bash","Read"]' }]);
  });

  it('原始内容留着，--json 时原样输出', () => {
    const [started] = events(seed());
    expect(started?.raw).toEqual({ seq: 1, name: 'session.started', ts: T0, payload: EVENTS[0]?.payload });
  });
});

describe('筛选', () => {
  const entries = () => events(seed());

  it('按类型：system 选中所有 system/*，system/init 只选中那一种', () => {
    expect(numbers(filterEntries(entries(), { types: ['system'] }))).toEqual([2, 8]);
    expect(numbers(filterEntries(entries(), { types: ['system/init'] }))).toEqual([2]);
    expect(numbers(filterEntries(entries(), { types: ['session.request', 'result'] }))).toEqual([9, 10]);
  });

  it('排除类型', () => {
    expect(numbers(filterEntries(entries(), { exclude: ['system', 'user', 'assistant'] }))).toEqual([1, 9, 10]);
  });

  it('按内容块：只留下这种块，没有这种块的记录不出现', () => {
    const found = filterEntries(entries(), { blocks: ['text', 'thinking'] });
    expect(numbers(found)).toEqual([3]);
    expect(found[0]?.parts.map((part) => part.kind)).toEqual(['thinking', 'text']);
  });

  it('按工具：调用、结果、等用户回答的请求都算', () => {
    expect(numbers(filterEntries(entries(), { tools: ['Bash'] }))).toEqual([3, 4]);
    expect(filterEntries(entries(), { tools: ['Bash'] })[0]?.parts.map((part) => part.kind)).toEqual(['tool_use']);
    expect(numbers(filterEntries(entries(), { tools: ['ExitPlanMode', 'Read'] }))).toEqual([6, 7, 9]);
  });

  it('按序号范围', () => {
    expect(numbers(filterEntries(entries(), { range: [3, 5] }))).toEqual([3, 4, 5]);
    expect(parseRange('3-5')).toEqual([3, 5]);
    expect(parseRange('7')).toEqual([7, 7]);
    expect(parseRange('7-')).toEqual([7, Number.POSITIVE_INFINITY]);
    expect(() => parseRange('abc')).toThrow('abc');
  });

  it('按正则搜索：只留下命中的块', () => {
    const found = filterEntries(entries(), { grep: /readme/i });
    expect(numbers(found)).toEqual([4]);
    expect(numbers(filterEntries(entries(), { grep: /目录/ }))).toEqual([3]);
    expect(filterEntries(entries(), { grep: /目录/ })[0]?.parts).toHaveLength(2);
  });

  it('只看主会话，或只看子 agent', () => {
    expect(numbers(filterEntries(entries(), { scope: 'sub' }))).toEqual([6, 7]);
    expect(numbers(filterEntries(entries(), { scope: 'main', types: ['assistant', 'user'] }))).toEqual([3, 4, 5]);
  });

  it('条件可以叠加，最后再取头几条或尾几条', () => {
    expect(numbers(filterEntries(entries(), { types: ['assistant'], blocks: ['tool_use'], head: 2 }))).toEqual([3, 5]);
    expect(numbers(filterEntries(entries(), { types: ['assistant'], blocks: ['tool_use'], tail: 1 }))).toEqual([6]);
  });
});

describe('概况', () => {
  it('各类型的条数和大小，大的在前', () => {
    const summary = summarize(events(seed()));
    expect(summary.count).toBe(10);
    expect(summary.bytes).toBe(summary.types.reduce((sum, row) => sum + row.bytes, 0));
    expect(summary.types[0]).toMatchObject({ type: 'session.request', count: 1 });
    expect(summary.types.find((row) => row.type === 'assistant')).toMatchObject({ count: 3 });
    expect(summary.types.map((row) => row.bytes)).toEqual(
      summary.types.map((row) => row.bytes).toSorted((a, b) => b - a),
    );
  });

  it('各种内容块的数量和各工具被调用的次数', () => {
    const summary = summarize(events(seed()));
    expect(summary.blocks).toEqual(
      expect.arrayContaining([
        { kind: 'tool_use', count: 3 },
        { kind: 'tool_result', count: 2 },
        { kind: 'thinking', count: 1 },
      ]),
    );
    expect(summary.tools).toEqual(
      expect.arrayContaining([
        { tool: 'Bash', count: 1 },
        { tool: 'Agent', count: 1 },
        { tool: 'Read', count: 1 },
      ]),
    );
  });
});

describe('显示一条记录', () => {
  const entries = () => events(seed());

  it('第一行是序号、时间、类型、大小，子 agent 的标出来', () => {
    const lines = formatEntry(entries()[5] as Entry, { maxChars: 200 }).split('\n');
    expect(lines[0]).toMatch(/^#6 {2}2026-09-29T09:00:00\.000Z {2}assistant（子 agent） {2}\d+ B$/);
  });

  it('每个块一行，换行折成空格，工具名和出错标在前面', () => {
    expect(
      formatEntry(entries()[2] as Entry, { maxChars: 200 })
        .split('\n')
        .slice(1),
    ).toEqual([
      '  thinking: 先看看目录。',
      '  text: 我先看一下目录。',
      '  tool_use Bash: command: ls -la description: 列出文件',
    ]);
    expect(formatEntry(entries()[6] as Entry, { maxChars: 200 }).split('\n')[1]).toBe(
      '  tool_result Read（出错）: 没有这个文件',
    );
  });

  it('长的内容截断，并写出一共多长', () => {
    const line = formatEntry(entries()[8] as Entry, { maxChars: 40 }).split('\n')[1] as string;
    expect(line).toBe(
      `  request ExitPlanMode: ${`plan: ${LONG_PLAN}`.replace(/\s+/g, ' ').slice(0, 40)}…（共 ${LONG_PLAN.length + 6} 字）`,
    );
  });

  it('搜索时截出来的那一段落在命中的地方', () => {
    const [found] = filterEntries(entries(), { grep: /关键的一句/ });
    const line = formatEntry(found as Entry, { maxChars: 40, grep: /关键的一句/ }).split('\n')[1] as string;
    expect(line).toContain('关键的一句在这里');
    expect(line.startsWith('  request ExitPlanMode: …')).toBe(true);
    expect(line.length).toBeLessThan(100);
  });

  it('full 时内容原样输出，不截断、不折行', () => {
    const text = formatEntry(entries()[8] as Entry, { full: true });
    expect(text).toContain(`\n  request ExitPlanMode:\nplan: ${LONG_PLAN}\n`);
  });
});

describe('时间线上的条目', () => {
  it('类型是条目的种类，序号是条目的 id，工具调用带着输入和结果', () => {
    const entries = readItems(seed(), SESSION);
    expect(entries.map((entry) => entry.type)).toEqual(['user_message', 'tool_call', 'request']);
    expect(entries[0]?.parts).toEqual([
      { kind: 'text', text: '分类和看板\n\n说明\n' },
      { kind: 'data', text: 'delivery: delivered' },
    ]);
    expect(entries[1]?.parts).toEqual([
      { kind: 'tool_use', tool: 'Bash', toolUseId: 'toolu_1', text: 'command: ls -la' },
      { kind: 'tool_result', tool: 'Bash', toolUseId: 'toolu_1', text: 'README.md\nsrc' },
      { kind: 'data', text: 'state: done' },
    ]);
    expect(entries[2]?.parts).toEqual([
      { kind: 'request', tool: 'ExitPlanMode', text: `plan: ${LONG_PLAN}` },
      { kind: 'data', text: 'requestId: req_1\nstate: pending' },
    ]);
  });

  it('同样能筛选', () => {
    const entries = readItems(seed(), SESSION);
    expect(filterEntries(entries, { types: ['request'] }).map((entry) => entry.type)).toEqual(['request']);
    expect(filterEntries(entries, { tools: ['Bash'] }).map((entry) => entry.type)).toEqual(['tool_call']);
  });
});

describe('claude 自己的记录', () => {
  const RECORD = [
    { type: 'mode', mode: 'plan' },
    {
      type: 'attachment',
      timestamp: T0,
      attachment: { type: 'plan_mode', planFilePath: '/plans/a.md', planExists: false },
    },
    { type: 'user', timestamp: T0, message: { role: 'user', content: '分类和看板' } },
    {
      type: 'assistant',
      timestamp: T0,
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }],
      },
    },
    {
      type: 'user',
      timestamp: T0,
      isSidechain: true,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'src' }] },
    },
  ];
  const text = `${RECORD.map((line) => JSON.stringify(line)).join('\n')}\n\n`;

  it('每行一条，序号是行号；类型是 type，附件再加上附件的类型', () => {
    const entries = parseTranscript(text);
    expect(numbers(entries)).toEqual([1, 2, 3, 4, 5]);
    expect(entries.map((entry) => entry.type)).toEqual(['mode', 'attachment/plan_mode', 'user', 'assistant', 'user']);
    expect(entries.map((entry) => entry.ts)).toEqual(['', T0, T0, T0, T0]);
    expect(entries[4]?.sub).toBe(true);
  });

  it('消息按内容块拆开，附件是一块数据', () => {
    const entries = parseTranscript(text);
    expect(entries[1]?.parts).toEqual([{ kind: 'data', text: 'planFilePath: /plans/a.md\nplanExists: false' }]);
    expect(entries[2]?.parts).toEqual([{ kind: 'text', text: '分类和看板' }]);
    expect(entries[4]?.parts).toEqual([{ kind: 'tool_result', tool: 'Bash', toolUseId: 'toolu_1', text: 'src' }]);
    expect(numbers(filterEntries(entries, { types: ['attachment'] }))).toEqual([2]);
  });
  it('图片块只写类型和大小，不把 base64 打出来', () => {
    const data = 'iVBORw0KGgo'.repeat(1000);
    const line = JSON.stringify({
      type: 'user',
      timestamp: T0,
      message: {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
          { type: 'text', text: '看 [Image #1: /a/design.png]' },
        ],
      },
    });
    expect(parseTranscript(line)[0]?.parts).toEqual([
      { kind: 'image', text: `image/png, ${data.length} base64 chars` },
      { kind: 'text', text: '看 [Image #1: /a/design.png]' },
    ]);
  });
});
