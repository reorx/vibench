import { startedBy } from './support/engine.ts';
import { expect, it } from '@vibench/test-kit';
import type { SessionEvent } from '@vibench/sessions';
import { eq } from 'drizzle-orm';
import { agents } from '../src/agents/registry.ts';
import { agentQuota, deviceAgents } from '../src/db/schema.ts';
import { recordQuota } from '../src/domain/agent-quota.ts';
import type { AgentId } from '@vibench/http';
import { createIssue, startSession, startTestServer } from './support/harness.ts';
import { loadFixture } from './support/fixtures.ts';
import { openStream } from './support/stream.ts';
import fixture from './fixtures/device-quota.json';
import type { Hello } from '@vibench/protocol';

const event = (message: Record<string, unknown>, seq = 2, ts = '2026-10-21T00:00:00.000Z', sessionId = 'sample'): SessionEvent => ({ kind: 'event', name: 'session.message', sessionId, seq, ts, payload: { message } });
it('reads both real native samples and all Claude windows without applying overage status', () => {
  expect(agents.get('claude').readQuota?.(event(fixture.claude))).toEqual([
    { window: 'five_hour', status: 'allowed', usedPercent: 23, resetsAt: new Date(1790754000000).toISOString() },
    { window: 'seven_day', status: null, usedPercent: 35, resetsAt: new Date(1791190800000).toISOString() },
  ]);
  expect(agents.get('codex').readQuota?.(event(fixture.codex))).toEqual([
    { window: 'codex:10080', status: null, usedPercent: 29, resetsAt: new Date(1792309552000).toISOString() },
  ]);
});
it('reads Codex secondary, zero usage, and rejected limits; ignores incomplete or unrelated notifications', () => {
  const message = { method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1792309552 }, secondary: { usedPercent: 0, windowDurationMins: 10080 } } } };
  expect(agents.get('codex').readQuota?.(event(message))).toEqual([
    {window:'codex:300',status:'rejected',usedPercent:100,resetsAt:new Date(1792309552000).toISOString()},
    {window:'codex:10080',status:null,usedPercent:0,resetsAt:null},
  ]);
  for (const agent of agents.list()) expect(agent.readQuota?.(event({})) ?? []).toEqual([]);
  expect(
    agents
      .get('codex')
      .readQuota?.(event({ method: message.method, params: { rateLimits: { primary: { usedPercent: 4 } } } })),
  ).toEqual([]);
});
it('Claude uses unified window values while preserving the legacy session snapshot precedence', () => {
  const e = event({type:'rate_limit_event',rate_limit_info:{status:'rejected',rateLimitType:'five_hour',utilization:0.9,resetsAt:1792309552,unifiedWindows:{five_hour:{utilization:1,resetsAt:1792309553},seven_day:{utilization:0}}}});
  expect(agents.get('claude').readQuota?.(e)?.[0]).toMatchObject({usedPercent:100,resetsAt:new Date(1792309553000).toISOString(),status:'rejected'});
  expect(agents.get('claude').deriveView(e,{agentSessionId:null,interruptPending:false,resumed:false}).rateLimit).toMatchObject({utilization:0.9,resetsAt:new Date(1792309552000).toISOString()});
  expect(agents.get('claude').readQuota?.(event({type:'rate_limit_event',rate_limit_info:{rateLimitType:'five_hour',status:'rejected'}}))).toEqual([{window:'five_hour',status:'rejected',usedPercent:null,resetsAt:null}]);
});
async function setup() {
  const server = await startTestServer();
  server.clock.freeze();
  const run = await startSession(server);
  const deviceId = run.project.deviceId;
  server.runtime.db.update(deviceAgents).set({account:{label:'first@example.test'}}).where(eq(deviceAgents.deviceId,deviceId)).run();
  return {server,...run,deviceId};
}
type Setup = Awaited<ReturnType<typeof setup>>;
const detail = async (s:Setup) => (await s.server.api.get(`/api/devices/${s.deviceId}`)).body.device.agents.find((a:any)=>a.agent==='claude');
/**
 * One observation as the device's sessions hand it to the server (agent-sessions.ts recordQuota, in the transaction of
 * the replica's frame): true when it was taken. The push after the frame is agent-sessions.test.ts's.
 */
