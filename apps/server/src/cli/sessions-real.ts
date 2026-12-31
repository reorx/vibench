// The real check of @vibench/sessions (kb/plans/coordinator/sessions-package.md, criterion 13): a session
// with an MCP server against a real claude, codex, agy or pi, through this Server's runtime and a real
// Dispatcher. For each agent: send one input; send another, and while the MCP tool `sleep` holds that turn
// open, a third (mid-turn); send a fourth that sleeps again, interrupt it and send a fifth at once; stop.
// The events the package hands over and the session's items are checked and written out.
//
// The recovery scenarios (kb/plans/coordinator/sessions-recovery.md, criterion 14), each on a session of its
// own whose agent is at work in an MCP sleep: kill, the Dispatcher killed with SIGKILL and started again;
// restart, the Dispatcher stopped with SIGTERM and started again; agent, the session's agent process group
// killed by the pid the Dispatcher recorded for it (in the sandbox's state directory, nothing else). The first
// two must come back on their own, the same harness session, with the resume words in its native record and a
// turn after them; the third ends failed, does not come back on its own, and comes back for the next input.
//
// The resend scenario (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md C4a), on a session of its own that
// is idle: an input is sent three times, and each time the connection to the Dispatcher is cut once, at a moment
// of the send (sessions-real-resend.ts: before the command is written, after it is written and before its answer,
// after the answer and before the replica of what it made). Once the connection is back each input must be in the
// agent's own record once, have one item in the device's store (<state_dir>/sessions.sqlite, read only) and one in
// the server's replica, and be delivered.
//
//   cd apps/server && mise exec -- bun src/cli/sessions-real.ts [claude] [codex] [agy] [pi] [options]
//
//   Without an agent: claude and codex. agy and pi only when named: every prompt is taken from the user's own quota,
//   with pi it is paid for (under 0.2 US dollars for a run with the default model).
//
//   --scenarios <list>     which to run, comma separated: base, kill, restart, agent, resend, and the Issue's
//                          ask, plan, compact, tasks, retry, forget, cli, image (default all; the last eight are
//                          claude's only, image agy's too, sessions-real-issue.ts)
//   --out <dir>            where the record goes (default <repo>/tmp/sessions-real/<time>)
//   --model <model>        claude's model (claude-sonnet-5)
//   --codex-model <model>  codex's model (gpt-6.1-sol, effort low)
//   --agy-model <model>    agy's model (gemini-4-neon, effort low)
//   --pi-model <model>     pi's model (anthropic/claude-haiku-5-5)
//   --pi-agent-dir <dir>   another configuration of pi than the user's, and a HOME without the user's files: one with
//                          a stub as its only provider makes a run that costs nothing
//   --keep                 keep the sandbox (temporary directory) after the run
//
// The Issue's scenarios (kb/plans/2026-12-07-runtime-layering/issue-on-sessions.md, step A7) each run a Claude session
// opened the way an Issue's will be (requests asked about, a failed start only an end): ask (a question answered, and
// again after its process was killed), plan (a plan sent back and handed in again), compact (the compaction, an input
// refused while it lasts, sent again after), tasks (a sub agent's background task stopped as an orphan), retry (a
// first start that failed, then started by the next send; a stopped session sent to with fresh), forget (a session
// deleted: detached on the device, its credential gone), cli (the session runs the command line it is allowed) and
// image (the first message's picture is named).
//
// Needs: claude and codex logged in; Bun (mise) to compile the Dispatcher into the sandbox. Claude goes
// through the Claude proxy (VIBENCH_CLAUDE_PROXY given to the script, else claude_proxy of
// ~/.vibench.dev/dispatcher.toml, read only; a run of codex alone needs none), behind a relay that records
// only where each connection goes. Codex uses the existing login through
// a symlink in a temporary CODEX_HOME. agy keeps its login in the user's keychain, found by the HOME its wrapper
// puts back; its configuration and conversations are in the sandbox (--gemini-dir). pi works with the user's own
// configuration, extensions and login, which it only reads; its conversations are in the sandbox (--session-dir), and
// its wrapper refuses `pi update`. No login is read here. A run takes about 3 to 6 minutes per agent.
//
// Everything runs in a sandbox: a temporary database, VIBENCH_HOME, HOME for the Dispatcher and a git repo per
// agent; nothing of ~/.vibench or the dev environment is used. The MCP server answers on this Server's own
// address (/mcp/real/worker), where the package points the agents: the script wraps the HTTP server's request
// listener. What is written out has the sandbox, home and repository paths and every credential replaced.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { connect, createServer as createTcpServer, type Server as TcpServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { AgentId } from '@vibench/protocol';
import { and, eq } from 'drizzle-orm';
import {
  asItems,
  asReplicaItems,
  type AutoInput,
  type LaunchOptions,
  type SessionsEvent,
  type TurnEndedEvent,
} from '@vibench/sessions';
import { claudeProxy } from '../../../e2e/src/claude-proxy.ts';
import { loadConfig } from '../config.ts';
import { createRuntime, type Runtime } from '../runtime.ts';
import { attributionProblems, mcpProblems, resumedClaudeWork, type McpRecord } from './sessions-real-checks.ts';
import { CUT_POINTS, cutNextSend, inputsInRecord, resendProblems, type ResendFacts } from './sessions-real-resend.ts';
import { createDeviceReader } from './session-inspect.ts';
import { cliEndpoint, createIssueScenarios, ISSUE_SCENARIOS, type IssueScenario, pgrep, pidsOf } from './sessions-real-issue.ts';

const REPO = resolve(import.meta.dirname, '../../../..');
const DEVICE = 'dsp_sessions_real';
const MCP_PATH = '/mcp/real/worker';
const STATUS_TEXT = 'coordinator status: all quiet';
const MODEL_ENDPOINT = 'CONNECT api.anthropic.com:443';
const TURN_MS = 240_000;
const AGENTS: readonly AgentId[] = ['claude', 'codex', 'agy', 'pi'];
const DEFAULT_AGENTS = ['claude', 'codex'] as const;
const SCENARIOS = ['base', 'kill', 'restart', 'agent', 'resend', ...ISSUE_SCENARIOS] as const;
type Scenario = (typeof SCENARIOS)[number];

const { values, positionals } = parseArgs({
  options: {
    out: { type: 'string' },
    model: { type: 'string' },
    'codex-model': { type: 'string' },
    'agy-model': { type: 'string' },
    'pi-model': { type: 'string' },
    'pi-agent-dir': { type: 'string' },
    keep: { type: 'boolean' },
    scenarios: { type: 'string' },
  },
  allowPositionals: true,
});
const chosen = (positionals.length ? positionals : DEFAULT_AGENTS) as AgentId[];
for (const agent of chosen)
  if (!AGENTS.includes(agent)) throw new Error(`unknown agent ${agent}; one of ${AGENTS.join(', ')}`);
const scenarios = (values.scenarios?.split(',') ?? SCENARIOS) as Scenario[];
for (const name of scenarios)
  if (!SCENARIOS.includes(name)) throw new Error(`unknown scenario ${name}; one of ${SCENARIOS.join(', ')}`);
