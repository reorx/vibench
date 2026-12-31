import { createECDH, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from '@vibench/test-kit';
import { API_VERSION } from '@vibench/connection/version';
import type { Issue, PushNotice } from '@vibench/http';
import { loadConfig } from '../src/config.ts';
import { issues, issueRuns, users } from '../src/db/schema.ts';
import { PushService, type PushSender } from '../src/domain/push.ts';
import { listWorkbench } from '../src/domain/issue-views/workbench.ts';
import { startSession, startTestServer, type TestServer } from './support/harness.ts';
import { emitQuestion, livePlanQuestion } from './support/questions.ts';
import { waitFor } from './support/wait.ts';
const root = '/api/push';
function input(endpoint = 'https://web.push.apple.com/token') {
  const ec = createECDH('prime256v1'); ec.generateKeys();
  return { endpoint, name: ' 手机 ', keys: { p256dh: ec.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}
function recorder() {
  return vi.fn<PushSender>(async () => {});
}
async function publish(s: TestServer, id: string) {
  const issue = (await s.api.get(`/api/issues/${id}`)).body.issue;
  s.runtime.bus.publish([{ type: 'issue.updated', issue }]);
  return issue as Issue;
}
it('无公网 origin 也可开启；只暴露公钥和设备视图；同 endpoint 更新 keys 保留名字，不重复 enabled；退出不删除订阅', async () => {
  const sender = recorder(); const s = await startTestServer({}, undefined, { pushSender: sender });
  expect((await s.anonymous().get(root)).status).toBe(401);
  const settings = (await s.api.get(root)).body;
  expect(settings.subscriptions).toEqual([]); expect(settings.publicKey).toHaveLength(87);
  const body = input(); const first = await s.api.post(`${root}/subscriptions`, body);
  expect(first.status).toBe(200); const sub = first.body.subscription;
  expect(sub.name).toBe(body.name); expect(sub.lastSuccessAt).toBeTruthy();
  expect(Object.keys(sub).sort()).toEqual(['id','name','endpoint','createdAt','lastSuccessAt','lastFailureAt','lastFailure','deliveryScope','hostId','requiresReenable','goneAt'].sort());
  expect(sub).toMatchObject({deliveryScope:'local',hostId:null,requiresReenable:false,goneAt:null});
  expect(sender).toHaveBeenCalledTimes(1);
  expect(sender.mock.calls[0]![1]).toBe(JSON.stringify({apiVersion:API_VERSION,hostId:null,notice:{kind:'enabled'}}));
  expect(sender.mock.calls[0]![2].vapidDetails.subject).toBe('mailto:vibench@example.com');
  const next = input();
  const upsert = await s.api.post(`${root}/subscriptions`, {...next, name:'different'});
  expect(upsert.body.subscription).toMatchObject({id:sub.id,name:body.name}); expect(sender).toHaveBeenCalledTimes(1);
  expect((await s.api.patch(`${root}/subscriptions/${sub.id}`, {name:' 新名字 '})).body.subscription.name).toBe(' 新名字 ');
  expect((await s.api.post(`${root}/subscriptions/${sub.id}/test`)).status).toBe(200);
  expect(sender.mock.calls.at(-1)![0].keys).toEqual(next.keys);
  await s.api.post('/api/auth/logout');
  expect(s.runtime.db.$client.prepare('SELECT count(*) n FROM push_subscriptions').get()?.n).toBe(1);
});
it.each(['http://fcm.googleapis.com/a','https://fcm.googleapis.com.evil.test/a','https://127.0.0.1/a','https://evil.push.apple.com.evil.test/a','https://fcm.googleapis.com:8443/a','https://user@fcm.googleapis.com/a','https://fcm.googleapis.com/a#fragment'])('拒绝非允许端点 %s', async endpoint => {
  const sender = recorder(); const s = await startTestServer({}, undefined, {pushSender:sender});
  const result = await s.api.post(`${root}/subscriptions`, input(endpoint));
  expect(result.status).toBe(400); expect(result.body.error.code).toBe('push_endpoint_not_allowed'); expect(sender).not.toHaveBeenCalled();
});
it('拒绝空白名字、坏密钥；所有写接口都需登录；不存在和幂等删除明确', async () => {
  const s = await startTestServer({}, undefined, {pushSender:recorder()});
  for (const body of [{...input(),name:' \n　'}, {...input(),keys:{p256dh:'abc',auth:'abc'}}]) expect((await s.api.post(`${root}/subscriptions`,body)).status).toBe(400);
  const anon = s.anonymous();
  expect((await anon.post(`${root}/subscriptions`,input())).status).toBe(401);
  expect((await anon.patch(`${root}/subscriptions/no`,{name:'a'})).status).toBe(401);
  expect((await anon.delete(`${root}/subscriptions/no`)).status).toBe(401);
  expect((await anon.post(`${root}/subscriptions/no/test`)).status).toBe(401);
  expect((await s.api.patch(`${root}/subscriptions/no`,{name:'a'})).body.error.code).toBe('push_subscription_not_found');
  expect((await s.api.delete(`${root}/subscriptions/no`)).status).toBe(204);
});
it.each([404,410])('服务返回 %s：测试接口返回 push_gone，订阅留着、标上失效时间、不再发；同一个 endpoint 再订阅就恢复', async statusCode => {
  const warn = vi.fn();
  const sender=recorder(); const s=await startTestServer({},undefined,{pushSender:sender,logger:{info(){},warn,error(){}}});
  s.clock.freeze();
  const body=input();
  const sub=(await s.api.post(`${root}/subscriptions`,body)).body.subscription;
  sender.mockRejectedValue({statusCode});
  const result=await s.api.post(`${root}/subscriptions/${sub.id}/test`);
  expect(result.status).toBe(410); expect(result.body.error.code).toBe('push_gone');
  expect(warn).toHaveBeenCalledWith('push delivery failed', {
    host: 'web.push.apple.com', reason: 'HTTP ' + statusCode, subscriptionId: sub.id,
    createdAt: sub.createdAt, lastSuccessAt: sub.lastSuccessAt,
  });
  const [gone]=(await s.api.get(root)).body.subscriptions;
  expect(gone).toMatchObject({id:sub.id,name:sub.name,goneAt:s.clock.now().toISOString(),requiresReenable:true});
  sender.mockReset(); sender.mockResolvedValue(undefined);
  const {id:userId}=s.runtime.db.select().from(users).get()!;
  expect(s.runtime.push.targets([userId])).toEqual([]);
  expect((await s.api.post(`${root}/subscriptions/${sub.id}/test`)).status).toBeGreaterThanOrEqual(400);
  expect(sender).not.toHaveBeenCalled();
  const again=await s.api.post(`${root}/subscriptions`,body);
  expect(again.body.subscription).toMatchObject({id:sub.id,goneAt:null,requiresReenable:false});
  expect(s.runtime.push.targets([userId]).map(target=>target.id)).toEqual([sub.id]);
});
it('失效的订阅留 30 天，之后从列表和库里删掉；没失效的不动', async () => {
  const sender=recorder(); const s=await startTestServer({},undefined,{pushSender:sender});
  s.clock.freeze();
  const kept=(await s.api.post(`${root}/subscriptions`,input())).body.subscription;
  const gone=(await s.api.post(`${root}/subscriptions`,input('https://web.push.apple.com/gone'))).body.subscription;
  sender.mockRejectedValueOnce({statusCode:410});
  await s.api.post(`${root}/subscriptions/${gone.id}/test`);
  const userId=String(s.runtime.db.$client.prepare('SELECT id FROM users').get()!.id);
  const ids=()=>s.runtime.push.settings(userId).subscriptions.map(view=>view.id).sort();
  s.clock.advance(30*24*3600_000);
  expect(ids()).toEqual([kept.id,gone.id].sort());
  s.clock.advance(1);
  expect(ids()).toEqual([kept.id]);
  expect(s.runtime.db.$client.prepare('SELECT count(*) n FROM push_subscriptions').get()?.n).toBe(1);
});
it('新建通知失败不影响订阅；403 不重试，失败说明不泄露 endpoint token', async () => {
  const sender=recorder().mockRejectedValue({statusCode:403, message:'secret-token'});
  const s=await startTestServer({},undefined,{pushSender:sender});
  const result=await s.api.post(`${root}/subscriptions`,input());
  expect(result.status).toBe(200); expect(result.body.subscription.lastFailure).toBe('HTTP 403');
  expect(sender).toHaveBeenCalledTimes(1);
  expect((await s.api.post(`${root}/subscriptions/${result.body.subscription.id}/test`)).status).toBe(502);
});
it('提问在提交后发送，重复事件和新 service 不重发；新一次等待再发；删除设备后不发', async () => {
  const sender=recorder(); const s=await startTestServer({pushProxy:'http://127.0.0.1:7897',webOrigin:'https://i.vibench.dev'},undefined,{pushSender:sender});
  const sub=(await s.api.post(`${root}/subscriptions`,input())).body.subscription;
  sender.mockClear();
  const {dispatcher,issue,sessionId,project}=await startSession(s,{planMode:true});
  emitQuestion(dispatcher,sessionId,livePlanQuestion()); await dispatcher.waitForAck(sessionId,2);
  await waitFor(()=>sender.mock.calls.length===1);
  const [target,payload,options]=sender.mock.calls[0]!;
  const envelope=JSON.parse(payload).notification.data as PushNotice;
  expect([envelope.apiVersion,envelope.hostId]).toEqual([API_VERSION,null]);
  const notice=envelope.notice;
  expect(target.endpoint).toBe(sub.endpoint);
  expect(notice).toMatchObject({kind:'attention',projectName:project.name,issue:{id:issue.id,attention:{reason:'question'}},glance:{question:{count:4}}});
  expect(options).toMatchObject({TTL:0,urgency:'high',timeout:10000,topic:createHash('sha256').update(`vibench-push-topic-v1\0local\0local\0${issue.id}`).digest('base64url').slice(0,32),proxy:'http://127.0.0.1:7897',vapidDetails:{subject:'https://i.vibench.dev'}});
  const current=await publish(s,issue.id); await publish(s,issue.id); expect(sender).toHaveBeenCalledTimes(1);
  const fresh=new PushService(s.runtime.db,s.runtime.config,s.clock.now,{info(){},warn(){},error(){}},sender,()=>null);
  fresh.attach(s.runtime.bus); await publish(s,issue.id); expect(sender).toHaveBeenCalledTimes(1);
  s.clock.advance(1000);
  s.runtime.db.update(issueRuns).set({attentionSince:s.clock.now().toISOString()}).where(eq(issueRuns.issueId,issue.id)).run();
  s.runtime.bus.publish([{type:'issue.updated',issue:current}]); expect(sender).toHaveBeenCalledTimes(1);
  await publish(s,issue.id); await waitFor(()=>sender.mock.calls.length===2);
  await s.api.delete(`${root}/subscriptions/${sub.id}`);
  s.clock.advance(1000); s.runtime.db.update(issueRuns).set({attentionSince:s.clock.now().toISOString()}).where(eq(issueRuns.issueId,issue.id)).run();
  await publish(s,issue.id); expect(sender).toHaveBeenCalledTimes(2); await fresh.close();
});
it('用户打断、重新打开和终态不通知也不标记；同 since 升级到错误可通知',async()=>{
  const sender=recorder();const s=await startTestServer({},undefined,{pushSender:sender});
  await s.api.post(`${root}/subscriptions`,input());sender.mockClear();
  const {issue}=await startSession(s);const since=s.clock.now().toISOString();
  for(const reason of ['interrupted','reopened','merge_ready'] as const){
    s.runtime.db.update(issueRuns).set({attentionReason:reason,attentionSince:since}).where(eq(issueRuns.issueId,issue.id)).run();await publish(s,issue.id);
  }
  for(const status of ['draft','done','cancelled'] as const){
    s.runtime.db.update(issueRuns).set({status,attentionReason:'error'}).where(eq(issueRuns.issueId,issue.id)).run();await publish(s,issue.id);
  }
  expect(sender).not.toHaveBeenCalled();expect(s.runtime.db.select().from(issueRuns).where(eq(issueRuns.issueId,issue.id)).get()!.attentionPushedSince).toBeNull();
  s.runtime.db.update(issueRuns).set({status:'error'}).where(eq(issueRuns.issueId,issue.id)).run();await publish(s,issue.id);
  expect(sender).toHaveBeenCalledTimes(1);
});
it('长中文/emoji/控制字符载荷不超过 3000 字节；only 不返回其他 Issue',async()=>{
  const sender=recorder();const s=await startTestServer({},undefined,{pushSender:sender});
  await s.api.post(`${root}/subscriptions`,input());sender.mockClear();
  const {dispatcher,issue,sessionId}=await startSession(s,{planMode:true});
  const q=livePlanQuestion();q.input.questions[0]!.question='🦊\u0001中文'.repeat(2000);
  s.runtime.db.update(issues).set({title:'🦊'.repeat(1000)}).where(eq(issues.id,issue.id)).run();
  emitQuestion(dispatcher,sessionId,q);await dispatcher.waitForAck(sessionId,2);await waitFor(()=>sender.mock.calls.length===1);
  expect(Buffer.byteLength(sender.mock.calls[0]![1])).toBeLessThanOrEqual(3000);
  const result=listWorkbench(s.runtime.db,s.clock.now(),{issueIds:[issue.id]});expect(result.cards.map(c=>c.issue.id)).toEqual([issue.id]);
  expect(listWorkbench(s.runtime.db,s.clock.now(),{issueIds:[]}).cards).toEqual([]);
});
it('配置验证 proxy 和 subject；subject 可缺省',()=>{
  const base={VIBENCH_DISPATCHER_SECRET:'test'};
  for(const proxy of ['socks://localhost:1','garbage'])expect(()=>loadConfig({...base,VIBENCH_PUSH_PROXY:proxy})).toThrow();
  for(const subject of ['http://example.com','garbage'])expect(()=>loadConfig({...base,VIBENCH_PUSH_SUBJECT:subject})).toThrow();
  expect(loadConfig({...base,VIBENCH_PUSH_PROXY:'http://localhost:7897',VIBENCH_PUSH_SUBJECT:'mailto:me@example.com'})).toMatchObject({pushProxy:'http://localhost:7897',pushSubject:'mailto:me@example.com'});
});
it('VAPID 公钥随数据库持久保存，重启仍相同',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'vibench-push-'));const dbPath=join(dir,'db.sqlite');
  const first=await startTestServer({dbPath},undefined,{pushSender:recorder()});
  const key=(await first.api.get(root)).body.publicKey;
  const second=await startTestServer({dbPath},undefined,{pushSender:recorder()});
  expect((await second.api.get(root)).body.publicKey).toBe(key);
  // Unix permits removing the open file; the harness still closes both handles.
  rmSync(dir,{recursive:true,force:true});
});
it.each([500,429,undefined])('临时失败 %s 在 30 秒后只重试一次，再失败记录状态',async statusCode=>{
  const sender=recorder();const s=await startTestServer({},undefined,{pushSender:sender});
  const sub=(await s.api.post(`${root}/subscriptions`,input())).body.subscription;
  const userId=String(s.runtime.db.$client.prepare('SELECT id FROM users').get()!.id);
  const service=new PushService(s.runtime.db,s.runtime.config,s.clock.now,{info(){},warn(){},error(){}},sender,()=>null);
  sender.mockClear();sender.mockRejectedValue({statusCode,message:'endpoint-with-secret'});
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try {
    await expect(service.test(userId,sub.id)).rejects.toMatchObject({code:'push_failed'});
    expect(sender).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_999);expect(sender).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);expect(sender).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);expect(sender).toHaveBeenCalledTimes(2);
    expect(service.settings(userId).subscriptions[0]!.lastFailure).toBe(statusCode ? `HTTP ${statusCode}` : '连接失败或超时');
    await service.close();
  } finally {vi.useRealTimers();}
});
it.each(['remove','close'])('%s 取消待重试，不向已移除设备发送，不在关闭库后写入',async action=>{
  const sender=recorder();const s=await startTestServer({},undefined,{pushSender:sender});
  const sub=(await s.api.post(`${root}/subscriptions`,input())).body.subscription;
  const userId=String(s.runtime.db.$client.prepare('SELECT id FROM users').get()!.id);
  const service=new PushService(s.runtime.db,s.runtime.config,s.clock.now,{info(){},warn(){},error(){}},sender,()=>null);
  sender.mockClear();sender.mockRejectedValue({statusCode:500});
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try {
    await expect(service.test(userId,sub.id)).rejects.toMatchObject({code:'push_failed'});
    if(action==='remove')service.remove(userId,sub.id);else await service.close();
    await vi.advanceTimersByTimeAsync(30_000);expect(sender).toHaveBeenCalledTimes(1);await service.close();
  } finally {vi.useRealTimers();}
});
it('发送端一直不返回也在 10 秒给出失败；晚到结果不覆盖失败状态',async()=>{
  const sender=recorder();const s=await startTestServer({},undefined,{pushSender:sender});
  const sub=(await s.api.post(`${root}/subscriptions`,input())).body.subscription;
  const userId=String(s.runtime.db.$client.prepare('SELECT id FROM users').get()!.id);
  const service=new PushService(s.runtime.db,s.runtime.config,s.clock.now,{info(){},warn(){},error(){}},sender,()=>null);
  let finish!:()=>void;sender.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try {
    const result=expect(service.test(userId,sub.id)).rejects.toMatchObject({code:'push_failed'});
    await vi.advanceTimersByTimeAsync(10_000);await result;
    finish();await Promise.resolve();
    expect(service.settings(userId).subscriptions[0]!.lastFailureAt).toBeTruthy();await service.close();
  } finally {vi.useRealTimers();}
});
it('错误摘要保留第一条非空行；没交验证结论携带最后回复', async () => {
  const sender=recorder();const s=await startTestServer({},undefined,{pushSender:sender});
  await s.api.post(`${root}/subscriptions`,input());sender.mockClear();
  const {issue,sessionId,dispatcher}=await startSession(s);
  s.runtime.db.update(issueRuns).set({attentionReason:'error',attentionSince:s.clock.now().toISOString(),errorText:'\n  \n第一条错误\n后续'}).where(eq(issueRuns.issueId,issue.id)).run();
  await publish(s,issue.id);
  expect(JSON.parse(sender.mock.calls[0]![1]).notice.issue.errorText).toBe('第一条错误');
  s.clock.advance(1000);
  const at=s.clock.now().toISOString();
  // The Agent's last words, as it says them.
  const said=dispatcher.emitMessage(sessionId,{type:'assistant',message:{content:[{type:'text',text:'验证遇到问题'}]}});
  await dispatcher.waitForAck(sessionId,said.seq);
  s.runtime.db.update(issueRuns).set({attentionReason:'verification_missing',attentionSince:at}).where(eq(issueRuns.issueId,issue.id)).run();
  await publish(s,issue.id);
  expect(JSON.parse(sender.mock.calls[1]![1]).notice.glance.lastText.excerpt).toBe('验证遇到问题');
});


it.each(['merge_incomplete', 'merge_verification_failed', 'merge_needs_user'] as const)('%s sends a notification', async reason => {
  const sender = recorder(); const s = await startTestServer({}, undefined, { pushSender: sender });
  await s.api.post(`${root}/subscriptions`, input()); sender.mockClear();
  const { issue } = await startSession(s);
  const at = s.clock.now().toISOString();
  s.runtime.db.update(issueRuns).set({ status: 'pending_merge', toMergeAt: at, attentionReason: reason, attentionSince: at }).where(eq(issueRuns.issueId, issue.id)).run();
  await publish(s, issue.id);
  expect(sender).toHaveBeenCalledTimes(1);
  expect(JSON.parse(sender.mock.calls[0]![1]).notice.issue.attention.reason).toBe(reason);
});
