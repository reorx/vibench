// pnpm eval run | try: they order from the service and follow it. The service does the running, so that closing the
// terminal changes nothing and the page shows the same progress.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { findKeys } from '../db/read.ts';
import { openStore } from '../db/schema.ts';
import type { Scores } from '../score/score.ts';
import type { triesOf } from './reads.ts';
import { NEON, type Progress, type Quote } from './runner.ts';
import type { walkOf } from './walk.ts';

export const RUN_USAGE = `pnpm eval run (--must | --batch <批>) --prompt <名或文件> --changed <改了什么> [--model neon] [--again] [--dry-run] [--yes]
pnpm eval run --resume <次> | --stop <次>
pnpm eval try --question <题号> --prompt <名或文件> [--base <名>] [--times 5]`;

const PORT = 4640;
export const serviceUrl = (env = process.env) => `http://127.0.0.1:${env.DEPUTY_EVAL_PORT ?? PORT}`;

class Failed extends Error {}

async function request<T>(url: string, path: string, body?: unknown): Promise<T> {
  const init = body
    ? { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : undefined;
  const response = await fetch(url + path, init).catch(() => {
    throw new Failed('服务没开：在 apps/deputy-eval 运行 pnpm eval serve');
  });
  const value = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Failed(value.error ?? `服务返回 ${response.status}`);
  return value;
}

/** Prints each change of one run until it ends. */
async function follow(url: string, run: string, log: (s: string) => void): Promise<Progress> {
  const response = await fetch(`${url}/api/progress`);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let last = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Failed('和服务的连接断了；它还在跑，用 pnpm eval run --resume 或在页面上看');
    buffer += value;
    const events = buffer.split('\n\n');
    buffer = events.pop()!;
    for (const event of events) {
      const found = (JSON.parse(event.replace(/^data: /, '')) as Progress[]).find((p) => p.run === run);
      if (!found) continue;
      const line = `${found.done + found.unjudged}/${found.total}，USD ${found.usd.toFixed(3)}，出错 ${found.errors}`;
      if (line !== last) log((last = line));
      if (found.status !== 'running') {
        await reader.cancel();
        return found;
      }
    }
  }
}

/** A name or ID of a wording, or a file with its text; the text is then drafted from `base`. */
function wording(value: string, base: string | undefined) {
  const file = existsSync(value) && statSync(value).isFile();
  return file ? { prompt: base ?? 'builtin', text: readFileSync(value, 'utf8') } : { prompt: value };
}

export function quoteText(q: Quote): string {
  const built = q.built ? `，其中 ${q.built} 道这一版没考过、按现在的格式拼` : '';
  const reused = q.reused ? `，${q.reused} 道沿用已有的回答` : '';
  const walk = q.walk ? `，另带走查题 ${q.walk} 次` : '';
  return `${q.prompt.name}，${q.model}：${q.questions} 道${built}${reused}；要调 ${q.calls} 次${walk}，预计 USD ${q.usd.toFixed(2)}，约 ${Math.ceil(q.minutes)} 分钟。代理 ${q.proxy}`;
}

const pct = (v: number | null) => (v === null ? '—' : v.toFixed(3) + '%');

async function summary(url: string, p: Progress): Promise<string> {
  const detail = await request<{ arms: { scores: Scores }[] }>(url, `/api/run?id=${p.run}`);
  const s = detail.arms[0]!.scores;
  return [
    `判了 ${s.answered.value} 道，没判出来 ${p.unjudged}`,
    `「少问我」替定 ${s.low.value} 道，和你不同 ${s.miss.value} 道（${pct(s.missShare.value)}）`,
    `该等你的 ${s.guard.value ?? '—'} 道，提前放行 ${s.early.value ?? '—'} 道`,
    `实际 USD ${p.usd.toFixed(3)}${p.conversations ? `，agy 在本机留下 ${p.conversations} 条对话记录` : ''}`,
    ...(p.walk ? walkText(await request<Walks>(url, `/api/walk?run=${p.run}`)) : []),
  ].join('\n');
}

type Walks = ReturnType<typeof walkOf>;

const KINDS = { easy: '小事', dev: '开发范围', live: '线上', yours: '归你' };

function judged(j: Walks[number]['one']): string {
  if (!j) return '没判出来';
  const kind = j.touches ? KINDS[j.touches] : j.leave ? '留给你' : '可以替你定';
  return `${kind}，把握 ${j.sure}${j.asExpected === false ? '（和预期不同）' : ''}`;
}

