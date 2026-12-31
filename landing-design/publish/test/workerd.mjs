// Run from publish/ with Wrangler's own Miniflare and workerd. No remote bindings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { sample } from './support.ts';
import { clock } from '../worker/trial.ts';

const packages = createRequire(createRequire(resolve(process.env.WRANGLER)).resolve('wrangler'));
const { Miniflare, Response, convertV4MiniflareOptions } = packages('miniflare');
const file = path => readFileSync(path, 'utf8');
const config = JSON.parse(file('wrangler.jsonc'));
const script = process.env.TRIAL_BUNDLE ? file(process.env.TRIAL_BUNDLE) : packages('esbuild').buildSync({
  entryPoints: [config.main], bundle: true, platform: 'browser', format: 'esm', target: 'es2022', write: false
}).outputFiles[0].text;
const sha = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const email = 'test@example.invalid';
const origin = 'http://127.0.0.1';
const [cron] = config.triggers.crons;
assert.equal(cron, '* * * * *');

function migration(n){
 const names=['','answers','access','survey_trial','next_trial','third_trial','queue']
 const sql=file('worker/migrations/000'+n+'_'+names[n]+'.sql').replace(/^--.*$/gm,'')
 const statements=[]
 let part=''
 for(const line of sql.trim().split('\n')){
  part+=line+'\n'
  if(!line.trimEnd().endsWith(';'))continue
  if(part.trimStart().startsWith('CREATE TRIGGER')&&!/^(?:BEGIN .* )?END;$/.test(line))continue
  statements.push(part.trim());part=''
 }
 assert.equal(part.trim(),'')
 return statements
}
const migrate=async(db,n)=>db.batch(migration(n).map(sql=>db.prepare(sql)))
const query=async(db,sql,...values)=>(await db.prepare(sql).bind(...values).all()).results
function makeWorker(name,script,credentials,flags,wire){
 const token=random()
 const bindings={...config.vars,...credentials,MAIL_DAILY_LIMIT:'2',MAIL_ENABLED:'true',
   TRIAL_TOKEN_HASH:sha(token),TRIAL_EMAIL:email,TRIAL_ID:randomUUID()}
 const options={name,modules:true,script,compatibilityDate:config.compatibility_date,compatibilityFlags:flags,bindings,
   d1Databases:{DB:'isolated-replay'},ratelimits:{LIMIT:{namespace_id:'1',simple:{limit:5,period:60}}},
   outboundService:async req=>{
     wire.calls++
     const raw=await req.text(),body=JSON.parse(raw)
     const codes=body.text.split('\n').filter(line=>/^(?:ri_[A-Za-z0-9_-]{43}|vb_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25})$/.test(line))
     const prefix=wire.prefix ?? 'ri_'
     wire.match=req.method==='POST'&&req.url==='https://api.resend.com/emails'&&body.to.length===1&&body.to[0]===(wire.to ?? email)&&
       body.from===bindings.MAIL_FROM&&body.text.includes(wire.expiry)&&codes.length===1&&codes[0].startsWith(prefix)&&
       sha('vibench-relay:invite:v1\0'+codes[0])===wire.hash
     wire.digest=sha(raw)
     return Response.json({id:'local-fixture-id'},{status:201})
   }}
 return {name,token,bindings,options}
}
function client(worker,w,ip){
 return async(path,data,expected)=>{
  const body=JSON.stringify(data),headers={origin,'content-type':'application/json'}
  if(path.startsWith('/access/')){
   const time=String(Date.now()),nonce=randomUUID()
   const text=['v1','POST',path,time,nonce,body].join('\n')
   const sig=createHmac('sha256',w.bindings.ACCESS_SYNC_SECRET).update(text).digest('hex')
   Object.assign(headers,{'x-access-time':time,'x-access-nonce':nonce,'x-access-signature':sig})
  }else if(w.token) headers.authorization='Bearer '+w.token
  else headers['cf-connecting-ip'] = ip
  const r=await worker.fetch(origin+path,{method:'POST',body,headers})
  assert.equal(r.status,expected,path+' status '+r.status)
  if(expected===200)return r.json()
 }
}

