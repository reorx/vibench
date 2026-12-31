// What a Coordinator's Router and Workers load at the start, in tokens, and how often each tool is used.
//
//   mise exec -- bun kb/docs/session-context/measure.ts [--write] [--json <file>]
//        [--db <sqlite>] [--since YYYY-MM-DD] [--model <claude model>]
//
// Prints the tables of index.md; --write puts them between its <!-- measure --> marks. About a minute.
//
// Tokens: a real claude is started with the options of the latest Router and Workers in --db (read only), and the
// tool tables of this checkout behind a local MCP server. claude counts each part with the token-count API
// (getContextUsage). No input is sent, so no model turn runs. Needs the claude login of this machine.
// Uses: the Router's calls from --db, the Workers' from the transcripts of their Claude sessions.
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { query } from '../../../apps/dispatcher/node_modules/@anthropic-ai/claude-agent-sdk';
import { ClaudeGuard } from '../../../apps/dispatcher/src/agents/claude/guard.ts';
import { SdkDriver } from '../../../apps/dispatcher/src/agents/claude/sdk-driver.ts';
import { resolveClaudePath } from '../../../apps/dispatcher/src/config.ts';
import { createLogger } from '../../../apps/dispatcher/src/log.ts';
import { claudeProxy } from '../../../apps/dispatcher/test/support/claude-proxy.ts';
import { coordinatorIssueTools } from '../../../apps/server/src/domain/coordinator-issues.ts';
import { routerLaunch as composeRouter } from '../../../packages/coordinator/src/composer/launch.ts';
import { createCoordinators } from '../../../packages/coordinator/src/index.ts';
import { crdCoordinators } from '../../../packages/coordinator/src/schema.ts';
import { memoryDb } from '../../../packages/coordinator/test/support/db.ts';
import { asSessions, createSessions } from '../../../packages/sessions/src/index.ts';
import { FakeRunner } from '../../../packages/sessions/src/testing.ts';

const { values } = parseArgs({
  options: {
    db: { type: 'string', default: join(homedir(), '.vibench/data/vibench.sqlite') },
    since: { type: 'string', default: new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10) },
    model: { type: 'string', default: 'claude-opus-5-6' },
    json: { type: 'string' },
    write: { type: 'boolean', default: false },
  },
});
const repo = resolve(import.meta.dirname, '../../..');
// Usually runs inside a claude session: its variables must not reach the one started here.
for (const name of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC_|HERDR_)/.test(name)) delete process.env[name];

type Tool = { name: string };
type Usage = {
  totalTokens: number;
  categories: { id: string; tokens: number; kind: string }[];
  mcpTools: { name: string; serverName: string; tokens: number; isLoaded?: boolean }[];
  mcpInstructions?: { tokens: number }[];
  memoryFiles: { tokens: number }[];
};

// ---------- the tool tables of this checkout ----------

