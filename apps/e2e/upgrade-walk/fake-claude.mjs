#!/usr/bin/env node
// A stand-in for claude on the walkthrough's host: speaks what the Agent SDK expects of the program, talks to nobody.
// The shapes are those of packages/sessions/test/fixtures/claude-*.json. It keeps a transcript where claude does and
// answers out of it alone, so that an answer after a resume shows whether the conversation goes on:
//   "记住 X"      → "记住了 X"
//   "慢 <秒>"     → a Bash tool call that takes that long, then "慢的做完了"
//   "跑 <命令>"   → a Bash tool call of that command, then "跑完了：<its last line>"
//   a line ending in "工具 <name> <JSON>"  → a call of that tool of ours (open_worker of a Coordinator), then "工具说：<its answer>"
//   anything else → "第 N 句。记得：X、Y"   (N counts the user's messages, "Continue." included), and after
//                   "还记得吗 <mark>" with that mark before it, which no earlier answer has
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const VERSION = '2.1.332';
const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  console.log(`${VERSION} (Claude Code)`);
  process.exit(0);
}
const option = (name) =>
  argv.includes(name) ? argv[argv.indexOf(name) + 1] : argv.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const resumed = option('--resume');
const session = resumed ?? option('--session-id') ?? randomUUID();
const model = option('--model') ?? 'claude-sonnet-5';
const folder = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
const transcript = join(folder, `${session}.jsonl`);

