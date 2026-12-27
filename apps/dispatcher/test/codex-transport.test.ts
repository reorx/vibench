import {afterAll,expect,test} from 'bun:test';
import {mkdtempSync,writeFileSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StdioTransport} from '../src/agents/codex/transport.ts';
import {outputFrame} from './support/codex-stdio.ts';
import {CodexDriver} from '../src/agents/codex/driver.ts';
import type {DriverEvent} from '../src/agents/interface.ts';
// One fake codex for every case, rewritten in place: on macOS the first exec of each new executable file costs
// 0.2-0.4 s (19 cases, ~7 s), a rewrite of the same file does not. The cases run one after another, each ends its process.
const dir=mkdtempSync(join(tmpdir(),'vibench-rpc-'));const fake=join(dir,'codex');
afterAll(()=>rmSync(dir,{recursive:true,force:true}));
function program(body:string){writeFileSync(fake,'#!/bin/sh\n'+body+'\n');chmodSync(fake,0o755);return fake;}
function producer(mode:string) {
 const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'";
 return program(`exec ${quote(process.execPath)} ${quote(join(import.meta.dirname,'support/codex-stdio.ts'))} ${quote(mode)}`);
}
for(const mode of ['unicode','fragmented','burst'])test(`valid JSONL tool output survives ${mode} without data loss`,async()=>{
 const messages:any[]=[];const exits:any[]=[];
 const rpc=new StdioTransport(producer(mode),{message:m=>messages.push(m),exit:e=>exits.push(e)},{},3000);
 try {
  expect(await rpc.request('initialize',{})).toEqual({ok:true});
  const count=mode==='burst'?12:1;
  expect(messages).toHaveLength(count);
  expect(messages.sort((a,b)=>a.params.item.id.localeCompare(b.params.item.id))).toEqual(
   Array.from({length:count},(_,i)=>outputFrame(i)).sort((a,b)=>a.params.item.id.localeCompare(b.params.item.id)));
  expect(exits).toHaveLength(0);
 }finally{await rpc.close();}
 expect(exits).toHaveLength(1);expect(exits[0].error).toBeUndefined();
 expect(()=>process.kill(rpc.pid,0)).toThrow();
});
test('truncated stdout reports framing failure without exposing tool output',async()=>{
 const exits:any[]=[];
 const rpc=new StdioTransport(producer('truncated'),{message:()=>{},exit:e=>exits.push(e)});
 try {
  await expect(rpc.request('initialize',{})).rejects.toThrow('incomplete JSONL frame');
 }finally{await rpc.close();}
 expect(exits).toHaveLength(1);
 expect(exits[0].error.message).toContain('25 bytes');
 expect(JSON.stringify(exits)).not.toContain('secret-content');
 expect(()=>process.kill(rpc.pid,0)).toThrow();
});
test('malformed JSON and callback exceptions are distinguishable and stop further dispatch',async()=>{
 for(const callbackFails of [false,true]) {
  const exits:any[]=[];let received=0;
  const first=callbackFails?'{"id":999,"result":{}}':'{"secret-content":';
  const rpc=new StdioTransport(program(`printf '%s\\n' '${first}' '{"method":"next"}' '{"id":1,"result":{}}'; sleep 300`),{
   message:()=>{received++;throw new SyntaxError('callback exploded');},exit:e=>exits.push(e),
  });
  try {
   // The first valid notification triggers the callback, then the receipt must be rejected.
   await expect(rpc.request('initialize',{})).rejects.toThrow(callbackFails?'message handler failed':'Invalid Codex JSONL');
  }finally{await rpc.close();}
  expect(received).toBe(callbackFails?1:0);
  expect(exits).toHaveLength(1);
  expect(JSON.stringify(exits)).not.toContain('secret-content');
  expect(()=>process.kill(rpc.pid,0)).toThrow();
 }
});
// One process per envelope, each in its own test: eight real spawns and closes in one test's 5 seconds failed under load.
test.each([[],{}, {id:1}, {id:1,result:{},error:{code:-32600,message:'private-value'}},
 {id:1,error:{code:'private-value',message:'private-value'}}, {method:'future/event',params:'private-value'},
 {method:'future/event',id:null,params:{}}, {id:1,method:'future/event',result:{}}].map(frame=>[JSON.stringify(frame)]))(
 'invalid RPC envelope %s closes the process and rejects pending calls without leaking payload',async(frame)=>{
 const exits:any[]=[];
 const rpc=new StdioTransport(program(`printf '%s\\n' '${frame}'; sleep 300`),{message:()=>{},exit:e=>exits.push(e)});
 try {await expect(rpc.request('initialize',{})).rejects.toMatchObject({code:'agent_protocol_error'});}
 finally {await rpc.close();}
 expect(exits).toHaveLength(1);expect(JSON.stringify(exits)).not.toContain('private-value');
 expect(()=>process.kill(rpc.pid,0)).toThrow();
},15_000);
test('a malformed critical lifecycle ends the real stdio session as a failure, never a completed turn',async()=>{
 const path=program(`exec '${process.execPath}' '${join(import.meta.dirname,'support/codex-contract-stdio.ts')}'`);
 const events:DriverEvent[]=[];const ended=Promise.withResolvers<void>();
 const session=await new CodexDriver(()=>path).create({permissions: 'full',cwd:'/tmp',planMode:false},event=>{events.push(event);if(event.type==='exited')ended.resolve();});
 try {
  await session.send('once');
  await Promise.race([ended.promise,Bun.sleep(2000).then(()=>{throw Error('bad lifecycle left the session running');})]);
  expect(events.filter(e=>e.type==='message')).toHaveLength(1);
  expect(events.find(e=>e.type==='message')).toMatchObject({type:'message',message:{method:'vibench/protocolError',params:{original:{method:'turn/completed',params:{private:'do-not-display'}}}}});
  expect(events.at(-1)).toMatchObject({type:'exited',error:{message:expect.stringContaining('turn/completed')}});
  expect(JSON.stringify(events.at(-1))).not.toContain('do-not-display');
  await expect(session.send('again')).rejects.toMatchObject({code:'session_not_found'});
 }finally{await session.stop();}
 const spawned=events.find(e=>e.type==='spawned');if(spawned?.type!=='spawned')throw Error('missing PID');
 expect(()=>process.kill(spawned.pid,0)).toThrow();
});
for(const [name,body]of [['malformed JSON',"printf 'not-json\\n'; sleep 300"],['stdout EOF','exec 1>&-; sleep 300']] as const)test(`transport terminates ${name} and rejects pending RPC without leaking root`,async()=>{
 const exits:any[]=[];const rpc=new StdioTransport(program(body),{message:()=>{},exit:e=>exits.push(e)},{},1000);
 await expect(rpc.request('initialize',{})).rejects.toThrow();await Promise.all([rpc.close(),rpc.close()]);
 expect(exits).toHaveLength(1);expect(()=>process.kill(rpc.pid,0)).toThrow();
});
test('whole inspection signal cancels an RPC; explicit close confirms process exit',async()=>{
 const rpc=new StdioTransport(program('sleep 300'),{message:()=>{},exit:()=>{}},{},1000);
 await expect(rpc.request('model/list',{},AbortSignal.timeout(20))).rejects.toMatchObject({code:'agent_timeout'});
 await rpc.close();expect(()=>process.kill(rpc.pid,0)).toThrow();
});
test('RPC timeout does not invent a native rejection; missing executable still closes',async()=>{
 const rpc=new StdioTransport(program('sleep 300'),{message:()=>{},exit:()=>{}},{},20);
 await expect(rpc.request('turn/start',{})).rejects.toMatchObject({code:'agent_timeout'});await rpc.close();
 const missing=new StdioTransport('/not/a/codex/executable',{message:()=>{},exit:()=>{}});
 await expect(missing.request('initialize',{})).rejects.toThrow();await missing.close();
});

