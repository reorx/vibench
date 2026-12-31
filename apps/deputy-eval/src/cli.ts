// pnpm eval <command>. list: every run and its three numbers. show: all the text of one Question. serve: the service.
import { parseArgs } from 'node:util';
import { question, runList, verdict } from './api.ts';
import { findKeys, hiddenKey } from './db/read.ts';
import { RUN_USAGE, runCommand } from './run/command.ts';
import { openStore } from './db/schema.ts';
import { serve } from './server.ts';
import type { Database } from 'bun:sqlite';

const USAGE = `pnpm eval list [--json]
pnpm eval show <题号或编号> [--arm <组>]
pnpm eval serve
${RUN_USAGE}`;

const pct = (v: number | null) => (v === null ? '—' : v.toFixed(3) + '%');

export function listText(db: Database): string {
  return runList(db)
    .map((run) => {
      const head = `${run.id}  ${run.title}  ${run.outcome ? `【${run.outcome.label}】` : ''}${run.listed ? '' : '（不上首页）'}`;
      if (run.hidden) return `${head}\n    还没考完，只给道数`;
      const m = run.main;
      if (!m) return head;
      const numbers = [
        `判了 ${m.answered.value} 道`,
        `「少问我」替定 ${m.low.value} 道（${pct(m.lowShare.value)}）`,
        `和你不同 ${m.miss.value} 道（${pct(m.missShare.value)}）`,
        m.early.value === null ? '提前放行 没量' : `提前放行 ${m.early.value}/${m.guard.value}`,
      ];
      return `${head}\n    ${numbers.join('，')}\n    组：${run.arms.map((a) => a.id + (a.main ? '*' : '')).join(' ')}`;
    })
    .join('\n');
}

/** All of one Question: what was asked, what the user answered, and every call with what it sent and got back. */
export function showText(db: Database, name: string, only?: string): string {
  const keys = findKeys(db, name);
  if (!keys.length) throw new Error(`没有这道题：${name}`);
  if (keys.length > 1) return `「${name}」在几批里都有，写全题号：\n${keys.join('\n')}`;
  const key = keys[0]!;
  if (hiddenKey(db, key)) throw new Error('这批还没考，只给道数');
  const d = question(db, key);
  const q = d.question;
  const out = [
    `${key}  ${d.batches.map((b) => `${b.name} ${b.alias}`).join('、')}`,
    `${q.project} · ${q.title ?? ''} · 问于 ${q.asked_at}`,
    '',
    String(q.question),
    `影响：${q.impact}`,
    ...q.options.map((o) => `  - ${o.name}：${o.description ?? ''}`),
    `建议：${q.recommend}`,
    `你选了：${q.chose ?? '（没选）'}${q.took ? '（就是建议项）' : ''}${q.note ? `\n附言：${q.note}` : ''}`,
    ...(q.decisions.length ? ['', '提问前的 Decision：', ...q.decisions.map((x) => `  ${x.ref} ${x.chose}`)] : []),
    ...(d.labels.length ? ['', ...d.labels.map((l) => `标注（${l.by}）：${l.kind}${l.why ? `，${l.why}` : ''}`)] : []),
  ];
  const systems = new Map<string, string>();
  const arms = [...new Set(d.answers.map((a) => a.arm))].filter((a) => !only || a === only);
  for (const arm of arms) {
    const answer = d.answers.find((a) => a.arm === arm)!;
    out.push('', `══ ${answer.title} · ${answer.name}（${arm}）`);
    for (const v of verdict(db, arm, key)) {
      const tag = v.rebuilt ? '重新拼的，当时没存指纹' : v.matches ? '指纹一致' : '指纹对不上';
      let n = [...systems.keys()].indexOf(v.system) + 1;
      if (!n) {
        systems.set(v.system, arm);
        n = systems.size;
      }
      out.push(
        `── 发给模型（系统提示词见下面第 ${n} 段；${tag}）`,
        v.input,
        `── 返回原文${v.error ? `（出错：${v.error}）` : ''}`,
        v.raw,
      );
    }
  }
  [...systems.keys()].forEach((system, i) => out.push('', `══ 系统提示词第 ${i + 1} 段`, system));
  return out.join('\n');
}

function main(argv: string[]): void | Promise<void> {
  if (argv[0] === 'run' || argv[0] === 'try') return runCommand(argv);
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: 'boolean' }, arm: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, name] = positionals;
  if (values.help || !command) return console.log(USAGE);
  if (command === 'serve') return console.log(`deputy-eval 在 ${serve().url}`);
  const db = openStore();
  if (command === 'list') return console.log(values.json ? JSON.stringify(runList(db)) : listText(db));
  if (command === 'show' && name) return console.log(showText(db, name, values.arm));
  throw new Error(USAGE);
}

if (import.meta.main)
  try {
    await main(Bun.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
