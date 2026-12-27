import { eq } from 'drizzle-orm';
import fc from 'fast-check';
import { describe, expect, it } from '@vibench/test-kit';
import type { AgentId } from '@vibench/protocol';
import { fileTraces as agyTraces } from '../src/adapters/agy/index.ts';
import { fileTraces as piTraces } from '../src/adapters/pi/index.ts';
import { fileTraces as claudeTraces } from '../src/adapters/claude/index.ts';
import { fileTraces as codexTraces } from '../src/adapters/codex/index.ts';
import { asReplicaItems, asReplicaSync } from '../src/remote/schema.ts';
import { asItems } from '../src/schema.ts';
import type { Look } from '../src/seen.ts';
import { claude, type NativeEvent } from '../src/testing.ts';
import { DEVICE, openSession, type Rig, rig } from './support/host.ts';
import { ProxyWorld } from './support/proxy.ts';

// What the Agents of some sessions had before their eyes (kb/plans/2026-12-21-worker-questions-and-artifact-loop/
// verification-evidence.md, step 5): the pictures they opened and which texts no tool put out. For each Agent the
// calls are ones of real sessions of 2026-12-17 to 22, shortened; then the rule for any calls, by property.

const message = (body: Record<string, unknown>): NativeEvent => ({
  name: 'session.message',
  payload: { message: body },
});
const codexItem = (item: Record<string, unknown>, done: Record<string, unknown> = {}): NativeEvent[] => [
  message({ method: 'item/started', params: { threadId: 'thread', turnId: 't', item } }),
  message({ method: 'item/completed', params: { threadId: 'thread', turnId: 't', item: { ...item, ...done } } }),
];
const agyCall = (
  toolCallId: string,
  name: string,
  rawInput: Record<string, unknown>,
  rawOutput: unknown,
): NativeEvent[] =>
  [
    { sessionUpdate: 'tool_call', toolCallId, name, rawInput, status: 'in_progress' },
    { sessionUpdate: 'tool_call_update', toolCallId, name, rawInput, status: 'completed', rawOutput },
  ].map((update) => message({ method: 'session/update', params: { sessionId: 'thread', update } }));
/** Pi's answers, as its driver passes them on: a picture is told by its type only. */
const piCall = (id: string, name: string, args: Record<string, unknown>, ...content: unknown[]): NativeEvent[] => [
  message({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }], stopReason: 'toolUse' },
  }),
  message({ type: 'tool_execution_end', toolCallId: id, toolName: name, isError: false, content }),
];
const claudeCall = (id: string, name: string, input: Record<string, unknown>, result: string): NativeEvent[] => [
  claude.toolCall(id, name, input),
  claude.toolResult(id, result),
];
/** claude's answer to the Read of a picture. */
const claudePicture = (id: string, path: string): NativeEvent[] => [
  claude.toolCall(id, 'Read', { file_path: path }),
  message({
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } }],
        },
      ],
    },
  }),
];

async function session(r: Rig, agent: AgentId, events: NativeEvent[] = []): Promise<string> {
  const id = openSession(r, { agent, observeGit: false });
  await r.settle();
  r.runner.device(DEVICE).emit(id, claude.started({ agentSessionId: 'thread' }));
  await play(r, id, events);
  return id;
}
async function play(r: Rig, id: string, events: NativeEvent[]): Promise<void> {
  r.runner.device(DEVICE).emitAll(id, events);
  await r.settle();
}
const START = '2026-12-01T00:00:00.000Z';
const look = (over: Partial<Look> = {}): Look => ({ changed: [START], texts: [], ...over });
const missing = (r: Rig, ids: string[], texts: string[][], except: string[] = []) =>
  r.sessions.seen(ids, look({ texts, except }))?.missing;
/** To the second: the store numbers what happens in the same millisecond. */
const now = (r: Rig) => r.clock.now().toISOString().slice(0, 19);
const pictures = (r: Rig, id: string, changed = [START]) =>
  r.sessions.seen([id], { changed, texts: [] })?.pictures.map((each) => ({ ...each, at: each.at.slice(0, 19) }));

