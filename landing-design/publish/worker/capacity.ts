import { minute, query, status, type Env, type Settings } from './access.ts';

const FRESH_MS = 3 * minute;

export async function publicState(env: Env, now: number): Promise<'full' | 'open' | 'checking'> {
  const { results } = await query(
    env,
    'SELECT used,hostlimit FROM capacity_state WHERE id=1 AND at>?',
    now - FRESH_MS,
  ).run();
  if (!results.length) return 'checking';
  return Number(results[0].used) >= Number(results[0].hostlimit) ? 'full' : 'open';
}

async function report(env: Env, now: number, limit: number, used: number) {
  await query(
    env,
    `INSERT INTO capacity_state(id,hostlimit,used,at) VALUES(1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET hostlimit=excluded.hostlimit,used=excluded.used,at=excluded.at
      WHERE excluded.at>=capacity_state.at`,
    limit,
    used,
    now,
  ).run();
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const count = (v: unknown, min: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= 100000;

export async function capacity(env: Env, body: Record<string, unknown>, settings: Settings) {
  if (Object.keys(body).length !== 3 || !count(body.limit, 1) || !count(body.used, 0)) return status(400);
  await report(env, settings.now(), body.limit as number, body.used as number);
  return status(204);
}

export async function admit(env: Env, body: Record<string, unknown>, settings: Settings) {
  const { memberId, grantId } = body;
  if (
    Object.keys(body).length !== 5 ||
    typeof memberId !== 'string' ||
    typeof grantId !== 'string' ||
    !uuid.test(memberId) ||
    !uuid.test(grantId) ||
    !count(body.limit, 1) ||
    !count(body.used, 0)
  )
    return status(400);
  const now = settings.now();
  await report(env, now, body.limit as number, body.used as number);
  const { results } = await query(
    env,
    `SELECT 1 FROM members m JOIN grants g ON g.member_id=m.id
    WHERE m.id=? AND g.id=? AND g.state!='closed' AND g.expires_at>?
    AND m.relay_state IN ('open','registered','unknown')`,
    memberId,
    grantId,
    now,
  ).run();
  if (!results.length) return status(404);
  const open = (body.used as number) < (body.limit as number);
  return Response.json(
    { version: 1, memberId, grantId, decision: open ? 'admit' : 'full' },
    { headers: { 'cache-control': 'no-store' } },
  );
}