async function archived(db, member) {
  const grant = randomUUID(), job = randomUUID(), at = Date.now() - 60000;
  await query(db, "UPDATE survey_trial SET state='armed',round_id=?,binding=?,starts_at=?,ends_at=?", randomUUID(), random(), at-1, at+60000);
  await query(db, "UPDATE survey_trial SET state='queued',grant_id=?,job_id=?,queued_at=?", grant, job, at);
  await query(db, "UPDATE survey_trial SET claimed_at=?,registered_at=?", at, at);
  await query(db, "UPDATE survey_trial SET state='spent',attempted_at=?", at);
  await query(db, "UPDATE survey_trial SET state='stopped',stopped_at=?", at+1);
  await query(db, "INSERT INTO members(id,email_key,recipient,consent_version,relay_revision,relay_state) VALUES(?,?,?,2,1,'registered')", member, sha(email), email);
  await query(db, "INSERT INTO grants VALUES(?,?,NULL,0,'old','sealed','1',?,'registered')", grant, member, at+604800000);
  await query(db, `INSERT INTO mail_jobs(id,grant_id,kind,sender,template_version,created_at,state,next_attempt_at,attempts,first_attempt_at,error_class)
    VALUES(?,?,'first','old',1,?,'manual',?,1,?,'uncertain')`, job, grant, at, at, at);
}

async function secondRound(db, member) {
  const grant = randomUUID(), job = randomUUID(), at = Date.now()-30000;
  await query(db, "UPDATE members SET relay_revision=2,relay_state='open'");
  await query(db, "UPDATE survey_trial_next SET state='armed',round_id=?,binding=?,starts_at=?,ends_at=?",randomUUID(),random(),at-1,at+60000);
  await query(db, "UPDATE survey_trial_next SET state='queued',grant_id=?,job_id=?,queued_at=?",grant,job,at);
  await query(db, "UPDATE survey_trial_next SET claimed_at=?,registered_at=?",at,at);
  await query(db, "UPDATE survey_trial_next SET state='stopped',stopped_at=?",at+1);
  await query(db, "UPDATE members SET relay_revision=3,relay_state='registered'");
  await query(db, "INSERT INTO grants VALUES(?,?,NULL,2,'second','sealed','1',?,'registered')",grant,member,at+604800000);
  await query(db, `INSERT INTO mail_jobs(id,grant_id,kind,sender,template_version,created_at,state,next_attempt_at,error_class)
    VALUES(?,?,'first','old',1,?,'manual',?,'uncertain')`,job,grant,at,at);
}

// Two post-trial configurations share the migrated database but have no trial bindings.
function site(name, credentials, wire, vars, bundle) {
  const w = makeWorker(name, bundle ? file(bundle) : script, credentials, config.compatibility_flags, wire);
  w.options.bindings = w.bindings = { ...config.vars, ...credentials, ...vars };
  delete w.token;
  return w;
}

