import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from '../src/api.ts';
import { runBench } from '../src/coordinator-bench.ts';
import { VERSION_HEADERS } from '../src/version.ts';

const CRD = '/api/coordinators/crd_1';
const router = { state: 'idle', reason: null, since: 'now', session: { n: 1, id: 'as_router' }, currentBlock: null };

function overview({
  rev,
  workerStates = [],
  workers = [],
  recap = null,
  status = {},
  ...rest
}: {
  rev?: number;
  workerStates?: unknown[];
  workers?: unknown[];
  status?: object;
  [key: string]: unknown;
}) {
  return {
    rev,
    parts: { ...rest, status: { ...status, recap }, workers, workerStates, archivedWorkerStates: [] },
    digests: {},
  };
}

function fixture(responses: Array<[path: string, result: unknown, status?: number]>) {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const lines: string[] = [];
  const api = new Api('http://127.0.0.1:9999');
  api.cookie = 'vibench_session=fixture';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const path = pathname + search;
    const [expected, result, status = 200] = responses.shift()!;
    expect(path).toBe(expected);
    expect(init.headers).toMatchObject({ ...VERSION_HEADERS, cookie: api.cookie });
    calls.push({ path, method: init.method!, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
    return Response.json(result, { status });
  });
  return { api, calls, lines, print: (text: string) => lines.push(text) };
}

afterEach(() => vi.unstubAllGlobals());

