// One call of a model. Claude as apps/server/src/cli/deputy-measure.ts calls it, neon as the old full evaluation did: no
// tools, no saved session, one input, in an empty folder of its own.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineOf, halted, proxyFor, type RunConfig } from './config.ts';

export interface ModelRequest {
  model: string;
  effort: string;
  system: string;
  input: string;
}

export interface Reply {
  /** quota: the account has none left. halted: Claude was paused while the call ran. */
  status: 'ok' | 'error' | 'quota' | 'halted';
  /** The model's answer; of a failed call, what the program printed. */
  text: string;
  cost: number | null;
  ms: number;
  usage: Record<string, unknown> | null;
}

const QUOTA =
  /usage limit|hit your [\w ]*limit|quota|RESOURCE_EXHAUSTED|rate.?limit|"api_error_status":\s*429|credit balance/i;

const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'];
/** What would point agy at another account or another place than the user's own sign-in. */
const AGY_DROPPED = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AGY_ADC_AUTH',
  'GEMINI_HOME',
];

/** Inherited proxy variables never get through: each is set to the configured proxy or emptied. */
function claudeEnv(config: RunConfig, proxy: string): Record<string, string> {
  const out = inherited(config, []);
  const value = proxy === 'none' ? '' : proxy;
  for (const name of PROXY_VARIABLES)
    for (const each of [name, name.toLowerCase()]) out[each] = name.startsWith('HTTP') ? value : '';
  return out;
}

function agyEnv(config: RunConfig, proxy: string): Record<string, string> {
  const dropped = [...AGY_DROPPED, ...PROXY_VARIABLES, ...PROXY_VARIABLES.map((n) => n.toLowerCase())];
  const out = inherited(config, dropped);
  out.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  out.BROWSER = '/usr/bin/false';
  if (proxy !== 'none') out.HTTP_PROXY = out.HTTPS_PROXY = proxy;
  return out;
}

function inherited(config: RunConfig, dropped: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    Object.entries(config.env).filter((e): e is [string, string] => e[1] !== undefined && !dropped.includes(e[0])),
  );
}

interface Output {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  halted: boolean;
  timedOut: boolean;
}

async function execute(
  config: RunConfig,
  command: string[],
  options: { cwd: string; env: Record<string, string>; input?: string; timeoutMs: number },
): Promise<Output> {
  const started = performance.now();
  const child = Bun.spawn(command, {
    cwd: options.cwd,
    env: options.env,
    stdin: options.input === undefined ? 'ignore' : Buffer.from(options.input),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let stopped: 'halt' | 'time' | undefined;
  let force: Timer | undefined;
  const stop = (why: 'halt' | 'time') => {
    if (stopped) return;
    stopped = why;
    child.kill('SIGTERM');
    force = setTimeout(() => child.kill('SIGKILL'), 3000);
  };
  const timeout = setTimeout(() => stop('time'), options.timeoutMs);
  const watch = setInterval(() => halted(config) && stop('halt'), config.haltPollMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return {
      code,
      stdout,
      stderr,
      ms: Math.round(performance.now() - started),
      halted: stopped === 'halt',
      timedOut: stopped === 'time',
    };
  } finally {
    clearTimeout(timeout);
    clearTimeout(force);
    clearInterval(watch);
  }
}

function json(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function failed(output: Output): Reply {
  const printed = [output.stderr, output.stdout].map((s) => s.trim()).filter(Boolean);
  const head = output.timedOut ? '超时' : `退出码 ${output.code}`;
  return {
    status: output.halted ? 'halted' : QUOTA.test(printed.join('\n')) ? 'quota' : 'error',
    text: [head, ...printed].join('\n').slice(0, 4000),
    cost: null,
    ms: output.ms,
    usage: null,
  };
}

async function askClaude(config: RunConfig, request: ModelRequest, cwd: string): Promise<Reply> {
  const output = await execute(
    config,
    [
      ...config.claude,
      '-p',
      '--safe-mode',
      '--strict-mcp-config',
      '--tools',
      '',
      '--no-session-persistence',
      '--system-prompt-snapshot',
      'off',
      '--model',
      request.model,
      '--effort',
      request.effort,
      '--output-format',
      'json',
      '--system-prompt',
      request.system,
    ],
    {
      cwd,
      env: claudeEnv(config, proxyFor(config, 'claude')),
      input: request.input,
      timeoutMs: config.timeoutMs.claude,
    },
  );
  const body = json(output.stdout);
  if (output.code !== 0 || output.halted || output.timedOut || body?.is_error || typeof body?.result !== 'string')
    return failed(output);
  return {
    status: 'ok',
    text: body.result,
    cost: typeof body.total_cost_usd === 'number' ? body.total_cost_usd : null,
    ms: output.ms,
    usage: (body.usage as Record<string, unknown>) ?? null,
  };
}

/** agy takes its system prompt from an agent file. It keeps a conversation record; its ID goes with the usage. */
async function askAgy(config: RunConfig, request: ModelRequest, folder: string): Promise<Reply> {
  const agent = join(folder, 'agent');
  const work = join(folder, 'work');
  mkdirSync(join(agent, '.agents', 'agents'), { recursive: true });
  mkdirSync(work);
  writeFileSync(
    join(agent, '.agents', 'agents', 'deputy-eval.md'),
    `---\nname: deputy-eval\ndescription: Deputy eval\nmainAgent: true\nexcludeDefaultComponents: true\ntools: []\n---\n\n${request.system}\n`,
  );
  const output = await execute(
    config,
    [
      ...config.agy,
      '--model',
      request.model,
      '--agent',
      'deputy-eval',
      '--add-dir',
      agent,
      '--disable-slash-commands',
      '--output-format',
      'json',
      '-p',
      request.input,
    ],
    { cwd: work, env: agyEnv(config, proxyFor(config, 'agy')), timeoutMs: config.timeoutMs.agy },
  );
  const body = json(output.stdout);
  if (output.code !== 0 || output.halted || output.timedOut || body?.status !== 'SUCCESS') return failed(output);
  return {
    status: 'ok',
    text: String(body.response ?? ''),
    cost: 0,
    ms: output.ms,
    usage: { ...(body.usage as Record<string, unknown>), conversation: body.conversation_id },
  };
}

export async function askModel(config: RunConfig, request: ModelRequest): Promise<Reply> {
  const folder = mkdtempSync(join(tmpdir(), 'deputy-eval-job-'));
  try {
    const ask = engineOf(request.model) === 'agy' ? askAgy : askClaude;
    return await ask(config, request, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
