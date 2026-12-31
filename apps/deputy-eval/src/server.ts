// The service of this machine only: the page, what it reads, and the writes it makes, which need the same origin.
import type { Database } from 'bun:sqlite';
import page from '../web/index.html';
import { ROUTES } from './api.ts';
import { BadRequest, NotFound } from './db/read.ts';
import { openStore } from './db/schema.ts';
import { labelWrites } from './labels/routes.ts';
import { progressStream, runnerFor, runWrites } from './run/routes.ts';

export const PORT = 4640;
/** The name of the machine's own proxy for this service, registered in process-compose.yaml. */
const PROXY_HOST = 'deputy-eval.vibench-dev.localhost';

const WRITES: Record<string, (db: Database, body: unknown) => unknown> = { ...labelWrites, ...runWrites };

/** A page of another site cannot reach the service by pointing its own name at 127.0.0.1: the name has to be ours. */
export const allowedHost = (host: string | null, port: number) =>
  host !== null && [`127.0.0.1:${port}`, `localhost:${port}`, PROXY_HOST].includes(host);

/** A browser names the page a write comes from; a command has to name ours too. */
function sameOrigin(request: Request, port: number): boolean {
  const origin = request.headers.get('origin');
  return !!origin && URL.canParse(origin) && allowedHost(new URL(origin).host, port);
}

const refuse = (status: number, error: string) => Response.json({ error }, { status });

async function write(db: Database, request: Request, path: string, port: number): Promise<Response> {
  const route = Object.hasOwn(WRITES, path) ? WRITES[path] : undefined;
  if (!route) return refuse(405, '只读');
  // A form of another site can post without asking first, but not as JSON.
  if (!sameOrigin(request, port) || !request.headers.get('content-type')?.startsWith('application/json'))
    return refuse(403, '只接受这个页面自己发的请求');
  const body = await request.json().catch(() => {
    throw new BadRequest('请求的内容不是 JSON');
  });
  return Response.json(await route(db, body));
}

async function answer(db: Database, request: Request, server: ReturnType<typeof Bun.serve>): Promise<Response> {
  const port = server.port!;
  if (!allowedHost(request.headers.get('host'), port)) return refuse(403, 'Host 不对');
  const url = new URL(request.url);
  if (request.method === 'POST') return write(db, request, url.pathname, port);
  if (request.method !== 'GET') return refuse(405, '只读');
  if (url.pathname === '/api/progress') return progressStream(db, request, server);
  const route = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : undefined;
  if (!route) return refuse(404, '没有这个地址');
  return Response.json(route(db, url.searchParams));
}

export function serve(
  db = openStore(),
  port = Number(process.env.DEPUTY_EVAL_PORT ?? PORT),
): ReturnType<typeof Bun.serve> {
  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    hostname: '127.0.0.1',
    port,
    // The page is built once, at the first ask; it holds no data of its own.
    development: false,
    routes: { '/': page },
    async fetch(request): Promise<Response> {
      try {
        return await answer(db, request, server);
      } catch (error) {
        if (error instanceof NotFound) return refuse(404, error.message);
        if (error instanceof BadRequest) return refuse(400, error.message);
        console.error(error);
        return refuse(500, '服务出错，见它的输出');
      }
    },
  });
  runnerFor(db).resumeInterrupted();
  return server;
}

if (import.meta.main) console.log(`deputy-eval 在 ${serve().url}`);