describe('fileTraces names the files a call opened', () => {
  it('for each Agent', () => {
    expect(claudeTraces('Read', { file_path: '/tmp/t8-a.png' })).toEqual({
      paths: [],
      commands: [],
      opened: ['/tmp/t8-a.png'],
    });
    expect(claudeTraces('Write', { file_path: '/a' }).opened).toEqual([]);
    expect(codexTraces('imageView', { type: 'imageView', path: '/w/desktop.png.jpg' })).toEqual({
      paths: [],
      commands: [],
      opened: ['/w/desktop.png.jpg'],
    });
    expect(codexTraces('commandExecution', { command: 'cat /a' }).opened).toEqual([]);
    expect(agyTraces('read_file', { Path: '/w/desktop-1440.png' })).toEqual({
      paths: [],
      commands: [],
      opened: ['/w/desktop-1440.png'],
    });
    expect(agyTraces('write_file', { Path: '/a' }).opened).toEqual([]);
    expect(piTraces('read', { path: 'shots/a.png' }).opened).toEqual(['shots/a.png']);
    for (const traces of [claudeTraces, codexTraces, agyTraces, piTraces])
      expect(traces('Read', {}).opened).toEqual([]);
  });
});

describe('seen: the pictures the Agents opened', () => {
  it('claude: Read of a picture, and one a tool showed without a path', async () => {
    const r = await rig();
    const id = await session(r, 'claude', [
      ...claudePicture('c1', '/tmp/t8-a.png'),
      ...claudeCall('c2', 'Read', { file_path: '/w/src/view.ts' }, '1\texport const a = 1;'),
      ...claudeCall('c3', 'Bash', { command: 'sips -Z 800 /w/b.png' }, '/w/b.png\n  pixelsHigh: 420'),
      claude.toolCall('c4', 'mcp__browser__screenshot', {}),
      message({
        type: 'user',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c4', content: [{ type: 'image' }] }] },
      }),
    ]);
    expect(pictures(r, id)).toEqual([{ path: '/tmp/t8-a.png', at: now(r) }, { at: now(r) }]);
  });

  it('codex: imageView', async () => {
    const r = await rig();
    const path = '/w/demo/screenshots/desktop.png.jpg';
    const id = await session(
      r,
      'codex',
      codexItem(
        { type: 'imageView', id: 'exec-bc9a', path, startedAtMs: 1797954079912, completedAtMs: null },
        { completedAtMs: 1797954079912 },
      ),
    );
    expect(pictures(r, id)).toEqual([{ path, at: now(r) }]);
  });

  it('Antigravity: read_file of a picture, not of another file', async () => {
    const r = await rig();
    const path = '/w/screenshots/desktop-1440.png';
    const id = await session(r, 'agy', [
      ...agyCall('call_81', 'read_file', { Path: path }, 'Showing binary file of type image/png'),
      ...agyCall('call_82', 'read_file', { Path: '/w/notes.md' }, '1: # Notes'),
    ]);
    expect(pictures(r, id)).toEqual([{ path, at: now(r) }]);
  });

  it('says when each was opened, and leaves out one that did not open', async () => {
    const r = await rig();
    const first = now(r);
    const id = await session(r, 'claude', claudePicture('c1', '/w/a.png'));
    r.clock.advance(60_000);
    const second = now(r);
    await play(r, id, claudePicture('c2', '/w/b.png'));
    r.clock.advance(60_000);
    const third = now(r);
    await play(r, id, [
      claude.toolCall('c3', 'Read', { file_path: '/w/gone.png' }),
      message({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'c3', is_error: true, content: 'File does not exist.' }],
        },
      }),
      // Still opening: it counts, from when it was asked for.
      claude.toolCall('c4', 'Read', { file_path: '/w/a.png' }),
    ]);
    expect(pictures(r, id)).toEqual([
      { path: '/w/a.png', at: first },
      { path: '/w/b.png', at: second },
      { path: '/w/a.png', at: third },
    ]);
    // Nothing was asked about any.
    expect(pictures(r, id, [])).toEqual([]);
  });

  it('says which may be made out of another file: a command that copies, crops or converts ran as it changed', async () => {
    const r = await rig();
    const id = await session(r, 'claude');
    const at = () => r.clock.now().toISOString();
    /** Runs for 10 s; when the file changed: in the middle of it. */
    const runs = async (n: number, command: string) => {
      r.clock.advance(60_000);
      await play(r, id, [claude.toolCall(`c${n}`, 'Bash', { command })]);
      r.clock.advance(5_000);
      const changed = at();
      r.clock.advance(5_000);
      await play(r, id, [claude.toolResult(`c${n}`, '')]);
      return changed;
    };
    const changed = [
      START,
      await runs(1, 'cd result && cp $S/01*.png camera.png && cp $S/03*.png wait.png'),
      await runs(2, 'node tmp/demo/verify.cjs'),
      await runs(3, "python3 - <<'E'\nImage.open('real/phone.png').crop((0, 190, 780, 1550)).save('page/now.png')\nE"),
      await runs(4, 'agent-browser screenshot page/now.png && git describe'),
      await runs(5, 'uv run --with pillow python scripts/crop.py'),
      await runs(6, 'sips -Z 800 now.png --out small.png'),
    ];
    r.clock.advance(60_000);
    changed.push(at());
    expect(r.sessions.seen([id], { changed, texts: [] })?.copied).toEqual([1, 3, 5, 6]);
  });
});