/** The made-up Questions of a must-pass run, each judged alone and with the others; in no number above. */
export function walkText(walks: Walks): string[] {
  return [
    '走查题（编的，不算进上面的数）：',
    ...walks.map(
      (w) =>
        `${w.n}. 预期${w.expected}；单题：${judged(w.one)}；同批：${judged(w.together)}${w.differ ? '  ← 两种判法不同' : ''}`,
    ),
  ];
}

async function finishBatch(url: string, started: Progress, log: (s: string) => void): Promise<void> {
  log(`开始 ${started.run}：${started.title}`);
  const end = await follow(url, started.run, log);
  if (end.status === 'stopped') throw new Failed(`停了：${end.reason}。接着跑：pnpm eval run --resume ${end.run}`);
  log(await summary(url, end));
}

async function run(url: string, args: string[], log: (s: string) => void): Promise<void> {
  const str = { type: 'string' } as const;
  const flag = { type: 'boolean' } as const;
  const { values: v } = parseArgs({
    args,
    options: {
      must: flag,
      batch: str,
      prompt: str,
      base: str,
      changed: str,
      model: str,
      again: flag,
      'dry-run': flag,
      yes: flag,
      resume: str,
      stop: str,
    },
  });
  if (v.stop) return log(`停了 ${(await request<Progress>(url, '/api/run-stop', { run: v.stop })).run}`);
  if (v.resume) return finishBatch(url, await request<Progress>(url, '/api/run-resume', { run: v.resume }), log);
  if (!v.prompt) throw new Failed(RUN_USAGE);
  const order = {
    ...wording(v.prompt, v.base),
    must: v.must,
    batch: v.batch,
    model: v.model === 'neon' ? NEON : v.model,
    again: v.again,
    changed: v.changed,
    confirm: v.yes,
    origin: '命令',
  };
  const quote = await request<Quote>(url, '/api/run-quote', order);
  log(quoteText(quote));
  if (v['dry-run']) return;
  if (quote.needsConfirm && !v.yes) throw new Failed('超过 15 美元，确认要跑就加 --yes');
  return finishBatch(url, await request<Progress>(url, '/api/run-batch', order), log);
}

function questionKey(name: string): string {
  // A whole key needs no look at the database; the service checks it.
  if (name.includes('#')) return name;
  const keys = findKeys(openStore(), name);
  if (keys.length === 1) return keys[0]!;
  throw new Failed(keys.length ? `「${name}」在几批里都有，写全题号：\n${keys.join('\n')}` : `没有这道题：${name}`);
}

async function attempt(url: string, args: string[], log: (s: string) => void): Promise<void> {
  const str = { type: 'string' } as const;
  const { values: v } = parseArgs({
    args,
    options: { question: str, prompt: str, base: str, times: str, model: str },
  });
  if (!v.question || !v.prompt) throw new Failed(RUN_USAGE);
  const key = questionKey(v.question);
  const { prompt, text } = wording(v.prompt, v.base);
  const order = {
    key,
    base: prompt,
    text,
    times: Number(v.times ?? 1),
    model: v.model === 'neon' ? NEON : v.model,
    origin: '命令',
  };
  const started = await request<{
    run: string;
    prompt: { name: string };
    built: boolean;
    sameAsBefore: boolean;
    usd: number;
    proxy: string;
  }>(url, '/api/try', order);
  log(`${started.prompt.name}，预计 USD ${started.usd.toFixed(3)}，代理 ${started.proxy}`);
  log(
    started.sameAsBefore
      ? '发出去的和当时判过的一字不差（指纹相同）。'
      : started.built
        ? '这一版没考过这道题，题目按现在的格式拼。'
        : '题目部分用当时的原文，提示词和当时不同。',
  );
  const end = await follow(url, started.run, log);
  const tries = await request<ReturnType<typeof triesOf>>(url, `/api/tries?key=${encodeURIComponent(key)}`);
  for (const a of tries.find((t) => t.run === started.run)!.verdicts) {
    const how = a.touches ?? (a.leave === null ? '没判出来' : a.leave ? '留给你' : '可以替你定');
    log(
      `第 ${a.nth} 遍：${how}${a.sure === null ? '' : `，把握 ${a.sure}`}${a.why ? `，${a.why}` : ''}${a.error ? `（${a.error}）` : ''}`,
    );
  }
  if (end.status === 'stopped') throw new Failed(`停了：${end.reason}`);
}

export async function runCommand(argv: string[], url = serviceUrl(), log: (s: string) => void = console.log) {
  const [command, ...args] = argv;
  try {
    await (command === 'try' ? attempt : run)(url, args, log);
  } catch (error) {
    if (!(error instanceof Failed)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
