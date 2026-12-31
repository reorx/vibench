import { TypeID } from 'typeid-js';

export type DBValue = string | number;
interface Statement {
  bind(...values: DBValue[]): Statement;
  run(): Promise<{ results: Record<string, unknown>[] }>;
}
export interface Env {
  DB: {
    prepare(sql: string): Statement;
    batch(statements: Statement[]): Promise<{ results: Record<string, unknown>[] }[]>;
  };
  LIMIT: { limit(input: { key: string }): Promise<{ success: boolean }> };
  SURVEY_MODE?: string;
  TRIAL_ID?: string;
  TRIAL_TOKEN_HASH?: string;
  TRIAL_EMAIL?: string;
  ACCESS_KEY?: string;
  ACCESS_CODE_FORMAT?: string;
  ACCESS_KEY_VERSION?: string;
  ACCESS_SYNC_SECRET?: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  MAIL_ENABLED?: string;
  MAIL_DAILY_LIMIT?: string;
}
export interface Template {
  version: number;
  render(input: { code: string; expiresAt: string }): { subject: string; text: string };
}
export type Settings = {
  version: number;
  template?: Template;
  /** Most messages of any kind in 24 hours: a flood guard, not a quota. */
  ceiling?: number;
  now: () => number;
  send: (url: string, init: RequestInit) => Promise<Response>;
};
export const day = 86400000;
/** The flood guard on all mail in 24 hours; a test can lower it through the settings. */
export const ceilingOf = (settings: Settings) => settings.ceiling ?? 2000;
export const minute = 60000;
export const utf8 = (s: string) => new TextEncoder().encode(s);
export const hex = (data: ArrayBuffer) =>
  Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2, '0')).join('');
export const bytes = (s: string) => Uint8Array.from(s.match(/../g)!, (v) => parseInt(v, 16));
export async function digest(s: string) {
  return hex(await crypto.subtle.digest('SHA-256', utf8(s)));
}
export const status = (code: number) => new Response(null, { status: code, headers: { 'cache-control': 'no-store' } });
export const query = (env: Env, sql: string, ...values: DBValue[]) => env.DB.prepare(sql).bind(...values);

export function enabled(env: Env, settings: Settings) {
  return (
    settings.version >= 2 &&
    !!settings.template &&
    env.MAIL_ENABLED === 'true' &&
    !!env.RESEND_API_KEY?.trim() &&
    !!env.MAIL_FROM?.trim() &&
    !!env.ACCESS_KEY_VERSION?.trim() &&
    /^[a-f0-9]{64}$/.test(env.ACCESS_KEY ?? '') &&
    (env.ACCESS_SYNC_SECRET?.length ?? 0) >= 32
  );
}

async function encryptionKey(env: Env) {
  return crypto.subtle.importKey('raw', bytes(env.ACCESS_KEY!), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function newCode(format?: string) {
  // Use all 128 random bits. The default TypeID generator encodes a timestamp.
  if (format === 'typeid') return TypeID.fromUUIDBytes('vb', crypto.getRandomValues(new Uint8Array(16))).toString();
  return (
    'ri_' +
    btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '')
  );
}

export async function issue(env: Env, id: string) {
  const code = newCode(env.ACCESS_CODE_FORMAT);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8(id) },
    await encryptionKey(env),
    utf8(code),
  );
  return { hash: await digest('vibench-relay:invite:v1\0' + code), sealed: hex(iv.buffer) + hex(encrypted) };
}
export async function unseal(env: Env, id: string, sealed: string) {
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes(sealed.slice(0, 24)), additionalData: utf8(id) },
    await encryptionKey(env),
    bytes(sealed.slice(24)),
  );
  return new TextDecoder().decode(clear);
}

export const expire = (env: Env, now: number) =>
  query(env, "UPDATE grants SET state='closed',sealed_code=NULL WHERE state!='closed' AND expires_at<=?", now);

const grantSQL = `INSERT INTO grants(id,member_id,answer_id,expected_revision,token_hash,sealed_code,key_version,expires_at,state)
  SELECT ?,id,(SELECT MAX(id) FROM answers WHERE email=? COLLATE NOCASE),relay_revision,?,?,?,?,'pending'
  FROM members WHERE email_key=? AND relay_state IN ('open','registered','unknown')
  AND NOT EXISTS(SELECT 1 FROM grants WHERE member_id=members.id AND state!='closed')`;

// Only the last confirmed registration at this revision proves eligibility.
async function replaceGrant(env: Env, settings: Settings, key: string, now: number) {
  const grant = crypto.randomUUID();
  const code = await issue(env, grant);
  await env.DB.batch([
    expire(env, now),
    enqueue(env, settings, key, now),
    query(
      env,
      `INSERT INTO grants(id,member_id,answer_id,expected_revision,token_hash,sealed_code,key_version,expires_at,state)
      SELECT ?,m.id,g.answer_id,m.relay_revision,?,?,?,?,'pending'
      FROM members m JOIN grants g ON g.member_id=m.id
      WHERE m.email_key=? AND m.relay_state='registered' AND m.relay_revision=g.expected_revision+1
      AND g.state='closed' AND g.expires_at<=?
      AND NOT EXISTS(SELECT 1 FROM grants newer WHERE newer.member_id=m.id
        AND (newer.rowid>g.rowid OR newer.state!='closed'))
      AND NOT EXISTS(SELECT 1 FROM survey_trial_all WHERE grant_id=g.id)
      AND NOT EXISTS(SELECT 1 FROM withdrawn WHERE email_key=m.email_key)`,
      grant,
      code.hash,
      code.sealed,
      env.ACCESS_KEY_VERSION!,
      now + 7 * day,
      key,
      now,
    ),
    enqueue(env, settings, key, now, grant),
    discardUnscheduled(env, grant),
  ]);
}