describe('seen: the texts no tool put out', () => {
  it('claude: found in what a command printed or a file read, whatever the spaces, colours and escapes', async () => {
    const r = await rig();
    const id = await session(r, 'claude', [
      ...claudeCall(
        'c1',
        'Bash',
        { command: 'pnpm test' },
        '\u001b[32m 18 pass\u001b[39m\n\u001b[2m 0 fail\u001b[22m\nRan 18 tests across 2 files. [412.00ms]',
      ),
      ...claudeCall(
        'c2',
        'Read',
        { file_path: '/w/home.tsx' },
        '   12\t    <p>邮箱或密码不对，\n   13\t       请再试一次</p>',
      ),
      ...claudeCall(
        'c3',
        'Bash',
        { command: 'curl -s /api' },
        '{"message":"\\u6ca1\\u6709\\u6743\\u9650\\uff0c\\u8bf7\\u5148\\u767b\\u5f55","path":"C:\\\\a \\"b\\""}',
      ),
    ]);
    expect(
      missing(
        r,
        [id],
        [
          ['18 pass'],
          ['Ran 18   tests across 2 files.'],
          ['邮箱或密码不对， 请再试一次', 'x'],
          ['没有权限，请先登录'],
          ['C:\\a "b"'],
        ],
      ),
    ).toEqual([]);
    expect(missing(r, [id], [['19 pass'], ['18 pass', 'not there'], ['not there', 'nor this']])).toEqual([0, 2]);
  });

  it('claude: what it wrote itself is not put out by a tool', async () => {
    const r = await rig();
    const text = '编出来的一段输出，没有出现过';
    const id = await session(r, 'claude', [
      ...claudeCall(
        'c1',
        'Write',
        { file_path: '/w/a.md', content: text },
        `File created successfully at: /w/a.md ${text}`,
      ),
      ...claudeCall('c2', 'Edit', { file_path: '/w/a.md', old_string: 'a', new_string: text }, `1\t${text}`),
      ...claudeCall('c3', 'Bash', { command: `echo '${text}' > /w/b.md` }, ''),
      claude.text(text),
    ]);
    expect(missing(r, [id], [[text]])).toEqual([0]);
  });

  it('codex: a command’s output and a tool’s answer, not the call around them', async () => {
    const r = await rig();
    const id = await session(r, 'codex', [
      ...codexItem(
        {
          type: 'commandExecution',
          id: 'e1',
          command: "/bin/zsh -lc 'swift test'",
          status: 'inProgress',
          aggregatedOutput: null,
        },
        {
          status: 'completed',
          exitCode: 0,
          aggregatedOutput: 'Test Suite passed\n\t Executed 41 tests, with 0 failures',
        },
      ),
      // A command that printed nothing: the item is kept whole, its command too.
      ...codexItem(
        {
          type: 'commandExecution',
          id: 'e2',
          command: '/bin/zsh -lc "echo 自己写的一段话 > a.md"',
          status: 'inProgress',
          aggregatedOutput: null,
        },
        { status: 'completed', exitCode: 0 },
      ),
      ...codexItem(
        {
          type: 'fileChange',
          id: 'e3',
          changes: [{ path: '/w/Package.swift', kind: { type: 'add' }, diff: '// swift-tools-version: 6.0\n' }],
          status: 'inProgress',
        },
        { status: 'completed' },
      ),
      ...codexItem(
        {
          type: 'mcpToolCall',
          id: 'e4',
          server: 'coordinator',
          tool: 'add_task_note',
          status: 'inProgress',
          arguments: { note: '记在进展里的一句话' },
          result: null,
        },
        { status: 'completed', result: { content: [{ type: 'text', text: 'Progress "recorded".\nTask T4' }] } },
      ),
    ]);
    expect(missing(r, [id], [['Executed 41 tests, with 0 failures'], ['Progress "recorded".']])).toEqual([]);
    expect(missing(r, [id], [['自己写的一段话'], ['// swift-tools-version: 6.0'], ['记在进展里的一句话']])).toEqual([
      0, 1, 2,
    ]);
  });

  it('Pi: a picture it read, and a command’s output, not a file it wrote', async () => {
    const r = await rig();
    const text = (words: string) => ({ type: 'text', text: words });
    const id = await session(r, 'pi', [
      ...piCall('p1', 'read', { path: 'shots/a.png' }, text('Read image file [image/png]'), { type: 'image' }),
      ...piCall('p2', 'read', { path: 'a.md' }, text('# Notes')),
      ...piCall('p3', 'bash', { command: 'uname -s' }, text('Darwin\n')),
      ...piCall('p4', 'write', { path: 'b.md', content: '自己写的一段话' }, text('自己写的一段话')),
    ]);
    expect(pictures(r, id)).toEqual([{ path: 'shots/a.png', at: now(r) }]);
    expect(missing(r, [id], [['Darwin'], ['自己写的一段话']])).toEqual([1]);
  });

  it('Antigravity: a command’s output, not a file it wrote', async () => {
    const r = await rig();
    const id = await session(r, 'agy', [
      ...agyCall(
        'call_1',
        'run_command',
        { CommandLine: '/usr/bin/uname -s', WaitMsBeforeAsync: 5000 },
        'Command exited with code 0.\n\nCommand output:\nDarwin\r\n',
      ),
      ...agyCall('call_2', 'write_file', { Path: '/w/a.md', Content: '自己写的一段话' }, '自己写的一段话'),
    ]);
    expect(missing(r, [id], [['Command output:'], ['自己写的一段话']])).toEqual([1]);
  });

  it('looks in all the sessions, and leaves out the calls about a file named', async () => {
    const r = await rig();
    const one = await session(
      r,
      'claude',
      claudeCall('c1', 'Bash', { command: 'cat /w/login.page.json' }, '第一段原文，写在页里'),
    );
    const two = await session(
      r,
      'codex',
      codexItem(
        { type: 'commandExecution', id: 'e1', command: 'cat out.txt', status: 'inProgress' },
        { status: 'completed', aggregatedOutput: '第二段原文，命令打印的' },
      ),
    );
    const texts = [['第一段原文，写在页里'], ['第二段原文，命令打印的']];
    expect(missing(r, [one, two], texts)).toEqual([]);
    expect(missing(r, [one], texts)).toEqual([1]);
    expect(missing(r, [one, two], texts, ['login.page.json'])).toEqual([0]);
  });

  it('goes back to the first result of a long session', async () => {
    const r = await rig();
    const id = await session(r, 'claude', [
      ...claudeCall('c0', 'Bash', { command: 'pnpm build' }, 'built in 412 ms'),
      ...Array.from({ length: 90 }, (_, n) => claudeCall(`c${n + 1}`, 'Bash', { command: 'ls' }, `file-${n}`)).flat(),
    ]);
    expect(missing(r, [id], [['built in 412 ms'], ['built in 413 ms']])).toEqual([1]);
  });

  it('a text with nothing to look for is not missing', async () => {
    const r = await rig();
    const id = await session(r, 'claude');
    expect(missing(r, [id], [[], [' ', '\\'], ['words']])).toEqual([2]);
  });
});

