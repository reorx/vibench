import type { Coordinators } from '@vibench/coordinator';
import type { SessionsApi } from '@vibench/sessions';
import { AppError } from '../errors.ts';
import type { Logger } from '../logger.ts';
import type { StallWatch } from '@vibench/perf';
import { readBodyText } from './body.ts';

const LIMIT = 1024 * 1024;
type CallerPath = Parameters<Coordinators['mcp']>[1];

export function coordinatorMcp(
  coordinators: Coordinators,
  sessions: SessionsApi,
  logger: Logger,
  stalls: StallWatch,
  shutdown: AbortSignal,
) {
  return async (request: Request, id: string, path: CallerPath): Promise<Response> => {
    const started = performance.now();
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });

    const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    const sessionId = token && sessions.verifyCredential(token);
    if (!sessionId) throw new AppError(401, 'unauthorized', '会话凭据无效');

    const text = await readBodyText(request, LIMIT);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }

    // The package resolves identity for every JSON-RPC call before dispatching it.
    // A call may wait for the device (submit_artifact reads a file, at most 30 s): mcp() is async.
    const done = stalls.begin(() => `mcp ${toolOf(body)}`);
    const signal = AbortSignal.any([request.signal, shutdown]);
    const response = await coordinators.mcp(id, path, sessionId, body, { started, signal }).finally(done);
    if (response === null) return new Response(null, { status: 202 });
    for (const reply of Array.isArray(response) ? response : [response]) {
      if (!('result' in reply) || !reply.result || typeof reply.result !== 'object') continue;
      if ('tools' in reply.result && Array.isArray(reply.result.tools)) {
        logger.info('Coordinator MCP tools/list', {
          coordinatorId: id,
          sessionId,
          who: path.who === 'router' ? 'router' : path.name,
          count: reply.result.tools.length,
        });
      }
    }
    return Response.json(response);
  };
}

/** For the log: the tool a call names, else its method. Only what looks like a name: an agent may send anything. */
function toolOf(body: unknown): string {
  const call = (Array.isArray(body) ? body[0] : body) as { method?: unknown; params?: { name?: unknown } } | null;
  const name = call?.method === 'tools/call' ? call.params?.name : call?.method;
  return typeof name === 'string' && /^[a-z][a-z_/]{0,40}$/.test(name) ? name : 'unknown';
}
