// The Coordinator bench for a running pnpm stack. All Coordinator data comes through its HTTP API.
import { readFileSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { basename, resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type {
  CoordinatorBlockResponse,
  CoordinatorDetailVNext,
  CoordinatorLifecycleResponse,
  CoordinatorEntryVNext,
  CoordinatorMessageInput,
  CoordinatorMessageResponseVNext,
  CoordinatorPreferenceReloadResponse,
  CoordinatorQuestionGroupAnswerInput,
  CoordinatorQuestionGroupAnswerResponse,
  CoordinatorQuestionGroupCancelResponse,
  CoordinatorRetryResponseVNext,
  CoordinatorRouterSwitchResponse,
  CoordinatorThreadPageVNext,
  CoordinatorWorkerActionResponse,
  CoordinatorWorkerItemsResponseVNext,
  CoordinatorWorkerSwitchResponse,
  CreateCoordinatorInput,
} from '../../../packages/http/src/coordinators.ts';
import type { FollowUpAgentSettings, SaveFollowUpAgentSettingsInput } from '../../../packages/http/src/follow-ups.ts';
import type { AgentSelection } from './types.ts';
import { Api } from './api.ts';
import { readOverview, fullEntry, readStackState, stackApi, threadPages } from './coordinator-stack.ts';

const USAGE = `用法（在 apps/e2e 运行）
  pnpm coordinator-bench project <目录>
  pnpm coordinator-bench defaults [--execute <Agent>/<Model>[:<Effort>]]
    [--review <Agent>/<Model>[:<Effort>]] [--verification <Agent>/<Model>[:<Effort>]]
  pnpm coordinator-bench new <项目 ID> [--in-project] [--model <Agent>/<Model>[:<Effort>]]
  pnpm coordinator-bench config <文件> [--project <目录>]
  pnpm coordinator-bench reload <ID>
  pnpm coordinator-bench answer <ID> --q <题号> [--option <选项名>] [--text <原文>] [--q <题号> ...]
  pnpm coordinator-bench cancel-questions <ID> --q <题号> [--q <题号> ...] [--reason <原文>]
  pnpm coordinator-bench say <ID> [一句话] [--file <文件>]... [--to <名字>] [--in-session [--taken-over]] [--reactivate]
  pnpm coordinator-bench interrupt <ID> <名字>
  pnpm coordinator-bench take-over <ID> <名字>
  pnpm coordinator-bench hand-back <ID> <名字> [--no-summary]
  pnpm --silent coordinator-bench export <ID> > thread.json
  pnpm coordinator-bench watch <ID>
  pnpm coordinator-bench show <ID>
  pnpm coordinator-bench worker <ID> <名字>
  pnpm coordinator-bench retry <ID>
  pnpm coordinator-bench switch-router <ID>
  pnpm coordinator-bench switch-worker <ID> <名字>
  pnpm coordinator-bench end <ID>
  pnpm coordinator-bench reopen <ID>

开 Worker 时，通过 say 发话给 Router。open_worker 需要名字和一段话，可附上 Task。`;
const PAGE_SIZE = 200;
const RECENT_BLOCKS = 10;
const RECENT_SYSTEM_EVENTS = new Set([
  'router_stopped',
  'switch_requested',
  'session_switched',
  'reminder_due',
  'worker_stalled',
  'worker_wait_check',
  'worker_idle',
  'conversation_idle',
  'quiet',
  'task_check',
  'flag_check',
  'file_check',
  'questions_cancelled',
  'taken_over',
  'handed_back',
  'worker_reactivated',
  'interrupt_requested',
  'router_interrupted',
]);
type Print = (text: string) => void;

type NumberedAnswer = CoordinatorQuestionGroupAnswerInput['answers'][number];

function answerArgs(args: string[]): NumberedAnswer[] {
  const { tokens } = parseArgs({
    args,
    options: { q: { type: 'string' }, option: { type: 'string' }, text: { type: 'string' } },
    tokens: true,
  });
  const answers: NumberedAnswer[] = [];
  const seen = new Set<number>();
  let current: NumberedAnswer | undefined;
  for (const token of tokens) {
    if (token.kind !== 'option' || token.value === undefined) throw new Error(USAGE);
    if (token.name === 'q') {
      const n = Number(token.value);
      if (!/^[1-9]\d*$/.test(token.value) || !Number.isSafeInteger(n) || seen.has(n)) throw new Error(USAGE);
      current = { n };
      answers.push(current);
      seen.add(n);
    } else {
      if (!current || (token.name !== 'option' && token.name !== 'text') || current[token.name] !== undefined)
        throw new Error(USAGE);
      current[token.name] = token.value;
    }
  }
  if (!answers.length) throw new Error(USAGE);
  return answers;
}

async function groupOf(api: Api, path: string, requested: NumberedAnswer[]) {
  const { questions } = await readOverview(api, path);
  const group = questions.find((q) => q.n === requested[0]!.n)?.askedEntry;
  if (group === undefined) throw new Error(`没有 Q${requested[0]!.n}`);
  for (const { n } of requested) {
    if (!questions.some((q) => q.askedEntry === group && q.n === n)) throw new Error(`Q${n} 不在这一组`);
  }
  return group;
}

async function answerGroup(api: Api, path: string, args: string[], print: Print): Promise<void> {
  const requested = answerArgs(args);
  const group = await groupOf(api, path, requested);
  // Bare --q locates a group without adding an answer. Text, including surrounding whitespace, stays as entered.
  const answers = requested.filter((item) => item.option !== undefined || item.text !== undefined);
  print(
    json(
      await api.ok<CoordinatorQuestionGroupAnswerResponse>('POST', `${path}/question-groups/${group}/answer`, {
        answers,
      }),
    ),
  );
}

async function messageArgs(api: Api, args: string[]): Promise<CoordinatorMessageInput> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      to: { type: 'string' },
      'taken-over': { type: 'boolean' },
      'in-session': { type: 'boolean' },
      file: { type: 'string', multiple: true },
      reactivate: { type: 'boolean' },
    },
  });
  const { to, 'in-session': inSession, reactivate } = values;
  if (positionals.length > 1 || (!positionals.length && !values.file?.length)) throw new Error(USAGE);
  if (to === '') throw new Error('--to 需要一个 Worker 名字');
  if (values['taken-over'] && !inSession) throw new Error('--taken-over 需要 --in-session');
  if (to === undefined && (inSession || reactivate)) {
    throw new Error('--in-session 和 --reactivate 都需要 --to <名字>');
  }
  const input: CoordinatorMessageInput = {
    text: positionals[0] ?? '',
    to,
    takenOver: inSession ? !!values['taken-over'] : undefined,
    via: inSession ? 'session' : undefined,
    reactivate,
  };
  if (values.file) {
    input.attachments = [];
    for (const path of values.file) {
      const upload = await api.uploadAttachment(readFileSync(path), basename(path), 'application/octet-stream');
      input.attachments.push(upload.id);
    }
  }
  return input;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export async function runBench(
  api: Api,
  args: string[],
  print: Print = console.log,
  pause: (ms: number) => Promise<void> = sleep,
): Promise<void> {
  const [command, target, value, ...extra] = args;
  if (!command || command === 'help' || command === '--help') {
    print(USAGE);
    return;
  }
  if (command === 'defaults') {
    await accountDefaults(api, args.slice(1), print);
    return;
  }
  if (command === 'config') {
    if (!target || (value !== undefined && (value !== '--project' || extra.length !== 1))) throw new Error(USAGE);
    const state = readStackState();
    if (!state) throw new Error('stack 未启动');
    const base = realpathSync(extra[0] ?? join(state.root, 'agent-home'));
    const dir = join(base, '.agents');
    mkdirSync(dir, { recursive: true });
    if (realpathSync(dir) !== dir) throw new Error('配置目录不能是链接');
    const file = join(dir, 'coordinator.yaml');
    const bytes = readFileSync(target);
    const { renameSync } = await import('node:fs');
    const temp = file + '.' + process.pid;
    writeFileSync(temp, bytes, { flag: 'wx' });
    renameSync(temp, file);
    print(file);
    return;
  }
  if (command === 'cancel-questions') {
    if (!target) throw new Error(USAGE);
    const {
      values: { q, reason },
    } = parseArgs({
      args: args.slice(2),
      options: { q: { type: 'string', multiple: true }, reason: { type: 'string' } },
    });
    const requested = answerArgs((q ?? []).flatMap((n) => ['--q', n]));
    const path = `/api/coordinators/${encodeURIComponent(target)}`;
    const group = await groupOf(api, path, requested);
    print(
      json(
        await api.ok<CoordinatorQuestionGroupCancelResponse>('POST', `${path}/question-groups/${group}/cancel`, {
          numbers: requested.map((item) => item.n),
          ...(reason !== undefined && { reason }),
        }),
      ),
    );
    return;
  }
  if (command === 'answer') {
    if (!target) throw new Error(USAGE);
    await answerGroup(api, `/api/coordinators/${encodeURIComponent(target)}`, args.slice(2), print);
    return;
  }
  if (command === 'new') {
    const { values, positionals } = parseArgs({
      args: args.slice(1),
      allowPositionals: true,
      options: { 'in-project': { type: 'boolean' }, model: { type: 'string' } },
    });
    const [projectId] = positionals;
    if (!projectId || positionals.length !== 1) throw new Error(USAGE);
    const input: CreateCoordinatorInput = { projectId };
    if (values.model !== undefined) input.routerModel = parseRouterChoice(values.model);
    if (values['in-project']) input.routerMode = 'in-project';
    const view = await api.ok<CoordinatorDetailVNext>('POST', '/api/coordinators', input);
    print(view.summary.id);
    return;
  }
  if (!target) throw new Error(USAGE);
  const path = `/api/coordinators/${encodeURIComponent(target)}`;
  if (command === 'say') {
    const input = await messageArgs(api, args.slice(2));
    const { entry } = await api.ok<CoordinatorMessageResponseVNext>('POST', `${path}/messages`, input);
    print(json(entry));
    return;
  }
  const needsValue =
    command === 'worker' ||
    command === 'switch-worker' ||
    command === 'interrupt' ||
    command === 'take-over' ||
    command === 'hand-back';
  const direct = command === 'hand-back' && extra.length === 1 && extra[0] === '--no-summary';
  if ((!direct && extra.length > 0) || (needsValue ? value === undefined : value !== undefined)) throw new Error(USAGE);
  switch (command) {
    case 'project': {
      const project = await api.addProject(resolve(target));
      print(project.id);
      return;
    }
    case 'interrupt':
    case 'take-over':
    case 'hand-back': {
      const { entry } = await api.ok<CoordinatorWorkerActionResponse>(
        'POST',
        `${path}/workers/${encodeURIComponent(value!)}/${command}`,
        command === 'hand-back' ? { summary: !direct } : undefined,
      );
      print(json(entry));
      return;
    }
    case 'show':
      await showCoordinator(api, path, print);
      return;
    case 'worker':
      await showWorker(api, path, value!, print);
      return;
    case 'retry':
      print(json(await api.ok<CoordinatorRetryResponseVNext>('POST', `${path}/router/retry`)));
      return;
    case 'switch-router':
      print(json(await api.ok<CoordinatorRouterSwitchResponse>('POST', `${path}/router/switch-session`)));
      return;
    case 'switch-worker':
      print(
        json(
          await api.ok<CoordinatorWorkerSwitchResponse>(
            'POST',
            `${path}/workers/${encodeURIComponent(value!)}/switch-session`,
          ),
        ),
      );
      return;
    case 'reload':
      print(json(await api.ok<CoordinatorPreferenceReloadResponse>('POST', path + '/preference/reload', {})));
      return;
    case 'end':
    case 'reopen':
      print(json(await api.ok<CoordinatorLifecycleResponse>('POST', `${path}/${command}`)));
      return;
    case 'export': {
      const entries: CoordinatorEntryVNext[] = [];
      for await (const page of threadPages(api, path, 0)) {
        for (const entry of page.entries) entries.push(await fullEntry(api, path, entry));
      }
      print(json(entries));
      return;
    }
    case 'watch':
      await watch(api, path, print, pause);
      return;
    default:
      throw new Error(USAGE);
  }
}

