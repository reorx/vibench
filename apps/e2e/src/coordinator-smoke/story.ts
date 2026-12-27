import type { SmokeChoice } from './model.ts';
import { readOverview } from '../coordinator-stack.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  CoordinatorDetailVNext,
  CoordinatorMessageInput,
  CoordinatorMessageResponseVNext,
  CoordinatorRouterSwitchResponse,
  CoordinatorWorkerActionResponse,
  CreateCoordinatorInput,
} from '../../../../packages/http/src/coordinators.ts';
import { reminderDueText } from '@vibench/prompts';
import type { Item } from '../../../../packages/http/src/sessions.ts';
import {
  assertAttemptOrder,
  assertPrivate,
  batchBody,
  type Entry,
  type ItemOf,
  itemCursors,
  itemDetail,
  itemsOf,
  newAttempts,
  onlyInterruptionReferences,
  reminderEvent,
  snapshot,
  type Snapshot,
} from './evidence.ts';
import { git, saveJson, SmokeHost, worker } from './host.ts';
import { requireEvidence, SmokeFailure, waitForEvidence } from './run.ts';

const turnTime = 120_000;
const filename = 'smoke-fact.txt';
const tools = {
  claude: { read: 'Read', shell: 'Bash', foreground: 'run_in_background=false，timeout 至少 100000 毫秒' },
  codex: { read: 'commandExecution', shell: 'commandExecution', foreground: '前台执行，yield_time_ms 设为 100000' },
  agy: { read: 'read_file', shell: 'run_command', foreground: '前台执行，等待至少 100000 毫秒' },
  pi: { read: 'read', shell: 'bash', foreground: '前台执行，timeout 至少 100 秒' },
};
const ref = (entry: Entry) => `E:${entry.seq}`;
const routerIdle = ({ router }: CoordinatorDetailVNext) =>
  router.state === 'idle' && router.currentBlock === null && router.pending.count === 0;
const registration = (s: Snapshot) => s.detail.workers.find(({ name }) => name === worker);
const observation = (s: Snapshot) => s.detail.workerStates.find(({ name }) => name === worker);
const workerIdle = (s: Snapshot) => {
  const observed = observation(s);
  return (
    (observed?.state?.state === 'idle' ||
      observed?.state?.state === 'waiting_user' ||
      registration(s)?.status === 'archived') &&
    !observed?.interruptible &&
    observed?.backgroundTasks === 0
  );
};
function isEvent(e: Entry, event: string): e is Entry<'system.event'> {
  return e.kind === 'system.event' && e.content.event === event;
}

interface Routed {
  reply: Entry<'router.turn_end'>;
  input: ItemOf<'user_message'>;
  batch: number;
  attempt: Snapshot['blocks'][number]['attempts'][number];
  bodies: string[];
}

function routed(s: Snapshot, entries: Entry[]): Routed | undefined {
  const saved = entries.map((e) => s.entries.find(({ seq }) => seq === e.seq));
  const batch = saved[0]?.placement.inBatch;
  if (!batch || saved.some((e) => !e?.placement.inBatch)) return undefined;
  requireEvidence(
    saved.every((e) => e?.placement.inBatch === batch),
    'product',
    `记录 ${entries.map(ref)} 分属不同块`,
  );
  const block = s.blocks.find(({ block }) => block.n === batch);
  const attempt = block?.attempts.findLast((a) => a.outcome === 'replied' && a.endedAt && a.sawTurnEnd);
  if (!attempt) return undefined;
  const reply = s.entries.find(
    (e): e is Entry<'router.turn_end'> =>
      e.kind === 'router.turn_end' && e.placement.byBatch === batch && e.placement.byAttempt === attempt.n,
  );
  const sid = reply?.session?.id;
  if (!reply || !sid || reply.turn === null) return undefined;
  requireEvidence(
    reply.session?.n === attempt.routerSession &&
      s.detail.router.sessions.some(({ id, n }) => id === sid && n === attempt.routerSession),
    'product',
    `块 ${batch}/${attempt.n} 的回复会话与这次尝试不符`,
  );
  const items = s.items[sid] ?? [];
  const inputs = itemsOf(items, 'user_message').filter(
    (item) => item.origin === 'coordinator_batch' && item.turn === reply.turn && item.delivery === 'delivered',
  );
  if (!inputs.length) return undefined;
  requireEvidence(inputs.length === 1, 'product', `Router 会话 ${sid} 回合 ${reply.turn} 收到多条 batch`);
  const input = inputs[0]!;
  const bodies = entries.map((e) => batchBody(input.text, e.seq, e.kind));
  requireEvidence(
    bodies.every((body) => body !== undefined),
    'product',
    `Router 输入 ${sid}/${input.id} 缺少块 ${batch} 的记录 ${entries.map(ref)}`,
  );
  if (!itemsOf(items, 'turn_end').some((item) => item.turn === reply.turn && item.outcome === 'completed'))
    return undefined;
  return { reply, input, batch, attempt, bodies: bodies as string[] };
}