/** As packages/coordinator/scripts/dump-tools.ts, with what the Server adds: Issues, worktrees, notify_router. */
async function toolTables() {
  const { db, client } = await memoryDb();
  const now = () => new Date();
  const runner = new FakeRunner();
  const sessions = createSessions({
    db,
    now,
    newId: () => `as_${randomUUID()}`,
    newUuid: randomUUID,
    secret: 'measure',
    runner,
    serverUrl: () => 'http://127.0.0.1:4620',
    claudeBlocked: () => false,
    recordQuota: () => {},
    declineRequest: () => ({}),
    codexDeclined: () => '',
  } as never);
  const unused = {} as never;
  const coordinators = createCoordinators(
    {
      db,
      now,
      timeZone: () => 'UTC',
      newId: () => 'crd_measure',
      random: () => 0.5,
      sessions,
      routerDir: () => '/sandbox/router',
      claudeRuntime: () => undefined,
      worktrees: { usable: () => true },
    } as never,
    { tools: coordinatorIssueTools(unused, unused, unused, unused, now, () => false) },
  );
  try {
    runner.device('measure').connect(sessions);
    const selection = { agent: 'claude', model: null, effort: null } as const;
    const coordinatorId = coordinators.create({
      hostTag: 'measure',
      createdBy: 'measure',
      deviceId: 'measure',
      cwd: '/sandbox',
      routerMode: 'isolated',
      defaults: { router: selection, default: selection },
    } as never);
    db.update(crdCoordinators)
      .set({ features: { notify_router: true, worker_messages: true } })
      .run();
    coordinators.say(coordinatorId, 'List the tools.');
    await setImmediate();
    const router = { coordinatorId, sessionId: runner.of('start')[0]!.target };
    const worker = (args: Record<string, unknown>) => {
      const opened = coordinators.callTool(router, 'open_worker', { ...args, message: 'List the tools.' });
      if (!opened.ok) throw new Error(opened.reason);
      const sessionId = coordinators.worker(coordinatorId, args.name as string)!.sessions.at(-1)!.sessionId;
      return { coordinatorId, sessionId };
    };
    coordinators.say(coordinatorId, '/btw List the tools.');
    const btw = { coordinatorId, sessionId: coordinators.worker(coordinatorId, 'btw')!.sessions.at(-1)!.sessionId };
    const callers = {
      btw,
      router,
      worker: worker({ name: 'worker' }),
      plan: worker({ name: 'plan', role: 'plan', can_write_tasks: true }),
    };
    // Keep the live prompt, but take tool settings from the current composers, even before upgrading live.
    const launches = new Map(
      db
        .select()
        .from(asSessions)
        .all()
        .map(({ id, launch }) => [id, launch]),
    );
    const tables: Record<string, Tool[]> = {};
    for (const [name, caller] of Object.entries(callers)) {
      const tools = coordinators.toolsFor(caller);
      tables[name] = tools;
      tables[name + '-before'] = tools.map(({ _meta, ...tool }) => tool);
    }
    const row = db.select().from(crdCoordinators).get()!;
    const inProject = composeRouter(row, 'in-project', repo, undefined, undefined, true).launch!;
    return {
      tables,
      btwLaunch: launches.get(btw.sessionId)!,
      inProject,
      options: (name: keyof typeof callers) => launches.get(callers[name].sessionId)!.claudeTools,
    };
  } finally {
    coordinators.close();
    sessions.close();
    client.close();
  }
}

// ---------- the sessions to copy, and how often tools are used ----------

const live = new Database(values.db!, { readonly: true });
const sessionsOf = (table: 'crd_router_sessions' | 'crd_worker_sessions') =>
  live
    .query(
      `select s.launch, s.transcript_path path from ${table} x join as_replica_sessions s on s.id = x.session_id
       where s.agent = 'claude' and x.started_at >= ? order by x.started_at desc`,
    )
    .all(values.since!) as { launch: string; path: string | null }[];

function launchOf(rows: { launch: string }[], fits: (launch: Record<string, unknown>) => boolean) {
  for (const row of rows) {
    const { mcpServers: _, ensureCwd: __, cliEnv: ___, claudeTools: ____, ...launch } = JSON.parse(row.launch);
    if (fits(launch)) return launch;
  }
  throw new Error(`no such Claude session since ${values.since}`);
}

/** Sessions that called each tool, and the calls. */
type Uses = { sessions: number; of: Map<string, { sessions: number; calls: number }> };

function routerUses(): Uses {
  const rows = live
    .query(
      `select json_extract(content, '$.tool') tool, count(*) calls, count(distinct session_id) sessions from crd_entries
       where kind = 'router.call' and at >= ? and coalesce(json_extract(content, '$.builtin'), 0) = 0 group by 1`,
    )
    .all(values.since!) as { tool: string; calls: number; sessions: number }[];
  const { n } = live
    .query(`select count(distinct session_id) n from crd_entries where kind = 'router.call' and at >= ?`)
    .get(values.since!) as { n: number };
  return { sessions: n, of: new Map(rows.map(({ tool, ...use }) => [tool, use])) };
}