async function accountDefaults(api: Api, args: string[], print: Print): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { execute: { type: 'string' }, review: { type: 'string' }, verification: { type: 'string' } },
  });
  const updates: SaveFollowUpAgentSettingsInput[] = [];
  for (const kind of ['execute', 'review', 'verification'] as const) {
    const value = values[kind];
    if (value === undefined) continue;
    updates.push({ kind, selection: parseChoice(kind, value) });
  }

  const path = '/api/follow-up-agent-settings';
  let result: { settings: FollowUpAgentSettings } | undefined;
  for (const input of updates) {
    result = await api.ok('PUT', path, input);
  }
  print(json(result ?? (await api.ok('GET', path))));
}

/** Pi's models have slashes and colons of their own: what stands after the last colon is an effort only if Pi has it. */
function parseRouterChoice(value: string): NonNullable<CreateCoordinatorInput['routerModel']> {
  if (!value.startsWith('pi/')) return parseChoice('model', value);
  const [, model, effort] = /^pi\/(.*?)(?::(off|minimal|low|medium|high|xhigh|max))?$/.exec(value) ?? [];
  if (!model?.trim() || model.endsWith(':')) throw new Error('--model 需要 pi/<提供方>/<Model>[:<Effort>]');
  return { agent: 'pi', model, effort: effort ?? null };
}