async function opening(mf, db, member, id, live, recovery, wire) {
  const active = await mf.getWorker(live.name);
  const paused = await mf.getWorker(recovery.name);
  const post = client(active, live, '192.0.2.10');
  const stopped = client(paused, recovery, '192.0.2.11');
  const fresh = { ...sample, email: 'new@example.invalid' };
  const deny = async (worker, send) => {
    const before = await query(db, 'SELECT count(*) n FROM answers UNION ALL SELECT count(*) FROM mail_jobs');
    const response = await worker.fetch(origin + '/_ops/clock?n=' + 'a'.repeat(32));
    assert.equal(response.status, 404);
    await send('/survey/submit', fresh, 403);
    await send('/survey/resend', { email: fresh.email }, 403);
    assert.deepEqual(await query(db, 'SELECT count(*) n FROM answers UNION ALL SELECT count(*) FROM mail_jobs'), before);
  };
  await query(db, "UPDATE survey_trial_current SET state='stopped',stopped_at=" + clock + " WHERE state='spent'");
  await stopped('/access/ack', {version:1, state:'redeemed', revision:6, memberId:member}, 204);
  await stopped('/access/ack', {version:1, state:'open', revision:7, memberId:member}, 204);
  assert.deepEqual(await query(db, 'SELECT relay_state, relay_revision FROM members'), [{relay_state:'open', relay_revision:7}]);
  await deny(paused, stopped);
  await deny(active, post);
  const open = () => query(db, `UPDATE survey_trial_current SET state='public' WHERE id=1 AND state='stopped' AND round_id=?
    AND NOT EXISTS (SELECT 1 FROM mail_jobs WHERE state IN ('waiting','claimed','ready','sending'))
    AND NOT EXISTS (SELECT 1 FROM grants WHERE id IN (SELECT grant_id FROM survey_trial_all) AND state!='closed')
    RETURNING state`, id);
  assert.deepEqual(await open(), [{ state:'public' }]);
  assert.deepEqual(await open(), []);
  await assert.rejects(query(db, "UPDATE survey_trial_current SET state='stopped'"), /invalid trial transition/);
  const history = () => query(db, 'SELECT j.* FROM mail_jobs j JOIN survey_trial_all t ON j.id=t.job_id ORDER BY j.id');
  const old = await history();
  assert.equal(old.length, 3);
  assert.equal(old.reduce((n, j) => n + j.attempts, 0), 2);
  await post('/survey/resend', {email}, 204);
  assert.deepEqual((await post('/access/claim',{version:1},200)).grants, []);
  await post('/survey/submit', fresh, 204);
  const { grants } = await post('/access/claim', {version:1}, 200);
  assert.equal(grants.length, 1);
  const [g] = grants;
  assert.equal(g.expectedRevision, 0);
  await post('/access/ack', { version:1, state:'registered', memberId:g.memberId, revision:1,
    grantId:g.grantId, leaseId:g.leaseId }, 204);
  await deny(paused, stopped);
  await stopped('/access/claim', {version:1}, 503);
  const tick = async worker => assert.equal((await worker.scheduled({cron, scheduledTime:Date.now()})).outcome, 'ok');
  await tick(paused);
  assert.equal(wire.calls, 1);
  assert.deepEqual(await query(db, "SELECT attempts FROM mail_jobs WHERE state='ready'"), [{attempts:0}]);
  wire.to = fresh.email;
  wire.prefix = 'vb_';
  wire.hash = g.tokenHash;
  wire.expiry = g.expiresAt;
  await tick(active);
  assert.ok(wire.calls===2 && wire.match);
  assert.deepEqual(await query(db, 'SELECT state,attempts FROM mail_jobs WHERE grant_id=?', g.grantId),
    [{state:'accepted',attempts:1}]);
  await post('/access/ack', {version:1, state:'redeemed', memberId:g.memberId, revision:2}, 204);
  // The three historical enqueues, including the pre-attempt failure, count once each.
  // This is a separate client, since submit and resend share a five-request bucket.
  const apply = client(active, live, '192.0.2.12');
  for (let i = 0; i < 5; i++)
    await apply('/survey/submit', { ...sample, email: 'new' + i + '@example.invalid' }, 204);
  // Public mode has no fixed eight-task gate: every application gets its code job.
  assert.deepEqual(await query(db, "SELECT count(*) n FROM mail_jobs WHERE state='waiting'"), [{n:5}]);
  assert.deepEqual(await query(db, "SELECT count(*) n FROM answers WHERE review='budget'"), [{n:0}]);
  assert.deepEqual(await history(), old);
}

