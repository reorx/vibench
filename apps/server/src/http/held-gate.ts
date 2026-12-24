import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';

/**
 * While the Server is held (held.ts) every request but /healthz gets 503 `updating`, before anything else looks at it.
 *
 * Without the version headers: a page of the old version takes other numbers for a reason to reload, and a 5xx without
 * them for a server that is down, for which it waits.
 *
 * GET /api/auth/me without a login answers as always (401), as that is how the command line, old and new, knows that
 * the browser entrance is up. With a login cookie, good or not, it is 503: a page that gets 401 goes to logging in.
 */
export function heldGate(held: () => boolean): MiddlewareHandler {
  return async (c, next) => {
    if (!held() || c.req.path === '/healthz') return next();
    const anonymous = getCookie(c, 'vibench_session') === undefined && c.req.header('Authorization') === undefined;
    if (anonymous && c.req.method === 'GET' && c.req.path === '/api/auth/me') return next();
    c.header('Cache-Control', 'no-store');
    return c.json({ error: { code: 'updating', message: 'Vibench 正在更新，稍后再试' } }, 503);
  };
}