function parseChoice(kind: string, value: string): AgentSelection {
  const [, agent, model, effort] = /^(claude|codex|agy)\/([^/]*?)(?::([^/:]*))?$/.exec(value) ?? [];
  if ((agent !== 'claude' && agent !== 'codex' && agent !== 'agy') || !model?.trim() || effort === '')
    throw new Error(`--${kind} 需要 <Agent>/<Model>[:<Effort>]，Agent 可用 claude、codex 或 agy`);
  // Match saveFollowUpAgentSettingsBody before sending any of the updates.
  if (model.length > 300) throw new Error(`--${kind} 的 Model 最多 300 个字符`);
  if (effort !== undefined && effort.length > 100) throw new Error(`--${kind} 的 Effort 最多 100 个字符`);
  return { agent, model, effort: effort ?? null };
}

async function showCoordinator(api: Api, path: string, print: Print): Promise<void> {
  const detail = await readOverview(api, path);
  const numbers = new Set<number>();
  const recentThreadEntries: CoordinatorEntryVNext[] = [];
  if (detail.router.currentBlock !== null) numbers.add(detail.router.currentBlock);
  let cursor = '';
  while (numbers.size < RECENT_BLOCKS) {
    const page = await api.ok<CoordinatorThreadPageVNext>('GET', `${path}/thread?${cursor}limit=${PAGE_SIZE}`);
    for (const block of page.blocks) numbers.add(block.n);
    for (const preview of page.entries) {
      if (preview.kind !== 'system.event' && preview.kind !== 'router.call') continue;
      const entry = await fullEntry(api, path, preview);
      if (
        (entry.kind === 'system.event' && RECENT_SYSTEM_EVENTS.has(entry.content.event)) ||
        (entry.kind === 'router.call' && entry.content.builtin === true)
      )
        recentThreadEntries.push(entry);
    }
    const first = page.entries[0];
    if (!page.hasBefore || !first) break;
    cursor = `before=${first.seq}&`;
  }
  const blocks = [];
  for (const n of [...numbers].sort((a, b) => a - b).slice(-RECENT_BLOCKS)) {
    const { block, attempts } = await api.ok<CoordinatorBlockResponse>('GET', `${path}/blocks/${n}`);
    blocks.push({ ...block, attempts });
  }
  recentThreadEntries.sort((a, b) => a.seq - b.seq);
  print(json({ ...detail, blocks, recentThreadEntries }));
}

