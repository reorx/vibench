import { candidate, clock, configuration, isPublic, stopBacklog } from './trial.ts';
import { bytes, day, enabled, expire, minute, query, status, utf8, type Env, type Settings } from './access.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export async function authenticate(env: Env, request: Request, path: string, raw: string, now: number) {
  if ((env.ACCESS_SYNC_SECRET?.length ?? 0) < 32) return status(503);
  const time = request.headers.get('x-access-time') ?? '';
  const nonce = request.headers.get('x-access-nonce') ?? '';
  const signature = request.headers.get('x-access-signature') ?? '';
  if (
    !/^\d{13}$/.test(time) ||
    Math.abs(now - Number(time)) > minute ||
    !uuid.test(nonce) ||
    !/^[0-9a-f]{64}$/.test(signature)
  )
    return status(401);
  const key = await crypto.subtle.importKey(
    'raw',
    utf8(env.ACCESS_SYNC_SECRET!),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const message = ['v1', 'POST', path, time, nonce, raw].join('\n');
  if (!(await crypto.subtle.verify('HMAC', key, bytes(signature), utf8(message)))) return status(401);
  const { results } = await query(
    env,
    'INSERT OR IGNORE INTO sync_nonces VALUES (?,?) RETURNING nonce',
    nonce,
    Number(time) + minute,
  ).run();
  if (!results.length) return status(401);
}

export function cleanup(env: Env, now: number) {
  return [
    expire(env, now),
    query(env, 'DELETE FROM sync_nonces WHERE expires_at<?', now),
    query(
      env,
      `UPDATE mail_jobs SET state='manual',error_class='uncertain',lease_id=NULL,lease_until=NULL
      WHERE state IN ('waiting','sending','claimed','ready') AND
      (first_attempt_at<=? OR (attempts>=5 AND lease_until<=?))`,
      now - day + minute,
      now,
    ),
  ];
}
export async function claim(env: Env, settings: Settings) {
  if (!enabled(env, settings)) return status(503);
  const open = await isPublic(env);
  const trial = open ? undefined : await configuration(env, settings);
  if (!open && !trial) return status(503);
  const now = settings.now();
  const eligible = trial && candidate(env, settings, trial, now);
  const lease = crypto.randomUUID();
  const rows = await env.DB.batch([
    ...cleanup(env, now),
    stopBacklog(env),
    eligible
      ? query(
          env,
          `UPDATE mail_jobs SET state='claimed',lease_id=?,lease_until=?
      WHERE id IN (${eligible.sql} AND
        ((j.state='waiting' AND j.next_attempt_at<=? AND j.next_attempt_at<=${clock}) OR
        (j.state IN ('claimed','ready') AND j.lease_until<=? AND j.lease_until<=${clock})))`,
          lease,
          now + minute,
          ...eligible.args,
          now,
          now,
        )
      : query(
          env,
          `UPDATE mail_jobs SET state='claimed',lease_id=?,lease_until=? WHERE id IN (
      SELECT j.id FROM mail_jobs j JOIN grants g ON g.id=j.grant_id
      WHERE g.state!='closed' AND NOT EXISTS(SELECT 1 FROM survey_trial_all WHERE job_id=j.id OR grant_id=g.id) AND
        ((j.state='waiting' AND j.next_attempt_at<=?) OR (j.state IN ('claimed','ready','sending') AND j.lease_until<=?))
      ORDER BY j.next_attempt_at,j.id LIMIT 5)`,
          lease,
          now + minute,
          now,
          now,
        ),
    query(
      env,
      `SELECT g.id grantId,g.member_id memberId,g.expected_revision expectedRevision,
      g.token_hash tokenHash,g.expires_at expiresAt,j.lease_id leaseId FROM grants g JOIN mail_jobs j ON g.id=j.grant_id
      WHERE j.state='claimed' AND j.lease_id=?`,
      lease,
    ),
  ]);
  const grants = rows.at(-1)!.results.map((g) => ({ ...g, expiresAt: new Date(Number(g.expiresAt)).toISOString() }));
  return Response.json({ version: 1, grants }, { headers: { 'cache-control': 'no-store' } });
}