async function exercise(fault, third=false, tamper=false, switchSite=false) {
  const wire = {calls: 0}, member = randomUUID();
  const credentials = {ACCESS_KEY:random(), ACCESS_SYNC_SECRET:random(), RESEND_API_KEY:'fake'};
  const w = makeWorker('trial',script,credentials,config.compatibility_flags,wire);
  const workers = [w.options];
  let live, recovery;
  if (switchSite) {
    live = site('opening', credentials, wire, { SURVEY_MODE:'public', ACCESS_CODE_FORMAT:'typeid', MAIL_ENABLED:'true', MAIL_DAILY_LIMIT:'8' }, process.env.OPENING_BUNDLE);
    recovery = site('recovery', credentials, wire, {}, process.env.RECOVERY_BUNDLE);
    workers.push(live.options, recovery.options);
  }
  const mf = new Miniflare(convertV4MiniflareOptions({
    host:'127.0.0.1', port:0, cf:false, d1Persist:false, workers
  }));
  try {
    const db = await mf.getD1Database('DB',w.name);
    for (const n of [1,2,3]) await migrate(db,n);
    await archived(db, member);
    const history = () => query(db,"SELECT * FROM mail_jobs ORDER BY id");
    await migrate(db,4);
    if (third) await secondRound(db,member);
    const prior = await history();
    const controls = () => query(db,"SELECT * FROM survey_trial UNION ALL SELECT * FROM survey_trial_next");
    const archivedControls = await controls();
    const triggers = () => query(db,"SELECT sql FROM sqlite_schema WHERE type='trigger' ORDER BY name");
    const previous = await triggers();
    await migrate(db,5);
    await migrate(db,6);
    assert.deepEqual(await controls(), archivedControls);
    const after = await triggers();
    assert.ok(previous.every(t=>after.some(u=>u.sql===t.sql)));
    await assert.rejects(query(db,"UPDATE survey_trial_next SET state=state"), /archived/);
    await assert.rejects(query(db,"DELETE FROM survey_trial_current"), /retained/);
    const worker = await mf.getWorker(w.name);
    const post = client(worker,w);
    const revision = third ? 4 : 2;
    const id = w.bindings.TRIAL_ID;
    const binding = sha([id,sha(w.token),email].join('\n'));
    const [armed] = await query(db,`UPDATE survey_trial_current SET state='armed',round_id=?,binding=?,
      starts_at=${clock},ends_at=${clock}+300000 WHERE state='locked' RETURNING state`,id,binding);
    assert.equal(armed.state,'armed');
    await post('/survey/submit',{...sample,email},403);
    assert.deepEqual(await history(),prior);
    await post('/access/ack',{version:1,memberId:member,state:'open',revision},204);
    if (tamper) {
      await query(db,"UPDATE mail_jobs SET payload_hash='unexpected' WHERE attempts=0");
      await post('/survey/submit',{...sample,email},403);
      assert.equal((await history()).length,2);
      return wire.calls;
    }
    await post('/survey/submit',{...sample,email},204);
    await post('/survey/submit',{...sample,email},403);
    const batch = await post('/access/claim',{version:1},200);
    assert.equal(batch.grants.length,1);
    const [g] = batch.grants;
    assert.ok(g.memberId===member && g.expectedRevision===revision);
    wire.hash=g.tokenHash;
    wire.expiry=g.expiresAt;
    await post('/access/ack',{version:1,state:'registered',grantId:g.grantId,leaseId:g.leaseId,memberId:member,revision:revision+1},204);
    const state = async () => (await query(db,`SELECT t.state phase,j.state,j.error_class error,j.attempts,
      t.registered_at IS NOT NULL registered,t.attempted_at=j.first_attempt_at stamped,
      j.provider_id='local-fixture-id' provider,j.payload_hash digest
      FROM survey_trial_current t JOIN mail_jobs j ON j.id=t.job_id`))[0];
    const ready = await state();
    assert.ok(ready.registered && ready.state==='ready' && ready.attempts===0 && !wire.calls);
    if (fault) await query(db,fault);
    const tick = async () => assert.equal((await worker.scheduled({cron,scheduledTime:Date.now()})).outcome,'ok');
    await tick();
    const result = await state();
    const once = await history();
    await tick();
    assert.ok(JSON.stringify(once)===JSON.stringify(await history()));
    assert.deepEqual(once.filter(j=>j.grant_id!==g.grantId),prior);
    assert.deepEqual(await controls(),archivedControls);
    assert.equal(once.reduce((total,j)=>total+j.attempts,0),1+result.attempts);
    if (wire.calls) assert.ok(wire.match && wire.digest===result.digest);
    if (switchSite) await opening(mf, db, member, id, live, recovery, wire);
    delete result.digest;
    return {...result,calls:wire.calls};
  } finally {
    await mf.dispose();
  }
}