const out = resolve(values.out ?? join(REPO, 'tmp/sessions-real', new Date().toISOString().replace(/[:.]/g, '-')));
mkdirSync(out, { recursive: true });
const models: Record<AgentId, { model: string; effort: string | null }> = {
  claude: { model: values.model ?? 'claude-sonnet-5', effort: null },
  codex: { model: values['codex-model'] ?? 'gpt-6.1-sol', effort: 'low' },
  agy: { model: values['agy-model'] ?? 'gemini-4-neon', effort: 'low' },
  pi: { model: values['pi-model'] ?? 'anthropic/claude-haiku-5-5', effort: null },
};

// The Claude proxy, read before the variables are cleared below, so that one given to the script counts; only a
// run with claude needs it (review R19).
const upstream = chosen.includes('claude') ? claudeProxy() : null;
if (upstream === 'none')
  throw new Error('the real check must use the Claude proxy (VIBENCH_CLAUDE_PROXY or the dev claude_proxy)');

// The script usually runs inside a claude session: its variables must not reach the agents. Only the user's own
// claude configuration directory is kept, if it is not the default one (see startDispatcher).
const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
for (const name of Object.keys(process.env))
  if (/^(CLAUDE|ANTHROPIC_|HERDR_|VIBENCH_)/.test(name)) delete process.env[name];

const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'sessions-real-')));
const vibenchHome = join(sandbox, 'vibench-home');
const agentHome = join(sandbox, 'agent-home');
const codexHome = join(sandbox, 'codex-home');
const geminiDir = join(sandbox, 'gemini');
const piSessions = join(sandbox, 'pi-sessions');
for (const dir of [vibenchHome, agentHome, codexHome, join(sandbox, 'bin')]) mkdirSync(dir, { recursive: true });
process.env.VIBENCH_HOME = vibenchHome;
const secret = randomUUID();

// ---------------------------------------------------------------------------------------------------
// What is written out: no credential, no local path.

const credentials = new Set<string>([secret]);
function clean(text: string): string {
  let result = text;
  for (const value of credentials) result = result.replaceAll(value, '<credential>');
  return result
    .replaceAll(sandbox, '<sandbox>')
    .replaceAll(sandbox.replace(/^\/private/, ''), '<sandbox>')
    .replaceAll(REPO, '<repo>')
    .replaceAll(homedir(), '<home>');
}
const write = (name: string, text: string) => writeFileSync(join(out, name), clean(text));
const jsonl = (name: string, value: unknown) => appendFileSync(join(out, name), `${clean(JSON.stringify(value))}\n`);