function observe(s:{server:Setup['server']}, deviceId:string, e:SessionEvent, agent:AgentId='claude'):boolean {
  const observations=agents.get(agent).readQuota?.(e)??[];
  return s.server.runtime.db.transaction(tx=>recordQuota(tx,deviceId,agent,e,observations));
}
const quotaMessage=(s:Setup, usage:number)=>({ ...fixture.claude,rate_limit_info:{...fixture.claude.rate_limit_info,unifiedWindows:{five_hour:{utilization:usage,resetsAt:(s.server.clock.now().getTime()+60_000)/1000}}}});
function send(s:Setup, seq:number, ts:string, usage=0.23) {
  return observe(s,s.deviceId,event(quotaMessage(s,usage),seq,ts,s.sessionId));
}
it("persists in the frame's transaction, compares observation time then seq, takes only newer observations", async () => {
  const s = await setup();
  const ts = s.server.clock.now().toISOString();
  expect(send(s, 2, ts)).toBe(true);
  expect(send(s, 3, ts, 0.4)).toBe(true);
  expect(send(s, 4, new Date(Date.parse(ts) - 1000).toISOString(), 0.1)).toBe(false);
  expect(send(s, 3, ts, 0.1)).toBe(false);
  expect((await detail(s)).quota.windows[0]).toMatchObject({ usedPercent: 40, observedAt: ts });
  expect(send(s, 5, new Date(Date.parse(ts) + 1000).toISOString(), 0.5)).toBe(true);
  const before = s.server.runtime.db.select().from(agentQuota).all();
  const later = event(fixture.claude, 6, new Date(Date.parse(ts) + 2000).toISOString(), s.sessionId);
  expect(() =>
    s.server.runtime.db.transaction((tx) => {
      recordQuota(tx, s.deviceId, 'claude', later, agents.get('claude').readQuota?.(later) ?? []);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(s.server.runtime.db.select().from(agentQuota).all()).toEqual(before);
});
it('shows no data, expires without refilling, marks offline, and hides another account’s observations', async () => {
  const s=await setup();
  expect((await detail(s)).quota).toEqual({windows:[],offline:false});
  send(s,2,s.server.clock.now().toISOString(),1);
  expect((await detail(s)).quota.windows[0]).toMatchObject({usedPercent:100,exhausted:true,expired:false});
  s.server.clock.advance(60_000);
  expect((await detail(s)).quota.windows[0]).toMatchObject({usedPercent:100,exhausted:false,expired:true});
  await s.dispatcher.close();
  expect((await detail(s)).quota.offline).toBe(true);
  s.server.runtime.db.update(deviceAgents).set({account:{label:'second@example.test'}}).where(eq(deviceAgents.deviceId,s.deviceId)).run();
  expect((await detail(s)).quota.windows).toEqual([]);
  send(s,3,s.server.clock.now().toISOString(),0.1);
  expect((await detail(s)).quota.windows[0].usedPercent).toBe(10);
  expect(s.server.runtime.db.select().from(agentQuota).all()).toHaveLength(2);
});
it('does not replace known observations with empty or malformed windows', () => {
  expect(agents.get('claude').readQuota?.(event({type:'rate_limit_event',rate_limit_info:{unifiedWindows:{five_hour:{},seven_day:{utilization:'unknown',resetsAt:1e99}}}}))).toEqual([]);
  expect(agents.get('codex').readQuota?.(event({method:'account/rateLimits/updated',params:{rateLimits:{limitId:'codex',primary:{windowDurationMins:300,usedPercent:'unknown',resetsAt:1e99}}}}))).toEqual([]);
});
it('orders across sessions by event time before seq and isolates devices and agents', async () => {
  const s=await setup();
  const ts=s.server.clock.now().toISOString();
  send(s,20,ts,0.6);
  // Planning: it starts beside the first, which holds the main branch.
  const secondIssue=await startedBy(s.server, createIssue(s.server,s.project.id,{start:true,planMode:true}));
  const second={sessionId:secondIssue.run.session.id};
  const emit=(seq:number,time:string,usage:number)=>observe(s,s.deviceId,event({type:'rate_limit_event',rate_limit_info:{rateLimitType:'five_hour',utilization:usage}},seq,time,second.sessionId));
  emit(2,ts,0.1);
  expect((await detail(s)).quota.windows[0].usedPercent).toBe(60);
  emit(3,new Date(Date.parse(ts)+1000).toISOString(),0.2);
  expect((await detail(s)).quota.windows[0].usedPercent).toBe(20);
  const other=await s.server.connectDispatcher({hello:{dispatcher:{id:'dsp_other',name:'Other',version:'test',os:'darwin',arch:'arm64'}}});
  const device=(await s.server.api.get('/api/devices/dsp_other')).body.device;
  expect(device.agents.every((a:any)=>a.quota.windows.length===0)).toBe(true);
  const original=(await s.server.api.get(`/api/devices/${s.deviceId}`)).body.device;
  expect(original.agents.find((a:any)=>a.agent==='codex').quota.windows).toEqual([]);
  // An unrelated device cannot attach a quota observation to this session.
  observe(s,'dsp_other',event(fixture.claude,30,new Date(Date.parse(ts)+2000).toISOString(),s.sessionId));
  expect((await detail(s)).quota.windows[0].usedPercent).toBe(20);
  await other.close();
});
it('persists Codex observations the same way, retaining unknown-account data only under unknown accounts', async () => {
  const server=await startTestServer();
  const run=await startSession(server,{agent:'codex',model:'gpt-6.1-sol'});
  const deviceId=run.project.deviceId;
  server.runtime.db.update(deviceAgents).set({account:null}).where(eq(deviceAgents.deviceId,deviceId)).run();
  observe({server},deviceId,event(fixture.codex,2,server.clock.now().toISOString(),run.sessionId),'codex');
  const read=async()=>(await server.api.get(`/api/devices/${deviceId}`)).body.device.agents.find((a:any)=>a.agent==='codex').quota;
  expect((await read()).windows[0]).toMatchObject({window:'codex:10080',usedPercent:29});
  server.runtime.db.update(deviceAgents).set({account:{label:'known@example.test'}}).where(eq(deviceAgents.deviceId,deviceId)).run();
  expect((await read()).windows).toEqual([]);
});

// The home page shows quota from the device list (kb/plans/2026-10-27-nav-redesign/home-and-projects.md).
it('the device list and device.updated carry the same agents and quota as the detail', async () => {
  const s=await setup();
  const stream=await openStream(s.server);
  // Through the device: its sessions report the observation with the replica, the server pushes after the frame.
  s.dispatcher.emitMessage(s.sessionId,quotaMessage(s,0.92));
  const pushed=await stream.waitForEvent('device.updated',e=>e.device.agents?.find((a:any)=>a.agent==='claude')?.quota.windows.length>0);
  const detail=(await s.server.api.get(`/api/devices/${s.deviceId}`)).body.device.agents;
  expect(detail.find((a:any)=>a.agent==='claude').quota.windows[0]).toMatchObject({usedPercent:92});
  expect(pushed.device.agents).toEqual(detail);
  expect((await s.server.api.get('/api/devices')).body.devices.find((d:any)=>d.id===s.deviceId).agents).toEqual(detail);
  await stream.close();
});
it('a removed device is still pushed with its agents', async () => {
  const s=await setup();
  await s.server.connectDispatcher({hello:{dispatcher:{...loadFixture<Hello>('hello').dispatcher,id:'dsp_sub',name:'dsp_sub'}}});
  const stream=await openStream(s.server);
  expect((await s.server.api.delete('/api/devices/dsp_sub')).status).toBe(204);
  const pushed = await stream.waitForEvent('device.updated', (e) => e.device.id === 'dsp_sub' && e.device.removed);
  expect(pushed.device.agents.map((a: any) => a.agent)).toEqual(['claude', 'codex', 'agy', 'pi']);
  await stream.close();
});