describe('seen: when it cannot tell', () => {
  it('says nothing for a session there is no record of', async () => {
    const r = await rig();
    const id = await session(r, 'claude');
    expect(r.sessions.seen([id], look())).toEqual({ pictures: [], copied: [], missing: [] });
    expect(r.sessions.seen([id, 'as_none'], look())).toBeUndefined();
    expect(r.sessions.seen([], look())).toBeUndefined();
  });

  it.each([
    ['claude', claudeCall('c1', 'Agent', { description: 'look', prompt: 'p' }, 'It is fine.')],
    ['claude', claudeCall('c1', 'Skill', { skill: 'review' }, 'The review found nothing.')],
    [
      'codex',
      codexItem(
        { type: 'collabAgentToolCall', id: 'e1', tool: 'spawnAgent', status: 'inProgress' },
        { status: 'completed' },
      ),
    ],
    ['agy', agyCall('call_1', 'invoke_subagent', { Prompt: 'p' }, 'done')],
    ['pi', piCall('p1', 'Agent', { prompt: 'p' }, { type: 'text', text: 'done' })],
  ] as [AgentId, NativeEvent[]][])(
    'says nothing once other Agents did a part of the work (%s)',
    async (agent, events) => {
      const r = await rig();
      const id = await session(r, agent, events);
      expect(r.sessions.seen([id], look({ texts: [['nowhere']] }))).toBeUndefined();
    },
  );

  it('a skill claude follows itself is no other Agent', async () => {
    const r = await rig();
    const id = await session(r, 'claude', claudeCall('c1', 'Skill', { skill: 'kb' }, 'Launching skill: kb'));
    expect(missing(r, [id], [['nowhere']])).toEqual([0]);
  });

  it('no text is missing where a result was cut: it may have been there', async () => {
    const r = await rig();
    const long = `start of it\n${'x'.repeat(70_000)}`;
    const id = await session(r, 'claude', claudeCall('c1', 'Bash', { command: 'cat long.log' }, long));
    expect(missing(r, [id], [['nowhere'], ['start of it']])).toEqual([]);
    // What is left out of the search has no say in it.
    expect(missing(r, [id], [['nowhere']], ['long.log'])).toEqual([0]);
  });

  it('nor beside a call whose detail did not reach the record; a picture opened then counts as any', async () => {
    const r = await rig();
    const id = await session(r, 'claude', [
      ...claudePicture('c1', '/tmp/a.png'),
      ...claudeCall('c2', 'Bash', { command: 'pnpm test' }, '18 pass'),
    ]);
    expect(missing(r, [id], [['nowhere']])).toEqual([0]);
    r.db.update(asItems).set({ detail: null }).where(eq(asItems.toolUseId, 'c1')).run();
    expect(missing(r, [id], [['nowhere']])).toEqual([]);
    expect(pictures(r, id)).toEqual([{ at: now(r) }]);
  });

  // step-details.ts: a page may be about a picture a session looked at that has been over for more than its days.
  it('says of nothing that it was not seen once the steps are cleared, whatever tool showed it', async () => {
    const r = await rig();
    const shown = async (events: NativeEvent[]) => {
      const id = await session(r, 'claude', events);
      expect(pictures(r, id)).toHaveLength(1);
      r.db.update(asItems).set({ detail: { cleared: true } }).where(eq(asItems.sessionId, id)).run();
      return id;
    };
    const opened = await shown(claudePicture('c1', '/tmp/a.png'));
    const byTool = await shown(claudeCall('c1', 'mcp__browser__shot', { url: 'http://x' }, '[image]'));
    for (const id of [opened, byTool]) {
      expect(pictures(r, id)).toEqual([{ at: now(r) }]);
      expect(missing(r, [id], [['nowhere']])).toEqual([]);
    }
    const delegated = await session(r, 'claude', claudeCall('c1', 'Skill', { skill: 'kb' }, 'Launching skill: kb'));
    r.db.update(asItems).set({ detail: { cleared: true } }).where(eq(asItems.sessionId, delegated)).run();
    expect(r.sessions.seen([delegated], look({ texts: [['nowhere']] }))).toBeUndefined();
  });

  it('the proxy finds the same in its replica, and says nothing while the replica may lack something', async () => {
    const w = await ProxyWorld.create();
    w.connect();
    const id = w.server.db.transaction((tx) =>
      w.proxy.open(tx, { owner: 'u', deviceId: 'mac', cwd: '/w', agent: 'claude' }),
    );
    const seen = () => w.proxy.seen([id], look({ texts: [['nowhere'], ['18 pass']] }));
    expect(seen()).toBeUndefined();
    await w.settle();
    const row = (itemId: number, name: string, input: object, text: string) => ({
      sessionId: id,
      id: itemId,
      kind: 'tool_call',
      data: { kind: 'tool_call' as const, toolUseId: `c${itemId}`, name, summary: '', state: 'done' as const },
      detail: { input: input as Record<string, unknown>, result: { text, truncated: false } },
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
    });
    w.server.db
      .insert(asReplicaItems)
      .values([
        row(901, 'Read', { file_path: '/w/a.png' }, '[image]'),
        row(902, 'Bash', { command: 'pnpm test' }, ' 18 pass'),
      ])
      .run();
    const whole = { pictures: [{ path: '/w/a.png', at: '2026-12-02T00:00:00.000Z' }], copied: [], missing: [0] };
    expect(seen()).toEqual(whole);

    const sync = (values: Partial<typeof asReplicaSync.$inferInsert>) =>
      w.server.db.update(asReplicaSync).set(values).where(eq(asReplicaSync.sessionId, id)).run();
    for (const [broken, mended] of [
      [{ lost: true }, { lost: false }],
      [{ origin: 'legacy' }, { origin: 'device' }],
      [{ partialSeq: 9 }, { partialSeq: null }],
    ] as const) {
      sync(broken);
      expect(seen()).toBeUndefined();
      sync(mended);
      expect(seen()).toEqual(whole);
    }
    // Away it cannot have done more than the replica has seen of it.
    w.disconnect();
    expect(seen()).toEqual(whole);
  });
});