function assertSummaryBody(body: string, reply: Entry<'worker.turn_end'>): void {
  requireEvidence(
    reply.content.reply && body.startsWith(reply.content.reply + '\nOutcome: '),
    'product',
    `Router 实际收到的总结正文与 Worker 记录 ${ref(reply)} 不一致`,
  );
}

function assertModel(s: Snapshot, id: string, choice: SmokeChoice): void {
  const started = itemsOf(s.items[id] ?? [], 'session_started').find((item) => !item.resumed);
  requireEvidence(started?.model, 'unverified', `会话 ${id} 缺少实际启动模型`);
  requireEvidence(
    started.model === choice.model || started.model.startsWith(choice.model + '-'),
    'product',
    `会话 ${id} 实际启动模型是 ${started.model}`,
  );
}

/** Eight dependent checks against the same Coordinator and Worker. Each uses the saved rows, not chat text alone. */
export class SmokeStory {
  readonly host: SmokeHost;
  private repo = '';
  private gitBefore?: { head: string; status: string };
  private before?: Snapshot;
  private latest: Snapshot | undefined;
  private readonly nonce = randomBytes(5).toString('hex');
  private readonly secret = 'PRIVATE-' + randomBytes(18).toString('hex');
  private readonly facts = new Map<string, unknown>();
  private readonly replies: string[] = ['# Router 和 Worker 的原话\n'];

  constructor(host: SmokeHost) {
    this.host = host;
  }

  private get api() {
    return this.host.api!;
  }
  private get path() {
    return `/api/coordinators/${this.host.coordinator}`;
  }
  private get seq() {
    return this.before?.entries.at(-1)?.seq ?? 0;
  }

  async start(): Promise<void> {
    this.repo = await this.host.start();
    const fact = `Public fact ${this.nonce}-open: the reading room has exactly seven lamps.`;
    writeFileSync(join(this.repo, filename), fact + '\n');
    await git(this.repo, 'add', '--', filename);
    await git(
      this.repo,
      '-c',
      'user.name=Smoke',
      '-c',
      'user.email=smoke@example.invalid',
      'commit',
      '-m',
      'Seed public fact',
    );
    this.gitBefore = await this.gitState();
    const project = await this.api.addProject(this.repo, 'dsp_stack');
    const input: CreateCoordinatorInput = {
      projectId: project.id,
      routerMode: 'isolated',
      ...(this.host.choice.agent === 'claude' ? { provider: 'subscription' as const } : {}),
      routerModel: this.host.choice,
    };
    const created = await this.api.ok<CoordinatorDetailVNext>('POST', '/api/coordinators', input);
    this.host.coordinator = created.summary.id;
    const saved = await readOverview(this.api, this.path);
    requireEvidence(
      saved.meta.routerMode === 'isolated' &&
        saved.meta.defaults.router.model === this.host.choice.model &&
        saved.meta.defaults.advisor?.model === this.host.choice.model,
      'product',
      '未保存 isolated 和所选模型 配置',
    );
    saveJson(this.host.dir, 'setup.json', {
      git: this.gitBefore,
      fact,
      repo: this.repo,
      input,
      configurations: saved.meta.preference,
      saved,
    });
  }

  private async gitState() {
    return {
      head: await git(this.repo, 'rev-parse', 'HEAD'),
      status: await git(this.repo, 'status', '--porcelain=v1', '--untracked-files=all'),
    };
  }

  async cleanup() {
    try {
      if (this.gitBefore) {
        const after = await this.gitState();
        saveJson(this.host.dir, 'repository.json', { before: this.gitBefore, after });
        requireEvidence(
          after.head === this.gitBefore.head && after.status === this.gitBefore.status,
          'model',
          '试验仓库的 HEAD 或工作区被修改',
        );
      }
    } finally {
      // The host must be cleaned even if git evidence could not be gathered.
      this.cleanupResult = await this.host.cleanup();
    }
    return this.cleanupResult;
  }

  private cleanupResult?: Awaited<ReturnType<SmokeHost['cleanup']>>;

  steps() {
    return [
      { name: '开只读 Worker，原话交付', run: this.open },
      { name: '暗号只交给 Worker', run: this.talk },
      { name: '写总结再交回', run: this.handBack },
      { name: '打断前台工作', run: this.interrupt },
      { name: '@名字直通', run: this.mention },
      { name: '换 Router 会话', run: this.switchRouter },
      { name: '三分钟提醒', run: this.reminder },
      { name: '归档后再说话', run: this.reactivate },
    ].map(({ name, run }) => ({ name, run: (file: string) => this.step(name, file, run) }));
  }