function workerUses(rows: { path: string | null }[]): Uses {
  const uses: Uses = { sessions: 0, of: new Map() };
  for (const { path } of rows) {
    if (!path || !existsSync(path)) continue;
    uses.sessions++;
    const here = new Map<string, number>();
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.includes('"tool_use"')) continue;
      const entry = JSON.parse(line);
      if (entry.type !== 'assistant' || entry.isSidechain) continue;
      for (const block of entry.message.content)
        if (block.type === 'tool_use') here.set(block.name, (here.get(block.name) ?? 0) + 1);
    }
    for (const [name, calls] of here) {
      const use = uses.of.get(name) ?? { sessions: 0, calls: 0 };
      uses.of.set(name, { sessions: use.sessions + 1, calls: use.calls + calls });
    }
  }
  return uses;
}

// ---------- counting ----------

const { tables, options, inProject, btwLaunch } = await toolTables();
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const { id, method, params } = (await request.json()) as {
      id?: number;
      method: string;
      params?: Record<string, unknown>;
    };
    if (id === undefined) return new Response(null, { status: 202 });
    const answer = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
    if (method === 'initialize')
      return answer({
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        serverInfo: { name: 'coordinator', version: '1.0' },
        capabilities: { tools: {} },
      });
    if (method === 'tools/list') return answer({ tools: tables[new URL(request.url).pathname.slice(1)] });
    return method === 'ping'
      ? answer({})
      : Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'only lists tools' } });
  },
});
const claude = resolveClaudePath(undefined, process.env.PATH);
if (!claude) throw new Error('claude not found');
const guard = new ClaudeGuard();
guard.start();
const empty = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-measure-')));

async function usage(
  launch: Record<string, unknown>,
  table: string | null,
  cwd: string,
  without: string[] = [],
): Promise<Usage> {
  let started!: ReturnType<typeof query>;
  const driver = new SdkDriver(
    () => claude,
    createLogger('error'),
    'vibench-dispatcher/measure',
    ({ prompt, options }) =>
      (started = query({
        prompt,
        options: { ...options, disallowedTools: [...(options?.disallowedTools ?? []), ...without] },
      })),
    guard,
    claudeProxy(),
  );
  const session = await driver.create(
    {
      permissions: 'full',
      cwd,
      planMode: false,
      model: values.model,
      env: { VIBENCH_MCP_TOKEN: 'measure' },
      ...launch,
      ...(table && {
        mcpServers: [{ name: 'coordinator', url: server.url.href + table, bearerTokenEnv: 'VIBENCH_MCP_TOKEN' }],
      }),
    } as never,
    () => {},
  );
  try {
    // The user's own MCP servers come later: wait for them, so that the cases compare.
    for (let i = 0; i < 20 && (await started.mcpServerStatus()).some(({ status }) => status === 'pending'); i++)
      await Bun.sleep(500);
    const result = (await started.getContextUsage({ detail: 'full' })) as unknown as Usage;
    if (table && result.mcpTools.filter((tool) => tool.serverName === 'coordinator').length !== tables[table]!.length)
      throw new Error(`incomplete tool list for ${table}`);
    return result;
  } finally {
    await session.stop();
  }
}

async function pool<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const one = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await run(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: size }, one));
  return results;
}