interface Check {
  /** The agent, the agent and a recovery scenario (claude.kill), or the run as a whole. */
  agent: string;
  name: string;
  ok: boolean;
  detail?: unknown;
}
const checks: Check[] = [];
function check(agent: Check['agent'], name: string, ok: boolean, detail?: unknown): boolean {
  checks.push({ agent, name, ok, ...(detail === undefined ? {} : { detail }) });
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${agent}: ${name}${ok || detail === undefined ? '' : ` ${clean(JSON.stringify(detail))}`}`,
  );
  return ok;
}

async function waitFor<T>(what: string, probe: () => T | undefined | false, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs / 1000} s waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

// ---------------------------------------------------------------------------------------------------
// The Claude proxy relay: passes every connection on unchanged, recording its first line (the host only).

const proxied: string[] = [];
async function startRelay(upstreamUrl: URL): Promise<TcpServer> {
  if (upstreamUrl.protocol !== 'http:') throw new Error('the relay only chains to an http:// proxy');
  const server = createTcpServer((client) => {
    const remote = connect(Number(upstreamUrl.port || 80), upstreamUrl.hostname);
    const close = () => {
      client.destroy();
      remote.destroy();
    };
    client.on('error', close).on('close', close);
    remote.on('error', close).on('close', close);
    client.once('data', (chunk: Buffer) => {
      proxied.push(chunk.toString('latin1').split('\r\n', 1)[0]!.split(' ').slice(0, 2).join(' '));
      remote.write(chunk);
      client.pipe(remote);
      remote.pipe(client);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return server;
}
const relay = upstream ? await startRelay(new URL(upstream)) : null;
// Without claude there is no relay, and the Dispatcher's claude has no proxy to go through.
const relayProxy = relay ? `http://127.0.0.1:${(relay.address() as { port: number }).port}` : 'none';

// ---------------------------------------------------------------------------------------------------
// The Server: in process, a temporary database, no relay state.

const serverLog = join(sandbox, 'server.log');
// A line logged after the run removed the sandbox has nowhere to go, and must not end the process with an error
// after the checks all passed.
const fileLogger = (level: string) => (message: string, fields?: Record<string, unknown>) => {
  if (existsSync(sandbox))
    appendFileSync(serverLog, `${JSON.stringify({ at: new Date().toISOString(), level, message, ...fields })}\n`);
};
const config = {
  ...loadConfig({ VIBENCH_DISPATCHER_SECRET: secret, VIBENCH_DB_PATH: join(sandbox, 'server.sqlite') }),
  host: '127.0.0.1',
  port: 0,
  relayStateDir: undefined,
};
const runtime: Runtime = createRuntime(config, {
  logger: { info: fileLogger('info'), warn: fileLogger('warn'), error: fileLogger('error') },
});
const { sessions } = runtime.agentSessions;

// ---------------------------------------------------------------------------------------------------
// The MCP server, stateless over Streamable HTTP (kb/plans/coordinator/spikes/mcp-server.ts): status_read
// answers at once; sleep holds its call until the script releases it, the caller goes away or its time is up.

interface Sleep {
  sessionId: string;
  seconds: number;
  release(): void;
  /** How the call ended: released, cancelled (the caller went away) or timeout. */
  ended: Promise<'released' | 'cancelled' | 'timeout'>;
}
const sleeps: Sleep[] = [];
/** The calls still running, by session and JSON-RPC id: what notifications/cancelled names. */
const cancels = new Map<string, () => void>();
type Rpc = { jsonrpc: '2.0'; id?: string | number; method: string; params?: Record<string, unknown> };
const TOOLS = [
  {
    name: 'status_read',
    description: 'Read the Status of this Coordinator.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'sleep',
    description: 'Wait for the given number of seconds, then return.',
    inputSchema: { type: 'object', properties: { seconds: { type: 'number' } }, required: ['seconds'] },
  },
];

async function handleMcp(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const record: Record<string, unknown> = { at: new Date().toISOString(), http: request.method, path: url.pathname };
  const finish = (status: number, body?: unknown) => {
    jsonl('mcp.jsonl', { ...record, status });
    if (response.destroyed) return;
    response.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
    response.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const authorization = request.headers.authorization;
  const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined;
  const sessionId = token ? sessions.verifyCredential(token) : undefined;
  record.credential = !token ? 'missing' : sessionId ? 'ok' : 'wrong';
  record.session = sessionId;
  if (!sessionId) return finish(401);
  if (url.pathname !== MCP_PATH) return finish(404);
  // claude's client also asks for a stream with GET: this server has none (the spike's behaviour).
  if (request.method !== 'POST') return finish(405);
  let text = '';
  for await (const chunk of request) text += String(chunk);
  const body = JSON.parse(text) as Rpc | Rpc[];
  const calls = Array.isArray(body) ? body : [body];
  record.rpc = calls.map((call) =>
    call.method === 'tools/call' ? `tools/call:${String(call.params?.name)}` : call.method,
  );
  for (const call of calls) if (call.id === undefined) void answer(call, sessionId, response);
  const answers = await Promise.all(
    calls.filter((call) => call.id !== undefined).map((call) => answer(call, sessionId, response)),
  );
  if (!answers.length) return finish(202);
  finish(200, Array.isArray(body) ? answers : answers[0]);
}

async function answer(rpc: Rpc, sessionId: string, response: ServerResponse): Promise<unknown> {
  const result = (value: unknown) => ({ jsonrpc: '2.0', id: rpc.id, result: value });
  if (rpc.method === 'initialize')
    return result({
      protocolVersion: (rpc.params?.protocolVersion as string | undefined) ?? '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'sessions-real', version: '0.0.1' },
    });
  if (rpc.method === 'ping') return result({});
  if (rpc.method === 'notifications/cancelled') {
    // claude cancels a tool call it was interrupted in this way, on the same connection's server.
    cancels.get(`${sessionId} ${String(rpc.params?.requestId)}`)?.();
    return undefined;
  }
  if (rpc.method === 'tools/list') return result({ tools: TOOLS });
  if (rpc.method !== 'tools/call')
    return { jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: `method not found: ${rpc.method}` } };
  const name = rpc.params?.name;
  if (name === 'status_read') return result({ content: [{ type: 'text', text: STATUS_TEXT }] });
  if (name !== 'sleep')
    return result({ isError: true, content: [{ type: 'text', text: `no such tool: ${String(name)}` }] });
  const seconds = Number((rpc.params?.arguments as { seconds?: unknown } | undefined)?.seconds ?? 0);
  let release!: () => void;
  const ended = new Promise<'released' | 'cancelled' | 'timeout'>((done) => {
    release = () => done('released');
    cancels.set(`${sessionId} ${String(rpc.id)}`, () => done('cancelled'));
    response.once('close', () => done('cancelled'));
    setTimeout(() => done('timeout'), Math.min(Math.max(seconds, 1), 900) * 1000).unref();
  });
  sleeps.push({ sessionId, seconds, release, ended });
  const how = await ended;
  return result({ content: [{ type: 'text', text: how === 'timeout' ? `slept ${seconds} s` : 'woken up early' }] });
}

const [listener] = runtime.server.listeners('request') as ((
  request: IncomingMessage,
  response: ServerResponse,
) => void)[];
runtime.server.removeAllListeners('request');
const CLI_MARKER = `CLI-${randomUUID()}`;
const cliAnswer = cliEndpoint({ agentKey: config.agentKey, marker: CLI_MARKER, record: (entry) => jsonl('cli.jsonl', entry) });
runtime.server.on('request', (request: IncomingMessage, response: ServerResponse) => {
  if (cliAnswer(request, response)) return;
  if (request.url?.startsWith('/mcp/'))
    void handleMcp(request, response).catch((error) => {
      jsonl('mcp.jsonl', { at: new Date().toISOString(), error: String(error) });
      if (!response.headersSent) response.writeHead(500).end();
    });
  else listener!.call(runtime.server, request, response);
});
const { port } = await runtime.listen();

// ---------------------------------------------------------------------------------------------------
// The Dispatcher: compiled into the sandbox, started as apps/e2e/src/dispatcher.ts starts it.

function buildDispatcher(): string {
  const binary = join(sandbox, 'bin', 'vibench-dispatcher');
  const build = spawnSync(
    'bun',
    ['build', '--compile', '--target=bun-darwin-arm64', 'src/main.ts', '--outfile', binary],
    { cwd: join(REPO, 'apps/dispatcher'), encoding: 'utf8' },
  );
  write('dispatcher-build.log', `${build.stdout}${build.stderr}`);
  if (build.status !== 0) throw new Error(`compiling the Dispatcher failed, see ${join(out, 'dispatcher-build.log')}`);
  return binary;
}

const stateDir = join(vibenchHome, 'dispatcher', DEVICE);
const dispatcherConfig = join(sandbox, 'empty.toml');
const claudeWrapper = join(agentHome, 'claude');
const agyWrapper = join(agentHome, 'agy');
const piWrapper = join(agentHome, 'pi');

/** What every run of the Dispatcher shares: its empty configuration, the wrappers of claude, agy and pi, codex's login. */
function prepareAgents(): void {
  writeFileSync(dispatcherConfig, '');
  // Keeps claude's own login and settings: only the Dispatcher's HOME is the sandbox's.
  const claude = claudeWrapper;
  // As apps/e2e's wrapper: claude keeps its login per configuration directory, so the default one is left unset
  // for claude itself, as it is when the user runs claude.
  const quotedHome = `'${homedir().replaceAll("'", "'\\''")}'`;
  const unsetDefault = claudeConfigDir ? '' : `if [ "$CLAUDE_CONFIG_DIR" = ${quotedHome}/.claude ]; then unset CLAUDE_CONFIG_DIR; fi\n`;
  writeFileSync(claude, `#!/bin/sh\nexport HOME=${quotedHome}\n${unsetDefault}exec claude "$@"\n`);
  chmodSync(claude, 0o755);
  // `agy acp` takes --gemini-dir, the other commands (--version, models) do not need it.
  writeFileSync(
    agyWrapper,
    `#!/bin/sh\nexport HOME=${quotedHome}\nif [ "$1" = acp ]; then shift; exec agy acp --gemini-dir '${geminiDir}' "$@"; fi\nexec agy "$@"\n`,
  );
  chmodSync(agyWrapper, 0o755);
  // Asked about its models, the Dispatcher has pi fetch the list anew: the user's own stays as it is.
  const agentDir = values['pi-agent-dir'];
  const place = agentDir ? `PI_CODING_AGENT_DIR='${resolve(agentDir)}'` : `HOME=${quotedHome}`;
  writeFileSync(
    piWrapper,
    `#!/bin/sh\nexport ${place}\nif [ "$1" = update ]; then exit 1; fi\nif [ "$1" = --mode ]; then exec pi --session-dir '${piSessions}' "$@"; fi\nexec pi "$@"\n`,
  );
  chmodSync(piWrapper, 0o755);
  symlinkSync(join(homedir(), '.codex', 'auth.json'), join(codexHome, 'auth.json'));
}

function startDispatcher(binary: string): ChildProcess {
  const config = dispatcherConfig;
  const claude = claudeWrapper;
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      VIBENCH_SERVER_URL: `http://127.0.0.1:${port}`,
      VIBENCH_DISPATCHER_TOKEN: secret,
      VIBENCH_DISPATCHER_ID: DEVICE,
      VIBENCH_DISPATCHER_NAME: DEVICE,
      VIBENCH_HOME: vibenchHome,
      VIBENCH_STATE_DIR: stateDir,
      VIBENCH_DISPATCHER_CONFIG: config,
      VIBENCH_CLAUDE_PROXY: relayProxy,
      VIBENCH_LOG_LEVEL: 'debug',
      VIBENCH_CLAUDE_PATH: claude,
      VIBENCH_AGY_PATH: agyWrapper,
      VIBENCH_PI_PATH: piWrapper,
      HOME: agentHome,
      CLAUDE_CONFIG_DIR: claudeConfigDir ?? join(homedir(), '.claude'),
      CODEX_HOME: codexHome,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = join(sandbox, 'dispatcher.log');
  child.stdout!.on('data', (chunk: Buffer) => appendFileSync(log, chunk));
  child.stderr!.on('data', (chunk: Buffer) => appendFileSync(log, chunk));
  return child;
}

async function stopDispatcher(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  child.kill(signal);
  const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
  await exited;
  clearTimeout(timer);
}

let binary: string | undefined;
let dispatcher: ChildProcess | undefined;

/** Ends the script's own Dispatcher (SIGTERM: it stops its sessions; SIGKILL: it cannot) and starts it again. */
async function restartDispatcherProcess(signal: 'SIGTERM' | 'SIGKILL'): Promise<void> {
  await stopDispatcher(dispatcher!, signal);
  await waitFor('the Server sees the Dispatcher gone', () => !runtime.gateway.isOnline(DEVICE), 30_000);
  dispatcher = startDispatcher(binary!);
  await waitFor('the Dispatcher online again', () => runtime.gateway.isOnline(DEVICE), 60_000);
}

/**
 * The process group the script's Dispatcher recorded for the session (<state_dir>/agent-processes), killed
 * with SIGKILL, once its leader is checked to be the process recorded: the group id is its pid and its start
 * time is the recorded one. Nothing else is signalled.
 */
function killAgentGroup(sessionId: string): { pid: number } {
  const dir = join(stateDir, 'agent-processes');
  const records = readdirSync(dir)
    .filter((name) => /^\d+\.json$/.test(name))
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as { pid: number; startedAt: string; sessionId?: string });
  const record = records.find((entry) => entry.sessionId === sessionId);
  if (!record) throw new Error(`no recorded agent process for ${sessionId}`);
  const ps = spawnSync('ps', ['-o', 'pgid=,lstart=', '-p', String(record.pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  });
  const [pgid, , month, day, time, year] = ps.stdout.trim().split(/\s+/);
  const started = Date.parse(`${month} ${day} ${year} ${time} UTC`);
  if (Number(pgid) !== record.pid || Math.floor(started / 1000) !== Math.floor(Date.parse(record.startedAt) / 1000))
    throw new Error(`the recorded group ${record.pid} is not the one recorded (${ps.stdout.trim()})`);
  process.kill(-record.pid, 'SIGKILL');
  return { pid: record.pid };
}

// ---------------------------------------------------------------------------------------------------
// One agent.

function makeRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'README.md'), '# sessions-real\n');
  const git = (...args: string[]) => {
    const run = spawnSync(
      'git',
      ['-c', 'user.name=sessions-real', '-c', 'user.email=sessions-real@example.invalid', ...args],
      {
        cwd: dir,
        encoding: 'utf8',
      },
    );
    if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  };
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return dir;
}

