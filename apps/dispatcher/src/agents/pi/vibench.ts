// The extension of every Pi session Vibench opens. It runs inside Pi, on Node: extension.ts carries it in the binary as
// text and writes it into the state directory, so nothing but node: modules can be imported here.
//
// Pi has an MCP client of its own, which we do not use: it also connects to the servers of the user in a session that
// must not have them, and cuts long results (kb/notes/2026-12-25-pi-rpc-behavior.md, section 10).
import { request } from 'node:http';

export interface McpAddress {
  name: string;
  url: string;
  bearerTokenEnv?: string;
}

/** What the driver asks for, in the variable VIBENCH_PI_SESSION. */
export interface Wanted {
  resumed: boolean;
  /** provider/id; without it Pi's own default. */
  model?: string;
  servers: McpAddress[];
  callTimeoutMs: number;
  /** A section of its own in the system prompt. */
  words?: string;
  hiddenSkills: string[];
}

/** What the driver is told once the session is up: Pi starts all the same when any of it is wrong. */
export interface Report {
  /** The servers whose tools the session does not have. */
  failed: { name: string; error: string }[];
  /** The tools the model gets. */
  tools: string[];
  /** Pi has the model in its directory. */
  known: boolean;
  /** Its provider is signed in. */
  authenticated: boolean;
}

/** The parts of Pi's extension API that are used (docs/extensions.md of its package). */
interface Pi {
  on(event: 'before_provider_request', handler: () => void): void;
  appendEntry(customType: string): void;
  on(event: 'session_start', handler: (event: unknown, ctx: PiContext) => void): void;
  on(event: 'before_agent_start', handler: (event: { systemPromptOptions: PromptOptions }) => void): void;
  registerTool(tool: Record<string, unknown>): void;
  getActiveTools(): string[];
}
interface PiContext {
  model?: { provider: string };
  modelRegistry: {
    find(provider: string, id: string): unknown;
    hasConfiguredAuth(model: { provider: string }): boolean;
  };
  ui: { setStatus(key: string, text: string): void };
}
interface PromptOptions {
  sections?: Record<string, string>;
  skills?: { name: string }[];
}
interface Tool {
  name: string;
  description?: string;
  inputSchema: unknown;
}

/** One JSON-RPC exchange. Not fetch: with a proxy set for Pi it would send what is for this machine there as well. */
type Exchange = (method: string, params: unknown, ms: number, signal?: AbortSignal) => Promise<any>;

const CONNECT_MS = 10_000;

export default async function vibench(pi: Pi): Promise<void> {
  const { VIBENCH_PI_SESSION: asked } = process.env;
  // Loaded once more in the same process, for a subagent of the user's extensions: not a session of ours.
  if (!asked) return;
  const { model, servers, callTimeoutMs, words, hiddenSkills, resumed } = JSON.parse(asked) as Wanted;
  const connections = servers.map((server) => ({ name: server.name, exchange: connection(server) }));
  // Neither the commands of the session nor the user's extensions after us can read them.
  delete process.env.VIBENCH_PI_SESSION;
  for (const { bearerTokenEnv } of servers) if (bearerTokenEnv) delete process.env[bearerTokenEnv];

  const listed = await Promise.all(
    connections.map(async ({ name, exchange }) => ({
      name,
      exchange,
      ...(await toolsOf(exchange).then(
        (tools) => ({ tools, error: undefined }),
        (error) => ({ tools: [], error: String(error?.message ?? error) }),
      )),
    })),
  );
  for (const { name, exchange, tools } of listed)
    for (const tool of tools) pi.registerTool(toolFor(name, tool, exchange, callTimeoutMs));

  pi.on('session_start', (_event, ctx) => {
    const slash = model?.indexOf('/') ?? -1;
    const report: Report = {
      failed: listed.flatMap(({ name, error }) => (error === undefined ? [] : [{ name, error }])),
      tools: pi.getActiveTools(),
      known: model ? !!ctx.modelRegistry.find(model.slice(0, slash), model.slice(slash + 1)) : !!ctx.model,
      authenticated: !!ctx.model && ctx.modelRegistry.hasConfiguredAuth(ctx.model),
    };
    ctx.ui.setStatus('vibench', JSON.stringify(report));
  });
  // Pi timestamps custom entries itself and leaves them out of the model context.
  // A resumed session (including one from before this marker) is never a new start.
  let marked = resumed;
  pi.on('before_provider_request', () => {
    if (marked) return;
    marked = true;
    pi.appendEntry('vibench-first-request');
  });
  pi.on('before_agent_start', ({ systemPromptOptions: prompt }) => {
    if (prompt.skills) prompt.skills = prompt.skills.filter(({ name }) => !hiddenSkills.includes(name));
    if (words !== undefined) prompt.sections = { ...prompt.sections, vibench: words };
  });
}

function toolFor(server: string, tool: Tool, exchange: Exchange, callTimeoutMs: number): Record<string, unknown> {
  return {
    name: `mcp__${server}__${tool.name}`,
    label: tool.name,
    description: tool.description ?? '',
    parameters: tool.inputSchema,
    // One after another, in the order the model wrote them: they change what the next one finds.
    executionMode: 'sequential',
    async execute(_id: string, args: unknown, signal?: AbortSignal) {
      const { content, isError } = await exchange(
        'tools/call',
        { name: tool.name, arguments: args },
        callTimeoutMs,
        signal,
      );
      return { content, isError: isError === true, details: undefined };
    },
  };
}

async function toolsOf(exchange: Exchange): Promise<Tool[]> {
  const client = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vibench', version: '1' } };
  await exchange('initialize', client, CONNECT_MS);
  const { tools } = await exchange('tools/list', {}, CONNECT_MS);
  if (!Array.isArray(tools) || !tools.length) throw new Error('it lists no tools');
  return tools;
}

function connection({ url, bearerTokenEnv }: McpAddress): Exchange {
  const token = bearerTokenEnv && process.env[bearerTokenEnv];
  let seq = 0;
  return (method, params, ms, signal) => {
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const limit = AbortSignal.timeout(ms);
    const sent = request(
      url,
      {
        method: 'POST',
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(token && { authorization: `Bearer ${token}` }),
        },
      },
      (response) => {
        const parts: Buffer[] = [];
        response.on('data', (part: Buffer) => parts.push(part));
        response.on('error', reject);
        response.on('end', () => {
          if (response.statusCode !== 200) return reject(new Error(`HTTP ${response.statusCode}`));
          answer(Buffer.concat(parts).toString('utf8')).then(resolve, reject);
        });
      },
    );
    sent.on('error', reject);
    sent.end(JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }));
    return promise;
  };
}

async function answer(body: string): Promise<unknown> {
  const { result, error } = JSON.parse(body);
  if (error) throw new Error(error.message);
  return result;
}