if (resumed && !existsSync(transcript)) {
  console.error(`No conversation found with session ID: ${resumed}`);
  process.exit(1);
}
/** The MCP servers of the session. Their credentials are in the environment, named in the headers as claude expands them. */
const servers = Object.entries(JSON.parse(option('--mcp-config') ?? '{}').mcpServers ?? {}).map(([name, { url, headers = {} }]) => ({
  name,
  url,
  headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, value.replace(/\$\{(\w+)\}/g, (_, variable) => process.env[variable] ?? '')])),
}));
const read = () => (existsSync(transcript) ? readFileSync(transcript, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
function keep(entry) {
  mkdirSync(folder, { recursive: true });
  appendFileSync(transcript, `${JSON.stringify({ sessionId: session, cwd: process.cwd(), version: VERSION, timestamp: new Date().toISOString(), ...entry })}\n`);
}
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const say = (message) => write({ session_id: session, uuid: randomUUID(), ...message });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (content) => (typeof content === 'string' ? content : content.filter((block) => block.type === 'text').map((block) => block.text).join('\n'));

const USAGE = { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 5, service_tier: 'standard' };
function assistant(block, stop) {
  const message = { model, id: `msg_${randomUUID().replaceAll('-', '')}`, type: 'message', role: 'assistant', content: [block], stop_reason: stop, stop_sequence: null, usage: USAGE };
  const uuid = randomUUID();
  keep({ type: 'assistant', uuid, message });
  say({ type: 'assistant', uuid, message, parent_tool_use_id: null });
}

let bash;
let stopped = false;
async function shell(command) {
  const id = `toolu_${randomUUID().replaceAll('-', '')}`;
  assistant({ type: 'tool_use', id, name: 'Bash', input: { command, description: 'Run' } }, 'tool_use');
  bash = spawn('/bin/sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [bash.stdout, bash.stderr]) stream.on('data', (data) => (said += data));
  await new Promise((resolve) => bash.once('close', resolve));
  bash = undefined;
  const content = [{ tool_use_id: id, type: 'tool_result', content: stopped ? 'interrupted' : said, is_error: stopped }];
  const uuid = randomUUID();
  keep({ type: 'user', uuid, message: { role: 'user', content } });
  say({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null });
  return said.trim().split('\n').at(-1);
}

async function ask({ url, headers }, method, params) {
  const answer = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const { result, error } = JSON.parse(await answer.text());
  if (error) throw new Error(error.message);
  return result;
}
async function tool(name, args) {
  const id = `toolu_${randomUUID().replaceAll('-', '')}`;
  assistant({ type: 'tool_use', id, name: `mcp__${servers[0].name}__${name}`, input: args }, 'tool_use');
  const { content, isError = false } = await ask(servers[0], 'tools/call', { name, arguments: args });
  const uuid = randomUUID();
  const message = { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content, is_error: isError }] };
  keep({ type: 'user', uuid, message });
  say({ type: 'user', uuid, message, parent_tool_use_id: null });
  return text(content);
}

async function turn(input) {
  const started = Date.now();
  stopped = false;
  const asked = text(input.message.content);
  const lifecycle = (state) => say({ type: 'command_lifecycle', command_uuid: input.uuid, state });
  lifecycle('queued');
  lifecycle('started');
  say({
    type: 'system', subtype: 'init', cwd: process.cwd(), tools: ['Bash', 'Read', 'Write'], mcp_servers: servers.map(({ name }) => ({ name, status: 'connected' })), model,
    permissionMode: option('--permission-mode') ?? 'default', slash_commands: [], apiKeySource: 'none',
    claude_code_version: VERSION, output_style: 'default', agents: [], skills: [], plugins: [],
  });
  keep({ type: 'user', uuid: input.uuid, message: { role: 'user', content: input.message.content } });
  say({ ...input, isReplay: true, timestamp: new Date().toISOString() });
  await pause(200);
  const seconds = asked.match(/慢 (\d+)/)?.[1];
  const call = asked.match(/工具 (\w+) (\{.*\})$/m);
  let answer;
  if (call) {
    answer = `工具说：${await tool(call[1], JSON.parse(call[2])).catch((error) => error.message)}`;
  } else if (seconds) {
    await shell(`sleep ${seconds}; echo ready`);
    answer = '慢的做完了';
  } else if (/^跑 /.test(asked)) {
    answer = `跑完了：${await shell(asked.slice(2))}`;
  } else if (/记住 \S+/.test(asked)) {
    answer = `记住了 ${asked.match(/记住 ([^\s"<]+)/)[1]}`;
  } else {
    const said = read().filter((entry) => entry.type === 'user').map((entry) => text(entry.message.content)).filter(Boolean);
    const known = said.flatMap((line) => line.match(/记住 ([^\s"<]+)/)?.[1] ?? []);
    const mark = asked.match(/还记得吗 ([\w-]+)/)?.[1];
    answer = `${mark ? `${mark}：` : ''}第 ${said.length} 句。记得：${known.join('、') || '没有'}`;
  }
  if (!stopped) assistant({ type: 'text', text: answer }, 'end_turn');
  say({
    type: 'result', subtype: stopped ? 'error_during_execution' : 'success', is_error: stopped, duration_ms: Date.now() - started,
    duration_api_ms: 1, num_turns: 1, result: stopped ? undefined : answer, stop_reason: stopped ? null : 'end_turn', total_cost_usd: 0,
    usage: USAGE, modelUsage: { [model]: { inputTokens: 2, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 10, webSearchRequests: 0, costUSD: 0, contextWindow: 200000, maxOutputTokens: 64000 } },
    permission_denials: [], user_message_uuids: [input.uuid],
  });
  lifecycle('completed');
}

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODELS = [
  { value: 'default', resolvedModel: 'claude-sonnet-5', displayName: 'Default', description: 'Stand-in', supportsEffort: true, supportedEffortLevels: LEVELS },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet 5', description: 'Stand-in', supportsEffort: true, supportedEffortLevels: LEVELS },
  { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', description: 'Stand-in', supportsEffort: true, supportedEffortLevels: LEVELS },
];
const ANSWERS = {
  initialize: () => ({
    commands: [], agents: [], output_style: 'default', available_output_styles: ['default'], models: MODELS, pid: process.pid,
    account: { email: 'fake@example.invalid', subscriptionType: 'max', tokenSource: 'claude.ai', apiProvider: 'firstParty' },
  }),
  get_settings: () => ({ applied: { model, effort: option('--effort') ?? 'medium' }, effective: {}, sources: [] }),
  mcp_status: () => ({ mcpServers: servers.map(({ name }) => ({ name, status: 'connected' })) }),
  interrupt: () => {
    stopped = true;
    bash?.kill('SIGKILL');
    return {};
  },
};

let queue = Promise.resolve();
createInterface({ input: process.stdin })
  .on('line', (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (message.type === 'control_request') {
      const response = ANSWERS[message.request.subtype]?.() ?? {};
      write({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
    } else if (message.type === 'user') queue = queue.then(() => turn(message));
  })
  .on('close', () => void queue.then(() => process.exit(0)));