describe('seen, for any calls', () => {
  it('a text is missing only when each of its lines is in no result, and never beside another Agent’s work', async () => {
    const r = await rig();
    const ids = [await session(r, 'claude'), await session(r, 'claude')];
    const word = fc.constantFrom('甲乙', 'ok', 'a b', '\\"', '\t', '没有', '\n', '12');
    const text = fc.array(word, { maxLength: 6, size: 'max' }).map((parts) => parts.join(''));
    const call = fc.record({
      session: fc.nat(1),
      name: fc.oneof(
        { weight: 12, arbitrary: fc.constantFrom('Bash', 'Read', 'mcp__x__read') },
        { weight: 3, arbitrary: fc.constant('Write') },
        { weight: 1, arbitrary: fc.constant('Task') },
      ),
      text,
      truncated: fc.nat(11).map((n) => n === 0),
      named: fc.nat(5).map((n) => n === 0),
    });
    const flat = (value: string) => value.replace(/[\s\\]/g, '');
    const seenKinds = { missing: 0, found: 0, silent: 0 };
    fc.assert(
      fc.property(
        fc.array(call, { maxLength: 70, size: 'max' }),
        fc.array(fc.array(text, { maxLength: 3 }), { maxLength: 4 }),
        (calls, texts) => {
          r.db.delete(asItems).run();
          for (const [n, { session: at, name, text: result, truncated, named }] of calls.entries())
            r.db
              .insert(asItems)
              .values({
                sessionId: ids[at]!,
                kind: 'tool_call',
                toolUseId: `c${n}`,
                data: { kind: 'tool_call', toolUseId: `c${n}`, name, summary: '', state: 'done' },
                detail: { input: { command: named ? 'cat page.json' : 'cat a' }, result: { text: result, truncated: truncated && result !== '' } },
                createdAt: START,
                updatedAt: START,
              })
              .run();
          const got = r.sessions.seen(ids, look({ texts, except: ['page.json'] }));
          if (calls.some((each) => each.name === 'Task')) {
            expect(got).toBeUndefined();
            seenKinds.silent++;
            return;
          }
          const searched = calls.filter((each) => each.name !== 'Write' && !each.named);
          const expected = texts.flatMap((lines, n) => {
            const wanted = lines.map(flat).filter(Boolean);
            const found = searched.some((each) => wanted.some((line) => flat(each.text).includes(line)));
            return wanted.length && !found && !searched.some((each) => each.truncated && each.text) ? [n] : [];
          });
          expect(got?.missing).toEqual(expected);
          seenKinds.missing += expected.length;
          seenKinds.found += texts.length - expected.length;
        },
      ),
      { seed: 20261223, numRuns: 400 },
    );
    expect(Math.min(...Object.values(seenKinds))).toBeGreaterThan(30);
  });
});