// Exact on purpose: since 0.178.0 Codex exits on a -c key it does not know, so a key of our own stops every session.
test('the only -c arguments are the ones given (the MCP servers, v23), each one argument as given',async()=>{
 const argv=Promise.withResolvers<string[]>();
 const body=`exec ${JSON.stringify(process.execPath)} -e 'console.log(JSON.stringify({method:"argv",params:{argv:process.argv.slice(1)}}));setInterval(()=>{},1000)' -- "$@"`;
 const config=['-c','mcp_servers.coordinator.url="http://127.0.0.1:4620/mcp/a b"','-c','mcp_servers.coordinator.bearer_token_env_var="VIBENCH_MCP_TOKEN"'];
 const rpc=new StdioTransport(program(body),{message:m=>argv.resolve((m.params as any).argv),exit:()=>{}},{},3000,undefined,config);
 try { expect(await argv.promise).toEqual(['app-server','--listen','stdio://',...config]); }
 finally { await rpc.close(); }
});

test('root crash kills descendants that inherited stdout before emitting exit',async()=>{
 const childPid=Promise.withResolvers<number>();const exited=Promise.withResolvers<void>();
 const rpc=new StdioTransport(program('sleep 300 &\nprintf \'{"method":"child","params":{"pid":%s}}\\n\' "$!"\nwait'),{message:m=>childPid.resolve((m.params as any).pid),exit:()=>exited.resolve()});
 const pid=await childPid.promise;process.kill(rpc.pid,'SIGKILL');
 try {
  await Promise.race([exited.promise,Bun.sleep(1000).then(()=>{throw Error('root exit waits on leaked child pipes');})]);
  // Killed, but kill(pid, 0) finds it until launchd has reaped it: a moment later than its pipes close.
  const limit=performance.now()+1000;
  const there=()=>{try{return process.kill(pid,0);}catch{return false;}};
  while(there()&&performance.now()<limit)await Bun.sleep(1);
  expect(there()).toBe(false);
 }finally{await rpc.close();}
});