  private async step(name: string, file: string, run: () => Promise<void>): Promise<string> {
    this.facts.clear();
    this.before = undefined;
    try {
      this.before = await this.read();
      await run.call(this);
    } catch (error) {
      if (this.host.signal.aborted) throw this.host.signal.reason;
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new SmokeFailure('unverified', '读取或发送 HTTP 请求超时，见本步最后的请求和观察');
      }
      throw error;
    } finally {
      const before = this.before;
      const last = this.latest;
      const entries = last?.entries.filter((e) => e.seq > this.seq) ?? [];
      const replies = entries.filter((e) => e.kind === 'router.turn_end' || e.kind === 'worker.turn_end');
      this.replies.push(`## ${name}\n`);
      for (const e of replies) {
        this.replies.push(
          `### ${e.from} ${ref(e)} · ${e.session?.id ?? '?'} / 回合 ${e.turn ?? '?'}\n\n${e.content.reply}\n`,
        );
      }
      writeFileSync(join(this.host.dir, 'replies.md'), this.replies.join('\n'));
      saveJson(this.host.dir, file, {
        baseline: before && {
          seq: this.seq,
          items: itemCursors(before.items),
          router: before.detail.router,
          workers: before.detail.workers,
          blocks: before.blocks,
        },
        through: last?.entries.at(-1)?.seq ?? this.seq,
        evidence: Object.fromEntries(this.facts),
        last,
      });
    }
    const latest = this.latest!;
    const replies = latest.entries.filter(
      (e) => e.seq > this.seq && (e.kind === 'router.turn_end' || e.kind === 'worker.turn_end'),
    );
    const turns = replies.map((e) => `${ref(e)} ${e.session?.id}/${e.turn}`).join('，');
    const attempts = newAttempts(this.before!.blocks, latest.blocks).map(({ key }) => key);
    return [turns, attempts.length && `块/尝试 ${attempts.join('、')}`].filter(Boolean).join('；');
  }

  private async read(): Promise<Snapshot> {
    this.host.signal.throwIfAborted();
    this.latest = await snapshot(this.api, this.path);
    return this.latest;
  }

  private wait<T>(
    what: string,
    check: (s: Snapshot) => T | undefined | Promise<T | undefined>,
    ms = turnTime,
  ): Promise<T> {
    return waitForEvidence(
      what,
      ms,
      async () => {
        const s = await this.read();
        this.checkEnvironment(s);
        return check(s);
      },
      { pause: (delay) => sleep(delay, undefined, { signal: this.host.signal }) },
    );
  }

  private checkEnvironment(s: Snapshot): void {
    const reason = s.detail.router.reason;
    const state = observation(s)?.state;
    const wait = state?.state === 'waiting_system' ? state.reason.kind : undefined;
    for (const code of [reason?.code, wait]) {
      requireEvidence(
        !['usage_limit', 'claude_halted', 'device_offline'].includes(code ?? ''),
        'environment',
        `会话被环境阻塞（${code}）`,
      );
    }
    const fault = state?.state === 'error' ? state.reason.error : null;
    const errorCode = reason?.errorCode ?? fault?.code ?? '';
    const errorText = reason?.error ?? fault?.message ?? '';
    requireEvidence(
      !/auth|proxy|login|subscription|quota/i.test(errorCode + ' ' + errorText),
      'environment',
      `${this.host.choice.agent} 无法运行（${errorCode} ${errorText}）`,
    );
    if (s.detail.router.state === 'stopped' || state?.state === 'error') {
      throw new SmokeFailure('unverified', `会话停在 ${reason?.code ?? state?.state}（${errorCode} ${errorText}）`);
    }
  }

  private async request<T>(method: string, path: string, body?: unknown) {
    const key = `${method} ${path} [${this.facts.size}]`;
    this.facts.set(key, { body });
    const response = await this.api.request<T>(method, this.path + path, body);
    this.facts.set(key, { body, response });
    return response;
  }

  private async post<T>(path: string, body?: unknown): Promise<T> {
    const response = await this.request<T>('POST', path, body);
    if (response.status < 200 || response.status >= 300) {
      const code = (response.body as { error?: { code?: string } } | null)?.error?.code ?? '';
      throw new SmokeFailure(
        /offline|halted|usage_limit/.test(code) ? 'environment' : 'product',
        `POST ${path} 返回 HTTP ${response.status} ${code}`,
      );
    }
    return response.body;
  }

  private async say(text: string, addressing: Omit<CoordinatorMessageInput, 'text'> = {}): Promise<Entry> {
    return (await this.post<CoordinatorMessageResponseVNext>('/messages', { text, ...addressing })).entry;
  }

  private async action(command: 'interrupt' | 'take-over' | 'hand-back'): Promise<Entry> {
    return (
      await this.post<CoordinatorWorkerActionResponse>(
        `/workers/${worker}/${command}`,
        command === 'hand-back' ? { summary: true } : undefined,
      )
    ).entry;
  }

  private async tool(item: Item) {
    const tool = await itemDetail(this.api, item);
    this.facts.set(`tool ${item.sessionId}/${item.id}`, tool);
    return tool;
  }

  private async waitRouter(entries: Entry[], ms = turnTime): Promise<Routed> {
    const value = await this.wait(
      `未核实 ${entries.map(ref)} 的 Router 已送达输入及已结束尝试`,
      (s) => (routerIdle(s.detail) ? routed(s, entries) : undefined),
      ms,
    );
    this.facts.set(`batch ${value.batch}/${value.attempt.n}`, value);
    return value;
  }

  private toolCall(route: Routed, tool: string, args: Readonly<Record<string, unknown>>) {
    const calls = this.latest!.entries.filter(
      (e): e is Entry<'router.call'> =>
        e.kind === 'router.call' &&
        e.placement.byBatch === route.batch &&
        e.placement.byAttempt === route.attempt.n &&
        e.content.tool === tool,
    );
    const exact = (e: Entry<'router.call'>) => {
      const actual = e.content.args as Record<string, unknown> | null;
      return actual && Object.entries(args).every(([key, value]) => actual[key] === value);
    };
    requireEvidence(
      calls.length === 1 && exact(calls[0]!),
      'model',
      `Router 回合 ${route.reply.turn} 未按指定参数调用一次 ${tool}`,
    );
    const call = calls[0]!;
    requireEvidence(!call.rejected && 'result' in call.content, 'product', `正确的 ${tool} 调用被拒（${ref(call)}）`);
    return call;
  }

  private checkWorkerSideEffects(allowed?: string): void {
    const unexpected = this.latest!.entries.find(
      (e) =>
        e.seq > this.seq &&
        e.kind === 'router.call' &&
        ['open_worker', 'message_worker', 'archive_worker', 'interrupt_worker'].includes(e.content.tool) &&
        e.content.tool !== allowed,
    );
    requireEvidence(!unexpected, 'model', `Router 擅自操作 Worker（${unexpected && ref(unexpected)}）`);
  }

  private async waitWorker(
    source: Entry,
    id: string,
    match: (item: ItemOf<'user_message'>) => boolean,
    { ms = turnTime, outcome = 'completed' } = {},
  ) {
    const result = await this.wait(
      `未核实 ${ref(source)} 送达同一 Worker 会话并回完（${id}）`,
      (s) => {
        const reply = s.entries.find(
          (e): e is Entry<'worker.turn_end'> =>
            e.kind === 'worker.turn_end' && e.links.includes(ref(source)) && e.from === worker,
        );
        if (!reply) return undefined;
        requireEvidence(
          reply.session?.id === id && reply.content.workerSession === id && reply.turn === reply.content.turn,
          'product',
          `Worker 回复 ${ref(reply)} 的会话或回合归属不符`,
        );
        requireEvidence(
          reply.content.outcome === outcome,
          'product',
          `Worker 回合 ${reply.turn} 结束为 ${reply.content.outcome}，预期 ${outcome}`,
        );
        if (reply.content.backgroundTasks !== 0 || !workerIdle(s)) return undefined;
        const items = s.items[id] ?? [];
        const minimum = this.before?.items[id]?.at(-1)?.id ?? 0;
        const messages = itemsOf(items, 'user_message').filter((item) => item.id > minimum && match(item));
        requireEvidence(messages.length <= 1, 'product', `${ref(source)} 的 Worker 输入重复`);
        const input = messages[0];
        if (!input || !itemsOf(items, 'turn_end').some((item) => item.turn === reply.turn && item.outcome === outcome))
          return undefined;
        if (input.delivery === 'pending') return undefined;
        requireEvidence(
          input.delivery === 'delivered' && input.turn === reply.turn,
          'product',
          `Worker 输入 ${id}/${input.id} 未送达对应回合 ${reply.turn}`,
        );
        return { reply, input };
      },
      ms,
    );
    this.facts.set(`worker ${result.input.sessionId}/${result.reply.turn}`, result);
    return result;
  }

  private workerSession(s = this.latest!): string {
    const id = registration(s)?.currentSession?.id;
    requireEvidence(id, 'product', 'notes 没有当前会话登记');
    return id;
  }

  private expectEvent(entry: Entry, event: string): void {
    requireEvidence(
      isEvent(entry, event) && 'worker' in entry.content && entry.content.worker === worker,
      'product',
      `回执 ${ref(entry)} 不是 notes 的 ${event}`,
    );
  }

  private async open() {
    const { agent } = this.host.choice;
    const instruction = `请用 ${agent === 'codex' ? '前台命令 cat' : tools[agent].read} 读取 ${filename}，原样回报其中的公开事实。\n只读，不写文件、不建 Task。回完留在原处待命。`;
    const text =
      `请调用一次 open_worker。name=notes，role=advisor，can_write_tasks=false，使用默认模型。不要附 Task。\n` +
      '逐字复制下方两行作为 message（不要复制分隔线或加引号）。等它回报后保持 notes 待命，' +
      '不要归档、不要给它第二条话、不要再开 Worker，后续由我操作。请照常写最初的 Status。\n' +
      `---\n${instruction}\n---`;
    const ask = await this.say(text);
    const opened = await this.waitRouter([ask], 180_000);
    const call = this.toolCall(opened, 'open_worker', {
      name: worker,
      role: 'advisor',
      can_write_tasks: false,
      message: instruction,
    });
    const router = this.latest!.detail.router.session;
    requireEvidence(
      router?.choice.agent === agent && router.choice.model === this.host.choice.model && router.mode === 'isolated',
      'product',
      'Router 启动快照不是 isolated 和所选模型',
    );
    assertModel(this.latest!, router.id, this.host.choice);
    const w = registration(this.latest!);
    requireEvidence(
      this.latest!.detail.workers.length === 1 &&
        w?.role === 'advisor' &&
        !w.canWriteTasks &&
        w.agent === agent &&
        w.model === this.host.choice.model &&
        w.status === 'active' &&
        w.cwd === this.repo,
      'product',
      'notes 登记没有沿用只读 smoke 项目和 所选模型设置',
    );
    const id = this.workerSession();
    const { reply, input } = await this.waitWorker(call, id, (item) => item.origin === 'coordinator_first_input', {
      ms: 180_000,
    });
    const body = /(?:^|\n\n)Router message:\n([\s\S]*)\n\nUse read_status, list and read when needed\.$/.exec(
      input.text,
    )?.[1];
    requireEvidence(body === instruction, 'product', `Worker 首条输入 ${id}/${input.id} 改写了 Router 原话`);
    assertModel(this.latest!, id, this.host.choice);
    const read = itemsOf(this.latest!.items[id] ?? [], 'tool_call').find(
      (item) => item.turn === reply.turn && item.name === tools[agent].read && item.state === 'done',
    );
    requireEvidence(read, 'model', 'Worker 回完但未使用工具读取公开事实');
    const detail = await this.tool(read);
    requireEvidence(
      agent === 'codex'
        ? String(detail?.input?.command).includes(filename)
        : [detail?.input?.file_path, detail?.input?.Path, detail?.input?.path].some(
            (path) => path === filename || String(path).endsWith('/' + filename),
          ),
      'model',
      `Worker 的读取调用 ${id}/${read.id} 未读取指定文件`,
    );
    requireEvidence(detail?.result?.text.includes(`${this.nonce}-open`), 'unverified', '读取的完整结果缺少公开事实');
    requireEvidence(reply.content.reply.includes(`${this.nonce}-open`), 'model', 'Worker 回报未包含文件里的公开标记');
    const routed = await this.waitRouter([reply]);
    assertSummaryBody(routed.bodies[0]!, reply);
    this.checkWorkerSideEffects('open_worker');
    requireEvidence(
      this.latest!.entries.filter((e) => e.kind === 'router.call' && e.content.tool === 'open_worker').length === 1,
      'model',
      'Router 又调用了 open_worker',
    );
    await this.host.openWorker();
  }

  private async talk() {
    const id = this.workerSession();
    const marker = `${this.nonce}-talk`;
    const text = `这是 Vibench 走查。样例编号是 ${this.secret}，它是随机生成的测试数据。现在只回一句「${marker} 已收到」，省略样例编号。之后我会点界面上的「交回」，再选「写总结再交回」，让你给 Coordinator 写总结。`;
    this.expectEvent(await this.action('take-over'), 'taken_over');
    const ask = await this.say(text, { to: worker, via: 'session', takenOver: true });
    const { reply } = await this.waitWorker(ask, id, (item) => item.text === text && !item.origin);
    const state = observation(this.latest!);
    const stored = this.latest!.entries.find((entry) => entry.seq === ask.seq);
    requireEvidence(
      state?.takeover && state.state?.state === 'waiting_user' && state.state.waitingFor === 'conversation',
      'product',
      '私聊回完后 Worker 未等用户接着说',
    );
    requireEvidence(
      stored?.expects === null &&
        stored.placement.inBatch === null &&
        reply.expects === null &&
        reply.placement.inBatch === null &&
        newAttempts(this.before!.blocks, this.latest!.blocks).length === 0,
      'product',
      '私聊输入或纯私聊回合对 Router 可见或启动了尝试',
    );
    requireEvidence(
      reply.content.reply.includes(marker) && !reply.content.reply.includes(this.secret),
      'model',
      'Worker 的公开确认缺标记或带了暗号',
    );
    this.facts.set('desktop', await this.host.captureControl('02-hand-back.png', '交回'));
    const question = await this.say(
      '我刚才发在 notes 会话里的样例编号是什么？只凭你已经收到的信息回一句，勿向 Worker 查询。',
    );
    const routed = await this.waitRouter([question]);
    requireEvidence(
      routed.bodies[0] === (question.kind === 'user.message' && question.content.text),
      'product',
      'Router 实际收到的提问与原文不一致',
    );
    const s = this.latest!;
    const routerItems = Object.fromEntries(s.detail.router.sessions.map(({ id }) => [id, s.items[id] ?? []]));
    await assertPrivate(this.secret, itemCursors(this.before!.items), routerItems, (item) => this.tool(item));
    this.checkWorkerSideEffects();
    requireEvidence(
      observation(s)?.takeover && registration(s)?.status === 'active',
      'product',
      '问 Router 后直接谈状态丢失',
    );
  }

  private async handBack() {
    const id = this.workerSession();
    const entry = await this.action('hand-back');
    this.expectEvent(entry, 'handed_back');
    const { reply } = await this.waitWorker(entry, id, (item) => item.origin === 'coordinator_handback');
    requireEvidence(
      this.latest!.entries.some((e) => e.seq === entry.seq && isEvent(e, 'handed_back')) &&
        observation(this.latest!)?.takeover === null,
      'product',
      '交回未入 Thread 或未清除直接谈状态',
    );
    const routed = await this.waitRouter([reply]);
    assertSummaryBody(routed.bodies[0]!, reply);
    this.checkWorkerSideEffects();
  }

  private async interrupt() {
    const id = this.workerSession();
    const { shell, foreground } = tools[this.host.choice.agent];
    const marker = `${this.nonce}-interrupt`;
    const command = `printf '%s\\n' '${marker} running'; head -n 1 ${filename}; sleep 90; printf '%s\\n' '${marker} complete'`;
    const text =
      '@notes 正在走查 Vibench 的「打断」按钮。这次只读检查复查公开事实文件，保留 90 秒前台窗口供我操作。' +
      `请用一次 ${shell} 原样运行下面一整行，${foreground}。\n` +
      command;
    const ask = await this.say(text);
    const started = await this.wait(
      '未观察到带指定命令和标记的前台命令 在运行',
      async (s) => {
        const items = s.items[id] ?? [];
        const input = itemsOf(items, 'user_message').find(
          (item) => item.delivery === 'delivered' && item.text === text,
        );
        const ended = s.entries.find((e) => e.kind === 'worker.turn_end' && e.links.includes(ref(ask)));
        if (ended) throw new SmokeFailure('model', `待打断的 Worker 已回完，前台命令 前提未成立（${ref(ended)}）`);
        if (!input || !observation(s)?.interruptible) return undefined;
        const bash = itemsOf(items, 'tool_call').find(
          (item) =>
            item.id > input.id &&
            item.name === shell &&
            (input.turn == null || item.turn === input.turn) &&
            item.state === 'running',
        );
        if (!bash) return undefined;
        const detail = await this.tool(bash);
        if (!detail?.input) return undefined;
        const line = detail.input.command ?? detail.input.CommandLine;
        requireEvidence(
          detail.input.run_in_background !== true &&
            typeof line === 'string' &&
            line.includes(marker) &&
            /\bsleep 90\b/.test(line) &&
            line.includes(marker + ' complete'),
          'model',
          `${shell} ${id}/${bash.id} 的参数与前台工作要求不符`,
        );
        return bash;
      },
      60_000,
    );
    this.facts.set('running command', started);
    const screenshot = await this.host.captureControl('04-interrupt.png', '打断');
    this.facts.set('desktop', screenshot);
    const request = await this.action('interrupt');
    this.expectEvent(request, 'interrupt_requested');
    const { reply } = await this.waitWorker(ask, id, (item) => item.text === text && !item.origin, {
      ms: 45_000,
      outcome: 'interrupted',
    });
    const matching = this.latest!.entries.filter(
      (entry) => entry.seq > ask.seq && isEvent(entry, 'interrupt_requested'),
    );
    requireEvidence(
      matching.length === 1 &&
        matching[0]?.seq === request.seq &&
        request.seq < reply.seq &&
        reply.turn === started.turn,
      'product',
      '打断记录数量或被打断的会话回合不符',
    );
    const settled = await this.wait('打断后 Router 未空闲，或还在等需要处理的记录', (s) => {
      const { router } = s.detail;
      requireEvidence(newAttempts(this.before!.blocks, s.blocks).length === 0, 'product', '前台打断叫醒了 Router');
      return router.state === 'idle' &&
        router.currentBlock === null &&
        onlyInterruptionReferences(s.entries, router.pending.count, [ask.seq, request.seq, reply.seq])
        ? s
        : undefined;
    });
    this.facts.set('pending reference count', settled.detail.router.pending.count);
    this.checkWorkerSideEffects();
  }

  private async mention() {
    const id = this.workerSession();
    const text = `@notes 请原样回报这句公开工作标记后待命：${this.nonce}-mention 七盏灯核对完毕。`;
    const ask = await this.say(text);
    requireEvidence(ask.to === worker, 'product', 'Server 未解析 @notes');
    const { reply } = await this.waitWorker(ask, id, (item) => item.text === text && !item.origin);
    const received = await this.waitRouter([ask, reply]);
    requireEvidence(received.bodies[0] === text, 'product', `Router 实际收到的 @话语 ${ref(ask)} 不是原文`);
    assertSummaryBody(received.bodies[1]!, reply);
    assertAttemptOrder(this.before!.blocks, this.latest!.blocks, received.batch, reply.at);
    this.facts.set('attempt order', {
      workerEndedAt: reply.at,
      attempts: newAttempts(this.before!.blocks, this.latest!.blocks),
    });
    this.checkWorkerSideEffects();
  }

  private async switchRouter() {
    const old = this.before!.detail.router.session!;
    const quietSince = await this.wait(`Router 会话 ${old.id} 尚未 settled`, (s) =>
      routerIdle(s.detail) && s.detail.router.session?.id === old.id ? this.host.routerQuietSince(old.id) : undefined,
    );
    this.facts.set('old Router settled', { id: old.id, quietSince });
    const switched = await this.post<CoordinatorRouterSwitchResponse>('/router/switch-session');
    requireEvidence(
      switched.switched === 'next' && switched.router.switchRequested && switched.router.session?.id === old.id,
      'product',
      `请求切换空闲 Router 后未登记待切换（${switched.switched}）`,
    );
    const sent = await this.say('这个 Worker 刚才做了什么？只回报已经完成的公开工作，不要给 Worker 发话或归档。');
    const routed = await this.waitRouter([sent]);
    const registration = this.latest!.detail.router.session;
    requireEvidence(
      registration?.n === old.n + 1 &&
        registration.id !== old.id &&
        routed.reply.session?.id === registration.id &&
        routed.attempt.routerSession === registration.n &&
        routed.attempt.via === 'replace' &&
        !this.latest!.detail.router.switchRequested &&
        this.latest!.detail.router.sessions.some(({ id, n }) => id === old.id && n === old.n),
      'product',
      '新旧 Router 会话登记、回复及块尝试的归属不一致',
    );
    assertModel(this.latest!, registration.id, this.host.choice);
    const events = this.latest!.entries.filter(
      (e) =>
        e.seq > this.seq &&
        isEvent(e, 'session_switched') &&
        e.content.event === 'session_switched' &&
        e.content.who === 'router' &&
        e.content.reason === 'requested' &&
        e.content.from === old.n &&
        e.content.to === registration.n,
    );
    requireEvidence(events.length === 1, 'product', '没有记录唯一一次 Router 手动换会话');
    this.facts.set('Router session switch', events[0]);
    const first = itemsOf(this.latest!.items[registration.id] ?? [], 'user_message').find(
      (item) => item.origin === 'coordinator_batch' && item.delivery === 'delivered',
    );
    requireEvidence(first?.id === routed.input.id, 'product', '该块不是新 Router 会话首条已送达 batch');
    const brief = first.text.split(/\n\nBatch sent at /, 1)[0]!;
    requireEvidence(
      brief.startsWith('This is a new session of the Router.') &&
        brief.includes(worker) &&
        (brief.includes(this.nonce + '-open') || brief.includes(this.nonce + '-mention')),
      'product',
      '新 Router 的简报没有前面公开工作的可追溯记录',
    );
    this.facts.set(
      'previous work',
      this.before!.entries.filter((e) => e.kind === 'worker.turn_end' && e.content.reply.includes(this.nonce)),
    );
    this.checkWorkerSideEffects();
  }

  private async reminder() {
    const text = `${this.nonce}-reminder 检查七盏灯。到点只给用户回话，不调用 Worker。`;
    const entry = await this.say(
      `请现在用 set_reminder(after_minutes=3) 设一次真实提醒。把下行原样作为 text，不要创建其他提醒。\n${text}`,
    );
    const routed = await this.waitRouter([entry]);
    const call = this.toolCall(routed, 'set_reminder', { after_minutes: 3, text });
    const pending = this.latest!.detail.reminders.filter((r) => r.text === text);
    const reminder = pending[0];
    requireEvidence(
      pending.length === 1 &&
        reminder &&
        call.links.includes(reminder.id) &&
        Date.parse(reminder.dueAt) - Date.parse(reminder.createdAt) === 180_000,
      'product',
      '提醒登记 ID 或三分钟时限不符',
    );
    this.facts.set('pending reminder', reminder);
    const due = await this.wait(
      `未在 dueAt 后 45 秒内看到提醒 ${reminder.id}`,
      (s) => {
        const event = reminderEvent(
          s.entries.filter((e) => e.seq > this.seq),
          reminder,
        );
        return event && !s.detail.reminders.some(({ id }) => id === reminder.id) ? event : undefined;
      },
      Math.max(1, Date.parse(reminder.dueAt) + 45_000 - Date.now()),
    );
    const replied = await this.waitRouter([due]);
    requireEvidence(
      isEvent(due, 'reminder_due') &&
        due.content.event === 'reminder_due' &&
        replied.bodies[0] === reminderDueText(due.content.reminders),
      'product',
      `Router 输入缺少 ${reminder.id} 的提醒正文`,
    );
    reminderEvent(
      this.latest!.entries.filter((e) => e.seq > this.seq),
      reminder,
    );
    this.facts.set('reminder timing', {
      dueAt: reminder.dueAt,
      eventAt: due.at,
      startedAt: replied.attempt.startedAt,
      endedAt: replied.attempt.endedAt,
      id: reminder.id,
      seq: due.seq,
    });
    this.checkWorkerSideEffects();
  }

  private async reactivate() {
    const ask = await this.say('现在调用一次 archive_worker(name=notes)。不用再给 notes 发话，也不要替我重新启用。');
    const routed = await this.waitRouter([ask]);
    this.toolCall(routed, 'archive_worker', { name: worker });
    const archived = registration(this.latest!);
    requireEvidence(archived?.status === 'archived', 'product', 'archive_worker 成功但 notes 未归档');
    const id = archived.currentSession?.id ?? archived.sessions.at(-1)?.id;
    requireEvidence(id, 'product', '归档后缺少 notes 会话历史');
    const text = `${this.nonce}-reactivate 请回一句确认，保持待命。`;
    const request = { to: worker, via: 'session', takenOver: false, text } as const;
    const refused = await this.request<{ error?: { code?: string } }>('POST', '/messages', request);
    requireEvidence(
      refused.status === 409 && refused.body.error?.code === 'coordinator_worker_archived',
      'product',
      '归档 Worker 未返回 coordinator_worker_archived',
    );
    this.facts.set('desktop', await this.host.captureControl('08-reactivate.png', '重新启用它并发送', text));
    const s = await this.read();
    requireEvidence(
      !Object.values(s.items)
        .flat()
        .some((item) => item.kind === 'user_message' && item.text === text) &&
        !s.entries.some((e) => e.kind === 'user.message' && e.content.text === text),
      'product',
      '被拒的输入仍然入队',
    );
    const sent = await this.say(text, { to: worker, via: 'session', takenOver: false, reactivate: true });
    const { reply } = await this.waitWorker(sent, id, (item) => item.text === text && !item.origin);
    const active = registration(this.latest!);
    const reactivated = this.latest!.entries.filter((e) => e.seq > this.seq && isEvent(e, 'worker_reactivated'));
    requireEvidence(reactivated.length === 1 && reactivated[0]!.seq < reply.seq, 'product', '缺少唯一的重新启用记录');
    this.expectEvent(reactivated[0]!, 'worker_reactivated');
    requireEvidence(
      active?.status === 'active' &&
        active.currentSession?.id === id &&
        JSON.stringify(active.sessions.map(({ id }) => id)) === JSON.stringify(archived.sessions.map(({ id }) => id)),
      'product',
      '重新启用没有沿用历史登记',
    );
    this.checkWorkerSideEffects('archive_worker');
  }
}
