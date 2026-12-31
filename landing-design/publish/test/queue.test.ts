import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHmac } from 'node:crypto';
import fixture from '../../../apps/relay/test/fixtures/admission-sync.json' with { type: 'json' };
import { setup, minute, day } from './support.ts';

test('the shared relay fixture is accepted byte for byte, answered in the agreed shape, and unusable replies are refused by the relay schema', async () => {
  const a = setup();
  const { admit, capacity: cap1 } = fixture;
  assert.equal(fixture.timestamp, 1800000000000);
  // Seed the fictitious member and grant of the fixture without touching any mailbox.
  a.sql.exec(`INSERT INTO members(id,email_key,recipient,consent_version,relay_state,relay_revision,apply_seq,first_expires_at)
    VALUES('${admit.body.memberId}','k','fixture@example.org',5,'registered',1,1,${fixture.timestamp + 7 * day});
    INSERT INTO grants(id,member_id,expected_revision,token_hash,sealed_code,key_version,expires_at,state)
    VALUES('${admit.body.grantId}','${admit.body.memberId}',0,'h','s','1',${fixture.timestamp + 7 * day},'registered')`);
  const sign = (path: string, nonce: string, raw: string) =>
    createHmac('sha256', fixture.secret)
      .update(['v1', 'POST', path, fixture.timestamp, nonce, raw].join('\n'))
      .digest('hex');
  assert.equal(sign(admit.path, admit.nonce, admit.rawBody), admit.signature);
  assert.equal(sign(cap1.path, cap1.nonce, cap1.rawBody), cap1.signature);
  const send = (path: string, nonce: string, raw: string, signature: string) =>
    a.post(path, JSON.parse(raw), {
      'x-access-time': String(fixture.timestamp),
      'x-access-nonce': nonce,
      'x-access-signature': signature,
    });
  // used 299 of 300 with nobody waiting: one seat is free.
  const capacityReply = await send(cap1.path, cap1.nonce, cap1.rawBody, cap1.signature);
  assert.equal(capacityReply.status, cap1.expectStatus);
  const ok = await send(admit.path, admit.nonce, admit.rawBody, admit.signature);
  assert.equal(ok.status, admit.expectStatus);
  assert.deepEqual(await ok.json(), admit.responses.admit);
  assert.ok(JSON.stringify(admit.responses.admit).length < fixture.limits.admitResponseMaxBytes);
  // Full: the member keeps the code and the answer carries nothing else.
  const full = { ...admit.body, used: 300 };
  const fullReply = await a.admit(full.memberId, full.grantId, 300, 300);
  assert.deepEqual(await fullReply.json(), admit.responses.full);
  // Unknown members and grants of another member cannot be checked: never a guessed answer.
  assert.equal((await a.admit('cccccccc-cccc-4ccc-8ccc-cccccccccccc', admit.body.grantId)).status, 404);
  assert.equal((await a.admit(admit.body.memberId, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd')).status, 404);
  // Replays, bad signatures and structure errors are rejected like the other signed routes.
  assert.equal((await send(admit.path, admit.nonce, admit.rawBody, admit.signature)).status, 401);
  assert.equal(
    (await send(admit.path, '55555555-5555-4555-8555-555555555555', admit.rawBody, admit.signature)).status,
    401,
  );
  for (const bad of [{ limit: 0 }, { used: -1 }, { used: 1.5 }, { extra: 1 }, { memberId: 'x' }, { version: 2 }]) {
    const res = await a.sync('/access/admit', { ...admit.body, ...bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  assert.equal((await a.sync('/access/capacity', { version: 1, limit: 300 })).status, 400);
  assert.equal((await a.sync('/access/capacity', { version: 1, limit: 300, used: 301, x: 1 })).status, 400);
});

test('only fresh capacity blocks new applications, never recovery or writes a place', async () => {
  const a = setup();
  const state = async () => (await a.post('/survey/capacity', {})).json();
  assert.deepEqual(await state(), { state: 'checking' });
  const ok = await a.submit();
  assert.equal(ok.headers.get('x-queue'), null);
  const [g] = await a.claim();
  await a.register(g);
  await a.tick();
  a.advance(5 * minute);
  await a.capacity(300, 300);
  a.advance(3 * minute - 1);
  assert.deepEqual(await state(), { state: 'full' });
  for (const changes of [{}, { email: 'new@example.org' }]) assert.equal((await a.submit(changes)).status, 409);
  assert.equal((await a.resend()).status, 204);
  assert.equal(a.all('SELECT * FROM answers').length, 3);
  assert.equal(a.all('SELECT * FROM mail_jobs').length, 2);
  a.advance(1);
  assert.deepEqual(await state(), { state: 'checking' });
  assert.equal((await a.submit({ email: 'new@example.org' })).status, 204);
  let seed = 417;
  for (let i = 0; i < 60; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const used = 298 + (seed % 5);
    const result = await a.admit(g.memberId, g.grantId, 300, used);
    assert.equal((await result.json()).decision, used < 300 ? 'admit' : 'full');
    assert.deepEqual(await state(), { state: used < 300 ? 'open' : 'full' });
  }
  assert.deepEqual(a.all('SELECT * FROM queue'), []);
  assert.deepEqual(a.all('SELECT * FROM members WHERE apply_seq IS NOT NULL OR first_expires_at IS NOT NULL'), []);
});

test('old tickets and pending notices are inert even when a seat opens', async () => {
  const a = setup();
  await a.submit();
  a.sql.exec(`INSERT INTO sessions SELECT 'old',id,9999999999999 FROM members;
    INSERT INTO notices(id,member_id,kind,created_at,state,next_attempt_at)
    SELECT 'old',id,'offer',1,'waiting',1 FROM members;`);
  for (const response of [
    await a.lookup('Test+1@example.org'),
    await a.status({ ticket: 'old' }),
    await a.act('old', 'continue'),
  ])
    assert.equal(response.status, 404);
  await a.capacity(300, 1);
  await a.tick();
  assert.equal(a.sent.length, 0);
  assert.equal(a.all('SELECT state FROM notices')[0].state, 'waiting');
});

function history() {
  // 0001 and 0002 give members and grants; the trial tables are stood in for by the one name 0006 reads.
  const db = new DatabaseSync(':memory:');
  for (const name of ['0001_answers.sql', '0002_access.sql'])
    db.exec(readFileSync(new URL('../worker/migrations/' + name, import.meta.url), 'utf8'));
  db.exec('CREATE TABLE survey_trial_all(job_id TEXT, grant_id TEXT, queued_at INTEGER, attempted_at INTEGER)');
  db.exec(`INSERT INTO members(id,email_key,recipient,consent_version) VALUES
    ('11111111-1111-4111-8111-111111111111','k1','h1@example.org',4),
    ('22222222-2222-4222-8222-222222222222','k2','trial@example.org',4),
    ('33333333-3333-4333-8333-333333333333','k3','h3@example.org',4),
    ('44444444-4444-4444-8444-444444444444','k4','h4@example.org',4);
    INSERT INTO grants(id,member_id,expected_revision,token_hash,sealed_code,key_version,expires_at,state) VALUES
    ('a1','11111111-1111-4111-8111-111111111111',0,'t1',NULL,'1',1799999000000,'closed'),
    ('a1b','11111111-1111-4111-8111-111111111111',1,'t1b',NULL,'1',1800500000000,'closed'),
    ('a2','22222222-2222-4222-8222-222222222222',0,'t2',NULL,'1',1799000000000,'closed'),
    ('a3','33333333-3333-4333-8333-333333333333',0,'t3','s','1',1800600000000,'pending');
    INSERT INTO survey_trial_all VALUES('j2','a2',1,2)`);
  return db;
}
const migration = () => readFileSync(new URL('../worker/migrations/0006_queue.sql', import.meta.url), 'utf8');

test('history is numbered by first arrival, trial members are excluded, and nobody is mailed or queued by the migration', () => {
  const db = history();
  db.exec(migration());
  const rows = db
    .prepare('SELECT recipient e, apply_seq s, first_expires_at f FROM members ORDER BY rowid')
    .all() as any[];
  const byEmail = Object.fromEntries(rows.map((r) => [r.e, r]));
  assert.equal(byEmail['h1@example.org'].s, 1);
  assert.equal(byEmail['trial@example.org'].s, null);
  assert.equal(byEmail['h3@example.org'].s, 2);
  assert.equal(byEmail['h4@example.org'].s, 3);
  // The first code's own deadline, whatever happened to the codes after it; nothing for a member who never had one.
  assert.equal(byEmail['h1@example.org'].f, 1799999000000);
  assert.equal(byEmail['h3@example.org'].f, 1800600000000);
  assert.equal(byEmail['h4@example.org'].f, null);
  assert.equal(byEmail['trial@example.org'].f, null);
  for (const table of ['queue', 'notices', 'proofs', 'sessions', 'mail_jobs'])
    assert.equal((db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n, 0, table);
  assert.equal((db.prepare('SELECT next_seq n FROM queue_meta').get() as { n: number }).n, 4);
});

test('a backup from before the migration migrates to the same numbers; a backup after it keeps them', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(tmpdir() + '/survey-backup-');
  const db = history();
  db.exec(`VACUUM INTO '${dir}/before.sqlite'`);
  db.exec(migration());
  const numbers = (d: DatabaseSync) =>
    JSON.stringify(d.prepare('SELECT recipient,apply_seq,first_expires_at FROM members ORDER BY rowid').all());
  const live = numbers(db);
  // Restoring the old backup and migrating it again gives the same numbers.
  const old = new DatabaseSync(dir + '/before.sqlite');
  old.exec(migration());
  assert.equal(numbers(old), live);
  // A backup taken after the migration holds them as they are; a person who applied meanwhile gets the next number.
  db.exec(`VACUUM INTO '${dir}/after.sqlite'`);
  const after = new DatabaseSync(dir + '/after.sqlite');
  assert.equal(numbers(after), live);
  assert.equal((after.prepare('SELECT next_seq n FROM queue_meta').get() as { n: number }).n, 4);
  // The migration is not meant to run twice: the schema refuses instead of renumbering.
  assert.throws(() => after.exec(migration()));
  assert.equal(numbers(after), live);
  for (const d of [old, after, db]) d.close();
});

test('the fixed eight-job gate is gone in public mode; cooldowns and the global safety ceiling remain', async () => {
  const a = setup();
  a.env.MAIL_DAILY_LIMIT = '8';
  for (let i = 0; i < 20; i++) assert.equal((await a.submit({ email: `u${i}@example.org` })).status, 204);
  for (let batch = await a.claim(); batch.length; batch = await a.claim()) for (const g of batch) await a.register(g);
  assert.equal(a.all('SELECT * FROM mail_jobs').length, 20);
  for (let i = 0; i < 10; i++) await a.tick();
  assert.equal(a.sent.length, 20);
  // The per-address cooldown still holds.
  await a.resend('u0@example.org');
  assert.equal(a.all('SELECT * FROM mail_jobs').length, 20);
  // And so does a global ceiling against floods.
  const b = setup();
  b.settings.ceiling = 3;
  for (let i = 0; i < 6; i++) await b.submit({ email: `u${i}@example.org` });
  for (let batch = await b.claim(); batch.length; batch = await b.claim()) for (const g of batch) await b.register(g);
  for (let i = 0; i < 4; i++) await b.tick();
  assert.equal(b.sent.length, 3);
  assert.equal(b.all('SELECT * FROM answers').length, 2 + 6);
});
