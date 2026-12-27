// What the real Pi is run against (scripts/pi-surface.ts): a model that answers what the last message asks for, a
// server of tools, and a HOME with none of the user's files in it. All on this machine, nothing is paid for.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

interface Reply {
  text?: string;
  /** The text goes out in this many pieces, this long apart. */
  pieces?: number;
  pauseMs?: number;
  calls?: { name: string; args: unknown }[];
  /** An HTTP error instead of an answer. */
  status?: number;
  /** The connection breaks in the middle of the answer. */
  cut?: boolean;
  /** How many tokens the request had. */
  tokens?: number;
}

/** A request for a chat completion, as far as it is read here. */
export interface ModelRequest {
  model: string;
  reasoning_effort?: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
}

export const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : ((content ?? []) as { type: string; text?: string }[]).map((part) => part.text ?? `[${part.type}]`).join('');

/**
 * What the last message of the user asks for, a part between `@then` for each answer: `@call tool {json}` (any number),
 * `@slow n ms`, `@fail status` or `@cut` (once each, then it answers), `@tokens n`. Anything else, and the end of the
 * parts, is answered with the beginning of the last message. So is a message that only has them further down, as the
 * request for a summary does.
 */
function replyTo({ messages }: ModelRequest, failed: Set<string>): Reply {
  const asked = messages.findLastIndex(({ role }) => role === 'user');
  const answers = messages.slice(asked).filter(({ role }) => role === 'assistant').length;
  const whole = textOf(messages[asked]!.content);
  if (!whole.startsWith('@')) return { text: `You said: ${whole.slice(0, 40)}` };
  const text = whole.split('@then')[answers];
  if (text === undefined) return { text: `The tool said: ${textOf(messages.at(-1)!.content).slice(0, 40)}` };
  const calls = [...text.matchAll(/@call (\S+) (\{.*?\})(?=\s|$)/g)].map(([, name, args]) => ({
    name: name!,
    args: JSON.parse(args!) as unknown,
  }));
  if (calls.length) return { text: 'On it.', calls };
  const [, pieces, pauseMs] = /@slow (\d+) (\d+)/.exec(text) ?? [];
  if (pieces) return { text: 'word '.repeat(Number(pieces)), pieces: Number(pieces), pauseMs: Number(pauseMs) };
  const [failure, status] = /@(?:fail (\d+)|cut)/.exec(text) ?? [];
  if (failure && !failed.has(text)) {
    failed.add(text);
    return status ? { status: Number(status) } : { text: 'half an', cut: true };
  }
  const tokens = Number(/@tokens (\d+)/.exec(text)?.[1] ?? 1000);
  return { text: `You said: ${text.slice(0, 40)}`, tokens };
}

export function stubModel() {
  const requests: ModelRequest[] = [];
  const failed = new Set<string>();
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 0,
    async fetch(http) {
      const request = (await http.json()) as ModelRequest;
      requests.push(request);
      const reply = replyTo(request, failed);
      if (reply.status) return Response.json({ error: { message: 'The stub refuses' } }, { status: reply.status });
      const id = `answer_${requests.length}`;
      const line = (choices: unknown[], more = {}) =>
        `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: request.model, choices, ...more })}\n\n`;
      const delta = (delta: unknown, finish: string | null = null) =>
        line([{ index: 0, delta, finish_reason: finish }]);
      const body = async function* () {
        yield delta({ role: 'assistant', content: '' });
        const { text = '', pieces = 1, calls = [], tokens = 1000 } = reply;
        const size = Math.ceil(text.length / pieces);
        for (let at = 0; at < text.length; at += size) {
          yield delta({ content: text.slice(at, at + size) });
          if (reply.pauseMs) await Bun.sleep(reply.pauseMs);
        }
        // The answer just ends, without saying that it is done.
        if (reply.cut) return;
        for (const [index, { name, args }] of calls.entries())
          yield delta({
            tool_calls: [
              {
                index,
                id: `call_${requests.length}_${index}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });
        yield delta({}, calls.length ? 'tool_calls' : 'stop');
        yield line([], { usage: { prompt_tokens: tokens, completion_tokens: 20, total_tokens: tokens + 20 } });
        yield 'data: [DONE]\n\n';
      };
      return new Response(body() as never, { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, requests, stop: () => server.stop(true) };
}

/** Tools behind a bearer token, or open to all without one. `long` never answers, and tells when its request is given up. */
export function stubTools(token: string | null, answers: Record<string, string> = { read_status: 'All is well' }) {
  const asked: string[] = [];
  const dropped = Promise.withResolvers<void>();
  const names = [...Object.keys(answers), 'long'];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 0,
    async fetch(http) {
      if (token !== null && http.headers.get('authorization') !== `Bearer ${token}`)
        return new Response('no', { status: 401 });
      if (http.method !== 'POST') return new Response(null, { status: 405 });
      const { id, method, params } = (await http.json()) as { id?: number; method: string; params?: { name: string } };
      asked.push(params?.name ?? method);
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === 'tools/call' && params!.name === 'long') {
        http.signal.addEventListener('abort', () => dropped.resolve());
        await dropped.promise;
      }
      const result = {
        initialize: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'stub', version: '1' },
        },
        'tools/list': {
          tools: names.map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
        },
        'tools/call': { content: [{ type: 'text', text: answers[params?.name ?? ''] ?? '' }] },
      }[method];
      return Response.json({ jsonrpc: '2.0', id, result });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/mcp`,
    /** The tools called, and the other methods. */
    asked,
    /** The request of `long` was given up. */
    dropped: dropped.promise,
    stop: () => server.stop(true),
  };
}

const MODELS = [
  {
    id: 'big/one:free',
    name: 'Stub Big',
    reasoning: true,
    contextWindow: 200_000,
    thinkingLevelMap: { xhigh: 'xhigh' },
  },
  { id: 'plain', name: 'Stub Plain', reasoning: false, contextWindow: 100_000 },
];

/** Its own root, HOME, agent directory with the stub as the only provider, and working directory; and the environment. */
export function stubPlace(modelUrl: string, settings: Record<string, unknown> = {}) {
  // Without the link in it: Pi tells the directory it really is in.
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'vibench-pi-'));
  const at = {
    root,
    home: join(root, 'home'),
    agent: join(root, 'agent'),
    cwd: join(root, 'repo'),
    state: join(root, 'state'),
  };
  for (const dir of [at.home, at.agent, at.cwd, at.state]) mkdirSync(dir, { recursive: true });
  const write = (path: string, content: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  };
  const stub = {
    baseUrl: modelUrl,
    api: 'openai-completions',
    apiKey: 'none',
    compat: { supportsDeveloperRole: false, supportsReasoningEffort: true },
    models: MODELS.map((model) => ({ input: ['text', 'image'], maxTokens: 8000, ...model })),
  };
  write(join(at.agent, 'models.json'), { providers: { stub } });
  write(join(at.agent, 'settings.json'), { defaultProvider: 'stub', defaultModel: 'plain', ...settings });
  return {
    ...at,
    write,
    env: { HOME: at.home, PI_CODING_AGENT_DIR: at.agent, PI_OFFLINE: '1' },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
