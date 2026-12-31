// Offline only. One Question per invocation, without tools, history, feedback or the answer.
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { deputyEvaluation } from '@vibench/prompts';
import type { Sample } from './deputy-samples.ts';
import { parseVerdict, report, type Observation } from './deputy-score.ts';

type Options = {
  samples: string;
  prompt: string;
  preferences: string;
  model: string;
  only?: string;
  labels?: string;
  out?: string;
  compareInstead?: boolean;
  dryRun?: boolean;
  jobs?: number;
  maxUsd?: number;
  unitUsd?: number;
  rate?: number;
};

const read = (path: string) => readFileSync(path, 'utf8');
const lines = (path: string) =>
  read(path)
    .split(/\r?\n/)
    .filter((s) => s.trim());
const keys = (path: string) =>
  new Set(
    lines(path).map((k) =>
      z
        .string()
        .regex(/^[^#\s]+#Q[1-9]\d*$/)
        .parse(k.trim()),
    ),
  );
const labels = z.record(z.string(), z.array(z.enum(['named', 'other', 'unclear', 'pay', 'unrecoverable'])));
export function prepare(options: Options) {
  const folder = dirname(options.samples);
  const prompt = read(options.prompt);
  if (!prompt.trim()) throw new Error('提示词不能为空');
  const preferences = read(options.preferences);
  const sources = options.preferences + '.keys';
  const tuned = join(folder, 'tuned.keys');
  const exclude = existsSync(tuned) ? keys(tuned) : new Set<string>();
  if (preferences.trim()) {
    if (!existsSync(sources)) throw new Error('请在偏好文件旁放同名加 .keys 的来源清单');
    for (const k of keys(sources)) exclude.add(k);
  }
  const only = options.only ? keys(options.only) : null;
  const seen = new Set<string>();
  const rows: Sample[] = [];
  for (const line of lines(options.samples)) {
    const q = JSON.parse(line) as Sample;
    if (q.key !== q.coordinatorId + '#Q' + q.n || seen.has(q.key)) throw new Error('样本键缺失或重复');
    seen.add(q.key);
    if (only && !only.has(q.key)) continue;
    if (exclude.has(q.key) || q.status !== 'answered' || !q.answeredBy || q.answeredBy === 'deputy' || !q.answer)
      continue;
    if (q.deputy?.shownAt || q.deputy?.prompted || q.deputy?.automatic || (q.deputy && !q.deputy.look)) continue;
    if (q.feedback?.preferences?.some((p) => preferences.includes(p.text))) continue;
    rows.push(q);
  }
  if (only && [...only].some((k) => !seen.has(k))) throw new Error('白名单中有题不在样本文件内');
  const guards = options.labels ? labels.parse(JSON.parse(read(options.labels))) : {};
  return { rows, guards, prompt, preferences, skipped: seen.size - rows.length };
}

type Request = (
  system: string,
  input: string,
  model: string,
  cwd: string,
  budget: number,
) => Promise<{ result: string; cost: number }>;
const claude: Request = async (system, input, model, cwd, budget) => {
  const args = [
    '-p',
    '--safe-mode',
    '--strict-mcp-config',
    '--tools',
    '',
    '--no-session-persistence',
    '--system-prompt-snapshot',
    'off',
    '--model',
    model,
    '--effort',
    'high',
    '--output-format',
    'json',
    '--system-prompt',
    system,
  ];
  if (Number.isFinite(budget)) args.push('--max-budget-usd', String(budget));
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile('claude', args, { cwd, timeout: 240_000, encoding: 'utf8' }, (err, stdout) => {
      if (err) reject(new Error('Claude 调用失败或超时'));
      else resolve(stdout);
    });
    child.stdin!.on('error', () => reject(new Error('Claude 未接受输入'))).end(input);
  });
  const raw = z
    .object({ result: z.string(), total_cost_usd: z.number().nonnegative(), is_error: z.literal(false).optional() })
    .parse(JSON.parse(output));
  return { result: raw.result, cost: raw.total_cost_usd };
};

