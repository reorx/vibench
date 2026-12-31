import { candidate, clock, configuration, isPublic, stopBacklog } from './trial.ts';
import {
  ceilingOf,
  rollingCount,
  day,
  digest,
  enabled,
  minute,
  query,
  unseal,
  type Env,
  type Settings,
  type Template,
} from './access.ts';
import { cleanup } from './sync.ts';

export function configuredTemplate(mail?: { version: number; subject: string; text: string }): Template | undefined {
  if (
    !mail ||
    !Number.isSafeInteger(mail.version) ||
    mail.version < 1 ||
    !mail.subject?.trim() ||
    /[\r\n{}]/.test(mail.subject) ||
    !mail.text?.includes('{{expiresAt}}') ||
    mail.text.split('{{code}}').length !== 2 ||
    !mail.text.split('\n').includes('{{code}}') ||
    /{{|}}/.test(mail.text.replace('{{expiresAt}}', '').replace('{{code}}', ''))
  )
    return;
  return {
    version: mail.version,
    render: ({ code, expiresAt }) => ({
      subject: mail.subject,
      text: mail.text.replace('{{code}}', code).replace('{{expiresAt}}', expiresAt),
    }),
  };
}

export const sendTimeout = 10000;
type Job = {
  id: string;
  grant_id: string;
  sender: string;
  template_version: number;
  attempts: number;
  payload_hash: string | null;
  recipient: string;
  sealed_code: string;
  key_version: string;
  expires_at: number;
  lease_id: string;
  lease_until: number;
  token_hash: string;
  starts_at: number;
  ends_at: number;
};
type Outcome = { state: 'manual' | 'accepted' | 'waiting' | 'failed'; error?: string; provider?: string };

type TrialProgress = { stage: 'trial_unseal' | 'trial_render' | 'trial_consume' | 'uncertain' };

async function deliver(
  env: Env,
  settings: Settings,
  job: Job,
  trial: boolean,
  progress: TrialProgress,
): Promise<Outcome> {
  if (job.key_version !== env.ACCESS_KEY_VERSION || job.template_version !== settings.template!.version)
    return { state: 'manual', error: 'configuration' };
  const code = await unseal(env, job.grant_id, job.sealed_code);
  progress.stage = 'trial_render';
  const { subject, text } = settings.template!.render({ code, expiresAt: new Date(job.expires_at).toISOString() });
  const body = JSON.stringify({ from: job.sender, to: [job.recipient], subject, text });
  const hash = await digest(body);
  if (job.payload_hash && job.payload_hash !== hash) return { state: 'manual', error: 'payload_changed' };
  let deadline = Infinity;
  if (trial) {
    progress.stage = 'trial_consume';
    if (!(await consume(env, settings, job, hash, code))) return { state: 'manual', error: 'stale' };
    progress.stage = 'uncertain';
    const now = settings.now();
    deadline = now + sendTimeout;
    if (!(now >= job.starts_at && deadline < Math.min(job.ends_at, job.lease_until, job.expires_at)))
      return { state: 'manual', error: 'deadline' };
  } else {
    const now = settings.now();
    // Recheck ownership and cancellation after rendering. Never retry an uncertain send outside the provider window.
    const { results } = await query(
      env,
      `UPDATE mail_jobs SET payload_hash=? WHERE id=? AND state='sending'
    AND lease_id=? AND lease_until>? AND first_attempt_at>? AND EXISTS(
      SELECT 1 FROM grants WHERE id=mail_jobs.grant_id AND state='registered' AND expires_at>?) RETURNING id`,
      hash,
      job.id,
      job.lease_id,
      now,
      now - day + minute,
      now,
    ).run();
    if (!results.length) return { state: 'manual', error: 'stale' };
  }
  const response = await settings.send('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(sendTimeout),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Idempotency-Key': job.id,
    },
    body,
  });
  const outcome = await classify(response, trial);
  if (trial && settings.now() >= deadline) return { state: 'manual', error: 'uncertain' };
  return outcome;
}