function discardUnscheduled(env: Env, grant: string) {
  return query(
    env,
    'DELETE FROM grants WHERE id=? AND NOT EXISTS(SELECT 1 FROM mail_jobs WHERE grant_id=?)',
    grant,
    grant,
  );
}

export type Answer = { version: number; email: string; answers: object; website: string; elapsed_ms: number };
export async function apply(env: Env, settings: Settings, email: string, answer?: Answer) {
  const now = settings.now();
  const active = enabled(env, settings);
  const suspect = answer && (!!answer.website || answer.elapsed_ms < 3000);
  const statements: Statement[] = [];
  const key = await digest(email.toLowerCase());
  if (answer) {
    const reason = suspect ? 'suspect' : answer.version === 1 ? 'legacy' : !active ? 'paused' : '';
    statements.push(
      query(
        env,
        `INSERT INTO answers(form_version,email,answers,suspect,email_key,review)
      VALUES(?,?,?,?,?,CASE WHEN ?!='' THEN ? WHEN EXISTS(
        SELECT 1 FROM answers WHERE email=? COLLATE NOCASE AND invited_at IS NOT NULL
      ) THEN 'legacy_conflict' END)`,
        answer.version,
        email,
        JSON.stringify(answer.answers),
        Number(suspect),
        key,
        reason,
        reason,
        email,
      ),
    );
  }
  if (!active || suspect || settings.version < 2) {
    if (statements.length) await env.DB.batch(statements);
    return status((settings.version === 1 && answer) || active ? 204 : 503);
  }
  if (!answer) {
    await replaceGrant(env, settings, key, now);
    return status(204);
  }
  const grant = crypto.randomUUID();
  // Capture the inserted answer by email within this batch, never across D1 calls.
  const code = await issue(env, grant);
  statements.push(
    expire(env, now),
    query(
      env,
      `INSERT INTO members(id,email_key,recipient,consent_version)
        SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM withdrawn WHERE email_key=?)
        AND NOT EXISTS(SELECT 1 FROM answers WHERE email=? COLLATE NOCASE AND invited_at IS NOT NULL)
        ON CONFLICT(email_key) DO NOTHING`,
      crypto.randomUUID(),
      key,
      email,
      answer.version,
      key,
      email,
    ),
    query(env, grantSQL, grant, email, code.hash, code.sealed, env.ACCESS_KEY_VERSION!, now + 7 * day, key),
  );
  // A duplicate application cannot enqueue another delivery. Only explicit resend can.
  statements.push(enqueue(env, settings, key, now, grant));
  statements.push(
    query(
      env,
      `UPDATE answers SET review='budget'
    WHERE id=(SELECT answer_id FROM grants WHERE id=?) AND NOT EXISTS(SELECT 1 FROM mail_jobs WHERE grant_id=?)`,
      grant,
      grant,
    ),
    discardUnscheduled(env, grant),
  );
  await env.DB.batch(statements);
  return status(204);
}

export function enqueue(env: Env, settings: Settings, key: string, now: number, grant?: string) {
  const eligible = grant
    ? 'g.id=?'
    : `((g.state='registered' AND m.relay_state='registered' AND m.relay_revision=g.expected_revision+1) OR (g.state='pending' AND m.relay_revision=g.expected_revision AND EXISTS(
    SELECT 1 FROM mail_jobs WHERE grant_id=g.id AND error_class='disabled')))`;
  return query(
    env,
    `INSERT INTO mail_jobs(id,grant_id,kind,sender,template_version,created_at,state,next_attempt_at)
    SELECT ?,g.id,?,?,?,?, 'waiting',? FROM grants g JOIN members m ON m.id=g.member_id
    WHERE m.email_key=? AND g.expires_at>? AND g.key_version=? AND
    ${eligible}
    AND NOT EXISTS(SELECT 1 FROM survey_trial_all WHERE grant_id=g.id)
    AND NOT EXISTS(SELECT 1 FROM mail_jobs WHERE grant_id=g.id AND state IN ('waiting','claimed','ready','sending'))
    AND (SELECT COUNT(*) FROM mail_jobs WHERE created_at>?)+(SELECT COUNT(*) FROM notices WHERE created_at>?)<?
    AND (SELECT COUNT(*) FROM mail_jobs j JOIN grants old ON old.id=j.grant_id
      WHERE old.member_id=m.id AND COALESCE(j.first_attempt_at,j.created_at)>?)<3
    AND NOT EXISTS(SELECT 1 FROM mail_jobs j JOIN grants old ON old.id=j.grant_id
      WHERE old.member_id=m.id AND COALESCE(j.first_attempt_at,j.created_at)>?)`,
    crypto.randomUUID(),
    grant ? 'first' : 'resend',
    env.MAIL_FROM!,
    settings.template!.version,
    now,
    now,
    key,
    now,
    env.ACCESS_KEY_VERSION!,
    ...(grant ? [grant] : []),
    now - day,
    now - day,
    ceilingOf(settings),
    now - day,
    now - 5 * minute,
  );
}

// Count the trial even after a verified erasure cascades to its mail job.
export function rollingCount(column: 'created_at' | 'first_attempt_at') {
  const stamp = column === 'created_at' ? 'queued_at' : 'attempted_at';
  return `SELECT COUNT(*) FROM (
    SELECT id FROM mail_jobs WHERE ${column}>?
    UNION SELECT job_id FROM survey_trial_all WHERE ${stamp}>?
  )`;
}