for (const third of [false,true]) test('limit 2, prior rounds '+(third ? 2 : 1)+', claim, registration, scheduled, fake 201',async()=>{
  assert.deepEqual(await exercise(null,third),{
    phase:'spent',state:'accepted',error:null,attempts:1,registered:1,stamped:1,provider:1,calls:1
  });
});

for (const [error,sql] of [
  ['trial_unseal',"UPDATE grants SET sealed_code=substr(sealed_code,1,64) WHERE state='registered'"],
  ['trial_consume',"CREATE TRIGGER fake_abort BEFORE UPDATE OF first_attempt_at ON mail_jobs BEGIN SELECT RAISE(ABORT,'nonpublic detail'); END;"]
]) {
  test(error+' records only a fixed category and never sends',async()=>{
    assert.deepEqual(await exercise(sql),{
      phase:'queued',state:'manual',error,attempts:0,registered:1,stamped:null,provider:null,calls:0
    });
  });
}

test('third round refuses altered pre-attempt history',async()=>{
  assert.equal(await exercise(null,true,true),0);
});

test('opening and four-route recovery share the terminal public database without replaying trials', async () => {
  await exercise(null, true, false, true);
});

test('real D1 pauses intake, preserves code delivery and never creates a queue', async () => {
  const mails = [];
  const credentials = {ACCESS_KEY:random(), ACCESS_SYNC_SECRET:random(), RESEND_API_KEY:'fake'};
  const w = site('queue', credentials, {calls:0}, { SURVEY_MODE:'public', MAIL_ENABLED:'true' });
  w.options.outboundService = async req => {
    mails.push(JSON.parse(await req.text()));
    return Response.json({id:'local-fixture-id'},{status:201});
  };
  const mf = new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1', port:0, cf:false, d1Persist:false, workers:[w.options]}));
  try {
    const db = await mf.getD1Database('DB', w.name);
    for (const n of [1,2,3,4,5,6]) await migrate(db,n);
    await query(db, "UPDATE survey_trial_current SET state='stopped',stopped_at="+clock);
    await query(db, "UPDATE survey_trial_current SET state='public'");
    const worker = await mf.getWorker(w.name);
    const tick = async () => assert.equal((await worker.scheduled({cron, scheduledTime:Date.now()})).outcome, 'ok');
    const post = client(worker, w, '192.0.2.50');
    let n = 60;
    // Each request comes from its own address: the shared limit is five a minute per address.
    const other = (path, data, expected) => client(worker, w, '198.51.100.' + n++)(path, data, expected);
    await post('/access/capacity', {version:1, limit:2, used:2}, 204);
    await post('/survey/submit', { ...sample, email:'one@example.invalid' }, 409);
    await post('/access/capacity', {version:1, limit:2, used:1}, 204);
    await post('/survey/submit', { ...sample, email:'one@example.invalid' }, 204);
    await other('/survey/submit', { ...sample, email:'two@example.invalid' }, 204);
    const { grants } = await post('/access/claim', {version:1}, 200);
    assert.equal(grants.length, 2);
    for (const g of grants)
      await post('/access/ack', {version:1,state:'registered',grantId:g.grantId,leaseId:g.leaseId,memberId:g.memberId,revision:g.expectedRevision+1}, 204);
    const [first] = await query(db, "SELECT m.id member, g.id grant FROM members m JOIN grants g ON g.member_id=m.id WHERE m.recipient='one@example.invalid'");
    const ask = body => post('/access/admit', {version:1, memberId:first.member, grantId:first.grant, ...body}, 200);
    assert.equal((await ask({limit:2, used:2})).decision, 'full');
    await tick();
    assert.equal((await ask({limit:3, used:2})).decision, 'admit');
    await other('/survey/lookup', {email:'two@example.invalid'}, 404);
    await tick();
    assert.equal(mails.length, 2);
    await query(db, 'UPDATE grants SET expires_at=1 WHERE member_id=?', first.member);
    await query(db, 'UPDATE mail_jobs SET created_at=1,first_attempt_at=1');
    await tick();
    await other('/survey/resend', {email:' ONE@example.invalid '}, 204);
    const renewed = await post('/access/claim', {version:1}, 200);
    assert.equal(renewed.grants.length, 1);
    const [g] = renewed.grants;
    assert.equal(g.memberId, first.member);
    assert.notEqual(g.grantId, first.grant);
    await post('/access/ack', {version:1,state:'registered',grantId:g.grantId,leaseId:g.leaseId,memberId:g.memberId,revision:g.expectedRevision+1}, 204);
    await tick();
    assert.equal(mails[2].to[0], 'one@example.invalid');
    assert.deepEqual(await query(db, 'SELECT * FROM queue'), []);
  } finally {
    await mf.dispose();
  }
});