type Receipt = { memberId: string; state: string; revision: number; grantId?: string; leaseId?: string };
export async function ack(env: Env, body: Receipt, settings: Settings) {
  const now = settings.now();
  const { memberId, state, revision, grantId, leaseId } = body;
  if (!uuid.test(memberId) || typeof memberId !== 'string' || !Number.isSafeInteger(revision)) return status(400);
  if (['open', 'redeemed', 'suspended'].includes(state)) {
    if (Object.keys(body).length !== 4 || revision < 1) return status(400);
    await query(
      env,
      `UPDATE members SET relay_revision=?,relay_state=? WHERE id=? AND (relay_revision<? OR (relay_revision=? AND relay_state='unknown'))`,
      revision,
      state,
      memberId,
      revision,
      revision,
    ).run();
    return status(204);
  }
  if (
    !['registered', 'rejected'].includes(state) ||
    Object.keys(body).length !== 6 ||
    typeof grantId !== 'string' ||
    !uuid.test(grantId) ||
    typeof leaseId !== 'string' ||
    !uuid.test(leaseId) ||
    revision < 0 ||
    (state === 'registered' && revision === 0)
  )
    return status(400);
  const open = await isPublic(env);
  if (!open && state === 'registered') {
    const t = await configuration(env, settings);
    if (!t) return status(204);
    const eligible = candidate(env, settings, t, settings.now());
    const confirmed = `SELECT 1 FROM mail_jobs j JOIN survey_trial_current t ON t.job_id=j.id AND t.grant_id=j.grant_id
      WHERE j.state='ready' AND j.grant_id=? AND j.lease_id=? AND t.state='queued' AND t.registered_at IS NOT NULL`;
    await env.DB.batch([
      query(
        env,
        `UPDATE mail_jobs SET state='ready',lease_until=? WHERE id IN (
        ${eligible.sql} AND j.state='claimed' AND j.lease_id=? AND j.lease_until>? AND j.lease_until>${clock}
        AND g.id=? AND m.id=? AND g.expected_revision=?)`,
        now + 2 * minute,
        ...eligible.args,
        leaseId,
        now,
        grantId,
        memberId,
        revision - 1,
      ),
      query(
        env,
        `UPDATE grants SET state='registered' WHERE id=? AND member_id=? AND expected_revision=?
        AND state='pending' AND EXISTS(${confirmed})`,
        grantId,
        memberId,
        revision - 1,
        grantId,
        leaseId,
      ),
      query(
        env,
        `UPDATE members SET relay_state='registered',relay_revision=? WHERE id=? AND relay_revision=?
        AND EXISTS(SELECT 1 FROM grants WHERE id=? AND member_id=members.id AND state='registered' AND expected_revision=?)
        AND EXISTS(${confirmed})`,
        revision,
        memberId,
        revision - 1,
        grantId,
        revision - 1,
        grantId,
        leaseId,
      ),
    ]);
    return status(204);
  }
  const valid = `id=? AND member_id=? AND expires_at>? AND state!='closed'
    AND ${state === 'registered' ? 'NOT EXISTS(SELECT 1 FROM survey_trial_all WHERE grant_id=grants.id) AND' : ''} EXISTS(
    SELECT 1 FROM mail_jobs WHERE grant_id=grants.id AND state='claimed' AND lease_id=? AND lease_until>?)`;
  const args = [grantId, memberId, now, leaseId, now];
  if (state === 'rejected') {
    // A lost success ack can leave D1 one version behind even after expiry. Record the
    // authenticated revision for a future application. A snapshot at this revision still wins.
    await env.DB.batch([
      query(
        env,
        `UPDATE members SET relay_revision=?,relay_state='unknown'
        WHERE id=? AND relay_revision<? AND EXISTS(SELECT 1 FROM grants WHERE ${valid})`,
        revision,
        memberId,
        revision,
        ...args,
      ),
      query(env, `UPDATE grants SET state='closed',sealed_code=NULL WHERE ${valid}`, ...args),
    ]);
  } else {
    await env.DB.batch([
      query(env, `UPDATE grants SET state='registered' WHERE ${valid} AND expected_revision=?`, ...args, revision - 1),
      query(
        env,
        `UPDATE members SET relay_state='registered',relay_revision=? WHERE id=? AND relay_revision=?
        AND EXISTS(SELECT 1 FROM grants WHERE ${valid} AND state='registered' AND expected_revision=?)`,
        revision,
        memberId,
        revision - 1,
        ...args,
        revision - 1,
      ),
      query(
        env,
        `UPDATE mail_jobs SET state='ready',lease_until=? WHERE grant_id=? AND lease_id=? AND state='claimed'
        AND lease_until>? AND NOT EXISTS(SELECT 1 FROM survey_trial_all WHERE grant_id=mail_jobs.grant_id OR job_id=mail_jobs.id)
        AND EXISTS(SELECT 1 FROM grants WHERE id=? AND member_id=? AND state='registered'
          AND expected_revision=? AND expires_at>?)`,
        now + 2 * minute,
        grantId,
        leaseId,
        now,
        grantId,
        memberId,
        revision - 1,
        now,
      ),
    ]);
  }
  return status(204);
}
