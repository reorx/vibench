// The extension that runs inside Pi (src/agents/pi/vibench.ts), against a server of the test and Pi's API in memory.
// What the real Pi makes of it is scripts/pi-surface.ts.
import { afterEach, describe, expect, it } from 'bun:test';
import { sessionVariable, SESSION_VARIABLE, type Report } from '../src/agents/pi/extension.ts';
import vibench from '../src/agents/pi/vibench.ts';
import type { OpenOptions } from '../src/agents/interface.ts';

type Handler = (event: any, ctx?: any) => void;
interface RegisteredTool {
  name: string;
  description: string;
  parameters: unknown;
  executionMode: string;
  execute(id: string, args: unknown, signal?: AbortSignal): Promise<{ content: unknown; isError: boolean }>;
}

const TOKEN = 'example-token';
const TOOLS = [
  { name: 'read_status', description: 'Read it', inputSchema: { type: 'object', properties: {} } },
  { name: 'open', inputSchema: { type: 'object' } },
];
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
  delete process.env[SESSION_VARIABLE];
  delete process.env.VIBENCH_BOARD;
});

/** An MCP server that knows the token. `call` answers a tool; without it the call stays open. */
function serve({ call, tools = TOOLS }: { call?: (params: any) => unknown; tools?: unknown[] } = {}) {
  const got: { method: string; params: any }[] = [];
  const dropped = Promise.withResolvers<void>();
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      if (request.headers.get('authorization') !== `Bearer ${TOKEN}`) return new Response('no', { status: 401 });
      const { id, method, params } = (await request.json()) as any;
      got.push({ method, params });
      const answer = (body: object) => Response.json({ jsonrpc: '2.0', id, ...body });
      if (method === 'initialize') return answer({ result: { capabilities: {} } });
      if (method === 'tools/list') return answer({ result: { tools } });
      if (call) return answer(call(params) as object);
      request.signal.addEventListener('abort', () => dropped.resolve());
      return new Promise<Response>(() => {});
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}/mcp`, got, dropped: dropped.promise };
}

async function load(options: Partial<OpenOptions>, { token = TOKEN, resumed = false } = {}) {
  process.env[SESSION_VARIABLE] = sessionVariable(options as OpenOptions, resumed);
  process.env.VIBENCH_BOARD = token;
  const handlers = new Map<string, Handler>();
  const tools: RegisteredTool[] = [];
  const entries: unknown[][] = [];
  await vibench({
    appendEntry: (...args: unknown[]) => entries.push(args),
    on: (name: string, handler: Handler) => void handlers.set(name, handler),
    registerTool: (tool: any) => void tools.push(tool),
    getActiveTools: () => ['read', ...tools.map(({ name }) => name)],
  } as any);
  /** What the driver is told, by a Pi that has these models and is signed in to these providers. */
  const report = ({ models = ['stub a/b:free'], signedIn = ['stub'] } = {}): Report => {
    let told = '';
    handlers.get('session_start')!(
      {},
      {
        model: { provider: 'stub' },
        modelRegistry: {
          find: (provider: string, id: string) => (models.includes(`${provider} ${id}`) ? {} : undefined),
          hasConfiguredAuth: (model: { provider: string }) => signedIn.includes(model.provider),
        },
        ui: { setStatus: (key: string, text: string) => key === 'vibench' && (told = text) },
      },
    );
    return JSON.parse(told);
  };
  return { tools, handlers, report, entries };
}

const board = (url: string) => ({ mcpServers: [{ name: 'board', url, bearerTokenEnv: 'VIBENCH_BOARD' }] });

describe('the Vibench extension of Pi', () => {
  it('marks the first provider request once, without payload or a new marker on resume', async () => {
    for (const resumed of [false, true]) {
      const { handlers, entries } = await load({}, { resumed });
      for (let turn = 0; turn < 2; turn++) {
        handlers.get('before_agent_start')!({ systemPromptOptions: {} });
        for (let attempt = 0; attempt < 2; attempt++)
          expect(handlers.get('before_provider_request')?.({ payload: 'SECRET' })).toBeUndefined();
      }
      expect(entries).toEqual(resumed ? [] : [['vibench-first-request']]);
    }
  });

  it('registers the tools of the server and calls them with the credential, which nobody after it can read', async () => {
    const { url, got } = serve({ call: ({ name }) => ({ result: { content: [{ type: 'text', text: name }] } }) });
    const { tools } = await load(board(url));
    expect(tools).toMatchObject([
      {
        name: 'mcp__board__read_status',
        description: 'Read it',
        parameters: TOOLS[0]!.inputSchema,
        executionMode: 'sequential',
      },
      { name: 'mcp__board__open', description: '' },
    ]);
    expect(process.env[SESSION_VARIABLE]).toBeUndefined();
    expect(process.env.VIBENCH_BOARD).toBeUndefined();
    expect(await tools[1]!.execute('c', { a: 1 })).toMatchObject({
      content: [{ type: 'text', text: 'open' }],
      isError: false,
    });
    expect(got.at(-1)).toEqual({ method: 'tools/call', params: { name: 'open', arguments: { a: 1 } } });
  });

  it('gives the model what the server answers, uncut, and its errors as errors', async () => {
    const long = '中'.repeat(60_000);
    const answers = [
      { result: { content: [{ type: 'text', text: long }], isError: true } },
      { error: { code: -32001, message: 'The operation timed out.' } },
    ];
    const { url } = serve({ call: () => answers.shift() });
    const { tools } = await load(board(url));
    expect(await tools[0]!.execute('c', {})).toMatchObject({ content: [{ type: 'text', text: long }], isError: true });
    await expect(tools[0]!.execute('c', {})).rejects.toThrow('The operation timed out.');
  });

  it('drops a call that is interrupted, or takes longer than it may', async () => {
    const first = serve();
    const { tools } = await load(board(first.url));
    const controller = new AbortController();
    const calling = tools[0]!.execute('c', {}, controller.signal);
    while (!first.got.some(({ method }) => method === 'tools/call')) await Bun.sleep(1);
    controller.abort();
    await expect(calling).rejects.toThrow();
    await first.dropped;

    const second = serve();
    const { tools: late } = await load({ ...board(second.url), mcpToolTimeoutMs: 30 });
    await expect(late[0]!.execute('c', {})).rejects.toThrow();
  });

  it('reports the servers it could not reach, and has the tools of the others', async () => {
    const good = serve();
    const refused = serve();
    const empty = serve({ tools: [] });
    const { report } = await load({
      mcpServers: [
        { name: 'good', url: good.url, bearerTokenEnv: 'VIBENCH_BOARD' },
        { name: 'refused', url: refused.url },
        { name: 'empty', url: empty.url, bearerTokenEnv: 'VIBENCH_BOARD' },
        { name: 'gone', url: 'http://127.0.0.1:1/mcp' },
      ],
    });
    const { failed, tools } = report();
    expect(failed.map(({ name }) => name)).toEqual(['refused', 'empty', 'gone']);
    expect(failed[0]!.error).toBe('HTTP 401');
    expect(tools).toEqual(['read', 'mcp__good__read_status', 'mcp__good__open']);
  });

  it('reports whether Pi knows the model, whose name may have slashes and colons, and is signed in', async () => {
    const { report } = await load({ model: 'stub/a/b:free' });
    expect(report()).toEqual({ failed: [], tools: ['read'], known: true, authenticated: true });
    expect(report({ models: [], signedIn: [] })).toMatchObject({ known: false, authenticated: false });
  });

  it('puts our words into a section of their own and hides the skills that work through the terminal', async () => {
    const { handlers } = await load({ systemAppend: 'Words.' });
    const systemPromptOptions = {
      sections: { theirs: 'x' },
      skills: [{ name: 'herdr' }, { name: 'review' }, { name: 'herdr-coordinator' }],
    };
    handlers.get('before_agent_start')!({ systemPromptOptions });
    expect(systemPromptOptions as object).toEqual({
      sections: { theirs: 'x', vibench: 'Words.' },
      skills: [{ name: 'review' }],
    });
  });

  it('does nothing in a process it is loaded into a second time', async () => {
    await vibench(new Proxy({}, { get: () => () => expect.unreachable() }) as any);
  });
});
