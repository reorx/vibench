#!/usr/bin/env node
// A stand-in for Pi on the walkthrough's host: `--version`, `update --models` and `--mode rpc` with the lines the device
// reads (kb/notes/2026-12-25-pi-rpc-behavior.md; apps/dispatcher/test/support/fake-pi.ts has all of them, for the tests).
// It talks to nobody, keeps its session below ~/.pi as Pi does, and answers out of that file alone:
//   "记住 X"      → "记住了 X"
//   "慢 <秒>"     → a bash tool call that takes that long, then "慢的做完了"
//   anything else → "第 N 句。记得：X、Y"
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  console.log('1.10.0');
  process.exit(0);
}
if (argv[0] === 'update') process.exit(0);

const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const native = (provider, id, name) => ({ provider, id, name, reasoning: true, contextWindow: 200_000 });
const MODELS = [
  native('anthropic', 'claude-opus-5-6', 'Claude Opus 5.6'),
  native('anthropic', 'claude-opus-5-5', 'Claude Opus 5.5'),
  native('openai', 'gpt-6.2-sol', 'GPT-6.2 Sol'),
];
const model = MODELS.find(({ provider, id }) => `${provider}/${id}` === option('--model')) ?? MODELS[0];
const session = option('--session') ?? randomUUID();
const folder = join(homedir(), '.pi/agent/sessions', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
const file = join(folder, `${session}.jsonl`);
if (option('--session') && !existsSync(file)) {
  console.error(`No session found matching '${session}'`);
  process.exit(1);
}

const out = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const answer = (id, command, data) => out({ id, type: 'response', command, success: true, ...(data && { data }) });
const said = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line).text) : []);
function keep(text) {
  mkdirSync(folder, { recursive: true });
  appendFileSync(file, `${JSON.stringify({ text })}\n`);
}
const USAGE = { input: 1000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 1020, cost: { total: 0 } };
const speak = (block, stopReason) =>
  out({ type: 'message_end', message: { role: 'assistant', content: [block], provider: model.provider, model: model.id, stopReason, usage: USAGE } });

let queue = [];
let running;
let bash;
async function shell(command) {
  const call = { toolCallId: `call_${randomUUID().slice(0, 8)}`, toolName: 'bash' };
  speak({ type: 'toolCall', id: call.toolCallId, name: 'bash', arguments: { command } }, 'toolUse');
  out({ type: 'tool_execution_start', ...call, args: { command } });
  bash = spawn('/bin/sh', ['-c', command], { stdio: 'ignore' });
  await new Promise((resolve) => bash.once('close', resolve));
  bash = undefined;
  out({ type: 'tool_execution_end', ...call, isError: running.aborted, durationMs: 5, result: { content: [{ type: 'text', text: 'ready' }] } });
}
async function reply(text) {
  keep(text);
  const seconds = text.match(/慢 (\d+)/)?.[1];
  const word = text.match(/记住 ([^\s"<]+)/)?.[1];
  if (seconds) await shell(`sleep ${seconds}`);
  if (running.aborted) return;
  const known = said().flatMap((line) => line.match(/记住 ([^\s"<]+)/)?.[1] ?? []);
  const words = seconds ? '慢的做完了' : word ? `记住了 ${word}` : `第 ${said().length} 句。记得：${known.join('、') || '没有'}`;
  speak({ type: 'text', text: words }, 'stop');
}
async function run(text) {
  out({ type: 'agent_start' });
  await reply(text);
  while (!running.aborted && queue.length) {
    const next = queue.shift();
    out({ type: 'queue_update', steering: queue, followUp: [] });
    await reply(next);
  }
  out({ type: 'agent_settled', aborted: running.aborted });
}

const COMMANDS = {
  get_available_models: (id, type) => answer(id, type, { models: MODELS }),
  get_state: (id, type) =>
    answer(id, type, { model, thinkingLevel: option('--thinking') ?? 'medium', sessionId: session, sessionFile: file }),
  prompt(id, type, { message }) {
    if (running) {
      queue.push(message);
      out({ type: 'queue_update', steering: queue, followUp: [] });
      return answer(id, type, { disposition: 'queued' });
    }
    answer(id, type, { disposition: 'started' });
    running = { aborted: false };
    running.over = run(message).then(() => (running = undefined));
  },
  clear_queue(id, type) {
    const steering = queue;
    queue = [];
    out({ type: 'queue_update', steering: queue, followUp: [] });
    answer(id, type, { steering, followUp: [] });
  },
  async abort(id, type) {
    if (running) {
      running.aborted = true;
      bash?.kill('SIGKILL');
      await running.over;
    }
    answer(id, type);
  },
};

// What our extension says inside the real one once the session is up.
if (process.env.VIBENCH_PI_SESSION) {
  const { servers = [] } = JSON.parse(process.env.VIBENCH_PI_SESSION);
  const report = { failed: [], tools: servers.map(({ name }) => `mcp__${name}__tool`), known: true, authenticated: true };
  out({ type: 'extension_ui_request', id: 'u0', method: 'setStatus', statusKey: 'vibench', statusText: JSON.stringify(report) });
}
createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { id, type, ...command } = JSON.parse(line);
    const does = COMMANDS[type];
    if (does) void does(id, type, command);
    else if (type !== 'extension_ui_response') out({ id, type: 'response', command: type, success: false, error: `Unknown command: ${type}` });
  })
  .on('close', () => {
    bash?.kill('SIGKILL');
    process.exit(0);
  });