export async function classify(response: Response, trial: boolean): Promise<Outcome> {
  if (trial && response.status === 409) return { state: 'manual', error: 'conflict' };
  if (response.status === 429 || response.status === 408 || response.status >= 500)
    return { state: 'waiting', error: 'temporary' };
  if (response.status === 409) {
    const { name } = (await response.json()) as { name?: string };
    return name === 'concurrent_idempotent_requests'
      ? { state: 'waiting', error: 'busy' }
      : { state: 'manual', error: 'conflict' };
  }
  if (!response.ok) return { state: 'failed', error: 'permanent' };
  const { id } = (await response.json()) as { id?: string };
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
    ? { state: 'accepted', provider: id }
    : { state: 'waiting', error: 'uncertain' };
}

async function runJob(env: Env, settings: Settings, job: Job, trial = false) {
  const progress: TrialProgress = { stage: 'trial_unseal' };
  let outcome: Outcome;
  try {
    outcome = await deliver(env, settings, job, trial, progress);
  } catch (cause) {
    const stage = trial ? progress.stage : 'uncertain';
    const depth =
      stage === 'trial_consume' &&
      cause instanceof Error &&
      cause.message.includes('D1_ERROR: Expression tree is too large');
    outcome = { state: 'waiting', error: depth ? 'trial_sql_depth' : stage };
  }
  if (outcome.state === 'waiting' && (trial || job.attempts >= 5)) outcome.state = 'manual';
  const now = settings.now();
  const next = trial ? now : now + minute * 2 ** (job.attempts - 1);
  const current = trial
    ? ` AND lease_until>? AND lease_until>${clock} AND EXISTS(
    SELECT 1 FROM survey_trial_current WHERE job_id=mail_jobs.id AND state IN ('queued','spent') AND ends_at>? AND ends_at>${clock})`
    : '';
  await query(
    env,
    `UPDATE mail_jobs SET state=?,error_class=NULLIF(?,''),provider_id=NULLIF(?,''),next_attempt_at=?,
    lease_id=NULL,lease_until=NULL WHERE id=? AND lease_id=? AND state='sending'${current}`,
    outcome.state,
    outcome.error ?? '',
    outcome.provider ?? '',
    next,
    job.id,
    job.lease_id,
    ...(trial ? [now, now] : []),
  ).run();
}

const ordinary = 'NOT EXISTS(SELECT 1 FROM survey_trial_all WHERE job_id=mail_jobs.id OR grant_id=mail_jobs.grant_id)';
export async function drain(env: Env, settings: Settings) {
  const now = settings.now();
  if (!(await isPublic(env))) return drainTrial(env, settings);
  if (!enabled(env, settings)) {
    await env.DB.batch([
      ...cleanup(env, now),
      env.DB.prepare(`UPDATE mail_jobs SET state='manual',error_class='disabled',
      lease_id=NULL,lease_until=NULL WHERE state IN ('waiting','ready','claimed','sending')`),
    ]);
    return;
  }
  const lease = crypto.randomUUID();
  const rows = await env.DB.batch([
    ...cleanup(env, now),
    query(
      env,
      `UPDATE mail_jobs SET state='sending',attempts=attempts+1,first_attempt_at=COALESCE(first_attempt_at,?),
      lease_id=?,lease_until=? WHERE id IN (
        SELECT id FROM mail_jobs WHERE ${ordinary} AND state='ready' AND lease_until>? AND first_attempt_at IS NOT NULL
        ORDER BY created_at LIMIT 5)`,
      now,
      lease,
      now + 2 * minute,
      now,
    ),
    // Admission quotas alone cannot bound a backlog after a prolonged relay outage.
    query(
      env,
      `UPDATE mail_jobs SET state='sending',attempts=1,first_attempt_at=?,lease_id=?,lease_until=?
      WHERE id IN (SELECT id FROM mail_jobs WHERE ${ordinary} AND state='ready' AND lease_until>? AND first_attempt_at IS NULL
        ORDER BY created_at LIMIT MAX(0,MIN(5-(SELECT count(*) FROM mail_jobs WHERE lease_id=?),
          ?-(${rollingCount('first_attempt_at')}))))`,
      now,
      lease,
      now + 2 * minute,
      now,
      lease,
      ceilingOf(settings),
      now - day,
      now - day,
    ),
    query(
      env,
      `SELECT j.*,g.key_version,g.sealed_code,g.expires_at,m.recipient FROM mail_jobs j
      JOIN grants g ON g.id=j.grant_id JOIN members m ON m.id=g.member_id
      WHERE j.state='sending' AND j.lease_id=? AND g.state='registered' AND m.relay_state='registered'`,
      lease,
    ),
  ]);
  for (const row of rows.at(-1)!.results) await runJob(env, settings, row as Job);
}