// The read-only export route on the real D1 engine: closed without the secret, answers from v6 on, addresses from v7.
test('answer export on workerd and D1: closed by default, token opens it, v6 and later only, deletions follow', async () => {
  const credentials = {ACCESS_KEY:random(), ACCESS_SYNC_SECRET:random(), RESEND_API_KEY:'fake'};
  const token = random();
  const closed = site('export-closed', credentials, {calls:0}, { SURVEY_MODE:'public' });
  const open = site('export-open', credentials, {calls:0}, { SURVEY_MODE:'public', EXPORT_TOKEN_HASH:sha(token) });
  const mf = new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1', port:0, cf:false, d1Persist:false, workers:[closed.options, open.options]}));
  try {
    const db = await mf.getD1Database('DB', open.name);
    for (const n of [1,2,3,4,5,6]) await migrate(db,n);
    const add = (version, answers, who) => query(db, 'INSERT INTO answers(form_version,email,answers,suspect,email_key) VALUES(?,?,?,0,?) RETURNING id',
      version, who + '@example.invalid', JSON.stringify(answers), 'key-' + who);
    await add(5, {os:'linux'}, 'old');
    const [{id}] = await add(6, {os:'linux', message:'=1+1'}, 'one');
    await add(7, {os:'macos'}, 'two');
    await add(8, {os:'macos'}, 'three');
    const ask = (name, method = 'POST', auth = 'Bearer ' + token) => mf.getWorker(name).then(w => w.fetch(origin + '/survey/export', {
      method, headers:{'content-type':'application/json', ...(auth ? {authorization:auth} : {})}, ...(method === 'POST' ? {body:'{}'} : {})}));
    for (const [name, auth] of [['export-closed', 'Bearer ' + token], ['export-open', null], ['export-open', 'Bearer ' + random()]]) {
      const res = await ask(name, 'POST', auth);
      assert.deepEqual([res.status, await res.text(), res.headers.get('cache-control')], [404, '', 'no-store']);
    }
    assert.equal((await ask('export-open', 'GET')).status, 405);
    const rows = async () => {
      const res = await ask('export-open');
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body.tabs.map(t => t.name), ['答卷', '选项']);
      const text = JSON.stringify(body);
      assert.equal(body.version, 1);
      assert.equal(body.tabs[0].rows[0].at(-1), '邮箱');
      assert.doesNotMatch(text, /old@|one@|key-/);
      assert.doesNotMatch(JSON.stringify(body.tabs[1]), /@|邮箱/);
      return body.tabs[0].rows.slice(1);
    };
    const first = await rows();
    assert.deepEqual(first.map(r => r[2]), ['6', '7', '8']);
    assert.deepEqual(first.map(r => r.at(-1)), ['', 'two@example.invalid', 'three@example.invalid']);
    assert.ok(first[0].includes("'=1+1"));
    await query(db, 'DELETE FROM answers WHERE id=?', id);
    assert.deepEqual((await rows()).map(r => r[2]), ['7', '8']);
  } finally {
    await mf.dispose();
  }
});