/** The built-in tools a Worker always has. Their text depends on which others are there, so: what goes without it. */
const BUILT_IN = ['Agent', 'Read', 'Edit', 'Write'];
const workerRows = sessionsOf('crd_worker_sessions');
const routerBase = launchOf(sessionsOf('crd_router_sessions'), ({ builtinTools }) => builtinTools === 'none');
const workerBase = launchOf(workerRows, ({ builtinTools }) => builtinTools === 'all');
const routerLaunch = { ...routerBase, claudeTools: options('router') };
const workerLaunch = { ...workerBase, claudeTools: options('worker') };
const planLaunch = { ...workerBase, claudeTools: options('plan') };
const text = (systemPrompt: string) => ({
  systemPrompt,
  loadSettings: false,
  builtinTools: 'none',
  interactive: false,
});
const projectLaunch = { ...routerBase, ...inProject };
const cases = {
  btw: () => usage(btwLaunch, 'btw', repo),
  oldBtw: () => usage(btwLaunch, 'btw-before', repo),
  router: () => usage(routerLaunch, 'router', empty),
  worker: () => usage(workerLaunch, 'worker', repo),
  plan: () => usage(planLaunch, 'plan', repo),
  oldRouter: () => usage(routerBase, 'router-before', empty),
  oldWorker: () => usage(workerBase, 'worker-before', repo),
  oldPlan: () => usage(workerBase, 'plan-before', repo),
  project: () => usage(projectLaunch, 'router', repo),
  oldProject: () => usage({ ...projectLaunch, claudeTools: undefined }, 'router-before', repo),
  append: () => usage(text(workerBase.systemAppend), null, empty),
  agentsMd: () => usage(text(readFileSync(join(repo, 'AGENTS.md'), 'utf8')), null, empty),
};
const samples = Object.fromEntries(
  await pool(Object.entries(cases), 6, async ([name, run]) => [name, await run()]),
) as Record<keyof typeof cases, Usage>;
const { btw, oldBtw, router, worker, plan, oldRouter, oldWorker, oldPlan, project, oldProject, append, agentsMd } =
  samples;
const without = await pool(BUILT_IN, 6, (name) => usage(planLaunch, 'plan', repo, [name]));
await server.stop(true);
rmSync(empty, { recursive: true });

// ---------- the tables ----------

/** What each tool is for, in the words of index.md. A new tool shows up as 「？」 until it is written here. */
const WHAT: Record<string, string> = {
  add_task_note: '给手上的 Task 记进度',
  archive_worker: '归档 Worker',
  ask_user: '向用户提问',
  cancel_question: '取消问题',
  cancel_reminder: '取消提醒',
  comment_issue: '给 Issue 留评论',
  create_issue: '新建 Issue',
  create_task: '建 Task',
  create_worktree: '建 worktree',
  drop_task: '丢弃 Task',
  get_overview_materials: '`/overview` 取材料',
  get_recap_materials: '`/recap` 取材料',
  initial_instructions: '看配置文件的写法和可用模型',
  interrupt_worker: '打断 Worker',
  list: '列出各类记录',
  list_issues: '列出 Issue',
  message_worker: '给 Worker 发话',
  mute_check: '静音检查',
  notify_router: '回合中叫醒 Router',
  open_flag: '开 Flag',
  open_worker: '开 Worker',
  propose_questions: '提议问题',
  read: '按编号读记录',
  read_issue: '读 Issue',
  read_issue_file: '读 Issue 的材料',
  read_status: '读 Status',
  record_decision: '记决定',
  remove_worktree: '删 worktree',
  request_review: '请用户审阅文件',
  search: '搜 Thread',
  set_issue_state: '关掉或重开 Issue',
  broadcast_models: '确认后把全局配置副本应用到所有开着的 Coordinator',
  set_preference: '改这个 Coordinator 的配置',
  set_reminder: '设提醒',
  set_task_status: '改 Task 状态、加记录',
  submit_artifact: '交文件',
  update_flag: '更新 Flag',
  use_worktree: '登记使用 worktree',
  withdraw_review: '撤回审阅',
  write_overview: '写 Overview 卡片',
  write_recap: '写 Recap 卡片',
  write_status: '写标题、目标和进展',
};
const PREFIX = 'mcp__coordinator__';
const thousands = (n: number) => n.toLocaleString('en-US');
const sum = (list: { tokens: number }[]) => list.reduce((total, { tokens }) => total + tokens, 0);
const category = (of: Usage, id: string) => sum(of.categories.filter((c) => c.id === id && c.kind === 'used'));
const own = (of: Usage) => of.mcpTools.filter(({ name }) => name.startsWith(PREFIX));
const loaded = (of: Usage) => own(of).filter(({ isLoaded }) => isLoaded !== false);
const usedBy = (uses: Uses, name: string) => {
  const { sessions = 0, calls = 0 } = uses.of.get(name) ?? {};
  return `${Math.round((100 * sessions) / uses.sessions)}%（${sessions}）| ${thousands(calls)}`;
};
const table = (head: string, rows: string[]) =>
  [
    `| ${head} |`,
    `|${head
      .split('|')
      .map((_, i) => (i ? '---:|' : '---|'))
      .join('')}`,
    ...rows.map((row) => `| ${row} |`),
  ].join('\n');