async function showWorker(api: Api, path: string, name: string, print: Print): Promise<void> {
  const { workers, workerStates } = await readOverview(api, path);
  const worker = workers.find((candidate) => candidate.name === name);
  if (!worker) throw new Error(`没有名为 ${name} 的 Worker`);
  print(json({ ...worker, observation: workerStates.find((state) => state.name === name) ?? null }));
  const session = worker.currentSession;
  if (!session) return;
  const itemsPath = `${path}/workers/${encodeURIComponent(name)}/items`;
  let after = 0;
  while (true) {
    const { sessionId, items, hasMore } = await api.ok<CoordinatorWorkerItemsResponseVNext>(
      'GET',
      `${itemsPath}?after=${after}&limit=${PAGE_SIZE}&session=${session.n}`,
    );
    if (sessionId !== session.id)
      throw new Error(`Worker ${name} 的会话 ${session.n} 返回了 ${sessionId}，预期 ${session.id}`);
    for (const item of items) print(json(item));
    if (!hasMore) return;
    after = items.at(-1)!.id;
  }
}

async function watch(api: Api, path: string, print: Print, pause: (ms: number) => Promise<void>): Promise<void> {
  let after = 0;
  let priorRouter: string | undefined;
  const seenAttempts = new Map<number, number>();
  const processing = new Set<number>();
  while (true) {
    const { router } = await readOverview(api, path);
    const numbers = new Set(processing);
    if (router.currentBlock !== null) numbers.add(router.currentBlock);
    for await (const page of threadPages(api, path, after)) {
      for (const block of page.blocks) numbers.add(block.n);
      for (const preview of page.entries) {
        const entry = await fullEntry(api, path, preview);
        const question =
          entry.kind === 'user.answer' ? entry.links.find((link) => /^Q[1-9]\d*$/.test(link)) : undefined;
        print(
          `E:${entry.seq} ${entry.from} ${entry.kind}${question ? ` ${question}` : ''} ${entry.expects === null ? '不送' : '待送'}\n${json(entry.content)}`,
        );
        after = entry.seq;
      }
    }
    for (const n of [...numbers].sort((a, b) => a - b)) {
      const { block, attempts } = await api.ok<CoordinatorBlockResponse>('GET', `${path}/blocks/${n}`);
      if (block.state === 'processing') processing.add(n);
      else processing.delete(n);
      const { count, firstSeq, lastSeq } = block.inputs;
      const range =
        firstSeq === null ? '' : firstSeq === lastSeq ? `（E:${firstSeq}）` : `（E:${firstSeq}–E:${lastSeq}）`;
      for (const attempt of attempts) {
        if (attempt.n <= (seenAttempts.get(n) ?? 0)) continue;
        seenAttempts.set(n, attempt.n);
        print(`batch #${n} 第 ${attempt.n} 次尝试，输入 ${count} 条${range}`);
      }
    }
    const state = JSON.stringify(router);
    if (state !== priorRouter) print(`Router ${state}`);
    priorRouter = state;
    await pause(1000);
  }
}

async function main(args: string[]): Promise<void> {
  if (!args.length || args[0] === 'help' || args[0] === '--help') {
    console.log(USAGE);
    return;
  }
  await runBench(await stackApi(), args);
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