describe('Coordinator 试验台', () => {
  it('登记项目和新建 Coordinator，原样送话，打印全貌和重试拒绝原因', async () => {
    const detail = { rev: 1, summary: { id: 'crd_1' }, router, workers: [], status: {}, recap: null, workerStates: [] };
    const attempts = Array.from({ length: 12 }, (_, i) => ({ n: i + 1 }));
    const block = { n: 1, attempts: attempts.slice(-10), attemptCount: 12 };
    const retry = { rev: 5, summary: detail.summary, router };
    const entry = { seq: 1, content: { text: '  原样  ' } };
    const { api, calls, lines, print } = fixture([
      ['/api/projects', { project: { id: 'prj_1' } }, 201],
      ['/api/coordinators', detail, 201],
      [`${CRD}/messages`, { entry }, 201],
      [CRD, overview(detail)],
      [`${CRD}/thread?limit=200`, { entries: [entry], blocks: [block], hasBefore: false }],
      [`${CRD}/blocks/1`, { block, attempts }],
      [`${CRD}/router/retry`, retry],
      [`${CRD}/router/retry`, { error: { code: 'coordinator_retry_refused', message: '没有可以重试的 batch' } }, 409],
    ]);
    await runBench(api, ['project', 'test repo'], print);
    await runBench(api, ['new', 'prj_1'], print);
    await runBench(api, ['say', 'crd_1', '  原样  '], print);
    await runBench(api, ['show', 'crd_1'], print);
    await runBench(api, ['retry', 'crd_1'], print);
    expect(lines).toEqual([
      'prj_1',
      'crd_1',
      ...[entry, { ...detail, blocks: [{ ...block, attempts }], recentThreadEntries: [] }, retry].map((value) =>
        JSON.stringify(value, null, 2),
      ),
    ]);
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      { path: '/api/projects', method: 'POST', body: { path: resolve('test repo') } },
      { path: '/api/coordinators', method: 'POST', body: { projectId: 'prj_1' } },
      { path: `${CRD}/messages`, method: 'POST', body: { text: '  原样  ' } },
      { path: `${CRD}/router/retry`, method: 'POST', body: undefined },
    ]);
    await expect(runBench(api, ['retry', 'crd_1'], print)).rejects.toThrow('没有可以重试的 batch');
  });

  it('say sends addressing options and prints the entry returned by the Server', async () => {
    const raw = '  @someone 原样\n';
    const entries = [
      { seq: 2, to: 'notes', content: { text: raw } },
      { seq: 3, to: 'notes', content: { text: '--保留', via: 'session' } },
      { seq: 4, to: 'notes', content: { text: '@notes 交给 Server 判断' } },
    ];
    const { api, calls, lines, print } = fixture(
      entries.map((entry) => [`${CRD}/messages`, { rev: entry.seq, entry }, 201]),
    );
    await runBench(api, ['say', 'crd_1', raw, '--to', 'notes'], print);
    await runBench(api, ['say', 'crd_1', '--to', 'notes', '--in-session', '--reactivate', '--', '--保留'], print);
    await runBench(api, ['say', 'crd_1', '@notes 交给 Server 判断'], print);
    expect(calls.map(({ method, body }) => ({ method, body }))).toEqual([
      { method: 'POST', body: { text: raw, to: 'notes' } },
      { method: 'POST', body: { text: '--保留', to: 'notes', via: 'session', takenOver: false, reactivate: true } },
      { method: 'POST', body: { text: '@notes 交给 Server 判断' } },
    ]);
    expect(lines.map((line) => JSON.parse(line))).toEqual(entries);
  });

  it.each([
    { options: ['@notes 看这两个文件  '], input: { text: '@notes 看这两个文件  ' } },
    {
      options: ['--to', 'notes', '--in-session', '--reactivate'],
      input: { text: '', to: 'notes', via: 'session', takenOver: false, reactivate: true },
    },
  ])('say uploads files in order before sending $options', async ({ options, input }) => {
    const files = ['package.json', 'tsconfig.json'];
    const paths = files.map((name) => fileURLToPath(new URL('../' + name, import.meta.url)));
    const entry = { seq: 8, to: 'notes' };
    const { api, calls, lines, print } = fixture([
      ['/api/attachments?name=package.json', { upload: { id: 'upl_a' } }, 201],
      ['/api/attachments?name=tsconfig.json', { upload: { id: 'upl_b' } }, 201],
      [`${CRD}/messages`, { entry }, 201],
    ]);
    await runBench(api, ['say', 'crd_1', ...options, ...paths.flatMap((path) => ['--file', path])], print);
    expect(calls.map((call) => call.body)).toEqual([
      ...paths.map((path) => new Uint8Array(readFileSync(path))),
      { ...input, attachments: ['upl_a', 'upl_b'] },
    ]);
    expect(JSON.parse(lines[0]!)).toEqual(entry);
  });

  it.each([['--in-session'], ['--reactivate'], ['--to', ''], ['--to']])(
    'say rejects an incomplete address (%j) before posting',
    async (...options) => {
      const { api, print } = fixture([]);
      const request = vi.spyOn(api, 'ok');
      await expect(runBench(api, ['say', 'crd_1', '原文', ...options], print)).rejects.toThrow('--to');
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['interrupt', 'interrupt_requested', 'coordinator_worker_not_working', '没有可打断的回合'],
    ['take-over', 'taken_over', 'coordinator_worker_taken_over', '已经接管'],
    ['hand-back', 'handed_back', 'coordinator_nothing_to_hand_back', '没有要交回的对话'],
  ])(
    '%s posts to the encoded Worker path and prints the request entry or reports the refusal',
    async (action, event, code, message) => {
      const path = `${CRD}/workers/notes%20%C3%BC/${action}`;
      const entry = { seq: 9, kind: 'system.event', content: { event, worker: 'notes ü' } };
      const { api, calls, lines, print } = fixture([
        [path, { rev: 3, entry }],
        [path, { error: { code, message } }, 409],
      ]);
      const args = [action, 'crd_1', 'notes ü'];
      await runBench(api, args, print);
      expect(lines.map((line) => JSON.parse(line))).toEqual([entry]);
      await expect(runBench(api, args, print)).rejects.toThrow(JSON.stringify({ error: { code, message } }));
      expect(calls).toEqual([
        { path, method: 'POST', body: action === 'hand-back' ? { summary: true } : undefined },
        { path, method: 'POST', body: action === 'hand-back' ? { summary: true } : undefined },
      ]);
      expect(lines).toHaveLength(1);
    },
  );

  it('reports the Server refusal when a message targets an archived Worker', async () => {
    const body = { error: { code: 'coordinator_worker_archived', message: 'Worker 已归档' } };
    const { api, lines, print } = fixture([[`${CRD}/messages`, body, 409]]);
    await expect(runBench(api, ['say', 'crd_1', '原文', '--to', 'notes', '--in-session'], print)).rejects.toThrow(
      JSON.stringify(body),
    );
    expect(lines).toEqual([]);
  });

  it('new accepts a model with an optional effort', async () => {
    const { api, calls, print } = fixture([['/api/coordinators', { summary: { id: 'crd_1' } }, 201]]);
    await runBench(api, ['new', 'prj_1', '--model', 'codex/sol:medium'], print);
    expect(calls[0]?.body).toEqual({
      projectId: 'prj_1',
      routerModel: { agent: 'codex', model: 'sol', effort: 'medium' },
    });
  });
  it.each([
    ['pi/anthropic/claude-sonnet-5-6:high', 'anthropic/claude-sonnet-5-6', 'high'],
    ['pi/anthropic/claude-sonnet-5-6:off', 'anthropic/claude-sonnet-5-6', 'off'],
    ['pi/openrouter/qwen/qwen3:free', 'openrouter/qwen/qwen3:free', null],
    ['pi/openrouter/qwen/qwen3:free:low', 'openrouter/qwen/qwen3:free', 'low'],
  ])('new 认得 Pi 的 %s：型号里可以有斜线和冒号', async (text, model, effort) => {
    const { api, calls, print } = fixture([['/api/coordinators', { summary: { id: 'crd_1' } }, 201]]);
    await runBench(api, ['new', 'prj_1', '--model', text], print);
    expect(calls[0]?.body).toEqual({ projectId: 'prj_1', routerModel: { agent: 'pi', model, effort } });
  });
  it.each(['pi/', 'pi/:high', 'pi/anthropic/claude-sonnet-5-6:'])('new 不接受 %s', async (text) => {
    const { api, calls, print } = fixture([]);
    await expect(runBench(api, ['new', 'prj_1', '--model', text], print)).rejects.toThrow('--model');
    expect(calls).toEqual([]);
  });
  it('new --in-project 选在项目里运行，仍只打印 Coordinator ID', async () => {
    const { api, calls, lines, print } = fixture([['/api/coordinators', { summary: { id: 'crd_1' } }, 201]]);
    await runBench(api, ['new', 'prj_1', '--in-project'], print);
    expect(calls).toEqual([
      { path: '/api/coordinators', method: 'POST', body: { projectId: 'prj_1', routerMode: 'in-project' } },
    ]);
    expect(lines).toEqual(['crd_1']);
  });

  it.each([
    [['switch-router', 'crd_1'], `${CRD}/router/switch-session`, 'POST', undefined, { rev: 2, switched: 'next' }],
    [
      ['switch-worker', 'crd_1', '研发/甲'],
      `${CRD}/workers/${encodeURIComponent('研发/甲')}/switch-session`,
      'POST',
      undefined,
      { rev: 3 },
    ],
    [['reload', 'crd_1'], `${CRD}/preference/reload`, 'POST', {}, { rev: 4, dropped: ['guidelines'] }],
    [['end', 'crd_1'], `${CRD}/end`, 'POST', undefined, { rev: 6 }],
    [['reopen', 'crd_1'], `${CRD}/reopen`, 'POST', undefined, { rev: 7 }],
  ] as const)('%j 走正式 HTTP 接口并打印回执', async (args, path, method, body, receipt) => {
    const { api, calls, lines, print } = fixture([[path, receipt]]);
    await runBench(api, [...args], print);
    expect(calls).toEqual([{ path, method, body }]);
    expect(lines.map((line) => JSON.parse(line))).toEqual([receipt]);
  });

  it('switch-worker 保留 Server 的拒绝原因', async () => {
    const { api, lines, print } = fixture([
      [
        `${CRD}/workers/writer/switch-session`,
        {
          error: { code: 'coordinator_switch_refused', message: '只能给 advisor 换会话' },
        },
        409,
      ],
    ]);
    await expect(runBench(api, ['switch-worker', 'crd_1', 'writer'], print)).rejects.toThrow('只能给 advisor 换会话');
    expect(lines).toEqual([]);
  });

  it.each([
    ['new', 'prj_1', '--unknown'],
    ['new', 'prj_1', '--in-project', 'extra'],
    ['mode', 'crd_1', 'unknown'],
    ['switch-worker', 'crd_1'],
    ['end', 'crd_1', 'extra'],
  ])('在发送请求前拒绝无效参数 %j', async (...args) => {
    const { api, print } = fixture([]);
    const request = vi.spyOn(api, 'ok');
    await expect(runBench(api, args, print)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('cancels selected Questions with the exact reason and no answers', async () => {
    const route = CRD + '/question-groups/8/cancel';
    const questions = [1, 2, 3].map((n) => ({ n, askedEntry: 8 }));
    const { api, calls, print } = fixture([
      [CRD, overview({ questions })],
      [route, { rev: 3 }],
    ]);
    await runBench(api, ['cancel-questions', 'crd_1', '--q', '2', '--q', '3', '--reason', '  过期\n'], print);
    expect(calls.at(-1)).toEqual({ path: route, method: 'POST', body: { numbers: [2, 3], reason: '  过期\n' } });
  });

  it('finds the Question group and submits two answers with the original text together', async () => {
    const route = CRD + '/question-groups/8/answer';
    const questions = [1, 2, 3].map((n) => ({ n, askedEntry: 8 }));
    const { api, calls, lines, print } = fixture([
      [CRD, overview({ questions })],
      [route, { rev: 3 }],
    ]);
    await runBench(
      api,
      ['answer', 'crd_1', '--q', '2', '--text', '  go\n', '--option', 'a', '--q', '3', '--text', '{{a}}'],
      print,
    );
    expect(calls).toEqual([
      { path: CRD, method: 'GET', body: undefined },
      {
        path: route,
        method: 'POST',
        body: {
          answers: [
            { n: 2, option: 'a', text: '  go\n' },
            { n: 3, text: '{{a}}' },
          ],
        },
      },
    ]);
    expect(JSON.parse(lines[0]!)).toEqual({ rev: 3 });
  });

  it('allows a whole group to be skipped and refuses to submit across groups', async () => {
    const route = CRD + '/question-groups/8/answer';
    const questions = [
      { n: 2, askedEntry: 8 },
      { n: 3, askedEntry: 9 },
    ];
    const { api, calls, print } = fixture([
      [CRD, overview({ questions })],
      [route, { rev: 3 }],
      [CRD, overview({ questions })],
    ]);
    await runBench(api, ['answer', 'crd_1', '--q', '2'], print);
    expect(calls.at(-1)).toEqual({ path: route, method: 'POST', body: { answers: [] } });
    await expect(runBench(api, ['answer', 'crd_1', '--q', '2', '--q', '3', '--option', 'a'], print)).rejects.toThrow(
      'Q3',
    );
    await expect(runBench(api, ['answer', 'crd_1', '--q', '2', '--q', '2'], print)).rejects.toThrow();
    expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
  });

  it('show prints recovery, clock and direct talk records and keeps every attempt for the latest ten blocks', async () => {
    const detail = {
      rev: 1,
      summary: { id: 'crd_1' },
      meta: { routerMode: 'isolated' },
      router: {
        ...router,
        session: { ...router.session, mode: 'in-project' },
        needsUser: true,
        reason: { code: 'session_lost', final: true },
        autoRetries: 2,
        switchRequested: true,
      },
      workers: [{ name: 'reader', switchRequested: true, sessions: [{ n: 1, endedReason: 'dead' }] }],
      workerStates: [
        {
          name: 'reader',
          failStreak: 1,
          failing: false,
          nextInputSwitch: 'requested',
          state: { state: 'waiting_user', waitingFor: 'conversation', since: 'now', reason: null },
          takeover: { since: 'now', talked: true },
          takeoverAsked: true,
          interruptible: false,
          stalled: { line: 'silent', since: '2026-12-11T04:00:00.000Z' },
        },
      ],
      reminders: [
        {
          id: 'R2',
          text: 'Check CI again',
          dueAt: '2026-12-11T04:10:00.000Z',
          createdAt: '2026-12-11T04:00:00.000Z',
        },
      ],
    };
    const blocks = Array.from({ length: 12 }, (_, i) => ({ n: i + 1 }));
    const attempts = Array.from({ length: 12 }, (_, i) => ({ n: i + 1 }));
    const stopped = { seq: 10, kind: 'system.event', content: { event: 'router_stopped', batch: 1, attempt: 1 } };
    const switched = {
      seq: 25,
      kind: 'system.event',
      content: { event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 },
    };
    const requested = { seq: 13, kind: 'system.event', content: { event: 'switch_requested', who: 'router' } };
    const builtin = {
      seq: 26,
      kind: 'router.call',
      content: { builtin: true, tool: 'Read', args: { path: 'README.md' } },
    };
    const regular = { seq: 27, kind: 'router.call', content: { tool: 'read_status' } };
    const due = {
      seq: 11,
      kind: 'system.event',
      content: {
        event: 'reminder_due',
        reminders: [{ id: 'R1', text: 'Check CI', dueAt: '2026-12-11T04:01:00.000Z' }],
      },
    };
    const idle = {
      seq: 12,
      kind: 'system.event',
      content: {
        event: 'worker_idle',
        worker: 'helper',
        since: '2026-12-11T04:00:00.000Z',
        tasks: [],
      },
    };
    const stalled = {
      seq: 28,
      kind: 'system.event',
      content: {
        event: 'worker_stalled',
        worker: 'reader',
        line: 'silent',
        activity: 'waiting for a command',
      },
    };
    const quiet = {
      seq: 29,
      kind: 'system.event',
      content: {
        event: 'quiet',
        count: 1,
        tasks: [{ id: 'T2', status: 'todo' }],
        workers: [],
      },
    };
    const interactions = ['questions_cancelled', 'handed_back', 'worker_reactivated', 'interrupt_requested'].map(
      (event, i) => ({ seq: 31 + i, kind: 'system.event', content: { event, worker: 'reader' } }),
    );
    const other = { seq: 30, kind: 'system.event', content: { event: 'coordinator_reopened' } };
    const { api, lines, print } = fixture([
      [CRD, overview(detail)],
      [
        `${CRD}/thread?limit=200`,
        {
          entries: [
            switched,
            { ...builtin, content: {}, truncated: true },
            regular,
            { ...stalled, content: {}, truncated: true },
            quiet,
            other,
            ...interactions,
          ],
          blocks: blocks.slice(5),
          hasBefore: true,
        },
      ],
      [`${CRD}/thread/26`, { entry: builtin }],
      [`${CRD}/thread/28`, { entry: stalled }],
      [
        `${CRD}/thread?before=25&limit=200`,
        { entries: [stopped, due, idle, requested], blocks: blocks.slice(0, 5), hasBefore: true },
      ],
      ...blocks.slice(2).map((block): [string, unknown] => [`${CRD}/blocks/${block.n}`, { block, attempts }]),
    ]);
    await runBench(api, ['show', 'crd_1'], print);
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        ...detail,
        status: {},
        recap: null,
        blocks: blocks.slice(2).map((block) => ({ ...block, attempts })),
        recentThreadEntries: [stopped, due, idle, requested, switched, builtin, stalled, quiet, ...interactions],
      },
    ]);
  });

  it('defaults 读取账号设置并逐项更新指定的 Worker 默认', async () => {
    const path = '/api/follow-up-agent-settings';
    const empty = { settings: { execute: null, review: null, verification: null, merge: null } };
    const execute = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' };
    const review = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null };
    const verification = { agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' };
    const updated = { settings: { execute, review, verification, merge: null } };
    const { api, calls, lines, print } = fixture([
      [path, empty],
      [path, { settings: { ...empty.settings, execute } }],
      [path, { settings: { ...empty.settings, execute, review } }],
      [path, updated],
    ]);
    await runBench(api, ['defaults'], print);
    await runBench(
      api,
      [
        'defaults',
        '--execute',
        'claude/claude-sonnet-5-5:high',
        '--review',
        'claude/claude-sonnet-5-5',
        '--verification',
        'codex/gpt-6.1-sol:high',
      ],
      print,
    );
    expect(calls).toEqual([
      { path, method: 'GET', body: undefined },
      { path, method: 'PUT', body: { kind: 'execute', selection: execute } },
      { path, method: 'PUT', body: { kind: 'review', selection: review } },
      { path, method: 'PUT', body: { kind: 'verification', selection: verification } },
    ]);
    expect(lines.map((line) => JSON.parse(line))).toEqual([empty, updated]);
  });

  it.each([
    ['格式错误', 'codex//high'],
    ['是 Pi，Issue 还不能用', 'pi/anthropic/claude-sonnet-5-6:high'],
    ['effort 写在斜线后面', 'codex/sol/high'],
    ['冒号后面是空的', 'codex/sol:'],
    ['Model 超长', `codex/${'m'.repeat(301)}:high`],
    ['Effort 超长', `codex/sol:${'e'.repeat(101)}`],
  ])('defaults 遇到后续选项%s时，在写入前报告它', async (_problem, invalid) => {
    const { api, print } = fixture([]);
    const request = vi.spyOn(api, 'ok');
    await expect(
      runBench(api, ['defaults', '--execute', 'claude/sonnet', '--verification', invalid], print),
    ).rejects.toThrow('--verification');
    expect(request).not.toHaveBeenCalled();
  });

  it('显示 Worker 的会话列表，分页时一直读选中的那条会话', async () => {
    const worker = {
      name: 'w ü',
      currentSession: { n: 2, id: 'as_current' },
      sessions: [
        { n: 1, id: 'as_old' },
        { n: 2, id: 'as_current' },
      ],
    };
    const path = `${CRD}/workers/w%20%C3%BC/items`;
    const { api, lines, print } = fixture([
      [CRD, overview({ workers: [worker], workerStates: [{ name: worker.name }] })],
      [
        `${path}?after=0&limit=200&session=2`,
        { sessionId: 'as_current', items: [{ id: 17, data: { text: '第一段' } }], hasMore: true },
      ],
      [
        `${path}?after=17&limit=200&session=2`,
        { sessionId: 'as_current', items: [{ id: 25, data: { text: '第二段' } }], hasMore: false },
      ],
    ]);
    await runBench(api, ['worker', 'crd_1', worker.name], print);
    expect(lines.join('\n')).toMatch(/as_old[\s\S]*as_current[\s\S]*第一段[\s\S]*第二段/);
  });

  it('export 输出一个 JSON 数组，保留每一页的完整 entry', async () => {
    const entries = [
      { seq: 3, content: { text: '  第一条\n' }, links: [] },
      { seq: 9, kind: 'router.call' },
    ];
    const { api, lines, print } = fixture([
      [
        CRD + '/thread?after=0&limit=200',
        { entries: [{ ...entries[0], truncated: true, content: { text: 'preview' } }], hasAfter: true },
      ],
      [CRD + '/thread/3', { entry: entries[0] }],
      [CRD + '/thread?after=3&limit=200', { entries: entries.slice(1), hasAfter: false }],
      [CRD + '/thread?after=0&limit=200', { entries: [], hasAfter: false }],
    ]);
    await runBench(api, ['export', 'crd_1'], print);
    await runBench(api, ['export', 'crd_1'], print);
    expect(lines.map((line) => JSON.parse(line))).toEqual([entries, []]);
  });

  it('watch 补完各页、按游标续读、为每次尝试和状态变化各打印一次', async () => {
    const pending = { seq: 1, from: 'user', kind: 'user.message', expects: 'reply', content: { text: '请检查' } };
    const call = {
      seq: 2,
      from: 'router',
      kind: 'router.call',
      expects: null,
      content: { tool: 'open_worker', args: { agent: 'codex' }, result: '已开 Worker' },
    };
    const block = { n: 1, state: 'processing', inputs: { count: 1, firstSeq: 1, lastSeq: 1 } };
    const firstAttempt = { block, attempts: [{ n: 1 }] };
    const retried = { block, attempts: [{ n: 1 }, { n: 2 }] };
    const answer = {
      seq: 3,
      from: 'user',
      kind: 'user.answer',
      expects: 'reply',
      links: ['Q2'],
      content: { text: ' 原样 ' },
    };
    const nextRouter = { ...router, state: 'processing', currentBlock: 1 };
    const { api, lines, print } = fixture([
      [CRD, overview({ router: { ...router, currentBlock: 1 } })],
      [`${CRD}/thread?after=0&limit=200`, { entries: [pending], blocks: [block], hasAfter: true }],
      [`${CRD}/thread?after=1&limit=200`, { entries: [call, answer], blocks: [block], hasAfter: false }],
      [`${CRD}/blocks/1`, firstAttempt],
      [CRD, overview({ router: nextRouter })],
      [`${CRD}/thread?after=3&limit=200`, { entries: [], blocks: [], hasAfter: false }],
      [`${CRD}/blocks/1`, retried],
      [CRD, overview({ router: nextRouter })],
      [`${CRD}/thread?after=3&limit=200`, { entries: [], blocks: [], hasAfter: false }],
      [`${CRD}/blocks/1`, retried],
    ]);
    const stop = new Error('stop watch');
    const pause = vi.fn(async (_ms: number) => {
      if (pause.mock.calls.length === 3) throw stop;
    });
    await expect(runBench(api, ['watch', 'crd_1'], print, pause)).rejects.toBe(stop);
    expect(lines.filter((line) => line.startsWith('Router '))).toHaveLength(2);
    expect(lines.filter((line) => line.startsWith('batch '))).toEqual([
      'batch #1 第 1 次尝试，输入 1 条（E:1）',
      'batch #1 第 2 次尝试，输入 1 条（E:1）',
    ]);
    expect(lines.join('\n')).toMatch(
      /E:1 user user.message 待送[\s\S]*E:2 router router.call 不送[\s\S]*codex[\s\S]*已开 Worker/,
    );
    expect(lines).toContainEqual(expect.stringContaining('E:3 user user.answer Q2 待送'));
    expect(pause.mock.calls).toEqual([[1000], [1000], [1000]]);
  });
});
