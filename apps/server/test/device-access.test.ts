import { expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import { PROTOCOL_VERSION, type Hello } from '@vibench/protocol';
import { devices, deviceAccess } from '../src/db/schema.ts';
import { createProject, startTestServer, waitFor } from './support/harness.ts';
import { loadFixture } from './support/fixtures.ts';

async function setup(){
 const server=await startTestServer();
 const base=loadFixture<Hello>('hello').dispatcher;
 const main=await server.connectDispatcher({hello:{dispatcher:{...base,id:'main',sshPublicKey:'ssh-ed25519 AAAA'}},prepare:d=>d.on('access.authorize',()=>({kind:'result',name:'access.authorize',ok:true,payload:{hostKeys:['ssh-ed25519 AAAA']}}))});
 const project=await createProject(server);
 const sub=await server.connectDispatcher({hello:{dispatcher:{...base,id:'sub',sshPublicKey:'ssh-ed25519 BBBB'}},prepare:d=>d.on('device.check',c=>({kind:'result',name:'device.check',ok:true,payload:{items:[...['git','git_identity','rsync','mise','uv'].map(id=>({id,status:'pass'})),...c.payload.masters.flatMap(m=>[{id:`master:${m.deviceId}:ssh`,status:'pass'},...m.repos.map(p=>({id:`master:${m.deviceId}:repo:${p}`,status:'pass'}))]) ]}}))});
 await server.api.patch('/api/devices/main',{sshTarget:'user@main.local'});
 return {server,main,sub,project,url:'/api/devices/sub/access/main'};
}
it('authorization validates both devices, SSH address and public key before mutation',async()=>{
 const {server,url}=await setup();
 expect((await server.anonymous().put(url)).status).toBe(401);
 expect((await server.api.put('/api/devices/main/access/main')).status).toBe(400);
 await server.api.patch('/api/devices/main',{sshTarget:null});expect((await server.api.put(url)).status).toBe(400);
 await server.api.patch('/api/devices/main',{sshTarget:'user@host'});
 server.runtime.db.update(devices).set({sshPublicKey:null}).where(eq(devices.id,'sub')).run();expect((await server.api.put(url)).status).toBe(400);
 expect(server.runtime.db.select().from(deviceAccess).all()).toHaveLength(0);
});
it('authorize configures pinned aliases, refreshes repo checks and exposes both sides',async()=>{
 const {server,main,sub,project,url}=await setup();
 expect((await server.api.get('/api/devices/sub')).body.device.access.masters[0].state).toBe('unauthorized');
 const result=await server.api.put(url);expect(result.status).toBe(200);
 expect(main.commandsNamed('access.authorize')[0]?.payload.roots).toEqual([project.path]);
 expect(sub.commandsNamed('access.configure').at(-1)?.payload.masters[0]).toMatchObject({deviceId:'main',hostKeys:['ssh-ed25519 AAAA']});
 const access=(await server.api.get('/api/devices/sub')).body.device.access.masters[0];expect(access).toMatchObject({state:'authorized',connection:'connected'});
 expect((await server.api.get('/api/devices/main')).body.device.access.subDevices[0].deviceId).toBe('sub');
 await server.api.put(url);expect(main.commandsNamed('access.authorize')).toHaveLength(1);
});
it('offline revocation blocks immediately and is completed on master reconnect',async()=>{
 const {server,main,url}=await setup();await server.api.put(url);await main.close();
 const response=await fetch(server.url+url,{method:'DELETE',headers:server.api.headers()});expect(response.status).toBe(204);
 expect(server.runtime.db.select().from(deviceAccess).get()?.state).toBe('revoking');
 const base=loadFixture<Hello>('hello').dispatcher;
 const restored=await server.connectDispatcher({hello:{dispatcher:{...base,id:'main'}}});
 await restored.waitForCommand('access.revoke');await waitFor(()=>server.runtime.db.select().from(deviceAccess).all().length===0,'revoked');
});
it('new projects sync roots, SSH target changes reconfigure, removal revokes all access',async()=>{
 const {server,main,sub,url}=await setup();await server.api.put(url);
 const created=await server.api.post('/api/projects',{deviceId:'main',path:'/Code/second'});expect(created.status).toBe(201);
 expect(main.commandsNamed('access.sync').at(-1)?.payload.roots).toContain('/Code/second');
 await server.api.patch('/api/devices/main',{sshTarget:'user@new.local:2222'});expect(sub.commandsNamed('access.configure').at(-1)?.payload.masters[0]?.sshTarget).toBe('user@new.local:2222');
 const response=await fetch(server.url+'/api/devices/sub',{method:'DELETE',headers:server.api.headers()});expect(response.status).toBe(204);
 expect(main.commandsNamed('access.revoke')).toHaveLength(1);expect(server.runtime.db.select().from(deviceAccess).all()).toHaveLength(0);
});
it('failed authorization retains a revocation intent for an uncertain remote write',async()=>{
 const {server,main,url}=await setup();main.on('access.authorize',()=>({kind:'result',name:'access.authorize',ok:false,error:{code:'access_denied',message:'failed'}}));
 expect((await server.api.put(url)).status).toBe(422);expect(server.runtime.db.select().from(deviceAccess).get()?.state).toBe('revoking');
});
it('download is public and explains a missing artifact',async()=>{
 const server=await startTestServer({dispatcherBinary:'/nonexistent/vibench-dispatcher'});
 const platform=process.arch==='x64'?'darwin-x64':'darwin-arm64';
 const r=await server.anonymous().get(`/dispatcher/download/${platform}`);expect(r.status).toBe(404);expect(r.body.error.message).toContain('二进制');
});

it('download bytes and checksum/protocol/version headers agree without login',async()=>{
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {createHash}=await import('node:crypto');
 const dir=mkdtempSync(join(tmpdir(),'vibench-download-')),file=join(dir,'dispatcher');const bytes=Buffer.from('fixture binary');writeFileSync(file,bytes);
 try{
  const platform=process.arch==='x64'?'darwin-x64':'darwin-arm64';
  const server=await startTestServer({dispatcherBinary:file});const response=await fetch(`${server.url}/dispatcher/download/${platform}`);expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);expect(response.headers.get('x-vibench-sha256')).toBe(createHash('sha256').update(bytes).digest('hex'));expect(response.headers.get('x-vibench-protocol')).toBe(String(PROTOCOL_VERSION));expect(response.headers.get('x-vibench-version')).toBe('0.1.0');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('offline subdevice cannot be authorized; concurrent grants install one key',async()=>{
 const {server,main,sub,url}=await setup();
 const replies=await Promise.all([server.api.put(url),server.api.put(url)]);expect(replies.map(r=>r.status)).toEqual([200,200]);expect(main.commandsNamed('access.authorize')).toHaveLength(1);
 await sub.close();expect((await server.api.put(url)).status).toBe(503);
});
it('only authorized masters are probed; unauthorized and revoking ones explain themselves instead of stale ssh failures',async()=>{
 const {server,sub,url}=await setup();
 const mastersOf=()=>sub.commandsNamed('device.check').at(-1)?.payload.masters.map(m=>m.deviceId);
 // Results from before the access went away: they read like a network failure.
 const leftover=()=>server.runtime.db.update(devices).set({checkReport:{checkedAt:new Date().toISOString(),items:[{id:'master:main:ssh',status:'fail',detail:'Connection closed by 198.18.0.96'},{id:'master:main:repo:/Code/x',status:'fail',detail:'Connection closed by 198.18.0.96'}]}}).where(eq(devices.id,'sub')).run();
 const shown=async()=>{
  const detail=(await server.api.get('/api/devices/sub')).body.device;
  expect(detail.access.masters[0].detail).toBeUndefined();
  expect(JSON.stringify(detail.checks)).not.toContain('198.18');
  expect(detail.checks.filter((c:any)=>c.id.startsWith('master:main:')).map((c:any)=>c.id)).toEqual(['master:main:ssh']);
  return {access:detail.access.masters[0],check:detail.checks.find((c:any)=>c.id==='master:main:ssh')};
 };
 await server.api.post('/api/devices/sub/check');expect(mastersOf()).toEqual([]);
 leftover();
 const unauthorized=await shown();
 expect(unauthorized.access).toMatchObject({state:'unauthorized',connection:'unchecked'});
 expect(unauthorized.check).toMatchObject({status:'missing',detail:'尚未获得该主设备的访问授权'});
 expect(unauthorized.check.fix).toContain('授权访问');
 await server.api.put(url);await server.api.post('/api/devices/sub/check');expect(mastersOf()).toEqual(['main']);
 server.runtime.db.update(deviceAccess).set({state:'revoking'}).run();
 await server.api.post('/api/devices/sub/check');expect(mastersOf()).toEqual([]);
 leftover();
 const revoking=await shown();
 expect(revoking.access).toMatchObject({state:'revoking',connection:'unchecked'});
 expect(revoking.check).toMatchObject({status:'missing',detail:'对该主设备的授权正在撤销'});
 // The access panel offers 再次撤销 here, and authorizing is refused until the revocation is done.
 expect(revoking.check.fix).toContain('再次撤销');
 expect(revoking.check.fix).not.toContain('授权访问');
});