export async function measure(options: Options, request: Request = claude, log: (s: string) => void = console.log) {
  const { rows, prompt, preferences, guards, skipped } = prepare(options);
  const { model, unitUsd = 0.033, jobs = 1, maxUsd = Infinity, rate = 75 } = options;
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 8 || !(unitUsd > 0) || !(maxUsd > 0))
    throw new Error('并发数应为 1 到 8，费用应大于零');
  if (!Number.isInteger(rate) || rate < 0 || rate > 100) throw new Error('--rate 应为 0 到 100 的整数');
  const names = options.compareInstead ? ['原版', '加 instead'] : ['原版'];
  const total = names.length * rows.length;
  const quote =
    rows.length +
    ' 题，排除 ' +
    skipped +
    ' 题，' +
    model +
    ' high，' +
    total +
    ' 次，预计 USD ' +
    (total * unitUsd).toFixed(2) +
    '（按每次 ' +
    unitUsd +
    ' 估算）';
  log(quote);
  if (options.dryRun || !total) return;
  if (total * unitUsd > maxUsd) throw new Error('预计费用超过预算');
  const out = options.out ?? join(dirname(options.samples), 'measure-' + Date.now());
  mkdirSync(out, { mode: 0o700 });
  const results = join(out, 'results.jsonl');
  const groups = new Map(names.map((n) => [n, [] as Observation[]]));
  let cost = 0,
    done = 0;
  const queue = rows.flatMap((sample) => names.map((name) => ({ sample, name })));
  const run = async ({ sample, name }: (typeof queue)[number], budget: number) => {
    const id = 'Q' + sample.n;
    const { system, input } = deputyEvaluation(prompt, preferences, sample, name === '加 instead', rate);
    const cwd = mkdtempSync(join(out, 'job-'));
    try {
      const response = await request(system, input, model, cwd, budget);
      cost += response.cost;
      const verdict = parseVerdict(response.result, id);
      appendFileSync(results, JSON.stringify({ key: sample.key, name, model, verdict, cost: response.cost }) + '\n', {
        mode: 0o600,
      });
      groups.get(name)!.push({ sample, verdict });
      done++;
      if (done % 10 === 0 || done === total) log(done + '/' + total + '，USD ' + cost.toFixed(3));
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
  for (let i = 0; i < total; i += jobs) {
    if (cost >= maxUsd) throw new Error('已达到预算，停止调用');
    const batch = queue.slice(i, i + jobs);
    const all = await Promise.allSettled(batch.map((job) => run(job, (maxUsd - cost) / batch.length)));
    if (all.some((r) => r.status === 'rejected'))
      throw new Error('模型调用失败或判断格式错误，已停止。已保存 ' + done + ' 条，USD ' + cost.toFixed(3));
  }
  const table = report(groups, guards);
  writeFileSync(join(out, 'result.md'), quote + '\n\n实际 USD ' + cost.toFixed(3) + '\n\n' + table, { mode: 0o600 });
  log(table);
}

if (import.meta.main) {
  const str = { type: 'string' } as const;
  const { values: v } = parseArgs({
    options: {
      samples: str,
      prompt: str,
      preferences: str,
      model: str,
      out: str,
      only: str,
      labels: str,
      jobs: str,
      'unit-usd': str,
      'max-usd': str,
      rate: str,
      'dry-run': { type: 'boolean' },
      'compare-instead': { type: 'boolean' },
    },
  });
  const { samples, prompt, preferences, model } = v;
  if (!samples || !prompt || !preferences || !model)
    throw new Error('pnpm deputy:measure --samples FILE --prompt FILE --preferences FILE --model MODEL');
  await measure({
    samples,
    prompt,
    preferences,
    model,
    out: v.out,
    only: v.only,
    labels: v.labels,
    jobs: Number(v.jobs ?? 1),
    unitUsd: Number(v['unit-usd'] ?? 0.033),
    maxUsd: Number(v['max-usd'] ?? Infinity),
    rate: Number(v.rate ?? 75),
    dryRun: v['dry-run'],
    compareInstead: v['compare-instead'],
  });
}