async function drainTrial(env: Env, settings: Settings) {
  const t = await configuration(env, settings);
  const now = settings.now();
  const maintenance = [
    ...cleanup(env, now),
    stopBacklog(env),
    env.DB.prepare(`UPDATE mail_jobs SET state='manual',error_class='uncertain',lease_id=NULL,lease_until=NULL
      WHERE id IN (SELECT job_id FROM survey_trial_current)
      AND ((state='sending' AND (lease_until IS NULL OR lease_until<=${clock}))
        OR (state IN ('waiting','claimed','ready') AND EXISTS(SELECT 1 FROM survey_trial_current WHERE state='stopped')))`),
  ];
  if (!t) {
    await env.DB.batch(maintenance);
    return;
  }
  const eligible = candidate(env, settings, t, now, true);
  const lease = crypto.randomUUID();
  const rows = await env.DB.batch([
    ...maintenance,
    query(
      env,
      `UPDATE mail_jobs SET state='sending',lease_id=?,lease_until=? WHERE id IN (
      ${eligible.sql} AND j.state='ready' AND j.lease_until>? AND j.lease_until>${clock})`,
      lease,
      now + 2 * minute,
      ...eligible.args,
      now,
    ),
    query(
      env,
      `SELECT j.*,g.key_version,g.sealed_code,g.token_hash,g.expires_at,m.recipient,t.starts_at,t.ends_at
      FROM mail_jobs j JOIN survey_trial_current t ON t.job_id=j.id JOIN grants g ON g.id=j.grant_id
      JOIN members m ON m.id=g.member_id WHERE j.state='sending' AND j.lease_id=?`,
      lease,
    ),
  ]);
  const job = rows.at(-1)!.results[0];
  if (job) await runJob(env, settings, job as Job, true);
}

async function consume(env: Env, settings: Settings, job: Job, hash: string, code: string) {
  if ((await digest('vibench-relay:invite:v1\0' + code)) !== job.token_hash) return false;
  const t = await configuration(env, settings);
  if (
    !t ||
    job.recipient !== t.recipient ||
    job.sender !== env.MAIL_FROM ||
    job.template_version !== settings.template?.version ||
    job.key_version !== env.ACCESS_KEY_VERSION
  )
    return false;
  const now = settings.now();
  const eligible = candidate(env, settings, t, now, true);
  // The current_trial_consume trigger moves queued to spent in this same statement.
  const [attempt, spent] = await env.DB.batch([
    query(
      env,
      `UPDATE mail_jobs SET first_attempt_at=${clock},attempts=1,payload_hash=?
    WHERE id IN (${eligible.sql} AND (j.id=? AND j.state='sending' AND j.lease_id=? AND j.lease_until=?
      AND g.id=? AND g.token_hash=? AND g.sealed_code=? AND g.expires_at=?
      AND MIN(j.lease_until,g.expires_at,ends_at)>MAX(?,${clock})+${sendTimeout})) RETURNING id`,
      hash,
      ...eligible.args,
      job.id,
      job.lease_id,
      job.lease_until,
      job.grant_id,
      job.token_hash,
      job.sealed_code,
      job.expires_at,
      now,
    ),
    query(
      env,
      `SELECT id FROM survey_trial_current WHERE round_id=? AND job_id=? AND grant_id=?
    AND state='spent' AND attempted_at IS NOT NULL`,
      t.id,
      job.id,
      job.grant_id,
    ),
  ]);
  return attempt.results.length === 1 && spent.results.length === 1;
}