const prompts = {
  status: `Call the status_read tool of the coordinator MCP server once and reply with exactly the text it returned.`,
  sleep: `Call the sleep tool of the coordinator MCP server once with seconds set to 120. When it returns, reply with the word SLEPT.`,
  midTurn: `One more thing for the reply you are about to give: put the word MIDTURN on a line of its own at its end.`,
  interrupted: `Call the sleep tool of the coordinator MCP server once with seconds set to 600, then reply with the word DONE.`,
  after: `Without using any tool, reply with exactly the word AFTER.`,
};

async function scenario(agent: AgentId): Promise<void> {
  const owner = `real-${agent}`;
  const events: SessionsEvent[] = [];
  const off = sessions.onEvent(owner, (event) => {
    runtime.db.transaction((tx) => {
      if (!sessions.consume(tx, event.id)) return;
      events.push(event);
      jsonl(`${agent}.events.jsonl`, event);
    });
  });
  const launch: LaunchOptions = {
    mcpServers: [{ name: 'coordinator', path: MCP_PATH, required: true }],
    interactive: false,
    ...(agent === 'claude' ? { mcpStrict: true, builtinTools: 'none' as const, loadSettings: false } : {}),
  };
  const id = runtime.db.transaction((tx) =>
    sessions.open(tx, {
      owner,
      deviceId: DEVICE,
      cwd: makeRepo(join(sandbox, `${agent}-repo`)),
      agent,
      ...models[agent],
      launch,
    }),
  );
  credentials.add(sessions.credentialOf(id));
  const ofKind = <K extends SessionsEvent['kind']>(kind: K) =>
    events.filter((event): event is Extract<SessionsEvent, { kind: K }> => event.kind === kind);
  // The turn that handled an input, or that handed it over without telling whose it is (spec「推断」: Codex's
  // turns with more than one candidate attribute none).
  const handled = (turn: TurnEndedEvent, input: string) => turn.inputs.includes(input) || turn.unattributed.includes(input);
  const turnOf = (input: string) =>
    waitFor(`the turn of input ${input}`, () => ofKind('turn_ended').find((event) => handled(event, input)), TURN_MS);
  const nextSleep = (count: number) =>
    waitFor(`sleep call ${count}`, () => sleeps.filter((call) => call.sessionId === id)[count - 1], TURN_MS);

  try {
    // The start.
    const start = await waitFor(
      'the start',
      () => events.find((event) => ['started', 'start_failed', 'ended'].includes(event.kind)),
      TURN_MS,
    );
    if (!check(agent, 'the session started', start.kind === 'started', start)) return;
    // Only claude reports its MCP servers at the start. That codex connected shows in its MCP requests, checked
    // at the end with claude's (review R17).
    if (agent === 'claude') {
      const mcp = (start as Extract<SessionsEvent, { kind: 'started' }>).mcpServers;
      check(
        agent,
        'claude: started reports the MCP server connected',
        mcp?.find((server) => server.name === 'coordinator')?.status === 'connected',
        mcp ?? null,
      );
    }

    // 1. One input, idle.
    const first = runtime.db.transaction((tx) => sessions.send(tx, id, prompts.status));
    const turn1 = await turnOf(first);
    if (!check(agent, 'turn 1 handled input 1 and completed', turn1.outcome === 'completed' && turn1.inputs.length === 1, turn1))
      return;
    check(agent, 'turn 1 replied with the tool result', turn1.reply.includes(STATUS_TEXT), turn1.reply);

    // 2. A turn held open by sleep; 3. an input sent while it runs.
    const second = runtime.db.transaction((tx) => sessions.send(tx, id, prompts.sleep));
    const sleep1 = await nextSleep(1);
    // The tool call reaches the MCP server straight from the agent; the native messages that show the turn
    // come through the Dispatcher and may arrive a moment later. Sent once the package sees the turn running.
    const calledAt = Date.now();
    await waitFor('the package sees turn 2 running', () => sessions.get(id)?.inTurn, 30_000);
    jsonl('observations.jsonl', { agent, what: 'ms from the sleep call reaching the MCP server to the package seeing the turn', ms: Date.now() - calledAt });
    const third = runtime.db.transaction((tx) => sessions.send(tx, id, prompts.midTurn));
    const sent = await waitFor(
      'the mid-turn input sent',
      () => {
        const state = sessions.input(id, third)?.delivery;
        return state !== 'queued' && state !== 'sending' && state;
      },
      TURN_MS,
    );
    sleep1.release();
    const turn2 = await turnOf(second);
    const midTurn = await waitFor(
      'the mid-turn input attributed',
      () => {
        const state = sessions.input(id, third);
        return state && (state.turn !== null || state.unattributed) && state;
      },
      TURN_MS,
    );
    check(agent, 'turn 2 completed', turn2.outcome === 'completed', turn2);
    check(agent, 'the mid-turn input was delivered', sent === 'delivered' && midTurn.delivery === 'delivered', midTurn);
    if (agent !== 'codex') {
      check(
        agent,
        `${agent}: the mid-turn input went into the running turn`,
        turn2.inputs.includes(third) && midTurn.turn === turn2.turn,
        { turn2, midTurn },
      );
      check(agent, `${agent}: the reply follows the mid-turn input`, turn2.reply.includes('MIDTURN'), turn2.reply);
    } else {
      check(
        agent,
        'codex: the steered turn explicitly attributes both inputs',
        [second, third].every((input) => turn2.inputs.includes(input)) &&
          turn2.inferred.length === 0 &&
          turn2.unattributed.length === 0 &&
          midTurn.turn === turn2.turn,
        { turn2, midTurn },
      );
      check(agent, 'codex: the reply follows the mid-turn input', turn2.reply.includes('MIDTURN'), turn2.reply);
    }

    // 4. Interrupted while sleep runs; 5. sent in the same transaction, right after the interrupt.
    const fourth = runtime.db.transaction((tx) => sessions.send(tx, id, prompts.interrupted));
    const sleep2 = await nextSleep(2);
    const { interrupted, fifth } = runtime.db.transaction((tx) => ({
      interrupted: sessions.interrupt(tx, id),
      fifth: sessions.send(tx, id, prompts.after),
    }));
    check(agent, 'interrupt took the running turn', interrupted === 'turn', interrupted);
    const turn3 = await turnOf(fourth);
    check(agent, 'turn 3 ended interrupted', turn3.outcome === 'interrupted', turn3);
    // What the agent did with the tool call it was in: recorded, not checked (the harness decides).
    const sleepAfter = await Promise.race([sleep2.ended, new Promise((done) => setTimeout(() => done('still running after 10 s'), 10_000))]);
    jsonl('observations.jsonl', { agent, what: 'the interrupted sleep call', how: sleepAfter });
    sleep2.release();
    const turn5 = await turnOf(fifth);
    check(
      agent,
      'the input after the interrupt came in a later turn',
      turn5.turn > turn3.turn && !handled(turn3, fifth),
      { turn3: turn3.turn, turn5 },
    );
    check(agent, 'its reply is AFTER', turn5.reply.includes('AFTER'), turn5.reply);

    // Quiet: handed over after the turn.
    await waitFor('settled after the last turn', () => ofKind('settled').find((event) => event.at >= turn5.at), 30_000);

    // Stop.
    runtime.db.transaction((tx) => sessions.stop(tx, id));
    const ended = await waitFor('the end', () => ofKind('ended')[0], TURN_MS);
    check(agent, 'stop ends the session as stopped', ended.reason === 'stopped' && ended.lastEnd.stopRequested, ended);
    check(
      agent,
      'get gives the end as handed over',
      JSON.stringify(sessions.get(id)?.lastEnd) === JSON.stringify(ended.lastEnd),
    );

    // The record as a whole.
    check(
      agent,
      'no input failed or went unknown',
      !events.some((event) => event.kind === 'input_failed' || event.kind === 'input_unknown'),
      events.filter((event) => event.kind.startsWith('input_')),
    );
    check(agent, 'each event handed over once', new Set(events.map((event) => event.id)).size === events.length);
    const turns = ofKind('turn_ended');
    check(
      agent,
      'every input was handled in one turn',
      [first, second, third, fourth, fifth].every((input) => turns.filter((turn) => handled(turn, input)).length === 1),
      turns.map(({ turn, inputs, unattributed }) => ({ turn, inputs, unattributed })),
    );
    // Review R18: by the ids sent, the whole of what each turn took, and each input's own record of it.
    const ids = [first, second, third, fourth, fifth];
    const attribution = attributionProblems(
      agent,
      ids,
      turns,
      ids.flatMap((input) => sessions.input(id, input) ?? []),
    );
    check(agent, 'each turn took exactly its inputs; each input names that turn', !attribution.length, attribution);
    checkItems(agent, id, ids, turns);
    const calls = readFileSync(join(out, 'mcp.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as McpRecord);
    check(
      agent,
      'every MCP request carried a session’s credential',
      calls.every((call) => call.credential === 'ok'),
      calls.map((call) => call.credential),
    );
    const reached = mcpProblems(calls.filter((call) => call.session === id));
    check(agent, 'the MCP server was reached with this session’s credential: status_read, sleep twice', !reached.length, reached);
  } finally {
    off();
    const state = sessions.get(id);
    write(`${agent}.items.json`, JSON.stringify(sessions.items(id, { limit: 1000, detail: true }), null, 2));
    write(`${agent}.session.json`, JSON.stringify(state, null, 2));
    // The inputs as the package keeps them, in the order sent: what attributionProblems reads.
    const inputs = (sessions.items(id, { limit: 1000 }).items as { kind: string; id: number }[])
      .filter((item) => item.kind === 'user_message')
      .map((item) => sessions.input(id, inputIdOfItem(id, item.id)));
    write(`${agent}.inputs.json`, JSON.stringify(inputs, null, 2));
    if (state && state.status !== 'ended') runtime.db.transaction((tx) => sessions.stop(tx, id));
    keepTranscript(agent, state?.agentSessionId ?? null);
  }
}

// ---------------------------------------------------------------------------------------------------
// The recovery scenarios.

const RESUME_WORDS = 'Your previous process was lost. Without using any tool, reply with exactly the word RESUMED.';
const autoInput = (words: string): AutoInput => ({
  resume: { text: words, textWithLost: `${words} ({count} background tasks were lost.)`, origin: 'sessions-real' },
  continue: { text: 'The usage limit is over: go on.', origin: 'sessions-real' },
});
const holdPrompt = `Call the sleep tool of the coordinator MCP server once with seconds set to 600, then reply with the word DONE.`;
const backPrompt = `Without using any tool, reply with exactly the word BACK.`;

async function recoveryScenario(agent: AgentId, kind: 'kill' | 'restart' | 'agent'): Promise<void> {
  const name = `${agent}.${kind}`;
  const owner = `real-${name}`;
  const verifyHistory = (agent === 'claude' || agent === 'codex') && kind !== 'agent';
  const wordsAfterRestart = verifyHistory ? 'Continue.' : RESUME_WORDS;
  const expectedReply = verifyHistory ? `DONE-${randomUUID()}` : 'RESUMED';
  // A separate tool after the interrupted one distinguishes resumed work from the pre-restart call.
  const opener = verifyHistory
    ? `Call the coordinator sleep tool with seconds set to 30 once. After it returns or is interrupted, call the coordinator status_read tool, then reply with exactly ${expectedReply}.`
    : holdPrompt;
  const events: SessionsEvent[] = [];
  const off = sessions.onEvent(owner, (event) => {
    runtime.db.transaction((tx) => {
      if (!sessions.consume(tx, event.id)) return;
      events.push(event);
      jsonl(`${name}.events.jsonl`, event);
    });
  });
  const cwd = makeRepo(join(sandbox, `${agent}-${kind}-repo`));
  const id = runtime.db.transaction((tx) =>
    sessions.open(tx, {
      owner,
      deviceId: DEVICE,
      cwd,
      agent,
      ...models[agent],
      launch: {
        mcpServers: [{ name: 'coordinator', path: MCP_PATH, required: true }],
        interactive: false,
        ...(agent === 'claude' ? { mcpStrict: true, builtinTools: 'none' as const, loadSettings: false } : {}),
      },
      autoInput: autoInput(wordsAfterRestart),
    }),
  );
  credentials.add(sessions.credentialOf(id));
  const ofKind = <K extends SessionsEvent['kind']>(of: K) =>
    events.filter((event): event is Extract<SessionsEvent, { kind: K }> => event.kind === of);
  const userMessage = (text: string) =>
    (sessions.items(id, { limit: 1000 }).items as { kind: string; id: number; text?: string; origin?: string }[]).find(
      (item) => item.kind === 'user_message' && item.text === text,
    );
  // After the turn that brought it back, the session settles (review cb-p4-rv R1): what the lost run had
  // handed to its harness and no turn handled holds it at work no more. The turn took its input: claude
  // lists it, codex has it as the one candidate left.
  const settledAfter = async (turn: TurnEndedEvent, input: string) => {
    check(name, 'that turn took its input (listed or inferred)', turn.inputs.includes(input), {
      inputs: turn.inputs,
      unattributed: turn.unattributed,
    });
    const settled = await waitFor(
      'settled after that turn',
      () => ofKind('settled').find((event) => event.at >= turn.at),
      30_000,
    ).catch(() => undefined);
    check(name, 'settled after that turn', settled !== undefined, { turn: turn.turn, settled: ofKind('settled') });
  };
  let harnessId: string | null = null;
  try {
    const start = await waitFor('the start', () => events.find((event) => ['started', 'start_failed', 'ended'].includes(event.kind)), TURN_MS);
    if (!check(name, 'the session started', start.kind === 'started', start)) return;
    harnessId = sessions.get(id)!.agentSessionId;

    // At work: the turn waits in an MCP sleep.
    const openingInput = runtime.db.transaction((tx) => sessions.send(tx, id, opener));
    await waitFor('the sleep call', () => sleeps.find((call) => call.sessionId === id), TURN_MS);
    await waitFor('the package sees the turn running', () => sessions.get(id)?.inTurn, 30_000);
    harnessId = sessions.get(id)!.agentSessionId;
    const at = new Date().toISOString();

    if (kind === 'agent') {
      const { pid } = killAgentGroup(id);
      jsonl('observations.jsonl', { scenario: name, what: 'killed the recorded agent process group', pid, at });
      const ended = await waitFor('the end', () => ofKind('ended')[0], TURN_MS);
      check(name, 'the end is failed', ended.reason === 'failed', ended);
      // Nothing comes back on its own: a tick or two, and no start.
      await new Promise((done) => setTimeout(done, 10_000));
      const state = sessions.get(id)!;
      check(name, 'it does not come back on its own', state.status === 'ended' && !state.recovering && !events.some((event) => event.at > ended.at && (event.kind === 'started' || event.kind === 'recovered')), { status: state.status, recovering: state.recovering, kinds: events.map((event) => event.kind) });
      const back = runtime.db.transaction((tx) => sessions.send(tx, id, backPrompt));
      const turn = await waitFor('the turn of the next input', () => ofKind('turn_ended').find((event) => event.inputs.includes(back) || event.unattributed.includes(back)), TURN_MS);
      check(name, 'an input brings it back: started (not recovered), then its turn', events.some((event) => event.kind === 'started' && event.at > ended.at) && !ofKind('recovered').length && turn.outcome === 'completed' && turn.reply.includes('BACK'), turn);
      await settledAfter(turn, back);
    } else {
      await restartDispatcherProcess(kind === 'kill' ? 'SIGKILL' : 'SIGTERM');
      jsonl('observations.jsonl', { scenario: name, what: `the Dispatcher ${kind === 'kill' ? 'killed' : 'stopped'} and started again`, at });
      const ended = await waitFor('the end', () => ofKind('ended')[0], TURN_MS);
      check(name, 'the end is lost, at work', ended.reason === 'lost' && ended.lastEnd.wasWorking, ended);
      const history = ended.lastEnd.inHistory;
      check(name, 'ended reports the inputs known to be in history', verifyHistory
        ? history.length === 1 && history[0] === openingInput
        : history.length === 0, { openingInput, history });
      const recovered = await waitFor('recovered or not', () => events.find((event) => event.kind === 'recovered' || event.kind === 'recovery_failed'), TURN_MS);
      check(name, 'it came back on its own (recovered)', recovered.kind === 'recovered', recovered);
      const words = await waitFor('the resume words', () => userMessage(wordsAfterRestart), 30_000);
      check(name, 'the resume words carry their origin', words.origin === 'sessions-real', words);
      const wordsInput = inputIdOfItem(id, words.id);
      const turn = await waitFor('the turn of the resume words', () => ofKind('turn_ended').find((event) => event.inputs.includes(wordsInput) || event.unattributed.includes(wordsInput)), TURN_MS);
      check(name, 'a turn follows the resume words', turn.outcome === 'completed' && (verifyHistory ? turn.reply.trim() === expectedReply : turn.reply.includes(expectedReply)), turn);
      await settledAfter(turn, wordsInput);
    }
    const state = sessions.get(id)!;
    check(name, 'the same harness session', state.agentSessionId === harnessId, { before: harnessId, after: state.agentSessionId });
    check(name, 'no input failed or went unknown', !events.some((event) => event.kind === 'input_failed' || event.kind === 'input_unknown'), events.filter((event) => event.kind.startsWith('input_')));
    check(name, 'each event handed over once', new Set(events.map((event) => event.id)).size === events.length);
  } finally {
    off();
    const state = sessions.get(id);
    write(`${name}.items.json`, JSON.stringify(sessions.items(id, { limit: 1000, detail: true }), null, 2));
    write(`${name}.session.json`, JSON.stringify(state, null, 2));
    for (const call of sleeps.filter((entry) => entry.sessionId === id)) call.release();
    if (state && state.status !== 'ended') runtime.db.transaction((tx) => sessions.stop(tx, id));
    await waitFor('the session ended', () => sessions.get(id)?.status === 'ended', 60_000).catch(() => undefined);
    const record = keepTranscript(agent, state?.agentSessionId ?? harnessId, cwd, name);
    if (verifyHistory && agent === 'codex') {
      // Only the opening input has this random marker. A resend would make the exact reply inconclusive.
      check(
        name,
        'native record: original instruction received once',
        inputsInRecord(agent, record, expectedReply) === 1,
      );
    }
    if (verifyHistory && agent === 'claude') {
      check(
        name,
        'native record: only Continue. after restart, then the requested tool and exact reply',
        resumedClaudeWork(record, opener, wordsAfterRestart, expectedReply),
      );
    }
    const words = kind === 'agent' ? backPrompt : wordsAfterRestart;
    check(name, 'the native record has the words it was sent after', record.includes(JSON.stringify(words).slice(1, -1)), { found: record.length > 0 });
  }
}

// ---------------------------------------------------------------------------------------------------
// The resend scenario: an input sent across a cut connection arrives once (C4a).

async function resendScenario(agent: AgentId): Promise<void> {
  const name = `${agent}.resend`;
  const owner = `real-${name}`;
  const events: SessionsEvent[] = [];
  const off = sessions.onEvent(owner, (event) => {
    runtime.db.transaction((tx) => {
      if (!sessions.consume(tx, event.id)) return;
      events.push(event);
      jsonl(`${name}.events.jsonl`, event);
    });
  });
  const cwd = makeRepo(join(sandbox, `${agent}-resend-repo`));
  const id = runtime.db.transaction((tx) =>
    sessions.open(tx, {
      owner,
      deviceId: DEVICE,
      cwd,
      agent,
      ...models[agent],
      launch: {
        mcpServers: [{ name: 'coordinator', path: MCP_PATH, required: true }],
        interactive: false,
        ...(agent === 'claude' ? { mcpStrict: true, builtinTools: 'none' as const, loadSettings: false } : {}),
      },
    }),
  );
  credentials.add(sessions.credentialOf(id));
  const devices = createDeviceReader({ path: join(stateDir, 'sessions.sqlite'), serverDb: runtime.db });
  const sent: { point: (typeof CUT_POINTS)[number]; inputId: string; token: string }[] = [];
  let record: string | null = null;
  let harnessId: string | null = null;
  try {
    const start = await waitFor('the start', () => events.find((event) => ['started', 'start_failed', 'ended'].includes(event.kind)), TURN_MS);
    if (!check(name, 'the session started', start.kind === 'started', start)) return;
    harnessId = sessions.get(id)!.agentSessionId;

    for (const point of CUT_POINTS) {
      const token = randomUUID();
      const cut = cutNextSend({ gateway: runtime.gateway, agentSessions: runtime.agentSessions, deviceId: DEVICE }, point);
      let fired = false;
      void cut.fired.then(() => {
        fired = true;
      });
      try {
        const inputId = runtime.db.transaction((tx) =>
          sessions.send(tx, id, `Without using any tool, reply with exactly the word ACK. (Reference ${token}.)`),
        );
        sent.push({ point, inputId, token });
        await waitFor(`the cut ${point}`, () => fired, 30_000);
        check(name, `${point}: the connection to the Dispatcher was cut`, !runtime.gateway.isOnline(DEVICE));
        jsonl('observations.jsonl', { scenario: name, what: `connection cut ${point}`, inputId, at: new Date().toISOString() });
        await waitFor('the Dispatcher online again', () => runtime.gateway.isOnline(DEVICE), 60_000);
        const turn = await waitFor(
          `the turn of the input ${point}`,
          () => events.flatMap((event) => (event.kind === 'turn_ended' && (event.inputs.includes(inputId) || event.unattributed.includes(inputId)) ? [event] : []))[0],
          TURN_MS,
        );
        check(name, `${point}: a turn took it and completed, the reply is ACK`, turn.outcome === 'completed' && turn.inputs.includes(inputId) && turn.reply.includes('ACK'), turn);
        await waitFor('settled after that turn', () => events.find((event) => event.kind === 'settled' && event.at >= turn.at), 30_000);
      } finally {
        cut.restore();
      }
    }

    runtime.db.transaction((tx) => sessions.stop(tx, id));
    await waitFor('the session ended', () => sessions.get(id)?.status === 'ended', 60_000);
    record = keepTranscript(agent, sessions.get(id)?.agentSessionId ?? harnessId, cwd, name);
    for (const { point, inputId, token } of sent) {
      const store = devices.store(id);
      const facts: ResendFacts = {
        inRecord: inputsInRecord(agent, record, token),
        itemsOnDevice: store.ok
          ? store.value.db.select({ id: asItems.id }).from(asItems).where(and(eq(asItems.sessionId, id), eq(asItems.inputUuid, inputId))).all().length
          : -1,
        itemsOnServer: runtime.db.select({ id: asReplicaItems.id }).from(asReplicaItems).where(and(eq(asReplicaItems.sessionId, id), eq(asReplicaItems.inputUuid, inputId))).all().length,
        delivery: sessions.input(id, inputId)?.delivery,
      };
      const problems = resendProblems(point, facts);
      check(name, `${point}: the input is in the agent's record once, has one item on the device and one on the server, and is delivered`, !problems.length, { facts, problems, ...(store.ok ? {} : { store: store.reason }) });
    }
    check(name, 'no input failed or went unknown', !events.some((event) => event.kind === 'input_failed' || event.kind === 'input_unknown'), events.filter((event) => event.kind.startsWith('input_')));
    check(name, 'each event handed over once', new Set(events.map((event) => event.id)).size === events.length);
  } finally {
    off();
    devices.close();
    const state = sessions.get(id);
    write(`${name}.items.json`, JSON.stringify(sessions.items(id, { limit: 1000, detail: true }), null, 2));
    write(`${name}.session.json`, JSON.stringify(state, null, 2));
    if (state && state.status !== 'ended') runtime.db.transaction((tx) => sessions.stop(tx, id));
    await waitFor('the session ended', () => sessions.get(id)?.status === 'ended', 60_000).catch(() => undefined);
    if (record === null) keepTranscript(agent, sessions.get(id)?.agentSessionId ?? harnessId, cwd, name);
  }
}

/**
 * The id of the input an item of the timeline is (D10: the events name inputs by it, items do not carry it).
 * The server's copy of the device's items since phase 5 step 11.
 */
function inputIdOfItem(sessionId: string, itemId: number): string {
  const row = runtime.db
    .select({ inputId: asReplicaItems.inputUuid })
    .from(asReplicaItems)
    .where(and(eq(asReplicaItems.sessionId, sessionId), eq(asReplicaItems.id, itemId)))
    .get();
  return row?.inputId ?? `no input id for item ${itemId}`;
}

function checkItems(agent: AgentId, id: string, inputs: string[], turns: TurnEndedEvent[]): void {
  const items = sessions.items(id, { limit: 1000 }).items as Record<string, unknown>[];
  const messages = items.filter((item) => item.kind === 'user_message');
  check(
    agent,
    'items: the five inputs, all delivered',
    messages.length === 5 && messages.every((item) => item.delivery === 'delivered'),
    messages.map((item) => ({ id: item.id, delivery: item.delivery })),
  );
  check(
    agent,
    'items: the input ids are the items’',
    inputs.every((input) => messages.some((item) => item.id === sessions.input(id, input)?.item)),
  );
  // claude and pi name the MCP tool in name (mcp__coordinator__sleep), codex and agy in summary (name is mcpToolCall,
  // call_mcp_tool). agy reads a tool's description from a file before its first call: a read_file of its own.
  const tools = items
    .filter((item) => item.kind === 'tool_call' && (agent !== 'agy' || item.name === 'call_mcp_tool'))
    .map((item) => ({ tool: `${String(item.name)} ${String(item.summary)}`, state: item.state }));
  const sleepCalls = tools.filter((call) => call.tool.includes('sleep'));
  check(
    agent,
    'items: the status_read call and two sleep calls',
    tools.filter((call) => call.tool.includes('status_read')).length === 1 && sleepCalls.length === 2,
    tools,
  );
  check(agent, 'items: the interrupted sleep call is unfinished', sleepCalls.map((call) => call.state).join() === 'done,unfinished', tools);
  const ends = items.filter((item) => item.kind === 'turn_end').map((item) => item.outcome);
  check(
    agent,
    'items: a turn end for each turn, as the events say',
    JSON.stringify(ends) === JSON.stringify(turns.map((turn) => turn.outcome)),
    { items: ends, events: turns.map((turn) => turn.outcome) },
  );
  check(
    agent,
    'items: started and ended',
    items.some((item) => item.kind === 'session_started') && items.some((item) => item.kind === 'session_ended'),
  );
}

/**
 * claude's own record of the session goes from ~/.claude/projects into the output; the others' are in the sandbox.
 * Returns what was written ('' when there was none).
 */
function keepTranscript(
  agent: AgentId,
  agentSessionId: string | null,
  cwd = join(sandbox, `${agent}-repo`),
  name: string = agent,
): string {
  if (!agentSessionId) return '';
  if (agent === 'claude') {
    const projects = join(homedir(), '.claude', 'projects');
    const dir = join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    const file = join(dir, `${agentSessionId}.jsonl`);
    if (!existsSync(file)) return '';
    const text = readFileSync(file, 'utf8');
    write(`${name}.transcript.jsonl`, text);
    unlinkSync(file);
    // claude may leave empty directories there (memory/): the sandbox's project goes once no file is left.
    const files = spawnSync('find', [dir, '-type', 'f'], { encoding: 'utf8' }).stdout.trim();
    if (basename(dir).includes('sessions-real') && !files) rmSync(dir, { recursive: true, force: true });
    return text;
  }
  if (agent === 'agy') {
    const file = agyRecord(agentSessionId);
    if (!existsSync(file)) return '';
    const text = readFileSync(file, 'utf8');
    write(`${name}.transcript.jsonl`, text);
    return text;
  }
  const records = agent === 'pi' ? piSessions : join(codexHome, 'sessions');
  const found = spawnSync('find', [records, '-name', `*${agentSessionId}*.jsonl`], {
    encoding: 'utf8',
  })
    .stdout.trim()
    .split('\n')
    .filter(Boolean);
  const text = found.map((file) => readFileSync(file, 'utf8')).join('');
  if (text) write(`${name}.transcript.jsonl`, text);
  return text;
}

/** agy's own record of a conversation. */
const agyRecord = (agentSessionId: string) =>
  join(geminiDir, 'antigravity-cli/brain', agentSessionId, '.system_generated/logs/transcript_full.jsonl');

/** How many prompts agy was given in this run: each one is taken from the user's quota. */
function agyPrompts(): number {
  const brain = join(geminiDir, 'antigravity-cli/brain');
  if (!existsSync(brain)) return 0;
  const records = readdirSync(brain).map(agyRecord).filter(existsSync);
  return records.reduce((sum, file) => sum + inputsInRecord('agy', readFileSync(file, 'utf8'), ''), 0);
}

// ---------------------------------------------------------------------------------------------------

const issueScenariosOf = (agent: AgentId) => createIssueScenarios({
  agent,
  runtime,
  deviceId: DEVICE,
  stateDir,
  sandbox,
  model: models[agent],
  turnMs: TURN_MS,
  cliMarker: CLI_MARKER,
  check,
  waitFor,
  jsonl,
  write,
  addCredential: (value) => credentials.add(value),
  makeRepo,
  keepTranscript,
  restartDispatcher: restartDispatcherProcess,
  cliCalls: () =>
    existsSync(join(out, 'cli.jsonl'))
      ? readFileSync(join(out, 'cli.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { session: string; credential: string })
      : [],
});

const startedAt = Date.now();
try {
  binary = buildDispatcher();
  prepareAgents();
  dispatcher = startDispatcher(binary);
  await waitFor('the Dispatcher online', () => runtime.gateway.isOnline(DEVICE), 60_000);
  for (const agent of chosen)
    for (const kind of scenarios) {
      const began = Date.now();
      const name = kind === 'base' ? agent : `${agent}.${kind}`;
      // The Issue's scenarios are about Claude's session options, which the others do not have; agy's image is not.
      const issue = ISSUE_SCENARIOS.includes(kind as IssueScenario);
      if (issue && agent !== 'claude' && !(agent === 'agy' && kind === 'image')) continue;
      try {
        if (issue) await issueScenariosOf(agent)[kind as IssueScenario]();
        else await (kind === 'base' ? scenario(agent) : kind === 'resend' ? resendScenario(agent) : recoveryScenario(agent, kind as 'kill' | 'restart' | 'agent'));
      } catch (error) {
        check(name, 'ran to the end', false, String(error));
      }
      console.log(`${name}: ${Math.round((Date.now() - began) / 1000)} s`);
    }
  if (chosen.includes('claude')) {
    check('run', 'claude: the model requests went through the proxy', proxied.includes(MODEL_ENDPOINT), [
      ...new Set(proxied),
    ]);
    check('run', 'no MCP request went through the proxy', !proxied.some((line) => line.includes('127.0.0.1')), [
      ...new Set(proxied),
    ]);
  }
} finally {
  if (dispatcher) await stopDispatcher(dispatcher);
  // By the sandbox's own directory in the command line: no other agent has it. Only looked for, never signalled.
  for (const [agent, dir] of [['agy', geminiDir], ['pi', piSessions]] as const) {
    if (!chosen.includes(agent)) continue;
    const left = pidsOf(pgrep(dir));
    check('run', `no ${agent} process is left`, left.length === 0, left);
  }
  if (chosen.includes('agy')) {
    console.log(`agy was given ${agyPrompts()} prompts`);
  }
  await runtime.close();
  relay?.close();
  for (const name of ['server.log', 'dispatcher.log'])
    if (existsSync(join(sandbox, name))) write(name, readFileSync(join(sandbox, name), 'utf8'));
  const failed = checks.filter((entry) => !entry.ok);
  write(
    'checks.json',
    JSON.stringify(
      { seconds: Math.round((Date.now() - startedAt) / 1000), agents: chosen, scenarios, models, failed: failed.length, checks },
      null,
      2,
    ),
  );
  console.log(
    `\n${checks.length - failed.length}/${checks.length} checks passed in ${Math.round((Date.now() - startedAt) / 1000)} s; record in ${out}`,
  );
  if (values.keep) console.log(`sandbox kept: ${sandbox}`);
  else rmSync(sandbox, { recursive: true, force: true });
  process.exitCode = failed.length ? 1 : 0;
}
