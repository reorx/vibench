import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHmac, createHash, randomUUID } from 'node:crypto';
import fixture from './access-sync.json' with { type: 'json' };
import form from '../../survey/form.json' with { type: 'json' };
import * as site from '../worker/index.ts';

export const minute = 60000;
export const day = 1440 * minute;
export const sample = {
  email: ' Test+1@example.org ',
  version: form.version,
  consent: true,
  elapsed_ms: 4000,
  website: '',
  answers: {
    tools: [],
    orchestration: [],
    personal_agents: ['none'],
    personal_agent_intent: 'yes',
    os: 'linux',
    permission: 'all',
    sandbox: 'none',
    machines: { mac: '0', linux: '1', windows: '0' },
    message: 'private answer',
  },
};
const fakeTemplate = {
  version: 1,
  render: ({ code, expiresAt }: { code: string; expiresAt: string }) => ({
    subject: 'test',
    text: code + '\n' + expiresAt,
  }),
};
const origin = 'https://survey.invalid';
export const digest = (code: string) =>
  createHash('sha256')
    .update('vibench-relay:invite:v1\0' + code)
    .digest('hex');

export function setup(
  version = sample.version,
  mode = 'public',
  beforeNext?: (db: DatabaseSync) => void,
  beforeQueue?: (db: DatabaseSync) => void,
) {
  const sql = new DatabaseSync(':memory:');
  const migrate = (name: string) =>
    sql.exec(readFileSync(new URL('../worker/migrations/' + name, import.meta.url), 'utf8'));
  migrate('0001_answers.sql');
  sql.exec(`INSERT INTO answers(form_version,email,answers,suspect,invited_at) VALUES
    (1,'test+1@example.org','{}',0,NULL),(1,'sent@example.org','{}',0,'2026-01-01')`);
  migrate('0002_access.sql');
  function prepare(query: string, args: (string | number)[] = []) {
    const stmt = sql.prepare(query);
    const execute = () => ({ results: stmt.all(...args) });
    return { bind: (...values: (string | number)[]) => prepare(query, values), execute, run: async () => execute() };
  }
  const DB = {
    prepare,
    async batch(batch: ReturnType<typeof prepare>[]) {
      sql.exec('BEGIN');
      try {
        const result = batch.map((s) => s.execute());
        sql.exec('COMMIT');
        return result;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  let now = fixture.timestamp;
  sql.function('unixepoch', (_unit: unknown) => now / 1000);
  migrate('0003_survey_trial.sql');
  beforeNext?.(sql);
  migrate('0004_next_trial.sql');
  migrate('0005_third_trial.sql');
  beforeQueue?.(sql);
  migrate('0006_queue.sql');
  if (mode === 'public')
    sql.exec(`UPDATE survey_trial_current SET state='stopped',stopped_at=${now};
    UPDATE survey_trial_current SET state='public'`);
  const env = {
    DB,
    SURVEY_MODE: mode,
    LIMIT: { limit: async () => ({ success: true }) },
    ACCESS_SYNC_SECRET: fixture.secret,
    ACCESS_KEY: '01'.repeat(32),
    ACCESS_KEY_VERSION: '1',
    RESEND_API_KEY: 'fake-key',
    MAIL_ENABLED: 'true',
    MAIL_FROM: JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')).vars.MAIL_FROM,
    MAIL_DAILY_LIMIT: '20',
  };
  const sent: { key: string; body: any }[] = [];
  const replies: (number | 'timeout')[] = [];
  const settings = {
    version,
    template: { ...fakeTemplate },
    ceiling: 2000,
    now: () => now,
    send: async (url: string, init: RequestInit) => {
      assert.equal(url, 'https://api.resend.com/emails');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('authorization'), 'Bearer fake-key');
      sent.push({ key: headers.get('idempotency-key')!, body: JSON.parse(String(init.body)) });
      const status = replies.shift() ?? 200;
      if (status === 'timeout') throw Error('test+1@example.org private answer');
      return Response.json(status === 200 ? { id: 'provider-123' } : { message: 'private answer' }, { status });
    },
  };
  const worker = site.createWorker(settings);
  const post = (path: string, input: unknown, headers = {}) =>
    worker.fetch(
      new Request(origin + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, ...headers },
        body: JSON.stringify(input),
      }),
      env,
    );
  const submit = (changes = {}) => post('/survey/submit', { ...sample, ...changes });
  const resend = (email = sample.email) => post('/survey/resend', { email });
  function sync(path: string, body: object, nonce: string = randomUUID(), time = settings.now(), signature?: string) {
    const raw = ['v1', 'POST', path, time, nonce, JSON.stringify(body)].join('\n');
    return post(path, body, {
      'x-access-time': String(time),
      'x-access-nonce': nonce,
      'x-access-signature': signature ?? createHmac('sha256', fixture.secret).update(raw).digest('hex'),
    });
  }
  async function claim() {
    const res = await sync('/access/claim', { version: 1 });
    assert.equal(res.status, 200);
    return ((await res.json()) as typeof fixture.claim.response).grants;
  }
  const ack = (body: object) => sync('/access/ack', body);
  const register = (g: (typeof fixture.claim.response.grants)[number]) =>
    ack({
      version: 1,
      grantId: g.grantId,
      memberId: g.memberId,
      leaseId: g.leaseId,
      state: 'registered',
      revision: g.expectedRevision + 1,
    });
  const tick = () => worker.scheduled({}, env);
  const admit = (memberId: string, grantId: string, limit = 300, used = 300, nonce?: string) =>
    sync('/access/admit', { version: 1, memberId, grantId, limit, used }, nonce);
  const capacity = (limit: number, used: number) => sync('/access/capacity', { version: 1, limit, used });
  const lookup = (email: string) => post('/survey/lookup', { email });
  const status = (body: object) => post('/survey/status', body);
  const act = (ticket: string, action: string) => post('/survey/act', { ticket, action });
  const all = (query: string) => sql.prepare(query).all() as any[];
  return {
    sql,
    settings,
    env,
    sent,
    replies,
    post,
    submit,
    resend,
    admit,
    capacity,
    lookup,
    status,
    act,
    sync,
    claim,
    ack,
    register,
    tick,
    all,
    advance(ms: number) {
      now += ms;
    },
  };
}