const uses = { router: routerUses(), worker: workerUses(workerRows) };
const toolRows = (of: Usage, by: Uses, called: (name: string) => string) =>
  [...own(of)]
    .sort((a, b) => b.tokens - a.tokens)
    .map(({ name, tokens, isLoaded }) => {
      const short = name.slice(PREFIX.length);
      return `\`${short}\` ${WHAT[short] ?? '？'} | ${isLoaded === false ? '按需' : '常驻'} | ${thousands(tokens)} | ${usedBy(by, called(short))}`;
    });
const others = (of: Usage) =>
  sum(of.mcpTools.filter(({ name, isLoaded }) => !name.startsWith(PREFIX) && isLoaded !== false)) +
  sum(of.mcpInstructions ?? []);
const version = Bun.spawnSync([claude, '--version']).stdout.toString().split(' ')[0];
// The list of deferred names costs tokens too. Claude counts it in messages even with no input.
const previous = new Map([
  [router, oldRouter],
  [worker, oldWorker],
  [plan, oldPlan],
  [btw, oldBtw],
  [project, oldProject],
]);
const names = (of: Usage) => category(of, 'messages') - category(previous.get(of) ?? of, 'messages');
const parts: [string, (of: Usage) => number, boolean][] = [
  ['系统提示词（Worker 含 Claude Code 自己的和 Vibench 追加的）', (of) => category(of, 'system_prompt'), true],
  ['Vibench 常驻工具的说明', (of) => sum(loaded(of)), true],
  ['按需工具的名字（空会话的消息增量）', names, true],
  ['Claude Code 的内置工具', (of) => category(of, 'system_tools'), true],
  ['项目的 `AGENTS.md`', () => category(agentsMd, 'system_prompt'), false],
  ['用户的说明和记忆', (of) => sum(of.memoryFiles), true],
  ['skill 和子 Agent 的列表', (of) => category(of, 'skills') + category(of, 'agents'), true],
  ['用户自己接的 MCP 服务', others, true],
];
const start = (of: Usage, inRepo: boolean) => parts.map(([, tokens, both]) => (both || inRepo ? tokens(of) : 0));
const columns = [start(router, false), start(worker, true), start(plan, true), start(btw, true)];
const total = (tokens: number[]) => tokens.reduce((a, b) => a + b, 0);
const before = {
  router: total(start(oldRouter, false)),
  worker: total(start(oldWorker, true)),
  inProject: total(start(oldProject, true)),
};
const after = { router: total(columns[0]!), worker: total(columns[1]!), inProject: total(start(project, true)) };
const counts = (of: Usage) => `${loaded(of).length} 个常驻、${own(of).length - loaded(of).length} 个按需`;
const report = [
  `量于 ${new Date().toISOString().slice(0, 10)}，代码 \`${Bun.spawnSync(['git', '-C', repo, 'describe', '--always', '--dirty=+本地改动']).stdout.toString().trim()}\`，Claude Code ${version}，按 \`${values.model}\` 数。使用次数从 ${values.since} 起。`,
  '',
  '### 开工前就占着的',
  '',
  table('部分 | Router | Worker | plan 的 Worker | /btw 的 Worker', [
    ...parts.map(([name], i) =>
      [name, ...columns.map((column) => (column[i] ? thousands(column[i]!) : '—'))].join(' | '),
    ),
    ['**合计**', ...columns.map((column) => `**${thousands(total(column))}**`)].join(' | '),
  ]),
  '',
  `Vibench 追加给 Worker 的说明占其中 ${thousands(category(append, 'system_prompt'))}。`,
  '',
  `同一份配置下，改回全部常驻并恢复原来的内置工具，Router 是 ${thousands(before.router)}，Worker 是 ${thousands(before.worker)}。现在分别少 ${thousands(before.router - after.router)} 和 ${thousands(before.worker - after.worker)}。在项目里开的 Router 少 ${thousands(before.inProject - after.inProject)}。按需工具的说明只在取用时计入，下面列出取一次的 token。`,
  '',
  `### Router 的 ${own(router).length} 个工具（${counts(router)}）`,
  '',
  table(
    '工具 | 加载 | token | 用过的会话 | 调用次数',
    toolRows(router, uses.router, (name) => name),
  ),
  '',
  `### Worker 的 ${own(plan).length} 个 Vibench 工具（${counts(plan)}）`,
  '',
  '`create_task`、`drop_task` 只有能写 Task 的 Worker（默认是 `plan`）有。',
  '',
  table(
    '工具 | 加载 | token | 用过的会话 | 调用次数',
    toolRows(plan, uses.worker, (name) => PREFIX + name),
  ),
  '',
  `### /btw 的 ${own(btw).length} 个 Vibench 工具（${counts(btw)}）`,
  '',
  table(
    '工具 | 加载 | token',
    own(btw).map(
      ({ name, tokens, isLoaded }) =>
        `\`${name.slice(PREFIX.length)}\` | ${isLoaded === false ? '按需' : '常驻'} | ${thousands(tokens)}`,
    ),
  ),
  '',
  '### Worker 的内置工具（Claude）',
  '',
  '说明文字随同场的其他工具变化，这里是去掉它能省下的。`Bash`、`Skill`、`ToolSearch` 去掉以后别的说明会变长，不列。',
  '',
  table(
    '工具 | token | 用过的会话 | 调用次数',
    BUILT_IN.map((name, i) => ({
      name,
      tokens: category(plan, 'system_tools') - category(without[i]!, 'system_tools'),
    }))
      .sort((a, b) => b.tokens - a.tokens)
      .map(({ name, tokens }) => `\`${name}\` | ${thousands(tokens)} | ${usedBy(uses.worker, name)}`),
  ),
].join('\n');
console.log(report);

if (values.json)
  writeFileSync(
    values.json,
    JSON.stringify(
      {
        router,
        worker,
        plan,
        append,
        agentsMd,
        project,
        before,
        after,
        without: Object.fromEntries(BUILT_IN.map((name, i) => [name, without[i]])),
        uses: Object.fromEntries(
          Object.entries(uses).map(([who, { sessions, of }]) => [who, { sessions, of: Object.fromEntries(of) }]),
        ),
        what: WHAT,
      },
      null,
      1,
    ),
  );
if (values.write) {
  const file = join(import.meta.dirname, 'index.md');
  const [START, END] = ['<!-- measure: start -->', '<!-- measure: end -->'];
  const old = readFileSync(file, 'utf8');
  if (!old.includes(START) || !old.includes(END)) throw new Error(`no ${START} … ${END} in ${file}`);
  writeFileSync(file, `${old.split(START)[0]}${START}\n${report}\n${END}${old.split(END)[1]}`);
}
process.exit(0);
