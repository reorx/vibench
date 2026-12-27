import { z } from 'zod';
import { coordinatorRow, type Ctx } from '../context.ts';
import { resolveCaller, type CallerPath } from './caller.ts';
import { toolsFor, toolJsonSchema, callToolAsync, type ToolDef } from './table.ts';
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const params = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() });
type Id = string | number | null;
type Response =
  | { jsonrpc: '2.0'; id: Id; result: unknown }
  | { jsonrpc: '2.0'; id: Id; error: { code: number; message: string } };
const error = (id: Id, code: number, message: string): Response => ({ jsonrpc: '2.0', id, error: { code, message } });
const result = (id: Id, value: unknown): Response => ({ jsonrpc: '2.0', id, result: value });
const content = (text: string, isError: boolean) => ({ content: [{ type: 'text', text }], isError });
export const toolInfo = (tool: ToolDef) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: toolJsonSchema(tool),
  ...(tool.onDemand && { _meta: { 'anthropic/alwaysLoad': false as const } }),
});
/**
 * One MCP POST body. Asynchronous: submit_artifact waits for its file. A JSON-RPC batch runs its requests
 * one after another, never at once (B2 of kb/reviews/2026-12-08-rl-att-rev.md).
 */
export async function mcp(
  ctx: Ctx,
  coordinatorId: string,
  path: CallerPath,
  sessionId: string,
  body: unknown,
  request?: { started: number; signal: AbortSignal },
): Promise<Response | Response[] | null> {
  const caller = { coordinatorId, sessionId };
  async function one(req: unknown): Promise<Response | null> {
    if (!object(req) || req.jsonrpc !== '2.0' || typeof req.method !== 'string')
      return error(null, -32600, 'Invalid Request');
    if (!Object.hasOwn(req, 'id')) return null;
    const id = req.id;
    if (id !== null && typeof id !== 'string' && typeof id !== 'number') return error(null, -32600, 'Invalid Request');
    const identity = resolveCaller(ctx, ctx.db, coordinatorId, sessionId, path);
    if (!identity.ok)
      return req.method === 'tools/call'
        ? result(id, content(identity.reason, true))
        : error(id, -32000, identity.reason);
    switch (req.method) {
      case 'initialize':
        return result(id, {
          protocolVersion:
            object(req.params) && req.params.protocolVersion === '2025-11-25' ? '2025-11-25' : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'coordinator', version: '1.0' },
        });
      case 'ping':
        return result(id, {});
      case 'tools/list':
        return result(id, {
          tools: toolsFor(ctx, identity.worker, caller, coordinatorRow(ctx.db, coordinatorId)).map(toolInfo),
        });
      case 'tools/call': {
        const parsed = params.safeParse(req.params);
        if (!parsed.success) return error(id, -32602, 'Invalid params');
        if ((Array.isArray(body) || id === null) && ctx.tools.get(parsed.data.name)?.scope === 'global')
          return error(id, -32600, 'Invalid Request');
        const answer = await callToolAsync(ctx, caller, parsed.data.name, parsed.data.arguments ?? {}, request);
        return result(id, answer.ok ? content(answer.text, false) : content(answer.reason, true));
      }
      default:
        return error(id, -32601, 'Method not found');
    }
  }
  if (!Array.isArray(body)) return one(body);
  if (!body.length) return error(null, -32600, 'Invalid Request');
  const replies: Response[] = [];
  for (const req of body) {
    const reply = await one(req);
    if (reply !== null) replies.push(reply);
  }
  return replies.length ? replies : null;
}
